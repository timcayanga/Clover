export const printedLabelGlyphs = (s: string) => s.toLowerCase().replace(/\s/g,"").replace(/[1il]/g,"l").replace(/0/g,"o");

export type SectionEvidence = {
  currency: string;
  printedCurrency?: boolean;
  refinedLabels?: boolean;
  total?: string;
  merchant?: string;
  date?: string;
  items?: { description: string; amount: string }[];
};
type Preview = {
  sectionEvidence?: SectionEvidence;
  invoiceSuggestion?: unknown;
  currencySource?: "receipt_location" | "user_default";
  currencyMentions?: string[];
  currencyWarning?: string | null;
  currency: string;
  total: string | null;
  merchantName: string | null;
  billDate: string | null;
  disputedSaleDate?: boolean;
  confidence: number;
  items: { description: string; amount: string | null }[];
  participants?: unknown[];
  splitAllocations?: unknown[];
  tip?: string | null;
  discount?: string | null;
  serviceCharge?: string | null;
  rounding?: string | null;
};
// Only carry proof produced by the parser on hash-matched device evidence.
// An independently verified price remains visible when later OCR loses its rows.
export function preserveReceiptSections<T extends Preview>(
  next: T,
  local?: T | null,
): T {
  const proof = local?.sectionEvidence;
  if (
    !proof ||
    !local ||
    next.invoiceSuggestion ||
    next.currencyWarning ||
    local.currency !== proof.currency ||
    next.participants?.length ||
    next.splitAllocations?.length
  )
    return next;
  const restoreCurrency =
    next.currency !== proof.currency &&
    proof.printedCurrency &&
    next.currencySource === "user_default" &&
    !next.currencyMentions?.length &&
    !!proof.total &&
    proof.total === local.total &&
    Number(next.total) === Number(proof.total);
  if (next.currency !== proof.currency && !restoreCurrency) return next;
  const total =
    proof.total && local.total === proof.total ? proof.total : next.total;
  const merchant =
    proof.merchant && local.merchantName === proof.merchant
      ? proof.merchant
      : next.merchantName;
  const date =
    proof.date && local.billDate === proof.date && !next.disputedSaleDate
      ? proof.date
      : next.billDate;
  const refined = next.sectionEvidence;
  const keepRefinements = refined?.refinedLabels && refined.printedCurrency && refined.currency === proof.currency &&
    refined.total === proof.total && next.total === proof.total && next.items.length === proof.items?.length &&
    next.items.every((item,i) => item.amount === proof.items![i].amount && item.amount === refined.items?.[i]?.amount &&
      item.description === refined.items[i].description && printedLabelGlyphs(item.description) === printedLabelGlyphs(proof.items![i].description));
  const items =
    !keepRefinements && proof.items &&
    total === proof.total &&
    !next.discount &&
    !next.tip &&
    !next.serviceCharge &&
    !next.rounding &&
    proof.items.length === local.items.length &&
    local.items.every(
      (i, index) =>
        i.amount === proof.items![index].amount &&
        i.description === proof.items![index].description,
    )
      ? local.items
      : next.items;
  if (
    !restoreCurrency &&
    total === next.total &&
    merchant === next.merchantName &&
    date === next.billDate &&
    items === next.items
  )
    return next;
  return {
    ...next,
    ...(restoreCurrency
      ? {
          currency: proof.currency,
          currencySource: "receipt_location" as const,
          currencyMentions: [proof.currency],
        }
      : {}),
    total,
    merchantName: merchant,
    billDate: date,
    items,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, next.confidence),
  };
}
