import {
  participantName,
  personKey,
  simplifyDebts,
  type Debt,
} from "./split-debts";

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
  avatarUrl?: string | null;
  totals: { currency: string; cents: number }[];
};

export type PaymentPlan = {
  original?: boolean;
  owner: string;
  transfers: Debt[];
  bills: {
    title: string;
    total: string | null;
    currency: string;
    items: { description: string; amount: string }[];
    transfers: Debt[];
  }[];
};

export function paymentPlan(
  owner: string,
  bills: PaymentPlan["bills"],
): PaymentPlan {
  const open = bills.filter((b) => b.transfers.length);
  return {
    owner,
    bills: open,
    transfers: simplifyDebts(open.flatMap((b) => b.transfers)),
  };
}

// Always derive both views from the same open shares, never from a prior net result.
export function requestPlan(plan: PaymentPlan, original = false): PaymentPlan {
  if (!original) return paymentPlan(plan.owner, plan.bills);
  return {
    ...plan,
    original: true,
    transfers: plan.bills.flatMap((b) => b.transfers),
  };
}

export type MessageMethod = {
  provider: string;
  label?: string;
  currency?: string;
  accountName?: string | null;
  accountNumber?: string | null;
  routingCode?: string | null;
  qrPayload?: string | null;
  qrImageData?: string | null;
};
export function methodLine(m: MessageMethod, linked = true) {
  const name = [m.provider, m.label]
    .filter(
      (s, i) =>
        s && (!i || s.trim().toLowerCase() !== m.provider.trim().toLowerCase()),
    )
    .join(" · ");
  return [
    name,
    m.accountName,
    m.accountNumber,
    m.routingCode,
    m.qrImageData || m.qrPayload
      ? linked
        ? "QR code in the Clover link"
        : "QR code"
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
export function methodText(
  owner: string,
  methods: MessageMethod[],
  linked = true,
) {
  if (!methods.length) return "";
  const lines = methods.map((m) =>
    [m.currency, methodLine(m, linked)].filter(Boolean).join(" · "),
  );
  return (
    "Payment options for " +
    owner +
    " only" +
    "\n" +
    [...new Set(lines)].join("\n")
  );
}

export function planRows(
  plan: PaymentPlan,
  format: (amount: number, currency: string) => string,
) {
  if (plan.original)
    return plan.bills.flatMap((b) =>
      b.transfers.map(
        (d) =>
          b.title +
          " · " +
          d.from +
          " → " +
          d.to +
          " · " +
          format(d.cents / 100, d.currency),
      ),
    );
  return plan.transfers.map(
    (d) => d.from + " → " + d.to + " · " + format(d.cents / 100, d.currency),
  );
}

export function ownerCurrencies(plan: PaymentPlan) {
  return [
    ...new Set(
      plan.transfers
        .filter((d) => personKey(d.to) === personKey(plan.owner))
        .map((d) => d.currency),
    ),
  ];
}

export type GroupPaymentPreview = {
  byBillPlan?: PaymentPlan;
  plan?: PaymentPlan;
  snapshot: string;
  people: GroupPaymentPerson[];
  profiles: {
    id: string;
    label: string;
    provider: string;
    currency: string;
    isDefault: boolean;
    brandLogoUrl?: string | null;
    brandPalette?: {
      colors: [string, string, ...string[]];
      foreground: string;
    };
  }[];
  hasAdjustedRequests: boolean;
};

export type GroupPaymentMessage = {
  owner?: string;
  plan?: PaymentPlan;
  group: string;
  people: GroupPaymentPerson[];
  bankDetails: string[];
  groupPath?: string;
  paymentOptions?: GroupPaymentOption[];
  links: { person: string; paths: string[] }[];
};

export type GroupPaymentOption = GroupPaymentPreview["profiles"][number] & {
  accountName: string | null;
  accountNumber: string | null;
  routingCode: string | null;
  qrImageData: string | null;
  qrPayload: string | null;
};

export type GroupPaymentBreakdown = {
  plan?: PaymentPlan;
  group: string;
  people: {
    anchor: string;
    name: string;
    bills: {
      billKey: string;
      title: string;
      currency: string;
      amount: string;
      status: string;
      items: { description: string; amount: string }[];
    }[];
  }[];
  paymentOptions: GroupPaymentOption[];
};

export function groupPaymentPersonAnchor(index: number) {
  return `person-${index + 1}`;
}

export function groupPaymentTable(people: GroupPaymentBreakdown["people"]) {
  const rows = new Map<
    string,
    {
      key: string;
      title: string;
      items: Set<string>;
      shares: Map<string, GroupPaymentBreakdown["people"][number]["bills"]>;
    }
  >();
  for (const person of people) {
    for (const bill of person.bills) {
      const row = rows.get(bill.billKey) ?? {
        key: bill.billKey,
        title: bill.title,
        items: new Set<string>(),
        shares: new Map(),
      };
      rows.set(bill.billKey, row);
      for (const item of bill.items) row.items.add(item.description);
      row.shares.set(person.anchor, [
        ...(row.shares.get(person.anchor) ?? []),
        bill,
      ]);
    }
  }
  return [...rows.values()];
}

export function groupOutstandingTotals(
  bills: GroupPaymentBreakdown["people"][number]["bills"],
) {
  const totals = new Map<string, number>();
  for (const bill of bills) {
    if (bill.status !== "requested") continue;
    totals.set(
      bill.currency,
      (totals.get(bill.currency) ?? 0) + Math.round(Number(bill.amount) * 100),
    );
  }
  return [...totals].map(([currency, cents]) => ({ currency, cents }));
}

const cents = (amount: number | string | { toString(): string }) =>
  Math.round(Number(amount.toString()) * 100);

export function groupPaymentShares<R extends ExistingRequest>(
  bills: GroupBill[],
  viewer: string,
  activeFor: (billId: string, from: string, to: string) => R[],
  everyone = false,
) {
  let hasAdjustedRequests = false;
  const viewerKey = personKey(viewer);
  const shares = bills.flatMap((bill) => {
    if (bill.resolved || bill.settlementStatus === "settled") return [];
    return bill.settlement.transfers.flatMap((transfer) => {
      const name = participantName(bill, transfer.fromParticipantName);
      const key = personKey(name);
      const payee = participantName(bill, transfer.toParticipantName);
      if (
        !key ||
        !personKey(payee) ||
        key === personKey(payee) ||
        (!everyone && (key === viewerKey || personKey(payee) !== viewerKey))
      )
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
              payee,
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
  // Only selected, server-returned options belong in a public group message.
  const owner = request.plan?.owner || request.owner;
  const options = owner ? methodText(owner, request.paymentOptions ?? []) : "";
  if (request.plan && request.groupPath) {
    return [
      "Hi everyone! Here’s who pays whom for " + request.group + ":",
      planRows(request.plan, format).join("\n"),
      "Pay each person directly.",
      options,
      "See the bill breakdown: " + new URL(request.groupPath, origin).href,
    ]
      .filter(Boolean)
      .join("\n\n");
  }
  const rows = request.people.map(
    (person) =>
      `${person.name}${request.owner ? " → " + request.owner : ""} · ${person.totals.map((total) => format(total.cents / 100, total.currency)).join(" + ")}`,
  );
  const sharedLink = request.groupPath
    ? new URL(request.groupPath, origin)
    : null;
  if (sharedLink) {
    return [
      `Hi everyone! Here’s the split for ${request.group}:`,
      rows.join("\n"),
      options,
      `See the full breakdown and payment options here: ${sharedLink.href}`,
      "Once you’ve sent your share, tap Paid next to your name on the page. Thanks!",
    ]
      .filter(Boolean)
      .join("\n\n");
  }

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
    "Once you’ve sent your share, open your link and tap I’ve paid. Thanks!",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function planBreakdown(
  plan: PaymentPlan,
  format: (amount: number, currency: string) => string,
) {
  return [
    plan.original ? "Who pays whom · by bill" : "Who pays whom · simplified",
    ...planRows(plan, format),
    ...(ownerCurrencies(plan).length
      ? ["Payment options below are for " + plan.owner + " only."]
      : []),
    "Pay the others directly and let each person know.",
    "Original bills · for reference only",
    ...plan.bills.flatMap((b) => [
      b.total ? b.title + " · " + format(Number(b.total), b.currency) : b.title,
      ...b.items.map(
        (i) => i.description + " · " + format(Number(i.amount), b.currency),
      ),
      ...(plan.original ? [] : b.transfers).map(
        (t) =>
          t.from + " → " + t.to + " · " + format(t.cents / 100, t.currency),
      ),
    ]),
  ];
}

export function billDebts(
  bill: Parameters<typeof participantName>[0] & {
    currency: string;
    settlement?: GroupBill["settlement"];
  },
  original = false,
) {
  const raw = (bill.settlement?.transfers ?? [])
    .filter((t) => t.amount > 0)
    .map((t) => ({
      from: participantName(bill, t.fromParticipantName),
      to: participantName(bill, t.toParticipantName),
      currency: bill.currency,
      cents: Math.round(t.amount * 100),
    }));
  const debts = original ? raw : simplifyDebts(raw);
  return debts;
}
export function methodSelection<
  T extends MessageMethod & {
    id: string;
    isDefault: boolean;
    personName?: string | null;
  },
>(profiles: T[], owner: string, currency: string, ids?: string[]) {
  const choices = profiles.filter(
    (p) =>
      p.currency === currency &&
      paymentProfileMatches(p.personName, owner, owner),
  );
  const preferred = choices.find((p) => p.isDefault) ?? choices[0];
  const selected = ids
    ? choices.filter((p) => ids.includes(p.id))
    : preferred
      ? [preferred]
      : [];
  return { choices, selected };
}
export function wholeBillMessage(
  bill: Parameters<typeof participantName>[0] & {
    title: string;
    total: string | null;
    currency: string;
    items?: { description: string; amount: string }[];
    settlement?: GroupBill["settlement"];
  },
  format: (amount: number, currency: string) => string,
  original = false,
  methods: MessageMethod[] = [],
) {
  const amount = (value: number | string) =>
    format(Number(value), bill.currency);
  const debts = billDebts(bill, original);
  const owner = bill.recorder;
  const options =
    owner && debts.some((d) => personKey(d.to) === personKey(owner))
      ? methodText(
          owner,
          methods.filter((m) => m.currency === bill.currency),
          false,
        )
      : "";
  return [
    bill.total ? bill.title + " · " + amount(bill.total) : bill.title,
    ...(bill.items ?? []).map(
      (item) => item.description + " · " + amount(item.amount),
    ),
    "",
    debts.length
      ? "Please pay each person directly:"
      : "No payment needed after offsets.",
    ...debts.map((t) => t.from + " → " + t.to + " · " + amount(t.cents / 100)),
    ...(options ? ["", options] : []),
  ].join("\n");
}

export function paymentProfileMatches(
  person: string | null | undefined,
  payee: string,
  owner: string,
) {
  const target = /^(you|me)$/i.test(payee.trim()) ? owner : payee;
  return !!target && personKey(person || owner) === personKey(target);
}
