import type { OpticalTextLine } from "../../shared/device-text-evidence";
import type { ReceiptPreviewResult } from "./split-bill";
import { printedUnitExtensions } from "./receipt-unit-extensions";

// Text blocks printed on one sloping baseline can land on different image
// rows. Each heading anchors the vertical origin of its own column.
export function weightTableFromBlocks(
  p: ReceiptPreviewResult,
  boxes: OpticalTextLine[],
  rows: string[],
) {
  const headings = [
    /^descr[il]pt[il]on$/i,
    /^qty[\\/|il]?we[il]ght$/i,
    /^amount$/i,
  ];
  const anchors = headings.map((pattern) =>
    boxes.filter((b) => pattern.test(b.text.trim())),
  );
  if (anchors.some((a) => a.length !== 1)) return null;
  const [left, middle, right] = anchors.map((a) => a[0]);
  const x = (b: OpticalTextLine) => (b.box[0] + b.box[2]) / 2;
  const y = (b: OpticalTextLine) => (b.box[1] + b.box[3]) / 2;
  const height = (b: OpticalTextLine) => b.box[3] - b.box[1];
  if (left.box[2] >= middle.box[0] || middle.box[2] >= right.box[0])
    return null;
  const slope = (y(right) - y(left)) / (x(right) - x(left));
  if (
    Math.abs(slope) > 0.2 ||
    Math.abs(y(middle) - y(left) - slope * (x(middle) - x(left))) >
      height(middle)
  )
    return null;
  const baseline = (b: OpticalTextLine) =>
    y(b) - y(left) - slope * (x(b) - x(left));
  const end = boxes.filter(
    (b) => /^t[oa]ta[l!]:$/i.test(b.text.trim()) && baseline(b) > 0,
  );
  if (end.length !== 1) return null;
  const startOfSummary = rows.findIndex((r) => /^t[oa]ta[l!]:\s*\d/i.test(r));
  const header = rows.findIndex((r) => /^descr[il]pt[il]on(?:\s|$)/i.test(r));
  if (header < 0 || startOfSummary <= header) return null;
  const cells = boxes
    .filter(
      (b) =>
        baseline(b) > height(b) * 0.45 &&
        baseline(b) < baseline(end[0]) - height(b) * 0.5,
    )
    .sort((a, b) => baseline(a) - baseline(b));
  const names = cells.filter((b) => b.box[2] <= middle.box[0]);
  const rates = cells.filter(
    (b) =>
      b.box[0] >= left.box[2] &&
      b.box[2] < right.box[0] &&
      /\d\s*@\s*\d/.test(b.text),
  );
  const prices = cells.filter(
    (b) => b.box[0] >= middle.box[2] && /^\d/.test(b.text),
  );
  if (
    !names.length ||
    names.length > 80 ||
    cells.length !== 3 * names.length ||
    names.length !== rates.length ||
    names.length !== prices.length ||
    new Set([...names, ...rates, ...prices]).size !== cells.length
  )
    return null;
  const items: string[] = [];
  for (const [i, name] of names.entries()) {
    const rate = rates[i],
      price = prices[i];
    const tolerance = Math.max(height(name), height(rate), height(price)) * 0.8;
    if (
      !/\p{L}{2}/u.test(name.text) ||
      Math.abs(baseline(name) - baseline(rate)) > tolerance ||
      Math.abs(baseline(name) - baseline(price)) > tolerance ||
      names.some(
        (other, j) =>
          j !== i && Math.abs(baseline(other) - baseline(price)) <= tolerance,
      )
    )
      return null;
    items.push([name.text, rate.text, price.text].join(" "));
  }
  return printedUnitExtensions(p, [
    ...rows.slice(0, header),
    "Description Qty/Weight Amount",
    ...items,
    ...rows.slice(startOfSummary),
  ]);
}
