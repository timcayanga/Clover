import { useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { paymentRequestMessage } from "../../shared/split-bill-experience";
import { PaymentCardActions } from "./payment-card-actions";
import { Text } from "./app-text";
import {methodText,paymentProfileMatches,type MessageMethod} from "../../shared/group-payment-request";
import { remainingDebts,simplifyDebts,participantName, personKey } from "../../shared/split-debts";
import { apiBase } from "./api";
import { ledgerSample } from "./simplified-debts";
import { PlanAction, usePlanData } from "./plan-ui";
import { useSession } from "./session";
import { Body, Button, Card, Notice, money } from "./ui";

type Profile = MessageMethod & {
  personName?:string|null;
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
  // Net within a group before narrowing to a single payer. Never combine unrelated groups.
  const simplified=[...new Set(bills.map(b=>b.group?.id))].flatMap(id=>{
    const scoped=bills.filter(b=>b.group?.id===id);
    return simplifyDebts(remainingDebts(scoped)).filter(d=>!person || personKey(d.from)===personKey(person))
      .map(d=>({...d,group:scoped[0]?.group?.name}));
  });
  if (session.demo || (!entries.length && !simplified.length)) return null;
  return open ? (
    <RequestChoices simplified={simplified} viewer={viewer} entries={entries} onClose={() => setOpen(false)} />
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
  entries,viewer,simplified,
  onClose,
}: {
  entries: Entry[];viewer:string;simplified:(ReturnType<typeof simplifyDebts>[number]&{group?:string})[];
  onClose: () => void;
}) {
  const session = useSession();
  const options = usePlanData("together-options", sample);
  const [selected, setSelected] = useState(
    () =>
      new Set(
        entries
          .filter((e) => e.recipient === entries[0]?.recipient)
          .map((e) => e.key),
      ),
  );
  const [original,setOriginal]=useState(false);
  const [profiles, setProfiles] = useState<Record<string, string[]>>({});
  const [expanded, setExpanded] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [prepared,setPrepared]=useState<{message:string;methods:Profile[]}>();
  const chosen = entries.filter((e) => selected.has(e.key));
  const payable=simplified.filter(d=>personKey(d.to)===personKey(viewer));
  const currencies = [...new Set(original?chosen.map(e=>e.bill.currency):payable.map(d=>d.currency))];
  const matching = (currency: string) =>
    (options.data?.profiles ?? []).filter((p) => p.currency === currency && paymentProfileMatches(p.personName,viewer,viewer));
  const profileIds = (currency: string) =>
    profiles[currency] ??
    [
      (matching(currency).find((p) => p.isDefault) ?? matching(currency)[0])
        ?.id,
    ].filter((id): id is string => Boolean(id));
  // Preserve tracked links when the original shares already equal the net request.
  const sameShares=chosen.length===entries.length && simplified.length>0 && payable.length===simplified.length &&
    payable.every(d=>personKey(d.from)===personKey(chosen[0]?.recipient??"")) &&
    new Set(chosen.map(e=>e.bill.group?.id)).size===1 &&
    new Set(chosen.map(e=>e.bill.currency)).size===currencies.length &&
    currencies.every(c=>chosen.filter(e=>e.bill.currency===c).reduce((n,e)=>n+Math.round(e.transfer.amount*100),0)===
      payable.filter(d=>d.currency===c).reduce((n,d)=>n+d.cents,0));
  const methods=currencies.flatMap(c=>matching(c).filter(p=>profileIds(c).includes(p.id)));
  const text=["Please pay each person directly:",...simplified.map(d=>
    [d.group,d.from+" → "+d.to,money(String(d.cents/100),d.currency)].filter(Boolean).join(" · ")),
    methodText(viewer,methods,false)].filter(Boolean).join("\n");
  async function share() {
    if (lock.current || (original ? !chosen.length : !simplified.length)) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (!original && !sameShares) {
        setPrepared({message:text,methods});
        return;
      }
      const messages = new Map<
        string,
        Parameters<typeof paymentRequestMessage>[1]
      >();
      for (const { bill, transfer, recipient } of chosen) {
        const amount = String(transfer.amount);
        const result = await session.request<{
          request: {
            shareUrl: string;
            payeeName: string;
            bankDetails: string[];
          };
        }>(
          `split-bills/${bill.id}/payment-requests?workspaceId=${encodeURIComponent(session.profileId)}`,
          {
            method: "POST",
            body: JSON.stringify({
              recipientParticipantId: transfer.fromParticipantId,
              payeeParticipantId: transfer.toParticipantId,
              amount,
              currency: bill.currency,
              paymentProfileIds: profileIds(bill.currency),
            }),
          },
        );
        const rows = messages.get(recipient) ?? [];
        rows.push({
          title: bill.title,
          payeeName: result.request.payeeName,
          bankDetails: result.request.bankDetails,
          currency: bill.currency,
          amount,
          date: bill.billDate,
          url: apiBase() + result.request.shareUrl,
        });
        messages.set(recipient, rows);
      }
      setPrepared({message:[...messages].map(([recipient, rows]) => paymentRequestMessage(recipient, rows)).join("\n\n"), methods});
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
  if(prepared)return <Card>
    <Text selectable>{prepared.message}</Text>
    <PaymentCardActions message={prepared.message} methods={prepared.methods}/>
    <PlanAction title="Back to payment options" onPress={()=>setPrepared(undefined)}/>
    <PlanAction title="Close" onPress={onClose}/>
  </Card>;
  return (
    <Card>
      <PlanAction title={original?"Simplify Debts":"Simplify Debts ✓ · Show by bill"} disabled={busy || !entries.length} onPress={()=>setOriginal(!original)}/>
      {!original ? <>
        <Body muted={false}>Simplified payments</Body>
        {!sameShares && !!simplified.length && <Body>Share the net amounts directly. Use the original bills for individual tracking links.</Body>}
        {simplified.length ? <Text selectable>{text}</Text> : <Body>No payment needed after offsets.</Body>}
      </> : <>
      <Body muted={false}>Choose shares for one payer</Body>
      {entries.map((e) => (
        <PlanAction
          key={e.key}
          disabled={busy}
          title={`${selected.has(e.key) ? "✓ " : ""}${e.recipient} · ${e.bill.title} · ${money(String(e.transfer.amount), e.bill.currency)}`}
          onPress={() =>
            setSelected((previous) => {
              const next = new Set(
                [...previous].filter((key) =>
                  entries.some(
                    (other) =>
                      other.key === key && other.recipient === e.recipient,
                  ),
                ),
              );
              if (next.has(e.key)) next.delete(e.key);
              else next.add(e.key);
              return next;
            })
          }
        />
      ))}
      </>}
      {currencies.map((currency) => (
        <View key={currency}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: expanded === currency }}
            onPress={() => setExpanded(expanded === currency ? "" : currency)}
          >
            <Body>Payment methods · {currency} ⌄</Body>
            <Body>
              {matching(currency)
                .filter((p) => profileIds(currency).includes(p.id))
                .map((p) => p.label)
                .join(", ") || "Choose payment methods"}
            </Body>
          </Pressable>
          {expanded === currency &&
            matching(currency).map((p) => {
              const ids = profileIds(currency),
                checked = ids.includes(p.id);
              return (
                <Pressable
                  key={p.id}
                  disabled={busy}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked }}
                  onPress={() =>
                    setProfiles((previous) => ({
                      ...previous,
                      [currency]: checked
                        ? ids.filter((id) => id !== p.id)
                        : [...ids, p.id],
                    }))
                  }
                >
                  <Body>
                    {checked ? "☑" : "☐"} {p.label}
                  </Body>
                </Pressable>
              );
            })}
          {options.data && !matching(currency).length && (
            <Body>
              Add a {currency} payment option in Payments to continue.
            </Body>
          )}
        </View>
      ))}
      {!!(error || options.error) && <Notice>{error || options.error}</Notice>}
      <Button
        title={busy ? "Preparing…" : "Preview request"}
        disabled={
          busy ||
          (original ? !chosen.length : !simplified.length) ||
          currencies.some((c) => !profileIds(c).length)
        }
        onPress={() => void share()}
      />
      <PlanAction title="Cancel" disabled={busy} onPress={onClose} />
    </Card>
  );
}
