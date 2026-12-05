import { normalizeDeviceTextEvidence } from "../../shared/device-text-evidence";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { matchesCountedTaxTable, matchesExtendedRegister, matchesPrintedCashTable } from "./receipt-printed-table";
import { needsReceiptPhotoBackup } from "./device-receipt";
import { readReviewedMenuPhoto } from "./reviewed-menu-photo";
import { readReceiptOpticalEvidence } from "./local-receipt-ocr-envelope";
import { editableReceiptItems } from "../../shared/split-bill-experience";
import { readChargedReceiptTable } from "./receipt-item-table";
import { parseReceiptPhotoText } from "./split-bill";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getR2Client, getLocalImportObjectPath, uploadObject } from "./s3";
import { getEnv } from "./env";
import { getBoundedImportImagePreview } from "./import-image-validation.server";
import { readLocalReceiptImage, type LocalReceiptOcrTimings } from "./local-receipt-ocr.server";
import type { ReceiptPreviewResult } from "./split-bill";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { completeChargedReceipt, hasUncertainPhotoDate, parseDeviceReceipt, singleReadReceiptPreview } from "./device-receipt";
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
  const parsed = matchedDeviceRead(evidence, currency, bytes);
  if (!parsed) return null;
  if (parsed.reliable) return parsed.preview;
  if (!evidence || typeof evidence !== "object" || !("primary" in evidence) ||
      ("witness" in evidence && evidence.witness != null)) return null;
  const primary = normalizeDeviceTextEvidence(evidence.primary);
  if (!primary?.complete || primary.pagesRead !== 1 || primary.totalPages !== 1) return null;
  const preview = parsed.preview;
  const text = readLocalReceiptOcrText(preview.receiptText) ?? preview.receiptText;
  if (classifyUnsettledPurchaseDocument(text) || /\b(?:void|refund)\b/i.test(text) ||
      getClearLocalPhotoRejection({text, fileName:"receipt.jpg", fileType:"image/jpeg"})) return null;
  if ((matchesPrintedCashTable(text, preview) || (preview.billDate && (matchesExtendedRegister(text, preview) || matchesCountedTaxTable(text, preview)))) && !needsReceiptPhotoBackup(preview)) {
    return {...preview, requiresReview:true};
  }
  return null;
}

export async function firstReceiptRead(bytes: Uint8Array, name: string, type: string, currency: string, timings?: LocalReceiptOcrTimings) {
  const source = await readLocalReceiptImage(await getBoundedImportImagePreview(bytes), timings);
  if (!source) return { source, preview: null };
  const text = readLocalReceiptOcrText(source) ?? source;
  const rejection = getClearLocalPhotoRejection({text, fileName:name, fileType:type});
  if (rejection) throw rejection;
  return { source, preview: singleReadReceiptPreview(source, currency) };
}
