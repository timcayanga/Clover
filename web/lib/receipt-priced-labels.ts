import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";

const cents = (s: string) => Math.round(Number(s) * 100);
// The unit regex bounds the integer part and admits only positive decimals.
// Round the printed digits directly so e.g. 1.005 becomes 101 cents.
function roundedUnitCents(value: string) {
  const [whole, fraction] = value.split(".");
  return Number(whole) * 100 + Number(fraction.slice(0, 2)) + Number((fraction[2] ?? "0") >= "5");
}

const key = (s: string) => s.toLowerCase().replace(/\s+/g, "");

// Keep package weights when two transcripts print the same size and the
// phone's adjacent price identifies a unique line. Never infer a new price.
export function restorePackSizes(p: Bill, h?: Bill | null): Bill {
  if (
    !h ||
    !p.total ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.items.length > 150
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (!a || !b || a === b || !/(?:oz|0z|lb|kg)\b/i.test(a)) return p;
  const rows = (t: string) => t.split(/\r?\n/).map((s) => s.trim());
  const size =
    /^(.+?) +(\d{1,3}(?:\.\d+)?) *(oz|0z|lb|kg)\b(?: +\$?(\d+\.(?:\d\d)?))?$/i;
  const printed = rows(a)
    .map((s) => size.exec(s))
    .filter((m): m is RegExpExecArray => !!m);
  const phone = rows(b);
  const unit = (m: RegExpExecArray) =>
    m[2] + " " + m[3].toUpperCase().replace("0Z", "OZ");
  let changed = false;
  const items = p.items.map((item) => {
    if (
      !item.amount ||
      p.items.filter((i) => key(i.description) === key(item.description))
        .length !== 1
    )
      return item;
    const matches = printed.filter((m) => key(m[1]) === key(item.description));
    if (matches.length !== 1) return item;
    const m = matches[0];
    if (m[4] && !m[4].endsWith(".") && cents(m[4]) !== cents(item.amount))
      return item;
    const witnesses = phone.flatMap((s, i) => {
      const other = size.exec(s);
      return other && key(other[1]) === key(m[1])
        ? [{ size: unit(other), price: other[4] ?? phone[i - 1] }]
        : [];
    });
    if (
      witnesses.length !== 1 ||
      witnesses[0].size !== unit(m) ||
      !/^\d+\.\d\d$/.test(witnesses[0].price ?? "") ||
      cents(witnesses[0].price) !== cents(item.amount)
    )
      return item;
    changed = true;
    return { ...item, description: item.description + " " + unit(m) };
  });
  return changed
    ? {
        ...p,
        items,
        deviceItemEvidence: h.receiptText,
        requiresReview: true,
        confidence: Math.min(45, p.confidence),
      }
    : p;
}

// A taxable item may carry a high precision unit price and a rounded
// extension with a trailing T. Preserve only independently balanced tables.
export function recoverRoundedTaxTable(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  if (
    !h ||
    p.total ||
    !p.backupParser?.schemaValidated ||
    !Array.isArray(v.line_items) ||
    v.line_items.length < 2 ||
    v.line_items.length > 100 ||
    p.currency !== h.currency ||
    p.currency !== v.currency ||
    [v.tip, v.discount, v.service_charge, v.rounding].some(Number)
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (!a || !b || a === b || !/^Item +Qty +Price +Amt$/im.test(a)) return p;
  if (
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        [x.tip, x.serviceCharge, x.rounding, x.discount].some(Number) ||
        hasConflictingReceiptTotalReading(
          readReceiptOpticalEvidence(x.receiptText),
        ),
    )
  )
    return p;
  const recap = (t: string) => {
    if (
      classifyUnsettledPurchaseDocument(t) ||
      /\b(?:void|refund|unpaid|partial|payment|discount|balance|change|tip|service|deposit)\b/i.test(
        t,
      ) ||
      (t.match(/^Total\b/gim) ?? []).length !== 1
    )
      return null;
    return /^Subtotal\s+[$S](\d{1,7}\.\d\d)\s+Tax\s+\$(\d{1,7})[. ](\d\d)\s+Total\s+\$(\d{1,7}\.\d\d)$/im.exec(
      t,
    );
  };
  const l = recap(a),
    r = recap(b);
  if (!l || !r || l.slice(1).join() !== r.slice(1).join()) return p;
  const subtotal = l[1],
    tax = l[2] + "." + l[3],
    total = l[4];
  if (
    !cents(tax) ||
    cents(subtotal) + cents(tax) !== cents(total) ||
    Number(v.total) !== Number(total) ||
    Number(v.tax) !== Number(tax) ||
    Number(v.subtotal) !== Number(subtotal) ||
    (h.total && cents(h.total) !== cents(total))
  )
    return p;
  const body = a.slice(0, l.index).split(/^Item +Qty +Price +Amt$/im);
  if (body.length !== 2) return p;
  const rows = body[1]
    .trim()
    .split(/\r?\n/)
    .filter((s) => /\d/.test(s));
  if (rows.length !== v.line_items.length) return p;
  const items: Bill["items"] = [];
  let fractional = false;
  for (const [i, line] of rows.entries()) {
    const m =
      /^([\p{L}][\p{L} '&-]{1,80}) +(\d{1,6}\.\d{2,6}) +(\d{1,6}\.\d[\dT])T$/u.exec(
        line,
      );
    const item = v.line_items[i];
    if (
      !m ||
      !item ||
      typeof item.description !== "string" ||
      key(m[1]) !== key(item.description) ||
      Number(item.quantity ?? 1) !== 1 ||
      item.participant_allocations?.length ||
      Number(item.unit_price) !== Number(m[2]) ||
      Number(item.amount) !== roundedUnitCents(m[2]) / 100 ||
      !roundedUnitCents(m[2])
    )
      return p;
    const amount = Number(item.amount).toFixed(2);
    if (
      m[3] !== amount &&
      !(
        m[3].endsWith("T") &&
        m[3].slice(0, -1) === amount.slice(0, -1) &&
        b.includes(m[2] + " " + amount) &&
        String(item.parser_evidence?.source_text).includes(
          m[2] + " " + amount + "T",
        )
      )
    )
      return p;
    fractional ||= m[2].split(".")[1].length > 2;
    items.push({ description: m[1], amount });
  }
  if (
    !fractional ||
    items.reduce((n, i) => n + cents(i.amount!), 0) !== cents(subtotal)
  )
    return p;
  return {
    ...p,
    items,
    subtotal,
    tax,
    total,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(35, p.confidence),
    backupParser: {
      ...p.backupParser,
      reason:
        "Rounded unit prices match the printed subtotal and tax. Check the receipt date and currency before splitting.",
    },
  };
}
