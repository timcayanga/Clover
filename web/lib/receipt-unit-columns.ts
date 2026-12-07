import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  receiptDateDisagreements,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
const key = (s: string) => s.toLowerCase().replace(/\s/g, "");
const cents = (s: string) => Math.round(Number(s) * 100);
const unsafe =
  /\b(?:refund|return|void|unpaid|tip|deposit|credit|change|balance|partial|service|gratuity)\b/i;
function table(p: Bill) {
  if (
    !p.total ||
    !p.billDate ||
    !p.merchantName ||
    p.currencyWarning ||
    p.currencyMentions.some((c) => c !== p.currency) ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length ||
    [p.tax, p.tip, p.rounding, p.serviceCharge, p.discount].some(Number)
  )
    return null;
  if (!/Item *\|? *QTY *\|? *Amount/i.test(p.receiptText.slice(-16000)))
    return null;
  const t = readLocalReceiptOcrText(p.receiptText);
  if (!t || unsafe.test(t) || classifyUnsettledPurchaseDocument(t)) return null;
  const optical = readReceiptOpticalEvidence(p.receiptText);
  if (
    receiptDateDisagreements(optical).length ||
    hasConflictingReceiptTotalReading(optical)
  )
    return null;
  const match =
    /^Item *\|? *QTY *\|? *Amount\n([\s\S]{1,5000}?)\nTotal *: *(\d+\.\d\d)\nSub Total *: *\2\nTaxes *: *0\.00\nDiscount *: *0\.00\s*$/im.exec(
      t,
    );
  if (
    !match ||
    t.slice(match.index + match[0].length).trim() ||
    match[2] !== p.total ||
    !cents(p.total)
  )
    return null;
  const head = t.slice(0, match.index);
  if (
    key(head.split("\n")[0]) !== key(p.merchantName) ||
    !head.includes("Date: " + p.billDate.slice(0, 10)) ||
    /\d+\.\d\d/.test(head)
  )
    return null;
  return match[1].split("\n").map((x) => x.trim());
}
// Preserve repeated purchases. A count belongs to its own row, never to
// the previous item. A zero tax or discount summary is not a purchase.
export function readUnitColumns(p: Bill): Bill | null {
  const rows = table(p);
  if (!rows || rows.length < 2 || rows.length > 80) return null;
  const items: Bill["items"] = [];
  for (const line of rows) {
    const m = /^([a-z][a-z0-9 &'().-]{1,75}) +1 +(\d+\.\d\d)$/i.exec(line);
    if (
      !m ||
      !cents(m[2]) ||
      /\b(total|tax|discount|payment|cash|paid)\b/i.test(m[1])
    )
      return null;
    items.push({ description: m[1], quantity: 1, amount: m[2] });
  }
  if (items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(p.total!))
    return null;
  return {
    ...p,
    items,
    subtotal: p.total,
    tax: null,
    discount: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}
// Secondary OCR may lose leading price digits in a narrow column. Only
// accept matching suffixes in order, with a complete phone table, two
// matching printed totals and at least one exact extended price.
export function pairedUnitColumns(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    p.receiptText === h.receiptText ||
    p.total !== h.total ||
    p.currency !== h.currency ||
    p.billDate !== h.billDate ||
    key(p.merchantName ?? "") !== key(h.merchantName ?? "")
  )
    return null;
  const full = readUnitColumns(h),
    rows = table(p);
  if (!full || !rows) return null;
  let exact = 0;
  const items: Bill["items"] = [];
  for (const i of full.items) {
    const line = rows.shift();
    if (!line) return null;
    const label = key(i.description);

    let pos = 0;
    while (pos < line.length && key(line.slice(0, pos)).length < label.length)
      pos++;
    if (
      key(line.slice(0, pos)) !== label ||
      !/\s|^$/.test(line.slice(pos, pos + 1))
    )
      return null;
    let tail = line.slice(pos).trim().replace(/^1 +/, "");
    // A repeated identical row can lose its price. Preserve both only
    // when the complete table charges them equally and both totals agree.
    const previous = items.at(-1);
    if (
      !tail &&
      previous &&
      key(previous.description) === label &&
      previous.amount === i.amount
    ) {
      items.push({ ...i, description: line.slice(0, pos) });
      continue;
    }
    if (!tail) tail = rows.shift() ?? "";
    // A tilted price can split into cents and whole units in reverse order.
    if (/^\d{2}$/.test(tail) && /^\d+\.$/.test(rows[0] ?? ""))
      tail = rows.shift()! + tail;
    if (tail === i.amount) exact++;
    else if (!/^(?:\d+\.)?\d{2}$/.test(tail) && !/^\d+\.$/.test(tail))
      return null;
    else if (
      /^\d+\.$/.test(tail)
        ? !i.amount!.startsWith(tail)
        : tail !== i.amount!.slice(-2)
    )
      return null;
    items.push({ ...i, description: line.slice(0, pos) });
  }
  if (rows.length || exact < 2) return null;
  return {
    ...p,
    items,
    subtotal: p.total,
    tax: null,
    discount: null,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}
