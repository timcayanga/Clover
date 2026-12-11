import assert from "node:assert/strict";
import { parseReceiptPhotoText } from "../lib/split-bill";
import {
  pairedExtendedCash,
  retainPrintedUnits,
  extendedCash,
  singlePack,
  alternatingFiscal,
  cashWithModifiers,
  pairedRegisterReview,
  registerReview,
  cleanMenuGlyphs,
  inclusiveStockRows,
  pairedStockRows,
} from "../lib/receipt-register-review";
const p = {
  ...parseReceiptPhotoText("Cafe\nTea 10.00", "USD"),
  merchantName: "Cafe",
  currency: "USD",
  currencySource: "user_default" as const,
  currencyMentions: [],
  currencyWarning: null,
  total: null,
  discount: null,
  serviceCharge: null,
  tip: null,
  tax: null,
  rounding: null,
  invoiceSuggestion: null,
  billDate: null,
};
const receipt =
  "Cafe\n1 Coffee 6.00\n1 Rice 4.00\nSTTL 10.00\n108 SVC CHG 1.00\n78 GST 0.77\nTOTAL 11.77";
const r = registerReview(p, receipt)!;
assert.deepEqual(
  r.items.map((i) => i.description),
  ["Coffee", "Rice", "10% SVC CHG", "7% GST"],
);
assert.equal(r.total, "11.77");
assert(r.requiresReview && r.itemAmountsNeedReview);
for (const bad of [
  receipt + "\nTOTAL 12.00",
  receipt.replace("108", "158"),
  receipt.replace("Rice", "Cash"),
  receipt.replace("4.00", "3.99"),
  receipt.replace("10.00", "11.00"),
  receipt + "\nRefund",
])
  assert.equal(registerReview(p, bad), null);
assert.equal(registerReview({ ...p, total: "12.00" }, receipt), null);
const double =
  "Cafe\n2 Coffee @ 4.00 B.00\n1 Rice 2.00\nSubtotal 10.00\nTax 1.00\nTotal 11.00";
assert.equal(registerReview(p, double)?.items[0].amount, "8.00");
assert.equal(registerReview(p, double.replace("4.00", "3.00")), null);
const stock =
  "Shop Ltd (1234-X)\n1x 123456789 2.00SR\nSoap\n1x 987654321 4.00SR\nBread\nSub-total 6.00\nTotal Sales Incl GST 6.00\nTotal After Adj Incl GST 6.00\nCASH 10.00\nItemCount 2 Change Amt: 4.00\n14/03/2024 18:30";
assert.equal(inclusiveStockRows(p, stock)?.total, "6.00");
assert.equal(
  pairedStockRows(p, stock, stock.replace("Bread", "Braad"))?.items.length,
  2,
);
for (const bad of [
  stock,
  stock.replace("987654321", "987654322"),
  stock.replace("4.00SR", "5.00SR"),
  stock.replace("Amt: 4", "Amt: 3"),
  stock.replace("ItemCount 2", "ItemCount 3"),
])
  assert.equal(pairedStockRows(p, stock, bad), null);
const spell = cleanMenuGlyphs({
  ...p,
  items: [{ description: "Rice Bow1 SKU101", amount: "2.00" }],
});
assert.equal(spell.items[0].description, "Rice Bowl SKU101");
assert(spell.requiresReview);

const a = receipt
  .replace("Cafe", "Cafe\nApril 14, 2024")
  .replace("1 Coffee", "2 (Large) Coffee Bun");
const b = a.replace("Coffee Bun", "Coffee 8un").replace("108 SVC", "10% SVC");
assert.equal(
  pairedRegisterReview(p, b, a)?.items[0].description,
  "2 (Large) Coffee Bun",
);
for (const bad of [
  b,
  b.replace("2 (Large)", "3 (Large)"),
  b.replace("2024", "2023"),
  b.replace("Cafe", "Bar"),
  b.replace("8un", "Cup"),
])
  assert.equal(pairedRegisterReview(p, b, bad), null);
for (const bad of [
  receipt.replace("1 Coffee", "Cake 5.00\n1 Coffee"),
  receipt.replace("Rice", "-Rice"),
])
  assert.equal(registerReview(p, bad), null);
const fiscal =
  "Shop\nEURO\nPane 2,00\n1,50\nLatte\n1,50\nLatte\nTOTALE € 5,00\n5,00\nCONTANTE\nPZ.3\nSCONTRINO FISCALE";
const eur = { ...p, currency: "EUR" };
assert.deepEqual(
  alternatingFiscal(eur, fiscal)?.items.map((i) => i.description),
  ["Pane", "Latte", "Latte"],
);
assert.equal(alternatingFiscal(eur, fiscal.replace("PZ.3", "PZ.2")), null);
assert.equal(alternatingFiscal(eur, fiscal.replace("2,00", "2,01")), null);
const cash =
  "Cafe\nSdn Bhd (123-X)\nDate: 2024/01/23 12:45\nBlack tea 1 RM3.00\n:M1lk\nBread 1 RM2.00\nTotal after Rounding RM5.00\nCASH RM10.00\nChange RM5.00";
const myr = { ...p, currency: "MYR" };
assert.equal(
  cashWithModifiers(myr, cash)?.items[0].description,
  "Black tea :Milk",
);
assert.equal(cashWithModifiers(myr, cash)?.merchantName, "Cafe Sdn Bhd");
for (const bad of [
  cash.replace("Change RM5", "Change RM4"),
  cash.replace("01/23", "02/31"),
  cash.replace("Bread", "Discount"),
])
  assert.equal(cashWithModifiers(myr, bad), null);
assert(pairedStockRows(p, "*\n" + stock, stock.replace("Bread", "Braad")));
const egypt =
  "Cairo Egypt\nDescription Qty Weight Amount\nTea 2.000@5.00 L.E 10 L.E\n1.000@1.00\nMilk 1 L.E\nL.E\nTotal: 11.00\nCash: 11.00 L.E\nChange Due: 0.00\nSubtotal: 10.00\nVAT: 1.00";
const egp = { ...p, currency: "EGP" };
assert.equal(extendedCash(egp, egypt)?.items.length, 2);
for (const bad of [
  egypt.replace("2.000", "3.000"),
  egypt.replace("VAT: 1", "VAT: 2"),
  egypt.replace("Cash: 11", "Cash: 12"),
])
  assert.equal(extendedCash(egp, bad), null);
const changeSlip = egypt.replace("Cash: 11.00 L.E\nChange Due: 0.00", "Cash: 20.00 L.E\nTotal Tendered: 20.00\nChange Due: -9.00");
assert.equal(extendedCash(egp, changeSlip)?.total, "11.00");
assert.equal(extendedCash(egp, changeSlip.replace("-9.00", "-8.00")), null);
assert.equal(extendedCash(egp, changeSlip.replace("Total Tendered: 20.00", "Total Tendered: 30.00")), null);
const pack =
  "Description Qty U. price Total TAX\nTea (4 BTL\n2 x 3.00 6.00 SR\nTotal (Excluding GST): 5.00\nTOTAL: 6.00";
assert.equal(
  singlePack({ ...p, total: "6.00" }, pack)?.items[0].amount,
  "6.00",
);
assert.equal(
  singlePack({ ...p, total: "6.00" }, pack.replace("2 x", "3 x")),
  null,
);
const dated = egypt.replace("Egypt", "Egypt\nDate: 2024-02-12");
const wrongSymbol = {
  ...egp,
  billDate: "2024-02-12T00:00:00.000Z",
  currency: "GBP",
};
assert.equal(
  pairedExtendedCash(wrongSymbol, dated.replace("L.E", "£.E"), dated)?.currency,
  "EGP",
);
assert.equal(pairedExtendedCash(wrongSymbol, dated + "\nGBP", dated), null);
const service = double.replace("Tax", "Service Charge 10%");
const visual = {
  ...p,
  total: "11.00",
  serviceCharge: "1.00",
  items: [
    { description: "Coffee @ 4.00", amount: "8.00" },
    { description: "Rice", amount: "2.00" },
  ],
};
const restored = retainPrintedUnits(
  visual,
  service,
  service.replace("B.00", "8.00"),
);
assert.equal(restored.items[0].description, "2 Coffee @ 4.00");
assert.equal(restored.serviceCharge, null);
assert.equal(restored.items.length, 3);
assert.equal(
  retainPrintedUnits(visual, service, service.replace("10%", "15%")),
  visual,
);

console.log(
  "Register arithmetic, charged rows, stock alignment and review safeguards passed",
);
