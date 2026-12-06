import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";
import {
  editableReceiptItems,
  receiptDiscountItems,
} from "../../shared/split-bill-experience";

const key = (s: string) =>
  s
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
const cents = (n: unknown) =>
  /^-?\d{1,9}(?:\.\d{1,2})?$/.test(String(n))
    ? Math.round(Number(n) * 100)
    : NaN;
const money = (n: number) => (n / 100).toFixed(2);
const rows = (s: string) =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
const values = (s: string) =>
  Array.from(s.matchAll(/(?<![\d.])(\d+\.\d\d)(?!\d)/g), (m) => cents(m[1]));

// Match a complete visual basket against two optical transcripts. Never select
// a subset of products to fit a total. The result remains a review suggestion.
export function recoverWitnessedSummary(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  if (
    !h ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 85 ||
    editableReceiptItems(p).length ||
    !Array.isArray(v.line_items) ||
    !v.line_items.length ||
    v.line_items.length > 120 ||
    v.tip ||
    v.service_charge ||
    v.rounding ||
    [p, h].some(
      (b) =>
        b.currencyWarning ||
        b.currency === "MIXED" ||
        b.participants.length ||
        b.splitAllocations.length ||
        b.reviewOnlyItems?.length ||
        Number(b.tip) ||
        Number(b.serviceCharge) ||
        Number(b.rounding),
    )
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    a.length > 32000 ||
    b.length > 32000 ||
    [a, b].some(
      (s) =>
        classifyUnsettledPurchaseDocument(s) ||
        hasConflictingCashSettlement(s) ||
        /\b(?:void|refund|deposit|partial|unpaid|reversal|balance forward|payment pending)\b/i.test(
          s,
        ),
    )
  )
    return p;
  const total = cents(v.total),
    sub = cents(v.subtotal),
    tax = cents(v.tax ?? 0);
  if (
    !(total > 0 && sub > 0 && tax >= 0 && sub + tax === total) ||
    [p, h].some((x) => x.total && cents(x.total) !== total)
  )
    return p;
  const currency = p.currency;
  if (
    !currency ||
    currency !== v.currency ||
    currency !== h.currency ||
    [p, h].some((x) => x.tax && cents(x.tax) !== tax) ||
    receiptDiscountItems(
      p.items.map((i) => ({
        description: i.description,
        amount: i.amount ?? "",
      })),
      p,
    ).length
  )
    return p;
  const single = detachedSingle(p, h, v, a, b, sub, tax, total);
  if (single) return single;
  const all = [a, b].map(rows);
  const summaries = all.map((lines) =>
    lines.findIndex((l) =>
      /\b(?:s[ul]b *tota *[lt]|total(?: due| que| cue)?|bar subtotal)\b/i.test(
        l,
      ),
    ),
  );
  if (summaries.some((i) => i < 1)) return p;
  const heads = all.map((lines, k) => lines.slice(0, summaries[k]).join("\n"));
  const tails = all.map((lines, k) =>
    lines.slice(Math.max(0, summaries[k] - 1)).join("\n"),
  );
  if (!tails.every((t) => values(t).includes(total))) return p;
  for (const t of tails) {
    let printed = 0;
    for (const line of rows(t)) {
      const rec =
        /^(?:sub *total|(?:sales )?tax(?:\([^)]*\))?) *:? *[$£€]? *(-?\d+\.\d\d)$/i.exec(
          line,
        );
      if (rec && cents(rec[1]) !== (/tax/i.test(line) ? tax : sub)) return p;
      const m =
        /^(?:\d{1,2}:\d\d(?:AM|PM)? +)?(?:(?:grand|check) )?total(?: due| que| cue)? *:? *(?:Rs\.? *)?[$£€]? *(\d+\.\d\d)$/i.exec(
          line,
        );
      if (m && (++printed > 1 || cents(m[1]) !== total)) return p;
      if (
        /^(?:balance due|amount due|paid)\s*:?/i.test(line) &&
        values(line).some((n) => n !== total)
      )
        return p;
    }
    if (printed !== 1) return p;
  }
  const parts = Array.from(
    a.matchAll(/^(?:bar|food|beverage) subtotal: *\$?(\d+\.\d\d)$/gim),
    (m) => cents(m[1]),
  );
  const divided =
    parts.length >= 2 &&
    parts.reduce((s, n) => s + n, 0) === sub &&
    parts.every((n) => values(b).includes(n)) &&
    /\bstate\s*:/i.test(a);
  if (
    !divided &&
    !tails.every(
      (t) => values(t).includes(sub) && (!tax || values(t).includes(tax)),
    )
  )
    return p;
  const items: Bill["items"] = [],
    discounts: string[] = [];
  // The ordered match consumes each occurrence once, including repeated items.
  const streams = heads.map(key),
    positions = [0, 0],
    complete = [true, true];
  const prices: number[] = [];
  let sum = 0,
    credit = 0;
  for (const item of v.line_items) {
    if (
      !item ||
      typeof item.description !== "string" ||
      item.participant_allocations?.length
    )
      return p;
    const description = item.description.trim(),
      label = key(description);
    if (
      label.length < 2 ||
      !/[a-z]/i.test(description) ||
      /\b(?:subtotal|total|tax|cash|tender|change|payment|balance|server|guest|tip|gratuity|visa|mastercard|gcash)\b/i.test(
        description,
      )
    )
      return p;
    const found = streams.map((s, i) => s.indexOf(label, positions[i]));
    if (found.every((i) => i < 0)) return p;
    found.forEach((pos, i) => {
      if (pos >= 0) positions[i] = pos + label.length;
      else complete[i] = false;
    });
    const amount = cents(item.amount);
    if (!Number.isFinite(amount)) return p;
    const matching = heads.flatMap(rows).filter((l) => key(l).includes(label));
    prices.push(Math.abs(amount));
    const trailing = matching.some((l) =>
      new RegExp(money(Math.abs(amount)).replace(".", "\\.") + "- *$").test(l),
    );
    if (amount < 0 || trailing) {
      if (
        !heads.every((t) =>
          rows(t).some(
            (l) =>
              values(l).slice(-1)[0] === Math.abs(amount) &&
              /\d- *$|[-−] *\$?\d/.test(l),
          ),
        )
      )
        return p;
      if (
        !amount ||
        !matching.some(
          (l) =>
            values(l).includes(Math.abs(amount)) &&
            /\d- *$|[-−] *\$?\d/.test(l),
        )
      )
        return p;
      credit += Math.abs(amount);
      discounts.push(money(Math.abs(amount)));
      continue;
    }
    if (!amount && !matching.some((l) => values(l).includes(0))) return p;
    if (divided && !matching.some((l) => values(l).includes(amount))) return p;
    const quantity = Number(item.quantity ?? 1);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999)
      return p;
    const unit = item.unit_price == null ? null : cents(item.unit_price);
    if (unit !== null && unit * quantity !== amount) return p;
    sum += amount;
    items.push({
      description,
      amount: money(amount),
      quantity,
      unitPrice: unit === null ? null : money(unit),
    });
  }
  if (
    !complete.some(Boolean) ||
    [p, h].some((x) => x.discount && Math.abs(cents(x.discount)) !== credit) ||
    sum - credit !== sub ||
    (v.discount != null && Math.abs(cents(v.discount)) !== credit)
  )
    return p;
  // Never resolve an extra priced row by dropping it. Reject contradictory
  // optical prices even if the visual row sum happens to equal the subtotal.
  const allowed = new Set([
    sub,
    tax,
    total,
    ...parts,
    ...discounts.map(cents),
    ...items.flatMap((i) => [cents(i.amount), cents(i.unitPrice)]),
  ]);
  for (const head of heads) {
    const remaining = [...prices];
    for (const l of rows(head)) {
      const ns = values(l);
      if (!ns.length) continue;
      const last = ns[ns.length - 1],
        idx = remaining.indexOf(last);
      if (idx < 0) return p;
      remaining.splice(idx, 1);
      const named = items.filter((i) => key(l).includes(key(i.description)));
      if (
        named.length &&
        (!named.some((i) => cents(i.amount) === last) ||
          /[-−] *\$?\d+\.\d\d|\d- *$/.test(l))
      )
        return p;
      if (
        ns.length === 3 &&
        /off\b/i.test(l) &&
        discounts.map(cents).includes(last) &&
        ns[1] > 0 &&
        ns[1] < 100 &&
        Math.round((ns[0] * ns[1]) / 100) === last
      )
        allowed.add(ns[1]);
    }
  }
  if (heads.some((t) => values(t).some((n) => !allowed.has(n)))) return p;
  const candidate: Bill = {
    ...p,
    currency,

    items,
    subtotal: money(sub),
    tax: tax ? money(tax) : null,
    total: money(total),
    discount: credit ? money(credit) : null,
    discountParts: credit ? discounts : undefined,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
    backupParser: {
      ...p.backupParser,
      reason:
        "The printed summary and item names support this breakdown. Check the individual prices before splitting.",
    },
  };
  const lines = items.map((i) => ({
    description: i.description,
    amount: i.amount!,
  }));
  if (
    credit
      ? !receiptDiscountItems(lines, candidate).length
      : !editableReceiptItems(candidate).length
  )
    return p;
  return candidate;
}

// Some registers print amounts in a separate column that OCR reads before
// the captions. Keep the original modifier only when both reads preserve it.
// A printed tip guide below the payable is never an additional purchase.
function detachedSingle(
  p: Bill,
  h: Bill,
  v: Record<string, unknown>,
  a: string,
  b: string,
  sub: number,
  tax: number,
  total: number,
): Bill | null {
  const lines = v.line_items;
  if (
    !Array.isArray(lines) ||
    lines.length !== 1 ||
    !tax ||
    v.discount ||
    p.discount ||
    h.discount ||
    lines[0]?.participant_allocations?.length ||
    Number(lines[0]?.quantity ?? 1) !== 1 ||
    cents(lines[0]?.amount) !== sub ||
    (lines[0].unit_price != null && cents(lines[0].unit_price) !== sub) ||
    typeof lines[0].description !== "string"
  )
    return null;
  const label = key(lines[0].description);
  if (
    label.length < 4 ||
    /\b(?:total|tax|tip|gratuity|payment|cash|discount|balance)\b/i.test(
      lines[0].description,
    )
  )
    return null;
  const product = p.items.filter(
    (i) => cents(i.amount) === sub && key(i.description).startsWith(label),
  );
  if (product.length !== 1) return null;
  const description = product[0].description;
  const read = (text: string) => {
    const body = rows(text);
    const start = body.findIndex((l) => l === money(sub));
    if (start < 0 || values(body.slice(0, start).join("\n")).length)
      return false;
    const next = body.indexOf(money(sub), start + 1);
    if (
      next <= start + 1 ||
      next - start > 5 ||
      key(
        body
          .slice(start + 1, next)
          .join(" ")
          .replace(/^1 +/, ""),
      ) !== key(description)
    )
      return false;
    const tail = body.slice(next + 1).join(" ");
    const recap =
      /^sub *total: *(\d+\.\d\d) tax: [= -]*(?:total: *[$S]?(\d+[.,]\d\d)|[$S]?(\d+[.,]\d\d) total:)(?: |$)/i.exec(
        tail,
      );
    if (
      !recap ||
      cents(recap[1]) !== tax ||
      cents((recap[2] || recap[3]).replace(",", ".")) !== total
    )
      return false;
    const rest = tail.slice(recap[0].length);
    const tips = [...rest.matchAll(/(\d{1,2})% gratuity *= *\$?(\d+\.\d\d)/gi)];
    return (
      tips.length >= 2 &&
      tips.every(
        (m) => Math.round((sub * Number(m[1])) / 100) === cents(m[2]),
      ) &&
      !values(rest.replace(/\d{1,2}% gratuity *= *\$?\d+\.\d\d/gi, ""))
        .length &&
      !/\b(?:paid|total|balance|tender|discount|payment|tip)\b/i.test(rest)
    );
  };
  if (!read(a) || !read(b)) return null;
  return {
    ...p,
    items: [product[0]],
    subtotal: money(sub),
    tax: money(tax),
    total: money(total),
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
    backupParser: {
      ...p.backupParser!,
      reason:
        "Both readings support one purchase and tax. Check the breakdown before splitting.",
    },
  };
}
