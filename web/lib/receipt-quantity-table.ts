import {
  inferReceiptLocationCurrency,
  readPrintedReceiptCurrency,
} from "./receipt-currency-evidence";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  hasConflictingReceiptTotalReading,
  readReceiptOpticalEvidence,
  readLocalReceiptOcrText,
} from "./local-receipt-ocr-envelope";
import { hasConflictingCashSettlement } from "./receipt-item-table";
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

// Some registers prefix the grand total with the checkout time. A generic
// item reader can then treat the entire bill as one more purchase.
function timedCheck(p: Bill) {
  const text = readLocalReceiptOcrText(p.receiptText)?.trim();
  if (
    !text ||
    !p.billDate ||
    !p.merchantName ||
    p.currencyWarning ||
    p.currencyMentions.some((c) => c !== p.currency) ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length ||
    [p.serviceCharge, p.tip, p.discount, p.rounding].some(Number) ||
    classifyUnsettledPurchaseDocument(text) ||
    /\b(?:void|refund|discount|tip|gratuity|deposit|reversal|partial|balance|cash|change)\b/i.test(
      text,
    )
  )
    return null;
  const lines = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    lines[0].toLowerCase() !== p.merchantName.toLowerCase() ||
    !/[a-z]{3}/i.test(lines[0]) ||
    /^(?:restaurant|receipt|cafe|store)$/i.test(lines[0])
  )
    return null;
  if (
    hasConflictingCashSettlement(text) ||
    hasConflictingReceiptTotalReading(readReceiptOpticalEvidence(p.receiptText))
  )
    return null;
  const printedCurrency = readPrintedReceiptCurrency(text, p.currency);
  if (
    printedCurrency &&
    (printedCurrency.kind !== "printed" ||
      printedCurrency.currency !== p.currency)
  )
    return null;
  if (/\b\d{1,4}[-/]\d{1,2}[-/]\d{2,4}\b/.test(text)) return null;
  const ticket = [...text.matchAll(/\bChk +([0-9]+)\b/gi)];
  const date = [
    ...text.matchAll(/\b([A-Z]{3})(\d\d?)'(\d\d) +\d{1,2}:\d\d[AP]M\b/gi),
  ];
  if (ticket.length !== 1 || date.length !== 1) return null;
  const month =
    "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC"
      .split(" ")
      .indexOf(date[0][1].toUpperCase()) + 1;
  if (
    !month ||
    p.billDate.slice(0, 10) !==
      [
        "20" + date[0][3],
        String(month).padStart(2, "0"),
        date[0][2].padStart(2, "0"),
      ].join("-")
  )
    return null;
  const start = lines.findIndex((l) => /\d+\.\d\d/.test(l));
  const end = lines.findIndex((l) => /^subtotal /i.test(l));
  if (
    start < 1 ||
    lines.slice(0, start).some((l) => /\b(?:total|subtotal|tax)\b/i.test(l)) ||
    end - start < 2 ||
    end - start > 120
  )
    return null;
  const recap =
    /^Subtotal (\d+\.\d\d)\nTax (\d+\.\d\d)\n(\d{1,2}:\d\d[AP]M) Total (\d+\.\d\d)$/i.exec(
      lines.slice(end, end + 3).join("\n"),
    );
  if (
    !recap ||
    lines.slice(end + 3).some((l) => /\d+[.,]\d\d|\btotal\b/i.test(l))
  )
    return null;
  const [, subtotal, tax, time, total] = recap;
  if (
    !cents(total) ||
    cents(subtotal) + cents(tax) !== cents(total) ||
    (p.total && cents(p.total) !== cents(total)) ||
    (p.subtotal && cents(p.subtotal) !== cents(subtotal)) ||
    (p.tax && cents(p.tax) !== cents(tax))
  )
    return null;
  const rows = [];
  for (const line of lines.slice(start, end)) {
    const m = /^([1-9]\d?) +(.+?) +(\d{1,7}\.\d\d)$/.exec(line);
    if (!m) return null;
    const [, q, label, amount] = m;
    const rate = /^(.+?) +(@|8) +(\d+\.\d\d)$/.exec(label);
    const name = (rate?.[1] ?? label).replace(/^\*+|\*+$/g, "").trim();
    if (
      !/[a-z]/i.test(name) ||
      /[0-9][.,][0-9]|\b(?:total|subtotal|tax|paid|payment|tender|credit)\b/i.test(
        name,
      ) ||
      (rate && Number(q) * cents(rate[3]) !== cents(amount))
    )
      return null;
    rows.push({
      name,
      q,
      amount,
      unit: rate?.[3],
      explicit: rate?.[2] === "@",
    });
  }
  if (rows.reduce((sum, r) => sum + cents(r.amount), 0) !== cents(subtotal))
    return null;
  return { rows, total, subtotal, tax, time, id: ticket[0][1] };
}

export function pairedTimedCheck(a: Bill, b?: Bill | null): Bill | null {
  if (
    !b ||
    readLocalReceiptOcrText(a.receiptText)?.trim() ===
      readLocalReceiptOcrText(b.receiptText)?.trim() ||
    a.currency !== b.currency ||
    a.billDate !== b.billDate ||
    a.merchantName?.toLowerCase() !== b.merchantName?.toLowerCase()
  )
    return null;
  const x = timedCheck(a),
    y = timedCheck(b);
  if (
    !x ||
    !y ||
    x.id !== y.id ||
    x.time !== y.time ||
    x.total !== y.total ||
    x.tax !== y.tax ||
    x.rows.length !== y.rows.length
  )
    return null;
  const items: Bill["items"] = [];
  for (const [i, r] of x.rows.entries()) {
    const s = y.rows[i];
    if (
      r.name.toLowerCase() !== s.name.toLowerCase() ||
      r.q !== s.q ||
      r.amount !== s.amount ||
      r.unit !== s.unit ||
      (r.unit && !r.explicit && !s.explicit)
    )
      return null;
    items.push({
      description:
        (r.q === "1" ? "" : r.q + " × ") +
        r.name +
        (r.unit ? " @ " + r.unit : ""),
      amount: r.amount,
    });
  }
  const result: Bill = {
    ...a,
    items,
    total: x.total,
    subtotal: x.subtotal,
    tax: x.tax,
    deviceItemEvidence: b.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(a.confidence, 40),
  };
  return editableReceiptItems(result).length ===
    items.filter((i) => Number(i.amount) > 0).length + Number(cents(x.tax) > 0)
    ? result
    : null;
}
