import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  receiptDateDisagreements,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";

const cents = (n: string) => Math.round(Number(n) * 100);
const key = (s: string) =>
  s
    .normalize("NFD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

// Some registers print the extended price beside a quantity, then add
// service, GST on that combined base, and cash rounding. Never multiply an
// already extended price. Check each stage independently before skipping AI.
export function pairedGstTable(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    h === p ||
    !p.merchantName ||
    !h.merchantName ||
    !key(p.merchantName) ||
    key(p.merchantName) !== key(h.merchantName) ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    !p.total ||
    p.total !== h.total
  )
    return null;
  const read = (x: Bill) => {
    const t = readLocalReceiptOcrText(x.receiptText)?.trim(),
      e = readReceiptOpticalEvidence(x.receiptText);
    if (
      !t ||
      x.currency !== "SGD" ||
      x.currencyWarning ||
      x.participants.length ||
      x.splitAllocations.length ||
      x.reviewOnlyItems?.length ||
      Number(x.discount) ||
      Number(x.tip) ||
      receiptDateDisagreements(e).length ||
      hasConflictingReceiptTotalReading(e) ||
      classifyUnsettledPurchaseDocument(t) ||
      hasConflictingCashSettlement(t)
    )
      return null;
    if (
      !/\bSingapore +\d{6}\b/i.test(t) ||
      key(t.split("\n")[0]) !== key(p.merchantName!) ||
      /\b(?:void|refund|return|discount|deposit|payment|cash|tip|gratuity|balance|USD|MYR|EUR|PHP|unpaid|partial)\b|[€£₱]/i.test(
        t,
      )
    )
      return null;
    const stamp = /^(20\d\d-\d\d-\d\d) \d\d:\d\d:\d\d$/m.exec(t);
    if (
      !stamp ||
      stamp[1] !== p.billDate!.slice(0, 10) ||
      t.match(/\d{4}-\d\d-\d\d/g)?.length !== 1
    )
      return null;
    const recap =
      /^Subtotal: (\d+\.\d\d)\n[G6]ST \((\d{1,2}[%7]) of (\d+\.\d\d)\): (\d+\.\d\d)\nService Charge \(\d{1,2}[%7]\): (\d+\.\d\d)\nRounding adj\p{L}{0,12}: (\d+\.\d\d)\nTotal: (\d+\.\d\d)\nAmount Due: \7$/imu.exec(
        t,
      );
    if (
      !recap ||
      recap.index <= stamp.index ||
      /\d+\.\d\d|\b(?:total|subtotal|due|tender)\b/i.test(
        t.slice(0, stamp.index) + "\n" + t.slice(recap.index + recap[0].length),
      )
    )
      return null;
    const [, sub, rate, base, tax, fee, round, total] = recap;
    if (
      !cents(sub) ||
      !cents(tax) ||
      !cents(fee) ||
      cents(round) > 2 ||
      cents(base) !== cents(sub) + cents(fee) ||
      cents(base) + cents(tax) + cents(round) !== cents(total) ||
      total !== x.total ||
      sub !== x.subtotal ||
      fee !== x.serviceCharge ||
      (x.tax && x.tax !== tax) ||
      (x.rounding && x.rounding !== round)
    )
      return null;
    const rows = t
      .slice(stamp.index + stamp[0].length, recap.index)
      .trim()
      .split("\n")
      .map((l) => /^([1-9]\d?) (.{2,90}) ([A-Z]?\d*\.\d\d)$/.exec(l));
    return { rows, sub, rate, base, tax, fee, round, stamp: stamp[0] };
  };
  const a = read(p),
    b = read(h);
  if (
    !a ||
    !b ||
    a.stamp !== b.stamp ||
    a.sub !== b.sub ||
    a.tax !== b.tax ||
    a.fee !== b.fee ||
    a.round !== b.round ||
    a.rows.length !== b.rows.length
  )
    return null;
  const rate = [a.rate, b.rate].find((r) => r.endsWith("%"));
  if (
    !rate ||
    [a.rate, b.rate].some((r) => r !== rate && r !== rate.replace("%", "7")) ||
    Math.round((cents(a.base) * parseInt(rate, 10)) / 100) !== cents(a.tax)
  )
    return null;
  const items: Bill["items"] = [];
  let damaged = 0;
  for (const [i, r] of a.rows.entries()) {
    const w = b.rows[i];
    if (
      !r ||
      !w ||
      r[1] !== w[1] ||
      !/[a-z]/i.test(r[2]) ||
      key(r[2]).replace(/0/g, "o") !== key(w[2]).replace(/0/g, "o") ||
      /\b(?:tax|total|subtotal|charge|paid|tender|rounding)\b/i.test(r[2]) ||
      !/^\d+\.\d\d$/.test(r[3]) ||
      !cents(r[3])
    )
      return null;
    if (
      r[3] !== w[3] &&
      (!/^[A-Z]/.test(w[3]) || r[3].slice(1) !== w[3].slice(1) || ++damaged > 1)
    )
      return null;
    // The saved bill has no quantity column. Retain the printed count in
    // the label while keeping the amount as the extended line price.
    items.push({
      description: r[1] + " × " + r[2],
      quantity: Number(r[1]),
      amount: r[3],
    });
  }
  if (items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(a.sub))
    return null;
  return {
    ...p,
    items,
    tax: a.tax,
    rounding: a.round,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}
