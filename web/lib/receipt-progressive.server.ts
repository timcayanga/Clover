import type { OpticalTextLine } from "../../shared/device-text-evidence";
import { hasConflictingReceiptTotalReading } from "./local-receipt-ocr-envelope";
import { hasConflictingCashSettlement } from "./receipt-item-table";
import { readReviewedMenuPhoto, reviewedMenuDescriptions } from "./reviewed-menu-photo";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getR2Client, getLocalImportObjectPath, uploadObject } from "./s3";
import { getEnv } from "./env";
import { getBoundedImportImagePreview } from "./import-image-validation.server";
import { readLocalReceiptImage, type LocalReceiptOcrTimings } from "./local-receipt-ocr.server";
import { assessReceiptPreviewQuality, receiptOptics, suggestedReviewedPurchaseDate, hasReconciledOpticalSettlement, parseBillDateFromText, parseReceiptPhotoText, type ReceiptPreviewResult } from "./split-bill";
import { readLocalReceiptOcrText, singleReceiptDate, receiptDateDisagreements, readReceiptOpticalEvidence } from "./local-receipt-ocr-envelope";
import { editableReceiptItems } from "../../shared/split-bill-experience";
import { reconcilesReviewedDiscountPhoto, reconcilesPreTaxServiceCharge, hasPrintedItemizedTotal, readChargedReceiptTable } from "./receipt-item-table";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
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

export async function firstReceiptRead(bytes: Uint8Array, name: string, type: string, currency: string, timings?: LocalReceiptOcrTimings) {
  const source = await readLocalReceiptImage(await getBoundedImportImagePreview(bytes), timings);
  if (!source) return { source, preview: null };
  const text = readLocalReceiptOcrText(source) ?? source;
  const rejection = getClearLocalPhotoRejection({text, fileName:name, fileType:type});
  if (rejection) throw rejection;
  return { source, preview: singleReadReceiptPreview(source, currency) };
}

function hasUncertainPhotoDate(source: string, evidence = readReceiptOpticalEvidence(source)) {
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
function editablePrintedTotal(text: string, lines: OpticalTextLine[]) {
  if (classifyUnsettledPurchaseDocument(text) || hasConflictingReceiptTotalReading(lines) ||
      hasConflictingCashSettlement(text) || /\b(?:refund|void)\b/i.test(text)) return null;
  const labels = text.split(/\r?\n/).filter(line =>
    /^\s*(?:grand total|bill total|amount due|total(?: amount| due| paid)?)\b/i.test(line) &&
    !/^\s*total (?:items|quantity|qty)\b/i.test(line));
  const amounts = labels.map(line => line.match(
    /^\s*(?:grand total|bill total|amount due|total(?: amount| due| paid)?)\s*[:：]?\s*(?:[A-Z]{3}\s*|[₱$€£¥])?(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})\s*$/i
  )).map(match => match && match[1].replace(/,/g, "") + "." + match[2]);
  const amount = amounts[0];
  return amount && Number(amount) > 0 && amounts.every(value => value === amount) ? amount : null;
}

export function singleReadReceiptPreview(source: string, currency: string) {
  const text = readLocalReceiptOcrText(source) ?? source;
  const optics = receiptOptics(source);
  const parsed = parseReceiptPhotoText(source, currency, optics);
  const lines = optics.evidence;
  const menu = parsed.currency !== "MIXED" && !parsed.currencyWarning
    ? readReviewedMenuPhoto(lines, text, true) : null;
  const dated = lines.filter(line => singleReceiptDate(line.text));
  const timestamp = dated.length === 1 && (dated[0].dateDigitsClear || dated[0].dateDigitsCorroborated) && /^(?:0?[1-9]|1[012])\/(?:1[3-9]|2\d|3[01])\/\d{2}(?:\d{2})?\s+\d{1,2}:\d{2}\s*[AP]M$/i.test(dated[0].text.trim())
    ? dated[0].text : null;
  const preview: typeof parsed = menu ? {...parsed, ...menu, billDate:parsed.billDate ?? (timestamp ? parseBillDateFromText(timestamp) : null), requiresReview:true, confidence:Math.min(65,parsed.confidence)} : parsed;
  const preTaxProof = preview.total && reconcilesPreTaxServiceCharge(text, preview.total);
  const reconciled = Boolean(preview.total && preview.currency !== "MIXED" &&
    !classifyUnsettledPurchaseDocument(text) && (menu || hasPrintedItemizedTotal(text, preview.total) ||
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
    ? editablePrintedTotal(text, lines) : null;
  const damagedTable = preview.itemAmountsNeedReview;
  const timestampSuggestion = menu && damagedTable && dated.length === 1 && dated[0].timestampSuggestion
    ? parseBillDateFromText(dated[0].timestampSuggestion) : null;
  const clearPurchaseDate = timestamp && !dateUncertain && dated[0].dateDigitsClear
    ? parseBillDateFromText(timestamp) : null;
  return { ...preview, items:reviewedMenuDescriptions(preview.merchantName, preview.items),
    billDate:timestampSuggestion ?? (damagedTable && !dated[0]?.dateDigitsCorroborated ? clearPurchaseDate : paperDate),
    total:reconciled ? preview.total : printedSuggestion,
    ...(printedSuggestion ? {itemAmountsNeedReview:true} : {}),
    confidence:reconciled && !dateUncertain && !damagedTable ? preview.confidence : Math.min(45, preview.confidence),
    requiresReview:Boolean(preview.requiresReview || preTaxProof || !reconciled || dateUncertain || !preview.merchantName),
    receiptText:source };
}
