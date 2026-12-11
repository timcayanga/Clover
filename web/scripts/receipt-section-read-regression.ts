import assert from "node:assert/strict";
import type { OpticalTextLine } from "../../shared/device-text-evidence";
import { preserveReceiptSections } from "../../shared/receipt-section-evidence";
import { parseReceiptPhotoText } from "../lib/split-bill";
import {
  readReceiptSections,
  receiptReviewFocus,
} from "../lib/receipt-section-read";

const base = {
  ...parseReceiptPhotoText("", "USD"),
  merchantName: "Store",
  currency: "USD",
  currencyWarning: null,
  total: null,
  items: [],
  billDate: "2026-01-15",
};
const printed = [
  "Harbor Market",
  "Date: 2026-01-15",
  "Item Price Qty Total",
  "Pears 0.500 x 4.00 2.00",
  "Green",
  "Tea 1.50 2 3.00",
  "Total 5.00",
  "Cash 10.00",
  "Change 5.00",
  "Thank you for shopping at Harbor Market",
];
function lines(rows: string[]): OpticalTextLine[] {
  return rows.map((text, i) => ({
    text,
    box: [0.1, i / 20, 0.9, i / 20 + 0.02],
  }));
}
const read = (rows: string[]) => readReceiptSections(base, lines(rows));
const good = read(printed);
assert.equal(good.total, "5.00");
assert.equal(good.merchantName, "Harbor Market");
assert.deepEqual(
  good.items.map((i) => [i.description, i.quantity, i.amount]),
  [
    ["Pears", 0.5, "2.00"],
    ["Green Tea", 2, "3.00"],
  ],
);
assert.equal(good.sectionEvidence?.total, "5.00");
assert.ok(good.requiresReview);
for (const text of [
  "Tea 1.50 3 3.00",
  "Serial 1.50 2 3.00",
  "Visa 3.00",
  "Tea 1.50 2 2.99",
]) {
  const uncertain = read(printed.map((v) => (v.startsWith("Tea ") ? text : v)));
  assert.equal(uncertain.total, "5.00");
  assert.equal(uncertain.sectionEvidence?.items, undefined);
}
assert.equal(
  read([...printed, "Grand Total 7.00"]).sectionEvidence?.total,
  undefined,
);
assert.equal(read([...printed, "REFUND"]).sectionEvidence, undefined);
const next = { ...good, merchantName: "Wrong", total: null, items: [] };
const kept = preserveReceiptSections(next, good);
assert.equal(kept.merchantName, good.merchantName);
assert.equal(kept.total, good.total);
assert.deepEqual(kept.items, good.items);
assert.equal(
  preserveReceiptSections({ ...next, currency: "PHP" }, good).total,
  null,
);
assert.equal(
  preserveReceiptSections(next, { ...good, total: "11.00", items: [] }).total,
  null,
);
assert.match(
  receiptReviewFocus({ ...base, itemAmountsNeedReview: true }, lines(printed)),
  /between 10% and 32%/,
);
console.log(
  "PASS section roles, quantities, independent payable, bounded visual review and preservation",
);
const meter = [
  "Acacia",
  "Transport",
  "Thank you for using Acacia Transport",
  "Pick up Dock",
  "Drop off Garden",
  "Fare inc GST $41 03",
  "Service fee $1 82",
  "Service fee GST $0.18",
  "Total $43 03",
  "Datetime 29/01/25 18:11",
  "Purchase AUD 43.03",
  "Approved 0000",
];
const meterRead = (r: string[]) =>
  readReceiptSections({ ...base, currency: "AUD", billDate: null }, lines(r));
const trip = meterRead(meter);
assert.equal(trip.merchantName, "Acacia Transport");
assert.equal(trip.total, "43.03");
assert.deepEqual(
  trip.items.map((i) => i.amount),
  ["41.03", "1.82", "0.18"],
);
assert.ok(trip.billDate?.startsWith("2025-01-29"));
for (const r of [
  meter.filter((s) => !s.startsWith("Approved")),
  meter.map((s) => s.replace("AUD 43.03", "AUD 43.04")),
  meter.map((s) => s.replace("1 82", "1 28")),
  meter.map((s) => s.replace("AUD", "CAD")),
])
  assert.equal(meterRead(r).sectionEvidence?.items, undefined);

const till = [
  "Orchid Market",
  "North Branch",
  "Sales Receipt",
  "Item Description Amount",
  "302 Tea Leaves L.E.21.00",
  "3 @L.E.7.00",
  "Total L.E.21.00",
  "Cash Tendered L.E.21.00",
];
const tillRead = (r: string[]) =>
  readReceiptSections({ ...base, currency: "EGP" }, lines(r));
assert.deepEqual(
  tillRead(till).items.map((i) => [i.description, i.quantity, i.amount]),
  [["Tea Leaves", 3, "21.00"]],
);
assert.equal(
  tillRead(till.map((s) => s.replace("3 @", "2 @"))).sectionEvidence?.items,
  undefined,
);
const weight = [
  "Orchid Market",
  "Date: 2026-01-15",
  "Description Weight Amount",
  "Tea Leaves 0.500@12.00 L.E 6 LE",
  "Total: 6.00",
  "Cash: 10.00 L.E",
  "Total Tendered: 10.00",
  "Change Due: -4.00",
];
assert.deepEqual(
  tillRead(weight).items.map((i) => [i.description, i.quantity, i.amount]),
  [["Tea Leaves", 0.5, "6.00"]],
);
assert.equal(
  tillRead(weight.map((s) => s.replace("0.500", "0.501"))).sectionEvidence
    ?.items,
  undefined,
);
const confirmedDenomination = {
  ...good,
  sectionEvidence: { ...good.sectionEvidence!, printedCurrency: true },
};
const fallback = {
  ...good,
  currency: "PHP",
  currencySource: "user_default" as const,
  currencyMentions: [],
};
assert.equal(
  preserveReceiptSections(fallback, confirmedDenomination).currency,
  "USD",
);
assert.equal(
  preserveReceiptSections(
    { ...fallback, total: "19.00" },
    confirmedDenomination,
  ).currency,
  "PHP",
);
assert.equal(
  preserveReceiptSections(
    { ...fallback, currencyMentions: ["PHP"] },
    confirmedDenomination,
  ).currency,
  "PHP",
);
const clippedYear = readReceiptSections(
  { ...base, billDate: "2020-03-26T00:00:00.000Z" },
  lines(
    printed.map((s) =>
      s.startsWith("Date:") ? "Date: 26/03/20 Time: 09:32:49" : s,
    ),
  ),
);
assert.equal(clippedYear.sectionEvidence?.date, undefined);
assert.match(receiptReviewFocus(clippedYear), /purchase date/);
const splitMonth = readReceiptSections(
  { ...base, billDate: null },
  lines(
    printed.map((s) =>
      s.startsWith("Date:") ? "Date: 27/1 2/2023 Time: 09:36:53 AM" : s,
    ),
  ),
);
assert.ok(splitMonth.billDate?.startsWith("2023-12-27"));
