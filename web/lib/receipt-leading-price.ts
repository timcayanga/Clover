import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readReceiptOpticalEvidence,
  hasConflictingReceiptTotalReading,
  receiptDateDisagreements,
  readLocalReceiptOcrText,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";

const cents = (s: string) => Math.round(Number(s) * 100);

// Some bilingual checks put the price beside the original script, then
// print the English name below. Never attach that price to the preceding dish.
function read(p: Bill, requireQuantity: boolean) {
  const optics = readReceiptOpticalEvidence(p.receiptText);
  if (
    hasConflictingReceiptTotalReading(optics) ||
    receiptDateDisagreements(optics).length
  )
    return null;
  const text = readLocalReceiptOcrText(p.receiptText)
    ?.trim()
    .replace(/\r/g, "");
  if (
    !text ||
    p.currencyWarning ||
    p.currencyMentions.some((c) => c !== p.currency) ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length ||
    [p.tip, p.serviceCharge, p.discount, p.rounding].some(Number) ||
    classifyUnsettledPurchaseDocument(text) ||
    /\b(?:refund|void|discount|deposit|balance|change|paid|gratuity|tender|unpaid|service charge)\b/i.test(
      text,
    )
  )
    return null;
  const parts = text.split(/^[. -]*TIP GUIDE[. -]*$/im);
  if (
    parts.length !== 2 ||
    !parts[1]
      .trim()
      .split("\n")
      .every((line) =>
        /^(?:\d+(?:\.\d+)?%\s*=\s*\$\d+\.\d\d|thank you[^\d$]*)$/i.test(
          line.trim(),
        ),
      )
  )
    return null;
  const summary =
    /\nAmount: *\$(\d{1,6}\.\d\d)\nTax Rate: *\((\d{1,2}(?:\.\d{1,3})?)%\): *\$(\d{1,6}\.\d\d)\nSub-?Total: *\$(\d{1,6}\.\d\d)$/i.exec(
      parts[0].trim(),
    );
  if (!summary) return null;
  const [, subtotal, rate, tax, total] = summary;
  if (
    !cents(tax) ||
    Math.round((cents(subtotal) * Number(rate)) / 100) !== cents(tax) ||
    cents(subtotal) + cents(tax) !== cents(total) ||
    (p.total && cents(p.total) !== cents(total)) ||
    (p.tax && cents(p.tax) !== cents(tax))
  )
    return null;
  const lines = parts[0]
    .slice(0, summary.index)
    .split("\n")
    .map((s) => s.trim());
  const start = lines.findIndex((s) => s.includes("$"));
  if (
    start < 1 ||
    /\b(?:total|tip|amount)\b|\d+\.\d\d\b/i.test(
      lines.slice(0, start).join("\n"),
    )
  )
    return null;
  const items: { description: string; amount: string }[] = [];
  for (const line of lines.slice(start)) {
    const price = /^(\[1\] *)?\$(\d{1,6}\.\d\d)$/.exec(line);
    if (price) {
      if ((requireQuantity && !price[1]) || !cents(price[2])) return null;
      items.push({ description: "", amount: price[2] });
      continue;
    }
    const item = items.at(-1);
    if (!item) return null;
    // Keep preparation notes in the original transcript. A second possible
    // product name or a priced modifier makes this layout unsafe to infer.
    if (
      /^\([a-z, ]+\)$/i.test(line) ||
      (!requireQuantity && /^\[1\][^\d$ ]{0,3}$/.test(line))
    )
      continue;
    if (item.description || !/^\p{L}[\p{L} '/&.-]{1,79}$/u.test(line))
      return null;
    item.description = line;
  }
  if (
    items.length < 2 ||
    items.some((i) => !i.description) ||
    items.reduce((s, i) => s + cents(i.amount), 0) !== cents(subtotal)
  )
    return null;
  return { subtotal, tax, total, items };
}

export function pairedLeadingPrices(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !/TIP GUIDE/i.test(p.receiptText) ||
    readLocalReceiptOcrText(p.receiptText) ===
      readLocalReceiptOcrText(h.receiptText) ||
    p.currency !== h.currency ||
    !["USD", "CAD", "AUD", "SGD", "NZD", "HKD"].includes(p.currency) ||
    !p.merchantName ||
    !p.billDate ||
    p.billDate !== h.billDate
  )
    return null;
  const a = read(p, true);
  if (!a || JSON.stringify(a) !== JSON.stringify(read(h, false))) return null;
  return {
    ...p,
    subtotal: a.subtotal,
    total: a.total,
    tax: null,
    items: [...a.items, { description: "Tax", amount: a.tax }],
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(35, p.confidence),
  };
}
