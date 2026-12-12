import assert from "node:assert/strict";
import type { OpticalTextLine } from "../../shared/device-text-evidence";
import { printedColumnPairs } from "../../shared/receipt-column-pairs";

const cell = (
  text: string,
  left: number,
  y: number,
  right: number,
): OpticalTextLine => ({ text, box: [left, y, right, y + 0.025] });
const cells = [
  cell("Description", 0.1, 0.18, 0.31),
  cell("Amount", 0.73, 0.19, 0.85),
  cell("Tea", 0.1, 0.28, 0.24),
  cell("2 @ 3.00", 0.4, 0.285, 0.6),
  cell("6.00", 0.76, 0.29, 0.85),
  cell("Bread", 0.1, 0.35, 0.26),
  cell("6.00", 0.76, 0.36, 0.85),
  cell("Subtotal", 0.1, 0.48, 0.3),
];
const rotate = (line: OpticalTextLine): OpticalTextLine => {
  const [l, t, r, b] = line.box;
  return { ...line, box: [1 - b, l, 1 - t, r] };
};
let layout = cells;
for (let turn = 0; turn < 4; turn++) {
  assert.deepEqual(printedColumnPairs(layout, "12.00"), [
    { description: "Tea", amount: "6.00" },
    { description: "Bread", amount: "6.00" },
  ]);
  layout = layout.map(rotate);
}
assert.equal(printedColumnPairs(cells, "14"), null);
assert.equal(
  printedColumnPairs(
    cells.map((c) => (c.text === "2 @ 3.00" ? { ...c, text: "3 @ 3.00" } : c)),
    "12",
  ),
  null,
);
assert.equal(
  printedColumnPairs([...cells, cell("Discount", 0.1, 0.39, 0.35)], "12"),
  null,
);
assert.equal(
  printedColumnPairs(
    cells.filter((c) => c.text !== "Tea"),
    "12",
  ),
  null,
);
console.log(
  "Printed column matching, rotation, repeated prices and conflict checks passed",
);

const weighted = [
  ...cells,
  cell("Qty/Weight", 0.36, 0.18, 0.55),
  cell("1.000 @ 6.00", 0.4, 0.355, 0.6),
].map((c) => (c.text === "2 @ 3.00" ? { ...c, text: "2000 @ 3.00" } : c));
assert.ok(printedColumnPairs(weighted, "12"));
assert.equal(
  printedColumnPairs(
    weighted.filter((c) => c.text !== "Qty/Weight"),
    "12",
  ),
  null,
);
assert.equal(
  printedColumnPairs(
    weighted.filter((c) => c.text !== "1.000 @ 6.00"),
    "12",
  ),
  null,
);
