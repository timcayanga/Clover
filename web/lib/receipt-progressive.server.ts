import { countedCashRegister, pesoSkuLines, printedRegisterExtensions, printedCashSale } from "../../shared/printed-register-extensions";
import {printedPieceBasket, countedPesoColumns, repeatedCompanyHeading} from "../../shared/ph-receipt-sections";
import { settledRideSummary } from "../../shared/receipt-payment-summary";
import { receiptFieldPixels, receiptContentRegion } from "./receipt-field-route";
import { restoreReceiptBand } from "./local-receipt-ocr-envelope";
import { recoverDamagedPriceColumns, tippedCardSale } from "./receipt-unit-extensions";
import { approvedTaxiFare, taxiTerminalSale, skuVatSale, catalogCashBasket } from "./receipt-priced-goods";
import { repeatedSkuSale } from "./receipt-counted-table";
import { cashDecimalEvidence } from "./receipt-checked-visual.server";
import { orderReceiptOpticalLines } from "./local-receipt-ocr-envelope";
import {tenderTable,sameTenderAcrossViews} from "./receipt-register-proof";
import {hasConflictingReceiptTotalReading} from "./local-receipt-ocr-envelope";
import { sidewaysRegister, paidSurveyOrder, canadianTill } from "./receipt-optical-recovery";
import { withoutExchangePolicy } from "./receipt-counted-sale";
import {supportedPhoneTable} from "./receipt-balanced-columns";
import { withoutSurveyDisclaimer } from "./receipt-promotional-footer";
import { cashlessGstTable } from "./receipt-cashless-gst";
import { tripBreakdown } from "./receipt-trip-breakdown";
import { corroboratedHeadingWord } from "./receipt-merchant-heading";
import { cashierDateBand, corroboratedCashierDate, singlePrintedPurchaseDate } from "./receipt-date-evidence";
import { corroboratesTaxTable, readGuestCheck } from "./receipt-tax-columns";
import { corroboratedMenuSpelling } from "./receipt-word-wrap";
import { normalizeDeviceTextEvidence } from "../../shared/device-text-evidence";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { pairedCashEvidence, matchesCountedTaxTable, matchesExtendedRegister, matchesPrintedCashTable } from "./receipt-printed-table";
import { needsReceiptPhotoBackup } from "./device-receipt";
import { readReviewedMenuPhoto } from "./reviewed-menu-photo";
import { readReceiptOpticalEvidence } from "./local-receipt-ocr-envelope";
import { editableReceiptItems } from "../../shared/split-bill-experience";
import { hasConflictingCashSettlement, hasPrintedItemizedTotal, readChargedReceiptTable } from "./receipt-item-table";
import { parseReceiptPhotoText } from "./split-bill";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getR2Client, getLocalImportObjectPath, uploadObject } from "./s3";
import { getEnv } from "./env";
import { receiptInkPreview } from "./receipt-stripe.server";
import { getBoundedImportImagePreview } from "./import-image-validation.server";
import { readLocalReceiptImage, type LocalReceiptOcrTimings } from "./local-receipt-ocr.server";
import type { ReceiptPreviewResult } from "./split-bill";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { completeChargedReceipt, hasUncertainPhotoDate, recoverWrappedDescriptions, parseDeviceReceipt, singleReadReceiptPreview } from "./device-receipt";
export { canSaveReceiptForReview, completeChargedReceipt, singleReadReceiptPreview } from "./device-receipt";
import { getClearLocalPhotoRejection } from "./financial-upload-scope";

export type ReceiptDraft = {
  draftId: string;
  fileName: string;
  mimeType: string;
  attemptId: string;
  receiptStorageKey: string;
  refining: boolean;
  preview: ReceiptPreviewResult;
  reliableForScopedSplit: boolean;
};

export function receiptDraftId(bytes: Uint8Array, currency: string) {
  return createHash("sha256").update("receipt-v1:" + currency + ":").update(bytes).digest("hex");
}

export function billAttemptForReceipt(draftId: string, scope: string) {
  const hex = createHash("sha256").update(draftId + ":" + scope).digest("hex");
  return [hex.slice(0,8), hex.slice(8,12), "5"+hex.slice(13,16), "8"+hex.slice(17,20), hex.slice(20,32)].join("-");
}

export async function readReceiptObject(key: string) {
  try {
    if (process.env.NODE_ENV !== "production") return await readFile(getLocalImportObjectPath(key));
    const obj = await getR2Client().send(new GetObjectCommand({Bucket:getEnv().R2_BUCKET_NAME, Key:key}));
    return Buffer.from(await obj.Body!.transformToByteArray());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as Error).name === "NoSuchKey") return null;
    throw error;
  }
}

export async function cachedReceiptDraft(prefix: string) {
  let data = await readReceiptObject(prefix + ".final.json");
  if (!data) {
    data = await readReceiptObject(prefix + ".early.json");
  }
  if (!data) return null;
  const draft = JSON.parse(data.toString()) as ReceiptDraft;
  // Older drafts may have discarded the total when its printed label was
  // damaged. Reconcile the stored transcript without starting another scan.
  if ((!draft.preview.total || !draft.preview.items.length) && readLocalReceiptOcrText(draft.preview.receiptText)) {
    const repaired = singleReadReceiptPreview(draft.preview.receiptText, draft.preview.currency);
    const menu = readReviewedMenuPhoto(readReceiptOpticalEvidence(draft.preview.receiptText), readLocalReceiptOcrText(draft.preview.receiptText)!, true);
    if (menu && (!draft.preview.total || repaired.total === draft.preview.total) && repaired.total === menu.total && repaired.merchantName === menu.merchantName && repaired.currency === draft.preview.currency) {
      return {...draft, preview:repaired, refining:false, readyForReviewableBill:false, reliableForScopedSplit:false};
    }
    if (!draft.preview.total && repaired.merchantName === draft.preview.merchantName && repaired.currency === draft.preview.currency &&
        repaired.total && editableReceiptItems(repaired).length && readChargedReceiptTable(readLocalReceiptOcrText(repaired.receiptText)!)?.total === repaired.total) {
      draft.preview = {...repaired, billDate:repaired.billDate === draft.preview.billDate ? repaired.billDate : null, requiresReview:true, confidence:Math.min(45, repaired.confidence)};
      return {...draft, refining:false, readyForReviewableBill:false, reliableForScopedSplit:false};
    }
  }
  if (draft.preview.items.length < 2 && draft.preview.receiptText && draft.preview.total) {
    const parsed = parseReceiptPhotoText(draft.preview.receiptText, draft.preview.currency);
    if (parsed.total === draft.preview.total && parsed.currency === draft.preview.currency &&
        parsed.merchantName === draft.preview.merchantName && completeChargedReceipt(parsed)) {
      draft.preview = {...draft.preview, items:parsed.items, subtotal:parsed.subtotal, serviceCharge:parsed.serviceCharge};
    }
  }
  if (draft.preview.billDate && hasUncertainPhotoDate(draft.preview.receiptText) &&
      singleReadReceiptPreview(draft.preview.receiptText, draft.preview.currency).billDate !== draft.preview.billDate) {
    return { ...draft, refining:false, preview:{...draft.preview, billDate:null, requiresReview:true,
      confidence:Math.min(45, draft.preview.confidence)}, readyForReviewableBill:false, reliableForScopedSplit:false };
  }
  // Previous clients may poll a partial photo draft. Serve its saved evidence
  // for manual review without scheduling another recognition or changing a bill.
  if (draft.refining) return { ...draft, refining:false, preview:{...draft.preview, requiresReview:true},
    readyForReviewableBill:false, reliableForScopedSplit:false };
  return draft;
}

export async function storeReceiptDraft(prefix: string, draft: ReceiptDraft) {
  const key = prefix + (draft.refining ? ".early.json" : ".final.json");
  const body = Buffer.from(JSON.stringify(draft));
  if (process.env.NODE_ENV === "production") return uploadObject(key, body, "application/json");
  const target = getLocalImportObjectPath(key);
  const temporary = target + "." + randomUUID();
  await mkdir(dirname(target), {recursive:true});
  try {
    await writeFile(temporary, body);
    await rename(temporary, target);
  } finally {
    await rm(temporary, {force:true});
  }
}

function matchedDeviceRead(evidence: unknown, currency: string, bytes: Uint8Array) {
  if (!evidence || typeof evidence !== "object" || !("primary" in evidence) ||
      !("sha256" in evidence) || typeof evidence.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(evidence.sha256) ||
      evidence.sha256 !== createHash("sha256").update(bytes).digest("hex")) return null;
  return parseDeviceReceipt(evidence, currency);
}

export function reconciledDeviceBill(evidence: unknown, currency: string, bytes: Uint8Array) {
  return deviceBillRead(evidence, currency, bytes)?.verified ?? null;
}

export function deviceBillRead(evidence: unknown, currency: string, bytes: Uint8Array) {
  const parsed = matchedDeviceRead(evidence, currency, bytes);
  if (!parsed) return null;
  if (!parsed.reliable && !parsed.preview.currencyWarning && parsed.preview.currency === "PHP" &&
      evidence && typeof evidence === "object" && "primary" in evidence) {
    const optical = normalizeDeviceTextEvidence(evidence.primary);
    const preview = parsed.preview;
    if (optical?.complete && optical.pagesRead === 1 && optical.totalPages === 1 && optical.wordRows &&
        !preview.invoiceSuggestion && !preview.participants.length && !preview.splitAllocations.length &&
        !preview.discount && !preview.tip && !preview.serviceCharge) {
      const counted = countedCashRegister(optical.wordRows.map(row=>row.text));
      if (counted && preview.sectionEvidence?.total === counted.total && preview.billDate === counted.date &&
          JSON.stringify(preview.items) === JSON.stringify(counted.items)) {
        const stamp = optical.wordRows.find(row=>/^\d{2}\/\d{2}\/\d{4}\(/.test(row.text));
        if (stamp && stamp.box[1] > .06 && stamp.box[1] < .60) return {verified:null,suggestion:null,
          regional:{preview,field:{field:"merchant" as const,top:0,bottom:stamp.box[1]}}};
      }
      const skuRows = preview.total && pesoSkuLines(optical.wordRows.map(row => row.text),preview.total);
      if (skuRows && !preview.currencyWarning && JSON.stringify(skuRows) === JSON.stringify(preview.items)) {
        return {verified:null,suggestion:preview,skuRows,skuTextRows:optical.wordRows.map(row => row.text)};
      }
      const cashSale = printedCashSale(optical.wordRows.map(row => row.text.trim()));
      if (cashSale && preview.total === cashSale.total && JSON.stringify(preview.items) === JSON.stringify(cashSale.items)) {
        const band = cashierDateBand(optical);
        if (band && preview.billDate && !preview.disputedSaleDate) {
          const view = "dateView" in evidence ? normalizeDeviceTextEvidence(evidence.dateView) : null;
          const original = singlePrintedPurchaseDate(band.row.text);
          const date = corroboratedCashierDate(optical, view, original);
          if (date && preview.billDate.slice(0,10) === date &&
              corroboratedHeadingWord(optical.wordRows[0]?.text, optical.wordRows.map(row => row.text)) === preview.merchantName &&
              preview.merchantName && !hasConflictingReceiptTotalReading(optical.opticalLines ?? [])) {
            return {verified:preview,suggestion:null};
          }
          if (date && preview.billDate.slice(0,10) === date)
            return {verified:null, suggestion:null, spelling:preview, cashSale, cashierDate:date};
          if (preview.merchantName) return {verified:null,suggestion:null,regional:{preview,
            field:{field:"date" as const,top:band.top,bottom:band.bottom}}};
        }
        return {verified:null, suggestion:null, spelling:preview, cashSale};
      }
    }
    if (optical?.complete && optical.totalPages === 1 && optical.pagesRead === 1 && optical.wordRows &&
        preview.sectionEvidence?.merchant && !preview.disputedSaleDate && !preview.currencyWarning &&
        !preview.discount && !preview.tip && !preview.serviceCharge && !preview.splitAllocations.length &&
        !preview.participants.length && !hasConflictingReceiptTotalReading(optical.opticalLines ?? [])) {
      const register = printedRegisterExtensions(optical.wordRows.map(row => row.text));
      if (register?.merchant && register.merchant === preview.merchantName && register.date === preview.billDate &&
          register.total === preview.total && JSON.stringify(register.items) === JSON.stringify(preview.items)) {
        const rows = optical.wordRows;
        const first = rows.findIndex(row => /^\d{2}\/\d{2}\/\d{4}\s+\d{1,2}:\d{2}/.test(row.text.trim())) + 1;
        const items = rows.slice(first, first + register.items.length);
        // A correct extension cannot establish that every printed letter was
        // recognized. Ask for the item band only when its OCR is uncertain.
        const top = Math.max(0, Math.min(...items.map(row => row.box[1])) - 0.005);
        const bottom = Math.min(1, Math.max(...items.map(row => row.box[3])) + 0.005);
        // Joined word rows have no confidence of their own. Use the native
        // text boxes inside the item band, excluding the numeric price column.
        const uncertain = optical.opticalLines?.some(line => line.box[1] >= top && line.box[3] <= bottom &&
          /\p{L}/u.test(line.text) && line.confidence != null && line.confidence < 0.8);
        if (uncertain && bottom > top && bottom - top < 0.65) return {verified:null, suggestion:null,
          regional:{preview, field:{field:"items" as const, top, bottom}}};

        return {verified:preview, suggestion:null};
      }
    }
    if (optical?.complete && optical.pagesRead === 1 && optical.totalPages === 1 && optical.opticalLines &&
        preview.invoiceSuggestion && preview.sectionEvidence?.items?.length && preview.merchantName && preview.billDate &&
        !preview.disputedSaleDate && !preview.discount && !preview.tip && !preview.serviceCharge &&
        !preview.participants.length && !preview.splitAllocations.length &&
        !/\b(?:void|refund|outstanding|unpaid|pending|provisional)\b/i.test(optical.text)) {
      const raw = [...optical.opticalLines].sort((a,b) => a.box[1] - b.box[1]);
      const basket = countedPesoColumns(raw);
      const head = raw.find(r => /^ite[mn]$/i.test(r.text.trim()));
      const foot = raw.find(r => /^items purchased\s*:$/i.test(r.text.trim()));
      const dates = optical.wordRows?.map(r => /^date:\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\b/i.exec(r.text.trim())).filter(m => !!m);
      const stamp = dates?.length === 1 && Number(dates[0][1]) > 12 &&
        [dates[0][3],dates[0][2].padStart(2,"0"),dates[0][1].padStart(2,"0")].join("-");
      if (basket && head && foot && stamp && preview.billDate.startsWith(stamp) &&
          preview.merchantName === repeatedCompanyHeading(raw.map(r => r.text)) &&
          preview.total === basket.total && JSON.stringify(preview.items) === JSON.stringify(basket.items) &&
          foot.box[1] - head.box[1] > .08 && foot.box[1] - head.box[1] < .75) {
        return {verified:null, suggestion:null, regional:{preview,field:{field:"items" as const,
          top:Math.max(0, head.box[1]-.01),bottom:Math.min(1,foot.box[1]+.006)}}};
      }
    }
    const piece = optical?.complete && optical.pagesRead === 1 && optical.totalPages === 1 && optical.wordRows &&
      printedPieceBasket(optical.wordRows.map(row => row.text.trim()), "pieceRows" in evidence ? evidence.pieceRows : undefined);
    if (!piece && optical?.complete && optical.totalPages === 1 && optical.wordRows &&
        optical.wordRows.some(r=>/^Qty of ite[mn]\(s\) purchased:/i.test(r.text.trim())) &&
        optical.wordRows.some(r=>/^T[oa]tal Tender\s+/i.test(r.text.trim())) &&
        !parsed.preview.invoiceSuggestion && !parsed.reliable) {
      return {verified:null,suggestion:null,spelling:parsed.preview, fiscalRows:optical.wordRows.map(r=>r.text.trim())};
    }
    if (piece) {
      const raw = optical?.opticalLines;
      const top = raw?.find(c => /^Transaction Number/i.test(c.text));
      const foot = raw?.find(c => /^Items Purchased/i.test(c.text));
      const stamp = optical.wordRows?.map(c => /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+\d{1,2}:\d{2}\b/.exec(c.text.trim())).filter(m=>!!m);
      const date = stamp?.length === 1 && Number(stamp[0][2]) > 12 &&
        [stamp[0][3],stamp[0][1].padStart(2,"0"),stamp[0][2].padStart(2,"0")].join("-");
      if (top && foot && date && preview.billDate?.startsWith(date) && !preview.disputedSaleDate &&
          preview.merchantName === piece.merchant && preview.total === piece.total &&
          !preview.discount && !preview.tip && !preview.serviceCharge && !preview.participants.length &&
          !preview.splitAllocations.length && piece.rows.filter(r=>!r.amount).length <= 1 &&
          foot.box[1]-top.box[1] > .07 && foot.box[1]-top.box[1] < .62) {
        return {verified:null,suggestion:null,regional:{preview,piece,field:{field:"items" as const,
          top:Math.max(0,top.box[1]-.008),bottom:Math.min(1,foot.box[3]+.008)}}};
      }
      return {verified:null, suggestion:null, spelling:parsed.preview, piece};
    }
  }
  if (parsed.preview.invoiceSuggestion) return {verified:null,suggestion:null,spelling:undefined,invoiceOnly:parsed.preview};
  if (parsed.reliable) return { verified: parsed.preview, suggestion: null };
  if (
    !evidence ||
    typeof evidence !== "object" ||
    !("primary" in evidence)
  )
    return null;
  const primary = normalizeDeviceTextEvidence(evidence.primary);
  if (!primary?.complete || primary.pagesRead !== 1 || primary.totalPages !== 1) return null;
  const preview = parsed.preview;
  const text = readLocalReceiptOcrText(preview.receiptText) ?? preview.receiptText;
  const ride = primary.opticalLines && settledRideSummary(primary.opticalLines);
  if (ride?.merchantRegion && ride.currency === preview.currency && ride.total === preview.total &&
      ride.merchant === preview.merchantName && ride.rideTime.length === 1 && preview.billDate &&
      singlePrintedPurchaseDate(ride.rideTime[0].replace(/(\d)(?:st|nd|rd|th)\b/gi, "$1")) === preview.billDate &&
      !preview.disputedSaleDate && !preview.currencyWarning && !preview.participants.length &&
      !preview.splitAllocations.length && JSON.stringify(ride.items) === JSON.stringify(preview.items) &&
      !/\b(?:unpaid|pending|refund(?:ed)?|void(?:ed)?|cancell?ed)\b/i.test(primary.text)) {
    if (ride.corroboratedOperator)
      return {verified: {...preview, requiresReview: true}, suggestion: null};
    return {verified: null, suggestion: null, regional: {preview, field: ride.merchantRegion}};
  }
  if ("witness" in evidence && evidence.witness != null) {
    const witness = normalizeDeviceTextEvidence(evidence.witness);
    // Two enhancement passes on one photo remain one source. Retain the
    // original geometry for regional OCR without promoting a disputed read.
    if (!witness?.complete || witness.source !== primary.source || witness.totalPages !== 1 ||
        !primary.opticalLines?.length || classifyUnsettledPurchaseDocument(text) ||
        getClearLocalPhotoRejection({text,fileName:"receipt.jpg",fileType:"image/jpeg"}) ||
        /\b(?:void|refund)\b/i.test(withoutSurveyDisclaimer(withoutExchangePolicy(text)))) return null;
    return {verified:null,suggestion:null,fieldEvidence:preview};
  }
  const sections = preview.sectionEvidence;
  if (preview.currencySource !== "user_default" && sections?.items?.length && sections.merchant && sections.date && sections.total &&
      sections.currency === preview.currency && sections.merchant === preview.merchantName &&
      sections.date === preview.billDate && sections.total === preview.total &&
      !preview.disputedSaleDate && !preview.currencyWarning && primary.opticalLines?.length &&
      !hasConflictingReceiptTotalReading(primary.opticalLines) &&
      !classifyUnsettledPurchaseDocument(text) &&
      sections.items.length===preview.items.length && sections.items.every((v,i)=>
        v.description===preview.items[i].description && v.amount===preview.items[i].amount) &&
      sections.items.reduce((n,v)=>n+Math.round(Number(v.amount)*100),0)===Math.round(Number(sections.total)*100)) {
    return {verified:preview,suggestion:null};
  }
  // Preserve an independently reconciled terminal or itemized register
  // preview. The original bytes must match, and the receipt must show the
  // merchant, purchase date and payment. The bill remains editable.
  if (preview.checkedLayout && preview.requiresReview && preview.itemAmountsNeedReview &&
      !preview.disputedSaleDate && !preview.currencyWarning &&
      primary.wordRows?.length && primary.opticalLines?.length && preview.billDate &&
      !/\b(?:unpaid|declined|refund|partial|void|reversed|cancelled|outstanding)\b/i.test(text) &&
      !hasConflictingReceiptTotalReading(primary.opticalLines)) {
    const rows = primary.wordRows.map(row=>row.text.trim());
    const fare = preview.currency === "AUD" ? approvedTaxiFare(preview,rows) : null;
    const terminal = preview.currency === "CAD" ? taxiTerminalSale(preview,rows) : null;
    const sku = preview.currency === "EGP" ? skuVatSale({...preview,billDate:null},rows) : null;
    const card = preview.currency === "CAD" ? tippedCardSale({...preview,billDate:null},rows) : null;
    // Route the itemized ride locally only with an explicit currency code,
    // settled tender, printed merchant and a single independently readable date.
    const trip = rows.some(row => row.startsWith("Trip fare " + preview.currency + " ")) &&
      !classifyUnsettledPurchaseDocument(text) ? tripBreakdown({...preview, merchantName:null}, rows) : null;
    // Only skip the online reader for a complete cash sale with an optical
    // merchant heading, an unambiguous printed date and an exact basket.
    const catalog = preview.currency === "EGP" && !classifyUnsettledPurchaseDocument(text) &&
      primary.opticalLines.some(line => line.text === preview.merchantName && line.box[1] < 0.3 &&
        line.confidence != null && line.confidence >= 0.8)
      ? catalogCashBasket(preview, rows) : null;
    // Skip a second read only when the register itself supplies the brand,
    // date, item extensions and the cash settlement. Start with empty header
    // fields so the check cannot echo the proposed merchant or date.
    if (preview.currency === "EGP" && !classifyUnsettledPurchaseDocument(text) &&
        rows.some(row => /^thank you for shopping(?: at)?$/i.test(row))) {
      const basket = recoverDamagedPriceColumns({...preview, merchantName: null, billDate: null}, rows);
      if (basket?.merchantName && basket.merchantName === preview.merchantName &&
          (basket.billDate ?? singlePrintedPurchaseDate(rows.join("\n"))) === preview.billDate &&
          basket.total === preview.total && JSON.stringify(basket.items) === JSON.stringify(preview.items)) {
        return { verified: preview, suggestion: null };
      }
    }
    // Ride statements distinguish the service date in the heading from the
    // payment timestamp. Require both to agree before skipping online reading.
    if (/^here.s your receipt for your ride/i.test(rows[1] ?? "") &&
        !classifyUnsettledPurchaseDocument(text)) {
      const ride = tripBreakdown({...preview, merchantName: null, billDate: null}, rows);
      const stamps = rows.flatMap(row => [...row.matchAll(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\s+(?:[01]?\d|2[0-3]):[0-5]\d\b/g)]);
      if (ride?.merchantName && ride.merchantName === preview.merchantName && ride.billDate === preview.billDate &&
          stamps.length === 1 && rows.some(row => /^(?:trip|trijp) fare /i.test(row) && row.includes(" " + preview.currency + " "))) {
        const [year, month, day] = preview.billDate.slice(0,10).split("-").map(Number);
        const [a, b, y] = stamps[0].slice(1).map(Number);
        if ((y < 100 ? 2000 + y : y) === year && ((a === month && b === day) || (a === day && b === month)) &&
            ride.total === preview.total && ride.tip === preview.tip && JSON.stringify(ride.items) === JSON.stringify(preview.items)) {
          return {verified: preview, suggestion: null};
        }
      }
    }
    const checked = fare ?? terminal ?? sku ?? card ?? trip ?? catalog;
    const cashMeter = fare && rows.some(row => /^\**\s*cash receipt$/i.test(row)) && fare.merchantName === preview.merchantName &&
      rows.some(row => row.toLowerCase().endsWith("you for using " + preview.merchantName?.toLowerCase()));
    // Thermal receipts can split a storefront logo across the two lines
    // immediately above TAX INVOICE. A card purchase must independently
    // repeat the same payable and the printed date must be unambiguous.
    const logoEnd = rows[2]?.toLowerCase() === "thank you for using " + preview.merchantName?.toLowerCase() ? 3 : 2;
    const meterLogo = fare && rows[logoEnd]?.replace(/\s/g, "").toLowerCase() === "taxinvoice" &&
      /^[A-Z]{2,4}$/.test(rows[0]) && /^[\p{L}][\p{L}’-]{3,24}$/u.test(rows[1]) &&
      (rows[0] + " " + rows[1]).toLowerCase() === preview.merchantName?.toLowerCase() &&
      rows.some(row => row.toUpperCase() === "PURCHASE AUD " + preview.total) &&
      rows.some(row => /^date\s*\/\s*time\b/i.test(row));
    const dateSeen = fare ? (rows.some(row=>row.startsWith(preview.billDate!.slice(0,10).replace(/-/g,"/")+" ")) ||
      ((cashMeter || meterLogo) && singlePrintedPurchaseDate(rows.join("\n")) === preview.billDate)) :
      card ? card.billDate === preview.billDate && card.merchantName === preview.merchantName :
      sku ? sku.billDate === preview.billDate :
      (terminal || catalog || (trip && trip.merchantName === preview.merchantName && trip.tip === preview.tip)) &&
        singlePrintedPurchaseDate(rows.join("\n")) === preview.billDate;
    if (checked && dateSeen && (cashMeter || meterLogo || rows.some(row=>row.toLowerCase() === preview.merchantName?.toLowerCase())) &&
        JSON.stringify(checked.items) === JSON.stringify(preview.items) && checked.total === preview.total) {
      return {verified:preview,suggestion:null};
    }
  }
  if (
    classifyUnsettledPurchaseDocument(text) ||
    /\b(?:void|refund)\b/i.test(withoutSurveyDisclaimer(withoutExchangePolicy(text))) ||
    getClearLocalPhotoRejection({ text, fileName: "receipt.jpg", fileType: "image/jpeg" })
  )
    return null;
  const detail =
    "detail" in evidence ? normalizeDeviceTextEvidence(evidence.detail) : null;
  const cashText =
    preview.checkedLayout === "reconciled" &&
    detail?.complete &&
    detail.opticalLines?.length &&
    !hasConflictingReceiptTotalReading(detail.opticalLines)
      ? (cashDecimalEvidence(
          text,
          orderReceiptOpticalLines(detail.opticalLines),
          preview.total,
        ) ?? text)
      : text;
  // Exact arithmetic does not resolve a damaged storefront heading.
  const faintHeading =
    preview.checkedLayout &&
    primary.opticalLines?.some(
      (line) =>
        line.text.length >= 12 &&
        line.text.trim() === preview.merchantName?.trim() &&
        (line.confidence ?? 1) < 0.65,
    );
  // Only use a hash-matched, independently balanced reconstruction for editable review.
  // These markers are rebuilt by parseDeviceReceipt from hash-bound optical
  // evidence. Keep the reconstructed editable table instead of replacing it
  // with an independent read. Never authorize a group allocation from it.
  if (
    (preview.reviewedSectionEvidence || preview.checkedLayout === "reconciled") && !faintHeading &&
    primary.opticalLines?.length &&
    preview.requiresReview &&
    preview.itemAmountsNeedReview &&
    preview.merchantName &&
    preview.billDate &&
    !preview.disputedSaleDate &&
    !preview.currencyWarning &&
    !hasUncertainPhotoDate(preview.receiptText) &&
    !hasConflictingReceiptTotalReading(primary.opticalLines) &&
    !preview.reviewOnlyItems?.length &&
    !preview.invoiceSuggestion &&
    preview.total &&
    !hasConflictingCashSettlement(cashText) &&
    editableReceiptItems(preview).reduce(
      (sum, i) => sum + Math.round(Number(i.amount) * 100),
      0,
    ) === Math.round(Number(preview.total) * 100)
  ) {
    return { verified: preview, suggestion: null };
  }
  if (primary.wordRows?.length && primary.opticalLines?.length &&
      !preview.currencyWarning && !hasConflictingReceiptTotalReading(primary.opticalLines) &&
      !hasConflictingCashSettlement(text) && repeatedSkuSale(preview, primary.wordRows.map(row => row.text.trim()))) {
    return { verified: preview, suggestion: null };
  }
  const till = primary.opticalLines?.length && canadianTill(preview,text);
  if (till && !hasUncertainPhotoDate(preview.receiptText) && JSON.stringify(till.items)===JSON.stringify(preview.items)) return {verified:till,suggestion:null};
  const paid = primary.opticalLines?.length && paidSurveyOrder(preview,text);
  if (paid && !hasUncertainPhotoDate(preview.receiptText)) return {verified:paid,suggestion:null};
  const sideways = sidewaysRegister(preview, primary.opticalLines ?? []);
  if (sideways && !hasUncertainPhotoDate(preview.receiptText) && sideways.total === preview.total && sideways.merchantName === preview.merchantName &&
      JSON.stringify(sideways.items) === JSON.stringify(preview.items)) {
    return { verified: sideways, suggestion: null };
  }

  if (primary.complete && primary.opticalLines?.length && detail?.complete && detail.opticalLines?.length &&
      preview.billDate && detail.opticalLines.some(line=>line.text.trim()===preview.billDate!.slice(0,10)) &&
      !detail.opticalLines.some(line=>/^\d{4}-\d{2}-\d{2}$/.test(line.text.trim()) && line.text.trim()!==preview.billDate!.slice(0,10)) &&
      !hasConflictingReceiptTotalReading(detail.opticalLines) &&
      !hasUncertainPhotoDate(preview.receiptText) && !hasConflictingCashSettlement(text) &&
      !hasConflictingReceiptTotalReading(primary.opticalLines) &&
      sameTenderAcrossViews(preview,primary.opticalLines,detail.opticalLines)) {
    return {verified:{...preview,requiresReview:true,itemAmountsNeedReview:true,confidence:Math.min(45,preview.confidence)},suggestion:null};
  }
  // Rebuild a tender-backed table from the hash-matched transcript. Other
  // layouts still benefit from independent server spelling and date checks.
  if (primary.complete && primary.opticalLines?.length && preview.billDate && preview.merchantName &&
      !hasUncertainPhotoDate(preview.receiptText) && !hasConflictingCashSettlement(text) &&
      !hasConflictingReceiptTotalReading(primary.opticalLines) &&
      /^(?:PAYMENTS|Credit Card|Debit Card|Cashless|TOTAL-TAX)\b/im.test(text)) {
    const checked = tenderTable(preview, text);
    if (checked && checked.total === preview.total && checked.merchantName === preview.merchantName &&
        JSON.stringify(checked.items) === JSON.stringify(preview.items)) {
      return {verified:checked,suggestion:null};
    }
  }
  if (primary.opticalLines?.length && supportedPhoneTable(preview,text)) return {verified:preview,suggestion:null};
  // The hash-bound register transcript proves the arithmetic and tender.
  // Skip another read, but never skip review or infer a confirmed split.
  const card = primary.opticalLines?.length && preview.currency === "SGD" && !preview.currencyWarning
    ? cashlessGstTable(text) : null;
  if (card && preview.requiresReview && preview.itemAmountsNeedReview &&
      preview.total === card.total && preview.billDate === card.billDate &&
      preview.merchantName === card.merchantName && preview.items.length === card.items.length &&
      card.items.every((item,i) => preview.items[i].description === item.description && preview.items[i].amount === item.amount)) {
    return { verified: preview, suggestion: null };
  }
  if (
    (matchesPrintedCashTable(text, preview) ||
      (preview.billDate &&
        (matchesExtendedRegister(text, preview) || matchesCountedTaxTable(text, preview)))) &&
    !needsReceiptPhotoBackup(preview)
  ) {
    return { verified: { ...preview, requiresReview: true }, suggestion: null };
  }
  // Preserve partial optical evidence during an OCR outage. It must never
  // qualify for fast acceptance or suppress the ordinary consent checks.
  // Names can still be corroborated after the server reads the prices.
  // Never promote a text-only reading to a financial fallback.
  if (!preview.total && !preview.items.length)
    return primary.opticalLines?.length ? {verified:null,suggestion:null,spelling:preview} : null;
  return {
    verified: null,
    suggestion: {
      ...preview,
      confidence: Math.min(45, preview.confidence),
      requiresReview: true,
      itemAmountsNeedReview: true,
    },
  };
}

// Keep an independently balanced device breakdown if the server only
// found the same payable and possibly a strict subset of the purchases.
// Never combine conflicting tables. Retain both readings for review.
export function recoverDeviceItems(
  server: ReceiptPreviewResult,
  phone?: ReceiptPreviewResult | null,
  spelling?: ReceiptPreviewResult | null,
): ReceiptPreviewResult {
  if (
    phone?.total &&
    !server.total &&
    !server.items.length &&
    !server.reviewOnlyItems?.length &&
    !phone.items.length &&
    server.currency === "IDR" &&
    phone.currency === "IDR" &&
    (!phone.billDate || !server.billDate || phone.billDate === server.billDate) &&
    !server.currencyWarning &&
    !phone.currencyWarning &&
    ![server, phone].some(
      (p) =>
        p.tax || p.serviceCharge || p.discount || p.tip || p.rounding || p.receiptType === "wallet_transfer",
    )
  ) {
    const a = readLocalReceiptOcrText(phone.receiptText),
      b = readLocalReceiptOcrText(server.receiptText);
    const table =
      a && b && !classifyUnsettledPurchaseDocument(a) && !classifyUnsettledPurchaseDocument(b)
        ? pairedCashEvidence(a, b)
        : null;
    if (
      table &&
      table.total === phone.total &&
      (!server.subtotal || table.total === server.subtotal) &&
      (!phone.subtotal || table.total === phone.subtotal)
    ) {
      const merchantName = table.items.some(
        (i) => i.description.toLowerCase() === server.merchantName?.toLowerCase(),
      )
        ? null
        : server.merchantName;
      return {
        ...server,
        ...table,
        merchantName,
        subtotal: table.total,
        deviceItemEvidence: phone.receiptText,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(45, server.confidence, phone.confidence),
      };
    }
  }
  const witness = phone ?? spelling;
  if (
    witness &&
    server.currency === "IDR" &&
    witness.currency === server.currency &&
    !server.currencyWarning &&
    !witness.currencyWarning &&
    server.receiptType !== "wallet_transfer" &&
    witness.receiptType !== "wallet_transfer" &&
    server.items.length &&
    server.items.length <= 80 &&
    (!server.billDate || !witness.billDate || server.billDate === witness.billDate)
  ) {
    const text = readLocalReceiptOcrText(witness.receiptText);
    const lines = readReceiptOpticalEvidence(witness.receiptText);
    const sameTotal =
      !witness.total ||
      witness.total === server.total ||
      (Number(witness.total) * 1000 === Number(server.total) &&
        !!text &&
        text
          .split(/\r?\n/)
          .some(
            (row) =>
              /^\d{1,3}(?:[.,]\d{3})+$/.test(row) && Number(row.replace(/[.,]/g, "")) === Number(server.total),
          ));
    if (
      sameTotal &&
      text &&
      text.length <= 20000 &&
      !classifyUnsettledPurchaseDocument(text) &&
      !/\b(?:void|refund|cancelled)\b/i.test(text)
    ) {
      const items = server.items.map((item) => {
        const name = corroboratedMenuSpelling(item.description, item.amount, text, lines);
        return name ? { ...item, description: name } : item;
      });
      if (items.some((item, i) => item !== server.items[i])) {
        server = {
          ...server,
          items,
          deviceItemEvidence: witness.receiptText,
          requiresReview: true,
          itemAmountsNeedReview: true,
          confidence: Math.min(45, server.confidence),
        };
      }
    }
  }
  if (
    !phone ||
    !phone.items.length ||
    (server.total && server.total !== phone.total) ||
    (server.merchantName && phone.merchantName &&
      server.merchantName.trim().toLowerCase() !== phone.merchantName.trim().toLowerCase()) ||
    server.currency !== phone.currency ||
    server.currency === "MIXED" ||
    server.currencyWarning ||
    phone.currencyWarning ||
    server.discount ||
    phone.discount ||
    server.receiptType === "wallet_transfer" ||
    phone.receiptType === "wallet_transfer"
  )
    return server;
  for (const key of [
    "billDate",
    "documentNumber",
    "subtotal",
    "tax",
    "tip",
    "serviceCharge",
    "rounding",
  ] as const) {
    if (server[key] && server[key] !== phone[key]) return server;
  }
  // An OCR worker can return a valid envelope with no text. Keep the
  // hash-bound phone suggestion editable, including its original evidence.
  if (!server.total) {
    const text = readLocalReceiptOcrText(server.receiptText) ?? server.receiptText;
    if (text.trim() || server.items.length || server.merchantName || server.billDate) return server;
    return {
      ...phone,
      receiptText: server.receiptText,
      deviceItemEvidence: phone.receiptText,
      backupParser: server.backupParser,
      confidence: Math.min(45, phone.confidence),
      requiresReview: true,
      itemAmountsNeedReview: true,
    };
  }
  if (server.items.length && server.items.length < phone.items.length) {
    // Every observed row must occur in the phone basket at least as often.
    // Repeated prices alone cannot identify products.
    if (editableReceiptItems(server).length) return server;
    const key = (item: ReceiptPreviewResult["items"][number]) =>
      JSON.stringify([item.description.trim().toLowerCase(), item.amount]);
    const remaining = new Map<string,number>();
    for (const item of phone.items) remaining.set(key(item),(remaining.get(key(item)) ?? 0)+1);
    for (const item of server.items) {
      const count = remaining.get(key(item));
      if (!count) return server;
      remaining.set(key(item),count-1);
    }
  } else if (server.items.length) {
    if (
      server.items.length !== phone.items.length ||
      server.items.some((item, i) => item.amount !== phone.items[i].amount)
    )
      return server;
    const extended = recoverWrappedDescriptions(server, readReceiptOpticalEvidence(phone.receiptText));
    return extended === server ? server : { ...extended, deviceItemEvidence: phone.receiptText };
  }
  for (const read of [server, phone]) {
    const text = readLocalReceiptOcrText(read.receiptText) ?? read.receiptText;
    if (
      classifyUnsettledPurchaseDocument(text) ||
      hasConflictingCashSettlement(text) ||
      /\b(?:void|refund|cancelled)\b/i.test(text) ||
      !hasPrintedItemizedTotal(text, server.total)
    )
      return server;
  }
  if (
    phone.items.some(
      (i) =>
        !i.description.trim() ||
        !(Number(i.amount) > 0) ||
        /^(?:total|subtotal|tax|cash|change|card|payment|paid|gcash|service charge)(?:\b|_)/i.test(
          i.description,
        ),
    ) ||
    !editableReceiptItems(phone).length
  )
    return server;
  return {
    ...server,
    items: phone.items,
    subtotal: phone.subtotal,
    tax: phone.tax,
    tip: phone.tip,
    serviceCharge: phone.serviceCharge,
    rounding: phone.rounding,
    deviceItemEvidence: phone.receiptText,
    confidence: Math.min(45, server.confidence, phone.confidence),
    requiresReview: true,
    itemAmountsNeedReview: true,
  };
}

export async function firstReceiptRead(bytes: Uint8Array, name: string, type: string, currency: string, timings?: LocalReceiptOcrTimings, oriented?: Awaited<ReturnType<typeof getBoundedImportImagePreview>>, mobileGeometry?: ReceiptPreviewResult | null) {
  const original = oriented ?? await getBoundedImportImagePreview(bytes);
  const boxes = mobileGeometry ? readReceiptOpticalEvidence(mobileGeometry.receiptText) : [];
  const region = boxes.length && !receiptQuarterTurn(boxes) && !receiptUpsideDown(boxes) ? receiptContentRegion(boxes) : null;
  const frame = region ? receiptFieldPixels(region,original) : original;
  const reading = await readLocalReceiptImage(await receiptInkPreview(frame).catch(() => frame), timings);
  const source = reading && region ? restoreReceiptBand(reading, Math.floor(original.height*region.top)/original.height,
    frame.height/original.height) : reading;
  if (!source) return { source, preview: null };
  const text = readLocalReceiptOcrText(source) ?? source;
  const rejection = getClearLocalPhotoRejection({text, fileName:name, fileType:type});
  if (rejection) throw rejection;
  return { source, preview: singleReadReceiptPreview(source, currency) };
}

// A displaced server tax line can still be independently verified against
// the ordered phone table. Preserve both readings and keep allocation gated.
export function corroboratedGuestCheck(
  server: ReceiptPreviewResult,
  phone?: ReceiptPreviewResult | null,
) {
  if (
    !phone ||
    !server.merchantName ||
    server.merchantName !== phone.merchantName
  )
    return null;
  for (const read of [server, phone]) {
    if (
      read.currency !== "USD" ||
      read.currencyWarning ||
      read.tip ||
      read.discount ||
      read.rounding ||
      read.serviceCharge ||
      read.participants.length ||
      read.splitAllocations.length ||
      hasUncertainPhotoDate(read.receiptText)
    )
      return null;
  }
  const local = readLocalReceiptOcrText(phone.receiptText);
  const remote = readLocalReceiptOcrText(server.receiptText);
  if (
    !local ||
    !remote ||
    hasConflictingCashSettlement(local) ||
    hasConflictingCashSettlement(remote) ||
    classifyUnsettledPurchaseDocument(local) ||
    classifyUnsettledPurchaseDocument(remote)
  )
    return null;
  const check = readGuestCheck(local);
  if (
    !check ||
    check.serviceCharge ||
    check.items.length < 2 ||
    (phone.total && phone.total !== check.total) ||
    (server.total &&
      server.total !== check.total &&
      server.total !== check.tax) ||
    !corroboratesTaxTable(
      remote,
      check.items,
      check.subtotal,
      check.tax,
      check.total,
    )
  )
    return null;
  const billDate = singlePrintedPurchaseDate(local);
  if (
    !billDate ||
    singlePrintedPurchaseDate(remote) !== billDate ||
    (server.billDate && server.billDate !== billDate) ||
    (phone.billDate && phone.billDate !== billDate)
  )
    return null;
  if (
    ![local, remote].every((text) =>
      text
        .split(/\r?\n/)
        .slice(0, 5)
        .some((line) => line.trim() === server.merchantName),
    )
  )
    return null;
  return {
    ...server,
    ...check,
    billDate,
    deviceItemEvidence: phone.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, server.confidence),
  };
}

// A quarter-turned slip has tall word boxes and a horizontal band of
// prices. Require the total label opposite that band before rotating.
export function receiptQuarterTurn(
  lines: ReturnType<typeof readReceiptOpticalEvidence>,
) {
  const vertical = lines.filter(
    (l) => l.box[3] - l.box[1] > 2 * (l.box[2] - l.box[0]),
  );
  if (vertical.length < 8 || vertical.length < lines.length * 0.6) return 0;
  const prices = vertical.filter((l) => /^\$?\d+[.,]\d\d$/.test(l.text.trim()));
  const labels = vertical.filter((l) =>
    /\b(?:subtotal|total|amount due)\b/i.test(l.text),
  );
  if (!labels.length) return 0;
  const y = (l: (typeof lines)[number]) => (l.box[1] + l.box[3]) / 2;
  if (prices.length < 4) {
    // Short amounts can be nearly square on a sideways photo. Require a
    // narrow price band and three separately aligned financial labels.
    const amounts = lines.filter(l => /^[$£€₱]?\d+[.,]\d\d$/.test(l.text.trim()) &&
      l.box[3] - l.box[1] > l.box[2] - l.box[0]);
    if (amounts.length < 4) return 0;
    const ys = amounts.map(y);
    if (Math.max(...ys) - Math.min(...ys) > 0.15) return 0;
    const angle = ys.every(v => v < 0.4) ? 90 : ys.every(v => v > 0.6) ? 270 : 0;
    if (!angle) return 0;
    const x = (l: (typeof lines)[number]) => (l.box[0] + l.box[2]) / 2;
    const aligned = vertical.filter(l => (angle === 90 ? y(l) > 0.55 : y(l) < 0.45) &&
      amounts.some(price => Math.abs(x(price) - x(l)) < 0.025));
    const anchors = [/\b(?:subtotal|total|amount due)\b/i, /^tax\b/i, /^(?:cash|paid|change)\b/i]
      .map(pattern => aligned.find(l => pattern.test(l.text.trim())));
    if (anchors.some(l => !l)) return 0;
    const positions = anchors.map(l => x(l!)).sort((a,b) => a-b);
    return positions[1]-positions[0] > 0.025 && positions[2]-positions[1] > 0.025 ? angle : 0;
  }
  if (prices.every((l) => y(l) < 0.4) && labels.some((l) => y(l) > 0.55))
    return 90;
  if (prices.every((l) => y(l) > 0.6) && labels.some((l) => y(l) < 0.45))
    return 270;
  // A separate paid amount can be centered under the receipt. Accept one
  // outlier only with Product and Price headings on opposite sides, a
  // tightly aligned column and no price in the product column.
  const column = (position: (line: (typeof lines)[number]) => number) => {
    const band = prices.map(position).filter(n => n < 0.4);
    return band.length >= 4 && band.length >= prices.length - 1 &&
      Math.max(...band) - Math.min(...band) < 0.08 &&
      prices.every(l => position(l) < 0.55) &&
      labels.some(l => position(l) > 0.55) &&
      vertical.some(l => /^product$/i.test(l.text.trim()) && position(l) > 0.55) &&
      vertical.some(l => /^price$/i.test(l.text.trim()) && Math.abs(position(l) - band[0]) < 0.08);
  };
  if (column(y)) return 90;
  if (column(l => 1 - y(l))) return 270;
  return 0;
}
// Some phone recognizers read upside-down text but return boxes in the
// original image coordinates. Require a reversed footer, a matching
// settlement column, and multiple product prices below the total.
export function receiptUpsideDown(
  lines: ReturnType<typeof readReceiptOpticalEvidence>,
) {
  const y = (l: (typeof lines)[number]) => (l.box[1] + l.box[3]) / 2;
  const right = lines.filter((l) => l.box[0] > 0.45);
  const totals = right.filter((l) => /^total\b/i.test(l.text.trim()));
  if (totals.length !== 1 || y(totals[0]) > 0.35) return false;
  const total = y(totals[0]);
  const prices = lines.filter(
    (l) => l.box[2] < 0.45 && /^[$£€₱]?\d+[.,]\d\d$/.test(l.text.trim()),
  );
  const aligned = (l: (typeof lines)[number]) =>
    prices.some((p) => Math.abs(y(p) - y(l)) < 0.035);
  return (
    aligned(totals[0]) &&
    right.some((l) => /^tax\b/i.test(l.text) && y(l) > total && aligned(l)) &&
    right.some(
      (l) =>
        /^(?:change|cash|credit|paid)\b/i.test(l.text) &&
        y(l) < total &&
        aligned(l),
    ) &&
    prices.filter((l) => y(l) > total + 0.1).length >= 3 &&
    lines.some((l) => y(l) < total && /\bthank (?:you|u)\b/i.test(l.text)) &&
    lines.some(
      (l) =>
        y(l) > 0.65 && /\b(?:server|cashier|order|table|check)\b/i.test(l.text),
    )
  );
}

export function invertedPhoneReceipt(phone?: ReceiptPreviewResult | null) {
  if (!phone) return false;
  const lines = readReceiptOpticalEvidence(phone.receiptText);
  return !receiptQuarterTurn(lines) && receiptUpsideDown(lines);
}

export async function orientedReceiptImage(
  bytes: Uint8Array,
  phone?: ReceiptPreviewResult | null,
) {
  // Keep this bounded RGB buffer within the request. OCR posts a copy to
  // its worker, so the consent-gated image fallback can reuse the pixels.
  const image = await getBoundedImportImagePreview(bytes);
  if (!phone) return image;
  const lines = readReceiptOpticalEvidence(phone.receiptText);
  const angle = receiptQuarterTurn(lines) || (receiptUpsideDown(lines) ? 180 : 0);
  if (!angle) return image;
  const { data, width, height } = image;
  const { default: sharp } = await import("sharp");
  const pixels = await sharp(data, { raw: { width, height, channels: 3 } })
    .rotate(angle)
    .raw()
    .toBuffer();
  return angle === 180 ? { data: pixels, width, height } : { data: pixels, width: height, height: width };
}
