import type { OpticalTextLine } from "../../shared/device-text-evidence";

// Recover a legible PHP payable for editing only. Keep this out of the
// settlement proof used for automatic acceptance. Never infer missing digits.
export function pesoPayableForReview(text: string): string | null {
  if (
    /[$€£¥]|\b(?:USD|EUR|SGD|MYR|IDR|refund|void|cancelled|quotation|unpaid|deposit|outstanding|partial payment|credit note|proforma)\b/i.test(
      text,
    )
  )
    return null;
  if (!/₱|\bPHP|\bVAT(?:able)?\b|\bTIN\b/i.test(text)) return null;
  const due = new Set<string>(),
    paid = new Set<string>();
  let damagedSeparator = false;
  const lines = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const row = lines[i].replace(/^[(* ]+/, "");
    if (
      /^total\s+(?:(?:n[o0][.,]?\s+of\s+)?(?:items?|qty|quantity)|tax|vat|discount|savings|points)\b/i.test(
        row,
      )
    )
      continue;
    const match =
      /^(grand total|bill total|am[o0]unt due|anount due|tatal due|total(?: am(?:ount|olnt)| anount| due| paid| pail)?|payment received|amount paid|gcash(?:[_ ]ht)?|visa|mastercard)\b/i.exec(
        row,
      );
    if (!match) continue;
    const tender = /paid|pail|payment|gcash|visa|mastercard/i.test(match[1]);
    let rest = row.slice(match[0].length).replace(/^[\s:=]+/, "");
    // An isolated number below a label can belong to the next column.
    if (!rest && !tender) return null;
    if (!rest) rest = lines[i + 1] ?? "";
    const amount =
      /^(?:PHP|₱|P)?\s*(\d{1,3}(?:,\d{3})+|\d+)([.,])\s*(\d{2})$/i.exec(rest);
    if (!amount) {
      if (tender && !/\d/.test(rest)) continue;
      return null;
    }
    if (amount[2] !== ".") {
      if (tender) return null;
      damagedSeparator = true;
    }
    const value = amount[1].replace(/,/g, "") + "." + amount[3];
    if (Number(value) <= 0) return null;
    (tender ? paid : due).add(value);
  }
  const [value] = due;
  if (
    due.size !== 1 ||
    paid.size > 1 ||
    ((damagedSeparator || paid.size > 0) && !paid.has(value))
  )
    return null;
  return value;
}

// A slanted receipt can put each amount above its description in reading order.
// Measure the column offset at the header. Require an unambiguous nearest row,
// a separate printed subtotal, and exact agreement in integer minor units.
export function recoverQuantityTable(lines: OpticalTextLine[], total: string) {
  const center = (l: OpticalTextLine) => (l.box[1] + l.box[3]) / 2;
  const height = (l: OpticalTextLine) => l.box[3] - l.box[1];
  const headers = lines.filter((l) =>
    /^qty\.?\s+description$/i.test(l.text.trim()),
  );
  if (headers.length !== 1) return null;
  const h = headers[0];
  const titles = lines.filter(
    (l) =>
      /^amount$/i.test(l.text.trim()) &&
      l.box[0] > h.box[2] &&
      Math.abs(center(l) - center(h)) < height(h),
  );
  const ends = lines.filter(
    (l) => /^sub[ -]?total:?$/i.test(l.text.trim()) && center(l) > center(h),
  );
  if (titles.length !== 1 || ends.length !== 1) return null;
  const title = titles[0],
    end = ends[0],
    shift = center(title) - center(h);
  const money = (l: OpticalTextLine) =>
    /^(?:\d{1,3}(?:,\d{3})+|\d+)\.\d\d$/.test(l.text.trim())
      ? Number(l.text.replace(/[,\.]/g, ""))
      : null;
  const column = lines.filter(
    (l) =>
      Math.abs(l.box[2] - title.box[2]) < 3 * height(h) && money(l) !== null,
  );
  const subtotal = column.filter(
    (l) => Math.abs(center(l) - shift - center(end)) < height(end) * 0.55,
  );
  const due = Math.round(Number(total) * 100);
  if (subtotal.length !== 1 || money(subtotal[0]) !== due || !(due > 0))
    return null;
  const labels = lines.filter(
    (l) =>
      l.box[2] < title.box[0] &&
      center(l) > center(h) &&
      center(l) < center(end),
  );
  const used = new Set<OpticalTextLine>(),
    items = [];
  let sum = 0;
  for (const price of column
    .filter((l) => center(l) > center(title) && center(l) < center(subtotal[0]))
    .sort((a, b) => center(a) - center(b))) {
    const y = center(price) - shift;
    const candidates = labels.filter(
      (l) => Math.abs(center(l) - y) < height(l) * 0.55,
    );
    if (candidates.length !== 1 || used.has(candidates[0])) return null;
    const label = candidates[0],
      m = /^([1-9]\d{0,2})(?:\.00)?\s+(.+)$/.exec(label.text.trim());
    if (
      !m ||
      !/[a-z]/i.test(m[2]) ||
      /^(?:tax|vat|cash|card|change|total|payment|discount|service charge)\b/i.test(
        m[2],
      )
    )
      return null;
    used.add(label);
    const cents = money(price)!;
    if (cents <= 0) return null;
    sum += cents;
    items.push({
      description: m[2],
      quantity: Number(m[1]),
      amount: (cents / 100).toFixed(2),
    });
  }
  return sum === due && items.length ? items : null;
}

// Large currency units are normal in many markets. Preserve a large amount
// when it is actually printed, including grouped integers and decimal commas.
export function containsPrintedAmount(text: string, total: string) {
  const expected = Math.round(Number(total) * 100);
  if (!Number.isSafeInteger(expected) || expected <= 0) return false;
  for (const m of text.matchAll(
    /(?:^|[^\d.,])((?:\d{1,3}(?:[ ,.'’]\d{3})+|\d+)(?:[.,]\d{2})?)(?!\d|[.,]\d)/gm,
  )) {
    const token = m[1],
      fraction = /[.,]\d{2}$/.test(token);
    if (Number(token.replace(/\D/g, "")) * (fraction ? 1 : 100) === expected)
      return true;
  }
  return false;
}
