import { cleanSettlementSeller, hasUnverifiedGrabPickupDate } from "../lib/receipt-merchant-evidence";
import { hasConflictingGrabRideSeller } from "../lib/receipt-merchant-evidence";
import assert from "node:assert/strict";
import { parseReceiptText, parseReceiptPhotoText } from "../lib/split-bill";
import { normalizedReceiptMerchant, readReceiptMerchantEvidence, reconcileReceiptMerchant } from "../lib/receipt-merchant-evidence";

const body = [
  "OFFICIAL RECEIPT", "Date: 2026-11-15", "Qty Description Amount",
  "1 Espresso PHP 185.00", "TOTAL PHP 185.00", "CARD PHP 185.00",
].join("\n");
const make = (header: string, footer = "") => [header, body, footer].filter(Boolean).join("\n");
const roles = [
  "Branch: Uptown Manila",
  "Terminal operator: Regional Merchant Systems Corporation",
  "Payment provider: PayMongo",
  "Franchisee: Twelve Pines Food Ventures Corporation",
].join("\n");
const explicit = make(roles + "\nTrade name: HARBOUR COFFEE 103");
assert.equal(parseReceiptText(explicit).merchantName, "HARBOUR COFFEE 103");
assert.equal(parseReceiptText(make(roles + "\nMerchant name: Twelve Pines Inc.\nTrade name: HARBOUR COFFEE 103")).merchantName,
  "HARBOUR COFFEE 103", "The trade name takes precedence over the registered seller name");
const namedHeader = make("HARBOUR COFFEE\n" + roles, "Printed by Printer Services Corporation");
assert.equal(parseReceiptText(namedHeader).merchantName, "HARBOUR COFFEE");
assert.equal(parseReceiptText(make("HARBOUR COFFEE\nOperated by Twelve Pines Food Ventures\nPayment processor: Stripe")).merchantName, "HARBOUR COFFEE");
assert.equal(parseReceiptText(make("Operated by Twelve Pines Food Ventures", "POS provider:\nPrinter Services Corporation")).merchantName, "Twelve Pines Food Ventures");
assert.equal(parseReceiptText(make(roles.replace(/\nFranchisee:.*/, ""))).merchantName, null, "Infrastructure alone cannot identify the seller");
assert.equal(readReceiptMerchantEvidence(make("BRANCH COFFEE COMPANY")).hasRoles, false, "Branch can be part of the seller's own name");
assert.equal(parseReceiptText(make("Merchant: Maya\nPayment provider: Stripe")).merchantName, "Maya", "An explicitly named seller may also be a payment brand");
assert.equal(parseReceiptText(make("Merchant: Harbour Coffee\nSeller: Bay Coffee")).merchantName, null, "Conflicting seller labels require review");
assert.equal(parseReceiptText(make("HARBOUR COFFEE\nPayment provider: Stripe", "Merchant: Last Page Rewards")).merchantName, "HARBOUR COFFEE", "Footer marketing cannot become an explicit seller");
assert.equal(readReceiptMerchantEvidence(make("Merchant ID: 123456")).explicit, null);

const model = { merchant_raw: "Regional Merchant Systems Corporation", merchant_clean: "Regional Merchant", total: 185 };
assert.deepEqual(reconcileReceiptMerchant(model, namedHeader, "HARBOUR COFFEE"), {
  merchant_raw: "HARBOUR COFFEE", merchant_clean: "HARBOUR COFFEE", total: 185,
});
assert.equal(reconcileReceiptMerchant({ ...model, merchant_raw: null, merchant_clean: null }, namedHeader, "HARBOUR COFFEE").merchant_raw, "HARBOUR COFFEE");
assert.equal(reconcileReceiptMerchant(model, namedHeader, "An unrelated shop").merchant_raw, null);
assert.equal(reconcileReceiptMerchant({ ...model, merchant_raw: "Uptown Manila" }, explicit, null).merchant_raw, "HARBOUR COFFEE 103");
assert.equal(reconcileReceiptMerchant({ ...model, merchant_raw: "Unlabeled Seller" }, namedHeader, null).merchant_raw, "Unlabeled Seller",
  "An unrelated optical candidate does not replace a visual seller without role evidence");
console.log("PASS receipt merchant roles, branch suffixes, provider exclusions, issuer fallback and ambiguous sellers");

const misreadToll = { merchant_raw: "HANILA NORTH TOLLHAYS CORP.", merchant_clean: "HANILA NORTH TOLLHAYS CORP." };
const tollHeader = "HANILA NORTH TOLLHAYS CORP.\nTIN: 004-984-946-000\nOFFICIAL RECEIPT";
assert.deepEqual(reconcileReceiptMerchant(misreadToll, tollHeader, null),
  { ...misreadToll, merchant_clean: "Manila North Tollways Corp." });
assert.deepEqual(reconcileReceiptMerchant(misreadToll, tollHeader.replace("946", "945"), null), misreadToll);
assert.deepEqual(reconcileReceiptMerchant(misreadToll, tollHeader.replace("HANILA", "OTHER"), null), misreadToll);

const rideSummary = "Total\nPHP 211.00\nCash\nView details\nGrabTaxi\nReport An Issue";
assert.equal(normalizedReceiptMerchant("Rate your driver", rideSummary), "Grab");
assert.equal(normalizedReceiptMerchant("Taxi supplier", rideSummary.replace("GrabTaxi", "Taxi")), null);
assert.equal(normalizedReceiptMerchant("Seller", "ACE HARDWARE\nGift certificate"), null);
assert.equal(normalizedReceiptMerchant("Seller", "ACE HARDWARE\nCall-collect.acehardware.ph"), "ACE Hardware");
assert.equal(normalizedReceiptMerchant("Seller", "ROBINCON'S SUPERMARKEY CORPORATLON\nKOBINSONS PLACE-ILOCOS\nSales Invoice"), "Robinsons Supermarket");
assert.equal(normalizedReceiptMerchant("Seller", "Neighboring store\nROBINSONS PLACE-ILOCOS\nSales Invoice"), null);
const joinedRideRows = rideSummary.replace("Total\nPHP 211.00", "Total P211.00").replace("View details", "View details >d");
assert.equal(normalizedReceiptMerchant("Help us improve your experience", joinedRideRows), "Grab");
assert.equal(normalizedReceiptMerchant("Hardware", "ACE HAROWARE\nCALL-COLLECT.ACEHARDWARE.PH"), "ACE Hardware");
assert.equal(normalizedReceiptMerchant("Shop", "ROBINFON S SUPERIAARKEL CORPORATION\nCash\nRobinson s Supermarket\nSales lnvoice"), "Robinsons Supermarket");

const walletRide = ["Booking ID: A-123", "Help us improve your Grab experience", "Total Paid (", "P1,330.00", "GCash", "View details", "GrabCar 4-Seater", "Report An Issue"].join("\n");
assert.equal(parseReceiptPhotoText(walletRide, "PHP").merchantName, "Grab");
assert.notEqual(parseReceiptPhotoText(walletRide, "PHP").receiptType, "wallet_transfer");
assert.equal(normalizedReceiptMerchant(null, walletRide.replace("GrabCar 4-Seater", "Pickup location")), null);
assert.equal(parseReceiptPhotoText("GCash\nExpress Send\nTotal Amount Sent PHP 100.00", "PHP").receiptType, "wallet_transfer");
const damagedRegister = ["City Cafe", "SERTA! Nn. 281574047", "MTN. Nn. 19110417217417439", "1 Coffee 25.00", "1 Bread 50.00"].join("\n");
assert.equal(parseReceiptPhotoText(damagedRegister, "PHP").total, null);

assert.equal(hasConflictingGrabRideSeller(walletRide, 1330, "Rating prompt"), true);
assert.equal(hasConflictingGrabRideSeller(walletRide, 1200, "Rating prompt"), false);
assert.equal(hasConflictingGrabRideSeller(walletRide, 1330, "Grab"), false);
assert.equal(hasConflictingGrabRideSeller(walletRide.replace("Total Paid (", "Total\nView details"), 1330, "Driver"), true);

const settlementForm = "In settlement of the following:\nACACIA CAFE, INC.\nAmount\n12 Rizal Ave., Manila\nVAT Reg. TIN: 123-456-789-000\nOFFICIAL RECEIPT\nReceived from\nBUYER COMPANY";
assert.equal(readReceiptMerchantEvidence(settlementForm).explicit, "ACACIA CAFE, INC.");
assert.equal(parseReceiptText(settlementForm).merchantName, "ACACIA CAFE, INC.");
assert.equal(readReceiptMerchantEvidence(settlementForm.replace("123-456-789-000", "unreadable")).explicit, null);
assert.equal(readReceiptMerchantEvidence(settlementForm.replace("12 Rizal Ave., Manila", "Cash")).explicit, null);
assert.equal(readReceiptMerchantEvidence(settlementForm.replace("ACACIA CAFE, INC.", "СAFE ACACIA")).explicit, null);
assert.equal(readReceiptMerchantEvidence(settlementForm + "\nOTHER COMPANY\n12 Ash Street\nTIN: 234-567-890").explicit, "ACACIA CAFE, INC.");
assert.notEqual(parseReceiptText("In settlement of the following:\nInvoice No.\nTotal 50.00").merchantName, "In settlement of the following:");

const joinedSettlement = settlementForm.replace("following:\nACACIA", "following: ACACIA");
const joinedSeller = joinedSettlement.split("\n")[0];
assert.equal(cleanSettlementSeller(joinedSeller, joinedSettlement), "ACACIA CAFE, INC.");
assert.equal(cleanSettlementSeller(joinedSeller, settlementForm), "ACACIA CAFE, INC.");
assert.equal(cleanSettlementSeller(joinedSeller, joinedSettlement.replace("123-456-789", "unreadable")), null);
assert.equal(cleanSettlementSeller(joinedSeller, "Seller: SOMEONE ELSE\n" + joinedSettlement), null);
assert.equal(cleanSettlementSeller("In settlement of the following: TOTAL SALES", settlementForm), null);

const paidRide = "GrabCar 4-Seater\nHope you enjoyed\nyour ride!\nBooking ID: A-TEST\nTotal Paid\nP 82.00\nBreakdown\nBase fare\nPaid by\nGCash";
assert.equal(parseReceiptPhotoText(paidRide, "PHP").merchantName, "Grab");
assert.notEqual(parseReceiptPhotoText(paidRide, "PHP").receiptType, "wallet_transfer");
assert.equal(normalizedReceiptMerchant(null, paidRide.replace("your ride!", "your food!")), null);
const busTicket = "BBL TRANS,\nVEHICLE NO.: 3257\nDISTANCE: 29KM\nTYPE: CASH\nPhp 77.00\n32570801234852000163";
assert.equal(parseReceiptPhotoText(busTicket, "PHP").total, "77.00");
assert.equal(parseReceiptPhotoText(busTicket + "\nPhp 88.00", "PHP").total, null);

const printedLargePurchase = "City Store\nVAT REG TIN: 111-222-333\nSales invoice\n1 Machine 1,500,000.00\nGrand Total P1,500,000.00\nCash P1,500,000.00";
assert.equal(parseReceiptPhotoText(printedLargePurchase, "PHP").total, "1500000.00");

const datedRide = paidRide.replace("Booking ID", "Picked up on 9 August 2023\nBooking ID");
assert.equal(hasUnverifiedGrabPickupDate(datedRide, "2023-08-09"), false);
assert.equal(hasUnverifiedGrabPickupDate(datedRide, "2021-08-09"), true);
assert.equal(hasUnverifiedGrabPickupDate(datedRide.replace("Picked", "Pickad"), "2021-08-09"), true);
assert.equal(hasUnverifiedGrabPickupDate("GCash Express Send", "2023-08-09"), false);

const restaurant = "PERI PERI\nCHARCOAL CHICKEN AND SAUCE BAR\nWOW BRAND HOLDINGS INC.";
const reprint = "REDFIELDS ONE CORPORATION\nOperated by: Redfields One Corp.\n** REPRINT **";
for (const [heading, seller] of [[restaurant, "PERI PERI"], [reprint, "Redfields One Corporation"]]) {
  assert.equal(parseReceiptPhotoText(make(heading), "PHP").merchantName, seller);
  assert.equal(normalizedReceiptMerchant("REPRINT", make(heading)), seller);
}
assert.equal(normalizedReceiptMerchant("Store", make("Operated by: Redfields One Corp.")), null);
assert.equal(normalizedReceiptMerchant("Store", make("PERI PERI CHICKEN FLAVOUR")), null);
assert.equal(normalizedReceiptMerchant("Store", make("OTHER STORE", restaurant)), null);

const walletPurchase = reprint + "\nSales Invoice\nBread PHP 64.00\nSale Total\nPayMaya\nTOTAL INVOICE\nPHP 64.00";
assert.equal(parseReceiptPhotoText(walletPurchase, "PHP").receiptType, "tax_invoice");
assert.equal(parseReceiptPhotoText(walletPurchase, "PHP").merchantName, "Redfields One Corporation");
assert.equal(parseReceiptPhotoText("Express Send\nGCash\nTotal amount sent PHP 64.00", "PHP").receiptType, "wallet_transfer");

assert.equal(normalizedReceiptMerchant("Starbucks Coffee", "Starbucks Coffee\nTotal Php 295\nStarbucks Card -295"), "Starbucks");
