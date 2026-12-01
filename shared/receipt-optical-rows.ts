import type { OpticalTextLine } from "./device-text-evidence";

export function orderReceiptOpticalLines(lines: OpticalTextLine[]): string {
  return groupReceiptOpticalLines(lines).map(row => row.map(line => line.text).join(" ")).join("\n");
}

export function groupReceiptOpticalLines(lines: OpticalTextLine[]): OpticalTextLine[][] {
  const center = ({ box }: OpticalTextLine) => (box[1] + box[3]) / 2;
  const sorted = [...lines].sort((a, b) => center(a) - center(b) || a.box[0] - b.box[0]);
  const rows: OpticalTextLine[][] = [];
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
