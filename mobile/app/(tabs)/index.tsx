import { currencyMark } from "../../../shared/currency-mark";
import { clearWidgetSnapshot, hiddenBalancesKey } from "../../src/widget-snapshot";
import { HomePendingSplitBills } from "../../src/home-pending-split-bills";
import { calendarDay, dateInTimeZone, paymentCountdown, shortPaymentDate } from "../../../shared/home-return";
import { nativeStartup } from "../../src/startup-timing";
import { Modal } from "../../src/adaptive-modal";
import { AdaptiveGrid } from "../../src/adaptive";
import { mergeHomeDetails, type HomeDetails, type HomeSections } from "../../src/home-sections";
import { refreshScreen, registerScreenRefresh } from "../../src/screen-refresh";
import { HomeAdviser } from "../../src/home-adviser";
import type { HomeInsight } from "../../../shared/home-adviser-insights";
import { homePeriodLabel } from "../../src/home-period-label";
import { Text } from "../../src/app-text";
import { HomeQuickAccess } from "../../src/home-quick-access";
import { HomeChart } from "../../src/home-chart";
import { router, useFocusEffect, useNavigation } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import * as SecureStore from "expo-secure-store";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ScrollView, Platform, Pressable, View } from "react-native";
import { useSession } from "../../src/session";
import { ApiError } from "../../src/api";
import {
  AppHeader,
  Heading,
  Body,
  Button,
  Card,
  CategoryMark,
  Icon,
  Notice,
  Screen,
  money,
  useTheme,
} from "../../src/ui";
type Totals = { income: number; expense: number };
type HomeReport = Totals & { previous?: Totals; days: (Totals & { date: string })[] };
type HomeData = HomeSections & {
  insights?: HomeInsight[];
  nextSteps?: { id: string; title: string; description: string; count: number; href: string }[];
  currencyReports?: { currency: string; weekly: HomeReport; monthly: HomeReport }[];
  heroTotals?: { current: {income: string | null; expense: string | null}; previous: {income: string | null; expense: string | null} };
  currencies?: string[];
  reviewCount?: number | null;
  categories?: { name: string; amount: number }[];
  budgets?: {
    id: string;
    name: string;
    currency: string;
    actualAmount: number;
    targetAmount: number;
    progressPercent: number;
    statusLabel: string;
    periodLabel: string;
    isAtRisk: boolean;
  }[];
  currency: string;
  balance: number | null;
  month: Totals;
  previousMonth: Totals;
  weekly: Totals & { previous?: Totals; days: (Totals & { date: string })[] };
  monthly: Totals & { previous?: Totals; days: (Totals & { date: string })[] };
  overdue?: HomePayment[];
  upcoming: HomePayment[];
};

type HomePayment = {
  id: string; commitmentId?: string; dueDate?: string; title: string;
  amount: string | null; date: string; currency?: string; categoryName?: string | null;
};

export default function Home() {
  const { colors, styles, dark } = useTheme();
  const session = useSession();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const savingRef = useRef(false);
  const [paymentError, setPaymentError] = useState("");
  async function markPaid(item: HomePayment) {
    if (!item.commitmentId || !item.dueDate || savingRef.current) return;
    savingRef.current = true;
    setSaving(item.id);
    setPaymentError("");
    try {
      await session.request(`recurring/${encodeURIComponent(item.commitmentId)}/completion?workspaceId=${encodeURIComponent(session.profileId)}`, {
        method: "PATCH", body: JSON.stringify({ dueDate: item.dueDate, completed: true }),
      });
      if (!await refreshScreen("/")) setPaymentError("Payment marked paid. Refresh Home to update the list.");
    } catch {
      setPaymentError("Couldn't confirm this payment. Refresh Home and try again.");
    } finally {
      savingRef.current = false;
      setSaving(null);
    }
  }
  const [today, setToday] = useState(() => dateInTimeZone());
  useEffect(() => { const timer = setInterval(() => setToday(dateInTimeZone()), 60000); return () => clearInterval(timer); }, []);
  const [detailsError, setDetailsError] = useState(false);
  const [hidden, setHidden] = useState(true);
  const profileCurrency = session.data?.defaultCurrency ?? "PHP";
  const [currency, setCurrency] = useState(profileCurrency);
  const basePath = `home?workspaceId=${encodeURIComponent(session.profileId)}&currency=${currency}`;
  const readSnapshot = () => {
    const overview = session.cached<HomeData>(`${basePath}&section=overview`);
    return overview ? mergeHomeDetails(overview, session.cached<HomeDetails>(`${basePath}&section=details`)) : null;
  };
  const [snapshot, setSnapshot] = useState(() => ({ path: basePath, value: readSnapshot() }));
  // Never paint another currency/Profile's balances while the focus effect catches up.
  const data = (snapshot.path === basePath ? snapshot.value : null) ?? readSnapshot();
  // Publish after the actual balance card (including zero or masked values)
  // or its terminal error state has committed underneath the launch greeting.
  const homeError = error || (!data && session.error) ||
    (!data && session.ready && !session.profileId && !session.setupPending && !session.demo ? "Clover couldn’t open your Home profile." : "");
  const homeSettled = Boolean(data || homeError);
  useLayoutEffect(() => {
    session.setPresentedHome(homeSettled ? basePath : null);
    return () => session.setPresentedHome(null);
  }, [homeSettled, basePath, session.setPresentedHome]);
  useEffect(() => {
    const landing = session.data?.preferences?.defaults.defaultLandingPage;
    if (landing && landing !== "dashboard") nativeStartup.cancel("non_home_destination");
    else if (data) nativeStartup.visible();
    else if (error) nativeStartup.failed("home");
  }, [data, error, session.data?.preferences?.defaults.defaultLandingPage]);
  const setData = useCallback((value: HomeData | null) => setSnapshot({ path: basePath, value }), [basePath]);
  const [currencyOpen, setCurrencyOpen] = useState(false);
  const [currencyOptions, setCurrencyOptions] = useState<string[]>([profileCurrency]);
  const navigation = useNavigation();
  useEffect(() => { setCurrency(profileCurrency); setCurrencyOptions([profileCurrency]); }, [profileCurrency, session.profileId]);
  useLayoutEffect(() => {
    navigation.setOptions({ header: () => <AppHeader title="Home" leading={<Pressable accessibilityRole="button" accessibilityLabel={`Home currency: ${currency === "ALL" ? "All Currencies" : currency}`} onPress={() => setCurrencyOpen(true)} style={styles.iconButton}>{currency === "ALL" ? <Icon line name="globe-outline" size={24} /> : <Text style={{ color: colors.teal, fontFamily: "Poppins-SemiBold", fontSize: 13 }}>{currencyMark(currency)} {currency}</Text>}</Pressable>} /> });
  }, [navigation, currency, colors.teal, styles.iconButton]);
  useEffect(() => {
    let active = true;
    const read =
      Platform.OS === "web"
        ? Promise.resolve(globalThis.localStorage?.getItem(hiddenBalancesKey))
        : SecureStore.getItemAsync(hiddenBalancesKey);
    void read
      .then((value) => {
        if (active) setHidden(value === "true");
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  const toggleHidden = () => {
    const next = !hidden;
    setHidden(next);
    if (next) void clearWidgetSnapshot();
    if (Platform.OS === "web") {
      try {
        globalThis.localStorage?.setItem(hiddenBalancesKey, String(next));
      } catch {}
    } else
      void SecureStore.setItemAsync(hiddenBalancesKey, String(next))
        .then(() => { if (!next && Platform.OS === "ios") session.refresh(); }).catch(() => {});
  };
  const load = useCallback(async () => {
    if (session.demo) {
      const totals = session.rows
        .filter((row) => row.currency === (currency === "ALL" ? profileCurrency : currency))
        .reduce(
          (sum, row) => {
            if (row.type !== "transfer")
              sum[row.type] += Math.abs(Number(row.amount));
            return sum;
          },
          { income: 0, expense: 0 },
        );
      return {
        currency: currency === "ALL" ? profileCurrency : currency,
        currencies: [...new Set(session.rows.map(row => row.currency))],
        balance: null,
        month: totals,
        previousMonth: { income: 0, expense: 0 },
        weekly: { ...totals, days: [] },
        monthly: { ...totals, days: [] },
        upcoming: [],
      } satisfies HomeData;
    }
    return session.request<HomeData>(
      `home?workspaceId=${encodeURIComponent(session.profileId)}&currency=${currency}&section=overview`,
    );
  }, [
    session.demo,
    session.rows,
    session.profileId,
    session.request,
    currency,
    profileCurrency,
  ]);
  useFocusEffect(
    useCallback(() => {
      let active = true, generation = 0;
      const cachedOverview = session.cached<HomeData>(`${basePath}&section=overview`);
      setData(cachedOverview ? mergeHomeDetails(cachedOverview, session.cached<HomeDetails>(`${basePath}&section=details`)) : null);
      setError(""); setDetailsError(false);
      const refresh = async () => {
        // New accounts can reach Home while their starter Profile is created.
        if (!session.demo && !session.profileId) return false;
        const run = ++generation;
        try {
          const value = await load();
          if (!active || run !== generation) return false;
          setError(""); setDetailsError(false); setCurrencyOptions(value.currencies ?? [value.currency]);
          setData(mergeHomeDetails(value, session.cached<HomeDetails>(`${basePath}&section=details`)));
          // Older servers return the complete payload and need no second request.
          if (!value.detailsPending) return true;
          try {
            const details = await session.request<HomeDetails>(`${basePath}&section=details`);
            if (!active || run !== generation) return false;
            setData(mergeHomeDetails(value, details));
            return true;
          } catch {
            if (active && run === generation) setDetailsError(true);
            return false;
          }
        } catch (e) {
          if (active && run === generation) {
            if (e instanceof ApiError && (e.status === 401 || e.status === 403)) setData(null);
            setError((e as Error).message);
          }
          return false;
        }
      };
      void refresh();
      const unregister = registerScreenRefresh("/", refresh);
      return () => {
        active = false; unregister();
      };
    }, [load, basePath, session.cached, session.request, session.demo, session.profileId, setData]),
  );
  const amount = (value: number | string | null, code = data?.currency ?? profileCurrency) =>
    hidden
      ? "••••"
      : value === null
        ? "Unavailable"
        : money(String(value), code);
  return (
    <Screen layout="dashboard">
      <Modal visible={currencyOpen} transparent animationType="fade" onRequestClose={() => setCurrencyOpen(false)}>
        <View style={{ flex: 1, backgroundColor: "#0006", justifyContent: "center", padding: 24 }}>
          <Pressable accessibilityLabel="Close currency selector" onPress={() => setCurrencyOpen(false)} style={{ position: "absolute", inset: 0 }} />
          <View accessibilityViewIsModal style={{ width: "100%", maxWidth: 440, alignSelf: "center", maxHeight: "90%", flexShrink: 1, backgroundColor: colors.white, borderRadius: 20, padding: 20, gap: 12 }}>
            <Heading>Home currency</Heading>
            <ScrollView>{["ALL", ...new Set([profileCurrency, ...currencyOptions])].map(code => <Pressable key={code} accessibilityRole="button" accessibilityState={{ selected: currency === code }} onPress={() => { setCurrency(code); setCurrencyOpen(false); }} style={{ minHeight: 48, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}><Text style={{ color: colors.ink }}>{currencyMark(code)} {code === "ALL" ? "All Currencies" : code}</Text>{currency === code ? <Icon line name="checkmark" /> : null}</Pressable>)}</ScrollView>
            <>{currency === "ALL" ? <Body>Combined balance in {profileCurrency}. Reports remain separated by currency.</Body> : null}</>
            <Button title="Done" secondary onPress={() => setCurrencyOpen(false)} />
          </View>
        </View>
      </Modal>
      {homeError ? <><Notice>{homeError}</Notice><Button title="Try again" onPress={() => { session.refresh(); void refreshScreen("/"); }} /></> : null}
      {!data ? (
        <>
          <LinearGradient colors={["#03A8C0", "#34D3D0"]} style={{ borderRadius: 20, padding: 24, gap: 16 }}>
            <Text style={{ color: "white", textAlign: "center" }}>My Balance</Text>
            <View accessibilityLabel="Loading balance" style={{ height: 44, borderRadius: 12, backgroundColor: "#FFFFFF33" }}/>
          </LinearGradient>
          <HomeQuickAccess />
        </>
      ) : (
        <>
          <LinearGradient
            colors={["#03A8C0", "#34D3D0"]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 0 }}
            style={{ borderRadius: 20, padding: 16, gap: 12 }}
          >
            <View
              style={{
                flexDirection: "row",
                justifyContent: "center",
                alignItems: "center",
                gap: 8,
              }}
            >
              <Text
                style={{
                  color: "white",
                  fontSize: 18,
                  fontFamily: "Poppins-SemiBold",
                }}
              >
                My Balance
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={hidden ? "Show balances" : "Hide balances"}
                onPress={toggleHidden}
                style={{
                  width: 36,
                  height: 36,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Icon
                  name={hidden ? "eye-off-outline" : "eye-outline"}
                  color="white"
                  size={20}
                />
              </Pressable>
            </View>
            <Text
              style={{
                color: "white",
                fontSize: 30,
                fontFamily: "Poppins-Bold",
                textAlign: "center",
              }}
            >
              {amount(data.balance)}
            </Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              {(["income", "expense"] as const).map((key) => (
                <View
                  key={key}
                  style={{
                    flex: 1,
                    backgroundColor: "#fffffff2",
                    padding: 10,
                    borderRadius: 12,
                    gap: 3,
                  }}
                >
                  <Text style={{ fontSize: 10, color: colors.muted }}>
                    {key === "income" ? "Monthly Income" : "Monthly Expenses"}
                  </Text>
                  <Text
                    style={{
                      fontSize: 16,
                      fontFamily: "Poppins-SemiBold",
                      color: key === "income" ? colors.positive : colors.danger,
                    }}
                  >
                    {amount(data.heroTotals ? data.heroTotals.current[key] : data.month[key])}
                  </Text>
                  <Text style={{ fontSize: 10, color: colors.muted }}>
                    {hidden
                      ? "••••"
                      : data.heroTotals
                        ? data.heroTotals.current[key] === null || data.heroTotals.previous[key] === null
                          ? "Unavailable"
                          : homePeriodLabel(Number(data.heroTotals.current[key]), Number(data.heroTotals.previous[key]))
                        : homePeriodLabel(data.month[key], data.previousMonth[key])}
                  </Text>
                </View>
              ))}
            </View>
          </LinearGradient>
          <HomeQuickAccess />
          <HomeAdviser insights={data.insights ?? []} hidden={hidden} />
          {detailsError ? <Body>Budgets and suggestions could not load. Pull down to retry.</Body> : data.detailsPending ? <Body>Loading budgets and suggestions…</Body> : null}
          {Boolean(data.nextSteps?.some(step => step.id !== "transactions")) && (
            <Card>
              <Text style={styles.sectionTitle}>Next Steps</Text>
              {data.nextSteps?.filter(step => step.id !== "transactions").map((step) => <View key={step.id} style={{ gap: 6 }}>
                <Text style={{ color: colors.ink, fontFamily: "Poppins-SemiBold", fontSize: 13 }}>{step.title} · {step.count} pending</Text>
                <Body>{step.description}</Body>
                <Button title="Review" secondary onPress={() => step.id === "transactions"
                  ? router.navigate({ pathname: "/(tabs)/transactions", params: { review: "pending_review",currency:currency === "ALL" ? "" : currency,reviewRequest:String(Date.now()) } })
                  : router.navigate("/recurring")} />
              </View>)}
            </Card>
          )}
          <AdaptiveGrid maxColumns={2}>
          {(data.currencyReports ?? [{ currency: data.currency, weekly: data.weekly, monthly: data.monthly }]).flatMap((report) => (["weekly", "monthly"] as const).map((key) => (
            <Card key={`${report.currency}-${key}`}>
              <Text style={styles.sectionTitle}>
                {key === "weekly" ? "Weekly Report" : "Monthly Report"}
              </Text>
              {(data.currencyReports?.length ?? 0) > 1 ? <Body>{report.currency}</Body> : null}
              <Text
                style={{
                  fontSize: 26,
                  fontFamily: "Poppins-SemiBold",
                  color: colors.ink,
                }}
              >
                {hidden ? "••••" : money(String(report[key].expense), report.currency)}
              </Text>
              <Body>
                Recorded spending in the past {key === "weekly" ? 7 : 30} days
              </Body>
              <View style={{ flexDirection: "row", gap: 8 }}>
                {[
                  ["Income", report[key].income, colors.positive],
                  ["Expenses", report[key].expense, colors.danger],
                  [
                    "Net Cash Flow",
                    report[key].income - report[key].expense,
                    report[key].income >= report[key].expense
                      ? colors.positive
                      : colors.danger,
                  ],
                ].map(([label, value, color]) => (
                  <View key={String(label)} style={{ flex: 1, gap: 4 }}>
                    <Text style={{ fontSize: 10, color: colors.muted }}>
                      {label}
                    </Text>
                    <Text
                      style={{
                        fontSize: 12,
                        fontFamily: "Poppins-SemiBold",
                        color: String(color),
                      }}
                    >
                      {hidden ? "••••" : money(String(value), report.currency)}
                    </Text>
                  </View>
                ))}
              </View>
              <HomeChart
                days={report[key].days}
                hidden={hidden}
                currency={report.currency}
              />
              <Button
                title="View report"
                secondary
                onPress={() => router.navigate("/reports")}
              />
            </Card>
          )))}
          </AdaptiveGrid>
          <AdaptiveGrid maxColumns={2}>
          {Boolean(data.budgets?.length) && (
            <Card>
              <Text style={styles.sectionTitle}>Budgeting</Text>
              {data.budgets?.slice(0, 3).map((b) => (
                <Pressable
                  key={b.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Open ${b.name}`}
                  onPress={() => router.navigate("/budgeting")}
                  style={{ gap: 8 }}
                >
                  <Body muted={false}>
                    {b.name} · {b.statusLabel}
                  </Body>
                  <Body>
                    {hidden
                      ? "••••"
                      : money(String(b.actualAmount), b.currency)}{" "}
                    spent of{" "}
                    {hidden
                      ? "••••"
                      : money(String(b.targetAmount), b.currency)}
                  </Body>
                  <View
                    style={{
                      height: 7,
                      borderRadius: 4,
                      backgroundColor: colors.line,
                    }}
                  >
                    <View
                      style={{
                        height: 7,
                        borderRadius: 4,
                        width: `${Math.max(0, Math.min(100, b.progressPercent))}%`,
                        backgroundColor: b.isAtRisk ? "#D59A39" : colors.bright,
                      }}
                    />
                  </View>
                  <Body>
                    {Math.round(b.progressPercent)}% used · {b.periodLabel}
                  </Body>
                </Pressable>
              ))}
            </Card>
          )}
          <Card>
            <Text style={styles.sectionTitle}>What's coming up</Text>
            <View style={{flexDirection:"row", alignItems:"center", justifyContent:"space-between"}}>
              <Body muted={false}>Recurring payments</Body>
              <Text style={{width:44, textAlign:"center", color:colors.muted}}>Paid</Text>
            </View>
            {[...(data.overdue ?? []), ...data.upcoming].map(item => {
              const days = ((calendarDay(item.date) ?? NaN) - (calendarDay(today) ?? NaN)) / 86400000;
              const warning = days <= 0 ? (dark ? colors.danger : "#B42318") : days <= 7 ? (dark ? "#FFD166" : "#946200") : colors.muted;
              const commitmentId = item.commitmentId ?? item.id.replace(/:\d{4}-\d{2}-\d{2}$/, "");
              return <View key={item.id} style={{flexDirection:"row", alignItems:"center", gap:4}}>
                <Pressable accessibilityRole="button" onPress={() => router.navigate({pathname:"/recurring",params:{commitmentId}})}
                  style={{flex:1, minHeight:44, flexDirection:"row", alignItems:"center", gap:8}}>
                  <CategoryMark name={item.categoryName ?? "Other"} size={24}/>
                  <View style={{flex:1, gap:4}}>
                    <Text style={{color:colors.ink, fontSize:14}}>{item.title}</Text>
                    <Text style={{color:warning, fontSize:12}}>{[shortPaymentDate(item.date), paymentCountdown(item.date, today)].filter(Boolean).join(" · ")}</Text>
                  </View>
                  <Text style={{maxWidth:"40%", color:colors.ink, textAlign:"right"}}>{amount(item.amount, item.currency)}</Text>
                </Pressable>
                <Pressable accessibilityRole="checkbox" accessibilityLabel={`Mark ${item.title} paid for ${item.date}`}
                  accessibilityState={{checked:false, busy:saving === item.id, disabled:!!saving || !item.dueDate || !item.commitmentId}}
                  disabled={!!saving || !item.dueDate || !item.commitmentId} onPress={() => void markPaid(item)}
                  style={{width:44, minHeight:44, alignItems:"center", justifyContent:"center"}}>
                  <Icon line name={saving === item.id ? "time-outline" : "square-outline"} size={22} color={colors.teal}/>
                </Pressable>
              </View>;
            })}
            {!data.upcoming.length && !data.overdue?.length && <Body>No upcoming payments need attention.</Body>}
            {!!paymentError && <Notice>{paymentError}</Notice>}
            <Button
              title="Open recurring"
              secondary
              onPress={() => router.navigate("/recurring")}
            />
          </Card>
          <HomePendingSplitBills hidden={hidden} />
          <Card>
            <Text style={styles.sectionTitle}>Things to review</Text>
            <Body muted={false}>Transactions</Body>
            <Body>
              {data.reviewCount === null ? (detailsError ? "Review count unavailable" : "Checking transactions…") : data.reviewCount
                ? `${data.reviewCount} transactions need review`
                : "No transactions need review"}
            </Body>
            <Button
              title="Review transactions"
              secondary
              onPress={() =>
                router.navigate({
                  pathname: "/(tabs)/transactions",
                  params: { review: "pending_review",currency:currency === "ALL" ? "" : currency,reviewRequest:String(Date.now()) },
                })
              }
            />
          </Card>
          </AdaptiveGrid>
        </>
      )}
    </Screen>
  );
}
