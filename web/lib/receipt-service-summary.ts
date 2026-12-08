import { weightedBasket } from "./receipt-weighted-basket";
import { hasConflictingCashSettlement } from "./receipt-item-table";
import { pairedFrenchTable } from "./receipt-inclusive-vat";
import { isDeepStrictEqual } from "node:util";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { pairedMenuLayout, pairedPaidRegister } from "./receipt-cross-read";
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
    pairedGuestPrices(p, h) ??
    pairedTrailingUnits(p, h) ??
    pairedWeightedBasket(p, h);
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
// A trailing quantity can be mistaken for part of a dish name, and
// suggested tips can look like purchases. Use only the contiguous table
// immediately above the same printed subtotal, tax and total in both reads.
function pairedTrailingUnits(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    h === p ||
    !p.merchantName ||
    p.merchantName !== h.merchantName ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    p.currency !== "USD" ||
    h.currency !== p.currency ||
    !h.total ||
    (p.total && p.total !== h.total) ||
    !p.subtotal ||
    p.subtotal !== h.subtotal ||
    !p.tax ||
    p.tax !== h.tax ||
    cents(p.subtotal) + cents(p.tax) !== cents(h.total) ||
    h.items.length < 3
  )
    return null;
  const clean = pairedMenuLayout(h, p.receiptText, h.receiptText);
  if (
    clean.items.some(
      (i) => i.quantity !== 1 || !i.amount || cents(i.amount) <= 0,
    ) ||
    clean.items.reduce((sum, i) => sum + cents(i.amount!), 0) !==
      cents(p.subtotal)
  )
    return null;
  for (const source of [p, h]) {
    const text = readLocalReceiptOcrText(source.receiptText);
    if (
      !text ||
      source.tip ||
      source.discount ||
      source.serviceCharge ||
      source.rounding ||
      classifyUnsettledPurchaseDocument(text) ||
      hasConflictingCashSettlement(text) ||
      /\b(?:refund|void|deposit|partial|unpaid|change|discount|gratuity|balance|service charge|tip)\b/i.test(
        text,
      )
    )
      return null;
    const rows = text
      .split(/\r?\n/)
      .map((r) => r.trim().replace(/\s+/g, " "))
      .filter(Boolean);
    const at = rows.findIndex((r) => /^sub ?total\b/i.test(r));
    if (
      at < clean.items.length ||
      !rows.slice(0, 5).includes(p.merchantName) ||
      rows.filter((r) => /^total\b/i.test(r)).length !== 1 ||
      charge(rows[at], "Sub ?Total") !== p.subtotal ||
      charge(rows[at + 1] ?? "", "Tax") !== p.tax ||
      charge(rows[at + 2] ?? "", "Total") !== h.total
    )
      return null;
    const start = at - clean.items.length;
    if (rows.slice(0, start).some((r) => /\d+\.\d\d\b/.test(r))) return null;
    for (const [j, item] of clean.items.entries()) {
      const row = rows[start + j];
      if (!row.startsWith(item.description + " ")) return null;
      const price = /^(?:1 +(?:[@$&8] +)?)?(\d+\.\d\d)$/.exec(
        row.slice(item.description.length + 1),
      );
      if (!price || price[1] !== item.amount) return null;
    }
  }
  return {
    ...p,
    total: h.total,
    items: clean.items,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(55, p.confidence, h.confidence),
  };
}
// Suggest printed fees only when both reads support them and the bill
// balances exactly. Conditional fees still need a person's review.
export function recoverPrintedFees(p: Bill, raw: string, phone?: string): Bill {
  if (
    !phone ||
    !p.total ||
    !p.subtotal ||
    p.currencyWarning ||
    p.serviceCharge ||
    p.discount ||
    p.tip ||
    p.rounding ||
    p.reviewOnlyItems?.length ||
    p.participants.length ||
    p.splitAllocations.length ||
    !p.items.length ||
    p.items.some((i) => !i.amount || cents(i.amount) < 0) ||
    p.items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(p.subtotal)
  )
    return p;
  const a = readLocalReceiptOcrText(raw),
    b = readLocalReceiptOcrText(phone);
  if (
    !a ||
    !b ||
    a === b ||
    !/\b(?:service|processing) fee\b/i.test(a) ||
    /\b(?:void|refund|deposit|partial payment)\b/i.test(a + b)
  )
    return p;
  const rows = (s: string) =>
    s
      .replace(/(\d)\. +(\d\d)(?=T?\b)/g, "$1.$2")
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean);
  const l = rows(a),
    r = rows(b);
  const start = l.findIndex((s) => charge(s, "Sub ?total") === p.subtotal);
  if (
    start < 0 ||
    charge(l[start + 3] ?? "", "Total") !== p.total ||
    [l, r].some((list) => list.filter((x) => /^total\b/i.test(x)).length !== 1)
  )
    return p;
  const suggest = (label: string, fee: string, tax: string): Bill => {
    if (
      (p.tax && p.tax !== tax) ||
      !cents(fee) ||
      !cents(tax) ||
      cents(p.subtotal!) + cents(fee) + cents(tax) !== cents(p.total!)
    )
      return p;
    return {
      ...p,
      tax,
      items: [...p.items, { description: label, amount: fee }],
      requiresReview: true,
      itemAmountsNeedReview: true,
      confidence: Math.min(45, p.confidence),
    };
  };
  const processing = charge(l[start + 2], "Processing Fee"),
    sales = charge(l[start + 1], "Sales Tax");
  if (
    processing &&
    sales &&
    r.join("\n").includes(l.slice(start, start + 4).join("\n"))
  )
    return suggest("Processing Fee", processing, sales);
  // Some tills place a dash before both the rate and the fee. Never
  // infer the sign from that glyph alone. Check the printed policy,
  // fee amount, tax on the fee and the independently printed total.
  const rate = /^(?:1 +)?Service Fee +\(-?(\d{1,2})%\)$/i.exec(l[start + 1]);
  const tax = /^Sales Tax +\((\d{1,2}(?:\.\d{1,2})?)%\) +(\d+\.\d\d)$/i.exec(
    l[start + 2],
  );
  if (
    !rate ||
    !tax ||
    !a.toLowerCase().includes("includes a " + rate[1] + "% service charge")
  )
    return p;
  const j = r.indexOf(l[start + 1]);
  const fee = /^-{0,2}(\d+\.\d\d)T?$/i.exec(r[j - 1] ?? "")?.[1];
  if (
    !fee ||
    r[j + 1] !== tax[2] ||
    r[j + 2] !== l[start + 2].slice(0, -tax[2].length).trim() ||
    r[j + 3] !== "$" + p.total ||
    !/^total$/i.test(r[j + 4] ?? "") ||
    Math.round((cents(p.subtotal) * Number(rate[1])) / 100) !== cents(fee) ||
    Math.round(((cents(p.subtotal) + cents(fee)) * Number(tax[1])) / 100) !==
      cents(tax[2])
  )
    return p;
  return suggest("Service Fee", fee, tax[2]);
}
function pairedWeightedBasket(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !p.merchantName ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    p.currency !== h.currency ||
    p.currency === "MIXED" ||
    !p.total ||
    p.total !== h.total ||
    !p.discount ||
    p.discount !== h.discount ||
    [p, h].some(
      (x) =>
        x.tax ||
        x.tip ||
        x.rounding ||
        x.serviceCharge ||
        x.subtotal !== p.total,
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    a === b ||
    classifyUnsettledPurchaseDocument(a) ||
    classifyUnsettledPurchaseDocument(b)
  )
    return null;
  const basket = weightedBasket(a);
  if (
    !basket ||
    basket.total !== p.total ||
    basket.discount !== p.discount ||
    !isDeepStrictEqual(basket, weightedBasket(b))
  )
    return null;
  const top = (s: string) =>
    s
      .trim()
      .split(/\r?\n/)[0]
      .replace(/[^a-z0-9]/gi, "")
      .toLowerCase();
  if (!top(a) || top(a) !== top(b) || top(a) !== top(p.merchantName))
    return null;
  return {
    ...p,
    items: basket.items.map(({ description, amount }) => ({
      description,
      amount,
    })),
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(55, p.confidence, h.confidence),
  };
}
// Numbered restaurant orders can bleed through the reverse of the
// paper. Ignore the preamble only when the full ordered sequence and
// coupon reconcile, and the second read independently has the summary.
export function recoverNumberedCoupon(
  p: Bill,
  raw: string,
  phone?: string,
): Bill {
  if (
    !phone ||
    p.total ||
    !p.subtotal ||
    !p.merchantName ||
    !p.billDate ||
    p.currencyWarning ||
    p.tip ||
    p.rounding ||
    p.reviewOnlyItems?.length ||
    p.participants.length ||
    p.splitAllocations.length
  )
    return p;
  const a = readLocalReceiptOcrText(raw),
    b = readLocalReceiptOcrText(phone);
  if (
    !a ||
    !b ||
    a === b ||
    !/\bitem count\b/i.test(a) ||
    /\b(?:refund|void|deposit|partial payment|previous balance|change due)\b/i.test(
      a + b,
    )
  )
    return p;
  const rows = a
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim());
  const count = rows.flatMap(
    (s) => /^Item Count *: *([1-9]\d?)$/i.exec(s)?.slice(1) ?? [],
  );
  const end = rows.findIndex((s) => /^coupon\b/i.test(s));
  if (
    count.length !== 1 ||
    end < 1 ||
    !b.includes(p.merchantName) ||
    !new RegExp("\\bitem count *: *" + count[0] + "\\b", "i").test(b)
  )
    return p;
  const coupon = /^Coupon(?: +\([A-Z0-9]+\))? +(\d+\.\d\d)$/i.exec(
    rows[end],
  )?.[1];
  const tax = charge(rows[end + 3] ?? "", "Sales Tax"),
    serviceCharge = charge(rows[end + 2] ?? "", "Service Fee"),
    total = charge(rows[end + 4] ?? "", "Balance Due");
  if (
    !coupon ||
    !tax ||
    !serviceCharge ||
    !total ||
    end + 5 !== rows.length ||
    charge(rows[end + 1], "Subtotal") !== p.subtotal ||
    (p.tax && p.tax !== tax) ||
    (p.serviceCharge && p.serviceCharge !== serviceCharge) ||
    (p.discount && p.discount !== coupon) ||
    cents(p.subtotal) + cents(tax) + cents(serviceCharge) !== cents(total) ||
    !b
      .replace(/(\d),(\d\d)\b/g, "$1.$2")
      .trim()
      .endsWith(rows.slice(end + 1).join("\n")) ||
    !b
      .replace(/(\d),(\d\d)\b/g, "$1.$2")
      .split(/\r?\n/)
      .includes(coupon) ||
    !/\bcoupon\b/i.test(b)
  )
    return p;
  const items: { description: string; amount: string }[] = [];
  for (const row of rows.slice(0, end)) {
    const m = /^(\d{2}) +1 +(.{2,56}?) +(\d+\.\d\d)$/.exec(row);
    if (m) {
      if (
        Number(m[1]) !== items.length + 1 ||
        !/[a-z]/i.test(m[2]) ||
        !cents(m[3])
      )
        return p;
      items.push({ description: m[2], amount: m[3] });
    } else if (items.length) {
      if (
        !/^[a-z][a-z '&()-]{1,40}$/i.test(row) ||
        /\b(?:total|tax|cash|discount|coupon|payment)\b/i.test(row)
      )
        return p;
      items[items.length - 1].description += " · " + row;
    }
  }
  if (
    items.length !== Number(count[0]) ||
    items.reduce((s, i) => s + cents(i.amount), 0) - cents(coupon) !==
      cents(p.subtotal)
  )
    return p;
  return {
    ...p,
    items,
    discount: coupon,
    tax,
    serviceCharge,
    total,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}
