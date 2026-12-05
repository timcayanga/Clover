import { hasOnlyAmbiguousNumericDates } from "./receipt-date-evidence";
import { matchesPrintedCashTable } from "./receipt-printed-table";
import { readLocalReceiptOcrText, readReceiptOpticalLayout } from "./local-receipt-ocr-envelope";
import { readPrintedReceiptCurrency } from "./receipt-currency-evidence";
import { receiptReconciliationIssues, receiptSummaryReconciles } from "./receipt-reconciliation";
import { assessReceiptPreviewQuality, normalizeCurrencyCode, parseAmountValue, type ReceiptPreviewResult } from "./split-bill";

const asText = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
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
function regionalBackup(local: ReceiptPreviewResult, raw: Record<string, unknown>) {
  const code = asText(raw.currency);
  const currency = /^rp\.?$/i.test(code ?? "") ? "IDR" : code;
  if (local.currency !== "IDR" || (currency && currency.toUpperCase() !== "IDR")) return raw;
  const text = readLocalReceiptOcrText(local.receiptText) ?? local.receiptText;
  const result: Record<string, unknown> = {...raw, currency};
  const grouped = (token: string) => Number(token.replace(/[., ]/g, ""));
  const printed = [...text.matchAll(/(?<![\d.,])\d{1,3}(?:[., ]\d{3})+(?![\d.,%])/g)]
    .map(match => grouped(match[0]));
  const total = asNumber(raw.total);
  const payable = [...text.matchAll(/^[ \t]*(?:\d+[ \t]+)?(?:grand\s*total|total|tl)\s*[:·]?\s*(?:Rp\.?\s*)?(\d{1,3}(?:[., ]\d{3})+)\s*$/gim)];
  if (total && payable.length === 1 && grouped(payable[0][1]) === total * 1000 && !printed.includes(total)) {
    let supported = true;
    const scale = (value: unknown) => {
      if (value == null || value === 0) return value;
      const corrected = Number(value) * 1000;
      if (!printed.includes(Math.abs(corrected))) supported = false;
      return corrected;
    };
    const scaled = {...result};
    for (const key of ["total","subtotal","tax","service_charge","tip","discount"]) scaled[key] = scale(raw[key]);
    scaled.line_items = Array.isArray(raw.line_items) ? raw.line_items.map(row => {
      const amount = scale(row?.amount);
      // A computed unit price need not appear separately when quantity × price is exact.
      const unit_price = row?.quantity && row?.unit_price != null && row.quantity * row.unit_price === row.amount
        ? row.unit_price * 1000 : scale(row?.unit_price);
      return {...row, amount, unit_price};
    }) : [];
    // Never keep a known scale conflict just because one of the other prices is missing.
    if (!supported) return {...result, total:null, subtotal:null, tax:null, service_charge:null,
      tip:null, discount:null, line_items:[]};
    Object.assign(result, scaled);
  }
  // Some tills print a grouped subtotal but the model reads only that
  // field in thousands. Require the printed total and every line to agree.
  const subtotal = asNumber(result.subtotal);
  if (subtotal && payable.length === 1 && grouped(payable[0][1]) === total &&
      total === subtotal * 1000 && Array.isArray(result.line_items) &&
      result.line_items.reduce((sum,row)=>sum+Number(row?.amount),0) === total) result.subtotal = total;
  // PB1/PBJT is a separately printed restaurant tax. Never infer it from a gap.
  const taxes = [...text.matchAll(/^\s*(?:PB1|PBJT|PPN|tax)\s+(?:\d+(?:[.,]\d+)?%\s+)?(\d{1,3}(?:[.,]\d{3})+)\s*$/gim)];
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
function printedNetPayable(local: ReceiptPreviewResult, backup: Record<string, unknown>) {
  if (local.currency !== "IDR" || backup.currency !== "IDR" || !local.total) return local;
  const text = readLocalReceiptOcrText(local.receiptText) ?? local.receiptText;
  const amounts = (label:string) => {
    const pattern = new RegExp("^[ \\t]*(?:" + label + ")[ \\t]*:?[ \\t]*(\\d{1,3}(?:[.,]\\d{3})*)[ \\t]*$", "gim");
    const rows = [...text.matchAll(pattern)];
    return rows.length === 1 ? Number(rows[0][1].replace(/[.,]/g,"")) : NaN;
  };
  const base = amounts("total"), tax = amounts("ppn"), net = amounts("netto");
  if (!(base > 0 && tax > 0 && base + tax === net && amounts("debit(?: [a-z]+)?") === net &&
      Number(local.total) === base && (!local.subtotal || Number(local.subtotal) === base) &&
      (!local.tax || Number(local.tax) === tax) && asNumber(backup.total) === net &&
      asNumber(backup.subtotal) === base && asNumber(backup.tax) === tax &&
      Array.isArray(backup.line_items) && backup.line_items.reduce((sum,row)=>sum+Number(row?.amount),0) === base)) return local;
  return {...local, subtotal:base.toFixed(2), tax:tax.toFixed(2), total:net.toFixed(2), requiresReview:true};
}

export const mergeReceiptBackup = (
  localPreview: ReceiptPreviewResult,
  backup: Record<string, unknown>,
  backupAccountMatch: unknown,
  backupAudit: { model?: string | null; promptVersion?: string | null; confidence?: number | null; schemaValidated?: boolean | null; reason?: string | null }
): ReceiptPreviewResult => {
  if (backupAudit.schemaValidated) {
    backup = regionalBackup(localPreview, backup);
    localPreview = printedNetPayable(localPreview, backup);
  }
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
  const currencyEvidence = quotedCurrency ? readPrintedReceiptCurrency(
    /^[A-Z]{3}$/.test(quotedCurrency) ? "Currency: " + quotedCurrency : quotedCurrency,
  ) : null;
  const backupCurrency = currencyEvidence?.kind === "printed" && currencyEvidence.currency === reportedCurrency
    ? reportedCurrency : null;

  const currency = localPreview.currencyMentions.length ? localPreview.currency : backupCurrency ?? localPreview.currency;
  const backupTotal = asAmount(backup.total);
  const backupSubtotal = asAmount(backup.subtotal);
  const subtotal = localPreview.subtotal ?? backupSubtotal;
  const total = localPreview.total ?? backupTotal;
  const serviceCharge = localPreview.serviceCharge ?? asAmount(backup.service_charge);
  const tax = localPreview.tax ?? asAmount(backup.tax);
  const tip = localPreview.tip ?? asAmount(backup.tip);
  const discount = localPreview.discount ?? asAmount(backup.discount);
  const summary = {
    currency, subtotal: parseAmountValue(subtotal), total: parseAmountValue(total),
    service_charge: parseAmountValue(serviceCharge), tax: parseAmountValue(tax),
    tip: parseAmountValue(tip), discount: parseAmountValue(discount), rounding: parseAmountValue(localPreview.rounding),
  };
  const conflictingAmounts = Boolean((localPreview.total && backupTotal && localPreview.total !== backupTotal) ||
    (localPreview.subtotal && backupSubtotal && localPreview.subtotal !== backupSubtotal));
  const conflictingCurrency = Boolean(reportedCurrency && localPreview.currencyMentions.length && reportedCurrency !== currency);
  const backupParser = {
    model: asText(backupAudit.model),
    promptVersion: asText(backupAudit.promptVersion),
    confidence: Math.round(backupConfidence) || null,
    schemaValidated: typeof backupAudit.schemaValidated === "boolean" ? backupAudit.schemaValidated : null,
    reason: asText(backupAudit.reason),
  };
  if (!backupAudit.schemaValidated || conflictingCurrency || conflictingAmounts || !receiptSummaryReconciles(summary)) {
    return { ...localPreview, requiresReview: true, backupParser };
  }
  const localText = readLocalReceiptOcrText(localPreview.receiptText) ?? localPreview.receiptText;
  const needsItems = !localPreview.items.length ||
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
    backupItems.every(item => !/^(?:g.?cash(?:[_ -].*)?|cash tendered|change|grand total|subtotal|total due|amount paid)$/i.test(item.description));
  // A partially obscured header may lower document confidence. Retain
  // individually legible rows for review only when the payable also agrees.
  const strongRows = backupConfidence >= 60 && matchesPayable && Array.isArray(backup.line_items) &&
    backup.line_items.every(row => {
      const score = asNumber(row?.confidence_score);
      return score !== null && score >= 85 && score <= 100;
    });
  const useBackupItems = completeItems && needsItems && (backupConfidence >= 75 || strongRows) &&
    backupItems.length > 0 && (subtotal !== null || matchesPayable) &&
    !receiptReconciliationIssues(summary, candidateItems).length;

  return {
    ...localPreview,
    receiptType,
    merchantName: localPreview.merchantName && !localMerchantLooksWeak && !/^this document\b|[~_=|]{2,}/i.test(localPreview.merchantName)
      ? localPreview.merchantName
      : asText(backup.merchant_clean) ?? asText(backup.merchant_raw) ?? localPreview.merchantName,
    billDate: localPreview.billDate ?? (
      backup.transaction_date && hasOnlyAmbiguousNumericDates(readReceiptOpticalLayout(localPreview.receiptText ?? ""))
        ? null : asReceiptDate(backup.transaction_date)
    ),
    documentNumber: localPreview.documentNumber ?? asText(backup.document_number),
    invoiceNumber: localPreview.invoiceNumber ?? asText(backup.invoice_number),
    bookingReference: localPreview.bookingReference ?? asText(backup.booking_reference),
    currency,
    currencySource: backupCurrency && !localPreview.currencyMentions.length ? undefined : localPreview.currencySource,
    currencyWarning: backupCurrency && !localPreview.currencyMentions.length ? null : localPreview.currencyWarning,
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
    total,
    items: useBackupItems ? backupItems : localPreview.items,
    participants: localPreview.participants.length > 0 ? localPreview.participants : backupAllocations.map((allocation) => allocation.participantName),
    splitAllocations: localPreview.splitAllocations.length > 0 ? localPreview.splitAllocations : backupAllocations,
    confidence: Math.min(89, Math.max(localPreview.confidence, Math.round(backupConfidence))),
    requiresReview: true,
    backupParser,
  };
};
