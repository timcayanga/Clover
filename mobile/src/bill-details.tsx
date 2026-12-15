import {sharePayment,shareQR} from "./payment-share";
import {GroupPaymentRequest} from "./group-payment-request";
import { billDebts,methodSelection,wholeBillMessage, paymentProfileMatches } from "../../shared/group-payment-request";
import { receiptGridLine } from "../../shared/receipt-product";
import { billWriter } from "./bill-autosave";
import {Alert} from "react-native";
import {issue,needsApproval,type PendingBill,type SplitReceiptQueue} from "./offline/split-receipts";
import {status as syncStatus} from "./pending-split-bills";
import { DetailRows, InlineDetailRow, RecordSummary } from "./inline-detail-row";
import { ChoiceField } from "./transaction-entry";
import { PersonAvatar } from "./person-avatar";
import { ScrollView } from "react-native";
import { useUser } from "@clerk/expo";
import { SplitItemGrid } from "./split-item-grid";
import { PaymentOptionMark } from "./payment-option-mark";
import {
  splitItemTotals,
  paymentRequestMessage,
} from "../../shared/split-bill-experience";
import { Text } from "./app-text";
import { useEffect, useRef, useState } from "react";
import { apiBase } from "./api";
import { Pressable, View } from "react-native";
import { useSession } from "./session";
import { CategoryMark, Body, Button, Card, Field, Notice, useTheme, dateLabel, money } from "./ui";
import { PlanAction } from "./plan-ui";
export type BillItem = {
  pricedDescription?: string;
  id: string;
  description: string;
  amount: string;
  participantIds: string[];
  splitMethod?: "equal" | "exact" | "percentage" | "shares";
  allocations?: { participantId: string; value: string }[];
};
type Transfer = {
  fromParticipantId: string;
  toParticipantId: string;
  fromParticipantName: string;
  toParticipantName: string;
  amount: number;
};
export type EditableBill = {
  group?:{id:string;name:string}|null;
  recorder?:string;
  transactionId?: string | null;
  reviewItems?: BillItem[];
  detectedReceiptItems?: {description:string;amount:string|null}[];
  rawPayload?: {directEntryWorkspaceId?:string;receiptDateMissing?:boolean;receiptDateSource?:string;receiptNeedsReview?:boolean} | null;
  id: string;
  title: string;
  total: string;
  currency: string;
  billDate: string;
  categoryName?: string | null;
  settlementStatus: string;
  resolved?: boolean;
  payerLocked?: boolean;
  payments?: {
    id: string;
    participantId: string;
    amount: string;
    note?: string | null;
  }[];
  transferSettlements?: {
    id: string;
    fromParticipantId: string;
    toParticipantId: string;
    fromParticipantName: string;
    toParticipantName: string;
    amount: string;
    createdAt: string;
  }[];
  participants?: { id: string; name: string }[];
  items?: BillItem[];
  settlement?: {
    participants: {
      id: string;
      name: string;
      paid: number;
      owed: number;
      balance: number;
    }[];
    transfers: Transfer[];
  };
};
export function BillDetails({
  local,
  bill,
  onSaved,
  onDelete,
  paymentProfiles,
  peopleProfiles = [],
  relatedBills = [],
  onManagePaymentOptions,
}: {
  local?: {row:PendingBill;queue:SplitReceiptQueue;close:()=>void};
  bill: EditableBill;
  peopleProfiles?: { name: string; avatarUrl?: string | null }[];
  relatedBills?: EditableBill[];
  paymentProfiles: {
    id: string;
    label: string;
    provider: string;
    currency: string;
    accountName?:string|null; accountNumber?:string|null; routingCode?:string|null; qrImageData?:string|null;
    personName?: string | null;
    isDefault: boolean;
  }[];
  onManagePaymentOptions: () => void;
  onSaved: (bill: EditableBill) => void;
  onDelete: () => void;
}) {
  const session = useSession();
  const { user } = useUser();
  const [addedParticipants, setAddedParticipants] = useState<
    { id: string; name: string }[]
  >([]);
  const [addingPerson, setAddingPerson] = useState(false);
  const [personName, setPersonName] = useState("");
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const { colors } = useTheme();
  const [original,setOriginal]=useState(false);
  const [showWhole,setShowWhole]=useState(false);
  const [wholeIds,setWholeIds]=useState<string[]>();
  const [shareImages,setShareImages]=useState<{qrImageData?:string|null}[]>([]);
  const [shareUrl, setShareUrl] = useState("");
  const [shareMessage, setShareMessage] = useState("");
  const [requestCurrency, setRequestCurrency] = useState(bill.currency);
  const [billAmount, setBillAmount] = useState("");
  const [paymentOptionsOpen, setPaymentOptionsOpen] = useState(false);
  const [paymentProfileIds, setPaymentProfileIds] = useState<string[]>([]);
  const owner = user?.fullName || user?.primaryEmailAddress?.emailAddress.split("@")[0] || "Bill organizer";
  const sourceBill={...bill,recorder:bill.recorder || owner};
  const receive=billDebts(sourceBill,original).some(d=>paymentProfileMatches(null,d.to,owner));
  const whole=methodSelection(receive?paymentProfiles:[],owner,bill.currency,wholeIds);
  const wholeMessage=showWhole ? wholeBillMessage(sourceBill,(a,c)=>money(String(a),c),original,whole.selected) : "";
  const forPayee = (name:string,code:string) => paymentProfiles.filter(p=>
    p.currency===code && paymentProfileMatches(p.personName,name,owner));
  const { currency, title } = bill;
  const detected = bill.detectedReceiptItems ?? [];
  const reviewingLines = (!!bill.reviewItems || detected.length > 0) && !(bill.items ?? []).some(i => i.description !== "Unitemized amount");
  const originalItems: BillItem[] = reviewingLines ? bill.reviewItems ?? detected.map((row,index) => ({
    id:`receipt-${index}`,description:row.description,amount:row.amount ?? "",participantIds:[],
  })) : bill.items ?? [];
  const [savedItems, setItems] = useState<BillItem[]>(() =>
    originalItems.map((i) => ({
      ...i,
      participantIds: i.participantIds?.length
        ? i.participantIds
        : (bill.participants ?? []).map((p) => p.id),
      splitMethod: i.splitMethod ?? "equal",
      allocations: i.allocations ?? [],
    })),
  );
  const items = local ? originalItems : savedItems;
  const preview = bill.settlement;
  const adjustment = !Number(bill.total) ? 0 : Number(bill.total) -
    originalItems.reduce((sum, item) => sum + Number(item.amount), 0);
  const amountsPending = local ? !!issue(local.row) : reviewingLines && (!Number(bill.total) ||
    items.some(item => !/^\d+(?:\.\d{1,2})?$/.test(item.amount) || Number(item.amount) <= 0) ||
    items.reduce((sum,item) => sum + Math.round(Number(item.amount)*100),0) !== Math.round(Number(bill.total)*100));
  const instantTotals = splitItemTotals(
    [...(bill.participants ?? []), ...addedParticipants],
    items,
    local ? 0 : adjustment,
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<
    Transfer | null
  >(null);
  const [request, setRequest] = useState<Transfer | null>(null);
  const availableProfiles = forPayee(request?.toParticipantName ?? "", requestCurrency);
  const [requestAmount, setRequestAmount] = useState("");
  const [extraBills, setExtraBills] = useState<string[]>([]);
  const candidates = (requestCurrency === bill.currency ? relatedBills : [])
    .filter(
      (b) => b.id !== bill.id && !b.resolved && b.currency === bill.currency,
    )
    .flatMap((b) => {
      const transfer = b.settlement?.transfers.find(
        (t) =>
          t.fromParticipantName === request?.fromParticipantName &&
          t.toParticipantName === request?.toParticipantName &&
          t.amount > 0,
      );
      return transfer ? [{ bill: b, transfer }] : [];
    });
  const requestLock = useRef(false);
  const prepareRequests = async () => {
    if (requestLock.current || busy || !request) return;
    requestLock.current = true;
    setBusy(true);
    setError("");
    const ready: {
      title: string;
      amount: string;
      currency: string;
      date: string;
      url: string;
      payeeName?:string;
      bankDetails?:string[];
      note: string;
    }[] = [];
    try {
      for (const entry of [
        { bill, transfer: request },
        ...candidates.filter((c) => extraBills.includes(c.bill.id)),
      ]) {
        const amount =
          entry.bill.id === bill.id
            ? requestAmount
            : String(entry.transfer.amount);
        const result = await session.request<{ request: { shareUrl: string; payeeName:string; bankDetails:string[] } }>(
          `split-bills/${entry.bill.id}/payment-requests?workspaceId=${encodeURIComponent(session.profileId)}`,
          {
            method: "POST",
            body: JSON.stringify({
              recipientParticipantId: entry.transfer.fromParticipantId,
              payeeParticipantId: entry.transfer.toParticipantId,
              amount,
              currency: requestCurrency,
              billAmount:
                requestCurrency === bill.currency ? undefined : billAmount,
              paymentProfileIds,
              note,
            }),
          },
        );
        ready.push({
          title: entry.bill.title,
          amount,
          currency: requestCurrency,
          date: entry.bill.billDate,
          url: `${apiBase()}${result.request.shareUrl}`,
          payeeName: result.request.payeeName, bankDetails: result.request.bankDetails,
          note,
        });
      }
      const text = paymentRequestMessage(request.fromParticipantName, ready);
      const selected=availableProfiles.filter(p=>paymentProfileIds.includes(p.id));
      setShareImages(selected);
      setShareMessage(text);
      setShareUrl(ready[0]?.url ?? "");
      setRequest(null);
      setMessage("Your request is ready. Choose a contact or app to send it.");
      await sharePayment(text,selected).catch(() =>
        setMessage(
          "Requests saved. Tap Share payment request to choose a contact or app.",
        ),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to prepare requests.");
      if (ready.length) {
        setShareImages([]);
        setShareMessage(
          paymentRequestMessage(request.fromParticipantName, ready),
        );
        setShareUrl(ready[0].url);
        setMessage(
          "Some requests are ready below. Retry to finish the remaining requests; existing requests will be reused.",
        );
      }
    } finally {
      requestLock.current = false;
      setBusy(false);
    }
  };
  const [note, setNote] = useState("");
  const [message, setMessage] = useState("");
  const [writing, setWriting] = useState(false);
  const [failed, setFailed] = useState(false);
  const changed = reviewingLines || writing || failed;
  const latest = useRef(bill);
  const handlers = useRef({ session, onSaved });
  handlers.current = { session, onSaved };
  useEffect(() => {
    if (!writing && !failed) latest.current = bill;
  }, [bill, writing, failed]);
  type Patch = Record<string, unknown> & {
    addedParticipants?: typeof addedParticipants;
  };
  const [writer] = useState(() =>
    billWriter<Patch, EditableBill>(
      async (patch) => {
        const { session } = handlers.current;
        if (session.demo)
          throw Error("Use a signed-in account to save bill changes.");
        const base = latest.current;
        const added = patch.addedParticipants?.filter(
          (p) => !base.participants?.some((q) => q.id === p.id),
        );
        const result = await session.request<{ bill: EditableBill }>(
          `split-bills/${base.id}?workspaceId=${encodeURIComponent(session.profileId)}`,
          {
            method: "PATCH",
            body: JSON.stringify({
              title: base.title,
              items: (base.items ?? []).map((i) => ({
                ...i,
                splitMethod: i.splitMethod ?? "equal",
                allocations: i.allocations ?? [],
                participantIds: i.participantIds?.length
                  ? i.participantIds
                  : (base.participants ?? []).map((p) => p.id),
              })),
              ...patch,
              addedParticipants: added,
            }, (key,value)=>key==="pricedDescription"?undefined:value),
          },
        );
        if (!result.bill) throw Error("Clover could not verify this change.");
        return result.bill;
      },
      (result, newer) => {
        latest.current = result;
        handlers.current.onSaved(result);
        if (!alive.current) return;
        setAddedParticipants((old) =>
          old.filter((p) => !result.participants?.some((q) => q.id === p.id)),
        );
        if (newer) return;
        setWriting(false);
        setFailed(false);
        setError("");
        if (!result.reviewItems && !result.detectedReceiptItems?.length)
          setItems(
            (result.items ?? []).map((i) => ({
              ...i,
              splitMethod: i.splitMethod ?? "equal",
              allocations: i.allocations ?? [],
            })),
          );
      },
      (e) => {
        if (!alive.current) return;
        setWriting(false);
        setFailed(true);
        setError(e instanceof Error ? e.message : "Couldn’t save the change.");
      },
    ),
  );
  useEffect(
    () => () => {
      void writer.flush();
    },
    [writer],
  );
  function edit(patch: Patch, delay = 0) {
    setWriting(true);
    setFailed(false);
    setError("");
    return writer.enqueue(patch, delay);
  }
  const actionPending = useRef(false);
  async function action(path: string, method: string, body?: unknown, reportInline = false) {
    if (busy || actionPending.current) {
      if (reportInline) throw new Error("Another save is in progress.");
      return;
    }
    actionPending.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (session.demo)
        throw new Error("Use a signed-in account to save bill changes.");
      const result = await session.request<{
        bill?: EditableBill;
        request?: { id: string; shareUrl?: string; bankDetails?: string[]; payeeName?: string };
      }>(`${path}?workspaceId=${encodeURIComponent(session.profileId)}`, {
        method,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!alive.current) return;
      if (result.bill) {
        setAddedParticipants([]);
        onSaved(result.bill);
      } else {
        const url = result.request?.shareUrl ?? "";
        const text = paymentRequestMessage(request?.fromParticipantName ?? "", [
          {
            title: bill.title,
            amount: requestAmount,
            currency: requestCurrency,
            date: bill.billDate,
            url: `${apiBase()}${url}`,
            bankDetails: result.request?.bankDetails,
            payeeName: result.request?.payeeName,
            note,
          },
        ]);
        setShareImages([]);
        setShareUrl(url);
        setShareMessage(text);
        setMessage(
          "Your request is ready. Choose a contact or app to send it, or share it again below.",
        );
        setRequest(null);
        if (url)
          await sharePayment(text).catch(() =>
            setMessage(
              "Your request is saved. Tap Share payment request to choose a contact or app.",
            ),
          );
      }
      setConfirm(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to update bill.");
      if (reportInline) throw e;
    } finally {
      actionPending.current = false;
      setBusy(false);
    }
  }
  const report=(e:unknown)=>setError(e instanceof Error?e.message:"Couldn’t save the change.");
  const saveField = (patch: Record<string,string>) => local
    ? local.queue.update(bill.id,patch.billDate!==undefined ? {date:patch.billDate} : patch)
    : edit(patch);
  const people = [...(bill.participants ?? []), ...addedParticipants];
  const payments = bill.payments ?? [];
  const payerIndex = local?.row.paidByIndex ?? 0;
  const payer = local ? String(payerIndex) : payments[0]?.participantId ?? "";
  const editablePayer = (people.length > 1 || (people.length === 1 && bill.settlementStatus === "awaiting_payer" && !payer)) && (local
    ? !local.row.posting && !local.row.conflict
    : Number(bill.total) > 0 && !bill.resolved && !bill.payerLocked &&
      !bill.transferSettlements?.length && payments.length <= 1 &&
      (!payments.length || Number(payments[0].amount) === Number(bill.total)));
  return (
    <>
      <RecordSummary
        icon={<CategoryMark name={bill.categoryName} size={32} />}
        title={title}
        subtitle={dateLabel(bill.billDate)}
        amount={Number(bill.total) ? money(bill.total, currency) : "Not set"}
      />
      <DetailRows>
        <InlineDetailRow editInPlace label="Name" value={title} onSave={value => saveField({title:value})}/>
        <InlineDetailRow editInPlace label="Amount" value={bill.total || ""} numeric displayValue={Number(bill.total) ? money(bill.total, currency) : "Not set"} onSave={value => saveField({total:value})}/>
        <InlineDetailRow editInPlace label="Currency" value={currency}
          options={[...new Set([currency, ...(session.data?.currencyChoices ?? []).map(c => c.code), "PHP", "USD", "EUR", "SGD", "THB", "JPY", "GBP", "IDR"])].map(code => ({value:code,label:code}))}
          onSave={value => saveField({currency:value})}/>
        <InlineDetailRow editInPlace calendar label="Date" value={bill.billDate.slice(0,10)}
          displayValue={dateLabel(bill.billDate)} onSave={value => saveField({billDate:value})}/>
        {bill.categoryName && <View style={{flexDirection:"row",alignItems:"center",minHeight:48,paddingHorizontal:12,gap:8}}>
          <Text style={{width:70,fontSize:12,color:colors.muted}}>Category</Text>
          <View style={{flex:1,flexDirection:"row",alignItems:"center",justifyContent:"flex-end",gap:6}}>
            <CategoryMark name={bill.categoryName}/>
            <Text style={{flexShrink:1,textAlign:"right",fontSize:13,color:colors.ink}}>{bill.categoryName}</Text>
          </View>
        </View>}
        {editablePayer && <InlineDetailRow editInPlace label="Paid By" value={payer}
          displayValue={people.find(p => p.id === payer)?.name ?? "Choose payer"}
          options={people.map(p => ({value:p.id,label:p.name}))}
          onSave={payerId => local
            ? local.queue.setPayer(bill.id, Number(payerId))
            : edit({payerId})}/>}
      </DetailRows>
      {!bill.transactionId && bill.rawPayload?.directEntryWorkspaceId === session.profileId && Number(bill.total) > 0 &&
          <PlanAction title="Add to Transactions" disabled={busy || changed} onPress={() => void action(`split-bills/${bill.id}`, "PATCH", {addToTransactions:true})}/>}
      {addingPerson ? (
        <Card>
          <Field
            label="Person Name"
            value={personName}
            onChangeText={setPersonName}
          />
          <PlanAction
            title="Add Person"
            onPress={() => {
              const name = personName.trim();
              if (
                !name ||
                people.some((p) => p.name.toLowerCase() === name.toLowerCase())
              ) {
                setError("Choose a distinct person name.");
                return;
              }
              if(local) void local.queue.addPerson(bill.id,name).catch(report);
              else {
                const next=[...addedParticipants,{id:`person-${Date.now()}-${Math.random().toString(36).slice(2)}`,name}];
                setAddedParticipants(next);
                void edit({addedParticipants:next}).catch(report);
              }
              setPersonName("");
              setAddingPerson(false);
            }}
          />
        </Card>
      ) : null}
      <SplitItemGrid billTotal={bill.total} selfName={user?.fullName || "You"}
        people={people.map((p) => ({
          ...p,
          avatarUrl:
            /^(you|me)$/i.test(p.name) || p.name === user?.fullName
              ? user?.imageUrl
              : peopleProfiles.find((profile) => profile.name === p.name)
                  ?.avatarUrl,
        }))}
        onAddPerson={() => setAddingPerson(true)}
        items={items.map(i=>receiptGridLine(i,originalItems))}
        adjustment={reviewingLines || local ? 0 : adjustment}
        amountsPending={amountsPending}
        currency={currency}
        onChange={(next) => {
            if(local) return void local.queue.update(bill.id,{items:next}).catch(report);
            const rows=next.map(i=>receiptGridLine(i,originalItems,true)).map((item,index)=>({...item,id:item.id??`new-${index}`,
              splitMethod:item.splitMethod??"equal",allocations:item.allocations??[]}));
            setItems(rows);
            void edit(reviewingLines ? {reviewItems:rows} : {items:rows},450).catch(report);
          }}
      />
      {local?.row.remote?.preview.currencyWarning && !local.row.edited.currency && !local.row.approved
        ? <Notice>{local.row.remote.preview.currencyWarning}</Notice> : null}
      {amountsPending ? <Notice>{local ? issue(local.row) : "Check the amount and line items before splitting this receipt."}</Notice> : null}
      {local?.row.inferredFee && !local.row.approved && <Notice>Check the service charge. Clover estimated it from the difference.</Notice>}
      {error ? <Notice>{error}</Notice> : null}
      {message ? <Body>{message}</Body> : null}
      {shareUrl ? (
        <>
        <Text selectable style={{color:colors.ink}}>{shareMessage}</Text>
        <PlanAction
          title="Share payment request"
          onPress={() =>
            void sharePayment(shareMessage,shareImages).catch(() =>
              setError("Unable to open sharing. Please try again."),
            )
          }
        />
        {shareImages.map((p,i)=>p.qrImageData && <PlanAction key={i} title={"Share QR "+(i+1)} onPress={()=>void shareQR(p.qrImageData!).catch(()=>setError("Unable to share QR code."))}/>)}
        </>
      ) : null}
      <Body muted={false}>
        {"People and balances"}
      </Body>
      <ScrollView horizontal>
        <View style={{ minWidth: 510 }}>
          <View style={{ flexDirection: "row", paddingVertical: 10 }}>
            {["Person", "Paid", "Share", "Owed"].map((label, i) => (
              <Text
                key={label}
                style={{ width: i === 0 ? 174 : 112, color: colors.muted }}
              >
                {label}
              </Text>
            ))}
          </View>
          {(local ? people.map((p,i)=>({...p,paid:i===payerIndex?Number(bill.total)||0:0,owed:instantTotals[p.id]??0,balance:0})) : preview?.participants ?? bill.settlement?.participants ?? []).map(
            (p) => {
              const paid = p.paid;
              const share = changed ? (instantTotals[p.id] ?? 0) : p.owed;
              const settled = (bill.transferSettlements ?? []).reduce(
                (sum, t) =>
                  sum +
                  (t.fromParticipantId === p.id
                    ? Number(t.amount)
                    : t.toParticipantId === p.id
                      ? -Number(t.amount)
                      : 0),
                0,
              );
              const balance = paid - share + settled;
              return (
                <View
                  key={p.id}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    paddingVertical: 10,
                    borderBottomWidth: 1,
                    borderColor: colors.line,
                  }}
                >
                  <View
                    style={{
                      width: 174,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <PersonAvatar
                      name={p.name}
                      imageUrl={
                        /^(you|me)$/i.test(p.name) || p.name === user?.fullName
                          ? user?.imageUrl
                          : peopleProfiles.find(
                              (person) => person.name === p.name,
                            )?.avatarUrl
                      }
                    />
                    <Text style={{ flex: 1, color: colors.ink }}>{p.name}</Text>
                  </View>
                  {[
                    money(String(paid), currency),
                    amountsPending ? "—" : money(String(share), currency),
                    amountsPending || (local && people.length<2) ? "—" : Math.abs(balance) < 0.005
                      ? "Settled"
                      : `${balance > 0 ? "Is owed" : "Owes"} ${money(String(Math.abs(balance)), currency)}`,
                  ].map((v, i) => (
                    <Text key={i} style={{ width: 112, color: colors.ink }}>
                      {v}
                    </Text>
                  ))}
                </View>
              );
            },
          )}
        </View>
      </ScrollView>
      {local ? <>
        {local.row.error && !local.row.conflict && session.offlineStatus.online &&
          <PlanAction title="Retry sync" onPress={()=>void local.queue.run(bill.id,true)}/>}
        {(!local.row.remote || local.row.error || local.row.deferred) && <Body>{syncStatus(local.row,session.offlineStatus.online)}</Body>}
        {needsApproval(local.row) && <PlanAction title={local.row.remote?.preview.currencyWarning && !local.row.edited.currency ? "Confirm currency and items" : "Confirm items"} tone="primary"
          disabled={!!local.row.posting || !!issue(local.row)}
          onPress={()=>void local.queue.update(bill.id,{},true).then(local.close).catch(report)}/>}
      </> : <>
      {failed && <PlanAction title="Retry saving" onPress={()=>void edit({}).catch(report)}/>}
      {reviewingLines && <PlanAction title="Confirm items" tone="primary"
        disabled={busy || writing || failed || amountsPending}
        onPress={()=>void edit({items,total:bill.total,reviewedReceipt:true,
          ...(bill.rawPayload?.receiptDateMissing ? {billDate:bill.billDate.slice(0,10)} : {})}).catch(report)}/>}
      {bill.resolved ? (
        <Notice>
          Bill resolved. Payment reminders stopped; no payment recorded.
        </Notice>
      ) : changed ? (
        <Body>
          {failed ? "Changes haven’t synced." : writing ? "Saving…" : "Check the items before requesting payment."}
        </Body>
      ) : (
        <>
          {(bill.settlement?.transfers.length ?? 0) > 0 && (
            <>
              {bill.group?.id && <GroupPaymentRequest key={bill.group.id} groupId={bill.group.id} label="Request Payment · simplified group"/>}
              <Button title={showWhole?"Close whole bill":"Request for whole bill"} onPress={()=>setShowWhole(!showWhole)}/>
              {showWhole && <Card>
                <PlanAction title={original?"Simplify Debts":"Simplify Debts ✓ · Show original"} onPress={()=>setOriginal(!original)}/>
                {whole.choices.map(p=><PlanAction key={p.id} title={(whole.selected.includes(p)?"☑ ":"☐ ")+p.label}
                  onPress={()=>setWholeIds(whole.selected.includes(p)?whole.selected.filter(x=>x.id!==p.id).map(x=>x.id):[...whole.selected.map(x=>x.id),p.id])}/>)}
                <Text selectable style={{color:colors.ink}}>{wholeMessage}</Text>
                <Button title="Share" onPress={()=>void sharePayment(wholeMessage,whole.selected).catch(()=>setError("Couldn’t open sharing."))}/>
                {whole.selected.map(p=>p.qrImageData && <PlanAction key={p.id} title={"Share "+p.label+" QR"} onPress={()=>void shareQR(p.qrImageData!).catch(()=>setError("Unable to share QR code."))}/>)}
              </Card>}
            </>
          )}
          {bill.settlement?.transfers.map((t) => (
            <Card key={`${t.fromParticipantId}-${t.toParticipantId}`}>
              <Body>{t.fromParticipantName} → {t.toParticipantName} · {money(String(t.amount), bill.currency)}</Body>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Button
                title="Request this transfer"
                onPress={() => {
                  setPaymentOptionsOpen(false);
                  const matching = forPayee(t.toParticipantName,bill.currency);
                  const preferred = matching.find(p=>p.isDefault) ?? matching[0];
                  setPaymentProfileIds(preferred ? [preferred.id] : []);
                  setExtraBills([]);
                  setRequestCurrency(bill.currency);
                  setBillAmount("");
                  setRequest(t);
                  setRequestAmount(String(t.amount));
                  setNote("");
                }}
              />
              <PlanAction
                title="Paid"
                onPress={() => setConfirm(t)}
              />
              </View>
            </Card>
          ))}
        </>
      )}
      {request ? (
        <Card>
          {bill.group?.id && <Body>Individual transfer · use the group request for simplified debts.</Body>}
          <Body muted={false}>Request From</Body>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <PersonAvatar
              name={request.toParticipantName}
              imageUrl={
                /^(you|me)$/i.test(request.toParticipantName) ||
                request.toParticipantName === user?.fullName
                  ? user?.imageUrl
                  : peopleProfiles.find(
                      (p) => p.name === request.toParticipantName,
                    )?.avatarUrl
              }
            />
            <Body muted={false}>{request.toParticipantName}</Body>
          </View>
          <Body>Request To: {request.fromParticipantName}</Body>
          <ChoiceField
            label="Currency"
            value={requestCurrency}
            options={Array.from(
              new Set([
                bill.currency,
                ...paymentProfiles.map((p) => p.currency),
                ...(session.data?.currencyChoices ?? []).map((c) => c.code),
                "PHP",
                "USD",
                "IDR",
                "SGD",
                "EUR",
                "GBP",
                "THB",
                "JPY",
              ]),
            ).map((c) => ({ value: c, label: c }))}
            onChange={(c) => {
              setRequestCurrency(c);
              setRequestAmount("");
              setBillAmount("");
              setPaymentProfileIds([]);
              setExtraBills([]);
            }}
          />
          {requestCurrency !== bill.currency ? (
            <Field
              label={`Amount Settled in ${bill.currency}`}
              value={billAmount}
              keyboardType="decimal-pad"
              onChangeText={setBillAmount}
            />
          ) : null}
          <Field
            label="Agreed Amount"
            value={requestAmount}
            keyboardType="decimal-pad"
            onChangeText={setRequestAmount}
          />
          {candidates.length ? (
            <Body muted={false}>
              Include other bills for {request.fromParticipantName}
            </Body>
          ) : null}
          {candidates.map((entry) => (
            <Pressable
              key={entry.bill.id}
              accessibilityRole="checkbox"
              accessibilityState={{
                checked: extraBills.includes(entry.bill.id),
              }}
              onPress={() =>
                setExtraBills((ids) =>
                  ids.includes(entry.bill.id)
                    ? ids.filter((id) => id !== entry.bill.id)
                    : [...ids, entry.bill.id],
                )
              }
            >
              <Body>
                {extraBills.includes(entry.bill.id) ? "☑" : "☐"}{" "}
                {entry.bill.title} ·{" "}
                {money(String(entry.transfer.amount), entry.bill.currency)}
              </Body>
            </Pressable>
          ))}
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: paymentOptionsOpen }}
            onPress={() => setPaymentOptionsOpen((v) => !v)}
          >
            <Body muted={false}>Payment Option ⌄</Body>
            <Body>{availableProfiles.filter(p=>paymentProfileIds.includes(p.id)).map(p=>p.label).join(", ") || "Choose payment methods"}</Body>
          </Pressable>
          {paymentOptionsOpen ? (
            <>
              {availableProfiles.map((profile) => (
                <Pressable
                  key={profile.id}
                  accessibilityRole="checkbox"
                  accessibilityState={{
                    checked: paymentProfileIds.includes(profile.id),
                  }}
                  onPress={() => {
                    setPaymentProfileIds(ids=>ids.includes(profile.id) ? ids.filter(id=>id!==profile.id) : [...ids,profile.id]);
                  }}
                  style={{
                    padding: 14,
                    borderWidth: 1,
                    borderRadius: 12,
                    borderColor:
                      paymentProfileIds.includes(profile.id)
                        ? colors.teal
                        : colors.line,
                  }}
                >
                  <PaymentOptionMark
                    provider={profile.provider}
                    identity={profile}
                    label={`${paymentProfileIds.includes(profile.id) ? "☑" : "☐"} ${profile.label}`}
                    selected={paymentProfileIds.includes(profile.id)}
                  />
                </Pressable>
              ))}
              {!availableProfiles.length ? (
                <Body>
                  Save bank details or a QR image in Payments so they appear
                  with your request.
                </Body>
              ) : null}
              <PlanAction
                title="+ Add Payment Option"
                onPress={onManagePaymentOptions}
              />
            </>
          ) : null}
          <Field label="Note" value={note} onChangeText={setNote} />
          <PlanAction
            title="Cancel request"
            disabled={busy}
            onPress={() => setRequest(null)}
          />
          <PlanAction
            title={busy ? "Preparing…" : "Choose contact or share"}
            tone="primary"
            disabled={
              busy ||
              !availableProfiles.some(
                (profile) => paymentProfileIds.includes(profile.id),
              )
            }
            onPress={() => void prepareRequests()}
          />
        </Card>
      ) : null}
      </>}
      <PlanAction
        title="Delete bill"
        tone="delete"
        disabled={busy || writing || session.demo || !!local?.row.posting}
        onPress={local ? ()=>Alert.alert("Delete this bill?","This removes the unsynced bill and its photo.",[
          {text:"Cancel",style:"cancel"},{text:"Delete",style:"destructive",onPress:()=>void local.queue.discard(bill.id).then(local.close).catch(report)}
        ]) : onDelete}
      />
      {confirm ? (
        <Card>
          <Body>
            {`Confirm receipt of ${money(String(confirm.amount), bill.currency)} from ${confirm.fromParticipantName} for ${confirm.toParticipantName}?`}
          </Body>
          <PlanAction
            title="Cancel"
            disabled={busy}
            onPress={() => setConfirm(null)}
          />
          <PlanAction
            title="Confirm"
            tone="primary"
            disabled={busy}
            onPress={() =>
              action(
                      `split-bills/${bill.id}/transfer-settlements`,
                      "POST",
                      confirm,
                    )
            }
          />
        </Card>
      ) : null}
    </>
  );
}
