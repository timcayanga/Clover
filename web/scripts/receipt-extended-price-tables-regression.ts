import { wrappedExtendedTable } from "../lib/receipt-wrapped-table";
import { barcodeExtensions } from "../lib/receipt-priced-goods";
import { inferReceiptLocationCurrency } from "../lib/receipt-currency-evidence";
import assert from "node:assert/strict";
import {
  parseBillDateFromText,
  parseReceiptPhotoText,
} from "../lib/split-bill";
import {
  priceBeforeQuantityTable,
  inclusivePriceTable,
  quantityAmountTable,
  restaurantRateTable,
  rateTableWithCharges,
  taggedGrossBasket,
  wrappedServiceTable,
  unitPriceAmountTable,
} from "../lib/receipt-extended-price-tables";

const replace = (rows: string[], index: number, value: string) =>
  rows.map((row, i) => (i === index ? value : row));
const base = {
  ...parseReceiptPhotoText("", "AED"),
  currency: "AED",
  total: null,
};
const weighed = [
  "Corner Market",
  "Qty. Description Amount",
  "0.25 Green Apples 4.25",
  "2 Pears 6.00",
  "Total AED 10.25",
];
const goods = quantityAmountTable(base, weighed);
assert.deepEqual(goods?.items, [
  { description: "0.25 Green Apples", amount: "4.25" },
  { description: "Pears", quantity: 2, amount: "6.00" },
]);
assert.equal(goods?.total, "10.25");
for (const bad of [
  replace(weighed, 4, "Total AED 9.25"),
  replace(weighed, 1, "Qty Description Unit Price"),
  replace(weighed, 2, "0.25 Tax 4.25"),
])
  assert.equal(quantityAmountTable(base, bad), null);
const cafe = [
  "Qty Item Price",
  "1 Tea AED 10.50",
  "1 Pie AED 10.50",
  "Subtotal AED 20.00",
  "VAT(5%) AED 1.00",
  "Total AED 21.00",
  "Payment - Cash AED 50.00",
  "Change AED 29.00",
  "Products Count 2",
];
assert.equal(
  inclusivePriceTable({ ...base, tax: "1.00" }, cafe)?.items.length,
  2,
);
for (const bad of [
  replace(cafe, 8, "Products Count 3"),
  replace(cafe, 6, "Payment - Cash AED 40.00"),
  replace(cafe, 1, "2 Tea AED 10.50"),
])
  assert.equal(inclusivePriceTable(base, bad), null);
const dining = [
  "Bay Restaurant",
  "GSTIN: 27AAABC1234D1Z9",
  "DESCRIPTION QTY RT. AMOUNT",
  "Pea Curry 2.000 25 50",
  "Rice 1.000 30 30",
  "TOTAL 3 80",
  "NET TOTAL Rs. 80",
];
assert.equal(
  restaurantRateTable({ ...base, currency: "USD" }, dining)?.items[0].amount,
  "50.00",
);
for (const bad of [
  replace(dining, 1, "GST: NA"),
  replace(dining, 5, "TOTAL 2 80"),
  replace(dining, 3, "Pea Curry 2.000 24 50"),
])
  assert.equal(restaurantRateTable({ ...base, currency: "USD" }, bad), null);
const tagged = [
  "Table 3",
  "2 Rice 8.40T",
  "1 Tea 2.10T",
  "SUB-TOTAL: 10.00",
  "VAT 5% 0.50",
  "TOTAL AED: 10.50",
  "TOTAL AED: 10.50",
];
assert.equal(taggedGrossBasket(base, tagged)?.items[0].amount, "8.40");
for (const bad of [
  replace(tagged, 1, "2 Rice 4.20T"),
  replace(tagged, 4, "VAT 8% 0.50"),
  replace(tagged, 6, "TOTAL AED: 12.50"),
])
  assert.equal(taggedGrossBasket(base, bad), null);

assert.equal(parseBillDateFromText("3/16/201"), null);
assert.equal(parseBillDateFromText("3/16/2019")?.slice(0, 10), "2019-03-16");

import { excludeHeaderCharges } from "../lib/receipt-anchored-table";
import { encodeLocalReceiptOcr } from "../lib/local-receipt-ocr-envelope";
const postalReceipt = {
  ...base,
  receiptText: encodeLocalReceiptOcr({
    text: "Orchard Road\nHill Park, 123456\nItem Price\nTea 7.00",
  }),
  items: [
    { description: "Orchard Road Hill Park", amount: "1234.56" },
    { description: "Tea", amount: "7.00" },
  ],
};
assert.deepEqual(
  excludeHeaderCharges(postalReceipt).items,
  postalReceipt.items.slice(1),
);
assert.deepEqual(
  excludeHeaderCharges({
    ...postalReceipt,
    receiptText: encodeLocalReceiptOcr({
      text: "Hill Park\nItem Price\nOrchard Road Hill Park 1234.56\nTea 7.00",
    }),
  }).items,
  postalReceipt.items,
);

const wrap = [
  "Table 7",
  "2 Sparkling 12.00",
  "Water",
  "1 Apple 8.00",
  "Sub-total: 20.00",
  "SC Total: 2.00",
  "19:45:01 Total: 22.00",
];
assert.deepEqual(
  wrappedServiceTable(base, wrap)?.items.map((i) => [i.description, i.amount]),
  [
    ["Sparkling Water", "12.00"],
    ["Apple", "8.00"],
    ["SC Total", "2.00"],
  ],
);
assert.equal(
  wrappedServiceTable(base, replace(wrap, 5, "SC Total: 1.00")),
  null,
);
assert.equal(wrappedServiceTable(base, replace(wrap, 2, "Change 12.00")), null);

const netPay = [
  "Dish Name Qty. Rate Amount",
  "Tea 2.00 25 50.00",
  "Items 1 Bill Total: 50.00",
  "Service Charge @ 5.00 : 2.50",
  "VAT @ 12.50 : 6.56",
  "R. Off: 0.04",
  "Net To Pay: 59.10",
];
assert.equal(rateTableWithCharges(base, netPay.join("\n"))?.total, "59.10");
for (const bad of [
  replace(netPay, 1, "Tea 2.00 25 5.00"),
  replace(netPay, 4, "VAT @ 7.00 : 6.56"),
  replace(netPay, 6, "Net To Pay: 58.10"),
])
  assert.equal(rateTableWithCharges(base, bad.join("\n")), null);

const faint = [
  "Item Qty Price Amount",
  "Hot Soup 6.00 6.00",
  "Sweet Rice 3 5.00 15.00",
  "Grand Total: AED 21.00",
];
assert.deepEqual(
  unitPriceAmountTable(base, faint)?.items.map((i) => [
    i.description,
    i.quantity,
  ]),
  [
    ["Hot Soup", 1],
    ["Sweet Rice", 3],
  ],
);
assert.equal(
  unitPriceAmountTable(base, replace(faint, 1, "Hot Soup 6.00 12.00")),
  null,
);
assert.equal(
  unitPriceAmountTable(base, replace(faint, 3, "Grand Total: USD 21.00")),
  null,
);

const address =
  "New Delhi, 110001\nTIN No.- 07000000001\nItems\n*VAT @ 5.00 : 1.20";
assert.equal(inferReceiptLocationCurrency(address)?.currency, "INR");
assert.notEqual(
  inferReceiptLocationCurrency(address.replace("110001", "11000"))?.currency,
  "INR",
);

const single = [
  "Dish Name Qty. Rate Amount",
  "Tea 1.00 250 25.00",
  "Items 1 Bill Total: 250.00",
  "Service Charge @ 5.00 : 12.50",
  "VAT @ 12.50 : 32.81",
  "R. Off: 0.04",
  "Net To Pay: 295.35",
];
const pending = {
  ...base,
  requiresReview: true,
  total: "250.00",
  tax: "12.50",
};
assert.equal(
  rateTableWithCharges(pending, single.join("\n"), true)?.total,
  "295.35",
);
assert.equal(rateTableWithCharges(pending, single.join("\n")), null);
assert.equal(
  rateTableWithCharges(
    pending,
    replace(single, 1, "Tea 1.00 250 75.00").join("\n"),
    true,
  ),
  null,
);
assert.equal(
  rateTableWithCharges(
    pending,
    replace(single, 2, "Items 2 Bill Total: 250.00").join("\n"),
    true,
  ),
  null,
);

const merchandise = [
  "Product Quantity Price Subtotal",
  "Jasmine 2 3.25 6.50",
  "Green Tea",
  "Roasted Peanuts 1 4.00 4.00",
  "Amount 10.50",
  "Total (AED) 10.50",
];
const basket = wrappedExtendedTable(base, merchandise);
assert.deepEqual(
  basket?.items.map((i) => [i.description, i.quantity, i.amount]),
  [
    ["Jasmine Green Tea", 2, "6.50"],
    ["Roasted Peanuts", 1, "4.00"],
  ],
);
for (const invalid of [
  replace(merchandise, 1, "Jasmine 2 3.25 3.25"),
  replace(merchandise, 2, "Tax 1.00"),
  replace(merchandise, 4, "Amount 7.25"),
  replace(merchandise, 5, "Total (USD) 10.50"),
  [...merchandise, "Grand Total 12.50"],
])
  assert.equal(wrappedExtendedTable(base, invalid), null);
const barcodeBasket = [
  "1234567891234 2 x 3.00 V6",
  "Oat Milk 1L 6.00",
  "1234567890010 1 x 4.00 V6",
  "Rice 500g 4.00",
  "PARKING FREE COUPON_",
  "( 50.00) Coup.",
  "Total: 10.00",
  "Items: 2",
  "Offline Cards AED 10.00",
];
assert.deepEqual(
  barcodeExtensions(base, barcodeBasket)?.items.map((i) => i.description),
  ["Oat Milk 1L", "Rice 500g"],
);
for (const invalid of [
  replace(barcodeBasket, 0, "1234567891234 2 x 4.00 V6"),
  replace(barcodeBasket, 5, "( 50.00) Refund"),
  replace(barcodeBasket, 8, "Offline Cards USD 10.00"),
  replace(barcodeBasket, 8, "Offline Cards AED 9.00"),
])
  assert.equal(barcodeExtensions(base, invalid), null);

const identified = parseReceiptPhotoText(
  [
    "Corner Store",
    "Telephone: +201234567891",
    "GST No: 001234567891*",
    "Item Amount",
    "Telephone Cable 14.00",
    "USB Cable 6.00",
    "Total USD 20.00",
    "Card No = 002345",
    "6018840059147765",
  ].join("\n"),
  "USD",
);
assert.deepEqual(
  identified.items.map((i) => [i.description, i.amount]),
  [
    ["Telephone Cable", "14.00"],
    ["USB Cable", "6.00"],
  ],
);

const reversedColumns = [
  "Description Price Qty Total",
  "Spring Peas AED2.5 3 AED7.50",
  "Total Amount AED7.50",
  "Net Amount AED7.50",
];
assert.deepEqual(priceBeforeQuantityTable(base, reversedColumns)?.items, [
  {
    description: "Spring Peas",
    quantity: 3,
    unitPrice: "2.50",
    amount: "7.50",
  },
]);
for (const invalid of [
  replace(reversedColumns, 1, "Spring Peas AED2.5 2 AED7.50"),
  replace(reversedColumns, 1, "Spring Peas USD2.5 3 AED7.50"),
  replace(reversedColumns, 3, "Net Amount AED6.50"),
])
  assert.equal(priceBeforeQuantityTable(base, invalid), null);

const missingCount = replace(
  replace(barcodeBasket, 7, "Items:"),
  0,
  "1234567891234 2 x 3,00 V6",
);
assert.deepEqual(
  barcodeExtensions(base, missingCount)?.items[0].unitPrice,
  "3.00",
);
assert.equal(
  barcodeExtensions(base, replace(missingCount, 0, "1234567891234 2 V6")),
  null,
);
assert.equal(
  barcodeExtensions(base, replace(missingCount, 7, "Items: 1")),
  null,
);

const registry = [
  "Corner Store",
  "Tax Card number : 447 - 599 - 798",
  "Item Amount",
  "Tea 10.00",
];
assert.equal(
  parseReceiptPhotoText([...registry, "Total USD 10.00"].join("\n"), "USD").tax,
  null,
);
assert.equal(
  parseReceiptPhotoText(
    [...registry, "TAX 0.80", "Total USD 10.80"].join("\n"),
    "USD",
  ).tax,
  "0.80",
);
