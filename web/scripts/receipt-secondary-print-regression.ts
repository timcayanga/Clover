import assert from "node:assert/strict";
import { parseReceiptPhotoText } from "../lib/split-bill";
import { encodeLocalReceiptOcr } from "../lib/local-receipt-ocr-envelope";
import { printedInvoiceSuggestion } from "../lib/receipt-counted-sale";
import {
  secondaryPrint,
  needsSecondaryPrint,
  beverageView,
  logoFromSite,
  strongerPrintedLabel,
} from "../lib/receipt-secondary-print";
import { missingRegisterBox } from "../lib/receipt-heading.server";
const sample = (text: string) => ({
  ...parseReceiptPhotoText("", "USD"),
  receiptText: encodeLocalReceiptOcr({ text }),
  currency: "USD",
  currencyWarning: null,
  requiresReview: true,
  merchantName: null,
  total: null,
  items: [],
});
const ticket = "Garden\nCASH\nCHANGE\n# ITEMS SOLD\nGarden";
const detail =
  "Garden\nBLUE PENCIL 012345678912 2.00 X\nPAPER 098765432109 4.00 Y\nSUBTOTAL 6.00\n0.30\nTOTAL 6.30\nCASH TEND 10.00\nCHANGE DUE 3.70\n# ITEMS SOLD 2";
const p = sample(ticket);
assert.ok(needsSecondaryPrint(p));
const r = secondaryPrint(p, detail);
assert.equal(r.total, "6.30");
assert.equal(r.receiptText, p.receiptText);
assert.equal(r.items[0].description, "BLUE PENCIL 012345678912");
assert.equal(r.items[2].description, "Unidentified charge");
assert.ok(r.requiresReview && r.itemAmountsNeedReview);
for (const wrong of [
  detail.replace("3.70", "3.00"),
  detail.replace("6.00", "7.00"),
  detail.replace("SOLD 2", "SOLD 1"),
  detail + "\nVOID",
])
  assert.equal(secondaryPrint(p, wrong), p);
assert.equal(
  secondaryPrint({ ...p, requiresReview: false }, detail).total,
  null,
);
const invoice =
  "CALL\nAGAIN\nGARDEN CAFE\nQueenstown\nPhone 03-123-4567\nREG 29-02-2024 12:30\n1 TEA $3.50\n1 CAKE $5.00\nTOTAL $8.5O\n$8.50\nTAX INVOICE\nGST# 111-222-333";
const held = printedInvoiceSuggestion(sample(invoice), invoice);
assert.equal(held?.invoiceSuggestion?.total, "8.50");
assert.equal(held?.total, null);
assert.equal(held?.currency, "NZD");
assert.equal(held?.billDate?.slice(0, 10), "2024-02-29");
for (const wrong of [
  invoice.replace("2024", "2023"),
  invoice.replace("8.50", "8.90"),
  invoice.replace("3.50", "2.00"),
  invoice.replace("GST#", "OTHER"),
])
  assert.equal(printedInvoiceSuggestion(sample(wrong), wrong), null);
const logo = {
  ...sample("H0USE GARDEN\nwww.houseofgarden.com"),
  checkedLayout: "suggestion" as const,
};
assert.equal(
  logoFromSite(logo, "HOUSE GARDEN\nwww.houseofgarden.com").merchantName,
  "HOUSE of GARDEN",
);
assert.equal(logoFromSite(logo, "HOUSE GARDEN\nwww.otherofgarden.com"), logo);
const menu = {
  ...sample("1x Cola"),
  checkedLayout: "suggestion" as const,
  serviceCharge: "1.00",
  total: "11.00",
  items: [
    { description: "9oda kater", amount: "4.00", quantity: 1 },
    { description: "Cola", amount: "6.00", quantity: 2 },
  ],
};
assert.equal(
  beverageView(menu, "1x Sode kater £4.00\n2x Cola £6.00").items[0].description,
  "Soda Water",
);
assert.equal(
  beverageView(menu, "2x Sode kater £4.00\n2x Cola £6.00").items[0].description,
  "9oda kater",
);
assert.equal(
  strongerPrintedLabel(
    {
      description: "2 TEA @ 1.25",
      quantity: 2,
      unitPrice: "1.25",
      amount: "2.50",
    },
    "TEA",
  ),
  true,
);
assert.equal(
  strongerPrintedLabel(
    {
      description: "2 TEA @ 1.25",
      quantity: 2,
      unitPrice: "1.25",
      amount: "3.50",
    },
    "TEA",
  ),
  false,
);
assert.equal(missingRegisterBox("no geometry", 800, 900), null);
console.log(
  "PASS secondary print, cash reconciliation, invoice holds, logo corroboration, quantities and conflicting reads",
);

import { identifyRegisterCharges } from "../lib/receipt-checked-visual.server";
const sale = { ...r, billDate: "2025-03-04T00:00:00.000Z" };
const evidence = {
  currency: "USD",
  transaction_date: "2025-03-04",
  subtotal: 6,
  tax: 0.3,
  total: 6.3,
  line_items: [{ amount: 2 }, { amount: 4 }],
  parser_evidence: { source_text: "TAX 2 7.500% 0.30" },
};
assert.equal(
  identifyRegisterCharges(sale, evidence).items[2].description,
  "TAX 2 7.500%",
);
for (const wrong of [
  { currency: "CAD" },
  { transaction_date: "2024-03-04" },
  { total: 6.31 },
  { tax: 0.31 },
  { parser_evidence: { source_text: "TAX 2 5.000% 0.30" } },
])
  assert.equal(identifyRegisterCharges(sale, { ...evidence, ...wrong }), sale);
const box = (text: string, y: number) => ({
  text,
  box: [0.2, y, 0.75, y + 0.01],
  confidence: 0.9,
});
const geometry = encodeLocalReceiptOcr({
  text: ticket,
  opticalLines: [
    "STORE",
    "ID",
    "PRODUCT",
    "AMOUNT",
    "CASH",
    "CHANGE",
    "# ITEMS",
  ].map((v, i) => box(v, 0.22 + i * 0.025)),
});
assert.ok(missingRegisterBox(geometry, 740, 980));

import { retainCheckedReview } from "../lib/receipt-checked-visual.server";
const local = {
  ...sale,
  pairedItemLabels: [
    { description: sale.items[0].description, amount: "2.00" },
  ],
};
const remote = {
  ...sale,
  items: sale.items.map((i, j) =>
    j === 0 ? { ...i, description: "Blurry label" } : i,
  ),
};
assert.equal(
  retainCheckedReview(local, remote, { total: 6.3 }).items[0].description,
  local.items[0].description,
);
assert.equal(
  retainCheckedReview({ ...local, pairedItemLabels: undefined }, remote, {
    total: 6.3,
  }).items[0].description,
  "Blurry label",
);
assert.equal(
  retainCheckedReview(
    local,
    { ...remote, billDate: "2025-03-05T00:00:00.000Z" },
    { total: 6.3 },
  ).items[0].description,
  "Blurry label",
);
