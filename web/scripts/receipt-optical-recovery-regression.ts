import assert from "node:assert/strict";
import { parseReceiptPhotoText } from "../lib/split-bill";
import {
  sidewaysRegister,
  weighedSale,
  needsDetailRead,
  recoverDetail,
} from "../lib/receipt-optical-recovery";
import type { OpticalTextLine } from "../../shared/device-text-evidence";
const p = {
  ...parseReceiptPhotoText("", "USD"),
  currency: "USD",
  currencyWarning: null,
  billDate: "2024-01-01T00:00:00.000Z",
};
function box(text: string, x: number, y = 0.5): OpticalTextLine {
  return { text, box: [x - 0.005, y - 0.045, x + 0.005, y + 0.045] };
}
const lines = [
  box("Market", 0.05),
  box("Tea 123456789012", 0.3, 0.7),
  box("Tea 123456789012", 0.35, 0.7),
  box("2.50 X", 0.3, 0.25),
  box("2.50 X", 0.35, 0.25),
  ...[
    "5.00",
    "0.50",
    "5.50",
    "5.50",
    "0.00",
    "EFT DEBIT",
    "# ITEMS SOLD 2",
    "CHANGE DUE",
    "5.50 TOTAL PURCHASE",
    "TAX 1 10.000 %",
    "TOTAL.",
    "City FL 12345",
  ].map((s, i) => box(s, 0.5 + i * 0.035)),
];
const rotated = sidewaysRegister(p, lines);
assert.equal(rotated?.total, "5.50");
assert.equal(rotated?.requiresReview, true);
assert.equal(rotated?.items.length, 3);
assert.equal(rotated?.items[0].description, rotated?.items[1].description);
for (const text of ["VOID", "4.50 TOTAL PURCHASE", "TAX 2 5%"])
  assert.equal(sidewaysRegister(p, [...lines, box(text, 0.94)]), null);
for (const text of ["0.00", "0.50", "Tea 123456789012", "2.50 X"])
  assert.equal(
    sidewaysRegister(
      p,
      lines.filter((l) => l.text !== text),
    ),
    null,
  );
assert.equal(sidewaysRegister({ ...p, currency: "CAD" }, lines), null);
assert.equal(sidewaysRegister({ ...p, total: "5.60" }, lines), null);
const scale = [
  "Farm",
  "www.farm.com",
  "New Jersey 07001",
  "1/1/2024",
  "123456789 Apples",
  "0.500 lb@ 4.00 2.00*",
  "Sub Total: 2.00",
  "Sales Tax 5.00% 0.10",
  "In Cash 2.10",
  "0.00",
  "Change",
].join("\n");
const sale = weighedSale(p, scale);
assert.equal(sale?.merchantName, "Farm");
assert.equal(sale?.total, "2.10");
assert.equal(sale?.items.length, 2);
for (const [from, to] of [
  ["0.500", "0.510"],
  ["2.10", "2.15"],
  ["1/1", "2/30"],
  ["Farm", "Refund"],
])
  assert.equal(weighedSale(p, scale.replace(from, to)), null);
assert.equal(needsDetailRead(sale!), false);
assert.equal(recoverDetail(sale!, null), sale);
import { encodeLocalReceiptOcr } from "../lib/local-receipt-ocr-envelope";
import { pairedOpticalSale } from "../lib/receipt-optical-recovery";
const transcript = [
  "Fern!",
  "www.ferncafe.com",
  "03:15 PM",
  "1 Tea 3.00",
  "Cake",
  "Subtotal:",
  "Sales:",
  "Total: 5.50",
];
function evidence(rows: string[]) {
  return {
    version: 1,
    source: "google_mlkit",
    complete: true,
    pagesRead: 1,
    totalPages: 1,
    durationMs: 100,
    text: rows.join("\n"),
    opticalLines: rows.map((l, i) => ({
      text: l,
      box: [0.1, 0.05 + i * 0.1, 0.8, 0.08 + i * 0.1],
    })),
  };
}
const menu = {
  ...p,
  merchantName: "www.ferncafe.com",
  total: "5.50",
  items: [{ description: "Tea", amount: "3.00" }],
  receiptText: encodeLocalReceiptOcr({
    ...evidence(transcript),
    trace: "original",
  }),
};
const extra = [
  "Fern!",
  "www.ferncafe.com",
  "03:15 PM",
  "1 Tea 3.00",
  "Cake 2.00",
  "Subtotal: 5.00",
  "Sales: 0.50",
  "Total: 5.50",
];
const filled = recoverDetail(menu, evidence(extra));
assert.equal(filled.merchantName, "Fern!");
assert.equal(filled.items.length, 3);
assert.equal(filled.requiresReview, true);
assert.ok(filled.receiptText.includes('"trace":"original"'));
assert.equal(
  recoverDetail(menu, evidence(extra.map((x) => x.replace("Tea", "Milk")))),
  menu,
);
assert.equal(
  recoverDetail(menu, evidence(extra.map((x) => x.replace("3.00", "4.00")))),
  menu,
);
assert.equal(
  recoverDetail(menu, { ...evidence(extra), complete: false }),
  menu,
);
const meal = [
  "Survey Code:",
  "12345-12345",
  "Fern Restaurant #12345",
  "City, TX 75001",
  "KS# 13 01/01/2024 08:00 AM",
  "Side2 Order 06",
  "1 Wrap 5.00",
  "1 Hot Sauce",
  "Subtotal 5.00",
  "Tax 0.50",
  "Take-Out Total 5.50",
  "Cashless 5.50",
  "Change 0.00",
  "TRANSACTION AMOUNT 5.50",
  "Fern Restaurant",
].join("\n");
const phone = {
  ...p,
  merchantName: "Fern Restaurant",
  total: "5.50",
  items: [
    { description: "1 Wrap 1 Hot Sauce", amount: "5.00" },
    { description: "Tax", amount: "0.50" },
  ],
  receiptText: encodeLocalReceiptOcr({ text: meal }),
};
const ad = "BUY ONE GET ONE FREE\n" + meal;
assert.equal(pairedOpticalSale(p, ad, phone)?.merchantName, phone.merchantName);
for (const bad of [
  "Refund\n" + ad,
  ad.replace("Hot", "Mild"),
  ad.replace("Cashless 5.50", "Cashless 4.50"),
  ad.replace("01/01", "01/02"),
])
  assert.equal(pairedOpticalSale(p, bad, phone), null);
import { namedTaxItem } from "../lib/receipt-optical-recovery";
const summary = "Sub-total: 5.00\nTaxes: 0.50\nTotal Due: 5.50";
assert.equal(namedTaxItem(phone, summary).items[1].description, "Taxes");
assert.equal(namedTaxItem(phone, summary.replace("5.50", "6.50")), phone);
assert.equal(namedTaxItem(phone, summary + "\n" + summary), phone);
import { paidSurveyOrder } from "../lib/receipt-optical-recovery";
const paid = meal + "\nMaster SALE *****\nAUTHORIZATION CODE- 001234";
assert.equal(paidSurveyOrder(phone, meal), null);
assert.equal(paidSurveyOrder(phone, paid)?.requiresReview, true);
assert.equal(paidSurveyOrder(phone, paid + "\nTRANSACTION AMOUNT 7.50"), null);
assert.equal(
  paidSurveyOrder(phone, paid.replace("Change 0.00", "Change 0.10")),
  null,
);
assert.equal(
  pairedOpticalSale(p, ad.replaceAll("12345", "54321"), phone),
  null,
);
import { canadianTill } from "../lib/receipt-optical-recovery";
const till = [
  "Contest",
  "Garden",
  "Supercentre",
  "ST# 12",
  "RED POT 123456789012 $2.00 J",
  "RED POT 123456789012 $2.00 J",
  "SUBTOTAL $4.00",
  "GST 5% $0.20",
  "TOTAL $4.20",
  "VISA TEND $4.20",
  "APPROVAL # 1122",
  "01/25/24 11:15:30",
  "CHANGE DUE $0.00",
  "GST/HST 123456789 RT 0001",
  "# ITEMS SOLD 2",
].join("\n");
const fallback = {
  ...p,
  currencySource: "user_default" as const,
  billDate: null,
};
const retail = canadianTill(fallback, till);
assert.equal(retail?.merchantName, "Garden");
assert.equal(retail?.currency, "CAD");
assert.equal(retail?.items.length, 3);
assert.equal(retail?.requiresReview, true);
for (const invalid of [
  till + "\nUSD",
  till.replace("SOLD 2", "SOLD 3"),
  till.replace("TEND $4.20", "TEND $5.20"),
  till.replace("0.20", "0.30"),
])
  assert.equal(canadianTill(fallback, invalid), null);
const cash = [
  "Green Cafe",
  "1 High St",
  "Dublin",
  "01 1234567",
  "Current Term: A",
  "2.01",
  "1 Tea",
  "3.00",
  "1 Cake",
  "5.00",
  "Subtotal",
  "5.00",
  "Total",
  "-5.00",
  "Cash",
  "0.00",
  "Balance",
];
function vertical(rows: string[]) {
  return {
    ...evidence(rows),
    opticalLines: rows.map((text, i) => ({
      text,
      box: [0.1, 0.02 + i * 0.05, 0.8, 0.04 + i * 0.05],
    })),
  };
}
const bill = {
  ...p,
  currencySource: "user_default" as const,
  receiptText: encodeLocalReceiptOcr(vertical(cash)),
};
const corrected = cash.map((x) => (x === "2.01" ? "2.00" : x));
assert.equal(recoverDetail(bill, vertical(corrected)).currency, "EUR");
assert.equal(recoverDetail(bill, vertical(corrected)).total, "5.00");
assert.equal(recoverDetail(bill, vertical(cash)), bill);
assert.equal(
  recoverDetail(
    bill,
    vertical(corrected.map((x) => (x === "Dublin" ? "Cork" : x))),
  ),
  bill,
);
import { preservePrintedLabels } from "../lib/receipt-optical-recovery";
const qc = {
  ...p,
  currency: "CAD",
  total: "10.50",
  items: [
    { description: "Soup", amount: "10.00" },
    { description: "TPS (123456789RTO001)", amount: "0.50" },
  ],
};
const original = "Québec\nTPS (123456789RT0001) $0.50\nTOTAL $10.50";
const damaged = original.replace("RT0", "RTO");
assert.equal(
  preservePrintedLabels(qc, original, damaged).items[1].description,
  "TPS (123456789RT0001)",
);
for (const other of [
  damaged,
  original.replace("789", "788"),
  original.replace("0.50\n", "0.55\n"),
  original + "\n" + original,
])
  assert.equal(preservePrintedLabels(qc, other, damaged), qc);
const drink = {
  ...p,
  total: "2.00",
  items: [{ description: "Sn Tea", amount: "2.00" }],
};
const counter = "Sm Tea 2.00\nCounter-Take Out 2.00\nVisa Tender $2.00";
assert.equal(
  preservePrintedLabels(drink, counter, counter.replace("Sm", "Sn")).items[0]
    .description,
  "Sm Tea",
);
assert.equal(preservePrintedLabels(drink, counter, counter), drink);
import { invoiceView } from "../lib/receipt-invoice-view";
const invoice = {
  ...fallback,
  merchantName: "Cafe",
  total: null,
  items: [],
  currencyMentions: [],
};
const tab = [
  "Tax Invoice",
  "A.B.N. = 12 345 678 901",
  "DATE: 18/07/2018 TIME: 01:26 PM",
  "Bar Tab No.3",
  "Check # 221",
  "Tea 1 2.00",
  "Cake 1 3.00",
  "Subtotal: $5.00",
  "Balance: $5.00",
  "Gratuity:",
].join("\n");
const proposal = invoiceView(invoice, tab, tab);
assert.equal(proposal?.total, null);
assert.equal(proposal?.requiresReview, true);
assert.equal(proposal?.invoiceSuggestion?.currency, "AUD");
assert.equal(proposal?.invoiceSuggestion?.items.length, 2);
assert.equal(invoiceView(invoice, tab, tab + "\nPaid"), null);
assert.equal(
  invoiceView(invoice, tab, tab.replace("Cake 1 3.00", "Cake 1 4.00")),
  null,
);
assert.equal(
  invoiceView(invoice, tab, tab.replace("Check # 221", "Check # 222")),
  null,
);
const vat = [
  "Corner Cafe",
  "Invoice No. 55",
  "Total Amount £12.00",
  "VAT Analysis",
  "10.00 2.00 12.00",
].join("\n");
const gb = { ...invoice, currency: "GBP", currencyMentions: ["GBP"] };
assert.equal(invoiceView(gb, vat, vat)?.invoiceSuggestion?.total, "12.00");
assert.deepEqual(invoiceView(gb, vat, vat)?.invoiceSuggestion?.items, []);
assert.equal(invoiceView(gb, vat, vat.replace("2.00 12", "3.00 12")), null);
import {
  joinBrokenWords,
  reviewOpticalTable,
} from "../lib/receipt-optical-recovery";
const wrapped = {
  ...phone,
  merchantName: "McDona ld's Grill",
  items: [{ description: "Brochet te", amount: "5.50" }],
};
assert.equal(joinBrokenWords(wrapped).merchantName, "McDonald's Grill");
assert.equal(joinBrokenWords(wrapped).items[0].description, "Brochette");
assert.equal(joinBrokenWords(phone), phone);
const taxable =
  "Garden Grill\nGarden Order 55\n1 Soup 5.00\nTaxable: 5.00\nSub-total: 5.08\nTaxes: 0.50\nTotal Due: 5.50\nCash:";
const partial = { ...p, merchantName: null, total: "5.50", items: [] };
assert.equal(reviewOpticalTable(partial, taxable, [])?.deviceCardTable, true);
assert.equal(
  reviewOpticalTable(partial, taxable.replace("0.50", "0.40"), []),
  null,
);
import { extendedVatInvoice } from "../lib/receipt-invoice-view";
const face = invoiceView(gb, vat, vat)!;
const extended = [
  "Corner Cafe",
  "Invoice No. 55",
  "Date: 25.01.24 Time: 10:12:35",
  "Tea 2× 3.00 6.00",
  "Cake 1 × 6.00 6.00 A",
  "Total No. Items: 3 Total Amount €12.00",
  "VAT Analysis",
  "10.00 2.00 12.00",
].join("\n");
const localFace = { ...face, billDate: "2024-01-25T00:00:00.000Z" };
const reviewed = extendedVatInvoice(invoice, extended, localFace);
assert.equal(reviewed?.invoiceSuggestion?.items.length, 2);
assert.equal(reviewed?.total, null);
assert.ok(reviewed?.currencyWarning);
assert.equal(
  extendedVatInvoice(
    invoice,
    extended.replace("Items: 3", "Items: 2"),
    localFace,
  ),
  null,
);
assert.equal(
  extendedVatInvoice(invoice, extended.replace("2× 3", "2× 4"), localFace),
  null,
);
assert.equal(extendedVatInvoice(invoice, extended, null), null);
