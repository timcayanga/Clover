import assert from "node:assert/strict";
import {
  serviceTable,
  repeatedServiceMerchant,
} from "../../shared/receipt-service-table";
import { countedDescription } from "../../shared/receipt-product";
import {
  merge,
  saveBody,
  needsApproval,
  type PendingBill,
  type Preview,
} from "../../mobile/src/offline/split-receipts";
import type { OpticalTextLine } from "../../shared/device-text-evidence";
import { parseDeviceReceipt } from "../lib/device-receipt";
import { orderReceiptOpticalLines } from "../../shared/receipt-optical-rows";

const cell = (text: string, x: number, y: number): OpticalTextLine => ({
  text,
  box: [x - 0.025, y + 0.03 * x - 0.005, x + 0.025, y + 0.03 * x + 0.005],
  confidence: 0.95,
});
const lines = [
  cell("Manila Philippines", 0.35, 0.1),
  cell("SALES INVOICE", 0.4, 0.16),
  cell("12/10/2026 23:08:05", 0.33, 0.2),
  cell("ID #: 12", 0.34, 0.23),
  cell("Lemon", 0.34, 0.3),
  cell("Tea", 0.35, 0.31),
  cell("550.00", 0.54, 0.3),
  cell("550.00 V", 0.62, 0.3),
  cell("Coffee", 0.34, 0.34),
  cell("550.00", 0.54, 0.34),
  cell("550.00 V", 0.62, 0.34),
  cell("Juice", 0.34, 0.38),
  cell("2", 0.48, 0.38),
  cell("550.00 1,100.00 V", 0.62, 0.38),
  cell("Water", 0.34, 0.42),
  cell("350.00", 0.54, 0.42),
  cell("350.00 V", 0.62, 0.42),
  cell("SUBTOTAL", 0.42, 0.48),
  cell("2.550.00", 0.62, 0.48),
  cell("VAT Amount", 0.42, 0.51),
  cell("273.21", 0.62, 0.51),
  cell("Plus: 10% SERVICE FEE", 0.42, 0.55),
  cell("227.68", 0.62, 0.55),
  cell("TOTAL DUE", 0.42, 0.58),
  cell("PHP 2,777.68", 0.62, 0.58),
  cell("Card", 0.42, 0.61),
  cell("PHP 2,777.68", 0.62, 0.61),
  cell("Date Issued: 07/31/2023", 0.42, 0.8),
];
const table = serviceTable(lines)!;
assert.equal(table.date, "2026-12-10");
assert.equal(table.total, "2777.68");
assert.deepEqual(
  table.items.map((i) => i.quantity),
  [1, 1, 2, 1, undefined],
);
assert.equal(table.items[0].description, "Lemon Tea");
const replace = (a: string, b: string) =>
  lines.map((c) => (c.text === a ? { ...c, text: b } : c));
assert.equal(serviceTable(replace("2", "3")), undefined);
assert.equal(serviceTable(replace("227.68", "228.68")), undefined);
assert.equal(serviceTable(lines.slice(0, -1)), undefined);
assert.equal(
  countedDescription({
    description: "7 Up",
    amount: "99.00",
    quantity: 2,
    unitPrice: "99.00",
  }),
  "7 Up",
);
const primary = {
  source: "apple_vision",
  complete: true,
  pagesRead: 1,
  totalPages: 1,
  version: 1,
  durationMs: 10,
  opticalLines: lines,
  text: orderReceiptOpticalLines(lines),
};
const p = parseDeviceReceipt({ primary }, "PHP")!.preview;
assert.equal(p.total, table.total);
const seed = {
  file: { workspaceId: "qa" },
  participants: [{ name: "Me" }],
  date: "2026-12-14",
  edited: {},
  fields: {
    title: "Cafe",
    date: "2026-12-14",
    total: "",
    currency: "PHP",
    items: [],
  },
} as PendingBill;
const first = merge({ ...seed, devicePreview: p }, p);
const weak: Preview = {
  ...p,
  total: null,
  items: [],
  billDate: null,
  sectionEvidence: undefined,
};
const synced = merge(
  {
    ...first,
    remote: { preview: weak, attemptId: "qa", receiptStorageKey: "qa" },
  },
  weak,
);
assert.equal(synced.fields.date, table.date);
assert.equal(synced.fields.total, table.total);
assert.equal(saveBody(synced).reviewedItems?.[2].description, "2 × Juice");
assert.equal(saveBody(synced).reviewedItems?.length, 5);
const fallback = {
  ...weak,
  subtotal: "2550.00",
  items: table.items.slice(0, 4),
  serviceCharge: "227.68",
};
const proposed = merge(seed, fallback);
assert.equal(proposed.fields.total, "2777.68");
assert(needsApproval(proposed));
assert.equal(
  merge(seed, { ...fallback, items: fallback.items.slice(1) }).fields.total,
  "",
);
assert.deepEqual(
  merge({ ...first, edited: { items: true, total: true, date: true } }, weak)
    .fields,
  first.fields,
);
console.log(
  "PASS restaurant table, count, VAT, wrap, fee, sale date, subtotal and sync",
);
const header = [
  "MYP BOUFT FOODIE INC.",
  "Owned and Operated Bv",
  "MVP BGCFT FOODIE INC",
  "TAGUIG CITY",
].map((s, i) => cell(s, 0.45, 0.03 + i * 0.01));
assert.equal(
  repeatedServiceMerchant(header, header[0].text),
  "MVP BGCFT FOODIE INC.",
);
assert.equal(repeatedServiceMerchant(header, "Another Cafe"), "Another Cafe");
assert.equal(
  repeatedServiceMerchant(header.slice(0, 3), header[0].text),
  header[0].text,
);

const invoice = [
  "Manila Philippines",
  "SALES INVOICE",
  "12/10/2026 23:08:05",
  "ID #: 123",
  "Lemon - 550.00 A 00 059",
  "Tea",
  "Coffee 550.00 A 00 099",
  "Juice 2 550.00 1,100.00 V",
  "Water 350.00 A 00'OSE",
  "SUBTOTAL 00 OSS Z",
  "NET Amount Due PHP 2,550.00",
  "Plus: 10% SERVICE FEE 227.68",
  "TOTAL DUE PHP 2,777.68",
  "Card PHP 2,777.68",
  "Date Issued: 07/31/2023",
];
const grouped = (rows: string[]) =>
  rows.map((text, i) => cell(text, 0.4, 0.05 + i * 0.04));
const damaged = {
  ...primary,
  wordRows: grouped(invoice),
  opticalLines: grouped(invoice),
  text: invoice.join("\n"),
};
const paired = parseDeviceReceipt(
  {
    primary: damaged,
    witness: {
      ...damaged,
      wordRows: grouped(invoice.map((s) => s.replace("227.68", "89 122"))),
    },
  },
  "PHP",
)!;
assert.equal(paired.preview.total, "2777.68");
assert.equal(paired.preview.billDate, "2026-12-10");
assert.deepEqual(
  paired.preview.items.map((i) => i.quantity),
  [1, 1, 2, 1, undefined],
);
assert.equal(paired.reliable, false);
const noTable = {
  ...damaged,
  wordRows: grouped(invoice.filter((s) => !s.startsWith("Water"))),
};
assert.equal(
  parseDeviceReceipt({ primary: noTable, witness: noTable }, "PHP")!.preview
    .total,
  "2777.68",
);
const stamp = {
  ...weak,
  receiptText:
    "Printed On: 2026.12.10 20:07:43\nORDER SLIP\nDate /ssued: 02/24/2020",
  billDate: "2020-02-24",
};
assert.equal(merge(seed, stamp).fields.date, "2026-12-10");
assert.equal(
  merge({ ...seed, edited: { date: true } }, stamp).fields.date,
  seed.fields.date,
);
console.log(
  "PASS paired service receipt, damaged price cells, date and preserved edits",
);
const badCount = replace("2", "3");
const recovered = parseDeviceReceipt(
  {
    primary: {
      ...damaged,
      opticalLines: badCount,
      text: orderReceiptOpticalLines(badCount),
    },
    witness: { ...primary, wordRows: grouped(invoice) },
  },
  "PHP",
)!;
assert.deepEqual(recovered.preview.items, table.items);
assert.equal(recovered.preview.requiresReview, true);
assert.equal(recovered.reliable, false);
console.log("PASS second optical table recovers a misread quantity for review");
