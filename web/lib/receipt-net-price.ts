import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";

const cents = (s: string) => Math.round(Number(s.replace(",", ".")) * 100);
const key = (s: string) =>
  s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
type Row = {
  inline: boolean;
  quantity: number;
  label: string;
  unit: number;
  net: number;
  credit: number;
  annotation: string;
};

// A discount printed beneath a row may already be in the extended price.
// Keep it attached to the item. Applying the footer discount again would
// understate the bill. Two reads must explain every cent independently.
function table(text: string, total: number): Row[] | null {
  if (/\b(?:refund|void|cancelled|return|gratuity)\b/i.test(text)) return null;
  const parts = text.split(/^QTY +ITEM +PRICE +TOTAL *\r?$/im);
  if (
    parts.length !== 2 ||
    /\d[.,]\d\d\b|\b(?:tendered|subtotal|balance due|grand total)\b/i.test(
      parts[0],
    )
  )
    return null;
  const footer =
    /^Discount +(\d+\.\d\d)\s+Total Amount\s+(\d+\.\d\d)\s+Tendered +(\d+\.\d\d)\s*$/im.exec(
      parts[1],
    );
  if (
    !footer ||
    cents(footer[2]) !== total ||
    cents(footer[3]) !== total ||
    /[^.\s]/.test(parts[1].slice(footer.index + footer[0].length))
  )
    return null;
  const body = parts[1]
    .slice(0, footer.index)
    .trim()
    .replace(/^\([A-Z]{2,3}\) +\([A-Z]{2,3}\)\s*/, "")
    .replace(/(\d+[.,]\d\d) *\r?\n(\d+[.,]\d\d) *$/gm, "$1 $2");
  const rows: Row[] = [];
  let detached = 0;
  for (const line of body
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter(Boolean)) {
    const price =
      /^(?:([1-9]\d?)x +)?(.+?) +(\d+[.,]\d\d) +(\d+[.,]\d\d)$/i.exec(line);
    if (price) {
      rows.push({
        inline: !!price[1],
        quantity: Number(price[1] || 0),
        label: price[2],
        unit: cents(price[3]),
        net: cents(price[4]),
        credit: 0,
        annotation: "",
      });
      continue;
    }
    const row = rows.at(-1);
    if (!row) return null;
    const qty = /^([1-9]\d?)x$/i.exec(line);
    if (qty) {
      if (row.quantity || ++detached > 1) return null;
      row.quantity = Number(qty[1]);
      continue;
    }
    const disc = /^\(Disc: *(\d+\.\d\d0{0,2})\)$/i.exec(line);
    if (disc) {
      if (row.annotation || !cents(disc[1])) return null;
      row.credit = cents(disc[1]);
      row.annotation = line;
      continue;
    }
    if (row.annotation || !/^[\p{L}][\p{L}\d &'./-]{0,50}$/u.test(line))
      return null;
    row.label += " " + line;
  }
  if (
    rows.length < 2 ||
    rows.some(
      (r) => !r.quantity || !r.net || r.quantity * r.unit - r.credit !== r.net,
    ) ||
    !cents(footer[1]) ||
    rows.reduce((s, r) => s + r.credit, 0) !== cents(footer[1]) ||
    rows.reduce((s, r) => s + r.net, 0) !== total
  )
    return null;
  return rows;
}

export function pairedNetPrices(
  p: Bill,
  raw: string,
  other?: string,
): Bill | null {
  if (
    !other ||
    !p.total ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.currencyWarning ||
    [p.tip, p.serviceCharge, p.rounding, p.tax].some(Number)
  )
    return null;
  const a = readLocalReceiptOcrText(raw),
    b = readLocalReceiptOcrText(other);
  if (!a || !b || a === b) return null;
  for (const text of [a, b]) {
    const code =
      /^QTY +ITEM +PRICE +TOTAL *\r?\n\(([A-Z]{2,3})\) +\(\1\)\r?$/m.exec(
        text,
      )?.[1];
    if (!code || (code === "RM" ? "MYR" : code) !== p.currency) return null;
  }
  const l = table(a, cents(p.total)),
    r = table(b, cents(p.total));
  if (!l || !r || l.length !== r.length || l.length !== p.items.length)
    return null;
  const discount = l.reduce((s, i) => s + i.credit, 0);
  if (p.discountParts?.length || p.reviewOnlyItems?.length) return null;
  if (
    p.tenders?.length &&
    (p.tenders.length !== 1 ||
      Math.round(p.tenders[0].amount * 100) !== cents(p.total) ||
      (p.tenders[0].currency && p.tenders[0].currency !== p.currency))
  )
    return null;
  if (p.discount && cents(p.discount) !== discount) return null;
  if (
    p.subtotal &&
    ![cents(p.total), cents(p.total) + discount].includes(cents(p.subtotal))
  )
    return null;
  const items: Bill["items"] = [];
  for (const [i, x] of l.entries()) {
    const y = r[i],
      item = p.items[i];
    if (
      (!x.inline && !y.inline) ||
      x.unit !== y.unit ||
      x.net !== y.net ||
      x.quantity !== y.quantity ||
      x.annotation !== y.annotation ||
      !item.amount ||
      cents(item.amount) !== x.net ||
      (item.quantity && item.quantity !== x.quantity) ||
      (item.unitPrice && cents(item.unitPrice) !== x.unit)
    )
      return null;
    const label = key(item.description);
    if (label !== key(x.label) && label !== key(y.label)) return null;
    const short = key(x.label),
      long = key(y.label);
    // Permit one dropped letter in a wrapped description only. Never
    // reconcile different model numbers or replace the selected spelling.
    if (short !== long) {
      const [u, v] = short.length < long.length ? [short, long] : [long, short];
      if (
        u.length < 14 ||
        v.length !== u.length + 1 ||
        !Array.from(v).some(
          (c, j) => /[a-z]/.test(c) && v.slice(0, j) + v.slice(j + 1) === u,
        )
      )
        return null;
    }
    items.push({
      ...item,
      quantity: x.quantity,
      unitPrice: x.credit ? null : (x.unit / 100).toFixed(2),
      description:
        x.quantity +
        "x " +
        item.description +
        (x.annotation ? " " + x.annotation : ""),
    });
  }
  return {
    ...p,
    items,
    discount: null,
    discountParts: [],
    subtotal: p.total,
    requiresReview: true,
    // The two complete tables prove the extensions. Keep spelling under review.
    itemAmountsNeedReview: false,
    confidence: Math.min(65, p.confidence),
  };
}

// Skip the remote read only when both images of the table agree, the
// currency and date are explicit, and the proposed shop is a shared header.
export function pairedDiscountTable(a: Bill, b?: Bill | null): Bill | null {
  if (
    !b ||
    !a.billDate ||
    a.billDate !== b.billDate ||
    a.total !== b.total ||
    a.currency !== b.currency ||
    b.currencyWarning ||
    b.participants.length ||
    b.splitAllocations.length
  )
    return null;
  const merchant = b.merchantName?.trim();
  if (
    !merchant ||
    !/[\p{L}]{3}/u.test(merchant) ||
    /\b(?:receipt|invoice|cashier|tel|customer|tax|sale|total|unknown|payment)\b/i.test(
      merchant,
    )
  )
    return null;
  if (
    a.merchantName &&
    key(a.merchantName) !== key(merchant) &&
    !/^\(?receipt no\b/i.test(a.merchantName)
  )
    return null;
  const result = pairedNetPrices(a, a.receiptText, b.receiptText);
  if (!result) return null;
  for (const raw of [a.receiptText, b.receiptText]) {
    const text = readLocalReceiptOcrText(raw)?.trim();
    if (
      !text ||
      !text
        .split(/\r?\n/)
        .slice(0, 3)
        .some((line) => key(line) === key(merchant))
    )
      return null;
    const date = [...text.matchAll(/^Date: +(\d\d)-(\d\d)-(\d{4})\b/gim)];
    if (
      date.length !== 1 ||
      Number(date[0][1]) <= 12 ||
      [date[0][3], date[0][2], date[0][1]].join("-") !== a.billDate.slice(0, 10)
    )
      return null;
  }
  return {
    ...result,
    merchantName: merchant,
    confidence: Math.min(result.confidence, b.confidence),
  };
}
