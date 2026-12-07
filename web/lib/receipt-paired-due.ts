import { receiptEditDistance } from "./receipt-paired-header";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  hasConflictingReceiptTotalReading,
  readReceiptOpticalEvidence,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";
import { corroboratedRegisterDay } from "./receipt-date-evidence";
import { editableReceiptItems } from "../../shared/split-bill-experience";

const cents = (s: unknown) => Math.round(Number(s) * 100);
const key = (s: string) =>
  s
    .toLowerCase()
    .replace(/[1il]/g, "l")
    .replace(/0/g, "o")
    .replace(/[^a-z0-9]/g, "");
const money = (n: number) => (n / 100).toFixed(2);
const amounts = (s: string) => (s.match(/\b\d{1,7}\.\d\d\b/g) ?? []).map(cents);
function similar(a: string, b: string) {
  const x = key(a),
    y = key(b);
  if (
    !x ||
    !y ||
    x.length > 90 ||
    y.length > 90 ||
    Math.abs(x.length - y.length) > 2
  )
    return false;
  return receiptEditDistance(x, y) <= Math.min(3, Math.floor(y.length / 5));
}

// A VAT registration number is sometimes mistaken for a tax. A complete
// balance-due table can disprove that reading without guessing a missing fee.
function balance(t: string) {
  const due = /^(?:\d\d?:\d\d +)?Balance Due +(\d+\.\d\d) *$/im.exec(t);
  if (
    !due ||
    /\b(?:subtotal|tax|total|tip|gratuity|fee|charge)\b/i.test(t) ||
    (t.match(/balance due/gi) || []).length !== 1 ||
    amounts(t.slice(due.index + due[0].length)).length
  )
    return null;
  const lines = t
    .slice(0, due.index)
    .trim()
    .replace(/\n(\d+\.\d\d)$/gm, " $1")
    .split("\n");
  const first = lines.findIndex((l) => /^1 +.+ +\d+\.\d\d$/.test(l));
  if (first < 1 || amounts(lines.slice(0, first).join("\n")).length)
    return null;
  const items = [];
  for (const line of lines.slice(first)) {
    const m = /^1 +(.{2,90}) +(\d+\.\d\d)$/.exec(line);
    if (!m || amounts(line).length !== 1) return null;
    items.push({ label: m[1], price: cents(m[2]) });
  }
  return { total: cents(due[1]), items };
}

export function recoverPairedDue(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  if (
    !h ||
    p.total ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 85 ||
    !Array.isArray(v.line_items) ||
    v.line_items.length < 2 ||
    v.line_items.length > 100 ||
    [v.tax, v.tip, v.discount, v.service_charge, v.rounding].some(Number)
  )
    return p;
  if (
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.currencyMentions.length ||
        x.currencySource !== "user_default" ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        [x.tip, x.discount, x.serviceCharge, x.rounding].some(Number) ||
        hasConflictingReceiptTotalReading(
          readReceiptOpticalEvidence(x.receiptText),
        ),
    )
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText)?.trim().replace(/\r/g, ""),
    b = readLocalReceiptOcrText(h.receiptText)?.trim().replace(/\r/g, "");
  if (
    !a ||
    !b ||
    a === b ||
    [a, b].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        hasConflictingCashSettlement(t) ||
        /\b(?:refund|unpaid|deposit|cash|discount|void|partial|change|GBP|USD)\b|[£$]|[-−(] *\d+\.\d\d/i.test(
          t,
        ),
    )
  )
    return p;
  const l = balance(a),
    r = balance(b);
  if (
    !l ||
    !r ||
    !l.total ||
    l.total !== r.total ||
    cents(v.total) !== l.total ||
    (h.total && cents(h.total) !== l.total) ||
    l.items.length !== v.line_items.length ||
    r.items.length !== l.items.length
  )
    return p;
  const day = corroboratedRegisterDay(a, b, v.transaction_date);
  if (!day || [p, h].some((x) => x.billDate && x.billDate !== day)) return p;
  const name = String(v.merchant_raw ?? "").trim();
  if (![a, b].every((t) => similar(t.split("\n").slice(0, 2).join(" "), name)))
    return p;
  // An Irish VAT registration, domestic phone and Irish domain together
  // support a review suggestion even when no currency symbol is printed.
  const vat = /^VAT: *(\d{7})[A-Z]{1,2}$/im.exec(a);
  const phone = /^Tel: *(01 *\d{7})$/im.exec(a);
  if (
    !vat ||
    !phone ||
    !b.includes(phone[1]) ||
    !/[a-z0-9-]+\.ie\//i.test(a + "\n" + b) ||
    [p, h].some((x) => x.tax && String(cents(x.tax)) !== vat[1])
  )
    return p;
  const items: Bill["items"] = [];
  for (const [i, row] of v.line_items.entries()) {
    const x = l.items[i],
      y = r.items[i];
    if (
      !row ||
      typeof row.description !== "string" ||
      row.participant_allocations?.length ||
      (row.quantity != null && row.quantity !== 1) ||
      !x.price ||
      x.price !== y.price ||
      x.price !== cents(row.amount) ||
      !similar(x.label, row.description) ||
      !similar(y.label, row.description)
    )
      return p;
    items.push({ description: row.description, amount: money(x.price) });
  }
  const result: Bill = {
    ...p,
    merchantName: name,
    billDate: day,
    items,
    total: money(l.total),
    subtotal: money(l.total),
    tax: null,
    currency: "EUR",
    currencySource: "receipt_location",
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(35, p.confidence),
  };
  return editableReceiptItems(result).length === items.length ? result : p;
}
