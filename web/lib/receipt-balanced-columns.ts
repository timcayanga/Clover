import { receiptNonMerchantText } from "../../shared/split-bill-experience";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { singlePrintedPurchaseDate } from "./receipt-date-evidence";

// A phone can read a column of prices separately from the descriptions.
// Only use geometrically rejoined rows, and require a unique payable in cents.
export const price =
  /^(.*?)\s*(?:RM|S\$|EGP|[$£€])?\s*(\d{1,7})[.,]\s*(\d{2})$/i;
export const money = (n: number) => (n / 100).toFixed(2);
const summary =
  /^(?:sub[ -]?t[o0]tal|su8-t0tal|net|amount before tax|(?:bar|food) subtotal)\b/i;
export const payable =
  /^(?:grand\s+)?total(?:\s+(?:due|amount|payable))?\s*:?$/i;
const fee =
  /^(?:(?:\d+(?:\.\d+)?%)\s*)?(?:total taxes|tax(?: \d)?|gst|vat|gratuity|service charg[e]?|tip)(?:\s+\d+(?:\.\d+)?%?)?\s*:?$/i;

export function balancedColumns(p: Bill, text: string): Bill | null {
  if (
    p.currencyWarning ||
    p.currency === "MIXED" ||
    p.discount ||
    p.rounding ||
    /\b(?:void|refund|discount|coupon|deposit|change due|balance forward|credit note|reprint)\b/i.test(
      text,
    )
  )
    return null;
  const rows = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const totals = rows
    .map((s, i) => (payable.test(s.match(price)?.[1].trim() ?? "") ? i : -1))
    .filter((i) => i >= 0);
  if (totals.length !== 1) return null;
  const end = totals[0],
    match = rows[end].match(price)!;
  const cents = (m: RegExpMatchArray) => Number(m[2]) * 100 + Number(m[3]);
  const total = cents(match);
  if (!total || (p.total && Math.round(Number(p.total) * 100) !== total))
    return null;
  const products: Bill["items"] = [],
    charges: Bill["items"] = [];
  let sum = 0,
    extras = 0,
    closed = false,
    subtotal = false;
  for (const row of rows.slice(0, end)) {
    if (
      !products.length &&
      /\b(?:tel|fax|phone|www|vat reg|gst reg)\b/i.test(row)
    )
      continue;
    const m = row.match(price);
    if (!m) {
      if (products.length && !/^(?:\d+|[-= ]+)$/.test(row)) return null;
      continue;
    }
    let name = m[1].trim();
    if (/^ITEM QTY PRICE$/im.test(text)) name = name.replace(/\s+1$/, "");
    if (p.currency === "EUR" && /€/.test(text) && / e \d+,\d\d$/.test(row))
      name = name.replace(/ e$/, "");
    const value = cents(m);
    if (!name) return null;
    if (summary.test(name)) {
      if (
        !sum ||
        (value !== sum &&
          value !== sum + extras &&
          !(value < sum && /inclusive of/i.test(text)))
      )
        return null;
      closed = true;
      subtotal = true;
      continue;
    }
    if (fee.test(name)) {
      closed = true;
      charges.push({
        description: name.replace(/:$/, ""),
        amount: money(value),
      });
      extras += value;
      continue;
    }
    if (
      closed ||
      !value ||
      /\b(?:total|subtotal|cash|visa|mastercard|paid|payment|tender|change|balance|amount due|savings|card|tax|vat|gst)\b/i.test(
        name,
      )
    )
      return null;
    // A repeated unit price may be removed only when it equals the extension.
    const unit = name.match(price);
    if (unit) {
      if (cents(unit) !== value) return null;
      name = unit[1].trim();
    }
    name = name.replace(/^1\s*(?:[<«]+\s*|[x×]\s+|\s+)/i, "").trim();
    if (
      /^(?:[-−(]|GCASH\b|GCASH_|serial\b|tender\b|payment\b|invoice\b)/i.test(
        name,
      ) ||
      !/\p{L}/u.test(name) ||
      /[-−(]$/.test(name) ||
      name.length > 120
    )
      return null;
    products.push({ description: name, amount: money(value) });
    sum += value;
  }
  if (products.length < 2 || (!subtotal && !charges.length && !p.total))
    return null;
  const inclusive =
    sum === total &&
    extras > 0 &&
    /inclusive of|tax included/i.test(text) &&
    charges.every((i) => /^(gst|vat|tax)\b/i.test(i.description));
  if (!inclusive && sum + extras !== total) return null;
  const billDate = p.billDate;
  return {
    ...p,
    billDate,
    items: inclusive ? products : [...products, ...charges],
    subtotal: money(sum),
    total: money(total),
    tax: null,
    serviceCharge: null,
    tip: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(p.confidence, 65),
  };
}

export const key = (s: string) =>
  s
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\d]/gu, "");
export const minor = (v: unknown) => {
  if (typeof v !== "number" && typeof v !== "string") return null;
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(String(v))) return null;
  return Math.round(Number(v) * 100);
};
export function regionalPrint(text: string) {
  const uk =
    /\bVAT\s*(?:No\.?|number)?\s*:?\s*(?:GB)?(?:\d[ -]*){9}(?!\d)/i.test(
      text,
    ) && /\b(?:London|020[ (.-]*\d{3,4}[ .-]*\d{3,5})\b/i.test(text);
  const egypt =
    (/\b(?:Egypt|Cairo)\b/i.test(text) && /\d\s*L\.?E\b/i.test(text)) ||
    (/^\s*total\s+L\.?E\.?\s+\d+[.,]\d\d\s*$/im.test(text) &&
      /^\s*(?:cash|change)\b/im.test(text));
  const singapore =
    (/\bS\$\s*:?\s*\d/i.test(text) &&
      /\b(?:Singapore|S.ng.p.re|Sng.p.re)\s+\w{6}\b/i.test(text)) ||
    (/\bGST Reg No\.?\s*:?\s*\d{9}[A-Z]\b/i.test(text) &&
      /\bTel\s*:?\s*\+?65\D{1,3}\d{8}\b/i.test(text));
  const euro =
    (/\bP\.?IVA\s*\d{11}\b/i.test(text) &&
      /\bSCONTRINO FISCALE\b/i.test(text)) ||
    (/\bTVA\b/i.test(text) && /\bTOTAL\s+E[UL]RO\b/i.test(text));
  return [
    euro ? "EUR" : "",
    uk ? "GBP" : "",
    egypt ? "EGP" : "",
    singapore ? "SGD" : "",
  ].filter(Boolean);
}

export function extendPrintedHeading(
  name: string | null,
  text: string,
  visual: unknown,
) {
  if (
    !name ||
    typeof visual !== "string" ||
    /\b(?:own(?:ed)?|operated|managed) by\b|#\s*\d+$/i.test(visual) ||
    !key(name) ||
    !key(visual).startsWith(key(name)) ||
    key(visual).length <= key(name).length ||
    visual.length > 80
  )
    return name;
  const header = text.split(/\r?\n/).slice(0, 4).map(key).join("");
  const words = visual.trim().split(/\s+/);
  const heading = text.trim().split(/\r?\n/).slice(0, 2).map(key).join("");
  if (
    words.length >= 3 &&
    words.length <= 5 &&
    key(words[0]) === key(name) &&
    key(words[1]).length >= 4 &&
    heading === key(words.slice(0, 2).join("")) &&
    /^(?:bakery|cafe|restaurant|market|coffee|kitchen|grill|hotel)$/i.test(
      words.slice(2).join(" "),
    )
  )
    return visual;
  const rest = key(visual).slice(key(name).length);
  return header.includes(key(visual)) ||
    (rest.length >= 4 && header.includes(rest))
    ? visual
    : name;
}

function conflictingCurrency(text: string, region: string) {
  const codes =
    text
      .toUpperCase()
      .match(
        /\b(?:USD|EUR|GBP|MYR|PHP|SGD|EGP|CAD|AUD|JPY|CNY|INR|THB|HKD)\b/g,
      ) ?? [];
  return (
    codes.some((c) => c !== region) ||
    (region !== "EUR" && /€(?!\p{L})|\d\s*€/u.test(text)) ||
    (region !== "GBP" && /£/.test(text)) ||
    (region !== "PHP" && /₱/.test(text))
  );
}
export function printedFields(
  p: Bill,
  text: string,
  visual?: Record<string, unknown>,
): Bill {
  const regions = regionalPrint(text);
  const dateTokens = new Set(
    text.match(
      /\b(?:\d{1,2}[./-]\d{1,2}[./-](?:20\d\d|\d\d)|20\d\d-\d\d-\d\d)\b/g,
    ) ?? [],
  );
  const region = regions.length === 1 ? regions[0] : null;
  let currency = p.currency,
    billDate =
      p.billDate ??
      weekdayStamp(text, visual?.transaction_date) ??
      datedRegister(text, visual?.transaction_date),
    merchantName = p.merchantName;
  if (
    region &&
    !p.currencyWarning &&
    (!p.currencyMentions.length ||
      p.currencyMentions.every((c) => c === region)) &&
    (p.currencySource === "user_default" || !currency) &&
    (!visual?.currency || visual.currency === region) &&
    !conflictingCurrency(text, region)
  )
    currency = region;
  const head = text.trim().split("\n")[0].trim();
  if (receiptNonMerchantText(merchantName, text)) merchantName = null;
  if (
    /^(?:arrivederci|thank you|visit us|expected delivery|above,? gratuity|please visit)/i.test(
      merchantName ?? "",
    )
  ) {
    merchantName =
      /^[\p{L}][\p{L} &.'-]{2,55}$/u.test(head) &&
      /^(?:\d{1,6}[ .]|via |rue )/im.test(
        text.split("\n").slice(1, 4).join("\n"),
      ) &&
      !receiptNonMerchantText(head, text) &&
      !/^(?:welcome|thank|receipt|order|invoice|customer|please)\b/i.test(head)
        ? head
        : null;
  }
  const store = head.match(/^([\p{L}][\p{L} &.'-]{2,48})\s+#\d{2,8}$/u);
  if (
    store &&
    /\b(?:drawer|cashier|terminal|reg)\b/i.test(text) &&
    (!merchantName || /\b(?:visit|sign|rewards|thank)\b/i.test(merchantName))
  )
    merchantName = store[1];
  const legal = head.match(
    /^(.+?\b(?:BHD|LTD|INC|LLC))\.?\s*\([\d-]+[A-Z]\)$/i,
  );
  if (legal && /\b(?:flr|floor|road|street)\b/i.test(merchantName ?? ""))
    merchantName = legal[1];
  const trade = head.match(
    /^(.{3,60}?)\s+(?:own(?:ed)?|operated|managed) by\s+\S/i,
  );
  if (trade && merchantName && key(merchantName).startsWith(key(trade[1])))
    merchantName = trade[1];
  if (merchantName && visual && typeof visual.merchant_raw === "string") {
    const tradeLine = text
      .split("\n")
      .find((l) => key(l) === key(String(visual.merchant_raw)));
    const trading = tradeLine?.match(
      /^(.{3,60}?)\s+(?:own(?:ed)?|operated|managed) by\s+\S/i,
    );
    if (trading && key(merchantName) === key(visual.merchant_raw))
      merchantName = trading[1];
  }
  if (
    merchantName &&
    visual &&
    typeof visual.merchant_raw === "string" &&
    key(merchantName) === key(visual.merchant_raw)
  ) {
    const branch = merchantName.match(
      /^([\p{L}][\p{L} &.'-]{2,55})\s+#\d{2,8}$/u,
    );
    if (
      branch &&
      text
        .split("\n")
        .some((l) => l.trim().toLowerCase() === merchantName!.toLowerCase()) &&
      /\b(?:drawer|reg|cashier|terminal)\b/i.test(text)
    )
      merchantName = branch[1];
  }
  if (visual)
    merchantName = extendPrintedHeading(
      merchantName,
      text,
      visual.merchant_raw,
    );
  if (
    !billDate &&
    dateTokens.size <= 1 &&
    !/\b(?:expiry|expires|delivery date|due date|valid until)\b/i.test(text)
  ) {
    const candidate = singlePrintedPurchaseDate(
      text
        .replace(/\b(\d{1,2}-[a-z]{3}-20\d\d)(\d\d?:\d\d:\d\d)/gi, "$1 $2")
        .replace(/\b(\d{1,2} [a-z]{3})['’](\d\d)(?= \d\d?:\d\d)/gi, "$1 $2"),
    );
    if (
      candidate &&
      (!visual?.transaction_date ||
        candidate.slice(0, 10) ===
          String(visual.transaction_date).slice(0, 10)) &&
      /\b(?:date|sale|purchase|transaction)\b|\d\d?:\d\d/i.test(text) &&
      Date.parse(candidate) <= Date.now() + 86400000
    )
      billDate = candidate;
    const dates = [
      ...text.matchAll(/\b(\d\d?)[/-](\d\d?)[/-](20\d\d|\d\d)\b/g),
    ];
    if (
      !billDate &&
      dates.length >= 1 &&
      new Set(dates.map((d) => d[0])).size === 1 &&
      region
    ) {
      const [, d, m, y] = dates[0],
        iso =
          (y.length === 2 ? "20" : "") +
          y +
          "-" +
          m.padStart(2, "0") +
          "-" +
          d.padStart(2, "0");
      if (
        (!visual?.transaction_date || iso === visual.transaction_date) &&
        Date.parse(iso) <= Date.now() + 86400000 &&
        new Date(iso).toISOString().startsWith(iso)
      )
        billDate = iso + "T00:00:00.000Z";
    }
  }
  if (
    currency === p.currency &&
    billDate === p.billDate &&
    merchantName === p.merchantName
  )
    return p;
  return {
    ...p,
    merchantName,
    billDate,
    currency,
    ...(currency !== p.currency
      ? { currencySource: "receipt_location" as const }
      : {}),
    requiresReview: true,
    confidence: Math.min(p.confidence, 60),
  };
}

export function cashColumn(p: Bill, text: string): Bill | null {
  // Cash alone can exceed the sale. Require exact item count, currency, sum
  // and a single cash line with no change or other settlement amounts.
  if (
    p.currency !== "MYR" ||
    p.currencyWarning ||
    p.discount ||
    p.tax ||
    p.tip ||
    p.serviceCharge ||
    p.rounding
  )
    return null;
  const m = text
    .trim()
    .match(/\nITEMS\s+(\d{1,2})[Q]?\s+CASH\s+RM\s*(\d+)\.\s*([0-9O]{2})$/i);
  if (!m || !m.index) return null;
  const before = text.slice(0, m.index).trim().split("\n"),
    count = Number(m[1]);
  if (
    count < 2 ||
    count > before.length ||
    /\b(?:refund|discount|change|void|total|tender)\b/i.test(before.join("\n"))
  )
    return null;
  const items: Bill["items"] = [];
  for (const s of before.slice(-count)) {
    const r = s.match(/^([\p{L}][\p{L} &'/-]{1,60})\s+RM\s*(\d+)\.(\d\d)$/iu);
    if (!r) return null;
    items.push({ description: r[1].trim(), amount: r[2] + "." + r[3] });
  }
  const total = m[2] + "." + m[3].replace(/O/gi, "0");
  if (
    (p.total && minor(p.total) !== minor(total)) ||
    items.reduce((s, i) => s + minor(i.amount)!, 0) !== minor(total)
  )
    return null;
  const heading = before[0].match(/^(RESTORAN|RESTAURANT|CAFE)(?:\s+\(\d+)?$/i);
  const merchantName =
    heading &&
    /^[\p{L} &'-]{2,38}$/u.test(before[1]) &&
    /^\d/.test(before[2] ?? "")
      ? heading[1] + " " + before[1]
      : p.merchantName;
  return {
    ...p,
    merchantName,
    total,
    subtotal: total,
    items,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, p.confidence),
  };
}

// Revalidate the exact printed table on the server, after hash and financial
// scope checks. This shortcut only returns an editable review, never a split.
export function supportedPhoneTable(p: Bill, text: string) {
  if (
    !p.billDate ||
    !p.merchantName ||
    p.currencyWarning ||
    !p.total ||
    !p.items.length ||
    receiptNonMerchantText(p.merchantName, text) ||
    !p.requiresReview ||
    !p.itemAmountsNeedReview
  )
    return false;
  const cash = cashColumn(p, text);
  const euro =
    p.currency === "EUR" &&
    /€/.test(text) &&
    /^total\s*:\s*€\s*\d+,\d\d\s*$/im.test(text) &&
    key(text.split("\n")[0]) === key(p.merchantName) &&
    !p.tax &&
    !p.tip &&
    !p.serviceCharge;
  const candidate = cash ?? (euro ? balancedColumns(p, text) : null);
  return (
    !!candidate &&
    candidate.merchantName === p.merchantName &&
    candidate.total === p.total &&
    candidate.items.length === p.items.length &&
    candidate.items.every(
      (item, i) =>
        p.items[i].description === item.description &&
        minor(item.amount) === minor(p.items[i].amount),
    )
  );
}

// Recover a two-price menu only when an independent count and both printed
// summaries agree. A repeated price is a unit column, never a second purchase.
export function countedMenu(p: Bill, text: string): Bill | null {
  if (
    p.currencyWarning ||
    p.currency === "MIXED" ||
    p.invoiceSuggestion ||
    p.discount ||
    p.rounding ||
    p.tax ||
    p.tip ||
    p.serviceCharge ||
    /\b(?:refund|void|discount|change|deposit|coupon|tax|service charge)\b/i.test(
      text,
    )
  )
    return null;
  const parts = text
    .trim()
    .match(
      /(?:^|\n)(?:qty\s+)?price\s+(?:amt|amount)(?:\([^\n]*\))?\s*\n([\s\S]+?)\nqty\s*:\s*(\d{1,3})\s*\nsub\s*total\s*(?:S\$|\$)?\s*:?\s*(\d+\.\d\d)\s*\n(?:amount|total)\s*(?:S\$|SS|\$)?\s*:?\s*(\d+\.\d\d)(?:\s+cash)?$/i,
    );
  if (
    !parts ||
    minor(parts[3]) !== minor(parts[4]) ||
    (p.total && minor(p.total) !== minor(parts[3]))
  )
    return null;
  let sum = 0,
    count = 0;
  const items: Bill["items"] = [];
  for (const row of parts[1].split("\n")) {
    if (/^1$/.test(row.trim())) continue;
    const m = row
      .trim()
      .match(
        /^(?:(\d+)\s+)?([\p{L}][\p{L} &'/-]{1,75})\s+(\d+\.\d\d)\s+(\d+\.\d\d)$/u,
      );
    if (
      !m ||
      /^(?:cash|change|total|paid|balance|payment|tender|card)\b/i.test(m[2])
    )
      return null;
    const unit = minor(m[3]),
      amount = minor(m[4]);
    if (!unit || !amount || amount % unit) return null;
    const q = amount / unit;
    if (q > 99 || (m[1] && Number(m[1]) !== q)) return null;
    sum += amount;
    count += q;
    items.push({
      description: (q > 1 ? q + " × " : "") + m[2].trim(),
      amount: money(amount),
    });
  }
  if (items.length < 2 || count !== Number(parts[2]) || sum !== minor(parts[3]))
    return null;
  return {
    ...p,
    items,
    total: money(sum),
    subtotal: money(sum),
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, p.confidence),
  };
}

// A slanted photo can shift the entire amount column down by one row.
// Pair by vertical order within each column. Require complete one-to-one
// coverage, a nearby amount for every label, and independent summary math.
export function offsetMenu(
  p: Bill,
  lines: import("../../shared/device-text-evidence").OpticalTextLine[],
): Bill | null {
  if (
    p.total ||
    p.invoiceSuggestion ||
    p.currencyWarning ||
    p.currency === "MIXED" ||
    p.discount ||
    p.rounding ||
    p.serviceCharge ||
    p.tip ||
    lines.length > 400
  )
    return null;
  const y = (l: (typeof lines)[number]) => (l.box[1] + l.box[3]) / 2;
  const sorted = [...lines].sort((a, b) => y(a) - y(b));
  const text = sorted.map((l) => l.text).join("\n");
  if (
    /\b(?:discount|refund|coupon|deposit|change|void|service charge|tip paid|credit note)\b/i.test(
      text,
    )
  )
    return null;
  const totalLabel =
    /^(?:\d\d?:\d\d\s*(?:am|pm)?\s+)?(?:grand )?total(?: due)?\s*:?$/i;
  const ends = sorted.filter((l) => totalLabel.test(l.text.trim()));
  if (ends.length !== 1) return null;
  const end = ends[0];
  const number = /^[$£€]?\s*\d{1,6}[.,]\d\d$/;
  const prices = sorted.filter(
    (l) =>
      l.box[0] >= 0.55 && y(l) < y(end) + 0.045 && number.test(l.text.trim()),
  );
  if (prices.length < 4 || prices.length > 100) return null;
  const low = y(prices[0]) - 0.044;
  const area = sorted.filter(
    (l) =>
      y(l) >= low && y(l) <= Math.max(y(end), y(prices[prices.length - 1])),
  );
  const labels = area.filter(
    (l) =>
      !prices.includes(l) &&
      !/^guest\s*\d+$/i.test(l.text.trim()) &&
      !/^\d{1,2}$/.test(l.text.trim()) &&
      !/^[\p{L} ]+\s+[$£€]?0[.,]00$/u.test(l.text.trim()),
  );
  if (labels.length !== prices.length || labels[labels.length - 1] !== end)
    return null;
  let sum = 0,
    subtotal = 0,
    tax = 0,
    total = 0,
    closed = false;
  const items: Bill["items"] = [];
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i],
      v = prices[i];
    if (l.box[2] > v.box[0] || Math.abs(y(l) - y(v)) > 0.044) return null;
    const amount = minor(v.text.replace(/[^0-9.,]/g, "").replace(",", "."));
    if (!amount) return null;
    const name = l.text.trim().replace(/^1\s+/, "");
    if (l === end) {
      total = amount;
      break;
    }
    if (
      /^(?:sub[ -]?total|food|liquor|beverages|drinks|alcohol)\s*:?$/i.test(
        name,
      )
    ) {
      closed = true;
      subtotal += amount;
      continue;
    }
    if (/^(?:sales )?tax\s*:?$/i.test(name)) {
      if (tax) return null;
      closed = true;
      tax = amount;
      continue;
    }
    if (
      closed ||
      !/[\p{L}]/u.test(name) ||
      /\b(?:total|paid|payment|card|cash|balance|tax|tender|change|amount|due|order|visa|gcash|tip)\b/i.test(
        name,
      ) ||
      /^[-−(]/.test(name)
    )
      return null;
    items.push({ description: name, amount: money(amount) });
    sum += amount;
  }
  if (
    items.length < 2 ||
    !tax ||
    sum !== subtotal ||
    sum + tax !== total ||
    (p.total && minor(p.total) !== total) ||
    (p.tax && minor(p.tax) !== tax && minor(p.tax) !== subtotal)
  )
    return null;
  // Preserve no-cost options as modifiers of the preceding product.
  for (const option of area.filter((l) =>
    /^[\p{L} ]+\s+[$£€]?0[.,]00$/u.test(l.text.trim()),
  )) {
    const index = labels.filter((l) => y(l) < y(option)).length - 1;
    if (index < 0 || index >= items.length) return null;
    items[index].description +=
      " (" + option.text.trim().replace(/\s+[$£€]?0[.,]00$/, "") + ")";
  }
  items.push({ description: "Tax", amount: money(tax) });
  return {
    ...p,
    items,
    total: money(total),
    subtotal: money(sum),
    tax: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, p.confidence),
  };
}

// A close timestamp can be on the next day. Only use the explicitly
// labeled purchase timestamp when the regional order and image read agree.
export function datedRegister(text: string, visual?: unknown) {
  const dayFirst =
    (/\bSingapore\s+\d{6}\b/i.test(text) && /\b(?:GST|S\$)/i.test(text)) ||
    (/\bJalan\b/i.test(text) &&
      /\bGST\b/i.test(text) &&
      /\bRM\b/i.test(text)) ||
    (/\bFactura Simplificada\b/i.test(text) && /\bNIF\b/i.test(text));
  const monthFirst =
    /,\s*(?:AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\s+\d{5}\b/i.test(
      text,
    );
  if (dayFirst === monthFirst) return null;
  const dates = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(?:closed|printed|reprinted)\b/i.test(line)) continue;
    for (const m of line.matchAll(/\b(\d\d?)[/-](\d\d?)[/-](20\d\d)\b/g)) {
      if (
        /expiry|expires|valid until|delivery|due date|refund|birth/i.test(line)
      )
        return null;
      const iso =
        m[3] +
        "-" +
        m[dayFirst ? 2 : 1].padStart(2, "0") +
        "-" +
        m[dayFirst ? 1 : 2].padStart(2, "0");
      dates.add(iso);
    }
  }
  const [iso] = dates;
  if (
    dates.size !== 1 ||
    !(Date.parse(iso) <= Date.now() + 86400000) ||
    new Date(iso).toISOString().slice(0, 10) !== iso ||
    (visual && String(visual).slice(0, 10) !== iso) ||
    !/(?:\b(?:date|receipt|sale)\b|\d\d?:\d\d)/i.test(text)
  )
    return null;
  return iso + "T00:00:00.000Z";
}

// Repair a single damaged month letter only when the weekday independently
// agrees with the calendar. Reject conflicting printed or visual dates.
export function weekdayStamp(text: string, visual?: unknown) {
  const months =
    "JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER".split(
      " ",
    );
  const days = "SUN MON TUE WED THU FRI SAT".split(" ");
  const dates = new Set<string>();
  if (
    /\b(?:expiry|delivery|valid until|due date|expires)\b|\b\d\d?[/-]\d\d?[/-]\d{2,4}\b/i.test(
      text,
    )
  )
    return null;
  for (const m of text
    .toUpperCase()
    .matchAll(
      /^\s*(SUN|MON|TUE|WED|THU|FRI|SAT)\s+([A-Z]{4,9})\s+(\d\d?),\s*(20\d\d)\s*$/gm,
    )) {
    const candidates = months.filter(
      (s) =>
        s.length === m[2].length &&
        [...s].filter((c, i) => c !== m[2][i]).length <= 1,
    );
    if (candidates.length !== 1) return null;
    const d = new Date(Date.UTC(+m[4], months.indexOf(candidates[0]), +m[3]));
    if (
      d.getUTCDate() !== +m[3] ||
      days[d.getUTCDay()] !== m[1] ||
      d.getTime() > Date.now() + 86400000
    )
      return null;
    dates.add(d.toISOString());
  }
  const [date] = dates;
  return dates.size === 1 &&
    (!visual || String(visual).slice(0, 10) === date.slice(0, 10))
    ? date
    : null;
}
