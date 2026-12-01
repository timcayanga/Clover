/** Presentation helpers only. Never mutate saved bills or recorded payments. */
export type SplitPerson = {
  id: string;
  name: string;
  avatarUrl?: string | null;
};
export type SplitItem = {
  id?: string;
  description: string;
  amount: string;
  participantIds: string[];
  splitMethod?: "equal" | "exact" | "percentage" | "shares";
  allocations?: { participantId: string; value: string }[];
};
/** A separately printed service charge can fill the exact gap between items and payable. */
export function receiptServiceChargeItem(
  items: readonly { amount?: string | null }[], fee: string | null | undefined, total: string | null | undefined,
) {
  const cents = (value: string | null | undefined) =>
    value && /^\d+(?:\.\d{1,2})?$/.test(value) ? Math.round(Number(value) * 100) : NaN;
  const feeCents = cents(fee);
  if (!items.length || !Number.isSafeInteger(feeCents) || feeCents <= 0) return null;
  const payable = cents(total);
  const sum = items.reduce((n, item) => n + cents(item.amount), 0);
  return Number.isSafeInteger(payable) && sum + feeCents === payable
    ? { description: "Service Charge", amount: (feeCents / 100).toFixed(2) } : null;
}
/** Only offer rows whose amounts together account for the printed payable. */
export function editableReceiptItems(preview: {
  items: readonly { description: string; amount: string | null }[];
  serviceCharge?: string | null; total: string | null; currencyWarning?: string | null;
}) {
  const rows = preview.items.filter(i => i.description && Number(i.amount) > 0)
    .map(i => ({description:i.description, amount:i.amount!}));
  const charge = receiptServiceChargeItem(rows, preview.serviceCharge, preview.total);
  if (charge) rows.push(charge);
  const sum = rows.reduce((n,row) => n + Math.round(Number(row.amount)*100),0);
  return sum === Math.round(Number(preview.total)*100) && !/mixed currencies|multiple currencies/i.test(preview.currencyWarning ?? "") ? rows : [];
}

export function receiptScope(circle?: string, group?: string, person?: string) {
  return encodeURIComponent(JSON.stringify([circle || "", group || "", person || ""]));
}

export const splitMethods = [
  { value: "equal", label: "Equally", icon: "＝" },
  { value: "exact", label: "By amount", icon: "₱" },
  { value: "percentage", label: "By percent", icon: "%" },
] as const;

/** Integer cents keep displayed equal splits reconciled, including odd cents. */
export function splitItemTotals(
  people: SplitPerson[],
  items: SplitItem[],
  adjustment = 0,
) {
  const totals = Object.fromEntries(people.map((p) => [p.id, 0]));
  for (const item of items) {
    const selected = people.filter((p) => item.participantIds.includes(p.id));
    if (!selected.length) continue;
    const cents = Math.round((Number(item.amount) || 0) * 100);
    const allocations = new Map(
      (item.allocations ?? []).map((a) => [
        a.participantId,
        Math.max(0, Number(a.value) || 0),
      ]),
    );
    const method = item.splitMethod ?? "equal";
    if (method === "exact") {
      for (const p of selected)
        totals[p.id] += Math.round((allocations.get(p.id) ?? 0) * 100);
      continue;
    }
    const weights = selected.map((p) =>
      method === "equal" ? 1 : (allocations.get(p.id) ?? 0),
    );
    const sum = weights.reduce((a, b) => a + b, 0);
    if (!sum) continue;
    const raw = weights.map(
      (v) => (cents * v) / (method === "percentage" ? 100 : sum),
    );
    const rounded = raw.map(Math.floor);
    // Allocate the residual only for a complete, valid split.
    if (method !== "percentage" || Math.abs(sum - 100) < 0.001) {
      let rest = cents - rounded.reduce((a, b) => a + b, 0);
      const order = raw
        .map((v, i) => ({ i, fraction: v - rounded[i] }))
        .sort((a, b) => b.fraction - a.fraction || a.i - b.i);
      for (const entry of order) {
        if (rest-- <= 0) break;
        rounded[entry.i]++;
      }
    }
    selected.forEach((p, i) => {
      totals[p.id] += rounded[i];
    });
  }
  const base = Object.values(totals).reduce((sum, value) => sum + value, 0);
  const extra = Math.round(adjustment * 100);
  if (base > 0 && extra) {
    const apportioned = people.map((p) => (extra * totals[p.id]) / base);
    const cents = apportioned.map(Math.trunc);
    let residual = extra - cents.reduce((sum, n) => sum + n, 0);
    const order = apportioned
      .map((value, i) => ({ i, fraction: Math.abs(value - cents[i]) }))
      .sort((a, b) => b.fraction - a.fraction || a.i - b.i);
    for (const { i } of order) {
      if (!residual) break;
      const unit = residual > 0 ? 1 : -1;
      cents[i] += unit;
      residual -= unit;
    }
    people.forEach((p, i) => {
      totals[p.id] += cents[i];
    });
  }
  return Object.fromEntries(
    Object.entries(totals).map(([id, cents]) => [id, cents / 100]),
  );
}

export function suggestBillCategory(
  title: string,
  descriptions: string[] = [],
) {
  const text = [title, ...descriptions].join(" ").toLowerCase();
  const rules = [
    [
      /\b(food|dining|lunch|dinner|breakfast|restaurant|coffee|cafe|pasta|pizza|falafel|mezze platter|tombik|chicken|drinks|spirits library|velveteen house|cocktail bar|bistro|tavern|pub|mocktails?|cocktails?)\b/,
      "Food & Dining",
    ],
    [/\b(groceries|grocery|supermarket)\b/, "Groceries"],
    [/\b(taxi|ride|uber|grab|transport|fare|parking|fuel)\b/, "Transport"],
    [/\b(rent|housing|apartment)\b/, "Housing"],
    [/\b(electric|electricity|water|internet|utilities|wifi)\b/, "Utilities"],
    [/\b(hotel|flight|travel|airfare|vacation)\b/, "Travel"],
    [/\b(movie|cinema|concert|entertainment)\b/, "Entertainment"],
  ] as const;
  const found = rules.find(([pattern]) => pattern.test(text));
  return found
    ? {
        name: found[1],
        confidence: 80,
        reason: "Suggested from the bill title and line items.",
      }
    : null;
}

export function paymentRequestMessage(
  recipient: string,
  entries: {
    title: string;
    amount: string;
    currency: string;
    date?: string;
    url: string;
    payeeName?: string;
    bankDetails?: string[];
    note?: string | null;
  }[],
) {
  const payee = entries[0]?.payeeName || "Your contact";
  const totals = new Map<string, number>();
  for (const entry of entries)
    totals.set(
      entry.currency,
      (totals.get(entry.currency) ?? 0) +
        Math.round(Number(entry.amount) * 100),
    );
  const amount = [...totals]
    .map(
      ([currency, cents]) =>
        currency +
        " " +
        (cents / 100).toLocaleString("en-PH", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }),
    )
    .join(" and ");
  const banks = [...new Set(entries.flatMap((e) => e.bankDetails ?? []))];
  const urls = entries.map((e) => new URL(e.url));
  const tokens = urls.map(
    (url) =>
      url.pathname.match(
        /^\/split-bill\/request\/([A-Za-z0-9_-]{20,100})$/,
      )?.[1],
  );
  const links =
    urls.length > 1 &&
    tokens.every(Boolean) &&
    urls.every((url) => url.origin === urls[0].origin)
      ? urls[0].origin + "/split-bill/request/bills#" + tokens.join(",")
      : entries.map((e) => e.url).join("\n");
  return [
    `Hi ${recipient || "there"}! ${payee} is requesting ${amount}.`,
    banks.length ? "Bank details\n" + banks.join("\n") : "",
    `You can check the breakdown at ${links}. Thanks!`,
    `Already paid? Let ${payee} know through the Clover link!`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
