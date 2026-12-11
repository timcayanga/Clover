import { cashlessGstTable } from "./receipt-cashless-gst";
import { readReceiptSettlementEvidence, readReceiptTenders } from "./receipt-settlement-evidence";
import { readPrintedReceiptCurrency } from "./receipt-currency-evidence";
import { joinReceiptColumnSettlement } from "./receipt-column-settlement";
import { splitReceiptPromotionalFooter } from "./receipt-promotional-footer";

export type UnsettledPurchaseDocument = "card_authorization_hold" | "provisional_fuel_slip" | "unpaid_receipt" | "purchase_order" | "quote" | "unpaid_invoice" | "unverified_invoice";

export const purchaseInvoiceHeading = /^(?:(?:tax|sales|commercial|service|billing|unpaid|overdue)\s+)?invoice(?:\s+(?:no\.?|number|#)\s*[:#]?\s*[\w/-]+|\s*[:#]\s*[\w/-]+)?\s*$/im;
const quoteHeading = /^(?:pro[ -]?forma invoice|(?:sales\s+|price\s+)?quot(?:e|ation)|(?:cost|price) estimate)(?:\s*(?:[:#]|no\.?\s+|number\s+)\s*[\w/-]+)?\s*$/im;
const statementHeading = /^(?:(?:bank|credit card|account|billing) statement|statement of account|transaction history)\b|^statement[ \t]*$/im;
const receiptHeading = /^(?:(?:official|sales|cash|payment|purchase|tax)\s+)?receipt(?:\s+(?:no\.?|number|#)\s*[:#]?\s*[\w/-]+)?\s*$/im;
const printedAmount = "(?:(?:[A-Z]{3}|RM|Rp|PHP|[₱$€£¥])\\s*)?([0-9][0-9,. ]*)";

function printedAmounts(text: string, label: string) {
  const pattern = new RegExp(`^(?:${label})[ \\t]*[:：]?[ \\t]*${printedAmount}`, "gim");
  return Array.from(text.matchAll(pattern), (match) => match[1]);
}

function hasPositiveAmount(text: string, label: string) {
  return printedAmounts(text, label).some((amount) => /[1-9]/.test(amount));
}

// Compare explicit payment and invoice amounts without treating a thousands
// separator as a decimal or dropping a contradictory currency marker.
function invoiceMoneyKey(raw: string) {
  const match = raw.trim().match(/^(?:([A-Z]{3}|[₱$€£¥])\s*)?(\d+(?:,\d{3})*\.\d{2}|\d+(?:\.\d{3})*,\d{2}|\d+)(?:\s*([A-Z]{3}|[₱$€£¥]))?$/i);
  if (!match || !/[1-9]/.test(match[2])) return null;
  const currency = (mark?: string) => mark === "₱" ? "PHP" : mark === "€" ? "EUR" : mark === "£" ? "GBP" : mark?.toUpperCase();
  const prefix = currency(match[1]), suffix = currency(match[3]);
  if (prefix && suffix && prefix !== suffix) return null;
  const amount = match[2].includes(",") && match[2].at(-3) === ","
    ? match[2].replace(/\./g, "").replace(",", ".") : match[2].replace(/,/g, "");
  return (prefix ?? suffix ?? "") + (amount.includes(".") ? amount : amount + ".00");
}

// Some tax invoices are completed register sales. Only recognize a single
// adjacent tender with a corroborating subtotal or an exact net + GST recap.
function matchedRegisterTender(text: string) {
  // A right-aligned TOTAL column heading may sort immediately above QTY ITEM.
  // Only rejoin it before a complete priced table. A second payable still vetoes.
  const normalized = text.replace(/[ \t]+/g, " ");
  const rows = normalized.replace(
    /^TOTAL\nQTY ITEM\n(?=((?:[1-9]\d? [^\n]{1,90} \d{1,9}\.\d\d\n){1,100})Subtotal (\d{1,9}\.\d\d)\n(?:Take-Out|Dine-In) Total \(incl GST\) \2\nEFTPOS \2\nTotal includes GST of (\d{1,9}\.\d\d)$)/im,
    (header, table:string, subtotal:string, tax:string) => {
      const sum = table.trim().split("\n").reduce((n,row)=>n+Number(row.split(" ").pop()!.replace(".","")),0);
      return sum===Number(subtotal.replace(".","")) && Math.round(sum/11)===Number(tax.replace(".",""))
        ? "QTY ITEM TOTAL\n" : header;
    },
  );
  if (!/^tax invoice$/im.test(rows) || /\b(?:refund|void|reversal|declined|failed|pending|deposit|outstanding|balance|due|unpaid|cancelled|change|voucher|credit|debit|visa|mastercard|paid|tendered|payment|card)\b/i.test(rows) ||
      readPrintedReceiptCurrency(rows)?.kind === "conflict") return false;
  const cents = (s: string) => Number(s.replace(".", ""));
  const terminal = /^subtotal (\d{1,9}\.\d\d)\n(?:(?:take-out|dine-in) )?total \(incl GST\) \1\nEFTPOS \1\ntotal includes GST of (\d{1,9}\.\d\d)$/im.exec(rows);
  const otherPayment = (match: RegExpExecArray) =>
    /^(?:eftpos|cash|grand total|sub ?total|tot[a4][li]|take-out total|dine-in total|net total|pay|amount payable)\b/im.test(rows.replace(match[0], ""));
  if (terminal) return !otherPayment(terminal) && cents(terminal[1]) > cents(terminal[2]);
  // Negative cash is a balancing credit only in this closed register layout.
  const cash = /^tota[li] RM including GST \d+% (\d{1,9}\.\d\d)\nrounding adj\.? 0\.00\ntotal rounded \1\ncash -\1\nGST SR \d+% \1 (\d{1,9}\.\d\d)\namt\.? excl\.? GST (\d{1,9}\.\d\d)\nno\. of items [1-9]\d*$/im.exec(rows);
  return !!cash && !otherPayment(cash) && cents(cash[3]) > 0 && cents(cash[1]) === cents(cash[2]) + cents(cash[3]);
}

export function isCardAuthorizationHold(source: string) {
  return /^[ \t]*pre[- ]?authori[sz]ation[ \t]*$/im.test(source) &&
    /^(?:auth(?:ori[sz]ation)? code|pin verified|cardholder copy|customer copy)\b/im.test(source) &&
    !statementHeading.test(source) &&
    !/^(?:sale|purchase|amount paid|payment received|capture(?:d)?|completion)\b/im.test(source);
}

export function classifyUnsettledPurchaseDocument(source: string): UnsettledPurchaseDocument | null {
  if (!statementHeading.test(source) &&
      /\b(?:prepay chit|pre[- ]?authori[sz]ation)\b/i.test(source) &&
      /\bthis is not (?:a receipt|the final fiscal receipt)\b/i.test(source)) return "provisional_fuel_slip";
  if (isCardAuthorizationHold(source)) return "card_authorization_hold";
  // Delivery acceptance confirms the goods only. An invoice number prefixed
  // with "cash" cannot establish tender on a supplier adjustment note.
  if (/tax invoice\s*\/\s*adjustment note/i.test(source) && /received above goods/i.test(source) &&
      /total payable/i.test(source) && !/^(?:cash (?:paid|received|tendered)|amount paid|payment received|change)\s*[:：]?\s*(?:RM\s*)?\d/im.test(source) &&
      !statementHeading.test(source)) return "unverified_invoice";
  const labelledBalanceDue = /^payment[ \t]+status[ \t]*[:：][ \t]*(?:pending|outstanding|due)[ \t]*$/im;
  const unpaidStatus = /^(?:(?:payment[ \t]+)?status[ \t]*[:：]?[ \t]*)?(?:unpaid|overdue|past due|partially paid|payment pending|pending payment|awaiting payment)[ \t]*[.!]?[ \t]*$/im;
  if (!/\b(?:invoice|quot(?:e|ation)|estimate|purchase[ \t]+order)\b/i.test(source) && !unpaidStatus.test(source) && !labelledBalanceDue.test(source)) return null;
  const text = splitReceiptPromotionalFooter(joinReceiptColumnSettlement(source)).body.split(/\r?\n/).map((line) => line.trim()).join("\n");
  if (statementHeading.test(text)) return null;
  if (quoteHeading.test(text)) return "quote";
  if (!purchaseInvoiceHeading.test(text)) {
    // Receipt references can quote a PO number. Only a stand-alone order
    // heading without a receipt heading identifies an order document.
    if (/^purchase order(?:[ \t]*(?:[:#]|no\.?|number)[ \t]*[:#]?[ \t]*[\w/-]+)?[ \t]*$/im.test(text) &&
        !receiptHeading.test(text)) return "purchase_order";
    return receiptHeading.test(text) && (unpaidStatus.test(text) || labelledBalanceDue.test(text)) ? "unpaid_receipt" : null;
  }

  const explicitlyUnpaid = labelledBalanceDue.test(text) ||
    unpaidStatus.test(text) ||
    /^(?:unpaid|overdue) invoice\b/im.test(text) ||
    hasPositiveAmount(text, "outstanding(?: balance| amount)?|balance due|remaining balance|remaining amount due");
  const zeroPaid = printedAmounts(text, "amount paid").some((amount) => !/[1-9]/.test(amount));
  // Some till receipts show the pre-payment balance immediately before
  // the matching cash and tender amounts. A later balance is still binding.
  if (!zeroPaid && !labelledBalanceDue.test(text) && !unpaidStatus.test(text) && readSettledCashTable(text)) return null;
  if (explicitlyUnpaid || zeroPaid) return "unpaid_invoice";

  const paid = /^\s*(?:(?:payment\s+)?status\s*[:：]?\s*)?(?:paid(?: in full)?|payment (?:received|successful|approved|completed))\s*[.!]?$/im.test(text) ||
    /^(?:approval|authorization|authorisation)\s+(?:code|no\.?|number)\s*[:#]?\s*[\w-]{3,}\s*$/im.test(text) ||
    hasPositiveAmount(text, "cash tendered|amount tendered|cash received|change given|change");
  const amountPaid = hasPositiveAmount(text, "amount paid|payment received");
  // A POS invoice may print Total and Total Paid separately. Match both
  // values and currency tokens exactly before treating it as paid in full.
  const settled = [...text.matchAll(/^(?:total paid|amount paid|payment received)[ \t]*[:：]?[ \t]*([^\r\n]*\d[^\r\n]*)$/gim)];
  const billed = [...text.matchAll(/^(?:grand total|total amount|total(?=[ \t]*[:：]?[ \t]*(?:[A-Z]{3}[ \t]*)?[₱$€£¥]?[ \t]*\d))[ \t]*[:：]?[ \t]*([^\r\n]*\d[^\r\n]*)$/gim)];
  if (billed.length && settled.length) {
    const expected = invoiceMoneyKey(settled[0][1]);
    const outstanding = hasPositiveAmount(text, "amount due");
    if (expected && !outstanding && [...settled, ...billed].every(row => invoiceMoneyKey(row[1]) === expected)) return null;
    return amountPaid && outstanding ? "unpaid_invoice" : "unverified_invoice";
  }
  if (!settled.length && !billed.length && cashlessGstTable(source)) return null;
  if (!settled.length && !billed.length && matchedRegisterTender(text)) return null;
  // A ringgit register can label change as “Cash Change”. Bind the final
  // total to its own payment rows before accepting this invoice as settled.
  const cashRegister = /^(?:rounded total[ \t]*\(RM\)[ \t]*:[ \t]*\d+\.\d{2}\ncash[ \t]+\d+\.\d{2}\ncash change[ \t]+\d+\.\d{2}|total incl gst[ \t]+\d+\.\d{2}\npay cash[ \t]+\d+\.\d{2}\nchange[ \t]+\d+\.\d{2})$/im.test(text);
  const netRegister = /^net total rounded[ \t]*\(MYR\)[ \t]*:[ \t]*\d+\.\d{2}\ncash[ \t]*:?[ \t]+\d+\.\d{2}\nchange[ \t]*:?[ \t]+\d+\.\d{2}$/im.test(text);
  if (cashRegister || netRegister) {
    const settlement = readReceiptSettlementEvidence(text);
    const tenders = readReceiptTenders(text);
    if (settlement?.kind === "payable" && settlement.amount > 0 && tenders.length === 2 &&
        tenders[0].method === "cash" && tenders[1].method === "change" &&
        !amountPaid && !hasPositiveAmount(text, "amount due") && readPrintedReceiptCurrency(text)?.kind !== "conflict" &&
        !/^(?:card|visa|mastercard|credit|debit|wallet|deposit|voucher|refund|balance|grand total)\b/im.test(text)) return null;
    return "unverified_invoice";
  }
  // Malaysian POS invoices can omit the change row for exact cash. Bind
  // the tax-inclusive total and tender to the immediately following GST recap.
  const exactGstCash = /^total[ \t]+(?:\(inclusive of gst\)|inclusive gst)[ \t]*:[ \t]*(\d+\.\d{2})\n(?:total[ \t]*:[ \t]*\1\n)?cash[ \t]*:?[ \t]*\1\nGST summary\b/im.test(text);
  // A closed restaurant bill may put the terminal timestamp and cashier
  // between the final total and tender. Keep the payment and tax rows bound
  // together and independently check any cash-rounding adjustment.
  const closedCash = text.match(/^total \(inclusive of gst\)[ \t]*:[ \t]*(\d+\.\d{2})\n(?:rounding adj[ \t]*:?[ \t]*([-+]?\d+\.\d{2})\n)?total[ \t]*:[ \t]*(\d+\.\d{2})\nclosed:[ \t]*\d+[ \t]+\d{2}-\d{2}-\d{4}[ \t]+\d{2}:\d{2}:\d{2}\nserver:[ \t]*\d+[ \t]+cashier\ncash[ \t]*:[ \t]*\3\ngst summary[ \t]+amount[ \t]*\(rm\)[ \t]+tax[ \t]*\(rm\)/im);
  const reconciledClosedCash = closedCash && Math.abs(Number(closedCash[2] ?? 0)) <= 0.02 &&
    Math.round(Number(closedCash[1]) * 100) + Math.round(Number(closedCash[2] ?? 0) * 100) === Math.round(Number(closedCash[3]) * 100) &&
    Number(closedCash[3]) > 0 && readPrintedReceiptCurrency(text)?.kind !== "conflict";
  if ((exactGstCash || reconciledClosedCash) && !amountPaid && !hasPositiveAmount(text, "amount due") &&
      !/^(?:card|credit|debit|visa|mastercard|wallet|gift card|voucher|change|refund|deposit|balance|amount due)\b/im.test(text) &&
      text.match(/^cash[ \t]*:?[ \t]*\d/gim)?.length === 1 &&
      !/^(?:grand total|net total|total payable|amount payable)\b/im.test(text)) return null;
  // Bind the nett amount to the payment-mode table, exact cash, zero
  // change and the tax recap. Preserve conflicting or incomplete evidence.
  const nettCash = /^nett total:[ \t]*RM[ \t]*(\d+\.\d{2})\npayment mode[ \t]+amount\ncash[ \t]+RM[ \t]*\1\nchange[ \t]+RM[ \t]*0\.00\ngst[ \t]*summary\b/im.exec(text);
  if (nettCash) {
    const evidence = readReceiptSettlementEvidence(text);
    const tenders = readReceiptTenders(text);
    if (evidence?.kind === "payable" && evidence.amount === Number(nettCash[1]) && evidence.amount > 0 &&
        !amountPaid && !hasPositiveAmount(text, "amount due") && readPrintedReceiptCurrency(text)?.kind !== "conflict" &&
        tenders.length === 2 && tenders.every(tender => tender.method === "cash" || tender.method === "change") &&
        !/^(?:card|credit|debit|visa|mastercard|wallet|voucher|deposit|balance|refund|grand total|amount payable)\b/im.test(text)) return null;
    return "unverified_invoice";
  }
  // Some MYR tills print change below one ringgit without a leading zero.
  // Require one explicitly denominated total, cash and change in that order.
  if (/^total sales[ \t]*\(inclusive(?: of)? gst\)[ \t]*:?[ \t]*RM[ \t]*\d+\.\d{2}\n(?:rounding adjustment[ \t]+RM[ \t]*[-+]?(?:\d+)?\.\d{2}\nrounding[ \t]+RM[ \t]*\d+\.\d{2}\n)?CASH[ \t]*:?[ \t]*RM[ \t]*\d+\.\d{2}\nCHANGE[ \t]*:?[ \t]*RM[ \t]*\.\d{2}$/im.test(text)) {
    const settlement = readReceiptSettlementEvidence(text);
    const tenders = readReceiptTenders(text);
    const cash = tenders.find(entry => entry.method === "cash");
    const change = tenders.find(entry => entry.method === "change");
    if (!amountPaid && !hasPositiveAmount(text, "amount due") && settlement?.kind === "payable" &&
        settlement.amount > 0 && tenders.length === 2 && cash && change &&
        Math.round(cash.amount * 100) - Math.round(change.amount * 100) === Math.round(settlement.amount * 100) &&
        readPrintedReceiptCurrency(text)?.kind !== "conflict") return null;
    return "unverified_invoice";
  }
  if (!amountPaid && !hasPositiveAmount(text, "amount due") && /^cash[ \t]*[:：]?[ \t]*\d/im.test(text)) {
    const settlement = readReceiptSettlementEvidence(text);
    const tenders = readReceiptTenders(text);
    const currency = readPrintedReceiptCurrency(text);
    if (settlement?.kind === "payable" && settlement.amount > 0 && tenders.length === 2 &&
        tenders.some(entry => entry.method === "cash" && entry.amount === settlement.amount) &&
        tenders.some(entry => entry.method === "change" && entry.amount === 0) &&
        currency?.kind !== "conflict" && /^change[ \t]*[:：]?[ \t]*0[.,]00[ \t]*$/im.test(text) &&
        !/^(?:credit card|debit card|visa|mastercard|wallet|gift card)[ \t]*[:：]?[ \t]*\d/im.test(text)) return null;
  }
  if (paid || (amountPaid && !hasPositiveAmount(text, "amount due")) || receiptHeading.test(text)) return null;
  return amountPaid ? "unpaid_invoice" : "unverified_invoice";
}

export const unsettledPurchaseDocumentMessage: Record<UnsettledPurchaseDocument, string> = {
  card_authorization_hold: "This slip shows a card hold. Upload the final receipt to record the purchase.",
  provisional_fuel_slip: "Fuel prepayment slip saved. Upload the final receipt to record the purchase.",
  unpaid_receipt: "This receipt shows an outstanding payment. Upload the payment confirmation to record the expense.",
  purchase_order: "Purchase order saved. Upload the receipt or payment confirmation to record the expense.",
  quote: "Quote saved. Clover did not add an expense. Upload the receipt after you pay.",
  unpaid_invoice: "Unpaid invoice saved. Clover did not add an expense. Upload proof of payment after you pay.",
  unverified_invoice: "Invoice saved. Clover could not verify payment from this file. Upload the receipt or payment confirmation to record the expense.",
};

// A balance before cash settlement is payable only if the tender is missing
// or inconsistent. Require the complete item table and reject conflicting evidence.
export function readSettledCashTable(t: string) {
  const m =
    /^BALANCE DUE +([€£]) *(\d+\.\d\d)\nIncludes VAT\nCash +\2\nTENDERED +\1 *\2$/im.exec(
      t,
    );
  if (
    !m ||
    !/^customer copy$/im.test(t) ||
    t.match(/balance due/gi)?.length !== 1 ||
    /\b(?:unpaid|overdue|outstanding|remaining|refund|void|reversed|declined|partial|pending|cancelled|failed|due date)\b/i.test(
      t,
    )
  )
    return null;
  const footer = t
    .slice(m.index + m[0].length)
    .replace(/^minimum card transaction\s+(?:is +)?[e€£] *\d+\.\d\d$/im, "");
  if (/\d[.,]\d{2}\b/.test(footer)) return null;
  const rows = t
    .slice(0, m.index)
    .trim()
    .split(/\nDate +[^\n]+\n/i);
  if (rows.length !== 2) return null;
  const items = [];
  let cents = 0;
  for (const row of rows[1].split("\n")) {
    const r =
      /^(?:1 +)?([A-Za-z0-9][A-Za-z0-9 /&'.-]{1,70}) +(\d+)[. ](\d\d)$/.exec(
        row,
      );
    if (
      !r ||
      /^\d+ +|^(?:total|tax|cash|subtotal|change|deposit|discount)\b/i.test(
        r[1],
      ) ||
      Number(r[2] + r[3]) <= 0
    )
      return null;
    cents += Number(r[2] + r[3]);
    items.push({ description: r[1], amount: r[2] + "." + r[3] });
  }
  return Number.isSafeInteger(cents) && cents === Number(m[2].replace(".", ""))
    ? {
        currency: m[1] === "€" ? ("EUR" as const) : ("GBP" as const),
        items,
        cents,
      }
    : null;
}
