import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { money } from "./receipt-balanced-columns";

// A line extension can disagree with the unit column on a faint print.
// Keep only observed extensions or printed quantity times unit price.
// An ambiguous basket stays unresolved even when both sums reconcile.
type Row = { description: string; quantity?: number; options: number[] };
export function uniqueExtensions(rows: Row[], target: number) {
  if (
    rows.length < 2 ||
    rows.length > 80 ||
    !Number.isSafeInteger(target) ||
    target <= 0
  )
    return null;
  let paths = new Map<number, number[] | null>([[0, []]]);
  for (const row of rows) {
    const next = new Map<number, number[] | null>();
    for (const [sum, path] of paths)
      for (const price of new Set(row.options)) {
        if (!Number.isSafeInteger(price) || price <= 0 || sum + price > target)
          continue;
        const n = sum + price;
        next.set(n, next.has(n) || !path ? null : [...path, price]);
        if (next.size > 512) return null;
      }
    paths = next;
  }
  const result = paths.get(target);
  return result
    ? rows.map((r, i) => ({
        description: r.description,
        ...(r.quantity ? { quantity: r.quantity } : {}),
        amount: money(result[i]),
      }))
    : null;
}
function cents(s: string) {
  const m = s.match(/^(\d{1,5})[.,: ](\d{1,2})$/);
  if (m) return Number(m[1] + m[2].padEnd(2, "0"));
  return /^\d{3,6}$/.test(s) ? Number(s) : NaN;
}
function quantityLast(line: string): Row | null {
  // Quantity, price and extension may be joined in a narrow right column.
  const joined = line.match(/^(.+?) ([1-9])00(\d+[.,]\d\d)(\d{3,5})$/);
  if (joined)
    line = joined[1] + " " + joined[2] + ".00 " + joined[3] + " " + joined[4];
  const m = line.match(/^(.+?) ([1-9L])[.,]?00 (\d{1,6}(?:[.,:]\d\d)?) (.+)$/);
  if (!m) return null;
  return {
    description: m[1],
    quantity: Number(m[2].replace("L", "1")),
    options: [
      Number(m[2].replace("L", "1")) * cents(m[3]),
      cents(m[4].replace(/, +/, ",")),
    ],
  };
}
function quantityFirst(line: string): Row | null {
  const m = line.match(/^([1-9]) *(.+?) (\d{1,5}[., ]\d{1,2})$/);
  if (!m) return null;
  const unit = m[2].match(/^(.+?) ([\dL]+[.,]\d\d)$/);
  return {
    description: unit?.[1] ?? m[2],
    quantity: Number(m[1]),
    options: [cents(m[3]), unit ? Number(m[1]) * cents(unit[2]) : NaN],
  };
}
export function euroColumns(p: Bill, text: string): Bill {
  if (
    p.currency !== "EUR" ||
    !p.total ||
    p.items.some((i) => i.participantIds?.length || i.complimentary) ||
    p.items.reduce((sum, i) => sum + cents(i.amount ?? ""), 0) ===
      cents(p.total) ||
    p.tax ||
    p.tip ||
    p.discount ||
    p.serviceCharge ||
    p.rounding ||
    p.invoiceSuggestion ||
    p.reviewOnlyItems?.length ||
    p.participants?.length ||
    p.splitAllocations?.length ||
    !p.requiresReview
  )
    return p;
  const totals = [
    ...text.matchAll(/^TOTAL(?: EUROS|:)?\s+(\d+[.,]\d\d)\s*€?$/gim),
  ];
  if (totals.length !== 1 || cents(totals[0][1]) !== cents(p.total)) return p;
  const inclusive = /^IVA *INC/im.test(text);
  const base = text.match(
    /^BASE (\d+[.,]\d\d)\n\S+ (\d+(?:[.,]\d+)?)% (\d+[.,]\d\d)\nTOTAL EUROS /im,
  );
  if (inclusive === !!base) return p;
  const pay = cents(p.total),
    tax = base ? cents(base[3]) : 0,
    net = pay - tax;
  if (
    base &&
    (cents(base[1]) !== net ||
      Math.round((net * Number(base[2].replace(",", "."))) / 100) !== tax)
  )
    return p;
  const parts = text.split(
    inclusive ? /^Des\S+ Quant \S+ \S+$/im : /^UNIT\. DES\S+ PREU \S+$/im,
  );
  if (parts.length !== 2) return p;
  const body = parts[1].split(inclusive ? /^Ba\S+ .*%\S*$/im : /^BASE /im);
  if (body.length !== 2) return p;
  const rows: Row[] = [];
  for (const l of body[0].trim().split("\n")) {
    if (
      /[-−%]|\b(?:discount|subtotal|total|cash|visa|descompte|devoluci[oó])\b/i.test(
        l,
      )
    )
      return p;
    const row = inclusive ? quantityLast(l) : quantityFirst(l);
    if (row && /\p{L}/u.test(row.description)) rows.push(row);
    else if (rows.length && /^[\p{L}' ]{2,40}$/u.test(l))
      rows[rows.length - 1].description += " " + l;
    else return p;
  }
  const items = uniqueExtensions(rows, net);
  return items
    ? {
        ...p,
        items,
        subtotal: money(net),
        tax: tax ? money(tax) : null,
        confidence: Math.min(35, p.confidence),
        itemAmountsNeedReview: true,
        requiresReview: true,
        checkedLayout: "suggestion",
      }
    : p;
}
