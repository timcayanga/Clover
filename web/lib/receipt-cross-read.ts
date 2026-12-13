import { receiptBranchBrand } from "./merchant-labels";
import { receiptNonMerchantText, receiptMetadataLine } from "../../shared/split-bill-experience";
import { suggestedUSPurchaseDate, pairedBrokenDate, pairedTicketDate } from "./receipt-date-evidence";
import { printedBusinessHeader, stackedBusinessHeader } from "./receipt-business-header";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  headingWitness,
  refineReceiptItemWords,
  readLocalReceiptOcrText,
  receiptDateDisagreements,
  readReceiptOpticalEvidence,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { receiptEditDistance } from "./receipt-paired-header";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";

const key = (s: string) =>
  s
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
const lines = (s: string) =>
  s
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
const cents = (n: unknown) => Math.round(Number(n) * 100);
const positive = (n: unknown) =>
  typeof n === "number" && n > 0 && n < 1e7 && cents(n) / 100 === n;
const close = (a: string, b: string) =>
  a === b ||
  (Math.min(a.length, b.length) >= 7 &&
    Math.max(a.length, b.length) <= 90 &&
    receiptEditDistance(a, b) <= 1);

// A provider heading can span several logo lines. Require a printed anchor
// and independent support for the continuation. Never promote an address.
export function crossReadHeading(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  const name = typeof v.merchant_raw === "string" ? v.merchant_raw.trim() : "";
  if (
    !h ||
    !p.total ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 90 ||
    !/^[\p{L}][\p{L} &'’.-]{5,69}$/u.test(name) ||
    /\b(?:address|street|road|avenue|phone|tax|receipt|order|payment|cashier|total|invoice|server|table|operated by)\b/i.test(
      name,
    ) ||
    !p.merchantName ||
    key(p.merchantName) === key(name) ||
    Number(p.total) !== v.total
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (!a || !b || a === b) return p;
  const left = lines(a).slice(0, 5),
    right = lines(b).slice(0, 5);
  const target = key(name),
    old = key(p.merchantName);
  const spans = (r: string[]) =>
    r.flatMap((_, i) => [1, 2, 3].map((n) => key(r.slice(i, i + n).join(" "))));
  const joined =
    target.endsWith(old) &&
    old.length >= 8 &&
    spans(right).includes(target) &&
    spans(left).some(
      (t) =>
        t.length >= 10 && target.endsWith(t) && target.length - t.length <= 2,
    );
  const handle = (t: string) =>
    t.split(/\s+/).some((x) => /^[@#]/.test(x) && key(x) === target);
  const social =
    handle(a) &&
    handle(b) &&
    close(key(left[0] ?? ""), target) &&
    close(key(right[0] ?? ""), target) &&
    key(left[1] ?? "") === old;
  const words = name.split(/ +/).map(key);
  const stacked =
    words.length === 3 &&
    words.every((w) => w.length >= 5) &&
    old === words[0] &&
    key(left[0] ?? "") === old &&
    close(key(right[0] ?? ""), old) &&
    words
      .slice(1)
      .every(
        (w, i) =>
          receiptEditDistance(key(left[i + 1] ?? "").slice(0, 90), w) <= 2 &&
          (key(right[i + 1] ?? "") === w ||
            (key(right[i + 1] ?? "").length >= 4 &&
              key(left[i + 1] ?? "").endsWith(key(right[i + 1] ?? "")))),
      ) &&
    key(right[2] ?? "") === words[2];
  if (!joined && !social && !stacked) return p;
  return {
    ...p,
    merchantName: name,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Faint prices may vanish on both OCR passes. Keep the provider's exact
// quoted prices as review suggestions only. Require both item sequences,
// the phone's final amount, two subtotals and at least one optical price.
export function recoverFadedCheck(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  if (
    !h ||
    p.total ||
    !h.total ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 85 ||
    !Array.isArray(v.line_items) ||
    v.line_items.length < 2 ||
    v.line_items.length > 60 ||
    !positive(v.total) ||
    !positive(v.subtotal) ||
    !positive(v.tax) ||
    Number(h.total) !== v.total ||
    cents(v.subtotal) + cents(v.tax) !== cents(v.total) ||
    v.currency !== p.currency ||
    h.currency !== p.currency ||
    !h.billDate ||
    h.billDate.slice(0, 10) !== v.transaction_date ||
    (p.billDate && p.billDate !== h.billDate) ||
    typeof v.merchant_raw !== "string" ||
    key(v.merchant_raw) !== key(p.merchantName ?? "") ||
    [v.tip, v.discount, v.service_charge, v.rounding].some(Number) ||
    (Array.isArray(v.split_allocations) && v.split_allocations.length) ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        [x.tip, x.discount, x.serviceCharge, x.rounding].some(Number) ||
        hasConflictingReceiptTotalReading(
          readReceiptOpticalEvidence(x.receiptText),
        ),
    )
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    a === b ||
    !lines(a)
      .slice(0, 5)
      .some((s) => key(s) === key(p.merchantName!))
  )
    return p;
  const sub = Number(v.subtotal).toFixed(2),
    total = Number(v.total).toFixed(2);
  if (
    [a, b].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        /\b(?:void|refund|unpaid|tip amount|gratuity|discount|deposit|change|credit|balance|service charge)\b/i.test(
          t,
        ) ||
        (t.match(/^subtotal\b/gim) ?? []).length !== 1 ||
        !lines(t).some(
          (s) => s.replace("$", "").toLowerCase() === "subtotal " + sub,
        ) ||
        (t.match(/^total\b/gim) ?? []).length !== 1 ||
        (t.match(/^tax\b/gim) ?? []).length !== 1 ||
        [...t.matchAll(/^(tax|total) +\$?(\d+\.\d\d) *$/gim)].some(
          (m) =>
            m[2] !==
            (m[1].toLowerCase() === "tax" ? Number(v.tax).toFixed(2) : total),
        ),
    )
  )
    return p;
  if (
    !lines(b).some((s) => s.replace("$", "").toLowerCase() === "total " + total)
  )
    return p;
  const rows = [a, b].map((t) => lines(t.split(/^subtotal\b/im)[0]));
  const items: Bill["items"] = [];
  let witnessed = false;
  for (const i of [...v.line_items].reverse()) {
    if (
      !i ||
      typeof i.description !== "string" ||
      !positive(i.amount) ||
      Number(i.quantity ?? 1) !== 1 ||
      (i.unit_price != null && i.unit_price !== i.amount) ||
      i.participant_allocations?.length ||
      (i.confidence_score ?? 0) < 85 ||
      /\b(?:tax|total|payment|cash|change|tip$|fee|discount|refund)\b/i.test(
        i.description,
      )
    )
      return p;
    const amount = i.amount.toFixed(2),
      name = key(i.description);
    if (
      name.length < 4 ||
      name.length > 80 ||
      typeof i.parser_evidence?.source_text !== "string" ||
      !i.parser_evidence.source_text.trim().endsWith(amount) ||
      key(i.parser_evidence.source_text) !== name + key(amount)
    )
      return p;
    for (const list of rows) {
      const line = list.pop() ?? "";
      const m = /^(.+?)(?: +\$(\d+(?:\.\d{0,2})?))?$/.exec(line);
      if (!m || !close(key(m[1]), name)) return p;
      if (m[2] === amount) witnessed = true;
      else if (
        m[2] &&
        (/\.\d\d$/.test(m[2]) ||
          (!amount.startsWith(m[2]) && String(Math.round(i.amount)) !== m[2]))
      )
        return p;
    }
    items.unshift({ description: i.description, amount });
  }
  if (
    !witnessed ||
    items.reduce((s, i) => s + cents(i.amount), 0) !== cents(sub) ||
    rows.some((r) => r.some((s) => /\$\d/.test(s)))
  )
    return p;
  return {
    ...p,
    items,
    subtotal: sub,
    total,
    tax: Number(v.tax).toFixed(2),
    billDate: h.billDate,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(30, p.confidence),
    backupParser: {
      ...p.backupParser,
      reason:
        "Some prices were faint. Check the suggested prices and tax before splitting.",
    },
  };
}

function cleanPair(p: Bill, h: Bill) {
  return [p, h].every(
    (x) =>
      !x.currencyWarning &&
      !x.participants.length &&
      !x.splitAllocations.length &&
      !x.reviewOnlyItems?.length &&
      ![x.tip, x.discount, x.rounding, x.serviceCharge].some(Number) &&
      !hasConflictingReceiptTotalReading(
        readReceiptOpticalEvidence(x.receiptText),
      ),
  );
}
const forbidden =
  /\b(?:refund|void|deposit|unpaid|discount|tender|payment|balance|change|cash|tip|gratuity|service charge|credit|gift card|partial|suggested)\b/i;

// Some restaurants repeat the brand on a menu item. When a damaged
// heading differs by one letter, the repeated name can settle the spelling.
// Require two independent full price sequences before skipping backup.
export function pairedFoodCheck(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !p.total ||
    p.total !== h.total ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    p.currency !== "USD" ||
    h.currency !== p.currency ||
    !p.merchantName ||
    !h.merchantName ||
    !/^Food +\$/im.test(p.receiptText) ||
    !cleanPair(p, h)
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
        forbidden.test(t) ||
        classifyUnsettledPurchaseDocument(t) ||
        (t.match(/^total\b/gim) ?? []).length !== 1,
    )
  )
    return null;
  const header = /^\d+ +Guests? +Server:.*$/im;
  const split = [a, b].map((t) => t.split(header));
  if (split.some((s) => s.length !== 2 || /\$\d/.test(s[0]))) return null;
  const primary = lines(split[0][1]),
    phone = lines(split[1][1]);
  const end = primary.indexOf("Total $" + p.total),
    other = phone.indexOf("Total $" + p.total);
  if (
    end < 4 ||
    end > 62 ||
    other < 4 ||
    other > 124 ||
    [primary.slice(end + 1), phone.slice(other + 1)].some((r) =>
      r.some((s) => /\d+\.\d\d/.test(s)),
    )
  )
    return null;
  const printed = primary
    .slice(0, end)
    .map((s) => /^(.+?) +\$(\d{1,6}\.\d\d)$/.exec(s));
  const paired = phone.slice(0, other);
  const brand = h.merchantName.replace(/ +(['’]s)\b/i, "$1");
  const suffix = key(brand.split(/ +/).pop() ?? "");
  if (
    !close(key(brand), key(p.merchantName)) ||
    !lines(split[0][0]).some((l) => key(l) === key(p.merchantName!)) ||
    !lines(split[1][0]).some((l) => key(l) === key(brand))
  )
    return null;
  let anchored = key(brand) === key(p.merchantName),
    subtotal = "",
    tax = "";
  const items: Bill["items"] = [];
  for (const [i, m] of printed.entries()) {
    if (!m || !cents(m[2])) return null;
    const s = paired.shift() ?? "";
    const name =
      s === "$" + m[2]
        ? paired.shift()
        : s.endsWith(" $" + m[2])
          ? s.slice(0, -m[2].length - 2)
          : null;
    if (!name) return null;
    if (i === end - 2 || i === end - 1) {
      if (name !== m[1] || name !== (i === end - 2 ? "Food" : "Tax"))
        return null;
      if (name === "Food") subtotal = m[2];
      else tax = m[2];
      continue;
    }
    if (
      !/^[\p{L}][\p{L} '&.()-]{1,80}$/u.test(name) ||
      /\b(?:food|tax|total|subtotal)\b/i.test(name)
    )
      return null;
    const repeated = suffix.length >= 5 && key(name.split(" ")[0]) === suffix;
    if (
      key(name) !== key(m[1]) &&
      !(repeated && close(key(name), key(m[1])) && s.endsWith(" $" + m[2]))
    )
      return null;
    anchored ||= repeated;
    items.push({ description: name, amount: m[2] });
  }
  if (
    !anchored ||
    paired.length ||
    items.reduce((n, i) => n + cents(i.amount), 0) !== cents(subtotal) ||
    cents(subtotal) + cents(tax) !== cents(p.total) ||
    [p, h].some((x) => x.tax && x.tax !== tax)
  )
    return null;
  return {
    ...p,
    merchantName: brand,
    subtotal,
    tax,
    items,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// A guest check may show an amount due above blank gratuity and signature
// fields. Recover the editable charges only. Never infer a tip or settlement.
export function recoverGuestCheck(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  if (
    !h ||
    p.total ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 85 ||
    !Array.isArray(v.line_items) ||
    v.line_items.length < 2 ||
    v.line_items.length > 60 ||
    !positive(v.total) ||
    !positive(v.tax) ||
    !positive(v.subtotal) ||
    cents(v.subtotal) + cents(v.tax) !== cents(v.total) ||
    p.currency !== v.currency ||
    h.currency !== p.currency ||
    !cleanPair(p, h) ||
    [v.tip, v.service_charge, v.discount, v.rounding].some(Number) ||
    (Array.isArray(v.split_allocations) && v.split_allocations.length)
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (!a || !b || a === b) return p;
  const total = Number(v.total).toFixed(2),
    tax = Number(v.tax).toFixed(2),
    subtotal = Number(v.subtotal).toFixed(2);
  if (
    [p, h].some(
      (x) => (x.total && x.total !== total) || (x.tax && x.tax !== tax),
    )
  )
    return p;
  const read = (s: string) => {
    const m =
      /^TAX +(\d{1,2}(?:\.\d{1,3})?)% +(\d+\.\d\d)\nPAYMENT DUE +\$(\d+) *(\.\d\d)\nGRATUITY\nTOTAL\nROOM #\nPRINT NAME\s*$/im.exec(
        s,
      );
    if (
      !m ||
      m.index + m[0].length !== s.length ||
      m[2] !== tax ||
      m[3] + m[4] !== total ||
      Math.round((cents(subtotal) * Number(m[1])) / 100) !== cents(tax) ||
      forbidden.test(s.slice(0, m.index)) ||
      classifyUnsettledPurchaseDocument(s)
    )
      return null;
    const head = lines(s.slice(0, m.index));
    const last = head.pop();
    if (!last) return null;
    if (/^subtotal$/i.test(last)) {
      if (!(head.pop() ?? "").endsWith(" " + subtotal)) return null;
    } else if (!last.toLowerCase().endsWith("subtotal " + subtotal))
      return null;
    const first = head.findIndex((l) => /^1 +.*\d+\.\d\d$/.test(l));
    if (first < 1 || head.slice(0, first).some((l) => /\d+\.\d\d/.test(l)))
      return null;
    const rows: { name: string; amount: string }[] = [];
    for (const l of head.slice(first)) {
      const r = /^1 +(?:([\p{L} '&.-]+) +)?(\d+\.\d\d)$/u.exec(l);
      if (r) rows.push({ name: r[1] ?? "", amount: r[2] });
      else if (rows.length && /^[\p{L} '&.-]{2,60}$/u.test(l))
        rows[rows.length - 1].name = (
          rows[rows.length - 1].name +
          " " +
          l
        ).trim();
      else return null;
    }
    return { rows, head: head.slice(0, first), rate: m[1] };
  };
  const l = read(a),
    r = read(b);
  if (
    !l ||
    !r ||
    l.rate !== r.rate ||
    l.rows.length !== v.line_items.length ||
    r.rows.length !== l.rows.length
  )
    return p;
  const items: Bill["items"] = [];
  for (const [i, row] of l.rows.entries()) {
    const phone = r.rows[i],
      item = v.line_items[i];
    if (
      !item ||
      typeof item.description !== "string" ||
      Number(item.quantity) !== 1 ||
      item.participant_allocations?.length ||
      !cents(row.amount) ||
      row.amount !== phone.amount ||
      Number(row.amount) !== item.amount ||
      (item.unit_price != null && item.unit_price !== item.amount) ||
      !close(key(row.name), key(phone.name)) ||
      receiptEditDistance(key(phone.name), key(item.description).slice(0, 90)) >
        Math.min(2, Math.floor(key(phone.name).length / 7))
    )
      return p;
    items.push({ description: "1 × " + phone.name, amount: row.amount });
  }
  if (items.reduce((s, i) => s + cents(i.amount), 0) !== cents(subtotal))
    return p;
  items.push({ description: "Tax " + l.rate + "%", amount: tax });
  let merchantName = p.merchantName,
    billDate = p.billDate;
  const brand = typeof v.merchant_raw === "string" ? v.merchant_raw.trim() : "";
  const venue = r.head.findIndex(
    (s, i) => close(key(s), key(brand)) && i + 1 < r.head.length,
  );
  // Ignore a detached one- or two-character fragment only if the other
  // header directly connects the same brand and venue.
  const place =
    r.head.slice(venue + 1, venue + 3).find((line) => line.length > 2) ?? "";
  if (
    venue >= 0 &&
    /^[A-Z][A-Z &'’-]{4,60}$/i.test(brand) &&
    /^[A-Z][A-Z ]{5,44}$/.test(place) &&
    !forbidden.test(place) &&
    !/\b(?:server|guest|check|table|cashier|address|receipt|invoice|order|street|road|avenue)\b/i.test(
      place,
    ) &&
    l.head.some(
      (s, i) =>
        key(s).endsWith(key(brand)) &&
        key((l.head[i + 1] ?? "").replace(/^\d+% +/, "")) === key(place),
    )
  )
    merchantName = brand + " " + place;
  const date = String(v.transaction_date ?? "");
  if (
    !billDate &&
    /^20\d\d-\d\d-\d\d$/.test(date) &&
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().startsWith(date)
  ) {
    const stamp = (rows: string[]) =>
      rows.flatMap((s) => {
        const m =
          /^([A-Z]{3})([O0-3]\d)['"]([0-9]{2}) +\d{1,2}:\d\d[AP]M$/i.exec(s);
        return m ? [m[1].toUpperCase() + m[2].replace(/O/i, "0") + m[3]] : [];
      });
    const month = "JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC".slice(
      (Number(date.slice(5, 7)) - 1) * 3,
      Number(date.slice(5, 7)) * 3,
    );
    if (
      [l, r].every(
        (x) =>
          stamp(x.head).join() === month + date.slice(8) + date.slice(2, 4),
      )
    )
      billDate = date + "T00:00:00.000Z";
  }
  return {
    ...p,
    merchantName,
    billDate,
    items,
    total,
    tax,
    subtotal,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(30, p.confidence),
    backupParser: {
      ...p.backupParser,
      reason: "Check the amount due and any gratuity before splitting.",
    },
  };
}

// Menu indexes belong in the raw receipt. Only shorten a whole consistently
// numbered menu with distinct names, or a code printed apart from its name
// in the second reading. Protect product sizes and mixed numbering.
export function simplifyMenuIndexes(p: Bill, h?: Bill | null): Bill {
  if (
    !h ||
    !p.total ||
    !p.items.length ||
    p.items.length > 100 ||
    !p.items.every(
      (i) =>
        /^(?:#\d+-|\d{1,3}\.\d? )/.test(i.description) &&
        (!i.quantity || i.quantity === 1),
    ) ||
    !cleanPair(p, h)
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (!a || !b || a === b || !/(?:restaurant|dine in|table|cuisine)/i.test(a))
    return p;
  const labels = lines(b).map((s) => key(s.replace(/ +\$?\d+\.\d\d$/, "")));
  const codes = new Set<string>(),
    names = new Set<string>();
  const items: Bill["items"] = [];
  let format = "";
  for (const i of p.items) {
    const numbered = /^(\d{1,3}\.\d?) +([A-Za-z][A-Za-z '&()-]{2,79})$/.exec(
      i.description,
    );
    const detached =
      /^(#\d{1,3}-(?:[A-Z]\.){2,8}) +- +([A-Za-z][A-Za-z '&()-]{2,79})$/.exec(
        i.description,
      );
    const m = numbered ?? detached;
    if (
      !m ||
      !i.amount ||
      !cents(i.amount) ||
      /^(?:oz|fl oz|lb|kg|ml|cl|liter|litre|inch|inches|pack|pcs?|percent|proof|g|l|ct)\b/i.test(
        m[2],
      )
    )
      return p;
    const style = detached ? "code" : m[1].endsWith(".") ? "index" : "section";
    if ((format && format !== style) || codes.has(m[1]) || names.has(key(m[2])))
      return p;
    format = style;
    codes.add(m[1]);
    names.add(key(m[2]));
    const exact = (s: string) =>
      labels.filter((l) => l === key(s)).length === 1;
    if (
      detached
        ? !exact(m[1]) || !exact(m[2])
        : !exact(i.description) &&
          !labels.some((l) => /^\d/.test(l) && l.endsWith(key(i.description)))
    )
      return p;
    const priced = lines(a.replace(/\n(?=\$\d+\.\d\d(?:\n|$))/g, " ")).filter(
      (s) => {
        const r = /^(.+?) +\$?(\d+\.\d\d)$/.exec(s);
        return (
          r &&
          r[2] === i.amount &&
          key(r[1].replace(/^\d+ +(?=\d+\.)/, "")) === key(i.description)
        );
      },
    );
    if (priced.length !== 1) return p;
    const title = /^[^()]+\([^()]+$/.test(m[2]) ? m[2] + ")" : m[2];
    items.push({ ...i, description: title });
  }
  if (format !== "code" && items.length < 3) return p;
  return {
    ...p,
    items,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Restore a lost quantity column only when the whole table has a printed
// count on each line, a multi-unit purchase and matching phone labels.
export function restoreMenuCounts(p: Bill, h?: Bill | null): Bill {
  if (
    !h ||
    !p.total ||
    p.items.length < 2 ||
    p.items.length > 100 ||
    !p.items.some((i) => Number(i.quantity) > 1) ||
    !p.items.every(
      (i) =>
        Number.isInteger(i.quantity) &&
        Number(i.quantity) > 0 &&
        Number(i.quantity) < 100 &&
        i.amount &&
        /^[A-Z]/.test(i.description),
    ) ||
    !cleanPair(p, h)
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (!a || !b || a === b) return p;
  const head = a.split(/^subtotal\s*:?/im);
  if (head.length !== 2) return p;
  const subtotal = p.items.reduce((s, i) => s + cents(i.amount), 0);
  if (
    cents(head[1].trim().split(/\s/)[0].replace(/^\$/, "")) !== subtotal ||
    subtotal + cents(p.tax) !== cents(p.total)
  )
    return p;
  const primary = lines(head[0]).slice(-p.items.length),
    phone = lines(b);
  const normalize = (s: string) => key(s).replace(/0/g, "o");
  for (const [j, i] of p.items.entries()) {
    const m = /^(\d+) +(.+?) +\$?(\d+\.\d\d)$/.exec(primary[j] ?? "");
    if (
      !m ||
      Number(m[1]) !== i.quantity ||
      key(m[2]) !== key(i.description) ||
      m[3] !== i.amount
    )
      return p;
    const matches = phone.flatMap((line) => {
      const row = /^(\d+) +(.+?)(?: +\$?(\d+\.\d\d))?$/.exec(line);
      return row &&
        Number(row[1]) === i.quantity &&
        normalize(row[2]) === normalize(i.description)
        ? [row]
        : [];
    });
    if (matches.length !== 1 || (matches[0][3] && matches[0][3] !== i.amount))
      return p;
  }
  return {
    ...p,
    items: p.items.map((i) => ({
      ...i,
      description: i.quantity + " × " + i.description,
    })),
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Recheck the final list, since device recovery can replace the merged items.
// A provider may corroborate printed spelling, but must never change the price.
// Prefer a reviewable printed date to the upload day when an independent
// visual transcript confirms every digit and the phone differs by one day
// digit. Never replace an existing date or authorize a split on this basis.
function disputedRegisterDate(
  raw: string,
  a: string,
  b: string,
  v: Record<string, unknown>,
) {
  const visual = (v.parser_evidence as { source_text?: unknown } | undefined)
    ?.source_text;
  if (typeof visual !== "string" || typeof v.transaction_date !== "string")
    return;
  const stamp = (text: string) => {
    const hits = [
      ...text.matchAll(
        /^\s*Date:\s*(\d\d\/\d\d\/\d{2}(?:\d{2})?)\s+Ti[mn]e:\s*(\d{1,2}:\d\d)/gim,
      ),
    ];
    return hits.length === 1 ? hits[0] : undefined;
  };
  const local = stamp(a),
    device = stamp(b),
    seen = stamp(visual);
  if (
    !local ||
    !device ||
    !seen ||
    local[1] !== seen[1] ||
    local[2] !== seen[2] ||
    device[2] !== local[2] ||
    local[1].slice(0, 3) !== device[1].slice(0, 3) ||
    local[1].slice(5) !== device[1].slice(5) ||
    [...local[1]].filter((c, i) => c !== device[1][i]).length !== 1
  )
    return;
  const iso = suggestedUSPurchaseDate(a, true);
  if (
    !iso ||
    iso.slice(0, 10) !== v.transaction_date ||
    Date.parse(iso) > Date.now() + 86400000 ||
    suggestedUSPurchaseDate(visual, true) !== iso
  )
    return;
  const evidence = readReceiptOpticalEvidence(raw);
  if (receiptDateDisagreements(evidence).length) return;
  const boxes = evidence.filter(
    (x) => x.text.replace(/ /g, "").toLowerCase() === "date:" + local[1],
  );
  if (
    boxes.length === 1 &&
    boxes[0].dateDigitsClear &&
    (boxes[0].minimumCharacterConfidence ?? 0) >= 0.99
  )
    return iso;
}

// Some registers print the extended price even for multiple servings.
// A visual model can multiply that price again and cause the entire table
// to be discarded. Only recover if both complete printed sequences balance.
function recoverExtendedMenu(
  p: Bill,
  a: string,
  b: string,
  phone: string,
  visual: unknown[],
) {
  if (
    p.items.length ||
    !p.subtotal ||
    !p.tax ||
    !p.total ||
    p.currencyWarning ||
    visual.length < 2 ||
    visual.length > 60 ||
    [p.serviceCharge, p.tip, p.discount, p.rounding].some(Number) ||
    cents(p.subtotal) + cents(p.tax) !== cents(p.total)
  )
    return;
  const table = (text: string) => {
    if (
      classifyUnsettledPurchaseDocument(text) ||
      /\b(?:refund|discount|void|gratuity|deposit|service charge)\b/i.test(text)
    )
      return;
    const rows = lines(text.replace(/\n *(?=\d+\.\d\d *(?:\n|$))/g, " "));
    const sub = rows.findIndex((x) => /^subtotal\s/i.test(x));
    if (
      sub < 0 ||
      rows.filter((x) => /^total(?: due)?\s/i.test(x)).length !== 1
    )
      return;
    const summary = rows
      .slice(sub, sub + 3)
      .join("|")
      .match(
        /^subtotal +(\d+\.\d\d)\|tax +(\d+\.\d\d)\|total(?: due)? +(\d+\.\d\d)$/i,
      );
    if (
      !summary ||
      [p.subtotal, p.tax, p.total].some(
        (v, i) => cents(v) !== cents(summary[i + 1]),
      )
    )
      return;
    const items = [];
    for (const row of rows.slice(0, sub)) {
      const m = /^([1-9]\d?) +([a-z][a-z0-9 '&/-]{1,70}) +(\d+\.\d\d)$/i.exec(
        row,
      );
      if (m)
        items.push({ qty: Number(m[1]), name: m[2], amount: m[3], detail: "" });
      else if (items.length) {
        const prev = items[items.length - 1];
        if (
          prev.detail ||
          !/\b(?:with|w\/)$/i.test(prev.name) ||
          !/^[1-9]\d? (?:glasses|glass|cups?|plates?|bowls?|straws?|forks?|spoons?)$/i.test(
            row,
          )
        )
          return;
        prev.detail = row;
      }
    }
    return items.length === visual.length &&
      items.reduce((sum, i) => sum + cents(i.amount), 0) === cents(p.subtotal)
      ? items
      : undefined;
  };
  const left = table(a),
    right = table(b);
  if (!left || !right) return;
  let multiplied = false;
  const items = [];
  for (const [j, row] of left.entries()) {
    const other = right[j],
      v = visual[j] as {
        description?: unknown;
        quantity?: unknown;
        amount?: unknown;
        unit_price?: unknown;
        parser_evidence?: { source_text?: unknown };
      } | null;
    if (
      !v ||
      typeof v.description !== "string" ||
      v.description.length > 100 ||
      v.quantity !== row.qty ||
      !positive(v.amount) ||
      row.amount !== other.amount ||
      row.qty !== other.qty ||
      row.detail !== other.detail
    )
      return;
    const detail = row.detail ? " " + row.detail : "";
    if (!v.description.endsWith(detail)) return;
    const name = v.description.slice(0, v.description.length - detail.length);
    if (
      !/^[a-z][a-z0-9 '&/-]{1,70}$/i.test(name) ||
      v.parser_evidence?.source_text !==
        row.qty +
          " " +
          name +
          " " +
          row.amount +
          (row.detail ? "\n" + row.detail : "")
    )
      return;
    const words = key(name),
      l = key(row.name),
      r = key(other.name);
    if (
      words !== l &&
      words !== r &&
      !name
        .split(/ +/)
        .every((word) =>
          [row.name, other.name].some((label) =>
            label.toLowerCase().split(/ +/).includes(word.toLowerCase()),
          ),
        )
    )
      return;
    if (
      [l, r].some(
        (w) =>
          w !== words &&
          (words.length < 7 || receiptEditDistance(w, words) !== 1),
      ) ||
      (l === r && words !== l) ||
      [l, r].some((w) => w.replace(/\D/g, "") !== words.replace(/\D/g, ""))
    )
      return;
    if (cents(v.amount) !== cents(row.amount)) {
      if (
        row.qty < 2 ||
        !positive(v.unit_price) ||
        cents(v.unit_price) !== cents(row.amount) ||
        cents(v.amount) !== row.qty * cents(row.amount)
      )
        return;
      multiplied = true;
    }
    items.push({
      description: (row.qty > 1 ? row.qty + " × " : "") + name + detail,
      amount: row.amount,
    });
  }
  if (multiplied)
    return {
      ...p,
      items,
      deviceItemEvidence: phone,
      requiresReview: true,
      itemAmountsNeedReview: true,
      confidence: Math.min(45, p.confidence),
    };
}

export function reviewFinalRead(
  p: Bill,
  original: string,
  phone: string | undefined,
  v?: Record<string, unknown>,
  defaultCurrency?: string,
): Bill {
  if (
    !v ||
    !phone ||
    !p.backupParser?.schemaValidated ||
    !positive(v.total) ||
    cents(v.total) !== cents(p.total)
  )
    return p;
  const a = readLocalReceiptOcrText(original),
    b = readLocalReceiptOcrText(phone);
  if (!a || !b || a === b) return p;
  let result = p;
  if (!p.billDate && !p.currencyWarning && p.currency === "USD") {
    const billDate = disputedRegisterDate(original, a, b, v);
    if (billDate) {
      result = {
        ...p,
        billDate,
        deviceItemEvidence: phone,
        requiresReview: true,
        confidence: Math.min(40, p.confidence),
      };
    }
  }
  // A single symbol between a quantity and price can be a damaged glyph.
  // Preserve the original evidence and ask before assigning conflicting money.
  if (
    p.currency === "EUR" &&
    !p.currencyWarning &&
    typeof v.currency === "string" &&
    /^[A-Z]{3}$/.test(v.currency) &&
    !["EUR", "XXX"].includes(v.currency) &&
    (a.match(/€/g) || []).length === 1 &&
    /^\s*\d{1,2} +€ *\d+[.,]\d\d\s*$/m.test(a) &&
    !/\bEUR(?:OS?)?\b/i.test(a + b) &&
    !b.includes("€")
  ) {
    // A weak symbol in a quantity-only box is insufficient to switch
    // currencies. Preserve the dispute and the original optical evidence.
    const symbols = readReceiptOpticalEvidence(original).filter((x) =>
      x.text.includes("€"),
    );
    const box = symbols[0];
    const quantity = box?.text.match(/^(\d{1,2}) *€$/)?.[1];
    const useDefault =
      defaultCurrency === v.currency &&
      symbols.length === 1 &&
      quantity &&
      (box.confidence ?? 1) < 0.8 &&
      box.alternatives?.some(
        (x) => x.text.trim() === quantity && (x.confidence ?? 0) >= 0.7,
      );
    result = {
      ...p,
      ...(useDefault
        ? { currency: v.currency, currencySource: "user_default" as const }
        : {}),
      currencyWarning: "Check the currency before splitting this bill.",
      requiresReview: true,
      confidence: Math.min(35, p.confidence),
    };
  }
  if (
    !Array.isArray(v.line_items) ||
    v.line_items.length > 120 ||
    p.items.length > 120
  )
    return result;
  const extended = recoverExtendedMenu(result, a, b, phone, v.line_items);
  if (extended) return extended;
  const recovered = disputedCurrencyItems(result, b, v);
  if (recovered) {
    // A lone low-confidence euro glyph beside a quantity can be scanner
    // noise. Only release the currency warning after the entire independent
    // item table balances, both headers locate the purchase in the US and
    // the default, visual currency and unambiguous month-first date agree.
    const usVenue =
      /\b(?:United States(?: of America)?|Las Vegas|New York City|San Francisco|Los Angeles|Chicago|Miami Beach)\b/i;
    const venue = (s: string) =>
      lines(s).slice(0, 5).join(" ").match(usVenue)?.[0].toLowerCase();
    const place = venue(a);
    const stamp = /\b(0[1-9]|1[012])\/(1[3-9]|2\d|3[01])\/(20\d\d)\b/.exec(a);
    if (
      result !== p &&
      !p.currencyMentions?.some((c) => c !== "EUR") &&
      p.currency === "EUR" &&
      !p.currencyWarning &&
      result.currencySource === "user_default" &&
      result.currency === "USD" &&
      defaultCurrency === "USD" &&
      v.currency === "USD" &&
      place &&
      place === venue(b) &&
      stamp &&
      b.includes(stamp[0]) &&
      v.transaction_date === stamp[3] + "-" + stamp[1] + "-" + stamp[2] &&
      !/\b(?:exchange|conversion|foreign|CAD|AUD|GBP|CHF|MXN)\b/i.test(a + "\n" + b)
    ) {
      return {
        ...recovered,
        currencyWarning: null,
        currencySource: "receipt_location",
        requiresReview: true,
        itemAmountsNeedReview: true,
      };
    }
    return recovered;
  }
  const visual = v.line_items,
    printed = lines(a),
    device = lines(b);
  const items = p.items.map((item) => {
    const price = cents(item.amount);
    // A single drink can have an unpriced spirit underneath. Keep the
    // serving count. Require the visual quote and both optical positions.
    if (
      p.items.length === 1 &&
      visual.length === 2 &&
      price > 0 &&
      /\b(?:mojito|cocktail|margarita|martini|highball|daiquiri)/i.test(
        item.description,
      )
    ) {
      const [drink, modifier] = visual;
      const detail = modifier?.description;
      const amount = (price / 100).toFixed(2);
      const quote = item.description + " " + amount;
      if (
        drink?.description === item.description &&
        cents(drink.amount) === price &&
        drink.parser_evidence?.source_text === quote &&
        modifier?.amount == null &&
        modifier?.unit_price == null &&
        modifier?.quantity == null &&
        typeof detail === "string" &&
        /^[a-z][a-z '-]{5,35}$/i.test(detail) &&
        !receiptMetadataLine(detail, a, null) &&
        modifier.parser_evidence?.source_text === detail &&
        printed.some(
          (s, j) =>
            s === quote &&
            printed[j + 1] === detail &&
            /^(?:tax|sub.?total)/i.test(printed[j + 2] ?? ""),
        ) &&
        device.some(
          (s, j) =>
            s.endsWith(" " + amount) &&
            receiptEditDistance(key(s), key(quote)) <= 1 &&
            receiptEditDistance(key(device[j + 1] ?? ""), key(detail)) <= 1 &&
            /^(?:tax|sub.?total)/i.test(device[j + 2] ?? ""),
        )
      ) {
        return { ...item, description: item.description + " · " + detail };
      }
    }

    // Several dishes can share a price. A split inside one word is
    // recoverable when the full priced label identifies just one dish.
    if (
      price > 0 &&
      /^[a-z]+ [a-z]+$/i.test(item.description) &&
      Number(item.quantity ?? 1) === 1
    ) {
      const name = item.description.replace(" ", "");
      const amount = (price / 100).toFixed(2);
      const quote = "1 " + name + " " + amount;
      if (
        name.length >= 6 &&
        printed.includes(quote) &&
        device.includes("1 " + item.description + " " + amount) &&
        p.items.filter((i) => key(i.description) === key(name)).length === 1 &&
        visual.filter(
          (row) =>
            row?.quantity === 1 &&
            row.description === name &&
            positive(row.amount) &&
            cents(row.amount) === price &&
            row.parser_evidence?.source_text === quote,
        ).length === 1
      ) {
        return { ...item, description: name };
      }
    }
    if (
      price <= 0 ||
      p.items.filter((i) => cents(i.amount) === price).length !== 1
    )
      return item;
    const candidates = visual.filter(
      (i) => i && positive(i.amount) && cents(i.amount) === price,
    );
    if (candidates.length !== 1) return item;
    const row = candidates[0],
      name = row.description;
    if (
      typeof name !== "string" ||
      !/^[A-Za-z][A-Za-z '’-]{5,59}$/.test(name) ||
      row.quantity !== 1 ||
      Number(item.quantity ?? 1) !== 1 ||
      !(row.confidence_score >= 90)
    )
      return item;
    const old = key(item.description),
      next = key(name);
    if (
      old.length !== next.length ||
      old === next ||
      !close(old, next) ||
      !device.some((l) => key(l) === "1" + old)
    )
      return item;
    const quote = String(row.parser_evidence?.source_text ?? "")
      .trim()
      .replace(/^"|"$/g, "");
    if (
      !printed.includes(quote) ||
      quote !== "1 " + name + " " + (price / 100).toFixed(2) ||
      printed.filter((l) => l.endsWith(" " + (price / 100).toFixed(2)))
        .length !== 1
    )
      return item;
    if (p.items.some((i) => key(i.description) === next)) return item;
    return { ...item, description: name };
  });
  return items.some((i, j) => i !== p.items[j])
    ? {
        ...result,
        items,
        deviceItemEvidence: phone,
        requiresReview: true,
        confidence: Math.min(45, result.confidence),
      }
    : result;
}

// A price can run into the end of a product name. Prefer the longer
// printed price only with an independent label, a unique row, and the
// printed subtotal and tax. Never infer the missing digits from the sum.
export function recoverJoinedPrice(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  if (
    !h ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 85 ||
    !Array.isArray(v.line_items) ||
    v.line_items.length < 3 ||
    v.line_items.length > 100 ||
    !positive(v.total) ||
    !positive(v.subtotal) ||
    !positive(v.tax) ||
    cents(v.subtotal) + cents(v.tax) !== cents(v.total) ||
    [v.tip, v.discount, v.service_charge, v.rounding].some(Number) ||
    [p, h].some(
      (x) =>
        x.currency !== v.currency ||
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        (x.total && cents(x.total) !== cents(v.total)) ||
        [x.tip, x.discount, x.serviceCharge, x.rounding].some(Number),
    )
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    a === b ||
    [a, b].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        /\b(?:refund|void|coupon|discount|deposit|tip)\b/i.test(t),
    )
  )
    return p;
  const recap = [
    ...a.matchAll(
      /^SUBTOT(?:AL)? +(\d+\.\d\d)\nTAX +(\d+\.\d\d)\nTOTAL +(\d+\.\d\d)$/gim,
    ),
  ];
  if (recap.length !== 1) return p;
  const [, subtotal, tax, total] = recap[0];
  if (
    cents(subtotal) !== cents(v.subtotal) ||
    cents(tax) !== cents(v.tax) ||
    cents(total) !== cents(v.total) ||
    !b.includes(subtotal) ||
    !b.includes(tax) ||
    !b.replace(/(\d)-(\d\d)\b/g, "$1.$2").includes(total)
  )
    return p;
  if (
    p.items.length &&
    p.items.every((i) => positive(Number(i.amount))) &&
    p.items.reduce((s, i) => s + cents(i.amount), 0) === cents(subtotal)
  )
    return p;
  const printed = a.slice(0, recap[0].index),
    items: Bill["items"] = [];
  const serverKey = key(printed),
    phoneKey = key(b);
  let repairs = 0,
    anchors = 0;
  const joined = lines(b)
    .map((s) => /^([A-Za-z][A-Za-z '’-]{6,})(\d+\.\d\d)$/.exec(s))
    .filter((m): m is RegExpExecArray => !!m);
  for (const row of v.line_items) {
    if (
      !row ||
      typeof row.description !== "string" ||
      !key(row.description) ||
      !positive(row.amount) ||
      row.participant_allocations?.length ||
      (row.quantity != null &&
        (!Number.isSafeInteger(row.quantity) || row.quantity <= 0))
    )
      return p;
    let description = row.description,
      amount = Number(row.amount).toFixed(2);
    const candidates = joined.filter(
      ([, name, price]) =>
        price.length > amount.length &&
        price.endsWith(amount) &&
        key(description).startsWith(key(name)) &&
        serverKey.includes(key(name)) &&
        key(name).length >= 8,
    );
    if (candidates.length) {
      if (
        candidates.length !== 1 ||
        ++repairs > 1 ||
        Number(row.quantity ?? 1) !== 1
      )
        return p;
      [, description, amount] = candidates[0];
    }
    if (
      serverKey.includes(key(description)) ||
      phoneKey.includes(key(description))
    )
      anchors++;
    items.push({ description, amount, quantity: row.quantity ?? 1 });
  }
  if (
    repairs !== 1 ||
    anchors < items.length * 0.75 ||
    items.reduce((s, i) => s + cents(i.amount), 0) !== cents(subtotal)
  )
    return p;
  let merchantName = p.merchantName;
  if (
    /^restaurant$/i.test(merchantName ?? "") &&
    typeof v.merchant_raw === "string" &&
    / restaurant$/i.test(v.merchant_raw)
  ) {
    const name = key(v.merchant_raw.replace(/ restaurant$/i, ""));
    if (
      name.length >= 8 &&
      [a, b].every((t) =>
        lines(t)
          .slice(0, 4)
          .some((l) => receiptEditDistance(key(l), name) <= 2),
      )
    )
      merchantName = v.merchant_raw;
  }
  return {
    ...p,
    merchantName,
    items,
    subtotal,
    tax,
    total,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(30, p.confidence),
  };
}

// The phone may recognize the words on an inverted till slip in reverse
// reading order. After orienting the source, verify both item columns and
// the tender before offering a reviewable meal breakdown.
export function pairedNumberedMeals(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    p.currency !== h.currency ||
    !p.merchantName ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length,
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    a === b ||
    ![...lines(b)].some((l) => key(l) === key(p.merchantName!)) ||
    [a, b].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        /\b(?:refund|void|coupon|discount|deposit|tip|service charge)\b/i.test(
          t,
        ),
    )
  )
    return null;
  const stamp =
    /\b(SUN|MON|TUE|WED|THU|FRI|SAT) ([A-Z]{3}) (\d\d?) \d\d:\d\d:\d\d (\d{4})\b/i.exec(
      a,
    );
  if (!stamp || !b.includes(stamp[0])) return null;
  const month = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC"
    .split(" ")
    .indexOf(stamp[2].toUpperCase());
  const date = new Date(Date.UTC(+stamp[4], month, +stamp[3]));
  if (
    month < 0 ||
    date.getUTCDate() !== +stamp[3] ||
    date.toUTCString().slice(0, 3).toUpperCase() !== stamp[1].toUpperCase() ||
    date.getTime() > Date.now()
  )
    return null;
  const tail =
    /^TAX [A-Z] (\d+\.\d\d)\n(?:\d+ +)?Total(?: +[A-Z0-9-]+)? +(\d+\.\d\d)\nCREDIT \2\nCHANGE 0\.00$/im.exec(
      a,
    );
  if (
    !tail ||
    !b.includes(tail[1]) ||
    b.split(tail[2]).length !== 3 ||
    !b.includes("CREDIT")
  )
    return null;
  const [, tax, total] = tail,
    iso = date.toISOString();
  if (
    [p, h].some(
      (x) =>
        (x.total && x.total !== total) ||
        (x.billDate && x.billDate.slice(0, 10) !== iso.slice(0, 10)),
    )
  )
    return null;
  const menu = lines(a.slice(stamp.index + stamp[0].length, tail.index)),
    items: Bill["items"] = [];
  const witness = key(b);
  for (const line of menu) {
    const m = /^1 +#\d+\/? +(.+?) +(\d+\.\d\d)$/.exec(line);
    if (m) {
      if (
        !/[a-z]/i.test(m[1]) ||
        !witness.includes(key(m[1])) ||
        !b.includes(m[2]) ||
        !cents(m[2])
      )
        return null;
      items.push({ description: m[1], amount: m[2], quantity: 1 });
    } else if (items.length) {
      const option = line.replace(/^> */, "");
      if (
        !/^[a-z][a-z &/-]{1,39}$/i.test(option) ||
        !witness.includes(key(option))
      )
        return null;
      items[items.length - 1].description += " · " + option;
    } else if (
      !/\b(?:server|cashier|order|table|check)\b/i.test(line) ||
      /\d\.\d\d/.test(line)
    )
      return null;
  }
  const sum = items.reduce((s, i) => s + cents(i.amount), 0);
  if (items.length < 2 || sum + cents(tax) !== cents(total)) return null;
  const expected = items
    .map((i) => i.amount)
    .concat([tax, total, total, "0.00"])
    .sort();
  if (
    JSON.stringify((b.match(/\b\d+\.\d\d\b/g) ?? []).sort()) !==
    JSON.stringify(expected)
  )
    return null;
  return {
    ...p,
    items,
    subtotal: (sum / 100).toFixed(2),
    total,
    tax,
    billDate: iso,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(35, p.confidence),
  };
}
// Use existing reads only. A venue or payment label can outrank a damaged
// storefront heading. Require independent support before replacing the name.
export function supportedShop(
  p: Bill,
  raw: string,
  visual?: Record<string, unknown>,
): Bill {
  const v = visual?.merchant_raw;
  if (
    typeof v !== "string" ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 90 ||
    !p.merchantName ||
    !p.total ||
    !/^[\p{L}][\p{L} &’'.-]{4,68}$/u.test(v) ||
    /\b(?:tax|receipt|airport|total|payment|street|avenue|road|terminal|invoice|debit|credit)\b/i.test(
      v,
    )
  )
    return p;
  const header = lines(readLocalReceiptOcrText(raw) ?? "").slice(0, 6);
  const current = key(p.merchantName),
    target = key(v);
  if (!current || target === current) return p;
  let name: string | undefined;
  if (/\bairport\b/i.test(p.merchantName)) {
    const candidates = header
      .slice(0, 3)
      .filter(
        (x) =>
          /\b(?:grille?|cafe|restaurant|bar|bakery|kitchen)\b/i.test(x) &&
          target.endsWith(key(x)) &&
          key(x).length >= 7,
      );
    if (candidates.length === 1) name = candidates[0];
  } else if (
    /\b(?:debit|credit)\b/i.test(p.merchantName) &&
    target.length >= 8 &&
    header.slice(0, 2).some((x) => key(x).startsWith(target.slice(0, -1)))
  )
    name = v;
  else if (header.some((x) => key(x) === current)) {
    // A legal operator can precede the storefront and its street address.
    // Require the visual heading to independently corroborate both lines.
    const operator = header.findIndex((line) => key(line) === current);
    const shop = header.findIndex((line) => key(line) === target);
    const address = header[shop + 1] ?? "";
    const evidence = visual?.parser_evidence as { source_text?: unknown } | undefined;
    if (
      /\b(?:sdn\.? bhd|pte\.? ltd|inc|llc|limited|ltd)\.?$/i.test(p.merchantName) &&
      operator >= 0 && shop > operator && shop <= operator + 2 &&
      /^(?:no\.?\s*)?\d+[a-z]?\s+\p{L}{3}/iu.test(address) &&
      typeof evidence?.source_text === "string" &&
      key(evidence.source_text).startsWith(target + key(address)) &&
      visual?.currency === p.currency && positive(visual?.total) &&
      cents(visual.total) === cents(p.total) &&
      (!p.billDate || !visual.transaction_date || visual.transaction_date === p.billDate.slice(0, 10))
    ) name = v;

    // A clipped logo may retain only a damaged prefix. Use the visual
    // spelling as an editable suggestion when two distinct brand words
    // also appear on separate purchases and the amount and date agree.
    if (
      key(header[0] ?? "") === current &&
      current.length >= 11 &&
      target.length > current.length &&
      target.length <= current.length + 6 &&
      visual &&
      positive(visual.total) &&
      cents(visual.total) === cents(p.total) &&
      p.billDate &&
      visual?.transaction_date === p.billDate.slice(0, 10) &&
      v.split(/\s+/).length >= 3 &&
      receiptEditDistance(
        current,
        key(v.split(/\s+/).slice(0, -1).join(" ")),
      ) <= Math.floor(current.length / 3)
    ) {
      const brand = new Set(
        v
          .toLowerCase()
          .split(/\s+/)
          .filter(
            (word) =>
              word.length >= 3 &&
              !/^(the|and|restaurant|cafe|bar|house|grill)$/.test(word),
          ),
      );
      const anchors = p.items.map((item) =>
        item.description
          .toLowerCase()
          .split(/[^a-z]+/)
          .filter((word) => brand.has(word)),
      );
      if (
        anchors.some((words, i) =>
          words.some((word) =>
            anchors.some(
              (other, j) => i !== j && other.some((w) => w !== word),
            ),
          ),
        )
      )
        name = v;
    }
    // A damaged first line followed by the exact business descriptor.
    const second = key(header[1] ?? "");
    if (
      key(header[0] ?? "") === current &&
      current.length >= 5 &&
      second.length >= 6 &&
      target.endsWith(second) &&
      receiptEditDistance(current, target.slice(0, -second.length)) === 1
    )
      name = v;
    // A city repeated in the address can disambiguate one damaged word.
    const words = v.split(/\s+/),
      old = p.merchantName.split(/\s+/);
    const changed = words.filter((w, i) => key(w) !== key(old[i] ?? ""));
    if (
      words.length === old.length &&
      words.length >= 3 &&
      changed.length === 1 &&
      key(changed[0]).length >= 5 &&
      receiptEditDistance(target, current) <= 3 &&
      header
        .slice(1)
        .some((x) => x.split(/\s+/).some((w) => key(w) === key(changed[0])))
    )
      name = v;
  }
  return name && name !== p.merchantName
    ? {
        ...p,
        merchantName: name,
        requiresReview: true,
        confidence: Math.min(55, p.confidence),
      }
    : p;
}

// Preserve the receipt text, extended amount and quantity independently.
// Never treat a pack size or an inconsistent extension as a purchased count.
// Recover a missing or damaged parenthesized quantity only when the
// printed extension, saved amount and multiplication agree uniquely.
function printedExtensions(p: Bill, rows: string[]): Bill {
  const entries = rows.flatMap((row) => {
    const m =
      /^(.{1,120}?)\s+\(([2-9]|[1-9]\d)\s*@\s*\$?(\d{1,5}\.\d\d)\)\s+\$?(\d{1,6}\.\d\d)(?:\s+\$\d+)?$/.exec(
        row,
      );
    return m
      ? [
          {
            label: m[1],
            quantity: Number(m[2]),
            unitPrice: m[3],
            amount: cents(m[4]),
          },
        ]
      : [];
  });
  if (!entries.length) return p;
  let changed = false;
  const items = p.items.map((i) => {
    const broken = /^(.+?)\s+\((\d{1,2})\s+6(\d+\.\d\d)\)$/.exec(i.description);
    const label = broken?.[1] ?? i.description;
    if (!/[a-z]/i.test(label) || !i.amount) return i;
    const matches = entries.filter(
      (e) =>
        e.amount === cents(i.amount) &&
        (e.label === label ||
          (e.label.endsWith(" " + label) &&
            /^.{0,12}#\d+\s*$/.test(e.label.slice(0, -label.length)))),
    );
    if (
      matches.length !== 1 ||
      p.items.filter(
        (j) =>
          j.description === i.description &&
          cents(j.amount) === cents(i.amount),
      ).length !== 1
    )
      return i;
    const { quantity, unitPrice, amount } = matches[0];
    if (
      !amount ||
      quantity * cents(unitPrice) !== amount ||
      (broken && (Number(broken[2]) !== quantity || broken[3] !== unitPrice)) ||
      (i.quantity != null && i.quantity !== quantity) ||
      (i.unitPrice != null && cents(i.unitPrice) !== cents(unitPrice))
    )
      return i;
    changed = true;
    return {
      ...i,
      description: label + " (" + quantity + " @" + unitPrice + ")",
      quantity,
      unitPrice,
    };
  });
  return changed ? { ...p, items } : p;
}
export function separateMenuExtensions(p: Bill, raw: string): Bill {
  const text = readLocalReceiptOcrText(raw) ?? "";
  if (!text) return p;
  let changed = false;
  const rows = lines(text);
  p = printedExtensions(p, rows);
  // Persistence keeps the extended price and label. Restore a suffix
  // count only when the visual quantity, unit arithmetic and the printed
  // extension followed by an "each" row independently agree.
  const each = new Map<string, number>();
  for (const m of text.matchAll(
    /[×x]\s*(\d{1,3})?\s*\$?(\d+\.\d\d)\s*(?:\n(\d{1,3}))?\s*\n\([$S]?(\d+\.\d\d) +each\)/gi,
  )) {
    const count = Number(m[1] ?? m[3]);
    if ((m[1] && m[3]) || count < 2 || count * cents(m[4]) !== cents(m[2]))
      continue;
    const k = m[2] + "|" + m[4];
    each.set(k, each.has(k) ? 0 : count);
  }
  const items = p.items.map((i) => {
    const units = each.get(i.amount + "|" + i.unitPrice);
    if (
      units &&
      units === i.quantity &&
      p.items.filter((row) => row.amount === i.amount).length === 1 &&
      !/(?:^\d+\s|[×@]|\bx\s*\d+\b)/i.test(i.description)
    ) {
      changed = true;
      return { ...i, description: i.description + " × " + units };
    }
    const m = i.description.match(
      /^(.+?)\s+\(([1-9]\d?)\s*@\s*\$?(\d{1,5}\.\d\d)\)$/,
    );
    const leading = i.description.match(/^([2-9]|[1-9]\d)\s+([A-Za-z].*)$/);
    // Split bill persistence stores a label and extended price. Preserve
    // an explicit count when the receipt has a quantity column and the
    // unit price reconciles, including rows with a trailing tax code.
    if (!m && !leading) {
      const count = Number(i.quantity);
      if (
        !Number.isInteger(count) ||
        count < 2 ||
        count > 999 ||
        !i.unitPrice ||
        !i.amount ||
        cents(i.unitPrice) * count !== cents(i.amount) ||
        !/^qty +description +total +tax$/im.test(text)
      )
        return i;
      const printed = count + " " + i.description + " " + i.amount;
      if (
        !rows.some(
          (row) =>
            row.replace(/ +[A-Z]{1,3}$/, "").replace(/ +/g, " ") === printed,
        )
      )
        return i;
      changed = true;
      return { ...i, description: count + " × " + i.description };
    }
    const description = m ? m[1] : leading![2],
      quantity = Number(m ? m[2] : leading![1]);
    if (!key(description) || !i.amount || !text.includes(i.description))
      return i;
    let unitPrice = m?.[3];
    if (!unitPrice) {
      const matches = rows.flatMap((r, j) =>
        r.startsWith(i.description + " ") &&
        r.slice(i.description.length).trim().replace(/^\$/, "") === i.amount
          ? [rows[j + 1]?.match(/^\$?(\d{1,5}\.\d\d) each$/i)?.[1]]
          : [],
      );
      if (matches.length === 1) unitPrice = matches[0];
    }
    if (
      !unitPrice ||
      cents(unitPrice) <= 0 ||
      quantity * cents(unitPrice) !== cents(i.amount) ||
      (i.quantity != null && i.quantity !== quantity) ||
      (i.unitPrice != null && cents(i.unitPrice) !== cents(unitPrice))
    )
      return i;
    changed = true;
    // Saved split items have only description and amount. Preserve printed unit prices.
    return {
      ...i,
      description: m ? i.description : quantity + " × " + description,
      quantity,
      unitPrice,
    };
  });
  return changed ? { ...p, items } : p;
}
// The same barcode can be printed more than once. Keep every purchase,
// and use a spelling only when both independent OCR reads contain it.
export function repeatedRegisterLabels(
  p: Bill,
  raw: string,
  phone?: string,
): Bill {
  const a = readLocalReceiptOcrText(raw),
    b = phone && readLocalReceiptOcrText(phone);
  if (!a || !b || a === b || !/\b\d{11,14}\b/.test(a)) return p;
  const rows = lines(a),
    handset = new Set(lines(b).map(key));
  const groups = new Map<string, { at: number; price: number }[]>();
  rows.forEach((s, at) => {
    const m = s.match(
      /\b(\d{11,14})\s+(?:[A-Z]\s+)?(\d+\.\d\d)(?:\s+[A-Z])?$/i,
    );
    if (m)
      groups.set(m[1], [
        ...(groups.get(m[1]) ?? []),
        { at, price: cents(m[2]) },
      ]);
  });
  const items = p.items.slice();
  let changed = false;
  for (const [sku, hits] of groups) {
    if (hits.length < 2 || hits.some((h) => h.price !== hits[0].price))
      continue;
    const indexes = items.flatMap((i, j) =>
      cents(i.amount) === hits[0].price ? [j] : [],
    );
    if (indexes.length !== hits.length) continue;
    const labels = rows
      .slice(Math.max(0, hits[0].at - 1), hits.at(-1)!.at + 1)
      .map((s) => s.split(sku)[0].trim())
      .filter((s) => /^[a-z][a-z0-9 &'-]{4,40}$/i.test(s));
    if (labels.length !== hits.length) continue;
    const agreed = [...new Set(labels.filter((s) => handset.has(key(s))))];
    if (agreed.length !== 1) continue;
    const label = agreed[0],
      k = key(label);
    if (
      k.length < 6 ||
      labels.some((s) => receiptEditDistance(key(s), k) > 1) ||
      indexes.some((j) => receiptEditDistance(key(items[j].description), k) > 1)
    )
      continue;
    for (const j of indexes)
      if (items[j].description !== label) {
        items[j] = { ...items[j], description: label };
        changed = true;
      }
  }
  return changed
    ? {
        ...p,
        items,
        deviceItemEvidence: phone,
        requiresReview: true,
        confidence: Math.min(65, p.confidence),
      }
    : p;
}
// Match each continuation by position in both reads, including repeated meals.
// A descriptor never changes the price or creates a new purchase.
export function pairedMenuQualifiers(
  p: Bill,
  raw: string,
  phone?: string,
): Bill {
  const a = readLocalReceiptOcrText(raw),
    b = phone && readLocalReceiptOcrText(phone);
  if (!a || !b || a === b) return p;
  const clean = (s: string) => key(s.replace(/^\d{1,2}\s+/, ""));
  const index = (text: string) => {
    const rows = lines(text);
    const map = new Map<string, { detail: string; amount: number | null }[]>();
    rows.forEach((s, j) => {
      const m = s.match(/^(.+?)\s+\$?(\d+\.\d\d)$/);
      const detached = !m && rows[j + 1]?.match(/^\$?(\d+\.\d\d)$/);
      const k = clean(m?.[1] ?? s);
      if (!map.has(k)) map.set(k, []);
      map
        .get(k)!
        .push({
          detail: rows[j + (detached ? 2 : 1)] ?? "",
          amount: m ? cents(m[2]) : detached ? cents(detached[1]) : null,
        });
    });
    return map;
  };
  const reads = [index(a), index(b)];
  const counts = new Map<string, number>(),
    seen = new Map<string, number>();
  for (const item of p.items) {
    const k = clean(item.description);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  // Price columns sometimes precede the label in one transcript. Require
  // the same tier and price in both, with at least one inline price.
  const priceTiers = (text: string) => {
    const tiers = new Map<string, boolean | null>();
    if (!/^Regular Price$/im.test(text)) return tiers;
    const rows = lines(text);
    rows.forEach((line, j) => {
      if (!/^Regular Price$/i.test(rows[j + 1] ?? "")) return;
      const inline = /^(.+?) +\$?(\d+\.\d\d)$/.exec(line);
      const price = inline?.[2] ?? /^\$?(\d+\.\d\d)$/.exec(rows[j - 1] ?? "")?.[1];
      if (!price) return;
      const id = key(inline?.[1] ?? line) + ":" + cents(price);
      tiers.set(id, tiers.has(id) ? null : Boolean(inline));
    });
    return tiers;
  };
  const tiers = [priceTiers(a), priceTiers(b)];
  let changed = false;
  const items = p.items.map((i) => {
    const label = i.description.trim();
    const repeated = label.match(/^(.*\b([a-z]{3,}))\s+\[([a-z]+)\]$/i);
    if (
      repeated &&
      key(repeated[2]) === key(repeated[3]) &&
      [a, b].every((text) =>
        lines(text).some(
          (s, j, rows) =>
            s === "[" + repeated[3] + "]" &&
            key(rows[j - 1] ?? "").includes(key(repeated[1])),
        ),
      )
    ) {
      changed = true;
      return { ...i, description: repeated[1] };
    }
    const k = clean(label),
      at = seen.get(k) ?? 0;
    seen.set(k, at + 1);
    if (
      i.amount &&
      cents(i.amount) > 0 &&
      counts.get(k) === 1 &&
      /^[A-Za-z][\w '&-]{1,44}$/.test(label)
    ) {
      const id = key(label) + ":" + cents(i.amount);
      const hits = tiers.map((index) => index.get(id));
      if (hits.every((hit) => hit != null) && hits.some(Boolean)) {
        changed = true;
        return { ...i, description: label + " Regular Price" };
      }
    }
    if (k.length < 5 || !i.amount || cents(i.amount) <= 0) return i;
    const [left, right] = reads.map((r) => r.get(k) ?? []);
    // Repeated bar orders can lose different letters on each copy.
    // Recover a shared drink modifier only when it actually appears below
    // the same priced order in both transcripts. Keep each charge separate.
    if ((counts.get(k) ?? 0) >= 2 && k.length >= 8 && label.length <= 60) {
      const observations = reads.map((index) =>
        [...index].flatMap(([name, rows]) =>
          name.length === k.length && receiptEditDistance(name, k) <= 1
            ? rows
                .filter((row) => row.amount === cents(i.amount))
                .map((row) => row.detail)
            : [],
        ),
      );
      const options = [
        ...new Set(
          observations[0].filter(
            (detail) =>
              /^(?:margarita|martini|mojito|cocktail|highball|daiquiri|spritz)(?: [a-z]{1,12})?$/i.test(
                detail,
              ) &&
              !counts.has(clean(detail)) &&
              observations.every(
                (group) =>
                  group.length === counts.get(k) &&
                  group.includes(detail) &&
                  group.every(
                    (x) =>
                      x.length <= 40 &&
                      receiptEditDistance(key(x), key(detail)) <= 1,
                  ),
              ),
          ),
        ),
      ];
      if (options.length === 1) {
        changed = true;
        return { ...i, description: label + " · " + options[0] };
      }
    }
    // A register can place the price above the drink on one read and
    // beside it on the other. Require both quantities, prices and the
    // unpriced tap selection, followed by a new priced order.
    if (counts.get(k) === 1 && /\b(?:beer|draft|draught)\b/i.test(label)) {
      const tap = (text: string) => {
        const page = lines(text);
        const hits = page.flatMap((line, j) => {
          const inline = /^(.+?) +\$?(\d+[.,]\d\d)$/.exec(line);
          const price =
            inline?.[2] ?? /^\$?(\d+[.,]\d\d)$/.exec(page[j - 1] ?? "")?.[1];
          const name = inline?.[1] ?? line;
          const detail = (page[j + 1] ?? "").replace(/\.$/, "");
          if (
            !price ||
            cents(price.replace(",", ".")) !== cents(i.amount) ||
            key(name) !== key(label) ||
            !/^[a-z][a-z '&-]{1,30} tap$/i.test(detail) ||
            counts.has(clean(detail)) ||
            !/^\d+ +.+ +\d+\.\d\d$/.test(page[j + 2] ?? "")
          )
            return [];
          return [detail];
        });
        return hits.length === 1 ? hits[0] : null;
      };
      const selection = tap(a);
      if (selection && selection.toLowerCase() === tap(b)?.toLowerCase()) {
        changed = true;
        return { ...i, description: label + " · " + selection };
      }
    }
    if (left.length !== counts.get(k) || right.length !== left.length) return i;
    const detail = left[at].detail;
    if (
      left[at].amount !== cents(i.amount) ||
      (right[at].amount !== null && right[at].amount !== cents(i.amount)) ||
      key(right[at].detail) !== key(detail)
    )
      return i;
    // A hanging "with" can continue below the price. Only attach an
    // unpriced serving count when both transcripts agree on its placement.
    if (
      /\b(?:with|w\/)$/i.test(label) &&
      /^[1-9]\d? (?:glasses|glass|cups?|plates?|bowls?|straws?|forks?|spoons?)$/i.test(
        detail,
      ) &&
      right[at].amount === cents(i.amount) &&
      right[at].detail.toLowerCase() === detail.toLowerCase() &&
      !counts.has(clean(detail))
    ) {
      changed = true;
      return { ...i, description: label + " " + detail };
    }
    if (!/^[a-z][a-z '-]{1,28}$/i.test(detail) || counts.has(clean(detail)))
      return i;
    if (
      !/^(breakfast|lunch|dinner|brunch)$/i.test(detail) &&
      !/(?:\b(?:drink|beverage|open food|open item|flavor|choice)\b)/i.test(
        label,
      )
    )
      return i;
    if (
      /\b(?:total|order|cash|tax|change|credit|debit|payment|tender|tip|server|table|customer|balance|subtotal|discount|gratuity|thank|dine|takeout|service|receipt|visa|mastercard|card|refund|paid|due|sales)\b/i.test(
        detail,
      )
    )
      return i;
    changed = true;
    return { ...i, description: label + " · " + detail };
  });
  return changed
    ? {
        ...p,
        items,
        deviceItemEvidence: phone,
        requiresReview: true,
        confidence: Math.min(65, p.confidence),
      }
    : p;
}

// A city in a shop heading can be split by the phone reader. Keep the
// original boundaries and state. Require two independent votes for each
// changed letter, with no guesses about a city from a state alone.
function corroboratedHeading(raw: string, first: string, phone: string) {
  const heading = /^([A-Za-z &'-]+) ([A-Za-z]{6,24}), *([A-Z]{2})$/.exec(first);
  if (!heading || !phone.startsWith(heading[1] + " ")) return;
  const other = /^([a-z]+(?: [a-z]+)*)[.,] *[A-Z]{2}$/i.exec(
    phone.slice(heading[1].length + 1),
  );
  if (!other) return;
  const city = other[1].replace(/ /g, "").toLowerCase();
  if (
    city.length !== heading[2].length ||
    receiptEditDistance(city, heading[2].toLowerCase()) !== 1
  )
    return;
  const value = headingWitness(raw, first);
  if (!value) return;
  const proposed =
    heading[1] +
    " " +
    city[0].toUpperCase() +
    city.slice(1) +
    ", " +
    heading[3];
  const witness = value.replace(/ /g, "").toLowerCase();
  const target = proposed.replace(/ /g, "").toLowerCase();
  const agrees =
    witness.length === target.length &&
    [...witness].every(
      (c, i) => c === target[i] || (c === "1" && /[il]/.test(target[i])),
    );
  if (agrees) return proposed;
}

// Preserve the complete printed heading when both OCR engines independently
// see a split business name. Do not append arbitrary slogans or addresses.
export function pairedShopLines(p: Bill, raw: string, phone?: string): Bill {
  const a = readLocalReceiptOcrText(raw),
    b = phone && readLocalReceiptOcrText(phone);
  // A fallback can rebuild the items from uncorrected OCR. Carry the
  // same-image spelling evidence through that route, preserving amounts.
  if (raw.includes('"itemWordCorrections":')) {
    const items = refineReceiptItemWords(raw, p.items);
    if (items.some((item, i) => item.description !== p.items[i].description)) {
      p = {
        ...p,
        items,
        requiresReview: true,
        confidence: Math.min(65, p.confidence),
      };
    }
  }
  const reviewed = (merchantName: string): Bill => ({
    ...p,
    merchantName,
    requiresReview: true,
    confidence: Math.min(65, p.confidence),
  });
  if (!a) return p;
  const header = lines(a).slice(0, 8),
    left = header.slice(0, 6),
    right = b ? lines(b).slice(0, 6) : [];
  const current = key(p.merchantName ?? "");
  // A location above a logo can be mistaken for the business. Require
  // the same name and street in both readings, plus a state and ZIP.
  if (
    current === key(left[0] ?? "") &&
    /^[A-Z ]{3,30}, +[A-Z ]{3,24}$/.test(left[0] ?? "") &&
    left[0].split(",")[1] === right[0]?.split(",")[1] &&
    left[1] &&
    left[1] === right[1] &&
    /^[A-Za-z][A-Za-z &'’-]{3,45}$/.test(left[1]) &&
    left[2] === right[2] &&
    /^\d[\d-]* +.+\b(?:place|street|road|avenue|drive|blvd)\b/i.test(left[2]) &&
    [left, right].every((rows) =>
      rows.some((t) => /, +[A-Z]{2} +\d{5}\b/.test(t)),
    )
  )
    return reviewed(left[1]);
  if (!current) {
    const name = left[0] ?? "";
    // A signed card slip may identify a merchant while omitting items.
    // Never turn the signature subtotal into a purchase.
    if (
      /^[A-Z][a-zA-Z '&-]{4,42}$/.test(name) &&
      /^\d+ .+ (?:Street|Road|Ave|Drive)$/i.test(left[1] ?? "") &&
      /^[A-Za-z ]+, [A-Z]{2}$/.test(left[2] ?? "") &&
      /^Card Type\b/im.test(a) &&
      a
        .toLowerCase()
        .includes("this is " + name.split(" ")[0].toLowerCase() + "'s copy")
    )
      return reviewed(name);
    const title = left.slice(0, 3).join(" ");
    const domain = header
      .map((t) => /^www\.([a-z]+)\.(?:com|net|org)$/i.exec(t)?.[1])
      .find(Boolean);
    if (
      domain &&
      /^[A-Za-z]{3,20} [A-Za-z]{3,20} (?:Cafe|Restaurant|Bakery|Market)$/i.test(
        title,
      ) &&
      key(domain).replace(/i/g, "l") === key(title).replace(/i/g, "l")
    )
      return reviewed(title.replace(/\b[a-z]/g, (c) => c.toUpperCase()));
    if (
      /^[A-Z]{4,20}$/.test(name) &&
      header.some((t) => t.toLowerCase().includes(name.toLowerCase() + "@")) &&
      a.toLowerCase().includes("facebook: " + name.toLowerCase() + " ")
    )
      return reviewed(name);
  }
  // Without a second reading, require separate branch, website and postal
  // evidence before offering a missing business heading for review.
  if (!current && /^[a-z][a-z &'-]{5,60}$/i.test(left[0] ?? "")) {
    const branches = header.slice(1).flatMap((row) => {
      const m = /^([a-z]{5,}) +[-–] +([a-z ]{3,32})$/i.exec(row);
      return m ? [m] : [];
    });
    if (branches.length === 1) {
      const [, brand, city] = branches[0];
      const heading = left[0].toLowerCase();
      if (
        heading.startsWith(brand.toLowerCase() + " ") &&
        heading.endsWith(" " + city.toLowerCase()) &&
        left.some(
          (row) =>
            row.toLowerCase().startsWith(city.toLowerCase() + ", ") &&
            /, [a-z]{2} \d{5}$/i.test(row),
        ) &&
        left.some(
          (row) =>
            row.toLowerCase().startsWith("www." + brand.toLowerCase()) &&
            /\.com\/?$/i.test(row),
        )
      ) {
        return reviewed(left[0]);
      }
    }
  }
  // A dining section can displace a repeated logo. Require a matching
  // business contact domain so repeated document titles cannot win alone.
  if (/^(restaurant|bar|dining|cafe|unknown|receipt|)$/.test(current)) {
    const name = left[1] ?? "";
    const brand = key(name);
    const contacts = a.matchAll(/@([a-z0-9-]+)\.[a-z]{2,}/gi);
    if (
      /^[\p{L} &'-]{4,48}$/u.test(name) &&
      brand.length >= 5 &&
      [left[0], right[0], right[1]].every((row) => row && key(row) === brand) &&
      Array.from(contacts).some((match) => key(match[1]).startsWith(brand))
    ) {
      return reviewed(name);
    }
  }
  if (!b || !p.merchantName || current.length < 4) return p;
  if(receiptNonMerchant(p,raw)|| (phone && receiptNonMerchant(p,phone)))
    return {...p,merchantName:null,requiresReview:true,confidence:Math.min(30,p.confidence)};
  const chain = receiptBranchBrand(p.merchantName);
  if (
    chain &&
    [left, right].every((header) => header.some((row) => key(row) === current))
  ) {
    return reviewed(chain);
  }
  // A clipped logo can leave only its middle letters. Offer the longer
  // reading only when the boxes overlap above the same generic subtitle.
  if (
    phone &&
    /^(familyrestaurant|familydiner|familybakery)$/.test(current) &&
    key(left[1] ?? "") === current &&
    key(right[1] ?? "") === current &&
    /^[a-z]{3,12}$/i.test(left[0]) &&
    /^[a-z]{5,14}$/i.test(right[0])
  ) {
    const glyphs = (name: string) => key(name).replace(/l/g, "i");
    if (glyphs(right[0]).slice(1, -1) === glyphs(left[0])) {
      const fragment = readReceiptOpticalEvidence(raw).find(
        (x) => x.text === left[0],
      );
      const full = readReceiptOpticalEvidence(phone).find(
        (x) => x.text === right[0],
      );
      if (
        fragment &&
        full &&
        (full.confidence ?? 0) >= 0.74 &&
        (fragment.confidence ?? 1) < (full.confidence ?? 0) &&
        full.box[1] < 0.1 &&
        full.box[3] - full.box[1] > 0.06 &&
        Math.abs(full.box[3] - fragment.box[3]) < 0.035 &&
        full.box[0] < fragment.box[0] &&
        full.box[2] > fragment.box[2]
      ) {
        return reviewed(right[0] + " " + right[1]);
      }
    }
  }
  // Short initial-based brands are often mistaken for receipt codes.
  // Preserve the initials when both headings agree above a generic venue.
  if (
    /^(barrestaurant|restaurant|familyrestaurant|cafe|bakery)$/.test(current) &&
    /^[A-Z] *& *[A-Z]$/.test(left[0]) &&
    left[0] === right[0] &&
    key(left[1] ?? "") === current &&
    key(right[1] ?? "") === current
  ) {
    return reviewed(left[0] + " " + left[1]);
  }
  const stacked = stackedBusinessHeader(a, b, p.merchantName);
  if (stacked && stacked !== p.merchantName) return reviewed(stacked);
  const city =
    left[0] === p.merchantName &&
    right[0] &&
    corroboratedHeading(raw, left[0], right[0]);
  if (city) return reviewed(city);
  const heading = printedBusinessHeader(a, b, p.merchantName);
  if (heading) return reviewed(heading);
  // Preserve an explicit branch heading when both readers see it,
  // the brand stands alone above it and the postal city confirms it.
  const branches = left.filter((row, index) => {
    const m = /^(.+?) +[-–] +([a-z .'-]{3,36})$/i.exec(row);
    if (
      !m ||
      (key(m[1]) !== current && key(row) !== current) ||
      !left.slice(0, index).some((r) => key(r) === key(m[1]))
    )
      return false;
    const confirmed = (rows: string[]) => {
      const at = rows.findIndex((r) => r.toLowerCase() === row.toLowerCase());
      return (
        at >= 0 &&
        rows.slice(at + 1).some((r) => {
          const postal = /^(.+?), +[A-Z]{2} +\d{5}(?:-\d{4})?$/.exec(r);
          return postal && key(postal[1]) === key(m[2]);
        })
      );
    };
    return confirmed(left) && confirmed(right);
  });
  if (branches.length === 1)
    return branches[0] === p.merchantName ? p : reviewed(branches[0]);
  // A food modifier can outrank the heading when OCR joins a promotion
  // to the store number. Require the same branch and street in both reads.
  if (/^(?:no|add|extra|without|hold) +/i.test(p.merchantName)) {
    const store = /^([a-z][a-z &'’.-]{3,55}) +#(\d{3,10})$/i.exec(
      left[0] ?? "",
    );
    const other = /^(.+?) +#(\d{3,10})\b/.exec(right[0] ?? "");
    if (
      store &&
      other &&
      key(store[1]) === key(other[1]) &&
      store[2] === other[2] &&
      /^\d+ +[a-z]/i.test(left[1] ?? "") &&
      key(left[1]) === key(right[1] ?? "")
    )
      return reviewed(store[1]);
  }
  if (!p.total) return p;
  // A register may append its neighborhood to a separately printed brand.
  // Keep the full branch in the optical evidence. Require independent support
  // for the shorter title or a matching city in the postal address.
  const location = p.merchantName.match(
    /^(.{4,60}?)\s+-\s+([\p{L} .’'-]{3,36})$/u,
  );
  if (location && /\p{L}/u.test(location[1])) {
    const brand = location[1].trim();
    const city = key(location[2]);
    const supports = (rows: string[]) => {
      const index = rows.findIndex((row) => key(row) === current);
      if (index < 0) return false;
      // Numeric logos often lose the large leading number. Require both
      // remaining words above the title and the numbered prefix below it.
      const logo = /^\d+ +([a-z]{4,}) +([a-z]{4,})$/i.exec(brand);
      if (logo && /^\d+ +[a-z0-9]+[a-z]/i.test(rows[index + 1] ?? "")) {
        const words = rows
          .slice(0, index)
          .join(" ")
          .toLowerCase()
          .split(/[^a-z]+/);
        if (
          logo.slice(1).every((word) => words.includes(word.toLowerCase())) &&
          rows
            .slice(index + 2)
            .some(
              (row) =>
                /^server:/i.test(row) &&
                key(row.slice(7)).startsWith(
                  key(brand.split(" ").slice(0, 2).join(" ")),
                ),
            )
        )
          return true;
      }
      return (
        rows.slice(0, index).some((row) => key(row) === key(brand)) ||
        rows.slice(index + 1).some((row) => {
          const address = row.match(
            /^([^,]+),\s*[A-Za-z ]{2,24}\s+\d{5}(?:-\d{4})?$/,
          );
          return address && key(address[1]) === city;
        })
      );
    };
    if (supports(lines(a).slice(0, 12)) && supports(lines(b).slice(0, 12)))
      return reviewed(brand);
  }
  // Drop only a disputed suffix, leaving the printed store number in raw evidence.
  const branch = p.merchantName.match(/^(.+?)\s*#(\d{2,}(?:-\d+)?)$/);
  if (branch) {
    const number = (rows: string[]) =>
      rows.flatMap((s) => {
        const m = s.match(/^(.+?)\s*#(\d{2,}(?:-\d+)?)(?:\s|$)/);
        return m && key(m[1]) === key(branch[1]) ? [m[2]] : [];
      });
    const l = number(left),
      r = number(right);
    if (l.length === 1 && r.length === 1 && l[0] === r[0] && l[0] !== branch[2])
      return reviewed(branch[1]);
  }
  if (a === b || left.length < 2 || right.length < 2) return p;
  const [first, second] = left;
  if (![first, second].every((s) => /^[\p{L} &'’.-]{3,48}$/u.test(s))) return p;
  const combined = first + " " + second;
  if (combined.length > 70) return p;
  const generic =
    /^(?:restaurant|cafe|bakery|grill|bistro)$/i.test(second) &&
    key(second) === current &&
    key(first).length >= 4 &&
    !/\b(?:welcome|receipt|thank|order|invoice|table|server|customer)\b/i.test(
      first,
    ) &&
    left[2] &&
    /^\d+ +[A-Za-z]/.test(left[2]) &&
    key(left[2]) === key(right[2] ?? "");
  const venue =
    /^(?:college|university|institute) of /i.test(first) &&
    /\b(?:restaurant|cafe|bakery|grill)$/i.test(second) &&
    key(second) === current;
  const extension =
    key(first) === current &&
    (/^(?:of|at) [\p{L} '-]+$/iu.test(second) ||
      /^[\p{L} '-]+ style [\p{L} '-]*restaurant$/iu.test(second));
  if (
    !(generic || venue || extension) ||
    key(right[0]) !== key(first) ||
    receiptEditDistance(key(right[1]), key(second)) >
      (extension && second.length >= 20 ? 1 : 0)
  )
    return p;
  return reviewed(combined);
}

// A paid register order can be complete even when the generic reader picks
// the promotional footer as its merchant. Compare two independent transcripts.
function paidRegister(text: string) {
  const rows = lines(text);
  const order = rows.findIndex((row) => /^Order Id: +[\w-]+$/i.test(row));
  if (
    order < 3 ||
    order > 12 ||
    classifyUnsettledPurchaseDocument(text) ||
    /\b(?:refund|void|discount|gratuity|tip|change|balance|service charge|partial)\b/i.test(
      text,
    )
  )
    return null;
  const heading = rows[0];
  if (
    !/^[\p{L}\d][\p{L}\d &'’.,#-]{3,74}$/u.test(heading) ||
    !/\p{L}{3}/u.test(heading) ||
    /\b(?:invoice|order|receipt|phone|street|payment|tax|welcome)\b/i.test(
      heading,
    ) ||
    !rows
      .slice(1, order)
      .some((row) => /, [A-Z]{2} \d{5}(?:-\d{4})?$/.test(row))
  )
    return null;
  const amount = (row: string, label: string) =>
    new RegExp("^" + label + " +\\$(\\d{1,6}\\.\\d{2})$", "i").exec(row)?.[1];
  const end = rows.findIndex((row) => /^sub total\b/i.test(row));
  if (
    rows.filter((row) => /^sub total\b/i.test(row)).length !== 1 ||
    end <= order ||
    rows.filter((row) => /^order total\b/i.test(row)).length !== 1
  )
    return null;
  // A watermark can split the subtotal across lines. Only accept this
  // repair when the other read has an uninterrupted subtotal.
  const interrupted = /^Sub Total +HappyCow$/i.test(rows[end]);
  const offset = end + Number(interrupted);
  const subtotal = amount(
    interrupted ? "Sub Total " + rows[offset] : rows[end],
    "Sub Total",
  );
  const tax = amount(rows[offset + 1], "Sales Tax");
  const total = amount(rows[offset + 2], "Order Total");
  const authorized = rows.filter((row) => /^AUTHORIZED AMOUNT\b/i.test(row));
  if (
    !subtotal ||
    !tax ||
    !total ||
    !cents(tax) ||
    cents(subtotal) + cents(tax) !== cents(total) ||
    authorized.length !== 1 ||
    amount(authorized[0], "AUTHORIZED AMOUNT") !== total ||
    rows.slice(0, order).some((row) => /\$\d/.test(row))
  )
    return null;
  const body = rows.slice(order + 1, end);
  const first = body.findIndex((row) => /\$\d/.test(row));
  if (
    first < 0 ||
    first > 5 ||
    body.slice(0, first).some((row) => /\d\.\d\d/.test(row))
  )
    return null;
  const items: Bill["items"] = [];
  const detached = /^HappyCow$/i.test(body.at(-1) ?? "");
  if (detached) body.pop();
  for (const row of body.slice(first)) {
    const item = /^1 +([^$]{2,90}) +\$(\d{1,6}\.\d\d)$/.exec(row);
    if (!item) {
      return null;
    }
    if (
      !cents(item[2]) ||
      !/\p{L}/u.test(item[1]) ||
      /\b(?:total|tax|fee|deposit)\b/i.test(item[1])
    )
      return null;
    items.push({
      description: item[1],
      amount: item[2],
      quantity: 1,
      unitPrice: item[2],
    });
  }
  if (
    !items.length ||
    items.reduce((sum, item) => sum + cents(item.amount), 0) !== cents(subtotal)
  )
    return null;
  return {
    interrupted,
    detached,
    order: rows[order],
    heading,
    items,
    subtotal,
    tax,
    total,
  };
}

export function pairedPaidRegister(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    p.currency !== "USD" ||
    h.currency !== "USD" ||
    !cleanPair(p, h)
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (!a || !b || a === b || !/^Order Id:/im.test(a)) return null;
  const left = paidRegister(a),
    right = paidRegister(b);
  if (
    !left ||
    !right ||
    (left.interrupted && right.interrupted) ||
    left.detached !== right.interrupted ||
    right.detached !== left.interrupted ||
    left.order !== right.order ||
    left.heading !== right.heading ||
    left.total !== right.total ||
    left.tax !== right.tax ||
    left.items.length !== right.items.length ||
    left.items.some(
      (row, i) =>
        row.description !== right.items[i].description ||
        row.amount !== right.items[i].amount,
    ) ||
    [p, h].some(
      (x) =>
        (x.total && cents(x.total) !== cents(left.total)) ||
        (x.tax && cents(x.tax) !== cents(left.tax)),
    )
  )
    return null;
  const { items, subtotal, tax, total } = left;
  return {
    ...p,
    merchantName: left.heading.replace(/ +#\d{2,8}$/, ""),
    items,
    subtotal,
    tax,
    total,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, p.confidence),
  };
}

// A currency dispute must still block allocation. It need not erase an
// independently supported breakdown. Match the entire phone table in order,
// including repeated prices and any separate unit-price rows.
function disputedCurrencyItems(
  p: Bill,
  phone: string,
  v: Record<string, unknown>,
): Bill | null {
  if (
    !p.currencyWarning ||
    !p.total ||
    !p.subtotal ||
    !p.tax ||
    !p.billDate ||
    p.billDate.slice(0, 10) !== v.transaction_date ||
    p.merchantName !== v.merchant_raw ||
    !positive(v.subtotal) ||
    !positive(v.tax) ||
    cents(v.subtotal) !== cents(p.subtotal) ||
    cents(v.tax) !== cents(p.tax) ||
    cents(p.subtotal) + cents(p.tax) !== cents(p.total) ||
    p.items.reduce((sum, i) => sum + cents(i.amount), 0) ===
      cents(p.subtotal) ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length ||
    [p.serviceCharge, p.tip, p.discount, p.rounding].some(Number) ||
    !Array.isArray(v.line_items) ||
    v.line_items.length < 2 ||
    classifyUnsettledPurchaseDocument(phone)
  )
    return null;
  const rows = lines(phone);
  const end = rows.findIndex((row) => /^subtotal +/i.test(row));
  if (
    end < 2 ||
    rows.slice(end).join(" ").toLowerCase() !==
      "subtotal " + p.subtotal + " tax " + p.tax + " total " + p.total
  )
    return null;
  let cursor = end;
  const items: Bill["items"] = [];
  for (const item of [...v.line_items].reverse()) {
    if (
      !item ||
      typeof item.description !== "string" ||
      !positive(item.amount) ||
      !(item.confidence_score >= 90) ||
      !Number.isInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > 99 ||
      item.participant_allocations?.length
    )
      return null;
    const price = item.amount.toFixed(2);
    const unit = item.unit_price;
    if (
      unit != null &&
      (!positive(unit) || cents(unit) * item.quantity !== cents(item.amount))
    )
      return null;
    if (item.quantity > 1) {
      if (
        !positive(unit) ||
        !/^(?:[@8] +)?\d+\.\d\d$/.test(rows[cursor - 1] ?? "") ||
        rows[cursor - 1].split(/ +/).at(-1) !== unit.toFixed(2)
      )
        return null;
      cursor--;
    }
    const prefix = item.quantity + " ",
      line = rows[--cursor];
    if (!line?.startsWith(prefix) || !line.endsWith(" " + price)) return null;
    const label = key(line.slice(prefix.length, -price.length - 1)),
      name = key(item.description);
    if (
      !label ||
      !name ||
      name.length > 90 ||
      label.length > 90 ||
      receiptEditDistance(label, name) >
        Math.min(2, Math.floor(name.length / 5))
    )
      return null;
    items.unshift({
      description:
        (item.quantity > 1 ? item.quantity + " × " : "") + item.description,
      quantity: item.quantity,
      amount: price,
    });
  }
  if (
    rows.slice(0, cursor).some((row) => /\d\.\d\d\b/.test(row)) ||
    items.reduce((sum, i) => sum + cents(i.amount), 0) !== cents(p.subtotal)
  )
    return null;
  return {
    ...p,
    items,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(35, p.confidence),
  };
}
// Keep the printed total editable when tax/discount annotations conflict.
// Both readings must independently show the same ordered prices, subtotal
// and final amount. Do not use this as an automatic settlement.
export function pairedInvoiceTable(p: Bill, raw: string, phone?: string): Bill {
  if (
    !phone ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.currencyWarning
  )
    return p;
  const a = readLocalReceiptOcrText(raw),
    b = readLocalReceiptOcrText(phone);
  if (!a || !b || a === b) return p;
  function read(text: string) {
    const rows = lines(text);
    const start = rows.findIndex((x) =>
      /\bITEM DESCRIPTION QTY PRICE$/i.test(x),
    );
    const end = rows.findIndex((x) => /^SUB TOTAL /i.test(x));
    if (
      start < 0 ||
      end <= start ||
      /\b(?:refund|void|cancelled)\b/i.test(text)
    )
      return;
    const body = rows.slice(start + 1, end).filter((x) => !/^NO$/i.test(x));
    const items = body.map((x) =>
      /^(.{2,70} \d+pcs) +[$s](\d+\.\d\d)$/i.exec(x),
    );
    if (!items.length || items.some((x) => !x)) return;
    const sub = /^SUB TOTAL +[$s](\d+\.\d\d)$/i.exec(rows[end])?.[1];
    const totals = rows
      .slice(end + 1)
      .flatMap((x) => /\bTOTAL +[$s](\d+\.\d\d)$/i.exec(x)?.[1] ?? []);
    if (
      !sub ||
      !positive(Number(sub)) ||
      totals.length !== 1 ||
      totals[0] !== sub ||
      items.reduce((n, m) => n + Math.round(Number(m![2]) * 100), 0) !==
        Math.round(Number(sub) * 100)
    )
      return;
    return {
      total: sub,
      items: items.map((m) => ({ description: m![1], amount: m![2] })),
    };
  }
  const l = read(a),
    r = read(b);
  if (
    !l ||
    !r ||
    l.total !== r.total ||
    l.items.length !== r.items.length ||
    [p.total, p.subtotal].some((v) => v && Number(v) !== Number(l.total)) ||
    [p.tax, p.discount, p.rounding, p.serviceCharge, p.tip].some(Number)
  )
    return p;
  const items = [];
  for (const [j, item] of l.items.entries()) {
    const other = r.items[j],
      prefix = new RegExp("^" + (j + 1) + " +");
    const name = item.description.replace(prefix, ""),
      second = other.description.replace(prefix, "");
    if (
      !key(name).replace(/[0-9]/g, "") ||
      item.amount !== other.amount ||
      name.match(/\d+/g)?.join() !== second.match(/\d+/g)?.join() ||
      receiptEditDistance(key(name), key(second)) > (name.length >= 10 ? 1 : 0)
    )
      return p;
    if (!prefix.test(item.description) && !prefix.test(other.description))
      return p;
    items.push({
      description: prefix.test(item.description)
        ? item.description
        : other.description,
      amount: item.amount,
    });
  }
  return {
    ...p,
    items,
    total: l.total,
    subtotal: l.total,
    requiresReview: true,
    itemAmountsNeedReview: true,
    localizedTotalNeedsReview: true,
    confidence: Math.min(30, p.confidence),
  };
}

export function excludeReceiptMetadata(p: Bill): Bill {
  if (p.participants.length || p.splitAllocations.length) return p;
  const source = readLocalReceiptOcrText(p.receiptText) ?? "";
  const items = p.items.filter(
    (i) => !receiptMetadataLine(i.description, source, i.amount),
  );
  if (items.length === p.items.length) return p;
  return {
    ...p,
    items,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// On narrow tickets a numbered dish can wrap below its price. Some OCR
// paths prepend that continuation to the next charged row. Move only
// text already present, with the same row boundaries in both reads.
export function pairedMenuLayout(p: Bill, raw: string, phone?: string): Bill {
  const a = readLocalReceiptOcrText(raw),
    b = phone && readLocalReceiptOcrText(phone);
  if (!a || !b || !p.items.length) return p;
  const left = lines(a),
    right = lines(b);
  if (
    !p.billDate &&
    phone &&
    (/ticket *:/i.test(a) || /\d\/\d{3}20\d\d\b/.test(a)) &&
    ![raw, phone].some(
      (source) =>
        receiptDateDisagreements(readReceiptOpticalEvidence(source)).length,
    )
  ) {
    const billDate = pairedTicketDate(a, b) ?? pairedBrokenDate(a, b);
    if (billDate)
      p = {
        ...p,
        billDate,
        requiresReview: true,
        confidence: Math.min(60, p.confidence),
      };
  }
  const items = p.items.slice();
  let changed = pairedQuantities(items, left, right);
  // A promotion can repeat its price inside the description. Only
  // remove a duplicate currency amount, never a pack size or unit price.
  items.forEach((item, j) => {
    const offer = /^(#[A-Z0-9-]+) +(\d+\.\d\d) +([A-Za-z].+)$/.exec(
      item.description,
    );
    if (
      !offer ||
      !item.amount ||
      cents(offer[2]) !== cents(item.amount) ||
      (item.quantity != null && item.quantity !== 1)
    )
      return;
    const witnesses = [left, right].map((rows) =>
      rows.flatMap((row) => {
        const m =
          /^(?:1 +)?(#[A-Z0-9-]+) +\$(\d+\.\d\d) +(.+?) +(\d+[.,]\d\d)$/.exec(
            row,
          );
        return m &&
          m[1] === offer[1] &&
          m[2] === offer[2] &&
          m[4].replace(",", ".") === offer[2]
          ? [m[3]]
          : [];
      }),
    );
    if (
      witnesses.some((w) => w.length !== 1) ||
      !witnesses.some((w) => w[0] === offer[3])
    )
      return;
    const [one, two] = witnesses.map((w) => key(w[0]));
    if (
      one.length < 5 ||
      one.length > 80 ||
      two.length > 80 ||
      receiptEditDistance(one, two) > 1
    )
      return;
    items[j] = { ...item, description: offer[1] + " " + offer[3] };
    changed = true;
  });
  for (let j = 0; j + 1 < items.length; j++) {
    const first = items[j],
      second = items[j + 1];
    if (!first.amount || !second.amount) continue;
    const starts = left.flatMap((row, k) => {
      const m = /^(#\d+\s+.+?) +\$(\d+\.\d\d)$/.exec(row);
      return m &&
        key(m[1]) === key(first.description) &&
        cents(m[2]) === cents(first.amount)
        ? [k]
        : [];
    });
    if (starts.length !== 1) continue;
    const k = starts[0];
    for (const size of [1, 2]) {
      const extra = left.slice(k + 1, k + 1 + size);
      if (
        extra.length !== size ||
        extra.some((line) => !/^[a-z][a-z '()-]{1,44}$/i.test(line))
      )
        continue;
      const end = /^(.+?) +\$(\d+\.\d\d)$/.exec(left[k + size + 1] ?? "");
      if (
        !end ||
        cents(end[2]) !== cents(second.amount) ||
        key([...extra, end[1]].join(" ")) !== key(second.description)
      )
        continue;
      const witnesses = right.filter(
        (row, r) =>
          key(row.replace(/^1 +#/, "#")) === key(left[k]) &&
          extra.every((s, t) => right[r + 1 + t] === s) &&
          (right[r + size + 1] ?? "")
            .replace(/^1 +/, "")
            .startsWith(end[1] + " "),
      );
      if (witnesses.length !== 1) continue;
      items[j] = {
        ...first,
        description: left[k].split(" $")[0] + " " + extra.join(" "),
      };
      items[j + 1] = { ...second, description: end[1] };
      changed = true;
      break;
    }
  }
  // Preserve bracketed order choices only when both reads attach them
  // to the same unique code and price. Prefer the intact word spelling.
  const choices = (s: string) =>
    s
      .replace(/[\[\](){}]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  items.forEach((i, j) => {
    if (!i.amount || !/^#?[A-Z]\d+ /.test(i.description)) return;
    const find = (rows: string[]) =>
      rows.flatMap((row, k) => {
        const m = /^(.+?) +\$(\d+\.\d\d)$/.exec(row);
        const next = rows[k + 1] ?? "";
        return m &&
          key(m[1]) === key(i.description) &&
          cents(m[2]) === cents(i.amount) &&
          /^\[[^\d$]{2,30}\].{1,75}\]$/.test(next)
          ? [choices(next)]
          : [];
      });
    const a = find(left),
      b = find(right);
    if (a.length !== 1 || b.length !== 1 || !a[0] || !b[0]) return;
    const [short, long] = [a[0], b[0]].sort((x, y) => x.length - y.length);
    if (
      short !== long &&
      !long
        .split("")
        .some(
          (c, k) =>
            /[a-z]/i.test(c) &&
            c === long[k - 1] &&
            long.slice(0, k) + long.slice(k + 1) === short,
        )
    )
      return;
    if (/\d+[.,]\d|[$€£]/.test(long)) return;
    items[j] = { ...i, description: i.description + " (" + long + ")" };
    changed = true;
  });
  // A repeated final quantity-one column may pick up an OCR 8 for
  // an @ sign. Require an explicit separator and matching charged rows.
  const column = (rows: string[]) =>
    rows.flatMap((row) => {
      const m = /^(.+?) +1(?: +([@$&8]))? +(\d+\.\d\d)$/.exec(row);
      return m ? [{ label: m[1], marker: m[2], amount: cents(m[3]), row }] : [];
    });
  const l = column(left),
    r = column(right);
  if (
    l.length >= 3 &&
    r.length >= 3 &&
    l.some((x) => x.marker === "@") &&
    r.some((x) => x.marker === "$")
  ) {
    items.forEach((i, j) => {
      if (!i.amount || (i.quantity != null && i.quantity !== 1)) return;
      const matches = r.filter(
        (x) =>
          x.amount === cents(i.amount) &&
          i.description === x.row.replace(/ +\d+\.\d\d$/, "") &&
          (l.some(
            (y) =>
              y.label === x.label &&
              y.amount === x.amount &&
              (x.marker !== "8" || y.marker === "&" || y.marker === "@"),
          ) ||
            (!x.marker && left.includes(x.label + " " + i.amount))),
      );
      if (matches.length !== 1) return;
      items[j] = { ...i, description: matches[0].label, quantity: 1 };
      changed = true;
    });
  }
  return changed
    ? {
        ...p,
        items,
        requiresReview: true,
        confidence: Math.min(65, p.confidence),
      }
    : p;
}
// Saved bill rows retain the extended amount, but have no quantity
// column. Carry multi-unit counts through in the label when both reads
// agree and the printed prices identify the same purchase.
function pairedQuantities(
  items: Bill["items"],
  left: string[],
  right: string[],
) {
  const coded = [left, right].every((rows) =>
    rows.some((s) => /^Code Qty Description\b/i.test(s)),
  );
  const prices = left.flatMap((row) => {
    const m =
      /^([2-9]|[1-9]\d) +(.{2,80}?) +(\d+\.\d\d) +(\d+\.\d\d)(?: +[A-Z0-9])?$/.exec(
        row,
      );
    if (
      !m ||
      !right.includes(row) ||
      Number(m[1]) * cents(m[3]) !== cents(m[4])
    )
      return [];
    return [{ quantity: Number(m[1]), label: m[2], amount: m[4], unit: m[3] }];
  });
  if (coded)
    for (const row of left) {
      const m =
        /^([A-Z0-9]{1,8}) +([2-9]|[1-9]\d) +(.{2,80}?) +(\d+\.\d\d)(?: +\d+\.\d\d)?$/i.exec(
          row,
        );
      if (!m) continue;
      const index = right.findIndex(
        (s) => s.startsWith(m[2] + " " + m[3] + " ") || s === m[2] + " " + m[3],
      );
      if (index < 1 || right[index + 1] !== m[1]) continue;
      // A detached product code can sit between the previous line's
      // trailing price and the name. Match a whole amount, never a suffix.
      const prior = /^[A-Z0-9]{1,8}$/i.test(right[index - 1])
        ? right[index - 2]
        : right[index - 1];
      if (prior?.split(/ +/).at(-1) !== m[4]) continue;
      prices.push({
        quantity: Number(m[2]),
        label: m[3],
        amount: m[4],
        unit: "",
      });
    }
  if (!prices.length) return false;
  let changed = false;
  items.forEach((item, j) => {
    if (
      !item.amount ||
      /^\d+ +/.test(item.description) ||
      items.some(
        (other, k) =>
          k !== j &&
          other.description === item.description &&
          other.amount === item.amount,
      )
    )
      return;
    const matches = prices.filter(
      (x) =>
        x.label === item.description && cents(x.amount) === cents(item.amount),
    );
    if (matches.length !== 1) return;
    const { quantity, unit } = matches[0];
    if (
      (item.quantity != null && item.quantity !== quantity) ||
      (item.unitPrice &&
        quantity * cents(item.unitPrice) !== cents(item.amount))
    )
      return;
    items[j] = {
      ...item,
      quantity,
      unitPrice: unit || item.unitPrice,
      description: quantity + " × " + item.description,
    };
    changed = true;
  });
  return changed;
}

// A second receipt at the edge of a photo can leak isolated letters into
// wrapped modifiers. Only remove one when it lies beyond the price column
// and the phone sees the two adjacent phrases without it.
export function excludeMarginFragments(
  p: Bill,
  raw: string,
  phone?: string,
): Bill {
  const a = readLocalReceiptOcrText(raw),
    b = phone && readLocalReceiptOcrText(phone);
  if (
    !a ||
    !b ||
    a === b ||
    !p.items.some((i) => / [A-Z] /.test(i.description))
  )
    return p;
  const boxes = readReceiptOpticalEvidence(raw);
  const stray = boxes.filter((x) => /^[A-Z]$/.test(x.text) && x.box[0] > 0.94);
  if (!stray.length) return p;
  const prices = boxes.filter((x) => /^[$£€₱]?\d+\.\d\d$/.test(x.text));
  if (prices.length < 2) return p;
  const edge = Math.max(...prices.map((x) => x.box[2]));
  const clean = (s: string) => s.replace(/^[-•]\s*/, "").trim();
  const other = lines(b).map(clean),
    rows = lines(a);
  const items = p.items.map((item) => {
    for (const x of stray) {
      if (x.box[0] - edge < 0.12) continue;
      const before = boxes.filter(
        (y) =>
          y.box[2] < edge &&
          y.text.length >= 5 &&
          y.box[1] <= x.box[3] + 0.008 &&
          y.box[3] >= x.box[1] - 0.008 &&
          rows.includes(y.text + " " + x.text),
      );
      if (before.length !== 1) continue;
      const phrase = before[0].text,
        at = rows.indexOf(phrase + " " + x.text),
        next = clean(rows[at + 1] ?? "");
      if (
        !/^[a-z][a-z '-]{3,45}$/i.test(next) ||
        !other.some((s, j) => s === clean(phrase) && other[j + 1] === next)
      )
        continue;
      const hit = clean(phrase) + " " + x.text + " " + next;
      if (item.description.split(hit).length !== 2) continue;
      return {
        ...item,
        description: item.description.replace(hit, clean(phrase) + " " + next),
      };
    }
    return item;
  });
  return items.some((x, i) => x !== p.items[i])
    ? {
        ...p,
        items,
        requiresReview: true,
        confidence: Math.min(65, p.confidence),
      }
    : p;
}

// Persist the printed count when it distinguishes a package from its
// serving range, or a complete seat ticket has a detached count column.
// Require each name and extension in order in both readings.
export function pairedSaleDetails(p: Bill, raw: string, phone?: string): Bill {
  if (
    !phone ||
    !p.total ||
    !p.items.length ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.currencyWarning ||
    [p.tip, p.rounding, p.discount].some(Number)
  )
    return p;
  const a = readLocalReceiptOcrText(raw),
    b = readLocalReceiptOcrText(phone);
  if (
    !a ||
    !b ||
    a === b ||
    [a, b].some((s) => /\b(?:void|refund|cancelled)\b/i.test(s))
  )
    return p;
  const sub = p.items.reduce((n, i) => n + cents(i.amount), 0),
    gross = sub + cents(p.tax || 0);
  if (
    !p.items.every((i) => positive(Number(i.amount))) ||
    sub !== cents(p.subtotal) ||
    gross + cents(p.serviceCharge || 0) !== cents(p.total)
  )
    return p;
  const reviewed = {
    requiresReview: true,
    confidence: Math.min(60, p.confidence),
  };
  if (p.serviceCharge) {
    // GRAT is a tip only when actually included, never a suggested rate.
    const evidence = [a, b].map((t) => {
      if (/\b(?:service|suggested|guide|optional|tip)\b/i.test(t)) return;
      const matches = [
        ...t.matchAll(/^GRAT +([1-9]\d?)%?\s+\$?(\d+\.\d\d)\s*$/gim),
      ];
      if (matches.length !== 1) return;
      const [, rate, value] = matches[0],
        amount = cents(value);
      if (
        amount === cents(p.serviceCharge) &&
        [gross, sub].some(
          (base) => Math.round((base * Number(rate)) / 100) === amount,
        )
      )
        return rate;
    });
    return evidence[0] && evidence[0] === evidence[1]
      ? { ...p, ...reviewed, tip: p.serviceCharge, serviceCharge: null }
      : p;
  }
  const read = (text: string) => {
    const halves = text.split(/^sub *total *:? */im);
    if (
      halves.length !== 2 ||
      cents(halves[1].trim().split(/\s/)[0].replace(/^\$/, "")) !== sub
    )
      return;
    const rows = lines(halves[0].replace(/\r?\n(?=\$?\d+\.\d\d *$)/gm, " "));
    const charged = rows.flatMap((row) => {
      const m = /^(?:(\d{1,2}) +)?(.+?) +\$?(\d+\.\d\d)$/.exec(row);
      return m ? [m] : [];
    });
    if (
      charged.length !== p.items.length ||
      charged.some(
        (m, j) =>
          key(m[2]) !== key(p.items[j].description) ||
          cents(m[3]) !== cents(p.items[j].amount),
      )
    )
      return;
    return charged.map((m) => Number(m[1] || 0));
  };
  const l = read(a),
    r = read(b);
  if (!l || !r) return p;
  const seat =
    [a, b].every((t) => /^Seat +\d+\b/im.test(t)) &&
    [l, r].some((ns) => ns.every((n) => n > 0));
  let changed = false;
  const items = p.items.map((item, j) => {
    const count = l[j] || r[j];
    const pack = /\b(?:pk|pack|bundle|tray)\b.*\d+ *[-–] *\d+/i.test(
      item.description,
    );
    if (
      !count ||
      (l[j] && r[j] && l[j] !== r[j]) ||
      item.quantity !== count ||
      (!seat && !(pack && l[j] && r[j])) ||
      /^\d+\s/.test(item.description)
    )
      return item;
    changed = true;
    return { ...item, description: count + " × " + item.description };
  });
  return changed ? { ...p, ...reviewed, items } : p;
}

export function receiptNonMerchant(p: Bill | undefined | null, raw?: string) {
  return !!p?.merchantName && receiptNonMerchantText(p.merchantName, readLocalReceiptOcrText(raw ?? p.receiptText) ?? "");
}

// Some tills print an OPEN FOOD charge and repeat the same extension
// alongside the handwritten kitchen description. Accept that interpretation
// only if both tables and all three printed summaries independently balance.
export function pairedOpenFood(a: Bill, b?: Bill | null): Bill | null {
  if (
    !b ||
    [a, b].some(
      (p) =>
        p.participants.length ||
        p.splitAllocations.length ||
        p.currencyWarning ||
        p.currencyMentions?.some((c) => c !== "INR") ||
        (p.currency !== "INR" && p.currencySource !== "user_default") ||
        p.paymentMethod ||
        p.tenders?.length ||
        [p.tip, p.discount, p.serviceCharge].some(Number),
    )
  )
    return null;
  const left = readLocalReceiptOcrText(a.receiptText),
    right = readLocalReceiptOcrText(b.receiptText);
  if (!left || !right || left === right) return null;
  function table(t: string) {
    if (
      /\b(?:void|refund|discount|cash|paid|USD|EUR|tip|balance|change|cancelled)\b/i.test(
        t,
      )
    )
      return;
    const rows = lines(t);
    const end = rows.findIndex((r) => /^Total +\d+\.\d\d$/i.test(r));
    const start = rows.findIndex((r) =>
      /^[a-z@]+ +[a-z]+ +[a-z]+ +a[mn]ount$/i.test(r),
    );
    if (
      start < 1 ||
      end < start + 4 ||
      rows.slice(0, start).some((r) => /\d+\.\d\d/.test(r))
    )
      return;
    const vat = /^VAT NO *: *(\d{11}V)$/im.exec(t);
    const phone = /^TEL *:? *(0\d{2} +\d{8})$/im.exec(t);
    const mall = /^([A-Z]{4,} MALL), +\d+(?:ST|ND|RD|TH) FLOOR$/m.exec(t);
    if (
      !vat ||
      !vat[1].startsWith("27") ||
      !phone ||
      !phone[1].startsWith("022 ") ||
      !/\b4\d{5}\b/.test(t)
    )
      return;
    // A Maharashtra VAT registration, Mumbai landline and regional
    // postal code corroborate the currency. A repeated branch address
    // may repair the last glyph of a mall name in the heading.
    let merchantName = rows[0];
    if (!/^[A-Z][A-Z &'-]{3,60}$/.test(merchantName)) return;
    const title = /^([A-Z &'-]{3,40}) +([A-Z]{4,}) +[HM]ALL$/.exec(
      merchantName,
    );
    if (
      mall &&
      title &&
      mall[1].startsWith(title[2].slice(0, -1)) &&
      title[2].length === mall[1].length - 5
    )
      merchantName = title[1].trim() + " " + mall[1];
    const stamp = [
      ...t.matchAll(/\b(\d\d)\/(\d\d)\/(20\d\d) +\d{1,2}:\d\d\b/g),
    ];
    let date: string | null = null;
    if (stamp.length === 1 && /DATE AND TIME/i.test(t)) {
      const [, day, month, year] = stamp[0];
      const iso = year + "-" + month + "-" + day + "T00:00:00.000Z";
      if (
        Number.isFinite(Date.parse(iso)) &&
        new Date(iso).toISOString() === iso &&
        Date.parse(iso) <= Date.now()
      )
        date = iso;
    }
    const tax = /^SERVICE TAX @ +(\d{1,2}\.\d\d)% +(\d+\.\d\d)$/i.exec(
      rows[end + 1] ?? "",
    );
    const grand = /^Grand Total +(\d+\.\d\d)$/i.exec(rows[end + 2] ?? "");
    if (!tax || !grand || rows.slice(end + 3).some((r) => /\d+\.\d\d/.test(r)))
      return;
    const subtotal = rows[end].split(/ +/)[1],
      round = cents(grand[1]) - cents(subtotal) - cents(tax[2]);
    if (
      Math.abs(round) > 50 ||
      Math.round((cents(subtotal) * Number(tax[1])) / 100) !== cents(tax[2])
    )
      return;
    const items: Bill["items"] = [];
    let detail = "";
    for (const row of rows.slice(start + 1, end)) {
      const m = /^([1-9]\d?)(\.00)? +([A-Z][A-Z0-9 &'-]+) +(\d+\.\d\d)$/i.exec(
        row,
      );
      if (!m || !cents(m[4])) return;
      const prev = items.at(-1);
      if (m[2]) {
        if (
          detail ||
          m[1] !== "1" ||
          prev?.description !== "OPEN FOOD" ||
          prev.quantity !== 1 ||
          prev.amount !== m[4]
        )
          return;
        detail = m[3];
        continue;
      }
      items.push({
        description: m[3].replace(/^OPEN FO0D$/i, "OPEN FOOD"),
        quantity: Number(m[1]),
        amount: m[4],
      });
    }
    if (
      !detail ||
      items.filter((i) => i.description === "OPEN FOOD").length !== 1 ||
      items.reduce((n, i) => n + cents(i.amount), 0) !== cents(subtotal)
    )
      return;
    return {
      merchantName,
      date,
      vat: vat[1],
      phone: phone[1],
      items,
      detail,
      subtotal,
      tax: tax[2],
      total: grand[1],
      rounding: round ? (round / 100).toFixed(2) : null,
    };
  }
  const l = table(left),
    r = table(right);
  if (!l || !r) return null;
  const { detail, ...sale } = l,
    { detail: other, ...check } = r;
  if (
    JSON.stringify(sale) !== JSON.stringify(check) ||
    detail.slice(1) !== other.slice(1) ||
    (detail !== other && !/^[HM]{2}$/.test(detail[0] + other[0])) ||
    [a, b].some((p) => p.total && cents(p.total) !== cents(l.total))
  )
    return null;
  const label = detail === other ? detail : detail + " / " + other;
  const items = l.items.map((i) =>
    i.description === "OPEN FOOD"
      ? { ...i, description: i.description + " · " + label }
      : i,
  );
  if ([a, b].some((p) => p.billDate && p.billDate !== l.date)) return null;
  return {
    ...a,
    merchantName: l.merchantName,
    billDate: l.date,
    items,
    subtotal: l.subtotal,
    tax: l.tax,
    rounding: l.rounding,
    total: l.total,
    currency: "INR",
    currencySource: "receipt_location",
    receiptAccountMatch: null,
    deviceItemEvidence: b.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, a.confidence, b.confidence),
  };
}

// Keep legible purchases on damaged barcode registers. A partial
// basket cannot authorize an allocation, even with a clear grand total.
export function partialRegisterItems(p: Bill, raw: string): Bill {
  if (
    !p.total ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.backupParser?.schemaValidated ||
    p.items.reduce((s, i) => s + cents(i.amount), 0) === cents(p.total)
  )
    return p;
  const t = readLocalReceiptOcrText(raw);
  if (!t || !/\bVOIDED ENTRY\b/i.test(t)) return p;
  const summary =
    /^SUBTOTAL +(\d+\.\d\d)\nTAX +\d+ +[\d.]+ *% +(\d+\.\d\d)\nTOTAL +(\d+\.\d\d)$/im.exec(
      t,
    );
  const count = /\bITEMS SOLD +(\d+)/i.exec(t);
  if (
    !summary ||
    !count ||
    cents(summary[3]) !== cents(p.total) ||
    cents(summary[1]) >= cents(p.total)
  )
    return p;
  const tax =
    cents(summary[1]) + cents(summary[2]) === cents(p.total)
      ? summary[2]
      : null;
  const table = t.slice(0, summary.index).split(/\r?\n/);
  const codes = new Map<string, number>();
  for (const row of table) {
    const id = /\b(\d{12})[A-Z]?\b/.exec(row)?.[1];
    if (id) codes.set(id, (codes.get(id) ?? 0) + 1);
  }
  if (codes.size < 10) return p;
  const items: Bill["items"] = [];
  for (let i = 0; i < table.length; i++) {
    const row = table[i].replace(/(\d{12}) +[x×]$/i, "$1 ");
    const m =
      /^([A-Z][A-Z0-9 &/'-]{1,35}) +(\d{12})[A-Z]? +(?:[A-Z×] +)?(\d{1,5}\.\d{0,2})?(?: +[A-Z×0])?$/i.exec(
        row,
      );
    if (!m || codes.get(m[2]) !== 1 || /VOIDED ENTRY/i.test(table[i - 1] ?? ""))
      continue;
    let value = m[3] ?? "";
    const next = table[i + 1] ?? "";
    if (value.endsWith(".") && /^\d\d$/.test(next)) value += next;
    if (!value && / +[x×]$/i.test(table[i]) && /^\d+\.\d\d$/.test(next))
      value = next;
    if (!/^\d+\.\d\d$/.test(value) || !cents(value)) continue;
    items.push({ description: m[1].trim(), amount: value });
  }
  if (
    items.length < 5 ||
    items.length >= Number(count[1]) ||
    items.reduce((s, i) => s + cents(i.amount), 0) >= cents(summary[1])
  )
    return p;
  // Never displace a supported item that the partial reconstruction
  // cannot account for. Ambiguous voided codes remain in the raw text.
  if (
    p.items.some((i) => {
      if (
        !i.amount ||
        receiptMetadataLine(i.description, t, i.amount) ||
        /^to win +\$\d+ +ID$/i.test(i.description)
      )
        return false;
      const id = /\b(\d{12})[A-Z]?\b/.exec(i.description)?.[1];
      if (id && (codes.get(id) ?? 0) > 1)
        return !table.some(
          (row, k) => /VOIDED ENTRY/i.test(row) && table[k + 1]?.includes(id),
        );
      const label = i.description.split(/ +\d{12}/)[0];
      return !items.some(
        (j) =>
          key(j.description) === key(label) &&
          cents(j.amount) === cents(i.amount),
      );
    })
  )
    return p;
  return {
    ...p,
    items,
    subtotal: summary[1],
    tax,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(35, p.confidence),
  };
}

// A faded initial can corrupt the shop's own brand on one product. Use
// the visual read for that word only. Never replace the rest of the label
// with a weaker transcription, or infer a product from the merchant alone.
export function restorePrintedBrand(
  p: Bill,
  raw: string,
  phone?: string,
  visual?: Record<string, unknown>,
): Bill {
  const a = readLocalReceiptOcrText(raw),
    b = phone && readLocalReceiptOcrText(phone);
  const shop = p.merchantName?.trim();
  if (
    !a ||
    !b ||
    a === b ||
    !shop ||
    typeof visual?.merchant_raw !== "string" ||
    visual.merchant_raw.toLowerCase() !== shop.toLowerCase() ||
    !Array.isArray(visual.line_items)
  )
    return p;
  const brand = shop.split(/\s+/)[0];
  if (
    !/^[A-Z]{4,14}$/.test(brand) ||
    /^(?:CAFE|SHOP|STORE|MARKET|FOOD|RESTAURANT|HOTEL|FRESH|SUPER)$/.test(brand)
  )
    return p;
  const reads = [lines(a), lines(b)];
  if (
    !reads.every((rows) =>
      rows.slice(0, 10).some((s) => s.toLowerCase() === shop.toLowerCase()),
    )
  )
    return p;
  const visualItems = visual.line_items;
  let changed = false;
  const items = p.items.map((item) => {
    const m = /^([A-Z]{4,14}) ([a-z][a-z -]{3,50})$/i.exec(item.description);
    if (
      !m ||
      m[1] === brand ||
      m[1].slice(1) !== brand.slice(1) ||
      !item.amount ||
      !Number(item.amount)
    )
      return item;
    const amount = cents(item.amount);
    if (
      p.items.filter((i) => i.amount && cents(i.amount) === amount).length !== 1
    )
      return item;
    const matches = visualItems.filter(
      (v) =>
        v &&
        typeof v.amount === "number" &&
        Math.round(v.amount * 100) === amount,
    );
    if (matches.length !== 1) return item;
    const v = matches[0];
    if (
      typeof v.description !== "string" ||
      !v.description.startsWith(brand + " ") ||
      !(v.confidence_score >= 80) ||
      receiptEditDistance(key(v.description.slice(brand.length)), key(m[2])) > 1
    )
      return item;
    if (
      !reads.every(
        (rows) =>
          rows.filter((line) => {
            const row = /^\d{5,14} +(.+?) +(\d+\.\d\d)(?: +[A-Z]{1,3})?$/.exec(
              line,
            );
            return (
              row && row[1] === item.description && cents(row[2]) === amount
            );
          }).length === 1,
      )
    )
      return item;
    changed = true;
    return { ...item, description: brand + " " + m[2] };
  });
  return changed
    ? {
        ...p,
        items,
        deviceItemEvidence: phone,
        requiresReview: true,
        confidence: Math.min(45, p.confidence),
      }
    : p;
}

// Some checks end at the TOTAL label. Two independent subtotal tables and
// a matching visual item list can recover an editable net, never a verified
// printed payable. Leave the existing discount allocator to add one credit.
export function recoverCompTable(
  p: Bill,
  raw: string,
  second?: string,
  visual?: Record<string, unknown>,
): Bill {
  if (
    !second ||
    raw === second ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 90 ||
    !visual ||
    (visual.currency != null && visual.currency !== p.currency) ||
    !positive(visual.subtotal) ||
    !positive(visual.discount) ||
    visual.tax !== 0 ||
    visual.tip ||
    visual.service_charge ||
    visual.total ||
    p.currencyWarning ||
    Number(p.tax) ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.discountParts?.length ||
    p.tip ||
    p.serviceCharge ||
    p.rounding ||
    !Array.isArray(visual.line_items) ||
    !visual.line_items.length ||
    visual.line_items.length > 80
  )
    return p;
  // Some readers report the post-credit subtotal. Both optical tables
  // must still prove gross, credit and net and every matching item price.
  const credit = cents(visual.discount);
  const gross = visual.line_items.reduce(
      (sum, row) => sum + (positive(row?.amount) ? cents(row.amount) : 0),
      0,
    ),
    net = gross - credit;
  if (
    net <= 0 ||
    ![gross, net].includes(cents(visual.subtotal)) ||
    (p.total && cents(p.total) !== net) ||
    (p.discount && Math.abs(cents(p.discount)) !== credit)
  )
    return p;
  const reads = [raw, second].map((s) =>
    (readLocalReceiptOcrText(s) ?? "").trim().replace(/\s+/g, " "),
  );
  const tables = reads.map((s) =>
    /\bSub-?total (\d+\.\d\d) COMPLIMENTARY ITEM COMPS:? 1 (.{2,100}?) -(\d+\.\d\d) Sub-?total (Sales Tax )?(\d+\.\d\d) (Sales Tax|TOTAL) 0\.00( TOTAL)?$/i.exec(
      s,
    ),
  );
  if (
    !tables.some((t) => t && !t[4] && /^Sales Tax$/i.test(t[6]) && t[7]) ||
    tables.some(
      (t) =>
        !t ||
        cents(t[1]) !== gross ||
        cents(t[3]) !== credit ||
        cents(t[5]) !== net ||
        key(t[2]) !== key(tables[0]![2]),
    )
  )
    return p;
  const purchases = reads.map((s) => s.split(/\bSub-?total /i)[0]);
  const prices = purchases.map((s) =>
    [...s.matchAll(/(?:^| )(\d+\.\d\d)(?= |$)/g)].map((m) => cents(m[1])),
  );
  const items: Bill["items"] = [];
  let sum = 0,
    matches = 0;
  for (const entry of visual.line_items) {
    const row =
      entry?.quantity === 1 && entry.unit_price == null
        ? { ...entry, unit_price: entry.amount }
        : entry;
    if (
      !row ||
      typeof row.description !== "string" ||
      row.participant_allocations?.length ||
      !positive(row.amount) ||
      !positive(row.unit_price) ||
      !Number.isSafeInteger(row.quantity) ||
      row.quantity < 1 ||
      cents(row.unit_price) * row.quantity !== cents(row.amount) ||
      (row.currency && row.currency !== p.currency)
    )
      return p;
    const description = row.description
      .replace(/\s*\(@(\d+\.\d\d)\/ea\)$/i, (label: string, price: string) =>
        cents(price) === cents(row.unit_price) ? "" : label,
      )
      .trim();
    if (
      key(description).length < 3 ||
      !purchases.some((s) => key(s).includes(key(description))) ||
      !purchases.some((s) => {
        // The amount must be next to the product in at least one read.
        // A matching multiset alone cannot detect two swapped prices.
        const price = row.amount.toFixed(2).replace(".", "[.]");
        const parts = s.split(new RegExp("(?:^| )" + price + "(?= |$)"));
        return parts.slice(0, -1).some((before, i) => {
          const left = before.replace(/\([@0]?\d+\.\d{2}\/ea\)\s*$/i, "");
          const right = parts[i + 1];
          return (
            key(left).endsWith(key(description)) ||
            key(right).startsWith(key(description)) ||
            key(right).startsWith(String(row.quantity) + key(description))
          );
        });
      })
    )
      return p;
    for (const list of prices) {
      const i = list.indexOf(cents(row.amount));
      if (i < 0) return p;
      list.splice(i, 1);
    }
    if (
      key(description) === key(tables[0]![2]) &&
      cents(row.amount) === credit &&
      row.quantity === 1
    )
      matches++;
    sum += cents(row.amount);
    items.push({
      description:
        row.quantity > 1 ? row.quantity + " × " + description : description,
      quantity: row.quantity,
      unitPrice: row.unit_price.toFixed(2),
      amount: row.amount.toFixed(2),
    });
  }
  if (sum !== gross || matches !== 1 || prices.some((list) => list.length))
    return p;
  return {
    ...p,
    items,
    subtotal: (gross / 100).toFixed(2),
    discount: (credit / 100).toFixed(2),
    discountParts: undefined,
    tax: null,
    total: (net / 100).toFixed(2),
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Repair individual labels even when a disputed subtotal prevents automatic
// splitting. Never infer payment, quantities, amounts or a date from a label.
export function recoverTableLabels(
  p: Bill,
  raw: string,
  second?: string,
  visual?: Record<string, unknown>,
): Bill {
  if (
    !second ||
    second === raw ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 90 ||
    !visual ||
    visual.currency !== p.currency ||
    !Array.isArray(visual.line_items) ||
    visual.line_items.length > 80
  )
    return p;
  const reads = [raw, second].map((s) =>
    lines(readLocalReceiptOcrText(s) ?? ""),
  );
  const header = /\bqty\s+item\s+(?:amt|amount|price)\b/i;
  if (!reads.every((rows) => header.test(rows.join(" ")))) return p;
  const shop = visual.merchant_raw;
  const merchantName =
    typeof shop === "string" &&
    /^[\p{L}][\p{L} '&.-]{2,65}$/u.test(shop) &&
    !/^(receipt|invoice|order|restaurant|cashier|customer|server|table|pickup|total)$/i.test(
      shop,
    ) &&
    (!p.merchantName || /^(?:receipt$|www\.|https?:)/i.test(p.merchantName)) &&
    reads.every((rows) => rows[0]?.toLowerCase() === shop.toLowerCase())
      ? shop
      : p.merchantName;
  const candidates = visual.line_items;
  let changed = merchantName !== p.merchantName;
  function clean<T extends { description: string; amount: string | null }>(
    item: T,
  ): T {
    const parts = item.description.split(header);
    if (parts.length !== 2 || !(cents(item.amount) > 0)) return item;
    const label = parts[1].replace(/^\s*1[°º]?\s*[-:]?\s+/, "").trim();
    const matches = candidates.filter(
      (row) =>
        row &&
        row.quantity === 1 &&
        positive(row.amount) &&
        cents(row.amount) === cents(item.amount) &&
        row.description === label,
    );
    if (
      matches.length !== 1 ||
      key(label).length < 3 ||
      !reads.some((rows) =>
        rows.some(
          (line, i) =>
            header.test(rows.slice(Math.max(0, i - 3), i).join(" ")) &&
            line.includes(label) &&
            line
              .trim()
              .split(/\s+/)
              .at(-1)
              ?.replace(/^[$£€₱]/, "") === Number(item.amount).toFixed(2),
        ),
      )
    )
      return item;
    changed = true;
    return { ...item, description: label };
  }
  const items = p.items.map(clean),
    reviewOnlyItems = p.reviewOnlyItems?.map(clean);
  return changed
    ? {
        ...p,
        merchantName,
        items,
        reviewOnlyItems,
        requiresReview: true,
        confidence: Math.min(45, p.confidence),
      }
    : p;
}

// A damaged restaurant heading sometimes leaves the street or payment
// footer as the strongest apparent name. Require the same branch number,
// a matching brand in both headings and repeated branding below the sale.
export function reviewNumberedStorefront(
  p: Bill,
  raw: string,
  phone?: string,
  v?: Record<string, unknown>,
): Bill {
  if (
    !phone ||
    !v ||
    !p.backupParser?.schemaValidated ||
    !p.total ||
    !positive(v.total) ||
    cents(p.total) !== cents(v.total) ||
    typeof v.merchant_raw !== "string"
  )
    return p;
  const reads = [raw, phone].map((s) =>
    lines(readLocalReceiptOcrText(s) ?? ""),
  );
  const first = reads.map((r) => r[0] ?? "");
  const ids = first.map((s) =>
    s.match(/(?:#|H|\s)(\d{3,7}[0-9DO])\s*$/i)?.[1]?.replace(/[DO]/gi, "0"),
  );
  if (!ids[0] || ids[0] !== ids[1]) return p;
  // Discard an unsupported street suffix when a possessive trade name
  // is independently printed in the footer and both numbered headings.
  const visualName = v.merchant_raw.trim();
  const street = /^([a-z]{5,}[’']s) .+ (?:St|Road|Rd|Ave|Street)\.?$/i.exec(
    visualName,
  );
  const footerBrand =
    street &&
    reads
      .flatMap((r) => r.slice(5))
      .map((s) => s.split(/\s+/)[0])
      .find((s) => key(s) === key(street[1]));
  const m =
    /^([a-z][a-z '’.-]{3,50}?)(?: +(Restaurant|Cafe|Store|Market))?(?: +#(\d{4,8}))?$/i.exec(
      footerBrand || visualName,
    );
  if (
    !m ||
    (m[3] && m[3] !== ids[0]) ||
    key(m[1]).length < 6 ||
    !first.every((s) => key(s).startsWith(key(m[1].replace(/[’']s$/i, "")))) ||
    !reads.some((r) => r.slice(5).some((s) => key(s).startsWith(key(m[1]))))
  )
    return p;
  if (
    p.merchantName &&
    key(p.merchantName) !== key(m[1]) &&
    !reads.some((r) => r.slice(1, 5).includes(p.merchantName!)) &&
    !/\b(?:card|credit|debit)\b/i.test(p.merchantName)
  )
    return p;
  return {
    ...p,
    merchantName: m[0],
    requiresReview: true,
    confidence: Math.min(60, p.confidence),
  };
}

// A faint logo may disappear from OCR while its own website survives.
// Require a visually read name and an exact domain stem. Never generate
// an article, branch or trade name from a URL.
export function preferVerifiedStorefront(
  p: Bill,
  raw: string,
  v?: Record<string, unknown>,
): Bill {
  if (
    !p.backupParser?.schemaValidated ||
    !p.total ||
    !v ||
    !positive(v.total) ||
    cents(p.total) !== cents(v.total) ||
    typeof v.merchant_raw !== "string" ||
    typeof v.confidence_score !== "number" ||
    v.confidence_score < 85
  )
    return p;
  const name = v.merchant_raw.trim();
  if (
    !/^[a-z][a-z '&’.-]{3,54}$/i.test(name) ||
    /\.(?:com|net|org)\b/i.test(name)
  )
    return p;
  const stem = key(name.replace(/^the +/i, ""));
  if (stem.length < 5) return p;
  const headers = lines(readLocalReceiptOcrText(raw) ?? "").slice(0, 6);
  const domains = headers
    .map((s) =>
      s.match(
        /^(?:https?:\/\/)?(?:w{1,3}\.)?([a-z0-9-]+)\.(?:com|net|org)\/?$/i,
      ),
    )
    .filter((m) => m !== null);
  if (
    domains.length !== 1 ||
    ![stem, stem + "restaurant", stem + "cafe", stem + "market"].includes(
      key(domains[0][1]),
    )
  )
    return p;
  if (
    p.merchantName &&
    key(p.merchantName) !== key(domains[0][0]) &&
    key(p.merchantName) !== stem
  )
    return p;
  if (receiptNonMerchant({ ...p, merchantName: name }, raw)) return p;
  return {
    ...p,
    merchantName: name,
    requiresReview: true,
    confidence: Math.min(75, p.confidence),
  };
}
