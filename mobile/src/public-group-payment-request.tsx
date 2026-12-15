import { useCallback, useEffect, useState } from "react";
import { Alert, ScrollView, View } from "react-native";
import * as WebBrowser from "expo-web-browser";
import { planBreakdown, groupOutstandingTotals, groupPaymentTable, type GroupPaymentBreakdown } from "../../shared/group-payment-request";
import { useAccess } from "./access";
import { GroupPaymentMethods } from "./group-payment-methods";
import { PersonAvatar } from "./person-avatar";
import { PlanAction, PlanHeader } from "./plan-ui";
import { Body, Card, Notice, Screen, money, useTheme } from "./ui";

export function PublicGroupPaymentRequest({ token, origin }: { token: string; origin: string | null }) {
  const access = useAccess();
  const { colors } = useTheme();
  const [data, setData] = useState<GroupPaymentBreakdown>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const endpoint = `${origin}/api/split-bill-group-requests/${encodeURIComponent(token)}`;

  const load = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(endpoint, { signal, cache: "no-store" });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error ?? "Group payment request unavailable.");
    if (!signal?.aborted) setData(payload);
  }, [endpoint]);

  useEffect(() => {
    if (!origin) {
      setError("This group payment link is incomplete.");
      return;
    }
    const controller = new AbortController();
    void load(controller.signal).catch(() => {
      if (!controller.signal.aborted) setError("Group payment request unavailable.");
    });
    return () => controller.abort();
  }, [load, origin]);

  async function report(person: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ person }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Couldn’t report payment.");
      await load();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Couldn’t report payment.");
    } finally {
      setBusy(false);
    }
  }

  if(data?.plan) return <Screen layout="dashboard">
    <PlanHeader title={data.group}/>
    <Card>{planBreakdown(data.plan,(a,c)=>money(String(a),c)).map((row,i)=><Body key={i} muted={false}>{row}</Body>)}</Card>
    <GroupPaymentMethods options={data.paymentOptions}/>
  </Screen>;
  return <Screen layout="dashboard">
    <PlanHeader title={data?.group ?? "Group payment request"} />
    {error ? <Notice>{error}</Notice> : null}
    {!data && !error && <Body>Loading group breakdown…</Body>}
    {data && <>
      <Card>
        <Body muted={false}>Group breakdown</Body>
        <Body>After you send your payment, tap Paid next to your name.</Body>
        <ScrollView horizontal showsHorizontalScrollIndicator>
          <View>
            <View style={{ flexDirection: "row", alignItems: "center" }}>
              <View style={{ width: 110, padding: 8 }}><Body muted={false}>Bill</Body></View>
              {data.people.map(({ name, anchor }) => (
                <View key={anchor} style={{ width: 104, alignItems: "center", padding: 8 }}>
                  <PersonAvatar name={name} />
                  <Body muted={false}>{name}</Body>
                </View>
              ))}
            </View>
            {groupPaymentTable(data.people).map(({ key, title, items, shares }) => (
              <View key={key} style={{ flexDirection: "row", borderTopWidth: 1, borderColor: colors.line }}>
                <View style={{ width: 110, padding: 8 }}>
                  <Body muted={false}>{title}</Body>
                  {items.size > 0 && <Body>{[...items].join(" · ")}</Body>}
                </View>
                {data.people.map(({ anchor }) => (
                  <View key={anchor} style={{ width: 104, alignItems: "center", padding: 8 }}>
                    {shares.get(anchor)?.map((bill, index) => <View key={index}>
                      <Body>{money(bill.amount, bill.currency)}</Body>
                      {bill.status !== "requested" && <Body>{bill.status === "paid" ? "Confirmed" : bill.status === "payment_reported" ? "Reported" : "Closed"}</Body>}
                    </View>) ?? <Body>—</Body>}
                  </View>
                ))}
              </View>
            ))}
            <View style={{ flexDirection: "row", borderTopWidth: 1, borderColor: colors.line }}>
              <View style={{ width: 110, padding: 8 }}><Body muted={false}>Still to pay</Body></View>
              {data.people.map(({ name, anchor, bills }) => {
                const totals = groupOutstandingTotals(bills);
                return <View key={anchor} style={{ width: 104, padding: 8, gap: 6, alignItems: "center" }}>
                  {totals.length > 0 ? <>
                    {totals.map(({ currency, cents }) => <Body key={currency} muted={false}>{money(String(cents / 100), currency)}</Body>)}
                    <PlanAction title="Paid" tone="primary" disabled={busy}
                      onPress={() => Alert.alert("Report payment", `Have you sent the full outstanding share for ${name}?`, [
                        { text: "Cancel", style: "cancel" },
                        { text: "Yes, report payment", onPress: () => void report(anchor) },
                      ])} />
                  </> : bills.some(({ status }) => status === "payment_reported") ? <Body>Reported · awaiting confirmation</Body>
                    : bills.every(({ status }) => status === "paid") ? <Body>Confirmed</Body> : null}
                </View>;
              })}
            </View>
          </View>
        </ScrollView>
      </Card>
      <GroupPaymentMethods options={data.paymentOptions} />
      {!access.active && <Card>
        <Body muted={false}>Split your next bill with Clover</Body>
        <PlanAction title="Sign up for Clover" tone="primary" onPress={() => {
          if (origin) void WebBrowser.openBrowserAsync(`${origin}/sign-up`);
        }} />
      </Card>}
    </>}
  </Screen>;
}
