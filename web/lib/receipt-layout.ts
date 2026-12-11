import { tripBreakdown } from "./receipt-trip-breakdown";
import { weightTableFromBlocks } from "./receipt-weight-columns";
import { priceAboveDescription, priceBeforeQuantityTable, inclusivePriceTable, quantityAmountTable, restaurantRateTable, taggedGrossBasket, wrappedServiceTable, unitPriceAmountTable, rateTableWithCharges } from "./receipt-extended-price-tables";
import { terminalChargeSummary, recoverDamagedPriceColumns, countedBalanceDue, printedMeterCharge, printedPumpSale, printedUnitExtensions, tippedCardSale } from "./receipt-unit-extensions";
import {
  approvedTaxiFare,
  issuedGiftCard,
  taxiTerminalSale,
  skuVatSale,
  catalogCashBasket,
  taggedInventorySale,
  barcodeExtensions,
} from "./receipt-priced-goods";
import {
  registerBasket,
  cardCounterBasket,
  wrappedSkuBasket,
  numberedProductBasket,
  detachedTaxMenu,
  indentedMenuBasket,
  menuColumnBasket,
  vatInclusiveMenu,
  weighedDepartmentSale,
} from "./receipt-menu-columns";
import { extendedCash } from "./receipt-register-review";
import { wrappedExtendedTable, wrappedQuantityTable } from "./receipt-wrapped-table";
import {
  australianRegisterDate,
  suggestedUSPurchaseDate,
  weekdayPurchaseDate,
} from "./receipt-date-evidence";
import {
  classPricedRegister,
  upcRegister,
  countedCashTable,
  countedTaxClassTable,
  countedServiceTable,
  countedRestaurantTable,
} from "./receipt-counted-table";
import { readMerchantHeading } from "./receipt-merchant-heading";
import { readPrintedBundle } from "../../shared/receipt-printed-bundle";
import {
  stackedSummary,
  separateExtensions,
  quantityWithPercentCharges,
  inclusiveExtensions,
  explainedUnitPrices,
} from "./receipt-word-table";
import {
  groupedSale,
  grossSettlement,
  extendedSale,
} from "./receipt-layout-sections";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  features,
  key,
  meta,
  score,
  total,
  linkedRows,
} from "./receipt-layout-features";
import { layoutWeights as w } from "./receipt-layout-weights";
import {
  readReceiptOpticalEvidence,
  readLocalReceiptOcrText,
} from "./local-receipt-ocr-envelope";
import { balanced, eligible, sum, amount } from "./receipt-checked-layout";
import { money } from "./receipt-balanced-columns";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import {
  editableReceiptItems,
  receiptNonMerchantText,
} from "../../shared/split-bill-experience";

const excluded =
  /\b(?:discount|coupon|refund|return|void|deposit|optional|suggested|cashback|split tender|credit note|quote|estimate|included|inclusive|rounding)\b|[-−]\s*[$£€]?\d+[.,]\d\d|\d[.,]\d\d\s*-\s*$/im;
const sub = /^sub[ -]?t[o0]ta[lI|](?:\s*\(\d+ items?\))?$/i;
const tax =
  /^(?:sales |state |local )?(?:tax|gst|vat|hst)(?:\s+\d+(?:\.\d+)?%)?$/i;
const fee = /^service (?:charge|fee)(?:\s+\d+(?:\.\d+)?%)?$/i;

// A rank is a preference among readings, never permission to save.
// Only complete baskets ending at a printed total can compete.
function basket(
  p: Bill,
  rows: ReturnType<typeof features>,
  pay: number,
  tenderEvidence = false,
) {
  if (rows.some((r) => /^(?:[$£€₱]|RM)?\s*\d+[.,]\d\d$/.test(r.text))) return;
  const priced = rows.filter((r) => r.price);
  const end = priced.findIndex((r) => total.test(r.label) && r.price === pay);
  if (end < 1 || priced.some((r) => total.test(r.label) && r.price !== pay))
    return;
  let taxes = 0,
    service = 0,
    subtotal = 0,
    summary = false,
    quality = 0;
  const items: Bill["items"] = [];
  for (const r of priced.slice(0, end)) {
    if (sub.test(r.label)) {
      const count = r.label.match(/(\d+) items?/i);
      if (summary || (count && Number(count[1]) !== items.length)) return;
      subtotal = r.price;
      summary = true;
      continue;
    }
    if (tax.test(r.label)) {
      if (taxes) return;
      taxes = r.price;
      summary = true;
      continue;
    }
    if (fee.test(r.label)) {
      if (service) return;
      service = r.price;
      summary = true;
      continue;
    }
    if (
      summary ||
      meta.test(r.label) ||
      !/[\p{L}]{2}/u.test(r.label) ||
      /\d[.,]\d\d|\b(?:amount|due|paid|card|tip|qty|auth|chk)\b/i.test(r.label)
    )
      return;
    const rank = score(r.f, w.item);
    if (rank < 0.045) return;
    quality += rank;
    items.push({ description: r.label, amount: money(r.price) });
  }
  if (!subtotal && items.length < 2 && !tenderEvidence) return;
  if (
    !items.length ||
    items.length > 100 ||
    (quality / items.length < 0.19 &&
      !(tenderEvidence && (taxes > 0 || subtotal > 0))) ||
    (subtotal && subtotal !== sum(items))
  )
    return;
  if (
    priced
      .slice(end + 1)
      .some(
        (r) =>
          !(
            /^(?:btw laag|btw hoog|cash|change|paid|payment|visa|mastercard|credit(?:card)?|debit(?:card)?|card|tender)\b/i.test(
              r.label,
            ) || total.test(r.label)
          ),
      )
  )
    return;
  return balanced(p, items, pay, { tax: taxes, fee: service });
}
function reconstruct(p: Bill): Bill {
  if (!p.requiresReview || p.currency === "MIXED") return p;
  const text = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (!eligible(p, text) || classifyUnsettledPurchaseDocument(text)) return p;
  const boxes = readReceiptOpticalEvidence(p.receiptText);
  if (boxes.length < 3 || boxes.length > 180) return p;
  const dutch =
    p.currency === "EUR" &&
    /\bTotaal\b/i.test(text) &&
    /\bBTW\b/i.test(text) &&
    text.includes("€");
  const view = dutch
    ? boxes.map((b) => ({
        ...b,
        text: b.text
          .replace(/^Totaal\b/i, "Total")
          .replace(/(^|\s)e(?=\d+,\d\d$)/i, "$1€"),
      }))
    : boxes;
  const rows = features(view);
  const ranked = rows
    .slice(0, 10)
    .map((r) => ({ ...r, rank: score(r.f, w.merchant) }))
    .sort((a, b) => b.rank - a.rank);
  const current = p.merchantName ?? "";
  const top = ranked[0];
  let out = p;
  // A Canadian postal digit is frequently read as O. Only use this
  // correction with province, HST and a dollar sign, on a default currency.
  if (
    p.currencySource === "user_default" &&
    /\bHST\b/i.test(text) &&
    text.includes("$") &&
    /\b(?:ON|NB|NL|NS|PE) [A-Z]\d[A-Z] [O0-9][A-Z][O0-9]\b/i.test(text) &&
    !/\b(?:USD|EUR|GBP|AUD|NZD|SGD|PHP)\b/i.test(text)
  )
    out = {
      ...out,
      currency: "CAD",
      currencySource: "receipt_location",
      confidence: Math.min(45, p.confidence),
    };
  // A month written in words next to the sale time is unambiguous.
  // Leave conflicting dates and return/expiry deadlines alone.
  const dates = [
    ...text.matchAll(
      /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[/ -](\d{1,2})[/ -](20\d\d)\s+\d{1,2}:\d\d\b/gim,
    ),
  ];
  if (
    !p.billDate &&
    dates.length === 1 &&
    !/\b(?:expires?|expiry|return|valid until|due date)\b|\b\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}\b/i.test(
      text,
    )
  ) {
    const [, m, d, y] = dates[0],
      month =
        "janfebmaraprmayjunjulaugsepoctnovdec".indexOf(m.toLowerCase()) / 3;
    const date = new Date(Date.UTC(+y, month, +d));
    if (
      date.getUTCDate() === +d &&
      date.getUTCMonth() === month &&
      date.getTime() <= Date.now() + 86400000
    )
      out = {
        ...out,
        billDate: date.toISOString(),
        confidence: Math.min(45, p.confidence),
      };
  }
  // Reject a generic business type or a street address as the name
  // when the preceding header is a plausible, independently ranked sign.
  const generic = /^(?:restaurant|cafe|bar|hotel|bakery|supermarket)$/i;
  const street =
    /\b\p{L}*(?:straat|strasse|gasse|weg|road|street|avenue)\.?\s+\d+$/iu;
  const first = rows[0];
  if (
    first &&
    rows[1] &&
    key(rows[1].text) === key(current) &&
    (generic.test(current) || street.test(current)) &&
    !meta.test(first.text) &&
    !generic.test(first.text) &&
    /^[\p{L}][\p{L} '&.-]{3,50}$/u.test(first.text) &&
    !receiptNonMerchantText(first.text, text) &&
    score(first.f, w.merchant) > 0.18
  ) {
    out = {
      ...out,
      merchantName: first.text,
      confidence: Math.min(45, p.confidence),
    };
  }
  // A card verification message cannot be the merchant. Use a single
  // explicitly advertised business page only when its words are legible.
  if (/^(?:no )?cardholder verification(?: required)?$/i.test(current)) {
    const pages = [
      ...text.matchAll(
        /(?:like|follow) us on facebook (?:at )?(?:www\.)?facebook\.com\/\s*([A-Za-z]{6,60})\s*$/gim,
      ),
    ];
    const name =
      pages.length === 1 ? pages[0][1].replace(/([a-z])([A-Z])/g, "$1 $2") : "";
    out = {
      ...out,
      merchantName:
        /\b(?:cafe|restaurant|market|shop|bakery|hotel|store|grill)\b/i.test(
          name,
        )
          ? name
          : null,
      confidence: Math.min(35, p.confidence),
    };
  }
  if (
    generic.test(current) &&
    first &&
    key(first.text) === key(current) &&
    rows[1] &&
    /^[\p{L}][\p{L} &'-]{3,45}$/u.test(rows[1].text) &&
    !meta.test(rows[1].text) &&
    /\b(?:tel|street|road|avenue|passeig|address)\b/i.test(
      rows[2]?.text ?? "",
    ) &&
    !receiptNonMerchantText(rows[1].text, text)
  ) {
    out = {
      ...out,
      merchantName: rows[1].text,
      confidence: Math.min(40, p.confidence),
    };
  }
  // A printed web domain can independently confirm a short storefront
  // heading. Do not turn the web address itself into a merchant.
  const domains = [
    ...text.matchAll(
      /\b(?:www\.)?([a-z0-9-]{4,})\.(?:com|net|org|ph|co\.uk)\b/gi,
    ),
  ].map((m) => key(m[1]));
  const heads = rows
    .slice(0, 6)
    .filter(
      (r) => !r.price && !meta.test(r.text) && domains.includes(key(r.text)),
    );
  if (
    heads.length === 1 &&
    (!current || /www|https|@|tripadvisor|yelp/i.test(current))
  ) {
    out = {
      ...out,
      merchantName: heads[0].text,
      confidence: Math.min(45, p.confidence),
    };
  }
  if (
    out.merchantName === p.merchantName &&
    top &&
    top.rank > 0.32 &&
    top.rank - (ranked[1]?.rank ?? 0) > 0.12 &&
    !top.price &&
    top.text.length <= 72 &&
    /\p{L}{3}/u.test(top.text) &&
    !meta.test(top.text) &&
    !/[>@]|\d{5}/.test(top.text) &&
    !receiptNonMerchantText(top.text, text) &&
    key(current) !== key(top.text) &&
    (!current ||
      meta.test(current) ||
      receiptNonMerchantText(current, text) ||
      /[@]|^\d+\s|\b(?:discretionary|thank|visit|www|tripadvisor|yelp)\b/i.test(
        current,
      ))
  ) {
    out = {
      ...out,
      merchantName: top.text,
      confidence: Math.min(45, p.confidence),
    };
  }
  if (p.currency === "MIXED") return out;
  if (
    new Set(
      rows.filter((r) => total.test(r.label) && r.price).map((r) => r.price),
    ).size > 1
  )
    return out;
  // Some terminals print a second subtotal after tax and then repeat
  // that value immediately above a suggested gratuity table. Require
  // all three amounts and never include suggested tips in the purchase.
  // Tax-inclusive registers can repeat the gross subtotal as payment.
  // Require the exact inclusive tax calculation and a second gross amount.
  const priced = rows.filter((r) => r.price);
  const last = priced.at(-1),
    gross = priced.at(-2);
  const rate = last?.label.match(/^(\d+(?:\.\d+)?)% (?:HST|GST|VAT)$/i);
  if (
    !p.checkedLayout &&
    !excluded.test(text) &&
    !p.tax &&
    !p.tip &&
    !p.rounding &&
    last &&
    gross &&
    rate &&
    sub.test(gross.label) &&
    Math.round((gross.price * Number(rate[1])) / (100 + Number(rate[1]))) ===
      last.price &&
    /^paid\s*:?\s*$/im.test(text) &&
    boxes.filter((b) => b.text.includes(money(gross.price))).length >= 2 &&
    !rows.some((r) => total.test(r.label) && r.price && r.price !== gross.price)
  ) {
    const result = basket(
      out,
      [...priced.slice(0, -1), { ...gross, label: "Total" }],
      gross.price,
    );
    if (result) return result;
  }
  const tipStart = rows.findIndex((r) => /^suggested gratuity$/i.test(r.text));
  if (
    !p.checkedLayout &&
    !p.tip &&
    !p.rounding &&
    tipStart >= 4 &&
    !excluded.test(
      rows
        .slice(0, tipStart)
        .map((r) => r.text)
        .join("\n"),
    )
  ) {
    const sale = rows.slice(0, tipStart).filter((r) => r.price);
    const [before, vat, after, pay] = sale.slice(-4);
    if (
      before &&
      sub.test(before.label) &&
      tax.test(vat.label) &&
      sub.test(after.label) &&
      /tot\s*al$/i.test(pay.label) &&
      before.price + vat.price === after.price &&
      after.price === pay.price &&
      !rows
        .slice(tipStart)
        .some((r) => total.test(r.label) && r.price !== pay.price)
    ) {
      const recovered = basket(
        out,
        [...sale.slice(0, -2), { ...pay, label: "Total" }],
        pay.price,
      );
      if (recovered) return recovered;
    }
  }
  if (
    p.checkedLayout ||
    p.currency === "MIXED" ||
    excluded.test(text) ||
    editableReceiptItems(p).length ||
    p.tip ||
    p.rounding
  )
    return out;
  const section =
    groupedSale(out, rows) ??
    grossSettlement(out, rows) ??
    extendedSale(out, text);
  if (section) return section;
  // Join separated total and price boxes only when a complete, unique
  // basket corroborates the pairing across plausible image skew.
  const variants = [
    rows,
    linkedRows(view, w.link),
    ...[-0.04, 0.04, -0.08, 0.08, -0.12, 0.12].map((s) => features(view, s)),
  ];
  const totals = new Set(
    rows.filter((r) => r.price && total.test(r.label)).map((r) => r.price),
  );
  if (!totals.size && p.total) totals.add(amount(p.total));
  if (!totals.size)
    for (const variant of variants)
      for (const r of variant)
        if (r.price && total.test(r.label)) totals.add(r.price);
  if (totals.size !== 1) return out;
  const pay = [...totals][0];
  if (p.total && amount(p.total) !== pay) return out;
  const choices = new Map<string, Bill>();
  for (const variant of variants) {
    // A VAT registration number is not a tax amount. Only disregard
    // an inferred integer tax matching its final group when there is no
    // printed tax charge and the entire basket explains the payable.
    const vatId = text.match(/^VAT (?:Number|No\.?)\s*:?\s*[\d ]+ (\d+)\s*$/im);
    const spurious =
      out.tax &&
      vatId &&
      Number(out.tax) === Number(vatId[1]) &&
      !text.includes(out.tax) &&
      !variant.some((r) => tax.test(r.label) && r.price);
    const q = basket(spurious ? { ...out, tax: null } : out, variant, pay);
    if (q) choices.set(JSON.stringify([q.items, q.tax, q.serviceCharge]), q);
    if (choices.size > 1) return out;
  }
  // checkedLayout=suggestion allows the existing hash-verified direct
  // visual route, without counting the device as an independent witness.
  return choices.values().next().value ?? out;
}

// Reuse a complete optical transcription as the input to the existing
// consent-gated visual path. This never marks the receipt reliable.
export function supportsDirectReview(p: Bill) {
  if (
    p.checkedLayout ||
    !p.requiresReview ||
    !p.total ||
    !p.billDate ||
    !p.merchantName ||
    !p.currency ||
    p.currency === "MIXED" ||
    p.tip ||
    p.rounding
  )
    return false;
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (
    !eligible(p, t) ||
    excluded.test(t) ||
    classifyUnsettledPurchaseDocument(t)
  )
    return false;
  const rows = features(readReceiptOpticalEvidence(p.receiptText));
  const pay = amount(p.total),
    totals = rows.filter((r) => total.test(r.label));
  if (!pay || !totals.length || totals.some((r) => r.price !== pay))
    return false;
  const items = editableReceiptItems(p);
  if (
    items.length < 2 ||
    items.length > 100 ||
    items.reduce((n, i) => n + amount(i.amount ?? ""), 0) !== pay
  )
    return false;
  const available = rows.filter(
    (r) => r.price && !total.test(r.label) && !sub.test(r.label),
  );
  for (const item of items) {
    const i = available.findIndex(
      (r) =>
        r.price === amount(item.amount ?? "") &&
        key(r.label) === key(item.description) &&
        (!meta.test(r.label) || tax.test(r.label) || fee.test(r.label)),
    );
    if (i < 0) return false;
    available.splice(i, 1);
  }
  return available.every((r) =>
    /^(cash|change|paid|payment|visa|mastercard|credit(?:card)?|debit(?:card)?|card|tender)\b/i.test(
      r.label,
    ),
  );
}

// A legible printed payable remains useful even when the basket is incomplete.
// Keep it editable, never use it as proof of the missing item allocations.
/** Geometric rows come from the same recognition pass as the raw lines.
 * Accept them only when the printed payable and every charge reconcile. */
export function recoverWordRows(
  p: Bill,
  words: Parameters<typeof features>[0],
): Bill {
  const text = readLocalReceiptOcrText(p.receiptText) ?? "";
  const noCashRefundFooter = /\nno cash refund\s*$/i;
  const hasPolicyFooter = noCashRefundFooter.test(text);
  const transactionText = text
    .replace(/^keep receipt for refund\/exchange,?$/gim, "")
    .replace(noCashRefundFooter, "");
  if (
    !words.length ||
    !p.requiresReview ||
    !eligible(p, transactionText) ||
    p.currency === "MIXED" ||
    p.rounding ||
    /\b(?:declined|cancelled|unpaid|partial payment|void|refund issued)\b/i.test(
      text,
    )
  )
    return p;
  // Geometry may reorder tokens, but cannot introduce a new printed price.
  const originalBoxes = readReceiptOpticalEvidence(p.receiptText);
  const tokens = (boxes: typeof words) =>
    boxes
      // Word and line recognizers sometimes disagree on the decorative
      // border around a standalone thank-you footer. Keep signs in all
      // monetary, product and identifier rows significant.
      .flatMap((box) => box.text.normalize("NFC").trim()
        .replace(/^-*\s*(thanks? you)\s*-*$/i, "$1").split(/\s+/))
      .sort()
      .join("\n");
  if (tokens(words) !== tokens(originalBoxes)) return p;
  const documentState = classifyUnsettledPurchaseDocument(text);
  if (hasPolicyFooter) {
    if (documentState || p.checkedLayout) return p;
    return quantityAmountTable(p, words.map(row => row.text.trim())) ?? p;
  }
  if (documentState) {
    if (documentState !== "unverified_invoice") return p;
    const rows = words.map(row => row.text.trim());
    return approvedTaxiFare(p, rows) ?? terminalChargeSummary(p, rows) ?? p;
  }
  if (!p.checkedLayout) {
    const rows = words.map((row) => row.text.trim());
    const sale =
      tripBreakdown(p, rows) ??
      catalogCashBasket(p, rows) ??
      taggedInventorySale(p, rows) ??
      weightTableFromBlocks(p, originalBoxes, rows) ??
      terminalChargeSummary(p, rows) ??
      countedBalanceDue(p, rows) ??
      recoverDamagedPriceColumns(p, rows) ??
      rateTableWithCharges(p, rows.join("\n"), true) ??
      wrappedExtendedTable(p, rows) ??
      priceAboveDescription(p, rows) ??
      priceBeforeQuantityTable(p, rows) ??
      extendedCash(p, rows.join("\n")) ??
      unitPriceAmountTable(p, rows) ??
      wrappedServiceTable(p, rows) ??
      taggedGrossBasket(p, rows) ??
      restaurantRateTable(p, rows) ??
      inclusivePriceTable(p, rows) ??
      quantityAmountTable(p, rows) ??
      printedUnitExtensions(p, rows) ?? tippedCardSale(p, rows) ?? printedPumpSale(p, rows) ?? printedMeterCharge(p, rows) ??
      approvedTaxiFare(p, rows) ??
      taxiTerminalSale(p, rows) ??
      skuVatSale(p, rows) ??
      issuedGiftCard(p, rows) ??
      barcodeExtensions(p, rows);
    if (sale) return sale;
  }
  if (p.currency === "USD" && !p.billDate && !p.disputedSaleDate) {
    const rows = words.map((row) => row.text.trim());
    const stamps = rows.filter((row) =>
      /^\d{2}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/.test(row),
    );
    if (
      stamps.length === 2 &&
      stamps[0] === stamps[1] &&
      rows.some((row) => /^\**customer copy\**$/i.test(row)) &&
      rows.some((row) => /^ST#\s*\d+.*\bTR#\s*\d+/i.test(row))
    ) {
      const date = suggestedUSPurchaseDate(rows.join("\n"), true);
      if (date) p = { ...p, billDate: date };
    }
  }
  if (p.checkedLayout === "suggestion") {
    const textRows = words.map((r) => r.text.trim());
    const enriched = cardCounterBasket(p, textRows);
    // A second layout interpretation can expand a printed qualifier only
    // when the item order, every price and the payable already agree.
    if (
      enriched &&
      enriched.total === p.total &&
      enriched.items.length === p.items.length + 1 &&
      p.items.every(
        (item, i) =>
          item.amount === enriched.items[i].amount &&
          (item.description === enriched.items[i].description ||
            enriched.items[i].description.startsWith(item.description + " ")),
      )
    ) {
      return {
        ...enriched,
        merchantName:
          readMerchantHeading(p.merchantName, words) ?? p.merchantName,
      };
    }
  }
  if (p.checkedLayout && !/^we\s?lcome to /i.test(p.merchantName ?? ""))
    return p;
  const heading = readMerchantHeading(p.merchantName, words);
  if (heading && heading !== p.merchantName)
    p = { ...p, merchantName: heading };
  if (p.checkedLayout) return p;
  // A currency mark can be on either side of the amount. The printed
  // decimal separator may be separated from cents by a narrow space.
  const normalized = words.map((word) => ({
    ...word,
    text: word.text
      .replace(/(\d[.,])\s+(\d{2})(?=\s*(?:[$£€₱]|$))/g, "$1$2")
      .replace(/(\d[.,]\d{2})\s*[$£€₱]$/, "$1")
      .replace(/\s([.,]\d{2})$/, " 0$1"),
  }));
  const texts = normalized.map((row) => row.text.trim());
  if (!p.billDate && p.currency === "AUD" && !p.disputedSaleDate) {
    const stamp = australianRegisterDate(texts.join("\n"));
    if (stamp) p = { ...p, billDate: stamp + "T00:00:00.000Z" };
  }
  // Suggested tips can follow a finalized balance. Other adjustments require
  // their own accounting proof before this family of layouts can be used.
  const adjustmentPattern =
    /\b(?:discount|coupon|refund|return|void|deposit|cashback|credit note|rounding|split tender)\b|[-−]\s*[$£€₱]?\d+[.,]\d{2}|\d[.,]\d{2}\s*-\s*$/im;
  const adjusted = adjustmentPattern.test(text);
  // A signed cash tender is common on numbered registers. Restrict this
  // exception to that exact tender row. Negatives anywhere else still block.
  const numbered =
    !adjustmentPattern.test(
      texts.filter((line) => !/^cash\s+-\d+[.]\d{2}$/i.test(line)).join("\n"),
    ) && numberedProductBasket(p, texts);
  if (numbered) return numbered;
  // Return-policy boilerplate can follow a finalized sale. Identify and
  // reconcile the entire SKU basket and card payment before that policy.
  const policy = texts.findIndex((s) => /^return policy definitions$/i.test(s));
  if (policy > 0 && !excluded.test(texts.slice(0, policy).join("\n"))) {
    const sku = wrappedSkuBasket(p, texts.slice(0, policy));
    if (sku) return sku;
  }
  const menu = adjusted
    ? null
    : (cardCounterBasket(p, texts) ??
      wrappedSkuBasket(p, texts) ??
      registerBasket(p, texts) ??
      indentedMenuBasket(p, normalized) ??
      classPricedRegister(p, texts) ??
      upcRegister(p, texts) ??
      countedTaxClassTable(p, texts) ??
      detachedTaxMenu(p, texts) ??
      menuColumnBasket(p, texts) ??
      vatInclusiveMenu(p, texts) ??
      weighedDepartmentSale(p, texts));
  if (menu) {
    if (!menu.billDate && menu.currency === "USD" && !menu.disputedSaleDate) {
      const stampText = texts.join("\n");
      const date =
        weekdayPurchaseDate(stampText) ?? suggestedUSPurchaseDate(stampText);
      if (date) return { ...menu, billDate: date };
    }
    return menu;
  }
  const wrapped = adjusted ? null : wrappedQuantityTable(p, texts);
  if (
    wrapped &&
    !wrapped.billDate &&
    wrapped.currency === "USD" &&
    !wrapped.disputedSaleDate
  ) {
    const ordered =
      /^ordered:\s*(\d{1,2}\/\d{1,2}\/\d{2,4})\s+\d{1,2}:\d{2}\s*[ap]m$/im.exec(
        texts.join("\n"),
      );
    const due =
      /^due:\s*(\d{1,2}\/\d{1,2}\/\d{2,4})\s+\d{1,2}:\d{2}\s*[ap]m$/im.exec(
        texts.join("\n"),
      );
    if (ordered && due && ordered[1] === due[1]) {
      const date = suggestedUSPurchaseDate(texts.join("\n"), true);
      if (date) return { ...wrapped, billDate: date };
    }
  }
  if (wrapped || p.tip) return wrapped ?? p;
  const extensions =
    separateExtensions(p, texts) ??
    (adjusted
      ? null
      : (quantityWithPercentCharges(p, texts) ??
        countedRestaurantTable(p, texts) ??
        countedServiceTable(p, texts) ??
        countedCashTable(p, texts)));
  if (extensions) return extensions;
  if (excluded.test(text)) return p;
  const inclusive =
    inclusiveExtensions(p, texts) ?? explainedUnitPrices(p, texts);
  if (inclusive) return inclusive;
  const bundle =
    !p.tax && !p.serviceCharge && !p.discount ? readPrintedBundle(texts) : null;
  const stacked =
    stackedSummary(p, texts) ??
    (bundle &&
      balanced(
        p,
        bundle.items.map((item) => ({
          description: item.fullName,
          amount: money(item.cents),
        })),
        bundle.total,
      ));
  if (stacked) return stacked;
  const rows = features(normalized);
  const totals = new Set(
    rows
      .filter((row) => total.test(row.label) && row.price)
      .map((row) => row.price),
  );
  if (totals.size !== 1) return p;
  const pay = [...totals][0];
  if (p.total && Math.round(Number(p.total) * 100) !== pay) return p;
  const original = features(originalBoxes);
  if (
    original.some(
      (row) => total.test(row.label) && row.price && row.price !== pay,
    )
  )
    return p;
  const payIndex = rows.findIndex(
    (row) => total.test(row.label) && row.price === pay,
  );
  const tender = rows
    .slice(payIndex + 1)
    .filter(
      (row) =>
        row.price &&
        /^(?:credit(?:card)?|debit(?:card)?|mastercard|visa|paid|tender|card)\b/i.test(
          row.label,
        ),
    );
  const tenderEvidence = tender.length === 1 && tender[0].price === pay;
  const previous = editableReceiptItems(p);
  if (previous.length) {
    // Replace tentative rows only when they fail arithmetic and a second
    // printed amount independently anchors the candidate table.
    const priorSum = previous.reduce(
      (v, i) => v + Math.round(Number(i.amount) * 100),
      0,
    );
    if (
      priorSum === pay ||
      (!tenderEvidence &&
        !rows.some((row) => sub.test(row.label) && row.price > 0))
    )
      return p;
  }
  return basket(p, rows, pay, tenderEvidence) ?? p;
}

export function layoutSuggestion(input: Bill): Bill {
  let p = reconstruct(input);
  if (p.requiresReview && !p.invoiceSuggestion) {
    const merchant = readMerchantHeading(
      p.merchantName,
      readReceiptOpticalEvidence(p.receiptText),
    );
    if (merchant && merchant !== p.merchantName)
      p = { ...p, merchantName: merchant };
  }
  if (
    p.total ||
    !p.requiresReview ||
    p.checkedLayout ||
    !p.currency ||
    p.currency === "MIXED"
  )
    return p;
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (
    !eligible(p, t) ||
    classifyUnsettledPurchaseDocument(t) ||
    /\b(?:deposit|partial payment|amount remaining|previous balance|gift card payment|cashback|split tender|suggested tip|pro forma|refund|void|credit note)\b/i.test(
      t,
    )
  )
    return p;
  const boxes = readReceiptOpticalEvidence(p.receiptText);
  if (!boxes.length || boxes.length > 180) return p;
  const printed = new Set<number>();
  // Never infer a payable across a tender/refund conflict or multiple
  // currencies. Leave competing values in the source for review.
  if (
    /\b(?:change of currency|exchange rate|foreign currency|part paid|remaining due|amount refunded)\b/i.test(
      t,
    )
  )
    return p;
  const pattern =
    /^(?:(?:grand|receipt|final|net|bill) )?t[o0]ta[lI|](?: amount| due| payable| \(inclusive of (?:gst|tax|vat)\))?|^balance due|^amount due|^totaal\b/i;
  const read = (s: string) => {
    const label = s.match(pattern)?.[0];
    if (!label) return;
    const tail = s
      .slice(label.length)
      .trim()
      .replace(/^[:=. ]+/, "");
    const m = /^(?:([$£€₱]|[A-Z]{3}|RM|L\.?E\.?|E)\s*)?(\d{1,7})[.,] *(\d) *(\d)$/i.exec(tail);
    if (!m) return;
    const marker = m[1]?.toUpperCase();
    const code: Record<string, string> = { "£": "GBP", "€": "EUR", "₱": "PHP", E: "EUR", RM: "MYR", LE: "EGP" };
    // A standalone dollar sign can express several currencies. Preserve
    // that existing behavior; explicit codes and local units must match.
    if (marker && marker !== "$") {
      const printedCurrency = marker.replace(/\./g, "");
      if ((code[printedCurrency] ?? printedCurrency) !== p.currency) return;
      if (printedCurrency === "LE" && !p.currencyMentions.includes("EGP") && p.currencySource !== "receipt_location") return;
    }
    return Number(m[2] + m[3] + m[4]);
  };
  for (const b of boxes) {
    const v = read(b.text.trim());
    if (v) printed.add(v);
  }
  for (const row of features(boxes)) {
    const v = read(row.text);
    if (v) {
      if (printed.size && !printed.has(v)) return p;
      printed.add(v);
    }
  }
  // On long receipts a few pixels of skew can separate two halves of
  // the same total. Require a unique right neighbour within half a row.
  for (const left of boxes) {
    if (!pattern.test(left.text.trim())) continue;
    const near = boxes.filter(
      (b) =>
        b.box[0] >= left.box[2] &&
        Math.abs(b.box[1] + b.box[3] - left.box[1] - left.box[3]) <
          Math.min(b.box[3] - b.box[1], left.box[3] - left.box[1]),
    );
    if (near.length === 1) {
      const v = read(left.text.trim() + " " + near[0].text.trim());
      if (v) printed.add(v);
    }
  }
  if (printed.size !== 1) return p;
  const value = [...printed][0];
  // Net amounts can precede an additional tax. Do not promote them
  // unless a separate final payment also supports that amount.
  if (
    /^net total\b/im.test(t) &&
    !features(boxes).some(
      (r) =>
        r.price === value &&
        /^(?:paid|payment|balance due|grand total|amount due)$/i.test(r.label),
    )
  )
    return p;
  if (
    t.split("\n").some((line) => {
      const other = read(line.trim());
      return other && other !== value;
    })
  )
    return p;
  return {
    ...p,
    total: money(value),
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// A long identifier can acquire a decimal point when the generic amount reader
// interprets its last two digits as cents. Require the identifier label and the
// same uninterrupted printed digits before removing a provisional item.
export function excludeIdentifierItems(preview: Bill, rows: {text: string}[]): Bill {
  // Decimal insertion and dropping leading zeroes can turn a register ID
  // into a plausible price. Require the complete label and matching digits.
  const identifier = /^(card (?:number|no)|terminal id|taxi no|tid|abn)[. #:]*(?:[A-Z])?(\d{4,20})[x*•]*$/i;
  const terminal = /^(mid|stan|rrn|tvr|atc|auth(?: code)?)[. #:]*(?:[A-Z])?(\d{4,20})(?:\s+AUTH\s+\d{4,10})?$/i;
  const paymentSlip = rows.some(row => /^\s*(?:purchase\s+)?approved(?:\s+\d+)?\s*$/i.test(row.text)) &&
    rows.some(row => /^\s*(?:tid|terminal id)\b/i.test(row.text));
  const normalizeDigits = (digits: string) => digits.replace(/^0+(?=\d)/, "");
  const ids = new Map<string, Set<string>>();
  for (const row of rows) {
    const text = row.text.trim();
    const match = identifier.exec(text) ?? (paymentSlip ? terminal.exec(text) : null);
    if (!match) continue;
    const label = match[1].toLowerCase();
    const printed = ids.get(label) ?? new Set<string>();
    printed.add(normalizeDigits(match[2]));
    ids.set(label, printed);
  }
  if (!ids.size) return preview;
  function retain(item: {description: string; amount: string | null}) {
    const label = item.description.trim().toLowerCase().replace(/[.:#]+$/, "").trim();
    // A time and the terminal label can be joined across the same row.
    const timed = /^date\s+\d{1,2}:\d{2}\s*(?:am|pm)?\s+(tid|terminal id)$/.exec(label);
    const printed = ids.get(timed?.[1] ?? label);
    if (!printed || !item.amount) return true;
    return !printed.has(normalizeDigits(item.amount.replace(/[.,]/g, ""))) &&
      !printed.has(normalizeDigits(item.amount.replace(/\.00$/, "")));
  }
  const items = preview.items.filter(retain);
  const reviewOnlyItems = preview.reviewOnlyItems?.filter(retain);
  if (items.length === preview.items.length && reviewOnlyItems?.length === preview.reviewOnlyItems?.length) return preview;
  return {...preview, items, reviewOnlyItems, itemAmountsNeedReview: true,
    requiresReview: true, confidence: Math.min(45, preview.confidence)};
}
