import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  hasConflictingReceiptTotalReading,
  receiptDateDisagreements,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";

const cents = (s: string) => Math.round(Number(s) * 100);
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
function read(p: Bill) {
  if (
    p.currency !== "USD" ||
    p.currencyWarning ||
    p.currencyMentions.some((c) => c !== "USD") ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length ||
    [p.tip, p.discount, p.rounding, p.serviceCharge].some(Number)
  )
    return null;
  const t = readLocalReceiptOcrText(p.receiptText)?.trim().replace(/\r/g, "");
  if (
    !t ||
    !/^take[ -]?out$/im.test(t) ||
    classifyUnsettledPurchaseDocument(t) ||
    hasConflictingCashSettlement(t) ||
    /\b(?:refund|void|unpaid|discount|deposit|gratuity|balance|change|tender|payment|fee|service charge|EUR|GBP|CAD)\b|[£€₱]/i.test(
      t,
    )
  )
    return null;
  const evidence = readReceiptOpticalEvidence(p.receiptText);
  if (
    hasConflictingReceiptTotalReading(evidence) ||
    receiptDateDisagreements(evidence).length
  )
    return null;
  // Never count suggested percentages below the payable as charges.
  const parts = t.split(/^Suggested Tips *$/im);
  if (parts.length !== 2 || /\b(?:total|paid|tip|due)\b/i.test(parts[1]))
    return null;
  const body = parts[0].trim();
  const domain =
    /^order online at\s+(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+)\.+[a-z0-9.-]+\.[a-z]{2,}\/?$/im.exec(
      parts[1],
    )?.[1];
  if (
    !domain ||
    !/^sales tax$/im.test(body) ||
    !/\nTotal$/i.test(body) ||
    /\btip\b/i.test(body)
  )
    return null;
  if (/[-−(] *\$?\d*\.\d\d|\d+,\d\d\b/.test(body)) return null;
  const prices = [...body.matchAll(/\d*\.\d\d\b/g)].map((m) => m[0]);
  if (
    prices.length !== 4 ||
    prices[0] !== prices[1] ||
    !cents(prices[0]) ||
    !cents(prices[2]) ||
    cents(prices[0]) + cents(prices[2]) !== cents(prices[3]) ||
    (p.total && cents(p.total) !== cents(prices[3])) ||
    (p.tax && cents(p.tax) !== cents(prices[2]))
  )
    return null;
  const rows = body
    .replace(/(?:happy|1lappy) *c[aoe]w\b/gi, "")
    .replace(/\$?\d*\.\d\d\b/g, "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    rows.slice(-3).join(" ").toLowerCase() !== "subtotal sales tax total" ||
    rows.filter((s) => /\btotal\b|subtotal/i.test(s)).length !== 2
  )
    return null;
  const start = rows.findIndex((s) => /^1 +[a-z]/i.test(s));
  if (start < 1) return null;
  const lines = rows.slice(start, -3);
  if (
    lines.length > 9 ||
    lines.some(
      (s, i) => !/^[a-z][a-z '&/-]{1,70}$/i.test(i ? s : s.slice(2).trim()),
    )
  )
    return null;
  const stamps = body.match(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g);
  if (stamps?.length !== 1) return null;
  return {
    t,
    domain: domain.toLowerCase(),
    title: rows[0],
    stamp: stamps[0],
    prices,
    lines,
  };
}
export function pairedTakeout(p: Bill, h?: Bill | null): Bill | null {
  if (!h || p.billDate !== h.billDate) return null;
  const a = read(p),
    b = read(h);
  if (
    !a ||
    !b ||
    a.t === b.t ||
    a.domain !== b.domain ||
    a.stamp !== b.stamp ||
    a.prices.join() !== b.prices.join() ||
    key(a.lines[0]) !== key(b.lines[0])
  )
    return null;
  // A matching ordering subdomain can resolve a stylized letter in the
  // printed heading. Do not infer a business from the host alone.
  const slug = a.domain.replace(/^(get|order|eat)-?/, "").replace(/-/g, "");
  const optical = (s: string) => key(s).replace(/z/g, "2").replace(/o/g, "0");
  const title = [a.title, b.title].find((t) => optical(t) === optical(slug));
  if (!title || slug.length < 5) return null;
  const merchantName =
    key(title) === slug ? title : slug[0].toUpperCase() + slug.slice(1);
  // Preserve every modifier, including exclusions. Any disagreement
  // beyond whitespace or punctuation still needs the visual read.
  const mods = a.lines.slice(1);
  if (key(mods.join(" ")) !== key(b.lines.slice(1).join(" "))) return null;
  const [amount, , tax, total] = a.prices;
  return {
    ...p,
    merchantName,
    subtotal: amount,
    total,
    tax: (cents(tax) / 100).toFixed(2),
    items: [
      {
        description: [a.lines[0].replace(/^1 +/, ""), ...mods].join(" "),
        amount,
      },
    ],
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}
