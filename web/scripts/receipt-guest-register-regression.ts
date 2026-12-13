import { encodeLocalReceiptOcr } from "../lib/local-receipt-ocr-envelope";
import assert from "node:assert/strict";
import { parseReceiptPhotoText } from "../lib/split-bill";
import {
  venueRegister,
  surveyCheck,
  retainTenderCurrency,
  countedGuest,
} from "../lib/receipt-guest-register.server";
import { pairedCounterTax, exactCounterTax } from "../lib/receipt-counter-tax";
const p = {
  ...parseReceiptPhotoText("Tea House\nTea 1.00", "USD"),
  total: "11.00",
  billDate: "2024-04-10T00:00:00.000Z",
  currency: "GBP",
  currencyMentions: [],
  currencyWarning: null,
  invoiceSuggestion: null,
  tax: null,
  discount: null,
  tip: null,
  serviceCharge: null,
  rounding: null,
};
const hotel =
  "Garden Room\nAA Town Hotel\n12 High Street\n10 APR'24 19:38\n2 Cake @ 4.00 8.00\n1 Tea 2.00\nSubtotal £10.00\nService Charge 10% £1.00\nTotal Due £11.00";
assert.equal(
  venueRegister(p, hotel.replace("Garden", "sGarden"), hotel)?.merchantName,
  "Garden Room",
);
assert.equal(venueRegister(p, hotel.replace("Garden", "River"), hotel), null);
assert.equal(venueRegister(p, hotel.replace("APR", "MAY"), hotel), null);
assert.equal(countedGuest(p, hotel, hotel, ""), null);
const tender = "Total LE 11.00\nCash -15.00\nChange 4.00";
const usd = { ...p, currency: "USD" };
assert.equal(
  retainTenderCurrency(usd, "Shop\n" + tender, tender).currency,
  "EGP",
);
assert.equal(retainTenderCurrency(usd, "USD\n" + tender, tender), usd);
assert.equal(
  retainTenderCurrency(usd, tender.replace("4.00", "3.00"), tender),
  usd,
);
const survey =
  "Garden Cafe # 1234\n1 Tea Latte 7.90\n1 Cake\nSubtotal 10.00\nTax\nWIN $1000\nTotal 11.00\nCash 20.00\nChange 9.00";
const phone =
  "Cafe 1234\nOrder 321\n1 Tea Latte 8.00\n1 Cake 2.00\nSubtotal\nTax\nWin prizes\nTotal 11.00\nCash 20.00";
assert.equal(surveyCheck(usd, survey, phone)?.tax, "1.00");
assert.equal(surveyCheck(usd, survey, phone.replace("8.00", "7.99")), null);
assert.equal(surveyCheck(usd, survey.replace("9.00", "8.00"), phone), null);
const exact =
  "Cashier: A\nTea 10.00\nBlack\n1.00\nTax\n$11.00\nDINE IN\nEXACT CASH $11.00\n$0.00\nChange";
assert.equal(exactCounterTax(usd, exact)?.items[0].description, "Tea Black");
assert.equal(
  exactCounterTax(usd, exact.replace("1.00\nTax", "2.00\nTax")),
  null,
);

const counter =
  'Coffee Bar #123\nAustin, TX\n04/10/2024 11:55 AM\nOrder\nT2 Latte 5.00\nCream 1/2"\nSubtotal $5.00\nTax 8.00% $0.40\nTotal $5.40\nChange Due $0.00\nPayments\nVisa 5.40\nCheck Closed\n04/10/2024 11:55 AM';
const sale = { ...usd, total: "5.40" };
const partial = counter.replace("1/2", "/2");
assert.equal(
  pairedCounterTax(sale, counter, partial)?.items[0].description,
  'T2 Latte Cream 1/2"',
);
for (const bad of [
  partial.replace("Visa 5", "Visa 4"),
  partial.replace("TX", "CA"),
  partial.replace("8.00%", "7.00%"),
  partial.replace("04/10", "10/04"),
  partial.replace("Latte", "Mocha"),
])
  assert.equal(pairedCounterTax(sale, counter, bad), null);

const guest =
  "Tea House\nLondon SW1V 1DE\nVAT No. 123\nDate: 10/04/2024 Time: 11:55\nQty Description Price\n1 x Milk 3.00\nx Tea 4.00\n1 x Rice 3.00\nSub-total: 10.00\n10% Service Charge: 1.00\nTotal: 11.00";
const opticalLines = ["Milk", "Tea", "Rice"].map((s, i) => ({
  text: "x " + s,
  box: [0.3, 0.3 + i * 0.1, 0.5, 0.33 + i * 0.1],
}));
const count = { text: "2", box: [0.1, 0.4, 0.13, 0.43] };
const envelope = encodeLocalReceiptOcr({
  text: guest,
  opticalLines: [...opticalLines, count],
});
assert.equal(
  countedGuest(p, guest, guest.replace("Milk", "milk"), envelope)?.items[1]
    .quantity,
  2,
);
assert.equal(
  countedGuest(
    p,
    guest,
    guest,
    encodeLocalReceiptOcr({ text: guest, opticalLines }),
  ),
  null,
);
assert.equal(
  countedGuest(p, guest.replace("4.00", "4.01"), guest, envelope),
  null,
);

console.log("Guest check and payment evidence passed");
import { corroborateRegisterDay } from "../lib/receipt-counter-tax";
const missing = { ...p, billDate: null };
const day = "MON JANLARY 11,2016\nTOTAL $11.00",
  other = day.replace("JANLARY", "JANLIARY");
assert.equal(
  corroborateRegisterDay(missing, day, other).billDate,
  "2016-01-11T00:00:00.000Z",
);
for (const bad of [
  day,
  other.replace("MON", "SAT"),
  other.replace("11,", "32,"),
  other.replace("11.00", "10.00"),
  other + "\nDelivery 2016-02-01",
])
  assert.equal(corroborateRegisterDay(missing, day, bad), missing);
