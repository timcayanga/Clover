import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  receiptDateDisagreements,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";

function validBusinessNumber(number: string) {
  const weights = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  return (
    /^\d{11}$/.test(number) &&
    number !== "00000000000" &&
    weights.reduce((s, w, i) => s + w * Number(number[i]), -10) % 89 === 0
  );
}
const cents = (s: string) => Math.round(Number(s) * 100);
const fixLetter = (a: string, b: string) => {
  if (a === b) return a;
  // Only accept the alphabetic reading inside an otherwise alphabetic word.
  return a.replace(/(?<=[a-z])1(?=\b|[a-z])/gi, "l") === b ? b : null;
};

// The server must supply every financial value, date and line association.
// A phone transcript with a reordered column heading can veto inconsistencies
// and disambiguate spelling, but cannot supply a missing financial value.
export function pairedInclusiveGst(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    p === h ||
    p.currency !== "AUD" ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        Number(x.tip) ||
        Number(x.discount) ||
        Number(x.rounding) ||
        Number(x.serviceCharge),
    )
  )
    return null;
  const text = (x: Bill) => {
    const t = readLocalReceiptOcrText(x.receiptText)?.trim(),
      e = readReceiptOpticalEvidence(x.receiptText);
    if (
      !t ||
      receiptDateDisagreements(e).length ||
      hasConflictingReceiptTotalReading(e) ||
      classifyUnsettledPurchaseDocument(t) ||
      hasConflictingCashSettlement(t) ||
      /\b(?:void|refund|discount|deposit|cash|change|balance|partial|unpaid|tip|gratuity|USD|NZD|EUR|SGD)\b|[€£₱]/i.test(
        t,
      )
    )
      return null;
    return t;
  };
  const a = text(p),
    b = text(h);
  if (!a || !b) return null;
  const header = (t: string) => {
    const m = /^We *lcome to (.{3,80})$/im.exec(t),
      id =
        /^ABN: *(\d{2} \d{3} \d{3} \d{3})\nTAX INVOICE\n([^\n]*?)(\d\d)\/(\d\d)\/(20\d\d) ([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/im.exec(
          t,
        );
    if (
      !m ||
      !id ||
      m.index >= id.index ||
      !validBusinessNumber(id[1].replace(/ /g, "")) ||
      t.match(/^ABN:/gim)?.length !== 1 ||
      t.match(/^We *lcome to /gim)?.length !== 1 ||
      t.match(/\d{1,4}[-/]\d{1,2}[-/]\d{2,4}/g)?.length !== 1 ||
      /\d+\.\d\d|\b(?:total|paid|tender|due)\b/i.test(t.slice(0, id.index))
    )
      return null;
    const iso = id[5] + "-" + id[4] + "-" + id[3],
      dt = new Date(iso + "T00:00:00Z");
    if (
      !Number.isFinite(+dt) ||
      !dt.toISOString().startsWith(iso) ||
      +dt > Date.now() + 86400000
    )
      return null;
    return {
      merchant: m[1],
      stamp: id[0],
      date: dt.toISOString(),
      body: t.slice(id.index + id[0].length).trim(),
    };
  };
  const x = header(a),
    y = header(b);
  if (!x || !y || x.stamp !== y.stamp) return null;
  const merchantName = fixLetter(x.merchant, y.merchant);
  if (
    !merchantName ||
    !/[a-z]/i.test(merchantName) ||
    (p.merchantName &&
      p.merchantName !== x.merchant &&
      p.merchantName !== merchantName)
  )
    return null;
  const m =
    /^QTY ITEM TOTAL\n([\s\S]+?)\nSubtotal (\d+\.\d\d)\n(Take-Out|Dine-In) Total \(incl GST\) \2\nEFTPOS \2\nTOTAL INCLUDES GST OF (\d+\.\d\d)$/i.exec(
      x.body,
    );
  if (!m) return null;
  const [, body, total, , gst] = m;
  if (
    !cents(gst) ||
    Math.round(cents(total) / 11) !== cents(gst) ||
    [p, h].some(
      (r) =>
        (r.total && r.total !== total) ||
        (r.billDate && !r.billDate.startsWith(x.date.slice(0, 10))),
    )
  )
    return null;
  const witness = y.body.replace(/^TOTAL\nQTY ITEM\n/i, "QTY ITEM TOTAL\n");
  const other = m[0].slice(m[0].toLowerCase().lastIndexOf("\nsubtotal "));
  if (!witness.startsWith("QTY ITEM TOTAL\n") || !witness.endsWith(other))
    return null;
  const names = witness
      .slice("QTY ITEM TOTAL\n".length, -other.length)
      .split("\n"),
    rows = body.split("\n");
  if (!rows.length || rows.length !== names.length || rows.length > 100)
    return null;
  const items: Bill["items"] = [];
  for (const [i, line] of rows.entries()) {
    const r = /^([1-9]\d?) (.{2,90}) (\d+\.\d\d)$/.exec(line);
    if (
      !r ||
      !cents(r[3]) ||
      !names[i].startsWith(r[1] + " ") ||
      !names[i].endsWith(" " + r[3]) ||
      !/[a-z]/i.test(r[2]) ||
      /\d+\.\d\d|\b(?:tax|gst|total|subtotal|charge|tender|payment)\b/i.test(
        r[2],
      )
    )
      return null;
    const description = fixLetter(
      r[2],
      names[i].slice(r[1].length + 1, -r[3].length - 1),
    );
    if (!description) return null;
    items.push({ description, quantity: Number(r[1]), amount: r[3] });
  }
  if (items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(total))
    return null;
  return {
    ...p,
    merchantName,
    billDate: x.date,
    total,
    subtotal: total,
    tax: null,
    items,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}
