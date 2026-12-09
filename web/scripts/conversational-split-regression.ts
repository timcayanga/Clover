import assert from "node:assert/strict";
import {
  checkedSplit,
  explainSplit,
  guidedItems,
  asksForSplit,
  splitPrompt,
} from "../../shared/conversational-split";
import { buildSplitBillSettlement } from "../lib/split-bill";
import {
  mobileSplitBillInput,
  mobileSplitBillPayload,
} from "../lib/mobile-together-input";
import { randomUUID } from "node:crypto";
// Constructed prices. The screenshot only shows the instructions and individual totals.
import instructions from "./conversational-split-example.json";
export const prompt = instructions.join("\n");
const row = (description: string, amount: string) => ({
  description,
  amount,
  participantIds: [] as string[],
});
const items = [
  { ...row("Pad Thai", "1200"), quantity: 3 },
  row("Thai Milk Tea", "360"),
  row("Rice", "315"),
  row("Shared food", "1193.70"),
];
const receipt = {
  items,
  total: "3148.35",
  discount: "220.35",
  serviceCharge: "300",
  receiptText: "Discount 220.35",
};
const rows = guidedItems(receipt).map((i) => ({ ...i, participantIds: [] }));
const people = ["Daryl", "George", "Nico", "Jeannie", "Anton"].map((name) => ({
  id: name,
  name,
}));
export const plan = explainSplit(
  prompt,
  people.slice(0, 1),
  rows,
  receipt.total,
  true,
);
export const expected = {
  Daryl: 57749,
  George: 107874,
  Nico: 57749,
  Jeannie: 15714,
  Anton: 75749,
};
assert.deepEqual(plan.totals, expected);
assert.deepEqual(
  explainSplit(prompt, people, rows, receipt.total).totals,
  expected,
);
assert.deepEqual(
  explainSplit(
    prompt,
    people,
    [
      ...Array.from({ length: 3 }, () => row("Pad Thai", "400")),
      ...rows.slice(1),
    ],
    receipt.total,
  ).totals,
  expected,
);
assert(asksForSplit(prompt));
assert.equal(splitPrompt("Split a receipt"), "");
const settlement = buildSplitBillSettlement({
  participants: people,
  items: plan.items,
  payments: [{ participantId: "Daryl", amount: receipt.total }],
  total: receipt.total,
});
assert.deepEqual(
  Object.fromEntries(
    settlement.participants.map((p) => [p.name, Math.round(p.owed * 100)]),
  ),
  expected,
);
assert.equal(settlement.transfers.length, 4);
const pair = people.slice(0, 2);
const tiny = explainSplit(
  "Everything else equally",
  pair,
  [row("Tea", "0.03")],
  "0.03",
);
assert.deepEqual(tiny.totals, { Daryl: 2, George: 1 });
assert.equal(
  buildSplitBillSettlement({
    participants: pair,
    items: tiny.items,
    payments: [{ participantId: "Daryl", amount: "0.03" }],
    total: "0.03",
  }).transfers[0].amount,
  0.01,
);
assert.throws(() => checkedSplit(people, plan.items, "3148.34"));
assert.throws(() =>
  checkedSplit(people, [{ ...tiny.items[0], amount: "1" }], "1"),
);
for (const bad of [
  "4 pad thai George",
  "Soup for George",
  "Rice for Ghost",
  "Rice for George",
  "Rice George George",
  "Rice George\nRice Nico\nEverything else equally",
  "Discount Anton\nUnknown",
])
  assert.throws(() => explainSplit(bad, people, rows, receipt.total));
assert.throws(() =>
  explainSplit(
    "Tea for Alex",
    [
      { id: "a", name: "Alex A" },
      { id: "b", name: "Alex B" },
    ],
    [row("Tea", "1")],
    "1",
  ),
);
assert.throws(() =>
  explainSplit(
    "Tea Daryl\nDiscount George",
    pair,
    [row("Tea", "5"), row("Discount", "-1")],
    "4",
  ),
);
const idx = (id: string) => people.findIndex((p) => p.id === id);
export function mobileInput(workspaceId: string) {
  return {
    guidedSplit: true,
    expense: { workspaceId, attemptId: randomUUID(), splitOnly: true },
    title: "Lunch",
    note: "",
    currency: "PHP",
    billDate: "2026-11-19",
    total: receipt.total,
    participants: people.map(({ name }) => ({ name })),
    paidByIndex: 0,
    receipt: {
      fileName: "test.jpg",
      mimeType: "image/jpeg",
      storageKey: "split-bill-receipts/test.jpg",
      text: receipt.receiptText,
      confidence: 95,
      items: items.map(({ description, amount }) => ({ description, amount })),
      discount: receipt.discount,
    },
    reviewedItems: plan.items.map((i) => ({
      description: i.description,
      amount: i.amount,
      participantIndexes: i.participantIds.map(idx),
      splitMethod: i.splitMethod,
      allocations: i.allocations?.map((a) => ({
        participantIndex: idx(a.participantId),
        value: a.value,
      })),
    })),
  };
}
const input = mobileInput("test");
assert.equal(
  mobileSplitBillPayload(mobileSplitBillInput.parse(input)).items.length,
  6,
);
assert(
  !mobileSplitBillInput.safeParse({
    ...input,
    receipt: { ...input.receipt, discount: "1" },
  }).success,
);
console.log(
  "PASS screenshot instructions, repeated units, personal credit, service, cent settlement, invalid instructions and mobile serialization",
);

assert.throws(() =>
  explainSplit(
    "Tea Alex",
    [
      { id: "a", name: "Alex" },
      { id: "b", name: "Alex B" },
    ],
    [row("Tea", "1")],
    "1",
  ),
);
assert(!asksForSplit("How do I split a bill?"));
assert.deepEqual(
  explainSplit("Daryl and George shared the tea", pair, [row("Tea", "1")], "1")
    .totals,
  { Daryl: 50, George: 50 },
);
assert.deepEqual(
  explainSplit(
    "Split with George",
    pair,
    [row("Tea", "1")],
    "1",
    false,
    "Daryl",
  ).totals,
  { Daryl: 50, George: 50 },
);
for (let count = 2; count <= 12; count++) {
  const roster = Array.from({ length: count }, (_, i) => ({
    id: String(i),
    name: "Guest" + i,
  }));
  for (let cents = 1; cents <= 100; cents++) {
    const total = (cents / 100).toFixed(2);
    const result = explainSplit(
      "Everything else equally",
      roster,
      [row("Tea", total)],
      total,
    );
    const persisted = buildSplitBillSettlement({
      participants: roster,
      items: result.items,
      payments: [{ participantId: "0", amount: total }],
      total,
    });
    assert.equal(
      Object.values(result.totals).reduce((a, b) => a + b, 0),
      cents,
    );
    assert.deepEqual(
      persisted.participants.map((p) => Math.round(p.owed * 100)),
      Object.values(result.totals),
    );
    assert.equal(
      persisted.transfers.reduce((n, t) => n + Math.round(t.amount * 100), 0),
      cents - result.totals["0"],
    );
  }
}
console.log("PASS 1100 cent reconciliation and transfer cases");

assert.deepEqual(
  explainSplit("Split this bill equally", pair, [row("Tea", "1")], "1").totals,
  { Daryl: 50, George: 50 },
);
