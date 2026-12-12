import assert from "node:assert/strict";
import { parseReceiptPhotoText } from "../lib/split-bill";
import { encodeLocalReceiptOcr } from "../lib/local-receipt-ocr-envelope";
import {
  anchoredTable,
  excludeHeaderCharges,
  pairedTable,
  tableWidth,
} from "../lib/receipt-anchored-table";
import { supportsCompactPrices } from "../lib/openai-import-parser";
const make = (text: string, currency = "USD") => ({
  ...parseReceiptPhotoText("", currency),
  merchantName: "Harbor Cafe",
  currency,
  currencyWarning: null,
  billDate: "2026-01-12",
  total: null,
  items: [],
  receiptText: encodeLocalReceiptOcr({ text }),
});
const grid = `Harbor Cafe
Product Quantity Price Subtotal
Tea 2 1.25 2.50
Tea 1.25 1.25
Amount
3.75
Total (USD)
3.75`;
const source = make(grid),
  bill = anchoredTable(source);
assert.equal(bill.total, "3.75");
assert.deepEqual(
  bill.items.map((i) => [i.description, i.quantity, i.amount]),
  [
    ["Tea", 2, "2.50"],
    ["Tea", 1, "1.25"],
  ],
);
assert.equal(bill.receiptText, source.receiptText);
assert.ok(bill.requiresReview && bill.itemAmountsNeedReview);
for (const bad of [
  grid.replace("2 1.25", "3 1.25"),
  grid.replace("USD", "EUR"),
  grid.replace("Tea 2", "Cash 2"),
  grid.replace("3.75", "3.74"),
  grid + "\nVOID",
  grid + "\nDiscount 0.50",
]) {
  const b = make(bad);
  assert.equal(anchoredTable(b), b);
}
for (const b of [
  { ...source, total: "9.99" },
  { ...source, disputedSaleDate: true },
  { ...source, currencyWarning: "Conflict" },
  { ...source, tip: "1.00" },
])
  assert.equal(anchoredTable(b), b);
const sale = make(
  "Shop\nSoap 3.00 NOW 2.50\nSAVING 50P\nTOTAL TO PAY 2.50\nCARD SALES £2.50\nTotal Saving Today £0.50",
  "GBP",
);
assert.equal(anchoredTable(sale).items[0]?.amount, "2.50");
const receipt = make(
  "Cafe\n1 Apple 3.00\n2 Juice 4.00\nSub. Total: 7.00\nTax: 0.40\nTotal: 7.40\nDiscount Total: 0.00",
);
assert.equal(anchoredTable({ ...receipt, discount: "0.00" }).total, "7.40");
const text = "Qte Articles\n2 Jus\nNet A Payer (Eur) 12.00";
assert.equal(tableWidth(make(text, "EUR"), text), 1100);
assert.equal(pairedTable(make(text, "EUR"), text, "unrelated page"), null);
assert.equal(supportsCompactPrices("Latte 3.45"), true);
for (const t of [
  "2 Soda 3.00",
  "1x Milk 1.99",
  "Juice 4,00",
  "QTY ITEM",
  "Bread 1.25 2.50",
])
  assert.equal(supportsCompactPrices(t), false);

import {
  retainCheckedReview,
  recoverCardExtensions,
} from "../lib/receipt-checked-visual.server";
const repeated = {
  ...bill,
  total: "2.50",
  items: [bill.items[1], bill.items[1]],
};
const collapsed = { ...repeated, items: [bill.items[0]] };
assert.deepEqual(
  retainCheckedReview(repeated, collapsed, { total: 2.5 }).items,
  repeated.items,
);
const card = {
  ...make("Harbor Cafe\nCoffee 4.00\nCake 3.00\nTax\nTotal\nVisa 7.50"),
  requiresReview: true,
  backupParser: { schemaValidated: true } as NonNullable<
    typeof bill.backupParser
  >,
};
const visual = {
  merchant_raw: card.merchantName,
  transaction_date: card.billDate,
  currency: "USD",
  total: 7.5,
  tax: 0.5,
  subtotal: 7,
  line_items: ["Coffee", "Cake"].map((description, j) => ({
    description,
    amount: 4 - j,
    confidence_score: 90,
    parser_evidence: { source_text: description + " " + (4 - j) + ".00" },
  })),
};
assert.equal(recoverCardExtensions(card, visual).total, "7.50");
for (const change of [
  { total: 8 },
  { tax: 0.4 },
  { transaction_date: null },
  { currency: "GBP" },
  { line_items: [visual.line_items[0], visual.line_items[0]] },
])
  assert.equal(recoverCardExtensions(card, { ...visual, ...change }), card);
import { classifyUnsettledPurchaseDocument } from "../lib/purchase-document-payment";
import { parseBillDateFromText } from "../lib/split-bill";
import { readPrintedReceiptCurrency } from "../lib/receipt-currency-evidence";
assert.equal(parseBillDateFromText("Store\n#05-02/14, #05-32/33"), null);
assert.ok(
  parseBillDateFromText("#05-02/14, #05-32/33\n2024-10-21")?.startsWith(
    "2024-10-21",
  ),
);
assert.equal(
  readPrintedReceiptCurrency("3PEN 11/1l/24 09:04:17\nCLOSE:\nTOTAL 10.00"),
  null,
);
assert.ok(readPrintedReceiptCurrency("TOTAL PEN 10.00"));
const cash =
  "TAX INVOICE\nSubtotal: 22.00\nTotal: 22.00\nPayment Details\nCASH 30.00\nCASH CHANGE 8.00\nSummary Amount (RM) Tax(RM)\nGST\n(10%) 20.00 2.00";
assert.ok(classifyUnsettledPurchaseDocument(cash));
for (const bad of [
  cash.replace("8.00", "7.00"),
  cash.replace("20.00", "21.00"),
  cash + "\nPayment declined",
  cash + "\nBalance due 1.00",
  cash + "\nTOTAL 25.00",
])
  assert.ok(classifyUnsettledPurchaseDocument(bad));

import {
  recoverPrintedStore,
  recoverGrossExtensions,
} from "../lib/receipt-checked-visual.server";
const policy = {
  ...card,
  merchantName: "Policy expires",
  total: "7.50",
  billDate: null,
  receiptText: encodeLocalReceiptOcr({
    text: "Austin TX 78753\nTXT HARBORCAFE TO 12345\n05/21/24 10:11 AM",
  }),
};
const brand = {
  ...visual,
  confidence_score: 95,
  transaction_date: "2024-05-21",
};
assert.equal(recoverPrintedStore(policy, brand).merchantName, "Harbor Cafe");
assert.equal(recoverPrintedStore(policy, brand).billDate, "2024-05-21");
assert.equal(
  recoverPrintedStore(policy, { ...brand, merchant_raw: "Another cafe" }),
  policy,
);
const gross = {
  ...card,
  currency: "EUR",
  total: "7.00",
  receiptText: encodeLocalReceiptOcr({
    text: "C. CONCEPTO PRECIO IMPORTE\n1 Coffee 4.00 4.00\n1 Cake 3.00 3.00\nBase imponible 6,50\nI.V.A. 0,50\nTotal: 7,00 €",
  }),
};
const vat = { ...visual, currency: "EUR", total: 7, subtotal: 6.5 };
assert.equal(recoverGrossExtensions(gross, vat).items.length, 2);
assert.equal(recoverGrossExtensions(gross, vat).tax, null);
assert.equal(recoverGrossExtensions(gross, { ...vat, tax: 1 }), gross);
assert.equal(
  recoverGrossExtensions(gross, {
    ...vat,
    line_items: visual.line_items.slice(1),
  }),
  gross,
);
const partial = "Net A Payer (Eur) 12.00\nQte Articles";
assert.equal(
  pairedTable(make(partial, "EUR"), partial, "12.00\n10.00 2.00\ntotal"),
  null,
);
const wrapped =
  "Harbor Cafe\nChk# 123\nFor Here\n1 Soup 6.00\nWith bread\nCASH 6.30\nFOOD 6.00\nTAX 0.30\nPAYMENT 6.30";
assert.equal(
  anchoredTable(make(wrapped)).items[0]?.description,
  "Soup With bread",
);
assert.equal(
  anchoredTable(make(wrapped.replace("FOOD 6.00", "FOOD 7.00"))).total,
  null,
);
assert.equal(anchoredTable(make(wrapped + "\nUNPAID INVOICE")).total, null);
const dated = make("North\nMarket\nNorth Market #15\nAddress");
assert.equal(anchoredTable(dated).merchantName, "North Market");
assert.equal(
  anchoredTable({ ...dated, disputedSaleDate: true }).merchantName,
  dated.merchantName,
);
const market = `Oak Market #2
01/26/26
12:05:33
1@ 2/ 4.00
Pasta 2.00 TF
Pasta 2.00 TF
SUBTOTAL
TOTAL TAX 0.40
TOTAL 4.40
Visa TENDER 4.40
CASH CHANGE .00
NUMBER OF ITEMS 2
at Oak Market`;
assert.equal(tableWidth(make(market), market), 1100);
const basket = pairedTable({ ...make(market), billDate: null }, market, market);
assert.equal(basket?.total, "4.40");
assert.equal(basket?.items.length, 2);
assert.equal(basket?.tax, "0.40");
assert.ok(basket?.requiresReview);
for (const damaged of [
  market.replace("4.00", "8.00"),
  market.replace("ITEMS 2", "ITEMS 3"),
  market.replace("0.40", "0.80"),
  market + "\nVOID",
])
  assert.equal(
    pairedTable({ ...make(market), billDate: null }, market, damaged),
    null,
  );
console.log("Anchored receipt checks passed");
const narrow = `Singapore 123456
12:33:44
6.00
2 Tea @3.00
4.00
1 Bread
10.90
Credit Card
3
Total item sold:
10.00
Sub Total: 0.90
GST Add On
10.90
Total:
10.90
Pay:`;
const narrowBasket = anchoredTable(make(narrow, "SGD"));
assert.equal(narrowBasket.total, "10.90");
assert.equal(narrowBasket.items[0].quantity, 2);
assert.equal(
  anchoredTable(make(narrow.replace("@3.00", "@3.10"), "SGD")).total,
  null,
);
assert.equal(narrowBasket.checkedLayout, "suggestion");
assert.equal(narrowBasket.requiresReview, true);
const filtered = excludeHeaderCharges({
  ...narrowBasket,
  checkedLayout: undefined,
  items: [
    ...narrowBasket.items,
    { ...narrowBasket.items[0], description: "GST No" },
    { ...narrowBasket.items[0], description: "Singapore noodles" },
  ],
});
assert.equal(filtered.items.length, narrowBasket.items.length + 1);
assert.equal(filtered.items.at(-1)?.description, "Singapore noodles");
assert.ok(filtered.requiresReview);
