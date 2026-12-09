import assert from "node:assert/strict";
import { countedSale, pairedCountedSale } from "../lib/receipt-counted-sale";
import { parseReceiptPhotoText } from "../lib/split-bill";
const p = {
  ...parseReceiptPhotoText("", "USD"),
  currency: "USD",
  currencyWarning: null,
  merchantName: "Market Square",
  billDate: "2024-04-05T00:00:00.000Z",
};
const shelf = `Market Square
$2.10A
Peas 123456789012
Corn 223456789012 $1.02B
TOTAL $3.12
CASH $5.00
CHANGE DUE $1.88
ITEMS SOLD 2`;
const result = countedSale(p, shelf);
assert.deepEqual(
  result?.items.map((i) => [i.description, i.amount]),
  [
    ["Peas", "2.10"],
    ["Corn", "1.02"],
  ],
);
assert.equal(result?.requiresReview, true);
assert.equal(result?.receiptText, p.receiptText);
assert.equal(pairedCountedSale(p, shelf, shelf + "\nThanks")?.total, "3.12");
assert.equal(pairedCountedSale(p, shelf, shelf.replace("Corn", "Milk")), null);
for (const bad of [
  shelf.replace("1.88", "1.89"),
  shelf.replace("SOLD 2", "SOLD 3"),
  shelf.replace("Peas", "Payment"),
  shelf + "\nVOID",
])
  assert.equal(countedSale(p, bad), null);
assert.equal(countedSale({ ...p, total: "3.15" }, shelf), null);
assert.equal(countedSale({ ...p, disputedSaleDate: true }, shelf), null);
const stall = `Food Hall
Fresh Fresh
Food Hall @ Shopping Centre
Stall 3
Qty Descriptions Amount
2 Soup 8.00
1 Bread 3.00
3 11.00
TOTAL
11.00
CASH
1.00
Incl. GST 10%
0.00
CHANGE`;
assert.equal(countedSale(p, stall)?.items.length, 2);
assert.equal(countedSale(p, stall)?.merchantName, "Food Hall Fresh");
assert.equal(countedSale(p, stall.replace("2 Soup", "3 Soup")), null);
assert.equal(countedSale(p, stall.replace("10%", "20%")), null);
const seat = `*** SEAT # 1 ***
Tea $2.00
Tea $2.00
TAX1 AMT $0.40
TOTAL $4.40
*** ALL ***
SUBTOTAL $4.00
TAX1 AMT $0.40
TOTAL $4.40`;
assert.equal(countedSale(p, seat)?.items.length, 3);
assert.equal(countedSale(p, seat.replace("4.40", "4.45")), null);
console.log("Counted sales passed");

import {
  printedInvoiceSuggestion,
  retainTaxLabel,
  frenchSaleDay,
  retainCountedEvidence,
} from "../lib/receipt-counted-sale";
const gst = `River Cafe
River Cafe
Kuala Lumpur
GST Reg. No 123
Tax Invoice
Date : 03-04-2021 12:00
Description Qty U.price Total TAX
Bread
2 × 5.00 10.00 SR
Total (Excluding GST): 10.00
GST Payable: 0.60
Total (Inclusive of GST): 10.60`;
const blank = { ...p, billDate: null };
const invoice = printedInvoiceSuggestion(blank, gst);
assert.equal(invoice?.invoiceSuggestion?.total, "10.60");
assert.equal(invoice?.total, null);
assert.equal(invoice?.currency, "MYR");
assert.equal(invoice?.requiresReview, true);
assert.equal(
  printedInvoiceSuggestion(blank, gst.replace("10.60", "11.60")),
  null,
);
assert.equal(printedInvoiceSuggestion(blank, gst + "\nPaid"), null);
const dirham = `Dubai
(971) 4 1234567
Invoice
Memo# 12 09:42 AM 12-Feb-2020
Product Qty Amount
Rice 1 9.00
Tea 1 4.00
Sub Total 13.00
13.00
Total Qty: 2 Amt:
(Thirteen Dirhams Only)`;
assert.equal(
  printedInvoiceSuggestion(blank, dirham)?.invoiceSuggestion?.currency,
  "AED",
);
assert.equal(
  printedInvoiceSuggestion(blank, dirham.replace("Qty: 2", "Qty: 3")),
  null,
);
const tab = `Tax Invoice
A.B.N. = 12 345 678 901
Bar Tab No.77
Check # 90
Rice 2 8.00
Tea 1 2.00
Subtotal: $10.00
Balance: $10.00
Gratuity:`;
assert.equal(
  printedInvoiceSuggestion(blank, tab)?.invoiceSuggestion?.currency,
  "AUD",
);
assert.equal(
  printedInvoiceSuggestion(blank, tab.replace("Balance: $10", "Balance: $9")),
  null,
);
const sg = `Little Garden
Singapore 123456
Cashier:A
10.00
2 Tea 10.00
1 Salad
20.00
Sub-Total
2.00
10% Svc Charge
7% GST 1.54
23.54
12:34 TOTAL
23.54
VISA
Little Garden`;
const singapore = { ...p, currency: "SGD" };
assert.equal(countedSale(singapore, sg)?.items.length, 4);
assert.equal(countedSale(singapore, sg.replace("7%", "9%")), null);
const ca = `Hill Cafe
Vancouver BC V6B 1A1
Guests:1
1 Soup
10.00
Sub Total:
10.00
Dining GST 0.50
Total Due: 10.50
123456789RT0001`;
assert.equal(countedSale(p, ca)?.currency, "CAD");
assert.equal(countedSale(p, ca.replace("RT0001", "")), null);
const taxes = {
  ...p,
  total: "5.25",
  items: [
    { description: "Tea", amount: "5.00" },
    { description: "Tax", amount: "0.25" },
  ],
};
const detail = "Subtotal 5.00\nTaxes: 0.25\nTotal 5.25";
assert.equal(
  retainTaxLabel(taxes, detail, detail + "\nCash").items[1].description,
  "Taxes",
);
assert.equal(
  retainTaxLabel(taxes, detail, detail.replace("Taxes", "Food")),
  taxes,
);
const french =
  "Petit Cafe\n75001 PARIS\nDate : 04/06/2020 12:34\nTVA\nTTC EUR 5,25";
const fr = { ...taxes, currency: "EUR", billDate: "2020-04-06" };
const visual = {
  merchant_raw: "Petit Cafe",
  total: 5.25,
  transaction_date: "2020-04-06",
};
assert.equal(
  frenchSaleDay(fr, french, french + "\nMerci", visual).billDate?.slice(0, 10),
  "2020-06-04",
);
assert.equal(
  frenchSaleDay(fr, french, french.replace("04/06", "06/04"), visual),
  fr,
);
const proof = {
  merchant_raw: p.merchantName,
  total: 3.12,
  transaction_date: "2024-04-05",
  line_items: result?.items,
};
assert.equal(
  retainCountedEvidence(p, shelf, shelf + "\nThanks", proof).items.length,
  2,
);
assert.equal(
  retainCountedEvidence(p, shelf, shelf + "\nThanks", {
    ...proof,
    total: 3.22,
  }),
  p,
);
assert.equal(
  pairedCountedSale(p, shelf, shelf.replace("123456789012", "323456789012")),
  null,
);
console.log("Receipt review evidence passed");

import { retainRegionalPrint } from "../lib/receipt-counted-sale";
const genericFees = {
  ...singapore,
  total: "23.54",
  items: [
    { description: "Tea", amount: "10.00" },
    { description: "Salad", amount: "10.00" },
  ],
  tax: "1.54",
  serviceCharge: "2.00",
};
assert.equal(
  retainRegionalPrint(genericFees, sg, sg + "\nThank you").items[2].description,
  "10% Svc Charge",
);
assert.equal(
  retainRegionalPrint(genericFees, sg.replace("7% GST", "Other"), sg),
  genericFees,
);
const shop = { ...taxes, merchantName: "Contest rules" };
const canadian =
  "Corner Market\nStore #27\nOntario\nGST/HST 123456789 RT 0001\n5.25";
const merchant = {
  currency: "CAD",
  merchant_raw: "Corner Market",
  total: 5.25,
};
assert.equal(
  retainRegionalPrint(shop, canadian, canadian, merchant).merchantName,
  "Corner Market",
);
assert.equal(
  retainRegionalPrint(shop, canadian, canadian, { ...merchant, total: 1 }),
  shop,
);
assert.equal(
  retainRegionalPrint(
    { ...shop, currencyMentions: ["USD"] },
    canadian,
    canadian,
    merchant,
  ).currency,
  "USD",
);
import { registerTimestamp } from "../lib/receipt-counted-sale";
const offer = "04/05/2020 07:00 PM EXPIRES 05/05/20\nCA TAX 7.5%";
assert.equal(
  registerTimestamp(blank, offer, offer + "\nCash").billDate?.slice(0, 10),
  "2020-04-05",
);
assert.equal(
  registerTimestamp(blank, offer, offer.replace("04/05", "05/04")),
  blank,
);
assert.equal(registerTimestamp(p, offer, offer), p);
const size = `Market Square
Trans Type: 10 Sale
How Paid: 20 Cash
SKU Description SP Size Width Qty Amount
A-100 Runner 9 20.00
Tax 1.00
Total $ 21.00
Amount Paid 30.00
Change $ 9.00
No exchange/refund without receipt`;
assert.equal(pairedCountedSale(p, size, size + "\nThanks")?.total, "21.00");
assert.equal(pairedCountedSale(p, size, size + "\nRefund 21.00"), null);
assert.equal(pairedCountedSale(p, size, size.replace("A-100", "B-200")), null);
import { guardVisualPayable } from "../lib/receipt-counted-sale";
const unsupported = { ...p, total: "30.02" };
const guess = { total: 30.02 };
const guarded = guardVisualPayable(
  unsupported,
  p,
  "Cash 130.02",
  "unreadable",
  guess,
);
assert.equal(guarded.total, null);
assert.equal(guarded.invoiceSuggestion?.total, "30.02");
assert.equal(guarded.requiresReview, true);
assert.equal(
  guardVisualPayable(unsupported, p, "", "Total 30,02", guess),
  unsupported,
);
assert.equal(
  guardVisualPayable(unsupported, unsupported, "", "", guess),
  unsupported,
);
