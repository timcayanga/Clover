import "./receipt-fresh-table-regression";
import { pairedPrintedTable as menuRoute } from "../lib/receipt-verified-basket";
import { suggestReversedDate } from "../lib/receipt-contact-date";
import { pairedCounterSubtotal, reviewTrailingCredit, reviewDisplacedTable, normalizePricedSides, retainDisputedTax } from "../lib/receipt-reviewed-table";
import { receiptNonMerchant } from "../lib/receipt-cross-read";
import { recoverTableLabels, recoverCompTable, restorePrintedBrand } from "../lib/receipt-cross-read";
import { pairedTimedCheck } from "../lib/receipt-quantity-table";
import { pairedVenueBasket } from "../lib/receipt-bounded-basket";
import { pairedPickupTable, recoverDepartmentCheck } from "../lib/receipt-pickup-table";
import { recoverFrenchRegister } from "../lib/receipt-inclusive-vat";
import { restoreRegisterSpelling } from "../lib/receipt-register-spelling";
import { pairedDiscountTable, pairedNetPrices } from "../lib/receipt-net-price";
import { recoverInclusiveRegister, recoverShiftedRegister } from "../lib/receipt-register-savings";
import { recoverCounterChoices } from "../lib/receipt-paired-columns";
import { pairedGiftActivation } from "../lib/receipt-register-reconciliation";
import { recoverWeightedBalance, recoverClippedRegister } from "../lib/receipt-register-savings";
import { excludeMarginFragments } from "../lib/receipt-cross-read";
import { pairedMenuSpelling } from "../lib/receipt-menu-check";
import {
  pairedMealBundles,
  receiptChainName,
} from "../lib/receipt-paired-columns";
import { pairedGuestTable } from "../lib/receipt-menu-check";
import {
  pairedBrokenDate,
  pairedTicketDate,
} from "../lib/receipt-date-evidence";
import { pairedGuestPrices, pricedTicket } from "../lib/receipt-unit-columns";
import {
  recoverNumberedCoupon,
  recoverPrintedFees,
  pairedServiceSummary,
  reviewedRegisterPreview,
} from "../lib/receipt-service-summary";
import {
  paymentAsMerchant,
  needsReceiptPhotoBackup,
} from "../lib/device-receipt";
import {
  pairedInvoiceTable,
  excludeReceiptMetadata,
  pairedMenuLayout,
  pairedPaidRegister,
  pairedShopLines,
  pairedMenuQualifiers,
  supportedShop,
  repeatedRegisterLabels,
  separateMenuExtensions,
} from "../lib/receipt-cross-read";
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

import {
  pairedCounterMeal,
  restoreMenuDetails,
} from "../lib/receipt-menu-continuations";
{
  const header = "Oak Cafe\nJun 3, 2024\n";
  const table =
    "FOR HERE\nChicken Plate $10.00\n1/2 Chicken, Rice\nSubtotal $10.00\nSales Tax $1.00\nTotal $11.00";
  const make = (s: string) => ({
    ...scan(header + s),
    billDate: day,
    total: "11.00",
    items: [{ description: "Chicken Plate", amount: "10.00" }],
  });
  const p = make(table),
    h = make(table.replace("FOR HERE", "For here"));
  assert.equal(
    pairedCounterMeal(p, h)?.items[0].description,
    "Chicken Plate · 1/2 Chicken, Rice",
  );
  for (const bad of [
    table.replace("Rice", "Tea"),
    table.replace("$1.00", "$2.00"),
    table + "\nRefund",
    table + "\nSoup $1.00",
  ]) {
    assert.equal(pairedCounterMeal(p, make(bad)), null);
  }
  assert.equal(restoreMenuDetails(p, h).items[0].amount, "10.00");
  assert.equal(restoreMenuDetails(p, make(table.replace("Rice", "Tea"))), p);
}
{
  const valid = { description: "Visa Gift Card", amount: "20.00" };
  const noise = [
    { description: "Authorization", amount: "1732.45" },
    { description: "Staff Ticket: #29 Visa", amount: "7286.00" },
    { description: "Authorized Amount", amount: "20.00" },
  ];
  assert.deepEqual(
    pendingReceiptLines(
      [...noise, valid],
      "20.00",
      "Authorization 173245\nVisa 7286\nAuthorized Amount $20.00",
    ),
    [valid],
  );
  assert.deepEqual(
    pendingReceiptLines(noise, null, "Authorization 198700"),
    noise,
  );
}
import {
  pairedUnitColumns,
  readUnitColumns,
} from "../lib/receipt-unit-columns";
{
  const make = (rows: string) => ({
    ...scan(
      "Oak Cafe\nDate: 2024-06-03 12:30\nItem | QTY | Amount\n" +
        rows +
        "\nTotal: 12.00\nSub Total : 12.00\nTaxes: 0.00\nDiscount : 0.00",
    ),
    total: "12.00",
    billDate: day,
  });
  const h = make("Soup 1 3.00\nSoup 1 3.00\nTea 1 2.00\nCoffee 1 4.00");
  const p = make("Soup 3.00\nSoup\nTea 00\n2.\nCoffee 4.00");
  assert.equal(readUnitColumns(h)?.items.length, 4);
  assert.equal(pairedUnitColumns(p, h)?.items.length, 4);
  for (const wrong of [
    "Soup 3.00\nSoup\nTea 00\n5.\nCoffee 4.00",
    "Soup 3.00\nTea 2.00\nCoffee 4.00",
    "Soup 3.00\nSoup\nTea 99\nCoffee 4.00",
  ]) {
    assert.equal(pairedUnitColumns(make(wrong), h), null);
  }
  assert.equal(readUnitColumns(make("Soup 1 3.00\nTea 1 8.00")), null);
  assert.equal(pairedUnitColumns(p, { ...h, currency: "EUR" }), null);
}

import { recoverRegisterSavings } from "../lib/receipt-register-savings";
import {
  receiptDiscountItems,
  receiptCreditsMatch,
  receiptAdjustmentItems,
} from "../../shared/split-bill-experience";
{
  const make = (signed: boolean) => ({
    ...scan(
      "Oak\nWholesale\nMember 123456\n10001 Tea 6.00\nE 000001 /10001 1.00" +
        (signed ? "-" : "") +
        "\n10002 Rice 5.00\nE 000002 /10002 1.00" +
        (signed ? "-" : "") +
        "\nSUBTOTAL 9.00\nTAX 1.00\n**** TOTAL 10.00\nAPPROVED - Purchase\nAMOUNT: $10.00\nINSTANT SAVINGS $ 2.00",
    ),
    billDate: day,
    currencyMentions: [],
  });
  const p = make(false),
    h = make(true);
  const v = {
    merchant_raw: "Oak Wholesale",
    currency: "USD",
    transaction_date: day.slice(0, 10),
    total: 10,
    tax: 1,
    subtotal: 9,
    discount: 2,
    line_items: [
      { description: "Tea", amount: 6 },
      { description: "Rice", amount: 5 },
    ],
  };
  const result = recoverRegisterSavings(p, h, v);
  assert.equal(result.requiresReview, true);
  assert.deepEqual(result.discountParts, ["1.00", "1.00"]);
  const credits = receiptDiscountItems(
    result.items.map((i) => ({
      description: i.description,
      amount: i.amount!,
    })),
    result,
  );
  assert.deepEqual(
    credits.map((i) => i.description),
    ["Tax", "Discount (000001)", "Discount (000002)"],
  );
  assert.ok(
    receiptCreditsMatch(
      credits,
      result.discount,
      result.discountParts,
      result.receiptText,
    ),
  );
  assert.ok(
    !receiptCreditsMatch(
      [credits[1], credits[1]],
      result.discount,
      result.discountParts,
      result.receiptText,
    ),
  );
  assert.equal(recoverRegisterSavings(p, p, v), p);
  assert.equal(recoverRegisterSavings(p, h, { ...v, discount: 1 }), p);
  assert.equal(recoverRegisterSavings(p, h, { ...v, total: 11 }), p);
  assert.equal(
    recoverRegisterSavings(p, h, {
      ...v,
      line_items: v.line_items.slice().reverse(),
    }),
    p,
  );
  const charge = (text: string) =>
    receiptAdjustmentItems([{ description: "Tea", amount: "10.00" }], {
      total: "11.00",
      tip: "1.00",
      receiptText: text,
    })[0].description;
  assert.equal(charge("Gratuity 1.00"), "Tip");
  assert.equal(charge("Gratuity 1.00\n10% GRATUITY\nIS INCLUDED!"), "Gratuity");
}
import {
  settledWarehouse,
  reviewRegisterNumbers,
} from "../lib/receipt-register-savings";
{
  const text =
    "Oakwood\nWholesale\nCalgary AB T3T 0E3\nMember 123456\n12345 TEA 8.00G\n123456TPD/12345 2.00-G\n12345 TEA 8.00G\n123456TPD/12345 2.00-G\nSUBTOTAL 12.00\nTAX 1.00\nTOTAL 13.00\nACCT: MASTERCARD\nAUTH $: 15 2024/06/03\nInvoice Number: 1234\nPurchase - Card\n01 APPROVED - THANK YOU 027\nAMOUNT: $13.00";
  const make = (s: string) => ({
    ...scan(s),
    currencySource: "user_default" as const,
    currencyMentions: [],
    billDate: day,
  });
  const h = make("Oakw\n2024/06/03");
  const r = settledWarehouse(make(text), h)!;
  assert.equal(r.currency, "CAD");
  assert.equal(r.total, "13.00");
  assert.equal(r.items.length, 2);
  assert.ok(r.requiresReview);
  const credits = receiptDiscountItems(
    r.items.map((i) => ({ description: i.description, amount: i.amount! })),
    r,
  );
  assert.deepEqual(
    credits.map((i) => i.description),
    ["Tax", "TPD/12345", "TPD/12345"],
  );
  assert.ok(
    receiptCreditsMatch(credits, r.discount, r.discountParts, r.receiptText),
  );
  for (const bad of [
    text.replace("APPROVED", "DECLINED"),
    text.replace("13.00", "14.00"),
    text.replace("TPD/12345", "TPD/12346"),
    text.replace("8.00G", "9.00G"),
    text + "\nUNPAID",
  ])
    assert.equal(settledWarehouse(make(bad), h), null);
  const p = {
    ...scan("Green Tea 123456789\nAuth: 130960"),
    total: "25.00",
    items: [
      { description: "Green Tea", amount: "1234567.89" },
      { description: "Auth", amount: "1309.60" },
    ],
  };
  const cleaned = reviewRegisterNumbers(p);
  assert.equal(cleaned.items.length, 1);
  assert.equal(cleaned.items[0].amount, null);
  assert.equal(cleaned.receiptText, p.receiptText);
  assert.equal(
    reviewRegisterNumbers({ ...p, total: "1235877.49" }).items,
    p.items,

  );
}
{
  const read = (a: string, b: string) =>
    restoreMenuDetails(
      {
        ...scan(a),
        total: "10.00",
        items: [
          { description: "Lunch", amount: "7.00" },
          { description: "Tea", amount: "3.00" },
        ],
      },
      scan(b),
    ).items[0].description;
  const a = "Lunch 7.00\n*NO ONIONS\nTea 3.00";
  assert.equal(
    read(a, "Lunch\n7.00\nNO ONIONS\nTea 3.00"),
    "Lunch · NO ONIONS",
  );
  assert.equal(read(a, "Lunch\n7.00\nNO ONIONS\nCake 3.00"), "Lunch");
  assert.equal(read(a, "Lunch\n7.00\nNO ONIONS\nTea 3.00\nNO ONIONS"), "Lunch");
  const bundle = "2 Lunch, 1 rice,\n1 salad 7.00\nTea 3.00";
  assert.equal(read(bundle, bundle + "\nTax"), "Lunch · 1 rice, 1 salad");
  assert.equal(read(bundle, bundle.replace("salad", "bread")), "Lunch");
}

import { recoverRegisterColumn } from "../lib/receipt-register-savings";
import { pairedSterlingStatement } from "../lib/receipt-sterling-table";
{
  const names = ["Pears", "Apples", "Apples", "Milk", "Bread"];
  const raw = [
    "Market",
    ...names.map((n, i) => n + " " + (1000000000 + i) + " 2.00 FS"),
    "SUBTOTAL 10.00",
    "TOTAL TAX .00",
    "TOTAL 10.00",
  ].join("\n");
  const a = scan(raw),
    b = scan("Market\nTOTAL 10.00");
  const provider = {
    ...v,
    total: 10,
    tax: 0,
    line_items: names.map((description, i) => ({
      description,
      amount: i === 0 ? 2.8 : 2,
    })),
  };
  const result = recoverRegisterColumn(a, b, provider);
  assert.deepEqual(
    result.items.map((i) => i.description),
    names,
  );
  assert.equal(result.items[0].amount, "2.00");
  assert.equal(result.itemAmountsNeedReview, true);
  assert.equal(recoverRegisterColumn(a, scan("TOTAL 11.00"), provider), a);
  assert.equal(recoverRegisterColumn(a, b, { ...provider, total: 9 }), a);
  const missing = scan(raw.replace("Milk 1000000003 2.00 FS", ""));
  assert.equal(recoverRegisterColumn(missing, b, provider), missing);
}
{
  const raw = [
    "Corner Cafe",
    "DRAFT RECEIPT",
    "Statement 04/03/2024 12:00",
    "Bar Table 1",
    "Soup 4.00 B",
    "2 Tea 3.00 6.00 B",
    "SUB-TOTAL 10.00",
    "Service charge 10% 1.00 A",
    "Amount due £11.00",
    "No payment received",
    "A Tax Exempt on 1.00 : £0.00 (1.00)",
    "B VAT 20% on 8.33 : £1.67 (10.00)",
  ].join("\n");
  const bill = (t: string) => ({ ...scan(t), currency: "GBP" });
  const other = raw.replace("SUB-TOTAL", "SU8-TOTAL");
  const result = pairedSterlingStatement(bill(raw), bill(other));
  assert.equal(result?.billDate, "2024-03-04T00:00:00.000Z");
  assert.deepEqual(
    result?.items.map((i) => i.amount),
    ["4.00", "6.00", "1.00"],
  );
  assert.equal(result?.requiresReview, true);
  assert.equal(result?.itemAmountsNeedReview, true);
  for (const wrong of [
    other.replace("Tea", "Coffee"),
    other.replace("6.00", "7.00"),
    other.replace("04/03", "03/04"),
    other.replace("No payment received", "Paid"),
  ])
    assert.equal(pairedSterlingStatement(bill(raw), bill(wrong)), null);
}

import { recoverJoinedPrice } from "../lib/receipt-cross-read";
{
  const paper = scan(
    "Bistro\nTea 3.00\nGarden SaladZ5.00\nSoup 2.00\nSubtotal 30.00\nTax 3.00\nTotal 33.00",
  );
  const witness =
    "Bistro\nTea 3.00\nGarden Salad25.00\nSoup 2.00\nSubtotal 30.00\nTax 3.00\nTotal 33.00";
  const visual = {
    ...v,
    total: 33,
    tax: 3,
    subtotal: 30,
    line_items: [
      { description: "Tea", amount: 3 },
      { description: "Garden Salad", amount: 5 },
      { description: "Soup", amount: 2 },
    ],
  };
  const result = recoverJoinedPrice(paper, scan(witness), visual);
  assert.equal(result.items[1]?.amount, "25.00");
  assert.equal(result.itemAmountsNeedReview, true);
  for (const t of [
    witness.replace("25.00", "5.00"),
    witness.replace("25.00", "35.00"),
    witness + "\nGarden Salad25.00",
    witness.replace("Salad", "Burger"),
  ])
    assert.equal(recoverJoinedPrice(paper, scan(t), visual), paper);
}
{
  const names = ["Apple", "Orange", "Pear", "Milk", "Eggs"];
  const rows = names.map((n) => n + " 123456789012 F 2.00 Y");
  rows.splice(2, 0, "12345678901 012345678901 F 3.00 Y");
  const paper = scan(
    [
      ...rows,
      "SUBTOTAL 13.00",
      "TAX 5.000 % 0.65",
      "TOTAL 13.65",
      "CASH TEND 15.65",
      "CHANGE DUE 2.00",
    ].join("\n"),
  );
  const phone = ["Store", ...rows, "SUBTOTAL 13.00", "15.65", "2.00"].join(
    "\n",
  );
  const visual = {
    ...v,
    subtotal: 13,
    total: 13.65,
    tax: 0.65,
    line_items: names.map((description) => ({ description, amount: 2 })),
  };
  assert.equal(
    recoverRegisterColumn(paper, scan(phone), visual).items[2]?.description,
    "12345678901",
  );
  for (const bad of [
    phone.replace("3.00 Y", "2.00 Y"),
    phone.replace("12345678901 ", "98765432109 "),
    phone.replace("15.65", "16.65"),
  ])
    assert.equal(recoverRegisterColumn(paper, scan(bad), visual), paper);
}

import {
  pairedMenuPrice,
  backedMenuPrice,
} from "../lib/receipt-price-evidence";
{
  const raw =
    "Oak Cafe\nTea 2.00\nToast 3.80\nFruit 4.00\nSubtotal 9.00\nTax 1.00\nTotal 10.00";
  const box = [0.7, 0.3, 0.8, 0.35],
    priceEvidence = {
      original: "3.80",
      amount: "3.00",
      confidence: 0.83,
      subtotal: "9.00",
      column: ["2.00", "3.80", "4.00"],
      box,
    };
  const a = {
    ...scan(raw),
    billDate: day,
    receiptText: encodeLocalReceiptOcr({
      text: raw,
      priceEvidence,
      opticalLines: [{ text: "3.80", confidence: 0.95, box }],
    }),
  };
  const b = scan(raw.replace("3.80", "3.30"));
  const suggested = pairedMenuPrice(a, b);
  assert.equal(suggested?.items[1]?.amount, "3.00");
  assert.equal(suggested?.receiptText, a.receiptText);
  assert.equal(suggested?.itemAmountsNeedReview, true);
  const visual = {
    ...v,
    subtotal: 9,
    total: 10,
    line_items: ["Tea", "Toast", "Fruit"].map((description, i) => ({
      description,
      amount: Number(priceEvidence.column[i]),
    })),
  };
  assert.equal(backedMenuPrice(a, b, visual).items[1]?.amount, "3.00");
  assert.equal(backedMenuPrice(a, b, { ...visual, total: 11 }), a);
  for (const change of [
    { confidence: 0.3 },
    { amount: "3.01" },
    { box: [0, 0, 1, 1] },
    { column: ["2.00", "3.80", "3.80"] },
  ]) {
    const bad = {
      ...a,
      receiptText: a.receiptText.replace(
        JSON.stringify(priceEvidence),
        JSON.stringify({ ...priceEvidence, ...change }),
      ),
    };
    assert.equal(pairedMenuPrice(bad, b), null);
  }
  assert.equal(pairedMenuPrice(a, { ...b, total: "12.00" }), null);
  assert.equal(pairedMenuPrice(a, { ...b, currency: "EUR" }), null);
  assert.equal(pairedMenuPrice(a, scan(raw.replace("Toast", "Coffee"))), null);
}
import { pairedServiceColumns } from "../lib/receipt-sterling-table";
{
  const head = "OAK KITCHEN\nCAFE AND BAR\n21 Tree Street\n";
  const recap =
    "\nSub/Ttl 12.00\nService 1.50\nTotal Due 13.50\nOptional service charge added\nVAT NUMBER: 123 4567 89";
  const bill = (s: string) => ({
    ...scan(s),
    merchantName: null,
    currency: "GBP",
    total: "13.50",
  });
  const server = bill(
    head + "SUN 29/06/14 3:48pm\nTea 4.00\n2 Soup 8.00" + recap,
  );
  const phone = head + "29/06/14\nSUN\n1 Tea 4.00\n2 Soup 8.00" + recap;
  const result = pairedServiceColumns(server, bill(phone));
  assert.deepEqual(
    result?.items.map((i) => i.description),
    ["1 Tea", "2 Soup", "Service"],
  );
  assert.equal(result?.requiresReview, true);
  for (const bad of [
    phone.replace("Soup", "Bread"),
    phone.replace("8.00", "9.00"),
    phone.replace("29/06", "28/06"),
    phone.replace("1.50", "1.60"),
  ])
    assert.equal(pairedServiceColumns(server, bill(bad)), null);
}

import { pairedNumberedMeals } from "../lib/receipt-cross-read";
{
  const stamp = "SUN JUN 24 20:49:53 2018";
  const a = {
    ...scan(
      "Oak Cafe\n" +
        stamp +
        "\nServer 1\n1 #4 Soup 4.00\nHot\n1 #4 Soup 4.00\nMild\nTAX A 0.80\nTotal 8.80\nCREDIT 8.80\nCHANGE 0.00",
    ),
    merchantName: "Oak Cafe",
  };
  const reverse =
    "0.00 CHANGE\n8.80 CREDIT\n8.80 Total\n0.80 TAX\nMild\n4.00 Soup\nHot\n4.00 Soup\n" +
    stamp +
    "\nOak Cafe";
  const got = pairedNumberedMeals(a, scan(reverse));
  assert.deepEqual(
    got?.items.map((i) => i.description),
    ["Soup · Hot", "Soup · Mild"],
  );
  assert.equal(got?.billDate, "2018-06-24T00:00:00.000Z");
  assert.equal(got?.requiresReview, true);
  for (const s of [
    reverse.replace("8.80", "9.80"),
    reverse.replace("Mild", "Cold"),
    reverse.replace("2018", "2019"),
  ])
    assert.equal(pairedNumberedMeals(a, scan(s)), null);
}
{
  const read = (text: string) => scan(text).receiptText;
  const shop = {
    ...scan("North Kitchen\nCity Intl Airport"),
    merchantName: "City Intl Airport",
    total: "9.00",
  };
  const fixed = supportedShop(shop, shop.receiptText, {
    merchant_raw: "Hospitality North Kitchen",
  });
  assert.equal(fixed.merchantName, "North Kitchen");
  assert.equal(fixed.requiresReview, true);
  assert.equal(
    supportedShop(shop, shop.receiptText, {
      merchant_raw: "Different Kitchen",
    }),
    shop,
  );
  assert.equal(
    supportedShop({ ...shop, backupParser: undefined }, shop.receiptText, {
      merchant_raw: "Hospitality North Kitchen",
    }).merchantName,
    shop.merchantName,
  );
  const city = { ...shop, merchantName: "Cafe Bostom West" };
  assert.equal(
    supportedShop(city, read("Cafe Bostom West\nBoston, MA"), {
      merchant_raw: "Cafe Boston West",
    }).merchantName,
    "Cafe Boston West",
  );
  assert.equal(
    supportedShop(city, read("Cafe Bostom West\nSalem, MA"), {
      merchant_raw: "Cafe Boston West",
    }),
    city,
  );
  assert.equal(paymentAsMerchant("EFT DEBIT PAY FROM PRIMARY"), true);
  assert.equal(paymentAsMerchant("Credit Valley Cafe"), false);
  assert.equal(needsReceiptPhotoBackup({ ...shop, merchantName: "Customer Receipt" }), true);
  assert.equal(receiptNonMerchant({ ...shop, merchantName: "Receipt" }), true);
  assert.equal(receiptNonMerchant({ ...shop, merchantName: "Receipt House" }), false);
  assert.equal(
    needsReceiptPhotoBackup({ ...shop, merchantName: "Debit Card" }),
    true,
  );
  const extended = {
    ...shop,
    items: [{ description: "Tea (3 @ 3.00)", amount: "9.00" }],
  };
  const raw = read("Tea (3 @ 3.00) 9.00");
  assert.deepEqual(separateMenuExtensions(extended, raw).items, [
    { description: "Tea (3 @ 3.00)", quantity: 3, unitPrice: "3.00", amount: "9.00" },
  ]);
  const conflict = {
    ...extended,
    items: [{ ...extended.items[0], amount: "8.00" }],
  };
  assert.equal(separateMenuExtensions(conflict, raw), conflict);
  const ea = { ...shop, items: [{ description: "2 Juice", amount: "9.00" }] };
  assert.equal(
    separateMenuExtensions(ea, read("2 Juice $9.00\n$4.50 each")).items[0]
      .quantity,
    2,
  );
  assert.equal(separateMenuExtensions(ea, read("2 Juice $9.00")), ea);
  const barcode = read(
    "OAT MILK\nOAT M1LK 123456789012 4.50 N\n123456789012 4.50 N",
  );
  const cart = {
    ...shop,
    items: Array.from({ length: 2 }, () => ({
      description: "OAT M1LK",
      amount: "4.50",
    })),
  };
  assert.deepEqual(
    repeatedRegisterLabels(cart, barcode, read("OAT MILK")).items.map(
      (i) => i.description,
    ),
    ["OAT MILK", "OAT MILK"],
  );
  assert.equal(
    repeatedRegisterLabels(cart, barcode, read("OAT MILK\nOAT M1LK")),
    cart,
  );
  assert.equal(repeatedRegisterLabels(cart, barcode), cart);
}
{
  const text = (s: string) => scan(s).receiptText;
  const bill = {
    ...scan("Cafe"),
    items: [
      { description: "Open Food", amount: "4.00" },
      { description: "Open Food", amount: "4.00" },
    ],
  };
  const page = text("Open Food 4.00\nMango\nOpen Food 4.00\nSubtotal");
  const phone = text("Open Food\n$4.00\nMango\nOpen Food\nSubtotal");
  const result = pairedMenuQualifiers(bill, page, phone);
  assert.deepEqual(
    result.items.map((i) => i.description),
    ["Open Food · Mango", "Open Food"],
  );
  assert.equal(result.requiresReview, true);
  assert.equal(
    pairedMenuQualifiers(bill, page, text("Open Food\nMango")),
    bill,
  );
  assert.equal(
    pairedMenuQualifiers(bill, page, text("Open Food 5.00\nMango\nOpen Food")),
    bill,
  );
  assert.equal(pairedMenuQualifiers(bill, page, page), bill);
  const roll = {
    ...bill,
    items: [{ description: "Garden Roll [Roll]", amount: "4.00" }],
  };
  assert.equal(
    pairedMenuQualifiers(
      roll,
      text("Garden Roll 4.00\n[Roll]"),
      text("Garden Roll\n[Roll]"),
    ).items[0].description,
    "Garden Roll",
  );
  assert.equal(
    pairedMenuQualifiers(
      roll,
      text("Garden Roll 4.00\n[Roll]"),
      text("Garden Roll\n[Large]"),
    ),
    roll,
  );
}
{
  const t = (s: string) => scan(s).receiptText;
  const shop = { ...scan("Oak Cafe"), total: "18.00" };
  assert.equal(
    pairedShopLines(
      shop,
      t("Oak Cafe\nof Belmont\n42 High St"),
      t("Oak Cafe\nof Belmont"),
    ).merchantName,
    "Oak Cafe of Belmont",
  );
  assert.equal(
    pairedShopLines(shop, t("Oak Cafe\nof Belmont"), t("Oak Cafe\nof Boston")),
    shop,
  );
  assert.equal(
    pairedShopLines(
      shop,
      t("Oak Cafe\nBest Coffee"),
      t("Oak Cafe\nBest Coffee\nTable"),
    ),
    shop,
  );
  const located = { ...shop, merchantName: "Oak Cafe - Portland" };
  const address = t("Oak Cafe - Portland\n10 Main St\nPortland, OR 97201");
  assert.equal(
    pairedShopLines(located, address, address).merchantName,
    "Oak Cafe",
  );
  const heading = t("Oak Cafe\nOak Cafe - Portland");
  assert.equal(
    pairedShopLines(located, heading, heading).merchantName,
    "Oak Cafe",
  );
  assert.equal(
    pairedShopLines(located, address, t("Oak Cafe - Portland")),
    located,
  );
  const branch = { ...shop, merchantName: "Oak Cafe #901" };
  assert.equal(
    pairedShopLines(branch, t("Oak Cafe #109"), t("Oak Cafe#109 Phone"))
      .merchantName,
    "Oak Cafe",
  );
  assert.equal(
    pairedShopLines(branch, t("Oak Cafe #901"), t("Oak Cafe#109 Phone")),
    branch,
  );
}
{
  const text = [
    "River Cafe #123",
    "20 Main Street",
    "Boston, MA 02110",
    "Order Id: A1357",
    "1 Coffee $3.00",
    "1 Toast $5.00",
    "Sub Total $8.00",
    "Sales Tax $0.40",
    "Order Total $8.40",
    "Visa $8.40",
    "AUTHORIZED AMOUNT $8.40",
  ].join("\n");
  const read = (value: string) => ({ ...scan(value), billDate: day });
  const left = read(text);
  const right = read(text.replace("Street", "St"));
  const result = pairedPaidRegister(left, right);
  assert.equal(result?.merchantName, "River Cafe");
  assert.deepEqual(
    result?.items.map((i) => [i.description, i.amount]),
    [
      ["Coffee", "3.00"],
      ["Toast", "5.00"],
    ],
  );
  assert.equal(result?.total, "8.40");
  assert.equal(result?.requiresReview, true);
  for (const conflict of [
    text,
    text.replace("Toast", "Bread"),
    text.replace("A1357", "A1358"),
    text.replace("5.00", "6.00"),
    text.replace("AMOUNT $8.40", "AMOUNT $9.40"),
    text.replace("Sub Total", "Add cream\nSub Total"),
    text + "\nTip $1.00",
  ])
    assert.equal(pairedPaidRegister(left, read(conflict)), null);
  assert.equal(pairedPaidRegister(left, { ...right, total: "9.00" }), null);
}
{
  const text = scan("TH ORCHARDPEA\nMain Street").receiptText;
  const bill = {
    ...scan(""),
    merchantName: "TH ORCHARDPEA",
    total: "8.00",
    billDate: day,
    items: [
      { description: "Orchard Blend", amount: "5.00" },
      { description: "Tea Cake", amount: "3.00" },
    ],
  };
  const visual = {
    merchant_raw: "The Orchard Tea Room",
    total: 8,
    transaction_date: day.slice(0, 10),
  };
  assert.equal(
    supportedShop(bill, text, visual).merchantName,
    visual.merchant_raw,
  );
  assert.equal(supportedShop(bill, text, { ...visual, total: 9 }), bill);
  assert.equal(
    supportedShop({ ...bill, items: bill.items.slice(0, 1) }, text, visual)
      .merchantName,
    bill.merchantName,
  );
}
{
  const read = (text: string) => ({ ...scan(text), billDate: day });
  const order = [
    "Oak Cafe",
    "Bill: 22 Table : 5",
    "2 Tea 8.00",
    "1 Cake 2.00",
    "Subtotal 10.00",
    "Tax 1.00",
    "Total 11.00",
    "Service Charge 20% 2.00",
    "Total $13.00",
    "Suggested Tip : 15% (1.65)",
    "20% (2.20)",
  ].join("\n");
  const other = order.replace("Table :", "Table:");
  const result = pairedServiceSummary(read(order), read(other));
  assert.equal(result?.total, "13.00");
  assert.equal(result?.items[0].quantity, 2);
  assert.equal(result?.requiresReview, true);
  for (const conflict of [
    other.replace("Cake", "Soup"),
    other.replace("20% 2", "25% 2"),
    other.replace("11.00", "11.01"),
    other + "\nTip $1.00",
  ])
    assert.equal(pairedServiceSummary(read(order), read(conflict)), null);
  assert.equal(
    pairedServiceSummary(read(order), { ...read(other), billDate: null }),
    null,
  );
  const discounted = [
    "Rewards",
    "River Cafe",
    "34 Market St",
    "Portland, OR 97201",
    "Check #43",
    "Lunch $10.00",
    "10% (10.00%) - $1.00",
    "Subtotal $9.00",
    "Service Charge (20%) $2.00",
    "Tax $0.90",
    "Total $11.90",
  ].join("\n");
  const shifted = discounted
    .replace("Lunch ", "Lunch\n")
    .replace("Tax $0.90", "$0.90\nTax");
  const check = pairedServiceSummary(read(discounted), read(shifted));
  assert.equal(check?.merchantName, "River Cafe");
  assert.equal(check?.discount, "1.00");
  assert.equal(check?.total, "11.90");
  assert.equal(
    pairedServiceSummary(
      read(discounted),
      read(shifted.replace("1.00", "1.01")),
    ),
    null,
  );
}
{
  const read = (text: string) => ({
    ...scan(text),
    billDate: day,
    total: "15.75",
    subtotal: "15.00",
    tax: "0.75",
  });
  const table = [
    "Guest check",
    "River Cafe",
    "124 Main Street",
    "https://www.rivercafe.com",
    "QTY NAME U/P PRICE",
    "2 Tea 3.00 6.00",
    "1 Lunch",
    "9.00",
    "Subtotal: 15.00",
    "Tax(5%): 0.75",
    "Total: 15.75",
  ].join("\n");
  const other = table.replace("2 Tea 3.00 6.00", "Tea 3.80 6.00\n2");
  const result = pairedGuestPrices(read(table), read(other));
  assert.equal(result?.merchantName, "River Cafe");
  assert.equal(result?.items[0].quantity, 2);
  assert.equal(result?.items[0].unitPrice, "3.00");
  assert.equal(result?.items[1].amount, "9.00");
  for (const conflict of [
    other.replace("rivercafe", "another"),
    other.replace("Lunch", "Dinner"),
    other.replace("6.00", "7.00"),
    other.replace("\n2\n", "\n3\n"),
    other + "\nTip 1.00",
  ])
    assert.equal(pairedGuestPrices(read(table), read(conflict)), null);
}
{
  const text = [
    "River",
    "Cafe",
    "#31 Main Street",
    "Invoice",
    "Ticket No:3 Date:24-Nov-16",
    "Table No: 2 Time:9:12 PM",
    "Items Qty Price Total",
    "Tea 1 2.00 2.00",
    "Tea 1 2.00 2.00",
    "Total: $ 4.00",
  ].join("\n");
  const read = (s: string) => ({ ...scan(s), merchantName: "Cafe" });
  const ticket = pricedTicket(read(text));
  assert.equal(ticket?.merchantName, "River Cafe");
  assert.equal(ticket?.billDate, "2016-11-24T00:00:00.000Z");
  assert.equal(ticket?.total, "4.00");
  assert.equal(ticket?.items.length, 2);
  assert.equal(ticket?.requiresReview, true);
  for (const conflict of [
    text.replace("4.00", "5.00"),
    text.replace("1 2.00", "2 2.00"),
    text + "\nUnpaid",
  ])
    assert.equal(pricedTicket(read(conflict)), null);
}
{
  const summary =
    "Subtotal: $20.00\nLunch Discount 50% Off: -$10.00\nTax: $1.00\nTotal: $11.00\nYou have saved: $10.00";
  const read = (s: string) => ({
    ...scan("River Cafe\n" + s + "\n" + summary),
    billDate: day,
    total: "11.00",
    tax: "1.00",
    subtotal: "20.00",
  });
  const left = read("A Soup $8.00\nBread\n$12.00");
  const right = read("1 Soup $8-00\n1 Bread $12.00");
  const result = reviewedRegisterPreview(left, right);
  assert.equal(result?.discount, "10.00");
  assert.deepEqual(
    result?.items.map((i) => i.description),
    ["Soup", "Bread"],
  );
  assert.equal(
    reviewedRegisterPreview(left, {
      ...right,
      currencyWarning: "Check currency",
    }),
    null,
  );
  assert.equal(
    reviewedRegisterPreview(left, read("1 Soup $8.00\n1 Rice $12.00")),
    null,
  );
  assert.equal(
    reviewedRegisterPreview(left, { ...right, total: "12.00" }),
    null,
  );
}
{
  const raw = (s: string) => scan(s).receiptText;
  const wrong = { ...scan(""), merchantName: "No cheese" };
  const a = raw("River Cafe #1245\n33 Market St");
  const b = raw("River Cafe #1245 Special\n33 Market St");
  assert.equal(pairedShopLines(wrong, a, b).merchantName, "River Cafe");
  assert.equal(
    pairedShopLines(wrong, a, raw("River Cafe #1246\n33 Market St")),
    wrong,
  );
  const counted = {
    ...wrong,
    items: [
      { description: "Adult", amount: "20.00", quantity: 4, unitPrice: "5.00" },
    ],
  };
  assert.equal(
    separateMenuExtensions(
      counted,
      raw("Qty Description Total Tax\n4 Adult 20.00 SR"),
    ).items[0].description,
    "4 × Adult",
  );
  assert.equal(
    separateMenuExtensions(
      counted,
      raw("Qty Description Total Tax\n3 Adult 20.00 SR"),
    ),
    counted,
  );
}
{
  const ticket = [
    "River Kitchen",
    "Restaurant",
    "15 Rue Centrale",
    "75006 PARIS",
    "TEL 01.22.33.44.55",
    "Table 1",
    "1 Verre Vin 6.00",
    "1 Pizza 6.00",
    "HT Service Compris TVA TTC",
    "TVA 20% 10.00 2.00 12.00",
    "TOTAL 12.00",
    "03-06-2024 12:00:00",
    "RCS. 123 456 789 01234",
  ].join("\n");
  const read = (s: string) => ({
    ...scan(s),
    billDate: day,
    total: "12.00",
    currencySource: "user_default" as const,
  });
  const other = ticket.replace("Pizza", "Piz2a");
  const result = reviewedRegisterPreview(read(ticket), read(other));
  assert.equal(result?.currency, "EUR");
  assert.equal(result?.merchantName, "River Kitchen");
  assert.equal(result?.items.length, 2);
  assert.equal(result?.tax, null);
  assert.equal(result?.requiresReview, true);
  for (const conflict of [
    other.replace("6.00", "7.00"),
    other.replace("PARIS", "LYON"),
    other.replace("Piz2a", "Pie"),
    other + "\nUSD",
    other.replace("RCS", "Ref"),
  ])
    assert.equal(reviewedRegisterPreview(read(ticket), read(conflict)), null);
}
{
  const phone = scan(
    "River Cafe\n1 Soup 4.00\n2 Tea 6.00\n@ 3.00\nSubtotal 10.00\nTax 1.00\nTotal 11.00",
  );
  const bill = {
    ...scan("River Cafe\n€ 4.00"),
    merchantName: "River Cafe",
    billDate: day,
    currencyWarning: "Check currency",
    subtotal: "10.00",
    tax: "1.00",
    total: "11.00",
    items: [{ description: "Table 22", amount: "22.00" }],
  };
  const visual = {
    merchant_raw: "River Cafe",
    transaction_date: day.slice(0, 10),
    total: 11,
    subtotal: 10,
    tax: 1,
    line_items: [
      { description: "Soup", quantity: 1, amount: 4, confidence_score: 95 },
      {
        description: "Tea",
        quantity: 2,
        unit_price: 3,
        amount: 6,
        confidence_score: 95,
      },
    ],
  };
  const result = reviewFinalRead(
    bill,
    bill.receiptText,
    phone.receiptText,
    visual,
  );
  assert.equal(result.currencyWarning, bill.currencyWarning);
  assert.equal(result.requiresReview, true);
  assert.deepEqual(
    result.items.map((i) => i.amount),
    ["4.00", "6.00"],
  );
  const conflict = reviewFinalRead(bill, bill.receiptText, phone.receiptText, {
    ...visual,
    tax: 2,
  });
  assert.deepEqual(conflict.items, bill.items);
}
{
  const raw = (s: string) => scan(s).receiptText;
  const drink = {
    ...scan(""),
    items: [{ description: "Juice (2 63.50)", amount: "7.00" }],
  };
  const printed = raw("Juice (2 @3.50) 7.00");
  assert.deepEqual(separateMenuExtensions(drink, printed).items, [
    {
      description: "Juice (2 @3.50)",
      amount: "7.00",
      quantity: 2,
      unitPrice: "3.50",
    },
  ]);
  assert.equal(
    separateMenuExtensions(drink, raw("Juice (2 @4.50) 7.00")),
    drink,
  );
  assert.equal(
    separateMenuExtensions(
      drink,
      raw("Juice (2 @3.50) 7.00\nJuice (2 @3.50) 7.00"),
    ),
    drink,
  );
  const header = raw(
    "Oak Cafe\nOak Cafe - Salem\n5 Main Street\nSalem, OR 97301",
  );
  const branch = pairedShopLines(scan(""), header, header);
  assert.equal(branch.merchantName, "Oak Cafe - Salem");
  assert.equal(
    pairedShopLines(branch, header, header).merchantName,
    branch.merchantName,
  );
  const wrapped = {
    ...scan(""),
    items: [
      { description: "8 Soup or", amount: "6.00" },
      { description: "Salad Lunch Tea", amount: "1.00" },
    ],
  };
  const menu = raw("#8 Soup or $6.00\nSalad Lunch\nTea $1.00");
  assert.deepEqual(
    pairedMenuLayout(wrapped, menu, menu).items.map((i) => i.description),
    ["#8 Soup or Salad Lunch", "Tea"],
  );
  assert.equal(pairedMenuLayout(wrapped, menu, raw("Tea $1.00")), wrapped);
  const choices = {
    ...scan(""),
    items: [{ description: "#A2 Curry", amount: "6.00" }],
  };
  const options = raw("#A2 Curry $6.00\n[Chicken][Small Rice]");
  assert.equal(
    pairedMenuLayout(choices, options, options).items[0].description,
    "#A2 Curry (Chicken Small Rice)",
  );
  assert.equal(
    pairedMenuLayout(
      choices,
      options,
      raw("#A2 Curry $6.00\n[Tofu][Small Rice]"),
    ),
    choices,
  );
  const ticket = (rows: string) => ({
    ...scan(
      "Oak Cafe\n" + rows + "\nSub Total: 12.00\nTax: 1.00\nTotal: 13.00",
    ),
    billDate: day,
    subtotal: "12.00",
    tax: "1.00",
    backupParser: base.backupParser,
  });
  const a = ticket("Toast 1 & 5.00\nFruit 1 @ 4.00\nTea 1 3.00");
  const b = {
    ...ticket("Toast 1 8 5.00\nFruit 1 4.00\nTea 1 $ 3.00"),
    total: "13.00",
    items: [
      { description: "Toast 1 8", amount: "5.00" },
      { description: "Fruit 1", amount: "4.00" },
      { description: "Tea 1 $", amount: "3.00" },
    ],
  };
  const result = reviewedRegisterPreview(a, b);
  assert.deepEqual(
    result?.items.map((i) => i.description),
    ["Toast", "Fruit", "Tea"],
  );
  assert.equal(result?.requiresReview, true);
  assert.equal(reviewedRegisterPreview(a, { ...b, total: "14.00" }), null);
  assert.equal(
    reviewedRegisterPreview(a, { ...b, merchantName: "Other Cafe" }),
    null,
  );
  assert.equal(reviewedRegisterPreview(a, { ...b, billDate: null }), null);
}
{
  const read = (s: string) => scan(s).receiptText;
  const header = (name: string, a: string, b: string) =>
    pairedShopLines({ ...scan(a), merchantName: name }, read(a), read(b))
      .merchantName;
  assert.equal(
    header(
      "Always low prices",
      "MARKET\nAlways low prices",
      "MARKET\nAlways low prices",
    ),
    "MARKET",
  );
  assert.equal(
    header(
      "Always low prices",
      "MARKET\nAlways low prices",
      "PLAZA\nAlways low prices",
    ),
    "Always low prices",
  );
  assert.equal(paymentAsMerchant("Processing fee will be removed"), true);
  assert.equal(paymentAsMerchant("We look forward to seeing you again"), true);
  assert.equal(
    header("Coffee Bar", "Coffee Bar\nwww.birchbar.com", "Birch\nCoffee Bar"),
    "Birch Coffee Bar",
  );
  assert.equal(
    header("Coffee Bar", "Coffee Bar\nwww.otherbar.com", "Birch\nCoffee Bar"),
    "Coffee Bar",
  );
  const a = "BAR CAFFE\nMARINA CLUB\nSAN PONTE S.R.L.\nVIA PONTE\nPARTITA IVA 01234567890";
  assert.equal(
    header("MARINA CLUB", a, a.replace("SAN PONTE", "SAN FONTE")),
    "BAR CAFFE MARINA CLUB SAN PONTE S.R.L.",
  );
  const fee = {
    ...scan(""),
    subtotal: "10.00",
    total: "11.25",
    tax: null,
    items: [{ description: "Lunch", amount: "10.00" }],
  };
  const text =
    "Subtotal 10.00\nSales Tax 1.00\nProcessing Fee 0.25\nTOTAL 11.25";
  const suggestion = recoverPrintedFees(fee, read(text), read("Cafe\n" + text));
  assert.equal(suggestion.tax, "1.00");
  assert.equal(suggestion.items.at(-1)?.amount, "0.25");
  assert.equal(suggestion.requiresReview, true);
  assert.equal(
    recoverPrintedFees(fee, read(text), read(text.replace("0.25", "0.35"))),
    fee,
  );
  const rate =
    "Subtotal 10.00\n1 Service Fee (-10%)\nSales Tax (10%) 1.10\nTotal $12.10\nBill includes a 10% service charge";
  const col =
    "--1.00T\n1 Service Fee (-10%)\n1.10\nSales Tax (10%)\n$12.10\nTotal";
  const check = { ...fee, total: "12.10" };
  assert.equal(
    recoverPrintedFees(check, read(rate), read(col)).items.at(-1)?.amount,
    "1.00",
  );
  assert.equal(
    recoverPrintedFees(
      check,
      read(rate.replace("includes", "excludes")),
      read(col),
    ),
    check,
  );
  const stamp = "June 3, 2024 12:00pm\nTicket: 2406030123";
  assert.equal(pairedTicketDate(stamp, stamp.replace("June", "Ju ne")), day);
  assert.equal(
    pairedTicketDate(stamp, stamp.replace("240603", "240604")),
    null,
  );
  const row = "2 Lunch 5.00 10.00 A";
  assert.equal(
    pairedMenuLayout(fee, read(row), read(row)).items[0].description,
    "2 × Lunch",
  );
  assert.equal(
    pairedMenuLayout(fee, read(row), read("3 Lunch 5.00 10.00 A")),
    fee,
  );
  const codes = "Code Qty Description Price\nA5 2 Lunch 10.00";
  const shifted = "Code Qty Description\n10.00\n2 Lunch 6.00\nA5";
  assert.equal(
    pairedMenuLayout(fee, read(codes), read(shifted)).items[0].quantity,
    2,
  );
  assert.equal(
    pairedMenuLayout(fee, read(codes), read(shifted.replace("A5", "B2"))),
    fee,
  );
}
{
  const stamp = "5/1942020\nGuests 2 11:40 AM";
  assert.equal(
    pairedBrokenDate(stamp, stamp.replace("194", "197").replace("11:", "i1:")),
    "2020-05-19T00:00:00.000Z",
  );
  assert.equal(pairedBrokenDate(stamp, stamp), null);
  assert.equal(
    pairedBrokenDate(stamp, stamp.replace("194", "197") + "\n6/22/2020"),
    null,
  );
  const text =
    "Oak Cafe\nPears 000000001234KF\n0.40 lb @ 1 lb /0.50 0.20 N\nTea 000000008888 F 4.80 N\nDiscount Given 0.50\nSubtotal 4.50\nTotal 4.50\nCash Tend 5.00\nChange Due 0.50\n# Items Sold 2";
  const ticket = (s: string) => ({
    ...scan(s),
    backupParser: base.backupParser,
    billDate: day,
    total: "4.50",
    subtotal: "4.50",
    discount: "0.50",
  });
  const a = ticket(text),
    b = ticket(text.replace("lb @ 1 lb", "1b 1 1b"));
  assert.deepEqual(
    reviewedRegisterPreview(a, b)?.items.map((i) => i.amount),
    ["0.20", "4.80"],
  );
  assert.equal(
    reviewedRegisterPreview(a, ticket(text.replace("0.40", "0.60"))),
    null,
  );
  assert.equal(
    reviewedRegisterPreview(a, ticket(text.replace("Due 0.50", "Due 0.55"))),
    null,
  );
  assert.equal(
    reviewedRegisterPreview(a, ticket(text.replace("1234", "1235"))),
    null,
  );
}
{
  const short =
    "Oak Cafe\nItem Count: 2\n01 1 Sandwich 8.00\nRye\n02 1 Tea 3.00\nCoupon (A) 1.00\nSubtotal 10.00\nService Fee 0.50\nSales Tax 1.00\nBalance Due 11.50";
  const ticket = { ...scan(short), billDate: day, subtotal: "10.00" };
  const other = (s: string) =>
    scan(s.replace("Coupon (A) 1.00", "1.00\nCoupon (A)")).receiptText;
  const parsed = recoverNumberedCoupon(
    ticket,
    ticket.receiptText,
    other(short),
  );
  assert.equal(parsed.total, "11.50");
  assert.equal(parsed.requiresReview, true);
  assert.deepEqual(
    parsed.items.map((i) => i.description),
    ["Sandwich · Rye", "Tea"],
  );
  assert.equal(
    recoverNumberedCoupon(
      ticket,
      ticket.receiptText,
      other(short.replace("11.50", "11.40")),
    ),
    ticket,
  );
  assert.equal(
    recoverNumberedCoupon(
      ticket,
      scan(short.replace("02 1", "03 1")).receiptText,
      other(short),
    ),
    ticket,
  );
}
{
  const item = { description: "#DEAL 8.50 Any 2 Wraps", amount: "8.50" };
  const p = { ...scan(""), items: [item] };
  const read = scan("1 #DEAL $8.50 Any 2 Wraps 8.50").receiptText;
  const other = scan("#DEAL $8.50 Any 2 Wraps 8,50").receiptText;
  assert.equal(
    pairedMenuLayout(p, read, other).items[0].description,
    "#DEAL Any 2 Wraps",
  );
  assert.equal(
    pairedMenuLayout(
      p,
      read,
      scan("#DEAL $8.50 Any 2 Wraps 17.00").receiptText,
    ),
    p,
  );
}
{
  const p = {
    ...scan("Tel 555 123-4567"),
    items: [
      "DATE/TIME: 12/31/2018 6:06:02",
      "Tel",
      "Card Type: VISA Acct",
      "Date Cake",
      "Phone Charger",
    ].map((description) => ({ description, amount: "2.00" })),
  };
  const filtered = excludeReceiptMetadata(p);
  assert.deepEqual(
    filtered.items.map((i) => i.description),
    ["Date Cake", "Phone Charger"],
  );
  assert.equal(filtered.requiresReview, true);
  assert.equal(p.items.length, 5);
}
{
  const a = scan("M00N42\nmoon42.com");
  const b = scan("MOON42");
  assert.equal(
    pairedShopLines(
      { ...a, merchantName: "M00N42" },
      a.receiptText,
      b.receiptText,
    ).merchantName,
    "MOON42",
  );
}
{
  const p = {
    ...scan("Card Entry: SWIPED"),
    items: ["Auth Code", "Check", "AID", "Phone", "Gift Card Holder"].map(
      (description) => ({ description, amount: "3.00" }),
    ),
  };
  assert.deepEqual(
    excludeReceiptMetadata(p).items.map((i) => i.description),
    ["Phone", "Gift Card Holder"],
  );
}
{
  const p = {
    ...scan("Pear Juice 001234567890"),
    items: [{ description: "Pear Juice", amount: "12345678.90" }],
  };
  assert.deepEqual(excludeReceiptMetadata(p).items, []);
  assert.equal(
    excludeReceiptMetadata({
      ...p,
      receiptText: scan("Pear Juice 12345678.90").receiptText,
    }).items.length,
    1,
  );
}

{
  const merchantName = "River Cafe PortIand, OR";
  const source = encodeLocalReceiptOcr({
    engine: "ppocr-v5-local",
    text: merchantName,
    headingWitnesses: [
      {
        original: merchantName,
        text: "River Cafe Port1and,OR",
        confidence: 0.96,
      },
    ],
    itemWordCorrections: [{ original: "Uerdure", corrected: "Verdure" }],
  });
  const original = {
    ...scan(""),
    merchantName,
    items: [{ description: "Uerdure", amount: "4.00", quantity: 1 }],
  };
  const phone = (text: string) => encodeLocalReceiptOcr({ text });
  const fixed = pairedShopLines(
    original,
    source,
    phone("River Cafe Port land. OH"),
  );
  assert.equal(fixed.merchantName, "River Cafe Portland, OR");
  assert.equal(fixed.items[0].description, "Verdure");
  assert.equal(fixed.items[0].amount, "4.00");
  assert.equal(fixed.requiresReview, true);
  assert.equal(original.items[0].description, "Uerdure");
  assert.equal(
    pairedShopLines(original, source, phone("River Cafe Port sand. OH"))
      .merchantName,
    merchantName,
  );
  assert.equal(
    pairedShopLines(
      original,
      source.replace("Port1and", "Portsand"),
      phone("River Cafe Portland, OR"),
    ).merchantName,
    merchantName,
  );
}
{
  const wrap = (text: string) => encodeLocalReceiptOcr({ text });
  const page =
    "Oak Cafe\nTable: 1 Guests: 2\n1 (S)Soup 4.00\n1 Rice 6.00\nSubtotal: 10.00\nTax: 1.00\nTotal: $11.00";
  const a = {
    ...scan(""),
    receiptText: wrap(page),
    billDate: day,
    subtotal: "10.00",
    tax: "1.00",
    total: "11.00",
    items: [
      { description: "Table: 1 Guests: 2 1 (S)Soup", amount: "4.00" },
      { description: "Rice", amount: "6.00" },
    ],
  };
  const b = { ...a, receiptText: wrap(page.replace("(S)Soup", "(S) Soup")) };
  const paired = pairedGuestTable(a, b);
  assert.deepEqual(
    paired?.items.map((i) => i.description),
    ["(S) Soup", "Rice"],
  );
  assert.equal(paired?.requiresReview, true);
  assert.equal(pairedGuestTable(a, a), null);
  for (const text of [
    page.replace("6.00", "8.00"),
    page.replace("Rice", "Cake"),
    page + "\nTotal: 12.00",
    page + "\nRefund",
    page.replace("1 Rice", "2 Rice"),
  ]) {
    assert.equal(pairedGuestTable(a, { ...b, receiptText: wrap(text) }), null);
  }
  const drink = {
    ...a,
    items: [{ description: "Tea pot w/", amount: "4.00" }],
  };
  const first = wrap("1 Tea pot w/ 4.00\n2 Cups\nTax");
  const second = wrap("Tea pot w/ 4.00\n2 Cups");
  assert.equal(
    pairedMenuQualifiers(drink, first, second).items[0].description,
    "Tea pot w/ 2 Cups",
  );
  assert.equal(
    pairedMenuQualifiers(drink, first, second.replace("2 Cups", "3 Cups")),
    drink,
  );
}

{
  const text =
    "Oak Cafe\n125 River St\nAlbany, NY 12207\nDate: 05/04/22 Time: 09:18";
  const source = encodeLocalReceiptOcr({
    text,
    opticalLines: [
      {
        text: "Date:05/04/22",
        box: [0, 0, 0.5, 0.1],
        confidence: 0.999,
        minimumCharacterConfidence: 0.995,
        dateDigitsClear: true,
      },
    ],
  });
  const phone = encodeLocalReceiptOcr({ text: text.replace("05/04", "05/01") });
  const visual = {
    total: 12,
    transaction_date: "2022-05-04",
    parser_evidence: { source_text: text },
  };
  const bill = { ...scan(""), total: "12.00" };
  const reviewed = reviewFinalRead(bill, source, phone, visual);
  assert.equal(reviewed.billDate, "2022-05-04T00:00:00.000Z");
  assert.equal(reviewed.requiresReview, true);
  assert.equal(reviewed.deviceItemEvidence, phone);
  assert.equal(
    reviewFinalRead({ ...bill, billDate: day }, source, phone, visual).billDate,
    day,
  );
  assert.equal(
    reviewFinalRead(bill, source.replace("0.995", "0.85"), phone, visual)
      .billDate,
    null,
  );
  assert.equal(
    reviewFinalRead(bill, source, phone, {
      ...visual,
      transaction_date: "2022-05-01",
    }).billDate,
    null,
  );
  assert.equal(
    reviewFinalRead(bill, source, phone.replace("09:18", "10:11"), visual)
      .billDate,
    null,
  );
}

{
  const source = encodeLocalReceiptOcr({ text: "1 Cheesecake 5.00\n1 Coffee 5.00" });
  const phone = source.replace("Cheesecake", "Cheesec ake");
  const bill = { ...scan(""), total: "10.00", items: [
    { description: "Cheesec ake", amount: "5.00" },
    { description: "Coffee", amount: "5.00" },
  ] };
  const visual = { total: 10, line_items: [{
    quantity: 1, description: "Cheesecake", amount: 5,
    parser_evidence: { source_text: "1 Cheesecake 5.00" },
  }] };
  assert.equal(reviewFinalRead(bill, source, phone, visual).items[0].description, "Cheesecake");
  assert.equal(reviewFinalRead(bill, source, phone.replace("5.00", "6.00"), visual).items[0].description, "Cheesec ake");
}

{
  const text = "Oak Cafe\n2 Green Tea 6.00\n1 Soup 4.00\nSubtotal 10.00\nTax 1.00\nTotal Due 11.00";
  const source = encodeLocalReceiptOcr({ text });
  const phone = encodeLocalReceiptOcr({ text: text.replace("Soup 4", "Soup\n4") });
  const bill = { ...scan(""), subtotal: "10.00", tax: "1.00", total: "11.00", items: [] };
  const visual = { total: 11, line_items: [
    { description: "Green Tea", quantity: 2, unit_price: 6, amount: 12, parser_evidence: { source_text: "2 Green Tea 6.00" } },
    { description: "Soup", quantity: 1, amount: 4, parser_evidence: { source_text: "1 Soup 4.00" } },
  ] };
  const recovered = reviewFinalRead(bill, source, phone, visual);
  assert.deepEqual(recovered.items, [
    { description: "2 × Green Tea", amount: "6.00" },
    { description: "Soup", amount: "4.00" },
  ]);
  assert.equal(recovered.requiresReview, true);
  assert.deepEqual(reviewFinalRead(bill, source, phone.replace("6.00", "8.00"), visual).items, []);
  assert.deepEqual(reviewFinalRead(bill, source, phone.replace("Subtotal", "Refund"), visual).items, []);
}

{
  const text =
    "Oak Cafe #123\nServer: Jill\n1 Bowl 5.00\nRice\nRice\n1 Bowl 5.00\nBeans\nCorn\nSubtotal 10.00\nTax 1.00\nTotal 11.00\nVisa 11.00";
  const wrap = (text: string) => encodeLocalReceiptOcr({ text });
  const a = {
    ...scan(""),
    receiptText: wrap(text),
    billDate: day,
    subtotal: "10.00",
    tax: "1.00",
    total: "11.00",
    items: [
      { description: "Rice", amount: "5.00" },
      { description: "Bowl", amount: "5.00" },
    ],
  };
  const b = {
    ...a,
    receiptText: wrap(text.replace("Bowl 5.00\nRice", "Bowl\nRice 5.00")),
  };
  const match = pairedMealBundles(a, b);
  assert.deepEqual(
    match?.items.map((i) => i.description),
    ["Bowl (Rice, Rice)", "Bowl (Beans, Corn)"],
  );
  assert.equal(match?.merchantName, "Oak Cafe #123");
  assert.equal(match?.requiresReview, true);
  assert.equal(receiptChainName("Panda Express #123"), "Panda Express");
  assert.equal(receiptChainName("Oak Cafe #123"), "Oak Cafe #123");
  for (const bad of [
    text.replace("Tax 1.00", "Tax 2.00"),
    text.replace("Corn", "Lime"),
    text.replace("5.00", "6.00"),
    text + "\nRefund",
    text + "\nTotal 9.00",
    text.replace("Visa 11", "Visa 19"),
  ]) {
    assert.equal(pairedMealBundles(a, { ...b, receiptText: wrap(bad) }), null);
  }
}
{
  const box = (text: string, box: number[]) => ({
    text,
    box,
    confidence: 0.98,
  });
  const raw = encodeLocalReceiptOcr({
    text: "Burger 9.00\nNo onion X\nNo bun\nTea 2.00",
    opticalLines: [
      box("9.00", [0.6, 0.1, 0.75, 0.13]),
      box("2.00", [0.6, 0.4, 0.75, 0.43]),
      box("No onion", [0.1, 0.2, 0.35, 0.24]),
      box("X", [0.98, 0.22, 0.99, 0.23]),
    ],
  });
  const phone = encodeLocalReceiptOcr({
    text: "Burger 9.00\n-No onion\n-No bun\nTea 2.00",
  });
  const p = {
    ...scan(""),
    items: [{ description: "Burger No onion X No bun", amount: "9.00" }],
  };
  assert.equal(
    excludeMarginFragments(p, raw, phone).items[0].description,
    "Burger No onion No bun",
  );
  assert.equal(
    excludeMarginFragments(p, raw.replace("[0.98,", "[0.48,"), phone),
    p,
  );
  assert.equal(
    excludeMarginFragments(p, raw, phone.replace("No bun", "No sauce")),
    p,
  );
}
{
  const wrap = (text: string) => encodeLocalReceiptOcr({ text });
  const drink = { description: "Silver Rum", amount: "7.00" };
  const p = { ...scan(""), items: [drink, drink] };
  const a = wrap("1 Silver Rum 7.00\nmojito\n1 Silver Rum 7.00\nmojito");
  const b = wrap("1 Silver Rum 7.00\nmojlto\n1 Silver Rum 7.00\nmojito");
  assert.deepEqual(
    pairedMenuQualifiers(p, a, b).items.map((i) => i.description),
    ["Silver Rum · mojito", "Silver Rum · mojito"],
  );
  assert.equal(pairedMenuQualifiers(p, a, b.replace("mojlto", "lemonade")), p);
  const dish = {
    ...scan(""),
    receiptText: wrap("1 Steamad Rice 4.00"),
    items: [{ description: "Steamad Rice", amount: "4.00" }],
  };
  assert.equal(
    pairedMenuSpelling(dish, { ...p, receiptText: wrap("Steamad Rice 4.00") })
      .items[0].description,
    "Steamed Rice",
  );
  assert.equal(
    pairedMenuSpelling(dish, { ...p, receiptText: wrap("Steamad Rice 5.00") }),
    dish,
  );
}
{
  const wrap = (weak: number) =>
    encodeLocalReceiptOcr({
      text: "1 € 13.00\nTotal 13.00",
      opticalLines: [
        {
          text: "1 €",
          box: [0.1, 0.2, 0.2, 0.3],
          confidence: weak,
          alternatives: [{ text: "1", confidence: 0.75 }],
        },
      ],
    });
  const phone = encodeLocalReceiptOcr({ text: "1 Soup 13.00\nTotal 13.00" });
  const p = { ...scan(""), currency: "EUR", total: "13.00" };
  const visual = { currency: "USD", total: 13 };
  const suggested = reviewFinalRead(p, wrap(0.75), phone, visual, "USD");
  assert.equal(suggested.currency, "USD");
  assert.ok(suggested.currencyWarning && suggested.requiresReview);
  assert.equal(
    reviewFinalRead(p, wrap(0.98), phone, visual, "USD").currency,
    "EUR",
  );
  assert.equal(
    reviewFinalRead(p, wrap(0.75), phone, visual, "CAD").currency,
    "EUR",
  );
}
{
  const rows = [
    ["12345 Rice", "20.00 E"],
    ["12346 Milk", "30.00 E"],
    ["12347 Apples", "35.00 E"],
    ["12348 Bread", "20.00 A"],
    ["00002333 / 12348", "5.00-A"],
    ["SUBTOTAL", "100.00"],
    ["TAX", "5.00"],
    ["TOTAL", "05.00"],
  ];
  const page = (phone: boolean, clipped = false) =>
    encodeLocalReceiptOcr({
      text: clipped ? "TAX 5.00" : phone ? "Phone TOTAL 10500" : "TOTAL 05.00",
      opticalLines: rows
        .slice(0, clipped ? -1 : undefined)
        .flatMap(([label, price], j) => [
          { text: label, box: [0.1, j / 10, 0.5, j / 10 + 0.04] },
          {
            text: phone && j === 7 ? "10500" : price,
            box: [0.7, j / 10, 0.9, j / 10 + 0.04],
            alternatives:
              j === 7 && !phone ? [{ text: "105.00", confidence: 0.96 }] : [],
          },
        ]),
    });
  const p = scan(""),
    a = page(false),
    b = page(true);
  assert.equal(recoverClippedRegister(p, a, page(true, true)).total, "105.00");
  assert.equal(recoverClippedRegister(p, a, b.replaceAll("10500", "20500")), p);
  const result = recoverClippedRegister(p, a, b);
  assert.equal(result.total, "105.00");
  assert.equal(result.discount, "5.00");
  assert.equal(result.items.length, 4);
  assert.ok(result.requiresReview);
  assert.equal(
    recoverClippedRegister(p, a, b.replace("30.00 E", "32.00 E")),
    p,
  );
  assert.equal(recoverClippedRegister(p, a.replace("105.00", "205.00"), b), p);
  assert.equal(
    recoverClippedRegister(p, a, b.replace("12346 Milk", "12346 Chocolate")),
    p,
  );
}
{
  const raw = (name: string, domain: string) =>
    encodeLocalReceiptOcr({
      text:
        name.toUpperCase() +
        "\n" +
        name +
        "\nRestaurant\nReservations@" +
        domain +
        ".com",
    });
  const a = raw("Olive Garden", "olivegardenwest");
  const p = { ...scan(""), merchantName: "Restaurant" };
  assert.equal(pairedShopLines(p, a, a).merchantName, "Olive Garden");
  assert.equal(
    pairedShopLines(p, a, raw("Other Cafe", "other")).merchantName,
    "Restaurant",
  );
  assert.equal(
    pairedShopLines(p, raw("Guest Check", "other"), raw("Guest Check", "other"))
      .merchantName,
    "Restaurant",
  );
}
{
  const source = (city: string) =>
    encodeLocalReceiptOcr({
      text:
        "Willow Grill Salem\n" +
        city +
        ", OR 97301\nwww.willowgrill.com\nWillow - Salem",
    });
  const p = { ...scan(""), merchantName: null };
  assert.equal(
    pairedShopLines(p, source("Salem")).merchantName,
    "Willow Grill Salem",
  );
  assert.equal(pairedShopLines(p, source("Portland")).merchantName, null);
}
{
  const read = (text: string) => encodeLocalReceiptOcr({ text });
  const name = (merchantName: string, a: string, b: string) =>
    pairedShopLines({ ...scan(""), merchantName }, read(a), read(b))
      .merchantName;
  const a = "Willow\nItalian Food\n123 River Rd.";
  assert.equal(name("Italian Food", a, a), "Willow Italian Food");
  assert.equal(
    name("Italian Food", a, a.replace("123", "234")),
    "Italian Food",
  );
  const b = "COSTGO\nWHCLESALE\nMember";
  assert.equal(name("WHOLESALE", "WHOLESALE\nAddress", b), "Costco Wholesale");
  assert.equal(
    name("WHOLESALE", "WHOLESALE\nAddress", b.replace("Member", "")),
    "WHOLESALE",
  );
  assert.equal(name("Other Store", "WHOLESALE", b), "Other Store");
}
{
  const header = (text: string, full: boolean, bottom = 0.15) =>
    encodeLocalReceiptOcr({
      text: text + "\nFamily Diner",
      opticalLines: [
        {
          text,
          confidence: full ? 0.85 : 0.6,
          box: full ? [0.1, 0, 0.8, bottom] : [0.25, 0.02, 0.6, 0.15],
        },
      ],
    });
  const p = { ...scan(""), merchantName: "Family Diner" };
  assert.equal(
    pairedShopLines(p, header("llow", false), header("Willow", true))
      .merchantName,
    "Family Diner",
  );
  assert.equal(
    pairedShopLines(p, header("illo", false), header("Willow", true))
      .merchantName,
    "Willow Family Diner",
  );
  assert.equal(
    pairedShopLines(p, header("illo", false), header("Willow", true, 0.3))
      .merchantName,
    "Family Diner",
  );
}
{
  const text =
    "Market\nBread 4.00 B\n*VC $1 off Bread 1.00-\n1.25 lb @ 2.00 /lb TARE = .01\nWT Apples 2.50 B\nITEM = 12345\n**** TAX .25 BAL 5.75";
  const read = (text: string) => encodeLocalReceiptOcr({ text });
  const p = scan(""),
    a = read(text),
    b = read(text.replace(".25 BAL", "25 BAL"));
  const result = recoverWeightedBalance(p, a, b);
  assert.equal(result.total, "5.75");
  assert.equal(result.discount, "1.00");
  assert.deepEqual(
    result.items.map((x) => x.description),
    ["Bread", "WT Apples"],
  );
  assert.ok(result.requiresReview);
  for (const bad of [
    b.replace("1.25 lb", "1.35 lb"),
    b.replace("Apples", "Oranges"),
    b.replace("5.75", "5.76"),
    b.replace("Bread", "Refund"),
  ])
    assert.equal(recoverWeightedBalance(p, a, bad), p);
}
{
  const text =
    "Oak Market\n101 Main St\nPortland OR 97301\nGIFT CARD 123456 25.00 0\nSUBTOTAL 25.00\nTOTAL 25.00\nCASH TEND 30.00\nCHANGE DUE 5.00\nSHOP.CARD ACTIVATION 25.00\n06/15/23 11:11:00\n06/15/23 11:12:00";
  const a = { ...scan(text), merchantName: "Oak Market" },
    b = {
      ...scan(text.replace("Oak Market", "Oak Market >*")),
      merchantName: "Oak Market",
    };
  const result = pairedGiftActivation(a, b);
  assert.equal(result?.merchantName, "Oak Market");
  assert.equal(result?.billDate, "2023-06-15T00:00:00.000Z");
  assert.deepEqual(result?.items, [
    { description: "Gift Card", amount: "25.00" },
  ]);
  assert.ok(result?.requiresReview);
  for (const bad of [
    text.replace("5.00\nSHOP", "4.00\nSHOP"),
    text.replace("ACTIVATION 25", "ACTIVATION 15"),
    text.replace("06/15", "06/16"),
    text + "\nVOID",
    text.replace("GIFT", "Milk 2.00\nGIFT"),
  ])
    assert.equal(
      pairedGiftActivation(a, { ...scan(bad), merchantName: "Oak Market" }),
      null,
    );
}
{
  const text = "Soup × 2 $12.00\n($6.00 each)\nTea × $9.00\n3\n($3.00 each)";
  const p = {
    ...scan(text),
    items: [
      { description: "Soup", quantity: 2, unitPrice: "6.00", amount: "12.00" },
      { description: "Tea", quantity: 3, unitPrice: "3.00", amount: "9.00" },
    ],
  };
  const result = separateMenuExtensions(p, p.receiptText);
  assert.deepEqual(
    result.items.map((i) => i.description),
    ["Soup × 2", "Tea × 3"],
  );
  assert.deepEqual(
    separateMenuExtensions(result, p.receiptText).items,
    result.items,
  );
  assert.equal(
    separateMenuExtensions(p, scan(text.replace("6.00", "5.00")).receiptText)
      .items[0].description,
    "Soup",
  );
}
{
  const text =
    "Market\n12345 Oranges 7.00 A\n999999 /12345 1.00-A\nSUBTOTAL\nTAX 6.00\n**** TOTAL 0.50\n6.50";
  const a = scan(text),
    b = scan(text.replace("6.50", "650"));
  const result = recoverShiftedRegister(a, a.receiptText, b.receiptText);
  assert.equal(result.total, "6.50");
  assert.equal(result.tax, "0.50");
  assert.equal(result.discount, "1.00");
  assert.equal(result.items.length, 1);
  for (const bad of [
    text.replace("6.50", "7.50"),
    text.replace("Oranges", "Waffles"),
    text.replace("/12345", "/12346"),
    text.replace("7.00", "5.00"),
  ])
    assert.equal(
      recoverShiftedRegister(a, a.receiptText, scan(bad).receiptText),
      a,
    );
}
{
  const text =
    "Grill\n1 #2 Lunch 5.00\nICED TEA\n1 #2 Lunch 5.00\nRICE\nTXTL 1.00\nTOTL 11.00\nCASH 15.00\nCHNG";
  const a = scan(text),
    b = scan(text.replace("Lunch 5", "Lunch\n5"));
  const result = recoverCounterChoices(a, a.receiptText, b.receiptText);
  assert.equal(result.total, "11.00");
  assert.deepEqual(
    result.items.map((i) => i.description),
    ["#2 Lunch · ICED TEA", "#2 Lunch · RICE"],
  );
  for (const bad of [
    text.replace("RICE", "SOUP"),
    text.replace("11.00", "12.00"),
    text.replace("1.00", "2.00"),
  ])
    assert.equal(
      recoverCounterChoices(a, a.receiptText, scan(bad).receiptText),
      a,
    );
}
{
  const name = "IN-N-OUT BURGER SAN DIEGO";
  const a = scan(name + "\nGuest 1"),
    b = scan(name + "\nGuest #1");
  const p = { ...a, merchantName: name };
  const result = pairedShopLines(p, a.receiptText, b.receiptText);
  assert.equal(result.merchantName, "In-N-Out Burger");
  assert.equal(result.receiptText, a.receiptText);
  assert.equal(
    pairedShopLines(p, a.receiptText, scan("Other Shop").receiptText)
      .merchantName,
    name,
  );
}
{
  const text =
    "Oak Market VIC 3000\nABN No: 11 222 333 444\nTOTAL (INCL GST) 18.00\nShop Card 10.00";
  const box = (text: string, x: number, y: number) => ({
    text,
    box: [x, y, x + 0.1, y + 0.01],
  });
  const opticalLines = [
    ...["Bread", "Fruit", "Coupon"].flatMap((name, j) => {
      const y = 0.1 + j * 0.12,
        price = ["8.00", "12.00", "2.00"][j];
      return [
        box(name.toUpperCase(), 0.1, y),
        box(price + (j === 2 ? "-A" : " A"), 0.7, y + 0.01),
        box(price, 0.4, y + 0.03),
      ];
    }),
    box("TOTAL (INCL GST)", 0.2, 0.7),
  ];
  const read = (text: string) => encodeLocalReceiptOcr({ text, opticalLines });
  const a = read(text),
    b = read(text.replace("18.00", "1800"));
  const p = {
    ...scan(""),
    currencySource: "user_default" as const,
    currencyMentions: [],
  };
  const result = recoverInclusiveRegister(p, a, b);
  assert.equal(result.total, "18.00");
  assert.equal(result.currency, "AUD");
  assert.equal(result.discount, "2.00");
  assert.equal(result.items.length, 2);
  assert.equal(recoverInclusiveRegister(p, a, b.replace("1800", "1900")), p);
  assert.equal(
    recoverInclusiveRegister(p, a, b.replace("2.00-A", "2.00 A")),
    p,
  );
  assert.equal(recoverInclusiveRegister(p, a, b + " USD"), p);
}
{
  const text =
    "ITEM DESCRIPTION QTY PRICE\n1 Apple 2pcs $5.00\nSUB TOTAL $5.00\nCard no: 1234 ****\nCity Bank TOTAL $5.00";
  const p = {
    ...scan(text),
    subtotal: null,
    tax: null,
    discount: null,
    tip: null,
    serviceCharge: null,
    rounding: null,
    items: ["Card no: 1234", "City Bank TOTAL", "Bank Cake"].map(
      (description) => ({ description, amount: "5.00" }),
    ),
  };
  const other = scan(text.replace("Apple", "APPLE")).receiptText;
  const result = pairedInvoiceTable(p, p.receiptText, other);
  assert.equal(result.total, "5.00");
  assert.equal(result.requiresReview, true);
  assert.deepEqual(result.items, [
    { description: "1 Apple 2pcs", amount: "5.00" },
  ]);
  assert.equal(
    pairedInvoiceTable(
      p,
      p.receiptText,
      scan(text.replace("2pcs", "3pcs")).receiptText,
    ),
    p,
  );
  assert.deepEqual(excludeReceiptMetadata(p).items, [p.items[2]]);
}


import {
  pairedCanadianSale,
  suggestContactDatedSale,
  rejectDisputedSaleYear,
} from "../lib/receipt-contact-date";
import { pairedMenuTerms } from "../lib/receipt-menu-check";
import { pairedOpenFood, pairedSaleDetails } from "../lib/receipt-cross-read";
{
  const raw = (s: string) => scan(s).receiptText;
  const us = "Oak Cafe\n212-555-0123\nOrder 12\n04/05/2020 15:22";
  const p = { ...scan(us), total: "5.00" };
  const v = { currency: "USD", total: 5, transaction_date: "2020-04-05" };
  const read = (t: string) => suggestContactDatedSale(p, raw(us), raw(t), v);
  const d = read(us + "\nTea");
  assert.equal(d.billDate, "2020-04-05T00:00:00.000Z");
  assert.equal(d.requiresReview, true);
  for (const t of [
    us,
    us + "\nCanada",
    us + "\n04/06/2020",
    us.replace("212", "000"),
    us.replace("04/05", "05/04"),
  ])
    assert.equal(read(t), p);
  assert.equal(
    suggestContactDatedSale(p, raw(us), raw(us + "\nTea"), { ...v, total: 50 }),
    p,
  );
  const stampRead = (stamp: string) => raw("Items sold = 3\n" + stamp + " 14:32");
  const noisy = stampRead("O4/0520l8");
  for (const stamp of ["044/05/2020","4/05/20"])
    assert.equal(rejectDisputedSaleYear(d,stampRead(stamp),noisy).billDate,null);
  assert.equal(rejectDisputedSaleYear(d,stampRead("04/05/2020"),noisy),d);
  assert.equal(rejectDisputedSaleYear(d,stampRead("05/21/18"),stampRead("05/21/18")),d);
  const older = raw("Order 1 J2!7/2017 03:08 PM");
  assert.equal(
    rejectDisputedSaleYear(d, older, raw("Order 1 32/7/2019 03:08 PM"))
      .billDate,
    null,
  );
  assert.equal(
    rejectDisputedSaleYear(d, older, raw("Order 1 32/7/2019 04:08 PM")),
    d,
  );
  const ca =
    "Oak Cafe\nRichmond, BC\nPhone (604)555-0123\nDate: Mar 05, 2017 Time: 08:40PM\nBill: 12 Table: 7\n1 Tea 3.00\n1 Toast 2.00\nSubtotal 5.00\nGST 0.25\nTotal 5.25";
  const sale = (s: string) => ({
    ...scan(s),
    currencySource: "user_default" as const,
    billDate: "2017-03-05T00:00:00.000Z",
    total: "5.25",
    subtotal: "5.00",
  });
  const pair = (s: string) => pairedCanadianSale(sale(ca), sale(s));
  const other = ca.replace("Bill", "Bil1");
  assert.equal(pair(other)?.currency, "CAD");
  assert.equal(pair(other)?.items.length, 3);
  for (const t of [
    ca,
    other.replace("2017", "2018"),
    other.replace("Toast", "Juice"),
    other.replace("3.00", "4.00"),
    "USD\n" + other,
  ])
    assert.equal(pair(t), null);
  const meal = {
    ...p,
    items: [{ description: "Pren Glass", amount: "5.00", quantity: 1 }],
  };
  const menu = (t: string) =>
    pairedMenuTerms(meal, raw("Pren Glass 5.00"), raw(t));
  assert.equal(menu("Prem Glass 5.00").items[0].description, "Prem Glass");
  for (const t of [
    "Prem Beer 5.00",
    "Prem Glass 6.00",
    "Prem Glass 5.00\nOther 5.00",
  ])
    assert.equal(menu(t), meal);
  const register = { ...p, merchantName: "123 BAR Z" };
  const station = "123 BAR Z\nChk 23\nTea\n123 Check Closed";
  assert.equal(
    pairedShopLines(register, raw(station), raw(station + "\nEnd"))
      .merchantName,
    null,
  );
  assert.equal(
    pairedShopLines(register, raw("123 BAR Z"), raw("Oak Cafe")).merchantName,
    register.merchantName,
  );
  const slogan = { ...p, merchantName: "House Pancake" };
  const tail = 'Tea\nOrder\n1\n2\n3\nThank you for tasting\nour "House Pancake';
  assert.equal(
    pairedShopLines(slogan, raw(tail), raw("Cafe")).merchantName,
    null,
  );
  assert.equal(
    pairedShopLines(slogan, raw("House Pancake\n" + tail), raw("Cafe"))
      .merchantName,
    slogan.merchantName,
  );
  const seat = { ...meal, subtotal: "5.00" };
  assert.equal(
    pairedSaleDetails(
      seat,
      raw("Seat 1\n1 Pren Glass 5.00\nSubtotal 5.00"),
      raw("Seat 1\n2 Pren Glass 5.00\nSubtotal 5.00"),
    ),
    seat,
  );
}
{
  const till =
    "GARDEN CAFE\nMumbai 400001\nTEL 022 12345678\nDATE AND TIME\n15/03/2019 12:40\nQty Menu Item Amount\n2 TEA 40.00\n1 OPEN FOOD 60.00\n1.00 TOAST 60.00\n1 RICE 100.00\nTotal 200.00\nSERVICE TAX @ 5.00% 10.00\nGrand Total 210.00\nVAT NO : 27123456789V";
  const sale = (s: string) => ({
    ...scan(s),
    currencySource: "user_default" as const,
    merchantName: "GARDEN CAFE",
  });
  const other = till.replace("TEL ", "TEL : ");
  const pair = (s: string) => pairedOpenFood(sale(till), sale(s));
  const p = pair(other);
  assert.equal(p?.currency, "INR");
  assert.equal(p?.total, "210.00");
  assert.equal(p?.items.length, 3);
  assert.equal(p?.items[0].amount, "40.00");
  assert.equal(p?.billDate?.slice(0, 10), "2019-03-15");
  assert.equal(p?.requiresReview, true);
  for (const t of [
    till,
    other.replace("210.00", "212.00"),
    other.replace("TOAST 60", "TOAST 61"),
    other.replace("022", "033"),
    other.replace("OPEN FOOD", "SOUP"),
  ])
    assert.equal(pair(t), null);
}

import { partialRegisterItems } from "../lib/receipt-cross-read";
{
  const rows = Array.from(
    { length: 12 },
    (_, i) =>
      "Food " + i + " " + String(100000000000 + i) + (i < 7 ? " F 1.00 A" : ""),
  );
  const text = [
    "VOIDED ENTRY",
    "Unclear",
    ...rows,
    "SUBTOTAL 12.00",
    "TAX 1 5.000 % 0.60",
    "TOTAL 12.60",
    "ITEMS SOLD 12",
  ].join("\n");
  const raw = scan(text).receiptText;
  const p = {
    ...scan(text),
    backupParser: undefined,
    total: "12.60",
    items: [],
  };
  const partial = partialRegisterItems(p, raw);
  assert.equal(partial.items.length, 7);
  assert.equal(partial.requiresReview, true);
  assert.equal(partial.total, "12.60");
  assert.equal(
    partialRegisterItems(p, scan(text.replace("12.00", "13.00")).receiptText),
    p,
  );
  assert.equal(
    partialRegisterItems(p, scan(text.replace("0.60", "0.70")).receiptText).tax,
    null,
  );
  const extra = { ...p, items: [{ description: "Milk", amount: "2.00" }] };
  assert.equal(partialRegisterItems(extra, raw), extra);
}
{
  const text = [
    "Orchard Foods", "Date: 23-05-2024", "QTY ITEM PRICE TOTAL", "(RM) (RM)",
    "2x Pears 3.00 5.50", "green", "(Disc: 0.50)", "1x Bread 2.00 2.00",
    "Discount 0.50", "Total Amount 7.50", "Tendered 7.50",
  ].join("\n");
  const read = (t: string) => ({
    ...scan(t), merchantName: "Orchard Foods", currency: "MYR",
    billDate: "2024-05-23T00:00:00.000Z", total: "7.50",
    items: [{description:"Pears green",amount:"5.50"}, {description:"Bread",amount:"2.00"}],
  });
  const a = {...read(text), merchantName:"Receipt No 123"};
  const detached = text.replace("2x Pears","Pears").replace("\ngreen","\n2x\ngreen");
  const b = read(detached);
  const p = pairedDiscountTable(a,b);
  assert.equal(p?.merchantName,"Orchard Foods");
  assert.equal(p?.requiresReview,true);
  assert.equal(p?.items[0].quantity,2);
  assert.equal(p?.itemAmountsNeedReview,false);
  assert.equal(p?.items[0].amount,"5.50");
  assert.equal(p?.items[0].unitPrice,null);
  assert.equal(p?.discount,null);
  assert.equal(pairedNetPrices(p!,a.receiptText,b.receiptText),null);
  for (const [from,to] of [["Orchard Foods","Another Shop"],["Tendered 7.50","Tendered 8.50"],
    ["green","black"],["2x","3x"],["Discount 0.50","Discount 0.05"],["23-05","05-03"],
    ["(RM) (RM)","(USD) (USD)"],["Pears","Void Pears"]]) {
    assert.equal(pairedDiscountTable(a,read(detached.replace(from,to))),null,from);
  }
  assert.equal(pairedDiscountTable(b,read(detached+"\n")),null);
  assert.equal(pairedDiscountTable({...a,merchantName:"Another Shop"},b),null);
}
{
  const block = (text:string,x:number,y:number) => ({
    text, box:[x,y,x+.16,y+.03] as [number,number,number,number],confidence:.95,
  });
  const opticalLines = [
    block("GREEN TEA",.1,.2),block("BLACK TEA",.1,.25),
    block("000000000001",.4,.22),block("000000000002",.4,.27),
    block("2.00 N",.7,.24),block("3.00 N",.7,.29),
  ];
  const raw = encodeLocalReceiptOcr({text:"Shop\n# ITEMS SOLD 2",opticalLines});
  const phone = encodeLocalReceiptOcr({text:"Shop 1\n# ITEMS SOLD 2",opticalLines});
  const bill = {...scan("Shop"),total:"5.00",subtotal:"5.00",
    items:[{description:"GREN TEA",amount:"2.00"},{description:"BLACK TEA",amount:"3.00"}]};
  const fixed = restoreRegisterSpelling(bill,raw,phone);
  assert.equal(fixed.items[0].description,"GREEN TEA");
  assert.equal(fixed.items[0].amount,"2.00");
  assert.equal(fixed.requiresReview,true);
  assert.equal(restoreRegisterSpelling(bill,raw,phone.replace("GREEN","GRAN")),bill);
  assert.equal(restoreRegisterSpelling(bill,raw.replace("2.00 N","3.00 N"),phone),bill);
  assert.equal(restoreRegisterSpelling(bill,raw,phone.replace("SOLD 2","SOLD 3")),bill);
}
{
  const p = {...scan("Cafe"),items:[{description:"Tea",amount:"4.00"}]};
  const tier = (phone:string) => pairedMenuQualifiers(p,
    scan("Tea $4.00\nRegular Price").receiptText,scan(phone).receiptText).items[0].description;
  assert.equal(tier("$4.00\nTea\nRegular Price"),"Tea Regular Price");
  assert.equal(tier("$5.00\nTea\nRegular Price"),"Tea");
  assert.equal(tier("$4.00\nTea\nCombo"),"Tea");
  assert.equal(tier("$4.00\nTea\nRegular Price\nTea $4.00\nRegular Price"),"Tea");
}
{
  const a = "Oak Cafe\nOakland, CA 94601 Jun 03, 2024\nPICKUP\nTea $3.00\nRegular Price\nRoll × 2 $4.00\n($2.00 each)\nSubtotal $7.00\nSales Tax $0.70\nTotal $7.70\nCash $10.00\nChange $2.30";
  const b = a.replace("Tea $3.00","$3.00\nTea").replace("×","x");
  const row = (t:string)=>({...scan(t),billDate:day,total:"7.70"});
  const result = pairedPickupTable(row(a),row(b));
  assert.deepEqual(result?.items.map(i=>[i.description,i.amount,i.quantity]),
    [["Tea Regular Price","3.00",1],["Roll × 2","4.00",2]]);
  assert.equal(result?.requiresReview,true);
  for(const [old,value] of [["2.30","2.20"],["2.00 each","1.90 each"],["Roll","Meal"],
    ["Regular Price","Combo"],["Jun 03","Jun 04"],["Tea","Tip"],["Subtotal","Refund\nSubtotal"]]){
    assert.equal(pairedPickupTable(row(a),row(b.replace(old,value))),null,old);
  }
}
{
  const a = "CAISSE 4 05-06-2021\n1 EVLAN 5.50\nH.T TVA 10% 5.00\nDONT TVA 10% 0.50\nTOTAL TTC 10% 5.50";
  const b = a.replace("05-06","5-06").replace("EVLAN 5.50","EVIAN");
  const p = {...scan(a),currency:"EUR",total:"5.50",items:[{description:"EVLAN",amount:"5.50"}]};
  const apply = (t:string)=>recoverFrenchRegister(p,p.receiptText,scan(t).receiptText);
  assert.equal(apply(b).billDate,"2021-06-05T00:00:00.000Z");
  assert.deepEqual(apply(b).items,[{description:"EVIAN",amount:"5.50"}]);
  assert.equal(apply(b.replace("5-06","6-05")),p);
  assert.equal(apply(b.replace("DONT TVA","Tax")),p);
  assert.equal(apply(b.replace("0.50","0.51")),p);
  assert.equal(apply(b+"\n06-06-2021"),p);
}
{
  const source = "Oak Cafe\nOakland, CA 94601\nSETTLED\n1 Lunch 9.00\nSalad\nBar Subtotal: 0.00\nFood Subtotal: 9.00\nTax 1:\n0.90\nTOTAL:\n$9.90\nCash Tendered\n20.00";
  const p = scan(source);
  const opticalLines = ["Oak Cafe","1 Lunch","Salad","9.00","Bar Subtotal:","Food Subtotal:","0.90","$9.90","20.00"].map((text,i)=>({
    text,box:[.1,i/10,.6,i/10+.04] as [number,number,number,number],confidence:.98,
  }));
  const other = encodeLocalReceiptOcr({text:"Oak Cafe",opticalLines});
  const fix = (s:string) => recoverDepartmentCheck(p,scan(s).receiptText,other);
  assert.equal(fix(source).total,"9.90");
  assert.equal(fix(source).tax,"0.90");
  assert.equal(fix(source).items[0].description,"Lunch Salad");
  assert.equal(fix(source).items.length,1);
  assert.equal(fix(source).billDate,null);
  assert.equal(fix(source).requiresReview,true);
  assert.equal(fix(source.replace("9.90","8.90")),p);
  assert.equal(fix(source.replace("Salad","Refund")),p);
  assert.equal(fix(source.replace("Bar Subtotal: 0.00","Bar Subtotal: 1.00")),p);
}
{
  const text = "Harbor Kitchen\nRestaurant\nOrder # 42\n06/23/2024\nFish 10.00\n*** COOK MEDIUM ***\nSoup 5.00\nSubtotal 15.00\nTax 0.90\nTotal 15.90";
  const read = (s:string) => ({...scan(s), merchantName:"Restaurant", billDate:"2024-06-23T00:00:00.000Z", subtotal:"15.00", tax:"0.90", total:"15.90"});
  const shorter = text.replace("MEDIUM ***","MEDIUM");
  const a = read(text);
  const paired = pairedVenueBasket(a,read(shorter));
  assert.equal(paired?.merchantName,"Harbor Kitchen Restaurant");
  assert.equal(paired?.items.length,2);
  assert.match(paired!.items[0].description,/medium/i);
  assert.equal(pairedVenueBasket(a,a),null);
  for (const [before,after] of [["42","43"],["Soup","Rice"],["Harbor","Island"],["06/23","06/22"],["5.00","6.00"],["MEDIUM","RARE"],["Fish","Refund"]])
    assert.equal(pairedVenueBasket(a,read(shorter.replace(before,after))),null);
  assert.equal(pairedVenueBasket(a,{...read(shorter),currency:"CAD"}),null);
}
{
  const text =
    "Oak Cafe\nChk 42\nJun23'24 04:22PM\n3 Water 0.00\n2 Tea @ 3.00 6.00\nSubtotal 6.00\nTax 0.60\n05:14PM Total 6.60";
  const read = (t: string) => ({
    ...scan(t),
    billDate: "2024-06-23T00:00:00.000Z",
    subtotal: "6.00",
    tax: "0.60",
  });
  const other = text.replace("@", "8");
  const a = read(text);
  const recovered = pairedTimedCheck(a, read(other));
  assert.equal(recovered?.total, "6.60");
  assert.deepEqual(
    recovered?.items.map((i) => i.description),
    ["3 × Water", "2 × Tea @ 3.00"],
  );
  assert.equal(recovered?.requiresReview, true);
  assert.equal(pairedTimedCheck(a, a), null);
  for (const [from, to] of [
    ["42", "43"],
    ["Tea", "Milk"],
    ["2 Tea", "3 Tea"],
    ["3.00", "4.00"],
    ["6.60", "6.61"],
    ["Jun23", "Jun22"],
    ["Oak Cafe", "Other Cafe"],
    ["Water", "Refund"],
    ["Tax", "Tip"],
  ])
    assert.equal(pairedTimedCheck(a, read(other.replace(from, to))), null);
  assert.equal(pairedTimedCheck(a, { ...read(other), currency: "CAD" }), null);
  const beer = {
    ...a,
    items: [{ description: "2 Draft Beer", amount: "9.00" }],
  };
  const left = scan("2 Draft Beer 9.00\nAmber Tap\n1 Soup 4.00").receiptText;
  const right = scan("9,00\n2 Draft Beer\nAmber Tap.\n1 Soup 4.00").receiptText;
  assert.equal(
    pairedMenuQualifiers(beer, left, right).items[0].description,
    "2 Draft Beer · Amber Tap",
  );
  assert.equal(
    pairedMenuQualifiers(beer, left, right.replace("Amber", "Pale")),
    beer,
  );
  assert.equal(
    pairedMenuQualifiers(beer, left, right.replace("9,00", "8,00")),
    beer,
  );
}
{
  const raw = scan("PINE Central\n123456 TINE Bread 2.50 SR").receiptText;
  const phone = scan("PINE Central\nOther\n123456 TINE Bread 2.50 SR").receiptText;
  const bill = {...scan(""),merchantName:"PINE Central",items:[{description:"TINE Bread",amount:"2.50"}]};
  const item = {description:"PINE Bred",amount:2.5,confidence_score:91};
  const v = {merchant_raw:"PINE Central",line_items:[item]};
  assert.equal(restorePrintedBrand(bill,raw,phone,v).items[0].description,"PINE Bread");
  for(const other of [{...item,amount:3},{...item,confidence_score:20},{...item,description:"PINE Beans"}])
    assert.equal(restorePrintedBrand(bill,raw,phone,{...v,line_items:[other]}),bill);
  assert.equal(restorePrintedBrand(bill,raw,phone,{...v,line_items:[item,item]}),bill);
  assert.equal(restorePrintedBrand(bill,raw,raw,v),bill);
  assert.equal(restorePrintedBrand(bill,raw,phone,{...v,merchant_raw:"Other"}),bill);
}

{
  const header = "Market Holdings Ltd\n(12345)\nPine Central\nNo 2A Garden Lane";
  const raw = scan(header).receiptText;
  const bill = { ...scan(""), merchantName: "Market Holdings Ltd", currency: "USD", total: "8.00", billDate: day };
  const visual = { merchant_raw: "Pine Central", total: 8, currency: "USD",
    parser_evidence: { source_text: "Pine Central No 2A Garden Lane Total 8.00" } };
  const result = supportedShop(bill, raw, visual);
  assert.equal(result.merchantName, "Pine Central");
  assert.equal(result.requiresReview, true);
  assert.deepEqual(result.items, bill.items);
  for (const conflict of [{ total: 9 }, { currency: "EUR" }, { transaction_date: "1990-01-01" },
    { parser_evidence: { source_text: "Pine Central Another Street" } }])
    assert.equal(supportedShop(bill, raw, { ...visual, ...conflict }), bill);
}
{
  const text =
    "2 Soup 10.00\n1 Herb Bread 3.00\nSub-total\n13.00\nCOMPLIMENTARY\nITEM COMPS:\n1 Herb Bread\n-3.00\nSub-total\n10.00\nSales Tax\n0.00\nTOTAL";
  const bill = scan(text),
    raw = bill.receiptText,
    other = scan("Cafe\n" + text).receiptText;
  const visual = {
    subtotal: 13,
    discount: 3,
    tax: 0,
    total: 0,
    currency: "USD",
    line_items: [
      {
        description: "Soup (@5.00/ea)",
        quantity: 2,
        unit_price: 5,
        amount: 10,
      },
      { description: "Herb Bread", quantity: 1, unit_price: 3, amount: 3 },
    ],
  };
  const result = recoverCompTable(bill, raw, other, visual);
  const netOnly = recoverCompTable(bill,raw,other,{
    ...visual,subtotal:10,currency:null,
    line_items:[visual.line_items[0], {...visual.line_items[1],unit_price:null}],
  });
  assert.deepEqual(netOnly.items,result.items);
  assert.equal(netOnly.total,"10.00");
  assert.equal(netOnly.requiresReview,true);
  assert.equal(recoverCompTable(bill,raw,other,{...visual,subtotal:11}),bill);
  assert.equal(recoverCompTable(bill,raw,other,{...visual,line_items:[
    {...visual.line_items[0],unit_price:null},visual.line_items[1],
  ]}),bill);
  assert.equal(result.total, "10.00");
  assert.equal(result.requiresReview, true);
  assert.equal(result.itemAmountsNeedReview, true);
  assert.equal(result.items[0].description, "2 × Soup");
  const purchases = result.items.map((i) => ({
    description: i.description,
    amount: i.amount!,
  }));
  const credits = receiptDiscountItems(purchases, result);
  assert.deepEqual(credits, [
    { description: "Herb Bread (Complimentary)", amount: "-3.00" },
  ]);
  assert.ok(
    receiptCreditsMatch(
      [...purchases, ...credits],
      result.discount,
      undefined,
      raw,
    ),
  );
  assert.deepEqual(
    receiptDiscountItems([...purchases, ...credits], result),
    [],
  );
  for (const change of [
    { tax: 1 },
    { total: 14 },
    { discount: 4 },
    { currency: "EUR" },
    { line_items: visual.line_items.slice(1) },
  ])
    assert.equal(
      recoverCompTable(bill, raw, other, { ...visual, ...change }),
      bill,
    );
  for (const changed of [
    text.replace("-3.00", "3.00"),
    text.replace("10.00", "11.00"),
    text.replace("COMPLIMENTARY", "PAYMENT"),
    text + " 15.00",
  ])
    assert.equal(
      recoverCompTable(bill, raw, scan(changed).receiptText, visual),
      bill,
    );
  assert.equal(recoverCompTable(bill, raw, raw, visual), bill);
}

import { printedRegisterLabel } from "../lib/receipt-register-reconciliation";
{
  const label = "Tea\\nCold";
  const read = (text: string, confidence: number) =>
    encodeLocalReceiptOcr({
      text,
      opticalLines: [{ text, confidence, box: [0.1, 0.1, 0.5, 0.2] }],
    });
  const first = read(label, 0.95);
  assert.equal(printedRegisterLabel(label, first, read(label, 0.91)), label);
  assert.equal(
    printedRegisterLabel(label, first, read("Tea Cold", 0.91)),
    "Tea Cold",
  );
  assert.equal(printedRegisterLabel(label, first, first), "Tea Cold");
  assert.equal(printedRegisterLabel("Tea\\n Cold", first, first), "Tea  Cold");
}
{
  const left = scan(
    "Oak Garden\nServer Lee\nQty Item Amt\n1°- Herb Soup $8.00\nUnpaid",
  ).receiptText;
  const right = scan("Oak Garden\nQty\nItem\nAmt\nHerb Soup").receiptText;
  const items = [
    { description: "Lee Qty Item Amt 1°- Herb Soup", amount: "8.00" },
  ];
  const bill = { ...scan(""), merchantName: "www.oak.example", items };
  const row = { description: "Herb Soup", quantity: 1, amount: 8 };
  const visual = {
    merchant_raw: "Oak Garden",
    currency: "USD",
    line_items: [row],
  };
  const result = recoverTableLabels(bill, left, right, visual);
  assert.equal(result.merchantName, "Oak Garden");
  assert.equal(result.items[0].description, "Herb Soup");
  assert.equal(result.total, null);
  assert.equal(result.requiresReview, true);
  assert.equal(
    recoverTableLabels(bill, left, right, {
      ...visual,
      line_items: [{ ...row, amount: 9 }],
    }).items[0],
    items[0],
  );
  assert.equal(
    recoverTableLabels(bill, left, right, {
      ...visual,
      merchant_raw: "Elsewhere",
    }).merchantName,
    bill.merchantName,
  );
  assert.equal(recoverTableLabels(bill, left, left, visual), bill);
}

{
  const stamp = " 12:30 321 5 12";
  function evidence(token: string, reverse?: string, time = stamp) {
    const text = token + time;
    return encodeLocalReceiptOcr({
      text,
      opticalLines: [
        { text, box: [0.1, 0.6, 0.8, 0.7], reversedDateRead: reverse },
      ],
    });
  }
  const bill = { ...scan(""), total: "16.00", disputedSaleDate: true };
  const raw = evidence("037/24/2021", "0372472021"),
    phone = evidence("O372472O2I");
  const fixed = suggestReversedDate(bill, raw, phone);
  assert.equal(fixed.billDate, "2021-03-24T00:00:00.000Z");
  assert.equal(fixed.requiresReview, true);
  assert.equal(fixed.disputedSaleDate, false);
  for (const other of [
    evidence("04/24/2021"),
    evidence("03/24/2020"),
    evidence("bad", undefined, " 12:31 321 5 12"),
    raw,
  ])
    assert.equal(suggestReversedDate(bill, raw, other), bill);
  assert.equal(suggestReversedDate(bill, evidence("037/24/2021"), phone), bill);
  assert.equal(
    suggestReversedDate(bill, evidence("027/31/2021", "0273172021"), phone),
    bill,
  );
}
{
  const text =
    "Order Type: Carryout\nSoup 2:50\nNo Onion\nTea 1.00\nTotal Items 2\nTax 0:35\nTotal 3.85\nBalance Due $3.85";
  const raw = scan(text).receiptText,
    other = scan("Cafe\nBalance Due $3,85").receiptText;
  const bill = scan("");
  const v = {
    currency: "USD",
    total: 3.85,
    line_items: [
      { description: "Soup", quantity: 1, amount: 2.8 },
      { description: "No Onion", amount: null },
      { description: "Tea", quantity: 1, amount: 1 },
    ],
  };
  const fixed = reviewDisplacedTable(bill, raw, other, v);
  const first = scan("Oak Cafe #032\n" + text).receiptText;
  const shop = (id: string) =>
    scan("Oak Cafe #" + id + " Specials\nBalance Due $3.85").receiptText;
  const badName = { ...bill, merchantName: "No Onion", tax: "35.00" };
  const visual = { ...v, merchant_raw: "Oak Cafe", tax: 0.55 };
  const restored = reviewDisplacedTable(badName, first, shop("032"), visual);
  assert.equal(restored.merchantName, "Oak Cafe");
  assert.equal(restored.tax, "0.35");
  assert.equal(
    reviewDisplacedTable(badName, first, shop("033"), visual).merchantName,
    badName.merchantName,
  );
  assert.equal(
    reviewDisplacedTable(
      { ...bill, merchantName: "Existing Cafe" },
      first,
      shop("032"),
      visual,
    ).merchantName,
    "Existing Cafe",
  );
  assert.deepEqual(fixed.items, [
    { description: "Soup · No Onion", amount: "2.50" },
    { description: "Tea", amount: "1.00" },
  ]);
  const compact = {
    ...v,
    line_items: v.line_items.filter((i) => i.amount != null),
  };
  assert.equal(reviewDisplacedTable(bill, raw, other, compact), bill);
  const witness = scan("Cafe\nNo Onion\nBalance Due $3,85").receiptText;
  assert.deepEqual(
    reviewDisplacedTable(bill, raw, witness, compact).items,
    fixed.items,
  );

  const omittedQuantity = {
    ...compact,
    line_items: compact.line_items.map((i) => ({ ...i, quantity: null })),
  };
  assert.deepEqual(
    reviewDisplacedTable(bill, raw, witness, omittedQuantity).items,
    fixed.items,
  );
  assert.equal(
    reviewDisplacedTable(bill, raw, witness, {
      ...compact,
      line_items: compact.line_items.map((i) => ({ ...i, quantity: 2 })),
    }),
    bill,
  );
  assert.equal(fixed.tax, "0.35");
  assert.equal(fixed.total, "3.85");
  assert.equal(fixed.requiresReview, true);
  for (const bad of [
    text.replace("0:35", "0:36"),
    text.replace("Items 2", "Items 3"),
    text.replace("Soup", "Clock"),
    text.replace("Balance Due $3.85", "Balance Due $5.00"),
  ])
    assert.equal(
      reviewDisplacedTable(bill, scan(bad).receiptText, other, v),
      bill,
    );
}
{
  const text =
    "Singapore 123456\nGST REG 123\nRice\nTea\n$10.00\nSUBTOTAL\n5% Service Charge $0.50\n$1.05\n10% GST\nTOTAL $11.55\nPreSettlement Bill";
  const bill = { ...scan(""), currencySource: "user_default" as const };
  const raw = scan(text).receiptText,
    other = scan("TOTAL $11.55").receiptText;
  const v = {
    currency: "SGD",
    subtotal: 10,
    service_charge: 0.5,
    tax: 1.05,
    total: 11.55,
    line_items: [
      { description: "Rice", quantity: 1, amount: null },
      { description: "Tea", quantity: 2, amount: 10 },
    ],
  };
  const fixed = reviewDisplacedTable(bill, raw, other, v);
  assert.equal(fixed.currency, "SGD");
  assert.equal(fixed.total, "11.55");
  assert.equal(fixed.requiresReview, true);
  assert.deepEqual(fixed.items, [
    { description: "Rice · 2 × Tea", amount: "10.00" },
  ]);
  for (const bad of [
    text.replace("Singapore", "Other"),
    text.replace("5%", "7%"),
    text.replace("Rice", "Milk"),
    "USD\n" + text,
  ])
    assert.equal(
      reviewDisplacedTable(bill, scan(bad).receiptText, other, v),
      bill,
    );
}
{
  const raw = "1 Soup w. Bread 4.00\nw. Green Salad 2.00";
  const a = scan(raw).receiptText,
    b = scan("Cafe\n" + raw).receiptText;
  const p = {
    ...scan(""),
    items: [
      { description: "Soup w. Bread", amount: "4" },
      { description: "w. Green Salad", amount: "2" },
    ],
  };
  assert.deepEqual(
    normalizePricedSides(p, a, b).items.map((i) => i.description),
    ["Soup w. Bread", "Green Salad"],
  );
  for (const bad of [
    a,
    undefined,
    scan(raw.replace("2.00", "3.00")).receiptText,
    scan(raw.replace("1 Soup", "Soup")).receiptText,
  ])
    assert.deepEqual(normalizePricedSides(p, a, bad).items, p.items);
}
{
  const text =
    "Subtotal: $10.00\nTax:: $0.83\nSub w/Tax: $10.83\nGratuity: $2.00\nAmt Due: $12.84";
  const a = scan(text).receiptText,
    b = scan("Cafe\n" + text).receiptText;
  const p = {
    ...scan(""),
    subtotal: "10.00",
    tax: "0.83",
    total: "12.84",
    items: [
      { description: "Meal", amount: "10.00" },
      { description: "Gratuity", amount: "2.00" },
    ],
  };
  const q = retainDisputedTax(p, a, b);
  assert.equal(q.items[1].amount, "0.83");
  assert.equal(q.total, p.total);
  assert.ok(q.requiresReview && q.itemAmountsNeedReview);
  assert.equal(retainDisputedTax(q, a, b), q);
  assert.equal(
    retainDisputedTax(p, a, scan(text.replace("10.83", "10.82")).receiptText),
    p,
  );
}
{
  const text =
    "PINEGRVE\n1 Soup 5.00\n1 Bread 2.00\nLunch Deal 1.00-\nSUBTOTAL 6.00\nTAX 0.60\nTOTAL DUE 6.60";
  const a = scan(text).receiptText,
    b = scan(text.replace("PINEGRVE", "Pine")).receiptText;
  const p = {
    ...scan(text),
    merchantName: "PINEGRVE",
    billDate: "2021-02-22T00:00:00.000Z",
    total: "6.60",
    tax: "0.60",
  };
  const v = {
    merchant_raw: "Pinegrove",
    transaction_date: "2021-02-22",
    currency: "USD",
    subtotal: 6,
    tax: 0.6,
    total: 6.6,
    line_items: [
      { description: "1 Soup", amount: 5, quantity: 1 },
      { description: "Bread", amount: 2, quantity: 1 },
      { description: "Lunch Deal", amount: 1 },
    ],
  };
  const q = reviewTrailingCredit(p, a, b, v);
  assert.equal(q.merchantName, "Pinegrove");
  assert.equal(q.discount, "1.00");
  assert.deepEqual(
    q.items.map((i) => i.description),
    ["Soup", "Bread"],
  );
  assert.ok(q.requiresReview);
  assert.equal(
    reviewTrailingCredit(
      p,
      a,
      scan(text.replace("1.00-", "1.00")).receiptText,
      v,
    ),
    p,
  );
  assert.equal(reviewTrailingCredit(p, a, b, { ...v, tax: 0.61 }), p);
  assert.equal(
    reviewTrailingCredit(p, a, b, { ...v, merchant_raw: "Unrelated Shop" })
      .merchantName,
    p.merchantName,
  );
}
{
  const text =
    "Maple Kitchen #0123\n04/23/2020\nOrder Type: Pickup\nSoup 2.50\nNo Onion\nTea 1.00\nTotal Items 2 3.50\nTax 0.35\nTotal 3.85\nBalance Due $3.85";
  const raw = encodeLocalReceiptOcr({
    text,
    opticalLines: [
      { text: "04/23/2020", confidence: 0.99, box: [0.1, 0.2, 0.4, 0.3] },
    ],
  });
  const p = { ...scan(""), receiptText: raw };
  const phone = (s: string) => ({ ...p, receiptText: scan(s).receiptText });
  const other = text.replace("2020", "2820");
  const q = pairedCounterSubtotal(p, phone(other));
  assert.equal(q?.merchantName, "Maple Kitchen");
  assert.equal(q?.billDate, "2020-04-23T00:00:00.000Z");
  assert.equal(q?.total, "3.85");
  assert.equal(q?.items[0].description, "Soup · No Onion");
  assert.ok(q?.requiresReview);
  for (const bad of [
    other.replace("2820", "2019"),
    other.replace("0123", "0124"),
    other.replace("2.50", "2.60"),
    other.replace("No Onion", ""),
    other.replace("Due $3.85", "Due $4.85"),
  ])
    assert.equal(pairedCounterSubtotal(p, phone(bad)), null);
}
import {
  inclusiveRandBasket,
  retainPaidCounterTotal,
} from "../lib/receipt-register-recap";
import { reviewRegisterYear } from "../lib/receipt-contact-date";
import { reviewNumberedStorefront } from "../lib/receipt-cross-read";
import { missingHeadingBox } from "../lib/receipt-heading.server";
{
  const t = `Oak Market
KZN
VAT No : 1234567890
R
Pears
0.500kg @ 6.00 R /kg 3.00 *
Tea 11.50 A
TOTAL FOR 2 ITEMS 14.50
TENDERED CARD 14.50
TAX INVOICE
VAT rate excl TAX incl.
0.00% 3.00 0.00 3.00 *
15.00% 10.00 1.50 11.50 A
SLIP CASHIER DATE TIME
1 2 3 23.02.21 16:17
Follow us on Facebook: Oak Market South`;
  const read = (s: string) =>
    inclusiveRandBasket({
      ...scan(s),
      merchantName: null,
      currencySource: "user_default",
      currencyMentions: [],
    });
  const r = read(t);
  assert.equal(r?.total, "14.50");
  assert.equal(r?.currency, "ZAR");
  assert.equal(r?.merchantName, "Oak Market");
  assert.equal(r?.items.length, 2);
  assert.equal(r?.tax, null);
  for (const bad of [
    t.replace("6.00", "7.00"),
    t.replace("1.50 11", "1.51 11"),
    t.replace("23.02", "31.02"),
    t + "\nREFUND",
    t.replace("CARD 14", "CARD 15"),
    t.replace("Market South", "Other South"),
  ])
    assert.equal(read(bad), null);
}
{
  const t = `Oak Cafe
Portland OR 97201
5/25/2019
Order Id: 1
Soup 3.0?
Sub Total $3.05
Sales Tax $0.25
Order Total $3.30
Visa $3.30
Approved
Authorization: ABC
Order Closed
Survey
Void where prohibited.`;
  const r = retainPaidCounterTotal(scan(t));
  assert.equal(r.total, "3.30");
  assert.equal(r.billDate?.slice(0, 10), "2019-05-25");
  assert.ok(r.itemAmountsNeedReview);
  for (const bad of [
    t + "\nVOID",
    t.replace("Visa $3", "Visa $4"),
    t.replace("0.25", "0.26"),
  ])
    assert.equal(retainPaidCounterTotal(scan(bad)).total, null);
}
{
  const a = scan(
    "Orchard' H3100\nLake Road\nKS# 2 32/7/2013 03:08 PM\nSoup\nTotal\nOrchard's rewards",
  ).receiptText;
  const b = scan("Orchard 310D\nKS# 2 J2!7/2019 03:08 PM").receiptText;
  const p = {
    ...scan(""),
    merchantName: "Lake Road",
    total: "11.00",
    billDate: day,
  };
  assert.equal(reviewRegisterYear(p, a, b).billDate, null);
  assert.equal(reviewRegisterYear(p, a, a).billDate, day);
  const vision = { ...v, merchant_raw: "Orchard's Restaurant #3100" };
  assert.equal(
    reviewNumberedStorefront(p, a, b, vision).merchantName,
    vision.merchant_raw,
  );
  assert.equal(
    reviewNumberedStorefront(p, a, b, { ...vision, total: 12 }).merchantName,
    p.merchantName,
  );
}
{
  const box = (text: string) =>
    missingHeadingBox(
      encodeLocalReceiptOcr({
        text: "Shop",
        opticalLines: [
          {
            text: "(555)123-4567",
            confidence: 0.9,
            box: [0.38, 0.25, 0.62, 0.29],
          },
          { text, confidence: 0.9, box: [0.31, 0.12, 0.42, 0.16] },
        ],
      }),
      400,
      600,
    );
  assert.ok(box("Cafe"));
  assert.equal(box("2.50"), null);
}
{
  const text = `Oak Cafe
Portland OR 97201
Employee: A
1 Sandwich $5.00
Lettuce $0.00
1 Juice $2.9
1 Tea $1.8:
Sub Total $9.80
Sales Tax $0.25
Order Total $10.05
Visa $10.05
Approved
Authorization: ABC
Order Closed`;
  const result = retainPaidCounterTotal(scan(text));
  assert.deepEqual(
    result.items.map((i) => [i.description, i.amount]),
    [
      ["1 Sandwich · Lettuce", "5.00"],
      ["1 Juice", null],
      ["1 Tea", null],
    ],
  );
  assert.equal(result.total, "10.05");
  assert.ok(result.requiresReview && result.itemAmountsNeedReview);
  const paidExtra = scan(text.replace("Lettuce $0.00", "Lettuce $0.20"));
  assert.deepEqual(retainPaidCounterTotal(paidExtra).items, paidExtra.items);
}

import { pairedSoldItems } from "../lib/receipt-register-recap";
import { preferVerifiedStorefront } from "../lib/receipt-cross-read";
import { slantedRegister } from "../lib/receipt-slanted-register";
import { recoverMarginTip } from "../lib/receipt-margin-tip";
{
  const t = `OAK
MARKET
Salem, OR 97301
Tea $4
2 @ $4.00 ea $8.00 F
Milk $2.00 F
Subtotal : $10.00
Net Sales: $10.00
Total : $10.00
Sold Items: 3
Paid:
Returns after 01/11/2017
Thanks from Oak Market
123 7890 02/10/2021 07:10 PM
63011070712307890021020210`;
  const read = (text: string) => ({ ...scan(text), total: "10.00" });
  const sale = pairedSoldItems(
    read(t),
    read(t.replace("Net Sales", "Net Sal es")),
  );
  assert.equal(sale?.billDate?.slice(0, 10), "2021-02-10");
  assert.equal(sale?.merchantName, "OAK MARKET");
  assert.deepEqual(sale?.items[0], {
    description: "Tea",
    amount: "8.00",
    quantity: 2,
    unitPrice: "4.00",
  });
  for (const bad of [
    t.replace("3\nPaid", "4\nPaid"),
    t.replace("2 @", "3 @"),
    t.replace("21020210", "21020220"),
    t.replace("Milk", "Rice"),
    t + "\nVOID",
  ])
    assert.equal(pairedSoldItems(read(t), read(bad)), null);
}
{
  const raw = scan("123 Oak Ave\nwww.oakgroverestaurant.com").receiptText;
  const p = {
    ...scan(""),
    merchantName: "www.oakgroverestaurant.com",
    total: "11.00",
  };
  const visual = {
    merchant_raw: "The Oak Grove",
    total: 11,
    confidence_score: 96,
  };
  assert.equal(
    preferVerifiedStorefront(p, raw, visual).merchantName,
    visual.merchant_raw,
  );
  assert.equal(preferVerifiedStorefront(p, raw, { ...visual, total: 10 }), p);
  assert.equal(
    preferVerifiedStorefront(p, raw, {
      ...visual,
      merchant_raw: "Other Grove",
    }),
    p,
  );
  const box = missingHeadingBox(
    encodeLocalReceiptOcr({
      text: "Shop",
      opticalLines: [
        { text: "123 Oak Ave", confidence: 0.9, box: [0.2, 0.15, 0.6, 0.18] },
        { text: "oakgrove.com", confidence: 0.9, box: [0.2, 0.22, 0.6, 0.25] },
      ],
    }),
    520,
    900,
  );
  assert.equal(box?.height, 135);
}
const opticalCell = (text: string, x: number, y: number, width = 0.12) => ({
  text,
  confidence: 0.95,
  box: [x, y, x + width, y + 0.01] as [number, number, number, number],
});
{
  const text =
    "survey.orchard.com\nOrchard\nSUBTOTAL 10.00\nTAX 1 10.000 % 1.00\nTOTAL 11.00\nDEBIT TEND 11.00\nCHANGE DUE 0.00\n# ITEMS SOLD 4";
  const cells = ["Milk", "Bread", "Tea", "Jam"].flatMap((name, i) => [
    opticalCell(name, 0.2, 0.2 + i * 0.04),
    opticalCell(String(123456789000 + i), 0.4, 0.22 + i * 0.04),
    opticalCell(i + 1 + ".00 X", 0.7, 0.24 + i * 0.04),
  ]);
  const read = (opticalLines: typeof cells) => ({
    ...scan(""),
    receiptText: encodeLocalReceiptOcr({ text, opticalLines }),
    billDate: day,
    total: "11.00",
    subtotal: "10.00",
    tax: "1.00",
  });
  const p = read(cells);
  assert.deepEqual(
    slantedRegister(p, p)?.items.map((i) => i.description),
    ["Milk", "Bread", "Tea", "Jam"],
  );
  assert.equal(slantedRegister(read(cells.slice(1)), p), null);
  assert.equal(
    slantedRegister(
      read(
        cells.map((c) => (c.text === "2.00 X" ? { ...c, text: "2.00 N" } : c)),
      ),
      p,
    ),
    null,
  );
}
{
  const c = opticalCell;
  const cells = [
    c("Price", 0.65, 0.2),
    c("Soup", 0.16, 0.3),
    c("Tea", 0.16, 0.4),
    c("Subtotal", 0.16, 0.5),
    c("Discount", 0.16, 0.56),
    c("Tax 10.00%", 0.16, 0.6),
    c("Total", 0.16, 0.7),
    c("Gratuity", 0.31, 0.8),
    c("Total", 0.31, 0.9),
    ...["7.00", "4.00", "11.00", "-1.00", "1.00", "11.00", "2.00", "13.00"].map(
      (s, i) => c(s, 0.65, [0.31, 0.41, 0.51, 0.57, 0.61, 0.71, 0.81, 0.91][i]),
    ),
    ...["12.00", "13.00", "14.00"].map((s, i) => c(s, 0.87, 0.32 + i * 0.05)),
  ];
  const read = (opticalLines: typeof cells) => ({
    ...scan("Oak Cafe"),
    receiptText: encodeLocalReceiptOcr({ text: "Oak Cafe", opticalLines }),
  });
  const phone = read([...cells, c("Gratuity 2,00", 0.3, 0.8)]);
  assert.equal(recoverMarginTip(read(cells), phone).total, "13.00");
  assert.equal(
    recoverMarginTip(
      read(
        cells.map((c) => (c.text === "13.00" ? { ...c, text: "15.00" } : c)),
      ),
      phone,
    ).total,
    null,
  );
}

import { mixedMenuTax } from "../lib/receipt-register-recap";
{
  const text = `Oak Cafe
Table 5
1..Soup 10.00
1..*Tea 11.00
(*Item shown with tax included)
Items 20.00
Local tax 2.00
TOTAL 22.00`;
  const p = { ...scan(text), total: "22.00" };
  const result = mixedMenuTax(p, p.receiptText, scan(text).receiptText);
  assert.equal(result.tax, "2.00");
  assert.deepEqual(
    result.items.map((i) => i.amount),
    ["10.00", "11.00", "1.00"],
  );
  assert.ok(result.requiresReview && result.itemAmountsNeedReview);
  for (const bad of [
    text.replace("*Tea", "Tea"),
    text.replace("Soup", "Pie"),
    text.replace("11.00", "11.30"),
    text + "\nVOID",
  ])
    assert.equal(mixedMenuTax(p, p.receiptText, scan(bad).receiptText), p);
}

// Paired evidence, quantity and date safeguards
import { pairedOptionMenu } from "../lib/receipt-register-recap";
import { reviewSupportedSaleDay } from "../lib/receipt-contact-date";
import { reviewCountedOptions } from "../lib/receipt-reviewed-table";
import { reviewBottleUnit } from "../lib/receipt-register-spelling";
import { separateProducts, receiptLabels } from "../../shared/receipt-product";
{
  const header =
    "Oak Cafe\nSeattle, WA\n98101-1000\nJune 3, 2024\nTicket: 12\n";
  const a =
    header +
    "Meal - Set $8.00\nChoice of tofu\nTea - Hot $2.00\nHere $0.00\nSubtotal $10.00\nSales Tax $1.00\n$11.00\nTotal\nVisa 1234 $11.00";
  const b =
    header +
    "$8.00\nMeal - Set\nChoice of tofu\n$2.00\nTea - Hot\n$O.00\nHere\n$10.00\nSubtotal\n$1.00\nSales Tax\n$11.00\nTotal\n$11.00\nVisa 1234";
  const bill = {
    ...scan(a),
    billDate: day,
    total: "11.00",
    subtotal: "10.00",
    tax: "1.00",
  };
  const result = pairedOptionMenu(bill, scan(b));
  assert.equal(result?.requiresReview, true);
  assert.deepEqual(
    result?.items.map((i) => i.description),
    ["Meal - Set Choice of tofu", "Tea - Hot"],
  );
  for (const bad of [
    a,
    b.replace("tofu", "beef"),
    b.replace("$8.00", "$9.00"),
    b.replace("June 3", "June 4"),
    b.replace("Visa", "Refund"),
    b + "\nTip $2.00",
  ]) {
    assert.equal(pairedOptionMenu(bill, scan(bad)), null);
  }
  const item = {
    description: "Meal - Set Choice of tofu",
    amount: "8.00",
    separateProduct: true,
  };
  const items = separateProducts([item], [item], a);
  assert.equal(items[0].productName, "Meal - Set");
  assert.equal(
    receiptLabels({ receipt: { text: a, items } })("Meal - Set", "8"),
    item.description,
  );
  assert.equal(
    separateProducts([item], [item], a.replace("8.00", "7.00"))[0].productName,
    undefined,
  );
  for (const [description, amount, printed, product] of [
    ["2 × Tea @ 3.00", "6.00", "2 Tea @ 3.00 6.00", "Tea"],
    ["3 × Water", "0.00", "3 Water 0.00", "Water"],
    ["2 × Tea @ 4.00", "6.00", "2 Tea @ 4.00 6.00", undefined],
  ] as const) {
    const line = { description, amount, separateProduct: true };
    const items = separateProducts([line], [line], printed);
    assert.equal(items[0].productName, product);
    if (product)
      assert.equal(
        receiptLabels({ receipt: { text: printed, items } })(product, amount),
        description,
      );
  }
}
{
  const raw = scan("Ticket: 20\nMby 21. 2020\n6:58 PM").receiptText;
  const bill = { ...scan(""), total: "11.00" };
  const visual = { transaction_date: "2020-05-21", currency: "USD", total: 11 };
  const result = reviewSupportedSaleDay(bill, raw, undefined, visual);
  assert.equal(result.billDate, "2020-05-21T00:00:00.000Z");
  assert.equal(result.requiresReview, true);
  assert.equal(
    reviewSupportedSaleDay(bill, raw, scan("May 21, 2021").receiptText, visual),
    bill,
  );
  assert.equal(
    reviewSupportedSaleDay(bill, raw, undefined, { ...visual, total: 13 }),
    bill,
  );
  assert.equal(
    reviewSupportedSaleDay(
      { ...bill, disputedSaleDate: true },
      raw,
      undefined,
      visual,
    ).billDate,
    null,
  );
  assert.equal(
    reviewSupportedSaleDay(
      bill,
      scan("Ticket: 10 05/06/20").receiptText,
      undefined,
      { ...visual, transaction_date: "2020-05-06" },
    ).billDate,
    null,
  );
}
{
  const raw = scan(
    "2 Juice 6.00\nOrange\n1 4.00\nSoup\nHot\n1 Tea 1.00\nSUB TOTAL: 11.00",
  ).receiptText;
  const other = scan("2 Juice\nOrange\n1 Soup\nHot\n1 Tea").receiptText;
  const items = [
    { description: "2 Juice", amount: "6.00" },
    { description: "1 Soup", amount: "4.00" },
    { description: "1 Tea", amount: "1.00" },
  ];
  const bill = { ...scan(""), total: "11.00", subtotal: "11.00", items };
  const v = {
    total: 11,
    subtotal: 11,
    line_items: [
      { quantity: 2, amount: 6, unit_price: 3 },
      { quantity: 1, amount: 4, unit_price: 4 },
      { quantity: 1, amount: 1, unit_price: 1 },
    ],
  };
  const result = reviewCountedOptions(bill, raw, other, v);
  assert.equal(result.items[1].description, "1 × Soup · Hot");
  assert.equal(result.requiresReview, true);
  assert.equal(
    reviewCountedOptions(bill, raw, scan("1 Soup").receiptText, v),
    bill,
  );
  assert.equal(
    reviewCountedOptions(bill, raw, other, { ...v, subtotal: 15 }),
    bill,
  );
  const drinks = {
    ...bill,
    items: [{ description: "Water Bt1", amount: "11.00" }],
  };
  assert.equal(
    reviewBottleUnit(drinks, scan("Water Bt1 11.00").receiptText).items[0]
      .description,
    "Water Btl",
  );
  assert.equal(
    reviewBottleUnit(drinks, scan("Water Bt1 12.00").receiptText),
    drinks,
  );
}

import {
  reviewCashNet,
  reviewDisplacedTable,
} from "../lib/receipt-reviewed-table";
import { adjustedBasket } from "../lib/receipt-ordered-lines";
{
  const p = scan("");
  const body = "1 Tea 3.00\nNET 3.00\nTXTL .30\nTOTL 3.30\nCASH 4.00\nCHNG .70";
  const a = scan("Oak Cafe\n" + body).receiptText;
  const b = (s: string) => scan("Oak Café\n" + s).receiptText;
  const v = {
    subtotal: 3,
    tax: 0.3,
    total: 3.3,
    line_items: [{ description: "Tea", amount: 3 }],
  };
  assert.equal(reviewCashNet(p, a, b(body), v).total, "3.30");
  assert.equal(reviewCashNet(p, a, b(body.replace(".70", ".80")), v), p);
  assert.equal(reviewCashNet(p, a, b(body), { ...v, currency: "CAD" }), p);
}
{
  const p = scan("");
  const body =
    "2 Juice 6.00\nOrange\n1 4.00\nSoup\nHot\n1 Tea 1.00\nSUB TOTAL: 11.00\nTax 1: 1.20\nTax 2: 0.00\nAMOUNT DUE: $12.20";
  const a = scan(body).receiptText;
  const b = (due: string) =>
    scan(body.replace("1 4.00\nSoup", "1 Soup").replace("12.20", due))
      .receiptText;
  const v = {
    subtotal: 11,
    total: 12.2,
    tax: 1.2,
    line_items: [
      { description: "2 Juice", quantity: 2, amount: 6 },
      { description: "1 Soup", quantity: 1, amount: 4 },
      { description: "1 Tea", quantity: 1, amount: 1 },
    ],
  };
  assert.equal(reviewCountedOptions(p, a, b("I2.20"), v).total, "12.20");
  assert.equal(reviewCountedOptions(p, a, b("22.20"), v), p);
  assert.equal(reviewCountedOptions(p, a, b("I2.20"), { ...v, tax: 1 }), p);
}
{
  const text =
    "Tea 4.00\nGratuity. 0.40\nSub Total 4.40\nSales Tax 0.10\nCheck Total $4.50";
  const rows = [
    { description: "Tea", amount: "4.00" },
    { description: "Gratuity.", amount: "0.40" },
  ];
  const totals = {
    total: "4.50",
    subtotal: "4.40",
    tax: "0.10",
    tip: "0.40",
    serviceCharge: null,
    discount: null,
  };
  assert.deepEqual(adjustedBasket(text, rows, totals)?.items, [rows[0]]);
  assert.equal(
    adjustedBasket(text.replace("0.40", "0.50"), rows, totals),
    null,
  );
}
{
  const a = scan(
    "Singapore (123456)\nGST REG 123\n1 # Soup\n1 Noodles $10.00\n$10.00\nSUBTOTAL\n10% Service Charge $1.00\n$0.99\n9% GST\nTOTAL $11.99\nPreSettlement Bill",
  ).receiptText;
  const b = scan("Soup\nNoodles\nTOTAL $11.99").receiptText;
  const p = { ...scan(""), currencySource: "user_default" as const };
  const v = {
    currency: "USD",
    currency_source_text: "$",
    subtotal: 10,
    service_charge: 1,
    tax: 0.99,
    total: 11.99,
    line_items: [
      { description: "Soup", quantity: 1 },
      { description: "Noodles", quantity: 1, amount: 10 },
    ],
  };
  assert.equal(reviewDisplacedTable(p, a, b, v).currency, "SGD");
  assert.equal(
    reviewDisplacedTable(p, a, b, { ...v, currency_source_text: "USD" }),
    p,
  );
}

import { pairedTaxLadder } from "../lib/receipt-reviewed-table";
import { reviewMerchantPosition } from "../lib/receipt-register-spelling";
{
  const text =
    "Cafe\n2 Juice 6.00\nOrange\n1 Soup 4.00\n1 Tea 1.00\nSUB TOTAL: 11.00\nTax 1: 1.20\nTax 2: 0.00\nAMOUNT DUE: $12.20";
  const p = { ...scan(text), billDate: day };
  const b = text.replace("$12.20", "$I2.20");
  assert.equal(pairedTaxLadder(p, scan(b))?.items[0].unitPrice, "3.00");
  for (const bad of [
    b.replace("Orange", "Apple"),
    b.replace("I2", "22"),
    b.replace("4.00", "5.00"),
    b + "\nTip 1.00",
    b + "\nAmount Due: 14.20",
  ])
    assert.equal(pairedTaxLadder(p, scan(bad)), null);
  const h = "Baker's Kitchan #123\n10 Main St\nCHNG .50\nAbby";
  const other = h.replace("Kitchan", "Kitchn").replace("Abby", "A8by");
  const cashier = { ...scan(h), merchantName: "Abby" };
  assert.equal(
    reviewMerchantPosition(
      cashier,
      cashier.receiptText,
      scan(other).receiptText,
    ).merchantName,
    "Baker's",
  );
  assert.equal(
    reviewMerchantPosition(
      cashier,
      cashier.receiptText,
      scan(other.replace("123", "999")).receiptText,
    ),
    cashier,
  );
  const damaged = { ...cashier, merchantName: "Baker's Kitchan #123" };
  assert.equal(
    reviewMerchantPosition(
      damaged,
      damaged.receiptText,
      scan(other).receiptText,
    ).merchantName,
    "Baker's",
  );
  const airport = {
    ...scan("Oak Grille\nCity Intl Airport"),
    merchantName: "City Intl Airport",
  };
  assert.equal(
    reviewMerchantPosition(
      airport,
      airport.receiptText,
      scan("Oak Grille\nIntl Airport").receiptText,
    ).merchantName,
    "Oak Grille",
  );
}

// Paired counter and seated checks must reconcile before avoiding fallback.
import {
  pairedCounterMode,
  pairedSeatCheck,
  reviewPrintedCharges,
  reviewPrintedDetails,
} from "../lib/receipt-printed-details";
{
  const counter = (tax: string) => ({
    ...scan(
      `Oak Cafe\n2024-06-03\nCounter-Eat In\nTea 3.00\nSoup 7.00\nCounter-Eat In 10.00\nTAX 10% ${tax}\nAmount Due $11.00`,
    ),
    billDate: day,
    total: "11.00",
  });
  const a = counter("1.00"),
    b = counter(". 00\n1");
  assert.equal(pairedCounterMode(a, b)?.tax, "1.00");
  assert.equal(pairedCounterMode(a, counter("1.01")), null);
  assert.equal(pairedCounterMode(b, b), null);
  assert.equal(pairedCounterMode(a, { ...b, participants: ["Sam"] }), null);
  const seat = (s: string) =>
    scan(
      `Oak Cafe\nSeat 1>>\n1 Tea 3.00\n1 Red\nSoup 7.00\nGratuity. 1.00\nSub Total 11.00\nSales Tax 1.00\nCheck Total $ 12.00\nAdditional Tip\nTotal Charge:\n${s}`,
    );
  const x = seat("15% tip is 1.65"),
    y = seat("");
  assert.deepEqual(
    pairedSeatCheck(x, y)?.items.map((i) => i.description),
    ["Tea", "Red Soup", "Gratuity"],
  );
  assert.equal(pairedSeatCheck(x, seat("Paid 13.00")), null);
  assert.equal(pairedSeatCheck(x, { ...y, total: "18.00" }), null);
  const dated = (s: string, date = "11/10/18") => ({
    ...seat(s),
    receiptText: scan(
      "Oak Cafe\n32 Main St.\n212-555-1234\nGuest Check\n06:20 PM Date " +
        date +
        "\nSeat 1>>\nTea 3.00\nSoup 7.00\nGratuity. 1.00\nSub Total 11.00\nSales Tax 1.00\nCheck Total $ 12.00\n" +
        s,
    ).receiptText,
  });
  assert.equal(
    pairedSeatCheck(dated(""), dated("Additional Tip"))?.billDate,
    "2018-11-10T00:00:00.000Z",
  );
  assert.equal(
    pairedSeatCheck(dated(""), dated("Additional Tip", "10/11/18"))?.billDate,
    null,
  );
  assert.equal(
    pairedSeatCheck(
      { ...dated(""), disputedSaleDate: true },
      dated("Additional Tip"),
    )?.billDate,
    null,
  );
  const item = { description: "Soup", amount: "10.00" };
  const ledger = "SALES TAX 7% 10.00 0.70 10.70\nCITY TAX 2% 0.20";
  const bill = { ...x, items: [item], tax: "0.90", total: "10.90" };
  const split = reviewPrintedCharges(bill, ledger);
  assert.deepEqual(
    split.items.map((i) => i.description),
    ["Soup", "Sales Tax", "City Tax"],
  );
  assert.equal(split.tax, null);
  assert.equal(reviewPrintedCharges(split, ledger), split);
  assert.equal(
    reviewPrintedCharges(bill, ledger.replace("10.70", "10.71")),
    bill,
  );
  const fee = { ...bill, serviceCharge: "2.00", total: "12.90" };
  assert.equal(
    reviewPrintedCharges(fee, "20% Gratuity $2.00\nSubtotal $12.00").items[1]
      ?.description,
    "Gratuity",
  );
  assert.equal(
    reviewPrintedCharges(fee, "20% Gratuity $2.00\nSubtotal $13.00"),
    fee,
  );
  const wings = {
    ...x,
    items: [
      { ...item, description: "Chicken Wings" },
      { ...item, description: "Chicken Wings" },
    ],
    total: "20.00",
  };
  const notes = "Chicken Wings 10.00\nChicken Wings 10.00\nHot Sauce";
  const other = "Oak Cafe\n" + notes;
  assert.deepEqual(
    reviewPrintedDetails(
      wings,
      scan(notes).receiptText,
      scan(other).receiptText,
    ).items.map((i) => i.description),
    ["Chicken Wings", "Chicken Wings · Hot Sauce"],
  );
  assert.deepEqual(
    reviewPrintedDetails(
      wings,
      scan(notes).receiptText,
      scan(other.replace("Hot Sauce", "")).receiptText,
    ).items,
    wings.items,
  );
}

// Thermal product corrections must be tied to one priced row, never a SKU.
import { reviewProductGlyphs } from "../lib/receipt-printed-details";
{
  const text = [
    "SMALL 80Z CUP 123456789012 3.00 X",
    "GREEN IEA 223456789012 4.00 N",
    "BAG 323456789012 1.00 X",
    "MILK 423456789012 2.00 N",
  ].join("\n");
  const hints = [
    {
      original: "SMALL 80Z CUP",
      corrected: "SMALL 8OZ CUP",
      reason: "printed-unit",
      confidence: 0.65,
    },
    {
      original: "GREEN IEA",
      corrected: "GREEN TEA",
      reason: "printed-letter",
      confidence: 0.8,
    },
  ];
  const raw = (productGlyphs: unknown, source = text) =>
    encodeLocalReceiptOcr({
      engine: "ppocr-v5-local",
      text: source,
      productGlyphs,
    });
  const p = {
    ...scan(text),
    items: [
      { description: "SMALL 80Z CUP", amount: "3.00" },
      { description: "GREEN IEA", amount: "4.00" },
    ],
  };
  const fixed = reviewProductGlyphs(p, raw(hints));
  assert.deepEqual(
    fixed.items.map((i) => i.description),
    ["SMALL 8OZ CUP", "GREEN TEA"],
  );
  assert.equal(fixed.requiresReview, true);
  assert.equal(fixed.total, p.total);
  assert.equal(
    reviewProductGlyphs(p, raw([hints[0]], text.replace("3.00", "9.00"))),
    p,
  );
  assert.equal(reviewProductGlyphs(p, raw([hints[0], hints[0]])), p);
  assert.equal(
    reviewProductGlyphs(p, raw([{ ...hints[0], corrected: "SMALL 9OZ CUP" }])),
    p,
  );
  assert.equal(
    reviewProductGlyphs(p, raw([{ ...hints[1], confidence: 0.1 }])),
    p,
  );
  const allocated = { ...p, participants: ["Sam"] };
  assert.equal(reviewProductGlyphs(allocated, raw(hints)), allocated);
}

// Independent price evidence must survive a balanced but incorrect visual read.
import {
  reviewVerifiedBasket,
  pairedNetExtensions,
  reviewRegisterFields,
  reviewPrintedLedger,
} from "../lib/receipt-verified-basket";
{
  const text =
    "Oak Cafe\n2024-06-03\nApple Pie 6.00\nLemon Tea 4.00\nTax 1.00\nTotal 11.00";
  const bill = scan(text);
  const visual = {
    ...v,
    line_items: [
      { description: "Apple Pie", amount: 6 },
      { description: "Lemon Tea", amount: 4 },
    ],
  };
  const read = (candidate = visual, source = text) =>
    reviewVerifiedBasket(bill, scan(source).receiptText, undefined, candidate);
  const result = read();
  assert.equal(result.total, "11.00");
  assert.equal(result.requiresReview, true);
  assert.equal(result.itemAmountsNeedReview, true);
  assert.equal(result.receiptText, bill.receiptText);
  assert.deepEqual(
    result.items.map((i) => i.amount),
    ["6.00", "4.00"],
  );
  assert.equal(
    read({
      ...visual,
      line_items: [
        { description: "Apple Pie", amount: 4 },
        { description: "Lemon Tea", amount: 6 },
      ],
    }),
    bill,
  );
  assert.equal(read(visual, text.replace("6.00", "")), bill);
  assert.equal(read(visual, text + "\nTotal 12.00"), bill);
  assert.equal(read(visual, text + "\nRefund -2.00"), bill);
  assert.equal(read({ ...visual, currency: "EUR" }), bill);
  assert.equal(read({ ...visual, tax: 2 }), bill);
  assert.equal(read(visual, text + "\n2024-08-15").billDate, null);
  const allocated = {
    ...bill,
    items: [{ description: "Assigned", amount: "2.00", participantIds: ["p"] }],
  };
  assert.equal(
    reviewVerifiedBasket(allocated, bill.receiptText, undefined, visual),
    allocated,
  );
  const repeated = read(
    {
      ...visual,
      line_items: [
        { description: "Apple Pie", amount: 5 },
        { description: "Apple Pie", amount: 5 },
      ],
    },
    text.replace("6.00", "5.00").replace("Lemon Tea 4.00", "Apple Pie 5.00"),
  );
  assert.equal(repeated.items.length, 2);
  const service = text.replace("Tax 1.00", "Subtotal 10.00\nSvc.C 10% 1.00");
  const charge = reviewRegisterFields(
    result,
    scan(service).receiptText,
    scan(service + "\nThank you").receiptText,
  );
  assert.equal(charge.tax, null);
  assert.equal(charge.items.at(-1)?.amount, "1.00");
  assert.equal(charge.total, "11.00");
}
{
  const net = [
    "Oak Cafe",
    "2024-06-03",
    "GREEN TEA 9.00 T",
    "123 01 1 @ 10.00",
    "Trans. Discount 10% -1.00",
    "RED TEA 18.00 T",
    "124 02 1 @ 20.00",
    "Trans. Discount 10% -2.00",
    "Total Discount",
    "Subtotal 27.00",
    "T1 Taxable Amount 27.00",
    "T1 (10%) Tax 2.70",
    "Total Tax 2.70",
    "Total 29.70",
  ].join("\n");
  const primary = { ...scan(net), billDate: day };
  const phone = scan(net + "\nSavings 3.00");
  const result = pairedNetExtensions(primary, phone);
  assert.equal(result?.total, "29.70");
  assert.equal(result?.discount, null);
  assert.deepEqual(
    result?.items.map((i) => i.amount),
    ["9.00", "18.00", "2.70"],
  );
  assert.equal(result?.requiresReview, true);
  assert.equal(pairedNetExtensions(primary, primary), null);
  assert.equal(
    pairedNetExtensions(primary, { ...phone, total: "30.00" }),
    null,
  );
  assert.equal(
    pairedNetExtensions(
      {
        ...primary,
        receiptText: scan(net.replace("-2.00", "-1.00")).receiptText,
      },
      phone,
    ),
    null,
  );
}
{
  const menu =
    "Oak Cafe\nITEM QTY PRICE\nSteak 1 $12.00\nMedium\nSide Mods * Spicy\nSide Mods ADD - Sauce $1.00\nSubtotal $13.00\nTotal Taxes $1.30\nGrand Total $14.30";
  const bill = { ...scan(menu), billDate: day };
  const visual = {
    currency: "USD",
    total: 14.3,
    tax: 1.3,
    line_items: [
      { description: "Steak", amount: 12 },
      { description: "Side Mods ADD - Sauce", amount: 1 },
    ],
  };
  const result = reviewPrintedLedger(bill, bill.receiptText, visual);
  assert.deepEqual(
    result.items.map((i) => i.description),
    ["Steak - Medium", "Side Mods * Spicy * Side Mods ADD - Sauce"],
  );
  assert.equal(
    reviewPrintedLedger(
      bill,
      scan(menu.replace("Medium", "Mystery")).receiptText,
      visual,
    ),
    bill,
  );
}

// A repeated damaged digit is an estimate only, even with exact balancing.
{
  const source = [
    "Oak Cafe",
    "06/03/2024",
    "12345 BLUE TEA",
    "10.00/ 2 10.00 20.00",
    "12346 RED TEA",
    "5.00/ 1 5.00 5.00",
    "SUB TOTAL 25.00",
    "SALES TAX 2.00",
    "TOTAL SALE 87.00",
    "CASH 89.00",
    "CHANGE 2.00",
    "3 TOTAL UNITS",
  ].join("\n");
  const bill = scan(source);
  const visual = {
    ...v,
    total: 87,
    subtotal: 25,
    tax: 2,
    line_items: [
      { description: "BLUE TEA", quantity: 2, amount: 20 },
      { description: "RED TEA", quantity: 1, amount: 5 },
    ],
  };
  const read = (s: string) =>
    reviewVerifiedBasket(
      bill,
      scan(s).receiptText,
      scan(source + "\nEND").receiptText,
      visual,
    );
  const result = read(source);
  assert.equal(result.total, "27.00");
  assert.equal(result.localizedTotalNeedsReview, true);
  assert.equal(result.requiresReview, true);
  assert.equal(result.itemAmountsNeedReview, true);
  assert.equal(result.receiptText, bill.receiptText);
  assert.equal(read(source.replace("3 TOTAL UNITS", "4 TOTAL UNITS")), bill);
  assert.equal(read(source.replace("89.00", "88.00")), bill);
  const explicit = { ...bill, total: "87.00" };
  assert.equal(
    reviewVerifiedBasket(
      explicit,
      bill.receiptText,
      scan(source + "\nEND").receiptText,
      visual,
    ),
    explicit,
  );
}
{
  const text = [
    "Oak Cafe - #123 DATE",
    "06/03/2024",
    "001 123456 (001) T0 $ 5.00",
    "Apple Pie",
    "002 123457 (001) T1 $ 5.00",
    "Lemon Tea",
    "Subtotal $ 10.00",
    "Sales Tax (T1) $ 1.00",
  ].join("\n");
  const bill = { ...scan(text), billDate: day };
  const visual = { ...v, total: null };
  const read = (other: string) =>
    reviewVerifiedBasket(
      bill,
      bill.receiptText,
      scan(other).receiptText,
      visual,
    );
  const estimated = read("Receipt\n" + text);
  assert.equal(estimated.total, "11.00");
  assert.equal(estimated.requiresReview, true);
  assert.equal(estimated.localizedTotalNeedsReview, true);
  assert.equal(read(text), bill);
  assert.equal(read(text.replace("1.00", "2.00")), bill);
}

// An OCR table identifier is not a discount. A real credit still blocks repair.
{
  const text = [
    "River Kitchen",
    "Restaurant",
    "Table : T-05",
    "1 4.00",
    "Green Tea",
    "1 6.00",
    "Apple Pie",
    "Line : 2 Total : $10.00",
    "$10.00",
  ].join("\n");
  const bill = {
    ...scan(text),
    items: [{ description: "Table", amount: "-5.00" }],
  };
  const visual = {
    merchant_raw: "River Kitchen Restaurant",
    currency: "USD",
    total: 10,
    line_items: [
      { description: "Green Tea", amount: 4 },
      { description: "Apple Pie", amount: 6 },
    ],
  };
  const second = scan(text + "\nEnd").receiptText;
  const result = reviewVerifiedBasket(bill, bill.receiptText, second, visual);
  assert.equal(result.total, "10.00");
  assert.equal(result.requiresReview, true);
  const credit = {
    ...bill,
    items: [{ description: "Coupon", amount: "-5.00" }],
  };
  assert.equal(
    reviewVerifiedBasket(credit, bill.receiptText, second, visual),
    credit,
  );
  assert.equal(
    reviewVerifiedBasket(bill, bill.receiptText, second, {
      ...visual,
      line_items: visual.line_items.slice(0, 1),
    }),
    bill,
  );
}
{
  const text = "Oak Cafe\n1 Noodles 6.00\nx chili\nTotal 6.00";
  const bill = {
    ...scan(text),
    total: "6.00",
    items: [{ description: "Noodles", amount: "6.00" }],
  };
  const result = reviewRegisterFields(
    bill,
    bill.receiptText,
    scan(text + "\nEnd").receiptText,
  );
  assert.equal(result.items[0].description, "Noodles x chili");
  assert.equal(
    reviewRegisterFields(
      result,
      bill.receiptText,
      scan(text + "\nEnd").receiptText,
    ).items[0].description,
    "Noodles x chili",
  );
  assert.equal(
    reviewRegisterFields(
      bill,
      bill.receiptText,
      scan(text.replace("chili", "lime")).receiptText,
    ),
    bill,
  );
}

// Review-only optical recoveries must fail closed on contradictory evidence.
import {
  reviewCardRegister,
  reviewDenseRegister,
} from "../lib/receipt-verified-basket";
import { reviewedCalendarDay } from "../lib/local-receipt-ocr-envelope";
{
  const text =
    "Elm Market\n12 Main Road\nK1A 0B1\nHST: R123456789\n2024-06-03\nPRODUCT QTY PRICE AMOUNT\nMilk 1 3.00 3.00\nBread 1 2.00 2.00\nHST 13% 0.65\nTOTAL $ 5.65\nVISA ********1234\nInvoice # 123\nAuthorization # A12345";
  const card = { ...scan(text), billDate: day };
  const recovered = reviewCardRegister(card, card.receiptText!);
  assert.equal(recovered.total, "5.65");
  assert.equal(recovered.currency, "CAD");
  assert.equal(recovered.requiresReview, true);
  for (const bad of [
    text + "\nDECLINED",
    text.replace("0.65", "0.64"),
    text.replace("Authorization", "Reference"),
    text.replace("3.00", "-3.00"),
  ])
    assert.equal(
      reviewCardRegister(card, encodeLocalReceiptOcr({ text: bad })),
      card,
    );
  assert.equal(
    reviewCardRegister({ ...card, total: "6.00" }, card.receiptText!).total,
    "6.00",
  );
  const original = "06/18/2024",
    previous = "2024-06-18T00:00:00.000Z";
  const calendarReview = {
    original,
    day: "2024-06-15T00:00:00.000Z",
    fullConfidence: 0.95,
    cropConfidence: 0.98,
  };
  const calendar = (text: string, cropConfidence = 0.98) =>
    reviewedCalendarDay(
      encodeLocalReceiptOcr({
        text,
        calendarReview: { ...calendarReview, cropConfidence },
      }),
      previous,
    );
  assert.equal(calendar(original), calendarReview.day);
  assert.equal(calendar(original, 0.6), previous);
  assert.equal(calendar(original + " 06/19/2024"), previous);
  const denseReview = {
    merchant: "Oak",
    day,
    count: 30,
    items: Array.from({ length: 30 }, () => ({
      description: "Apples",
      cents: 100,
    })),
    subtotal: 3000,
    levy: 120,
    payable: 3120,
  };
  const dense = (overrides: Partial<typeof denseReview>) =>
    reviewDenseRegister(
      scan("Oak"),
      encodeLocalReceiptOcr({
        text: "Oak",
        denseReview: { ...denseReview, ...overrides },
      }),
    );
  assert.equal(dense({})?.items.length, 30);
  assert.equal(dense({})?.requiresReview, true);
  assert.equal(dense({ count: 31 }), null);
  assert.equal(dense({ payable: 3000 }), null);
  assert.equal(dense({ subtotal: 2900, payable: 3020 }), null);
}

// Independent device and server evidence must agree before bypassing vision.
import {
  pairedTenderRegister,
  pairedCashMenu,
  reviewHeaderAndGlyphs,
} from "../lib/receipt-verified-basket";
{
  const envelope = (text: string) => encodeLocalReceiptOcr({ text });
  const register = (rows: string) =>
    "River\nElm CA 90001\nST# 9 OP 3 TR# 1\n" +
    rows +
    "\nSUBTOTAL 5.00\nTAX 1 10.000 % 0.50\nTOTAL 5.50\nCARD TEND 5.50\nCHANGE DUE 0.00\n04/15/21 13:02:03\nITEMS SOLD 2\nriver.com/shop";
  const left = scan(register("Tea 123456789012\nRice 234567890123"));
  const phone = register("Tea 123456789012 2.00 X\nRice 234567890123 3.00 X");
  const recovered = pairedTenderRegister(left, envelope(phone));
  assert.equal(recovered?.total, "5.50");
  assert.deepEqual(
    recovered?.items.map((i) => i.description),
    ["Tea", "Rice"],
  );
  for (const conflict of [
    phone.replace("Tea", "Milk"),
    phone.replace("2.00 X", "2.01 X"),
    phone.replace("SOLD 2", "SOLD 3"),
    phone.replace("04/15", "04/16"),
    phone + "\nVOID",
  ])
    assert.equal(pairedTenderRegister(left, envelope(conflict)), null);
  const menu = (rows: string) =>
    "Harbor\nGarden Bistro\nTafel #8\n" +
    rows +
    "\nTotaal 5,00\nBtw laag 0,35\nContant 5,00\n11:20 18/04/22 1 Harbor\nDank Harbor";
  const euro = {
    ...scan(menu("1 x Tea 2,00\n1 x Rice 3,00")),
    currency: "EUR",
  };
  const bands = menu("1 x Tea\n2,00\n1 x Rice\n3,00");
  assert.equal(
    pairedCashMenu(euro, envelope(bands))?.merchantName,
    "Harbor Garden Bistro",
  );
  assert.equal(
    pairedCashMenu(euro, envelope(bands.replace("Rice", "Soup"))),
    null,
  );
  assert.equal(
    pairedCashMenu(euro, envelope(bands.replace("1 x Tea", "2 x Tea"))),
    null,
  );
  const header = "Blue\nHouse\nRiver Cafe\nBlue House North\n123 High Road";
  const venue = {
    ...scan(header),
    merchantName: "River Cafe Blue House North",
  };
  assert.equal(
    reviewHeaderAndGlyphs(venue, envelope(header)).merchantName,
    "River Cafe",
  );
  assert.equal(
    reviewHeaderAndGlyphs(
      venue,
      envelope(header.replace("Blue House North", "Different")),
    ),
    venue,
  );
}

// A repeated trade name can supply the part missing from a short logo.
{
  const text = "GARDEN\nBakery & coffee shop\nThe Garden Bakery Cofiee Shop";
  const short = { ...scan(text), merchantName: "GARDEN" };
  assert.equal(
    reviewHeaderAndGlyphs(short, short.receiptText!).merchantName,
    "The Garden Bakery & Coffee Shop",
  );
  assert.equal(
    reviewHeaderAndGlyphs(
      short,
      encodeLocalReceiptOcr({ text: text.replace("Cofiee", "Books") }),
    ),
    short,
  );
}
import { reviewVerifiedBasket as countedReview } from "../lib/receipt-verified-basket";
{
  const text =
    "Sunrise Garden\nRestaurant\n1 2.50\nFresh mango juice\n1 3.50\nGreen papaya salad\nLine : 2 Total : $6.00\n$6.00";
  const phone = encodeLocalReceiptOcr({ text: text + "\nThank you" });
  const p = scan(text);
  p.backupParser.confidence = 76;
  const visual = {
    merchant_raw: "Sunrise Garden Restaurant",
    currency: "USD",
    total: 6,
    line_items: [
      { description: "Fresh mango juice", amount: 2.5 },
      { description: "Green papaya salad", amount: 3.5 },
    ],
  };
  const recovered = countedReview(p, p.receiptText!, phone, visual);
  assert.equal(recovered.total, "6.00");
  assert.equal(recovered.requiresReview, true);
  assert.equal(recovered.itemAmountsNeedReview, true);
  assert.equal(countedReview(p, p.receiptText!, p.receiptText!, visual), p);
  assert.equal(
    countedReview(p, p.receiptText!, phone, { ...visual, total: 7 }),
    p,
  );
}

// A modifier without a price must never consume the next product's amount.
import { pairedStationMenu } from "../lib/receipt-verified-basket";
{
  const text =
    "Oak Kitchen\nStation 1\nMON 6/3/24 2:10pm\n1 Burger 3.00\nNo onions\nCheese 0.50\n1 Burger 3.00\nSub/Ttl 6.50\nTax 0.50\nTotal 7.00";
  const phone = text.replace("0.50", "0,50");
  const p = { ...scan(text), total: "7.00" };
  const result = pairedStationMenu(p, encodeLocalReceiptOcr({ text: phone }));
  assert.deepEqual(
    result?.items.map((i) => i.description),
    ["Burger", "Cheese", "Burger"],
  );
  assert.equal(result?.billDate, day);
  assert.equal(result?.requiresReview, true);
  assert.equal(
    pairedStationMenu(
      p,
      encodeLocalReceiptOcr({ text: phone.replace("0,50", "0,60") }),
    ),
    null,
  );
  const wrong = text.replace("MON", "SUN");
  assert.equal(
    pairedStationMenu(
      { ...p, receiptText: encodeLocalReceiptOcr({ text: wrong }) },
      encodeLocalReceiptOcr({ text: phone.replace("MON", "SUN") }),
    ),
    null,
  );
}

// A city beneath the street is weaker evidence than a corroborated logo.
{
  const raw = encodeLocalReceiptOcr({
    text: "GARDEN\na MARKET\nORCHARD\n123 Elm Rd.\nSpringfield, CA",
  });
  const phone = encodeLocalReceiptOcr({
    text: "Garden\nMarket\nOrchard\n123 Elm Rd.",
  });
  const p = { ...scan(""), merchantName: "Springfield, CA", total: "8.00" };
  const visual = { merchant_raw: "Orchard Garden Market", total: 8 };
  const located = encodeLocalReceiptOcr({
    text: "Garden\nMarket\nOrchard\n123 Elm Rd.\nSpringfield, CA",
  });
  const uncertain = reviewHeaderAndGlyphs(p, raw, located, {
    ...visual,
    merchant_raw: "Forest Garden Market",
  });
  assert.equal(uncertain.merchantName, null);
  assert.equal(uncertain.requiresReview, true);
  assert.equal(
    reviewHeaderAndGlyphs(p, raw, phone, visual).merchantName,
    visual.merchant_raw,
  );
  assert.equal(
    reviewHeaderAndGlyphs(p, raw, phone, {
      ...visual,
      merchant_raw: "Forest Garden Market",
    }),
    p,
  );
}
import { registerInkBox } from "../lib/receipt-heading.server";
{
  const lines = [
    "Store",
    "ST# 17",
    "111111111111",
    "222222222222",
    "ITEMS SOLD 2",
    "CUSTOMER COPY",
  ].map((text, i) => ({
    text,
    confidence: 0.98,
    box: [0.26, 0.2 + i * 0.12, 0.72, 0.23 + i * 0.12],
  }));
  const source = (opticalLines: typeof lines) =>
    encodeLocalReceiptOcr({ text: "Store", opticalLines });
  assert.ok(registerInkBox(source(lines), 1600, 2400));
  assert.equal(registerInkBox(source(lines.slice(0, -1)), 1600, 2400), null);
  assert.equal(registerInkBox(source(lines), 400, 600), null);
}

// Keep ambiguous grocery typography review-only and require both prices.
{
  const raw =
    "Market\nBREAO 123456789012 F 2.30 A\nSUBTOTAL 2.30\n# ITEMS SOLD 1";
  const p = {
    ...scan(raw),
    total: "2.30",
    requiresReview: true,
    items: [{ description: "BREAO", amount: "2.30" }],
  };
  const phone = (text: string) => encodeLocalReceiptOcr({ text });
  const result = reviewHeaderAndGlyphs(
    p,
    p.receiptText!,
    phone(raw + "\nThank you"),
  );
  assert.equal(result.items[0].description, "BREAD");
  assert.equal(result.requiresReview, true);
  assert.equal(result.receiptText, p.receiptText);
  assert.equal(
    reviewHeaderAndGlyphs(
      p,
      p.receiptText!,
      phone(raw.replace("2.30", "2.40")),
    ),
    p,
  );
  assert.equal(
    reviewHeaderAndGlyphs(
      p,
      p.receiptText!,
      phone(raw.replace("123456789012", "223456789012")),
    ),
    p,
  );
}



// Cross-read routes must reject inconsistent tax, quantity or price evidence.
import {
  pairedBarcodeTaxes,
  pairedEuroTable,
} from "../lib/receipt-verified-basket";
{
  const raw =
    "GREEN MARKET\nST# 8 TR# 1\nMILK 123456789012 1.00 A\nBREAD 222222222222 2.00 B\nSUBTOTAL 3.00\nTAX 1 5.000 % 0.05\nTAX 2 10.000 % 0.20\nTOTAL 3.25\nVISA TEND 3.25\nCHANGE DUE 0.00\n# ITEMS SOLD 2\n06/03/24";
  const p = { ...scan(raw), total: "3.25", billDate: day };
  const phone = (text: string) =>
    encodeLocalReceiptOcr({ text: text + "\nThank you" });
  assert.equal(pairedBarcodeTaxes(p, phone(raw))?.items.length, 4);
  for (const bad of [
    raw.replace("0.20", "0.21"),
    raw.replace("SOLD 2", "SOLD 1"),
    raw.replace("BREAD", "BERRY"),
    raw.replace("222222222222", "222222222221"),
  ])
    assert.equal(pairedBarcodeTaxes(p, phone(bad)), null);
  const table =
    "Restaurant\nForest\n*****\nvom 18. 6. 2024\nTisch 2\nTea 2,00 €\nCake 3,00 €\nTotal 5,00 €\nNettoumsatz 4,50 €\ninkl. MwSt\nenth. MwSt 10% 0,50 €\nBar 5,00 €";
  const bands =
    "vom 18.6.2024\nTisch 2\n2,00 €\nTea\n3,00 €\nCake\nTotal\n5,00 €\n5,00 €\nBar";
  const euro = { ...scan(table), total: "5.00", currency: "EUR" };
  assert.equal(
    pairedEuroTable(euro, phone(bands))?.merchantName,
    "Restaurant Forest",
  );
  assert.equal(
    pairedEuroTable(euro, phone(bands.replace("3,00", "4,00"))),
    null,
  );
  assert.equal(
    pairedEuroTable(euro, phone(bands.replace("18.6", "19.6"))),
    null,
  );
}



// A net tax recap must never replace a printed gross extension.
import { pairedInclusiveProduct } from "../lib/receipt-verified-basket";
{
  const text =
    "Oak Supply\n28/06/2024\nItem Qty S/Price Amount Tax\n510 1 10.60 10.60 SR\nGarden Soil\nTotal Qty: 1 10.60\nTotal Sales (Excluding GST) : 10.00\nDiscount : 0.00\nTotal GST : 0.60\nRounding : 0.00\nTotal Sales (Inclusive of GST) : 10.60\nCASH : 10.60\nChange : 0.00";
  const p = {
    ...scan(text),
    billDate: "2024-06-28T00:00:00.000Z",
    currency: "MYR",
    merchantName: "Oak Supply",
    total: "10.60",
    discount: "0.00",
    rounding: "0.00",
  };
  const phone = (value: string) =>
    encodeLocalReceiptOcr({ text: value + "\nThank you" });
  assert.deepEqual(pairedInclusiveProduct(p, phone(text))?.items, [
    { description: "Garden Soil", amount: "10.60" },
  ]);
  assert.equal(
    pairedInclusiveProduct(
      p,
      phone(text.replace("0.60\nRounding", "0.50\nRounding")),
    ),
    null,
  );
  assert.equal(
    pairedInclusiveProduct({ ...p, discount: "1.00" }, phone(text)),
    null,
  );
}



// A tax on the subtotal plus service must agree on both reads.
import { pairedServiceTax } from "../lib/receipt-verified-basket";
{
  const text =
    "Oak Cafe\nSingapore 123456\n03/06/2024\nTable 4 Pax: 1\nTea 4.00\nRice 6.00\nSUBTTL 10.00\n10% SVC CHG 1.00\n9% GST 0.99\nTOTAL 11.99\nVISA 11.99";
  const p = { ...scan(text), currency: "SGD", billDate: day, total: "11.99" };
  const other = text.replace("Tea 4.00", "1 4.00\nTea");
  const phone = (text: string) => encodeLocalReceiptOcr({ text });
  assert.equal(pairedServiceTax(p, phone(other))?.items.length, 4);
  for (const bad of [
    other.replace("9%", "8%"),
    other.replace("Rice", "Soup"),
    other.replace("6.00", "5.00"),
    other + "\nVOID",
  ])
    assert.equal(pairedServiceTax(p, phone(bad)), null);
}

// URL evidence can corroborate a sign, never identify it alone.
{
  const merchantName = "Authentic Coastal Cuisine",
    original = "www.marigoldl.com.uk";
  const readings = [1, 2, 3].map(() => ({
    text: "www.marigoldi.com.uk",
    confidence: 0.91,
  }));
  const raw = () =>
    encodeLocalReceiptOcr({
      text: merchantName + "\n" + original,
      domainReview: { original, readings },
    });
  const phone = encodeLocalReceiptOcr({ text: original });
  const p = { ...scan(""), merchantName, total: "8.00" };
  const visual = { merchant_raw: "Marigldi " + merchantName, total: 8 };
  const pick = () => reviewHeaderAndGlyphs(p, raw(), phone, visual);
  assert.equal(pick().merchantName, "Marigoldi");
  assert.equal(pick().requiresReview, true);
  visual.total = 9;
  assert.equal(pick().merchantName, merchantName);
  visual.total = 8;
  readings[0].confidence = 0.4;
  assert.equal(pick().merchantName, merchantName);
  readings[0] = { text: original, confidence: 0.92 };
  assert.equal(pick().merchantName, merchantName);
}
// Both labels and prices matter. Do not alter product codes.
{
  const p = {
    ...scan(""),
    items: [{ description: "Go1den Apple", amount: "3.00" }],
  };
  const pick = (other: string) =>
    reviewHeaderAndGlyphs(
      p,
      encodeLocalReceiptOcr({ text: "Go1den Apple 1 $3.00" }),
      encodeLocalReceiptOcr({ text: other }),
    ).items[0].description;
  assert.equal(pick("Golden Apple 1 $3.00"), "Golden Apple");
  for (const bad of [
    "Golden Apple 1 $4.00",
    "Golden Apple 2 $3.00",
    "Golden Apple 1 $3.00\nTea 1 $3.00",
    "Gold Apple 1 $3.00",
  ])
    assert.equal(pick(bad), "Go1den Apple");
}
// Ignore surrounding packaging only with two complete, agreeing menus.
{
  const text =
    "Paper products\nSun Cafe\nBlock 21, Hill Road\nUnit 9\nSingapore 123456\nTel: 555\nDate: 2025/01/20 12:10:40\nServer: R\n1 X\nGreen Tea $2.00\nCake $4.00\nGrand Total $6.00\nGST";
  const p = {
    ...scan(""),
    receiptText: encodeLocalReceiptOcr({ text }),
    billDate: "2025-01-20T00:00:00.000Z",
    currency: "SGD",
    total: "6.00",
    tax: null,
    serviceCharge: null,
  };
  const pick = (other: string) =>
    menuRoute(p, encodeLocalReceiptOcr({ text: other }));
  assert.equal(pick(text.replace("Cake", "Ca ke"))?.merchantName, "Sun Cafe");
  for (const bad of [
    text.replace("Cake", "Milk"),
    text.replace("4.00", "5.00"),
    text.replace("Sun", "Moon"),
    text + "\nVOID",
    text.replace("/20", "/21"),
  ])
    assert.equal(pick(bad), null);
}
// A dark logo can sit beside the heading. Never select an item below the address.
{
  const header = [
    opticalCell("ORCHARD", 0.2, 0.39),
    opticalCell("GARDEN", 0.45, 0.31),
    opticalCell("MARKET", 0.45, 0.37),
  ];
  const locate = (y: number) =>
    missingHeadingBox(
      encodeLocalReceiptOcr({
        text: "Market",
        opticalLines: [...header, opticalCell("12 Elm Dr.", 0.32, y)],
      }),
      350,
      450,
    );
  assert.ok(locate(0.45));
  assert.equal(locate(0.21), null);
}
// Recover a clipped initial and plural only with both priced and suffix evidence.
{
  const p = {
    ...scan(""),
    items: [{ description: "nat'l packing", amount: "4.00" }],
  };
  const pick = (price: string, tail: string) =>
    reviewHeaderAndGlyphs(
      p,
      encodeLocalReceiptOcr({
        text: "001 1 (1) T1 $" + price + "\nmat Is packing\nSales Tax 0.10",
      }),
      encodeLocalReceiptOcr({ text: tail }),
    ).items[0].description;
  assert.equal(pick("4.00", "at'ls packing"), "mat'ls packing");
  assert.equal(pick("4.01", "at'ls packing"), "nat'l packing");
  assert.equal(pick("4.00", "at'ls shipping"), "nat'l packing");
}
// A conflicting visual total must not erase independently supported names.
{
  const p = { ...scan(""), merchantName: null, total: "9.00" };
  const raw = encodeLocalReceiptOcr({ text: "Coastal Garden\n7 Pine Avenue" });
  const pick = (street: string, name = "Coastal Garden") =>
    reviewHeaderAndGlyphs(
      p,
      raw,
      encodeLocalReceiptOcr({ text: "Coastal Gorden\n" + street }),
      { merchant_raw: name, total: 99 },
    );
  const result = pick("7 Pine Avenue");
  assert.equal(result.merchantName, "Coastal Garden");
  assert.equal(result.total, "9.00");
  assert.equal(result.requiresReview, true);
  assert.equal(pick("8 Pine Avenue").merchantName, null);
  assert.equal(pick("7 Pine Avenue", "Elsewhere").merchantName, null);
}
console.log("Cross-read receipt checks passed");
