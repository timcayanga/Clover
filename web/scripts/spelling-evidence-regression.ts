import assert from "node:assert/strict";
import {encodeLocalReceiptOcr,readLocalReceiptOcrText,refineReceiptItemWords} from "../lib/local-receipt-ocr-envelope";
const text = "Pandan Rlce 95.00\nPandan Rlce 95.00";
const rows = [1,2].map(() => ({description:"Pandan Rlce",amount:"95.00"}));
for (const [suggestions, expected] of [
  [["Pandan Rice"],"Pandan Rice"],
  [["Pandan Rice","Pandan Race"],"Pandan Rlce"],
  [["Pandan 1000"],"Pandan Rlce"],
  [[],"Pandan Rlce"],
] as const) {
  const source = encodeLocalReceiptOcr({text,engine:"ppocr-v5-local",
    itemWordCorrections:suggestions.map(corrected=>({original:"Pandan Rlce",corrected}))});
  assert.deepEqual(refineReceiptItemWords(source,rows),rows.map(row=>({...row,description:expected})));
  assert.equal(readLocalReceiptOcrText(source),text);
}
