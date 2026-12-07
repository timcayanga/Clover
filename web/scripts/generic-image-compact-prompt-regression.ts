import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync(join(process.cwd(), "lib/openai-import-parser.ts"), "utf8");

assert.match(
  source,
  /const buildCompactGenericImageInputPayload = \(params:[\s\S]*?Parse this one-page financial image for Clover\./,
  "Cold generic images need a compact, document-aware prompt."
);
assert.match(
  source,
  /:\s*isSinglePageGenericImage && inputText\.trim\(\)\.length === 0\s*\?\s*buildCompactGenericImageInputPayload/,
  "Only textless, single-page generic images may use the compact prompt."
);
assert.match(
  source,
  /strict:\s*true,\s*schema:\s*compactPhoto\s*\?\s*photoSchema\s*:\s*isReceiptMode\s*\?\s*useReceiptCoreOnly\s*\?\s*openAIReceiptCoreJsonSchema\s*:\s*openAIReceiptJsonSchema\s*:\s*openAIJsonSchema/,
  "The compact path must retain the strict full response schema."
);

console.log("Single-page generic image prompts are compact without relaxing validation.");
