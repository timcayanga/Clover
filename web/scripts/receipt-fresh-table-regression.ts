import {
  needsStrongerPhotoRead,
  percentConfidence,
  inclusiveCash,
  contactHeading,
  retainSaleEvidence,
  printedSummary,
  provincialMenu,
  sidewaysTender,
  registerPrint,
  boundedMenu,
  settlementPrint,
  diningPrint,
} from "../lib/receipt-fresh-table";
import {
  phoneTable,
  incompleteOrder,
  reviewInvoice,
  pairedRegisterExtensions,
} from "../lib/receipt-fresh-table";
import assert from "node:assert/strict";
import {
  phonePrintHints,
  settledPrint,
  phoneSubtotal,
  crossCheckFresh,
} from "../lib/receipt-fresh-table";
import { classifyUnsettledPurchaseDocument as unsettled } from "../lib/purchase-document-payment";
import { encodeLocalReceiptOcr as raw } from "../lib/local-receipt-ocr-envelope";
import type { ReceiptPreviewResult } from "../lib/split-bill";
const p = {
  items: [],
  participants: [],
  splitAllocations: [],
  currency: "USD",
  currencyMentions: [],
  merchantName: "Cafe",
  billDate: "2020-01-01",
  confidence: 90,
  backupParser: { schemaValidated: true },
} as unknown as ReceiptPreviewResult;
const cash =
  "Cafe\nCUSTOMER COPY\nInvoice # 45\nDate 1 Jan 20\n1 Soup 3.00\n1 Tea 2 00\nBALANCE DUE €5.00\nIncludes VAT\nCash 5.00\nTENDERED €5.00";
assert.equal(unsettled(cash), null);
assert.equal(settledPrint(p, cash)?.currency, "EUR");
assert.equal(settledPrint(p, cash)?.requiresReview, true);
for (const bad of [
  cash + "\nUNPAID",
  cash + "\nBalance Due 5.00",
  cash.replace("Cash 5", "Cash 1"),
  cash + "\nDECLINED",
  cash + "\nPayment pending",
]) {
  assert.ok(unsettled(bad));
  assert.equal(settledPrint(p, bad), null);
}
assert.equal(settledPrint(p, cash.replace("Soup 3", "Soup 8")), null);
assert.equal(settledPrint({ ...p, total: "9" }, cash), null);
assert.equal(settledPrint({ ...p, participants: ["A"] }, cash), null);
const table =
  "Oak Store #12\nCoffee 2.00\nMilk 1.00\nSubtotal 3.00\nTax 0.30\nTotal 3.30";
assert.equal(phoneSubtotal(p, table)?.items.length, 2);
assert.equal(phoneSubtotal(p, table)?.merchantName, "Oak");
for (const bad of [
  table.replace("Milk 1", "Milk 2"),
  table + "\nTip 1.00",
  table + "\nTotal 9.00",
  table.replace("0.30", "0.50"),
])
  assert.equal(phoneSubtotal(p, bad), null);
const french =
  "Cafe\nTable 7\nSoup 2.00 *4.00\nTea 1.50 *1.50\nSous total *5.50\nTOTAL EURO *5.50\nTVA 0.50";
assert.equal(settledPrint(p, french)?.items[0].amount, "4.00");
assert.equal(settledPrint(p, french)?.tax, null);
assert.equal(settledPrint(p, french.replace("*4.00", "*3.00")), null);
const tip =
  "Tea 3.00\nSubtotal 3.00\nTax 0.30\nTotal 3.30\nTip 0.70\nTotal 4.00\nTender:\nVISA 4.00";
const visual = {
  total: 4,
  tip: 0.7,
  line_items: [{ description: "Tea", amount: 3 }],
};
const before = { ...p, total: "3.30" };
const check = (text: string) =>
  crossCheckFresh(before, raw({ text }), undefined, visual);
assert.equal(check(tip).total, "4.00");
assert.equal(check(tip).tip, "0.70");
assert.equal(check(tip.replace("VISA 4", "VISA 3")).total, "3.30");
assert.equal(check(tip.replace("Tax 0.30", "Tax 0.90")).total, "3.30");
assert.equal(before.total, "3.30");

assert.ok(unsettled(cash.replace("Soup 3", "Soup 8")));
assert.equal(phoneSubtotal(p, table + "\nRefund $3.30"), null);
const single = {
  ...p,
  total: "4.00",
  merchantName: "Oak",
  items: [{ description: "IR T", amount: "4.00" }],
};
const book =
  "South Valley\nBlue Sky Book\n98765432 IR T 4.00\nSubtotal 4.00\nwww.oak.com";
const match = (other: string) =>
  crossCheckFresh(single, raw({ text: book }), raw({ text: other }), {
    total: 4,
    merchant_raw: "South Valley",
  });
assert.equal(match(book).merchantName, "Oak");
assert.equal(match(book).items[0].description, "Blue Sky Book");
assert.equal(match(book.replace("Sky", "Sea")).items[0].description, "IR T");

const paid = "Cafe\nTotal\n$12.00\nTender Visa\n$12.00";
assert.equal(phonePrintHints(p, paid).total, "12.00");
assert.ok(phonePrintHints(p, paid).requiresReview);
for (const bad of [
  paid + "\nTotal 5.00",
  paid + "\nDeclined",
  paid + "\nSubtotal 10.00\nTax 1.00",
  paid.replace("Visa\n$12", "Visa\n$10"),
])
  assert.equal(phonePrintHints(p, bad), p);
assert.equal(phonePrintHints(before, paid).total, "3.30");

const nl =
  "Shop\nTravel case\nArtikelnummer: ABC\nPer stuk BTW% Aantal\n20,0% 1\n€ 5,00 € 1,00 € 6,00\nPrijs ex BTW BTW Totaal\n€ 5,00 € 1,00 € 6,00\nVisa € 6,00\nTotaal betaalmiddel € 6,00\n€ 0,00";
const european = { ...p, currency: "EUR" as const };
assert.equal(settledPrint(european, nl)?.tax, "1.00");
assert.equal(settledPrint(european, nl.replace("Visa € 6", "Visa € 5")), null);
assert.equal(settledPrint(european, nl.replace("1,00", "2,00")), null);

const products =
  "SHOP\n123456789 BLUE TOP $2.00\n223456788 SOCKS $3.00\n333456787 BELT $4.00\nSUBTOTAL $9.00\nDistrict 1% on $9.00 $0.09\nTRANSACTION FEE\nT = FL TAX 6% on $9.09 $0.55\nTOTAL $9.64\nVISA CHARGE $9.64";
const pair = (text: string) =>
  pairedRegisterExtensions(
    { ...p, receiptText: raw({ text: products }) },
    raw({ text }),
  );
assert.equal(pair(products)?.items.length, 4);
assert.equal(pair(products)?.total, "9.64");
assert.ok(pair(products)?.requiresReview);
for (const bad of [
  products.replace("BELT", "SHOES"),
  products.replace("$2.00", "$2.01"),
  products.replace("333456787", "333456781"),
  products + "\nVOID",
])
  assert.equal(pair(bad), null);
const cross = (text: string, second: string, items: typeof single.items) =>
  crossCheckFresh({ ...single, items }, raw({ text }), raw({ text: second }), {
    total: 4,
  });
const food = "Menu\nDb1-Db1 4.00";
const damaged = [{ description: "Db1-Db1 (+ Side)", amount: "4.00" }];
assert.equal(
  cross(food, "Dbl-Dbl\n4.00", damaged).items[0].description,
  "Dbl-Dbl (+ Side)",
);
assert.equal(
  cross(food, "Dbl-Dbl\n5.00", damaged).items[0].description,
  damaged[0].description,
);
assert.equal(
  cross("Model\n" + food, "Dbl-Dbl\n4.00", damaged).items[0].description,
  damaged[0].description,
);
const gross =
  "Oak\nTicket de caisse\nX12345\nTravel Bag\nTotal_[1] € 12.00\nVisa € 12.00\nMontant Net: total hors TVA 10.00\n=VAT 2.00\nwww.oak.com";
const wrong = { ...european, merchantName: "Travel Bag" };
assert.equal(settledPrint(wrong, gross)?.merchantName, "Oak");
assert.equal(settledPrint(wrong, gross.replace("oak.com", "mall.com")), null);
const qc =
  "Operator #X12345\nCafe Bleu\nAirport Lounge\nA0031'21 6:29PM\n1 TEA 4.00\nSOUS-TOTAL 4.00\n4.00 T.P.S. 12345 0.20\n4.00 T.V.Q. 23456 0.40\nMONTANT PAYÉ 4.60\nXXXX\nVISA 4.60";
const verified = crossCheckFresh(
  { ...p, billDate: null, merchantName: "Operator Cafe Bleu" },
  raw({ text: qc }),
  raw({ text: qc }),
  { total: 4.6, transaction_date: "2021-08-31" },
);
assert.equal(verified.merchantName, "Cafe Bleu");
assert.equal(verified.currency, "CAD");
assert.equal(verified.billDate?.slice(0, 10), "2021-08-31");
assert.equal(verified.items.length, 3);

const bar =
  "Garden\nFresh Goods\nBranch: Cairo\nProduct Price\nRed Tulips\n[123456789012]\n2 X 5.00 10.00\nTotal 10.00\nGrand Total 10.00\nPaid By: Cash Paid Amount: 10.00 Change: 0.00\n20 100 000 0000\nTheGardenStore.com @ TheGardenShop";
const local = {
  ...p,
  merchantName: "Fresh Goods",
  currencySource: "user_default" as const,
};
assert.equal(settledPrint(local, bar)?.currency, "EGP");
assert.equal(settledPrint(local, bar)?.merchantName, "The Garden");
assert.equal(settledPrint(local, bar)?.items[0].description, "Red Tulips");
assert.equal(
  settledPrint(local, bar.replace("Cairo", "Unknown"))?.currency,
  "USD",
);
assert.equal(
  settledPrint(local, bar.replace("TheGardenStore", "Other"))?.merchantName,
  "Fresh Goods",
);
assert.equal(settledPrint(local, bar.replace("2 X", "3 X")), null);
assert.equal(
  settledPrint(local, bar.replace("Amount: 10", "Amount: 11")),
  null,
);

const street = "Canal Road 21";
const shop = "Bon\nTulip Store\n" + street + "\nwww.tulip.com\n" + nl;
assert.equal(
  settledPrint({ ...european, merchantName: street }, shop)?.merchantName,
  "Tulip Store",
);
assert.equal(
  settledPrint(
    { ...european, merchantName: street },
    shop.replace("tulip.com", "other.com"),
  )?.merchantName,
  street,
);

const gst =
  "Garden SDN BHD\nTAX INVOICE\nTulips\nAB10\n12345678 2 X 3.00 6.00\nItem(s) : 1 Qty(s) : 2\nTotal Incl. GST RM 6.00\nCASH RM 10.00\nCHANGE RM 4.00\n12-06-21 11:25";
const invoice = (text: string) =>
  crossCheckFresh(
    { ...p, currency: "MYR", billDate: null },
    raw({ text }),
    undefined,
    {
      merchant_raw: "Garden SDN BHD",
      transaction_date: "2021-06-12",
      subtotal: 5,
      tax: 1,
      total: 6,
      line_items: [],
    },
  );
assert.equal(invoice(gst).items[0].description, "Tulips");
for (const bad of [
  gst.replace("2 X", "3 X"),
  gst.replace("4.00", "5.00"),
  gst.replace("12-06", "13-06"),
])
  assert.equal(invoice(bad).items.length, 0);
console.log("Fresh receipt checks passed");

// A single priced row can match the subtotal without being a duplicate.
{
  const t = "Cafe\n1 Lunch 5.00\nSubtotal 5.00\nTax 0.40\nTotal 5.40";
  assert.equal(phoneTable(p, t)?.total, "5.40");
  assert.equal(phoneTable(p, t.replace("5.40", "5.41")), null);
  assert.equal(phoneTable(p, "Deposit 1.00\n" + t), null);
  const order =
    "CHECK #11 DATE 2/5/19\nTABLE #1\nITEMS ORDERED AMOUNT\n1 Tea 1.00\n2 Pie 6.00";
  assert.equal(incompleteOrder(p, order)?.items.length, 2);
  assert.equal(incompleteOrder(p, order)?.total, null);
  assert.equal(incompleteOrder(p, order)?.requiresReview, true);
  assert.equal(incompleteOrder(p, order + "\nPaid 7.00"), null);
  const invoice =
    "Invoice\nSeller: Client:\nNo. Description Qty UM Net price Net worth VAT [%] Gross worth\n1 Paper 2.00 each 1.00 2.00 10% 2.20\nSUMMARY\nTotal $ 2.00 $ 0.20 $ 2.20";
  const read = (text: string) =>
    reviewInvoice({ ...p, receiptText: raw({ text }) }, text, "USD");
  assert.equal(read(invoice)?.total, null);
  assert.equal(read(invoice)?.items.length, 2);
  assert.equal(read(invoice)?.requiresReview, true);
  assert.equal(read(invoice.replace("2.00 each", "3.00 each")), null);
  assert.equal(read(invoice.replace("0.20", "0.21")), null);
  const grocery =
    "METRO\nmetro-markets.com\n19073\nDescription Qty/Kg Price Total\nMilk 2 2.00 4.00\n-----\nTotal 4.00\nCash Tendered 10.00\nChange Cash 6.00\nRoundoff Cash 0.00\n# No. of Items 1\nPrices include VAT";
  const till = { ...p, currencySource: "user_default" as const };
  assert.equal(settledPrint(till, grocery)?.currency, "EGP");
  assert.notEqual(
    settledPrint(till, grocery.replace("19073", ""))?.currency,
    "EGP",
  );
  assert.notEqual(settledPrint(till, grocery + "\nUSD")?.currency, "EGP");
  assert.equal(settledPrint(till, grocery.replace("6.00", "7.00")), null);
}

// Do not lose an independently balanced register table when vision reads
// the label but omits the extension. A conflicting price cannot correct it.
{
  const text =
    "Bright SDN BHD\nTAX INVOICE\nCable 28\nAB01\n1234567 2 x 5.30 10.60\nItem(s) : 1 Qty(s) : 2\nTotal Incl, GST06% RM 10.60\nCASH RM 20.00\nCHANGE RM 9.40\n14-03-18 15:30";
  const read = (amount: number | null) =>
    crossCheckFresh(
      { ...p, currency: "MYR", billDate: null },
      raw({ text }),
      undefined,
      {
        merchant_raw: "Bright SDN BHD",
        transaction_date: "2018-03-14",
        subtotal: 10,
        tax: 0.6,
        total: 10.6,
        line_items: [{ description: "Cable 2S", amount, confidence_score: 90 }],
      },
    );
  assert.equal(read(null).items[0]?.description, "Cable 2S");
  assert.equal(read(11).items[0]?.description, "Cable 28");
}

// Each table must reconcile independently. Reject altered prices, dates,
// quantities, mismatched cash and tender rows duplicated as purchases.
{
  const till =
    "Feedback survey.shop.com\nShop\nST# 123 OP# 3 TR# 45\nSoap 012345678901 3.00 X\nSoap 012345678901 3.00 X\nSUBTOTAL 6.00\nTAX 1 5.000 % 0.30\nTOTAL 6.30\n# ITEMS SOLD 2";
  const result = registerPrint(p, till);
  assert.equal(result?.merchantName, "Shop");
  assert.equal(result?.items.length, 2);
  assert.equal(result?.requiresReview, true);
  assert.equal(registerPrint(p, till.replace("SOLD 2", "SOLD 1")), null);
  assert.equal(registerPrint(p, till.replace("3.00 X", "2.00 X")), null);
  assert.equal(registerPrint(p, "REFUND\n" + till), null);
  const menu =
    "Example Bistro\nPrix en EUR\n1 Soup\n5,50\n1 Tea 1,10\nTotal TTC Dû : 6,60\nTotal HT : 6,00\n10,00% 0,60";
  const euro = { ...p, currency: "EUR" };
  assert.equal(boundedMenu(euro, menu)?.items.length, 2);
  assert.equal(boundedMenu(euro, menu)?.total, "6.60");
  assert.equal(boundedMenu(euro, menu.replace("0,60", "0,59")), null);
  assert.equal(boundedMenu(euro, menu.replace("5,50", "5,40")), null);
  const retail =
    "Example\n12/20/2020 10:10 AM\n123456789 Hat T $10.00\nRETURN BY 01/19/21\nSUBTOTAL $10.00\nT = NJ TAX 5.0000% on $10.00 $0.50\nTOTAL $10.50\n*1234 VISA CHARGE $10.50";
  assert.equal(
    settlementPrint({ ...p, billDate: null }, retail)?.billDate?.slice(0, 10),
    "2020-12-20",
  );
  assert.equal(settlementPrint(p, retail), null);
  assert.equal(
    settlementPrint(
      { ...p, billDate: null },
      retail.replace("CHARGE $10.50", "CHARGE $1.50"),
    ),
    null,
  );
  const dining =
    "DINING B\n#22\nRose Cafe\n10 Main St\n2 Soup 12.00\nSubtotal 12.00\nState Tax 0.60\nCity Tax 0.12\nTotal 12.72\nThank you for dining at Rose Cafe";
  assert.equal(diningPrint(p, dining)?.merchantName, "Rose Cafe");
  assert.equal(diningPrint(p, dining)?.items.length, 3);
  assert.equal(diningPrint(p, dining.replace("12.72", "12.73")), null);
  assert.equal(diningPrint(p, dining.replace("at Rose", "at Blue")), null);
}
{
  const text =
    "Cafe\nSUBTOTAL 10.00\nSTAFF SURCHRG 0.50\nTAX 1.00\nAMOUNT PAID 11.50";
  const receipt = {
    ...p,
    items: [{ description: "Lunch", amount: "10.00" }],
    tax: "1.00",
    serviceCharge: "0.50",
    total: "11.50",
  };
  const result = printedSummary(receipt, raw({ text }));
  assert.equal(result.items[1]?.description, "STAFF SURCHRG");
  assert.equal(result.serviceCharge, null);
  assert.deepEqual(printedSummary(result, raw({ text })), result);
  assert.equal(
    printedSummary(receipt, raw({ text: text.replace("11.50", "12.50") })),
    receipt,
  );
  assert.equal(
    printedSummary({ ...receipt, billDate: "0171-03-02" }, raw({ text }))
      .billDate,
    null,
  );
  assert.equal(sidewaysTender({ ...p, receiptText: raw({ text }) }), null);
  const menu =
    "Cafe\nNova Scotia\nA SvrCk: 42 12/15/21\n2 Lunch 20.00\nSub Total: 20.00\nHST: 3.00\n12/15 15:25 TOTAL: 23.00";
  const ca = { ...p, billDate: "2021-12-15", currency: "CAD" };
  assert.equal(provincialMenu(ca, menu)?.items[0]?.quantity, 2);
  assert.equal(provincialMenu(ca, menu.replace("20.00", "10.00")), null);
  assert.equal(provincialMenu(ca, "USD\n" + menu), null);
}
{
  assert.equal(percentConfidence(0.93), 93);
  assert.equal(percentConfidence(93), 93);
  assert.equal(percentConfidence(120), 0);
  assert.equal(percentConfidence(undefined), 0);
  const till =
    "Cafe Sdn Bhd\nSelangor\nQTY ITEM TOTAL\n2 Coffee 8.00\n1 Breakfast 9.00\n1 Juice\nTakeout Total (incl GST) 17.00\nTotal Rounded 17.00\nCash Tendered 20.00\nChange 3.00";
  const my = { ...p, currency: "MYR" };
  assert.equal(inclusiveCash(my, till)?.items[0].amount, "8.00");
  assert.equal(
    inclusiveCash(my, till)?.items[1].description,
    "Breakfast 1 Juice",
  );
  assert.equal(inclusiveCash(my, till.replace("Change 3", "Change 2")), null);
  const email = {
    ...p,
    merchantName: "helloCafe@example.org",
    items: [{ description: "Cafe Salad", amount: "7.50" }],
  };
  assert.equal(contactHeading(email, "Cafe\nMain Street").merchantName, "Cafe");
  assert.equal(contactHeading(email, "Market\nMain Street"), email);
  const closed =
    "Rose Bakery\nCHK 323\n3/12/2024 8:44 AM\n1 Egg\nMuffin 7.50\n2.50\nJuice\n1\nCharge Tip $ $1.00\nVisa $12.00\nXXXX1234\nFood $7.50\nNA Bev $2.50\nService Charge $1.00\nTax $1.00\nPayment $12.00\nChange Due $0.00\nCheck Closed\n3/12/2024 8:45 AM";
  const read = (text: string) =>
    retainSaleEvidence(
      { ...p, billDate: null },
      raw({ text }),
      raw({ text: closed }),
      {
        merchant_raw: "Rose Bakery",
        currency: "USD",
        total: 12,
        transaction_date: "2024-03-12",
      },
    );
  assert.equal(read(closed).items[0]?.description, "Egg Muffin");
  assert.equal(read(closed).tip, null);
  assert.equal(read(closed).serviceCharge, "1.00");
  assert.equal(
    read(closed.replace("Payment $12", "Payment $13")).items.length,
    0,
  );
  assert.equal(read("REFUND\n" + closed).items.length, 0);
}
{
  const shifted = "3.50\nOrange Juice\n1\nPayment $15.00\nCheck Closed";
  assert.equal(needsStrongerPhotoRead(shifted), true);
  assert.equal(
    needsStrongerPhotoRead(shifted.replace("Check Closed", "Pending")),
    false,
  );
  assert.equal(
    needsStrongerPhotoRead(
      shifted.replace("3.50\nOrange Juice\n1", "1 Orange Juice 3.50"),
    ),
    false,
  );
  const text =
    "Corner Store\nEngland\nVAT:1234\nCHECK NUMBER: 38 -22\nOrange Juice 3.50\nPear 1.00\nAMOUNT DUE 4.50\nCredit Card 4.50\nACCOUNT NUMBER ****\nAUTH: 234\nCHANGE 0.00\n12/04/2020 11:25";
  const register = {
    ...p,
    billDate: null,
    currency: "GBP",
    total: "4.50",
    items: [{ description: "CHECK NUMBER:", amount: "-22.00" }],
  };
  const visual = {
    currency: "GBP",
    total: 4.5,
    merchant_raw: "Corner Store",
    transaction_date: "2020-04-12",
    line_items: [
      { description: "Orange Juice", amount: 3.5 },
      { description: "Pear", amount: 1 },
    ],
  };
  const read = (t: string, receipt = register) =>
    retainSaleEvidence(receipt, raw({ text: t }), raw({ text }), visual);
  assert.equal(read(text).items.length, 2);
  assert.equal(read(text).requiresReview, true);
  assert.equal(
    read(text.replace("Credit Card 4.50", "Credit Card 1.50")),
    register,
  );
  const refund = {
    ...register,
    items: [
      ...register.items,
      { description: "Returned goods", amount: "-22.00" },
    ],
  };
  assert.equal(read(text, refund), refund);
}
