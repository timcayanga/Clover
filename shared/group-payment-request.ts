import { participantName, personKey } from "./split-debts";

type ExistingRequest = {
  id: string;
  status: string;
  amount: string | { toString(): string };
  currency: string;
  billAmount: { toString(): string } | string | null;
  billCurrency?: string | null;
};

type GroupBill = Parameters<typeof participantName>[0] & {
  id: string;
  currency: string;
  resolved?: boolean;
  settlementStatus: string;
  settlement: {
    transfers: {
      fromParticipantId: string;
      toParticipantId: string;
      fromParticipantName: string;
      toParticipantName: string;
      amount: number;
    }[];
  };
};

export type GroupPaymentPerson = {
  key: string;
  name: string;
  totals: { currency: string; cents: number }[];
};

export type GroupPaymentPreview = {
  snapshot: string;
  people: GroupPaymentPerson[];
  profiles: {
    id: string;
    label: string;
    provider: string;
    currency: string;
    isDefault: boolean;
  }[];
  hasAdjustedRequests: boolean;
};

export type GroupPaymentMessage = {
  group: string;
  people: GroupPaymentPerson[];
  bankDetails: string[];
  links: { person: string; paths: string[] }[];
};

const cents = (amount: number | string | { toString(): string }) =>
  Math.round(Number(amount.toString()) * 100);

export function groupPaymentShares<R extends ExistingRequest>(
  bills: GroupBill[],
  viewer: string,
  activeFor: (billId: string, from: string, to: string) => R[],
) {
  let hasAdjustedRequests = false;
  const viewerKey = personKey(viewer);
  const shares = bills.flatMap((bill) => {
    if (bill.resolved || bill.settlementStatus === "settled") return [];
    return bill.settlement.transfers.flatMap((transfer) => {
      const name = participantName(bill, transfer.fromParticipantName);
      const key = personKey(name);
      const payee = participantName(bill, transfer.toParticipantName);
      if (!key || key === viewerKey || personKey(payee) !== viewerKey)
        return [];
      const { fromParticipantId: from, toParticipantId: to } = transfer;
      const requests = activeFor(bill.id, from, to);
      const balance = cents(transfer.amount);
      const reserved = requests.reduce(
        (sum, r) => sum + cents(r.billAmount ?? r.amount),
        0,
      );
      const hasInvalidReservation = requests.some(
        (request) =>
          (request.billCurrency && request.billCurrency !== bill.currency) ||
          (request.currency !== bill.currency && request.billAmount == null),
      );
      if (
        !Number.isSafeInteger(balance) ||
        !Number.isSafeInteger(reserved) ||
        reserved > balance ||
        hasInvalidReservation
      ) {
        hasAdjustedRequests = true;
        return [];
      }
      const reusable = requests.filter(
        (r) => r.status === "requested" && r.currency === bill.currency,
      );
      const newCents = balance - reserved;
      const requestedCents = reusable.reduce(
        (sum, r) => sum + cents(r.amount),
        0,
      );
      const totalCents = newCents + requestedCents;
      return totalCents > 0
        ? [
            {
              billId: bill.id,
              currency: bill.currency,
              from,
              to,
              key,
              name,
              newCents,
              totalCents,
              reusable,
            },
          ]
        : [];
    });
  });
  return { shares, hasAdjustedRequests };
}

export function groupPaymentPeople(
  shares: { key: string; name: string; currency: string; totalCents: number }[],
): GroupPaymentPerson[] {
  const people = new Map<string, GroupPaymentPerson>();
  for (const share of shares) {
    const person = people.get(share.key) ?? {
      key: share.key,
      name: share.name,
      totals: [],
    };
    const total = person.totals.find(
      (total) => total.currency === share.currency,
    );
    if (total) total.cents += share.totalCents;
    else
      person.totals.push({ currency: share.currency, cents: share.totalCents });
    people.set(share.key, person);
  }
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function groupPaymentProfileIds(
  profiles: GroupPaymentPreview["profiles"],
  currency: string,
  choices: Record<string, string[]>,
) {
  const matching = profiles.filter((profile) => profile.currency === currency);
  const preferred =
    matching.find((profile) => profile.isDefault) ?? matching[0];
  return choices[currency] ?? (preferred ? [preferred.id] : []);
}

export function groupPaymentMessage(
  request: GroupPaymentMessage,
  origin: string,
  format: (amount: number, currency: string) => string,
) {
  const rows = request.people.map(
    (person) =>
      `${person.name} · ${person.totals.map((total) => format(total.cents / 100, total.currency)).join(" + ")}`,
  );
  const links = request.links.map(({ person, paths }) => {
    // Use the individual flow's multi-bill landing page for each person.
    const link =
      paths.length === 1
        ? new URL(paths[0], origin).href
        : new URL(
            "/split-bill/request/bills#" +
              paths.map((path) => path.split("/").at(-1)).join(","),
            origin,
          ).href;
    return `${person}: ${link}`;
  });
  return [
    `Hi everyone! Here’s what’s still open for ${request.group}:`,
    rows.join("\n"),
    request.bankDetails.length
      ? "Payment options\n" + request.bankDetails.join("\n")
      : "",
    "You can check your breakdown and payment options below. Thanks!",
    links.join("\n"),
    "Already paid? Let me know through your Clover link!",
  ]
    .filter(Boolean)
    .join("\n\n");
}
