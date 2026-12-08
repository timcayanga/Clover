import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readReceiptOpticalEvidence,
  readLocalReceiptOcrText,
} from "./local-receipt-ocr-envelope";

const key = (s: string) => s.toUpperCase().replace(/\s+/g, " ").trim();
const money = (s: string) => Math.round(Number(s) * 100);

// Tilt can associate the label with a neighbouring barcode in flattened
// text. Check barcode and price order independently. Only restore a dropped
// letter if both reads independently contain the same isolated label.
export function restoreRegisterSpelling(
  p: Bill,
  raw: string,
  other?: string,
): Bill {
  if (
    !other ||
    !p.total ||
    !p.subtotal ||
    p.items.length < 2 ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.currencyWarning ||
    [p.discount, p.tip, p.serviceCharge, p.rounding].some(Number)
  )
    return p;
  const a = readLocalReceiptOcrText(raw),
    b = readLocalReceiptOcrText(other);
  if (!a || !b || a === b) return p;
  for (const t of [a, b]) {
    const counts = [...t.matchAll(/^#? *ITEMS SOLD +(\d+) *\r?$/gim)];
    if (
      counts.length !== 1 ||
      Number(counts[0][1]) !== p.items.length ||
      /\b(?:void|refund|discount|return)\b/i.test(t)
    )
      return p;
  }
  const sum = p.items.reduce((s, i) => s + money(i.amount || ""), 0);
  if (sum !== money(p.subtotal) || sum + money(p.tax || "0") !== money(p.total))
    return p;
  const blocks = readReceiptOpticalEvidence(raw).sort(
    (x, y) => x.box[1] - y.box[1],
  );
  const codes = blocks.filter((o) => /^\d{12} *[A-Z]?$/i.test(o.text.trim()));
  const prices = blocks.filter((o) =>
    /^\d+\.\d\d +[A-Z0-9]$/i.test(o.text.trim()),
  );
  if (
    codes.length !== p.items.length ||
    prices.length !== codes.length ||
    prices.some(
      (o, i) =>
        codes[i].box[2] > o.box[0] ||
        money(o.text.trim().split(/ +/)[0]) !== money(p.items[i].amount || ""),
    )
  )
    return p;
  const labels = readReceiptOpticalEvidence(other).map((o) => key(o.text));
  // Use the left edges because a long name can touch the SKU column.
  const left = Math.min(...codes.map((o) => o.box[0]));
  const pitch = (codes.at(-1)!.box[1] - codes[0].box[1]) / (codes.length - 1);
  if (pitch <= 0) return p;
  const names = blocks.filter(
    (o) =>
      o.box[0] < left - 0.015 &&
      o.box[1] >= codes[0].box[1] - pitch * 1.25 &&
      o.box[1] <= codes.at(-1)!.box[1] + pitch * 0.5,
  );
  if (
    names.length !== codes.length ||
    names.some((o, i) => Math.abs(o.box[1] - codes[i].box[1]) > pitch * 1.25)
  )
    return p;
  let changed = false;
  const items = p.items.map((item, i) => {
    const old = key(item.description),
      label = key(names[i].text);
    if (
      old.length < 6 ||
      label.length !== old.length + 1 ||
      !Array.from(label).some(
        (c, j) =>
          /[A-Z]/.test(c) && label.slice(0, j) + label.slice(j + 1) === old,
      )
    )
      return item;
    if (
      labels.includes(old) ||
      labels.filter((l) => l === label).length !== 1 ||
      names.some((o) => key(o.text) === old) ||
      names.filter((o) => key(o.text) === label).length !== 1
    )
      return item;
    changed = true;
    return { ...item, description: names[i].text.trim() };
  });
  return changed
    ? {
        ...p,
        items,
        requiresReview: true,
        confidence: Math.min(p.confidence, 65),
      }
    : p;
}
