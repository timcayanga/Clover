import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { minor, money, key } from "./receipt-balanced-columns";
import { registerReview } from "./receipt-register-review";
import { readReceiptOpticalEvidence } from "./local-receipt-ocr-envelope";
import { singlePrintedPurchaseDate } from "./receipt-date-evidence";

const unsafe = (p: Bill, text: string) =>
  p.invoiceSuggestion ||
  p.currencyWarning ||
  p.currency === "MIXED" ||
  p.discount ||
  p.tip ||
  p.rounding ||
  /\b(?:refund|void|discount|coupon|deposit|credit note|gratuity paid)\b/i.test(
    text,
  );

// The restaurant may appear above its host hotel. Keep the more specific
// heading only when both captures support the venue, hotel and UK address.
export function venueRegister(
  p: Bill,
  server: string,
  phone: string,
): Bill | null {
  if (
    unsafe(p, server) ||
    p.currency !== "GBP" ||
    !server.includes("£") ||
    !phone.includes("£")
  )
    return null;
  const a = server.trim().split("\n"),
    b = phone.trim().split("\n");
  const subsequence = (short: string, long: string) => {
    if (short.length < 6 || long.length - short.length > 2) return false;
    let i = 0;
    for (const c of long) if (c === short[i]) i++;
    return i === short.length;
  };
  if (
    !/\b(?:Room|Restaurant|Cafe|Bar|Grill|Bistro|Kitchen)$/i.test(b[0]) ||
    !subsequence(key(b[0]), key(a[0])) ||
    !/\b(?:House|Hotel|Inn|Suites)$/i.test(a[1] ?? "") ||
    key(a[1]).length < 7 ||
    key(a[1]).slice(2) !== key(b[1] ?? "").slice(2) ||
    !/^\d+ /.test(a[2] ?? "") ||
    key(a[2]) !== key(b[2] ?? "")
  )
    return null;
  const printed = (s: string) =>
    singlePrintedPurchaseDate(
      s.replace(/\b(\d\d?) ([a-z]{3})['’](\d\d)(?= \d\d?:\d\d)/gi, "$1 $2 $3"),
    );
  const date = printed(server);
  if (
    !date ||
    date !== printed(phone) ||
    (p.billDate && !p.billDate.startsWith(date.slice(0, 10)))
  )
    return null;
  const x = registerReview(p, server),
    y = registerReview(p, phone);
  if (
    !x ||
    !y ||
    x.total !== y.total ||
    x.items.length !== y.items.length ||
    !x.items.every(
      (l, i) =>
        l.amount === y.items[i].amount &&
        key(l.description) === key(y.items[i].description),
    )
  )
    return null;
  return { ...x, merchantName: b[0], billDate: date };
}

// On a quantity/description/price check the rightmost price is already
// extended. Match detached counts by row height. Ignore non-unique matches.
export function countedGuest(
  p: Bill,
  server: string,
  phone: string,
  envelope: string,
  visual?: Record<string, unknown>,
): Bill | null {
  if (
    unsafe(p, server) ||
    unsafe(p, phone) ||
    !/\bLondon\s+[A-Z]{1,2}\w{1,3}\s+\w{3}\b/i.test(server) ||
    !/\bVAT No\./i.test(server) ||
    /[€$₱]|\b(?:EUR|USD|PHP)\b/i.test(server + phone) ||
    p.currencyMentions.some((c) => c !== "GBP")
  )
    return null;
  const rows = server
    .trim()
    .split("\n")
    .map((s) => s.trim());
  if (key(rows[0]) !== key(phone.trim().split("\n")[0])) return null;
  const stamp = server.match(/^Date: (\d\d)\/(\d\d)\/(20\d\d) Time:/m);
  if (!stamp || !phone.includes(stamp[0])) return null;
  const iso = stamp[3] + "-" + stamp[2] + "-" + stamp[1];
  if (
    !(Date.parse(iso) <= Date.now() + 86400000) ||
    !new Date(iso).toISOString().startsWith(iso) ||
    (p.billDate && !p.billDate.startsWith(iso))
  )
    return null;
  const start = rows.findIndex((s) => /^Qty Description Price$/i.test(s));
  const end = rows.findIndex((s) => /^Sub-total: \d+\.\d\d$/i.test(s));
  const fee = rows[end + 1]?.match(
    /^(\d+(?:\.\d+)?% Service Charge): (\d+\.\d\d)$/i,
  );
  const pay = minor(rows[end + 2]?.match(/^Total: (\d+\.\d\d)$/i)?.[1]);
  if (
    start < 1 ||
    end <= start + 2 ||
    !fee ||
    !pay ||
    minor(p.total) !== pay ||
    !phone.includes(rows[end + 2])
  )
    return null;
  const net = minor(rows[end].split(" ").pop()),
    charge = minor(fee[2]);
  if (
    !net ||
    !charge ||
    net + charge !== pay ||
    Math.abs(Math.round((net * parseFloat(fee[1])) / 100) - charge) > 1
  )
    return null;
  const lines = readReceiptOpticalEvidence(envelope);
  const names = lines
    .filter((l) => /^[x×]\s*\p{L}/iu.test(l.text))
    .sort((a, b) => a.box[1] - b.box[1]);
  if (names.length !== end - start - 1) return null;
  const items: Bill["items"] = [];
  let sum = 0;
  for (const [i, row] of rows.slice(start + 1, end).entries()) {
    const m = row.match(/^(?:(\d{1,2}) )?[x×] (.+) (\d+\.\d\d)$/i);
    if (!m || /\b(?:total|cash|tax|payment|change)\b/i.test(m[2])) return null;
    const line = names[i],
      k = key(line.text.slice(1)),
      label = key(m[2]);
    if (
      k !== label &&
      !(
        label.length >= 12 &&
        label.length === k.length + 1 &&
        [...label].some((_, j) => label.slice(0, j) + label.slice(j + 1) === k)
      )
    )
      return null;
    const counts = lines.filter(
      (l) =>
        /^\d{1,2}$/.test(l.text) &&
        l.box[2] < line.box[0] &&
        Math.abs(l.box[1] + l.box[3] - line.box[1] - line.box[3]) <
          1.1 * (line.box[3] - line.box[1]),
    );
    if (counts.length > 1 || (m[1] && counts.length && m[1] !== counts[0].text))
      return null;
    const value = minor(m[3]);
    const seen = Array.isArray(visual?.line_items)
      ? visual.line_items[i]
      : null;
    const witness =
      seen &&
      typeof seen.description === "string" &&
      key(seen.description.replace(/^[x×] /i, "")) === key(m[2]) &&
      minor(String(seen.amount)) === value &&
      Number.isInteger(seen.quantity) &&
      seen.quantity > 0 &&
      seen.quantity <= 99
        ? seen.quantity
        : null;
    const quantity = Number(m[1] ?? counts[0]?.text ?? witness);
    if (witness && quantity !== witness) return null;
    if (!quantity || !value) return null;
    items.push({
      description: quantity + " × " + m[2],
      amount: money(value),
      quantity,
    });
    sum += value;
  }
  if (sum !== net) return null;
  return {
    ...p,
    merchantName: rows[0],
    billDate: iso + "T00:00:00.000Z",
    currency: "GBP",
    currencySource: "receipt_location",
    subtotal: money(net),
    tax: null,
    serviceCharge: null,
    items: [...items, { description: fee[1], amount: money(charge) }],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(55, p.confidence),
  };
}

// Survey invitations sometimes break the tax line away from its amount.
// Never treat prize money, shop numbers or street addresses as purchases.
// The implied tax is review-only and requires independent subtotal and tender.
export function surveyCheck(
  p: Bill,
  server: string,
  phone: string,
): Bill | null {
  if (
    unsafe(p, server) ||
    unsafe(p, phone) ||
    !p.billDate ||
    !p.total ||
    !/\bwin\b/i.test(server) ||
    !/\bwin\b/i.test(phone)
  )
    return null;
  const header = server
    .trim()
    .split("\n")[0]
    .match(/^(.{4,64}?)\s+#\s*(\d{2,8})$/);
  if (
    !header ||
    !phone
      .split("\n")
      .slice(0, 2)
      .some((l) => l.endsWith(header[2]))
  )
    return null;
  const summary = server.match(/^Subtotal (\d+\.\d\d)\nTax\s*\n/im);
  const tender = server.match(
    /^Total (\d+\.\d\d)\nCash (\d+\.\d\d)\nChange (\d+\.\d\d)$/im,
  );
  if (
    !summary ||
    !tender ||
    !phone.includes("Total " + tender[1]) ||
    !phone.includes("Cash " + tender[2])
  )
    return null;
  const pay = minor(tender[1]),
    cash = minor(tender[2]),
    change = minor(tender[3]),
    net = minor(summary[1]);
  if (
    !pay ||
    !net ||
    !cash ||
    change == null ||
    cash - change !== pay ||
    minor(p.total) !== pay ||
    pay <= net ||
    pay > 1.25 * net
  )
    return null;
  const block = phone.match(/^Order [^\n]*\n([\s\S]+?)\nSubtotal\nTax$/im);
  if (!block) return null;
  const items: Bill["items"] = [];
  let sum = 0;
  const other = server.slice(0, summary.index).split("\n");
  for (const row of block[1].split("\n")) {
    const m = row.match(/^1 (.{3,70}) (\d+\.\d\d)$/);
    if (!m || /\b(?:total|tax|cash|change|payment|win|balance)\b/i.test(m[1]))
      return null;
    const k = key(m[1]),
      v = minor(m[2]);
    const matches = other.filter((l) => {
      const b = key(l.replace(/^1 /, "").replace(/ \d+\.\d\d$/, ""));
      return (
        b.length === k.length &&
        [...b].filter((c, i) => k[i] !== c).length <= (k.length >= 10 ? 1 : 0)
      );
    });
    if (!v || matches.length !== 1) return null;
    items.push({ description: m[1], amount: money(v) });
    sum += v;
  }
  if (items.length < 2 || sum !== net) return null;
  return {
    ...p,
    merchantName: header[1],
    items,
    subtotal: money(net),
    tax: money(pay - net),
    serviceCharge: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Route an explicit payment denomination ahead of a stray logo character.
// Require matching tender arithmetic on both captures and preserve ambiguity
// if either capture prints a competing currency beside an amount.
export function retainTenderCurrency(
  p: Bill,
  server: string,
  phone: string,
): Bill {
  if (
    !phone ||
    server === phone ||
    !p.total ||
    unsafe(p, server) ||
    unsafe(p, phone)
  )
    return p;
  for (const text of [server, phone]) {
    if (/(?:[€£$₱]\s*\d|\b(?:USD|GBP|PHP|EUR)\b)/i.test(text)) return p;
    const m = text.match(
      /^Total L\.?E\.? (\d+\.\d\d)\nCash -?(\d+\.\d\d)\nChange (\d+\.\d\d)$/im,
    );
    if (!m) return p;
    const cash = minor(m[2]),
      change = minor(m[3]);
    if (
      !cash ||
      change == null ||
      cash - change !== minor(p.total) ||
      minor(m[1]) !== minor(p.total)
    )
      return p;
  }
  const items = p.items.map((item) => {
    if (!item.description.endsWith(" pes") || !item.amount) return item;
    const corrected = item.description.slice(0, -4) + " pcs";
    if (
      !phone
        .split("\n")
        .some(
          (l) =>
            key(l) === key(corrected + " " + Number(item.amount).toFixed(2)),
        )
    )
      return item;
    return { ...item, description: corrected };
  });
  return {
    ...p,
    items,
    currency: "EGP",
    currencySource: "receipt_location",
    currencyMentions: ["EGP"],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, p.confidence),
  };
}
