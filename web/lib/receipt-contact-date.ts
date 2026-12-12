import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  getExplicitEvidenceDates,
  singlePrintedPurchaseDate,
  reviewUSNumericDate,
  validNumericReceiptDates,
} from "./receipt-date-evidence";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  receiptDateDisagreements,
} from "./local-receipt-ocr-envelope";

// Local numbering metadata only. Never send or retain the extracted number.
function contacts(text: string) {
  const hits = text.matchAll(
    /^(?:tel(?:ephone)?|phone)?[ :]*(?:\+?1[ .-])?\(?([2-9]\d{2})\)?[ .-]+(\d{3})[ .-]+(\d{4})\s*$/gim,
  );
  const numbers = new Set<string>();
  for (const match of hits) {
    const phone = parsePhoneNumberFromString("+1" + match.slice(1).join(""));
    if (!phone?.isValid()) continue;
    if (phone.country && phone.country !== "US") return new Set<string>();
    if (
      phone.country === "US" &&
      ["FIXED_LINE", "FIXED_LINE_OR_MOBILE"].includes(phone.getType() ?? "")
    )
      numbers.add(phone.number);
  }
  return numbers;
}
function sameUSContact(a: string, b: string) {
  if (/\b(?:Canada|CAD|GBP|PHP|EUR|DD[/-]MM)\b/i.test(a + "\n" + b))
    return false;
  const left = contacts(a),
    right = contacts(b);
  return [...left].some((n) => right.has(n));
}
export function suggestContactDatedSale(
  p: Bill,
  raw: string,
  second?: string,
  v?: Record<string, unknown>,
): Bill {
  if (
    p.billDate ||
    !second ||
    !p.backupParser?.schemaValidated ||
    !v ||
    p.currency !== "USD" ||
    p.currencyWarning ||
    v.currency !== "USD" ||
    !p.total ||
    Number(p.total) !== v.total ||
    !v.transaction_date
  )
    return p;
  const a = readLocalReceiptOcrText(raw),
    b = readLocalReceiptOcrText(second);
  if (!a || !b || a === b || !sameUSContact(a, b)) return p;
  const iso = reviewUSNumericDate(a);
  if (
    !iso ||
    iso !== reviewUSNumericDate(b) ||
    iso.slice(0, 10) !== v.transaction_date ||
    Date.parse(iso) > Date.now() + 86400000
  )
    return p;
  let clock: string | undefined;
  for (const t of [a, b]) {
    const token = validNumericReceiptDates(t)[0]?.[0];
    const row = t.split(/\r?\n/).find((s) => token && s.includes(token));
    const time = row
      ?.match(/\b(?:[01]?\d|2[0-3]):[0-5]\d(?: *[ap]m?)?/i)?.[0]
      .replace(/ /g, "")
      .toLowerCase();
    if (
      !time ||
      (clock && clock !== time) ||
      !/\b(?:table|check|guest|order)\b/i.test(t)
    )
      return p;
    clock = time;
  }
  if (
    [raw, second].some(
      (t) => receiptDateDisagreements(readReceiptOpticalEvidence(t)).length,
    )
  )
    return p;
  return {
    ...p,
    billDate: iso,
    requiresReview: true,
    confidence: Math.min(55, p.confidence),
  };
}

// A Canadian restaurant receipt can have a bare dollar sign and an
// unrelated bill/table number parsed as a charge. Route locally only
// when both complete tables, settlement, merchant and date agree.
export function pairedCanadianSale(a: Bill, b?: Bill | null): Bill | null {
  if (
    !b ||
    !a.billDate ||
    a.billDate !== b.billDate ||
    !a.merchantName ||
    a.merchantName !== b.merchantName ||
    [a, b].some(
      (p) =>
        p.currencyWarning ||
        p.currencyMentions?.some((c) => c !== "CAD") ||
        (p.currency !== "CAD" && p.currencySource !== "user_default") ||
        p.participants.length ||
        p.splitAllocations.length ||
        [p.tip, p.discount, p.serviceCharge, p.rounding].some(Number),
    )
  )
    return null;
  const left = readLocalReceiptOcrText(a.receiptText),
    right = readLocalReceiptOcrText(b.receiptText);
  if (!left || !right || left === right) return null;
  function table(text: string, p: Bill) {
    if (
      /\b(?:USD|US dollars?|void|refund|cancelled|gratuity|discount|tip|balance|change)\b/i.test(
        text,
      )
    )
      return;
    const rows = text
      .trim()
      .split(/\r?\n/)
      .map((t) => t.trim());
    const header = rows.slice(0, 10).join("\n");
    if (
      singlePrintedPurchaseDate(text) !== p.billDate ||
      p.tenders?.length ||
      p.paymentMethod
    )
      return;
    if (
      !rows.slice(0, 3).includes(p.merchantName!) ||
      !/, *(?:AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK|YT) *$/m.test(header)
    )
      return;
    const number = /^Phone *:? *(\(\d{3}\) *\d{3}-\d{4}) *$/im.exec(
      header,
    )?.[1];
    const phone = number && parsePhoneNumberFromString(number, "CA");
    if (!phone || phone.country !== "CA" || !phone.isValid()) return;
    const at = rows.findIndex((t) =>
      /^bil[l1] *: *\d+ +table *: *\d+$/i.test(t),
    );
    if (at < 1 || rows.slice(0, at).some((t) => /\d+\.\d\d/.test(t))) return;
    const summary = rows
      .slice(-3)
      .join("\n")
      .match(/^Subtotal +(\d+\.\d\d)\nGST +(\d+\.\d\d)\nTotal +(\d+\.\d\d)$/i);
    if (
      !summary ||
      Number(summary[3]) !== Number(p.total) ||
      Number(summary[1]) !== Number(p.subtotal) ||
      (p.tax && Number(p.tax) !== Number(summary[2]))
    )
      return;
    const items = [];
    for (const row of rows.slice(at + 1, -3)) {
      const m =
        /^([1-9]\d?) +(?:\$ +)?([a-z][a-z &'-]{1,55}) +(\d{1,6}\.\d\d)$/i.exec(
          row,
        );
      if (
        !m ||
        !Number(m[3]) ||
        /^(tax|payment|card|cash|subtotal|total)\b/i.test(m[2])
      )
        return;
      items.push({
        description: m[1] + " × " + m[2],
        quantity: Number(m[1]),
        amount: m[3],
      });
    }
    const cents = (v: string) => Math.round(Number(v) * 100);
    if (
      items.length < 2 ||
      items.reduce((s, i) => s + cents(i.amount), 0) !== cents(summary[1]) ||
      cents(summary[1]) + cents(summary[2]) !== cents(summary[3])
    )
      return;
    return {
      province: header.match(/, *([A-Z]{2}) *$/m)?.[1],
      items: [...items, { description: "GST", amount: summary[2] }],
      phone: phone.number,
    };
  }
  const l = table(left, a),
    r = table(right, b);
  if (!l || !r || JSON.stringify(l) !== JSON.stringify(r)) return null;
  return {
    ...a,
    items: l.items,
    tax: null,
    currency: "CAD",
    currencySource: "receipt_location",
    receiptAccountMatch: null,
    tenders: [],
    paymentMethod: null,
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(55, a.confidence, b.confidence),
    deviceItemEvidence: b.receiptText,
  };
}

// A damaged register timestamp can contain a plausible date as a suffix
// (three month digits) or a truncated year. Do not promote that suffix
// when the other reader sees a damaged token at the same checkout time.
function damagedRegisterPair(a: string, b: string, candidate: string) {
  const timestamps = (raw: string) => {
    const text = readLocalReceiptOcrText(raw) ?? "";
    if (!/\bitems sold\b/i.test(text)) return [];
    return [...text.matchAll(/(?:^|\s)([\da-z/]{6,12}) +(\d{1,2}:[0-5]\d)\b/gim)]
      .filter(m => /\d.*\d.*\d/.test(m[1]));
  };
  const left = timestamps(a), right = timestamps(b);
  if (left.length !== 1 || right.length !== 1 || left[0][2] !== right[0][2])
    return false;
  const [, month, day] = candidate.slice(0, 10).split("-");
  return [left[0][1], right[0][1]].some((token, i, both) =>
    /^(?:\d{3}\/\d{2}\/20\d\d|\d{1,2}\/\d{2}\/\d{2})$/.test(token) &&
    token.split("/")[0].endsWith(String(Number(month))) &&
    token.split("/")[1] === day &&
    /[a-z]/i.test(both[1-i]) &&
    /^\d{2}$/.test(day) &&
    new RegExp(day + "[0-9]?2[0o][a-z0-9]{2,3}$", "i").test(both[1-i].replace(/\//g, "")),
  );
}

// A guessed provider date cannot settle two damaged years on the same
// register timestamp. Keep the original readings available for review.
export function rejectDisputedSaleYear(
  p: Bill,
  raw: string,
  second?: string,
): Bill {
  if (!second || !p.billDate) return p;
  if (damagedRegisterPair(raw, second, p.billDate))
    return { ...p, billDate: null, disputedSaleDate: true, requiresReview: true, confidence: Math.min(35, p.confidence) };
  if (!p.backupParser?.schemaValidated) return p;
  const evidence = [raw, second].map((read) => {
    const text = readLocalReceiptOcrText(read);
    if (
      !text ||
      singlePrintedPurchaseDate(text) ||
      text.includes(p.billDate!.slice(0, 4))
    )
      return null;
    const hits = [
      ...text.matchAll(/[/.-](20\d\d) +(\d{1,2}:[0-5]\d(?: *[AP]M)?)\b/gi),
    ];
    return hits.length === 1 ? hits[0] : null;
  });
  const [a, b] = evidence;
  if (!a || !b || a[1] === b[1] || a[2] !== b[2]) return p;
  return {
    ...p,
    billDate: null, disputedSaleDate: true,
    requiresReview: true,
    confidence: Math.min(35, p.confidence),
  };
}

// A reversed date crop is a suggestion, never evidence that the user
// confirmed the year. Require a matching checkout clock and register IDs
// on the independent device read, and a full year on the original line.
export function suggestReversedDate(
  p: Bill,
  server: string,
  phone?: string,
): Bill {
  if (!phone || server === phone || p.billDate || !p.total) return p;
  const lines = readReceiptOpticalEvidence(server).filter(
    (i) => i.reversedDateRead,
  );
  if (lines.length !== 1) return p;
  const row = lines[0],
    m = /^(0[1-9]|1[012])[/7](1[3-9]|2\d|3[01])[/7](20\d\d)$/.exec(
      row.reversedDateRead!,
    );
  const stamp = /^([0-9A-Z/]{6,12}) +(\d\d?:\d\d(?: +\d+){2,})$/i.exec(
    row.text,
  );
  if (!m || !stamp) return p;
  const matches = readReceiptOpticalEvidence(phone).filter((i) =>
    i.text.endsWith(" " + stamp[2]),
  );
  if (matches.length !== 1) return p;
  const day = m[3] + "-" + m[1] + "-" + m[2],
    date = new Date(day + "T00:00:00.000Z");
  if (
    !Number.isFinite(+date) ||
    date.toISOString().slice(0, 10) !== day ||
    +date > Date.now() + 86400000
  )
    return p;
  const full = [row, ...(row.alternatives ?? [])].map(
    (i) => i.text.split(" ")[0],
  );
  if (!full.some((s) => s.endsWith("/" + m[2] + "/" + m[3]))) return p;
  // Never override a clean independent date or a conflicting printed year.
  for (const source of [server, phone]) {
    const text = readLocalReceiptOcrText(source) ?? "";
    for (const t of text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(20\d\d)\b/g)) {
      if (
        +t[1] >= 1 &&
        +t[1] <= 12 &&
        (+t[1] !== +m[1] || +t[2] !== +m[2] || t[3] !== m[3])
      )
        return p;
    }
  }
  const other = matches[0].text.split(" ")[0];
  if (
    /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(other) &&
    other !== m[1] + "/" + m[2] + "/" + m[3]
  )
    return p;
  if ([...full, other].some((s) => /\/20\d\d$/.test(s) && !s.endsWith(m[3])))
    return p;
  return {
    ...p,
    billDate: date.toISOString(),
    disputedSaleDate: false,
    requiresReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Register timestamps can share a legible time but disagree about the year.
// A visual date copied from either damaged line cannot resolve that conflict.
export function reviewRegisterYear(p: Bill, raw: string, phone?: string): Bill {
  if (!phone || !p.billDate || !p.backupParser?.schemaValidated) return p;
  const stamps = [raw, phone].map((s) => [
    ...(readLocalReceiptOcrText(s) ?? "").matchAll(
      /^KS#?\s*(\d+)\s+[JIL\d/!.-]{3,8}(20\d\d)\s+(\d{1,2}:\d\d\s*[AP]M)\b/gim,
    ),
  ]);
  if (stamps.some((m) => m.length !== 1)) return p;
  const [a, b] = stamps.map((m) => m[0]);
  if (
    a[1] !== b[1] ||
    a[2] === b[2] ||
    a[3].toUpperCase() !== b[3].toUpperCase()
  )
    return p;
  return {
    ...p,
    billDate: null,
    disputedSaleDate: true,
    requiresReview: true,
    confidence: Math.min(35, p.confidence),
  };
}

// Recover a review suggestion only when the already-paid read can be
// independently tied to the printed sale. Never resolve competing years.
export function reviewSupportedSaleDay(
  p: Bill,
  raw: string,
  other?: string,
  v?: Record<string, unknown>,
): Bill {
  if (
    p.billDate ||
    p.disputedSaleDate ||
    !p.total ||
    !p.backupParser?.schemaValidated ||
    !v ||
    typeof v.transaction_date !== "string" ||
    typeof v.total !== "number" ||
    v.total !== Number(p.total) ||
    (v.currency && v.currency !== p.currency) ||
    p.currencyWarning
  )
    return p;
  const day = v.transaction_date;
  if (!/^20\d\d-\d\d-\d\d$/.test(day)) return p;
  const date = new Date(day + "T00:00:00Z");
  if (
    !Number.isFinite(+date) ||
    date.toISOString().slice(0, 10) !== day ||
    +date > Date.now() + 86400000
  )
    return p;
  const a = readLocalReceiptOcrText(raw),
    b = (other && readLocalReceiptOcrText(other)) || "";
  if (
    !a ||
    a === b ||
    /\b(?:expiry|expires|reprint|valid until|due date|delivery date|statement period)\b/i.test(
      a + "\n" + b,
    )
  )
    return p;
  const [year, m, d] = day.split("-").map(Number);
  const head = a.split("\n").slice(0, 15).join("\n");
  const rows = validNumericReceiptDates(a + "\n" + b);
  if ([...getExplicitEvidenceDates(a + "\n" + b)].some((x) => x !== day))
    return p;
  const numeric =
    rows.length > 0 &&
    rows.every(
      ([, l, , r, y]) =>
        +y + (y.length === 2 ? 2000 : 0) === year &&
        ((+l === m && +r === d) || (+l === d && +r === m)),
    );
  if (rows.length && !numeric) return p;
  const sale =
    /\b(?:host|server|sale|ticket|table|cashier|check|order)\b/i.test(head);
  if (!sale) return p;
  // Do not choose a date order from a phone number or currency.
  let supported = numeric && head.includes(rows[0][0]) && (m === d || d > 12);
  if (!rows.length) {
    // A damaged three-letter month can be suggested if exactly one month
    // fits the visual date. If another read exists, require its day and month ending.
    const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
    const hits = [
      ...head.matchAll(/\b([a-z]{3}) +(\d{1,2})[.,] +(20\d\d)\b/gi),
    ];
    if (hits.length === 1) {
      const [, word, dt, yr] = hits[0],
        token = word.toLowerCase();
      const possible = months.filter(
        (mon) => [...mon].filter((c, i) => c !== token[i]).length <= 1,
      );
      supported =
        possible.length === 1 &&
        possible[0] === months[m - 1] &&
        +dt === d &&
        +yr === year &&
        /\b\d{1,2}:\d\d\s*[AP]M\b/i.test(head) &&
        (!b ||
          new RegExp(
            "\\b[a-z]?" + token.slice(1) + " +" + dt + "[.,] +" + yr + "\\b",
            "i",
          ).test(b));
    }
  }
  return supported
    ? {
        ...p,
        billDate: date.toISOString(),
        requiresReview: true,
        confidence: Math.min(45, p.confidence),
      }
    : p;
}
