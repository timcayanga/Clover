import { useRef, useState } from "react";
import { Share, View } from "react-native";
import { paymentRequestMessage } from "../../shared/split-bill-experience";
import { participantName, personKey } from "../../shared/split-debts";
import { apiBase } from "./api";
import { ledgerSample } from "./simplified-debts";
import { PlanAction, usePlanData } from "./plan-ui";
import { useSession } from "./session";
import { Body, Button, Card, Notice, money } from "./ui";

type Profile = {
  id: string;
  label: string;
  currency: string;
  isDefault: boolean;
};
const sample = { profiles: [] as Profile[] };

export function ScopedPaymentRequest({
  bills,
  viewer,
  person,
}: {
  bills: typeof ledgerSample.bills;
  viewer: string;
  person?: string;
}) {
  const session = useSession();
  const [open, setOpen] = useState(false);
  const entries = bills.flatMap((bill) =>
    bill.resolved || bill.settlementStatus === "settled"
      ? []
      : (bill.settlement?.transfers ?? []).flatMap((transfer) => {
          const recipient = participantName(bill, transfer.fromParticipantName);
          if (
            transfer.amount <= 0 ||
            personKey(participantName(bill, transfer.toParticipantName)) !==
              personKey(viewer) ||
            (person && personKey(recipient) !== personKey(person))
          )
            return [];
          return [
            {
              key: JSON.stringify([
                bill.id,
                transfer.fromParticipantId,
                transfer.toParticipantId,
              ]),
              bill,
              transfer,
              recipient,
            },
          ];
        }),
  );
  if (session.demo || !entries.length) return null;
  return open ? (
    <RequestChoices entries={entries} onClose={() => setOpen(false)} />
  ) : (
    <Button title="Request Payment" onPress={() => setOpen(true)} />
  );
}

type Entry = {
  key: string;
  bill: (typeof ledgerSample.bills)[number];
  recipient: string;
  transfer: {
    amount: number;
    fromParticipantId: string;
    toParticipantId: string;
  };
};

function RequestChoices({
  entries,
  onClose,
}: {
  entries: Entry[];
  onClose: () => void;
}) {
  const session = useSession();
  const options = usePlanData("together-options", sample);
  const [selected, setSelected] = useState(
    () => new Set(entries.map((e) => e.key)),
  );
  const [profiles, setProfiles] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const chosen = entries.filter((e) => selected.has(e.key));
  const currencies = [...new Set(chosen.map((e) => e.bill.currency))];
  const matching = (currency: string) =>
    (options.data?.profiles ?? []).filter((p) => p.currency === currency);
  const profileId = (currency: string) =>
    profiles[currency] ??
    (matching(currency).find((p) => p.isDefault) ?? matching(currency)[0])?.id;
  async function share() {
    if (lock.current || !chosen.length) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const messages = new Map<
        string,
        Parameters<typeof paymentRequestMessage>[1]
      >();
      for (const { bill, transfer, recipient } of chosen) {
        const amount = String(transfer.amount);
        const result = await session.request<{ request: { shareUrl: string } }>(
          `split-bills/${bill.id}/payment-requests?workspaceId=${encodeURIComponent(session.profileId)}`,
          {
            method: "POST",
            body: JSON.stringify({
              recipientParticipantId: transfer.fromParticipantId,
              payeeParticipantId: transfer.toParticipantId,
              amount,
              currency: bill.currency,
              paymentProfileId: profileId(bill.currency),
            }),
          },
        );
        const rows = messages.get(recipient) ?? [];
        rows.push({
          title: bill.title,
          currency: bill.currency,
          amount,
          date: bill.billDate,
          url: apiBase() + result.request.shareUrl,
        });
        messages.set(recipient, rows);
      }
      const result = await Share.share({
        message: [...messages]
          .map(([recipient, rows]) => paymentRequestMessage(recipient, rows))
          .join("\n\n"),
      });
      if (result.action === Share.sharedAction) onClose();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Unable to prepare payment request.",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <Card>
      <Body muted={false}>Choose the shares to request</Body>
      {entries.map((e) => (
        <PlanAction
          key={e.key}
          disabled={busy}
          title={`${selected.has(e.key) ? "✓ " : ""}${e.recipient} · ${e.bill.title} · ${money(String(e.transfer.amount), e.bill.currency)}`}
          onPress={() =>
            setSelected((previous) => {
              const next = new Set(previous);
              if (next.has(e.key)) next.delete(e.key);
              else next.add(e.key);
              return next;
            })
          }
        />
      ))}
      {currencies.map((currency) => (
        <View key={currency}>
          <Body>Payment option · {currency}</Body>
          {matching(currency).map((p) => (
            <PlanAction
              key={p.id}
              disabled={busy}
              title={(profileId(currency) === p.id ? "✓ " : "") + p.label}
              onPress={() =>
                setProfiles((current) => ({ ...current, [currency]: p.id }))
              }
            />
          ))}
          {options.data && !matching(currency).length && (
            <Body>
              Add a {currency} payment option in Payments to continue.
            </Body>
          )}
        </View>
      ))}
      {!!(error || options.error) && <Notice>{error || options.error}</Notice>}
      <Button
        title={busy ? "Preparing…" : "Choose contact or share"}
        disabled={
          busy || !chosen.length || currencies.some((c) => !profileId(c))
        }
        onPress={() => void share()}
      />
      <PlanAction title="Cancel" disabled={busy} onPress={onClose} />
    </Card>
  );
}
