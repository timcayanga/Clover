import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readReceiptOpticalEvidence,
  readLocalReceiptOcrText,
} from "./local-receipt-ocr-envelope";
import { receiptMetadataLine } from "../../shared/split-bill-experience";
type Box = ReturnType<typeof readReceiptOpticalEvidence>[number];
const y = (b: Box) => (b.box[1] + b.box[3]) / 2;
const cents = (s: string) => Math.round(Number(s) * 100);
const price = (s: string) => /^\$?(-?\d{1,6}\.\d\d)$/.exec(s)?.[1];
const one = (rows: Box[], pattern: RegExp) => {
  const found = rows.filter((r) => pattern.test(r.text));
  return found.length === 1 ? found[0] : undefined;
};

// A second sheet (often a tipping guide) can contribute a whole column
// of plausible prices. Anchor to the receipt's Price heading and follow
// its slope. Only recover an editable check when both optical readings
// support the purchases and the signed total reconciles independently.
export function recoverMarginTip(p: Bill, phone?: Bill | null): Bill {
  if (
    !phone ||
    !p.merchantName ||
    p.total ||
    p.currency !== "USD" ||
    phone.currency !== "USD" ||
    p.currencyWarning ||
    phone.currencyWarning ||
    [p, phone].some((q) => q.currencyMentions?.some((c) => c !== "USD")) ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.serviceCharge ||
    p.rounding
  )
    return p;
  const raw = readLocalReceiptOcrText(p.receiptText) ?? "";
  const other = readLocalReceiptOcrText(phone.receiptText) ?? "";
  if (
    !other.includes(p.merchantName) ||
    /\b(?:void|refund|reversal|suggested gratuity|cash back)\b/i.test(
      raw + "\n" + other,
    )
  )
    return p;
  const rows = readReceiptOpticalEvidence(p.receiptText).sort(
    (a, b) => y(a) - y(b),
  );
  const peers = readReceiptOpticalEvidence(phone.receiptText);
  const head = one(rows, /^Price$/i),
    sub = one(rows, /^Subtotal$/i),
    tip = one(rows, /^Gratuity$/i);
  if (
    !head ||
    !sub ||
    !tip ||
    head.box[2] < 0.55 ||
    head.box[2] > 0.88 ||
    y(head) >= y(sub) ||
    y(sub) >= y(tip)
  )
    return p;
  const right = head.box[2];
  if (rows.filter((r) => r.box[0] > right + 0.05 && price(r.text)).length < 3)
    return p;
  const amounts = rows.filter(
    (r) => y(r) > y(head) && Math.abs(r.box[2] - right) < 0.05 && price(r.text),
  );
  const basket = amounts.filter((r) => y(r) < y(sub));
  const recap = amounts.slice(basket.length);
  if (basket.length < 2 || recap.length !== 6) return p;
  const [subtotal, discount, tax, paid, gratuity, total] = recap.map(
    (r) => price(r.text)!,
  );
  const same = (a: Box, b: Box) =>
    Math.abs(y(a) - y(b)) < 0.022 &&
    Math.abs(a.box[2] - b.box[2]) < 0.035 &&
    price(a.text) === price(b.text);
  if (
    ![...basket, ...recap.slice(0, 4)].every((a) =>
      peers.some((b) => same(a, b)),
    )
  )
    return p;
  const rate = one(rows, /\b(?:tax|GET)\b/i)?.text.match(/(\d{1,2}\.\d{1,4})%/);
  const rebate = one(rows, /\bdiscount\b/i);
  const totals = rows.filter((r) => /^total$/i.test(r.text));
  if (
    !rate ||
    !rebate ||
    totals.length !== 2 ||
    [
      sub,
      rebate,
      one(rows, /\b(?:tax|GET)\b/i)!,
      totals[0],
      tip,
      totals[1],
    ].some((r, i) => Math.abs(y(r) - y(recap[i])) > 0.03)
  )
    return p;
  if (
    !peers.some(
      (r) =>
        /\bGratuity\b/i.test(r.text) &&
        r.text.replace(",", ".").split(/\s+/).at(-1) === gratuity &&
        Math.abs(y(r) - y(tip)) < 0.025,
    )
  )
    return p;
  const net = cents(subtotal) + cents(discount);
  if (
    basket.some((r) => cents(price(r.text)!) <= 0) ||
    net <= 0 ||
    cents(discount) >= 0 ||
    cents(gratuity) <= 0 ||
    cents(gratuity) > net * 0.5 ||
    Math.round((net * Number(rate[1])) / 100) !== cents(tax) ||
    net + cents(tax) !== cents(paid) ||
    cents(paid) + cents(gratuity) !== cents(total) ||
    basket.reduce((s, r) => s + cents(price(r.text)!), 0) !== cents(subtotal)
  )
    return p;
  if (
    [p, phone].some(
      (q) =>
        (q.total && cents(q.total) !== cents(total)) ||
        (q.tip && cents(q.tip) !== cents(gratuity)) ||
        (q.tax && cents(q.tax) !== cents(tax)) ||
        (q.discount &&
          Math.abs(cents(q.discount)) !== Math.abs(cents(discount))),
    )
  )
    return p;
  const labels = rows.filter(
    (r) =>
      y(r) > y(head) + 0.012 &&
      y(r) < y(sub) - 0.008 &&
      r.box[0] >= sub.box[0] - 0.04 &&
      r.box[2] < right - 0.08 &&
      /[a-z]/i.test(r.text),
  );
  const shift = y(recap[0]) - y(sub);
  const items: Bill["items"] = [];
  let pos = 0;
  for (const label of labels) {
    if (
      !peers.some(
        (b) =>
          b.text.toLowerCase() === label.text.toLowerCase() &&
          Math.abs(y(b) - y(label)) < 0.02,
      ) ||
      receiptMetadataLine(label.text)
    )
      return p;
    const next = basket[pos];
    if (next && Math.abs(y(next) - y(label) - shift) < 0.012) {
      items.push({ description: label.text, amount: price(next.text)! });
      pos++;
    } else if (items.length) {
      items[items.length - 1].description += " · " + label.text;
    } else return p;
  }
  if (pos !== basket.length) return p;
  return {
    ...p,
    items,
    reviewOnlyItems: [],
    subtotal,
    discount: discount.slice(1),
    discountParts: [discount.slice(1)],
    tax,
    tip: gratuity,
    total,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(p.confidence, 50),
  };
}
