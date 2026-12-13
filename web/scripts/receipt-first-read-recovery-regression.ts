import assert from "node:assert/strict";
import { parseReceiptPhotoText } from "../lib/split-bill";
import { encodeLocalReceiptOcr } from "../lib/local-receipt-ocr-envelope";
import {
  contextualLabels,
  tenderEvidence,
} from "../lib/receipt-context-repair";
import {
  descriptionColumn,
  reconcileDescriptionColumn,
  reconcileBadges,
} from "../lib/receipt-description-column";
import { guestColumn } from "../lib/receipt-guest-column";
import { recoverWrappedVisual } from "../lib/receipt-checked-visual.server";

const bill = (text: string) => ({
  ...parseReceiptPhotoText("", "USD"),
  merchantName: "Market",
  currency: "USD",
  currencyWarning: null,
  requiresReview: true,
  receiptText: encodeLocalReceiptOcr({ text }),
});
const read = (text: string) => ({
  version: 1,
  source: "google_mlkit",
  text,
  complete: true,
  pagesRead: 1,
  totalPages: 1,
  durationMs: 40,
});
const row = (description: string) => ({ description, amount: "2.00" });
const p = {
  ...bill("Lunch"),
  checkedLayout: "suggestion" as const,
  items: ["12 Rolls", "Rice", "Soup", "Tea"].map(row),
};
const lines = ["12 Rolls", "1 Rice", "1 Soup", "1 Tea"];
const evidence = {
  ...read(lines.join("\n")),
  opticalLines: lines.map((text, i) => ({
    text,
    box: [0.1, 0.1 + i * 0.05, 0.42, 0.14 + i * 0.05],
    confidence: 0.9,
  })),
};
assert.ok(descriptionColumn(p, evidence));
assert.equal(
  reconcileDescriptionColumn(p, evidence, read("2 Rolls\nRice\nSoup")).items[0]
    .description,
  "2 Rolls",
);
for (const s of [
  "2 Rolls",
  "2 Rolls\nRice",
  "3 Rolls\nRice\nSoup",
  "12 Rolls\nRice\nSoup",
])
  assert.equal(reconcileDescriptionColumn(p, evidence, read(s)), p);
const badges = { ...p, items: ["M BEANS", "H MILK", "N APPLE"].map(row) };
assert.deepEqual(
  reconcileBadges(badges, [read("1M MILK"), read("1 M APPLE")]).items.map(
    (i) => i.description,
  ),
  ["M BEANS", "M MILK", "M APPLE"],
);
assert.equal(
  reconcileBadges(badges, [read("1M MILK"), read("1M Bread")]),
  badges,
);
const labels = {
  ...p,
  items: ["Jugo Mango/PiFa", "PiFa Coffee", "Cgh Syre", "Syre"].map(row),
};
assert.deepEqual(
  contextualLabels(labels).items.map((i) => i.description),
  ["Jugo Mango/Piña", "PiFa Coffee", "Cgh Syrp", "Syre"],
);
const confirmed = { ...labels, requiresReview: false };
assert.equal(contextualLabels(confirmed), confirmed);
const slip =
  "03/09/23 10:25 AM\nTOTAL $12.40\nXXXX1234 DEBIT USD$ 12.40\nRETURN POLICY 04/09/23";
assert.equal(tenderEvidence(bill(slip)).billDate?.slice(0, 10), "2023-03-09");
assert.equal(
  tenderEvidence(bill(slip.replace("TOTAL $12", "TOTAL $13"))).total,
  null,
);
const t =
  "Guests: 2\nReprint #1\nSoup 2.00\nBread 4.00\nSubtotal 16.00\nTax 1.6\nTotal 17.60\nBalance Due 17.60";
const guest = { ...bill(t), total: "17.60" };
const more = "12.00\n4.00\n16.00\n1.60\n17.60\n17.60";
assert.equal(guestColumn(guest, read(more)).items[0].amount, "12.00");
assert.equal(guestColumn(guest, read(more.replace("12.00", "13.00"))), guest);
assert.equal(guestColumn(guest, read(more.replace("1.60", "1.70"))), guest);
const phone = bill("Tea 2.00\nCoffee 3.00\nTax\nVisa");
const server = {
  ...phone,
  backupParser: { schemaValidated: true },
} as typeof phone;
const visual = {
  subtotal: 5,
  tax: 0.5,
  total: 5.5,
  currency: "USD",
  parser_evidence: { source_text: "Subtotal 5.00 Tax 0.50 Total 5.50" },
  line_items: ["Tea", "Coffee"].map((description, i) => ({
    description,
    amount: i + 2,
    parser_evidence: { source_text: description },
  })),
};
assert.equal(recoverWrappedVisual(server, phone, visual).total, "5.50");
assert.equal(
  recoverWrappedVisual(server, phone, { ...visual, total: 6 }),
  server,
);
assert.equal(
  recoverWrappedVisual(server, bill("Visa Tax 4.00 1.00"), visual),
  server,
);
import { counterDate, shiftedInvoice } from "../lib/receipt-context-repair";
const counter = bill("Dine In # 2\nTax\nTotal\nVisa");
assert.equal(
  counterDate(counter, "Dine In # 2\n4/19/2021").billDate?.slice(0, 10),
  "2021-04-19",
);
assert.equal(counterDate(counter, "Dine In # 2\n4/10/2021"), counter);
const invoice =
  "TAX INVOICE\nQTY ITM 5.00\nTea\n3.00\nCake\nVISA\nPAYMENT BY: $8.00\nSUBTOTAL: $1.00\nSERVICE CHARGE: $0.81\n9.0% GST: $9.81\nTOTAL :";
const sg = (text: string) => ({ ...bill(text), currency: "SGD" });
const held = shiftedInvoice(sg(invoice));
assert.equal(held.invoiceSuggestion?.total, "9.81");
assert.ok(held.requiresReview);
assert.equal(
  shiftedInvoice(sg(invoice.replace("9.81", "9.82"))).invoiceSuggestion,
  undefined,
);
console.log("First-read recovery checks passed");
import { uniqueExtensions } from "../lib/receipt-extension-consensus";
assert.deepEqual(
  uniqueExtensions(
    [
      [120, 125],
      [200, 210],
    ],
    325,
  ),
  [125, 200],
);
assert.equal(
  uniqueExtensions(
    [
      [120, 125],
      [200, 205],
    ],
    325,
  ),
  null,
);
assert.equal(
  uniqueExtensions(
    [
      [120, 125],
      [200, 205],
    ],
    326,
  ),
  null,
);
assert.deepEqual(uniqueExtensions([[120, 120], [205]], 325), [120, 205]);
import { productColumn } from "../lib/receipt-product-column";
const sku = {
  ...bill("RETURN POLICY\n012345678905\nXXXX1234 DEBIT USD$ 3.30"),
  total: "3.30",
  billDate: "2025-05-03",
};
const skuLines = [
  "SALE CASHIER",
  "1.00",
  "012345678905 TEA <A>",
  "GREEN TEA",
  "2.00",
  "036000291452 CAKE <A>",
  "CAKE SLICE",
  "3.00",
  "SUBTOTAL",
  "0.30",
  "SALES TAX",
  "$3.30",
  "USD$ 3.30",
];
const receipt = (lines: string[]) => ({
  ...read(lines.join("\n")),
  opticalLines: lines.map((text, i) => {
    const x = /^\d+\./.test(text) ? 0.7 : 0.1;
    return {
      text,
      box: [x, 0.04 * i, x + 0.18, 0.04 * i + 0.05],
      confidence: 0.9,
    };
  }),
});
assert.deepEqual(
  productColumn(sku, receipt(skuLines)).items.map((i) => i.description),
  ["GREEN TEA", "CAKE SLICE"],
);
assert.equal(
  productColumn(
    sku,
    receipt(skuLines.map((s) => s.replace("012345678905", "012345678906"))),
  ),
  sku,
);
assert.equal(
  productColumn(sku, receipt(skuLines.map((s) => (s === "0.30" ? "0.40" : s)))),
  sku,
);
