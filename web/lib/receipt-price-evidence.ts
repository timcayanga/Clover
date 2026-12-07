import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";

const key = (s: string) =>
  s
    .toLowerCase()
    .replace(/0/g, "o")
    .replace(/[^a-z0-9]/g, "");
const cents = (s: string) => Math.round(Number(s) * 100);
const money = (x: unknown): x is string =>
  typeof x === "string" && /^\d{1,5}\.\d\d$/.test(x) && cents(x) > 0;
function evidence(source: string) {
  if (!source.includes('"priceEvidence":')) return null;
  const end = source.indexOf("\n[[OCR_TEXT]]\n");
  if (end < 0 || !source.slice(0, end).includes('"priceEvidence":'))
    return null;
  try {
    const e = JSON.parse(
      source.slice(source.indexOf("\n") + 1, end),
    ).priceEvidence;
    if (
      !e ||
      !money(e.original) ||
      !money(e.amount) ||
      !money(e.subtotal) ||
      !Number.isFinite(e.confidence) ||
      e.confidence < 0.65 ||
      e.confidence > 1 ||
      !Array.isArray(e.column) ||
      e.column.length < 3 ||
      e.column.length > 40 ||
      !e.column.every(money) ||
      e.column.filter((x: string) => x === e.original).length !== 1 ||
      e.original.length !== e.amount.length ||
      [...e.original].filter((c, i) => c !== e.amount[i]).length !== 1 ||
      Math.abs(cents(e.original) - cents(e.amount)) > 100
    )
      return null;
    const optical = readReceiptOpticalEvidence(source);
    if (
      !optical.some(
        (l) =>
          l.text === e.original &&
          JSON.stringify(l.box) === JSON.stringify(e.box),
      )
    )
      return null;
    return e as {
      original: string;
      amount: string;
      subtotal: string;
      column: string[];
    };
  } catch {
    return null;
  }
}

// Restrict correction to a complete, ordered menu. A reviewable suggestion
// never changes a confirmed bill or permits automatic group allocation.
function checkedColumn(p: Bill, h: Bill) {
  if (
    !h ||
    !p.billDate ||
    !p.merchantName ||
    !key(p.merchantName) ||
    !h.merchantName ||
    key(p.merchantName) !== key(h.merchantName) ||
    (h.billDate && h.billDate.slice(0, 10) !== p.billDate.slice(0, 10)) ||
    p.currency !== h.currency ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        [x.tip, x.discount, x.serviceCharge, x.rounding].some(Number),
    )
  )
    return null;
  const e = evidence(p.receiptText);
  if (!e) return null;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    a === b ||
    [a, b].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        /\b(?:refund|void|coupon|discount|deposit|tip|gratuity|service charge)\b/i.test(
          t,
        ),
    )
  )
    return null;
  const parts = a.split(/^subtotal\s+/im);
  if (parts.length !== 2) return null;
  const footer = parts[1],
    values = footer.match(/\b\d+\.\d\d\b/g);
  if (
    !values ||
    values.length < 3 ||
    !/^Tax\b/im.test(footer) ||
    !/(?:total|tota1)\b/i.test(footer)
  )
    return null;
  const [subtotal, tax, total] = values;
  if (
    subtotal !== e.subtotal ||
    values.slice(3).some((x) => x !== total) ||
    cents(subtotal) + cents(tax) !== cents(total) ||
    [p, h].some((x) => x.total && cents(x.total) !== cents(total)) ||
    !b.includes(subtotal) ||
    !b.includes(tax) ||
    (!b.includes(total) && values.filter((x) => x === total).length !== 2)
  )
    return null;
  return { e, subtotal, tax, total, b, body: parts[0] };
}

export function pairedMenuPrice(p: Bill, h?: Bill | null): Bill | null {
  if (!h) return null;
  const checked = checkedColumn(p, h);
  if (!checked) return null;
  const { e, subtotal, tax, total, b, body } = checked;
  const lines = body.trim().split("\n");
  const items: Bill["items"] = [];
  const witness = key(b);
  for (const original of [...e.column].reverse()) {
    const line = lines.pop();
    if (!line?.endsWith(" " + original)) return null;
    const description = line
      .slice(0, -original.length)
      .trim()
      .replace(/^1 +/, "");
    if (
      !/[a-z]/i.test(description) ||
      !witness.includes(key(description)) ||
      /\d[.,]\d\d|\b(?:tax|cash|paid|total)\b/i.test(description)
    )
      return null;
    items.unshift({
      description,
      amount: original === e.original ? e.amount : original,
    });
  }
  if (
    items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(subtotal) ||
    lines.some((l) => / \d+\.\d\d$/.test(l))
  )
    return null;
  return {
    ...p,
    items,
    subtotal,
    tax,
    total,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(30, p.confidence),
  };
}

// If the page has unpriced options between rows, keep them with the
// parent. Require the visual read to validate the entire original column.
export function backedMenuPrice(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  if (
    !h ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 80 ||
    !Array.isArray(v.line_items) ||
    v.currency !== p.currency ||
    [v.tip, v.service_charge, v.discount, v.rounding].some(Number)
  )
    return p;
  const checked = checkedColumn(p, h);
  if (!checked) return p;
  const { e, subtotal, tax, total, b, body } = checked;
  if (
    Number(subtotal) !== v.subtotal ||
    Number(tax) !== v.tax ||
    Number(total) !== v.total
  )
    return p;
  const items: Bill["items"] = [];
  const server = key(body),
    phone = key(b);
  for (const row of v.line_items) {
    if (
      !row ||
      typeof row.description !== "string" ||
      key(row.description).length < 3 ||
      !server.includes(key(row.description)) ||
      !phone.includes(key(row.description)) ||
      row.participant_allocations?.length
    )
      return p;
    if (row.amount == null) {
      if (!items.length || row.unit_price != null) return p;
      items[items.length - 1].description += " · " + row.description;
      continue;
    }
    const original = e.column[items.length];
    if (!original || Number(original) !== row.amount) return p;
    const quantity = Number(row.quantity ?? 1);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 99)
      return p;
    items.push({
      description: (quantity > 1 ? quantity + " × " : "") + row.description,
      quantity,
      amount: original === e.original ? e.amount : original,
    });
  }
  if (
    items.length !== e.column.length ||
    items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(subtotal)
  )
    return p;
  return {
    ...p,
    items,
    subtotal,
    tax,
    total,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(30, p.confidence),
  };
}
