import assert from "node:assert/strict";
import { singleReadReceiptPreview } from "../lib/device-receipt";
import {
  boundedFiscalBasket, hasIdentifierOnlyLabel,
  countedPesoColumns, printedPieceBasket, matchPieceBasket, repeatedCompanyHeading,
  paidPesoInvoice,
  pesoStoreHeading,
  pesoTransitFare,
  pesoRetailSummary,
  phReceiptSections,
  pricedSectionItems,
  reconcileSectionSuggestions,
} from "../../shared/ph-receipt-sections";

function read(lines: string[]) {
  return phReceiptSections(
    lines.map((text, i) => ({
      text,
      box: [0.1, i / lines.length, 0.9, (i + 0.7) / lines.length],
    })),
  );
}
const header = ["Island Café", "VAT REG TIN", "Makati"];
const sale = [
  ...header,
  "03/14/2024 11:32",
  "Qty Description Amount",
  "2 Coffee 120.00",
  "1 Tea 40.00",
  "Subtotal 160.00",
  "TOTAL 160.00",
  "GCASH 160.00",
  "Permit issued 01/04/2020 12:30",
];
const parsed = read(sale);
assert.equal(parsed?.date, "2024-03-14");
assert.equal(parsed?.currency, "PHP");
assert.equal(parsed?.items?.length, 2);
assert.equal(read([...sale, "TOTAL 170.00"])?.total, null);
assert.equal(read([...sale, "160.00 USD"])?.currency, null);
assert.equal(read(["Cafe", "Subtotal 3.00", "TOTAL 3.00"]), null);
assert.deepEqual(
  pricedSectionItems(
    ["4801234567890 Soda Zero 325ml", "2 x 35.85 71.70 V"],
    7170,
  ),
  [{ description: "Soda Zero 325ml", amount: "71.70" }],
);
assert.equal(pricedSectionItems(["Soda", "2 x 35.85 80.00"], 8000), null);
assert.equal(pricedSectionItems(["Eat here", "1.00 Coffee 80.00"], 8000), null);
assert.equal(pricedSectionItems(["GCASH_HT 80.00"], 8000), null);
assert.equal(pricedSectionItems(["Coffee 80.00", "Coffee 80.00"], 8000), null);
assert.deepEqual(
  pricedSectionItems(
    ["04 - Fuel", "37.109·L x 26.950 P/L VAT P1,000.09"],
    100009,
  ),
  [{ description: "04 - Fuel", amount: "1000.09" }],
);
assert.deepEqual(
  pricedSectionItems(["Diesel", "(P : 04) 32.28 Php22.15 Php715.00 V"], 71500),
  [{ description: "Diesel", amount: "715.00" }],
);
assert.equal(
  reconcileSectionSuggestions(
    ["TOTAL AMOUNT DUE 92.50"],
    ["Water 12.50", "Sandwich 80.00"],
    ["TOTAL 92.50"],
  )?.total,
  "92.50",
);
assert.equal(
  reconcileSectionSuggestions(
    ["TOTAL AMOUNT DUE 92.50"],
    ["Water 12.50"],
    ["TOTAL 92.50"],
  ),
  null,
);
assert.equal(
  reconcileSectionSuggestions(["TOTAL 6.29"], ["Assorted goods 6.29"], ["629"]),
  null,
);
assert.equal(
  reconcileSectionSuggestions(["TOTAL 629"], ["Assorted goods 629"], ["629"])
    ?.total,
  "629.00",
);
assert.equal(
  reconcileSectionSuggestions(["TOTAL 629"], ["Assorted goods 629"], ["G29"])
    ?.total,
  "629.00",
);
assert.equal(
  reconcileSectionSuggestions(["TOTAL 6.29"], ["Assorted goods 6.29"], ["G29"]),
  null,
);
assert.equal(
  reconcileSectionSuggestions(
    ["TOTAL 629"],
    ["Assorted goods 629"],
    ["SKU G29"],
  ),
  null,
);
const pumpRows = [
  "Example Fuel", "VAT Registered TIN: 123-456-789-000", "Cavite",
  "09/12/2024 14:30 POS:1", "*** SALES INVOICE ***", "03 - Diesel",
  "13.822L x 72.350P/L VAT P1,00.00", "Sale Total P1,000.00",
  "Credit card PI,000.00", "TOTAL INVOICE PI,000.00",
  "VATable Sales P892.86", "VAT Amount P107.14",
];
function pump(lines: string[]) {
  return paidPesoInvoice(lines.map((text, i) => ({
    text, box: [0.1, i / lines.length, 0.9, (i + 0.7) / lines.length],
  })));
}
assert.deepEqual(pump(pumpRows)?.items, [{description: "03 - Diesel", amount: "1000.00"}]);
assert.equal(pump(pumpRows.map(l => l.replace("107.14", "107.15"))), null);
assert.equal(pump(pumpRows.map(l => l.replace("13.822L", "13.900L"))), null);
assert.equal(pump(pumpRows.map(l => l.replace("P1,00.00", "P100.00"))), null);
assert.equal(pump(pumpRows.map(l => l.replace("P1,00.00", "P9,88.00"))), null);
assert.equal(pump([...pumpRows, "VOID"]), null);
assert.equal(pump([...pumpRows, "1000.00 USD"]), null);
const shop = ["Bay Coffee", "Opd by: Example Hospitality Inc.", "Item Price Qty Amount",
  "Tea 25 1 25", "Total PHP 25", "POS Provi der:", "Till Software Inc."];
const asBoxes = (lines: string[]) => lines.map((text, i) => ({
  text, box: [0, i / lines.length, 1, (i + 0.8) / lines.length] as [number, number, number, number],
}));
assert.equal(pesoStoreHeading(asBoxes(shop), "Till Software Inc"), "Bay Coffee");
assert.equal(pesoStoreHeading(asBoxes(shop), "Example Hospitality Inc"), null);
assert.equal(pesoStoreHeading(asBoxes(shop.slice(1)), "Till Software Inc"), null);
const ticket = ["Island Transit", "T12345678 21/02/2025 08:32 AM", "Coastal Terminal",
  "PORT A - PORT B", "ADULT: 2 x 20.00 =P = 40.00", "CHILD: 1 x 10.00 =P 10.00",
  "Total P 50.00", "Payment Mode : Cash", "Bus: IT5400 Driver: 1120"];
const fare = pesoTransitFare(ticket, "PHP");
assert.equal(fare?.date, "2025-02-21T00:00:00.000Z");
assert.equal(fare?.merchant, "Island Transit");
assert.deepEqual(fare?.items, [{description:"ADULT",amount:"40.00"}, {description:"CHILD",amount:"10.00"}]);
for (const [from, to] of [["21/02", "03/02"], ["21/02", "31/02"], ["2 x", "1 x"],
  ["50.00", "51.00"], ["Cash", "Declined"], ["CHILD:", "Driver:"]]) {
  assert.equal(pesoTransitFare(ticket.map(s => s.replace(from, to)), "PHP"), null);
}
assert.equal(pesoTransitFare(ticket, "USD"), null);
const retail = ["VAT REG TIN: 123-456-789", "Green Tea 1.5 35.00 V", "04801357924681",
  "Banana Bread 2 65.00 N", "04802468135791", "TOTAL P100.00", "RBANK P100.00"];
assert.deepEqual(pesoRetailSummary(asBoxes(retail))?.items,
  [{description:"Green Tea 1.5",amount:"35.00"},{description:"Banana Bread 2",amount:"65.00"}]);
assert.equal(pesoRetailSummary(asBoxes(retail.map(s => s.replace("35.00", "34.99"))))?.items, null);
assert.equal(pesoRetailSummary(asBoxes(retail.map(s => s.replace("RBANK P100.00", "RBANK P90.00")))), null);
assert.deepEqual(pesoRetailSummary(asBoxes(["VAT Reg TIN 123", "Total PHP:", "120.00", "MAYA:", "120.00"])), {total:"120.00",items:null});
assert.equal(hasIdentifierOnlyLabel([{description:"NCB CHAM", amount:"40.75"}], ["11152526 NCB CHAM", "Pasta 40.75V"]), true);
assert.equal(hasIdentifierOnlyLabel([{description:"TEA", amount:"40.75"}], ["11152526 TEA", "TEA 40.75V"]), false);
const cashBasket = ["VAT REG TIN: 123-450-987", "MIN: 123", "SI No: 888",
  "Item Price Qty Amount", "Salted Eggs 6 47,50V", "01234567 RET", "Kiwi 250-400 52.50E",
  "Items Purchased: 2", "Total: 100.00", "Cash: 500.00", "CHANGE: -400.00"];
assert.deepEqual(pesoRetailSummary(asBoxes(cashBasket)), {total:"100.00", items:[
  {description:"Salted Eggs 6",amount:"47.50"}, {description:"Kiwi 250-400",amount:"52.50"}]});
assert.equal(pesoRetailSummary(asBoxes([...cashBasket.slice(0,-1),"-400.00","Change:"]))?.items?.length, 2);
for (const [old, replacement] of [["400.00","399.99"],["Purchased: 2","Purchased: 3"],
  ["47,50V","47,51V"],["Item Price","Unit Price"],["MIN:", "USD MIN:"]]) {
  assert.equal(pesoRetailSummary(asBoxes(cashBasket.map(row => row.replace(old, replacement)))), null);
}
assert.equal(repeatedCompanyHeading(["FRESH MARKET INC.", "Fresh Narket Inc."]), "FRESH MARKET INC.");
assert.equal(repeatedCompanyHeading(["SALES INVOICE", "Metro Inc."]), null);

const field = (x:number, y:number, width:number, text:string) => ({
  text, box:[x,y,x+width,y+.014] as [number,number,number,number]});
const columnFixture = [field(.1,.1,.055,"Item"),field(.45,.1,.045,"Qty"),field(.63,.1,.1,"Amount"),
  field(.1,.19,.25,"Mango"),field(.63,.18,.10,"75.00E"),field(.3,.21,.22,"150.00 0.500KIL"),
  field(.1,.24,.22,"Lime"),field(.63,.23,.10,"5.00V"),field(.1,.28,.22,"Peanuts"),
  field(.63,.27,.10,"20.00V"),field(.1,.32,.25,"Items purchased:"),field(.53,.32,.05,"3"),
  field(.1,.36,.09,"Total:"),field(.63,.36,.1,"100.00"),field(.1,.4,.08,"Maya:"),field(.63,.4,.1,"100.00")];
assert.deepEqual(countedPesoColumns(columnFixture)?.items, [
  {description:"Mango",amount:"75.00"}, {description:"Lime",amount:"5.00"}, {description:"Peanuts",amount:"20.00"}]);
for (const [old,replacement] of [["0.500","0.505"],["5.00V","6.00V"],["Peanuts","Refund"],["Qty","Other"]])
  assert.equal(countedPesoColumns(columnFixture.map(r=>({...r,text:r.text.replace(old,replacement)}))),null);
const pieceRows = ["Sunny Mart","Sunny Philippines Inc.","POS Serial No: 123","Transaction Number:123",
  "Green beans 200g","1 PC","Tea 15g","2 PC * 15.00 30.00 V","ITEMS PURCHASED: 3",
  "Total 65.00","Sales: 65.00","MAYA PHP 65.00","Our policy allows a full refund."];
const register = printedPieceBasket(pieceRows)!;
assert.ok(register);
assert.equal(matchPieceBasket(register, []),null);
assert.equal(matchPieceBasket(register,[{description:"Green beans",amount:"35.00"}]),null);
assert.equal(matchPieceBasket(register,[{description:"Green beans 200g PC",amount:"34.99"}]),null);
assert.deepEqual(matchPieceBasket(register,[{description:"Green beans 200g PC",amount:"35.00"}]),
  [{description:"Green beans 200g",amount:"35.00"},{description:"Tea 15g",amount:"30.00"}]);
assert.equal(printedPieceBasket(pieceRows.map(row=>row.replace("2 PC","3 PC"))),null);
assert.equal(printedPieceBasket(pieceRows.map(row=>row.replace("Green beans","Refund beans"))),null);
console.log("Philippine receipt section checks passed");

const itemRows = [
  {description:"4:56 PM SI No", amount:"4185.47"},
  {description:"Flour", amount:"35.00"},
  {description:"Rice", amount:"45.00"},
  {description:"Total Tender", amount:"100.00"},
];
const fiscalSummary = ["TOTAL 80.00","Cash 100.00","Change Due (20.00)","VAT SUMMARY"];
assert.deepEqual(boundedFiscalBasket(itemRows,"80.00",["Item",...fiscalSummary]), itemRows.slice(1,3));
assert.equal(boundedFiscalBasket(itemRows,"81.00",["Item",...fiscalSummary]),null);
assert.equal(boundedFiscalBasket(itemRows,"80.00",["Item",...fiscalSummary.filter(s=>!s.startsWith("Cash"))]),null);

import { printedRegisterExtensions } from "../../shared/printed-register-extensions";
const quantityReceipt = ["CORNER MARKET", "CORNER MARKET", "Sales Invoice", "04/17/2026 18:47",
  "2 Mango 19g @20.50 41.00", "3 Drink 21 63.00", "5 Item(s)", "TOTAL DUE PHP 104.00",
  "CASH 200.00", "CHANGE PHP 96.00", "Zero-Rated Sales 0.00"];
assert.deepEqual(printedRegisterExtensions(quantityReceipt)?.items, [
  {description:"Mango 19g",amount:"41.00"}, {description:"Drink",amount:"63.00"}]);
for (const [index,replacement] of [[4,"2 Mango 19g @20.50 82.00"],[6,"2 Item(s)"],
    [9,"CHANGE PHP 95.00"],[3,"04/05/2026 18:47"]] as const) {
  const changed = [...quantityReceipt];
  changed[index] = replacement;
  assert.equal(printedRegisterExtensions(changed),null);
}

import { printedCashSale } from "../../shared/printed-register-extensions";
const cashReceipt = ["SALE", "QTY CODE/NAME AMT", "6 BREAD ROLL 36.C0", "PAYMENT DETAILS",
  "PAYMENT MODE CASH","CASH 56.00","CHANGE 20.00","TOTAL SALES 36.00"];
assert.deepEqual(printedCashSale(cashReceipt),{items:[{description:"BREAD ROLL",amount:"36.00"}],total:"36.00"});
assert.equal(printedCashSale([...cashReceipt,"TOTAL SALES 136.00"]),null);
assert.equal(printedCashSale(cashReceipt.map(s=>s.replace("20.00","2.00"))),null);
assert.equal(printedCashSale(cashReceipt.map(s=>s.replace("36.C0","36.80"))),null);

import { countedCashRegister, pesoCashSettlement, pesoSkuLines } from "../../shared/printed-register-extensions";
import { corroboratedHeadingWord } from "../lib/receipt-merchant-heading";
const countedRows = ["Philipp ines","12/30/2025(Tue) 15:21:47","INVOICE #31","STAFF:R",
  "Cocoa 200ml 30.00V","Apple 500ml","39.00 X 2","Rice crackers 79.00V","Total (4) T87.00","CASH 200.00","CHANGE 13.00"];
assert.deepEqual(countedCashRegister(countedRows),{date:"2025-12-30",currency:"PHP",total:"187.00",
  items:[{description:"Cocoa 200ml",amount:"30.00"},{description:"Apple 500ml",amount:"78.00"},{description:"Rice crackers",amount:"79.00"}]});
for (const [a,b] of [["(Tue)","(Sun)"],["CHANGE 13","CHANGE 12"],["(4)","(3)"],["39.00 X 2","39.00 X 2 39.00V"],["Philipp ines","USD Philippines"]]) {
  assert.equal(countedCashRegister(countedRows.map(s=>s.replace(a,b))),null);
}
const skuRows=["VAT REG TIN: 123","4123456789101 SOAP 200G","1 X 35.00 35.00 V","4123456789102 MILK 1L","1 X 50.00 55.00 V","Total Ptp 85.00","CASH 100.00","CHANGE Php 15.00","Item Purchased: 2"];
assert.equal(pesoCashSettlement(skuRows),"85.00");
assert.deepEqual(pesoSkuLines(skuRows,"85.00"),[{description:"SOAP 200G",amount:"35.00"},{description:"MILK 1L",amount:null}]);
assert.equal(pesoSkuLines(skuRows.map(s=>s.replace("CHANGE Php 15","CHANGE Php 5")),"85.00"),null);
assert.equal(corroboratedHeadingWord("NEW MAN1 LA BAKERY",["NEW MAN1 LA BAKERY","New Manila City"]),"NEW MANILA BAKERY");
assert.equal(corroboratedHeadingWord("NEW MAN1 LA BAKERY",["NEW MAN1 LA BAKERY","New Town"]),null);

const validityOnly = singleReadReceiptPreview(
  "Island Grocer\nSALES INVOICE\nApple 280.61\nPHP 280.61\nZero-Rated Sales 0.00\n1132 06/01/20 - 07/31/25", "PHP");
assert.equal(validityOnly.billDate, null);
assert.equal(validityOnly.disputedSaleDate, true);
assert.ok(!validityOnly.items.some(item => item.description === "Zero-Rated Sales"));

const redundantPrice = skuRows.flatMap(row => row.startsWith("Total Ptp") ? ["Total Discount 0.00",row] : [row.replace("50.00 55.00","50.80 53.00")]);
assert.equal(pesoSkuLines(redundantPrice,"85.00")?.[1].amount,"50.00");
assert.equal(pesoSkuLines(redundantPrice.map(row => row.replace("53.00","50.90")),"85.00")?.[1].amount,null);
assert.equal(pesoSkuLines([...redundantPrice,"Service charge 1.00"],"85.00")?.[1].amount,null);

import { salesHeaderDate } from "../lib/receipt-fiscal-register";
const datedTill = ["SALES INVOICE","SI#: 421","DATE: 4/5/2025 TIME: 1:34:00 PM",
  "QTY DESCRIPTION AMOUNT","1 BREAD 25.00","ACC VALID UNTIL: 12/31/2026","PTU DATE ISSUED: 11/19/2017"].join("\n");
assert.equal(salesHeaderDate(datedTill,"2025-04-05"),"2025-04-05");
assert.equal(salesHeaderDate(datedTill,"2017-11-19"),null);
assert.equal(salesHeaderDate(datedTill.replace("12/31","31/12"),"2025-04-05"),null);
assert.equal(salesHeaderDate(datedTill.replace("4/5","2/30"),"2025-03-02"),null);
assert.equal(salesHeaderDate(datedTill.replace("DATE: 4/5","PTU DATE ISSUED: 4/5"),"2025-04-05"),null);

import { fiscalRegisterSale, pesoFuelSale } from "../lib/receipt-fiscal-register";
const marketPrint = ["ISLAND MARKET","MANILA PHILIPPINES","VAT REG TIN 111-222-333","QTY DESCRIPTION(S) PRICE",
  "2 DRIED MANGO 80.00V","@ 40.00","2 ITEM(S)","TOTAL 80.00","CASH 100.00","CHANGE 20.00",
  "VAT SALE: 71.43","VAT-EXEMPT SALE: 0.00","VAT ZERO-RATED SALE: 0.00","TOTAL SALE: 80.00","12% VAT: 8.57",
  "THANK YOU FOR CHOOSING ISLAND MARKET","FINAL PERMIT TO USE NUMBER","DATE ISSUED: 01/17/2024",
  "DATE OF PURCHASE","06/08/2025 10:20:00 AM"].join("\n");
const baseSale = {...singleReadReceiptPreview(marketPrint,"PHP"),invoiceSuggestion:null,total:null,currencyWarning:null};
assert.equal(fiscalRegisterSale(baseSale,marketPrint)?.billDate?.slice(0,10),"2025-06-08");
assert.equal(fiscalRegisterSale(baseSale,marketPrint)?.items[0].amount,"80.00");
assert.equal(fiscalRegisterSale(baseSale,marketPrint.replace("CASH 100","CASH 110")),null);
assert.equal(fiscalRegisterSale(baseSale,marketPrint.replace("@ 40","@ 45")),null);
assert.equal(fiscalRegisterSale(baseSale,marketPrint.replace("01/17","01/07")),null);
const fuelPrint = ["COAST - NORTH","OPERATOR: COAST FUELS","Philippines","RETAIL SALE OF AUTOMOTIVE FUEL","VAT Registered",
  "06/20/2025 3:45 PM","02-DIESEL","2.000L x 60.00 P/L VAT P120.00","Sale Total P120.00","CASH P120.00","TOTAL INVOICE P120.00",
  "TOTAL VOLUME 2.000L","VATable Sale P107.14","VAT Amount P12.86"].join("\n");
assert.equal(pesoFuelSale(baseSale,fuelPrint)?.items[0].description,"02-DIESEL");
assert.equal(pesoFuelSale(baseSale,fuelPrint.replace("P107.14","P108.14")),null);
assert.equal(pesoFuelSale(baseSale,fuelPrint.replace("2.000L x","2.900L x")),null);

import { corroboratedQuantitySale } from "../lib/receipt-fiscal-register";
const bulkSale = ["ISLAND RETAIL","VAT REG. TIN: 123-456-789-00000","QUEZON CITY","SALES INVOICE",
  "SI#: 432","DATE: 4/5/2025 TIME: 2:03:00 PM","QTY DESCRIPTION AMOUNT",
  "10 Manila Paper 1,120.00","SP#C4 @P112.00ea","Total QTY: 10","AMOUNT DUE: 1.120.00",
  "Cash: 1,500.00","Change: 380.00","VATABLE SALE: 1,000.00","VAT AMOUNT: 120.00",
  "VAT EXEMPT SALE: 0.00","ZERO RATED SALE: 0.00","PTU DATE ISSUED: 01/19/2017"].join("\n");
const visualSale = {currency:null,merchant_raw:"ISLAND RETAIL",transaction_date:"2025-04-05",total:1120,
  line_items:[{description:"Manila Paper",unit_price:112,quantity:10,amount:1120,confidence_score:90}]};
const checkedSale = {...baseSale,backupParser:{model:"test",schemaValidated:true,confidence:90,promptVersion:"test",reason:"test"}};
assert.equal(corroboratedQuantitySale(checkedSale,bulkSale,visualSale)?.items[0].description,"Manila Paper SP#C4");
assert.equal(corroboratedQuantitySale(checkedSale,bulkSale.replace("380.00","381.00"),visualSale),null);
assert.equal(corroboratedQuantitySale(checkedSale,bulkSale,{...visualSale,currency:"USD"}),null);
assert.equal(corroboratedQuantitySale(checkedSale,bulkSale.replace("QTY: 10","QTY: 11"),visualSale),null);
