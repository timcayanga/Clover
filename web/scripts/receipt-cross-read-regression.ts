import { encodeLocalReceiptOcr } from "../lib/local-receipt-ocr-envelope";
import assert from "node:assert/strict";
import { parseReceiptPhotoText } from "../lib/split-bill";
import {
  reviewFinalRead,
  crossReadHeading,
  pairedFoodCheck,
  recoverFadedCheck,
  recoverGuestCheck,
} from "../lib/receipt-cross-read";
const base = parseReceiptPhotoText("", "USD");
const scan = (receiptText: string) => ({
  ...base,
  receiptText: encodeLocalReceiptOcr({ text: receiptText }),
  merchantName: "Oak Cafe",
  currency: "USD",
  currencyWarning: null,
  total: null,
  billDate: null,
  backupParser: {
    ...base.backupParser!,
    schemaValidated: true,
    confidence: 92,
  },
});
const day = "2024-06-03T00:00:00.000Z";
const v = {
  merchant_raw: "Oak Cafe",
  currency: "USD",
  transaction_date: day.slice(0, 10),
  total: 11,
  tax: 1,
  subtotal: 10,
  line_items: ["Apple Pie", "Lemon Tea"].map((description) => ({
    description,
    amount: 5,
    quantity: 1,
    confidence_score: 90,
    parser_evidence: { source_text: description + " $5.00" },
  })),
};
{
  const text =
    "Oak Cafe\nApple Pie\nLemon Tea $5.00\nSubtotal $10.00\nTax\nTotal $11.00";
  const p = scan(text.replace("Total $11.00", "Total"));
  const h = { ...scan(text), total: "11.00", billDate: day };
  const result = recoverFadedCheck(p, h, v);
  assert.equal(result.total, "11.00");
  assert.equal(result.items.length, 2);
  assert.equal(result.requiresReview, true);
  for (const bad of [
    text.replace("Tax", "Tax $2.00"),
    text.replace("Apple Pie", "Apple Pie $7.00"),
    text + "\nRefund",
    text.replace("Lemon", "Berry"),
  ])
    assert.equal(
      recoverFadedCheck(
        p,
        { ...h, receiptText: encodeLocalReceiptOcr({ text: bad }) },
        v,
      ),
      p,
    );
  assert.equal(recoverFadedCheck(p, h, { ...v, tip: 1 }), p);
  assert.equal(
    recoverFadedCheck(p, h, { ...v, transaction_date: "2020-01-01" }),
    p,
  );
  assert.equal(
    recoverFadedCheck(p, h, {
      ...v,
      line_items: v.line_items.map((i) => ({ ...i, parser_evidence: null })),
    }),
    p,
  );
  assert.equal(recoverFadedCheck(p, h, { ...v, currency: "CAD" }), p);
  assert.equal(result.receiptText, p.receiptText);
  assert.equal(result.deviceItemEvidence, h.receiptText);
}
{
  const text =
    "Oak Cafe\nRIVER HOTEL\nJUNO3'24 2:40PM\n1 Apple Pie 5.00\n1 Lemon Tea 5.00\nSUBTOTAL 10.00\nTAX 10% 1.00\nPAYMENT DUE $11.00\nGRATUITY\nTOTAL\nROOM #\nPRINT NAME";
  const p = scan(text.replace("Apple Pie 5.00", "5.00\nApple Pie")),
    h = scan(text);
  const result = recoverGuestCheck(p, h, v);
  assert.equal(result.billDate, day);
  assert.equal(result.total, "11.00");
  assert.equal(result.merchantName, "Oak Cafe RIVER HOTEL");
  assert.deepEqual(
    result.items.map((i) => i.amount),
    ["5.00", "5.00", "1.00"],
  );
  assert.equal(result.requiresReview, true);
  for (const bad of [
    text.replace("10%", "11%"),
    text.replace("GRATUITY", "GRATUITY 2.00"),
    text.replace("5.00", "6.00"),
    text + "\nPAID 15.00",
  ])
    assert.equal(recoverGuestCheck(p, scan(bad), v), p);
}
{
  const a =
    "Birch House\n2 Guests Server: Sam\nApple Pie $5.00\nLemon Tea $5.00\nFood $10.00\nTax $1.00\nTotal $11.00";
  const b = a.replace("Apple Pie $5.00", "$5.00\nApple Pie");
  const bill = (t: string) => ({
    ...scan(t),
    merchantName: "Birch House",
    total: "11.00",
    billDate: day,
  });
  assert.equal(pairedFoodCheck(bill(a), bill(b))?.items.length, 2);
  for (const bad of [
    b + "\nRefund",
    b.replace("Lemon", "Orange"),
    b.replace("5.00", "6.00"),
    b.replace("Food", "Total"),
  ])
    assert.equal(pairedFoodCheck(bill(a), bill(bad)), null);
  const p = {
    ...bill("Oak Hall\nFamily Restaurant"),
    merchantName: "Family Restaurant",
  };
  const name = "The Other Restaurant";
  assert.equal(
    crossReadHeading(p, bill(b), { merchant_raw: name, total: 11 }),
    p,
  );
  const short = {
    ...bill("Oak House\nFamily Restaurant"),
    merchantName: "Family Restaurant",
  };
  const full = "A Oak House Family Restaurant";
  assert.equal(
    crossReadHeading(short, bill("A Oak House\nFamily Restaurant"), {
      merchant_raw: full,
      total: 11,
    }).merchantName,
    full,
  );
}

import { pendingReceiptLines } from "../../shared/split-bill-experience";
{
  const text =
    "Guests: 2\nJ7 Member 123456789012\nGST No.: 000123456789\nStore # K250018\n123 Main Blvd. West CA 94560\nAuth: 042402";
  const noise = [
    ["Guests:", "300.04"],
    ["Table 53/1 7:57 PM Guests:", "400.20"],
    ["J7 Member", "1234567890.12"],
    ["GST No", "1234567.89"],
    ["Store", "2500.18"],
    ["123 Main Blvd. West CA", "945.60"],
    ["Auth", "424.02"],
  ].map(([description, amount]) => ({ description, amount }));
  const keep = [
    "Guest 2 Coffee",
    "Chicken Tenders",
    "Member Special",
    "Table Salt",
    "Store",
    "Auth",
  ].map((description) => ({ description, amount: "3.00" }));
  assert.deepEqual(pendingReceiptLines([...noise, ...keep], null, text), keep);
  assert.deepEqual(pendingReceiptLines(noise, null, ""), noise);
  assert.deepEqual(pendingReceiptLines([noise[3]], noise[3].amount, text), [
    noise[3],
  ]);
}

import {
  simplifyMenuIndexes,
  restoreMenuCounts,
} from "../lib/receipt-cross-read";
{
  const menu = ["12. Soup", "21. Rice", "35. Cake"];
  const make = (names: string[]) => ({
    ...scan("Dine In\n" + names.map((n) => n + " $3.00").join("\n")),
    total: "9.00",
    items: names.map((description) => ({
      description,
      amount: "3.00",
      quantity: 1,
    })),
  });
  const p = make(menu),
    h = scan(menu.join("\n"));
  assert.deepEqual(
    simplifyMenuIndexes(p, h).items.map((i) => i.description),
    ["Soup", "Rice", "Cake"],
  );
  assert.equal(simplifyMenuIndexes(p, scan("12. Soup")), p);
  for (const names of [
    ["12. Soup", "21. Soup", "35. Cake"],
    ["6.5 oz Juice", "3.5 oz Tea", "4.5 oz Soda"],
  ]) {
    const bill = make(names);
    assert.equal(simplifyMenuIndexes(bill, scan(names.join("\n"))), bill);
  }
  const coded = make(["#12-A.B. - Garden Salad"]);
  assert.equal(
    simplifyMenuIndexes(coded, scan("#12-A.B.\nGarden Salad")).items[0]
      .description,
    "Garden Salad",
  );
  assert.equal(simplifyMenuIndexes(coded, scan("Garden Salad")), coded);
}
{
  const p = {
    ...scan("2 Soup 6.00\n1 Rice 2.00\nSubtotal: 8.00"),
    total: "8.00",
    items: [
      { description: "Soup", amount: "6.00", quantity: 2 },
      { description: "Rice", amount: "2.00", quantity: 1 },
    ],
  };
  assert.equal(
    restoreMenuCounts(p, scan("2 Soup\n1 Rice")).items[0].description,
    "2 × Soup",
  );
  for (const s of [
    "1 Soup\n1 Rice",
    "2 Soup 3.00\n1 Rice",
    "2 Soup\n2 Soup\n1 Rice",
  ])
    assert.equal(restoreMenuCounts(p, scan(s)), p);
}



{
  const a = scan("1 Apple Tart 14.00\n1 € 13.00\nTotal 27.00"),
    b = scan("1 Appie Tart\nSoup\nTotal 27.00");
  const p = {
    ...a,
    currency: "EUR",
    total: "27.00",
    items: [
      { description: "Appie Tart", amount: "14.00" },
      { description: "Soup", amount: "13.00" },
    ],
  };
  const v = {
    currency: "USD",
    total: 27,
    line_items: [
      {
        description: "Apple Tart",
        amount: 14,
        quantity: 1,
        confidence_score: 97,
        parser_evidence: { source_text: "1 Apple Tart 14.00" },
      },
    ],
  };
  const r = reviewFinalRead(p, a.receiptText, b.receiptText, v);
  assert.equal(r.items[0].description, "Apple Tart");
  assert.ok(r.currencyWarning);
  assert.equal(r.requiresReview, true);
  assert.equal(
    reviewFinalRead(p, a.receiptText, b.receiptText, { ...v, currency: "EUR" })
      .currencyWarning,
    null,
  );
  assert.equal(
    reviewFinalRead(p, a.receiptText, b.receiptText, {
      ...v,
      line_items: v.line_items.concat(v.line_items),
    }).items,
    p.items,
  );
  assert.equal(
    reviewFinalRead(p, a.receiptText, b.receiptText, { ...v, total: 28 }),
    p,
  );
}
console.log("Cross-read receipt checks passed");
