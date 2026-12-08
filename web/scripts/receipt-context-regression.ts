import { storefrontHeading } from "../lib/receipt-fresh-table";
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

assert.equal(
  storefrontHeading(
    "Blue Market Town Stores",
    "Blue Market",
    "Blue Markct",
    "Blue Market",
  ),
  "Blue Market",
);
assert.equal(
  storefrontHeading(
    "Blue Market Town Stores",
    "Blue Market",
    "Blue Markct",
    "Red Stores",
  ),
  "Blue Market Town Stores",
);
const damaged = text.replace("Total 13.00", "Total 18.00");
const invoice = (text: string) =>
  printedContext(
    { ...p, currencySource: "user_default", currencyMentions: [] },
    raw({ text }),
    undefined,
    undefined,
    true,
  );
assert.equal(invoice(damaged).invoiceSuggestion?.total, "13.00");
assert.equal(invoice(damaged).total, null);
assert.equal(invoice(damaged).requiresReview, true);
assert.equal(outstandingTable(damaged, "Balance Due 13.00"), null);
assert.equal(
  invoice(damaged.replace("Tea 3.00", "Tea 4.00")).invoiceSuggestion,
  undefined,
);
assert.equal(invoice(damaged + "\nDeposit 5.00").invoiceSuggestion, undefined);
const box = (text: string, x: number, y: number, w: number) => ({
  text,
  box: [x, y, x + w, y + 0.02],
  confidence: 0.65,
});
const lines = [
  box("AB Juice", 0.1, 0.2, 0.38),
  box("1.00", 0.8, 0.2, 0.12),
  box("AB", 0.1, 0.24, 0.06),
  box("Brown Bread", 0.23, 0.24, 0.3),
  box("2.00", 0.8, 0.24, 0.12),
  box("AB Tea", 0.1, 0.28, 0.38),
  box("3.00", 0.8, 0.28, 0.12),
  box("Amount Due", 0.2, 0.35, 0.3),
];
const card = (amount: string, opticalLines = lines) =>
  printedContext(
    p,
    raw({
      text:
        "CHECK NUMBER 42.30\nAMOUNT DUE " + amount + "\nCredit Card " + amount,
      opticalLines,
    }),
    undefined,
    undefined,
    true,
  );
assert.equal(card("6.00").total, "6.00");
assert.deepEqual(
  card("6.00").items.map((i) => i.description),
  ["AB Juice", "AB Brown Bread", "AB Tea"],
);
assert.equal(card("6.00").requiresReview, true);
assert.equal(card("7.00").invoiceSuggestion, undefined);
assert.equal(card("7.00"), p);
assert.equal(
  card(
    "6.00",
    lines.filter((l) => l.text !== "Brown Bread"),
  ),
  p,
);

const social = (confidence: number, tag: string) =>
  printedContext(
    {
      ...p,
      merchantName: "Bluemorket Cafe",
      items: [{ description: "Steak", amount: "12.00" }],
    },
    raw({
      text:
        "Bluemorket Cafe\nSteak 12.00\nMEDIUM RARE\nTotal 12.00\nThanks\n" +
        tag,
      opticalLines: [{ ...box("Bluemorket Cafe", 0.1, 0.1, 0.5), confidence }],
    }),
    undefined,
    undefined,
    true,
  );
assert.equal(social(0.5, "#bluemarketfans").merchantName, "Bluemarket Cafe");
assert.equal(
  social(0.5, "#bluemarketfans").items[0].description,
  "Steak MEDIUM RARE",
);
assert.equal(social(0.99, "#bluemarketfans").merchantName, "Bluemorket Cafe");
assert.equal(social(0.5, "#someotherfans").merchantName, "Bluemorket Cafe");

console.log("Receipt context checks passed");
