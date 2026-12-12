import { spendingPaceComparisonColor } from "../../shared/reports/outlook";
import { useReportValueView } from "./product-value-view";
import { hasReportValue } from "../../shared/product-value-view";
import { usePageAskScope, usePageAskClover } from "./page-ask-context";
import { ContextualUpgrade } from "./contextual-upgrade";
import {
  ReportNavigation,
  ReportJumpTarget,
  ReportCurrencyScope,
} from "./report-navigation";
import { ReportOutlook } from "./report-outlook";
import { ReportRecoveries } from "./report-recoveries";
import { ReportSpendingDetails } from "./report-details";
import { exportReport } from "./report-export";
import { reportTransactionParams } from "../../shared/reports/drilldown";
import { useEffect, useState, useRef, type ReactNode } from "react";
import {
  Alert,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  View,
} from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useSession } from "./session";
import { Text } from "./app-text";
import {
  Screen,
  Card,
  Body,
  Field,
  Notice,
  SectionTitle,
  Icon,
  CategoryMark,
  money,
  useTheme,
} from "./ui";
import {
  PlanHeader,
  PlanTabs,
  PlanAction,
  SummaryCard,
  Progress,
  usePlanData,
} from "./plan-ui";
import { AdaptiveGrid } from "./adaptive";
import { DropdownFilter, FilterRow } from "./transaction-filters";
import { ReportLineChart } from "./report-line-chart";
import { SpendingDonut } from "./spending-donut";
import { ChartControls } from "./chart-controls";
import { ReportsCashFlow } from "./reports-cash-flow";
import {
  defaultReportView,
  reportRanges,
  savingsRate,
  validReportDate,
  type ReportView,
} from "../../shared/reports/analysis";
import {
  reportViewParams,
  type ReportsWorkspace,
  type ReportCurrencyData,
  type SavedReport,
} from "../../shared/reports/workspace";
import { sampleReportsWorkspace } from "../../shared/reports/sample";
const sections = ["overview", "spending", "trends", "advanced"] as const;
const names = ["Overview", "Spending", "Trends", "Insights · Plus"];
function ReportCard({
  title,
  children,
  compact = false,
}: {
  title: string;
  children: ReactNode;
  compact?: boolean;
}) {
  return (
    <ReportJumpTarget title={title}>
      <Card style={compact ? { padding: 12, gap: 4 } : undefined}>
        <SectionTitle>{title}</SectionTitle>
        {children}
      </Card>
    </ReportJumpTarget>
  );
}
export function NativeReportsWorkspace() {
  const session = useSession();
  const { section, range, from, to, currency, transfers } =
    useLocalSearchParams<{
      section?: string;
      range?: string;
      from?: string;
      to?: string;
      currency?: string;
      transfers?: string;
    }>();
  const initialView: ReportView =
    (section === "spending" || section === "overview") &&
    range === "custom" &&
    !!from &&
    !!to &&
    validReportDate(from) &&
    validReportDate(to) &&
    from <= to &&
    !!currency &&
    /^[A-Z]{3}$/.test(currency) &&
    transfers === "exclude"
      ? { ...defaultReportView, section, range, from, to, currency, transfers }
      : section === "overview" && (range === "7d" || range === "30d") && currency && /^[A-Z]{3}$/.test(currency)
        ? { ...defaultReportView, section, range, currency }
        : defaultReportView;
  const initialQuery =
    initialView === defaultReportView
      ? ""
      : reportViewParams(initialView).toString();
  return (
    <ReportWorkspace
      key={`${session.profileId}:${initialQuery}`}
      initialView={initialView}
      initialQuery={initialQuery}
    />
  );
}
function ReportWorkspace({
  initialView,
  initialQuery,
}: {
  initialView: ReportView;
  initialQuery: string;
}) {
  const scrollRef = useRef<ScrollViewInstance>(null),
    scrollOffset = useRef(0);
  const session = useSession(),
    { colors } = useTheme();
  const [view, setView] = useState<ReportView>(initialView),
    [draft, setDraft] = useState(view),
    [query, setQuery] = useState(initialQuery),
    [filters, setFilters] = useState(false),
    [filterError, setFilterError] = useState("");
  const { data, error, reload } = usePlanData<ReportsWorkspace>(
    `reports/workspace?${query}`,
    sampleReportsWorkspace,
  );
  useReportValueView(session.profileId, !session.demo && !error && hasReportValue(data?.reports, {
    locked: view.section === "advanced" && !data?.paid,
    showTransfers: view.transfers !== "exclude",
  }));
  usePageAskScope({
    page: "reports",
    title: "Reports",
    currency: data?.view.currency,
    from: data?.period.from,
    to: data?.period.to,
    reportParams: data ? reportViewParams(data.view).toString() : undefined,
  });
  const [exportType, setExportType] = useState<"csv" | "pdf">("csv");
  const [savedOpen, setSavedOpen] = useState(false),
    [saved, setSaved] = useState<SavedReport[]>([]),
    [selected, setSelected] = useState<SavedReport | null>(null),
    [name, setName] = useState(""),
    [saveError, setSaveError] = useState(""),
    [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false),
    [exportError, setExportError] = useState("");
  const [optionSearch, setOptionSearch] = useState<Record<string, string>>({});
  async function download(format: "csv" | "pdf") {
    if (!data) return;
    setExporting(true);
    setExportError("");
    try {
      await exportReport(
        {
          ...data,
          view: { ...data.view, trendCategories: view.trendCategories },
        },
        view.section,
        format,
      );
    } catch (e) {
      setExportError((e as Error).message);
    } finally {
      setExporting(false);
    }
  }
  const savedPath = `reports/saved?workspaceId=${encodeURIComponent(session.profileId)}`;
  async function reloadSaved() {
    if (session.demo) return;
    try {
      const j = await session.request<{ reports: SavedReport[] }>(savedPath);
      setSaved(j.reports);
    } catch (e) {
      setSaveError((e as Error).message);
    }
  }
  useEffect(() => {
    if (savedOpen) void reloadSaved();
  }, [savedOpen, session.profileId]);
  const apply = (next: ReportView) => {
    if (
      next.range === "custom" &&
      (!validReportDate(next.from) ||
        !validReportDate(next.to) ||
        next.from > next.to ||
        next.to > (data?.today ?? ""))
    ) {
      setFilterError("Choose valid dates up to today.");
      return;
    }
    setView(next);
    setDraft(next);
    setQuery(reportViewParams(next).toString());
    setFilters(false);
    setFilterError("");
  };
  async function save(
    action: "create" | "update" | "delete",
    target = selected,
  ) {
    if (session.demo) {
      setSaveError("Sign in to save reports across devices.");
      return;
    }
    setSaving(true);
    setSaveError("");
    try {
      const effective = {
        ...view,
        currency: view.currency || data?.view.currency || "",
      };
      await session.request(savedPath, {
        method: "POST",
        body: JSON.stringify(
          action === "delete"
            ? { action, id: target?.id, revision: target?.revision }
            : {
                action,
                name,
                view: effective,
                ...(action === "update"
                  ? { id: target?.id, revision: target?.revision }
                  : {}),
              },
        ),
      });
      setSelected(null);
      setName("");
      await reloadSaved();
    } catch (e) {
      setSaveError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  const multi = (
    label: string,
    key: "accounts" | "categories" | "merchants" | "tags",
    options: { id: string; name: string }[],
  ) => {
    const values = draft[key] ?? [];
    return (
      <FilterRow
        label={label}
        summary={values.length ? `${values.length} selected` : "All"}
      >
        <PlanAction
          title="Select all"
          onPress={() => setDraft((v) => ({ ...v, [key]: [] }))}
        />
        {options.length > 100 ? (
          <Body>Showing up to 100 matches. Search to find more.</Body>
        ) : null}
        {options.length > 12 ? (
          <Field
            label={`Search ${label}`}
            value={optionSearch[key] ?? ""}
            onChangeText={(text) =>
              setOptionSearch((v) => ({ ...v, [key]: text }))
            }
          />
        ) : null}
        {options
          .filter((o) =>
            o.name
              .toLocaleLowerCase()
              .includes((optionSearch[key] ?? "").toLocaleLowerCase()),
          )
          .slice(0, 100)
          .map((o) => (
            <Pressable
              key={o.id}
              accessibilityRole="checkbox"
              accessibilityLabel={o.name}
              aria-checked={values.includes(o.id)}
              accessibilityState={{
                checked: values.includes(o.id),
              }}
              style={{
                minHeight: 44,
                paddingVertical: 10,
                flexDirection: "row",
                gap: 8,
                alignItems: "center",
              }}
              onPress={() =>
                setDraft((v) => {
                  const current = v[key] ?? [];
                  const next = current.includes(o.id)
                    ? current.filter((x) => x !== o.id)
                    : [...current, o.id];
                  return { ...v, [key]: next.slice(0, 100) };
                })
              }
            >
              <Icon
                name={
                  values.includes(o.id) ? "checkbox-outline" : "square-outline"
                }
              />
              <Text style={{ color: colors.ink, flex: 1 }}>{o.name}</Text>
            </Pressable>
          ))}
      </FilterRow>
    );
  };
  return (
    <ReportNavigation controller={{ ref: scrollRef, offset: scrollOffset }}>
      <Screen
        layout="dashboard"
        gap={20}
        scrollController={{ ref: scrollRef, offset: scrollOffset }}
      >
        <PlanHeader
          title="Reports"
          trailing={
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Filters"
              accessibilityState={{ expanded: filters }}
              onPress={() => {
                setDraft({
                  ...view,
                  currency: view.currency || data?.view.currency || "",
                });
                setFilters(!filters);
              }}
              style={{
                width: 44,
                height: 44,
                justifyContent: "center",
                alignItems: "center",
              }}
            >
              <Icon name="options-outline" />
            </Pressable>
          }
        />
        {!filters ? (
          <PlanTabs
            items={names}
            value={names[sections.indexOf(view.section)]}
            onChange={(name) =>
              setView((v) => ({ ...v, section: sections[names.indexOf(name)] }))
            }
          />
        ) : null}
        {filters && data ? (
          <ReportCard title="Filter reports" compact>
            <DropdownFilter
              label="Period"
              value={draft.range}
              options={reportRanges.map((r) => ({ ...r }))}
              onChange={(range) =>
                setDraft((v) => ({ ...v, range: range as ReportView["range"] }))
              }
            />
            {draft.range === "custom" ? (
              <>
                <Field
                  label="From (YYYY-MM-DD)"
                  value={draft.from}
                  onChangeText={(from) => setDraft((v) => ({ ...v, from }))}
                />
                <Field
                  label="To (YYYY-MM-DD)"
                  value={draft.to}
                  onChangeText={(to) => setDraft((v) => ({ ...v, to }))}
                />
              </>
            ) : null}
            <DropdownFilter
              label="Currency"
              value={draft.currency || data.view.currency}
              options={[
                { value: "ALL", label: "All currencies" },
                ...data.currencies.map((c) => ({ value: c, label: c })),
              ]}
              onChange={(currency) => setDraft((v) => ({ ...v, currency }))}
            />
            <DropdownFilter
              label="Compare with"
              value={draft.compare}
              options={[
                { value: "previous", label: "Previous period" },
                { value: "year", label: "Previous year" },
              ]}
              onChange={(compare) =>
                setDraft((v) => ({
                  ...v,
                  compare: compare as ReportView["compare"],
                }))
              }
            />
            {multi("Accounts", "accounts", data.accounts)}
            {multi(
              "Merchants",
              "merchants",
              (data.merchants ?? []).map((name) => ({ id: name, name })),
            )}
            {multi("Tags (match any)", "tags", data.tags ?? [])}
            {multi("Categories", "categories", [
              { id: "Uncategorized", name: "Uncategorized" },
              ...data.categories.map((c) => ({ id: c.name, name: c.name })),
            ])}
            <DropdownFilter
              label="Review status"
              value={draft.review}
              options={[
                { value: "all", label: "All transactions" },
                { value: "confirmed", label: "Confirmed or edited" },
                { value: "pending", label: "Needs review" },
              ]}
              onChange={(review) =>
                setDraft((v) => ({
                  ...v,
                  review: review as ReportView["review"],
                }))
              }
            />
            <DropdownFilter
              label="Transfers"
              value={draft.transfers}
              options={[
                { value: "exclude", label: "Excluded" },
                { value: "include", label: "Include in activity" },
                { value: "only", label: "Transfers only" },
              ]}
              onChange={(transfers) =>
                setDraft((v) => ({
                  ...v,
                  transfers: transfers as ReportView["transfers"],
                }))
              }
            />
            <View
              style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
            >
              <View style={{ flex: 1 }}>
                <DropdownFilter
                  label="Export"
                  value={exportType}
                  options={[
                    { value: "csv", label: "CSV" },
                    { value: "pdf", label: "PDF" },
                  ]}
                  onChange={(value) => setExportType(value as "csv" | "pdf")}
                />
              </View>
              <PlanAction
                title={exporting ? "Preparing…" : "Download"}
                disabled={exporting}
                onPress={() => void download(exportType)}
              />
            </View>
            {exportError ? <Notice>{exportError}</Notice> : null}
            <PlanAction
              title="Saved reports"
              onPress={() => setSavedOpen(!savedOpen)}
            />
            <Body>
              Category and review filters apply to transactions. Balance charts
              retain all account movements. Transfers never count as income or
              expenses.
            </Body>
            {filterError ? <Notice>{filterError}</Notice> : null}
            <PlanAction
              title="Apply filters"
              tone="primary"
              onPress={() => apply(draft)}
            />
            <PlanAction
              title="Reset"
              onPress={() =>
                setDraft({
                  ...defaultReportView,
                  section: view.section,
                  currency: data.view.currency,
                })
              }
            />
            <PlanAction title="Cancel" onPress={() => setFilters(false)} />
          </ReportCard>
        ) : null}
        {savedOpen && data ? (
          <ReportCard title="Saved reports">
            <Body>
              Saved in this Profile. Figures refresh when you open a report.
            </Body>
            {saveError ? <Notice>{saveError}</Notice> : null}
            {data.paid ? (
              <>
                <Field
                  label="Report name"
                  value={name}
                  maxLength={80}
                  onChangeText={setName}
                  placeholder="e.g. Household spending"
                />
                <PlanAction
                  title={selected ? "Save changes" : "Save current view"}
                  tone="primary"
                  disabled={saving || !name.trim()}
                  onPress={() => void save(selected ? "update" : "create")}
                />
                {selected ? (
                  <PlanAction
                    title="Cancel editing"
                    onPress={() => {
                      setSelected(null);
                      setName("");
                    }}
                  />
                ) : null}
              </>
            ) : (
              <Body>Save and open custom reports with Clover Plus or Pro.</Body>
            )}
            {saved.map((r) => (
              <View
                key={r.id}
                style={{
                  borderBottomWidth: 1,
                  borderColor: colors.line,
                  paddingVertical: 12,
                  gap: 4,
                }}
              >
                <PlanAction
                  title={r.name}
                  disabled={!data.paid}
                  onPress={() => {
                    apply(r.view);
                    setSavedOpen(false);
                    setSelected(null);
                  }}
                />
                <Body>
                  {reportRanges.find((x) => x.value === r.view.range)?.label} ·{" "}
                  {r.view.currency}
                </Body>
                <View
                  style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}
                >
                  <PlanAction
                    title="Edit"
                    disabled={saving || !data.paid}
                    onPress={() => {
                      apply(r.view);
                      setName(r.name);
                      setSelected(r);
                    }}
                  />
                  <PlanAction
                    title="Delete"
                    tone="delete"
                    disabled={saving}
                    onPress={() =>
                      Alert.alert("Delete saved report?", r.name, [
                        { text: "Cancel", style: "cancel" },
                        {
                          text: "Delete",
                          style: "destructive",
                          onPress: () => void save("delete", r),
                        },
                      ])
                    }
                  />
                </View>
              </View>
            ))}
            {!saved.length ? <Body>No saved reports yet.</Body> : null}
          </ReportCard>
        ) : null}
        {error ? (
          <>
            <Notice>{error}</Notice>
            <PlanAction title="Try again" onPress={reload} />
          </>
        ) : !data ? (
          <Body>Loading reports…</Body>
        ) : (
          data.reports.map((r) => (
            <ReportCurrencyScope key={r.currency} currency={r.currency}>
              <NativeReportPanels
                report={r}
                workspace={data}
                view={view}
                setView={setView}
                onChanged={reload}
              />
            </ReportCurrencyScope>
          ))
        )}
      </Screen>
    </ReportNavigation>
  );
}
function NativeReportPanels({
  report: r,
  workspace: w,
  view,
  setView,
  onChanged,
}: {
  report: ReportCurrencyData;
  workspace: ReportsWorkspace;
  view: ReportView;
  setView: (f: (v: ReportView) => ReportView) => void;
  onChanged?: () => void | Promise<unknown>;
}) {
  const askClover = usePageAskClover();
  const { colors, dark } = useTheme();
  const a = r.analysis,
    c = r.currency,
    format = (n: number) => money(String(n), c),
    net = a.current.income - a.current.expense;
  const open = (extra: Record<string, string> = {}) =>
    router.push({
      pathname: "/(tabs)/transactions",
      params: {
        report: reportTransactionParams(
          view,
          c,
          a.from,
          a.to,
          w.categories,
          extra,
        ).toString(),
      },
    });
  const category = (name: string, type = "expense", month?: string) =>
    open({
      categoryName: name,
      reportType: type,
      ...(month
        ? {
            customStart: [a.from, month + "-01"].sort().at(-1)!,
            customEnd: [
              a.to,
              new Date(
                Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0),
              )
                .toISOString()
                .slice(0, 10),
            ].sort()[0],
          }
        : {}),
    });
  const line = (title: string, points: { date: string; value: number }[]) => ({
    name: title,
    color: colors.teal,
    points,
  });
  const list = (
    items: { name: string; amount: number; count?: number }[],
    kind: "category" | "merchant",
    type = "expense",
  ) =>
    items.length ? (
      items.map((x) => (
        <Pressable
          accessibilityRole="button"
          key={x.name}
          onPress={() =>
            kind === "category"
              ? category(x.name)
              : open({ merchant: x.name, type })
          }
          style={{
            minHeight: 48,
            paddingVertical: 10,
            borderBottomWidth: 1,
            borderColor: colors.line,
            gap: 6,
          }}
        >
          <Text style={{ color: colors.ink, fontFamily: "Poppins-Medium" }}>
            {x.name}
          </Text>
          <Body>
            {format(x.amount)}
            {x.count !== undefined ? ` · ${x.count} transactions` : ""}
          </Body>
        </Pressable>
      ))
    ) : (
      <Body>No activity in this period.</Body>
    );
  return (
    <View style={{ gap: 20 }}>
      {w.view.currency === "ALL" ? <SectionTitle>{c}</SectionTitle> : null}
      {view.transfers !== "exclude" ? (
        <ReportCard title="Transfer activity">
          <Body>
            {a.transferActivity.count} recorded transfer entries. These do not
            count as income or spending.
          </Body>
          <PlanAction
            title="Open transfers"
            onPress={() => open({ types: "transfer" })}
          />
        </ReportCard>
      ) : null}
      {view.section === "overview" ? (
        <>
          <View
            accessibilityLabel="Report summary"
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              borderWidth: 1,
              borderColor: dark ? "#29384A" : "#D8E7E3",
              borderRadius: 22,
              overflow: "hidden",
              backgroundColor: dark ? "#0E1725" : "#FCFEFC",
            }}
          >
            {[
              {
                title: "Income",
                value: format(a.current.income),
                delta: a.current.income - a.previous.income,
              },
              {
                title: "Expenses",
                value: format(a.current.expense),
                delta: a.current.expense - a.previous.expense,
              },
              {
                title: "Net income",
                value: format(net),
                delta: net - (a.previous.income - a.previous.expense),
              },
              {
                title: "Savings rate",
                value:
                  a.current.income > 0
                    ? `${savingsRate(a.current.income, a.current.expense)!.toFixed(1)}%`
                    : "N/A",
                delta: null,
              },
            ].map((item, index) => (
              <View
                key={item.title}
                style={{
                  width: "50%",
                  minHeight: 81,
                  padding: 16,
                  gap: 5,
                  borderRightWidth: index % 2 === 0 ? 1 : 0,
                  borderTopWidth: index > 1 ? 1 : 0,
                  borderColor: dark ? "#29384A" : "#E1ECE8",
                  backgroundColor:
                    index === 0
                      ? dark
                        ? "#15382F"
                        : "#E9F8EF"
                      : "transparent",
                }}
              >
                <Text
                  style={{
                    fontSize: 11,
                    fontFamily: "Poppins-Medium",
                    color: colors.muted,
                  }}
                >
                  {item.title}
                </Text>
                <Text
                  style={{
                    fontSize: 18,
                    fontFamily: "Poppins-SemiBold",
                    color:
                      index === 0 ? (dark ? "#86E9D1" : "#12614E") : colors.ink,
                  }}
                >
                  {item.value}
                </Text>
                {item.delta !== null ? (
                  <Text
                    accessibilityLabel={`Change from previous period: ${format(item.delta)}`}
                    style={{ fontSize: 11, color: colors.muted }}
                  >
                    {item.delta > 0 ? "+" : ""}
                    {format(item.delta)}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
          <ReportCard title="Money over time">
            <ReportLineChart
              currency={c}
              series={[
                line(
                  "Tracked account balance",
                  r.balances.map((p) => ({ date: p.date, value: p.balance })),
                ),
              ]}
            />
            <PlanAction
              title="View balance details"
              onPress={() => router.push("/accounts")}
            />
          </ReportCard>
          <ReportCard title="Net worth over time">
            <ReportLineChart
              currency={c}
              series={[
                line(
                  "Net worth",
                  r.netWorth.map((p) => ({ date: p.date, value: p.balance })),
                ),
              ]}
            />
          </ReportCard>
          <ReportCard title="Income sources">
            {list(a.incomeSources, "merchant", "income")}
          </ReportCard>
        </>
      ) : null}
      {view.section === "spending" ? (
        <>
          <ReportCard title="Where It Went">
            <Body>
              Income {format(a.current.income)} · Spending{" "}
              {format(a.current.expense)}
            </Body>
            {list(a.categories, "category")}
            <Body>
              {net >= 0
                ? "Income left after spending"
                : "Spending above income"}
              : {format(Math.abs(net))}
            </Body>
          </ReportCard>
          <ReportCard title="Spending Mix">
            <ChartControls
              value={view.chart}
              onChange={(chart) =>
                setView((v) => ({ ...v, chart: chart as ReportView["chart"] }))
              }
            />
            {view.chart === "Donut" ? (
              <SpendingDonut currency={c} categories={a.categories} />
            ) : null}
            {view.chart === "Table" ? (
              <View>
                <View style={{ flexDirection: "row", gap: 12 }}>
                  <Text style={{ flex: 1, color: colors.muted }}>Category</Text>
                  <Text
                    style={{ flex: 1, color: colors.muted, textAlign: "right" }}
                  >
                    Amount · Share
                  </Text>
                </View>
                {a.categories.map((x) => (
                  <Pressable
                    key={x.name}
                    accessibilityRole="button"
                    onPress={() => category(x.name)}
                    style={{
                      flexDirection: "row",
                      gap: 12,
                      minHeight: 48,
                      paddingVertical: 12,
                      borderBottomWidth: 1,
                      borderColor: colors.line,
                    }}
                  >
                    <Text style={{ flex: 1, color: colors.ink }}>{x.name}</Text>
                    <Text
                      style={{ flex: 1, color: colors.ink, textAlign: "right" }}
                    >
                      {format(x.amount)} ·{" "}
                      {(
                        (x.amount / Math.max(1, a.current.expense)) *
                        100
                      ).toFixed(1)}
                      %
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            {view.chart !== "Table"
              ? a.categories.map((x) => (
                  <Pressable
                    accessibilityRole="button"
                    key={x.name}
                    onPress={() => category(x.name)}
                    style={{ minHeight: 48, gap: 8, paddingVertical: 10 }}
                  >
                    <Body muted={false}>{x.name}</Body>
                    <Body>
                      {format(x.amount)} ·{" "}
                      {(
                        (x.amount / Math.max(1, a.current.expense)) *
                        100
                      ).toFixed(1)}
                      %
                    </Body>
                    {view.chart === "Bars" ? (
                      <Progress
                        value={
                          (x.amount / Math.max(1, a.current.expense)) * 100
                        }
                      />
                    ) : null}
                  </Pressable>
                ))
              : null}
            {!a.categories.length ? (
              <Body>No spending in this period.</Body>
            ) : null}
          </ReportCard>
          {r.recoveries ? (
            <ReportRecoveries
              key={w.workspaceId + r.currency}
              report={r.recoveries}
              currency={r.currency}
              workspaceId={w.workspaceId}
              onChanged={onChanged}
            />
          ) : null}
          <ReportSpendingDetails report={r} workspace={w} view={view} />
        </>
      ) : null}
      {view.section === "trends" ? (
        <>
          <ReportOutlook
            key={JSON.stringify(view)}
            report={r}
            section="trends"
          />
          <ReportCard title="Spending Pace">
            <ReportLineChart
              currency={c}
              series={[
                line(
                  "Selected period",
                  a.pace.map((p) => ({ date: p.date, value: p.current })),
                ),
                {
                  ...line(
                    "Comparison period",
                    a.pace.map((p) => ({ date: p.date, value: p.previous })),
                  ),
                  color: spendingPaceComparisonColor,
                },
              ]}
            />
            <Body>
              Cumulative spending at the same elapsed day:{" "}
              {format(a.current.expense)} vs {format(a.previous.expense)}.
            </Body>
            <Body>
              Daily average:{" "}
              {format(a.current.expense / Math.max(1, a.days.length))}.
            </Body>
            <PlanAction title="Open transactions" onPress={() => open()} />
            <PlanAction
              title="Ask Clover"
              tone="ask"
              onPress={() =>
                askClover({
                  page: "reports",
                  title: "Reports",
                  prompt: `Explain my ${c} spending changes from ${a.from} to ${a.to}, compared with ${a.previousFrom} to ${a.previousTo}.`,
                })
              }
            />
          </ReportCard>
          <ReportCard title="Income and Spending">
            <ReportLineChart
              currency={c}
              series={[
                {
                  ...line(
                    "Income",
                    a.days.map((d) => ({ date: d.date, value: d.income })),
                  ),
                  color: colors.positive,
                },
                {
                  ...line(
                    "Spending",
                    a.days.map((d) => ({ date: d.date, value: d.expense })),
                  ),
                  color: colors.danger,
                },
              ]}
            />
          </ReportCard>
          {(
            [
              ["Weekly Summary", a.weekly],
              ["Monthly Summary", a.monthlySummary],
            ] as const
          ).map(([title, s]) => (
            <ReportCard key={title} title={title}>
              <ReportLineChart
                currency={c}
                series={[
                  {
                    name: "Income",
                    color: colors.positive,
                    points: s.points.map((p) => ({
                      date: p.date,
                      value: p.income,
                    })),
                  },
                  {
                    name: "Spending",
                    color: colors.teal,
                    points: s.points.map((p) => ({
                      date: p.date,
                      value: p.expense,
                    })),
                  },
                ]}
              />
              <Body>
                {s.from} to {s.to}
                {title === "Monthly Summary"
                  ? " · Same elapsed days of the previous month"
                  : " · Previous 7 days"}
              </Body>
              <Body>
                Income {format(s.current.income)} · Spending{" "}
                {format(s.current.expense)}
              </Body>
              <Body muted={false}>
                Net {format(s.current.income - s.current.expense)}
              </Body>
              <Body>
                Change in net:{" "}
                {format(
                  s.current.income -
                    s.current.expense -
                    s.previous.income +
                    s.previous.expense,
                )}
              </Body>
              <PlanAction
                title="Open transactions"
                onPress={() => open({ customStart: s.from, customEnd: s.to })}
              />
            </ReportCard>
          ))}
          <ReportCard title="Repeat Bills">
            <Body>
              Detected repeat payments. Confirm their schedule in Recurring.
            </Body>
            {a.repeats.map((x) => (
              <View key={x.name}>
                <PlanAction
                  title={x.name}
                  onPress={() => open({ merchant: x.name, type: "expense" })}
                />
                <Body>
                  {format(x.amount)} · {x.count} payments · {x.cadence}
                  {x.nextDue ? ` · Suggested next date ${x.nextDue}` : ""}
                </Body>
              </View>
            ))}
            {!a.repeats.length ? (
              <Body>No repeated payments in this period.</Body>
            ) : null}
            <PlanAction
              title="Review recurring payments"
              onPress={() => router.push("/recurring")}
            />
          </ReportCard>
          <ReportCard title="Biggest Merchants">
            {list(a.merchants, "merchant")}
          </ReportCard>
          {w.paid ? (
            <>
              <StatementTable report={r} open={category} />
              <ReportCard title="Category trends">
                <Body>
                  Select up to six categories. Monthly totals and averages
                  include partial months.
                </Body>
                {a.trends.map((t) => {
                  const selected = view.trendCategories.length
                    ? view.trendCategories
                    : a.trends.slice(0, 3).map((x) => x.name);
                  return (
                    <Pressable
                      accessibilityRole="checkbox"
                      accessibilityState={{
                        checked: selected.includes(t.name),
                      }}
                      key={t.name}
                      onPress={() =>
                        setView((v) => ({
                          ...v,
                          trendCategories: selected.includes(t.name)
                            ? selected.length === 1
                              ? ["__none__"]
                              : selected.filter((x) => x !== t.name)
                            : [...selected, t.name].slice(-6),
                        }))
                      }
                      style={{
                        minHeight: 44,
                        flexDirection: "row",
                        gap: 8,
                        alignItems: "center",
                      }}
                    >
                      <Icon
                        name={
                          selected.includes(t.name)
                            ? "checkbox-outline"
                            : "square-outline"
                        }
                      />
                      <Text style={{ color: colors.ink, flex: 1 }}>
                        {t.name}
                      </Text>
                    </Pressable>
                  );
                })}
                <ReportLineChart
                  currency={c}
                  series={a.trends
                    .filter((t) =>
                      (view.trendCategories.length
                        ? view.trendCategories
                        : a.trends.slice(0, 3).map((x) => x.name)
                      ).includes(t.name),
                    )
                    .map((t, i) => ({
                      name: t.name,
                      color: [
                        colors.teal,
                        "#8771bb",
                        colors.positive,
                        colors.danger,
                        "#d8841e",
                        "#6286b7",
                      ][i % 6],
                      points: t.points,
                    }))}
                />
                {a.trends
                  .filter((t) =>
                    (view.trendCategories.length
                      ? view.trendCategories
                      : a.trends.slice(0, 3).map((x) => x.name)
                    ).includes(t.name),
                  )
                  .map((t) => (
                    <View style={{ gap: 10 }} key={t.name}>
                      <PlanAction
                        title={t.name}
                        onPress={() => category(t.name)}
                      />

                      <Body>
                        Total {format(t.amount)} · Monthly average{" "}
                        {format(t.average)} ·{" "}
                        {t.change === null
                          ? "No prior spending baseline"
                          : `${t.change.toFixed(1)}% vs comparison period`}
                      </Body>
                    </View>
                  ))}
                {!a.trends.length ? (
                  <Body>No spending to compare yet.</Body>
                ) : null}
              </ReportCard>
            </>
          ) : (
            <ContextualUpgrade context="trends" tier="free" />
          )}
        </>
      ) : null}
      {view.section === "advanced" ? (
        w.paid ? (
          <>
            <ReportOutlook
              key={JSON.stringify(view)}
              report={r}
              section="advanced"
            />
            <ReportCard title="Cash Flow">
              <ReportsCashFlow report={r} />
            </ReportCard>
            <ReportCard title="Main Drivers">
              <SpendingDonut
                currency={c}
                categories={a.trends.map((t) => ({
                  name: t.name,
                  amount: Math.abs(t.delta),
                }))}
                totalLabel="Total change size"
                variant="category"
              />
              {!a.trends.some((t) => t.delta !== 0) ? (
                <Body>No category spending changes in this period.</Body>
              ) : (
                <Body>Category changes · increases and decreases</Body>
              )}
              {a.trends
                .filter((t) => t.delta !== 0)
                .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta))
                .map((t) => (
                  <View
                    key={t.name}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      paddingVertical: 8,
                    }}
                  >
                    <CategoryMark name={t.name} size={24} />
                    <Text style={{ flex: 1, color: colors.ink, fontSize: 14 }}>
                      {t.name}
                    </Text>
                    <Text style={{ color: colors.ink, fontSize: 14 }}>
                      {t.delta > 0 ? "+" : ""}
                      {format(t.delta)}
                    </Text>
                  </View>
                ))}
            </ReportCard>
            <ReportCard title="Next Steps">
              <Body>{a.reviewCount} transactions need review.</Body>
              <PlanAction
                title="Review transactions"
                onPress={() => open({ reviewFilter: "pending" })}
              />
              <PlanAction
                title="Ask Clover"
                tone="ask"
                onPress={() => askClover({ page: "reports", title: "Reports" })}
              />
            </ReportCard>
            <ReportCard title="Goal Check">
              {r.goal ? (
                <>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 12,
                    }}
                  >
                    <Icon name="flag-outline" size={28} />
                    <Text
                      style={{
                        fontFamily: "Poppins-SemiBold",
                        fontSize: 18,
                        color: colors.ink,
                      }}
                    >
                      {r.goal.title}
                    </Text>
                  </View>
                  {r.goal.progress !== null ? (
                    <>
                      <Progress value={r.goal.progress} />
                      <Body>{Math.round(r.goal.progress)}% Complete</Body>
                    </>
                  ) : null}
                  <Body>{r.goal.detail}</Body>
                </>
              ) : (
                <Body>Set a goal in this currency to see your progress.</Body>
              )}
              <PlanAction
                title="Open goals"
                onPress={() => router.push("/goals")}
              />
            </ReportCard>
          </>
        ) : (
          <ContextualUpgrade context="insights" tier="free" />
        )
      ) : null}
    </View>
  );
}
function StatementTable({
  report: r,
  open,
}: {
  report: ReportCurrencyData;
  open: (category: string, type: string, month?: string) => void;
}) {
  const { colors } = useTheme(),
    a = r.analysis,
    format = (n: number) => money(String(n), r.currency);
  const rows = [
    ...(["income", "expense"] as const).flatMap((type) => [
      {
        name: type === "income" ? "Income" : "Expenses",
        values: a.monthly.map((m) => m[type]),
        total: a.current[type],
        average: a.current[type] / a.months.length,
        type,
        summary: true,
      },
      ...a.statement
        .filter((r) => r.type === type)
        .map((r) => ({ ...r, summary: false })),
    ]),
    {
      name: "Net income",
      values: a.monthly.map((m) => m.income - m.expense),
      total: a.current.income - a.current.expense,
      average: (a.current.income - a.current.expense) / a.months.length,
      type: "income" as const,
      summary: true,
    },
  ];
  const cell = (
    value: string,
    key: string,
    action?: () => void,
    width = 130,
  ) => (
    <Pressable
      key={key}
      accessibilityRole={action ? "button" : undefined}
      onPress={action}
      style={{
        width,
        minHeight: 52,
        padding: 10,
        justifyContent: "center",
        borderBottomWidth: 1,
        borderColor: colors.line,
      }}
    >
      <Text
        style={{
          color: action ? colors.teal : colors.ink,
          textAlign: key === "name" ? "left" : "right",
          fontSize: 12,
        }}
      >
        {value}
      </Text>
    </Pressable>
  );
  return (
    <ReportCard title="Income and expense statement">
      <Body>
        {r.currency} · Swipe the table to see months, totals, and averages. *
        Partial month; averages include partial months. Tap an amount for
        transactions.
      </Body>
      <ScrollView
        horizontal
        nestedScrollEnabled
        showsHorizontalScrollIndicator
        accessibilityLabel="Income and expense statement"
      >
        <View>
          <View style={{ flexDirection: "row" }}>
            {cell("Category", "name", undefined, 160)}
            {a.monthly.map((m) =>
              cell(m.month + (m.partial ? "*" : ""), m.month),
            )}
            {cell("Total", "total")}
            {cell("Monthly average", "average")}
          </View>
          {rows.map((row, i) => (
            <View
              key={row.type + row.name + i}
              style={{
                flexDirection: "row",
                backgroundColor: row.summary ? colors.pale : "transparent",
              }}
            >
              {cell(row.name, "name", undefined, 160)}
              {row.values.map((v, i) =>
                cell(
                  format(v),
                  a.months[i],
                  row.summary
                    ? undefined
                    : () => open(row.name, row.type, a.months[i]),
                ),
              )}
              {cell(format(row.total), "total")}
              {cell(format(row.average), "average")}
            </View>
          ))}
          <View style={{ flexDirection: "row" }}>
            {cell("Savings rate", "name", undefined, 160)}
            {a.monthly.map((m) =>
              cell(
                m.income > 0
                  ? `${savingsRate(m.income, m.expense)!.toFixed(1)}%`
                  : "N/A",
                m.month,
              ),
            )}
            {cell(
              a.current.income > 0
                ? `${savingsRate(a.current.income, a.current.expense)!.toFixed(1)}%`
                : "N/A",
              "total",
            )}
            {cell("—", "average")}
          </View>
        </View>
      </ScrollView>
    </ReportCard>
  );
}
