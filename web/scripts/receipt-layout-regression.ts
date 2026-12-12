import { excludeIdentifierItems } from "../lib/receipt-layout";
import { normalizeCurrencyCode, parseBillDateFromText } from "../lib/split-bill";
import { alignReceiptPriceRows } from "../../shared/receipt-table-alignment";
import { priceAboveDescription, inclusivePriceTable } from "../lib/receipt-extended-price-tables";
import { tripBreakdown } from "../lib/receipt-trip-breakdown";
import { repeatedReceiptBrand } from "../../shared/receipt-printed-brand";
import { weightTableFromBlocks } from "../lib/receipt-weight-columns";
import { stackedLogoSuggestion } from "../lib/receipt-merchant-heading";
import { singlePrintedPurchaseDate, recoverLabeledDate } from "../lib/receipt-date-evidence";
import { terminalChargeSummary, recoverDamagedPriceColumns, countedBalanceDue, printedMeterCharge, printedPumpSale, printedUnitExtensions, tippedCardSale } from "../lib/receipt-unit-extensions";
import { inspectBankingScreenshot } from "../lib/banking-screenshot-evidence";
import {
  catalogCashBasket,
  taggedInventorySale,
  barcodeExtensions,
  approvedTaxiFare,
  issuedGiftCard,
  taxiTerminalSale,
  skuVatSale,
} from "../lib/receipt-priced-goods";
import {
  menuColumnBasket,
  registerBasket,
  wrappedSkuBasket,
  numberedProductBasket,
  cardCounterBasket,
  weighedDepartmentSale,
  vatInclusiveMenu,
  detachedTaxMenu,
  indentedMenuBasket,
} from "../lib/receipt-menu-columns";
import { readPrintedReceiptCurrency } from "../lib/receipt-currency-evidence";
import {
  australianRegisterDate,
  weekdayPurchaseDate,
  suggestedUSPurchaseDate,
  resolveReceiptPurchaseDateRoles,
} from "../lib/receipt-date-evidence";
import { wrappedQuantityTable } from "../lib/receipt-wrapped-table";
import {
  printedWrappedCount,
  printedIndentedProduct,
} from "../../shared/receipt-product";
import {
  countedRestaurantTable,
  classPricedRegister,
  upcRegister,
  repeatedSkuSale,
  countedTaxClassTable,
  countedCashTable,
  countedServiceTable,
} from "../lib/receipt-counted-table";
import {
  readPrintedBundle,
  retainPrintedBundle,
} from "../../shared/receipt-printed-bundle";
import {
  quantityWithPercentCharges,
  stackedSummary,
  separateExtensions,
  inclusiveExtensions,
  explainedUnitPrices,
} from "../lib/receipt-word-table";
import { readMerchantHeading } from "../lib/receipt-merchant-heading";
import assert from "node:assert/strict";
import { parseReceiptPhotoText } from "../lib/split-bill";
import { encodeLocalReceiptOcr } from "../lib/local-receipt-ocr-envelope";
import {
  recoverWordRows,
  layoutSuggestion,
  supportsDirectReview,
} from "../lib/receipt-layout";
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
const normalizedRows = opticalLines.map((row) => ({
  ...row,
  box: row.box as [number, number, number, number],
}));
const wordResult = recoverWordRows(p, normalizedRows);
assert.equal(wordResult.total, "8.50");
assert.deepEqual(
  wordResult.items.map((i) => i.description),
  ["Tea", "Tea", "Toast"],
);
assert.equal(
  recoverWordRows({ ...p, total: "9.00" }, normalizedRows).total,
  "9.00",
);
assert.equal(
  recoverWordRows(p, [
    ...normalizedRows,
    { ...normalizedRows[7], text: "Total 9.00" },
  ]),
  p,
);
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

const cashLines = [
  "Qty Item Total",
  "2 Meal 16.00",
  "2 Iced Tea",
  "1 Soup 3.00",
  "TakeOut Total (incl GST) 19.00",
  "Total Rounded 19.00",
  "Cash Tendered 20.00",
  "Change 1.00",
];
const printedBundle = readPrintedBundle(cashLines);
assert.deepEqual(
  printedBundle?.items.map((i) => i.fullName),
  ["2 Meal 2 Iced Tea", "1 Soup"],
);
const whole = [
  { description: "2 Meal", amount: "16.00" },
  { description: "Soup", amount: "3.00" },
];
assert.equal(
  retainPrintedBundle(whole, "19.00", cashLines)[0].description,
  "2 Meal 2 Iced Tea",
);
assert.equal(
  retainPrintedBundle(whole, "19.00", [
    ...cashLines.slice(0, -1),
    "Change 0.50",
  ]),
  whole,
);
assert.equal(retainPrintedBundle(whole, "20.00", cashLines), whole);
const stacked = [
  "Cafe",
  "Soup 6.00",
  "Tea 2.00",
  "SUB TOTAL:",
  "8.00",
  "Tax and City Surcharge:",
  "0.75",
  "TOTAL:",
  "$8.75",
];
assert.equal(
  stackedSummary({ ...p, total: "0.75", tax: "8.00" }, stacked)?.total,
  "8.75",
);
assert.equal(stackedSummary({ ...p, total: "14.00" }, stacked), null);
assert.equal(stackedSummary(p, [...stacked, "Balance due 2.00"]), null);
const extensions = [
  "Item Price Discount Qty Subtotal",
  "Green Tea",
  "Iced",
  "2.00 0.00 2 4.00",
  "Muffin",
  "3.00 0.00 1 3.00",
  "Subtotal 7.00",
  "Discount -0.00",
  "Total 7.00",
  "Cash 10.00",
  "Change 3.00",
];
assert.deepEqual(
  separateExtensions(p, extensions)?.items.map((i) => i.description),
  ["Green Tea Iced", "Muffin"],
);
assert.equal(
  separateExtensions(
    p,
    extensions.map((s) => s.replace("2.00 0.00", "2.00 1.00")),
  ),
  null,
);
const headingBoxes = ["Orchard", "Cafe", "19 Garden Lane"].map((text, i) => ({
  text,
  box: [0.1, i * 0.04, 0.5, i * 0.04 + 0.03],
}));
assert.equal(readMerchantHeading("Cafe", headingBoxes), "Orchard Cafe");
assert.equal(readMerchantHeading("Owner title", headingBoxes), "Owner title");
const inclusiveSale = [
  "Corner Stand",
  "2x Lunch (5.00) 10.00",
  "10 Piece Snack 8.00",
  "SubTotal: $ 16.00",
  "GST: $ 2.00",
  "Total: $ 18.00",
  "CARD $ 18.00",
];
assert.deepEqual(
  inclusiveExtensions(p, inclusiveSale)?.items.map((i) => [
    i.description,
    i.amount,
  ]),
  [
    ["2x Lunch (5.00)", "10.00"],
    ["10 Piece Snack", "8.00"],
  ],
);
assert.equal(
  inclusiveExtensions(
    p,
    inclusiveSale.map((s) => s.replace("(5.00)", "(6.00)")),
  ),
  null,
);
assert.equal(
  inclusiveExtensions(
    p,
    inclusiveSale.map((s) => s.replace("CARD $ 18.00", "CARD $ 20.00")),
  ),
  null,
);
const tenderMenu = inclusiveSale.map((s) =>
  s.replace("Lunch", "Double Tender Burger"),
);
assert.equal(
  inclusiveExtensions(p, tenderMenu)?.items[0].description,
  "2x Double Tender Burger (5.00)",
);
assert.equal(
  inclusiveExtensions(
    p,
    inclusiveSale.map((s) => s.replace("Lunch", "Tender Cash")),
  ),
  null,
);

const unitNotes = [
  "1 Tea $4.00",
  "2 cups @ $2.00/cup",
  "1 Pie $6.00",
  "1 slice @ $6.00/slice",
  "Subtotal $10.00",
  "Sales & Use Tax $1.00",
  "Total $11.00",
  "Credit Card Auth $11.00",
];
assert.deepEqual(
  explainedUnitPrices(p, unitNotes)?.items.map((i) => i.amount),
  ["4.00", "6.00", "1.00"],
);
assert.equal(explainedUnitPrices(p, unitNotes.slice(1)), null);
assert.equal(explainedUnitPrices(p, [...unitNotes, "Refund $4.00"]), null);
const croppedLogo = ["RCHARD", "19 Garden Lane", "www.orchard.cafe"].map(
  (text, i) => ({ text, box: [0.1, i * 0.05, 0.8, 0.03 + i * 0.05] }),
);
assert.equal(readMerchantHeading("Garden Lane", croppedLogo), "ORCHARD");
assert.equal(
  readMerchantHeading(
    "Garden Lane",
    croppedLogo.map((b) => ({
      ...b,
      text: b.text.replace("orchard.cafe", "payments.com"),
    })),
  ),
  "Garden Lane",
);
const countedLines = [
  "Corner Bar",
  "Table 4",
  "House Draft 6.00",
  "Pitcher",
  "Fries 4.00",
  "2 Items",
  "Subtota l 10.00",
  "Sales Tax 0.50",
  "Labor Surcharge 1.00",
  "Total 11.50",
  "Balance Due 11.50",
  "Suggested Tip 20% $2.00",
];
assert.deepEqual(
  countedRestaurantTable(p, countedLines)?.items.map((i) => i.description),
  ["House Draft Pitcher", "Fries", "Sales Tax", "Labor Surcharge"],
);
assert.equal(
  countedRestaurantTable(
    p,
    countedLines.map((s) => s.replace("2 Items", "3 Items")),
  ),
  null,
);
assert.equal(countedRestaurantTable(p, [...countedLines, "Refund 1.00"]), null);
assert.equal(
  australianRegisterDate(
    "Melbourne VIC 3000\nABN:63089163682\n01:46 PM 12/04/2023",
  ),
  "2023-04-12",
);
assert.equal(
  australianRegisterDate(
    "Melbourne VIC 3000\nABN:63089163683\n01:46 PM 12/04/2023",
  ),
  null,
);
assert.equal(
  australianRegisterDate(
    "Melbourne VIC 3000\nABN:63089163682\n01:46 PM 31/02/2023",
  ),
  null,
);
const cashRegister = [
  "Corner Market",
  "LOS ANGELES CA 90022",
  "JUICE S1.25",
  "TEA s1.75",
  "ITENS 2.00",
  "TOTAL S3.00",
  "CASH S5.00",
  "CHANGE S2.00",
];
assert.equal(
  countedCashTable({ ...p, currency: "USD" }, cashRegister)?.total,
  "3.00",
);
assert.equal(
  countedCashTable(
    { ...p, currency: "USD" },
    cashRegister.map((l) => l.replace("CHANGE S2.00", "CHANGE S3.00")),
  ),
  null,
);
const countedService = [
  "2 Tea @2.00 £4.00",
  "Pie C5.00",
  "3 Item(s) £9.00",
  "Opt Sc: @ 10% £0.90",
  "Amount Due E9.90",
  "Rate Net Tax",
  "£7.50 £1.50 £9.00",
];
assert.equal(
  countedServiceTable({ ...p, currency: "GBP" }, countedService)?.items[1]
    .amount,
  "5.00",
);
assert.equal(
  countedServiceTable(
    { ...p, currency: "GBP" },
    countedService.map((l) => l.replace("@2.00", "@4.00")),
  ),
  null,
);
const shop = [
  "Past a Place",
  "19 Garden Lane",
  "Singapore 500125",
  "Tel: 9876 1234",
  "Fresh Pasta $4.00",
].map((text, i) => ({ text, box: [0.1, i * 0.045, 0.9, i * 0.045 + 0.03] }));
assert.equal(readMerchantHeading("19 Garden Lane", shop), "Pasta Place");
assert.equal(
  readMerchantHeading("Existing merchant", shop),
  "Existing merchant",
);
const wrappedBasket = [
  "Cafe",
  "1 California",
  "$7.00",
  "Roll",
  "2 Fried $16.00",
  "Calamari",
  "Subtotal $23.00",
  "Tax $1.00",
  "Tip $2.00",
  "Total $26.00",
  "Visa approved",
];
assert.deepEqual(
  wrappedQuantityTable(p, wrappedBasket)?.items.map((i) => i.description),
  ["California Roll", "2 Fried Calamari"],
);
assert.equal(
  wrappedQuantityTable(
    p,
    wrappedBasket.map((l) => l.replace("$16.00", "$16.50")),
  ),
  null,
);
assert.equal(wrappedQuantityTable(p, [...wrappedBasket, "Refund $7.00"]), null);
const multi = [
  "Corner Grill",
  "8 Plate SGD2.00 16.00",
  "SUBTTL 16.00",
  "10% SVC CHG 1.60",
  "7% GST 1.23",
  "TOTAL 18.83",
  "MC 18.83",
];
assert.equal(
  quantityWithPercentCharges({ ...p, currency: "SGD" }, multi)?.total,
  "18.83",
);
assert.equal(
  quantityWithPercentCharges(
    { ...p, currency: "SGD" },
    multi.map((l) => l.replace("7% GST", "8% GST")),
  ),
  null,
);
const countedGoods = [
  { description: "2 Fried Calamari", amount: "16.00", quantity: 2 },
];
assert.equal(
  printedWrappedCount("Fried Calamari", "16", countedGoods, wrappedBasket),
  "2 Fried Calamari",
);
assert.equal(
  printedWrappedCount("Fried Calamari", "15", countedGoods, wrappedBasket),
  "Fried Calamari",
);
assert.equal(
  printedWrappedCount("Fried Calamari", "16", countedGoods, [
    ...wrappedBasket,
    ...wrappedBasket,
  ]),
  "Fried Calamari",
);

assert.equal(countedRestaurantTable(p, countedLines)?.subtotal, "11.50");
assert.equal(
  countedRestaurantTable(p, [
    "Previous purchase 8.50",
    "Order 1",
    ...countedLines,
  ]),
  null,
);
assert.equal(
  countedServiceTable({ ...p, currency: "GBP" }, countedService)?.subtotal,
  "9.90",
);
assert.equal(
  quantityWithPercentCharges({ ...p, currency: "SGD" }, multi)?.subtotal,
  "18.83",
);
assert.equal(
  australianRegisterDate(
    "Melbourne VIC 3000\nABN:63089163682\n01:46 PM 12/04/2023\nSale 2023-05-03",
  ),
  null,
);
const drinkOptions = [
  "Walk up",
  "Latte $4.00",
  "Hot, Large 160z, Oat",
  "Tea $3.00",
  "Iced, Small 8oz",
  "Subtotal $7.00",
  "Sales Tax $0.35",
  "Tip $1.00",
  "Total $8.35",
  "Visa 1234 (Chip) $8.35",
];
const drink = menuColumnBasket({ ...p, tip: "1.00" }, drinkOptions);
assert.deepEqual(
  drink?.items.map((i) => i.description),
  ["Latte, Hot, Large 16oz, Oat", "Tea, Iced, Small 8oz"],
);
assert.equal(
  menuColumnBasket(
    p,
    drinkOptions.map((s) => s.replace("Total $8.35", "Total $8.55")),
  ),
  null,
);
assert.equal(
  menuColumnBasket(p, ["Wine $12.00", "Walk up", ...drinkOptions]),
  null,
);
const menu = [
  "ITEM",
  "QTY PRICE",
  "Family Meal (2) 1 $5.00",
  "Tea 2 $2.00",
  "Subtotal $7.00",
  "5% MA Meals Tax $0.35",
  "Grand Total $7.35",
  "Amount Due: $7.35",
];
assert.deepEqual(
  menuColumnBasket(p, menu)?.items.map((i) => i.description),
  ["Family Meal (2)", "Tea", "5% MA Meals Tax"],
);
assert.equal(menuColumnBasket(p, menu.slice(2)), null);
const scale = [
  "2.5x 02.40",
  "DEPT#005 $6.00T1",
  "SUBTOTAL $6.00",
  "TOTAL-TAX $0.30",
  "TOTAL $6.30",
  "CHARGE $6.30",
];
assert.equal(
  weighedDepartmentSale({ ...p, serviceCharge: "6.30" }, scale)?.items[0]
    .description,
  "2.5x @2.40",
);
assert.equal(
  weighedDepartmentSale(
    p,
    scale.map((s) => s.replace("2.5x", "2.1x")),
  ),
  null,
);
const vatMenu = [
  "1 Tea 4.00",
  "1 Juice 5.00",
  "Subtotal: 9.00",
  "10% Service Charge 0.90",
  "Total: £9.90",
  "Sales-VAT VAT Rate VAT Amt Total",
  "7.50 20% 1.50 9.00",
  "VAT: 123 456 789",
];
assert.equal(
  vatInclusiveMenu({ ...p, currency: "GBP", tax: "789.00" }, vatMenu)?.total,
  "9.90",
);
assert.equal(
  vatInclusiveMenu({ ...p, currency: "GBP", tax: "787.00" }, vatMenu),
  null,
);
assert.equal(
  vatInclusiveMenu(
    { ...p, currency: "GBP" },
    vatMenu.map((s) => s.replace("7.50", "7.00")),
  ),
  null,
);
const counterMenu = [
  "1 Soup $B.99",
  "Lime $0.00",
  "1 Coffee $2.00",
  "Subtotal $10.99",
  "$0.60",
  "Tax",
  "$11.59",
  "Total",
];
assert.equal(
  detachedTaxMenu({ ...p, currency: "USD" }, counterMenu)?.items[0].amount,
  "8.99",
);
assert.equal(
  detachedTaxMenu(
    { ...p, currency: "USD" },
    counterMenu.map((s) => s.replace("10.99", "10.89")),
  ),
  null,
);
assert.equal(
  detachedTaxMenu({ ...p, currency: "USD" }, [
    counterMenu[0],
    "Corn $1.00",
    ...counterMenu.slice(1),
  ]),
  null,
);
for (const id of ["Order 77ABC98RP8FM", "r/77ABC98RP8FM"]) {
  const mark = readPrintedReceiptCurrency("Tea $2.00\n" + id, "USD");
  assert.equal(mark?.kind === "printed" && mark.currency, "USD");
}
const rupiah = readPrintedReceiptCurrency("Total Rp25000", "IDR");
assert.equal(rupiah?.kind === "printed" && rupiah.currency, "IDR");
const retail = [
  "STORE",
  "Coffee 5.00 TC",
  "Tea 3.00 TC",
  "Subtotal 8.00",
  "8.00 TAX 7.5% 0.60",
  "Total 8.60",
  "Credit Card 8.60",
  "0.00",
  "Item Count 2",
];
assert.equal(
  countedTaxClassTable({ ...p, currency: "USD" }, retail)?.items[2].description,
  "TAX 7.5%",
);
assert.equal(
  countedTaxClassTable(
    { ...p, currency: "USD" },
    retail.map((s) => s.replace("7.5%", "8.5%")),
  ),
  null,
);
assert.equal(
  countedTaxClassTable(
    { ...p, currency: "USD" },
    retail.map((s) => s.replace("Count 2", "Count 1")),
  ),
  null,
);
const branch = [
  "Arden's of Denver",
  "Steak Grill",
  "Seafood",
  "120 Elm St",
  "Denver, CO 80204",
].map((text, i) => ({ text, box: [0.1, i * 0.04, 0.9, i * 0.04 + 0.03] }));
assert.equal(
  readMerchantHeading("Seafood Steak Grill", branch),
  "Arden's of Denver",
);
assert.equal(
  readMerchantHeading("Seafood Steak Grill", branch.slice(0, 4)),
  "Seafood Steak Grill",
);
const retailBranch = [
  "Market # 72",
  "123 Main Street",
  "Chicago IL 60616",
  "12/1/26",
  "Item",
  "Total",
  "Market #72",
  "123 Main Street",
].map((text, i) => ({ text, box: [0.1, i * 0.04, 0.9, i * 0.04 + 0.03] }));
assert.equal(readMerchantHeading("Market # 72", retailBranch), "Market");
assert.equal(
  readMerchantHeading("Market # 72", retailBranch.slice(0, -1)),
  "Market # 72",
);
assert.equal(
  readMerchantHeading("Custom Merchant", retailBranch),
  "Custom Merchant",
);
const comboRows = [
  "Order Number: 105",
  "Soup Combo 6.00",
  "Roll",
  "Small Tea",
  "Sub Total: $6.00",
  "Tax: $0.60",
  "Total: $6.60",
  "Change $0.40",
  "Next Dollar $7.00",
].map((text, i) => ({
  text,
  box: [
    i === 2 || i === 3 ? 0.22 : 0.18,
    i * 0.05,
    i === 2 || i === 3 ? 0.4 : 0.75,
    i * 0.05 + 0.03,
  ],
}));
assert.equal(
  indentedMenuBasket(p, comboRows)?.items[0].description,
  "Soup Combo Roll Small Tea",
);
assert.equal(
  indentedMenuBasket(
    p,
    comboRows.map((r, i) =>
      i === 2 ? { ...r, box: [0.14, ...r.box.slice(1)] } : r,
    ),
  ),
  null,
);
assert.equal(
  indentedMenuBasket(
    p,
    comboRows.map((r) => ({
      ...r,
      text: r.text.replace("Next Dollar $7.00", "Next Dollar $8.00"),
    })),
  ),
  null,
);
const saleDate =
  "Springfield, IL\n217-555-0100\nCUSTOMER COPY\n3/7/2016 11:01:44 AM";
assert.equal(suggestedUSPurchaseDate(saleDate), "2016-03-07T00:00:00.000Z");
assert.equal(suggestedUSPurchaseDate(saleDate.replace(", IL", ", ON")), null);
assert.equal(suggestedUSPurchaseDate(saleDate + "\nExpires 03/07/2017"), null);
const localMeal = [
  { description: "Soup Combo Roll Small Tea", amount: "6.00" },
];
assert.equal(
  printedIndentedProduct("Soup Combo", "6.00", localMeal, comboRows),
  "Soup Combo Roll Small Tea",
);
assert.equal(
  printedIndentedProduct("Soup Combo", "5.00", localMeal, comboRows),
  "Soup Combo",
);
assert.equal(
  printedIndentedProduct("Soup Combo", "6.00", localMeal, [
    ...comboRows,
    ...comboRows,
  ]),
  "Soup Combo",
);

const faintRegister = comboRows.map((row) => ({
  ...row,
  text: row.text
    .replace("Number:", "unber:")
    .replace("Sub Total: $6.00", "Sub. Total: $6,00"),
}));
assert.equal(indentedMenuBasket(p, faintRegister)?.total, "6.60");
assert.equal(
  indentedMenuBasket(
    p,
    faintRegister.map((row) => ({
      ...row,
      text: row.text.replace("$6,00", "$8,00"),
    })),
  ),
  null,
);

const kitchen = [
  "Order Number: 1",
  "Lunch plate 7.50",
  "Juice 2.50",
  "Sub Total USD$ 10.00",
  "Tip: 1.50",
  "Total USD$ 11.50",
  "PURCHASE",
  "APPROVED",
  "Approval Code: 234",
];
assert.deepEqual(
  registerBasket(p, kitchen)?.items.map((i) => i.amount),
  ["7.50", "2.50"],
);
assert.equal(registerBasket(p, kitchen.slice(0, -1)), null);
assert.equal(
  registerBasket(
    p,
    kitchen.map((s) => s.replace("Tip: 1.50", "Tip: 1.80")),
  ),
  null,
);
const countedLunch = [
  "Qty Size Item Price",
  "1 Small Soup 5.00",
  "Sub Total 5.00",
  "sales tax (83) 0.40",
  "Total (Eat In) 5.40",
  "Credit Card 5.40",
  "Change 0.00",
];
assert.deepEqual(
  registerBasket(p, countedLunch)?.items.map((i) => i.description),
  ["Small Soup", "sales tax (8%)"],
);
assert.equal(registerBasket(p, countedLunch.concat("Balance due 2.00")), null);
assert.equal(
  weekdayPurchaseDate("Fri 04/07/2017 2:47 PM"),
  "2017-04-07T00:00:00.000Z",
);
assert.equal(
  weekdayPurchaseDate("Tue 04/07/2017 2:47 PM"),
  "2017-07-04T00:00:00.000Z",
);
assert.equal(weekdayPurchaseDate("Wed 04/07/2017 2:47 PM"), null);
assert.equal(weekdayPurchaseDate("Expires\nFri 04/07/2017 2:47 PM"), null);
const numbered = [
  "Description Amount",
  "Item No.: 123",
  "Coffee beans",
  "2 pcs @ 4.00 8.00",
  "Item No.: 124",
  "Tea 2.00",
  "Total LE 10.00",
  "Cash -20.00",
  "Change 10.00",
  "Number of Items: 3",
];
assert.deepEqual(
  numberedProductBasket({ ...p, currency: "EGP" }, numbered)?.items.map((i) => [
    i.description,
    i.amount,
    i.quantity,
  ]),
  [
    ["Coffee beans", "8.00", 2],
    ["Tea", "2.00", 1],
  ],
);
for (const bad of [
  numbered.map((s) => s.replace("4.00", "4.50")),
  numbered.map((s) => s.replace("Items: 3", "Items: 2")),
  numbered.concat("Balance due 1.00"),
])
  assert.equal(numberedProductBasket({ ...p, currency: "EGP" }, bad), null);
assert.equal(numberedProductBasket(p, numbered), null);
const exactCash = numbered.filter(row => !row.startsWith("Change")).map(row =>
  row.replace("Cash -20.00", "Cash -10.00").replace("No.:", "No."));
const egp = { ...p, currency: "EGP" };
assert.equal(numberedProductBasket(egp, exactCash)?.items[0].unitPrice, "4.00");
assert.equal(numberedProductBasket(egp, numbered.map(row => row.replace("Items: 3", "Items:")))?.total, "10.00");
for (const bad of [
  exactCash.map(row => row.replace("Items: 3", "Items:")),
  exactCash.map(row => row.replace("Cash -10.00", "Cash -20.00")),
  exactCash.map(row => row.replace("No. 123", "123")),
]) assert.equal(numberedProductBasket(egp, bad), null);
const numberedInEgypt = ["Shop in Cairo", ...numbered];
assert.equal(numberedProductBasket({...p, currency: "USD", currencyMentions: []}, numberedInEgypt)?.currency, "EGP");
assert.equal(numberedProductBasket({...p, currency: "USD", currencyMentions: ["USD"]}, numberedInEgypt), null);
assert.equal(numberedProductBasket({...p, currency: "USD", currencyMentions: []}, [...numberedInEgypt, "Paid USD 10.00"]), null);
const cashCatalog = [
  "Item Description Amount", "======", "1080 Tea L.E.20.00", "250ML",
  "1012 Coffee L.E.30.00", "======", "Total L.E.50.00", "VAT L.E.5.00",
  "CASH Tendered LE.100.00", "Change CASH LE.50.00",
];
assert.deepEqual(catalogCashBasket(egp, cashCatalog)?.items, [
  {description: "Tea 250ML", amount: "20.00"}, {description: "Coffee", amount: "30.00"}
]);
for (const bad of [
  cashCatalog.map(row => row.replace("LE.100.00", "LE.90.00")),
  cashCatalog.map(row => row.replace("20.00", "25.00")),
  cashCatalog.map(row => row.replace("250ML", "Unpriced cake")),
  [...cashCatalog, "Refund 3.00"],
]) assert.equal(catalogCashBasket(egp, bad), null);
const wrappedSku = [
  "SALE CASHIER K",
  "000123456789 HAMMER <A> 5.00",
  "CLAW HAMMER",
  "0000-123-456 BOARD <A>",
  "PINE BOARD",
  "2@1.50 3.00",
  "SUBTOTAL 8.00",
  "SALES TAX 0.60",
  "TOTAL $8.60",
  "XXXX1234 VISA",
  "USD$ 8.60",
];
assert.deepEqual(
  wrappedSkuBasket(p, wrappedSku)?.items.map((i) => [i.description, i.amount]),
  [
    ["CLAW HAMMER", "5.00"],
    ["PINE BOARD", "3.00"],
  ],
);
assert.equal(
  wrappedSkuBasket(
    p,
    wrappedSku.map((s) => s.replace("2@", "3@")),
  ),
  null,
);
assert.equal(wrappedSkuBasket(p, wrappedSku.concat("TOTAL 9.00")), null);
const upcs = [
  "ST# 12 OP# 34 TR# 56",
  "OAT MILK 123456789012 F 2.50 N",
  "OAT MILK 123456789012 F 2.50 N",
  "SUBTOTAL 5.00",
  "TOTAL 5.00",
  "SHOPPING CARD TEND 3.00",
  "CASH TEND 3.00",
  "CHANGE DUE 1.00",
  "# ITEMS SOLD 2",
];
assert.equal(upcRegister(p, upcs)?.items.length, 2);
assert.equal(
  upcRegister(
    p,
    upcs.map((s) => s.replace("SOLD 2", "SOLD 3")),
  ),
  null,
);
assert.equal(
  upcRegister(
    p,
    upcs.map((s) => s.replace("DUE 1.00", "DUE 0.00")),
  ),
  null,
);
const repeatedItem = { description: "Black Tea 123456789012", amount: "3.00" };
const repeatedTill = {
  ...p,
  items: Array.from({ length: 3 }, () => ({ ...repeatedItem })),
  subtotal: "9.00",
  total: "9.90",
  tax: "0.90",
  billDate: "2023-02-11T00:00:00.000Z",
  itemAmountsNeedReview: true,
};
const repeatRows = [
  "Corner Cafe",
  "20 North Street",
  "Boston MA 02108",
  "ST# 12 OP# 34 TR# 56",
  ...Array(3).fill("Black Tea 123456789012 3.00 T"),
  "SUBTOTAL 9.00",
  "TAX 1 10.000 % 0.90",
  "TOTAL 9.90",
  "VISA TEND 9.90",
  "02/11/23 09:00:00",
  "CHANGE DUE 0.00",
  "# ITEMS SOLD 3",
  "02/11/23 09:00:00",
  "CUSTOMER COPY",
];
assert.equal(repeatedSkuSale(repeatedTill, repeatRows), true);
for (const [original, changed] of [
  ["SOLD 3", "SOLD 2"],
  ["10.000 %", "1.000 %"],
  ["Boston MA 02108", "Main Road"],
  ["DUE 0.00", "DUE 1.00"],
  ["VISA TEND 9.90", "VISA TEND 10.00"],
])
  assert.equal(
    repeatedSkuSale(
      repeatedTill,
      repeatRows.map((row) => row.replace(original, changed)),
    ),
    false,
  );
assert.equal(
  repeatedSkuSale(
    repeatedTill,
    repeatRows.map((row, i) => (i === 5 ? row.replace("Tea", "Te4") : row)),
  ),
  false,
);
const cafe = [
  "57 Drawer: 2 Reg: 3",
  "Drive Thru",
  "Small Tea 4.00",
  "No Ice",
  "Subtotal $4.00",
  "Tax 7.50% $0.30",
  "Total $4.30",
  "Change Due $0.00",
  "Visa 4.30",
];
assert.deepEqual(
  cardCounterBasket(p, cafe)?.items.map((i) => i.description),
  ["Small Tea No Ice", "Tax 7.50%"],
);
assert.equal(cardCounterBasket(p, cafe.concat("Visa 4.30")), null);
assert.equal(
  cardCounterBasket(
    p,
    cafe.map((s) => s.replace("7.50%", "7.00%")),
  ),
  null,
);
console.log("Layout, reconciliation and routing assertions passed");

const fareSlip = [
  "TAX INVOICE",
  "COAST CABS",
  "TAXI NUMBER 42",
  "PICK UP",
  "DROP OFF",
  "DATE/TIME",
  "2025/03/30 18:47:50",
  "FARE $20.00",
  "TOTAL FARE",
  "$20.00",
  "INC GST",
  "SERVICE FEE",
  "$1.00",
  "INC GST",
  "TOTAL AUD",
  "$21.00",
  "APPROVED 00",
];
assert.equal(
  approvedTaxiFare({ ...p, currency: "AUD" }, fareSlip)?.total,
  "21.00",
);
for (const [from, to] of [
  ["$21.00", "$22.00"],
  ["APPROVED 00", "DECLINED 05"],
  ["TOTAL AUD", "TOTAL USD"],
]) {
  assert.equal(
    approvedTaxiFare(
      { ...p, currency: "AUD" },
      fareSlip.map((s) => s.replace(from, to)),
    ),
    null,
  );
}
const terminal = [
  "TRANSACTION RECORD",
  "BAYSIDE TAXI",
  "VANCOUVER BC",
  "Interac",
  "Amount $12.00",
  "Tip $2.00",
  "Total $ 14.00",
  "Approved",
];
assert.equal(
  taxiTerminalSale({ ...p, total: "12.00" }, terminal)?.total,
  "14.00",
);
assert.equal(taxiTerminalSale(p, terminal.concat("USD")), null);
assert.equal(
  taxiTerminalSale(
    p,
    terminal.map((s) => s.replace("14.00", "13.00")),
  ),
  null,
);

const grocery = [
  "Lake Market, Downtown",
  "1234567890123 2 x 3.00 V0",
  "Almonds lkg 6.00",
  "2345678901234 1 x 4.00 V0",
  "Pasta 4.00",
  "Total: 10.00",
  "Items: 2",
  "Card 10.00",
  "1 * 10.00 EGP Rate= 1.00000",
  "Date Time Store POS Receipt",
  "05.06.2023 21:18 12345",
  "www.lakemarket.com",
  "123452023060512345678",
];
const groceryBill = barcodeExtensions({ ...p, currency: "EGP" }, grocery);
assert.equal(groceryBill?.merchantName, "Lake Market");
assert.equal(groceryBill?.billDate?.slice(0, 10), "2023-06-05");
assert.deepEqual(
  groceryBill?.items.map((i) => [i.description, i.amount]),
  [
    ["Almonds 1kg", "6.00"],
    ["Pasta", "4.00"],
  ],
);
assert.equal(
  barcodeExtensions(
    { ...p, currency: "EGP" },
    grocery.concat("123452023050612345678"),
  )?.billDate,
  null,
);
for (const [from, to] of [
  ["Items: 2", "Items: 1"],
  ["2 x 3.00", "2 x 4.00"],
  ["Card 10.00", "Card 8.00"],
]) {
  assert.equal(
    barcodeExtensions(
      { ...p, currency: "EGP" },
      grocery.map((s) => s.replace(from, to)),
    ),
    null,
  );
}

const vatSale = [
  "PINE STORE",
  "SALES RECEIPT",
  "Date. 12-Mar-23",
  "Time. 19:45",
  "Item Name Qty Price Total",
  "Linen shirt",
  "1234567890123 1 125.00 100.00",
  "Total Items 1",
  "Total Without VAT. LE 90.00",
  "Sales VAT (11%). LE 10.00",
  "Total Amount. LE 100.00",
  "Cash (EGP) LE 110.00",
  "Change back (Cash (EGP)) LE 10.00",
  "Congratulations! You have saved",
];
const missingPrintedCount = vatSale.map(row => row.replace("Total Items 1", "Total Items:"));
assert.equal(skuVatSale(p, missingPrintedCount), null);
const corroboratedUnits = missingPrintedCount.map(row => row.replace("1 125.00 100.00", "1 100.00 100.00"));
assert.equal(skuVatSale(p, corroboratedUnits)?.total, "100.00");
const wrappedTender = corroboratedUnits.flatMap(row => {
  if (row.startsWith("Cash (EGP) ")) return ["Cash (EGP)", "LE 110.00"];
  return [row.replace("Item Name", "Iten Nase").replace("Total Items", "Total Iteas").replace("Total Amount", "Total Auount")];
});
assert.deepEqual(skuVatSale(p, wrappedTender)?.items, skuVatSale(p, corroboratedUnits)?.items);
assert.equal(skuVatSale(p, wrappedTender.map(row => row.replace("LE 110.00", "LE 109.00"))), null);
assert.equal(skuVatSale(p, wrappedTender.map(row => row.replace("LE 110.00", "USD 110.00"))), null);
const splitHeading = corroboratedUnits.flatMap(row =>
  /^sales receipt$/i.test(row) ? ["SALEB", "RECEIPT"] : [row.replace("Total Items:", "Total Items.***. 1")],
);
assert.equal(skuVatSale(p, splitHeading)?.total, "100.00");
assert.equal(skuVatSale(p, splitHeading.map(row => row.replace("Items.***. 1", "Items.***. 3"))), null);
const vatBill = skuVatSale(p, vatSale);
assert.equal(vatBill?.billDate?.slice(0, 10), "2023-03-12");
assert.equal(vatBill?.items[0].amount, "100.00");
assert.equal(vatBill?.currency, "EGP");
assert.notEqual(
  inspectBankingScreenshot(vatSale.join("\n")).kind,
  "screen_only",
);
assert.equal(
  inspectBankingScreenshot("Congratulations! You have saved").kind,
  "screen_only",
);
for (const [from, to] of [
  ["Items 1", "Items 2"],
  ["LE 90.00", "LE 99.00"],
  ["LE 110.00", "LE 100.00"],
]) {
  assert.equal(
    skuVatSale(
      p,
      vatSale.map((s) => s.replace(from, to)),
    ),
    null,
  );
}
const classes = [
  "ST# 7 TR# 995",
  "SHIRT 123456789012 F4.00 X",
  "REDUCED TO CLEAR WAS 5.00",
  "BREAD O23456789012 F3.00 Y",
  "SUBTOTAL7.00",
  "TAX 1 5.0 % 0.20",
  "TAX 2 2.0 % 0.06",
  "TOTAL.o 7.26",
  "DEBIT TEND 7.26",
  "CHANGE DUE 0.00",
  "# ITEMS SOLD 2",
];
assert.deepEqual(
  classPricedRegister(p, classes)?.items.map((i) => i.amount),
  ["4.00", "3.00", "0.20", "0.06"],
);
for (const [from, to] of [
  ["5.0 %", "3.0 %"],
  ["SOLD 2", "SOLD 3"],
  ["3.00 Y", "3.00 X"],
  ["DUE 0.00", "DUE 0.01"],
]) {
  assert.equal(
    classPricedRegister(
      p,
      classes.map((s) => s.replace(from, to)),
    ),
    null,
  );
}

assert.deepEqual(
  resolveReceiptPurchaseDateRoles("Car wash code\nGood thru Tue 01/17/17"),
  { date: null },
);
assert.deepEqual(
  resolveReceiptPurchaseDateRoles(
    "Purchase date: 2026-04-10\nVoucher good thru 2026-04-11",
  ),
  { date: "2026-04-10" },
);

const joinedFare = fareSlip.join("\n")
  .replace(/\n\$/g, " $")
  .replace("PICK UP", "PICK P")
  .split("\n");
assert.equal(approvedTaxiFare({ ...p, currency: "USD" }, joinedFare)?.currency, "AUD");
assert.equal(approvedTaxiFare({ ...p, currency: "USD" }, [...joinedFare, "Currency conversion USD"]), null);
assert.equal(approvedTaxiFare({ ...p, currency: "CAD" }, joinedFare), null);
assert.equal(approvedTaxiFare({ ...p, currency: "USD" }, joinedFare.filter(s => s !== "INC GST")), null);

const localPrices = "Cairo, Egypt\nWater 600 ml 2.000@5.00 L.E 10 L.E\nJuice 2.000@10.00 L.E 20 L.E\nTotal: 30.00";
assert.equal(readPrintedReceiptCurrency(localPrices)?.currency, "EGP");
assert.equal(readPrintedReceiptCurrency(localPrices.replace("Cairo, Egypt", "Paris")), null);
assert.equal(readPrintedReceiptCurrency("Cairo, Egypt\nLE MONDE\nTotal: 30.00"), null);

const weightedRegister = [
  "Sales Receipt",
  "CAD",
  "Description Qty/Weight Amount",
  "Pears 0.250@8.00 CAD 2.00 CAD",
  "Tea 2.000@4.50 CAD 9.00 CAD",
  "Total: 11.00",
  "Cash 20.00 CAD",
  "Total tendered: 20.00",
  "Change due: -9.00",
];
const weightedItems = printedUnitExtensions(p, weightedRegister)?.items;
assert.deepEqual(
  weightedItems?.map((i) => [i.description, i.amount, i.quantity, i.unitPrice]),
  [
    ["Pears", "2.00", null, null],
    ["Tea", "9.00", 2, "4.50"],
  ],
);
for (const [from, to] of [
  ["@8.00", "@9.00"],
  ["-9.00", "-7.00"],
  ["CAD", "CAD USD"],
  ["0.250", "-0.250"],
]) {
  assert.equal(
    printedUnitExtensions(
      p,
      weightedRegister.map((s) => s.replace(from, to)),
    ),
    null,
  );
}
const cardSlip = [
  "Lake Cabs",
  "Ottawa, ON K1A 0A9",
  "Total $8.00",
  "Tip $1.00",
  "Credit Card Sale $9.00",
  "19-NOV-2024 02:40:00 PM",
  "$9.00",
  "Auth ID: 12345",
  "Thank you for choosing Lake Cabs.",
];
const cardResult = tippedCardSale(p, cardSlip);
assert.equal(cardResult?.total, "9.00");
assert.equal(cardResult?.tip, "1.00");
assert.equal(cardResult?.items[0]?.amount, "8.00");
for (const extra of ["Total $12.00", "Tip $2.00", "RETURN", "USD"]) {
  assert.equal(tippedCardSale(p, [...cardSlip, extra]), null);
}
assert.equal(
  tippedCardSale(
    p,
    cardSlip.filter((s) => s !== "$9.00"),
  ),
  null,
);

const itemizedCard = [
  "Lakeside Shop", "10 Cedar Road", "Ottawa, ON K1A 0A9",
  "19-Nov.-2024 02:39:00 PM", "Transaction 123456", "Coffee $5.00", "Tea $3.00",
  ...cardSlip.slice(2, 8),
];
assert.deepEqual(tippedCardSale(p, itemizedCard)?.items.map(i => [i.description, i.amount]),
  [["Coffee", "5.00"], ["Tea", "3.00"]]);
for (const bad of [
  itemizedCard.map(row => row.replace("Tea $3.00", "Tea $8.00")),
  itemizedCard.map(row => row.replace("Tea $3.00", "Payment $3.00")),
  itemizedCard.map(row => row.replace("19-NOV-2024", "20-NOV-2024")),
]) assert.equal(tippedCardSale(p, bad), null);
assert.match(String(parseBillDateFromText("19-Nov.-2024 02:39:00 PM")), /2024-11-19/);
assert.equal(parseBillDateFromText("Expiry 19-Nov.-2024"), null);
const pumpSlip = [
  "Lake Fuel",
  "150 Main St",
  "Honolulu, HI 96814",
  "Jun 15 12:47:59 2011",
  "Pump # 9",
  "Regular Unleaded",
  "Gallons 2.513",
  "Price/g $ 3.939",
  "Total $ 9.90",
];
assert.deepEqual(printedPumpSale(p, pumpSlip)?.items, [
  { description: "Regular Unleaded", amount: "9.90" },
]);
for (const [from, to] of [
  ["Total $ 9.90", "Total $ 9.91"],
  ["Jun 15", "Jun 31"],
  ["Gallons", "Litres"],
]) {
  assert.equal(
    printedPumpSale(
      p,
      pumpSlip.map((s) => s.replace(from, to)),
    ),
    null,
  );
}
assert.equal(printedPumpSale(p, [...pumpSlip, "Pre-authorization"]), null);

const logoRegister = [
  "HHARBOR",
  "GROCERY 5TORES",
  ...weightedRegister,
  "Thank you for shopping",
  "Harbor Market",
];
assert.equal(
  printedUnitExtensions({ ...p, merchantName: "HHARBOR" }, logoRegister)
    ?.merchantName,
  "HARBOR GROCERY STORES",
);
assert.equal(
  printedUnitExtensions({ ...p, merchantName: "HHARBOR" }, [
    ...logoRegister.slice(0, -1),
    "Anchor Market",
  ])?.merchantName,
  "HHARBOR",
);
const damagedCard = [
  "PORT CARS",
  "Ottawa, ON K1A 0A9",
  "PORT CARS Ottawa",
  "Total CA$S4.70",
  "Tip CA$S.47",
  "Credit Card Sale CAŞ60.17",
  "19-NOV-2024 04:57:11P",
  "CA$60.17| Method:",
  "Auth ID: 12345",
];
const correctedCard = tippedCardSale({ ...p, tip: "0.47" }, damagedCard);
assert.equal(correctedCard?.total, "60.17");
assert.equal(correctedCard?.items[0]?.amount, "54.70");
assert.equal(correctedCard?.tip, "5.47");
for (const [from, to] of [
  ["CA$60.17|", "CA$80.17|"],
  ["CA$S4.70", "CA$S3.70"],
  ["CARS Ottawa", "CARS Toronto"],
]) {
  assert.equal(
    tippedCardSale(
      p,
      damagedCard.map((s) => s.replace(from, to)),
    ),
    null,
  );
}
assert.equal(
  printedUnitExtensions({ ...p, currencyMentions: ["EUR"] }, weightedRegister),
  null,
);
const measuredText =
  "Description Qty. Price Amount\nSpring Water\n(P: 01) 7.60 Php39.45 Php300.00 V\nTotal (Incl. VAT) Php300.00\nSubtotal (12% VAT) Php267.86\nVAT Amount Php32.14\nPayment Cash tendered Php300.00";
const measuredPreview = {
  ...p,
  currency: "PHP",
  total: "300.00",
  subtotal: "267.86",
  tax: "32.14",
};
const measuredBackup = {
  currency: "PHP",
  total: 300,
  line_items: [
    {
      description: "Spring Water (P: 01)",
      quantity: 7.6,
      unit_price: 39.45,
      amount: 300,
      confidence_score: 95,
    },
  ],
};
assert.deepEqual(
  printedMeterCharge(measuredPreview, measuredText.split("\n"), measuredBackup)
    ?.items,
  [{ description: "Spring Water (P: 01)", amount: "300.00" }],
);
for (const [from, to] of [
  ["7.60", "7.50"],
  ["Php39.45", "Php38.45"],
  ["Water", "Syrup"],
  ["tendered Php300", "tendered Php290"],
]) {
  assert.equal(
    printedMeterCharge(
      measuredPreview,
      measuredText.replace(from, to).split("\n"),
      measuredBackup,
    ),
    null,
  );
}

assert.equal(
  printedMeterCharge({ ...p, currency: "PHP" }, measuredText.split("\n"))
    ?.total,
  "300.00",
);
assert.equal(
  printedMeterCharge(measuredPreview, [
    ...measuredText.split("\n"),
    "Payment Cash tendered Php298.00",
  ]),
  null,
);

const damagedStamp = "Date: 10O/16/2015";
assert.equal(
  recoverLabeledDate(damagedStamp, "Date: 10/16/2015"),
  "2015-10-16",
);
for (const date of [
  "Date: 10/16/2014",
  "Date: 10/17/2015",
  "Due Date: 10/16/2015",
  "Date: 09/16/2015",
]) {
  assert.equal(recoverLabeledDate(damagedStamp, date), null);
}
assert.equal(recoverLabeledDate("Date: 10O/06/2015", "Date: 10/06/2015"), null);
assert.equal(recoverLabeledDate("Date: 02O/30/2015", "Date: 02/30/2015"), null);

const countedTill = [
  "BAKED PEARS £1.25",
  "PEARS £1.25",
  "2 BALANCE DUE £2.50",
  "CASH £5.00",
  "CHANGE £2.50",
  "#004 12:01:30 29FEB2024",
];
const sterling = { ...p, currency: "GBP", billDate: null };
const counted = countedBalanceDue(sterling, countedTill);
assert.equal(counted?.items.length, 2);
assert.equal(counted?.billDate, "2024-02-29T00:00:00.000Z");
for (const [from, to] of [
  ["2 BALANCE", "1 BALANCE"],
  ["CHANGE £2.50", "CHANGE £2.51"],
  ["PEARS £1.25", "TAX £1.25"],
]) {
  assert.equal(
    countedBalanceDue(
      sterling,
      countedTill.map((row) => row.replace(from, to)),
    ),
    null,
  );
}
assert.equal(
  countedBalanceDue(
    sterling,
    countedTill.map((row) => row.replace("2024", "2023")),
  )?.billDate,
  null,
);
const cardBasket = [
  ...weightedRegister.slice(0, 5),
  "Tatal: 11.0)",
  "Credit card (chip): 11.00 CAD",
  "Total tendered: 11.0)",
  "Change due: 0.00",
  "Total items sold: 2",
];
assert.deepEqual(printedUnitExtensions(p, cardBasket)?.items, weightedItems);
for (const [from, to] of [
  ["chip): 11", "chip): 12"],
  ["Tatal: 11", "Tatal: 12"],
  ["sold: 2", "sold: 1"],
  ["due: 0.00", "due: 0.01"],
  ["0.250@8", "0.250@9"],
]) {
  assert.equal(
    printedUnitExtensions(
      p,
      cardBasket.map((row) => row.replace(from, to)),
    ),
    null,
  );
}

const damagedBasket = [
  "Harbor",
  "FOOD STORES",
  "Description Price Qty Total",
  "Tea LE1S.0 2 LE30.00",
  "Pears LE18. LEI8.0",
  "00",
  "Net Amount LE48.00",
  "Cash Tendered LE50.00",
  "Change Cash LE2.00",
];
const egypt = {
  ...p,
  merchantName: "Harbor",
  currency: "EGP",
  currencyMentions: ["EGP"],
};
assert.deepEqual(
  recoverDamagedPriceColumns(egypt, damagedBasket)?.items.map((x) => [
    x.description,
    x.amount,
  ]),
  [
    ["Tea", "30.00"],
    ["Pears", "18.00"],
  ],
);
for (const [from, to] of [
  ["LEI8.0", "LEI9.0"],
  ["Change Cash LE2", "Change Cash LE3"],
  ["LE48.00", "LE47.00"],
  ["LE30.00", "LE3?.00"],
]) {
  assert.equal(
    recoverDamagedPriceColumns(
      egypt,
      damagedBasket.map((row) => row.replace(from, to)),
    ),
    null,
  );
}
assert.equal(
  recoverDamagedPriceColumns(egypt, [
    ...damagedBasket.slice(0, 5),
    "Milk LE1.00",
    ...damagedBasket.slice(5),
  ]),
  null,
);
assert.equal(
  printedUnitExtensions(
    p,
    cardBasket.map((s) => s.replace("Qty/Weight", "QtyWeight")),
  )?.total,
  "11.00",
);

const terminalSlip = [
  "Transaction Record",
  "Harbor Cars",
  "12 MAIN ST NW",
  "HALIFAX NS",
  "Purchase",
  "Jun 14,2024 00:12:12",
  "Auth# 123456",
  "Amount $7.25",
  "Tip $1.50",
  "Total $8.75",
  "Approved",
];
const terminalBase = { ...p, currencyMentions: [], billDate: null };
assert.equal(
  terminalChargeSummary(terminalBase, terminalSlip)?.billDate,
  "2024-06-14T00:00:00.000Z",
);
assert.equal(
  terminalChargeSummary(terminalBase, terminalSlip)?.items[0].amount,
  "7.25",
);
for (const [from, to] of [
  ["NS", "NY"],
  ["Approved", "Declined"],
  ["Amount $7.25", "Amount $8.75"],
  ["Auth#", "ID:"],
  ["Jun 14", "Feb 31"],
]) {
  assert.equal(
    terminalChargeSummary(
      terminalBase,
      terminalSlip.map((row) => row.replace(from, to)),
    ),
    null,
  );
}

const brokenColumns = vatSale.flatMap((s) => {
  if (s.endsWith("Qty Price Total")) return ["Item Name Qty Price", "Total"];
  if (/^123456789/.test(s)) return ["1234567890123 1 125.00", "100.00"];
  if (s.startsWith("Total Items")) return ["Total Items.", "1"];
  if (/^Total Without|^Sales VAT|^Total Amount/.test(s)) return s.split(" LE ");
  return [s];
});
assert.equal(skuVatSale(p, brokenColumns)?.total, "100.00");
assert.equal(
  skuVatSale(
    p,
    brokenColumns.map((s) => (s === "90.00" ? "90.01" : s)),
  ),
  null,
);

const boxCell = (text: string, x: number, y: number, width = 0.12) => ({
  text,
  box: [x, y, x + width, y + 0.014] as [number, number, number, number],
});
const weightBlocks = [
  boxCell("Description", 0.1, 0.4),
  boxCell("Qty/Weight", 0.5, 0.41),
  boxCell("Amount", 0.8, 0.42),
  boxCell("Winter pears", 0.1, 0.44, 0.27),
  boxCell("0.250@8.00 CAD", 0.5, 0.45),
  boxCell("2.00 CAD", 0.8, 0.46),
  boxCell("Tea", 0.1, 0.48),
  boxCell("2.000@4.50 CAD", 0.5, 0.49),
  boxCell("9.00 CAD", 0.8, 0.5),
  boxCell("Total:", 0.5, 0.54),
];
assert.deepEqual(
  weightTableFromBlocks(p, weightBlocks, weightedRegister)?.items.map(
    (i) => i.description,
  ),
  ["Winter pears", "Tea"],
);
assert.equal(
  weightTableFromBlocks(
    p,
    weightBlocks.filter((c) => c.text !== "2.00 CAD"),
    weightedRegister,
  ),
  null,
);
assert.equal(
  weightTableFromBlocks(
    p,
    weightBlocks.map((b) =>
      b.text === "9.00 CAD" ? { ...b, text: "8.00 CAD" } : b,
    ),
    weightedRegister,
  ),
  null,
);
const partialLocal = ticket(["Cafe", "Unknown", "Grand Total L.E. 24.30"]);
const localPay = layoutSuggestion({...partialLocal,currency:"EGP",currencyMentions:["EGP"]});
assert.equal(localPay.total,"24.30");
assert.ok(localPay.itemAmountsNeedReview && localPay.requiresReview);
assert.equal(layoutSuggestion({...partialLocal,currency:"USD"}).total,null);
assert.equal(layoutSuggestion({...partialLocal,currency:"EGP",currencyMentions:[],currencySource:"user_default"}).total,null);

const branchReceipt = ["Harbor Store", "Sales Receipt", "Customer Name: Default",
  "Address: Default, Harbor Group, Boston, USA", "www.harbor-group.com"];
assert.equal(repeatedReceiptBrand("Harbor Store", branchReceipt), null);
assert.equal(repeatedReceiptBrand("A place to shop", branchReceipt), "Harbor Group");
assert.equal(repeatedReceiptBrand("A place to shop", branchReceipt.map(row => row.replace("Customer Name: Default", "Customer Name: Customer A"))), null);

const trip = [
  "City Rides",
  "August 19, 2024",
  "Total $15.00",
  "Trip fare $10.00",
  "Subtotal $10.00",
  "Booking fee $2.50",
  "Airport fee $2.50",
  "Payments",
  "Visa",
  "$15.00",
];
const dated = { ...p, billDate: "2024-08-19T00:00:00Z" };
assert.deepEqual(
  tripBreakdown(dated, trip)?.items.map((i) => i.amount),
  ["10.00", "2.50", "2.50"],
);
assert.equal(tripBreakdown(dated, trip.slice(0, -1)), null);
assert.equal(
  tripBreakdown(
    dated,
    trip.filter((r) => !r.startsWith("Airport")),
  ),
  null,
);
assert.equal(tripBreakdown({ ...dated, currency: "EGP" }, trip), null);
assert.equal(
  tripBreakdown(
    dated,
    trip.map((r) => r.replace("Subtotal $10", "Subtotal $12")),
  ),
  null,
);
const columns = [
  "Small Shop",
  "Description Price Qty Total",
  "===== =====",
  "Green Tea LE7.00 1 LE7.0o",
  "Water 1.5 LE7.00 1 LE7.00",
  "Total Amount LE14.00",
  "Net Amnount LE14.00",
  "Cash(Egypt) Tendered LE100.00",
  "Change Cash(Egypt) LE86.00",
];
const egyptColumnInput = { ...p, currency: "EGP", currencyMentions: ["EGP"] };
assert.deepEqual(
  recoverDamagedPriceColumns(egyptColumnInput, columns)?.items.map(
    (i) => i.description,
  ),
  ["Green Tea", "Water 1.5"],
);
assert.equal(
  recoverDamagedPriceColumns(
    egyptColumnInput,
    columns.map((r) => r.replace("Amnount LE14", "Amnount LE12")),
  ),
  null,
);

const stampedBasket = [
  "XCEDAR", "FOOD 5TORÉS", "Date: 23/712023 Time: 9:17:39 A",
  ...columns.slice(1).map(line => line.replace("Qty", "aty").replace("LE7.0o", "LE7.00*")),
  "Thank you for shopping", "Cedar Market"
];
const unfilled = {...egyptColumnInput, merchantName: "XCEDAR", billDate: null};
const stamped = recoverDamagedPriceColumns(unfilled, stampedBasket);
assert.equal(stamped?.merchantName, "CEDAR FOOD STORES");
assert.equal(stamped?.billDate, "2023-07-23T00:00:00.000Z");
assert.equal(stamped?.items.length, 2);
assert.equal(recoverDamagedPriceColumns(unfilled, [...stampedBasket, "Date: 22/07/2023"])?.billDate, null);
assert.equal(recoverDamagedPriceColumns(unfilled, stampedBasket.map(row => row.replace("23/712023", "31/212023")))?.billDate, null);
assert.equal(recoverDamagedPriceColumns(unfilled, stampedBasket.map(row => row.replace("Cedar Market", "Other Store")))?.merchantName, "XCEDAR");
assert.equal(recoverDamagedPriceColumns(unfilled, stampedBasket.map(row => row.replace("LE86.00", "LE87.00"))), null);

const tiltedCoffee = [
  "Qty Item Price",
  "1 Coffee EGP 40.00",
  "Almond Milk EGP 10.00",
  "Full Cream 120",
  "Subtotal EGP 43.86",
  "VAT(14.0%) EGP 6.14",
  "Total EGP 50,.00",
  "Payment - Cash EGP 50.00",
  "Products Count 1",
];
assert.deepEqual(
  inclusivePriceTable(egyptColumnInput, tiltedCoffee)?.items.map(
    (i) => i.description,
  ),
  ["Coffee", "Almond Milk Full Cream 120"],
);
assert.equal(
  inclusivePriceTable(
    egyptColumnInput,
    tiltedCoffee.map((r) => r.replace("Cash EGP 50", "Cash EGP 49")),
  ),
  null,
);
assert.equal(
  inclusivePriceTable(
    egyptColumnInput,
    tiltedCoffee.map((r) => r.replace("Count 1", "Count 2")),
  ),
  null,
);

const offsetBoxes = Array.from({ length: 5 }, (_, i) => {
  const top = 0.1 + i * 0.1;
  return [
    {
      text: "Product " + i,
      box: [0.1, top, 0.25, top + 0.025] as [number, number, number, number],
    },
    {
      text: i + ".50",
      box: [0.7, top + 0.028, 0.8, top + 0.053] as [
        number,
        number,
        number,
        number,
      ],
    },
  ];
}).flat();
const pairs = alignReceiptPriceRows(offsetBoxes);
assert.deepEqual(
  pairs.map((row) => row.text),
  Array.from({ length: 5 }, (_, i) => "Product " + i + " " + i + ".50"),
);
assert.deepEqual(pairs[0].box, [0.1, 0.1, 0.8, offsetBoxes[1].box[3]]);
assert.deepEqual(alignReceiptPriceRows(offsetBoxes.slice(0, 6)), []);
assert.equal(tripBreakdown(dated, [...trip, "Mastercard", "$15.00"]), null);

for (const [mark, code] of [
  ["E£", "EGP"],
  ["EG£", "EGP"],
  ["HK$", "HKD"],
  ["A$", "AUD"],
  ["C$", "CAD"],
]) {
  assert.equal(normalizeCurrencyCode(mark), code);
  assert.equal(
    readPrintedReceiptCurrency("Total " + mark + " 32.00")?.currency,
    code,
  );
}
assert.equal(normalizeCurrencyCode("£"), "GBP");
const rideSubject = "Your Sunday evening trip with City Rides";
const rideEmail = [
  "Mail",
  rideSubject,
  "CITY RIDES",
  "Thanks for choosing City Rides, Alex",
];
assert.equal(repeatedReceiptBrand(rideSubject, rideEmail), "City Rides");
assert.equal(repeatedReceiptBrand(rideSubject, rideEmail.slice(0, -1)), null);
assert.equal(repeatedReceiptBrand("Regional Taxi", rideEmail), null);
const detachedPriceColumn = vatSale.flatMap((row) => {
  if (row === "Item Name Qty Price Total")
    return ["Total (", "Item Name Qty Price"];
  if (row.startsWith("123456789")) return ["1234567890123 125.00", "100.00"];
  return [row.replace("Total Amount.", "Total Andunt.")];
});
assert.equal(skuVatSale(p, detachedPriceColumn)?.items[0]?.amount, "100.00");
assert.equal(
  skuVatSale(
    p,
    detachedPriceColumn.filter((row) => row !== "100.00"),
  ),
  null,
);
const inventoryReceipt = [
  "City Shop",
  "COTTON SHIRT",
  "1234567 E£ 199.00",
  "RFID : 00002677",
  "Total ES 199. 00",
  "1 Item(s)",
  "Card E 199.00",
  "RATE VAT AMT AMT EXCL",
  "14% E£ 24.44 E£ 174.56",
];
const inventoryInput = { ...dated, currency: "EGP", currencyMentions: ["EGP"] };
assert.deepEqual(taggedInventorySale(inventoryInput, inventoryReceipt)?.items, [
  { description: "COTTON SHIRT", amount: "199.00" },
]);
for (const other of ["Card E 198.00", "2 Item(s)", "14% E£ 24.44 E£ 174.55"]) {
  const index = other.startsWith("Card")
    ? 6
    : other.startsWith("2 Item")
      ? 5
      : 8;
  assert.equal(
    taggedInventorySale(
      inventoryInput,
      inventoryReceipt.map((r, i) => (i === index ? other : r)),
    ),
    null,
  );
}

const stackedHeading = [
  {text: "Faded", box: [0.3, 0.10, 0.70, 0.14], confidence: 0.22},
  {text: "Harbor Books", box: [0.31, 0.15, 0.69, 0.19], confidence: 0.97},
  {text: "12 Bridge Street", box: [0.2, 0.21, 0.8, 0.23], confidence: 0.92},
  {text: "Sales Receipt", box: [0.3, 0.30, 0.7, 0.34], confidence: 0.90},
];
assert.equal(stackedLogoSuggestion("Faded", stackedHeading), "Harbor Books");
assert.equal(stackedLogoSuggestion("Faded", [{...stackedHeading[0], confidence: 0.91}, ...stackedHeading.slice(1)]), null);
for (const change of [{confidence: 0.45}, {text: "Best Quality"}]) {
  assert.equal(stackedLogoSuggestion("Faded", [stackedHeading[0], {...stackedHeading[1], ...change}, ...stackedHeading.slice(2)]), null);
}
assert.equal(singlePrintedPurchaseDate("Date 17-Oct.-2023"), "2023-10-17T00:00:00.000Z");
assert.equal(singlePrintedPurchaseDate("SKU 755-17-Oct.-2023-B"), null);

const idExample = {
  ...dated, items: [
    {description: "Card No", amount: "4738.65"},
    {description: "Card No", amount: "21.00"},
    {description: "Card Holder", amount: "16.00"},
    {description: "Taxi No", amount: "7969.00"},
  ],
};
const terminalPreview = {...dated, items: [], reviewOnlyItems: [
  {description: "TAXI NO", amount: "12.35"}, {description: "MID", amount: "47690.71"},
  {description: "STAN", amount: "12.48"}, {description: "Trip fare", amount: "12.48"},
]};
const terminalRows = ["TAXI NO 001235", "MID 04769071", "STAN O01248 AUTH 706108", "TID P6599250", "APPROVED 0000"].map(text => ({text}));
assert.deepEqual(excludeIdentifierItems(terminalPreview, terminalRows).reviewOnlyItems, terminalPreview.reviewOnlyItems.slice(-1));
assert.equal(excludeIdentifierItems(terminalPreview, [{text:"MID 04769071"}]), terminalPreview);
const filteredIds = excludeIdentifierItems(idExample, [{text: "Card No 473865**********"}, {text: "TAXI NO T7969"}]);
assert.deepEqual(filteredIds.items, idExample.items.slice(1,3));
assert.equal(excludeIdentifierItems(idExample, [{text: "Card No replacement 473865"}]), idExample);

assert.deepEqual(excludeIdentifierItems({...dated, items: [
  {description: "DATE 10:54am TID", amount: "65902.13"}, {description: "FARE INC GST", amount: "170.00"},
]}, [{text: "TID P6590213"}]).items, [{description: "FARE INC GST", amount: "170.00"}]);

for (const parts of [["2", "pcs @ 4.00 8.00"], ["pcs @ 4.00 8.00", "2"]]) {
  assert.deepEqual(numberedProductBasket(egp, numbered.flatMap(r => r.startsWith("2 pcs") ? parts : [r]))?.items,
    numberedProductBasket(egp, numbered)?.items);
}
assert.equal(numberedProductBasket(egp, numbered.flatMap(r => r.startsWith("2 pcs") ? ["pcs @ 4.00 8.00", "3"] : [r])), null);
const splitInventory = inventoryReceipt.flatMap(r => r === "1234567 E£ 199.00" ? ["E£ 199.00", "1234567"] : [r])
  .map(r => r.replace("Total ES 199. 00", "Tota1 ES 199. O0").replace("1 Item(s)", "1 Item (s)"));
assert.deepEqual(taggedInventorySale({...inventoryInput, billDate:null}, splitInventory)?.items,
  [{description:"COTTON SHIRT", amount:"199.00"}]);
assert.equal(taggedInventorySale(inventoryInput, splitInventory.map(r=>r.replace("E£ 199.00","E£ 119.00"))),null);

const cashMeter = ["Terminal", "Thank you for using Harbor Cabs", "TAXINVOICE", "** CASH RECEIPT",
  "TAXI NO T123", "ABN 12345678901", "PICK UP Quay", "DROP OFF Station", "FARE INC GST $42.00", "TOTAL $42 00"];
const ausMeter = {...dated, currency:"AUD", currencyMentions:["AUD"]};
assert.equal(approvedTaxiFare(ausMeter, cashMeter)?.merchantName, "Harbor Cabs");
assert.deepEqual(approvedTaxiFare(ausMeter, cashMeter)?.items, [{description:"FARE INC GST",amount:"42.00"}]);
for (const bad of [cashMeter.slice(0,-1), [...cashMeter,"TOTAL $45.00"], cashMeter.map(s=>s.replace("42 00","40 00")),
  cashMeter.map(s=>s.replace("PICK UP Quay","Surcharge $2.00"))]) assert.equal(approvedTaxiFare(ausMeter,bad),null);

const cardMeter = ["TAX INVOICE","TAXI NO T1234","ABN 12345678901","PICK UP Plaza","DROP OFF Ferry",
  "FARE INC GST $34.00","SERVICE FEE $2.00","SVC FEE GST 0.20","TOTAL $36.20",
  "TID 1234567","PURCHASE AUD 36.20","APPROVED 0000"];
assert.deepEqual(approvedTaxiFare(ausMeter, cardMeter)?.items.map(item=>item.amount), ["34.00","2.00","0.20"]);
for(const bad of [cardMeter.map(s=>s.replace("36.20","63.20")), cardMeter.map(s=>s.replace("APPROVED","DECLINED")),
  cardMeter.concat("PURCHASE AUD 36.20"), cardMeter.map(s=>s.replace("SVC FEE GST","TOTAL"))])
  assert.equal(approvedTaxiFare(ausMeter,bad),null);

const regionalRide = ["Harbor Transport Total AS16.50","December 5, 2024","Total A$16.50",
  "Trip fare A$10.00","Subtotal A$10.00","Wait Time AS1.25","Harbor Toll","North A$5.25",
  "Payments","Pay Apple Pay Visa 1234 A$16.50"];
const rideAud = {...dated, currency:"AUD",currencyMentions:["AUD"],billDate:null};
const regionalBill = tripBreakdown(rideAud, regionalRide);
assert.deepEqual(regionalBill?.items.map(i => [i.description, i.amount]), [
  ["Trip fare","10.00"],["Wait Time","1.25"],["Harbor Toll North","5.25"],
]);
assert.equal(regionalBill?.merchantName,"Harbor Transport");
assert.equal(regionalBill?.billDate,"2024-12-05T00:00:00.000Z");
for(const bad of [regionalRide.map(r=>r.replace("Visa 1234 A$16.50","Visa 1234 A$15.50")),
  regionalRide.map(r=>r.replace("A$5.25","A$5.15")), regionalRide.map(r=>r.replace("Harbor Toll","Refund"))])
  assert.equal(tripBreakdown(rideAud,bad),null);

const regionalFee = regionalRide.map(row=>row.replace("Wait Time","Waiting Fee"));
assert.equal(tripBreakdown({...rideAud,serviceCharge:"1.25"},regionalFee)?.total,"16.50");
assert.equal(tripBreakdown({...rideAud,serviceCharge:"1.20"},regionalFee),null);

const above = ["Harbor Apparel","12 Cedar Road","ITEM# QTY PRICE","123456 2 10.00","RIBBED",
 "CREW SOCKS","234567 1 3.00","GIFT BAG","3 Unit(s) Subtotal: 23.00","20% VAT: 3.83","RECEIPT TOTAL: 23.00"];
const apparel = priceAboveDescription({...dated,merchantName:"CREW SOCKS"}, above);
assert.equal(apparel?.merchantName,"Harbor Apparel");
assert.deepEqual(apparel?.items.map(row=>[row.description,row.amount]),[["RIBBED CREW SOCKS","20.00"],["GIFT BAG","3.00"]]);
for (const bad of [above.map(row=>row.replace("3 Unit(s)","2 Unit(s)")),above.map(row=>row.replace("2 10.00","2 11.00")),
  above.filter(row=>row!=="GIFT BAG"),above.concat("Refund 23.00")]) assert.equal(priceAboveDescription(dated,bad),null);

const staggeredMeter = ["SEABIRD", "CABS", "THANK YOU FOR", "USING SEABIRD CABS", "TAX INVOICE", "TAXI NO 0123", "DROP OFF CITY",
  "FARE INC GST", "SERVICE FEE $30.00", "SERVICE FEE $2.00", "GST", "$0.20", "TOTAL $32.20", "AUD 32.20", "PURCHASE", "APPROVED 0000"];
const staggeredPreview = {...p, currency: "AUD", currencyMentions:["AUD"]};
const parked = approvedTaxiFare(staggeredPreview, staggeredMeter);
assert.deepEqual(parked?.items.map(item => [item.description,item.amount]), [["FARE INC GST","30.00"],["SERVICE FEE","2.00"],["SERVICE FEE GST","0.20"]]);
assert.equal(parked?.merchantName, "SEABIRD CABS");
for (const [before, after] of [["AUD 32.20","AUD 31.20"],["$0.20","$0.10"],["GST","TIP"],["APPROVED 0000","DECLINED"]]) {
  assert.equal(approvedTaxiFare(staggeredPreview, staggeredMeter.map(row => row === before ? after : row)), null);
}

assert.equal(singlePrintedPurchaseDate("DATE/TIME 24/07,24 09:23"), "2024-07-24T00:00:00.000Z");
assert.equal(singlePrintedPurchaseDate("DATE/TIME 04/07,24 09:23"), null);
assert.equal(singlePrintedPurchaseDate("DATE/TIME 31/02,24 09:23"), null);
assert.equal(singlePrintedPurchaseDate("Expiry Date 24/07,24 09:23"), null);
assert.equal(singlePrintedPurchaseDate("DATE/TIME 24/07,24 09:23\n2024-07-26"), null);

const twoLineLogo = ["HC", "Harbor", ...cardMeter.slice(0, 1), "DATE/TIME 24/07,24 09:23", ...cardMeter.slice(1)];
const invoiceTitle = {...ausMeter, billDate:null, merchantName:"TAXI NVOICE"};
assert.equal(approvedTaxiFare(invoiceTitle, twoLineLogo)?.merchantName, "HC Harbor");
assert.equal(approvedTaxiFare(invoiceTitle, twoLineLogo)?.billDate, "2024-07-24T00:00:00.000Z");
assert.equal(approvedTaxiFare({...invoiceTitle,merchantName:"Harbor Transport"}, twoLineLogo)?.merchantName, "Harbor Transport");

// A sideways camera photo can have tall optical boxes but correctly ordered
// native word rows. Group the source boxes into logical purchase rows.
import {orderAndroidReceiptLines, orderReceiptOpticalLines} from "../../shared/receipt-optical-rows";
{
  const upright = Array.from({length: 7}, (_, i) => [
    {text: "Product " + i, box: [0.1, 0.1*i, 0.45, 0.1*i+0.03] as [number,number,number,number]},
    {text: i + ".00", box: [0.8, 0.1*i, 0.92, 0.1*i+0.03] as [number,number,number,number]},
  ]).flat();
  const rows = upright.filter((_, i) => i % 2 === 0);
  for (const clockwise of [true, false]) {
    const turn = (row: typeof upright[number]) => {
      const [l,t,r,b] = row.box;
      const box: typeof row.box = clockwise ? [1-b,l,1-t,r] : [t,1-r,b,1-l];
      return {...row,box};
    };
    const photo = upright.map(turn);
    assert.equal(orderAndroidReceiptLines(photo, rows.map(turn)), orderReceiptOpticalLines(upright));
    assert.equal(orderAndroidReceiptLines(photo, rows.slice(0,3).map(turn)), orderReceiptOpticalLines(photo));
  }
  assert.equal(orderAndroidReceiptLines(upright, rows), orderReceiptOpticalLines(upright));
}

const giftIssue = ["Store", "30.00 N", "Gift Card", "Card No.: 12345678XXXX", "Balance: 30.00",
  "Auth No. : 009876", "Redeemable for Merchandise only", "Subtotal $30.00", "Total $30.00",
  "Sold: 1 Returned: 0 Deleted: 0", "Debit $30.00", "Gift Card Issue 01"];
assert.deepEqual(issuedGiftCard(p, giftIssue)?.items, [{description:"Gift Card",amount:"30.00"}]);
for (const updated of [giftIssue.filter(row=>!row.startsWith("Gift Card Issue")), [...giftIssue, "Fee 3.00"],
    giftIssue.map(row=>row.replace("Balance: 30.00","Balance: 35.00")), giftIssue.map(row=>row.replace("Sold: 1", "Sold: 2")),
    giftIssue.map(row=>row.replace("Debit $30.00","Gift Card $30.00"))]) {
  assert.equal(issuedGiftCard(p,updated),null);
}

const wrapCash = ["Local Market", "Item Description Amount", "345 Sparkling Water LE.12 50", "Edition/250",
  "345 Sparkling Water LE.12.50", "Edition/250", "222 Green Tea L.E.5.00", "ml",
  "Total LE.30.00", "VAT LE.1.50", "CASH Tendered LE.40.00", "Change Due L.E.10.00"];
assert.deepEqual(catalogCashBasket(egp, wrapCash)?.items, [
  {description:"Sparkling Water Edition/250",amount:"12.50"}, {description:"Sparkling Water Edition/250",amount:"12.50"},
  {description:"Green Tea ml",amount:"5.00"},
]);
for (const rows of [wrapCash.map(row=>row.replace("12 50","12 55")), wrapCash.map(row=>row.replace("10.00","1.00")),
    wrapCash.map(row=>row.replace("Edition/250","Reference No. 250"))]) assert.equal(catalogCashBasket(egp,rows),null);

const cashRide=["Harbor Cars January 6, 2024","Here's your receipt for your ride,", "Total EGP 35.00",
  "Trijp fare EGP 35.00","Subtotal EGP 35.00","Payments","Cash","EGP 35.00","1/6/24 9:42 PM"];
const datedCashRide=tripBreakdown({...egp,billDate:null},cashRide);
assert.deepEqual(datedCashRide?.items,[{description:"Trip fare",amount:"35.00"}]);
assert.equal(datedCashRide?.billDate,"2024-01-06T00:00:00.000Z");
assert.equal(datedCashRide?.merchantName,"Harbor Cars");
for(const rows of [[...cashRide,"Cash","EGP 2.00"],cashRide.map(row=>row==="EGP 35.00"?"EGP 34.00":row),
  cashRide.map(row=>row.replace("January 6","January 32"))]) assert.equal(tripBreakdown({...egp,billDate:null},rows),null);

const repeatedMeter = ["HC","Harbor","THANK YOU FOR USING HC HARBOR","TAXINVOICE",
  ...cardMeter.slice(1).filter(row=>!row.startsWith("ABN")).map(row=>row.replace("$34.00","S34 00").replace("$36.20","$36 20"))];
const statedFare = approvedTaxiFare(ausMeter,repeatedMeter);
assert.deepEqual(statedFare?.items.map(row=>row.amount),["34.00","2.00","0.20"]);
assert.equal(statedFare?.merchantName,"HC Harbor");
for (const rows of [repeatedMeter.map(row=>row.replace("USING HC HARBOR","USING OTHER CABS")),
  repeatedMeter.map(row=>row.replace("S34 00","S34 09")),repeatedMeter.filter(row=>!row.startsWith("PURCHASE"))]) {
  assert.equal(approvedTaxiFare(ausMeter,rows),null);
}
