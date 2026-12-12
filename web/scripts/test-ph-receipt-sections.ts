import assert from "node:assert/strict";
import {
  hasIdentifierOnlyLabel,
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
console.log("Philippine receipt section checks passed");
