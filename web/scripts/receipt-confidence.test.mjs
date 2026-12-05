import assert from "node:assert/strict";
import { assess, lower95 } from "./receipt-confidence.mjs";
assert.ok(
  lower95(30, 30) < 0.91 && lower95(58, 58) < 0.95 && lower95(59, 59) > 0.95,
);
assert.ok(Math.abs(lower95(1, 2) - (1 - Math.sqrt(0.95))) < 1e-10);
const c = {
  scenario: "phone cold",
  sha256: "a".repeat(64),
  merchant: "Cafe",
  date: "2026-11-19",
  currency: "PHP",
  category: "Food",
  cents: 200,
  items: [
    { name: "Tea", cents: 100 },
    { name: "Tea", cents: 100 },
  ],
};
const a = {
  ...c,
  preview: c,
  saved: c,
  reopened: c,
  visibleMs: 900,
  finishedMs: 9000,
  count: 1,
  id: "a",
  retryId: "a",
  lostResponse: true,
  editsPreserved: true,
  sharedRowsAndDetails: true,
  crashed: false,
  cached: false,
};
assert.equal(assess([c], [a])[0].joint, 1);
assert.equal(assess([c], [])[0].joint, 0);
for (const change of [
  { finishedMs: 10000 },
  { visibleMs: 2000 },
  { sharedRowsAndDetails: false },
  { cached: true },
  { count: 2 },
  { retryId: "b" },
  { reopened: { ...c, items: [c.items[0]] } },
])
  assert.equal(assess([c], [{ ...a, ...change }])[0].joint, 0);
assert.throws(() => assess([c], [a, a]));
assert.throws(() => assess([{ ...c, cents: 300 }], []));
assert.throws(() => assess([{ ...c, date: "2026-02-30" }], []));
assert.throws(() => assess([{ ...c, currency: "?" }], []));
