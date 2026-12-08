import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  receiptDateDisagreements,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";

const cents = (s: string) => Math.round(Number(s) * 100);
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

// UK VAT is already included in these gross prices. Prove the charge,
// basket and amount due independently in both readings before skipping vision.
function proof(x: Bill) {
  if (
    x.currency !== "GBP" ||
    x.currencyWarning ||
    x.currencyMentions.some((code) => code !== "GBP") ||
    x.participants.length ||
    x.splitAllocations.length ||
    x.reviewOnlyItems?.length ||
    [x.tip, x.discount, x.rounding].some(Number)
  )
    return null;
  const t = readLocalReceiptOcrText(x.receiptText)?.trim().replace(/\r/g, "");
  if (
    !t ||
    !t.includes("£") ||
    !/\bVAT *(?:Number|No) *[.:]? *\d{9}\b/i.test(t) ||
    classifyUnsettledPurchaseDocument(t) ||
    hasConflictingCashSettlement(t) ||
    /\b(?:refund|void|unpaid|partial|deposit|discount|coupon|reversal|tip|gratuity|balance|payment|paid|cash|change|tender|credit|USD|EUR)\b|[$€₱]|[(−-] *£\d/i.test(
      t,
    )
  )
    return null;
  const e = readReceiptOpticalEvidence(x.receiptText);
  if (
    receiptDateDisagreements(e).length ||
    hasConflictingReceiptTotalReading(e)
  )
    return null;
  const dates = [...t.matchAll(/\b([o0-3]\d)\/(\d\d)\/(20\d\d) +\d\d?:\d\d/gi)];
  if (
    dates.length !== 1 ||
    (t.match(/\b[o0-3]?\d[\/.\-]\d{1,2}[\/.\-](?:20)?\d\d\b/gi) || [])
      .length !== 1
  )
    return null;
  const [, day, month, year] = dates[0],
    iso = year + "-" + month + "-" + day.replace(/o/i, "0"),
    date = new Date(iso + "T00:00:00Z");
  if (
    !Number.isFinite(date.valueOf()) ||
    date.toISOString().slice(0, 10) !== iso ||
    (x.billDate && x.billDate.slice(0, 10) !== iso)
  )
    return null;
  const merchant = t.split("\n")[0].trim();
  if (
    !/^[\p{L}][\p{L} '&.-]{2,70}$/u.test(merchant) ||
    /^(?:receipt|invoice|customer|copy|tax|order|table|welcome)\b/i.test(
      merchant,
    )
  )
    return null;
  const text = t.slice(dates[0].index! + dates[0][0].length);
  const recap =
    /^(\d+) Item\(s\) £(\d+\.\d\d)\nService Charge @ (\d{1,2}(?:\.\d{1,2})?)% £(\d+\.\d\d)\nA[mnu]ount Due £(\d+\.\d\d)\nRate Net Tax Gross\n\d+% £(\d+\.\d\d) £(\d+\.\d\d) £\2$/im.exec(
      text,
    );
  const grid =
    /^Total Qty (\d+)\n(?:Sub Total £(\d+\.\d\d)\nService Charge |£(\d+\.\d\d)\nSub Total\n)\((\d{1,2}(?:\.\d{1,2})?)%\) £(\d+\.\d\d)\n(?:Total £(\d+\.\d\d)|Service Charge\n£(\d+\.\d\d)\nTotal)\nAmount Due\n£(\d+\.\d\d)$/im.exec(
      text,
    );
  if (
    !!recap === !!grid ||
    (t.match(/^A[mnu]ount Due\b/gim) || []).length !== 1
  )
    return null;
  // Do not accept an extra total outside the verified summary.
  const summary = recap ?? grid!;
  if (
    /^(?:grand +)?total(?: +due)?\b/im.test(
      text.slice(summary.index + summary[0].length),
    )
  )
    return null;
  if (recap && cents(recap[6]) + cents(recap[7]) !== cents(recap[2]))
    return null;
  if (grid && (grid[6] || grid[7]) !== grid[8]) return null;
  const count = Number((recap || grid!)[1]),
    subtotal = recap ? recap[2] : grid![2] || grid![3],
    rate = recap ? recap[3] : grid![4],
    fee = recap ? recap[4] : grid![5],
    total = recap ? recap[5] : grid![8];
  if (
    !count ||
    count > 100 ||
    !cents(fee) ||
    Math.round((cents(subtotal) * Math.round(Number(rate) * 100)) / 10000) !==
      cents(fee) ||
    cents(subtotal) + cents(fee) !== cents(total) ||
    (x.total && cents(x.total) !== cents(total)) ||
    (x.serviceCharge && cents(x.serviceCharge) !== cents(fee))
  )
    return null;
  let body = text.slice(0, (recap || grid!).index).trim();
  if (grid) {
    const parts = body.split(/^PRICE QTY TOTAL\nPRODUCT(?: |\n)/im);
    if (parts.length !== 2 || parts[0].includes("£")) return null;
    body = parts[1].replace(
      /^(£\d+\.\d\d +\d+ +£\d+\.\d\d)\n([^£\n]+)$/gm,
      "$2 $1",
    );
  }
  const items: Bill["items"] = [];
  let units = 0;
  for (const line of body.split("\n")) {
    const m = grid
      ? /^([^£]+) £(\d+\.\d\d) ([1-9]\d?) £(\d+\.\d\d)$/.exec(line)
      : /^([^£]+) £(\d+\.\d\d)$/.exec(line);
    if (
      !m ||
      !/[a-z]/i.test(m[1]) ||
      /\b(?:total|tax|fee|charge|due|vat)\b/i.test(m[1])
    )
      return null;
    const quantity = Number(m[3] || 1),
      amount = m[4] || m[2];
    if (!cents(amount) || cents(m[2]) * quantity !== cents(amount)) return null;
    units += quantity;
    items.push({
      description: m[1].replace(/_/g, " "),
      quantity,
      unitPrice: m[2],
      amount,
    });
  }
  if (
    units !== count ||
    items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(subtotal)
  )
    return null;
  return { t, merchant, iso, items, subtotal, rate, fee, total, grid: !!grid };
}
export function pairedSterlingTable(p: Bill, h?: Bill | null): Bill | null {
  if (!h || p.currency !== "GBP") return null;
  const a = proof(p),
    b = proof(h);
  if (
    !a ||
    !b ||
    a.t === b.t ||
    a.merchant !== b.merchant ||
    a.t.match(/\bVAT *(?:Number|No) *[.:]? *(\d{9})\b/i)?.[1] !==
      b.t.match(/\bVAT *(?:Number|No) *[.:]? *(\d{9})\b/i)?.[1] ||
    a.iso !== b.iso ||
    a.total !== b.total ||
    a.rate !== b.rate ||
    a.fee !== b.fee ||
    a.grid !== b.grid ||
    a.items.length !== b.items.length
  )
    return null;
  for (const [i, item] of a.items.entries()) {
    const other = b.items[i];
    const label = (s: string) =>
      key(s.replace(/^1 +/, "").replace(/\bspecjal\b/i, "special"));
    if (
      item.amount !== other.amount ||
      item.quantity !== other.quantity ||
      label(item.description) !== label(other.description)
    )
      return null;
  }
  const description = a.grid
    ? "Service Charge (" + a.rate + "%)"
    : "Service Charge @ " + a.rate + "%";
  return {
    ...p,
    merchantName: a.merchant,
    billDate: a.iso + "T00:00:00.000Z",
    subtotal: a.subtotal,
    total: a.total,
    items: [...a.items, { description, amount: a.fee }],
    tax: null,
    serviceCharge: null,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Tax-inclusive product grids repeat the payable three times. Keep a whole
// reading together. A single differing price can be resolved only if exactly
// one complete grid balances, including the independently printed unit count.
function inclusiveGrid(p: Bill) {
  if (
    p.currency !== "GBP" ||
    p.currencyWarning ||
    p.currencyMentions.some((c) => c !== "GBP") ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length ||
    [p.serviceCharge, p.tip, p.discount, p.rounding].some(Number)
  )
    return null;
  const t = readLocalReceiptOcrText(p.receiptText)?.trim().replace(/\r/g, "");
  if (
    !t ||
    !t.includes("£") ||
    classifyUnsettledPurchaseDocument(t) ||
    hasConflictingCashSettlement(t) ||
    /\b(?:refund|void|unpaid|partial|deposit|discount|coupon|reversal|tip|gratuity|balance|payment|paid|cash|change|tender|credit|USD|EUR)\b|[$€₱]/i.test(
      t,
    )
  )
    return null;
  const evidence = readReceiptOpticalEvidence(p.receiptText);
  if (
    receiptDateDisagreements(evidence).length ||
    hasConflictingReceiptTotalReading(evidence)
  )
    return null;
  const parts = t.split(/^PRODUCT PRICE QTY TOTAL$/im);
  if (
    parts.length !== 2 ||
    parts[0].includes("£") ||
    !/\bInc Tax\b/i.test(parts[0])
  )
    return null;
  const [merchant, branch] = parts[0].split("\n");
  if (
    !/^[A-Za-z][A-Za-z '&.-]{2,59}$/.test(merchant) ||
    !branch?.startsWith(merchant + " ") ||
    /receipt|invoice|welcome|thank|order|table|customer|copy|total/i.test(
      merchant,
    )
  )
    return null;
  const dates = [...t.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g)];
  if (dates.length !== 1) return null;
  const [, d, m, y] = dates[0];
  const iso = y + "-" + m.padStart(2, "0") + "-" + d.padStart(2, "0");
  if (
    !p.billDate?.startsWith(iso) ||
    !Number.isFinite(Date.parse(iso)) ||
    new Date(iso).toISOString().slice(0, 10) !== iso
  )
    return null;
  const recap =
    /^Total Qty (\d{1,3})\nSub Total £(\d{1,7}\.\d\d)\nTotal £\2\nAmount Due\s+£\2(?=\n|$)/im.exec(
      parts[1],
    );
  if (!recap || (p.total && cents(p.total) !== cents(recap[2]))) return null;
  const tail = parts[1].slice(recap.index + recap[0].length);
  if (
    !/^\s*TAX RATE PERCENTAGE\s+TAX\s+\d+VAT \d+\.\d\d% £\d+\.\d\d(?=\s|$)/i.test(
      tail,
    ) ||
    /\b(?:total|due|charge|fee)\b/i.test(tail) ||
    (tail.match(/£/g) || []).length !== 1
  )
    return null;
  const items = [];
  let units = 0,
    sum = 0;
  for (const line of parts[1].slice(0, recap.index).trim().split("\n")) {
    const row = /^([^£]+) £(\d{1,7}\.\d\d) ([1-9]\d?) £(\d{1,7}\.\d\d)$/.exec(
      line,
    );
    if (
      !row ||
      !/[a-z]/i.test(row[1]) ||
      /\b(?:tax|total|fee|charge)\b/i.test(row[1]) ||
      !cents(row[2]) ||
      cents(row[2]) * Number(row[3]) !== cents(row[4])
    )
      return null;
    // Only repair the common l/i confusion when the same menu prints
    // the standard spelling elsewhere. Avoid changing brand names.
    const description = row[1].replace(/\b[a-z]{6,}\b/gi, (word) => {
      const standard = [
        "vegetarian",
        "traditional",
        "grilled",
        "special",
        "original",
        "organic",
      ].find(
        (w) => w.replace(/l/g, "i") === word.toLowerCase().replace(/l/g, "i"),
      );
      return standard && standard !== word.toLowerCase()
        ? (parts[1].match(new RegExp("\\b" + standard + "\\b", "i"))?.[0] ??
            word)
        : word;
    });
    items.push({
      description,
      quantity: Number(row[3]),
      unitPrice: row[2],
      amount: row[4],
    });
    units += Number(row[3]);
    sum += cents(row[4]);
  }
  if (items.length < 2 || units !== Number(recap[1])) return null;
  return {
    t,
    merchant,
    iso,
    items,
    total: recap[2],
    balanced: sum === cents(recap[2]),
  };
}
export function pairedInclusiveGrid(p: Bill, h?: Bill | null): Bill | null {
  if (!h || p.currency !== "GBP") return null;
  const a = inclusiveGrid(p),
    b = inclusiveGrid(h);
  if (
    !a ||
    !b ||
    a.t === b.t ||
    a.merchant !== b.merchant ||
    a.iso !== b.iso ||
    a.total !== b.total ||
    a.items.length !== b.items.length ||
    (!a.balanced && !b.balanced)
  )
    return null;
  let differences = 0;
  for (const [i, x] of a.items.entries()) {
    const y = b.items[i];
    if (key(x.description) !== key(y.description) || x.quantity !== y.quantity)
      return null;
    if (x.amount !== y.amount) differences++;
  }
  if (differences > 1) return null;
  return {
    ...p,
    merchantName: a.merchant,
    items: (a.balanced ? a : b).items,
    total: a.total,
    subtotal: a.total,
    tax: null,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// Some coded menus have only a line price, even on multi-unit rows.
// A second reading may put the code and price on separate lines. Require
// all names in order, a complete price column, and a matching fee recap.
export function recoverCodedServiceTable(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  if (
    !h ||
    (v.currency != null && v.currency !== "GBP") ||
    !Array.isArray(v.line_items) ||
    v.line_items.length < 2 ||
    v.line_items.length > 100 ||
    p.billDate !== h.billDate ||
    p.billDate?.slice(0, 10) !== v.transaction_date ||
    p.merchantName !== h.merchantName ||
    !p.merchantName ||
    key(p.merchantName) !== key(String(v.merchant_raw)) ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.currencyMentions.some((c) => c !== "GBP") ||
        (x.currency !== "GBP" && x.currencySource !== "user_default") ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        [x.tax, x.tip, x.discount, x.rounding].some(Number),
    ) ||
    [v.tax, v.tip, v.discount, v.rounding].some(Number)
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (!a || !b || a === b) return p;
  function table(t: string) {
    if (
      classifyUnsettledPurchaseDocument(t) ||
      hasConflictingCashSettlement(t) ||
      /\b(?:void|refund|discount|unpaid|partial|deposit|tip|gratuity|change|USD|EUR|credit)\b|[$€₱]/i.test(
        t,
      )
    )
      return null;
    const post = t.match(/\b[A-Z]{1,2}[0-9O][A-Z0-9]? +\d[A-Z]{2}\b/i)?.[0];
    const phone = t.match(/\b020(?:[ -]*\d){8}\b/)?.[0];
    const recap =
      /^Sub Total: *(\d+\.\d\d)\s+(\d{1,2})% (Opt Serv Chrg|Service Charge) *:? *(\d+\.\d\d)\s+TOTAL: *(\d+\.\d\d)\s*$/im.exec(
        t,
      );
    if (
      !post ||
      !phone ||
      !recap ||
      (t.match(/\btotal\b/gi) || []).length !== 2
    )
      return null;
    const [, sub, rate, label, fee, total] = recap;
    if (
      !cents(fee) ||
      Math.round((cents(sub) * Number(rate)) / 100) !== cents(fee) ||
      cents(sub) + cents(fee) !== cents(total) ||
      Number(v.subtotal) !== Number(sub) ||
      Number(v.total) !== Number(total) ||
      Number(v.service_charge) !== Number(fee) ||
      [p, h!].some(
        (x) =>
          x.total !== total ||
          (x.serviceCharge && cents(x.serviceCharge) !== cents(fee)),
      )
    )
      return null;
    const parts = t
      .slice(0, recap.index)
      .split(
        /^(?:Code Qty Description Price|Price\s+Code Qty Description)\s*$/im,
      );
    if (parts.length !== 2 || /[-−(] *\d+\.\d\d/.test(parts[1])) return null;
    return {
      post: post.toUpperCase().replace(/O(?= )/, "0"),
      phone: phone.replace(/\D/g, ""),
      sub,
      fee,
      total,
      label: rate + "% " + label,
      body: parts[1],
      prices: parts[1].match(/\d+\.\d\d\b/g) ?? [],
    };
  }
  const l = table(a),
    r = table(b);
  if (
    !l ||
    !r ||
    l.post !== r.post ||
    l.phone !== r.phone ||
    l.label !== r.label
  )
    return p;
  const count = v.line_items.length;
  const full = l.prices.length === count ? l : r,
    other = full === l ? r : l;
  if (
    full.prices.length !== count ||
    full.prices.reduce((s, k) => s + cents(k), 0) !== cents(full.sub)
  )
    return p;
  // Allow one stray OCR price only beside another price on the same line.
  // Never select an arbitrary subset of prices to make the receipt balance.
  const corroborating =
    other.body
      .replace(/(\d+\.\d\d) +\d+\.\d\d *$/gm, "$1")
      .match(/\d+\.\d\d\b/g) ?? [];
  if (
    other.prices.length > count + 1 ||
    corroborating.join() !== full.prices.join()
  )
    return p;
  const words = (s: string) =>
    s
      .toLowerCase()
      .replace(/\b\w*\d\w*\b/g, "")
      .replace(/[^a-z]/g, "");
  const items: Bill["items"] = [];
  let hasQuantity = false;
  for (const [i, row] of v.line_items.entries()) {
    if (
      !row ||
      typeof row.description !== "string" ||
      !words(row.description) ||
      row.participant_allocations?.length ||
      !Number.isInteger(row.quantity) ||
      row.quantity < 1 ||
      row.quantity > 99
    )
      return p;
    const amount = full.prices[i],
      quantity = row.quantity;
    // Both price columns and the printed subtotal use extended amounts.
    // The visual reader may already agree, or multiply the extension again.
    // Some readers return only names and quantities. The two price columns
    // already agree in order and reconcile to the printed subtotal. Still
    // require every name in both bodies and the printed counts below.
    const omitted = row.amount == null && (row.unit_price == null ||
      Number(row.unit_price) === Number(amount) ||
      Number(row.unit_price) === cents(amount)/quantity/100);
    const extended = Number(row.amount) === Number(amount) &&
      (row.unit_price == null || Number(row.unit_price) === cents(amount) / quantity / 100);
    const multipliedAgain = Number(row.unit_price) === Number(amount) &&
      Math.round(Number(row.amount) * 100) === quantity * cents(amount);
    if (
      (row.currency && row.currency !== "GBP") ||
      (!omitted && !extended && !multipliedAgain) ||
      cents(amount) % quantity !== 0 ||
      !cents(amount)
    )
      return p;
    if (quantity > 1) {
      const start = row.description
        .split(/\s+/)
        .slice(0, 2)
        .join(" ")
        .toLowerCase();
      if (
        ![a, b].every((t) =>
          (" " + t.toLowerCase().replace(/\s+/g, " ") + " ").includes(
            " " + quantity + " " + start + " ",
          ),
        )
      )
        return p;
      hasQuantity = true;
    }
    items.push({
      description: row.description,
      quantity,
      unitPrice: (cents(amount) / quantity / 100).toFixed(2),
      amount,
    });
  }
  const names = items.map((i) => words(i.description)).join("");
  if (!hasQuantity || [l, r].some((x) => words(x.body) !== names)) return p;
  return {
    ...p,
    currency: "GBP",
    currencySource: "receipt_location",
    items: [...items, { description: l.label, amount: l.fee }],
    subtotal: l.sub,
    serviceCharge: null,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(35, p.confidence),
  };
}

// An unpaid restaurant statement can still supply editable items. The VAT
// recap is inclusive. Keep the original unpaid evidence and require review.
function statementTable(text: string) {
  if (
    !/DRAFT RECEIPT/i.test(text) ||
    !/No payment received/i.test(text) ||
    /\b(?:refund|void|discount|deposit|partial|credit|cash|change)\b/i.test(
      text,
    )
  )
    return null;
  const stamp = /^Statement (\d\d)\/(\d\d)\/(\d{4}) \d\d:\d\d$/im.exec(text);
  const section = text.split(/^.*\bTable +\d+ *$/im);
  if (!stamp || section.length !== 2) return null;
  const date = stamp[3] + "-" + stamp[2] + "-" + stamp[1] + "T00:00:00.000Z";
  if (new Date(date).toJSON() !== date) return null;
  const recap =
    /^SU[B8]-TOTAL (\d+\.\d\d)\nService charge (\d+(?:\.\d+)?)% (\d+\.\d\d) A\nAmount due £(\d+\.\d\d)\nNo payment received\nA Tax Exempt on (\d+\.\d\d) : £0\.00 \(\3\)\nB VAT (\d+)% on (\d+\.\d\d) : £(\d+\.\d\d) \(\1\)$/im.exec(
      section[1],
    );
  if (!recap) return null;
  const [, subtotal, rate, fee, total, exempt, vat, base, tax] = recap;
  if (
    fee !== exempt ||
    Number(rate) > 30 ||
    Math.round((cents(subtotal) * Number(rate)) / 100) !== cents(fee) ||
    cents(subtotal) + cents(fee) !== cents(total) ||
    cents(base) + cents(tax) !== cents(subtotal) ||
    Math.round((cents(base) * Number(vat)) / 100) !== cents(tax)
  )
    return null;
  const items: Bill["items"] = [];
  let pending = "";
  for (const line of section[1].slice(0, recap.index).trim().split("\n")) {
    const row = /^(.+?) +(?:(\d+\.\d\d) +)?(\d+\.\d\d) [B8]$/.exec(line);
    if (!row) {
      if (pending || /\d[.,]\d\d/.test(line) || !/[a-z]/i.test(line))
        return null;
      pending = line + " ";
      continue;
    }
    const label = pending + row[1];
    pending = "";
    const quantity = row[2] ? cents(row[3]) / cents(row[2]) : 1;
    if (
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      quantity > 99 ||
      !cents(row[3]) ||
      /\d[.,]\d\d/.test(label)
    )
      return null;
    const description = label.startsWith(quantity + " ")
      ? label.slice(String(quantity).length + 1)
      : label;
    if (!/[a-z]/i.test(description)) return null;
    items.push({ description, quantity, amount: row[3] });
  }
  if (
    pending ||
    !items.length ||
    items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(subtotal)
  )
    return null;
  return {
    date,
    items,
    subtotal,
    fee,
    rate,
    total,
    merchant: text.trim().split("\n")[0],
  };
}

export function pairedSterlingStatement(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    [p, h].some(
      (x) =>
        x.currency !== "GBP" ||
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length,
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (!a || !b || a === b || !a.includes("Amount due £")) return null;
  const x = statementTable(a),
    y = statementTable(b);
  if (
    !x ||
    !y ||
    key(x.merchant) !== key(y.merchant) ||
    !key(x.merchant) ||
    x.date !== y.date ||
    x.total !== y.total ||
    x.rate !== y.rate ||
    x.fee !== y.fee ||
    x.items.length !== y.items.length ||
    [p, h].some(
      (r) =>
        (r.total && r.total !== x.total) ||
        (r.billDate && r.billDate.slice(0, 10) !== x.date.slice(0, 10)),
    )
  )
    return null;
  const comparable = (s: string) => key(s).replace(/[il1]/g, "l");
  if (
    x.items.some(
      (i, j) =>
        i.amount !== y.items[j].amount ||
        i.quantity !== y.items[j].quantity ||
        comparable(i.description) !== comparable(y.items[j].description),
    )
  )
    return null;
  return {
    ...p,
    merchantName: x.merchant,
    billDate: x.date,
    total: x.total,
    subtotal: x.subtotal,
    items: [
      ...x.items,
      { description: "Service Charge " + x.rate + "%", amount: x.fee },
    ],
    tax: null,
    tip: null,
    serviceCharge: null,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(35, p.confidence),
  };
}
// A till can print quantities, labels and extensions in separate columns.
// Keep the phone's explicitly associated quantities for review only when
// both reads agree on every ordered label, extension and the whole recap.
export function pairedServiceColumns(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    [p, h].some(
      (x) =>
        x.currency !== "GBP" ||
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        [x.tip, x.discount, x.rounding].some(Number),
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
        classifyUnsettledPurchaseDocument(t) ||
        /\b(?:refund|void|discount|deposit|partial|credit|cash|change)\b/i.test(
          t,
        ),
    )
  )
    return null;
  const recap =
    /^Sub\/Tt[l1] (\d+\.\d\d)\nService (\d+\.\d\d)\nTotal Due (\d+\.\d\d)\nOptional service charge added$/im;
  const x = recap.exec(a),
    y = recap.exec(b);
  if (!x || !y || x.slice(1).join() !== y.slice(1).join()) return null;
  const [, subtotal, fee, total] = x;
  if (
    !cents(fee) ||
    cents(subtotal) + cents(fee) !== cents(total) ||
    [p, h].some(
      (r) => r.total !== total || (r.serviceCharge && r.serviceCharge !== fee),
    )
  )
    return null;
  const vat = /^VAT NUMBER: ([\d ]+)$/im.exec(a)?.[1];
  if (!vat || vat.replace(/ /g, "").length !== 9 || !b.includes(vat))
    return null;
  const header = (t: string) =>
    /^([A-Z &'-]+)\n([A-Z &'-]+)\n\d+[ -]/.exec(t.trim())?.slice(1).join(" ");
  const merchant = header(a);
  if (
    !merchant ||
    merchant !== header(b) ||
    [p, h].some((r) => r.merchantName && key(r.merchantName) !== key(merchant))
  )
    return null;
  const date =
    /\b(SUN|MON|TUE|WED|THU|FRI|SAT) (\d\d)\/(\d\d)\/(\d\d) \d{1,2}:\d\d[ap]m\b/i.exec(
      a,
    );
  if (!date || Number(date[2]) <= 12 || !b.includes(date.slice(2).join("/")))
    return null;
  const iso = "20" + date[4] + "-" + date[3] + "-" + date[2] + "T00:00:00.000Z",
    day = new Date(iso);
  if (
    day.toJSON() !== iso ||
    day.getTime() > Date.now() ||
    day.toUTCString().slice(0, 3).toUpperCase() !== date[1].toUpperCase() ||
    [p, h].some(
      (r) => r.billDate && r.billDate.slice(0, 10) !== iso.slice(0, 10),
    )
  )
    return null;
  const server = a.slice(date.index + date[0].length, x.index).trim(),
    phone = b.slice(0, y.index).split(date.slice(2).join("/"));
  if (phone.length !== 2) return null;
  const prices = (s: string) => s.match(/\b\d+\.\d\d\b/g) ?? [];
  const amounts = prices(server);
  if (
    amounts.length < 2 ||
    amounts.length > 60 ||
    amounts.join() !== prices(phone[1]).join() ||
    amounts.reduce((s, n) => s + cents(n), 0) !== cents(subtotal)
  )
    return null;
  const labels = (s: string) =>
    s
      .split("\n")
      .map((l) => l.replace(/\b\d+\.\d\d\b/g, "").trim())
      .filter(
        (l) => /[a-z]/i.test(l) && l.toUpperCase() !== date[1].toUpperCase(),
      );
  const left = labels(server),
    right = labels(phone[1]);
  if (left.length !== amounts.length || right.length !== left.length)
    return null;
  const items: Bill["items"] = [];
  for (const [i, label] of right.entries()) {
    const m = /^([1-9]\d?) +(.+)$/.exec(label);
    if (
      !m ||
      key(m[2]) !== key(left[i].replace(/^\d+ +/, "")) ||
      !cents(amounts[i])
    )
      return null;
    items.push({
      description: label.replace(/(\d)m1\b/gi, "$1ml"),
      quantity: Number(m[1]),
      amount: amounts[i],
    });
  }
  return {
    ...p,
    merchantName: merchant,
    billDate: iso,
    items: [...items, { description: "Service", amount: fee }],
    subtotal,
    total,
    tax: null,
    serviceCharge: null,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(30, p.confidence),
  };
}
