import {
  crossRegister,
  reconcilePhotoEvidence,
} from "../lib/receipt-cross-register.server";
import { pricedMenu } from "../lib/receipt-priced-menu";
import { pairedPostage } from "../lib/receipt-postage";
import assert from "node:assert/strict";
import {
  weekdayStamp,
  datedRegister,
  offsetMenu,
  countedMenu,
  extendPrintedHeading,
  balancedColumns,
  cashColumn,
  printedFields,
  supportedPhoneTable,
} from "../lib/receipt-balanced-columns";
import { parseReceiptPhotoText } from "../lib/split-bill";
import { receiptNonMerchantText } from "../../shared/split-bill-experience";
const euro =
  "Cafe North\n17-12-24 21:14\nTea 2.00 € 2,00\nCoffee € 3,50\nTotal: € 5,50\nTVA 21 % 4,55";
const base = {
  ...parseReceiptPhotoText(euro, "EUR"),
  merchantName: "Cafe North",
  currency: "EUR",
  currencyWarning: null,
  billDate: "2024-12-17T00:00:00.000Z",
  total: "5.50",
  tax: null,
  tip: null,
  serviceCharge: null,
  discount: null,
  rounding: null,
};
const table = balancedColumns(base, euro)!;
assert.deepEqual(
  table.items.map((i) => i.description),
  ["Tea", "Coffee"],
);
assert(supportedPhoneTable(table, euro));
assert(!supportedPhoneTable({ ...table, items: table.items.slice(1) }, euro));
for (const bad of [
  euro + "\nTotal: € 6,50",
  euro.replace("3,50", "3,51"),
  euro.replace("Tea", "Cash"),
  euro.replace("Coffee", "Discount"),
  euro.replace("2.00", "4.00"),
])
  assert.equal(balancedColumns(base, bad), null, bad);
const cash =
  "RESTORAN\nGREEN LEAF\n10 Jalan Utama\nTea RM 2.00\nTea RM 2.00\nITEMS 2\nCASH\nRM 4. 0O";
const my = { ...base, currency: "MYR", merchantName: "RESTORAN", total: null };
const paid = cashColumn(my, cash)!;
assert.equal(paid.merchantName, "RESTORAN GREEN LEAF");
assert.equal(paid.items.length, 2);
assert.equal(paid.total, "4.00");
assert(supportedPhoneTable(paid, cash));
for (const bad of [
  cash + "\nChange 1.00",
  cash.replace("ITEMS 2", "ITEMS 3"),
  cash.replace("4. 0O", "5.00"),
])
  assert.equal(cashColumn(my, bad), null);
const blank = {
  ...base,
  items: [],
  currency: "USD",
  currencyMentions: [],
  currencySource: "user_default" as const,
  billDate: null,
};
const uk = "London\nVAT No: 123 4567 89\nDate: 03/04/2024";
assert.equal(printedFields(blank, uk).currency, "GBP");
assert.equal(printedFields(blank, uk).billDate?.slice(0, 10), "2024-04-03");
assert.equal(
  printedFields({ ...blank, currencyMentions: ["USD"] }, uk).currency,
  "USD",
);
assert.equal(
  printedFields(blank, "Total LE 40.00\nCash 40.00").currency,
  "EGP",
);
assert.equal(printedFields(blank, "LE CAFE\nTotal 40.00").currency, "USD");
assert(receiptNonMerchantText("DINE-IN Table: 3", ""));
const visual = {
  confidence_score: 92,
  total: 5.5,
  line_items: [
    { description: "Tea", amount: 2, confidence_score: 95 },
    { description: "Coffee", amount: 3.5, confidence_score: 94 },
  ],
};
const recovered = reconcilePhotoEvidence(blank, euro, "", visual);
assert.equal(recovered.items.length, 2);
assert(recovered.requiresReview && recovered.itemAmountsNeedReview);
assert.equal(
  reconcilePhotoEvidence(blank, euro, "", { ...visual, total: 6 }).items.length,
  0,
);
assert.equal(
  reconcilePhotoEvidence(blank, euro, "", { ...visual, confidence_score: 30 })
    .items.length,
  0,
);
assert.equal(
  reconcilePhotoEvidence(blank, euro.replace("3,50", "3,51"), "", visual).items
    .length,
  0,
);
assert.deepEqual(
  reconcilePhotoEvidence(table, euro, "", visual).items,
  table.items,
);
console.log(
  "Balanced columns, duplicate rows, tender, location, date, review and conflict guards passed.",
);

const menu =
  "Price Amount\nJuice 2.50 5.00\nTea 1.00 1.00\nQty :3\nSubtotal 6.00\nTotal 6.00";
const empty = { ...blank, total: null };
assert.deepEqual(
  countedMenu(empty, menu)?.items.map((i) => i.description),
  ["2 × Juice", "Tea"],
);
for (const bad of [
  menu.replace(":3", ":2"),
  menu.replace("2.50", "2.40"),
  menu.replace("Tea", "Payment"),
  menu.replace("Subtotal 6", "Subtotal 7"),
])
  assert.equal(countedMenu(empty, bad), null);
assert.equal(
  extendPrintedHeading("Green", "Green\nHill\n123 Main", "Green Hill Bakery"),
  "Green Hill Bakery",
);
assert.equal(
  extendPrintedHeading("Green", "Green\nPark", "Green Hill Bakery"),
  "Green",
);
assert.equal(printedFields(blank, uk + "\nUSD").currency, "USD");
assert.equal(
  printedFields(blank, uk, { transaction_date: "2023-04-03" }).billDate,
  null,
);
for (const v of [
  { ...visual, subtotal: 7 },
  { ...visual, confidence_score: "bad" },
  {
    ...visual,
    line_items: [{ description: "Tea", amount: 5.5, confidence_score: 95 }],
  },
  {
    ...visual,
    line_items: visual.line_items.map((i) => ({
      ...i,
      description: "Unknown",
    })),
  },
])
  assert.equal(reconcilePhotoEvidence(blank, euro, "", v).items.length, 0);
const optical = (text: string, y: number, right = false) => ({
  text,
  box: [right ? 0.74 : 0.1, y, right ? 0.91 : 0.45, y + 0.016] as [
    number,
    number,
    number,
    number,
  ],
  confidence: 0.96,
});
const tilted = [
  optical("1 Juice", 0.2),
  optical("1 Tea", 0.24),
  optical("Food", 0.34),
  optical("Tax", 0.41),
  optical("Total Due", 0.46),
  optical("3.00", 0.23, true),
  optical("2.00", 0.27, true),
  optical("5.00", 0.37, true),
  optical("0.50", 0.43, true),
  optical("5.50", 0.48, true),
];
const aligned = offsetMenu(empty, tilted)!;
assert.deepEqual(
  aligned.items.map((i) => i.description),
  ["Juice", "Tea", "Tax"],
);
assert.equal(aligned.total, "5.50");
assert(aligned.requiresReview && aligned.itemAmountsNeedReview);
for (const bad of [
  tilted.slice(1),
  tilted.slice(0, -1),
  [...tilted, optical("Payment", 0.29)],
  tilted.map((l) => (l.text === "5.00" ? { ...l, text: "4.00" } : l)),
])
  assert.equal(offsetMenu(empty, bad), null);
const roast = {
  ...base,
  items: [
    { description: "Roast Potatoes", amount: "2.00" },
    { description: "Coffee", amount: "3.50" },
  ],
};
assert.equal(
  reconcilePhotoEvidence(
    roast,
    "Roast Potatoes 2.00\nGreen Beans\nCoffee 3.50",
    "",
    visual,
  ).items[0].description,
  "Roast Potatoes Green Beans",
);
assert.equal(
  reconcilePhotoEvidence(
    roast,
    "Roast Potatoes 2.00\nCash\nCoffee 3.50",
    "",
    visual,
  ).items[0].description,
  "Roast Potatoes",
);

const overnight =
  "Jalan Central\nGST RM\nDate: 10-03-2018 23:03\nClosed: 11-03-2018 00:32";
assert.equal(
  datedRegister(overnight, "2018-03-10")?.slice(0, 10),
  "2018-03-10",
);
assert.equal(datedRegister(overnight, "2018-03-11"), null);
assert.equal(datedRegister(overnight.replace("Closed", "Sale")), null);
assert.equal(datedRegister("Date: 10-03-2018 23:03"), null);
assert.equal(datedRegister(overnight.replace("10-03", "31-02")), null);
const quantity = reconcilePhotoEvidence(
  roast,
  "Qty Price Amount\n2 Roast Potatoes 1.00 2.00",
  "",
  visual,
);
assert.equal(quantity.items[0].description, "2 × Roast Potatoes");
assert.equal(
  reconcilePhotoEvidence(
    roast,
    "Qty Price Amount\n2 Roast Potatoes 1.50 2.00",
    "",
    visual,
  ).items[0].description,
  "Roast Potatoes",
);

const register =
  "Green Cafe # 123\n8/16/2024\nSubtotal 5.00\nTax\nTotal 5.50\nCash 6.00\nChange 0.50";
const device = "8/16/2024\n1 Juice 3.00\n1 Tea 2.00\nSubtotal";
const summary = {
  merchant_raw: "Green Cafe",
  transaction_date: "2024-08-16",
  confidence_score: 90,
  total: 5.5,
  subtotal: 5,
  tax: 0.5,
  line_items: [{ description: "Juice" }, { description: "Tea" }],
};
assert.equal(crossRegister(empty, register, device, summary).items.length, 2);
assert.equal(
  crossRegister(empty, register.replace("0.50", "0.40"), device, summary),
  empty,
);
assert.equal(
  crossRegister(empty, register, device.replace("Tea", "Coffee"), summary),
  empty,
);
const grocery =
  "Green\nFarm Market\nREG 08-16-2024\n2.15\nApples $1.00\n1 Tea $2.00\n1 Tea $2.00\n0.25\nRice $1.00\nTL $6.00\nCREDIT $6.00";
const basket = {
  ...summary,
  merchant_raw: "Green Farm Market",
  tax: null,
  subtotal: 6,
  total: 6,
};
assert.equal(
  crossRegister(empty, grocery, grocery.replace("Market", "MARKET"), basket)
    .items.length,
  4,
);
assert.equal(
  crossRegister(empty, grocery, grocery.replace("Rice", "Beans"), basket),
  empty,
);
assert.equal(crossRegister(empty, grocery, grocery, basket), empty);

assert.equal(weekdayStamp("MON JANUARV 1,2024")?.slice(0, 10), "2024-01-01");
assert.equal(weekdayStamp("TUE JANUARV 1,2024"), null);
assert.equal(weekdayStamp("MON JANUARV 1,2024", "2023-01-01"), null);
const spell = {
  ...roast,
  items: [
    { description: "Apple Jurce", amount: "2.00" },
    { description: "Tea", amount: "3.50" },
  ],
};
assert.equal(
  reconcilePhotoEvidence(
    spell,
    "Apple Juice 2.00",
    "1 Apple Juice $2.00",
    visual,
  ).items[0].description,
  "Apple Juice",
);
assert.equal(
  reconcilePhotoEvidence(
    spell,
    "Apple Juice 2.00",
    "1 Apple Juice $3.00",
    visual,
  ).items[0].description,
  "Apple Jurce",
);
const postage =
  "North Station\nTown, NY 12345\n04/10/2024 09:30 AM\nSales Receipt\nDescription Qty Price Price\n" +
  ["East", "West"]
    .map(
      (city) =>
        city +
        ", NY 11111 $2.00\nZone-2\nMail\nExpected Delivery Day Friday\nUSPS Tracking # 123456789\nIssue Postage: $2.00\n",
    )
    .join("") +
  "Total:\n$4.00\nPaid by:\n$4.00\nVISA";
const witness = "Other OCR\n" + postage;
const post = { ...empty, merchantName: "North Station" };
assert.deepEqual(
  pairedPostage(post, postage, witness)?.items.map((i) => i.description),
  ["East, NY Zone-2 Mail", "West, NY Zone-2 Mail"],
);
assert.equal(
  pairedPostage(post, postage, witness.replace("4.00", "5.00")),
  null,
);
assert.equal(
  pairedPostage(
    post,
    postage.replace("Issue Postage: $2", "Issue Postage: $3"),
    witness,
  ),
  null,
);
assert.equal(pairedPostage(post, postage, postage), null);

assert.equal(
  extendPrintedHeading(
    "Cafe Hill",
    "Cafe Hill operated by West Corp",
    "Cafe Hill operated by West Corp",
  ),
  "Cafe Hill",
);
const menuText =
  "Cafe North\nVEN 18 AVR 2014 21:35\nNom P.U TOTAL\n2 Tea 4.00 9.00\nCoffee 3.00 3.00\nTOTAL EURO 11.00\nTVA 1.00\nRESTE A PAYER 11.00";
const french = { ...empty, currency: "EUR" };
const proof = "Cafe North\n2 Tea 4.00";
const frenchTable = pricedMenu(french, menuText, proof)!;
assert.equal(frenchTable.items[0].amount, "8.00");
assert(frenchTable.requiresReview && frenchTable.itemAmountsNeedReview);
for (const bad of [
  menuText.replace("VEN", "LUN"),
  menuText.replace("11.00", "12.00"),
  menuText.replace("9.00", "9.01"),
  menuText.replace("3.00 3.00", "3.00 4.00"),
])
  assert.equal(pricedMenu(french, bad, proof), null);
assert.equal(pricedMenu(french, menuText, "Cafe North"), null);
