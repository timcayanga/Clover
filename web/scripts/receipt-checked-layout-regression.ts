import assert from "node:assert/strict";
import { parseReceiptPhotoText } from "../lib/split-bill";
import { encodeLocalReceiptOcr } from "../lib/local-receipt-ocr-envelope";
import {
  hasCheckedBreakdown,
  retainCheckedReview,
  cashDecimalEvidence,
  corroborateCheckedPrint,
} from "../lib/receipt-checked-visual.server";
import { checkedLayout } from "../lib/receipt-checked-layout";
import { pairedLayout } from "../lib/receipt-checked-detail";
import { editableReceiptItems } from "../../shared/split-bill-experience";
import { reconciledDeviceBill } from "../lib/receipt-progressive.server";
const base = {
  ...parseReceiptPhotoText("", "USD"),
  merchantName: "Harbor Coffee",
  currency: "USD",
  currencyWarning: null,
  billDate: "2025-05-02",
  total: null,
  items: [],
};
const ticket = `Harbor Coffee
Latte 3.50
Oat
Latte 3.50
Soy
Subtotal 7.00
Tax
0.42
Total 7.42
Credit Card 7.42`;
const make = (text: string) => ({
  ...base,
  receiptText: encodeLocalReceiptOcr({ text }),
});
const source = make(ticket),
  sale = checkedLayout(source);
assert.equal(sale.total, "7.42");
assert.deepEqual(
  editableReceiptItems(sale).map((i) => i.description),
  ["Latte Oat", "Latte Soy", "Tax"],
);
assert.ok(sale.requiresReview && sale.itemAmountsNeedReview);
assert.equal(source.total, null);
assert.equal(sale.receiptText, source.receiptText);
for (const x of [
  make(ticket + "\nVOID"),
  make(ticket.replace("0.42", "0.44")),
  make(ticket.replace("Card 7.42", "Card 8.42")),
  { ...source, total: "8.00" },
  { ...source, disputedSaleDate: true },
  { ...source, currencyWarning: "mixed" },
  { ...source, participants: ["Pat"] },
  { ...source, discount: "0.20" },
])
  assert.equal(checkedLayout(x), x);
const tip = checkedLayout(
  make(
    "Tea 4.00\nTotal 4.00\nOptional Gratuity 10% 0.40\nTotal 4.40\nBalance Due £4.40\nVAT Number 123456789",
  ),
);
assert.equal(tip.tip, "0.40");
assert.equal(tip.tax, null);
const single =
  "Store #ABC\nHarbor Kitchen\nOrder: 93\n6.00\n1 Lunch\nSalad\n6.00\nSubTotal\n0.60\nTAX\n6.60\nTotal";
assert.equal(pairedLayout(source, single, single)?.total, "6.60");
assert.equal(
  pairedLayout(source, single, single.replace("6.60", "9.60")),
  null,
);
const v = {
  merchant_raw: "Harbour Coffee",
  transaction_date: base.billDate,
  total: 7.42,
  confidence_score: 95,
  line_items: sale.items.map((i) => ({
    ...i,
    amount: Number(i.amount),
    confidence_score: 95,
  })),
};
assert.equal(
  corroborateCheckedPrint(sale, sale, v).merchantName,
  v.merchant_raw,
);
for (const other of [
  { ...v, total: 7.99 },
  { ...v, transaction_date: "2024-05-02" },
  { ...v, line_items: v.line_items.slice(1) },
  { ...v, merchant_raw: "Another Store" },
  { ...v, confidence_score: 20 },
])
  assert.equal(corroborateCheckedPrint(sale, sale, other), sale);
assert.equal(
  reconciledDeviceBill(
    { primary: sale, sha256: "a".repeat(64) },
    "USD",
    new Uint8Array([1]),
  ),
  null,
);

const vat = make(
  "Sales\nABC123 £3.60\nNotebook\nTOTAL\nSUB TOTAL\n£3.00\nVAT\n£0.60\nTOTAL\n£3.60\nTENDER\nCard\n£3.60",
);
const uk = checkedLayout({ ...vat, currency: "GBP" });
assert.equal(uk.total, "3.60");
assert.equal(uk.checkedLayout, "suggestion");
assert.equal(editableReceiptItems(uk).length, 1);
const receipt =
  "Paper Shop\nRefill\n3 PCS 1.99 0.00 5.97 SR\nSub Total(Inclusive GST) : 5.97\nRounding Adjustment: 0.03\nRounded Total (RM): 6.00\nCash 10.00\nCash Change 4.00";
const cash = checkedLayout({ ...make(receipt), currency: "MYR" });
assert.equal(cash.total, "6.00");
assert.equal(cash.items[0].quantity, 3);
assert.equal(
  editableReceiptItems(cash).reduce(
    (a, i) => a + Math.round(Number(i.amount) * 100),
    0,
  ),
  600,
);
for (const bad of [
  receipt.replace("3 PCS", "2 PCS"),
  receipt.replace("4.00", "3.99"),
  receipt.replace("0.03", "0.08"),
])
  assert.equal(checkedLayout(make(bad)).total, null);
const deadline =
  "Market\n1 TOWEL 5.00T\n1 ITEMS\nSUBTOTAL 5.00\nCA 8% TAX 0.40\nTOTAL 5.40\nRETURNS WITH RECEIPT THRU 06/01/2025\nMARCH 2, 2025\n9:31 AM";
const undated = { ...make(deadline), billDate: null };
assert.equal(pairedLayout(undated, deadline, deadline)?.billDate, "2025-03-02");
assert.equal(
  pairedLayout(undated, deadline, deadline.replace("MARCH", "APRIL")),
  null,
);
assert.equal(
  pairedLayout(
    undated,
    deadline.replace("MARCH 2", "FEBRUARY 31"),
    deadline.replace("MARCH 2", "FEBRUARY 31"),
  ),
  null,
);
assert.equal(
  pairedLayout({ ...undated, participants: ["Sam"] }, deadline, deadline),
  null,
);
const order =
  "Pizza Place\nHalifax, Nova Scotia\nInitial Order\n10.00\n1 Pizza\nExtra olives\n$10.00\nSUBTOTAL\nTx1 1 50\nTOTAL $11.50\nOrder Placed 08-Jul-2025";
const pizza = pairedLayout(undated, order.replace("11.50", "11 50"), order);
assert.equal(pizza?.items[0].description, "Pizza Extra olives");
assert.equal(pizza?.currency, "CAD");
assert.equal(
  pairedLayout(undated, order.replace("11.50", "11 50") + "\nUSD", order),
  null,
);

import { inferReceiptLocationCurrency } from "../lib/receipt-currency-evidence";
assert.equal(
  inferReceiptLocationCurrency("Cafe\nJLT Cluster X\nTel: 04 1234567")
    ?.currency,
  "AED",
);
assert.equal(inferReceiptLocationCurrency("Cafe\nJLT Cluster X"), null);
const cashText = "TOTAL 9.72\nCASH 10.00\nCHANGE\n28";
const clear = cashText.replace("\n28", "\n.28");
assert.ok(cashDecimalEvidence(cashText, clear, "9.72")?.includes("0.28"));
assert.equal(cashDecimalEvidence(cashText, cashText, "9.72"), null);
assert.equal(cashDecimalEvidence(cashText, clear, "9.71"), null);
assert.equal(cashDecimalEvidence(cashText + "\nVISA", clear, "9.72"), null);

const delivery = `North
North Supply
567890 R22 40.00
Steel tap
[DIRECT DELIVERY]
PO #: 19
SUBTOTAL: 40.00
TAX: 3.20
INVOICE 62 TOTAL: 43.20
VISA: 43.20`;
assert.equal(checkedLayout(make(delivery)).merchantName, "North");
assert.equal(
  checkedLayout(make(delivery.replace("VISA: 43.20", "VISA: 42.00"))).total,
  null,
);
const ex = `123456 2 2.00 25.00 3.00 *
- Paper
SUB-TOTAL (EX) 3.00
TOTAL TAX 0.18
ROUNDING 0.02
TOTAL 3.20
CASH 5.00
CHANGE 1.80`;
assert.equal(checkedLayout(make(ex)).items[0].quantity, 2);
assert.equal(checkedLayout(make(ex.replace("25.00", "35.00"))).total, null);
const bar = `8.00
Sparkling Tea
Citrus
8.00
SUBTOTAL:
Service Charge 10% 0.80
TOTAL: £8. 80
Sales-VAT
Prices inclusive of VAT
VAT: 123456789`;
assert.equal(
  checkedLayout({ ...make(bar), tax: "1234567.89" }).items[0].description,
  "Sparkling Tea Citrus",
);
assert.equal(checkedLayout({ ...make(bar), tax: "2.10" }).total, null);
const german = `Cafe
cafe-example.de
Rp.: 41
Coffee 2.50
Tea 2.50
MwSt Netto Steuer Brutto
4.67 0.33 5.00
Summe
5.00 EUR
BARZAHLUNG:`;
const mixed = {
  ...make(german),
  currency: "MIXED",
  currencyWarning: "Two codes",
  currencyMentions: ["EUR", "IDR"],
};
assert.equal(checkedLayout(mixed).currency, "EUR");
assert.equal(
  checkedLayout({
    ...mixed,
    receiptText: make(german + "\nIDR 65000").receiptText,
  }).currency,
  "MIXED",
);
const region = `Harbor Cafe
1 Soup $10.00
SUBTOTAL $10.00
10% Svr Chrg $1.00
8% GST $0.88
TOTAL $11.88`;
assert.equal(pairedLayout(undated, region, region)?.total, "11.88");
assert.equal(pairedLayout(undated, region, region.replace("8%", "9%")), null);
const stock = `Harbor
Example UK
A1B 2CD
Date: 19/05/2024
Time: 13:32
12345 1 22.00
Blue
Shirt
1 Unit(s) Subtotal: 22.00
20.000 % VAT: 3.67
RECEIPT TOTAL: 22.00
Tend: 22.00`;
assert.equal(pairedLayout(undated, stock, stock)?.currency, "GBP");
assert.equal(
  pairedLayout(
    undated,
    stock.replace("19/05", "31/02"),
    stock.replace("19/05", "31/02"),
  ),
  null,
);

const multi = checkedLayout({
  ...make(
    "Harbor Paper\n" +
      vat.receiptText
        .split("[[OCR_TEXT]]\n")[1]
        .replace("ABC123 £", "ABC123 2 £"),
  ),
  currency: "GBP",
});
assert.equal(multi.items[0].quantity, 2);
assert.equal(multi.items[0].amount, "3.60");
assert.equal(
  retainCheckedReview(sale, { ...sale, total: "99.00" }, v).total,
  sale.total,
);
assert.deepEqual(
  retainCheckedReview(sale, { ...sale, items: [] }, v).items,
  sale.items,
);
assert.equal(
  retainCheckedReview(sale, { ...sale, currency: "CAD" }, v).currency,
  sale.currency,
);
assert.ok(
  retainCheckedReview(sale, { ...sale, requiresReview: false }).requiresReview,
);
assert.ok(hasCheckedBreakdown(sale));
assert.ok(!hasCheckedBreakdown({ ...sale, items: [] }));
assert.ok(!hasCheckedBreakdown({ ...sale, total: "7.41" }));
console.log("Checked receipt layout regression passed");
