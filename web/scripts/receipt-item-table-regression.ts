import "./receipt-column-regression";
import { classifyUnsettledPurchaseDocument as invoiceStatus } from "../lib/purchase-document-payment";
import { witnessedPriceColumn } from "../lib/receipt-ordered-lines";
import { suggestedUSPurchaseDate } from "../lib/receipt-date-evidence";
import {
  reconcileDetachedRegister,
  matchingPrintedBasket as matchEcho,
} from "../lib/receipt-ordered-lines";
import { readPrintedReceiptCurrency as readSaleCurrency } from "../lib/receipt-currency-evidence";
import { isSuspiciousReceiptMerchantName as suspiciousHeading } from "../lib/split-bill";
import {
  corroborateMerchant,
  printedPayableForReview,
} from "../lib/receipt-ordered-lines";
import { cashMenuPurchase } from "../lib/receipt-ordered-lines";
import { singlePrintedPurchaseDate } from "../lib/receipt-date-evidence";
import { corroboratesCashFooter, readSeatTotals, shiftedRegisterSummary, corroboratesTaxTable } from "../lib/receipt-tax-columns";
import { isPricedItemTitle, receiptAdjustmentItems } from "../../shared/split-bill-experience";
import { netPromotionalTable, clippedCashTable, matchesCountedTaxTable, countedTaxTable, countedCashTable, discountedRegisterTable, extendedRegisterTable, groupedItemsForReview, groupedChargeSummary, groupedPayableForReview, matchesPrintedCashTable, readGroupedCashTable } from "../lib/receipt-printed-table";
import {parseDeviceReceipt, needsReceiptPhotoBackup} from "../lib/device-receipt";
import {createHash} from "node:crypto";
import {corroboratedGuestCheck, completeChargedReceipt, recoverDeviceItems, deviceBillRead, reconciledDeviceBill, singleReadReceiptPreview} from "../lib/receipt-progressive.server";
import {editableReceiptItems} from "../../shared/split-bill-experience";
import { splitBillDraftFromReceiptPreview } from "../lib/split-bill";
import { mergeReceiptBackup } from "../lib/receipt-backup-preview";
import assert from "node:assert/strict";
import { reconcilesPreTaxServiceCharge, readRinggitNettTable, hasPrintedQuantityConflict, reconcilesReviewedDiscountPhoto, canPreviewLocalReceiptItems, hasPrintedItemizedTotal, readPartialPriceColumn, readOpticalItemQuantities, readChargedReceiptTable, readReconciledItemTable, readSubtotalItems } from "../lib/receipt-item-table";
import { parseReceiptPhotoText, parseReceiptText } from "../lib/split-bill";
import { locateDamagedReceiptPrices, recoverReceiptPrices } from "../lib/receipt-price-column";
import { applyVerifiedMarginReadings, recordVerifiedMarginReadings, recordReceiptQuantityCrop, recordReceiptTableCrop, readReceiptOpticalEvidence, hasConflictingReceiptTotalReading, encodeLocalReceiptOcr, readLocalReceiptOcrText, receiptDateDisagreements, recordReceiptDateCheck } from "../lib/local-receipt-ocr-envelope";
import { resolvePositiveImportDocumentRoute } from "../lib/positive-import-route";
import { qualifyDeviceReceiptReading } from "../lib/device-receipt-reading";
import { normalizeDeviceTextEvidence, type OpticalTextLine } from "../../shared/device-text-evidence";

const text = `THE SPIRITS LIBRARY INC.
AuditCHECK: 80326
Transaction Type: MAIN BAR
Qty Ite Deseription Am
1 Mocktail 350.00
REFRESHING
1 Cavinti Fizz 480.00
1 Punch from the Past 520.00
Sub-total: 1350.00
Service Chalge: 120.54
3 Iten(s) Tota Aount 1470.54
SUMMARY
Vatable Sales 1206.30
12 VAT:
Zero Rated Sales 0.00
Total Amount 1470.54`;
const expected = [
  {description:"Mocktail REFRESHING", quantity:1, amount:"350.00"},
  {description:"Cavinti Fizz", quantity:1, amount:"480.00"},
  {description:"Punch from the Past", quantity:1, amount:"520.00"},
];
const preview = parseReceiptText(text);
assert.deepEqual(preview.items, expected);
assert.equal(preview.total, "1470.54");
assert.equal(preview.serviceCharge, "120.54");
assert.equal(readReconciledItemTable(text.replace("520.00", "525.00")), null);
assert.equal(readReconciledItemTable(text + "\nTotal Amount 2941.08"), null);
console.log("PASS receipt item bounds, wrapped description, service charge, subtotal and printed total");


const dateLine: OpticalTextLine = {text:"11/19/25",box:[0.2,0.3,0.4,0.34],confidence:.97,
  alternatives:[{text:"11/19/26",confidence:.94}]};
const sourceText = text.replace("AuditCHECK",dateLine.text+"\nAuditCHECK");
const envelope = encodeLocalReceiptOcr({text:sourceText,opticalLines:[dateLine]});
assert.equal(receiptDateDisagreements([dateLine]).length,1);
assert.equal(receiptDateDisagreements([{...dateLine, alternatives:[{text:"11/19/26",confidence:.25}]}]).length,0);
const timedDate = { ...dateLine, text: "Date: 11/19/25 19:42", alternatives: [{text:"Date: 11/18/25 19:42",confidence:.85}] };
assert.deepEqual(receiptDateDisagreements([timedDate])[0]?.candidates, ["11/19/25", "11/18/25"]);
const timedSource = encodeLocalReceiptOcr({ text: timedDate.text, opticalLines: [timedDate] });
assert.equal(readLocalReceiptOcrText(recordReceiptDateCheck(timedSource,timedDate,null)), "Date: [unclear date] 19:42");
assert.equal(readLocalReceiptOcrText(recordReceiptDateCheck(timedSource,timedDate,"11/18/25")), "Date: 11/18/25 19:42");
const blurred = sourceText.replace(/^Total Amount/gm, "Tota! Amount");
const recovered = singleReadReceiptPreview(encodeLocalReceiptOcr({text:blurred,opticalLines:[dateLine]}), "PHP");
assert.deepEqual(recovered.items, expected);
assert.equal(recovered.total, "1470.54");
assert.equal(recovered.serviceCharge, "120.54");
assert.equal(recovered.billDate, null);
assert.equal(readChargedReceiptTable(blurred.replace("3 Iten(s)", "2 Iten(s)")), null);
assert.equal(readChargedReceiptTable(blurred.replace("Tota! Amount 1470.54", "Tota! Amount 1470.64")), null);
const corrected = recordReceiptDateCheck(envelope,dateLine,"11/19/26");
assert.equal(parseReceiptText(corrected).billDate?.slice(0,10),"2026-11-19");
assert.ok(corrected.includes('"original":{"text":"11/19/25"'));
assert.equal(parseReceiptText(corrected).requiresReview,true);
assert.ok(parseReceiptText(corrected).confidence <= 45);
assert.ok(!readLocalReceiptOcrText(recordReceiptDateCheck(envelope,dateLine,null))?.includes("11/19/25"));
assert.equal(qualifyDeviceReceiptReading({text:sourceText,opticalLines:[dateLine],complete:true,
  totalPages:1,pagesRead:1,source:"apple_vision",version:1,durationMs:100}, "statement","PHP"),null);
assert.equal(resolvePositiveImportDocumentRoute(corrected)?.mode,"receipt");
assert.notEqual(resolvePositiveImportDocumentRoute("TRANSACTION HISTORY\nOpening balance 100.00\n"+sourceText)?.mode,"receipt");
console.log("PASS optical date disagreement, corroboration, abstention, evidence retention and document routing");

const unrelated = parseReceiptText("PINE CAFE\n11/19/2026\n1 Dirty Sorbetes 85.00\nTotal Amount 85.00");
assert.equal(unrelated.billDate?.slice(0, 10), "2026-11-19");
assert.equal(unrelated.merchantName, "PINE CAFE");
assert.equal(unrelated.receiptAccountMatch?.accountName ?? null, null);
assert.equal(readReconciledItemTable(text.replace("1 Mocktail", "2 Mocktail"))?.items[0].quantity, 2);

const weighed = "Qty Item Unit Price Amount\n0.375 Coffee Beans 319.99 120.00\n1 Tea 25.00 25.00\nSubtotal 145.00\nTotal Amount 145.00";
assert.deepEqual(readReconciledItemTable(weighed)?.items[0],
  { description: "Coffee Beans", quantity: 0.375, unitPrice: "319.99", amount: "120.00" });
assert.equal(readReconciledItemTable(weighed.replace("319.99", "310.00")), null);
const halfCent = "Qty Item Unit Price Amount\n0.125 Flour 0.20 0.03\nSubtotal 0.03\nTotal Amount 0.03";
assert.equal(readReconciledItemTable(halfCent)?.items[0].amount, "0.03");
assert.equal(readReconciledItemTable(halfCent.replaceAll("0.03", "0.02")), null);
assert.equal(readReconciledItemTable(weighed.replace("0.375", "0,375"))?.items[0].quantity, 0.375);
assert.equal(readReconciledItemTable(weighed.replace(" Unit Price", "")), null);

assert.equal(readReconciledItemTable(weighed + "\nTotal Paid 140.00"), null);
assert.equal(readReconciledItemTable(weighed + "\nTotal Paid 145.00")?.total, "145.00");

assert.equal(hasPrintedItemizedTotal(weighed + "\nAmount Paid 140.00", "145.00", true), false);

const nameFirst = "Description Qty Unit Price Amount\nCoffee Beans 0.375 319.99 120.00\nTea 42 1 25.00 25.00\nSubtotal 145.00\nTotal Amount 145.00";
assert.deepEqual(readReconciledItemTable(nameFirst)?.items, [
  { description: "Coffee Beans", quantity: 0.375, unitPrice: "319.99", amount: "120.00" },
  { description: "Tea 42", quantity: 1, unitPrice: "25.00", amount: "25.00" },
]);
assert.equal(readReconciledItemTable(nameFirst.replace("319.99", "300.00")), null);
assert.equal(readReconciledItemTable(nameFirst + "\nSubtotal 250.00"), null);

const discountedPhoto = `Garden Cafe
Official Receipt
2026-11-19
Item Qty Amount
Price
Cake 2.00 50.00 100.00
Bag 1.00 12.00 12.00
Sub Total 112.00
Discount -12.00
Net Amount 89.29
12%VAT 10.71
AMOUNT DUE 100.00
VAT BREAKDOWN
VAT Amount 10.71`;
const discountDraft = parseReceiptPhotoText(discountedPhoto);
assert.ok(reconcilesReviewedDiscountPhoto(discountedPhoto, discountDraft));
for (const damaged of [
  discountedPhoto.replace("Net Amount 89.29", "Net Amount 39.29"),
  discountedPhoto.replace("2.00 50.00", "3.00 50.00"),
  discountedPhoto.replace("VAT Amount 10.71", "VAT Amount 11.71"),
  discountedPhoto + "\nAmount paid 101.00",
  discountedPhoto + "\nCash 110.00\nChange 12.00",
  discountedPhoto + "\nTotal Due 99.00",
]) assert.equal(reconcilesReviewedDiscountPhoto(damaged, discountDraft), false);
assert.equal(reconcilesReviewedDiscountPhoto(discountedPhoto, { ...discountDraft, requiresReview: false }), false);
const countedTill = "Garden Cafe\nOfficial Receipt\n2026-11-19\nTea 42 2 40.00\nRice 1\n60.00\nTotal Qty\n3\nGross Amount 100.00\nBill Amount 100.00\nCash 150.00\nChange 50.00";
assert.equal(hasPrintedItemizedTotal(countedTill, "100.00", true), true);
assert.deepEqual(readReconciledItemTable(countedTill)?.items, [
  { description: "Tea 42", quantity: 2, amount: "40.00" },
  { description: "Rice", quantity: 1, amount: "60.00" },
]);
for (const invalid of [
  countedTill.replace("Qty\n3", "Qty\n4"),
  countedTill.replace("Rice 1", "Rice"),
  countedTill.replace("Gross Amount 100", "Gross Amount 150"),
  countedTill.replace("Change 50", "Change 60"),
  countedTill + "\nTotal Paid 90.00",
  countedTill + "\nGross Amount 99.00",
  "Bill Amount 120.00\n" + countedTill,
  countedTill + "\nDiscount 10.00",
]) assert.equal(readReconciledItemTable(invalid), null);

const numberedGoods = countedTill.replace("Tea 42 2 40.00\nRice 1\n60.00", "Description Amount\nTea 2 40.00\nBlend 1 60.00");
assert.deepEqual(readReconciledItemTable(numberedGoods)?.items.map(item => item.description), ["Tea 2", "Blend 1"]);
assert.deepEqual(parseReceiptPhotoText(numberedGoods).items.map(item => [item.description, item.quantity]),
  [["Tea 2", undefined], ["Blend 1", undefined]]);

const countedUnitPrices = countedTill.replace("Tea 42 2 40.00\nRice 1\n60.00",
  "Qty Description Unit Price Amount\n2 Green Tea 42 20.00 40.00\n1 Rice Bowl 60.00 60.00");
assert.deepEqual(readReconciledItemTable(countedUnitPrices)?.items, [
  { description: "Green Tea 42", quantity: 2, unitPrice: "20.00", amount: "40.00" },
  { description: "Rice Bowl", quantity: 1, unitPrice: "60.00", amount: "60.00" },
]);
assert.deepEqual(readReconciledItemTable(countedUnitPrices.replace("Unit Price", "UnitPrice"))?.items,
  readReconciledItemTable(countedUnitPrices)?.items);
assert.deepEqual(readReconciledItemTable(numberedGoods.replace("Total Qty\n3", "Total Qty 3").replace("Tea 2 40.00", "Tea 2\n40.00"))?.items,
  readReconciledItemTable(numberedGoods)?.items);
for (const invalid of [
  countedUnitPrices.replace("Qty\n3", "Qty\n2"),
  countedUnitPrices.replace("20.00 40.00", "30.00 40.00"),
  countedUnitPrices.replace("Cash 150.00", "Cash 160.00"),
]) {
  assert.equal(readReconciledItemTable(invalid), null);
  assert.equal(hasPrintedItemizedTotal(invalid, "100.00", true), false);
}

const weighedCount = countedUnitPrices.replace("2 Green Tea 42 20.00", "0.100 Green Tea 42 400.00")
  .replace("1 Rice Bowl 60.00", "0.200 Rice Bowl 300.00").replace("Total Qty\n3", "Total Qty 0.300");
assert.deepEqual(readReconciledItemTable(weighedCount)?.items.map(item => item.quantity), [0.1, 0.2]);
assert.equal(hasPrintedItemizedTotal(weighedCount, "100.00", true), true);
for (const quantity of ["0.299", "0.3001", "0", "1,300"]) {
  assert.equal(readReconciledItemTable(weighedCount.replace("Qty 0.300", "Qty " + quantity)), null);
}
assert.equal(hasPrintedItemizedTotal(weighedCount.replace("400.00", "399.00"), "100.00", true), false);

const weighedSubtotal = weighedCount.replace("Total Qty 0.300\nGross Amount 100.00", "Subtotal 100.00\nTotal Qty 0.300");
assert.equal(readReconciledItemTable(weighedSubtotal)?.total, "100.00");
for (const count of ["0.299", "0.301", "0.3001"]) {
  const conflicting = weighedSubtotal.replace("Qty 0.300", "Qty " + count);
  assert.equal(readReconciledItemTable(conflicting), null);
  assert.equal(hasPrintedItemizedTotal(conflicting, "100.00", true), false);
}

assert.equal(hasPrintedQuantityConflict("Total Qty 0.300", [{quantity: 0.4}, {}]), true);
assert.equal(hasPrintedQuantityConflict("Total Qty 0.300", [{quantity: 0.1}, {}]), false);

const wrongChange = weighedSubtotal.replace("Change 50.00", "Change 20.00");
assert.equal(readReconciledItemTable(wrongChange), null);
assert.equal(hasPrintedItemizedTotal(wrongChange, "100.00", true), false);

// Both clients can deliver a complete transcript even when one digit is wrong.
for (const source of ["apple_vision", "google_mlkit"]) {
  for (const mode of ["statement", "receipt"]) {
    const read = (text: string) => qualifyDeviceReceiptReading(normalizeDeviceTextEvidence({
      source, version: 1, complete: true, pagesRead: 1, totalPages: 1, durationMs: 1, text,
    }), mode, "PHP");
    const printed = countedUnitPrices.replace("Unit Price", "UnitPrice");
    assert.equal(read(printed)?.preview.items[0].unitPrice, "20.00");
    assert.equal(read(printed.replace("Qty\n3", "Qty\n4")), null);
    const damaged = printed.replace("20.00 40.00", "25.00 40.00");
    assert.equal(read(damaged), null);
    assert.equal(parseReceiptPhotoText(damaged).items[0].unitPrice, null);
    assert.equal(parseReceiptPhotoText(damaged).total, "100.00");
  }
}

// Mobile recognizers can emit each column separately. Row geometry and the
// three printed checks must agree before the server can reuse that evidence.
const countedColumns = [
  ["Garden Cafe", "Official Receipt", "2026-11-19", "Garden Tea 42", "Rice", "Total Qty", "Gross Amount", "Bill Amount"],
  ["", "", "", "2", "1", "3", "", ""],
  ["", "", "", "40.00", "60.00", "", "100.00", "100.00"],
];
const countedBlocks = countedColumns.flatMap((column, c) => column.flatMap((text, r) =>
  text ? [{ text, box: [c * .33, r * .1, c * .33 + .30, r * .1 + .04] as OpticalTextLine["box"] }] : []));
for (const source of ["apple_vision", "google_mlkit"]) {
  const device = normalizeDeviceTextEvidence({ version: 1, source, text: countedBlocks.map(b => b.text).join("\n"),
    opticalLines: countedBlocks, complete: true, pagesRead: 1, totalPages: 1, durationMs: 10 });
  for (const mode of ["receipt", "statement"]) {
    const accepted = qualifyDeviceReceiptReading(device, mode, "PHP");
    assert.ok(accepted);
    const parsed = parseReceiptPhotoText(accepted.source);
    assert.equal(parsed.receiptText, accepted.source);
    assert.deepEqual(parsed.items.map(i => [i.description, i.quantity]), [["Garden Tea 42", 2], ["Rice", 1]]);
    assert.equal(parsed.total, "100.00");
  }
}
const damagedNameFirst = parseReceiptPhotoText("Green Cafe\nOfficial Receipt\n" + nameFirst.replace("319.99", "310.00"));
assert.equal(damagedNameFirst.items[0].description, "Coffee Beans");
assert.equal(damagedNameFirst.items[0].unitPrice, null);
assert.equal(damagedNameFirst.items[0].amount, "120.00");
assert.ok(damagedNameFirst.requiresReview);
assert.equal(splitBillDraftFromReceiptPreview(parseReceiptPhotoText(nameFirst)).billDate, "");
assert.equal(splitBillDraftFromReceiptPreview(parseReceiptPhotoText("Green Cafe\nOfficial Receipt\n2026-11-19\n" + nameFirst)).billDate, "2026-11-19");

const register = "Coffee\n2 @ 4.00 8.00\nTea\n1 @ 3.00 3.00\nSub Total 11.00";
assert.deepEqual(readSubtotalItems(register)?.map(item => [item.description, item.quantity, item.amount]),
  [["Coffee", 2, "8.00"], ["Tea", 1, "3.00"]]);
assert.equal(readSubtotalItems(register.replace("2 @", "3 @")), null);
assert.equal(readSubtotalItems(register.replace("11.00", "12.00")), null);
const charged = "Coffee 8.00\nTea 3.00\nService Charge: 1.10\nAmo 12=10";
assert.equal(readChargedReceiptTable(charged)?.total, "12.10");
assert.equal(readChargedReceiptTable(charged.replace("12=10", "12=30")), null);
assert.equal(readChargedReceiptTable(charged + "\nGrand Total 15.00"), null);
const ambiguousDate = encodeLocalReceiptOcr({text: "Green Cafe\nOfficial Receipt\n03/04/2026\nTotal PHP 25.00"});
assert.equal(parseReceiptPhotoText(ambiguousDate).billDate, null);
assert.equal(parseReceiptPhotoText(ambiguousDate.replace("03/04", "03/24")).billDate?.slice(0,10), "2026-03-24");
console.log("PASS paired item prices, reconciled charges, conflicting subtotals and ambiguous dates");

const counted = "Cold Brew 2 12.00\nTea 1 5.00\nTotal Qty 3\nGross Amount 17.00\nService Charge 1.70\nBill Amount 18.70";
assert.deepEqual(readChargedReceiptTable(counted)?.items[0], { description: "Cold Brew", quantity: 2, amount: "12.00" });
assert.equal(readChargedReceiptTable(counted.replace("Total Qty 3", "Total Qty 4"))?.items[0].description, "Cold Brew 2");
assert.equal(readChargedReceiptTable(counted.replace("Gross Amount 17.00", "Gross Amount 16.00")), null);
const foreign = encodeLocalReceiptOcr({text: "GREEN CAFE\n2026-11-19\nCoffee 10.00\nService Charge 1.00\nTotal USD 11.00"});
assert.equal(parseReceiptPhotoText(foreign).currency, "USD");
assert.equal(parseReceiptPhotoText(foreign.replace("USD ", "")).currency, "MIXED");
assert.equal(parseReceiptPhotoText(foreign.replace("USD ", "")).total, "11.00");

const unpriced = encodeLocalReceiptOcr({text: "CAFE GREEN\n#401\nOfficial Receipt\nRef: 188270\nMango Juice\nCarrot Juice\nLemon Tea\nSubtotal\nAmount Due PHP 180.00"});
assert.equal(parseReceiptPhotoText(unpriced).total, "180.00");
assert.deepEqual(parseReceiptPhotoText(unpriced).items, []);
const opticalBlocks: OpticalTextLine[] = [];
for (const [i, name, qty, price] of [[0,"Cocoa","1","10.00"],[1,"Tea","2","12.00"]] as const) {
  const top = 0.1 + i * 0.1;
  opticalBlocks.push({text:name, box:[0.1,top,0.3,top+0.04]}, {text:qty,box:[0.5,top,0.52,top+0.04]},
    {text:price,box:[0.7,top,0.8,top+0.04]});
}
const quantityRows = [{description:"Cocoa 1",amount:"10.00"}, {description:"Tea 2",amount:"12.00"}];
assert.deepEqual(readOpticalItemQuantities(quantityRows, "Total Qty 3", opticalBlocks).map(item => item.description), ["Cocoa","Tea"]);
assert.deepEqual(readOpticalItemQuantities(quantityRows, "Total Qty 2", opticalBlocks), quantityRows);
assert.deepEqual(readOpticalItemQuantities(quantityRows, "Total Qty 3", opticalBlocks.slice(1)), quantityRows);
const disputedQty = opticalBlocks.map(block => block.text === "2"
  ? { ...block, alternatives:[{text:"7",confidence:0.96}] } : block);
assert.deepEqual(readOpticalItemQuantities(quantityRows, "Total Qty 3", disputedQty), quantityRows);
const damagedColumn = "Orange Juice 25.00\nTea\nBeer\nSpring Roll 30.00\nNoodles 8.8\nSubtotal 120.00";
assert.deepEqual(readPartialPriceColumn(damagedColumn), [
  { description: "Orange Juice", amount: "25.00" }, { description: "Spring Roll", amount: "30.00" },
]);
assert.equal(readPartialPriceColumn(damagedColumn.replace("8.8", "8.80")), null);
assert.deepEqual(parseReceiptPhotoText(readLocalReceiptOcrText(unpriced)!).items, []);
assert.deepEqual(parseReceiptPhotoText(register + "\nTotal PHP 11.00").items.map(item => item.description), ["Coffee","Tea"]);

const columns = [
  ["Test Cafe", "Official Receipt", "2026-11-19", "1 Black Tea", "2 Coffee", "Sub-total", "Service Charge", "Amount Due"],
  ["", "", "", "125.00", "250.00", "375.00", "37.50", "412.50"],
];
const blocks = columns.flatMap((column, col) => column.flatMap((text,i) => text ? [{
  text, box:[col * .65, i * .1, col * .65 + .34, i * .1 + .04],
}] : []));
for (const source of ["apple_vision", "google_mlkit"]) {
  const evidence = normalizeDeviceTextEvidence({
    version: 1, source, text: blocks.map(block => block.text).join("\n"), opticalLines: blocks,
    complete: true, pagesRead: 1, totalPages: 1, durationMs: 100,
  });
  assert(evidence);
  const columnSource = encodeLocalReceiptOcr(evidence);
  const columnReceipt = parseReceiptPhotoText(columnSource);
  assert.equal(columnReceipt.total, "412.50");
  assert.deepEqual(columnReceipt.items.map(item => item.amount), ["125.00", "250.00"]);
  assert.equal(columnReceipt.receiptText, columnSource);
}
const feeReceipt = "Qty Item Amount\n1 Tea\n125.00\n2 Coffee 250.00\n10%ServiceChrge: 37.50\nAmo 412.50";
assert.equal(readChargedReceiptTable(feeReceipt)?.items[1].quantity, 2);
assert.equal(readChargedReceiptTable(feeReceipt.replace("412.50", "422.50")), null);
assert.equal(readChargedReceiptTable(feeReceipt.replace("Qty Item Amount\n1 Tea", "7 Up"))?.items[0].description, "7 Up");

const marginTable = "1 Tea 100.00\nLime Juice 200.00\nBlack Coffee 300.00\nService Charge: 60.00\nAmo 660.00";
const marginBlocks: OpticalTextLine[] = [{ text: "1", box: [.05, .1, .07, .14] }];
for (const [index, [text, price]] of [["Tea", "100.00"], ["Lime Juice", "200.00"], ["Black Coffee", "300.00"]].entries()) {
  const y = .1 + index * .1;
  marginBlocks.push({ text, box: [.15, y, .45, y + .04] }, { text: price, box: [.75, y, .9, y + .04] });
}
assert.deepEqual(readChargedReceiptTable(marginTable, marginBlocks)?.items[0], { description: "Tea", amount: "100.00", quantity: 1 });
assert.equal(readChargedReceiptTable(marginTable, marginBlocks.slice(1))?.items[0].description, "1 Tea");

const countedGap = "Tea 2 12.00\nCoffee 1 5.00\nCake 9.00\nTotal Qty 4\nGross Amount 26.00\nService Charge 2.60\nBill Amount 28.60";
assert.equal(readChargedReceiptTable(countedGap)?.items[2].quantity, 1);
for (const uncertain of [
  countedGap.replace("Qty 4", "Qty 5"), countedGap.replace("Coffee 1", "Coffee"),
  countedGap + "\nTotal Qty 3", countedGap.replace("Cake 9.00", "Cake 0.5 9.00"),
]) assert.equal(readChargedReceiptTable(uncertain)?.items[2].quantity, undefined);

const croppedIdentity = { merchantName: null, billDate: "2026-11-19", total: "123.20" };
const taxedService = "Tea 45.00\nCake 67.00\n10%ServiceChrge: 11.20\nAmo 123=20\nVAT Sales 100.00\nVAT Exempt Sales 0.00\n12% VAT 12.00";
assert.ok(canPreviewLocalReceiptItems(taxedService, croppedIdentity));
for (const conflicting of [
  taxedService.replace("67.00", "66.00"), taxedService.replace("10%", "11%"), taxedService.replace("12%", "13%"),
  taxedService.replace("VAT Sales 100.00", "VAT Sales 90.00"), taxedService.replace("Sales 0.00", "Sales 10.00"),
  taxedService + "\nDiscount 10.00", taxedService + "\nTotal 130.00", taxedService + "\nVAT Sales 100.00",
]) assert.equal(canPreviewLocalReceiptItems(conflicting, croppedIdentity), false);

const grossBill = "Tea 10.00\nCoffee 20.00\nGross Amount 30.00\nBill Amount 30.00";
assert.ok(hasPrintedItemizedTotal(grossBill, "30.00"));
assert.ok(!hasPrintedItemizedTotal(grossBill.replace("Bill Amount 30", "Bill Amount 45"), "45.00"));
assert.ok(!hasPrintedItemizedTotal(grossBill + "\nAmount Due 29.00", "30.00"));

const fullyPaid = "Tea 10.00\nCoffee 20.00\nTotal Amount 30.00\nTotal Paid 30.00";
assert.ok(hasPrintedItemizedTotal(fullyPaid, "30.00", true));
for (const ambiguous of [fullyPaid.replace("10.00", "11.00"), fullyPaid.replace("Paid 30", "Paid 25"),
  "Tax 10.00\n" + fullyPaid, fullyPaid + "\nAmount Due 9.00"]) {
  assert.equal(hasPrintedItemizedTotal(ambiguous, "30.00", true), false);
}

const tightMargin = [{ text: "2", box: [.056, .2, .115, .24] as OpticalTextLine["box"] },
  { text: "1", box: [.075, .1, .10, .14] as OpticalTextLine["box"] }, ...marginBlocks.slice(1)];
const twoMarginRows = marginTable.replace("Lime Juice", "2 Lime Juice");
assert.equal(readChargedReceiptTable(twoMarginRows, tightMargin)?.items[1].quantity, 2);
assert.equal(readChargedReceiptTable(twoMarginRows, tightMargin.filter(block => block.text !== "1"))?.items[1].quantity, undefined);

const mergedNameTable = twoMarginRows.replace("Black Coffee", "1 Black Coffee");
const mergedNameBlocks: OpticalTextLine[] = [
  ...marginBlocks.filter(block => block.text !== "Black Coffee"),
  { text: "2", box: [.052,.2,.072,.24] }, { text: "1 Black Coffee", box: [.05,.3,.45,.34] },
];
assert.deepEqual(readChargedReceiptTable(mergedNameTable, mergedNameBlocks)?.items[2],
  { description: "Black Coffee", amount: "300.00", quantity: 1 });
const numberedProduct = mergedNameBlocks.map(block => block.text === "1 Black Coffee"
  ? { ...block, box: [.15,.3,.45,.34] as OpticalTextLine["box"] } : block);
assert.equal(readChargedReceiptTable(mergedNameTable, numberedProduct)?.items[2].description, "1 Black Coffee");
assert.equal(readChargedReceiptTable(mergedNameTable, mergedNameBlocks.slice(1))?.items[2].quantity, undefined);

const originalMargin = encodeLocalReceiptOcr({ text: marginTable, opticalLines: marginBlocks });
const recoveredMargin = recordReceiptQuantityCrop(originalMargin, new Map([
  ["Lime Juice 200.00", { text: "2", box: [.052,.2,.072,.24] }],
]), [.02,.05,.11,.4]);
assert.equal(readLocalReceiptOcrText(originalMargin), marginTable);
assert.equal(readLocalReceiptOcrText(recoveredMargin), twoMarginRows);
assert.equal(readChargedReceiptTable(twoMarginRows, readReceiptOpticalEvidence(recoveredMargin))?.items[1].quantity, 2);
assert.ok(recoveredMargin.includes(JSON.stringify(marginTable)), "Keep original row text with the crop evidence");

const weakDate = (other: string) => encodeLocalReceiptOcr({
  text: "Example Cafe\nOfficial Receipt\n6/30/2023\nTea 50.00\n" + other + "\nTotal PHP 50.00",
  opticalLines: [{text:"6/30/2023",box:[0.2,0.1,0.4,0.2],minimumCharacterConfidence:0.42}],
});
assert.equal(parseReceiptPhotoText(weakDate("JANON IBERICO")).billDate, null);
assert.equal(parseReceiptPhotoText(weakDate("June 30, 2023")).billDate?.slice(0,10), "2023-06-30");

const trailingMoney: OpticalTextLine = {text:"120.00 USD", box:[.5,.1,.8,.15], alternatives:[{text:"720.00 USD",confidence:.90}],confidence:.96};
const totalLabel: OpticalTextLine = {text:"Bill Total",box:[.1,.1,.35,.15]};
for (const [text, conflict] of [["120. 00 USD", false], ["121. 00 USD", true]] as const) {
  assert.equal(hasConflictingReceiptTotalReading([totalLabel, {
    ...trailingMoney, alternatives: [{text, confidence: .90}],
  }]), conflict);
}
assert.ok(hasConflictingReceiptTotalReading([totalLabel, trailingMoney]));
assert.ok(hasConflictingReceiptTotalReading([totalLabel, {...trailingMoney,text:"120.00"}, {text:"USD",box:[.85,.1,.95,.15]}]));
assert.ok(!hasConflictingReceiptTotalReading([{...totalLabel,text:"Coffee"}, trailingMoney]));
assert.ok(!hasConflictingReceiptTotalReading([totalLabel, {...trailingMoney, alternatives:[],characterAlternatives:[{index:8,text:"5",confidence:.4}]}]));

// A queued import and a direct photo preview can consume the same optical source.
for (const source of [weakDate("JANON IBERICO"), ambiguousDate, unpriced, foreign]) {
  assert.deepEqual(parseReceiptText(source), parseReceiptPhotoText(source));
}

for (const [primary, alternative, conflict] of [
  ["합계 ₩12,000", "합계 ₩17,000", true],
  ["Jumlah bayar 50.000 IDR", "Jumlah bayar 80.000 IDR", true],
  ["Total 1 234,50 EUR", "Total 1 734,50 EUR", true],
  ["Total 50.00 USD", "Total 50 USD", false],
  ["Total 50.00 USD", "Total 5000 USD", true],
  ["Total items 12", "Total items 17", false],
] as const) {
  assert.equal(hasConflictingReceiptTotalReading([{ ...trailingMoney, text: primary,
    alternatives: [{text: alternative, confidence: .9}] }]), conflict, primary);
}

const itemCountReceipt = "Qty Item Amount\n2 Tea 40.00\n1 Coffee 30.00\nSubtotal 70.00\n3 Item(s) Total Amount 70.00\nTotal Amount 70.00";
assert.ok(readReconciledItemTable(itemCountReceipt));
assert.ok(readReconciledItemTable(itemCountReceipt.replace("3 Item(s)", "2 Item(s)")));
assert.equal(readReconciledItemTable(itemCountReceipt.replace("3 Item(s)", "5 Item(s)")), null);
assert.ok(hasPrintedItemizedTotal(grossBill.replace("Bill Amount 30.00", "Amount to pay 30.00 EUR"), "30.00"));
assert.ok(!hasPrintedItemizedTotal(grossBill + "\nBill Total 35.00 EUR", "30.00"));
assert.ok(!hasPrintedItemizedTotal(itemCountReceipt + "\nBill Total 75.00 PHP", "70.00"));

const registerFee = [
  "BILL SLIP", "Lime tea", "2 @ 50.00 100.00", "Cake", "1 @ 80.00 80.00",
  "Total Amount 180.00", "Service Charge (10%) 18.00", "Total Due 198.00", "TOTAL No. of ITEMS : 3",
].join("\n");
assert.equal(readReconciledItemTable(registerFee)?.serviceCharge, "18.00");
assert.ok(hasPrintedItemizedTotal(registerFee, "198.00"));
assert.equal(parseReceiptPhotoText(encodeLocalReceiptOcr({text: registerFee})).total, "198.00");
for (const bad of [registerFee.replace("ITEMS : 3", "ITEMS : 5"), registerFee + "\nBill Amount 200.00",
  registerFee + "\nTotal PHP 180.00", registerFee + "\nTotal Qty 5", registerFee + "\nTip 5.00", registerFee.replace("18.00\nTotal Due", "10.00\nTotal Due"),
  registerFee.replace("2 @ 50.00", "3 @ 50.00")]) {
  assert.equal(readReconciledItemTable(bad), null);
  assert.ok(!hasPrintedItemizedTotal(bad, "198.00"));
}

const smudgedQuantity = registerFee.replace("1 @ 80.00", "(0) 80.00");
assert.equal(readReconciledItemTable(smudgedQuantity)?.items[1].quantity, 1);
assert.equal(readReconciledItemTable(smudgedQuantity.replace("ITEMS : 3", "ITEMS : 4")), null);

const discountedVat = [
  "Cafe Tea 65.00", "Rye Toast 47.00", "Sub-total: 112.00", "Price Net of VAT: 100.00",
  "10% Member: -10.00", "VAT: 10.80", "Total: PHP100.80", "Total Paid: PHP100.80",
].join("\n");
assert.ok(hasPrintedItemizedTotal(discountedVat, "100.80", true));
for (const conflicting of [
  discountedVat.replace("65.00", "66.00"), discountedVat.replace("10% Member", "20% Member"),
  discountedVat.replace("VAT: 10.80", "VAT: 11.80"), discountedVat.replace("Paid: PHP", "Paid: EUR"),
  discountedVat.replace("Paid: PHP100.80", "Paid: PHP99.80"), discountedVat + "\nAmount Due 108.00",
  discountedVat + "\nVATable Sales: 102.00",
]) assert.equal(hasPrintedItemizedTotal(conflicting, "100.80", true), false);

const plainPhoto = "CAFE GREEN\nOfficial Receipt\n04/05/2026\nTea 20.00\nTotal EUR 20.00";
const plain = parseReceiptPhotoText(plainPhoto);
const enveloped = parseReceiptPhotoText(encodeLocalReceiptOcr({ text: plainPhoto }));
assert.equal(plain.currency, "EUR");
assert.equal(plain.billDate, null);
assert.equal(plain.billDate, enveloped.billDate);
assert.equal(parseReceiptPhotoText(plainPhoto.replace("EUR ", "")).currency, "MIXED");
const mixed = parseReceiptPhotoText(plainPhoto + "\nCurrency: USD");
assert.equal(mixed.currency, "MIXED");

const local = { ...plain, items: [], subtotal: "20.00" };
const model = { currency: "EUR", confidence_score: 90, total: "20.00", subtotal: "20.00",
  line_items: [{ description: "Tea", amount: "20.00" }] };
const merged = (changes: Record<string, unknown> = {}, valid = true) =>
  mergeReceiptBackup(local, { ...model, ...changes }, null, { schemaValidated: valid });
assert.equal(merged().items[0]?.description, "Tea");
// A real photo response used 0.99 for the document and 0.98 per line.
assert.equal(merged({confidence_score: 0.99}).items.length, 1);
assert.equal(merged({confidence_score: 0.99}).backupParser?.confidence, 99);
for (const score of [0.74, 1, -2, 101, NaN]) assert.deepEqual(merged({confidence_score: score}).items, []);
const feeOnly = mergeReceiptBackup({...local, subtotal:null, serviceCharge:null}, {
  ...model, subtotal:null, service_charge:2, line_items:[{description:"Soup",amount:18}],
}, null, {schemaValidated:true});
assert.equal(feeOnly.items[0]?.description, "Soup");
assert.deepEqual(merged({line_items:[{description:"GCASH_HT",amount:20}]}).items, []);
assert.equal(merged({line_items:[{description:"Tea",amount:10},{description:"Tea",amount:10}]}).items.length,2);
assert.deepEqual(merged({total: "80.00", tip: "60.00"}).items, []);
assert.equal(merged({total: "80.00", tip: "60.00"}).tip, local.tip);
assert.equal(merged({currency: "USD"}).currency, "EUR");
assert.deepEqual(merged({currency: "USD"}).items, []);
assert.deepEqual(merged({line_items: [{ description: "VAT", amount: "1.00" }]}).items, []);
assert.deepEqual(merged({}, false).items, []);
assert.equal(mergeReceiptBackup(mixed, model, null, {schemaValidated: true}).currency, "MIXED");

assert.deepEqual(merged({line_items: [{ description: "Tea", quantity: 3, unit_price: 10, amount: "20.00" }]}).items, []);
const brokenItems = { ...local, items: [{description: "Audit check", amount: "803.26"}] };
assert.equal(mergeReceiptBackup(brokenItems, model, null, {schemaValidated: true}).items[0].description, "Tea");
const badSummary = { ...model, subtotal: "10.00", line_items: [{description: "Tea", amount: "10.00"}] };
assert.deepEqual(mergeReceiptBackup({ ...local, subtotal: null }, badSummary, null, {schemaValidated: true}).items, []);

const incompleteIdentity = { merchantName: null, billDate: null, total: "198.00" };
assert.ok(canPreviewLocalReceiptItems(registerFee, incompleteIdentity));
assert.equal(canPreviewLocalReceiptItems(registerFee + "\nTotal Due 199.00", incompleteIdentity), false);
assert.equal(canPreviewLocalReceiptItems(registerFee.replace("ITEMS : 3", "ITEMS : 6"), incompleteIdentity), false);
assert.equal(canPreviewLocalReceiptItems(registerFee, { ...incompleteIdentity, total: null }), false);

const unknownCurrency = { ...local, currency: "MIXED", currencyMentions: [], currencyWarning: "Confirm the currency." };
assert.equal(mergeReceiptBackup(unknownCurrency, model, null, {schemaValidated: true}).currency, "MIXED");
const printedCurrency = mergeReceiptBackup(unknownCurrency, { ...model, currency_source_text: "Total EUR 20.00" }, null, {schemaValidated: true});
assert.equal(printedCurrency.currency, "EUR");
assert.equal(printedCurrency.currencyWarning, null);
const numbered = { ...unknownCurrency, currency: "USD", currencyWarning: null, receiptText: "Table #321\nLunch 20.00\nTotal 20.00" };
assert.equal(mergeReceiptBackup(numbered, { ...model, currency: "GBP", currency_source_text: "£321" }, null, {schemaValidated:true}).currency, "USD");
assert.equal(mergeReceiptBackup(numbered, { ...model, currency: "GBP", currency_source_text: "Total £20.00" }, null, {schemaValidated:true}).currency, "GBP");

const partialBill = parseReceiptPhotoText("GREEN CAFE\nOfficial Receipt\n2026-11-19\nTea 20.00\nTotal No of Items: 4\nGrand Total EUR 60.00");
const partialDraft = splitBillDraftFromReceiptPreview(partialBill);
assert.equal(partialDraft.total, "60.00");
assert.equal(partialDraft.subtotal, "");
assert.equal(partialDraft.items.some(item => item.description === "Tea"), false);
assert.equal(splitBillDraftFromReceiptPreview({ ...partialBill, total: "35.00" }).total, "");

const pricedTable = [
  "Fictional Café", "Qty Item Description Unit Price Amount",
  "2 Jasmine Tea 25.50 51.00", "1 Cake 30.00 30.00", "Subtotal 81.00", "Total Amount 81.00",
].join("\n");
const pricedRows = parseReceiptPhotoText(pricedTable).items;
assert.deepEqual(pricedRows.map(({ description, quantity, unitPrice, amount }) => [description, quantity, unitPrice, amount]), [
  ["Jasmine Tea", 2, "25.50", "51.00"], ["Cake", 1, "30.00", "30.00"],
]);
assert.equal(readReconciledItemTable(pricedTable.replace("25.50", "26.50")), null);

for (const date of ["04/05/2026", "04-05-2026", "04.05.2026"]) {
  const ambiguous = parseReceiptPhotoText(plainPhoto.replace("04/05/2026", date));
  assert.equal(ambiguous.billDate, null);
  assert.equal(mergeReceiptBackup(ambiguous, { ...model, transaction_date: "2026-04-05" }, null, { schemaValidated: true }).billDate, null);
}
assert.equal(parseReceiptPhotoText(plainPhoto.replace("04/05/2026", "2026-04-05")).billDate?.slice(0, 10), "2026-04-05");

for (const header of ["Date: 11/12/2026", "Date: 2026-11-15", "19.11.2026", "Ref: 12345"]) {
  const text = ["CLOVER CAFE", "Official Receipt", header, "Latte PHP 125.00",
    "Date Cake 45.00", "Reference Book 80.00", "Total PHP 250.00", "Cash 300.00", "Change 50.00"].join("\n");
  for (const source of [text, encodeLocalReceiptOcr({ text })]) {
    const preview = parseReceiptPhotoText(source);
    assert.deepEqual(preview.items.map(item => [item.description, item.amount]), [
      ["Latte", "125.00"], ["Date Cake", "45.00"], ["Reference Book", "80.00"],
    ], header);
    assert.equal(preview.total, "250.00");
    assert.equal(preview.subtotal, "250.00");
  }
}

for (const name of ["Café", "Éclair", "紅茶", "抹茶ラテ", "Orderly Tea", "Vitamin B 12"]) {
  const text = ["GREEN CAFE", "Official Receipt", "Date: 2026-11-15", "Order: 901",
    name + " PHP 125.00", "Total PHP 125.00"].join("\n");
  for (const input of [text, encodeLocalReceiptOcr({ text })]) {
    const preview = parseReceiptPhotoText(input);
    assert.deepEqual(preview.items.map(item => [item.description, item.amount]), [[name, "125.00"]]);
    assert.equal(preview.subtotal, "125.00");
  }
}

const priceAmountHeader = "Shop\nOfficial Receipt\nQty Item Price Amount\n2 Tea 10.00 20.00\n1 Coffee 12 15.00 15.00\nSubtotal 35.00\nTOTAL DUE 35.00";
const pricedItems = readReconciledItemTable(priceAmountHeader)?.items;
assert.deepEqual(pricedItems, [
  { description: "Tea", quantity: 2, unitPrice: "10.00", amount: "20.00" },
  { description: "Coffee 12", quantity: 1, unitPrice: "15.00", amount: "15.00" },
]);
for (const source of [priceAmountHeader, encodeLocalReceiptOcr({ text: priceAmountHeader })]) {
  assert.equal(resolvePositiveImportDocumentRoute(source)?.mode, "receipt");
  assert.deepEqual(parseReceiptPhotoText(source).items, pricedItems);
}
assert.equal(readReconciledItemTable(priceAmountHeader.replace("10.00 20.00", "11.00 20.00")), null);
assert.equal(readReconciledItemTable(priceAmountHeader + "\nBill Amount 36.00"), null);
assert.equal(readReconciledItemTable(priceAmountHeader + "\n3 Item(s) Total Amount 35.00\n8 Item(s) Total Amount 35.00"), null);

const missingIdentity = { merchantName: null, billDate: null, total: "30.00" };
assert.equal(canPreviewLocalReceiptItems(grossBill, missingIdentity), true);
for (const disputed of [grossBill.replace("Tea 10.00", "Tea 9.00"), grossBill.replace("Gross Amount 30", "Gross Amount 31"),
  grossBill + "\nGrand Total 35.00", grossBill + "\nGrand Total 3?.00", grossBill + "\nTotal Qty 40", grossBill.replace("Bill Amount", "Discount 5.00\nBill Amount")]) {
  assert.equal(canPreviewLocalReceiptItems(disputed, missingIdentity), false);
}

const brokenPrice = plainPhoto + "\n@ 490.00 4.90.00";
for (const input of [brokenPrice, encodeLocalReceiptOcr({ text: brokenPrice })]) {
  const result = parseReceiptPhotoText(input);
  assert.equal(result.billDate, null);
  assert.equal(mergeReceiptBackup(result, { ...model, transaction_date: "2026-04-05" }, null, { schemaValidated: true }).billDate, null);
}

for (const marker of ["₱", "PHP ", "EUR ", "£", "USD "]) {
  const marked = priceAmountHeader.replace(/\d+\.\d{2}/g, price => marker + price);
  assert.deepEqual(readReconciledItemTable(marked)?.items, pricedItems);
  for (const input of [marked, encodeLocalReceiptOcr({ text: marked })]) {
    assert.deepEqual(parseReceiptPhotoText(input).items, pricedItems);
  }
  assert.equal(readReconciledItemTable(marked + "\nTotal EUR 39.00"), null);
}
assert.equal(readReconciledItemTable(priceAmountHeader.replace("10.00 20.00", "EUR 10.00 ₱20.00")), null);

const disputedUnit = priceAmountHeader.replace("10.00 20.00", "15.00 20.00");
for (const input of [disputedUnit, encodeLocalReceiptOcr({ text: disputedUnit })]) {
  const preview = parseReceiptPhotoText(input);
  assert.equal(preview.total, "35.00");
  const tea = preview.items.find(item => item.description === "Tea");
  assert.equal(tea?.amount, "20.00");
  assert.equal(tea.unitPrice, null);
  assert.equal(preview.requiresReview, true);
}
assert.equal(readReconciledItemTable(priceAmountHeader.replace("10.00 20.00", "EUR 10.00 EUR 20.00").replace("TOTAL DUE 35.00", "TOTAL INR 35.00")), null);

for (const currency of [" EUR", "PHP", " ₱", " INR"]) {
  const marked = priceAmountHeader.replace(/\d+\.\d{2}/g, value => value + currency);
  const rows = readReconciledItemTable(marked);
  assert.deepEqual(rows?.items, pricedItems);
  for (const input of [marked, encodeLocalReceiptOcr({ text: marked })]) {
    assert.deepEqual(parseReceiptPhotoText(input).items, pricedItems);
    assert.equal(parseReceiptPhotoText(input).total, "35.00");
  }
}
assert.equal(readReconciledItemTable(priceAmountHeader.replace("10.00 20.00", "10.00 USD 20.00 EUR")), null);

const decimalComma = ["Fictional Shop", "Qty Item Unit Price Amount", "2,00 Tea 1.025,50 EUR 2.051,00 EUR",
  "1 Cake 30,00 EUR 30,00 EUR", "Subtotal 2.081,00 EUR", "Total Due 2.081,00 EUR"].join("\n");
for (const input of [decimalComma, encodeLocalReceiptOcr({ text: decimalComma })]) {
  const preview = parseReceiptPhotoText(input);
  assert.equal(preview.total, "2081.00");
  assert.equal(preview.items[0]?.description, "Tea");
  assert.equal(preview.items[0]?.unitPrice, "1025.50");
  assert.equal(preview.items[0]?.amount, "2051.00");
}
assert.equal(readReconciledItemTable(decimalComma.replace("1.025,50", "1.02,50")), null);

function checkDamagedPriceColumn() {
  const names = ["Green Tea", "Rye Bread", "Apple Tart", "Black Coffee", "Lemon Cake", "Orange Tea"];
  const expected = ["10.00", "20.00", "30.00", "40.00", "50.00", "60.00"];
  const lines = [names[0] + " 10.00", names[1], names[2] + " 3.0", names[3] + " 40.00", names[4], names[5]];
  const source = ["2026-11-19", ...lines, "Subtotal 210.00", "Total PHP 210.00"].join("\n");
  const blocks: OpticalTextLine[] = names.map((text,i) => ({text, box:[.1, .2+i*.05, .45, .23+i*.05]}));
  for (const i of [0,3]) blocks.push({text:expected[i],box:[.7,.2+i*.05,.83,.23+i*.05]});
  const plan = locateDamagedReceiptPrices(source, blocks);
  assert.ok(plan);
  const priced = names.map((name,i) => name + " " + expected[i]).join("\n");
  assert.equal(recoverReceiptPrices(plan, [priced]), priced);
  assert.equal(recoverReceiptPrices(plan, [priced.replace("20.00",""), priced.replace("50.00","")]), priced);
  for (const other of [priced.replace("20.00","80.00"), priced.replace("Rye Bread","A date"), priced.replace("40.00","12.00"),
    priced.replace("10.00","40.00").replace("Black Coffee 40.00","Black Coffee 10.00"), priced.replace("Apple Tart 30.00\n",""),
    priced.replace("Rye Bread", "Extra Tea 13.00\nRye Bread")]) {
    assert.equal(recoverReceiptPrices(plan, [other]), null);
  }
  assert.equal(recoverReceiptPrices(plan, [priced, priced.replace("20.00","30.00")]), null);
  assert.equal(locateDamagedReceiptPrices(source, [...blocks,blocks[0]]), null);
  const raw = encodeLocalReceiptOcr({text:source, opticalLines:blocks});
  const repaired = recordReceiptTableCrop(raw, plan.original, priced, plan.bounds, [priced]);
  assert.deepEqual(readReceiptOpticalEvidence(repaired), readReceiptOpticalEvidence(raw));
  assert.equal(readLocalReceiptOcrText(repaired), source.replace(plan.original, priced));
}
checkDamagedPriceColumn();

const marginSource = encodeLocalReceiptOcr({ engine: "ppocr-v5-local", text: "Milk 10.00" });
const marginItem = { description: "Milk", amount: "10.00" };
const withMargin = recordVerifiedMarginReadings(marginSource, [{ ...marginItem,
  digit: { text: "2", box: [0.1, 0.2, 0.12, 0.23], minimumCharacterConfidence: 0.99 },
}], [0.08, 0.18, 0.15, 0.4]);
assert.equal(readLocalReceiptOcrText(withMargin), "Milk 10.00");
assert.deepEqual(applyVerifiedMarginReadings(withMargin, [marginItem]), [{ ...marginItem, quantity: 2 }]);
for (const ambiguous of [[marginItem, marginItem], [{ ...marginItem, amount: "20.00" }], [{ ...marginItem, quantity: 3 }]]) {
  assert.deepEqual(applyVerifiedMarginReadings(withMargin, ambiguous), ambiguous);
}

const twoPurchasesAndFee = `QA Cafe
2026-11-19
Description Amount
Coffee 75.00
Toast 125.00
Subtotal: 200.00
Service Charge: 20.00
Total Amount: 220.00`;
const chargedTable = readChargedReceiptTable(twoPurchasesAndFee);
assert.deepEqual(chargedTable?.items.map(row => [row.description,row.amount]), [["Coffee","75.00"],["Toast","125.00"]]);
assert.equal(chargedTable?.serviceCharge,"20.00");
assert.equal(readChargedReceiptTable(twoPurchasesAndFee.replace("220.00","221.00")),null);

const threeLinePreview = parseReceiptPhotoText(twoPurchasesAndFee,"PHP");
assert(completeChargedReceipt(threeLinePreview));
assert.deepEqual(editableReceiptItems(threeLinePreview).map(row=>row.description),["Coffee","Toast","Service Charge"]);
assert(!completeChargedReceipt({...threeLinePreview,items:[{description:"Total",amount:"220.00"}]}));

const nettRows = "Tax Invoice\nItem Qty Total\nSR I00100000015- Vegetable\nRM1.03 4 RM4.12\nSR 100100000056-Fried Noodle\nRM1.88 RM1.88\nTotal Amount: RM6.00\nGST @0%: RM0.00\nNett Total: RM6.00\nPayment Mode Amount\nCASH RM6.00\nChange RM0.00\nGST Summary Amount(RM) Tax(RM)";
assert.deepEqual(readRinggitNettTable(nettRows)?.items, [
  {description:"Vegetable", quantity:4, unitPrice:"1.03", amount:"4.12"},
  {description:"Fried Noodle", quantity:null, unitPrice:"1.88", amount:"1.88"},
]);
for (const damaged of [nettRows.replace("4 RM4.12","3 RM4.12"), nettRows.replace("CASH RM6.00","CASH RM5.00"), nettRows + "\nOutstanding RM2.00", nettRows.replace("RM1.88 RM1.88","Unreadable")]) {
  assert.equal(readRinggitNettTable(damaged), null);
}

const ambiguousPhoto = singleReadReceiptPreview(twoPurchasesAndFee + "\nTotal Amount: 999.00", "PHP");
assert.equal(ambiguousPhoto.total, null);
assert.equal(ambiguousPhoto.requiresReview, true);
assert(ambiguousPhoto.confidence <= 45);

const serviceRecap = [
  "Test Bistro", "11/19/26", "Oty It: Amot", "Lemon Drink 35.00", "REFRESHING",
  "1 Garden Fizz 48.00", "1 Berry Punch 52.00", "itütal: 135.00", "Service 12.05",
  "SUMMAR", "Vatable Sales", "Zero Rated sales", "Total Amount 147.05",
].join("\n");
const recapPreview = singleReadReceiptPreview(encodeLocalReceiptOcr({text:serviceRecap, opticalLines:[]}), "PHP");
assert.equal(recapPreview.total, "147.05");
assert.deepEqual(recapPreview.items.map(item => item.description), ["Lemon Drink REFRESHING","Garden Fizz","Berry Punch"]);
assert.equal(recapPreview.serviceCharge, "12.05");
assert.equal(readChargedReceiptTable(serviceRecap.replace("135.00", "134.00")), null);
assert.equal(readChargedReceiptTable(serviceRecap.replace("147.05", "147.50")), null);

const lunch = "CLOVER QA CAFE\nManila, Philippines\n2026-11-19\n1 Sandwich PHP 125.00\n1 Tea PHP 45.00\nTOTAL AMOUNT PHP 170.00\nPaid in cash";
const lunchPreview = singleReadReceiptPreview(encodeLocalReceiptOcr({text:lunch, opticalLines:[]}), "PHP");
assert.equal(lunchPreview.total, "170.00");
assert.deepEqual(lunchPreview.items.map(item => [item.description, item.amount]), [["Sandwich", "125.00"], ["Tea", "45.00"]]);
assert.equal(readSubtotalItems(lunch.replace("Tea PHP", "Tea USD")), null);
assert.equal(hasPrintedItemizedTotal(lunch.replace("170.00", "180.00"), "180.00"), false);

const singlePesoPurchase = "CLOVER QA CAFE\nManila, Philippines\n2026-11-19\n1 Coffee PHP 80.00\nTOTAL AMOUNT PHP 80.00\nPaid in cash";
assert.deepEqual(readSubtotalItems(singlePesoPurchase)?.map(({description,amount})=>[description,amount]), [["Coffee","80.00"]]);
for (const ambiguous of [
  singlePesoPurchase.replace("Coffee PHP","Coffee USD"),
  singlePesoPurchase.replace("1 Coffee","2 Coffee"),
  singlePesoPurchase.replace("1 Coffee","1 Tea PHP 10.00\n1 Coffee"),
  singlePesoPurchase.replace("TOTAL AMOUNT PHP 80","TOTAL AMOUNT PHP 90"),
  singlePesoPurchase.replace("Paid in cash",""),
]) assert.equal(readSubtotalItems(ambiguous),null);

const preTaxPhoto = ["PINE GARDEN", "SALES RECEIPT", "Transaction Date: 05.05.2023 20:16",
  "Tea 112.00", "SubTotal 112.00", "(Subtotal/Pre-Tax)", "Serv Charge(10%)",
  "12% VAT 12.00", "Amount Due P122.00"].join("\n");
const timestampBox: OpticalTextLine = {
  text:"Transaction Date: 05.05.2023 20:16", box:[0.1,0.1,0.8,0.14],
  confidence:0.96, minimumCharacterConfidence:0.58, dateDigitsClear:false,
  alternatives:[{text:"Transaction Date: 05.05.2023 20:15", confidence:0.94}],
};
const datedPreview = (line:OpticalTextLine) => singleReadReceiptPreview(
  encodeLocalReceiptOcr({text:preTaxPhoto,opticalLines:[line]}), "PHP");
assert.equal(datedPreview(timestampBox).billDate?.slice(0,10),"2023-05-05");
assert.equal(datedPreview({...timestampBox, alternatives:[{text:"Transaction Date: 05.05.2022 20:15",confidence:0.96}]}).billDate,null);
assert.equal(datedPreview({...timestampBox, characterAlternatives:[{index:25,text:"2",confidence:0.4}]}).billDate,null);
assert(reconcilesPreTaxServiceCharge(preTaxPhoto,"122.00"));
const printedBreakdown = preTaxPhoto.replace("(Subtotal/Pre-Tax)", "(Subtotai/Pre-Tax) 100.00").replace("(10%)", "(10%) 10.00");
assert(reconcilesPreTaxServiceCharge(printedBreakdown,"122.00"));
assert(!reconcilesPreTaxServiceCharge(printedBreakdown.replace("100.00","110.00"),"122.00"));
assert(!reconcilesPreTaxServiceCharge(printedBreakdown.replace(") 10.00",") 11.00"),"122.00"));
for (const text of [preTaxPhoto+"\nTotal 125.00",preTaxPhoto.replace("12.00\nAmount","13.00\nAmount"),
    preTaxPhoto.replace("10%)","11%)"), preTaxPhoto+"\nService Charge: 1.00", preTaxPhoto+"\nRefund"]) {
  assert.equal(reconcilesPreTaxServiceCharge(text,"122.00"),false);
}
assert.equal(parseReceiptPhotoText("Juniper Bay Market\nSALES RECEIPT\nTea 10.00\nTotal 10.00","PHP").merchantName,"Juniper Bay Market");


// A fold can hide a single price. Derive it only for a fully identified,
// two-item review draft whose subtotal and 10% charge reconcile exactly.
const foldedMenu = [
  "VELVETEEN","HONE","operated by The","Hospitality Inc.","Amount","ftem",
  "Bultenqold","210.00","Vigim Dirty Une","600.00","BTAL","60.00","TOTAL","660.00","steen House",
].map((text,i): OpticalTextLine => {
  const x = /^\d/.test(text) ? .72 : .25;
  return {text,box:[x,i/20,x+.2,i/20+.04],confidence:.98};
});
function foldedDraft(lines: OpticalTextLine[]) {
  return singleReadReceiptPreview(encodeLocalReceiptOcr({opticalLines:lines,text:lines.map(l => l.text).join("\n")}),"PHP");
}
const folded = foldedDraft(foldedMenu);
assert.equal(folded.merchantName,"Velveteen House");
assert.equal(folded.total,"660.00");
assert.equal(folded.requiresReview,true);
assert.deepEqual(editableReceiptItems(folded).map(i=>i.amount),["210.00","390.00","60.00"]);
for (const changed of [
  foldedMenu.map(l => l.text==="660.00" ? {...l,text:"680.00"} : l),
  foldedMenu.filter(l => l.text !== "Vigim Dirty Une"),
  foldedMenu.map(l => l.text==="BTAL" ? {...l,text:"Refund"} : l),
  [...foldedMenu,{...foldedMenu[6],text:"Another drink",box:[.25,.29,.45,.30] as OpticalTextLine["box"]}],
]) assert(!foldedDraft(changed).items.some(i=>i.description==="Virgin Dirty Olivia" && i.amount==="390.00"));

// Slanted rows and a two-line brand above an operator name. Use different
// prices from the field report so this checks extraction rather than memorization.
const angledRows: [string,number,number][] = [
  ["VELVETEEN",.32,.12],["HOUSE",.38,.18],["House operated by The",.25,.26],
  ["Example Hospitality Inc.",.3,.31],["item",.22,.43],["Amount",.66,.44],
  ["Baltergold",.22,.50],["430 00",.66,.53],["Virgin Dirty Oivia",.22,.58],
  ["27000",.35,.61],["270.0",.66,.62],["SUEIOTAL",.41,.66],["700 00",.66,.67],
  ["70.00",.66,.71],["IOTAL",.44,.75],["770.00",.66,.76],
];
const angledLines = angledRows.map(([text,x,y]):OpticalTextLine =>
  ({text,box:[x,y,x+.12,y+.03],confidence:.99}));
const angled = foldedDraft(angledLines);
assert.equal(angled.merchantName,"Velveteen House");
assert.equal(angled.total,"770.00");
assert.deepEqual(editableReceiptItems(angled).map(i=>[i.description,i.amount]),
  [["Buttergold","430.00"],["Virgin Dirty Olivia","270.00"],["Service Charge","70.00"]]);
assert.equal(angled.billDate,null);
const conflictingYear: OpticalTextLine = {text:"11/19/25",box:[.2,.35,.31,.38],
  dateYearSuggested:true,confidence:.97,alternatives:[{text:"11/19/26",confidence:.94}]};
assert.equal(foldedDraft([...angledLines,conflictingYear,
  {text:"10:12 PM",box:[.32,.35,.44,.38],confidence:.99}]).billDate,null);

// A third cents digit can be discarded only when the independently printed
// charge and subtotal agree with every purchase. Changed numbers must fail.
const extraCents = angledLines.filter(line => line.text !== "27000").map(line => {
  if (line.text === "270.0") return {...line,text:"270.00"};
  if (line.text === "770.00") return {...line,text:"770.050",minimumCharacterConfidence:.5,
    alternatives:[{text:"770.090",confidence:.78}]};
  if (line.text === "IOTAL") return {...line,text:"Total"};
  return {...line,minimumCharacterConfidence:.96};
});
extraCents.push({text:"Service",box:[.4,.70,.52,.73],confidence:.99,minimumCharacterConfidence:.96});
const overprint = foldedDraft(extraCents);
assert.equal(overprint.total,"770.00");
assert(overprint.requiresReview);
// Reviewing a damaged price must not discard a separately legible purchase timestamp.
const priceReviewWithDate = foldedDraft([...extraCents, {
  text:"11/19/26 10:12 PM", box:[.2,.35,.5,.38], confidence:.99, dateDigitsClear:true,
}]);
assert.equal(priceReviewWithDate.itemAmountsNeedReview,true);
assert.equal(priceReviewWithDate.billDate?.slice(0,10),"2026-11-19");
assert(priceReviewWithDate.requiresReview);


assert.equal(foldedDraft(extraCents.map(line => line.text === "430 00" ? {...line,text:"450 00"} : line)).total,null);

// No menu-specific rule exists for this merchant. Verify a new original,
// a mismatched photo, an incomplete read and a conflicting second reading.
{
  const bytes = Buffer.from("synthetic camera input");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  function reading(total: string, date: string) {
    const text = ["Green Cafe","Official Receipt",date,"Coffee 8.00","Tea 3.00",
      "Subtotal 11.00","Service Charge: 1.10","Total "+total].join("\n");
    return {version:1,source:"apple_vision",pagesRead:1,totalPages:1,complete:true,
      durationMs:100,text,opticalLines:text.split("\n").map((text,i) => ({
        text,confidence:1,box:[.1,.05+i*.06,.75,.09+i*.06]
      }))};
  }
  const invoice = ["Garden Cafe","Singapore 123456","TAX INVOICE","19/04/2021 12:00:00",
    "QTY ITEM TOTAL","1 Coffee 2.50","1 Cake 4.00","Subtotal 6.50","Dine-In Total (incl GST) 6.50",
    "Cashless Mastercard 6.50","TOTAL INCLUDES GST OF 0.43"];
  const cashless = (rows: string[]) => ({sha256, primary: {
    version:1, source:"google_mlkit", pagesRead:1, totalPages:1, complete:true, durationMs:100,
    text:rows.join("\n"), opticalLines:rows.map((text,i)=>({
      text,confidence:1,box:[.1,.05+i*.06,.75,.09+i*.06]
    }))
  }});
  const card = deviceBillRead(cashless(invoice),"SGD",bytes)?.verified;
  assert.equal(card?.total,"6.50");
  assert.equal(card?.requiresReview,true);
  assert.equal(card?.billDate?.slice(0,10),"2021-04-19");
  assert.deepEqual(card?.items.map(i=>i.amount),["2.50","4.00"]);
  assert.equal(deviceBillRead(cashless(invoice),"SGD",Buffer.from("other image")),null);
  assert.ok(!deviceBillRead(cashless([...invoice,"Payment pending"]),"SGD",bytes)?.verified);
  const primary = reading("12.10","11/19/2026");
  const partial = {primary:reading("14.00","11/19/2026"),sha256};
  const fallback = deviceBillRead(partial,"PHP",bytes);
  assert.equal(fallback?.verified,null);
  assert.equal(fallback?.suggestion?.requiresReview,true);
  assert.equal(fallback?.suggestion?.itemAmountsNeedReview,true);
  assert.equal(deviceBillRead(partial,"PHP",Buffer.from("wrong")),null);
  const disputed = deviceBillRead({...partial,witness:primary},"PHP",bytes);
  assert.equal(disputed?.verified, null);
  assert.equal(disputed?.suggestion, null);
  assert.ok(disputed?.fieldEvidence?.receiptText);
  const pair = {primary,witness:primary,sha256};
  const preview = reconciledDeviceBill(pair,"PHP",bytes);
  assert.equal(preview?.merchantName,"Green Cafe");
  assert.equal(preview?.total,"12.10");
  assert.equal(preview?.billDate?.slice(0,10),"2026-11-19");
  assert.equal(preview?.requiresReview,true);
  assert.deepEqual(editableReceiptItems(preview!).map(item=>item.amount),["8.00","3.00","1.10"]);
  assert.equal(reconciledDeviceBill(pair,"PHP",Buffer.from("another photo")),null);
  for (const witness of [reading("13.10","11/19/2026"),reading("12.10","11/19/2025"),{...primary,complete:false}]) {
    assert.equal(reconciledDeviceBill({...pair,witness},"PHP",bytes),null);
  }
}
const incompleteItems = "Green Cafe\nOfficial Receipt\n2026-11-19\nCoffee 8.00\nTotal 12.10";
const suggested = singleReadReceiptPreview(incompleteItems, "PHP");
assert.equal(suggested.total, "12.10");
assert.equal(suggested.itemAmountsNeedReview, true);
assert.equal(suggested.requiresReview, true);
assert.equal(singleReadReceiptPreview(incompleteItems + "\nGrand Total 13.10", "PHP").total, null);

import {readDamagedMenuRegister} from "../lib/register-receipt-table";
const damagedRegister = `DIRTY HARDS
Receipt Date 2026 11.19
Item Price qty Amount
MEAL Tombik 595.00 595.00
Falafel 260.00 260.00
SUBTOIAL 800.00
Service Charge (8) 50 00
TOTAL 905.00
GCASHHI P90500
VAT Amount 55.00`;
assert.equal(readDamagedMenuRegister(damagedRegister,[])?.total,"905.00");
for (const mismatch of [
  damagedRegister.replace("P90500","P80500"),
  damagedRegister.replace("800.00","700.00"),
  damagedRegister.replace("260.00 260.00","260.00 268.00"),
  damagedRegister.replace("DIRTY HARDS","UNRELATED CAFE"),
]) assert.equal(readDamagedMenuRegister(mismatch,[]),null);
const wornHeader = damagedRegister.replace("DIRTY HARDS","g\nDIRTY HANIDS")
  .replace("qty","Qty").replace("(8) 50 00","(8%) -50.00");
const registerPreview = singleReadReceiptPreview(wornHeader, "PHP");
assert.equal(registerPreview.total,"905.00");
assert.equal(registerPreview.merchantName,"DIRTY HANDS");
assert.equal(registerPreview.serviceCharge,"50.00");
assert.deepEqual(registerPreview.items.map(i=>i.description),["MEAL Tombik","Falafel"]);
assert.equal(readDamagedMenuRegister(wornHeader.replace("P90500","P85500"),[]),null);
const wrappedRegister = wornHeader.replace("qty","Qty").replace("Falafel 260.00 260.00","Falafel 260.00\n1\n260.00")
  .replace("(8%) -50.00","(6.25%) 35000");
assert.equal(readDamagedMenuRegister(wrappedRegister,[])?.total,"905.00");
assert.equal(readDamagedMenuRegister(wrappedRegister.replace("6.25%","7%"),[]),null);
assert.equal(readDamagedMenuRegister(wrappedRegister.replace("1\n260.00","2\n260.00"),[]),null);
assert.equal(readDamagedMenuRegister(wrappedRegister.replace("35000","350.00"),[]),null);

// A damaged unit digit can be recovered from the extended price, a matching
// purchase and the tax-inclusive subtotal. A lone inconsistent line cannot.
const repeatedPurchase = damagedRegister.replace("Falafel 260.00 260.00", "MEAL Tombik 555.00 595.00\nFalafel 260.00 260.00")
  .replace("800.00","1395.00").replaceAll("905","1500");
assert.equal(readDamagedMenuRegister(repeatedPurchase, [])?.items.length, 3);
assert.equal(readDamagedMenuRegister(repeatedPurchase.replace("MEAL Tombik 555", "Other dish 555"), []), null);
assert.equal(readDamagedMenuRegister(repeatedPurchase.replace("1395.00","1394.00"), []), null);

const quantityVariant = damagedRegister.replace("qty","Qiy").replace("595.00 595.00","595.00 7 595.00");
const qtyEvidence = {text:"7", box:[.5,.4,.52,.42] as [number,number,number,number],
  alternatives:[{text:"1",confidence:.51},{text:"1",confidence:.99}]};
const adjacentPrice = {text:"595.00",box:[.7,.4,.8,.42] as [number,number,number,number]};
import {normalizeOpticalTextLines as normalizeQuantityEvidence} from "../../shared/device-text-evidence";
assert.equal(readDamagedMenuRegister(quantityVariant, normalizeQuantityEvidence([qtyEvidence,adjacentPrice]))?.total,"905.00");
assert.equal(readDamagedMenuRegister(quantityVariant,[{...qtyEvidence,alternatives:[]},adjacentPrice]),null);
assert.equal(readDamagedMenuRegister(quantityVariant,[qtyEvidence,{...adjacentPrice,box:[.7,.5,.8,.52]}]),null);

{
  const text = "CLOVER QA CAFE\n2026-11-19\nCoffee 80.00\nTOTAL PHP 80.00\nCash 80.00";
  const primary = {text,source:"google_mlkit",complete:true,pagesRead:1,totalPages:1,version:1,durationMs:42};
  const android = parseDeviceReceipt({primary},"PHP");
  assert(android?.reliable);
  assert.equal(needsReceiptPhotoBackup(android.preview),false);
  const apple = {...primary,source:"apple_vision"};
  assert(parseDeviceReceipt({primary:apple,witness:apple},"PHP")?.reliable);
  assert.equal(parseDeviceReceipt({primary:apple,witness:{...apple,text:text.replace("80.00","85.00")}},"PHP")?.reliable,false);
  assert.equal(parseDeviceReceipt({primary:{...primary,complete:false}},"PHP")?.reliable,false);
  assert.equal(needsReceiptPhotoBackup({...android.preview,total:null}),true);
  assert.equal(needsReceiptPhotoBackup({...android.preview,items:[]}),true);
  assert.equal(needsReceiptPhotoBackup({...android.preview,total:"95.00"}),true);
  assert.equal(needsReceiptPhotoBackup({...android.preview,receiptText:"VOID REFUND",total:null}),false);
  console.log("PASS device agreement, uncertainty escalation and photo backup gate");
}

// A payment marker misread as # must not turn a verified sales invoice
// into a list of timestamps, serial numbers and duplicate payments.
const hashTenderInvoice = `DIRTY HANDS
Recelpt Date: 2026.11.19 19 04.32
Serial #: SAMPLE10133
SALES INVOICE
Item Price Qty Amount
MEAL Tombik 595.00 595.00
Beef, A L.A TURKA, Bottled Water
MEAL Tombik 595.00 595.00
Beef, A LA TURKA, DH Iced Tea
MEAL Tombik 595 00 595.00
Beef, PARIS PARIS, Dhicca Tea
Mezze Platter 399.00 399.00
Falafel 260.00 260.00
SUBTOTAL: 2182.14
12% VAT 261.86
Service Charge (8%) 174.57
TOTAL: 2,618.57
GCASH HT #2,618.57
VATable sales 2,182.14
VAT Amount 261.86
Zero-Rated Sales 0.00`;
const hashPreview = singleReadReceiptPreview(hashTenderInvoice, "PHP");
assert.equal(hashPreview.total,"2618.57");
assert.equal(hashPreview.billDate,"2026-11-19");
assert.deepEqual(editableReceiptItems(hashPreview).map(i=>[i.description,i.amount]),[
  ["MEAL Tombik · Beef, A LA TURKA, Bottled Water","595.00"],
  ["MEAL Tombik · Beef, A LA TURKA, DH Iced Tea","595.00"],
  ["MEAL Tombik · Beef, PARIS PARIS, DH Iced Tea","595.00"],
  ["Mezze Platter","399.00"],["Falafel","260.00"],["Service Charge","174.57"]
]);
const absentPayable = hashTenderInvoice.replace("TOTAL: 2,618.57\n","");
assert.equal(readDamagedMenuRegister(absentPayable,[])?.total,"2618.57");
assert.equal(readDamagedMenuRegister(absentPayable.replace("#2,618.57","#2,618.58"),[]),null);
assert.equal(readDamagedMenuRegister(hashTenderInvoice.replace("TOTAL: 2,618.57","TOTAL: unclear"),[]),null);
const disputedBasket = singleReadReceiptPreview(hashTenderInvoice.replace("399.00 399.00","499.00 499.00"),"PHP");
assert.equal(disputedBasket.total,"2618.57");
assert.equal(disputedBasket.itemAmountsNeedReview,true);
assert.equal(disputedBasket.requiresReview,true);
import {deviceRegisterPreview as pairedRegister} from "../../shared/register-preview";
const opticalRegister = (s:string):OpticalTextLine[] => s.split("\n").map((text,i)=>({
  text, box:[0,i/50,1,(i+0.5)/50],confidence:0.95
}));
const wornTill = opticalRegister(hashTenderInvoice
  .replace("Item Price Qty Amount","Item Price Amount\nQty")
  .replace("2182.14","12,182,14").replace("174.57","77457")
  .replace("GCASH HT #2,618.57","GCASH_HI ₩ 2,618,57"));
const secondTill = hashTenderInvoice.replace("GCASH HT #","GOASH_HT + ");
assert.equal(pairedRegister(wornTill,opticalRegister(secondTill),"PHP")?.total,"2618.57");
for (const competing of [secondTill.replace("11.19","11.18"),secondTill.replace("+ 2,618.57","+ 2,618.58"),secondTill+"\nKRW"])
  assert.equal(pairedRegister(wornTill,opticalRegister(competing),"PHP"),null);

{
  const text="RIVER CAFE\nManila, Philippines\n2026-11-19\nQty Item Amount\nCoffee 125.00\nSandwich 275.00\nSubtotal 400.00\nService Charge 40.00\nTOTAL PHP 440.00\nPaid Cash 440.00";
  const primary={text,source:"apple_vision",complete:true,pagesRead:1,totalPages:1,version:1,durationMs:50};
  const read=(other:string)=>parseDeviceReceipt({primary,witness:{...primary,text:other}},"PHP");
  assert.equal(read(text)?.reliable,true);
  for(const damaged of ["Subtotal 400.00","Service Charge 40.00","Paid Cash 440.00","Sandwich 275.00","TOTAL PHP 440.00"]){
    assert.equal(read(text.replace(damaged,damaged.replace(".00",".01")))?.reliable,false,damaged);
  }
  console.log("PASS independent printed subtotal and fee proof with conflicting witness controls");
}

{
  const text = "Forest Cafe\nSales Receipt\n12 N0v 2026\nItem Amount\nTea 20.00\nTotal EUR 20.00\nCash 20.00";
  const cash = {...local, billDate:"2026-11-12", currency:"EUR", total:"20.00", tax:null, discount:null,
    tip:null, rounding:null, serviceCharge:null, items:[{description:"Tea", amount:"20.00"}]};
  assert.equal(matchesPrintedCashTable(text,cash),true);
  assert.equal(matchesPrintedCashTable(text.replace("Cash 20","Cash 21"),cash),false);
  assert.equal(matchesPrintedCashTable(text.replace("Tea","Tea 20.00\nTea"),cash),false);
  const till = "Soup 18,000\nDISC ITEM -10%\nAMOUNT -1,800\nBag 0\nTOTAL 16.200\nCash 20,000\nChange 3,800";
  assert.equal(readGroupedCashTable(till)?.discount,"1800.00");
  assert.equal(readGroupedCashTable(till)?.items.length,2);
  assert.equal(readGroupedCashTable(till.replace("3,800","3,900")),null);
  assert.equal(readGroupedCashTable(till.replace("-10%","-5%")),null);
  const rupiah = {...cash, items:[], currency:"IDR",currencyMentions:["IDR"],subtotal:null,total:null,
    receiptText:"Tea 40.000\nTOTAL 40.000\nCash 40.000"};
  const scaled = {...model,currency:"Rp",subtotal:40,total:40,line_items:[{description:"Tea",amount:40}]};
  const recovered = mergeReceiptBackup(rupiah,scaled,null,{schemaValidated:true});
  assert.equal(recovered.total,"40000.00");
  assert.equal(recovered.items[0]?.amount,"40000.00");
  assert.equal(recovered.requiresReview,true);
  assert.equal(scaled.total,40);
  assert.equal(mergeReceiptBackup(rupiah,{...scaled,line_items:[{description:"Tea",amount:41}]},null,{schemaValidated:true}).total,null);
  const taxed = mergeReceiptBackup({...rupiah,receiptText:"Tea 40,000\nPB1 10% 4,000\nTotal 44,000"},
    {...model,currency:"IDR",subtotal:40000,total:44000,line_items:[{description:"Tea",amount:40000}]},null,{schemaValidated:true});
  assert.equal(taxed.tax,"4000.00");
  const slip = "Juice\n250.00 × 20 5,000\nTOTAL : 5,000\nPPN: 500\nNetto : 5,500\nDebit : 5,500";
  const vision = {...model,currency:"IDR",subtotal:5000,total:5500,tax:500,
    line_items:[{description:"Juice",quantity:21,unit_price:250,amount:5000}]};
  const net = (receiptText:string) => mergeReceiptBackup({...rupiah,total:"5000.00",receiptText},vision,null,{schemaValidated:true});
  assert.equal(net(slip).total,"5500.00");
  assert.equal(net(slip).items[0]?.quantity,20);
  assert.equal(net(slip).requiresReview,true);
  assert.equal(vision.line_items[0].quantity,21);
  assert.equal(net(slip.replace("Debit : 5,500","Debit : 5,400")).total,"5000.00");
  assert.equal(net(slip.replace("× 20","× 19")).items.length,0);
  assert.equal(taxed.items.length,1);
}

{
  const items = [{description:"Lunch",amount:"100.00"}];
  const fees = {serviceCharge:"10",tax:"12",total:"122"};
  assert.deepEqual(receiptAdjustmentItems(items,fees), [
    {description:"Service Charge",amount:"10.00"}, {description:"Tax",amount:"12.00"},
  ]);
  assert.deepEqual(receiptAdjustmentItems(items,{...fees,total:"110"}), [{description:"Service Charge",amount:"10.00"}]);
  assert.deepEqual(receiptAdjustmentItems(items,{...fees,total:"121.99"}), []);
  assert.deepEqual(receiptAdjustmentItems([...items,{description:"VAT",amount:"12"}],{...fees,total:"134"}), []);
}

{
  const cash = "Total 20,000\nTax 10.00 % 2,000\nGrand Total 22,000\nTunai 25,000\nKembali 3,000";
  assert.deepEqual(groupedPayableForReview(cash),{total:"22000.00",subtotal:"20000.00",tax:"2000.00"});
  for (const bad of [cash+"\nTotal 22,000",cash.replace("3,000","4,000"),cash.replace("2,000","1,000"),"Void\n"+cash]) {
    assert.equal(groupedPayableForReview(bad),null);
  }
  assert.equal(groupedPayableForReview("22.000\nTotal\nCash 25,000\nChange 3,000")?.total,"22000.00");
}

assert.equal(groupedPayableForReview("Total Items 4\nTotal. 35.000,00\nCash\nTendered: 50.000,00\nChange: 15.000,00")?.total,"35000.00");
assert.equal(groupedPayableForReview("Total 12,800\nCash 13,000\nChange 200")?.total,"12800.00");

const chargedSummary = "Subtotal 100,000\nService Charge 10,000\nTax 10% 11,000\nDue 121,000";
assert.equal(groupedChargeSummary(chargedSummary)?.total,"121000.00");
assert.equal(groupedChargeSummary(chargedSummary.replace("121,000","122,000")),null);
assert.equal(groupedChargeSummary("Deposit\n"+chargedSummary),null);

assert.equal(groupedPayableForReview("TL 33 000\nCash 50,000\nCG\n17,000")?.total,"33000.00");
{
  const text = "Bean soup 20,000\nSalad 10,000\n** Lunch 30,000\nSubtotal 30,000\nTotal 30,000";
  const vision = {...model,currency:"IDR",subtotal:30000,total:30000,line_items:[
    {description:"Bean soup",amount:20000},{description:"Salad",amount:10000},{description:"Lunch",amount:30000},
  ]};
  const read = (receiptText:string)=>mergeReceiptBackup({...local,currency:"IDR",currencyMentions:["IDR"],receiptText,total:null,subtotal:null},vision,null,{schemaValidated:true});
  assert.equal(read(text).items.length,2);
  assert.equal(read(text.replace("** ","")).items.length,0);
  assert.equal(vision.line_items.length,3);
}

{
  const groceries = "Fruit\n8.000,00 x1 8.000,00\nFruit\n8.000,00 8.000,00\nTotal Items 2\nTotal 16.000,00";
  const payable = {total:"16000.00"};
  assert.equal(groupedItemsForReview(groceries,payable)?.items.length,2);
  assert.equal(groupedItemsForReview(groceries.replace("Items 2","Items 3"),payable),null);
  assert.equal(groupedItemsForReview(groceries.replace("Fruit","Cash"),payable),null);
  assert.equal(groupedItemsForReview(groceries,{total:"17000.00"}),null);
  const meal = "Rice 1 6,000 6,000\n1 10,000 10,000\nTea\nTotal 16,000";
  assert.deepEqual(groupedItemsForReview(meal,payable)?.items.map(item=>item.description),["Rice","Tea"]);
}

const tea = [{description:"Green Tea",amount:"12000.00"}];
assert.equal(isPricedItemTitle("Green Tea 12,000",tea),true);
assert.equal(isPricedItemTitle("Green Tea",tea),false);
assert.equal(isPricedItemTitle("1200-Green Tea",[{...tea[0],description:"1200-Green Tea"}]),true);

{
  const slip = "1 Fruit basket 72.000\n72.000\nTOTAL\nCASH 72.000\nCHANGED 0";
  const payable = groupedPayableForReview(slip);
  assert.equal(payable?.total,"72000.00");
  assert.equal(groupedItemsForReview(slip,payable!)?.items[0]?.amount,"72000.00");
  assert.equal(groupedPayableForReview(slip.replace("CHANGED 0","CHANGED 500")),null);
}

assert.deepEqual(groupedChargeSummary("SUBTTL 80, 000\nSVC 5% 4,000\nPB1 10% 8,400\nTOTAL 92.400"),
  {subtotal:"80000.00",serviceCharge:"4000.00",tax:"8400.00",total:"92400.00"});
assert.deepEqual(groupedChargeSummary("Subtotal 30,000\nVAT 3,000\nTotal 33,000"),
  {subtotal:"30000.00",tax:"3000.00",total:"33000.00"});
assert.equal(groupedChargeSummary("Subtotal 30,000\nVAT 3,000\nTotal 33,000\nTotal 30,000"),null);

{
  const slip = "Cafe\nTea\n12345 2x 12,000 24,000\nTea\n1 x 12,000 12.000\nNo of Line(s):2 Qty(s):3\nTOTAL 36,000\nCASHIDR 40,000\nCHANGE DUE 4,000";
  assert.deepEqual(extendedRegisterTable(slip)?.items.map(i=>[i.description,i.quantity,i.amount]),[["Tea",2,"24000.00"],["Tea",1,"12000.00"]]);
  for (const bad of [slip.replace("2x","3x"),slip.replace("40,000","41,000"),slip.replace("Qty(s):3","Qty(s):2"),"Refund\n"+slip]) {
    assert.equal(extendedRegisterTable(bad),null);
  }
  assert.equal(extendedRegisterTable("Rice\n12.000 X2 24.000\nTotal Item: 2\nTotal. 24.000\nDebit Card 24.000")?.items[0]?.quantity,2);
}

{
  const slip = "1X 5,000\nRice 5,000\nStore Discount 250-\n0.5X 10.000\nBeans 5.000\nSUBTOTAL: 9,750\nTOTAL: 9.750\nCARD EFT: 9,750";
  assert.deepEqual(discountedRegisterTable(slip)?.items.map(i=>i.amount),["4750.00","5000.00"]);
  for (const bad of [slip.replace("250-", "500-"), slip.replace("0.5X","1X"), slip.replace("EFT: 9,750","EFT: 9,700")]) {
    assert.equal(discountedRegisterTable(bad),null);
  }
}

{
  const counted = "1 Soup 12,000\n1 Rice 8,000\nITEM:2 SUBTOTAL. 20,000\nPCS 2 DUE 20,000\nCASH\n20,000";
  assert.equal(countedCashTable(counted)?.items.length,2);
  assert.equal(countedCashTable(counted.replace("PCS 2","PCS 3")),null);
  const grouped = "Cafe\nSoup 12,000\nRice 8,000\n20,000\nTOTAL\nCASH 20,000\n0\nCHANGED";
  const payable = groupedPayableForReview(grouped);
  assert.equal(payable?.total,"20000.00");
  assert.deepEqual(groupedItemsForReview(grouped,payable!)?.items.map(i=>i.description),["Soup","Rice"]);
  const free = "Soup\n12.000 X2 24.000\nBag\n0 %1\nTotal Item: 3\nTotal. 24.000\nDebit Card 24.000";
  assert.equal(extendedRegisterTable(free)?.items[1].amount,"0.00");
  assert.equal(extendedRegisterTable(free.replace("0 %1","%1")),null);
}
{
  const text="Soup 12,000\nRice 8,000\nSubtotal 20,000\nTax 4% 800\nTotal 20,800";
  const base={...local,receiptText:text,currency:"IDR",currencyMentions:["IDR"],currencyWarning:null,
    subtotal:null,total:null,serviceCharge:null,tax:null,discount:null,tip:null,rounding:null};
  const backup={currency:"IDR",confidence_score:90,total:20800,subtotal:20000,tax:800,
    line_items:[{description:"Soup",amount:12000},{description:"Rice",amount:8000,quantity:2,unit_price:8000},
      {description:"Tax 4%",amount:800}]};
  const read=mergeReceiptBackup(base,backup,null,{schemaValidated:true});
  assert.deepEqual(read.items.map(i=>i.description),["Soup","Rice"]);
  assert.equal(read.items[1].quantity,null);
  const conflict={...backup,service_charge:123};
  const partial=mergeReceiptBackup(base,conflict,null,{schemaValidated:true});
  assert.equal(partial.total,"20800.00");
  assert.equal(partial.requiresReview,true);
  assert.equal(partial.itemAmountsNeedReview,true);
  assert.deepEqual(partial.items,[]);
  for(const receiptText of [text+"\nTOTAL 21,000","VOID\n"+text,text.replace("20,800","28,000")]){
    assert.equal(mergeReceiptBackup({...base,receiptText},conflict,null,{schemaValidated:true}).total,null);
  }
  assert.equal(mergeReceiptBackup(base,conflict,null,{schemaValidated:false}).total,null);
  assert.equal(mergeReceiptBackup({...base,subtotal:"20.00"},backup,null,{schemaValidated:true}).subtotal,"20000.00");
  assert.equal(mergeReceiptBackup({...base,subtotal:"19.00"},backup,null,{schemaValidated:true}).subtotal,"19.00");
}
{
  const text="Garden Cafe\n2026-11-12\nRice Bowl\n2 x 12,000 24,000\nTOTAL 24,000\nCASH 24,000";
  const table=extendedRegisterTable(text);
  assert.ok(table);
  const verified={...local,...table,receiptText:text,currency:"IDR",currencyMentions:["IDR"],currencyWarning:null,
    merchantName:"Garden Cafe",billDate:"2026-11-12",tax:null,discount:null,tip:null,rounding:null,serviceCharge:null,
    requiresReview:true,itemAmountsNeedReview:true};
  assert.equal(needsReceiptPhotoBackup(verified),false);
  assert.equal(needsReceiptPhotoBackup({...verified,merchantName:null}),true);
  assert.equal(needsReceiptPhotoBackup({...verified,receiptText:text.replace("CASH 24","CASH 22")}),true);
  const weaker={currency:"IDR",total:24000,subtotal:24000,confidence_score:99,line_items:[{description:"Rice",amount:24000}]};
  assert.deepEqual(mergeReceiptBackup(verified,weaker,null,{schemaValidated:true}).items,table.items);
}
{
  const text="Rice 20.100\nSubtotal 20.100\nPB1 2.010\nPembulatan 1\nTotal 22.111";
  const base={...local,merchantName:"1 Rice 20.100",receiptText:text,currency:"IDR",currencyMentions:["IDR"],
    currencyWarning:null,subtotal:"20.10",total:null,serviceCharge:null,tax:null,discount:null,tip:null,rounding:null};
  const backup={currency:"IDR",confidence_score:90,total:22111,subtotal:20100,tax:2010,line_items:[{description:"Rice",amount:20100}]};
  const result=mergeReceiptBackup(base,backup,null,{schemaValidated:true});
  assert.equal(result.merchantName,null);
  assert.equal(result.rounding,"1.00");
  assert.deepEqual(receiptAdjustmentItems([{description:"Rice",amount:"20100.00"}],result).map(i=>i.amount),["1.00","2010.00"]);
  const missing=mergeReceiptBackup({...base,receiptText:text.replace("Pembulatan 1","Pembulatan")},backup,null,{schemaValidated:true});
  assert.equal(missing.rounding,null);
}
{
  const paid={...local,items:[{description:"Tea",amount:"20.00"},{description:"Bank Debit",amount:"0.00"}]};
  assert.deepEqual(mergeReceiptBackup(paid,model,null,{schemaValidated:true}).items.map(i=>i.description),["Tea"]);
  assert.deepEqual(mergeReceiptBackup(local,{...model,line_items:[{description:"GCASH_HT",amount:20}]},null,{schemaValidated:true}).items,[]);
}
{
  const wrapped="Tea\n12.000 x1 12.000\nBag\n0 x1\nTotal Item:\nTotal.\n12.000\nDebit Card 12.000";
  assert.equal(extendedRegisterTable(wrapped)?.items.length,2);
  assert.equal(extendedRegisterTable(wrapped.replace("Card 12","Card 13")),null);
}
{
  const text="Soup 18,000\nDISC ITEM -10%\nAMOUNT -1,800\nBag 0\nTOTAL 16.200\nCash 20,000\nChange 3,800";
  const net=readGroupedCashTable(text,true);
  assert.equal(net?.items[0].amount,"16200.00");
  assert.equal(net?.discount,null);
  assert.equal(net?.subtotal,net?.total);
  assert.equal(readGroupedCashTable(text.replace("DISC ITEM","Unknown\nDISC ITEM"),true),null);
  const till="Cheese Bread\n9.500,00 x1 9.500,00\nTotal Item\nTotal. 9.500,00\nCash\nTendered: 20.000,00\nChange: 10.500,00";
  assert.equal(extendedRegisterTable(till)?.total,"9500.00");
}
assert.equal(isPricedItemTitle("9.500,00 %1 9.500,00",[{description:"Bread",amount:"9500.00"}]),true);
assert.equal(mergeReceiptBackup({...local,merchantName:null},{...model,merchant_clean:"null",merchant_raw:"N/A"},null,{schemaValidated:true}).merchantName,null);
{
  const text =
    "2 Rice Bowl 40.000\n1 1/2 Chicken 10.000\nSubtotal 50.000\nPB 1 5.000\n3 Total 55.000\nBayar 60.000\nKembali 5.000";
  assert.equal(countedTaxTable(text)?.items[1].description, "1/2 Chicken");
  for (const bad of [
    text.replace("3 Total", "5 Total"),
    text.replace("60.000", "65.000"),
    text.replace("40.000", "41.000"),
    "VOID\n" + text,
  ]) {
    assert.equal(countedTaxTable(bad), null);
  }
  const slip = "Iced Tea ·7,000\nTL 7 000\nCASH ·7,000";
  const base = {
    ...local,
    receiptText: slip,
    currency: "IDR",
    currencyMentions: [],
    currencyWarning: null,
    subtotal: null,
    total: null,
    serviceCharge: null,
    tax: null,
    discount: null,
    tip: null,
    rounding: null,
  };
  const backup = {
    currency: "IDR",
    total: 7000,
    confidence_score: 65,
    line_items: [{ description: "Iced Tea", amount: 7000, confidence_score: 65 }],
  };
  assert.equal(mergeReceiptBackup(base, backup, null, { schemaValidated: true }).items.length, 1);
  assert.equal(
    mergeReceiptBackup({ ...base, receiptText: slip.replace("CASH ·7", "CASH ·8") }, backup, null, {
      schemaValidated: true,
    }).items.length,
    0,
  );
}
{
  const fragment = { ...local, items: [{ description: "Tea Coffee", amount: null }] };
  assert.equal(mergeReceiptBackup(fragment, model, null, { schemaValidated: true }).items[0].amount, "20.00");
  assert.equal(
    mergeReceiptBackup(fragment, badSummary, null, { schemaValidated: true }).items[0].amount,
    null,
  );
}
{
  const receiptText =
    "Soup 20.000\nTea 10.000\nSubtotal 30.000\nTax 10% 3.000\nGrand Total 33.00\nCash 50.000\nChange 17.000";
  const base = {
    ...local,
    receiptText,
    currency: "IDR",
    currencyMentions: [],
    currencyWarning: null,
    subtotal: null,
    total: "33.00",
    serviceCharge: null,
    tax: "3000.00",
    discount: null,
    tip: null,
    rounding: null,
  };
  const backup = {
    currency: "IDR",
    subtotal: 30000,
    total: 33000,
    tax: 3000,
    confidence_score: 90,
    line_items: [
      { description: "Soup", amount: 20000 },
      { description: "Tea", amount: 10000 },
    ],
  };
  const merge = (text: string) =>
    mergeReceiptBackup({ ...base, receiptText: text }, backup, null, { schemaValidated: true });
  assert.equal(merge(receiptText).total, "33000.00");
  assert.equal(merge(receiptText).items.length, 2);
  assert.equal(merge(receiptText).requiresReview, true);
  for (const bad of [
    receiptText.replace("17.000", "16.000"),
    receiptText.replace("30.000", "30.500"),
    "Void\n" + receiptText,
  ])
    assert.equal(merge(bad).total, "33.00");
  const rows = "1 Soup 20.000\n2 Tea 10.000\nTotal 30.000";
  const low = {
    currency: "IDR",
    total: 30000,
    confidence_score: 69,
    line_items: [
      { description: "Soup", amount: 20000, quantity: 1 },
      { description: "Tea", amount: 10000, quantity: 2 },
    ],
  };
  const read = (text: string) =>
    mergeReceiptBackup({ ...base, receiptText: text, total: null, tax: null }, low, null, {
      schemaValidated: true,
    });
  assert.equal(read(rows).items.length, 2);
  for (const bad of [
    rows.replace("2 Tea", "1 Tea"),
    rows.replace("Soup", "Cake"),
    rows.replace("10.000", "11.000"),
  ])
    assert.equal(read(bad).items.length, 0);
}
{
  const text = "Coffee 20.000\nTea 10.000\nTotal 30.00\nCash 50.000\nChange 20.000";
  assert.equal(clippedCashTable(text)?.total, "30000.00");
  for (const bad of [
    text.replace("50.000", "60.000"),
    text.replace("10.000", "11.000"),
    "Refund\n" + text,
    text + "\nTotal 30.00",
  ])
    assert.equal(clippedCashTable(bad), null);
  const taxText = "2 Rice Bowl 40.000\nSubtotal 40.000\nVAT 4.000\n2 Total 44.000";
  const checked = {
    ...local,
    ...countedTaxTable(taxText)!,
    currency: "IDR",
    currencyWarning: null,
    discount: null,
    tip: null,
    rounding: null,
    serviceCharge: null,
  };
  const verified = {
    ...checked,
    receiptText: taxText,
    merchantName: "Garden Cafe",
    billDate: "2026-11-12",
    currencyMentions: ["IDR"],
    itemAmountsNeedReview: true,
  };
  assert.equal(needsReceiptPhotoBackup(verified), false);
  assert.equal(needsReceiptPhotoBackup({ ...verified, merchantName: null }), true);
  assert.equal(matchesCountedTaxTable(taxText, checked), true);
  assert.equal(matchesCountedTaxTable(taxText, { ...checked, total: "40000.00" }), false);
}
{
  const text =
    "Rice 10.000\nTea 5.000\nS Sub Total 15.000\nTax 1.500\nA Grand Total 16.500\nCredit Card 16.500";
  const base = {
    ...local,
    currency: "IDR",
    currencyMentions: [],
    currencyWarning: null,
    subtotal: "17.00",
    total: null,
    serviceCharge: null,
    tax: null,
    discount: null,
    tip: null,
    rounding: null,
  };
  const backup = {
    currency: "IDR",
    subtotal: 15000,
    total: 16500,
    tax: 1500,
    confidence_score: 93,
    line_items: [
      { description: "Rice", amount: 10000 },
      { description: "Tea", amount: 5000 },
    ],
  };
  const read = (receiptText: string) =>
    mergeReceiptBackup({ ...base, receiptText }, backup, null, { schemaValidated: true });
  assert.equal(read(text).total, "16500.00");
  assert.equal(read(text).items.length, 2);
  for (const bad of [
    text + "\nTotal 18.000",
    text.replace("16.500", "16.000"),
    text.replace("15.000", "17.000"),
    text.replace("Credit Card", "Notes"),
  ])
    assert.equal(read(bad).total, null);
}
{
  const text =
    "1 Curry 20,000\n1 Curry 20,000\nDisc -100%(ITM01) -20,000\nSUBTTL 20,000\nSVC CHG 2,000\nPB1 2,200\nTOTAL 24,200";
  const table = netPromotionalTable(text);
  assert.deepEqual(table?.items, [
    { description: "Curry", amount: "20000.00" },
    { description: "Curry", amount: "0.00" },
  ]);
  assert.deepEqual(
    receiptAdjustmentItems(table!.items, table!).map((i) => i.amount),
    ["2000.00", "2200.00"],
  );
  for (const bad of [
    text.replace("100%", "50%"),
    text.replace("24,200", "25,200"),
    text.replace("SUBTTL 20", "SUBTTL 40"),
    "Void\n" + text,
  ])
    assert.equal(netPromotionalTable(bad), null);
}
{
  const base={...local,currency:"IDR",currencyMentions:[],currencyWarning:null,subtotal:"300.00",total:null,
    serviceCharge:null,tax:null,discount:null,tip:null,rounding:null};
  const backup={currency:"IDR",subtotal:30000,total:33000,tax:3000,confidence_score:90,
    line_items:[{description:"Tea",amount:30000}]};
  const text="Tea 30,000\nSubtotal 30,000\nTax 3,000\nDine In Total 33,000\nCash 50,000\nChange 17,000";
  const read=(receiptText:string)=>mergeReceiptBackup({...base,receiptText},backup,null,{schemaValidated:true});
  assert.equal(read(text).total,"33000.00");
  assert.equal(read(text.replace("Dine In","Delivery")).items.length,1);
  assert.equal(read(text.replace("17,000","16,000")).total,null);
  assert.equal(read(text.replace("Dine In","Previous")).total,null);
  assert.equal(read(text+"\nTake Out Total 12,000").total,null);
}

{
  const text =
    "Steak 1 122,727\n- Tea 1 0\nCheese 1 5,454\nITEMS: 2 128,181\nTax 10.00% 12,818\nTotal 140,999\n100 STORE VOUCHER 100,000\nCash 50.000\nChange 9,001";
  const p = singleReadReceiptPreview(text, "IDR");
  assert.equal(p.total, "140999.00");
  assert.deepEqual(
    p.items.map((i) => i.amount),
    ["122727.00", "0.00", "5454.00"],
  );
  assert.equal(p.requiresReview, true);
  for (const broken of ["9,001", "100,000", "12,818", "128,181"]) {
    assert.notEqual(singleReadReceiptPreview(text.replace(broken, "1,234"), "IDR").items.length, 3);
  }
}
{
  const text =
    "Rice 27,727\nSoup 8,182\nSub Total 35,909\nP.Rest 10 % 3,591\n39,500\nTotal\nKupon 10,000\nT-CASH 29,500\n2 Items,";
  const p = singleReadReceiptPreview(text, "IDR");
  assert.equal(p.total, "39500.00");
  assert.deepEqual(
    p.items.map((i) => i.description),
    ["Rice", "Soup"],
  );
  assert.equal(p.requiresReview, true);
  assert.notEqual(singleReadReceiptPreview(text.replace("29,500", "28,500"), "IDR").total, "39500.00");
}
{
  const text = "Green Tea\n2 x 12,000 0.00 24,000\nSub total 24,000\nTunai 24,000";
  const p = singleReadReceiptPreview(text, "IDR");
  assert.equal(p.total, "24000.00");
  assert.equal(p.items[0].quantity, 2);
  assert.equal(p.requiresReview, true);
  const original = {
    ...p,
    itemAmountsNeedReview: false,
    merchantName: "Green Shop",
    items: [{ ...p.items[0], description: "Tea Smal1" }],
  };
  const read = (score: number, quote: string) =>
    mergeReceiptBackup(
      original,
      {
        total: 24000,
        subtotal: 24000,
        confidence_score: 92,
        line_items: [
          {
            description: "Tea Small",
            amount: 24000,
            confidence_score: score,
            parser_evidence: { source_text: quote },
          },
        ],
      },
      null,
      { schemaValidated: true },
    );
  assert.equal(read(93, "Tea Small 24,000").items[0].description, "Tea Small");
  assert.equal(read(40, "Tea Small 24,000").items[0].description, "Tea Smal1");
  assert.equal(read(93, "unknown").items[0].description, "Tea Smal1");
}
{
  const p = singleReadReceiptPreview(
    "Cafe\nCaramel Smal1 38.000\nTOTAL 38.000\nCASH 50.000\nCHANGE 12.000",
    "IDR",
  );
  const backup = {
    currency: "IDR",
    total: 38,
    subtotal: 38,
    confidence_score: 93,
    line_items: [
      {
        description: "Caramel Small",
        quantity: 1,
        unit_price: 38000,
        amount: 38000,
        confidence_score: 96,
        parser_evidence: { source_text: "Caramel Small 38.000" },
      },
    ],
  };
  const v = mergeReceiptBackup(p, backup, null, { schemaValidated: true });
  assert.equal(v.total, "38000.00");
  assert.equal(v.items[0].description, "Caramel Small");
  assert.equal(v.items[0].amount, "38000.00");
  assert.equal(v.requiresReview, true);
}
{
  const text =
    "1 Lunch 39.500\n1 Water 10.000\nSubtotal 49.500\nServi Charge 5: 2. .475\nTax 5.198\n2 Total 57.173";
  const base = {
    ...local,
    receiptText: text,
    currency: "IDR",
    currencyMentions: [],
    currencyWarning: null,
    subtotal: "49.50",
    total: null,
    serviceCharge: "2.00",
    tax: null,
    discount: null,
    tip: null,
    rounding: null,
    items: [],
  };
  const b = {
    currency: "IDR",
    subtotal: 49500,
    total: 57173,
    service_charge: 2475,
    tax: 5198,
    confidence_score: 80,
    line_items: [
      { description: "Lunch", amount: 39500 },
      { description: "Water", amount: 10000 },
    ],
  };
  const read = (receiptText: string) =>
    mergeReceiptBackup({ ...base, receiptText }, b, null, { schemaValidated: true });
  assert.equal(read(text).items.length, 2);
  assert.equal(read(text).serviceCharge, "2475.00");
  assert.equal(read(text).requiresReview, true);
  assert.equal(read(text.replace(".475", ".470")).items.length, 0);
  assert.equal(read(text.replace("Water", "Tea")).items.length, 0);
}
{
  const card = "Bread · 12,000\n2X 10,000\nCake .20,000\nBread 12,000\nTOTAL\n44.000\nCREDIT *44,000";
  const p = singleReadReceiptPreview(card, "IDR");
  assert.deepEqual(
    p.items.map((i) => i.amount),
    ["12000.00", "20000.00", "12000.00"],
  );
  assert.equal(p.items[1].quantity, 2);
  const inclusive =
    "2X Tea @22,000 44,000\n25%\n1X Coffee @25,000 25,000\nPB1: 6,272\nSubtotal: 62,727\nTotal: 69,000\nCash: 100,000\nCHANGE: 31,000";
  const q = singleReadReceiptPreview(inclusive, "IDR");
  assert.equal(q.requiresReview, true);
  assert.deepEqual(
    editableReceiptItems(q).map((i) => i.amount),
    ["44000.00", "25000.00"],
  );
}
{
  const text =
    "1 Tea 18.182\n*Sugar 100%\nCoffee 20.909\nSubtotal 39:091\nPAJAK 10% 3.909\n2 Total 43.000\nTendered 50.000\nKembali 7.000";
  const p = singleReadReceiptPreview(text, "IDR");
  assert.equal(p.total, "43000.00");
  assert.deepEqual(
    p.items.map((i) => i.description),
    ["Tea", "Coffee"],
  );
  assert.equal(p.requiresReview, true);
}

{
  const phone = singleReadReceiptPreview(
    "Green Cafe\nCoffee 8.00\nTea 3.00\nSubtotal 11.00\nTotal 11.00",
    "PHP",
  );
  const server = { ...phone, merchantName: "Green Cafe", items: [] };
  assert.equal(recoverDeviceItems(server, { ...phone, merchantName: "Another Cafe" }), server);
  const empty = { ...server, merchantName: null, total: null, receiptText: "" };
  const fallback = recoverDeviceItems(empty, phone);
  assert.equal(fallback.total, phone.total);
  assert.equal(fallback.deviceItemEvidence, phone.receiptText);
  assert.equal(fallback.requiresReview, true);
  assert.equal(recoverDeviceItems({ ...empty, receiptText: "VOID" }, phone).total, null);
  const partial = {...server,items:phone.items.slice(0,1)};
  const recovered = recoverDeviceItems(partial,phone);
  assert.deepEqual(recovered.items,phone.items);
  assert.equal(recovered.itemAmountsNeedReview,true);
  const unrelated = {...partial,items:[{...phone.items[0],description:"Other drink"}]};
  assert.equal(recoverDeviceItems(unrelated,phone),unrelated);
  const duplicate = {...partial,items:[phone.items[0],phone.items[0]]};
  const longer = {...phone,items:[...phone.items,{...phone.items[1],description:"Juice"}]};
  assert.equal(recoverDeviceItems(duplicate,longer),duplicate);
  const result = recoverDeviceItems(server, phone);
  assert.equal(result.items.length, 2);
  assert.equal(result.requiresReview, true);
  assert.equal(result.deviceItemEvidence, phone.receiptText);
  for (const changed of [{ currency: "USD" }, { total: "13.00" }, { tax: "1.00" }, { receiptText: "VOID" }]) {
    const other = { ...server, ...changed };
    assert.equal(recoverDeviceItems(other, phone), other);
  }
}
import { recoverWrappedDescriptions } from "../lib/device-receipt";
{
  const p = singleReadReceiptPreview("Tea 8.00\nCake 3.00\nTotal 11.00", "PHP");
  const lines: OpticalTextLine[] = [
    { text: "Tea", box: [0.1, 0.1, 0.2, 0.14] },
    { text: "1", box: [0.5, 0.1, 0.51, 0.14] },
    { text: "8.00", box: [0.7, 0.1, 0.8, 0.14] },
    { text: "Jasmine", confidence: 0.9, box: [0.1, 0.15, 0.3, 0.19] },
    { text: "Cake", box: [0.1, 0.2, 0.2, 0.24] },
  ];
  assert.equal(recoverWrappedDescriptions(p, lines).items[0].description, "Tea Jasmine");
  assert.equal(recoverWrappedDescriptions(p, [...lines, { text: "2.00", box: [0.7, 0.15, 0.8, 0.19] }]), p);
  assert.equal(
    recoverWrappedDescriptions(
      p,
      lines.map((l) => (l.text === "Jasmine" ? { ...l, text: "Service" } : l)),
    ),
    p,
  );
}

{
  const text = "Green Tea 12.000\nCake 2024 8,000\nSubtotal 20,000\nPB1 (10%) 2.000\nDine In Total 22,000\nCash Rp.22,000";
  const p = singleReadReceiptPreview(text, "IDR");
  assert.equal(p.total, "22000.00");
  assert.deepEqual(p.items.map(i => i.description), ["Green Tea", "Cake 2024"]);
  assert.equal(p.requiresReview, true);
  for (const bad of [text.replace("10%", "5%"), text.replace("Rp.22", "Rp.23"), text.replace("Green Tea", "Serial")]) {
    assert.equal(countedTaxTable(bad), null);
  }
}

{
  const text = "1 6,364\nSparkling Water\nSub Total 6,364\nP.Rest 10 636\n7,000\nTotal\nCash 7,000\n1 Items,";
  const p = singleReadReceiptPreview(text, "IDR");
  assert.equal(p.total, "7000.00");
  assert.equal(p.items[0]?.description, "Sparkling Water");
  assert.equal(p.tax, "636.00");
  assert.equal(p.requiresReview, true);
  assert.equal(countedTaxTable(text.replace("1 Items", "2 Items")), null);
  assert.equal(countedTaxTable(text.replace("Cash 7", "Cash 8")), null);
}

import { printedProductBelowCode } from "../lib/receipt-backup-preview";
{
  const text = "AB123456 100.00 100.00\nCD00009\nBlue Shoes, 4\nGross Total 100.00";
  assert.equal(printedProductBelowCode(text, "AB123456", "100.00"), "Blue Shoes, 4");
  for (const bad of [
    text + "\n" + text,
    text.replace("Blue Shoes", "Customer Name"),
    text.replace("Total 100", "Total 200"),
  ]) {
    assert.equal(printedProductBelowCode(bad, "AB123456", "100.00"), null);
  }
}

import { settledWholeRegister } from "../lib/receipt-printed-table";
{
  const text =
    "2 Lemon Tea 18.000\n1 Rice 12 000\nSubtotal 30 000\nService Charge 1 500\nPajak Rest 10 3 150\n3 Total 34.650";
  assert.equal(singleReadReceiptPreview(text, "IDR").total, "34650.00");
  assert.equal(settledWholeRegister(text)?.total, "34650.00");
  assert.equal(settledWholeRegister(text.replace("3 Total", "2 Total")), null);
  assert.equal(settledWholeRegister(text.replace("18.000", "19.000")), null);
  assert.equal(settledWholeRegister(text + "\nCash 40 000"), null);
  const cash = singleReadReceiptPreview("1 Lunch 25 000\n1 Total 25.000\nCash 25 000", "IDR");
  assert.equal(cash.total, "25000.00");
  assert.equal(cash.items[0]?.description, "Lunch");
  assert.equal(cash.requiresReview, true);
}

import { joinedReceiptWord } from "../lib/receipt-word-wrap";
{
  const box = (text: string, x: number, y: number) => ({
    text,
    confidence: 0.99,
    box: [x, y, x + 0.06, y + 0.03] as [number, number, number, number],
  });
  const lines = [
    box("Green Lemona", 0.1, 0.1),
    box("d", 0.1, 0.14),
    box("2", 0.1, 0.17),
    box("12.000", 0.3, 0.17),
    box("24.000", 0.6, 0.17),
  ];
  assert.equal(joinedReceiptWord("Green Lemona", "24000.00", "IDR", lines), "Green Lemonad");
  assert.equal(joinedReceiptWord("Green Lemona", "24001.00", "IDR", lines), null);
  assert.equal(joinedReceiptWord("Green Lemona", "24000.00", "IDR", [...lines, box("x", 0.4, 0.14)]), null);
}
{
  const base = {
    ...local,
    currency: "IDR",
    currencyMentions: ["IDR"],
    currencyWarning: null,
    subtotal: null,
    total: null,
    discount: null,
    tax: null,
    serviceCharge: null,
    tip: null,
    rounding: null,
  };
  const text = "Tea 20.000\nSubtotal 20.000\nDisc -5.000\nSubtotal 15.000\nTax 1.500\nTOTAL 16. 500";
  const data = {
    currency: "IDR",
    confidence_score: 95,
    subtotal: 15000,
    discount: 5000,
    tax: 1500,
    total: 16500,
    line_items: [{ description: "Tea", amount: 20000 }],
  };
  const read = (receiptText: string) =>
    mergeReceiptBackup({ ...base, receiptText }, data, null, { schemaValidated: true });
  assert.equal(read(text).total, "16500.00");
  assert.equal(read(text).requiresReview, true);
  assert.notEqual(read(text.replace("Disc -5", "Disc -4")).subtotal, "20000.00");
  const grouped = mergeReceiptBackup(
    { ...base, receiptText: "Tea 20.000\nTotal. 20.000\nCash 20.000" },
    {
      currency: "IDR",
      confidence_score: 95,
      total: 20,
      subtotal: 20,
      line_items: [{ description: "Tea", amount: 20 }],
    },
    null,
    { schemaValidated: true },
  );
  assert.equal(grouped.total, "20000.00");
  assert.equal(grouped.items[0]?.amount, "20000.00");
}

import { countedSettlement, groupedChargeSummary as checkedCharges } from "../lib/receipt-printed-table";
{
  const text =
    "1.2 Lunch Box 2 10.000 120.000\nI Tea 5.000\nItm:2 Total 125.000\nQty: 13\nTunai 150.000\nKembali 25.000";
  const p = singleReadReceiptPreview(text, "IDR");
  assert.equal(p.total, "125000.00");
  assert.equal(p.items[0]?.description, "Lunch Box 2");
  assert.equal(p.requiresReview, true);
  for (const bad of [
    text.replace("13", "14"),
    text.replace("10.000", "11.000"),
    text.replace("25.000\nQty", "26.000\nQty"),
    text.replace("Itm:2", "Itm:3"),
  ])
    assert.equal(countedSettlement(bad), null);
  assert.equal(checkedCharges("Subtotal 1,000,000\nTax 100,000\nDue 1 100 000")?.total, "1100000.00");
}

// The last three digits alone are not a fee. Require both rates and the
// printed settlement before recovering a separated thousands group.
{
  const text =
    "Garden Cafe\n1 Lunch 120.000\n1 Tea 30.000\nSubtotal 150.000\nService Charge 10 15 000\nTax 10 16.500\nTotal 181.500";
  const data = {
    currency: "IDR",
    confidence_score: 94,
    subtotal: 150000,
    service_charge: 15000,
    tax: 16500,
    total: 181500,
    merchant_raw: "Garden Cafe",
    line_items: [
      { description: "Lunch", amount: 120000 },
      { description: "Tea", amount: 30000 },
    ],
  };
  const read = (receiptText: string) =>
    mergeReceiptBackup(
      {
        ...local,
        receiptText,
        currency: "IDR",
        currencyMentions: ["IDR"],
        currencyWarning: null,
        subtotal: "150.00",
        total: null,
        discount: null,
        tax: null,
        serviceCharge: "0.00",
        tip: null,
        rounding: null,
      },
      data,
      null,
      { schemaValidated: true },
    );
  assert.equal(read(text).serviceCharge, "15000.00");
  assert.equal(read(text).requiresReview, true);
  for (const bad of [
    text.replace("Charge 10", "Charge 12"),
    text.replace("Tax 10", "Tax 11"),
    text + "\nVOID",
  ])
    assert.notEqual(read(bad).serviceCharge, "15000.00");
}

{
  const text =
    "Tea House\nBlack Tea\nLess Ice\n@25.000 25.000\nSUB-TOTAL 25.000\nGRANDTOTAL 25.000\nCash 30.000\nChange 5.000";
  const p = singleReadReceiptPreview(text, "IDR");
  assert.equal(p.total, "25000.00");
  assert.equal(p.items[0]?.description, "Black Tea");
  assert.equal(p.requiresReview, true);
  assert.equal(
    singleReadReceiptPreview(text.replace("Change 5", "Change 4"), "IDR").items.some(
      (item) => item.description === "Black Tea" && item.amount === "25000.00",
    ),
    false,
  );
}

{
  const text =
    "1 Tea 8,000\n1 Soup 9,000\nITEM:2 SUBTOTAL. 17,000\nPCS 2 DUE 17,000\nCASH 20,000\nCHANGE 3,000";
  const p = singleReadReceiptPreview(text, "IDR");
  assert.deepEqual(
    p.items.map((i) => i.description),
    ["Tea", "Soup"],
  );
  assert.equal(countedSettlement(text.replace("DUE 17", "DUE 18")), null);
  assert.equal(countedSettlement(text.replace("PCS 2", "PCS 3")), null);
  const slip =
    "Garden Cafe\nBlack Tea\n@25.000 25.000\nSubtotal 25.000\nTotal 25.000\nCash 30.000\nChange 5.000";
  const review = { ...singleReadReceiptPreview(slip, "IDR"), merchantName: "Garden Cafe" };
  assert.equal(needsReceiptPhotoBackup(review), false);
  assert.equal(needsReceiptPhotoBackup({ ...review, merchantName: null }), true);
  assert.equal(needsReceiptPhotoBackup({ ...review, total: "26000.00" }), true);
}

{
  const text =
    "Tea 1 20.000 20.000\nTotal 20.000\nTax 10.00 % 2.000\nGrand Tota. 22.000\nCash 25.000\nChange 3.000";
  const read = (receiptText: string) =>
    mergeReceiptBackup(
      {
        ...local,
        receiptText,
        currency: "IDR",
        currencyWarning: null,
        currencyMentions: ["IDR"],
        subtotal: null,
        total: "20000.00",
        tax: null,
        discount: null,
        rounding: null,
        serviceCharge: null,
        tip: null,
        itemAmountsNeedReview: true,
      },
      {
        currency: "IDR",
        confidence_score: 90,
        total: 22000,
        subtotal: 20000,
        tax: 2000,
        line_items: [{ description: "Tea", amount: 20000 }],
      },
      null,
      { schemaValidated: true },
    );
  assert.equal(read(text).total, "22000.00");
  assert.equal(read(text).requiresReview, true);
  assert.equal(read(text).items[0]?.description, "Tea");
  for (const bad of [text.replace("Change 3", "Change 4"), text.replace("10.00", "12.00"), text + "\nVOID"])
    assert.notEqual(read(bad).total, "22000.00");
}

import { printedExtensionLabel } from "../lib/receipt-word-wrap";
{
  const row = "2 7 Spice 12.000 24.000";
  const item = { description: "2 7 Spice", quantity: 2, amount: "24000.00" };
  assert.equal(printedExtensionLabel(row, item), "7 Spice");
  assert.equal(printedExtensionLabel(row + "\n" + row, item), null);
  assert.equal(printedExtensionLabel(row.replace("12.", "13."), item), null);
  assert.equal(printedExtensionLabel(row, { ...item, quantity: 1 }), null);
  assert.equal(
    printedExtensionLabel("2X Vanilla @12.000 24.000", { ...item, description: "VaniIla" }),
    "Vanilla",
  );
}

import { pairedTaxRegister } from "../lib/receipt-printed-table";
import { isPricedItemTitle as pricedTitle } from "../../shared/split-bill-experience";
{
  const text =
    "2X 12,000\nLunch ·24,000\n2X 3,000\nTea . 6,000\nTA1 30,000\nTX1 ·3,000\nTL 33 000\nCASH 40,000\nCG ·7,000";
  const p = singleReadReceiptPreview(text, "IDR");
  assert.deepEqual(
    p.items.map((i) => i.description),
    ["Lunch", "Tea"],
  );
  assert.equal(p.total, "33000.00");
  assert.equal(p.requiresReview, true);
  for (const bad of [text.replace("TX1", "TX2"), text.replace("CG ·7", "CG ·8"), text.replace("2X", "3X")])
    assert.equal(pairedTaxRegister(bad), null);
  assert.equal(pricedTitle("2 Lunch 12.000 24.000", p.items), true);
  assert.equal(pricedTitle("2 Lunch 13.000 24.000", p.items), false);
}

{
  const card = "2 50.000\nLunch 100.000\nSUBTOTAL 100.000\nTAX10% 10.000\nSUBTOTAL 110.000\nCREDITCARD\n110.000\nQUANTITY 2";
  const cash = "1 Lunch 100,00\nSubtotal: 100,000\nPB1: 10,000\nTotal: 110,00\nCash 110,000";
  const read = (receiptText: string, subtotal: string) => mergeReceiptBackup({
    ...local, receiptText, merchantName:"1 Lunch", currency:"IDR", currencyMentions:["IDR"],
    currencyWarning:null, subtotal,total:null, tax:null, discount:null, rounding:null, tip:null,serviceCharge:null,
  }, {currency:"IDR",confidence_score:95,subtotal:100000,tax:10000,total:110000,
    line_items:[{description:"Lunch",amount:100000,quantity:receiptText.startsWith("2 ") ? 2 : 1}]},
    null,{schemaValidated:true});
  assert.equal(read(card,"110.00").total,"110000.00");
  assert.equal(read(cash,"1000.00").merchantName,null);
  assert.equal(read(cash,"1000.00").total,"110000.00");
  assert.equal(read(cash,"1000.00").itemAmountsNeedReview,true);
  assert.notEqual(read(card.replace("10%","15%"),"110.00").total,"110000.00");
  assert.notEqual(read(cash.replace("Cash 110","Cash 120"),"1000.00").total,"110000.00");
}

{
  const base = {
    ...local,
    currency: "IDR",
    currencyMentions: ["IDR"],
    currencyWarning: null,
    total: null,
    subtotal: null,
    tax: null,
    tip: null,
    discount: null,
    serviceCharge: null,
    rounding: null,
  };
  const read = (receiptText: string) =>
    mergeReceiptBackup(
      { ...base, receiptText },
      {
        currency: "IDR",
        subtotal: 20000,
        total: 22000,
        tax: 1000,
        confidence_score: 90,
        line_items: [{ description: "Lunch", amount: 20000 }],
      },
      null,
      { schemaValidated: true },
    );
  const text = "Lunch 20,000\nTotal 22,000\nTotal Items 1 Total Qty 1";
  assert.equal(read(text).total, "22000.00");
  assert.equal(read(text).itemAmountsNeedReview, true);
  assert.equal(read(text + "\nTotal 21,000").total, null);
  assert.equal(read(text + " 21,000").total, null);
  const labelled = (receiptText: string) =>
    mergeReceiptBackup(
      { ...base, subtotal: "200.00", receiptText },
      {
        currency: "IDR",
        subtotal: 20000,
        total: 22000,
        tax: 2000,
        confidence_score: 94,
        line_items: [{ description: "Lunch", amount: 20000 }],
      },
      null,
      { schemaValidated: true },
    );
  const takeout =
    "Lunch 20,000\nSubtotal. 20,000\nPB1-Tax Tax 2,000\nTake Away Total. 22,000\nWalletPay 22,000";
  assert.equal(labelled(takeout).total, "22000.00");
  assert.equal(labelled(takeout).requiresReview, true);
  assert.notEqual(labelled(takeout.replace("WalletPay 22", "WalletPay 23")).total, "22000.00");
}

import { stockCodeRegister } from "../lib/receipt-printed-table";
{
  const text = "Body Soap\n50ML ST512345\n20,000\nHand Cream ST512346\n30,000\nQty: 2 Amount: 50,000";
  const p = singleReadReceiptPreview(text, "IDR");
  assert.equal(p.total, "50000.00");
  assert.deepEqual(
    p.items.map((i) => i.description),
    ["Body Soap 50ML", "Hand Cream"],
  );
  assert.equal(p.requiresReview, true);
  assert.ok(p.receiptText.includes("ST512345"));
  for (const bad of [
    text.replace("Qty: 2", "Qty: 3"),
    text.replace("50,000", "60,000"),
    text.replace("ST512346", "XX512346"),
  ])
    assert.equal(stockCodeRegister(bad), null);
}

import { pricedCodeRegister } from "../lib/receipt-printed-table";
{
  const text =
    "2\nAB2045 2 150.00 300.00\nBlue Water Bottle\nCD2190 1 25.00 25.00\nPaper Stiickers\nGross Total 325.00\nNet Total 325.00";
  const table = pricedCodeRegister(text)?.table;
  assert.ok(table);
  assert.deepEqual(
    table.items.map((i) => i.description),
    ["Blue Water Bottle", "Paper Stiickers"],
  );
  for (const bad of [text.replace("2 150", "3 150"), text.replace("Net Total 325", "Net Total 320")])
    assert.equal(pricedCodeRegister(bad), null);
  const localRead = {
    ...local,
    ...table,
    receiptText: text,
    currency: "IDR",
    currencyWarning: null,
    currencyMentions: ["IDR"],
    tax: null,
    serviceCharge: null,
    tip: null,
    discount: null,
    rounding: null,
    itemAmountsNeedReview: true,
  };
  const read = (code: string) =>
    mergeReceiptBackup(
      localRead,
      {
        currency: "IDR",
        confidence_score: 95,
        subtotal: 325,
        total: 325,
        line_items: [
          { description: "AB2045", amount: 300 },
          { description: "Blue Water Bottle", amount: null },
          { description: code, amount: 25 },
          { description: "Paper Stickers", amount: null },
        ],
      },
      null,
      { schemaValidated: true },
    );
  assert.equal(read("CD2190").items[1].description, "Paper Stickers");
  assert.equal(read("WRONG").items[1].description, "Paper Stiickers");
  assert.equal(localRead.items[1].description, "Paper Stiickers");
}

{
  const text =
    "Tea 12.000\nLunch 18.000\nTOTAL 30.000\nTAX 10% 3.000\nGRAND TOTAL 33.000\nCASH 40.000\nCHANGE 7×200";
  const read = (receiptText: string) =>
    mergeReceiptBackup(
      {
        ...local,
        receiptText,
        currency: "IDR",
        currencyWarning: null,
        currencyMentions: ["IDR"],
        subtotal: null,
        total: "30000.00",
        tax: null,
        discount: null,
        serviceCharge: null,
        tip: null,
        rounding: null,
      },
      {
        currency: "IDR",
        confidence_score: 90,
        subtotal: 30000,
        total: 33000,
        tax: 3000,
        line_items: [
          { description: "Tea", amount: 12000 },
          { description: "Lunch", amount: 18000 },
        ],
      },
      null,
      { schemaValidated: true },
    );
  assert.equal(read(text).total, "33000.00");
  assert.equal(read(text).itemAmountsNeedReview, true);
  assert.notEqual(read(text.replace("12.000", "13.000")).total, "33000.00");
  assert.notEqual(read(text.replace("7×200", "7.200")).total, "33000.00");
}

{
  const read = (second:number, label="Toast") => mergeReceiptBackup(
    {...local, receiptText:"Tea 35\nToast 55\nService Charge 10\nTOTAL 100",
      currency:"PHP", currencyMentions:["PHP"], currencyWarning:null, total:"100.00",
      subtotal:null, tax:null, tip:null, rounding:null, discount:null, serviceCharge:"10.00",
      items:[{description:"Tea",amount:"35.00",quantity:1,unitPrice:null}],itemAmountsNeedReview:false},
    {currency:"PHP",total:100,confidence_score:91,line_items:[
      {description:"Tea",amount:35},{description:label,amount:second}]},
    null,{schemaValidated:true});
  assert.deepEqual(read(55).items.map(i=>i.description),["Tea","Toast"]);
  assert.equal(read(55).subtotal,null);
  assert.equal(read(55).itemAmountsNeedReview,true);
  assert.equal(read(54).items.length,1);
  assert.equal(read(55,"GCASH_HT").items.length,1);
}

{
  const read = (text:string, validated=true) => mergeReceiptBackup(
    {...local,receiptText:text,currency:"PHP",currencyMentions:["PHP"],currencyWarning:null,
      total:null,subtotal:"990.00",serviceCharge:null,tax:null,tip:null,discount:null,rounding:null,items:[]},
    {currency:"PHP",total:1120.25,subtotal:1000,confidence_score:90},null,{schemaValidated:validated});
  const due="TOTAL AMOUNT ₱1,120.25";
  assert.equal(read(due).total,"1120.25");
  assert.equal(read(due).itemAmountsNeedReview,true);
  assert.equal(read(due).requiresReview,true);
  assert.equal(read(due).subtotal,"990.00");
  for (const other of [due+"\nTOTAL PHP 99.00",due+"\nVOID",due+"\nUSD 19",due.replace(".25",".26"),"GCASH ₱1,120.25"])
    assert.equal(read(other).total,null);
  assert.equal(read(due,false).total,null);
}

{
  const read=(unit:number,label="Tart")=>mergeReceiptBackup(
    {...local,receiptText:"2 Pcs "+label+" 60.00\nTOTAL 60.00",currency:"PHP",currencyMentions:["PHP"],
      total:"60.00",subtotal:"60.00",tax:null,tip:null,rounding:null,discount:null,serviceCharge:null,
      itemAmountsNeedReview:false,items:[{description:"2 Pcs "+label,amount:"60.00"}]},
    {total:60,subtotal:60,confidence_score:90,line_items:[{description:label,quantity:2,unit_price:unit,
      amount:60,confidence_score:92,parser_evidence:{source_text:"2 Pcs "+label+" 60.00"}}]},
    null,{schemaValidated:true});
  assert.equal(read(30).items[0].description,"Tart");
  assert.equal(read(30).items[0].quantity,2);
  assert.equal(read(30).itemAmountsNeedReview,true);
  assert.equal(read(31).items[0].description,"2 Pcs Tart");
  assert.equal(read(30,"Gift Set").items[0].description,"2 Pcs Gift Set");
}

{
  const read=(ambiguous:boolean)=>{
    const opticalLines:OpticalTextLine[]=["Subtotal","Service","Tax","100.00","5.00","10.50"].map((text,i)=>{
      const x=i<3?.1:.65,y=.4+(i%3)*.06-(i<3?0:.025);
      return {text,box:[x,y,x+.15,y+.05],confidence:.98,alternatives:[]};
    });
    if(ambiguous)opticalLines.push(opticalLines[4]);
    const receiptText=encodeLocalReceiptOcr({text:opticalLines.map(l=>l.text).join("\n"),opticalLines});
    return mergeReceiptBackup({...local,receiptText,currency:"PHP",currencyMentions:["PHP"],subtotal:"100.00",
      total:"115.50",serviceCharge:null,tax:null,tip:null,discount:null,rounding:null,items:[]},
      {subtotal:100,total:115.5,service_charge:10.5,tax:5,confidence_score:94},null,{schemaValidated:true});
  };
  assert.equal(read(false).serviceCharge,"5.00");
  assert.equal(read(false).tax,"10.50");
  assert.equal(read(false).itemAmountsNeedReview,true);
  assert.equal(read(true).serviceCharge,"10.50");
}

{
  const text="Tea 15 000\nBread 5 000\nNet Total 20.000\nTax 10% 2.000\n2 Total 22.000\nCash 22.000";
  const read=(receiptText:string)=>mergeReceiptBackup(
    {...local,receiptText,currency:"IDR",currencyWarning:null,currencyMentions:[],total:null,subtotal:"100.00",
      tax:null,serviceCharge:null,discount:null,tip:null,rounding:null,items:[]},
    {currency:"IDR",subtotal:20000,tax:2000,total:22000,confidence_score:90,
      line_items:[{description:"Tea",amount:15000},{description:"Bread",amount:5000}]},null,{schemaValidated:true});
  assert.equal(read(text).total,"22000.00");
  assert.equal(read(text).items.length,2);
  assert.equal(read(text).itemAmountsNeedReview,true);
  for(const bad of [text.replace("Cash 22","Cash 21"),text.replace("15 000","14 000"),text.replace("10%","12%")])
    assert.equal(read(bad).total,null);
}

{
  const text="Tea 15.000\nBread 5.000\nSubtotal 20.000\nTax 10% 2.000\nTotal 22.000";
  const read=(receiptText:string)=>mergeReceiptBackup(
    {...local,receiptText,currency:"IDR",currencyWarning:null,currencyMentions:[],total:null,subtotal:"200.00",
      tax:null,serviceCharge:null,discount:null,tip:null,rounding:null,items:[]},
    {currency:"IDR",subtotal:20000,tax:2000,total:22000,confidence_score:75,
      line_items:[{description:"Tea",amount:15000},{description:"Bread",amount:5000}]},null,{schemaValidated:true});
  assert.equal(read(text).total,"22000.00");
  assert.equal(read(text).itemAmountsNeedReview,true);
  for(const bad of [text.replace("Tea 15","Tea 14"),text+"\nTotal 23.000",text+"\nTax 12% 2400",text.replace("10%","12%")])
    assert.equal(read(bad).total,null);
}

{
  const text="HILL CAFE\nSALES INVOICE\nDate: 2026-10-01\nItem Amount\nTea 110.25\nToast 90.75\nSubtotal 201.00\nService Charge 20.10\nTOTAL PHP 221.10\nCard 221.10";
  const read=(s:string)=>singleReadReceiptPreview(s,"PHP");
  for(const method of ["Cash","Card","Debit Card"]) {
    const result=read(text.replace("Card",method));
    assert.equal(result.total,"221.10");
    assert.equal(result.requiresReview,true);
    assert.equal(result.itemAmountsNeedReview,true);
  }
  for(const bad of [text+"\nCash 221.10",text+"\nDeclined",text.replace("Card 221","Card 220"),
    text.replace("Toast 90","Toast 91"),text+"\nUnpaid",text+"\nTotal PHP 222.00"])
    assert.equal(read(bad).total,null);
}

{
  const receiptText="Tea 1 10,000\nRoasted 1 20,000\nEggplant\nSubtotal 30,000\nTotal 30,000";
  const read=(text:string,suffix="Eggplant")=>mergeReceiptBackup(
    {...local,receiptText:text,currency:"IDR",currencyWarning:null,currencyMentions:[],total:"30000.00",subtotal:"30000.00",
      tax:null,serviceCharge:null,discount:null,tip:null,rounding:null,items:[]},
    {currency:"IDR",subtotal:30000,total:30000,confidence_score:95,
      line_items:[{description:"Tea",quantity:1,amount:10000},{description:"Roasted",quantity:1,amount:20000},
        {description:suffix,amount:null,confidence_score:90,parser_evidence:{source_text:suffix}}]},null,{schemaValidated:true});
  assert.equal(read(receiptText).items[1].description,"Roasted Eggplant");
  assert.equal(read(receiptText).itemAmountsNeedReview,true);
  assert.equal(read(receiptText.replace("Eggplant","Payment"),"Payment").items[1].description,"Roasted");
  assert.equal(read(receiptText,"Another").items[1].description,"Roasted");
}

{
  // The visual reader fabricated a second purchase from the subtotal.
  // Preserve the printed payable without assigning the difference.
  const read=(quote:string)=>mergeReceiptBackup(
    {...local,receiptText:"Juice 19.995\nSubtotal 20.000\nTax 10% 2.000\nTotal 22.000",
      currency:"IDR",currencyWarning:null,currencyMentions:[],total:null,subtotal:"200.00",
      tax:null,serviceCharge:null,discount:null,tip:null,rounding:null,items:[]},
    {currency:"IDR",subtotal:20000,tax:2000,total:22000,confidence_score:90,
      line_items:[{description:"Juice",amount:19995,quantity:1,unit_price:19995},
        {description:"Juice",amount:5,confidence_score:40,parser_evidence:{source_text:quote}}]},null,{schemaValidated:true});
  const result=read('"Subtotal 20.000"');
  assert.equal(result.total,"22000.00");
  assert.deepEqual(result.items,[]);
  assert.deepEqual(result.reviewOnlyItems,[{description:"Juice",amount:"19995.00"}]);
  assert.equal(result.itemAmountsNeedReview,true);
  assert.equal(read("Juice 5").total,null);
}

import {
  trailingCountCardTable,
  ungroupedCashExtension,
  pairedCashEvidence,
} from "../lib/receipt-printed-table";
import { corroboratedMenuSpelling } from "../lib/receipt-word-wrap";
{
  const card =
    "Tea 2 20.000\nToast 1 10.000\nSubtotal 30.000\nPPN 10% (10%) 3.000\nTotal 33.000\nKartu 33.000\nKembali 0";
  assert.deepEqual(
    trailingCountCardTable(card)?.items.map((i) => [i.description, i.quantity]),
    [
      ["Tea", 2],
      ["Toast", 1],
    ],
  );
  for (const bad of [
    card.replace("(10%)", "(11%)"),
    card.replace("Tea 2", "Tea 3"),
    card + "\nRefund",
    card.replace("Kartu 33", "Kartu 32"),
  ])
    assert.equal(trailingCountCardTable(bad), null);
  const cash = "Tea 2 15000 30000\nSub Total 30000\nTunai 30000\nKembalian";
  assert.equal(ungroupedCashExtension(cash)?.total, "30000.00");
  assert.equal(ungroupedCashExtension(cash + " 100"), null);
  assert.equal(ungroupedCashExtension(cash.replace("15000", "16000")), null);
  const phone = "Cake\n18,000 8,000\nTea\n19,000 9,000\nTOTAL 17,000\nCASH 20,000\nCHANGE 3,000";
  const server = "Cake\n8,000 8,000\nTea\n9,000 9,000\nCASH 20,000\nCHANGE 3,000";
  assert.equal(pairedCashEvidence(phone, server)?.items.length, 2);
  for (const bad of [
    server.replace("Cake", "Bread"),
    server + "\nTotal 18,000",
    server + "\nChange 4,000",
    server.replace("8,000", "7,000"),
  ])
    assert.equal(pairedCashEvidence(phone, bad), null);
  const lines = [
    { text: "Tea Small", confidence: 0.95, box: [0, 0, 1, 1] as [number, number, number, number] },
  ];
  assert.equal(corroboratedMenuSpelling("Tea Smal1", "12000.00", "Tea Small\n12.000", lines), "Tea Small");
  assert.equal(corroboratedMenuSpelling("Tea Smal1", "12000.00", "Tea Small 12.000", lines), "Tea Small");
  assert.equal(corroboratedMenuSpelling("Tea Smal1", "12000.00", "Tea Small 13.000", lines), null);
  assert.equal(corroboratedMenuSpelling("Tea Smal1", "13000.00", "Tea Small\n12.000", lines), null);
  assert.equal(corroboratedMenuSpelling("Tea Smal1", "12000.00", "Tea Small\n12.000", []), null);
}

import { crossCheckRegister } from "../lib/receipt-register-crosscheck";
{
  const cash =
    "Onion Soup\n12345678 2.000x 15000 30,000\nIced Tea\n22345678 2.000x 10000 20,000\nTotal 5.0,000\nCash 60,000\nChange 10,000";
  const visual = {
    total: 50000,
    confidence_score: 80,
    merchant_raw: "Onion Soup",
    line_items: [
      { description: "12345678 2.000x", amount: 30000, unit_price: 15000, quantity: 2 },
      { description: "Iced Tea", amount: 19800, unit_price: 9900, quantity: 2 },
    ],
  };
  const result = crossCheckRegister(cash, visual);
  assert.equal(result?.merchant_raw, null);
  assert.equal((result?.line_items as { amount: number }[])[1].amount, 20000);
  assert.equal(visual.line_items[1].amount, 19800);
  for (const bad of [cash.replace("10,000", "11,000"), cash.replace("15000", "14900"), cash + "\nRefund"])
    assert.equal(crossCheckRegister(bad, visual), null);
  const card =
    "1 Toast 40,000\n1 Coffee 60,000\nSubtotal 100.000\nDisc 10% 10,000\nSC 5% 4,500\nPB1 10% 10,450\nTotal 04950\nBank Card 104,950";
  const bill = {
    total: 104950,
    subtotal: 100000,
    tax: 10405,
    discount: 10000,
    service_charge: 4500,
    confidence_score: 92,
    line_items: [
      { description: "Toast", amount: 40000, quantity: 1 },
      { description: "Coffee", amount: 60000, quantity: 1 },
    ],
  };
  assert.equal(crossCheckRegister(card, bill)?.tax, 10450);
  for (const bad of [
    card.replace("104,950", "103,950"),
    card.replace("5%", "6%"),
    card.replace("10,450", "10,440"),
    card + "\nVoid",
  ])
    assert.equal(crossCheckRegister(bad, bill), null);
}

import { quotedStockLabel, repeatedRegisterCount } from "../lib/receipt-word-wrap";
const countedDrink = { description: "3 Lime Tea", quantity: 3, amount: "45000.00" };
const drinkRows = [{ description: "Lime Tea", amount: "45000.00" }];
const countProof = "3 Lime Tea 45,000\nTotal Item 1\nTotal Qty 3";
assert.equal(repeatedRegisterCount(countProof, countedDrink, drinkRows), "Lime Tea");
assert.equal(repeatedRegisterCount(countProof.replace("Qty 3", "Qty 1"), countedDrink, drinkRows), null);
assert.equal(quotedStockLabel("12345O Tea", "12000.00", "Tea", "123450 Tea 12,000"), "Tea");
assert.equal(quotedStockLabel("12345O Tea", "12000.00", "Tea", "123451 Tea 12,000"), null);
assert.equal(quotedStockLabel("12345O Tea", "12000.00", "Tea", "123450 Tea 15,000"), null);

const departmentsText =
  "1 Tea 20,000\n** Drinks 20,000\n1 Sandwich 30,000\n1 Rye\n** Food 30,000\nSubtotal 50,000\nService Charge 5,000\nTax\n5,500\nTotal 60,500";
const departmentsRead = {
  confidence_score: 90,
  subtotal: 50000,
  service_charge: 5000,
  tax: 5550,
  total: 60500,
  line_items: [
    { description: "Tea", amount: 20000, confidence_score: 91 },
    { description: "Sandwich", amount: 30000, confidence_score: 95 },
    { description: "Rye", amount: null },
  ],
};
assert.equal(crossCheckRegister(departmentsText, departmentsRead)?.tax, 5500);
assert.deepEqual(
  crossCheckRegister(departmentsText, departmentsRead)?.line_items,
  departmentsRead.line_items.slice(0, 2),
);
assert.equal(crossCheckRegister(departmentsText.replace("Food 30", "Food 31"), departmentsRead), null);
assert.equal(crossCheckRegister(departmentsText.replace("1 Rye", "1 Rye 2,000"), departmentsRead), null);

import { changeReferenceSubtotal } from "../lib/receipt-register-crosscheck";
const changeText = "Green Tea 15,000\nBlack Tea 25,000\nTax 4,000\nCard 44,000\nChange:0\n123456";
const teaRead = {
  currency: "IDR",
  confidence_score: 91,
  total: 44000,
  subtotal: 40000,
  tax: 4000,
  line_items: [
    { description: "Green Tea", amount: 15000, confidence_score: 94 },
    { description: "Black Tea", amount: 25000, confidence_score: 95 },
  ],
};
assert.ok(changeReferenceSubtotal(changeText, "Change:0", "1234.56", teaRead));
assert.ok(!changeReferenceSubtotal(changeText, "Change:0", "40000.00", teaRead));
assert.ok(!changeReferenceSubtotal(changeText.replace("44,000", "43,000"), "Change:0", "1234.56", teaRead));

const taxText =
  "Green Tea 15,000\nBlack Tea 25,000\nSub Total 40,000\nP.Rest 10 % 4,000\n44,000\nTotal\nCash 44,000";
const mislabeledTax = { ...teaRead, tax: null, discount: 4000 };
assert.equal(crossCheckRegister(taxText, mislabeledTax)?.tax, 4000);
assert.equal(crossCheckRegister(taxText, mislabeledTax)?.discount, null);
assert.equal(crossCheckRegister(taxText.replace("10 %", "12 %"), mislabeledTax), null);
assert.equal(crossCheckRegister(taxText.replace("P.Rest", "Discount"), mislabeledTax), null);

import { nameAboveExtension } from "../lib/receipt-word-wrap";
import { printedRupiahDiscounts as checkWrappedDiscount } from "../lib/receipt-printed-discounts";
const priceAsLabel = { description: "20,000", quantity: 2, unitPrice: "10000.00", amount: "20000.00" };
const pricedStock = "123456 Green Notebook\n2 10,000 20,000";
assert.equal(nameAboveExtension(pricedStock, priceAsLabel), "Green Notebook");
assert.equal(nameAboveExtension(pricedStock + "\n" + pricedStock, priceAsLabel), null);
assert.equal(nameAboveExtension(pricedStock.replace("10,000", "11,000"), priceAsLabel), null);
const wrappedSale =
  "4X\n09500\nSoup\n38,000\nDISC ITEM -30.000%\nAMOUNT -11,400\nSUBTOTAL 26,600\nTOTAL 26,600";
const saleRead = {
  confidence_score: 90,
  total: 26600,
  subtotal: 26600,
  line_items: [{ description: "Soup", quantity: 4, unit_price: 9500, amount: 38000 }],
};
assert.deepEqual(checkWrappedDiscount(wrappedSale, saleRead)?.parts, ["11400.00"]);
assert.equal(checkWrappedDiscount(wrappedSale.replace("09500", "09501"), saleRead), null);

import { packageSizesAsPrices } from "../lib/receipt-register-crosscheck";
const bottleText = "Tea 350 m! 10,000\nITEMS :1 10,000\nTotal 10,000\nCash 12,000 Change 2,000";
const bottleRead = {
  currency: "IDR",
  confidence_score: 90,
  subtotal: 10000,
  total: 10000,
  line_items: [{ description: "Tea 350 ml", amount: 10000 }],
};
assert.ok(packageSizesAsPrices(bottleText, [{ amount: "350.00" }], "350.00", bottleRead));
assert.ok(
  !packageSizesAsPrices(bottleText.replace("12,000", "13,000"), [{ amount: "350.00" }], "350.00", bottleRead),
);
assert.ok(!packageSizesAsPrices(bottleText, [{ amount: "300.00" }], "300.00", bottleRead));

const postalReceipt=singleReadReceiptPreview("Lunch Cafe\nLong Beach, CA 90804\nHialeah. FL 33010\nTbl 127/1 Chk 3885\n1 Coffee 3.00\n1 Long Beach, CA 5.00\nSubtotal 8.00\nTotal 8.00","USD");
assert.deepEqual(postalReceipt.items.map(i=>i.amount),["3.00","5.00"]);

const reversedSummary="Cafe Sample\nTea 10.00\n12.00\nSubtotal\n1.20\nTax\n13.20\nTotal";
const reversedRead=singleReadReceiptPreview(reversedSummary,"USD");
assert.equal(reversedRead.total,"13.20");
assert.equal(reversedRead.requiresReview,true);
assert.equal(singleReadReceiptPreview(reversedSummary.replace("1.20\nTax","1.21\nTax"),"USD").total,null);
assert.equal(singleReadReceiptPreview(reversedSummary+"\nAmount Due 30.00","USD").total,null);
const spacedDue="Cafe Sample\nTea 10.00\nTotal Tax $1.25\nAmt Due $11. 25";
assert.equal(singleReadReceiptPreview(spacedDue,"USD").total,"11.25");
assert.equal(singleReadReceiptPreview(spacedDue+"\nGrand Total $12.00","USD").total,null);

// An angled register can place the price above its label. Recover a clipped
// leading digit only when the purchase column and the tax summary agree.
function angledCheck(total: string, secondPrice = "27.00", extra = "") {
  const rows = [
    ["Harbour Cafe", ""],
    ["2 Garden Plate", "22.50"],
    ["1 Pasta", secondPrice],
    ["Sub-Total", "49.50"],
    ["Sales Tax", "2.97"],
    ["Total", total],
    ["Card", extra],
  ];
  const opticalLines: OpticalTextLine[] = [];
  for (const [index, row] of rows.entries()) {
    for (const [column, text] of row.entries()) {
      if (!text) continue;
      const x = column ? 0.75 : 0.1;
      const y = 0.1 + index * 0.09 - column * 0.025;
      opticalLines.push({
        text,
        box: [x, y, x + 0.2, y + 0.04],
        confidence: 0.95,
      });
    }
  }
  const text = rows.flat().filter(Boolean).join("\n");
  return singleReadReceiptPreview(
    encodeLocalReceiptOcr({ text, opticalLines }),
    "USD",
  );
}
const clippedCheck = angledCheck("2.47");
assert.equal(clippedCheck.total, "52.47");
assert.equal(clippedCheck.requiresReview, true);
assert.equal(clippedCheck.itemAmountsNeedReview, true);
assert.deepEqual(
  clippedCheck.items.map((item) => [item.description, item.amount]),
  [
    ["Garden Plate", "22.50"],
    ["Pasta", "27.00"],
  ],
);
assert.notEqual(angledCheck("2.47", "28.00").total, "52.47");
assert.notEqual(angledCheck("2.47", "27.00", "12.47").total, "52.47");
assert.notEqual(angledCheck("22.47").total, "52.47");

const guestCheck = [
  "Garden Cafe",
  "Guest 1",
  "Tea 4.00",
  "Guest 2",
  "Tea 4.00",
  "Subtotal",
  "Tax 8.00",
  "Total 0.80",
  "8.80",
].join("\n");
const partialCheck = {
  ...clippedCheck,
  receiptText: guestCheck,
  merchantName: "Guest 1",
  subtotal: "8.00",
  tax: null,
  total: "0.80",
  items: [],
};
const guestRead = {
  merchant_raw: "Garden Cafe",
  currency: "USD",
  confidence_score: 95,
  subtotal: 8,
  tax: 0.8,
  total: 8.8,
  line_items: [
    { description: "Tea", amount: 4 },
    { description: "Tea", amount: 4 },
  ],
};
const verifiedCheck = mergeReceiptBackup(partialCheck, guestRead, null, {
  schemaValidated: true,
});
assert.equal(verifiedCheck.total, "8.80");
assert.equal(verifiedCheck.merchantName, "Garden Cafe");
assert.equal(verifiedCheck.items.length, 2);
assert.equal(verifiedCheck.requiresReview, true);
for (const receiptText of [
  guestCheck.replace("Guest 2\nTea 4.00", "Guest 2"),
  guestCheck.replace("8.80", "9.80"),
  guestCheck + "\nTotal 18.80",
]) {
  assert.equal(
    mergeReceiptBackup({ ...partialCheck, receiptText }, guestRead, null, {
      schemaValidated: true,
    }).total,
    "0.80",
  );
}
const displacedCash =
  "Corner Market\nBread 5.50\nRice 11.50\n$17.00\nSubtotal $17.00\nTotal $20.00\nCash $3.00\nChange";
assert.equal(singleReadReceiptPreview(displacedCash, "USD").total, "17.00");
console.log(
  "PASS tilted columns, clipped totals, repeated purchases and displaced tender",
);
const shiftedTax =
  "Garden Cafe\nLunch 20.00\nAmount Due 21.40\nSubtotal\n20.00\nTax\nAmount Due 1.40\n$21 . 40";
assert.equal(
  shiftedRegisterSummary(shiftedTax.replace("Amount Due", "AmountD"), "1.40")
    ?.total,
  "21.40",
);
assert.equal(shiftedRegisterSummary(shiftedTax, "1.40"), null);
assert.equal(
  shiftedRegisterSummary(displacedCash.replace("3.00", "2.99"), "20.00"),
  null,
);
const lunchRows = [
  { description: "Roll", amount: "0.00" },
  { description: "Lunch", amount: "10.00" },
];
const lunchText =
  "Roll 0.00\nLunch 10.00\nBar Subtotal: 0.00\nFood Subtotal: 10.00\nTax 1: 0.80\nTotal 10.80";
assert.ok(corroboratesTaxTable(lunchText, lunchRows, "10.00", "0.80", "10.80"));
assert.ok(
  !corroboratesTaxTable(
    lunchText.replace("Bar Subtotal: 0", "Bar Subtotal: 5"),
    lunchRows,
    "10.00",
    "0.80",
    "10.80",
  ),
);
assert.ok(
  !corroboratesTaxTable(
    lunchText.replace("Lunch 10.00", "Lunch 7.00\nOther 10.00"),
    lunchRows,
    "10.00",
    "0.80",
    "10.80",
  ),
);
const datedGuestCheck = mergeReceiptBackup(
  {...partialCheck, billDate:null, receiptText:"17-Feb-2018\n"+guestCheck},
  {...guestRead, transaction_date:"2018-02-17"},
  null, {schemaValidated:true},
);
assert.equal(datedGuestCheck.billDate,"2018-02-17T00:00:00.000Z");

const usCheck =
  "Harbour Cafe\n15 Water Street\nAlbany, NY 12207\nDate: 4/10/16 9:08 AM\nTea 4.00\nCake 6.00\nSubtotal 10.00\nTax 0.80\nTotal 10.80";
const readCheck = (text: string) =>
  singleReadReceiptPreview(
    encodeLocalReceiptOcr({ text, opticalLines: [] }),
    "USD",
  );
assert.equal(readCheck(usCheck).billDate, "2016-04-10T00:00:00.000Z");
assert.ok(readCheck(usCheck).requiresReview);
assert.equal(
  readCheck(usCheck.replace("Albany, NY 12207", "Harbour Mall")).billDate,
  null,
);
assert.equal(readCheck(usCheck.replace("Date:", "Expiry:")).billDate, null);
const cupCheck =
  "Harbour Cafe\n1 CUP SOUP 6.00\nSub Total: 6.00\nTax 0.40\nGRAT 18 1.15\n06/10 1:39pTOTAL : 7.55";
assert.equal(readCheck(cupCheck).currency, "USD");
assert.equal(readCheck(cupCheck).serviceCharge, "1.15");
assert.equal(readCheck(cupCheck).total, "7.55");
assert.equal(readCheck("Cafe\nSoup 60.00\nTotal CUP 60.00").currency, "CUP");

const taxIncluded = readCheck(
  "Garden Cafe\nItem Price Qty Value\nTea $5.00 x2 $11.00\nCake $3.00 x1 $3.30\nItems count: 3\nSubtotal: $13.00\nSales Tax 10%: $1.30\nTotal $14.30",
);
assert.equal(taxIncluded.total, "14.30");
assert.deepEqual(
  taxIncluded.items.map((i) => i.amount),
  ["10.00", "3.00"],
);
assert.equal(readCheck("Market\n8:48RM\nTea 2.00\nTotal 2.00").currency, "USD");
assert.equal(readCheck("Market\nTea RM2.00\nTotal RM2.00").currency, "MYR");
const withFee =
  "Toast × 2 $10.00\n$5.00\nCoffee\n10% Gratuity $1.50\nSubtotal $16.50\nSales Tax $1.65\nTotal $18.15";
const feeItems = [
  { description: "Toast", amount: "10.00" },
  { description: "Coffee", amount: "5.00" },
];
assert.ok(
  corroboratesTaxTable(withFee, feeItems, "16.50", "1.65", "18.15", "1.50"),
);
assert.ok(
  !corroboratesTaxTable(
    withFee.replace("10%", "20%"),
    feeItems,
    "16.50",
    "1.65",
    "18.15",
    "1.50",
  ),
);
const takeaway =
  "Toast 10.00\nCoffee 5.00\nSub/Tt1 15.00\nTax 10% 1.50\nTO-GO 16.50\nVISA 16.50";
assert.ok(corroboratesTaxTable(takeaway, feeItems, "15.00", "1.50", "16.50"));
assert.ok(
  !corroboratesTaxTable(
    takeaway.replace("VISA 16.50", "VISA 10.50"),
    feeItems,
    "15.00",
    "1.50",
    "16.50",
  ),
);
const crossText =
  "Garden Cafe\nJanuary 30,2018\n1 Tea 4.00\n1 Cake 6.00\nSubtotal 10.00\nTax 0.80\nTotal 10.80";
const cross = {
  ...readCheck(crossText),
  merchantName: "Garden Cafe",
  receiptText: encodeLocalReceiptOcr({ text: crossText, opticalLines: [] }),
};
assert.equal(corroboratedGuestCheck(cross, cross)?.total, "10.80");
assert.ok(corroboratedGuestCheck(cross, cross)?.requiresReview);
for (const mismatch of [
  { merchantName: "Other" },
  { currency: "PHP" },
  { billDate: "2019-01-30T00:00:00.000Z" },
  {
    receiptText: encodeLocalReceiptOcr({
      text: crossText.replace("Tea 4", "Tea 3"),
      opticalLines: [],
    }),
  },
]) {
  assert.equal(corroboratedGuestCheck({ ...cross, ...mismatch }, cross), null);
}
const seats =
  "Guests 2\nSeat 1\n*** ***\nTea 4.00\nSubtotal 4.00\nTax 0.32\nTotal 4.32\nSeat 2\nCake 6.00\nSubtotal 6.00\nTax 0.48\nTotal 6.48\nSubtotal 10.00\nTax 0.80\nTotal 10.80\nBalance Due 10.80";
assert.equal(readSeatTotals(seats)?.total, "10.80");
assert.equal(readSeatTotals(seats.replace("Due 10.80", "Due 4.32")), null);
const groupedDefault = mergeReceiptBackup(
  {
    ...partialCheck,
    total: null,
    subtotal: null,
    currency: "USD",
    currencySource: "user_default",
    currencyMentions: [],
    receiptText: "Tea 175,000\nTOTAL 175, 000",
  },
  {
    currency: "IDR",
    currency_source_text: "Rp",
    confidence_score: 93,
    total: 175000,
    subtotal: 175000,
    line_items: [{ description: "Tea", amount: 175000 }],
  },
  null,
  { schemaValidated: true },
);
assert.match(groupedDefault.currencyWarning ?? "", /IDR/);
assert.ok(groupedDefault.requiresReview && groupedDefault.confidence <= 45);
const abbreviated = "Tea 1.19\nTea 1.19\nTXTL .20\nTOTL 2.58\nCASH 3.00\nCHNG .42\nMAR.19'17";
const matchesCash = (text: string) => corroboratesCashFooter(
  text, Array(2).fill({description:"Tea",amount:"1.19"}), "2.38","0.20","2.58",
);
assert.ok(matchesCash(abbreviated));
assert.ok(!matchesCash(abbreviated.replace(".42",".41")));
assert.ok(!matchesCash(abbreviated.replace("Tea","Coffee")));
assert.ok(!matchesCash(abbreviated.replace("Tea 1.19\n","")));
assert.ok(!matchesCash(abbreviated+"\nTotal 3.00"));
assert.equal(singlePrintedPurchaseDate("18:12 #5 MAR.19'17 REG1"),"2017-03-19T00:00:00.000Z");
assert.equal(singlePrintedPurchaseDate("18:12 MAR.19'17 APR.19'17"),null);
assert.equal(singlePrintedPurchaseDate("18:12 FEB.30'17"),null);

import {
  matchingPrintedBasket,
  orderedSingleUnits,
  restorePrintedDescriptions,
  singleTakeout,
  verifiedTaxBasket,
  adjustedBasket,
  combinedRegisterTax,
  corroboratedTaxCorrection,
  repeatedPayable,
} from "../lib/receipt-ordered-lines";
import { matchesDepartmentCheck } from "../lib/receipt-backup-preview";
const twinText =
  "Harbor Cafe\nJanuary 30, 2018\nTea 4.00\nCake 6.00\nSubtotal 10.00\nTax 0.80\nTotal 10.80";
const twin = {
  ...cross,
  merchantName: "Harbor Cafe",
  billDate: "2018-01-30T00:00:00.000Z",
  subtotal: "10.00",
  tax: "0.80",
  total: "10.80",
  items: feeItems.map((v, i) => ({
    description: i ? "Cake" : "Tea",
    amount: i ? "6.00" : "4.00",
  })),
  receiptText: encodeLocalReceiptOcr({ text: twinText, opticalLines: [] }),
};
assert.ok(matchingPrintedBasket(twin, { ...twin })?.requiresReview);
assert.equal(matchingPrintedBasket(twin, twin), null);
for (const patch of [
  { tax: "0.90" },
  { currency: "JPY" },
  { merchantName: "Other" },
  { billDate: null },
  { items: [...twin.items].reverse() },
  {
    receiptText: encodeLocalReceiptOcr({
      text: twinText + "\nTotal 14.00",
      opticalLines: [],
    }),
  },
])
  assert.equal(matchingPrintedBasket(twin, { ...twin, ...patch }), null);
const tilted = [
  "1 Tea",
  "1 Cake",
  "1 Coffee",
  "Subtotal",
  "Tax",
  "Total",
].flatMap((text, i) => {
  const y = 0.2 + i * 0.07;
  return [
    {
      text,
      box: [0.1, y, 0.45, y + 0.03] as [number, number, number, number],
      confidence: 0.95,
    },
    {
      text: ["4.00", "6.00", "3.00", "13.00", "1.30", "14.30"][i],
      box: [0.8, y - 0.05, 0.9, y - 0.02] as [number, number, number, number],
      confidence: 0.95,
    },
  ];
});
assert.deepEqual(
  orderedSingleUnits(tilted)?.items.map((i) => i.amount),
  ["4.00", "6.00", "3.00"],
);
assert.equal(orderedSingleUnits(tilted.slice(1)), null);
assert.equal(
  orderedSingleUnits(
    tilted.map((v, i) => (i === 1 ? { ...v, text: "4.01" } : v)),
  ),
  null,
);
const wrappedCheck = {
  ...twin,
  receiptText: "1 Tea 4.00\nNo sugar\n1 Cake 6.00\nSubtotal 10.00",
};
assert.equal(
  restorePrintedDescriptions(wrappedCheck).items[0].description,
  "Tea No sugar",
);
assert.equal(
  restorePrintedDescriptions({
    ...wrappedCheck,
    receiptText: wrappedCheck.receiptText.replace("No sugar", "Card payment"),
  }).items[0].description,
  "Tea",
);
const sizePrice = {
  ...twin,
  receiptText: "1 Tea 0.00\nMD 4.00\nCake 6.00\nSubtotal 10.00",
  items: [
    { description: "Tea", amount: "0.00" },
    { description: "MD", amount: "4.00" },
    twin.items[1],
  ],
};
assert.deepEqual(
  restorePrintedDescriptions(sizePrice).items.map((i) => [
    i.description,
    i.amount,
  ]),
  [
    ["Tea", "4.00"],
    ["Cake", "6.00"],
  ],
);
const takeout = {
  ...twin,
  total: null,
  receiptText:
    "Burger 4.00\nNO CHEESE\nCounter-Take Out\n4.00\nTax 8%\n32\nAmount Due\n$4.32",
};
assert.equal(singleTakeout(takeout).total, "4.32");
assert.equal(
  singleTakeout({
    ...takeout,
    receiptText: takeout.receiptText.replace("8%", "9%"),
  }).total,
  null,
);
const drive =
  "Tea 4.00\nCake 6.00\nTax 0.80\nDrive Thru 10.80\nETender Credit 10.80\nChange 0.00";
const verifyDrive = (s: string) =>
  verifiedTaxBasket(s, twin.items, "10.80", "0.80", null);
assert.equal(verifyDrive(drive), "10.00");
for (const damaged of [
  drive.replace("Tea", "Cola"),
  drive.replace("6.00", "4.00"),
  drive + "\nTotal 11.00",
  drive.replace("0.80\nDrive", "0.70\nDrive"),
  drive.replace("Change 0.00", "Change 2.00"),
])
  assert.equal(verifyDrive(damaged), null);
const dept =
  "Coffee 4.00\nPastry 6.00\nFood Subtotal: 10.00\nBev Subtotal: 0.00\nFood Tax: 0.80\nBev Tax: 0.00\nTotal: 10.80\nReceived: 10.80\nChange: 0.00";
const verifyDept = (s: string) =>
  matchesDepartmentCheck(
    s,
    [
      { description: "Coffee", amount: "4.00" },
      { description: "Pastry", amount: "6.00" },
    ],
    "10.00",
    "0.80",
    "10.80",
  );
assert.ok(verifyDept(dept));
assert.ok(!verifyDept(dept.replace("Received: 10.80", "Received: 9.80")));
console.log(
  "PASS independent reads, tilted columns, wrapped labels, sizes, department tax and takeout checks",
);
import { inspectBankingScreenshot } from "../lib/banking-screenshot-evidence";
const cooking =
  "Steak $28.00\nWell done\nTea $3.00\nSubtotal\n$31.00\nSale Tax\n$2.75\nTotal\nS33.75";
assert.notEqual(inspectBankingScreenshot(cooking).kind, "screen_only");
assert.equal(
  inspectBankingScreenshot("Well done!\nSubtotal\nHome\nTotal\nDone").kind,
  "screen_only",
);
assert.equal(inspectBankingScreenshot("Well done!").kind, "screen_only");
const signedText =
  "Garden Cafe\nTea 4.00\nCake 6.00\nSubtotal 10.00\nTax 0.80\nTotal 10.80\nCredit Card Auth 10.80\nVisa\n2.00\nTip\nTotal 12.80";
const signedResult = (text: string) =>
  mergeReceiptBackup(
    { ...twin, total: null, receiptText: text },
    {
      ...guestRead,
      subtotal: 10,
      tax: 0.8,
      total: 10.8,
      tip: 2,
      line_items: twin.items.map((i) => ({ ...i, amount: Number(i.amount) })),
    },
    null,
    { schemaValidated: true },
  );
assert.equal(signedResult(signedText).total, "12.80");
assert.ok(signedResult(signedText).requiresReview);
assert.notEqual(
  signedResult(signedText.replace("12.80", "14.80")).total,
  "12.80",
);
assert.equal(verifyDrive(drive.replace("Credit 10.80", "Credit 10.70")), null);
assert.equal(
  verifyDrive(drive.replace("Drive Thru", "Extra 3.00\nDrive Thru")),
  null,
);
import { receiptQuarterTurn } from "../lib/receipt-progressive.server";
const sideways = Array.from({ length: 9 }, (_, i) => ({
  text: i === 8 ? "Total" : "4.00",
  confidence: 0.98,
  box: [
    i * 0.09,
    i === 8 ? 0.65 : 0.1,
    i * 0.09 + 0.025,
    i === 8 ? 0.85 : 0.29,
  ] as [number, number, number, number],
}));
assert.equal(receiptQuarterTurn(sideways), 90);
assert.equal(
  receiptQuarterTurn(
    sideways.map((v) => ({
      ...v,
      box: [v.box[0], 1 - v.box[3], v.box[2], 1 - v.box[1]],
    })),
  ),
  270,
);
assert.equal(receiptQuarterTurn(sideways.slice(0, 8)), 0);
assert.equal(receiptQuarterTurn(tilted), 0);
const offsetPayment = ["Product","Price","Total","Grand Total","1.00","2.00","3.00","6.00","6.00"].map((text,i)=>{
  const y=i===8 ? .43 : i===1 || i>=4 ? .18 : .71;
  return {text,confidence:.9,box:[i/10,y,i/10+.02,y+.12] as [number,number,number,number]};
});
assert.equal(receiptQuarterTurn(offsetPayment),90);
assert.equal(receiptQuarterTurn(offsetPayment.map(l=>({...l,box:[l.box[0],1-l.box[3],l.box[2],1-l.box[1]]}))),270);
assert.equal(receiptQuarterTurn(offsetPayment.slice(1)),0);
assert.equal(
  verifiedTaxBasket(
    cooking,
    [
      { description: "Steak Well Done", amount: "28.00" },
      { description: "Tea", amount: "3.00" },
    ],
    "33.75",
    "2.75",
    "31.00",
  ),
  "31.00",
);

const adjustedText =
  "Cafe\nSoup 8.00\nTea 2.00\nGratuity. 1.00\nSub Total 11.00\nSales Tax 0.55\nCheck Total $ 11.55\nAdditional Tip\n20% tip is 2.00";
const readAdjusted = (text: string) =>
  adjustedBasket(
    text,
    [
      { description: "Soup", amount: "8.00" },
      { description: "Tea", amount: "2.00" },
    ],
    {
      total: "11.55",
      subtotal: "11.00",
      tax: "0.55",
      tip: "1.00",
      discount: null,
      serviceCharge: null,
    },
  );
assert.equal(readAdjusted(adjustedText)?.subtotal, "10.00");
for (const disputed of [
  adjustedText + "\nTotal 12.55",
  adjustedText.replace("0.55", "0.56"),
  adjustedText.replace("Gratuity.", "Suggested tip"),
  adjustedText.replace("Tea", "Other"),
])
  assert.equal(readAdjusted(disputed), null);
const promoText =
  "Soup 10.00\nCoupon (2.00)\nSubtotal 8.00\nTax 0.80\nOrder Total 8.80\nTip 1.00\nTotal 9.80";
const readPromo = (text: string) =>
  adjustedBasket(text, [{ description: "Soup", amount: "10.00" }], {
    total: "9.80",
    subtotal: "8.00",
    tax: "0.80",
    tip: "1.00",
    discount: "2.00",
    serviceCharge: null,
  });
assert.equal(readPromo(promoText)?.total, "9.80");
assert.equal(readPromo(promoText.replace("8.80", "9.80")), null);
assert.equal(readPromo(promoText.replace("Tip 1", "Tip 2")), null);

const stackedCheck = (name: string) =>
  mergeReceiptBackup(
    {
      ...partialCheck,
      merchantName: "3 Kitchen",
      receiptText: guestCheck.replace("Garden Cafe", "Garden\nCafe\n3 Kitchen"),
    },
    { ...guestRead, merchant_raw: name },
    null,
    { schemaValidated: true },
  );
assert.equal(
  stackedCheck("Garden Cafe & Kitchen").merchantName,
  "Garden Cafe & Kitchen",
);
assert.notEqual(
  stackedCheck("Garden Cafe & Bar").merchantName,
  "Garden Cafe & Bar",
);

const repeatedText =
  "Cafe\n1 Soup 4.00\n1 Roll 2.00\n0.60 Total Due: 6.60\nTax\nSubtotal: 6.00\n0.60\nTax\n08:30PM Total Due: 6.60\nYou Saved... 1.00";
const checkRepeated = (s: string) =>
  repeatedPayable(
    s,
    [
      { description: "Soup", amount: "4.00" },
      { description: "Roll", amount: "2.00" },
    ],
    "6.00",
    "0.60",
    "6.60",
    "1.00",
  );
assert.equal(checkRepeated(repeatedText)?.total, "6.60");
for (const conflict of [
  repeatedText.replace("6.60", "6.50"),
  repeatedText.replace("You Saved", "Coupon"),
  repeatedText.replace("Soup", "Cash"),
  repeatedText.replace("0.60", "0.70"),
  repeatedText + "\nTip 1.00",
])
  assert.equal(checkRepeated(conflict), null);

const staffCheck = (name: string) =>
  mergeReceiptBackup(
    {
      ...partialCheck,
      merchantName: "Manager Alex",
      receiptText: guestCheck.replace(
        "Garden Cafe",
        "Garden Cafe\nManager Alex",
      ),
    },
    { ...guestRead, merchant_raw: name },
    null,
    { schemaValidated: true },
  );
assert.equal(staffCheck("Garden Cafe").merchantName, "Garden Cafe");
assert.notEqual(
  staffCheck("Unprinted Bakery").merchantName,
  "Unprinted Bakery",
);

const branchCheck = (name: string) =>
  mergeReceiptBackup(
    {
      ...partialCheck,
      merchantName: "Main Street #16",
      receiptText: guestCheck.replace(
        "Garden Cafe",
        "ARDEN\nMARKET\nMain Street #16",
      ),
    },
    { ...guestRead, merchant_raw: name },
    null,
    { schemaValidated: true },
  );
assert.equal(branchCheck("Garden Market").merchantName, "Garden Market");
assert.equal(branchCheck("Garden Market").requiresReview, true);
assert.notEqual(branchCheck("Garden Kitchen").merchantName, "Garden Kitchen");

const multiTax =
  "Market\nMilk 123456789012 2.00 P\nRice 123456789013 8.00 X\nSubtotal 10.00\nTax 1 5.000 % 0.50\nTax4 2.500 % 0.20\nTotal 10.70";
const checkTaxes = (s: string) =>
  combinedRegisterTax(
    s,
    [
      { description: "Milk", amount: "2.00" },
      { description: "Rice", amount: "8.00" },
    ],
    "10.00",
    "0.70",
    "10.70",
    "0.20",
  );
assert.equal(checkTaxes(multiTax)?.tax, "0.70");
for (const conflict of [
  multiTax.replace("0.50", "0.51"),
  multiTax.replace("Rice", "Tea"),
  multiTax + "\nTotal 10.80",
  multiTax.replace("Tax4", "Tip"),
])
  assert.equal(checkTaxes(conflict), null);

const dispute = {
  ...verifiedCheck,
  subtotal: "8.00",
  tax: "0.60",
  total: "8.60",
  currency: "USD",
  tenders: [],
};
const independent = {
  ...dispute,
  total: "8.68",
  tax: "0.68",
  receiptText: "Cafe\nSubtotal\n8.00\nTax\n0.68\nTotal 8.68",
};
const visualTax = {
  currency: "USD",
  subtotal: 8,
  tax: 0.68,
  total: 8.68,
  line_items: dispute.items,
};
const resolvedTax = corroboratedTaxCorrection(dispute, independent, visualTax);
assert.equal(resolvedTax.total, "8.68");
assert.equal(resolvedTax.requiresReview, true);
assert.equal(corroboratedTaxCorrection(dispute, null, visualTax), dispute);
assert.equal(
  corroboratedTaxCorrection(dispute, independent, { ...visualTax, tax: 0.67 }),
  dispute,
);
assert.equal(
  corroboratedTaxCorrection(
    dispute,
    { ...independent, receiptText: "Total 8.68" },
    visualTax,
  ),
  dispute,
);
assert.equal(
  corroboratedTaxCorrection(dispute, independent, {
    ...visualTax,
    line_items: [],
  }),
  dispute,
);

const disputedPrinted = (footer: string) =>
  mergeReceiptBackup(
    {
      ...partialCheck,
      receiptType: "restaurant_receipt",
      currency: "USD",
      merchantName: "Garden Cafe",
      total: null,
      subtotal: "17.77",
      tax: "1.42",
      receiptText:
        "Garden Cafe\nPie 19.98\nDrink 2.79\nClub 5.00-\nSubtotal 17.77\nTax 1.42\n" +
        footer,
      items: [{ description: "Pie", amount: "19.98" }],
    },
    {
      ...guestRead,
      subtotal: 17.77,
      tax: 1.42,
      total: 19.19,
      discount: 5,
      line_items: [
        { description: "Pie", amount: 19.98 },
        { description: "Drink", amount: 2.79 },
        { description: "Club", amount: -5 },
      ],
    },
    null,
    { schemaValidated: true },
  );
const keptPrinted = disputedPrinted("07:10PM Total 19.19");
assert.equal(keptPrinted.total, "19.19");
assert.equal(keptPrinted.requiresReview, true);
assert.ok(keptPrinted.itemAmountsNeedReview);
assert.notEqual(
  disputedPrinted("Total 19.19\nTotal 20.19").backupParser?.reason,
  keptPrinted.backupParser?.reason,
);

const wrappedDue = repeatedPayable(
  repeatedText.replace("Soup 4.00", "Soup 4.00\nNo onions"),
  [
    { description: "1 Soup", amount: "4.00" },
    { description: "1 Roll", amount: "2.00" },
  ],
  "6.00",
  "0.60",
  "6.60",
  "1.00",
);
assert.equal(wrappedDue?.items[0].description, "Soup No onions");
assert.equal(
  checkRepeated(repeatedText.replace("Soup 4.00", "Soup 4.00\nPayment")),
  null,
);

assert.equal(singlePrintedPurchaseDate("Jun22° 18 07:59PM"), "2018-06-22T00:00:00.000Z");
assert.equal(singlePrintedPurchaseDate("Feb30° 18 07:59PM"), null);
assert.equal(singlePrintedPurchaseDate("Jun22° 18 07:59PM\nJun23'18 08:10PM"), null);
assert.equal(repeatedPayable(repeatedText, [{ description: "Soup", amount: "4.00" }, { description: "Roll", amount: "2.00" }], "6.00", "0.60", "6.60", null)?.total, "6.60");


const witnessRows = [
  { description: "Stew", amount: "5.00" },
  { description: "Stew", amount: "5.00" },
];
const printedColumn =
  "Cafe\nStew 5.00\nNo onions\nStew 5.00\nSubtotal 10.00\nTax 0.75\nTotal 10.75\nBalance Due 10.75";
const checkColumn = (text: string) =>
  witnessedPriceColumn(text, witnessRows, "10.00", "0.75", "10.75");
assert.deepEqual(
  checkColumn(printedColumn)?.items.map((i) => i.description),
  ["Stew (No onions)", "Stew"],
);
for (const change of [
  printedColumn.replace("Balance Due 10.75", "Balance Due 12.00"),
  printedColumn.replace("Stew", "Cake"),
  printedColumn.replace("Stew 5.00", "Stew -5.00"),
  printedColumn.replace("Stew 5.00", ""),
  printedColumn.replace("Tax 0.75", "Tax 0.70"),
  printedColumn + "\nTotal 12.00",
  printedColumn + "\nTip 1.00",
])
  assert.equal(checkColumn(change), null);
const saleStamp = "18 Main St\nHouston, Tx 77061\nSale 04/06/2021";
assert.equal(
  suggestedUSPurchaseDate(saleStamp + "\n04/06/2021", true),
  "2021-04-06T00:00:00.000Z",
);
assert.equal(suggestedUSPurchaseDate(saleStamp + "\n04/06/2021"), null);
assert.equal(suggestedUSPurchaseDate(saleStamp + "\n04/07/2021", true), null);
assert.equal(
  suggestedUSPurchaseDate(saleStamp + "\nExpires 04/06/2021", true),
  null,
);
assert.equal(
  suggestedUSPurchaseDate(saleStamp.replace("Houston, Tx", "sign in"), true),
  null,
);

const opticalText = (text: string) =>
  encodeLocalReceiptOcr({ text, opticalLines: [] });
const registerRead = {
  ...parseReceiptText("Corner Market"),
  currency: "USD",
  currencyWarning: null,
  total: "10.75",
  subtotal: "98.00",
  tax: "1.00",
  items: [],
  receiptText: opticalText(
    "Soup 123456789012\nSoup 123456789012\nTOTAL 10.75\n# ITEMS SOLD 2\nREF # 987654321012",
  ),
  backupParser: {
    model: null,
    promptVersion: null,
    confidence: 95,
    schemaValidated: true,
    reason: null,
  },
};
const phoneColumn = {
  ...registerRead,
  receiptText: opticalText("5.00 X\n5.00\nSUBTOTAL 10.00\n0.75\nTOTAL 10.75"),
};
const visualColumn = {
  currency: "USD",
  total: 10.75,
  subtotal: 10,
  tax: 0.75,
  line_items: Array.from({ length: 2 }, () => ({
    description: "Soup",
    amount: 5,
  })),
};
const repairedColumn = reconcileDetachedRegister(
  registerRead,
  phoneColumn,
  visualColumn,
);
assert.equal(repairedColumn.items.length, 2);
assert.equal(repairedColumn.requiresReview, true);
assert.equal(repairedColumn.tax, "0.75");
assert.equal(
  reconcileDetachedRegister(
    registerRead,
    { ...phoneColumn, receiptText: opticalText("5.00\n10.00\n0.75\n10.75") },
    visualColumn,
  ),
  registerRead,
);
assert.equal(
  reconcileDetachedRegister(registerRead, phoneColumn, {
    ...visualColumn,
    currency: "EUR",
  }),
  registerRead,
);
const echoed = {
  ...registerRead,
  merchantName: "Cafe",
  billDate: "2021-04-06T00:00:00.000Z",
  subtotal: "10.00",
  tax: "0.75",
  items: witnessRows,
  receiptText: opticalText(printedColumn.replace("No onions", "")),
};
assert.equal(
  matchEcho(echoed, {
    ...echoed,
    receiptText: opticalText(
      printedColumn.replace("No onions", "").replace("Cafe", "Cafe "),
    ),
  })?.total,
  "10.75",
);
assert.equal(
  matchEcho(echoed, {
    ...echoed,
    receiptText: opticalText(
      printedColumn.replace("Balance Due 10.75", "Balance Due 10.76"),
    ),
  }),
  null,
);

assert.notEqual(
  (
    readSaleCurrency("1 TRY 2 COMBO $10.39\nOrder Total $10.39", "USD") as {
      currency?: string;
    } | null
  )?.currency,
  "TRY",
);
assert.equal(
  (readSaleCurrency("Total TRY 10.39") as { currency?: string } | null)
    ?.currency,
  "TRY",
);
assert.equal(suspiciousHeading("Visit cafe-feedback.com to complete"), true);
assert.equal(suspiciousHeading("Quantity Description Cost"), true);
assert.equal(suspiciousHeading("Garden Cafe"), false);
assert.equal(
  checkColumn(printedColumn.replace("Subtotal 10.00\nTax", "VAT"))?.total,
  "10.75",
);
assert.equal(
  checkColumn(
    printedColumn.replace("Total 10.75", "Order Total 10.75\nAmount Due 10.75"),
  )?.total,
  "10.75",
);
const withUnits = (unit: string) => ({
  ...echoed,
  items: [
    { description: "Stew (2 @" + unit + ")", amount: "5.00" },
    witnessRows[1],
  ],
  receiptText: opticalText(
    printedColumn.replace(
      "Stew 5.00\nNo onions",
      "Stew (2 @" + unit + ") 5.00",
    ),
  ),
});
assert.equal(
  matchEcho(withUnits("2.50"), withUnits("2.50"))?.items[0].quantity,
  2,
);
assert.equal(
  matchEcho(withUnits("2.50"), withUnits("2.50"))?.items[0].description,
  "Stew",
);
assert.equal(matchEcho(withUnits("2.55"), withUnits("2.55")), null);

assert.notEqual(
  (readSaleCurrency("1CUP SOUP 4.00") as { currency?: string } | null)
    ?.currency,
  "CUP",
);
assert.notEqual(
  (readSaleCurrency("06/16/2022 20:01 ARS") as { currency?: string } | null)
    ?.currency,
  "ARS",
);
assert.equal(
  (readSaleCurrency("Total CUP 200.00") as { currency?: string } | null)
    ?.currency,
  "CUP",
);
const logoRead = {
  ...registerRead,
  merchantName: "River Cafe",
  receiptText: opticalText("River Cafe\n12 Main Street"),
};
assert.equal(
  corroborateMerchant(registerRead, logoRead, { merchant_raw: "River Cafe" })
    .merchantName,
  "River Cafe",
);
assert.equal(
  corroborateMerchant(registerRead, logoRead, { merchant_raw: "Other Cafe" }),
  registerRead,
);
assert.equal(
  checkColumn(printedColumn.replace("Subtotal 10.00", "Subtotal\n10.00"))
    ?.total,
  "10.75",
);
const checkPayable = (s: string) =>
  printedPayableForReview(s, "10.00", "0.75", "10.75", null, null);
assert.equal(checkPayable(printedColumn), "10.75");
assert.equal(checkPayable(printedColumn + "\nCheck Total 12.00"), null);
assert.equal(checkPayable(printedColumn + "\nTip 1.25"), null);

const twoPrices =
  "Lunch 10.00\nSubtotal 10.00\nTax 0.75\nCash Total 10.75\nCard Total 11.00\nCash 20.00\nChange 9.25";
const cashCheck = (s: string) =>
  cashMenuPurchase(
    s,
    [{ description: "Lunch", amount: "10.00" }],
    "10.00",
    "0.75",
    "10.75",
  );
assert.equal(cashCheck(twoPrices)?.total, "10.75");
assert.equal(cashCheck(twoPrices.replace("9.25", "9.00")), null);
assert.equal(cashCheck(twoPrices.replace("Lunch", "Dinner")), null);

const printedHeading = (header: string, current: string, proposed: string) =>
  mergeReceiptBackup(
    {
      ...partialCheck,
      merchantName: current,
      receiptText: guestCheck.replace("Garden Cafe", header),
    },
    { ...guestRead, merchant_raw: proposed },
    null,
    { schemaValidated: true },
  ).merchantName;
assert.equal(
  printedHeading(
    "Garden Cafe #42\nManager Alex",
    "Manager Alex",
    "Garden Cafe #42",
  ),
  "Garden Cafe #42",
);
assert.equal(
  printedHeading(
    "Garden Cafe\nSave more today.",
    "Garden Cafe Save more today",
    "Garden Cafe",
  ),
  "Garden Cafe",
);
assert.equal(
  printedHeading(
    "Garden Cafe\nNorth Station",
    "Garden Cafe North Station",
    "Garden Cafe",
  ),
  "Garden Cafe North Station",
);

const extensionSlip = [
  "BILL",
  "25/05/2024",
  "DESCRIPTION AMOUNT",
  "Rice bowl",
  "2 x $4.00 = $8.00",
  "Box",
  "1 X $0.50 = $0.50",
  "Total: $8.50",
  "% Balance: $8.50",
  "Thank you for choosing Garden Cafe",
].join("\n");
const extended = parseReceiptText(extensionSlip);
assert.deepEqual(
  extended.items.map((i) => [i.description, i.quantity, i.amount]),
  [
    ["Rice bowl", 2, "8.00"],
    ["Box", 1, "0.50"],
  ],
);
assert.equal(extended.total, "8.50");
assert.equal(extended.merchantName, "Garden Cafe");
for (const conflict of [
  extensionSlip.replace("2 x", "3 x"),
  extensionSlip.replace("Balance: $8.50", "Balance: $4.50"),
  extensionSlip + "\nTip 1.00",
])
  assert.notDeepEqual(parseReceiptText(conflict).items, extended.items);
assert.equal(
  printedHeading(
    "House Noodles\nCedar Garden\nCedar Garden - Midtown",
    "House Noodles",
    "Cedar Garden - Midtown",
  ),
  "Cedar Garden - Midtown",
);
const domainSeller = (quote: string) =>
  mergeReceiptBackup(
    {
      ...partialCheck,
      merchantName: "ww.cedarrestaurant.com",
      receiptText: guestCheck.replace("Garden Cafe", "ww.cedarrestaurant.com"),
    },
    {
      ...guestRead,
      merchant_raw: "Cedar",
      parser_evidence: { source_text: quote },
    },
    null,
    { schemaValidated: true },
  ).merchantName;
assert.equal(domainSeller("Cedar\nMain Street"), "Cedar");
assert.notEqual(domainSeller("Other Cafe\nMain Street"), "Cedar");

import {
  includedVatRecap,
  singleGuestRecap,
} from "../lib/receipt-ordered-lines";
const guestSummary =
  "Person 1\n1 Soup 5.00\nTax 0.50\nPerson 1 Sub Total 5.50\nComplete Sub Total 5.00\nSales Tax 0.50\nTotal 5.50\nAmount Paid 0.00\nAmount Due 5.50";
const guestSummaryRead = (text: string) =>
  singleGuestRecap(
    text,
    [{ description: "Soup", amount: "5.00" }],
    "5.00",
    "0.50",
    "5.50",
  );
assert.equal(guestSummaryRead(guestSummary)?.tax, "0.50");
for (const conflict of [
  guestSummary + "\nPerson 2",
  guestSummary + "\nTotal 15.50",
  guestSummary.replace("Paid 0.00", "Paid 1.00"),
])
  assert.equal(guestSummaryRead(conflict), null);
const includedSlip =
  "Soup 2x 11.00\n(5.50)\nCake 1x (12.00) 12.00\nSous Total €23.00\nDont TVA 10 % : 1.00\nH.TAXE 10 % 10.00\nDont TVA 20 % : 2.00\nH.TAXE 20 % 10.00";
const inclusiveRead = (text: string) =>
  includedVatRecap(
    text,
    [
      { description: "Soup", amount: "11.00", unitPrice: "5.50", quantity: 2 },
      { description: "Cake", amount: "12.00", unitPrice: "12.00", quantity: 1 },
    ],
    "23.00",
    "3.00",
    "23.00",
  );
assert.equal(inclusiveRead(includedSlip)?.tax, null);
assert.equal(inclusiveRead(includedSlip)?.total, "23.00");
for (const conflict of [
  includedSlip + "\nSolde 12.00",
  includedSlip.replace("5.50", "5.00"),
  includedSlip.replace("20 %", "10 %"),
])
  assert.equal(inclusiveRead(conflict), null);

const cashSlip =
  "1 Soup 5.00\n1 Bread 1.00\nTA.X 0.60\nTOTAL 6.60\nCASH 10.00\nCG 3.40";
const readCashSlip = (text: string, review = false) =>
  witnessedPriceColumn(
    text,
    [
      { description: "Soup", amount: "5.00" },
      { description: "Bread", amount: "1.00" },
    ],
    "5.00",
    "0.60",
    "6.60",
    review,
  );
assert.equal(readCashSlip(cashSlip), null);
assert.equal(readCashSlip(cashSlip, true)?.subtotal, "6.00");
for (const conflict of [
  cashSlip.replace("3.40", "3.41"),
  cashSlip.replace("TA.X", "Subtotal 5.00\nTA.X"),
  cashSlip.replace("CASH", "Card"),
  cashSlip.replace("CG", "Other"),
])
  assert.equal(readCashSlip(conflict, true), null);

import { corroboratePurchaseTimestamp } from "../lib/receipt-ordered-lines";
const joinedStamp = {
  ...registerRead,
  billDate: null,
  receiptText: opticalText("0217/2022 08:20 PM"),
};
const readStamp = (text: string) =>
  corroboratePurchaseTimestamp(
    joinedStamp,
    { ...joinedStamp, receiptText: opticalText(text) },
    { transaction_date: "2022-02-17" },
  );
assert.equal(
  readStamp("02/17/2022 08:20 PM").billDate,
  "2022-02-17T00:00:00.000Z",
);
assert.equal(readStamp("02/17/2021 08:20 PM").billDate, null);
assert.equal(readStamp("Expires 02/17/2022 08:20 PM").billDate, null);
assert.equal(readStamp("02/17/2022 08:20 PM\n03/01/22").billDate, null);
const foodSummary = {
  ...registerRead,
  tax: "0.75",
  receiptText: opticalText(
    "Vegetabie Soup 5.00\nBread 5.00\nFood 10.00\nTax 0.75\nTotal 10.75",
  ),
};
const readFood = (text: string, soup="Vegetable Soup") =>
  reconcileDetachedRegister(
    foodSummary,
    { ...foodSummary, receiptText: opticalText(text) },
    {
      ...visualColumn,
      line_items: [
        { description: soup, amount: 5 },
        { description: "Bread", amount: 5 },
      ],
    },
  );
const foodPhone = "Vegetable Soup\nBread\n5.00\n5.00\n10.00\n0.75\n10.75";
assert.equal(readFood(foodPhone).items.length, 2);
const pricedPhone="Vegetable Soup 5.00\nBread 5.00\n10.00\n0.75\n10.75";
assert.equal(readFood(pricedPhone,"Vegetable S0up").items[0].description,"Vegetable Soup");
assert.equal(readFood(pricedPhone,"Vegetabie Soup"),foodSummary);
assert.equal(readFood(foodPhone,"Vegetable S0up"),foodSummary);
assert.equal(readFood(foodPhone.replace("Bread", "Milk")), foodSummary);
assert.equal(readFood(foodPhone.replace("0.75\n", "0.76\n")), foodSummary);
assert.equal(
  printedHeading(
    "Thank you for choosing Birch Cafe\nSoup",
    "Soup",
    "Birch Cafe",
  ),
  "Birch Cafe",
);
const cardRecap =
  "Soup 5.00\nSubtotal 5.00\nTax 1 0.50\nSubtotal\n5.50\nCredit Card 5.50";
const readCard = (text: string) =>
  witnessedPriceColumn(
    text,
    [{ description: "Soup", amount: "5.00" }],
    "5.00",
    "0.50",
    "5.50",
  );
assert.equal(readCard(cardRecap)?.total, "5.50");
assert.equal(readCard(cardRecap.replace("Card 5.50", "Card 5.40")), null);

import { inferReceiptLocationCurrency as locationHint } from "../lib/receipt-currency-evidence";
assert.deepEqual(readSaleCurrency("Total 20.00\nBalance Due £ 20.00"), {
  kind: "printed",
  currency: "GBP",
  evidence: "£",
});
assert.equal(readSaleCurrency("Total 20.00\nBalance Due £ 10.00"), null);
assert.equal(
  readSaleCurrency("Total USD 20.00\nBalance Due £ 20.00")?.kind,
  "printed",
);
assert.equal(
  locationHint("E2 7JE\nTel: 0207 420 1234\nVAT Number 123456789")?.currency,
  "GBP",
);
assert.equal(locationHint("E2 7JE\nVAT Number 123456789"), null);
assert.equal(locationHint("53000 Kuala Lumpur")?.currency, "MYR");
assert.equal(locationHint("53000 Kuala Lumpur\nPhilippines"), null);

import { taxIncludedBasket } from "../lib/receipt-ordered-lines";
const vatSlip =
  "Tea 5.00\nSoup 7.00\n2 Item(s) £12.00\nService Charge £1.50\nAmount Due £13.50\nRate Net Tax Gross\n20% £10.00 £2.00 £12.00";
const vatRead = (text: string) =>
  taxIncludedBasket(
    text,
    [
      { description: "Tea", amount: "5.00" },
      { description: "Soup", amount: "7.00" },
    ],
    "12.00",
    "2.00",
    "13.50",
    "1.50",
  );
assert.equal(vatRead(vatSlip)?.tax, null);
assert.equal(vatRead(vatSlip)?.serviceCharge, "1.50");
for (const bad of [
  vatSlip.replace("£2.00", "£1.90"),
  vatSlip + "\nGrand Total 15.50",
  vatSlip.replace("Tea", "Bread"),
  vatSlip.replace("£1.50", "£1.60"),
  vatSlip + "\nRounding 0.01",
])
  assert.equal(vatRead(bad), null);

const ukStamp = { ...joinedStamp, currency: "GBP", receiptText: opticalText("London E2 7JE\nOpen 02/09/2018 21:18") };
const stampFor = (date: string) => corroboratePurchaseTimestamp(ukStamp, { ...ukStamp }, { transaction_date: date });
assert.equal(stampFor("2018-09-02").billDate, "2018-09-02T00:00:00.000Z");
assert.equal(stampFor("2018-02-09").billDate, null);
assert.equal(stampFor("2018-09-02").requiresReview, true);
assert.equal(readFood(foodPhone.replace("Soup\nBread\n5.00", "Soup $5.00\nBread")).items.length, 2);

{
  const card = "Tax Invoice\nSubtotal 11.00\nTotal (incl GST) 11.00\nEFTPOS 11.00\nTotal includes GST of 1.00";
  const cash = "Tax Invoice\nTotal RM Including GST 6% 10.60\nRounding Adj. 0.00\nTotal Rounded 10.60\nCash -10.60\nGST SR 6% 10.60 0.60\nAmt. Excl. GST 10.00\nNo. of Items 2";
  for (const paid of [card, cash]) {
    assert.equal(invoiceStatus(paid), null);
    for (const extra of ["Unpaid", "Card declined", "Cash 1.00", "Refund", "Grand Total 15.00"])
      assert.ok(invoiceStatus(paid + "\n" + extra));
  }
  assert.ok(invoiceStatus(card.replace("EFTPOS 11", "EFTPOS 10")));
  assert.ok(invoiceStatus(cash.replace("GST 10.00", "GST 9.00")));
}

{
  // A service-inclusive payable can be shown for review even without tax.
  const summary = "Items Total £40.00\nSuggested Service Charge (10%) £4.00\nTotal to Pay £44.00";
  const read = (s: string) => printedPayableForReview(s, "40.00", null, "44.00", null, "4.00");
  assert.equal(read(summary), "44.00");
  assert.equal(read(summary + "\nTotal 40.00"), null);
  assert.equal(read(summary + "\nGST 1.00"), null);
  assert.equal(read(summary.replace("4.00", "5.00")), null);
  assert.equal(read(summary + "\nRefund"), null);
}

{
  const register = "ABN: 51 824 753 556\nTax Invoice\nTotal (incl GST) 11.00";
  assert.equal(locationHint(register)?.currency, "AUD");
  assert.equal(locationHint(register.replace("556", "557")), null);
  assert.equal(locationHint(register.replace("GST", "tax")), null);
  assert.equal(locationHint(register + "\nNew Zealand"), null);
}

import { corroborateRegisterLabels } from "../lib/receipt-register-reconciliation";
import {
  preservePrintedCharges,
  matchingLevyReceipt,
  recoverRegisterRecap,
  reconcilePrintedExtensions,
} from "../lib/receipt-register-reconciliation";
{
  const text =
    "Cafe\n2 Mushroom soup 14.00\nBread 4.00\nSubtotal 18.00\nService Charge 1.80\nTax 0.90\nRounding adjustment 0.02\nTotal 20.72";
  const visual = {
    currency: "USD",
    total: 20.72,
    subtotal: 18,
    tax: 0.9,
    service_charge: 1.8,
    line_items: [
      { description: "Mushroom soup", quantity: 2, unit_price: 7, amount: 14 },
      { description: "Bread", quantity: 1, unit_price: 4, amount: 4 },
    ],
  };
  const bill = {
    ...registerRead,
    total: "20.72",
    itemAmountsNeedReview: true,
    receiptText: opticalText(text),
  };
  const multiplied = (quote:string) => ({...visual,line_items:[
    {...visual.line_items[0],unit_price:14,amount:28,parser_evidence:{source_text:quote}},
    visual.line_items[1]
  ]});
  const quoted = multiplied("2 Mushroom soup 14.00");
  assert.equal(reconcilePrintedExtensions(bill,{...bill},quoted).items[0].amount,"14.00");
  assert.equal(reconcilePrintedExtensions(bill,{...bill},multiplied("2 Mushroom soup 28.00")),bill);
  assert.equal(reconcilePrintedExtensions(bill,{...bill},{...quoted,subtotal:32}),bill);
  const fixed = reconcilePrintedExtensions(bill, { ...bill }, visual);
  assert.deepEqual(
    fixed.items.map((i) => i.amount),
    ["14.00", "4.00"],
  );
  assert.equal(fixed.rounding, "0.02");
  assert.equal(fixed.requiresReview, true);
  assert.equal(fixed.receiptText, bill.receiptText);
  for (const invalid of [
    text + "\nRefund",
    text + "\nTotal 30.00",
    text.replace("Bread", "Cash"),
    text.replace("14.00", "13.00"),
    text.replace("0.02", "0.03"),
    text.replace("2 Mushroom", "1 Mushroom"),
    text.replace("Bread", "Extra 2.00\nBread"),
  ]) {
    const changed = { ...bill, receiptText: opticalText(invalid) };
    assert.equal(reconcilePrintedExtensions(changed, bill, visual), changed);
  }
  assert.equal(
    reconcilePrintedExtensions(bill, { ...bill, total: "22.72" }, visual),
    bill,
  );
  assert.equal(
    reconcilePrintedExtensions(bill, bill, { ...visual, discount: 2 }),
    bill,
  );
  assert.equal(
    reconcilePrintedExtensions(bill, bill, { ...visual, currency: "CAD" }),
    bill,
  );
  const sale =
    "Cafe\nSandwich $9.00\nOriginal Price $10.00\nDiscount: lunch (10%) -$1.00\nSubtotal $9.00\nSales Tax $0.90\nTotal $9.90\nCash $10.00\nChange $0.10";
  const deal = {
    ...bill,
    total: "9.90",
    discount: "1.00",
    receiptText: opticalText(sale),
  };
  const read = {
    currency: "USD",
    total: 9.9,
    subtotal: 9,
    tax: 0.9,
    line_items: [{ description: "Sandwich", amount: 9 }],
  };
  assert.equal(reconcilePrintedExtensions(deal, deal, read).discount, null);
  const net = reconcilePrintedExtensions(deal, deal, { ...read, discount: 1 });
  assert.equal(net.discount, null);
  assert.equal(net.total, "9.90");
  assert.equal(reconcilePrintedExtensions(deal, deal, { ...read, discount: 2 }), deal);
  for (const invalid of [
    sale.replace("0.10", "0.11"),
    sale.replace("10%", "20%"),
    sale.replace("-$1.00", "-$2.00"),
  ]) {
    const changed = { ...deal, receiptText: opticalText(invalid) };
    assert.equal(reconcilePrintedExtensions(changed, deal, read), changed);
  }
}

{
  const menu = (name: string) => ({
    ...echoed,
    items: [{ description: name, amount: "5.00" }, witnessRows[1]],
    receiptText: opticalText(
      "Cafe\n" +
        name +
        " 5.00\nStew 5.00\nSubtotal 10.00\nTax 0.75\nTotal 10.75",
    ),
  });
  assert.ok(matchEcho(menu("Small soup"), menu("Smal1 soup")));
  assert.equal(matchEcho(menu("Small soup"), menu("Small soda")), null);
  assert.equal(matchEcho(menu("Roll 1"), menu("Roll 2")), null);
  assert.equal(
    matchEcho(menu("Small soup"), { ...menu("Smal1 soup"), total: "11.00" }),
    null,
  );
  const levyText =
    "Cafe\n2 Lime soda 4.00 8.00 1\n1 Salad 12.00 1\nTax and Service Detail\nArticles Tax Total\nSales Tax 5% 20.00 1.00 21.00\nCity Tax 2% 0.40\nService 10% 2.00\nTotal 23.40";
  const levy = {
    ...echoed,
    receiptText: opticalText(levyText),
    total: "23.40",
  };
  const paired = matchingLevyReceipt(levy, { ...levy });
  assert.equal(paired?.tax, "1.40");
  const detailed = preservePrintedCharges(paired!, levy);
  assert.equal(detailed.tax, null);
  assert.deepEqual(detailed.items.slice(-3).map(i => i.amount), ["1.00", "0.40", "2.00"]);
  assert.equal(detailed.serviceCharge, null);
  assert.equal(editableReceiptItems(detailed).length, 5);
  assert.deepEqual(editableReceiptItems(detailed).slice(-3).map(i=>i.description), ["Sales Tax 5%", "CITY Tax 2%", "Service 10%"]);
  const disputed = preservePrintedCharges(paired!, {...levy,receiptText:opticalText(levyText.replace("City Tax 2%","City Tax 9%"))});
  assert.equal(disputed.items.at(-1)?.description,"CITY Tax");
  assert.equal(paired?.serviceCharge, "2.00");
  assert.equal(paired?.items[0].quantity, 2);
  assert.equal(matchingLevyReceipt(levy, levy), null);
  for (const text of [
    levyText.replace("4.00", "4.01"),
    levyText.replace("0.40", "0.04"),
    levyText + "\nTotal 24.00",
    levyText + "\nRefund",
  ]) {
    assert.equal(
      matchingLevyReceipt(levy, { ...levy, receiptText: opticalText(text) }),
      null,
    );
  }
  const shifted =
    "Cafe\n1 Noodle Bowl 7.50\n7.50\nSubtotal\n.60\nSales Tax\n8.10\nTotal\nSuggested Tips\n15%=1.22";
  const pending = {
    ...registerRead,
    receiptText: opticalText(shifted),
    total: null,
  };
  const visual = {
    currency: "USD",
    subtotal: 7.5,
    tax: 0.6,
    total: 8.1,
    line_items: [{ description: "Noodle Bowl", amount: 7.5 }],
  };
  assert.equal(recoverRegisterRecap(pending, pending, visual).total, "8.10");
  assert.equal(
    recoverRegisterRecap(pending, pending, { ...visual, tax: 0.9 }),
    pending,
  );
  assert.equal(
    recoverRegisterRecap(pending, pending, { ...visual, total: 9 }),
    pending,
  );
  assert.equal(
    recoverRegisterRecap(pending, { ...pending, total: "9.10" }, visual),
    pending,
  );
  const receipt =
    "Tax Invoice\nDescription Amount TX\n100001 Tea 4.00 SR\n100002 Cakes\n2 pc 3.30 6.60 SR\nTotal RM Including GST 6% 10.60\nRounding Adj. 0.00\nTotal Rounded 10.60\nCash -10.60\nGST SR 6% 10.60 0.60\nAmt. Excl. GST 10.00\nNo. of Items 3";
  const sale = {
    ...registerRead,
    currency: "MYR",
    total: "10.60",
    itemAmountsNeedReview: true,
    receiptText: opticalText(receipt),
  };
  const basket = {
    currency: "RM",
    subtotal: 10,
    tax: 0.6,
    total: 10.6,
    line_items: [
      { description: "Tea", amount: 4 },
      { description: "Cakes", quantity: 2, unit_price: 3.3, amount: 6.6 },
    ],
  };
  const lower = {...sale,backupParser:{...sale.backupParser!,confidence:87}};
  const other = {...sale,receiptText:opticalText("Shop\n"+receipt)};
  assert.equal(reconcilePrintedExtensions(lower,other,basket).items.length,2);
  assert.equal(reconcilePrintedExtensions(lower,lower,basket),lower);
  assert.equal(reconcilePrintedExtensions(lower,{...other,receiptText:opticalText(receipt.replace("-10.60","-10.50"))},basket),lower);
  const recovered = reconcilePrintedExtensions(sale, sale, basket);
  assert.equal(recovered.items.length, 2);
  assert.equal(recovered.tax, null);
  assert.equal(recovered.items[1].amount, "6.60");
  for (const invalid of [
    receipt.replace("3.30", "3.40"),
    receipt.replace("Items 3", "Items 2"),
    receipt + "\nUnpaid",
    receipt.replace("-10.60", "-10.50"),
  ]) {
    const changed = { ...sale, receiptText: opticalText(invalid) };
    assert.equal(reconcilePrintedExtensions(changed, changed, basket), changed);
  }
}

{
  const stamp =
    "Cafe\n123 Market Street\nLos Angeles, CA 90012\nDate 4/3/2019 10:12 AM";
  const undated = {
    ...registerRead,
    billDate: null,
    receiptText: opticalText(stamp),
  };
  const visual = { transaction_date: "2019-04-03" };
  assert.equal(
    corroboratePurchaseTimestamp(
      undated,
      { ...undated },
      visual,
    ).billDate?.slice(0, 10),
    visual.transaction_date,
  );
  for (const invalid of [
    stamp.replace("4/3", "3/4"),
    stamp + "\nExpires 5/1/19",
    stamp.replace("2019", "2018"),
  ]) {
    assert.equal(
      corroboratePurchaseTimestamp(
        undated,
        { ...undated, receiptText: opticalText(invalid) },
        visual,
      ).billDate,
      null,
    );
  }
  const raw =
    "Cafe\n+60312345678\nQTY ITEM RM\nRice 9.99\nSubtotal 10.00\nGST 06%: 0.60\nRounding Adj 0.01\nNet Total 10.61";
  const missing = {
    ...registerRead,
    total: null,
    currencySource: "user_default" as const,
    rounding: "0.01",
    receiptText: opticalText(raw),
    items: [{ description: "Rice", amount: "9.99" }],
  };
  const recap = {
    currency: "RM",
    subtotal: 10,
    tax: 0.6,
    total: 10.61,
    line_items: [{ description: "Rice", amount: 10 }],
  };
  const resolved = recoverRegisterRecap(missing, missing, recap);
  assert.equal(resolved.total, "10.61");
  assert.equal(resolved.currency, "MYR");
  assert.equal(resolved.items[0].amount, "9.99");
  assert.equal(resolved.itemAmountsNeedReview, true);
  assert.equal(
    recoverRegisterRecap(missing, { ...missing, rounding: "0.02" }, recap),
    missing,
  );
  assert.equal(
    recoverRegisterRecap(missing, missing, { ...recap, total: 10.62 }),
    missing,
  );
}

{
  const raw =
    "Cafe\n69001 LYON\n1 Tea 4.40\n1 Lunch 12.00\nHT Service Compris TVA TTC\nTVA 10% 4.00 0.40 4.40\nTVA 20% 10.00 2.00 12.00\nTOTAL 16.40\nRCS. 123 456 789 12345";
  const pending = {
    ...registerRead,
    currencySource: "user_default" as const,
    total: null,
    receiptText: opticalText(raw),
  };
  const visual = {
    currency: "EUR",
    total: 16.4,
    line_items: [
      { description: "Tea", amount: 4.4 },
      { description: "Lunch", amount: 12 },
    ],
  };
  const bill = recoverRegisterRecap(pending, pending, visual);
  assert.equal(bill.currency, "EUR");
  const omitted = {...visual, currency:null};
  const defaults = {...pending,currency:"USD",currencySource:"user_default" as const,currencyMentions:[]};
  const second = {...defaults,receiptText:opticalText(raw.replace("Cafe","CAFE"))};
  const inferred = recoverRegisterRecap(defaults,second,omitted);
  assert.equal(inferred.currency,"EUR");
  assert.equal(inferred.items.length,2);
  assert.equal(inferred.requiresReview,true);
  for (const other of [raw.replace("69001","69002"),raw.replace("12345","12346"),raw+"\nCHF"]) {
    assert.equal(recoverRegisterRecap(defaults,{...second,receiptText:opticalText(other)},omitted),defaults);
  }
  const faded = { ...pending, receiptText: opticalText(raw.replace("Lunch", "Uine")) };
  const corrected = { ...visual, line_items: [visual.line_items[0], { description: "Vine", amount: 12 }] };
  assert.equal(recoverRegisterRecap(faded, faded, corrected).items[1]?.description, "Vine");
  assert.equal(recoverRegisterRecap(faded, pending, corrected), faded);
  assert.equal(bill.tax, null);
  assert.equal(bill.items.length, 2);
  assert.equal(bill.requiresReview, true);
  for (const invalid of [
    raw.replace("10.00 2.00", "10.00 3.00"),
    raw + "\nTotal 20.00",
    raw.replace("RCS.", "ID."),
    raw.replace("Lunch", "Cash"),
  ]) {
    const changed = { ...pending, receiptText: opticalText(invalid) };
    assert.equal(recoverRegisterRecap(changed, changed, visual), changed);
  }
  assert.equal(
    recoverRegisterRecap(
      { ...pending, currencySource: undefined },
      pending,
      visual,
    ).total,
    null,
  );
}
{
  const raw =
    "Cafe\n54000 Town\nTel: 60123456789\n2 Tea 10.00\nNET TOTAL 10.00\nS.CHRG 10% 1.00\nSub-Total 11.00\nROUNDING ADJ 0.00\nPLEASE PAY 11.00";
  const pending = {
    ...registerRead,
    currencySource: "user_default" as const,
    total: null,
    receiptText: opticalText(raw),
  };
  const visual = {
    currency: "MYR",
    subtotal: 10,
    service_charge: 1,
    tax: 1,
    total: 11,
    line_items: [{ description: "Tea", quantity: 2, amount: 10 }],
  };
  const bill = recoverRegisterRecap(pending, pending, visual);
  assert.equal(bill.total, "11.00");
  const misplaced = { ...visual, service_charge: null };
  const summaryOnly={...pending,total:"11.00",tax:"1.00",serviceCharge:null,items:[
    {description:"NET TOTAL",amount:"10.00"},{description:"S.CHRG 10%",amount:"1.00"}]};
  const gross={...misplaced,subtotal:11};
  const repaired=recoverRegisterRecap(summaryOnly,{...pending,receiptText:opticalText(raw.replace("10%","10X"))},gross);
  assert.equal(repaired.items[0].description,"Tea");
  assert.equal(repaired.tax,null);
  assert.equal(repaired.requiresReview,true);
  assert.equal(recoverRegisterRecap(summaryOnly,{...pending,receiptText:opticalText(raw.replace("NET TOTAL 10","NET TOTAL 12"))},gross),summaryOnly);
  const restored = recoverRegisterRecap(pending, pending, misplaced);
  assert.equal(restored.serviceCharge, "1.00");
  assert.equal(restored.tax, null);
  const conflicting = { ...pending, receiptText: opticalText(raw.replace("10% 1.00", "10% 1.01")) };
  assert.equal(recoverRegisterRecap(pending, conflicting, misplaced), pending);
  const located = { ...pending, receiptText: opticalText(raw.replace("54000 Town", "54000 Kuala Lumpur")) };
  const unknownCurrency = { ...visual, currency: null };
  const inferred = recoverRegisterRecap(located, located, unknownCurrency);
  assert.equal(inferred.currency, "MYR");
  assert.ok(inferred.currencyWarning && inferred.requiresReview);
  assert.equal(inferred.localizedTotalNeedsReview,true);
  assert.equal(recoverRegisterRecap(located, pending, unknownCurrency), located);
  const disputed = { ...visual, currency: "IDR" };
  const review = recoverRegisterRecap(located, located, disputed);
  assert.equal(review.currency, "MYR");
  assert.ok(review.currencyWarning && review.requiresReview);
  assert.equal(recoverRegisterRecap(located, pending, disputed), located);
  assert.equal(bill.serviceCharge, "1.00");
  assert.equal(bill.tax, null);
  assert.equal(
    recoverRegisterRecap(pending, pending, { ...visual, total: 12 }),
    pending,
  );
}
{
  const text =
    "Cafe\nSoft Drinks 5.00\nItalian Sodas\nSalad 5.00\nSubtotal 10.00\nTax 0.75\nTotal 10.75";
  const bill = {
    ...echoed,
    items: [
      { description: "Soft Drinks", amount: "5.00" },
      { description: "Salad", amount: "5.00" },
    ],
    receiptText: opticalText(text),
  };
  const visual = { line_items: bill.items };
  assert.equal(
    corroborateRegisterLabels(bill, bill, visual).items[0].description,
    "Soft Drinks Italian Sodas",
  );
  assert.equal(
    corroborateRegisterLabels(
      bill,
      { ...bill, receiptText: opticalText(text.replace("Italian Sodas", "")) },
      visual,
    ),
    bill,
  );
  const feeText = text.replace("Tax 0.75", "Customer Assistance Fee 0.75");
  const fee = {
    ...bill,
    receiptText: opticalText(feeText),
    tax: null,
    serviceCharge: "0.75",
  };
  const labeled = corroborateRegisterLabels(fee, fee, visual);
  assert.equal(labeled.serviceCharge, null);
  assert.equal(labeled.items.at(-1)?.description, "Customer Assistance Fee");
  assert.equal(editableReceiptItems(labeled).length, 3);
  const spelling = {
    ...fee,
    total: null,
    serviceCharge: null,
    items: [],
    receiptText: opticalText(feeText.replace("Customer Assistance Fee 0.75", "0.75\nCustomer Assistance Fee")),
  };
  const restored = corroborateRegisterLabels(fee, spelling, visual);
  assert.equal(restored.items.at(-1)?.description, "Customer Assistance Fee");
  assert.equal(restored.total, fee.total);
  assert.equal(restored.requiresReview, true);
  assert.equal(corroborateRegisterLabels(fee, {
    ...spelling, receiptText: opticalText(feeText.replace("0.75", "10.75")),
  }, visual).serviceCharge, "0.75");
  const differentFee = { ...fee, receiptText: opticalText(feeText.replace("0.75", "10.75")) };
  assert.equal(corroborateRegisterLabels(differentFee, differentFee, visual).serviceCharge, "0.75");
}


{
  const raw =
    "Cafe\nLunch 10.00\nSubtotal 10.00\nCity Tax 0.30\nState Sales Tax\n0.45\nTotal 10.75";
  const bill = {
    ...echoed,
    receiptText: opticalText(raw),
    subtotal: "10.00",
    total: "10.75",
    tax: "0.75",
    serviceCharge: null,
    items: [
      { description: "Lunch", amount: "10.00" },
      { description: "To Go", amount: "0.00" },
      { description: "Free Cookie", amount: "0.00" },
    ],
  };
  const split = preservePrintedCharges(bill, bill);
  assert.deepEqual(
    split.items.map((i) => i.description),
    ["Lunch", "Free Cookie", "City Tax", "State Sales Tax"],
  );
  assert.equal(split.tax, null);
  assert.equal(split.total, bill.total);
  assert.equal(split.requiresReview, true);
  assert.equal(editableReceiptItems(split).length, 3);
  for (const other of [
    undefined,
    { ...bill, receiptText: opticalText(raw.replace("0.30", "0.31")) },
    { ...bill, total: "11.00" },
  ])
    assert.equal(preservePrintedCharges(bill, other).tax, "0.75");
}

import { recoverCodedBasket } from "../lib/receipt-register-reconciliation";
{
  const raw =
    "Market\n2X Member 12345\n12345 Oats 4.00 A\n2 @ 3.00\nE 67890 6CT Eggs 6.00 E\nSUBTOTAL 10.00\nTAX 0.75\n**** TOTAL 10.7X\nDebit 10.75\nCHANGE 0.00\nTOTAL NUMBER OF ITEMS SOLD = 3";
  const bill = {
    ...echoed,
    currency: "USD",
    receiptText: opticalText(raw),
    subtotal: "10.00",
    total: "10.75",
    tax: "0.75",
    serviceCharge: null,
    items: [],
  };
  const visual = {
    currency: "USD",
    subtotal: 10,
    total: 10.75,
    tax: 0.75,
    line_items: [
      { description: "Oats", amount: 4, quantity: 2 },
      { description: "Eggs", amount: 6 },
    ],
  };
  const restored = recoverCodedBasket(bill, visual);
  assert.deepEqual(
    restored.items.map((i) => [i.description, i.quantity]),
    [
      ["Oats", 1],
      ["6CT Eggs", 2],
    ],
  );
  assert.equal(restored.requiresReview, true);
  for (const [from, to] of [
    ["= 3", "= 4"],
    ["10.7X", "11.75"],
    ["2 @", "3 @"],
    ["Debit 10.75", "Debit 10.74"],
    ["Eggs", "Milk"],
  ]) {
    const conflict = {
      ...bill,
      receiptText: opticalText(raw.replace(from, to)),
    };
    assert.equal(recoverCodedBasket(conflict, visual), conflict);
  }
}
{
  const survey = {
    ...echoed,
    merchantName: "Enter to win",
    receiptText: opticalText("Enter to win\nSurvey code 555555\nRiver Kitchen 012345\nLunch 10.00"),
  };
  assert.equal(corroborateMerchant(survey, null, { merchant_raw: "River Kitchen 012345" }).merchantName, "River Kitchen");
  assert.equal(corroborateMerchant(survey, null, { merchant_raw: "River Kitchen 012346" }), survey);
  assert.equal(corroborateMerchant(survey, null, { merchant_raw: "Survey code 555555" }), survey);
}
{
  const raw = "Cafe\nTea (2 @2.50) 5.00\nLunch 7.00\nTotal 12.00\nOptional Service 10% 1.20\nTotal 13.20\nBalance Due £ 13.20\n20.00% Net: 10.00 VAT: 2.00";
  const pending = { ...registerRead, currency: "GBP", total: null, receiptText: opticalText(raw) };
  const visual = { currency: "GBP", subtotal: 12, total: 13.2, service_charge: 1.2,
    line_items: [{ description: "Tea", amount: 5 }, { description: "Lunch", amount: 7 }] };
  const bill = recoverRegisterRecap(pending, pending, visual);
  assert.equal(bill.total, "13.20");
  assert.equal(bill.items[0].quantity, 2);
  assert.equal(bill.items[0].description, "Tea (2 @2.50)");
  assert.equal(bill.tax, null);
  assert.equal(editableReceiptItems(bill).length, 3);
  for (const bad of [raw.replace("2.50", "3.50"), raw.replace("10.00 VAT","11.00 VAT"), raw+"\nTotal 20.00"]) {
    const changed = { ...pending, receiptText: opticalText(bad) };
    assert.equal(recoverRegisterRecap(changed, changed, visual), changed);
  }
}
import { recoverSingleRegisterTotal } from "../lib/receipt-register-reconciliation";
{
  const raw = "Cafe\n1 Soup 5.00\nNo onion\n5.00\nSubtotal\n.45\nSales Tax\n5.45\nTotal\nSuggested Tips\n15%=0.75";
  const bill = { ...echoed, total: null, tax: null, serviceCharge: null, items: [], receiptText: opticalText(raw) };
  const phone = { ...bill, receiptText: opticalText(raw.replace("1 Soup 5.00", "5.00\n1 Soup")) };
  const result = recoverSingleRegisterTotal(bill, phone);
  assert.equal(result.total, "5.45");
  assert.equal(result.items[0].description, "Soup");
  assert.equal(result.requiresReview, true);
  for (const bad of [raw.replace(".45", ".46"), raw.replace("Soup", "Salad"), raw+"\nPaid 7.00", "Tea 2.00\n"+raw, "Refund\n"+raw]) {
    assert.equal(recoverSingleRegisterTotal(bill, { ...phone, receiptText: opticalText(bad) }), bill);
  }
}
{
  const packed = vatSlip.replace("Tea", "Tea x2");
  const read = (text: string) => taxIncludedBasket(text, [
    {description: "Tea x2", quantity: 2, unitPrice: "2.50", amount: "5.00"},
    {description: "Soup", amount: "7.00"},
  ], "12.00", "2.00", "13.50", "1.50");
  assert.equal(read(packed)?.items[0].quantity, 1);
  assert.equal(read(packed)?.items[0].unitPrice, "5.00");
  assert.equal(read(packed.replace("2 Item(s)", "3 Item(s)")), null);
}

import { pairedRegisterPreview } from "../lib/receipt-register-reconciliation";
import { recoverWitnessedSummary } from "../lib/receipt-witnessed-summary";
{
  const raw = "Cafe\nTea 3.00\nSoup 7.00\nSubtotal 10.00\nTax 0.75\nTotal 10.75";
  const blank = {
    ...echoed, currency: "USD", items: [], total: "10.75", discount: null,
    serviceCharge: null, receiptText: opticalText(raw),
    backupParser: { ...echoed.backupParser!, schemaValidated: true, confidence: 98 },
  };
  const visual = { currency:"USD", subtotal:10, total:10.75, tax:0.75,
    line_items:[{description:"Tea",amount:3},{description:"Soup",amount:7}] };
  const phone = (s:string) => ({...blank,receiptText:opticalText(s)});
  const result = recoverWitnessedSummary(blank,phone(raw),visual);
  assert.equal(result.items.length,2);
  assert.equal(result.requiresReview,true);
  assert.equal(result.itemAmountsNeedReview,true);
  assert.equal(recoverWitnessedSummary(blank,null,visual),blank);
  for(const bad of [raw.replace("Tea","Tea 3.00\nTea"),raw.replace("Tax 0.75","Tax 1.25\n0.75"),
    raw.replace("3.00","7.00").replace("Soup 7","Soup 3"),raw+"\nTotal 12.00","Refund\n"+raw]){
    assert.equal(recoverWitnessedSummary(blank,phone(bad),visual),blank);
  }
  const till = "Cafe\n06/04/2021\nItem Qty S/Price Amount Tax\n123 2 5.30 10.60 SR\nTea\nTotal Qty 2 10.60\nTotal Sales (Excluding GST) 10.00\nDiscount 0.00\nTotal GST 0.60\nRounding 0.00\nTotal Sales (Inclusive of GST) 10.60\nCASH 10.60\nChange 0.00\nGST SUMMARY\nTax Code % Amt (RM) Tax(RM)\nSR 6 10.00 0.60";
  const register = (s:string)=>({...echoed,items:[],currency:"MYR",total:"10.60",subtotal:null,tax:null,receiptText:opticalText(s)});
  assert.equal(pairedRegisterPreview(register(till),register(till))?.items[0].description,"123 Tea");
  for(const bad of [till+"\nBalance 2.00",till.replace("123","234"),till.replace("Tea","Coffee"),till.replace("06/04","04/06"),till+"\nSR 6 10.00 0.30"]){
    assert.equal(pairedRegisterPreview(register(till),register(bad)),null);
  }
}
{
  const raw = "Cafe\n10.00\n1 Soup and bread\n> toasted\n10.00\nSUB TOTAL: 0.95\nTax:\nTOTAL: $10.95\n10% Gratuity = $1.00\n15% Gratuity = $1.50";
  const one = {...echoed, currency:"USD",total:"10.95",tax:null,items:[
    {description:"Soup and bread > toasted",amount:"10.00"},
    {description:"10% Gratuity",amount:"1.00"}
  ],receiptText:opticalText(raw)};
  const visual={currency:"USD",subtotal:10,total:10.95,tax:0.95,line_items:[{description:"Soup and bread",amount:10}]};
  const recover=(s:string)=>recoverWitnessedSummary(one,{...one,receiptText:opticalText(s)},visual);
  assert.deepEqual(recover(raw).items,[one.items[0]]);
  assert.equal(recover(raw).tax,"0.95");
  for(const bad of [raw+"\nPaid 11.95",raw.replace("toasted","plain"),raw.replace("1.50","3.50"),raw.replace("0.95\n","0.85\n")]){
    assert.equal(recover(bad),one);
  }
}
{
  const text="Cafe\n123 Market Street\nLos Angeles, CA 90012\nOpened 4/3/2019 10:12 AM\nClosed 4/3/2019 10:40 AM";
  const bill={...registerRead,billDate:null,receiptText:opticalText(text),backupParser:{...registerRead.backupParser!,confidence:84}};
  const date=(s:string)=>corroboratePurchaseTimestamp(bill,{...bill,receiptText:opticalText(s)},{transaction_date:"2019-04-03"}).billDate;
  assert.equal(date(text)?.slice(0,10),"2019-04-03");
  assert.equal(date(text.replace("4/3","3/4")),null);
  assert.equal(date(text.split("Closed")[0]),null);
}

import { pairedNetSale } from "../lib/receipt-register-reconciliation";
{
  const text="Cafe\nTea $4.50\nOriginal Price $5.00\nDiscount: member (10%) -$0.50\nSoup $9.00\nOriginal Price $10.00\nDiscount: member (10%) -$1.00\nSubtotal $13.50\nCA Sales Tax (8%) $1.08\nTotal $14.58\nCash $20.00\nChange $5.42";
  const bill=(s:string)=>({...echoed,items:[],total:"14.58",currency:"USD",tax:null,receiptText:opticalText(s)});
  const sale=pairedNetSale(bill(text),bill(text));
  assert.equal(sale?.discount,null);
  assert.equal(sale?.requiresReview,true);
  assert.deepEqual(sale?.items.map(i=>i.amount),["4.50","9.00"]);
  for(const bad of [text.replace("5.42","5.43"),text.replace("Tea","Coffee"),text.replace("10%","12%"),text+"\nBalance 4.50"]){
    assert.equal(pairedNetSale(bill(text),bill(bad)),null);
  }
}
{
  const raw="MARKET STORE\nGST Reg No 123\nITEM # 1234567890123\nOrange Juice 5.30\nSUBTOTAL 5.30\nTOTAL(INCL GST) 5.30\nCASH 6.00\nCHANGE DUE 0.70\nITEMS PURCHASED: 1\nGST - RATE AMT(RM) TAX(RM)\n6% 5.00 0.30";
  const p={...registerRead,items:[],itemAmountsNeedReview:true,total:"5.30",currency:"MYR",tax:null,receiptText:opticalText(raw)};
  const v={currency:"RM",total:5.30,subtotal:5.30,tax:0.30,line_items:[{description:"Orange Juice",amount:5.30}]};
  const check=(text:string)=>reconcilePrintedExtensions(p,{...p,currency:"USD",currencySource:"user_default",receiptText:opticalText(text)},v);
  assert.equal(check(raw).items[0].description,"ITEM # 1234567890123 Orange Juice");
  for(const bad of [raw.replace("1234567890123","1234567890124"),raw.replace("Juice 5.30","Juice 4.30"),raw+"\nTotal 6.00"]){
    assert.equal(check(bad),p);
  }
}
import { pairedDiningOrder } from "../lib/receipt-register-reconciliation";
{
  const raw="Cafe\nwww.cafe.com\n04/16/21\nOrdered:\n1 Apple Juice $4.00\n2 Tomato Soup $8.00\nDine In Charge (10.00%)\n$1.20\nSubtotal $13.20\nTax $0.80\nTotal $14.00";
  const bill=(s:string)=>({...echoed,billDate:"2021-04-16T00:00:00.000Z",items:[],currency:"USD",total:"14.00",tax:"0.80",receiptText:opticalText(s)});
  const paired=(s:string)=>pairedDiningOrder(bill(raw),bill(s));
  const shifted=raw.replace("1 Apple Juice $4.00\n2 Tomato Soup $8.00","$4.00\n1 Apple Juice $8.00\n2 Tomato Soup");
  assert.equal(paired(shifted)?.items[1].amount,"8.00");
  assert.equal(paired(shifted)?.requiresReview,true);
  for(const bad of [shifted.replace("8.00","9.00"),shifted.replace("Tomato","Potato"),shifted.replace("04/16","05/16"),shifted+"\nPaid 16.00"]){
    assert.equal(paired(bad),null);
  }
}
{
  const text="Cafe\nGUEST CHECK\nDate: 16/04/21\nQty Code Item Description Price\nTea 4.00\n2x Soup 6.00\nSC 1.00\nTotal: £11.00";
  const bill=(s:string)=>({...echoed,billDate:"2021-04-16T00:00:00.000Z",items:[],currency:"GBP",total:"11.00",tax:null,receiptText:opticalText(s)});
  const paired=(s:string)=>pairedRegisterPreview(bill(text),bill(s));
  assert.equal(paired(text)?.items[1].amount,"6.00");
  assert.equal(paired(text)?.items[1].quantity,2);
  assert.equal(paired(text)?.serviceCharge,"1.00");
  assert.equal(paired(text)?.requiresReview,true);
  for(const bad of [text.replace("Tea","Coffee"),text.replace("SC 1","SC 2"),text.replace("2x","3x"),text+"\nCash 12.00"]){
    assert.equal(paired(bad),null);
  }
}
import { pairedHeader } from "../lib/receipt-paired-header";
{
  const text="Copper\n123 Oak Street\nBoston, MA 02110\n05/21/12 9:33 PM";
  const bill=(s:string)=>({...registerRead,merchantName:"Cooper",billDate:"2012-05-12T00:00:00.000Z",receiptText:opticalText(s)});
  const pair=(s:string)=>pairedHeader(bill(text),{...bill(s),billDate:null},{merchant_raw:"Cooper"});
  assert.equal(pair(text).merchantName,"Copper");
  assert.equal(pair(text).billDate?.slice(0,10),"2012-05-21");
  assert.equal(pair(text).requiresReview,true);
  assert.equal(pair(text.replace("Copper","Cooper")).merchantName,"Cooper");
  assert.equal(pair(text+"\nExpires 05/21/12").billDate,bill(text).billDate);
  assert.equal(pair(text.replace("9:33","8:33")).billDate,bill(text).billDate);
  const named=text.replace("05/21/12","Jun 26, 15");
  const p={...bill(named),billDate:"2026-06-01T00:00:00.000Z"};
  assert.equal(pairedHeader(p,{...p,billDate:null},{transaction_date:"2015-06-26"}).billDate?.slice(0,10),"2015-06-26");
  assert.equal(pairedHeader(p,{...p,billDate:null},{transaction_date:"2015-06-25"}).billDate,p.billDate);
}
import { pairedInclusiveVat } from "../lib/receipt-inclusive-vat";
import { recoverPricedProof } from "../lib/receipt-priced-proof";
{
  const text = "Cafe\nLondon SW1A 1NY\n+44 123\nCustomer Check #19\nOpen :02/09/2020 21:18\nItem Amount\nTea 5.00\nCake 7.00\nTotal Items 2\nSub total £ 12.00\nService Charge £ 1.20\nSub total £ 13.20\nVAT 20% £ 2.00\nGrand Total £ 13.20\nService Charge Included";
  const bill = (s:string) => ({...echoed, currency:"GBP", total:"13.20", subtotal:"12.00", tax:"2.00", serviceCharge:"1.20", items:[], billDate:null, receiptText:opticalText(s)});
  const shifted = text.replace("Tea 5.00\nCake 7.00","5.00\nTea 7.00\nCake");
  const read = (s:string) => pairedInclusiveVat(bill(text),bill(s));
  assert.equal(read(shifted)?.items[1].amount,"7.00");
  assert.equal(read(shifted)?.tax,null);
  assert.equal(read(shifted)?.requiresReview,true);
  for (const bad of [shifted.replace("Tea 7.00\nCake","Tea Cake 7.00"),text.replace("VAT 20","VAT 10"),text+"\nGrand Total £ 15.20",text+"\nExtra 1.00",text.replace("#19","#20")]) assert.equal(read(bad),null);
}
{
  const bill = (s:string) => ({...registerRead,subtotal:"10.00",tax:"0.75",receiptText:opticalText(s)});
  const sale = "Cafe\n2 Soup $12.00\n1 Comp Item ($2.00)\nNet Total: $10.00\nTax $0.75\nTOTAL : $10.75\nAmount Due: $10.75";
  const visual = {currency:"USD",total:10.75,subtotal:10,tax:0.75,line_items:[{description:"Soup",quantity:2,amount:12},{description:"Comp Item",amount:-2}]};
  const p=bill(sale);
  const read=(s:string)=>recoverPricedProof(p,bill(s),visual);
  assert.equal(read(sale).discount,"2.00");
  assert.equal(read(sale).items[0].quantity,2);
  assert.equal(read(sale).requiresReview,true);
  for(const bad of [sale.replace("2 Soup","1 Soup"),sale.replace("($2.00)","$2.00"),sale+"\nExtra 1.00",sale.replace("Due: $10","Due: $20")]) assert.equal(read(bad),p);
  const sku="Soup 123456789012 10.00 T\nSUBTOTAL 10.00\nTAX 1 7.500 %\n0.75\nTOTAL 10.75\nDEBIT TEND 10.75\nCHANGE DUE 0.00\n# ITEMS SOLD 1";
  const q=bill(sku);
  const single=(s:string)=>recoverPricedProof(q,bill(s),{...visual,line_items:[{description:"Soup",amount:10},{description:"Tax",amount:0.75}]});
  assert.equal(single(sku).items.length,1);
  assert.equal(single(sku).tax,"0.75");
  assert.equal(single(sku+"\nExtra 1.00"),q);
  assert.equal(single(sku+"\nTOTAL 11.75"),q);
}
{
  const fee = (receiptText:string) => receiptAdjustmentItems([{description:"Tea",amount:"20"}],{total:"22.50",serviceCharge:"2.50",receiptText});
  assert.equal(fee("Optional Service 12.50% 2.50")[0].description,"Optional Service 12.50%");
  assert.equal(fee("Dine In Charge (12.50%)\n$2.50")[0].description,"Dine In Charge (12.50%)");
  assert.equal(fee("Optional Service 15% 2.50")[0].description,"Service Charge");
  assert.equal(fee("Dine In Charge (12.50%)\nTax\n$2.50")[0].description,"Service Charge");
  const line="Service Charge @ 12.5% £2.50";
  assert.equal(fee(opticalText(line))[0].description,"Service Charge @ 12.5%");
  assert.equal(fee(line+"\n"+line)[0].description,"Service Charge");
  assert.equal(fee(line.replace("£2.50","£2.51"))[0].description,"Service Charge");
}
{
  const raw="Cafe\nshop.co.uk\n03/04/2020 11:23:43\nTea £5.00";
  const bill=(s:string)=>({...registerRead,currency:"GBP",billDate:null,receiptText:opticalText(s)});
  const read=(s:string)=>pairedHeader(bill(raw),bill(s),{}).billDate;
  assert.equal(read(raw.replace("03/","o3/"))?.slice(0,10),"2020-04-03");
  for(const bad of [raw.replace("03/","05/"),raw.replace(".uk",".us"),raw+"\nExpiry 03/04/2021"]) assert.equal(read(bad),null);
}
{
  const bill=(s:string)=>({...registerRead,billDate:null,receiptText:opticalText(s)});
  const raw="Corner Cafe\nJul05'19 05:53PM\nDate: 7-5-19";
  const read=(s:string)=>pairedHeader(bill(raw),bill(s),{}).billDate;
  assert.equal(read(raw.replace("Jul","Ju1"))?.slice(0,10),"2019-07-05");
  for(const bad of [raw.replace("7-5","5-7"),raw.replace("53PM","53AM"),raw+"\nExpiry 07/06/19"]) assert.equal(read(bad),null);
  const stamp="Town OH 43040\n04/05/19 09:43:20\n04/05/19 09:43:21";
  const repeated=(s:string)=>pairedHeader(bill(stamp),bill(s),{transaction_date:"2019-04-05"}).billDate;
  assert.equal(repeated(stamp+"\nDEBIT TEND 3.4.50")?.slice(0,10),"2019-04-05");
  for(const bad of [stamp.replace("04/05","05/04"),stamp.replace("OH","ON"),stamp+"\n04/06/19",stamp+"\nValid until 3.4.50"]) assert.equal(repeated(bad),null);
}
{
  const tax=(receiptText:string)=>receiptAdjustmentItems([{description:"Bread",amount:"10.00"}],{total:"10.75",tax:"0.75",receiptText})[0].description;
  assert.equal(tax("Sales Tax (7.5%) $0.75"),"Tax");
  assert.equal(tax("WA Sales Tax (7.5%) $0.75"),"WA Sales Tax (7.5%)");
  assert.equal(tax("WA Sales Tax (8%) $0.75"),"Tax");
  assert.equal(tax("WA Sales Tax (7.5%) $0.75\nSales Tax (7.5%) $0.75"),"Tax");
}
import { pairedGstTable } from "../lib/receipt-paired-gst";
{
  const text="Oak Cafe\n2020-02-03 12:34:56\n2 Soup 12.00\n1 Tea 8.00\nSubtotal: 20.00\nGST (7% of 22.00): 1.54\nService Charge (10%): 2.00\nRounding adjustment: 0.01\nTotal: 23.55\nAmount Due: 23.55\nSingapore 123456";
  const bill=(s:string)=>({...registerRead,merchantName:"Oak Cafe",currency:"SGD",billDate:"2020-02-03T00:00:00.000Z",subtotal:"20.00",tax:null,serviceCharge:"2.00",total:"23.55",receiptText:opticalText(s)});
  const pair=(s:string)=>pairedGstTable(bill(text),bill(s));
  const recovered=pair(text.replace("Tea 8.00","Tea B.00"));
  assert.equal(recovered?.items[0].quantity,2);
  assert.equal(recovered?.items[0].description,"2 × Soup");
  assert.equal(recovered?.items[0].amount,"12.00");
  assert.equal(recovered?.tax,"1.54");
  assert.equal(recovered?.requiresReview,true);
  for(const bad of [text.replace("Tea 8","Tea 9"),text.replace("2 Soup","1 Soup"),text.replace("7%","8%"),text.replace("22.00","23.00"),text.replace("Singapore","London"),text+"\nPaid 24.00"])assert.equal(pair(bad),null);
}
import { pairedInclusiveGst } from "../lib/receipt-inclusive-gst";
{
  const head="Welcome to Oak Grill\nABN: 10 000 000 032\nTAX INVOICE\nOrder 7 15/05/2021 19:40:23\n";
  const a=head+"QTY ITEM TOTAL\n1 Soup 7.00\n1 Tea 4.00\nSubtotal 11.00\nDine-In Total (incl GST) 11.00\nEFTPOS 11.00\nTOTAL INCLUDES GST OF 1.00";
  const b=a.replace("QTY ITEM TOTAL","TOTAL\nQTY ITEM");
  const bill=(s:string)=>({...registerRead,merchantName:null,currency:"AUD",total:null,subtotal:null,tax:null,billDate:null,receiptText:opticalText(s)});
  const read=(s:string)=>pairedInclusiveGst(bill(a),bill(s));
  assert.equal(read(b)?.total,"11.00");
  assert.equal(read(b)?.tax,null);
  assert.equal(read(b)?.items.length,2);
  assert.equal(read(b)?.requiresReview,true);
  for(const bad of [b.replace("032","033"),b.replace("7.00","8.00"),b.replace("Tea","Coffee"),b+"\nExtra 1.00",b.replace("15/05","16/05")])assert.equal(read(bad),null);
  assert.equal(pairedInclusiveGst(bill(a.replace("Soup 7.00","Soup")),bill(b)),null);
}
{
  const p={...registerRead,merchantName:"Baker's",items:[{description:"Bakers Pie",amount:"3.00"},{description:"Bakers Tea",amount:"2.00"},{description:"Bekers Soup",amount:"4.00"}]};
  const read=(s:string)=>pairedHeader(p,{...p,receiptText:opticalText(s)},{merchant_raw:"Baker's"});
  assert.equal(read("Bakers Soup").items[2].description,"Bakers Soup");
  assert.equal(read("Bakers Salad").items[2].description,"Bekers Soup");
  assert.equal(read("Bakers Soup\nBekers Soup").items[2].description,"Bekers Soup");
}
import {pairedCardRecap,reviewCurrencyRecap} from "../lib/receipt-paired-recap";
{
  const text="Oak Cafe\nTown CA 94010\n1 x Soup 10.00\nSUBTOTAL 10.00\nTAX 2 0.75\nSUBTOTAL\n10.75\nCredit Card 10.75\nBILL 111\nRegister 04/21/2020 02:30 PM";
  const bill=(s:string)=>({...registerRead,merchantName:"Oak Cafe",total:null,subtotal:"10.00",tax:"0.75",billDate:null,receiptText:opticalText(s)});
  const pair=(s:string)=>pairedCardRecap(bill(text),bill(s));
  assert.equal(pair(text.replace("04/21","0421"))?.total,"10.75");
  assert.equal(pair(text)?.items.length,2);
  assert.equal(pair(text)?.items[1].description,"TAX 2");
  assert.equal(pair(text)?.requiresReview,true);
  for(const bad of [text.replace("Soup 10","Soup 11"),text.replace("Card 10","Card 11"),text.replace("111","112"),text+"\nTOTAL 20.00",text.replace("04/21","04/22")])assert.equal(pair(bad),null);
  const net="Cafe\n2 Tea 10.00\nNET TOTAL 10.00\nS.CHRG 10% 1.00\nSub-Total 11.00\nROUNDING ADJ 0.00\nPLEASE PAY 11.00";
  const service=(s:string)=>({...bill(s),tax:null,billDate:"2020-04-21T00:00:00.000Z"});
  const p=service(net);
  const read=(s:string)=>reviewCurrencyRecap(p,service(s));
  assert.equal(read(net).total,"11.00");
  assert.equal(read(net).items[0].amount,"10.00");
  assert.ok(read(net).currencyWarning);
  const located = {...service("07000 Langkawi\nTel: 60123456789\n"+net),currency:"MYR",currencySource:"receipt_location" as const};
  const localPhone = {...service("07000 Langkaw1\nTel: 6O123456789\n"+net),currency:"USD",currencySource:"user_default" as const};
  assert.equal(reviewCurrencyRecap(located,localPhone,"ISO 4217").currencyWarning,null);
  assert.ok(reviewCurrencyRecap(located,localPhone,"IDR").currencyWarning);
  assert.equal(reviewCurrencyRecap(located,localPhone,"MYR").requiresReview,true);
  const quoted=(source_text:string)=>({currency_source_text:"Please Pay 11.00",parser_evidence:{source_text}});
  const source="07000 Langkawi\nTel: 60123456789\n"+net;
  assert.equal(reviewCurrencyRecap(located,localPhone,"USD",quoted(source)).currencyWarning,null);
  assert.ok(reviewCurrencyRecap(located,localPhone,"USD",quoted(source+"\nCurrency: USD")).currencyWarning);
  assert.ok(reviewCurrencyRecap(located,localPhone,"USD",quoted("Please Pay 11.00")).currencyWarning);
  const summary={...quoted(net),transaction_date:"2020-04-21",total:11};
  assert.equal(reviewCurrencyRecap(located,localPhone,"USD",summary).currencyWarning,null);
  assert.ok(reviewCurrencyRecap(located,localPhone,"USD",{...summary,...quoted(net+"\nCanada")}).currencyWarning);
  assert.ok(reviewCurrencyRecap(located,localPhone,"USD",{...summary,total:12}).currencyWarning);
  const balanced={...located,total:"11.00",serviceCharge:"1.00",items:[{description:"Tea",quantity:2,amount:"10.00"}]};
  assert.deepEqual(reviewCurrencyRecap(balanced,localPhone,"MYR").items.map(i=>i.description),["2 × Tea","S.CHRG 10%"]);
  assert.equal(reviewCurrencyRecap(balanced,localPhone,"USD"),balanced);
  assert.equal(read(net).requiresReview,true);
  for(const bad of [net.replace("2 Tea","3 Tea"),net.replace("10%","15%"),net+"\nPaid USD 11.00"])assert.equal(read(bad),p);
}
import {recoverExtendedCheck} from "../lib/receipt-extended-check";
import {pairedMenuCheck,retainMenuModifiers,menuSpelling} from "../lib/receipt-menu-check";
{
 const a="Oak Cafe\nTea (2 @3.00) 6.00\n(2)Lemon\nJuice (2 @2.00) 4.00\nSubtotal\n10.00\nTax\n0.75\nTotal\n10.75\nBalance Due\n10.75";
 const b="Oak Cafe\n6.00\nTea (2 @3.00)\n(2)Lemon 4.00\nJuice (2 @2.00)\n10.00\nSubtotal\n0.75\nTax\n10.75\nTotal\n10.75\nBalance Due";
 const bill=(s:string)=>({...registerRead,merchantName:"Oak Cafe",billDate:"2020-04-12T00:00:00.000Z",subtotal:"10.00",tax:"0.75",receiptText:opticalText(s)});
 const p=bill(a),read=(s:string)=>recoverExtendedCheck(p,bill(s),{merchant_raw:"Oak Cafe",total:10.75,subtotal:10,tax:0.75});
 assert.equal(read(b).items[1].description,"Juice");
 assert.equal(read(b).items[1].amount,"4.00");
 assert.equal(read(b).requiresReview,true);
 for(const bad of [b.replace("Juice","Water"),b.replace("@2.00","@3.00"),b.replace("4.00","5.00"),b+"\nPaid 12.00"])assert.equal(read(bad),p);
}
{
 const a="Oak Cafe\n1 × Soup £7.00\n1 × Tea £3.00\nItems Total £10.00\nSuggested Service Charge (10%) £1.00\nTotal to Pay £11.00\n20/04/2020 12:34:56 Bill No. 123";
 const b=a.replace("1 × Soup £7.00\n1 × Tea £3.00","1x Soup\n1x Tea £7.00\n£3.00");
 const bill=(s:string)=>({...registerRead,merchantName:"Oak Cafe",currency:"GBP",total:null,billDate:"2020-04-20T00:00:00.000Z",tax:null,serviceCharge:"1.00",receiptText:opticalText(s)});
 const read=(s:string)=>pairedMenuCheck(bill(a),bill(s));
 assert.equal(read(b)?.total,"11.00");
 assert.equal(read(b)?.items.length,3);
 assert.equal(read(b)?.requiresReview,true);
 for(const bad of [b.replace("Tea","Wine"),b.replace("£7","£8"),b.replace("123","124"),b+"\nPayment £11.00"])assert.equal(read(bad),null);
 assert.equal(menuSpelling("Quesadi11a"),"Quesadilla");
 assert.equal(menuSpelling("Soda 12345"),"Soda 12345");
}
{
 const text="Soup 6.00\nWith noodles\nTea 4.00";
 const bill=(s:string)=>({...registerRead,items:[{description:"Soup",amount:"6.00"},{description:"Tea",amount:"4.00"}],receiptText:opticalText(s)});
 const p=bill(text),read=(s:string)=>retainMenuModifiers(p,bill(s));
 assert.equal(read(text).items[0].description,"Soup · With noodles");
 assert.equal(read("6.00\nSoup\nWith noodles\n4.00\nTea").items[0].amount,"6.00");
 for(const bad of [text.replace("noodles","rice"),text.replace("Tea 4","Tea 5"),text+"\nWith noodles"])assert.equal(read(bad),p);
}

import { recoverAmountDue } from "../lib/receipt-amount-due";
{
  const raw = "Cafe\nSoup 6.00\nTea 4.00\nSUB TOTAL: 10.00\nTax 1: 0.75\nTax 2: 0.00\nAMOUNT DUE: $10.75";
  const bill = (s: string) => ({ ...registerRead, merchantName: "Cafe", total: null, subtotal: null, tax: null, receiptText: opticalText(s) });
  const visual = { currency: "USD", total: 10.75, subtotal: 10, tax: 0.75, line_items: [{ description: "Soup", amount: 6 }, { description: "Tea", amount: 4 }] };
  const p = bill(raw);
  const result = recoverAmountDue(p, bill(raw), visual);
  assert.equal(result.total, "10.75");
  assert.equal(result.tax, "0.75");
  assert.equal(result.requiresReview, true);
  assert.equal(result.receiptText, p.receiptText);
  for (const bad of [raw.replace("0.00\nAMOUNT", "0.10\nAMOUNT"), raw.replace("$10", "$11"), raw+"\nTip 1.00", raw.replace("Soup", "Refund")])
    assert.equal(recoverAmountDue(p, bill(bad), visual), p);
  const equal = bill(raw.replace("6.00", "5.00").replace("4.00", "5.00"));
  assert.equal(recoverAmountDue(equal, {...equal}, {...visual, line_items: Array(2).fill({description:"Soup",amount:5})}),equal);
  const balanced = {...p, items:result.items};
  assert.equal(recoverAmountDue(balanced,bill(raw),visual),balanced);
}
{
  const raw = "Cafe\n2 Soup 6.00\nTea 4.00\nSUB TOTAL: 10.00\nTax 1: 0.75\nAMOUNT DUE: $10.75";
  const p = {...registerRead, receiptText:opticalText(raw)};
  const read = (quantity:number, unit_price:number) => recoverAmountDue(p,{...p},{currency:"USD",total:10.75,subtotal:10,tax:0.75,line_items:[{description:"Soup",quantity,unit_price,amount:6},{description:"Tea",amount:4}]});
  assert.equal(read(2,3).items.length,2);
  assert.equal(read(2,6),p);
  assert.equal(read(1,6),p);
}

import { recoverCountedGst } from "../lib/receipt-paired-gst";
import {
  alignLastMenuPrice,
  matchingFeeSummary,
} from "../lib/receipt-menu-check";
{
  const raw =
    "Oak Cafe\nQTY ITEM RM\nSoup 6.09 SR\nTea 4.00 SR\n2 SubTotal 10.00\nGST 06%: 0.60\nRounding Adj 0.00\nNet Total 10.60\nTax Summary\nSR:GST 06% 10.00 0.60";
  const bill = (t: string) => ({
    ...registerRead,
    currency: "MYR",
    total: "10.60",
    receiptText: opticalText(t),
    tax: null,
  });
  const phone = bill(raw.replace("6.09", "6.00"));
  const visual = {
    currency: "RM",
    subtotal: 10,
    tax: 0.6,
    total: 10.6,
    line_items: [
      { description: "Soup", amount: 6, confidence_score: 94 },
      { description: "Tea", amount: 4 },
    ],
  };
  const lower = {...bill(raw),backupParser:{...bill(raw).backupParser!,confidence:82}};
  const uncertain = {...visual,line_items:[{...visual.line_items[0],confidence_score:84},visual.line_items[1]]};
  assert.equal(recoverCountedGst(lower,phone,uncertain).items[0]?.amount,"6.00");
  const weak = {...lower,backupParser:{...lower.backupParser,confidence:74}};
  const repaired = recoverCountedGst(weak,phone,uncertain);
  assert.equal(repaired.items[0]?.amount,"6.00");
  assert.equal(repaired.requiresReview,true);
  assert.equal(repaired.itemAmountsNeedReview,true);
  assert.equal(recoverCountedGst(weak,phone, {...uncertain, tax:0.61}),weak);
  assert.equal(recoverCountedGst(weak,phone, {...uncertain, currency:null}),weak);
  assert.equal(recoverCountedGst(weak,phone, {...uncertain,line_items:[{...uncertain.line_items[0],confidence_score:40},uncertain.line_items[1]]}),weak);
  const drift={...uncertain,line_items:[uncertain.line_items[0],{description:"Tea",amount:8,unit_price:8,confidence_score:92}]};
  const witness=bill(raw.replace("Tea 4.00","1 Tea 4.80"));
  const restored=recoverCountedGst(lower,witness,drift);
  assert.deepEqual(restored.items.map(i=>i.amount),["6.00","4.00"]);
  assert.equal(restored.requiresReview,true);
  for(const wrong of ["Tea 8.00","Tea 4.88","Milk 4.00","Tea 4.00 SR\nTea 4.00"])
    assert.equal(recoverCountedGst(lower,bill(raw.replace("Tea 4.00",wrong)),drift),lower);
  const wrapped = (text: string) => bill(raw.replace("Tea 4.00", text+"\nTea 4.00"));
  const withSide = wrapped("2 Small rolls");
  assert.equal(recoverCountedGst(withSide, wrapped("2 Small roll"), visual).items[0]?.description, "Soup · 2 Small rolls");
  assert.equal(recoverCountedGst(withSide, phone, visual), withSide);
  const payment = wrapped("2 Card payment");
  assert.equal(recoverCountedGst(payment, payment, visual), payment);
  const noCurrency = {...uncertain,currency:null};
  assert.equal(recoverCountedGst(lower,phone,noCurrency),lower);
  const local = {...lower,receiptText:opticalText(raw.replace("Oak Cafe","Oak Cafe\nTEL +60312345678"))};
  assert.equal(recoverCountedGst(local,phone,noCurrency).items[0]?.amount,"6.00");
  assert.equal(recoverCountedGst(local,phone,{...uncertain,currency:"USD"}),local);
  assert.equal(recoverCountedGst(lower,bill(raw.replace("GST 06%: 0.60","GST 06%: 0.61")),uncertain),lower);
  const damaged={...lower,merchantName:"GARLEN CAF",receiptText:opticalText(raw.replace("Oak Cafe","GARLEN CAF"))};
  const other={...phone,merchantName:"GAREN CAR",receiptText:phone.receiptText.replace("Oak Cafe","GAREN CAR")};
  assert.equal(recoverCountedGst(damaged,other,{...uncertain,merchant_raw:"GARDEN CAR"}).merchantName,"GARDEN CAR");
  assert.equal(recoverCountedGst(damaged,other,{...uncertain,merchant_raw:"GARDEN BAR"}).merchantName,"GARLEN CAF");
  const result = recoverCountedGst(bill(raw), phone, visual);
  assert.equal(result.items[0]?.amount, "6.00");
  assert.equal(result.itemAmountsNeedReview, true);
  assert.equal(result.receiptText, bill(raw).receiptText);
  for (const bad of [
    raw.replace("2 Sub", "3 Sub"),
    raw.replace("6.09", "9.09"),
    raw.replace("10.00 0.60", "10.09 0.60"),
    raw + "\nTip 1.00",
    raw.replace("Tea", "Deposit"),
  ]) {
    const p = bill(bad);
    assert.equal(recoverCountedGst(p, phone, visual), p);
  }
}
{
  const raw =
    "Oak Cafe\nBoston MA 02110\n08/24/2023\nSoup 6.00\nTea 4.00\nSubtotal 10.00\nTax 0.75\nDelivery Fee 1.00\nTotal 11.75\nBalance Due 11.75";
  const tokens = [
    "Oak Cafe",
    "08/24/2023",
    "Soup",
    "6.00",
    "Tea",
    "4.00",
    "Subtotal",
    "10.00",
    "Tax",
    "0.75",
    "Delivery Fee",
    "1.00",
    "Total",
    "11.75",
    "11.75",
  ];
  const receiptText = (confidence: number) =>
    encodeLocalReceiptOcr({
      text: raw,
      opticalLines: tokens.map((text, i) => ({
        text,
        box: [0.1, i / 20, 0.4, i / 20 + 0.03],
        confidence,
      })),
    });
  const p = {
    ...registerRead,
    merchantName: "Oak Cafe",
    billDate: "2023-08-24",
    receiptText: receiptText(0.99),
    total: "11.75",
    subtotal: "10.00",
    tax: null,
    items: [
      { description: "Soup", amount: "6.00" },
      { description: "Tea", amount: "4.00" },
    ],
  };
  const phone = { ...p, receiptText: opticalText(raw.replace("Tea", "Te a")) };
  assert.equal(
    matchingFeeSummary(p, phone)?.items.at(-1)?.description,
    "Delivery Fee",
  );
  assert.equal(
    matchingFeeSummary({ ...p, receiptText: receiptText(0.6) }, phone),
    null,
  );
  assert.equal(
    matchingFeeSummary(p, {
      ...phone,
      receiptText: opticalText(raw.replace("4.00", "5.00")),
    }),
    null,
  );
  assert.equal(
    matchingFeeSummary(p, {
      ...phone,
      receiptText: opticalText(raw + "\nTip 2.00"),
    }),
    null,
  );
}
{
  const rows = [
    ["Soup", "1.00"],
    ["Toast", "2.00"],
    ["Juice", "3.00"],
    ["Side salad", "4.00"],
  ];
  const p = {
    ...registerRead,
    total: "10.75",
    tax: "0.75",
    items: rows.map(([description, amount]) => ({ description, amount })),
  };
  const box = (text: string, x: number, y: number) => ({
    text,
    box: [x, y, x + 0.18, y + 0.02],
    confidence: 0.99,
  });
  const receiptText = (y: number, source: string) =>
    encodeLocalReceiptOcr({
      text: source,
      opticalLines: [
        ...rows.map(([name], i) => box(name, 0.1, 0.1 + i * 0.1)),
        box("1 Pizza", 0.1, 0.5),
        box("Subtotal", 0.1, 0.7),
        ...rows.map(([, amount], i) =>
          box(amount, 0.72, i === 3 ? y : 0.1 + i * 0.1),
        ),
        box("10.00", 0.72, 0.7),
      ],
    });
  const bill = { ...p, receiptText: receiptText(0.51, "Server OCR") };
  const fixed = alignLastMenuPrice(bill, {
    ...p,
    receiptText: receiptText(0.52, "Phone OCR"),
  });
  assert.equal(fixed.items.at(-1)?.description, "Pizza");
  assert.equal(fixed.items.at(-1)?.amount, "4.00");
  assert.equal(
    alignLastMenuPrice(bill, {
      ...p,
      receiptText: receiptText(0.41, "Phone OCR"),
    }),
    bill,
  );
}
{
  const bill = (name: string) => ({
    ...registerRead,
    merchantName: name,
    receiptText: opticalText(name + "\nSoup 10.00"),
  });
  const p = bill("Markct Housc");
  const visual = { merchant_raw: "Market House" };
  assert.equal(
    corroborateMerchant(p, bill("Market Huse"), visual).merchantName,
    "Market House",
  );
  assert.equal(corroborateMerchant(p, bill("Market Housc"), visual), p);
  assert.equal(
    corroborateMerchant(p, bill("Market Huse"), {
      merchant_raw: "Market Horse",
    }),
    p,
  );
}
{
  const raw = "Soup 6.00\nWith noodles\nFood Subtotal: 6.00";
  const p = {
    ...registerRead,
    receiptText: opticalText(raw),
    items: [{ description: "Soup", amount: "6.00" }],
  };
  const read = (s: string) =>
    retainMenuModifiers(p, { ...p, receiptText: opticalText(s) });
  assert.equal(read(raw).items[0].description, "Soup · With noodles");
  assert.equal(read(raw.replace(": 6.00", ": 9.00")), p);
}

import { matchingSingleCardSale } from "../lib/receipt-menu-check";
{
  const raw = "Oak Cafe\nBoston MA 02110\nCheck #18\nOrdered: 8/24/23 8:25 PM\n1 Pizza $10.00\nBlack 0lives\nSubtotal $10.00\nTax $0.75\nTotal $10.75\nTransaction Type Sale\nAuthorization Approved";
  const bill = (s: string) => ({
    ...registerRead,
    merchantName: "Oak Cafe",
    billDate: "2023-08-24",
    tax: "0.75",
    receiptText: opticalText(s),
  });
  const read = (s: string) => matchingSingleCardSale(bill(raw), bill(s));
  const result = read(raw.replace("0lives", "01lives"));
  assert.equal(result?.items[0].description, "1 Pizza · Black Olives");
  assert.equal(result?.subtotal, "10.00");
  assert.equal(result?.itemAmountsNeedReview, true);
  for (const bad of [
    raw.replace("8/24", "8/25"),
    raw.replace("Pizza", "Soup"),
    raw.replace("Approved", "Declined"),
    raw.replace("10.75", "11.75"),
    raw + "\nTip $1.00",
  ]) assert.equal(read(bad), null);
}

import { pairedBarcodeSale } from "../lib/receipt-paired-gst";
{
  const raw = "MARKET Shop\nMARKET Retail\nInvoice 13579\nRM\nITEM # 4006381333931\nCoffee 1 10.60S\nSUBTOTAL 10.60\nTOTAL(INCL GST) 10.60\nCASH 11.00\nCHANGE DUE 0.40\nITEMS PURCHASED: 1\nGST AMT (RM) TAX\n6% 10.00 0.60";
  const bill = (s: string) => ({ ...registerRead, merchantName: "MARKET Retail", currency: "MYR", billDate: "2024-01-12", subtotal: "10.60", total: "10.60", tax: null, receiptText: opticalText(s) });
  const witness = bill(raw.replace("MARKET Shop", "MARKET"));
  const read = (s: string) => pairedBarcodeSale(bill(s), witness);
  assert.equal(read(raw)?.items[0].amount, "10.60");
  assert.equal(read(raw)?.merchantName, "MARKET");
  assert.equal(editableReceiptItems(read(raw)!).length, 1);
  for (const bad of [
    raw.replace("3931", "3932"),
    raw.replace("0.40", "0.45"),
    raw.replace("6%", "7%"),
    raw.replace("PURCHASED: 1", "PURCHASED: 2"),
    raw + "\nRefund 10.60",
  ]) assert.equal(read(bad), null);
  const invalid = raw.replace("3931", "3932");
  assert.equal(pairedBarcodeSale(bill(invalid), bill(invalid.replace("Shop", "Store"))), null);
}

{
  const visual = { transaction_date: "2018-03-18" };
  const read = (server: string, phone: string) => corroboratePurchaseTimestamp(
    { ...registerRead, billDate: null, receiptText: opticalText(server),
      backupParser: { ...registerRead.backupParser!, schemaValidated: true, confidence: 92 } },
    { ...registerRead, billDate: null, receiptText: opticalText(phone) },
    visual,
  );
  const stamp = "Mar09'18 8:20PM";
  const corrected = read(stamp, "MARO9 18 8:20PM");
  assert.equal(corrected.billDate?.slice(0, 10), "2018-03-09");
  assert.equal(corrected.requiresReview, true);
  assert.equal(read("29FEB 20 8:20PM", "29FEB 20 8:20PM").billDate?.slice(0, 10), "2020-02-29");
  for (const other of ["Mar08 18 8:20PM", "Mar09 18 8:21PM", "Expires\n" + stamp, stamp + "\n04/15/2018"]) {
    assert.equal(read(stamp, other).billDate, null);
  }
  for (const invalid of ["29FEB 19 8:20PM", "MARO9 18 8:20PM", "Mar09 18"]) {
    assert.equal(read(invalid, invalid).billDate, null);
  }
}

import { recoverInclusiveFee } from "../lib/receipt-amount-due";
{
  const text = "Cafe\nBurger 5.90\nTea 4.00\nServ.Charge(2%) 0.20\nSub/Ttl 10.20\nTax 0.80\nTotal 11.00\nCash 11.00";
  const phone = text.replace("5.90", "6.00");
  const read = (t: string) => ({ ...registerRead, total: null, receiptText: opticalText(t) });
  const visual = {
    currency: "USD", total: 11, subtotal: 10.2, service_charge: 0.2, tax: 0.8,
    line_items: [{ description: "Burger", amount: 6.10 }, { description: "Tea", amount: 4 }],
  };
  const first = read(text.replace("5.90", "6.10"));
  const withBurger = (amount:number)=>({...visual,line_items:[{description:"Burger",amount},visual.line_items[1]]});
  assert.equal(recoverInclusiveFee(first,read(phone),withBurger(6)).total,"11.00");
  assert.equal(recoverInclusiveFee(first,read(phone),withBurger(9)),first);
  const menu = (price:string, last="Coffee") => read(text.replace("5.90",price).replace("Tea 4.00","Tea 1.00\n"+last+" 3.00"));
  const prefix = {...visual,line_items:[visual.line_items[0],{description:"Tea",amount:1}]};
  const primary=menu("6.10");
  assert.equal(recoverInclusiveFee(primary,menu("6.00"),prefix).items[2]?.description,"Coffee");
  assert.equal(recoverInclusiveFee(primary,menu("6.00","Waffle"),prefix),primary);
  const conflict={...prefix,line_items:[...prefix.line_items,{description:"Water",amount:null}]};
  assert.equal(recoverInclusiveFee(primary,menu("6.00"),conflict),primary);
  const recovered = recoverInclusiveFee(first, read(phone), visual);
  assert.equal(recovered.total, "11.00");
  assert.equal(recovered.items[0].amount, "6.00");
  assert.equal(recovered.subtotal, "10.00");
  assert.equal(recovered.serviceCharge, "0.20");
  assert.equal(recovered.itemAmountsNeedReview, true);
  for (const wrong of ["6.01", "6.10", "5.99"]) {
    assert.equal(recoverInclusiveFee(first, read(phone.replace("6.00", wrong)), visual), first);
  }
  for (const bad of [phone.replace("Burger", "Cake"), phone.replace("Cash 11", "Cash 12"),
    phone.replace("2%", "5%"), phone.replace("4.00", "4.01")]) {
    assert.equal(recoverInclusiveFee(first, read(bad), visual), first);
  }
}

import { weekdayRegisterDate } from "../lib/receipt-date-evidence";
{
  const stamp = "Sat 2/09/19 5:30pm";
  assert.equal(weekdayRegisterDate(stamp)?.slice(0, 10), "2019-02-09");
  assert.equal(weekdayRegisterDate("SAT 09/2/2019 5:30p")?.slice(0, 10), "2019-02-09");
  assert.equal(weekdayRegisterDate("Wed 2/09/19 5:30pm"), null);
  assert.equal(weekdayRegisterDate("Tue 1/7/25 5:30pm"), null);
  assert.equal(weekdayRegisterDate(stamp + "\n12/15/19"), null);
  assert.equal(weekdayRegisterDate("Expires\n" + stamp), null);
}

import { recoverGrossPriceTable } from "../lib/receipt-inclusive-vat";
{
  const body = "2 Juice 4.00 8.00\nCake 3.00 3.00";
  const text = "NOTE\n" + body + "\nTOTAL EURO *11.00\nH.T TVA 10% 10.00\nDONT TVA 10% *1.00\nTOTAL TTC 10% *11.00";
  const read = (t: string) => recoverGrossPriceTable({
    ...registerRead, total: null, tax: null, currencySource: "user_default",
    currencyMentions: [], receiptText: opticalText(t),
  });
  const result = read(text);
  assert.equal(result.currency, "EUR");
  assert.equal(result.total, "11.00");
  assert.equal(result.items[0].quantity, 2);
  assert.equal(result.tax, null);
  assert.equal(result.requiresReview, true);
  const uk = "Qty Name Price Total £\n" + body +
    "\nNet SubTotal : 10.00\nTax:\n10%VAT 1.00\nTotal to Pay: 11.00\nReceived:\nVISA 11.00";
  assert.equal(read(uk).currency, "GBP");
  for (const bad of [text.replace("2 Juice", "3 Juice"), text.replace("1.00\nTOTAL TTC","2.00\nTOTAL TTC"),
    text + "\nTip 1.00", uk.replace("VISA 11", "VISA 12"), "GBP\n" + text]) {
    assert.equal(read(bad).total, null);
  }
}

import { recoverTimedCheck } from "../lib/receipt-amount-due";
{
  const text = "2 Juice 8.00\nCake 3.00\nSub Total: 11.00\nOPEN $DISCOUNT *Discount*: 3.00\nTax 1.00\nSub Total: 9.00\nGRATUITY 10 1.10\n02/17 2:30pTOTAL : 10.10";
  const read = (t: string) => recoverTimedCheck({ ...registerRead, total: null, receiptText: opticalText(t) });
  const result = read(text);
  assert.equal(result.total, "10.10");
  assert.equal(result.items[0].amount, "8.00");
  assert.equal(result.items[0].quantity, 2);
  assert.equal(result.discount, "3.00");
  assert.equal(result.tip, "1.10");
  for (const wrong of [text.replace("9.00", "8.00"), text.replace("8.00", "4.00"),
    text.replace("10.10", "11.10"), text + "\nPaid 9.00"]) assert.equal(read(wrong).total, null);
}

{
  const read = (merchantName: string, text: string) =>
    ({ ...registerRead, merchantName, receiptText: opticalText(text) });
  const current = read("Family Restaurant", "Family Restaurant\nServer 12");
  const logo = read("Family Restaurant", "River\nFamily Restaurant\nServer 12");
  const visual = { merchant_raw: "River Family Restaurant" };
  assert.equal(corroborateMerchant(current, logo, visual).merchantName, visual.merchant_raw);
  assert.equal(corroborateMerchant(current, current, visual), current);
  const footer = read("Please come again", "River Cafe Check 555\nTable 2");
  const cafe = { merchant_raw: "River Cafe" };
  assert.equal(corroborateMerchant(footer, { ...footer }, cafe).merchantName, cafe.merchant_raw);
  assert.equal(corroborateMerchant(footer, current, cafe), footer);
}

import { pendingReceiptLines } from "../../shared/split-bill-experience";
{
  const food = {description:"Guest 1 Coffee", amount:"4.20"};
  const items = [food, {description:"Check", amount:"200.18"},
    {description:"Town, CA", amount:"906.05"}, {description:"Visa 1234 Payment", amount:"4.20"},
    {description:"Subtotal", amount:"4.20"}];
  const text = "Town, CA 90605\nCheck 20018";
  assert.deepEqual(pendingReceiptLines(items, null, text), [food]);
  assert.equal(pendingReceiptLines(items, "1118.83", text), items);
  assert.deepEqual(pendingReceiptLines(items.slice(0,3), null, "Check 2.50"), items.slice(0,3));
}
{
  const raw = "1 Beverages $3.00\nLime soda\nPasta $8.00";
  const other = "1 Beverages\n$3.00\nLime soda\n1 Pasta\n$8.00";
  const p = {...registerRead, total:"11.00", receiptText:opticalText(raw),
    items:[{description:"1 Beverages",amount:"3.00"},{description:"1 Pasta",amount:"8.00"}]};
  const read=(s:string)=>retainMenuModifiers(p,{...p,receiptText:opticalText(s)});
  assert.equal(read(other).items[0].description,"1 Beverages · Lime soda");
  for(const bad of [other.replace("8.00","9.00"),other.replace("Lime","Orange"),other+"\n"+other]) assert.equal(read(bad),p);
}
{
  const p={...registerRead,merchantName:"WeIcome to breakfast",receiptText:opticalText("WeIcome to breakfast\nOak Gril l")};
  const read=(s:string)=>pairedHeader(p,{...p,receiptText:opticalText(s)},{merchant_raw:"Oak Grill"});
  assert.equal(read("We lcome to breakfast\nOak GriIl").merchantName,"Oak Grill");
  assert.equal(read("Welcome to breakfast\nOak Cafe").merchantName,p.merchantName);
}
import { reviewFaintHeading } from "../lib/receipt-paired-header";
{
 const title="OLD ORCHRD CFE",district="12345 Lakeside",name="Old Orchard Cafe Bar";
 const p={...registerRead,merchantName:title,total:"12.00",billDate:"2024-03-12T00:00:00.000Z",currencyWarning:null,
   backupParser:{...registerRead.backupParser!,schemaValidated:true,confidence:97},
   receiptText:encodeLocalReceiptOcr({text:title+"\n"+district,opticalLines:[{...dateLine,text:title,confidence:.5}]})};
 const h={...p,receiptText:opticalText(district)};
 const visual={merchant_raw:name,total:12,transaction_date:"2024-03-12",parser_evidence:{source_text:name+"\n"+district}};
 const found=reviewFaintHeading(p,h,visual);
 assert.equal(found.merchantName,name);
 assert.equal(found.requiresReview,true);
 assert.equal(found.receiptText,p.receiptText);
 const street={...visual,parser_evidence:{source_text:name+"\nHigh Street, "+district}};
 assert.equal(reviewFaintHeading(p,h,street).merchantName,name);
 assert.equal(reviewFaintHeading(p,h,{...visual,parser_evidence:{source_text:name+"\nOther Road, 99999 Other\n"+district}}),p);
 assert.equal(reviewFaintHeading(p,h,{...visual,total:13}),p);
 assert.equal(reviewFaintHeading(p,h,{...visual,parser_evidence:{source_text:name}}),p);
 assert.equal(reviewFaintHeading(p,{...h,receiptText:opticalText("99999 Other")},visual),p);
 const clear={...p,receiptText:encodeLocalReceiptOcr({text:title+"\n"+district,opticalLines:[{...dateLine,text:title,confidence:.95}]})};
 assert.equal(reviewFaintHeading(clear,h,visual),clear);
}

import { reviewDamagedHeading } from "../lib/receipt-paired-header";
{
 const name="Garden Bistro and Cafe",title="Garden Bstro ard Cafe";
 const p={...registerRead,merchantName:title,total:"12.00",currencyWarning:null,
   backupParser:{...registerRead.backupParser!,schemaValidated:true,confidence:92},receiptText:opticalText(title)};
 const h={...p,receiptText:opticalText("Garden Bistro amd Cafe")};
 const v={merchant_raw:name,total:12,parser_evidence:{source_text:name+"\nOrder"}};
 assert.equal(reviewDamagedHeading(p,h,v).merchantName,name);
 assert.equal(reviewDamagedHeading(p,h,{...v,total:14}),p);
 assert.equal(reviewDamagedHeading(p,{...h,receiptText:opticalText("Different Restaurant")},v),p);
}

import { receiptUpsideDown } from "../lib/receipt-progressive.server";
{
  const line = (text: string, x: number, y: number) => ({
    text,
    box: [x, y, x + 0.12, y + 0.02] as [number, number, number, number],
    confidence: 0.95,
  });
  const inverted = [
    line("THANK YOU", 0.3, 0.01),
    line("Change", 0.6, 0.08),
    line("Total", 0.6, 0.15),
    line("Tax", 0.6, 0.22),
    line("Server 42", 0.5, 0.84),
    ...[0.08, 0.15, 0.22, 0.36, 0.45, 0.56].map((y) => line("3.00", 0.2, y)),
  ];
  assert.equal(receiptUpsideDown(inverted), true);
  assert.equal(receiptUpsideDown(inverted.slice(1)), false);
  assert.equal(
    receiptUpsideDown(
      inverted.map((l) => line(l.text, 1 - l.box[2], 1 - l.box[3])),
    ),
    false,
  );
}
{
  const box = (text:string,x:number,y:number,w:number,h:number) => ({
    text,box:[x,y,x+w,y+h] as [number,number,number,number],confidence:.95,
  });
  const tiltedCash = [
    ...["Cash","Tax","Food Subtotal","Bar Subtotal","Order","Table","Server","Bistro"].map(
      (s,i)=>box(s,.05+i*.1,.25,.03,.15)),
    ...["20.00","1.00","9.00","0.00"].map((s,i)=>box(s,.05+i*.1,.74,.04,.055)),
  ];
  assert.equal(receiptQuarterTurn(tiltedCash),270);
  assert.equal(receiptQuarterTurn(tiltedCash.map(l=>({...l,box:[l.box[0],1-l.box[3],l.box[2],1-l.box[1]]}))),90);
  assert.equal(receiptQuarterTurn(tiltedCash.map(l=>l.text==="Tax"?{...l,text:"Guests"}:l)),0);
  assert.equal(receiptQuarterTurn([...tiltedCash.slice(0,-1),box("0.00",.35,.21,.04,.055)]),0);
}
