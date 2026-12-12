import { corroboratedQuantitySale, fiscalRegisterSale, pesoFuelSale, salesHeaderDate, skuHeaderFields, visualUnitRegister } from "@/lib/receipt-fiscal-register";
import {pesoTransitFare, matchPieceBasket, boundedFiscalBasket, type PieceBasket} from "../../../../../shared/ph-receipt-sections";
import { type ReceiptFieldRegion, receiptContentRegion, receiptFieldRoute, receiptFieldPage, receiptFieldPixels, applyFieldText, scopedRegisterLabels, scopedReceiptResult } from "@/lib/receipt-field-route";
import { preserveReceiptSections } from "../../../../../shared/receipt-section-evidence";
import { receiptReviewFocus } from "@/lib/receipt-section-read";
import {supportsDirectReview} from "@/lib/receipt-layout";
import {recoverWitnessedBasket} from "@/lib/receipt-layout-visual";
import { corroboratePrintedMerchant, corroborateRegister, includedVatService, keepPrintedLabels } from "@/lib/receipt-register-visual.server";
import {contextualLabels} from "@/lib/receipt-context-repair";
import { recoverWrappedVisual, recoverPrintedStore, recoverGrossExtensions, recoverCardExtensions, corroborateCheckedPrint, retainCheckedReview, hasCheckedQuantities, hasCheckedBreakdown } from "@/lib/receipt-checked-visual.server";
import { reconcileInvoiceHeader } from "@/lib/receipt-section-table";
import { trimMerchantAddress } from "@/lib/receipt-printed-context";
import { corroboratedSummary } from "@/lib/receipt-register-proof";
import { extendedVatInvoice } from "@/lib/receipt-invoice-view";
import { namedTaxItem, pairedOpticalSale, preservePrintedLabels } from "@/lib/receipt-optical-recovery";
import { guardVisualPayable, registerTimestamp, retainRegionalPrint, printedInvoiceSuggestion, pairedCountedSale, retainCountedEvidence, retainTaxLabel, frenchSaleDay } from "@/lib/receipt-counted-sale";
import { pairedCounterTax, corroborateRegisterDay } from "@/lib/receipt-counter-tax";
import { venueRegister, surveyCheck, retainTenderCurrency, countedGuest } from "@/lib/receipt-guest-register.server";
import { retainPrintedUnits, pairedExtendedCash, cashWithModifiers, pairedStockRows, pairedRegisterReview } from "@/lib/receipt-register-review";
import { pricedMenu } from "@/lib/receipt-priced-menu";
import { pairedPostage } from "@/lib/receipt-postage";
import { readReceiptOpticalEvidence as photoLines } from "@/lib/local-receipt-ocr-envelope";
import { crossRegister, reconcilePhotoEvidence, retainOffsetMenu } from "@/lib/receipt-cross-register.server";
import {printedContext} from "@/lib/receipt-printed-context";
import { withTableDetail } from "@/lib/receipt-heading.server";
import { needsStrongerPhotoRead, retainSaleEvidence, sidewaysTender, printedSummary, printedMenu, pairedMenuPrint, reviewInvoice, incompleteOrder, pairedRegisterExtensions, settledPrint, crossCheckFresh } from "@/lib/receipt-fresh-table";
import { slantedRegister } from "@/lib/receipt-slanted-register";
import { recoverMarginTip } from "@/lib/receipt-margin-tip";
import { preferVerifiedStorefront, reviewNumberedStorefront } from "@/lib/receipt-cross-read";
import { inclusiveRandBasket, retainPaidCounterTotal, pairedSoldItems, mixedMenuTax } from "@/lib/receipt-register-recap";
import { emphasizeMissingHeading, registerInkBox, missingRegisterBox } from "@/lib/receipt-heading.server";
import { pairedTaxLadder, reviewCashNet, reviewCountedOptions } from "@/lib/receipt-reviewed-table";
import { pairedPrintedTable, reviewHeaderAndGlyphs, reviewDenseRegister, reviewCardRegister, reviewPrintedLedger, pairedNetExtensions, reviewRegisterFields, reviewVerifiedBasket } from "@/lib/receipt-verified-basket";
import { pairedSeatCheck, pairedCounterMode, reviewPrintedCharges, reviewProductGlyphs, reviewPrintedDetails } from "@/lib/receipt-printed-details";
import { reviewMerchantPosition, reviewBottleUnit } from "@/lib/receipt-register-spelling";
import { pairedOptionMenu } from "@/lib/receipt-register-recap";
import { reviewSupportedSaleDay, reviewRegisterYear } from "@/lib/receipt-contact-date";
import { pairedVenueBasket } from "@/lib/receipt-bounded-basket";
import { pairedPickupTable, recoverDepartmentCheck } from "@/lib/receipt-pickup-table";
import { restoreRegisterSpelling } from "@/lib/receipt-register-spelling";
import { pairedDiscountTable, pairedNetPrices } from "@/lib/receipt-net-price";
import { pairedCanadianSale, suggestReversedDate, rejectDisputedSaleYear, suggestContactDatedSale } from "@/lib/receipt-contact-date";
import { recoverNumberedCoupon, recoverPrintedFees, reviewedRegisterPreview } from "@/lib/receipt-service-summary";
import { pairedMenuPrice, backedMenuPrice } from "@/lib/receipt-price-evidence";
import {recoverInclusiveRegister,recoverShiftedRegister,recoverWeightedBalance,recoverClippedRegister,recoverRegisterColumn,recoverRegisterSavings,settledWarehouse,reviewRegisterNumbers} from "@/lib/receipt-register-savings";
import {pairedUnitColumns} from "@/lib/receipt-unit-columns";
import {pairedCounterMeal,restoreMenuDetails} from "@/lib/receipt-menu-continuations";
import { pairedCounterSubtotal, normalizePricedSides, retainDisputedTax, reviewTrailingCredit, reviewDisplacedTable } from "@/lib/receipt-reviewed-table";
import { recoverTableLabels, recoverCompTable, restorePrintedBrand, partialRegisterItems, pairedOpenFood, receiptNonMerchant, pairedSaleDetails, pairedInvoiceTable, excludeMarginFragments, excludeReceiptMetadata, pairedMenuLayout, pairedShopLines, pairedMenuQualifiers, repeatedRegisterLabels, supportedShop, separateMenuExtensions, pairedNumberedMeals, recoverJoinedPrice, reviewFinalRead, crossReadHeading, recoverFadedCheck, recoverGuestCheck, simplifyMenuIndexes, restoreMenuCounts, pairedFoodCheck } from "@/lib/receipt-cross-read";
import { recoverBoundedBasket } from "@/lib/receipt-bounded-basket";
import { recoverPairedDue } from "@/lib/receipt-paired-due";
import { pairedTakeout } from "@/lib/receipt-paired-takeout";
import { reconcilePrintedCost, recoverOrderedCosts } from "@/lib/receipt-printed-cost";
import { restorePackSizes, recoverRoundedTaxTable } from "@/lib/receipt-priced-labels";
import { pairedLeadingPrices } from "@/lib/receipt-leading-price";
import { pairedInclusiveGrid, pairedServiceColumns, pairedSterlingStatement, pairedSterlingTable, recoverCodedServiceTable } from "@/lib/receipt-sterling-table";
import { pairedTimedCheck, recoverQuantityTable } from "@/lib/receipt-quantity-table";
import { retailTender } from "@/lib/receipt-retail-recap";
import { recoverCounterChoices, pairedMealBundles, pairedMenuChoices, pairedPrintedColumns, pairedServiceMenu, retainPrintedCounts, trimImpossibleHeader } from "@/lib/receipt-paired-columns";
import { corroboratePrintedColumns, corroborateTaxDepartments } from "@/lib/receipt-column-corroboration";
import { pairedInclusiveVat, recoverFrenchRegister, recoverGrossPriceTable } from "@/lib/receipt-inclusive-vat";
import { pairedBarcodeSale, pairedGstTable, recoverCountedGst } from "@/lib/receipt-paired-gst";
import { recoverAmountDue, recoverInclusiveFee, recoverPostTenderTip, recoverTimedCheck } from "@/lib/receipt-amount-due";
import { recoverExtendedCheck } from "@/lib/receipt-extended-check";
import { pairedMenuTerms, alignLastMenuPrice, matchingFeeSummary, matchingSingleCardSale, pairedGuestTable, pairedMenuCheck, pairedMenuSpelling, retainMenuModifiers } from "@/lib/receipt-menu-check";
import { pairedCardRecap, reviewCurrencyRecap } from "@/lib/receipt-paired-recap";
import { pairedInclusiveGst } from "@/lib/receipt-inclusive-gst";
import { corroboratedRegisterDay } from "@/lib/receipt-date-evidence";
import { pairedHeader, reviewFaintHeading, reviewDamagedHeading } from "@/lib/receipt-paired-header";
import { recoverPricedProof } from "@/lib/receipt-priced-proof";
import { recoverWitnessedSummary } from "@/lib/receipt-witnessed-summary";
import { pairedGiftActivation, pairedDiningOrder, pairedNetSale, pairedRegisterPreview, recoverSingleRegisterTotal, recoverCodedBasket, preservePrintedCharges, corroborateRegisterLabels, matchingLevyReceipt, recoverRegisterRecap, reconcilePrintedExtensions } from "@/lib/receipt-register-reconciliation";
import { corroboratePurchaseTimestamp, corroborateMerchant, reconcileDetachedRegister, corroboratedTaxCorrection, matchingPrintedBasket, singleTakeout, recoverOrderedColumns, restorePrintedDescriptions } from "@/lib/receipt-ordered-lines";
import { previewsPerMinute } from "@/lib/qa-upload-policy";
import { firstFinancialReader, decideImportParserRoute } from "@/lib/import-parser-routing";
import { normalizeRegionalPreferences } from "@/lib/regional-preferences";
import { classifyUnsettledPurchaseDocument } from "@/lib/purchase-document-payment";
import { mergeReceiptBackup } from "@/lib/receipt-backup-preview";
import { canUseLocalReceiptPreview } from "@/lib/receipt-item-table";
import { getClearLocalPhotoRejection, getUploadRejectionDetails, NonFinancialUploadError } from "@/lib/financial-upload-scope";
import { readLocalReceiptImage, prepareLocalReceiptOcr, type LocalReceiptOcrTimings } from "@/lib/local-receipt-ocr.server";
import { hasUncertainPhotoDate, needsReceiptPhotoBackup, paymentAsMerchant } from "@/lib/device-receipt";
import { getBoundedImportImagePreview, validateImportImageDecode } from "@/lib/import-image-validation.server";
import { readReceiptOpticalEvidence, readLocalReceiptOcrText } from "@/lib/local-receipt-ocr-envelope";
import { getMobileRequestContext } from "@/lib/mobile-request-context";
import { after, NextResponse } from "next/server";
import { cookies } from "next/headers";
import type { OpenAIImportModelUsage } from "@/lib/openai-import-parser";
import { getSplitBillCurrentUser } from "@/lib/split-bill-access";
import { assessReceiptPreviewQuality, parseReceiptPhotoText, parseReceiptText, type ReceiptPreviewResult } from "@/lib/split-bill";
import { isLocalDevHost, requireAuth } from "@/lib/auth";
import { validateImportFile, validateImportFileBytes } from "@/lib/import-file-validation";
import { assertContentLengthWithin, assertTrustedRequestOrigin } from "@/lib/request-security";
import { assertRateLimit } from "@/lib/rate-limit";
import { uploadObject } from "@/lib/s3";
import { nativeUploadRequest, readReceiptUpload } from "@/lib/native-upload-store";
import { isUploadPhoto, isUploadPdf, NATIVE_UPLOAD_MAX_SIZE } from "../../../../../shared/native-upload";
import { receiptQuarterTurn, receiptUpsideDown, invertedPhoneReceipt, orientedReceiptImage, corroboratedGuestCheck, billAttemptForReceipt, cachedReceiptDraft, completeChargedReceipt, canSaveReceiptForReview, deviceBillRead, recoverDeviceItems, firstReceiptRead, receiptDraftId, storeReceiptDraft } from "@/lib/receipt-progressive.server";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { selectedWorkspaceKey } from "@/lib/workspace-selection";
import { mayUseImportCloudAi } from "@/lib/clover-token-usage";
import { estimateLocalParserTokens } from "@/lib/import-token-usage";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 180;
const MAX_RECEIPT_REQUEST_BYTES = 4.5 * 1024 * 1024;
const sanitizeReceiptFileName = (value: string) =>
  value
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120) || "receipt";

const isReceiptPdf = (file: Pick<File, "name" | "type">) => isUploadPdf(file.name, file.type);

async function receiptPhotoPage(bytes: Uint8Array, evidence: string, oriented?: Awaited<ReturnType<typeof getBoundedImportImagePreview>>, singleOrder = false, verifyYear = false) {
  const {data,width,height} = oriented ?? await getBoundedImportImagePreview(bytes);
  const {default:sharp} = await import("sharp");
  // Keep the original upload intact. On small scans, give the single
  // vision request a clearer view of faint header and receipt text.
  const edge = Math.max(width,height);
  const image = sharp(data,{raw:{width,height,channels:3}});
  const ink = registerInkBox(evidence, width, height);
  if (ink) image.extract(ink);
  // Strong sharpening can distort clear small type. Reserve it for scans
  // where a damaged timestamp already needed two independent crop reads.
  const faded = evidence.includes('"calendarReview":');
  const smallPrint = edge >= 400 && edge < 760 && width < 500 && !ink;
  // A small single-item ticket fits in one enlarged view. Keep the complete image.
  const compactOrder = singleOrder && smallPrint && !faded;
  const size = compactOrder ? Math.min(1024,edge*2) : smallPrint ? Math.min(1440,edge*3) : edge < 400 && width < 200 ? Math.min(1600,edge*4) : edge < 512 ? (faded ? Math.min(1280,edge*3) : Math.min(768,edge*2)) : 1800;
  image.resize({width:size,height:size,fit:"inside",withoutEnlargement:!smallPrint && edge>=512});
  if (smallPrint) image.sharpen({sigma:0.55});
  else if (edge < 512) image.normalise().sharpen({sigma:faded ? 1.3 : edge < 400 && width < 200 ? 0.45 : 0.7});
  const {data: original,info} = await image.jpeg({quality:90}).toBuffer({resolveWithObject:true});
  if (compactOrder) return [{page:1,dataUrl:"data:image/jpeg;base64,"+original.toString("base64")}];
  // Enlarge a damaged timestamp within the same request. The original
  // remains visible so the reader can distinguish a sale from a deadline.
  const optical=readReceiptOpticalEvidence(evidence);
  const missed = !ink && missingRegisterBox(evidence, width, height);
  if (missed) {
    try {
      const zoom = await sharp(data, { raw: { width, height, channels: 3 } })
        .extract(missed)
        .resize({ width: 1152, height: 800, fit: "inside" })
        .greyscale()
        .normalise()
        .sharpen({ sigma: 1 })
        .png()
        .toBuffer({ resolveWithObject: true });
      const page = await sharp(original)
        .extend({
          right: zoom.info.width + 24,
          bottom: Math.max(0, zoom.info.height - info.height),
          background: "white",
        })
        .composite([{ input: zoom.data, left: info.width + 24, top: 0 }])
        .jpeg({ quality: 94 })
        .toBuffer();
      return [
        {
          page: 1,
          dataUrl: "data:image/jpeg;base64," + page.toString("base64"),
          registerDetail: true,
        },
      ];
    } catch {
      /* Keep the intact page if enlargement fails. */
    }
  }
  const stamps=optical.filter(l=>(verifyYear && /^date\s*:\s*\d{1,2}\/\d{1,2}\/(?:19|20)\b/i.test(l.text)) || /\b\d\d?\/\d\d?\/\d{3}\b|\b[a-z]{3}\d\d?['’]\d[a-z]\b/i.test(l.text));
  if(!ink&&(edge<=960 || verifyYear)&&stamps.length===1){
    try {
    const [x,y,right,bottom]=stamps[0].box;
    const left=Math.max(0,Math.floor((x-.04)*width)),top=Math.max(0,Math.floor((y-.018)*height));
    const w=Math.min(width-left,Math.ceil((right-x+.08)*width)),h=Math.min(height-top,Math.ceil((bottom-y+.036)*height));
    if(w>h&&h>=6){
      const detail=await sharp(data,{raw:{width,height,channels:3}}).extract({left,top,width:w,height:h}).greyscale().normalise().resize({width:Math.min(info.width,850)}).png().toBuffer({resolveWithObject:true});
      const page=await sharp(original).extend({top:detail.info.height+12,bottom:0,left:0,right:0,background:"white"}).composite([{input:detail.data,left:0,top:0}]).jpeg({quality:94}).toBuffer();
      return [{page:1,dataUrl:"data:image/jpeg;base64,"+page.toString("base64")}];
    }
    } catch { /* A bad crop must not prevent reading the intact photo. */ }
  }
  const jpeg = edge <= 960
    ? await emphasizeMissingHeading(original, evidence, info.width, info.height).catch(() => original)
    : original;
  const framed = !ink && jpeg === original ? await withTableDetail(jpeg, evidence, info.width, info.height).catch(() => jpeg) : jpeg;
  return [{page:1,dataUrl:"data:image/jpeg;base64,"+framed.toString("base64")}];
}

const tryReceiptBackup = async (params: {
  consentUserId: string;
  file: Pick<File, "name" | "type">;
  bytes: Uint8Array;
  receiptText: string;
  preview: ReceiptPreviewResult;
  onUsage?: (usage: OpenAIImportModelUsage) => void;
  checkedQuantities?: boolean;
  onVisual?: (v:Record<string,unknown>)=>void;
  onRoute?: (reason: string) => void;
  onFieldScope?: () => void;
  regionEvidence?: ReceiptPreviewResult | null;
  requiredField?: ReceiptFieldRegion;
  piece?: PieceBasket;
  phone?: ReceiptPreviewResult | null;
  spelling?: ReceiptPreviewResult | null;
  oriented?: Awaited<ReturnType<typeof getBoundedImportImagePreview>>;

}) => {
  const keepLocal = (reason: string) => {
    params.onRoute?.(reason);
    return params.preview;
  };
  const pdf = isReceiptPdf(params.file);
  if (!pdf && !isUploadPhoto(params.file.name,params.file.type)) return keepLocal("disabled");
  // An apparent payment and total can agree even when an order number
  // was parsed as a more expensive product. Request visual review through
  // the normal permission and allowance gates for such impossible baskets.
  const impossibleCharge = !!params.phone?.total && !!params.preview.total &&
    !params.preview.invoiceSuggestion && !params.preview.discount &&
    Number(params.phone.total) === Number(params.preview.total) &&
    params.preview.items.some(i=>Number(i.amount)>Number(params.preview.total));
  const verifyYear = !!params.phone?.sectionEvidence?.items && !params.phone.sectionEvidence.date &&
    /^date\s*:\s*\d{1,2}\/\d{1,2}\/(?:19|20)\b/im.test(readLocalReceiptOcrText(params.phone.receiptText) ?? params.phone.receiptText);
  const reconciled = pdf
    ? !assessReceiptPreviewQuality(params.preview).issues.length ||
      ((params.preview.currency !== "MIXED" || !params.preview.currencyMentions.length) &&
        canUseLocalReceiptPreview(params.receiptText, params.preview))
    : !verifyYear && !impossibleCharge && !params.preview.checkedLayout && !needsReceiptPhotoBackup(params.preview);
  const route = decideImportParserRoute({
    importMode: "receipt", fileType: pdf ? "application/pdf" : params.file.type,
    imageImport: !pdf, allowPhotoBackup: !pdf,
    receiptEvidence: reconciled && !params.requiredField ? "reconciled" : "needs_review",
  });
  if (!route.shouldRenderPageImages) return keepLocal("skipped");

  try {
    const geometry = params.regionEvidence ?? params.phone;
    const phoneBoxes = geometry ? readReceiptOpticalEvidence(geometry.receiptText) : [];
    const boxes = phoneBoxes.length ? phoneBoxes : readReceiptOpticalEvidence(params.preview.receiptText);
    const upright = !pdf && !receiptQuarterTurn(boxes) && !receiptUpsideDown(boxes);
    const field = params.requiredField ?? (upright && !verifyYear && !impossibleCharge && receiptFieldRoute(params.phone, params.preview, boxes));
    if (field) params.onFieldScope?.();
    const region = field || (upright && receiptContentRegion(boxes));
    const frame = region ? params.oriented ?? await getBoundedImportImagePreview(params.bytes) : null;
    if (params.requiredField && !frame) return keepLocal("region_unavailable");
    if (field && frame) {
      const source = await readLocalReceiptImage(receiptFieldPixels(field, frame)).catch(() => null);
      if (source && params.piece && field.field === "items") {
        const raw = readLocalReceiptOcrText(source) ?? source;
        const candidate = parseReceiptPhotoText(source, params.preview.currency);
        const items = matchPieceBasket(params.piece,candidate.items,raw);
        if (items) {
          params.onRoute?.("clover_region_items");
          return {...params.preview, items, requiresReview:true, itemAmountsNeedReview:true};
        }
      }
      const recovered = source && applyFieldText(field.field, params.preview, readLocalReceiptOcrText(source) ?? source);
      if (recovered) {
        params.onRoute?.("clover_region_"+field.field);
        return recovered;
      }
    }
    if (!process.env.OPENAI_API_KEY?.trim()) return keepLocal("disabled");
    // Load code while checking the allowance. No image preparation or
    // provider request occurs before the user passes the gate.
    const [allowed, provider] = await Promise.all([
      mayUseImportCloudAi(params.consentUserId),
      import("@/lib/openai-import-parser"),
    ]);
    if (!allowed) return keepLocal("allowance");
    const { parseImportTextWithOpenAIFallback } = provider;
    const { bytes } = params;
    const pageImages = region && frame ? [await receiptFieldPage(region, frame)] : pdf
      ? await import("@/lib/import-file-text.server").then(module => module.renderReceiptPdfPagesForVision(bytes))
      : await receiptPhotoPage(bytes, params.preview.receiptText, params.oriented,
          Boolean(params.spelling?.billDate && params.spelling.merchantName &&
            /^1 of 1 Ite/im.test(readLocalReceiptOcrText(params.spelling.receiptText) ?? "")), verifyYear);
    if (pageImages.length === 0) {
      return keepLocal("no_image");
    }
    const tinyRegister = !pdf && !!params.oriented &&
      Math.max(params.oriented.width, params.oriented.height) < 400 &&
      /^CHECK NUMBER:/im.test(params.receiptText) && /^AMOUNT DUE /im.test(params.receiptText) &&
      (params.receiptText.match(/\d+\.\d\d/g)?.length ?? 0) >= 10;
    const denseRegister = params.checkedQuantities || tinyRegister || (!pdf && (params.receiptText.match(/\d+[.,]\d\d/g)?.length ?? 0) >= 16);
    const result = await parseImportTextWithOpenAIFallback({
      consentUserId: params.consentUserId,
      text: region ? (field ? "Read the visible receipt "+field.field+" region." : "Read the printed receipt area.") : params.receiptText,
      fileName: region ? "receipt-region.jpg" : params.file.name,
      fileType: pdf ? "application/pdf" : params.file.type,
      preferStrongReceiptPhoto: !pdf && (tinyRegister || needsStrongerPhotoRead(params.receiptText)),
      merchantCrop: !!field && field.field === "merchant",
      receiptReviewFocus: field ? "Read only "+field.field+" from this crop. Other fields are already resolved. Never infer missing values." : pdf ? undefined : receiptReviewFocus(params.phone ?? params.preview, readReceiptOpticalEvidence((params.phone ?? params.preview).receiptText)),
      denseRegister, checkedQuantities: params.checkedQuantities, registerDetail:pageImages.some(page=>"registerDetail" in page && page.registerDetail===true),
      forceFallback: !pdf, forceReceiptHighDetail: !pdf, singleVisualRequest: !pdf, compactItemizedPhoto: !pdf,
      detectedMetadata: null,
      parsedRows: [],
      pageImages,
      importMode: "receipt",
      pageImageLimit: Math.min(3, pageImages.length),
      timeoutMs: 25_000,
      onUsage: params.onUsage,
    });
    if (!result?.receiptDetails) return keepLocal("no_result");
    const merged = mergeReceiptBackup(
      params.preview,
      result.receiptDetails as unknown as Record<string, unknown>,
      result.receiptAccountMatch,
      {
        ...result.audit, model: result.model, promptVersion: result.promptVersion,
        reason: typeof result.receiptDetails === "object" && result.receiptDetails
          ? (result.receiptDetails.parser_evidence?.reason ?? null)
          : null,
      }
    );
    if (field) {
      params.onRoute?.("region_"+field.field);
      const header = result.receiptDetails.merchant_raw?.trim();
      const quotes = result.receiptDetails.parser_evidence?.source_text?.split(/\r?\n/).map(s=>s.trim());
      if (field.field === "merchant" && merged.backupParser?.schemaValidated &&
          Number(result.receiptDetails.confidence_score) >= 80 && header && header.length <= 80 && quotes?.includes(header) &&
          /\p{L}/u.test(header) && !receiptNonMerchant({...merged,merchantName:header})) {
        return scopedReceiptResult("merchant",params.preview,{...merged,merchantName:header});
      }
      const candidate = field.field === "items" ? scopedRegisterLabels(params.preview, merged, result.receiptDetails as unknown as Record<string,unknown>) : merged;
      return scopedReceiptResult(field.field, params.preview, candidate);
    }
    const visual = result.receiptDetails as unknown as Record<string, unknown>;
    const dated = corroboratePurchaseTimestamp(merged, params.phone, visual);
    const named = corroborateMerchant(dated, params.phone, visual);
    const taxed = corroboratedTaxCorrection(named, params.phone, visual);
    const ordered = reconcileDetachedRegister(taxed, params.phone, visual);
    const extended = reconcilePrintedExtensions(ordered, params.phone, visual);
    const coded = recoverCodedBasket(recoverRegisterRecap(extended, params.phone, visual), visual);
    const witnessed = recoverWitnessedSummary(coded, params.phone, visual);
    const recap = recoverPricedProof(witnessed, params.phone, visual);
    const priced = recoverExtendedCheck(recap, params.phone, visual);
    const checked = recoverAmountDue(priced, params.phone, visual);
    const inclusive = recoverInclusiveFee(checked, params.phone, visual);
    const basket = recoverCountedGst(inclusive, params.phone, visual);
    const labeled = corroborateRegisterLabels(basket, params.phone ?? params.spelling, visual);
    const columns = corroboratePrintedColumns(reviewCurrencyRecap(pairedHeader(labeled, params.phone, visual), params.phone, visual.currency, visual), visual);
    const departments = corroborateTaxDepartments(columns, params.phone, visual);
    const tender = retailTender(departments, params.phone, visual);
    const adjusted = recoverPostTenderTip(reviewFaintHeading(pairedServiceMenu(tender, params.phone, visual) ?? tender, params.phone, visual), params.phone, visual);
    const pricedTable = recoverCodedServiceTable(recoverOrderedCosts(adjusted, visual), params.phone, visual);
    const rounded = recoverRoundedTaxTable(reviewDamagedHeading(recoverPairedDue(pricedTable, params.phone, visual), params.phone, visual),params.phone,visual);
    const guest = recoverGuestCheck(rounded, params.phone, visual);
    const faded = recoverFadedCheck(guest, params.phone, visual);
    const column = recoverRegisterColumn(recoverRegisterSavings(crossReadHeading(faded, params.phone, visual), params.phone, visual), params.phone, visual);
    const joined = recoverJoinedPrice(column, params.phone, visual);
    const card = recoverCardExtensions(backedMenuPrice(joined, params.phone, visual), visual);
    const restored = recoverGrossExtensions(recoverPrintedStore(card, visual), visual);
    const registerDay = !restored.billDate && params.phone && restored.backupParser?.schemaValidated
      ? corroboratedRegisterDay(readLocalReceiptOcrText(restored.receiptText) ?? "", readLocalReceiptOcrText(params.phone.receiptText) ?? "", visual.transaction_date)
      : null;
    const final = registerDay && (!params.phone?.billDate || params.phone.billDate === registerDay)
      ? {...restored,billDate:registerDay,requiresReview:true,confidence:Math.min(35,restored.confidence)} : restored;
    params.onVisual?.(visual);
    params.onRoute?.(region ? "receipt_content" : final.items !== params.preview.items ? "items_recovered" :
      final.total !== params.preview.total ? "total_recovered" : "review");
    return final;
  } catch (error) {
    console.warn("Receipt backup parser failed; keeping local preview", error instanceof Error ? error.name : "unknown");
    return keepLocal("failed");
  }
};

// The stored draft handles later retries. An overlapping retry can arrive before
// that write completes, while the same worker is still reading the original.
const activePhotoPreviews = new Map<string, Promise<Response>>();

async function sharePhotoPreview(key: string | null, build: () => Promise<Response>) {
  if (!key) return build();
  const active = activePhotoPreviews.get(key);
  if (active) return (await active).clone();
  const pending = build();
  activePhotoPreviews.set(key, pending);
  try {
    return await pending;
  } finally {
    activePhotoPreviews.delete(key);
  }
}

function prepareReceiptPhoto(name: string, type: string) {
  if (isUploadPhoto(name, type)) prepareLocalReceiptOcr();
}

export async function POST(request: Request) {
  try {
    if (!(await isLocalDevHost())) {
      assertTrustedRequestOrigin(request);
    }
    assertContentLengthWithin(request, MAX_RECEIPT_REQUEST_BYTES);
    const mobileContext = getMobileRequestContext();
    const profile = mobileContext?.receiptProfile;
    // The gateway already loaded the identity and authorized this Profile. Keep
    // the deletion check at dispatch, including for polling and multipart uploads.
    if (profile && (await requireAuth()).userId !== profile.user.clerkUserId)
      throw new Error("UNAUTHORIZED");
    const user = profile?.user ?? await getSplitBillCurrentUser();
    const params = new URL(request.url).searchParams;
    const selectedWorkspaceId = mobileContext ? new URL(mobileContext.request.url).searchParams.get("workspaceId") ?? "" : params.get("workspaceId") ?? (await cookies()).get(selectedWorkspaceKey)?.value ?? "";
    const workspace = profile?.workspace ?? (
      (selectedWorkspaceId
        ? await prisma.workspace.findFirst({
            where: { id: selectedWorkspaceId, userId: user.id },
            select: { id: true },
          })
        : null) ??
      await prisma.workspace.findFirst({
        where: { userId: user.id },
        select: { id: true },
        orderBy: { createdAt: "asc" },
      }));
    const uploadId = params.get("uploadId");
    const action = params.get("action");
    const prepare = mobileContext && params.get("deviceFirst")==="1" ? undefined : prepareReceiptPhoto;
    if (action) {
      if (!workspace || !uploadId || !["start", "part", "cancel"].includes(action))
        return NextResponse.json({ error: "Invalid receipt upload." }, { status: 400 });
      return await nativeUploadRequest(request, uploadId, user.clerkUserId, workspace.id, action, undefined, {prepare});
    }
    const recordUsage = workspace
      ? (usage: OpenAIImportModelUsage) => {
          after(async () => {
            await prisma.auditLog.create({
              data: {
                workspaceId: workspace.id,
                actorUserId: user.id,
                action: "import.openai_model_call",
                entity: "SplitBillReceiptPreview",
                entityId: null,
                metadata: usage,
              },
            }).catch(() => null);
          });
        }
      : undefined;
    try {
      assertRateLimit(`split-bill-receipt-preview:${user.id}`, previewsPerMinute(user.clerkUserId), 60_000);
    } catch {
      return NextResponse.json({ error: "Too many receipt previews. Please try again shortly." }, { status: 429 });
    }

    const progressive = params.get("progressive") === "1" && workspace !== null;
    const scope = JSON.stringify([workspace?.id, params.get("scope") || "main"]);
    const currency = normalizeRegionalPreferences(user.regionalPreferences).baseCurrency;
    const statusOnly = params.has("status");
    const refineId = statusOnly ? params.get("status") : params.get("refine");
    const scan = params.get("scan");
    if (scan !== null && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(scan)) return NextResponse.json({error:"Invalid scan identifier."}, {status:400});
    const prefixFor = (id: string) => `receipt-drafts/${user.id}/${workspace!.id}/${id}${scan ? "." + billAttemptForReceipt(id,scope) + "." + scan : ""}`;
    const attachmentFor = (id: string) => `split-bill-receipts/${user.id}/${workspace!.id}/${id}.${billAttemptForReceipt(id,scope)}.source`;
    if (refineId || statusOnly) {
      if (!refineId || !progressive || !/^[a-f0-9]{64}$/.test(refineId)) return NextResponse.json({error:"Invalid receipt draft."}, {status:400});
      // Older clients poll by file hash while uploading. Only a scan-specific poll can
      // distinguish this selection from an earlier completed read of the same bytes.
      if (statusOnly && params.has("sameScope") && !scan) return NextResponse.json({error:"Receipt draft unavailable."}, {status:404});
      const cached = await cachedReceiptDraft(prefixFor(refineId));
      if (!cached || (params.has("sameScope") && cached.receiptStorageKey !== attachmentFor(refineId))) return NextResponse.json({error:"Receipt draft unavailable."}, {status:404});
      return NextResponse.json({...cached, receiptStorageKey:attachmentFor(refineId), attemptId:billAttemptForReceipt(refineId,scope)});
    }
    const readStarted = performance.now();
    const form = uploadId && workspace ? null : await request.formData();
    const file = uploadId && workspace
      ? await readReceiptUpload(uploadId, user.clerkUserId, workspace.id, prepare,params.get("directETag"))
      : form?.get("file");
    if (uploadId && workspace) {
      after(() => nativeUploadRequest(request, uploadId, user.clerkUserId, workspace.id, "cancel").then(() => {}));
    }

    if (!file || typeof file === "string") {
      return NextResponse.json({ error: "Receipt file is required" }, { status: 400 });
    }

    const selectedFile = file;
    const validationError = validateImportFile({
      fileName: selectedFile.name,
      fileSize: selectedFile.size,
      contentType: selectedFile.type,
      importMode: "receipt",
    }, { maximumBytes: NATIVE_UPLOAD_MAX_SIZE, maximumLabel: "25 MB" });
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }
    const validationInput = {
      fileName: selectedFile.name,
      contentType: selectedFile.type,
      bytes: "sourceBytes" in selectedFile ? selectedFile.sourceBytes : new Uint8Array(await selectedFile.arrayBuffer()),
    };
    const byteValidationError = validateImportFileBytes(validationInput);
    if (byteValidationError) {
      return NextResponse.json({ error: byteValidationError, code: "I-101", retryable: false }, { status: 400 });
    }
    const draftId = progressive ? receiptDraftId(validationInput.bytes, currency) : null;
    const prefix = draftId ? prefixFor(draftId) : null;
    const receiptStorageKey = draftId ? attachmentFor(draftId) : [
      "split-bill-receipts", user.id, randomUUID() + "-" + sanitizeReceiptFileName(selectedFile.name),
    ].join("/");
    const draftMeta = {fileName:selectedFile.name, mimeType:selectedFile.type, receiptStorageKey};
    const reader = firstFinancialReader(selectedFile.name, selectedFile.type);
    if (reader === "photo" && prepare) prepareLocalReceiptOcr();
    const decodeError = await validateImportImageDecode(validationInput);
    if (decodeError) return NextResponse.json({error:decodeError, code:"I-101", retryable:false}, {status:400});
    let receiptText = "";
    let localPreview: ReceiptPreviewResult;
    try {
      if (reader === "photo") {
        const key = prefix ? JSON.stringify([prefix, scope, selectedFile.name, selectedFile.type]) : null;
        return await sharePhotoPreview(key, async () => {
          const offlineSync = Boolean(mobileContext && progressive && scan && params.get("deviceFirst") === "1");
          // Recover only the same interrupted scan, never a previous selection.
          if (offlineSync && prefix && params.has("resume")) {
            const previous = await cachedReceiptDraft(prefix);
            if (previous) return NextResponse.json(previous);
          }
          const ocrStarted = performance.now();
          const optical: LocalReceiptOcrTimings = {};
          let deviceRead = null;
          let backupMs = 0;
          let backupRoute = "skipped";
          if (mobileContext && uploadId && (offlineSync || params.get("scope") === JSON.stringify(["","",""])) &&
              request.headers.get("content-type")?.startsWith("application/json")) {
            const input = await request.json().catch(() => null);
            deviceRead = deviceBillRead(input?.opticalEvidence, currency, validationInput.bytes);
          }
          if (offlineSync && !uploadId) {
            const encoded = form?.get("opticalEvidence");
            if (typeof encoded === "string" && encoded.length <= 256 * 1024) {
              let evidence: unknown;
              try { evidence = JSON.parse(encoded); } catch { /* Read the photo normally. */ }
              // Same byte hash, document checks and trust rules as a part upload.
              deviceRead = deviceBillRead(evidence, currency, validationInput.bytes);
            }
          }
          const rotated = deviceRead?.suggestion ? sidewaysTender(deviceRead.suggestion) : deviceRead?.spelling ? sidewaysTender(deviceRead.spelling) : null;
          const devicePreview = rotated ?? (paymentAsMerchant(deviceRead?.verified?.merchantName) || receiptNonMerchant(deviceRead?.verified) ? null : deviceRead?.verified ?? null);
          // deviceBillRead already checked the file hash, page completeness,
          // purchase scope and rejection rules. A balanced but uncertain table needs
          // independent visual evidence, not a second transcription of every row.
          const suggestion = deviceRead?.suggestion;
          const candidate = offlineSync && suggestion && supportsDirectReview(suggestion)
            ? {...suggestion, checkedLayout:"suggestion" as const}
            : suggestion;
          const regional = offlineSync ? deviceRead?.regional : undefined;
          const direct = regional?.preview ?? (offlineSync && !devicePreview && candidate?.checkedLayout &&
            candidate.total && candidate.requiresReview && hasCheckedBreakdown(candidate) &&
            !candidate.invoiceSuggestion && !candidate.currencyWarning &&
            (!candidate.disputedSaleDate || (!!candidate.alternateOpticalDate && !!candidate.merchantName && candidate.checkedLayout === "suggestion")) &&
            (!candidate.merchantName || (!paymentAsMerchant(candidate.merchantName) && !receiptNonMerchant(candidate)))
              ? candidate : null);
          if (!devicePreview && !direct && !prepare) prepareLocalReceiptOcr();
          // The original bytes remain the storage and retry identity.
          const oriented = !devicePreview
            ? await orientedReceiptImage(validationInput.bytes, deviceRead?.suggestion ?? deviceRead?.spelling).catch(() => undefined)
            : undefined;
          // Never present the device read as a second witness to itself.
          if (direct) deviceRead = null;
          let preview: ReceiptPreviewResult | null = devicePreview;
          let dense: ReceiptPreviewResult | null = null;
          if (!preview && !direct) {
            try {
              const read = await firstReceiptRead(validationInput.bytes, selectedFile.name, selectedFile.type, currency, optical, oriented, deviceRead?.fieldEvidence ?? deviceRead?.suggestion);
              preview = read.preview;
              if (preview && read.source) dense = reviewDenseRegister(preview, read.source);
            } catch (error) {
              if (!offlineSync || error instanceof NonFinancialUploadError) throw error;
              console.warn("Online receipt recognition unavailable", error instanceof Error ? error.name : "unknown");
            }
          }
          // Compare independent reads before falling back to the phone suggestion.
          // Otherwise a failed server OCR could let the phone corroborate itself.
          if (preview && !devicePreview) preview = reconcilePrintedCost(preview);
          const phone = deviceRead?.suggestion;
          if (offlineSync && preview && phone && (paymentAsMerchant(preview.merchantName) || receiptNonMerchant(preview))) {
            preview = pairedShopLines(preview, preview.receiptText, phone.receiptText);
          }
          const register = offlineSync && !devicePreview && preview ? slantedRegister(preview, phone) : null;
          const witness = (phone ?? deviceRead?.spelling)?.receiptText;
          const printed = !devicePreview && preview ? settledPrint(preview, readLocalReceiptOcrText(preview.receiptText) ?? "") : null;
          const rawTable = preview ? readLocalReceiptOcrText(preview.receiptText) ?? "" : "";
          // Never suppress the visual route if the other read found settlement evidence.
          const otherText = witness ? readLocalReceiptOcrText(witness) ?? "" : "";
          const possiblePayment = /\b(?:paid|tendered?|payment|cash|approved|visa|mastercard)\b/i.test(otherText);
          const partial = !devicePreview && preview && !possiblePayment
            ? extendedVatInvoice(preview,rawTable,deviceRead && "invoiceOnly" in deviceRead ? deviceRead.invoiceOnly : null) ?? printedInvoiceSuggestion(preview, rawTable) ?? reviewInvoice(preview, rawTable, currency) ??
              (/\b(?:total|subtotal|balance|due)\b/i.test(otherText) ? null : incompleteOrder(preview, rawTable))
            : null;
          const table = !devicePreview && preview ? printedMenu(preview, rawTable, false) ?? pairedMenuPrint(preview, rawTable, phone ?? deviceRead?.spelling) : null;
          const fiscal = !devicePreview && !direct && !partial && preview ? fiscalRegisterSale(preview,rawTable) ?? pesoFuelSale(preview,rawTable) : null;
          const paired = fiscal ?? partial ?? table ?? printed ?? (offlineSync && !devicePreview && preview ? pairedRegisterExtensions(preview, witness) ?? pairedPrintedTable(preview, witness) : null);
          const postage = offlineSync && !devicePreview && preview ? pairedPostage(preview,rawTable,otherText) : null;
          const menu = offlineSync && !devicePreview && preview ? pricedMenu(preview,rawTable,otherText) : null;
          const cashItems = offlineSync && !devicePreview && preview ? cashWithModifiers(preview, rawTable) : null;
          const matchedRegister = offlineSync && !devicePreview && preview
            ? pairedCounterTax(preview, rawTable, otherText)
              ?? venueRegister(preview, rawTable, otherText)
              ?? surveyCheck(preview, rawTable, otherText)
              ?? pairedExtendedCash(preview, rawTable, otherText)
              ?? pairedStockRows(preview, rawTable, otherText)
              ?? pairedRegisterReview(preview, rawTable, otherText)
            : null;
          const counted = offlineSync && !devicePreview && !partial && preview &&
            !hasUncertainPhotoDate(preview.receiptText) && !hasUncertainPhotoDate(witness ?? "")
            ? pairedOpticalSale(preview, rawTable, phone) ?? pairedCountedSale(preview, rawTable, otherText) : null;
          const agreed = counted ?? cashItems ?? matchedRegister ?? dense ?? paired ?? register ?? postage ?? menu ?? (offlineSync && !devicePreview && preview && !paymentAsMerchant(preview.merchantName)
            ? pairedSoldItems(preview, phone) ?? inclusiveRandBasket(preview)
              ?? pairedSeatCheck(preview, phone ?? deviceRead?.spelling)
              ?? pairedCounterMode(preview, phone ?? deviceRead?.spelling)
              ?? pairedOptionMenu(preview, phone ?? deviceRead?.spelling)
              ?? pairedTaxLadder(preview, phone ?? deviceRead?.spelling)
              ?? pairedCounterSubtotal(preview, phone)
              ?? corroboratedGuestCheck(preview, phone)
              ?? pairedNetExtensions(preview, phone ?? deviceRead?.spelling)
              ?? pairedCanadianSale(preview, phone)
              ?? pairedDiscountTable(preview, phone)
              ?? pairedPickupTable(preview, phone)
              ?? pairedVenueBasket(preview, phone)
              ?? pairedTimedCheck(preview, phone)
              ?? pairedOpenFood(preview, phone)
              ?? pairedGiftActivation(preview, phone)
              ?? pairedFoodCheck(preview, phone)
              ?? reviewedRegisterPreview(preview, phone)
              ?? settledWarehouse(preview, phone)
              ?? pairedCounterMeal(preview, phone)
              ?? pairedUnitColumns(preview, phone)
              ?? pairedMealBundles(preview, phone)
              ?? pairedMenuChoices(preview, phone)
              ?? matchingPrintedBasket(preview, phone)
              ?? matchingLevyReceipt(preview, phone)
              ?? pairedRegisterPreview(preview, phone)
              ?? pairedNetSale(preview, phone)
              ?? pairedDiningOrder(preview, phone)
              ?? pairedInclusiveGst(preview, phone ?? deviceRead?.spelling)
              ?? pairedGuestTable(preview, phone)
              ?? pairedMenuCheck(preview, phone)
              ?? matchingSingleCardSale(preview, phone)
              ?? matchingFeeSummary(preview, phone ?? deviceRead?.spelling)
              ?? pairedCardRecap(preview, phone)
              ?? pairedServiceMenu(preview, phone)
              ?? pairedPrintedColumns(preview, phone)
              ?? pairedBarcodeSale(preview, phone)
              ?? pairedGstTable(preview, phone)
              ?? pairedLeadingPrices(preview, phone)
              ?? (invertedPhoneReceipt(phone ?? deviceRead?.spelling) ? pairedNumberedMeals(preview, phone ?? deviceRead?.spelling) : null)
              ?? pairedMenuPrice(preview, phone)
              ?? pairedServiceColumns(preview, phone)
              ?? pairedSterlingStatement(preview, phone)
              ?? pairedSterlingTable(preview, phone)
              ?? pairedTakeout(preview, phone)
              ?? pairedInclusiveGrid(preview, phone)
              ?? pairedInclusiveVat(preview, phone)
            : null);
          if (offlineSync && !preview && deviceRead?.suggestion) preview = deviceRead.suggestion;
          if (agreed) backupRoute = "cross_checked";
          const initial = direct ?? agreed ?? preview ?? parseReceiptPhotoText("", currency);
          // Only persist after local file validation and non-financial rejection.
          // Backup reads the same immutable bytes. Join both before publishing a draft.
          const recognitionStarted = performance.now();
          let corroboration: Record<string,unknown> | undefined;
          let fieldScoped = Boolean(regional);
          const recognitionTask = !devicePreview && !agreed ? tryReceiptBackup({
            consentUserId: user.id, file: selectedFile, bytes: validationInput.bytes,
            receiptText: readLocalReceiptOcrText(initial.receiptText) ?? initial.receiptText,
            checkedQuantities: !!direct && hasCheckedQuantities(direct),
            onVisual: v => { corroboration=v; }, preview: initial, oriented, requiredField:regional?.field, piece:regional?.piece, regionEvidence:deviceRead?.fieldEvidence ?? suggestion, phone: deviceRead?.suggestion, spelling: deviceRead?.spelling, onUsage: recordUsage, onFieldScope: () => { fieldScoped = true; }, onRoute: reason => { backupRoute = reason; },
          }).finally(() => { backupMs = performance.now() - recognitionStarted; }) : Promise.resolve(initial);
          // With no optical evidence, avoid storing an empty web upload. Give
          // the same consent-gated visual reader one opportunity to recover it.
          if (!preview && !offlineSync) {
            const recovered = await recognitionTask;
            if (!recovered.backupParser?.schemaValidated || !recovered.total || !recovered.items.length) {
              return NextResponse.json({error:"Clover couldn’t read this photo. Try again or enter the bill manually."}, {status:422});
            }
          }
          const storageStarted = performance.now();
          const persist = async () => {
            if ("persistOriginal" in selectedFile && selectedFile.persistOriginal) {
              await selectedFile.persistOriginal(receiptStorageKey);
            } else {
              await uploadObject(receiptStorageKey, validationInput.bytes, selectedFile.type || "application/octet-stream");
            }
            return performance.now() - storageStarted;
          };
          const [original, recognition] = await Promise.allSettled([persist(), recognitionTask]);
          if (original.status === "rejected") throw original.reason;
          if (recognition.status === "rejected") throw recognition.reason;
          preview = recognition.value === initial ? initial : {...recognition.value, requiresReview:true};
          if (offlineSync) preview = recoverDeviceItems(preview, deviceRead?.suggestion, deviceRead?.spelling);
          preview = restorePrintedDescriptions(recoverOrderedColumns(singleTakeout(preview), deviceRead?.suggestion));
          preview = recoverQuantityTable(preview, deviceRead?.suggestion);
          preview = reconcilePrintedCost(recoverTimedCheck(preview));
          preview = recoverGrossPriceTable(preview);
          preview = recoverSingleRegisterTotal(preview, deviceRead?.suggestion);
          preview = alignLastMenuPrice(preview, deviceRead?.suggestion);
          preview = preservePrintedCharges(preview, deviceRead?.suggestion);
          preview = retainMenuModifiers(preview, deviceRead?.suggestion);
          preview = pairedMenuSpelling(recoverBoundedBasket(retainPrintedCounts(trimImpossibleHeader(preview))), deviceRead?.suggestion ?? deviceRead?.spelling);
          preview = restorePackSizes(preview, deviceRead?.suggestion ?? deviceRead?.spelling);
          preview = simplifyMenuIndexes(preview, deviceRead?.suggestion ?? deviceRead?.spelling);
          preview = restoreMenuCounts(preview, deviceRead?.suggestion ?? deviceRead?.spelling);
          preview = restoreMenuDetails(preview, phone ?? deviceRead?.spelling);
          preview = reviewFinalRead(preview, initial.receiptText, phone?.receiptText, corroboration, currency);
          preview = reviewRegisterNumbers(preview);
          preview = supportedShop(preview, initial.receiptText, corroboration);
          const secondText = witness;
          preview = pairedShopLines(preview, initial.receiptText, secondText);
          preview = pairedMenuQualifiers(preview, initial.receiptText, secondText);
          preview = repeatedRegisterLabels(preview, initial.receiptText, secondText);
          preview = recoverNumberedCoupon(preview, initial.receiptText, secondText);
          preview = recoverPrintedFees(preview, initial.receiptText, secondText);
          preview = pairedMenuLayout(preview, initial.receiptText, secondText);
          preview = excludeMarginFragments(preview, initial.receiptText, secondText);
          preview = recoverDepartmentCheck(preview, initial.receiptText, secondText);
          preview = recoverFrenchRegister(preview, initial.receiptText, secondText);
          preview = suggestContactDatedSale(preview, initial.receiptText, secondText, corroboration);
          preview = rejectDisputedSaleYear(preview, initial.receiptText, secondText);
          if (!devicePreview) preview = suggestReversedDate(preview, initial.receiptText, secondText);
          preview = pairedMenuTerms(preview, initial.receiptText, secondText);
          preview = pairedSaleDetails(preview, initial.receiptText, secondText);
          preview = pairedInvoiceTable(preview, initial.receiptText, secondText);
          preview = recoverCounterChoices(preview, initial.receiptText, secondText);
          preview = recoverInclusiveRegister(preview, initial.receiptText, secondText);
          preview = recoverShiftedRegister(preview, initial.receiptText, secondText);
          preview = recoverWeightedBalance(preview, initial.receiptText, secondText);
          preview = recoverClippedRegister(preview, initial.receiptText, secondText);
          preview = pairedNetPrices(preview, initial.receiptText, secondText) ?? preview;
          preview = partialRegisterItems(preview, initial.receiptText);
          preview = restoreRegisterSpelling(preview, initial.receiptText, secondText);
          preview = restorePrintedBrand(preview, initial.receiptText, secondText, corroboration);
          preview = excludeReceiptMetadata(separateMenuExtensions(preview, initial.receiptText));
          preview = reviewDisplacedTable(preview, initial.receiptText, secondText, corroboration);
          preview = recoverTableLabels(preview, initial.receiptText, secondText, corroboration);
          preview = recoverCompTable(preview, initial.receiptText, secondText, corroboration);
          preview = normalizePricedSides(preview, initial.receiptText, secondText);
          preview = retainDisputedTax(preview, initial.receiptText, secondText);
          preview = reviewTrailingCredit(preview, initial.receiptText, secondText, corroboration);
          preview = preferVerifiedStorefront(preview, initial.receiptText, corroboration);
          preview = reviewNumberedStorefront(preview, initial.receiptText, secondText, corroboration);
          preview = reviewRegisterYear(preview, initial.receiptText, secondText);
          preview = retainPaidCounterTotal(preview);
          preview = recoverMarginTip(preview, phone);
          preview = mixedMenuTax(preview, initial.receiptText, secondText);
          preview = reviewCashNet(preview, initial.receiptText, secondText, corroboration);
          preview = reviewCountedOptions(preview, initial.receiptText, secondText, corroboration);
          preview = reviewMerchantPosition(preview, initial.receiptText, secondText, corroboration);
          preview = reviewBottleUnit(preview, initial.receiptText);
          preview = reviewCardRegister(preview, initial.receiptText);
          preview = reviewVerifiedBasket(preview, initial.receiptText, secondText, corroboration);
          preview = reviewPrintedLedger(preview, initial.receiptText, corroboration, secondText);
          preview = reviewRegisterFields(preview, initial.receiptText, secondText, corroboration);
          preview = reviewPrintedDetails(preview, initial.receiptText, secondText);
          preview = reviewProductGlyphs(preview, initial.receiptText);
          preview = reviewPrintedCharges(preview, initial.receiptText);
          preview = reviewSupportedSaleDay(preview, initial.receiptText, secondText, corroboration);
          preview = dense ?? paired ?? reviewHeaderAndGlyphs(preview, initial.receiptText, secondText, corroboration);
          if (!agreed && !devicePreview) preview = retainSaleEvidence(crossCheckFresh(preview, initial.receiptText, secondText, corroboration), initial.receiptText, secondText, corroboration);
          if (paymentAsMerchant(preview.merchantName) || receiptNonMerchant(preview, initial.receiptText) || (secondText && receiptNonMerchant(preview, secondText))) {
            preview = { ...preview, merchantName: null, requiresReview: true, confidence: Math.min(35, preview.confidence) };
          }
          preview = printedContext(printedSummary(preview, initial.receiptText), initial.receiptText, secondText, corroboration);
          if (corroboration && !devicePreview) {
            const priorDate = preview.billDate;
            preview = reconcilePhotoEvidence(preview, rawTable, otherText, corroboration);
            if (phone) preview = retainOffsetMenu(preview, phone, photoLines(phone.receiptText), rawTable, corroboration);
            preview = crossRegister(preview, rawTable, otherText, corroboration);
            if (!priorDate && preview.billDate && (hasUncertainPhotoDate(initial.receiptText) || (witness && hasUncertainPhotoDate(witness)))) {
              preview = { ...preview, billDate: null, requiresReview: true };
            }
          }
          if (offlineSync && corroboration) {
            const guest = countedGuest(initial, rawTable, otherText, witness ?? "", corroboration);
            if (guest && (!preview.total || Number(preview.total) === Number(guest.total)) && (!preview.billDate || preview.billDate.slice(0,10) === guest.billDate?.slice(0,10)) && !hasUncertainPhotoDate(initial.receiptText) && !hasUncertainPhotoDate(witness ?? "")) {
              preview = { ...preview, ...guest, backupParser: preview.backupParser };
            }
            preview = retainTenderCurrency(retainPrintedUnits(preview, rawTable, otherText), rawTable, otherText);
          }
          if (offlineSync && !hasUncertainPhotoDate(initial.receiptText) && !hasUncertainPhotoDate(witness ?? "")) preview = corroborateRegisterDay(preview, rawTable, otherText);
          if (offlineSync && !devicePreview && !partial && !preview.disputedSaleDate &&
              !hasUncertainPhotoDate(initial.receiptText) && !hasUncertainPhotoDate(witness ?? "")) {
            if (counted && !preview.invoiceSuggestion && !preview.currencyWarning && !preview.serviceCharge && !preview.discount && !preview.tip && !preview.rounding && !paymentAsMerchant(counted.merchantName) &&
                (!preview.total || Number(preview.total) === Number(counted.total))) {
              preview = { ...preview, merchantName: counted.merchantName, billDate: counted.billDate,
                currency: counted.currency, currencySource: counted.currencySource, total: counted.total,
                subtotal: counted.subtotal, tax: counted.tax, items: counted.items,
                confidence: Math.min(preview.confidence, counted.confidence), requiresReview: true, itemAmountsNeedReview: true };
            } else if (corroboration) {
              preview = frenchSaleDay(preview, rawTable, otherText, corroboration);
              preview = retainCountedEvidence(preview, rawTable, otherText, corroboration);
            }
            preview = registerTimestamp(preview, rawTable, otherText);
            preview = retainRegionalPrint(preview, rawTable, otherText, corroboration);
            preview = retainTaxLabel(preview, rawTable, otherText);
          }
          if (cashItems || matchedRegister) {
            const disputed = hasUncertainPhotoDate(initial.receiptText) || (witness && hasUncertainPhotoDate(witness));
            preview = { ...preview, billDate: disputed ? null : preview.billDate, requiresReview: true, itemAmountsNeedReview: true };
          }
          if (partial?.invoiceSuggestion) {
            preview = { ...partial, receiptText: preview.receiptText, total: null, requiresReview: true,
              billDate: hasUncertainPhotoDate(initial.receiptText) || hasUncertainPhotoDate(witness ?? "") ? null : partial.billDate };
          }
          if (offlineSync && !devicePreview) preview = guardVisualPayable(preview, initial, rawTable, otherText, corroboration);
          if (offlineSync && !partial && !devicePreview) preview = corroboratedSummary(preview, rawTable, otherText);
          if (offlineSync && !partial) preview = preservePrintedLabels(namedTaxItem(preview, rawTable), rawTable, otherText);
          if (offlineSync) preview = trimMerchantAddress(preview,rawTable);
          if (offlineSync && phone && !devicePreview && !hasUncertainPhotoDate(phone.receiptText))
            preview = reconcileInvoiceHeader(preview, phone, readLocalReceiptOcrText(phone.receiptText) ?? "");
          if (
            offlineSync &&
            !devicePreview &&
            !partial &&
            corroboration &&
            phone &&
            !hasUncertainPhotoDate(phone.receiptText)
          ) {
            preview = corroborateCheckedPrint(preview, phone, corroboration);
          }
          if (direct) preview = retainCheckedReview(direct, preview, corroboration);
          if (offlineSync) preview = contextualLabels(recoverWrappedVisual(preview, phone ?? deviceRead?.spelling, corroboration));
          if (offlineSync) {
            preview = includedVatService(preview, phone, corroboration);
            preview = keepPrintedLabels(preview, direct);
            preview = corroborateRegister(preview, phone ?? deviceRead?.spelling, corroboration);
            if (!direct && !devicePreview && !partial && corroboration && !initial.invoiceSuggestion &&
                (!initial.total || Number(initial.total) === corroboration.total)) {
              preview = recoverWitnessedBasket(preview, corroboration, initial.receiptText);
            }
          }
          if (offlineSync) preview = corroboratePrintedMerchant(preview, phone ?? deviceRead?.spelling ?? direct, corroboration);
          preview = preserveReceiptSections(preview, suggestion ?? deviceRead?.verified ??
            (!preview.total || preview.total === deviceRead?.fieldEvidence?.total ? deviceRead?.fieldEvidence : undefined));
          // Later whole-receipt heuristics cannot modify fields excluded from
          // a scoped read, even when the provider declined or failed.
          if (fieldScoped)
            preview = recognition.value;
          // Use the same fare/price arithmetic when only online OCR could
          // resolve the printed currency glyph. Preserve conflicting fields for review.
          if (!devicePreview && !preview.total && !preview.invoiceSuggestion && !preview.disputedSaleDate &&
              !preview.currencyWarning && !preview.participants.length && !preview.splitAllocations.length) {
            const raw = readLocalReceiptOcrText(preview.receiptText);
            const fare = raw && !classifyUnsettledPurchaseDocument(raw) &&
              pesoTransitFare(raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean), currency);
            if (fare && (!preview.billDate || preview.billDate === fare.date) && preview.currency === fare.currency) {
              preview = {...preview, total:fare.total, items:fare.items, merchantName:fare.merchant, billDate:fare.date,
                requiresReview:true, itemAmountsNeedReview:true, sectionEvidence:fare};
            }
          }
          if (regional?.piece) {
            const base = regional.preview, printed = regional.piece;
            const items = preview.items.length === printed.rows.length &&
              preview.items.every((r,i) => (!printed.rows[i].amount || r.amount === printed.rows[i].amount) && r.amount) &&
              preview.items.reduce((sum,r)=>sum+Math.round(Number(r.amount)*100),0) === Math.round(Number(printed.total)*100)
              ? preview.items : base.items;
            preview = {...base, items, requiresReview:true, itemAmountsNeedReview:true};
          }
          if (regional?.field.field === "items" && regional.preview.invoiceSuggestion) {
            const base = regional.preview;
            const samePrices = preview.items.length === base.items.length &&
              preview.items.every((row,i) => row.amount === base.items[i].amount);
            const items = base.invoiceSuggestion!.items.map((item,i) => samePrices ? {...item,description:preview!.items[i].description} : item);
            preview = {...base, items, invoiceSuggestion:{...base.invoiceSuggestion!,items},
              requiresReview:true, itemAmountsNeedReview:true};
          }
          const piece = deviceRead?.piece;
          if (!fieldScoped && piece && !devicePreview && !preview.currencyWarning && preview.currency === "PHP" &&
              (!preview.total || preview.total === piece.total) && !preview.discount && !preview.tip && !preview.serviceCharge &&
              (!preview.invoiceSuggestion || preview.invoiceSuggestion.total === piece.total) &&
              !preview.participants.length && !preview.splitAllocations.length) {
            const items = matchPieceBasket(piece, preview.items, rawTable);
            if (items) {
              const basket = {currency:"PHP",items,total:piece.total};
              preview = {...preview,...basket, merchantName:piece.merchant, invoiceSuggestion:basket,
                requiresReview:true,itemAmountsNeedReview:true};
            }
          }
          const invoice = deviceRead?.invoiceOnly;
          const basket = invoice?.sectionEvidence;
          // Preserve a byte-matched counted basket in the editable invoice.
          // Approval remains mandatory and a conflicting online total wins review.
          if (!fieldScoped && basket?.total && basket.items?.length && invoice?.invoiceSuggestion &&
              !preview.currencyWarning && preview.currency === basket.currency && !preview.discount && !preview.tip && !preview.serviceCharge &&
              (!preview.total || preview.total === basket.total) &&
              (!preview.invoiceSuggestion || preview.invoiceSuggestion.total === basket.total) &&
              !preview.participants.length && !preview.splitAllocations.length) {
            preview = {...preview, items:basket.items, total:basket.total, invoiceSuggestion:invoice.invoiceSuggestion,
              requiresReview:true, itemAmountsNeedReview:true, sectionEvidence:basket};
            if (invoice.merchantName && /^(?:sales? inv[o0d][i1l]ce|tax invoice)$/i.test(preview.merchantName ?? ""))
              preview = {...preview, merchantName:invoice.merchantName};
          }
          const skuRows = deviceRead?.skuRows;
          const skuPreview = deviceRead?.suggestion;
          if (skuRows && skuPreview?.total && !fieldScoped && !preview.currencyWarning && !preview.invoiceSuggestion &&
              preview.currency === "PHP" && (!preview.total || preview.total === skuPreview.total) &&
              !preview.tip && !preview.discount && !preview.serviceCharge && !preview.participants.length &&
              !preview.splitAllocations.length) {
            const visual = corroboration?.line_items;
            // Fill a disputed extension only when the reader independently
            // prices the complete table, in order, and the settlement agrees.
            const matches = Array.isArray(visual) && visual.length === skuRows.length &&
              Number(corroboration?.total) === Number(skuPreview.total) && corroboration?.currency === "PHP" &&
              visual.every((row,i) => typeof row?.amount === "number" && row.amount > 0 && row.confidence_score >= 70 &&
                (skuRows[i].amount === null || Math.round(row.amount*100) === Math.round(Number(skuRows[i].amount)*100)) &&
                typeof row.description === "string" && (skuRows[i].description.toLowerCase().match(/[a-z]{3,}/g) ?? []).some(token => row.description.toLowerCase().includes(token))) &&
              visual.reduce((sum,row)=>sum+Math.round(row.amount*100),0) === Math.round(Number(skuPreview.total)*100);
            const items = skuRows.map((item,i)=>({...item,amount:item.amount ?? (matches ? visual[i].amount.toFixed(2) : null)}));
            preview = {...preview, total:skuPreview.total, items, requiresReview:true, itemAmountsNeedReview:true};
            preview = skuHeaderFields(preview,deviceRead?.skuTextRows ?? [],corroboration);
          }
          const cashSale = deviceRead?.cashSale;
          if (cashSale && !fieldScoped && !preview.invoiceSuggestion && !preview.currencyWarning &&
              preview.currency === "PHP" && (!preview.total || preview.total === cashSale.total) &&
              !preview.discount && !preview.tip && !preview.serviceCharge && !preview.participants.length &&
              !preview.splitAllocations.length) {
            const date = deviceRead?.cashierDate;
            preview = {...preview, ...cashSale, ...(date && !preview.disputedSaleDate && (!preview.billDate || preview.billDate.slice(5,10) === date.slice(5)) ? {billDate:date+"T00:00:00.000Z"} : {}), requiresReview:true, itemAmountsNeedReview:true};
          }
          if (!fieldScoped && deviceRead?.fiscalRows && !preview.invoiceSuggestion && !preview.currencyWarning &&
              preview.currency === "PHP" && !preview.discount && !preview.tip && !preview.serviceCharge) {
            const goods = boundedFiscalBasket(preview.items,preview.total,deviceRead.fiscalRows);
            if (goods) preview = {...preview,items:goods,requiresReview:true,itemAmountsNeedReview:true};
          }
          if (!fieldScoped && !partial && corroboration) preview = visualUnitRegister(preview,rawTable,otherText,corroboration) ?? corroboratedQuantitySale(preview,rawTable,corroboration) ?? preview;
          if (offlineSync && preview.currency === "PHP" && !preview.invoiceSuggestion && !preview.currencyWarning) {
            // Derive the header date from the complete optical input even when
            // the visual reader was only asked for the item table.
            const date = salesHeaderDate(rawTable);
            if (date && (!corroboration?.transaction_date || fieldScoped || date === corroboration.transaction_date))
              preview = {...preview, billDate:date + "T00:00:00.000Z", disputedSaleDate:false,
                sectionEvidence:{...preview.sectionEvidence, currency:"PHP", date}};
          }
          const result = { ...draftMeta, preview, readyForReviewableBill:!preview.invoiceSuggestion && completeChargedReceipt(preview) && canSaveReceiptForReview(preview),
            reliableForScopedSplit:Boolean(preview.billDate && preview.total && !preview.requiresReview &&
              assessReceiptPreviewQuality(preview).reliableForFastPath) };
          const draft = prefix && draftId
            ? { ...result, draftId, attemptId:billAttemptForReceipt(draftId,scope), refining:false }
            : null;
          const draftStarted = performance.now();
          if (prefix && draft) await storeReceiptDraft(prefix, draft);
          const timings = [
            `receipt_backup;dur=${backupMs.toFixed(1)};desc=${backupRoute}`,
            "receipt_device;desc=" + (direct ? "checked_visual" : rotated ? "rotated_review" : devicePreview ? "accepted" : preview.deviceItemEvidence ? "items_review" : initial === deviceRead?.suggestion ? "partial_review" : "server"),
            "receipt_result;desc=" + (devicePreview ? "device" : preview.backupParser ? "backup_review" : "clover"),
            `receipt_input;dur=${(ocrStarted - readStarted).toFixed(1)}`,
            `receipt_ocr;dur=${(Math.max(0, recognitionStarted - ocrStarted)).toFixed(1)}`,
            `receipt_storage;dur=${(original.value + performance.now() - draftStarted).toFixed(1)}`,
            `receipt_finalize_parallel;dur=${(draftStarted - recognitionStarted).toFixed(1)}`,
          ];
          if (optical.outcome) timings.push(`receipt_worker;desc="${optical.outcome}"`);
          if (optical.localOcrMs !== undefined && optical.threads !== undefined) {
            timings.push(`receipt_recognition;dur=${optical.localOcrMs.toFixed(1)};desc="${optical.threads} threads"`);
          }
          if (optical.detectionAndCropsMs !== undefined && optical.textRecognitionMs !== undefined) {
            timings.push(`receipt_regions;dur=${optical.detectionAndCropsMs.toFixed(1)}`,
              `receipt_text;dur=${optical.textRecognitionMs.toFixed(1)}`);
          }
          return NextResponse.json(draft ?? result, { headers: { "Server-Timing": timings.join(", ") } });
        });
      }
      const { readUploadedFileText } = await import("@/lib/import-file-text.server");
      receiptText = await readUploadedFileText(selectedFile, undefined, {importMode:"receipt", sourceBytes:validationInput.bytes});
      const rejection = getClearLocalPhotoRejection({
        text: readLocalReceiptOcrText(receiptText) ?? receiptText,
        fileName: selectedFile.name,
        fileType: selectedFile.type,
      });
      if (rejection) throw rejection;
      localPreview = isReceiptPdf(selectedFile)
        ? parseReceiptPhotoText(receiptText, normalizeRegionalPreferences(user.regionalPreferences).baseCurrency) : parseReceiptText(receiptText);
    } catch (error) {
      if (isReceiptPdf(selectedFile) && (await import("@/lib/import-file-text.server")).isPdfPasswordError(error)) {
        return NextResponse.json({ error: "This receipt PDF needs a password. Choose an unlocked copy to add the bill.",
          code: "IMPORT_PASSWORD_REQUIRED" }, { status: 422 });
      }
      if (error instanceof NonFinancialUploadError) {
        if (workspace) await prisma.auditLog.create({ data: {
          workspaceId: workspace.id, actorUserId: user.id,
          action: "import.scope_rejected", entity: "SplitBillReceiptPreview", entityId: null,
          metadata: { rejection_reason_code: error.reasonCode, rejection_rule_id: error.ruleId, evidence_source: "server_ocr" },
        } }).catch(() => null);
        return NextResponse.json({ error: error.message, code: "I-108", ...getUploadRejectionDetails(error), retryable: false }, { status: 422 });
      }
      if (!isReceiptPdf(selectedFile)) {
        throw error;
      }
      console.warn("Local receipt extraction failed; trying backup parser", error);
      localPreview = parseReceiptText("");
    }
    const readingText = readLocalReceiptOcrText(receiptText) ?? receiptText;
    const [preview] = await Promise.all([
      classifyUnsettledPurchaseDocument(readingText) ? localPreview : tryReceiptBackup({
        consentUserId: user.id,
        file: selectedFile,
        bytes: validationInput.bytes,
        receiptText: readingText,
        preview: localPreview,
        onUsage: recordUsage,
      }),
      uploadObject(receiptStorageKey, validationInput.bytes, selectedFile.type || "application/octet-stream"),
    ]);
    if (workspace) {
      const localParser = estimateLocalParserTokens(readingText);
      after(async () => {
        await prisma.auditLog.create({
          data: {
            workspaceId: workspace.id,
            actorUserId: user.id,
            action: "import.parser_usage",
            entity: "SplitBillReceiptPreview",
            entityId: null,
            metadata: {
              version: 1,
              selectedParser: preview.backupParser ? "backup_parser" : "local_parser",
              localParser,
              backupParserInvoked: Boolean(preview.backupParser),
            },
          },
        }).catch(() => null);
      });
    }
    const result = { preview, ...draftMeta, readyForReviewableBill:canSaveReceiptForReview(preview), reliableForScopedSplit: Boolean(preview.billDate) && assessReceiptPreviewQuality(preview).reliableForFastPath };
    if (prefix && draftId) {
      const draft = { ...result, draftId, attemptId:billAttemptForReceipt(draftId,scope), refining:false };
      await storeReceiptDraft(prefix, draft);
      return NextResponse.json(draft);
    }
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Unable to preview receipt",
      },
      { status: 400 }
    );
  }
}
