import assert from "node:assert/strict";
import type { OpticalTextLine } from "../../shared/device-text-evidence";
import { settledRideSummary } from "../../shared/receipt-payment-summary";

const line = (text: string, x: number, y: number): OpticalTextLine =>
  ({text, confidence: 1, box:[x,y,x + 0.2,y + 0.015]});
const rows = [
  line("Payment Summary", .04, .02), line("City Cars", .70, .02),
  line("Ride ID", .04, .05), line("Time of Ride", .04, .08),
  line("Bill Details", .04, .14), line("Ride Charge", .04,.18), line("90.00",.75,.18),
  line("Airport fee",.04,.22), line("GBP 10.00",.75,.22),
  line("Total Amount",.04,.26), line("100.00",.75,.26),
  line("You Paid Using",.04,.30), line("Credit card",.04,.34), line("100.00",.75,.34),
  line("Tax Invoice",.04,.42), line("City Cars",.70,.42),
  line("VAT",.04,.48), line("16.67",.70,.48)
];
const summary = settledRideSummary(rows);
assert.equal(summary?.total, "100.00");
assert.equal(summary.currency, "GBP");
assert.equal(summary.merchant, "City Cars");
assert.deepEqual(summary.items, [{description:"Ride Charge",amount:"90.00"},{description:"Airport fee",amount:"10.00"}]);
assert.ok(summary.region.bottom > .355 && summary.region.bottom < .42);
assert.equal(settledRideSummary(rows.filter(row => row.text !== "Airport fee")), null);
assert.equal(settledRideSummary([...rows,line("Duplicate", .1,.18)]),null);
assert.equal(settledRideSummary(rows.map(row => row === rows[13] ? {...row,text:"115.00"} : row)),null);
assert.equal(settledRideSummary(rows.filter(row => row.text !== "You Paid Using")),null);
assert.equal(settledRideSummary(rows.map(row => row === rows[15] ? {...row,text:"A different company"} : row))?.merchant,null);
assert.equal(settledRideSummary(rows.map(row => row === rows[6] ? {...row,text:"INR 90.00"} : row)),null);
console.log("PASS settled payment summary, tax-invoice boundary, tender, ambiguous rows and contradictory currency");

const disclosure = line("Example Ltd (City Cars). City Cars acts as a transport operator", .04,.52);
assert.equal(settledRideSummary([...rows, disclosure])?.corroboratedOperator, true);
assert.equal(settledRideSummary([...rows, {...disclosure, text:"Other Ltd (Town Bus). Town Bus acts as a transport operator"}])?.corroboratedOperator, false);
