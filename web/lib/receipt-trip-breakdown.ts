import type { ReceiptPreviewResult } from "./split-bill";
import { amount, balanced } from "./receipt-checked-layout";

// Electronic ride receipts often print a running subtotal directly below
// the fare. The final card payment verifies the fare plus subsequent charges.
export function tripBreakdown(p: ReceiptPreviewResult, rows: string[]) {
  const start = rows.findIndex((row) => /^trip fare\s/i.test(row));
  const end = rows.findIndex((row) => /^payments$/i.test(row));
  if (
    start < 1 ||
    end < start + 2 ||
    end - start > 30 ||
    !p.billDate ||
    p.currencyWarning ||
    p.currencyMentions?.some((code) => code !== p.currency) ||
    p.tax ||
    p.discount ||
    p.serviceCharge ||
    rows.filter((row) => /^trip fare\s/i.test(row)).length !== 1
  )
    return null;

  const priced = /^(.+?)\s+(\$|[A-Z]{3})\s*(\d{1,7}[.,]\d{2})$/;
  const fare = priced.exec(rows[start]);
  if (!fare) return null;
  if (
    fare[2] === "$"
      ? !["USD", "CAD", "AUD", "NZD", "SGD", "HKD"].includes(p.currency)
      : fare[2] !== p.currency
  )
    return null;
  const read = (row: string) => {
    const m = priced.exec(row);
    return m && m[2] === fare[2] ? { label: m[1], cents: amount(m[3]) } : null;
  };
  const totals = rows
    .slice(0, start)
    .filter((row) => /^total\s/i.test(row))
    .map(read);
  const pay = totals[0]?.cents;
  if (!pay || totals.some((total) => total?.cents !== pay)) return null;
  const sub = read(rows[start + 1]);
  if (sub?.label.toLowerCase() !== "subtotal" || sub.cents !== amount(fare[3]))
    return null;

  const payment = rows.slice(end + 1, end + 3);
  const card = /^(?:visa|mastercard|amex|american express)(?:\s+[*•\d-]+)?$/i;
  const tender = read(payment[0] ?? "");
  if (
    !(tender && card.test(tender.label) && tender.cents === pay) &&
    !(
      card.test(payment[0] ?? "") &&
      read("Payment " + payment[1])?.cents === pay
    )
  )
    return null;
  // Duplicate card artwork can repeat just the brand name. An additional
  // priced tender or a separate amount beneath another card means split payment.
  const remainder = rows.slice(end + (tender ? 2 : 3));
  if (remainder.some((row, index) => {
    const pricedCard = read(row);
    return (pricedCard && card.test(pricedCard.label)) ||
      (card.test(row) && !!read("Payment " + (remainder[index + 1] ?? "")));
  })) return null;
  const items: ReceiptPreviewResult["items"] = [
    { description: fare[1], amount: (sub.cents / 100).toFixed(2) },
  ];
  let tip = 0;
  for (const row of rows.slice(start + 2, end)) {
    const line = read(row);
    if (
      !line ||
      !line.cents ||
      /\b(?:subtotal|total|cash|credit|tax included|discount|refund|paid|payment)\b/i.test(
        line.label,
      )
    )
      return null;
    if (/^tip$/i.test(line.label)) {
      if (tip) return null;
      tip = line.cents;
    } else
      items.push({
        description: line.label,
        amount: (line.cents / 100).toFixed(2),
      });
  }
  if (p.tip && amount(p.tip) !== tip) return null;
  const heading = /^total\s/i.test(rows[0]) ? 1 : 0;
  const merchant =
    /^[\p{L}][\p{L} &'-]{1,40}$/u.test(rows[heading]) &&
    /^(?:[a-z]{3,9}\s+\d{1,2},?\s+20\d{2}|\d{1,2}\s+[a-z]{3,9}\s+20\d{2})$/i.test(
      rows[heading + 1] ?? "",
    )
      ? rows[heading]
      : undefined;
  return balanced({ ...p, tip: null }, items, pay, { tip, merchant });
}
