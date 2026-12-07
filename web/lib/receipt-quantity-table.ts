import {
  inferReceiptLocationCurrency,
  readPrintedReceiptCurrency,
} from "./receipt-currency-evidence";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { editableReceiptItems } from "../../shared/split-bill-experience";

const cents = (s: string) => Math.round(Number(s) * 100);
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

// A leading number may be the pack size. Compare the two printed item
// columns before treating it as a multiplier. Ignore unpriced modifiers
// for arithmetic, retaining both raw reads for review.
function table(text: string) {
  const parts = text.trim().split(/^QTY +ITEM +TOTAL *$/im);
  if (
    parts.length !== 2 ||
    classifyUnsettledPurchaseDocument(text) ||
    /\b(?:refund|void|unpaid|partial|discount|tip|gratuity|return|deposit|reversal)\b/i.test(
      text,
    )
  )
    return null;
  const recap =
    /^Subtotal +(\d{1,7}\.\d\d)\r?\n(GST|Tax) +(\d{1,7}\.\d\d)\r?\n(?:Take-Out |To Stay )?Total +(\d{1,7}\.\d\d)$/im.exec(
      parts[1],
    );
  if (
    !recap ||
    cents(recap[1]) + cents(recap[3]) !== cents(recap[4]) ||
    (parts[1].match(/^Subtotal\b/gim) || []).length !== 1
  )
    return null;
  const rows = parts[1]
    .slice(0, recap.index)
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim());
  const items = [];
  for (let i = 0; i < rows.length; i++) {
    const m = /^(?:(.*?) +)?(\d{1,7}\.\d\d)$/.exec(rows[i]);
    if (!m) {
      if (/\d[.,]\d|[$£€₱]/.test(rows[i])) return null;
      continue;
    }
    let label = m[1] || "";
    if (!label && i > 0 && /^1 +Delivery$/i.test(rows[i - 1]))
      label = rows[i - 1];
    if (!cents(m[2]) && /^1 +Delivery$/i.test(label)) continue;
    if (label === "1") label = rows[++i] || "";
    if (
      !cents(m[2]) ||
      !/[a-z]/i.test(label) ||
      /\d[.,]\d|\b(?:total|cash|change|tax|tender|payment|credit|balance)\b/i.test(
        label,
      )
    )
      return null;
    items.push({ label, amount: m[2] });
  }
  if (
    items.length < 2 ||
    items.length > 120 ||
    items.reduce((s, i) => s + cents(i.amount), 0) !== cents(recap[1])
  )
    return null;
  return { items, subtotal: recap[1], tax: recap[3], total: recap[4] };
}

export function recoverQuantityTable(p: Bill, h?: Bill | null): Bill {
  if (
    !h ||
    !p.total ||
    editableReceiptItems(p).length ||
    [p, h].some(
      (x) =>
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        [x.tip, x.discount, x.rounding, x.serviceCharge].some(Number),
    )
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (!a || !b || a === b || !/QTY +ITEM +TOTAL/i.test(a)) return p;
  const left = table(a),
    right = table(b);
  if (
    !left ||
    !right ||
    left.items.length !== right.items.length ||
    left.total !== right.total ||
    left.tax !== right.tax ||
    [p, h].some(
      (x) =>
        (x.total && cents(x.total) !== cents(left.total)) ||
        (x.tax && cents(x.tax) !== cents(left.tax)) ||
        (x.subtotal && cents(x.subtotal) !== cents(left.subtotal)),
    )
  )
    return p;
  const items: Bill["items"] = [];
  for (const [i, x] of left.items.entries()) {
    const y = right.items[i];
    if (x.amount !== y.amount) return p;
    // Only strip the single-unit column if the other transcript independently
    // supplies the same product. Never multiply a number inside its name.
    const label = x.label.replace(/^1 +/, "");
    if (key(label) !== key(y.label) && "1" + key(label) !== key(y.label))
      return p;
    items.push({ description: label, amount: x.amount });
  }
  const region = inferReceiptLocationCurrency(a)?.currency;
  const agreed =
    region &&
    region === inferReceiptLocationCurrency(b)?.currency &&
    [a, b].every((text) => {
      const printed = readPrintedReceiptCurrency(text, region);
      return (
        !printed || (printed.kind === "printed" && printed.currency === region)
      );
    });
  const currency =
    agreed &&
    [p, h].every((x) => x.currencyMentions.every((code) => code === region)) &&
    !p.currencyWarning &&
    !h.currencyWarning &&
    [p, h].every(
      (x) =>
        !x.currencySource ||
        x.currencySource === "user_default" ||
        x.currency === region,
    )
      ? region
      : p.currency;
  const result: Bill = {
    ...p,
    currency,
    currencySource:
      currency !== p.currency ? "receipt_location" : p.currencySource,
    items,
    subtotal: left.subtotal,
    tax: left.tax,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
  return editableReceiptItems(result).length ? result : p;
}
