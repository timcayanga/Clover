import assert from "node:assert/strict";
import { expandPrintedRow } from "../lib/openai-import-parser";
const row = expandPrintedRow({ printed_row: "Green Tea 1.25", score: 86 });
assert.deepEqual(row, {
  description: "Green Tea",
  quantity: null,
  unit_price: null,
  amount: 1.25,
  confidence_score: 86,
  source_text: "Green Tea 1.25",
  parser_evidence: {
    page: 1,
    source_text: "Green Tea 1.25",
    reason: "Printed receipt photo",
  },
});
for (const printed_row of [
  "Tea -1.25",
  "Tea 1.25 2.50",
  "2 Tea 2.50",
  "Tea 1,25",
  "Tea\n1.25",
  "Tea",
  null,
])
  assert.throws(() => expandPrintedRow({ printed_row, score: 80 }));
console.log("Dense register checks passed");
