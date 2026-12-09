import assert from "node:assert/strict";
import { parseReceiptPhotoText } from "../lib/split-bill";
import { encodeLocalReceiptOcr } from "../lib/local-receipt-ocr-envelope";
import { layoutSuggestion, supportsDirectReview } from "../lib/receipt-layout";
import { recoverWitnessedBasket } from "../lib/receipt-layout-visual";
import { linkedRows } from "../lib/receipt-layout-features";
import { layoutWeights } from "../lib/receipt-layout-weights";
const lines = [
  "Corner Cafe",
  "Jul/15/2017 12:25",
  "Tea 2.00",
  "Tea 2.00",
  "Toast 4.00",
  "Subtotal 8.00",
  "Tax 0.50",
  "Total 8.50",
];
const opticalLines = lines.map((text, i) => ({
  text,
  box: [0.1, 0.05 + i * 0.09, 0.85, 0.1 + i * 0.09],
  confidence: 0.99,
}));
const p = {
  ...parseReceiptPhotoText("", "USD"),
  merchantName: "Corner Cafe",
  currency: "USD",
  currencyWarning: null,
  requiresReview: true,
  items: [],
  total: null,
  receiptText: encodeLocalReceiptOcr({ text: lines.join("\n"), opticalLines }),
};
const q = layoutSuggestion(p);
assert.equal(q.total, "8.50");
assert.equal(q.billDate?.slice(0, 10), "2017-07-15");
assert.equal(q.items.length, 3);
assert.equal(q.requiresReview, true);
assert.equal(q.receiptText, p.receiptText);
assert.equal(layoutSuggestion({ ...p, total: "9.00" }).total, "9.00");
assert.equal(layoutSuggestion({ ...p, requiresReview: false }).total, null);
assert.equal(layoutSuggestion({ ...p, disputedSaleDate: true }).total, null);
assert.equal(supportsDirectReview({ ...q, checkedLayout: undefined }), true);
assert.equal(
  supportsDirectReview({ ...q, checkedLayout: undefined, total: "9.00" }),
  false,
);
assert.ok(
  linkedRows(
    [
      { text: "Tea", box: [0.1, 0.2, 0.3, 0.24] },
      { text: "2.00", box: [0.8, 0.21, 0.9, 0.25] },
    ],
    layoutWeights.link,
  ).some((r) => r.price === 200),
);
const local = {
  ...p,
  backupParser: { schemaValidated: true },
} as unknown as typeof q;
const row = { description: "Tea", amount: 2, confidence_score: 95 };
const v = {
  currency: "USD",
  total: 8.5,
  subtotal: 8,
  tax: 0.5,
  confidence_score: 95,
  line_items: [row, row, { ...row, description: "Toast", amount: 4 }],
};
assert.equal(recoverWitnessedBasket(local, v, p.receiptText).total, "8.50");
for (const t of [
  lines
    .slice(1)
    .filter((_, i) => i !== 1)
    .join("\n"),
  lines.join("\n") + "\nTotal 9.00",
  lines.join("\n") + "\nRefund",
])
  assert.equal(recoverWitnessedBasket(local, v, t), local);
for (const bad of [
  { ...v, currency: "CAD" },
  { ...v, total: 9 },
  { ...v, confidence_score: 20 },
  { ...v, line_items: [row, row, row] },
])
  assert.equal(recoverWitnessedBasket(local, bad, p.receiptText), local);

function ticket(lines: string[]) {
  const opticalLines = lines.map((text, i) => ({
    text,
    box: [0.1, 0.05 + i * 0.065, 0.85, 0.095 + i * 0.065],
    confidence: 0.99,
  }));
  return {
    ...p,
    receiptText: encodeLocalReceiptOcr({
      text: lines.join("\n"),
      opticalLines,
    }),
  };
}
const suggested = ticket([
  "Cafe",
  "Soup 6.00",
  "Sub Total 6.00",
  "Tax 0.60",
  "Sub Total 6.60",
  "TOT AL 6.60",
  "Suggested Gratuity",
  "20% 1.32",
]);
assert.equal(layoutSuggestion(suggested).total, "6.60");
assert.equal(layoutSuggestion(suggested).items.length, 1);
assert.equal(layoutSuggestion({ ...suggested, total: "7.92" }).total, "7.92");
const gross = ticket([
  "Cafe",
  "Juice $5.00",
  "Cake $6.00",
  "Subtotal $11.00",
  "10.00% GST $1.00",
  "$11.00",
  "Paid:",
]);
assert.equal(layoutSuggestion(gross).total, "11.00");
assert.equal(layoutSuggestion(gross).tax, null);
const partial = ticket(["Cafe", "Unknown", "Grand Total $12.34"]);
const partialResult = layoutSuggestion(partial);
assert.equal(partialResult.total, "12.34");
assert.ok(partialResult.requiresReview && partialResult.itemAmountsNeedReview);
assert.equal(supportsDirectReview(partialResult), false);
assert.equal(
  layoutSuggestion(ticket(["Cafe", "Total $12.34", "Balance Due $10.00"]))
    .total,
  null,
);
assert.equal(
  layoutSuggestion(ticket(["Cafe", "Net Total $12.34", "VAT 1.23"])).total,
  null,
);
assert.equal(
  layoutSuggestion(ticket(["Cafe", "Total £12.34", "Thanks"])).total,
  null,
);
assert.equal(
  layoutSuggestion(ticket(["Cafe", "Feb/30/2024 10:00", "Thanks"])).billDate,
  null,
);
assert.equal(
  layoutSuggestion(ticket(["Cafe", "Jul/12/2019 10:00", "Expires 08/10/2019"]))
    .billDate,
  null,
);
assert.equal(
  layoutSuggestion({ ...partial, participants: ["Pat"] } as unknown as typeof p)
    .total,
  null,
);
assert.equal(
  recoverWitnessedBasket(
    local,
    { ...v, line_items: [{ ...row, description: "Cash" }, row, row] },
    p.receiptText,
  ),
  local,
);
assert.equal(
  recoverWitnessedBasket({ ...local, requiresReview: false }, v, p.receiptText)
    .total,
  null,
);
const grouped = ticket([
  "Cafe",
  "1 Soup £4.00",
  "1 Bread £2.00",
  "2 Food £6.00",
  "1 Tea £2.00",
  "1 Drink £2.00",
  "£ 8.00",
]);
assert.equal(layoutSuggestion({ ...grouped, currency: "GBP" }).items.length, 3);
assert.equal(
  layoutSuggestion({ ...grouped, currency: "GBP", total: "10.00" }).total,
  "10.00",
);
const wrong = ticket([
  "Cafe",
  "1 Soup £4.00",
  "1 Food £5.00",
  "1 Tea £2.00",
  "1 Drink £2.00",
  "£ 6.00",
]);
assert.equal(layoutSuggestion({ ...wrong, currency: "GBP" }).items.length, 0);
const euro = ticket([
  "Cafe",
  "Soup €4,00",
  "Tea €2,00",
  "Saldo €6,00",
  "Sales inkl. €6,00",
  "VAT €1,00",
  "Bar €6,00",
]);
assert.equal(layoutSuggestion({ ...euro, currency: "EUR" }).items.length, 2);
const till = ticket([
  "Cafe",
  "2 Soup 4,00 8,00 A",
  "1 Tea 2,00 2,00 B",
  "Totaal Eur 10,00",
  "Creditcard 10,00",
]);
assert.equal(
  layoutSuggestion({ ...till, currencySource: "user_default" }).currency,
  "EUR",
);
assert.equal(
  layoutSuggestion({ ...till, currencySource: "user_default" }).items[0]
    .quantity,
  2,
);
assert.equal(
  layoutSuggestion({
    ...till,
    currency: "GBP",
    currencySource: "receipt_location",
  }).items.length,
  0,
);
const promo = ticket([
  "Cafe",
  "Like us on Facebook at Facebook.com/",
  "CornerCoffeeShop",
]);
assert.equal(
  layoutSuggestion({ ...promo, merchantName: "NO CARDHOLDER VERIFICATION" })
    .merchantName,
  "Corner Coffee Shop",
);

console.log("Layout, reconciliation and routing assertions passed");
