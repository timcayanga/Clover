import { pairedFrenchTable } from "./receipt-inclusive-vat";
import { isDeepStrictEqual } from "node:util";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { pairedPaidRegister } from "./receipt-cross-read";
import { pairedGuestPrices, pricedTicket } from "./receipt-unit-columns";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  receiptDateDisagreements,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";

const cents = (amount: string) => Math.round(Number(amount) * 100);
const money = "(\\d{1,6}\\.\\d{2})";
function charge(line: string, label: string) {
  return new RegExp("^" + label + " *:? *\\$?" + money + "$", "i").exec(
    line,
  )?.[1];
}

// Some restaurants print a tax-inclusive running total, then add service
// and print a second total. Both totals and the printed rate must reconcile.
function serviceAfterTax(rows: string[]) {
  const end = rows.findIndex((row) => /^subtotal\b/i.test(row));
  if (end < 2 || rows.filter((row) => /^total\b/i.test(row)).length !== 2)
    return null;
  const subtotal = charge(rows[end], "Subtotal"),
    tax = charge(rows[end + 1], "Tax");
  const interim = charge(rows[end + 2], "Total"),
    total = charge(rows[end + 4], "Total");
  const service =
    /^(?:S\. )?Service Charge +(\d{1,2}(?:\.\d{1,2})?)% +\$?(\d{1,6}\.\d\d)$/i.exec(
      rows[end + 3],
    );
  if (
    !subtotal ||
    !tax ||
    !interim ||
    !total ||
    !service ||
    cents(subtotal) + cents(tax) !== cents(interim) ||
    Math.round((cents(subtotal) * Number(service[1])) / 100) !==
      cents(service[2]) ||
    cents(interim) + cents(service[2]) !== cents(total)
  )
    return null;
  // Suggested gratuities are examples. A posted tip or another charge
  // after the final total makes this shortcut unsafe.
  let suggestions = false;
  for (const row of rows.slice(end + 5)) {
    if (/^Suggested Tips? *:/i.test(row)) suggestions = true;
    if (
      suggestions &&
      /^(?:Suggested Tips? *: *)?\d{1,2}% +\(\$?\d+\.\d\d\)$/i.test(row)
    )
      continue;
    if (/\d[.,]\d\d|\b(?:tip|gratuity|paid|due|charge)\b/i.test(row))
      return null;
    suggestions = false;
  }
  const start = rows.findIndex((row) =>
    /^Bill: *\d+ +Table *: *\d+$/i.test(row),
  );
  if (
    start < 1 ||
    start >= end - 1 ||
    rows.slice(0, start).some((row) => /\d+\.\d\d\b/.test(row))
  )
    return null;
  const items: Bill["items"] = [];
  for (const row of rows.slice(start + 1, end)) {
    const m = /^([1-9]\d?) +(.{2,88}?) +\$?(\d{1,6}\.\d\d)$/.exec(row);
    if (
      !m ||
      !cents(m[3]) ||
      !/\p{L}/u.test(m[2]) ||
      /\b(?:tax|total|payment|tip|service charge)\b/i.test(m[2])
    )
      return null;
    const name = m[2].replace(/\(Sma11\)/gi, "(Small)");
    items.push({
      description: Number(m[1]) === 1 ? name : m[1] + " × " + name,
      quantity: Number(m[1]),
      amount: m[3],
    });
  }
  if (items.reduce((sum, i) => sum + cents(i.amount!), 0) !== cents(subtotal))
    return null;
  return { subtotal, tax, serviceCharge: service[2], total, items };
}

// A discount can precede a net subtotal while the service rate applies to
// the gross purchases. Keep the discount as a separate signed adjustment.
function discountedCheck(rows: string[]) {
  const start = rows.findIndex((row) =>
    /^Check #\d+(?: +Table \d+)?$/i.test(row),
  );
  const end = rows.findIndex((row) => /^Subtotal\b/i.test(row));
  if (
    start < 3 ||
    end < start + 3 ||
    rows.filter((row) => /^total\b/i.test(row)).length !== 1
  )
    return null;
  const address = rows
    .slice(0, start)
    .findIndex(
      (row, i) =>
        i > 0 &&
        /^\d+ +[\w .'-]+$/.test(row) &&
        /, [A-Z]{2} \d{5}$/.test(rows[i + 1]),
    );
  const merchantName = rows[address - 1];
  if (!merchantName || !/^\p{L}[\p{L} '&.-]{3,69}$/u.test(merchantName))
    return null;
  const discount = /^(\d{1,2})% +\(\1(?:\.00)?%\) +- *\$(\d+\.\d\d)$/.exec(
    rows[end - 1],
  );
  const service =
    /^Service Charge +\((\d{1,2}(?:\.\d{1,2})?)%\) +\$(\d+\.\d\d)$/i.exec(
      rows[end + 1],
    );
  const subtotal = charge(rows[end], "Subtotal");
  if (!discount || !service || !subtotal) return null;
  const tail = rows
    .slice(end + 2)
    .join("\n")
    .replace(/^\$(\d+\.\d\d)\n(Tax|Total)$/gim, "$2 $$$1")
    .split("\n");
  const tax = charge(tail[0], "Tax"),
    total = charge(tail[1], "Total");
  if (!tax || !total || tail.slice(2).some((row) => /\d\.\d\d/.test(row)))
    return null;
  const items: Bill["items"] = [];
  for (let i = start + 1; i < end - 1; i++) {
    if (i === start + 1 && /^Table \d+$/i.test(rows[i])) continue;
    let line = rows[i];
    if (/^\$\d+\.\d\d$/.test(rows[i + 1])) line += " " + rows[++i];
    const m = /^([^$]{2,90}) +\$(\d+\.\d\d)$/.exec(line);
    if (
      !m ||
      !cents(m[2]) ||
      !/\p{L}/u.test(m[1]) ||
      /\b(?:tax|total|payment|discount|tip)\b/i.test(m[1])
    )
      return null;
    items.push({
      description: m[1].replace(/\b(\d+)0z\b/g, "$1oz"),
      amount: m[2],
    });
  }
  const gross = items.reduce((sum, i) => sum + cents(i.amount!), 0);
  if (
    Math.round((gross * Number(discount[1])) / 100) !== cents(discount[2]) ||
    gross - cents(discount[2]) !== cents(subtotal) ||
    Math.round((gross * Number(service[1])) / 100) !== cents(service[2]) ||
    cents(subtotal) + cents(service[2]) + cents(tax) !== cents(total)
  )
    return null;
  return {
    merchantName,
    subtotal,
    discount: discount[2],
    serviceCharge: service[2],
    tax,
    total,
    items,
  };
}

export function pairedServiceSummary(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    p.currency !== "USD" ||
    h.currency !== p.currency
  )
    return null;
  const read = (text: string) =>
    text
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    a === b ||
    !/^.*Service Charge /im.test(a) ||
    [a, b].some(
      (t) =>
        /\b(?:void|refund|deposit|balance|partial|unpaid|change|gift card)\b/i.test(
          t,
        ) || classifyUnsettledPurchaseDocument(t),
    )
  )
    return null;
  const parse = /^Check #/im.test(a) ? discountedCheck : serviceAfterTax;
  const left = parse(read(a)),
    right = parse(read(b));
  if (!left || !right || !isDeepStrictEqual(left, right)) return null;
  const merchantName =
    "merchantName" in left ? left.merchantName : p.merchantName;
  if (
    typeof merchantName !== "string" ||
    !merchantName ||
    (!("merchantName" in left) && p.merchantName !== h.merchantName)
  )
    return null;
  for (const source of [p, h]) {
    if (
      source.currencyWarning ||
      source.participants.length ||
      source.splitAllocations.length ||
      source.tip ||
      source.rounding
    )
      return null;
    for (const k of ["total", "tax", "serviceCharge", "subtotal"] as const)
      if (source[k] && cents(source[k]) !== cents(left[k])) return null;
    if (
      source.discount &&
      (!("discount" in left) ||
        Number(source.discount) !== Number(left.discount))
    )
      return null;
  }
  return {
    ...p,
    ...left,
    merchantName,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(55, p.confidence),
  };
}

// A savings recap repeats the discount as a positive number. Match both
// printed summaries before using the cleaner quantity column from either read.
export function pairedSavingsSummary(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !p.total ||
    !p.tax ||
    !p.subtotal ||
    !p.billDate ||
    !p.merchantName ||
    p.merchantName !== h.merchantName ||
    (h.billDate && h.billDate !== p.billDate) ||
    p.total !== h.total ||
    p.tax !== h.tax ||
    p.subtotal !== h.subtotal ||
    p.currency !== h.currency ||
    !/you have saved/i.test(p.receiptText) ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        [x.serviceCharge, x.tip, x.rounding].some(Number),
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    a === b ||
    [a, b].some(
      (t) =>
        /\b(?:void|refund|deposit|partial|unpaid|balance|gift card)\b/i.test(
          t,
        ) || classifyUnsettledPurchaseDocument(t),
    )
  )
    return null;
  const normalize = (text: string) =>
    text
      .trim()
      .replace(/\$(\d+)-(\d\d)\b/g, "$$$1.$2")
      .replace(/\s*:\s*/g, ":")
      .replace(/[ \t]+/g, " ");
  const [first, summary, ...extra] = normalize(a).split(/^subtotal:/im);
  const [second, other, ...more] = normalize(b).split(/^subtotal:/im);
  if (!summary || summary !== other || extra.length || more.length) return null;
  const m =
    /^\$(\d+\.\d\d)\n[a-z ]*discount (\d{1,2})% off:-\$(\d+\.\d\d)\ntax:\$(\d+\.\d\d)\ntotal:\$(\d+\.\d\d)\nyou have saved:\$\3$/i.exec(
      summary,
    );
  if (
    !m ||
    m[1] !== p.subtotal ||
    m[4] !== p.tax ||
    m[5] !== p.total ||
    Math.round((cents(m[1]) * Number(m[2])) / 100) !== cents(m[3]) ||
    cents(m[1]) - cents(m[3]) + cents(m[4]) !== cents(m[5]) ||
    [p, h].some(
      (x) => x.discount && Math.abs(cents(x.discount)) !== cents(m[3]),
    )
  )
    return null;
  const rows = (head: string) =>
    head
      .trim()
      .replace(/\n(?=\$\d+\.\d\d(?:\n|$))/g, " ")
      .split("\n");
  const left = rows(first),
    right = rows(second);
  const items: Bill["items"] = [];
  while (right.length) {
    const item = /^1 ([a-z][a-z &'-]{1,72}) \$(\d+\.\d\d)$/i.exec(
      right.at(-1)!,
    );
    if (!item) break;
    const witness = left.pop() ?? "";
    const suffix = item[1] + " $" + item[2];
    if (
      !(
        witness === suffix ||
        (/^[a-z0-9] /i.test(witness) && witness.slice(2) === suffix)
      ) ||
      !cents(item[2]) ||
      /\b(?:total|discount|tax|cash|payment)\b/i.test(item[1])
    )
      return null;
    right.pop();
    items.unshift({ description: item[1], quantity: 1, amount: item[2] });
  }
  if (
    items.length < 2 ||
    [...left, ...right].some((s) => /\$|\d\.\d\d/.test(s)) ||
    items.reduce((sum, item) => sum + cents(item.amount!), 0) !==
      cents(p.subtotal)
  )
    return null;
  return {
    ...p,
    items,
    discount: m[3],
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Keep expensive optical checks off unrelated uploads. A successful table
// reconstruction is still a suggestion and must retain the underlying reads.
export function reviewedRegisterPreview(p: Bill, h?: Bill | null): Bill | null {
  const result =
    pairedPaidRegister(p, h) ??
    pairedServiceSummary(p, h) ??
    pairedSavingsSummary(p, h) ??
    pairedFrenchTable(p, h) ??
    pricedTicket(p, h) ??
    pairedGuestPrices(p, h);
  if (!result) return null;
  for (const source of [p, h]) {
    if (!source) continue;
    if (
      source.currencyWarning ||
      source.currencyMentions.some((code) => code !== result.currency) ||
      source.participants.length ||
      source.splitAllocations.length ||
      source.reviewOnlyItems?.length
    )
      return null;
    const evidence = readReceiptOpticalEvidence(source.receiptText);
    if (
      receiptDateDisagreements(evidence).length ||
      hasConflictingReceiptTotalReading(evidence)
    )
      return null;
  }
  return result;
}
