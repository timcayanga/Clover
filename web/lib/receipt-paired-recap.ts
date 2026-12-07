import { inferReceiptLocationCurrency, readPrintedReceiptCurrency, receiptLocationCandidates } from "./receipt-currency-evidence";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  receiptDateDisagreements,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";

const cents = (s: string) => Math.round(Number(s) * 100);
function transcript(x: Bill) {
  const s = readLocalReceiptOcrText(x.receiptText)?.trim(),
    e = readReceiptOpticalEvidence(x.receiptText);
  if (
    !s ||
    x.participants.length ||
    x.splitAllocations.length ||
    x.reviewOnlyItems?.length ||
    Number(x.tip) ||
    Number(x.discount) ||
    Number(x.rounding) ||
    receiptDateDisagreements(e).length ||
    hasConflictingReceiptTotalReading(e) ||
    classifyUnsettledPurchaseDocument(s) ||
    hasConflictingCashSettlement(s) ||
    /\b(?:void|refund|return|discount|balance|change|tip|gratuity|deposit|partial|unpaid|cash|reversal|declined)\b/i.test(
      s,
    )
  )
    return null;
  return s;
}

// Consume a contiguous table ending immediately above its recap. Do not
// search for an arbitrary subset of prices that happens to balance.
function basket(head: string, sub: string, card: boolean) {
  const rows = head.trim().split("\n"),
    items: Bill["items"] = [];
  while (rows.length) {
    const m = (
      card
        ? /^([1-9]\d?) *[x×] (.{2,90}) (\d+\.\d\d)$/i
        : /^([1-9]\d?) (.{2,90}) (\d+\.\d\d)$/
    ).exec(rows.at(-1)!);
    if (!m) break;
    if (
      !/[a-z]/i.test(m[2]) ||
      !cents(m[3]) ||
      /\b(?:total|subtotal|tax|payment|tender|charge|card|paid)\b/i.test(m[2])
    )
      return null;
    const embedded = m[2].match(/\d+\.\d\d/g) ?? [];
    if (
      embedded.length &&
      !(embedded.length === 1 && m[1] === "1" && m[2].endsWith("$" + m[3]))
    )
      return null;
    items.unshift({
      description: card && m[1] === "1" ? m[2] : m[1] + " × " + m[2],
      quantity: Number(m[1]),
      amount: m[3],
    });
    rows.pop();
  }
  if (
    !items.length ||
    items.length > 100 ||
    /\d+\.\d\d|\b(?:total|subtotal|tax|tender|paid|payment)\b/i.test(
      rows.join("\n"),
    ) ||
    items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(sub)
  )
    return null;
  return items;
}
function cardRead(x: Bill) {
  const t = transcript(x);
  if (
    !t ||
    x.currency !== "USD" ||
    x.currencyWarning ||
    Number(x.serviceCharge) ||
    !x.merchantName ||
    t.split("\n")[0] !== x.merchantName ||
    /\b(?:CAD|AUD|EUR|GBP|SGD|PHP)\b|[£€₱]/i.test(t)
  )
    return null;
  const state =
    /\b((?:AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY) \d{5})$/m.exec(
      t,
    );
  const m =
    /^SUBTOTAL (\d+\.\d\d)\n(TAX \d{1,2}) (\d+\.\d\d)\nSUBTOTAL\n(\d+\.\d\d)\nCredit Card \4\nBILL (\d+)\n[^\n]*?\b(\d\d)(\/?)(\d\d)\/(20\d\d) (0[1-9]|1[0-2]):([0-5]\d) (AM|PM)$/im.exec(
      t,
    );
  if (
    !state ||
    !m ||
    t.match(/\d{2,4}\/?\d\d\/20\d\d/g)?.length !== 1 ||
    /\d+\.\d\d|\b(?:total|subtotal|tax|tender|paid|payment|card)\b/i.test(
      t.slice(m.index + m[0].length),
    )
  )
    return null;
  const [, sub, label, tax, total, id, month, slash, day, year, hour, min, ap] =
    m;
  const iso = year + "-" + month + "-" + day,
    d = new Date(iso + "T00:00:00Z");
  if (
    +day <= 12 ||
    !Number.isFinite(+d) ||
    !d.toISOString().startsWith(iso) ||
    +d > Date.now() + 86400000 ||
    (x.billDate && !x.billDate.startsWith(iso)) ||
    (x.total && x.total !== total) ||
    (x.subtotal && x.subtotal !== sub && x.subtotal !== total) ||
    x.tax !== tax ||
    !cents(tax) ||
    cents(sub) + cents(tax) !== cents(total)
  )
    return null;
  const items = basket(t.slice(0, m.index), sub, true);
  if (!items) return null;
  // Retain a numbered tax as an explicit line. The complete table already
  // balances, so the shared adjustment logic cannot add the tax a second time.
  items.push({ description: label, amount: tax });
  return {
    slash,
    proof: {
      state: state[1],
      id,
      clock: hour + min + ap,
      items,
      subtotal: sub,
      total,
      billDate: d.toISOString(),
    },
  };
}
export function pairedCardRecap(p: Bill, h?: Bill | null): Bill | null {
  if (!h || p === h || p.merchantName !== h.merchantName) return null;
  const a = cardRead(p),
    b = cardRead(h);
  if (
    !a ||
    !b ||
    (!a.slash && !b.slash) ||
    JSON.stringify(a.proof) !== JSON.stringify(b.proof)
  )
    return null;
  const { items, subtotal, total, billDate } = a.proof;
  return {
    ...p,
    items,
    subtotal,
    total,
    billDate,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Restore only the monetary breakdown when an uncertain receipt has no
// printed denomination. The user still needs to confirm currency before save.
function serviceRead(x: Bill) {
  const t = transcript(x);
  if (
    !t ||
    !x.billDate ||
    /[€£₱$]|\b(?:USD|MYR|RM|IDR|EUR|SGD|PHP|GBP|AUD)\b/i.test(t)
  )
    return null;
  const m =
    /^NET TOTAL (\d+\.\d\d)\nS\.CHRG (\d{1,2})([%X]) (\d+\.\d\d)\nSub-Total (\d+\.\d\d)\nROUNDING ADJ 0\.00\nPLEASE PAY \5$/im.exec(
      t,
    );
  if (
    !m ||
    /\d+\.\d\d|\b(?:total|tax|paid|payment|tender)\b/i.test(
      t.slice(m.index + m[0].length),
    )
  )
    return null;
  const [, sub, rate, mark, fee, total] = m;
  if (
    (x.total && x.total !== total) ||
    Number(x.tax) ||
    (x.serviceCharge && x.serviceCharge !== fee) ||
    !cents(fee) ||
    Math.round((cents(sub) * Number(rate)) / 100) !== cents(fee) ||
    cents(sub) + cents(fee) !== cents(total)
  )
    return null;
  const items = basket(t.slice(0, m.index), sub, false);
  if (!items) return null;
  items.push({ description: "S.CHRG " + rate + "%", amount: fee });
  return { mark, proof: { items, subtotal: sub, total, serviceCharge: fee } };
}
export function reviewCurrencyRecap(p: Bill, h?: Bill | null, visualCurrency?: unknown, visual?: Record<string,unknown>): Bill {
  if (
    !h ||
    p === h ||
    p.billDate !== h.billDate ||
    p.currencyWarning ||
    h.currencyWarning ||
    !p.backupParser?.schemaValidated
  )
    return p;
  const a = serviceRead(p),
    b = serviceRead(h);
  if (
    !a ||
    !b ||
    (a.mark !== "%" && b.mark !== "%") ||
    JSON.stringify(a.proof) !== JSON.stringify(b.proof)
  )
    return p;
  // A format label such as ISO 4217 supplies no currency. Use a regional
  // suggestion only when both readings identify it and no provider disagrees.
  const region = (x: Bill) => inferReceiptLocationCurrency(
    (transcript(x) ?? "").replace(/^(Tel\.? *:? *\+?6)O(?=\d{8,10}\b)/gim, (_, prefix) => prefix + "0"),
  )?.currency;
  const reported = String(visualCurrency ?? "").trim().toUpperCase();
  // A bare payable cannot override two matching local regions. Reject
  // conflicting quoted locations and require a matching summary if absent.
  const evidence=visual?.parser_evidence as {source_text?:unknown}|undefined;
  const quoted=typeof evidence?.source_text==="string"?evidence.source_text:"";
  const payable=/^(?:please pay|amount due|total)\s*:?\s*(\d+\.\d\d)$/i.exec(String(visual?.currency_source_text??"").trim());
  const locations=receiptLocationCandidates(quoted);
  const lines=quoted.split(/\r?\n/).map(s=>s.trim());
  const matchingSummary=visual?.transaction_date===p.billDate?.slice(0,10) &&
    visual?.total===Number(a.proof.total) &&
    lines.some(s=>s.toLowerCase()===(payable?.[0]??"").toLowerCase()) &&
    lines.some(s=>/^net total +/i.test(s) && s.endsWith(" "+a.proof.subtotal));
  const bareGuess=!!payable && payable[1]===a.proof.total &&
    /^[A-Z]{3}$/.test(reported) && !new RegExp("\\b"+reported+"\\b","i").test(quoted) &&
    !/[€£₱$¥]/.test(quoted) && !readPrintedReceiptCurrency(quoted) &&
    (locations.length ? locations.every(m=>m.currency===p.currency) : matchingSummary);
  const agreedRegion = p.currencySource === "receipt_location" &&
    (h.currencySource === "user_default" || h.currency === p.currency) &&
    (["", "ISO 4217", p.currency].includes(reported) || bareGuess) &&
    region(p) === p.currency && region(h) === p.currency;
  // When the provider already balanced the receipt, restore printed
  // counts and fee wording only if every existing purchase agrees.
  if (p.total) {
    const purchases = a.proof.items.slice(0,-1);
    if (!agreedRegion || p.serviceCharge !== a.proof.serviceCharge ||
        purchases.length !== p.items.length || purchases.some((line,i)=>{
          const old=p.items[i];
          return old.amount !== line.amount || (old.quantity != null && old.quantity !== line.quantity) ||
            old.description.trim().toLowerCase() !== line.description.replace(/^\d+ × /,"").toLowerCase();
        })) return p;
    return {...p,items:[...p.items.map((item,i)=>({...item,description:purchases[i].description})),
      a.proof.items[a.proof.items.length-1]],deviceItemEvidence:h.receiptText,requiresReview:true,
      itemAmountsNeedReview:true,confidence:Math.min(35,p.confidence)};
  }
  return {
    ...p,
    ...a.proof,
    tax: null,
    deviceItemEvidence: h.receiptText,
    currencyWarning: agreedRegion ? null : "Check the currency before splitting this bill.",
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(35, p.confidence),
  };
}
