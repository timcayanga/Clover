import assert from "node:assert/strict";
import {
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
console.log("Philippine receipt section checks passed");
