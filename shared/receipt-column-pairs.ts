import type { OpticalTextLine } from "./device-text-evidence";

type Cell = {
  text: string;
  x: number;
  y: number;
  left: number;
  right: number;
  height: number;
};
function project(line: OpticalTextLine, turn: number): Cell {
  const [x, y, r, b] = line.box;
  const [left, top, right, bottom] =
    turn === 1
      ? [y, 1 - r, b, 1 - x]
      : turn === 2
        ? [1 - r, 1 - b, 1 - x, 1 - y]
        : turn === 3
          ? [1 - b, x, 1 - y, r]
          : line.box;
  return {
    text: line.text.trim(),
    x: (left + right) / 2,
    y: (top + bottom) / 2,
    left,
    right,
    height: bottom - top,
  };
}
const printedPrice =
  /^(?:(?:LE|L\.E\.?|EGP|PHP|USD|RM|[$₱€£])\s*)?(\d{1,7}(?:[.,]\d{1,2})?)(?:\s*(?:L\.?E\.?|EGP|PHP|USD))?$/i;

// Use the printed table headers to establish reading direction, independent
// of EXIF. Require every extension to have its own unambiguous name and the
// complete set to reconcile with a separately witnessed payable amount.
export function printedColumnPairs(lines: OpticalTextLine[], payable: string) {
  if (lines.length < 6 || lines.length > 320 || !(Number(payable) > 0))
    return null;
  const headers = lines.filter((l) =>
    /^(?:description|item name|product)$/i.test(l.text.trim()),
  );
  if (headers.length !== 1) return null;
  const candidates: { description: string; amount: string }[][] = [];
  for (const turn of [0, 1, 2, 3]) {
    const head = project(headers[0], turn),
      cells = lines.map((l) => project(l, turn));
    if (head.right - head.left < 1.4 * head.height) continue;
    const ends = cells.filter(
      (c) =>
        /^(?:amount|total)$/i.test(c.text) &&
        c.x - head.x > 0.28 &&
        Math.abs(c.y - head.y) < Math.max(c.height, head.height) * 1.3,
    );
    if (ends.length !== 1) continue;
    const end = ends[0],
      slope = (end.y - head.y) / (end.x - head.x);
    const y = (c: Cell) => c.y - head.y - slope * (c.x - head.x);
    const body = cells.filter((c) => y(c) > head.height * 0.65);
    const foot = body.filter((c) =>
      /^(?:subtotal|sub total|total(?: amount)?|net amount|sales\s*tax(?:\s*\d+%)?|vat(?:\s*\d+%)?)\s*[:.]?$/i.test(
        c.text,
      ),
    );
    if (!foot.length) continue;
    const bottom = Math.min(...foot.map(y));
    const rows = body.filter((c) => y(c) < bottom - c.height * 0.55);
    if (
      rows.some(
        (c) =>
          /^(?:discount|return|void|refund|subtotal)\b/i.test(c.text) ||
          /^[(−-]\s*(?:[A-Z]{2,3}|[$€£₱])?\s*\d/.test(c.text),
      )
    )
      continue;
    const priceCells = rows.filter(
      (c) =>
        Math.abs(c.right - end.right) < 0.13 &&
        c.left > head.right &&
        printedPrice.test(c.text) &&
        !/^0+$/.test(c.text),
    );
    const names = rows.filter(
      (c) =>
        c.left < head.right + 0.02 &&
        c.x < end.x - 0.16 &&
        /\p{L}/u.test(c.text) &&
        !/^(?:LE|EGP|USD|PHP|Qty|Price|Item No\.?\s*:|Serial)\b/i.test(c.text),
    );
    if (
      !names.length ||
      names.length !== priceCells.length ||
      names.length > 80
    )
      continue;
    names.sort((a, b) => y(a) - y(b));
    priceCells.sort((a, b) => y(a) - y(b));
    const weightColumn = cells.some(
      (c) => Math.abs(y(c)) < head.height && /^qty.{0,2}wei/i.test(c.text),
    );
    const items = names.map((name, i) => {
      const price = priceCells[i],
        dy = Math.abs(y(name) - y(price));
      if (
        name.right > price.left ||
        dy > Math.max(name.height, price.height) * 0.9 ||
        names.some((other, j) => i !== j && Math.abs(y(other) - y(price)) <= dy)
      )
        return null;
      const amount = Number(
        printedPrice.exec(price.text)![1].replace(",", "."),
      );
      const units = rows.filter(
        (c) =>
          c.left >= name.right - 0.01 &&
          c.right <= price.left + 0.01 &&
          Math.abs(y(c) - y(name)) <= Math.max(name.height, c.height) * 0.65 &&
          /[@×]/.test(c.text),
      );
      if (units.length > 1) return null;
      const unit = units.length
        ? /^(\d+(?:[.,]\d{1,3})?)\s*[@×]\s*(?:[A-Z]{2,3}|[$€£₱])?\s*(\d+(?:[.,]\d{1,2})?)(?:\s*(?:L\.?E\.?|[A-Z]{2,3}))?$/i.exec(
            units[0].text,
          )
        : null;
      if (units.length && !unit) return null;
      if (unit) {
        const qty = Number(unit[1].replace(",", "."));
        const unitPrice = Number(unit[2].replace(",", "."));
        const cents = Math.round(amount * 100);
        // A missing decimal on a weighed quantity is recoverable only when
        // another printed quantity shows the three-place scale in this same
        // column and the extension independently confirms that scale.
        const scaled =
          weightColumn &&
          /^\d{4,6}$/.test(unit[1]) &&
          rows.some(
            (c) =>
              c !== units[0] &&
              Math.abs(c.left - units[0].left) < 0.03 &&
              /^\d+[.,]\d{3}\s*[@×]/.test(c.text),
          ) &&
          Math.round((qty / 1000) * unitPrice * 100) === cents;
        if (Math.round(qty * unitPrice * 100) !== cents && !scaled) return null;
      }
      return amount > 0
        ? { description: name.text, amount: amount.toFixed(2) }
        : null;
    });
    if (items.some((i) => i === null)) continue;
    const matched = items.filter((i) => i !== null);
    if (
      matched.reduce(
        (sum, i) => sum + Math.round(Number(i.amount) * 100),
        0,
      ) === Math.round(Number(payable) * 100)
    )
      candidates.push(matched);
  }
  return candidates.length === 1 ? candidates[0] : null;
}
