import assert from "node:assert/strict";
import {parseReceiptText} from "../lib/split-bill";
const raw = ["Thanks for riding with us, Passenger!", "BOOKING DETAILS", "BOOKING CODE", "RECEIPT SUMMARY", "Meter Fare 191", "TOTAL PHP 191.00", "Payment Type Cash", "support@grab.com"].join("\n");
const v = parseReceiptText(raw);
assert.equal(v.merchantName, "Grab");
assert.equal(v.requiresReview, true);
assert.equal(v.receiptText, raw);
for (const other of [raw.replace("grab.com","grab.com.invalid"),raw.replace("BOOKING CODE",""),"Seller: Other Transport\n"+raw]) {
  assert.notEqual(parseReceiptText(other).merchantName,"Grab");
}
