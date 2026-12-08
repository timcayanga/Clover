import { withoutSurveyDisclaimer } from "./receipt-promotional-footer";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { receiptMetadataLine } from "../../shared/split-bill-experience";

const cents = (s: string) => Math.round(Number(s) * 100);
function day(year: number, month: number, date: number) {
  const d = new Date(Date.UTC(year, month - 1, date));
  return d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === date &&
    +d <= Date.now() + 86400000
    ? d.toISOString()
    : null;
}

// VAT is already inside each marked price. Reconcile each band separately,
// including any weighed produce, before bypassing visual fallback.
export function inclusiveRandBasket(p: Bill): Bill | null {
  const t = readLocalReceiptOcrText(p.receiptText);
  const heading = t?.trim().split("\n")[0] ?? "";
  const footer = t?.match(/^Follow us on Facebook: (.+)$/im)?.[1];
  const merchantName =
    p.merchantName ||
    (/^[a-z][a-z &'-]{2,39}$/i.test(heading) &&
    footer?.toLowerCase().startsWith(heading.toLowerCase() + " ")
      ? heading
      : null);
  if (
    !t ||
    !merchantName ||
    p.currencyWarning ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.participants.length ||
    p.splitAllocations.length ||
    (p.currency !== "ZAR" && p.currencySource !== "user_default") ||
    p.currencyMentions?.some((c) => c !== "ZAR") ||
    !/\.za\b|\b(?:Nedbank|KZN)\b/i.test(t) ||
    !/^VAT No *: *\d{10}$/im.test(t) ||
    /\b(?:void|refund|change|reversal|USD|EUR)\b/i.test(t)
  )
    return null;
  const m =
    /^R\n([\s\S]{1,4800}?)\nTOTAL FOR (\d+) ITEMS (\d+\.\d\d)\nTENDERED [A-Za-z ]+ (\d+\.\d\d)\nTAX INVOICE\nVAT rate excl TAX incl\.\n0\.00% (\d+\.\d\d) 0\.00 (\d+\.\d\d) \*\n15\.00% (\d+\.\d\d) (\d+\.\d\d) (\d+\.\d\d) A\n[^\n]*DATE TIME\n[\d ]+ (\d\d)\.(\d\d)\.(\d\d) \d\d:\d\d$/m.exec(
      t,
    );
  if (
    !m ||
    m[3] !== m[4] ||
    m[5] !== m[6] ||
    cents(m[7]) + cents(m[8]) !== cents(m[9]) ||
    Math.round(cents(m[7]) * 0.15) !== cents(m[8]) ||
    cents(m[5]) + cents(m[9]) !== cents(m[3]) ||
    (p.total && cents(p.total) !== cents(m[3]))
  )
    return null;
  const date = day(2000 + Number(m[12]), Number(m[11]), Number(m[10]));
  if (!date || (p.billDate && p.billDate.slice(0, 10) !== date.slice(0, 10)))
    return null;
  const items: Bill["items"] = [];
  let exempt = 0,
    taxed = 0;
  const rows = m[1].split("\n");
  for (let i = 0; i < rows.length; i++) {
    let row = rows[i];
    const weight =
      /^(\d+\.\d{1,3})kg @ (\d+\.\d\d) R \/kg (\d+\.\d\d) ([A*])$/.exec(
        rows[i + 1] ?? "",
      );
    if (weight) {
      if (
        Math.round(Number(weight[1]) * cents(weight[2])) !== cents(weight[3]) ||
        / [A*]$/.test(row)
      )
        return null;
      row += " · " + rows[++i];
    }
    const item = /^(.{2,140}) (\d+\.\d\d) ([A*])$/.exec(row);
    if (!item || receiptMetadataLine(item[1]) || cents(item[2]) <= 0)
      return null;
    items.push({ description: item[1], amount: item[2] });
    if (item[3] === "A") taxed += cents(item[2]);
    else exempt += cents(item[2]);
  }
  if (
    items.length !== Number(m[2]) ||
    taxed !== cents(m[9]) ||
    exempt !== cents(m[5])
  )
    return null;
  return {
    ...p,
    merchantName,
    items,
    reviewOnlyItems: [],
    currency: "ZAR",
    currencySource: "receipt_location",
    billDate: date,
    total: m[3],
    subtotal: m[3],
    tax: null,
    requiresReview: true,
    confidence: Math.min(p.confidence, 70),
  };
}

// A paid recap can be certain even with an unreadable price column.
// Preserve it for editing, keeping allocation blocked until review.
export function retainPaidCounterTotal(p: Bill): Bill {
  if (
    p.total ||
    p.currency !== "USD" ||
    p.currencyWarning ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.participants.length ||
    p.splitAllocations.length
  )
    return p;
  const t = readLocalReceiptOcrText(p.receiptText);
  if (
    !t ||
    !/^.*\b[A-Z]{2} \d{5}(?:-\d{4})?$/m.test(t) ||
    /\b(?:refund|void|reversal|change due|gratuity|cash back)\b/i.test(
      withoutSurveyDisclaimer(t),
    )
  )
    return p;
  const m = [
    ...t.matchAll(
      /^Sub Total \$(\d+\.\d\d)\nSales Tax \$(\d+\.\d\d)\nOrder Total \$(\d+\.\d\d)\n(?:MasterCard|Visa|Amex) \$(\d+\.\d\d)\n[^\n]*\nAuthorization: [\w-]+\n[^\n]*Order Closed/gim,
    ),
  ];
  if (m.length !== 1) return p;
  const [, sub, tax, total, paid] = m[0];
  if (
    total !== paid ||
    cents(sub) <= 0 ||
    cents(sub) + cents(tax) !== cents(total) ||
    (p.subtotal && cents(p.subtotal) !== cents(sub)) ||
    (p.tax && cents(p.tax) !== cents(tax))
  )
    return p;
  const stamp = /^(\d{1,2})\/(1[3-9]|2\d|3[01])\/(20\d\d)\nOrder Id:/im.exec(t);
  const date = stamp && day(+stamp[3], +stamp[1], +stamp[2]);
  return {
    ...p,
    total,
    items: counterChoices(t, sub) ?? p.items,
    subtotal: sub,
    tax,
    billDate: p.billDate ?? (p.disputedSaleDate ? null : date),
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}
// Keep modifiers with the ordered item. A damaged final digit stays blank
// even when the combined remainder is known for several items.
function counterChoices(t: string, subtotal: string): Bill["items"] | null {
  const section = t.match(
    /^Employee: [^\n]+\n(?:\d+\n)?([\s\S]{1,3000}?)\nSub Total \$/im,
  );
  if (!section) return null;
  const items: Bill["items"] = [];
  let choices = 0,
    known = 0,
    low = 0,
    high = 0;
  for (const line of section[1].split("\n")) {
    const m = /^([1-9]\d? [A-Za-z].{1,80}?) \$(\d+\.\d\d|\d+\.\d[:?]?)$/.exec(
      line,
    );
    if (m) {
      const exact = /\.\d\d$/.test(m[2]);
      if (exact) known += cents(m[2]);
      else {
        const floor = cents(m[2].replace(/[:?]$/, ""));
        low += floor;
        high += floor + 9;
      }
      items.push({ description: m[1], amount: exact ? m[2] : null });
      continue;
    }
    const mod = /^([A-Za-z][A-Za-z '&-]{1,38})(?: \$?0\.00)?$/.exec(line);
    const parent = items.at(-1);
    if (
      !mod ||
      !parent ||
      receiptMetadataLine(mod[1]) ||
      /\b(?:tax|tip|discount|refund|total|fee)\b/i.test(mod[1])
    )
      return null;
    parent.description += " · " + mod[1];
    choices++;
  }
  const rest = cents(subtotal) - known;
  return choices && items.length >= 2 && rest >= low && rest <= high
    ? items
    : null;
}
