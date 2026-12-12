import type { OpticalTextLine } from "./device-text-evidence";
import { groupReceiptOpticalLines } from "./receipt-optical-rows";

type ColumnCell = {
  x: number;
  y: number;
  height: number;
  left: number;
  right: number;
};

// Estimate print tilt from several independent label/price pairs. Preserve
// original boxes in the returned evidence. Only row membership changes.
export function alignReceiptPriceRows(
  lines: OpticalTextLine[],
): OpticalTextLine[] {
  if (lines.length < 8 || lines.length > 350) return [];
  const labels: ColumnCell[] = [],
    prices: ColumnCell[] = [];
  for (const {
    text,
    box: [left, top, right, bottom],
  } of lines) {
    const cell = {
      x: (left + right) / 2,
      y: (top + bottom) / 2,
      height: bottom - top,
      left,
      right,
    };
    // A signed cash value and a quantity extension are useful geometric
    // anchors even though the tender itself is never a purchased item.
    if (/^-?(?:[$£€₱]|[A-Z]{3} )?\s*\d{1,6}[.,]\d{2}$/.test(text))
      prices.push(cell);
    else if (left < 0.58 && ((/\p{L}{3}/u.test(text) && !/\d[.,]\d{2}/.test(text)) ||
        /^\d{1,3}\s+(?:pcs?|ea)\s*@\s*\d+[.,]\d{2}$/i.test(text)))
      labels.push(cell);
  }
  if (
    prices.length < 4 ||
    prices.length > 85 ||
    labels.length < 4 ||
    labels.length > 180
  )
    return [];
  function agreement(slope: number) {
    const used = new Set<ColumnCell>();
    let score = 0;
    for (const price of prices) {
      let error = 0.4,
        closest: ColumnCell | undefined;
      for (const label of labels) {
        const dx = price.x - label.x,
          height = Math.min(price.height, label.height);
        if (
          dx < 0.2 ||
          price.left < label.right ||
          height <= 0 ||
          used.has(label)
        )
          continue;
        const residual = Math.abs(price.y - label.y - dx * slope) / height;
        if (residual < error) {
          error = residual;
          closest = label;
        }
      }
      if (closest) {
        used.add(closest);
        score += 1 - error;
      }
    }
    return { count: used.size, score };
  }
  const horizontal = agreement(0);
  let best = horizontal,
    tilt = 0;
  for (let step = -15; step <= 15; step++) {
    const slope = step * 0.005,
      fit = agreement(slope);
    if (fit.score > best.score) {
      best = fit;
      tilt = slope;
    }
  }
  if (
    best.count < 4 ||
    best.count < horizontal.count + 2 ||
    best.score < horizontal.score + 1.5
  )
    return [];
  const projected = lines.map((line, index) => {
    const [left, top, right, bottom] = line.box,
      offset = (tilt * (left + right)) / 2;
    return {
      ...line,
      index,
      box: [
        left,
        top - offset,
        right,
        bottom - offset,
      ] as OpticalTextLine["box"],
    };
  });
  return groupReceiptOpticalLines(projected).map((row) => {
    const boxes = row.map((line) => lines[line.index].box);
    return {
      text: row.map((line) => line.text).join(" "),
      box: [
        Math.min(...boxes.map((b) => b[0])),
        Math.min(...boxes.map((b) => b[1])),
        Math.max(...boxes.map((b) => b[2])),
        Math.max(...boxes.map((b) => b[3])),
      ],
    };
  });
}
