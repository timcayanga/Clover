import assert from "node:assert/strict";
import {
  receiptAdjustmentItems,
  splitItemTotals,
  suggestBillCategory,
  paymentRequestMessage,
} from "../../shared/split-bill-experience";
import {
  mobileSplitBillInput,
  mobileSplitBillPayload,
} from "../lib/mobile-together-input";
import { mergeMobileBillEdit } from "../lib/mobile-split-bill-edit";
import { mobileOperation } from "../lib/mobile-api-policy";
const people = [
  { id: "alex", name: "Alex" },
  { id: "jamie", name: "Jamie" },
  { id: "sam", name: "Sam" },
];
const items = [
  {
    id: "1",
    description: "Pasta",
    amount: "450",
    participantIds: people.map((p) => p.id),
  },
  {
    id: "2",
    description: "Chicken",
    amount: "450",
    participantIds: ["alex", "jamie"],
  },
  { id: "3", description: "Coffee", amount: "300", participantIds: ["sam"] },
];
assert.deepEqual(splitItemTotals(people, items), {
  alex: 375,
  jamie: 375,
  sam: 450,
});
assert.deepEqual(
  splitItemTotals(people, [{ ...items[0], participantIds: [] }]),
  { alex: 0, jamie: 0, sam: 0 },
);
assert.deepEqual(
  Object.values(splitItemTotals(people, [{ ...items[0], amount: "1" }])),
  [0.34, 0.33, 0.33],
);
assert.deepEqual(
  splitItemTotals(people, [
    {
      ...items[0],
      splitMethod: "percentage",
      amount: "100",
      allocations: [
        { participantId: "alex", value: "50" },
        { participantId: "jamie", value: "30" },
        { participantId: "sam", value: "20" },
      ],
    },
  ]),
  { alex: 50, jamie: 30, sam: 20 },
);
assert.deepEqual(splitItemTotals(people, items, 120), {
  alex: 412.5,
  jamie: 412.5,
  sam: 495,
});
assert.deepEqual(splitItemTotals(people, items, -120), {
  alex: 337.5,
  jamie: 337.5,
  sam: 405,
});
assert.equal(suggestBillCategory("Food")?.name, "Food & Dining");
assert.equal(suggestBillCategory("North Kitchen",["Soup","Noodles"])?.name,"Food & Dining");
assert.equal(suggestBillCategory("North",["Ramen","Service Charge"])?.name,"Food & Dining");
assert.equal(suggestBillCategory("North Supermarket",["Noodles","Coffee"])?.name,"Groceries");
assert.equal(suggestBillCategory("Kitchen Supplies",["Soup bowls","Noodle maker"]),null);
assert.equal(suggestBillCategory("Unknown")?.name, undefined);
const message = paymentRequestMessage("Jamie", [
  {
    title: "Lunch",
    payeeName:"Alex",bankDetails:["Test bank · 1234"],
    amount: "375",
    currency: "PHP",
    date: "2026-10-22",
    url: "https://clover.ph/split-bill/request/aaaaaaaaaaaaaaaaaaaa",
  },
  {
    title: "Taxi",
    amount: "100",
    currency: "PHP",
    url: "https://clover.ph/split-bill/request/bbbbbbbbbbbbbbbbbbbb",
  },
]);
assert.match(message, /Hi Jamie!/);
assert.match(message, /Alex is requesting PHP 475.00/);
assert.match(message, /Bank details\nTest bank · 1234/);
assert.match(message, /request\/bills#aaaaaaaaaaaaaaaaaaaa,bbbbbbbbbbbbbbbbbbbb/);
assert.match(message, /Already paid\? Let Alex know/);
const input = {
  title: "Lunch",
  note: "",
  billDate: "2026-10-22",
  currency: "PHP",
  total: "1200",
  participants: people.map((p) => ({ name: p.name })),
  paidByIndex: 0,
  reviewedItems: items.map((item) => ({
    description: item.description,
    amount: item.amount,
    participantIndexes: item.participantIds.map((id) =>
      people.findIndex((p) => p.id === id),
    ),
    splitMethod: "equal" as const,
    allocations: [],
  })),
};
const payload = mobileSplitBillPayload(mobileSplitBillInput.parse(input));
assert.equal(payload.items.length, 3);
assert.equal(payload.items[1].participantIds.length, 2);
assert.equal(payload.items[2].participantIds.length, 1);
assert(
  !mobileSplitBillInput.safeParse({
    ...input,
    reviewedItems: [{ ...input.reviewedItems[0], participantIndexes: [] }],
  }).success,
);
assert(
  !mobileSplitBillInput.safeParse({
    ...input,
    reviewedItems: [
      { description: "Bad", amount: "1200", participantIndexes: [29] },
    ],
  }).success,
);
assert.equal(
  mobileOperation("GET", ["split-bills", "bill-id", "payment-requests"]),
  "payment-requests",
);
console.log(
  "PASS Split Bills: landing example totals, checkbox deselection, penny reconciliation, manual items and assignments, category suggestions, multi-bill friendly messages and request retrieval.",
);

import {receiptDiscountItems} from "../../shared/split-bill-experience";
const basket=[{description:"Tea",amount:"100.00"}];
const sale={total:"88.00",discount:"20",tax:"8"};
assert.deepEqual(receiptDiscountItems(basket,sale),[
  {description:"Tax",amount:"8.00"},{description:"Discount",amount:"-20.00"}]);
assert.deepEqual(receiptDiscountItems(basket,{...sale,total:"100"}),[]);
assert.deepEqual(receiptDiscountItems(basket,{...sale,discountParts:["10","9"]}),[]);
const discounted={...input,total:"80",expense:{workspaceId:"test",splitOnly:true,attemptId:"8319927a-626c-4e49-b802-f1427e5e1531"},
  receipt:{fileName:"scan.jpg",mimeType:"image/jpeg",storageKey:"split-bill-receipts/test",text:"Discount 20",confidence:80,discount:"20",items:basket},
  reviewedItems:[...basket,{description:"Discount",amount:"-20"}]};
assert.equal(mobileSplitBillPayload(mobileSplitBillInput.parse(discounted)).items[1].amount,"-20");
for(const bad of [
  {...discounted,receipt:undefined},
  {...discounted,receipt:{...discounted.receipt,discount:"30"}},
  {...discounted,reviewedItems:[{...basket[0],participantIndexes:[0]},discounted.reviewedItems[1]]},
  {...discounted,reviewedItems:[basket[0],{description:"Cash",amount:"-20"}]}
]) assert.equal(mobileSplitBillInput.safeParse(bad).success,false);
const multiple={...discounted,receipt:{...discounted.receipt,discountParts:["15","5"]},
  reviewedItems:[basket[0],{description:"Discount",amount:"-5"},{description:"Discount",amount:"-15"}]};
assert.equal(mobileSplitBillInput.safeParse(multiple).success,true);
assert.equal(mobileSplitBillInput.safeParse({...multiple,receipt:{...multiple.receipt,discountParts:["10","10"]}}).success,false);
import {printedRupiahDiscounts} from "../lib/receipt-printed-discounts";
const rawSale={confidence_score:95,total:8800,subtotal:8000,tax:800,line_items:[{description:"Tea",amount:10000}]};
const paper="Tea 10.000\nDisc Item 20%\n-2.000\nBag 0\nSubtotal 8000\nTax 800\nTotal 8800";
assert.deepEqual(printedRupiahDiscounts(paper,rawSale)?.parts,["2000.00"]);
assert.equal(printedRupiahDiscounts(paper,rawSale)?.backup.line_items.length,2);
for(const changed of [paper+"\nVOID",paper+"\nTotal 8800",paper.replace("20%","10%"),paper.replace("-2.","2."),paper.replace("8000","7000")])
  assert.equal(printedRupiahDiscounts(changed,rawSale),null);
assert.equal(printedRupiahDiscounts(paper,{...rawSale,discount:1000}),null);
import {rupiahCashConflict} from "../lib/receipt-cash-crosscheck";
import {quantityOnlyLabel} from "../lib/receipt-word-wrap";
const tender="Tea 10,000\nSubtotal 18,000\nTax 1,000\nTotal\n11,000\nCash 20,000\nChange Rp.9,000";
const mistaken={total:19000,tax:1000,line_items:[{description:"Tea",amount:10000}]};
assert.equal(rupiahCashConflict(tender,mistaken)?.items.length,1);
assert.equal(rupiahCashConflict(tender.replace("10,000","12,000"),mistaken)?.items.length,0);
assert.equal(rupiahCashConflict(tender.replace("9,000","8,000"),mistaken),null);
assert.equal(rupiahCashConflict(tender,{...mistaken,total:11000}),null);
const codedTea="Tea A123456\n2 10,000 20,000";
const qty={description:"2",amount:"20000"};
assert.equal(quantityOnlyLabel(codedTea,qty),"Tea");
assert.equal(quantityOnlyLabel(codedTea+"\n"+codedTea,qty),null);
assert.equal(quantityOnlyLabel(codedTea.replace("Tea","Invoice"),qty),null);
assert.equal(quantityOnlyLabel(codedTea,{...qty,amount:"10000"}),null);
import {printedVariantLabel} from "../lib/receipt-word-wrap";
const variant={description:"Tea",amount:"12000.00",quantity:1};
const localVariants=[{...variant,description:"B Tea"}];
assert.equal(printedVariantLabel("1 B Tea 12.000",variant,localVariants),"B Tea");
assert.equal(printedVariantLabel("1 C Tea 12.000",variant,localVariants),null);
assert.equal(printedVariantLabel("1 B Tea 12.000",variant,[...localVariants,...localVariants]),null);
assert.equal(rupiahCashConflict(tender,{...mistaken,line_items:[{description:"Pie",amount:10000}]})?.items.length,0);
import {disputedPrintedRows} from "../lib/receipt-backup-preview";
const disputedRows=[{description:"Coffee",amount:"12000"},{description:"Toast",amount:"2000"}];
const disputedText="1 Coffee\n1 Toast\nTotal\n15,000";
assert.deepEqual(disputedPrintedRows(disputedText,"15000",disputedRows),disputedRows);
assert.equal(disputedPrintedRows(disputedText,"14000",disputedRows),undefined);
assert.equal(disputedPrintedRows(disputedText,"15000",[...disputedRows].reverse()),undefined);
assert.equal(disputedPrintedRows(disputedText+"\nVOID","15000",disputedRows),undefined);
assert.deepEqual(receiptDiscountItems(basket,{total:"100",discount:"10",tax:"10"}),[]);
assert.deepEqual(receiptDiscountItems(basket,{total:"105",discount:"10",tax:"10",serviceCharge:"5"}),[]);
assert.deepEqual(disputedPrintedRows("1 Coffoe\n1 Toast\nTotal 15,000","15000",disputedRows),disputedRows);
assert.equal(disputedPrintedRows("1 Coffoe\n1 Coffie\n1 Toast\nTotal 15,000","15000",disputedRows),undefined);
import {printedCountSuffix,printedRestaurantTax} from "../lib/receipt-word-wrap";
const branded=[{description:"Garden Tea x 1",amount:"12000.00"}];
assert.equal(printedCountSuffix("Garden Tea x 1 12.000",variant,branded),"Garden Tea");
assert.equal(printedCountSuffix("Garden Tea x 1 13.000",variant,branded),null);
assert.equal(printedCountSuffix("Garden Tea x 1 12.000",variant,[]),null);
assert.equal(printedRestaurantTax("PB-1 10%","2818","28182","2818","31000"),true);
assert.equal(printedRestaurantTax("PB-1 10%","2818","28182","2818","28182"),false);

import {collapseFreeCount,registerProduct} from "../lib/receipt-word-wrap";
const memberText="Tea\n10,000\nMember rebate -2,000\nSubtotal: 10,000\nDiscount: -2,000\nTax: 800\nTotal: 8,800\nCash: 8,800";
const member={...rawSale,subtotal:10000,discount:-2000,line_items:[...rawSale.line_items,{description:"Member rebate",amount:-2000}]};
const oneCredit=printedRupiahDiscounts(memberText,member);
assert.deepEqual(oneCredit?.parts,["2000.00"]);
assert.deepEqual(oneCredit?.backup.line_items,rawSale.line_items);
assert.equal(member.line_items.length,2);
for(const other of [memberText.replace("rebate -2","rebate -1"),memberText.replace("Cash: 8","Cash: 9"),memberText.replace("Tea","Soup")])
  assert.equal(printedRupiahDiscounts(other,member),null);
const twoSales="Tea 10,000\nDiscount (2,000)\n(20%)\nToast 5,000\nDiscount (1,000)\n(20%)\nSubtotal 12000\nTotal 12000";
const twoRaw={confidence_score:90,subtotal:12000,total:12000,discount:2000,line_items:[...rawSale.line_items,{description:"Toast",amount:5000}]};
assert.deepEqual(printedRupiahDiscounts(twoSales,twoRaw)?.parts,["2000.00","1000.00"]);
assert.equal(printedRupiahDiscounts(twoSales.replace("(20%)","(25%)"),twoRaw),null);
const freePair={line_items:[{description:"3X",quantity:3,amount:0},{description:"Free candles",amount:0}]};
assert.deepEqual(collapseFreeCount("3X @0 0\nFREE CANDLES",freePair).line_items,[freePair.line_items[1]]);
assert.equal(collapseFreeCount("3X @0 0\nOther",freePair),freePair);
const numbered=[{description:"1",amount:"12000"}];
assert.equal(registerProduct("Tea / A123456\n12,000 0.00 12,000","Tea",numbered),"Tea");
assert.equal(registerProduct("Tea / A123456\n12,000 0.00 12,000","Cafe",numbered),null);
import {isPricedItemTitle as pricedTitle} from "../../shared/split-bill-experience";
const food=[{description:"Crispy Chicken",amount:"40000.00"}];
assert.equal(pricedTitle("Cispy Chicken 40,000",food),true);
assert.equal(pricedTitle("Chicken House 40,000",food),false);
assert.equal(pricedTitle("Crispy Chicken 50,000",food),false);
assert.equal(pricedTitle("Crispy Chicken",food),false);
assert.equal(suggestBillCategory("Market Kitchen", ["Crispy Tofu", "Iced Tea"]).name, "Food & Dining");
assert.equal(suggestBillCategory("Harbor Grill", ["Milk Tea", "Soda"]).name, "Food & Dining");
assert.equal(suggestBillCategory("Harbor Grocery", ["Milk Tea", "Soda"]).name, "Groceries");
assert.equal(pricedTitle("aaaaa 12,500", [{description:"Tea",amount:"12500.00"}]),true);
assert.equal(pricedTitle("aaaaa 12,500", [{description:"Tea",amount:"500.00"}]),false);
assert.equal(suggestBillCategory("Receipt", ["Soup", "Mineral Water"])?.name, "Food & Dining");
assert.equal(suggestBillCategory("Receipt", ["Bottled Water"]), null);
assert.equal(suggestBillCategory("City Water", ["Monthly bill"])?.name, "Utilities");

// A named credit needs one exact signed row in the primary transcript.
// Legacy generic credits still work, including offline retries.
{
  const credit = {description:"Online Offer",amount:"-20"};
  const named = (text:string) => ({
    ...discounted, receipt:{...discounted.receipt,text}, reviewedItems:[...basket,credit]
  });
  const text = "[[CLOVER_LOCAL_RECEIPT_OCR_V1]]\n{}\n[[OCR_TEXT]]\nOnline Offer (20.00)";
  assert.equal(mobileSplitBillInput.safeParse(named(text)).success,true);
  assert.equal(receiptDiscountItems(basket,{...sale,receiptText:text})[1].description,credit.description);
  for (const invalid of ["Online Offer 20.00","Online Offer (21.00)",text+"\nComp -20.00","Cash -20.00","[[CLOVER_LOCAL_RECEIPT_OCR_V1]]\nOnline Offer (20.00)"]) {
    assert.equal(mobileSplitBillInput.safeParse(named(invalid)).success,false);
    assert.equal(receiptDiscountItems(basket,{...sale,receiptText:invalid})[1].description,"Discount");
  }
  assert.equal(receiptDiscountItems(basket,{...sale,receiptText:"Birthday $20 20.00-"})[1].description,"Birthday");
}

{
  const charge=(receiptText:string)=>receiptAdjustmentItems([{description:"Lunch",amount:"20.00"}],{total:"21.70",tax:"1.70",receiptText})[0]?.description;
  assert.equal(charge("Sales Tax $1.70"),"Sales Tax");
  assert.equal(charge("Sales Tax $1.07"),"Tax");
  assert.equal(charge("Sales Tax $1.70\nCity tax 0.25"),"Tax");
  assert.equal(charge("<VAT 8.5% 1.70"),"VAT 8.5%");
  assert.equal(charge("Sales Tax 8.5 $1.70"),"Sales Tax 8.5");
  assert.equal(charge("Sales Tax 8.6 $1.70"),"Tax");
  assert.equal(charge("VAT 8.5% 1.70\nVAT 8.5% 1.70"),"Tax");
}

{
  const offer = "40.00 50%OFF Member -0.50 20.00";
  const label = (receiptText:string) => receiptDiscountItems(basket,{...sale,receiptText})[1].description;
  assert.equal(label(offer),"50% OFF Member");
  for(const invalid of [offer.replace("50%","40%"),offer.replace("-0.50","0.50"),
    offer.replace("40.00","41.00"),offer+"\nOther -20.00",offer.replace("Member","Payment")]) {
    assert.equal(label(invalid),"Discount");
  }
}

import {receiptNonMerchantText as rejectedHeading,receiptMetadataLine as metadataOnly} from "../../shared/split-bill-experience";
{
  assert.equal(rejectedHeading("Town, NY 1O001","Town, NY 10001"),true);
  assert.equal(rejectedHeading("212) 555-0123 12 Grove St","Phone"),true);
  assert.equal(rejectedHeading("The Grove","The Grove"),false);
  assert.equal(rejectedHeading("with beans served on toast","with beans served on toast 5,95\n123 Check Closed"),true);
  assert.equal(metadataOnly("Town, NY 10001","Town, NY 10001","100.01"),true);
  assert.equal(metadataOnly("Town, NY 10001","Town, NY 10001\n100.01","100.01"),false);
}
{
  const fee = (receiptText:string) => receiptAdjustmentItems([{description:"Lunch",amount:"20.00"}],
    {total:"22.00",serviceCharge:"2.00",receiptText})[0]?.description;
  assert.equal(fee("Subtotal 20.00\nCarry Out 2.00\nTotal 22.00"),"Carry Out");
  assert.equal(fee("Delivery Fee 2.00\nSubtotal 20.00\nTotal 22.00"),"Service Charge");
  assert.equal(fee("Subtotal 20.00\nCarry Out 2.00\nTip 2.00\nTotal 22.00"),"Service Charge");
}
{
  const charge = (receiptText:string) => receiptAdjustmentItems([{description:"Meal",amount:"30.63"}],
    {total:"31.24",serviceCharge:"0.61",receiptText})[0]?.description;
  assert.equal(charge("SERV.CHARGE(2%) 0.61"),"SERV.CHARGE(2%)");
  assert.equal(charge("SERV.CHARGE(3%) 0.61"),"Service Charge");
  assert.equal(charge("SERV.CHARGE(2%) 0.61\nService Charge 0.61"),"Service Charge");
  const tax = (receiptText:string) => receiptAdjustmentItems([{description:"Meal",amount:"10.00"}],
    {total:"11.00",tax:"1.00",receiptText})[0]?.description;
  assert.equal(tax("Total Tax: $1.00"),"Total Tax");
  assert.equal(tax("Total Tax: $2.00"),"Tax");
}
