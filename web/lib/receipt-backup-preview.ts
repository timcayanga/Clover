import { rateTableWithCharges } from "./receipt-extended-price-tables";
import { printedMeterCharge } from "./receipt-unit-extensions";
import {inclusiveCashProof} from "./receipt-register-proof";
import { reconcileRepeatedUnitPrices } from "./receipt-column-corroboration";
import { taxIncludedBasket, singleGuestRecap, includedVatRecap, cashMenuPurchase, printedPayableForReview, witnessedPriceColumn, adjustedBasket, combinedRegisterTax, repeatedPayable, verifiedTaxBasket } from "./receipt-ordered-lines";
import { corroboratesCashFooter } from "./receipt-tax-columns";
import { corroboratesTaxTable } from "./receipt-tax-columns";
import { packageSizesAsPrices, changeReferenceSubtotal, crossCheckRegister } from "./receipt-register-crosscheck";
import { printedRupiahDiscounts } from "./receipt-printed-discounts";
import { rupiahCashConflict } from "./receipt-cash-crosscheck";
import { nameAboveExtension, repeatedRegisterCount, quotedStockLabel, joinedReceiptWord, printedExtensionLabel, quantityOnlyLabel, printedVariantLabel, printedCountSuffix, printedRestaurantTax, collapseFreeCount, registerProduct } from "./receipt-word-wrap";
import { isPricedItemTitle, isReceiptTenderLabel } from "../../shared/split-bill-experience";
import { suggestedUSPurchaseDate, singlePrintedPurchaseDate, hasOnlyAmbiguousNumericDates } from "./receipt-date-evidence";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";
import { pricedCodeRegister, stockCodeRegister, matchesExactCashExtension, groupedPayableForReview, matchesCountedTaxTable, matchesExtendedRegister, matchesPrintedCashTable } from "./receipt-printed-table";
import { hasConflictingReceiptTotalReading, readLocalReceiptOcrText, readReceiptOpticalEvidence, readReceiptOpticalLayout } from "./local-receipt-ocr-envelope";
import { inferReceiptLocationCurrency, readPrintedReceiptCurrency, stockLabelIndexes } from "./receipt-currency-evidence";
import { receiptReconciliationIssues, receiptSummaryReconciles } from "./receipt-reconciliation";
import { isReceiptPromotionOrHeading, assessReceiptPreviewQuality, normalizeCurrencyCode, parseAmountValue, type ReceiptPreviewResult } from "./split-bill";

const asText = (value: unknown) => {
  const text = typeof value === "string" ? value.trim() : "";
  return text && !/^(?:null|undefined|n\/?a)$/i.test(text) ? text : null;
};
const asAmount = (value: unknown) => {
  const parsed = typeof value === "number" ? parseAmountValue(value) : typeof value === "string" ? parseAmountValue(value) : null;
  return parsed !== null ? parsed.toFixed(2) : null;
};

const asNumber = (value: unknown) => {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
};

const asReceiptDate = (value: unknown) => {
  const raw = asText(value);
  if (!raw) {
    return null;
  }

  const match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day
    ? parsed.toISOString()
    : null;
};

// In rupiah, a whole set of prices can be off by 1000 and still balance.
// Require the printed payable AND each nonzero value at the corrected scale.
// Keep the provider response untouched for audit and the result review-only.
function corroboratesPricedRows(text: string, items: { description: string; amount: string }[]) {
  if (!items.length) return false;
  const prices = new Map<number, string[]>();
  for (const line of text.split(/\r?\n/)) {
    const row = /^(.+?)\s+(\d{1,3}(?:[.,]\d{3})+)$/.exec(line.trim());
    if (!row) continue;
    const label = row[1].replace(/^\d+\s+/, "").toLowerCase();
    if (!/[a-z]{2}/.test(label) || /^(?:total|sub\s*total|tax|cash|change|paid)\b/.test(label)) continue;
    const price = Number(row[2].replace(/[.,]/g, ""));
    const labels = prices.get(price) ?? [];
    labels.push(label);
    prices.set(price, labels);
  }
  return items.every((item) => {
    const labels = prices.get(Number(item.amount));
    if (!labels) return false;
    const index = labels.findIndex((label) => item.description.toLowerCase().includes(label));
    if (index < 0) return false;
    labels.splice(index, 1);
    return true;
  });
}

// Normalize damaged grouping only on a labelled rupiah payable. The
// resulting digits are corroboration for a second reading, never a new price.
function groupedSummaryText(text: string) {
  return text
    .split("\n")
    .map((line) =>
      line.replace(
        /^(?:[* ]*)(\d+\s+)?((?:grand\s+)?total)\s*(?:rp\.?)?\s*:?\s*(\d{1,3})[.:]\s*(\d{3})\s*$/i,
        "$1$2 $3.$4",
      ),
    )
    .join("\n");
}

function regionalBackup(local: ReceiptPreviewResult, raw: Record<string, unknown>) {
  const code = asText(raw.currency);
  const currency = /^rp\.?$/i.test(code ?? "") ? "IDR" : code;
  if (local.currency !== "IDR" || (currency && currency.toUpperCase() !== "IDR")) return raw;
  const text = groupedSummaryText(readLocalReceiptOcrText(local.receiptText) ?? local.receiptText);
  const result: Record<string, unknown> = {...raw, currency};
  const grouped = (token: string) => Number(token.replace(/[., ]/g, ""));
  const printed = [...text.matchAll(/(?<![\d.,])\d{1,3}(?:[., ]\d{3})+(?![\d.,%])/g)]
    .map(match => grouped(match[0]));
  const total = asNumber(raw.total);
  const payable = [...text.matchAll(/^[ \t]*(?:\d+[ \t]+)?(?:grand\s*total|total|tl)\s*[:·.]?\s*(?:Rp\.?\s*)?(\d{1,3}(?:[., ]\d{3})+)\s*$/gim)];
  if (total && payable.length === 1 && grouped(payable[0][1]) === total * 1000 && !printed.includes(total)) {
    let supported = true;
    const scale = (value: unknown) => {
      if (value == null || value === 0) return value;
      const corrected = Number(value) * 1000;
      // A model can scale only the summary while preserving full row prices.
      // Reject either interpretation if both magnitudes occur on the slip.
      if (printed.includes(Math.abs(Number(value)))) {
        if (printed.includes(Math.abs(corrected))) supported = false;
        return Number(value);
      }
      if (!printed.includes(Math.abs(corrected))) supported = false;
      return corrected;
    };
    const scaled = {...result};
    for (const key of ["total","subtotal","tax","service_charge","tip","discount"]) scaled[key] = scale(raw[key]);
    scaled.line_items = Array.isArray(raw.line_items) ? raw.line_items.map(row => {
      const amount = scale(row?.amount);
      // A computed unit price need not appear separately when quantity × price is exact.
      const unit_price = row?.quantity && row?.unit_price != null && row.quantity * row.unit_price === row.amount
        ? Number(amount) / row.quantity : scale(row?.unit_price);
      return {...row, amount, unit_price};
    }) : [];
    // Never keep a known scale conflict just because one of the other prices is missing.
    if (!supported) return {...result, total:null, subtotal:null, tax:null, service_charge:null,
      tip:null, discount:null, line_items:[]};
    Object.assign(result, scaled);
  }
  // A register can print both gross and discounted subtotals. Use the gross
  // basis only when both are independently visible and the discount, rows,
  // tax and payable agree. This avoids deducting the same discount twice.
  const clean = text.replace(/([.,])[ \t]+(?=\d{3}\b)/g, "$1");
  const amounts = (pattern: RegExp) => [...clean.matchAll(pattern)].map(m => grouped(m[1]));
  const bases = amounts(/^sub[ \t]*total[ \t]*:?[ \t]+(\d{1,3}(?:[.,]\d{3})+)$/gim);
  const reductions = amounts(/^disc(?:ount)?[ \t]*:?[ \t]+-(\d{1,3}(?:[.,]\d{3})+)$/gim);
  const dues = amounts(/^(?:grand[ \t]+)?total[ \t]*:?[ \t]+(\d{1,3}(?:[.,]\d{3})+)$/gim);
  const taxesShown = amounts(/^tax[ \t]*:?[ \t]+(\d{1,3}(?:[.,]\d{3})+)$/gim);
  if (bases.length === 2 && reductions.length === 1 && dues.length === 1 && taxesShown.length === 1 &&
      !local.currencyWarning && !local.total && !local.subtotal && !result.service_charge && !result.tip &&
      !classifyUnsettledPurchaseDocument(clean) && !hasConflictingCashSettlement(clean) &&
      !/\b(?:void|refund|cancelled|unpaid)\b/i.test(clean) &&
      bases[0] - reductions[0] === bases[1] && bases[1] === asNumber(result.subtotal) &&
      reductions[0] === asNumber(result.discount) && taxesShown[0] === asNumber(result.tax) &&
      bases[1] + taxesShown[0] === dues[0] && dues[0] === asNumber(result.total) &&
      Array.isArray(result.line_items) && result.line_items.every(row => Number(row?.amount) > 0) &&
      result.line_items.reduce((sum,row) => sum + Number(row.amount), 0) === bases[0]) {
    result.subtotal = bases[0];
  }
  // Some tills print a grouped subtotal but the model reads only that
  // field in thousands. Require the printed total and every line to agree.
  const subtotal = asNumber(result.subtotal);
  const printedTotal = payable.length === 1 ? grouped(payable[0][1]) :
    payable.length === 0 ? Number(groupedPayableForReview(text)?.total) : NaN;
  if (subtotal && printedTotal === total &&
      total === subtotal * 1000 && Array.isArray(result.line_items) &&
      result.line_items.reduce((sum,row)=>sum+Number(row?.amount),0) === total) result.subtotal = total;
  // PB1/PBJT is a separately printed restaurant tax. Never infer it from a gap.
  const taxes = [...text.matchAll(/^\s*(?:PB1|PBJT|PPN|tax)\s+(?:\d+(?:[.,]\d+)?%\s+)?(\d{1,3}(?:[.,]\d{3})*)\s*$/gim)];
  if (result.tax == null && taxes.length === 1) {
    const token = taxes[0][1];
    result.tax = Number(token.replace(/[.,]/g, ""));
  }
  // A starred department recap can repeat the entire merchandise subtotal.
  // Require the same printed label, its amount, a separate subtotal and
  // independent priced purchases accounting for that subtotal before omitting it.
  if (subtotal && Array.isArray(result.line_items)) {
    const rows = result.line_items;
    const recap = [...text.matchAll(/^[ \t]*\*{2,}\s*([^\n]+?)\s+(\d{1,3}(?:[.,]\d{3})+)[ \t]*$/gm)];
    const bases = [...text.matchAll(/^[ \t]*(?:subtotal|subttl)\s+(\d{1,3}(?:[.,]\d{3})+)[ \t]*$/gim)];
    const last = rows.at(-1);
    if (recap.length === 1 && bases.length === 1 && recap[0].index! < bases[0].index! &&
        grouped(bases[0][1]) === subtotal && grouped(recap[0][2]) === subtotal &&
        last?.amount === subtotal && asText(last.description)?.toLowerCase() === recap[0][1].trim().toLowerCase() &&
        rows.slice(0,-1).filter(row=>row?.amount>0).length >= 2 &&
        rows.slice(0,-1).reduce((sum,row)=>sum+Number(row?.amount),0) === subtotal) {
      result.line_items = rows.slice(0,-1);
    }
  }
  // A tax recap is sometimes repeated as a purchase. Require both the
  // printed tax and the remaining purchases to reconcile before dropping it.
  if (subtotal && taxes.length === 1 && Array.isArray(result.line_items)) {
    const tax = grouped(taxes[0][1]);
    const rows = result.line_items;
    const purchases = rows.filter(row => !(row?.amount === tax &&
      /^(?:tax|pb1|pbjt|ppn)(?:\s+\d+(?:[.,]\d+)?%)?$/i.test(asText(row.description) ?? "")));
    if (result.tax === tax && purchases.length === rows.length-1 &&
        purchases.reduce((sum,row)=>sum+Number(row?.amount),0) === subtotal) {
      result.line_items = purchases;
    }
  }
  // A nearby item count can bleed into the final purchase. Leave quantity
  // unknown only when the exact printed label and extension stand alone,
  // and both the item sum and the independently printed payable agree.
  const compact = (s:string)=>s.toLowerCase().replace(/\s+/g,"");
  if (subtotal && total && Array.isArray(result.line_items) &&
      result.line_items.reduce((sum,r)=>sum+Number(r?.amount),0)===subtotal &&
      text.split(/\r?\n/).some(s=>{
        const m=/^\s*total\s*:?\s*(\d{1,3}(?:[.,]\s*\d{3})+)\s*$/i.exec(s);
        return m && grouped(m[1])===total;
      })) {
    const lines = text.split(/\r?\n/);
    result.line_items = result.line_items.map(row=>{
      if (!(row?.quantity>1 && row.unit_price===row.amount && row.amount>0)) return row;
      const matches = lines.filter(s=>{
        const m=/^(.+?)\s+(\d{1,3}(?:[.,]\d{3})+)\s*$/.exec(s);
        return m && compact(m[1])===compact(asText(row.description)??"") && grouped(m[2])===row.amount;
      });
      return matches.length===1 ? {...row,quantity:null} : row;
    });
  }
  // Correct a conflicting count only with a unique printed multiplication
  // matching both the independently read unit price and extended amount.
  const equations = [...text.matchAll(/^[ \t]*(\d+)(?:\.00)?[ \t]*[x×][ \t]*(\d+)[ \t]+(\d{1,3}(?:[.,]\d{3})+)[ \t]*$/gim)];
  if (equations.length && Array.isArray(result.line_items)) {
    result.line_items = result.line_items.map(row => {
      const matches = equations.filter(m => Number(m[1]) === row?.unit_price &&
        grouped(m[3]) === row.amount && Number(m[2]) > 0 && Number(m[1])*Number(m[2]) === row.amount);
      return matches.length === 1 ? {...row, quantity:Number(matches[0][2])} : row;
    });
  }
  return result;
}

// Some registers label the pre-tax amount TOTAL. Only reinterpret an
// unconfirmed OCR suggestion when both readers and a separate tender agree.
// A register may use SUBTOTAL twice, before and after tax, or clip
// the last digit of TOTAL. Require the tender, printed tax, purchase
// extensions and both visual summary amounts to independently agree.
function corroboratedTaxBase(
  text: string,
  local: ReceiptPreviewResult,
  base: number,
  tax: number,
  due: number,
  purchases: {amount:string}[],
) {
  if (
    local.total ||
    !local.subtotal ||
    local.currencyWarning ||
    local.currency !== "IDR" ||
    local.serviceCharge ||
    local.discount ||
    local.tip ||
    local.rounding ||
    (local.tax && Number(local.tax) !== tax) ||
    !(base > 0 && tax > 0 && base + tax === due) ||
    classifyUnsettledPurchaseDocument(text) ||
    hasConflictingCashSettlement(text) ||
    /\b(?:void|cancelled|refund|discount|unpaid|deposit|kembali|rounding|tip)\b/i.test(text) || /^\s*change(?!\s+to\b)/im.test(text)
  )
    return false;
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter(Boolean);
  // Some tills call the pre-tax sum Net Total. A space in a grouped
  // extension can leave only the final three digits in the local subtotal.
  // Match every extension in order and both independent settlement lines.
  const net = rows.findIndex(row=>/^net\s+total\b/i.test(row));
  if (net>=0) {
    if (net<purchases.length || rows.slice(0,net).some(row=>/\b(?:total|tax|cash|paid)\b/i.test(row))) return false;
    const summary=/^net total *:? +(\d{1,3}(?:[.,]\d{3})+)\n(?:tax|pb1|p resto) +(\d{1,2})%? +(\d{1,3}(?:[.,]\d{3})+)\n(?:(\d+) +)?total +([\d.,]+)\ncash +([\d.,]+)$/i.exec(rows.slice(net).join("\n"));
    if (!summary) return false;
    const grouped=(s:string)=>/^\d{1,3}(?:[.,]\d{3})+$/.test(s)?Number(s.replace(/[.,]/g,"")):NaN;
    return grouped(summary[1])===base && grouped(summary[3])===tax &&
      Math.round(base*Number(summary[2])/100)===tax &&
      (!summary[4] || Number(summary[4])===purchases.length) &&
      grouped(summary[5])===due && grouped(summary[6])===due &&
      purchases.every((item,index)=>{
        const price=/\s(\d{1,3}(?:[., ]\d{3})+)$/.exec(rows[net-purchases.length+index]);
        return !!price && Number(price[1].replace(/[., ]/g,""))===Number(item.amount);
      });
  }
  const start = rows.findIndex((row) => /^sub\s*total\b/i.test(row));
  if (start < 1 || rows.slice(0, start).some((row) => /\b(?:total|tax|cash|creditcard|paid)\b/i.test(row)))
    return false;
  const tail = rows.slice(start).join("\n");
  const money = (s: string) => Number(s.replace(/[.,]/g, ""));
  // Some tills prefix the payable with the order type. A menu
  // substitution such as "change to ..." is not cash returned.
  const labelled =
    /^sub *total[.:]? +(\d{1,3}(?:[.,]\d{3})+)\n(?:pb[1i](?:-tax)?(?: +tax)?|tax)(?: +\(\d{1,2}[%a]\))? *:? +(\d{1,3}(?:[.,]\d{3})+)\n(?:(?:for here|take *away|dine[ -]in|grand) +)?total[.:]? +(\d{1,3}(?:[.,]\d{3})+)(?:\n(?:[a-z]+pay|visa|card) +(\d{1,3}(?:[.,]\d{3})+))?$/i.exec(tail);
  if (labelled)
    return money(labelled[1]) === base && money(labelled[2]) === tax &&
      money(labelled[3]) === due && (!labelled[4] || money(labelled[4]) === due) &&
      Math.round(Number(local.subtotal) * 100) === base;
  const card =
    /^subtotal\s+(\d{1,4}[.,]\d{3})\ntax *(\d{1,2})% +(\d{1,3}[.,]\d{3})\nsubtotal +(\d{1,4}[.,]\d{3})\ncredit *card\s+(\d{1,4}[.,]\d{3})(?:\n(?:quantity|persn) +\d+)*$/i.exec(
      tail,
    );
  if (card)
    return (
      money(card[1]) === base &&
      money(card[3]) === tax &&
      Math.round((base * Number(card[2])) / 100) === tax &&
      money(card[4]) === due &&
      money(card[5]) === due &&
      Math.round(Number(local.subtotal) * 1000) === due
    );
  const cash =
    /^sub *total:? +(\d{1,3}[.,]\d{3})\n(?:pb1|tax):? +(\d{1,3}[.,]\d{3})\ntotal:? +(\d{1,3}[.,]\d{2})\ncash:? +(\d{1,3}[.,]\d{3})$/i.exec(
      tail,
    );
  return (
    !!cash &&
    money(cash[1]) === base &&
    money(cash[2]) === tax &&
    money(cash[3]) * 10 === due &&
    money(cash[4]) === due &&
    Math.round(Number(local.subtotal) * 100) === base
  );
}

function printedNetPayable(local: ReceiptPreviewResult, backup: Record<string, unknown>) {
  if (local.currency !== "IDR" || backup.currency !== "IDR" || !local.total) return local;
  const text = readLocalReceiptOcrText(local.receiptText) ?? local.receiptText;
  const amounts = (label:string) => {
    const pattern = new RegExp("^[ \\t]*(?:" + label + ")[ \\t]*:?[ \\t]*(\\d{1,3}(?:[.,]\\d{3})*)[ \\t]*$", "gim");
    const rows = [...text.matchAll(pattern)];
    return rows.length === 1 ? Number(rows[0][1].replace(/[.,]/g,"")) : NaN;
  };
  const base = amounts("total"), tax = amounts("ppn"), net = amounts("netto");
  // Some tills label the pre-tax amount TOTAL. A damaged GRAND TOTAL
  // label must agree with both the printed percentage and cash change.
  const settlement = /^total[ \t]+([\d.,]+)\s+tax[ \t]+(\d{1,2})(?:[.,]00)?[ \t]*%[ \t]+([\d.,]+)\s+gr?and[ \t]+tota[l.]?[ \t]+([\d.,]+)\s+(?:cash|tunai)[ \t]+([\d.,]+)\s+(?:change|ke[my]bali)[ \t]+([\d.,×]+)[ \t]*$/gim;
  const matches = [...text.matchAll(settlement)];
  if (matches.length === 1 && !local.currencyWarning && !local.serviceCharge && !local.discount &&
      !local.tip && !local.rounding && !classifyUnsettledPurchaseDocument(text) &&
      !/\b(?:void|refund|cancelled|unpaid|deposit|discount|credit|debit)\b/i.test(text) &&
      (text.match(/\b(?:gr?and|cash|tunai|change|ke[my]bali|tax)\b/gi) ?? []).length === 4) {
    const [, , rate, fee, payable, cash, change] = matches[0];
    const units = (s: string) => /^\d{1,3}(?:[.,×]\d{3})*$/.test(s) ? Number(s.replace(/[.,×]/g, "")) : NaN;
    const charge = units(fee), due = units(payable);
    // A damaged change token is not authoritative. In this case the
    // printed extensions must independently support every visual row,
    // in order, before suggesting the tax-inclusive payable for review.
    const purchases = text.slice(0,matches[0].index).trim().split(/\r?\n/);
    const visual = backup.line_items;
    const damagedChange = /^\d{1,3}×\d{3}$/.test(change) && units(cash) >= due &&
      purchases.length >= 2 && Array.isArray(visual) && visual.length === purchases.length &&
      purchases.every((line,i) => {
        const price = /\s(\d{1,3}(?:[.,]\d{3})+)\s*$/.exec(line);
        return !!price && units(price[1]) === Number(visual[i]?.amount);
      });
    if (base > 0 && charge > 0 && Number.isSafeInteger(due) && base + charge === due &&
        Math.round(base * Number(rate) / 100) === charge && (damagedChange || (!change.includes("×") && units(cash) - units(change) === due)) &&
        Number(local.total) === base && (!local.subtotal || Number(local.subtotal) === base) &&
        (!local.tax || Number(local.tax) === charge) && Number(backup.total) === due &&
        Number(backup.subtotal) === base && Number(backup.tax) === charge &&
        Array.isArray(backup.line_items) && backup.line_items.every(row => Number(row?.amount) > 0) &&
        backup.line_items.reduce((sum,row) => sum + Number(row.amount),0) === base) {
      return {...local, subtotal:base.toFixed(2), tax:charge.toFixed(2), total:due.toFixed(2),
        requiresReview:true, itemAmountsNeedReview:true, confidence:Math.min(45, local.confidence)};
    }
  }
  if (!(base > 0 && tax > 0 && base + tax === net && amounts("debit(?: [a-z]+)?") === net &&
      Number(local.total) === base && (!local.subtotal || Number(local.subtotal) === base) &&
      (!local.tax || Number(local.tax) === tax) && asNumber(backup.total) === net &&
      asNumber(backup.subtotal) === base && asNumber(backup.tax) === tax &&
      Array.isArray(backup.line_items) && backup.line_items.reduce((sum,row)=>sum+Number(row?.amount),0) === base)) return local;
  return {...local, subtotal:base.toFixed(2), tax:tax.toFixed(2), total:net.toFixed(2), requiresReview:true};
}

// A tilted receipt can put a price closer to the next label. Anchor both
// columns at the subtotal and require three unique, aligned rows. Only
// exchange the two existing values, so the payable stays unchanged.
function reversedCharges(source:string, currency:string, subtotal:string, service:string, tax:string) {
  const lines=readReceiptOpticalEvidence(source);
  const labels=[/^sub ?total$/i,/^(?:service(?: charge)?|svc)$/i,/^(?:tax|pb-?1|vat|gst)$/i];
  const left=labels.map(re=>lines.filter(l=>re.test(l.text.trim())));
  if (left.some(matches=>matches.length!==1)) return false;
  const [base,fee,levy]=left.map(matches=>matches[0]);
  const h=base.box[3]-base.box[1];
  if (!(h>0)) return false;
  const prices=lines.flatMap(l=>{
    const raw=l.text.trim();
    if (!/^\d{1,3}(?:,\d{3})+(?:\.\d{2})?$|^\d+(?:\.\d{2})?$/.test(raw) &&
        !(currency==="IDR" && /^\d{1,3}(?:\.\d{3})+$/.test(raw))) return [];
    const value=currency==="IDR" && /^\d{1,3}(?:\.\d{3})+$/.test(raw)
      ? Number(raw.replace(/\./g,"")) : Number(raw.replace(/,/g,""));
    return [{...l,value}];
  });
  const y=(l:typeof base)=>(l.box[1]+l.box[3])/2;
  const ordered=[base,fee,levy].sort((a,b)=>y(a)-y(b));
  if (ordered[0]!==base || y(ordered[1])-y(base)<h*.5 || y(ordered[2])-y(ordered[1])<h*.5 ||
      y(ordered[2])-y(base)>h*4 || ordered.some(l=>Math.abs(l.box[0]-base.box[0])>h)) return false;
  const anchors=prices.filter(p=>p.value===Number(subtotal) && p.box[0]>base.box[2] && Math.abs(y(p)-y(base))<h);
  if (anchors.length!==1) return false;
  const anchor=anchors[0];
  const column=prices.filter(p=>Math.abs(p.box[0]-anchor.box[0])<=h &&
    y(p)>=y(anchor)-.35*h && y(p)<=y(anchor)+y(ordered[2])-y(base)+.65*h).sort((a,b)=>y(a)-y(b));
  return column.length===3 && column.every((p,i)=>
    p.box[0]>ordered[i].box[2] && (p.confidence??0)>=.85 && (ordered[i].confidence??0)>=.85 &&
    Math.abs((y(p)-y(anchor))-(y(ordered[i])-y(base)))<.55*h &&
    p.value===Number(ordered[i]===base?subtotal:ordered[i]===fee?tax:service));
}

export function disputedPrintedRows(text:string,total:string,items:readonly {description:string;amount:string|null}[]) {
  const rows=text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const normalize=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]/g,"");
  const totals=rows.filter(s=>/^(?:grand\s+)?total\b/i.test(s));
  if (totals.length!==1 || /\b(?:void|refund|cancelled|unpaid)\b/i.test(text)) return;
  const end=rows.indexOf(totals[0]);
  const value=totals[0].replace(/^(?:grand\s+)?total\s*:?\s*/i,"") || rows[end+1] || "";
  if (!/^(?:\d+|\d{1,3}(?:[.,]\d{3})+)$/.test(value) || Number(value.replace(/[.,]/g,""))!==Number(total)) return;
  const candidates=rows.slice(0,end).map(s=>normalize(s.replace(/^\d+\s+/,"")));
  let start=0;
  const evidence=[];
  for (const item of items) {
    const prefix=normalize(item.description).slice(0,6);
    if (prefix.length<4 || !item.amount || !(Number(item.amount)>0) || item.description.length>500 ||
        isReceiptTenderLabel(item.description) || /^(?:tax|total|subtotal|cash|change|service charge|discount)\b/i.test(item.description)) return;
    let index=candidates.findIndex((s,i)=>i>=start && s.startsWith(prefix));
    // For review only, tolerate one OCR substitution after an exact start
    // when there is only one plausible line left in reading order.
    if (index<0 && prefix.length===6) {
      const near=candidates.flatMap((s,i)=>i>=start && s.length>=6 && s.startsWith(prefix.slice(0,3)) &&
        [...prefix].filter((letter,j)=>s[j]!==letter).length===1 ? [i] : []);
      if (near.length===1) index=near[0];
    }
    if (index<0) return;
    start=index+1;
    evidence.push({description:item.description,amount:item.amount});
  }
  return evidence;
}

const mergeBackupFields = (
  localPreview: ReceiptPreviewResult,
  backup: Record<string, unknown>,
  backupAccountMatch: unknown,
  backupAudit: { model?: string | null; promptVersion?: string | null; confidence?: number | null; schemaValidated?: boolean | null; reason?: string | null }
): ReceiptPreviewResult => {
  const originalPreview = localPreview;
  const originalTotal = localPreview.total;
  const discountText = readLocalReceiptOcrText(localPreview.receiptText) ?? localPreview.receiptText;
  const canCrossCheck = backupAudit.schemaValidated && localPreview.currency === "IDR" &&
    !localPreview.currencyWarning && !localPreview.total && (!backup.currency || backup.currency === "IDR") &&
    !classifyUnsettledPurchaseDocument(discountText) && !hasConflictingCashSettlement(discountText);
  const footer = localPreview.items[0];
  const rejectedReference = canCrossCheck && localPreview.items.length === 1 &&
    footer.amount === localPreview.subtotal &&
    changeReferenceSubtotal(discountText, footer.description, localPreview.subtotal, backup);
  const rejectedSizes = canCrossCheck &&
    packageSizesAsPrices(discountText, localPreview.items, localPreview.subtotal, backup);
  if (rejectedReference || rejectedSizes) {
    const title = localPreview.merchantName;
    const printedPurchase =
      title &&
      discountText
        .split(/\r?\n/)
        .some((row) => row.replace(/\s/g, "") === title.replace(/\s/g, "") && /\d[.,]\d{3}$/.test(row));
    localPreview = { ...localPreview, items: [], subtotal: null, merchantName: printedPurchase ? null : title };
  }
  const checked = canCrossCheck && !localPreview.items.length
    ? crossCheckRegister(discountText, backup) : null;
  if (checked) backup = checked;
  const printedDiscount = backupAudit.schemaValidated && localPreview.currency==="IDR" &&
    !localPreview.currencyWarning && (!backup.currency || /^(?:IDR|Rp\.?)$/i.test(String(backup.currency))) &&
    !classifyUnsettledPurchaseDocument(discountText) && !hasConflictingCashSettlement(discountText)
    ? printedRupiahDiscounts(discountText,backup) : null;
  if (printedDiscount) backup=printedDiscount.backup;
  if (backupAudit.schemaValidated) {
    backup = regionalBackup(localPreview, collapseFreeCount(discountText,backup));
    localPreview = printedNetPayable(localPreview, backup);
  }
  const changedPayable = originalTotal !== localPreview.total;
  const issues = assessReceiptPreviewQuality(localPreview).issues;
  const localMerchantLooksWeak = issues.includes("merchant looks noisy");
  const backupItems = Array.isArray(backup.line_items)
    ? backup.line_items.flatMap((item) => {
        if (!item || typeof item !== "object") {
          return [];
        }
        const value = item as Record<string, unknown>;
        const description = asText(value.description);
        const amount = asAmount(value.amount);
        return description && amount ? [{
          description,
          amount,
          quantity: asNumber(value.quantity),
          unitPrice: asAmount(value.unit_price),
        }] : [];
      })
    : [];
  const backupAllocations = Array.isArray(backup.split_allocations)
    ? backup.split_allocations.flatMap((allocation) => {
        if (!allocation || typeof allocation !== "object") {
          return [];
        }
        const value = allocation as Record<string, unknown>;
        const participantName = asText(value.participant_name);
        return participantName ? [{
          participantName,
          charged: asAmount(value.charged),
          paid: asAmount(value.paid),
          due: asAmount(value.due),
          currency: asText(value.currency) ?? localPreview.currency,
        }] : [];
      })
    : [];
  // Legacy visual responses may use probabilities. Keep an ambiguous 1 low.
  const score = asNumber(backup.confidence_score);
  const backupConfidence = score !== null && score >= 0 && score <= 100
    ? (score < 1 ? score * 100 : score) : 0;
  const accountMatch = backupAccountMatch && typeof backupAccountMatch === "object"
    ? backupAccountMatch as Record<string, unknown>
    : null;
  const normalizedAccountMatch = accountMatch && (asText(accountMatch.account_name) || asText(accountMatch.account_last4))
    ? {
        accountName: asText(accountMatch.account_name),
        accountLast4: asText(accountMatch.account_last4),
        confidence: Math.max(0, Math.min(100, Math.round(asNumber(accountMatch.confidence) ?? 0))),
        reason: asText(accountMatch.reason),
      }
    : null;
  const backupPaymentMethod = asText(backup.payment_method) ?? (normalizedAccountMatch?.accountName
    ? normalizedAccountMatch.accountLast4
      ? `${normalizedAccountMatch.accountName} ending ${normalizedAccountMatch.accountLast4}`
      : normalizedAccountMatch.accountName
    : null);
  const backupType = asText(backup.receipt_type)?.toLowerCase();
  const receiptType = backupType === "restaurant_receipt" || backupType === "official_receipt" || backupType === "tax_invoice" ||
    backupType === "travel_ticket" || backupType === "wallet_transfer" ? backupType : localPreview.receiptType;
  const reportedCurrency = asText(backup.currency) ? normalizeCurrencyCode(asText(backup.currency)) : null;
  const quotedCurrency = asText(backup.currency_source_text);
  // A table or check number prefixed by # can be misread as a currency
  // symbol. An identifier alone cannot override the user's fallback.
  const bareAmount = quotedCurrency?.match(/^[£€$₱¥] *([0-9]{1,12})$/);
  const identifierOnly = bareAmount && (readLocalReceiptOcrText(localPreview.receiptText) ?? localPreview.receiptText)
    .split(/\r?\n/).some(line => /^(?:table|check|ticket|order|invoice|receipt|trans(?:action)?) *:? *# *(\d+) *$/i.exec(line.trim())?.[1] === bareAmount[1]);
  const currencyEvidence = quotedCurrency && !identifierOnly ? readPrintedReceiptCurrency(
    /^[A-Z]{3}$/.test(quotedCurrency) ? "Currency: " + quotedCurrency : quotedCurrency,
  ) : null;
  const backupCurrency = currencyEvidence?.kind === "printed" && currencyEvidence.currency === reportedCurrency
    ? reportedCurrency : null;

  const currency = localPreview.currencyMentions.length ? localPreview.currency : backupCurrency ?? localPreview.currency;
  const backupTotal = asAmount(backup.total);
  const backupSubtotal = asAmount(backup.subtotal);
  // A local decimal interpretation can be 1000x too small. Accept the
  // grouped reading only with a separate printed payable, exact item sum,
  // and a printed witness for each corrected summary field.
  const optical = currency === "IDR" ? groupedSummaryText(readLocalReceiptOcrText(localPreview.receiptText) ?? localPreview.receiptText) : "";
  const printedAmount = (pattern:RegExp,amount:string) => {
    const matches = [...optical.matchAll(pattern)];
    return matches.length===1 && Number(matches[0][1].replace(/[., ]/g,""))===Number(amount);
  };
  const totals = [...optical.matchAll(/^[ \t]*(?:\d+[ \t]+)?(?:(?:grand|dine[ -]in|take[ -]out|takeaway|delivery)[ \t]+total|total?|tl)[ \t]*:?[ \t]*(\d{1,3}(?:[., ]\d{3})+)[ \t]*$/gim)];
  const supportedRows = backupConfidence >= 75 && !!backupSubtotal &&
    !classifyUnsettledPurchaseDocument(optical) && !hasConflictingCashSettlement(optical) &&
    !/\b(?:refund|void|cancelled|unpaid)\b/i.test(optical) &&
    (optical.match(/\bsub\s*total\b/gi) ?? []).length === 1 &&
    (optical.replace(/\bsub\s*total\b/gi,"").match(/\btotal\b/gi) ?? []).length === 1 &&
    printedAmount(/^[ \t]*sub[ \t]*total[ \t]*:?[ \t]+(\d{1,3}(?:[., ]\d{3})+)[ \t]*$/gim,backupSubtotal) &&
    corroboratesPricedRows(optical, backupItems);
  const canCorrectScale = backupAudit.schemaValidated && localPreview.currency==="IDR" &&
    !localPreview.total && !localPreview.currencyWarning && (backupConfidence>=85 || supportedRows) &&
    totals.length===1 && Number(totals[0][1].replace(/[., ]/g,""))===Number(backupTotal) &&
    !!backupSubtotal && backupItems.reduce((s,i)=>s+Number(i.amount),0)===Number(backupSubtotal);
  // A decimal reader may truncate or round the third digit. Accept either
  // only with the full grouped value printed on the matching summary row.
  const sameClippedScale = (local: string, remote: string) => {
    const cents = Math.round(Number(local) * 100);
    if (cents === Math.floor(Number(remote) / 10) || cents === Math.round(Number(remote) / 10)) return true;
    // Some tokenizers interpret all digits as cents. Require an independent
    // cash settlement as well as the printed summary before restoring units.
    const cash = [...optical.matchAll(/^[ \t]*cash[ \t]+(\d{1,3}(?:[.,]\d{3})+)[ \t]*$/gim)];
    const change = [...optical.matchAll(/^[ \t]*change[ \t]+(\d{1,3}(?:[.,]\d{3})+)[ \t]*$/gim)];
    return cents === Number(remote) && cash.length === 1 && change.length === 1 &&
      Number(cash[0][1].replace(/[.,]/g,"")) - Number(change[0][1].replace(/[.,]/g,"")) === Number(backupTotal);
  };
  const corroborated = (local:string|null, remote:string|null, label:RegExp) =>
    canCorrectScale && local && remote && sameClippedScale(local, remote) &&
    printedAmount(label,remote) ? remote : local;
  // OCR sometimes joins a register column to the summary labels. An
  // inferred local subtotal can be unrelated to any printed number. Only
  // replace it when both printed labels are unique, the purchases add up
  // and the full summary passes the normal reconciliation below.
  const printedSummary = backupAudit.schemaValidated && backupConfidence >= 85 &&
    localPreview.currency === "IDR" && !localPreview.currencyWarning && backupTotal && backupSubtotal &&
    !localPreview.total && localPreview.subtotal && !classifyUnsettledPurchaseDocument(optical) &&
    !hasConflictingCashSettlement(optical) && !/\b(?:void|refund|cancelled|unpaid)\b/i.test(optical) &&
    (optical.match(/\bsub\s*total\b/gi) ?? []).length === 1 &&
    (optical.replace(/\bsub\s*total\b/gi,"").match(/\btotal\b/gi) ?? []).length === 1 &&
    printedAmount(/^[ \t]*(?:[a-z][ \t]+)?sub[ \t]*total[ \t]*:?[ \t]+(\d{1,3}(?:[.,]\d{3})+)[ \t]*$/gim,backupSubtotal) &&
    printedAmount(/^[ \t]*(?:[a-z][ \t]+)?(?:grand[ \t]+)?total[ \t]*:?[ \t]+(\d{1,3}(?:[.,]\d{3})+)[ \t]*$/gim,backupTotal) &&
    printedAmount(/^[^\n]{0,24}\b(?:credit\s+car[d]?|debit\s+card|paid|tendered)[ \t]*:?[ \t]+(\d{1,3}(?:[.,]\d{3})+)[ \t]*$/gim,backupTotal) &&
    backupItems.length > 0 && backupItems.every(item => Number(item.amount)>0) &&
    backupItems.reduce((sum,item)=>sum+Number(item.amount),0) === Number(backupSubtotal);
  const taxBase = backupAudit.schemaValidated && backupConfidence >= 85 && backup.currency === "IDR" &&
    backupItems.length > 0 && backupItems.every(item => Number(item.amount) > 0) &&
    backupItems.reduce((sum,item) => sum + Number(item.amount),0) === Number(backupSubtotal) &&
    corroboratedTaxBase(optical,localPreview,Number(backupSubtotal),Number(backup.tax),Number(backupTotal),backupItems);
  // Some readers interpret a grouped integer as cents. Require a unique
  // printed subtotal, a separate tax and payable, and a matching basket.
  const groupedTax = asAmount(backup.tax);
  const taxRate = /^[ \t]*(?:[pf]ajak|pb[1i]|tax)[ \t]+\(?(\d{1,2})[%a]/im.exec(optical);
  // A reader can invent a second unit to make a basket balance, citing
  // only the subtotal as its source. Do not allocate that difference.
  // Keep the other labels editable and retain the original provider evidence.
  const unsupported = new Set<number>();
  const visualRows = backup.line_items;
  if (backupSubtotal && Array.isArray(visualRows) && visualRows.length === backupItems.length &&
      backupItems.every((item,i) => item.description === visualRows[i]?.description &&
        item.amount === asAmount(visualRows[i]?.amount))) {
    visualRows.forEach((row,i) => {
      const quote = asText(row.parser_evidence?.source_text)?.replace(/^["']|["']$/g,"");
      const recap = /^sub[ -]?total\s*:?\s*([\d.,]+)$/i.exec(quote ?? "");
      if (!recap || !(Number(row.confidence_score) < 60) || row.quantity != null || row.unit_price != null ||
          Number(row.amount) <= 0 || Number(row.amount) >= Number(backupSubtotal) ||
          !backupItems.some((item,j) => j !== i && item.description === row.description)) return;
      const value = /^\d{1,3}(?:[.,]\d{3})+$/.test(recap[1])
        ? Number(recap[1].replace(/[.,]/g,"")) : Number(recap[1].replace(/,/g,""));
      if (value === Number(backupSubtotal)) unsupported.add(i);
    });
  }
  // Provider confidence can fluctuate on identical bytes. Require the
  // printed extensions in order, including repeated prices, before using
  // the normal review threshold for a scale repair.
  const printedExtensionsMatch = () => {
    const body = optical.split(/^[ \t]*subtotal\b/im, 1)[0];
    const prices = [...body.matchAll(/[ \t](\d{1,3}(?:[.,]\d{3})*)[ \t]*$/gm)];
    const supported = backupItems.filter((_,i) => !unsupported.has(i));
    return supported.length > 0 && prices.length === supported.length && prices.every((match, index) =>
      Number(match[1].replace(/[.,]/g, "")) === Number(supported[index].amount));
  };
  const groupedPayable = backupAudit.schemaValidated && reportedCurrency==="IDR" && currency==="IDR" && localPreview.currency==="IDR" &&
    !localPreview.currencyWarning && !localPreview.total && backupConfidence>=75 && !!backupSubtotal && !!backupTotal &&
    !!groupedTax && Number(groupedTax)>0 && Math.round(Number(localPreview.subtotal)*100)===Number(backupSubtotal) &&
    Number(backupSubtotal)+Number(groupedTax)===Number(backupTotal) &&
    (optical.match(/^[ \t]*(?:[pf]ajak|pb[1i]|tax)\b/gim) ?? []).length===1 &&
    (!taxRate || Math.round(Number(backupSubtotal)*Number(taxRate[1])/100)===Number(groupedTax)) &&
    ![backup.discount,backup.service_charge,backup.tip,backup.rounding].some(Number) &&
    backupItems.length>0 && backupItems.every(i=>Number(i.amount)>0 && !isReceiptTenderLabel(i.description)) &&
    backupItems.reduce((sum,i)=>sum+Number(i.amount),0)===Number(backupSubtotal) &&
    !classifyUnsettledPurchaseDocument(optical) && !hasConflictingCashSettlement(optical) &&
    !/\b(?:void|refund|cancelled|unpaid|discount|service|tip|rounding)\b/i.test(optical) &&
    !/\b(?:cash|tunai|change(?![ \t]+to[ \t]+[a-z])|kembali|kembalian)\b/i.test(optical) &&
    printedExtensionsMatch() && (optical.match(/\btotal\b/gi)??[]).length===1 &&
    printedAmount(/^[ \t]*subtotal:?[ \t]+(\d{1,3}(?:[.,]\d{3})+)[ \t]*$/gim,backupSubtotal) &&
    printedAmount(/^[ \t]*(?:[pf]ajak|pb[1i]|tax)(?:[ \t]+\(?\d{1,2}[%a]\)?)?:?[ \t]+(\d{1,3}(?:[.,]\d{3})+)[ \t]*$/gim,groupedTax) &&
    printedAmount(/^[ \t]*(?:(?:i|take away|dine in|grand)[ \t]+)?total:?[ \t]+(\d{1,3}(?:[.,]\d{3})+)[ \t]*$/gim,backupTotal);
  const localSubtotal = groupedPayable || printedSummary || taxBase ? backupSubtotal : corroborated(localPreview.subtotal,backupSubtotal,
    /^[ \t]*sub[ \t]*total[ \t]*:?[ \t]*(\d{1,3}(?:[., ]\d{3})+)[ \t]*$/gim);
  const subtotal = localSubtotal ?? backupSubtotal;
  // A clipped last digit can turn a grouped payable into a decimal.
  // Require independent cash, change, subtotal, tax and purchase evidence.
  const correctedPayable = backupAudit.schemaValidated && backupConfidence >= 85 &&
    localPreview.currency === "IDR" && !localPreview.currencyWarning && localPreview.total && backupTotal &&
    backupSubtotal && localPreview.tax && localPreview.tax === asAmount(backup.tax) &&
    backupItems.reduce((sum, item) => sum + Number(item.amount), 0) === Number(backupSubtotal) &&
    Number(backupSubtotal) + Number(localPreview.tax) === Number(backupTotal) &&
    confirmsClippedPayable(optical, Number(localPreview.total), Number(backupTotal),
      Number(backupSubtotal), Number(localPreview.tax));
  const localTotal = correctedPayable ? backupTotal : localPreview.total;
  const total = localTotal ?? backupTotal;
  const quotedFee = asAmount(backup.service_charge);
  const brokenFee = canCorrectScale && supportedRows && quotedFee &&
    (optical.match(/\bservi(?:ce)?\s+charge\b/gi) ?? []).length===1 &&
    printedAmount(/^[ \t]*servi(?:ce)?[ \t]+charge[ \t]+(?:\d{1,2}%?[ \t]*:[ \t]*)?(\d{1,3}[.,][ \t]+[.,]\d{3})[ \t]*$/gim,quotedFee);
  // A register can print the fee percentage and a grouped amount in
  // separate columns. Only restore a clipped final group when both
  // percentages independently reproduce the entire printed settlement.
  const chargeRows = [...optical.matchAll(/^[ \t]*ser(?:vi|ui)(?:ce)?[ \t]+charge[ \t]+(\d{1,2})%?[ \t]+(\d{1,3})[ \t]+(\d{3})[ \t]*$/gim)];
  const taxRows = [...optical.matchAll(/^[ \t]*(?:pajak(?:[ \t]+rest)?|tax)[ \t]+(\d{1,2})%?[ \t]+(\d{1,3}(?:[.,]\d{3})+)[ \t]*$/gim)];
  const feeRow = chargeRows[0], taxRow = taxRows[0];
  const gross = Number(backupSubtotal) + Number(quotedFee);
  const restoredFee = canCorrectScale && backupConfidence >= 85 && chargeRows.length === 1 &&
    taxRows.length === 1 && feeRow.index! < taxRow.index! && taxRow.index! < totals[0].index! &&
    subtotal === backupSubtotal && Number(localPreview.serviceCharge) === Number(feeRow[3]) &&
    Number(feeRow[2] + feeRow[3]) === Number(quotedFee) &&
    Math.round(Number(subtotal) * Number(feeRow[1]) / 100) === Number(quotedFee) &&
    Number(taxRow[2].replace(/[.,]/g, "")) === Number(backup.tax) &&
    Math.round(gross * Number(taxRow[1]) / 100) === Number(backup.tax) &&
    gross + Number(backup.tax) === Number(backupTotal) &&
    !classifyUnsettledPurchaseDocument(optical) && !hasConflictingCashSettlement(optical) &&
    !/\b(?:void|refund|cancelled|unpaid|discount|tip)\b/i.test(optical);
  const proposedService = brokenFee || restoredFee ? quotedFee : corroborated(localPreview.serviceCharge,asAmount(backup.service_charge),
    /^[ \t]*(?:servi(?:ce)?[ \t]+charge|svc)\b[^\n]*?[ \t](\d{1,3}(?:[., ]\d{3})+)[ \t]*$/gim) ?? asAmount(backup.service_charge);
  const proposedTax = localPreview.tax ?? asAmount(backup.tax);
  const swapped = !!(backupAudit.schemaValidated && !localPreview.serviceCharge && !localPreview.tax &&
    subtotal && proposedService && proposedTax && proposedService!==proposedTax &&
    Number(proposedService)>0 && Number(proposedTax)>0 &&
    reversedCharges(localPreview.receiptText,currency,subtotal,proposedService,proposedTax));
  const serviceCharge = swapped ? proposedTax : proposedService;
  const tax = swapped ? proposedService : proposedTax;
  const tip = localPreview.tip ?? asAmount(backup.tip);
  const discount = localPreview.discount ?? asAmount(backup.discount);
  const printedRounding = [...optical.matchAll(/^[ \t]*(?:pembulatan|rounding)[ \t]*:?[ \t]*([1-9]\d{0,2})[ \t]*$/gim)];
  const rounding = localPreview.rounding ?? (printedRounding.length===1 ? asAmount(printedRounding[0][1]) : null);
  const summary = {
    currency, subtotal: parseAmountValue(subtotal), total: parseAmountValue(total),
    service_charge: parseAmountValue(serviceCharge), tax: parseAmountValue(tax),
    tip: parseAmountValue(tip), discount: parseAmountValue(discount), rounding: parseAmountValue(rounding),
  };
  const conflictingAmounts = Boolean((localTotal && backupTotal && localTotal !== backupTotal) ||
    (localSubtotal && backupSubtotal && localSubtotal !== backupSubtotal));
  const conflictingCurrency = Boolean(reportedCurrency && localPreview.currencyMentions.length && reportedCurrency !== currency);
  const mergedDate = () => localPreview.billDate ?? (
    backup.transaction_date && hasOnlyAmbiguousNumericDates(readReceiptOpticalLayout(localPreview.receiptText ?? ""))
      ? null : asReceiptDate(backup.transaction_date)
  );
  const backupParser = {
    model: asText(backupAudit.model),
    promptVersion: asText(backupAudit.promptVersion),
    confidence: Math.round(backupConfidence) || null,
    schemaValidated: typeof backupAudit.schemaValidated === "boolean" ? backupAudit.schemaValidated : null,
    reason: asText(backupAudit.reason),
  };
  if (
    backupAudit.schemaValidated &&
    backupConfidence >= 75 &&
    reportedCurrency === currency &&
    !localPreview.currencyWarning &&
    !localPreview.total &&
    localPreview.subtotal === backupSubtotal &&
    !localPreview.discount &&
    !localPreview.tip &&
    !localPreview.serviceCharge &&
    !rounding &&
    !asAmount(backup.tip) &&
    !asAmount(backup.service_charge) &&
    !localPreview.participants.length &&
    !localPreview.splitAllocations.length &&
    !backupAllocations.length &&
    !backupItems.some((i) => isReceiptTenderLabel(i.description))
  ) {
    const repeated = repeatedPayable(
      discountText,
      backupItems,
      backupSubtotal,
      asAmount(backup.tax),
      backupTotal,
      asAmount(backup.discount),
    );
    if (repeated && (!localPreview.tax || localPreview.tax === repeated.tax)) {
      return {
        ...localPreview,
        ...repeated,
        billDate: localPreview.billDate ?? singlePrintedPurchaseDate(discountText) ?? mergedDate(),
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(45, localPreview.confidence),
        backupParser: {
          ...backupParser,
          reason:
            "Two printed amounts due agree with the priced rows, subtotal and tax. Review the savings footer.",
        },
      };
    }
  }
  if (
    backupAudit.schemaValidated &&
    (backupConfidence >= 90 ||
      (backupConfidence >= 85 && !backupAllocations.length && asAmount(backup.tip) &&
        /^gratuity[.:]? +\$?\d+\.\d\d$/im.test(discountText))) &&
    currency === "USD" &&
    (!reportedCurrency || reportedCurrency === currency) &&
    !localPreview.currencyWarning &&
    (!localPreview.total || localPreview.total === backupTotal) &&
    !rounding &&
    !localPreview.participants.length &&
    !localPreview.splitAllocations.length &&
    !backupItems.some((item) => isReceiptTenderLabel(item.description))
  ) {
    if (
      backupConfidence >= 90 &&
      !conflictingAmounts &&
      !discount &&
      !tip &&
      !serviceCharge &&
      !backupAllocations.length &&
      !localPreview.reviewOnlyItems?.length
    ) {
      const register = combinedRegisterTax(
        discountText,
        backupItems,
        backupSubtotal,
        asAmount(backup.tax),
        backupTotal,
        localPreview.tax,
      );
      if (register)
        return {
          ...localPreview,
          ...register,
          requiresReview: true,
          itemAmountsNeedReview: true,
          confidence: Math.min(45, localPreview.confidence),
          backupParser: {
            ...backupParser,
            reason:
              "Printed tax rows sum to the combined tax. The product codes, prices and total reconcile.",
          },
        };
    }
    const adjusted = adjustedBasket(discountText, backupItems, {
      total: backupTotal,
      subtotal: backupSubtotal,
      tax: asAmount(backup.tax),
      tip: asAmount(backup.tip),
      serviceCharge: asAmount(backup.service_charge),
      discount: asAmount(backup.discount),
    });
    if (
      adjusted &&
      (!localPreview.tax || localPreview.tax === adjusted.tax) &&
      (!localPreview.tip || localPreview.tip === adjusted.tip) &&
      (!localPreview.discount || localPreview.discount === adjusted.discount) &&
      (!localPreview.serviceCharge ||
        localPreview.serviceCharge === adjusted.serviceCharge)
    ) {
      return {
        ...localPreview,
        ...adjusted,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(45, localPreview.confidence),
        backupParser,
      };
    }
  }

  // A single Italian payable with no separate charges can establish the
  // basket. Treat the regional currency as a suggestion, never printed proof.
  if (
    backupAudit.schemaValidated &&
    backupConfidence >= 90 &&
    reportedCurrency === "EUR" &&
    localPreview.currencySource === "user_default" &&
    !localPreview.currencyWarning &&
    !localPreview.total &&
    !serviceCharge &&
    !tip &&
    !discount &&
    !rounding &&
    !tax &&
    backupTotal &&
    !localPreview.participants.length &&
    !localPreview.splitAllocations.length &&
    Array.isArray(backup.line_items) &&
    backupItems.length === backup.line_items.length &&
    /\bristorante\b/i.test(discountText) &&
    /\bcoperti\b/i.test(discountText) &&
    !/\b(?:sconto|rimborso|acconto|annullato|subtotale)\b/i.test(discountText)
  ) {
    const totals = [...discountText.matchAll(/^totale +([\d]+\.\d\d)$/gim)];
    const rows = [
      ...discountText
        .slice(0, totals[0]?.index)
        .matchAll(/^(.+?) +(\d+\.\d\d)$/gm),
    ];
    const key = (s: string) =>
      s
        .toLowerCase()
        .replace(/^\d+ +/, "")
        .replace(/[^a-z0-9]/g, "");
    if (
      totals.length === 1 &&
      totals[0][1] === backupTotal &&
      rows.length === backupItems.length &&
      backupItems.length > 1 &&
      backupItems.every(
        (v, i) =>
          Number(v.amount) > 0 &&
          rows[i][2] === v.amount &&
          key(v.description).length > 2 &&
          key(rows[i][1]) === key(v.description),
      ) &&
      backupItems.reduce((a, v) => a + Math.round(Number(v.amount) * 100), 0) ===
        Math.round(Number(backupTotal) * 100)
    ) {
      const name = asText(backup.merchant_raw);
      const header = discountText.split("\n").slice(0, 2).join(" ").trim();
      return {
        ...localPreview,
        items: backupItems,
        total: backupTotal,
        subtotal: backupTotal,
        merchantName:
          name && key(name) === key(header) ? name : localPreview.merchantName,
        billDate:
          localPreview.billDate ??
          (singlePrintedPurchaseDate(discountText) ===
          asReceiptDate(backup.transaction_date)
            ? asReceiptDate(backup.transaction_date)
            : null),
        currencyWarning:
          localPreview.currency === "EUR"
            ? null
            : "This receipt appears to be in euros. Check the currency.",
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(45, localPreview.confidence),
        backupParser,
      };
    }
  }
  // A card authorization may precede a handwritten tip and final charge.
  // Never infer a tip from a difference or a suggested percentage.
  const signed =
    /^total +\$?(\d+\.\d\d)\ncredit card auth +\$?\1\n[^\n]{1,40}\n\$?(\d+\.\d\d)\ntip\ntotal +\$?(\d+\.\d\d)$/im.exec(
      discountText,
    );
  if (
    signed &&
    backupAudit.schemaValidated &&
    backupConfidence >= 90 &&
    currency === "USD" &&
    (!reportedCurrency || reportedCurrency === currency) &&
    !localPreview.currencyWarning &&
    !localPreview.total &&
    !serviceCharge &&
    !discount &&
    !rounding &&
    backupSubtotal &&
    tax &&
    !localPreview.participants.length &&
    !localPreview.splitAllocations.length &&
    backupTotal === signed[1] &&
    asAmount(backup.tip) === signed[2] &&
    Number(signed[2]) > 0 &&
    Math.round(Number(signed[1]) * 100) + Math.round(Number(signed[2]) * 100) ===
      Math.round(Number(signed[3]) * 100) &&
    (discountText.match(/^total +/gim) ?? []).length === 2 &&
    verifiedTaxBasket(
      discountText.slice(0, signed.index) + "Total " + signed[1],
      backupItems,
      signed[1],
      tax,
      backupSubtotal,
    )
  ) {
    const name = asText(backup.merchant_raw);
    return {
      ...localPreview,
      merchantName:
        name && discountText.split("\n").slice(0, 8).includes(name)
          ? name
          : localPreview.merchantName,
      billDate:
        localPreview.billDate ??
        (singlePrintedPurchaseDate(discountText) ===
        asReceiptDate(backup.transaction_date)
          ? asReceiptDate(backup.transaction_date)
          : null),
      subtotal: backupSubtotal,
      tax,
      tip: signed[2],
      total: signed[3],
      items: backupItems,
      requiresReview: true,
      itemAmountsNeedReview: true,
      confidence: Math.min(45, localPreview.confidence),
      backupParser,
    };
  }
  const suggestedOnly =
    !localPreview.tip &&
    !!tip &&
    /^(?:sugg|egg|eg)ested tip *\(\d+%\)/im.test(discountText) &&
    discountText.split(/^(?:sugg|egg|eg)ested tip/im)[0].match(/^total\b/im) &&
    !/^(?:tip|gratuity)\b/im.test(discountText);
  // Some counters print only a time and an amount due, without tax.
  // Require an exact ordered set of priced rows and no other money fields.
  if (
    backupAudit.schemaValidated &&
    backupConfidence >= 90 &&
    currency === "USD" &&
    (!reportedCurrency || reportedCurrency === currency) &&
    !localPreview.currencyWarning &&
    !localPreview.total &&
    !tax &&
    !tip &&
    !serviceCharge &&
    !discount &&
    !rounding &&
    !localPreview.participants.length &&
    !localPreview.splitAllocations.length &&
    backupTotal &&
    (!backupSubtotal || backupSubtotal === backupTotal) &&
    Array.isArray(backup.line_items) &&
    backupItems.length === backup.line_items.length &&
    !classifyUnsettledPurchaseDocument(discountText) &&
    !/\b(?:refund|void|tax|discount|tip|deposit|change|balance|total|partial)\b/i.test(
      discountText,
    )
  ) {
    const rows = [...discountText.matchAll(/^(.+?) +\$?(\d+\.\d\d)$/gm)];
    const due = rows.pop();
    if (
      due &&
      /^(?:\d{1,2}:\d{2}[ap]m +)?amount due:?$/i.test(due[1]) &&
      due[2] === backupTotal &&
      rows.length === backupItems.length &&
      rows.length >= 2 &&
      rows.every(
        (row, i) =>
          row[2] === backupItems[i].amount &&
          Number(row[2]) > 0 &&
          !isReceiptTenderLabel(row[1]) &&
          row[1].replace(/^1 +/, "").toLowerCase() ===
            backupItems[i].description.toLowerCase(),
      ) &&
      rows.reduce((sum, row) => sum + Math.round(Number(row[2]) * 100), 0) ===
        Math.round(Number(backupTotal) * 100)
    ) {
      return {
        ...localPreview,
        items: backupItems,
        subtotal: backupTotal,
        total: backupTotal,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(45, localPreview.confidence),
        backupParser,
      };
    }
  }
  const printedTax = asAmount(backup.tax);
  if (
    backupAudit.schemaValidated &&
    backupConfidence >= 85 &&
    currency === "USD" &&
    (!reportedCurrency || reportedCurrency === currency) &&
    !localPreview.currencyWarning &&
    !serviceCharge &&
    (!tip || suggestedOnly) &&
    !rounding &&
    !discount &&
    backupTotal &&
    printedTax &&
    (!localPreview.total || localPreview.total === backupTotal) &&
    (!localPreview.tax || localPreview.tax === printedTax) &&
    !localPreview.participants.length &&
    !localPreview.splitAllocations.length &&
    Array.isArray(backup.line_items) &&
    backupItems.length === backup.line_items.length &&
    !backupItems.some((item) => isReceiptTenderLabel(item.description)) &&
    (!localPreview.total ||
      localPreview.items.reduce(
        (a, i) => a + Math.round(Number(i.amount) * 100),
        0,
      ) !==
        Math.round(Number(backupTotal) * 100) -
          Math.round(Number(printedTax) * 100))
  ) {
    const base = verifiedTaxBasket(
      discountText,
      backupItems,
      backupTotal,
      printedTax,
      backupSubtotal,
    );
    if (base)
      return {
        ...localPreview,
        items: backupItems,
        subtotal: base,
        tip: null,
        tax: printedTax,
        total: backupTotal,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(45, localPreview.confidence),
        backupParser,
      };
  }
  // Food and beverage totals are separate summaries, not additional purchases.
  // Require the nonzero department, tax, payable, tender and each item price.
  if (
    backupAudit.schemaValidated &&
    (backupConfidence >= 90 || (backupConfidence >= 85 && /^paid +cash *$/im.test(discountText))) &&
    currency === "USD" &&
    (!reportedCurrency || reportedCurrency === currency) &&
    !localPreview.currencyWarning &&
    !serviceCharge &&
    !tip &&
    !rounding &&
    !discount &&
    backupSubtotal &&
    backupTotal &&
    localPreview.total === backupTotal &&
    !localPreview.participants.length &&
    !localPreview.splitAllocations.length &&
    Array.isArray(backup.line_items) &&
    backup.line_items.length === backupItems.length &&
    !classifyUnsettledPurchaseDocument(discountText) &&
    !hasConflictingCashSettlement(discountText)
  ) {
    const levy = asAmount(backup.tax);
    if (
      levy &&
      matchesDepartmentCheck(
        discountText,
        backupItems,
        backupSubtotal,
        levy,
        backupTotal,
      )
    ) {
      return {
        ...localPreview,
        items: backupItems,
        subtotal: backupSubtotal,
        tax: levy,
        total: backupTotal,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(45, localPreview.confidence),
        backupParser,
      };
    }
  }
  if (backupAudit.schemaValidated && backupConfidence >= 85 && currency === "USD" &&
      (!reportedCurrency || reportedCurrency === currency) && !localPreview.currencyWarning &&
      !localPreview.total && !serviceCharge && !tip && !discount && !rounding &&
      backupSubtotal && backupTotal && tax && asAmount(backup.tax) === tax &&
      Array.isArray(backup.line_items) && backupItems.length === backup.line_items.length &&
      !backupItems.some(item => isReceiptTenderLabel(item.description)) &&
      !classifyUnsettledPurchaseDocument(discountText) &&
      corroboratesCashFooter(discountText, backupItems, backupSubtotal, tax, backupTotal)) {
    // OCR can fold telephone and register numbers into the inferred subtotal.
    // Use the independently balanced basket for review only.
    return {
      ...localPreview, subtotal: backupSubtotal, tax, total: backupTotal, items: backupItems,
      billDate: localPreview.billDate ?? (singlePrintedPurchaseDate(discountText) === asReceiptDate(backup.transaction_date)
        ? asReceiptDate(backup.transaction_date) : null),
      requiresReview: true, itemAmountsNeedReview: true, backupParser,
      confidence: Math.min(45, localPreview.confidence),
    };
  }
  if (
    backupAudit.schemaValidated &&
    backupConfidence >= 85 &&
    localPreview.currency === "USD" &&
    reportedCurrency === "USD" &&
    !localPreview.currencyWarning &&
    backupTotal &&
    backupSubtotal &&
    Array.isArray(backup.line_items) &&
    backupItems.length === backup.line_items.length &&
    !backupAllocations.length &&
    ![tip, discount, rounding].some(Number) &&
    (!Number(serviceCharge) || serviceCharge === asAmount(backup.service_charge)) &&
    (!localTotal ||
      localTotal === backupTotal ||
      localTotal === asAmount(backup.tax)) &&
    (!localTotal ||
      localTotal !== backupTotal ||
      localPreview.itemAmountsNeedReview ||
      !localPreview.items.length)
  ) {
    const text =
      readLocalReceiptOcrText(localPreview.receiptText) ??
      localPreview.receiptText;
    const printedTax = asAmount(backup.tax);
    if (
      printedTax &&
      !classifyUnsettledPurchaseDocument(text) &&
      !hasConflictingCashSettlement(text) &&
      backupItems.every(
        (item) =>
          !isReceiptTenderLabel(item.description) &&
          (item.quantity == null || item.quantity > 0) &&
          (!item.unitPrice ||
            item.quantity == null ||
            Math.round(item.quantity * Number(item.unitPrice) * 100) ===
              Math.round(Number(item.amount) * 100)),
      ) &&
      corroboratesTaxTable(
        text,
        backupItems,
        backupSubtotal,
        printedTax,
        backupTotal,
        serviceCharge,
      )
    ) {
      const name = asText(backup.merchant_raw);
      const printedName =
        name &&
        text
          .split(/\r?\n/)
          .slice(0, 8)
          .some((line) => line.trim().toLowerCase() === name.toLowerCase());
      return {
        ...localPreview,
        merchantName: printedName ? name : localPreview.merchantName,
        billDate: mergedDate(),
        paymentMethod: localPreview.paymentMethod ?? backupPaymentMethod,
        receiptAccountMatch: localPreview.receiptAccountMatch ?? normalizedAccountMatch,
        receiptPayerName: localPreview.receiptPayerName ?? asText(backup.buyer_name),
        subtotal: Number(serviceCharge) ? (Number(backupSubtotal)-Number(serviceCharge)).toFixed(2) : backupSubtotal,
        serviceCharge,
        tax: printedTax,
        total: backupTotal,
        items: backupItems,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(45, localPreview.confidence),
        backupParser: {
          ...backupParser,
          reason:
            "Printed prices, items, subtotal and tax agree. Review the receipt before splitting.",
        },
      };
    }
  }
  const settlement = backupAudit.schemaValidated && !conflictingCurrency &&
    ![localPreview.tax,localPreview.serviceCharge,localPreview.discount,localPreview.tip,localPreview.rounding].some(Number) &&
    localPreview.currency==="IDR" && !localPreview.currencyWarning &&
    !localPreview.total && !localPreview.items.length && !localPreview.participants.length &&
    (!backup.currency || /^(?:IDR|Rp\.?)$/i.test(String(backup.currency))) &&
    !classifyUnsettledPurchaseDocument(discountText) ? rupiahCashConflict(discountText,backup) : null;
  if (settlement) {
    const {due,items,tax}=settlement;
    return {...localPreview,total:due.toFixed(2),items,subtotal:items.length?(due-tax).toFixed(2):null,
      tax:tax?tax.toFixed(2):null,confidence:Math.min(45,localPreview.confidence),
      itemAmountsNeedReview:true,requiresReview:true,backupParser:{...backupParser,
        reason:"Printed payable matches cash minus change. Check the conflicting visual read before splitting."}};
  }
  // A disputed subtotal blocks allocation, but need not erase an independently
  // printed peso payable. Require a unique labelled line, explicit peso evidence,
  // agreement to the cent and no conflicting settlement or currency.
  if (backupAudit.schemaValidated && !conflictingCurrency && currency === "PHP" &&
      (!reportedCurrency || reportedCurrency === currency) && !localPreview.currencyWarning &&
      !localPreview.total && backupTotal && Number(backupTotal)>0 && backupConfidence>=75 &&
      (conflictingAmounts || !receiptSummaryReconciles(summary))) {
    const text = readLocalReceiptOcrText(localPreview.receiptText) ?? localPreview.receiptText;
    const labelled = text.split(/\r?\n/).map(line=>line.trim()).filter(line=>
      /^(?:grand\s*total|total|amount due|net payable)\b/i.test(line));
    const payable = labelled.length===1 &&
      /^(?:grand\s*total|total(?: amount)?|amount due|net payable)\s*:?\s*(?:PHP|₱)\s*(\d+|\d{1,3}(?:,\d{3})+)\.([0-9]{2})$/i.exec(labelled[0]);
    if (payable && Number(payable[1].replace(/,/g,"")+"."+payable[2])===Number(backupTotal) &&
        !localPreview.currencyMentions.some(code=>code!=="PHP") &&
        !classifyUnsettledPurchaseDocument(text) && !hasConflictingCashSettlement(text) &&
        !/\b(?:void|refund|cancelled|unpaid|balance due|USD|EUR|SGD|HKD)\b/i.test(text)) {
      return {...localPreview,total:backupTotal,confidence:Math.min(45,localPreview.confidence),
        itemAmountsNeedReview:true,requiresReview:true,backupParser:{...backupParser,
          reason:"Printed payable agrees with the visual read. Review the conflicting breakdown before splitting."}};
    }
  }
  // Keep a separately corroborated payable editable even when the
  // provider misreads a fee. Never promote the disputed breakdown.
  if (backupAudit.schemaValidated && !conflictingCurrency && !conflictingAmounts &&
      !printedSummary && !receiptSummaryReconciles(summary) && !localPreview.total && currency === "IDR" &&
      backupTotal && Number(backupTotal) > 0 && backupConfidence >= 70) {
    const text = readLocalReceiptOcrText(localPreview.receiptText) ?? localPreview.receiptText;
    // "Total items 3 Total qty 4" is a count, never a competing
    // payable. Keep any ambiguous or amount-bearing second total.
    const countOnly = /^\s*total\s+(?:ite[mn]s?|qty|quantity)\s*:?\s*\d{1,4}(?:\s+total\s+(?:qty|quantity)\s*:?\s*\d{1,4})?\s*$/i;
    const totals = text.split(/\r?\n/).filter(row =>
      /^\s*(?:\d+\s+)?(?:grand\s*total|total|tl|amount due)\b/i.test(row) && !countOnly.test(row));
    const printed = totals.length === 1 && /^\s*(?:\d+\s+)?(?:grand\s*total|total)\s*:?\s*(?:Rp\.?\s*)?(\d{1,3}(?:[.,]\d{3})+)\s*$/i.exec(totals[0]);
    if (printed && Number(printed[1].replace(/[.,]/g,"")) === Number(backupTotal) &&
        !localPreview.currencyWarning && !classifyUnsettledPurchaseDocument(text) &&
        !hasConflictingCashSettlement(text) && !/\b(?:void|refund|cancelled|balance due)\b/i.test(text)) {
      return {...localPreview,total:backupTotal,confidence:Math.min(45,localPreview.confidence),
        itemAmountsNeedReview:true,requiresReview:true,backupParser};
    }
  }
  if (!backupAudit.schemaValidated || conflictingCurrency || conflictingAmounts || !receiptSummaryReconciles(summary)) {
    const fallback = rejectedReference || rejectedSizes ? originalPreview : localPreview;
    return { ...fallback, requiresReview: true, backupParser };
  }
  const localText = readLocalReceiptOcrText(localPreview.receiptText) ?? localPreview.receiptText;
  // A nonempty array can consist entirely of unpriced OCR fragments.
  // Let a complete reconciled read replace those or a partial purchase sum.
  const localRows = localPreview.items.map(item => ({
    amount:parseAmountValue(item.amount), quantity:item.quantity ?? null, unit_price:parseAmountValue(item.unitPrice ?? null),
  }));
  // A receipt can print only a payable. Compare each basket independently
  // against that payable, including fees and either inclusive or added tax.
  // Never fabricate a subtotal on the returned preview.
  const localSum = localRows.reduce((n,row)=>n+Math.round((row.amount ?? 0)*100),0);
  const missingSubtotalMismatch = summary.subtotal===null && summary.total!==null &&
    localRows.length>0 && !receiptSummaryReconciles({...summary,subtotal:localSum/100});
  const incomplete = !!taxBase || missingSubtotalMismatch || !!printedSummary || localRows.some(row=>row.amount===null) ||
    (summary.subtotal!==null && receiptReconciliationIssues(summary,localRows).length>0);
  const needsItems = !localPreview.items.length || incomplete || localPreview.items.some(i=>isReceiptTenderLabel(i.description)) ||
    (localPreview.itemAmountsNeedReview && !matchesPrintedCashTable(localText, localPreview)) || issues.some(issue =>
    issue.startsWith("Receipt line item") || /suspicious line items|item count/.test(issue));
  const candidateItems = backupItems.map(item => ({
    amount: parseAmountValue(item.amount), quantity: item.quantity, unit_price: parseAmountValue(item.unitPrice),
  }));
  // With only a payable and no printed subtotal, require the items to
  // account for the payable. Never combine incompatible receipt readings.
  const itemSum = backupItems.reduce((sum, item) => sum + Math.round(Number(item.amount) * 100), 0);
  const matchesPayable = summary.total !== null && receiptSummaryReconciles({
    ...summary, subtotal: itemSum / 100,
  });
  const completeItems = Array.isArray(backup.line_items) && backupItems.length === backup.line_items.filter(row => row?.amount != null).length &&
    backupItems.every(item => !isReceiptTenderLabel(item.description) && !/^(?:grand total|subtotal|total due|total)$/i.test(item.description));
  // A partially obscured header may lower document confidence. Retain
  // individually legible rows for review only when the payable also agrees.
  const purchaseWitness = currency === "IDR" && !localPreview.currencyWarning &&
    !localPreview.items.length && matchesPayable && (
      (backupItems.length===1 && corroboratesSinglePurchase(localText,backupItems[0],total)) ||
      corroboratesPurchaseRows(localText,backupItems,total));
  // An independently printed subtotal and payable can support a single
  // uncertain purchase for review. Require distinct, unique summary rows.
  const summaryWitness = currency === "IDR" && !localPreview.currencyWarning &&
    backupItems.length === 1 && matchesPayable && backupSubtotal && backupTotal &&
    itemSum === Number(backupSubtotal)*100 && totals.length === 1 &&
    Number(totals[0][1].replace(/[., ]/g,"")) === Number(backupTotal) &&
    (optical.match(/\bsub\s*total\b/gi) ?? []).length === 1 &&
    printedAmount(/^[ \t]*sub[ \t]*total[ \t]*:?[ \t]+(\d{1,3}(?:[.,]\d{3})+)[ \t]*$/gim,backupSubtotal) &&
    !classifyUnsettledPurchaseDocument(optical) && !hasConflictingCashSettlement(optical) &&
    !/\b(?:void|refund|cancelled|unpaid)\b/i.test(optical);
  const strongRows = backupConfidence >= 60 && matchesPayable && Array.isArray(backup.line_items) &&
    backup.line_items.every(row => {
      const score = asNumber(row?.confidence_score);
      return score !== null && score >= 85 && score <= 100;
    });
  const stock = currency === "IDR" && /qty\s*:/i.test(localText) ? stockCodeRegister(localText) : null;
  const coded = currency === "IDR" && /gross total/i.test(localText) ? pricedCodeRegister(localText) : null;
  const checkedStock = stock ?? coded?.table;
  const verifiedStock = checkedStock && checkedStock.total === localPreview.total &&
    checkedStock.items.length === localPreview.items.length && checkedStock.items.every((item,i) =>
      item.description === localPreview.items[i].description && item.amount === localPreview.items[i].amount);
  const useBackupItems = !verifiedStock && !matchesExactCashExtension(localText, localPreview) && !matchesExtendedRegister(localText,localPreview) && !matchesCountedTaxTable(localText,localPreview) && completeItems && needsItems && (backupConfidence >= 75 || strongRows || (backupConfidence>=60 && (purchaseWitness || summaryWitness || (!!checked && matchesPayable)))) &&
    backupItems.length > 0 && (subtotal !== null || matchesPayable) &&
    !receiptReconciliationIssues(summary, candidateItems).length;

  // Repair a narrow class of OCR substitutions only when the second
  // reader agrees on the entire price sequence and quotes the word.
  const descriptions = localPreview.items;
  const canRepair = !useBackupItems && completeItems && matchesPayable &&
    backupConfidence >= 85 && backupTotal === localTotal && !!localTotal &&
    descriptions.length === backupItems.length &&
    descriptions.every((item,i)=>item.amount===backupItems[i].amount);
  // A register may include the count in the product label. Move it to
  // quantity only when the visual row quotes that exact prefix and the
  // independent quantity × unit price accounts for the printed extension.
  const countedRows = !useBackupItems && completeItems && matchesPayable && !!backupTotal &&
    backupConfidence >= 85 && descriptions.length === backupItems.length &&
    descriptions.every((item,i)=>item.amount===backupItems[i].amount);
  let movedCount = false;
  const selectedItems = useBackupItems ? backupItems : !canRepair && !countedRows ? descriptions : descriptions.map((item,i)=>{
    const next=backupItems[i].description;
    const source=Array.isArray(backup.line_items) ? backup.line_items[i] : null;
    const quote=asText(source?.parser_evidence?.source_text);
    const score=asNumber(source?.confidence_score);
    const count=/^([1-9]\d?)\s+pcs?\.?\s+(.+)$/i.exec(item.description);
    const visual=backupItems[i];
    if (countedRows && count && quote?.includes(item.description) && score!==null && score>=85 && score<=100 &&
        count[2]===next && !/\b(?:pack|set|box|combo|bundle)\b/i.test(next) &&
        visual.quantity===Number(count[1]) && (!item.quantity || item.quantity===visual.quantity) &&
        visual.unitPrice && Number(visual.unitPrice)>0 &&
        Math.round(Number(visual.unitPrice)*100)*visual.quantity===Math.round(Number(item.amount)*100)) {
      movedCount=true;
      return {...item,description:next,quantity:visual.quantity,unitPrice:visual.unitPrice};
    }
    if (!canRepair || !quote?.includes(next) || score===null || score<85 || score>100 ||
        !/[a-z]{3}[01]/i.test(item.description) || /\d/.test(next) ||
        item.description.toLowerCase().replace(/1/g,"l").replace(/0/g,"o")!==next.toLowerCase()) return item;
    return {...item,description:next};
  });
  const labelledItems = currency === "IDR" && useBackupItems && selectedItems.length <= 100 && localText.length <= 20000
    ? selectedItems.map(item => {
        if (printedRestaurantTax(item.description,item.amount,subtotal,tax,total) &&
            selectedItems.filter(i=>/^(?:PB[- ]?1|tax)\b/i.test(i.description)).length===1 &&
            localText.split(/\r?\n/).some(row=>row.trim().startsWith(item.description+" ") &&
              Number(row.trim().slice(item.description.length).replace(/[.,]/g,""))===Number(tax)))
          return {...item,description:"Tax"};
        const description = nameAboveExtension(localText,item) ?? (selectedItems.length === 1 ? repeatedRegisterCount(localText,item,localPreview.items) : null) ??
          printedCountSuffix(localText,item,localPreview.items) ??
          printedExtensionLabel(localText, item) ?? quantityOnlyLabel(localText,item) ??
          printedVariantLabel(localText,item,localPreview.items);
        return description ? {...item, description} : item;
      })
    : selectedItems;
  // A second reader sometimes emits the name as an unpriced row.
  // Use it only for a single extra OCR letter with matching code, price
  // and row order. Keep the correction editable and flagged for review.
  let items = coded && verifiedStock ? [...labelledItems] : labelledItems;
  if (verifiedStock && coded && backupConfidence >= 85 && Array.isArray(visualRows) &&
      visualRows.length === items.length * 2) {
    items.forEach((item,index) => {
      const price = visualRows[index*2], name = visualRows[index*2+1];
      const label = asText(name?.description);
      if (!label || name.amount != null || price?.description !== coded.codes[index] ||
          asAmount(price.amount) !== item.amount || label.length < 12 ||
          label.length+1 !== item.description.length) return;
      for (let i=0;i<item.description.length;i++) {
        if (/[a-z]/i.test(item.description[i]) && item.description.slice(0,i)+item.description.slice(i+1)===label) {
          items[index] = {...item,description:label};
          break;
        }
      }
    });
  }
  // A final wrapped product can look like a second, unpriced purchase.
  // Require the independent transcript to put that exact continuation
  // between the priced row and a reconciled subtotal. Never add a charge.
  if (backupAudit.schemaValidated && backupConfidence >= 80 && total && subtotal &&
      Array.isArray(visualRows) && items.length && visualRows.length === items.length + 1 &&
      items.every((item, i) => Number(item.amount) > 0 &&
        visualRows[i]?.description === item.description && asAmount(visualRows[i]?.amount) === item.amount) &&
      items.reduce((sum, item) => sum + Math.round(Number(item.amount)*100), 0) === Math.round(Number(subtotal)*100)) {
    const tail = visualRows[items.length];
    const suffix = asText(tail?.description);
    const last = items[items.length-1];
    if (suffix && Number(tail.confidence_score) >= 70 && tail.amount == null &&
        tail.quantity == null && tail.unit_price == null && tail.parser_evidence?.source_text === suffix &&
        /^[\p{L}][\p{L} '-]{3,39}$/u.test(suffix) &&
        !/\b(?:cash|card|payment|paid|tax|service|discount|free|change|tip|total|subtotal|balance|void|refund|thank|takeaway|dine|order|table|server|hot|cold|extra|note)\b/i.test(suffix) &&
        !items.some(item => item.description.includes(suffix))) {
      const rows = localText.split(/\r?\n/).map(row => row.trim()).filter(Boolean);
      const pos = rows.indexOf(suffix);
      const priced = /^(.*?)\s+1\s+(\d{1,3}(?:[.,]\d{3})+)$/.exec(rows[pos-1] ?? "");
      const base = /^sub\s*total\s*:?\s+(\d{1,3}(?:[.,]\d{3})+)$/i.exec(rows[pos+1] ?? "");
      if (pos > 0 && pos === rows.lastIndexOf(suffix) && priced && base &&
          last.quantity === 1 && priced[1] === last.description &&
          Number(priced[2].replace(/[.,]/g,"")) === Number(last.amount) &&
          Number(base[1].replace(/[.,]/g,"")) === Number(subtotal)) {
        items = items.slice();
        items[items.length-1] = {...last, description:last.description+" "+suffix};
      }
    }
  }
  if (currency === "IDR" && !useBackupItems && total && total === backupTotal &&
      Array.isArray(visualRows) && visualRows.length === items.length && items.length >= 2) {
    const rows = visualRows;
    items = items.map((item, index) => {
      const row = rows[index];
      if (!row || Number(row.amount) !== Number(item.amount) ||
          !(Number(row.confidence_score) >= 85 && Number(row.confidence_score) <= 100)) return item;
      const label = quotedStockLabel(item.description, item.amount,
        asText(row.description) ?? "", asText(row.parser_evidence?.source_text) ?? "");
      return label ? {...item, description: label} : item;
    });
  }
  const labelRepaired = items.some((item, index) => item !== selectedItems[index]);
  const registerName = currency==="IDR" ? registerProduct(localText,asText(backup.merchant_raw),items) : null;
  const product = items.length === 1 && items[0].amount === total
    ? registerName ?? joinedReceiptWord(items[0].description, total, currency, readReceiptOpticalEvidence(localPreview.receiptText)) ??
      printedProductBelowCode(localText, items[0].description, total)
    : null;
  const isPurchase = (name: string | null) => {
    if (isPricedItemTitle(name,items)) return true;
    if (name && items.some(item=>item.description.trim().toLowerCase()===name.trim().toLowerCase())) {
      const lines=localText.split(/\r?\n/);
      if ([...stockLabelIndexes(lines)].some(i=>lines[i].trim().toLowerCase()===name.trim().toLowerCase())) return true;
    }
    if (!name || !taxBase) return false;
    const label = name.trim().toLowerCase();
    return items.some(item => label === (item.quantity ?? 1) + " " + item.description.toLowerCase() &&
      localText.split(/\r?\n/).some(line => {
        const printed = line.trim().toLowerCase();
        return printed.startsWith(label + " ") && /^[\d.,]+$/.test(printed.slice(label.length).trim());
      }));
  };
  const localName = isPurchase(localPreview.merchantName) ? null : localPreview.merchantName;
  const headerName = asText(backup.merchant_raw);
  const printedInsteadOfUrl = localName && /^(?:https?:\/\/|www\.)/i.test(localName) &&
    headerName && !/^(?:https?:\/\/|www\.)/i.test(headerName) &&
    localText.split(/\r?\n/).slice(0,5).find(line=>line.trim().toLowerCase()===headerName.toLowerCase())?.trim();
  const candidateName = printedInsteadOfUrl || (localName && !localMerchantLooksWeak && !/^this document\b|[~_=|]{2,}/i.test(localName)
    ? localName : asText(backup.merchant_clean) ?? headerName ?? localName);
  // Preserve disputed visual rows as evidence for the owner's editor only.
  // Require ordered optical labels and a separately printed payable. Never
  // allocate the difference or include the candidates in reconciled items.
  const retained = useBackupItems && unsupported.size ? items.flatMap((item,i) =>
    unsupported.has(i) || !item.amount ? [] : [{description:item.description,amount:item.amount}]) : undefined;
  const reviewOnlyItems = retained ?? (!items.length && backupAudit.schemaValidated && backupConfidence>=75 &&
    completeItems && backupItems.length>=2 && backupItems.length<=100 && total && total===backupTotal &&
    !matchesPayable && !conflictingCurrency && !localPreview.currencyWarning && currency==="IDR" &&
    !classifyUnsettledPurchaseDocument(localText) && !hasConflictingCashSettlement(localText)
    ? disputedPrintedRows(localText,total,backupItems) : undefined);
  const needsAmountReview = rejectedReference || rejectedSizes || !!checked || groupedPayable || !!reviewOnlyItems || !!printedDiscount || swapped || movedCount || (missingSubtotalMismatch && useBackupItems) || taxBase || labelRepaired || product || changedPayable || restoredFee || correctedPayable || printedSummary || (canCorrectScale && backupConfidence<85) || (useBackupItems && backupConfidence < 75);
  // Grouped prices can be mistaken for decimals in the default currency.
  // Keep the editable suggestion, but require review before posting it.
  const disputedDefault = localPreview.currencySource === "user_default" &&
    !backupCurrency && reportedCurrency === "IDR" && currency !== reportedCurrency &&
    backupConfidence >= 85 &&
    /\btotal\s*:?\s*\d{1,3}(?:[,.] *\d{3})+\b/i.test(
      readLocalReceiptOcrText(localPreview.receiptText) ?? localPreview.receiptText,
    );
  return {
    ...localPreview,
    receiptType,
    merchantName: (registerName && product===registerName && candidateName===registerName) || isPurchase(candidateName) ? null : candidateName,
    billDate: mergedDate(),
    documentNumber: localPreview.documentNumber ?? asText(backup.document_number),
    invoiceNumber: localPreview.invoiceNumber ?? asText(backup.invoice_number),
    bookingReference: localPreview.bookingReference ?? asText(backup.booking_reference),
    currency,
    currencySource: backupCurrency && !localPreview.currencyMentions.length ? undefined : localPreview.currencySource,
    currencyWarning: disputedDefault
      ? `Check the currency. The receipt may use IDR instead of ${currency}.`
      : backupCurrency && !localPreview.currencyMentions.length ? null : localPreview.currencyWarning,
    currencyMentions: localPreview.currencyMentions.length > 0
      ? localPreview.currencyMentions
      : backupCurrency
        ? [backupCurrency]
        : localPreview.currencyMentions,
    paymentMethod: localPreview.paymentMethod ?? backupPaymentMethod,
    receiptPayerName: localPreview.receiptPayerName ?? asText(backup.buyer_name),
    receiptAccountMatch: localPreview.receiptAccountMatch ?? normalizedAccountMatch,
    subtotal,
    serviceCharge,
    tax,
    tip,
    discount,
    rounding,
    total,
    ...(reviewOnlyItems ? {reviewOnlyItems} : {}),
    ...(printedDiscount && useBackupItems ? {discountParts:printedDiscount.parts} : {}),
    items: retained ? [] : product ? [{ ...items[0], description: product }] : items,
    participants: localPreview.participants.length > 0 ? localPreview.participants : backupAllocations.map((allocation) => allocation.participantName),
    splitAllocations: localPreview.splitAllocations.length > 0 ? localPreview.splitAllocations : backupAllocations,
    confidence: needsAmountReview || disputedDefault
      ? Math.min(45, localPreview.confidence)
      : Math.min(89, Math.max(localPreview.confidence, Math.round(backupConfidence))),
    ...(needsAmountReview ? {itemAmountsNeedReview:true} : {}),
    requiresReview: true,
    backupParser,
  };
};

function corroboratesSinglePurchase(
  text: string,
  item: { description: string; amount: string },
  total: string | null,
) {
  if (!total || item.amount !== total || !/\p{L}/u.test(item.description)) return false;
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (rows.length !== 3) return false;
  const matches = (m: RegExpExecArray | null) => !!m && Number(m[1].replace(/[., ]/g, "")) === Number(total);
  const row = /^(.+?)\s+[·]?([0-9]{1,3}(?:[., ]\d{3})+)$/.exec(rows[0]);
  return (
    !!row &&
    row[1].toLowerCase() === item.description.trim().toLowerCase() &&
    Number(row[2].replace(/[., ]/g, "")) === Number(total) &&
    matches(/^(?:tl|total)\s+[·]?(\d{1,3}(?:[., ]\d{3})+)$/i.exec(rows[1])) &&
    matches(/^cash\s+[·]?(\d{1,3}(?:[., ]\d{3})+)$/i.exec(rows[2]))
  );
}

function confirmsClippedPayable(text: string, local: number, due: number, subtotal: number, tax: number) {
  if (
    local <= 0 ||
    local * 1000 !== due ||
    /\b(?:refund|void|discount|unpaid|cancelled|deposit|balance due)\b/i.test(text)
  )
    return false;
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const tail = rows.slice(-5);
  if (tail.length !== 5 || rows.slice(0, -5).some((s) => /\b(?:total|cash|change|tunai|kembali)\b/i.test(s)))
    return false;
  const amount = (line: string, label: RegExp) => {
    const rest = line.replace(label, "");
    return rest !== line && /^\d{1,3}(?:[.,]\d{3})+$/.test(rest) ? Number(rest.replace(/[.,]/g, "")) : NaN;
  };
  const printed = /^grand\s+total\s+(\d{1,3}[.,]\d{2})$/i.exec(tail[2]);
  const cash = amount(tail[3], /^(?:cash|tuna[it])\s+/i);
  const change = amount(tail[4], /^(?:change|kem[be]al[i1]?)\s+/i);
  return (
    !!printed &&
    Number(printed[1].replace(",", ".")) === local &&
    amount(tail[0], /^(?:sub\s*total|tota)\s+/i) === subtotal &&
    amount(tail[1], /^tax\s+(?:[\d.,]+\s*%\s+)?/i) === tax &&
    cash - change === due
  );
}

function corroboratesPurchaseRows(
  text: string,
  items: { description: string; amount: string; quantity?: number | null }[],
  total: string | null,
) {
  if (!total || items.length < 2 || /\b(?:void|refund|discount|cancelled|return|unpaid)\b/i.test(text))
    return false;
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const totals = rows.filter((s) => /^(?:tl|total|grand total)\b/i.test(s));
  const printed = totals.length === 1 && /\s(\d{1,3}(?:[.,]\d{3})+)$/.exec(totals[0]);
  if (!printed || Number(printed[1].replace(/[.,]/g, "")) !== Number(total)) return false;
  const start = rows.indexOf(totals[0]) - items.length;
  if (start < 0 || rows.slice(0, start).some((s) => /\d[.,]\d{3}/.test(s))) return false;
  return items.every((item, i) => {
    const row = /^([1-9]\d?)\s+(.+?)\s+[-·]?\s*(\d{1,3}(?:[.,]\d{3})+)$/.exec(rows[start + i]);
    return (
      !!row &&
      Number(row[1]) === (item.quantity ?? 1) &&
      row[2].toLowerCase() === item.description.trim().toLowerCase() &&
      Number(row[3].replace(/[.,]/g, "")) === Number(item.amount)
    );
  });
}

// Some retail registers print the SKU in the price row and the readable
// product on the following line. Keep the original code in optical evidence.
export function printedProductBelowCode(text: string, code: string, total: string | null) {
  if (!total || !/^(?=.*[A-Z])(?=.*\d{3})[A-Z0-9-]{6,24}$/i.test(code)) return null;
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const hits = lines.flatMap((line, i) => (line.split(/\s+/)[0] === code ? [i] : []));
  if (hits.length !== 1) return null;
  const index = hits[0];
  const prices = lines[index].split(/\s+/).slice(1);
  if (
    !prices.length ||
    prices.length > 2 ||
    prices.some((v) => !/^\d+(?:\.\d{2})?$/.test(v) || Number(v) !== Number(total))
  )
    return null;
  let next = index + 1;
  if (/^[A-Z]{0,4}\d{5,}$/i.test(lines[next] ?? "")) next++;
  const label = lines[next] ?? "";
  if (
    !/^\p{L}[\p{L}\d ,.'()/-]{2,79}$/u.test(label) ||
    !/\p{L}{2} +\p{L}{2}/u.test(label) ||
    /\b(?:cash|card|payment|address|phone|serial|invoice|total|discount|tax|change|thank|member|customer|cashier|store)\b/i.test(
      label,
    )
  )
    return null;
  const summary = /^(?:gross|net|grand|sub)?\s*total\s+(\d+(?:\.\d{2})?)$/i.exec(lines[next + 1] ?? "");
  return summary && Number(summary[1]) === Number(total) ? label : null;
}

// Some receipt layouts return early after reconciling totals. Apply the same
// header checks to those paths, without replacing an existing purchase date.
export const mergeReceiptBackup: typeof mergeBackupFields = (
  local,
  backup,
  account,
  audit,
) => {
  const checked = audit.schemaValidated ? reconcileRepeatedUnitPrices(local, backup) : backup;
  let p = mergeBackupFields(local, checked, account, audit);
  if (checked !== backup) p = {...p, requiresReview:true, itemAmountsNeedReview:true, confidence:Math.min(45,p.confidence)};
  if (!audit.schemaValidated || (p.backupParser?.confidence ?? 0) < 85)
    return p;
  const text = readLocalReceiptOcrText(local.receiptText) ?? local.receiptText;
  if (!classifyUnsettledPurchaseDocument(text) && !hasConflictingCashSettlement(text) &&
      !hasConflictingReceiptTotalReading(readReceiptOpticalEvidence(local.receiptText)) &&
      !/^(?:void|refund|cancelled|unpaid|return)\b/im.test(text) &&
      (!local.total || local.total === p.total) && !p.reviewOnlyItems?.length) {
    const included = inclusiveCashProof(p, text, backup);
    if (included) return included;
    const table = rateTableWithCharges(p, text);
    const visualItems = backup.line_items;
    if (table && Number(table.total) === backup.total && Number(table.tax) === backup.tax &&
        Number(table.serviceCharge) === backup.service_charge && Array.isArray(visualItems) &&
        table.items.length === visualItems.length &&
        table.items.every((item, index) => {
          const row = visualItems[index];
          return row && item.description.toLowerCase() === String(row.description).trim().toLowerCase() &&
            Number(item.amount) === row.amount && Number(item.quantity) === row.quantity;
        })) {
      const currency = asText(backup.currency) || readPrintedReceiptCurrency(text)?.currency;
      if (currency && table.currency !== currency) return p;
      const location = !currency && !table.currencyMentions?.length ? inferReceiptLocationCurrency(text) : null;
      if (location) return {...table, currency: location.currency, currencySource: "receipt_location"};
      // If the scan has no currency or location evidence, keep the amount
      // editable and ask for confirmation before allocating the bill.
      return currency || table.currencySource === "receipt_location" ? table : {
        ...table, currencyWarning: table.currencyWarning || "Check the receipt currency.",
      };
    }
    const measured = printedMeterCharge(p, text.split(/\r?\n/), backup);
    if (measured) return measured;
  }
  const printed = asText(backup.merchant_raw);
  // Only repair an incomplete basket. Preserve any already balanced interpretation.
  const visualTotal = asAmount(backup.total);
  const settledSum =
    p.items.reduce(
      (sum, item) => sum + Math.round(Number(item.amount) * 100),
      0,
    ) +
    Math.round(Number(p.tax) * 100) +
    Math.round(Number(p.serviceCharge) * 100);
  if (
    (!p.total ||
      !p.items.length ||
      settledSum !== Math.round(Number(p.total) * 100)) &&
    !p.currencyWarning &&
    (backup.currency === p.currency ||
      (backup.currency === "RM" && p.currency === "MYR")) &&
    (!p.total || p.total === visualTotal) &&
    (!local.total || local.total === visualTotal) &&
    !p.reviewOnlyItems?.length &&
    !p.participants.length &&
    !p.splitAllocations.length &&
    !(
      Array.isArray(backup.split_allocations) && backup.split_allocations.length
    ) &&
    !p.tip &&
    (!p.serviceCharge || p.serviceCharge === asAmount(backup.service_charge)) &&
    !p.discount &&
    !p.rounding &&
    !(Number(backup.rounding) || Number(backup.tip)) &&
    !Number(backup.discount) &&
    Array.isArray(backup.line_items) &&
    backup.line_items.length <= 120 &&
    p.backupParser &&
    !hasConflictingReceiptTotalReading(
      readReceiptOpticalEvidence(local.receiptText),
    )
  ) {
    // Unpriced options are safe to skip only with an explicit modifier
    // marker. A missing purchase amount invalidates the entire recovery.
    const modifiers = new Set(
      text
        .split(/\r?\n/)
        .filter((row) => /^\d+ +>/.test(row))
        .map((row) =>
          row
            .replace(/^\d+ +>/, "")
            .trim()
            .toLowerCase()
            .replace(/0/g, "o"),
        ),
    );
    const candidates = [];
    let complete = true;
    for (const item of backup.line_items) {
      if (!item || typeof item !== "object") {
        complete = false;
        break;
      }
      const v = item as Record<string, unknown>;
      const description = asText(v.description);
      if (
        description &&
        v.amount == null &&
        modifiers.has(description.toLowerCase().replace(/0/g, "o"))
      )
        continue;
      const amount = asAmount(v.amount);
      if (
        !description ||
        !amount ||
        Number(amount) < 0 ||
        isReceiptTenderLabel(description) ||
        (Array.isArray(v.participant_allocations) &&
          v.participant_allocations.length)
      ) {
        complete = false;
        break;
      }
      const quantity = asNumber(v.quantity);
      const unitPrice = asAmount(v.unit_price);
      // Keep a witnessed extension even when the visual reader also
      // copied it into the unit column. The raw read stays in the audit.
      const inconsistent =
        quantity != null &&
        unitPrice != null &&
        Math.round(quantity * Number(unitPrice) * 100) !==
          Math.round(Number(amount) * 100);
      candidates.push({
        description,
        amount,
        quantity,
        unitPrice: inconsistent ? null : unitPrice,
      });
    }
    const amounts = [
      asAmount(backup.subtotal),
      asAmount(backup.tax),
      visualTotal,
    ] as const;
    const service = Number(backup.service_charge)
      ? asAmount(backup.service_charge)
      : null;
    const ordinary =
      complete && !Number(backup.service_charge)
        ? (witnessedPriceColumn(text, candidates, ...amounts, true) ??
          singleGuestRecap(text, candidates, ...amounts) ??
          (p.currency === "EUR" && !p.tax
            ? includedVatRecap(text, candidates, ...amounts)
            : null) ??
          (p.tax === amounts[1]
            ? cashMenuPurchase(text, candidates, ...amounts)
            : null))
        : null;
    const column =
      ordinary ??
      (complete && (!Number(backup.service_charge) || service)
        ? taxIncludedBasket(text, candidates, ...amounts, service)
        : null);
    if (column)
      p = {
        ...p,
        ...column,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(45, p.confidence),
        backupParser: {
          ...p.backupParser,
          reason:
            "The printed prices, tax and total agree with the visual read. Check the item descriptions.",
        },
      };
  }
  // Receipts often start with a survey invitation, or a stacked logo
  // followed by a branch number. Do not promote staff or terminal metadata.
  const metadata = (name: string) =>
    isReceiptPromotionOrHeading(name) ||
    /^(?:(?:manager|cashier|served by|your server)\s*[:#-]?\s+\S|register\s+#?\d|receipt no\b|get free\b|approved\s*[-:]\s*purchase\b)/i.test(
      name,
    );
  const current = p.merchantName?.trim() ?? "";
  if (printed && /[a-z]{3}/i.test(printed) && !metadata(printed)) {
    const heading = text
      .split(/\r?\n/)
      .slice(0, 24)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    // A survey or heading can outrank a two-line logo. Require the
    // entire proposed name in the header, allowing common OCR glyph swaps.
    const glyph = (v: string) =>
      v
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "")
        .replace(/[1il]/g, "l")
        .replace(/0/g, "o");
    // Require a complete name in the first few printed rows. Some logos
    // are stacked or their two lines arrive in reverse reading order.
    const top = heading.slice(0, 5);
    const full = glyph(printed);
    const sameHeader =
      full.length >= 5 &&
      top.some((line, i) => {
        const next = top[i + 1] ?? "";
        const after = top[i + 2] ?? "";
        return (
          [line, line + next, next + line, line + next + after].some(
            (v) => glyph(v) === full,
          ) ||
          (/^\d$/.test(next) && glyph(line + after) === full)
        );
      });
    const fragment = glyph(current).length >= 4 && full.includes(glyph(current));
    const bodyOnly =
      text.toLowerCase().includes(current.toLowerCase()) &&
      !top.includes(current.toLowerCase());
    const candidate = printed.toLowerCase();
    const footerName =
      !current &&
      /^complete sub total\b/im.test(text) &&
      text
        .split(/\r?\n/)
        .some(
          (row, i, rows) =>
            row.trim().toLowerCase() === candidate &&
            /^thank you[!.]*$/i.test(rows[i - 2]?.trim() ?? "") &&
            /^amount due\b/im.test(text) &&
            candidate.split(/ +/).length >= 2,
        );
    const thanks = text
      .split(/\r?\n/)
      .filter((_, i, lines) => i < 4 || i >= lines.length - 8)
      .some((row) => {
        const match =
          /^thank you for (?:choosing|visiting|dining at) +(.+?)[!.]*$/i.exec(
            row.trim(),
          );
        return match && glyph(match[1]) === glyph(printed);
      });
    const loyalty =
      current.toLowerCase() === candidate + " loyalty program" &&
      text.toLowerCase().includes(current.toLowerCase());
    const slogan = top.some((line, i) => {
      const next = heading[i + 1] ?? "";
      return (
        line === candidate &&
        /^(?:save (?:money|more)|live better|everyday low prices|thank you for shopping)\b/.test(
          next,
        ) &&
        glyph(line + next) === glyph(current)
      );
    });
    // Keep a branch explicitly read by the phone when the visual read
    // stopped at the first line of a two-line branch heading.
    const branch = local.merchantName?.trim();
    if (
      branch &&
      current.toLowerCase() === candidate &&
      top.some((line, i) => {
        const next = heading[i + 1] ?? "";
        return (
          line === candidate &&
          /^[a-z ]{3,45}\b(?:station|branch|mall|plaza|airport|campus)$/.test(
            next,
          ) &&
          glyph(line + next) === glyph(branch)
        );
      })
    ) {
      p = {
        ...p,
        merchantName: branch,
        requiresReview: true,
        confidence: Math.min(45, p.confidence),
      };
    }
    // At airports the venue may precede the outlet or follow a noisy
    // first reading. Require a repeated outlet name in the printed header.
    const repeatedOutlet =
      /\bairport\b/i.test(current) &&
      full.length >= 7 &&
      heading.slice(5, 14).includes(candidate) &&
      top.some((line) => {
        const v = glyph(line);
        return (
          v.length === full.length &&
          [...v].filter((ch, i) => ch !== full[i]).length <= 1
        );
      });
    // A trading name may be printed twice, once with its branch suffix.
    const brand = candidate.split(/ +[-–] +/)[0];
    const namedBranch =
      brand !== candidate &&
      glyph(brand).length >= 4 &&
      top.includes(brand) &&
      top.includes(candidate) &&
      top.some((line) => glyph(line) === glyph(current)) &&
      !candidate.includes(current.toLowerCase());
    // A closing staff signature can outrank a slightly damaged logo.
    // Require the same printed store number in both independent headers.
    const visualQuote = (backup.parser_evidence as { source_text?: unknown } | null)
      ?.source_text;
    const quotedBranch =
      typeof visualQuote === "string" &&
      /^(.+?) +#(\d{3,})$/i.exec(visualQuote.split(/\r?\n/)[0].trim());
    const numberedOutlet =
      bodyOnly &&
      full.length >= 8 &&
      quotedBranch &&
      glyph(quotedBranch[1]) === full &&
      top.some((line) => {
        const m = /^(.+?) +#(\d+)$/.exec(line);
        if (!m || m[2] !== quotedBranch[2]) return false;
        const word = glyph(m[1]);
        return (
          word.length === full.length &&
          [...word].filter((c, i) => c !== full[i]).length <= 1
        );
      });
    const proposedName = heading.includes(candidate)
      ? printed
      : printed.replace(/ +#\d+$/, "");
    const cleanName = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (
      cleanName(proposedName) !== cleanName(current) &&
      !/[a-z][01](?:[a-z]|\b)/i.test(proposedName) &&
      (footerName ||
        thanks ||
        loyalty ||
        slogan ||
        repeatedOutlet ||
        namedBranch ||
        numberedOutlet ||
        (candidate !== current.toLowerCase() &&
          sameHeader &&
          (metadata(current) || fragment || bodyOnly || !current)))
    ) {
      p = {
        ...p,
        merchantName: proposedName,
        requiresReview: true,
        confidence: Math.min(45, p.confidence),
      };
    }
    const at = heading.indexOf(current.toLowerCase());
    const exact = heading.indexOf(candidate);
    const looksLikeItem =
      !!current &&
      Array.isArray(backup.line_items) &&
      backup.line_items.some(
        (item) =>
          item &&
          typeof item === "object" &&
          asText((item as Record<string, unknown>).description)?.toLowerCase() ===
            current.toLowerCase(),
      );
    const isBranch = /#[li\d]*\d\b/i.test(current);
    const words = candidate.split(/\s+/);
    const stacked =
      words.length === 2 &&
      words.every((w) => /^[a-z]{5,}$/.test(w)) &&
      ((heading[0] === words[0] &&
        (heading[1]?.slice(1) === words[1] ||
          heading.slice(1, 3).includes(words[1]))) ||
        (isBranch &&
          heading[0] === words[0].slice(1) &&
          heading[1] === words[1]));
    if (
      (exact >= 0 &&
        ((metadata(current) && (at >= 0 || exact < 5)) ||
          (looksLikeItem && exact < 5))) ||
      (stacked &&
        (metadata(current) || isBranch || current.toLowerCase() === heading[1]))
    ) {
      p = {
        ...p,
        merchantName: printed,
        requiresReview: true,
        confidence: Math.min(45, p.confidence),
      };
    }
  }
  // A disputed basket need not erase an independently printed payable.
  // Keep all candidate lines untouched and require review before sharing.
  if (
    p.receiptType === "restaurant_receipt" &&
    !hasConflictingCashSettlement(text) &&
    !p.total &&
    !local.total &&
    local.subtotal &&
    local.tax &&
    p.subtotal === local.subtotal &&
    p.tax === local.tax &&
    asAmount(backup.subtotal) === local.subtotal &&
    asAmount(backup.tax) === local.tax &&
    backup.currency === p.currency &&
    !p.currencyWarning &&
    !p.tip &&
    !p.serviceCharge &&
    !p.rounding &&
    !p.participants.length &&
    !p.splitAllocations.length &&
    !/\b(?:refund|void|partial|deposit|unpaid|balance forward|gratuity|tip)\b/i.test(
      text,
    ) &&
    !classifyUnsettledPurchaseDocument(text)
  ) {
    const due = asAmount(backup.total);
    const readings = [
      ...text.matchAll(
        /^\s*(?:\d{1,2}:\d\d\s*[ap]m\s+)?\** *(?:grand +)?total(?: +due)? *:? *\$? *(\d+\.\d\d) *$/gim,
      ),
    ];
    if (
      due &&
      readings.length === 1 &&
      readings[0][1] === due &&
      Number(due) > 0 &&
      Math.round(Number(local.subtotal) * 100) +
        Math.round(Number(local.tax) * 100) ===
        Math.round(Number(due) * 100) &&
      !hasConflictingReceiptTotalReading(
        readReceiptOpticalEvidence(local.receiptText),
      ) &&
      p.backupParser
    ) {
      p = {
        ...p,
        total: due,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(45, p.confidence),
        backupParser: {
          ...p.backupParser,
          reason:
            "Printed total, subtotal and tax agree across reads. Check the item breakdown before splitting.",
        },
      };
    }
  }
  if (
    !p.total &&
    !local.total &&
    !p.currencyWarning &&
    p.currency === backup.currency &&
    p.backupParser &&
    !p.participants.length &&
    !p.splitAllocations.length &&
    !p.discount &&
    !p.rounding &&
    !Number(backup.discount) &&
    !Number(backup.rounding) &&
    !hasConflictingReceiptTotalReading(
      readReceiptOpticalEvidence(local.receiptText),
    )
  ) {
    const total = printedPayableForReview(
      text,
      asAmount(backup.subtotal),
      asAmount(backup.tax),
      visualTotal,
      asAmount(backup.tip),
      asAmount(backup.service_charge),
    );
    if (total)
      p = {
        ...p,
        total,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(45, p.confidence),
        backupParser: {
          ...p.backupParser,
          reason:
            "The printed payable agrees with the receipt summary. Review the items before splitting.",
        },
      };
  }
  if (!p.total) return p;
  // Separate register inventory IDs from names only for a repeated
  // column of distinct long numeric codes. Keep the original OCR untouched.
  const codes = p.items.map((i) =>
    /^(\d{6,14}) +([a-z0-9].*)$/i.exec(i.description),
  );
  const inventory = new Set(codes.flatMap((m) => (m ? [m[1]] : []))).size >= 3;
  let changed = false;
  const renamed = p.items.map((item, index) => {
    // Some readers append the unit and count columns to the title.
    // Strip them only under the matching header, with a complete printed
    // row and exact extension. Keep pack sizes inside the product name.
    const columns = /^(.+?) +([$£€])(\d+\.\d\d) +(\d{1,4})$/.exec(item.description);
    if (
      columns &&
      item.amount &&
      /^ *(?:product +)?price +qty +total *$/im.test(text) &&
      Number(columns[4]) > 0 &&
      Number(columns[4]) * Math.round(Number(columns[3]) * 100) ===
        Math.round(Number(item.amount) * 100) &&
      (item.quantity == null || item.quantity === Number(columns[4])) &&
      (item.unitPrice == null || Number(item.unitPrice) === Number(columns[3])) &&
      text
        .split(/\r?\n/)
        .some(
          (row) => row.trim() === item.description + " " + columns[2] + item.amount,
        )
    ) {
      changed = true;
      return {
        ...item,
        description: columns[1],
        quantity: Number(columns[4]),
        unitPrice: columns[3],
      };
    }
    const code = codes[index];
    const quantity = item.quantity;
    const prefix = /^(\d+) +([a-z].*)$/i.exec(item.description);
    const product = item.description
      .replace(/^\*+\s*(?:to go|dine in)\s*\*+\s*/i, "")
      .replace(/\s*\*+\s*(?:to go|dine in)\s*\*+$/i, "")
      .trim();
    const description =
      product && product !== item.description
        ? product
        : inventory && code && text.includes(code[1])
          ? code[2]
          : prefix &&
              quantity &&
              quantity > 1 &&
              Number(prefix[1]) === quantity &&
              item.unitPrice &&
              item.amount &&
              Math.round(Number(item.unitPrice) * 100) * quantity ===
                Math.round(Number(item.amount) * 100) &&
              !/^(?:oz|ml|kg|g|lb|pack|pcs?|piece|inch|liter|up)\b/i.test(
                prefix[2],
              ) &&
              text.split(/\r?\n/).some((row) => row.trim() === item.description)
            ? prefix[2]
            : item.description;
    if (description === item.description) return item;
    changed = true;
    return { ...item, description };
  });
  if (changed)
    p = {
      ...p,
      items: renamed,
      requiresReview: true,
      confidence: Math.min(45, p.confidence),
    };
  const header = text
    .split(/\r?\n/)
    .slice(0, 5)
    .map((s) => s.trim());
  const oldInBody =
    p.merchantName &&
    text
      .split(/\r?\n/)
      .slice(5)
      .some((s) => s.trim() === p.merchantName);
  const labelKey = (v: string) =>
    v
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .replace(/1/g, "l");
  const domain = /^(?:https?:\/\/)?(?:ww[wo]?\.)?([^./]+)\.[a-z]{2,}(?:\/|$)/i.exec(
    p.merchantName ?? "",
  );
  // Accept a brand in place of a URL only when the visual transcription
  // independently starts with that exact name and the domain adds only
  // a generic business type. Keep the suggestion under review.
  const quote = (backup.parser_evidence as { source_text?: unknown } | null)
    ?.source_text;
  const siteBrand =
    domain &&
    printed &&
    labelKey(printed).length >= 5 &&
    typeof quote === "string" &&
    labelKey(quote.trim().split(/\r?\n/)[0]) === labelKey(printed) &&
    ["restaurant", "cafe", "bakery", "hotel"].some(
      (kind) => labelKey(domain[1]) === labelKey(printed) + kind,
    );
  const nameMatchesSite =
    domain &&
    printed &&
    labelKey(domain[1]) === labelKey(printed) &&
    header.some(
      (line) =>
        labelKey(line) === labelKey(printed) ||
        line
          .toLowerCase()
          .replace(/[^a-z0-9]/g, "")
          .replace(/[1il]/g, "l") === labelKey(printed).replace(/[il]/g, "l"),
    );
  const nonMerchant =
    /^(?:suggested gratuity|restaurant hours|copy of receipt|thank you)$/i.test(
      p.merchantName ?? "",
    );
  const namedItem = p.items.some(
    (i) => labelKey(i.description) === labelKey(p.merchantName ?? ""),
  );
  // A stacked logo can be read as just its last line, or place a short
  // article after the brand. Require both reads to supply the entire name.
  const stackedName =
    printed &&
    header.includes(p.merchantName ?? "") &&
    ((/^(?:el|la|le|the)$/i.test(header[1] ?? "") &&
      labelKey(header[1] + header[0]) === labelKey(printed)) ||
      (/^[a-z ]+$/i.test(header[0] ?? "") &&
        /^[a-z ]+$/i.test(header[1] ?? "") &&
        /^(?:3|&) +[a-z ]+$/i.test(header[2] ?? "") &&
        printed.includes("&") &&
        labelKey(header.slice(0, 3).join("").replace(/3/, "&")) ===
          labelKey(printed)));
  const merchantName =
    printed &&
    (stackedName ||
      (namedItem && header.includes(printed)) ||
      nameMatchesSite ||
      siteBrand ||
      (nonMerchant &&
        header.some(
          (line) =>
            line === printed ||
            line.toLowerCase() === printed.toLowerCase() + " we deliver",
        )) ||
      (labelKey(header.slice(0, 2).join(" ")) === labelKey(printed) &&
        header.includes(p.merchantName ?? "")))
      ? printed
      : printed &&
          header.includes(printed) &&
          oldInBody &&
          !header.includes(p.merchantName ?? "") &&
          /\b(?:restaurant|cafe|market|grill|bakery|store|hotel)\b/i.test(
            printed,
          )
        ? printed
        : p.merchantName;
  const proposed = asReceiptDate(backup.transaction_date);
  const billDate =
    !p.billDate &&
    !local.billDate &&
    proposed &&
    p.currency === "USD" &&
    !p.currencyWarning &&
    suggestedUSPurchaseDate(text, true) === proposed
      ? proposed
      : p.billDate;
  if (merchantName === p.merchantName && billDate === p.billDate) return p;
  return {
    ...p,
    merchantName,
    billDate,
    requiresReview: true,
    confidence: Math.min(45, p.confidence),
  };
};

export function matchesDepartmentCheck(
  text: string,
  items: readonly { description: string; amount: string | null }[],
  subtotal: string,
  tax: string,
  total: string,
) {
  if (
    items.length < 2 ||
    /\b(?:void|refund|discount|tip|partial|deposit|service charge)\b/i.test(
      text,
    )
  )
    return false;
  const summary =
    /^food +sub(?:total|toial):? +(\d+\.\d\d)\nbev +subtotal:? +0\.00\nfood +tax:? +(\d+\.\d\d)\nbe[vy] +tax:? +0\.00\ntotal:? +(\d+\.\d\d)\nreceived:? +(\d+\.\d\d)\nchang[ae]\.?:? +0\.00$/im.exec(
      text,
    );
  if (!summary || (text.match(/^total\b/gim) ?? []).length !== 1) return false;
  const cents = (s: string) => Math.round(Number(s) * 100);
  if (
    summary[1] !== subtotal ||
    summary[2] !== tax ||
    summary[3] !== total ||
    summary[4] !== total ||
    cents(subtotal) + cents(tax) !== cents(total)
  )
    return false;
  const rows = [
    ...text.slice(0, summary.index).matchAll(/^(.+?) +(\d+\.\d\d)$/gm),
  ];
  const prefix = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z]/g, "")
      .slice(0, 5);
  return (
    rows.length === items.length &&
    items.reduce((a, b) => a + cents(b.amount ?? ""), 0) === cents(subtotal) &&
    items.every(
      (item, i) =>
        !!item.amount &&
        cents(item.amount) > 0 &&
        cents(item.amount) === cents(rows[i][2]) &&
        !isReceiptTenderLabel(item.description) &&
        prefix(item.description).length === 5 &&
        prefix(item.description) === prefix(rows[i][1]),
    )
  );
}
