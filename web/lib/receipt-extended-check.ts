import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  receiptDateDisagreements,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";
const cents = (s: unknown) => Math.round(Number(s) * 100);
const key = (s: string) => s.toLowerCase().replace(/\s/g, "");

// An unpriced modifier may align with the following price in one transcript.
// Use the printed quantity × unit price on the actual product and verify every
// extension in both transcripts before replacing the proposed breakdown.
export function recoverExtendedCheck(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  if (
    !h ||
    !p.total ||
    !p.billDate ||
    !p.merchantName ||
    p.merchantName !== v.merchant_raw ||
    [v.discount, v.service_charge, v.tip, v.rounding].some(
      (value) => value != null && Number(value) !== 0,
    ) ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 85 ||
    [p, h].some(
      (x) =>
        x.currency !== "USD" ||
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        Number(x.tip) ||
        Number(x.serviceCharge) ||
        Number(x.discount) ||
        Number(x.rounding) ||
        (x.total && x.total !== p.total) ||
        (x.billDate && x.billDate !== p.billDate),
    )
  )
    return p;
  const read = (x: Bill) => {
    const e = readReceiptOpticalEvidence(x.receiptText),
      raw = readLocalReceiptOcrText(x.receiptText);
    if (
      !raw ||
      receiptDateDisagreements(e).length ||
      hasConflictingReceiptTotalReading(e) ||
      classifyUnsettledPurchaseDocument(raw) ||
      hasConflictingCashSettlement(raw)
    )
      return null;
    const parts = raw.trim().split(/^SUGGESTED GRATUITY PRIOR TO DISCOUNT$/im);
    if (
      parts.length > 2 ||
      /\b(?:paid|total|tip|balance|due|tender|cash|charge)\b/i.test(
        parts[1] ?? "",
      ) ||
      /\b(?:void|refund|discount|tip|gratuity|deposit|partial|payment|cash|credit|tender)\b/i.test(
        parts[0],
      )
    )
      return null;
    return parts[0].trim();
  };
  const a = read(p),
    b = read(h);
  if (!a || !b || a.split("\n")[0] !== p.merchantName) return p;
  const recap =
    /^Subtotal\n(\d+\.\d\d)\nTax\n(\d+\.\d\d)\nTotal\n(\d+\.\d\d)\nBalance Due\n\3$/im.exec(
      a,
    );
  if (!recap || a.slice(recap.index + recap[0].length).trim()) return p;
  const [, sub, tax, total] = recap;
  if (
    total !== p.total ||
    cents(v.total) !== cents(total) ||
    cents(v.subtotal) !== cents(sub) ||
    cents(v.tax) !== cents(tax) ||
    !cents(tax) ||
    cents(sub) + cents(tax) !== cents(total)
  )
    return p;
  const witnessEnd = [
    sub,
    "Subtotal",
    tax,
    "Tax",
    total,
    "Total",
    total,
    "Balance Due",
  ].join("\n");
  if (!b.endsWith(witnessEnd)) return p;
  const body = a.slice(0, recap.index).trim(),
    other = b.slice(0, -witnessEnd.length).trim();
  const rows = body.split("\n"),
    items: Bill["items"] = [],
    expected: string[] = [];
  let started = false,
    modifier = false;
  for (const line of rows) {
    const m =
      /^([A-Za-z][A-Za-z '&.-]{1,70}) \(([1-9]\d?) @([0-9]+\.\d\d)\) (\d+\.\d\d)(?: (\$\d+))?$/.exec(
        line,
      );
    if (!m) {
      const note = /^\(([1-9]\d?)\) *([a-z][a-z '&.-]{1,50})$/i.exec(line);
      if (started && note && Number(note[1]) === items.at(-1)?.quantity) {
        modifier = true;
        expected.push(line);
        continue;
      }
      if (started || /\d+\.\d\d|\b(?:total|subtotal|tax|balance)\b/i.test(line))
        return p;
      continue;
    }
    started = true;
    const [, label, q, unit, price, artifact] = m;
    if (
      !cents(price) ||
      Number(q) * cents(unit) !== cents(price) ||
      /\b(?:tax|total|balance|service|charge)\b/i.test(label) ||
      (artifact && artifact !== "$" + total.split(".")[0])
    )
      return p;
    items.push({ description: label, quantity: Number(q), amount: price });
    expected.push(price + (artifact ?? ""), label + "(" + q + "@" + unit + ")");
  }
  if (
    !modifier ||
    items.length < 2 ||
    items.length > 80 ||
    items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(sub)
  )
    return p;
  const target = key(expected.join(""));
  const witness = key(
    other
      .replace(/(\$\d+)\.(?=\s|$)/g, "$1")
      .replace(/\((\d+) 0(?=\d+\.\d\d\))/g, "($1@"),
  );
  if (
    !witness.endsWith(target) ||
    /\d+\.\d\d|subtotal|balance/.test(witness.slice(0, -target.length))
  )
    return p;
  return {
    ...p,
    items,
    subtotal: sub,
    tax,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}
