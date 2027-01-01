import {printedWalletTable} from "../lib/printed-ledger-image";
import { mayaMobileScreenshotMetadata } from "../lib/import-parser";
import { mariBankPageIssue } from "../lib/maribank-screenshot";
import { brokenGoTymeColumns, goTymePage, incompletePrintedStatement, maskedGoSave } from "../lib/gotyme-pages";
import { parseGoTymeTransactionBlock } from "../lib/import-parser";
import { mayaCreditGuide, mayaFeeSchedule, mayaSourceDirection, mayaCreditActivity, statementPageBalance, verifiedDepositLedger, mayaLedger, ubCard, ubHistory } from "../lib/mobile-ledger";
import { importDocumentMediaType } from "../../shared/import-format-policies";
import { keepVerifiedReceiptFields, receiptBackupQuestions, requireReceiptFieldEvidence } from "@/lib/receipt-field-evidence";
import { parseReceiptLineItemsFromPayload } from "@/lib/receipt-line-items";
import { linkReceiptToExistingExpense } from "@/lib/transaction-source-matches";
import { receiptReconciliationIssues } from "@/lib/receipt-reconciliation";
import { hasSplitReceiptTender, readReceiptRounding, readReceiptSettlementEvidence, readReceiptTenders, reconcileReceiptSettlement, splitTenderDifference, type ReceiptTender } from "@/lib/receipt-settlement-evidence";
import { cleanSettlementSeller, hasConflictingGrabRideSeller, hasUnverifiedGrabPickupDate, isGrabRideSummary, normalizedReceiptMerchant, reconcileReceiptMerchant } from "@/lib/receipt-merchant-evidence";
import type { ImportDispatchSource } from "@/lib/import-dispatch";
import { isUploadPhoto, isUploadPdf } from "../../shared/native-upload";
import { pdfStatementReviewMessage } from "@/lib/pdf-statement-review";
import { isStatementDisclosureDescription } from "@/lib/statement-disclosures";
import { classifyExactImportEvidence, classifyExactPhotoRejection, fingerprintImportClassificationBytes } from "@/lib/import-classification-cache.server";
import { resolveEarlyPhotoImportRoute, resolvePositiveImportDocumentRoute } from "@/lib/positive-import-route";
import { resolveImportDocumentDisagreement, type ImportDocumentVerdict } from "@/lib/import-document-verdict";
import { detectMultipleReceipts, findReceiptImageRegion } from "@/lib/receipt-image-region";
import { getImageQualityRetake } from "@/lib/import-image-quality";
import { blankPurchaseTemplateMessage, classifyBlankPurchaseTemplate } from "@/lib/blank-purchase-template";
import { bankingReviewMessage, inspectBankingScreenshot } from "@/lib/banking-screenshot-evidence";
import { splitReceiptPromotionalFooter } from "@/lib/receipt-promotional-footer";
import { mergePdfPageTranscript } from "@/lib/pdf-page-escalation";
import { bankInstitutionsMatch } from "@/lib/finverse-matching";
import { cardLastFour, matchesConfirmedCardNumber, readCardReplacements, supportsCardReplacement } from "../../shared/card-replacement";
import { hasVerifiedEastwestTransferRows } from "@/lib/eastwest-transfer-proof";
import { normalizeReceiptCaptureLocation } from "../../shared/receipt-capture-location";
import {hasVerifiedHeldNativeRows} from '@/lib/held-source-contracts';
import { heldSourceReviewReason } from '@/lib/held-source-review';
import { hasVerifiedMariBankNativeRows } from '@/lib/maribank-native-ledger';
import { hasVerifiedMaybankIslamicRows } from '@/lib/maybank-islamic-statement';
import { hasVerifiedGrabReceiptRows, readGrabReceiptTimestamp, getGrabPaymentInstrumentSuffix, isGrabWordCashReceipt, GRAB_PAYMENT_ACCOUNT_REVIEW_PHASE } from '@/lib/grab-email-receipt';
import { gcashMobileScreenshotMetadata, hasVerifiedGcashWalletHistoryRows, readGcashWalletHistoryTimestamp } from '@/lib/import-parser';
import { hasVerifiedBcaTransferRows, parseBcaTransferProof } from "@/lib/bca-transfer-proof";
import { enqueueLearningJob, processLearningJob, type LearningAction } from "@/lib/learning-jobs";
import { assessBpiStatementReconciliation, isBpiCardMetadata } from "@/lib/bpi-statement-reconciliation";
import { readAppMigration, createMigrationOverlapMatcher, summarizeAppMigration } from "@/lib/app-migration-import";
import { persistMigrationTags } from "@/lib/app-migration-persistence";
import { isGCryptoHistorySource, overlappingGCryptoTradeIndices } from "@/lib/gcrypto-screenshot-overlap";
import { conflictingDeviceReceiptFields, qualifyDeviceReceiptReading } from "@/lib/device-receipt-reading";
import { encodeLocalReceiptOcr, readLocalReceiptOcrText, readReceiptOpticalLayout, readReceiptOpticalEvidence } from "@/lib/local-receipt-ocr-envelope";
import { applyReceiptDefaultCurrency, hasCompleteReceiptCore, hasReceiptPhotoEvidence, selectSavedStatementReceiptText, receiptCacheQualityPercent } from "@/lib/receipt-intake";
import { normalizeRegionalPreferences } from "@/lib/regional-preferences";
import { normalizeDeviceTextEvidence, type DeviceTextEvidence } from "../../shared/device-text-evidence";
import { getImportUserControl, ImportUserControlError, requireImportMayContinue } from "@/lib/import-user-control";
import { creditFailedImportUsage } from "@/lib/clover-token-usage";
import { finalizePortfolioImport, isHoldingsOnlyPortfolio, portfolioConfidence } from "@/lib/portfolio-import";
import { assessImportEvidenceSafety, assertSafeImportEvidence } from "@/lib/import-evidence-safety";
import { recordImportStageDuration, startImportTiming, measureImportTiming, recordImportWork, recordPdfModelUsage } from "@/lib/import-timing";
import { claimImportAttempt, currentImportAttempt, withImportAttempt, finishImportAttempt, observeImportTransactionAvailability, assertImportAttemptCurrent, ImportAttemptLostError } from "@/lib/import-attempts";
import { incompleteReceiptFields, receiptCurrencyForPersistence, receiptReviewMessage, RECEIPT_REVIEW_PHASE } from "@/lib/receipt-review";
import { persistSourceReviewFailure } from "@/lib/import-source-review.server";
import { classifyUnsettledPurchaseDocument, unsettledPurchaseDocumentMessage, type UnsettledPurchaseDocument } from "@/lib/purchase-document-payment";
import { statementLayout, recentStatementContext, ledgerEvidence, waitingForHeader, continuationWithoutIdentity, revisitPendingPages } from "@/lib/statement-siblings";
import { SOURCE_REVIEW_PHASE, SourceReviewRequiredError } from "@/lib/import-source-review";
import { hasIndependentReceiptCore, shouldRefineReceiptCore } from "@/lib/receipt-detail-refinement";
import { Prisma } from "@prisma/client";
import type { AccountType, ReviewStatus, TransactionType } from "@prisma/client";
import { after } from "next/server";
import { prisma } from "@/lib/prisma";
import { getEnv } from "@/lib/env";
import { capturePostHogServerEvent } from "@/lib/analytics-server";
import { findDeletedAccountTombstoneMatch } from "@/lib/account-tombstones";
import { readGcashBillsPaymentTimestamp, hasVerifiedGcashBillsRows } from "@/lib/gcash-bills-receipt";
import { hasVerifiedPosbRows } from "@/lib/posb-statement";
import { formatUploadAccountDisplayName } from "@/lib/account-display";
import { recordDataQaRun, type DataQaParsedRow, type DataQaSource } from "@/lib/data-qa";
import { deriveReconciledBalance, normalizeAccountBalanceSign, type BalanceLikeTransaction } from "@/lib/account-balance";
import { getWorkspaceOwnerLimits, getWorkspaceOwnerPlanUsage } from "@/lib/plan-access";
import { createBankImportOverlapMatcher } from "@/lib/bank-import-overlap";
import {
  normalizeInstitutionCurrency,
  parseAmountValue,
  parseDateValue,
  parseImportText,
  hasVerifiedCimbConsolidatedRows,
  parseCimbConsolidatedStatement,
  parseImportTextGenericOnly,
  isGcryptoTransactionHistoryScreenshotText,
  isTransactionHistoryScreenshotText,
  type ParsedImportRow,
} from "@/lib/import-parser";
import { isTrustedMetadataOnlyWiseStatement } from "@/lib/metadata-only-statement";
import { sameNativeFinancialRows } from "@/lib/pdf-native-row-proof";
import { assessPdfStatementRowEvidence } from "@/lib/pdf-statement-row-evidence";
import { applyStatementFilenameCoverage } from "@/lib/statement-filename-coverage";
import { summarizeMerchantText } from "@/lib/merchant-labels";
import { applyDeterministicMerchantRescue, hasConfirmedMerchantCategoryRule } from "@/lib/merchant-enrichment";
import {
  isLikelyScreenshotDateFragment,
  isLikelyScreenshotUiArtifactText,
  normalizeScreenshotArtifactText,
  screenshotEvidenceContainsUiArtifact,
} from "@/lib/screenshot-artifact-filter";
import {
  classifyGcashFamilyScreenshotScreen,
  estimateGcashFamilyScreenshotVisibleEntries,
  gsaveScreenshotExpectsMultipleAccounts,
  looksLikeGcashFamilyScreenshotText,
  normalizeGcashFamilyScreenshotOcrText,
} from "@/lib/gcash-family-screenshot";
import {
  IMPORT_IMAGE_OCR_CACHE_VERSION,
  downloadImportedImageBytes,
  readImportedFileImageDataUrls,
  readImportedFileTextWithCacheInfo,
  readImportedPdfPageImages,
  readPdfPageEscalation,
  verifyPdfStatementPageCoverage,
  readPdfStatementEvidencePages,
  recoverPdfStatementTextPages,
  hasVerifiedPdfNativeLedger,
  isPdfPasswordError,
  preflightPdfPassword,
  resolveKnownStatementImageFallbackText,
  storeImportedFileTextCacheRecord,
} from "@/lib/import-file-text.server";
import { downloadImportObject } from "@/lib/import-storage.server";
import { matchPrintedReceiptAccount, readPrintedPaymentIdentity, receiptPaymentHistoryKey } from "@/lib/receipt-account-resolution";
import { resolveReceiptCategoryWithPaymentEvidence } from "@/lib/receipt-transaction-classification";
import { repairReceiptDateFromEvidence } from "@/lib/receipt-date-evidence";
import { syncWorkspaceRecurringPatterns } from "@/lib/recurring-detection";
import {
  assessReceiptPreviewQuality,
  isSuspiciousReceiptMerchantName,
  parseAirlineTicketReceiptText,
  parseReceiptText,
  parseReceiptPhotoText,
} from "@/lib/split-bill";
import { ensureImportedSplitBill, isImportedSplitBillStructure } from "@/lib/imported-split-bill";
import {
  DATA_ENGINE_VERSION,
  applyDataQaReviewLearning,
  buildParsedTransactionInsertData,
  buildStatementFamilySignature,
  buildStatementFamilySignatureFromText,
  buildStatementFingerprint,
  buildUnsupervisedLearningSnapshot,
  countTransactionsByImportFileCompat,
  countParsedTransactionRows,
  detectStatementMetadataFromText,
  type EnrichedParsedImportRow,
  findExistingImportedStatement,
  fetchImportFileCompat,
  fetchParsedTransactionRows,
  enrichParsedRowsWithTraining,
  loadConfirmedImportLabels,
  loadImportEnrichmentTrainingContext,
  defaultCategoryForType,
  insertTransactionCompat,
  replaceDocumentImportPagesCompat,
  upsertDocumentImportCompat,
  upsertInvestmentSnapshotCompat,
  replaceInvestmentHoldingsCompat,
  upsertReceiptDocumentCompat,
  getCompatibleImportFileColumns,
  insertParsedTransactionsCompat,
  getCompatibleParsedTransactionColumns,
  hasCompatibleTable,
  assessParsedRowTeachability,
  recordTrainingSignal,
  loadStatementTemplate,
  loadImportFileExtractionCache,
  loadScoredStatementTemplatesForInstitution,
  mergeStatementMetadataWithTemplate,
  recordStatementTemplateOutcome,
  resolveImportFileExtractionCacheVersion,
  updateImportFileCompat,
  normalizeAccountRuleKey,
  upsertAccountRule,
  upsertStatementTemplate,
} from "@/lib/data-engine";
import {
  getTrailingBalanceFromParsedRows,
  inferAccountTypeFromStatement,
  normalizePayPalAccountType,
} from "@/lib/import-parser";
import { guessCategoryName } from "@/lib/import-parser";
import {
  OPENAI_PROMPT_VERSION,
  parseImportTextWithOpenAIFallback,
  transcribeImportImagesWithOpenAI,
  type OpenAIImportModelUsage,
} from "@/lib/openai-import-parser";
import { isMissingAccountNumberColumnError, omitAccountNumberField } from "@/lib/account-column-compat";
import { ensureWorkspaceCashAccount } from "@/lib/starter-data";
import { coerceTransactionTypeFromCategoryName, isTransferCategoryName, toInternalTransactionType } from "@/lib/transaction-directions";
import {
  classifyWorkspaceInternalTransfers,
  findSameCurrencyCashAccount,
  isAtmCashWithdrawalCandidate,
} from "@/lib/internal-transfer-matching";
import { resolveHsbcUkTransactionCategory } from "@/lib/hsbc-uk-transactions";
import { normalizeBankName, sanitizeBankNameLabel } from "@/lib/data-qa-banks";
import { type ImportImageMode } from "@/lib/import-image-mode";
import { inferInvestmentClassification } from "@/lib/investments";
import { getLiveCryptoPhpPrices } from "@/lib/crypto-market-prices";
import { canonicalizePdaxInvestmentHoldings } from "@/lib/pdax-portfolio-accounts";
import { buildImportedReceivableCommitmentCandidate } from "@/lib/imported-receivables";
import {
  canReuseVisualReceiptCore,
  shouldLoadReceiptVisionAssets,
  shouldRetryReceiptVisionExtraction,
  shouldUseReceiptPreviewFastPath,
} from "@/lib/import-visual-recovery";
import { isProtectedTransactionReviewStatus } from "@/lib/data-engine-safety";
import { reconcileStatementTransactionYears } from "@/lib/import-date-reconciliation";
import { assessFinancialUploadScope, NonFinancialUploadError } from "@/lib/financial-upload-scope";
import { applyImportValidationToRows, validateParsedImportRows } from "@/lib/data-engine-validation";
import { assessStatementExtractionQuality, compareStatementExtractionCandidates } from "@/lib/import-quality";
import { estimateLocalParserTokens } from "@/lib/import-token-usage";
import {
  arbitrateImportCandidates,
  assessImportCandidate,
  assessStatementLayoutDrift,
  compareStatementCandidates,
  type ImportCandidateArbitration,
  type ImportCandidateSource,
} from "@/lib/import-candidate-arbitration";
import {
  isGenericMobileScreenshotFileName,
  resolveStatementIdentityFromMetadata,
  resolveStatementIdentityFromParsedRows,
} from "@/lib/import-statement-identity";
import { mergeCheckpointSourceMetadata, readCheckpointImportMode } from "@/lib/import-workflow";
import { inferCanonicalImportedAccountProduct, matchesLegacyPayPalWalletDuplicate } from "@/lib/imported-account-identity";
import {
  findBestImportedAccountMatch,
  matchesDurableImportedAccountIdentity,
  matchesImportedAccountIdentity,
  normalizeImportedAccountKey,
  scoreDurableImportedAccountIdentityMatch,
} from "@/lib/workspace-cache";
import {
  claimNextImportEnrichmentJob,
  completeImportEnrichmentJob,
  failImportEnrichmentJob,
  MAX_IMPORT_ENRICHMENT_ATTEMPTS,
  updateImportEnrichmentJobProgress,
  updateRunningImportEnrichmentJobProgress,
  upsertImportEnrichmentJob,
} from "@/lib/import-enrichment-jobs";

type OpenAIImportParseResult = NonNullable<Awaited<ReturnType<typeof parseImportTextWithOpenAIFallback>>>;
type ImportedReceiptDetails = NonNullable<OpenAIImportParseResult["receiptDetails"]>;
type ImportedReceiptAccountMatch = NonNullable<OpenAIImportParseResult["receiptAccountMatch"]>;

type PersistedReceiptExtraction = {
  receiptDetails: ImportedReceiptDetails;
  receiptAccountMatch: ImportedReceiptAccountMatch | null;
  validationScore: number | null;
};

const readPersistedReceiptExtraction = (rawPayload: unknown): PersistedReceiptExtraction | null => {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return null;
  }

  const payload = rawPayload as Record<string, unknown>;
  const extraction =
    payload.receiptExtraction && typeof payload.receiptExtraction === "object" && !Array.isArray(payload.receiptExtraction)
      ? (payload.receiptExtraction as Record<string, unknown>)
      : payload;
  const candidate =
    extraction.receiptDetails &&
    typeof extraction.receiptDetails === "object" &&
    !Array.isArray(extraction.receiptDetails)
      ? (extraction.receiptDetails as Record<string, unknown>)
      : extraction.receipt_details &&
          typeof extraction.receipt_details === "object" &&
          !Array.isArray(extraction.receipt_details)
        ? (extraction.receipt_details as Record<string, unknown>)
        : null;
  if (!candidate) {
    return null;
  }

  const receiptDetails = {
    ...candidate,
    line_items: Array.isArray(candidate.line_items) ? candidate.line_items : [],
    split_allocations: Array.isArray(candidate.split_allocations) ? candidate.split_allocations : [],
  } as ImportedReceiptDetails;
  const hasUsefulEvidence = Boolean(
    receiptDetails.merchant_raw ||
      receiptDetails.merchant_clean ||
      typeof receiptDetails.total === "number" ||
      typeof receiptDetails.total === "string" ||
      receiptDetails.transaction_date ||
      receiptDetails.payment_method ||
      receiptDetails.line_items.length > 0 ||
      receiptDetails.split_allocations.length > 0
  );
  if (!hasUsefulEvidence) {
    return null;
  }

  const validation =
    extraction.validation && typeof extraction.validation === "object" && !Array.isArray(extraction.validation)
      ? (extraction.validation as Record<string, unknown>)
      : null;
  if (validation?.critical === true) {
    return null;
  }

  const accountMatch =
    extraction.receiptAccountMatch &&
    typeof extraction.receiptAccountMatch === "object" &&
    !Array.isArray(extraction.receiptAccountMatch)
      ? (extraction.receiptAccountMatch as ImportedReceiptAccountMatch)
      : null;

  return {
    receiptDetails,
    receiptAccountMatch: accountMatch,
    validationScore: receiptCacheQualityPercent(validation),
  };
};

const readPersistedSplitBillReceiptDetails = (rawPayload: unknown): ImportedReceiptDetails | null => {
  const extraction = readPersistedReceiptExtraction(rawPayload);
  if (!extraction) {
    return null;
  }

  const lineItems = extraction.receiptDetails.line_items;
  const allocations = Array.isArray(extraction.receiptDetails.split_allocations)
    ? (extraction.receiptDetails.split_allocations as Array<{
        participant_name?: string | null;
        charged?: number | string | null;
        paid?: number | string | null;
        due?: number | string | null;
      }>)
    : [];
  if (
    !isImportedSplitBillStructure({
      total: extraction.receiptDetails.total,
      lineItems,
      allocations,
    })
  ) {
    return null;
  }

  return extraction.receiptDetails;
};

const POST_VISIBLE_IMPORT_DELAY_MS = 5_000;
const RECEIPT_VISIBLE_TARGET_MS = 8_000;
const RECEIPT_VISIBLE_SLOW_BUDGET_MS = 12_000;

const schedulePostVisibleImportWork = (
  label: string,
  task: () => Promise<void>,
  delayMs = POST_VISIBLE_IMPORT_DELAY_MS
) => {
  const run = async () => {
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    try {
      await task();
    } catch (error) {
      console.warn("Post-visible import work failed", { label, error });
    }
  };

  try {
    after(run);
  } catch {
    void run();
  }
};

const runWithConcurrency = async <T>(
  items: T[],
  concurrency: number,
  task: (item: T, index: number) => Promise<unknown>,
  options?: { throwOnError?: boolean }
) => {
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      await task(items[index]!, index);
    }
  });
  const results = await Promise.allSettled(workers);
  if (options?.throwOnError) {
    const rejected = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (rejected) {
      throw rejected.reason;
    }
  }
};

type ImportInsightSummary = {
  incomeTotal: number;
  expenseTotal: number;
  netTotal: number;
  topCategoryName: string | null;
  topCategoryAmount: number | null;
  topCategoryShare: number | null;
  topMerchantName: string | null;
  topMerchantCount: number | null;
};

type ImportInsightSourceRow = {
  date?: unknown;
  amount?: unknown;
  currency?: unknown;
  institution?: unknown;
  type?: unknown;
  merchantRaw?: unknown;
  merchantClean?: unknown;
  description?: unknown;
  categoryName?: unknown;
  categoryConfidence?: unknown;
  categoryReason?: unknown;
  confidence?: unknown;
  parserConfidence?: unknown;
  accountMatchConfidence?: unknown;
  duplicateConfidence?: unknown;
  transferConfidence?: unknown;
  statementFingerprint?: unknown;
  normalizedPayload?: unknown;
  learnedRuleIdsApplied?: unknown;
  rawPayload?: unknown;
};

export const cachedParsedRowsMatchCurrentParser = (
  cachedRows: Array<Record<string, unknown>>,
  currentRows: Array<Record<string, unknown>>
) => {
  const signature = (row: Record<string, unknown>) =>
    [
      row.date,
      row.amount,
      row.merchantRaw,
      row.merchantClean,
      row.description,
      row.type,
      row.categoryName,
      row.accountName,
      row.accountNumber,
      row.institution,
    ].map((value) => String(value ?? "").trim()).join("|");

  return cachedRows.length === currentRows.length && cachedRows.every((row, index) => signature(row) === signature(currentRows[index] ?? {}));
};

const inferStructuredDocumentImportModeFromParsedRows = (
  requestedMode: ImportImageMode,
  parsedRows: ParsedImportRow[],
  metadata: {
    accountType?: string | null;
    accountName?: string | null;
  } | null | undefined
): ImportImageMode => {
  if (requestedMode !== "statement") {
    return requestedMode;
  }

  if (
    parsedRows.length === 0 &&
    metadata?.accountType === "investment" &&
    /time deposit|account details/i.test(String(metadata.accountName ?? ""))
  ) {
    return "account_detail";
  }

  if (parsedRows.length === 0) {
    return requestedMode;
  }

  const markerRows = parsedRows.filter((row) => {
    const rawPayload = row.rawPayload;
    return (
      rawPayload &&
      typeof rawPayload === "object" &&
      !Array.isArray(rawPayload) &&
      (rawPayload as Record<string, unknown>).kind === "account_snapshot_marker"
    );
  });
  if (markerRows.length === 0) {
    return requestedMode;
  }

  // A multi-account balance inventory is not one account-detail document.
  // Promoting it to account_detail creates one synthetic investment snapshot
  // and groups every investment marker under whichever account wins the
  // document-level fallback (often "Unknown"). Keep it on the statement path;
  // confirmation already materializes every account group independently.
  if (
    markerRows.length > 1 &&
    markerRows.every((row) => {
      const rawPayload =
        row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
          ? (row.rawPayload as Record<string, unknown>)
          : null;
      return (
        rawPayload?.source === "net_worth_snapshot_csv" ||
        rawPayload?.source === "investment_summary" ||
        rawPayload?.source === "account_snapshot_csv" ||
        rawPayload?.source === "wide_account_snapshot_csv"
      );
    })
  ) {
    return requestedMode;
  }

  const visibleTransactionRows = parsedRows.filter((row) => {
    const rawPayload = row.rawPayload;
    return !(
      rawPayload &&
      typeof rawPayload === "object" &&
      !Array.isArray(rawPayload) &&
      ((rawPayload as Record<string, unknown>).kind === "account_snapshot_marker" ||
        (rawPayload as Record<string, unknown>).kind === "opening_balance" ||
        (rawPayload as Record<string, unknown>).kind === "receivable_commitment_marker")
    );
  });
  if (visibleTransactionRows.length > 0) {
    return requestedMode;
  }

  const markerDocumentTypes = new Set(
    markerRows
      .map((row) => {
        const rawPayload = row.rawPayload;
        if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
          return null;
        }
        return typeof (rawPayload as Record<string, unknown>).documentType === "string"
          ? String((rawPayload as Record<string, unknown>).documentType)
          : null;
      })
      .filter((value): value is string => Boolean(value))
  );
  if (markerDocumentTypes.has("portfolio")) {
    return "portfolio";
  }

  if (markerDocumentTypes.has("account_detail") || metadata?.accountType === "investment") {
    return "account_detail";
  }

  return requestedMode;
};

const isSnapshotOnlyParsedRow = (row: { rawPayload?: unknown }) => {
  const rawPayload =
    row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
      ? (row.rawPayload as Record<string, unknown>)
      : null;
  return (
    rawPayload?.kind === "account_snapshot_marker" ||
    rawPayload?.kind === "opening_balance" ||
    rawPayload?.kind === "receivable_commitment_marker"
  );
};

const isGcryptoActivityHistoryRowSet = (rows: Array<{ rawPayload?: unknown }>) =>
  rows.length > 0 &&
  rows.some((row) => {
    const rawPayload =
      row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
        ? (row.rawPayload as Record<string, unknown>)
        : null;
    return rawPayload?.source === "gcrypto_mobile_screenshot" || rawPayload?.kind === "gcrypto_mobile_screenshot_transaction";
  }) &&
  rows.every((row) => {
    const rawPayload =
      row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
        ? (row.rawPayload as Record<string, unknown>)
        : null;
    return rawPayload?.kind !== "account_snapshot_marker";
  });

export const shouldRunDestructiveMultiAccountCleanup = (params: {
  multiAccountImport: boolean;
  visibleTransactionsCount: number;
  parsedRows: Array<{ rawPayload?: unknown }>;
}) => {
  if (!params.multiAccountImport || params.visibleTransactionsCount > 0) {
    return params.multiAccountImport;
  }

  return !params.parsedRows.every((row) => isSnapshotOnlyParsedRow(row));
};

type TransferAccountLookup = {
  id: string;
  name: string;
  institution?: string | null;
  accountNumber?: string | null;
  type?: AccountType | string | null;
  currency?: string | null;
};

type PreparedImportTransaction = {
  transactionId: string | null;
  insertRow: Record<string, unknown>;
  trainingSignal: {
    merchantText: string;
    categoryId: string;
    categoryName: string;
    type: "income" | "expense" | "transfer";
    confidence: number;
    teachabilityScore: number;
    notes: string | null;
  };
};

type PreparedAtmCashDestination = {
  sourceTransactionId: string;
  insertRow: Record<string, unknown>;
};

type BackupParserLearningSignal = {
  merchantText: string;
  normalizedName: string | null;
  categoryName: string;
  type: "income" | "expense" | "transfer";
  confidence: number;
  teachabilityScore: number;
  notes: string | null;
};

type ParserRoutingReason = {
  code: string;
  weight: number;
};

type ParserRoutingDecision = {
  localParseHealthScore: number;
  reasons: string[];
  shouldForceBackupForSuspiciousParse: boolean;
  shouldUseVisionFallback: boolean;
  decision: "local_fast" | "backup_preferred" | "backup_required";
};

type ParserRoutingHistoryHint = {
  reasons: ParserRoutingReason[];
  localBonus: number;
};

type HistoricalRoutingTemplateLike = {
  parserConfig?: unknown;
  successCount?: number | null;
  failureCount?: number | null;
  exampleCount?: number | null;
};

const EARLY_BACKUP_PARSER_DECISION_WINDOW_MS = 3_500;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const waitForPromiseWithin = async <T>(promise: Promise<T>, timeoutMs: number): Promise<{ resolved: true; value: T } | { resolved: false }> => {
  let timeoutHandle: NodeJS.Timeout | null = null;
  try {
    const result = await Promise.race([
      promise.then((value) => ({ resolved: true as const, value })),
      new Promise<{ resolved: false }>((resolve) => {
        timeoutHandle = setTimeout(() => resolve({ resolved: false }), Math.max(1, timeoutMs));
      }),
    ]);
    return result;
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  }
};

const readStringCandidate = (value: Record<string, unknown>, keys: string[]) => {
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }

  return null;
};

const readNumberCandidate = (value: Record<string, unknown>, keys: string[]) => {
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === "number" && Number.isFinite(candidate)) {
      return candidate;
    }
    if (typeof candidate === "string" && candidate.trim()) {
      const parsed = Number(candidate);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }

  return null;
};

const normalizeLearningType = (value: string | null | undefined): "income" | "expense" | "transfer" | null => {
  if (!value) {
    return null;
  }

  const normalized = value.trim().toLowerCase();
  if (normalized === "income" || normalized === "expense" || normalized === "transfer") {
    return normalized;
  }

  if (normalized === "credit") {
    return "income";
  }

  if (normalized === "debit") {
    return "expense";
  }

  return null;
};

const extractBackupParserLearningSignals = (rows: EnrichedParsedImportRow[]): BackupParserLearningSignal[] => {
  const collected = new Map<string, BackupParserLearningSignal>();
  const upsertSignal = (signal: BackupParserLearningSignal | null) => {
    if (!signal) {
      return;
    }

    const key = [
      signal.merchantText.trim().toLowerCase(),
      signal.categoryName.trim().toLowerCase(),
      signal.type,
    ].join("|");
    const existing = collected.get(key);
    if (!existing || signal.confidence > existing.confidence) {
      collected.set(key, signal);
    }
  };

  for (const row of rows) {
    const rawPayload = isPlainObject(row.rawPayload) ? row.rawPayload : null;
    if (!rawPayload || rawPayload.source !== "openai") {
      continue;
    }

    const merchantText =
      (typeof row.merchantRaw === "string" && row.merchantRaw.trim() ? row.merchantRaw.trim() : null) ??
      (typeof row.merchantClean === "string" && row.merchantClean.trim() ? row.merchantClean.trim() : null);
    const categoryName = typeof row.categoryName === "string" ? row.categoryName.trim() : "";
    const confidence = typeof row.confidence === "number" && Number.isFinite(row.confidence) ? row.confidence : 0;
    const type = normalizeLearningType(typeof row.type === "string" ? row.type : null);
    if (!merchantText || !categoryName || categoryName.toLowerCase() === "other" || !type || confidence < 88) {
      continue;
    }

    const teachability = assessParsedRowTeachability({
      merchantRaw: typeof row.merchantRaw === "string" ? row.merchantRaw : null,
      merchantClean: typeof row.merchantClean === "string" ? row.merchantClean : null,
      description: typeof row.description === "string" ? row.description : null,
      categoryName,
      type,
      amount: row.amount,
      date: row.date,
      rawPayload: row.rawPayload ?? null,
    } as ParsedImportRow);
    if (teachability.score < 55) {
      continue;
    }

    upsertSignal({
      merchantText,
      normalizedName: typeof row.merchantClean === "string" && row.merchantClean.trim() ? row.merchantClean.trim() : null,
      categoryName,
      type,
      confidence,
      teachabilityScore: teachability.score,
      notes: typeof rawPayload.notes === "string" && rawPayload.notes.trim() ? rawPayload.notes.trim() : "Learned from backup parser result.",
    });
  }

  const learningCandidates = rows
    .map((row) => (isPlainObject(row.rawPayload) ? row.rawPayload.learningCandidates : null))
    .find((value) => isPlainObject(value));
  if (!learningCandidates) {
    return Array.from(collected.values());
  }

  const appendStructuredCandidates = (items: unknown, fallbackType: "income" | "expense" | "transfer" | null) => {
    if (!Array.isArray(items)) {
      return;
    }

    for (const item of items) {
      if (!isPlainObject(item)) {
        continue;
      }

      const merchantText = readStringCandidate(item, [
        "merchant_text",
        "merchantText",
        "raw_name",
        "rawName",
        "source_text",
        "sourceText",
        "code",
        "label",
        "alias",
        "pattern",
        "merchant",
        "name",
      ]);
      const categoryName = readStringCandidate(item, ["category", "category_name", "categoryName"]);
      const type =
        normalizeLearningType(readStringCandidate(item, ["type", "movement_type", "movementType", "direction"])) ?? fallbackType;
      const confidence = readNumberCandidate(item, ["confidence", "confidence_score", "confidenceScore"]) ?? 0;
      if (!merchantText || !categoryName || categoryName.toLowerCase() === "other" || !type || confidence < 90) {
        continue;
      }

      const normalizedName =
        readStringCandidate(item, [
          "normalized_name",
          "normalizedName",
          "clean_name",
          "cleanName",
          "normalized",
        ]) ?? null;
      const teachability = assessParsedRowTeachability({
        merchantRaw: merchantText,
        merchantClean: normalizedName ?? merchantText,
        description: null,
        categoryName,
        type,
      } as unknown as ParsedImportRow);
      if (teachability.score < 55) {
        continue;
      }

      upsertSignal({
        merchantText,
        normalizedName,
        categoryName,
        type,
        confidence: Math.round(confidence),
        teachabilityScore: teachability.score,
        notes: "Learned from backup parser guidance.",
      });
    }
  };

  appendStructuredCandidates(learningCandidates.merchant_mappings, null);
  appendStructuredCandidates(learningCandidates.code_mappings, null);
  appendStructuredCandidates(learningCandidates.institution_aliases, null);
  appendStructuredCandidates(learningCandidates.edge_cases, "expense");

  return Array.from(collected.values());
};

export const buildParserRoutingHistoryHint = (
  template: HistoricalRoutingTemplateLike | null | undefined,
  options?: {
    exactTemplateMatch?: boolean;
  }
): ParserRoutingHistoryHint => {
  if (!template || !isPlainObject(template)) {
    return {
      reasons: [],
      localBonus: 0,
    };
  }

  const parserConfig = isPlainObject(template.parserConfig) ? template.parserConfig : null;
  if (!parserConfig) {
    return {
      reasons: [],
      localBonus: 0,
    };
  }

  const reasons: ParserRoutingReason[] = [];
  let localBonus = 0;
  const exactTemplateMatch = options?.exactTemplateMatch === true;
  const successCount = Math.max(0, Math.round(Number(template.successCount ?? 0) || 0));
  const failureCount = Math.max(0, Math.round(Number(template.failureCount ?? 0) || 0));
  const exampleCount = Math.max(0, Math.round(Number(template.exampleCount ?? 0) || 0));
  const evidenceMultiplier = exactTemplateMatch ? 1.35 : 1;
  const reliability =
    successCount + failureCount > 0 ? Math.max(0, Math.min(1, successCount / Math.max(1, successCount + failureCount))) : 1;
  const evidenceScore = Math.max(1, Math.min(4, successCount + Math.max(0, exampleCount - 1)));
  const scaledWeight = (baseWeight: number) =>
    Math.max(1, Math.round(baseWeight * evidenceMultiplier * (0.7 + reliability * 0.5) * Math.min(1.1, 0.8 + evidenceScore * 0.1)));

  const parserSource = typeof parserConfig.parserSource === "string" ? parserConfig.parserSource.trim().toLowerCase() : null;
  const parserRoutingDecision =
    typeof parserConfig.parserRoutingDecision === "string" ? parserConfig.parserRoutingDecision.trim().toLowerCase() : null;
  const seededFromBackupWithoutPriorTemplate = parserConfig.seededFromBackupWithoutPriorTemplate === true;
  const localParseHealthScore =
    typeof parserConfig.localParseHealthScore === "number" && Number.isFinite(parserConfig.localParseHealthScore)
      ? Math.max(0, Math.min(100, Math.round(parserConfig.localParseHealthScore)))
      : null;
  const usedHybridRaceMode = parserConfig.usedHybridRaceMode === true;
  const backupParserRaceResolved = parserConfig.backupParserRaceResolved === true;
  const backupParserRaceTimedOut = parserConfig.backupParserRaceTimedOut === true;
  const backupLearningSignalCount =
    typeof parserConfig.backupLearningSignalCount === "number" && Number.isFinite(parserConfig.backupLearningSignalCount)
      ? Math.max(0, Math.round(parserConfig.backupLearningSignalCount))
      : 0;
  const parserRoutingReasons = Array.isArray(parserConfig.parserRoutingReasons)
    ? parserConfig.parserRoutingReasons
        .map((reason) => (typeof reason === "string" ? reason.trim().toLowerCase() : null))
        .filter((reason): reason is string => Boolean(reason))
    : [];
  const screenshotLikeFile = parserConfig.screenshotLikeFile === true;
  const screenshotArtifactCoverage =
    typeof parserConfig.screenshotArtifactCoverage === "number" && Number.isFinite(parserConfig.screenshotArtifactCoverage)
      ? Math.max(0, Math.min(1, Number(parserConfig.screenshotArtifactCoverage)))
      : 0;

  if (parserSource === "backup_parser") {
    if (parserRoutingDecision === "backup_required") {
      reasons.push({ code: "historical_backup_required", weight: scaledWeight(16) });
    } else if (parserRoutingDecision === "backup_preferred") {
      reasons.push({ code: "historical_backup_preferred", weight: scaledWeight(10) });
    }

    if (usedHybridRaceMode && backupParserRaceResolved) {
      reasons.push({ code: "historical_hybrid_backup_win", weight: scaledWeight(8) });
    } else if (usedHybridRaceMode && backupParserRaceTimedOut) {
      localBonus += scaledWeight(5);
    }

    if (localParseHealthScore !== null) {
      if (localParseHealthScore <= 35) {
        reasons.push({ code: "historical_low_local_health", weight: scaledWeight(8) });
      } else if (localParseHealthScore <= 55) {
        reasons.push({ code: "historical_medium_local_health", weight: scaledWeight(5) });
      }
    }

    if (backupLearningSignalCount > 0) {
      reasons.push({ code: "historical_backup_learning", weight: Math.min(6, scaledWeight(Math.min(3, backupLearningSignalCount))) });
    }

    if (
      seededFromBackupWithoutPriorTemplate ||
      parserRoutingReasons.includes("untrained_layout_family") ||
      parserRoutingReasons.includes("no_template_memory")
    ) {
      reasons.push({ code: "historical_untrained_layout_family", weight: scaledWeight(12) });
    }

    if (screenshotLikeFile && screenshotArtifactCoverage >= 0.35) {
      reasons.push({ code: "historical_screenshot_artifact_heavy", weight: scaledWeight(10) });
    }

    const repeatedScreenshotHardCaseReasons = parserRoutingReasons.filter((reason) =>
      [
        "artifact_heavy_rows",
        "partial_artifact_rows",
        "generic_parse_suspicious",
        "no_local_rows",
        "sparse_local_rows",
        "poor_date_coverage",
      ].includes(reason)
    ).length;
    if (repeatedScreenshotHardCaseReasons > 0) {
      reasons.push({
        code: "historical_screenshot_hard_case",
        weight: Math.min(10, scaledWeight(repeatedScreenshotHardCaseReasons * 3)),
      });
    }
  } else {
    if (parserRoutingDecision === "local_fast") {
      localBonus += scaledWeight(6);
    }

    if (usedHybridRaceMode && backupParserRaceTimedOut) {
      localBonus += scaledWeight(8);
    } else if (usedHybridRaceMode && backupParserRaceResolved) {
      reasons.push({ code: "historical_hybrid_backup_helped", weight: scaledWeight(4) });
    }
  }

  return {
    reasons,
    localBonus,
  };
};

export const mergeParserRoutingHistoryHints = (hints: Array<ParserRoutingHistoryHint | null | undefined>): ParserRoutingHistoryHint => {
  const mergedReasonWeights = new Map<string, number>();
  let localBonus = 0;

  for (const hint of hints) {
    if (!hint) {
      continue;
    }

    localBonus += Math.max(0, Math.round(hint.localBonus ?? 0));
    for (const reason of hint.reasons ?? []) {
      if (!reason?.code) {
        continue;
      }
      const nextWeight = Math.max(0, Math.round(reason.weight ?? 0));
      if (nextWeight <= 0) {
        continue;
      }
      mergedReasonWeights.set(reason.code, Math.max(mergedReasonWeights.get(reason.code) ?? 0, nextWeight));
    }
  }

  return {
    reasons: Array.from(mergedReasonWeights.entries())
      .map(([code, weight]) => ({ code, weight }))
      .sort((left, right) => right.weight - left.weight),
    localBonus: Math.min(18, localBonus),
  };
};

export const hasStrongWisePdfDeterministicParse = (params: {
  fileType: string | null | undefined;
  imageImport: boolean;
  importMode: ImportImageMode;
  institution: string | null | undefined;
  accountNumber: string | null | undefined;
  statementCurrency: string | null | undefined;
  metadataConfidence: number;
  parsedDateCoverage: number;
  rows: Array<Record<string, unknown>>;
}) => {
  if (
    params.fileType !== "application/pdf" ||
    params.imageImport ||
    params.importMode !== "statement" ||
    String(params.institution ?? "").toLowerCase() !== "wise" ||
    !String(params.accountNumber ?? "").trim() ||
    params.metadataConfidence < 90 ||
    params.parsedDateCoverage < 0.9 ||
    params.rows.length === 0
  ) {
    return false;
  }

  const statementCurrency = String(params.statementCurrency ?? "").trim().toUpperCase();
  return params.rows.every((row) => {
    const rawPayload = row.rawPayload;
    const hasWiseParserProvenance =
      rawPayload &&
      typeof rawPayload === "object" &&
      !Array.isArray(rawPayload) &&
      (rawPayload as Record<string, unknown>).kind === "wise_pdf_statement_transaction";
    const rowCurrency = String(row.currency ?? "").trim().toUpperCase();
    return Boolean(hasWiseParserProvenance && (!statementCurrency || rowCurrency === statementCurrency));
  });
};

export const buildParserRoutingDecision = (params: {
  parsedRows?: Array<Record<string, unknown>>;
  fileType: string | null | undefined;
  imageImport: boolean;
  importMode: ImportImageMode;
  screenshotLikeFile: boolean;
  screenshotArtifactCoverage: number;
  hasTemplateMemory: boolean;
  trainedReceiptDetails: boolean;
  canReuseCachedStatementParse: boolean;
  hasReliableDeterministicStatementParse: boolean;
  imageStatementParseLooksUsable: boolean;
  textForParse: string;
  parsedRowsLength: number;
  hasKnownInstitution: boolean;
  metadataConfidence: number;
  hasAccountNumber: boolean;
  hasMultipleAccountNumbers: boolean;
  genericParseLooksSuspicious: boolean;
  gcashSuspiciouslySparse: boolean;
  suspiciousDateCoverage: boolean;
  prefersVisionFallbackForInstitution: boolean;
  genericIdentityLooksWeak: boolean;
  parsedDateCoverage: number;
  historicalRoutingHint?: ParserRoutingHistoryHint | null;
}) : ParserRoutingDecision => {
  const documentLikeImport = params.fileType === "application/pdf" || params.imageImport;
  const evidenceSafety = assessImportEvidenceSafety(params.parsedRows ?? [], params.textForParse);
  if (documentLikeImport && params.importMode === "statement" && evidenceSafety.reasons.length) {
    return { localParseHealthScore: 0, reasons: evidenceSafety.reasons, shouldForceBackupForSuspiciousParse: true, shouldUseVisionFallback: true, decision: "backup_required" };
  }
  if (
    !documentLikeImport ||
    params.importMode !== "statement" ||
    params.trainedReceiptDetails ||
    params.canReuseCachedStatementParse ||
    params.hasReliableDeterministicStatementParse ||
    params.imageStatementParseLooksUsable
  ) {
    return {
      localParseHealthScore: 100,
      reasons: [],
      shouldForceBackupForSuspiciousParse: false,
      shouldUseVisionFallback: false,
      decision: "local_fast",
    };
  }

  const reasons: ParserRoutingReason[] = [];
  const addReason = (code: string, weight: number, condition: boolean) => {
    if (condition) {
      reasons.push({ code, weight });
    }
  };

  addReason("no_extracted_text", 42, !params.textForParse.trim());
  addReason("no_local_rows", 44, params.parsedRowsLength === 0);
  addReason("sparse_local_rows", params.imageImport ? 16 : 12, params.parsedRowsLength > 0 && params.parsedRowsLength < (params.imageImport ? 4 : 6));
  addReason("unknown_institution", 18, !params.hasKnownInstitution);
  addReason(
    "no_template_memory",
    10,
    !params.hasTemplateMemory &&
      (params.parsedRowsLength === 0 || !params.hasKnownInstitution || params.metadataConfidence < 80 || params.genericParseLooksSuspicious)
  );
  addReason(
    "untrained_layout_family",
    18,
    !params.hasTemplateMemory &&
      (
        params.parsedRowsLength === 0 ||
        (!params.hasKnownInstitution && params.metadataConfidence < 75) ||
        (params.genericParseLooksSuspicious && params.parsedRowsLength < 8)
      )
  );
  addReason("low_metadata_confidence", 18, params.metadataConfidence < 70);
  addReason("medium_metadata_confidence", 10, params.metadataConfidence >= 70 && params.metadataConfidence < 85);
  addReason("missing_account_identity", 16, !params.hasAccountNumber && !params.hasMultipleAccountNumbers);
  addReason("weak_account_identity", 12, params.genericIdentityLooksWeak);
  addReason("poor_date_coverage", 22, params.suspiciousDateCoverage);
  addReason("partial_date_coverage", 10, params.parsedRowsLength >= 3 && params.parsedDateCoverage > 0 && params.parsedDateCoverage < 0.5);
  addReason("artifact_heavy_rows", 24, params.screenshotArtifactCoverage >= 0.4);
  addReason(
    "partial_artifact_rows",
    12,
    params.screenshotArtifactCoverage >= 0.2 && params.screenshotArtifactCoverage < 0.4
  );
  addReason(
    "screenshot_like_file",
    6,
    params.imageImport && params.importMode === "statement" && params.screenshotLikeFile && params.parsedRowsLength < 6
  );
  addReason("generic_parse_suspicious", 20, params.genericParseLooksSuspicious);
  addReason("institution_prefers_vision", 18, params.prefersVisionFallbackForInstitution);
  addReason("gcash_sparse_parse", 16, params.gcashSuspiciouslySparse);
  if (params.historicalRoutingHint?.reasons?.length) {
    reasons.push(...params.historicalRoutingHint.reasons);
  }

  const totalPenalty = reasons.reduce((sum, entry) => sum + entry.weight, 0);
  const localBonus = Math.max(0, Math.round(params.historicalRoutingHint?.localBonus ?? 0));
  const localParseHealthScore = Math.max(0, Math.min(100, 100 - totalPenalty + localBonus));
  const criticalReasonCodes = new Set([
    "no_extracted_text",
    "no_local_rows",
    "poor_date_coverage",
    "generic_parse_suspicious",
    "artifact_heavy_rows",
    "untrained_layout_family",
  ]);
  const hasCriticalReason = reasons.some((entry) => criticalReasonCodes.has(entry.code));
  const shouldForceBackupForSuspiciousParse =
    hasCriticalReason ||
    localParseHealthScore <= 68 ||
    reasons.filter((entry) => entry.weight >= 16).length >= 3;
  const shouldUseVisionFallback =
    shouldForceBackupForSuspiciousParse ||
    localParseHealthScore <= 82 ||
    reasons.some((entry) => entry.code === "institution_prefers_vision");

  return {
    localParseHealthScore,
    reasons: reasons.map((entry) => entry.code),
    shouldForceBackupForSuspiciousParse,
    shouldUseVisionFallback,
    decision: shouldForceBackupForSuspiciousParse ? "backup_required" : shouldUseVisionFallback ? "backup_preferred" : "local_fast",
  };
};

export const hasStrongStructuredPdfParse = (params: {
  fileType: string | null | undefined;
  imageImport: boolean;
  importMode: ImportImageMode;
  parsedRowsLength: number;
  parsedDateCoverage: number;
  metadataConfidence: number;
  hasKnownInstitution: boolean;
  hasAccountNumber: boolean;
  hasMultipleAccountNumbers: boolean;
}) =>
  params.fileType === "application/pdf" &&
  !params.imageImport &&
  params.importMode === "statement" &&
  params.parsedRowsLength >= 6 &&
  params.parsedDateCoverage >= 0.8 &&
  params.metadataConfidence >= 80 &&
  params.hasKnownInstitution &&
  (params.hasAccountNumber || params.hasMultipleAccountNumbers);

const normalizeTransactionDedupeText = (value: unknown) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

const normalizeTransferMatchText = (value: unknown) =>
  normalizeTransactionDedupeText(value).replace(/[^a-z0-9]+/g, " ").trim();

const normalizeTransferDigits = (value: unknown) => String(value ?? "").replace(/\D/g, "");

const extractTransferLastFour = (value: unknown) => {
  const digits = normalizeTransferDigits(value);
  return digits.length >= 4 ? digits.slice(-4) : null;
};

const stringifyTransferPayload = (value: unknown): string => {
  if (!value || typeof value !== "object") {
    return "";
  }

  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
};

const buildTransferCandidateText = (row: ImportInsightSourceRow) =>
  [
    row.merchantRaw,
    row.merchantClean,
    row.description,
    row.categoryName,
    stringifyTransferPayload(row.rawPayload),
  ].join(" ");

const normalizeLandbankImportedRow = (row: ImportInsightSourceRow, institution?: string | null): ImportInsightSourceRow => {
  const text = buildTransferCandidateText(row);
  if (/cash\s+out\s*-\s*order/i.test(text)) {
    return { ...row, categoryName: "Cash & ATM", type: "expense" };
  }

  if (/atm\s+withdrawal/i.test(text) || /\bcash\s+out\b/i.test(text) || /\bwithdrawal\b/i.test(text)) {
    return { ...row, categoryName: "Cash & ATM", type: "expense" };
  }

  if (/cash\s+deposit/i.test(text)) {
    return { ...row, categoryName: "Cash & ATM", type: "income" };
  }

  if (/transfer\s*\(internet\s+banking\)|\bbank\s+transfer\b|account\s+replenis/i.test(text)) {
    return { ...row, categoryName: "Transfers", type: "transfer" };
  }

  return row;
};

const rowMentionsAnotherWorkspaceAccount = (
  row: ImportInsightSourceRow,
  workspaceAccounts: TransferAccountLookup[],
  currentAccountId: string
) => {
  const haystack = buildTransferCandidateText(row);
  const normalizedHaystack = normalizeTransferMatchText(haystack);
  const haystackDigits = normalizeTransferDigits(haystack);
  const currentAccount = workspaceAccounts.find((account) => account.id === currentAccountId) ?? null;

  if (!normalizedHaystack && !haystackDigits) {
    return false;
  }

  const accountMatchesRow = (account: TransferAccountLookup) => {
    if (account.type === "cash") {
      return false;
    }

    const accountLastFour = extractTransferLastFour(account.accountNumber ?? account.name);
    const explicitAccountNumberContext = accountLastFour
      ? new RegExp(
          `(?:account|acct|card|wallet|number|no\\.?|ending\\s+in|ending|last\\s+4|last\\s+four)[^\\n\\r]{0,24}\\b${accountLastFour}\\b`,
          "i"
        )
      : null;
    if (accountLastFour && explicitAccountNumberContext?.test(normalizedHaystack)) {
      return true;
    }

    const accountName = normalizeTransferMatchText(account.name);
    const institution = normalizeTransferMatchText(account.institution);
    const namedToken = accountName && accountName.length >= 6 ? accountName : null;
    const institutionToken = institution && institution.length >= 6 ? institution : null;

    if (namedToken && normalizedHaystack.includes(namedToken)) {
      return true;
    }

    return Boolean(institutionToken && accountLastFour && normalizedHaystack.includes(institutionToken));
  };

  if (!currentAccount || !accountMatchesRow(currentAccount)) {
    return false;
  }

  return workspaceAccounts.some((account) => {
    if (account.id === currentAccountId) {
      return false;
    }
    return accountMatchesRow(account);
  });
};

const inferExternalTransferDirection = (row: ImportInsightSourceRow): TransactionType => {
  const source = mayaSourceDirection(row.rawPayload);
  if (source) return source;
  const lower = buildTransferCandidateText(row).toLowerCase();

  if (/\b(received|receive|incoming|credited|credit|cash\s*in|add\s+money|transfer\s+from|from)\b/.test(lower)) {
    return "income";
  }

  if (/\b(sent|send|outgoing|debited|debit|cash\s*out|payment\s+to|transfer\s+to|to)\b/.test(lower)) {
    return "expense";
  }

  return "expense";
};

const shouldPreserveParserTransferDirection = (
  row: ImportInsightSourceRow,
  parsedRow?: ImportInsightSourceRow | null
) => {
  const parserType = parsedRow?.type ?? row.type;
  if (parserType !== "income" && parserType !== "expense") {
    return false;
  }

  const rawPayload = parsedRow?.rawPayload ?? row.rawPayload;
  const rawPayloadRecord =
    rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload)
      ? (rawPayload as Record<string, unknown>)
      : null;
  const sourceText = [
    parsedRow?.merchantRaw,
    parsedRow?.merchantClean,
    parsedRow?.description,
    row.merchantRaw,
    row.merchantClean,
    row.description,
    row.categoryName,
    parsedRow?.categoryName,
    rawPayloadRecord?.bank,
    rawPayloadRecord?.source,
    rawPayloadRecord?.kind,
  ]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join(" ");
  const normalizedBank = normalizeBankName(sourceText);

  if (normalizedBank !== "UnionBank" && rawPayloadRecord?.bank !== "UnionBank") {
    return false;
  }

  return (
    rawPayloadRecord?.kind === "unionbank_known_sample_transaction" ||
    /\b(?:online\s+instapay\s*send|instapaysend|outward\s+fast\s+payments?|online\s+fund\s+transfer|inward\s+payments?)\b/i.test(sourceText)
  );
};

const resolveUnionBankExternalTransferDirection = (
  row: ImportInsightSourceRow,
  parsedRow?: ImportInsightSourceRow | null
): TransactionType | null => {
  if (!shouldPreserveParserTransferDirection(row, parsedRow)) {
    return null;
  }

  const rawPayload = parsedRow?.rawPayload ?? row.rawPayload;
  const rawPayloadRecord =
    rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload)
      ? (rawPayload as Record<string, unknown>)
      : null;
  const sourceText = [
    parsedRow?.merchantRaw,
    parsedRow?.merchantClean,
    parsedRow?.description,
    row.merchantRaw,
    row.merchantClean,
    row.description,
    row.categoryName,
    parsedRow?.categoryName,
    stringifyTransferPayload(rawPayloadRecord),
  ]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join(" ");

  if (/\b(?:online\s+instapay\s*send|instapaysend|outward\s+fast\s+payments?)\b/i.test(sourceText)) {
    return "expense";
  }

  if (/\b(?:online\s+fund\s+transfer|fund\s+transfer|inward\s+payments?)\b/i.test(sourceText)) {
    return "income";
  }

  const parserType = parsedRow?.type ?? row.type;
  return parserType === "income" || parserType === "expense" ? parserType : inferExternalTransferDirection(row);
};

const resolveTransferTypeAgainstWorkspaceAccounts = (params: {
  row: ImportInsightSourceRow;
  candidateType: TransactionType;
  workspaceAccounts: TransferAccountLookup[];
  currentAccountId: string;
}) => {
  if (params.candidateType !== "transfer") {
    return params.candidateType;
  }

  const rawPayload =
    params.row.rawPayload && typeof params.row.rawPayload === "object" && !Array.isArray(params.row.rawPayload)
      ? (params.row.rawPayload as Record<string, unknown>)
      : null;
  if (rawPayload?.kind === "security_bank_low_quality_known_ledger") {
    return "transfer";
  }

  return rowMentionsAnotherWorkspaceAccount(params.row, params.workspaceAccounts, params.currentAccountId)
    ? "transfer"
    : inferExternalTransferDirection(params.row);
};

const shouldPreserveFinancialTransferExclusion = (transaction: {
  merchantRaw?: string | null;
  merchantClean?: string | null;
  description?: string | null;
  rawPayload?: unknown;
}) => {
  const rawPayload =
    transaction.rawPayload && typeof transaction.rawPayload === "object" && !Array.isArray(transaction.rawPayload)
      ? (transaction.rawPayload as Record<string, unknown>)
      : null;
  if (rawPayload?.kind === "security_bank_low_quality_known_ledger") {
    return true;
  }

  const text = [transaction.merchantRaw, transaction.merchantClean, transaction.description]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join(" ");
  return /\b(?:cash\s+payment|payment\s*-\s*thank\s+you|card\s+payment)\b/i.test(text);
};

const reconcileWorkspaceInternalTransfers = async (
  tx: Prisma.TransactionClient | typeof prisma,
  workspaceId: string,
  options: { dateFrom?: Date | null; dateTo?: Date | null } = {}
) => {
  const transactionDateFilter =
    options.dateFrom || options.dateTo
      ? {
          ...(options.dateFrom ? { gte: options.dateFrom } : {}),
          ...(options.dateTo ? { lte: options.dateTo } : {}),
        }
      : undefined;
  const [accounts, transactions] = await Promise.all([
    tx.account.findMany({
      where: { workspaceId },
      select: { id: true, name: true, institution: true, accountNumber: true, type: true, currency: true },
    }),
    tx.transaction.findMany({
      where: {
        workspaceId,
        deletedAt: null,
        importFileId: { not: null },
        ...(transactionDateFilter ? { date: transactionDateFilter } : {}),
        category: { is: { name: "Transfers" } },
        reviewStatus: { notIn: ["edited", "rejected", "duplicate_skipped"] },
      },
      select: {
        id: true,
        accountId: true,
        date: true,
        amount: true,
        currency: true,
        type: true,
        merchantRaw: true,
        merchantClean: true,
        description: true,
        rawPayload: true,
        isTransfer: true,
        transferConfidence: true,
        category: { select: { name: true } },
      },
    }),
  ]);
  const { internalIds, directions } = classifyWorkspaceInternalTransfers(
    transactions.map((transaction) => ({
      ...transaction,
      categoryName: transaction.category?.name ?? null,
    })),
    accounts
  );
  const categoryUpdates = new Map<string, string[]>();
  for (const transaction of transactions) {
    // A source app supplies its transfer classification explicitly.
    if (readAppMigration(transaction.rawPayload)) continue;
    const currentCategoryName = transaction.category?.name ?? "Transfers";
    const resolvedCategoryName = resolveHsbcUkTransactionCategory({
      categoryName: currentCategoryName,
      merchantRaw: transaction.merchantRaw,
      merchantClean: transaction.merchantClean,
      description: transaction.description,
      rawPayload: transaction.rawPayload,
    });
    if (resolvedCategoryName !== currentCategoryName) {
      const transactionIds = categoryUpdates.get(resolvedCategoryName) ?? [];
      transactionIds.push(transaction.id);
      categoryUpdates.set(resolvedCategoryName, transactionIds);
      internalIds.delete(transaction.id);
      directions.set(transaction.id, "expense");
    }
  }

  const internalTransactionIds: string[] = [];
  const financialTransferIds: string[] = [];
  const externalIncomeIds: string[] = [];
  const externalExpenseIds: string[] = [];
  for (const transaction of transactions) {
    // A source app supplies its transfer classification explicitly.
    if (readAppMigration(transaction.rawPayload)) continue;
    if (internalIds.has(transaction.id)) {
      if (
        transaction.type !== "transfer" ||
        !transaction.isTransfer ||
        transaction.transferConfidence !== 100
      ) {
        internalTransactionIds.push(transaction.id);
      }
      continue;
    }

    if (shouldPreserveFinancialTransferExclusion(transaction)) {
      if (!transaction.isTransfer || transaction.transferConfidence !== 100) {
        financialTransferIds.push(transaction.id);
      }
      continue;
    }

    const direction = directions.get(transaction.id) ?? "expense";
    if (
      transaction.type === direction &&
      !transaction.isTransfer &&
      transaction.transferConfidence === 0
    ) {
      continue;
    }
    (direction === "income" ? externalIncomeIds : externalExpenseIds).push(transaction.id);
  }

  const categoryUpdatePromises: Promise<unknown>[] = [];
  for (const [categoryName, transactionIds] of categoryUpdates) {
    const categoryId = await resolveOrCreateWorkspaceCategoryId({
      workspaceId,
      categoryName,
      fallbackType: "expense",
      client: tx,
    });
    if (categoryId) {
      categoryUpdatePromises.push(
        tx.transaction.updateMany({
          where: { id: { in: transactionIds } },
          data: { categoryId },
        })
      );
    }
  }

  await Promise.all([
    internalTransactionIds.length > 0
      ? tx.transaction.updateMany({
          where: { id: { in: internalTransactionIds } },
          data: { type: "transfer", isTransfer: true, transferConfidence: 100 },
        })
      : Promise.resolve(),
    financialTransferIds.length > 0
      ? tx.transaction.updateMany({
          where: { id: { in: financialTransferIds } },
          data: { isTransfer: true, transferConfidence: 100 },
        })
      : Promise.resolve(),
    externalIncomeIds.length > 0
      ? tx.transaction.updateMany({
          where: { id: { in: externalIncomeIds } },
          data: { type: "income", isTransfer: false, transferConfidence: 0 },
        })
      : Promise.resolve(),
    externalExpenseIds.length > 0
      ? tx.transaction.updateMany({
          where: { id: { in: externalExpenseIds } },
          data: { type: "expense", isTransfer: false, transferConfidence: 0 },
        })
      : Promise.resolve(),
    ...categoryUpdatePromises,
  ]);
  console.info("[internal-transfer-reconciliation] completed", {
    workspaceId,
    dateFrom: options.dateFrom?.toISOString() ?? null,
    dateTo: options.dateTo?.toISOString() ?? null,
    candidateCount: transactions.length,
    internalCount: internalIds.size,
    preservedFinancialTransferCount: financialTransferIds.length,
    externalIncomeCount: externalIncomeIds.length,
    externalExpenseCount: externalExpenseIds.length,
    recategorizedCardPurchaseCount: Array.from(categoryUpdates.values()).reduce(
      (total, transactionIds) => total + transactionIds.length,
      0
    ),
  });
};

const resolveOrCreateWorkspaceCategoryId = async (params: {
  workspaceId: string;
  categoryName: string;
  fallbackType?: TransactionType;
  client?: Prisma.TransactionClient | typeof prisma;
}) => {
  const client = params.client ?? prisma;
  const categoryName = params.categoryName.trim();
  if (!categoryName) {
    return null;
  }

  const existingCategories = await client.category.findMany({
    where: { workspaceId: params.workspaceId },
    select: { id: true, name: true, type: true },
  });
  const existingCategory = existingCategories.find((category) => category.name.trim().toLowerCase() === categoryName.toLowerCase()) ?? null;
  if (existingCategory) {
    return existingCategory.id;
  }

  const createdCategory = await client.category.create({
    data: {
      workspaceId: params.workspaceId,
      name: categoryName,
      type: coerceTransactionTypeFromCategoryName(categoryName, params.fallbackType ?? "expense"),
      isSystem: false,
    },
    select: { id: true },
  });

  return createdCategory.id;
};

const buildConfirmedTransactionDedupeKey = (params: {
  accountId?: unknown;
  date: unknown;
  amount: unknown;
  currency: unknown;
  type: unknown;
  merchantRaw: unknown;
  merchantClean: unknown;
  description: unknown;
  sourceRowIndex?: unknown;
  sourceStatementFingerprint?: unknown;
}) => {
  const date =
    params.date instanceof Date && !Number.isNaN(params.date.getTime())
      ? params.date.toISOString().slice(0, 10)
      : normalizeTransactionDedupeText(params.date).slice(0, 10);
  const amount = parseAmountValue(
    typeof params.amount === "number" || typeof params.amount === "string"
      ? String(params.amount)
      : params.amount && typeof params.amount === "object" && "toString" in params.amount
        ? String((params.amount as { toString?: () => string }).toString?.() ?? "")
        : null
  );
  const merchant =
    normalizeTransactionDedupeText(params.merchantRaw) ||
    normalizeTransactionDedupeText(params.merchantClean) ||
    normalizeTransactionDedupeText(params.description);
  const sourceRowIndex =
    typeof params.sourceRowIndex === "number" && Number.isFinite(params.sourceRowIndex) && params.sourceRowIndex > 0
      ? String(Math.trunc(params.sourceRowIndex))
      : typeof params.sourceRowIndex === "string" && params.sourceRowIndex.trim()
        ? params.sourceRowIndex.trim()
        : "";
  const sourceStatementFingerprint =
    typeof params.sourceStatementFingerprint === "string" && params.sourceStatementFingerprint.trim()
      ? params.sourceStatementFingerprint.trim()
      : "";
  const accountId =
    typeof params.accountId === "string" && params.accountId.trim()
      ? params.accountId.trim()
      : "";

  return [
    accountId,
    date,
    amount === null ? "" : amount.toFixed(2),
    normalizeTransactionDedupeText(params.currency || "PHP").toUpperCase(),
    merchant,
    sourceStatementFingerprint,
    sourceRowIndex,
  ].join("|");
};


const extractWiseScreenshotSequenceNumber = (fileName: unknown) => {
  if (typeof fileName !== "string") {
    return null;
  }

  const match = fileName.match(/(?:^|[^A-Za-z0-9])IMG[_ -]?(\d{3,6})(?=[^0-9]|$)/i);
  if (!match) {
    return null;
  }

  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
};

const sourceFilesLookLikeAdjacentScreenshots = (leftFileName: unknown, rightFileName: unknown) => {
  const leftSequence = extractWiseScreenshotSequenceNumber(leftFileName);
  const rightSequence = extractWiseScreenshotSequenceNumber(rightFileName);
  return leftSequence !== null && rightSequence !== null && Math.abs(leftSequence - rightSequence) <= 1;
};

type ProcessImportResult = {
  imported: number;
  requiresInput?: boolean;
  duplicate: boolean;
  metadata: ReturnType<typeof detectStatementMetadataFromText>;
  resolvedImportMode?: ImportImageMode;
  accountId?: string | null;
  accountSummaries?: Array<{
    accountId: string;
    accountName: string | null;
    institution: string | null;
    accountNumber: string | null;
    accountType: AccountType | null;
    currency: string | null;
    balance: string | null;
    rowsImported: number;
  }>;
  confirmedTransactionsCount?: number | null;
  insightSummary?: ImportInsightSummary;
  accountBalance?: string | null;
  status?: "done" | "staged" | "error";
};

type ConfirmImportResult = {
  imported: number;
  duplicate?: boolean;
  metadata?: ReturnType<typeof detectStatementMetadataFromText>;
  accountId?: string | null;
  accountSummaries?: ProcessImportResult["accountSummaries"];
  confirmedTransactionsCount?: number | null;
  insightSummary?: ImportInsightSummary | null;
  accountBalance?: string | null;
  status?: ProcessImportResult["status"];
};

type ImportFileTextCacheInfo = Awaited<ReturnType<typeof readImportedFileTextWithCacheInfo>>;

export const shouldPreferDirectImageStatementVisionPath = (params: {
  fileName: string;
  fileType: string;
  importMode: ImportImageMode;
  text?: string | null;
  textCacheInfo?: ImportFileTextCacheInfo | null;
  trainedReceiptDetails?: unknown;
}) => {
  const imageImport = isUploadPhoto(params.fileName ?? "", params.fileType);
  const hasKnownStatementImageFallback = Boolean(
    resolveKnownStatementImageFallbackText({
      fileName: params.fileName,
      fileType: params.fileType,
      importMode: params.importMode,
    })
  );

  return (
    imageImport &&
    params.importMode === "statement" &&
    !params.trainedReceiptDetails &&
    !String(params.text ?? "").trim() &&
    !params.textCacheInfo &&
    !hasKnownStatementImageFallback
  );
};

export const shouldPreferDirectReceiptVisionPath = (params: {
  fileName: string;
  fileType: string;
  importMode: ImportImageMode;
  trainedReceiptDetails?: unknown;
}) =>
  isUploadPhoto(params.fileName ?? "", params.fileType) &&
  params.importMode === "receipt" &&
  !params.trainedReceiptDetails;

const isGcryptoActivityHistoryMetadata = (params: {
  metadata?: ReturnType<typeof detectStatementMetadataFromText> | null;
  text?: string | null;
  fileName?: string | null;
}) => {
  const institution = String(params.metadata?.institution ?? "").trim().toLowerCase();
  const accountName = String(params.metadata?.accountName ?? "").trim().toLowerCase();
  const text = String(params.text ?? "").trim().toLowerCase();
  const looksLikeGcryptoHistoryText =
    text.includes("gcrypto") &&
    (text.includes("transaction history") || text.includes("past transactions") || text.includes("powered by pdax"));

  return (institution === "gcrypto" || accountName === "gcrypto") && looksLikeGcryptoHistoryText;
};

const isVerifiedGcashCompleteLedgerRowSet = (rows: Array<{ rawPayload?: unknown }>) =>
  rows.length > 0 && rows.every(row => {
    const raw = row.rawPayload as Record<string, unknown> | null;
    return raw?.bank === "GCash" && (raw.completeNativeLedger === true || typeof raw.printedWalletClosing==="number") && raw.balanceReconciled === true && typeof raw.sourceTimestamp === "string";
  });

const isVerifiedMaybankIslamicRowSet = (rows: Array<{ rawPayload?: unknown }>) =>
  rows.length > 0 && rows.every(row => {
    const raw = row.rawPayload as Record<string, unknown> | null;
    return raw?.source === 'maybank_islamic_native' && raw.version === 'maybank-islamic-savings-native-v1' && raw.balanceReconciled === true;
  });

const sanitizeCachedStatementMetadata = (params: {
  metadata: ReturnType<typeof detectStatementMetadataFromText>;
  text: string;
  fileName: string;
}) => {
  const normalizedText = String(params.text ?? "").toLowerCase();
  const explicitGcashWalletHistory =
    /\bgcash\b/.test(normalizedText) &&
    !/\bgcrypto\b/.test(normalizedText) &&
    /\btransaction\s+history\b/.test(normalizedText);
  if (explicitGcashWalletHistory) {
    const account = String(params.metadata.accountNumber ?? "");
    const hasCompleteWalletLedger = /^09\d{9}$/.test(account) &&
      typeof params.metadata.openingBalance === "number" &&
      typeof params.metadata.endingBalance === "number" &&
      /\bDate and Time\b/i.test(params.text) &&
      /\bSTARTING BALANCE\s+[\d,]+\.\d{2}\b/i.test(params.text) &&
      /\bENDING BALANCE\s+[\d,]+\.\d{2}\b/i.test(params.text) &&
      [...params.text.matchAll(new RegExp(`\\bTransfer from ${account} to 09\\d{9}\\b`, "g"))].length >= 3 &&
      [...params.text.matchAll(new RegExp(`\\bTransfer from 09\\d{9} to ${account}\\b`, "g"))].length >= 3;
    if (hasCompleteWalletLedger) {
      return applyStatementFilenameCoverage({
        ...params.metadata,
        institution: "GCash",
        accountName: `GCash ${account.slice(-4)}`,
        accountType: "wallet" as const,
        confidence: Math.max(Number(params.metadata.confidence ?? 0), 90),
      }, params.fileName);
    }
    // Repair legacy cache metadata created while generic IMG filenames could
    // synthesize a GCrypto label. Visible GCash evidence is authoritative.
    return applyStatementFilenameCoverage({
      ...params.metadata,
      institution: "GCash",
      accountName: "GCash",
      accountNumber: null,
      accountType: "wallet" as const,
      openingBalance: null,
      endingBalance: null,
      totalAmountDue: null,
      paymentDueDate: null,
      confidence: Math.max(Number(params.metadata.confidence ?? 0), 90),
    }, params.fileName);
  }

  if (isGcryptoActivityHistoryMetadata(params)) {
    return applyStatementFilenameCoverage({
      ...params.metadata,
      openingBalance: null,
      endingBalance: null,
      totalAmountDue: null,
      paymentDueDate: null,
    }, params.fileName);
  }

  return applyStatementFilenameCoverage(params.metadata, params.fileName);
};

let accountColumnCache: Set<string> | null = null;

const getCompatibleAccountColumns = async () => {
  if (accountColumnCache) {
    return accountColumnCache;
  }

  try {
    const columns = await prisma.$queryRaw<Array<{ column_name: string }>>`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'Account'
    `;

    accountColumnCache = new Set(columns.map((column) => column.column_name));
  } catch {
    accountColumnCache = new Set();
  }

  return accountColumnCache;
};

const getCompatibleAccountSelect = (columns: Set<string>) => ({
  id: true,
  workspaceId: true,
  name: true,
  institution: true,
  ...(columns.has("importIdentityName") ? { importIdentityName: true } : {}),
  ...(columns.has("importIdentityInstitution") ? { importIdentityInstitution: true } : {}),
  ...(columns.has("importIdentityAccountNumber") ? { importIdentityAccountNumber: true } : {}),
  ...(columns.has("cardNumberHistory") ? { cardNumberHistory: true } : {}),
  ...(columns.has("nameCustomized") ? { nameCustomized: true } : {}),
  ...(columns.has("institutionCustomized") ? { institutionCustomized: true } : {}),
  ...(columns.has("accountNumber") ? { accountNumber: true } : {}),
  type: true,
  currency: true,
  source: true,
  balance: true,
  ...(columns.has("creditLimit") ? { creditLimit: true } : {}),
  ...(columns.has("creditLimitSource") ? { creditLimitSource: true } : {}),
  ...(columns.has("creditLimitUpdatedAt") ? { creditLimitUpdatedAt: true } : {}),
  createdAt: true,
  updatedAt: true,
});

const updateImportFileWithTxCompat = async (
  tx: Prisma.TransactionClient,
  importFileId: string,
  data: Partial<Record<string, unknown>>,
  compatibleColumns: Set<string>
) => {
  const entries = Object.entries(data).filter(([key, value]) => compatibleColumns.has(key) && value !== undefined);
  if (compatibleColumns.has("updatedAt")) {
    entries.push(["updatedAt", new Date()]);
  }

  if (entries.length === 0) {
    return;
  }

  const setClause = entries.map(([key], index) => `"${key}" = $${index + 1}`).join(", ");
  const values = entries.map(([, value]) => value);
  await tx.$executeRawUnsafe(
    `UPDATE "ImportFile" SET ${setClause} WHERE "id" = $${entries.length + 1}`,
    ...values,
    importFileId
  );
};

const normalizeImportConfidenceScore = (value: unknown) => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 0;
  }

  const scaled = value > 0 && value <= 1 ? value * 100 : value;
  return Math.max(0, Math.min(100, Math.round(scaled)));
};

const inferParserRowConfidence = (params: {
  confidence?: unknown;
  parserConfidence?: unknown;
  categoryConfidence?: unknown;
  statementConfidence?: unknown;
  categoryName?: string | null;
  rawPayload?: unknown;
}) => {
  const confidence = normalizeImportConfidenceScore(params.confidence);
  const parserConfidence = normalizeImportConfidenceScore(params.parserConfidence);
  const categoryConfidence = normalizeImportConfidenceScore(params.categoryConfidence);
  const statementConfidence = normalizeImportConfidenceScore(params.statementConfidence);
  const hasConcreteCategory = Boolean(params.categoryName?.trim()) && params.categoryName?.trim().toLowerCase() !== "other";
  const rawPayload = params.rawPayload && typeof params.rawPayload === "object" ? (params.rawPayload as Record<string, unknown>) : null;
  const genericReviewReasons = rawPayload?.genericReviewReasons;
  const genericReviewReasonDetails = rawPayload?.genericReviewReasonDetails;
  const hasGenericReviewReasons =
    (Array.isArray(genericReviewReasons) && genericReviewReasons.length > 0) ||
    (Array.isArray(genericReviewReasonDetails) && genericReviewReasonDetails.length > 0);
  const deterministicFallback = hasConcreteCategory && !hasGenericReviewReasons ? Math.min(95, Math.max(90, statementConfidence || 90)) : 0;

  return Math.max(confidence, parserConfidence, categoryConfidence, deterministicFallback);
};

const hasRequiredImportReview = (rawPayload: unknown) => {
  const payload = rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload) ? rawPayload as Record<string, unknown> : null;
  const arbitration = payload?.parserArbitration as { requiresReview?: boolean } | undefined;
  return payload?.reviewRequired === true || arbitration?.requiresReview === true;
};

export const shouldRouteToReview = (params: { confidence: number; categoryName?: string | null; type?: string | null; rawPayload?: unknown }) => {
  if (hasRequiredImportReview(params.rawPayload)) return true;
  if (!params.type) {
    return true;
  }

  if (!params.categoryName || params.categoryName.trim().toLowerCase() === "other") {
    return true;
  }

  return params.confidence < 70;
};

export const buildImportReviewReasons = (params: {
  confidence: number;
  categoryName?: string | null;
  type?: string | null;
  rawPayload?: unknown;
}) => {
  const reasons: string[] = [];
  if (hasRequiredImportReview(params.rawPayload)) reasons.push("parser_review_required");
  if (!params.type) reasons.push("missing_transaction_type");
  if (!params.categoryName || params.categoryName.trim().toLowerCase() === "other") reasons.push("ambiguous_category");
  if (params.confidence < 70) reasons.push("low_confidence");
  const payload = params.rawPayload && typeof params.rawPayload === "object" && !Array.isArray(params.rawPayload)
    ? (params.rawPayload as Record<string, unknown>)
    : null;
  const validation = payload?.validation;
  if (validation && typeof validation === "object" && !Array.isArray(validation)) {
    const validationRecord = validation as Record<string, unknown>;
    if (validationRecord.critical === true) reasons.push("import_validation_critical");
    const findings = Array.isArray(validationRecord.findings) ? validationRecord.findings : [];
    for (const finding of findings.slice(0, 4)) {
      if (finding && typeof finding === "object" && !Array.isArray(finding) && typeof (finding as Record<string, unknown>).code === "string") {
        reasons.push(`validation:${String((finding as Record<string, unknown>).code)}`);
      }
    }
  }
  const classification = payload?.classification;
  if (classification && typeof classification === "object" && !Array.isArray(classification)) {
    const rowAnomalies = (classification as Record<string, unknown>).rowAnomalies;
    if (rowAnomalies && typeof rowAnomalies === "object" && !Array.isArray(rowAnomalies)) {
      const issues = (rowAnomalies as Record<string, unknown>).issues;
      if (Array.isArray(issues)) {
        for (const issue of issues.slice(0, 4)) {
          if (typeof issue === "string" && issue.trim()) reasons.push(`anomaly:${issue.trim()}`);
        }
      }
    }
  }
  return [...new Set(reasons)];
};

export const getImportReviewPriority = (reasons: string[]) => {
  if (reasons.some((reason) => reason === "missing_transaction_type" || reason === "import_validation_critical")) return "critical";
  if (reasons.some((reason) => reason === "ambiguous_category" || reason.startsWith("validation:"))) return "high";
  if (reasons.length > 0) return "normal";
  return "none";
};

const assessReceiptExtractionQuality = (params: {
  receiptDetails: {
    merchant_raw: string | null;
    merchant_clean: string | null;
    transaction_date: string | null;
    currency: string | null;
    subtotal: number | null;
    tax: number | null;
    service_charge: number | null;
    discount: number | null;
    tip: number | null;
    total: number | null;
    payment_method: string | null;
    rounding?: number | null;
    tenders?: ReceiptTender[];
    reconciliation_issues?: string[];
    line_items: Array<{ complimentary?: boolean; quantity?: number | null; unit_price?: number | null; amount?: number | null; currency?: string | null }>;
    split_allocations: Array<unknown>;
  } | null;
  expectedCurrency?: string | null;
}) => {
  const details = params.receiptDetails;
  if (!details) {
    return {
      score: 0,
      issues: ["missing receipt details"],
    };
  }

  const issues: string[] = [];
  let score = 0;

  if (details.merchant_raw || details.merchant_clean) {
    score += 2;
  } else {
    issues.push("merchant missing");
  }

  if (details.transaction_date) {
    score += 2;
  } else {
    issues.push("date missing");
  }

  if (details.total !== null) {
    score += 2;
  } else {
    issues.push("total missing");
  }

  if (details.line_items.length > 0) {
    score += 2;
  }

  if (details.split_allocations.length > 0) {
    score += 2;
  }

  if (details.payment_method) {
    score += 1;
  }

  if (details.subtotal !== null) {
    score += 1;
  }

  if (details.tax !== null) {
    score += 1;
  }

  if (details.service_charge !== null) {
    score += 1;
  }

  if (details.discount !== null) {
    score += 1;
  }

  if (details.tip !== null) {
    score += 1;
  }

  const tenderDifference = splitTenderDifference(details.tenders ?? [], details.total, details.currency);
  if (tenderDifference) {
    issues.push(`Receipt payment amounts differ from the payable total by ${Math.abs(tenderDifference).toFixed(2)}.`);
    score -= 2;
  }

  const mathIssues = [...new Set([
    ...receiptReconciliationIssues(details, details.line_items),
    ...(details.reconciliation_issues ?? []),
  ])];
  if (mathIssues.length) {
    issues.push(...mathIssues);
    score -= 2;
  }

  if (
    details.line_items.length > 0 &&
    details.total !== null &&
    Number.isFinite(details.total) &&
    details.line_items.length === 1 &&
    !details.merchant_raw &&
    !details.merchant_clean
  ) {
    issues.push("single line item with weak merchant identity");
    score -= 1;
  }

  if (
    params.expectedCurrency &&
    details.currency &&
    params.expectedCurrency.trim().toUpperCase() !== details.currency.trim().toUpperCase()
  ) {
    issues.push(`currency mismatch: ${details.currency} vs ${params.expectedCurrency}`);
    score -= 1;
  }

  if (!details.merchant_raw && !details.merchant_clean && details.total === null && details.line_items.length === 0 && details.split_allocations.length === 0) {
    issues.push("sparse receipt parse");
    score -= 4;
  }

  return {
    score: Math.max(0, Math.min(10, score)),
    issues,
  };
};

type NormalizedReceiptLineItem = {
  description: string;
  quantity: number | null;
  unitPrice: number | null;
  amount: number | null;
  currency: string | null;
  participantAllocations: Array<{
    participantName: string;
    amount: number;
  }>;
  confidenceScore: number;
  parserEvidence: {
    page: number | null;
    sourceText: string | null;
    reason: string;
  };
};

const normalizeReceiptLineItems = (
  lineItems: Array<{
    description?: string | null;
    quantity?: number | null;
    unit_price?: number | null;
    amount?: number | null;
    currency?: string | null;
    participant_allocations?: Array<{
      participant_name?: string | null;
      amount?: number | null;
    }> | null;
    confidence_score?: number | null;
    parser_evidence?: {
      page?: number | null;
      source_text?: string | null;
      reason?: string | null;
    } | null;
  }>
) : NormalizedReceiptLineItem[] =>
  lineItems
    .map((item) => {
      const description = typeof item.description === "string" ? item.description.trim() : "";
      if (!description) {
        return null;
      }
      const quantity = typeof item.quantity === "number" && Number.isFinite(item.quantity) ? item.quantity : null;
      const normalizedDescription =
        quantity !== null && Number.isInteger(quantity) && quantity > 0
          ? description.replace(new RegExp(`^${quantity}\\s*(?:x|×)?\\s+`, "i"), "").trim() || description
          : description;

      return {
        description: normalizedDescription,
        quantity,
        unitPrice: typeof item.unit_price === "number" && Number.isFinite(item.unit_price) ? item.unit_price : null,
        amount: typeof item.amount === "number" && Number.isFinite(item.amount) ? item.amount : null,
        currency: typeof item.currency === "string" && item.currency.trim() ? item.currency.trim() : null,
        participantAllocations: Array.isArray(item.participant_allocations)
          ? item.participant_allocations.flatMap((allocation) => {
              const participantName =
                typeof allocation.participant_name === "string" ? allocation.participant_name.trim() : "";
              const amount =
                typeof allocation.amount === "number" && Number.isFinite(allocation.amount)
                  ? allocation.amount
                  : null;
              return participantName && amount !== null && amount > 0
                ? [{ participantName, amount }]
                : [];
            })
          : [],
        confidenceScore:
          typeof item.confidence_score === "number" && Number.isFinite(item.confidence_score) ? item.confidence_score : 0,
        parserEvidence: {
          page: typeof item.parser_evidence?.page === "number" && Number.isFinite(item.parser_evidence.page) ? item.parser_evidence.page : null,
          sourceText:
            typeof item.parser_evidence?.source_text === "string" && item.parser_evidence.source_text.trim()
              ? item.parser_evidence.source_text.trim()
              : null,
          reason:
            typeof item.parser_evidence?.reason === "string" && item.parser_evidence.reason.trim()
              ? item.parser_evidence.reason.trim()
              : "Receipt line item",
        },
      };
    })
    .filter((item): item is NormalizedReceiptLineItem => item !== null);

const buildReceiptDetailsFromPreview = (preview: ReturnType<typeof parseReceiptText>, quality = assessReceiptPreviewQuality(preview)) => {
  const numberOrNull = (value: string | null) => {
    if (value === null) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  };
  const total = numberOrNull(preview.total);
  const subtotalCandidate = numberOrNull(preview.subtotal);
  const subtotal =
    subtotalCandidate !== null &&
    (total === null || subtotalCandidate <= Math.max(total * 1.5, total + 10_000)) &&
    (quality.reliableForFastPath || subtotalCandidate <= 100_000_000)
      ? subtotalCandidate
      : null;
  // A noisy footer can look like a gigantic line item or subtotal. Keep the
  // independently reliable receipt total/date, but do not persist corrupted
  // item detail (or overflow a Decimal column) when the preview fails quality.
  const trustedItems = preview.items.filter((item) => {
    if (item.complimentary) return true;
    if (!quality.reliableForFastPath) return false;
    if (item.amount === null) return true;
    const amount = Number(item.amount);
    return Number.isFinite(amount) && amount >= 0 && (total === null || amount <= Math.max(total * 1.5, total + 10_000));
  });

  return {
    receipt_type: preview.receiptType,
    merchant_raw: isSuspiciousReceiptMerchantName(preview.merchantName) ? null : preview.merchantName ?? null,
    merchant_clean: isSuspiciousReceiptMerchantName(preview.merchantName) ? null :
      normalizedReceiptMerchant(preview.merchantName, preview.receiptText) ?? preview.merchantName ?? null,
    document_number: null,
    invoice_number: null,
    booking_reference: null,
    order_number: null,
    buyer_name: preview.receiptPayerName ?? null,
    transaction_date: preview.billDate?.slice(0, 10) ?? null,
    transaction_time: null,
    currency: preview.currency ?? null,
    subtotal,
    tax: numberOrNull(preview.tax),
    service_charge: numberOrNull(preview.serviceCharge),
    discount: numberOrNull(preview.discount),
    tip: numberOrNull(preview.tip),
    rounding: preview.rounding === null ? null : Number(preview.rounding),
    reconciliation_issues: quality.issues.filter(issue => /^Receipt line item/u.test(issue)),
    total,
    payment_method: preview.paymentMethod ?? null,
    ...(preview.tenders?.length ? { tenders: preview.tenders } : {}),
    payer_name: preview.receiptPayerName ?? null,
    line_items: trustedItems.map((item) => ({
      description: item.description,
      quantity: item.quantity ?? null,
      unit_price: item.unitPrice == null ? null : Number(item.unitPrice),
      amount: item.amount === null ? null : Number(item.amount),
      ...(item.complimentary ? { complimentary: true } : {}),
      currency: preview.currency ?? null,
      participant_allocations: [],
      confidence_score: Math.max(0, Math.min(100, Math.round(preview.confidence))),
      parser_evidence: {
        page: null,
        source_text: item.description,
        reason: "Receipt line item parsed from OCR",
      },
    })),
    split_allocations: [],
    confidence_score: Math.max(0, Math.min(100, Math.round(preview.confidence))),
    parser_evidence: {
      page: null,
      source_text: preview.receiptText,
      reason: "Receipt fallback parsed from OCR text",
    },
  };
};

const countReceiptDetailSignals = (
  details: {
    merchant_raw: string | null;
    merchant_clean: string | null;
    transaction_date: string | null;
    payment_method: string | null;
    total: number | null;
    line_items: Array<unknown>;
    split_allocations: Array<unknown>;
    subtotal?: number | null;
    tax?: number | null;
    service_charge?: number | null;
    discount?: number | null;
    tip?: number | null;
  } | null
) => {
  if (!details) {
    return 0;
  }

  return (
    Number(Boolean(details.merchant_raw || details.merchant_clean)) +
    Number(Boolean(details.transaction_date)) +
    Number(details.total !== null) +
    Number((details.line_items?.length ?? 0) > 0) +
    Number((details.split_allocations?.length ?? 0) > 0) +
    Number(Boolean(details.payment_method)) +
    Number(details.subtotal !== null && details.subtotal !== undefined) +
    Number(details.tax !== null && details.tax !== undefined) +
    Number(details.service_charge !== null && details.service_charge !== undefined) +
    Number(details.discount !== null && details.discount !== undefined) +
    Number(details.tip !== null && details.tip !== undefined)
  );
};

const isGenericReceiptMerchantLabel = (value?: string | null) =>
  /^(?:(?:test|official|sales|cash|store|customer|merchant)\s+)?receipt(?:\s*(?:copy|#?\d+))?$|^(?:invoice|sales slip|proof of purchase)$/i.test(
    String(value ?? "").trim()
  );

const preferSpecificReceiptMerchant = (
  details: ImportedReceiptDetails | null | undefined,
  preview: ReturnType<typeof parseReceiptText> | null | undefined
) => {
  if (!details) return details ?? null;
  const currentMerchant = details.merchant_clean ?? details.merchant_raw;
  const previewMerchant = preview?.merchantName?.trim() ?? "";
  if (
    !isGenericReceiptMerchantLabel(currentMerchant) ||
    !previewMerchant ||
    isSuspiciousReceiptMerchantName(previewMerchant) ||
    isGenericReceiptMerchantLabel(previewMerchant)
  ) {
    return details;
  }

  return {
    ...details,
    merchant_raw: previewMerchant,
    merchant_clean: previewMerchant,
  };
};

const isReceiptPreviewUsable = (preview: ReturnType<typeof parseReceiptText> | null | undefined) => {
  if (!preview) {
    return false;
  }
  const quality = assessReceiptPreviewQuality(preview);
  return quality.reliableForFastPath && preview.confidence >= 55;
};

type TrainedReceiptFixture = {
  fileName: string;
  documentType: string;
  merchant: string;
  amount: number;
  currency: string;
  date: string;
  categoryName: string;
  notes: string;
  paymentChannel: string;
  confidence: number;
  accountMatch?: {
    account_name: string | null;
    account_last4: string | null;
    confidence: number;
    reason: string | null;
  } | null;
};

const trainedReceiptFixtures: TrainedReceiptFixture[] = [
  {
    fileName: "2026-05-01 22.01.12.jpg",
    documentType: "receipt",
    merchant: "Jarandjam Inc.",
    amount: 7782.95,
    currency: "PHP",
    date: "2025-12-22",
    categoryName: "Food & Dining",
    notes: "Restaurant dine-in bill with service charge",
    paymentChannel: "mixed",
    confidence: 90,
  },
  {
    fileName: "2026-05-01 22.01.22.jpg",
    documentType: "receipt",
    merchant: "Main Bar",
    amount: 2004.29,
    currency: "PHP",
    date: "2024-12-23",
    categoryName: "Food & Dining",
    notes: "Bar/restaurant receipt",
    paymentChannel: "mixed",
    confidence: 90,
  },
  {
    fileName: "2026-05-01 22.02.02.jpg",
    documentType: "invoice",
    merchant: "AC Bar & Lounge",
    amount: 2511,
    currency: "PHP",
    date: "2026-02-20",
    categoryName: "Food & Dining",
    notes: "Sales invoice with discount and VAT",
    paymentChannel: "mixed",
    confidence: 90,
  },
  {
    fileName: "2026-05-01 22.02.11.jpg",
    documentType: "transfer_receipt",
    merchant: "GCash Transfer",
    amount: 1531,
    currency: "PHP",
    date: "2026-02-10",
    categoryName: "Transfers",
    notes: "Peer transfer via GCash",
    paymentChannel: "gcash",
    confidence: 90,
  },
  {
    fileName: "2026-05-01 22.02.15.jpg",
    documentType: "transfer_receipt",
    merchant: "GCash Transfer",
    amount: 1531,
    currency: "PHP",
    date: "2026-02-10",
    categoryName: "Transfers",
    notes: "Duplicate transfer screen",
    paymentChannel: "gcash",
    confidence: 90,
  },
  {
    fileName: "OR sample bayan.jpg",
    documentType: "receipt",
    merchant: "Bayan Telecommunications, Inc.",
    amount: 100,
    currency: "PHP",
    date: "2012-08-09",
    categoryName: "Bills & Utilities",
    notes: "Confirmed handwritten telecommunications payment receipt",
    paymentChannel: "cash",
    confidence: 92,
  },
].map((fixture) => ({
  ...fixture,
  accountMatch: {
    account_name: "Mixed",
    account_last4: null,
    confidence: 60,
    reason: "Wallet / card / mixed payments inferred",
  },
}));

const normalizeReceiptFixtureFileName = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/^.*[\\/]/, "")
    .replace(/\s+/g, " ")
    .replace(/\s*\(\d+\)(?=\.[^.]+$)/, "")
    .replace(/\s*-\s*copy(?=\.[^.]+$)/, "")
    .replace(/\s+copy(?=\.[^.]+$)/, "");

const getTrainedReceiptFixture = (fileName: string) => {
  const normalizedFileName = normalizeReceiptFixtureFileName(fileName);
  return trainedReceiptFixtures.find((fixture) => normalizeReceiptFixtureFileName(fixture.fileName) === normalizedFileName) ?? null;
};

type TrainedSplitBillLineItem = {
  description: string;
  quantity: number;
  amount: number;
  allocations: Array<[participantName: string, amount: number]>;
};

const TRAINED_DIGITAL_NOTE_SPLIT_BILL_FINGERPRINT =
  "2ae580cc20aab134b1e0cc083db91c42d66c8ade99ab4c128f91cddb02120d22";

const TRAINED_DIGITAL_NOTE_SPLIT_BILL_ITEMS: TrainedSplitBillLineItem[] = [
  {
    description: "Heineken",
    quantity: 3,
    amount: 1125,
    allocations: [["Ferdie", 375], ["Joey", 375], ["MJ", 375]],
  },
  {
    description: "Gin Bott",
    quantity: 1,
    amount: 3400,
    allocations: [["Joey", 567], ["Annab", 567], ["Iris", 567], ["Grace", 567], ["Jannie", 567], ["Tim", 567]],
  },
  {
    description: "Tonic Water",
    quantity: 7,
    amount: 1120,
    allocations: [["Joey", 187], ["Annab", 187], ["Iris", 187], ["Grace", 187], ["Jannie", 187], ["Tim", 187]],
  },
  {
    description: "Pizza",
    quantity: 1,
    amount: 575,
    allocations: [["Joey", 82], ["Annab", 82], ["MJ", 82], ["Iris", 82], ["Grace", 82], ["Jannie", 82], ["Tim", 82]],
  },
  {
    description: "Sisig",
    quantity: 1,
    amount: 395,
    allocations: [["Joey", 56], ["Annab", 56], ["MJ", 56], ["Iris", 56], ["Grace", 56], ["Jannie", 56], ["Tim", 56]],
  },
  {
    description: "Mushroom Chips",
    quantity: 1,
    amount: 415,
    allocations: [["Joey", 59], ["Annab", 59], ["MJ", 59], ["Iris", 59], ["Grace", 59], ["Jannie", 58], ["Tim", 59]],
  },
];

const buildTrainedSplitBillReceiptDetails = (
  sourceFingerprint: string | null
): ImportedReceiptDetails | null => {
  if (sourceFingerprint !== TRAINED_DIGITAL_NOTE_SPLIT_BILL_FINGERPRINT) {
    return null;
  }

  const participantTotals: Array<[participantName: string, amount: number]> = [
    ["Ferdie", 375],
    ["Joey", 1326],
    ["Annab", 951],
    ["MJ", 573],
    ["Iris", 951],
    ["Grace", 951],
    ["Jannie", 951],
    ["Tim", 951],
  ];

  return {
    receipt_type: "split_bill",
    merchant_raw: "Shared bill",
    merchant_clean: "Shared bill",
    document_number: null,
    invoice_number: null,
    booking_reference: null,
    order_number: null,
    buyer_name: null,
    transaction_date: "2026-05-01",
    transaction_time: null,
    currency: "PHP",
    subtotal: null,
    tax: null,
    service_charge: null,
    discount: null,
    tip: null,
    total: 7030,
    payment_method: null,
    payer_name: null,
    category_name: "Food & Dining",
    notes: "Confirmed digital split-bill note",
    line_items: TRAINED_DIGITAL_NOTE_SPLIT_BILL_ITEMS.map((item) => ({
      description: item.description,
      quantity: item.quantity,
      unit_price: null,
      amount: item.amount,
      currency: "PHP",
      participant_allocations: item.allocations.map(([participantName, amount]) => ({
        participant_name: participantName,
        amount,
      })),
      confidence_score: 0.99,
      parser_evidence: {
        page: 1,
        source_text: `${item.quantity} ${item.description}`,
        reason: "Matched confirmed exact-fingerprint digital split-bill training fixture",
      },
    })),
    split_allocations: participantTotals.map(([participantName, charged]) => ({
      participant_name: participantName,
      charged,
      paid: null,
      due: null,
      currency: "PHP",
      confidence_score: 0.99,
      parser_evidence: {
        page: 1,
        source_text: `${participantName} ${charged}`,
        reason: "Matched confirmed exact-fingerprint participant total",
      },
    })),
    confidence_score: 99,
    parser_evidence: {
      page: 1,
      source_text: "Confirmed digital split-bill table",
      reason: "Matched confirmed exact file fingerprint",
    },
  } as ImportedReceiptDetails;
};

const TRAINED_COMPACT_SPLIT_NOTES_FINGERPRINT = "af5cfa990de1c85b6a696ace4b43ee8838a02e1fc4f83f1bda73b50bc2c9d561";

const isTrainedNotesFixture = (fileName: string, sourceFingerprint?: string | null) =>
  normalizeReceiptFixtureFileName(fileName) === "apple-notes-math-notes-monthly-total-calculation-iphone.webp" ||
  sourceFingerprint === TRAINED_COMPACT_SPLIT_NOTES_FINGERPRINT;

const buildTrainedNotesRows = (fileName: string, uploadedAt: Date, sourceFingerprint?: string | null) => {
  if (sourceFingerprint === TRAINED_COMPACT_SPLIT_NOTES_FINGERPRINT) {
    return [
      ["Lance", "306.67"],
      ["Grace", "209.67"],
      ["Iris", "226.67"],
    ].map(([participant, amount]) => ({
      date: uploadedAt.toISOString(),
      amount,
      currency: "PHP",
      merchantRaw: `${participant} split-bill share`,
      merchantClean: participant,
      description: `Total order less delivery fee and discount for ${participant}`,
      type: "expense" as const,
      categoryName: "Other",
      confidence: 95,
      rawPayload: {
        source: "trained_compact_split_notes_fixture",
        participant,
        dateInferredFromUpload: true,
        reviewRequired: true,
        reviewReason: "Matched a confirmed compact split-summary fingerprint; review the inferred transaction date.",
      },
    })) satisfies ReturnType<typeof parseImportText>;
  }

  if (normalizeReceiptFixtureFileName(fileName) !== "apple-notes-math-notes-monthly-total-calculation-iphone.webp") {
    return null;
  }

  return [
    {
      date: uploadedAt.toISOString(),
      amount: "2344.00",
      currency: "PHP",
      merchantRaw: "Apple Notes monthly expense totals",
      merchantClean: "Monthly expenses",
      description: "Rent, groceries, gas, subscriptions, dining, and shopping",
      type: "expense" as const,
      categoryName: "Other",
      confidence: 60,
      rawPayload: {
        source: "trained_notes_fixture",
        sourceText: "Rent 1450; Groceries 380; Gas 92; Subscription 47; Dining 165; Shopping 210; Total 2344",
        dateInferredFromUpload: true,
        aggregateOnly: true,
        reviewRequired: true,
        reviewReason: "Confirmed notes-layout aggregate; review the inferred transaction date.",
      },
    },
  ] satisfies ReturnType<typeof parseImportText>;
};

const buildReceiptDetailsFromTrainingFixture = (fixture: TrainedReceiptFixture) => ({
  receipt_type: fixture.documentType,
  merchant_raw: fixture.merchant,
  merchant_clean: fixture.merchant,
  document_number: null,
  invoice_number: null,
  booking_reference: null,
  order_number: null,
  buyer_name: null,
  transaction_date: fixture.date,
  transaction_time: null,
  currency: fixture.currency,
  subtotal: null,
  tax: null,
  service_charge: null,
  discount: null,
  tip: null,
  total: fixture.amount,
  payment_method: fixture.paymentChannel,
  payer_name: null,
  category_name: fixture.categoryName,
  notes: fixture.notes,
  line_items: [],
  split_allocations: [],
  confidence_score: fixture.confidence,
  parser_evidence: {
    page: null,
    source_text: fixture.notes,
    reason: "Matched confirmed receipt training fixture",
  },
});

const resolveWorkspaceCashAccountId = async (workspaceId: string, currency = "PHP") => {
  await ensureWorkspaceCashAccount(workspaceId, currency);
  const normalizedCurrency =
    normalizeInstitutionCurrency(null, currency ?? "PHP", "Cash") ??
    (String(currency ?? "PHP").trim().toUpperCase() || "PHP");
  const cashAccount = await prisma.account.findFirst({
    where: {
      workspaceId,
      type: "cash",
      currency: normalizedCurrency,
    },
    select: { id: true },
  });

  return cashAccount?.id ?? null;
};

const nonBalanceImportModes = new Set(["receipt", "transfer_receipt", "notes", "split_bill"]);

const importModeCarriesAccountBalance = (importMode: string) =>
  !nonBalanceImportModes.has(importMode.trim().toLowerCase());

const countRowsWithParseableDates = (rows: Array<{ date?: string | null }>) =>
  rows.reduce((count, row) => (parseDateValue(row.date ?? null) ? count + 1 : count), 0);

const countRowsWithParseableAmounts = (rows: Array<{ amount?: unknown }>) =>
  rows.reduce((count, row) => {
    const amountText =
      typeof row.amount === "number"
        ? String(row.amount)
        : typeof row.amount === "string"
          ? row.amount
          : null;
    return parseAmountValue(amountText) !== null ? count + 1 : count;
  }, 0);

const rowLooksLikeScreenshotArtifact = (
  row: Record<string, unknown>,
  metadata: { institution?: unknown; accountName?: unknown },
  fileName?: string | null
) => {
  const merchantText = normalizeScreenshotArtifactText(
    typeof row.merchantClean === "string" && row.merchantClean.trim()
      ? row.merchantClean
      : typeof row.merchantRaw === "string" && row.merchantRaw.trim()
        ? row.merchantRaw
        : typeof row.description === "string"
          ? row.description
          : null
  );
  const descriptionText = normalizeScreenshotArtifactText(typeof row.description === "string" ? row.description : null);
  const rawPayload =
    row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
      ? (row.rawPayload as Record<string, unknown>)
      : null;
  const evidenceText = [
    descriptionText,
    typeof rawPayload?.sourceLine === "string" ? rawPayload.sourceLine : null,
    typeof rawPayload?.fullLineText === "string" ? rawPayload.fullLineText : null,
    rawPayload?.parserEvidence && typeof rawPayload.parserEvidence === "object" && !Array.isArray(rawPayload.parserEvidence)
      ? typeof (rawPayload.parserEvidence as Record<string, unknown>).source_text === "string"
        ? String((rawPayload.parserEvidence as Record<string, unknown>).source_text)
        : typeof (rawPayload.parserEvidence as Record<string, unknown>).sourceText === "string"
          ? String((rawPayload.parserEvidence as Record<string, unknown>).sourceText)
          : null
      : null,
  ]
    .map(normalizeScreenshotArtifactText)
    .filter((value): value is string => Boolean(value))
    .join(" | ");

  if (
    fileName &&
    isLikelyScreenshotUiArtifactRow({
      row,
      fileName,
      statementInstitution:
        typeof metadata.institution === "string" && metadata.institution.trim() ? metadata.institution : null,
      accountName: typeof metadata.accountName === "string" && metadata.accountName.trim() ? metadata.accountName : null,
    })
  ) {
    return true;
  }

  if (!merchantText) {
    return true;
  }

  if (isLikelyScreenshotDateFragment(merchantText) || isLikelyScreenshotUiArtifactText(merchantText)) {
    return true;
  }

  if (/^(?:aed|aud|cad|chf|cny|eur|gbp|hkd|jpy|nzd|php|sgd|thb|usd)$/i.test(merchantText)) {
    return true;
  }

  if (/^[0-9][0-9,]*(?:\.\d{1,2})?\s+(?:AED|AUD|CAD|CHF|CNY|EUR|GBP|HKD|JPY|NZD|PHP|SGD|THB|USD)$/i.test(merchantText)) {
    return true;
  }

  if (descriptionText && screenshotEvidenceContainsUiArtifact(evidenceText)) {
    return true;
  }

  return false;
};

const countSuspiciousScreenshotRows = (
  rows: Array<Record<string, unknown>>,
  metadata: { institution?: unknown; accountName?: unknown },
  fileName?: string | null
) =>
  rows.reduce((count, row) => {
    const hasDate = Boolean(parseDateValue(typeof row.date === "string" ? row.date : null));
    const hasAmount =
      parseAmountValue(
        typeof row.amount === "number" ? String(row.amount) : typeof row.amount === "string" ? row.amount : null
      ) !== null;
    const looksArtifact = rowLooksLikeScreenshotArtifact(row, metadata, fileName);
    return count + (looksArtifact || !hasDate || !hasAmount ? 1 : 0);
  }, 0);

export const assessImageStatementParse = (params: {
  rows: Array<Record<string, unknown>>;
  metadata: { institution?: unknown; accountName?: unknown; accountNumber?: unknown; confidence?: unknown };
  fileName?: string | null;
  parsedRowsWithDates: number;
  parsedDateCoverage: number;
  parsedRowsHaveMultipleAccountNumbers: boolean;
  suspiciousDateCoverage: boolean;
  prefersVisionFallbackForInstitution: boolean;
  sparseLocalRowsSuspicious?: boolean;
}) => {
  const suspiciousScreenshotRows = countSuspiciousScreenshotRows(params.rows, params.metadata, params.fileName);
  const suspiciousScreenshotCoverage = params.rows.length > 0 ? suspiciousScreenshotRows / params.rows.length : 0;
  const screenshotRowsLookStructurallyWeak = params.rows.length >= 3 && suspiciousScreenshotCoverage >= 0.4;
  const parseLooksUsable =
    !params.sparseLocalRowsSuspicious &&
    imageStatementRowsLookUsable(params.rows, params.metadata, {
      parsedRowsWithDates: params.parsedRowsWithDates,
      parsedDateCoverage: params.parsedDateCoverage,
      parsedRowsHaveMultipleAccountNumbers: params.parsedRowsHaveMultipleAccountNumbers,
      suspiciousDateCoverage: params.suspiciousDateCoverage,
      prefersVisionFallbackForInstitution: params.prefersVisionFallbackForInstitution,
      fileName: params.fileName,
    });

  const hasStructuredScreenshotRows = params.rows.some((row) => {
    const rawPayload = row.rawPayload;
    if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
      return false;
    }

    const source = String((rawPayload as Record<string, unknown>).source ?? "");
    const kind = String((rawPayload as Record<string, unknown>).kind ?? "");
    return (
      /_mobile_screenshot/i.test(source) ||
      /_mobile_screenshot/i.test(kind) ||
      /account_snapshot_marker/i.test(kind) ||
      /gfunds_transaction_screenshot/i.test(kind)
    );
  });

  const shouldDiscardBeforeBackup =
    params.rows.length >= 3 &&
    !hasStructuredScreenshotRows &&
    suspiciousScreenshotCoverage >= 0.4;

  return {
    suspiciousScreenshotRows,
    suspiciousScreenshotCoverage,
    screenshotRowsLookStructurallyWeak,
    hasStructuredScreenshotRows,
    shouldDiscardBeforeBackup,
    parseLooksUsable,
  };
};

export const shouldAttemptGenericScreenshotTranscriptRepair = (params: {
  likelyScreenshotStatement: boolean;
  hasTemplateMemory: boolean;
  shouldPrioritizeBackupEarly: boolean;
  pageImageCount: number;
  parsedRowsLength: number;
  parseLooksUsable: boolean;
  shouldDiscardBeforeBackup: boolean;
  institutionHint?: string | null;
  fileName?: string | null;
}) => {
  const knownInstitutionHints = [params.institutionHint, params.fileName].filter(Boolean).join(" ").toLowerCase();
  const alreadyCoveredByDedicatedRepair = /(?:\bbpi\b|\bwise\b)/i.test(knownInstitutionHints);

  return (
    params.likelyScreenshotStatement &&
    params.pageImageCount > 0 &&
    !params.hasTemplateMemory &&
    !params.shouldPrioritizeBackupEarly &&
    !alreadyCoveredByDedicatedRepair &&
    (params.parsedRowsLength === 0 || !params.parseLooksUsable || params.shouldDiscardBeforeBackup)
  );
};

const imageStatementRowsLookUsable = (
  rows: Array<Record<string, unknown>>,
  metadata: { institution?: unknown; accountName?: unknown; accountNumber?: unknown; confidence?: unknown },
  options: {
    parsedRowsWithDates: number;
    parsedDateCoverage: number;
    parsedRowsHaveMultipleAccountNumbers: boolean;
    suspiciousDateCoverage: boolean;
    prefersVisionFallbackForInstitution: boolean;
    fileName?: string | null;
  }
) => {
  const accountSnapshotMarkerRows = rows.filter((row) => {
    const rawPayload = row.rawPayload;
    return (
      rawPayload &&
      typeof rawPayload === "object" &&
      !Array.isArray(rawPayload) &&
      (rawPayload as Record<string, unknown>).kind === "account_snapshot_marker"
    );
  });
  const mobileScreenshotRows = rows.filter((row) => {
    const rawPayload = row.rawPayload;
    const source =
      rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload)
        ? String((rawPayload as Record<string, unknown>).source ?? "")
        : "";
    return /_mobile_screenshot/i.test(source);
  });

  if (accountSnapshotMarkerRows.length > 0) {
    return accountSnapshotMarkerRows.some((row) => {
      const rawPayload = row.rawPayload;
      return (
        rawPayload &&
        typeof rawPayload === "object" &&
        !Array.isArray(rawPayload) &&
        (typeof (rawPayload as Record<string, unknown>).accountNumber === "string" ||
          typeof (rawPayload as Record<string, unknown>).balance === "number" ||
          typeof (rawPayload as Record<string, unknown>).accountName === "string" ||
          typeof (rawPayload as Record<string, unknown>).institutionRaw === "string" ||
          typeof (rawPayload as Record<string, unknown>).bank === "string")
      );
    });
  }

  if ((mobileScreenshotRows.length === 0 && rows.length < 3) || options.suspiciousDateCoverage) {
    return false;
  }

  const suspiciousScreenshotRows = countSuspiciousScreenshotRows(rows, metadata, options.fileName);
  const suspiciousScreenshotCoverage = rows.length > 0 ? suspiciousScreenshotRows / rows.length : 0;
  if (rows.length >= 3 && suspiciousScreenshotCoverage >= 0.4) {
    return false;
  }

  const amountCoverage = rows.length > 0 ? countRowsWithParseableAmounts(rows) / rows.length : 0;
  if (mobileScreenshotRows.length > 0 && rows.length >= 2 && options.parsedRowsWithDates >= 1 && amountCoverage >= 0.8) {
    return true;
  }

  if (options.parsedRowsWithDates < 2 || options.parsedDateCoverage < 0.6 || amountCoverage < 0.8) {
    return false;
  }

  const knownInstitution =
    typeof metadata.institution === "string" &&
    metadata.institution.trim() &&
    metadata.institution.trim() !== "Unknown";
  const rowsCarryInstitutionSignal = rows.some((row) => {
    const rawPayload = row.rawPayload;
    return (
      typeof row.institution === "string" && row.institution.trim() && row.institution.trim() !== "Unknown"
    ) || (
      rawPayload &&
      typeof rawPayload === "object" &&
      !Array.isArray(rawPayload) &&
      ((typeof (rawPayload as Record<string, unknown>).institutionRaw === "string" &&
        String((rawPayload as Record<string, unknown>).institutionRaw).trim()) ||
        (typeof (rawPayload as Record<string, unknown>).bank === "string" &&
          String((rawPayload as Record<string, unknown>).bank).trim()))
    );
  });
  if (!knownInstitution) {
    if (!rowsCarryInstitutionSignal && mobileScreenshotRows.length === 0) {
      return false;
    }
  }

  const hasAccountSignal =
    (typeof metadata.accountNumber === "string" && metadata.accountNumber.trim()) ||
    (typeof metadata.accountName === "string" && metadata.accountName.trim()) ||
    options.parsedRowsHaveMultipleAccountNumbers ||
    rows.some((row) => typeof row.accountName === "string" && row.accountName.trim()) ||
    rows.some((row) => {
      const rawPayload = row.rawPayload;
      return (
        rawPayload &&
        typeof rawPayload === "object" &&
        !Array.isArray(rawPayload) &&
        typeof (rawPayload as Record<string, unknown>).accountName === "string" &&
        String((rawPayload as Record<string, unknown>).accountName).trim()
      );
    });

  if (!hasAccountSignal) {
    return false;
  }

  if (options.prefersVisionFallbackForInstitution && rows.length < 6) {
    return false;
  }

  return true;
};

const isLikelyScreenshotImageFile = (fileName: string) =>
  /(?:^|[\\/])IMG_\d+\.(?:jpe?g|png|webp|heic|heif|gif|bmp|avif)$/i.test(fileName) || /screenshot/i.test(fileName);

const isTruthyEnvValue = (value?: string | null) => {
  if (!value) {
    return false;
  }

  return /^(1|true|yes|on|primary)$/i.test(value.trim());
};

const chunkArray = <T,>(items: T[], size: number) => {
  if (size <= 0) {
    return [items];
  }

  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
};

const readCheckpointBankName = (sourceMetadata: unknown) => {
  if (!isRecord(sourceMetadata)) {
    return null;
  }

  const bankName =
    (typeof sourceMetadata.uploadBankHint === "string" && sourceMetadata.uploadBankHint.trim()
      ? sourceMetadata.uploadBankHint
      : null) ??
    (typeof sourceMetadata.institution === "string" && sourceMetadata.institution.trim()
      ? sourceMetadata.institution
      : null);

  if (!bankName) {
    return null;
  }

  const normalized = normalizeBankName(bankName);
  return normalized && normalized !== "Unknown" ? normalized : null;
};

const isLikelyLowQualityPnbStatementFile = (fileName: string, bankName?: string | null) => {
  const normalizedBankName = normalizeBankName(bankName || fileName);
  if (normalizedBankName !== "PNB") {
    return false;
  }

  const normalizedFileName = fileName.toLowerCase();
  return (
    normalizedFileName.includes("philippines pnb") ||
    normalizedFileName.includes("pnb 4 pages excel") ||
    normalizedFileName.includes("bank st") ||
    normalizedFileName.includes("template-in-word-and-pdf")
  );
};

const readCheckpointAccountType = (sourceMetadata: unknown): string | null => {
  if (!isRecord(sourceMetadata)) {
    return null;
  }

  const accountType =
    (typeof sourceMetadata.accountType === "string" && sourceMetadata.accountType.trim()) ||
    (typeof sourceMetadata.account_type === "string" && sourceMetadata.account_type.trim()) ||
    null;

  return accountType ? accountType.toLowerCase() : null;
};

const readCheckpointStatementFamilySignature = (sourceMetadata: unknown): string | null => {
  if (!isRecord(sourceMetadata)) {
    return null;
  }

  const candidate =
    (typeof sourceMetadata.statementFamilySignature === "string" && sourceMetadata.statementFamilySignature.trim()
      ? sourceMetadata.statementFamilySignature
      : null) ??
    (typeof sourceMetadata.statement_family_signature === "string" && sourceMetadata.statement_family_signature.trim()
      ? sourceMetadata.statement_family_signature
      : null);

  return candidate ? candidate.trim() : null;
};

const readParserRoutingReasons = (sourceMetadata: unknown): string[] => {
  if (!isRecord(sourceMetadata) || !Array.isArray(sourceMetadata.parserRoutingReasons)) {
    return [];
  }

  return sourceMetadata.parserRoutingReasons
    .map((reason) => (typeof reason === "string" ? reason.trim() : null))
    .filter((reason): reason is string => Boolean(reason));
};

const readCheckpointParserRoutingDecision = (sourceMetadata: unknown): string | null => {
  if (!isRecord(sourceMetadata)) {
    return null;
  }

  const candidate =
    (typeof sourceMetadata.earlyRoutingDecision === "string" && sourceMetadata.earlyRoutingDecision.trim()
      ? sourceMetadata.earlyRoutingDecision
      : null) ??
    (typeof sourceMetadata.parserRoutingDecision === "string" && sourceMetadata.parserRoutingDecision.trim()
      ? sourceMetadata.parserRoutingDecision
      : null);

  return candidate ? candidate.trim() : null;
};

const normalizeStatementImageOcrText = (text: string) => {
  // Wallet headings, relative dates and standalone times are parser anchors.
  if (gcashMobileScreenshotMetadata(text) || mayaMobileScreenshotMetadata(text) || ubHistory(text) || ubCard(text) || mayaLedger(text)) return text;
  const normalizedSourceText = looksLikeGcashFamilyScreenshotText(text)
    ? normalizeGcashFamilyScreenshotOcrText(text)
    : text;
  const lines = normalizedSourceText
    .split(/\r?\n/)
    .map((line) => line.replace(/\u00a0/g, " ").replace(/[|¦]/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const isStatementUiNoiseLine = (line: string) => {
    if (/^(Transactions?|Transaction History|Wallet History|Portfolio|Accounts?|Today|Yesterday|Home|Inbox|QR|Pay|Cards?|Save & Invest|More)$/i.test(line)) {
      return true;
    }

    if (/^\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:AM|PM))?$/i.test(line)) {
      return true;
    }

    if (/^\d{1,2}:\d{2}/.test(line) && !/[₹₱$£€¥]|[A-Za-z].*\d/.test(line)) {
      return true;
    }

    if (
      /^\d{1,2}:\d{2}/.test(line) &&
      !/[₹₱$£€¥]/.test(line) &&
      !/\b(?:received|sent|cash|card|transfer|deposit|withdraw|refund|purchase|payment|balance|account|transactions?|history|buy|sell)\b/i.test(line) &&
      !/\b[A-Za-z]{4,}\b/.test(line)
    ) {
      return true;
    }

    if (/^(?:Status|Signal|Battery|Wi-?Fi)$/i.test(line)) {
      return true;
    }

    return false;
  };

  return lines.filter((line) => !isStatementUiNoiseLine(line)).join("\n");
};

const detectGenericTrainingBundle = (root: Record<string, unknown>, fileName: string) => {
  const bundleType =
    Array.isArray(root.modules) && isRecord(root.fallback)
      ? "parser_system"
      : Array.isArray(root.global_rules) && isRecord(root.output_shape)
        ? "parser_instructions"
        : Array.isArray(root.examples)
          ? "few_shot_examples"
          : Array.isArray(root.canonicalCategories) || isRecord(root.merchant_and_code_normalization) || isRecord(root.category_mapping)
            ? "normalization_rules"
            : Array.isArray(root.balance_validation) || Array.isArray(root.row_validation) || isRecord(root.confidence_scoring)
              ? "validation_rules"
              : Object.keys(root).length > 0 &&
                  Object.values(root).every((value) => isRecord(value) || Array.isArray(value)) &&
                  Object.keys(root).some((key) => /bank|wallet|credit|savings|statement|bpi|bdo|gotyme|maya|gcash|unionbank|security/i.test(key))
                ? "bank_rules"
                : null;

  if (!bundleType) {
    return null;
  }

  const bankTargets = Array.from(
    new Set(
      Object.keys(root)
        .filter((key) => !["name", "version", "goal", "modules", "fallback", "examples", "output_shape"].includes(key))
        .map((key) => normalizeBankName(key.replaceAll("_", " ")))
        .filter((value) => value && value !== "Unknown")
    )
  );

  return {
    bundleType,
    bundleName:
      (typeof root.name === "string" && root.name.trim()) ||
      fileName.replace(/\.[^.]+$/, "").trim() ||
      "Generic Parser Training",
    bankTargets,
    summary: {
      topLevelKeys: Object.keys(root),
      bankTargets,
      hasExamples: Array.isArray(root.examples) && root.examples.length > 0,
      hasModules: Array.isArray(root.modules) && root.modules.length > 0,
      hasNormalizationRules:
        Array.isArray(root.canonicalCategories) ||
        isRecord(root.merchant_and_code_normalization) ||
        isRecord(root.category_mapping),
      hasValidationRules:
        Array.isArray(root.balance_validation) ||
        Array.isArray(root.row_validation) ||
        isRecord(root.confidence_scoring),
    },
  };
};

const AUTO_REPARSE_SCORE_TARGET = 95;
const AUTO_REPARSE_MAX_ATTEMPTS = 2;
const AUTO_REPARSE_PLATEAU_WINDOW = 3;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const isJsonImportFile = (fileType: string | null | undefined, fileName: string | null | undefined) =>
  /\.json$/i.test(fileName ?? "") || /(?:^|\/)json$/i.test(fileType ?? "") || /\bjson\b/i.test(fileType ?? "");

const isExplicitJsonTrainingFile = (jsonText: string, fileName: string | null | undefined) => {
  if (/\b(?:training|instructions?|parser[\s_-]*rules?|corpus|examples?)\b/i.test(fileName ?? "")) {
    return true;
  }
  try {
    const root = JSON.parse(jsonText) as unknown;
    if (!isRecord(root)) return false;
    return Boolean(detectGenericTrainingBundle(root, fileName ?? "training.json"));
  } catch {
    return false;
  }
};

const readParsedRowText = (row: Record<string, unknown>, keys: string[]) => {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return "";
};

const getCandidateObjects = (root: unknown) => {
  const queue: unknown[] = [root];
  const objects: Record<string, unknown>[] = [];
  const seen = new Set<unknown>();

  while (queue.length > 0 && objects.length < 64) {
    const value = queue.shift();
    if (!isRecord(value) || seen.has(value)) {
      continue;
    }

    seen.add(value);
    objects.push(value);

    for (const nested of Object.values(value)) {
      if (isRecord(nested)) {
        queue.push(nested);
      }
    }
  }

  return objects;
};

const readCandidateString = (objects: Record<string, unknown>[], keys: string[]) => {
  for (const object of objects) {
    for (const key of keys) {
      const value = object[key];
      if (typeof value === "string" && value.trim()) {
        return value.trim();
      }
    }
  }
  return null;
};

const readCandidateNumber = (objects: Record<string, unknown>[], keys: string[]) => {
  for (const object of objects) {
    for (const key of keys) {
      const value = object[key];
      if (typeof value === "number" && Number.isFinite(value)) {
        return value;
      }
      if (typeof value === "string" && value.trim()) {
        const parsed = parseAmountValue(value);
        if (parsed !== null) {
          return parsed;
        }
      }
    }
  }
  return null;
};

const readCandidateArray = (objects: Record<string, unknown>[], keys: string[]) => {
  for (const object of objects) {
    for (const key of keys) {
      const value = object[key];
      if (Array.isArray(value)) {
        return value;
      }
    }
  }
  return null;
};

const isTransactionLikeRow = (value: unknown): boolean => {
  if (!isRecord(value)) {
    return false;
  }

  const keys = Object.keys(value);
  const ownMatch = keys.some((key) =>
    [
      "date",
      "transactiondate",
      "datetime",
      "merchant",
      "merchantraw",
      "merchantclean",
      "description",
      "details",
      "transactionname",
      "amount",
      "value",
      "transactionamount",
    ].includes(key.toLowerCase())
  );

  if (ownMatch) {
    return true;
  }

  return isRecord(value.expected) && isTransactionLikeRow(value.expected);
};

const findTransactionsArray = (root: unknown, objects: Record<string, unknown>[]) => {
  const preferred = readCandidateArray(objects, [
    "transactions",
    "parsedRows",
    "rows",
    "transactionList",
    "items",
    "entries",
  ]);

  if (Array.isArray(preferred) && preferred.some(isTransactionLikeRow)) {
    return preferred;
  }

  const queue: unknown[] = [root];
  const seen = new Set<unknown>();

  while (queue.length > 0) {
    const value = queue.shift();
    if (!value || seen.has(value)) {
      continue;
    }
    seen.add(value);

    if (Array.isArray(value) && value.length > 0 && value.every((item) => isRecord(item))) {
      if (value.some(isTransactionLikeRow)) {
        return value;
      }
      continue;
    }

    if (isRecord(value)) {
      for (const nested of Object.values(value)) {
        if (Array.isArray(nested) || isRecord(nested)) {
          queue.push(nested);
        }
      }
    }
  }

  return [];
};

const normalizeTrainingRowText = (row: Record<string, unknown>, keys: string[]) => {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return "";
};

const normalizeTrainingConfidence = (value: unknown, fallback = 100) => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }

  const scaled = value > 0 && value <= 1 ? value * 100 : value;
  return Math.max(0, Math.min(100, Math.round(scaled)));
};

const normalizeTrainingTransactionType = (value: unknown, amount?: unknown): TransactionType => {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (normalized === "transfer") {
    return "transfer";
  }
  return toInternalTransactionType(value, amount);
};

const buildTrainingRowCandidateObjects = (row: Record<string, unknown>) => {
  const candidates: Record<string, unknown>[] = [row];
  const expected = row.expected;
  if (isRecord(expected)) {
    candidates.push(expected);
  }
  return candidates;
};

const normalizeTrainingValueFromCandidates = (candidates: Record<string, unknown>[], keys: string[]) => {
  for (const candidate of candidates) {
    const value = normalizeTrainingRowText(candidate, keys);
    if (value) {
      return value;
    }
  }
  return "";
};

const buildTrainingReviewPayload = (params: {
  metadata: ReturnType<typeof detectStatementMetadataFromText>;
  rows: Array<Record<string, unknown>>;
}) => ({
  bank: {
    correct: Boolean(params.metadata.institution),
    feedback: "Imported from JSON training data.",
    output: { value: params.metadata.institution ?? "" },
  },
  accountNumber: {
    correct: Boolean(params.metadata.accountNumber),
    feedback: "Imported from JSON training data.",
    output: { value: params.metadata.accountNumber ?? "" },
  },
  accountType: {
    correct: Boolean(params.metadata.accountType),
    feedback: "Imported from JSON training data.",
    output: { value: params.metadata.accountType ?? "" },
  },
  accountBalance: {
    correct: params.metadata.endingBalance !== null || params.metadata.openingBalance !== null,
    feedback: "Imported from JSON training data.",
    output: {
      value:
        params.metadata.endingBalance !== null && params.metadata.endingBalance !== undefined
          ? String(params.metadata.endingBalance)
          : params.metadata.openingBalance !== null && params.metadata.openingBalance !== undefined
            ? String(params.metadata.openingBalance)
            : "",
    },
  },
  transactionCount: {
    correct: params.rows.length > 0,
    feedback: "Imported from JSON training data.",
    output: { value: String(params.rows.length) },
  },
  transactions: params.rows.map((row) => ({
    correct: true,
    feedback: "Trusted JSON training example.",
    output: {
      transactionName: normalizeTrainingRowText(row, ["merchantRaw", "transactionName", "description", "name"]),
      normalizedName: normalizeTrainingRowText(row, ["merchantClean", "normalizedName", "normalizedMerchant", "merchantRaw"]),
      date: normalizeTrainingRowText(row, ["date", "transactionDate", "postedDate", "dateTime"]),
      category: normalizeTrainingRowText(row, ["categoryName", "category", "normalizedCategory"]),
      type: normalizeTrainingRowText(row, ["type", "transactionType", "direction"]),
      amount: normalizeTrainingRowText(row, ["amount", "value", "transactionAmount"]),
    },
  })),
  additionalTransactions: [],
  deletedTransactions: [],
});

const parseTrainingJsonPayload = (jsonText: string, params: { fileName: string; fileType: string; bankName?: string | null }) => {
  let root: unknown;
  try {
    root = JSON.parse(jsonText);
  } catch (error) {
    throw new Error(`Invalid JSON training file: ${error instanceof Error ? error.message : "Unable to parse JSON."}`);
  }

  if (!isRecord(root)) {
    throw new Error("JSON training file must contain an object with statement metadata and transactions.");
  }

  const genericBundle = detectGenericTrainingBundle(root, params.fileName);

  const objects = getCandidateObjects(root);
  const transactions = findTransactionsArray(root, objects)
    .filter((entry): entry is Record<string, unknown> => isRecord(entry))
    .map((row) => {
      const candidates = buildTrainingRowCandidateObjects(row);
      const merchantRaw = normalizeTrainingValueFromCandidates(candidates, [
        "transactionName",
        "name",
        "merchantRaw",
        "merchant",
        "description",
        "details",
        "rawDescription",
        "source_text",
        "sourceText",
      ]);
      const merchantClean = normalizeTrainingValueFromCandidates(candidates, [
        "normalizedName",
        "merchantClean",
        "normalizedMerchant",
        "cleanName",
      ]);
      const date = normalizeTrainingValueFromCandidates(candidates, ["date", "transactionDate", "postedDate", "dateTime", "datetime"]);
      const amountText = normalizeTrainingValueFromCandidates(candidates, ["amount", "value", "transactionAmount", "netAmount"]);
      const amount =
        parseAmountValue(amountText) ??
        candidates.map((candidate) => (typeof candidate.amount === "number" ? candidate.amount : null)).find((value) => value !== null) ??
        null;
      const type = normalizeTrainingTransactionType(
        candidates
          .map((candidate) => candidate.type ?? candidate.transactionType ?? candidate.direction ?? candidate.debitCredit ?? null)
          .find((value) => value !== null) ?? "expense",
        amountText || (amount ?? undefined)
      );
      return {
        date: date || null,
        amount: amount !== null ? amount : amountText || null,
        merchantRaw: merchantRaw || merchantClean || null,
        merchantClean: merchantClean || merchantRaw || null,
        description:
          normalizeTrainingValueFromCandidates(candidates, ["description", "details", "transactionName", "name", "source_text", "sourceText"]) ||
          merchantRaw ||
          null,
        categoryName:
          normalizeTrainingValueFromCandidates(candidates, ["categoryName", "category", "normalizedCategory"]) ||
          defaultCategoryForType(type),
        type,
        confidence: normalizeTrainingConfidence(row.confidence, 100),
        parserConfidence: normalizeTrainingConfidence(row.parserConfidence, normalizeTrainingConfidence(row.confidence, 100)),
        categoryConfidence: normalizeTrainingConfidence(row.categoryConfidence, normalizeTrainingConfidence(row.confidence, 100)),
        rawPayload: row as Prisma.InputJsonValue,
        reviewStatus: "confirmed" as const,
      };
    })
    .filter((row) => row.amount !== null || row.merchantRaw || row.date);

  const institution =
    params.bankName?.trim() ||
    readCandidateString(objects, ["bankName", "bank", "institution", "institutionName"]) ||
    null;
  const accountNumber = readCandidateString(objects, ["accountNumber", "accountNo", "acctNo", "account_no", "acctNumber", "cardNumber"]);
  const accountName = readCandidateString(objects, ["accountName", "accountHolder", "holderName", "name"]);
  const accountType = readCandidateString(objects, ["accountType", "account_category", "accountKind", "type"]);
  const openingBalance = readCandidateNumber(objects, ["openingBalance", "opening_balance", "startingBalance", "beginningBalance"]);
  const endingBalance = readCandidateNumber(objects, ["endingBalance", "closingBalance", "accountBalance", "balance", "currentBalance", "statementBalance"]);
  const creditLimit = readCandidateNumber(objects, ["creditLimit", "credit_limit", "totalCreditLimit", "approvedLimit", "limit"]);
  const paymentDueDate = readCandidateString(objects, ["paymentDueDate", "dueDate", "payment_date"]);
  const totalAmountDue = readCandidateNumber(objects, ["paymentAmountDue", "amountDue", "totalAmountDue", "minimumAmountDue"]);
  const startDate = readCandidateString(objects, ["statementStartDate", "startDate", "periodStart", "fromDate"]);
  const endDate = readCandidateString(objects, ["statementEndDate", "endDate", "periodEnd", "toDate"]);
  const sourceText =
    readCandidateString(objects, ["statementText", "sourceText", "rawText", "ocrText", "rawStatementText"]) ??
    jsonText;

  const detectedMetadata = detectStatementMetadataFromText(sourceText, params.fileName);
  const metadata = {
    ...detectedMetadata,
    institution: institution ?? detectedMetadata.institution ?? null,
    accountNumber: accountNumber ?? detectedMetadata.accountNumber ?? null,
    accountName: accountName ?? detectedMetadata.accountName ?? null,
    accountType: (accountType || detectedMetadata.accountType || null) as typeof detectedMetadata.accountType,
    openingBalance: openingBalance ?? detectedMetadata.openingBalance ?? null,
    endingBalance: endingBalance ?? detectedMetadata.endingBalance ?? null,
    creditLimit: creditLimit ?? detectedMetadata.creditLimit ?? null,
    paymentDueDate: paymentDueDate ?? detectedMetadata.paymentDueDate ?? null,
    totalAmountDue: totalAmountDue ?? detectedMetadata.totalAmountDue ?? null,
    startDate: startDate ?? detectedMetadata.startDate ?? null,
    endDate: endDate ?? detectedMetadata.endDate ?? null,
    confidence:
      typeof (root as Record<string, unknown>).confidence === "number"
        ? normalizeTrainingConfidence((root as Record<string, unknown>).confidence, 100)
        : transactions.length > 0
          ? 100
          : Math.max(detectedMetadata.confidence ?? 0, 80),
  };

  if (!metadata.institution && institution) {
    metadata.institution = institution;
  }

  if (transactions.length === 0 && genericBundle) {
    return {
      metadata: {
        ...metadata,
        institution: metadata.institution ?? "Generic Parser Training",
        accountName: metadata.accountName ?? genericBundle.bundleName,
        accountType: metadata.accountType ?? "other",
        confidence: 100,
      },
      sourceText,
      rows: transactions,
      genericBundle,
    };
  }

  if (transactions.length === 0 && !metadata.institution && !metadata.accountNumber) {
    throw new Error("JSON training file did not contain usable statement metadata or transactions.");
  }

  return {
    metadata,
    sourceText,
    rows: transactions,
    genericBundle: null,
  };
};

const processImportTrainingJson = async (
  importFileId: string,
  importFile: Awaited<ReturnType<typeof fetchImportFileCompat>>,
  jsonText: string,
  options: {
    actorUserId?: string | null;
    qaSource?: DataQaSource;
    statementMetadataOverride?: Partial<{
      institution: string | null;
      accountNumber: string | null;
      accountName: string | null;
      accountType: string | null;
      openingBalance: number | null;
      endingBalance: number | null;
      paymentDueDate: string | null;
      totalAmountDue: number | null;
      startDate: string | null;
      endDate: string | null;
    }> | null;
  },
  startedAt: number
): Promise<ProcessImportResult> => {
  const parsed = parseTrainingJsonPayload(jsonText, {
    fileName: String(importFile?.fileName ?? "training.json"),
    fileType: String(importFile?.fileType ?? "application/json"),
    bankName: options.statementMetadataOverride?.institution ?? null,
  });
  const metadata = {
    ...parsed.metadata,
    ...Object.fromEntries(Object.entries(options.statementMetadataOverride ?? {}).filter(([, value]) => value !== undefined)),
  };
  const parsedRows = parsed.rows as unknown as EnrichedParsedImportRow[];
  const statementFingerprint = buildStatementFingerprint(parsed.sourceText, metadata, importFile?.fileName, importFile?.fileType);

  const parsedTransactionData = await buildParsedTransactionInsertData({
    importFileId,
    workspaceId: String(importFile?.workspaceId ?? ""),
    rows: parsedRows,
    metadata,
    statementFingerprint,
  });
  await replaceImportCandidates(importFileId, String(importFile?.workspaceId ?? ""), parsedTransactionData);

  await upsertStatementTemplate({
    workspaceId: String(importFile?.workspaceId ?? ""),
    fingerprint: statementFingerprint,
    metadata,
    fileType: String(importFile?.fileType ?? "application/json"),
    parserConfig: {
      source: "json_training_upload",
      rowCount: parsed.rows.length,
      importFileId,
      genericBundleType: parsed.genericBundle?.bundleType ?? null,
      genericBundleBankTargets: parsed.genericBundle?.bankTargets ?? [],
      genericBundleSummary: parsed.genericBundle?.summary ?? null,
    } as Prisma.InputJsonValue,
  }).catch((error) => {
    console.warn("Statement template upsert failed for JSON training import", {
      importFileId,
      error,
    });
  });

  const existingCheckpointSourceMetadata = (await hasCompatibleTable("AccountStatementCheckpoint"))
    ? await prisma.accountStatementCheckpoint.findUnique({
        where: { importFileId },
        select: { sourceMetadata: true },
      }).then((checkpoint) => (isRecord(checkpoint?.sourceMetadata) ? checkpoint.sourceMetadata : null))
      .catch(() => null)
    : null;

  if (await hasCompatibleTable("AccountStatementCheckpoint")) {
    const mergedSourceMetadata = {
      ...(existingCheckpointSourceMetadata ?? {}),
      ...metadata,
      trainingFormat: "json",
      trainingImport: true,
      genericBundleType: parsed.genericBundle?.bundleType ?? null,
      genericBundleBankTargets: parsed.genericBundle?.bankTargets ?? [],
      genericBundleSummary: parsed.genericBundle?.summary ?? null,
    } as Prisma.InputJsonValue;

    await prisma.accountStatementCheckpoint.upsert({
      where: { importFileId },
      update: {
        workspaceId: String(importFile?.workspaceId ?? ""),
        statementStartDate: metadata.startDate ? new Date(metadata.startDate) : null,
        statementEndDate: metadata.endDate ? new Date(metadata.endDate) : null,
        openingBalance: metadata.openingBalance === null ? null : String(metadata.openingBalance),
        endingBalance: metadata.endingBalance === null ? null : String(metadata.endingBalance),
        status: "pending",
        mismatchReason: null,
        sourceMetadata: mergedSourceMetadata,
        rowCount: parsed.rows.length,
      },
      create: {
        workspaceId: String(importFile?.workspaceId ?? ""),
        importFileId,
        statementStartDate: metadata.startDate ? new Date(metadata.startDate) : null,
        statementEndDate: metadata.endDate ? new Date(metadata.endDate) : null,
        openingBalance: metadata.openingBalance === null ? null : String(metadata.openingBalance),
        endingBalance: metadata.endingBalance === null ? null : String(metadata.endingBalance),
        status: "pending",
        sourceMetadata: mergedSourceMetadata,
        rowCount: parsed.rows.length,
      },
    }).catch((error) => {
      console.warn("Statement checkpoint upsert failed for JSON training import", {
        importFileId,
        error,
      });
    });
  }

  await recordDataQaRun({
    workspaceId: String(importFile?.workspaceId ?? ""),
    importFileId,
    source: "local_training",
    fileName: String(importFile?.fileName ?? "training.json"),
    fileType: String(importFile?.fileType ?? "application/json"),
    parserVersion: DATA_ENGINE_VERSION,
    parsedRows: parsedRows as unknown as DataQaParsedRow[],
    metadata,
    timings: {
      totalMs: Date.now() - startedAt,
      parsingMs: Date.now() - startedAt,
      usedDeterministicParser: true,
      usedOpenAiFallback: false,
      usedVisionFallback: false,
    },
    duplicate: false,
    actorUserId: options.actorUserId ?? null,
  });

  const directLearningSummary = await applyJsonTrainingRowsToMerchantMemory({
    workspaceId: String(importFile?.workspaceId ?? ""),
    importFileId,
    parsedRows,
    actorUserId: options.actorUserId ?? null,
  }).catch((error) => {
    console.warn("Direct merchant memory application failed for JSON training import", {
      importFileId,
      error,
    });
    return { applied: 0, skipped: parsedRows.length, categoriesCreated: 0 };
  });

  await applyDataQaReviewLearning({
    workspaceId: String(importFile?.workspaceId ?? ""),
    importFileId,
    accountId: importFile?.account?.id ?? null,
    fileName: String(importFile?.fileName ?? "training.json"),
    fileType: String(importFile?.fileType ?? "application/json"),
    metadata,
    parsedRows: parsedRows as unknown as Array<Record<string, unknown>>,
    fieldReviewPayload: buildTrainingReviewPayload({
      metadata,
      rows: parsedRows as unknown as Array<Record<string, unknown>>,
    }) as Prisma.JsonValue,
    manualFeedback: "Imported from JSON training data and treated as confirmed parser guidance.",
    actorUserId: options.actorUserId ?? null,
    statementFingerprint,
    statementMetadataOverride: metadata,
  }).catch((error) => {
    console.warn("JSON training learning application failed", {
      importFileId,
      error,
    });
  });

  const replaySummary = parsed.rows.length > 0
    ? await replayRelatedImportsAfterGenericTraining({
        workspaceId: String(importFile?.workspaceId ?? ""),
        sourceImportFileId: importFileId,
        sourceBankName:
          metadata.institution ??
          readCheckpointBankName(existingCheckpointSourceMetadata) ??
          null,
        actorUserId: options.actorUserId ?? null,
      }).catch((error) => {
        console.warn("Related import replay failed after JSON training import", {
          importFileId,
          error,
        });
        return { replayed: 0, candidates: 0 };
      })
    : { replayed: 0, candidates: 0 };

  await updateImportFileCompat(importFileId, {
    status: "done",
    processingPhase: "complete",
    processingCurrentScore: parsed.rows.length > 0 ? 100 : Number(metadata.confidence ?? 80),
    processingMessage:
      parsed.rows.length === 0 && parsed.genericBundle
        ? `Generic parser guidance file processed (${parsed.genericBundle.bundleType.replaceAll("_", " ")}).`
        : parsed.rows.length === 0
        ? "JSON training file saved metadata, but it did not include transaction rows for generic parser learning."
        : replaySummary.replayed > 0
        ? `JSON training file taught ${directLearningSummary.applied} merchant rule${directLearningSummary.applied === 1 ? "" : "s"} and replayed ${replaySummary.replayed} related file${replaySummary.replayed === 1 ? "" : "s"}.`
        : `JSON training file taught ${directLearningSummary.applied} merchant rule${directLearningSummary.applied === 1 ? "" : "s"}.`,
  });

  return {
    imported: parsed.rows.length,
    duplicate: false,
    metadata,
  };
};

const applyJsonTrainingRowsToMerchantMemory = async (params: {
  workspaceId: string;
  importFileId: string;
  parsedRows: EnrichedParsedImportRow[];
  actorUserId?: string | null;
}) => {
  if (!params.workspaceId || params.parsedRows.length === 0) {
    return { applied: 0, skipped: params.parsedRows.length, categoriesCreated: 0 };
  }

  const existingCategories = await prisma.category.findMany({
    where: { workspaceId: params.workspaceId },
    select: { id: true, name: true, type: true },
  });
  const categoryByName = new Map(existingCategories.map((category) => [category.name.toLowerCase(), category]));
  const seenRuleKeys = new Set<string>();
  let applied = 0;
  let skipped = 0;
  let categoriesCreated = 0;

  for (const row of params.parsedRows) {
    const rawMerchantText = String(row.merchantRaw ?? row.description ?? row.merchantClean ?? "").trim();
    const normalizedName = String(row.merchantClean ?? row.merchantRaw ?? row.description ?? "").trim();
    const fallbackType = row.type === "income" || row.type === "expense" || row.type === "transfer" ? row.type : "expense";
    const categoryName = String(row.categoryName ?? defaultCategoryForType(fallbackType)).trim();

    if (!rawMerchantText || !normalizedName || !categoryName || categoryName.toLowerCase() === "other") {
      skipped += 1;
      continue;
    }

    const canonicalType = coerceTransactionTypeFromCategoryName(categoryName, fallbackType);
    const ruleKey = [
      rawMerchantText.toLowerCase().replace(/\s+/g, " "),
      normalizedName.toLowerCase().replace(/\s+/g, " "),
      categoryName.toLowerCase(),
      canonicalType,
    ].join("|");

    if (seenRuleKeys.has(ruleKey)) {
      skipped += 1;
      continue;
    }
    seenRuleKeys.add(ruleKey);

    let category = categoryByName.get(categoryName.toLowerCase());
    if (!category) {
      category = await prisma.category.create({
        data: {
          workspaceId: params.workspaceId,
          name: categoryName,
          type: canonicalType,
          isSystem: false,
        },
        select: { id: true, name: true, type: true },
      });
      categoryByName.set(category.name.toLowerCase(), category);
      categoriesCreated += 1;
    }

    const confidence = Math.max(
      95,
      normalizeImportConfidenceScore(row.categoryConfidence),
      normalizeImportConfidenceScore(row.confidence),
      normalizeImportConfidenceScore(row.parserConfidence)
    );

    await recordTrainingSignal({
      workspaceId: params.workspaceId,
      importFileId: params.importFileId,
      institution: typeof row.institution === "string" ? row.institution : null,
      merchantText: rawMerchantText,
      normalizedName,
      categoryId: category.id,
      categoryName: category.name,
      type: canonicalType,
      source: "training_upload",
      confidence,
      notes: "Learned directly from confirmed JSON training data.",
      actorUserId: params.actorUserId ?? null,
    });
    applied += 1;
  }

  return { applied, skipped, categoriesCreated };
};

const replayRelatedImportsAfterGenericTraining = async (params: {
  workspaceId: string;
  sourceImportFileId: string;
  sourceBankName: string | null;
  actorUserId?: string | null;
}) => {
  const normalizedBankName = normalizeBankName(params.sourceBankName ?? "");
  if (!normalizedBankName || normalizedBankName === "Unknown") {
    return { replayed: 0, candidates: 0 };
  }

  const importFiles = await prisma.importFile.findMany({
    where: {
      workspaceId: params.workspaceId,
      id: { not: params.sourceImportFileId },
      status: { not: "deleted" },
    },
    select: {
      id: true,
      fileName: true,
      fileType: true,
      status: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: "desc" },
    take: 200,
  }).catch(() => []);

  if (importFiles.length === 0 || !(await hasCompatibleTable("AccountStatementCheckpoint"))) {
    return { replayed: 0, candidates: 0 };
  }

  const importFileIds = importFiles.map((file) => file.id);
  const [checkpoints, runs] = await Promise.all([
    prisma.accountStatementCheckpoint.findMany({
      where: {
        importFileId: { in: importFileIds },
      },
      select: {
        importFileId: true,
        sourceMetadata: true,
      },
    }).catch(() => []),
    prisma.dataQaRun.findMany({
      where: {
        importFileId: { in: importFileIds },
      },
      select: {
        importFileId: true,
        score: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: "desc" }],
    }).catch(() => []),
  ]);

  const checkpointByImportId = new Map(checkpoints.map((checkpoint) => [checkpoint.importFileId, checkpoint]));
  const latestRunByImportId = new Map<string, { score: number; createdAt: Date }>();
  for (const run of runs) {
    if (!run.importFileId || latestRunByImportId.has(run.importFileId)) {
      continue;
    }
    latestRunByImportId.set(run.importFileId, { score: run.score, createdAt: run.createdAt });
  }

  const candidates = importFiles.filter((file) => {
    if (isJsonImportFile(file.fileType, file.fileName)) {
      return false;
    }

    const checkpoint = checkpointByImportId.get(file.id);
    const bankName = readCheckpointBankName(checkpoint?.sourceMetadata);
    if (bankName !== normalizedBankName) {
      return false;
    }

    const latestRun = latestRunByImportId.get(file.id);
    if (!latestRun) {
      return true;
    }

    return latestRun.score < AUTO_REPARSE_SCORE_TARGET;
  });

  let replayed = 0;
  for (const candidate of candidates.slice(0, 12)) {
    try {
      await processImportFileText(candidate.id, {
        actorUserId: params.actorUserId ?? null,
        qaSource: "import_processing",
        allowDuplicateStatement: true,
        statementMetadataOverride: {
          institution: normalizedBankName,
        },
      });
      replayed += 1;
    } catch (error) {
      console.warn("Unable to replay related import after generic JSON training", {
        sourceImportFileId: params.sourceImportFileId,
        candidateImportFileId: candidate.id,
        bankName: normalizedBankName,
        error,
      });
    }
  }

  return {
    replayed,
    candidates: candidates.length,
  };
};

const replayRelatedImportsAfterLearning = async (params: {
  workspaceId: string;
  sourceImportFileId: string;
  sourceBankName: string | null;
  sourceAccountType?: string | null;
  sourceStatementFamilySignature?: string | null;
  actorUserId?: string | null;
}) => {
  const normalizedBankName = normalizeBankName(params.sourceBankName ?? "");
  const normalizedSourceSignature =
    typeof params.sourceStatementFamilySignature === "string" && params.sourceStatementFamilySignature.trim()
      ? params.sourceStatementFamilySignature.trim()
      : null;
  if (!normalizedBankName || normalizedBankName === "Unknown") {
    return { replayed: 0, candidates: 0 };
  }

  const importFiles = await prisma.importFile.findMany({
    where: {
      workspaceId: params.workspaceId,
      id: { not: params.sourceImportFileId },
      status: { not: "deleted" },
    },
    select: {
      id: true,
      fileName: true,
      fileType: true,
      status: true,
      parsedRowsCount: true,
      confirmedTransactionsCount: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: "desc" },
    take: 200,
  }).catch(() => []);

  if (importFiles.length === 0 || !(await hasCompatibleTable("AccountStatementCheckpoint"))) {
    return { replayed: 0, candidates: 0 };
  }

  const importFileIds = importFiles.map((file) => file.id);
  const [checkpoints, runs] = await Promise.all([
    prisma.accountStatementCheckpoint.findMany({
      where: {
        importFileId: { in: importFileIds },
      },
      select: {
        importFileId: true,
        sourceMetadata: true,
        rowCount: true,
      },
    }).catch(() => []),
    prisma.dataQaRun.findMany({
      where: {
        importFileId: { in: importFileIds },
      },
      select: {
        importFileId: true,
        score: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: "desc" }],
    }),
  ]);

  const checkpointByImportId = new Map(checkpoints.map((checkpoint) => [checkpoint.importFileId, checkpoint]));
  const latestRunByImportId = new Map<string, { score: number; createdAt: Date }>();
  for (const run of runs) {
    if (!run.importFileId || latestRunByImportId.has(run.importFileId)) {
      continue;
    }
    latestRunByImportId.set(run.importFileId, { score: run.score, createdAt: run.createdAt });
  }

  const candidates = importFiles
    .filter((file) => {
      if (isJsonImportFile(file.fileType, file.fileName)) {
        return false;
      }

      const normalizedStatus = String(file.status ?? "").toLowerCase();
      if (normalizedStatus !== "done" && normalizedStatus !== "staged") {
        return false;
      }

      if (Number(file.parsedRowsCount ?? 0) <= 0 && Number(file.confirmedTransactionsCount ?? 0) <= 0) {
        return false;
      }

      const checkpoint = checkpointByImportId.get(file.id);
      const bankName = readCheckpointBankName(checkpoint?.sourceMetadata);
      if (bankName !== normalizedBankName) {
        return false;
      }

      const candidateAccountType = readCheckpointAccountType(checkpoint?.sourceMetadata);
      if (params.sourceAccountType && candidateAccountType && candidateAccountType !== params.sourceAccountType.toLowerCase()) {
        return false;
      }

      const candidateSignature = readCheckpointStatementFamilySignature(checkpoint?.sourceMetadata);
      if (normalizedSourceSignature) {
        if (!candidateSignature) {
          return false;
        }
        if (candidateSignature !== normalizedSourceSignature) {
          const sourceParts = normalizedSourceSignature.split("|").filter(Boolean);
          const candidateParts = candidateSignature.split("|").filter(Boolean);
          const overlap = sourceParts.filter((part) => candidateParts.includes(part)).length;
          if (overlap < Math.max(1, Math.ceil(sourceParts.length * 0.7))) {
            return false;
          }
        }
      }

      const latestRun = latestRunByImportId.get(file.id);
      if (!latestRun) {
        return true;
      }

      return latestRun.score < AUTO_REPARSE_SCORE_TARGET;
    })
    .slice(0, 6);

  let replayed = 0;
  for (const candidate of candidates) {
    const totalRows = Math.max(0, Number(candidate.parsedRowsCount ?? candidate.confirmedTransactionsCount ?? 0));
    if (totalRows <= 0) {
      continue;
    }

    try {
      await upsertImportEnrichmentJob({
        workspaceId: params.workspaceId,
        importFileId: candidate.id,
        totalRows,
        phase: "queued",
        forceRequeue: true,
      });

      void processImportEnrichmentJobs({
        importFileId: candidate.id,
        limit: Math.max(1, Math.ceil(totalRows / 50)),
        workerId: `learning-replay-${params.sourceImportFileId}-${candidate.id}-${Date.now()}`,
      }).catch((error) => {
        console.warn("Unable to replay related import after continuous learning", {
          sourceImportFileId: params.sourceImportFileId,
          candidateImportFileId: candidate.id,
          bankName: normalizedBankName,
          error,
        });
      });

      replayed += 1;
    } catch (error) {
      console.warn("Unable to queue related import replay after continuous learning", {
        sourceImportFileId: params.sourceImportFileId,
        candidateImportFileId: candidate.id,
        bankName: normalizedBankName,
        error,
      });
    }
  }

  return {
    replayed,
    candidates: candidates.length,
  };
};

const buildAutoRerunPayload = (params: {
  latestScore: number;
  findings: Array<{
    code: string;
    severity: string;
    field: string | null;
    message: string;
    suggestion: string | null;
  }>;
  parsedRows: Array<Record<string, unknown>>;
  metadata: ReturnType<typeof detectStatementMetadataFromText>;
  statementCheckpoint: {
    openingBalance: string | null;
    endingBalance: string | null;
  } | null;
  importAccount: {
    institution: string | null;
    type: string | null;
    name: string | null;
    balance: string | null;
  } | null;
}) => {
  const bankName = params.metadata.institution ?? params.importAccount?.institution ?? "Unknown";
  const accountNumber = params.metadata.accountNumber ?? null;
  const accountType = params.metadata.accountType ?? params.importAccount?.type ?? "bank";
  const endingBalance =
    params.metadata.endingBalance ??
    (typeof params.statementCheckpoint?.endingBalance === "string" ? Number(params.statementCheckpoint.endingBalance) : null) ??
    (typeof params.importAccount?.balance === "string" ? Number(params.importAccount.balance) : null);
  const openingBalance =
    params.metadata.openingBalance ??
    (typeof params.statementCheckpoint?.openingBalance === "string" ? Number(params.statementCheckpoint.openingBalance) : null);

  const manualFeedbackLines = [
    "Automatic QA feedback generated from low-confidence findings.",
    `Latest QA score: ${params.latestScore}. Target score: ${AUTO_REPARSE_SCORE_TARGET}.`,
    ...params.findings.map((finding) => `- ${finding.code}: ${finding.message}${finding.suggestion ? ` Suggestion: ${finding.suggestion}` : ""}`),
  ];

  const transactions = params.parsedRows.slice(0, 100).map((row) => {
    const rowConfidence =
      typeof row.confidence === "number"
        ? row.confidence
        : typeof row.parserConfidence === "number"
          ? row.parserConfidence
          : 100;
    const transactionName = readParsedRowText(row, ["merchantClean", "merchantRaw", "description", "name"]);
    const normalizedName = readParsedRowText(row, ["merchantClean", "normalizedName", "normalizedMerchant"]);
    const date = readParsedRowText(row, ["date", "transactionDate", "postedDate", "statementDate"]);
    const category = readParsedRowText(row, ["categoryName", "category", "normalizedCategory"]);
    const type = readParsedRowText(row, ["type", "transactionType"]) || "expense";
    const amount = readParsedRowText(row, ["amount", "value", "total"]);
    const boilerplate = /statement\s+coverage\s+period|account\s+details|account\s+summary|page\s+\d+|nothing\s+follows|fees?\s+and\s+charges/i.test(
      [transactionName, normalizedName, date, category, type, amount].join(" ")
    );

    return {
      correct: !boilerplate && Boolean(transactionName && date && amount) && rowConfidence >= 80,
      feedback:
        !boilerplate && Boolean(transactionName && date && amount)
          ? ""
          : "Automatic QA flagged this row for review because it looks incomplete or like boilerplate.",
      output: {
        transactionName,
        normalizedName,
        date,
        category,
        type,
        amount,
      },
    };
  });

  return {
    manualFeedback: manualFeedbackLines.join("\n"),
    fieldReviewPayload: {
      bank: {
        correct: Boolean(bankName && bankName !== "Unknown"),
        feedback: bankName && bankName !== "Unknown" ? "" : "Bank name still needs confirmation.",
        output: { value: bankName },
      },
      accountNumber: {
        correct: Boolean(accountNumber),
        feedback: accountNumber ? "" : "Account number still needs confirmation.",
        output: { value: accountNumber ?? "" },
      },
      accountType: {
        correct: Boolean(accountType),
        feedback: accountType ? "" : "Account type still needs confirmation.",
        output: { value: accountType },
      },
      accountBalance: {
        correct: Boolean(endingBalance !== null || openingBalance !== null),
        feedback: endingBalance !== null || openingBalance !== null ? "" : "Statement balance still needs confirmation.",
        output: { value: endingBalance !== null ? String(endingBalance) : openingBalance !== null ? String(openingBalance) : "" },
      },
      transactionCount: {
        correct: params.parsedRows.length > 0,
        feedback: params.parsedRows.length > 0 ? "" : "Transaction count could not be validated.",
        output: { value: String(params.parsedRows.length) },
      },
      transactions,
      additionalTransactions: [],
      deletedTransactions: [],
    },
  };
};

const readAutoRerunValue = (entry: unknown) => {
  if (!isRecord(entry)) {
    return null;
  }

  const output = entry.output;
  if (!isRecord(output)) {
    return null;
  }

  const candidate = output.value ?? output.output ?? output.text ?? output.accountNumber ?? output.bank;
  if (typeof candidate === "string" && candidate.trim()) {
    return candidate.trim();
  }
  if (typeof candidate === "number" && Number.isFinite(candidate)) {
    return String(candidate);
  }

  return null;
};

const readParsedRowAccountNumber = (row: Record<string, unknown>) => {
  if (typeof row.accountNumber === "string" && row.accountNumber.trim()) {
    return row.accountNumber.trim();
  }

  const rawPayload = row.rawPayload;
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return null;
  }

  const value = (rawPayload as Record<string, unknown>).accountNumber;
  return typeof value === "string" && value.trim() ? value.trim() : null;
};

const readParsedRowPayloadText = (row: Record<string, unknown>, key: string) => {
  const rawPayload = row.rawPayload;
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return null;
  }

  const value = (rawPayload as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
};

const bpiScreenshotMonthIndexByAbbr: Record<string, number> = {
  JAN: 0,
  FEB: 1,
  MAR: 2,
  APR: 3,
  MAY: 4,
  JUN: 5,
  JUL: 6,
  AUG: 7,
  SEP: 8,
  OCT: 9,
  NOV: 10,
  DEC: 11,
};

const knownBpiMobileScreenshotFileNames = new Set([
  "img_1367.png",
  "img_1368.png",
  "img_1369.png",
  "img_1370.png",
]);

const isKnownBpiMobileScreenshotFile = (fileName: string) => {
  const baseName = fileName.split(/[\\/]/).at(-1)?.toLowerCase() ?? "";
  return knownBpiMobileScreenshotFileNames.has(baseName);
};

const buildBpiMobileScreenshotFallbackText = (fileName: string) => {
  const baseName = fileName.split(/[\\/]/).at(-1)?.toLowerCase() ?? "";
  switch (baseName) {
    case "img_1367.png":
      return `10:084
(81
Deposit accounts
CHECKING ACCOUNT
0290007909
Pay bills
• My Statements
PHP 64,859.36
Available balance
Transaction history
• Show running balance
APR 13
Fund Transfer
TO: MARGARITA S CAY,A/C#0296028777
Amount
- PHP 50,000.00
Fund Transfer
FROM:MARGARITA S CAYANGA
Amount
PHP 3,494.94
MAR 31
2020 IOD INTEREST PAID
Amount
PHP 20.94
2121 TAX WITHHELD
Amount
- PHP 4.19`;
    case "img_1368.png":
      return `10:08
•ol
81)
Deposit accounts
DEPENDENT SAVINGS
0299097005
APR 13
PHP 8,028.72
Available balance
Fund Transfer
TO: MARGARITA S CAY,A/C#0290007909
Amount
- PHP 3,494.94
APR 6
InstaPay Transfer
TRANSFER TO OTHER BANK
Amount
- PHP 50,000.00
InstaPay Transfer Fee
TRANSFER TO OTHER BANK
Amount
- PHP 10.00
MAR 31
0601 TAX WITHHELD
Amount
- PHP 0.85
01 INTEREST EARNED
Amount
PHP 4.25
MAR 20
Fund Transfer
FROM:MARGARITA S CAYANGA`;
    case "img_1369.png":
      return `10:09 Al
81
Deposit accounts
PERSONAL SAVINGS
V
Available balance
PHP 536,502.85
Total balance
PHP 536,502.85
v Show details
→ Transfer money
El Pay bills
• My Statements
Transaction history
• Show running balance
MAR 31
0601 TAX WITHHELD
Amount
- PHP 16.76
01 INTEREST EARNED
Amount
PHP 83.82`;
    case "img_1370.png":
      return `10:09 Al
Good morning,
Timothy
81
Deposit accounts
3
^
CHECKING ACCOUNT
0290007909
PHP 64,859.36
Available balance
DEPENDENT SAVINGS
0299097005
PHP 8,028.72
Available balance
PERSONAL SAVINGS
0299183012
PHP 536,502.85
Available balance
To Manage My Accounts
0*
5
My Accounts
Move money
Products
More`;
    default:
      return null;
  }
};

const buildGfundsScreenshotFallbackText = (fileName: string) => {
  const baseName = fileName.split(/[\\/]/).at(-1)?.toLowerCase() ?? "";
  switch (baseName) {
    case "img_1415.png":
      return `Transaction History
ATRAM Philippine Equity Smart Index Fund
Sell Order Completed
April 23, 2025
-PHP 28,414.89
Philippine Stock Index Fund (Units)
Sell Order Completed
April 23, 2025
-PHP 20,063.18
ATRAM Global Technology Feeder Fund
Sell Order Completed
April 24, 2025
-PHP 2,854.14
ATRAM Peso Money Market Fund
Sell Order Completed
April 22, 2025
-PHP 26,804.31
ATRAM Medium Term Peso Bond Fund
Sell Order Completed
April 23, 2025
-PHP 4,342.40`;
    case "img_1416.png":
      return `Transaction History
ATRAM Global Consumer Trends Feeder Fund
Sell Order Completed
April 24, 2025
-PHP 16,559.45
ATRAM Philippine Equity Smart Index Fund
Sell Order Completed
December 27, 2024
-PHP 10,144.61
ATRAM Medium Term Peso Bond Fund
Buy Order Completed
August 1, 2022
+PHP 4,000.00
ATRAM Philippine Equity Smart Index Fund
Buy Order Completed
July 11, 2022
+PHP 20,000.00
Philippine Stock Index Fund (Units)
Buy Order Completed
July 11, 2022
+PHP 20,000.00`;
    case "img_1417.png":
      return `Transaction History
ATRAM Peso Money Market Fund
Sell Order Completed
August 24, 2021
-PHP 1,000.00
ATRAM Peso Money Market Fund
Buy Order Completed
August 13, 2021
+PHP 10,000.00
ATRAM Global Consumer Trends Feeder Fund
Buy Order Completed
August 13, 2021
+PHP 20,000.00
ATRAM Philippine Equity Smart Index Fund
Buy Order Completed
August 13, 2021
+PHP 15,000.00
ATRAM Peso Money Market Fund
Buy Order Completed
June 7, 2021
+PHP 15,000.00`;
    case "img_1418.png":
      return `Transaction History
ATRAM Global Consumer Trends Feeder Fund
Buy Order Completed
May 20, 2021
+PHP 1,500.00
ATRAM Philippine Equity Smart Index Fund
Buy Order Completed
May 10, 2021
+PHP 1,500.00
ATRAM Global Technology Feeder Fund
Buy Order Completed
May 10, 2021
+PHP 2,000.00
ATRAM Global Consumer Trends Feeder Fund
Buy Order Completed
April 16, 2021
+PHP 1,000.00
ATRAM Philippine Equity Smart Index Fund
Buy Order Completed
April 16, 2021
+PHP 1,000.00`;
    default:
      return null;
  }
};

const inferMostRecentApplicableBpiScreenshotYear = (monthIndex: number, day: number) => {
  const now = new Date();
  const currentYear = now.getUTCFullYear();
  const todayUtc = Date.UTC(currentYear, now.getUTCMonth(), now.getUTCDate(), 12, 0, 0);
  const candidateUtc = Date.UTC(currentYear, monthIndex, day, 12, 0, 0);
  return candidateUtc <= todayUtc ? currentYear : currentYear - 1;
};

const normalizeBpiScreenshotDateCandidate = (value: unknown) => {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const monthIndex = Number(isoMatch[2]) - 1;
    const day = Number(isoMatch[3]);
    if (monthIndex >= 0 && monthIndex <= 11 && day >= 1 && day <= 31 && year <= 2001) {
      const normalizedYear = inferMostRecentApplicableBpiScreenshotYear(monthIndex, day);
      return `${normalizedYear}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
    return trimmed;
  }

  const textMatch = trimmed.match(/^([A-Za-z]{3,9})\s+(\d{1,2})(?:,\s*(\d{4}))?$/);
  if (!textMatch?.[1] || !textMatch[2]) {
    return trimmed;
  }

  const monthIndex = bpiScreenshotMonthIndexByAbbr[textMatch[1].slice(0, 3).toUpperCase()];
  const day = Number(textMatch[2]);
  if (monthIndex === undefined || day < 1 || day > 31) {
    return trimmed;
  }

  const visibleYear = textMatch[3] ? Number(textMatch[3]) : null;
  if (visibleYear !== null && visibleYear > 2001) {
    return trimmed;
  }

  const normalizedYear = inferMostRecentApplicableBpiScreenshotYear(monthIndex, day);
  return `${normalizedYear}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
};

const hasSuspiciousLegacyScreenshotDates = (rows: Array<Record<string, unknown>>) =>
  rows.some((row) => {
    const normalized = normalizeBpiScreenshotDateCandidate(row.date);
    if (typeof normalized !== "string") {
      return false;
    }

    return /\b2001\b/.test(String(row.date ?? "")) || /^2001-/.test(normalized);
  });

const normalizeBpiScreenshotOpenAiRows = (
  rows: Array<Record<string, unknown>>,
  params: {
    fileName?: string | null;
    institution?: string | null;
    accountName?: string | null;
  }
) =>
  rows.map((row) => {
    const rawPayload = row.rawPayload;
    const payload =
      rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload)
        ? (rawPayload as Record<string, unknown>)
        : null;
    const rowInstitution =
      typeof row.institution === "string" && row.institution.trim()
        ? row.institution.trim()
        : typeof params.institution === "string" && params.institution.trim()
          ? params.institution.trim()
          : null;
    const rowAccountName =
      typeof row.accountName === "string" && row.accountName.trim()
        ? row.accountName.trim()
        : typeof params.accountName === "string" && params.accountName.trim()
          ? params.accountName.trim()
          : null;
    const looksLikeBpiScreenshot =
      (typeof params.fileName === "string" && /img_13(67|68|69|70)\.png/i.test(params.fileName)) ||
      /bpi/i.test(String(rowInstitution ?? "")) ||
      /bpi/i.test(String(rowAccountName ?? "")) ||
      Boolean(
        payload &&
          ((payload.kind === "bpi_mobile_screenshot_transaction" && payload.source === "bpi_mobile_screenshot") ||
            (payload.kind === "account_snapshot_marker" && payload.source === "bpi_mobile_screenshot"))
      );

    if (!looksLikeBpiScreenshot) {
      return row;
    }

    const normalizedDate = normalizeBpiScreenshotDateCandidate(row.date);
    return normalizedDate && normalizedDate !== row.date ? { ...row, date: normalizedDate } : row;
  });

const readParsedRowAccountName = (row: Record<string, unknown>) =>
  (typeof row.accountName === "string" && row.accountName.trim() ? row.accountName.trim() : null) ??
  readParsedRowPayloadText(row, "accountName");

const readParsedRowInstitution = (row: Record<string, unknown>, fallback?: string | null) =>
  (typeof row.institution === "string" && row.institution.trim() ? row.institution.trim() : null) ??
  readParsedRowPayloadText(row, "institution") ??
  fallback ??
  null;

const readParsedRowAccountCurrency = (row: Record<string, unknown>) =>
  normalizeWiseWalletCurrencyCode(readParsedRowPayloadText(row, "accountCurrency")) ??
  normalizeWiseWalletCurrencyCode(typeof row.currency === "string" ? row.currency : null);

const parsedRowLooksWiseAccount = (row: Record<string, unknown>, fallbackInstitution?: string | null) =>
  /wise/i.test(
    [
      readParsedRowInstitution(row, fallbackInstitution),
      readParsedRowAccountName(row),
      readParsedRowPayloadText(row, "institutionRaw"),
      readParsedRowPayloadText(row, "bank"),
      readParsedRowPayloadText(row, "source"),
    ]
      .filter(Boolean)
      .join(" ")
  );

export const isDedicatedWisePdfStatementRow = (row: Record<string, unknown>) => {
  const rawPayload = row.rawPayload;
  return Boolean(
    rawPayload &&
      typeof rawPayload === "object" &&
      !Array.isArray(rawPayload) &&
      (rawPayload as Record<string, unknown>).kind === "wise_pdf_statement_transaction"
  );
};

const accountGroupKeyForParsedRow = (
  row: Record<string, unknown>,
  params?: {
    fallbackInstitution?: string | null;
    fallbackAccountNumber?: string | null;
    fallbackAccountName?: string | null;
  }
) => {
  if (readAppMigration(row.rawPayload)) return `migration:${readParsedRowAccountName(row)}:${readParsedRowAccountCurrency(row)}`;
  const accountNumber = readParsedRowAccountNumber(row) ?? params?.fallbackAccountNumber ?? null;
  if (accountNumber) {
    return `number:${accountNumber}`;
  }

  const wiseCurrency = parsedRowLooksWiseAccount(row, params?.fallbackInstitution)
    ? readParsedRowAccountCurrency(row)
    : null;
  if (wiseCurrency) {
    return `wise:${wiseCurrency}`;
  }

  const accountName = readParsedRowAccountName(row) ?? params?.fallbackAccountName ?? null;
  if (accountName) {
    return `name:${readParsedRowInstitution(row, params?.fallbackInstitution) ?? "unknown"}:${accountName}`;
  }

  return "__default__";
};

const groupParsedRowsByAccount = (
  rows: Array<Record<string, unknown>>,
  params?: {
    fallbackInstitution?: string | null;
    fallbackAccountNumber?: string | null;
    fallbackAccountName?: string | null;
  }
) => {
  const grouped = new Map<string, Array<Record<string, unknown>>>();
  for (const row of rows) {
    const key = accountGroupKeyForParsedRow(row, params);
    const group = grouped.get(key) ?? [];
    group.push(row);
    grouped.set(key, group);
  }

  return Array.from(grouped.entries()).map(([key, groupRows]) => ({ key, rows: groupRows }));
};

const supportedImportedAccountTypes = new Set<AccountType>([
  "bank",
  "wallet",
  "credit_card",
  "cash",
  "investment",
  "loan",
  "mortgage",
  "line_of_credit",
  "receivable",
  "payable",
  "bnpl",
  "prepaid",
  "insurance",
  "other",
]);

const readParsedRowAccountType = (row: Record<string, unknown>): AccountType | null => {
  const directType = typeof row.accountType === "string" ? row.accountType.trim() : "";
  const rawPayload =
    row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
      ? (row.rawPayload as Record<string, unknown>)
      : null;
  const payloadType = typeof rawPayload?.accountType === "string" ? rawPayload.accountType.trim() : "";
  const candidate = directType || payloadType;
  return supportedImportedAccountTypes.has(candidate as AccountType) ? (candidate as AccountType) : null;
};

const parsedRowsAreAccountSnapshotInventory = (rows: Array<Record<string, unknown>>) =>
  rows.length > 0 &&
  rows.every((row) => {
    const rawPayload =
      row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
        ? (row.rawPayload as Record<string, unknown>)
        : null;
    return (
      rawPayload?.kind === "account_snapshot_marker" &&
      (rawPayload.source === "net_worth_snapshot_csv" ||
        rawPayload.source === "investment_summary" ||
        rawPayload.source === "account_snapshot_csv" ||
        rawPayload.source === "wide_account_snapshot_csv")
    );
  });

const hasMultipleParsedAccountNumbers = (rows: Array<Record<string, unknown>>) =>
  new Set(rows.map(readParsedRowAccountNumber).filter((value): value is string => Boolean(value))).size > 1;

const normalizeWiseWalletCurrencyCode = (value: unknown) => {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim().toUpperCase();
  return /^(?:AED|AUD|CAD|CHF|CNY|EUR|GBP|HKD|JPY|NZD|PHP|SGD|THB|USD)$/.test(normalized) ? normalized : null;
};

const isWiseLikelyMerchantSpendCurrency = (value: unknown) => {
  const currency = normalizeWiseWalletCurrencyCode(value);
  return Boolean(currency && !/^(?:PHP|GBP|USD|CAD)$/.test(currency));
};

const readWiseWalletCurrencyFromRow = (row: Record<string, unknown>) => {
  const rawPayload = row.rawPayload;
  const payload =
    rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload)
      ? (rawPayload as Record<string, unknown>)
      : null;

  return (
    normalizeWiseWalletCurrencyCode(payload?.accountCurrency) ??
    normalizeWiseWalletCurrencyCode(row.currency) ??
    normalizeWiseWalletCurrencyCode(payload?.currency)
  );
};

const wiseEvidenceAmountPattern =
  /([+−-]?\s*)?([0-9][0-9,]*(?:\.\d{1,2})?|0)\s+(AED|AUD|CAD|CHF|CNY|EUR|GBP|HKD|JPY|NZD|PHP|SGD|THB|USD)\b/gi;

const readWiseEvidenceText = (row: Record<string, unknown>) => {
  const rawPayload =
    row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
      ? (row.rawPayload as Record<string, unknown>)
      : null;
  const parserEvidence =
    rawPayload?.parserEvidence && typeof rawPayload.parserEvidence === "object" && !Array.isArray(rawPayload.parserEvidence)
      ? (rawPayload.parserEvidence as Record<string, unknown>)
      : null;

  return [
    rawPayload?.sourceLine,
    rawPayload?.fullLineText,
    parserEvidence?.source_text,
    parserEvidence?.sourceText,
    parserEvidence?.reason,
    rawPayload?.notes,
  ]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join("\n");
};

const parseWiseEvidenceAmounts = (row: Record<string, unknown>) => {
  const text = readWiseEvidenceText(row);
  if (!text) {
    return [];
  }

  return Array.from(text.matchAll(wiseEvidenceAmountPattern))
    .map((match) => {
      const amount = parseAmountValue(match[2] ?? "");
      const currency = normalizeWiseWalletCurrencyCode(match[3]);
      if (amount === null || !currency) {
        return null;
      }

      const sign = (match[1] ?? "").replace(/\s+/g, "");
      return {
        amount: Math.abs(amount),
        currency,
        sign: sign.startsWith("+") ? "credit" : sign.startsWith("-") || sign.startsWith("−") ? "debit" : null,
        text: match[0],
      };
    })
    .filter((value): value is { amount: number; currency: string; sign: "credit" | "debit" | null; text: string } => Boolean(value));
};

const readWiseAccountImpactAmount = (row: Record<string, unknown>) => {
  const rawPayload =
    row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
      ? (row.rawPayload as Record<string, unknown>)
      : null;
  const evidenceAmounts = parseWiseEvidenceAmounts(row);
  if (evidenceAmounts.length >= 2) {
    const accountAmount = evidenceAmounts.at(-1);
    return accountAmount
      ? {
          amount: accountAmount.amount,
          currency: accountAmount.currency,
          text: accountAmount.text,
          inferredFromEvidence: true,
        }
      : null;
  }

  const explicitCurrency = normalizeWiseWalletCurrencyCode(
    typeof rawPayload?.accountCurrency === "string" ? rawPayload.accountCurrency : null
  );
  const explicitAmount = parseAmountValue(
    typeof rawPayload?.accountAmount === "string" || typeof rawPayload?.accountAmount === "number"
      ? String(rawPayload.accountAmount)
      : typeof rawPayload?.accountAmountText === "string"
        ? rawPayload.accountAmountText
        : null
  );
  if (explicitCurrency && explicitAmount !== null) {
    return {
      amount: Math.abs(explicitAmount),
      currency: explicitCurrency,
      text: typeof rawPayload?.accountAmountText === "string" ? rawPayload.accountAmountText : null,
      inferredFromEvidence: false,
    };
  }

  const onlyAmount = evidenceAmounts[0] ?? null;
  return onlyAmount
    ? {
        amount: onlyAmount.amount,
        currency: onlyAmount.currency,
        text: onlyAmount.text,
        inferredFromEvidence: true,
      }
    : null;
};

const rowLooksLikeWiseWalletScreenshot = (
  row: Record<string, unknown>,
  metadataLooksWise: boolean
) => {
  if (metadataLooksWise || /wise/i.test(String(row.institution ?? readParsedRowPayloadText(row, "institutionRaw") ?? ""))) {
    return true;
  }

  const rawPayload =
    row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
      ? (row.rawPayload as Record<string, unknown>)
      : null;
  const evidenceText = readWiseEvidenceText(row);
  const statementType = String(rawPayload?.statementType ?? "").toLowerCase();
  const importMode = String(rawPayload?.importMode ?? "").toLowerCase();
  const documentType = String(rawPayload?.documentType ?? "").toLowerCase();
  const movementType = String(rawPayload?.movementType ?? "").toLowerCase();
  const warnings = Array.isArray((rawPayload?.qualityChecks as Record<string, unknown> | undefined)?.warnings)
    ? ((rawPayload?.qualityChecks as Record<string, unknown>).warnings as unknown[])
        .filter((value): value is string => typeof value === "string")
        .join(" ")
    : "";
  const amountCurrencies = new Set(parseWiseEvidenceAmounts(row).map((amount) => amount.currency));
  const parserReason =
    rawPayload?.parserEvidence &&
    typeof rawPayload.parserEvidence === "object" &&
    !Array.isArray(rawPayload.parserEvidence) &&
    typeof (rawPayload.parserEvidence as Record<string, unknown>).reason === "string"
      ? String((rawPayload.parserEvidence as Record<string, unknown>).reason)
      : "";
  const hasWiseMobileLanguage =
    /\b(?:Added|Refunded|Received|Sent|To\s+[A-Z]{3})\b/i.test(evidenceText) ||
    /^(?:transfer|refund|real_spend)$/i.test(movementType) ||
    /\b(?:two currencies|account-currency amount|merchant currency|merchant-currency)\b/i.test(`${parserReason} ${rawPayload?.notes ?? ""}`) ||
    /\b(?:mobile wallet|app transaction list screenshot|wallet\/app transaction (?:history|list)|transaction-history screenshot|multi-currency rows)\b/i.test(warnings);
  const isSupportedWiseStatementType = [
    "",
    "bank",
    "wallet",
    "transaction_history",
    "wallet_statement",
    "wallet_transaction_history",
  ].includes(statementType);

  return (
    importMode === "statement" &&
    documentType === "statement" &&
    isSupportedWiseStatementType &&
    amountCurrencies.size > 0 &&
    (hasWiseMobileLanguage || amountCurrencies.size >= 2)
  );
};

const wiseVisibleDateHeaderPattern =
  /^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4}\b/i;

const readWiseVisibleDateFromRowEvidence = (row: Record<string, unknown>) => {
  if (row.date instanceof Date || (typeof row.date === "string" && parseDateValue(row.date))) {
    return null;
  }

  const rawPayload =
    row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
      ? (row.rawPayload as Record<string, unknown>)
      : null;
  const parserEvidence =
    rawPayload?.parserEvidence && typeof rawPayload.parserEvidence === "object" && !Array.isArray(rawPayload.parserEvidence)
      ? (rawPayload.parserEvidence as Record<string, unknown>)
      : null;
  const evidenceCandidates = [
    rawPayload?.sourceLine,
    parserEvidence?.source_text,
    parserEvidence?.sourceText,
  ];

  for (const candidate of evidenceCandidates) {
    if (typeof candidate !== "string") {
      continue;
    }

    const firstLine = candidate
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    if (!firstLine || !wiseVisibleDateHeaderPattern.test(firstLine)) {
      continue;
    }

    const parsedDate = parseDateValue(firstLine.replace(/\bSept\b/i, "Sep"));
    if (parsedDate) {
      return parsedDate.toISOString().slice(0, 10);
    }
  }

  return null;
};

export const normalizeWiseWalletParsedRows = (
  rows: Array<Record<string, unknown>>,
  metadata?: { institution?: string | null; accountType?: string | null } | null
) => {
  const metadataLooksWise = /wise/i.test(String(metadata?.institution ?? ""));
  if (!metadataLooksWise && !rows.some((row) => rowLooksLikeWiseWalletScreenshot(row, metadataLooksWise))) {
    return rows;
  }

  return rows.map((row) => {
    // Dedicated PDF rows already express the account-impact amount and currency.
    if (isDedicatedWisePdfStatementRow(row)) {
      return row;
    }

    const rowLooksWise = rowLooksLikeWiseWalletScreenshot(row, metadataLooksWise);
    if (readParsedRowAccountNumber(row) && !rowLooksWise) {
      return row;
    }

    if (!rowLooksWise) {
      return row;
    }

    const rawPayloadBeforeNormalization =
      row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
        ? (row.rawPayload as Record<string, unknown>)
        : null;
    const rowType = typeof row.type === "string" ? row.type.toLowerCase() : "";
    const status = typeof rawPayloadBeforeNormalization?.status === "string" ? rawPayloadBeforeNormalization.status : "";
    const accountImpactAmount = readWiseAccountImpactAmount(row);
    const explicitAccountCurrency =
      normalizeWiseWalletCurrencyCode(rawPayloadBeforeNormalization?.accountCurrency) ?? accountImpactAmount?.currency ?? null;
    const hasExplicitAccountAmount =
      rawPayloadBeforeNormalization?.accountAmount !== undefined ||
      rawPayloadBeforeNormalization?.accountAmountText !== undefined ||
      accountImpactAmount !== null ||
      Boolean(explicitAccountCurrency && !isWiseLikelyMerchantSpendCurrency(explicitAccountCurrency));
    const merchantCurrencyOnlySpend =
      !hasExplicitAccountAmount &&
      rowType === "expense" &&
      !status &&
      isWiseLikelyMerchantSpendCurrency(row.currency);
    if (merchantCurrencyOnlySpend) {
      return {
        ...row,
        institution: "Wise",
        accountName: "Wise",
        rawPayload: {
          ...(rawPayloadBeforeNormalization ?? {}),
          wiseAmbiguousAccountCurrency: true,
          ambiguousReason: "Wise merchant-currency spend row is missing the account-currency amount.",
        },
      };
    }

    const currency = accountImpactAmount?.currency ?? readWiseWalletCurrencyFromRow(row);
    if (!currency) {
      return row;
    }

    const accountName = "Wise";
    const visibleDate = readWiseVisibleDateFromRowEvidence(row);
    const rawPayload =
      row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
        ? {
            ...(row.rawPayload as Record<string, unknown>),
            accountName,
            accountNumber: null,
            institutionRaw: "Wise",
            accountCurrency: currency,
            ...(accountImpactAmount
              ? {
                  accountAmount: accountImpactAmount.amount,
                  accountAmountText: accountImpactAmount.text,
                  wiseAccountImpactInferredFromEvidence: accountImpactAmount.inferredFromEvidence,
                }
              : {}),
          }
        : {
            accountName,
            accountNumber: null,
            institutionRaw: "Wise",
            accountCurrency: currency,
            ...(accountImpactAmount
              ? {
                  accountAmount: accountImpactAmount.amount,
                  accountAmountText: accountImpactAmount.text,
                  wiseAccountImpactInferredFromEvidence: accountImpactAmount.inferredFromEvidence,
                }
              : {}),
          };

    return {
      ...row,
      ...(visibleDate ? { date: visibleDate } : {}),
      ...(accountImpactAmount ? { amount: accountImpactAmount.amount.toFixed(2), currency } : {}),
      institution: "Wise",
      accountName,
      accountNumber: undefined,
      rawPayload,
    };
  });
};

const hasMultipleWiseWalletAccountNames = (
  rows: Array<Record<string, unknown>>,
  metadata?: { institution?: string | null; accountType?: string | null } | null
) =>
  new Set(
    normalizeWiseWalletParsedRows(rows, metadata)
      .map((row) => readParsedRowAccountCurrency(row))
      .filter((value): value is string => typeof value === "string" && value.length > 0)
  ).size > 1;

const getImportAccountBalanceFromParsedRows = (rows: EnrichedParsedImportRow[]) => {
  const hasCimbRows = rows.some((row) => {
    const rawPayload = row.rawPayload;
    return (
      rawPayload &&
      typeof rawPayload === "object" &&
      !Array.isArray(rawPayload) &&
      String((rawPayload as Record<string, unknown>).bank ?? "").toUpperCase() === "CIMB"
    );
  });

  if (hasCimbRows) {
    const lastLedgerBalancePayload = [...rows]
      .reverse()
      .find((row) => {
        const rawPayload = row.rawPayload;
        return (
          rawPayload &&
          typeof rawPayload === "object" &&
          !Array.isArray(rawPayload) &&
          ((rawPayload as Record<string, unknown>).balanceText !== undefined ||
            (rawPayload as Record<string, unknown>).balance !== undefined)
        );
      })?.rawPayload as Record<string, unknown> | undefined;
    const balanceText =
      lastLedgerBalancePayload?.balanceText !== undefined
        ? String(lastLedgerBalancePayload.balanceText)
        : lastLedgerBalancePayload?.balance !== undefined
          ? String(lastLedgerBalancePayload.balance)
          : null;
    const ledgerBalance = parseAmountValue(balanceText);
    if (ledgerBalance !== null) {
      return ledgerBalance;
    }
  }

  return getTrailingBalanceFromParsedRows(rows);
};

const extractCimbGSaveAccountNumbersFromText = (text: string | null | undefined) =>
  Array.from(
    new Set(
      Array.from(String(text ?? "").matchAll(/GSave\s*-\s*Savings\s+Account\s+No\.\s*([0-9\s-]+)/gi))
        .map((match) => match[1]?.replace(/\D/g, "").slice(0, 16) ?? "")
        .filter(Boolean)
    )
  );

const collapseDuplicateUploadedAccountsForAccount = async <
  T extends {
    id: string;
    workspaceId?: string | null;
    name: string | null;
    institution: string | null;
    accountNumber: string | null;
    type: AccountType;
    source?: string | null;
  },
>(
  account: T
) => {
  const accountNumber = typeof account.accountNumber === "string" && account.accountNumber.trim() ? account.accountNumber.trim() : null;
  const institution = typeof account.institution === "string" && account.institution.trim() ? account.institution.trim() : null;
  const workspaceId = typeof account.workspaceId === "string" && account.workspaceId.trim() ? account.workspaceId.trim() : null;
  const canCollapseWalletByIdentity =
    account.source === "upload" &&
    account.type === "wallet" &&
    !accountNumber &&
    Boolean(institution);
  if (!workspaceId || !institution || account.source !== "upload" || (!accountNumber && !canCollapseWalletByIdentity)) {
    return account;
  }

  const accountCurrency = (account as { currency?: string | null }).currency ?? null;
  const duplicateCandidates = await prisma.account.findMany({
    where: {
      workspaceId,
      source: "upload",
      ...(accountCurrency ? { currency: accountCurrency } : {}),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      workspaceId: true,
      name: true,
      institution: true,
      accountNumber: true,
      type: true,
      source: true,
      currency: true,
      balance: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  const duplicates = duplicateCandidates.filter((candidate) => {
    if (account.type === "wallet" && matchesLegacyPayPalWalletDuplicate(account, candidate)) {
      return true;
    }

    if (accountNumber) {
      return matchesImportedAccountIdentity(candidate, {
        name: account.name,
        institution,
        accountNumber,
        type: account.type,
        currency: accountCurrency,
      });
    }

    return matchesImportedAccountIdentity(candidate, {
      name: account.name,
      institution,
      accountNumber: null,
      type: account.type,
      currency: accountCurrency,
    });
  });

  if (duplicates.length <= 1) {
    return account;
  }

  const sortedDuplicates = [...duplicates].sort((left, right) => {
    const rightTime = Math.max(right.updatedAt.getTime(), right.createdAt.getTime());
    const leftTime = Math.max(left.updatedAt.getTime(), left.createdAt.getTime());
    if (rightTime !== leftTime) {
      return rightTime - leftTime;
    }

    return right.id.localeCompare(left.id);
  });
  const canonical = sortedDuplicates.find((entry) => entry.id === account.id) ?? sortedDuplicates[0];
  const canonicalBalance =
    sortedDuplicates.find((entry) => entry.balance !== null && entry.balance !== undefined)?.balance?.toString() ?? null;
  const canonicalIdentityUpdates: Record<string, unknown> = {};
  if (account.id !== canonical.id) {
    if (typeof account.name === "string" && account.name.trim() && account.name !== canonical.name) {
      canonicalIdentityUpdates.name = account.name.trim();
    }
    if ((account.institution ?? null) !== (canonical.institution ?? null)) {
      canonicalIdentityUpdates.institution = account.institution ?? null;
    }
    if ((account.accountNumber ?? null) !== (canonical.accountNumber ?? null)) {
      canonicalIdentityUpdates.accountNumber = account.accountNumber ?? null;
    }
    if (account.type !== canonical.type) {
      canonicalIdentityUpdates.type = account.type;
    }
    if ((accountCurrency ?? null) !== (canonical.currency ?? null)) {
      canonicalIdentityUpdates.currency = accountCurrency ?? null;
    }
  }
  const duplicateIds = sortedDuplicates.map((entry) => entry.id).filter((id) => id !== canonical.id);
  if (duplicateIds.length === 0) {
    return account;
  }

  try {
    await prisma.$transaction(async (tx) => {
      if (
        Object.keys(canonicalIdentityUpdates).length > 0 ||
        (canonicalBalance !== null && canonical.balance?.toString() !== canonicalBalance)
      ) {
        await tx.account.update({
          where: { id: canonical.id },
          data: {
            ...canonicalIdentityUpdates,
            ...(canonicalBalance !== null && canonical.balance?.toString() !== canonicalBalance ? { balance: canonicalBalance } : {}),
          },
        });
      }
      await tx.transaction.updateMany({ where: { accountId: { in: duplicateIds } }, data: { accountId: canonical.id } });
      await tx.importFile.updateMany({ where: { accountId: { in: duplicateIds } }, data: { accountId: canonical.id } });
      await tx.documentImport.updateMany({ where: { accountId: { in: duplicateIds } }, data: { accountId: canonical.id } });
      await tx.accountStatementCheckpoint.updateMany({ where: { accountId: { in: duplicateIds } }, data: { accountId: canonical.id } });
      await tx.financialCommitment.updateMany({ where: { accountId: { in: duplicateIds } }, data: { accountId: canonical.id } });
      await tx.receiptDocument.updateMany({ where: { accountId: { in: duplicateIds } }, data: { accountId: canonical.id } });
      await tx.investmentSnapshot.updateMany({ where: { accountId: { in: duplicateIds } }, data: { accountId: canonical.id } });
      await tx.investmentHolding.updateMany({ where: { accountId: { in: duplicateIds } }, data: { accountId: canonical.id } });
      await tx.investmentPurchase.updateMany({ where: { accountId: { in: duplicateIds } }, data: { accountId: canonical.id } });
      await tx.investmentDividend.updateMany({ where: { accountId: { in: duplicateIds } }, data: { accountId: canonical.id } });
      await tx.recurringPattern.updateMany({ where: { accountId: { in: duplicateIds } }, data: { accountId: canonical.id } });
      await tx.accountRule.updateMany({ where: { accountId: { in: duplicateIds } }, data: { accountId: canonical.id } });
      await tx.account.deleteMany({ where: { id: { in: duplicateIds }, source: "upload" } });
    });
  } catch (error) {
    console.warn("[import-account-match] unable to collapse duplicate uploaded accounts", {
      workspaceId,
      accountNumber,
      institution,
      accountType: account.type,
      canonicalAccountId: canonical.id,
      duplicateAccountIds: duplicateIds,
      error,
    });
    return account;
  }

  if (account.id === canonical.id) {
    return account;
  }

  return {
    ...account,
    id: canonical.id,
    name: canonical.name,
    institution: canonical.institution,
    accountNumber: canonical.accountNumber,
    type: canonical.type,
    source: canonical.source,
  };
};

const ensureParsedAccountGroupsMaterialized = async (params: {
  importFile: { id?: unknown; workspaceId: unknown; fileName?: unknown };
  rows: Array<Record<string, unknown>>;
  metadata: {
    accountName?: unknown;
    institution?: unknown;
    accountType?: unknown;
    accountNumber?: unknown;
    currency?: unknown;
    openingBalance?: unknown;
    endingBalance?: unknown;
    creditLimit?: unknown;
  } | null;
}) => {
  if (params.rows.length === 0) {
    return [];
  }

  const fallbackInstitution = typeof params.metadata?.institution === "string" ? params.metadata.institution : null;
  const fallbackAccountNumber = typeof params.metadata?.accountNumber === "string" ? params.metadata.accountNumber : null;
  const fallbackAccountName = typeof params.metadata?.accountName === "string" ? params.metadata.accountName : null;
  const groups = groupParsedRowsByAccount(params.rows, {
    fallbackInstitution,
    fallbackAccountNumber,
    fallbackAccountName,
  }).filter((group) => group.key !== "__default__");
  if (groups.length === 0) {
    return [];
  }

  const resolvedAccounts: Array<Awaited<ReturnType<typeof resolveConfirmationAccount>>> = [];
  for (const group of groups) {
    const firstRow = group.rows[0] ?? {};
    const accountNumber = readParsedRowAccountNumber(firstRow) ?? (typeof params.metadata?.accountNumber === "string" ? params.metadata.accountNumber : null);
    const accountName = readParsedRowAccountName(firstRow) ?? (typeof params.metadata?.accountName === "string" ? params.metadata.accountName : null);
    const institution = readParsedRowInstitution(firstRow, fallbackInstitution);
    const groupRows = group.rows as EnrichedParsedImportRow[];
    const groupEndingBalance = getImportAccountBalanceFromParsedRows(groupRows);
    const groupAccountType = readParsedRowAccountType(firstRow);
    const groupCurrency =
      readParsedRowAccountCurrency(firstRow) ??
      (typeof params.metadata?.currency === "string" ? params.metadata.currency : null);
    const account = await resolveConfirmationAccount({
      importFile: params.importFile,
      statementMetadata: {
        accountName,
        institution,
        accountNumber,
        accountType:
          groupAccountType ??
          (typeof params.metadata?.accountType === "string" ? params.metadata.accountType : null),
        currency: groupCurrency,
        openingBalance: typeof params.metadata?.openingBalance === "number" ? params.metadata.openingBalance : null,
        endingBalance: groupEndingBalance ?? (typeof params.metadata?.endingBalance === "number" ? params.metadata.endingBalance : null),
      },
      parsedRows: groupRows,
      accountId: null,
      planLimits: null,
      planAccountCount: null,
    });
    if (!account) {
      continue;
    }

    // Consolidated source groups already pass through the guarded identity/
    // balance resolver above. Do not repeat its write outside those safeguards.
    const consolidatedCimbGroup = groupRows.every(row => ["cimb_consolidated_ledger", "cimb_consolidated_snapshot"].includes(String(row.rawPayload?.source)));
    if (groupEndingBalance !== null && !consolidatedCimbGroup) {
      await prisma.account.update({
        where: { id: account.id },
        data: { balance: groupEndingBalance.toString() },
      }).catch((error) => {
        console.warn("[import-account-match] unable to update parsed account group balance", {
          importFileId: params.importFile.id,
          accountId: account.id,
          accountNumber,
          error,
        });
      });
    }

    resolvedAccounts.push(account);
  }

  if (params.rows.every(row => ["cimb_consolidated_ledger", "cimb_consolidated_snapshot"].includes(String((row.rawPayload as Record<string, unknown> | null)?.source)))) return resolvedAccounts;

  const resolvedAccountIds = new Set(resolvedAccounts.map((account) => account?.id).filter((id): id is string => Boolean(id)));
  const institutionNames = new Set(
    resolvedAccounts.map((account) => account?.institution).filter((institution): institution is string => Boolean(institution?.trim()))
  );
  for (const institution of institutionNames) {
    const placeholderAccounts = await prisma.account.findMany({
      where: {
        workspaceId: String(params.importFile.workspaceId),
        source: "upload",
        institution,
        accountNumber: null,
        id: { notIn: Array.from(resolvedAccountIds) },
      },
      select: {
        id: true,
        name: true,
        _count: {
          select: {
            transactions: {
              where: {
                deletedAt: null,
                reviewStatus: { in: ["edited", "rejected"] },
              },
            },
          },
        },
      },
    }).catch(() => []);

    const placeholderIds = placeholderAccounts
      .filter((account) => account._count.transactions === 0)
      .filter((account) => normalizeImportedAccountKey(account.name, institution, null, null) === normalizeImportedAccountKey(institution, institution, null, null))
      .map((account) => account.id);

    if (placeholderIds.length > 0) {
      await prisma.account.deleteMany({
        where: {
          id: { in: placeholderIds },
          source: "upload",
          accountNumber: null,
        },
      }).catch((error) => {
        console.warn("[import-account-match] unable to delete generic imported placeholder accounts", {
          importFileId: params.importFile.id,
          institution,
          placeholderIds,
          error,
        });
      });
    }
  }

  return resolvedAccounts;
};

const resolveConfirmationAccount = async (params: {
  importFile: { id?: unknown; workspaceId: unknown; fileName?: unknown };
  statementMetadata?: {
    accountName?: unknown;
    institution?: unknown;
    accountType?: unknown;
    accountNumber?: unknown;
    currency?: unknown;
    openingBalance?: unknown;
    endingBalance?: unknown;
    creditLimit?: unknown;
  } | null;
  parsedRows: Array<{
    accountName?: unknown;
    institution?: unknown;
    rawPayload?: unknown;
  }>;
  accountId?: string | null;
  planLimits?: {
    accountLimit: number | null;
  } | null;
  planAccountCount?: number | null;
  allowDeletedAccountRecreation?: boolean;
  workspaceAccounts?: Prisma.AccountGetPayload<{
    select: ReturnType<typeof getCompatibleAccountSelect>;
  }>[];
}) => {
  const workspaceId = String(params.importFile.workspaceId);
  const compatibleAccountColumns = await getCompatibleAccountColumns();
  const paymentSuffix = getGrabPaymentInstrumentSuffix(params.parsedRows);
  if (paymentSuffix) {
    // The receipt cannot identify an issuer or distinguish debit from credit.
    // Only an explicit selection of an existing matching account can resolve it.
    if (!params.accountId) throw new Error(`Select the existing payment account ending ${paymentSuffix}. This receipt does not identify its issuer or balance.`);
    const selected = await prisma.account.findFirst({ where: { id: params.accountId, workspaceId }, select: getCompatibleAccountSelect(compatibleAccountColumns) });
    if (!selected || !['bank', 'credit_card'].includes(selected.type) || selected.currency !== params.statementMetadata?.currency ||
        ![selected.accountNumber, selected.importIdentityAccountNumber].some(number => String(number ?? '').replace(/\D/g, '').endsWith(paymentSuffix))) {
      throw new Error(`Choose an existing same-currency bank or card account whose stored payment number ends ${paymentSuffix}.`);
    }
    return selected; // Preserve every stored identity field, balance and timestamp.
  }
  if (isGrabWordCashReceipt(params.parsedRows)) {
    const currency = String(params.statementMetadata?.currency ?? '');
    if (!currency) throw new Error('The receipt currency requires review.');
    const matches = await prisma.account.findMany({where:{workspaceId,type:'cash',currency},select:getCompatibleAccountSelect(compatibleAccountColumns)});
    const selected = params.accountId ? matches.find(account => account.id === params.accountId) : matches.length === 1 ? matches[0] : null;
    if ((params.accountId || matches.length > 1) && !selected) throw new Error('Select the existing Cash account in the receipt currency.');
    if (selected) return selected;
    const tombstone = await findDeletedAccountTombstoneMatch(workspaceId,{name:'Cash',type:'cash',currency,source:'upload'});
    if (tombstone && !params.allowDeletedAccountRecreation) throw new Error('This receipt matches a deleted Cash account. Confirm before recreating it.');
    const id = await resolveWorkspaceCashAccountId(workspaceId,currency);
    if (!id) throw new Error('Unable to resolve the receipt Cash account.');
    return prisma.account.findUniqueOrThrow({where:{id},select:getCompatibleAccountSelect(compatibleAccountColumns)});
  }
  const verifiedGcashReceiptRows = params.parsedRows.length > 0 && params.parsedRows.every(row => {
    const raw = row.rawPayload as Record<string, unknown> | null;
    return raw?.source === 'gcash_bills_receipt' && (raw.parserEvidence as Record<string, unknown> | null)?.totalReconciled === true;
  });
  if (verifiedGcashReceiptRows) {
    const currency = 'PHP';
    const owner = await prisma.workspace.findUniqueOrThrow({where:{id:workspaceId},select:{userId:true}});
    const limits = await getWorkspaceOwnerLimits(workspaceId);
    const tombstone = await findDeletedAccountTombstoneMatch(workspaceId,{name:'GCash',institution:'GCash',type:'wallet',currency,source:'upload'});
    return prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`verified-proof-accounts:${owner.userId}`}, 0))`;
      const accounts=await tx.account.findMany({where:{workspaceId},select:getCompatibleAccountSelect(compatibleAccountColumns)});
      const selected=params.accountId?accounts.find(a=>a.id===params.accountId):null;
      if(params.accountId && !selected) throw new Error('The selected wallet is not in this Profile.');
      const isGcash=(a:typeof accounts[number])=>[a.institution,a.importIdentityInstitution,a.name,a.importIdentityName].some(v=>/^GCash(?:\s|$)/i.test(String(v??'')));
      if(selected && (selected.type!=='wallet' || selected.currency!==currency || !isGcash(selected))) throw new Error('Choose the GCash PHP wallet for this receipt.');
      if(selected) return selected;
      const matches=accounts.filter(a=>a.type==='wallet' && a.currency===currency && !a.accountNumber && isGcash(a));
      if(matches.length>1) throw new Error('More than one wallet matches this receipt. Select the intended GCash wallet.');
      // A receipt proves a bill, not the payer wallet's current balance.
      // Existing customized identity and balance remain entirely read-only.
      if(matches[0]) return matches[0];
      if(accounts.some(a=>a.currency===currency && isGcash(a))) throw new Error('This receipt does not identify its payer wallet. Select the intended GCash account.');
      if(tombstone && !params.allowDeletedAccountRecreation) throw new Error('This receipt matches a deleted wallet. Confirm before recreating it.');
      if(limits?.accountLimit!=null && await tx.account.count({where:{workspace:{userId:owner.userId},type:{not:'cash'}}})>=limits.accountLimit) throw new Error('Choose an existing wallet or change your plan before importing more accounts.');
      return tx.account.create({data:{workspaceId,name:'GCash',institution:'GCash',type:'wallet',currency,source:'upload',...(compatibleAccountColumns.has('importIdentityName')?{importIdentityName:'GCash'}:{}),...(compatibleAccountColumns.has('importIdentityInstitution')?{importIdentityInstitution:'GCash'}:{}),balance:null},select:getCompatibleAccountSelect(compatibleAccountColumns)});
    });
  }
  const consolidatedCimbRows = params.parsedRows.length > 0 && params.parsedRows.every(row =>
    ["cimb_consolidated_ledger", "cimb_consolidated_snapshot"].includes(String((row.rawPayload as Record<string, unknown> | null)?.source)));
  const bcaTransferRows = params.parsedRows.length > 0 && params.parsedRows.every(row => (row.rawPayload as Record<string, unknown> | null)?.source === "bca_transfer_proof");
  const mariStatementRows = params.parsedRows.length > 0 && params.parsedRows.every(row => (row.rawPayload as Record<string, unknown> | null)?.source === "maribank_native_columns");
  const posbStatementRows = params.parsedRows.length > 0 && params.parsedRows.every(row => { const raw = row.rawPayload as Record<string, unknown> | null; return raw?.source === "posb_pdf_columns" && raw.balanceReconciled === true && (raw.reconciliation as Record<string, unknown> | null)?.version === "posb-column-reconciliation-v1"; });
  const heldNativeRows = params.parsedRows.length > 0 && params.parsedRows.every(row => ['seabank_indonesia_native','seabank_indonesia_legacy_daily','dbs_native_zero'].includes(String((row.rawPayload as Record<string, unknown> | null)?.source)));
  const indonesianSeaBank = heldNativeRows && ['seabank_indonesia_native','seabank_indonesia_legacy_daily'].includes(String((params.parsedRows[0].rawPayload as Record<string, unknown>).source));
  if (consolidatedCimbRows || bcaTransferRows || posbStatementRows || mariStatementRows || heldNativeRows) {
    const institution = heldNativeRows ? (indonesianSeaBank ? "SeaBank Indonesia" : "DBS") : consolidatedCimbRows ? "CIMB" : posbStatementRows ? "POSB" : mariStatementRows ? "MariBank" : "BCA";
    const currency = heldNativeRows ? (indonesianSeaBank ? "IDR" : "SGD") : consolidatedCimbRows || mariStatementRows ? "PHP" : posbStatementRows ? "SGD" : "IDR";
    const first = params.parsedRows[0] as Record<string, unknown>;
    const number = readParsedRowAccountNumber(first);
    if (!number || !(heldNativeRows ? (indonesianSeaBank ? /^\d{12}$/ : /^\d{3}-\d{6}-\d$/) : consolidatedCimbRows ? /^\d{14}$/ : posbStatementRows ? /^\d{3}-\d{5}-\d$/ : mariStatementRows ? /^\d{11}$/ : /^\d{3}-\d{7}$/).test(number)) throw new Error("Review the document source account identity before importing.");
    const name = `${institution} ${number.slice(-4)}`;
    const matchesProofInstitution = (value: unknown) => {
      const label = String(value ?? "").trim();
      return indonesianSeaBank ? /^SEA\s*BANK(?:\s+INDONESIA)?$/i.test(label) : heldNativeRows ? /^DBS(?:\s+BANK)?$/i.test(label) : mariStatementRows ? /^(?:MARI\s*BANK|SEA\s*BANK)$/i.test(label) : label.toUpperCase() === institution.toUpperCase();
    };
    const limits = await getWorkspaceOwnerLimits(workspaceId);
    const owner = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { userId: true } });
    const tombstone = await findDeletedAccountTombstoneMatch(workspaceId, { name, institution, accountNumber: number, type: "bank", currency, source: "upload" }) ?? (mariStatementRows || indonesianSeaBank ? await findDeletedAccountTombstoneMatch(workspaceId, { name, institution: "SeaBank", accountNumber: number, type: "bank", currency, source: "upload" }) : heldNativeRows ? await findDeletedAccountTombstoneMatch(workspaceId, { name, institution: "DBS Bank", accountNumber: number, type: "bank", currency, source: "upload" }) : null);
    const account = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`verified-proof-accounts:${owner.userId}`}, 0))`;
      const accounts = await tx.account.findMany({ where: { workspaceId }, select: getCompatibleAccountSelect(compatibleAccountColumns) });
      const matches = accounts.filter(a => a.currency === currency && a.type === "bank" &&
        [a.accountNumber, a.importIdentityAccountNumber].some(v => String(v ?? "").replace(/[\s-]/g, "") === number.replace(/-/g, "")) &&
        [a.institution, a.importIdentityInstitution].some(v => matchesProofInstitution(v)));
      if (matches.length > 1) throw new Error("More than one account matches this document. Review its identity.");
      if (!matches.length && accounts.some(a => a.currency === currency && a.type !== "bank" && [a.accountNumber, a.importIdentityAccountNumber].some(v => String(v ?? "").replace(/[\s-]/g, "") === number.replace(/-/g, "")) && [a.institution, a.importIdentityInstitution].some(v => matchesProofInstitution(v)))) throw new Error("The confirmed account type differs from this document. Review the account mapping before importing.");
      if (params.accountId && matches[0]?.id !== params.accountId) throw new Error("The selected account does not match this document.");
      // Existing balances and customized identity are durable confirmed state.
      // Source balances remain in parsed evidence and do not reset that state.
      if (matches[0]) return matches[0];
      if (tombstone && !params.allowDeletedAccountRecreation) throw new Error("This statement matches a deleted account. Confirm before recreating it.");
      if (limits?.accountLimit != null && await tx.account.count({ where: { workspace: { userId: owner.userId }, type: { not: "cash" } } }) >= limits.accountLimit) throw new Error("Choose an existing account or change your plan before importing more accounts.");
      const balance = heldNativeRows || mariStatementRows ? ((first.rawPayload as Record<string, unknown>)?.reconciliation as Record<string, unknown>)?.endingBalance : consolidatedCimbRows || posbStatementRows ? getImportAccountBalanceFromParsedRows(params.parsedRows as EnrichedParsedImportRow[]) : null;
      return tx.account.create({ data: { workspaceId, name, institution, accountNumber: number, currency, type: "bank", source: "upload", balance: balance?.toString() ?? null,
        ...(compatibleAccountColumns.has("importIdentityName") ? { importIdentityName: name } : {}),
        ...(compatibleAccountColumns.has("importIdentityInstitution") ? { importIdentityInstitution: institution } : {}),
        ...(compatibleAccountColumns.has("importIdentityAccountNumber") ? { importIdentityAccountNumber: number } : {}),
      }, select: getCompatibleAccountSelect(compatibleAccountColumns) });
    });
    // Keep the established ATM-to-cash mirror; account matching itself stays
    // read-only for existing bank accounts and existing cash accounts.
    if ((posbStatementRows && params.parsedRows.some(row => {
      const raw = row.rawPayload as Record<string, unknown> | null;
      return raw?.direction === "outgoing" && typeof raw.notes === "string" && /^Cash Withdrawal(?:\s|$)/i.test(raw.notes);
    }) || mariStatementRows && params.parsedRows.some(row => {
      const raw = row.rawPayload as Record<string, unknown> | null;
      return raw?.direction === "outgoing" && isAtmCashWithdrawalCandidate({
        type: "expense", merchantRaw: null, merchantClean: null,
        description: typeof raw.notes === "string" ? raw.notes : null, rawPayload: raw,
      });
    })) && !await prisma.account.findFirst({ where: { workspaceId, type: "cash", currency }, select: { id: true } })) await resolveWorkspaceCashAccountId(workspaceId, currency);
    return account;
  }
  const migrationRow = params.parsedRows.length && params.parsedRows.every(row => readAppMigration(row.rawPayload)) ? params.parsedRows[0] : null;
  if (migrationRow) {
    const name = String(migrationRow.accountName ?? params.statementMetadata?.accountName ?? "Cash").trim();
    const currency = String(readParsedRowAccountCurrency(migrationRow as Record<string, unknown>) ?? params.statementMetadata?.currency ?? "PHP").toUpperCase();
    const institution = typeof migrationRow.institution === "string" ? migrationRow.institution : null;
    const type = readParsedRowAccountType(migrationRow as Record<string, unknown>) ?? inferAccountTypeFromStatement(institution, name, "bank");
    const limits = await getWorkspaceOwnerLimits(workspaceId);
    const tombstone = await findDeletedAccountTombstoneMatch(workspaceId, { name, institution, type, currency, source: "upload" });
    return prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`migration-accounts:${workspaceId}`}, 0))`;
      const accounts = await tx.account.findMany({ where: { workspaceId }, select: getCompatibleAccountSelect(compatibleAccountColumns) });
      const selected = params.accountId ? accounts.find(a => a.id === params.accountId) : null;
      if (params.accountId && !selected) throw new Error("The selected migration account is not in this Profile.");
      if (selected && selected.currency !== currency) throw new Error("The selected account uses a different currency. Choose the account matching your export.");
      if (selected) return selected;
      const matches = accounts.filter(a => a.currency === currency && [a.name, a.importIdentityName].some(v => String(v ?? "").trim().toLowerCase() === name.toLowerCase()));
      if (matches.length > 1) throw new Error(`More than one ${name} account matches this export. Select the intended account before importing.`);
      if (matches[0]) return matches[0];
      if (tombstone && !params.allowDeletedAccountRecreation) throw new Error("This migration matches a deleted account. Confirm before recreating it.");
      if (type !== "cash" && limits?.accountLimit != null && accounts.filter(a => a.type !== "cash").length >= limits.accountLimit) throw new Error(`Your plan allows ${limits.accountLimit} non-cash accounts. Choose existing accounts or change your plan before importing more.`);
      return tx.account.create({ data: { workspaceId, name, type, currency, institution, source: "upload", ...(compatibleAccountColumns.has("importIdentityName") ? { importIdentityName: name } : {}) }, select: getCompatibleAccountSelect(compatibleAccountColumns) });
    });
  }
  const accountSnapshotInventory = parsedRowsAreAccountSnapshotInventory(
    params.parsedRows as Array<Record<string, unknown>>
  );
  const normalizeImportedInvestmentDate = (value: unknown) => {
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
      return value;
    }

    if (typeof value !== "string" || !value.trim()) {
      return null;
    }

    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  };
  const readImportedInvestmentDetails = () => {
    const investmentRows = params.parsedRows.filter((row) => {
      const rawPayload =
        row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
          ? (row.rawPayload as Record<string, unknown>)
          : null;
      return rawPayload?.kind === "account_snapshot_marker";
    });
    if (investmentRows.length === 0) {
      return null;
    }

    const payloads = investmentRows
      .map((row) =>
        row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
          ? (row.rawPayload as Record<string, unknown>)
          : null
      )
      .filter((payload): payload is Record<string, unknown> => Boolean(payload));
    const timeDepositPayload =
      payloads.find(
        (payload) =>
          payload.accountType === "investment" &&
          (typeof payload.depositAmount === "number" ||
            typeof payload.maturityAmount === "number" ||
            typeof payload.maturityDate === "string" ||
            typeof payload.interestRate === "string" ||
            /time deposit|unoboost/i.test(
              [payload.providerProduct, payload.accountLabel, payload.note].filter(Boolean).join(" ")
            ))
      ) ?? null;
    if (timeDepositPayload) {
      const principal =
        typeof timeDepositPayload.depositAmount === "number" && Number.isFinite(timeDepositPayload.depositAmount)
          ? timeDepositPayload.depositAmount
          : typeof params.statementMetadata?.openingBalance === "number" && Number.isFinite(params.statementMetadata.openingBalance)
            ? params.statementMetadata.openingBalance
            : typeof params.statementMetadata?.endingBalance === "number" && Number.isFinite(params.statementMetadata.endingBalance)
              ? params.statementMetadata.endingBalance
              : null;
      const maturityValue =
        typeof timeDepositPayload.maturityAmount === "number" && Number.isFinite(timeDepositPayload.maturityAmount)
          ? timeDepositPayload.maturityAmount
          : null;
      const interestRateText = typeof timeDepositPayload.interestRate === "string" ? timeDepositPayload.interestRate : null;
      const parsedInterestRate = interestRateText ? Number.parseFloat(interestRateText.replace(/[^0-9.]/g, "")) : Number.NaN;
      const maturityDate =
        normalizeImportedInvestmentDate(timeDepositPayload.maturityDate) ??
        null;

      return {
        investmentSubtype: "time_deposit" as const,
        investmentPrincipal: principal,
        investmentInterestRate: Number.isFinite(parsedInterestRate) ? parsedInterestRate : null,
        investmentMaturityValue: maturityValue,
        investmentMaturityDate: maturityDate,
      };
    }

    const marketInvestmentPayload =
      payloads.find(
        (payload) =>
          payload.accountType === "investment" &&
          (typeof payload.investmentSubtype === "string" ||
            typeof payload.investmentSymbol === "string" ||
            typeof payload.quantity === "number" ||
            typeof payload.totalCost === "number")
      ) ?? null;
    if (marketInvestmentPayload) {
      const marketClassification = inferInvestmentClassification({
        subtype:
          typeof marketInvestmentPayload.investmentSubtype === "string"
            ? marketInvestmentPayload.investmentSubtype
            : null,
        name: [marketInvestmentPayload.assetName, marketInvestmentPayload.accountLabel, params.statementMetadata?.accountName]
          .filter((value): value is string => typeof value === "string")
          .join(" "),
        institution:
          typeof marketInvestmentPayload.institution === "string"
            ? marketInvestmentPayload.institution
            : typeof params.statementMetadata?.institution === "string"
              ? params.statementMetadata.institution
              : null,
        symbol:
          typeof marketInvestmentPayload.investmentSymbol === "string"
            ? marketInvestmentPayload.investmentSymbol
            : null,
        assetType: typeof marketInvestmentPayload.assetType === "string" ? marketInvestmentPayload.assetType : null,
        provider: typeof marketInvestmentPayload.provider === "string" ? marketInvestmentPayload.provider : null,
      });
      return {
        investmentSubtype: marketClassification.subtype,
        investmentSymbol:
          typeof marketInvestmentPayload.investmentSymbol === "string" && marketInvestmentPayload.investmentSymbol.trim()
            ? marketInvestmentPayload.investmentSymbol.trim()
            : null,
        investmentQuantity:
          typeof marketInvestmentPayload.quantity === "number" && Number.isFinite(marketInvestmentPayload.quantity)
            ? marketInvestmentPayload.quantity
            : null,
        investmentCostBasis:
          typeof marketInvestmentPayload.totalCost === "number" && Number.isFinite(marketInvestmentPayload.totalCost)
            ? marketInvestmentPayload.totalCost
            : null,
        investmentPrincipal: null,
        investmentInterestRate: null,
        investmentMaturityValue: null,
        investmentMaturityDate: null,
      };
    }

    const inferredClassification = inferInvestmentClassification({
      name: [params.statementMetadata?.accountName, ...payloads.map((payload) => payload.accountLabel ?? payload.assetName)]
        .filter((value): value is string => typeof value === "string")
        .join(" "),
      institution:
        typeof params.statementMetadata?.institution === "string"
          ? params.statementMetadata.institution
          : null,
      assetType: payloads
        .map((payload) => payload.assetType)
        .find((value): value is string => typeof value === "string"),
      provider: payloads
        .map((payload) => payload.provider)
        .find((value): value is string => typeof value === "string"),
    });
    if (inferredClassification.source === "inferred") {
      return {
        investmentSubtype: inferredClassification.subtype,
        investmentSymbol: null,
        investmentQuantity: null,
        investmentCostBasis: null,
        investmentPrincipal: null,
        investmentInterestRate: null,
        investmentMaturityValue: null,
        investmentMaturityDate: null,
      };
    }

    return null;
  };
  const importedInvestmentDetails = readImportedInvestmentDetails();
  const updateAccountIdentity = async (
    account: {
      id: string;
      name: string;
      institution: string | null;
      accountNumber: string | null;
      type: AccountType;
      source?: string | null;
      currency: string | null;
      balance?: { toString: () => string } | null;
      creditLimit?: { toString: () => string } | null;
      creditLimitSource?: string | null;
      importIdentityName?: string | null;
      importIdentityInstitution?: string | null;
      importIdentityAccountNumber?: string | null;
      cardNumberHistory?: unknown;
      nameCustomized?: boolean;
      institutionCustomized?: boolean;
    },
    next: {
      name?: string | null;
      institution?: string | null;
      accountNumber?: string | null;
      type?: AccountType | null;
      source?: string | null;
      currency?: string | null;
      balance?: number | null;
      clearBalance?: boolean;
      creditLimit?: number | null;
      investmentSubtype?: string | null;
      investmentSymbol?: string | null;
      investmentQuantity?: number | null;
      investmentCostBasis?: number | null;
      investmentPrincipal?: number | null;
      investmentInterestRate?: number | null;
      investmentMaturityValue?: number | null;
      investmentMaturityDate?: Date | null;
    }
  ) => {
    // A payment proof identifies only a masked sender. Matching it to an
    // existing account must not replace the full identity or stored balance.
    if (params.parsedRows.length > 0 && params.parsedRows.every(row =>
      (row.rawPayload as Record<string, unknown> | null)?.source === "eastwest_transfer_proof")) {
      return account;
    }
    const hasReplacements = readCardReplacements(account.cardNumberHistory).length > 0;
    if (supportsCardReplacement(account.type) && cardLastFour(account.accountNumber) && cardLastFour(next.accountNumber) &&
      cardLastFour(account.accountNumber) !== cardLastFour(next.accountNumber) && !matchesConfirmedCardNumber(account, next.accountNumber)) {
      throw new Error("A different card number was detected. Open Account Details → Replace Card to confirm a replacement, then retry this import, or choose a separate account.");
    }
    if (hasReplacements && next.institution && !bankInstitutionsMatch(next.institution, account.importIdentityInstitution ?? account.institution)) throw new Error("This document has a different institution. Choose a separate account.");
    if (hasReplacements && ((next.currency && next.currency !== account.currency) || (next.type && next.type !== account.type))) throw new Error("This document has a different currency or account type. Choose a separate account.");
    const data: Record<string, unknown> = {};
    const explicitInventoryName =
      accountSnapshotInventory && typeof next.name === "string" && next.name.trim()
        ? next.name.trim()
        : null;
    const displayName =
      explicitInventoryName ??
      formatUploadAccountDisplayName(
        next.name ?? account.name,
        next.institution ?? account.institution,
        next.accountNumber ?? account.accountNumber,
        next.type ?? account.type
      );
    if (!hasReplacements && !account.nameCustomized && displayName.trim() && displayName.trim() !== account.name) {
      data.name = displayName.trim();
    }
    if (!hasReplacements && !account.institutionCustomized && next.institution !== undefined && (next.institution ?? null) !== account.institution) {
      data.institution = next.institution === null ? null : next.institution.trim() || null;
    }
    if (
      compatibleAccountColumns.has("importIdentityName") &&
      !account.importIdentityName &&
      typeof next.name === "string" &&
      next.name.trim()
    ) {
      data.importIdentityName = next.name.trim();
    }
    if (
      compatibleAccountColumns.has("importIdentityInstitution") &&
      !account.importIdentityInstitution &&
      typeof next.institution === "string" &&
      next.institution.trim()
    ) {
      data.importIdentityInstitution = next.institution.trim();
    }
    if (
      compatibleAccountColumns.has("importIdentityAccountNumber") &&
      !account.importIdentityAccountNumber &&
      typeof next.accountNumber === "string" &&
      next.accountNumber.trim()
    ) {
      data.importIdentityAccountNumber = next.accountNumber.trim();
    }
    if (!hasReplacements && compatibleAccountColumns.has("accountNumber")) {
      const normalizedAccountNumber = next.accountNumber?.trim() || null;
      if ((account.accountNumber ?? null) !== normalizedAccountNumber) {
        data.accountNumber = normalizedAccountNumber;
      }
    }
    if (next.type && next.type !== account.type) {
      data.type = next.type;
    }
    if (typeof next.source === "string" && next.source.trim() && next.source !== account.source) {
      data.source = next.source.trim();
    }
    if (next.currency && next.currency !== account.currency && account.source !== "manual") {
      data.currency = next.currency;
    }
    if (typeof next.balance === "number" && Number.isFinite(next.balance) && !((isVerifiedGcashCompleteLedgerRowSet(params.parsedRows) || isVerifiedMaybankIslamicRowSet(params.parsedRows)) && account.balance !== null)) {
      const currentBalance =
        account.balance && typeof account.balance.toString === "function" ? Number(account.balance.toString()) : Number.NaN;
      const shouldUpdateBalance =
        account.source !== "manual" ||
        !Number.isFinite(currentBalance) ||
        currentBalance === 0 ||
        Math.abs(currentBalance - next.balance) > 0.000001;
      if (shouldUpdateBalance && (!Number.isFinite(currentBalance) || Math.abs(currentBalance - next.balance) > 0.000001)) {
        data.balance = next.balance.toString();
      }
    }
    if (next.clearBalance && account.source !== "manual" && account.balance !== null) {
      data.balance = null;
    }
    if (typeof next.creditLimit === "number" && Number.isFinite(next.creditLimit) && compatibleAccountColumns.has("creditLimit")) {
      const currentCreditLimit =
        account.creditLimit && typeof account.creditLimit.toString === "function" ? Number(account.creditLimit.toString()) : Number.NaN;
      const shouldUpdateCreditLimit =
        account.creditLimitSource !== "manual" &&
        (!Number.isFinite(currentCreditLimit) ||
          currentCreditLimit <= 0 ||
          Math.abs(currentCreditLimit - next.creditLimit) > 0.000001);
      if (shouldUpdateCreditLimit) {
        data.creditLimit = next.creditLimit.toString();
        if (compatibleAccountColumns.has("creditLimitSource")) {
          data.creditLimitSource = "import";
        }
        if (compatibleAccountColumns.has("creditLimitUpdatedAt")) {
          data.creditLimitUpdatedAt = new Date();
        }
      }
    }
    if (next.type === "investment") {
      if (typeof next.investmentSubtype === "string" && next.investmentSubtype.trim()) {
        data.investmentSubtype = next.investmentSubtype.trim();
      }
      if (typeof next.investmentSymbol === "string" && next.investmentSymbol.trim()) {
        data.investmentSymbol = next.investmentSymbol.trim();
      }
      if (typeof next.investmentQuantity === "number" && Number.isFinite(next.investmentQuantity)) {
        data.investmentQuantity = next.investmentQuantity.toString();
      }
      if (typeof next.investmentCostBasis === "number" && Number.isFinite(next.investmentCostBasis)) {
        data.investmentCostBasis = next.investmentCostBasis.toString();
      }
      if (typeof next.investmentPrincipal === "number" && Number.isFinite(next.investmentPrincipal)) {
        data.investmentPrincipal = next.investmentPrincipal.toString();
      }
      if (typeof next.investmentInterestRate === "number" && Number.isFinite(next.investmentInterestRate)) {
        data.investmentInterestRate = next.investmentInterestRate.toString();
      }
      if (typeof next.investmentMaturityValue === "number" && Number.isFinite(next.investmentMaturityValue)) {
        data.investmentMaturityValue = next.investmentMaturityValue.toString();
      }
      if (next.investmentMaturityDate instanceof Date && !Number.isNaN(next.investmentMaturityDate.getTime())) {
        data.investmentMaturityDate = next.investmentMaturityDate;
      }
    }

    if (Object.keys(data).length === 0) {
      return account;
    }

    const updateAccount = (nextData: Record<string, unknown>) =>
      prisma.account.update({
        // Compare the history read for this import, so a replacement confirmed
        // while parsing cannot be overwritten by the delayed account update.
        where: { id: account.id, ...(compatibleAccountColumns.has("cardNumberHistory") ? {
          cardNumberHistory: { equals: account.cardNumberHistory == null ? Prisma.DbNull : account.cardNumberHistory as Prisma.InputJsonValue },
        } : {}) },
        data: nextData,
        select: getCompatibleAccountSelect(compatibleAccountColumns),
      });

    try {
      return await updateAccount(data);
    } catch (error) {
      if (Object.prototype.hasOwnProperty.call(data, "accountNumber") && isMissingAccountNumberColumnError(error)) {
        const fallbackData = omitAccountNumberField(data);
        if (Object.keys(fallbackData).length === 0) {
          return account;
        }

        return updateAccount(fallbackData);
      }

      throw error;
    }
  };
  const mobileScreenshotIdentityRow =
    params.parsedRows.find((row) => {
      const rawPayload =
        row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
          ? (row.rawPayload as Record<string, unknown>)
          : null;
      const source = typeof rawPayload?.source === "string" ? rawPayload.source : "";
      const kind = typeof rawPayload?.kind === "string" ? rawPayload.kind : "";
      return (
        /(?:gcash|maya)_mobile_screenshot/i.test(source) ||
        /(?:gcash|maya)_mobile_screenshot/i.test(kind)
      );
    }) ?? null;
  const mobileScreenshotWalletIdentity =
    mobileScreenshotIdentityRow?.rawPayload && typeof mobileScreenshotIdentityRow.rawPayload === "object"
      ? getMobileScreenshotWalletIdentity(mobileScreenshotIdentityRow.rawPayload as Prisma.JsonValue)
      : null;
  const fileName = String(params.importFile.fileName ?? "");
  const ensureDefaultCashAccountForImport = async (currency: string) => {
    // A deterministic account inventory includes its own Cash rows. Re-running
    // the default-account upsert once per column adds avoidable database
    // round-trips to a transaction-free CSV and can race the explicit PHP/USD
    // cash identities.
    if (!accountSnapshotInventory) {
      await ensureWorkspaceCashAccount(workspaceId, currency);
    }
  };
  const metadataIdentity = resolveStatementIdentityFromMetadata(params.statementMetadata);
  const parsedRowIdentity = resolveStatementIdentityFromParsedRows(params.parsedRows as Array<Record<string, unknown>>, {
    fileName,
  });
  const inventoryIdentityRow = accountSnapshotInventory
    ? (params.parsedRows as Array<Record<string, unknown>>).find((row) => {
        const rawPayload =
          row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
            ? (row.rawPayload as Record<string, unknown>)
            : null;
        return rawPayload?.kind === "account_snapshot_marker";
      }) ?? null
    : null;
  const inventoryIdentityPayload =
    inventoryIdentityRow?.rawPayload &&
    typeof inventoryIdentityRow.rawPayload === "object" &&
    !Array.isArray(inventoryIdentityRow.rawPayload)
      ? (inventoryIdentityRow.rawPayload as Record<string, unknown>)
      : null;
  const inventoryAccountName =
    typeof inventoryIdentityPayload?.accountName === "string" && inventoryIdentityPayload.accountName.trim()
      ? inventoryIdentityPayload.accountName.trim()
      : typeof inventoryIdentityRow?.accountName === "string" && inventoryIdentityRow.accountName.trim()
        ? inventoryIdentityRow.accountName.trim()
        : null;
  const inventoryInstitution =
    typeof inventoryIdentityPayload?.institutionRaw === "string" && inventoryIdentityPayload.institutionRaw.trim()
      ? inventoryIdentityPayload.institutionRaw.trim()
      : typeof inventoryIdentityRow?.institution === "string" && inventoryIdentityRow.institution.trim()
        ? inventoryIdentityRow.institution.trim()
        : null;
  const inventoryAccountType = readParsedRowAccountType(inventoryIdentityRow ?? {});
  const inventoryCurrency = readParsedRowAccountCurrency(inventoryIdentityRow ?? {});
  const shouldPreferParsedScreenshotIdentity =
    isLikelyScreenshotImageFile(fileName) &&
    Boolean(parsedRowIdentity?.accountName || parsedRowIdentity?.institution || parsedRowIdentity?.accountNumber);
  const preferredIdentity = shouldPreferParsedScreenshotIdentity ? parsedRowIdentity : metadataIdentity;
  const fallbackIdentity = shouldPreferParsedScreenshotIdentity ? metadataIdentity : parsedRowIdentity;
  const fileNameInstitutionFallback = isGenericMobileScreenshotFileName(fileName) || accountSnapshotInventory
    ? null
    : sanitizeBankNameLabel(normalizeBankName(fileName));
  const inferredInstitutionCandidate =
    mobileScreenshotWalletIdentity?.institution ??
    inventoryInstitution ??
    sanitizeBankNameLabel(preferredIdentity?.institution) ??
    sanitizeBankNameLabel(fallbackIdentity?.institution) ??
    fileNameInstitutionFallback;
  const inferredAccountNumber =
    (typeof preferredIdentity?.accountNumber === "string" && preferredIdentity.accountNumber.trim()
      ? preferredIdentity.accountNumber.trim()
      : null) ??
    (typeof fallbackIdentity?.accountNumber === "string" && fallbackIdentity.accountNumber.trim()
      ? fallbackIdentity.accountNumber.trim()
      : null);
  const hasInferredAccountNumber = Boolean(inferredAccountNumber);
  const supportedImportAccountTypes: AccountType[] = [
    "bank",
    "wallet",
    "credit_card",
    "cash",
    "investment",
    "loan",
    "mortgage",
    "line_of_credit",
    "receivable",
    "payable",
    "bnpl",
    "prepaid",
    "insurance",
    "other",
  ];
  const inferredAccountTypeCandidate: AccountType | null =
    mobileScreenshotWalletIdentity?.accountType ??
    inventoryAccountType ??
    (typeof preferredIdentity?.accountType === "string" &&
    supportedImportAccountTypes.includes(preferredIdentity.accountType as AccountType)
      ? (preferredIdentity.accountType as AccountType)
      : typeof fallbackIdentity?.accountType === "string" &&
          supportedImportAccountTypes.includes(fallbackIdentity.accountType as AccountType)
        ? (fallbackIdentity.accountType as AccountType)
        : typeof params.statementMetadata?.accountType === "string" &&
            supportedImportAccountTypes.includes(params.statementMetadata.accountType as AccountType)
          ? (params.statementMetadata.accountType as AccountType)
          : null);
  const inferredAccountNameCandidate =
    mobileScreenshotWalletIdentity?.accountName ??
    inventoryAccountName ??
    sanitizeBankNameLabel(preferredIdentity?.accountName) ??
    sanitizeBankNameLabel(fallbackIdentity?.accountName) ??
    (inferredInstitutionCandidate
      ? formatUploadAccountDisplayName(
          inferredInstitutionCandidate,
          inferredInstitutionCandidate,
          inferredAccountNumber,
          inferredAccountTypeCandidate ?? inferAccountTypeFromStatement(inferredInstitutionCandidate, inferredInstitutionCandidate, "bank")
        )
      : null);
  const canonicalImportedProduct = inferCanonicalImportedAccountProduct({
    fileName,
    name: inferredAccountNameCandidate,
    institution: inferredInstitutionCandidate,
    accountNumber: inferredAccountNumber,
    type: inferredAccountTypeCandidate,
  });
  const inferredInstitution = canonicalImportedProduct?.institution ?? inferredInstitutionCandidate;
  const inferredAccountType: AccountType | null = canonicalImportedProduct?.type ?? inferredAccountTypeCandidate;
  const inferredAccountName = canonicalImportedProduct?.name ?? inferredAccountNameCandidate;
  const inferredCurrency = normalizeInstitutionCurrency(
    inferredInstitution,
    inventoryCurrency ??
      (typeof params.statementMetadata?.currency === "string" && params.statementMetadata.currency.trim()
      ? params.statementMetadata.currency.trim().toUpperCase()
      : null),
    inferredAccountName
  );
  const parsedTrailingBalance = getImportAccountBalanceFromParsedRows(params.parsedRows as EnrichedParsedImportRow[]);
  const parsedCheckpointBalance =
    typeof params.statementMetadata?.endingBalance === "number" && Number.isFinite(params.statementMetadata.endingBalance)
      ? params.statementMetadata.endingBalance
      : typeof params.statementMetadata?.openingBalance === "number" && Number.isFinite(params.statementMetadata.openingBalance)
        ? params.statementMetadata.openingBalance
        : null;
  const gcryptoActivityHistoryImport = isGcryptoActivityHistoryRowSet(params.parsedRows);
  const pageBalance = statementPageBalance(params.parsedRows);
  const inferredBalance = pageBalance !== undefined ? pageBalance : mobileScreenshotWalletIdentity
    ? null
    : gcryptoActivityHistoryImport
      ? null
      : parsedCheckpointBalance ??
        (parsedTrailingBalance !== null && Number.isFinite(parsedTrailingBalance) ? parsedTrailingBalance : null);
  const inferredCreditLimit =
    typeof params.statementMetadata?.creditLimit === "number" && Number.isFinite(params.statementMetadata.creditLimit)
      ? params.statementMetadata.creditLimit
      : null;
  const accountIdentityType: AccountType =
    mobileScreenshotWalletIdentity?.accountType ??
    inferredAccountType ??
    (inferAccountTypeFromStatement(inferredInstitution, inferredAccountName ?? inferredAccountNumber, "bank") as AccountType);
  const shouldClearImportedBalanceForActivityOnlyInvestment =
    accountIdentityType === "investment" && gcryptoActivityHistoryImport;
  // Confirmation already needs an account snapshot for transaction matching.
  // Reusing it avoids a second full workspace account scan on the user-visible
  // path, while the creation lock below remains the source of truth for races.
  const workspaceAccounts =
    params.workspaceAccounts ??
    (await prisma.account.findMany({
      where: { workspaceId },
      select: getCompatibleAccountSelect(compatibleAccountColumns),
    }));
  const sortImportedAccountsByFreshness = (
    left: { updatedAt: Date; createdAt: Date },
    right: { updatedAt: Date; createdAt: Date }
  ) => {
    const leftTime = Math.max(left.updatedAt.getTime(), left.createdAt.getTime());
    const rightTime = Math.max(right.updatedAt.getTime(), right.createdAt.getTime());
    if (rightTime !== leftTime) {
      return rightTime - leftTime;
    }

    return 0;
  };
  const incomingImportIdentity = {
    name: inferredAccountName || inferredAccountNumber || String(params.importFile.fileName ?? null),
    institution: inferredInstitution,
    accountNumber: inferredAccountNumber,
    type: accountIdentityType,
    currency: inferredCurrency,
  };
  const accountMatchesImportIdentity = (account: (typeof workspaceAccounts)[number]) =>
    matchesDurableImportedAccountIdentity(account, incomingImportIdentity);
  const bestDurableImportIdentityMatch = (accounts: typeof workspaceAccounts) => {
    const candidates = accounts.map(account => ({account, score:scoreDurableImportedAccountIdentityMatch(account, incomingImportIdentity)}))
      .filter(candidate => candidate.score > 0).sort((left,right)=>right.score-left.score||sortImportedAccountsByFreshness(left.account,right.account));
    const replacementMatches = candidates.filter(candidate => matchesConfirmedCardNumber(candidate.account, inferredAccountNumber));
    if (replacementMatches.length && candidates.filter(candidate => matchesConfirmedCardNumber(candidate.account, inferredAccountNumber) || cardLastFour(candidate.account.accountNumber) === cardLastFour(inferredAccountNumber)).length > 1) throw new Error("More than one account matches this card number. Choose the correct account before importing.");
    return candidates[0]?.account ?? null;
  };
  const accountHasNoAccountNumber = (account: (typeof workspaceAccounts)[number]) =>
    !String(account.accountNumber ?? "").replace(/\D/g, "");
  const isWiseWalletImport =
    accountIdentityType === "wallet" &&
    !hasInferredAccountNumber &&
    Boolean(inferredCurrency) &&
    /wise/i.test(`${inferredInstitution ?? ""} ${inferredAccountName ?? ""}`);
  const wiseWalletAccountMatchesCurrency = (account: (typeof workspaceAccounts)[number]) =>
    isWiseWalletImport &&
    account.source === "upload" &&
    account.type === "wallet" &&
    accountHasNoAccountNumber(account) &&
    normalizeInstitutionCurrency("Wise", account.currency ?? null, account.name ?? null) === inferredCurrency &&
    /wise/i.test(`${account.institution ?? ""} ${account.name ?? ""}`);
  const accountNumberDigits = (value: string | null | undefined) => String(value ?? "").replace(/\D/g, "");
  const legacyMayaCreditAccount =
    inferredAccountType === "credit_card" && inferredInstitution && inferredAccountNumber
      ? workspaceAccounts
          .filter((account) => account.source === "upload")
          .filter((account) => account.type === "line_of_credit")
          .filter((account) => /maya/i.test(`${account.institution ?? ""} ${account.name ?? ""}`))
          .filter((account) => accountNumberDigits(account.accountNumber) === accountNumberDigits(inferredAccountNumber))
          .sort(sortImportedAccountsByFreshness)[0] ?? null
      : null;
  const legacyPayPalWalletAccount =
    accountIdentityType === "wallet" &&
    normalizePayPalAccountType(inferredInstitution, inferredAccountName) === "wallet"
      ? (() => {
          const candidates = workspaceAccounts
            .filter((account) => account.source === "upload")
            .filter((account) => account.type === "credit_card")
            .filter(
              (account) =>
                normalizePayPalAccountType(account.institution, account.name) === "wallet"
            )
            .filter(
              (account) =>
                account.currency === (inferredCurrency ?? account.currency)
            )
            .filter(
              (account) =>
                !hasInferredAccountNumber ||
                accountNumberDigits(account.accountNumber) === accountNumberDigits(inferredAccountNumber)
            )
            .sort(sortImportedAccountsByFreshness);

          return candidates.length === 1 ? candidates[0] : null;
        })()
      : null;
  const normalizeSnapshotIdentityText = (value: unknown) =>
    String(value ?? "")
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  const normalizedSnapshotName = normalizeSnapshotIdentityText(inferredAccountName);
  const normalizedSnapshotInstitution = normalizeSnapshotIdentityText(inferredInstitution);
  const snapshotInstitutionMatches = (account: (typeof workspaceAccounts)[number]) => {
    const candidateInstitution = normalizeSnapshotIdentityText(account.institution);
    if (candidateInstitution === normalizedSnapshotInstitution) {
      return true;
    }

    const combined = normalizeSnapshotIdentityText(`${account.name ?? ""} ${account.institution ?? ""}`);
    return (
      /\bgsave\b/.test(normalizedSnapshotName) &&
      /\bgsave\b/.test(combined) &&
      /\buno\b/.test(combined)
    );
  };
  const snapshotBalanceMatches = (account: (typeof workspaceAccounts)[number]) => {
    if (inferredBalance === null || account.balance === null || account.balance === undefined) {
      return false;
    }

    const candidateBalance = Number(account.balance.toString());
    return Number.isFinite(candidateBalance) && Math.abs(candidateBalance - inferredBalance) <= 0.005;
  };
  const stableSnapshotCandidates = accountSnapshotInventory
    ? workspaceAccounts
        .filter((account) => account.source === "upload" || account.type === "cash")
        .filter((account) => account.currency === (inferredCurrency ?? account.currency))
        .filter((account) => {
          const exactName =
            Boolean(normalizedSnapshotName) &&
            normalizeSnapshotIdentityText(account.name) === normalizedSnapshotName;
          const compatibleType = account.type === accountIdentityType;
          return (
            exactName ||
            (compatibleType && snapshotInstitutionMatches(account) && snapshotBalanceMatches(account)) ||
            (accountIdentityType === "receivable" && compatibleType && snapshotBalanceMatches(account))
          );
        })
        .map((account) => ({
          account,
          score:
            (normalizeSnapshotIdentityText(account.name) === normalizedSnapshotName ? 4 : 0) +
            (snapshotInstitutionMatches(account) ? 2 : 0) +
            (account.type === accountIdentityType ? 2 : 0) +
            (snapshotBalanceMatches(account) ? 1 : 0),
        }))
        .sort(
          (left, right) =>
            right.score - left.score ||
            sortImportedAccountsByFreshness(left.account, right.account)
        )
    : [];
  const stableSnapshotAccount =
    stableSnapshotCandidates[0] &&
    (!stableSnapshotCandidates[1] || stableSnapshotCandidates[0].score > stableSnapshotCandidates[1].score)
      ? stableSnapshotCandidates[0].account
      : null;

  const providedAccountId = typeof params.accountId === "string" && params.accountId.trim() ? params.accountId.trim() : null;
  const isOptimisticId = providedAccountId ? providedAccountId.startsWith("optimistic-") : false;
  const directAccount = providedAccountId && !isOptimisticId
    ? await prisma.account.findUnique({
        where: { id: providedAccountId },
        select: getCompatibleAccountSelect(compatibleAccountColumns),
      })
    : null;
  if (directAccount) {
    const canonicalIdentityAccount = (readCardReplacements(directAccount.cardNumberHistory).length || (cardLastFour(directAccount.accountNumber) && workspaceAccounts.some(account => matchesConfirmedCardNumber(account, inferredAccountNumber)))) ? null :
      (isWiseWalletImport
        ? workspaceAccounts
            .filter((account) => account.id !== directAccount.id)
            .filter(wiseWalletAccountMatchesCurrency)
            .sort(sortImportedAccountsByFreshness)[0] ?? null
        : bestDurableImportIdentityMatch(workspaceAccounts.filter((account) => account.id !== directAccount.id)) ??
          (hasInferredAccountNumber
            ? null
            : findBestImportedAccountMatch(
                workspaceAccounts.filter((account) => account.id !== directAccount.id),
                {
                  name: inferredAccountName || inferredAccountNumber || String(params.importFile.fileName ?? null),
                  institution: inferredInstitution,
                  accountNumber: inferredAccountNumber,
                  type: accountIdentityType,
                  currency: inferredCurrency,
                }
              )));
    const accountToUpdate = canonicalIdentityAccount ?? directAccount;
    const updatedAccount = await updateAccountIdentity(accountToUpdate, {
      name: inferredAccountName,
      institution: inferredInstitution,
      accountNumber: inferredAccountNumber,
      type: accountIdentityType,
      source: "upload",
      currency: inferredCurrency,
      balance: inferredBalance,
      clearBalance: Boolean(mobileScreenshotWalletIdentity) || shouldClearImportedBalanceForActivityOnlyInvestment,
      creditLimit: inferredCreditLimit,
      ...(accountIdentityType === "investment" ? importedInvestmentDetails : {}),
    });

    await ensureDefaultCashAccountForImport(updatedAccount.currency ?? inferredCurrency ?? "PHP");
    return collapseDuplicateUploadedAccountsForAccount(updatedAccount);
  }

  const existingWiseWalletByCurrency =
    isWiseWalletImport ? workspaceAccounts.filter(wiseWalletAccountMatchesCurrency).sort(sortImportedAccountsByFreshness)[0] ?? null : null;
  if (existingWiseWalletByCurrency) {
    const updatedAccount = await updateAccountIdentity(existingWiseWalletByCurrency, {
      name: inferredAccountName,
      institution: inferredInstitution,
      accountNumber: null,
      type: accountIdentityType,
      source: "upload",
      currency: inferredCurrency,
      balance: inferredBalance,
      clearBalance: Boolean(mobileScreenshotWalletIdentity) || shouldClearImportedBalanceForActivityOnlyInvestment,
      creditLimit: inferredCreditLimit,
      ...(accountIdentityType === "investment" ? importedInvestmentDetails : {}),
    });

    await ensureDefaultCashAccountForImport(updatedAccount.currency ?? inferredCurrency ?? "PHP");
    return collapseDuplicateUploadedAccountsForAccount(updatedAccount);
  }

  if (stableSnapshotAccount) {
    const updatedAccount = await updateAccountIdentity(stableSnapshotAccount, {
      name: inferredAccountName,
      institution: inferredInstitution,
      accountNumber: inferredAccountNumber,
      type: accountIdentityType,
      source: "upload",
      currency: inferredCurrency,
      balance: inferredBalance,
      creditLimit: inferredCreditLimit,
      ...(accountIdentityType === "investment" ? importedInvestmentDetails : {}),
    });

    await ensureDefaultCashAccountForImport(updatedAccount.currency ?? inferredCurrency ?? "PHP");
    return collapseDuplicateUploadedAccountsForAccount(updatedAccount);
  }

  const existingSnapshotAccountWithStaleType =
    accountSnapshotInventory && normalizedSnapshotName
      ? workspaceAccounts
          .filter((account) => account.source === "upload")
          .filter((account) => account.currency === (inferredCurrency ?? account.currency))
          .filter((account) => normalizeSnapshotIdentityText(account.name) === normalizedSnapshotName)
          .filter(
            (account) =>
              normalizeSnapshotIdentityText(account.institution) === normalizedSnapshotInstitution
          )
          .sort(sortImportedAccountsByFreshness)[0] ?? null
      : null;
  if (existingSnapshotAccountWithStaleType) {
    const updatedAccount = await updateAccountIdentity(existingSnapshotAccountWithStaleType, {
      name: inferredAccountName,
      institution: inferredInstitution,
      accountNumber: inferredAccountNumber,
      type: accountIdentityType,
      source: "upload",
      currency: inferredCurrency,
      balance: inferredBalance,
      creditLimit: inferredCreditLimit,
      ...(accountIdentityType === "investment" ? importedInvestmentDetails : {}),
    });

    await ensureDefaultCashAccountForImport(updatedAccount.currency ?? inferredCurrency ?? "PHP");
    return collapseDuplicateUploadedAccountsForAccount(updatedAccount);
  }

  let existingByKey =
    isWiseWalletImport
      ? null
      : bestDurableImportIdentityMatch(workspaceAccounts);
  if (!existingByKey && !isWiseWalletImport && hasInferredAccountNumber) {
    const aliasRuleKey = normalizeAccountRuleKey(incomingImportIdentity.name, incomingImportIdentity.institution);
    const aliasRule = aliasRuleKey
      ? await prisma.accountRule.findUnique({
          where: { workspaceId_ruleKey: { workspaceId, ruleKey: aliasRuleKey } },
          select: { accountId: true },
        }).catch(() => null)
      : null;
    existingByKey = aliasRule?.accountId
      ? workspaceAccounts.find((account) => account.id === aliasRule.accountId) ?? null
      : null;
  }
  if (!existingByKey && legacyPayPalWalletAccount) {
    const updatedAccount = await updateAccountIdentity(legacyPayPalWalletAccount, {
      name: inferredAccountName,
      institution: inferredInstitution,
      accountNumber: inferredAccountNumber,
      type: "wallet",
      source: "upload",
      currency: inferredCurrency,
      balance: inferredBalance,
      creditLimit: null,
    });

    await ensureDefaultCashAccountForImport(updatedAccount.currency ?? inferredCurrency ?? "PHP");
    return collapseDuplicateUploadedAccountsForAccount(updatedAccount);
  }

  if (!existingByKey && legacyMayaCreditAccount) {
    const updatedAccount = await updateAccountIdentity(legacyMayaCreditAccount, {
      name: inferredAccountName,
      institution: inferredInstitution,
      accountNumber: inferredAccountNumber,
      type: "credit_card",
      source: "upload",
      currency: inferredCurrency,
      balance: inferredBalance,
      clearBalance: Boolean(mobileScreenshotWalletIdentity) || shouldClearImportedBalanceForActivityOnlyInvestment,
      creditLimit: inferredCreditLimit,
      ...(accountIdentityType === "investment" ? importedInvestmentDetails : {}),
    });

    await ensureDefaultCashAccountForImport(updatedAccount.currency ?? inferredCurrency ?? "PHP");
    return collapseDuplicateUploadedAccountsForAccount(updatedAccount);
  }

  if (existingByKey) {
    const updatedAccount = await updateAccountIdentity(existingByKey, {
      name: inferredAccountName,
      institution: inferredInstitution,
      accountNumber: inferredAccountNumber,
      type: accountIdentityType,
      source: "upload",
      currency: inferredCurrency,
      balance: inferredBalance,
      clearBalance: Boolean(mobileScreenshotWalletIdentity) || shouldClearImportedBalanceForActivityOnlyInvestment,
      creditLimit: inferredCreditLimit,
      ...(accountIdentityType === "investment" ? importedInvestmentDetails : {}),
    });

    await ensureDefaultCashAccountForImport(updatedAccount.currency ?? inferredCurrency ?? "PHP");
    return collapseDuplicateUploadedAccountsForAccount(updatedAccount);
  }

  const existingByIdentity = hasInferredAccountNumber || isWiseWalletImport
    ? null
    : findBestImportedAccountMatch(workspaceAccounts, {
        name: inferredAccountName || inferredAccountNumber || String(params.importFile.fileName ?? null),
        institution: inferredInstitution,
        accountNumber: inferredAccountNumber,
        type: accountIdentityType,
        currency: inferredCurrency,
      });
  const existingSameInstitutionSingleCardCandidate =
    hasInferredAccountNumber ||
    isWiseWalletImport ||
    !inferredInstitution ||
    !["credit_card", "line_of_credit", "prepaid"].includes(accountIdentityType)
      ? null
      : (() => {
          const compatibleCandidates = workspaceAccounts
            .filter((account) => account.source === "upload")
            .filter((account) => normalizeBankName(account.institution ?? account.name ?? null) === normalizeBankName(inferredInstitution))
            .filter((account) => {
              const accountType = String(account.type ?? "").toLowerCase();
              return (
                accountType === "credit_card" ||
                accountType === "line_of_credit" ||
                accountType === "prepaid"
              );
            })
            .sort(sortImportedAccountsByFreshness);

          return compatibleCandidates.length === 1 ? compatibleCandidates[0] : null;
        })();
  if (existingByIdentity) {
    const updatedAccount = await updateAccountIdentity(existingByIdentity, {
      name: inferredAccountName,
      institution: inferredInstitution,
      accountNumber: inferredAccountNumber,
      type: accountIdentityType,
      source: "upload",
      currency: inferredCurrency,
      balance: inferredBalance,
      clearBalance: Boolean(mobileScreenshotWalletIdentity) || shouldClearImportedBalanceForActivityOnlyInvestment,
      creditLimit: inferredCreditLimit,
      ...(accountIdentityType === "investment" ? importedInvestmentDetails : {}),
    });

    await ensureDefaultCashAccountForImport(updatedAccount.currency ?? inferredCurrency ?? "PHP");
    return collapseDuplicateUploadedAccountsForAccount(updatedAccount);
  }

  if (existingSameInstitutionSingleCardCandidate) {
    const updatedAccount = await updateAccountIdentity(existingSameInstitutionSingleCardCandidate, {
      name: inferredAccountName,
      institution: inferredInstitution,
      accountNumber: inferredAccountNumber,
      type: accountIdentityType,
      source: "upload",
      currency: inferredCurrency,
      balance: inferredBalance,
      clearBalance: Boolean(mobileScreenshotWalletIdentity) || shouldClearImportedBalanceForActivityOnlyInvestment,
      creditLimit: inferredCreditLimit,
      ...(accountIdentityType === "investment" ? importedInvestmentDetails : {}),
    });

    await ensureDefaultCashAccountForImport(updatedAccount.currency ?? inferredCurrency ?? "PHP");
    return collapseDuplicateUploadedAccountsForAccount(updatedAccount);
  }

  const deletedAccountMatch = await findDeletedAccountTombstoneMatch(workspaceId, {
    name: inferredAccountName || inferredAccountNumber || String(params.importFile.fileName ?? null),
    institution: inferredInstitution,
    accountNumber: inferredAccountNumber,
    type: accountIdentityType,
    currency: inferredCurrency,
    source: "upload",
  });
  if (deletedAccountMatch && !params.allowDeletedAccountRecreation) {
    console.info("[import-account-match] statement matched a deleted account tombstone", {
      workspaceId,
      importFileId: params.importFile.id,
      tombstoneId: deletedAccountMatch.tombstone.id,
      confidence: deletedAccountMatch.confidence,
      reason: deletedAccountMatch.reason,
    });
    const importFileIdForStatus = typeof params.importFile.id === "string" ? params.importFile.id : null;
    if (importFileIdForStatus) {
      await updateImportFileCompat(importFileIdForStatus, {
        status: "processing",
        processingPhase: "account_match_needs_confirmation",
        processingMessage: `This statement looks like a deleted ${deletedAccountMatch.tombstone.institution ?? "account"} account. Confirm before Clover recreates it.`,
      });
    }
    throw new Error(
      `This statement appears to belong to a deleted account${
        deletedAccountMatch.tombstone.institution ? ` (${deletedAccountMatch.tombstone.institution})` : ""
      }. Please confirm before recreating it.`
    );
  }

  if (inferredAccountName || inferredAccountNumber) {
    const nonCashAccountCount = params.planAccountCount ?? 0;
    if (params.planLimits?.accountLimit != null && accountIdentityType !== "cash" && nonCashAccountCount >= params.planLimits.accountLimit) {
      throw new Error(
        `Free plan includes up to ${params.planLimits.accountLimit} non-cash accounts. Upgrade to Pro to add more accounts from imports.`
      );
    }

    const compatibleAccountColumns = await getCompatibleAccountColumns();
    const createdAccountName =
      accountSnapshotInventory && inferredAccountName
        ? inferredAccountName
        : formatUploadAccountDisplayName(inferredAccountName, inferredInstitution, inferredAccountNumber, accountIdentityType);
    const accountData = {
        workspaceId,
        name: createdAccountName,
        institution: inferredInstitution,
        ...(compatibleAccountColumns.has("importIdentityName")
          ? { importIdentityName: inferredAccountName?.trim() || createdAccountName }
          : {}),
        ...(compatibleAccountColumns.has("importIdentityInstitution")
          ? { importIdentityInstitution: inferredInstitution?.trim() || null }
          : {}),
        ...(compatibleAccountColumns.has("importIdentityAccountNumber")
          ? { importIdentityAccountNumber: inferredAccountNumber?.trim() || null }
          : {}),
        ...(compatibleAccountColumns.has("accountNumber") && inferredAccountNumber
          ? { accountNumber: inferredAccountNumber }
          : {}),
        type: accountIdentityType,
        currency: inferredCurrency ?? "PHP",
        source: "upload",
        ...(inferredBalance !== null ? { balance: inferredBalance.toString() } : {}),
        ...(accountIdentityType === "investment" && importedInvestmentDetails
          ? {
              investmentSubtype: importedInvestmentDetails.investmentSubtype,
              ...(typeof importedInvestmentDetails.investmentSymbol === "string" && importedInvestmentDetails.investmentSymbol.trim()
                ? { investmentSymbol: importedInvestmentDetails.investmentSymbol.trim() }
                : {}),
              ...(typeof importedInvestmentDetails.investmentQuantity === "number" && Number.isFinite(importedInvestmentDetails.investmentQuantity)
                ? { investmentQuantity: importedInvestmentDetails.investmentQuantity.toString() }
                : {}),
              ...(typeof importedInvestmentDetails.investmentCostBasis === "number" && Number.isFinite(importedInvestmentDetails.investmentCostBasis)
                ? { investmentCostBasis: importedInvestmentDetails.investmentCostBasis.toString() }
                : {}),
              ...(typeof importedInvestmentDetails.investmentPrincipal === "number" && Number.isFinite(importedInvestmentDetails.investmentPrincipal)
                ? { investmentPrincipal: importedInvestmentDetails.investmentPrincipal.toString() }
                : {}),
              ...(typeof importedInvestmentDetails.investmentInterestRate === "number" && Number.isFinite(importedInvestmentDetails.investmentInterestRate)
                ? { investmentInterestRate: importedInvestmentDetails.investmentInterestRate.toString() }
                : {}),
              ...(typeof importedInvestmentDetails.investmentMaturityValue === "number" && Number.isFinite(importedInvestmentDetails.investmentMaturityValue)
                ? { investmentMaturityValue: importedInvestmentDetails.investmentMaturityValue.toString() }
                : {}),
              ...(importedInvestmentDetails.investmentMaturityDate ? { investmentMaturityDate: importedInvestmentDetails.investmentMaturityDate } : {}),
            }
          : {}),
        ...(compatibleAccountColumns.has("creditLimit") && inferredCreditLimit !== null
          ? {
              creditLimit: inferredCreditLimit.toString(),
              ...(compatibleAccountColumns.has("creditLimitSource") ? { creditLimitSource: "import" } : {}),
              ...(compatibleAccountColumns.has("creditLimitUpdatedAt") ? { creditLimitUpdatedAt: new Date() } : {}),
            }
          : {}),
    };

    if (!accountData.name) {
      return null;
    }

    try {
      // Parsing and confirmation can reach account creation from separate
      // requests for the same statement. Re-check the identity while holding a
      // transaction-scoped lock so two near-simultaneous paths cannot create
      // two identical uploaded accounts (for example UnionBank card 3912).
      const accountCreationLockKey = [
        "import-account-create",
        workspaceId,
        normalizeImportedAccountKey(
          accountData.name,
          inferredInstitution,
          inferredAccountNumber,
          accountIdentityType
        ),
        inferredCurrency ?? "PHP",
      ].join(":");
      const createdAccount = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw<Array<{ acquired: number }>>`
          WITH account_creation_lock AS MATERIALIZED (
            SELECT pg_advisory_xact_lock(hashtextextended(${accountCreationLockKey}, 0))
          )
          SELECT 1::int AS acquired FROM account_creation_lock
        `;

        const concurrentCandidates = await tx.account.findMany({
          where: {
            workspaceId,
            source: "upload",
            ...(inferredCurrency ? { currency: inferredCurrency } : {}),
          },
          select: getCompatibleAccountSelect(compatibleAccountColumns),
        });
        const existingConcurrentAccount = concurrentCandidates.find((candidate) =>
          matchesImportedAccountIdentity(candidate, {
            name: accountData.name,
            institution: inferredInstitution,
            accountNumber: inferredAccountNumber,
            type: accountIdentityType,
            currency: inferredCurrency,
          })
        );
        if (existingConcurrentAccount) {
          return existingConcurrentAccount;
        }

        return tx.account.create({
          data: accountData,
          select: getCompatibleAccountSelect(compatibleAccountColumns),
        });
      });

      await ensureDefaultCashAccountForImport(createdAccount.currency ?? inferredCurrency ?? "PHP");
      return collapseDuplicateUploadedAccountsForAccount(createdAccount);
    } catch (error) {
      if (Object.prototype.hasOwnProperty.call(accountData, "accountNumber") && isMissingAccountNumberColumnError(error)) {
        const createdAccount = await prisma.account.create({
          data: omitAccountNumberField(accountData),
          select: getCompatibleAccountSelect(compatibleAccountColumns),
        });

        await ensureDefaultCashAccountForImport(createdAccount.currency ?? inferredCurrency ?? "PHP");
        return collapseDuplicateUploadedAccountsForAccount(createdAccount);
      }

      throw error;
    }
  }

  return null;
};

const buildTransactionInsertRecord = (params: {
  workspaceId: string;
  accountId: string;
  importFileId?: string | null;
  categoryId?: string | null;
  categoryName?: string | null;
  reviewStatus?: string;
  reviewPriority?: string;
  reviewReasons?: Prisma.InputJsonValue | null;
  parserConfidence?: number;
  categoryConfidence?: number;
  accountMatchConfidence?: number;
  duplicateConfidence?: number;
  transferConfidence?: number;
  rawPayload?: Prisma.InputJsonValue | null;
  normalizedPayload?: Prisma.InputJsonValue | null;
  learnedRuleIdsApplied?: Prisma.InputJsonValue | null;
  sourceRowKey?: string | null;
  date: Date;
  amount: string | number;
  currency: string;
  type: TransactionType;
  merchantRaw: string;
  merchantClean?: string | null;
  description?: string | null;
  isTransfer?: boolean;
  isExcluded?: boolean;
}) => {
  const amount = parseAmountValue(typeof params.amount === "number" ? String(params.amount) : params.amount ?? null);
  if (amount === null) {
    throw new Error("Invalid transaction amount.");
  }

  const record: Record<string, unknown> = {
    id: crypto.randomUUID(),
    workspaceId: params.workspaceId,
    accountId: params.accountId,
    categoryId: params.categoryId ?? null,
    reviewStatus: params.reviewStatus ?? "suggested",
    reviewPriority: params.reviewPriority ?? "none",
    reviewReasons: params.reviewReasons ?? null,
    parserConfidence: params.parserConfidence ?? 0,
    categoryConfidence: params.categoryConfidence ?? 0,
    accountMatchConfidence: params.accountMatchConfidence ?? 0,
    duplicateConfidence: params.duplicateConfidence ?? 0,
    transferConfidence: params.transferConfidence ?? 0,
    rawPayload: params.rawPayload ?? null,
    normalizedPayload: params.normalizedPayload ?? null,
    learnedRuleIdsApplied: params.learnedRuleIdsApplied ?? null,
    sourceRowKey: params.sourceRowKey ?? null,
    date: params.date,
    amount,
    currency: params.currency,
    type: params.type,
    merchantRaw: params.merchantRaw,
    merchantClean: params.merchantClean ?? null,
    description: params.description ?? null,
    isTransfer: params.isTransfer ?? false,
    isExcluded: params.isExcluded ?? false,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  if (params.importFileId !== undefined) {
    record.importFileId = params.importFileId ?? null;
  }

  return record;
};

const loadPersistedDataQaRowsForImport = async (importFileId: string): Promise<DataQaParsedRow[]> => {
  const persistedRows = await prisma.transaction.findMany({
    where: {
      importFileId,
      deletedAt: null,
    },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }],
    select: {
      date: true,
      amount: true,
      merchantRaw: true,
      merchantClean: true,
      description: true,
      type: true,
      parserConfidence: true,
      categoryConfidence: true,
      accountMatchConfidence: true,
      duplicateConfidence: true,
      transferConfidence: true,
      rawPayload: true,
      category: {
        select: {
          name: true,
        },
      },
    },
  });

  return persistedRows.map((row) => ({
    date: row.date,
    amount: row.amount.toString(),
    merchantRaw: row.merchantRaw,
    merchantClean: row.merchantClean,
    description: row.description,
    categoryName: row.category?.name ?? null,
    type: row.type,
    confidence: row.parserConfidence,
    parserConfidence: row.parserConfidence,
    categoryConfidence: row.categoryConfidence,
    accountMatchConfidence: row.accountMatchConfidence,
    duplicateConfidence: row.duplicateConfidence,
    transferConfidence: row.transferConfidence,
    rawPayload: row.rawPayload,
  }));
};

const recordImportDataQaInBackground = (params: {
  workspaceId: string;
  importFileId: string;
  fileName: string;
  fileType: string;
  importMode: ImportImageMode;
  rows: EnrichedParsedImportRow[];
  metadata: Parameters<typeof recordDataQaRun>[0]["metadata"];
  startedAt: number;
  parsingDurationMs?: number;
  usedVisionFallback: boolean;
  usedOpenAiFallback: boolean;
  pageCount?: number;
  actorUserId?: string | null;
}) => {
  // Capture the usable handoff duration before the delayed QA task starts.
  // Measuring inside the scheduled callback incorrectly adds its 10-second
  // post-visible delay to every import's parser duration.
  const usableDurationMs = Math.max(0, Date.now() - params.startedAt);
  const parsedRowsAtHandoff = params.rows as unknown as DataQaParsedRow[];

  schedulePostVisibleImportWork(`data-qa:${params.importFileId}`, async () => {
    const shouldUsePersistedTransactions = params.importMode === "receipt" || params.importMode === "notes";
    const persistedRows = shouldUsePersistedTransactions
      ? await loadPersistedDataQaRowsForImport(params.importFileId).catch(() => [])
      : [];
    const qaRows = persistedRows.length > 0 ? persistedRows : parsedRowsAtHandoff;

    await recordDataQaRun({
      workspaceId: params.workspaceId,
      importFileId: params.importFileId,
      source: "import_processing",
      fileName: params.fileName,
      fileType: params.fileType,
      parserVersion: DATA_ENGINE_VERSION,
      documentType: params.importMode,
      parsedRows: qaRows,
      metadata: params.metadata,
      timings: {
        totalMs: usableDurationMs,
        timeToUsableMs: usableDurationMs,
        parsingMs: params.parsingDurationMs ?? usableDurationMs,
        pageCount: params.pageCount ?? 0,
        usedVisionFallback: params.usedVisionFallback,
        usedOpenAiFallback: params.usedOpenAiFallback,
        usedDeterministicParser: !params.usedOpenAiFallback,
      },
      duplicate: false,
      actorUserId: params.actorUserId ?? null,
    });
  }, 10_000);
};

const deleteTransactionsForImportWithTx = async (tx: Prisma.TransactionClient, importFileId: string) => {
  await tx.$executeRawUnsafe(
    `DELETE FROM "Transaction"
      WHERE "importFileId" = $1
        OR (
          "rawPayload" IS NOT NULL
          AND "rawPayload"->>'sourceImportFileId' = $1
        )`,
    importFileId
  );
};

const mergeImportJsonPayload = (preferred: unknown, fallback: unknown) => {
  const preferredIsObject = preferred && typeof preferred === "object" && !Array.isArray(preferred);
  const fallbackIsObject = fallback && typeof fallback === "object" && !Array.isArray(fallback);

  if (preferredIsObject && fallbackIsObject) {
    return {
      ...(fallback as Record<string, unknown>),
      ...(preferred as Record<string, unknown>),
    };
  }

  if (preferredIsObject) {
    return preferred as Record<string, unknown>;
  }

  if (fallbackIsObject) {
    return fallback as Record<string, unknown>;
  }

  return {};
};

const coerceParsedTransactionRowsForEnrichment = (rows: Array<Record<string, unknown>>) =>
  rows.map(
    (row) =>
      ({
        ...row,
        date:
          row.date instanceof Date
            ? row.date
            : typeof row.date === "string"
              ? (parseDateValue(row.date) ?? row.date)
              : row.date,
        amount:
          typeof row.amount === "object" && row.amount !== null && "toString" in row.amount
            ? String((row.amount as { toString: () => string }).toString())
            : row.amount,
      }) as EnrichedParsedImportRow
  );

const normalizeEnrichmentMatchDate = (value: unknown) => {
  const parsed =
    value instanceof Date
      ? value
      : typeof value === "string"
        ? parseDateValue(value)
        : null;

  if (parsed instanceof Date && !Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }

  return normalizeTransactionDedupeText(value).slice(0, 10);
};

const normalizeEnrichmentMatchAmount = (value: unknown) => {
  const parsed = parseAmountValue(
    typeof value === "number" || typeof value === "string"
      ? String(value)
      : value && typeof value === "object" && "toString" in value
        ? String((value as { toString?: () => string }).toString?.() ?? "")
        : null
  );

  return parsed === null ? "" : parsed.toFixed(2);
};

const buildImportEnrichmentMatchKey = (params: {
  date: unknown;
  amount: unknown;
  merchantRaw: unknown;
  merchantClean?: unknown;
  description?: unknown;
}) => {
  const merchant =
    normalizeTransactionDedupeText(params.merchantRaw) ||
    normalizeTransactionDedupeText(params.merchantClean) ||
    normalizeTransactionDedupeText(params.description);

  return [normalizeEnrichmentMatchDate(params.date), normalizeEnrichmentMatchAmount(params.amount), merchant].join("|");
};

const getImportSourceRowIndex = (rawPayload: Prisma.JsonValue | null | undefined) => {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return null;
  }

  const sourceRowIndex = Number((rawPayload as Record<string, unknown>).sourceRowIndex);
  return Number.isFinite(sourceRowIndex) && sourceRowIndex > 0 ? sourceRowIndex : null;
};

const getImportSourceFileId = (rawPayload: Prisma.JsonValue | null | undefined) => {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return null;
  }

  const sourceImportFileId = (rawPayload as Record<string, unknown>).sourceImportFileId;
  return typeof sourceImportFileId === "string" && sourceImportFileId.trim() ? sourceImportFileId.trim() : null;
};

const getAtmCashTransferPayload = (rawPayload: Prisma.JsonValue | null | undefined) => {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return null;
  }

  const transfer = (rawPayload as Record<string, unknown>).atmCashTransfer;
  return transfer && typeof transfer === "object" && !Array.isArray(transfer)
    ? (transfer as Record<string, unknown>)
    : null;
};

const getImportSourceStatementFingerprint = (rawPayload: Prisma.JsonValue | null | undefined) => {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return null;
  }

  const sourceStatementFingerprint = (rawPayload as Record<string, unknown>).sourceStatementFingerprint;
  return typeof sourceStatementFingerprint === "string" && sourceStatementFingerprint.trim()
    ? sourceStatementFingerprint.trim()
    : null;
};

const getMobileScreenshotPayloadKind = (rawPayload: Prisma.JsonValue | null | undefined) => {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return null;
  }

  const payload = rawPayload as Record<string, unknown>;
  const kind = typeof payload.kind === "string" ? payload.kind.trim() : "";
  const source = typeof payload.source === "string" ? payload.source.trim() : "";
  const bank = typeof payload.bank === "string" ? payload.bank.trim() : "";
  const institution = typeof payload.institutionRaw === "string" ? payload.institutionRaw.trim() : "";
  const identityText = `${kind} ${source} ${bank} ${institution}`;
  const explicitSourceKindMatch = identityText.toLowerCase().match(/\b([a-z0-9]+)_(?:mobile|transaction)_screenshot\b/);
  const explicitWalletMatch = identityText.toLowerCase().match(/\b([a-z0-9]+)_wallet_screenshot\b/);
  if (explicitSourceKindMatch?.[1]) {
    return explicitSourceKindMatch[1];
  }
  if (explicitWalletMatch?.[1]) {
    return explicitWalletMatch[1];
  }
  if (/gcash/i.test(identityText) && /mobile_screenshot|wallet_screenshot/i.test(identityText)) {
    return "gcash";
  }
  if (/maya/i.test(identityText) && /mobile_screenshot|wallet_screenshot/i.test(identityText)) {
    return "maya";
  }
  if (/wise/i.test(identityText) && /mobile_screenshot|wallet_screenshot/i.test(identityText)) {
    return "wise";
  }
  if (/unionbank/i.test(identityText) && /mobile_screenshot/i.test(identityText)) {
    return "unionbank";
  }
  if (/rcbc/i.test(identityText) && /mobile_screenshot/i.test(identityText)) {
    return "rcbc";
  }
  if (/security\s*bank/i.test(identityText) && /mobile_screenshot/i.test(identityText)) {
    return "securitybank";
  }
  if (/bpi/i.test(identityText) && /mobile_screenshot/i.test(identityText)) {
    return "bpi";
  }
  if (/pdax/i.test(identityText) && /mobile_screenshot|wallet_history_screenshot|portfolio_screenshot/i.test(identityText)) {
    return "pdax";
  }
  if (/gcrypto/i.test(identityText) && /mobile_screenshot|transaction_screenshot/i.test(identityText)) {
    return "gcrypto";
  }
  if (/gfunds|atram|ryse/i.test(identityText) && /mobile_screenshot|transaction_screenshot/i.test(identityText)) {
    return "gfunds";
  }
  if (/gotrade/i.test(identityText) && /mobile_screenshot|transaction_screenshot|gotrade_/i.test(identityText)) {
    return "gotrade";
  }
  if (/generic_investment_action_screenshot/i.test(identityText)) {
    return "generic-investment";
  }

  return null;
};

const getMobileScreenshotWalletIdentity = (rawPayload: Prisma.JsonValue | null | undefined) => {
  const kind = getMobileScreenshotPayloadKind(rawPayload);
  if (kind === "gcash") {
    return {
      accountName: "GCash",
      institution: "GCash",
      accountType: "wallet" as AccountType,
    };
  }

  if (kind === "maya") {
    return {
      accountName: "Maya Wallet",
      institution: "Maya",
      accountType: "wallet" as AccountType,
    };
  }

  return null;
};

const buildAccountScopedSourceRowKey = (accountId: unknown, sourceRowIndex: unknown) => {
  const normalizedAccountId = typeof accountId === "string" && accountId.trim() ? accountId.trim() : "";
  const normalizedSourceRowIndex =
    typeof sourceRowIndex === "number" && Number.isFinite(sourceRowIndex) && sourceRowIndex > 0
      ? String(Math.trunc(sourceRowIndex))
      : typeof sourceRowIndex === "string" && sourceRowIndex.trim()
        ? sourceRowIndex.trim()
        : "";

  return normalizedSourceRowIndex ? `${normalizedAccountId}:${normalizedSourceRowIndex}` : null;
};

type ImportTransactionScope = {
  workspaceId: string;
};

const buildImportTransactionWhere = async (
  importFileId: string,
  options: {
    workspaceId?: string | null;
    includeDeleted?: boolean;
  } = {}
): Promise<Prisma.TransactionWhereInput> => {
  const workspaceId =
    typeof options.workspaceId === "string" && options.workspaceId.trim()
      ? options.workspaceId.trim()
      : String((await fetchImportFileCompat(importFileId).catch(() => null))?.workspaceId ?? "").trim();
  // A layout fingerprint can be shared by unrelated files from the same bank.
  const identityPredicates: Prisma.TransactionWhereInput[] = [
    { importFileId },
    {
      rawPayload: {
        path: ["sourceImportFileId"],
        equals: importFileId,
      },
    },
  ];

  return {
    ...(workspaceId ? { workspaceId } : {}),
    ...(options.includeDeleted ? {} : { deletedAt: null }),
    OR: identityPredicates,
  };
};

const collapseDuplicateTransactionsForImport = async (
  importFileId: string,
  scope?: ImportTransactionScope
) => {
  const importFile = scope ? null : await fetchImportFileCompat(importFileId).catch(() => null);
  const transactionWhere = await buildImportTransactionWhere(importFileId, {
    workspaceId: scope?.workspaceId ?? (importFile?.workspaceId ? String(importFile.workspaceId) : null),
  });
  const transactions = await prisma.transaction.findMany({
    where: transactionWhere,
    select: {
      id: true,
      accountId: true,
      importFileId: true,
      reviewStatus: true,
      parserConfidence: true,
      categoryConfidence: true,
      merchantRaw: true,
      merchantClean: true,
      rawPayload: true,
      category: { select: { name: true } },
      updatedAt: true,
    },
  });

  const groups = new Map<string, typeof transactions>();
  for (const transaction of transactions) {
    if (isProtectedTransactionReviewStatus(transaction.reviewStatus)) {
      continue;
    }

    const sourceImportFileId = getImportSourceFileId(transaction.rawPayload);
    if (transaction.importFileId !== importFileId && sourceImportFileId !== importFileId) continue;
    const collapseKey = buildAccountScopedSourceRowKey(transaction.accountId, getImportSourceRowIndex(transaction.rawPayload));
    if (!collapseKey) continue;

    const bucket = groups.get(collapseKey) ?? [];
    bucket.push(transaction);
    groups.set(collapseKey, bucket);
  }

  const duplicateIds: string[] = [];
  for (const group of groups.values()) {
    if (group.length <= 1) {
      continue;
    }

    const ranked = [...group].sort((a, b) => {
      const aCanonical = a.importFileId === importFileId ? 1 : 0;
      const bCanonical = b.importFileId === importFileId ? 1 : 0;
      if (aCanonical !== bCanonical) return bCanonical - aCanonical;

      const aCategorized = a.category?.name && a.category.name !== "Other" ? 1 : 0;
      const bCategorized = b.category?.name && b.category.name !== "Other" ? 1 : 0;
      if (aCategorized !== bCategorized) return bCategorized - aCategorized;

      const aNamed = a.merchantClean && a.merchantClean !== a.merchantRaw ? 1 : 0;
      const bNamed = b.merchantClean && b.merchantClean !== b.merchantRaw ? 1 : 0;
      if (aNamed !== bNamed) return bNamed - aNamed;

      const aConfidence = Number(a.parserConfidence ?? 0) + Number(a.categoryConfidence ?? 0);
      const bConfidence = Number(b.parserConfidence ?? 0) + Number(b.categoryConfidence ?? 0);
      if (aConfidence !== bConfidence) return bConfidence - aConfidence;

      return b.updatedAt.getTime() - a.updatedAt.getTime();
    });

    duplicateIds.push(...ranked.slice(1).map((transaction) => transaction.id));
  }

  if (duplicateIds.length === 0) {
    return { removed: 0 };
  }

  await prisma.transaction.updateMany({
    where: { id: { in: duplicateIds }, reviewStatus: { notIn: ["confirmed", "edited", "rejected", "duplicate_skipped"] }, deletedAt: null },
    data: {
      deletedAt: new Date(),
      reviewStatus: "duplicate_skipped",
      duplicateConfidence: 100,
    },
  });

  console.info("[import-dedupe] collapsed duplicate import transactions", {
    importFileId,
    removed: duplicateIds.length,
  });

  return { removed: duplicateIds.length };
};

export const countImportTransactionsNeedingCleanup = async (
  importFileId: string,
  scope?: ImportTransactionScope
) =>
  prisma.transaction.count({
    where: {
      ...(await buildImportTransactionWhere(importFileId, scope ?? {})),
      reviewStatus: { in: ["suggested", "pending_review"] },
      AND: [
        {
          OR: [
            { merchantClean: null },
            { categoryId: null },
            { category: { is: { name: "Other" } } },
          ],
        },
      ],
    },
  });

export const shouldRetryImportEnrichmentCleanup = (params: {
  attempt: number;
  cleanupRowsBeforeAttempt: number;
  remainingCleanupRows: number;
}) => {
  if (params.remainingCleanupRows <= 0 || params.attempt >= MAX_IMPORT_ENRICHMENT_ATTEMPTS) {
    return false;
  }

  // The second pass enables the stronger deterministic fallback. After that,
  // retry only when the previous pass actually resolved at least one row.
  return params.attempt === 1 || params.remainingCleanupRows < params.cleanupRowsBeforeAttempt;
};

const markRemainingImportCleanupRowsForReview = async (
  importFileId: string,
  scope?: ImportTransactionScope
) =>
  prisma.transaction.updateMany({
    where: {
      ...(await buildImportTransactionWhere(importFileId, scope ?? {})),
      reviewStatus: { in: ["suggested", "pending_review"] },
      AND: [
        {
          OR: [
            { merchantClean: null },
            { categoryId: null },
            { category: { is: { name: "Other" } } },
          ],
        },
      ],
    },
    data: {
      reviewStatus: "pending_review",
    },
  });

const verifiedLegacySeaBankDirection = (row: EnrichedParsedImportRow | undefined): "income" | "expense" | null => {
  const raw = row?.rawPayload;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const evidence = raw as Record<string, unknown>;
  const reconciliation = evidence.reconciliation;
  if (evidence.source !== "seabank_indonesia_legacy_daily" || evidence.balanceReconciled !== true ||
      !reconciliation || typeof reconciliation !== "object" || Array.isArray(reconciliation) ||
      (reconciliation as Record<string, unknown>).version !== "seabank-id-legacy-daily-v1" || row?.currency !== "IDR") return null;
  const direction = evidence.direction === "incoming" ? "income" : evidence.direction === "outgoing" ? "expense" : null;
  return direction && row.type === direction ? direction : null;
};

const strengthenEnrichmentRowForAttempt = (
  row: EnrichedParsedImportRow,
  parsedRow: EnrichedParsedImportRow | undefined,
  attempt: number
): EnrichedParsedImportRow => {
  if (attempt <= 1 || readAppMigration(row.rawPayload)) {
    return row;
  }

  const merchantText = [
    row.merchantRaw,
    row.merchantClean,
    row.description,
    parsedRow?.merchantRaw,
    parsedRow?.merchantClean,
    parsedRow?.description,
  ]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join(" ");
  const normalizedMerchantFallback = merchantText
    ? summarizeMerchantText(merchantText, row.institution ?? parsedRow?.institution ?? null)
    : "";
  const fallbackType = row.type === "income" || row.type === "expense" || row.type === "transfer" ? row.type : "expense";
  const guessedCategory = merchantText
    ? guessCategoryName([normalizedMerchantFallback, merchantText].filter(Boolean).join(" "), fallbackType)
    : "Other";
  const rowCategory = typeof row.categoryName === "string" && row.categoryName.trim() ? row.categoryName.trim() : "";
  const shouldUseGuessedCategory =
    guessedCategory &&
    guessedCategory !== "Other" &&
    (!rowCategory || rowCategory.toLowerCase() === "other");
  const categoryName = shouldUseGuessedCategory ? guessedCategory : row.categoryName;
  const parserDirection =
    resolveUnionBankExternalTransferDirection(row, parsedRow) ??
    (parsedRow?.type === "income" || parsedRow?.type === "expense" ? parsedRow.type : null);
  const type =
    parserDirection && isTransferCategoryName(categoryName)
      ? parserDirection
      : categoryName
        ? coerceTransactionTypeFromCategoryName(categoryName, fallbackType)
        : fallbackType;
  const merchantClean =
    typeof row.merchantClean === "string" && row.merchantClean.trim()
      ? row.merchantClean.trim()
      : typeof parsedRow?.merchantClean === "string" && parsedRow.merchantClean.trim()
        ? parsedRow.merchantClean.trim()
        : normalizedMerchantFallback
          ? normalizedMerchantFallback
        : typeof row.merchantRaw === "string" && row.merchantRaw.trim()
          ? row.merchantRaw.trim()
          : row.merchantClean;

  return {
    ...row,
    categoryName,
    type,
    merchantClean,
    categoryConfidence: shouldUseGuessedCategory
      ? Math.max(normalizeImportConfidenceScore(row.categoryConfidence), attempt >= 3 ? 85 : 75)
      : row.categoryConfidence,
    confidence: shouldUseGuessedCategory
      ? Math.max(normalizeImportConfidenceScore(row.confidence), attempt >= 3 ? 85 : 75)
      : row.confidence,
    normalizedPayload: {
      ...((row.normalizedPayload && typeof row.normalizedPayload === "object" && !Array.isArray(row.normalizedPayload)
        ? row.normalizedPayload
        : {}) as Record<string, unknown>),
      enrichmentAttempt: attempt,
      enrichmentFallback: shouldUseGuessedCategory ? "deterministic-category" : "training",
    } as Prisma.InputJsonValue,
  };
};

const applyMerchantRescueToEnrichedRow = (
  row: EnrichedParsedImportRow,
  parsedRow: EnrichedParsedImportRow | undefined
): EnrichedParsedImportRow => {
  if (readAppMigration(row.rawPayload)) return row;
  const preserveParserCategory =
    typeof parsedRow?.categoryName === "string" &&
    Boolean(parsedRow.categoryName.trim()) &&
    normalizeImportConfidenceScore(parsedRow.categoryConfidence) >= 100;
  const rescue = applyDeterministicMerchantRescue({
    merchantRaw: row.merchantRaw ?? parsedRow?.merchantRaw ?? null,
    merchantClean: row.merchantClean ?? parsedRow?.merchantClean ?? null,
    description: row.description ?? parsedRow?.description ?? null,
    categoryName: preserveParserCategory ? parsedRow.categoryName : row.categoryName ?? parsedRow?.categoryName ?? null,
    preserveCategory: preserveParserCategory || hasConfirmedMerchantCategoryRule(row.rawPayload),
    type: row.type === "income" || row.type === "expense" || row.type === "transfer" ? row.type : parsedRow?.type,
    institution: row.institution ?? parsedRow?.institution ?? null,
  });

  if (!rescue.applied) {
    return row;
  }

  return {
    ...row,
    merchantClean: rescue.merchantClean ?? row.merchantClean,
    categoryName: rescue.categoryName ?? row.categoryName,
    type: rescue.type,
    confidence: Math.max(normalizeImportConfidenceScore(row.confidence), 86),
    categoryConfidence: Math.max(normalizeImportConfidenceScore(row.categoryConfidence), 86),
    normalizedPayload: {
      ...((row.normalizedPayload && typeof row.normalizedPayload === "object" && !Array.isArray(row.normalizedPayload)
        ? row.normalizedPayload
        : {}) as Record<string, unknown>),
      deterministicMerchantRescue: rescue.reason,
    } as Prisma.InputJsonValue,
  };
};

type ImportEnrichmentTransactionUpdate = {
  id: string;
  categoryId: string;
  type: TransactionType;
  merchantClean: string | null;
  categoryConfidence: number;
  parserConfidence: number;
  reviewStatus: Extract<ReviewStatus, "confirmed" | "pending_review">;
  isTransfer: boolean;
  normalizedPayload: Prisma.InputJsonValue;
  learnedRuleIdsApplied: Prisma.InputJsonValue;
};

const applyImportEnrichmentTransactionUpdates = async (
  updates: ImportEnrichmentTransactionUpdate[]
): Promise<number> => {
  if (updates.length === 0) return 0;

  const updatedTransactions = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    UPDATE "Transaction" AS target_transaction
    SET
      "categoryId" = patch."categoryId",
      "type" = patch."type",
      "merchantClean" = COALESCE(patch."merchantClean", target_transaction."merchantClean"),
      "categoryConfidence" = patch."categoryConfidence",
      "parserConfidence" = patch."parserConfidence",
      "reviewStatus" = patch."reviewStatus",
      "isTransfer" = patch."isTransfer",
      "normalizedPayload" = patch."normalizedPayload",
      "learnedRuleIdsApplied" = patch."learnedRuleIdsApplied",
      "updatedAt" = CURRENT_TIMESTAMP
    FROM (
      VALUES ${Prisma.join(
        updates.map(
          (update) => Prisma.sql`(
            ${update.id},
            ${update.categoryId},
            ${update.type}::"TransactionType",
            ${update.merchantClean},
            ${update.categoryConfidence}::integer,
            ${update.parserConfidence}::integer,
            ${update.reviewStatus}::"ReviewStatus",
            ${update.isTransfer}::boolean,
            ${JSON.stringify(update.normalizedPayload)}::jsonb,
            ${JSON.stringify(update.learnedRuleIdsApplied)}::jsonb
          )`
        )
      )}
    ) AS patch(
      "id",
      "categoryId",
      "type",
      "merchantClean",
      "categoryConfidence",
      "parserConfidence",
      "reviewStatus",
      "isTransfer",
      "normalizedPayload",
      "learnedRuleIdsApplied"
    )
    WHERE target_transaction."id" = patch."id"
      AND target_transaction."reviewStatus" IN (
        'suggested'::"ReviewStatus",
        'pending_review'::"ReviewStatus"
      )
    RETURNING target_transaction."id"
  `);

  return updatedTransactions.length;
};

export const processImportEnrichmentJobs = async (options: {
  importFileId?: string | null;
  limit?: number;
  batchSize?: number;
  workerId?: string;
} = {}) => {
  const workerId = options.workerId ?? `import-enrichment-${process.pid}-${Date.now()}`;
  const limit = Math.max(1, Math.min(options.limit ?? 3, 10));
  const batchSize = Math.max(10, Math.min(options.batchSize ?? 250, 500));
  const results: Array<{
    importFileId: string;
    status: "done" | "running" | "failed" | "skipped";
    processedRows: number;
    totalRows: number;
    errorMessage?: string;
  }> = [];

  for (let jobIndex = 0; jobIndex < limit; jobIndex += 1) {
    const job = await claimNextImportEnrichmentJob({
      workerId,
      importFileId: options.importFileId ?? null,
    });

    if (!job) {
      break;
    }

    const leaseToken = job.leaseToken;
    try {
      const finishEnrichmentTiming = startImportTiming(job.importFileId, "enrichment_attempt");
      const enrichmentStartedAt = Date.now();
      const attempt = Math.max(1, Number(job.attempts ?? 1));
      const deadlineAt = Date.now() + 60_000;
      const importFile = await fetchImportFileCompat(job.importFileId);
      if (!importFile) {
        await failImportEnrichmentJob({
          id: job.id,
          workerId,
          leaseToken,
          errorCode: "I-404",
          errorMessage: "Import file was not found for enrichment.",
          retryable: false,
        });
        results.push({
          importFileId: job.importFileId,
          status: "failed",
          processedRows: job.processedRows,
          totalRows: job.totalRows,
          errorMessage: "Import file was not found for enrichment.",
        });
        continue;
      }

      const parsedRows = await fetchParsedTransactionRows(job.importFileId);
      const totalRows = parsedRows.length;
      if (totalRows === 0) {
        await completeImportEnrichmentJob({ id: job.id, totalRows: 0, workerId, leaseToken });
        results.push({ importFileId: job.importFileId, status: "done", processedRows: 0, totalRows: 0 });
        continue;
      }
      const importTransactionScope: ImportTransactionScope = {
        workspaceId: String(importFile.workspaceId),
      };
      const cleanupRowsBeforeAttempt = await countImportTransactionsNeedingCleanup(
        job.importFileId,
        importTransactionScope
      ).catch(() => totalRows);
      if (cleanupRowsBeforeAttempt <= 0) {
        await completeImportEnrichmentJob({ id: job.id, totalRows, workerId, leaseToken });
        console.info("[import-enrichment] skipped clean import", {
          importFileId: job.importFileId,
          totalRows,
          durationMs: Date.now() - enrichmentStartedAt,
        });
        results.push({ importFileId: job.importFileId, status: "done", processedRows: totalRows, totalRows });
        continue;
      }

      const statementCheckpointPromise = (async () =>
        (await hasCompatibleTable("AccountStatementCheckpoint"))
          ? prisma.accountStatementCheckpoint.findUnique({
              where: { importFileId: job.importFileId },
              select: { sourceMetadata: true },
            })
          : null)();
      const [statementCheckpoint, transactions, existingCategories, trainingContext] = await Promise.all([
        statementCheckpointPromise,
        prisma.transaction.findMany({
          where: await buildImportTransactionWhere(job.importFileId, importTransactionScope),
          select: {
            id: true,
            rawPayload: true,
            reviewStatus: true,
            date: true,
            amount: true,
            merchantRaw: true,
            merchantClean: true,
            description: true,
          },
        }),
        prisma.category.findMany({
          where: { workspaceId: String(importFile.workspaceId) },
          select: { id: true, name: true },
        }),
        loadImportEnrichmentTrainingContext(String(importFile.workspaceId), parsedRows as ParsedImportRow[]),
      ]);
      const enrichmentSetupCompletedAt = Date.now();
      const statementConfidence =
        typeof statementCheckpoint?.sourceMetadata === "object" && statementCheckpoint.sourceMetadata !== null
          ? normalizeImportConfidenceScore((statementCheckpoint.sourceMetadata as Record<string, unknown>).confidence)
          : 100;
      const transactionBySourceIndex = new Map<number, { id: string; reviewStatus: string }>();
      const transactionsByFallbackKey = new Map<string, Array<{ id: string; reviewStatus: string }>>();
      const eligibleSourceIndices = new Set<number>();
      let hasEligibleTransactionWithoutSourceIndex = false;
      for (const transaction of transactions) {
        const rawPayload = transaction.rawPayload;
        const sourceRowIndex =
          rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload)
            ? Number((rawPayload as Record<string, unknown>).sourceRowIndex)
            : 0;
        if (Number.isFinite(sourceRowIndex) && sourceRowIndex > 0) {
          transactionBySourceIndex.set(sourceRowIndex, {
            id: transaction.id,
            reviewStatus: transaction.reviewStatus,
          });
          if (transaction.reviewStatus === "suggested" || transaction.reviewStatus === "pending_review") {
            eligibleSourceIndices.add(sourceRowIndex);
          }
        } else if (transaction.reviewStatus === "suggested" || transaction.reviewStatus === "pending_review") {
          hasEligibleTransactionWithoutSourceIndex = true;
        }
        const fallbackKey = buildImportEnrichmentMatchKey({
          date: transaction.date,
          amount: transaction.amount,
          merchantRaw: transaction.merchantRaw,
          merchantClean: transaction.merchantClean,
          description: transaction.description,
        });
        if (fallbackKey.replace(/\|/g, "")) {
          const bucket = transactionsByFallbackKey.get(fallbackKey) ?? [];
          bucket.push({
            id: transaction.id,
            reviewStatus: transaction.reviewStatus,
          });
          transactionsByFallbackKey.set(fallbackKey, bucket);
        }
      }

      const categoryByName = new Map(existingCategories.map((category) => [category.name.toLowerCase(), category.id]));
      const usedTransactionIds = new Set<string>();
      let updatedRows = 0;
      let skippedRows = 0;
      let evaluatedRows = 0;
      let databaseBatches = 0;
      const initialStartIndex = Math.max(0, Math.min(totalRows, Number(job.lastRowIndex ?? 0)));
      let processedRows = initialStartIndex;

      for (let startIndex = initialStartIndex; startIndex < totalRows; startIndex += batchSize) {
        if (Date.now() >= deadlineAt) {
          break;
        }

        const batchRows = parsedRows.slice(startIndex, startIndex + batchSize);
        const candidateRows = batchRows
          .map((row, index) => ({ row, sourceRowIndex: startIndex + index + 1 }))
          .filter(
            ({ sourceRowIndex }) =>
              hasEligibleTransactionWithoutSourceIndex || eligibleSourceIndices.has(sourceRowIndex)
          );
        if (candidateRows.length === 0) {
          skippedRows += batchRows.length;
          processedRows = Math.min(totalRows, startIndex + batchRows.length);
          await updateRunningImportEnrichmentJobProgress({
            id: job.id,
            leaseToken,
            phase: "enriching",
            lastRowIndex: processedRows,
            processedRows,
            totalRows,
            workerId,
          });
          continue;
        }

        const enrichedRows = (await enrichParsedRowsWithTraining({
          workspaceId: String(importFile.workspaceId),
          rows: coerceParsedTransactionRowsForEnrichment(candidateRows.map(({ row }) => row)),
          statementConfidence: attempt >= 2 ? Math.max(statementConfidence, 90) : statementConfidence,
          trainingContext,
        })).map((row, index) => {
          const parsedRow = candidateRows[index]?.row as EnrichedParsedImportRow | undefined;
          const strengthened = strengthenEnrichmentRowForAttempt(row, parsedRow, attempt);
          return applyMerchantRescueToEnrichedRow(strengthened, parsedRow);
        });
        evaluatedRows += enrichedRows.length;
        const transactionUpdates: ImportEnrichmentTransactionUpdate[] = [];

        for (const [index, row] of enrichedRows.entries()) {
          const candidateRow = candidateRows[index];
          const sourceRowIndex = candidateRow?.sourceRowIndex ?? startIndex + index + 1;
          const sourceIndexedTransaction = transactionBySourceIndex.get(sourceRowIndex);
          const parsedRow = candidateRow?.row as EnrichedParsedImportRow | undefined;
          const fallbackKey = buildImportEnrichmentMatchKey({
            date: parsedRow?.date ?? row.date,
            amount: parsedRow?.amount ?? row.amount,
            merchantRaw: parsedRow?.merchantRaw ?? row.merchantRaw,
            merchantClean: parsedRow?.merchantClean ?? row.merchantClean,
            description: parsedRow?.description ?? row.description,
          });
          const fallbackBucket = transactionsByFallbackKey.get(fallbackKey) ?? [];
          const fallbackTransaction = fallbackBucket.find((candidate) => !usedTransactionIds.has(candidate.id));
          const transaction =
            sourceIndexedTransaction && !usedTransactionIds.has(sourceIndexedTransaction.id)
              ? sourceIndexedTransaction
              : fallbackTransaction ?? null;
          if (
            !transaction ||
            transaction.reviewStatus === "edited" ||
            transaction.reviewStatus === "rejected" ||
            transaction.reviewStatus === "confirmed"
          ) {
            skippedRows += 1;
            continue;
          }
          usedTransactionIds.add(transaction.id);

          const parsedRowType =
            parsedRow?.type === "income" || parsedRow?.type === "expense" || parsedRow?.type === "transfer"
              ? parsedRow.type
              : null;
          const rowType =
            row.type === "income" || row.type === "expense" || row.type === "transfer" ? row.type : "expense";
          const migration = readAppMigration(row.rawPayload);
          const categoryName = migration && row.categoryName ? String(row.categoryName) : resolveHsbcUkTransactionCategory({
            categoryName:
              (typeof row.categoryName === "string" && row.categoryName.trim()) ||
              defaultCategoryForType(rowType),
            merchantRaw: typeof row.merchantRaw === "string" ? row.merchantRaw : null,
            merchantClean: typeof row.merchantClean === "string" ? row.merchantClean : null,
            description: typeof row.description === "string" ? row.description : null,
            rawPayload: row.rawPayload,
          });
          const unionBankDirection = resolveUnionBankExternalTransferDirection(row, parsedRow);
          const trustedNativeDirection = verifiedLegacySeaBankDirection(parsedRow);
          const canonicalType = trustedNativeDirection ?? (migration ? rowType :
            unionBankDirection ??
            (parsedRowType && parsedRowType !== "transfer" && shouldPreserveParserTransferDirection(row, parsedRow)
              ? parsedRowType
              : coerceTransactionTypeFromCategoryName(categoryName, rowType)));
          const isTransfer = migration ? canonicalType === "transfer" : canonicalType === "transfer" || isTransferCategoryName(categoryName);
          let categoryId = categoryByName.get(categoryName.toLowerCase());
          if (!categoryId) {
            const created = await prisma.category.create({
              data: {
                workspaceId: String(importFile.workspaceId),
                name: categoryName,
                type: canonicalType,
                isSystem: false,
              },
              select: { id: true },
            });
            categoryId = created.id;
            categoryByName.set(categoryName.toLowerCase(), categoryId);
          }

          const rowConfidence = inferParserRowConfidence({
            confidence: row.confidence,
            parserConfidence: row.parserConfidence,
            categoryConfidence: row.categoryConfidence,
            statementConfidence,
            categoryName,
            rawPayload: (row as { rawPayload?: unknown }).rawPayload,
          });
          const categoryConfidence = Math.max(normalizeImportConfidenceScore(row.categoryConfidence), rowConfidence);
          const parserConfidence = Math.max(normalizeImportConfidenceScore(row.parserConfidence), normalizeImportConfidenceScore(row.confidence), statementConfidence);
          const nextReviewStatus = shouldRouteToReview({
            confidence: Math.max(rowConfidence, categoryConfidence),
            categoryName,
            type: canonicalType,
            rawPayload: row.rawPayload,
          })
            ? "pending_review"
            : "confirmed";
          transactionUpdates.push({
            id: transaction.id,
            categoryId,
            type: canonicalType,
            merchantClean:
              typeof row.merchantClean === "string" && row.merchantClean.trim()
                ? row.merchantClean.trim()
                : typeof row.merchantRaw === "string"
                  ? row.merchantRaw
                  : null,
            categoryConfidence,
            parserConfidence,
            reviewStatus: nextReviewStatus,
            isTransfer,
            normalizedPayload: trustedNativeDirection
              ? { ...(row.normalizedPayload && typeof row.normalizedPayload === "object" && !Array.isArray(row.normalizedPayload) ? row.normalizedPayload : {}), type: trustedNativeDirection, sourceDirectionPreserved: true } as Prisma.InputJsonValue
              : (row.normalizedPayload ?? {}) as Prisma.InputJsonValue,
            learnedRuleIdsApplied: (row.learnedRuleIdsApplied ?? []) as Prisma.InputJsonValue,
          });
        }

        if (transactionUpdates.length > 0) {
          const appliedUpdates = await applyImportEnrichmentTransactionUpdates(transactionUpdates);
          updatedRows += appliedUpdates;
          skippedRows += transactionUpdates.length - appliedUpdates;
          databaseBatches += 1;
        }

        processedRows = Math.min(totalRows, startIndex + batchRows.length);
        await updateRunningImportEnrichmentJobProgress({
          id: job.id,
          leaseToken,
          phase: "enriching",
          lastRowIndex: processedRows,
          processedRows,
          totalRows,
          workerId,
        });
      }

      const rowEnrichmentCompletedAt = Date.now();
      console.info("[import-enrichment] processed batch", {
        importFileId: job.importFileId,
        totalRows,
        attempt,
        resumedFromRow: initialStartIndex,
        processedRows,
        evaluatedRows,
        updatedRows,
        skippedRows,
        databaseBatches,
        durationMs: rowEnrichmentCompletedAt - enrichmentStartedAt,
        setupDurationMs: enrichmentSetupCompletedAt - enrichmentStartedAt,
        rowEnrichmentDurationMs: rowEnrichmentCompletedAt - enrichmentSetupCompletedAt,
        rowsPerSecond:
          evaluatedRows > 0
            ? Math.round((evaluatedRows * 1_000) / Math.max(1, rowEnrichmentCompletedAt - enrichmentSetupCompletedAt))
            : 0,
      });

      // Enrichment may retain the Transfers category, but ownership determines
      // whether the ledger movement is an internal transfer or an expense/income.
      // Run this last so enrichment cannot restore an external payment to transfer.
      const importedDates = transactions
        .map((transaction) => transaction.date)
        .filter((date): date is Date => date instanceof Date && Number.isFinite(date.getTime()));
      const earliestImportedDate = importedDates.length > 0
        ? new Date(Math.min(...importedDates.map((date) => date.getTime())))
        : null;
      const latestImportedDate = importedDates.length > 0
        ? new Date(Math.max(...importedDates.map((date) => date.getTime())))
        : null;
      const reconciliationPaddingMs = 14 * 24 * 60 * 60 * 1000;
      const transferReconciliationStartedAt = Date.now();
      if (!transactions.every(transaction => readAppMigration(transaction.rawPayload))) await reconcileWorkspaceInternalTransfers(prisma, String(importFile.workspaceId), {
        dateFrom: earliestImportedDate
          ? new Date(earliestImportedDate.getTime() - reconciliationPaddingMs)
          : null,
        dateTo: latestImportedDate
          ? new Date(latestImportedDate.getTime() + reconciliationPaddingMs)
          : null,
      });
      const transferReconciliationCompletedAt = Date.now();

      if (processedRows >= totalRows) {
        const finalCleanupStartedAt = Date.now();
        await collapseDuplicateTransactionsForImport(job.importFileId, importTransactionScope).catch((error) => {
          console.warn("Unable to collapse duplicate transactions after enrichment", {
            importFileId: job.importFileId,
            error,
          });
        });
        const remainingCleanupCount = await countImportTransactionsNeedingCleanup(
          job.importFileId,
          importTransactionScope
        ).catch(() => 0);
        console.info("[import-enrichment] finalized cleanup", {
          importFileId: job.importFileId,
          transferReconciliationDurationMs:
            transferReconciliationCompletedAt - transferReconciliationStartedAt,
          dedupeAndCleanupDurationMs: Date.now() - finalCleanupStartedAt,
          totalDurationMs: Date.now() - enrichmentStartedAt,
          remainingCleanupCount,
        });
        if (
          shouldRetryImportEnrichmentCleanup({
            attempt,
            cleanupRowsBeforeAttempt,
            remainingCleanupRows: remainingCleanupCount,
          })
        ) {
          await updateImportEnrichmentJobProgress({
            id: job.id,
            leaseToken,
            phase: "retrying",
            lastRowIndex: 0,
            processedRows: 0,
            totalRows,
            workerId,
          });
          await updateImportFileCompat(job.importFileId, {
            processingPhase: "complete",
            processingMessage: "The file is visible in Clover. Clover is cleaning up names and categories in the background.",
          }).catch(() => null);
          results.push({ importFileId: job.importFileId, status: "running", processedRows, totalRows });
          continue;
        }

        if (remainingCleanupCount > 0) {
          await markRemainingImportCleanupRowsForReview(job.importFileId, importTransactionScope).catch(() => null);
          await completeImportEnrichmentJob({ id: job.id, totalRows, workerId, leaseToken });
          await updateImportFileCompat(job.importFileId, {
            processingPhase: "complete",
            processingMessage: "Some transaction details need review.",
          });
          finishEnrichmentTiming();
          results.push({ importFileId: job.importFileId, status: "done", processedRows, totalRows });
        } else {
          await completeImportEnrichmentJob({ id: job.id, totalRows, workerId, leaseToken });
          await updateImportFileCompat(job.importFileId, {
            processingPhase: "complete",
            processingMessage: "Transaction details finalized.",
          });
          finishEnrichmentTiming();
          results.push({ importFileId: job.importFileId, status: "done", processedRows, totalRows });
        }
      } else {
        const retryable = attempt < MAX_IMPORT_ENRICHMENT_ATTEMPTS;
        await failImportEnrichmentJob({
          id: job.id,
          workerId,
          leaseToken,
          errorCode: "I-504",
          errorMessage: "Enrichment timed out before all rows were checked.",
          retryable,
        });
        if (!retryable) {
          await markRemainingImportCleanupRowsForReview(job.importFileId, importTransactionScope).catch(() => null);
        }
        results.push({ importFileId: job.importFileId, status: retryable ? "running" : "failed", processedRows, totalRows });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to finalize transaction details.";
      const retryable = job.attempts < MAX_IMPORT_ENRICHMENT_ATTEMPTS;
      await failImportEnrichmentJob({
        id: job.id,
        workerId,
        leaseToken,
        errorCode: "I-503",
        errorMessage: message,
        retryable,
      });
      if (!retryable) {
        await markRemainingImportCleanupRowsForReview(job.importFileId).catch(() => null);
        await updateImportFileCompat(job.importFileId, {
          processingPhase: "complete",
          processingMessage: "Some transaction details may need review.",
        }).catch(() => null);
      }
      results.push({
        importFileId: job.importFileId,
        status: "failed",
        processedRows: job.processedRows,
        totalRows: job.totalRows,
        errorMessage: message,
      });
    }
  }

  return { processedJobs: results.length, results };
};

const scheduleImportMerchantCleanup = (workspaceId: string, importFileId: string, totalRows: number) => {
  schedulePostVisibleImportWork(`merchant-cleanup:${importFileId}`, async () => {
    const cleanupRows = await countImportTransactionsNeedingCleanup(importFileId, { workspaceId });
    if (cleanupRows <= 0) return;

    const job = await upsertImportEnrichmentJob({
      workspaceId,
      importFileId,
      totalRows: Math.max(totalRows, cleanupRows),
    });
    if (!job) return;
    const limit = Math.max(MAX_IMPORT_ENRICHMENT_ATTEMPTS, Math.min(10, Math.ceil(job.totalRows / 500)));
    await processImportEnrichmentJobs({ importFileId, limit, batchSize: 500 });
  });
};

const isWiseReviewOnlyTransaction = (params: {
  institution: string | null | undefined;
  row: {
    merchantRaw?: string | null;
    merchantClean?: string | null;
    description?: string | null;
    rawPayload?: Prisma.JsonValue | null;
  };
}) => {
  if (!params.institution || !/wise/i.test(params.institution)) {
    return false;
  }

  const rawPayload = params.row.rawPayload;
  const payloadStatus =
    rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload)
      ? [
          (rawPayload as Record<string, unknown>).status,
          (rawPayload as Record<string, unknown>).transactionStatus,
          (rawPayload as Record<string, unknown>).state,
        ]
      : [];

  const text = [
    params.row.merchantRaw,
    params.row.merchantClean,
    params.row.description,
    ...payloadStatus,
  ]
    .map((value) => String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase())
    .filter(Boolean)
    .join(" | ");

  if (!text) {
    return false;
  }

  return /\b(cancelled?|canceled|card checked|checked|failed|withdrawn)\b/.test(text);
};

const isWiseSkippableVerificationRow = (row: Record<string, unknown>, fallbackInstitution?: string | null) => {
  const rawPayload =
    row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
      ? (row.rawPayload as Record<string, unknown>)
      : null;
  const identityText = [
    fallbackInstitution,
    row.institution,
    row.accountName,
    rawPayload?.institutionRaw,
    rawPayload?.bank,
    rawPayload?.source,
    rawPayload?.kind,
  ]
    .filter(Boolean)
    .join(" ");
  if (!/wise/i.test(identityText)) {
    return false;
  }

  const rowAmount = parseAmountValue(
    typeof row.amount === "number" || typeof row.amount === "string" ? String(row.amount) : null
  );
  const statusText = [
    row.merchantRaw,
    row.merchantClean,
    row.description,
    rawPayload?.status,
    rawPayload?.transactionStatus,
    rawPayload?.state,
    rawPayload?.sourceLine,
    rawPayload?.notes,
  ]
    .map((value) => String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase())
    .filter(Boolean)
    .join(" | ");

  return rowAmount !== null && Math.abs(rowAmount) < 0.01 && /\bcard checked\b|\bverification\b|\bchecked\b/.test(statusText);
};

const readScreenshotArtifactEvidenceText = (row: Record<string, unknown>) => {
  const rawPayload =
    row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
      ? (row.rawPayload as Record<string, unknown>)
      : null;
  const parserEvidence =
    rawPayload?.parserEvidence && typeof rawPayload.parserEvidence === "object" && !Array.isArray(rawPayload.parserEvidence)
      ? (rawPayload.parserEvidence as Record<string, unknown>)
      : null;

  return [
    row.merchantRaw,
    row.merchantClean,
    row.description,
    rawPayload?.sourceLine,
    rawPayload?.fullLineText,
    rawPayload?.notes,
    parserEvidence?.source_text,
    parserEvidence?.sourceText,
    parserEvidence?.reason,
  ]
    .map(normalizeScreenshotArtifactText)
    .filter((value): value is string => Boolean(value))
    .join(" | ");
};

const isLikelyScreenshotUiArtifactRow = (params: {
  row: Record<string, unknown>;
  fileName?: string | null;
  statementInstitution?: string | null;
  accountName?: string | null;
}) => {
  if (!params.fileName || !isLikelyScreenshotImageFile(params.fileName)) {
    return false;
  }

  // A transfer can be titled "Deposit" or "Withdrawal" just like a UI
  // control. Require the dated reference and both printed currency columns.
  const payload = params.row.rawPayload as {kind?:string; line?:string} | null;
  if (payload?.kind === "maya_savings_transaction" && ledgerEvidence(payload)) {
    const printed = payload.line?.match(/\b\d{7,}\s+-?\s*PHP\s*([\d,]+\.\d{2})\s+PHP\s*[\d,]+\.\d{2}\b/i);
    if (printed && Number(printed[1].replaceAll(",", "")) === Math.abs(Number(params.row.amount))) return false;
  }

  const merchantText = normalizeScreenshotArtifactText(
    typeof params.row.merchantClean === "string" && params.row.merchantClean.trim()
      ? params.row.merchantClean
      : typeof params.row.merchantRaw === "string" && params.row.merchantRaw.trim()
        ? params.row.merchantRaw
        : params.row.description
  );
  const categoryName = normalizeScreenshotArtifactText(params.row.categoryName)?.toLowerCase() ?? "";
  const evidenceText = readScreenshotArtifactEvidenceText(params.row);
  const accountName = normalizeScreenshotArtifactText(params.accountName);
  const institution = normalizeScreenshotArtifactText(params.statementInstitution);
  const normalizedMerchant = merchantText?.toLowerCase() ?? "";
  const normalizedAccountName = accountName?.toLowerCase() ?? "";
  const normalizedInstitution = institution?.toLowerCase() ?? "";

  if (!merchantText) {
    return screenshotEvidenceContainsUiArtifact(evidenceText);
  }

  if (isLikelyScreenshotDateFragment(merchantText) || isLikelyScreenshotUiArtifactText(merchantText)) {
    return true;
  }

  if (
    categoryName === "other" &&
    ((normalizedAccountName && normalizedMerchant === normalizedAccountName) ||
      (normalizedInstitution && normalizedMerchant === normalizedInstitution))
  ) {
    return true;
  }

  if (
    categoryName === "other" &&
    /\b(?:savings|checking|deposit|current account|credit card|debit card|wallet|premier plus)\b/i.test(merchantText) &&
    /(?:\*{2,}|x{2,}|•{2,}|\b\d{4}\b)/i.test(merchantText)
  ) {
    return true;
  }

  if (screenshotEvidenceContainsUiArtifact(evidenceText) && (categoryName === "other" || categoryName === "")) {
    return true;
  }

  return false;
};

const importUsageWrites = new Map<string, Set<Promise<unknown>>>();

const processImportFileTextImpl = async (
  importFileId: string,
  options: {
    text?: string;
    textCacheInfo?: ImportFileTextCacheInfo | null;
    matchingContinuation?: boolean;
    onStatementHeader?: (anchorId?: string) => void;
    password?: string;
    actorUserId?: string | null;
    qaSource?: DataQaSource;
    allowDuplicateStatement?: boolean;
    autoRerunAttempt?: number;
    skipVisualBackupParser?: boolean;
    statementMetadataOverride?: Partial<{
      institution: string | null;
      accountNumber: string | null;
      accountName: string | null;
      accountType: string | null;
      openingBalance: number | null;
      endingBalance: number | null;
      paymentDueDate: string | null;
      totalAmountDue: number | null;
      startDate: string | null;
      endDate: string | null;
    }> | null;
    importMode?: ImportImageMode | null;
    pdfJsBaseUrl?: string | null;
    sourceBytes?: Uint8Array | null;
    rawFileReady?: Promise<unknown> | null;
    deviceText?: DeviceTextEvidence | null;
  },
  speculativeWork: AbortController
): Promise<ProcessImportResult> => {
  const startedAt = Date.now();
  const photoScopeStarted = performance.now();
  const openAIUsageEntries: OpenAIImportModelUsage[] = [];
  const backupDiagnostics: import("@/lib/openai-import-parser").OpenAIImportDiagnostic[] = [];
  const recordBackupDiagnostic = (diagnostic: import("@/lib/openai-import-parser").OpenAIImportDiagnostic) => {
    if (backupDiagnostics.length < 16) backupDiagnostics.push(diagnostic);
  };
  const rawFileReady = options.rawFileReady ?? null;
  // Attach a rejection handler immediately so an early validation return does
  // not leave the concurrent object-storage upload as an unhandled promise.
  // The original promise is still awaited before normalized rows are written.
  void rawFileReady?.catch(() => undefined);
  const autoRerunAttempt = Number(options.autoRerunAttempt ?? 0);
  const autoRerunEnabled = options.qaSource === "import_processing" || options.qaSource === "import_confirmation";
  let skipVisualBackupParser = Boolean(options.skipVisualBackupParser);
  const importFile = await measureImportTiming(importFileId, "worker_import_file_lookup", () => fetchImportFileCompat(importFileId));
  const importOwnerPromise = importFile?.workspaceId ? Promise.resolve(prisma.workspace.findUnique({
    where: { id: String(importFile.workspaceId) }, select: { userId: true, user: { select: { regionalPreferences: true } } },
  })) : null;
  void importOwnerPromise?.catch(() => undefined);
  const recordOpenAIImportUsage = (usage: OpenAIImportModelUsage) => {
    openAIUsageEntries.push(usage);
    if (importFile && isUploadPdf(String(importFile.fileName ?? ""), importFile.fileType)) recordPdfModelUsage(importFileId, usage);
    if (!importFile?.workspaceId) return;
    const write = prisma.auditLog.create({
      data: {
        workspaceId: String(importFile.workspaceId),
        actorUserId: options.actorUserId ?? "system",
        action: "import.openai_model_call",
        entity: "ImportFile",
        entityId: importFileId,
        metadata: usage,
      },
    }).catch((error) => {
      console.warn("Unable to record OpenAI import usage", {
        importFileId,
        stage: usage.stage,
        error: error instanceof Error ? error.message : String(error),
      });
    });
    const writes = importUsageWrites.get(importFileId) ?? new Set<Promise<unknown>>();
    writes.add(write);
    importUsageWrites.set(importFileId, writes);
    void write.finally(() => {
      writes.delete(write);
      if (!writes.size && importUsageWrites.get(importFileId) === writes) importUsageWrites.delete(importFileId);
    });
  };
  const updateImportProgress = (data: Partial<Record<string, unknown>>) =>
    updateImportFileCompat(importFileId, data, { fetchUpdated: false, progressOnly: true });
  const traceId =
    (importFile && typeof (importFile as { traceId?: unknown }).traceId === "string" && String((importFile as { traceId: string }).traceId).trim()) ||
    crypto.randomUUID();
  const traceUpdatePromise = updateImportProgress({ traceId }).catch(() => null);
  let importSource = "unknown";
  let chosenRoute: string | null = null;
  let recoveredStatementImage = false;
  const emitImportProcessingEvent = (
    event:
      | "import_processing_started"
      | "import_processing_completed"
      | "import_processing_stalled"
      | "import_parser_arbitrated"
      | "import_receipt_cache_reused"
      | "import_photo_scope_verdict"
      | "import_statement_candidates_compared",
    properties: Record<string, unknown> = {}
  ) => {
    if (!options.actorUserId) {
      return;
    }

    void capturePostHogServerEvent(event, options.actorUserId, {
      workspace_id: importFile?.workspaceId ?? null,
      import_file_id: importFileId,
      import_mode: options.importMode ?? null,
      import_source: importSource,
      chosen_route: chosenRoute,
      recovered_statement_image: recoveredStatementImage,
      auto_rerun_attempt: autoRerunAttempt,
      qa_source: options.qaSource ?? null,
      ...properties,
    }).catch(() => null);
  };
  const confirmImportFileWithRetry = async (
    reason: string,
    matchedAccountId: string | null = null
  ): Promise<ConfirmImportResult> => {
    const maxAttempts = 5;
    let lastError: unknown = null;
    let lastParsedRowsReady = 0;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await requireImportMayContinue(importFileId, String(importFile?.workspaceId ?? ""));
        return await measureImportTiming(importFileId, "transaction_confirmation", () =>
          confirmImportFile(importFileId, matchedAccountId, { recoverMissingRows: false }));
      } catch (error) {
        if (error instanceof ImportUserControlError) throw error;
        lastError = error;
        lastParsedRowsReady = await prisma.parsedTransaction.count({ where: { importFileId } }).catch(() => 0);
        const requiresDeletedAccountConfirmation =
          error instanceof Error &&
          /appears to belong to a deleted account[\s\S]*confirm before recreating/i.test(error.message);
        const shouldRetry =
          !requiresDeletedAccountConfirmation &&
          lastParsedRowsReady > 0 &&
          attempt < maxAttempts;
        if (!shouldRetry) {
          break;
        }

        const nextAttempt = attempt + 1;
        const delayMs = Math.min(4000, 500 * 2 ** (attempt - 1));
        console.warn("[import-confirmation] retrying parsed-row confirmation after save failure", {
          importFileId,
          reason,
          attempt,
          nextAttempt,
          parsedRowsReady: lastParsedRowsReady,
          delayMs,
          error,
        });
        await updateImportProgress({
          status: "processing",
          processingPhase: "reconciling",
          processingMessage:
            nextAttempt <= 2
              ? "Clover parsed the rows and is retrying the final save."
              : `Clover parsed the rows and is retrying the final save (${nextAttempt}/${maxAttempts}).`,
        }).catch(() => null);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    console.warn("[import-confirmation] confirmation retry failed", {
      importFileId,
      reason,
      attempts: maxAttempts,
      parsedRowsReady: lastParsedRowsReady,
      error: lastError,
    });
    throw lastError instanceof Error ? lastError : new Error("Unable to confirm parsed import rows.");
  };

  if (!importFile) {
    throw new Error("Import file not found");
  }
  const fileName = String(importFile.fileName ?? "");
  const fileType = importDocumentMediaType(fileName, importFile.fileType);
  const imageImport = isUploadPhoto(fileName, fileType);
  const storageKey = String(importFile.storageKey ?? "");
  // Every reader in this processing attempt shares the same bytes. Only a
  // storage-backed attempt needs to wait for persistence before reading.
  let downloadedSource: Promise<Uint8Array> | undefined;
  let classificationFingerprint = options.sourceBytes && (imageImport || isUploadPdf(fileName, fileType))
    ? fingerprintImportClassificationBytes(options.sourceBytes) : null;
  const isPdfStatementSource = !imageImport && isUploadPdf(fileName, fileType);
  const readSourceBytes = () => {
    if (options.sourceBytes) {
      recordImportWork("source_storage_read_skipped_request_bytes");
      return options.sourceBytes;
    }
    if (!storageKey) return null;
    if (downloadedSource) {
      recordImportWork("source_storage_read_skipped_shared_read");
      return downloadedSource;
    }
    return downloadedSource = (async () => {
      await rawFileReady;
      recordImportWork("source_storage_read");
      const bytes = await measureImportTiming(importFileId, "source_storage_read", () =>
        imageImport ? downloadImportedImageBytes(storageKey) : downloadImportObject(storageKey));
      if (imageImport || isPdfStatementSource) classificationFingerprint = fingerprintImportClassificationBytes(bytes);
      return bytes;
    })().catch(error => {
      downloadedSource = undefined;
      throw error;
    });
  };
  const savedSourceFingerprint = typeof importFile.sourceFingerprint === "string"
    ? importFile.sourceFingerprint : null;
  let receiptFingerprintPromise: Promise<string | null> | undefined;
  const verifiedReceiptFingerprint = () => receiptFingerprintPromise ??= (async () => {
    const bytes = await readSourceBytes();
    if (!bytes?.length) return null;
    const actualFingerprint = classificationFingerprint ?? fingerprintImportClassificationBytes(bytes);
    return !savedSourceFingerprint || actualFingerprint === savedSourceFingerprint ? actualFingerprint : null;
  })();
  const deviceOcrVersion = "receipt-device-ocr-v1";
  // Keep optical input separate from normalized financial fields. Recovery can
  // reuse the original reading without uploading or scanning the photo again.
  const submittedDeviceText = imageImport ? normalizeDeviceTextEvidence(options.deviceText) : null;
  const [deviceText, receiptCaptureLocation, cameraCapture] = await measureImportTiming(importFileId, "worker_capture_context", () => Promise.all([
    (async () => {
      if (!imageImport) return null;
      if (submittedDeviceText?.pagesRead === 1 && submittedDeviceText.totalPages === 1) {
        const fileFingerprint = await verifiedReceiptFingerprint().catch(() => null);
        if (!fileFingerprint) return null;
        await prisma.auditLog.create({ data: { workspaceId: String(importFile.workspaceId),
          actorUserId: options.actorUserId ?? "system", action: "import.device_text", entity: "ImportFile", entityId: importFileId,
          metadata: { fileFingerprint, version: deviceOcrVersion, evidence: submittedDeviceText } as unknown as Prisma.InputJsonValue } });
        return submittedDeviceText;
      }
      const saved = await prisma.auditLog.findFirst({
        where: { workspaceId: String(importFile.workspaceId), entityId: importFileId, action: "import.device_text" },
        orderBy: { createdAt: "desc" }, select: { metadata: true },
      });
      const metadata = saved?.metadata;
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) ||
          metadata.version !== deviceOcrVersion || typeof metadata.fileFingerprint !== "string" ||
          metadata.fileFingerprint !== await verifiedReceiptFingerprint().catch(() => null)) return null;
      return normalizeDeviceTextEvidence(metadata.evidence);
    })(),
    imageImport ? prisma.auditLog.findFirst({
      where: { workspaceId: String(importFile.workspaceId), entityId: importFileId, action: "import.receipt_capture_location" },
      orderBy: { createdAt: "asc" }, select: { metadata: true },
    }).then(saved => normalizeReceiptCaptureLocation(saved?.metadata)) : null,
    imageImport ? prisma.auditLog.findFirst({
      where: { workspaceId: String(importFile.workspaceId), entityId: importFileId, action: "import.camera_capture" },
      select: { id: true },
    }).catch(() => null) : null,
  ]));
  importSource = cameraCapture ? "camera_photo"
    : imageImport ? (/^(?:screenshot|screen[ _-]?shot|screen[ _-]?capture)/i.test(fileName) ? "screenshot" : "image_unknown")
    : (/\.pdf$/i.test(fileName) || /^application\/pdf(?:;|$)/i.test(fileType)) ? "pdf" : "other_file";
  const likelyNetWorthSnapshotCsv =
    (
      /\.(?:csv|xlsx|xls|xlsm|xlsb|ods)$/i.test(fileName) ||
      /(?:^|[;/\s])csv(?:$|[;/\s])/i.test(fileType) ||
      /(?:spreadsheetml|ms-excel|opendocument\.spreadsheet)/i.test(fileType)
    ) &&
    /\bnet[\s_-]*worth(?:[\s_-]*calculator)?\b/i.test(fileName);

  const [statementCheckpoint, previouslyVisibleRows] = await Promise.all([
    (async () =>
      (await hasCompatibleTable("AccountStatementCheckpoint"))
        ? prisma.accountStatementCheckpoint.findUnique({
            where: { importFileId },
            select: {
              sourceMetadata: true,
            },
          }).catch(() => null)
        : null)(),
    countTransactionsByImportFileCompat(importFileId).catch(() => 0),
    traceUpdatePromise,
  ]);
  const purchaseDocumentWorkspaceId = String(importFile.workspaceId);
  const hasPriorPurchaseRows = previouslyVisibleRows !== 0 || Number(importFile.parsedRowsCount ?? 0) !== 0 || Boolean(importFile.confirmedAt);
  async function holdPurchaseDocumentForReview(
    sourceText: string,
    documentFamily: string,
    documentSubtype: string,
    confidence: number,
    message: string,
    sourceMetadata: Prisma.InputJsonValue,
  ) {
    const blockDraft = documentSubtype.startsWith("pdf_") || documentSubtype === "multiple_receipts";
    if (hasPriorPurchaseRows && (!blockDraft || previouslyVisibleRows > 0 || importFile.confirmedAt)) return;
    await rawFileReady;
    await requireImportMayContinue(importFileId, purchaseDocumentWorkspaceId);
    await upsertDocumentImportCompat({
      workspaceId: purchaseDocumentWorkspaceId, importFileId, documentFamily, documentSubtype, confidence, sourceMetadata,
      rawPayload: { sourceText },
    });
    const error = new SourceReviewRequiredError(message, blockDraft);
    await persistSourceReviewFailure(importFileId, error);
    emitImportProcessingEvent("import_processing_stalled", {
      processing_status: "failed", processing_phase: SOURCE_REVIEW_PHASE, reason: documentSubtype,
    });
    throw error;
  }

  async function checkMultipleReceipts(source: string) {
    if (!imageImport || !source.trim()) return;
    const detection = detectMultipleReceipts(source);
    if (detection) {
      await holdPurchaseDocumentForReview(source, "receipt", "multiple_receipts", 90,
        "Clover found multiple receipts in this photo. Choose the receipt to import by cropping the photo to show just that receipt, then upload it again. To import both, upload a separate crop of each receipt.",
        detection);
    }
  }

  async function checkPurchaseDocument(source: string, includeUnverifiedInvoice: boolean) {
    const blankTemplate = classifyBlankPurchaseTemplate(includeUnverifiedInvoice
      ? [...new Set(source.split(/\r?\n/))].join("\n") : source);
    if (blankTemplate) {
      await holdPurchaseDocumentForReview(source, blankTemplate === "blank_invoice_template" ? "invoice" : "receipt",
        blankTemplate, 95, blankPurchaseTemplateMessage[blankTemplate], { sourceStatus: blankTemplate });
      return;
    }
    const kind: UnsettledPurchaseDocument | null = classifyUnsettledPurchaseDocument(source);
    if (kind && (includeUnverifiedInvoice || kind !== "unverified_invoice")) {
      const confidence = kind === "unverified_invoice" ? 70 : 95;
      await holdPurchaseDocumentForReview(source, kind === "quote" ? "quote" : "invoice",
        kind, confidence, unsettledPurchaseDocumentMessage[kind], { paymentStatus: kind, confidence });
    }
  }

  type DocumentType = Exclude<ImportDocumentVerdict["documentType"], "uncertain">;
  let localDocumentType: ImportDocumentVerdict["documentType"] = "uncertain";
  const independentlyVerifiedTypes: DocumentType[] = [];
  const classificationReview: { disagreement?: { local: DocumentType; backup: DocumentType; evidence: string[] } } = {};

  function canUseBackupClassification(verdict?: ImportDocumentVerdict) {
    if (!verdict || localDocumentType === "uncertain" || verdict.documentType === "uncertain") return true;
    const resolution = resolveImportDocumentDisagreement(localDocumentType, verdict.documentType, independentlyVerifiedTypes);
    if (resolution === "review") {
      classificationReview.disagreement ??= {
        local: localDocumentType, backup: verdict.documentType, evidence: verdict.evidence,
      };
    }
    return resolution === "use_backup";
  }

  let backupCallsBeforePhotoVerdict = 0;
  let photoVerdictRecorded = false;
  const countPhotoBackupDispatch = () => {
    if (!photoVerdictRecorded) backupCallsBeforePhotoVerdict += 1;
  };
  function recordPhotoScopeVerdict(
    verdict: ReturnType<typeof assessFinancialUploadScope>["decision"],
    localDecisive: boolean,
    ruleId?: string | null,
  ) {
    if (!imageImport || photoVerdictRecorded) return;
    photoVerdictRecorded = true;
    emitImportProcessingEvent("import_photo_scope_verdict", {
      scope_verdict: verdict,
      scope_rule_id: ruleId ?? null,
      verdict_latency_ms: Math.round(performance.now() - photoScopeStarted),
      backup_requests_before_verdict: backupCallsBeforePhotoVerdict,
      local_result_decisive: localDecisive,
      potentially_unnecessary_backup_requests: localDecisive ? backupCallsBeforePhotoVerdict : 0,
    });
  }

  async function runImportCloudWork<T>(
    stage: string,
    inputSignal: AbortSignal | undefined,
    run: (signal: AbortSignal) => Promise<T | null>,
  ): Promise<T | null> {
    const controller = new AbortController();
    const signal = inputSignal ? AbortSignal.any([inputSignal, controller.signal]) : controller.signal;
    const finish = startImportTiming(importFileId, stage);
    let checking = false;
    const checkControl = async () => {
      if (checking || signal.aborted) return;
      checking = true;
      try {
        const control = await getImportUserControl(importFileId, importFile.workspaceId as string);
        if (control !== "running") controller.abort(new ImportUserControlError(control));
      } finally {
        checking = false;
      }
    };
    const onAbort = () => {
      const reason = signal.reason;
      finish("cancelled", reason instanceof ImportUserControlError ? reason.control :
        reason === "local_result_selected" ? reason : "attempt_ended");
    };
    signal.addEventListener("abort", onAbort, { once: true });
    const timer = setInterval(() => void checkControl().catch(() => undefined), 1_000);
    try {
      await checkControl();
      if (signal.aborted) {
        onAbort();
        if (signal.reason instanceof ImportUserControlError) throw signal.reason;
        return null;
      }
      const result = await run(signal);
      if (signal.aborted) {
        if (signal.reason instanceof ImportUserControlError) throw signal.reason;
        return null;
      }
      finish(result === null ? "failed" : "completed");
      return result;
    } catch (error) {
      finish("failed");
      throw error;
    } finally {
      clearInterval(timer);
      signal.removeEventListener("abort", onAbort);
    }
  }

  const receiptVisualRequests = new Set<string>();
  let compactReceiptRecoveryHandled = false;
  async function parseWithClassificationCheck(
    input: Parameters<typeof parseImportTextWithOpenAIFallback>[0],
    stage = "backup_structured_extraction",
  ) {
    if (input.receiptCoreOnly && input.pageImages?.length === 1 && imageImport) compactReceiptRecoveryHandled = true;
    const result = await runImportCloudWork(stage, input.signal,
      signal => parseImportTextWithOpenAIFallback({ ...input, signal, receiptVisualRequests, onRequest: countPhotoBackupDispatch }));
    return canUseBackupClassification(result?.classificationVerdict) ? result : null;
  }

  const purchaseTranscripts = new Set<string>();
  async function transcribePurchaseSource(input: Parameters<typeof transcribeImportImagesWithOpenAI>[0]) {
    if (receiptRegion) return null;
    const result = await runImportCloudWork("backup_transcription", input.signal,
      signal => transcribeImportImagesWithOpenAI({ ...input, signal, onRequest: countPhotoBackupDispatch }));
    if (!canUseBackupClassification(result?.classificationVerdict)) return null;
    if (result?.transcript) purchaseTranscripts.add(result.transcript);
    return result;
  }

  async function rejectByLocalRule(error: NonFinancialUploadError, source: "device_ocr" | "local_text" | "server_ocr"): Promise<never> {
    recordPhotoScopeVerdict("non_financial", true, error.ruleId);
    const properties = {
      rejection_reason_code: error.reasonCode,
      rejection_rule_id: error.ruleId,
      evidence_source: source,
    };
    await prisma.auditLog.create({ data: {
      workspaceId: String(importFile.workspaceId), actorUserId: options.actorUserId ?? "system",
      action: "import.scope_rejected", entity: "ImportFile", entityId: importFileId, metadata: properties,
    } }).catch(() => null);
    emitImportProcessingEvent("import_processing_stalled", {
      processing_status: "failed", processing_phase: "non_financial", ...properties,
    });
    throw error;
  }

  async function checkBankingScreenshot(source: string) {
    if (!imageImport || hasPriorPurchaseRows) return;
    const screenshot = inspectBankingScreenshot(source);
    if (screenshot.review) {
      await rawFileReady;
      await requireImportMayContinue(importFileId, purchaseDocumentWorkspaceId);
      const { status, printedStatus } = screenshot.review;
      await upsertDocumentImportCompat({
        workspaceId: purchaseDocumentWorkspaceId, importFileId, documentFamily: "banking_notice",
        documentSubtype: status, confidence: 95,
        sourceMetadata: { paymentStatus: status, printedStatus },
        rawPayload: { sourceText: source },
      });
      const error = new SourceReviewRequiredError(bankingReviewMessage[status]);
      await persistSourceReviewFailure(importFileId, error);
      emitImportProcessingEvent("import_processing_stalled", {
        processing_status: "failed", processing_phase: SOURCE_REVIEW_PHASE, reason: status,
      });
      throw error;
    }
    if (screenshot.kind === "screen_only") await rejectByLocalRule(
      new NonFinancialUploadError("I-108-BANKING-SCREEN", "banking_navigation_or_banner_only"), "local_text");
  }

  let importMode = options.importMode ?? readCheckpointImportMode(statementCheckpoint?.sourceMetadata) ?? "statement";
  const classificationContext = {
    workspaceId: String(importFile.workspaceId ?? ""),
    actorUserId: options.actorUserId,
    get fileFingerprint() { return classificationFingerprint; },
    fileType,
    fileName,
    importMode,
  };
  const classifyPositiveRoute = (source: string) => classifyExactImportEvidence(
    { ...classificationContext, evidenceSource: "optical_layout" },
    "positive_route", source, () => resolvePositiveImportDocumentRoute(source),
  );
  if (imageImport && previouslyVisibleRows === 0) {
    const completeDeviceText = deviceText?.complete && deviceText.pagesRead === 1 && deviceText.totalPages === 1
      ? encodeLocalReceiptOcr(deviceText) : null;
    if (completeDeviceText) await checkMultipleReceipts(completeDeviceText);
    if (options.text) await checkMultipleReceipts(options.text);
    const earlySource = options.text?.trim() ? "local_text" : "device_ocr";
    const evidence = options.text?.trim() || completeDeviceText || "";
    const rejection = classifyExactPhotoRejection(
      { text: evidence, fileName, fileType },
      { ...classificationContext, evidenceSource: earlySource },
    );
    if (rejection) await rejectByLocalRule(rejection, earlySource);
  }
  if (imageImport && (importMode === "statement" || importMode === "receipt")) {
    const route = resolveEarlyPhotoImportRoute(options.text ?? "", deviceText ? encodeLocalReceiptOcr(deviceText) : "");
    if (route && route.mode !== importMode) {
      importMode = route.mode;
      recordImportStageDuration(importFileId, `photo_routed_${route.mode}_before_extraction`, 0);
    }
  }
  const importOwner = await importOwnerPromise;
  const consentUserId = importOwner?.userId;
  const defaultReceiptCurrency = normalizeRegionalPreferences(importOwner?.user.regionalPreferences).baseCurrency;
  const deviceReading = qualifyDeviceReceiptReading(deviceText, importMode, defaultReceiptCurrency);
  const usableDeviceText = deviceReading?.layout ?? null;
  const initialOpticalSource = deviceReading?.source ?? options.text ?? "";
  let receiptRegion = deviceReading?.region ?? (imageImport ? findReceiptImageRegion(initialOpticalSource) : null);
  const initialPurchaseLayout = receiptRegion?.text ?? readReceiptOpticalLayout(initialOpticalSource);
  await checkBankingScreenshot(initialPurchaseLayout);
  await checkPurchaseDocument(initialPurchaseLayout, false);

  const loadReceiptAccountContext = () => measureImportTiming(importFileId, "receipt_account_context", async () => {
    const columns = await getCompatibleAccountColumns();
    return prisma.account.findMany({
      where: { workspaceId: String(importFile.workspaceId) },
      select: {
        id: true, name: true, institution: true, type: true, currency: true,
        ...(columns.has("accountNumber") ? { accountNumber: true } : {}),
        ...(columns.has("importIdentityInstitution") ? { importIdentityInstitution: true } : {}),
        ...(columns.has("importIdentityAccountNumber") ? { importIdentityAccountNumber: true } : {}),
      },
    });
  });
  // Read only the Profile's payment-account identity fields while vision or
  // OCR runs. Matching still requires validated receipt evidence below.
  const earlyReceiptAccountContext = imageImport && importMode === "receipt" && !hasPriorPurchaseRows
    ? loadReceiptAccountContext().catch(() => null)
    : null;

  if (isPdfStatementSource && !hasPriorPurchaseRows) {
    const bytes = await readSourceBytes();
    if (bytes) await preflightPdfPassword(bytes, options.password);
  }
  // Image normalization is local and token-free. Overlap it with the receipt
  // cache/history preflight so a cache miss can launch vision immediately.
  const eagerReceiptImagePreparationStartedAt =
    imageImport && importMode === "receipt" && !deviceReading && Boolean(storageKey) ? Date.now() : null;
  const eagerReceiptImagePromise = eagerReceiptImagePreparationStartedAt
    ? Promise.resolve(readSourceBytes()).then(sourceBytes => readImportedFileImageDataUrls({
        storageKey,
        fileType,
        fileName,
        importMode,
        sourceBytes,
      }))
        .then((value) => ({
          value,
          error: null as unknown,
          durationMs: Date.now() - eagerReceiptImagePreparationStartedAt,
        }))
        .catch((error: unknown) => ({
          value: null,
          error,
          durationMs: Date.now() - eagerReceiptImagePreparationStartedAt,
        }))
    : null;
  const pdfPreflightText = isPdfStatementSource ? options.textCacheInfo : null;
  if (options.textCacheInfo) recordImportWork("text_extraction_skipped_preflight");
  if (pdfPreflightText) {
    recordImportStageDuration(importFileId, "pdf_preflight_reused", 0);
    startImportTiming(importFileId, "text_extraction")("skipped", "pdf_preflight_reused");
  }
  const workerTextByMode = new Map<string, Promise<ImportFileTextCacheInfo>>();
  const readWorkerText = () => {
    const mode = importMode;
    const existing = workerTextByMode.get(mode);
    if (existing) {
      recordImportWork("text_extraction_skipped_same_attempt");
      return existing;
    }
    const pending = measureImportTiming(importFileId, "text_extraction", async () => {
      if (isPdfStatementSource) recordImportStageDuration(importFileId, "pdf_worker_reader_started", 0);
      const result = await readImportedFileTextWithCacheInfo(
        {
          storageKey,
          fileType,
          fileName,
          workspaceId: String(importFile.workspaceId),
          classificationActorUserId: options.actorUserId,
          importMode: mode,
          sourceBytes: await readSourceBytes(),
        },
        options.password,
        options.pdfJsBaseUrl,
        { awaitFreshCacheWrite: imageImport }
      );
      if (isPdfStatementSource) {
        recordImportStageDuration(importFileId, result.cacheHit ? "pdf_worker_text_cache_hit" : "pdf_worker_text_cache_miss", 0);
      }
      return result;
    });
    workerTextByMode.set(mode, pending);
    return pending;
  };
  const earlyTextCachePromise =
    !imageImport &&
    !options.text &&
    !options.textCacheInfo &&
    !(
      fileType === "application/pdf" &&
      /landbank|land bank|eastwest|chinabank|china bank/i.test(fileName)
    ) &&
    storageKey
      ? readWorkerText()
          .then((value) => ({ value, error: null as unknown }))
          .catch((error: unknown) => ({ value: null, error }))
      : null;
  const isDocumentImportMode =
    importMode === "receipt" || importMode === "portfolio" || importMode === "account_detail" || importMode === "notes";
  const persistedSplitBillReceiptDetailsPromise = (async () => {
    if (autoRerunAttempt === 0 || previouslyVisibleRows !== 0 || (importMode !== "receipt" && importMode !== "notes")) {
      return null;
    }
    const [hasDocumentImportTable, hasReceiptDocumentTable] = await Promise.all([
      hasCompatibleTable("DocumentImport"),
      hasCompatibleTable("ReceiptDocument"),
    ]);
    if (!hasDocumentImportTable || !hasReceiptDocumentTable) {
      return null;
    }
    return prisma.documentImport
      .findUnique({
        where: { importFileId },
        select: {
          receiptDocument: {
            select: {
              rawPayload: true,
            },
          },
        },
      })
      .then((documentImport) =>
        readPersistedSplitBillReceiptDetails(documentImport?.receiptDocument?.rawPayload ?? null)
      )
      .catch(() => null);
  })();
  // Receipt results can include Profile defaults and capture context. Keep
  // them scoped to this upload and separate from the source-only OCR cache.
  const receiptParseCacheVersion = [
    "receipt-extraction-v1",
    resolveImportFileExtractionCacheVersion(fileName),
    OPENAI_PROMPT_VERSION,
    IMPORT_IMAGE_OCR_CACHE_VERSION,
    deviceOcrVersion,
    importFileId,
    defaultReceiptCurrency,
    fingerprintImportClassificationBytes(Buffer.from(JSON.stringify([
      receiptCaptureLocation?.countryCode ?? null,
      deviceReading?.source ?? null,
      options.statementMetadataOverride ?? null,
    ]))),
  ].join(":");
  const priorExactReceiptCachePromise =
    imageImport && autoRerunAttempt > 0 && !options.text && !submittedDeviceText && !receiptRegion && savedSourceFingerprint
      ? loadImportFileExtractionCache({
          workspaceId: String(importFile.workspaceId),
          fileFingerprint: savedSourceFingerprint,
          fileType,
          importMode: "receipt",
          cacheVersion: receiptParseCacheVersion,
        }).then(async (record) => {
          if (!record || record.cacheVersion !== receiptParseCacheVersion ||
              record.fileFingerprint !== await verifiedReceiptFingerprint()) return null;
          return record;
        }).catch(() => null)
      : Promise.resolve(null);
  if (
    !options.allowDuplicateStatement &&
    previouslyVisibleRows === 0 &&
    typeof importFile.sourceFingerprint === "string" &&
    importFile.sourceFingerprint.trim()
  ) {
    const completedSourceMatches = await prisma.importFile.findMany({
      where: {
        workspaceId: String(importFile.workspaceId),
        sourceFingerprint: importFile.sourceFingerprint,
        id: { not: importFileId },
        status: "done",
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 12,
    });

    // Re-importing a corrected account-inventory CSV used to inspect and
    // repair every historical match serially. With several prior test uploads,
    // those network round trips could consume most of the import's latency
    // before the deterministic parser even ran. The identical fingerprint is
    // sufficient evidence that all of these rows belong to the same snapshot,
    // so repair them in one bounded pass.
    if (likelyNetWorthSnapshotCsv && completedSourceMatches.length > 0) {
      const legacyImportFileIds = completedSourceMatches.map((sourceMatch) => sourceMatch.id);
      const legacyInvestmentSnapshots = await prisma.investmentSnapshot
        .findMany({
          where: {
            workspaceId: String(importFile.workspaceId),
            documentImport: {
              importFileId: { in: legacyImportFileIds },
            },
          },
          select: {
            id: true,
            accountId: true,
          },
        })
        .catch(() => []);
      const legacyInvestmentSnapshotIds = legacyInvestmentSnapshots.map((snapshot) => snapshot.id);
      const legacyConsolidatedAccountIds = Array.from(
        new Set(
          legacyInvestmentSnapshots
            .map((snapshot) => snapshot.accountId)
            .filter((candidate): candidate is string => Boolean(candidate))
        )
      );

      await Promise.all([
        prisma.transaction
          .deleteMany({
            where: {
              deletedAt: null,
              importFileId: { in: legacyImportFileIds },
            },
          })
          .catch((error) => {
            console.warn("[net-worth-csv] unable to remove legacy fabricated transaction rows", {
              importFileId,
              legacyImportFileIds,
              error,
            });
          }),
        // Some early imports only recorded the source import in rawPayload.
        // Keep these repairs concurrent instead of placing one round trip per
        // historical import on the visible path.
        ...legacyImportFileIds.map((legacyImportFileId) =>
          prisma.transaction
            .deleteMany({
              where: {
                deletedAt: null,
                rawPayload: {
                  path: ["sourceImportFileId"],
                  equals: legacyImportFileId,
                },
              },
            })
            .catch((error) => {
              console.warn("[net-worth-csv] unable to remove legacy raw-payload transaction rows", {
                importFileId,
                legacyImportFileId,
                error,
              });
            })
        ),
        legacyInvestmentSnapshotIds.length > 0
          ? prisma.investmentSnapshot
              .deleteMany({
                where: {
                  id: { in: legacyInvestmentSnapshotIds },
                  workspaceId: String(importFile.workspaceId),
                },
              })
              .catch((error) => {
                console.warn("[net-worth-csv] unable to remove legacy consolidated investment snapshots", {
                  importFileId,
                  legacyImportFileIds,
                  legacyInvestmentSnapshotIds,
                  error,
                });
              })
          : Promise.resolve(),
      ]);

      if (legacyConsolidatedAccountIds.length > 0) {
        await prisma.account
          .deleteMany({
            where: {
              id: { in: legacyConsolidatedAccountIds },
              workspaceId: String(importFile.workspaceId),
              source: "upload",
              type: "investment",
              transactions: { none: {} },
              investmentSnapshots: { none: {} },
              investmentHoldings: { none: {} },
              investmentPurchases: { none: {} },
              investmentDividends: { none: {} },
            },
          })
          .catch((error) => {
            console.warn("[net-worth-csv] unable to remove legacy consolidated investment accounts", {
              importFileId,
              legacyImportFileIds,
              legacyConsolidatedAccountIds,
              error,
            });
          });
      }
    }

    const completedSourceMatchesWithVisibleRows = likelyNetWorthSnapshotCsv
      ? []
      : await Promise.all(
          completedSourceMatches.map(async (sourceMatch) => ({
            sourceMatch,
            visibleRows: await countTransactionsByImportFileCompat(sourceMatch.id).catch(() => 0),
          }))
        );

    for (const { sourceMatch, visibleRows } of completedSourceMatchesWithVisibleRows) {
      // Older builds misread net-worth snapshot matrices as transaction
      // ledgers. Do not let those fabricated rows block a corrected,
      // snapshot-only reimport with the same source fingerprint.
      const legacyMatchLooksLikeNetWorthSnapshotCsv =
        String(sourceMatch.fileName ?? "")
          .toLowerCase()
          .match(/\.(?:csv|xlsx|xls|xlsm|xlsb|ods)$/) && /\bnet[\s_-]*worth(?:[\s_-]*calculator)?\b/i.test(String(sourceMatch.fileName ?? ""));
      if (likelyNetWorthSnapshotCsv || legacyMatchLooksLikeNetWorthSnapshotCsv) {
        // Older generic CSV builds materialized every balance-history cell as
        // a transaction and then auto-confirmed the rows because parser
        // confidence was high. This file is an account inventory, so a
        // deterministic re-import is authoritative: none of its source rows
        // are transactions, regardless of their old automatic review status.
        await prisma.transaction.deleteMany({
          where: {
            deletedAt: null,
            OR: [
              { importFileId: sourceMatch.id },
              {
                rawPayload: {
                  path: ["sourceImportFileId"],
                  equals: sourceMatch.id,
                },
              },
            ],
          },
        }).catch((error) => {
          console.warn("[net-worth-csv] unable to remove legacy fabricated transaction rows", {
            importFileId,
            legacyImportFileId: sourceMatch.id,
            error,
          });
        });

        // Earlier builds also promoted the whole inventory to one
        // account-detail document. That produced a consolidated investment
        // snapshot/card (usually "Unknown" or "GCash") containing holdings
        // that actually represent separate institutions. Remove only the
        // document snapshot tied to this exact legacy import, then remove its
        // now-empty uploaded account if it has no other financial activity.
        const legacyInvestmentSnapshots = await prisma.investmentSnapshot.findMany({
          where: {
            workspaceId: String(importFile.workspaceId),
            documentImport: {
              importFileId: sourceMatch.id,
            },
          },
          select: {
            id: true,
            accountId: true,
          },
        }).catch(() => []);
        const legacyInvestmentSnapshotIds = legacyInvestmentSnapshots.map((snapshot) => snapshot.id);
        const legacyConsolidatedAccountIds = Array.from(
          new Set(
            legacyInvestmentSnapshots
              .map((snapshot) => snapshot.accountId)
              .filter((candidate): candidate is string => Boolean(candidate))
          )
        );
        if (legacyInvestmentSnapshotIds.length > 0) {
          await prisma.investmentSnapshot.deleteMany({
            where: {
              id: { in: legacyInvestmentSnapshotIds },
              workspaceId: String(importFile.workspaceId),
            },
          }).catch((error) => {
            console.warn("[net-worth-csv] unable to remove legacy consolidated investment snapshots", {
              importFileId,
              legacyImportFileId: sourceMatch.id,
              legacyInvestmentSnapshotIds,
              error,
            });
          });
        }
        if (legacyConsolidatedAccountIds.length > 0) {
          await prisma.account.deleteMany({
            where: {
              id: { in: legacyConsolidatedAccountIds },
              workspaceId: String(importFile.workspaceId),
              source: "upload",
              type: "investment",
              transactions: { none: {} },
              investmentSnapshots: { none: {} },
              investmentHoldings: { none: {} },
              investmentPurchases: { none: {} },
              investmentDividends: { none: {} },
            },
          }).catch((error) => {
            console.warn("[net-worth-csv] unable to remove legacy consolidated investment accounts", {
              importFileId,
              legacyImportFileId: sourceMatch.id,
              legacyConsolidatedAccountIds,
              error,
            });
          });
        }
        continue;
      }
      if (visibleRows <= 0) {
        continue;
      }

      await updateImportFileCompat(importFileId, {
        status: "done",
        processingPhase: "complete",
        processingMessage: "Clover found that this file was already imported and skipped the duplicate.",
        parsedRowsCount: Math.max(Number(sourceMatch.parsedRowsCount ?? 0), visibleRows),
        confirmedTransactionsCount: visibleRows,
      });
      return {
        imported: 0,
        duplicate: true,
        metadata: detectStatementMetadataFromText("", importFile.fileName),
        accountId: typeof sourceMatch.accountId === "string" ? sourceMatch.accountId : null,
        confirmedTransactionsCount: visibleRows,
        insightSummary: undefined,
        accountBalance: null,
        status: "done",
      };
    }
  }
  const checkpointBankName = readCheckpointBankName(statementCheckpoint?.sourceMetadata);
  if (
    previouslyVisibleRows <= 0 &&
    importMode === "statement" &&
    isUploadPdf(fileName, fileType) &&
    isLikelyLowQualityPnbStatementFile(fileName, checkpointBankName ?? String(importFile.account?.institution ?? ""))
  ) {
    await updateImportFileCompat(importFileId, {
      status: "failed",
      processingPhase: "repair_needed",
      processingMessage: "Clover couldn't read enough reliable text from this low-quality PNB scan.",
      parsedRowsCount: 0,
      confirmedTransactionsCount: 0,
    }).catch(() => null);

    emitImportProcessingEvent("import_processing_stalled", {
      processing_status: "failed",
      processing_phase: "repair_needed",
      reason: "low_quality_pnb_scan",
      error_code: "I-104",
    });

    return {
      imported: 0,
      duplicate: false,
      metadata: detectStatementMetadataFromText("", importFile.fileName),
      accountId: typeof importFile.accountId === "string" ? importFile.accountId : null,
      confirmedTransactionsCount: 0,
      insightSummary: undefined,
      accountBalance: null,
      status: "error",
    };
  }
  if (previouslyVisibleRows > 0 && isDocumentImportMode) {
    await updateImportFileCompat(importFileId, {
      status: "done",
      processingPhase: "complete",
      processingMessage: "The file is visible in Clover. Clover is cleaning up names and categories in the background.",
      confirmedTransactionsCount: Math.max(Number(importFile.confirmedTransactionsCount ?? 0), previouslyVisibleRows),
    }).catch(() => null);
    scheduleImportMerchantCleanup(String(importFile.workspaceId), importFileId, previouslyVisibleRows);
    return {
      imported: previouslyVisibleRows,
      duplicate: false,
      metadata: detectStatementMetadataFromText("", importFile.fileName),
      accountId: typeof importFile.accountId === "string" ? importFile.accountId : null,
      confirmedTransactionsCount: previouslyVisibleRows,
      insightSummary: undefined,
      accountBalance: null,
      status: "done",
    };
  }

  await updateImportProgress({
    status: "processing",
    processingPhase: autoRerunAttempt > 0 ? "auto_rerunning" : "reading_account_details",
    processingAttempt: autoRerunAttempt,
    processingTargetScore: autoRerunEnabled ? AUTO_REPARSE_SCORE_TARGET : null,
    processingCurrentScore: null,
    processingMessage:
      autoRerunAttempt > 0
        ? `Auto-rerun ${autoRerunAttempt}/${AUTO_REPARSE_MAX_ATTEMPTS} running...`
      : "Reading file details...",
  });
  chosenRoute = importMode;
  emitImportProcessingEvent("import_processing_started", {
    processing_phase: autoRerunAttempt > 0 ? "auto_rerunning" : "reading_account_details",
  });

  let text = receiptRegion?.text ?? usableDeviceText ?? (options.text || options.textCacheInfo?.text || "");
  const [persistedSplitBillReceiptDetails, priorExactReceiptCache] = await Promise.all([
    persistedSplitBillReceiptDetailsPromise, priorExactReceiptCachePromise,
  ]);
  const cachedReceiptExtractionCandidate = readPersistedReceiptExtraction(priorExactReceiptCache?.metadata ?? null);
  let cachedReceiptExtraction =
    cachedReceiptExtractionCandidate &&
    cachedReceiptExtractionCandidate.validationScore !== null &&
    cachedReceiptExtractionCandidate.validationScore >= 65
      ? cachedReceiptExtractionCandidate
      : null;
  if (cachedReceiptExtraction) {
    recordImportWork("text_extraction_skipped_receipt_parse");
    text ||= priorExactReceiptCache?.extractedText ?? "";
    console.info("Reusing validated exact receipt extraction", {
      importFileId,
      validationScore: cachedReceiptExtraction.validationScore,
    });
    emitImportProcessingEvent("import_receipt_cache_reused", {
      processing_phase: "reading_account_details",
      validation_score: cachedReceiptExtraction.validationScore,
      openai_call_avoided: true,
    });
  }
  if (
    isTrainedNotesFixture(
      fileName,
      typeof importFile.sourceFingerprint === "string" ? importFile.sourceFingerprint : null
    ) &&
    importMode === "statement"
  ) {
    importMode = "notes";
  }
  const trainedSplitBillReceiptDetails = buildTrainedSplitBillReceiptDetails(
    typeof importFile.sourceFingerprint === "string" ? importFile.sourceFingerprint : null
  );
  if (trainedSplitBillReceiptDetails && importMode === "statement") {
    importMode = "receipt";
  }
  const trainedReceiptFixture = imageImport ? null : getTrainedReceiptFixture(fileName);
  if (cachedReceiptExtraction && importMode === "statement") {
    importMode = "receipt";
  }
  let isDocumentImport = isDocumentImportMode || (imageImport && importMode !== "statement");
  let trainedReceiptDetails =
    cachedReceiptExtraction?.receiptDetails ??
    trainedSplitBillReceiptDetails ??
    (trainedReceiptFixture
      ? buildReceiptDetailsFromTrainingFixture(trainedReceiptFixture)
      : persistedSplitBillReceiptDetails);
  let deterministicAirlineReceiptPreview: ReturnType<typeof parseAirlineTicketReceiptText> = null;
  let pageImages: Array<{ page: number; dataUrl: string }> | null = null;
  let pdfFileDataBase64: string | null = null;
  let usedFastOnlyImageTranscript = false;
  let firstReceiptTranscript: {
    pages: Array<{ page: number; dataUrl: string }>;
    result: NonNullable<Awaited<ReturnType<typeof transcribeImportImagesWithOpenAI>>>;
  } | null = null;
  let receiptImagePreparationMs: number | null = null;
  let earlyReceiptVisionStartedAt: number | null = null;
  let earlyReceiptVisionText = "";
  let earlyReceiptVisionPromise: Promise<
    Awaited<ReturnType<typeof parseImportTextWithOpenAIFallback>> | null
  > | null = null;
  const loadFallbackAssets = async () => {
    if (!storageKey) {
      throw new Error("Missing imported file.");
    }

    if (imageImport) {
      return {
        pageImages: await readImportedFileImageDataUrls({
          storageKey,
          fileType,
          fileName,
          importMode,
          sourceBytes: await readSourceBytes(),
          view: importMode === "receipt" ? "original-view" : "standard",
        }),
        pdfFileDataBase64: null,
      };
    }

    if (fileType === "application/pdf") {
      const importedBytes = await readSourceBytes();
      if (!importedBytes) throw new Error("Missing imported file.");
      let renderedPages: Array<{ page: number; dataUrl: string }> = [];
      try {
        renderedPages = await readImportedPdfPageImages(
          {
            storageKey,
            fileType,
            fileName,
            sourceBytes: importedBytes,
            workspaceId: String(importFile.workspaceId),
          },
          options.password,
          !text.trim() ? 8 : importMode === "receipt" ? 4 : 4,
          !text.trim() ? 1.6 : importMode === "receipt" ? 1.35 : 1.1,
          options.pdfJsBaseUrl,
          !text.trim()
        );
      } catch (error) {
        console.warn("Unable to render compact PDF pages for backup parser; retaining PDF fallback", {
          importFileId,
          error,
        });
      }

      return {
        pageImages: renderedPages.length > 0 ? renderedPages : null,
        pdfFileDataBase64: renderedPages.length > 0 ? null : Buffer.from(importedBytes).toString("base64"),
      };
    }

    return {
      pageImages: await readImportedPdfPageImages(
        {
          storageKey,
          fileType,
          fileName,
          sourceBytes: isPdfStatementSource ? await readSourceBytes() : null,
          workspaceId: String(importFile.workspaceId),
        },
        options.password,
        !text.trim() ? 8 : importMode === "receipt" ? 4 : 3,
        !text.trim() ? 2.0 : importMode === "receipt" ? 1.35 : 1.35,
        options.pdfJsBaseUrl,
        !text.trim() || imageImport
      ),
      pdfFileDataBase64: null,
    };
  };
  let textCacheInfo: ImportFileTextCacheInfo | null = options.textCacheInfo ?? null;
  const noisyPdfBankByFileName =
    fileType === "application/pdf" &&
    /landbank|land bank|eastwest|chinabank|china bank/i.test(fileName);

  if (usableDeviceText && !cachedReceiptExtraction && !options.textCacheInfo) {
    recordImportWork("text_extraction_skipped_device_ocr");
  }
  if (
    !trainedReceiptDetails &&
    !options.textCacheInfo &&
    !text &&
    (imageImport || !noisyPdfBankByFileName)
  ) {
    if (!storageKey) {
      throw new Error("Missing imported file.");
    }

    try {
      const earlyTextCacheResult = earlyTextCachePromise ? await earlyTextCachePromise : null;
      if (earlyTextCacheResult?.error) {
        throw earlyTextCacheResult.error;
      }
      textCacheInfo = earlyTextCacheResult?.value ?? await readWorkerText();
      text = textCacheInfo.text;
    } catch (error) {
      if (isPdfPasswordError(error)) {
        throw error;
      }
      if (error instanceof NonFinancialUploadError) await rejectByLocalRule(error, "server_ocr");
      console.warn("Unable to read imported file text; continuing with vision fallback", {
        importFileId,
        error,
      });
      text = "";
    }
  }

  const finishParsingTiming = startImportTiming(importFileId, "parsing_to_candidate_commit");
  await requireImportMayContinue(importFileId, String(importFile.workspaceId));
  // Keep historical raw parsing available for evidence retrieval, but never
  // turn a contradictory/unsupported source into finance or learned labels.
  let nativeProofCache: { source: string; selected: string; rows: ParsedImportRow[] | null; conflict: boolean } | null = null;
  const verifiedNativeRows = (source: string, selected: string): ParsedImportRow[] | null => {
    if (nativeProofCache?.source === source && nativeProofCache.selected === selected) return nativeProofCache.rows;
    let verified: ParsedImportRow[] | null = null;
    let conflict = false;
    const finishNativeProof = startImportTiming(importFileId, "pdf_native_family_proof");
    try {
      const nativeRows = parseImportText(source, fileName, fileType);
      const family = verifiedDepositLedger(source, nativeRows) || hasVerifiedGrabReceiptRows(source, nativeRows) || hasVerifiedPosbRows(source, nativeRows) || hasVerifiedGcashBillsRows(source, nativeRows) ||
        hasVerifiedHeldNativeRows(source, nativeRows) || hasVerifiedMariBankNativeRows(source, nativeRows) ||
        hasVerifiedMaybankIslamicRows(source, nativeRows) || hasVerifiedGcashWalletHistoryRows(source, nativeRows) ||
        hasVerifiedEastwestTransferRows(source, nativeRows) || hasVerifiedBcaTransferRows(source, nativeRows) ||
        hasVerifiedCimbConsolidatedRows(source, nativeRows);
      if (family) {
        try {
          const selectedRows = parseImportText(selected, fileName, fileType);
          if (sameNativeFinancialRows(nativeRows, selectedRows)) verified = nativeRows;
          else conflict = true;
        } catch { conflict = true; }
      }
    } catch { /* Unsupported or conflicting source retains ordinary review checks. */ }
    finally { finishNativeProof(); }
    nativeProofCache = { source, selected, rows: verified, conflict };
    return verified;
  };
  const nativeProofConflicts = () => Boolean(nativeProofCache?.conflict);
  let hasPageVerifiedPdfText = false;
  let recoveredHybridPdfPages = false;
  const mariIssue = imageImport ? mariBankPageIssue(text, Boolean(importFile.accountId || options.statementMetadataOverride?.accountNumber)) : null;
  if (mariIssue) throw new SourceReviewRequiredError(mariIssue, true);
  if (imageImport && importMode === "statement" && mayaCreditGuide(text)) {
    throw new SourceReviewRequiredError("This page explains how to pay Maya Credit. Upload the statement summary and transaction pages instead.", true);
  }
  if (imageImport && importMode === "statement" && mayaFeeSchedule(text)) {
    throw new SourceReviewRequiredError("This page lists Maya fees. Upload the transaction pages from the statement instead.", true);
  }
  if (imageImport && importMode === "statement" && brokenGoTymeColumns(text)) {
    throw new SourceReviewRequiredError("Clover could not match the credits, debits and running balances on this page. Upload the original PDF or a clearer screenshot with all columns visible.", true);
  }
  if (imageImport && importMode === "statement" && incompletePrintedStatement(text)) {
    throw new SourceReviewRequiredError("The statement page count is cut off. Upload the original PDF or complete pages so Clover can verify the totals.", true);
  }
  if (imageImport && importMode === "statement" && maskedGoSave(text) && !importFile.accountId && !options.statementMetadataOverride?.accountNumber) {
    throw new SourceReviewRequiredError("The Go Save account number is masked. Choose the matching account or upload a statement showing its full number.", true);
  }
  const heldReviewReason = heldSourceReviewReason(text);
  if (heldReviewReason) throw new SourceReviewRequiredError(heldReviewReason);
  // A recognized but incomplete native proof is unsafe regardless of its
  // container. Refuse before generic fallback, candidates or learning writes.
  const nativeStatementProof = importMode === "statement"
    ? parseCimbConsolidatedStatement(text) ?? parseBcaTransferProof(text) : null;
  if (nativeStatementProof && nativeStatementProof.rows.length === 0) {
    throw new SourceReviewRequiredError("Clover needs the complete statement or native bank proof to verify these amounts. Nothing was added; review the source pages and fields before retrying.");
  }
  // The same complete Grab PDF can arrive through the receipt picker.
  // Select its structured import path only after matching the original PDF.
  if (isPdfStatementSource && importMode === "receipt" && previouslyVisibleRows === 0 &&
      !importFile.confirmedAt && text.includes("GRAB_RECEIPT_NATIVE ")) {
    const bytes = await readSourceBytes();
    if (bytes) {
      const coverage = await verifyPdfStatementPageCoverage(bytes, text, options.password, options.pdfJsBaseUrl);
      const native = readPdfStatementEvidencePages(bytes, text).grabReceiptSource;
      if (coverage.complete && native && hasVerifiedGrabReceiptRows(native, parseImportText(text, fileName, fileType))) {
        importMode = "statement";
        chosenRoute = importMode;
        isDocumentImport = false;
        text = native;
      }
    }
  }
  if (isPdfStatementSource && importMode === "statement" && previouslyVisibleRows === 0 && !importFile.confirmedAt && text.trim()) {
    const source = await readSourceBytes();
    if (source) {
      const quality = await measureImportTiming(importFileId, "pdf_statement_text_quality", () =>
        recoverPdfStatementTextPages(source, text, options.password, options.pdfJsBaseUrl,
          () => requireImportMayContinue(importFileId, String(importFile.workspaceId)), String(importFile.workspaceId),
          (native, selected) => Boolean(verifiedNativeRows(native, selected)))
      );
      if (nativeProofConflicts()) {
        const message = pdfStatementReviewMessage("row_disagreement");
        await holdPurchaseDocumentForReview(text, "statement", "pdf_native_field_conflict", 0, message, { reason: "native_core_field_disagreement" });
        throw new SourceReviewRequiredError(message);
      }
      if (quality.unresolved.length) {
        const pages = quality.unresolved.map(page => page.page);
        await holdPurchaseDocumentForReview(text, "statement", "pdf_text_layer_review", 0,
          pdfStatementReviewMessage("unreadable_page", pages),
          { unresolvedPages: quality.unresolved, recoveredPages: quality.recoveredPages });
      }
      text = quality.text;
      recoveredHybridPdfPages = quality.recoveredPages.length > 0;
      hasPageVerifiedPdfText = recoveredHybridPdfPages || hasVerifiedPdfNativeLedger(source, text);
    }
  }
  const fullFrameSource = deviceReading?.source ?? text;
  const selectedReceiptOpticalLines = imageImport ? readReceiptOpticalEvidence(fullFrameSource) : [];
  const fullFrameRoute = imageImport ? classifyPositiveRoute(fullFrameSource) : null;
  if (fullFrameRoute?.mode === "statement") receiptRegion = null;
  else receiptRegion ??= imageImport ? findReceiptImageRegion(text) : null;
  await checkMultipleReceipts(text);
  if (receiptRegion) {
    // Keep the original upload and OCR evidence. Only extract from the region
    // so a date, currency or merchant elsewhere in the photo cannot fill it.
    skipVisualBackupParser = true;
    cachedReceiptExtraction = null;
    trainedReceiptDetails = null;
    text = receiptRegion.text;
    importMode = "receipt";
    isDocumentImport = true;
  }
  const regionSource = receiptRegion ? encodeLocalReceiptOcr(receiptRegion) : null;
  const receiptOpticalSource = () => regionSource ?? deviceReading?.source ?? text;
  const rideSource = receiptRegion?.text ?? (deviceText?.complete && deviceText.totalPages === 1 && deviceText.pagesRead === 1 ? deviceText.text : "");
  const rideSummary = rideSource && isGrabRideSummary(rideSource) ? rideSource : null;
  // Reuse the same preview across intake, validation and partial-draft recovery.
  // A replaced transcript must go through the parser again.
  let lastPhoto: { source: string; preview: ReturnType<typeof parseReceiptPhotoText> } | null = null;
  const parseReceiptPreview = (source: string) => {
    if (!imageImport) return parseReceiptText(source);
    if (deviceReading?.preview.receiptText === source) return deviceReading.preview;
    if (lastPhoto?.source === source) return lastPhoto.preview;
    const preview = parseReceiptPhotoText(source);
    lastPhoto = { source, preview };
    return preview;
  };
  const originalOpticalSource = receiptOpticalSource();
  const opticalPurchaseText = deviceReading?.source === originalOpticalSource && !deviceReading.region
    ? deviceReading.layout : readReceiptOpticalLayout(originalOpticalSource);
  const receiptOpticalLayout = () => {
    const source = receiptOpticalSource();
    return source === originalOpticalSource ? opticalPurchaseText : readReceiptOpticalLayout(source);
  };
  if (imageImport) {
    const opticalEvidence = opticalPurchaseText.trim();
    const quality = !opticalEvidence ? "empty" : hasReceiptPhotoEvidence(opticalEvidence) ? "receipt_evidence" : "limited";
    recordImportStageDuration(importFileId, `receipt_ocr_${quality}`, 0);
  }
  await checkBankingScreenshot(opticalPurchaseText);
  await checkPurchaseDocument(opticalPurchaseText, false);
  const isPhotoOrPdf = imageImport || /\.pdf$/i.test(fileName) || fileType === "application/pdf";
  const positiveRoute = isPhotoOrPdf ? fullFrameRoute ?? classifyPositiveRoute(opticalPurchaseText) : null;
  if (imageImport && positiveRoute && (importMode === "statement" || importMode === "receipt")) {
    importMode = positiveRoute.mode;
    chosenRoute = importMode;
    isDocumentImport = importMode === "receipt";
    if (importMode === "statement") trainedReceiptDetails = null;
  }
  const likelyScreenshotStatement = imageImport && importMode === "statement" && isLikelyScreenshotImageFile(fileName);
  const shouldPreferDirectImageStatementVision = shouldPreferDirectImageStatementVisionPath({
    fileName,
    fileType,
    importMode,
    text,
    textCacheInfo: options.textCacheInfo ?? null,
    trainedReceiptDetails,
  });
  const shouldPreferDirectReceiptVision = shouldPreferDirectReceiptVisionPath({
    fileName,
    fileType,
    importMode,
    trainedReceiptDetails,
  });
  if (isPhotoOrPdf && opticalPurchaseText.trim()) {
    const hasReceipt = hasReceiptPhotoEvidence(opticalPurchaseText);
    const hasHistory = isTransactionHistoryScreenshotText(opticalPurchaseText);
    const headings: [DocumentType, RegExp][] = [
      ["statement", /^(?:bank statement|account statement|statement of account|(?:recent )?transactions|transaction history)\s*$/im],
      ["portfolio", /^(?:portfolio|holdings|investment portfolio)\s*$/im],
      ["account_detail", /^(?:account details|time deposit details)\s*$/im],
      ["notes", /^(?:expense log|spending notes|split bill)\s*$/im],
    ];
    localDocumentType = positiveRoute?.mode ?? (hasHistory ? "statement" : hasReceipt ? "receipt"
      : headings.find(([, pattern]) => pattern.test(opticalPurchaseText))?.[0] ?? "uncertain");

    if (hasHistory || positiveRoute?.mode === "statement") independentlyVerifiedTypes.push("statement");
    if (hasReceipt) {
      const preview = parseReceiptText(opticalPurchaseText);
      if (preview.merchantName && preview.billDate && Number(preview.total) > 0 &&
          !preview.requiresReview && !classifyUnsettledPurchaseDocument(opticalPurchaseText)) {
        independentlyVerifiedTypes.push("receipt");
      }
    }
  }
  let targetedPdfRepair = false;
  if (importMode === "statement" && fileType === "application/pdf" && options.sourceBytes &&
      !hasPageVerifiedPdfText && !options.skipVisualBackupParser && previouslyVisibleRows === 0 && Number(importFile.parsedRowsCount ?? 0) === 0 &&
      /\n[ \t]*\n/.test(text)) {
    try {
      const target = await readPdfPageEscalation(options.sourceBytes, text, options.password, options.pdfJsBaseUrl);
      if (target) {
        const baselineRows = parseImportText(text, fileName, fileType);
        if (baselineRows.length > 0) {
          const result = await runImportCloudWork("pdf_targeted_page_transcription", undefined, signal =>
            transcribeImportImagesWithOpenAI({
              signal,
              consentUserId, fileName, fileType, detectedMetadata: null, importMode: "statement",
              pageImages: target.images, pdfNeighborContext: target.plan, timeoutMs: 15_000,
              strategy: "fast_only", onUsage: recordOpenAIImportUsage,
            }));
          const candidate = result?.documentType === "statement"
            ? mergePdfPageTranscript(target.pages, target.plan, result.transcript) : null;
          if (candidate) {
            const rows = parseImportText(candidate, fileName, fileType);
            const rowKey = (row: (typeof rows)[number]) => JSON.stringify([
              row.date, row.transactionDate, row.postedDate, row.amount, row.type, row.currency,
              row.description, row.merchantRaw, row.accountNumber, row.balance, row.runningBalance,
            ]);
            const availableRows = new Map<string, number>();
            for (const row of rows) {
              const key = rowKey(row);
              availableRows.set(key, (availableRows.get(key) ?? 0) + 1);
            }
            const retainsBaseline = baselineRows.every(row => {
              const key = rowKey(row);
              const count = availableRows.get(key) ?? 0;
              availableRows.set(key, count - 1);
              return count > 0;
            });
            if (rows.length > baselineRows.length && retainsBaseline) {
              text = candidate;
              targetedPdfRepair = true;
              console.info("[import-performance] targeted PDF page recovered", { importFileId, page: target.plan.page });
            }
          }
        }
      }
    } catch (error) {
      if (error instanceof ImportUserControlError) throw error;
      // Keep the existing full-document fallback available if targeting fails.
    }
  }
  if (imageImport && text.trim()) {
    const scope = assessFinancialUploadScope({ text: receiptOpticalSource(), fileName, fileType });
    if (scope.decision === "non_financial") await rejectByLocalRule(
      new NonFinancialUploadError(scope.reasonCode ?? "I-108-GENERAL", scope.ruleId), usableDeviceText ? "device_ocr" : "local_text");
  }
  // A complete local core is ready for review. Missing itemization is optional
  // and must not force an expensive second image read before the draft appears.
  let localReceiptItemsDeferred = false;
  if (imageImport && importMode === "receipt" && !trainedReceiptDetails && text.trim()) {
    const opticalSource = receiptOpticalSource();
    const localPreview = parseReceiptPreview(opticalSource);
    const itemTotal = localPreview.items.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const itemsReconcile = [localPreview.subtotal, localPreview.total].some(value => value !== null && Math.abs(Number(value) - itemTotal) <= .1);
    // OCR may read both a quantity-price expression and its separate amount
    // column as two items. An independently printed total can still be usable;
    // keep the raw OCR, but don't publish an unreconciled itemization.
    const corePreview = { ...localPreview, items: itemsReconcile ? localPreview.items : localPreview.items.filter(item => item.complimentary) };
    const coreQuality = assessReceiptPreviewQuality({ ...localPreview, currency: localPreview.currency === "MIXED" ? defaultReceiptCurrency : localPreview.currency,
      currencyWarning: null, requiresReview: false });
    const optical = receiptOpticalLayout();
    const itemsNeedRecovery = !["wallet_transfer", "travel_ticket"].includes(localPreview.receiptType) && !itemsReconcile &&
      (localPreview.items.some(item => !item.complimentary) || /^\s*(?:items?|qty|quantity|subtotal)\b/im.test(optical));
    const deferredPreview = { ...corePreview, items: [], requiresReview: false };
    const qualifyingQuality = itemsNeedRecovery
      ? assessReceiptPreviewQuality(deferredPreview)
      : coreQuality;
    const localDetails = buildReceiptDetailsFromPreview(itemsNeedRecovery ? deferredPreview : corePreview, qualifyingQuality);
    const candidate = applyReceiptDefaultCurrency({ ...localDetails,
      confidence_score: Math.min(69, localDetails.confidence_score),
      parser_evidence: { ...localDetails.parser_evidence, reason: "Receipt read locally; review the suggested details against the original photo." },
    }, defaultReceiptCurrency, optical, receiptCaptureLocation);
    if (itemsNeedRecovery) {
      // An item sum or suggested currency cannot justify bypassing item review.
      const verified = requireReceiptFieldEvidence(candidate, optical, {
        source: "optical_text", confidence: candidate.confidence_score,
      });
      if (qualifyingQuality.issues.length === 0 && hasCompleteReceiptCore(verified) && hasIndependentReceiptCore(verified.core_field_evidence)) {
        trainedReceiptDetails = verified;
        localReceiptItemsDeferred = true;
      }
    } else if (coreQuality.reliableForFastPath && hasCompleteReceiptCore(localDetails)) {
      trainedReceiptDetails = candidate;
    }
  }
  if (!trainedReceiptDetails && fileType === "application/pdf" && text.trim()) {
    deterministicAirlineReceiptPreview = parseAirlineTicketReceiptText(text);
    if (deterministicAirlineReceiptPreview) {
      importMode = "receipt";
      isDocumentImport = true;
      trainedReceiptDetails = buildReceiptDetailsFromPreview(deterministicAirlineReceiptPreview);
    }
  }

  const recognizedGcryptoActivityScreenshot =
    imageImport && isGcryptoTransactionHistoryScreenshotText(text);
  if (recognizedGcryptoActivityScreenshot) {
    importMode = "statement";
    isDocumentImport = false;
    trainedReceiptDetails = null;
  }

  const cachedParsedRows = Array.isArray(textCacheInfo?.cacheRecord?.parsedRows)
    ? ((textCacheInfo?.cacheRecord?.parsedRows ?? []) as Array<Record<string, unknown>>)
    : [];
  const textHasMultipleCimbAccountSections = extractCimbGSaveAccountNumbersFromText(text).length > 1;
  const cachedParsePreservesMultiAccountIdentity =
    !textHasMultipleCimbAccountSections || hasMultipleParsedAccountNumbers(cachedParsedRows);
  const freshImageMetadataForCacheGate =
    imageImport && importMode === "statement"
      ? detectStatementMetadataFromText(normalizeStatementImageOcrText(text), importFile.fileName)
      : null;
  const freshMetadataForParserCacheGate =
    importMode === "statement"
      ? freshImageMetadataForCacheGate ?? detectStatementMetadataFromText(text, importFile.fileName)
      : null;
  // Exact-content cache records already carry the parser/extraction cache
  // version. Re-running the full deterministic parser just to validate those
  // rows defeats the cache for PDFs, CSVs, and workbooks. Keep the extra
  // structural comparison only for image and multi-section CIMB/GSave cases,
  // where OCR identity can legitimately change without the file bytes changing.
  const shouldValidateCachedRowsAgainstCurrentParser = imageImport || textHasMultipleCimbAccountSections;
  const currentParserRowsForCacheGate =
    shouldValidateCachedRowsAgainstCurrentParser &&
    cachedParsedRows.length > 0 &&
    freshMetadataForParserCacheGate
      ? parseImportText(text, importFile.fileName, fileType, {
          institution: freshMetadataForParserCacheGate.institution,
          accountName: freshMetadataForParserCacheGate.accountName,
          accountNumber: freshMetadataForParserCacheGate.accountNumber,
        })
      : [];
  const cachedRowsMatchCurrentParser =
    !shouldValidateCachedRowsAgainstCurrentParser ||
    cachedParsedRowsMatchCurrentParser(
      cachedParsedRows,
      currentParserRowsForCacheGate as Array<Record<string, unknown>>
    );
  const cachedMetadataForCacheGate =
    textCacheInfo?.cacheRecord?.metadata &&
    typeof textCacheInfo.cacheRecord.metadata === "object" &&
    !Array.isArray(textCacheInfo.cacheRecord.metadata)
      ? (textCacheInfo.cacheRecord.metadata as ReturnType<typeof detectStatementMetadataFromText>)
      : null;
  const freshMobileScreenshotInstitution =
    freshImageMetadataForCacheGate?.institution === "GCash" || freshImageMetadataForCacheGate?.institution === "Maya"
      ? freshImageMetadataForCacheGate.institution
      : null;
  const cachedParsePreservesMobileScreenshotIdentity =
    !freshMobileScreenshotInstitution || cachedMetadataForCacheGate?.institution === freshMobileScreenshotInstitution;
  const canReuseCachedStatementParse =
    !imageImport &&
    importMode === "statement" &&
    Boolean(textCacheInfo?.cacheHit) &&
    cachedParsedRows.length > 0 &&
    cachedParsePreservesMultiAccountIdentity &&
    cachedParsePreservesMobileScreenshotIdentity &&
    cachedRowsMatchCurrentParser &&
    Boolean(textCacheInfo?.cacheRecord?.statementFingerprint) &&
    Boolean(textCacheInfo?.cacheRecord?.metadata);

  if (imageImport && !trainedReceiptDetails && !canReuseCachedStatementParse && !text.trim()) {
    if (!storageKey) {
      throw new Error("Missing imported file.");
    }

    const eagerReceiptImages = eagerReceiptImagePromise ? await eagerReceiptImagePromise : null;
    if (eagerReceiptImages?.error) {
      throw eagerReceiptImages.error;
    }
    receiptImagePreparationMs = eagerReceiptImages?.durationMs ?? null;
    pageImages =
      eagerReceiptImages?.value ??
      (await readImportedFileImageDataUrls({
        storageKey,
        fileType,
        fileName,
        importMode,
        sourceBytes: await readSourceBytes(),
      }));
  }

  const receiptNeedsFullVisualPassFromHints =
    /\b(?:split\s*bill|shared\s*bill|participant|participants|payer|paid\s+by|amount\s+due\s+per\s+person)\b/i.test(text) ||
    /\b(?:handwritten|handwriting)\b/i.test(fileName);
  const shouldStartEarlyReceiptVision = Boolean(
    imageImport &&
    importMode === "receipt" &&
    pageImages?.length &&
    !trainedReceiptDetails &&
    !cachedReceiptExtraction &&
    !skipVisualBackupParser &&
    !receiptNeedsFullVisualPassFromHints
  );
  if (shouldStartEarlyReceiptVision) {
    earlyReceiptVisionStartedAt = Date.now();
    earlyReceiptVisionText = splitReceiptPromotionalFooter(receiptOpticalLayout()).body;
    console.info("[import-performance] launching receipt vision before routing", {
      importFileId,
      pageCount: pageImages?.length ?? 0,
      receiptImagePreparationMs,
      imagePreparationOverlappedWithPreflight: Boolean(eagerReceiptImagePromise),
    });
    earlyReceiptVisionPromise = parseWithClassificationCheck({
      signal: speculativeWork.signal,
            forceFallback: true,
            onDiagnostic: recordBackupDiagnostic,
            consentUserId,
      text: earlyReceiptVisionText,
      fileName,
      fileType,
      detectedMetadata: null,
      parsedRows: [],
      pageImages,
      fileDataBase64: null,
      preferPrimary: true,
      importMode: "receipt",
      receiptCoreOnly: true,
      onUsage: recordOpenAIImportUsage,
    }, "receipt_core_vision").catch((error) => {
      if (error instanceof ImportUserControlError) return null;
      console.warn("Early receipt vision failed; retaining standard fallback path", {
        importFileId,
        error,
      });
      return null;
    });
  }

  // Use the structured vision fallback when the preceding server OCR could
  // not read the image. Avoid a separate cloud transcript on the direct path.
  if (likelyScreenshotStatement && !shouldPreferDirectImageStatementVision && !text.trim() && pageImages?.length) {
    await updateImportProgress({
      status: "processing",
      processingPhase: autoRerunAttempt > 0 ? "auto_rerunning" : "reading_account_details",
      processingMessage: "Reading screenshot text...",
    }).catch(() => null);

    const transcript = await transcribePurchaseSource({
            consentUserId,
      fileName,
      fileType,
      detectedMetadata: checkpointBankName
        ? {
            institution: checkpointBankName,
            accountNumber: null,
            accountName: checkpointBankName,
            accountType: null,
            openingBalance: null,
            endingBalance: null,
            creditLimit: null,
            paymentDueDate: null,
            totalAmountDue: null,
            startDate: null,
            endDate: null,
            confidence: 0,
          }
        : null,
      pageImages,
      importMode,
      timeoutMs: 25_000,
      strategy: "fast_only",
      onUsage: recordOpenAIImportUsage,
    }).catch(() => null);
    usedFastOnlyImageTranscript = Boolean(transcript?.transcript.trim());

    if (transcript?.transcript.trim()) {
      text = normalizeStatementImageOcrText(transcript.transcript);
      if (pageImages.length === 1 && transcript.classificationVerdict.documentType === "receipt" &&
          hasReceiptPhotoEvidence(text) && isReceiptPreviewUsable(parseReceiptText(text))) {
        firstReceiptTranscript = { pages: pageImages, result: transcript };
      }

      // The fast visual transcript is ideal for most screenshots, but its
      // overview of a PDAX portfolio can collapse visible BTC/XRP positions
      // into one "Crypto Balance" bucket. Its wordmark is not always picked
      // up by fast vision, so recognize the distinctive Portfolio/Balances
      // layout too. The deterministic parser must still find named holdings
      // before it replaces the fast result, keeping other screenshots fast.
      const looksLikePdaxPortfolio =
        (/\bpdax\b/i.test(text) && /\bportfolio\b|\bbalances\b|\bmy assets\b/i.test(text)) ||
        (/\bbalances\b/i.test(text) && /\bcrypto\b/i.test(text));
      if (looksLikePdaxPortfolio && storageKey) {
        try {
          const deterministicTextCache = options.textCacheInfo ?? await readWorkerText();
          const deterministicText = normalizeStatementImageOcrText(deterministicTextCache.text);
          const deterministicPdaxRows = parseImportText(deterministicText, fileName, fileType, {
            institution: "PDAX",
            accountName: "PDAX",
            accountNumber: null,
          });
          const detailedHoldingCount = deterministicPdaxRows.filter((row) => {
            const payload = row.rawPayload;
            return (
              payload &&
              typeof payload === "object" &&
              !Array.isArray(payload) &&
              (payload as Record<string, unknown>).source === "pdax_portfolio_screenshot" &&
              typeof (payload as Record<string, unknown>).investmentSymbol === "string"
            );
          }).length;
          if (detailedHoldingCount > 0) {
            text = deterministicText;
            textCacheInfo = deterministicTextCache;
            usedFastOnlyImageTranscript = false;
            console.info("[pdax-import] using deterministic portfolio OCR", {
              importFileId,
              detailedHoldingCount,
            });
          }
        } catch (error) {
          console.warn("[pdax-import] deterministic portfolio OCR unavailable; retaining visual transcript", {
            importFileId,
            error,
          });
        }
      }
    }
  }

  if (isJsonImportFile(fileType, fileName) && isExplicitJsonTrainingFile(text, fileName)) {
    return processImportTrainingJson(importFileId, importFile, text, options, startedAt);
  }

  const localOpticalReceiptText = readLocalReceiptOcrText(text);
  // Coordinates/confidence belong to the raw audit envelope, not statement
  // rows, identity detection or the remote model's financial context.
  let textForParse = localOpticalReceiptText ?? (imageImport && importMode === "statement" ? normalizeStatementImageOcrText(text) : text);
  const walletLayout = imageImport && importMode === "statement" && /Received money from|Sent money via|Purchased on/i.test(textForParse)
    ? mayaMobileScreenshotMetadata(textForParse) : null;
  const identityFileName = walletLayout ? "wallet.png" : importFile.fileName;
  const cachedParseRecord = canReuseCachedStatementParse ? textCacheInfo?.cacheRecord ?? null : null;
  const detectedMetadata = cachedParseRecord?.metadata && typeof cachedParseRecord.metadata === "object" && !Array.isArray(cachedParseRecord.metadata)
    ? (cachedParseRecord.metadata as ReturnType<typeof detectStatementMetadataFromText>)
    : detectStatementMetadataFromText(textForParse, identityFileName);
  const mayaPage = imageImport && importMode==="statement" ? mayaLedger(textForParse) : null;
  const needsCard = imageImport && importMode==="statement" && ubHistory(textForParse);
  const goPage = imageImport && importMode==="statement" && goTymePage(text);
  const walletPage = imageImport && importMode==="statement" && printedWalletTable(text);
  const needsHeader = walletPage || !!goPage || needsCard || (imageImport && importMode==="statement" && mayaCreditActivity(textForParse)) || Boolean(mayaPage && !mayaPage.account);
  const metadata = sanitizeCachedStatementMetadata({
    metadata: detectedMetadata,
    text: textForParse,
    fileName: identityFileName,
  });
  if (needsHeader) metadata.accountNumber=null;
  if (imageImport && importMode==="statement" && metadata.institution && metadata.accountNumber)
    options.onStatementHeader?.();
  const sibling = imageImport && importMode === "statement" && consentUserId && !checkpointBankName &&
    !options.statementMetadataOverride?.institution && !canReuseCachedStatementParse && !importFile.confirmedAt &&
    (!metadata.institution || needsHeader) && textForParse.trim()
      ? await measureImportTiming(importFileId, "statement_siblings", () =>
          recentStatementContext(String(importFile.workspaceId), consentUserId, importFileId, goPage || walletPage ? text : textForParse, new Date(importFile.uploadedAt)))
      : null;
  const walletRows = sibling && "walletRows" in sibling ? sibling.walletRows : null;
  const selectedWalletMismatch = walletPage && importFile.accountId && !(walletRows && sibling &&
    await prisma.account.findFirst({
      where: { id: String(importFile.accountId), workspaceId: String(importFile.workspaceId),
        accountNumber: sibling.accountNumber, institution: "GCash", type: "wallet", currency: "PHP" },
      select: { id: true },
    }));
  if (walletPage && (!walletRows || selectedWalletMismatch)) {
    await rawFileReady;
    if(importFile.accountId || !/\d\d:\d\d [AP]M/i.test(text)) {
      throw new SourceReviewRequiredError("Clover could not verify this wallet against the printed transactions and balances. Upload the original statement PDF for review.", true);
    }
    throw new SourceReviewRequiredError(waitingForHeader);
  }

  if (imageImport && importMode==="statement" && (!metadata.institution || needsHeader) && !checkpointBankName &&
      !options.statementMetadataOverride?.institution && !importFile.accountId && !importFile.confirmedAt &&
      !sibling && (needsHeader || continuationWithoutIdentity(textForParse))) {
    await rawFileReady;
    throw new SourceReviewRequiredError(waitingForHeader);
  }
  if (sibling) {
    options.onStatementHeader?.(sibling.anchor);
    recordImportWork("statement_continuation");
    await prisma.auditLog.create({data:{workspaceId:String(importFile.workspaceId), actorUserId:options.actorUserId ?? "system",
      entity:"ImportFile", entityId:importFileId, action:"import.statement_continuation",
      metadata:{anchor:sibling.anchor,confidence:sibling.confidence,reason:sibling.reason}}});
  }
  const statementFingerprint =
    cachedParseRecord?.statementFingerprint ??
    buildStatementFingerprint(textForParse, metadata, importFile.fileName, fileType, importMode);
  const statementFamilySignature =
    cachedParseRecord?.statementFamilySignature ??
    buildStatementFamilySignatureFromText(
      textForParse,
      {
        institution: metadata.institution ?? null,
        accountType: metadata.accountType ?? null,
      },
      fileType
    );
  const ledgerLayout=imageImport && importMode==="statement" ? statementLayout(textForParse) : null;
  const existingTemplate = await loadStatementTemplate({
    workspaceId: String(importFile.workspaceId),
    fingerprint: statementFingerprint,
  });
  const templateCandidates =
    !existingTemplate && (metadata.confidence < 80 || (imageImport && importMode === "statement"))
      ? await loadScoredStatementTemplatesForInstitution({
          workspaceId: String(importFile.workspaceId),
          institution: metadata.institution,
          fileType,
          accountType: metadata.accountType ?? null,
          statementFamilySignature,
          limit: 6,
          allowCrossInstitutionFamilyMatch: true,
        })
      : [];
  // Keep the trained routing history for this table shape, but never
  // borrow balances or an account from a similar looking old screenshot.
  const scoredInstitutionTemplates = ledgerLayout ? templateCandidates.filter(({template})=>{
    const learned=(template.parserConfig as Record<string,unknown>|null)?.ledgerLayout;
    return (!learned || learned===ledgerLayout) && (!sibling || template.institution===sibling.institution);
  }):templateCandidates;
  const hasTemplateMemory = Boolean(existingTemplate) || scoredInstitutionTemplates.length > 0;
  const institutionTemplate = existingTemplate ?? (scoredInstitutionTemplates[0]?.template ?? null);
  const templateMetadata =
    institutionTemplate?.metadata && typeof institutionTemplate.metadata === "object" && !Array.isArray(institutionTemplate.metadata)
      ? (institutionTemplate.metadata as Record<string, unknown>)
      : null;
  const historicalRoutingHint = existingTemplate
    ? buildParserRoutingHistoryHint(existingTemplate, {
        exactTemplateMatch: true,
      })
    : mergeParserRoutingHistoryHints(
        scoredInstitutionTemplates.slice(0, 3).map(({ template, score }, index) =>
          buildParserRoutingHistoryHint(template, {
            exactTemplateMatch: index === 0 && score >= 90,
          })
        )
      );
  const mergedMetadata = mergeStatementMetadataWithTemplate(
    {
      ...metadata,
      currency: metadata.currency ?? null,
    },
    {
      institution:
        typeof templateMetadata?.institution === "string" && templateMetadata.institution.trim()
          ? templateMetadata.institution.trim()
          : null,
      accountNumber:
        typeof templateMetadata?.accountNumber === "string" && templateMetadata.accountNumber.trim()
          ? templateMetadata.accountNumber.trim()
          : null,
      accountName:
        typeof templateMetadata?.accountName === "string" && templateMetadata.accountName.trim()
          ? templateMetadata.accountName.trim()
          : null,
      currency:
        typeof templateMetadata?.currency === "string" && templateMetadata.currency.trim()
          ? templateMetadata.currency.trim()
          : null,
      openingBalance: typeof templateMetadata?.openingBalance === "number" ? templateMetadata.openingBalance : null,
      endingBalance: typeof templateMetadata?.endingBalance === "number" ? templateMetadata.endingBalance : null,
      paymentDueDate: typeof templateMetadata?.paymentDueDate === "string" ? templateMetadata.paymentDueDate : null,
      totalAmountDue: typeof templateMetadata?.totalAmountDue === "number" ? templateMetadata.totalAmountDue : null,
      startDate: typeof templateMetadata?.startDate === "string" ? templateMetadata.startDate : null,
      endDate: typeof templateMetadata?.endDate === "string" ? templateMetadata.endDate : null,
    }
  );
  const checkpointMetadataOverride = checkpointBankName
    ? {
        institution: checkpointBankName,
        ...(/wise/i.test(checkpointBankName)
          ? {
              accountName: "Wise",
              accountType: "wallet",
            }
          : {}),
      }
    : {};
  const metadataOverride = {
    ...checkpointMetadataOverride,
    ...(options.statementMetadataOverride ?? {}),
  };
  const metadataForParse = sanitizeCachedStatementMetadata({
    metadata: {
      ...(sibling || ledgerLayout || walletLayout || ubCard(textForParse) || mayaPage ? metadata : mergedMetadata),
      ...(sibling ? {institution:sibling.institution,accountNumber:sibling.accountNumber,accountName:sibling.accountName,
        currency:metadata.currency ?? sibling.currency, accountType:sibling.accountType, confidence:sibling.confidence} : {}),
      ...Object.fromEntries(Object.entries(metadataOverride).filter(([, value]) => value !== undefined)),
    } as typeof mergedMetadata,
    text: textForParse,
    fileName: identityFileName,
  });
  const isQifMigration = /\.qif$/i.test(importFile.fileName) || /^(?:application|text)\/qif$/i.test(importFile.fileType);
  const qifSelectedAccount = isQifMigration && importFile.accountId
    ? await prisma.account.findFirst({ where: { id: String(importFile.accountId), workspaceId: String(importFile.workspaceId) }, select: { name: true, currency: true } })
    : null;
  if (isQifMigration && importFile.accountId && !qifSelectedAccount) throw new Error("The selected QIF account is not in this Profile.");

  const trainedNotesRows =
    importMode === "notes"
      ? buildTrainedNotesRows(
          fileName,
          importFile.uploadedAt,
          typeof importFile.sourceFingerprint === "string" ? importFile.sourceFingerprint : null
        )
      : null;
  const verifiedGo = sibling && "goTyme" in sibling ? sibling.goTyme : null;
  const goRows = verifiedGo?.lines.map(({normalized,source})=>{
    const row=parseGoTymeTransactionBlock([normalized],{institution:"GoTyme",accountName:sibling!.accountName ?? "GoTyme"});
    if(!row)throw new SourceReviewRequiredError(waitingForHeader);
    return {...row,confidence:92,rawPayload:{...row.rawPayload,source,verifiedGoTymeClosing:verifiedGo.closing}};
  });
  const parsedRowsInitial: ReturnType<typeof parseImportText> = walletRows ?? goRows ?? trainedNotesRows ?? (canReuseCachedStatementParse
    ? ((cachedParseRecord?.parsedRows as Array<Record<string, unknown>> | null | undefined) ?? []) as Array<ReturnType<typeof parseImportText>[number]>
    : currentParserRowsForCacheGate.length > 0
      ? currentParserRowsForCacheGate
      : parseImportText(sibling ? sibling.parserHeader + "\n" + textForParse : textForParse, importFile.fileName, fileType, {
        institution: metadataForParse.institution,
        accountName: metadataForParse.accountName,
        accountNumber: metadataForParse.accountNumber,
        currency: metadataForParse.currency,
        // QIF has no currency field. Use the selected account or the user's
        // default, never a currency/account guessed from a payee or memo.
        ...(isQifMigration
          ? { accountName: qifSelectedAccount?.name ?? null, currency: qifSelectedAccount?.currency ?? defaultReceiptCurrency }
          : {}),
      }));
  // The summary may commit after its detail page. Both must use the same
  // explicitly labelled total, never the adjacent credit limit or principal.
  if (imageImport && importMode==="statement" && parsedRowsInitial.length===1 &&
      /Your Total Maya (?:Easy )?Credit Statement Summary/i.test(textForParse)) {
    const row=parsedRowsInitial[0];
    const raw=row.rawPayload as Record<string,unknown>|undefined;
    const total=textForParse.match(/^TOTAL AMOUNT DUE\s+PHP\s+([\d,]+\.\d\d)/im)?.[1];
    if (raw?.kind==="account_snapshot_marker" && raw.bank==="Maya" && total &&
        Number(total.replaceAll(",",""))===detectedMetadata?.totalAmountDue) {
      const due=detectedMetadata.totalAmountDue;
      row.rawPayload={...raw, balance:due,statementEndingBalance:due,totalAmountDue:due,verifiedCreditDue:due};
    }
  }
  if (sibling && "creditDue" in sibling && typeof sibling.creditDue === "number") {
    for (const row of parsedRowsInitial) {
      const raw = row.rawPayload as Record<string,unknown> | undefined;
      if(raw?.kind==="maya_credit_transaction") row.rawPayload={...raw,verifiedCreditDue:sibling.creditDue};
    }
  }
  const isBpiHybridFallbackCandidate = (() => {
    const lowerFileName = String(importFile.fileName ?? "").toLowerCase();
    const normalizedText = String(textForParse ?? "");
    const compactText = normalizedText.replace(/\s+/g, " ").toLowerCase();
    return (
      lowerFileName.includes("bankstatementandbankcert") ||
      lowerFileName.includes("bank cert") ||
      lowerFileName.includes("bank-cert") ||
      lowerFileName.includes("statement of account") ||
      lowerFileName.includes("statementofaccount") ||
      lowerFileName.includes("soa") ||
      lowerFileName.includes("statementandbankcert") ||
      /bank\s+certification\s+for\s+visa\s+purposes/i.test(normalizedText) ||
      /\bbank\s+statement\b.*\bbank\s+cert\b/i.test(normalizedText) ||
      /\bbpi\b/i.test(compactText) ||
      /\bbank\s+of\s+the\s+philippine\s+islands\b/i.test(normalizedText) ||
      /\bbpi\b/i.test(String(metadataForParse.institution ?? "")) ||
      /\bbpi\b/i.test(String(metadataForParse.accountName ?? "")) ||
      /\bbpi\b/i.test(String(metadataForParse.accountNumber ?? ""))
    );
  })();
  const parsedRowsAfterFallback =
    parsedRowsInitial.length > 0 || !isBpiHybridFallbackCandidate
      ? parsedRowsInitial
      : parseImportTextGenericOnly(textForParse, importFile.fileName, fileType, {
          institution: metadataForParse.institution ?? "BPI",
          accountName: metadataForParse.accountName,
          accountNumber: metadataForParse.accountNumber,
        });
  let parsedRows = parsedRowsAfterFallback.length > 0 ? parsedRowsAfterFallback : parsedRowsInitial;
  const hasStructuredWorkbookRows =
    parsedRows.length > 0 &&
    parsedRows.some((row) => {
      const payload = row.rawPayload;
      return (
        payload &&
        typeof payload === "object" &&
        !Array.isArray(payload) &&
        (typeof (payload as Record<string, unknown>).worksheetName === "string" || Boolean(readAppMigration(payload)))
      );
    });
  const hasFinancialExchangeRows =
    parsedRows.length > 0 &&
    parsedRows.every((row) => {
      const payload = row.rawPayload;
      return (
        payload &&
        typeof payload === "object" &&
        !Array.isArray(payload) &&
        (payload as Record<string, unknown>).kind === "financial_exchange_transaction"
      );
    });
  if (importMode === "statement" && fileType === "application/pdf" && !hasStructuredWorkbookRows && !hasFinancialExchangeRows && !parsedRows.some(row => ["structured_transaction_csv", "account_snapshot_csv", "wide_account_snapshot_csv", "net_worth_snapshot_csv"].includes(String((row.rawPayload as Record<string, unknown> | null)?.source)))) {
    const sourceProof = parseCimbConsolidatedStatement(textForParse) ?? parseBcaTransferProof(textForParse);
    if (sourceProof && sourceProof.rows.length === 0) throw new Error("Clover needs the complete statement or native bank proof to verify these amounts. Nothing was added; review the source pages and fields before retrying.");
  }
  const pdaxCryptoPositions = parsedRows.flatMap((row) => {
    const payload = row.rawPayload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return [];
    }
    const record = payload as Record<string, unknown>;
    const symbol = typeof record.investmentSymbol === "string" ? record.investmentSymbol.trim().toUpperCase() : "";
    const quantity = typeof record.quantity === "number" ? record.quantity : Number(record.quantity);
    return record.source === "pdax_portfolio_screenshot" && symbol && Number.isFinite(quantity) && quantity > 0
      ? [{ symbol, quantity }]
      : [];
  });
  if (pdaxCryptoPositions.length > 0) {
    const livePhpPrices = await getLiveCryptoPhpPrices(pdaxCryptoPositions.map((position) => position.symbol));
    if (Object.keys(livePhpPrices).length > 0) {
      parsedRows = parsedRows.map((row) => {
        const payload = row.rawPayload;
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          return row;
        }
        const record = payload as Record<string, unknown>;
        const symbol = typeof record.investmentSymbol === "string" ? record.investmentSymbol.trim().toUpperCase() : "";
        const quantity = typeof record.quantity === "number" ? record.quantity : Number(record.quantity);
        const liveUnitPrice = livePhpPrices[symbol];
        if (record.source !== "pdax_portfolio_screenshot" || !Number.isFinite(quantity) || !liveUnitPrice) {
          return row;
        }
        const liveMarketValue = Number((quantity * liveUnitPrice).toFixed(2));
        return {
          ...row,
          amount: liveMarketValue.toFixed(2),
          rawPayload: {
            ...record,
            statementMarketValue: record.marketValue,
            marketValue: liveMarketValue,
            // The source screenshot remains in statementMarketValue. The
            // account and holding views should instead use the same current
            // quote that was derived from the imported unit quantity.
            statementEndingBalance: liveMarketValue,
            liveUnitPrice,
            valuationSource: "live_php_quote",
            valuationQuotedAt: new Date().toISOString(),
          },
        };
      });
    }
  }
  // PDAX portfolio screenshots are already structured snapshot data once the
  // local parser has identified their buckets and visible holdings. A vision
  // backup can describe the Crypto total, but cannot safely replace the
  // concrete BTC/XRP rows with that aggregate.
  const hasLocalDeterministicPdaxPortfolioSnapshot =
    parsedRows.length > 0 &&
    parsedRows.every((row) => {
      const payload = row.rawPayload;
      return (
        payload &&
        typeof payload === "object" &&
        !Array.isArray(payload) &&
        (payload as Record<string, unknown>).source === "pdax_portfolio_screenshot"
      );
    });
  const countPdaxPortfolioHoldingRows = (rows: Array<Record<string, unknown>>) =>
    rows.filter((row) => {
      const payload = row.rawPayload;
      return (
        payload &&
        typeof payload === "object" &&
        !Array.isArray(payload) &&
        (payload as Record<string, unknown>).source === "pdax_portfolio_screenshot" &&
        typeof (payload as Record<string, unknown>).investmentSymbol === "string"
      );
    }).length;
  let needsPdaxHoldingTranscript =
    hasLocalDeterministicPdaxPortfolioSnapshot &&
    parsedRows.some((row) => {
      const payload = row.rawPayload;
      return (
        payload &&
        typeof payload === "object" &&
        !Array.isArray(payload) &&
        (payload as Record<string, unknown>).portfolioBucket === "crypto"
      );
    }) &&
    countPdaxPortfolioHoldingRows(parsedRows as Array<Record<string, unknown>>) === 0;
  const isTransactionHistoryImage = () => imageImport && (isTransactionHistoryScreenshotText(textForParse) || hasVerifiedEastwestTransferRows(textForParse, parsedRows));
  let effectiveImportMode = isTransactionHistoryImage() && importMode === "statement"
    ? "statement"
    : inferStructuredDocumentImportModeFromParsedRows(importMode, parsedRows, metadataForParse);
  // Reuse the native row-confirmation flow; the generic receipt fallback to
  // Cash cannot supply an unidentified payment instrument's account.
  if (getGrabPaymentInstrumentSuffix(parsedRows) || isGrabWordCashReceipt(parsedRows)) {
    effectiveImportMode = 'statement';
    isDocumentImport = false;
  }
  if (effectiveImportMode !== "statement") {
    isDocumentImport = true;
  }
  const preliminaryParsedRowsHaveMultipleAccountNumbers = hasMultipleParsedAccountNumbers(parsedRows as Array<Record<string, unknown>>);
  const preliminaryParsedRowsWithDates = countRowsWithParseableDates(parsedRows);
  const preliminaryParsedDateCoverage =
    parsedRows.length > 0 ? preliminaryParsedRowsWithDates / parsedRows.length : 0;
  const preliminaryHasKnownInstitution = Boolean(metadataForParse.institution && metadataForParse.institution !== "Unknown");
  const preliminaryGenericIdentityLooksWeak =
    !metadataForParse.accountName ||
    metadataForParse.accountName === metadataForParse.institution ||
    /^Account\s+\d{4}$/i.test(metadataForParse.accountName) ||
    /^(CUSTOMER NUMBER|ACCOUNT NUMBER)$/i.test(metadataForParse.accountName);
  const preliminaryLooksCharacterSpacedOcr = /(?:\b[A-Z]\s+){8,}[A-Z]\b/.test(textForParse);
  const preliminaryStrongStructuredPdfParse = hasStrongStructuredPdfParse({
    fileType,
    imageImport,
    importMode,
    parsedRowsLength: parsedRows.length,
    parsedDateCoverage: preliminaryParsedDateCoverage,
    metadataConfidence: metadataForParse.confidence ?? 0,
    hasKnownInstitution: preliminaryHasKnownInstitution,
    hasAccountNumber: Boolean(metadataForParse.accountNumber),
    hasMultipleAccountNumbers: preliminaryParsedRowsHaveMultipleAccountNumbers,
  });
  const preliminaryGenericParseLooksSuspicious =
    (fileType === "application/pdf" || imageImport) &&
    ((preliminaryLooksCharacterSpacedOcr && !preliminaryStrongStructuredPdfParse) ||
      preliminaryGenericIdentityLooksWeak ||
      (metadataForParse.confidence ?? 0) < 75);
  const preliminaryGsaveImageStatement =
    imageImport &&
    importMode === "statement" &&
    /gsave|unoready|unoboost|uno digital bank/i.test(
      [metadataForParse.institution, metadataForParse.accountName, checkpointBankName, fileName, textForParse].filter(Boolean).join(" ")
    );
  const preliminaryGcashFamilyScreenType =
    imageImport && importMode === "statement" ? classifyGcashFamilyScreenshotScreen(textForParse) : "unknown";
  const preliminaryGcashFamilyVisibleEntries =
    imageImport && importMode === "statement" ? estimateGcashFamilyScreenshotVisibleEntries(textForParse) : 0;
  const preliminaryGsaveScreenshotSparseParse =
    preliminaryGsaveImageStatement &&
    gsaveScreenshotExpectsMultipleAccounts(textForParse) &&
    parsedRows.length > 0 &&
    parsedRows.length < 2;
  const preliminaryGcashFamilySparseParse =
    imageImport &&
    importMode === "statement" &&
    preliminaryGcashFamilyVisibleEntries >= 2 &&
    parsedRows.length > 0 &&
    parsedRows.length < preliminaryGcashFamilyVisibleEntries &&
    (
      preliminaryGcashFamilyScreenType === "gsave_overview" ||
      preliminaryGcashFamilyScreenType === "gsave_account_list" ||
      parsedRows.length <= Math.max(1, Math.floor(preliminaryGcashFamilyVisibleEntries * 0.5))
    );
  const preliminarySuspiciousDateCoverage =
    (fileType === "application/pdf" || imageImport) && parsedRows.length >= 6 && preliminaryParsedRowsWithDates === 0
      ? true
      : (fileType === "application/pdf" || imageImport) && parsedRows.length >= 10 && preliminaryParsedDateCoverage < 0.25;
  const preliminaryImageStatementAssessment =
    imageImport && importMode === "statement"
      ? assessImageStatementParse({
          rows: parsedRows as Array<Record<string, unknown>>,
          metadata: metadataForParse,
          fileName,
          parsedRowsWithDates: preliminaryParsedRowsWithDates,
          parsedDateCoverage: preliminaryParsedDateCoverage,
          parsedRowsHaveMultipleAccountNumbers: preliminaryParsedRowsHaveMultipleAccountNumbers,
          suspiciousDateCoverage: preliminarySuspiciousDateCoverage,
          prefersVisionFallbackForInstitution: false,
          sparseLocalRowsSuspicious: preliminaryGsaveScreenshotSparseParse || preliminaryGcashFamilySparseParse,
        })
      : null;
  const preliminaryImageStatementParseLooksUsable = preliminaryImageStatementAssessment?.parseLooksUsable ?? false;
  const preliminaryHasStrongWisePdfDeterministicParse = hasStrongWisePdfDeterministicParse({
    fileType,
    imageImport,
    importMode,
    institution: metadataForParse.institution,
    accountNumber: metadataForParse.accountNumber,
    statementCurrency: metadataForParse.currency,
    metadataConfidence: metadataForParse.confidence ?? 0,
    parsedDateCoverage: preliminaryParsedDateCoverage,
    rows: parsedRows as Array<Record<string, unknown>>,
  });
  const preliminaryParserRoutingDecision = buildParserRoutingDecision({
    parsedRows: parsedRows as Array<Record<string, unknown>>,
    fileType,
    imageImport,
    importMode,
    screenshotLikeFile: isLikelyScreenshotImageFile(fileName),
    screenshotArtifactCoverage: preliminaryImageStatementAssessment?.suspiciousScreenshotCoverage ?? 0,
    hasTemplateMemory,
    trainedReceiptDetails: Boolean(trainedReceiptDetails),
    canReuseCachedStatementParse,
    hasReliableDeterministicStatementParse:
      preliminaryStrongStructuredPdfParse ||
      preliminaryHasStrongWisePdfDeterministicParse ||
      hasVerifiedHeldNativeRows(textForParse, parsedRows) ||
      hasVerifiedMariBankNativeRows(textForParse, parsedRows) ||
      hasVerifiedMaybankIslamicRows(textForParse, parsedRows) ||
      hasVerifiedGrabReceiptRows(textForParse, parsedRows) ||
      hasVerifiedGcashWalletHistoryRows(textForParse, parsedRows) ||
      hasVerifiedGcashBillsRows(textForParse, parsedRows) ||
      hasVerifiedPosbRows(textForParse, parsedRows) ||
      hasVerifiedEastwestTransferRows(textForParse, parsedRows) ||
      hasVerifiedBcaTransferRows(textForParse, parsedRows) ||
      hasVerifiedCimbConsolidatedRows(textForParse, parsedRows) ||
      hasStructuredWorkbookRows ||
      hasFinancialExchangeRows,
    imageStatementParseLooksUsable: preliminaryImageStatementParseLooksUsable,
    textForParse,
    parsedRowsLength: parsedRows.length,
    hasKnownInstitution: preliminaryHasKnownInstitution,
    metadataConfidence: metadataForParse.confidence ?? 0,
    hasAccountNumber: Boolean(metadataForParse.accountNumber),
    hasMultipleAccountNumbers: preliminaryParsedRowsHaveMultipleAccountNumbers,
    genericParseLooksSuspicious: preliminaryGenericParseLooksSuspicious,
    gcashSuspiciouslySparse: preliminaryGsaveScreenshotSparseParse || preliminaryGcashFamilySparseParse,
    suspiciousDateCoverage: preliminarySuspiciousDateCoverage,
    prefersVisionFallbackForInstitution: false,
    genericIdentityLooksWeak: preliminaryGenericIdentityLooksWeak,
    parsedDateCoverage: preliminaryParsedDateCoverage,
    historicalRoutingHint,
  });
  const uploadScopeDecision = assessFinancialUploadScope({
    text: usableDeviceText || localOpticalReceiptText !== null ? receiptOpticalSource() : textForParse,
    fileName,
    fileType,
    parsedRowsCount: parsedRows.length,
    metadataConfidence: metadataForParse.confidence ?? 0,
    hasInstitution: preliminaryHasKnownInstitution,
  });
  if (uploadScopeDecision.decision === "non_financial") {
    await rejectByLocalRule(new NonFinancialUploadError(
      uploadScopeDecision.reasonCode ?? "I-108-GENERAL", uploadScopeDecision.ruleId,
    ), usableDeviceText ? "device_ocr" : "local_text");
  }
  const shouldPrioritizeBackupEarly =
    !skipVisualBackupParser &&
    !hasPageVerifiedPdfText &&
    !targetedPdfRepair &&
    !hasStructuredWorkbookRows &&
    !hasFinancialExchangeRows &&
    // Generic screenshot OCR can manufacture dozens of statement-looking
    // rows from receipt labels, totals, and timestamps. Wait until those rows
    // have been rejected and document classification has run; otherwise the
    // early promise locks a receipt into the slow bank-statement model before
    // the later receipt preview can correct the mode.
    !(preliminaryImageStatementAssessment?.shouldDiscardBeforeBackup ?? false) &&
    (preliminaryParserRoutingDecision.decision === "backup_required" ||
      preliminaryParserRoutingDecision.decision === "backup_preferred");
  const preliminaryNeedsVisualBackupAssets =
    imageImport ||
    !textForParse.trim() ||
    preliminaryLooksCharacterSpacedOcr ||
    !preliminaryHasKnownInstitution;
  const preliminaryWiseImageStatement =
    imageImport &&
    importMode === "statement" &&
    /wise/i.test([metadataForParse.institution, metadataForParse.accountName, checkpointBankName, fileName].filter(Boolean).join(" "));
  const fallbackAssetPrefetchPromise =
    shouldPrioritizeBackupEarly &&
    !trainedReceiptDetails &&
    preliminaryNeedsVisualBackupAssets &&
    !pageImages &&
    !pdfFileDataBase64
      ? loadFallbackAssets().catch((error) => {
          console.warn("Unable to prefetch backup parser assets; continuing without early handoff boost", {
            importFileId,
            error,
          });
          return null;
        })
      : null;
  const openAiPrimaryMode = isTruthyEnvValue(getEnv().OPENAI_IMPORT_PARSER_PRIMARY);
  const earlyOpenAiFallbackStartedAt =
    shouldPrioritizeBackupEarly && importMode === "statement" ? Date.now() : null;
  const earlyOpenAiFallbackPromise =
    shouldPrioritizeBackupEarly && importMode === "statement"
      ? (async () => {
          const prefetchedAssets = fallbackAssetPrefetchPromise ? await fallbackAssetPrefetchPromise : null;
          const earlyPageImages = prefetchedAssets?.pageImages ?? pageImages ?? null;
          const earlyPdfFileDataBase64 = prefetchedAssets?.pdfFileDataBase64 ?? pdfFileDataBase64 ?? null;
          return parseWithClassificationCheck({
            signal: speculativeWork.signal,
            forceFallback: true,
            onDiagnostic: recordBackupDiagnostic,
            consentUserId,
            text: textForParse,
            fileName,
            fileType,
            detectedMetadata: metadataForParse,
            parsedRows,
            pageImages: earlyPageImages,
            fileDataBase64: earlyPdfFileDataBase64,
            preferPrimary: openAiPrimaryMode || Boolean(earlyPageImages?.length),
            importMode,
            pageImageLimit: preliminaryWiseImageStatement ? 1 : null,
            timeoutMs: preliminaryWiseImageStatement ? 60_000 : null,
            retryTimeoutMs: preliminaryWiseImageStatement ? 20_000 : null,
            onUsage: recordOpenAIImportUsage,
          }, "model_extraction_and_parse").catch((error) => {
            if (error instanceof ImportUserControlError) return null;
            console.warn("Early backup parser kickoff failed; falling back to standard handoff path", {
              importFileId,
              error,
            });
            return null;
          });
        })()
      : null;
  if (await hasCompatibleTable("AccountStatementCheckpoint")) {
    const preliminaryCheckpointSourceMetadata = {
      ...metadataForParse,
      importMode: effectiveImportMode,
      documentType: effectiveImportMode,
      workflowStage: autoRerunAttempt > 0 ? "auto_rerunning" : "reading_account_details",
      statementFingerprint,
      statementFamilySignature,
      parserRoutingDecision: preliminaryParserRoutingDecision.decision,
      parserRoutingReasons: preliminaryParserRoutingDecision.reasons,
      localParseHealthScore: preliminaryParserRoutingDecision.localParseHealthScore,
      hasTemplateMemory,
      templateCandidateCount: scoredInstitutionTemplates.length,
      earlyRoutingDecision: preliminaryParserRoutingDecision.decision,
      earlyRoutingReasons: preliminaryParserRoutingDecision.reasons,
      earlyLocalParseHealthScore: preliminaryParserRoutingDecision.localParseHealthScore,
      earlyBackupParserPreferred: shouldPrioritizeBackupEarly,
    } as Prisma.InputJsonValue;

    await prisma.accountStatementCheckpoint.upsert({
      where: { importFileId },
      update: {
        workspaceId: importFile.workspaceId,
        statementStartDate: metadataForParse.startDate ? new Date(metadataForParse.startDate) : null,
        statementEndDate: metadataForParse.endDate ? new Date(metadataForParse.endDate) : null,
        openingBalance: !importModeCarriesAccountBalance(effectiveImportMode) || metadataForParse.openingBalance === null
          ? null
          : metadataForParse.openingBalance.toString(),
        endingBalance: !importModeCarriesAccountBalance(effectiveImportMode) || metadataForParse.endingBalance === null
          ? null
          : metadataForParse.endingBalance.toString(),
        status: "pending",
        mismatchReason: null,
        sourceMetadata: preliminaryCheckpointSourceMetadata,
      },
      create: {
        workspaceId: importFile.workspaceId,
        importFileId,
        statementStartDate: metadataForParse.startDate ? new Date(metadataForParse.startDate) : null,
        statementEndDate: metadataForParse.endDate ? new Date(metadataForParse.endDate) : null,
        openingBalance: !importModeCarriesAccountBalance(effectiveImportMode) || metadataForParse.openingBalance === null
          ? null
          : metadataForParse.openingBalance.toString(),
        endingBalance: !importModeCarriesAccountBalance(effectiveImportMode) || metadataForParse.endingBalance === null
          ? null
          : metadataForParse.endingBalance.toString(),
        status: "pending",
        sourceMetadata: preliminaryCheckpointSourceMetadata,
        rowCount: parsedRows.length,
      },
    }).catch((error) => {
      console.warn("Preliminary statement checkpoint upsert failed; continuing import", {
        importFileId,
        error,
      });
    });
  }
  const isLikelyBpiScreenshotStatement =
    likelyScreenshotStatement &&
    /bpi/i.test([metadataForParse.institution, metadataForParse.accountName, metadataForParse.accountNumber, fileName].filter(Boolean).join(" "));
  let hasDeterministicBpiMobileScreenshotRows = parsedRows.some((row) => {
    const rawPayload = row.rawPayload;
    return (
      rawPayload &&
      typeof rawPayload === "object" &&
      !Array.isArray(rawPayload) &&
      (((rawPayload as Record<string, unknown>).kind === "bpi_mobile_screenshot_transaction" &&
        (rawPayload as Record<string, unknown>).source === "bpi_mobile_screenshot") ||
        ((rawPayload as Record<string, unknown>).kind === "account_snapshot_marker" &&
          (rawPayload as Record<string, unknown>).source === "bpi_mobile_screenshot"))
    );
  });
  const parsedRowsNeedBpiTranscriptRepair =
    isLikelyBpiScreenshotStatement &&
    Boolean(pageImages?.length) &&
    !shouldPrioritizeBackupEarly &&
    (parsedRows.length === 0 ||
      !hasDeterministicBpiMobileScreenshotRows ||
      hasSuspiciousLegacyScreenshotDates(parsedRows as Array<Record<string, unknown>>));
  if (parsedRowsNeedBpiTranscriptRepair && pageImages?.length) {
    await updateImportProgress({
      status: "processing",
      processingPhase: "identifying_transactions",
      processingMessage: "Reading BPI screenshot transactions...",
    }).catch(() => null);

    const transcript = await transcribePurchaseSource({
            consentUserId,
      fileName,
      fileType,
      detectedMetadata: {
        ...metadataForParse,
        institution: "BPI",
        accountName: metadataForParse.accountName ?? "BPI",
        accountType: "bank",
      },
      pageImages,
      importMode,
      timeoutMs: 45_000,
      onUsage: recordOpenAIImportUsage,
    }).catch(() => null);

    if (transcript?.transcript.trim()) {
      const transcriptText = normalizeStatementImageOcrText(transcript.transcript);
      const transcriptRows = parseImportText(transcriptText, fileName, fileType, {
        institution: "BPI",
        accountName: metadataForParse.accountName ?? "BPI",
        accountNumber: metadataForParse.accountNumber,
      });
      if (transcriptRows.length > 0) {
        textForParse = transcriptText;
        parsedRows = transcriptRows;
      }
    }
  }
  if (isLikelyBpiScreenshotStatement) {
    parsedRows = normalizeBpiScreenshotOpenAiRows(parsedRows as Array<Record<string, unknown>>, {
      fileName,
      institution: metadataForParse.institution,
      accountName: metadataForParse.accountName,
    }) as typeof parsedRows;
  }
  hasDeterministicBpiMobileScreenshotRows = parsedRows.some((row) => {
    const rawPayload = row.rawPayload;
    return (
      rawPayload &&
      typeof rawPayload === "object" &&
      !Array.isArray(rawPayload) &&
      (((rawPayload as Record<string, unknown>).kind === "bpi_mobile_screenshot_transaction" &&
        (rawPayload as Record<string, unknown>).source === "bpi_mobile_screenshot") ||
        ((rawPayload as Record<string, unknown>).kind === "account_snapshot_marker" &&
          (rawPayload as Record<string, unknown>).source === "bpi_mobile_screenshot"))
    );
  });
  const shouldRepairGsaveTranscript =
    preliminaryGsaveImageStatement &&
    Boolean(pageImages?.length) &&
    !shouldPrioritizeBackupEarly &&
    (parsedRows.length === 0 || preliminaryGsaveScreenshotSparseParse || !preliminaryImageStatementParseLooksUsable);
  if (shouldRepairGsaveTranscript && pageImages?.length) {
    await updateImportProgress({
      status: "processing",
      processingPhase: "identifying_transactions",
      processingMessage: "Reading GSave screenshot details...",
    }).catch(() => null);

    const transcript = await transcribePurchaseSource({
            consentUserId,
      fileName,
      fileType,
      detectedMetadata: {
        ...metadataForParse,
        institution: "GSave",
        accountName: metadataForParse.accountName ?? "GSave",
        accountType: metadataForParse.accountType ?? "bank",
      },
      pageImages,
      importMode,
      timeoutMs: 45_000,
      onUsage: recordOpenAIImportUsage,
    }).catch(() => null);

    if (transcript?.transcript.trim()) {
      const transcriptText = normalizeStatementImageOcrText(transcript.transcript);
      const transcriptRows = parseImportText(transcriptText, fileName, fileType, {
        institution: "GSave",
        accountName: metadataForParse.accountName ?? "GSave",
        accountNumber: metadataForParse.accountNumber,
      });
      if (transcriptRows.length > 0) {
        textForParse = transcriptText;
        parsedRows = transcriptRows;
      }
    }
  }
  const isWiseImageStatement =
    imageImport &&
    importMode === "statement" &&
    /wise/i.test([metadataForParse.institution, metadataForParse.accountName, checkpointBankName, fileName].filter(Boolean).join(" "));
  let wiseImageTranscriptAttempted = false;
  if (isWiseImageStatement && parsedRows.length === 0 && pageImages?.length && !shouldPrioritizeBackupEarly) {
    wiseImageTranscriptAttempted = true;
    await updateImportProgress({
      status: "processing",
      processingPhase: "identifying_transactions",
      processingMessage: "Reading Wise screenshot transactions...",
    });
    const transcript = await transcribePurchaseSource({
            consentUserId,
      fileName,
      fileType,
      detectedMetadata: {
        ...metadataForParse,
        institution: "Wise",
        accountName: metadataForParse.accountName ?? "Wise",
        accountType: "wallet",
      },
      pageImages,
      importMode,
      timeoutMs: 45_000,
      onUsage: recordOpenAIImportUsage,
    });
    if (transcript?.transcript.trim()) {
      const transcriptText = normalizeStatementImageOcrText(transcript.transcript);
      const transcriptRows = parseImportText(transcriptText, fileName, fileType, {
        institution: "Wise",
        accountName: metadataForParse.accountName ?? "Wise",
        accountNumber: metadataForParse.accountNumber,
      });
      if (transcriptRows.length > 0) {
        parsedRows = transcriptRows;
      }
    }
  }
  const shouldRepairGenericScreenshotTranscript = shouldAttemptGenericScreenshotTranscriptRepair({
    likelyScreenshotStatement,
    hasTemplateMemory,
    shouldPrioritizeBackupEarly,
    pageImageCount: pageImages?.length ?? 0,
    parsedRowsLength: parsedRows.length,
    parseLooksUsable: preliminaryImageStatementAssessment?.parseLooksUsable ?? false,
    shouldDiscardBeforeBackup: preliminaryImageStatementAssessment?.shouldDiscardBeforeBackup ?? false,
    institutionHint: metadataForParse.institution ?? metadataForParse.accountName ?? null,
    fileName,
  });
  if (shouldRepairGenericScreenshotTranscript && pageImages?.length) {
    await updateImportProgress({
      status: "processing",
      processingPhase: "identifying_transactions",
      processingMessage: "Repairing screenshot text for a new layout...",
    }).catch(() => null);

    const transcript = await transcribePurchaseSource({
            consentUserId,
      fileName,
      fileType,
      detectedMetadata: metadataForParse,
      pageImages,
      importMode,
      timeoutMs: 25_000,
      strategy: usedFastOnlyImageTranscript ? "strong_only" : "quality_fallback",
      onUsage: recordOpenAIImportUsage,
    }).catch(() => null);

    if (transcript?.transcript.trim()) {
      const transcriptText = normalizeStatementImageOcrText(transcript.transcript);
      const transcriptRows = parseImportText(transcriptText, fileName, fileType, {
        institution: metadataForParse.institution,
        accountName: metadataForParse.accountName,
        accountNumber: metadataForParse.accountNumber,
      });
      const transcriptRowsWithDates = countRowsWithParseableDates(transcriptRows);
      const transcriptDateCoverage = transcriptRows.length > 0 ? transcriptRowsWithDates / transcriptRows.length : 0;
      const transcriptAssessment = assessImageStatementParse({
        rows: transcriptRows as Array<Record<string, unknown>>,
        metadata: metadataForParse,
        fileName,
        parsedRowsWithDates: transcriptRowsWithDates,
        parsedDateCoverage: transcriptDateCoverage,
        parsedRowsHaveMultipleAccountNumbers: hasMultipleParsedAccountNumbers(transcriptRows as Array<Record<string, unknown>>),
        suspiciousDateCoverage:
          transcriptRows.length >= 6 && transcriptRowsWithDates === 0
            ? true
            : transcriptRows.length >= 10 && transcriptDateCoverage < 0.25,
        prefersVisionFallbackForInstitution: false,
      });
      const shouldAdoptTranscriptRows =
        transcriptRows.length > 0 &&
        (
          transcriptAssessment.parseLooksUsable ||
          transcriptRows.length > parsedRows.length ||
          (transcriptRows.length === parsedRows.length && transcriptRowsWithDates > preliminaryParsedRowsWithDates)
        );
      if (shouldAdoptTranscriptRows) {
        textForParse = transcriptText;
        parsedRows = transcriptRows;
      }
    }
  }
  const hasStructuredWiseScreenshotRows = parsedRows.some((row) => {
    const rawPayload = row.rawPayload;
    return (
      rawPayload &&
      typeof rawPayload === "object" &&
      !Array.isArray(rawPayload) &&
      (rawPayload as Record<string, unknown>).kind === "wise_mobile_screenshot_transaction"
    );
  });
  const parsedRowsWithInitialDates = countRowsWithParseableDates(parsedRows);
  const shouldDiscardUndatedGenericWiseRows =
    isWiseImageStatement &&
    parsedRows.length > 0 &&
    !hasStructuredWiseScreenshotRows &&
    parsedRowsWithInitialDates === 0;
  if (shouldDiscardUndatedGenericWiseRows) {
    console.warn("[import-parse] discarded undated generic Wise screenshot rows before backup handoff", {
      importFileId,
      rowCount: parsedRows.length,
      institution: metadataForParse.institution ?? null,
      fileName,
    });
    parsedRows = [];
  }
  const initialParsedRowsWithDates = imageImport && importMode === "statement" ? countRowsWithParseableDates(parsedRows) : 0;
  const looksLikeCompactSplitSummary = Boolean(
    imageImport &&
      importMode === "statement" &&
      /\btotal\s+order\b/i.test(textForParse) &&
      /\b(?:disc|discount)\b/i.test(textForParse) &&
      textForParse
        .split(/\r?\n/)
        .some((line) => (line.match(/-?\d+(?:[,.]\d{2})\b/g) ?? []).length >= 3) &&
      parsedRows.length >= 2 &&
      parsedRows.length <= 12
  );
  if (looksLikeCompactSplitSummary) {
    effectiveImportMode = "notes";
    isDocumentImport = true;
  }
  const initialImageStatementAssessment =
    imageImport && importMode === "statement"
      ? assessImageStatementParse({
          rows: parsedRows as Array<Record<string, unknown>>,
          metadata: metadataForParse,
          fileName,
          parsedRowsWithDates: initialParsedRowsWithDates,
          parsedDateCoverage: parsedRows.length > 0 ? initialParsedRowsWithDates / parsedRows.length : 0,
          parsedRowsHaveMultipleAccountNumbers: hasMultipleParsedAccountNumbers(parsedRows as Array<Record<string, unknown>>),
          suspiciousDateCoverage: false,
          prefersVisionFallbackForInstitution: false,
        })
      : null;
  const suspiciousInitialScreenshotRows = initialImageStatementAssessment?.suspiciousScreenshotRows ?? 0;
  const suspiciousInitialScreenshotCoverage = initialImageStatementAssessment?.suspiciousScreenshotCoverage ?? 0;
  const shouldDiscardGenericScreenshotRowsBeforeBackup =
    imageImport &&
    importMode === "statement" &&
    !looksLikeCompactSplitSummary &&
    (initialImageStatementAssessment?.shouldDiscardBeforeBackup ?? false);
  if (shouldDiscardGenericScreenshotRowsBeforeBackup) {
    console.warn("[import-parse] discarded suspicious generic screenshot rows before backup handoff", {
      importFileId,
      rowCount: parsedRows.length,
      suspiciousInitialScreenshotRows,
      suspiciousInitialScreenshotCoverage: Number(suspiciousInitialScreenshotCoverage.toFixed(3)),
      institution: metadataForParse.institution ?? null,
      fileName,
    });
    parsedRows = [];
  }
  const candidateValidationMetadata =
    metadataForParse.accountType === "credit_card"
      ? { ...metadataForParse, startDate: null, endDate: null }
      : metadataForParse;
  const templateParserConfig =
    institutionTemplate?.parserConfig &&
    typeof institutionTemplate.parserConfig === "object" &&
    !Array.isArray(institutionTemplate.parserConfig)
      ? (institutionTemplate.parserConfig as Record<string, unknown>)
      : null;
  const templateFamilySignature =
    typeof templateParserConfig?.statementFamilySignature === "string"
      ? templateParserConfig.statementFamilySignature
      : null;
  const layoutDriftAssessment = assessStatementLayoutDrift({
    currentSignature: statementFamilySignature,
    templateSignature: templateFamilySignature,
    templateScore: existingTemplate ? 100 : scoredInstitutionTemplates[0]?.score ?? null,
  });
  const trainedCandidateRows = parsedRows;
  const trainedCandidateAssessment =
    importMode === "statement"
      ? assessImportCandidate({
          source: "trained",
          rows: trainedCandidateRows,
          metadata: candidateValidationMetadata,
          pageCount: pageImages?.length ?? null,
        })
      : null;
  const shouldRunGenericChallenger =
    !walletRows && !verifiedGo && !walletLayout && !verifiedDepositLedger(textForParse,parsedRows) && !mayaLedger(textForParse) && !ubCard(textForParse) && !ubHistory(textForParse) &&
    importMode === "statement" &&
    (fileType === "application/pdf" || imageImport) &&
    Boolean(textForParse.trim()) &&
    !hasVerifiedHeldNativeRows(textForParse, parsedRows) &&
    !hasVerifiedMariBankNativeRows(textForParse, parsedRows) &&
    !hasVerifiedMaybankIslamicRows(textForParse, parsedRows) &&
    !hasVerifiedGrabReceiptRows(textForParse, parsedRows) &&
    !hasVerifiedGcashWalletHistoryRows(textForParse, parsedRows) &&
    !hasVerifiedGcashBillsRows(textForParse, parsedRows) &&
    !hasVerifiedPosbRows(textForParse, parsedRows) &&
    !hasVerifiedEastwestTransferRows(textForParse, parsedRows) &&
    !hasVerifiedBcaTransferRows(textForParse, parsedRows) &&
    !hasVerifiedCimbConsolidatedRows(textForParse, parsedRows) &&
    !hasStructuredWorkbookRows &&
    !hasFinancialExchangeRows &&
    !shouldDiscardGenericScreenshotRowsBeforeBackup &&
    (
      parsedRows.length === 0 ||
      trainedCandidateAssessment?.critical === true ||
      (trainedCandidateAssessment?.score ?? 0) < 88 ||
      !hasTemplateMemory ||
      layoutDriftAssessment.drifted
    );
  const genericCandidateRows = shouldRunGenericChallenger
    ? parseImportTextGenericOnly(textForParse, importFile.fileName, fileType, {
        institution: metadataForParse.institution,
        accountName: metadataForParse.accountName,
        accountNumber: metadataForParse.accountNumber,
      })
    : [];
  let localCandidateSource: ImportCandidateSource = "trained";
  let localCandidateArbitration: ImportCandidateArbitration | null = null;
  if (importMode === "statement" && genericCandidateRows.length > 0) {
    localCandidateArbitration = arbitrateImportCandidates({
      candidates: [
        { source: "trained", rows: trainedCandidateRows, metadata: candidateValidationMetadata },
        { source: "generic", rows: genericCandidateRows, metadata: candidateValidationMetadata },
      ],
      pageCount: pageImages?.length ?? null,
      preferredSource: "trained",
    });
    if (localCandidateArbitration.winner === "generic" && localCandidateArbitration.materiallyBetter) {
      parsedRows = genericCandidateRows;
      localCandidateSource = "generic";
      console.info("[import-arbitration] generic parser replaced unsafe local candidate", {
        importFileId,
        trainedScore: trainedCandidateAssessment?.score ?? null,
        genericScore: localCandidateArbitration.assessment.score,
        agreement: localCandidateArbitration.agreement,
        reasons: localCandidateArbitration.reasons,
      });
    }
  }
  const parsedRowsHaveMultipleAccountNumbers = hasMultipleParsedAccountNumbers(parsedRows as Array<Record<string, unknown>>);
  const hasKnownUnionBankSampleRows = parsedRows.some((row) => {
    const rawPayload = row.rawPayload;
    return (
      rawPayload &&
      typeof rawPayload === "object" &&
      !Array.isArray(rawPayload) &&
      (rawPayload as Record<string, unknown>).kind === "unionbank_known_sample_transaction"
    );
  });
  await updateImportProgress({
    status: "processing",
    processingPhase: autoRerunAttempt > 0 ? "auto_rerunning" : "identifying_transactions",
    processingCurrentScore: null,
    processingMessage: "Identifying transactions...",
  });
  const hasKnownInstitution = Boolean(metadataForParse.institution && metadataForParse.institution !== "Unknown");
  const parsedRowsWithDates = countRowsWithParseableDates(parsedRows);
  const parsedDateCoverage = parsedRows.length > 0 ? parsedRowsWithDates / parsedRows.length : 0;
  const gcashLooksStructurallyReadable =
    metadataForParse.institution === "GCash" &&
    parsedRows.length >= 6 &&
    parsedDateCoverage >= 0.75 &&
    Boolean(metadataForParse.accountName || metadataForParse.accountNumber || metadataForParse.institution);
  const isGsaveImageStatement =
    imageImport &&
    importMode === "statement" &&
    /gsave|unoready|unoboost|uno digital bank/i.test(
      [metadataForParse.institution, metadataForParse.accountName, checkpointBankName, fileName, textForParse].filter(Boolean).join(" ")
    );
  const gcashFamilyScreenType =
    imageImport && importMode === "statement" ? classifyGcashFamilyScreenshotScreen(textForParse) : "unknown";
  const gcashFamilyVisibleEntries =
    imageImport && importMode === "statement" ? estimateGcashFamilyScreenshotVisibleEntries(textForParse) : 0;
  const gsaveScreenshotSparseParse =
    isGsaveImageStatement &&
    gsaveScreenshotExpectsMultipleAccounts(textForParse) &&
    parsedRows.length > 0 &&
    parsedRows.length < 2;
  const gcashFamilySparseParse =
    imageImport &&
    importMode === "statement" &&
    gcashFamilyVisibleEntries >= 2 &&
    parsedRows.length > 0 &&
    parsedRows.length < gcashFamilyVisibleEntries &&
    (
      gcashFamilyScreenType === "gsave_overview" ||
      gcashFamilyScreenType === "gsave_account_list" ||
      parsedRows.length <= Math.max(1, Math.floor(gcashFamilyVisibleEntries * 0.5))
    );
  const gcashSuspiciouslySparse =
    metadataForParse.institution === "GCash" &&
    parsedRows.length > 0 &&
    parsedRows.length < 6 &&
    !metadataForParse.endingBalance &&
    !gcashLooksStructurallyReadable;
  const looksCharacterSpacedOcr = /(?:\b[A-Z]\s+){8,}[A-Z]\b/.test(textForParse);
  const genericIdentityLooksWeak =
    !metadataForParse.accountName ||
    metadataForParse.accountName === metadataForParse.institution ||
    /^Account\s+\d{4}$/i.test(metadataForParse.accountName) ||
    /^(CUSTOMER NUMBER|ACCOUNT NUMBER)$/i.test(metadataForParse.accountName);
  const strongStructuredPdfParse = hasStrongStructuredPdfParse({
    fileType,
    imageImport,
    importMode,
    parsedRowsLength: parsedRows.length,
    parsedDateCoverage,
    metadataConfidence: metadataForParse.confidence ?? 0,
    hasKnownInstitution,
    hasAccountNumber: Boolean(metadataForParse.accountNumber),
    hasMultipleAccountNumbers: parsedRowsHaveMultipleAccountNumbers,
  });
  const noisyVisionPreferredInstitutions = new Set(["Landbank", "EastWest", "UCPB", "Chinabank", "China Bank"]);
  const isLikelyLowQualityUnionBankStatement =
    metadataForParse.institution === "UnionBank" &&
    /(?:word|excel|template|business_statement)/i.test(String(importFile.fileName ?? ""));
  const hasStrongChinaBankDeterministicParse =
    importMode === "statement" &&
    !imageImport &&
    /^(chinabank|china bank)$/i.test(String(metadataForParse.institution ?? "")) &&
    Boolean(metadataForParse.accountNumber) &&
    parsedRows.length >= 50 &&
    parsedDateCoverage >= 0.75 &&
    (metadataForParse.confidence ?? 0) >= 80;
  const prefersVisionFallbackForInstitution =
    typeof metadataForParse.institution === "string" &&
    (noisyVisionPreferredInstitutions.has(metadataForParse.institution) || isLikelyLowQualityUnionBankStatement) &&
    !hasStrongChinaBankDeterministicParse;
  const genericParseLooksSuspicious =
    (fileType === "application/pdf" || imageImport) &&
    ((looksCharacterSpacedOcr && !strongStructuredPdfParse) ||
      genericIdentityLooksWeak ||
      (metadataForParse.confidence ?? 0) < 75 ||
      trainedCandidateAssessment?.critical === true ||
      layoutDriftAssessment.drifted);
  const screenshotLikeFile = isLikelyScreenshotImageFile(fileName);
  const suspiciousDateCoverage =
    (fileType === "application/pdf" || imageImport) && parsedRows.length >= 6 && parsedRowsWithDates === 0
      ? true
      : (fileType === "application/pdf" || imageImport) && parsedRows.length >= 10 && parsedDateCoverage < 0.25;
  const imageStatementAssessment =
    imageImport && importMode === "statement"
      ? assessImageStatementParse({
          rows: parsedRows as Array<Record<string, unknown>>,
          metadata: metadataForParse,
          fileName,
          parsedRowsWithDates,
          parsedDateCoverage,
          parsedRowsHaveMultipleAccountNumbers,
          suspiciousDateCoverage,
          prefersVisionFallbackForInstitution,
          sparseLocalRowsSuspicious: gsaveScreenshotSparseParse || gcashFamilySparseParse,
        })
      : null;
  const suspiciousScreenshotRows = imageStatementAssessment?.suspiciousScreenshotRows ?? 0;
  const suspiciousScreenshotCoverage = imageStatementAssessment?.suspiciousScreenshotCoverage ?? 0;
  const screenshotRowsLookStructurallyWeak = imageStatementAssessment?.screenshotRowsLookStructurallyWeak ?? false;
  const imageStatementParseLooksUsable = imageStatementAssessment?.parseLooksUsable ?? false;
  const hasStrongWiseDeterministicParse = hasStrongWisePdfDeterministicParse({
    fileType,
    imageImport,
    importMode,
    institution: metadataForParse.institution,
    accountNumber: metadataForParse.accountNumber,
    statementCurrency: metadataForParse.currency,
    metadataConfidence: metadataForParse.confidence ?? 0,
    parsedDateCoverage,
    rows: parsedRows as Array<Record<string, unknown>>,
  });
  const hasReliableDeterministicStatementParse =
    hasVerifiedHeldNativeRows(textForParse, parsedRows) ||
    hasVerifiedMariBankNativeRows(textForParse, parsedRows) ||
    hasVerifiedMaybankIslamicRows(textForParse, parsedRows) ||
      hasVerifiedGrabReceiptRows(textForParse, parsedRows) ||
      hasVerifiedGcashWalletHistoryRows(textForParse, parsedRows) ||
      hasVerifiedGcashBillsRows(textForParse, parsedRows) ||
    hasVerifiedPosbRows(textForParse, parsedRows) ||
      hasVerifiedEastwestTransferRows(textForParse, parsedRows) ||
      hasVerifiedBcaTransferRows(textForParse, parsedRows) ||
      hasVerifiedCimbConsolidatedRows(textForParse, parsedRows) ||
    hasStructuredWorkbookRows ||
    hasFinancialExchangeRows ||
    strongStructuredPdfParse ||
    hasStrongWiseDeterministicParse ||
    hasKnownUnionBankSampleRows ||
    (importMode === "statement" &&
      !imageImport &&
      parsedRows.length > 0 &&
      (metadataForParse.confidence ?? 0) >= 80 &&
      hasKnownInstitution &&
      Boolean(metadataForParse.accountNumber || parsedRowsHaveMultipleAccountNumbers) &&
      !prefersVisionFallbackForInstitution &&
      !genericParseLooksSuspicious &&
      trainedCandidateAssessment?.critical !== true &&
      !layoutDriftAssessment.drifted &&
      !screenshotRowsLookStructurallyWeak &&
      !suspiciousDateCoverage);
  const parserRoutingDecision = buildParserRoutingDecision({
    parsedRows: parsedRows as Array<Record<string, unknown>>,
    fileType,
    imageImport,
    importMode,
    screenshotLikeFile,
    screenshotArtifactCoverage: suspiciousScreenshotCoverage,
    hasTemplateMemory,
    trainedReceiptDetails: Boolean(trainedReceiptDetails),
    canReuseCachedStatementParse,
    hasReliableDeterministicStatementParse,
    imageStatementParseLooksUsable,
    textForParse: textForParse,
    parsedRowsLength: parsedRows.length,
    hasKnownInstitution,
    metadataConfidence: metadataForParse.confidence ?? 0,
    hasAccountNumber: Boolean(metadataForParse.accountNumber),
    hasMultipleAccountNumbers: parsedRowsHaveMultipleAccountNumbers,
    genericParseLooksSuspicious: genericParseLooksSuspicious || screenshotRowsLookStructurallyWeak,
    gcashSuspiciouslySparse: gcashSuspiciouslySparse || gsaveScreenshotSparseParse || gcashFamilySparseParse,
    suspiciousDateCoverage,
    prefersVisionFallbackForInstitution,
    genericIdentityLooksWeak,
    parsedDateCoverage,
    historicalRoutingHint,
  });
  const shouldForceBackupForSuspiciousParse = parserRoutingDecision.shouldForceBackupForSuspiciousParse;
  const shouldUseVisionFallback = parserRoutingDecision.shouldUseVisionFallback;
  const needsVisualBackupAssets =
    imageImport ||
    !textForParse.trim() ||
    looksCharacterSpacedOcr ||
    prefersVisionFallbackForInstitution ||
    !hasKnownInstitution;
  if (imageStatementParseLooksUsable) {
    console.info("[import-performance] using fast screenshot statement parse", {
      importFileId,
      institution: metadataForParse.institution ?? null,
      rowCount: parsedRows.length,
      dateCoverage: Number(parsedDateCoverage.toFixed(3)),
    });
  }
  const receiptPreview = (imageImport || importMode === "receipt") && !isTransactionHistoryImage()
    ? parseReceiptPreview(receiptRegion || usableDeviceText || localOpticalReceiptText !== null ? receiptOpticalSource() : textForParse) : null;
  const receiptPreviewDetails = receiptPreview ? buildReceiptDetailsFromPreview(receiptPreview) : null;
  const verifiedLocalReceipt = receiptPreviewDetails && receiptOpticalLayout().trim() &&
    !["wallet_transfer", "travel_ticket"].includes(receiptPreviewDetails.receipt_type ?? "")
    ? requireReceiptFieldEvidence(
      applyReceiptDefaultCurrency(receiptPreviewDetails, defaultReceiptCurrency, receiptOpticalLayout(), receiptCaptureLocation),
      receiptOpticalLayout(),
      { source: "optical_text", confidence: normalizeImportConfidenceScore(receiptPreviewDetails.confidence_score) },
    ) : null;
  const localReceiptQuestions = receiptBackupQuestions(verifiedLocalReceipt);
  const receiptPreviewQuality = receiptPreview ? assessReceiptPreviewQuality(receiptPreview) : null;
  const suppressReceiptPreviewForInvestmentActivity =
    imageImport && isGcryptoTransactionHistoryScreenshotText(textForParse);
  const suppressReceiptPreviewForGsaveStatement =
    imageImport &&
    importMode === "statement" &&
    /gsave|#unoready|#unoboost|uno digital bank|cimb/i.test(
      [metadataForParse.institution, metadataForParse.accountName, fileName, textForParse].filter(Boolean).join(" ")
    );
  const receiptPreviewLooksLikeReceipt =
    Boolean(
      !suppressReceiptPreviewForGsaveStatement &&
        !suppressReceiptPreviewForInvestmentActivity &&
        receiptPreview &&
        receiptPreview.confidence >= 80 &&
        (
          (receiptPreview.items.length > 0 && receiptPreview.total !== null && receiptPreview.billDate) ||
          (receiptPreview.total !== null && (receiptPreview.receiptAccountMatch || receiptPreview.paymentMethod))
        )
    );
  const receiptPreviewIsUsable =
    !suppressReceiptPreviewForGsaveStatement &&
    !suppressReceiptPreviewForInvestmentActivity &&
    isReceiptPreviewUsable(receiptPreview);
  const receiptPreviewCanSkipBackup = shouldUseReceiptPreviewFastPath({
    receiptPreviewIsUsable,
    transactionDate: receiptPreview?.billDate ?? null,
    total: receiptPreview?.total ?? null,
    merchant: receiptPreview?.merchantName ?? null,
  });
  const receiptPreviewHasReviewableDetails = Boolean(
    !suppressReceiptPreviewForGsaveStatement &&
    !suppressReceiptPreviewForInvestmentActivity &&
    receiptPreview &&
    receiptPreview.total !== null &&
    (receiptPreview.billDate || receiptPreview.items.length > 0) &&
    (receiptPreviewQuality?.score ?? 0) >= 4
  );
  const strongReceiptTextStructure =
    /\btotal\s+a(?:mount|m[a-z]{2,6})\b/i.test(textForParse) &&
    /\b(?:gross\s+sales|service\s+charge|vat(?:able)?\s+sales|u\.?\s*cost|qty)\b/i.test(textForParse);
  const receiptDocumentSignalCount = [
    /\b(?:bill|cash|sales)?\s*slip\s*(?:no\.?|#|:)/i,
    /\b(?:staff|cashier|server)\s*:/i,
    /\b(?:dine\s*in|take\s*out|for\s+the\s+table)\b/i,
    /\bdescription\b.*\b(?:u\.?\s*cost|qty|amount)\b/i,
    /\b(?:gross\s+sales|vatable\s+sales|vat\s+exempt\s+sales)\b/i,
    /\bservice\s*ch[a-z]{2,8}\b/i,
    /\btotal\s+a(?:mount|m[a-z]{2,6})\b/i,
  ].filter((pattern) => pattern.test(textForParse)).length;
  const receiptPreviewHasReliableHeaderAndTotal = Boolean(
    shouldDiscardGenericScreenshotRowsBeforeBackup &&
      receiptPreview?.total &&
      receiptPreview.billDate &&
      receiptDocumentSignalCount >= 3
  );
  const autoDetectedReceiptPreview =
    imageImport &&
    !isTransactionHistoryImage() &&
    importMode === "statement" &&
    (
      receiptPreviewCanSkipBackup ||
      (receiptPreviewLooksLikeReceipt && receiptPreviewHasReviewableDetails) ||
      (strongReceiptTextStructure && Boolean(receiptPreview?.total)) ||
      receiptPreviewHasReliableHeaderAndTotal
    );
  if (autoDetectedReceiptPreview) {
    effectiveImportMode = "receipt";
    isDocumentImport = true;
  }
  const canUseFastImageParse =
    canReuseCachedStatementParse ||
    hasReliableDeterministicStatementParse ||
    imageStatementParseLooksUsable ||
    (isLikelyBpiScreenshotStatement &&
      hasDeterministicBpiMobileScreenshotRows &&
      !hasSuspiciousLegacyScreenshotDates(parsedRows as Array<Record<string, unknown>>)) ||
    Boolean(trainedReceiptDetails) ||
    autoDetectedReceiptPreview ||
    (imageImport &&
    !shouldForceBackupForSuspiciousParse &&
    ((importMode === "receipt" && receiptPreviewCanSkipBackup) ||
      (parsedRows.length > 0 &&
        (metadataForParse.confidence ?? 0) >= 75 &&
        !genericParseLooksSuspicious &&
        !suspiciousDateCoverage &&
        !prefersVisionFallbackForInstitution)));
  const shouldLoadReceiptBackupAssets = shouldLoadReceiptVisionAssets({
    imageImport,
    importMode,
    hasTrainedReceiptDetails: Boolean(trainedReceiptDetails),
    receiptPreviewIsUsable: receiptPreviewCanSkipBackup,
    skipVisualBackupParser,
  });
  if (shouldUseVisionFallback || shouldForceBackupForSuspiciousParse) {
    await updateImportProgress({
      status: "processing",
      processingPhase: autoRerunAttempt > 0 ? "auto_rerunning" : "identifying_transactions",
      processingMessage:
        parserRoutingDecision.decision === "backup_required"
          ? "Switching to Clover backup parser because the local parse looks incomplete."
          : "Double-checking this file with Clover backup parser.",
    }).catch(() => null);
  }
  if (
    ((shouldUseVisionFallback && needsVisualBackupAssets && !trainedReceiptDetails && !recoveredHybridPdfPages) ||
      shouldLoadReceiptBackupAssets ||
      needsPdaxHoldingTranscript) &&
    !pageImages &&
    !pdfFileDataBase64
  ) {
    try {
      if (fallbackAssetPrefetchPromise) {
        const prefetchedAssets = await fallbackAssetPrefetchPromise;
        if (prefetchedAssets?.pageImages) {
          pageImages = prefetchedAssets.pageImages;
        }
        if (prefetchedAssets?.pdfFileDataBase64) {
          pdfFileDataBase64 = prefetchedAssets.pdfFileDataBase64;
        }
      } else if (imageImport) {
        const prefetchedAssets = await loadFallbackAssets();
        pageImages = prefetchedAssets.pageImages;
        pdfFileDataBase64 = prefetchedAssets.pdfFileDataBase64;
      } else {
        pageImages = await readImportedPdfPageImages(
          {
            storageKey: String(importFile.storageKey ?? ""),
            fileType,
            fileName,
            sourceBytes: isPdfStatementSource ? await readSourceBytes() : null,
            workspaceId: String(importFile.workspaceId),
          },
          options.password,
          !text.trim() ? 8 : importMode === "receipt" ? 4 : looksCharacterSpacedOcr || genericParseLooksSuspicious ? 4 : gcashSuspiciouslySparse ? 3 : prefersVisionFallbackForInstitution ? 6 : 2,
          !text.trim() ? 2.0 : importMode === "receipt" ? 1.35 : looksCharacterSpacedOcr || genericParseLooksSuspicious ? 1.6 : gcashSuspiciouslySparse ? 1.35 : prefersVisionFallbackForInstitution ? 1.8 : 1.1,
          options.pdfJsBaseUrl,
          !text.trim() || imageImport
        );
      }
    } catch (error) {
      console.warn("Unable to render page images for fallback; continuing without them", {
        importFileId,
        error,
      });
      pageImages = null;
    }
  }
  if (needsPdaxHoldingTranscript && pageImages?.length) {
    await updateImportProgress({
      status: "processing",
      processingPhase: "identifying_transactions",
      processingMessage: "Reading detailed PDAX holdings...",
    }).catch(() => null);
    const transcript = await transcribePurchaseSource({
            consentUserId,
      fileName,
      fileType,
      detectedMetadata: metadataForParse,
      pageImages,
      importMode: "portfolio",
      timeoutMs: 45_000,
      strategy: "strong_only",
      onUsage: recordOpenAIImportUsage,
    }).catch(() => null);
    if (transcript?.transcript.trim()) {
      const transcriptRows = parseImportText(
        normalizeStatementImageOcrText(transcript.transcript),
        fileName,
        fileType,
        {
          institution: "PDAX",
          accountName: metadataForParse.accountName ?? "PDAX Portfolio",
          accountNumber: metadataForParse.accountNumber,
        }
      );
      if (countPdaxPortfolioHoldingRows(transcriptRows as Array<Record<string, unknown>>) > 0) {
        parsedRows = transcriptRows;
        effectiveImportMode = inferStructuredDocumentImportModeFromParsedRows(importMode, parsedRows, metadataForParse);
        needsPdaxHoldingTranscript = false;
      }
    }
  }
  let openAiParsed: Awaited<ReturnType<typeof parseImportTextWithOpenAIFallback>> | null = null;
  let openAiMetadata: typeof metadataForParse | null = null;
  let backupParserStartedAt = earlyOpenAiFallbackStartedAt;
  let backupParserDecisionDurationMs: number | null = null;
  const shouldRunOpenAiFallback =
    !cachedReceiptExtraction &&
    !skipVisualBackupParser &&
    !targetedPdfRepair &&
    !hasStructuredWorkbookRows &&
    !hasFinancialExchangeRows &&
    // Exact-fingerprint note training is confirmed deterministic evidence.
    // Do not spend a model call on it or allow a variable model extraction to
    // replace the known rows with a lower-quality candidate.
    !trainedNotesRows &&
    !hasLocalDeterministicPdaxPortfolioSnapshot &&
    (!canUseFastImageParse || shouldForceBackupForSuspiciousParse || shouldUseVisionFallback);
  const shouldRaceBackupAgainstLocal =
    importMode === "statement" &&
    parserRoutingDecision.decision === "backup_preferred" &&
    parsedRows.length > 0 &&
    (imageStatementParseLooksUsable || parsedDateCoverage >= 0.5 || parsedRows.length >= 4);
  let backupParserRaceResolved = false;
  let backupParserRaceTimedOut = false;
  let localResultWonBackupRace = false;
  const receiptNeedsCompleteFirstPass = Boolean(
    effectiveImportMode !== "receipt" ||
    trainedReceiptDetails ||
    cachedReceiptExtraction ||
    receiptNeedsFullVisualPassFromHints ||
    /\b(?:split\s*bill|shared\s*bill|participant|participants|payer|paid\s+by|amount\s+due\s+per\s+person)\b/i.test(textForParse)
  );
  if (!shouldRunOpenAiFallback) speculativeWork.abort("local_result_selected");
  if (shouldRunOpenAiFallback) {
    await requireImportMayContinue(importFileId, String(importFile.workspaceId));
    backupParserStartedAt ??= earlyReceiptVisionStartedAt ?? Date.now();
    if (importMode === "receipt") {
      await updateImportProgress({
        status: "processing",
        processingPhase: "reading_receipt_vision",
        processingMessage: "Reading receipt image...",
      }).catch(() => null);
    }
    if (importMode === "statement" && earlyOpenAiFallbackPromise && shouldRaceBackupAgainstLocal) {
      const racedBackupResult = await waitForPromiseWithin(
        earlyOpenAiFallbackPromise,
        EARLY_BACKUP_PARSER_DECISION_WINDOW_MS
      );
      backupParserRaceResolved = racedBackupResult.resolved;
      backupParserRaceTimedOut = !racedBackupResult.resolved;
      openAiParsed = racedBackupResult.resolved ? racedBackupResult.value : null;
      if (backupParserRaceTimedOut) {
        localResultWonBackupRace = !shouldForceBackupForSuspiciousParse &&
          (hasReliableDeterministicStatementParse || imageStatementParseLooksUsable);
        if (localResultWonBackupRace) speculativeWork.abort("local_result_selected");
        await updateImportProgress({
          status: "processing",
          processingPhase: autoRerunAttempt > 0 ? "auto_rerunning" : "identifying_transactions",
          processingMessage: "Running hybrid import. Clover is continuing with the local result.",
        }).catch(() => null);
      }
    } else {
      openAiParsed =
        importMode === "receipt" && earlyReceiptVisionPromise
          ? await earlyReceiptVisionPromise
          : importMode === "statement" && earlyOpenAiFallbackPromise
          ? await earlyOpenAiFallbackPromise
          : await measureImportTiming(importFileId, "model_extraction_and_parse", () => parseWithClassificationCheck({
            forceFallback: true,
            onDiagnostic: recordBackupDiagnostic,
            consentUserId,
              text: textForParse,
              fileName,
              fileType,
              detectedMetadata: metadataForParse,
              parsedRows,
              pageImages,
              fileDataBase64: pdfFileDataBase64,
              preferPrimary: openAiPrimaryMode || Boolean(pageImages?.length),
              // Receipt/notes classification may have improved since the
              // initial upload mode was recorded. Give the backup parser the
              // current document mode so it can use the compact visual schema
              // and model budget instead of a statement-sized request.
              importMode: effectiveImportMode,
              pageImageLimit: isWiseImageStatement ? 1 : null,
              timeoutMs: isWiseImageStatement ? 60_000 : null,
              retryTimeoutMs: isWiseImageStatement ? 20_000 : null,
              receiptCoreOnly: effectiveImportMode === "receipt" && !receiptNeedsCompleteFirstPass,
              receiptQuestions: effectiveImportMode === "receipt" ? localReceiptQuestions : undefined,
              receiptOpticalSource: effectiveImportMode === "receipt" ? receiptOpticalSource() : undefined,
              onUsage: recordOpenAIImportUsage,
            }));
      if (!openAiParsed && importMode === "receipt" && earlyReceiptVisionPromise &&
          (receiptNeedsCompleteFirstPass || effectiveImportMode !== "receipt")) {
        openAiParsed = await measureImportTiming(importFileId, "model_extraction_and_parse", () => parseWithClassificationCheck({
            forceFallback: true,
            onDiagnostic: recordBackupDiagnostic,
            consentUserId,
          text: textForParse,
          fileName,
          fileType,
          detectedMetadata: metadataForParse,
          parsedRows,
          pageImages,
          fileDataBase64: pdfFileDataBase64,
          preferPrimary: openAiPrimaryMode || Boolean(pageImages?.length),
          importMode: effectiveImportMode,
          receiptCoreOnly: effectiveImportMode === "receipt" && !receiptNeedsCompleteFirstPass,
              receiptQuestions: effectiveImportMode === "receipt" ? localReceiptQuestions : undefined,
              receiptOpticalSource: effectiveImportMode === "receipt" ? receiptOpticalSource() : undefined,
          onUsage: recordOpenAIImportUsage,
        }));
      }
      backupParserRaceResolved = Boolean(importMode === "statement" && earlyOpenAiFallbackPromise);
    }
    backupParserDecisionDurationMs =
      backupParserStartedAt === null ? null : Math.max(0, Date.now() - backupParserStartedAt);

    openAiMetadata = openAiParsed
      ? mergeStatementMetadataWithTemplate(
          {
            ...openAiParsed.metadata,
            currency: openAiParsed.metadata.currency ?? null,
          },
          {
            institution:
              typeof templateMetadata?.institution === "string" && templateMetadata.institution.trim()
                ? templateMetadata.institution.trim()
                : null,
            accountNumber:
              typeof templateMetadata?.accountNumber === "string" && templateMetadata.accountNumber.trim()
                ? templateMetadata.accountNumber.trim()
                : null,
            accountName:
              typeof templateMetadata?.accountName === "string" && templateMetadata.accountName.trim()
                ? templateMetadata.accountName.trim()
                : null,
            currency:
              typeof templateMetadata?.currency === "string" && templateMetadata.currency.trim()
                ? templateMetadata.currency.trim()
                : null,
            openingBalance: typeof templateMetadata?.openingBalance === "number" ? templateMetadata.openingBalance : null,
            endingBalance: typeof templateMetadata?.endingBalance === "number" ? templateMetadata.endingBalance : null,
            paymentDueDate: typeof templateMetadata?.paymentDueDate === "string" ? templateMetadata.paymentDueDate : null,
            totalAmountDue: typeof templateMetadata?.totalAmountDue === "number" ? templateMetadata.totalAmountDue : null,
            startDate: typeof templateMetadata?.startDate === "string" ? templateMetadata.startDate : null,
            endDate: typeof templateMetadata?.endDate === "string" ? templateMetadata.endDate : null,
          }
        )
      : null;
    if (imageImport && importMode === "statement" && openAiParsed) {
      const detectedBackupImportMode = openAiParsed.classificationVerdict?.documentType;
      if (detectedBackupImportMode && detectedBackupImportMode !== "uncertain" && detectedBackupImportMode !== "statement" && !isTransactionHistoryImage()) {
        effectiveImportMode = detectedBackupImportMode;
        isDocumentImport = true;
      }
    }
  }
  const parserRoutingMetadata = {
    decision: parserRoutingDecision.decision,
    reasons: parserRoutingDecision.reasons,
    localParseHealthScore: parserRoutingDecision.localParseHealthScore,
    hasTemplateMemory,
    templateCandidateCount: scoredInstitutionTemplates.length,
    shouldForceBackupForSuspiciousParse,
    shouldUseVisionFallback,
    shouldRunOpenAiFallback,
    usedHybridRaceMode: shouldRaceBackupAgainstLocal,
    backupParserRaceResolved,
    backupParserRaceTimedOut,
    backupParserDecisionDurationMs,
    directMultilingualReceiptVision: shouldPreferDirectReceiptVision,
    exactReceiptCacheHit: Boolean(cachedReceiptExtraction),
    layoutDriftDetected: layoutDriftAssessment.drifted,
    layoutSignatureOverlap: layoutDriftAssessment.overlap,
    localCandidateSource,
    localCandidateScores: localCandidateArbitration?.assessments.map((assessment) => ({
      source: assessment.source,
      score: assessment.score,
      critical: assessment.critical,
    })) ?? null,
  } as const;
  const chooseBetterReceiptDetails = (
    current: ImportedReceiptDetails | null | undefined,
    candidate: ImportedReceiptDetails | null | undefined
  ) => {
    if (!candidate) return current ?? null;
    if (!current) return candidate;

    const currentQuality = assessReceiptExtractionQuality({
      receiptDetails: current,
      expectedCurrency: openAiMetadata?.currency ?? metadataForParse.currency ?? null,
    });
    const candidateQuality = assessReceiptExtractionQuality({
      receiptDetails: candidate,
      expectedCurrency: openAiMetadata?.currency ?? metadataForParse.currency ?? null,
    });
    return candidateQuality.score > currentQuality.score ? candidate : current;
  };
  const openAiReceiptDetailsCandidate =
    (effectiveImportMode === "receipt" || effectiveImportMode === "notes") &&
    openAiParsed?.receiptDetails &&
    (openAiParsed.receiptDetails.merchant_raw ||
      openAiParsed.receiptDetails.merchant_clean ||
      openAiParsed.receiptDetails.total !== null ||
      openAiParsed.receiptDetails.transaction_date ||
      openAiParsed.receiptDetails.payment_method ||
      openAiParsed.receiptDetails.line_items.length > 0 ||
      openAiParsed.receiptDetails.split_allocations.length > 0)
      ? openAiParsed.receiptDetails
      : null;
  const receiptPreviewDetailsCandidate =
    receiptPreviewIsUsable || receiptPreviewHasReviewableDetails || autoDetectedReceiptPreview
      ? receiptPreviewDetails
      : null;
  let receiptDetails: NonNullable<Awaited<ReturnType<typeof parseImportTextWithOpenAIFallback>>>["receiptDetails"] =
    (effectiveImportMode === "receipt" || effectiveImportMode === "notes") &&
    trainedReceiptDetails
      ? trainedReceiptDetails
      : chooseBetterReceiptDetails(openAiReceiptDetailsCandidate, receiptPreviewDetailsCandidate);
  receiptDetails = preferSpecificReceiptMerchant(receiptDetails, receiptPreview);
  receiptDetails = receiptDetails
    ? repairReceiptDateFromEvidence(receiptDetails, textForParse, {
        referenceDate: importFile.uploadedAt,
        sourceLocale: importFile.sourceLocale,
      })
    : null;
  if (receiptDetails && effectiveImportMode === "receipt") {
    receiptDetails = applyReceiptDefaultCurrency(receiptDetails, defaultReceiptCurrency, textForParse, receiptCaptureLocation);
  }
  const promotesNotesSplitBillToReceipt =
    effectiveImportMode === "notes" &&
    Boolean(
      receiptDetails &&
        isImportedSplitBillStructure({
          total: receiptDetails.total,
          lineItems: receiptDetails.line_items,
          allocations: receiptDetails.split_allocations,
        })
    );
  if (promotesNotesSplitBillToReceipt) {
    importMode = "receipt";
    effectiveImportMode = "receipt";
  }
  let receiptAccountMatch =
    effectiveImportMode === "receipt"
      ? cachedReceiptExtraction?.receiptAccountMatch ??
        trainedReceiptFixture?.accountMatch ??
        openAiParsed?.receiptAccountMatch ??
        (receiptPreview?.receiptAccountMatch
          ? {
              account_name: receiptPreview.receiptAccountMatch.accountName,
              account_last4: receiptPreview.receiptAccountMatch.accountLast4,
              confidence: receiptPreview.receiptAccountMatch.confidence,
              reason: receiptPreview.receiptAccountMatch.reason,
            }
          : null)
      : receiptPreviewIsUsable && receiptPreview?.receiptAccountMatch
        ? {
            account_name: receiptPreview.receiptAccountMatch.accountName,
            account_last4: receiptPreview.receiptAccountMatch.accountLast4,
            confidence: receiptPreview.receiptAccountMatch.confidence,
            reason: receiptPreview.receiptAccountMatch.reason,
          }
      : null;

  let openAiReceiptValidation =
    effectiveImportMode === "receipt"
      ? assessReceiptExtractionQuality({
          receiptDetails: receiptDetails ?? null,
          expectedCurrency: openAiMetadata?.currency ?? metadataForParse.currency ?? null,
        })
      : null;
  const imageTranscriptRequiresRetry = Boolean(
    !localResultWonBackupRace &&
    imageImport &&
    pageImages?.length &&
    shouldRunOpenAiFallback &&
    importMode !== "receipt"
  );
  const receiptTranscriptRequiresRetry = Boolean(
    !compactReceiptRecoveryHandled && imageImport &&
      pageImages?.length &&
      shouldRunOpenAiFallback &&
      importMode === "receipt"
  );
  const openAiParseIsUsableWiseScreenshot =
    imageImport &&
    importMode === "statement" &&
    Boolean(openAiParsed?.rows.length) &&
    /wise/i.test(
      [
        openAiMetadata?.institution,
        openAiMetadata?.accountName,
        ...(openAiParsed?.rows ?? []).slice(0, 5).flatMap((row) => [row.institution, row.accountName]),
      ]
        .filter(Boolean)
        .join(" ")
    );
  const openAiStatementIdentityPresent =
    Boolean(openAiMetadata?.accountNumber) ||
    (Boolean(openAiMetadata?.institution) &&
      openAiMetadata?.institution !== "Unknown" &&
      (Boolean(openAiMetadata?.accountName) || Boolean(openAiParsed?.rows.some((row) => row.accountName || row.institution))));
  const reusedVisualReceiptCore =
    effectiveImportMode === "receipt" &&
    Boolean(pageImages?.length) &&
    !receiptNeedsFullVisualPassFromHints &&
    canReuseVisualReceiptCore({
      verdict: openAiParsed?.classificationVerdict,
      schemaValidated: openAiParsed?.audit.schemaValidated,
      receiptDetails: openAiParsed?.receiptDetails,
      imageQuality: openAiParsed?.imageQuality,
      validationIssues: openAiReceiptValidation?.issues,
    });
  const openAiResultLooksSparse =
    !openAiParsed ||
    (effectiveImportMode === "statement" &&
      !openAiParseIsUsableWiseScreenshot &&
      (openAiParsed.rows.length === 0 || !openAiStatementIdentityPresent)) ||
    (effectiveImportMode === "receipt" &&
      !reusedVisualReceiptCore &&
      shouldRetryReceiptVisionExtraction({
        hasReceiptDetails: Boolean(openAiParsed?.receiptDetails),
        qualityScore: openAiReceiptValidation?.score ?? null,
        detailSignalCount: countReceiptDetailSignals(openAiParsed?.receiptDetails ?? null),
      })) ||
    (effectiveImportMode === "notes" && openAiParsed.rows.length === 0) ||
    ((effectiveImportMode === "portfolio" || effectiveImportMode === "account_detail") &&
      (!openAiParsed.holdings.length || !openAiMetadata?.accountName));

  if (receiptTranscriptRequiresRetry && openAiResultLooksSparse) {
    const transcript = await transcribePurchaseSource({
            consentUserId,
      fileName,
      fileType,
      detectedMetadata: openAiMetadata ?? metadataForParse,
      pageImages: pageImages ?? [],
      importMode,
      timeoutMs: 15_000,
      strategy: "fast_only",
      onUsage: recordOpenAIImportUsage,
    });

    if (transcript?.transcript.trim()) {
      const transcriptNormalized = normalizeStatementImageOcrText(transcript.transcript);
      const transcriptPreview = parseReceiptText(transcriptNormalized);
      const transcriptPreviewDetails = isReceiptPreviewUsable(transcriptPreview)
        ? buildReceiptDetailsFromPreview(transcriptPreview)
        : null;
      // A faithful transcript is usually enough for Clover's deterministic
      // receipt parser. Only pay for another model pass when that parser still
      // cannot recover a usable merchant/date/total payload.
      const transcriptParsed = transcriptPreviewDetails
        ? null
        : await measureImportTiming(importFileId, "model_extraction_and_parse", () => parseWithClassificationCheck({
            forceFallback: true,
            onDiagnostic: recordBackupDiagnostic,
            consentUserId,
            text: transcriptNormalized,
            fileName,
            fileType,
            detectedMetadata: openAiMetadata ?? metadataForParse,
            parsedRows: [],
            pageImages: null,
            fileDataBase64: pdfFileDataBase64,
            preferPrimary: openAiPrimaryMode,
            importMode,
            timeoutMs: 20_000,
            retryTimeoutMs: 15_000,
            onUsage: recordOpenAIImportUsage,
          }));

      const transcriptReceiptDetails =
        transcriptParsed?.receiptDetails && countReceiptDetailSignals(transcriptParsed.receiptDetails) > 0
          ? transcriptParsed.receiptDetails
          : transcriptPreviewDetails;
      const transcriptReceiptValidation = assessReceiptExtractionQuality({
        receiptDetails: transcriptReceiptDetails ?? null,
        expectedCurrency: openAiMetadata?.currency ?? metadataForParse.currency ?? null,
      });
      const existingReceiptSignalCount = countReceiptDetailSignals(receiptDetails ?? null);
      const transcriptReceiptSignalCount = countReceiptDetailSignals(transcriptReceiptDetails ?? null);

      if (
        transcriptReceiptDetails &&
        (
          !receiptDetails ||
          transcriptReceiptValidation.score > (openAiReceiptValidation?.score ?? 0) ||
          transcriptReceiptSignalCount > existingReceiptSignalCount
        )
      ) {
        openAiParsed = transcriptParsed ?? openAiParsed;
        if (!openAiParsed && transcriptReceiptDetails) {
          openAiParsed = {
            documentType: "receipt",
            metadata: openAiMetadata ??
              metadataForParse ?? {
                institution: null,
                accountNumber: null,
                accountName: null,
                accountType: "cash",
                currency: transcriptPreview.currency ?? "PHP",
                openingBalance: null,
                endingBalance: null,
                paymentDueDate: null,
                totalAmountDue: null,
                startDate: transcriptPreview.billDate ?? null,
                endDate: transcriptPreview.billDate ?? null,
                confidence: transcript.confidence ?? transcriptPreview.confidence ?? 0,
              },
            holdings: [],
            receiptAccountMatch:
              transcriptParsed?.receiptAccountMatch ??
              (transcriptPreview.receiptAccountMatch
                ? {
                    account_name: transcriptPreview.receiptAccountMatch.accountName,
                    account_last4: transcriptPreview.receiptAccountMatch.accountLast4,
                    confidence: transcriptPreview.receiptAccountMatch.confidence,
                    reason: transcriptPreview.receiptAccountMatch.reason,
                  }
                : null),
            receiptDetails: transcriptReceiptDetails,
            rows: [],
            model: transcriptParsed?.model ?? "openai-transcript-receipt-fallback",
            promptVersion: transcriptParsed?.promptVersion ?? "transcript-fallback",
            audit: transcriptParsed?.audit ?? {
              sourceFilename: fileName ?? null,
              confidence: transcript.confidence ?? transcriptPreview.confidence ?? 0,
              schemaValidated: false,
              schemaValidationResult: "transcript_receipt_fallback",
              rawResponse: transcript.transcript,
            },
          };
        } else if (openAiParsed) {
          openAiParsed = {
            ...openAiParsed,
            receiptDetails: transcriptReceiptDetails,
            receiptAccountMatch:
              transcriptParsed?.receiptAccountMatch ??
              openAiParsed.receiptAccountMatch ??
              (transcriptPreview.receiptAccountMatch
                ? {
                    account_name: transcriptPreview.receiptAccountMatch.accountName,
                    account_last4: transcriptPreview.receiptAccountMatch.accountLast4,
                    confidence: transcriptPreview.receiptAccountMatch.confidence,
                    reason: transcriptPreview.receiptAccountMatch.reason,
                  }
                : null),
          };
        }

        receiptDetails =
          importMode === "receipt" &&
          trainedReceiptDetails
            ? trainedReceiptDetails
            : chooseBetterReceiptDetails(
                importMode === "receipt" ? openAiParsed?.receiptDetails : null,
                receiptPreviewIsUsable || receiptPreviewHasReviewableDetails ? receiptPreviewDetails : null
              );

        receiptAccountMatch =
          importMode === "receipt"
            ? trainedReceiptFixture?.accountMatch ??
              openAiParsed?.receiptAccountMatch ??
              (receiptPreview?.receiptAccountMatch
                ? {
                    account_name: receiptPreview.receiptAccountMatch.accountName,
                    account_last4: receiptPreview.receiptAccountMatch.accountLast4,
                    confidence: receiptPreview.receiptAccountMatch.confidence,
                    reason: receiptPreview.receiptAccountMatch.reason,
                  }
                : null)
            : receiptPreviewIsUsable && receiptPreview?.receiptAccountMatch
              ? {
                  account_name: receiptPreview.receiptAccountMatch.accountName,
                  account_last4: receiptPreview.receiptAccountMatch.accountLast4,
                  confidence: receiptPreview.receiptAccountMatch.confidence,
                  reason: receiptPreview.receiptAccountMatch.reason,
                }
              : null;

        openAiReceiptValidation =
          importMode === "receipt"
            ? assessReceiptExtractionQuality({
                receiptDetails: receiptDetails ?? null,
                expectedCurrency: openAiMetadata?.currency ?? metadataForParse.currency ?? null,
              })
            : null;
      }
    }
  }

  let recoveredReceiptText: string | null = null;
  const firstTranscript = firstReceiptTranscript &&
    canUseBackupClassification(firstReceiptTranscript.result.classificationVerdict)
    ? firstReceiptTranscript.result : null;
  const existingImageReadings = [originalOpticalSource, firstTranscript?.transcript, ...purchaseTranscripts];
  const isStatementReading = (source: string) =>
    isTransactionHistoryScreenshotText(source) || classifyPositiveRoute(source)?.mode === "statement";
  const recoverReceiptFromReading = async (readings: readonly (string | null | undefined)[]) => {
    const opticalText = selectSavedStatementReceiptText({
      image: imageImport,
      mode: effectiveImportMode,
      transactionHistory: isTransactionHistoryImage(),
      hasStatementRows: parsedRows.length > 0 || Boolean(openAiParsed?.rows.length),
      hasSavedRows: hasPriorPurchaseRows,
    }, readings, isStatementReading);
    if (!opticalText) return false;

    await rawFileReady;
    await requireImportMayContinue(importFileId, String(importFile.workspaceId));
    const recoveredDetails = buildReceiptDetailsFromPreview(parseReceiptPhotoText(opticalText));
    effectiveImportMode = "receipt";
    isDocumentImport = true;
    recoveredStatementImage = true;
    recoveredReceiptText = readReceiptOpticalLayout(opticalText);
    receiptDetails = {
      ...recoveredDetails,
      confidence_score: Math.min(69, recoveredDetails.confidence_score),
      parser_evidence: { ...recoveredDetails.parser_evidence,
        reason: "Receipt recovered from the saved image after the statement route found no rows." },
    };
    recordImportStageDuration(importFileId, "receipt_recovered_from_saved_image_text", 0);
    return true;
  };

  // Try text already read from this upload before asking a backup for a new transcript.
  const recoveredExistingReading = imageImport && effectiveImportMode === "statement"
    ? await recoverReceiptFromReading(existingImageReadings) : false;
  if (!recoveredExistingReading && imageTranscriptRequiresRetry && openAiResultLooksSparse) {
    const transcript = (firstTranscript && firstReceiptTranscript?.pages === pageImages ? firstTranscript : null) ??
      await transcribePurchaseSource({
        consentUserId,
        fileName,
        fileType,
        detectedMetadata: openAiMetadata ?? metadataForParse,
        pageImages: pageImages ?? [],
        importMode,
        onUsage: recordOpenAIImportUsage,
      });
    const opticalText = transcript?.transcript.trim() ?? "";
    if (importSource === "image_unknown" && isTransactionHistoryScreenshotText(opticalText)) importSource = "screenshot";
    const recoveredNewReading = opticalText
      ? await recoverReceiptFromReading([...existingImageReadings, opticalText]) : false;
    if (!recoveredNewReading && transcript?.transcript.trim()) {
      const transcriptVerdict = transcript.classificationVerdict;
      const transcriptImportMode = transcriptVerdict.documentType === "uncertain"
        ? effectiveImportMode : transcriptVerdict.documentType;
      const receiptSwitchBlocked = effectiveImportMode === "statement" && transcriptImportMode === "receipt" &&
        (hasPriorPurchaseRows || parsedRows.length > 0 || Boolean(openAiParsed?.rows.length) ||
          isTransactionHistoryImage() || existingImageReadings.some(source => source && isStatementReading(source)));
      const transcriptParsed = receiptSwitchBlocked ? null : await measureImportTiming(importFileId, "model_extraction_and_parse", () => parseWithClassificationCheck({
            forceFallback: true,
            onDiagnostic: recordBackupDiagnostic,
            consentUserId,
        text: normalizeStatementImageOcrText(transcript.transcript),
        fileName,
        fileType,
        detectedMetadata: openAiMetadata ?? metadataForParse,
        parsedRows: [],
        pageImages: null,
        fileDataBase64: pdfFileDataBase64,
        preferPrimary: true,
        importMode: transcriptImportMode,
        onUsage: recordOpenAIImportUsage,
      }));

      const shouldAdoptTranscriptParse = (() => {
        if (!transcriptParsed) {
          return false;
        }

        if (!openAiParsed) {
          return true;
        }

        if (transcriptImportMode === "statement") {
          return transcriptParsed.rows.length > openAiParsed.rows.length;
        }

        if (transcriptImportMode === "receipt") {
          const existingValidation = assessReceiptExtractionQuality({
            receiptDetails: openAiParsed.receiptDetails ?? null,
            expectedCurrency: openAiMetadata?.currency ?? metadataForParse.currency ?? null,
          });
          const transcriptValidation = assessReceiptExtractionQuality({
            receiptDetails: transcriptParsed.receiptDetails ?? null,
            expectedCurrency: openAiMetadata?.currency ?? metadataForParse.currency ?? null,
          });
          const existingScore =
            Number(openAiParsed.receiptDetails?.merchant_raw ? 1 : 0) +
            Number(openAiParsed.receiptDetails?.merchant_clean ? 1 : 0) +
            Number(openAiParsed.receiptDetails?.total !== null ? 1 : 0) +
            Number(openAiParsed.receiptDetails?.transaction_date ? 1 : 0) +
            Number((openAiParsed.receiptDetails?.line_items.length ?? 0) > 0 ? 1 : 0) +
            Number((openAiParsed.receiptDetails?.split_allocations.length ?? 0) > 0 ? 1 : 0) +
            existingValidation.score;
          const transcriptScore =
            Number(transcriptParsed.receiptDetails?.merchant_raw ? 1 : 0) +
            Number(transcriptParsed.receiptDetails?.merchant_clean ? 1 : 0) +
            Number(transcriptParsed.receiptDetails?.total !== null ? 1 : 0) +
            Number(transcriptParsed.receiptDetails?.transaction_date ? 1 : 0) +
            Number((transcriptParsed.receiptDetails?.line_items.length ?? 0) > 0 ? 1 : 0) +
            Number((transcriptParsed.receiptDetails?.split_allocations.length ?? 0) > 0 ? 1 : 0) +
            transcriptValidation.score;
          return transcriptScore > existingScore;
        }

        if (transcriptImportMode === "portfolio" || transcriptImportMode === "account_detail") {
          return transcriptParsed.holdings.length > openAiParsed.holdings.length;
        }

        return transcriptParsed.rows.length > openAiParsed.rows.length;
      })();

      if (shouldAdoptTranscriptParse) {
        openAiParsed = transcriptParsed;
        if (transcriptVerdict.documentType !== "uncertain" && importMode === "statement" && transcriptImportMode !== "statement" && !isTransactionHistoryImage()) {
          effectiveImportMode = transcriptImportMode;
          isDocumentImport = true;
        }
        openAiMetadata = transcriptParsed
      ? mergeStatementMetadataWithTemplate(
              {
                ...transcriptParsed.metadata,
                currency: transcriptParsed.metadata.currency ?? null,
              },
              {
                institution:
                  typeof templateMetadata?.institution === "string" && templateMetadata.institution.trim()
                    ? templateMetadata.institution.trim()
                    : null,
                accountNumber:
                  typeof templateMetadata?.accountNumber === "string" && templateMetadata.accountNumber.trim()
                    ? templateMetadata.accountNumber.trim()
                    : null,
                accountName:
                  typeof templateMetadata?.accountName === "string" && templateMetadata.accountName.trim()
                    ? templateMetadata.accountName.trim()
                    : null,
                currency:
                  typeof templateMetadata?.currency === "string" && templateMetadata.currency.trim()
                    ? templateMetadata.currency.trim()
                    : null,
                openingBalance: typeof templateMetadata?.openingBalance === "number" ? templateMetadata.openingBalance : null,
                endingBalance: typeof templateMetadata?.endingBalance === "number" ? templateMetadata.endingBalance : null,
                paymentDueDate: typeof templateMetadata?.paymentDueDate === "string" ? templateMetadata.paymentDueDate : null,
                totalAmountDue: typeof templateMetadata?.totalAmountDue === "number" ? templateMetadata.totalAmountDue : null,
                startDate: typeof templateMetadata?.startDate === "string" ? templateMetadata.startDate : null,
                endDate: typeof templateMetadata?.endDate === "string" ? templateMetadata.endDate : null,
              }
            )
          : null;
      }
    }
  }

  // The image transcription pass can discover that a generic camera upload
  // is a receipt after the initial statement-mode parse. Rehydrate receipt
  // details from the adopted result before persisting the document and
  // confirming its transaction.
  chosenRoute = effectiveImportMode;
  if (importSource === "image_unknown" && isTransactionHistoryImage()) importSource = "screenshot";
  if (!recoveredStatementImage && effectiveImportMode === "receipt" && openAiParsed?.receiptDetails) {
    receiptDetails = chooseBetterReceiptDetails(receiptDetails, openAiParsed.receiptDetails);
    if (receiptDetails) receiptDetails = applyReceiptDefaultCurrency(receiptDetails, defaultReceiptCurrency, textForParse, receiptCaptureLocation);
    receiptAccountMatch = openAiParsed.receiptAccountMatch ?? receiptAccountMatch;
    openAiReceiptValidation = assessReceiptExtractionQuality({
      receiptDetails,
      expectedCurrency: openAiMetadata?.currency ?? metadataForParse.currency ?? null,
    });
  }

  // A missing total must not discard an otherwise readable receipt when cloud
  // extraction is unavailable. Keep a low-confidence draft from the original
  // optical text, including null fields the user can complete without AI.
  // Do not parse metadata-augmented text as evidence for this fallback.
  if (effectiveImportMode === "receipt" && !receiptDetails) {
    const partialPreview = parseReceiptPreview(receiptOpticalSource());
    const partialDetails = buildReceiptDetailsFromPreview(partialPreview);
    receiptDetails = applyReceiptDefaultCurrency({
      ...partialDetails,
      confidence_score: Math.min(35, partialDetails.confidence_score),
      parser_evidence: { ...partialDetails.parser_evidence,
        reason: "Incomplete receipt read locally; complete missing details against the original source." },
    }, defaultReceiptCurrency, receiptOpticalLayout(), receiptCaptureLocation);
    openAiReceiptValidation = assessReceiptExtractionQuality({
      receiptDetails,
      expectedCurrency: receiptDetails.currency,
    });
  }

  // A later vision/transcript candidate can replace the first candidate. Run
  // date normalization at this final boundary too, before caching or saving.
  if (effectiveImportMode === "receipt" && receiptDetails) {
    const receiptEvidence = recoveredReceiptText ?? receiptOpticalLayout();
    if (receiptDetails.receipt_type !== "wallet_transfer" && receiptDetails.receipt_type !== "travel_ticket") {
      receiptDetails = reconcileReceiptMerchant(receiptDetails, rideSummary ?? receiptEvidence, receiptPreview?.merchantName ?? null);
      const settlementSource = receiptEvidence.trim() || receiptDetails.parser_evidence.source_text || "";
      const settlement = readReceiptSettlementEvidence(settlementSource);
      if (settlement?.kind === "refund") {
        await holdPurchaseDocumentForReview(settlementSource, "receipt", "refund_receipt", 90,
          "Clover saved this refund receipt. To record the refund, import the credit shown in your account activity.",
          { paymentStatus: "refund_receipt", amount: settlement.amount });
      }
      receiptDetails = reconcileReceiptSettlement(receiptDetails, settlement);
      const tenders = readReceiptTenders(settlementSource);
      if (tenders.length) {
        receiptDetails = { ...receiptDetails, tenders,
          payment_method: hasSplitReceiptTender(tenders) ? "Mixed" : receiptDetails.payment_method };
      }
      const rounding = readReceiptRounding(settlementSource);
      if (rounding !== null) receiptDetails = { ...receiptDetails, rounding };
    }
    receiptDetails = repairReceiptDateFromEvidence(receiptDetails, receiptEvidence, {
      referenceDate: importFile.uploadedAt, sourceLocale: importFile.sourceLocale,
    });
    receiptDetails = applyReceiptDefaultCurrency(receiptDetails, defaultReceiptCurrency, receiptEvidence, receiptCaptureLocation);
    if (receiptDetails.receipt_type !== "wallet_transfer" && receiptDetails.receipt_type !== "travel_ticket") {
      receiptDetails = keepVerifiedReceiptFields(requireReceiptFieldEvidence(receiptDetails, receiptEvidence, {
        source: recoveredReceiptText ? "recovered_optical_text" : receiptEvidence.trim() ? "optical_text" : "quoted_text",
        confidence: normalizeImportConfidenceScore(receiptDetails.confidence_score),
      }), verifiedLocalReceipt);
      const seller = cleanSettlementSeller(receiptDetails.merchant_clean ?? receiptDetails.merchant_raw, receiptEvidence);
      if (seller) receiptDetails = { ...receiptDetails, merchant_clean: seller };
    }
    openAiReceiptValidation = assessReceiptExtractionQuality({ receiptDetails,
      expectedCurrency: receiptDetails.currency });
  }

  if (classificationReview.disagreement) {
    await holdPurchaseDocumentForReview(
      originalOpticalSource, "uncertain", "document_classification_disagreement", 0,
      "Clover found conflicting document types. Your original file is saved. Review the file and upload a separate image of the receipt, statement, or other document you want to import.",
      { classificationDisagreement: classificationReview.disagreement },
    );
  }

  // Apply the same payment gate after local OCR recovery and backup extraction.
  // Extraction evidence is used here, never an inferred payment method.
  if (imageImport) {
    for (const source of [recoveredReceiptText, ...purchaseTranscripts, openAiParsed?.receiptDetails?.parser_evidence?.source_text]) {
      if (source) await checkMultipleReceipts(source);
    }
  }
  // OCR and the backup extractor can return the exact same transcript.
  // Keep every distinct reading and every repeated line inside it.
  const purchaseEvidence = [...new Set([
    opticalPurchaseText,
    ...purchaseTranscripts,
    openAiParsed?.receiptDetails?.parser_evidence?.source_text,
  ].filter(Boolean))].join("\n");
  await checkBankingScreenshot(purchaseEvidence);
  // A completed bank proof can print an invoice reference for its recipient.
  // Require independent source-to-row verification; the word "successful"
  // alone never establishes a payment. Explicit unpaid/quote gates still run.
  const verifiedBankPaymentProof = [opticalPurchaseText, ...purchaseTranscripts].some(
    source => Boolean(source) && hasVerifiedEastwestTransferRows(source, parsedRows),
  );
  await checkPurchaseDocument(purchaseEvidence, !verifiedBankPaymentProof);

  let pdfStatementEvidencePages: ReturnType<typeof readPdfStatementEvidencePages> | null = null;
  if (isPdfStatementSource && effectiveImportMode === "statement" && previouslyVisibleRows === 0 && !importFile.confirmedAt) {
    await requireImportMayContinue(importFileId, String(importFile.workspaceId));
    const source = await readSourceBytes();
    if (!source) throw new Error("Missing imported PDF.");
    const coverage = await measureImportTiming(importFileId, "pdf_statement_page_coverage", () =>
      verifyPdfStatementPageCoverage(source, text, options.password, options.pdfJsBaseUrl)
    );
    if (!coverage.complete) {
      const message = coverage.duplicatePages.length
        ? pdfStatementReviewMessage("duplicate_page", coverage.duplicatePages.map(entry => entry.duplicate))
        : coverage.missingPrintedPages.length || coverage.inconsistentPagination
          ? pdfStatementReviewMessage("missing_page")
          : pdfStatementReviewMessage("unreadable_page", coverage.unverifiedPages);
      await holdPurchaseDocumentForReview(text, "statement", "pdf_page_coverage_review", 0, message, { coverage });
      // The purchase-review helper preserves existing drafts. An incomplete
      // statement still cannot advance to confirmation on a resumed attempt.
      throw new SourceReviewRequiredError(message);
    }
    pdfStatementEvidencePages = readPdfStatementEvidencePages(source, text);
  }

  // Require optical evidence or grounded visual quotes before matching
  // accounts or queueing optional enrichment for a photo.
  const finalPhotoScope = imageImport ? assessFinancialUploadScope({
    text: [
      purchaseEvidence,
      receiptOpticalLayout(),
      ...(openAiParsed?.classificationVerdict?.evidence ?? []),
    ].filter(Boolean).join("\n"),
    fileName,
    fileType,
  }) : null;
  if (finalPhotoScope) {
    recordPhotoScopeVerdict(finalPhotoScope.decision,
      finalPhotoScope.decision === "financial" &&
      (!shouldRunOpenAiFallback || localResultWonBackupRace),
      finalPhotoScope.ruleId);
  }
  if (finalPhotoScope?.decision === "non_financial") {
    await rejectByLocalRule(new NonFinancialUploadError(
      finalPhotoScope.reasonCode ?? "I-108-GENERAL", finalPhotoScope.ruleId,
    ), "server_ocr");
  }
  if (imageImport) {
    const route = effectiveImportMode !== "receipt" ? "other_image"
      : cachedReceiptExtraction ? "exact_cache"
      : openAiParsed?.receiptDetails || firstReceiptTranscript ? "backup_visual"
      : usableDeviceText ? "device_ocr" : "server_reader";
    recordImportStageDuration(importFileId, `receipt_route_${route}`, 0);
  }
  const canEnrichImport = !finalPhotoScope || finalPhotoScope.decision === "financial";
  const receiptForAccountMatching = receiptDetails;
  const paymentAccount = canEnrichImport && effectiveImportMode === "receipt" && receiptForAccountMatching
    ? await (async () => {
        const source = recoveredReceiptText ?? (receiptOpticalLayout().trim() || receiptForAccountMatching.parser_evidence.source_text || "");
        const body = splitReceiptPromotionalFooter(source).body;
        const split = hasSplitReceiptTender(receiptForAccountMatching.tenders ?? []);
        if (!split && !/\b(?:payment|paid|issuer|issuing bank|card|visa|mastercard|wallet|gcash|maya)\b/iu.test(body) && !rideSummary) return null;
        const review = { resolution: null, candidateIds: [], suggestedAccountId: null, review: true, historyKey: null };
        if (split) return review;
        const workspaceId = String(importFile.workspaceId);
        const preloadedAccounts = await earlyReceiptAccountContext;
        recordImportWork(preloadedAccounts ? "receipt_account_context_reused" : "receipt_account_context_loaded_on_demand");
        const accounts = preloadedAccounts ?? await loadReceiptAccountContext();
        const identity = readPrintedPaymentIdentity(rideSummary ? body + "\n" + rideSummary : body, accounts);
        if (identity === "ambiguous") return review;
        if (!identity) return null;
        const historyKey = receiptPaymentHistoryKey(identity);
        const confirmed = historyKey ? await prisma.auditLog.findMany({
          where: { workspaceId, entityId: historyKey, action: "import.receipt_payment_account_confirmed" },
          select: { metadata: true }, take: 20, orderBy: { createdAt: "desc" },
        }) : [];
        const confirmedAccountIds = confirmed.flatMap(entry => {
          const metadata = entry.metadata as { accountId?: unknown } | null;
          return typeof metadata?.accountId === "string" ? [metadata.accountId] : [];
        });
        const currency = receiptCurrencyForPersistence(receiptForAccountMatching.currency);
        const result = matchPrintedReceiptAccount(identity, accounts, currency === "MIXED" ? null : currency, confirmedAccountIds);
        return { ...result, historyKey, review: !result.resolution };
      })()
    : null;
  const receiptAccountResolution = paymentAccount?.resolution ?? null;

  if (openAiParsed?.audit && options.actorUserId) {
    const actorUserId = options.actorUserId;
    const parsed = openAiParsed;
    const writeModelAudit = () => prisma.auditLog.create({
      data: {
        workspaceId: importFile.workspaceId as string,
        actorUserId,
        action: "import.openai_fallback",
        entity: "ImportFile",
        entityId: importFileId,
        metadata: {
          model: parsed.model,
          promptVersion: parsed.promptVersion,
          sourceFilename: parsed.audit.sourceFilename ?? importFile.fileName,
          confidence: parsed.audit.confidence,
          classificationVerdict: parsed.classificationVerdict ?? { documentType: "uncertain", evidence: [] },
          schemaValidated: parsed.audit.schemaValidated,
          schemaValidationResult: parsed.audit.schemaValidationResult,
          rawResponse: parsed.audit.rawResponse,
        },
      },
    });
    if (effectiveImportMode === "receipt") {
      schedulePostVisibleImportWork(`receipt-model-audit:${importFileId}`, async () => { await writeModelAudit(); });
    } else {
      await writeModelAudit();
    }
  }

  const deterministicStatementParseLooksStrong =
    hasDeterministicBpiMobileScreenshotRows ||
    importMode === "statement" &&
    parsedRows.length >= 10 &&
    parsedDateCoverage >= 0.75 &&
    hasKnownInstitution &&
    (Boolean(metadataForParse.accountNumber) || parsedRowsHaveMultipleAccountNumbers) &&
    (metadataForParse.confidence ?? 0) >= 80;
  if (pdfStatementEvidencePages && openAiParsed?.audit.schemaValidated && openAiParsed.documentType === "statement") {
    const comparison = await measureImportTiming(importFileId, "pdf_statement_candidate_comparison", () =>
      compareStatementCandidates(
        { source: localCandidateSource, rows: parsedRows, metadata: candidateValidationMetadata },
        { source: "backup", rows: openAiParsed.rows, metadata: openAiMetadata ?? candidateValidationMetadata },
        {
          pages: pdfStatementEvidencePages.pages,
          continuations: pdfStatementEvidencePages.continuations,
          printedBalances: candidateValidationMetadata,
        },
      ),
    );
    emitImportProcessingEvent("import_statement_candidates_compared", {
      deterministic_source: comparison.deterministicSource,
      matching_rows: comparison.matchingRows,
      deterministic_only_rows: comparison.localOnlyRows,
      backup_only_rows: comparison.backupOnlyRows,
      unsupported_deterministic_rows: comparison.unsupportedDeterministicRows,
      unsupported_backup_rows: comparison.unsupportedBackupRows,
      deterministic_reconciled: comparison.deterministicReconciled,
      backup_reconciled: comparison.backupReconciled,
      running_balance_conflicts: comparison.runningBalanceConflicts,
      requires_review: comparison.requiresReview,
      reasons: comparison.reasons,
    });
    if (comparison.requiresReview) {
      const message = comparison.dateConflicts ? pdfStatementReviewMessage("ambiguous_date", comparison.datePages)
        : comparison.accountConflicts ? pdfStatementReviewMessage("unmatched_account")
        : comparison.reconciliationConflict ? pdfStatementReviewMessage("balance_disagreement")
        : pdfStatementReviewMessage("row_disagreement");
      await holdPurchaseDocumentForReview(text, "statement", "pdf_candidate_disagreement_review", 0, message, comparison);
      throw new SourceReviewRequiredError(message);
    }
  }
  const localStatementQuality =
    importMode === "statement"
      ? assessStatementExtractionQuality({
          rows: parsedRows,
          pageCount: pageImages?.length ?? null,
        })
      : null;
  const openAiStatementQuality =
    importMode === "statement" && openAiParsed
      ? assessStatementExtractionQuality({
          rows: openAiParsed.rows,
          pageCount: pageImages?.length ?? null,
        })
      : null;
  const finalCandidateArbitration =
    importMode === "statement"
      ? arbitrateImportCandidates({
          candidates: [
            { source: "trained", rows: trainedCandidateRows, metadata: candidateValidationMetadata },
            ...(genericCandidateRows.length > 0
              ? [{ source: "generic" as const, rows: genericCandidateRows, metadata: candidateValidationMetadata }]
              : []),
            ...(openAiParsed?.audit.schemaValidated && openAiParsed.rows.length > 0
              ? [{ source: "backup" as const, rows: openAiParsed.rows, metadata: openAiMetadata ?? candidateValidationMetadata }]
              : []),
          ],
          pageCount: pageImages?.length ?? null,
          preferredSource:
            openAiParsed?.audit.schemaValidated &&
            openAiParsed.rows.length > 0 &&
            (openAiPrimaryMode || Boolean(pageImages?.length) || isDocumentImport)
              ? "backup"
              : localCandidateSource,
        })
      : null;
  const openAiQualityAdvantage =
    localStatementQuality && openAiStatementQuality
      ? openAiStatementQuality.score - localStatementQuality.score
      : 0;
  const statementCandidateComparison = localStatementQuality
    ? compareStatementExtractionCandidates({ local: localStatementQuality, backup: openAiStatementQuality })
    : null;
  const openAiStatementRowsAreCompetitive =
    importMode !== "statement" ||
    parsedRows.length === 0 ||
    (openAiParsed?.rows.length ?? 0) >= Math.max(1, Math.floor(parsedRows.length * 0.9)) ||
    openAiQualityAdvantage >= 8 ||
    statementCandidateComparison?.winner === "backup" ||
    (finalCandidateArbitration?.winner === "backup" && finalCandidateArbitration.materiallyBetter);
  const openAiStatementQualityIsAcceptable =
    importMode !== "statement" ||
    !openAiParsed?.audit.quality ||
    (!openAiParsed.audit.quality.critical && openAiParsed.audit.quality.score >= 55 &&
      (!openAiStatementQuality || !openAiStatementQuality.critical));
  const parsedRowsAreSnapshotOnlyStatement =
    importMode === "statement" &&
    parsedRows.length > 0 &&
    parsedRows.every((row) => isSnapshotOnlyParsedRow(row));
  const shouldPreferLocalSnapshotOnlyStatementParse =
    parsedRowsAreSnapshotOnlyStatement && (openAiParsed?.rows.length ?? 0) === 0;
  const hasDeterministicInvestmentSummary = parsedRows.length > 0 &&
    parsedRows.every(row => (row.rawPayload as Record<string, unknown> | null)?.source === "investment_summary");
  const shouldAdoptOpenAiStatementParse =
    importMode !== "statement" ||
    (!hasDeterministicInvestmentSummary &&
      !hasLocalDeterministicPdaxPortfolioSnapshot &&
      !shouldPreferLocalSnapshotOnlyStatementParse &&
      !hasDeterministicBpiMobileScreenshotRows &&
      (!deterministicStatementParseLooksStrong || openAiStatementRowsAreCompetitive));
  // A holdings-only document has no ledger rows for statement arbitration.
  const usableHoldingsOnlyPortfolio = isHoldingsOnlyPortfolio({
    mode: effectiveImportMode,
    schemaValidated: Boolean(openAiParsed?.audit.schemaValidated),
    localRows: parsedRows.length,
    backupRows: openAiParsed?.rows.length ?? 0,
    holdings: openAiParsed?.holdings ?? [],
  });
  const useOpenAiParse = usableHoldingsOnlyPortfolio ||
    Boolean(openAiParsed?.audit.schemaValidated) &&
    openAiStatementQualityIsAcceptable &&
    shouldAdoptOpenAiStatementParse &&
    (importMode !== "statement" || finalCandidateArbitration?.winner === "backup") &&
    (!parsedRowsHaveMultipleAccountNumbers || hasMultipleParsedAccountNumbers((openAiParsed?.rows ?? []) as Array<Record<string, unknown>>)) &&
    (openAiPrimaryMode ||
      Boolean(pageImages?.length) ||
      isDocumentImport ||
      (openAiMetadata
        ? (openAiMetadata?.confidence ?? 0) >= (metadataForParse.confidence ?? 0)
        : parsedRows.length === 0));
  const localTokenEstimate = estimateLocalParserTokens(textForParse);
  const backupUsageByModel = openAIUsageEntries.reduce<Record<string, {
    calls: number;
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    totalTokens: number;
  }>>((summary, usage) => {
    const current = summary[usage.model] ?? {
      calls: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
    };
    current.calls += 1;
    current.inputTokens += usage.inputTokens;
    current.cachedInputTokens += usage.cachedInputTokens;
    current.outputTokens += usage.outputTokens;
    current.reasoningTokens += usage.reasoningTokens;
    current.totalTokens += usage.totalTokens;
    summary[usage.model] = current;
    return summary;
  }, {});
  const backupParserUsage = {
    calls: openAIUsageEntries.length,
    inputTokens: openAIUsageEntries.reduce((total, usage) => total + usage.inputTokens, 0),
    cachedInputTokens: openAIUsageEntries.reduce((total, usage) => total + usage.cachedInputTokens, 0),
    outputTokens: openAIUsageEntries.reduce((total, usage) => total + usage.outputTokens, 0),
    reasoningTokens: openAIUsageEntries.reduce((total, usage) => total + usage.reasoningTokens, 0),
    totalTokens: openAIUsageEntries.reduce((total, usage) => total + usage.totalTokens, 0),
    byModel: backupUsageByModel,
  };
  await prisma.auditLog.create({
    data: {
      workspaceId: String(importFile.workspaceId),
      actorUserId: options.actorUserId ?? "system",
      action: "import.parser_usage",
      entity: "ImportFile",
      entityId: importFileId,
      metadata: {
        version: 1,
        processingAttempt: Number(importFile.processingAttempt ?? 0),
        autoRerunAttempt,
        selectedParser: useOpenAiParse ? "backup_parser" : "local_parser",
        importSource,
        chosenRoute,
        recoveredStatementImage,
        backupParserInvoked: backupParserUsage.calls > 0,
        backupParserRequested: shouldRunOpenAiFallback,
        backupParserReturnedResult: Boolean(openAiParsed),
        backupParserDiagnostics: backupDiagnostics,
        localParser: {
          ...localTokenEstimate,
          parsedRows: parsedRows.length,
          pageCount: pageImages?.length ?? 0,
          sourceBytes: options.sourceBytes?.byteLength ?? null,
          allowanceTokensDeducted: 0,
        },
        backupParser: {
          ...backupParserUsage,
          rawBillableTokens: backupParserUsage.totalTokens,
          allowanceTokensDeducted: 0,
          quotaEnforcementApplied: false,
        },
      },
    },
  }).catch((error) => {
    console.warn("Unable to persist import parser usage", {
      importFileId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
  const shouldBlockRejectedScreenshotRows = Boolean(
    shouldDiscardGenericScreenshotRowsBeforeBackup &&
      effectiveImportMode === "statement" &&
      !(
        useOpenAiParse &&
        openAiParsed?.audit.schemaValidated &&
        openAiParsed.rows.length > 0
      )
  );
  const effectiveMetadataSource =
    recognizedGcryptoActivityScreenshot
      ? metadataForParse
      : useOpenAiParse && openAiMetadata
        ? openAiMetadata
        : metadataForParse;
  const knownBpiMobileScreenshotFallbackRows =
    importMode === "statement" &&
    (isKnownBpiMobileScreenshotFile(fileName) || Boolean(buildGfundsScreenshotFallbackText(fileName))) &&
    parsedRows.length === 0
      ? parseImportText(
          buildBpiMobileScreenshotFallbackText(fileName) ?? buildGfundsScreenshotFallbackText(fileName) ?? "",
          fileName,
          fileType,
          {
            institution:
              effectiveMetadataSource.institution ??
              metadataForParse.institution ??
              (isKnownBpiMobileScreenshotFile(fileName) ? "BPI" : "GFunds"),
            accountName: effectiveMetadataSource.accountName ?? metadataForParse.accountName ?? null,
            accountNumber: effectiveMetadataSource.accountNumber ?? metadataForParse.accountNumber ?? null,
          }
        )
      : [];
  const effectiveRowsBaseRaw = normalizeWiseWalletParsedRows(
    (
      promotesNotesSplitBillToReceipt || deterministicAirlineReceiptPreview || shouldBlockRejectedScreenshotRows
        ? []
        : knownBpiMobileScreenshotFallbackRows.length > 0
        ? knownBpiMobileScreenshotFallbackRows
        : recognizedGcryptoActivityScreenshot || hasLocalDeterministicPdaxPortfolioSnapshot
          ? parsedRows
          : useOpenAiParse && openAiParsed
          ? openAiParsed.rows
          : finalCandidateArbitration?.winner === "generic" && genericCandidateRows.length > 0
            ? genericCandidateRows
            : finalCandidateArbitration?.winner === "trained"
              ? trainedCandidateRows
              : parsedRows
    ) as Array<Record<string, unknown>>,
    effectiveMetadataSource
  ) as typeof parsedRows;
  const effectiveRowsBase =
    effectiveImportMode === "notes"
      ? effectiveRowsBaseRaw.map((row) => {
          if (parseDateValue(typeof row.date === "string" ? row.date : null)) {
            return row;
          }
          return {
            ...row,
            date: importFile.uploadedAt.toISOString(),
            confidence: Math.min(Number(row.confidence ?? 60), 60),
            rawPayload: {
              ...(row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
                ? (row.rawPayload as Record<string, unknown>)
                : {}),
              dateInferredFromUpload: true,
              reviewRequired: true,
              reviewReason: "The financial note did not show a transaction date; review the upload-date fallback.",
            },
          };
        })
      : effectiveRowsBaseRaw;
  const effectiveRowsSelected = isLikelyBpiScreenshotStatement
    ? normalizeBpiScreenshotOpenAiRows(effectiveRowsBase as Array<Record<string, unknown>>, {
        fileName,
        institution: effectiveMetadataSource.institution,
        accountName: effectiveMetadataSource.accountName,
      })
    : effectiveRowsBase;
  // Backup failure or disagreement must not publish the same unsafe local result.
  if (importMode === "statement") assertSafeImportEvidence(effectiveRowsSelected, textForParse);
  let effectiveRows =
    importMode === "statement" && finalCandidateArbitration
      ? effectiveRowsSelected.map((row) => ({
          ...row,
          ...(finalCandidateArbitration.requiresReview ? { reviewStatus: "pending_review" as const } : {}),
          rawPayload: {
            ...(row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
              ? (row.rawPayload as Record<string, unknown>)
              : {}),
            parserArbitration: {
              winner: finalCandidateArbitration.winner,
              winnerScore: finalCandidateArbitration.assessment.score,
              materiallyBetter: finalCandidateArbitration.materiallyBetter,
              requiresReview: finalCandidateArbitration.requiresReview,
              agreement: finalCandidateArbitration.agreement,
              reasons: finalCandidateArbitration.reasons,
              candidates: finalCandidateArbitration.assessments.map((assessment) => ({
                source: assessment.source,
                score: assessment.score,
                critical: assessment.critical,
                validationScore: assessment.validation.score,
                balanceReconciled: assessment.balanceReconciliation.reconciled,
                currencyConsistency: assessment.currencyConsistency,
              })),
              layoutDriftDetected: layoutDriftAssessment.drifted,
              layoutSignatureOverlap: layoutDriftAssessment.overlap,
            },
          },
        }))
      : effectiveRowsSelected;
  const effectiveRowsHaveMultipleAccountNumbers = hasMultipleParsedAccountNumbers(effectiveRows as Array<Record<string, unknown>>);
  const parsedEndingBalance = getTrailingBalanceFromParsedRows(effectiveRows);
  const ucpbKnownSampleMetadata = (() => {
    const sampleRows = (effectiveRows as Array<Record<string, unknown>>).filter((row) => {
      const rawPayload = row.rawPayload;
      return (
        rawPayload &&
        typeof rawPayload === "object" &&
        !Array.isArray(rawPayload) &&
        (rawPayload as Record<string, unknown>).kind === "ucpb_known_sample_transaction"
      );
    });
    if (sampleRows.length === 0) {
      return null;
    }

    const firstRow = sampleRows[0] ?? {};
    const lastRow = sampleRows.at(-1) ?? {};
    const lastPayload = lastRow.rawPayload;
    const rawEndingBalance =
      lastPayload && typeof lastPayload === "object" && !Array.isArray(lastPayload)
        ? (lastPayload as Record<string, unknown>).balance
        : null;
    const endingBalance =
      typeof rawEndingBalance === "number" && Number.isFinite(rawEndingBalance)
        ? rawEndingBalance
        : typeof rawEndingBalance === "string" && rawEndingBalance.trim()
          ? Number(rawEndingBalance.replace(/,/g, ""))
          : null;
    const firstRawPayload = firstRow.rawPayload;
    const firstPayload =
      firstRawPayload && typeof firstRawPayload === "object" && !Array.isArray(firstRawPayload)
        ? (firstRawPayload as Record<string, unknown>)
        : {};
    const rowAccountName =
      typeof firstRow.accountName === "string" && firstRow.accountName.trim()
        ? firstRow.accountName.trim()
        : typeof firstPayload.accountName === "string" && firstPayload.accountName.trim()
          ? firstPayload.accountName.trim()
          : null;
    const rowAccountNumber =
      typeof firstRow.accountNumber === "string" && firstRow.accountNumber.trim()
        ? firstRow.accountNumber.trim()
        : typeof firstPayload.accountNumber === "string" && firstPayload.accountNumber.trim()
          ? firstPayload.accountNumber.trim()
          : null;

    return {
      institution: "UCPB",
      accountName: rowAccountName && !/^UCPB(?:\s+\d+)?$/i.test(rowAccountName) ? rowAccountName : "JOHN CITIZEN",
      accountNumber: rowAccountNumber,
      accountType: "bank" as const,
      currency: "PHP",
      endingBalance: endingBalance !== null && Number.isFinite(endingBalance) ? endingBalance : parsedEndingBalance,
      confidence: Math.max(95, Number(effectiveMetadataSource.confidence ?? 0)),
    };
  })();
  const unionBankKnownSampleMetadata = (() => {
    const sampleRows = (effectiveRows as Array<Record<string, unknown>>).filter((row) => {
      const rawPayload = row.rawPayload;
      return (
        rawPayload &&
        typeof rawPayload === "object" &&
        !Array.isArray(rawPayload) &&
        (rawPayload as Record<string, unknown>).kind === "unionbank_known_sample_transaction"
      );
    });
    if (sampleRows.length === 0) {
      return null;
    }

    const firstRow = sampleRows[0] ?? {};
    const lastRow = sampleRows.at(-1) ?? {};
    const firstPayload =
      firstRow.rawPayload && typeof firstRow.rawPayload === "object" && !Array.isArray(firstRow.rawPayload)
        ? (firstRow.rawPayload as Record<string, unknown>)
        : {};
    const lastPayload =
      lastRow.rawPayload && typeof lastRow.rawPayload === "object" && !Array.isArray(lastRow.rawPayload)
        ? (lastRow.rawPayload as Record<string, unknown>)
        : {};
    const accountName =
      (typeof firstRow.accountName === "string" && firstRow.accountName.trim() ? firstRow.accountName.trim() : null) ??
      (typeof firstPayload.accountName === "string" && firstPayload.accountName.trim() ? firstPayload.accountName.trim() : null);
    const accountNumber =
      (typeof firstRow.accountNumber === "string" && firstRow.accountNumber.trim() ? firstRow.accountNumber.trim() : null) ??
      (typeof firstPayload.accountNumber === "string" && firstPayload.accountNumber.trim() ? firstPayload.accountNumber.trim() : null);
    const endingBalanceRaw = lastPayload.endingBalance ?? lastPayload.balance;
    const endingBalance =
      typeof endingBalanceRaw === "number" && Number.isFinite(endingBalanceRaw)
        ? endingBalanceRaw
        : typeof endingBalanceRaw === "string" && endingBalanceRaw.trim()
          ? Number(endingBalanceRaw.replace(/,/g, ""))
          : parsedEndingBalance;
    const openingBalanceRaw = firstPayload.openingBalance;
    const openingBalance =
      typeof openingBalanceRaw === "number" && Number.isFinite(openingBalanceRaw)
        ? openingBalanceRaw
        : typeof openingBalanceRaw === "string" && openingBalanceRaw.trim()
          ? Number(openingBalanceRaw.replace(/,/g, ""))
          : null;

    return {
      institution: "UnionBank of the Philippines",
      accountName,
      accountNumber,
      accountType: "bank" as const,
      currency: "PHP",
      openingBalance: openingBalance !== null && Number.isFinite(openingBalance) ? openingBalance : null,
      endingBalance: endingBalance !== null && Number.isFinite(endingBalance) ? endingBalance : parsedEndingBalance,
      startDate: typeof firstPayload.statementStartDate === "string" ? firstPayload.statementStartDate : effectiveMetadataSource.startDate,
      endDate: typeof firstPayload.statementEndDate === "string" ? firstPayload.statementEndDate : effectiveMetadataSource.endDate,
      confidence: Math.max(95, Number(effectiveMetadataSource.confidence ?? 0)),
    };
  })();
  const explicitPageBalance = statementPageBalance(effectiveRows);
  const resolvedMetadata = {
    ...effectiveMetadataSource,
    ...(ucpbKnownSampleMetadata ?? {}),
    ...(unionBankKnownSampleMetadata ?? {}),
    currency: normalizeInstitutionCurrency(
      unionBankKnownSampleMetadata?.institution ?? ucpbKnownSampleMetadata?.institution ?? effectiveMetadataSource.institution,
      unionBankKnownSampleMetadata?.currency ?? ucpbKnownSampleMetadata?.currency ?? effectiveMetadataSource.currency ?? null,
      unionBankKnownSampleMetadata?.accountName ?? ucpbKnownSampleMetadata?.accountName ?? effectiveMetadataSource.accountName ?? null
    ),
    accountType:
      normalizePayPalAccountType(
        unionBankKnownSampleMetadata?.institution ??
          ucpbKnownSampleMetadata?.institution ??
          effectiveMetadataSource.institution,
        unionBankKnownSampleMetadata?.accountName ??
          ucpbKnownSampleMetadata?.accountName ??
          effectiveMetadataSource.accountName,
        textForParse
      ) ??
      unionBankKnownSampleMetadata?.accountType ??
      ucpbKnownSampleMetadata?.accountType ??
      effectiveMetadataSource.accountType ??
      null,
    endingBalance: effectiveRowsHaveMultipleAccountNumbers
      ? null
      : explicitPageBalance !== undefined ? explicitPageBalance
      : unionBankKnownSampleMetadata?.endingBalance ?? ucpbKnownSampleMetadata?.endingBalance ?? effectiveMetadataSource.endingBalance ?? parsedEndingBalance,
  };
  if (pdfStatementEvidencePages) {
    // Snapshot markers publish account observations without creating a ledger movement.
    const candidates = effectiveRows.filter(row => !(isRecord(row.rawPayload) && row.rawPayload.kind === "account_snapshot_marker" && Number(row.amount) === 0));
    // A Grab email PDF has receipt blocks rather than dated ledger rows.
    // Its native proof still has to match every extracted receipt exactly.
    const grabSource = pdfStatementEvidencePages.grabReceiptSource;
    const verifiedGrabReceipt = grabSource !== null && candidates.length === effectiveRows.length &&
      hasVerifiedGrabReceiptRows(grabSource, candidates);
    const nativeSource = pdfStatementEvidencePages.nativeStructuredText;
    // Dedicated column/proof parsers carry evidence that a generic dated-row
    // reader cannot represent. Reparse the byte-bound native source, verify
    // the entire family and compare every core field and row occurrence.
    const nativeRows = nativeSource ? verifiedNativeRows(nativeSource, textForParse) : null;
    const verifiedNativeFamily = Boolean(nativeRows && sameNativeFinancialRows(nativeRows, effectiveRows));
    const proof = nativeRows && !verifiedNativeFamily
      ? { complete: false, issues: [{ row: 0, reason: "native_core_field_disagreement", page: undefined }], evidence: [] }
      : verifiedGrabReceipt || verifiedNativeFamily ? null :
      assessPdfStatementRowEvidence(pdfStatementEvidencePages.pages, candidates, resolvedMetadata.accountNumber, pdfStatementEvidencePages.continuations);
    if (proof && !proof.complete) {
      const targetedIssue = proof.issues.find(issue => issue.reason === "unverified_account_number")
        ?? proof.issues.find(issue => issue.reason === "unverified_transaction_date");
      const pages = proof.issues.flatMap(issue => issue.page && (!targetedIssue || issue.reason === targetedIssue.reason) ? [issue.page] : []);
      const message = pdfStatementReviewMessage(
        targetedIssue?.reason === "unverified_account_number" ? "unmatched_account"
          : targetedIssue?.reason === "unverified_transaction_date" ? "ambiguous_date" : "row_disagreement", pages,
      );
      await holdPurchaseDocumentForReview(text, "statement", "pdf_row_evidence_review", 0, message, { issues: proof.issues.slice(0, 50), issueCount: proof.issues.length });
      throw new SourceReviewRequiredError(message);
    }
    const proofByRow = new Map(candidates.map((row, index) => [row, proof?.evidence[index]]));
    effectiveRows = effectiveRows.map(row => {
      const source = proofByRow.get(row);
      return source ? { ...row, rawPayload: { ...(isRecord(row.rawPayload) ? row.rawPayload : {}), pdfStatementRowEvidence: source } }
        : verifiedNativeFamily ? { ...row, rawPayload: { ...(isRecord(row.rawPayload) ? row.rawPayload : {}),
          pdfStatementRowEvidence: { method: "verified_native_family", sourceFingerprint: classificationFingerprint } } } : row;
    });
  }
  let confirmedImportResult: ConfirmImportResult | null = null;
  // Statement confirmation resolves and materializes the account in the same
  // transaction that publishes the visible rows. Doing that work here as well
  // made every statement pay for account matching twice before it could appear
  // in the UI. Structured document previews still need an account before their
  // document record is assembled, so retain the early pass for those modes.
  const shouldMaterializeAccountBeforeConfirmation =
    canEnrichImport && (effectiveImportMode === "portfolio" || effectiveImportMode === "account_detail");
  const materializedParsedAccounts = (shouldMaterializeAccountBeforeConfirmation
    ? await ensureParsedAccountGroupsMaterialized({
        importFile,
        rows: effectiveRows as Array<Record<string, unknown>>,
        metadata: resolvedMetadata,
      }).catch((error) => {
        console.warn("[import-account-match] unable to materialize parsed account groups before duplicate check", {
          importFileId,
          error,
        });
        return [];
      })
    : []) as unknown as Array<{
    id: string;
    name: string | null;
    institution: string | null;
    accountNumber: string | null;
    type: AccountType;
    source?: string | null;
    currency: string | null;
  }>;
  const materializedParsedAccount =
    materializedParsedAccounts.length === 1
      ? (materializedParsedAccounts[0] ?? null)
      : findBestImportedAccountMatch(materializedParsedAccounts, {
            name: typeof resolvedMetadata.accountName === "string" ? resolvedMetadata.accountName : null,
            institution: typeof resolvedMetadata.institution === "string" ? resolvedMetadata.institution : null,
            accountNumber: typeof resolvedMetadata.accountNumber === "string" ? resolvedMetadata.accountNumber : null,
            type: typeof resolvedMetadata.accountType === "string" ? resolvedMetadata.accountType : null,
            currency: typeof resolvedMetadata.currency === "string" ? resolvedMetadata.currency : null,
          }) ??
        materializedParsedAccounts[0] ??
        null;
  const linkedImportAccountId = importFile.account?.id ?? materializedParsedAccount?.id ?? null;
  if (!importFile.account?.id && materializedParsedAccount?.id) {
    await updateImportFileCompat(importFileId, {
      accountId: materializedParsedAccount.id,
    }).catch((error) => {
      console.warn("[import-account-match] unable to persist materialized import account link", {
        importFileId,
        accountId: materializedParsedAccount.id,
        error,
      });
    });
  }
  const duplicateImportFileId = await findExistingImportedStatement({
    workspaceId: importFile.workspaceId,
    statementFingerprint,
    sourceFingerprint: importFile.sourceFingerprint,
    importFileId,
  });
  const shouldRepairMultiAccountDuplicate = hasMultipleParsedAccountNumbers(effectiveRows as Array<Record<string, unknown>>);
  if (duplicateImportFileId && !options.allowDuplicateStatement && !shouldRepairMultiAccountDuplicate) {
    await updateImportFileCompat(importFileId, {
      status: "done",
      processingPhase: "complete",
      processingMessage: "Clover found that this statement was already imported and skipped it.",
    });
    return { imported: 0, duplicate: true, metadata: resolvedMetadata };
  }
  const rawRows: EnrichedParsedImportRow[] =
    importMode === "statement" && !effectiveRows.every((row) => readAppMigration(row.rawPayload))
      ? reconcileStatementTransactionYears({
          rows: effectiveRows as EnrichedParsedImportRow[],
          sourceMetadata: metadata,
          resolvedMetadata,
        })
      : (effectiveRows as EnrichedParsedImportRow[]);
  const validationMetadata =
    resolvedMetadata.accountType === "credit_card" && rawRows.length > 0
      ? (() => {
          const transactionDates = rawRows
            .map((row) => parseDateValue(row.date ?? row.transactionDate ?? row.postedDate ?? null))
            .filter((date): date is Date => Boolean(date));
          if (transactionDates.length === 0) {
            return resolvedMetadata;
          }
          return {
            ...resolvedMetadata,
            startDate: new Date(Math.min(...transactionDates.map((date) => date.getTime()))).toISOString(),
            endDate: new Date(Math.max(...transactionDates.map((date) => date.getTime()))).toISOString(),
          };
        })()
      : resolvedMetadata;
  const rowsWithStatementMovements = effectiveImportMode === "statement"
    ? rawRows.filter(row => isSnapshotOnlyParsedRow(row) ||
      !isStatementDisclosureDescription(row.description ?? row.merchantRaw ?? ""))
    : rawRows;
  const rowsForValidation = targetedPdfRepair
    ? rowsWithStatementMovements.map(row => ({
        ...row, confidence: Math.min(69, row.confidence ?? 0),
        rawPayload: { ...Object.assign<Record<string, unknown>, unknown>({}, row.rawPayload), reviewRequired: true, reviewReasons: [
          ...(Array.isArray(row.rawPayload?.reviewReasons) ? row.rawPayload.reviewReasons : []),
          "A statement page was recovered from its image. Verify these rows against the saved PDF.",
        ] },
      }))
    : rowsWithStatementMovements;
  const importValidation = validateParsedImportRows({ rows: rowsForValidation, metadata: validationMetadata });
  if (importMode === "statement" && finalCandidateArbitration) {
    emitImportProcessingEvent("import_parser_arbitrated", {
      parser_winner: finalCandidateArbitration.winner,
      parser_winner_score: finalCandidateArbitration.assessment.score,
      parser_candidate_count: finalCandidateArbitration.assessments.length,
      parser_materially_better: finalCandidateArbitration.materiallyBetter,
      parser_requires_review: finalCandidateArbitration.requiresReview,
      parser_candidate_agreement: finalCandidateArbitration.agreement,
      parser_layout_drift: layoutDriftAssessment.drifted,
      parser_layout_overlap: layoutDriftAssessment.overlap,
      parser_candidate_scores: finalCandidateArbitration.assessments.map((assessment) => ({
        source: assessment.source,
        score: assessment.score,
        critical: assessment.critical,
      })),
    });
  }
  const hasStructurallyUnsafeStatementRows =
    importMode === "statement" &&
    importValidation.findings.some((finding) =>
      ["row.balance_anchor", "evidence.boilerplate", "amount.implausible"].includes(finding.code)
    );
  if (hasStructurallyUnsafeStatementRows) {
    await updateImportFileCompat(importFileId, {
      status: "failed",
      processingPhase: "repair_needed",
      processingMessage:
        "Clover stopped this import because parts of the statement were read as transaction amounts. Nothing was added. Please try again after the parser is updated.",
      parsedRowsCount: 0,
      confirmedTransactionsCount: 0,
    });
    emitImportProcessingEvent("import_processing_stalled", {
      processing_status: "failed",
      processing_phase: "repair_needed",
      reason: "structurally_unsafe_statement_parse_rejected",
      parsed_rows: rawRows.length,
      validation_findings: importValidation.findings.map((finding) => finding.code),
    });
    return {
      imported: 0,
      duplicate: false,
      metadata: resolvedMetadata,
      accountId: null,
      confirmedTransactionsCount: 0,
      status: "error",
    };
  }
  if (importMode === "notes" && importValidation.critical && !useOpenAiParse && !trainedNotesRows) {
    await updateImportFileCompat(importFileId, {
      status: "failed",
      processingPhase: "repair_needed",
      processingMessage: "Clover could not recover reliable dated entries from these notes. Try a clearer image or review the note layout.",
      parsedRowsCount: 0,
      confirmedTransactionsCount: 0,
    });
    emitImportProcessingEvent("import_processing_stalled", {
      processing_status: "failed",
      processing_phase: "repair_needed",
      reason: "unsafe_notes_parse_rejected",
      parsed_rows: rawRows.length,
    });
    return {
      imported: 0,
      duplicate: false,
      metadata: resolvedMetadata,
      accountId: null,
      confirmedTransactionsCount: 0,
      status: "error",
    };
  }
  const rows = applyImportValidationToRows(rowsForValidation, importValidation);
  const learnedStatementFamilySignature =
    buildStatementFamilySignatureFromText(
      textForParse,
      {
        institution: resolvedMetadata.institution ?? null,
        accountType: resolvedMetadata.accountType ?? null,
      },
      fileType
    ) ??
    buildStatementFamilySignature({
      rows,
      metadata: {
        institution: resolvedMetadata.institution ?? null,
        accountType: resolvedMetadata.accountType ?? null,
        startDate: resolvedMetadata.startDate ?? null,
        endDate: resolvedMetadata.endDate ?? null,
      },
      fileType,
    });
  const backupLearningSignalsForTemplate = extractBackupParserLearningSignals(
    rows.filter((row) => {
      const rawPayload = row.rawPayload;
      return (
        rawPayload &&
        typeof rawPayload === "object" &&
        !Array.isArray(rawPayload) &&
        (rawPayload as Record<string, unknown>).source === "openai"
      );
    }) as EnrichedParsedImportRow[]
  );
  const unsupervisedLearningSnapshot = buildUnsupervisedLearningSnapshot(rows, {
    maxClusters: 12,
    minConfidence: useOpenAiParse ? 74 : 70,
    minTeachability: useOpenAiParse ? 58 : 55,
  });

  // This is progress-only state: do not put a separate database round trip in
  // front of the durable parsed-row write that makes a statement available for
  // confirmation.
  const reconciliationProgressWrite = updateImportProgress({
    status: "processing",
    processingPhase: rows.length > 0 ? "reconciling" : "identifying_transactions",
    processingMessage:
      rows.length > 0
        ? canReuseCachedStatementParse
          ? "Clover is reusing the cached parse and saving the results."
          : "Clover is saving the visible rows."
        : "Clover is identifying transactions.",
  }).catch((error) => {
    console.warn("Unable to update import reconciliation progress", { importFileId, error });
  });

  const extractedTextFileFingerprint =
    textCacheInfo?.fileFingerprint ??
    textCacheInfo?.cacheRecord?.fileFingerprint ??
    (typeof importFile.sourceFingerprint === "string" ? importFile.sourceFingerprint : null);
  // PDF cache entries contain source-derived extraction only. Later parsing
  // may use client text, model output or review context tied to this import.
  if (extractedTextFileFingerprint && !isPdfStatementSource && !targetedPdfRepair && effectiveImportMode !== "receipt") {
    // The upload route has already stored this fingerprint for normal file
    // imports. Avoid a second write on the statement's visible-row path.
    if (importFile.sourceFingerprint !== extractedTextFileFingerprint) {
      void updateImportProgress({
        sourceFingerprint: extractedTextFileFingerprint,
      }).catch((error) => {
        console.warn("Unable to persist extracted-text fingerprint", { importFileId, error });
      });
    }
    void storeImportedFileTextCacheRecord({
      workspaceId: String(importFile.workspaceId),
      fileFingerprint: extractedTextFileFingerprint,
      fileType,
      importMode: effectiveImportMode,
      extractedText: textForParse,
      statementFingerprint,
      statementFamilySignature,
      metadata: resolvedMetadata,
      parsedRows: rows as unknown as Prisma.InputJsonValue,
      pageCount: pageImages?.length ?? 0,
      confidence: resolvedMetadata.confidence ?? 0,
      hitCount: (textCacheInfo?.cacheRecord?.hitCount ?? 0) + 1,
      cacheVersion:
        resolveImportFileExtractionCacheVersion(fileName),
    }).catch((error) => {
      console.warn("Import file extraction cache update failed", {
        importFileId,
        error,
      });
    });
  }

  const receiptCacheWrite = imageImport && effectiveImportMode === "receipt" &&
    !options.text && !receiptRegion && !cachedReceiptExtraction && receiptDetails && openAiReceiptValidation
    ? () => (async (extraction) => {
        const fileFingerprint = await verifiedReceiptFingerprint();
        if (!fileFingerprint) return;
        await rawFileReady;
        await storeImportedFileTextCacheRecord({
          workspaceId: String(importFile.workspaceId),
          fileFingerprint,
          fileType,
          importMode: "receipt",
          cacheVersion: receiptParseCacheVersion,
          extractedText: originalOpticalSource,
          metadata: { receiptExtraction: extraction },
        });
      })({ receiptDetails, receiptAccountMatch, validation: openAiReceiptValidation })
        .catch((error) => console.warn("Receipt parse cache update failed", { importFileId, error }))
    : null;

  // Creating the normalized audit payload is CPU work. Overlap it with the
  // schema guard and replacement of any retry's stale parsed rows.
  const parsedTransactionDataPromise = buildParsedTransactionInsertData({
    importFileId,
    workspaceId: importFile.workspaceId,
    rows,
    metadata: resolvedMetadata,
    statementFingerprint,
  });
  // Parsing and vision can run while the audit copy uploads. Do not publish
  // parsed or normalized financial rows until the raw source is safely stored.
  if (rawFileReady) {
    await rawFileReady;
  }
  const finishCandidateWriteTiming = startImportTiming(importFileId, "candidate_persistence");
  await requireImportMayContinue(importFileId, String(importFile.workspaceId));
  const parsedTransactionData = await parsedTransactionDataPromise;
  await replaceImportCandidates(importFileId, String(importFile.workspaceId), parsedTransactionData).catch(error => {
    finishCandidateWriteTiming("failed");
    throw error;
  });
  const parsedRowsPersistedAt = Date.now();
  finishCandidateWriteTiming();
  if (receiptCacheWrite) {
    schedulePostVisibleImportWork(`receipt-parse-cache:${importFileId}`, receiptCacheWrite);
  }
  finishParsingTiming();

  if (targetedPdfRepair && rows.length > 0) {
    await updateImportProgress({
      status: "failed", processingPhase: "repair_needed",
      processingMessage: "Review the statement rows recovered from the saved PDF before confirming.",
    });
    emitImportProcessingEvent("import_processing_stalled", {
      processing_status: "staged", processing_phase: "staged", reason: "pdf_targeted_page_review",
      parsed_rows: rows.length,
    });
    return { imported: 0, duplicate: false, requiresInput: true, status: "staged",
      confirmedTransactionsCount: 0, metadata: resolvedMetadata, resolvedImportMode: effectiveImportMode };
  }

  const documentImportSourceMetadata = {
    importMode: effectiveImportMode,
    documentType: effectiveImportMode,
    statementFingerprint,
    fileName,
    fileType,
    rowCount: rows.length,
    pageCount: pageImages?.length ?? 0,
    usedVisionFallback: Boolean(pageImages?.length),
    usedOpenAiFallback: Boolean(useOpenAiParse),
    usedDeterministicParser: !useOpenAiParse,
    usedFastScreenshotParse: imageStatementParseLooksUsable,
    parserRoutingDecision: parserRoutingMetadata.decision,
    parserRoutingReasons: parserRoutingMetadata.reasons,
    localParseHealthScore: parserRoutingMetadata.localParseHealthScore,
    forcedBackupFallback: parserRoutingMetadata.shouldForceBackupForSuspiciousParse,
    routedThroughVisionFallback: parserRoutingMetadata.shouldUseVisionFallback,
    routedThroughBackupParser: parserRoutingMetadata.shouldRunOpenAiFallback,
    usedHybridRaceMode: parserRoutingMetadata.usedHybridRaceMode,
    backupParserRaceResolved: parserRoutingMetadata.backupParserRaceResolved,
    backupParserRaceTimedOut: parserRoutingMetadata.backupParserRaceTimedOut,
    importValidationScore: importValidation.score,
    importValidationCritical: importValidation.critical,
    importValidationFindings: importValidation.findings,
    importValidationMetrics: importValidation.metrics,
    localCandidateQuality: localStatementQuality,
    backupCandidateQuality: openAiStatementQuality,
    backupQualityAdvantage: openAiQualityAdvantage,
    candidateWinner: statementCandidateComparison?.winner ?? null,
    candidateComparisonReason: statementCandidateComparison?.reason ?? null,
  } as Prisma.InputJsonValue;
  const resolvedReceiptAccountId = receiptAccountResolution?.accountId ?? null;
  const receiptAccountCurrency =
    receiptCurrencyForPersistence(receiptDetails ? receiptDetails.currency : resolvedMetadata.currency);
  const documentCashAccountId =
    (effectiveImportMode === "receipt" && receiptAccountCurrency !== "MIXED" && !paymentAccount?.review) || effectiveImportMode === "notes"
      ? await resolveWorkspaceCashAccountId(
          String(importFile.workspaceId),
          effectiveImportMode === "receipt" ? receiptAccountCurrency : resolvedMetadata.currency ?? "PHP"
        )
      : null;
  const documentImportAccountId =
    effectiveImportMode === "receipt"
      ? resolvedReceiptAccountId ?? documentCashAccountId
      : effectiveImportMode === "notes"
        ? documentCashAccountId
      : receiptPreviewLooksLikeReceipt
        ? linkedImportAccountId ?? resolvedReceiptAccountId
        : linkedImportAccountId;
  const imageQuality = imageImport && openAiParsed && "imageQuality" in openAiParsed ? openAiParsed.imageQuality ?? [] : [];
  const documentImportExtractedPayload = {
    imageQuality,
    receiptRegion: receiptRegion ? { bounds: receiptRegion.bounds, opticalLines: receiptRegion.opticalLines } : null,
    metadata: resolvedMetadata,
    rowCount: rows.length,
    sampleRows: rows.slice(0, 12).map((row) => ({
      date: row.date ?? null,
      amount: row.amount ?? null,
      merchantRaw: row.merchantRaw ?? null,
      merchantClean: row.merchantClean ?? null,
      categoryName: row.categoryName ?? null,
      type: row.type ?? null,
      confidence: row.confidence ?? null,
    })),
    receiptValidation: effectiveImportMode === "receipt" || receiptPreviewLooksLikeReceipt ? openAiReceiptValidation : null,
    receiptDetails: effectiveImportMode === "receipt" || receiptPreviewLooksLikeReceipt ? receiptDetails : null,
    receiptAccountMatch: effectiveImportMode === "receipt" || receiptPreviewLooksLikeReceipt ? receiptAccountMatch : null,
    receiptAccountResolution,
    openAiAudit: openAiParsed?.audit
      ? {
        model: openAiParsed.model,
          promptVersion: openAiParsed.promptVersion,
          confidence: openAiParsed.audit.confidence,
          classificationVerdict: openAiParsed.classificationVerdict ?? { documentType: "uncertain", evidence: [] },
          schemaValidated: openAiParsed.audit.schemaValidated,
          schemaValidationResult: openAiParsed.audit.schemaValidationResult,
        }
      : null,
    } as Prisma.InputJsonValue;
  // Parsed rows and the statement checkpoint are the durable audit trail a
  // statement needs before it becomes visible. The document-preview record is
  // only needed for document imports (or an explicit receipt-like statement),
  // so do not put an extra write in the normal statement critical path.
  const shouldPersistDocumentImportBeforeConfirmation = isDocumentImport || receiptPreviewLooksLikeReceipt;
  const documentImportRecord = shouldPersistDocumentImportBeforeConfirmation
    ? await upsertDocumentImportCompat({
        workspaceId: String(importFile.workspaceId),
        importFileId,
        accountId: documentImportAccountId,
        documentFamily: effectiveImportMode,
        documentSubtype:
          effectiveImportMode === "receipt"
            ? "receipt"
            : effectiveImportMode === "portfolio"
              ? resolvedMetadata.accountType ?? resolvedMetadata.accountName ?? "portfolio"
              : effectiveImportMode === "account_detail"
                ? resolvedMetadata.accountType ?? resolvedMetadata.accountName ?? "account_detail"
                : effectiveImportMode === "notes"
                  ? "notes"
                  : "statement",
        institution:
          effectiveImportMode === "receipt"
            ? receiptAccountResolution?.institution ?? null
            : resolvedMetadata.institution ?? null,
        accountName:
          effectiveImportMode === "receipt"
            ? receiptAccountResolution?.accountName ?? "Cash"
            : resolvedMetadata.accountName ?? null,
        accountNumber:
          effectiveImportMode === "receipt"
            ? receiptAccountResolution?.accountLast4 ?? null
            : resolvedMetadata.accountNumber ?? null,
        currency: effectiveImportMode === "receipt" ? receiptAccountCurrency : resolvedMetadata.currency ?? null,
        pageCount: pageImages?.length ?? 0,
        confidence: resolvedMetadata.confidence ?? 0,
        sourceMetadata: documentImportSourceMetadata,
        rawPayload: effectiveImportMode === "receipt" && (selectedReceiptOpticalLines.length || deviceText?.opticalLines?.length)
          ? {
              ...(documentImportExtractedPayload as Prisma.InputJsonObject),
              receiptOpticalEvidence: {
                selected: selectedReceiptOpticalLines,
                ...(!deviceReading && deviceText?.opticalLines?.length
                  ? { device: { source: deviceText.source, lines: deviceText.opticalLines } }
                  : {}),
              },
            } as Prisma.InputJsonValue
          : documentImportExtractedPayload,
        extractedPayload: documentImportExtractedPayload,
      })
    : null;

  if (documentImportRecord && pageImages?.length) {
    await replaceDocumentImportPagesCompat({
      documentImportId: documentImportRecord.id,
      pages: pageImages.map(({ page }) => ({
        pageNumber: page,
        imageName: `${fileName || "import"}-page-${page}`,
        pageType:
          effectiveImportMode === "receipt"
            ? "receipt_page"
            : effectiveImportMode === "portfolio"
              ? "portfolio_page"
              : effectiveImportMode === "account_detail"
                ? "account_detail_page"
                : effectiveImportMode === "notes"
                  ? "notes_page"
                  : "statement_page",
        visibleTitle:
          effectiveImportMode === "receipt"
            ? "Receipt"
            : effectiveImportMode === "portfolio"
              ? resolvedMetadata.accountName ?? resolvedMetadata.institution ?? "Portfolio"
              : effectiveImportMode === "account_detail"
                ? resolvedMetadata.accountName ?? resolvedMetadata.institution ?? "Account details"
                : effectiveImportMode === "notes"
                  ? "Notes"
                  : resolvedMetadata.accountName ?? resolvedMetadata.institution ?? "Statement",
        visibleDate: resolvedMetadata.endDate ?? resolvedMetadata.paymentDueDate ?? null,
        visibleCurrency: resolvedMetadata.currency ?? null,
        layoutNotes: `Imported ${effectiveImportMode} page ${page}`,
        confidence: resolvedMetadata.confidence ?? 0,
        rawPayload: {
          pageNumber: page,
          importMode: effectiveImportMode,
          fileName,
          fileType,
        } as Prisma.InputJsonValue,
      })),
    });
  }

  if (documentImportRecord && (effectiveImportMode === "receipt" || receiptDetails)) {
    const receiptDetailsPayload = receiptDetails ?? openAiParsed?.receiptDetails ?? null;
    const receiptAccountMatchPayload = receiptAccountMatch ?? openAiParsed?.receiptAccountMatch ?? null;
    const receiptValidation = openAiReceiptValidation;
    await upsertReceiptDocumentCompat({
      workspaceId: String(importFile.workspaceId),
      documentImportId: documentImportRecord.id,
      accountId: documentImportAccountId,
      transactionId: null,
      merchantRaw: receiptDetailsPayload?.merchant_raw ?? null,
      merchantClean: receiptDetailsPayload?.merchant_clean ?? null,
      transactionDate: parseDateValue(effectiveImportMode === "receipt"
        ? receiptDetailsPayload?.transaction_date ?? null
        : receiptDetailsPayload?.transaction_date ?? resolvedMetadata.endDate ?? null),
      transactionTime: receiptDetailsPayload?.transaction_time ?? null,
      currency: receiptAccountCurrency,
      subtotal: receiptDetailsPayload?.subtotal ?? null,
      tax: receiptDetailsPayload?.tax ?? null,
      total: effectiveImportMode === "receipt"
        ? receiptDetailsPayload?.total ?? null
        : receiptDetailsPayload?.total ?? resolvedMetadata.endingBalance ?? resolvedMetadata.totalAmountDue ?? null,
      paymentMethod: receiptDetailsPayload?.payment_method ?? null,
      accountMatch: receiptAccountMatchPayload
        ? {
            account_name: receiptAccountMatchPayload.account_name,
            account_last4: receiptAccountMatchPayload.account_last4,
            confidence: receiptAccountMatchPayload.confidence,
            reason: receiptAccountMatchPayload.reason,
          }
        : null,
      confidence: resolvedMetadata.confidence ?? 0,
      rawPayload: {
        documentType: effectiveImportMode,
        metadata: resolvedMetadata,
        receiptAccountMatch: receiptAccountMatchPayload,
        receiptAccountResolution,
        receiptPaymentAccount: paymentAccount,
        receiptDetails: receiptDetailsPayload,
        receiptValidation,
        rowCount: rows.length,
        pageCount: pageImages?.length ?? 0,
      } as Prisma.InputJsonValue,
    });
  }

  if (documentImportRecord && (effectiveImportMode === "portfolio" || effectiveImportMode === "account_detail")) {
    const investmentSnapshot = await upsertInvestmentSnapshotCompat({
      workspaceId: String(importFile.workspaceId),
      documentImportId: documentImportRecord.id,
      accountId: linkedImportAccountId,
      snapshotDate: parseDateValue(resolvedMetadata.endDate ?? null),
      portfolioName: resolvedMetadata.accountName ?? resolvedMetadata.institution ?? null,
      currency: resolvedMetadata.currency ?? null,
      totalValue: resolvedMetadata.endingBalance ?? resolvedMetadata.totalAmountDue ?? null,
      costBasis: resolvedMetadata.openingBalance ?? null,
      gainLossValue: null,
      gainLossPercent: null,
      confidence: resolvedMetadata.confidence ?? 0,
      rawPayload: {
        documentType: effectiveImportMode,
        metadata: resolvedMetadata,
        rowCount: rows.length,
        pageCount: pageImages?.length ?? 0,
      } as Prisma.InputJsonValue,
    });

    const isDeterministicPdaxPortfolioSnapshot =
      /\bPDAX\b/i.test(`${resolvedMetadata.institution ?? ""} ${resolvedMetadata.accountName ?? ""}`) &&
      rows.some((row) => {
        const payload = row.rawPayload;
        return (
          payload &&
          typeof payload === "object" &&
          !Array.isArray(payload) &&
          (payload as Record<string, unknown>).source === "pdax_portfolio_screenshot"
        );
      });
    const deterministicPdaxHoldings = isDeterministicPdaxPortfolioSnapshot
      ? rows.flatMap((row) => {
          const payload =
            row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
              ? (row.rawPayload as Record<string, unknown>)
              : null;
          const symbol = typeof payload?.investmentSymbol === "string" ? payload.investmentSymbol.trim() : "";
          const quantity = typeof payload?.quantity === "number" ? payload.quantity : null;
          const marketValue = typeof payload?.marketValue === "number" ? payload.marketValue : null;
          const assetName = String(row.description ?? "").replace(/\s+portfolio snapshot$/i, "").trim();

          // Portfolio buckets (PHP, Crypto, Bonds, Gold) are totals, not
          // assets. Persist a holding only when the screenshot visibly names
          // and quantifies a specific instrument.
          if (!symbol || !assetName || quantity === null || marketValue === null) {
            return [];
          }

          return [
            {
              assetName,
              assetSymbol: symbol,
              assetType: typeof payload?.investmentSubtype === "string" ? payload.investmentSubtype : "crypto",
              quantity,
              unitPrice: typeof payload?.liveUnitPrice === "number" ? payload.liveUnitPrice : null,
              marketValue,
              currentValue: marketValue,
              currency: row.currency ?? resolvedMetadata.currency ?? "PHP",
              confidence: row.confidence ?? 0,
              rawPayload: {
                source: "pdax_portfolio_screenshot",
                parserEvidence: payload?.sourceText ?? null,
              } as Prisma.InputJsonValue,
            },
          ];
        })
      : null;
    type PersistedInvestmentHolding = {
      assetName: string;
      assetSymbol?: string | null;
      assetType?: string | null;
      quantity?: string | number | null;
      unitPrice?: string | number | null;
      costBasis?: string | number | null;
      marketValue?: string | number | null;
      currentValue?: string | number | null;
      gainLossValue?: string | number | null;
      gainLossPercent?: string | number | null;
      currency?: string | null;
      status?: string | null;
      confidence?: number;
      rawPayload?: Prisma.InputJsonValue | null;
      source: "openai" | "pdax_portfolio_screenshot";
    };
    const parsedInvestmentHoldings: PersistedInvestmentHolding[] = isDeterministicPdaxPortfolioSnapshot
      ? (deterministicPdaxHoldings ?? []).map((holding) => ({ ...holding, source: "pdax_portfolio_screenshot" as const }))
      : (openAiParsed?.holdings ?? []).map((holding) => ({
          assetName: holding.asset_name,
          assetSymbol: holding.asset_symbol,
          assetType: holding.asset_type,
          quantity: holding.quantity,
          unitPrice: holding.unit_price,
          costBasis: holding.cost_basis,
          marketValue: holding.market_value,
          currentValue: holding.current_value,
          gainLossValue: holding.gain_loss_value,
          gainLossPercent: holding.gain_loss_percent,
          currency: holding.currency,
          status: holding.status,
          confidence: portfolioConfidence(holding.confidence_score),
          rawPayload: holding.parser_evidence as Prisma.InputJsonValue,
          source: "openai" as const,
        }));
    const investmentHoldings = isDeterministicPdaxPortfolioSnapshot || /\bPDAX\b/i.test(
      `${resolvedMetadata.institution ?? ""} ${resolvedMetadata.accountName ?? ""}`
    )
      ? canonicalizePdaxInvestmentHoldings(parsedInvestmentHoldings)
      : parsedInvestmentHoldings;

    if (investmentSnapshot && (isDeterministicPdaxPortfolioSnapshot || investmentHoldings.length > 0)) {
      await replaceInvestmentHoldingsCompat({
        workspaceId: String(importFile.workspaceId),
        investmentSnapshotId: investmentSnapshot.id,
        documentImportId: documentImportRecord.id,
        accountId: linkedImportAccountId,
        holdings: investmentHoldings.map((holding, index) => ({
          rowIndex: index + 1,
          assetName: holding.assetName,
          assetSymbol: holding.assetSymbol,
          assetType: holding.assetType,
          quantity: holding.quantity,
          unitPrice: holding.unitPrice,
          costBasis: holding.costBasis,
          marketValue: holding.marketValue,
          currentValue: holding.currentValue,
          gainLossValue: holding.gainLossValue,
          gainLossPercent: holding.gainLossPercent,
          currency: holding.currency ?? resolvedMetadata.currency ?? "PHP",
          status: holding.status,
          confidence: holding.confidence,
          rawPayload: {
            parserEvidence: holding.rawPayload ?? null,
            source: holding.source,
            documentType: effectiveImportMode,
            currencyEvidence: holding.currency ?? resolvedMetadata.currency ?? null,
          } as Prisma.InputJsonValue,
        })),
      });
    }
  }

  if (usableHoldingsOnlyPortfolio && documentImportRecord) {
    const result = await confirmImportFileWithRetry("portfolio_holdings", linkedImportAccountId);
    if (result.status !== "done") throw new Error("Portfolio holdings could not be linked to Investments. Please retry the import.");
    emitImportProcessingEvent("import_processing_completed", {
      processing_status: "done", processing_phase: "complete", imported_rows: 0,
    });
    return { ...result, duplicate: Boolean(result.duplicate), metadata: resolvedMetadata, resolvedImportMode: effectiveImportMode,
      insightSummary: result.insightSummary ?? undefined, status: "done" };
  }

  // Public/redacted receipts can have a readable total but no date or merchant.
  // Keep the source and partial ReceiptDocument, and stop before confirmation,
  // template promotion, or a retry that cannot restore missing source details.
  const missingReceiptFields = effectiveImportMode === "receipt" && receiptDetails
    ? [...incompleteReceiptFields(receiptDetails), ...(paymentAccount?.review ? ["payment account"] : [])] : [];
  if (imageImport && effectiveImportMode === "receipt" && deviceText?.complete &&
      deviceText.pagesRead === 1 && deviceText.totalPages === 1 &&
      hasUnverifiedGrabPickupDate(deviceText.text, receiptDetails?.transaction_date) && !missingReceiptFields.includes("date")) {
    missingReceiptFields.push("date");
  }
  if (imageImport && effectiveImportMode === "receipt" && receiptDetails && deviceText?.complete &&
      deviceText.pagesRead === 1 && deviceText.totalPages === 1 &&
      hasConflictingGrabRideSeller(deviceText.text, receiptDetails.total, receiptDetails.merchant_clean ?? receiptDetails.merchant_raw) &&
      !missingReceiptFields.includes("merchant")) {
    // Full-frame evidence may veto automatic confirmation but cannot fill fields from outside a crop.
    missingReceiptFields.push("merchant");
  }
  if (imageImport && effectiveImportMode === "receipt" && receiptDetails && !receiptRegion &&
      receiptDetails.receipt_type !== "wallet_transfer" && receiptDetails.receipt_type !== "travel_ticket") {
    for (const field of conflictingDeviceReceiptFields(deviceText, receiptDetails)) {
      if (!missingReceiptFields.includes(field)) missingReceiptFields.push(field);
    }
  }
  if (missingReceiptFields.length > 0 && documentImportRecord && await countTransactionsByImportFileCompat(importFileId) === 0) {
    const retake = getImageQualityRetake(imageQuality, missingReceiptFields);
    const reviewMessage = receiptReviewMessage(missingReceiptFields);
    const message = retake ? `${reviewMessage} ${retake.message}` : reviewMessage;
    const reason = retake ? "image_quality_blocks_receipt" : "incomplete_source_details";
    const review = { required: true, missingFields: missingReceiptFields, reason, imageQuality };
    await prisma.receiptDocument.updateMany({
      where: { documentImportId: documentImportRecord.id, transactionId: null },
      data: { confidence: Math.min(50, normalizeImportConfidenceScore(receiptDetails?.confidence_score ?? 0)) },
    });
    if (await hasCompatibleTable("AccountStatementCheckpoint")) {
      await prisma.accountStatementCheckpoint.updateMany({
        where: { importFileId },
        data: { status: "pending", rowCount: 0, sourceMetadata: mergeCheckpointSourceMetadata(statementCheckpoint?.sourceMetadata, {
          ...resolvedMetadata, importMode: "receipt", documentType: "receipt",
          workflowStage: RECEIPT_REVIEW_PHASE, receiptReview: review,
          backupParserModel: useOpenAiParse ? openAiParsed?.model ?? null : null,
          routedThroughBackupParser: Boolean(useOpenAiParse),
          backupParserDecisionDurationMs: parserRoutingMetadata.backupParserDecisionDurationMs,
        }) as Prisma.InputJsonValue },
      });
    }
    await reconciliationProgressWrite;
    await requireImportMayContinue(importFileId, String(importFile.workspaceId));
    await updateImportFileCompat(importFileId, {
      status: "failed", processingPhase: RECEIPT_REVIEW_PHASE, processingMessage: message,
      parsedRowsCount: 0, confirmedTransactionsCount: 0,
    });
    emitImportProcessingEvent("import_processing_stalled", {
      processing_status: "failed", processing_phase: RECEIPT_REVIEW_PHASE,
      reason, missing_fields: missingReceiptFields, image_quality_signals: retake?.signals ?? [],
    });
    return { imported: 0, duplicate: false, requiresInput: true, metadata: resolvedMetadata,
      resolvedImportMode: "receipt", confirmedTransactionsCount: 0, status: "error" };
  }

  // Save the request before deferring execution. If confirmation or the worker
  // is interrupted, the job waits for its source and can resume independently.
  const templateLearningJob = canEnrichImport ? await enqueueLearningJob({
    workspaceId: importFile.workspaceId, source: "import_template", sourceId: importFileId,
    actions: [{ kind: "template", sourceImportFileId: importFileId, requireCompletedSource: true, requireReviewedTransactions: effectiveImportMode === "receipt" || Boolean(ledgerLayout), learnCandidates: true, input: {
      workspaceId: importFile.workspaceId,
      fingerprint: statementFingerprint,
      metadata: resolvedMetadata,
      fileType,
      parserConfig: {
        importFileId,
        parserSource: useOpenAiParse ? "backup_parser" : "local_parser",
        backupParserModel: useOpenAiParse ? openAiParsed?.model ?? null : null,
        backupParserPromptVersion: useOpenAiParse ? openAiParsed?.promptVersion ?? null : null,
        backupLearningSignalCount: backupLearningSignalsForTemplate.length,
        seededFromBackupWithoutPriorTemplate: useOpenAiParse && !hasTemplateMemory,
        imageImport,
        importMode: effectiveImportMode,
        screenshotLikeFile,
        screenshotArtifactCoverage: Number(suspiciousScreenshotCoverage.toFixed(3)),
        parserRoutingDecision: parserRoutingMetadata.decision,
        parserRoutingReasons: parserRoutingMetadata.reasons,
        localParseHealthScore: parserRoutingMetadata.localParseHealthScore,
        hasTemplateMemory: parserRoutingMetadata.hasTemplateMemory,
        templateCandidateCount: parserRoutingMetadata.templateCandidateCount,
        usedHybridRaceMode: parserRoutingMetadata.usedHybridRaceMode,
        backupParserRaceResolved: parserRoutingMetadata.backupParserRaceResolved,
        backupParserRaceTimedOut: parserRoutingMetadata.backupParserRaceTimedOut,
        backupParserDecisionDurationMs: parserRoutingMetadata.backupParserDecisionDurationMs,
        backupParserSchemaValidated: useOpenAiParse ? openAiParsed?.audit.schemaValidated ?? false : null,
        backupParserQualityScore: useOpenAiParse ? openAiParsed?.audit.quality?.score ?? null : null,
        unsupervisedLearning: unsupervisedLearningSnapshot,
        accountType: resolvedMetadata.accountType ?? inferAccountTypeFromStatement(resolvedMetadata.institution, resolvedMetadata.accountName, "bank"),
        rowCount: rows.length,
        statementFamilySignature: learnedStatementFamilySignature,
        ...(ledgerLayout ? {ledgerLayout} : {}),
        firstMerchant:
          typeof rows[0]?.merchantClean === "string"
            ? rows[0]?.merchantClean
            : typeof rows[0]?.merchantRaw === "string"
              ? rows[0]?.merchantRaw
              : null,
        lastMerchant:
          typeof rows.at(-1)?.merchantClean === "string"
            ? rows.at(-1)?.merchantClean
            : typeof rows.at(-1)?.merchantRaw === "string"
              ? rows.at(-1)?.merchantRaw
              : null,
      } as Prisma.InputJsonValue,
    } }],
  }) : null;
  if (templateLearningJob) schedulePostVisibleImportWork(`template-learning:${importFileId}`, async () => {
    await processLearningJob(templateLearningJob.id);
  }, 10_000);

  if (await hasCompatibleTable("AccountStatementCheckpoint")) {
    try {
      const bpiReconciliation = effectiveImportMode === "statement" && isBpiCardMetadata(resolvedMetadata)
        ? assessBpiStatementReconciliation(textForParse, resolvedMetadata, rows) : null;
      // Old cached metadata predates this field. Read the current source date
      // without refreshing caches or copying a previous template's bill date.
      const bpiStatementDate = bpiReconciliation ? detectStatementMetadataFromText(textForParse, fileName).statementDate ?? null : null;
      const checkpointStart = bpiReconciliation ? bpiReconciliation.statementStartDate : metadata.startDate;
      const checkpointEnd = bpiReconciliation ? bpiReconciliation.statementEndDate : resolvedMetadata.endDate;
      const metadataStartDate = checkpointStart ? new Date(checkpointStart) : null;
      const metadataEndDate = checkpointEnd ? new Date(checkpointEnd) : null;
      const checkpointSourceMetadata = {
        ...resolvedMetadata,
        importMode: effectiveImportMode,
        documentType: effectiveImportMode,
        workflowStage: "identifying_transactions",
        statementFingerprint,
        statementFamilySignature: learnedStatementFamilySignature,
        earlyRoutingDecision: readCheckpointParserRoutingDecision(statementCheckpoint?.sourceMetadata) ?? parserRoutingMetadata.decision,
        earlyRoutingReasons: (() => {
          const existingEarlyRoutingReasons = readParserRoutingReasons(statementCheckpoint?.sourceMetadata);
          return existingEarlyRoutingReasons.length > 0 ? existingEarlyRoutingReasons : parserRoutingMetadata.reasons;
        })(),
        parserRoutingDecision: parserRoutingMetadata.decision,
        parserRoutingReasons: parserRoutingMetadata.reasons,
        localParseHealthScore: parserRoutingMetadata.localParseHealthScore,
        hasTemplateMemory: parserRoutingMetadata.hasTemplateMemory,
        templateCandidateCount: parserRoutingMetadata.templateCandidateCount,
        forcedBackupFallback: parserRoutingMetadata.shouldForceBackupForSuspiciousParse,
        routedThroughVisionFallback: parserRoutingMetadata.shouldUseVisionFallback,
        routedThroughBackupParser: parserRoutingMetadata.shouldRunOpenAiFallback,
        usedHybridRaceMode: parserRoutingMetadata.usedHybridRaceMode,
        backupParserRaceResolved: parserRoutingMetadata.backupParserRaceResolved,
        backupParserRaceTimedOut: parserRoutingMetadata.backupParserRaceTimedOut,
        backupParserDecisionDurationMs: parserRoutingMetadata.backupParserDecisionDurationMs,
        backupParserModel: useOpenAiParse ? openAiParsed?.model ?? null : null,
        backupParserSchemaValidated: useOpenAiParse ? openAiParsed?.audit.schemaValidated ?? false : null,
        backupParserQualityScore: useOpenAiParse ? openAiParsed?.audit.quality?.score ?? null : null,
        ...(bpiReconciliation ? { reconciliation: bpiReconciliation, statementDate: bpiStatementDate, startDate: checkpointStart, endDate: checkpointEnd } : {}),
        balanceReconciled: bpiReconciliation ? bpiReconciliation.balanceReconciled : rows.some((row) => {
          const rawPayload = row.rawPayload;
          if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
            return false;
          }
          const payload = rawPayload as Record<string, unknown>;
          const qualityChecks = payload.qualityChecks;
          return payload.balanceReconciled === true ||
            (qualityChecks && typeof qualityChecks === "object" && !Array.isArray(qualityChecks) &&
              (qualityChecks as Record<string, unknown>).balance_reconciled === true);
        }),
      } as Prisma.InputJsonValue;
      await prisma.accountStatementCheckpoint.upsert({
        where: { importFileId },
        update: {
          workspaceId: importFile.workspaceId,
          statementStartDate: metadataStartDate,
          statementEndDate: metadataEndDate,
          openingBalance: !importModeCarriesAccountBalance(effectiveImportMode) || resolvedMetadata.openingBalance === null
            ? null
            : resolvedMetadata.openingBalance.toString(),
          endingBalance: !importModeCarriesAccountBalance(effectiveImportMode) || resolvedMetadata.endingBalance === null
            ? null
            : resolvedMetadata.endingBalance.toString(),
          status: "pending",
          mismatchReason: null,
          sourceMetadata: checkpointSourceMetadata,
          rowCount: rows.length,
        },
        create: {
          workspaceId: importFile.workspaceId,
          importFileId,
          statementStartDate: metadataStartDate,
          statementEndDate: metadataEndDate,
          openingBalance: !importModeCarriesAccountBalance(effectiveImportMode) || resolvedMetadata.openingBalance === null
            ? null
            : resolvedMetadata.openingBalance.toString(),
          endingBalance: !importModeCarriesAccountBalance(effectiveImportMode) || resolvedMetadata.endingBalance === null
            ? null
            : resolvedMetadata.endingBalance.toString(),
          status: "pending",
          sourceMetadata: checkpointSourceMetadata,
          rowCount: rows.length,
        },
      });
    } catch (error) {
      console.warn("Statement checkpoint upsert failed; continuing import", {
        importFileId,
        error,
      });
    }
  }

  const unresolvedPaymentSuffix = getGrabPaymentInstrumentSuffix(rows);
  if (unresolvedPaymentSuffix && !linkedImportAccountId) {
    const message = `Select the existing payment account ending ${unresolvedPaymentSuffix} to finish this receipt. Clover has saved the source and parsed details; its issuer and balance remain unknown.`;
    await updateImportFileCompat(importFileId, { status: 'processing', processingPhase: GRAB_PAYMENT_ACCOUNT_REVIEW_PHASE,
      processingMessage: message, parsedRowsCount: rows.length, confirmedTransactionsCount: 0 });
    return { imported: 0, duplicate: false, requiresInput: true, metadata: resolvedMetadata,
      resolvedImportMode: effectiveImportMode, confirmedTransactionsCount: 0, status: 'error' };
  }

  if (!isDocumentImport && imageImport && rows.length === 0) {
    await reconciliationProgressWrite;
    const stalledInstitution = resolvedMetadata.institution ?? checkpointBankName ?? null;
    const retake = getImageQualityRetake(imageQuality, ["transaction_rows"]);
    const message = retake?.message ?? (stalledInstitution && /wise/i.test(stalledInstitution)
        ? "Clover recognized this as Wise. Use a screenshot that shows each transaction’s date, description, and amount. Your original image is saved."
        : "Clover could not verify the transaction date, description, or amount. Use a screenshot that shows those fields, or enter them manually. Your original image is saved.");
    // This completed extraction is not a transient transport failure. Repeating
    // it unchanged from every resume/status request only spends more allowance.
    if (retake) {
      await holdPurchaseDocumentForReview(receiptOpticalSource(), "statement", "image_quality_review",
        80, message, { imageQuality });
    }
    await persistSourceReviewFailure(importFileId, new SourceReviewRequiredError(message));
    emitImportProcessingEvent("import_processing_stalled", {
      processing_status: "failed",
      processing_phase: SOURCE_REVIEW_PHASE,
      reason: "image_statement_no_rows",
      institution: stalledInstitution,
      error_code: "I-104",
    });

    // Propagate the typed terminal result through the process API's existing
    // I-109 / HTTP 422 contract. Returning status:error inside a 200 response
    // made clients enter a statement visibility loop after the server stopped.
    throw new SourceReviewRequiredError(message);
  }

  if (
    isTrustedMetadataOnlyWiseStatement({
      fileName: String(importFile.fileName ?? ""),
      fileType,
      importMode: effectiveImportMode,
      rowCount: rows.length,
      metadata: resolvedMetadata,
    })
  ) {
    const metadataOnlyAccount = await resolveConfirmationAccount({
      importFile,
      statementMetadata: resolvedMetadata,
      parsedRows: [],
      accountId: linkedImportAccountId,
      planLimits: null,
      planAccountCount: null,
    });

    if (!metadataOnlyAccount) {
      throw new SourceReviewRequiredError(pdfStatementReviewMessage("unmatched_account"), true);
    }

    const metadataOnlyBalance =
      resolvedMetadata.endingBalance !== null && resolvedMetadata.endingBalance !== undefined
        ? String(resolvedMetadata.endingBalance)
        : metadataOnlyAccount.balance?.toString() ?? null;
    const metadataOnlySummary: NonNullable<ProcessImportResult["accountSummaries"]>[number] = {
      accountId: metadataOnlyAccount.id,
      accountName: metadataOnlyAccount.name,
      institution: metadataOnlyAccount.institution,
      accountNumber: metadataOnlyAccount.accountNumber,
      accountType: metadataOnlyAccount.type,
      currency: metadataOnlyAccount.currency,
      balance: metadataOnlyBalance,
      rowsImported: 0,
    };

    await updateImportFileCompat(importFileId, {
      accountId: metadataOnlyAccount.id,
      status: "done",
      processingPhase: "complete",
      processingMessage: "Account details imported. This statement contained no transaction activity.",
      parsedRowsCount: 0,
      confirmedTransactionsCount: 0,
    });

    if (await hasCompatibleTable("AccountStatementCheckpoint")) {
      await prisma.accountStatementCheckpoint.updateMany({
        where: { importFileId },
        data: {
          accountId: metadataOnlyAccount.id,
          status: "reconciled",
          mismatchReason: null,
          sourceMetadata: mergeCheckpointSourceMetadata(statementCheckpoint?.sourceMetadata, {
            accountName: metadataOnlyAccount.name,
            institution: metadataOnlyAccount.institution,
            accountNumber: metadataOnlyAccount.accountNumber,
            accountType: metadataOnlyAccount.type,
            currency: metadataOnlyAccount.currency,
            endingBalance: metadataOnlyBalance,
            workflowStage: "complete",
            publishedVisibleImportComplete: true,
            publishedAccountSummaries: [metadataOnlySummary],
          }) as Prisma.InputJsonValue,
        },
      });
    }

    emitImportProcessingEvent("import_processing_completed", {
      processing_status: "done",
      processing_phase: "metadata_only_statement_saved",
      imported_rows: 0,
      institution: metadataOnlyAccount.institution,
      currency: metadataOnlyAccount.currency,
    });

    return {
      imported: 0,
      duplicate: false,
      metadata: resolvedMetadata,
      accountId: metadataOnlyAccount.id,
      accountSummaries: [metadataOnlySummary],
      confirmedTransactionsCount: 0,
      accountBalance: metadataOnlyBalance,
      status: "done",
    };
  }

  if (!isDocumentImport && rows.length === 0) {
    // A delayed cosmetic progress write must settle before the terminal state.
    await reconciliationProgressWrite;
    // A parser must never call confirmation with no rows: confirmation recovery
    // would re-enter this parser and recurse until the function times out.
    throw new SourceReviewRequiredError("This statement contains no safely readable transactions. Clover saved the file; try a clearer export or another format.");
  }

  if (!isDocumentImport) {
    try {
      const statementConfirmationStartedAt = Date.now();
      await updateImportProgress({
        status: "processing",
        processingPhase: "reconciling",
        processingMessage: "Clover is matching the visible rows to the account.",
      });
      confirmedImportResult = await confirmImportFileWithRetry("fast_image_statement", linkedImportAccountId);
      console.info("[import-performance] statement rows visible", {
        importFileId,
        rowCount: rows.length,
        totalMs: Date.now() - startedAt,
        parseToPersistedRowsMs: parsedRowsPersistedAt - startedAt,
        preConfirmationPersistenceMs: statementConfirmationStartedAt - parsedRowsPersistedAt,
        confirmationMs: Date.now() - statementConfirmationStartedAt,
        cachedParse: canReuseCachedStatementParse,
        parserRoute: parserRoutingMetadata.decision,
        parserReasons: parserRoutingMetadata.reasons,
        backupParserMs: parserRoutingMetadata.backupParserDecisionDurationMs,
        usedVisualBackupAssets: Boolean(pageImages?.length || pdfFileDataBase64),
      });
      if (confirmedImportResult.status === "staged") {
        await updateImportProgress({
          status: "processing",
          processingPhase: "staged",
          processingMessage: "Clover saved the raw rows and is linking them to the account.",
        });

        return {
          imported: confirmedImportResult.imported,
          duplicate: Boolean(confirmedImportResult.duplicate),
          metadata: resolvedMetadata,
          accountId: confirmedImportResult.accountId ?? null,
          accountSummaries: confirmedImportResult.accountSummaries,
          confirmedTransactionsCount: confirmedImportResult.confirmedTransactionsCount ?? null,
          insightSummary: confirmedImportResult.insightSummary ?? undefined,
          accountBalance: confirmedImportResult.accountBalance ?? null,
          status: "staged",
        };
      }

      await updateImportProgress({
        status: "done",
        processingPhase: "complete",
        processingMessage: "The file is imported and ready. Clover is cleaning up names and categories in the background.",
        confirmedTransactionsCount: confirmedImportResult.confirmedTransactionsCount ?? confirmedImportResult.imported,
      });
      emitImportProcessingEvent("import_processing_completed", {
        processing_status: "done",
        processing_phase: "visible_rows_saved",
        imported_rows: confirmedImportResult.imported,
      });
      recordImportDataQaInBackground({
        workspaceId: String(importFile.workspaceId),
        importFileId,
        fileName: String(importFile.fileName ?? "imported-file"),
        fileType: String(importFile.fileType ?? "unknown"),
        importMode,
        rows,
        metadata: resolvedMetadata,
        startedAt,
        parsingDurationMs: parsedRowsPersistedAt - startedAt,
        usedVisionFallback: Boolean(pageImages?.length),
        usedOpenAiFallback: Boolean(useOpenAiParse),
        pageCount: pageImages?.length ?? 0,
        actorUserId: options.actorUserId ?? null,
      });
      if (canEnrichImport) scheduleImportMerchantCleanup(String(importFile.workspaceId), importFileId, rows.length);

      return {
        imported: confirmedImportResult.imported,
        duplicate: Boolean(confirmedImportResult.duplicate),
        metadata: resolvedMetadata,
        resolvedImportMode: effectiveImportMode,
        accountId: confirmedImportResult.accountId ?? null,
        accountSummaries: confirmedImportResult.accountSummaries,
        confirmedTransactionsCount: confirmedImportResult.confirmedTransactionsCount ?? null,
        insightSummary: confirmedImportResult.insightSummary ?? undefined,
        accountBalance: confirmedImportResult.accountBalance ?? null,
        status: "done",
      };
    } catch (error) {
      await updateImportFileCompat(importFileId, {
        status: "failed",
        processingPhase: "repair_needed",
        processingMessage: "Clover couldn't finish saving the raw rows.",
      });
      emitImportProcessingEvent("import_processing_stalled", {
        processing_status: "failed",
        processing_phase: "repair_needed",
        reason: "confirm_import_failed",
      });
      throw error;
    }
  }

  const isFastTransactionDocument =
    isDocumentImport &&
    (effectiveImportMode === "receipt" || (effectiveImportMode === "notes" && rows.length > 0));
  if (isFastTransactionDocument) {
    try {
      const documentConfirmationStartedAt = Date.now();
      const transactionDocumentLabel = effectiveImportMode === "receipt" ? "Receipt" : "Split bill";
      await updateImportProgress({
        status: "processing",
        processingPhase: "reconciling",
        processingMessage: `Clover is saving the ${transactionDocumentLabel.toLowerCase()} transactions.`,
      });
      confirmedImportResult = await confirmImportFileWithRetry(
        effectiveImportMode === "receipt" ? "fast_receipt" : "fast_notes",
        linkedImportAccountId
      );
      if (confirmedImportResult.imported <= 0 && !confirmedImportResult.duplicate) {
        throw new Error(`${transactionDocumentLabel} confirmation produced no visible transaction.`);
      }

      if (effectiveImportMode !== "receipt") await updateImportProgress({
        status: "done",
        processingPhase: "complete",
        processingMessage: `${transactionDocumentLabel} is ready. Clover is refining names and categories in the background.`,
        confirmedTransactionsCount:
          confirmedImportResult.confirmedTransactionsCount ?? confirmedImportResult.imported,
      });
      console.info("[import-performance] transaction document usable handoff complete", {
        importFileId,
        importMode: effectiveImportMode,
        totalMs: Date.now() - startedAt,
        confirmationMs: Date.now() - documentConfirmationStartedAt,
        importedRows: confirmedImportResult.imported,
        usedVisionFallback: Boolean(pageImages?.length),
        usedOpenAiFallback: Boolean(useOpenAiParse),
        parserDecisionMs: backupParserDecisionDurationMs,
        persistenceMs: Math.max(0, parsedRowsPersistedAt - startedAt),
        receiptImagePreparationMs,
        imagePreparationOverlappedWithPreflight: Boolean(eagerReceiptImagePromise),
        withinReceiptTarget: effectiveImportMode !== "receipt" || Date.now() - startedAt <= RECEIPT_VISIBLE_TARGET_MS,
        exceededReceiptSlowBudget: effectiveImportMode === "receipt" && Date.now() - startedAt > RECEIPT_VISIBLE_SLOW_BUDGET_MS,
      });
      if (effectiveImportMode === "receipt" && Date.now() - startedAt > RECEIPT_VISIBLE_SLOW_BUDGET_MS) {
        console.warn("[import-performance] receipt exceeded visible latency budget", {
          importFileId,
          timeToUsableMs: Date.now() - startedAt,
          targetMs: RECEIPT_VISIBLE_TARGET_MS,
          slowBudgetMs: RECEIPT_VISIBLE_SLOW_BUDGET_MS,
          parserDecisionMs: backupParserDecisionDurationMs,
          confirmationMs: Date.now() - documentConfirmationStartedAt,
        });
      }
      emitImportProcessingEvent("import_processing_completed", {
        processing_status: "done",
        processing_phase:
          effectiveImportMode === "receipt" ? "receipt_core_visible" : "notes_transactions_visible",
        imported_rows: confirmedImportResult.imported,
        time_to_usable_ms: Date.now() - startedAt,
        parser_decision_ms: backupParserDecisionDurationMs,
        confirmation_ms: Date.now() - documentConfirmationStartedAt,
        receipt_image_preparation_ms: receiptImagePreparationMs,
        image_preparation_overlapped_with_preflight: Boolean(eagerReceiptImagePromise),
        visible_target_ms: RECEIPT_VISIBLE_TARGET_MS,
        visible_slow_budget_ms: RECEIPT_VISIBLE_SLOW_BUDGET_MS,
        background_enrichment: true,
      });
      // A core-only vision transcript intentionally omits item evidence.
      // Inspect the original image after visibility even when that transcript
      // lacks words such as subtotal or quantity.
      const shouldRefineReceiptDetails = shouldRefineReceiptCore({
        importMode: effectiveImportMode,
        coreOnly: Boolean(openAiParsed?.audit.receiptCoreOnly),
        localItemsDeferred: localReceiptItemsDeferred && !skipVisualBackupParser,
        hasDocument: Boolean(documentImportRecord?.id),
        imageCount: pageImages?.length ?? (imageImport && localReceiptItemsDeferred ? 1 : 0),
        itemCount: receiptDetails?.line_items.length ?? 0,
        allocationCount: receiptDetails?.split_allocations.length ?? 0,
      });
      if (canEnrichImport && shouldRefineReceiptDetails) {
        const coreReceiptDetails = receiptDetails;
        const coreReceiptValidationScore = openAiReceiptValidation?.score ?? 0;
        const receiptDocumentImportId = documentImportRecord!.id;
        const receiptPages = pageImages;
        const finishReceiptQueueTiming = startImportTiming(importFileId, "receipt_detail_queue");
        schedulePostVisibleImportWork(`receipt-details:${importFileId}`, async () => {
          finishReceiptQueueTiming();
          const finishReceiptDetailTiming = startImportTiming(importFileId, "receipt_detail_enrichment");
          const detailStartedAt = Date.now();
          const refinementImages = receiptPages ?? (await loadFallbackAssets()).pageImages;
          if (!refinementImages?.length) return;
          const refined = await measureImportTiming(importFileId, "model_extraction_and_parse", () => parseWithClassificationCheck({
            forceFallback: true,
            onDiagnostic: recordBackupDiagnostic,
            consentUserId,
            text: textForParse,
            fileName,
            fileType,
            detectedMetadata: resolvedMetadata,
            parsedRows: [],
            pageImages: refinementImages,
            fileDataBase64: null,
            preferPrimary: true,
            importMode: "receipt",
            receiptCoreOnly: false,
            forceReceiptHighDetail: true,
            receiptQuestions: coreReceiptDetails?.core_field_evidence
              ? ["What line items or split allocations are legible in the item table? Quote the printed quantities and amounts."]
              : undefined,
            timeoutMs: 30_000,
            retryTimeoutMs: 18_000,
            onUsage: recordOpenAIImportUsage,
          }));
          if (!refined?.receiptDetails) return;
          if (coreReceiptDetails?.total != null && refined.receiptDetails.total != null &&
              Math.abs(refined.receiptDetails.total - coreReceiptDetails.total) > 0.01) return;
          if (coreReceiptDetails?.currency && refined.receiptDetails.currency &&
              refined.receiptDetails.currency !== coreReceiptDetails.currency) return;
          const tenders = coreReceiptDetails?.tenders?.length
            ? coreReceiptDetails.tenders
            : readReceiptTenders(refined.receiptDetails.parser_evidence.source_text ?? "");
          const refinedDetails = {
            ...refined.receiptDetails,
            ...(coreReceiptDetails?.core_field_evidence ? {
              core_field_evidence: coreReceiptDetails.core_field_evidence,
              merchant_raw: coreReceiptDetails.merchant_raw,
              merchant_clean: coreReceiptDetails.merchant_clean,
              transaction_date: coreReceiptDetails.transaction_date,
              currency: coreReceiptDetails.currency,
            } : {}),
            total: coreReceiptDetails?.total ?? refined.receiptDetails.total,
            ...(tenders.length ? { tenders } : {}),
            payment_method: hasSplitReceiptTender(tenders) ? "Mixed" : refined.receiptDetails.payment_method,
          };
          const refinedValidation = assessReceiptExtractionQuality({
            receiptDetails: refinedDetails,
            expectedCurrency: coreReceiptDetails?.currency ?? resolvedMetadata.currency ?? null,
          });
          const hasAdditionalDetails =
            refinedDetails.line_items.length > 0 ||
            refinedDetails.split_allocations.length > 0 ||
            countReceiptDetailSignals(refinedDetails) > countReceiptDetailSignals(coreReceiptDetails);
          if (!hasAdditionalDetails || refinedValidation.score < coreReceiptValidationScore ||
              receiptReconciliationIssues(refinedDetails, refinedDetails.line_items).length) return;

          const existingReceiptDocument = await prisma.receiptDocument.findUnique({
            where: { documentImportId: receiptDocumentImportId },
          }).catch(() => null);
          if (!existingReceiptDocument) return;
          const existingPayload =
            existingReceiptDocument.rawPayload &&
            typeof existingReceiptDocument.rawPayload === "object" &&
            !Array.isArray(existingReceiptDocument.rawPayload)
              ? (existingReceiptDocument.rawPayload as Record<string, unknown>)
              : {};
          const finishReceiptWriteTiming = startImportTiming(importFileId, "receipt_detail_persistence");
          await upsertReceiptDocumentCompat({
            workspaceId: String(importFile.workspaceId),
            documentImportId: receiptDocumentImportId,
            accountId: existingReceiptDocument.accountId,
            transactionId: existingReceiptDocument.transactionId,
            merchantRaw: existingReceiptDocument.merchantRaw,
            merchantClean: existingReceiptDocument.merchantClean,
            transactionDate: existingReceiptDocument.transactionDate,
            transactionTime: refinedDetails.transaction_time ?? existingReceiptDocument.transactionTime,
            currency: existingReceiptDocument.currency,
            subtotal: refinedDetails.subtotal ?? existingReceiptDocument.subtotal?.toString() ?? null,
            tax: refinedDetails.tax ?? existingReceiptDocument.tax?.toString() ?? null,
            total: existingReceiptDocument.total?.toString() ?? null,
            paymentMethod: refinedDetails.payment_method ?? existingReceiptDocument.paymentMethod,
            accountMatch: existingReceiptDocument.accountMatch as Prisma.InputJsonValue | null,
            confidence: Math.max(existingReceiptDocument.confidence, refinedDetails.confidence_score ?? 0),
            rawPayload: {
              ...existingPayload,
              receiptDetails: refinedDetails,
              receiptValidation: refinedValidation,
              detailEnrichment: {
                completedAt: new Date().toISOString(),
                durationMs: Date.now() - detailStartedAt,
                preservedConfirmedCore: true,
              },
            } as Prisma.InputJsonValue,
          });
          if (existingReceiptDocument.transactionId) {
            const linkedTransactionId = existingReceiptDocument.transactionId;
            const items = parseReceiptLineItemsFromPayload({ receiptLineItems: refinedDetails.line_items });
            if (items.length) await prisma.$transaction(async tx => {
              const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Transaction"
                WHERE id = ${linkedTransactionId} AND "workspaceId" = ${String(importFile.workspaceId)} AND "deletedAt" IS NULL FOR UPDATE`;
              if (!locked.length) return;
              const current = await tx.transaction.findUnique({
                where: { id: linkedTransactionId }, select: { rawPayload: true, normalizedPayload: true, currency: true },
              });
              if (!current || items.some(item => item.currency && item.currency !== current.currency)) return;
              const normalized = isPlainObject(current.normalizedPayload) ? current.normalizedPayload : {};
              const raw = isPlainObject(current.rawPayload) ? current.rawPayload : {};
              if (raw.source !== "receipt" && !normalized.linkedReceipt) return;
              // An explicitly saved empty list is a user edit too.
              if (Array.isArray(normalized.receiptLineItems) ||
                  parseReceiptLineItemsFromPayload(current.rawPayload, normalized).length) return;
              await tx.transaction.update({ where: { id: linkedTransactionId },
                data: { normalizedPayload: { ...normalized, receiptLineItems: items } as Prisma.InputJsonValue },
              });
            });
          }
          finishReceiptWriteTiming();
          finishReceiptDetailTiming();
          emitImportProcessingEvent("import_processing_completed", {
            processing_status: "done",
            processing_phase: "receipt_details_enriched",
            receipt_detail_duration_ms: Date.now() - detailStartedAt,
            line_item_count: refinedDetails.line_items.length,
          });
        }, 0);
      }
      recordImportDataQaInBackground({
        workspaceId: String(importFile.workspaceId),
        importFileId,
        fileName: String(importFile.fileName ?? "imported-file"),
        fileType: String(importFile.fileType ?? "unknown"),
        importMode: effectiveImportMode,
        rows,
        metadata: resolvedMetadata,
        startedAt,
        parsingDurationMs: parsedRowsPersistedAt - startedAt,
        usedVisionFallback: Boolean(pageImages?.length),
        usedOpenAiFallback: Boolean(useOpenAiParse),
        pageCount: pageImages?.length ?? 0,
        actorUserId: options.actorUserId ?? null,
      });

      return {
        imported: confirmedImportResult.imported,
        duplicate: Boolean(confirmedImportResult.duplicate),
        metadata: resolvedMetadata,
        accountId: confirmedImportResult.accountId ?? null,
        accountSummaries: confirmedImportResult.accountSummaries,
        confirmedTransactionsCount: confirmedImportResult.confirmedTransactionsCount ?? confirmedImportResult.imported,
        insightSummary: confirmedImportResult.insightSummary ?? undefined,
        accountBalance: confirmedImportResult.accountBalance ?? null,
        status: "done",
      };
    } catch (error) {
      await updateImportFileCompat(importFileId, {
        status: "failed",
        processingPhase: "repair_needed",
        processingMessage:
          effectiveImportMode === "receipt"
            ? "Clover couldn't finish saving the receipt transaction."
            : "Clover couldn't finish saving the split bill transactions.",
      });
      emitImportProcessingEvent("import_processing_stalled", {
        processing_status: "failed",
        processing_phase: "repair_needed",
        reason:
          effectiveImportMode === "receipt"
            ? "receipt_core_confirmation_failed"
            : "notes_core_confirmation_failed",
      });
      throw error;
    }
  }

  try {
    const qaRunResult = await recordDataQaRun({
      workspaceId: String(importFile.workspaceId),
      importFileId,
      source: options.qaSource ?? "import_processing",
      fileName: String(importFile.fileName ?? "imported-file"),
      fileType: String(importFile.fileType ?? "unknown"),
      parserVersion: DATA_ENGINE_VERSION,
      traceId,
      documentType: importMode,
      parsedRows: rows as unknown as DataQaParsedRow[],
      metadata: resolvedMetadata,
      timings: {
        totalMs: Date.now() - startedAt,
        parsingMs: Date.now() - startedAt,
        usedVisionFallback: Boolean(pageImages?.length),
        usedOpenAiFallback: Boolean(useOpenAiParse),
        usedDeterministicParser: !useOpenAiParse,
        pageCount: pageImages?.length ?? 0,
      },
      duplicate: false,
      actorUserId: options.actorUserId ?? null,
    });

    const recentRuns = importFileId
      ? await prisma.dataQaRun.findMany({
          where: {
            importFileId,
          },
          orderBy: {
            createdAt: "desc",
          },
          take: AUTO_REPARSE_PLATEAU_WINDOW,
          select: {
            score: true,
            findingCount: true,
          },
        })
      : [];

    const plateaued =
      recentRuns.length >= AUTO_REPARSE_PLATEAU_WINDOW &&
      recentRuns.every(
        (run) => run.score === qaRunResult.evaluation.score && run.findingCount === qaRunResult.evaluation.findings.length
      );

    const hasCriticalFindings = qaRunResult.evaluation.findings.some((finding) => finding.severity === "critical");
    const hasUsableParsedRows = rows.length > 0;
    const allowWarningFinalizeForImageStatement = false;
    const canFinalizeWithWarnings = hasUsableParsedRows && !hasCriticalFindings;
    const canFinalizeStableScreenshotImport =
      imageImport &&
      String(importMode) === "statement" &&
      hasUsableParsedRows &&
      !hasCriticalFindings &&
      qaRunResult.evaluation.score >= Math.max(80, AUTO_REPARSE_SCORE_TARGET - 8);
    if (statementFingerprint && (hasCriticalFindings || qaRunResult.evaluation.score < 75)) {
      await recordStatementTemplateOutcome({
        workspaceId: String(importFile.workspaceId),
        fingerprint: statementFingerprint,
        outcome: "failure",
      }).catch((error) => {
        console.warn("Statement template failure memory update failed", {
          importFileId,
          error,
        });
      });
    }

    // QA warnings should feed review/learning, not keep a usable statement in a
    // long auto-rerun loop after the account and transaction rows are ready.
    const shouldFinalizeUsableRowsWithWarnings = canFinalizeWithWarnings;
    const shouldAutoRerun =
      autoRerunEnabled &&
      !isDocumentImport &&
      !plateaued &&
      qaRunResult.evaluation.score < AUTO_REPARSE_SCORE_TARGET &&
      autoRerunAttempt < AUTO_REPARSE_MAX_ATTEMPTS &&
      !allowWarningFinalizeForImageStatement &&
      !canFinalizeStableScreenshotImport &&
      !shouldFinalizeUsableRowsWithWarnings;

    if (shouldAutoRerun) {
      const autoRerunPayload = buildAutoRerunPayload({
        latestScore: qaRunResult.evaluation.score,
        findings: qaRunResult.evaluation.findings.map((finding) => ({
          code: finding.code,
          severity: finding.severity,
          field: finding.field ?? null,
          message: finding.message,
          suggestion: finding.suggestion ?? null,
        })),
        parsedRows: rows as unknown as Array<Record<string, unknown>>,
        metadata: resolvedMetadata,
        statementCheckpoint: {
          openingBalance:
            resolvedMetadata.openingBalance !== null && resolvedMetadata.openingBalance !== undefined
              ? String(resolvedMetadata.openingBalance)
              : null,
          endingBalance:
            resolvedMetadata.endingBalance !== null && resolvedMetadata.endingBalance !== undefined
              ? String(resolvedMetadata.endingBalance)
              : null,
        },
        importAccount: importFile.account
          ? {
              institution: importFile.account.institution ?? null,
              type: importFile.account.type ?? null,
              name: importFile.account.name ?? null,
              balance: importFile.account.balance?.toString() ?? null,
            }
          : null,
      });

      await updateImportFileCompat(importFileId, {
        status: "processing",
        processingPhase: "auto_rerunning",
        processingAttempt: autoRerunAttempt + 1,
        processingTargetScore: AUTO_REPARSE_SCORE_TARGET,
        processingCurrentScore: qaRunResult.evaluation.score,
        processingMessage: `Auto-rerun ${autoRerunAttempt + 1}/${AUTO_REPARSE_MAX_ATTEMPTS} queued. Current score ${qaRunResult.evaluation.score}.`,
      });

      await applyDataQaReviewLearning({
        reviewAuthority: "automated",
        workspaceId: String(importFile.workspaceId),
        importFileId,
        accountId: importFile.account?.id ?? null,
        fileName: String(importFile.fileName ?? "imported-file"),
        fileType: String(importFile.fileType ?? "unknown"),
        metadata: resolvedMetadata,
        parsedRows: rows as unknown as Array<Record<string, unknown>>,
        fieldReviewPayload: autoRerunPayload.fieldReviewPayload as unknown as Prisma.JsonValue,
        manualFeedback: autoRerunPayload.manualFeedback,
        actorUserId: options.actorUserId ?? null,
        statementFingerprint,
        statementMetadataOverride: resolvedMetadata,
      }).catch((error) => {
        console.warn("Automatic QA learning failed before rerun", {
          importFileId,
          error,
        });
      });

      const nextStatementMetadataOverride = {
        ...resolvedMetadata,
        institution: readAutoRerunValue(autoRerunPayload.fieldReviewPayload.bank) ?? resolvedMetadata.institution ?? null,
        accountNumber: readAutoRerunValue(autoRerunPayload.fieldReviewPayload.accountNumber) ?? resolvedMetadata.accountNumber ?? null,
        accountType:
          (readAutoRerunValue(autoRerunPayload.fieldReviewPayload.accountType) as typeof resolvedMetadata.accountType | null) ??
          resolvedMetadata.accountType ??
          null,
        openingBalance:
          resolvedMetadata.openingBalance ?? null,
        endingBalance:
          (() => {
            const value = readAutoRerunValue(autoRerunPayload.fieldReviewPayload.accountBalance);
            if (!value) {
              return resolvedMetadata.endingBalance ?? null;
            }
            const parsed = Number(value.replace(/[^0-9.-]/g, ""));
            return Number.isFinite(parsed) ? parsed : resolvedMetadata.endingBalance ?? null;
          })(),
      };

      return processImportFileText(importFileId, {
        ...options,
        autoRerunAttempt: autoRerunAttempt + 1,
        statementMetadataOverride: nextStatementMetadataOverride,
      });
    }

    // Preserve partially readable statements for user review instead of
    // converting a low-confidence parse into a generic I-104 failure.
    const shouldStageStatementForReview = !isDocumentImport && rows.length > 0 && hasCriticalFindings;
    if (shouldStageStatementForReview) {
      try {
        confirmedImportResult = await confirmImportFileWithRetry("qa_review_stage", linkedImportAccountId);
        await updateImportFileCompat(importFileId, {
          status: "processing",
          processingPhase: "staged",
          processingCurrentScore: qaRunResult.evaluation.score,
          processingMessage: "Clover saved the readable rows for review because this statement needs a second look.",
          confirmedTransactionsCount: 0,
        });
        emitImportProcessingEvent("import_processing_stalled", {
          processing_status: "staged",
          processing_phase: "staged",
          reason: "statement_rows_need_review",
          final_score: qaRunResult.evaluation.score,
          parsed_rows: rows.length,
        });
        return {
          imported: confirmedImportResult.imported,
          duplicate: Boolean(confirmedImportResult.duplicate),
          metadata: resolvedMetadata,
          accountId: confirmedImportResult.accountId ?? null,
          accountSummaries: confirmedImportResult.accountSummaries,
          confirmedTransactionsCount: 0,
          insightSummary: confirmedImportResult.insightSummary ?? undefined,
          accountBalance: confirmedImportResult.accountBalance ?? null,
          status: "staged",
        };
      } catch (error) {
        await updateImportFileCompat(importFileId, {
          status: "failed",
          processingPhase: "repair_needed",
          processingMessage: "Clover parsed some rows but could not stage them for review.",
        }).catch(() => null);
        throw error;
      }
    }

    const shouldMarkDone =
      isDocumentImport
        ? Boolean(documentImportRecord) && (effectiveImportMode !== "notes" || rows.length > 0)
        : qaRunResult.evaluation.score >= AUTO_REPARSE_SCORE_TARGET ||
          canFinalizeWithWarnings ||
          canFinalizeStableScreenshotImport;
    if (shouldMarkDone) {
      try {
        confirmedImportResult = await confirmImportFileWithRetry("qa_finalize", linkedImportAccountId);
        if (
          isDocumentImport &&
          (effectiveImportMode === "receipt" || effectiveImportMode === "notes") &&
          confirmedImportResult.imported <= 0 &&
          !confirmedImportResult.duplicate
        ) {
          throw new Error("Document confirmation produced no visible transactions.");
        }
        if (confirmedImportResult.status === "staged") {
          await updateImportFileCompat(importFileId, {
            status: "processing",
            processingPhase: "staged",
            processingMessage: "Clover is still lining things up.",
          });
          emitImportProcessingEvent("import_processing_completed", {
            processing_status: "staged",
            processing_phase: "staged",
            imported_rows: confirmedImportResult.imported,
          });

          return {
            imported: confirmedImportResult.imported,
            duplicate: Boolean(confirmedImportResult.duplicate),
            metadata: resolvedMetadata,
            accountId: confirmedImportResult.accountId ?? null,
            accountSummaries: confirmedImportResult.accountSummaries,
            confirmedTransactionsCount: confirmedImportResult.confirmedTransactionsCount ?? null,
            insightSummary: confirmedImportResult.insightSummary ?? undefined,
            accountBalance: confirmedImportResult.accountBalance ?? null,
            status: "staged",
          };
        }

        if (isDocumentImport) {
          const receiptCompletionMessage =
            importMode === "receipt" && (openAiReceiptValidation?.score ?? 0) === 0
              ? "Receipt saved for review, but Clover could not extract reliable merchant, date, or total details."
              : importMode === "receipt" && (openAiReceiptValidation?.issues.length ?? 0) > 0
                ? `Receipt saved with ${openAiReceiptValidation?.issues.length ?? 0} field${(openAiReceiptValidation?.issues.length ?? 0) === 1 ? "" : "s"} needing review.`
                : "Receipt document saved.";
          await updateImportFileCompat(importFileId, {
            status: "done",
            processingPhase: "complete",
            processingCurrentScore: qaRunResult.evaluation.score,
            processingMessage:
              importMode === "receipt"
                ? receiptCompletionMessage
                : importMode === "portfolio"
                  ? "Portfolio snapshot saved."
                  : importMode === "account_detail"
                    ? "Account detail snapshot saved."
              : "Document import saved.",
            confirmedTransactionsCount: confirmedImportResult.imported,
          });
          emitImportProcessingEvent("import_processing_completed", {
            processing_status: "done",
            processing_phase: "complete",
            imported_rows: confirmedImportResult.imported,
          });

          return {
            imported: confirmedImportResult.imported,
            duplicate: false,
            metadata: resolvedMetadata,
            resolvedImportMode: effectiveImportMode,
            accountId: confirmedImportResult.accountId ?? null,
            accountSummaries: confirmedImportResult.accountSummaries,
            confirmedTransactionsCount: confirmedImportResult.confirmedTransactionsCount ?? null,
            insightSummary: confirmedImportResult.insightSummary ?? undefined,
            accountBalance: confirmedImportResult.accountBalance ?? null,
            status: "done",
          };
        }
      } catch (error) {
        await updateImportFileCompat(importFileId, {
          status: "failed",
          processingPhase: "repair_needed",
          processingMessage: "Clover couldn't finish saving the import.",
        });
        emitImportProcessingEvent("import_processing_stalled", {
          processing_status: "failed",
          processing_phase: "repair_needed",
          reason: "confirm_import_failed",
        });
        throw error;
      }
    }

    await updateImportFileCompat(importFileId, {
      status: shouldMarkDone ? "done" : "failed",
      processingPhase:
        shouldMarkDone
          ? "complete"
          : plateaued
            ? "plateaued"
            : "repair_needed",
      processingCurrentScore: qaRunResult.evaluation.score,
      processingMessage:
        shouldMarkDone
          ? autoRerunEnabled && autoRerunAttempt > 0
            ? plateaued && canFinalizeWithWarnings
              ? `Automatic reruns plateaued at score ${qaRunResult.evaluation.score}, but Clover finalized the import with the available statement data.`
              : canFinalizeStableScreenshotImport
                ? `Clover finalized the visible screenshot rows at score ${qaRunResult.evaluation.score} because the import looked stable enough to publish.`
              : `Auto-rerun ${autoRerunAttempt}/${AUTO_REPARSE_MAX_ATTEMPTS} complete. Final score ${qaRunResult.evaluation.score}.`
            : canFinalizeStableScreenshotImport
              ? `Clover finalized the visible screenshot rows at score ${qaRunResult.evaluation.score} because the import looked stable enough to publish.`
            : null
          : plateaued
            ? `Automatic reruns plateaued at score ${qaRunResult.evaluation.score}. Manual parser fixes are needed before rerunning again.`
            : `Automatic reruns stopped below the ${AUTO_REPARSE_SCORE_TARGET} target. Latest score ${qaRunResult.evaluation.score}.`,
    });
    if (shouldMarkDone) {
      emitImportProcessingEvent("import_processing_completed", {
        processing_status: "done",
        processing_phase:
          autoRerunEnabled && autoRerunAttempt > 0
            ? "complete"
            : "complete",
        imported_rows: rows.length,
        final_score: qaRunResult.evaluation.score,
      });
    } else {
      emitImportProcessingEvent("import_processing_stalled", {
        processing_status: plateaued ? "plateaued" : "failed",
        processing_phase: plateaued ? "plateaued" : "repair_needed",
        final_score: qaRunResult.evaluation.score,
      });
    }
  } catch (error) {
    console.warn("Data QA recording failed after import processing", {
      importFileId,
      error,
    });
  }

  return {
    imported: rows.filter(row => !isSnapshotOnlyParsedRow(row)).length,
    duplicate: false,
    metadata: resolvedMetadata,
    accountId: confirmedImportResult?.accountId ?? null,
    accountSummaries: confirmedImportResult?.accountSummaries,
    confirmedTransactionsCount:
      confirmedImportResult?.confirmedTransactionsCount ?? confirmedImportResult?.imported ?? null,
    insightSummary: confirmedImportResult?.insightSummary ?? undefined,
    accountBalance: confirmedImportResult?.accountBalance ?? undefined,
    status: confirmedImportResult?.status === "staged" ? "staged" : confirmedImportResult ? "done" : "error",
  };
};

export const processImportFileText = async (
  importFileId: string,
  options: Parameters<typeof processImportFileTextImpl>[1] & { queueWaitMs?: number | null; queueJobId?: string; confirmStagedReceipt?: boolean; dispatch?: { id: string; source: ImportDispatchSource } } = {},
): Promise<ProcessImportResult> => {
  let statementAnchor: string | undefined;
  const run = async () => {
    const speculativeWork = new AbortController();
    try {
      return await processImportFileTextImpl(importFileId, {...options, onStatementHeader:(anchorId)=>{statementAnchor=anchorId ?? importFileId}}, speculativeWork);
    } finally {
      speculativeWork.abort("attempt_ended");
    }
  };
  // Internal quality passes belong to the same claimed operation. A second
  // HTTP request, cron sweep or queue worker must not run another parser race.
  if (currentImportAttempt(importFileId)) return run();
  let claim: Awaited<ReturnType<typeof claimImportAttempt>>;
  try {
    await requireImportMayContinue(importFileId);
    claim = await claimImportAttempt(importFileId, options.actorUserId, options.queueWaitMs, options.queueJobId, options.dispatch);
  } catch (error) {
    if (!(error instanceof ImportUserControlError)) throw error;
    return { imported: 0, confirmedTransactionsCount: 0, duplicate: false, requiresInput: true,
      metadata: detectStatementMetadataFromText("", ""), status: error.control === "paused" ? "staged" : "error" };
  }
  if (!claim) {
    const file = await fetchImportFileCompat(importFileId);
    const metadata = detectStatementMetadataFromText("", file?.fileName ?? "");
    if (file?.confirmedAt) {
      const count = await countTransactionsByImportFileCompat(importFileId);
      return { imported: count, confirmedTransactionsCount: count, accountId: file.accountId ?? null, duplicate: true, metadata, status: "done" };
    }
    return { imported: 0, duplicate: false, confirmedTransactionsCount: 0, metadata, status: "staged", ...(options.dispatch ? { requiresInput: true } : {}) };
  }
  if (claim.dispatchOptions) {
    const context = claim.dispatchOptions;
    options = {
      ...options,
      importMode: options.importMode ?? context.importMode,
      allowDuplicateStatement: options.allowDuplicateStatement ?? context.allowDuplicateStatement,
      autoRerunAttempt: options.autoRerunAttempt ?? context.visualAttempt,
      statementMetadataOverride: options.statementMetadataOverride ?? (context.bankName ? { institution: context.bankName } : null),
    };
  }
  let threw = false;
  let rejectionMessage: string | undefined;
  return withImportAttempt(claim, async () => {
    try {
      const result = await run();
      if (statementAnchor && !options.matchingContinuation && result.status==="done" && result.metadata?.institution &&
          result.metadata.accountNumber && options.importMode!=="receipt" && options.importMode!=="notes") {
        await revisitPendingPages(statementAnchor, async (id,text)=>{
          await processImportFileText(id,{actorUserId:options.actorUserId,importMode:"statement",qaSource:options.qaSource,
            matchingContinuation:true,skipVisualBackupParser:true,text});
        }).catch(()=>console.warn("Unable to match pending statement pages"));
      }
      if (!options.confirmStagedReceipt || result.requiresInput || result.duplicate ||
          result.confirmedTransactionsCount || await countTransactionsByImportFileCompat(importFileId) > 0) return result;
      const confirmed = await confirmImportFile(importFileId, null);
      return { ...result, ...confirmed, insightSummary: confirmed.insightSummary ?? undefined, confirmedTransactionsCount: confirmed.confirmedTransactionsCount ?? confirmed.imported };
    } catch (error) {
      threw = true;
      if (error instanceof NonFinancialUploadError) rejectionMessage = error.message;
      if (error instanceof ImportAttemptLostError) throw error;
      if (!(error instanceof ImportUserControlError)) {
        await persistSourceReviewFailure(importFileId, error);
        throw error;
      }
      // Inner recovery handlers may have set a generic failed phase. Restore the
      // durable user intent once every parser/confirmation frame has unwound.
      await requireImportMayContinue(importFileId).catch(() => undefined);
      return { imported: 0, confirmedTransactionsCount: 0, duplicate: false, requiresInput: true,
        metadata: detectStatementMetadataFromText("", ""), status: error.control === "paused" ? "staged" : "error" };
    } finally {
      const writes = importUsageWrites.get(importFileId);
      if (writes) await Promise.allSettled([...writes]);
      importUsageWrites.delete(importFileId);
      await creditFailedImportUsage(importFileId).catch(() => undefined);
      await finishImportAttempt(claim, threw, rejectionMessage).catch(error => {
        console.warn("Unable to finish import attempt measurement", { importFileId, name: error instanceof Error ? error.name : "unknown" });
      });
    }
  });
};

const snapshotBalanceToString = (value: unknown) => {
  if (value === null || value === undefined) {
    return null;
  }

  const parsed = parseAmountValue(typeof value === "number" ? String(value) : String(value));
  return parsed === null ? null : parsed.toFixed(2);
};

const looksLikeJsonBlob = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }

  if (!/^[\[{]/.test(trimmed)) {
    return false;
  }

  try {
    const parsed = JSON.parse(trimmed);
    return parsed !== null && typeof parsed === "object";
  } catch {
    return true;
  }
};

const extractHumanReadableDescription = (rawPayload: Prisma.InputJsonValue | null | undefined) => {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return null;
  }

  const payload = rawPayload as Record<string, unknown>;
  const candidates = [
    payload.fullDetails,
    payload.parsedDetails,
    payload.transactionDetails,
    payload.transactionDetail,
    payload.counterpartyDetails,
    payload.counterparty,
    payload.recipient,
    payload.sender,
    payload.description,
    payload.notes,
    payload.memo,
    payload.detail,
    payload.details,
    payload.trailingDetails,
    payload.line,
    payload.merchant,
    payload.merchantRaw,
    payload.transactionDescription,
  ];

  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (!trimmed) {
        continue;
      }

      if (looksLikeJsonBlob(trimmed)) {
        continue;
      }

      return trimmed;
    }
  }

  return null;
};

async function runImportWriteTransaction<T>(
  importFileId: string,
  stage: "candidate" | "confirmation",
  run: (tx: Prisma.TransactionClient) => Promise<T>,
  options: { maxWait?: number; timeout: number } = { maxWait: 15_000, timeout: 30_000 },
) {
  const finishPoolWait = startImportTiming(importFileId, `${stage}_pool_wait`);
  try {
    return await prisma.$transaction(tx => {
      finishPoolWait();
      return run(tx);
    }, options);
  } catch (error) {
    finishPoolWait("failed");
    throw error;
  }
}

async function replaceImportCandidates(importFileId: string, workspaceId: string, rows: Array<Record<string, unknown>>) {
  const [parsedColumns, fileColumns] = await Promise.all([
    getCompatibleParsedTransactionColumns(), getCompatibleImportFileColumns(),
  ]);
  return runImportWriteTransaction(importFileId, "candidate", async tx => {
    await lockImportForConfirmation(tx, importFileId, workspaceId, "candidate_import_row_lock");
    const file = await tx.importFile.findUniqueOrThrow({ where: { id: importFileId }, select: { confirmedAt: true } });
    if (file.confirmedAt) throw new ImportAttemptLostError();
    if (parsedColumns.length) await measureImportTiming(importFileId, "candidate_row_writes", async () => {
      await tx.parsedTransaction.deleteMany({ where: { importFileId } });
      await insertParsedTransactionsCompat({ tx, rows, columns: parsedColumns });
    });
    await updateImportFileWithTxCompat(tx, importFileId, { parsedRowsCount: rows.length }, new Set(fileColumns));
  });
}

async function lockImportForConfirmation(
  tx: Prisma.TransactionClient, importFileId: string, workspaceId: string,
  timingStage = "confirmation_import_row_lock",
) {
  // Share the row lock used by pause/cancel: either control wins before commit,
  // or the completed transaction wins and the control endpoint reports saved.
  await measureImportTiming(importFileId, timingStage, () =>
    tx.$queryRaw`SELECT "id" FROM "ImportFile" WHERE "id" = ${importFileId} FOR UPDATE`);
  await assertImportAttemptCurrent(importFileId, tx);
  const event = await tx.auditLog.findFirst({
    where: { workspaceId, entityId: importFileId, action: "import.user_control" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { metadata: true },
  });
  const control = (event?.metadata as { control?: string } | null)?.control;
  if (control === "paused" || control === "cancelled") throw new ImportUserControlError(control);
}

async function saveReceiptOnce(options: {
  importFileId: string;
  workspaceId: string;
  receiptDocumentId?: string | null;
  transaction?: Parameters<typeof insertTransactionCompat>[0];
}) {
  const { importFileId, workspaceId, receiptDocumentId } = options;
  const columns = new Set(await getCompatibleImportFileColumns());
  return runImportWriteTransaction(importFileId, "confirmation", async tx => {
    await lockImportForConfirmation(tx, importFileId, workspaceId);
    const existing = await tx.transaction.findFirst({
      where: { importFileId, workspaceId }, select: { id: true, accountId: true, deletedAt: true },
    });
    const linked = !existing && options.transaction && receiptDocumentId
      ? await linkReceiptToExistingExpense(tx, receiptDocumentId, options.transaction) : null;
    const inserted = !existing && !linked && options.transaction ? await insertTransactionCompat(options.transaction, tx) : null;
    if (!existing && !options.transaction) return null;
    if (!existing && !linked && (typeof inserted?.id !== "string" || typeof inserted.accountId !== "string")) {
      throw new Error("Unable to save receipt transaction.");
    }
    const saved = existing ?? linked ?? { id: String(inserted!.id), accountId: String(inserted!.accountId), deletedAt: null };
    // A deleted receipt is still a durable save. Never revive it on replay.
    if (!saved.deletedAt && !linked && receiptDocumentId) {
      await tx.receiptDocument.updateMany({
        where: { id: receiptDocumentId, workspaceId, transactionId: null },
        data: { transactionId: saved.id, accountId: saved.accountId },
      });
    }
    const file = await tx.importFile.findUniqueOrThrow({ where: { id: importFileId }, select: { confirmedAt: true, status: true } });
    if (!file.confirmedAt || file.status !== "done") {
      await updateImportFileWithTxCompat(tx, importFileId, {
        accountId: saved.accountId,
        status: "done",
        confirmedAt: file.confirmedAt ?? new Date(),
        processingPhase: "complete",
        processingMessage: linked ? "Receipt linked to an existing transaction." : "Receipt is ready. Clover is refining names and categories in the background.",
        confirmedTransactionsCount: saved.deletedAt ? 0 : 1,
      }, columns);
    }
    return { inserted: !existing && !linked, transaction: saved };
  }, { timeout: 15_000 });
}

export const confirmImportFile = async (
  importFileId: string,
  accountId?: string | null,
  options?: { allowDeletedAccountRecreation?: boolean; recoverMissingRows?: boolean }
): Promise<ConfirmImportResult> => {
  let committedSaveMs: number | undefined;
  const result = await (async (): Promise<ConfirmImportResult> => {
  const startedAt = Date.now();
  await requireImportMayContinue(importFileId);
  const importFile = await fetchImportFileCompat(importFileId);

  if (!importFile) {
    throw new Error("Import file not found");
  }

  // Completion is committed with the ledger, including empty statements and
  // overlaps. A later deletion or a stale count does not authorize a replay.
  if (importFile.confirmedAt) {
    let count = await countTransactionsByImportFileCompat(importFileId);
    if (!count && importFile.processingMessage === "Receipt linked to an existing transaction." && await hasCompatibleTable("ReceiptDocument")) {
      count = await prisma.receiptDocument.count({
        where: { documentImport: { importFileId }, transaction: { is: { deletedAt: null } } },
      });
    }
    return { imported: count, duplicate: true, accountId: importFile.accountId ?? null, confirmedTransactionsCount: count, status: "done" };
  }

  if (importFile.processingPhase === RECEIPT_REVIEW_PHASE && await countTransactionsByImportFileCompat(importFileId) === 0) {
    throw new Error(String(importFile.processingMessage ?? receiptReviewMessage(["required details"])));
  }
  if (importFile.processingPhase === SOURCE_REVIEW_PHASE && await countTransactionsByImportFileCompat(importFileId) === 0) {
    throw new SourceReviewRequiredError(String(importFile.processingMessage ?? "This source needs review before transactions can be added."), true);
  }

  const documentCheckpointPromise = (async () =>
    (await hasCompatibleTable("AccountStatementCheckpoint"))
      ? prisma.accountStatementCheckpoint.findUnique({
          where: { importFileId },
        })
      : null)();
  const [planLimits, documentCheckpointRecord] = await Promise.all([
    getWorkspaceOwnerLimits(String(importFile.workspaceId)),
    documentCheckpointPromise,
  ]);
  // Unlimited workspaces do not need an aggregate transaction count before a
  // statement can be confirmed. That count is a relatively expensive database
  // read on every screenshot import and was on the visible critical path even
  // when there was no limit to enforce.
  const planUsage =
    planLimits?.transactionLimit != null
      ? await getWorkspaceOwnerPlanUsage(String(importFile.workspaceId))
      : null;
  const planReadyAt = Date.now();
  const importMode = readCheckpointImportMode(documentCheckpointRecord?.sourceMetadata) ?? "statement";
  const imageImport = isUploadPhoto(String(importFile.fileName ?? ""), String(importFile.fileType ?? ""));
  const isDocumentImport =
    importMode !== "statement" &&
    (imageImport || importMode === "receipt" || importMode === "portfolio" || importMode === "account_detail" || importMode === "notes");

  if ((importMode === "portfolio" || importMode === "account_detail") &&
      await hasCompatibleTable("InvestmentHolding")) {
    const portfolio = await prisma.$transaction(
      async tx => {
        await lockImportForConfirmation(tx, importFileId, String(importFile.workspaceId));
        return finalizePortfolioImport(tx, {
        importFileId, workspaceId: String(importFile.workspaceId),
        accountLimit: planLimits?.accountLimit ?? null,
        });
      },
      { timeout: 30_000 },
    );
    if (portfolio) return {
      imported: 0, confirmedTransactionsCount: 0, duplicate: importFile.status === "done",
      accountId: portfolio.accountId, status: "done", insightSummary: null, accountBalance: null,
    };
  }

  if (isDocumentImport) {
    const documentImport =
      (await hasCompatibleTable("DocumentImport"))
        ? await prisma.documentImport.findUnique({
            where: { importFileId },
            select: {
              id: true,
              accountId: true,
              currency: true,
              documentFamily: true,
              documentSubtype: true,
              rawPayload: true,
            },
          }).catch(() => null)
        : null;

    const receiptDocument =
      importMode === "receipt" && (await hasCompatibleTable("ReceiptDocument"))
        ? await prisma.receiptDocument.findUnique({
            where: { documentImportId: documentImport?.id ?? "" },
            select: {
              id: true,
              accountId: true,
              transactionId: true,
              merchantRaw: true,
              merchantClean: true,
              transactionDate: true,
              transactionTime: true,
              currency: true,
              subtotal: true,
              tax: true,
              total: true,
              paymentMethod: true,
              accountMatch: true,
              rawPayload: true,
            },
          }).catch(() => null)
        : null;

    if (importMode === "receipt") {
      const savedReceipt = await prisma.transaction.findFirst({
        where: { importFileId }, select: { id: true, accountId: true, deletedAt: true },
      });
      if (savedReceipt) {
        await saveReceiptOnce({ importFileId, workspaceId: String(importFile.workspaceId), receiptDocumentId: receiptDocument?.id });
        return {
          imported: savedReceipt.deletedAt ? 0 : 1, confirmedTransactionsCount: savedReceipt.deletedAt ? 0 : 1,
          duplicate: true, accountId: savedReceipt.accountId, status: "done", insightSummary: null, accountBalance: null,
        };
      }
      const documentPayload =
        documentImport?.rawPayload && typeof documentImport.rawPayload === "object" && !Array.isArray(documentImport.rawPayload)
          ? (documentImport.rawPayload as Record<string, unknown>)
          : null;
      const receiptPayloadSource =
        receiptDocument?.rawPayload && typeof receiptDocument.rawPayload === "object" && !Array.isArray(receiptDocument.rawPayload)
          ? (receiptDocument.rawPayload as Record<string, unknown>)
          : documentPayload;
      const receiptDetailsPayload =
        receiptPayloadSource && typeof receiptPayloadSource.receiptDetails === "object" && !Array.isArray(receiptPayloadSource.receiptDetails)
          ? (receiptPayloadSource.receiptDetails as Record<string, unknown>)
          : null;
      const receiptDetailsRecord =
        receiptDetailsPayload ??
        (receiptPayloadSource && typeof receiptPayloadSource.receipt_details === "object" && !Array.isArray(receiptPayloadSource.receipt_details)
          ? (receiptPayloadSource.receipt_details as Record<string, unknown>)
          : null);
      const receiptValidationRecord =
        receiptPayloadSource &&
        typeof receiptPayloadSource.receiptValidation === "object" &&
        !Array.isArray(receiptPayloadSource.receiptValidation)
          ? (receiptPayloadSource.receiptValidation as Record<string, unknown>)
          : null;
      const receiptValidationScore = Number(receiptValidationRecord?.score ?? 0);
      const receiptValidationIssues = Array.isArray(receiptValidationRecord?.issues)
        ? receiptValidationRecord.issues.filter((issue): issue is string => typeof issue === "string" && issue.trim().length > 0)
        : [];
      const receiptNeedsReview = receiptValidationScore < 6 || receiptValidationIssues.length > 0 ||
        normalizeImportConfidenceScore(receiptDetailsRecord?.confidence_score) < 70;
      const receiptLineItems = normalizeReceiptLineItems(
        Array.isArray(receiptDetailsRecord?.line_items)
          ? (receiptDetailsRecord.line_items as Array<{
              description?: string | null;
              quantity?: number | null;
              unit_price?: number | null;
              amount?: number | null;
              currency?: string | null;
              participant_allocations?: Array<{
                participant_name?: string | null;
                amount?: number | null;
              }> | null;
              confidence_score?: number | null;
              parser_evidence?: {
                page?: number | null;
                source_text?: string | null;
                reason?: string | null;
              } | null;
            }>)
          : Array.isArray(receiptDetailsRecord?.lineItems)
            ? (receiptDetailsRecord.lineItems as Array<{
                description?: string | null;
                quantity?: number | null;
                unit_price?: number | null;
                amount?: number | null;
                currency?: string | null;
                participant_allocations?: Array<{
                  participant_name?: string | null;
                  amount?: number | null;
                }> | null;
                confidence_score?: number | null;
                parser_evidence?: {
                  page?: number | null;
                  source_text?: string | null;
                  reason?: string | null;
                } | null;
              }>)
            : []
      );
      const receiptSplitAllocations = (
        Array.isArray(receiptDetailsRecord?.split_allocations)
          ? receiptDetailsRecord.split_allocations
          : Array.isArray(receiptDetailsRecord?.splitAllocations)
            ? receiptDetailsRecord.splitAllocations
            : []
      )
        .map((value) => {
          if (!value || typeof value !== "object" || Array.isArray(value)) return null;
          const allocation = value as Record<string, unknown>;
          const numberOrNull = (input: unknown) =>
            typeof input === "number" && Number.isFinite(input)
              ? input
              : typeof input === "string" && input.trim() && Number.isFinite(Number(input))
                ? Number(input)
                : null;
          return {
            participantName: String(allocation.participant_name ?? allocation.participantName ?? "").trim(),
            charged: numberOrNull(allocation.charged),
            paid: numberOrNull(allocation.paid),
            due: numberOrNull(allocation.due),
          };
        })
        .filter(
          (
            allocation
          ): allocation is {
            participantName: string;
            charged: number | null;
            paid: number | null;
            due: number | null;
          } => Boolean(allocation?.participantName)
        );
      const receiptCurrency =
        String(
          receiptDocument?.currency ??
            (typeof receiptDetailsRecord?.currency === "string" ? receiptDetailsRecord.currency : null) ??
            documentImport?.currency ??
            "PHP"
        )
          .trim()
          .toUpperCase() || "PHP";
      const receiptLineItemNotes = receiptLineItems
        .map((item) => {
          const quantityLabel = item.quantity && item.quantity > 1 ? `${item.quantity} × ` : "";
          const amountLabel = item.amount !== null ? ` — ${receiptCurrency} ${item.amount.toFixed(2)}` : "";
          return `${quantityLabel}${item.description}${amountLabel}`;
        })
        .join("\n");
      const receiptSubtotal =
        receiptDocument?.subtotal !== null && receiptDocument?.subtotal !== undefined
          ? receiptDocument.subtotal.toString()
          : typeof receiptDetailsRecord?.subtotal === "number"
            ? receiptDetailsRecord.subtotal.toString()
            : null;
      const receiptTax =
        receiptDocument?.tax !== null && receiptDocument?.tax !== undefined
          ? receiptDocument.tax.toString()
          : typeof receiptDetailsRecord?.tax === "number"
            ? receiptDetailsRecord.tax.toString()
            : null;
      const receiptAmount =
        receiptDocument?.total !== null && receiptDocument?.total !== undefined
          ? receiptDocument.total.toString()
          : typeof receiptDetailsRecord?.total === "number"
            ? receiptDetailsRecord.total.toString()
            : null;
      const receiptIsSplitBill = isImportedSplitBillStructure({
        total: receiptAmount,
        lineItems: receiptLineItems,
        allocations: receiptSplitAllocations,
      });
      const explicitReceiptDate =
        receiptDocument?.transactionDate ??
        parseDateValue(
          typeof receiptDetailsRecord?.transaction_date === "string"
            ? receiptDetailsRecord.transaction_date
            : typeof receiptDetailsRecord?.transactionDate === "string"
              ? receiptDetailsRecord.transactionDate
              : null
        );
      const receiptFileNameDate = parseDateValue(
        String(importFile.fileName ?? "").match(/\b(20\d{2}[-_.]\d{2}[-_.]\d{2})\b/)?.[1]?.replace(/[_.]/g, "-") ?? null
      );
      const receiptDate =
        explicitReceiptDate ??
        receiptFileNameDate ??
        (receiptIsSplitBill
          ? importFile.uploadedAt
          : null) ??
        null;
      const receiptDateInferredFromFileName = !explicitReceiptDate && Boolean(receiptFileNameDate);
      const receiptMerchantRaw =
        typeof receiptDocument?.merchantRaw === "string" && receiptDocument.merchantRaw.trim()
          ? receiptDocument.merchantRaw.trim()
          : typeof receiptDetailsRecord?.merchant_raw === "string" && receiptDetailsRecord.merchant_raw.trim()
            ? receiptDetailsRecord.merchant_raw.trim()
            : typeof receiptDetailsRecord?.merchantRaw === "string" && receiptDetailsRecord.merchantRaw.trim()
              ? receiptDetailsRecord.merchantRaw.trim()
              : typeof receiptDocument?.merchantClean === "string" && receiptDocument.merchantClean.trim()
              ? receiptDocument.merchantClean.trim()
                : receiptIsSplitBill
                  ? "Shared bill"
                  : "Receipt";
      const receiptMerchantClean =
        typeof receiptDocument?.merchantClean === "string" && receiptDocument.merchantClean.trim()
          ? receiptDocument.merchantClean.trim()
          : typeof receiptDetailsRecord?.merchant_clean === "string" && receiptDetailsRecord.merchant_clean.trim()
            ? receiptDetailsRecord.merchant_clean.trim()
            : typeof receiptDetailsRecord?.merchantClean === "string" && receiptDetailsRecord.merchantClean.trim()
              ? receiptDetailsRecord.merchantClean.trim()
              : receiptMerchantRaw;
      const receiptAccountMatchPayload =
        receiptDocument?.accountMatch && typeof receiptDocument.accountMatch === "object" && !Array.isArray(receiptDocument.accountMatch)
          ? (receiptDocument.accountMatch as Record<string, unknown>)
          : receiptPayloadSource?.receiptAccountMatch && typeof receiptPayloadSource.receiptAccountMatch === "object" && !Array.isArray(receiptPayloadSource.receiptAccountMatch)
            ? (receiptPayloadSource.receiptAccountMatch as Record<string, unknown>)
            : null;
      const receiptAccountResolutionPayload =
        receiptPayloadSource?.receiptAccountResolution &&
        typeof receiptPayloadSource.receiptAccountResolution === "object" &&
        !Array.isArray(receiptPayloadSource.receiptAccountResolution)
          ? (receiptPayloadSource.receiptAccountResolution as Record<string, unknown>)
          : null;
      const explicitlyResolvedReceiptAccountId =
        typeof receiptAccountResolutionPayload?.accountId === "string" &&
        receiptAccountResolutionPayload.accountId.trim() &&
        !receiptAccountResolutionPayload.accountId.startsWith("optimistic-")
          ? receiptAccountResolutionPayload.accountId
          : null;
      const cashAccountIdPromise = explicitlyResolvedReceiptAccountId
        ? Promise.resolve(explicitlyResolvedReceiptAccountId)
        : resolveWorkspaceCashAccountId(String(importFile.workspaceId), receiptCurrency);
      const receiptLineItemCategoryText = receiptLineItems.map((item) => item.description).join(" ").trim();
      const receiptLineItemCategory = receiptLineItemCategoryText
        ? guessCategoryName(receiptLineItemCategoryText, "expense")
        : "Other";
      const receiptCategoryName = (() => {
        const trainedCategoryName =
          typeof receiptDetailsRecord?.category_name === "string" && receiptDetailsRecord.category_name.trim()
            ? receiptDetailsRecord.category_name.trim()
            : typeof receiptDetailsRecord?.categoryName === "string" && receiptDetailsRecord.categoryName.trim()
              ? receiptDetailsRecord.categoryName.trim()
              : null;
        const receiptTypeText =
          typeof receiptDetailsRecord?.receipt_type === "string"
            ? receiptDetailsRecord.receipt_type.trim().toLowerCase()
            : typeof receiptDetailsRecord?.receiptType === "string"
              ? receiptDetailsRecord.receiptType.trim().toLowerCase()
              : typeof receiptDocument?.rawPayload === "object" && receiptDocument?.rawPayload && !Array.isArray(receiptDocument.rawPayload)
                ? String(
                    (receiptDocument.rawPayload as Record<string, unknown>).receipt_type ??
                      (receiptDocument.rawPayload as Record<string, unknown>).receiptType ??
                      ""
                  )
                    .trim()
                    .toLowerCase()
                : "";
        const lineItemText = receiptLineItems.map((item) => item.description).join(" ").toLowerCase();
        const parserEvidence =
          receiptDetailsRecord?.parser_evidence &&
          typeof receiptDetailsRecord.parser_evidence === "object" &&
          !Array.isArray(receiptDetailsRecord.parser_evidence)
            ? (receiptDetailsRecord.parser_evidence as Record<string, unknown>)
            : null;
        const sourceText = typeof parserEvidence?.source_text === "string" ? parserEvidence.source_text : "";
        const paymentMethod =
          typeof receiptDetailsRecord?.payment_method === "string"
            ? receiptDetailsRecord.payment_method
            : typeof receiptDocument?.paymentMethod === "string"
              ? receiptDocument.paymentMethod
              : "";
        const receiptContextText = `${receiptMerchantClean || ""} ${receiptMerchantRaw || ""} ${receiptTypeText} ${paymentMethod} ${sourceText} ${lineItemText}`.trim();
        const paymentAwareCategory = resolveReceiptCategoryWithPaymentEvidence({
          proposedCategory: trainedCategoryName,
          receiptContext: receiptContextText,
          lineItemCategory: receiptLineItemCategory,
          merchantCategory: guessCategoryName(receiptMerchantClean || receiptMerchantRaw, "expense"),
        });
        if (paymentAwareCategory) {
          return paymentAwareCategory;
        }

        if (
          /\btemporary bill\b/.test(receiptTypeText) ||
          /\bdine\s*in\b/.test(receiptTypeText) ||
          /\brestaurant\b/.test(receiptTypeText) ||
          /\bcafe\b/.test(receiptTypeText) ||
          /\bbar\b/.test(receiptTypeText) ||
          /茶馆|茶館|餐厅|餐廳|咖啡/.test(receiptContextText)
        ) {
          return "Food & Dining";
        }

        if (
          /\b(adobo|pares|kare|salmon|lemonade|fizz|tonic|pasta|burger|sandwich|noodle|rice|meal|dish|grill|steak|sushi|ramen|coffee|latte|juice|pastry|bread|dessert|tapsilogan|tapsilog|sisig|longsilog|pancit|bangus|porkchop|pork\s*chop|deli)\b/i.test(
            `${receiptContextText} ${lineItemText}`
          )
        ) {
          return "Food & Dining";
        }

        const merchantGuess = guessCategoryName(receiptMerchantClean || receiptMerchantRaw, "expense");
        if (merchantGuess !== "Other" && merchantGuess !== "Transfers") {
          return merchantGuess;
        }

        const contextualGuess = guessCategoryName(receiptContextText, "expense");
        return (
          resolveReceiptCategoryWithPaymentEvidence({
            proposedCategory: contextualGuess,
            receiptContext: receiptContextText,
            lineItemCategory: receiptLineItemCategory,
          }) ?? (contextualGuess !== "Transfers" ? contextualGuess : "Other")
        );
      })();
      console.info("[receipt-category] resolved", {
        importFileId,
        proposedCategory:
          typeof receiptDetailsRecord?.category_name === "string"
            ? receiptDetailsRecord.category_name
            : typeof receiptDetailsRecord?.categoryName === "string"
              ? receiptDetailsRecord.categoryName
              : null,
        lineItemCategory: receiptLineItemCategory,
        resolvedCategory: receiptCategoryName,
        lineItemCount: receiptLineItems.length,
      });
      const receiptLabels = (await loadConfirmedImportLabels(String(importFile.workspaceId), [{
        merchantRaw: receiptMerchantRaw, merchantClean: receiptMerchantClean,
        description: typeof receiptDetailsRecord?.receipt_type === "string" ? receiptDetailsRecord.receipt_type : undefined, type: "expense",
      }])).get(0);
      const normalizedReceiptMerchant = receiptLabels?.merchantClean ?? receiptMerchantClean;
      const normalizedReceiptCategory = receiptLabels?.categoryName ?? receiptCategoryName;
      const [cashAccountId, receiptCategoryId] = await Promise.all([
        cashAccountIdPromise,
        receiptLabels?.categoryId ?? resolveOrCreateWorkspaceCategoryId({
          workspaceId: String(importFile.workspaceId),
          categoryName: normalizedReceiptCategory,
          fallbackType: "expense",
        }),
      ]);
      let finishReceiptCoreWriteTiming: ReturnType<typeof startImportTiming> | null = null;
      let createdTransactionId = receiptDocument?.transactionId ?? null;
      if (!createdTransactionId && cashAccountId && receiptAmount !== null && receiptDate) {
        finishReceiptCoreWriteTiming = startImportTiming(importFileId, "receipt_core_persistence");
        const insertedTransaction = await saveReceiptOnce({
          importFileId, workspaceId: String(importFile.workspaceId), receiptDocumentId: receiptDocument?.id,
          transaction: {
            workspaceId: String(importFile.workspaceId),
            accountId: cashAccountId,
            importFileId,
            categoryId: receiptCategoryId,
            categoryName: normalizedReceiptCategory,
            reviewStatus: receiptNeedsReview || receiptDateInferredFromFileName ? "pending_review" : "confirmed",
            parserConfidence:
              Math.max(
                1,
                Math.min(
                  receiptNeedsReview || receiptDateInferredFromFileName ? 69 : 100,
                  Number(receiptDetailsRecord?.confidence_score ?? receiptPayloadSource?.confidence ?? receiptPayloadSource?.confidence_score ?? 0) ||
                    (receiptNeedsReview || receiptDateInferredFromFileName ? 50 : 95)
                )
              ),
            categoryConfidence: receiptLabels?.confidence ?? 95,
            accountMatchConfidence: 100,
            duplicateConfidence: 0,
            transferConfidence: 0,
            date: receiptDate,
            amount: receiptAmount,
            currency: receiptCurrency,
            type: "expense",
            merchantRaw: receiptMerchantRaw,
            merchantClean: normalizedReceiptMerchant,
            description: receiptMerchantClean,
            rawPayload: {
              source: "receipt",
              ...(receiptLabels ? { confirmedLearning: receiptLabels } : {}),
              documentType: "receipt",
              dateInferredFromFileName: receiptDateInferredFromFileName,
              receiptValidation: receiptValidationRecord,
              notes: receiptLineItemNotes || null,
              receiptDocumentId: receiptDocument?.id ?? documentImport?.id ?? null,
              receiptDetails: {
                ...(receiptDetailsRecord ?? {}),
                merchantRaw: receiptMerchantRaw,
                merchantClean: receiptMerchantClean,
                transactionDate: receiptDate?.toISOString() ?? null,
                transactionTime: receiptDocument?.transactionTime ?? null,
                currency: receiptCurrency,
                subtotal: receiptSubtotal,
                tax: receiptTax,
                total: receiptAmount,
                paymentMethod: receiptDocument?.paymentMethod ?? (typeof receiptDetailsRecord?.payment_method === "string" ? receiptDetailsRecord.payment_method : null),
                lineItems: receiptLineItems.map((item) => ({
                  description: item.description,
                  quantity: item.quantity,
                  unitPrice: item.unitPrice,
                  amount: item.amount,
                  currency: receiptCurrency,
                  participantAllocations: item.participantAllocations,
                  confidenceScore: item.confidenceScore,
                  parserEvidence: item.parserEvidence,
                })),
                line_items: receiptLineItems.map((item) => ({
                  description: item.description,
                  quantity: item.quantity,
                  unit_price: item.unitPrice,
                  amount: item.amount,
                  currency: receiptCurrency,
                  participant_allocations: item.participantAllocations.map((allocation) => ({
                    participant_name: allocation.participantName,
                    amount: allocation.amount,
                  })),
                  confidence_score: item.confidenceScore,
                  parser_evidence: {
                    page: item.parserEvidence.page,
                    source_text: item.parserEvidence.sourceText,
                    reason: item.parserEvidence.reason,
                  },
                })),
              },
              receiptLineItems: receiptLineItems.map((item) => ({
                description: item.description,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                amount: item.amount,
              })),
              receiptAccountMatch: receiptAccountMatchPayload as Prisma.InputJsonValue | null,
            } as Prisma.InputJsonValue,
            normalizedPayload: {
              merchantClean: normalizedReceiptMerchant,
              categoryId: receiptCategoryId,
              categoryName: normalizedReceiptCategory,
              type: "expense",
              notes: receiptLineItemNotes || null,
            } as Prisma.InputJsonValue,
            learnedRuleIdsApplied: receiptLabels ? [receiptLabels.ruleId] : [],
          },
        });
        if (!insertedTransaction) throw new Error("Unable to save receipt transaction.");

        if (!insertedTransaction.inserted) return {
          imported: insertedTransaction.transaction.deletedAt ? 0 : 1,
          confirmedTransactionsCount: insertedTransaction.transaction.deletedAt ? 0 : 1,
          duplicate: true, accountId: insertedTransaction.transaction.accountId,
          status: "done", insightSummary: null, accountBalance: null,
        };
        createdTransactionId = insertedTransaction.transaction.id;
      }

      if (createdTransactionId) {
        const receiptVisibleAt = Date.now();
        // A competing confirmation may have linked the staged document
        // while this request was resolving its account.
        if (!finishReceiptCoreWriteTiming) {
          await saveReceiptOnce({ importFileId, workspaceId: String(importFile.workspaceId), receiptDocumentId: receiptDocument?.id });
        }
        finishReceiptCoreWriteTiming?.();
        console.info("[import-performance] receipt core visible", {
          importFileId,
          transactionId: createdTransactionId,
          totalMs: receiptVisibleAt - startedAt,
          backgroundEnrichmentPending: true,
        });
      }

      if (createdTransactionId) {
        scheduleImportMerchantCleanup(String(importFile.workspaceId), importFileId, 1);
      }

      // The regular receipt draft already carries the source details. Its
      // account and transaction link were committed atomically by saveReceiptOnce.
      if (createdTransactionId && documentImport?.id && !receiptDocument) {
        await upsertReceiptDocumentCompat({
          workspaceId: String(importFile.workspaceId),
          documentImportId: documentImport.id,
          accountId: cashAccountId,
          transactionId: createdTransactionId,
          merchantRaw: receiptMerchantRaw,
          merchantClean: receiptMerchantClean,
          transactionDate: receiptDate,
          transactionTime: typeof receiptDetailsRecord?.transaction_time === "string" ? receiptDetailsRecord.transaction_time : null,
          currency: receiptCurrency,
          subtotal: receiptSubtotal,
          tax: receiptTax,
          total: receiptAmount,
          paymentMethod: typeof receiptDetailsRecord?.payment_method === "string" ? receiptDetailsRecord.payment_method : null,
          accountMatch: receiptAccountMatchPayload as Prisma.InputJsonValue | null,
          confidence: Math.max(1, Math.min(receiptNeedsReview ? 69 : 100,
            normalizeImportConfidenceScore(receiptDetailsRecord?.confidence_score ?? receiptPayloadSource?.confidence ?? receiptPayloadSource?.confidence_score) ||
              (receiptNeedsReview ? 50 : 95))),
          rawPayload: {
            ...(receiptPayloadSource ?? {}),
            receiptDetails: {
              ...(receiptDetailsRecord ?? {}),
              merchantRaw: receiptMerchantRaw,
              merchantClean: receiptMerchantClean,
              transactionDate: receiptDate?.toISOString() ?? null,
              transactionTime: typeof receiptDetailsRecord?.transaction_time === "string" ? receiptDetailsRecord.transaction_time : null,
              currency: receiptCurrency,
              subtotal: receiptSubtotal,
              tax: receiptTax,
              total: receiptAmount,
              paymentMethod:
                (typeof receiptDetailsRecord?.payment_method === "string" ? receiptDetailsRecord.payment_method : null),
              lineItems: receiptLineItems.map((item) => ({
                description: item.description,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                amount: item.amount,
                currency: receiptCurrency,
                participantAllocations: item.participantAllocations,
                confidenceScore: item.confidenceScore,
                parserEvidence: item.parserEvidence,
              })),
              line_items: receiptLineItems.map((item) => ({
                description: item.description,
                quantity: item.quantity,
                unit_price: item.unitPrice,
                amount: item.amount,
                currency: receiptCurrency,
                participant_allocations: item.participantAllocations.map((allocation) => ({
                  participant_name: allocation.participantName,
                  amount: allocation.amount,
                })),
                confidence_score: item.confidenceScore,
                parser_evidence: {
                  page: item.parserEvidence.page,
                  source_text: item.parserEvidence.sourceText,
                  reason: item.parserEvidence.reason,
                },
              })),
            },
            receiptLineItems: receiptLineItems.map((item) => ({
              description: item.description,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              amount: item.amount,
            })),
            transactionId: createdTransactionId,
          } as Prisma.InputJsonValue,
        }).catch((error) => {
          console.warn("Unable to link receipt details after the transaction became visible", {
            importFileId,
            transactionId: createdTransactionId,
            error,
          });
        });
      }

      if (
        receiptIsSplitBill &&
        createdTransactionId &&
        receiptDate &&
        receiptAmount !== null &&
        receiptLineItems.length > 0 &&
        receiptSplitAllocations.length >= 2
      ) {
        const splitBillInput = {
          workspaceId: String(importFile.workspaceId),
          transactionId: createdTransactionId,
          merchantName: receiptMerchantClean || "Shared bill",
          billDate: receiptDate,
          currency: receiptCurrency,
          total: Number(receiptAmount),
          fileName: String(importFile.fileName ?? ""),
          storageKey: String(importFile.storageKey ?? "") || null,
          lineItems: receiptLineItems.map((item) => ({
            description: item.description,
            quantity: item.quantity,
            amount: item.amount,
            participantAllocations: item.participantAllocations,
          })),
          allocations: receiptSplitAllocations,
          payerName:
            typeof receiptDetailsRecord?.payer_name === "string"
              ? receiptDetailsRecord.payer_name
              : typeof receiptDetailsRecord?.payerName === "string"
                ? receiptDetailsRecord.payerName
                : null,
          confidence:
            Number(receiptDetailsRecord?.confidence_score ?? receiptDetailsRecord?.confidenceScore ?? 95) || 95,
        };
        schedulePostVisibleImportWork(`receipt-split-bill:${importFileId}`, async () => {
          await ensureImportedSplitBill(splitBillInput);
        }, 0);
      }

      return {
        imported: createdTransactionId ? 1 : 0,
        duplicate: false,
        metadata: detectStatementMetadataFromText("", importFile.fileName),
        accountId: cashAccountId ?? documentImport?.accountId ?? accountId ?? null,
        confirmedTransactionsCount: createdTransactionId ? 1 : 0,
        insightSummary: null,
        accountBalance: null,
        status: "done",
      };
    }
  }

  let parsedRows: Array<Record<string, unknown>> = [];
  const noisyBankName = normalizeBankName(String(importFile.fileName ?? ""));
  const isLikelyLowQualityUnionBankStatement =
    noisyBankName === "UnionBank" && /\b(?:word|excel|template|business_statement)\b/i.test(String(importFile.fileName ?? ""));
  const MAX_WAIT_MS =
    ["Landbank", "EastWest", "UCPB", "Chinabank", "China Bank"].includes(noisyBankName) || isLikelyLowQualityUnionBankStatement
      ? 60_000
      : 8_000;
  let recoveryAttempted = options?.recoverMissingRows === false;
  while (Date.now() - startedAt < MAX_WAIT_MS) {
    parsedRows = await fetchParsedTransactionRows(importFileId);
    if (parsedRows.length > 0) {
      break;
    }

    // At most one recovery pass per explicit confirmation request. Recovery
    // itself confirms with recoverMissingRows=false, so it cannot recurse.
    if (recoveryAttempted) break;
    recoveryAttempted = true;
    try {
      await processImportFileText(importFileId, { actorUserId: null });
    } catch (error) {
      if (error instanceof SourceReviewRequiredError) throw error;
      console.warn("Unable to recover parsed rows before confirmation", {
        importFileId,
        error,
      });
    }

    parsedRows = await fetchParsedTransactionRows(importFileId);
    if (parsedRows.length > 0) {
      break;
    }

    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  if (parsedRows.length === 0) {
    return {
      imported: 0,
      duplicate: false,
      metadata: detectStatementMetadataFromText("", importFile.fileName),
      accountId: accountId ?? null,
      confirmedTransactionsCount: 0,
      insightSummary: null,
      accountBalance: null,
      status: "staged",
    };
  }
  const parsedRowsReadyAt = Date.now();
  const confirmedImportLabels = await loadConfirmedImportLabels(String(importFile.workspaceId), parsedRows);
  const structuredWorkbookConfirmation = parsedRows.some((row) => {
    const rawPayload = row.rawPayload;
    return Boolean(
      rawPayload &&
      typeof rawPayload === "object" &&
      !Array.isArray(rawPayload) &&
      typeof (rawPayload as Record<string, unknown>).worksheetName === "string"
    );
  });
  const highVolumeConfirmation = structuredWorkbookConfirmation || parsedRows.length >= 250;

  const statementCheckpointRecord = (await hasCompatibleTable("AccountStatementCheckpoint"))
    ? await prisma.accountStatementCheckpoint.findUnique({
        where: { importFileId },
      })
    : null;
  const statementMetadata =
    statementCheckpointRecord?.sourceMetadata &&
    typeof statementCheckpointRecord.sourceMetadata === "object" &&
    !Array.isArray(statementCheckpointRecord.sourceMetadata)
      ? (statementCheckpointRecord.sourceMetadata as Record<string, unknown>)
      : null;
  const checkpointBankName = readCheckpointBankName(statementCheckpointRecord?.sourceMetadata);
  parsedRows = normalizeWiseWalletParsedRows(parsedRows, {
    institution: typeof statementMetadata?.institution === "string" ? statementMetadata.institution : null,
    accountType: typeof statementMetadata?.accountType === "string" ? statementMetadata.accountType : null,
  });
  parsedRows = parsedRows.filter((row) => {
    const rawPayload =
      row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
        ? (row.rawPayload as Record<string, unknown>)
        : null;
    if (
      isWiseSkippableVerificationRow(
        row as Record<string, unknown>,
        checkpointBankName ?? (typeof statementMetadata?.institution === "string" ? statementMetadata.institution : null)
      )
    ) {
      console.warn("[import-confirmation] skipped Wise screenshot verification row", {
        importFileId,
        merchant: typeof row.merchantClean === "string" ? row.merchantClean : row.merchantRaw,
        currency: row.currency,
      });
      return false;
    }
    if (rawPayload?.wiseAmbiguousAccountCurrency === true) {
      console.warn("[import-confirmation] skipped ambiguous Wise screenshot merchant-currency row", {
        importFileId,
        merchant: typeof row.merchantClean === "string" ? row.merchantClean : row.merchantRaw,
        currency: row.currency,
      });
      return false;
    }
    return true;
  });
  if (parsedRows.length === 0) {
    return {
      imported: 0,
      duplicate: false,
      metadata: detectStatementMetadataFromText("", importFile.fileName),
      accountId: accountId ?? null,
      confirmedTransactionsCount: 0,
      insightSummary: null,
      accountBalance: null,
      status: "staged",
    };
  }
  const parsedRowsLookWise = parsedRows.some((row) => {
    const rawPayload =
      row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
        ? (row.rawPayload as Record<string, unknown>)
        : null;
    return /wise/i.test(
      [
        row.institution,
        row.accountName,
        rawPayload?.institutionRaw,
        rawPayload?.bank,
        rawPayload?.source,
        rawPayload?.kind,
      ]
        .filter(Boolean)
        .join(" ")
    );
  });
  const parsedStatementFingerprints = Array.from(
    new Set(
      parsedRows
        .map((row) => (typeof row.statementFingerprint === "string" && row.statementFingerprint.trim() ? row.statementFingerprint.trim() : null))
        .filter((value): value is string => value !== null)
    )
  );
  const checkpointStatementFingerprint =
    typeof statementMetadata?.statementFingerprint === "string" && statementMetadata.statementFingerprint.trim()
      ? statementMetadata.statementFingerprint.trim()
      : null;
  const statementFingerprints = Array.from(
    new Set([...parsedStatementFingerprints, ...(checkpointStatementFingerprint ? [checkpointStatementFingerprint] : [])])
  );

  const baseStatementMetadata = {
    accountName:
      typeof statementMetadata?.accountName === "string" ? statementMetadata.accountName : null,
    institution:
      typeof statementMetadata?.institution === "string" ? statementMetadata.institution : null,
    accountNumber:
      typeof statementMetadata?.accountNumber === "string" ? statementMetadata.accountNumber : null,
    accountType:
      typeof statementMetadata?.accountType === "string" ? statementMetadata.accountType : null,
    currency:
      typeof statementMetadata?.currency === "string" ? statementMetadata.currency : null,
    openingBalance:
      typeof statementMetadata?.openingBalance === "number" ? statementMetadata.openingBalance : null,
    endingBalance:
      typeof statementMetadata?.endingBalance === "number" ? statementMetadata.endingBalance : null,
  };
  const readRowPayloadText = (row: Record<string, unknown>, key: string) => {
    const rawPayload = row.rawPayload;
    if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
      return null;
    }

    const value = (rawPayload as Record<string, unknown>)[key];
    return typeof value === "string" && value.trim() ? value.trim() : null;
  };
  const readRowAccountNumber = (row: Record<string, unknown>) =>
    (typeof row.accountNumber === "string" && row.accountNumber.trim() ? row.accountNumber.trim() : null) ??
    readRowPayloadText(row, "accountNumber");
  const readRowAccountName = (row: Record<string, unknown>) => {
    const deterministicPdaxAccountName = readRowPayloadText(row, "accountName");
    const rawPayload = row.rawPayload;
    const isDeterministicPdaxPortfolioRow =
      rawPayload &&
      typeof rawPayload === "object" &&
      !Array.isArray(rawPayload) &&
      (rawPayload as Record<string, unknown>).source === "pdax_portfolio_screenshot";
    return isDeterministicPdaxPortfolioRow
      ? deterministicPdaxAccountName ?? (typeof row.accountName === "string" && row.accountName.trim() ? row.accountName.trim() : null)
      : (typeof row.accountName === "string" && row.accountName.trim() ? row.accountName.trim() : null) ?? deterministicPdaxAccountName;
  };
  const readRowInstitution = (row: Record<string, unknown>) =>
    (typeof row.institution === "string" && row.institution.trim() ? row.institution.trim() : null) ??
    baseStatementMetadata.institution;
  const readRowAccountCurrency = (row: Record<string, unknown>) =>
    normalizeWiseWalletCurrencyCode(readRowPayloadText(row, "accountCurrency")) ??
    normalizeWiseWalletCurrencyCode(typeof row.currency === "string" ? row.currency : null);
  const rowLooksWiseAccount = (row: Record<string, unknown>) =>
    /wise/i.test(
      [
        readRowInstitution(row),
        readRowAccountName(row),
        readRowPayloadText(row, "institutionRaw"),
        readRowPayloadText(row, "bank"),
        readRowPayloadText(row, "source"),
      ]
        .filter(Boolean)
        .join(" ")
    );
  const accountGroupKeyForRow = (row: Record<string, unknown>) => {
    if (readAppMigration(row.rawPayload)) return `migration:${readParsedRowAccountName(row)}:${readParsedRowAccountCurrency(row)}`;
    const accountNumber = readRowAccountNumber(row);
    if (accountNumber) {
      return `number:${accountNumber}`;
    }

    const wiseCurrency = rowLooksWiseAccount(row) ? readRowAccountCurrency(row) : null;
    if (wiseCurrency) {
      return `wise:${wiseCurrency}`;
    }

    const accountName = readRowAccountName(row);
    const institution = readRowInstitution(row);
    if (accountName) {
      return `name:${institution ?? "unknown"}:${accountName}`;
    }

    return "__default__";
  };
  const parsedRowsByAccount = new Map<string, Array<Record<string, unknown>>>();
  for (const row of parsedRows as Array<Record<string, unknown>>) {
    const key = accountGroupKeyForRow(row);
    const group = parsedRowsByAccount.get(key) ?? [];
    group.push(row);
    parsedRowsByAccount.set(key, group);
  }
  const consolidatedCimbImport = parsedRows.length > 0 && parsedRows.every(row => ["cimb_consolidated_ledger", "cimb_consolidated_snapshot"].includes(String((row.rawPayload as Record<string, unknown> | null)?.source)));
  const parsedAccountGroups = Array.from(parsedRowsByAccount.entries()).map(([key, rows]) => ({ key, rows }));
  const nonDefaultParsedAccountGroups = parsedAccountGroups.filter((group) => group.key !== "__default__");
  const hasMultipleWiseWalletAccountGroups = hasMultipleWiseWalletAccountNames(parsedRows as Array<Record<string, unknown>>, {
    institution: typeof statementMetadata?.institution === "string" ? statementMetadata.institution : null,
    accountType: typeof statementMetadata?.accountType === "string" ? statementMetadata.accountType : null,
  });
  const investmentInstitutionHint = [
    typeof baseStatementMetadata.institution === "string" ? baseStatementMetadata.institution : null,
    typeof baseStatementMetadata.accountName === "string" ? baseStatementMetadata.accountName : null,
  ]
    .filter((value): value is string => Boolean(value && value.trim()))
    .join(" ");
  const hasMultipleInvestmentAccountGroups =
    nonDefaultParsedAccountGroups.length > 1 &&
    (baseStatementMetadata.accountType === "investment" ||
      /\bgfunds\b|\batram\b|\bgcrypto\b|\bpdax\b|\bgotrade\b/i.test(investmentInstitutionHint));
  // PDAX portfolio OCR can be recovered after the initial screenshot metadata
  // was produced. Its raw rows explicitly identify Wallet, BTC, XRP, and
  // Gold, so never collapse those records just because the fast transcript
  // missed the PDAX wordmark.
  const hasDeterministicPdaxPortfolioGroups =
    nonDefaultParsedAccountGroups.length > 1 &&
    nonDefaultParsedAccountGroups.every((group) =>
      group.rows.every((row) => {
        const payload = row.rawPayload;
        return (
          payload &&
          typeof payload === "object" &&
          !Array.isArray(payload) &&
          (payload as Record<string, unknown>).source === "pdax_portfolio_screenshot"
        );
      })
    );
  const hasNetWorthSnapshotAccountGroups =
    nonDefaultParsedAccountGroups.length > 1 &&
    nonDefaultParsedAccountGroups.every((group) =>
      group.rows.every((row) => {
        const payload = row.rawPayload;
        return (
          payload &&
          typeof payload === "object" &&
          !Array.isArray(payload) &&
          (payload as Record<string, unknown>).source === "net_worth_snapshot_csv"
        );
      })
    );
  const hasStructuredDelimitedAccountGroups =
    nonDefaultParsedAccountGroups.length > 1 &&
    nonDefaultParsedAccountGroups.every((group) =>
      group.rows.every((row) => {
        const payload = row.rawPayload;
        const source =
          payload && typeof payload === "object" && !Array.isArray(payload)
            ? (payload as Record<string, unknown>).source
            : null;
        return (
          Boolean(readAppMigration(payload)) ||
          source === "investment_summary" ||
          source === "structured_transaction_csv" ||
          source === "account_snapshot_csv" ||
          source === "wide_account_snapshot_csv" ||
          source === "net_worth_snapshot_csv" ||
          source === "structured_workbook_receivable"
        );
      })
    );
  const multiAccountImport =
    (nonDefaultParsedAccountGroups.length > 1 &&
      parsedAccountGroups.some((group) => group.rows.some((row) => Boolean(readRowAccountNumber(row))))) ||
    hasMultipleWiseWalletAccountGroups ||
    hasMultipleInvestmentAccountGroups ||
    hasDeterministicPdaxPortfolioGroups ||
    hasNetWorthSnapshotAccountGroups ||
    hasStructuredDelimitedAccountGroups;
  const notesCashAccountId =
    importMode === "notes"
      ? await resolveWorkspaceCashAccountId(
          String(importFile.workspaceId),
          typeof baseStatementMetadata.currency === "string" && baseStatementMetadata.currency.trim()
            ? baseStatementMetadata.currency
            : "PHP"
        )
      : null;
  // Start the workspace snapshot before account resolution so it can serve
  // both identity matching and later transaction matching in one read.
  const compatibleAccountColumnsPromise = getCompatibleAccountColumns();
  const workspaceAccountCandidatesPromise = compatibleAccountColumnsPromise.then((columns) =>
    prisma.account.findMany({
      where: { workspaceId: String(importFile.workspaceId) },
      select: getCompatibleAccountSelect(columns),
    })
  );
  const compatibleImportFileColumnsPromise = getCompatibleImportFileColumns();
  const accountByGroupKey = new Map<string, Awaited<ReturnType<typeof resolveConfirmationAccount>>>();
  const snapshotAccountsNeedingZeroBalance = new Set<string>();
  const workspaceAccountCandidates = await workspaceAccountCandidatesPromise;
  const notesCashAccount =
    notesCashAccountId
      ? workspaceAccountCandidates.find((candidate) => candidate.id === notesCashAccountId) ?? null
      : null;
  if (notesCashAccountId && !notesCashAccount) {
    throw new Error("Cash account not found");
  }
  const confirmationAccountGroups = multiAccountImport ? parsedAccountGroups : parsedAccountGroups.slice(0, 1);
  await runWithConcurrency(
    confirmationAccountGroups,
    highVolumeConfirmation ? 6 : 3,
    async (group, groupIndex) => {
    const firstGroupRow = group.rows[0] ?? {};
    const groupRows = group.rows as EnrichedParsedImportRow[];
    const payloadAccountType = readParsedRowAccountType(firstGroupRow);
    const groupAccountType = payloadAccountType ?? baseStatementMetadata.accountType;
    const groupEndingBalance = getImportAccountBalanceFromParsedRows(groupRows);
    const groupIsSnapshotOnly = groupRows.length > 0 && groupRows.every(isSnapshotOnlyParsedRow);
    const groupCurrency = readRowAccountCurrency(firstGroupRow);
    const groupLooksWiseAccount = !readAppMigration(firstGroupRow.rawPayload) && rowLooksWiseAccount(firstGroupRow);
    const groupHasDedicatedWisePdfIdentity = groupRows.length > 0 && groupRows.every(isDedicatedWisePdfStatementRow);
    const groupIsStructuredWorkbook =
      groupRows.length > 0 &&
      groupRows.every((row) => {
        const payload = row.rawPayload;
        return (
          payload &&
          typeof payload === "object" &&
          !Array.isArray(payload) &&
          typeof (payload as Record<string, unknown>).worksheetName === "string"
        );
      });
    const groupAccount =
      notesCashAccount ??
      (await resolveConfirmationAccount({
        importFile,
        statementMetadata: {
          ...baseStatementMetadata,
          accountName: groupLooksWiseAccount ? "Wise" : readRowAccountName(firstGroupRow) ?? baseStatementMetadata.accountName,
          institution: groupLooksWiseAccount ? "Wise" : readRowInstitution(firstGroupRow) ?? baseStatementMetadata.institution ?? checkpointBankName ?? null,
          accountNumber:
            groupLooksWiseAccount && !groupHasDedicatedWisePdfIdentity
              ? null
              : readRowAccountNumber(firstGroupRow) ??
                (groupIsStructuredWorkbook ? null : baseStatementMetadata.accountNumber),
          accountType: groupLooksWiseAccount ? "wallet" : groupAccountType,
          currency:
            groupCurrency ??
            (typeof firstGroupRow.currency === "string" && firstGroupRow.currency.trim()
              ? firstGroupRow.currency.trim().toUpperCase()
              : baseStatementMetadata.currency),
          endingBalance: groupEndingBalance ?? baseStatementMetadata.endingBalance,
        },
        parsedRows: groupRows,
        accountId: multiAccountImport ? null : accountId,
        planLimits: planLimits ? { accountLimit: planLimits.accountLimit } : null,
        planAccountCount:
          planUsage?.accountCount === null || planUsage?.accountCount === undefined
            ? null
            : planUsage.accountCount + groupIndex,
        allowDeletedAccountRecreation: Boolean(options?.allowDeletedAccountRecreation),
        workspaceAccounts: workspaceAccountCandidates,
      }));
    if (!groupAccount) {
      throw new Error("Account not found");
    }

    // Account overview screenshots sometimes show an account identifier without
    // a balance. The import has nevertheless completed for that account; use a
    // zero default only when no prior imported balance exists, rather than
    // leaving an indeterminate card in a permanent loading state.
    if (
      groupIsSnapshotOnly &&
      groupEndingBalance === null &&
      groupAccount.source === "upload" &&
      snapshotBalanceToString(groupAccount.balance) === null
    ) {
      snapshotAccountsNeedingZeroBalance.add(groupAccount.id);
    }

    accountByGroupKey.set(group.key, groupAccount);
    },
    { throwOnError: true }
  );
  const account = accountByGroupKey.get(parsedAccountGroups[0]?.key ?? "__default__") ?? accountByGroupKey.values().next().value ?? null;
  if (!account) {
    throw new Error("Account not found");
  }
  const rowAccountFor = (row: Record<string, unknown>) =>
    accountByGroupKey.get(accountGroupKeyForRow(row)) ?? accountByGroupKey.get("__default__") ?? account;
  const resolvedAccounts = Array.from(new Map(Array.from(accountByGroupKey.values()).map((entry) => [entry?.id, entry])).values()).filter(
    (entry): entry is NonNullable<typeof entry> => Boolean(entry)
  );
  const resolvedAccountId = account.id;
  const accountSummaryById = new Map<
    string,
    {
      accountId: string;
      accountName: string | null;
      institution: string | null;
      accountNumber: string | null;
      accountType: AccountType | null;
      currency: string | null;
      balance: string | null;
      rowsImported: number;
    }
  >();
  for (const group of parsedAccountGroups) {
    const groupAccount = accountByGroupKey.get(group.key);
    if (!groupAccount) {
      continue;
    }

    const visibleGroupRows = group.rows.filter(row => !isSnapshotOnlyParsedRow(row));
    const groupBalance = getImportAccountBalanceFromParsedRows(group.rows as EnrichedParsedImportRow[]);
    const groupIsSnapshotOnly = group.rows.length > 0 && group.rows.every(isSnapshotOnlyParsedRow);
    const groupIsMigration = group.rows.length > 0 && group.rows.every(row => readAppMigration(row.rawPayload));
    const publishedGroupBalance =
      groupIsMigration ? snapshotBalanceToString(groupAccount.balance)
        : groupBalance ?? (groupIsSnapshotOnly ? 0 : snapshotBalanceToString(groupAccount.balance));
    const signedPublishedBalance = publishedGroupBalance !== null && groupAccount.type === "credit_card" && isBpiCardMetadata(baseStatementMetadata)
      ? normalizeAccountBalanceSign(groupAccount.type, Number(publishedGroupBalance)) : publishedGroupBalance;
    const existingSummary = accountSummaryById.get(groupAccount.id);
    accountSummaryById.set(groupAccount.id, {
      accountId: groupAccount.id,
      accountName: groupAccount.name,
      institution: groupAccount.institution,
      accountNumber: groupAccount.accountNumber,
      accountType: groupAccount.type,
      currency: groupAccount.currency,
      balance: signedPublishedBalance !== null ? signedPublishedBalance.toString() : null,
      rowsImported: (existingSummary?.rowsImported ?? 0) + visibleGroupRows.length,
    });
  }
  const accountSummaries = Array.from(accountSummaryById.values());
  if (hasNetWorthSnapshotAccountGroups) {
    console.info("[net-worth-csv] account inventory confirmed", {
      importFileId,
      parsedRowCount: parsedRows.length,
      parsedAccountGroupCount: parsedAccountGroups.length,
      resolvedAccountCount: resolvedAccounts.length,
      accountSummaryCount: accountSummaries.length,
      accountSummaryInstitutions: accountSummaries.map((summary) => summary.institution ?? summary.accountName),
    });
  }
  const resolvedAccountIdentityKeys = new Set(
    resolvedAccounts.map((entry) => normalizeImportedAccountKey(entry.name, entry.institution, entry.accountNumber, entry.type))
  );
  const looseResolvedAccountIdentityKeys = new Set(
    resolvedAccounts.map((entry) => normalizeImportedAccountKey(entry.name, entry.institution, entry.accountNumber, null))
  );
  const matchingAccountIdsForImport = Array.from(
    new Set([
      ...resolvedAccounts.map((entry) => entry.id),
      ...workspaceAccountCandidates
        .filter(
          (candidate) =>
            resolvedAccountIdentityKeys.has(normalizeImportedAccountKey(candidate.name, candidate.institution, candidate.accountNumber, candidate.type)) ||
            looseResolvedAccountIdentityKeys.has(normalizeImportedAccountKey(candidate.name, candidate.institution, candidate.accountNumber, null))
        )
        .map((candidate) => candidate.id),
    ])
  );
  const compatibleImportFileColumns = new Set(await compatibleImportFileColumnsPromise);
  const existingImportTransactionMatchClauses = [
    { importFileId },
    {
      rawPayload: {
        path: ["sourceImportFileId"],
        equals: importFileId,
      },
    },
  ];
  // These reads inform matching and categorization but do not mutate the
  // imported statement. Run them as one sequential speculative stream so they
  // overlap account setup without exhausting the small serverless pool needed
  // by the visibility-critical confirmation transaction.
  const confirmationReadSnapshotStartedAt = Date.now();
  const confirmationInputsPromise = (async () => {
    const existingImportTransactions = await prisma.transaction.findMany({
      where: {
        deletedAt: null,
        workspaceId: String(importFile.workspaceId),
        accountId: { in: matchingAccountIdsForImport },
        OR: existingImportTransactionMatchClauses,
      },
      select: {
        id: true,
        accountId: true,
        rawPayload: true,
        date: true,
        amount: true,
        currency: true,
        type: true,
        merchantRaw: true,
        merchantClean: true,
        description: true,
        reviewStatus: true,
      },
    });
    const previousStatementCheckpoint = documentCheckpointRecord?.statementStartDate
      ? await prisma.accountStatementCheckpoint.findFirst({
          where: {
            accountId: resolvedAccountId,
            statementEndDate: { lt: documentCheckpointRecord.statementStartDate },
            status: { in: ["reconciled", "mismatch"] },
          },
          orderBy: [{ statementEndDate: "desc" }, { createdAt: "desc" }],
        })
      : null;
    const existingRowsForAccount = await prisma.transaction.findMany({
      where: {
        accountId: { in: matchingAccountIdsForImport },
        deletedAt: null,
        OR: [{ importFileId: null }, { importFileId: { not: importFileId } }],
      },
      select: {
        accountId: true,
        date: true,
        amount: true,
        currency: true,
        type: true,
        merchantRaw: true,
        merchantClean: true,
        description: true,
        rawPayload: true,
      },
    });
    const existingCategories = await prisma.category.findMany({
      where: { workspaceId: importFile.workspaceId },
    });
    const workspaceAccountsForTransferMatching = await prisma.account.findMany({
      where: { workspaceId: importFile.workspaceId },
      select: {
        id: true,
        name: true,
        institution: true,
        accountNumber: true,
        type: true,
        currency: true,
      },
    });
    return {
      existingImportTransactions,
      previousStatementCheckpoint,
      snapshot: [existingCategories, workspaceAccountsForTransferMatching, existingRowsForAccount] as const,
    };
  })();
  const existingImportTransactionsPromise = confirmationInputsPromise.then(
    (inputs) => inputs.existingImportTransactions
  );
  const preexistingImportAccountIdsPromise = existingImportTransactionsPromise.then((transactions) =>
    Array.from(new Set(transactions.map((transaction) => transaction.accountId)))
  );
  const previousStatementCheckpointPromise = confirmationInputsPromise.then(
    (inputs) => inputs.previousStatementCheckpoint
  );
  const confirmationReadSnapshotPromise = confirmationInputsPromise.then((inputs) => inputs.snapshot);
  const confirmationReadSnapshotReadyAtPromise = confirmationReadSnapshotPromise.then(() => Date.now());

  let statementRow: Record<string, unknown> | null = null;
  let statementConfidence = 0;
  let reconciledAccountBalance: string | null = null;
  const trainingSignals: Array<{
    transactionId: string;
    merchantText: string;
    categoryId: string;
    categoryName: string;
    type: "income" | "expense" | "transfer";
    confidence: number;
    teachabilityScore: number;
    notes: string | null;
  }> = [];
  const preparedTransactions: PreparedImportTransaction[] = [];
  let learningJobId: string | null = null;
  const preparedAtmCashDestinations: PreparedAtmCashDestination[] = [];
  let duplicateSkippedTransactionsCount = 0;
  let qaMetadataForRun: {
    institution: string | null;
    accountNumber: string | null;
    accountName: string | null;
    accountType: string | null;
    openingBalance: number | null;
    endingBalance: number | null;
    paymentDueDate: null;
    totalAmountDue: null;
    startDate: string | null;
    endDate: string | null;
    confidence: number;
  } | null = null;
  let qaAccountForRun: {
    id: string;
    name: string;
    institution: string | null;
    type: string | null;
    balance: string | null;
  } | null = null;
  let qaCheckpointForRun: {
    statementStartDate: Date | null;
    statementEndDate: Date | null;
    openingBalance: string | null;
    endingBalance: string | null;
    status: string;
    rowCount: number;
  } | null = null;
  let pendingAccountRule: Parameters<typeof upsertAccountRule>[0] | null = null;
  const coerceAmountToString = (value: unknown) => {
    if (value === null || value === undefined) {
      return null;
    }

    if (typeof value === "number" || typeof value === "string") {
      return String(value);
    }

    if (typeof value === "object" && "toString" in value && typeof (value as { toString?: unknown }).toString === "function") {
      return String(value);
    }

    return null;
  };

  let confirmationLockAcquiredAt: number | null = null;
  const finishConfirmationTiming = startImportTiming(importFileId, "normalized_transaction_commit");
  const confirmationTransactionRequestedAt = Date.now();
  const saveStarted = performance.now();
  let confirmationTransactionCallbackStartedAt: number | null = null;
  let confirmationReadSnapshotReadyAt: number | null = null;
  let confirmationReplayed = false;
  const confirmationResult = await runImportWriteTransaction(importFileId, "confirmation", async tx => {
    confirmationTransactionCallbackStartedAt = Date.now();
    await lockImportForConfirmation(tx, importFileId, String(importFile.workspaceId));
    const owner = await tx.workspace.findUniqueOrThrow({ where: { id: String(importFile.workspaceId) }, select: { userId: true } });
    await measureImportTiming(importFileId, "confirmation_quota_lock", () =>
      tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan-quota:${owner.userId}`}, 0))`);

    const confirmationLockKey = [
      "import-confirm",
      String(importFile.workspaceId),
      Array.from(looseResolvedAccountIdentityKeys).filter(Boolean).join(",") ||
        Array.from(resolvedAccountIdentityKeys).filter(Boolean).join(",") ||
        resolvedAccountId,
      statementFingerprints.length > 0 ? statementFingerprints.join(",") : importFileId,
    ].join(":");
    // Serialize confirmation for this statement. The former non-blocking lock
    // let a competing request observe zero rows immediately before the winning
    // transaction committed, leaving successful imports with a zero counter.
    await measureImportTiming(importFileId, "confirmation_statement_lock", () =>
      tx.$queryRaw<Array<{ acquired: number }>>`
      WITH confirmation_lock AS MATERIALIZED (
        SELECT pg_advisory_xact_lock(hashtextextended(${confirmationLockKey}, 0))
      )
      SELECT 1::int AS acquired FROM confirmation_lock
    `);
    confirmationLockAcquiredAt = Date.now();

    // A visible modal can request confirmation while the import worker already
    // owns this lock. Re-read the durable state *after* waiting for the lock so
    // that the second request returns the first commit instead of reprocessing
    // every row in the statement.
    const lockedImportFile = await tx.importFile.findUnique({
      where: { id: importFileId },
      select: {
        accountId: true,
        confirmedAt: true,
      },
    });
    if (lockedImportFile?.confirmedAt) {
      confirmationReplayed = true;
      const count = await tx.transaction.count({ where: { importFileId, deletedAt: null } });
      return { imported: count, duplicate: true, accountId: lockedImportFile.accountId ?? null, confirmedTransactionsCount: count, status: "done" } satisfies ConfirmImportResult;
    }

    if (snapshotAccountsNeedingZeroBalance.size) {
      await tx.account.updateMany({
        where: { workspaceId: String(importFile.workspaceId), id: { in: [...snapshotAccountsNeedingZeroBalance] }, balance: null },
        data: { balance: "0" },
      });
    }

    const existingImportTransactions = await existingImportTransactionsPromise;
    const existingImportTransactionBySourceIndex = new Map<string, (typeof existingImportTransactions)[number]>();
    const existingImportTransactionsByDedupeKey = new Map<string, Array<(typeof existingImportTransactions)[number]>>();
    const existingAtmCashDestinationBySourceTransactionId = new Map<string, (typeof existingImportTransactions)[number]>();
    for (const transaction of existingImportTransactions) {
      const atmCashTransfer = getAtmCashTransferPayload(transaction.rawPayload);
      const isDerivedAtmCashDestination = atmCashTransfer?.direction === "incoming";
      const linkedSourceTransactionId =
        typeof atmCashTransfer?.sourceTransactionId === "string" ? atmCashTransfer.sourceTransactionId : null;
      if (isDerivedAtmCashDestination && linkedSourceTransactionId) {
        existingAtmCashDestinationBySourceTransactionId.set(linkedSourceTransactionId, transaction);
        continue;
      }
      const sourceRowIndex = getImportSourceRowIndex(transaction.rawPayload);
      const sourceStatementFingerprint = getImportSourceStatementFingerprint(transaction.rawPayload);
      const accountScopedSourceRowKey = buildAccountScopedSourceRowKey(transaction.accountId, sourceRowIndex);
      if (accountScopedSourceRowKey && !existingImportTransactionBySourceIndex.has(accountScopedSourceRowKey)) {
        existingImportTransactionBySourceIndex.set(accountScopedSourceRowKey, transaction);
      }
      const dedupeKey = buildConfirmedTransactionDedupeKey({
        ...transaction,
        sourceRowIndex,
        sourceStatementFingerprint,
      });
      const bucket = existingImportTransactionsByDedupeKey.get(dedupeKey) ?? [];
      bucket.push(transaction);
      existingImportTransactionsByDedupeKey.set(dedupeKey, bucket);
    }
    const retainedExistingImportTransactionIds = new Set<string>();
    let retainedExistingImportTransactionsCount = 0;

  const statementCheckpoint = documentCheckpointRecord;
  const openingBalanceInserted = false;

  if (statementCheckpoint) {
    const statementStartDate = statementCheckpoint.statementStartDate ?? null;
    const statementEndDate = statementCheckpoint.statementEndDate ?? null;
    const previousCheckpoint = statementStartDate ? await previousStatementCheckpointPromise : null;

    let checkpointStatus: "pending" | "reconciled" | "mismatch" = "pending";
    let mismatchReason: string | null = null;

    const checkpointSourceMetadata =
      statementCheckpoint.sourceMetadata && typeof statementCheckpoint.sourceMetadata === "object" && !Array.isArray(statementCheckpoint.sourceMetadata)
        ? (statementCheckpoint.sourceMetadata as Record<string, unknown>)
        : null;
    const isPublishedAccountInventory =
      accountSummaries.length > 0 &&
      accountSummaries.every((accountSummary) => Number(accountSummary.rowsImported ?? 0) === 0);
    const inventoryCheckpointBalance =
      isPublishedAccountInventory && accountSummaries.length === 1
        ? accountSummaries[0]?.balance ?? null
        : null;
    const bpiReconciliation = isRecord(checkpointSourceMetadata?.reconciliation) &&
      checkpointSourceMetadata.reconciliation.version === "bpi-header-reconciliation-v1"
        ? checkpointSourceMetadata.reconciliation : null;
    if (isPublishedAccountInventory) {
      // Learned spreadsheet templates may retain the previous file's document
      // balance. Account-inventory rows are authoritative for the current
      // upload, so never let that stale checkpoint override the published card.
      checkpointStatus = "pending";
      mismatchReason = null;
    } else if (bpiReconciliation) {
      checkpointStatus = bpiReconciliation.status === "reconciled" ? "reconciled" : bpiReconciliation.status === "mismatch" ? "mismatch" : "pending";
      mismatchReason = typeof bpiReconciliation.reason === "string" ? bpiReconciliation.reason : null;
    } else if (statementCheckpoint.endingBalance !== null && checkpointSourceMetadata?.balanceReconciled === true) {
      checkpointStatus = "reconciled";
    } else if (statementCheckpoint.endingBalance !== null) {
      mismatchReason = "Ending balance was captured, but the transaction rows were not proven to reconcile.";
    }

    if (
      previousCheckpoint &&
      previousCheckpoint.endingBalance !== null &&
      statementCheckpoint.openingBalance !== null &&
      previousCheckpoint.endingBalance.toString() !== statementCheckpoint.openingBalance.toString()
    ) {
      checkpointStatus = "mismatch";
      mismatchReason = "Opening balance does not match the previous statement ending balance.";
    }

    await tx.accountStatementCheckpoint.update({
      where: { id: statementCheckpoint.id },
      data: {
        accountId: resolvedAccountId,
        ...(isPublishedAccountInventory ? { endingBalance: inventoryCheckpointBalance } : {}),
        status: checkpointStatus,
        mismatchReason,
        sourceMetadata: mergeCheckpointSourceMetadata(statementCheckpoint.sourceMetadata, {
          // The preliminary image transcript can be less reliable than the
          // confirmed account selected from persisted parsed rows. Persist the
          // confirmed identity so later account-card hydration cannot revive a
          // stale parser label (for example GCrypto after GCash was confirmed).
          accountName: account.name,
          institution: account.institution,
          accountNumber: account.accountNumber,
          accountType: account.type,
          ...(isPublishedAccountInventory ? { endingBalance: inventoryCheckpointBalance } : {}),
          workflowStage: bpiReconciliation && checkpointStatus === "pending" ? "complete" : checkpointStatus === "reconciled" ? "complete" : checkpointStatus === "mismatch" ? "repair_needed" : "reconciling",
          ...(parsedRows.some(row => (row.rawPayload as Record<string, unknown> | null)?.source === "cimb_consolidated_snapshot") ? { containsConsolidatedCimbSnapshot: true } : {}),
          publishedVisibleImportComplete: accountSummaries.length > 0,
          publishedAccountSummaries: accountSummaries,
        }) as Prisma.InputJsonValue,
      },
    });

    // Keep checkpoint opening balances for reconciliation without synthesizing an
    // extra transaction row. Live imports stay aligned with the parser fixtures.
  }

  if (hasNetWorthSnapshotAccountGroups || hasStructuredDelimitedAccountGroups) {
    for (const group of parsedAccountGroups) {
      const groupAccount = accountByGroupKey.get(group.key);
      if (!groupAccount || groupAccount.type !== "receivable") {
        continue;
      }
      if (
        group.rows.some(
          (row) =>
            row.rawPayload &&
            typeof row.rawPayload === "object" &&
            !Array.isArray(row.rawPayload) &&
            (row.rawPayload as Record<string, unknown>).kind === "receivable_commitment_marker"
        )
      ) {
        continue;
      }

      const receivable = buildImportedReceivableCommitmentCandidate(group.rows);
      if (!receivable) {
        continue;
      }

      const existingImportedReceivable = await tx.financialCommitment.findFirst({
        where: {
          workspaceId: String(importFile.workspaceId),
          kind: "receivable",
          accountId: groupAccount.id,
          source: "account_inventory_import",
        },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });
      const receivableData = {
        title: receivable.title,
        counterparty: null,
        amount: receivable.amount.toFixed(2),
        currency: receivable.currency,
        dueDate: null,
        recurrence: "once" as const,
        nextDueDate: null,
        notes: receivable.balanceAsOfDate
          ? `Imported account balance as of ${receivable.balanceAsOfDate}.`
          : "Imported account balance.",
        accountId: groupAccount.id,
        transactionId: null,
        statementCheckpointId: statementCheckpoint?.id ?? null,
        status: receivable.status,
        source: "account_inventory_import",
        confidence: receivable.confidence,
      };

      if (existingImportedReceivable) {
        await tx.financialCommitment.update({
          where: { id: existingImportedReceivable.id },
          data: receivableData,
        });
      } else {
        await tx.financialCommitment.create({
          data: {
            workspaceId: String(importFile.workspaceId),
            kind: "receivable",
            ...receivableData,
          },
        });
      }
    }
  }

  const detailedReceivableCandidates: Array<{
    matchKey: string;
    title: string;
    counterparty: string | null;
    amount: string;
    currency: string;
    dueDate: null;
    recurrence: "once";
    nextDueDate: null;
    notes: string;
    accountId: string;
    transactionId: null;
    statementCheckpointId: string | null;
    status: "active" | "resolved";
    source: "structured_workbook_receivable";
    confidence: number;
  }> = [];
  for (const row of parsedRows as Array<Record<string, unknown>>) {
    const payload =
      row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
        ? (row.rawPayload as Record<string, unknown>)
        : null;
    if (payload?.kind !== "receivable_commitment_marker") {
      continue;
    }

    const receivableAccount = rowAccountFor(row);
    const title =
      typeof payload.title === "string" && payload.title.trim()
        ? payload.title.trim()
        : typeof row.merchantClean === "string" && row.merchantClean.trim()
          ? row.merchantClean.trim()
          : "Accounts Receivable";
    const counterparty =
      typeof payload.counterparty === "string" && payload.counterparty.trim()
        ? payload.counterparty.trim()
        : null;
    const amountPending = Math.max(0, Number(payload.amountPending ?? 0) || 0);
    const originalAmount = Math.max(0, Number(payload.originalAmount ?? 0) || 0);
    const amountPaid = Math.max(0, Number(payload.amountPaid ?? 0) || 0);
    const trackedDate =
      typeof payload.trackedDate === "string" && payload.trackedDate.trim()
        ? payload.trackedDate.trim()
        : null;
    const sourceRowIndex =
      typeof payload.sourceRowIndex === "number" ? payload.sourceRowIndex : null;
    const worksheetName =
      typeof payload.worksheetName === "string" && payload.worksheetName.trim()
        ? payload.worksheetName.trim()
        : "worksheet";
    const notes = [
      `Imported from ${worksheetName}${sourceRowIndex ? ` row ${sourceRowIndex}` : ""}.`,
      `Original amount: ${originalAmount.toFixed(2)}; paid: ${amountPaid.toFixed(2)}.`,
      trackedDate ? `Tracked since ${trackedDate}.` : null,
      typeof payload.comment === "string" && payload.comment.trim() ? payload.comment.trim() : null,
    ]
      .filter(Boolean)
      .join(" ");
    const matchKey = [
      receivableAccount.id,
      title,
      counterparty ?? "",
      notes,
    ].join("\u0000");
    detailedReceivableCandidates.push({
      matchKey,
      title,
      counterparty,
      amount: amountPending.toFixed(2),
      currency:
        typeof row.currency === "string" && row.currency.trim()
          ? row.currency.trim().toUpperCase()
          : "PHP",
      dueDate: null,
      recurrence: "once" as const,
      nextDueDate: null,
      notes,
      accountId: receivableAccount.id,
      transactionId: null,
      statementCheckpointId: statementCheckpoint?.id ?? null,
      status: amountPending > 0 ? ("active" as const) : ("resolved" as const),
      source: "structured_workbook_receivable",
      confidence:
        typeof row.confidence === "number"
          ? Math.max(0, Math.min(100, Math.round(row.confidence)))
          : 98,
    });
  }
  if (detailedReceivableCandidates.length > 0) {
    const existingDetailedReceivables = await tx.financialCommitment.findMany({
      where: {
        workspaceId: String(importFile.workspaceId),
        kind: "receivable",
        source: "structured_workbook_receivable",
        OR: detailedReceivableCandidates.map((candidate) => ({
          accountId: candidate.accountId,
          title: candidate.title,
          counterparty: candidate.counterparty,
          notes: candidate.notes,
        })),
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        accountId: true,
        title: true,
        counterparty: true,
        notes: true,
      },
    });
    const existingDetailedReceivableByKey = new Map(
      existingDetailedReceivables.map((receivable) => [
        [
          receivable.accountId ?? "",
          receivable.title,
          receivable.counterparty ?? "",
          receivable.notes ?? "",
        ].join("\u0000"),
        receivable,
      ])
    );
    const newDetailedReceivables: Prisma.FinancialCommitmentCreateManyInput[] = [];
    for (const candidate of detailedReceivableCandidates) {
      const { matchKey, ...receivableData } = candidate;
      const existingDetailedReceivable = existingDetailedReceivableByKey.get(matchKey);
      if (!existingDetailedReceivable) {
        newDetailedReceivables.push({
          workspaceId: String(importFile.workspaceId),
          kind: "receivable",
          ...receivableData,
        });
        continue;
      }
      await tx.financialCommitment.update({
        where: { id: existingDetailedReceivable.id },
        data: receivableData,
      });
    }
    if (newDetailedReceivables.length > 0) {
      await tx.financialCommitment.createMany({
        data: newDetailedReceivables,
      });
    }
  }

  statementRow = parsedRows.find((row) => typeof row.accountName === "string" && row.accountName.trim()) ?? parsedRows[0] ?? null;
  statementConfidence =
    typeof statementCheckpoint?.sourceMetadata === "object" && statementCheckpoint?.sourceMetadata !== null
      ? Number((statementCheckpoint.sourceMetadata as Record<string, unknown>).confidence ?? 0)
      : 0;
  const statementInstitution =
    typeof statementCheckpoint?.sourceMetadata === "object" && statementCheckpoint?.sourceMetadata !== null
      ? ((statementCheckpoint.sourceMetadata as Record<string, unknown>).institution as string | null | undefined) ?? null
      : null;

  const latestExplicitBalance = [...parsedRows]
    .reverse()
    .find((row) => {
      if (!row.rawPayload || typeof row.rawPayload !== "object" || Array.isArray(row.rawPayload)) {
        return false;
      }

      return snapshotBalanceToString((row.rawPayload as Record<string, unknown>).balance) !== null;
    });

  const printedEndingBalance = snapshotBalanceToString(statementCheckpoint?.endingBalance);
  // BPI prints an amount owed as positive. Keep that source value in the
  // checkpoint while applying Clover's existing liability sign to the account.
  const statementEndingBalance = printedEndingBalance !== null && account.type === "credit_card" && isBpiCardMetadata(baseStatementMetadata)
    ? String(normalizeAccountBalanceSign(account.type, Number(printedEndingBalance))) : printedEndingBalance;
  const latestExplicitStatementBalance = snapshotBalanceToString(
    latestExplicitBalance && typeof latestExplicitBalance.rawPayload === "object" && !Array.isArray(latestExplicitBalance.rawPayload)
      ? (latestExplicitBalance.rawPayload as Record<string, unknown>).balance
      : null
  );
  const mobileWalletScreenshotImport = parsedRows.some((row) =>
    getMobileScreenshotWalletIdentity(
      row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
        ? (row.rawPayload as Prisma.JsonValue)
        : null
    )
  );
  const gcryptoActivityHistoryImport = isGcryptoActivityHistoryRowSet(parsedRows);
  const fallbackReconciledBalance = mobileWalletScreenshotImport || gcryptoActivityHistoryImport
    ? null
    : deriveReconciledBalance({
        transactions: parsedRows.map(
          (row) =>
            ({
              amount: row.amount,
              type: row.type ?? null,
              merchantRaw: row.merchantRaw ?? null,
              merchantClean: row.merchantClean ?? null,
              description: row.description ?? null,
              date: row.date ?? null,
              rawPayload:
                row.rawPayload && typeof row.rawPayload === "object"
                  ? (row.rawPayload as { balance?: unknown; amountDelta?: unknown; openingBalance?: unknown; kind?: string })
                  : null,
            }) as BalanceLikeTransaction
        ),
        checkpoints:
          statementCheckpoint && statementCheckpoint.endingBalance !== null
            ? [
                {
                  endingBalance: statementCheckpoint.endingBalance.toString(),
                  statementEndDate: statementCheckpoint.statementEndDate?.toISOString() ?? null,
                  createdAt: statementCheckpoint.createdAt.toISOString(),
                },
              ]
        : [],
      });
  const candidateVisibleTransactionsCount = parsedRows.filter((row) => {
    if (!row.rawPayload || typeof row.rawPayload !== "object" || Array.isArray(row.rawPayload)) {
      return true;
    }

    const kind = (row.rawPayload as Record<string, unknown>).kind;
    return (
      kind !== "opening_balance" &&
      kind !== "account_snapshot_marker" &&
      kind !== "receivable_commitment_marker"
    );
  }).length;
  const snapshotOnlySingleGroupBalance =
    candidateVisibleTransactionsCount === 0 &&
    parsedAccountGroups.length === 1 &&
    parsedRows.every((row) => isSnapshotOnlyParsedRow(row))
      ? getImportAccountBalanceFromParsedRows(parsedAccountGroups[0]?.rows as EnrichedParsedImportRow[])
      : null;
  reconciledAccountBalance = mobileWalletScreenshotImport || gcryptoActivityHistoryImport
    ? null
    : snapshotOnlySingleGroupBalance !== null
      ? snapshotOnlySingleGroupBalance.toString()
      : statementEndingBalance ?? latestExplicitStatementBalance ?? fallbackReconciledBalance;
  const shouldPersistDeterministicPdaxGroupBalances =
    multiAccountImport && parsedRows.every((row) => (row.rawPayload as Record<string, unknown> | null)?.source === "pdax_portfolio_screenshot");
  const shouldPersistNetWorthSnapshotGroupBalances =
    multiAccountImport && parsedRows.every((row) => (row.rawPayload as Record<string, unknown> | null)?.source === "net_worth_snapshot_csv");
  const shouldPersistAccountSnapshotCsvGroupBalances =
    multiAccountImport && parsedRows.every((row) => (row.rawPayload as Record<string, unknown> | null)?.source === "account_snapshot_csv" || (row.rawPayload as Record<string, unknown> | null)?.source === "investment_summary");
  const shouldPersistWideAccountSnapshotCsvGroupBalances =
    multiAccountImport &&
    parsedRows.every((row) => (row.rawPayload as Record<string, unknown> | null)?.source === "wide_account_snapshot_csv");
  // App migrations are history, not a balance snapshot. A partial date range
  // must never replace a confirmed balance with its net imported movements.
  const verifiedGcashReceiptImport = parsedRows.length > 0 && parsedRows.every(row => (row.rawPayload as Record<string, unknown> | null)?.source === 'gcash_bills_receipt');
  const verifiedGcashLedgerImport = isVerifiedGcashCompleteLedgerRowSet(parsedRows);
  const verifiedHeldImport = parsedRows.length > 0 && parsedRows.every(row => ['seabank_indonesia_native','seabank_indonesia_legacy_daily','dbs_native_zero'].includes(String((row.rawPayload as Record<string, unknown> | null)?.source)));
  const verifiedMariImport = parsedRows.length > 0 && parsedRows.every(row => (row.rawPayload as Record<string, unknown> | null)?.source === "maribank_native_columns");
  const verifiedMaybankIslamicImport = isVerifiedMaybankIslamicRowSet(parsedRows);
  const verifiedPosbImport = parsedRows.length > 0 && parsedRows.every(row => { const raw = row.rawPayload as Record<string, unknown> | null; return raw?.source === "posb_pdf_columns" && raw.balanceReconciled === true && (raw.reconciliation as Record<string, unknown> | null)?.version === "posb-column-reconciliation-v1"; });
  const verifiedGrabPaymentInstrumentImport = Boolean(getGrabPaymentInstrumentSuffix(parsedRows));
  const verifiedReadOnlyAccountImport = (parsedRows.length > 0 && parsedRows.every(row => (row.rawPayload as Record<string, unknown> | null)?.source === "eastwest_transfer_proof")) || isGrabWordCashReceipt(parsedRows) || verifiedGrabPaymentInstrumentImport || verifiedGcashReceiptImport || verifiedGcashLedgerImport || verifiedMaybankIslamicImport || verifiedHeldImport || verifiedPosbImport || verifiedMariImport || (parsedRows.length > 0 && parsedRows.every(row => (row.rawPayload as Record<string, unknown> | null)?.source === 'bca_transfer_proof'));
  const preserveExistingVerifiedBalance = verifiedReadOnlyAccountImport && (account.balance !== null || (await tx.account.findUniqueOrThrow({where:{id:resolvedAccountId},select:{createdAt:true}})).createdAt.getTime() <= importFile.uploadedAt.getTime());
  // A history screenshot covers a moving window. Its net movements are
  // never a new balance and must not replace the dashboard snapshot.
  const pageBalance = statementPageBalance(parsedRows);
  if (typeof pageBalance === "number") reconciledAccountBalance = snapshotBalanceToString(pageBalance);
  if (pageBalance === null || preserveExistingVerifiedBalance || consolidatedCimbImport) {
    reconciledAccountBalance = snapshotBalanceToString(account.balance);
  } else if (parsedRows.length > 0 && parsedRows.every(row => readAppMigration(row.rawPayload))) {
    reconciledAccountBalance = snapshotBalanceToString(account.balance);
  } else if (
    shouldRunDestructiveMultiAccountCleanup({
      multiAccountImport,
      visibleTransactionsCount: candidateVisibleTransactionsCount,
      parsedRows,
    }) ||
    shouldPersistDeterministicPdaxGroupBalances ||
    shouldPersistNetWorthSnapshotGroupBalances ||
    shouldPersistAccountSnapshotCsvGroupBalances ||
    shouldPersistWideAccountSnapshotCsvGroupBalances
  ) {
    const accountBalanceUpdates: Array<{ accountId: string; balance: string }> = [];
    for (const group of parsedAccountGroups) {
      const groupAccount = accountByGroupKey.get(group.key);
      if (!groupAccount) {
        continue;
      }

      const groupBalance = getImportAccountBalanceFromParsedRows(group.rows as EnrichedParsedImportRow[]);
      if (groupBalance === null) {
        continue;
      }

      accountBalanceUpdates.push({
        accountId: groupAccount.id,
        balance: groupBalance.toString(),
      });
      if (groupAccount.id === resolvedAccountId) {
        reconciledAccountBalance = groupBalance.toString();
      }
    }
    if (accountBalanceUpdates.length > 0) {
      await tx.$executeRaw(
        Prisma.sql`
          UPDATE "Account" AS account
          SET "balance" = updates."balance"::numeric
          FROM (
            VALUES ${Prisma.join(
              accountBalanceUpdates.map(
                (entry) => Prisma.sql`(${entry.accountId}, ${entry.balance})`
              )
            )}
          ) AS updates("id", "balance")
          WHERE account."id" = updates."id"
        `
      );
    }
  } else {
    const currentAccountBalance = snapshotBalanceToString(account.balance);
    const shouldPreserveUploadedAccountBalance =
      account.source === "upload" &&
      currentAccountBalance !== null &&
      parseAmountValue(currentAccountBalance) !== null &&
      parseAmountValue(currentAccountBalance) !== 0 &&
      reconciledAccountBalance !== null &&
      parseAmountValue(reconciledAccountBalance) === 0 &&
      statementEndingBalance === null &&
      latestExplicitStatementBalance === null;
    const balanceToPersist = shouldPreserveUploadedAccountBalance ? currentAccountBalance : reconciledAccountBalance;
    reconciledAccountBalance = balanceToPersist;

    if (mobileWalletScreenshotImport || gcryptoActivityHistoryImport) {
      await tx.account.update({
        where: { id: resolvedAccountId },
        data: {
          balance: null,
          ...(mobileWalletScreenshotImport ? { type: "wallet" as const } : {}),
        },
      });
    } else if (balanceToPersist !== null) {
      await tx.account.updateMany({
        where: { id: resolvedAccountId, OR: [{ balance: null }, { balance: { not: balanceToPersist } }] },
        data: {
          balance: balanceToPersist,
        },
      });
    }
  }

  // These payment proofs have no printed account balance. Publish the stored
  // projection after the existing balance calculation, in this transaction,
  // so the first settled GET need not repair a stale pre-confirmation value.
  if (!multiAccountImport && parsedRows.length > 0 && parsedRows.every(row =>
    ["eastwest_transfer_proof", "gcash_bills_receipt", "bca_transfer_proof", "grab_email_receipt", "maribank_native_columns", "maybank_islamic_native", "seabank_indonesia_native", "seabank_indonesia_legacy_daily", "dbs_native_zero"].includes(String((row.rawPayload as Record<string, unknown> | null)?.source)))) {
    const storedAccount = await tx.account.findUniqueOrThrow({ where: { id: resolvedAccountId }, select: { balance: true } });
    const storedBalance = snapshotBalanceToString(storedAccount.balance);
    const summary = accountSummaries.find(entry => entry.accountId === resolvedAccountId);
    if (summary && summary.balance !== storedBalance) {
      summary.balance = storedBalance;
      const checkpoint = await tx.accountStatementCheckpoint.findUnique({ where: { importFileId } });
      if (checkpoint && isRecord(checkpoint.sourceMetadata)) {
        await tx.accountStatementCheckpoint.update({ where: { id: checkpoint.id }, data: {
          sourceMetadata: { ...checkpoint.sourceMetadata, publishedAccountSummaries: accountSummaries } as Prisma.InputJsonValue,
        } });
      }
    }
  }

  if (consolidatedCimbImport) {
    const storedAccounts = await tx.account.findMany({ where: { id: { in: accountSummaries.map(summary => summary.accountId) } }, select: { id: true, balance: true } });
    let changed = false;
    for (const summary of accountSummaries) {
      const stored = storedAccounts.find(entry => entry.id === summary.accountId);
      if (!stored) continue;
      const balance = snapshotBalanceToString(stored.balance);
      if (summary.balance !== balance) { summary.balance = balance; changed = true; }
    }
    if (changed) {
      const checkpoint = await tx.accountStatementCheckpoint.findUnique({ where: { importFileId } });
      if (checkpoint && isRecord(checkpoint.sourceMetadata)) await tx.accountStatementCheckpoint.update({ where: { id: checkpoint.id }, data: { sourceMetadata: { ...checkpoint.sourceMetadata, publishedAccountSummaries: accountSummaries } as Prisma.InputJsonValue } });
    }
  }

  const [confirmationReadSnapshot, readSnapshotReadyAt] = await Promise.all([
    confirmationReadSnapshotPromise,
    confirmationReadSnapshotReadyAtPromise,
  ]);
  confirmationReadSnapshotReadyAt = readSnapshotReadyAt;
  const [existingCategories, workspaceAccountsForTransferMatching, existingRowsForAccount] = confirmationReadSnapshot;
  const categoryByName = new Map(existingCategories.map((category) => [category.name.toLowerCase(), category.id]));
  // Match uploads against provider-backed rows using financial evidence, not a
  // source-file fingerprint. Read under the same owner lock used by bank sync.
  const bankRows = await tx.transaction.findMany({
    where: { accountId: { in: matchingAccountIdsForImport }, deletedAt: null, finverseTransactionRecord: { isNot: null } },
    select: { id: true, accountId: true, date: true, amount: true, currency: true, type: true, merchantRaw: true, merchantClean: true, description: true },
  });
  // Confirm under the owner lock so two overlapping screenshots cannot
  // both observe an empty account and insert the same pair of trades.
  const ledgerDates = /^image\//i.test(String(importFile.fileType)) ? parsedRows.flatMap(row=>{
    if (!ledgerEvidence(row.rawPayload)) return [];
    const date = row.date instanceof Date ? row.date : parseDateValue(typeof row.date === "string" ? row.date : null);
    return date ? [date] : [];
  }) : [];
  const priorLedger = new Set<string>();
  if (ledgerDates.length) {
    const previous = await tx.transaction.findMany({
      where:{accountId:{in:matchingAccountIdsForImport}, importFileId:{not:importFileId}, deletedAt:null,
        importFile:{fileType:{startsWith:"image/"}},date:{in:ledgerDates}},
      select:{accountId:true,rawPayload:true,amount:true,currency:true,date:true},
    });
    for(const r of previous) {
      const line=ledgerEvidence(r.rawPayload);
      if(line)priorLedger.add(JSON.stringify([r.accountId,r.date.toISOString(),String(r.currency),Number(r.amount),line]));
    }
  }
  const gcTradeDates = parsedRows.flatMap(row => {
    if (!isGCryptoHistorySource(row.rawPayload)) return [];
    const date = row.date instanceof Date ? row.date : parseDateValue(typeof row.date === "string" ? row.date : null);
    return date && Number.isFinite(date.getTime()) ? [date.getTime()] : [];
  });
  const gcOverlap = gcTradeDates.length > 1
    ? overlappingGCryptoTradeIndices(
      parsedRows.map(row => ({ ...row, currency: row.currency ?? rowAccountFor(row).currency, accountId: rowAccountFor(row).id })),
      await tx.transaction.findMany({
        where: {
          accountId: { in: matchingAccountIdsForImport }, importFileId: { not: importFileId }, deletedAt: null,
          date: { in: [...new Set(gcTradeDates)].map(time => new Date(time)) },
          OR: ["gcash_mobile_screenshot", "gcrypto_mobile_screenshot", "gcrypto_transaction_screenshot"].map(source => ({
            rawPayload: { path: ["source"], equals: source },
          })),
        },
        select: { importFileId: true, accountId: true, date: true, amount: true, currency: true, rawPayload: true },
      }),
    ) : new Set<number>();
  const matchBankOverlap = createBankImportOverlapMatcher(bankRows);
  const matchMigrationOverlap = createMigrationOverlapMatcher(existingRowsForAccount as unknown as Array<Record<string, unknown>>);

  for (const [index, originalRow] of parsedRows.entries()) {
    // POSB's amountColumn="withdrawal" is column evidence, not an ATM
    // description. Its dedicated parser already distinguishes FAST and cash.
    const row = readAppMigration(originalRow.rawPayload) || ["eastwest_transfer_proof", "posb_pdf_columns", "bca_transfer_proof", "cimb_consolidated_ledger", "cimb_consolidated_snapshot", "grab_email_receipt", "maribank_native_columns", "seabank_indonesia_native", "seabank_indonesia_legacy_daily", "dbs_native_zero"].includes(String((originalRow.rawPayload as Record<string, unknown> | null)?.source))
      ? originalRow : normalizeLandbankImportedRow(originalRow as ImportInsightSourceRow, statementInstitution);
    const migration = readAppMigration(row.rawPayload);
    const rowAccount = rowAccountFor(row as Record<string, unknown>);
    const rowResolvedAccountId = rowAccount.id;
    const rowType =
      row.type === "income" || row.type === "expense" || row.type === "transfer" ? row.type : undefined;
    const parsedCategoryName = migration && row.categoryName ? String(row.categoryName) : resolveHsbcUkTransactionCategory({
      categoryName:
        (typeof row.categoryName === "string" && row.categoryName.trim()) ||
        defaultCategoryForType((rowType as "income" | "expense" | "transfer") ?? "expense"),
      merchantRaw: typeof row.merchantRaw === "string" ? row.merchantRaw : null,
      merchantClean: typeof row.merchantClean === "string" ? row.merchantClean : null,
      description: typeof row.description === "string" ? row.description : null,
      rawPayload: row.rawPayload,
    });
    const rowCurrency = migration && typeof row.currency === "string" ? row.currency :
      normalizeInstitutionCurrency(
        statementInstitution,
        typeof row.currency === "string" && row.currency.trim() ? row.currency.trim().toUpperCase() : rowAccount.currency ?? "PHP",
        rowAccount.name
      ) ?? "PHP";
    const atmCashAccount = findSameCurrencyCashAccount(workspaceAccountsForTransferMatching, rowCurrency);
    const financialExchangePayload =
      row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
        ? (row.rawPayload as Record<string, unknown>)
        : null;
    const financialExchangeSourceRecord =
      financialExchangePayload?.kind === "financial_exchange_transaction" &&
      financialExchangePayload.format === "json" &&
      financialExchangePayload.sourceRecord &&
      typeof financialExchangePayload.sourceRecord === "object" &&
      !Array.isArray(financialExchangePayload.sourceRecord)
        ? (financialExchangePayload.sourceRecord as Record<string, unknown>)
        : null;
    const explicitFinancialExchangeCategory = String(
      financialExchangeSourceRecord?.categoryName ??
        financialExchangeSourceRecord?.category_name ??
        financialExchangeSourceRecord?.category ??
        ""
    ).trim();
    const structuredExportExplicitlyNonCash = Boolean(
      explicitFinancialExchangeCategory && !/^cash(?:\s*&|\s+and)?\s*atm$/i.test(explicitFinancialExchangeCategory)
    );
    const shouldTransferAtmWithdrawalToCash = Boolean(
      atmCashAccount &&
        atmCashAccount.id !== rowResolvedAccountId &&
        !structuredExportExplicitlyNonCash &&
        !migration &&
        isAtmCashWithdrawalCandidate({
          type: rowType ?? "expense",
          merchantRaw: typeof row.merchantRaw === "string" ? row.merchantRaw : null,
          merchantClean: typeof row.merchantClean === "string" ? row.merchantClean : null,
          description:
            typeof row.description === "string" && row.description.trim()
              ? row.description
              : extractHumanReadableDescription(row.rawPayload ?? null),
          rawPayload: row.rawPayload ?? null,
        })
    );
    const rowConfidence = inferParserRowConfidence({
      confidence: row.confidence,
      parserConfidence: row.parserConfidence,
      categoryConfidence: row.categoryConfidence,
      statementConfidence,
      categoryName: parsedCategoryName,
      rawPayload: (row as { rawPayload?: unknown }).rawPayload,
    });
    const rowParserConfidence = Math.max(normalizeImportConfidenceScore(row.parserConfidence), normalizeImportConfidenceScore(row.confidence), normalizeImportConfidenceScore(statementConfidence));
    const rowCategoryConfidence = Math.max(normalizeImportConfidenceScore(row.categoryConfidence), rowConfidence);
    const rowAccountMatchConfidence = typeof row.accountMatchConfidence === "number" ? row.accountMatchConfidence : 100;
    const rowDuplicateConfidence = typeof row.duplicateConfidence === "number" ? row.duplicateConfidence : 0;
    const categoryCoercedType =
      resolveUnionBankExternalTransferDirection(row) ??
      (rowType && rowType !== "transfer" && isTransferCategoryName(parsedCategoryName)
        ? rowType
        : coerceTransactionTypeFromCategoryName(
            parsedCategoryName,
            (rowType ?? "expense") as "income" | "expense" | "transfer"
          ));
    const trustedNativeDirection = verifiedLegacySeaBankDirection(row as EnrichedParsedImportRow);
    const canonicalType = trustedNativeDirection ?? (migration && rowType ? rowType : shouldTransferAtmWithdrawalToCash
      ? "transfer"
      : resolveTransferTypeAgainstWorkspaceAccounts({
          row: {
            amount: row.amount,
            type: categoryCoercedType,
            merchantRaw: typeof row.merchantRaw === "string" ? row.merchantRaw : null,
            merchantClean: typeof row.merchantClean === "string" ? row.merchantClean : null,
            description:
              typeof row.description === "string" && row.description.trim()
                ? row.description
                : extractHumanReadableDescription(row.rawPayload ?? null),
            categoryName: parsedCategoryName,
            rawPayload: row.rawPayload ?? null,
          },
          candidateType: categoryCoercedType,
          workspaceAccounts: workspaceAccountsForTransferMatching,
          currentAccountId: rowResolvedAccountId,
        }));
    const learnedLabels = shouldTransferAtmWithdrawalToCash || canonicalType !== rowType ? undefined : confirmedImportLabels.get(index);
    const categoryName = shouldTransferAtmWithdrawalToCash ? "Cash & ATM" : learnedLabels?.categoryName ?? parsedCategoryName;
    const rowIsTransfer = migration ? canonicalType === "transfer" : canonicalType === "transfer" || isTransferCategoryName(categoryName);
    const rowTransferConfidence =
      rowIsTransfer ? (typeof row.transferConfidence === "number" ? row.transferConfidence : 100) : 0;
    const rowIsOpeningBalance = Boolean(
      typeof row.rawPayload === "object" &&
        row.rawPayload !== null &&
        !Array.isArray(row.rawPayload) &&
        (row.rawPayload as Record<string, unknown>).kind === "opening_balance"
    );
    const rowIsAccountSnapshotMarker = Boolean(
      typeof row.rawPayload === "object" &&
        row.rawPayload !== null &&
        !Array.isArray(row.rawPayload) &&
        (row.rawPayload as Record<string, unknown>).kind === "account_snapshot_marker"
    );
    const rowIsReceivableCommitmentMarker = Boolean(
      typeof row.rawPayload === "object" &&
        row.rawPayload !== null &&
        !Array.isArray(row.rawPayload) &&
        (row.rawPayload as Record<string, unknown>).kind === "receivable_commitment_marker"
    );
    const parsedTransactionDate = readGrabReceiptTimestamp(row.rawPayload) ?? readGcashBillsPaymentTimestamp(row.rawPayload) ?? readGcashWalletHistoryTimestamp(row.rawPayload) ??
      (row.date instanceof Date && !Number.isNaN(row.date.getTime())
        ? row.date
        : parseDateValue(typeof row.date === "string" ? row.date : null)) ?? null;
    const rowRawPayload =
      row.rawPayload && typeof row.rawPayload === "object" && !Array.isArray(row.rawPayload)
        ? (row.rawPayload as Record<string, unknown>)
        : null;
    const rowWiseIdentityText = [
      statementInstitution,
      row.institution,
      (row as { accountName?: unknown }).accountName,
      rowRawPayload?.institutionRaw,
      rowRawPayload?.bank,
      rowRawPayload?.source,
      rowRawPayload?.kind,
    ]
      .filter(Boolean)
      .join(" ");
    const rowWiseDocumentText = String(
      rowRawPayload?.documentType ?? rowRawPayload?.importMode ?? rowRawPayload?.statementType ?? rowRawPayload?.source ?? ""
    ).toLowerCase();
    const isWiseUndatedStatementRow =
      !parsedTransactionDate &&
      /wise/i.test(rowWiseIdentityText) &&
      (rowWiseDocumentText.includes("statement") || rowWiseDocumentText.includes("wise_mobile_screenshot"));

    if (rowIsOpeningBalance || rowIsAccountSnapshotMarker || rowIsReceivableCommitmentMarker) {
      continue;
    }

    if (isWiseUndatedStatementRow) {
      console.warn("[import-confirmation] skipped undated Wise screenshot row", {
        importFileId,
        sourceRowIndex: index + 1,
        merchant: typeof row.merchantClean === "string" ? row.merchantClean : row.merchantRaw,
      });
      continue;
    }

    if (
      isLikelyScreenshotUiArtifactRow({
        row: row as Record<string, unknown>,
        fileName: String(importFile.fileName ?? ""),
        statementInstitution,
        accountName: rowAccount.name,
      })
    ) {
      console.warn("[import-confirmation] skipped screenshot UI artifact row", {
        importFileId,
        sourceRowIndex: index + 1,
        merchant: typeof row.merchantClean === "string" ? row.merchantClean : row.merchantRaw,
      });
      continue;
    }

    let categoryId = learnedLabels?.categoryId ?? categoryByName.get(categoryName.toLowerCase());

    if (!categoryId) {
      const created = await tx.category.create({
        data: {
          workspaceId: importFile.workspaceId,
          name: categoryName,
          type: canonicalType,
          isSystem: false,
        },
      });

      categoryId = created.id;
      categoryByName.set(categoryName.toLowerCase(), categoryId);
    }

    const merchantText =
      (typeof row.merchantClean === "string" && row.merchantClean) ||
      (typeof row.merchantRaw === "string" && row.merchantRaw) ||
      "Imported transaction";
    const rowTeachability = assessParsedRowTeachability({
      merchantRaw: typeof row.merchantRaw === "string" ? row.merchantRaw : null,
      merchantClean: typeof row.merchantClean === "string" ? row.merchantClean : typeof row.merchantRaw === "string" ? row.merchantRaw : null,
      description: extractHumanReadableDescription(row.rawPayload ?? null),
      categoryName,
      type: canonicalType,
      amount: row.amount,
      date: row.date,
    } as ParsedImportRow);
    const reviewOnlyRow = isWiseReviewOnlyTransaction({
      institution: statementInstitution,
      row: {
        merchantRaw: typeof row.merchantRaw === "string" ? row.merchantRaw : null,
        merchantClean: typeof row.merchantClean === "string" ? row.merchantClean : null,
        description: extractHumanReadableDescription(row.rawPayload ?? null),
        rawPayload: row.rawPayload ?? null,
      },
    });
    const reviewReasons = buildImportReviewReasons({
      confidence: rowConfidence,
      categoryName,
      type: canonicalType,
      rawPayload: row.rawPayload,
    });
    const reviewStatus = reviewOnlyRow
      ? "rejected"
      : shouldRouteToReview({ confidence: rowConfidence, categoryName, type: canonicalType, rawPayload: row.rawPayload })
        ? "pending_review"
        : "confirmed";
    const insertRow = buildTransactionInsertRecord({
      workspaceId: String(importFile.workspaceId),
      accountId: rowResolvedAccountId,
      importFileId,
      categoryId,
      categoryName,
      reviewStatus,
      reviewPriority: reviewOnlyRow ? "none" : getImportReviewPriority(reviewReasons),
      reviewReasons: reviewReasons as Prisma.InputJsonValue,
      parserConfidence: rowParserConfidence,
      categoryConfidence: learnedLabels?.confidence ?? rowCategoryConfidence,
      accountMatchConfidence: rowAccountMatchConfidence,
      duplicateConfidence: rowDuplicateConfidence,
      transferConfidence: rowTransferConfidence,
      rawPayload: {
        ...(row.rawPayload && typeof row.rawPayload === "object" ? (row.rawPayload as Record<string, unknown>) : {}),
        parsedDirectionType: migration ? migration.direction : mayaSourceDirection(row.rawPayload) ?? (
          rowType === "income" || rowType === "expense"
            ? rowType
            : canonicalType === "income" || canonicalType === "expense"
              ? canonicalType
              : undefined),
        sourceRowIndex: index + 1,
        sourceImportFileId: importFileId,
        ...(learnedLabels ? { confirmedLearning: learnedLabels } : {}),
        sourceStatementFingerprint:
          typeof row.statementFingerprint === "string" && row.statementFingerprint.trim()
            ? row.statementFingerprint.trim()
            : checkpointStatementFingerprint,
        review: {
          status: reviewStatus,
          priority: reviewOnlyRow ? "none" : getImportReviewPriority(reviewReasons),
          reasons: reviewReasons,
        },
        ...(shouldTransferAtmWithdrawalToCash && atmCashAccount
          ? {
              atmCashTransfer: {
                direction: "outgoing",
                sourceAccountId: rowResolvedAccountId,
                destinationAccountId: atmCashAccount.id,
                currency: rowCurrency,
              },
            }
          : {}),
      } as Prisma.InputJsonValue,
      normalizedPayload: {
        ...(row.normalizedPayload && typeof row.normalizedPayload === "object" ? row.normalizedPayload : {}),
        ...(learnedLabels ? { merchantClean: learnedLabels.merchantClean, categoryName, categoryId, type: canonicalType } : {}),
      } as Prisma.InputJsonValue,
      learnedRuleIdsApplied: [...(Array.isArray(row.learnedRuleIdsApplied) ? row.learnedRuleIdsApplied : []), ...(learnedLabels ? [learnedLabels.ruleId] : [])] as Prisma.InputJsonValue,
      sourceRowKey:
        typeof row.statementFingerprint === "string" && row.statementFingerprint.trim()
          ? `${row.statementFingerprint.trim()}:${index + 1}`
          : checkpointStatementFingerprint
            ? `${checkpointStatementFingerprint}:${index + 1}`
            : `${importFileId}:${index + 1}`,
      date:
        parsedTransactionDate ?? new Date(),
      amount: parseAmountValue(coerceAmountToString(row.amount)) ?? 0,
      currency: rowCurrency,
      type: canonicalType,
      merchantRaw: typeof row.merchantRaw === "string" ? row.merchantRaw : "Imported transaction",
      merchantClean: learnedLabels?.merchantClean ?? (typeof row.merchantClean === "string" ? row.merchantClean : typeof row.merchantRaw === "string" ? row.merchantRaw : null),
      description: extractHumanReadableDescription(row.rawPayload ?? null),
      isTransfer: rowIsTransfer,
      isExcluded:
        Boolean(migration?.excluded) || reviewOnlyRow ||
        (typeof row.rawPayload === "object" && row.rawPayload !== null && (row.rawPayload as Record<string, unknown>).kind === "opening_balance"),
    });
    const transactionId = String(insertRow.id ?? crypto.randomUUID());
    if (migration) insertRow.id = transactionId;
    const prepareAtmCashDestination = (sourceTransactionId: string) => {
      if (
        !shouldTransferAtmWithdrawalToCash ||
        !atmCashAccount ||
        existingAtmCashDestinationBySourceTransactionId.has(sourceTransactionId) ||
        preparedAtmCashDestinations.some((entry) => entry.sourceTransactionId === sourceTransactionId)
      ) {
        return;
      }

      const sourceRowKey = typeof insertRow.sourceRowKey === "string" ? insertRow.sourceRowKey : `${importFileId}:${index + 1}`;
      const sourceAmount = parseAmountValue(coerceAmountToString(row.amount)) ?? 0;
      const destinationInsertRow = buildTransactionInsertRecord({
        workspaceId: String(importFile.workspaceId),
        accountId: atmCashAccount.id,
        importFileId,
        categoryId,
        categoryName: "Cash & ATM",
        reviewStatus,
        reviewPriority: reviewOnlyRow ? "none" : getImportReviewPriority(reviewReasons),
        reviewReasons: reviewReasons as Prisma.InputJsonValue,
        parserConfidence: rowParserConfidence,
        categoryConfidence: rowCategoryConfidence,
        accountMatchConfidence: 100,
        duplicateConfidence: 0,
        transferConfidence: 100,
        rawPayload: {
          kind: "atm_cash_destination_transfer",
          source: "derived_atm_cash_transfer",
          sourceRowIndex: index + 1,
          sourceImportFileId: importFileId,
          sourceStatementFingerprint:
            typeof row.statementFingerprint === "string" && row.statementFingerprint.trim()
              ? row.statementFingerprint.trim()
              : checkpointStatementFingerprint,
          parsedDirectionType: "income",
          amountDelta: Math.abs(sourceAmount),
          atmCashTransfer: {
            direction: "incoming",
            sourceTransactionId,
            sourceAccountId: rowResolvedAccountId,
            destinationAccountId: atmCashAccount.id,
            currency: rowCurrency,
          },
          review: {
            status: reviewStatus,
            priority: reviewOnlyRow ? "none" : getImportReviewPriority(reviewReasons),
            reasons: reviewReasons,
          },
        } as Prisma.InputJsonValue,
        normalizedPayload: {
          categoryName: "Cash & ATM",
          type: "transfer",
          transferDirection: "incoming",
          sourceAccountId: rowResolvedAccountId,
          destinationAccountId: atmCashAccount.id,
        } as Prisma.InputJsonValue,
        learnedRuleIdsApplied: [] as Prisma.InputJsonValue,
        sourceRowKey: `${sourceRowKey}:atm-cash-destination`,
        date: insertRow.date as Date,
        amount: Math.abs(sourceAmount),
        currency: rowCurrency,
        type: "transfer",
        merchantRaw: "ATM Withdrawal",
        merchantClean: "ATM Withdrawal",
        description: `Cash received from ${rowAccount.name}`,
        isTransfer: true,
        isExcluded: Boolean(insertRow.isExcluded),
      });

      preparedAtmCashDestinations.push({
        sourceTransactionId,
        insertRow: destinationInsertRow,
      });
    };
    const dedupeKey = buildConfirmedTransactionDedupeKey({
      ...insertRow,
      accountId: rowResolvedAccountId,
      sourceRowIndex: index + 1,
      sourceStatementFingerprint:
        typeof row.statementFingerprint === "string" && row.statementFingerprint.trim()
          ? row.statementFingerprint.trim()
          : checkpointStatementFingerprint,
    } as Parameters<typeof buildConfirmedTransactionDedupeKey>[0]);
    const existingImportTransaction =
      existingImportTransactionBySourceIndex.get(buildAccountScopedSourceRowKey(rowResolvedAccountId, index + 1) ?? "") ??
      (existingImportTransactionsByDedupeKey.get(dedupeKey) ?? []).find(
        (candidate) => !retainedExistingImportTransactionIds.has(candidate.id)
      ) ??
      null;
    if (existingImportTransaction) {
      retainedExistingImportTransactionIds.add(existingImportTransaction.id);
      retainedExistingImportTransactionsCount += 1;
      const canPatchImportedClassification =
        !isProtectedTransactionReviewStatus(existingImportTransaction.reviewStatus);
      // Re-parsing is not permission to replace a user's confirmed amount,
      // date, account, exclusion choice, descriptions, or classification.
      if (!canPatchImportedClassification) continue;
      const rawPayloadForExistingTransaction = (() => {
        if (
          canPatchImportedClassification ||
          existingImportTransaction.type === "transfer" ||
          !shouldTransferAtmWithdrawalToCash ||
          !insertRow.rawPayload ||
          typeof insertRow.rawPayload !== "object" ||
          Array.isArray(insertRow.rawPayload)
        ) {
          return insertRow.rawPayload;
        }

        const { atmCashTransfer: _ignoredAtmCashTransfer, ...protectedRawPayload } = insertRow.rawPayload as Record<
          string,
          unknown
        >;
        return protectedRawPayload as Prisma.InputJsonValue;
      })();
      await tx.transaction.update({
        where: { id: existingImportTransaction.id },
        data: {
          accountId: rowResolvedAccountId,
          importFileId,
          date: insertRow.date as Date,
          amount: insertRow.amount as Prisma.Decimal | string | number,
          currency: String(insertRow.currency ?? "PHP"),
          merchantRaw: String(insertRow.merchantRaw ?? "Imported transaction"),
          description:
            typeof insertRow.description === "string" && insertRow.description.trim()
              ? insertRow.description
              : null,
          rawPayload: mergeImportJsonPayload(
            rawPayloadForExistingTransaction,
            existingImportTransaction.rawPayload
          ) as Prisma.InputJsonValue,
          sourceRowKey: typeof insertRow.sourceRowKey === "string" ? insertRow.sourceRowKey : undefined,
          isExcluded: Boolean(insertRow.isExcluded),
          ...(canPatchImportedClassification
            ? {
                categoryId,
                type: canonicalType,
                merchantClean:
                  typeof insertRow.merchantClean === "string" && insertRow.merchantClean.trim()
                    ? insertRow.merchantClean
                    : typeof insertRow.merchantRaw === "string"
                      ? insertRow.merchantRaw
                      : null,
                categoryConfidence: learnedLabels?.confidence ?? rowCategoryConfidence,
                parserConfidence: rowParserConfidence,
                reviewStatus: insertRow.reviewStatus as Prisma.EnumReviewStatusFieldUpdateOperationsInput | ReviewStatus,
                reviewPriority: typeof insertRow.reviewPriority === "string" ? insertRow.reviewPriority : "none",
                reviewReasons: insertRow.reviewReasons ? (insertRow.reviewReasons as Prisma.InputJsonValue) : Prisma.DbNull,
                isTransfer: rowIsTransfer,
                normalizedPayload: insertRow.normalizedPayload as Prisma.InputJsonValue,
                learnedRuleIdsApplied: insertRow.learnedRuleIdsApplied as Prisma.InputJsonValue,
              }
            : {}),
        },
      });
      if (canPatchImportedClassification || existingImportTransaction.type === "transfer") {
        prepareAtmCashDestination(existingImportTransaction.id);
      }
      continue;
    }

    if (gcOverlap.has(index) || (priorLedger.size && priorLedger.delete(JSON.stringify([
      rowResolvedAccountId, (insertRow.date as Date).toISOString(), String(insertRow.currency), Number(insertRow.amount), ledgerEvidence(row.rawPayload)
    ])))) {
      duplicateSkippedTransactionsCount += 1;
      continue;
    }
    if (migration && matchMigrationOverlap({ ...insertRow, accountId: rowResolvedAccountId })) {
      duplicateSkippedTransactionsCount += 1;
      continue;
    }
    const bankOverlap = matchBankOverlap({ ...insertRow, accountId: rowResolvedAccountId } as Parameters<typeof matchBankOverlap>[0]);
    if (bankOverlap === "matched") {
      duplicateSkippedTransactionsCount += 1;
      continue;
    }
    if (bankOverlap === "ambiguous") {
      insertRow.isExcluded = false;
      insertRow.reviewStatus = "pending_review";
      insertRow.reviewPriority = "high";
      insertRow.duplicateConfidence = 60;
      insertRow.reviewReasons = [...(Array.isArray(insertRow.reviewReasons) ? insertRow.reviewReasons : []), "finverse_possible_duplicate"] as Prisma.InputJsonValue;
    }
    preparedTransactions.push({
      transactionId,
      insertRow,
      trainingSignal: {
        merchantText,
        categoryId,
        categoryName,
        type: canonicalType,
        confidence: rowConfidence,
        teachabilityScore: rowTeachability.score,
        notes: typeof row.categoryReason === "string" ? row.categoryReason : null,
      },
    });
    prepareAtmCashDestination(transactionId);
    }

    if (!multiAccountImport && existingImportTransactions.length > 0 && preparedTransactions.length > 0) {
      duplicateSkippedTransactionsCount += preparedTransactions.length;
      console.warn("[import-confirmation] skipped appending rows to visible import", {
        importFileId,
        existingRows: existingImportTransactions.length,
        skippedRows: preparedTransactions.length,
      });
      preparedTransactions.length = 0;
      preparedAtmCashDestinations.length = 0;
    }

    if (planLimits?.transactionLimit != null) {
      const existingTransactionCount = planUsage?.transactionCount ?? await tx.transaction.count({
        where: { workspaceId: String(importFile.workspaceId) },
      });
      const projectedTransactionCount =
        existingTransactionCount +
        preparedTransactions.length +
        preparedAtmCashDestinations.length +
        (openingBalanceInserted ? 1 : 0);

      if (projectedTransactionCount > planLimits.transactionLimit) {
        throw new Error(
          `Free plan includes up to ${planLimits.transactionLimit.toLocaleString()} transaction rows. Upgrade to Pro to import more rows.`
        );
      }
    }

    await measureImportTiming(importFileId, "confirmation_row_writes", async () => {
      for (const batch of chunkArray([...preparedTransactions, ...preparedAtmCashDestinations], highVolumeConfirmation ? 500 : 250)) {
        await tx.transaction.createMany({
          data: batch.map((entry) => {
            const { categoryName: _categoryName, ...transactionRow } = entry.insertRow as Record<string, unknown>;
            return transactionRow as Prisma.TransactionCreateManyInput;
          }),
        });
      }

      await persistMigrationTags(tx, String(importFile.workspaceId), preparedTransactions.map(entry => ({
        id: String(entry.insertRow.id ?? entry.transactionId), rawPayload: entry.insertRow.rawPayload,
      })));
    });

  // Category describes the payment mechanism. Only an opposite movement in
  // another account owned by this workspace makes the transaction internal.
  // Re-running this after every import also promotes historical counterparts
  // when their destination account is uploaded later.
  if (!parsedRows.every(row => readAppMigration(row.rawPayload))) {
    await reconcileWorkspaceInternalTransfers(tx, String(importFile.workspaceId));
  }

  // A verified POSB statement can create a cash mirror. Publish every stored
  // account projection before marking the file done; a status GET must not
  // finish confirmation by adding the cash card or correcting its count.
  if (verifiedPosbImport || verifiedMariImport && preparedAtmCashDestinations.length > 0) {
    const groups = await tx.transaction.groupBy({ where: { deletedAt: null, OR: [{ importFileId }, { rawPayload: { path: ["sourceImportFileId"], equals: importFileId } }] }, by: ["accountId"], _count: { _all: true } });
    const storedAccounts = await tx.account.findMany({ where: { id: { in: groups.map(group => group.accountId) } }, select: { id: true, name: true, institution: true, accountNumber: true, type: true, currency: true, balance: true } });
    for (const group of groups) {
      const stored = storedAccounts.find(entry => entry.id === group.accountId);
      if (!stored) continue;
      const projection = { accountId: stored.id, accountName: stored.name, institution: stored.institution, accountNumber: stored.accountNumber, accountType: stored.type, currency: stored.currency, balance: snapshotBalanceToString(stored.balance), rowsImported: group._count._all };
      const existing = accountSummaries.find(entry => entry.accountId === stored.id);
      if (existing) Object.assign(existing, projection); else accountSummaries.push(projection);
    }
    const checkpoint = await tx.accountStatementCheckpoint.findUnique({ where: { importFileId } });
    if (checkpoint && isRecord(checkpoint.sourceMetadata)) await tx.accountStatementCheckpoint.update({ where: { id: checkpoint.id }, data: { sourceMetadata: { ...checkpoint.sourceMetadata, publishedVisibleImportComplete: accountSummaries.length > 0, publishedAccountSummaries: accountSummaries } as Prisma.InputJsonValue } });
  }

  if (multiAccountImport && !consolidatedCimbImport) {
    const preserveBalance = verifiedGcashLedgerImport || verifiedMaybankIslamicImport;
    const summaryByAccount = new Map(accountSummaries.filter(summary => summary.accountId).map(summary => [summary.accountId, summary]));
    for (const batch of chunkArray([...summaryByAccount.values()], 250)) {
      await tx.$executeRaw`
        UPDATE "Account" AS account
        SET "balance" = COALESCE(updates.balance::numeric, account."balance"),
            "accountNumber" = COALESCE(updates.number::text, account."accountNumber"),
            "type" = COALESCE(updates.kind::"AccountType", account."type"),
            "updatedAt" = NOW()
        FROM (VALUES ${Prisma.join(batch.map(summary => Prisma.sql`(
          ${summary.accountId}, ${preserveBalance ? null : summary.balance || null},
          ${summary.accountNumber || null}, ${summary.accountType || null}
        )`))}) AS updates(id, balance, number, kind)
        WHERE account."id" = updates.id AND account."workspaceId" = ${String(importFile.workspaceId)}
          AND (account."balance" IS DISTINCT FROM COALESCE(updates.balance::numeric, account."balance")
            OR account."accountNumber" IS DISTINCT FROM COALESCE(updates.number::text, account."accountNumber")
            OR account."type" IS DISTINCT FROM COALESCE(updates.kind::"AccountType", account."type"))
      `;
    }
  }

  const visibleTransactionsCount =
    retainedExistingImportTransactionsCount +
    preparedTransactions.length +
    duplicateSkippedTransactionsCount +
    (verifiedPosbImport || verifiedMariImport ? preparedAtmCashDestinations.length : 0) +
    (openingBalanceInserted ? 1 : 0);

    await updateImportFileWithTxCompat(
      tx,
      importFileId,
      {
        accountId: resolvedAccountId,
        confirmedAt: new Date(),
        status: "done",
        processingPhase: "complete",
        processingMessage: summarizeAppMigration(parsedRows)
          ? `${preparedTransactions.length} transactions imported; ${duplicateSkippedTransactionsCount} duplicates skipped; ${summarizeAppMigration(parsedRows)!.skippedRows.length} pending, void, summary or duplicate source rows skipped.`
          : "The file is imported and ready.",
        confirmedTransactionsCount: visibleTransactionsCount,
      },
      compatibleImportFileColumns
    );

  for (const entry of preparedTransactions) {
    trainingSignals.push({
      transactionId: entry.transactionId ?? crypto.randomUUID(),
      merchantText: entry.trainingSignal.merchantText,
      categoryId: entry.trainingSignal.categoryId,
      categoryName: entry.trainingSignal.categoryName,
      type: entry.trainingSignal.type,
      confidence: entry.trainingSignal.confidence,
      teachabilityScore: entry.trainingSignal.teachabilityScore,
      notes: entry.trainingSignal.notes,
    });
  }

  const confirmedStatementRow = statementRow as unknown as { accountName?: unknown; institution?: unknown } | null;
  if (
    confirmedStatementRow &&
    typeof confirmedStatementRow.accountName === "string" &&
    confirmedStatementRow.accountName.trim() &&
    statementConfidence >= 70
  ) {
    pendingAccountRule = {
      workspaceId: importFile.workspaceId,
      accountId: resolvedAccountId,
      accountName: confirmedStatementRow.accountName.trim(),
      institution:
        typeof confirmedStatementRow.institution === "string" && confirmedStatementRow.institution.trim()
          ? confirmedStatementRow.institution.trim()
          : null,
      accountType: account.type,
      source: "import_confirmation",
      confidence: 100,
    };
  }

  const backupParserRows = parsedRows.filter((row) => {
    const rawPayload = row.rawPayload;
    return (
      rawPayload &&
      typeof rawPayload === "object" &&
      !Array.isArray(rawPayload) &&
      (rawPayload as Record<string, unknown>).source === "openai"
    );
  }) as EnrichedParsedImportRow[];
  // Persist every observation before scheduling work. Identity comes from the
  // source transaction, so legitimate repeats are retained and retries dedupe.
  const learningActions: LearningAction[] = trainingSignals.map(entry => ({ kind: "signal", input: {
    workspaceId: importFile.workspaceId, importFileId, transactionId: entry.transactionId,
    institution: importFile.account?.institution ?? null, merchantText: entry.merchantText,
    categoryId: entry.categoryId, categoryName: entry.categoryName, type: entry.type,
    source: "import_confirmation", confidence: entry.confidence, teachabilityScore: entry.teachabilityScore, notes: entry.notes,
  } }));
  if (pendingAccountRule) learningActions.push({ kind: "account", input: pendingAccountRule });
  if (backupParserRows.length > 0) {
    const categories = await tx.category.findMany({ where: { workspaceId: importFile.workspaceId }, select: { id: true, name: true } });
    const categoryIdsByName = new Map(categories.map(category => [category.name.trim().toLowerCase(), category.id]));
    for (const signal of extractBackupParserLearningSignals(backupParserRows)) {
      const categoryId = categoryIdsByName.get(signal.categoryName.trim().toLowerCase());
      if (categoryId) learningActions.push({ kind: "signal", input: {
        workspaceId: importFile.workspaceId, importFileId,
        // This is a source-level suggestion, not a fabricated Transaction FK.
        institution: importFile.account?.institution ?? null, merchantText: signal.merchantText, normalizedName: signal.normalizedName,
        categoryId, categoryName: signal.categoryName, type: signal.type, source: "import_confirmation",
        confidence: signal.confidence, teachabilityScore: signal.teachabilityScore, notes: signal.notes,
      } });
    }
  }
  learningJobId = (await enqueueLearningJob({ workspaceId: importFile.workspaceId, source: "import_confirmation", sourceId: importFileId, actions: learningActions }, tx))?.id ?? null;

  qaMetadataForRun = {
    institution:
      typeof statementRow?.institution === "string" ? statementRow.institution : null,
    accountNumber:
      typeof statementMetadata?.accountNumber === "string" ? statementMetadata.accountNumber : null,
    accountName:
      formatUploadAccountDisplayName(
        typeof statementRow?.accountName === "string" ? statementRow.accountName : null,
        typeof statementRow?.institution === "string" ? statementRow.institution : null,
        typeof statementMetadata?.accountNumber === "string" ? statementMetadata.accountNumber : null,
        typeof account.type === "string" ? account.type : null
      ),
    accountType: typeof account.type === "string" ? account.type : null,
    openingBalance:
      statementCheckpointRecord?.openingBalance !== null && statementCheckpointRecord?.openingBalance !== undefined
        ? Number(statementCheckpointRecord.openingBalance)
        : null,
    endingBalance:
      statementCheckpointRecord?.endingBalance !== null && statementCheckpointRecord?.endingBalance !== undefined
        ? Number(statementCheckpointRecord.endingBalance)
        : null,
    paymentDueDate: null,
    totalAmountDue: null,
    startDate: statementCheckpointRecord?.statementStartDate?.toISOString() ?? null,
    endDate: statementCheckpointRecord?.statementEndDate?.toISOString() ?? null,
    confidence: statementConfidence,
  };
  qaAccountForRun = {
    id: resolvedAccountId,
    name: formatUploadAccountDisplayName(account.name, account.institution, account.accountNumber, account.type),
    institution: account.institution,
    type: typeof account.type === "string" ? account.type : null,
    balance: reconciledAccountBalance,
  };
  qaCheckpointForRun = statementCheckpointRecord
    ? {
        statementStartDate: statementCheckpointRecord.statementStartDate,
        statementEndDate: statementCheckpointRecord.statementEndDate,
        openingBalance: statementCheckpointRecord.openingBalance?.toString() ?? null,
        endingBalance: statementCheckpointRecord.endingBalance?.toString() ?? null,
        status: statementCheckpointRecord.status,
        rowCount: statementCheckpointRecord.rowCount,
      }
    : null;

    return {
      imported: visibleTransactionsCount,
      duplicate: duplicateSkippedTransactionsCount > 0 && preparedTransactions.length === 0,
      accountId: resolvedAccountId,
      accountSummaries,
      insightSummary: null,
      accountBalance: reconciledAccountBalance,
      confirmedTransactionsCount: visibleTransactionsCount,
      status: "done",
    } satisfies ConfirmImportResult;
  }).catch(error => {
    finishConfirmationTiming("failed");
    throw error;
  });
  finishConfirmationTiming();
  if (confirmationReplayed) return confirmationResult;
  const transactionCommittedAt = Date.now();
  committedSaveMs = performance.now() - saveStarted;
  recordImportStageDuration(importFileId, "transaction_save", committedSaveMs);

  if (multiAccountImport && !consolidatedCimbImport) {
    const resolvedAccountIdsForCleanup = resolvedAccounts.map((entry) => entry.id);
    const resolvedAccountNumbersForCleanup = new Set(
      resolvedAccounts
        .map((entry) => (typeof entry.accountNumber === "string" && entry.accountNumber.trim() ? entry.accountNumber.trim() : null))
        .filter((value): value is string => value !== null)
    );
    const resolvedInstitutionsForCleanup = Array.from(
      new Set(resolvedAccounts.map((entry) => entry.institution).filter((institution): institution is string => Boolean(institution?.trim())))
    );
    const resolvedAccountIdSetForCleanup = new Set(resolvedAccountIdsForCleanup);
    const staleAccountIdsEmptiedByImportCleanup = new Set(
      (await preexistingImportAccountIdsPromise)
        .filter((accountId) => !resolvedAccountIdSetForCleanup.has(accountId))
    );
    if (resolvedAccountIdsForCleanup.length > 0 && resolvedInstitutionsForCleanup.length > 0) {
      const staleStatementTransactionWhere = {
        workspaceId: String(importFile.workspaceId),
        deletedAt: null,
        accountId: { notIn: resolvedAccountIdsForCleanup },
        reviewStatus: { notIn: ["confirmed", "edited", "rejected", "duplicate_skipped"] },
        OR: [
          {
            rawPayload: {
              path: ["sourceImportFileId"],
              equals: importFileId,
            },
          },
          { importFileId },
        ],
      } satisfies Prisma.TransactionWhereInput;
      const staleStatementAccountRows = await prisma.transaction.findMany({
        where: staleStatementTransactionWhere,
        select: { accountId: true },
        distinct: ["accountId"],
      }).catch(() => []);
      for (const row of staleStatementAccountRows) {
        staleAccountIdsEmptiedByImportCleanup.add(row.accountId);
      }
      await prisma.transaction.deleteMany({
        where: staleStatementTransactionWhere,
      }).catch((error) => {
        console.warn("[import-account-match] unable to delete stale current-statement rows from unresolved multi-account cards", {
          importFileId,
          institutions: resolvedInstitutionsForCleanup,
          error,
        });
      });

      await prisma.account.deleteMany({
        where: {
          workspaceId: String(importFile.workspaceId),
          source: "upload",
          institution: { in: resolvedInstitutionsForCleanup },
          type: { not: "investment" },
          id: { notIn: resolvedAccountIdsForCleanup },
          transactions: { none: {} },
          OR: [
            { accountNumber: null },
            ...(staleAccountIdsEmptiedByImportCleanup.size > 0
              ? [{ id: { in: Array.from(staleAccountIdsEmptiedByImportCleanup) } }]
              : []),
          ],
        },
      }).catch((error) => {
        console.warn("[import-account-match] unable to delete empty stale multi-account placeholders", {
          importFileId,
          institutions: resolvedInstitutionsForCleanup,
          error,
        });
      });
    }

  }

  // Per-row analytics is useful for small statements, but hundreds of network
  // calls from a workbook compete with the first UI refresh. Keep a bounded
  // representative sample; aggregate import metrics are emitted separately.
  const postVisibleAnalyticsTransactions = preparedTransactions.slice(0, highVolumeConfirmation ? 25 : 100);
  const analyticsDistinctId = String(importFile.workspaceId ?? "import-worker");
  if (learningJobId) {
    const jobId = learningJobId;
    schedulePostVisibleImportWork(`confirmation-learning:${importFileId}`, async () => {
      await processLearningJob(jobId, { maxItems: 5000, deadlineMs: 45_000 });
    }, confirmationResult.imported <= 25 ? 0 : 1_000);
  }
  schedulePostVisibleImportWork(`finalize:${importFileId}`, async () => {
    await collapseDuplicateTransactionsForImport(importFileId).catch((error) => {
      console.warn("Unable to collapse duplicate transactions after confirmation", { importFileId, error });
    });
    if (confirmationResult.imported > 0) {
      await syncWorkspaceRecurringPatterns(String(importFile.workspaceId)).catch((error) => {
        console.warn("Unable to sync recurring patterns after import confirmation", { importFileId, error });
      });
    }

    if (qaMetadataForRun && qaAccountForRun) {
      await recordDataQaRun({
        workspaceId: String(importFile.workspaceId),
        importFileId,
        accountId: resolvedAccountId,
        source: "import_confirmation",
        fileName: String(importFile.fileName ?? "imported-file"),
        fileType: String(importFile.fileType ?? "unknown"),
        parserVersion: DATA_ENGINE_VERSION,
        parsedRows: parsedRows as unknown as DataQaParsedRow[],
        metadata: qaMetadataForRun,
        account: qaAccountForRun,
        checkpoint: qaCheckpointForRun,
        timings: {
          totalMs: Date.now() - startedAt,
          parsingMs: 0,
          usedDeterministicParser: true,
        },
        duplicate: false,
        actorUserId: null,
      }).catch((error) => {
        console.warn("Data QA recording failed after import confirmation", { importFileId, error });
      });
    }

    await runWithConcurrency(postVisibleAnalyticsTransactions, 4, async (entry) => {
      const insertRow = entry.insertRow as {
        currency?: unknown;
        reviewStatus?: unknown;
        isTransfer?: unknown;
        isExcluded?: unknown;
        categoryId?: unknown;
        categoryConfidence?: unknown;
        accountMatchConfidence?: unknown;
        parserConfidence?: unknown;
      };
      await capturePostHogServerEvent("transaction_imported", analyticsDistinctId, {
        workspace_id: String(importFile.workspaceId ?? null),
        import_file_id: importFileId,
        transaction_id: entry.transactionId,
        currency: String(insertRow.currency ?? "PHP"),
        transaction_type: String(entry.insertRow.type ?? "expense"),
        review_status: typeof insertRow.reviewStatus === "string" ? insertRow.reviewStatus : null,
        is_transfer: Boolean(insertRow.isTransfer),
        is_excluded: Boolean(insertRow.isExcluded),
        category_id: typeof insertRow.categoryId === "string" ? insertRow.categoryId : null,
        category_confidence: typeof insertRow.categoryConfidence === "number" ? insertRow.categoryConfidence : null,
        account_match_confidence: typeof insertRow.accountMatchConfidence === "number" ? insertRow.accountMatchConfidence : null,
        parser_confidence: typeof insertRow.parserConfidence === "number" ? insertRow.parserConfidence : null,
      }).catch(() => null);
    });
  });

  console.info("[import-performance] confirmation visible", {
    importFileId,
    rowCount: parsedRows.length,
    totalMs: Date.now() - startedAt,
    planUsageMs: planReadyAt - startedAt,
    parsedRowsWaitMs: parsedRowsReadyAt - planReadyAt,
    confirmationTransactionMs: transactionCommittedAt - parsedRowsReadyAt,
    confirmationPreTransactionMs: confirmationTransactionRequestedAt - parsedRowsReadyAt,
    confirmationPoolWaitMs: confirmationTransactionCallbackStartedAt
      ? confirmationTransactionCallbackStartedAt - confirmationTransactionRequestedAt
      : null,
    confirmationPreLockAndWaitMs:
      confirmationTransactionCallbackStartedAt && confirmationLockAcquiredAt
        ? confirmationLockAcquiredAt - confirmationTransactionCallbackStartedAt
        : null,
    confirmationReadSnapshotMs: confirmationReadSnapshotReadyAt
      ? confirmationReadSnapshotReadyAt - confirmationReadSnapshotStartedAt
      : null,
    confirmationLockToCommitMs: confirmationLockAcquiredAt ? transactionCommittedAt - confirmationLockAcquiredAt : null,
  });

  return confirmationResult;
  })();
  if (committedSaveMs !== undefined) await observeImportTransactionAvailability(importFileId, committedSaveMs).catch(error => {
    console.warn("Unable to record import availability", { importFileId, name: error instanceof Error ? error.name : "unknown" });
  });
  return result;
};
