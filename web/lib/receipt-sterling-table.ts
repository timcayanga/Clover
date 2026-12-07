import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  receiptDateDisagreements,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";

const cents = (s: string) => Math.round(Number(s) * 100);
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

// UK VAT is already included in these gross prices. Prove the charge,
// basket and amount due independently in both readings before skipping vision.
function proof(x: Bill) {
  if (
    x.currency !== "GBP" ||
    x.currencyWarning ||
    x.currencyMentions.some((code) => code !== "GBP") ||
    x.participants.length ||
    x.splitAllocations.length ||
    x.reviewOnlyItems?.length ||
    [x.tip, x.discount, x.rounding].some(Number)
  )
    return null;
  const t = readLocalReceiptOcrText(x.receiptText)?.trim().replace(/\r/g, "");
  if (
    !t ||
    !t.includes("£") ||
    !/\bVAT *(?:Number|No) *[.:]? *\d{9}\b/i.test(t) ||
    classifyUnsettledPurchaseDocument(t) ||
    hasConflictingCashSettlement(t) ||
    /\b(?:refund|void|unpaid|partial|deposit|discount|coupon|reversal|tip|gratuity|balance|payment|paid|cash|change|tender|credit|USD|EUR)\b|[$€₱]|[(−-] *£\d/i.test(
      t,
    )
  )
    return null;
  const e = readReceiptOpticalEvidence(x.receiptText);
  if (
    receiptDateDisagreements(e).length ||
    hasConflictingReceiptTotalReading(e)
  )
    return null;
  const dates = [...t.matchAll(/\b([o0-3]\d)\/(\d\d)\/(20\d\d) +\d\d?:\d\d/gi)];
  if (
    dates.length !== 1 ||
    (t.match(/\b[o0-3]?\d[\/.\-]\d{1,2}[\/.\-](?:20)?\d\d\b/gi) || [])
      .length !== 1
  )
    return null;
  const [, day, month, year] = dates[0],
    iso = year + "-" + month + "-" + day.replace(/o/i, "0"),
    date = new Date(iso + "T00:00:00Z");
  if (
    !Number.isFinite(date.valueOf()) ||
    date.toISOString().slice(0, 10) !== iso ||
    (x.billDate && x.billDate.slice(0, 10) !== iso)
  )
    return null;
  const merchant = t.split("\n")[0].trim();
  if (
    !/^[\p{L}][\p{L} '&.-]{2,70}$/u.test(merchant) ||
    /^(?:receipt|invoice|customer|copy|tax|order|table|welcome)\b/i.test(
      merchant,
    )
  )
    return null;
  const text = t.slice(dates[0].index! + dates[0][0].length);
  const recap =
    /^(\d+) Item\(s\) £(\d+\.\d\d)\nService Charge @ (\d{1,2}(?:\.\d{1,2})?)% £(\d+\.\d\d)\nA[mnu]ount Due £(\d+\.\d\d)\nRate Net Tax Gross\n\d+% £(\d+\.\d\d) £(\d+\.\d\d) £\2$/im.exec(
      text,
    );
  const grid =
    /^Total Qty (\d+)\n(?:Sub Total £(\d+\.\d\d)\nService Charge |£(\d+\.\d\d)\nSub Total\n)\((\d{1,2}(?:\.\d{1,2})?)%\) £(\d+\.\d\d)\n(?:Total £(\d+\.\d\d)|Service Charge\n£(\d+\.\d\d)\nTotal)\nAmount Due\n£(\d+\.\d\d)$/im.exec(
      text,
    );
  if (
    !!recap === !!grid ||
    (t.match(/^A[mnu]ount Due\b/gim) || []).length !== 1
  )
    return null;
  // Do not accept an extra total outside the verified summary.
  const summary = recap ?? grid!;
  if (
    /^(?:grand +)?total(?: +due)?\b/im.test(
      text.slice(summary.index + summary[0].length),
    )
  )
    return null;
  if (recap && cents(recap[6]) + cents(recap[7]) !== cents(recap[2]))
    return null;
  if (grid && (grid[6] || grid[7]) !== grid[8]) return null;
  const count = Number((recap || grid!)[1]),
    subtotal = recap ? recap[2] : grid![2] || grid![3],
    rate = recap ? recap[3] : grid![4],
    fee = recap ? recap[4] : grid![5],
    total = recap ? recap[5] : grid![8];
  if (
    !count ||
    count > 100 ||
    !cents(fee) ||
    Math.round((cents(subtotal) * Math.round(Number(rate) * 100)) / 10000) !==
      cents(fee) ||
    cents(subtotal) + cents(fee) !== cents(total) ||
    (x.total && cents(x.total) !== cents(total)) ||
    (x.serviceCharge && cents(x.serviceCharge) !== cents(fee))
  )
    return null;
  let body = text.slice(0, (recap || grid!).index).trim();
  if (grid) {
    const parts = body.split(/^PRICE QTY TOTAL\nPRODUCT(?: |\n)/im);
    if (parts.length !== 2 || parts[0].includes("£")) return null;
    body = parts[1].replace(
      /^(£\d+\.\d\d +\d+ +£\d+\.\d\d)\n([^£\n]+)$/gm,
      "$2 $1",
    );
  }
  const items: Bill["items"] = [];
  let units = 0;
  for (const line of body.split("\n")) {
    const m = grid
      ? /^([^£]+) £(\d+\.\d\d) ([1-9]\d?) £(\d+\.\d\d)$/.exec(line)
      : /^([^£]+) £(\d+\.\d\d)$/.exec(line);
    if (
      !m ||
      !/[a-z]/i.test(m[1]) ||
      /\b(?:total|tax|fee|charge|due|vat)\b/i.test(m[1])
    )
      return null;
    const quantity = Number(m[3] || 1),
      amount = m[4] || m[2];
    if (!cents(amount) || cents(m[2]) * quantity !== cents(amount)) return null;
    units += quantity;
    items.push({
      description: m[1].replace(/_/g, " "),
      quantity,
      unitPrice: m[2],
      amount,
    });
  }
  if (
    units !== count ||
    items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(subtotal)
  )
    return null;
  return { t, merchant, iso, items, subtotal, rate, fee, total, grid: !!grid };
}
export function pairedSterlingTable(p: Bill, h?: Bill | null): Bill | null {
  if (!h || p.currency !== "GBP") return null;
  const a = proof(p),
    b = proof(h);
  if (
    !a ||
    !b ||
    a.t === b.t ||
    a.merchant !== b.merchant ||
    a.t.match(/\bVAT *(?:Number|No) *[.:]? *(\d{9})\b/i)?.[1] !==
      b.t.match(/\bVAT *(?:Number|No) *[.:]? *(\d{9})\b/i)?.[1] ||
    a.iso !== b.iso ||
    a.total !== b.total ||
    a.rate !== b.rate ||
    a.fee !== b.fee ||
    a.grid !== b.grid ||
    a.items.length !== b.items.length
  )
    return null;
  for (const [i, item] of a.items.entries()) {
    const other = b.items[i];
    const label = (s: string) =>
      key(s.replace(/^1 +/, "").replace(/\bspecjal\b/i, "special"));
    if (
      item.amount !== other.amount ||
      item.quantity !== other.quantity ||
      label(item.description) !== label(other.description)
    )
      return null;
  }
  const description = a.grid
    ? "Service Charge (" + a.rate + "%)"
    : "Service Charge @ " + a.rate + "%";
  return {
    ...p,
    merchantName: a.merchant,
    billDate: a.iso + "T00:00:00.000Z",
    subtotal: a.subtotal,
    total: a.total,
    items: [...a.items, { description, amount: a.fee }],
    tax: null,
    serviceCharge: null,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}
