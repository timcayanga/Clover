import type { ReceiptPreviewResult } from "./split-bill";
import { singlePrintedPurchaseDate } from "./receipt-date-evidence";
import { amount, balanced } from "./receipt-checked-layout";

// Electronic ride receipts often print a running subtotal directly below
// the fare. The final card payment verifies the fare plus subsequent charges.
export function tripBreakdown(p: ReceiptPreviewResult, rows: string[]) {
  // A regional dollar sign can resemble "AS" or "US" in the fee rows.
  // Require the real symbol on the fare, headline total and paid amount
  // before interpreting the ambiguous glyph in the intervening table.
  const regional = /^(?:trip fare) (A|US)\$(\d+[.,]\d{2})$/i.exec(rows.find(row => /^trip fare /i.test(row)) ?? "");
  if (regional) {
    const prefix = regional[1].toUpperCase();
    const currency = prefix === "A" ? "AUD" : "USD";
    const payAt = rows.findIndex(row => /^payments$/i.test(row));
    const printedMoney = new RegExp(prefix + "\\$\\s*(\\d+[.,]\\d{2})$", "i");
    const headline = rows.find(row => /^total /i.test(row) && printedMoney.test(row));
    const paid = rows.slice(payAt + 1, payAt + 3).find(row => printedMoney.test(row));
    if (p.currency !== currency || !headline || !paid ||
        amount(printedMoney.exec(headline)![1]) !== amount(printedMoney.exec(paid)![1])) return null;
    const price = new RegExp(" " + prefix + "[$S]\\s*(\\d+[.,]\\d{2})$", "i");
    rows = rows.map(row => row.replace(price, " " + currency + " $1"));
    const heading = /^([\p{L}][\p{L} &'-]{1,40}) Total (?:USD|AUD) (\d+[.,]\d{2})$/u.exec(rows[0]);
    if (heading && amount(heading[2]) === amount(printedMoney.exec(headline)![1])) {
      const date = singlePrintedPurchaseDate(rows[1] ?? "");
      if (date && !p.disputedSaleDate && (!p.billDate || p.billDate === date)) {
        p = {...p, billDate:date};
        rows = [heading[1], ...rows.slice(1)];
      }
    }
  }
  // A mobile ride statement can put the operator and printed trip date on
  // one line. The nearby receipt greeting distinguishes it from a payment date.
  const masthead = /^([\p{L}][\p{L} '&.-]{1,39}) ([a-z]{3,9} \d{1,2}, 20\d{2})$/iu.exec(rows[0] ?? "");
  if (masthead && /^here.s your receipt for your ride/i.test(rows[1] ?? "")) {
    const date = singlePrintedPurchaseDate(masthead[2]);
    if (date && !p.disputedSaleDate && (!p.billDate || p.billDate === date)) {
      p = {...p,billDate:date};
      rows = [masthead[1], masthead[2], ...rows.slice(1).map(row => row.replace(/^trijp fare (?=[A-Z]{3} \d)/i,"Trip fare "))];
    }
  }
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
    (p.serviceCharge && !regional) ||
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
  const method = /^(?:cash|(?:(?:pay )?(?:apple|google) pay )?(?:visa|mastercard|amex|american express)(?:\s+[*•\d-]+)?)$/i;
  const tender = read(payment[0] ?? "");
  if (
    !(tender && method.test(tender.label) && tender.cents === pay) &&
    !(
      method.test(payment[0] ?? "") &&
      read("Payment " + payment[1])?.cents === pay
    )
  )
    return null;
  // Duplicate card artwork can repeat just the brand name. An additional
  // priced tender or a separate amount beneath another card means split payment.
  const remainder = rows.slice(end + (tender ? 2 : 3));
  if (remainder.some((row, index) => {
    const pricedCard = read(row);
    return (pricedCard && method.test(pricedCard.label)) ||
      (method.test(row) && !!read("Payment " + (remainder[index + 1] ?? "")));
  })) return null;
  const items: ReceiptPreviewResult["items"] = [
    { description: fare[1], amount: (sub.cents / 100).toFixed(2) },
  ];
  let tip = 0;
  for (let i = start + 2; i < end; i++) {
    let line = read(rows[i]);
    // A long toll label can wrap above its priced continuation. Never
    // absorb a subtotal, an independent amount or an adjustment label.
    if (!line && regional && i + 1 < end && rows[i].length <= 50 && /\p{L}/u.test(rows[i]) &&
        !/\b(?:fare|total|tip|tax|discount|refund|paid|payment)\b|[.,]\d{2}|[$£€]/i.test(rows[i])) {
      const continuation = read(rows[i + 1]);
      if (continuation) { line = {...continuation, label: rows[i] + " " + continuation.label}; i++; }
    }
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
  // A fee already itemized in the breakdown must not be charged twice.
  // Leave conflicting or indistinguishable fee readings for review.
  if (p.serviceCharge && items.filter(item =>
    /\b(?:fee|charge|levy)\b/i.test(item.description) && amount(item.amount ?? "") === amount(p.serviceCharge!)
  ).length !== 1) return null;
  return balanced({ ...p, tip: null, serviceCharge: null }, items, pay, { tip, merchant });
}
