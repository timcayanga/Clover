import type { OpticalTextLine } from "./device-text-evidence";

export function orderReceiptOpticalLines(lines: OpticalTextLine[]): string {
  return groupReceiptOpticalLines(lines).map(row => row.map(line => line.text).join(" ")).join("\n");
}

export function groupReceiptOpticalLines<T extends OpticalTextLine>(lines: T[]): T[][] {
  const center = ({ box }: OpticalTextLine) => (box[1] + box[3]) / 2;
  const sorted = [...lines].sort((a, b) => center(a) - center(b) || a.box[0] - b.box[0]);
  const rows: T[][] = [];
  for (const line of sorted) {
    const row = rows.at(-1);
    const first = row?.[0];
    if (row && first &&
        Math.abs(center(first) - center(line)) < Math.min(first.box[3] - first.box[1], line.box[3] - line.box[1]) * 0.4 &&
        row.every(other => other.box[2] <= line.box[0] || line.box[2] <= other.box[0])) {
      row.push(line);
    } else {
      rows.push([line]);
    }
  }
  return rows.map(row => row.sort((a, b) => a.box[0] - b.box[0]));
}

// Android returns boxes in photo coordinates, even when it reads sideways
// print. The native word rows retain reading order from ML Kit's line corners.
// Use their progression only to orient the original line boxes for grouping.
export function orderAndroidReceiptLines(lines: OpticalTextLine[], words: OpticalTextLine[] = []): string {
  const rows = words.filter(row => row.text.trim().length >= 6);
  if (rows.length < 6 || rows.length > 180) return orderReceiptOpticalLines(lines);
  const vertical = rows.filter(({box: [l, t, r, b]}) => b - t > 2 * (r - l));
  if (vertical.length < rows.length * 0.75) return orderReceiptOpticalLines(lines);

  let progression = 0;
  for (let i = 1; i < vertical.length; i++) {
    const center = vertical[i].box[0] + vertical[i].box[2];
    for (let j = 0; j < i; j++) {
      progression += Math.sign(center - (vertical[j].box[0] + vertical[j].box[2]));
    }
  }
  const pairs = vertical.length * (vertical.length - 1) / 2;
  if (Math.abs(progression) < 0.85 * pairs) return orderReceiptOpticalLines(lines);
  return orderReceiptOpticalLines(lines.map(({text, box: [l, t, r, b]}) => ({
    text, box: progression > 0 ? [1 - b, l, 1 - t, r] : [t, 1 - r, b, 1 - l],
  })));
}
