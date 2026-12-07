import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { editableReceiptItems } from "../../shared/split-bill-experience";

const cents = (s: string | null | undefined) => Math.round(Number(s) * 100);
const key = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

// One price column can already include quantity. Only undo multiplication
// when every ordered row and the sole printed total independently support it.
export function reconcilePrintedCost(p: Bill): Bill {
  if (
    !p.total ||
    p.items.length < 2 ||
    p.items.length > 120 ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length ||
    p.currencyWarning ||
    [p.tax, p.serviceCharge, p.discount, p.tip, p.rounding].some(Number) ||
    editableReceiptItems(p).length
  )
    return p;
  const text = readLocalReceiptOcrText(p.receiptText);
  if (
    !text ||
    !/\b(?:qty|quan|quantity)\b/i.test(text) ||
    classifyUnsettledPurchaseDocument(text) ||
    /\b(?:refund|void|discount|deposit|tax|tip|gratuity|balance|change|tender|payment|subtotal|unpaid|reversal)\b/i.test(
      text,
    )
  )
    return p;
  const lines = text.split(/\r?\n/).map(key).filter(Boolean);
  const headers = lines.filter((s) =>
    /^(qty|quan|quantity) (item|description) (amount|cost|price|total)$/.test(
      s,
    ),
  );
  if (headers.length !== 1) return p;
  const start = lines.indexOf(headers[0]) + 1,
    end = start + p.items.length;
  const total = /^(?:grand )?total *:? *(\d{1,7}\.\d\d)$/.exec(
    lines[end] ?? "",
  );
  if (
    !total ||
    cents(total[1]) !== cents(p.total) ||
    lines.some(
      (s, i) => (i < start - 1 || i > end) && /\btotal\b|\d[.,]\d\d\b/.test(s),
    )
  )
    return p;
  let sum = 0,
    changed = false;
  const items: Bill["items"] = [];
  for (const [i, item] of p.items.entries()) {
    const m = /^(?:(\d{1,3}) )?(.+) (\d{1,7}\.\d\d)$/.exec(lines[start + i]);
    if (
      !m ||
      m[2] !== key(item.description) ||
      /\d[.,]\d|\b(?:total|cash|card|fee|service)\b/.test(m[2])
    )
      return p;
    const q = Number(m[1] ?? 1),
      price = cents(m[3]);
    if (!q || !price || (item.quantity != null && item.quantity !== q))
      return p;
    sum += price;
    if (cents(item.amount) === price) {
      if (item.unitPrice && cents(item.unitPrice) * q !== price) return p;
      items.push(item);
      continue;
    }
    if (
      q <= 1 ||
      price % q ||
      cents(item.amount) !== price * q ||
      cents(item.unitPrice) !== price
    )
      return p;
    changed = true;
    items.push({
      ...item,
      quantity: q,
      unitPrice: (price / q / 100).toFixed(2),
      amount: m[3],
    });
  }
  if (!changed || sum !== cents(p.total)) return p;
  const result = {
    ...p,
    items,
    subtotal: p.total,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
  return editableReceiptItems(result).length === items.length ? result : p;
}

// Recover a whole ordered basket when OCR interleaves columns or a survey
// with the purchases. Require the printed recap, each named row in sequence,
// and every price in sequence. Never search subsets to manufacture a match.
export function recoverOrderedCosts(p: Bill, v: Record<string, unknown>): Bill {
  if (
    !p.total ||
    p.currencyWarning ||
    p.currency !== v.currency ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length ||
    editableReceiptItems(p).length ||
    [
      p.serviceCharge,
      p.discount,
      p.rounding,
      p.tip,
      v.service_charge,
      v.discount,
      v.tip,
      v.rounding,
    ].some(Number) ||
    !Array.isArray(v.line_items) ||
    v.line_items.length > 120
  )
    return p;
  const text = readLocalReceiptOcrText(p.receiptText);
  if (
    !text ||
    classifyUnsettledPurchaseDocument(text) ||
    /\b(?:refund|unpaid|void|deposit|discount|reversal|gratuity|partial|coupon|service charge)\b/i.test(
      text,
    )
  )
    return p;
  const recap =
    /^sub *total *\$? *(\d{1,7}\.\d\d)[^\d\n]*\r?\n(?:sales )?tax *\$? *(\d{1,7}\.\d\d)[^\d\n]*\r?\n(?:check |grand )?total *\$? *(\d{1,7}\.\d\d)\b/im.exec(
      text,
    );
  if (!recap) return p;
  const [, sub, tax, total] = recap;
  if (
    cents(sub) + cents(tax) !== cents(total) ||
    cents(total) !== cents(p.total) ||
    Number(v.total) !== Number(total) ||
    Number(v.tax) !== Number(tax) ||
    Number(v.subtotal) !== Number(sub) ||
    (p.tax && cents(p.tax) !== cents(tax))
  )
    return p;
  if (
    /^(?:amount due|balance due|grand total|total due)\b(?! *\$? *\d+\.\d\d *$)/im.test(
      text,
    ) ||
    [...text.matchAll(/^(?:amount due|total due) *\$? *(\d+\.\d\d)/gim)].some(
      (m) => m[1] !== total,
    )
  )
    return p;
  if (
    (text.match(/^sub *total\b/gim) || []).length !== 1 ||
    (text.match(/^(?:check |grand )?total\b/gim) || []).length !== 1
  )
    return p;
  if (
    [...text.matchAll(/^balance due *\$? *(\d+\.\d\d)/gim)].some(
      (m) => m[1] !== total,
    )
  )
    return p;
  const body = text
    .slice(0, recap.index)
    .split(/^\*{5,}[^\n]*\n(?=[^*]{0,180}\b(?:survey|feedback)\b)/im)[0];
  if (
    /\b(?:tip|cash|payment|tender|change|fee)\b|[-−(] *\$?\d+\.\d\d/i.test(body)
  )
    return p;
  const prices = [...body.matchAll(/\d{1,7}\.\d\d\b/g)].filter(
    (m) => body[m.index! - 1] !== "@",
  );
  const normalize = (s: string) =>
    s
      .toLowerCase()
      .replace(/1/g, "l")
      .replace(/[^a-z0-9]/g, "");
  const words = normalize(body);
  let offset = 0,
    extension = false,
    unpriced = false;
  const items: Bill["items"] = [];
  for (const raw of v.line_items) {
    if (
      !raw ||
      typeof raw.description !== "string" ||
      raw.participant_allocations?.length
    )
      return p;
    const description = raw.description.trim(),
      name = normalize(description);
    if (
      name.length < 3 ||
      /\b(?:total|tax|tip|payment|cash|visa|change|balance|tender|fee|charge|discount)\b/i.test(
        description,
      )
    )
      return p;
    const at = words.indexOf(name, offset);
    if (at < 0) return p;
    offset = at + name.length;
    if (raw.amount == null) {
      // Only omit explicitly unpriced leading beverages or samples from the
      // payable lines. Keep both original transcripts for inspection.
      if (
        items.length ||
        raw.unit_price != null ||
        !/^(?:water|[a-z ]+ sample)$/i.test(description)
      )
        return p;
      unpriced = true;
      continue;
    }
    const source = raw.parser_evidence?.source_text;
    if (typeof source !== "string" || !normalize(source).includes(name))
      return p;
    const price = /(\d{1,7}\.\d\d)\s*$/.exec(source)?.[1];
    if (
      !price ||
      !cents(price) ||
      !Number.isFinite(raw.amount) ||
      raw.amount <= 0
    )
      return p;
    const pair = /\((\d{1,3}) *@ *(\d+\.\d\d)\) +\d+\.\d\d\s*$/.exec(source);
    if (pair) {
      if (
        (raw.unit_price != null &&
          Number(raw.unit_price) !== Number(pair[2])) ||
        !body.includes(pair[0].trim()) ||
        Number(pair[1]) !== raw.quantity ||
        Number(pair[1]) * cents(pair[2]) !== cents(price)
      )
        return p;
      extension = true;
    } else if (
      Number(raw.amount) !== Number(price) ||
      (raw.quantity != null && raw.quantity !== 1)
    )
      return p;
    items.push({
      description,
      amount: price,
      ...(pair ? { quantity: Number(pair[1]), unitPrice: pair[2] } : {}),
    });
  }
  if (
    (!extension && !unpriced) ||
    items.length < 2 ||
    items.length !== prices.length ||
    items.some((item, i) => item.amount !== prices[i][0]) ||
    items.reduce((s, i) => s + cents(i.amount), 0) !== cents(sub)
  )
    return p;
  const result = {
    ...p,
    items,
    subtotal: sub,
    tax,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
  return editableReceiptItems(result).length === items.length + 1 ? result : p;
}
