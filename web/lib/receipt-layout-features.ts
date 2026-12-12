import type { OpticalTextLine as Box } from "../../shared/device-text-evidence";
import { groupReceiptOpticalLines } from "../../shared/receipt-optical-rows";
export const key = (s: string) =>
  s
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\d]/gu, "");
export const meta =
  /\b(?:cashier|terminal|approval|auth|serial|invoice|receipt|thank|welcome|phone|fax|tel|address|street|avenue|road|suite|server|table|order|date|customer|copy|www|com|visa|mastercard|debit|credit|change|payment|paid|cash|gcash|tender|balance|total|subtotal|tax|gst|vat|hst|rounding|discount|tip|gratuity|service charge)\b/i;
export const total =
  /^(?:(?:grand|receipt|final|net|bill) )?t[o0]ta[lI|](?: amount(?: due)?| due| payable| amt payable)?$|^(?:amount|balance) due$/i;
export function features(input: Box[], slope = 0) {
  const boxes = input.filter((b) => b.text.trim() && b.box[3] > b.box[1]);
  if (!boxes.length || boxes.length > 240) return [];
  const heights = boxes.map((b) => b.box[3] - b.box[1]).sort((a, b) => a - b),
    h = heights[Math.floor(heights.length / 2)];
  const rows = groupReceiptOpticalLines(
    boxes.map((b) => {
      const [x, y, r, d] = b.box,
        offset = slope * ((x + r) / 2 - 0.5);
      return { ...b, box: [x, y - offset, r, d - offset] as Box["box"] };
    }),
  );
  return rows.map((row, i) => {
    const text = row
      .map((b) => b.text.trim())
      .join(" ")
      .replace(/\s+/g, " ");
    const m = text.match(
      /^(.*?)\s+(?:[$£€₱]|RM)?\s*(\d{1,7})[.,](\d{2})(?:\s+[A-Z€£$])?$/,
    );
    const label = (m?.[1] ?? text).replace(/[:= ]+$/, ""),
      price = m ? Number(m[2] + m[3]) : 0;
    const a = row[0],
      b = row[row.length - 1],
      height = (a.box[3] - a.box[1]) / h;
    const next = rows[i + 1]?.map((x) => x.text).join(" ") ?? "";
    const f = [
      1,
      +(i === 0),
      +(i < 3),
      +(i < 7),
      i / rows.length,
      Math.min(3, height),
      a.box[0],
      b.box[2],
      Math.abs(a.box[0] + b.box[2] - 1),
      +(row.length > 1),
      +meta.test(label),
      +meta.test(next),
      +/^\d+\s/.test(label),
      +/\d/.test(label),
      +/[a-z]/i.test(label),
      +(label === label.toUpperCase()),
      Math.min(1, label.length / 40),
      +!!price,
      +/[$£€₱]/.test(text),
      +/\d{4}/.test(label),
      +/[#:]/.test(label),
      +/\b(inc|ltd|llc|restaurant|cafe|market|store|bar|hotel)\b/i.test(label),
      +/^\d+ .*\b(st|rd|ave|blvd|street|road|drive)\b/i.test(next),
      +(i > 0 && /\d[.,]\d\d/.test(rows[i - 1].at(-1)!.text)),
      +/\d[.,]\d\d/.test(next),
      Math.min(2, Math.abs(a.box[1] - b.box[1]) / h),
    ];
    return { text, label, price, f };
  });
}
export function score(f: number[], weights: number[]) {
  return 1 / (1 + Math.exp(-f.reduce((v, x, i) => v + x * weights[i], 0)));
}

// Learn relative placement of labels and detached price boxes. No raw
// product text is exported. Normalizing by glyph height handles resolution.
export function pairs(boxes: Box[]) {
  const out: { name: number; price: number; cents: number; f: number[] }[] = [];
  if (boxes.length > 180) return out;
  for (const [j, b] of boxes.entries()) {
    const m = b.text
      .trim()
      .match(/^(?:[$£€₱]|RM)?\s*(\d{1,7})[.,] *(\d\d)(?:\s+[A-Z€£$])?$/);
    if (!m) continue;
    for (const [i, a] of boxes.entries()) {
      if (
        !/\p{L}{2}/u.test(a.text) ||
        /\d[.,]\d\d(?!\d)/.test(a.text) ||
        a.box[2] > b.box[0] + 0.01
      )
        continue;
      const h = (a.box[3] - a.box[1] + b.box[3] - b.box[1]) / 2;
      const dy = (a.box[1] + a.box[3] - b.box[1] - b.box[3]) / (2 * h);
      if (!(h > 0 && Math.abs(dy) <= 4)) continue;
      out.push({
        name: i,
        price: j,
        cents: Number(m[1] + m[2]),
        f: [
          1,
          Math.abs(dy),
          dy,
          +(Math.abs(dy) < 0.4),
          +(Math.abs(dy) < 1),
          a.box[0],
          b.box[2],
          b.box[0] - a.box[2],
          +meta.test(a.text),
          +/^\d+\s/.test(a.text),
          Math.min(2, a.text.length / 20),
          Math.abs(a.box[3] - a.box[1] - h) / h,
        ],
      });
    }
  }
  return out;
}

// Move only the price baseline in a temporary view. Require unambiguous,
// one-to-one links in reading order. Original boxes remain untouched.
export function linkedRows(boxes: Box[], weights: number[]) {
  const groups = new Map<
    number,
    Array<ReturnType<typeof pairs>[number] & { rank: number }>
  >();
  for (const pair of pairs(boxes)) {
    const list = groups.get(pair.price) ?? [];
    list.push({ ...pair, rank: score(pair.f, weights) });
    groups.set(pair.price, list);
  }
  const links: Array<ReturnType<typeof pairs>[number]> = [];
  for (const list of groups.values()) {
    list.sort((a, b) => b.rank - a.rank);
    const best = list[0];
    if (best.rank < 0.18 || best.rank - (list[1]?.rank ?? 0) < 0.09) continue;
    links.push(best);
  }
  const mid = (b: Box) => (b.box[1] + b.box[3]) / 2;
  links.sort((a, b) => mid(boxes[a.price]) - mid(boxes[b.price]));
  if (
    !links.length ||
    links.some(
      (l, i) => i > 0 && mid(boxes[l.name]) <= mid(boxes[links[i - 1].name]),
    )
  )
    return [];
  const adjusted = boxes.slice();
  for (const l of links) {
    const b = boxes[l.price],
      a = boxes[l.name],
      dy = mid(a) - mid(b);
    adjusted[l.price] = {
      ...b,
      box: [b.box[0], b.box[1] + dy, b.box[2], b.box[3] + dy],
    };
  }
  return features(adjusted);
}
