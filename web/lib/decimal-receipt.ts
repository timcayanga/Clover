import type { ReceiptPreviewResult } from "./split-bill";

// Use a printed currency and an explicit final-payable label. A decimal comma
// alone cannot identify a currency. Keep these suggestions out of auto-splits.
const codes = /€|\b(?:EUR|CHF|NOK|PLN|UAH)\b|₴|zł/gi;
const payable =
  /^(?:(?:grand |net )?total(?:e|en)?(?:\s+(?:ttc|à payer|a pagar|due|incl\.? vat|net|eur|betrag|zu zahlen))?|montant (?:ttc|à payer)|à payer|a pagar|zu zahlen|gesamt(?:betrag)?|summe|totalt|å betale|do zapłaty|suma|разом|до сплати)\s*[:=]*$/iu;
const summary =
  /^(?:sub[ -]?total|sous.total|total|tax|tva|vat|mwst|iva|mva|cash|card|carte|visa|mastercard|change|rendu|paid|payment|montant|balance|discount|remise|rabatt|rounding|service charge|tip|deposit|refund|return|netto|brutto)\b/i;
const amount =
  /(?:^|\s)(-?(?:\d{1,3}(?:[ .'’]\d{3})+|\d+)[,.]\d{2})(?:\s+[A-Z])?$/i;
function priced(row: string) {
  const m = amount.exec(row);
  if (!m) return null;
  const cents = Number(m[1].replace(/[^\d-]/g, ""));
  return Number.isSafeInteger(cents)
    ? {
        name: row
          .slice(0, m.index)
          .trim()
          .replace(/[:=]+$/, "")
          .trim(),
        cents,
      }
    : null;
}
export function decimalReceiptSuggestion(
  text: string,
  p: ReceiptPreviewResult,
): ReceiptPreviewResult {
  if (
    p.currency === "MIXED" ||
    p.currencyWarning ||
    p.total ||
    /[$£₱¥]|\b(?:USD|GBP|PHP|CAD|AUD|SGD|MYR|IDR|CZK|BRL|SEK|DKK|RON|JPY|refund|void|unpaid|deposit|quotation|cancelled|partial payment|credit note)\b/i.test(
      text,
    )
  )
    return p;
  const found = new Set(
    (text.match(codes) ?? []).map((s) =>
      s === "€"
        ? "EUR"
        : s === "₴"
          ? "UAH"
          : /^zł$/i.test(s)
            ? "PLN"
            : s.toUpperCase(),
    ),
  );
  if (found.size !== 1) return p;
  const currency = [...found][0];
  if (p.currencyMentions.some((c) => c !== currency)) return p;
  const rows = text
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(codes, " ")
        .replace(/(\d)([,.])\s+(?=\d{2}\b)/g, "$1$2")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean);
  const totals = new Set<number>();
  let end = rows.length;
  for (let i = 0; i < rows.length; i++) {
    const value = priced(rows[i]);
    if (value && payable.test(value.name)) {
      totals.add(value.cents);
      end = Math.min(i, end);
    } else if (payable.test(rows[i])) {
      const next = priced(rows[i + 1] ?? "");
      if (!next || next.name) return p;
      totals.add(next.cents);
      end = Math.min(i, end);
    }
  }
  if (totals.size !== 1) return p;
  const total = [...totals][0];
  if (total <= 0) return p;
  const lines = [];
  for (let i = 0; i < end; i++) {
    const row = rows[i];
    if (summary.test(row)) break;
    let item = priced(row);
    // Some optical engines split the description and amount across rows.
    // Never join through a price, a summary or a column header.
    if (!item && i + 1 < end && !/\d[,.]\d{2}/.test(row)) {
      const next = priced(rows[i + 1]);
      if (next && !next.name) {
        item = { name: row, cents: next.cents };
        i++;
      }
    }
    if (
      !item ||
      item.cents <= 0 ||
      !/[a-zÀ-žА-я]{2}/i.test(item.name) ||
      /\b(?:tel|date|serial|invoice|qty|price|receipt|customer|register|terminal|reference|authorization|transaction|iban|tender|payment|debit|credit|coupon|rabais|steuer|betrag)\b/i.test(
        item.name,
      )
    )
      continue;
    lines.push(item);
  }
  const balanced =
    lines.length > 0 && lines.reduce((n, i) => n + i.cents, 0) === total;
  // Only replace inconsistent machine suggestions when every new charge
  // reconciles. Never replace an already balanced list or a separate adjustment.
  const existingMatches =
    p.items.length > 0 &&
    p.items.reduce(
      (sum, item) => sum + Math.round(Number(item.amount) * 100),
      0,
    ) === total;
  const items =
    balanced &&
    !existingMatches &&
    !p.tax &&
    !p.serviceCharge &&
    !p.tip &&
    !p.discount &&
    !p.rounding
      ? lines.map((i) => ({
          description: i.name,
          amount: (i.cents / 100).toFixed(2),
        }))
      : p.items;
  return {
    ...p,
    currency,
    currencyMentions: [currency],
    currencySource: undefined,
    total: (total / 100).toFixed(2),
    items,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(p.confidence, 45),
  };
}
