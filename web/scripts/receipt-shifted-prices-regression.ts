import assert from "node:assert/strict";
import { parseReceiptPhotoText } from "../lib/split-bill";
import { encodeLocalReceiptOcr } from "../lib/local-receipt-ocr-envelope";
import { recoverRegister, registerDetail } from "../lib/receipt-shifted-prices";
import {
  keepPrintedLabels,
  corroboratePrintedMerchant,
  includedVatService,
  corroborateRegister,
} from "../lib/receipt-register-visual.server";
const sample = (text: string) => ({
  ...parseReceiptPhotoText("", "USD"),
  receiptText: encodeLocalReceiptOcr({ text }),
  currency: "USD",
  currencyWarning: null,
  requiresReview: true,
  merchantName: "Corner Cafe",
  billDate: "2022-04-05T00:00:00.000Z",
  total: null,
  items: [],
});
const ticket =
  "Corner Cafe\n2 Tea 6.00\n1 Pie 4.00\nGrat: 0.00\n*** Guest # 2 Total: 10.50\nSub-Total: 10.00\nTax: 0.50\nTotal Due: 10.5O";
const p = sample(ticket),
  r = recoverRegister(p);
assert.equal(r.total, "10.50");
assert.deepEqual(
  r.items.map((i) => [i.description, i.quantity, i.amount]),
  [
    ["Tea", 2, "6.00"],
    ["Pie", 1, "4.00"],
  ],
);
assert.equal(r.requiresReview, true);
assert.equal(r.receiptText, p.receiptText);
for (const input of [
  sample(ticket.replace("6.00", "7.00")),
  sample(ticket.replace("10.5O", "11.50")),
  sample("Refund\n" + ticket),
  { ...p, total: "12.00" },
  { ...p, disputedSaleDate: true },
  { ...p, requiresReview: false },
  { ...p, discount: "1.00" },
])
  assert.equal(recoverRegister(input as typeof p), input);
const tax =
  "Bay Sdn Bhd (123-A)\nRice 2 RM12.00\nTotal After Rounding RM12.00\n(Tax Invoice Inclusive 6% GST :RM0.68)";
const my = {
  ...sample(tax.replace("Rounding RM12", "Rounding ??")),
  currency: "MYR",
};
assert.equal(registerDetail(my, tax).total, "12.00");
assert.equal(registerDetail(my, tax.replace("0.68", "0.78")), my);
const sku = {
  ...r,
  items: [{ description: "Milk 123456789012", amount: "10.00" }],
  receiptText: encodeLocalReceiptOcr({ text: "Milk 123456789012" }),
};
const merged = { ...sku, items: [{ description: "Milk", amount: "10.00" }] };
assert.equal(
  keepPrintedLabels(merged, sku).items[0].description,
  sku.items[0].description,
);
assert.equal(keepPrintedLabels(merged, { ...sku, total: "19.00" }), merged);
const uk = sample(
  "Lunch 20.00\nTotal 20.00\nOptional Service\nTotal 22.00\nBalance Due £ 22.00\n20.00% Net: 16.67 VAT: 3.33",
);
const v = {
  currency: "GBP",
  transaction_date: "2022-04-05",
  total: 22,
  subtotal: 20,
  tax: 3.33,
  service_charge: 2,
  line_items: [{ description: "Lunch", amount: 20 }],
};
assert.equal(includedVatService(uk, uk, v).total, "22.00");
assert.equal(includedVatService(uk, uk, { ...v, tax: 4 }), uk);
assert.equal(
  includedVatService(uk, uk, {
    ...v,
    line_items: [{ description: "Change", amount: 20 }],
  }),
  uk,
);
console.log("Register reconciliation checks passed");
const boxes = [
  ["Oak Cafe", 0.05, 0.08],
  ["Tea", 0.05, 0.26],
  ["2.50", 0.76, 0.29],
  ["Tea", 0.05, 0.35],
  ["2.50", 0.76, 0.38],
  ["Subtotal", 0.05, 0.44],
  ["5.00", 0.76, 0.47],
  ["Tax", 0.05, 0.53],
  ["0.50", 0.76, 0.56],
  ["Total", 0.05, 0.62],
  ["5.50", 0.76, 0.65],
  ["Visa", 0.05, 0.71],
  ["5.50", 0.76, 0.74],
] as const;
const skew = {
  ...sample(""),
  receiptText: encodeLocalReceiptOcr({
    text: boxes.map(([s]) => s).join("\n"),
    opticalLines: boxes.map(([text, x, y]) => ({
      text,
      box: [x, y, x + 0.18, y + 0.04],
    })),
  }),
};
const fixed = recoverRegister(skew);
assert.equal(fixed.total, "5.50");
assert.deepEqual(
  fixed.items.map((i) => i.description),
  ["Tea", "Tea"],
);
assert.equal(
  recoverRegister({
    ...skew,
    receiptText: skew.receiptText.replaceAll("Visa", "Refund"),
  }).total,
  null,
);
assert.equal(
  recoverRegister({
    ...skew,
    receiptText: skew.receiptText.replaceAll("2.50", "2.60"),
  }).total,
  null,
);
assert.equal(
  recoverRegister({
    ...skew,
    receiptText: skew.receiptText.replaceAll("Tea", "Cashier"),
  }).total,
  null,
);
assert.equal(recoverRegister({ ...skew, total: "5.40" }).total, "5.40");

const order = sample(
  "West Kitchen\nCity OH 12345\nOrder Placed 04-05-2022 12:30 PM",
);
const visual = { transaction_date: "2022-04-05", currency: "USD", total: 10.5 };
const missing = {
  ...r,
  billDate: null,
  backupParser: { schemaValidated: true },
} as unknown as typeof r;
assert.equal(
  corroborateRegister(missing, order, visual).billDate,
  order.billDate,
);
assert.equal(
  corroborateRegister(missing, order, { ...visual, total: 99 }).billDate,
  null,
);
assert.equal(
  corroborateRegister(missing, { ...order, disputedSaleDate: true }, visual)
    .billDate,
  null,
);
assert.equal(
  corroborateRegister(missing, order, {
    ...visual,
    transaction_date: "2021-04-05",
  }).billDate,
  null,
);
const swiss = {
  ...sample(
    "Hill Lodge\n2xTea à 2.50 CHF 5.00\nTotal : CHF 5,00\nIncl. 7% VAT\nEquivalent EUR 4.80",
  ),
  currency: "CHF",
};
assert.equal(recoverRegister(swiss).total, "5.00");
assert.equal(
  recoverRegister({
    ...swiss,
    receiptText: swiss.receiptText.replace("2xTea", "3xTea"),
  }).total,
  null,
);
const paid = sample(
  "ITEM QTY PRICE\nLunch 1 $10.00\nSubtotal $10.00\nTotal Taxes $0.80\nGrand Total $10.80\nAmount Due: $11.80",
);
assert.equal(recoverRegister(paid).total, null);
assert.equal(
  recoverRegister({
    ...paid,
    receiptText: paid.receiptText.replace("11.80", "10.80"),
  }).total,
  "10.80",
);
console.log(
  "Date corroboration, cross-currency totals and conflicting tenders passed",
);

const vintage =
  "SHOP\n12/3 222 111 1 SALE\nBLUE BALL 123456 10.00\nSUB TOTAL 10.03\n5 TAX 50\nTOTAL 10.50\nCASH 12.00\n1.50\n05/12/98 11111\nITEM COUNT 1\n(555) 555-1234";
const till = (text: string) => ({
  ...r,
  ...sample(text),
  items: [{ description: "BLUE BALL", amount: "10.00", quantity: 123456 }],
  billDate: null,
  checkedLayout: undefined,
});
const other = "10.00\nTAX .50\n10.50\n05/12/98";
const oldTill = registerDetail(till(vintage), other);
assert.equal(oldTill.total, "10.50");
assert.equal(oldTill.items[0].quantity, 1);
assert.equal(oldTill.billDate?.slice(0, 10), "1998-05-12");
assert.ok(oldTill.requiresReview && oldTill.itemAmountsNeedReview);
for (const txt of [
  vintage.replace("1.50", "1.49"),
  vintage.replace("10.03", "11.00"),
  vintage + "\nREFUND",
])
  assert.equal(registerDetail(till(txt), other).total, null);
assert.equal(
  registerDetail(till(vintage), other.replace(".50", ".51")).total,
  null,
);
const narrow = {
  ...till(vintage),
  items: [],
  receiptText: encodeLocalReceiptOcr({
    text: "Cafe West Side\nTown OH 12345\n555-333-2222\n1 of 1 Items\nOrder Placed 03-15-2021 11:10 AM\n1*10 inch\nThin crust\n$8.50\nExtra herbs\n$8.50\nSales Tax:\nCash: 9.00\nGrand Total:\nTendered:",
  }),
};
const straight =
  "Cafe West Side\nOrder Placed 03-15-2021 11:10 AM\n1#10 inch\nThin crust\n$8.50\nExtra herbs\nSubtotal: $8.50\nSales Tax: $0.50\nCash: $10.00\nGrand Total: $9.00\nTendered: $10.00\nChange Due: $1.00";
const one = registerDetail(narrow, straight);
assert.equal(one.total, "9.00");
assert.equal(one.tax, "0.50");
assert.equal(one.items[0].description, "10 inch Thin crust Extra herbs");
assert.equal(one.receiptText, narrow.receiptText);
assert.ok(one.requiresReview && one.itemAmountsNeedReview);
for (const bad of [
  straight.replace("$1.00", "$1.01"),
  straight.replace("$0.50", "$0.51"),
  straight.replace("herbs", "onion"),
  straight.replace("2021", "2022"),
])
  assert.equal(registerDetail(narrow, bad).total, null);
const renamed = {
  ...oldTill,
  items: [{ ...oldTill.items[0], description: "Blue Bell" }],
};
assert.equal(
  keepPrintedLabels(renamed, oldTill).items[0].description,
  "BLUE BALL",
);
assert.equal(
  keepPrintedLabels({ ...renamed, tax: "0.30" }, oldTill).items[0].description,
  "Blue Bell",
);
assert.equal(
  keepPrintedLabels({ ...renamed, merchantName: "Different" }, oldTill).items[0]
    .description,
  "Blue Bell",
);
const unrelated = {
  ...oldTill,
  items: [{ ...oldTill.items[0], description: "BLUE TABLE" }],
};
assert.equal(
  keepPrintedLabels(renamed, unrelated).items[0].description,
  "Blue Bell",
);

const spaced = {
  ...sku,
  items: [{ description: "Lake Spring Water (P:01)", amount: "10.00" }],
  receiptText: encodeLocalReceiptOcr({ text: "Lake Spring Water USD10.00 V" }),
};
const fused = {
  ...spaced,
  items: [{ description: "Lake SpringWater (P .01)", amount: "10.00" }],
};
assert.deepEqual(keepPrintedLabels(fused, spaced).items, spaced.items);
for (const line of [
  "Lake Spring Water USD12.00 V",
  "Lake Spring Water CAD10.00 V",
  "Lake Water USD10.00 V",
]) {
  assert.deepEqual(
    keepPrintedLabels(fused, {
      ...spaced,
      receiptText: encodeLocalReceiptOcr({ text: line }),
    }).items,
    fused.items,
  );
}

const phoneHeading = {
  ...oldTill,
  merchantName: "The Garden Cafe",
  receiptText: encodeLocalReceiptOcr({ text: "Garden Cafe\nThe\nStreet 9" }),
};
const badHeading = { ...phoneHeading, merchantName: "The Carden Cafe" };
const witness = {
  merchant_raw: "The Garden Cafe",
  total: Number(oldTill.total),
};
assert.equal(
  corroboratePrintedMerchant(badHeading, phoneHeading, witness).merchantName,
  phoneHeading.merchantName,
);
assert.equal(
  corroboratePrintedMerchant(badHeading, phoneHeading, {
    ...witness,
    total: 1000,
  }),
  badHeading,
);
assert.equal(
  corroboratePrintedMerchant(
    badHeading,
    { ...phoneHeading, receiptText: "Unrelated" },
    witness,
  ),
  badHeading,
);
