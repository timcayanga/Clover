import { serviceTable, repeatedServiceMerchant, serviceSummary, vatUnitRows } from "../../shared/receipt-service-table";
import { countedCashRegister, pesoSkuLines, pesoCashSettlement, printedRegisterExtensions, printedCashSale } from "../../shared/printed-register-extensions";
import { paidPesoInvoice, pesoStoreHeading, pesoTransitFare, pesoRetailSummary, countedPesoColumns, repeatedCompanyHeading, printedPieceBasket, matchPieceBasket } from "../../shared/ph-receipt-sections";
import { settledRideSummary } from "../../shared/receipt-payment-summary";
import { readReceiptSections } from "./receipt-section-read";
import { corroboratedHeadingWord, stackedLogoSuggestion } from "./receipt-merchant-heading";
import { corroboratedCashierDate, recoverLabeledDate } from "./receipt-date-evidence";
import {recoverWordRows, layoutSuggestion, excludeIdentifierItems} from "./receipt-layout";
import {recoverBalancedSequence} from "./receipt-balanced-sequence";
import { recoverRegister, registerDetail } from "./receipt-shifted-prices";
import {secondaryPrint,beverageView} from './receipt-secondary-print';
import {reconcileExtensions} from "./receipt-extension-consensus";
import {productColumn} from "./receipt-product-column";
import {guestColumn} from "./receipt-guest-column";
import {contextualLabels,tenderEvidence,shiftedInvoice,counterDate,cashMenu} from "./receipt-context-repair";
import { anchoredTable, excludeHeaderCharges } from "./receipt-anchored-table";
import {counterSummary,stockSpelling} from "./receipt-counter-summary";
import {checkedLayout} from "./receipt-checked-layout";
import { tradingHeading, sectionTable, countedInclusiveCash, merchantDomain } from "./receipt-section-table";
import {registerProof, offsetPriceColumn, datedGuestCheck} from "./receipt-register-proof";
import {reconcileDescriptionColumn,reconcileBadges} from "./receipt-description-column";
import { joinBrokenWords, recoverDetail, reviewOpticalTable } from "./receipt-optical-recovery";
import { countedSale, printedInvoiceSuggestion, sizeSaleForReview } from "./receipt-counted-sale";
import { exactCounterTax } from "./receipt-counter-tax";
import { extendedCash, singlePack, alternatingFiscal, cashWithModifiers, inclusiveStockRows, registerReview, cleanMenuGlyphs } from "./receipt-register-review";
import {balancedColumns,cashColumn,countedMenu,offsetMenu,printedFields} from "./receipt-balanced-columns";
import {printedContext} from "./receipt-printed-context";
import { departments, sidewaysTender, contactHeading, inclusiveCash, printedMenu, reviewInvoice, phoneTable, phonePrintHints, settledPrint, phoneSubtotal } from "./receipt-fresh-table";
import { stationMenu } from "./receipt-station-menu";
import { withoutSurveyDisclaimer } from "./receipt-promotional-footer";
import { weightedBasket } from "./receipt-weighted-basket";
import { receiptBoilerplate } from "../../shared/split-bill-experience";
import {readUnitColumns} from "./receipt-unit-columns";
import { cashlessGstTable } from "./receipt-cashless-gst";
import { readSeatTotals, readInclusiveExtensions, readGuestCheck, readTaxColumns, shiftedRegisterSummary } from "./receipt-tax-columns";
import { joinedReceiptWord } from "./receipt-word-wrap";
import { isPricedItemTitle, receiptNonMerchantText } from "../../shared/split-bill-experience";
import { trailingCountCardTable, ungroupedCashExtension, pricedCodeRegister, stockCodeRegister, pairedTaxRegister, matchesExactCashExtension, singleCashExtension, countedSettlement, settledWholeRegister, countedModifierTable, cardExtensionsForReview, inclusiveExtensionsForReview, wrappedCashForReview, splitTenderForReview, voucherRegisterForReview, netPromotionalTable, clippedCashTable, countedTaxTable, countedCashTable, discountedRegisterTable, matchesCountedTaxTable, matchesExtendedRegister, extendedRegisterTable, groupedItemsForReview, groupedChargeSummary, groupedPayableForReview, matchesPrintedCashTable, readGroupedCashTable } from "./receipt-printed-table";
import { getExplicitEvidenceDates, suggestedUSPurchaseDate, singlePrintedPurchaseDate } from "./receipt-date-evidence";
import { pesoPayableForReview, recoverQuantityTable } from "./printed-payable";
import { contradictsLocalizedTotal } from "./localized-photo-total";
import { decimalReceiptSuggestion } from "./decimal-receipt";
import { regionalSuggestion } from "./regional-receipt";
import { deviceRegisterPreview, pairedRegisterText } from "../../shared/register-preview";
import { alignReceiptPriceRows } from "../../shared/receipt-table-alignment";
import { orderAndroidReceiptLines, orderReceiptOpticalLines } from "../../shared/receipt-optical-rows";
import { readDamagedMenuRegister, readRegisterInvoice } from "./register-receipt-table";
import { normalizeDeviceTextEvidence, type OpticalTextLine } from "../../shared/device-text-evidence";
import { encodeLocalReceiptOcr, hasConflictingReceiptTotalReading } from "./local-receipt-ocr-envelope";
import { readReviewedMenuPhoto, readTiltedMenu, reviewedMenuDescriptions } from "./reviewed-menu-photo";
import { assessReceiptPreviewQuality, receiptOptics, suggestedReviewedPurchaseDate, hasReconciledOpticalSettlement, parseBillDateFromText, parseReceiptPhotoText, type ReceiptPreviewResult } from "./split-bill";
import { readLocalReceiptOcrText, singleReceiptDate, receiptDateDisagreements, readReceiptOpticalEvidence } from "./local-receipt-ocr-envelope";
import { editableReceiptItems } from "../../shared/split-bill-experience";
import { hasConflictingCashSettlement, reconcilesReviewedDiscountPhoto, reconcilesPreTaxServiceCharge, hasPrintedItemizedTotal, readChargedReceiptTable } from "./receipt-item-table";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
/** A reconciled paper receipt may be saved as a reviewable Split Bill.
 * Connected transactions and Circle expenses keep their existing confirmation rules. */
export function canSaveReceiptForReview(preview: ReceiptPreviewResult) {
  const text = readLocalReceiptOcrText(preview.receiptText);
  if (preview.itemAmountsNeedReview) return false;
  if (!text || !preview.requiresReview || !preview.billDate || !preview.total || !preview.merchantName ||
      preview.currencyWarning || preview.currency === "MIXED" || classifyUnsettledPurchaseDocument(text)) return false;
  return assessReceiptPreviewQuality({...preview, requiresReview:false}).reliableForFastPath &&
    hasPrintedItemizedTotal(text, preview.total) && editableReceiptItems(preview).length > 0;
}

// Only finish on the first pass when the printed purchase rows and fee
// independently reconcile and the preview contains those exact amounts.
export function completeChargedReceipt(preview: ReceiptPreviewResult) {
  if (!preview.billDate || !preview.merchantName || preview.currencyWarning || !preview.total) return false;
  const text = readLocalReceiptOcrText(preview.receiptText) ?? preview.receiptText;
  const table = readChargedReceiptTable(text);
  return Boolean(table && !classifyUnsettledPurchaseDocument(text) && hasPrintedItemizedTotal(text, preview.total) &&
    table.total === preview.total && table.serviceCharge === preview.serviceCharge &&
    table.items.length === preview.items.length && table.items.every((item,i) => item.amount === preview.items[i].amount) &&
    editableReceiptItems(preview).length === table.items.length + 1);
}

function pairedMenuPreview(primary: OpticalTextLine[], witness: OpticalTextLine[], currency: string) {
  if ([primary,witness].some(lines => {
    const text = lines.map(line => line.text).join("\n");
    return classifyUnsettledPurchaseDocument(text) || hasConflictingCashSettlement(text) ||
      hasConflictingReceiptTotalReading(lines) || /\b(refund|void|discount|gratuity|amount paid)\b/i.test(text);
  })) return null;
  const money = /^\d[\d,]*[. ]\d{2}$/;
  const value = (s: string) => Number(s.replace(/,/g, "").replace(" ", "."));
  const printed = (rows: OpticalTextLine[], amount: string) =>
    rows.some(line => {
      // A three-or-more digit whole part rules out an ordinary clock time.
      const figure = /^\d{3,}:\d{2}$/.test(line.text) || /^\d+,\d{2}$/.test(line.text) ? line.text.replace(/[:,]/, ".") : line.text;
      return money.test(figure) && value(figure) === Number(amount);
    });
  const dates = (rows: OpticalTextLine[]) => [...new Set(rows.map(line => singleReceiptDate(line.text)).filter(Boolean))];
  const firstDates = dates(primary), otherDates = dates(witness);
  if (firstDates.length > 1 || firstDates.length !== otherDates.length || firstDates[0] !== otherDates[0]) return null;
  const moneyCell = (text: string) => /^[0-9][0-9,. :]*[0-9]$/.test(text) &&
    /[.,: ]\d{2}$/.test(text);
  const corrections: Array<{index:number; text:string}> = [];
  const base = primary.map((line,index) => {
    const [x,y,r,b] = line.box;
    const matches = witness.filter(({box:[l,t,h,v]}) =>
      Math.min(r,h)-Math.max(x,l) > .7*Math.max(r-x,h-l) &&
      Math.min(b,v)-Math.max(y,t) > .65*Math.max(b-y,v-t));
    if (matches.length !== 1 || matches[0].text === line.text) return line;
    const alternate = matches[0].text;
    if (moneyCell(line.text) && moneyCell(alternate)) corrections.push({index,text:alternate});
    // A stylized second heading line can resemble a digit. Require the other
    // optical rendering to read the full word in the same position.
    if (/^hou[9s][el]$/i.test(line.text) && alternate === "HOUSE") return {...line,text:alternate};
    if (/by the$/i.test(line.text) && /house operated by the$/i.test(alternate)) return {...line,text:alternate};
    return line;
  });
  const candidates = [base];
  if (corrections.length <= 3) for (const {index,text} of corrections) {
    for (const lines of [...candidates]) candidates.push(lines.map((line,i) => i === index ? {...line,text} : line));
  }
  // Ordinary itemized receipts can qualify without a known menu. Both
  // renderings must independently yield the same complete printed table.
  function readTable(lines: OpticalTextLine[]) {
    const text = lines.map(line => line.text).join("\n");
    if (!readChargedReceiptTable(text)) return null;
    const preview = singleReadReceiptPreview(encodeLocalReceiptOcr({text, opticalLines:lines, engine:"apple_vision"}), currency);
    return completeChargedReceipt(preview) && !preview.itemAmountsNeedReview &&
      preview.merchantName && lines.some(line => line.text.toLowerCase() === preview.merchantName!.toLowerCase()) ? preview : null;
  }
  const first = readTable(primary);
  if (first) {
    const other = readTable(witness);
    if (other && first.merchantName === other.merchantName && first.total === other.total &&
        first.currency === other.currency && first.billDate === other.billDate &&
        first.serviceCharge === other.serviceCharge && JSON.stringify(first.items) === JSON.stringify(other.items)) {
      return {...first, requiresReview:true, receiptText:encodeLocalReceiptOcr({
        engine:"apple_vision", text:primary.map(line => line.text).join("\n"), opticalLines:primary, witness
      })};
    }
  }
  let result: ReturnType<typeof singleReadReceiptPreview> | null = null;
  for (const lines of candidates) {
    const text = lines.map(line => line.text).join("\n");
    const menu = readReviewedMenuPhoto(lines, text);
    if (!menu || !menu.subtotal || !menu.serviceCharge || !menu.total || menu.items.some(item => "amountSource" in item) ||
        ![menu.subtotal,menu.serviceCharge,menu.total].every(amount =>
          printed(primary, amount) && printed(witness, amount))) continue;
    const cents = (amount: string) => Math.round(Number(amount)*100);
    if (menu.items.reduce((sum,item) => sum+cents(item.amount),0) !== cents(menu.subtotal) ||
        cents(menu.subtotal)+cents(menu.serviceCharge) !== cents(menu.total)) continue;
    const source = encodeLocalReceiptOcr({engine:"apple_vision", opticalLines:lines, primary, witness, text});
    const parsed = singleReadReceiptPreview(source, currency);
    if (parsed.currencyWarning || parsed.currency === "MIXED" || parsed.itemAmountsNeedReview ||
        parsed.total !== menu.total || parsed.serviceCharge !== menu.serviceCharge ||
        JSON.stringify(parsed.items) !== JSON.stringify(menu.items) || parsed.merchantName !== menu.merchantName ||
        (firstDates.length ? parsed.billDate !== parseBillDateFromText(firstDates[0]!) : !!parsed.billDate)) continue;
    if (result && JSON.stringify(result.items) !== JSON.stringify(parsed.items)) return null;
    result = {...parsed, requiresReview:true};
  }
  return result;
}

// A complete printed purchase table may replace server OCR for an editable
// personal bill. Incomplete or contradictory evidence falls back to the photo.
type DeviceRead = NonNullable<ReturnType<typeof normalizeDeviceTextEvidence>>;
function parseDevicePair(read: DeviceRead, witness: DeviceRead | null, currency: string) {
  if (!read.complete || read.pagesRead !== 1 || !read.opticalLines?.length) return null;
  if (read.source === "apple_vision" && witness?.source === read.source && witness.complete &&
      witness.opticalLines?.length) {
    const state = classifyUnsettledPurchaseDocument(read.text + "\n" + witness.text);
    if (state && state !== "unverified_invoice") return null;
    const register = deviceRegisterPreview(read.opticalLines, witness.opticalLines, currency);
    if (register) {
      const source = encodeLocalReceiptOcr({engine:"apple_vision", text:pairedRegisterText(read.opticalLines,witness.opticalLines,currency), opticalLines:read.opticalLines, witness:witness.opticalLines});
      const preview = singleReadReceiptPreview(source,currency);
      if (preview.merchantName === register.merchantName && preview.total === register.total &&
          preview.billDate === register.billDate && preview.serviceCharge === register.serviceCharge &&
          editableReceiptItems(preview).length === register.items.length + 1)
        return {...preview, items:register.items, requiresReview:true};
    }
    if (state) return null;
    const matched = pairedMenuPreview(read.opticalLines, witness.opticalLines, currency);
    if (matched && matched.receiptText.length <= 200_000) return matched;
  }
  return null;
}

export function hasUncertainPhotoDate(source: string, evidence = readReceiptOpticalEvidence(source)) {
  if (receiptDateDisagreements(evidence).length) return true;
  return evidence.some(line => {
    const date = singleReceiptDate(line.text);
    if (!date || line.dateDigitsClear || (line.minimumCharacterConfidence ?? 1) >= 0.85) return false;
    // Two strong readings of the same dated timestamp can disagree only on
    // the clock. An alternate date digit still takes precedence over this.
    const start = line.text.indexOf(date);
    const timestamp = /^(\s+)(?:[01]?\d|2[0-3]):[0-5]\d(?:[:][0-5]\d)?(?:\s*[AP]M)?$/i;
    const prefix = line.text.slice(0, start + date.length);
    const clock = line.text.slice(prefix.length);
    const doubtfulDigit = line.characterAlternatives?.some(a => a.index >= start && a.index < prefix.length);
    const supported = !doubtfulDigit && timestamp.test(clock) && (line.confidence ?? 0) >= 0.93 &&
      line.alternatives?.some(a => (a.confidence ?? 0) >= 0.93 && a.text.startsWith(prefix) &&
        a.text !== line.text && timestamp.test(a.text.slice(prefix.length)));
    return !supported;
  });
}

// A printed payable can be editable evidence even when the purchase table is incomplete.
// OCR can read right-aligned amounts just before their labels. Require
// the entire subtotal + tax = payable sequence, with no competing total.
function reversedTaxSummary(text: string) {
  const rows = text.split(/\r?\n/).map(row => row.trim()).filter(Boolean);
  const index = rows.findIndex(row => /^total:?$/i.test(row));
  if (index < 4 || !/^tax:?$/i.test(rows[index - 2])) return null;
  const inline = /^sub[ -]?total:? +(.+)$/i.exec(rows[index - 4]);
  if (!inline && !/^sub[ -]?total:?$/i.test(rows[index - 4])) return null;
  const cents = (row: string) => {
    const m = /^\$? *(\d{1,7})\.(\d{2})$/.exec(row);
    return m ? Number(m[1] + m[2]) : NaN;
  };
  const base = cents(inline?.[1] ?? rows[index - 5]);
  const tax = cents(rows[index - 3]);
  const due = cents(rows[index - 1]);
  if (!(base > 0 && tax >= 0 && base + tax === due)) return null;
  if (rows.some(row => /^(?:balance due|total paid|cash tendered)\b/i.test(row) &&
      cents(row.replace(/^(?:balance due|total paid|cash tendered)\s*:?\s*/i,"")) !== due)) return null;
  return (due / 100).toFixed(2);
}

function editablePrintedTotal(text: string, lines: OpticalTextLine[], preview?: ReceiptPreviewResult) {
  const state = classifyUnsettledPurchaseDocument(text);
  // A sales invoice can show a final payable even if its damaged purchase
  // rows need review. Require an independent, exact payment-line match.
  if ((state && state !== "unverified_invoice") || hasConflictingReceiptTotalReading(lines) ||
      hasConflictingCashSettlement(text) || /\b(?:refund|void)\b/i.test(text)) return null;
  // Total Tax and item counts describe the basket. Only final payable
  // labels compete here. Keep disagreement between actual payables visible.
  const labels = text.split(/\r?\n/).filter(line =>
    /^\s*(?:grand total|bill total|(?:amount|amt\.?) due|total(?: amount| due| paid)?)\b/i.test(line) &&
    !/^\s*total\s+(?:tax|items?|quantity|qty|\d+\s+items?)\b/i.test(line));
  if (!state && labels.length === 1 && /^total:?$/i.test(labels[0].trim())) {
    const printed = reversedTaxSummary(text);
    return preview?.total && preview.total !== printed ? null : printed;
  }
  const amounts = labels.map(line => line.match(
    /^\s*(?:grand total|bill total|(?:amount|amt\.?) due|total(?: amount| due| paid)?)\s*[:：]?\s*(?:[A-Z]{3}|[₱$€£¥])?\s*(\d{1,3}(?:,\d{3})+|\d+)\.[ \t]*(\d{2})\s*$/i
  )).map(match => match && match[1].replace(/,/g, "") + "." + match[2]);
  const amount = amounts[0];
  if (!amount || Number(amount) <= 0 || !amounts.every(value => value === amount)) return null;
  if (state === "unverified_invoice") {
    const tenders = text.split(/\r?\n/).flatMap(line => {
      const match = /^(?:gcash(?:[_ ]ht)?|cash paid|payment received|visa|mastercard)\s*:?\s+(?:₱|PHP|P|#)?\s*(\d[\d,]*\.\d{2})$/i.exec(line);
      return match ? [match[1].replace(/,/g,"")] : [];
    });
    // A bare Cash/Card label is weaker than a payment confirmation.
    // Keep a corroborated sales invoice payable editable only. The caller
    // retains review and never infers settlement from this amount.
    const generic = text.split(/\r?\n/).filter(row => /^\s*(?:cash|(?:credit |debit )?card)\b(?! paid)/i.test(row));
    if (!tenders.length && generic.length) {
      const paid = /^\s*(?:cash|(?:credit |debit )?card)\s*:?\s*(?:PHP|₱)?\s*(\d{1,3}(?:,\d{3})+|\d+)\.([0-9]{2})\s*$/i.exec(generic[0]);
      const cents = (value: string | null | undefined) => Math.round(Number(value ?? 0)*100);
      if (!preview || !/^\s*sales invoice\b/im.test(text) || preview.currency !== "PHP" ||
          !preview.currencyMentions.includes("PHP") || generic.length !== 1 ||
          !paid || paid[1].replace(/,/g,"")+"."+paid[2] !== amount ||
          (text.match(/^[ \t]*sub[ -]?total\b/gim) ?? []).length !== 1 ||
          amounts.length !== 1 || cents(preview.total) !== cents(amount) ||
          /\b(?:declined|failed|pending|deposit|partial|change|balance|outstanding|cancelled|reversed)\b/i.test(text) ||
          [preview.tax,preview.tip,preview.discount,preview.rounding].some(Number) ||
          !preview.items.length || preview.items.some(item => !(cents(item.amount)>0)) ||
          preview.items.reduce((sum,item)=>sum+cents(item.amount),0) !== cents(preview.subtotal) ||
          cents(preview.subtotal)+cents(preview.serviceCharge) !== cents(amount)) return null;
    } else if (tenders.length !== 1 || tenders[0] !== amount) return null;
  }
  return amount;
}

// Keep a clearly printed identity and sale date even when the purchase rows
// need review. The register footer contains unrelated licensing dates.
function registerHeaderFields(text: string, evidence: OpticalTextLine[]) {
  const header = text.split(/\bItem\s+Price\b/i)[0];
  if (header === text || !header.split(/\r?\n/).slice(0, 3).some(line => line.trim() === "DIRTY HANDS") ||
      !/\bRegister\b/i.test(header) || !/\bTransaction\s*#/i.test(header)) return null;
  const pattern = /\bDate:?\s+(\d{4})[. -](\d{2})[.-](\d{2})\b/i;
  const candidates = evidence.filter(line => header.includes(line.text) && pattern.test(line.text));
  const date = candidates[0]?.text.match(pattern)?.slice(1).join("-");
  const trustworthy = candidates.length === 1 && candidates[0].dateDigitsClear && date &&
    !(candidates[0].alternatives ?? []).some(a => {
      const alternate = a.text.match(pattern);
      return alternate && alternate.slice(1).join("-") !== date;
    }) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date);
  return {merchantName:"DIRTY HANDS", billDate:trustworthy ? date : null};
}

export function singleReadReceiptPreview(source: string, currency: string) {
  const text = readLocalReceiptOcrText(source) ?? source;
  const optics = receiptOptics(source);
  const parsed = parseReceiptPhotoText(source, currency, optics);
  if (parsed.localizedTotalNeedsReview) {
    return {
      ...parsed,
      billDate: hasUncertainPhotoDate(source, optics.evidence) ? null : parsed.billDate,
      total: hasConflictingCashSettlement(text) ? null : parsed.total,
    };
  }
  const lines = optics.evidence;
  const documentState = classifyUnsettledPurchaseDocument(text);
  const card = !documentState && parsed.currency === "SGD" && !parsed.currencyWarning &&
    !receiptDateDisagreements(lines).length && !hasConflictingReceiptTotalReading(lines)
    ? cashlessGstTable(text) : null;
  if (card && (!parsed.total || Number(parsed.total) === Number(card.total)) &&
      (!parsed.billDate || parsed.billDate.slice(0,10) === card.billDate.slice(0,10))) {
    const reviewed: typeof parsed = {...parsed,...card,tax:null,requiresReview:true,
      itemAmountsNeedReview:true,confidence:Math.min(35,parsed.confidence)};
    return reviewed;
  }
  const invoice = !parsed.currencyWarning && parsed.currency !== "MIXED" && (!documentState || documentState === "unverified_invoice") && !hasConflictingCashSettlement(text) ? readRegisterInvoice(lines) ?? readDamagedMenuRegister(text, lines) : null;
  const registerHeader = invoice ? null : registerHeaderFields(text, lines);
  const singleCurrency = parsed.currency !== "MIXED" && !parsed.currencyWarning;
  const matched = singleCurrency ? invoice ?? readReviewedMenuPhoto(lines, text, true) : null;
  const tilted = !matched && singleCurrency ? readTiltedMenu(lines, text) : null;
  const menu = matched ?? tilted;
  const dated = lines.filter(line => singleReceiptDate(line.text));
  const timestamp = dated.length === 1 && (dated[0].dateDigitsClear || dated[0].dateDigitsCorroborated) && /^(?:0?[1-9]|1[012])\/(?:1[3-9]|2\d|3[01])\/\d{2}(?:\d{2})?\s+\d{1,2}:\d{2}\s*[AP]M$/i.test(dated[0].text.trim())
    ? dated[0].text : null;
  const preview: typeof parsed = menu ? {...parsed, ...menu, billDate:parsed.billDate ?? (timestamp ? parseBillDateFromText(timestamp) : null), requiresReview:true, confidence:Math.min(65,parsed.confidence)} : parsed;
  const preTaxProof = preview.total && reconcilesPreTaxServiceCharge(text, preview.total);
  const reconciled = Boolean(preview.total && preview.currency !== "MIXED" &&
    (!documentState || invoice) && (menu || hasPrintedItemizedTotal(text, preview.total) ||
      hasReconciledOpticalSettlement(text, preview.total) || preTaxProof || reconcilesReviewedDiscountPhoto(text, preview)));
  // A reconciled menu stays editable and requires review. Only accept a
  // corroborated timestamp when it is the sole date and parses unambiguously.
  const dateEvidence = menu && timestamp && dated[0].dateDigitsCorroborated && parseBillDateFromText(timestamp)
    ? lines.map(line => line === dated[0] ? {...line, dateDigitsClear:true, alternatives:[], characterAlternatives:[]} : line)
    : lines;
  const dateUncertain = hasUncertainPhotoDate(source, dateEvidence);
  const suggestedDate = menu && dateUncertain ? suggestedReviewedPurchaseDate(lines) : null;
  const paperDate = dateUncertain ? suggestedDate : preview.billDate;
  const printedSuggestion = !reconciled && preview.currency !== "MIXED" && !preview.currencyWarning
    ? editablePrintedTotal(text, lines, preview) : null;
  const damagedTable = preview.itemAmountsNeedReview;
  const timestampSuggestion = menu && damagedTable && dated.length === 1 && dated[0].timestampSuggestion
    ? parseBillDateFromText(dated[0].timestampSuggestion) : null;
  const clearPurchaseDate = timestamp && !dateUncertain && dated[0].dateDigitsClear
    ? parseBillDateFromText(timestamp) : null;
  const result = { ...preview, merchantName:registerHeader?.merchantName ?? preview.merchantName, items:reviewedMenuDescriptions(registerHeader?.merchantName ?? preview.merchantName, preview.items),
    billDate:registerHeader ? registerHeader.billDate : tilted && !timestamp && !dated[0]?.dateDigitsCorroborated ? null : invoice?.billDate ?? timestampSuggestion ?? (damagedTable && !dated[0]?.dateDigitsCorroborated ? clearPurchaseDate : paperDate),
    total:reconciled ? preview.total : printedSuggestion,
    ...(printedSuggestion ? {itemAmountsNeedReview:true} : {}),
    confidence:reconciled && !dateUncertain && !damagedTable ? preview.confidence : Math.min(45, preview.confidence),
    requiresReview:Boolean(preview.requiresReview || preTaxProof || !reconciled || dateUncertain || !preview.merchantName),
    receiptText:source };
  const table = result.currency === "PHP" && !result.currencyWarning && !result.invoiceSuggestion &&
    !result.discount && !result.tip && !result.rounding && !result.participants.length &&
    !result.splitAllocations.length && !result.disputedSaleDate && !hasConflictingCashSettlement(text)
    ? serviceTable(lines) : undefined;
  if (table && (!result.total || Number(result.total) === Number(table.total))) {
    // The table already includes the fee and VAT-inclusive extensions.
    const merchantName = repeatedServiceMerchant(lines,result.merchantName);
    return {...result, merchantName, items:table.items, total:table.total, billDate:table.date,
      sectionEvidence:{currency:"PHP",merchant:merchantName !== result.merchantName ? merchantName ?? undefined : undefined,date:table.date,total:table.total,items:table.items},
      serviceCharge:null,tax:null,reviewOnlyItems:undefined,checkedLayout:"reconciled" as const,
      requiresReview:true,itemAmountsNeedReview:true,confidence:Math.min(60,result.confidence)};
  }
  // Registration validity ranges printed below the tax breakdown do not date
  // the sale. Retain the optical text and any independent purchase timestamp.
  if (result.currency === "PHP" && /^sales invoice$/im.test(text)) {
    const taxStart = text.search(/^(?:zero[- ]rated|vat[- ]exempt) sales\b/im);
    if (taxStart >= 0) {
      const body = text.slice(0, taxStart);
      const ranges = text.slice(taxStart).match(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\s*[-–]\s*\d{1,2}\/\d{1,2}\/\d{2,4}\b/g) ?? [];
      if (result.billDate && ranges.some(range => range.split(/\s*[-–]\s*/).some(stamp =>
          parseBillDateFromText(stamp)?.slice(0,10) === result.billDate?.slice(0,10))) &&
          !body.split(/\r?\n/).some(line => parseBillDateFromText(line)?.slice(0,10) === result.billDate?.slice(0,10))) {
        result.billDate = null;
        result.disputedSaleDate = true;
        result.requiresReview = true;
        result.confidence = Math.min(result.confidence,45);
      }
      result.items = result.items.filter(item => !/^(?:zero[- ]rated|vat[- ]exempt) sales$/i.test(item.description.trim()));
    }
  }
  if (!result.billDate && !dateUncertain && !documentState && result.currency === "USD" && !result.currencyWarning) {
    const suggested = suggestedUSPurchaseDate(text) ??
      (/\b(?:[a-z]{3,9} ?\d{1,2}['’/]|\d{1,2}-[a-z]{3,9}-)\d{2}\b/i.test(text)
        ? singlePrintedPurchaseDate(text) : null);
    if (suggested) {
      result.billDate = suggested;
      result.requiresReview = true;
      result.confidence = Math.min(result.confidence, 45);
    }
  }
  if (!documentState && result.currency === "IDR" && !result.currencyWarning && !result.tip &&
      !result.rounding && !result.discount && !hasConflictingReceiptTotalReading(lines)) {
    const register = trailingCountCardTable(text) ?? ungroupedCashExtension(text);
    if (register && !result.serviceCharge && (!result.total || result.total === register.total) &&
        (!result.subtotal || result.subtotal === register.subtotal || Number(result.subtotal)*100 === Number(register.subtotal)) &&
        (!result.tax || result.tax === register.tax)) {
      return {...result,...register,merchantName:null,requiresReview:true,itemAmountsNeedReview:true,
        confidence:Math.min(45,result.confidence)};
    }
    // The cash-only check excludes vouchers. Require explicit proof of both
    // tenders, change, quantities, tax and the printed payable instead.
    const wrapped = wrappedCashForReview(text);
    const counted = countedModifierTable(text);
    const mixed = wrapped ?? counted ?? voucherRegisterForReview(text) ?? splitTenderForReview(text) ?? cardExtensionsForReview(text) ?? inclusiveExtensionsForReview(text);
    if (mixed && !result.serviceCharge && (!result.total || result.total===mixed.total) &&
        (!result.subtotal || result.subtotal===mixed.subtotal || (wrapped && Number(result.subtotal)*100===Number(wrapped.subtotal)) || (counted && Number(result.subtotal)===Number(counted.subtotal)%1000 && /sub\s*total:? \d+:\d{3}/i.test(text))) && (!result.tax || result.tax===mixed.tax)) {
      const merchantName = isPricedItemTitle(result.merchantName,mixed.items) ? null : result.merchantName;
      return {...result,...mixed,merchantName,requiresReview:true,itemAmountsNeedReview:true,confidence:Math.min(45,result.confidence)};
    }
    const net = netPromotionalTable(text);
    if (net && (!result.total || result.total===net.total) && (!result.subtotal || result.subtotal===net.subtotal) &&
        (!result.tax || result.tax===net.tax) && (!result.serviceCharge || result.serviceCharge===net.serviceCharge)) {
      const merchantName = isPricedItemTitle(result.merchantName,net.items) ? null : result.merchantName;
      return {...result,...net,merchantName,requiresReview:true,itemAmountsNeedReview:true,confidence:Math.min(45,result.confidence)};
    }
  }
  if (!documentState && result.currency === "IDR" && !result.currencyWarning && !result.serviceCharge &&
      !result.tax && !result.tip && !result.rounding && !result.discount && !hasConflictingReceiptTotalReading(lines)) {
    const clipped = clippedCashTable(text);
    const agrees = (value:string|null) => !value || value === clipped?.total ||
      Math.round(Number(value)*100)*10 === Number(clipped?.total);
    if (clipped && agrees(result.total) && agrees(result.subtotal)) {
      return {...result,...clipped,requiresReview:true,itemAmountsNeedReview:true,confidence:Math.min(45,result.confidence)};
    }
  }
  if (!documentState && !result.total && result.currency === "IDR" && !result.serviceCharge &&
      !result.tax && !result.tip && !result.rounding && !hasConflictingReceiptTotalReading(lines)) {
    const table = readGroupedCashTable(text);
    if (table && (!result.discount || result.discount === table.discount)) {
      // Split the printed net prices. Gross prices and discount evidence remain in receiptText.
      const priced = table.discount ? readGroupedCashTable(text,true) : table;
      if (priced) return {...result,...priced,requiresReview:true,itemAmountsNeedReview:true,confidence:Math.min(45,result.confidence)};
    }
  }
  if (!documentState && !result.total && result.currency === "PHP" && !result.currencyWarning &&
      !hasConflictingCashSettlement(text) && !hasConflictingReceiptTotalReading(lines)) {
    const payable = pesoPayableForReview(text);
    if (payable) {
      const table = !result.serviceCharge && !result.tax && !result.tip && !result.discount && !result.rounding &&
        result.items.reduce((sum,item)=>sum+Math.round(Number(item.amount)*100),0)!==Math.round(Number(payable)*100)
        ? recoverQuantityTable(lines,payable) : null;
      return {...result,total:payable,items:table ?? result.items,itemAmountsNeedReview:true,requiresReview:true,confidence:Math.min(result.confidence,45)};
    }
  }
  if (!documentState && !result.total && /€|₴|zł|\b(?:EUR|CHF|NOK|PLN|UAH)\b/i.test(text) &&
      !hasConflictingCashSettlement(text) && !hasConflictingReceiptTotalReading(lines)) {
    const suggestion = decimalReceiptSuggestion(text,result);
    // A second locale reader must never restore a disputed card payment.
    return suggestion.total && contradictsLocalizedTotal(text,suggestion.total) ? result : suggestion;
  }
  if (!documentState && result.currency === "USD" && !result.currencyWarning && !result.total &&
      !result.serviceCharge && !result.discount && !result.tip && !result.rounding) {
    const seats = readSeatTotals(text);
    if (seats) return {...result,...seats,requiresReview:true,itemAmountsNeedReview:true,
      confidence:Math.min(45,result.confidence)};
  }
  if (!documentState && result.currency === "USD" && result.requiresReview && !result.currencyWarning &&
      !result.serviceCharge && !result.tip && !result.discount && !result.rounding &&
      /sub[ -]*tota/i.test(text) && !hasConflictingReceiptTotalReading(lines)) {
    const check = readInclusiveExtensions(text) ?? readGuestCheck(text);
    if (check && (!result.total || !result.items.length || result.itemAmountsNeedReview) &&
        (!result.tax || result.tax === check.tax) && (!result.total || result.total === check.total) &&
        (!result.subtotal || result.subtotal === check.subtotal) && !hasConflictingCashSettlement(text)) {
      return {...result,...check,requiresReview:true,itemAmountsNeedReview:true,
        confidence:Math.min(45,result.confidence)};
    }
    const correction = shiftedRegisterSummary(text, result.total) ??
      (hasConflictingCashSettlement(text) ? null : readTaxColumns(lines, result));
    if (correction) {
      return {
        ...result,
        ...correction,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(45, result.confidence),
      };
    }
  }
  if (result.currency !== "MYR" && result.currency !== "IDR") return result;
  // A register tax invoice may show an editable payable without proving settlement.
  const registerSuggestion = documentState === "unverified_invoice" && /tax invoice/i.test(text) &&
    /^(?:cash|change|tunai)\b/im.test(text) && !/adjustment note|payment pending|unpaid|overdue|outstanding|balance due|partially paid/i.test(text);
  if (documentState && !registerSuggestion) return result;
  const regional = regionalSuggestion(text, result, !receiptDateDisagreements(lines).length,
    !hasConflictingCashSettlement(text) && !hasConflictingReceiptTotalReading(lines));
  if (!documentState && (!regional.total || !regional.items.length) && regional.currency === "IDR" && !regional.currencyWarning &&
      !regional.discount && !regional.tip && !regional.rounding) {
    const stock = !regional.total && !regional.serviceCharge && !regional.tax &&
      !hasConflictingReceiptTotalReading(lines) ? stockCodeRegister(text) ?? pricedCodeRegister(text)?.table : null;
    if (stock) {
      const name = regional.merchantName?.trim().toLowerCase();
      const merchantName = name && stock.items.some(item => item.description.toLowerCase().includes(name))
        ? null : regional.merchantName;
      return {...regional,...stock,merchantName,requiresReview:true,itemAmountsNeedReview:true,confidence:Math.min(45,regional.confidence)};
    }
    const paired = !regional.serviceCharge && !hasConflictingCashSettlement(text) &&
      !hasConflictingReceiptTotalReading(lines) ? pairedTaxRegister(text) : null;
    if (paired && !regional.items.length && (["subtotal","tax","total"] as const)
        .every(key => !regional[key] || regional[key] === paired[key])) {
      return {...regional,...paired,requiresReview:true,itemAmountsNeedReview:true,confidence:Math.min(45,regional.confidence)};
    }
    const settled = !hasConflictingCashSettlement(text) && !hasConflictingReceiptTotalReading(lines)
      ? settledWholeRegister(text) : null;
    if (settled && (["subtotal", "tax", "serviceCharge", "total"] as const).every(key => {
      const prior = regional[key], printed = settled[key];
      // A split thousands group can leave the generic reader with just
      // the trailing digits. Require the full charge on the same labeled row.
      if (key === "serviceCharge" && prior && printed) {
        const charge = /^servi(?:ce)?\s+charge[ \t]+(\d{1,3})[ \t]+(\d{3})[ \t]*$/im.exec(text);
        if (charge && Number(charge[2]) === Number(prior) &&
            Number(charge[1] + charge[2]) === Number(printed)) return true;
      }
      return !prior || prior === printed || (key !== "total" && !!printed &&
        [100, 1000].some(scale => Math.round(Number(prior) * scale) === Number(printed)));
    })) {
      const merchantName = isPricedItemTitle(regional.merchantName, settled.items) ? null : regional.merchantName;
      return {...regional, ...settled, merchantName, requiresReview:true, itemAmountsNeedReview:true,
        confidence:Math.min(45, regional.confidence)};
    }
    const counted = !regional.serviceCharge && !hasConflictingCashSettlement(text) &&
      !hasConflictingReceiptTotalReading(lines) ? countedTaxTable(text) : null;
    if (counted && (!regional.total || regional.total===counted.total) && (!regional.tax || regional.tax===counted.tax) && (!regional.subtotal ||
        regional.subtotal===counted.subtotal ||
        Number(counted.subtotal) === Math.round(Number(regional.subtotal)*100) ||
        Math.round(Number(counted.subtotal)/10)===Math.round(Number(regional.subtotal)*100))) {
      const merchantName=isPricedItemTitle(regional.merchantName,counted.items)?null:regional.merchantName;
      return {...regional,...counted,merchantName,requiresReview:true,itemAmountsNeedReview:true,confidence:Math.min(45,regional.confidence)};
    }
    if (regional.total) return regional;
    const extended = !regional.tax && !regional.serviceCharge && !hasConflictingCashSettlement(text) &&
      !hasConflictingReceiptTotalReading(lines) ? extendedRegisterTable(text) ?? singleCashExtension(text) ?? countedSettlement(text) ?? countedCashTable(text) ?? discountedRegisterTable(text) : null;
    if (extended && (!regional.subtotal || regional.subtotal === extended.subtotal)) {
      const merchantName = isPricedItemTitle(regional.merchantName,extended.items) ? null : regional.merchantName;
      return {...regional,...extended,merchantName,requiresReview:true,itemAmountsNeedReview:true,confidence:Math.min(45,regional.confidence)};
    }
    const charges = groupedChargeSummary(text);
    const payable = charges ?? groupedPayableForReview(text);
    if (payable && (!regional.serviceCharge || charges?.serviceCharge === regional.serviceCharge)) {
      const table = regional.items.length ? null : groupedItemsForReview(text,payable);
      const suggestion = {...payable,...table};
      if ((!regional.tax || suggestion.tax === regional.tax) &&
          (!regional.subtotal || suggestion.subtotal === regional.subtotal)) {
        const items = table?.items ?? regional.items;
        const merchantName = isPricedItemTitle(regional.merchantName, items) ? null : regional.merchantName;
        return {...regional,...suggestion,merchantName,requiresReview:true,itemAmountsNeedReview:true,confidence:Math.min(45,regional.confidence)};
      }
    }
  }
  return regional;
}

// Both runtimes interpret the same optical evidence. Only the server checks
// its binding to the original bytes. Partial readings are editable suggestions.
// Some registers print the payment as "Paid Cash" and omit quantities
// from the OCR text. Prove the purchase sum and fee independently in cents.
// This only qualifies device evidence. It never clears a review flag.
function printedServiceBreakdown(
  text: string,
  preview: ReturnType<typeof singleReadReceiptPreview>,
) {
  if (
    !preview.total ||
    !preview.serviceCharge ||
    !preview.subtotal ||
    !preview.items.length
  )
    return false;
  const cents = (value: string | null | undefined) =>
    Math.round(Number(value) * 100);
  const subtotal = cents(preview.subtotal),
    fee = cents(preview.serviceCharge),
    total = cents(preview.total);
  if (
    !(subtotal > 0 && fee > 0 && subtotal + fee === total) ||
    preview.items.some((i) => !(cents(i.amount) > 0)) ||
    preview.items.reduce((sum, i) => sum + cents(i.amount), 0) !== subtotal
  )
    return false;
  const summary = text
    .split(/\r?\n/)
    .filter((line) =>
      /^\s*(?:sub[ -]?total|service charge|paid cash|amount paid|cash paid|change|tip|tax|vat|balance due)\b/i.test(
        line,
      ),
    );
  let subs = 0,
    fees = 0;
  for (const line of summary) {
    const m =
      /^\s*(sub[ -]?total|service charge|paid cash|amount paid|cash paid)\s*:?\s*(?:[A-Z]{3}|[₱$€£¥])?\s*(\d+(?:,\d{3})*\.\d{2})\s*$/i.exec(
        line,
      );
    if (!m) return false;
    const value = cents(m[2].replace(/,/g, ""));
    if (/^sub/i.test(m[1])) {
      if (value !== subtotal) return false;
      subs++;
    } else if (/^service/i.test(m[1])) {
      if (value !== fee) return false;
      fees++;
    } else if (value !== total) return false;
  }
  return subs === 1 && fees === 1;
}


export function parseDeviceReceipt(evidence: unknown, currency: string): {preview: ReceiptPreviewResult; reliable: boolean} | null {
  const result = parseDeviceBase(evidence, currency);
  if (!result || result.reliable) return result;
  const p = result.preview;
  if (
    p.currency === "PHP" &&
    !p.currencyWarning &&
    !p.invoiceSuggestion &&
    !p.discount &&
    !p.tip &&
    !p.rounding &&
    !p.participants.length &&
    !p.splitAllocations.length &&
    evidence &&
    typeof evidence === "object" &&
    "primary" in evidence &&
    "witness" in evidence
  ) {
    const first = normalizeDeviceTextEvidence(evidence.primary),
      second = normalizeDeviceTextEvidence(evidence.witness);
    if (
      first?.complete &&
      first.source === "apple_vision" &&
      second?.complete &&
      second.source === first.source &&
      first.wordRows?.length &&
      second.wordRows?.length &&
      first.opticalLines &&
      second.opticalLines
    ) {
      const rows = first.wordRows.map((l) => l.text.trim()),
        other = second.wordRows.map((l) => l.text.trim());
      const a = serviceSummary(rows),
        b = serviceSummary(other);
      if (
        a &&
        b &&
        a.total &&
        b.printed === a.total &&
        (!p.total || Number(p.total) === Number(a.total)) &&
        !p.disputedSaleDate &&
        !hasConflictingCashSettlement(other.join("\n")) &&
        !hasConflictingCashSettlement(rows.join("\n"))
      ) {
        const date = a.date && (!b.date || b.date === a.date) ? a.date : undefined;
        const table = serviceTable(first.opticalLines) ?? serviceTable(second.opticalLines);
        const items =
          table && table.total === a.total && table.date === date
            ? table.items
            : a.base && a.fee
              ? vatUnitRows(rows, other, a.base, a.fee)
              : undefined;
        const merchantName = repeatedServiceMerchant(first.opticalLines, p.merchantName);
        return {
          reliable: false,
          preview: {
            ...p,
            merchantName,
            total: a.total,
            billDate: date ?? p.billDate,
            ...(items
              ? {
                  items,
                  serviceCharge: null,
                  tax: null,
                  reviewOnlyItems: undefined,
                  checkedLayout: "reconciled" as const,
                }
              : {}),
            sectionEvidence: {
              currency: p.currency,
              date,
              total: a.total,
              items,
              merchant: merchantName !== p.merchantName ? (merchantName ?? undefined) : undefined,
            },
            requiresReview: true,
            itemAmountsNeedReview: true,
            confidence: Math.min(60, p.confidence),
          },
        };
      }
    }
  }
  const local = recoverRegister(result.preview);
  const detail = evidence && typeof evidence === "object" && "detail" in evidence
    ? normalizeDeviceTextEvidence(evidence.detail) : null;
  const recovered = detail?.complete && detail.source === "google_mlkit"
    ? registerDetail(local, orderReceiptOpticalLines(detail.opticalLines ?? [])) : local;
  const suggested = layoutSuggestion(recoverBalancedSequence(recovered));
  const primary = evidence && typeof evidence === "object" && "primary" in evidence
    ? normalizeDeviceTextEvidence(evidence.primary) : null;
  let preview = primary?.complete && primary.wordRows?.length
    ? recoverWordRows(suggested, primary.wordRows) : suggested;
  if (primary?.complete && primary.opticalLines?.length && preview.requiresReview &&
      !preview.checkedLayout && (!preview.items.length || !preview.total)) {
    const aligned = alignReceiptPriceRows(primary.opticalLines);
    if (aligned.length) {
      const recovered = recoverWordRows(preview, aligned);
      const candidate = recovered.checkedLayout ? recovered : readReceiptSections(recovered, aligned);
      if ((candidate.checkedLayout || candidate.sectionEvidence?.items) && candidate.total && candidate.items.length) preview = candidate;
    }
  }
  if (primary?.complete && primary.wordRows && preview.requiresReview && !preview.checkedLayout) {
    preview = readReceiptSections(excludeIdentifierItems(preview, primary.wordRows), primary.wordRows, primary.opticalLines);
  }
  if (primary?.complete && primary.pagesRead === 1 && primary.totalPages === 1 && primary.wordRows &&
      !preview.disputedSaleDate && !preview.currencyWarning && !preview.invoiceSuggestion &&
      !preview.participants.length && !preview.splitAllocations.length && !classifyUnsettledPurchaseDocument(primary.text)) {
    const fare = pesoTransitFare(primary.wordRows.map(r => r.text.trim()), currency);
    if (fare && (!preview.total || preview.total === fare.total) && (!preview.billDate || preview.billDate === fare.date)) {
      return {...result, reliable:false, preview:{...preview, merchantName:fare.merchant, billDate:fare.date,
        items:fare.items, total:fare.total, currency:fare.currency, checkedLayout:"reconciled" as const,
        requiresReview:true, itemAmountsNeedReview:true, sectionEvidence:fare}};
    }
  }
  if (primary?.complete && primary.wordRows && preview.requiresReview) {
    const heading = pesoStoreHeading(primary.wordRows, preview.merchantName);
    if (heading) preview = {...preview, merchantName: heading};
  }
  if (primary?.complete && primary.wordRows && preview.requiresReview && !preview.checkedLayout &&
      !preview.currencyWarning && preview.currency === "PHP" && !preview.participants.length &&
      !preview.splitAllocations.length && !preview.invoiceSuggestion && !preview.discount && !preview.tip && !preview.serviceCharge) {
    const piece = printedPieceBasket(primary.wordRows.map(row => row.text.trim()),
      evidence && typeof evidence === "object" && "pieceRows" in evidence ? evidence.pieceRows : undefined);
    if (piece && (!preview.total || piece.total === preview.total)) {
      // Keep an unreadable row editable. The server can fill its price only
      // when a separate read identifies the same product and the sum agrees.
      const complete = matchPieceBasket(piece, []);
      return {...result,reliable:false,preview:{...preview, merchantName:piece.merchant,
        total:piece.total,items:complete ?? piece.rows,requiresReview:true,itemAmountsNeedReview:true}};
    }
  }
  if (primary?.complete && primary.pagesRead === 1 && primary.totalPages === 1 && primary.wordRows &&
      preview.requiresReview && !preview.disputedSaleDate && !preview.currencyWarning &&
      !preview.discount && !preview.tip && !preview.serviceCharge && !preview.participants.length && !preview.splitAllocations.length) {
    const counted = countedCashRegister(primary.wordRows.map(row=>row.text));
    if (counted && (!preview.total || preview.total === counted.total) && !preview.invoiceSuggestion &&
        (!preview.billDate || preview.billDate.slice(0,10) === counted.date) && !preview.currencyMentions.some(c=>c !== counted.currency)) {
      return {...result,reliable:false,preview:{...preview, currency:counted.currency,currencySource:"receipt_location",
        total:counted.total,billDate:counted.date,items:counted.items,sectionEvidence:counted,requiresReview:true,itemAmountsNeedReview:true}};
    }
    const settlementTotal = pesoCashSettlement(primary.wordRows.map(row => row.text));
    if (settlementTotal && (!preview.total || preview.total === settlementTotal) && !preview.invoiceSuggestion && !preview.currencyMentions.some(c => c !== "PHP")) {
      const lines = pesoSkuLines(primary.wordRows.map(row => row.text), settlementTotal);
      preview = {...preview, ...(lines ? {items:lines} : {}), currency:"PHP", currencySource:"receipt_location", total:settlementTotal,
        requiresReview:true, itemAmountsNeedReview:true};
    }
    const localRegister = /VAT REG TIN:\s*\d{3}-\s*\d{3}-\s*\d{3}-\s*\d{3,5}\b/i.test(primary.text) &&
      /\bPTU NO\./i.test(primary.text) && /\b(?:Manila|Makati|Cebu|Iloilo|Davao)\b/i.test(primary.text) &&
      !preview.currencyMentions.length && !/[$€£¥]|\b(?:USD|EUR|SGD|HKD|AUD|CAD|JPY|KRW)\b/i.test(primary.text);
    const cashSale = (preview.currency === "PHP" || localRegister) && printedCashSale(primary.wordRows.map(row => row.text.trim()));
    if (cashSale && (!preview.total || preview.total === cashSale.total) && !preview.invoiceSuggestion) {
      const view = evidence && typeof evidence === "object" && "dateView" in evidence ? normalizeDeviceTextEvidence(evidence.dateView) : null;
      const date = corroboratedCashierDate(primary, view, preview.billDate);
      const merchant = corroboratedHeadingWord(preview.merchantName, primary.wordRows.map(row => row.text));
      preview = {...preview, ...(merchant ? {merchantName:merchant} : {}), ...(localRegister ? {currency:"PHP",currencySource:"receipt_location" as const} : {}), ...(date ? {billDate:date+"T00:00:00.000Z"} : {}), items:cashSale.items, total:cashSale.total, requiresReview:true, itemAmountsNeedReview:true};
    }
    const register = printedRegisterExtensions(primary.wordRows.map(row => row.text));
    if (register && register.merchant && (!preview.total || preview.total === register.total) &&
        (!preview.billDate || preview.billDate.slice(0,10) === register.date) && (!preview.invoiceSuggestion || preview.invoiceSuggestion.total === register.total)) {
      return {...result, reliable:false, preview:{...preview, merchantName:register.merchant, total:register.total,
        billDate:register.date, currency:register.currency, items:register.items, sectionEvidence:{...register, merchant:register.merchant, printedCurrency:true},
        requiresReview:true, itemAmountsNeedReview:true}};
    }
  }
  if (primary?.complete && primary.opticalLines && currency === "PHP" && preview.currency === "PHP" &&
      preview.requiresReview && !preview.checkedLayout && !preview.currencyWarning &&
      !preview.participants.length && !preview.splitAllocations.length) {
    const document = classifyUnsettledPurchaseDocument(primary.text);
    const basket = (!document || document === "unverified_invoice") && countedPesoColumns(primary.opticalLines);
    if (basket && (!preview.total || preview.total === basket.total) &&
        (!preview.invoiceSuggestion || preview.invoiceSuggestion.total === basket.total)) {
      const evidence = {...basket, currency:"PHP"};
      const rows = [...primary.opticalLines].sort((a,b) => a.box[1] - b.box[1]);
      const seller = repeatedCompanyHeading(rows.map(row => row.text));
      const merchantName = seller && /^(?:sales? inv[o0][i1l]ce|tax invoice)$/i.test(preview.merchantName ?? "")
        ? seller : preview.merchantName;
      return {...result, reliable:false, preview:{...preview, ...basket, merchantName, requiresReview:true,
        itemAmountsNeedReview:true, sectionEvidence:evidence, ...(document ? {invoiceSuggestion:evidence} : {})}};
    }
  }
  if (primary?.complete && primary.wordRows && currency === "PHP" && preview.currency === "PHP" &&
      preview.requiresReview && !preview.currencyWarning && !preview.invoiceSuggestion && !preview.total &&
      !preview.participants.length && !preview.splitAllocations.length) {
    const document = classifyUnsettledPurchaseDocument(primary.text);
    const retail = (!document || document === "unverified_invoice") ? pesoRetailSummary(primary.wordRows) : null;
    if (retail && document === "unverified_invoice" && retail.items) {
      // An invoice can contain readable goods and a payable even when Clover
      // cannot verify settlement. Keep that evidence in the invoice review flow.
      const invoiceSuggestion = {currency:"PHP", total:retail.total, items:retail.items};
      return {...result, reliable:false, preview:{...preview, ...invoiceSuggestion, invoiceSuggestion, sectionEvidence:invoiceSuggestion,
        requiresReview:true, itemAmountsNeedReview:true}};
    }
    if (retail && !document) preview = {...preview, total:retail.total, items:retail.items ?? preview.items,
      requiresReview:true, itemAmountsNeedReview:true,
      sectionEvidence:{currency:"PHP", total:retail.total, ...(retail.items ? {items:retail.items} : {})}};
  }
  if (primary?.complete && primary.wordRows?.length && preview.requiresReview && !preview.currencyWarning &&
      !preview.total && !preview.invoiceSuggestion && !preview.participants.length && !preview.splitAllocations.length &&
      !classifyUnsettledPurchaseDocument(primary.text)) {
    const invoice = paidPesoInvoice(primary.wordRows);
    if (invoice && (!preview.billDate || preview.billDate.slice(0, 10) === invoice.date)) {
      preview = {...preview, total: invoice.total, items: invoice.items, currency: invoice.currency,
        currencySource: "receipt_location", billDate: preview.disputedSaleDate ? preview.billDate : invoice.date + "T00:00:00.000Z",
        requiresReview: true, itemAmountsNeedReview: true,
        sectionEvidence: {currency: invoice.currency, total: invoice.total, items: invoice.items},
        ...(invoice.paid ? {checkedLayout: "reconciled" as const} : {})};
    }
  }
  if (primary?.source === "google_mlkit" && preview.requiresReview && preview.checkedLayout && primary.opticalLines) {
    const merchant = stackedLogoSuggestion(preview.merchantName, primary.opticalLines);
    if (merchant) preview = { ...preview, merchantName: merchant };
  }
  if (primary?.complete && primary.source === "google_mlkit" && preview.checkedLayout && !preview.billDate && !preview.disputedSaleDate &&
      evidence && typeof evidence === "object" && "dateView" in evidence) {
    const view = normalizeDeviceTextEvidence(evidence.dateView);
    const date = view?.complete && view.source === primary.source ? recoverLabeledDate(primary.text, view.text) : null;
    if (date) return {...result, reliable:false, preview:{...preview,billDate:date+"T00:00:00.000Z",requiresReview:true}};
  }
  const settlement = primary?.complete && primary.opticalLines && settledRideSummary(primary.opticalLines);
  if (settlement && !preview.participants.length && !preview.splitAllocations.length) {
    // Preserve the original OCR for audit. Charges inside the component
    // invoices are already included in the settled summary.
    preview = {...preview, merchantName: settlement.merchant ?? preview.merchantName,
      ...(settlement.currency ? {currency: settlement.currency, currencySource: "receipt_location" as const,
        currencyWarning: null, currencyMentions: settlement.printedCurrency ? [settlement.currency] : []} : {}),
      items: settlement.items, total: settlement.total, subtotal: null, tax: null, discount: null,
      tip: null, serviceCharge: null, rounding: null, invoiceSuggestion: undefined,
      reviewOnlyItems: undefined, sectionEvidence: undefined, requiresReview: true};
  }
  return preview === result.preview ? result : { ...result, preview };
}

function parseDeviceBase(evidence: unknown, currency: string) {
  const result = parsePrimaryReceipt(evidence, currency);
  if (!result || result.reliable) return result;
  const primary = tradingHeading(checkedLayout(result.preview),readLocalReceiptOcrText(result.preview.receiptText)??"");
  const preview = evidence && typeof evidence === "object" && "detail" in evidence
    ? recoverDetail(primary, evidence.detail)
    : primary;
  const raw = evidence && typeof evidence==="object" && "primary" in evidence ? normalizeDeviceTextEvidence(evidence.primary)?.text : undefined;
  const baseTable = contextualLabels(tenderEvidence(excludeHeaderCharges(anchoredTable(joinBrokenWords(preview))),raw));
  const secondary=evidence && typeof evidence==="object" && "detail" in evidence ? normalizeDeviceTextEvidence(evidence.detail) : null;
  const invoice=productColumn(shiftedInvoice(baseTable),secondary);
  const summary=counterSummary(secondary?.complete ? cashMenu(counterDate(guestColumn(invoice,secondary),secondary.text),secondary) : invoice);
  const detailText =
    secondary?.complete && secondary.source === "google_mlkit"
      ? orderReceiptOpticalLines(secondary.opticalLines ?? [])
      : "";
  const paired = detailText
    ? secondaryPrint(stockSpelling(summary, detailText), detailText)
    : summary;
  const labels =
    evidence && typeof evidence === "object" && "labelView" in evidence
      ? normalizeDeviceTextEvidence(evidence.labelView)
      : null;
  const table =
    labels?.complete && labels.source === "google_mlkit"
      ? beverageView(
          paired,
          orderReceiptOpticalLines(labels.opticalLines ?? []),
        )
      : paired;
  if(evidence && typeof evidence==="object" && "extensionViews" in evidence)return {...result,preview:reconcileExtensions(table,evidence.extensionViews)};
  if(evidence && typeof evidence==="object" && "badgeViews" in evidence)return {...result,preview:reconcileBadges(table,evidence.badgeViews)};
  return { ...result, preview: evidence && typeof evidence === "object" && "primary" in evidence && "detail" in evidence
    ? reconcileDescriptionColumn(table,evidence.primary,evidence.detail) : table };
}
function parsePrimaryReceipt(evidence:unknown,currency:string) {
  const result=readDeviceReceipt(evidence,currency);
  if(!result?.preview||result.reliable)return result;
  const p=printedContext(result.preview,result.preview.receiptText,undefined,undefined,true);
  const text=readLocalReceiptOcrText(p.receiptText);
  if (!text || p.invoiceSuggestion) return { ...result, preview: p };
  const invoice = printedInvoiceSuggestion(p, text);
  if (invoice) return { ...result, reliable: false, preview: {
    ...invoice, billDate: hasUncertainPhotoDate(p.receiptText) ? null : invoice.billDate,
  }};
  if (classifyUnsettledPurchaseDocument(text)) return { ...result, preview: p };
  const fields=printedFields(p,text);
  const corrected = merchantDomain(
    hasUncertainPhotoDate(p.receiptText)
      ? { ...fields, billDate: p.billDate }
      : datedGuestCheck(fields, text),
    text,
  );
  const optics = readReceiptOpticalEvidence(p.receiptText);
  const section =
    countedInclusiveCash(corrected, text) ??
    sectionTable(corrected, text, optics);
  if (section) return { ...result, reliable: false, preview: section };
  const register = !hasConflictingReceiptTotalReading(optics) && !hasConflictingCashSettlement(text)
    ? registerProof(corrected, text) ?? offsetPriceColumn(corrected,text,optics) : null;
  const sale = register ?? reviewOpticalTable(corrected,text,optics) ?? countedSale(corrected, text) ?? sizeSaleForReview(corrected,text);
  if (sale) return { ...result, reliable: false, preview: {
    ...sale, billDate: hasUncertainPhotoDate(p.receiptText) ? null : sale.billDate,
  }};
  const table = exactCounterTax(corrected, text) ??
    extendedCash(corrected, text) ??
    singlePack(corrected, text) ??
    alternatingFiscal(corrected, text) ??
    cashWithModifiers(corrected, text) ??
    inclusiveStockRows(corrected, text) ??
    offsetMenu(corrected,readReceiptOpticalEvidence(p.receiptText)) ??
    countedMenu(corrected, text) ??
    cashColumn(corrected, text) ??
    balancedColumns(corrected, text) ??
    registerReview(corrected, text);
  if(table && editableReceiptItems(corrected).length && corrected.total){
    // Never replace a complete breakdown just because another table also balances.
    const existing=editableReceiptItems(corrected);
    const same=existing.length===table.items.length && existing.every((i,k)=>Number(i.amount)===Number(table.items[k].amount));
    if(!same || !table.items.every((i,k)=>existing[k].description.trim().startsWith(i.description)))return {...result,preview:cleanMenuGlyphs(corrected)};
  }
  const candidate=cleanMenuGlyphs(table??corrected);
  return {...result,preview:hasUncertainPhotoDate(p.receiptText)?{...candidate,billDate:p.billDate}:candidate};
}
function readDeviceReceipt(evidence: unknown, currency: string) {
  if (!evidence || typeof evidence !== "object" || !("primary" in evidence)) return null;
  const primary = normalizeDeviceTextEvidence(evidence.primary);
  if (!primary?.text) return null;
  const witness = primary.source === "apple_vision" && "witness" in evidence
    ? normalizeDeviceTextEvidence(evidence.witness) : null;
  const paired = witness && "sha256" in evidence ? parseDevicePair(primary, witness, currency) : null;
  if (paired) return {preview:paired, reliable:Boolean((paired.billDate || !primary.opticalLines?.some(line=>singleReceiptDate(line.text))) && !paired.itemAmountsNeedReview &&
    !paired.currencyWarning && editableReceiptItems(paired).length)};
  const lines = primary.opticalLines ?? [];
  const text = !lines.length ? primary.text : primary.source === "google_mlkit"
    ? orderAndroidReceiptLines(lines, primary.wordRows) : orderReceiptOpticalLines(lines);
  const source = encodeLocalReceiptOcr({engine:primary.source, text, opticalLines:lines});
  const original = singleReadReceiptPreview(source, currency);
  const printed = reviewInvoice(original,text,currency) ??
    departments(original,text) ??
    sidewaysTender(original) ??
    inclusiveCash(original,text) ??
    printedMenu(original,text) ??
    settledPrint(original, text) ??
    phoneSubtotal(original, text) ??
    phoneTable(original,text);
  if (printed) return {preview: printed, reliable: false};
  const menu = stationMenu(original, text.trim());
  if (menu) return { preview: menu, reliable: false };
  // An exact scale extension and cash change can recover a bad barcode
  // price offline. Keep it editable and require the independent server read.
  const basket = weightedBasket(text);
  if (basket && original.total === basket.total && original.subtotal === basket.total &&
      original.discount === basket.discount && !original.currencyWarning &&
      !original.tax && !original.serviceCharge && !original.tip && !original.rounding &&
      !original.participants.length && !original.splitAllocations.length && !original.reviewOnlyItems?.length) {
    const heading = text.trim().split(/\r?\n/)[0];
    const merchantName = receiptBoilerplate(original.merchantName) &&
      /^[a-z][a-z *·&'.-]{3,48}$/i.test(heading) && !paymentAsMerchant(heading)
      ? heading : original.merchantName;
    return {preview:{...original, merchantName,
      items:basket.items.map(({description,amount})=>({description,amount})),
      requiresReview:true,itemAmountsNeedReview:true,confidence:Math.min(45,original.confidence)},reliable:false};
  }
  const columns = readUnitColumns(original);
  if (columns) return {preview:columns,reliable:false};
  const preview = recoverWrappedDescriptions(original, lines);
  const matching = (candidate:typeof primary) => {
    if (!candidate.complete || candidate.pagesRead !== 1 || candidate.totalPages !== 1) return false;
    const rows = candidate.opticalLines ?? [];
    const raw = candidate === primary ? text : rows.length ? orderReceiptOpticalLines(rows) : candidate.text;
    if (suggestedUSPurchaseDate(raw) || receiptDateDisagreements(rows).length || classifyUnsettledPurchaseDocument(raw) || hasConflictingCashSettlement(raw) ||
        hasConflictingReceiptTotalReading(rows) || /\b(?:refund|void|discount)\b/i.test(raw)) return false;
    const other = candidate === primary ? preview : singleReadReceiptPreview(
      encodeLocalReceiptOcr({engine:candidate.source,text:raw,opticalLines:rows}),currency);
    if (!other.merchantName || !other.billDate || !other.total || other.currencyWarning || other.itemAmountsNeedReview ||
        !assessReceiptPreviewQuality({...other,requiresReview:false}).reliableForFastPath) return false;
    // Require the printed payable, matching purchases and a second printed
    // payment or subtotal. Keep the original review flags on the editable bill.
    const printed = editablePrintedTotal(raw,rows);
    const corroborated = other.tenders?.some(t=>Number(t.amount)===Number(other.total)) ||
      hasPrintedItemizedTotal(raw,other.total) || printedServiceBreakdown(raw,other);
    const items = editableReceiptItems(other);
    return printed===other.total && corroborated && items.length>0 &&
      other.merchantName===preview.merchantName && other.billDate===preview.billDate &&
      other.currency===preview.currency && other.total===preview.total &&
      JSON.stringify(items)===JSON.stringify(editableReceiptItems(preview));
  };
  const reliable = Boolean(preview === original && matching(primary) && (primary.source==="google_mlkit" ||
    (witness && witness.source===primary.source && matching(witness))));
  // Suggest an OCR-damaged month only on the editable local screen. Never
  // let a repaired digit qualify a purchase for the trusted device shortcut.
  if (!reliable && !preview.billDate && preview.total && readDamagedMenuRegister(text, lines) && !receiptDateDisagreements(lines).length &&
      !lines.some(line=>singleReceiptDate(line.text))) {
    const stamps = text.match(/^.*\bdate\s*:.*$/gim) ?? [];
    const damaged = stamps.length === 1 && /^(?:receipt|recept|purchase|sale) date:\s*(20\d{2})[.\/-](1)\s*[iIl|][.\/-](\d{2})(?:\s|$)/i.exec(stamps[0]);
    if (damaged) {
      const date = damaged[1]+"-"+damaged[2]+"1-"+damaged[3];
      if (Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date))
        return {preview:{...preview,billDate:date,requiresReview:true,confidence:Math.min(preview.confidence,45)},reliable:false};
    }
  }
  return {preview: reliable ? preview : contactHeading(phonePrintHints(preview, text), text), reliable};
}

// Missing participants and an absent printed date can be resolved locally.
// Spend a visual request only for unresolved purchase evidence.
// A balanced tender slip can still have a payment label in place of the shop.
export function paymentAsMerchant(name?:string|null) {
  return receiptBoilerplate(name) || /^(?:eft\s+)?(?:debit|credit)\s+(?:card|tend(?:er)?|pay(?:ment)?)\b|\b(?:debit|credit)\s+card[a-z]{0,2}$/i.test(name?.trim() ?? "");
}

export function needsReceiptPhotoBackup(preview:ReceiptPreviewResult) {
  const text=readLocalReceiptOcrText(preview.receiptText) ?? preview.receiptText;
  // A return policy below settlement is not a refund transaction.
  const policyFree = withoutSurveyDisclaimer(text).replace(/^(?:strictly +)?no (?:cash )?refund[s]?[.! ]*$/gim, "");
  if(classifyUnsettledPurchaseDocument(text) || /\b(?:void|refund)\b/i.test(policyFree)) return false;
  const quality=assessReceiptPreviewQuality({...preview,requiresReview:false});
  if (paymentAsMerchant(preview.merchantName) || receiptNonMerchantText(preview.merchantName ?? null, text)) return true;
  // Skip the paid read only for an exact printed merchant and an
  // independently balanced cash extension. Keep uncertain dates routed.
  const lines = readReceiptOpticalEvidence(preview.receiptText);
  if (receiptDateDisagreements(lines).length) return true;
  const exactCash = preview.merchantName?.toLowerCase() === text.trim().split(/\r?\n/, 1)[0].trim().toLowerCase() &&
    preview.items[0]?.description.toLowerCase() !== preview.merchantName?.toLowerCase() &&
    singleCashExtension(text) && matchesExactCashExtension(text, preview) &&
    !hasConflictingReceiptTotalReading(lines);
  return !preview.merchantName || !!preview.currencyWarning || preview.currency==="MIXED" ||
    (!!preview.itemAmountsNeedReview && !exactCash && !matchesPrintedCashTable(text,preview) && !matchesExtendedRegister(text,preview) && !matchesCountedTaxTable(text,preview)) || !editableReceiptItems(preview).length ||
    quality.issues.some(issue=>issue!=="date missing") ||
    (!preview.billDate && (getExplicitEvidenceDates(text).length > 0 ||
      lines.some(line=>singleReceiptDate(line.text))));
}

// A narrow description column can wrap onto a second line while quantity
// and price stay on the first. Require the next known purchase below it,
// and no competing price on the continuation. Never change the amounts.
export function recoverWrappedDescriptions(
  preview: ReceiptPreviewResult,
  lines: OpticalTextLine[],
): ReceiptPreviewResult {
  if (preview.items.length === 1 && preview.items[0].amount === preview.total) {
    const item = preview.items[0];
    const description = joinedReceiptWord(item.description, preview.total, preview.currency, lines);
    if (description) return {...preview, items:[{...item,description}], requiresReview:true,
      itemAmountsNeedReview:true, confidence:Math.min(45,preview.confidence)};
  }
  if (
    lines.length > 350 ||
    preview.items.length < 2 ||
    preview.items.length > 80 ||
    !editableReceiptItems(preview).length
  )
    return preview;
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const mid = (line: OpticalTextLine) => (line.box[1] + line.box[3]) / 2;
  let changed = false;
  const items = preview.items.map((item, i) => {
    const next = preview.items[i + 1];
    if (!next) return item;
    const heads = lines.filter(
      (l) => norm(item.description) === norm(l.text) || norm(item.description) === norm(l.text) + " 1",
    );
    if (heads.length !== 1) return item;
    const head = heads[0],
      height = head.box[3] - head.box[1];
    if (height <= 0) return item;
    const same = lines.filter((l) => l.box[0] > head.box[2] && Math.abs(mid(l) - mid(head)) < height * 0.65);
    const qty = same.filter((l) => l.text.trim() === "1");
    if (qty.length !== 1 || same.length !== 2) return item;
    const price = same.find((l) => l !== qty[0])!;
    if (
      !/^\d{1,3}(?:,\d{3})*(?:\.\d{2})?$/.test(price.text.trim()) ||
      Number(price.text.replace(/,/g, "")) !== Number(item.amount)
    )
      return item;
    const below = lines.filter(
      (l) => mid(l) > mid(head) + height * 0.65 && mid(l) < mid(head) + height * 2.05,
    );
    if (below.length !== 1) return item;
    const continuation = below[0];
    if (
      Math.abs(continuation.box[0] - head.box[0]) > height ||
      continuation.box[2] >= qty[0].box[0] ||
      (continuation.confidence ?? 0) < 0.65 ||
      !/^[\p{L}][\p{L} '&-]{1,40}$/u.test(continuation.text) ||
      /\b(?:tax|vat|total|subtotal|cash|paid|service|discount|change|card|payment|tip|void|refund|balance)\b/i.test(
        continuation.text,
      )
    )
      return item;
    if (
      !lines.some(
        (l) =>
          mid(l) > mid(continuation) + height * 0.55 &&
          mid(l) < mid(continuation) + height * 1.9 &&
          Math.abs(l.box[0] - head.box[0]) <= height &&
          (norm(next.description) === norm(l.text) || norm(next.description) === norm(l.text) + " 1"),
      )
    )
      return item;
    changed = true;
    return { ...item, description: head.text.trim() + " " + continuation.text.trim() };
  });
  return changed
    ? { ...preview, items, requiresReview: true, confidence: Math.min(65, preview.confidence) }
    : preview;
}
