import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { normalizeDeviceTextEvidence } from "../../shared/device-text-evidence";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { receiptEditDistance as distance } from "./receipt-paired-header";
import { amount, balanced, eligible } from "./receipt-checked-layout";
import { money } from "./receipt-balanced-columns";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";

export function guestColumnNeeded(p: Bill) {
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  return (
    !p.checkedLayout &&
    p.currency === "USD" &&
    !!p.total &&
    eligible(p, t) &&
    !classifyUnsettledPurchaseDocument(t) &&
    /^Guests?:/im.test(t) &&
    /^Reprint\b/im.test(t) &&
    /^Subtotal \d+\.\d\d\nTax [\d.]+\nTotal (\d+\.\d\d)\nBalance Due \1$/im.test(
      t,
    )
  );
}
const vocabulary =
  "signature tasting pairing seasonal selection special sampler platter appetizer entree dessert beverage cocktail classic premium regular large small sparkling mineral bottled water lager draft draught pilsner wheat pale ale stout cider sake sushi sashimi nigiri tempura ichiban omakase ramen udon miso salmon tuna chicken vegetarian".split(
    " ",
  );
function repair(name: string) {
  return name.replace(/[a-z]{5,}/gi, (word) => {
    const lower = word.toLowerCase();
    if (vocabulary.includes(lower)) return word;
    const matches = vocabulary.filter(
      (v) =>
        v.length === lower.length &&
        distance(v, lower) <= (lower.length >= 9 ? 2 : 1),
    );
    if (matches.length !== 1) return word;
    return word[0] === word[0].toUpperCase()
      ? matches[0][0].toUpperCase() + matches[0].slice(1)
      : matches[0];
  });
}
// The alternate angle must independently show the price column, subtotal,
// tax and both total readings. A clipped leading digit is recoverable only
// from that column, never by inventing the outstanding balance.
export function guestColumn(p: Bill, detail: unknown): Bill {
  if (!guestColumnNeeded(p)) return p;
  const d = normalizeDeviceTextEvidence(detail);
  if (!d?.complete || d.source !== "google_mlkit") return p;
  const t = readLocalReceiptOcrText(p.receiptText)!,
    other = d.text.split("\n");
  const m = t.match(
    /^Reprint[^\n]*\n([\s\S]{1,1400}?)\nSubtotal (\d+\.\d\d)\nTax (\d+\.\d{1,2})\nTotal (\d+\.\d\d)/im,
  );
  if (!m) return p;
  const rows = m[1].split("\n"),
    prices = other.filter((s) => /^\d+\.\d\d$/.test(s));
  if (rows.length < 2 || prices.length !== rows.length + 4) return p;
  const [sub, tax, total, paid] = prices.slice(-4);
  if (
    sub !== m[2] ||
    total !== paid ||
    paid !== m[4] ||
    !tax.startsWith(m[3]) ||
    amount(sub) + amount(tax) !== amount(total)
  )
    return p;
  const items: Bill["items"] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i].match(/^(.+) (\d+\.\d\d)$/);
    if (
      !r ||
      !prices[i].endsWith(r[2]) ||
      prices[i].length - r[2].length > 1 ||
      /\b(?:tax|tip|total|payment|service|discount|void)\b/i.test(r[1])
    )
      return p;
    const pack = r[1].match(/^(.+) \((\d+) ([^\s]?[\d.]+)\)$/);
    const quantity = pack ? Number(pack[2]) : 1;
    if (
      pack &&
      (!quantity ||
        amount(prices[i]) % quantity !== 0 ||
        !pack[3].endsWith(money(amount(prices[i]) / quantity)))
    )
      return p;
    let label = pack ? pack[1] : r[1];
    if (label.length > 160) return p;
    if (pack) {
      const options = other
        .filter((s) => s.includes("("))
        .map((s) => s.split("(")[0].trim())
        .filter((s) => s.length <= 161 && distance(s, label) === 1);
      if (
        options.length === 1 &&
        distance(repair(options[0]), label) <= 2 &&
        repair(options[0]) !== options[0]
      )
        label = options[0];
    }
    const alternatives = other.filter(
      (s) =>
        s.length <= 161 &&
        distance(s.toLowerCase(), label.toLowerCase()) === 1 &&
        !/\d/.test(s),
    );
    if (/\p{L}\d\b/u.test(label) && alternatives.length === 1)
      label = alternatives[0];
    items.push({ description: repair(label), amount: prices[i], quantity });
  }
  let merchant = p.merchantName ?? "";
  // A handle may corroborate a damaged letter in a heading. Require two
  // occurrences in the footer and preserve the original word boundaries.
  const compact = merchant.toLowerCase().replace(/ /g, "");
  const footer = t
    .split(/Balance Due/i)
    .pop()!
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  if (/^[a-z ]{6,45}$/i.test(merchant)) {
    const candidates = new Set<string>();
    for (let i = 0; i + compact.length <= footer.length; i++) {
      const part = footer.slice(i, i + compact.length);
      if (
        distance(part, compact) === 1 &&
        footer.indexOf(part, i + compact.length) >= 0
      )
        candidates.add(part);
    }
    if (candidates.size === 1) {
      const [s] = candidates;
      let j = 0;
      merchant = merchant.replace(/[a-z]/gi, (c) =>
        /[A-Z]/.test(c) ? s[j++].toUpperCase() : s[j++],
      );
    }
  }
  const stamp = t.match(/(\d\d)\/(\d\d)\/(20\d\d)/);
  let billDate = p.billDate;
  if (
    !billDate &&
    stamp &&
    other.includes(stamp[0]) &&
    /^\d{3}-\d{3}-\d{4}$/m.test(t) &&
    /\b[AP]M\b/.test(t)
  ) {
    const iso = stamp[3] + "-" + stamp[1] + "-" + stamp[2];
    if (
      Number.isFinite(Date.parse(iso)) &&
      new Date(iso).toISOString().startsWith(iso)
    )
      billDate = iso;
  }
  if (p.tax && !tax.startsWith(p.tax.replace(/0$/, ""))) return p;
  return (
    balanced({ ...p, billDate, tax: null }, items, amount(total), {
      merchant,
      tax: amount(tax),
    }) ?? p
  );
}
