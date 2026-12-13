import { calendarAmount, recurringEventColors } from "../../shared/recurring-calendar-display";
import { useAdaptiveLayout } from "../src/adaptive";
import { MerchantLogo } from "../src/merchant-logo";
import { SwipeDeleteRow } from "../src/swipe-delete-row";

import { CloverEmptyState } from "../src/clover-mascot";
import { createScreenDataLoader, registerScreenRefresh } from "../src/screen-refresh";
import { DetailRows, InlineDetailRow, RecordSummary } from "../src/inline-detail-row";
import { PlanHeader } from "../src/plan-ui";
import { EntryOverlay } from "../src/entry-overlay";
import { recurringDueLabel } from "../src/recurring-due-label";
import { recurringSummaryAmounts } from "../src/recurring-summary";
import { PlanTabs } from "../src/plan-ui";
import { Text } from "../src/app-text";
import { useFocusEffect, useLocalSearchParams, useNavigation } from "expo-router";
import { useCallback, useEffect, useState, useLayoutEffect, useRef } from "react";
import { Pressable, View } from "react-native";
import { useSession } from "../src/session";
import { Choices } from "../src/transaction-entry";
import {
  Body,
  Button,
  Card,
  Field,
  Heading,
  Icon,
  Notice,
  ProfileGate,
  Screen,
  money,
  useTheme,
} from "../src/ui";
import {
  RecurringEditor,
  type RecurringItem,
  type Suggestion,
} from "../src/recurring-editor";
type Item = RecurringItem & { merchantLogoUrl?: string | null; merchantLogoNameKey?: string };
type Occurrence = Pick<
  Item,
  "id" | "title" | "kind" | "amount" | "currency"
> & { date: string; dueDate: string; completed: boolean };
type Data = {
  items: Item[];
  occurrences: Occurrence[];
  suggestions: Suggestion[];
  summaries?: Record<string, string[][]>;
};
const kinds = [
  { value: "", label: "Overview" },
  { value: "planned_payment", label: "Planned Payments" },
  { value: "debt", label: "Debt & Loans" },
  { value: "receivable", label: "Money Owed" },
  { value: "reminder", label: "Installments" },
];
export default function RecurringRoute() {
  const { profileId } = useSession();
  return <ProfileGate><Recurring key={profileId} /></ProfileGate>;
}

function Recurring() {
  const { gutter } = useAdaptiveLayout();
  const { colors, styles } = useTheme();
  const session = useSession();
  const [month, setMonth] = useState(
    () => new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  );
  const [accounts, setAccounts] = useState<{id:string;name:string;currency:string}[]>([]);
  useEffect(() => {
    let active = true;
    if (!session.demo) void session.request<{accounts:typeof accounts}>(`accounts?workspaceId=${encodeURIComponent(session.profileId)}`).then(r=>{if(active)setAccounts(r.accounts);}).catch(()=>{});
    return ()=>{active=false;};
  },[session.demo,session.profileId,session.request]);
  const [data, setData] = useState<Data | null>(null);
  const year = month.getFullYear();
  const monthKey = year + "-" + String(month.getMonth() + 1).padStart(2, "0");
  const loadedPath = useRef<string | null>(null);
  const [kind, setKind] = useState("");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState(false);
  const [account, setAccount] = useState("");
  const [day, setDay] = useState<string | null>(null);
  useEffect(() => setDay(null), [monthKey]);
  const [selected, setSelected] = useState<Item | null>(null);
  const [editor, setEditor] = useState(false);
  const { add, commitmentId } = useLocalSearchParams<{
    add?: string;
    commitmentId?: string;
  }>();
  const openedLink = useRef("");
  useFocusEffect(
    useCallback(() => {
      openedLink.current = "";
    }, [commitmentId]),
  );
  useEffect(() => {
    if (!commitmentId || openedLink.current === commitmentId || !data) return;
    const item = data.items.find((row) => row.id === commitmentId);
    if (item) {
      openedLink.current = commitmentId;
      setEditor(false);
      setSelected(item);
    }
  }, [data, commitmentId]);
  useEffect(() => {
    if (add) {
      setSelected(null);
      setSuggestion(null);
      setEditor(true);
    }
  }, [add]);
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  useFocusEffect(
    useCallback(() => {
      let active = true;
      const path = `recurring?workspaceId=${encodeURIComponent(session.profileId)}&year=${year}&calendar=year`;
      if (!session.demo && loadedPath.current !== path) {
        const cached = session.cached<Data>(path);
        if (cached) setData(cached);
      }
      setError("");
      setDay(null);
      setSelected(null);
      const load = () => session.demo
        ? Promise.resolve({ items: [], occurrences: [], suggestions: [] })
        : session.request<Data>(path);
      const refresh = createScreenDataLoader<Data>({
        load,
        active: () => active,
        apply: value => {
          loadedPath.current = path;
          setData(current => session.demo && current ? current : value);
          setError("");
        },
        error: e => setError((e as Error).message),
      });
      void refresh();
      const unregister = registerScreenRefresh("/recurring", refresh);
      return () => {
        active = false; unregister();
      };
    }, [session.demo, session.profileId, session.request, session.cached, year, revision]),
  );
  const matches = (item: Item) =>
    (!kind || item.kind === kind) &&
    (!account || item.accountName === account) &&
    item.title.toLowerCase().includes(query.toLowerCase());
  const items = data?.items.filter(matches) ?? [];
  const itemsById = new Map(items.map(item => [item.id, item]));
  const occurrences =
    data?.occurrences.filter((item) => itemsById.has(item.id) && item.date.startsWith(monthKey)) ?? [];
  const monthlyAmounts = recurringSummaryAmounts(items, occurrences, kind === "receivable");
  const dueLabel = monthlyAmounts.length
    ? monthlyAmounts.map(([currency, value]) => money(String(value), currency)).join(" · ")
    : "No amount set";
  const daysInMonth = new Date(year, month.getMonth() + 1, 0).getDate();
  const weekCount = Math.ceil((month.getDay() + daysInMonth) / 7);
  const due = occurrences.filter((item) => item.date === day);
  const amount = (item: Occurrence | Item) =>
    item.amount === null
      ? "Variable amount"
      : money(String(item.amount), item.currency);
  const renderRow = (item: Item, subtitle: string, value: string, key: string) => (
    <Pressable key={key} accessibilityRole="button" onPress={() => setSelected(item)} style={{ minHeight: 60, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line, flexDirection: "row", alignItems: "center", gap: 12 }}>
      <MerchantLogo transaction={{ merchantRaw: item.title, merchantClean: item.title, categoryName: item.categoryName, merchantLogoUrl: item.merchantLogoUrl, merchantLogoNameKey: item.merchantLogoNameKey }} size={24} />
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <Text style={{ color: colors.ink, fontFamily: "Poppins-SemiBold", fontSize: 14 }}>{item.title}</Text>
        <Text style={{ color: colors.muted, fontSize: 12 }}>{subtitle}</Text>
      </View>
      <Text style={{ color: colors.ink, fontSize: 13, maxWidth: "40%", textAlign: "right" }}>{value}</Text>
      <Icon line name="chevron-forward" size={14} />
    </Pressable>
  );
  const navigateMonth = (offset: number) =>
    setMonth(
      (value) => new Date(value.getFullYear(), value.getMonth() + offset, 1),
    );
  async function deleteRow(id: string) {
    await session.request(`recurring/${id}?workspaceId=${encodeURIComponent(session.profileId)}`, { method: "DELETE" });
    setData(current => current ? { ...current, items: current.items.filter(item => item.id !== id) } : current);
    setRevision(v => v + 1);
  }
  const mutate = async (path: string, method: string, body?: unknown) => {
    setBusy(true);
    setError("");
    try {
      if (!session.demo)
        await session.request(
          `${path}?workspaceId=${encodeURIComponent(session.profileId)}`,
          { method, ...(body ? { body: JSON.stringify(body) } : {}) },
        );
      if (session.demo && method === "DELETE")
        setData((d) =>
          d ? { ...d, items: d.items.filter((i) => i.id !== selected?.id) } : d,
        );
      setSelected(null);
      setConfirmDelete(false);
      setRevision((v) => v + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const navigation = useNavigation();
  useLayoutEffect(()=>{navigation.setOptions({headerShown:!selected});},[navigation,selected]);
  const entryOverlay = editor ? (
    <EntryOverlay onClose={() => setEditor(false)}>
      <RecurringEditor
        initial={selected}
        suggestion={suggestion}
        onClose={() => {
          setEditor(false);
          setSuggestion(null);
        }}
        onSaved={(item) => {
          if (session.demo)
            setData((d) => ({
              items: [
                ...(d?.items ?? []).filter((i) => i.id !== item.id),
                item,
              ],
              occurrences: d?.occurrences ?? [],
              suggestions: [],
            }));
          setEditor(false);
          setSuggestion(null);
          setSelected(null);
          setRevision((v) => v + 1);
        }}
      />
    </EntryOverlay>
  ) : null;
  if (selected) return (
    <Screen key={selected.id}>
      <PlanHeader title="Recurring Details" back={()=>{setSelected(null);setConfirmDelete(false);}}/>
      {entryOverlay}
      {error ? <Notice>{error}</Notice> : null}
      <RecordSummary
        icon={<MerchantLogo transaction={{ merchantRaw: selected.title, merchantClean: selected.title, categoryName: selected.categoryName, merchantLogoUrl: selected.merchantLogoUrl, merchantLogoNameKey: selected.merchantLogoNameKey }} size={32} />}
        title={selected.title}
        subtitle={selected.dueDate?.slice(0,10) || selected.date?.slice(0,10) || "No due date"}
        amount={amount(selected)}
      />
      <DetailRows>
          {[
            {label:"Name",key:"title",value:selected.title},
            {label:"Type",key:"kind",value:selected.kind,display:kinds.find(k=>k.value===selected.kind)?.label,options:kinds.filter(k=>k.value)},
            {label:"Account",key:"accountId",value:selected.accountId||"",display:selected.accountName||"No account",options:[{value:"",label:"No account"},...accounts.filter(a=>a.currency===selected.currency).map(a=>({value:a.id,label:a.name}))]},
            {label:"Status",key:"status",value:selected.status,display:selected.status[0].toUpperCase()+selected.status.slice(1),options:["active","paused","resolved"].map(value=>({value,label:value[0].toUpperCase()+value.slice(1)}))},
            {label:"Payee",key:"counterparty",value:selected.counterparty||""},
            {label:"Amount",key:"amount",value:String(selected.amount??""),display:amount(selected)},
            {label:"Due Date",key:"dueDate",value:selected.dueDate?.slice(0,10)||selected.date?.slice(0,10)||""},
            {label:"Repeat",key:"recurrence",value:selected.recurrence,options:["once","weekly","biweekly","monthly","quarterly","annual"].map(value=>({value,label:value[0].toUpperCase()+value.slice(1)}))},
            {label:"Category",key:"categoryName",value:selected.categoryName||""},
            {label:"Notes",key:"notes",value:selected.notes||""},
          ].map(field=><InlineDetailRow key={field.key} label={field.label} value={field.value} displayValue={field.display} options={field.options} numeric={field.key==="amount"} onSave={async value=>{
            if(!session.demo)await session.request(`recurring/${selected.id}?workspaceId=${encodeURIComponent(session.profileId)}`,{method:"PATCH",body:JSON.stringify({[field.key]:value||null})});
            const patch = {[field.key]:field.key==="amount"?(value?Number(value):null):value,...(field.key==="accountId"?{accountName:accounts.find(a=>a.id===value)?.name||null}:{})};
            setSelected(current=>current?{...current,...patch}:current);
            setData(current=>current?{...current,items:current.items.map(item=>item.id===selected.id?{...item,...patch}:item)}:current);
          }}/>) }
      </DetailRows>
      {selected.tracking ? <>
            <Heading>Payment Details</Heading>
            <DetailRows>
            {([
              {key:"paymentAmount",label:"Payment",numeric:true},
              {key:"totalPayments",label:"Payments",numeric:true},
              {key:"paymentsMade",label:"Paid",numeric:true},
              {key:"endDate",label:"End Date",numeric:false},
              {key:"interestRate",label:"Rate (%)",numeric:true},
              {key:"reference",label:"Reference",numeric:false},
            ] as const).map(field=><InlineDetailRow key={field.key} label={field.label} value={String(selected.tracking?.[field.key]??"")} numeric={field.numeric} onSave={async value=>{
              if(!selected.tracking)return;
              const tracking={...selected.tracking,[field.key]:field.numeric?(value?Number(value):field.key==="paymentsMade"?0:null):value|| (field.key==="reference"?"":null)};
              if(!session.demo)await session.request(`recurring/${selected.id}?workspaceId=${encodeURIComponent(session.profileId)}`,{method:"PATCH",body:JSON.stringify({tracking})});
              setSelected(current=>current?{...current,tracking}:current);
              setData(current=>current?{...current,items:current.items.map(item=>item.id===selected.id?{...item,tracking}:item)}:current);
            }}/>) }
            </DetailRows>
      </> : null}
      <Card>
          {occurrences
            .filter((o) => o.id === selected.id)
            .map((o) => (
              <View key={o.date} style={{ gap: 8 }}>
                <Body>
                  {o.date} · {o.completed ? "Completed" : "Due"}
                </Body>
                <Button
                  title={`${o.completed ? "Undo completion" : "Mark completed"} · ${o.date}`}
                  secondary
                  disabled={busy}
                  onPress={() =>
                    void mutate(
                      `recurring/${selected.id}/completion`,
                      "PATCH",
                      { dueDate: o.dueDate, completed: !o.completed },
                    )
                  }
                />
              </View>
            ))}
          <Body>
            Completion tracks this payment only; it does not create a
            transaction or move money.
          </Body>
          <Button
            title="Delete recurring"
            secondary
            onPress={() => setConfirmDelete(true)}
          />
          {confirmDelete ? (
            <Notice>
              <Body>
                Delete this schedule and its completion history? Existing
                transactions stay unchanged.
              </Body>
              <Button
                title="Confirm recurring deletion"
                disabled={busy}
                onPress={() =>
                  void mutate(`recurring/${selected.id}`, "DELETE")
                }
              />
              <Button
                title="Keep recurring"
                secondary
                disabled={busy}
                onPress={() => setConfirmDelete(false)}
              />
            </Notice>
          ) : null}

        </Card>
    </Screen>
  );
  return (
    <Screen layout="dashboard">
      {entryOverlay}
      <PlanTabs
        items={kinds.map((item) => item.label)}
        value={kinds.find((item) => item.value === kind)?.label ?? "Overview"}
        onChange={(label) =>
          setKind(kinds.find((item) => item.label === label)?.value ?? "")
        }
      />
      {filters ? (
        <Card>
          <Body>Account</Body>
          <Choices
            options={[
              { value: "", label: "All accounts" },
              ...Array.from(
                new Set(
                  data?.items
                    .map((item) => item.accountName)
                    .filter((name): name is string => Boolean(name)),
                ),
              ).map((name) => ({ value: name, label: name })),
            ]}
            value={account}
            onChange={setAccount}
          />
        </Card>
      ) : null}
      {error ? (
        <Notice>{error}</Notice>
      ) : !data ? (
        <Body>Loading recurring…</Body>
      ) : (
        <>

          <View style={{gap:8}}>
            <Text
              style={{
                color: colors.ink,
                fontFamily: "Poppins-SemiBold",
                fontSize: 16,
              }}
            >
              Payment calendar
            </Text>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                flexWrap: "nowrap",
                gap: 2,
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Today"
                onPress={() =>
                  setMonth(
                    new Date(
                      new Date().getFullYear(),
                      new Date().getMonth(),
                      1,
                    ),
                  )
                }
                style={{
                  paddingHorizontal: 4,
                  minHeight: 44,
                  justifyContent: "center",
                }}
              >
                <Text style={{ color: colors.teal, fontSize: 12 }}>Today</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Previous month"
                onPress={() => navigateMonth(-1)}
                style={styles.iconButton}
              >
                <Icon name="chevron-back" size={18} />
              </Pressable>
              <View
                style={{
                  flex: 1,
                  minWidth: 0,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 3,
                }}
              >
                <Icon line name="calendar-outline" size={14} />
                <Text style={{ flexShrink: 1, color: colors.ink, fontSize: 12 }}>
                  {month.toLocaleDateString(undefined, {
                    month: "long",
                    year: "numeric",
                  })}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Next month"
                onPress={() => navigateMonth(1)}
                style={styles.iconButton}
              >
                <Icon name="chevron-forward" size={18} />
              </Pressable>
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", marginHorizontal:-gutter, borderTopWidth:1, borderColor:colors.line }}>
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(
                (name, index) => (
                  <Text
                    key={index}
                    style={{
                      width: "14.2857%",
                      color: colors.muted,
                      textAlign: "center",
                      borderBottomWidth: 1, borderColor: colors.line,
                      paddingBottom: 8,
                      fontSize: 10,
                    }}
                  >
                    {name}
                  </Text>
                ),
              )}
              {Array.from({ length: weekCount * 7 }, (_, cell) => {
                  const index = cell - month.getDay();
                  const cellStyle = {width:"14.2857%" as const, minHeight:86, padding:1, borderRightWidth:1, borderBottomWidth:1, borderColor:colors.line};
                  if (index < 0 || index >= daysInMonth) return <View key={`blank-${cell}`} style={cellStyle}/>;
                  const date = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, "0")}-${String(index + 1).padStart(2, "0")}`;
                  const bills = occurrences.filter(
                    (item) => item.date === date,
                  );
                  return (
                    <Pressable
                      key={date}
                      accessibilityRole="button"
                      accessibilityLabel={`${date}, ${bills.length} bills due. Show full list`}
                      onPress={() => setDay(date)}
                      style={{
                        ...cellStyle,
                        backgroundColor:
                          day === date ? colors.pale : colors.white,
                      }}
                    >
                      <Text style={{ color: colors.ink, fontSize: 12, textAlign:"center" }}>
                        {index + 1}
                      </Text>
                      {bills.slice(0, 2).map((item) => (
                        <View key={item.id} style={{ backgroundColor: recurringEventColors[item.kind] ?? "#007581", borderRadius: 2, paddingHorizontal: 2, marginTop: 3 }}>
                          <Text
                            numberOfLines={1}
                            style={{ color: "white", fontSize: 10 }}
                          >
                            {item.title}
                          </Text>
                          <Text
                            numberOfLines={1}
                            style={{ color: "white", fontSize: 10 }}
                          >
                            {calendarAmount(item.amount,item.currency)}
                          </Text>
                        </View>
                      ))}
                      {bills.length > 2 ? (
                        <Text style={{ color: colors.teal, fontSize: 10 }}>
                          +{bills.length - 2}
                        </Text>
                      ) : null}
                    </Pressable>
                  );
                },
              )}
            </View>
            {day ? (
              <View style={{ gap: 8 }}>
                <Body muted={false}>{day} · All bills due</Body>
                {due.length ? (
                  due.map((item) => (
                    <SwipeDeleteRow key={item.id} label={item.title} disabled={session.demo} message={`Delete "${item.title}" and its completion history? Existing transactions stay unchanged.`} onOpen={() => setSelected(items.find(row => row.id === item.id) ?? null)} onDelete={() => deleteRow(item.id)}>
                    <Button
                      title={`${item.title} · ${amount(item)}`}
                      secondary
                      onPress={() =>
                        setSelected(
                          items.find((record) => record.id === item.id) ?? null,
                        )
                      }
                    />
                    </SwipeDeleteRow>
                  ))
                ) : (
                  <CloverEmptyState compact pose="calendar">No bills due.</CloverEmptyState>
                )}
              </View>
            ) : null}
          </View>
          {kind ? (
            <View style={{ flexDirection: "row", gap: 8 }}>
              {data.summaries?.[({ planned_payment: "planned", debt: "debt", receivable: "owed", reminder: "installments" } as Record<string, string>)[kind]]?.slice(0, 2).map(([label, value]) => (
                <Card key={label} style={{ flex: 1, minWidth: 0, backgroundColor: colors.pale, alignItems: "center", padding: 10 }}>
                  <Text style={[styles.sectionTitle, { fontSize: 12, textAlign: "center" }]}>{label}</Text>
                  <Text style={{ color: colors.teal, fontFamily: "Poppins-SemiBold", textAlign: "center" }}>{/^(due this month|this month)$/i.test(label) ? dueLabel : value}</Text>
                </Card>
              ))}
            </View>
          ) : (
            <Card>
              <Text style={styles.sectionTitle}>Due This Month</Text>
              <Text style={{ color: colors.teal, fontFamily: "Poppins-SemiBold", fontSize: 18 }}>{dueLabel}</Text>
              {occurrences.filter(o => o.kind !== "receivable").map(o => {
                const item = itemsById.get(o.id);
                return item && renderRow(item, o.date, amount(o), o.id + o.date);
              })}
              {!occurrences.some(o => o.kind !== "receivable") && <Body>No payments scheduled.</Body>}
            </Card>
          )}
          {data.suggestions?.length ? (
            <Card>
              <Text
                accessibilityRole="header"
                style={{
                  color: colors.ink,
                  fontFamily: "Poppins-SemiBold",
                  fontSize: 16,
                }}
              >
                Review suggestions
              </Text>
              {data.suggestions.map((s) => (
                <View key={s.id} style={{ gap: 8 }}>
                  <Body muted={false}>
                    {s.title} · {s.confidence}% confidence
                  </Body>
                  <Body>{s.reason}</Body>
                  <Button
                    title={`Review ${s.title}`}
                    secondary
                    onPress={() => {
                      setSelected(null);
                      setSuggestion(s);
                      setEditor(true);
                    }}
                  />
                  <Button
                    title={`Dismiss ${s.title}`}
                    secondary
                    disabled={busy}
                    onPress={() =>
                      void mutate("recurring-suggestions/dismiss", "POST", {
                        suggestionId: s.id,
                      })
                    }
                  />
                </View>
              ))}
            </Card>
          ) : null}
          <Card>
            <Text
              style={{
                color: colors.ink,
                fontFamily: "Poppins-SemiBold",
                fontSize: 16,
              }}
            >
              All Recurring
            </Text>
            {items.length ? (
              items.map((item) => (
                <SwipeDeleteRow key={item.id} label={item.title} disabled={session.demo} message={`Delete "${item.title}" and its completion history? Existing transactions stay unchanged.`} onOpen={() => setSelected(item)} onDelete={() => deleteRow(item.id)}>{renderRow(item, [item.accountName, recurringDueLabel(item, occurrences)].filter(Boolean).join(" · "), amount(item), item.id)}</SwipeDeleteRow>
              ))
            ) : (
              <CloverEmptyState pose="calendar">No recurring items yet. Add a bill or regular payment to get started.</CloverEmptyState>
            )}
          </Card>
        </>
      )}

    </Screen>
  );
}
