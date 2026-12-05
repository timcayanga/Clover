import assert from "node:assert/strict";
import { regionalSuggestion } from "../lib/regional-receipt";
import { parseReceiptPhotoText } from "../lib/split-bill";
import { singleReadReceiptPreview } from "../lib/device-receipt";
const base = {
  ...parseReceiptPhotoText("", "MYR"),
  currency: "MYR",
  currencyWarning: null,
  total: null,
  billDate: null,
  merchantName: null,
  items: [],
};
const read = (text: string, currency = "MYR", date = true) =>
  regionalSuggestion(text, { ...base, currency }, date);
const shop = "Market Sdn Bhd\n04/07/2025\n";
const sale =
  shop + "TOTAL (Inclusive of GST) RM 23. 40\nGST Summary\nTotal 22.00";
const result = read(sale);
assert.equal(result.total, "23.40");
assert.equal(result.billDate, "2025-07-04");
assert.equal(result.merchantName, "Market Sdn Bhd");
assert.ok(
  result.requiresReview &&
    result.itemAmountsNeedReview &&
    result.confidence <= 45,
);
assert.equal(read(sale, "MYR", false).billDate, null);
assert.equal(read(sale + "\n05/07/2025").billDate, null);
assert.equal(read(sale.replace("04/07", "31/02")).billDate, null);
for (const t of [
  "Subtotal 9.00",
  "Total GST 9.00",
  "TOTAL\nCash 9.00",
  "TOTAL 8.00\nTOTAL 9.00",
  "Accepted total 9.00",
  "TOTAL -9.00",
  "Total USD 9.00",
  "Refund\nTotal 9.00",
])
  assert.equal(read(shop + t).total, null, t);
assert.equal(read(sale, "PHP").total, null);
const food =
  "Tea 15.000\nTea 15.000\nSubtotal 30.000\nService 3.000\nPB1 3.300\nGrand Total\nRp 36.300\nCash 50.000";
const bill = read(food, "IDR");
assert.equal(bill.total, "36300.00");
assert.deepEqual(
  bill.items.map((i) => i.amount),
  ["15000.00", "15000.00"],
);
assert.equal(bill.serviceCharge, "3000.00");
assert.equal(bill.tax, "3300.00");
assert.equal(read(food.replace("36.300", "37.300"), "IDR").items.length, 0);
assert.equal(read("Tea 12.50\nTOTAL Rp 12.50", "IDR").total, null);
assert.equal(
  singleReadReceiptPreview(
    "Tea 15,000\nTea 15,000\nTOTAL 30,000\nCASH 30,000",
    "IDR",
  ).total,
  "30000.00",
);
console.log("Regional receipt review checks passed");

// Spatial text from the Android failure, stripped of personal and register IDs.
import { readDamagedMenuRegister } from "../../shared/register-preview";
import { parseDeviceReceipt } from "../lib/device-receipt";
const register = [
  "DIRTY HAHDS",
  "Manila Philippines",
  "Recept Date: 2026.1 i.19 190432",
  "SALES INVOICE",
  "Item Price Qty Amount",
  "MEAL Tombik S95.00 1 595.00",
  "MEAL Tombik 595.00 595.00",
  "MEAL Tombik 595 00 595 00",
  "Mezze Platter 399.00 399 0O",
  "Falafel 260.00 260.00",
  "SUBTOTAL: 218214",
  "12% VAT: 261.86",
  "Service Charge (8%) 17457",
  "TOTAL: 2,618.57",
  "GCASH_HT P2,618.57",
  "VATable sales 2,182.14",
  "VAT Amount 261.86",
].join("\n");
const menu = readDamagedMenuRegister(register, []);
assert.equal(menu?.merchantName, "DIRTY HANDS");
assert.equal(menu?.items.length, 5);
assert.equal(menu?.serviceCharge, "174.57");
assert.equal(menu?.total, "2618.57");
assert.equal(
  readDamagedMenuRegister(register.replace("399 0O", "398 0O"), []),
  null,
);
assert.equal(
  readDamagedMenuRegister(register.replace("P2,618.57", "P2,618.58"), []),
  null,
);
const scan = (text: string) =>
  parseDeviceReceipt(
    {
      primary: {
        version: 1,
        source: "google_mlkit",
        durationMs: 500,
        text,
        pagesRead: 1,
        totalPages: 1,
        complete: true,
      },
    },
    "PHP",
  );
assert.equal(scan(register)?.preview.billDate, "2026-11-19");
assert.equal(scan(register)?.reliable, false);
assert.equal(scan(register)?.preview.requiresReview, true);
assert.notEqual(
  scan(register.replace("1 i.19", "0 i.32"))?.preview.billDate,
  "2026-01-32",
);
assert.notEqual(
  scan(register + "\nSale Date: 2025-10-01")?.preview.billDate,
  "2026-11-19",
);
import { decimalReceiptSuggestion } from "../lib/decimal-receipt";
const european = (text: string) =>
  decimalReceiptSuggestion(text, {
    ...base,
    currency: "PHP",
    currencyMentions: [],
  });
const coffee =
  "Espresso 2,50\nEspresso 2,50\nPain 3,00\nTOTAL TTC 8,00 €\nCarte 8,00";
assert.equal(european(coffee).currency, "EUR");
assert.equal(european(coffee).items.length, 3);
assert.equal(european(coffee).total, "8.00");
assert.equal(
  european(coffee.replace("Pain 3,00", "Pain 2,00")).items.length,
  0,
);
assert.equal(european(coffee + "\nTOTAL 9,00").total, null);
assert.equal(european(coffee + "\nUSD 9.00").total, null);
assert.equal(european(coffee.replace("€", "")).total, null);
assert.equal(european("CHF\nZu zahlen\n1’230.00").total, "1230.00");
assert.equal(european("EUR\nSubtotal 23,55\nTotal TVA 4,20").total, null);
assert.deepEqual(
  european("Tea\n2,00\nJam\n3,00\nTotal EUR 5,00").items.map(
    (i) => i.description,
  ),
  ["Tea", "Jam"],
);
assert.equal(european("Payment\n5,00\nTotal EUR 5,00").items.length, 0);
const suggested = (amount: string) =>
  decimalReceiptSuggestion(coffee, {
    ...base,
    currencyMentions: [],
    items: [{ description: "Original", amount }],
  });
assert.equal(suggested("4.00").items.length, 3);
assert.equal(suggested("8.00").items[0].description, "Original");
const tender = shop + "Grand Total RM39,00\nCash RM50.00\nChange RM11.00";
assert.equal(read(tender).total, "39.00");
assert.equal(read(tender.replace("11.00", "10.00")).total, null);
assert.equal(read(tender.split("Change")[0]).total, null);
assert.equal(read(tender.replace("39,00", "39 00")).total, "39.00");
assert.equal(
  read(tender.replace("39,00", "39.00") + "\nUSD 12.00").total,
  null,
);
import { pesoPayableForReview as payable } from "../lib/printed-payable";
assert.equal(
  payable("Total Tax 1.20\nTotal PHP 12.00\nTotal No. of Items 2.00"),
  "12.00",
);
assert.equal(payable("VAT\nAnount Due P23. 10"), "23.10");
assert.equal(payable("Total PHP 1,200,00\nTotal Paid PHP1,200.00"), "1200.00");
for (const t of [
  "Total PHP 1,200,00",
  "VAT\nTotal 12.00\nAmount due 13.00",
  "VAT\nTotal Tax 4.00",
  "VAT\nTotal 40.00\nVisa 20.00",
  "Refund\nTotal PHP 20.00",
  "USD\nTotal PHP 20.00",
  "VAT\nTotal 20.00\nGrand Total ???",
])
  assert.equal(payable(t), null, t);
import { recoverQuantityTable } from "../lib/printed-payable";
const cell = (text: string, y: number, right = false) => ({
  text,
  box: [right ? 0.72 : 0.1, y, right ? 0.85 : 0.49, y + 0.02] as [
    number,
    number,
    number,
    number,
  ],
});
const table = [
  cell("Qty Description", 0.11),
  cell("Amount", 0.1, true),
  cell("2.00 Tea", 0.21),
  cell("40.00", 0.2, true),
  cell("1.00 Ice", 0.24),
  cell("1.00 Cake", 0.27),
  cell("60.00", 0.26, true),
  cell("Sub-total", 0.31),
  cell("100.00", 0.3, true),
];
assert.deepEqual(recoverQuantityTable(table, "100.00"), [
  { description: "Tea", quantity: 2, amount: "40.00" },
  { description: "Cake", quantity: 1, amount: "60.00" },
]);
assert.equal(recoverQuantityTable(table, "90.00"), null);
assert.equal(
  recoverQuantityTable([...table, cell("1.00 Bread", 0.21)], "100.00"),
  null,
);
assert.equal(
  recoverQuantityTable(
    table.filter((l) => l.text !== "60.00"),
    "100.00",
  ),
  null,
);
import { containsPrintedAmount } from "../lib/printed-payable";
for (const t of ["Rp1.230.000", "1,230,000.00", "1 230 000,00", "1230000"])
  assert.ok(containsPrintedAmount(t, "1230000.00"), t);
assert.equal(
  containsPrintedAmount("Register 91230000 3.00", "1230000.00"),
  false,
);
assert.equal(containsPrintedAmount("1230000.01", "1230000.00"), false);
assert.equal(
  read(shop + "TOTAL RM42.88\nROUNDING RMO.02\nCASH RM42.90").total,
  "42.90",
);
assert.equal(
  read(shop + "TOTAL RM42.88\nROUNDING RMO.02\nCASH RM45.00").total,
  null,
);
assert.equal(
  read(shop + "Total Amount RM6.69\nett Total RM6.\nCash RM6.70").total,
  null,
);
assert.equal(payable("VAT\nTOTAL\n260.00"), null);
