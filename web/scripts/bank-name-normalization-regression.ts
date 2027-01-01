import assert from "node:assert/strict";
import { normalizeBankName, inferBankNameFromText, getBankPriorityIndex } from "@/lib/data-qa-banks";

for (const [input, expected] of [
  [" ＢＰＩ ", "BPI"],
  ["Rizal Commercial Banking Corporation", "RCBC"],
  ["CIMB via GCash", "GCash"], // Existing alias precedence, not word order.
  ["Acme  Holdings", "Acme Holdings"],
  ["statement.csv", "Unknown"],
  ["Downloaded 2026-09-01", "Unknown"],
  ["", "Unknown"],
] as const) assert.equal(normalizeBankName(input), expected);
assert.equal(inferBankNameFromText("PayPal settlement via BPI"), "BPI");
assert.equal(inferBankNameFromText("JP Morgan Chase transfer"), "JP Morgan Chase");
assert.equal(getBankPriorityIndex("ＢＰＩ"), 0);
assert.equal(getBankPriorityIndex("Rizal Commercial Banking Corporation"), 2);
assert.equal(getBankPriorityIndex("Unregistered Institution"), -1);
console.log("PASS bank Unicode normalization, alias precedence, unknown/source labels and priority");
