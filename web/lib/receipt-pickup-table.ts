import { singlePrintedPurchaseDate } from "./receipt-date-evidence";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";

const cents = (s: string) => Math.round(Number(s) * 100);
const money = (n: number) => (n / 100).toFixed(2);
type Row = {
  label: string;
  detail: string;
  amount: number;
  qty: number;
  unit?: number;
  inline: boolean;
};

// Parse the printed order independently in each reading order. Parenthesized
// modifier prices are included in the extension, never additional purchases.
function table(text: string, merchant: string, total: number) {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    lines[0]?.toLowerCase() !== merchant.toLowerCase() ||
    classifyUnsettledPurchaseDocument(text) ||
    /\b(?:void|refund|discount|gratuity|tip|coupon|deposit|split payment)\b/i.test(
      text,
    )
  )
    return;
  const start = lines.findIndex((s) => /^(pickup|take ?out|dine in)$/i.test(s));
  if (
    start < 1 ||
    start > 18 ||
    lines.slice(0, start).some((s) => /\$\s*\d/.test(s))
  )
    return;
  const summary =
    /^Subtotal \$(\d+\.\d\d)\nSales Tax \$(\d+\.\d\d)\nTotal \$(\d+\.\d\d)\nCash \$(\d+\.\d\d)\nChange \$(\d+\.\d\d)$/i.exec(
      lines.slice(-5).join("\n"),
    );
  if (!summary) return;
  const [sub, tax, gross, cash, change] = summary.slice(1).map(cents);
  if (gross !== total || sub + tax !== gross || cash - change !== gross) return;
  const body = lines.slice(start + 1, -5),
    rows: Row[] = [];
  for (let j = 0; j < body.length; j++) {
    const s = body[j],
      prev = rows.at(-1);
    const each = /^\(\$(\d+\.\d\d) each\)$/i.exec(s);
    if (each) {
      if (
        !prev ||
        prev.unit ||
        prev.qty < 2 ||
        cents(each[1]) * prev.qty !== prev.amount
      )
        return;
      prev.unit = cents(each[1]);
      continue;
    }
    if (
      /^(?:Regular Price|Combo)(?:, [A-Za-z '-]{2,40} \(\$\d+\.\d\d\))?$/i.test(
        s,
      )
    ) {
      if (!prev || prev.detail) return;
      prev.detail = s;
      continue;
    }
    const line = /^(?:(.+?) +)?\$(\d+\.\d\d)$/.exec(s);
    if (!line) return;
    const label = /^([A-Za-z][\w '&.-]{1,60}?)(?: +[x×] +([1-9]\d?))?$/i.exec(
      line[1] ?? body[++j] ?? "",
    );
    if (!label || !cents(line[2])) return;
    rows.push({
      label: label[1],
      amount: cents(line[2]),
      qty: Number(label[2] || 1),
      detail: "",
      inline: !!line[1],
    });
  }
  if (
    rows.length < 2 ||
    rows.some((r) => r.qty > 1 && !r.unit) ||
    rows.reduce((s, r) => s + r.amount, 0) !== sub
  )
    return;
  return { rows, sub, tax, cash, change };
}

export function pairedPickupTable(a: Bill, b?: Bill | null): Bill | null {
  if (
    !b ||
    !a.merchantName ||
    a.merchantName !== b.merchantName ||
    !a.billDate ||
    a.billDate !== b.billDate ||
    !a.total ||
    a.total !== b.total ||
    [a, b].some(
      (p) =>
        p.currency !== "USD" ||
        p.currencyWarning ||
        p.participants.length ||
        p.splitAllocations.length ||
        p.reviewOnlyItems?.length ||
        [p.discount, p.serviceCharge, p.tip, p.rounding].some(Number),
    )
  )
    return null;
  const first = readLocalReceiptOcrText(a.receiptText),
    second = readLocalReceiptOcrText(b.receiptText);
  if (!first || !second || first === second) return null;
  if (
    /\b(receipt|unknown|customer|order|subtotal|discounts|payment)\b/i.test(
      a.merchantName,
    ) ||
    [first, second].some(
      (text) =>
        !/^ *(?:PICKUP|TAKE ?OUT|DINE IN) *$/im.test(text) ||
        !/, [A-Z]{2} +\d{5}\b/.test(text) ||
        singlePrintedPurchaseDate(text) !== a.billDate,
    )
  )
    return null;
  const l = table(first, a.merchantName, cents(a.total)),
    r = table(second, a.merchantName, cents(a.total));
  if (
    !l ||
    !r ||
    l.rows.length !== r.rows.length ||
    l.sub !== r.sub ||
    l.tax !== r.tax ||
    l.cash !== r.cash ||
    l.change !== r.change ||
    [a, b].some(
      (p) =>
        p.discountParts?.length ||
        p.tenders?.some(
          (t) =>
            (t.currency && t.currency !== "USD") ||
            (t.method === "cash"
              ? Math.round(t.amount * 100) !== l.cash
              : t.method === "change"
                ? Math.round(t.amount * 100) !== l.change
                : true),
        ) ||
        (p.tax && cents(p.tax) !== l.tax) ||
        (p.subtotal && cents(p.subtotal) !== l.sub),
    )
  )
    return null;
  const items: Bill["items"] = [];
  for (const [i, x] of l.rows.entries()) {
    const y = r.rows[i];
    if (
      !(x.inline || y.inline) ||
      x.amount !== y.amount ||
      x.qty !== y.qty ||
      x.detail !== y.detail ||
      x.unit !== y.unit
    )
      return null;
    let name = x.label;
    if (name !== y.label) {
      // Only resolve an extra tripled letter when the other read has two.
      const shorter = (s: string) => s.replace(/([a-z])\1\1/, "$1$1");
      if (shorter(name) === y.label) name = y.label;
      else if (shorter(y.label) !== name) return null;
    }
    items.push({
      description: [name, x.detail, x.qty > 1 ? "× " + x.qty : ""]
        .filter(Boolean)
        .join(" "),
      quantity: x.qty,
      unitPrice: money(x.unit ?? x.amount),
      amount: money(x.amount),
    });
  }
  return {
    ...a,
    items,
    subtotal: money(l.sub),
    tax: money(l.tax),
    requiresReview: true,
    itemAmountsNeedReview: false,
    confidence: Math.min(65, a.confidence, b.confidence),
  };
}

// A settled check may print separate department subtotals and a numbered
// tax label. The label number is not the tax amount. Require corroborating
// optical blocks because rotation can scramble the phone's reading order.
export function recoverDepartmentCheck(
  p: Bill,
  raw: string,
  other?: string,
): Bill {
  if (
    !other ||
    p.total ||
    !p.merchantName ||
    p.currency !== "USD" ||
    p.currencyWarning ||
    p.participants.length ||
    p.splitAllocations.length ||
    [p.tip, p.discount, p.rounding, p.serviceCharge].some(Number)
  )
    return p;
  const text = readLocalReceiptOcrText(raw);
  if (
    !text ||
    !/, [A-Z]{2} +\d{5}\b/.test(text) ||
    /\b(?:void|discount|tip|refund|return|gratuity|deposit|change due)\b/i.test(
      text,
    )
  )
    return p;
  const parts = text.split(/^ *[<>»«]* *SETTLED *[<>»«]* *\r?$/im);
  if (parts.length !== 2 || /\d+\.\d\d\b/.test(parts[0])) return p;
  const rows = parts[1]
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const start = rows.findIndex((s) =>
    /^(?:Food|Bar|Drink|Beverage) Subtotal\b/i.test(s),
  );
  if (start < 1) return p;
  const recap =
    /^((?:(?:Food|Bar|Drink|Beverage) Subtotal *:? *\$?\d+\.\d\d\n){2,4})Tax(?: +\d)? *:?\s+\$?(\d+\.\d\d)\s+(?:[a-z]{1,2}\n)?TOTAL *:?\s+\$(\d+\.\d\d)\s+Cash Tendered\s+\$?(\d+\.\d\d)$/i.exec(
      rows.slice(start).join("\n"),
    );
  if (!recap) return p;
  const blocks = readReceiptOpticalEvidence(other).map((o) =>
    o.text.trim().toLowerCase(),
  );
  const has = (s: string) => blocks.includes(s.toLowerCase());
  const amounts = recap[1].trim().split("\n");
  const departments = amounts.map((s) => s.split(" ")[0].toLowerCase());
  if (
    new Set(departments).size !== amounts.length ||
    !departments.every((d) =>
      blocks.some((s) => s.startsWith(d + " subtotal")),
    ) ||
    !has(p.merchantName) ||
    !has("$" + recap[3]) ||
    !has(recap[2]) ||
    !has(recap[4])
  )
    return p;
  const sub = amounts.reduce(
    (sum, s) => sum + cents(s.match(/\d+\.\d\d$/)![0]),
    0,
  );
  if (
    !sub ||
    sub + cents(recap[2]) !== cents(recap[3]) ||
    cents(recap[4]) < cents(recap[3])
  )
    return p;
  const items: Bill["items"] = [];
  for (const line of rows.slice(0, start)) {
    const m = /^1 +([A-Za-z][\w '&-]{1,64}) +\$?(\d+\.\d\d)$/.exec(line);
    if (m && has("1 " + m[1]) && has(m[2]) && cents(m[2]) > 0) {
      items.push({
        description: m[1],
        amount: m[2],
        quantity: 1,
        unitPrice: m[2],
      });
      continue;
    }
    const item = items.at(-1);
    if (
      !item ||
      !has(line) ||
      !/^\p{L}[\p{L} '&-]{1,32}$/u.test(line) ||
      /\b(total|tax|cash|paid|subtotal|balance)\b/i.test(line)
    )
      return p;
    item.description += " " + line;
  }
  if (items.reduce((s, i) => s + cents(i.amount!), 0) !== sub) return p;
  return {
    ...p,
    items,
    subtotal: money(sub),
    tax: recap[2],
    total: recap[3],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(50, p.confidence),
  };
}
