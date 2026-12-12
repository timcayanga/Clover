import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { balanced, sum } from "./receipt-checked-layout";
import { money } from "./receipt-balanced-columns";
import { features, meta, score } from "./receipt-layout-features";
import { layoutWeights } from "./receipt-layout-weights";
type Rows = ReturnType<typeof features>;

// Some tills print a category summary after each section, followed by
// an unlabelled grand total. Only remove a summary when its complete
// preceding block independently proves it. Preserve identical purchases.
export function groupedSale(p: Bill, rows: Rows) {
  const charged = rows.filter((r) => r.price);
  const end = charged.at(-1);
  if (!end || !/^[£€$₱]$/.test(end.label) || p.tax || p.serviceCharge) return;
  if (
    (end.label === "£" && p.currency !== "GBP") ||
    (end.label === "€" && p.currency !== "EUR") ||
    (end.label === "₱" && p.currency !== "PHP")
  )
    return;
  const items: Bill["items"] = [];
  let block = 0,
    groups = 0;
  for (const r of charged.slice(0, -1)) {
    if (
      /^(?:\d+ )?(?:food|drinks?|beverages?|kitchen|bar)\s*(?:total)?$/i.test(
        r.label,
      )
    ) {
      if (!block || block !== r.price) return;
      block = 0;
      groups++;
      continue;
    }
    if (
      meta.test(r.label) ||
      score(r.f, layoutWeights.item) < 0.1 ||
      !/^\d{1,2}\s+\p{L}/u.test(r.label)
    )
      return;
    items.push({ description: r.label, amount: money(r.price) });
    block += r.price;
  }
  if (block || groups < 2 || sum(items) !== end.price) return;
  return balanced(p, items, end.price, {});
}

// A repeated cash payment after an inclusive VAT analysis corroborates
// the gross balance. VAT buckets are disclosures, never extra charges.
export function grossSettlement(p: Bill, rows: Rows) {
  if (p.currency !== "EUR" || p.tax || p.serviceCharge) return;
  const charged = rows.filter((r) => r.price);
  const at = charged.findIndex((r) =>
    /^(saldo|gesamt|summe|totale)$/i.test(r.label),
  );
  const last = charged.at(-1);
  if (
    at < 2 ||
    !last ||
    !/^(bar|cash|contanti)$/i.test(last.label) ||
    last.price !== charged[at].price
  )
    return;
  const breakdown = charged.slice(at + 1, -1);
  const inclusive = breakdown.filter((r) => /\b(?:inkl|incl)\b/i.test(r.label));
  if (
    !inclusive.length ||
    inclusive.reduce((n, r) => n + r.price, 0) !== last.price ||
    breakdown.some(
      (r) =>
        !inclusive.includes(r) &&
        !/^(?:€|(?:m?wst|hst|vat|tax|iva)\b.*)$/i.test(r.label),
    )
  )
    return;
  const items: Bill["items"] = [];
  for (const r of charged.slice(0, at)) {
    if (
      !/\p{L}{2}/u.test(r.label) ||
      meta.test(r.label) ||
      score(r.f, layoutWeights.item) < 0.12
    )
      return;
    items.push({ description: r.label, amount: money(r.price) });
  }
  return balanced(p, items, last.price, {});
}

// Printed extensions are stronger than inferred column positions. Accept
// only when every extension, the count or payment, and the gross total agree.
export function extendedSale(p: Bill, t: string) {
  if (
    p.tax ||
    p.serviceCharge ||
    p.tip ||
    p.discount ||
    p.rounding ||
    /\b(?:correction|refund|discount|void|deposit|estimate|provisional|suggested)\b/i.test(
      t,
    )
  )
    return;
  const lines = t
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const totals = lines.flatMap((line, i) => {
    const m = line.match(
      /^(?:total no\. items:\s*(\d+)\s+)?(?:total amount|totaal|grand total|total)\s*:?\s*(EUR|GBP|€|£|E)?\s*(\d+[.,]\d\d)$/i,
    );
    return m
      ? [
          {
            i,
            count: Number(m[1] || 0),
            mark: m[2]?.toUpperCase(),
            pay: Number(m[3].replace(/[.,]/, "")),
          },
        ]
      : [];
  });
  if (totals.length !== 1) return;
  const { i, count, mark, pay } = totals[0];
  const british =
    /\bVAT Reg(?:istration)? No\.?\s*:?\s*GB\s*\d/i.test(t) &&
    /\.co\.uk\b/i.test(t);
  const currency =
    mark === "EUR" || mark === "€"
      ? "EUR"
      : mark === "GBP" || mark === "£" || (mark === "E" && british)
        ? "GBP"
        : null;
  if (
    !currency ||
    (p.currency !== currency && p.currencySource !== "user_default") ||
    /\b(?:USD|CAD|AUD|SGD|PHP)\b/i.test(t) ||
    (currency === "GBP" && /€|\bEUR\b/i.test(t)) ||
    (currency === "EUR" && /£|\bGBP\b/i.test(t))
  )
    return;
  const paid = lines.slice(i + 1).some((l) => {
    const m = l.match(
      /^(?:credit\s*card|cash|paid|payment)\s*:?\s*(\d+[.,]\d\d)$/i,
    );
    return m && Number(m[1].replace(/[.,]/, "")) === pay;
  });
  if (!count && !paid) return;
  const items: Bill["items"] = [];
  for (let j = 0; j < i; j++) {
    const m = lines[j].match(
      /^(.*?)\s*(\d{1,3})\s*[x×]\s+(\d+[.,]\d\d)\s+(\d+[.,]\d\d)(?: [A-Z])?$/i,
    );
    const n = lines[j].match(
      /^(\d{1,3})\s+(.+?)\s+(\d+[.,]\d\d)\s+(\d+[.,]\d\d)(?: [A-Z])?$/,
    );
    if (!m && !n) continue;
    const name = (m ? m[1] || lines[j - 1] : n![2])?.trim();
    const q = Number(m ? m[2] : n![1]),
      unit = Number((m ?? n)![3].replace(/[.,]/, "")),
      value = Number((m ?? n)![4].replace(/[.,]/, ""));
    if (
      !name ||
      !/[\p{L}]{2}/u.test(name) ||
      meta.test(name) ||
      !q ||
      q * unit !== value
    )
      return;
    items.push({
      description: q === 1 ? name : q + " × " + name,
      quantity: q,
      unitPrice: money(unit),
      amount: money(value),
    });
  }
  if (
    items.length < 2 ||
    (count && items.length !== count) ||
    sum(items) !== pay
  )
    return;
  return balanced(
    { ...p, currency, currencySource: "receipt_location" },
    items,
    pay,
    {},
  );
}
