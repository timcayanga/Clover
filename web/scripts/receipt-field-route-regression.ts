import { preserveReceiptSections } from "../../shared/receipt-section-evidence";
import assert from "node:assert/strict";
import sharp from "sharp";
import {
  encodeLocalReceiptOcr,
  readReceiptOpticalEvidence,
  restoreReceiptBand,
} from "../lib/local-receipt-ocr-envelope";
import {
  receiptContentRegion,
  applyFieldText,
  receiptFieldPixels,
  receiptFieldPage,
  receiptFieldRoute,
  scopedRegisterLabels, scopedReceiptResult,
} from "../lib/receipt-field-route";
import { parseReceiptPhotoText } from "../lib/split-bill";
import type { OpticalTextLine } from "../../shared/device-text-evidence";

async function main() {
  const local = {
    ...parseReceiptPhotoText("", "PHP"),
    merchantName: "Cafe",
    total: "30.00",
    billDate: "2026-12-01",
    currency: "PHP",
    currencyWarning: null,
    sectionEvidence: {
      merchant: "Cafe",
      currency: "PHP",
      printedCurrency: true,
      date: "2026-12-01",
      total: "30.00",
    },
  };
  const line = (text: string, top: number): OpticalTextLine => ({
    text,
    box: [0.1, top, 0.85, top + 0.025],
  });
  const lines = [
    line("Cafe", 0.1),
    line("Date: 2026-12-01", 0.2),
    line("Item Qty Amount", 0.45),
    line("Tea 30.00", 0.55),
    line("Total 30.00", 0.75),
  ];
  const region = receiptContentRegion([
    ...lines,
    line("Tell us about your visit", 0.97),
  ]);
  assert.ok(
    region && region.top < 0.1 && region.bottom < 0.9 && region.bottom > 0.77,
  );
  assert.equal(
    receiptContentRegion([...lines, line("Refund 1.00", 0.97)]),
    null,
  );
  const encoded = encodeLocalReceiptOcr({
    text: "Tea",
    opticalLines: [{ text: "Tea", box: [0.2, 0.25, 0.6, 0.5] }],
  });
  assert.deepEqual(
    readReceiptOpticalEvidence(restoreReceiptBand(encoded, 0.25, 0.5))[0].box,
    [0.2, 0.375, 0.6, 0.5],
  );
  const route = receiptFieldRoute(local, { ...local }, lines);
  assert.equal(route?.field, "items");
  assert.equal(
    receiptFieldRoute(local, { ...local, currency: "USD" }, lines),
    null,
  );
  assert.equal(
    receiptFieldRoute(local, { ...local, total: "60.00" }, lines),
    null,
  );
  assert.equal(
    receiptFieldRoute(local, local, [...lines, line("Description", 0.7)]),
    null,
  );
  const items = [{ description: "Tea", amount: "30.00" }];
  const proof = {
    ...local,
    items,
    sectionEvidence: { ...local.sectionEvidence, items },
  };
  assert.equal(receiptFieldRoute(proof, proof, lines), null);
  assert.equal(
    receiptFieldRoute(proof, { ...proof, merchantName: null }, lines)?.field,
    "merchant",
  );
  assert.equal(
    receiptFieldRoute(proof, { ...proof, billDate: null }, lines)?.field,
    "date",
  );
  assert.equal(
    receiptFieldRoute(
      proof,
      { ...proof, billDate: null, merchantName: null },
      lines,
    ),
    null,
  );
  const data = Buffer.alloc(120 * 100 * 3);
  const result = await receiptFieldPage(route!, {
    data,
    width: 120,
    height: 100,
  });
  const metadata = await sharp(
    Buffer.from(result.dataUrl.split(",")[1], "base64"),
  ).metadata();
  assert.equal(metadata.width, 120);
  assert.ok(metadata.height! < 34 && metadata.height! >= 31);
  assert.deepEqual(
    applyFieldText(
      "items",
      local,
      "Description Qty Price Total\nTea 20.00\nRice 10.00",
    )?.items,
    [
      { description: "Tea", amount: "20.00" },
      { description: "Rice", amount: "10.00" },
    ],
  );
  assert.equal(
    applyFieldText("items", local, "Tea 30.00\nMissing price"),
    null,
  );
  assert.equal(applyFieldText("items", local, "GCASH_HT 30.00"), null);
  assert.equal(
    applyFieldText("merchant", local, "Merchant: Juniper Cafe")?.merchantName,
    "Juniper Cafe",
  );
  assert.equal(
    applyFieldText("merchant", local, "Merchant: Alpha\nMerchant: Beta"),
    null,
  );
  assert.equal(
    applyFieldText("date", local, "Date: 2026-12-01")?.billDate?.slice(0, 10),
    "2026-12-01",
  );
  // Verify bytes sent to the regional reader, not only the JPEG dimensions.
  const strip = Buffer.alloc(10 * 40 * 3);
  strip.fill(255, 10 * 10 * 3, 10 * 20 * 3);
  const pixels = receiptFieldPixels(
    { field: "items", top: 0.25, bottom: 0.5 },
    { width: 10, height: 40, data: strip },
  );
  assert.ok(pixels.data.every((byte) => byte === 255));
  assert.equal(pixels.height, 10);
  const frame = Buffer.alloc(12 * 8 * 3);
  for (let y = 2; y < 4; y++) frame.fill(227, (12*y + 6)*3, (12*y + 9)*3);
  const logo = receiptFieldPixels({top:.25, bottom:.5, left:.5, right:.75},
    {data:frame, width:12, height:8});
  assert.equal(logo.width, 3);
  assert.equal(logo.height, 2);
  assert.ok(logo.data.every(byte => byte === 227));
  const read = {
    ...local,
    items,
    merchantName: "Different",
    currency: "USD",
    total: "100.00",
    backupParser: {
      schemaValidated: true,
      confidence: 80,
      model: "qa",
      promptVersion: null,
      reason: null,
    },
  };
  const proven = {...local, items, sectionEvidence:{currency:"PHP",printedCurrency:true,total:"30.00",items}};
  const damaged = [{description:"CrispMangoi9g",amount:"15.00"},{description:"Drink200m1",amount:"15.00"}];
  const named = {...proven,items:damaged,sectionEvidence:{...proven.sectionEvidence,items:damaged}};
  const table = [
    {description:"CrispyMango19g", amount:15, confidence_score:95, parser_evidence:{source_text:"1 CrispyMango19g @15"}},
    {description:"Drink 200ml", amount:15, confidence_score:94, parser_evidence:{source_text:"1 Drink 200ml @15"}},
  ];
  const corrected = scopedRegisterLabels(named,{...read,items:damaged}, {line_items:table});
  const synced = preserveReceiptSections(scopedReceiptResult("items",named,corrected), named);
  assert.deepEqual(synced.items.map(i=>i.description),["CrispMango19g","Drink200ml"]);
  assert.equal(scopedRegisterLabels(named,read,{line_items:[{...table[0],amount:16},table[1]]}),read);
  const redistributed = [{description:"Tea",amount:"14.00"},{description:"Coffee",amount:"16.00"}];
  assert.equal(scopedReceiptResult("items", proven, {...read,items:redistributed}), proven);
  assert.equal(applyFieldText("items", proven, "Tea 14.00\nCoffee 16.00"), null);
  const cashier = {...local,billDate:"2025-04-19"};
  assert.equal(applyFieldText("date",cashier,"Cashier Ana\nApril 19, 2026\n05:52:59")?.billDate,"2026-04-19T00:00:00.000Z");
  assert.equal(applyFieldText("date",cashier,"Cashier Ana\nApril 18, 2026\n05:52:59"),null);
  const merged = scopedReceiptResult("items", local, read);
  assert.deepEqual(merged.items, items);
  assert.equal(merged.merchantName, "Cafe");
  assert.equal(merged.currency, "PHP");
  assert.equal(merged.total, "30.00");
  for (const description of ["Total", "GCASH_HT"])
    assert.equal(
      scopedReceiptResult("items", local, {
        ...read,
        items: [{ description, amount: "30.00" }],
      }),
      local,
    );
  assert.equal(
    scopedReceiptResult("items", local, {
      ...read,
      items: [{ description: "Tea", amount: "15.00" }],
    }),
    local,
  );
  assert.equal(
    scopedReceiptResult("items", local, { ...read, backupParser: undefined }),
    local,
  );
  console.log(
    "PASS single-field selection, geometry, payload extent, conflicting evidence, balance and merge isolation",
  );
}
void main();
