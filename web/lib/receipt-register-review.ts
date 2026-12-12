import { singlePrintedPurchaseDate } from "./receipt-date-evidence";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { minor, money, key } from "./receipt-balanced-columns";

// Recover consecutive priced dishes immediately above the subtotal. A bare
// intermediate amount must be the sum so far. Never split on this result.
const amount = /^(.*?)\s*[$£€]?\s*(\d{1,7}[.,]\d\d)$/;
const cents = (s: string) => minor(s.replace(",", "."));
const subtotal =
  /^(?:su[b8][ -]?t[o0]tal|sttl|(?:bar|food|drink) subtotal)\s*:?$/i;
const charge =
  /^(?:(\d{1,3}(?:\.\d+)?[%8])\s+)?(tax(?: \d)?|gst|gratuity|service charg[e]?|svc chg)(?:\s+(\d{1,3}(?:\.\d+)?[%8]))?\s*:?$/i;
const total = /^(?:\d\s+)?(?:grand )?total(?: due)?\s*:?$/i;
export function registerReview(p: Bill, text: string): Bill | null {
  if (
    p.invoiceSuggestion ||
    p.currencyWarning ||
    p.currency === "MIXED" ||
    p.discount ||
    p.rounding ||
    p.tip ||
    /\b(?:refund|void|discount|coupon|deposit|change due|credit note|balance forward)\b/i.test(
      text,
    )
  )
    return null;
  const rows = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const ends = rows.flatMap((l, i) =>
    total.test(l.match(amount)?.[1].trim() ?? "") ? [i] : [],
  );
  if (ends.length !== 1) return null;
  const end = ends[0],
    pay = cents(rows[end].match(amount)![2]);
  if (!pay || (p.total && minor(p.total) !== pay)) return null;
  let start = end,
    fees = 0,
    departments = 0,
    net = 0;
  const charges: Bill["items"] = [],
    rates: { rate: number; base: number; value: number }[] = [];
  for (let i = end - 1; i >= 0; i--) {
    const m = rows[i].match(amount);
    if (!m) break;
    const name = m[1].trim(),
      value = cents(m[2]);
    if (!value) return null;
    const fee = name.match(charge);
    if (fee) {
      if (fee[1] && fee[3]) return null;
      const rate = fee[1] ?? fee[3];
      if (rate) {
        const percent = Number(rate.slice(0, -1));
        if (!(percent > 0 && percent <= 35)) return null;
        rates.push({ rate: percent, base: pay - fees - value, value });
      }
      charges.unshift({
        description: (rate?.endsWith("8")
          ? name.replace(rate, rate.slice(0, -1) + "%")
          : name
        ).replace(/:$/, ""),
        amount: money(value),
      });
      fees += value;
    } else if (subtotal.test(name) || !name) {
      if (/^(bar|food|drink) /i.test(name)) departments += value;
      else {
        if (value !== pay - fees) return null;
        net = value;
      }
    } else break;
    start = i;
  }
  const base = pay - fees;
  if (
    !charges.length ||
    base <= 0 ||
    (!net && !departments) ||
    (departments && departments !== base)
  )
    return null;
  if (
    rates.some(
      (r) =>
        ![base, r.base].some(
          (b) => Math.abs(Math.round((b * r.rate) / 100) - r.value) <= 1,
        ),
    )
  )
    return null;
  const items: Bill["items"] = [];
  let sum = 0,
    wrapped: string[] = [];
  let i = start - 1;
  for (; i >= 0 && sum < base; i--) {
    // A B in a price is only repairable when quantity times unit price
    // independently proves the extension and the complete subtotal agrees.
    const row = rows[i].replace(
      /^(\d+\s+.+?\s+[@&8]\s+\d+\.\d\d\s+)([\dB]+\.\d\d)$/,
      (_, prefix: string, raw: string) => prefix + raw.replace(/B/g, "8"),
    );
    const m = row.match(amount);
    if (!m) {
      if (!/^[\p{L}][\p{L} .'-]{1,42}$/u.test(rows[i]) || wrapped.length >= 2)
        return null;
      wrapped.unshift(rows[i]);
      continue;
    }
    const value = cents(m[2]);
    let name = m[1].trim();
    if (
      !value ||
      !name ||
      /\b(?:subtotal|cash|change|balance|card|payment|visa|tip|total|due|tender|qty|amount|gcash|invoice|tax|serial)\b/i.test(
        name,
      ) ||
      /[-−(]$|^[-−]|\s[-−]/.test(name)
    )
      return null;
    // A unit price and count can independently confirm an OCR-damaged extension.
    const unit = name.match(/^(\d{1,2})\s+(.+?)\s+[@&8]\s+(\d+\.\d\d)$/);
    if (unit) {
      const price = cents(unit[3]);
      if (!price || Number(unit[1]) * price !== value) return null;
      name = unit[1] + " " + unit[2] + " @ " + unit[3];
    } else if (row !== rows[i] || /\d[.,]\d\d/.test(name)) return null;
    name = name.replace(/^1(?:[<«]+\s*|[.]\s*|\s+)(?=\p{L})/u, "");
    if (!/\p{L}/u.test(name)) return null;
    items.unshift({
      description: [name, ...wrapped].join(" "),
      amount: money(value),
    });
    wrapped = [];
    sum += value;
  }
  if (i >= 0 && amount.test(rows[i])) return null;
  if (items.length < 2 || sum !== base || wrapped.length) return null;
  // A unique repeated product with different parenthesized modifiers
  // can corroborate a single damaged letter in the base name.
  for (const item of items) {
    const m = item.description.match(/^([a-z]{4,}) (.+?) (\([^)]+\))$/i);
    if (!m || menuWords.has(m[1].toLowerCase())) continue;
    const matches = items.flatMap((other) => {
      const n = other.description.match(/^([a-z]{4,}) (.+?) (\([^)]+\))$/i);
      return n &&
        n[2] === m[2] &&
        n[3] !== m[3] &&
        other.amount === item.amount &&
        menuWords.has(n[1].toLowerCase()) &&
        n[1].length === m[1].length &&
        [...n[1]].filter((c, k) => c !== m[1][k]).length === 1
        ? [n[1]]
        : [];
    });
    if (new Set(matches).size === 1)
      item.description = matches[0] + " " + m[2] + " " + m[3];
  }
  if (
    charges.length > 3 ||
    new Set(
      charges.map((c) => c.description.toLowerCase().replace(/[^a-z]/g, "")),
    ).size !== charges.length
  )
    return null;
  const candidate = {
    ...p,
    items: [...items, ...charges],
    total: money(pay),
    subtotal: money(base),
    tax: null,
    serviceCharge: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, p.confidence),
  };
  // A register shift code can independently disambiguate the printed timestamp.
  if (
    /\bS.ngapore \d{6}\b/i.test(text) &&
    /GST RE[GL] NO/i.test(text) &&
    /SVC CHG/i.test(text) &&
    !p.currencyMentions.length &&
    p.currencySource === "user_default" &&
    !/[$£€₱]|\b(?:USD|MYR|PHP|EUR|GBP)\b/i.test(text)
  ) {
    candidate.currency = "SGD";
    candidate.currencySource = "receipt_location";
    const d = text.match(/\b(\d\d)\/(\d\d)\/(20\d\d) \d\d?:\d\d/);
    if (d && !p.billDate && text.includes("Shf:" + d[3] + d[2] + d[1])) {
      const iso = d[3] + "-" + d[2] + "-" + d[1];
      if (
        Date.parse(iso) <= Date.now() + 86400000 &&
        new Date(iso).toISOString().startsWith(iso)
      )
        candidate.billDate = iso + "T00:00:00.000Z";
    }
  }
  const head = rows[0],
    second = rows[1];
  if (
    /\b(?:room|restaurant|cafe|bar|grill|bistro|kitchen)$/i.test(head) &&
    head.length <= 60 &&
    second === p.merchantName &&
    /\b(?:hotel|house|resort|inn|suites)$/i.test(second) &&
    /^\d+\s/.test(rows[2] ?? "")
  )
    candidate.merchantName = head;
  return cleanMenuGlyphs(candidate, true);
}

// Only repair digit/letter substitutions inside ordinary alphabetic food
// words. Preserve SKUs, sizes, prices and proper names outside the item list.
const menuWords = new Set(
  "green black white red orange regular large small cold hot caramel garlic vanilla french bowl roll salad bread milk cheese coffee chocolate chicken sandwich burger noodles soup vegetable apple grilled ham toast latte cappuccino americano lemon potato rice platter pasta pizza water".split(
    " ",
  ),
);
export function cleanMenuGlyphs(p: Bill, menu = false): Bill {
  let changed = false;
  const items = p.items.map((i) => {
    const description = i.description.replace(/\b[a-z0-9]{4,}\b/gi, (w) => {
      // Correct a single interior substitution in a long common menu word
      // only when the dictionary has one candidate. Never rewrite product codes.
      if (menu && /^[A-Za-z]{8,}$/.test(w) && !menuWords.has(w.toLowerCase())) {
        const matches = [...menuWords].filter(
          (m) =>
            m.length === w.length &&
            m[0] === w[0].toLowerCase() &&
            m.at(-1) === w.at(-1)?.toLowerCase() &&
            [...m].filter((c, k) => c !== w[k].toLowerCase()).length === 1,
        );
        if (matches.length === 1)
          return [...matches[0]]
            .map((c, i) => (w[i] === w[i].toUpperCase() ? c.toUpperCase() : c))
            .join("");
      }
      if (!/[01]/.test(w) || /\d.*\d/.test(w) || !/[a-z]/.test(w)) return w;
      const corrected = w
        .replace(/^m1lk$/i, (v) => v[0] + "ilk")
        .replace("1", "l")
        .replace("0", "o");
      return menuWords.has(corrected.toLowerCase()) ? corrected : w;
    });
    if (description === i.description) return i;
    changed = true;
    return { ...i, description };
  });
  return changed
    ? {
        ...p,
        items,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(65, p.confidence),
      }
    : p;
}

// A tax-inclusive register may print the SKU and extension above the name.
// Require cash less change and every item to agree with the gross sales line.
// Tax summaries below payment are already included.
export function inclusiveStockRows(p: Bill, text: string): Bill | null {
  if (
    p.currencyWarning ||
    p.currency === "MIXED" ||
    p.invoiceSuggestion ||
    p.discount ||
    p.tip ||
    p.rounding ||
    /\b(?:refund|void|discount|coupon|deposit|service charge|cashback)\b/i.test(
      text,
    )
  )
    return null;
  const rows = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^\*+$/.test(l));
  const sales = rows.filter((l) =>
    /^Total Sales Incl GST\s+\d+\.\d\d$/i.test(l),
  );
  if (sales.length !== 1) return null;
  const end = rows.indexOf(sales[0]),
    pay = minor(sales[0].split(/\s+/).pop());
  const subtotal = rows[end - 1]?.match(
    /^Su[l]?[b8][ -]?total\s+(\d+\.\d\d)$/i,
  );
  const tender = rows
    .slice(end + 1, end + 5)
    .join("\n")
    .match(
      /^CASH\s+(\d+\.\d\d)\n[^\d\n]{1,22}(\d{1,3})\s+Cha(?:n|r)ge\s+[A-Za-z]+:?\s+(\d+\.\d\d)$/im,
    );
  const cash = tender && minor(tender[1]),
    change = tender && minor(tender[3]);
  if (
    !pay ||
    !subtotal ||
    minor(subtotal[1]) !== pay ||
    !tender ||
    cash == null ||
    change == null ||
    cash - change !== pay ||
    (p.total && minor(p.total) !== pay)
  )
    return null;
  if (
    rows.some(
      (l) =>
        /^Total After Adj Incl GST/i.test(l) &&
        minor(l.split(/\s+/).pop()) !== pay,
    )
  )
    return null;
  const count = Number(tender[2]);
  if (count < 1 || count > 80 || end < 2 * count + 1) return null;
  const items: Bill["items"] = [];
  let sum = 0;
  for (let i = end - 1 - count * 2; i < end - 1; i += 2) {
    const m = rows[i].match(/^1\s*[x×]\s+(\d{8,14})\s+(\d+\.\d\d)[A-Z]{1,3}$/i);
    const label = rows[i + 1];
    if (
      !m ||
      !minor(m[2]) ||
      !/^[\p{L}][\p{L}\d .&'/-]{1,64}$/u.test(label) ||
      /\b(?:payment|cash|total|change|card|tender)\b/i.test(label)
    )
      return null;
    items.push({ description: "1× " + m[1] + " " + label, amount: m[2] });
    sum += minor(m[2])!;
  }
  if (
    sum !== pay ||
    rows.filter((l) => /^\d+\s*[x×]\s+\d{8,14}\s/i.test(l)).length !== count
  )
    return null;
  const heading = rows[0].match(
    /^(.+?\b(?:BHD|LTD|INC|LLC))\.?\s*\([\d-]+[A-Z]\)$/i,
  );
  const stamps = [...text.matchAll(/\b(\d\d)\/(\d\d)\/(20\d\d)\s+\d\d?:\d\d/g)];
  let billDate = p.billDate;
  if (stamps.length === 1 && Number(stamps[0][1]) > 12) {
    const [, d, m, y] = stamps[0],
      iso = y + "-" + m + "-" + d;
    if (
      !(Date.parse(iso) <= Date.now() + 86400000) ||
      !new Date(iso).toISOString().startsWith(iso) ||
      (billDate && !billDate.startsWith(iso))
    )
      return null;
    billDate = iso + "T00:00:00.000Z";
  }
  return {
    ...p,
    merchantName: heading?.[1] ?? p.merchantName,
    billDate,
    items,
    total: money(pay),
    subtotal: money(pay),
    tax: null,
    serviceCharge: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, p.confidence),
  };
}

export function pairedStockRows(
  p: Bill,
  server: string,
  phone: string,
): Bill | null {
  if (
    !phone ||
    phone === server ||
    key(
      server
        .trim()
        .replace(/^\*+\s*/, "")
        .split("\n")[0],
    ) !==
      key(
        phone
          .trim()
          .replace(/^\*+\s*/, "")
          .split("\n")[0],
      )
  )
    return null;
  const a = inclusiveStockRows(p, server),
    b = inclusiveStockRows(p, phone);
  if (
    !a ||
    !b ||
    !a.merchantName ||
    !a.billDate ||
    a.billDate !== b.billDate ||
    a.merchantName !== b.merchantName ||
    a.total !== b.total ||
    a.items.length !== b.items.length
  )
    return null;
  const aligned = a.items.every((item, i) => {
    const left = key(item.description),
      right = key(b.items[i].description);
    return (
      item.amount === b.items[i].amount &&
      left.replace(/\D/g, "") === right.replace(/\D/g, "") &&
      left.length === right.length &&
      [...left].filter((c, k) => c !== right[k]).length <= 1
    );
  });
  return aligned ? a : null;
}

// Require both engines to reconstruct the same ordered register independently.
// A shift identifier alone is never a date.
function registerDate(text: string) {
  const stamps = [...text.matchAll(/\b(\d\d)\/(\d\d)\/(20\d\d)\b/g)];
  if (
    stamps.length === 1 &&
    /\bS.ngapore \d{6}\b/i.test(text) &&
    /GST RE[GL] NO/i.test(text)
  ) {
    const [, d, m, y] = stamps[0],
      iso = y + "-" + m + "-" + d;
    if (
      text.includes("Shf:" + y + m + d) &&
      Date.parse(iso) <= Date.now() + 86400000 &&
      new Date(iso).toISOString().startsWith(iso)
    )
      return iso + "T00:00:00.000Z";
  }
  return singlePrintedPurchaseDate(text);
}
function alignedLabel(left: string, right: string) {
  if (key(left) === key(right)) return left;
  // Keep a spaced quantity when both engines saw exactly the same digits.
  if (left.replace(/\s/g, "") === right.replace(/\s/g, "")) return left;
  // Accept alphabetic text over embedded OCR digits only for letter-shaped
  // substitutions in the same positions. Preserve real counts, SKUs and prices.
  const repair = (s: string) =>
    s
      .toLowerCase()
      .replace(/(?<=[a-z])[1](?=\b|[a-z])/g, "i")
      .replace(/\b8(?=[a-z])/g, "b");
  if (key(repair(left)) !== key(repair(right))) return null;
  if (repair(left) === left.toLowerCase()) return left;
  if (repair(right) === right.toLowerCase()) return right;
  return null;
}
export function pairedRegisterReview(
  p: Bill,
  server: string,
  phone: string,
): Bill | null {
  if (!phone || phone === server || !p.merchantName || !p.currency) return null;
  if (
    [server, phone].some(
      (t) => key(t.trim().split("\n")[0]) !== key(p.merchantName!),
    )
  )
    return null;
  const date = registerDate(server);
  if (
    !date ||
    date !== registerDate(phone) ||
    (p.billDate && !p.billDate.startsWith(date.slice(0, 10)))
  )
    return null;
  const a = registerReview(p, server),
    b = registerReview(p, phone);
  if (
    !a ||
    !b ||
    a.total !== b.total ||
    a.currency !== b.currency ||
    a.items.length !== b.items.length
  )
    return null;
  const items: Bill["items"] = [];
  for (const [i, item] of a.items.entries()) {
    const description = alignedLabel(item.description, b.items[i].description);
    if (!description || item.amount !== b.items[i].amount) return null;
    items.push({ ...item, description });
  }
  return { ...a, items, billDate: date };
}

// A modifier printed below a drink belongs to that drink. Verify the entire
// priced span, tender and change before attaching any modifiers.
export function cashWithModifiers(p: Bill, text: string): Bill | null {
  if (
    p.currency !== "MYR" ||
    p.currencyWarning ||
    p.invoiceSuggestion ||
    p.discount ||
    p.tip ||
    p.rounding ||
    p.serviceCharge ||
    p.tax ||
    /\b(?:refund|void|discount|cashback|deposit|coupon)\b/i.test(text)
  )
    return null;
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const end = rows.findIndex((l) =>
    /^Total after rounding\s+[eR]M\d+\.\d\d$/i.test(l),
  );
  if (end < 3) return null;
  const pay = minor(rows[end].slice(rows[end].lastIndexOf("M") + 1));
  const cash = minor(rows[end + 1]?.match(/^CASH RM(\d+\.\d\d)$/i)?.[1]);
  const change = minor(rows[end + 2]?.match(/^Change RM(\d+\.\d\d)$/i)?.[1]);
  if (
    !pay ||
    !cash ||
    change == null ||
    cash - change !== pay ||
    (p.total && minor(p.total) !== pay)
  )
    return null;
  const start = rows.findIndex((l) =>
    /^Date:\s*20\d\d\/\d\d\/\d\d\s+\d\d:\d\d/.test(l),
  );
  if (start < 1 || start >= end) return null;
  const iso = rows[start].match(/20\d\d\/\d\d\/\d\d/)![0].replaceAll("/", "-");
  if (
    !(Date.parse(iso) <= Date.now() + 86400000) ||
    !new Date(iso).toISOString().startsWith(iso) ||
    (p.billDate && !p.billDate.startsWith(iso))
  )
    return null;
  const items: Bill["items"] = [];
  let sum = 0,
    mods = 0;
  for (const row of rows.slice(start + 1, end)) {
    const mod = row.match(/^:([\p{L}01][\p{L}01 '-]{1,32})$/u);
    if (mod && items.length) {
      items[items.length - 1].description += " " + row;
      mods++;
      continue;
    }
    const m = row.match(/^([\p{L}][\p{L}\d '&.-]{1,60})\s+1\s+RM(\d+\.\d\d)$/u);
    if (
      !m ||
      /\b(?:total|cash|change|fee|tax|service|payment|balance)\b/i.test(m[1])
    )
      return null;
    const value = minor(m[2]);
    if (!value) return null;
    items.push({ description: m[1], amount: money(value) });
    sum += value;
  }
  if (!mods || sum !== pay) return null;
  const suffix = rows[1].match(/^(Sdn Bhd)\s+\([\d-]+[A-Z]\)$/i);
  const merchantName =
    suffix && key(p.merchantName ?? "") === key(rows[0])
      ? rows[0] + " " + suffix[1]
      : p.merchantName;
  return cleanMenuGlyphs({
    ...p,
    merchantName,
    items,
    billDate: iso + "T00:00:00.000Z",
    total: money(pay),
    subtotal: money(pay),
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, p.confidence),
  });
}

// Some fiscal printers put the amount above the following description
// in OCR order. Only accept one complete alternating table with an explicit
// item count, matching tender, and no discounts or additional charges.
export function alternatingFiscal(p: Bill, text: string): Bill | null {
  if (
    p.currency !== "EUR" ||
    p.currencyWarning ||
    p.invoiceSuggestion ||
    p.discount ||
    p.tax ||
    p.tip ||
    p.rounding ||
    p.serviceCharge ||
    !/\bSCONTRINO FISCALE\b/i.test(text) ||
    /\b(?:sconto|reso|storno|annullo)\b/i.test(text)
  )
    return null;
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const n = Number(text.match(/\bP[Z2]\.\s*(\d{1,2})\b/i)?.[1]);
  const end = rows.findIndex((s) => /^TOTALE\s*€?\s*\d+[.,]\d\d$/i.test(s));
  if (!n || n < 2 || end < 2 * n || rows[end + 2]?.toUpperCase() !== "CONTANTE")
    return null;
  const pay = cents(rows[end].match(amount)![2]);
  if (
    !pay ||
    !/^\d+[.,]\d\d$/.test(rows[end + 1]) ||
    cents(rows[end + 1]) !== pay ||
    (p.total && minor(p.total) !== pay)
  )
    return null;
  const first = end - 2 * n + 1;
  const m = rows[first].match(amount);
  if (!m || amount.test(rows[first - 1])) return null;
  const items: Bill["items"] = [];
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const desc = (i ? rows[first + 2 * i] : m[1]).trim();
    const raw = i ? rows[first + 2 * i - 1] : m[2];
    if (
      !/^[\p{L}][\p{L} '\\/-]{1,60}$/u.test(desc) ||
      /\b(?:iva|totale|resto|contante|sconto)\b/i.test(desc) ||
      !/^\d+[.,]\d\d$/.test(raw)
    )
      return null;
    const v = cents(raw);
    if (!v) return null;
    items.push({ description: desc, amount: money(v) });
    sum += v;
  }
  if (sum !== pay) return null;
  return {
    ...p,
    items,
    total: money(pay),
    subtotal: money(pay),
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, p.confidence),
  };
}

// Tax-inclusive receipts with an explicit quantity, unit price and extension.
// Require cash, item sum and the tax recap to agree independently.
export function extendedCash(p: Bill, text: string): Bill | null {
  if (
    p.currency !== "EGP" ||
    p.currencyWarning ||
    p.invoiceSuggestion ||
    p.discount ||
    p.tip ||
    p.rounding ||
    p.serviceCharge ||
    !/\bEgypt\b/i.test(text) ||
    /\b(?:void|refund|return|coupon)\b/i.test(text)
  )
    return null;
  const rows = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const start = rows.findIndex((s) => /Qty.{0,12} Amount$/i.test(s));
  const end = rows.findIndex((s) => /^Total: \d+\.\d\d$/i.test(s));
  if (
    start < 0 ||
    end <= start + 1 ||
    rows.filter((s) => /^Total:/i.test(s)).length !== 1
  )
    return null;
  const pay = minor(rows[end].slice(7)),
    cash = minor(rows[end + 1]?.match(/^Cash: (\d+\.\d\d) L\.E$/i)?.[1]);
  const net = minor(text.match(/^Subtotal: (\d+\.\d\d)$/im)?.[1]),
    vat = minor(text.match(/^VAT: (\d+\.\d\d)$/im)?.[1]);
  const changes = rows.filter((row) => /^change due:/i.test(row));
  const change =
    changes.length === 1
      ? minor(changes[0].match(/^change due: -?(\d+\.\d{2})$/i)?.[1])
      : null;
  const tendered = rows.filter((row) => /^total tendered:/i.test(row));
  if (
    !pay ||
    cash === null ||
    change === null ||
    cash - change !== pay ||
    (change > 0 && tendered.length !== 1) ||
    tendered.some(
      (row) =>
        minor(row.match(/^total tendered: (\d+\.\d{2})$/i)?.[1]) !== cash,
    ) ||
    !net ||
    vat == null ||
    net + vat !== pay ||
    (p.total && minor(p.total) !== pay) ||
    rows.some(
      (s) => /^(?:Discounts|Shipping):/i.test(s) && !s.endsWith(": 0.00"),
    )
  )
    return null;
  const items: Bill["items"] = [];
  let sum = 0;
  for (let i = start + 1; i < end; i++) {
    let row = rows[i];
    if (/^\d+\.000@\d+\.\d\d$/.test(row)) {
      const next = rows[i + 1]?.match(/^(.+) (\d+(?:\.\d\d)?) L\.E$/);
      if (!next || rows[i + 2] !== "L.E") return null;
      row = next[1] + " " + row + " L.E " + next[2] + " L.E";
      i += 2;
    }
    const m = row.match(
      /^(.+?) (\d{1,3})\.000@(\d+\.\d\d) [L£]\.E (\d+(?:\.\d\d)?) L\.E$/,
    );
    if (
      !m ||
      !/\p{L}/u.test(m[1]) ||
      /\b(?:payment|cash|tax|discount|total|tender|change)\b/i.test(m[1])
    )
      return null;
    const unit = minor(m[3]),
      value = minor(m[4]),
      qty = Number(m[2]);
    if (!unit || !value || unit * qty !== value) return null;
    items.push({
      description: qty > 1 ? qty + " × " + m[1] : m[1],
      quantity: qty,
      unitPrice: money(unit),
      amount: money(value),
    });
    sum += value;
  }
  if (sum !== pay || !items.length) return null;
  // Match a business domain to a recurring product prefix and the printed
  // address. Never use the customer name or an email local part as the shop.
  const domain = text.match(/^www\.\s*([a-z -]+)\.com\s*$/im)?.[1];
  const name =
    domain &&
    items
      .map((i) => i.description.split(" ").slice(0, 2).join(" "))
      .find(
        (s) =>
          key(s) === key(domain) &&
          /^[a-z]+ [a-z]+$/i.test(s) &&
          items.filter((i) =>
            i.description.toLowerCase().startsWith(s.toLowerCase() + " "),
          ).length >= 2 &&
          key(
            text.match(/^Address:[ \t]*(?:\r?\n)?([^\n]+)/im)?.[1] ?? "",
          ).includes(key(s)),
      );
  return {
    ...p,
    merchantName: name || p.merchantName,
    items,
    total: money(pay),
    subtotal: money(pay),
    tax: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(55, p.confidence),
  };
}

export function singlePack(p: Bill, text: string): Bill | null {
  if (
    !p.total ||
    p.currencyWarning ||
    p.invoiceSuggestion ||
    p.discount ||
    p.tip ||
    p.rounding ||
    p.serviceCharge ||
    /\b(?:void|refund|discount|deposit)\b/i.test(text)
  )
    return null;
  const matches = [
    ...text.matchAll(
      /^Descript[ i]+on Qty U\. price Total TAX\s*\n([a-z][a-z ]+ \(\d+ [a-z]+)\)?\n(\d+) x (\d+\.\d\d) (\d+\.\d\d) [A-Z]{1,3}\nTotal \(Excluding GST\):/gim,
    ),
  ];
  if (matches.length !== 1) return null;
  const [, label, q, u, v] = matches[0],
    price = minor(u),
    pay = minor(v);
  if (
    !price ||
    !pay ||
    price * Number(q) !== pay ||
    minor(p.total) !== pay ||
    minor(text.match(/^TOTAL: (\d+\.\d\d)$/im)?.[1]) !== pay
  )
    return null;
  return {
    ...p,
    items: [
      {
        description: q + " × " + label + ")",
        quantity: Number(q),
        unitPrice: money(price),
        amount: money(pay),
      },
    ],
    subtotal: money(pay),
    tax: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(50, p.confidence),
  };
}

// A stray £ in an L.E column is weak evidence compared with two complete
// cash reconciliations. Never override an explicit competing payment currency.
export function pairedExtendedCash(
  p: Bill,
  server: string,
  phone: string,
): Bill | null {
  if (
    !phone ||
    server === phone ||
    ![server, phone].every(
      (t) =>
        /Cash: \d+\.\d\d L\.E/i.test(t) &&
        !/[£€$₱]|\b(?:GBP|USD|EUR|PHP)\b/i.test(t.replace(/£\.E/g, "L.E")),
    )
  )
    return null;
  const seed: Bill = {
    ...p,
    currency: "EGP",
    currencyMentions: ["EGP"],
    currencySource: "receipt_location",
  };
  const a = extendedCash(seed, server),
    b = extendedCash(seed, phone);
  if (
    !a ||
    !b ||
    !a.billDate ||
    a.merchantName !== b.merchantName ||
    a.total !== b.total ||
    a.items.length !== b.items.length
  )
    return null;
  if (
    ![server, phone].every((t) =>
      t.includes("Date: " + a.billDate!.slice(0, 10)),
    )
  )
    return null;
  if (
    !a.items.every(
      (x, i) =>
        x.quantity === b.items[i].quantity &&
        x.unitPrice === b.items[i].unitPrice &&
        x.amount === b.items[i].amount &&
        key(x.description).replace(/\D/g, "") ===
          key(b.items[i].description).replace(/\D/g, ""),
    )
  )
    return null;
  return a;
}

// A visual read can drop the leading count or flatten a percentage into a
// generic charge. Restore only independently printed quantities and fees,
// leaving the chosen spelling, total, and ordered prices unchanged.
export function retainPrintedUnits(
  p: Bill,
  server: string,
  phone: string,
): Bill {
  if (!p.total || !p.serviceCharge || p.tax || !phone || phone === server)
    return p;
  const a = registerReview(p, server),
    b = registerReview(p, phone);
  if (
    !a ||
    !b ||
    a.items.length !== p.items.length + 1 ||
    a.items.length !== b.items.length
  )
    return p;
  const fee = a.items.at(-1)!;
  if (
    !/^service charge? \d+(?:\.\d+)?%$/i.test(fee.description) ||
    key(fee.description) !== key(b.items.at(-1)!.description) ||
    minor(fee.amount) !== minor(p.serviceCharge) ||
    fee.amount !== b.items.at(-1)!.amount
  )
    return p;
  const items: Bill["items"] = [];
  for (const [i, item] of p.items.entries()) {
    const left = a.items[i],
      right = b.items[i];
    if (
      minor(item.amount) !== minor(left.amount) ||
      left.amount !== right.amount
    )
      return p;
    const m = left.description.match(/^(\d+) (.+) @ (\d+\.\d\d)$/);
    let description = item.description;
    if (m && left.description === right.description) {
      const compact = (s: string) => key(s).replace(/([a-z])\1+/g, "$1");
      if (compact(description) === compact(m[2] + " @ " + m[3]))
        description = m[1] + " " + description;
    }
    items.push({ ...item, description });
  }
  return {
    ...p,
    items: [...items, fee],
    serviceCharge: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, p.confidence),
  };
}
