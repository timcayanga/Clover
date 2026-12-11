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
const branch = { ...cad, merchantName: "MARKET 118 TORONTO" };
assert.equal(
  trimMerchantAddress(branch, "MARKET 118 TORONTO\nTORONTO ON").merchantName,
  "MARKET",
);
assert.equal(trimMerchantAddress(branch, "MARKET 118 TORONTO"), branch);

import {
  sectionTable,
  repeatedColumnWord,
  needsColumnSpelling,
  bulletCandidate,
} from "../lib/receipt-section-table";
import type { OpticalTextLine } from "../../shared/device-text-evidence";
{
  const blank = {
    ...p,
    total: null,
    billDate: null,
    items: [],
    merchantName: "Your local store",
  };
  const copy =
    "Market\nYour local store:\n12/21/2020 08:10 AM\nHEALT\nH RECEIPT\n123456789 BAND\nAID $4.00 +\nTAX $0.20\nHEALTH IT\nEM TOTAL $4.20\nFSA/HRA";
  const h = sectionTable(blank, copy, []);
  assert.equal(h?.merchantName, "Market");
  assert.equal(h?.billDate?.slice(0, 10), "2020-12-21");
  assert.equal(h?.items[0].description, "BAND AID");
  assert.equal(h?.total, "4.20");
  assert.ok(h?.requiresReview);
  assert.equal(sectionTable(blank, copy.replace("4.20", "4.21"), []), null);
  assert.equal(sectionTable({ ...blank, total: "8.20" }, copy, []), null);
  assert.equal(sectionTable(blank, "REFUND\n" + copy, []), null);
  const line = (text: string, x: number, y: number): OpticalTextLine => ({
    text,
    box: [x, y, x + 0.12, y + 0.04],
    confidence: 0.75,
  });
  const lines = [
    line("1,00", 0.5, 0.3),
    line("1,00", 0.5, 0.4),
    line("2,00€", 0.8, 0.29),
    line("3,00 €", 0.8, 0.39),
    line("TOMATO RED", 0.1, 0.3),
    line("SALAD", 0.1, 0.34),
    line("TOMATO GREEN", 0.1, 0.4),
  ];
  const text =
    "CAJA 1 04/02/2021 12:30\nCantidad\nDescripción\nImporte\nN°.de Artículos: 2\nTotal : 5,00 €";
  const euro = { ...blank, currency: "EUR" };
  const table = sectionTable(euro, text, lines);
  assert.equal(table?.billDate?.slice(0, 10), "2021-02-04");
  assert.deepEqual(
    table?.items.map((i) => i.description),
    ["TOMATO RED SALAD", "TOMATO GREEN"],
  );
  assert.equal(sectionTable(euro, text, lines.slice(1)), null);
  assert.equal(sectionTable(euro, text.replace("5,00", "5,20"), lines), null);
  assert.equal(
    sectionTable({ ...euro, participants: ["A"] }, text, lines),
    null,
  );
  const damaged = [
    line("TOMATO RED", 0.1, 0.3),
    line("TOMATO GREEN", 0.1, 0.4),
  ];
  const raw = [
    line("TOMATO".replace("M", "N") + " RED", 0.1, 0.3),
    line("TOMATO".replace("T", "F") + " GREEN", 0.1, 0.4),
  ];
  const bill = {
    ...table!,
    items: raw.map((i) => ({ description: i.text, amount: "2.50" })),
  };
  assert.ok(needsColumnSpelling(bill, text));
  assert.deepEqual(
    repeatedColumnWord(bill, raw, damaged)?.items.map((i) => i.description),
    damaged.map((i) => i.text),
  );
  assert.equal(repeatedColumnWord(bill, raw, damaged.slice(1)), null);
  const signed = { ...blank, currency: "GBP", itemAmountsNeedReview: true };
  const dots = "1 Tea •2.00\n1 Soup •4.00\nTOTAL -6.00";
  assert.equal(bulletCandidate(signed, dots), "6.00");
  assert.equal(bulletCandidate(signed, "REFUND\n" + dots), null);
  assert.equal(bulletCandidate(signed, dots.replaceAll("•", "")), null);
}

import {
  countedInclusiveCash,
  merchantDomain,
  pairedTender,
  pairedKitchen,
} from "../lib/receipt-section-table";
import { readPrintedReceiptCurrency } from "../lib/receipt-currency-evidence";
{
  const blank = { ...p, total: null, items: [], itemAmountsNeedReview: true };
  const cash = "CASH 20.00\nTotal: 14.30\nChange Due 5.10";
  assert.equal(
    pairedTender(
      { ...blank, total: "14.30" },
      cash,
      cash.replace("14.30", "14.90"),
    )?.total,
    "14.90",
  );
  assert.equal(pairedTender(blank, cash, cash), null);
  assert.equal(
    pairedTender(blank, cash, "REFUND\n" + cash.replace("14.30", "14.90")),
    null,
  );
  const grocery = "TOTAL TAX\n45.50\nCARD TENDER 45 50\nCASH CHANGE 00";
  const detail = "SUBTOTAL 45.50\nTOTAL TAX .00\n45.50\nCARD TENDER 45.50";
  assert.equal(pairedTender(blank, grocery, detail)?.total, "45.50");
  assert.equal(
    pairedTender(blank, grocery, detail.replace(".00", ".10")),
    null,
  );
  assert.equal(readPrintedReceiptCurrency("acct:xxx2KGS"), null);
  assert.equal(readPrintedReceiptCurrency("TOTAL KGS 40.00")?.currency, "KGS");
  const banner = { ...blank, merchantName: "MasterCard accepted" };
  assert.equal(
    merchantDomain(banner, "-Cafe Bay\nGST (RM)\ninfo@cafebay.com.my")
      .merchantName,
    "Cafe Bay",
  );
  assert.equal(
    merchantDomain(banner, "Cafe Bay\nGST (RM)\ninfo@other.com.my"),
    banner,
  );
  const market = { ...blank, currency: "MYR", total: "8.50" };
  const receipt =
    "Description Amount\nPaper\n2pc @ 3.00 6.00 T\nPen 2.30 T\nTotal RM Incl. of GST 8.50\nCash -10.00\nCHANGE 1.70\nItem Count 3\nGST Summary Amount (RM) Tax (RM)\nT@ 6% 7.83 0.47\nTotal Savings 0.00";
  const corrected = countedInclusiveCash(market, receipt);
  assert.equal(corrected?.total, "8.30");
  assert.ok(corrected?.requiresReview);
  assert.equal(corrected?.items[0].quantity, 2);
  for (const bad of [
    receipt.replace("1.70", "1.50"),
    receipt.replace("7.83", "7.84"),
    receipt.replace("Count 3", "Count 4"),
    "VOID\n" + receipt,
  ])
    assert.equal(countedInclusiveCash(market, bad), null);
  const line = (text: string, x: number, y: number): OpticalTextLine => ({
    text,
    box: [x, y, x + 0.1, y + 0.02],
  });
  const menu = "Table: 2\n> No ice\nAMOUNT DUE:";
  const rows = [
    line("Table: 2", 0.1, 0.1),
    line("1 Soup", 0.1, 0.2),
    line("> No salt", 0.1, 0.24),
    line("1 Rice", 0.1, 0.3),
    line("1 Tea", 0.1, 0.4),
    line("3.20", 0.7, 0.18),
    line("1.00", 0.7, 0.28),
    line("2.00", 0.7, 0.38),
    line("SUB TOTAL:", 0.1, 0.5),
    line("AMOUNT DUE:", 0.1, 0.6),
    line("$6.20", 0.7, 0.58),
  ];
  assert.deepEqual(
    pairedKitchen(blank, menu, rows, rows)?.items.map((i) => i.description),
    ["Soup", "Rice", "Tea"],
  );
  assert.equal(
    pairedKitchen(
      blank,
      menu,
      rows,
      rows.filter((l) => l.text !== "Tea" && l.text !== "1 Tea"),
    ),
    null,
  );
  assert.equal(
    pairedKitchen(
      blank,
      menu,
      rows,
      rows.filter((l) => l.text !== "1.00"),
    ),
    null,
  );
}
{
  const menu =
    "Table: 3\n2 Soup 8.00\nLunch Menu (8.00)\n1 Tea 2.00\nLunch Menu (2.00)\nSUB TOTAL: 10.00\nTax 1: 1.00\nTOTAL: 11.00\n15% Gratuity = $1.50";
  const blank = { ...p, total: null, items: [] };
  const parsed = sectionTable(blank, menu, []);
  assert.equal(parsed?.items.length, 2);
  assert.equal(parsed?.items[0].amount, "8.00");
  assert.equal(parsed?.items[0].quantity, 2);
  assert.equal(parsed?.total, "11.00");
  assert.ok(parsed?.requiresReview);
  assert.equal(sectionTable(blank, menu.replace("(8.00)", "(7.00)"), []), null);
  assert.equal(sectionTable(blank, menu.replace("11.00", "12.00"), []), null);
}
import { reconcileInvoiceHeader } from "../lib/receipt-section-table";
{
  const receipt =
    "info@marketplace.de\n13. 06. 2020 11:02:48\n2 x Soup 3,00 6,00\n1 x Tea 1,50\nRechnungsbetrag EUR 7,50\nBar gegeben 10,00\nRückgeld 2,50";
  const phone = {
    ...p,
    merchantName: "Marketplace",
    currency: "EUR",
    billDate: "2020-06-13",
    total: null,
    items: [],
  };
  const parsed = sectionTable(phone, receipt, [])!;
  assert.equal(parsed.total, "7.50");
  assert.equal(parsed.items.length, 2);
  assert.equal(sectionTable(phone, receipt.replace("2,50", "2,70"), []), null);
  const server = {
    ...parsed,
    billDate: "2020-05-13",
    merchantName: "Markatplace",
  };
  const merged = reconcileInvoiceHeader(server, parsed, receipt);
  assert.equal(merged.billDate?.slice(0, 10), "2020-05-13");
  assert.ok(merged.disputedSaleDate);
  assert.equal(merged.merchantName, "Marketplace");
  assert.equal(merged.items, server.items);
  assert.equal(
    reconcileInvoiceHeader(server, { ...parsed, total: "9.50" }, receipt),
    server,
  );
}

import { createHash } from "node:crypto";
import { deviceBillRead } from "../lib/receipt-progressive.server";
{
  const bytes = Buffer.from("synthetic section receipt");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const read = (total: string) => {
    const text = [
      "City Market",
      "Better everyday",
      "12/21/2020 08:10 PM",
      "HEALT",
      "H RECEIPT",
      "123456789 BAND",
      "AID $4.00 +",
      "TAX $0.20",
      "HEALTH IT",
      "EM TOTAL $" + total,
      "FSA/HRA plans",
    ].join("\n");
    return {
      sha256,
      primary: {
        version: 1,
        source: "google_mlkit",
        pagesRead: 1,
        totalPages: 1,
        complete: true,
        durationMs: 100,
        text,
        opticalLines: text.split("\n").map((text, i) => ({
          text,
          confidence: 0.9,
          box: [0.1, 0.04 + i * 0.06, 0.8, 0.08 + i * 0.06],
        })),
      },
    };
  };
  const result = deviceBillRead(read("4.20"), "USD", bytes)?.verified;
  assert.equal(result?.total, "4.20");
  assert.equal(result?.items[0].description, "BAND AID");
  assert.ok(result?.requiresReview);
  assert.ok(result?.itemAmountsNeedReview);
  assert.equal(
    deviceBillRead(read("4.20"), "USD", Buffer.from("different bytes")),
    null,
  );
  assert.ok(!deviceBillRead(read("4.21"), "USD", bytes)?.verified);
}
import {
  tradingHeading,
  corroborateHeading,
} from "../lib/receipt-section-table";
{
  const text = "Har bour &\nKitchen\nService included";
  const shop = tradingHeading({ ...p, merchantName: "Service included" }, text);
  assert.equal(shop.merchantName, "Har bour & Kitchen");
  assert.equal(
    corroborateHeading(shop, text, "Harbour &\nKitchen")?.merchantName,
    "Harbour & Kitchen",
  );
  assert.equal(corroborateHeading(shop, text, "Harbor &\nKitchen"), null);
  const legal = { ...p, merchantName: "Dining Co Sdn Bhd" };
  assert.equal(
    tradingHeading(legal, "Park Gri11\nDining Co Sdn Bhd").merchantName,
    "Park Grill",
  );
  assert.equal(tradingHeading(legal, "Welcome\nDining Co Sdn Bhd"), legal);
}

{
  const bytes = Buffer.from("sample ride receipt");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const rows = [
    "City Rides",
    "19 August 2024",
    "Total EGP 35.00",
    "Trip fare EGP 30.00",
    "Subtotal EGP 30.00",
    "Airport fee EGP 5.00",
    "Payments",
    "Mastercard 1234",
    "EGP 35.00",
    "19/08/2024 13:54",
  ];
  function read(lines: string[]) {
    const boxes = lines.map((text, i) => ({
      text,
      confidence: 0.98,
      box: [0.1, 0.05 + i * 0.06, 0.8, 0.085 + i * 0.06],
    }));
    return deviceBillRead(
      {
        sha256,
        primary: {
          version: 1,
          source: "google_mlkit",
          pagesRead: 1,
          totalPages: 1,
          complete: true,
          durationMs: 160,
          text: lines.join("\n"),
          opticalLines: boxes,
          wordRows: boxes,
        },
      },
      "USD",
      bytes,
    );
  }
  const verified = read(rows)?.verified;
  assert.equal(verified?.total, "35.00");
  assert.deepEqual(
    verified?.items.map((item) => item.amount),
    ["30.00", "5.00"],
  );
  assert.equal(verified?.requiresReview, true);
  assert.ok(
    !read(rows.map((row) => (row === "EGP 35.00" ? "EGP 34.00" : row)))
      ?.verified,
  );
  assert.ok(!read([...rows, "Unpaid"])?.verified);
  const datedRide = [
    "City Rides August 19, 2024", "Here's your receipt for your ride,",
    ...rows.slice(2).map(row => row.replace("Trip fare", "Trijp fare"))
  ];
  assert.equal(read(datedRide)?.verified?.total, "35.00");
  assert.ok(!read(datedRide.map(row => row.replace("19/08/2024", "20/08/2024")))?.verified);
  const register = [
    "XCEDAR", "FOOD 5TORÉS", "Sales Receipt", "Date: 23/712023 Time: 9:17:39 A",
    "Description Price aty Total", "Green Tea LE7.00 1 LE7.00*", "Spring Water LE7.00 1 LE7.00",
    "Total Amount LE14.00", "Net Amount LE14.00", "Cash(Egypt) Tendered LE100.00",
    "Change Cash(Egypt) LE86.00", "Thank you for shopping", "Cedar Market"
  ];
  assert.equal(read(register)?.verified?.total, "14.00");
  assert.ok(!read(register.map(row => row.replace("Cedar Market", "Other Market")))?.verified);
  assert.ok(!read(register.map(row => row.replace("LE86.00", "LE85.00")))?.verified);

}
