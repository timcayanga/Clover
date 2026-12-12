import { retainMenuModifiers } from "../lib/receipt-menu-check";
import { pairedLeadingPrices } from "../lib/receipt-leading-price";
import { cashlessGstTable } from "../lib/receipt-cashless-gst";
import { classifyUnsettledPurchaseDocument as settlementState } from "../lib/purchase-document-payment";
import assert from "node:assert/strict";
import { encodeLocalReceiptOcr } from "../lib/local-receipt-ocr-envelope";
import { parseReceiptPhotoText } from "../lib/split-bill";
import {
  inferReceiptLocationCurrency,
  readPrintedReceiptCurrency,
} from "../lib/receipt-currency-evidence";
import { recoverPrintedColumns } from "../lib/receipt-column-proof";
import {
  pairedPrintedColumns,
  retainPrintedCounts,
} from "../lib/receipt-paired-columns";
import { corroboratePrintedColumns } from "../lib/receipt-column-corroboration";

const raw =
  "Item Name Rate Qty Amount\nSoup 3 2.00 6.00\nTea 4 1.00 4.00\nTotal 10.00";
const base = {
  ...parseReceiptPhotoText("", "USD"),
  currency: "USD",
  currencyWarning: null,
  total: "10.00",
  billDate: "2023-08-24",
  receiptText: encodeLocalReceiptOcr({ text: raw }),
};
const table = recoverPrintedColumns(base, "Phone 123456789\n" + raw);
assert.deepEqual(
  table.items.map((i) => [i.description, i.quantity, i.unitPrice, i.amount]),
  [
    ["Soup", 2, "3.00", "6.00"],
    ["Tea", 1, "4.00", "4.00"],
  ],
);
assert.equal(table.requiresReview, true);
for (const t of [
  raw.replace("2.00", "3.00"),
  raw + "\nTotal 20.00",
  raw + "\nRefund",
  raw.replace("Tea", "Tax"),
  raw.replace("4.00", "4.50"),
])
  assert.equal(recoverPrintedColumns(base, t), base);
const net =
  "Qty Item Price Total\n(RM) (RM)\n1x Tea 11.00 10.00\n(Disc: 1.0000)\nDiscount 1.00\nTotal Amount 10.00\nTendered 10.00";
const my = { ...base, currency: "MYR" };
assert.equal(recoverPrintedColumns(my, net).items[0]?.amount, "10.00");
assert.equal(
  recoverPrintedColumns(my, net.replace("Discount 1", "Discount 2")),
  my,
);
assert.equal(readPrintedReceiptCurrency(net)?.kind, "printed");
assert.equal(readPrintedReceiptCurrency("Room No\n(RM) (RM)"), null);
assert.equal(inferReceiptLocationCurrency("GST 6%\nGrand Total Rs. 12"), null);
assert.equal(
  inferReceiptLocationCurrency(
    "Bangalore-560001\nGST-29ABCDE1234A1ZG\nGrand Total Rs. 12",
  )?.currency,
  "INR",
);
assert.equal(inferReceiptLocationCurrency("07000 Langkawi"), null);
assert.equal(
  inferReceiptLocationCurrency("07000 Langkawi\nTel: +60123456789")?.currency,
  "MYR",
);
const withText = (text: string) => ({
  ...table,
  receiptText: encodeLocalReceiptOcr({ text }),
});
const counted = withText("Soup 2 x 3.00 6.00\nTea 4.00");
const kept = retainPrintedCounts(counted);
assert.equal(kept.items[0].description, "Soup · 2 × 3.00");
assert.equal(kept.items[0].amount, "6.00");
assert.equal(retainPrintedCounts(kept), kept);
const ambiguous = withText("2 Soup 6.00");
assert.equal(retainPrintedCounts(ambiguous), ambiguous);
const cash =
  "THANK YOU FOR CHOOSING Oak Cafe\nStore # 22\nCashier: Jane\n1 Soup 6.00\nLarge\nSubtotal: 6.00\nTax: 0.60\nTotal: 6.60\nCash: 10.00\nChange: 3.40";
const sale = (t: string) => ({
  ...withText(t),
  subtotal: "6.00",
  total: "6.60",
  tax: "0.60",
});
const phone = sale(cash.replace("THANK YOU", "THANK Y0U"));
assert.equal(
  pairedPrintedColumns(sale(cash), phone)?.items[0].description,
  "1 Soup Large",
);
assert.equal(pairedPrintedColumns(phone, phone), null);
assert.equal(
  pairedPrintedColumns(sale(cash.replace("3.40", "3.30")), phone),
  null,
);
const italian = {
  ...withText(
    "Oak Cafe\n24/08/2023 10:00\n2 Soup 6.00\nTea 4.00\nTOTALE 10.00\ndocumento fiscale",
  ),
  currency: "EUR",
  total: null,
  backupParser: {
    model: "test",
    promptVersion: "test",
    schemaValidated: true,
    confidence: 95,
    reason: "test",
  },
};
const visual = {
  currency: "EUR",
  merchant_raw: "Oak Cafe",
  total: 10,
  line_items: [
    { description: "Soup", amount: 6 },
    { description: "Tea", amount: 4 },
  ],
};
assert.equal(corroboratePrintedColumns(italian, visual).total, "10.00");
assert.equal(
  corroboratePrintedColumns(italian, { ...visual, total: 11 }),
  italian,
);
assert.equal(
  corroboratePrintedColumns(italian, {
    ...visual,
    line_items: visual.line_items.slice(1),
  }),
  italian,
);

import { retailTender } from "../lib/receipt-retail-recap";
import { corroborateTaxDepartments } from "../lib/receipt-column-corroboration";
const optical = (text: string) => encodeLocalReceiptOcr({ text });
const register = {
  ...base,
  merchantName: "Oak Cafe",
  backupParser: italian.backupParser,
  currency: "USD",
  total: null,
};
const tender = {
  ...register,
  receiptText: optical("12345678901H 10.00 N\nTea\nSUBTOTAL"),
};
const witness = {
  ...register,
  receiptText: optical(
    "Tea 12345678901H\nSUBTOTAL\nTOTAL\n10.00\nVISA TEND\nCHANGE DUE 0.00\n# ITEMS SOLD 1",
  ),
};
const card = {
  currency: "USD",
  total: 10,
  subtotal: 10,
  line_items: [{ description: "Tea", amount: 10 }],
};
assert.equal(retailTender(tender, witness, card).total, "10.00");
assert.equal(
  retailTender(
    tender,
    { ...witness, receiptText: witness.receiptText.replace("10.00", "11.00") },
    card,
  ),
  tender,
);
const dept = {
  ...register,
  total: "10.60",
  receiptText: optical(
    "Oak Cafe\nTAXABLE T1 $5.0%\nTAXABLE T1 $5.00\nTAX1 $0 60-\nTOTAL $10.60\nCASH $10.60",
  ),
};
const second = {
  ...dept,
  receiptText: dept.receiptText.replace("5.0%", "5.00").replace("0 60", "0.60"),
};
const repeated = {
  currency: "USD",
  total: 10.6,
  line_items: [
    { description: "TAXABLE T1", amount: 5 },
    { description: "TAXABLE T1", amount: 5 },
    { description: "TAX1", amount: 0.6 },
  ],
};
const repaired = corroborateTaxDepartments(dept, second, repeated);
assert.equal(repaired.items.length, 2);
assert.equal(repaired.tax, "0.60");
assert.equal(repaired.receiptText, dept.receiptText);
assert.equal(
  corroborateTaxDepartments(
    dept,
    { ...second, receiptText: second.receiptText.replace("5.00", "5.10") },
    repeated,
  ),
  dept,
);
const invoice =
  "Oak Cafe\nQuantity Price (GST Inc.) Amount\nTea\n2 5.3000 10.60 SR\nGross Amount : 10.00\nTotal GST Amt : 0.60\nSub Total 10.60\nRounding Adj. 0.00\nTotal (RM) 10.60\nAmount Paid 10.60\nAmount Change : 0.00\nQuantity Count: 2\nTotal Item Sold: 1\nSR@6% 10.00 0.60/";
const till = (text: string) => ({
  ...register,
  currency: "MYR",
  currencyMentions: ["MYR"],
  receiptText: optical(text),
});
const phoneTill = till(invoice.replace("Gross Amount", "Gross Anount"));
assert.equal(pairedPrintedColumns(till(invoice), phoneTill)?.total, "10.60");
for (const bad of [
  invoice.replace("Count: 2", "Count: 3"),
  invoice.replace("5.3000", "5.4000"),
  invoice + "\nTip 2.00",
  invoice.replace("Paid 10.60", "Paid 11.60"),
])
  assert.equal(pairedPrintedColumns(till(bad), phoneTill), null);

const retailText =
  "MARK\nESTOREHOUSE\nTown, CA 90001\n123456 Soup 5.00 A\n123456 Soup 5.00 A\nSUBTOTAL 10.00\nTAX 0.68\nAMOUNT $10.60\n11/07/2018 16:58 12\nVisa 10.60\nCHANGE 0.00\nA 6.00 % TAX RATE 0.60\nTOTAL TAX 0.60\nTOTAL NUMBER OF ITEM SOLD 2";
const retail = {
  ...register,
  merchantName: "ESTOREHOUSE",
  billDate: null,
  receiptText: optical(retailText),
};
const cardCopy = { ...retail, receiptText: optical("SUPER" + retailText) };
const purchase = {
  currency: "USD",
  merchant_raw: "SUPERMARK STOREHOUSE",
  transaction_date: "2018-11-07",
  total: 10.6,
  subtotal: 10,
  tax: 0.6,
  line_items: [{ amount: 5 }, { amount: 5 }],
};
const recap = retailTender(retail, cardCopy, purchase);
assert.equal(recap.billDate, "2018-11-07T00:00:00.000Z");
assert.equal(recap.merchantName, purchase.merchant_raw);
assert.equal(recap.items.length, 2);
assert.equal(recap.requiresReview, true);
assert.equal(
  retailTender(retail, cardCopy, {
    ...purchase,
    transaction_date: "2018-07-11",
  }).billDate,
  null,
);
assert.equal(
  retailTender(retail, cardCopy, { ...purchase, tax: 0.68 }),
  retail,
);
import { trimImpossibleHeader } from "../lib/receipt-paired-columns";
const noisy = {
  ...table,
  receiptText: optical("123 Main Street\nHost: Jane 08/24/2023\n" + raw),
  items: [
    { description: "123 Main", amount: "123.00" },
    { description: "Host: Jane", amount: "2023.00" },
    ...table.items,
  ],
  total: "9.00",
};
assert.deepEqual(trimImpossibleHeader(noisy).items, table.items);
assert.equal(trimImpossibleHeader(noisy).receiptText, noisy.receiptText);
assert.equal(
  trimImpossibleHeader({ ...noisy, total: "10.00" }).items.length,
  4,
);
assert.equal(
  trimImpossibleHeader({ ...noisy, receiptText: optical(raw) }).items.length,
  4,
);
import { reconcileRepeatedUnitPrices } from "../lib/receipt-column-corroboration";
const priced = {
  ...base,
  receiptText: optical("2 Soup 6.00\nTea 4.00\nSubtotal 10.00\nTotal 10.00"),
};
const doubled = {
  currency: "USD",
  confidence_score: 95,
  total: 10,
  subtotal: 10,
  line_items: [
    { description: "Soup", quantity: 2, amount: 6, unit_price: 6 },
    { description: "Tea", amount: 4 },
  ],
};
const corrected = reconcileRepeatedUnitPrices(priced, doubled);
assert.equal(
  (corrected.line_items as typeof doubled.line_items)[0].unit_price,
  null,
);
assert.equal(doubled.line_items[0].unit_price, 6);
assert.equal(
  reconcileRepeatedUnitPrices(
    { ...priced, receiptText: priced.receiptText.replace("2 Soup", "3 Soup") },
    doubled,
  ),
  doubled,
);
assert.equal(
  reconcileRepeatedUnitPrices(
    {
      ...priced,
      receiptText: priced.receiptText.replace("Subtotal 10", "Subtotal 11"),
    },
    doubled,
  ),
  doubled,
);
import { pairedServiceMenu } from "../lib/receipt-paired-columns";
const menu = (rows: string) => ({
  ...register,
  currency: "GBP",
  total: "11.00",
  billDate: null,
  receiptText: optical(
    "Oak Cafe\nBar and Grill\n24/08/23\n" +
      rows +
      "\nSub/Ttl 10.00\nService 1.00\nTotal Due 11.00",
  ),
});
const paired = menu("6.00\n2 Soup\n1 Tea 4.00");
assert.equal(
  pairedServiceMenu(menu("2 Soup 6.00\n1 Tea 4.00"), paired)?.items.length,
  3,
);
assert.equal(pairedServiceMenu(menu("7 Soup 6.00\n1 Tea 4.00"), paired), null);
assert.equal(pairedServiceMenu(menu("2 Soup 4.00\n1 Tea 6.00"), paired), null);
const disputedMenu={...menu("7 Soup 6.00\n1 Tea 4.00"),backupParser:register.backupParser};
const menuRead={currency:"GBP",total:11,confidence_score:95,line_items:[{description:"2 Soup",quantity:2,amount:6},{description:"Tea",quantity:1,amount:4}]};
{
  const input = {...menu("7 250m1 Soup 6.00\n1 Tea 4.00"),backupParser:register.backupParser};
  const witness = menu("6.00\n2 250ml Soup\n1 Tea 4.00");
  assert.equal(pairedServiceMenu(input,witness,menuRead)?.items[0].description,"2 × 250ml Soup");
  assert.equal(pairedServiceMenu(input,menu("6.00\n2 125ml Soup\n1 Tea 4.00"),menuRead),null);
  assert.equal(pairedServiceMenu(input,witness,{...menuRead,line_items:[
    {...menuRead.line_items[0],description:"125ml Soup"},menuRead.line_items[1]
  ]}),null);
}

assert.equal(pairedServiceMenu(disputedMenu,paired,menuRead)?.items[0].description,"2 × Soup");
assert.equal(pairedServiceMenu(disputedMenu,paired,{...menuRead,currency:"USD"}),null);

import { recoverQuantityTable } from "../lib/receipt-quantity-table";
{
  const raw="Cafe T2P 1J9\nQTY ITEM TOTAL\n10 Wings 8.00\n1 3.00\nTea\nSubtotal 11.00\nGST 0.55\nTake-Out Total 11.55\nGST #: 123456789";
  const other=raw.replace("10 Wings","1 10 Wings").replace("1 3.00\nTea","1 Tea 3.00");
  const bill=(text:string)=>({...base,total:"11.55",items:[],receiptText:encodeLocalReceiptOcr({text})});
  const p=bill(raw),read=(s:string)=>recoverQuantityTable(p,bill(s));
  assert.equal(read(other).currency,"CAD");
  assert.deepEqual(read(other).items.map(i=>[i.description,i.amount]),[["10 Wings","8.00"],["Tea","3.00"]]);
  assert.equal(read(other).requiresReview,true);
  for (const bad of [raw,other.replace("Tea","Soup"),other.replace("3.00","4.00"),other+"\nRefund"]) assert.equal(read(bad),p);
  assert.equal(inferReceiptLocationCurrency("GST #: 123456789"),null);
}

import { pairedSterlingTable } from "../lib/receipt-sterling-table";
{
  const make=(text:string)=>({...base,currency:"GBP",billDate:null,total:null,tax:null,serviceCharge:null,receiptText:encodeLocalReceiptOcr({text})});
  const header="Oak Cafe\n22/07/2024 18:16\n";
  const vat="\nVAT Number: 123456789";
  const receipt=header+"Tea £5.00\nCake £5.00\n2 Item(s) £10.00\nService Charge @ 10% £1.00\nAmount Due £11.00\nRate Net Tax Gross\n20% £8.33 £1.67 £10.00"+vat;
  const other=receipt.replace("Cake","1 Cake");
  const pair=(text:string)=>pairedSterlingTable(make(receipt),make(text));
  assert.equal(pair(other)?.total,"11.00");
  for(const bad of [receipt,other.replace("Cake","Toast"),other.replace("8.33","9.33"),other.replace("123456789","123456780"),other+"\nRefund",other+"\nGrand Total £14.00",other+"\n21/07/2024",other.replace("10%","11%")])assert.equal(pair(bad),null);
  const grid=header+"PRICE QTY TOTAL\nPRODUCT\nTea £5.00 2 £10.00\nTotal Qty 2\nSub Total £10.00\nService Charge (10%) £1.00\nTotal £11.00\nAmount Due\n£11.00"+vat;
  const detached=grid.replace("PRODUCT\nTea £5.00 2 £10.00","PRODUCT £5.00 2 £10.00\nTea");
  assert.equal(pairedSterlingTable(make(grid),make(detached))?.items[0].quantity,2);
  assert.equal(pairedSterlingTable(make(grid),make(detached.replace("£5.00","£4.00"))),null);
}
{
  const read=(s:string)=>retainPrintedCounts(withText(s)).items[0].description;
  // Keep parenthesized unit calculations in the raw receipt, outside the product name.
  assert.equal(read("Soup (2 @3.00) 6.00"),"Soup");
  assert.equal(read("Soup (2 @4.00) 6.00"),"Soup");
  assert.equal(read("2x Soup 6.00"),"2 × Soup");
  assert.equal(read("Soup £3.00 2 £6.00"),"Soup · 2 × 3.00");
  assert.equal(read("123456789 Soup\n2 pc 3.00 6.00 SR"),"Soup · 2 × 3.00");
  assert.equal(read("3x Soup 6.00"),"Soup");
  assert.equal(read("Soup £4.00 2 £6.00"),"Soup");
}

import { reconcilePrintedCost } from "../lib/receipt-printed-cost";
{
  const text = "Qty Description Cost\n2 Tea 6.00\nCake 4.00\nTOTAL : 10.00";
  const bill = {
    ...base,
    items: [
      { description: "Tea", quantity: 2, unitPrice: "6.00", amount: "12.00" },
      { description: "Cake", amount: "4.00" },
    ],
    receiptText: encodeLocalReceiptOcr({ text }),
  };
  const fixed = reconcilePrintedCost(bill);
  assert.equal(fixed.items[0].amount, "6.00");
  assert.equal(fixed.items[0].unitPrice, "3.00");
  assert.equal(fixed.requiresReview, true);
  assert.equal(fixed.receiptText, bill.receiptText);
  assert.equal(reconcilePrintedCost(fixed), fixed);
  for (const t of [
    text + "\nTotal 16.00",
    text.replace("Tea", "Soup"),
    text.replace("6.00", "5.00"),
    text.replace("2 Tea", "3 Tea"),
    text + "\nVOID",
  ]) {
    const input = { ...bill, receiptText: encodeLocalReceiptOcr({ text: t }) };
    assert.equal(reconcilePrintedCost(input), input);
  }
}

import { pairedInclusiveGrid } from "../lib/receipt-sterling-table";
{
 const grid=(price:string,footer="")=>({...base,currency:"GBP",currencyMentions:["GBP"],total:null,receiptText:encodeLocalReceiptOcr({text:`Garden Cafe
Garden Cafe Main
Order (Inc Tax) 24/08/2023
PRODUCT PRICE QTY TOTAL
Tea £3.00 2 £6.00
Toast £${price} 1 £${price}
Total Qty 3
Sub Total £10.00
Total £10.00
Amount Due
£10.00
TAX RATE PERCENTAGE TAX
20VAT 20.00% £1.67
${footer}`})});
 const a=grid("4.00"),b=grid("5.00");
 for(const [first,second] of [[a,b],[b,a]]){
 const result=pairedInclusiveGrid(first,second);
 assert.equal(result?.items[0].description,"Tea");
 assert.equal(result?.items[0].quantity,2);
 assert.equal(result?.items[1].amount,"4.00");
 assert.equal(result?.requiresReview,true);
 }
 assert.equal(pairedInclusiveGrid(a,a),null);
 assert.equal(pairedInclusiveGrid(b,grid("6.00")),null);
 assert.equal(pairedInclusiveGrid(a,grid("5.00","Total £11.00")),null);
 assert.equal(pairedInclusiveGrid(a,{...b,billDate:"2022-08-24"}),null);
}

import { recoverPostTenderTip } from "../lib/receipt-amount-due";
import { pairedMenuSpelling } from "../lib/receipt-menu-check";
{
 const source=(text:string)=>({...base,receiptText:encodeLocalReceiptOcr({text})});
 const recap="Sub Total $10.00\nSales Tax $1.00\nOrder Total $11.00\n";
 const shifted={...source(recap+"Visa\nTip: $11.00\nCard#: ****1234 $2.00"),total:null,subtotal:"10.00",tip:"11.00",items:[{description:"Lunch",amount:"10.00"}]};
 const phone={...source(recap+"Visa $11.00\n+ Tip: $2.00\nCard#: ****1234"),total:null};
 const visual={currency:"USD",subtotal:10,tax:1,total:11,tip:2,payment_method:"Visa"};
 assert.equal(recoverPostTenderTip(shifted,phone,visual).total,"13.00");
 assert.equal(recoverPostTenderTip(shifted,phone,{...visual,tip:3}),shifted);
 assert.equal(recoverPostTenderTip(shifted,source("Suggested tips\n"+recap+"Visa $11.00\nTip: $2.00"),visual),shifted);
 const a={...source("1 Quesadi11a 10.00"),items:[{description:"Quesadi11a",amount:"10.00"}]};
 assert.equal(pairedMenuSpelling(a,source("Quesad11la 10.00")).items[0].description,"Quesadilla");
 assert.equal(pairedMenuSpelling(a,source("Quesadilla 11.00")),a);
 assert.equal(pairedMenuSpelling(a,source("Quesadilla 10.00\nSoup 10.00")).items[0].description,"Quesadilla");
 assert.equal(pairedMenuSpelling(a,source("Quesadilla 10.00\nQuesadilla 10.00")),a);
}

import { recoverOrderedCosts } from "../lib/receipt-printed-cost";
{
 const scan=(body:string)=>({...base,total:"11.00",items:[],receiptText:encodeLocalReceiptOcr({text:body+"\nSubtotal 10.00\nSales Tax 1.00\nCheck Total 11.00"})});
 const line=(description:string,amount:number|null,source_text:string,quantity=1)=>({description,amount,quantity,parser_evidence:{source_text}});
 const tea=line("Tea",6,"Tea 6.00"),cake=line("Cake",4,"Cake 4.00");
 const v={currency:"USD",total:11,tax:1,subtotal:10,line_items:[line("Water",null,"Water"),tea,cake]};
 const detached=scan("Water\n6.00\nTea\n4.00\nCake");
 assert.equal(recoverOrderedCosts(detached,v).items.length,2);
 const extended=scan("Tea (2 @3.00) 6.00\nCake 4.00");
 const priced={...v,line_items:[line("Tea",3,"Tea (2 @3.00) 6.00",2),cake]};
 assert.equal(recoverOrderedCosts(extended,priced).items[0].amount,"6.00");
 for(const input of [scan("Water\nCake 6.00\nTea 4.00"),scan("Water\nTea 6.00\nCake 4.00\nExtra 3.00"),scan("Water\nTea 6.00\nCake 4.00\nBalance Due 15.00")]){
 assert.equal(recoverOrderedCosts(input,v),input);
 }
 assert.equal(recoverOrderedCosts(extended,{...priced,tax:2}),extended);
}

import { pairedTakeout } from "../lib/receipt-paired-takeout";
import { recoverCodedServiceTable } from "../lib/receipt-sterling-table";
{
  const scan = (text: string) => ({
    ...base,
    currencyMentions: [],
    billDate: null,
    total: null,
    receiptText: encodeLocalReceiptOcr({ text }),
  });
  const order =
    "Garden Cafe\n5/6/22, 12:33 PM\nTake Out\n1 Soup 8.00\nNo Nuts\n8.00\nSubtotal\n.60\nSales Tax\n8.60\nTotal\nSuggested Tips\n15%=1.20\nOrder online at\nordergardencafe.shop.com";
  const second = order.replace("Soup 8.00", "Soup\n8.00");
  const a = scan(order),
    b = scan(second);
  const found = pairedTakeout(a, b);
  assert.equal(found?.total, "8.60");
  assert.equal(found?.items[0].description, "Soup No Nuts");
  assert.equal(found?.billDate, null);
  assert.equal(found?.requiresReview, true);
  for (const bad of ["No Nuts", "8.60", "5/6/22", "ordergardencafe"]) {
    assert.equal(pairedTakeout(a, scan(second.replace(bad, "Other"))), null);
  }
  assert.equal(pairedTakeout(a, a), null);
  assert.equal(pairedTakeout(a, { ...b, total: "9.00" }), null);
  const grid =
    "Garden Cafe\nSW1A 1AA\n020 11112222\nCode Qty Description Price\nA1 2 Tea 4.00\nB2 1 Soup 6.00\nSub Total: 10.00\n10% Service Charge 1.00\nTOTAL: 11.00";
  const uk = (s: string) => ({
    ...scan(s),
    merchantName: "Garden Cafe",
    billDate: "2023-08-24",
    currency: "GBP",
    total: "11.00",
  });
  const one = uk(grid),
    two = uk(grid.replace("Tea 4.00", "Tea\n4.00"));
  const visual = {
    currency: "GBP",
    merchant_raw: "Garden Cafe",
    transaction_date: "2023-08-24",
    subtotal: 10,
    total: 11,
    service_charge: 1,
    line_items: [
      { description: "Tea", quantity: 2, unit_price: 4, amount: 8 },
      { description: "Soup", quantity: 1, unit_price: 6, amount: 6 },
    ],
  };
  const extended = {...visual, currency:null, line_items:visual.line_items.map(i=>({...i,amount:i.unit_price,unit_price:null}))};
  assert.equal(recoverCodedServiceTable(one,two,extended).items[0].unitPrice,"2.00");
  assert.equal(recoverCodedServiceTable(one,two,{...extended,currency:"EUR"}),one);
  const omitted = {...extended, line_items:extended.line_items.map(i=>({...i,amount:null}))};
  assert.equal(recoverCodedServiceTable(one,two,omitted).items[0].amount,"4.00");
  assert.equal(recoverCodedServiceTable(one,two,{...omitted,line_items:omitted.line_items.map(i=>({...i,unit_price:99}))}),one);
  const result = recoverCodedServiceTable(one, two, visual);
  assert.equal(result.items[0].amount, "4.00");
  assert.equal(result.items[0].unitPrice, "2.00");
  assert.equal(result.items[2].amount, "1.00");
  assert.equal(result.requiresReview, true);
  for (const field of ["SW1A 1AA", "10%", "Soup", "4.00", "2 Tea"]) {
    assert.equal(
      recoverCodedServiceTable(one, uk(grid.replace(field, "Other")), visual),
      one,
    );
  }
  assert.equal(
    recoverCodedServiceTable(one, two, { ...visual, total: 12 }),
    one,
  );
}

import { corroboratedRegisterDay } from "../lib/receipt-date-evidence";
{
  const a = "Order JUNO3'14 2:40PM",
    b = 'JUNO3"14 2:40PM';
  assert.equal(
    corroboratedRegisterDay(a, b, "2014-06-03"),
    "2014-06-03T00:00:00.000Z",
  );
  assert.equal(corroboratedRegisterDay(a, b, "2014-06-04"), null);
  assert.equal(corroboratedRegisterDay(a, a, "2014-06-03"), null);
  assert.equal(
    corroboratedRegisterDay(a, b + "\n06/04/2014", "2014-06-03"),
    null,
  );
  assert.equal(
    corroboratedRegisterDay("03/04/19", "Date 03/04/19", "2019-03-04"),
    null,
  );
}

import { recoverBoundedBasket } from "../lib/receipt-bounded-basket";
import { recoverPairedDue } from "../lib/receipt-paired-due";
{
  const scan = (text: string) => ({
    ...base,
    currencyMentions: [],
    items: [{ description: "Address", amount: "140.00" }],
    subtotal: "10.00",
    tax: "1.00",
    total: "12.00",
    receiptText: encodeLocalReceiptOcr({ text }),
  });
  const text =
    "140 Main St\n2 Tea 6.00\nTall\n1 Cake 4.00\nSubtotal 10.00\nCarry Out 1.00\nTax 1.00\nTotal 12.00\nTip Suggestions\n20%: 2.40";
  const p = scan(text),
    found = recoverBoundedBasket(p);
  assert.deepEqual(
    found.items.map((x) => [x.description, x.amount]),
    [
      ["2 Tea Tall", "6.00"],
      ["1 Cake", "4.00"],
      ["Carry Out", "1.00"],
    ],
  );
  assert.equal(found.requiresReview, true);
  assert.equal(found.receiptText, p.receiptText);
  for (const bad of [
    text + "\nBalance Due 15.00",
    text.replace("Tall", "Extra 2.00"),
    text.replace("Carry Out", "Discount"),
    text.replace("Cake", "Payment"),
    text.replace("6.00", "5.00"),
  ]) {
    const q = scan(bad);
    assert.equal(recoverBoundedBasket(q), q);
  }
  const header =
    "Garden Kitchen\nCafe and Grill\nVAT: 1234567A\nTel:01 1234567\n16Feb'19 21:31\n";
  const body = "1 Tea 6.00\n1 Cake 4.00\nBalance Due 10.00\nwww.garden.ie/menu";
  const purchase = (s: string) => ({
    ...scan(s),
    billDate: null,
    total: null,
    tax: "12345.67",
    currencySource: "user_default" as const,
    backupParser: {
      reason: null,
      model: "test",
      promptVersion: "test",
      schemaValidated: true,
      confidence: 95,
    },
  });
  const a = purchase(header + body),
    b = purchase(header + body.replace("Tea ", "Tea\n"));
  const v = {
    merchant_raw: "Garden Kitchen Cafe and Grill",
    transaction_date: "2019-02-16",
    total: 10,
    line_items: [
      { description: "Tea", amount: 6 },
      { description: "Cake", amount: 4 },
    ],
  };
  const result = recoverPairedDue(a, b, v);
  assert.equal(result.total, "10.00");
  assert.equal(result.tax, null);
  assert.equal(result.currency, "EUR");
  assert.equal(result.requiresReview, true);
  assert.equal(recoverPairedDue(a, { ...b, tax: "2.00" }, v), a);
  assert.equal(recoverPairedDue(a, b, { ...v, total: 11 }), a);
}

{
 const swiss={...italian,total:"10.00",receiptText:optical("Oak Cafe\nTel.+41 44 555 1212\nTisch 4\n1 × Soup 6.00\nTea 4.00\nTotal 10.00\n(€10.00)\n7.7% MwSt 9.29 0.71 10.00\nCHE-123.456.789 MWST")};
 for(const currency of ["CHF","EUR",null]){
 const result=corroboratePrintedColumns(swiss,{...visual,currency});
 assert.equal(result.items.length,2);
 assert.equal(result.localizedTotalNeedsReview,true);
 assert.ok(result.currencyWarning);
 assert.equal(result.requiresReview,true);
 }
 assert.equal(corroboratePrintedColumns(swiss,{...visual,currency:"USD"}),swiss);
}

{
  const text =
    "Cafe\n[1] $5.00\n(mild)\nSoup\n[1] $7.00\nNoodles\nAmount: $12.00\nTax Rate: (10.00%): $1.20\nSub-Total: $13.20\n--TIP GUIDE--\n15% = $1.80";
  const scan = (t: string) => ({
    ...base,
    merchantName: "Cafe",
    total: null,
    receiptText: encodeLocalReceiptOcr({ text: t }),
  });
  const other = scan(text.replaceAll("[1] ", ""));
  const r = pairedLeadingPrices(scan(text), other);
  assert.equal(r?.total, "13.20");
  assert.equal(r?.requiresReview, true);
  assert.deepEqual(
    r?.items.map((i) => [i.description, i.amount]),
    [
      ["Soup", "5.00"],
      ["Noodles", "7.00"],
      ["Tax", "1.20"],
    ],
  );
  for (const bad of [
    text.replace("Soup", "Fish"),
    text.replace("[1]", "[2]"),
    text.replace("10.00%", "12%"),
    text.replace("13.20", "15.00"),
    text + "\nTotal $15.00",
    text.replace("(mild)", "(extra $1.00)"),
  ])
    assert.equal(pairedLeadingPrices(scan(bad), other), null);
}

{
  const text =
    "Garden Cafe\nSingapore 123456\nTAX INVOICE\n19/04/2021 12:00:00\nQTY ITEM TOTAL\n1 Coffee 2.50\n1 Cake 4.00\nSubtotal 6.50\nDine-In Total (incl GST) 6.50\nCashless Mastercard 6.50\nTOTAL INCLUDES GST OF 0.43";
  assert.equal(settlementState(text), null);
  assert.equal(cashlessGstTable(text)?.items.length, 2);
  for (const bad of [
    text.replace("Cake 4", "Cake 5"),
    text.replace("Mastercard 6", "Mastercard 7"),
    text.replace("19/04", "09/04"),
    text + "\nPayment pending",
    text.replace("TAX INVOICE", "UNPAID INVOICE"),
    text + "\nBalance due 6.50",
  ]) {
    assert.equal(cashlessGstTable(bad), null);
    assert.ok(settlementState(bad));
  }
}

import { pairedMenuChoices } from "../lib/receipt-paired-columns";
import { recoverRoundedTaxTable, restorePackSizes } from "../lib/receipt-priced-labels";
{
  const sale = {...register,total:"11.00",subtotal:"10.00",tax:"1.00",items:[
    {description:"Tea",amount:"4.00"},{description:"Cake",amount:"6.00"}
  ]};
  const table = "Oak Cafe\nItem Count: 2\n1 Tea $4.00\nJasmine\nCake $6.00\nSubtotal $10.00\nTax $1.00\nGrand Total $11.00";
  const other = table.replace("Cake","1 Cake").replace("Tea $","Tea\n$");
  const scan = (text:string)=>({...sale,receiptText:optical(text)});
  const joined = pairedMenuChoices(scan(table),scan(other));
  assert.equal(joined?.items[0].description,"1 × Tea Jasmine");
  assert.equal(joined?.requiresReview,true);
  for(const bad of [other.replace("Jasmine","Mint"),other.replace("1 Cake","2 Cake"),other.replace("$6","$7"),other+"\nRefund"]) {
    assert.equal(pairedMenuChoices(scan(table),scan(bad)),null);
  }
  const pack=scan("Tea 12 0Z\nCake");
  assert.equal(restorePackSizes(pack,scan("4.00\nTea 12 OZ")).items[0].description,"Tea 12 OZ");
  for(const bad of ["5.00\nTea 12 OZ","4.00\nTea 10 OZ","4.00\nTea 12 OZ\nTea 12 OZ"])
    assert.equal(restorePackSizes(pack,scan(bad)),pack);
}
{
  const text="Item Qty Price Amt\nTea 2.66667 2.6TT\nCake 4.00 4.00T\nSubtotal\n$6.67\nTax\n$0 33\nTotal\n$7.00";
  const source={...register,receiptText:optical(text)};
  const phone={...source,receiptText:optical(text.replace("2.6TT","2.67T"))};
  const visual={currency:"USD",subtotal:6.67,tax:0.33,total:7,line_items:[
    {description:"Tea",unit_price:2.66667,amount:2.67,parser_evidence:{source_text:"Tea 2.66667 2.67T"}},
    {description:"Cake",unit_price:4,amount:4}
  ]};
  const result=recoverRoundedTaxTable(source,phone,visual);
  assert.equal(result.total,"7.00");
  assert.equal(result.items[0].amount,"2.67");
  assert.equal(result.requiresReview,true);
  assert.equal(recoverRoundedTaxTable(source,source,visual),source);
  const half=text.replace("2.66667 2.6TT","1.005 1.01T").replace("6.67","5.01").replace("7.00","5.34");
  const rounded=recoverRoundedTaxTable(
    {...source,receiptText:optical(half)},
    {...phone,receiptText:optical(half.replace("$0 33","$0.33"))},
    {...visual,subtotal:5.01,total:5.34,line_items:[{description:"Tea",unit_price:1.005,amount:1.01},visual.line_items[1]]},
  );
  assert.equal(rounded.items[0]?.amount,"1.01");
  assert.equal(recoverRoundedTaxTable(source,{...phone,total:"8.00"},visual),source);
  for(const bad of [{...visual,total:8},{...visual,currency:"CAD"},{...visual,tip:1}])
    assert.equal(recoverRoundedTaxTable(source,phone,bad),source);
}

{
  const uk=(rows:string,vat="123 4567 89")=>({
    ...menu(rows), currencyMentions:[], backupParser:register.backupParser,
    receiptText: optical("Oak Cafe\nBar and Grill\nTel 020 7946 0123\nVAT Number "+vat+"\n24/08/23\n"+rows+"\nSub/Ttl 10.00\nService 1.00\nTotal Due 11.00"),
  });
  const a=uk("7 Soup 6.00\n1 Tea 4.00"), b=uk("6.00\n2 Soup\n1 Tea 4.00");
  const absent={...menuRead,currency:null};
  assert.equal(pairedServiceMenu(a,b,absent)?.items.length,3);
  assert.equal(pairedServiceMenu(a,b,{...absent,currency:"EUR"}),null);
  assert.equal(pairedServiceMenu(a,uk("6.00\n2 Soup\n1 Tea 4.00","123 4567 88"),absent),null);
  assert.equal(pairedServiceMenu(disputedMenu,paired,absent),null);
}
{
  const scan = (text: string) => ({
    ...parseReceiptPhotoText("", "USD"),
    receiptText: encodeLocalReceiptOcr({ text }),
  });
  const a = {
    ...scan("Fench Toast 4.00"),
    items: [{ description: "Fench Toast", amount: "4.00" }],
  };
  assert.equal(
    pairedMenuSpelling(a, scan("Cafe\nFench Toast 4.00")).items[0].description,
    "French Toast",
  );
  assert.equal(pairedMenuSpelling(a, scan("Cafe\nFench Toast 5.00")), a);
  const b = {
    ...scan("BlkBr Soup .99"),
    items: [{ description: "BlkBr Soup", amount: "4.99" }],
  };
  assert.equal(
    pairedMenuSpelling(b, scan("1 BlkBn Soup 4.99")).items[0].description,
    "BlkBn Soup",
  );
  assert.equal(pairedMenuSpelling(b, scan("1 BlkBn Salad 4.99")), b);
}
{
  const scan = (text: string) => ({
    ...parseReceiptPhotoText("", "USD"),
    receiptText: encodeLocalReceiptOcr({ text }),
  });
  const a = {
    ...scan("Drink 2.00\nLemonade\nBurger 6.00\nNo onions\nEAT-IN"),
    total: "8.00",
    items: [
      { description: "Drink", amount: "2.00" },
      { description: "Burger", amount: "6.00" },
    ],
  };
  const other = "Drink\n2.00\nLemonade\nBurger 6.00\nTIO onions\nEAT-IN";
  assert.deepEqual(
    retainMenuModifiers(a, scan(other)).items.map((i) => i.description),
    ["Drink · Lemonade", "Burger · No onions"],
  );
  assert.equal(retainMenuModifiers(a, scan(other.replace("6.00", "7.00"))), a);
}
