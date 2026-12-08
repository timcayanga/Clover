import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readReceiptOpticalEvidence,
  readLocalReceiptOcrText,
} from "./local-receipt-ocr-envelope";
import { receiptMetadataLine } from "../../shared/split-bill-experience";
const cents = (s: string) => Math.round(Number(s) * 100);
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const median = (xs: number[]) =>
  xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];

// On tilted register photos the price can sit a full line below the
// product. Validate three parallel columns before pairing by ordinal.
// Keep duplicate purchases, including repeated scans of the same SKU.
export function slantedRegister(p: Bill, phone?: Bill | null): Bill | null {
  if (
    !phone ||
    !p.total ||
    !p.subtotal ||
    !p.tax ||
    !p.billDate ||
    [p, phone].some(
      (q) =>
        q.currency !== "USD" ||
        q.currencyWarning ||
        q.currencyMentions?.some((c) => c !== "USD") ||
        q.disputedSaleDate ||
        q.billDate !== p.billDate ||
        q.total !== p.total ||
        q.tax !== p.tax ||
        q.subtotal !== p.subtotal ||
        q.participants.length ||
        q.splitAllocations.length ||
        [q.discount, q.serviceCharge, q.tip, q.rounding].some(Number),
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(phone.receiptText);
  if (
    !a ||
    !b ||
    /\b(?:refund|void|reversal|coupon|discount|cash back)\b/i.test(a + "\n" + b)
  )
    return null;
  const domain = /\bsurvey\.([a-z0-9-]+)\.com\b/i.exec(a)?.[1];
  const merchantName = a
    .trim()
    .split("\n")
    .slice(0, 6)
    .find((s) => key(s) === domain?.toLowerCase());
  if (
    !merchantName ||
    merchantName.length < 4 ||
    !key(b.slice(0, 160)).includes(key(merchantName))
  )
    return null;
  const count = Number(/^# ITEMS SOLD (\d+)$/im.exec(a)?.[1]);
  if (
    !(count >= 4 && count <= 150) ||
    Number(/^# ITEMS SOLD (\d+)$/im.exec(b)?.[1]) !== count ||
    cents(p.subtotal) + cents(p.tax) !== cents(p.total)
  )
    return null;
  const recap =
    /^SUBTOTAL (\d+\.\d\d)\nTAX 1 (\d+\.\d+) % (\d+\.\d\d)\nTOTAL (\d+\.\d\d)\n(?:DEBIT|CREDIT) TEND (\d+\.\d\d)\nCHANGE DUE 0\.00$/im.exec(
      a,
    );
  if (
    !recap ||
    recap[1] !== p.subtotal ||
    recap[3] !== p.tax ||
    recap[4] !== p.total ||
    recap[5] !== p.total
  )
    return null;
  const rows = readReceiptOpticalEvidence(p.receiptText).sort(
    (a, b) => a.box[1] - b.box[1],
  );
  const code = /^(\d{11,14})\s*[A-Z]?$/i,
    price = /^(\d+\.\d\d) ([NX0])$/i;
  const codes = rows.filter((r) => code.test(r.text)),
    prices = rows.filter((r) => price.test(r.text));
  if (codes.length !== count || prices.length !== count) return null;
  const pitch = (codes[count - 1].box[1] - codes[0].box[1]) / (count - 1);
  const left = Math.min(...codes.map((c) => c.box[0]));
  if (pitch <= 0 || prices.some((r, i) => r.box[0] <= codes[i].box[2]))
    return null;
  const labels = rows.filter(
    (r) =>
      r.box[2] <= left + 0.012 &&
      r.box[1] > codes[0].box[1] - pitch * 1.5 &&
      r.box[1] < codes[count - 1].box[1] + pitch * 0.35 &&
      /[a-z]/i.test(r.text),
  );
  if (labels.length !== count) return null;
  // Reject displaced blocks even if each column happens to be regular.
  if (
    codes.some(
      (c, i) =>
        Math.abs(c.box[1] - labels[i].box[1]) > pitch * 1.5 ||
        Math.abs(c.box[1] - prices[i].box[1]) > pitch * 1.5,
    )
  )
    return null;
  for (const col of [labels, codes, prices]) {
    const step = (col[count - 1].box[1] - col[0].box[1]) / (count - 1);
    if (Math.abs(step - pitch) > pitch * 0.12) return null;
    const start = median(col.map((r, i) => r.box[1] - i * step));
    if (col.some((r, i) => Math.abs(r.box[1] - start - i * step) > step * 0.4))
      return null;
  }
  let sum = 0,
    taxable = 0;
  const items: Bill["items"] = [];
  const peers = new Set(
    readReceiptOpticalEvidence(phone.receiptText).map((r) => key(r.text)),
  );
  if (labels.filter((r) => peers.has(key(r.text))).length < count / 3)
    return null;
  for (let i = 0; i < count; i++) {
    const [, amount, flag] = price.exec(prices[i].text)!;
    if (!cents(amount) || receiptMetadataLine(labels[i].text)) return null;
    sum += cents(amount);
    if (flag.toUpperCase() === "X") taxable += cents(amount);
    const matches = labels.filter(
      (_, j) =>
        code.exec(codes[i].text)![1] === code.exec(codes[j].text)![1] &&
        prices[i].text === prices[j].text &&
        peers.has(key(labels[j].text)),
    );
    const description = matches.length === 1 ? matches[0].text : labels[i].text;
    items.push({ description, amount });
  }
  if (
    sum !== cents(p.subtotal) ||
    Math.round((taxable * Number(recap[2])) / 100) !== cents(p.tax)
  )
    return null;
  return {
    ...p,
    merchantName,
    items,
    reviewOnlyItems: [],
    requiresReview: true,
    confidence: Math.min(65, p.confidence),
  };
}
