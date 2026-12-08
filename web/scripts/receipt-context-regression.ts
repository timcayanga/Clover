import assert from "node:assert/strict";
import {
  printedContext,
  damagedRegisterDay,
  clippedRegisterDay,
  outstandingTable,
} from "../lib/receipt-printed-context";
import { encodeLocalReceiptOcr as raw } from "../lib/local-receipt-ocr-envelope";
import type { ReceiptPreviewResult } from "../lib/split-bill";
const a = "12:14 A 09/23/181\nCafe",
  b = "12:14 B 09/23/181\nPortland, OR 97201";
assert.equal(
  clippedRegisterDay(a, b, "2020-09-23")?.slice(0, 10),
  "2018-09-23",
);
for (const other of [a, b.replace("181", "191"), b.replace("OR 97201", "UK")])
  assert.equal(clippedRegisterDay(a, other, "2020-09-23"), null);
assert.equal(clippedRegisterDay(a, b, "2020-09-20"), null);
assert.equal(
  damagedRegisterDay(
    "Mar04'1E 07:42PM",
    "Mar04'19 07:42PM",
    "2016-03-04",
  )?.slice(0, 10),
  "2016-03-04",
);
assert.equal(
  damagedRegisterDay("Mar04'18 07:42PM", "Mar04'19 07:42PM", "2016-03-04"),
  null,
);
assert.equal(
  damagedRegisterDay("Mar04'1E 07:42PM", "Mar04'19 07:42PM", "2020-03-04"),
  null,
);
const t = raw({ text: "Blue iver\nTea\nwww.blueriver.com" });
const p = {
  merchantName: "Blue iver",
  items: [{ description: "Egg Sandwich", amount: "3.50" }],
  participants: [],
  splitAllocations: [],
  confidence: 94,
  receiptText: t,
} as unknown as ReceiptPreviewResult;
const repaired = printedContext(p, t);
assert.equal(repaired.merchantName, "Blue River");
assert.equal(repaired.requiresReview, true);
assert.equal(repaired.receiptText, t);
assert.equal(printedContext(repaired, t), repaired);
assert.equal(printedContext(p, raw({ text: "Blue iver\nwww.example.com" })), p);
assert.equal(
  printedContext({ ...p, participants: ["A"] }, t).merchantName,
  p.merchantName,
);
const text =
  "Cafe NSW 2000\nGuests: 2\nToast (2 @5.00) 10.00\nTea 3.00\n3 Items\nTotal 13.00\nBalance Due $ 13.00\nTAX INVOICE\nABN: 12 345 678 901\nwww.example.com.au";
assert.equal(outstandingTable(text, "Balance Due 13.00")?.items.length, 2);
for (const other of [
  text.replace("3 Items", "2 Items"),
  text.replace("5.00", "4.00"),
  text + "\nPAID",
  text.replace("Tea 3.00", "Tea 4.00"),
])
  assert.equal(outstandingTable(other, "13.00"), null);
assert.equal(outstandingTable(text, "12.00"), null);
const register = (tax: string) =>
  printedContext(
    { ...p, currency: "USD", total: "10.50" },
    raw({
      text: "2 Juice 10.00\nFood 10.00\nTax " + tax + "\nTOTAL DUE 10.50",
    }),
    undefined,
    undefined,
    true,
  );
assert.equal(register("0.50").items[0].amount, "10.00");
assert.equal(register("0.50").items[0].quantity, 2);
assert.equal(register("0.51").items[0].amount, "3.50");
console.log("Receipt context checks passed");
