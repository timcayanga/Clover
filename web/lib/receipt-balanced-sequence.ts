import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { orderReceiptOpticalLines } from "../../shared/receipt-optical-rows";
import {
  readReceiptOpticalEvidence,
  readLocalReceiptOcrText,
} from "./local-receipt-ocr-envelope";
import { amount, balanced, eligible, sum } from "./receipt-checked-layout";
import { money } from "./receipt-balanced-columns";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import {
  editableReceiptItems,
  receiptNonMerchantText,
} from "../../shared/split-bill-experience";

// Use the boundaries of the purchase, not a particular register's wording
// or a subset of rows that happens to add up. This is always reviewable.
const subtotal =
  /^(?:guest\s+\d+\s+)?(?:sub[ /-]*(?:total|ttl)|items? total)\b/i;
const payable =
  /^(?:(?:grand|final|rounded|net)\s+total|total(?:\s+(?:due|amount|payable))?|amount(?: due)?|to pay)\s*(?:\((?:[A-Z]{3}|RM)\))?\s*[:=]?$/i;
const tax = /^(?:(?:[a-z]+\s+){0,2}(?:tax|gst|vat)|(?:gst|vat) tax)\b/i;
const fee = /^(?:service (?:charge|fee)|gratuity)\b/i;
const stop =
  /\b(?:credit note|refund|return total|void|deposit|coupon|discount|cashback|change due on return|suggested|optional|pro forma|estimate|split tender|gift card|balance forward)\b/i;
const address =
  /^(?:\d+[A-Z]?(?:[-/]\d+)?\s+.+\b(?:st|street|rd|road|ave|avenue|blvd|drive|lane|way|plaza|jalan|highway|suite)\b|(?:tel|phone|fax|address|tax id|gst reg|vat no)\b|.*\b[A-Z]{2}\s+\d{5}(?:-\d{4})?$)/i;
const promo =
  /^(?:card #|get your|check out|visit|thank|give us|welcome|save|survey|please|follow|www\.|https?:|customer copy|tax invoice|receipt|order|cashier|server|table)\b/i;
function heading(p: Bill, rows: string[]) {
  const current = p.merchantName?.trim() ?? "";
  const top = rows[0];
  if (
    !top ||
    top === current ||
    top.length > 72 ||
    !/[a-z]{3}/i.test(top) ||
    address.test(top) ||
    promo.test(top) ||
    receiptNonMerchantText(top, rows.join("\n")) ||
    !address.test(rows[1] ?? "")
  )
    return current;
  if (
    !current ||
    /^card\s*#/i.test(current) ||
    address.test(current) ||
    promo.test(current) ||
    receiptNonMerchantText(current, rows.join("\n"))
  )
    return top;
  return current;
}
function priced(line: string) {
  const m = line.match(
    /^(.*?)(?:\s+|^)(?:[$£€₱]|RM\s*)?\s*(\d{1,8}[.,]\s?\d{2})\s*$/i,
  );
  if (!m) return null;
  return { label: m[1].trim(), value: amount(m[2].replace(/\s/g, "")) };
}
function pairs(lines: string[]) {
  const out: { label: string; value: number }[] = [];
  let previous = "";
  for (const line of lines) {
    const row = priced(line);
    if (row) out.push({ ...row, label: row.label || previous });
    previous = row ? "" : line;
  }
  return out;
}
export function recoverBalancedSequence(p: Bill): Bill {
  if (!p.requiresReview || p.checkedLayout || p.invoiceSuggestion) return p;
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (!eligible(p, t) || classifyUnsettledPurchaseDocument(t) || stop.test(t))
    return p;
  const lines = t
    .trim()
    .split(/\n+/)
    .map((s) => s.trim());
  if (lines.length > 300 || lines.some((s) => s.length > 300)) return p;
  const merchantName = heading(p, lines);
  const fallback =
    merchantName && merchantName !== p.merchantName
      ? { ...p, merchantName, confidence: Math.min(45, p.confidence) }
      : p;
  if (editableReceiptItems(p).length) return fallback;
  if (/\b(?:credit|debit) note\b/i.test(t)) return fallback;
  if (/\d[.,]\d\d\s*[-−]\s*$/m.test(t)) return fallback;
  const printed = lines
    .map(priced)
    .filter((r) => r && payable.test(r.label) && !/^amount:?$/i.test(r.label))
    .map((r) => r!.value);
  if (new Set(printed).size > 1) return fallback;
  const slip = paymentSlip(fallback, t);
  if (slip) return slip;
  if (p.tip || p.rounding || /[-−]\s*[$£€₱]?\s*\d+[.,]\d\d\b/.test(t))
    return fallback;
  const displaced = displacedTender(fallback, lines);
  if (displaced) return displaced;
  const packed = packedTable(fallback, lines);
  if (packed) return packed;
  if (
    !lines.some((l) => subtotal.test(l)) ||
    !lines.some((l) => /\b(?:total|amount(?: due)?|to pay)\b/i.test(l))
  )
    return fallback;
  const candidates = new Map<string, Bill>();
  const optical = readReceiptOpticalEvidence(p.receiptText);
  // Project box centres onto a common baseline. Only compare complete
  // contiguous tables. Competing reconciled readings require review.
  const variants = new Set([lines.join("\n")]);
  if (
    optical.length >= 5 &&
    optical.length <= 120 &&
    optical.some((l) => /^[$£€₱]?\s*\d+[.,]\d\d$/.test(l.text))
  ) {
    for (const slope of [-0.16, -0.12, -0.08, -0.04, 0.04, 0.08, 0.12, 0.16]) {
      variants.add(
        orderReceiptOpticalLines(
          optical.map((l) => {
            const [x, y, r, b] = l.box,
              dy = slope * ((x + r) / 2 - 0.5);
            return {
              ...l,
              box: [x, y - dy, r, b - dy] as [number, number, number, number],
            };
          }),
        ),
      );
    }
  }
  for (const variant of variants) {
    const q = sequence(fallback, variant.split("\n"));
    if (!q || printed.some((value) => value !== amount(q.total ?? "")))
      continue;
    candidates.set(
      JSON.stringify([q.items, q.tax, q.serviceCharge, q.total]),
      q,
    );
    if (candidates.size > 1) return fallback;
  }
  return candidates.values().next().value ?? fallback;
}
function sequence(fallback: Bill, lines: string[]) {
  // A currency glyph read as S is useful only on a labelled payable
  // with dollar prices elsewhere and a fully reconciled subtotal.
  const dollar = lines.some((l) => /\$\d/.test(l));
  const rows = pairs(
    lines.map((l) =>
      dollar
        ? l.replace(
            /^(amount|grand total|total due|total) S(\d+[.,]\d\d)$/i,
            "$1 $$$2",
          )
        : l,
    ),
  );
  const boundary = rows.findIndex((r) => subtotal.test(r.label));
  if (boundary < 1 || boundary > 100) return null;
  const end = rows.findIndex((r, i) => i > boundary && payable.test(r.label));
  if (end < 0) return null;
  const pay = rows[end].value,
    sub = rows[boundary].value;
  if (
    !pay ||
    !sub ||
    rows.some((r) => payable.test(r.label) && r.value !== pay)
  )
    return null;
  let taxes = 0,
    service = 0;
  for (const r of rows.slice(boundary + 1, end)) {
    if (tax.test(r.label)) taxes += r.value;
    else if (fee.test(r.label) && !service) service = r.value;
    else if (!subtotal.test(r.label) || r.value !== sub) return null;
  }
  if (sub + taxes + service !== pay) return null;
  const items: Bill["items"] = [];
  for (const row of rows.slice(0, boundary)) {
    const match = row.label.match(/^(\d{1,3})\s+(?:[x×*]\s+)?(.+)$/i);
    const description = (match?.[2] ?? row.label).trim();
    const quantity = Number(match?.[1] ?? 1);
    if (
      !quantity ||
      !row.value ||
      !/[a-z]{2}/i.test(description) ||
      address.test(description) ||
      promo.test(description) ||
      tax.test(description) ||
      fee.test(description) ||
      payable.test(description) ||
      /\b(?:cash|change|tender|visa|mastercard|paid|balance|subtotal|total|serial|approval|payment|tip|rounding)\b|\d[.,]\d\d\b/i.test(
        description,
      )
    )
      return null;
    items.push({
      description: quantity > 1 ? row.label : description,
      amount: money(row.value),
      quantity,
      unitPrice:
        row.value % quantity === 0 ? money(row.value / quantity) : null,
    });
  }
  if (sum(items) !== sub) return null;
  const count = rows[boundary].label.match(/\b(\d+) items?\b/i);
  if (
    count &&
    items.reduce((n, i) => n + (i.quantity ?? 1), 0) !== Number(count[1])
  )
    return null;
  return balanced(fallback, items, pay, { tax: taxes, fee: service });
}

// A signed payment slip may have no purchase rows. Keep the printed base
// amount distinct from the tip. Do not invent products or infer a missing tip.
function paymentSlip(p: Bill, t: string) {
  const matches = [
    ...t.matchAll(
      /^Amount\s*:\s*[$£€₱]?(\d+[.,]\d\d)\n\+?\s*Tip\s*:\s*[$£€₱]?(\d+[.,][\dOo]{2})\n=?\s*Total\s*:\s*[_ ]*[$£€₱]?(\d+[.,]\d\d)$/gim,
    ),
  ];
  if (
    matches.length !== 1 ||
    !/(?:approval|card #|authorization)/i.test(t) ||
    /\b(?:subtotal|service charge|cash back|balance due|tax|gratuity)\b/i.test(
      t,
    )
  )
    return null;
  const [, base, tip, total] = matches[0],
    c = amount(tip.replace(/o/gi, "0"));
  if (
    !c ||
    p.tax ||
    p.serviceCharge ||
    (p.tip && amount(p.tip) !== c) ||
    p.items.some(
      (i) =>
        i.amount &&
        t.includes(i.amount) &&
        !/(?:amount|tip|total|card|approval)/i.test(i.description),
    )
  )
    return null;
  return balanced(
    { ...p, tip: null },
    [{ description: "Amount", amount: money(amount(base)) }],
    amount(total),
    { tip: c },
  );
}

// Wholesale and retail registers often print a description followed by
// quantity, pack unit, precision unit price, extended price and tax code.
// Prove every extension, the printed counts and all summary components.
function packedTable(p: Bill, lines: string[]) {
  const i = lines.findIndex((l) => /^item count\b/i.test(l));
  const count = lines[i]?.match(
    /^item count\s*:?\s*(\d+)\s+item qty\s*:?\s*(\d+)(?:\.00)?$/i,
  );
  if (!count || +count[1] > 100 || +count[1] < 1) return null;
  const items: Bill["items"] = [];
  let cursor = i;
  while (items.length < +count[1]) {
    let detail = lines[--cursor] ?? "";
    if (/^\d+\.\d{2,4} \d+\.\d\d$/.test(detail))
      detail =
        (lines[--cursor] ?? "").replace(/\s+[A-Z]{1,3}$/, "") + " " + detail;
    const m = detail.match(
      /^(\d{1,3})(?:\.00)?\s+([A-Z]{1,6})\s+(?:[*×x]\s*)?(\d{1,7}\.\d{2,4})\s+(\d+\.\d\d)(?:\s+[A-Z]{1,3})?$/i,
    );
    const label = lines[--cursor];
    if (
      !m ||
      !label ||
      !/[a-z]/i.test(label) ||
      promo.test(label) ||
      address.test(label) ||
      !+m[1] ||
      Math.round(+m[1] * +m[3] * 100) !== amount(m[4])
    )
      return null;
    const q = +m[1],
      unit = amount(m[4]) / q;
    items.unshift({
      description: label + " " + q.toFixed(2) + m[2],
      amount: m[4],
      quantity: q,
      unitPrice: Number.isInteger(unit) ? money(unit) : null,
    });
  }
  if (items.reduce((a, r) => a + (r.quantity ?? 0), 0) !== +count[2])
    return null;
  const summary = lines.slice(i + 1, i + 5).map(priced);
  const [sub, taxRow, third, fourth] = summary;
  if (
    !sub ||
    !subtotal.test(sub.label) ||
    sub.value !== sum(items) ||
    !taxRow ||
    !tax.test(taxRow.label) ||
    !third
  )
    return null;
  const rounded = /^rounding\b/i.test(third.label),
    total = rounded ? fourth : third;
  if (!total || !payable.test(total.label)) return null;
  return balanced(p, items, total.value, {
    tax: taxRow.value,
    round: rounded ? third.value : 0,
  });
}

// A skewed right column can put the tax beside TOTAL and the total beside
// the payment method. Only repair that exact displacement with two printed
// payable amounts and independently charged products. Retain review.
function displacedTender(p: Bill, lines: string[]) {
  const index = lines.findIndex((l) => /^tax$/i.test(l));
  if (index < 1 || !p.total || p.tax || p.tip || p.serviceCharge || p.rounding)
    return null;
  const taxRow = priced(lines[index + 1] ?? ""),
    paid = priced(lines[index + 2] ?? ""),
    repeat = priced(lines[index + 3] ?? "");
  if (
    !taxRow ||
    !/^total$/i.test(taxRow.label) ||
    taxRow.value !== amount(p.total) ||
    !paid ||
    !/^(credit|debit|visa|mastercard|card)$/i.test(paid.label) ||
    !repeat ||
    repeat.label ||
    paid.value !== repeat.value ||
    taxRow.value <= 0 ||
    taxRow.value >= paid.value * 0.25
  )
    return null;
  if (lines.filter((l) => /^total\b/i.test(l)).length !== 1) return null;
  const boxes = readReceiptOpticalEvidence(p.receiptText);
  if (
    !boxes.some((b) => /^total$/i.test(b.text.trim())) ||
    boxes.some((b) => {
      const r = priced(b.text);
      return r && payable.test(r.label);
    }) ||
    boxes.filter((b) => {
      const r = priced(b.text);
      return r && !r.label && r.value === paid.value;
    }).length < 2
  )
    return null;
  const items: Bill["items"] = [];
  for (const l of lines.slice(0, index)) {
    const row = priced(l);
    if (!row || !row.label) continue;
    const m = row.label.match(/^(\d{1,2})\s+([\p{L}][\p{L} .&'-]+)$/u);
    if (
      !m ||
      !+m[1] ||
      address.test(m[2]) ||
      promo.test(m[2]) ||
      tax.test(m[2]) ||
      fee.test(m[2]) ||
      /\b(?:cash|total|paid|change|tip|balance)\b/i.test(m[2])
    )
      return null;
    items.push({
      description: +m[1] === 1 ? m[2] : row.label,
      quantity: +m[1],
      amount: money(row.value),
    });
  }
  if (!items.length || sum(items) + taxRow.value !== paid.value) return null;
  return balanced({ ...p, total: null }, items, paid.value, {
    tax: taxRow.value,
  });
}
