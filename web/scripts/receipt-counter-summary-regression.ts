import assert from "node:assert/strict";
import { parseReceiptPhotoText } from "../lib/split-bill";
import { encodeLocalReceiptOcr } from "../lib/local-receipt-ocr-envelope";
import { counterSummary, pairedCounter } from "../lib/receipt-counter-summary";
const sample = (text: string) => ({
  ...parseReceiptPhotoText("", "USD"),
  merchantName: "North Hotel",
  billDate: "2025-01-02T00:00:00.000Z",
  currency: "USD",
  currencyWarning: null,
  requiresReview: true,
  receiptText: encodeLocalReceiptOcr({ text }),
});
const tea = `Garden Cafe
North Hotel
CHK 87321
1/2/2025 8:04 AM
1 Tea 3.00
1 Tea 3.00
Food $6.00
$0.48
*Tax
Tota1 Paid $6.48
Visa`;
const p = sample(tea),
  r = counterSummary(p);
assert.equal(r.receiptText, p.receiptText);
assert.equal(r.merchantName, "Garden Cafe");
assert.equal(r.total, "6.48");
assert.deepEqual(
  r.items.map((i) => i.description),
  ["Tea", "Tea"],
);
assert.equal(r.tax, "0.48");
assert.ok(r.requiresReview && r.itemAmountsNeedReview && r.confidence <= 50);
for (const row of [
  { ...p, total: "7.48" },
  { ...p, disputedSaleDate: true },
  { ...p, currencyWarning: "Conflict" },
  sample(tea.replace("6.48", "6.49")),
  sample(tea + "\nTotal 7.48"),
  sample("Refund\n" + tea),
  sample(tea + "\nPayment status: unpaid"),
  sample(tea.replace("1 Tea", "2 Tea")),
  sample(tea.replace("0.48", "0.47")),
])
  assert.strictEqual(counterSummary(row), row);
const retail = `Qty Price Total
Description
123456
1 4.00 4.00
Beans
234567 1.500
2.00 3.00
Apples
Subtotal
7.00
Tax
0.70
Total
7.70`;
assert.equal(counterSummary(sample(retail)).total, "7.70");
assert.equal(
  counterSummary(sample(retail.replace("1.500", "1.600"))).total,
  null,
);
const euro = `P.IVA 12345678901
EURO
3 X 1,50
ACQUA 4,50
TOTALE EURO 4,5
CONTANTI
4,50
02/01/25 11:30`;
const it = counterSummary(sample(euro));
assert.equal(it.currency, "EUR");
assert.equal(it.items[0].quantity, 3);
assert.equal(it.total, "4.50");
assert.equal(counterSummary(sample(euro.replace("3 X", "2 X"))).total, null);
assert.equal(
  counterSummary(sample(euro.replace("02/01", "31/02"))).total,
  null,
);
const store = `Sales
1234567 2 £4.00
Pen
1234568 1 £2.00
Pad
TOTAL
SUB TOTAL £5.00
VAT £1.00
TOTAL £6.00
TENDER
Card £6.00`;
const vat = counterSummary({ ...sample(store), currency: "GBP", tax: "1.00" });
assert.equal(vat.total, "6.00");
assert.equal(vat.tax, null);
assert.equal(vat.items[0].amount, "4.00");
const dining = `Harbor
Restaurant
12 East Road
Singapore 123456
Date: 23-01-25 18:04
Cashier: Sam
2 Tea 4.00
Soup 6.00
Sub-Total 10.00
7% GST 0.70
Round Adjust 0.02
18:05 TOTAL 10.72`;
const sg = { ...sample(dining), currency: "SGD", billDate: null };
assert.equal(pairedCounter(sg, dining, dining)?.total, "10.72");
assert.equal(
  pairedCounter(sg, dining, dining.replace("Soup 6", "Soup 7")),
  null,
);
assert.equal(pairedCounter(sg, dining, dining.replace("10.72", "10.73")), null);
console.log(
  "PASS repeated items, charged tax, inclusive VAT, quantities, local dates, conflicting evidence, review and raw preservation",
);

import { readPrintedReceiptCurrency } from "../lib/receipt-currency-evidence";
import { retainCheckedReview } from "../lib/receipt-checked-visual.server";
assert.equal(readPrintedReceiptCurrency("15% SVC 2.40"), null);
assert.equal(readPrintedReceiptCurrency("TOTAL SVC 12.40")?.kind, "printed");
const branded = { ...r, merchantName: "Garden Cafe" };
const merged = retainCheckedReview(
  branded,
  { ...r, merchantName: "Garen Cafe" },
  { total: 6.48 },
);
assert.equal(merged.merchantName, "Garden Cafe");
assert.equal(merged.requiresReview, true);
const unconfirmed = sample(tea + "\nInvoice\nPayment status: pending");
assert.strictEqual(counterSummary(unconfirmed), unconfirmed);
const repeated = sample(tea.replace("1 Tea 3.00", "1 Tea 2.00"));
assert.strictEqual(counterSummary(repeated), repeated);
const settled = { ...sample(tea), requiresReview: false };
assert.strictEqual(counterSummary(settled), settled);
