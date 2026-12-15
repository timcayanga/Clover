import { BillRows } from "./pending-split-bills";
import { useBillDeletion } from "./use-bill-deletion";
import { SplitBillQuickActions, type BillEntryMethod } from "./split-bill-quick-actions";
import { PersonContactFields, type DirectoryPerson } from "./add-split-person";
import { personLedger, netDebtLabel } from "../../shared/split-person-ledger";
import { type SavedPerson } from "./split-people-field";
import { GroupCover } from "./group-cover";
import { Ionicons } from "@expo/vector-icons";
import { GroupPaymentRequest } from "./group-payment-request";
import { ScopedPaymentRequest } from "./scoped-payment-request";
import { SplitBillRow } from "./split-bill-row";
import { displayPhoto } from "./prepare-display-photo";
import { removeUploadCopy } from "./upload";
import * as ImagePicker from "expo-image-picker";
import { TogetherToolbar } from "./together-toolbar";
import { BillEditor } from "./direct-bill-editor";
import { EntryOverlay } from "./entry-overlay";
import { onBillSaved, onContextBillEntry } from "./bill-entry-events";
import { SwipeDeleteRow } from "./swipe-delete-row";
import { Text } from "./app-text";
import { PersonAvatar } from "./person-avatar";
import { useEffect, useState } from "react";
import { View, Pressable, TextInput } from "react-native";
import { useUser } from "@clerk/expo";
import { useSession } from "./session";
import { Body, Card, Field, Notice, Screen, money, useTheme } from "./ui";
import { PlanAction, PlanHeader, PlanTabs, usePlanData } from "./plan-ui";

import { SimplifyAction, ledgerSample } from "./simplified-debts";
import {
  remainingDebts,
  participantName,
  personKey,
} from "../../shared/split-debts";

export type SplitGroup = {
  id: string;
  name: string;
  avatarUrl?: string | null;
  recorderName?: string;
  canEdit?: boolean;
  members: { id: string; name: string; previousNames?: string[] }[];
};

export function SplitGroupDetails({
  group,
  parentDeletion,
  savedPeople = [],
  onPersonSaved,
  entryScope = "split",
  circleId,
  circleCurrency,
  person,
  onClose,
  onLocalOpen,
  onBill,
  onChanged,
}: {
  parentDeletion?: ReturnType<typeof useBillDeletion>;
  group?: SplitGroup;
  circleId?: string;
  circleCurrency?: string;
  savedPeople?: SavedPerson[];
  onPersonSaved?: (updated:DirectoryPerson)=>void;
  entryScope?: "split" | "circles";
  person?: string;
  onClose: () => void;
  onLocalOpen?: (id:string)=>void;
  onBill: (id: string) => void;
  onChanged: () => void;
}) {
  const session = useSession();
  const { colors } = useTheme();
  const [adding, setAdding] = useState<BillEntryMethod | null>(null),
    [search, setSearch] = useState("");
  useEffect(
    () => onContextBillEntry(() => setAdding("upload"), entryScope),
    [entryScope],
  );

  const [tab, setTab] = useState("Bills");
  const [selectedPerson, setSelectedPerson] = useState<string | null>(null);
  const [addingPerson, setAddingPerson] = useState(false);
  const [name, setName] = useState(group?.name ?? "");
  const [members, setMembers] = useState(
    group?.members.map((m) => m.name) ?? [],
  );
  const [roster, setRoster] = useState(group?.members ?? []);
  const [memberDraft, setMemberDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const {
    data,
    setData,
    error: loadError,
    reload,
  } = usePlanData(
    `split-bills?view=ledger${group ? `&groupId=${encodeURIComponent(group.id)}` : ""}`,
    ledgerSample,
  );
  useEffect(()=>onBillSaved(id=>{if(id===session.profileId) reload();}),[session.profileId,reload]);
  const localDeletion = useBillDeletion();
  const deletion = parentDeletion ?? localDeletion;
  const bills = (data?.bills ?? []).filter(row => !deletion.hidden.has(row.id)).map((b) =>
    group ? { ...b, group: { ...group, name, members: roster } } : b,
  );
  function deleteBill(id: string) {
    return deletion.remove(id, () => {
      setData(current => current && {...current, bills: current.bills.filter(row => row.id !== id)});
      reload();
      onChanged();
    });
  }
  const debts = remainingDebts(bills);
  const { user } = useUser();
  const profileName = data?.viewerName?.trim() || user?.fullName?.trim() || "You";
  const memberName = participantName({ group: { members: roster } }, profileName).trim();
  const viewerName = personKey(memberName) === personKey(profileName) ? profileName : memberName;
  const viewer = personKey(viewerName);
  const isViewer = (name: string) =>
    /^(you|me)$/i.test(name.trim()) || personKey(name) === viewer ||
    personKey(name) === personKey(profileName);
  const editable = !!group && group.canEdit !== false && !session.demo;
  const [coverOverride, setCoverOverride] = useState<string | null | undefined>();
  const cover = coverOverride === undefined ? group?.avatarUrl : coverOverride;
  async function changeCover() {
    if (!editable || !group || busy) return;
    setBusy(true);
    setError("");
    try {
      let avatarUrl: string;
      {
        const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsEditing: true, aspect: [3, 1], quality: 0.9 });
        if (picked.canceled) return;
        const asset = picked.assets[0];
        try { avatarUrl = await displayPhoto(asset, 960, 200_000); } finally { removeUploadCopy(asset.uri); }
      }
      await session.request(`split-bill-groups/${group.id}?workspaceId=${encodeURIComponent(session.profileId)}`, {
        method: "PATCH", body: JSON.stringify({ avatarUrl }),
      });
      setCoverOverride(avatarUrl);
      onChanged();
    } catch (error) { setError(error instanceof Error ? error.message : "Unable to update cover."); }
    finally { setBusy(false); }
  }
  async function persist(nextName: string, nextMembers: string[]) {
    if (!group || busy || !editable) return;
    const title = nextName.trim(),
      names = nextMembers.map((n) => n.trim());
    if (
      !title ||
      names.some((n) => !n) || names.filter(isViewer).length > members.filter(isViewer).length ||
      new Set(names.map(personKey)).size !== names.length
    ) {
      setError("Enter a group name and distinct names for each person.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await session.request<{ group: SplitGroup }>(
        `split-bill-groups/${group.id}?workspaceId=${encodeURIComponent(session.profileId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            name: title,
            members: names.map((name, index) => ({
              name,
              id:
                roster.find((m) => personKey(m.name) === personKey(name))?.id ??
                (names.length === roster.length
                  ? roster[index]?.id
                  : undefined),
            })),
          }),
        },
      );
      setRoster(result.group.members);
      setMembers(names);
      setName(title);
      setAddingPerson(false);
      setMemberDraft("");
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to save group.");
    } finally {
      setBusy(false);
    }
  }
  function bilateral(member: string) {
    const key = personKey(member);
    return debts.filter(
      (d) =>
        (personKey(d.from) === key && personKey(d.to) === viewer) ||
        (personKey(d.to) === key && personKey(d.from) === viewer),
    );
  }
  function amountLabel(member: string, incoming: boolean) {
    const totals = new Map<string, number>();
    for (const d of bilateral(member))
      if (personKey(incoming ? d.to : d.from) === viewer)
        totals.set(d.currency, (totals.get(d.currency) ?? 0) + d.cents);
    return (
      [...totals]
        .map(([currency, cents]) => money(String(cents / 100), currency))
        .join("\n") || "—"
    );
  }
  const detail = selectedPerson ?? person;
  if (detail) {
    const key = personKey(detail);
    const contact = savedPeople.find(p => personKey(p.name) === key);
    const label = contact?.displayName || detail;
    const billsById = new Map(bills.map(bill => [bill.id,bill]));
    const ledger = personLedger(bills, detail, data?.viewerName ?? "");
    const amount = (cents:number, currency:string) => money(String(cents / 100), currency);
    const row = {flexDirection:"row" as const, alignItems:"center" as const, gap:6, paddingVertical:10,
      borderBottomWidth:1, borderColor:colors.line};
    const number = {flex:1, textAlign:"right" as const, color:colors.ink};
    return (
      <Screen>
        <PlanHeader
          title={label}
          back={selectedPerson ? () => setSelectedPerson(null) : onClose}
          add={() => setAdding("upload")}
        />
        {deletion.error && <Notice>{deletion.error}</Notice>}
        {contact?.id && <PersonContactFields key={contact.id} person={{...contact,id:contact.id}} onSaved={updated=>{onPersonSaved?.(updated);onChanged();}}/>}
        {adding ? (
          <BillEditor initialMethod={adding}
              context={{
                group,
                person: detail,
                circleId,
                currency: circleCurrency,
              }}
              onClose={() => setAdding(null)}
              onSaved={() => {
                setAdding(null);
                reload();
                onChanged();
              }}
            />
        ) : null}
        <SplitBillQuickActions onSelect={setAdding} />

        <ScopedPaymentRequest bills={bills} viewer={data?.viewerName ?? ""} person={detail}/>
        {loadError ? <Notice>{loadError}</Notice> : null}
        <BillRows onLocalOpen={onLocalOpen} people={savedPeople} includeLocal={!circleId} groupId={group?.id} person={detail} saved={ledger.rows.flatMap(entry => {
                const bill = billsById.get(entry.id);
                if (!bill) return [];
                return [{date:bill.billDate,node:<SwipeDeleteRow flush key={bill.id} label={bill.title} disabled={session.demo} immediate onOpen={() => onBill(bill.id)} onDelete={() => deleteBill(bill.id)}>
                  <SplitBillRow bill={bill} people={savedPeople} demo={session.demo} onOpen={() => onBill(bill.id)}>
                  <View style={{paddingLeft:36,paddingTop:4}}>
                    {entry.items.map((item,index) => <Text key={index} style={{color:colors.muted,fontSize:12}}>{item.name} · {money(String(item.amount),bill.currency)}</Text>)}
                    <Text style={{color:colors.muted,fontSize:12}}>Owed {amount(entry.owed,bill.currency)} · Owes {amount(entry.owes,bill.currency)}</Text>
                  </View>
                  </SplitBillRow>
                </SwipeDeleteRow>}];
              })}/>
        {data ? (<> <View>
              {ledger.totals.map(total=><View key={total.currency} style={row}><Text style={{flex:1.7,color:colors.ink}}>Total{ledger.totals.length>1 ? " · "+total.currency : ""}</Text><Text style={number}>Owed {amount(total.owed,total.currency)}</Text><Text style={number}>Owes {amount(total.owes,total.currency)}</Text></View>)}
            </View>
            {ledger.totals.filter(t=>t.net).map(t=><Body key={t.currency}>{netDebtLabel(label,t.net,amount(Math.abs(t.net),t.currency))}</Body>)}
            {ledger.rows.length ? !ledger.totals.some(t=>t.net) && <Body>All settled.</Body> : <Body>No shared bills yet.</Body>}

          </>
        ) : null}
      </Screen>
    );
  }
  return (
    <Screen>
      {adding ? (
        <BillEditor initialMethod={adding}
            context={{
              group: group
                ? {
                    ...group,
                    name,
                    members: roster,
                  }
                : undefined,
              person,
              circleId,
              currency: circleCurrency,
            }}
            onClose={() => setAdding(null)}
            onSaved={() => {
              setAdding(null);
              reload();
              onChanged();
            }}
          />
      ) : null}
      <PlanHeader
        title={name || "Group"}
        back={onClose}
        add={() => setAdding("upload")}
      />
      {group ? (
        <PlanTabs items={["Bills", "People"]} value={tab} onChange={setTab} />
      ) : null}
      {tab === "Bills" ? (
        <TogetherToolbar
          search={search}
          onSearch={setSearch}
        />
      ) : null}
      {loadError ? <Notice>{loadError}</Notice> : null}
      {deletion.error && <Notice>{deletion.error}</Notice>}
      {error ? <Notice>{error}</Notice> : null}
      {data && group && bills.length > 0 && <>
        {tab === "People" && debts.length > 0 && <Card>
          <Body muted={false}>Who pays whom · before simplification</Body>
          {bills.map(bill=> {
            const rows = remainingDebts([bill]);
            return rows.length ? <View key={bill.id}>
              <Body muted={false}>{bill.title}</Body>
              {rows.map((d,i)=><Body key={i}>{d.from} → {d.to} · {money(String(d.cents/100),d.currency)}</Body>)}
            </View> : null;
          })}
        </Card>}
        <SimplifyAction bills={bills} />
      </>}
      {group ? <GroupPaymentRequest key={group.id} groupId={group.id} /> : null}
      {!group && <ScopedPaymentRequest bills={bills} viewer={data?.viewerName ?? ""} />}
      {tab === "Bills" || person ? (
        <>
          {!group && data && <SimplifyAction bills={bills} />}
          <SplitBillQuickActions onSelect={setAdding} />
          <BillRows onLocalOpen={onLocalOpen} people={savedPeople} includeLocal={!circleId} groupId={group?.id} search={search} empty={data && !bills.length ? <Notice>No bills here yet.</Notice> : null} saved={bills
            .filter((b) => b.title.toLowerCase().includes(search.toLowerCase()))
            .map((bill) => ({date:bill.billDate,node:(
              <SwipeDeleteRow flush
                key={bill.id}
                label={bill.title}
                disabled={session.demo}
                immediate
                onOpen={() => onBill(bill.id)}
                onDelete={() => deleteBill(bill.id)}
              >
                <SplitBillRow bill={bill} people={savedPeople} demo={session.demo} onOpen={() => onBill(bill.id)}/>
              </SwipeDeleteRow>
            )}))}/>

        </>
      ) : (
        <Card>
          {group && <>
            <View style={{alignSelf:"stretch",height:100,overflow:"hidden",borderRadius:12}}>
              <GroupCover id={group.id} url={cover} style={{width:"100%",height:"100%"}} />
              {editable && <Pressable accessibilityRole="button" accessibilityLabel="Upload and crop group cover" disabled={busy} onPress={() => void changeCover()} style={{position:"absolute",right:6,bottom:6,width:44,height:44,borderRadius:22,alignItems:"center",justifyContent:"center",backgroundColor:colors.white}}>
                <Ionicons name="image-outline" size={22} color={colors.ink}/>
              </Pressable>}
            </View>
          </>}
          <Body>Group Name</Body>
          <TextInput
            accessibilityLabel="Group Name"
            key={name}
            defaultValue={name}
            editable={editable && !busy}
            onEndEditing={(e) => {
              if (e.nativeEvent.text !== name)
                void persist(e.nativeEvent.text, members);
            }}
            style={{
              color: colors.ink,
              minHeight: 44,
              borderBottomWidth: 1,
              borderColor: colors.line,
            }}
          />
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <View style={{ flex: 1.6 }}>
              <Body>Name</Body>
            </View>
            <View style={{ flex: 1 }}>
              <Body>Owes You</Body>
            </View>
            <View style={{ flex: 1 }}>
              <Body>Owed</Body>
            </View>
            <View style={{ width: 32 }} />
          </View>
          {/* The recorder is implicit. Keep the display row out of member mutations. */}
          <View style={{ flexDirection:"row", alignItems:"center", minHeight:56, borderBottomWidth:1, borderColor:colors.line }}>
            <View style={{flex:1.6, flexDirection:"row", alignItems:"center", gap:4}}>
              <PersonAvatar name={viewerName} imageUrl={user?.imageUrl} size={24}/>
              <Text style={{flex:1,color:colors.ink}}>{/^(me|you)$/i.test(viewerName) ? "You" : viewerName + " (You)"}</Text>
            </View>
            <View style={{flex:1}}><Body>—</Body></View>
            <View style={{flex:1}}><Body>—</Body></View>
            <View style={{width:32}}/>
          </View>
          {members.map((member, index) => isViewer(member) ? null : (
            <SwipeDeleteRow flush
              key={member}
              label={member}
              disabled={!editable || busy}
              onOpen={() => setSelectedPerson(member)}
              message={`Remove ${member} from this group? Their past bills are kept.`}
              onDelete={() =>
                persist(
                  name,
                  members.filter((_, i) => i !== index),
                )
              }
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  minHeight: 56,
                  borderBottomWidth: 1,
                  borderColor: colors.line,
                }}
              >
                <View
                  style={{
                    flex: 1.6,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <PersonAvatar name={member} size={24} />
                  <TextInput
                    accessibilityLabel={`Name for ${member}`}
                    defaultValue={member}
                    editable={editable && !busy}
                    onEndEditing={(e) => {
                      if (e.nativeEvent.text !== member)
                        void persist(
                          name,
                          members.map((n, i) =>
                            i === index ? e.nativeEvent.text : n,
                          ),
                        );
                    }}
                    style={{ flex: 1, color: colors.ink, minHeight: 44 }}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Body>{amountLabel(member, true)}</Body>
                </View>
                <View style={{ flex: 1 }}>
                  <Body>{amountLabel(member, false)}</Body>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`View details for ${member}`}
                  onPress={() => setSelectedPerson(member)}
                  style={{ padding: 8 }}
                >
                  <Text style={{ color: colors.teal, fontSize: 24 }}>›</Text>
                </Pressable>
              </View>
            </SwipeDeleteRow>
          ))}
          {editable ? (
            <>
              <Pressable
                accessibilityRole="button"
                onPress={() => setAddingPerson(true)}
              >
                <Text style={{ color: colors.teal, paddingVertical: 12 }}>
                  + Add Person
                </Text>
              </Pressable>
              {addingPerson ? (
                <>
                  <Field
                    label="Person’s Name"
                    value={memberDraft}
                    onChangeText={setMemberDraft}
                  />
                  {memberDraft.trim()
                    ? savedPeople
                        .filter(
                          (p) =>
                            personKey(p.name).includes(
                              personKey(memberDraft),
                            ) &&
                            !isViewer(p.name) && !members.some(
                              (m) => personKey(m) === personKey(p.name),
                            ),
                        )
                        .slice(0, 4)
                        .map((p) => (
                          <Pressable
                            key={p.name}
                            disabled={busy}
                            onPress={() => persist(name, [...members, p.name])}
                          >
                            <Body>{p.name}</Body>
                          </Pressable>
                        ))
                    : null}
                  <PlanAction
                    title="Add Person"
                    disabled={busy || !memberDraft.trim() || isViewer(memberDraft)}
                    onPress={() => persist(name, [...members, memberDraft])}
                  />
                </>
              ) : null}
              <PlanAction
                title="Delete Group"
                tone="delete"
                onPress={() => setConfirm(true)}
              />
              {confirm ? (
                <>
                  <Body>Archive this group and keep its bill history?</Body>
                  <PlanAction
                    title="Cancel"
                    onPress={() => setConfirm(false)}
                  />
                  <PlanAction
                    title="Confirm Deletion"
                    tone="delete"
                    disabled={busy}
                    onPress={async () => {
                      setBusy(true);
                      try {
                        await session.request(
                          `split-bill-groups/${group!.id}?workspaceId=${encodeURIComponent(session.profileId)}`,
                          { method: "DELETE" },
                        );
                        onChanged();
                        onClose();
                      } catch (e) {
                        setError(
                          e instanceof Error
                            ? e.message
                            : "Unable to delete group.",
                        );
                      } finally {
                        setBusy(false);
                      }
                    }}
                  />
                </>
              ) : null}
            </>
          ) : null}
        </Card>
      )}
    </Screen>
  );
}
