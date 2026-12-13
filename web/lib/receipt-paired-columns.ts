import { summarizeMerchantText } from "./merchant-labels";
import { pendingReceiptLines } from "../../shared/split-bill-experience";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  receiptDateDisagreements,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";

const cents = (s: string) => Math.round(Number(s) * 100);

// Skip the visual provider only when both optical transcripts support
// the same sale. Keep the underlying evidence and require review for splits.
export function pairedPrintedColumns(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    p.currency !== h.currency ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        [x.tip, x.serviceCharge, x.discount, x.rounding].some(Number),
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText)?.trim(),
    b = readLocalReceiptOcrText(h.receiptText)?.trim();
  if (
    !a ||
    !b ||
    a === b ||
    [a, b].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        /\b(?:refund|return|void|partial|discount|deposit|gratuity|tip|unpaid|balance|reversal)\b/i.test(
          t,
        ),
    )
  )
    return null;
  for (const x of [p, h]) {
    const evidence = readReceiptOpticalEvidence(x.receiptText);
    if (
      receiptDateDisagreements(evidence).length ||
      hasConflictingReceiptTotalReading(evidence)
    )
      return null;
  }
  const proof =
    p.currency === "MYR"
      ? inclusive(p, h, a, b)
      : p.currency === "USD"
        ? singleCash(p, h, a, b)
        : null;
  return proof
    ? {
        ...proof,
        deviceItemEvidence: h.receiptText,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(45, p.confidence),
      }
    : null;
}

function inclusive(p: Bill, h: Bill, a: string, b: string): Bill | null {
  if (
    !p.merchantName ||
    p.merchantName !== h.merchantName ||
    !a.replace(/^[0-9 ]+\n/, "").startsWith(p.merchantName + "\n") ||
    !b.startsWith(p.merchantName + "\n")
  )
    return null;
  const header = /^Quantity Price \(GST Inc\.\) A[mn]ount$/im;
  const parts = a.split(header),
    other = b.split(header);
  if (parts.length !== 2 || other.length !== 2) return null;
  const recap =
    /^Gross Amount : (\d+\.\d\d)\nTotal GST Amt : (\d+\.\d\d)\nSub Total [^\d\n]*(\d+\.\d\d)\nRounding Adj\. 0\.00\nTotal \(RM\) \3\nAmount Paid \3\nAmount Change : 0\.00\nQuantity Count: (\d+)\nTotal Ite[mn] Sold: (\d+)$/im.exec(
      parts[1],
    );
  if (!recap) return null;
  const [, net, tax, total, count, size] = recap;
  const summary = /^SR@(\d+(?:\.\d+)?)% (\d+\.\d\d) (\d+\.\d\d)\/?$/im.exec(
    parts[1].slice(recap.index + recap[0].length),
  );
  if (
    !summary ||
    summary[2] !== net ||
    summary[3] !== tax ||
    cents(net) + cents(tax) !== cents(total) ||
    Math.round((cents(net) * Number(summary[1])) / 100) !== cents(tax) ||
    [p, h].some((x) => x.total && cents(x.total) !== cents(total)) ||
    !other[1].includes("\nAmount Paid " + total + "\nAmount Change : 0.00") ||
    [a, b].some(
      (t) =>
        t.match(/^Amount Paid /gim)?.length !== 1 ||
        t.match(/^Total \(/gim)?.length !== 1,
    ) ||
    !other[1]
      .split("\n")
      .some((s) => /^Total \(R[MH]\) *:? */i.test(s) && s.endsWith(" " + total))
  )
    return null;
  // Reject extra monetary footer lines and conflicting tax recaps.
  const tail = parts[1]
    .slice(recap.index + recap[0].length)
    .replace(summary[0], "");
  if (
    /\d+\.\d\d/.test(tail) ||
    !other[1].includes("Total GST Amt : " + tax + "\n") ||
    [p, h].some(
      (x) =>
        (x.tax && cents(x.tax) !== cents(tax)) ||
        x.currencyMentions?.some((c) => c !== "MYR"),
    )
  )
    return null;
  const table = parts[1].slice(0, recap.index).trim();
  if (other[1].split(/^Gross A[mn]ount :/im)[0].trim() !== table) return null;
  const rows = table.split("\n");
  if (rows.length !== 2 * Number(size) || rows.length > 240) return null;
  const items: Bill["items"] = [];
  let units = 0,
    sum = 0;
  for (let i = 0; i < rows.length; i += 2) {
    const m = /^(\d{1,3}) (\d{1,7}\.\d{2,4}) (\d+\.\d\d) SR$/.exec(rows[i + 1]);
    if (
      !m ||
      !/[a-z]/i.test(rows[i]) ||
      /\b(?:total|tax|cash|paid|change)\b/i.test(rows[i]) ||
      !Number(m[1]) ||
      !cents(m[3]) ||
      Math.round((Number(m[1]) * Math.round(Number(m[2]) * 10000)) / 100) !==
        cents(m[3])
    )
      return null;
    units += Number(m[1]);
    sum += cents(m[3]);
    items.push({
      description: rows[i] + " · " + m[1] + " × " + m[2],
      amount: m[3],
    });
  }
  if (units !== Number(count) || sum !== cents(total)) return null;
  return { ...p, items, subtotal: net, tax, total };
}

function singleCash(p: Bill, h: Bill, a: string, b: string): Bill | null {
  const merchant = /^THANK YOU FOR CHOOSING ([A-Z][A-Z &'-]{1,50})\n/i.exec(
    a,
  )?.[1];
  if (
    !merchant ||
    !b.split("\n")[0].endsWith(" FOR CHOOSING " + merchant) ||
    !/^Store # \w+$/im.test(a)
  )
    return null;
  const sale =
    /^Cashier: [^\n]+\n(1 [A-Za-z][^\n\d]*) (\d+\.\d\d)\n([A-Za-z][A-Za-z '-]{1,40})\nSubtotal: \2\nTax: (\d+\.\d\d)\nTotal: (\d+\.\d\d)$/im.exec(
      a,
    );
  if (
    !sale ||
    !b.includes("\n" + sale[0] + "\n") ||
    /\d+\.\d\d/.test(a.slice(0, sale.index))
  )
    return null;
  const [, name, price, modifier, tax, total] = sale;
  const tender = /^[^\w\d]*Cash: (\d+\.\d\d)\nChange *: (\d+\.\d\d)$/i.exec(
    a.slice(sale.index + sale[0].length),
  );
  if (
    !tender ||
    !cents(price) ||
    cents(price) + cents(tax) !== cents(total) ||
    cents(tender[1]) - cents(tender[2]) !== cents(total) ||
    [p, h].some(
      (x) => x.total !== total || x.tax !== tax || x.subtotal !== price,
    ) ||
    [a, b].some((t) => /[$]?(?:CAD|AUD|EUR|SGD|HKD|PHP)\b|[€£₱]/i.test(t)) ||
    b.match(/^Total:/gim)?.length !== 1 ||
    /\b(?:cash|tax|paid|total|change)\b/i.test(modifier)
  )
    return null;
  return {
    ...p,
    merchantName: merchant,
    items: [{ description: name + " " + modifier, amount: price }],
  };
}

// Split items persist a description and extended price. Keep a printed
// multi-unit extension when it would otherwise disappear at save. Never
// infer a quantity from a leading menu number or multiply the final amount.
export function retainPrintedCounts(p: Bill): Bill {
  if (
    !p.items.length ||
    p.items.length > 150 ||
    p.participants.length ||
    p.splitAllocations.length
  )
    return p;
  const raw = readLocalReceiptOcrText(p.receiptText);
  if (!raw) return p;
  const rows = raw.split(/\r?\n/).map((x) => x.trim());
  const extensions = new Map<
    string,
    { count: number; unit?: string; requireCount: boolean } | null
  >();
  const id = (name: string, price: string) =>
    name.trim().toLowerCase() + "|" + cents(price);
  for (const [i, row] of rows.entries()) {
    // The saved bill flattens quantity into the description. Preserve
    // an explicit count only when the printed row and parsed count agree.
    const counted = /^([2-9]|[1-9]\d)\s*[×x] +(.+?) +[$£€₱]?(\d+\.\d\d)$/i.exec(
      row,
    );
    const grid =
      /^(.+?) +[$£€₱]?(\d+\.\d\d) +([2-9]|[1-9]\d) +[$£€₱]?(\d+\.\d\d)$/.exec(
        row,
      );
    const pieces =
      /^([2-9]|[1-9]\d) +pcs? +(?:[@&] *)?(\d+\.\d\d) +(\d+\.\d\d)(?: [A-Z]{1,2})?$/i.exec(
        row,
      );
    if (counted || grid || pieces) {
      const name =
        counted?.[2] ?? grid?.[1] ?? rows[i - 1]?.replace(/^\d{7,14} +/, "");
      const count = Number(counted?.[1] ?? grid?.[3] ?? pieces?.[1]);
      const amount = counted?.[3] ?? grid?.[4] ?? pieces![3];
      const unit = grid?.[2] ?? pieces?.[2];
      if (!name || (unit && cents(unit) * count !== cents(amount))) continue;
      const k = id(name, amount);
      extensions.set(
        k,
        extensions.has(k) ? null : { count, unit, requireCount: true },
      );
      continue;
    }
    const m =
      /^(?:(.+?) +)?(\d{1,3}) *[×x@] *\$?(\d+\.\d\d) +\$?(\d+\.\d\d)(?: [A-Z]{1,2})?$/i.exec(
        row,
      );
    if (!m) continue;
    const name = m[1] ?? rows[i - 1];
    if (!name || Number(m[2]) < 2 || cents(m[3]) * Number(m[2]) !== cents(m[4]))
      continue;
    const k = id(name, m[4]);
    extensions.set(
      k,
      extensions.has(k)
        ? null
        : { count: Number(m[2]), unit: m[3], requireCount: false },
    );
  }
  if (!extensions.size) return p;
  const keys = p.items.map((i) => id(i.description, i.amount ?? ""));
  const seen = new Set<string>();
  for (const k of keys) {
    if (seen.has(k)) extensions.delete(k);
    seen.add(k);
  }
  let changed = false;
  const items = p.items.map((item, index) => {
    const ext = extensions.get(keys[index]);
    if (
      !ext ||
      ((ext.requireCount || item.quantity != null) &&
        item.quantity !== ext.count) ||
      (item.unitPrice &&
        cents(item.unitPrice) * ext.count !== cents(item.amount!))
    )
      return item;
    changed = true;
    const description = ext.unit
      ? item.description + " · " + ext.count + " × " + ext.unit
      : ext.count + " × " + item.description;
    return { ...item, description };
  });
  return changed ? { ...p, items } : p;
}

// A later server read must not put a register identifier back into a
// pending basket. Only trim the header of an already impossible basket.
// Keep raw readings and never treat this cleanup as proof of the total.
export function trimImpossibleHeader(p: Bill): Bill {
  if (
    !p.requiresReview ||
    !p.items.length ||
    p.items.length > 150 ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length ||
    Number(p.discount) ||
    p.items.some((i) => !i.amount || Number(i.amount) < 0)
  )
    return p;
  const text = readLocalReceiptOcrText(p.receiptText);
  if (!text) return p;
  const total = Number(p.total);
  const sum = p.items.reduce((s, i) => s + cents(i.amount!), 0);
  if (total && sum <= cents(p.total!)) return p;
  const header = text
    .split(/\r?\n/)
    .slice(0, 15)
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ");
  const kept = new Set(pendingReceiptLines(p.items, p.total, text));
  let offset = 0;
  for (const item of p.items.slice(0, 6)) {
    const label = item.description
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    if (!label || !header.includes(label)) break;
    const address =
      /^(?:unit +)?\d[\d -]* [a-z].{0,70}\b(?:avenue|ave|street|st|road|rd|boulevard|blvd|highway|hwy|drive|dr)\b/.test(
        label + " " + header.split(label)[1]?.slice(0, 12),
      );
    const identifier = /^(?:host|server|cashier|member|https? www) /.test(
      label,
    );
    const value = Number(item.amount);
    const nearby =
      label +
      header.slice(
        header.indexOf(label) + label.length,
        header.indexOf(label) + label.length + 40,
      );
    const oversized =
      value > Math.max(100, total) &&
      nearby
        .split(" ")
        .some((t) => t === String(value) || t === String(cents(item.amount!)));
    if (kept.has(item) && !(oversized && (address || identifier))) break;
    offset++;
  }
  if (!offset || offset === p.items.length) return p;
  const items = p.items.slice(offset);
  // A coincidental match after trimming must not clear a review hold.
  if (
    total &&
    items.reduce((s, i) => s + cents(i.amount!), 0) <= cents(p.total!)
  )
    return p;
  return {
    ...p,
    items,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// Reading order can put a price immediately above its item. Require the
// complete ordered price sequence and the same labels in the other reading.
// Keep the count from the intact table editable, including when a detached
// digit in the other transcript makes the count uncertain.
export function pairedServiceMenu(
  p: Bill,
  h?: Bill | null,
  visual?: Record<string, unknown>,
): Bill | null {
  if (
    !h ||
    !p.total ||
    p.total !== h.total ||
    p.currency !== "GBP" ||
    h.currency !== p.currency ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        [x.tax, x.tip, x.rounding, x.discount].some(Number),
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText)?.trim(),
    b = readLocalReceiptOcrText(h.receiptText)?.trim();
  if (
    !a ||
    !b ||
    a === b ||
    [a, b].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        /\b(?:refund|return|void|unpaid|discount|deposit|tip|gratuity|change|balance|partial)\b|[$€]/i.test(
          t,
        ) ||
        t.match(/^Total Due /gim)?.length !== 1,
    )
  )
    return null;
  const recap =
    /^Sub[ /]Tt[l1] (\d+\.\d\d)\n(Service(?: Charge)?) (\d+\.\d\d)\nTotal Due (\d+\.\d\d)$/im;
  const x = recap.exec(a),
    y = recap.exec(b);
  if (
    !x ||
    !y ||
    x.slice(1).join("|") !== y.slice(1).join("|") ||
    x[4] !== p.total ||
    cents(x[1]) + cents(x[3]) !== cents(x[4]) ||
    !cents(x[3]) ||
    [p, h].some((r) => r.serviceCharge && r.serviceCharge !== x[3]) ||
    [a.slice(x.index + x[0].length), b.slice(y.index + y[0].length)].some((t) =>
      /\d+\.\d\d/.test(t),
    )
  )
    return null;
  // A missing provider currency is not a contradiction. Require both
  // transcripts to identify the same UK landline and VAT registration.
  // Neither a default currency nor a merchant name alone is sufficient.
  const ukIdentity = (text: string) => {
    const phone = /\b0[12](?:[ -]*\d){9}\b/.exec(text)?.[0];
    const vat = /\bVAT *(?:NUMBER|NO\.?) *:? *(\d{3} *\d{4} *\d{2})\b/i.exec(text)?.[1];
    return phone && vat ? (phone + vat).replace(/\D/g, "") : null;
  };
  const supportedCurrency = visual?.currency === p.currency ||
    (visual?.currency == null && !visual?.currency_source_text &&
      [p, h].every(r => !r.currencyMentions?.some(c => c !== "GBP")) &&
      Array.isArray(visual?.line_items) &&
      visual.line_items.every(i => i && (!i.currency || i.currency === "GBP")) &&
      !/\b(?:USD|EUR|CHF|AUD|CAD|JPY|PHP|SGD|MYR)\b/i.test(a + "\n" + b) &&
      !!ukIdentity(a) && ukIdentity(a) === ukIdentity(b));
  const heading = a.split("\n").slice(0, 2);
  if (
    !heading[1] ||
    !b.startsWith(heading.join("\n") + "\n") ||
    !heading.every((t) => /^[A-Z][A-Z &'’-]{2,48}$/i.test(t)) ||
    !/\b(?:bar|cafe|restaurant|grill|kitchen|bistro|pub)\b/i.test(
      heading.join(" "),
    )
  )
    return null;
  const day = /\b(\d\d)\/(\d\d)\/(\d\d|\d{4})\b/g;
  const dates = [...a.matchAll(day)],
    other = [...b.matchAll(day)];
  if (
    dates.length !== 1 ||
    other.length !== 1 ||
    dates[0][0] !== other[0][0] ||
    Number(dates[0][1]) <= 12
  )
    return null;
  const [, dd, mm, yy] = dates[0],
    iso = yy.padStart(4, "20") + "-" + mm + "-" + dd;
  if (
    !Number.isFinite(Date.parse(iso)) ||
    new Date(iso).toISOString().slice(0, 10) !== iso ||
    [p, h].some((r) => r.billDate && r.billDate.slice(0, 10) !== iso)
  )
    return null;
  const table = (t: string) =>
    t
      .split(dates[0][0])[1]
      ?.replace(
        /^[ \t]*(?:\d{1,2}:\d\d(?:am|pm)?)?\s*(?:(?:mon|tue|wed|thu|fri|sat|sun)\s+)?/i,
        "",
      )
      .trim() ?? "";
  const left = table(a.slice(0, x.index)),
    right = table(b.slice(0, y.index)).split("\n");
  if (!left || right.length > 160) return null;
  const items: Bill["items"] = [];
  const words = (s: string) =>
    s
      .toLowerCase()
      .replace(/(\d+)m1\b/g, "$1ml")
      .replace(/[^a-z0-9]/g, "");
  let rest = left,
    detached = false;
  while (right.length) {
    const row = right.shift()!;
    const lead = /^\d+\.\d\d$/.test(row);
    const line = lead ? (right.shift() ?? "") + " " + row : row;
    const m = /^([1-9]\d?) +(.+?) +(\d+\.\d\d)$/.exec(line);
    if (
      !m ||
      !/[a-z]/i.test(m[2]) ||
      !cents(m[3]) ||
      /\b(?:total|service|cash|tax|vat|paid)\b/i.test(m[2])
    )
      return null;
    detached ||= lead;
    const price = /\d+\.\d\d/.exec(rest);
    if (!price || price[0] !== m[3]) return null;
    const prefix = rest.slice(0, price.index).trim().split("\n").pop() ?? "";
    const competing = /^(\d+)(?: +|$)/.exec(prefix);
    if (competing && competing[1] !== m[1]) {
      const candidate = Array.isArray(visual?.line_items)
        ? visual.line_items[items.length]
        : null;
      if (
        !p.backupParser?.schemaValidated ||
        !(Number(visual?.confidence_score) >= 85) ||
        !supportedCurrency ||
        visual?.total !== Number(p.total) ||
        candidate?.quantity !== Number(m[1]) ||
        candidate.amount !== Number(m[3]) ||
        typeof candidate.description !== "string"
      )
        return null;
      const visualName = words(
        candidate.description.replace(
          new RegExp("^" + m[1] + " +(?:[×x] +)?"),
          "",
        ),
      );
      // Vision sometimes drops the serving size. Both optical labels must
      // still agree in full below. Never accept a different printed size.
      const sized = /^\d{2,4}m[l1] +([a-z].*)$/i.exec(m[2]);
      if (
        visualName !== words(m[2]) &&
        (!sized || visualName !== words(sized[1]) || visualName.length < 3)
      )
        return null;
    }
    const before = rest
      .slice(0, price.index)
      .trim()
      .replace(/^\d+\.?(?:\s+|$)/, "")
      .replace(/^\d+ +/, "");
    rest = rest.slice(price.index + price[0].length).trim();
    const label = before || rest.split("\n")[0];
    if (!before) rest = rest.slice(label.length).trim();
    if (words(label) !== words(m[2])) return null;
    items.push({
      description: m[1] + " × " + m[2].replace(/(\d+)m1\b/g, "$1ml"),
      amount: m[3],
    });
  }
  if (
    visual &&
    (!Array.isArray(visual.line_items) ||
      visual.line_items.length !== items.length)
  )
    return null;
  if (
    !detached ||
    rest ||
    items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(x[1])
  )
    return null;
  items.push({ description: x[2], amount: x[3] });
  return {
    ...p,
    merchantName: heading.join(" "),
    billDate: iso + "T00:00:00.000Z",
    items,
    subtotal: x[1],
    serviceCharge: null,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// A register can put the drink choice below its price and print the
// quantity only in the left margin. Compare the entire ordered table,
// including unpriced continuations, before avoiding another image read.
export function pairedMenuChoices(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    !p.total ||
    p.total !== h.total ||
    p.currency !== "USD" ||
    h.currency !== p.currency ||
    !p.tax ||
    p.tax !== h.tax ||
    !p.subtotal ||
    p.subtotal !== h.subtotal ||
    !p.merchantName ||
    !h.merchantName ||
    p.items.length < 2 ||
    p.items.length > 100 ||
    p.items.length !== h.items.length ||
    p.receiptText === h.receiptText ||
    !/Item Count:/i.test(p.receiptText)
  )
    return null;
  const clean = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const name = clean(p.merchantName),
    other = clean(h.merchantName);
  const diff = [...name].filter((c, i) => c !== other[i]);
  if (
    name.length !== other.length ||
    (name !== other &&
      (name.length < 12 ||
        diff.length !== 1 ||
        name.replace(/m/g, "n") !== other.replace(/m/g, "n")))
  )
    return null;
  function read(x: Bill) {
    const t = readLocalReceiptOcrText(x.receiptText)?.trim().replace(/\r/g, "");
    if (
      !t ||
      clean(t.split("\n")[0]) !== clean(x.merchantName!) ||
      x.currencyWarning ||
      x.currencyMentions.some((c) => c !== "USD") ||
      x.participants.length ||
      x.splitAllocations.length ||
      x.reviewOnlyItems?.length ||
      [x.tip, x.serviceCharge, x.discount, x.rounding].some(Number) ||
      classifyUnsettledPurchaseDocument(t) ||
      /\b(?:void|refund|discount|deposit|balance|payment|cash|unpaid|gratuity|service|tip|change|partial|reversal)\b/i.test(
        t,
      )
    )
      return null;
    const optics = readReceiptOpticalEvidence(x.receiptText);
    if (
      receiptDateDisagreements(optics).length ||
      hasConflictingReceiptTotalReading(optics)
    )
      return null;
    const parts = t.split(/^Item Count: *(\d+) *$/im);
    if (
      parts.length !== 3 ||
      (Number(parts[1]) && Number(parts[1]) !== x.items.length) ||
      /\$\d|^total\b/im.test(parts[0])
    )
      return null;
    const end =
      /^Subtotal(?: +|\nTax +)\$(\d+\.\d\d)\n(?:Tax +)?\$(\d+\.\d\d)\nGrand Total +\$(\d+\.\d\d)$/im.exec(
        parts[2],
      );
    if (
      !end ||
      end[1] !== x.subtotal ||
      end[2] !== x.tax ||
      end[3] !== x.total ||
      cents(end[1]) + cents(end[2]) !== cents(end[3]) ||
      /\$|\d+\.\d\d|\btotal\b/i.test(parts[2].slice(end.index + end[0].length))
    )
      return null;
    const lines = parts[2]
      .slice(0, end.index)
      .trim()
      .replace(/\n(?=\$\d+\.\d\d(?:\n|$))/g, " ")
      .split("\n");
    const rows: {
      label: string;
      count: boolean;
      amount: string;
      choice: string;
    }[] = [];
    for (const line of lines) {
      const m = /^(1 +)?([a-z][a-z '&.#*-]{1,90}) +\$(\d+\.\d\d)$/i.exec(line);
      if (!m) {
        const prev = rows.at(-1);
        if (!prev || prev.choice || !/^\p{L}[\p{L} '&-]{1,55}$/u.test(line))
          return null;
        prev.choice = line;
        continue;
      }
      const item = x.items[rows.length];
      if (
        !item ||
        clean(item.description) !== clean(m[2]) ||
        item.amount !== m[3] ||
        !cents(m[3]) ||
        (item.quantity != null && item.quantity !== 1)
      )
        return null;
      rows.push({ label: m[2], count: !!m[1], amount: m[3], choice: "" });
    }
    return rows.length === x.items.length &&
      rows.reduce((s, r) => s + cents(r.amount), 0) === cents(end[1])
      ? rows
      : null;
  }
  const a = read(p),
    b = read(h);
  if (
    !a ||
    !b ||
    !a.some((r) => r.choice) ||
    a.some(
      (r, i) =>
        !(r.count || b[i].count) ||
        r.amount !== b[i].amount ||
        clean(r.label) !== clean(b[i].label) ||
        clean(r.choice) !== clean(b[i].choice),
    )
  )
    return null;
  const items = a.map((r) => ({
    description: ("1 × " + r.label + " " + r.choice).trim(),
    amount: r.amount,
  }));
  return {
    ...p,
    items,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(35, p.confidence),
  };
}

// Keep the full store heading in receiptText. Use Clover’s established
// display name only when the entire difference is a numeric branch suffix.
export function receiptChainName(shop: string) {
  const branch = /^(.{3,64}?) +#\d{2,8}$/.exec(shop);
  if (!branch) return shop;
  const brand = summarizeMerchantText(shop);
  return brand.toLowerCase() === branch[1].toLowerCase() ? brand : shop;
}

// Counter-service checks often print the price beside a choice instead of
// its parent meal in one transcript. Compare labels and prices in order,
// independently of line breaks. Preserve repeated servings and choices.
export function pairedMealBundles(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    !p.currency ||
    p.currency !== h.currency ||
    !p.total ||
    (h.total && h.total !== p.total) ||
    !p.subtotal ||
    p.subtotal !== h.subtotal ||
    !p.tax ||
    p.tax !== h.tax ||
    cents(p.tax) + cents(p.subtotal) !== cents(p.total) ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        [x.tip, x.discount, x.serviceCharge, x.rounding].some(Number),
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (!a || !b || a === b || !/^server:/im.test(a)) return null;
  const norm = (s: string) =>
    s
      .normalize("NFD")
      .replace(/[\u0300-\u036f\s]/g, "")
      .toLowerCase();
  const similar = (x: string, y: string) => {
    const l = norm(x),
      r = norm(y);
    return (
      l === r ||
      (l.length >= 9 &&
        l.length === r.length &&
        l.replace(/[a-z]/g, "") === r.replace(/[a-z]/g, "") &&
        [...l].filter((c, i) => c !== r[i]).length === 1)
    );
  };
  const read = (text: string, source: string) => {
    if (
      classifyUnsettledPurchaseDocument(text) ||
      /\b(?:refund|void|change|discount|gratuity|tip|deposit|balance|partial)\b/i.test(
        text,
      )
    )
      return;
    const evidence = readReceiptOpticalEvidence(source);
    if (
      receiptDateDisagreements(evidence).length ||
      hasConflictingReceiptTotalReading(evidence)
    )
      return;
    const rows = text
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const shops = rows
      .slice(0, 5)
      .filter((s) => /^[a-z][a-z '&.-]{3,45} #\d{2,8}$/i.test(s));
    const start = rows.findIndex((s) => /^server:/i.test(s)),
      end = rows.findIndex((s) => /^subtotal\b/i.test(s));
    if (shops.length !== 1 || start < 1 || end <= start || end - start > 100)
      return;
    const names: string[] = [],
      prices: string[] = [],
      owners: number[] = [],
      starts: number[] = [];
    let group = 0;
    for (const row of rows.slice(start + 1, end)) {
      if (/^1 +[a-z]/i.test(row)) {
        group++;
        starts.push(names.length);
      }
      const label = row
        .replace(/(?:^|\s)(\d+)[.,] *(\d\d)$/, (_, d, c) => {
          owners.push(group);
          prices.push(d + "." + c);
          return "";
        })
        .trim();
      if (label) names.push(label);
    }
    return {
      shop: shops[0],
      names,
      prices,
      owners,
      starts,
      summary: rows.slice(end),
      evidence,
    };
  };
  const l = read(a, p.receiptText),
    r = read(b, h.receiptText);
  if (
    !l ||
    !r ||
    l.starts.join() !== r.starts.join() ||
    l.owners.some((owner, i) => owner !== i + 1) ||
    !similar(l.shop, r.shop) ||
    l.names.length !== r.names.length ||
    !l.names.every((s, i) => similar(s, r.names[i])) ||
    l.prices.join("|") !== r.prices.join("|") ||
    l.prices.length !== p.items.length ||
    !l.prices.every((v, i) => cents(v) > 0 && v === p.items[i].amount) ||
    l.prices.reduce((n, v) => n + cents(v), 0) !== cents(p.subtotal)
  )
    return null;
  if (
    l.shop !== r.shop &&
    !l.evidence.some((x) => x.text === l.shop && (x.confidence ?? 0) >= 0.97)
  )
    return null;
  for (const x of [l, r]) {
    const summary = x.summary.join(" ");
    if (
      !summary
        .toLowerCase()
        .startsWith("subtotal " + p.subtotal + " tax " + p.tax + " ") ||
      x.summary.filter((line) => /^(subtotal|tax)\b/i.test(line)).length !== 2
    )
      return null;
  }
  const total = l.summary.filter((s) => /^total /i.test(s)),
    paid = l.summary.filter((s) => /^(?:visa|mastercard|amex) /i.test(s));
  if (
    total.length !== 1 ||
    paid.length !== 1 ||
    ![...total, ...paid].every((s) => s.split(/ +/)[1] === p.total)
  )
    return null;
  // A truncated phone total is usable only as a prefix of the independently
  // balanced payable. Reject conflicting tenders or extra total rows.
  if (
    [l, r].some(
      (x) =>
        x.summary.filter((row) =>
          /^(?:[lt]otal|visa|mastercard|amex)\b/i.test(row),
        ).length !== 2,
    )
  )
    return null;
  const tail = r.summary
    .join("\n")
    .match(/^(?:total|lotal|visa|mastercard|amex) +\d+\.\d{1,2}$/gim);
  if (
    !tail ||
    tail.length !== 2 ||
    !/^([lt]otal) /i.test(tail[0]) ||
    !/^(visa|mastercard|amex) /i.test(tail[1]) ||
    !tail.every((s) => p.total!.startsWith(s.split(/ +/)[1]))
  )
    return null;
  const groups: { name: string; choices: string[] }[] = [];
  for (const row of l.names) {
    const m = /^1 +([a-z][a-z0-9 &'/-]{1,45})$/i.exec(row);
    if (m) groups.push({ name: m[1], choices: [] });
    else if (groups.length && /^[a-z][a-z0-9 &'/-]{1,45}$/i.test(row))
      groups[groups.length - 1].choices.push(row);
    else return null;
  }
  if (
    groups.length !== l.prices.length ||
    !groups.some((g) => g.choices.length >= 2)
  )
    return null;
  const items = groups.map(({ name, choices }, i) => {
    // Resolve an ounce suffix only when a repeated drink of the same size
    // and price has the complementary O/0 or Z/2 reading.
    const oz = /^(.+?) (\d{1,2}) ([O0][Z2])$/i.exec(name);
    if (
      oz &&
      groups.some(
        (g, j) =>
          j !== i &&
          l.prices[j] === l.prices[i] &&
          g.name.startsWith(oz[1] + " " + oz[2] + " ") &&
          / [O0][Z2]$/i.test(g.name) &&
          (/Z$/i.test(g.name) || /Z$/i.test(name)),
      )
    )
      name = oz[1] + " " + oz[2] + " OZ";
    const description =
      name +
      (choices.length > 1
        ? " (" + choices.join(", ") + ")"
        : choices.length
          ? " " + choices[0]
          : "");
    return { description, amount: l.prices[i] };
  });
  return {
    ...p,
    merchantName: receiptChainName(l.shop),
    items,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(55, p.confidence),
  };
}

// Abbreviated counter checks print TXTL (tax) and TOTL below the meal
// choices. A detached price belongs to the preceding product. Never
// charge again for a side without its own price.
export function recoverCounterChoices(
  p: Bill,
  raw: string,
  phone?: string,
): Bill {
  if (
    !phone ||
    p.total ||
    p.currencyWarning ||
    p.participants.length ||
    p.splitAllocations.length ||
    [p.tip, p.serviceCharge, p.rounding, p.discount].some(Number)
  )
    return p;
  const a = readLocalReceiptOcrText(raw),
    b = readLocalReceiptOcrText(phone);
  if (!a || !b || a === b) return p;
  function read(text: string) {
    if (
      classifyUnsettledPurchaseDocument(text) ||
      /\b(refund|void|discount|deposit|balance|partial|tip)\b/i.test(text)
    )
      return;
    const match =
      /^TXTL\s+(\d+\.\d\d)\s+TOTL\s+(\d+\.\d\d)\s+CASH\s+(?:CHNG\s+)?(\d+\.\d\d)(?:\s+CHNG)?\s*$/im.exec(
        text.trim(),
      );
    if (
      !match ||
      match.index + match[0].length !== text.trim().length ||
      cents(match[3]) < cents(match[2])
    )
      return;
    const rows = text
      .trim()
      .slice(0, match.index)
      .trim()
      .replace(/\r?\n(?=\d+\.\d\d$)/gm, " ")
      .split(/\r?\n/);
    const items: { name: string; amount: string; choices: string[] }[] = [];
    for (const source of rows) {
      const row = source.trim().replace(/^\d{1,3}p'? +/i, "");
      const priced = /^1 +([#a-z][a-z\d# &'-]{2,50}) +(\d+\.\d\d)$/i.exec(row);
      if (priced) {
        items.push({ name: priced[1], amount: priced[2], choices: [] });
        continue;
      }
      if (/\d+\.\d\d|\b(?:total|subtotal|tax|cash)\b/i.test(row)) return;
      if (!items.length) continue;
      if (/^(?:\d+ +)?1 +SUB FIXN$/i.test(row)) continue;
      if (!/^[a-z][a-z &/'-]{1,35}$/i.test(row)) return;
      items[items.length - 1].choices.push(row);
    }
    const sum = items.reduce((s, i) => s + cents(i.amount), 0);
    if (
      !items.some((i) => /^#\d+ /.test(i.name) && i.choices.length) ||
      sum + cents(match[1]) !== cents(match[2])
    )
      return;
    return {
      items,
      subtotal: (sum / 100).toFixed(2),
      tax: match[1],
      total: match[2],
      cash: match[3],
    };
  }
  const l = read(a),
    r = read(b);
  if (
    !l ||
    !r ||
    l.items.length !== r.items.length ||
    l.tax !== r.tax ||
    l.total !== r.total ||
    l.cash !== r.cash ||
    (p.tax && p.tax !== l.tax)
  )
    return p;
  const items = [];
  for (const [j, x] of l.items.entries()) {
    const y = r.items[j];
    if (
      x.amount !== y.amount ||
      JSON.stringify(x.choices) !== JSON.stringify(y.choices)
    )
      return p;
    if (x.name !== y.name) {
      // A damaged letter is recoverable only from another identical meal
      // with the same extension in both transcripts.
      const diff = [...x.name].filter((c, i) => c !== y.name[i]);
      if (
        x.name.length !== y.name.length ||
        diff.length !== 1 ||
        !/[a-z]/i.test(diff[0]) ||
        y.name[[...x.name].findIndex((c, i) => c !== y.name[i])] !== "#" ||
        !l.items.some(
          (z, k) =>
            z.name === x.name &&
            z.amount === x.amount &&
            r.items[k].name === x.name,
        )
      )
        return p;
    }
    items.push({
      description: [x.name, ...x.choices].join(" · "),
      amount: x.amount,
    });
  }
  return {
    ...p,
    items,
    subtotal: l.subtotal,
    tax: l.tax,
    total: l.total,
    deviceItemEvidence: phone,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(p.confidence, 40),
  };
}
