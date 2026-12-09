import assert from "node:assert/strict";
import { parseReceiptPhotoText } from "../lib/split-bill";
const p = {
  ...parseReceiptPhotoText("", "USD"),
  currency: "USD",
  currencyWarning: null,
};

import { registerProof } from "../lib/receipt-register-proof";
const grocery = `Market
market.com
GROCERY
123456 ROAST
was 5.00 now 3.50 F
987654 PEAS
2 @.75 1.50 F
123456 ROAST 3.50 F
TOTAL
TOTAL TAX .00
TOTAL 8.50
PAYMENTS
CARD TENDER 8.50
BAL 12.00
NUMBER OF ITEMS 3`;
const base = {
  ...p,
  total: null,
  items: [],
  discount: null,
  tip: null,
  rounding: null,
  serviceCharge: null,
};
assert.deepEqual(
  registerProof(base, grocery)?.items.map((i) => i.description),
  ["ROAST", "PEAS", "ROAST"],
);
for (const bad of ["TENDER 8.49", "ITEMS 4", "2 @.76"]) {
  const key = bad.startsWith("TENDER")
    ? "TENDER 8.50"
    : bad.startsWith("ITEMS")
      ? "ITEMS 3"
      : "2 @.75";
  assert.equal(registerProof(base, grocery.replace(key, bad)), null);
}
const options = `Cafe#12 Phone 123-456
Qty Size Item
1 Sandwich 3.00
-Toasted
1 Coffee 2.00
Sub Total 5.00
Taxable Amount 5.00
Sales Tax (5%) 0.25
Total (Take Out) 5.25
Credit Card 5.25`;
assert.equal(registerProof(base, options)?.items.length, 3);
assert.equal(registerProof(base, options.replace("5%", "6%")), null);
assert.equal(
  registerProof(base, options.replace("-Toasted", "-Extras 1.00")),
  null,
);
const service = `Tea
£3,50
Cake
£6.50
2 Item(s)
£10.00
12.5% Service Charge @ 12.5%
£1.25
Amount Due
£11.25`;
const gb = { ...base, currency: "GBP" };
assert.equal(registerProof(gb, service)?.items[2].amount, "1.25");
assert.equal(registerProof(gb, service.replace("2 Item", "3 Item")), null);
assert.equal(registerProof({ ...gb, total: "18.00" }, service), null);
assert.equal(registerProof(gb, service + "\nRefund"), null);
import { inferReceiptLocationCurrency as locate } from "../lib/receipt-currency-evidence";
assert.equal(locate("London W1A 1AA\nVAT: 4.00")?.currency, "GBP");
assert.equal(locate("Toronto, ON\nHST")?.currency, "CAD");
assert.equal(locate("London W1A 1AA\nVAT\nToronto, ON\nHST"), null);
assert.equal(locate("London Tea\n3.00"), null);

import {
  offsetPriceColumn,
  datedGuestCheck,
} from "../lib/receipt-register-proof";
const box = (
  text: string,
  x: number,
  y: number,
): import("../../shared/device-text-evidence").OpticalTextLine => ({
  text,
  box: [x, y, x + 0.08, y + 0.02],
});
const columns = [
  box("Tea", 0.1, 0.2),
  box("Coffee", 0.1, 0.3),
  box("Tea", 0.1, 0.4),
  box("£2.00", 0.6, 0.3),
  box("£3.00", 0.6, 0.4),
  box("£2.00", 0.6, 0.5),
  box("3 Items", 0.3, 0.7),
  box("Total", 0.3, 0.8),
  box("£7.00", 0.6, 0.9),
];
const text = columns.map((l) => l.text).join("\n");
assert.deepEqual(
  offsetPriceColumn(gb, text, columns)?.items.map((i) => i.amount),
  ["2.00", "3.00", "2.00"],
);
assert.equal(offsetPriceColumn(gb, text, columns.slice(1)), null);
assert.equal(
  offsetPriceColumn(gb, text, [...columns, box("Extras", 0.1, 0.28)]),
  null,
);
const guest =
  "Town Cafe\n1 Main St\nDallas TX 75201\nServer: A 10/7/2023 6:30 PM";
assert.equal(
  datedGuestCheck({ ...base, billDate: null }, guest).billDate?.slice(0, 10),
  "2023-10-07",
);
assert.equal(
  datedGuestCheck({ ...base, billDate: null }, guest + "\n10/8/2023").billDate,
  null,
);
const ext =
  "Soup\nQty Product Price Sum\n2x Soup 3.00 6.00\nSubtotal $6.00\n$0.78\nHST\nTOTAL S6.78";
assert.equal(registerProof({ ...base, currency: "CAD" }, ext)?.total, "6.78");
assert.equal(
  registerProof({ ...base, currency: "CAD" }, ext.replace("2x", "3x")),
  null,
);
const gst =
  "1 x Rice\n$6.90\n1x Soup\n$6.90\nGrand Total s13.80\n(7% GST : $0.90)";
assert.equal(registerProof({ ...base, currency: "SGD" }, gst)?.items.length, 2);
assert.equal(
  registerProof({ ...base, currency: "SGD" }, gst.replace("0.90", "1.90")),
  null,
);
const tax =
  "2x\n@1.50\nBread\n$3.00T1\nMilk $2.00T1\nSUBTOTAL $5.00\nTAX1 $0.50\nTOTAL-TAX $0.50\nTOTAL $5.50\nCASH $10.00\nCHANGE $4.50";
assert.equal(registerProof(base, tax)?.items.length, 3);
assert.equal(registerProof(base, tax.replace("4.50", "4.00")), null);
import { inclusiveCashProof } from "../lib/receipt-register-proof";
const cash =
  "Books\nPaper 4.00 T\nPen 1.00 T\nTotal RM Incl. of GST 5.00\nCash -10.00\nCHANGE 5.00\nGST Summary 4.72 0.28";
const visual = {
  currency: "MYR",
  total: 5,
  tax: 0.28,
  line_items: [
    { description: "Paper", amount: 4 },
    { description: "Pen", amount: 1 },
  ],
};
const my = { ...base, total: "5.00", currency: "MYR" };
assert.equal(inclusiveCashProof(my, cash, visual)?.items.length, 2);
assert.equal(inclusiveCashProof(my, cash, visual)?.tax, null);
assert.equal(
  inclusiveCashProof(my, cash.replace("CHANGE 5", "CHANGE 4"), visual),
  null,
);
assert.equal(inclusiveCashProof(my, cash, { ...visual, tax: 0.32 }), null);
assert.equal(
  inclusiveCashProof(my, cash, {
    ...visual,
    line_items: [{ description: "Paper", amount: 5 }],
  }),
  null,
);

import {
  corroborateSpelling,
  needsSpellingView,
} from "../lib/receipt-detail-spelling";
import { encodeLocalReceiptOcr } from "../lib/local-receipt-ocr-envelope";
const opticalLines = [
  { ...box("Coffea Bar", 0.1, 0.1), confidence: 0.7 },
  box("Coffee", 0.1, 0.3),
];
const weak = {
  ...base,
  merchantName: "Coffea Bar",
  total: "2.00",
  items: [{ description: "Coffee", amount: "2.00" }],
  receiptText: encodeLocalReceiptOcr({
    engine: "google_mlkit",
    text: "Coffea Bar\nCoffee 2.00",
    opticalLines,
  }),
};
assert.equal(needsSpellingView(weak), true);
const stronger = { ...box("Coffee Bar", 0.1, 0.1), confidence: 0.9 };
assert.equal(corroborateSpelling(weak, [stronger]).merchantName, "Coffee Bar");
assert.equal(
  corroborateSpelling(weak, [{ ...stronger, confidence: 0.6 }]),
  weak,
);
assert.equal(
  corroborateSpelling(weak, [{ ...stronger, text: "Coffee Shop" }]),
  weak,
);
assert.equal(corroborateSpelling(weak, [stronger, stronger]), weak);
assert.equal(registerProof(base, grocery + "\nAmount Due 9.99"), null);
import { receiptHeading } from "../lib/receipt-printed-context";
import { corroboratedSummary } from "../lib/receipt-register-proof";
assert.equal(
  receiptHeading("AVDA MAIN", "COMANDA\nCAFE CENTRAL\nB-12345678\nAVDA MAIN"),
  "CAFE CENTRAL",
);
assert.equal(
  receiptHeading("CAFE CENTRAL", "COMANDA\nCAFE CENTRAL"),
  "CAFE CENTRAL",
);
assert.equal(locate("Toronto,ON\nHST")?.currency, "CAD");
const french =
  "MARCHE 121 MONTREAL\nMONTREAL QC\nVENTE\n1 LIVRE 123\n123456789012 10.00\nSOMME PARTIELLE 10.00\n123456 5% TPS\n234567 8%TVQ 80\nTOTAL .30\nCOMPTANT 20.00\nMONNAIE 8.70";
const cad = { ...base, currency: "CAD" };
assert.equal(registerProof(cad, french)?.total, "11.30");
assert.equal(registerProof(cad, french.replace("TVQ 80", "TVQ 70")), null);
assert.equal(
  registerProof(cad, french.replace("TOTAL .30", "TOTAL 9.30")),
  null,
);
const kitchen =
  "Table: 8\nSoup 2.00\n> No onions\nBread 1.00\nSUB TOTAL: 3.00\nAMOUNT DUE: $3.00";
assert.equal(corroboratedSummary(base, kitchen, "Total 3.00").items.length, 2);
assert.equal(corroboratedSummary(base, kitchen, "Total 4.00"), base);
assert.equal(
  corroboratedSummary(
    base,
    kitchen.replace("> No onions", "Missing price"),
    "Total 3.00",
  ),
  base,
);
assert.equal(registerProof(base, grocery)?.items[1].quantity, 2);
assert.equal(registerProof(base, grocery)?.items[1].unitPrice, "0.75");
assert.equal(
  registerProof({ ...base, currency: "CAD" }, ext)?.items[0].quantity,
  2,
);
import { trimMerchantAddress } from "../lib/receipt-printed-context";
const hotel = {
  ...base,
  merchantName: "Market Cafe\nHotel\n100 Main Street\nDallas TX 75201",
};
assert.equal(
  trimMerchantAddress(hotel, "Market Cafe\nHotel").merchantName,
  "Market Cafe",
);
assert.equal(trimMerchantAddress(hotel, "Hotel"), hotel);
import {
  shiftedTender,
  sameTenderAcrossViews,
} from "../lib/receipt-register-proof";
const tilted = [
  box("Town Cafe", 0.1, 0.01),
  box("Tea", 0.1, 0.1),
  box("2.00", 0.7, 0.12),
  box("Pie", 0.1, 0.16),
  box("3.00", 0.7, 0.18),
  box("5.00", 0.7, 0.24),
  box("TAX 10%", 0.1, 0.28),
  box("0.50", 0.7, 0.3),
  box("Amount Due", 0.1, 0.34),
  box("5.50", 0.7, 0.36),
  box("Cash Tender", 0.1, 0.4),
  box("$5.50", 0.7, 0.42),
  box("Change", 0.1, 0.46),
  box("$.00", 0.7, 0.48),
];
const shifted = shiftedTender(
  { ...base, merchantName: "Town Cafe", billDate: "2024-01-01" },
  tilted,
);
assert.ok(shifted);
assert.equal(shifted.total, "5.50");
assert.equal(sameTenderAcrossViews(shifted, tilted, tilted), true);
assert.equal(
  sameTenderAcrossViews(
    shifted,
    tilted,
    tilted.filter((l) => l.text !== "Pie"),
  ),
  false,
);
assert.equal(
  shiftedTender(
    base,
    tilted.map((l) => (l.text === "$.00" ? { ...l, text: "$.10" } : l)),
  ),
  null,
);
assert.equal(shiftedTender(base, [...tilted, box("Cake", 0.1, 0.1)]), null);
const branch={...cad,merchantName:"MARKET 118 TORONTO"};
assert.equal(trimMerchantAddress(branch,"MARKET 118 TORONTO\nTORONTO ON").merchantName,"MARKET");
assert.equal(trimMerchantAddress(branch,"MARKET 118 TORONTO"),branch);
