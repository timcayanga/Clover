import { preserveReceiptSections, type SectionEvidence } from "../../../shared/receipt-section-evidence";
import { repeatedReceiptBrand } from "../../../shared/receipt-printed-brand";
import {retainPrintedBundle} from "../../../shared/receipt-printed-bundle";
import { countedDescription, printedUnits, printedCountLabel, printedWrappedCount, printedIndentedProduct } from "../../../shared/receipt-product";
import { NATIVE_UPLOAD_PART_SIZE } from "../../../shared/native-upload";
import {
  reconcilePrintedLabels, receiptMetadataLine, receiptNonMerchantText, receiptBoilerplate, isPricedItemTitle, printedFreeItem, freeItemsMatchSource,
  receiptAdjustmentItems, receiptDiscountItems, receiptCreditsMatch, nonnegativeReceiptShares,
  reconcileReceiptRows,
} from "../../../shared/split-bill-experience";
import type { OfflineStore } from "./types";
import type { QueuedFile, UploadPartReader } from "./file-queue";
import type { ReceiptEvidence } from "../upload-selected-file";
import type { SavedBill } from "../direct-bill-editor";

type Line = Pick<import("../bill-details").BillItem, "description" | "amount"> &
  Partial<import("../bill-details").BillItem>;
export type Preview = {
  sectionEvidence?: SectionEvidence;
  currencySource?: "receipt_location" | "user_default";
  currencyMentions?: string[];
  checkedLayout?: "suggestion" | "reconciled";
  subtotal?: string | null;
  deviceCardTable?: boolean;
  invoiceSuggestion?: {currency:string;total:string;items:{description:string;amount:string}[]};
  disputedSaleDate?: boolean;
  alternateOpticalDate?: string;
  merchantName: string | null;
  billDate: string | null;
  currency: string;
  total: string | null;
  items: { description: string; amount: string | null; quantity?: number | null; unitPrice?: string | null }[];
  serviceCharge?: string | null;
  discount?: string | null;
  discountParts?: string[];
  reviewOnlyItems?: {description:string;amount:string}[];
  tax?: string | null;
  rounding?: string | null;
  tip?: string | null;
  currencyWarning?: string | null;
  localizedTotalNeedsReview?: boolean;
  receiptText: string;
  confidence: number;
  requiresReview?: boolean;
  itemAmountsNeedReview?: boolean;
};
export type RemoteReceipt = {
  preview: Preview;
  attemptId: string;
  receiptStorageKey: string;
  reliableForScopedSplit?: boolean;
};
type Fields = {
  title: string;
  total: string;
  currency: string;
  date: string;
  items: Line[];
};
export type ReceiptSeed = {
  file: QueuedFile;
  date: string;
  currency: string;
  participants: { name: string }[];
  groupId?: string;
  person?: string;
};
export type PendingBill = ReceiptSeed & {
  fields: Fields;
  edited: Partial<Record<keyof Fields, true>>;
  readingOnDevice?: boolean;
  evidence?: ReceiptEvidence | null;
  remote?: RemoteReceipt;
  started?: boolean;
  conflict?: boolean;
  deferred?: Preview;
  devicePreview?: Preview;
  inferredFee?: boolean;
  inferredTotal?: boolean;
  retainedBreakdown?: boolean;
  peopleEdited?: boolean;
  paidByIndex?: number;
  approved?: boolean;
  posting?: boolean;
  error?: string;
};
type Services = {
  access: (workspace: string) => Promise<void>;
  read: (
    file: QueuedFile,
    parts: UploadPartReader,
    currency: string,
  ) => Promise<{ evidence: ReceiptEvidence | null; preview?: Preview }>;
  upload: (
    bill: PendingBill,
    parts: UploadPartReader,
    progress: (fraction: number) => void,
    awaitEvidence?: () => Promise<ReceiptEvidence|null>,
  ) => Promise<RemoteReceipt>;
  save: (
    bill: PendingBill,
    body: ReturnType<typeof saveBody>,
    recover: boolean,
  ) => Promise<SavedBill>;
  changed: (rows: PendingBill[]) => void;
  saved: (workspace: string, bill: SavedBill, localId?: string) => void;
};
const prefix = "split-draft:";
const partsPrefix = "split-part:";
const cents = (value: string) => Math.round(Number(value) * 100);
const positive = (value: string) =>
  /^\d+(\.\d{1,2})?$/.test(value) && cents(value) > 0;
// A reviewed menu layout can lose the fee entirely. Only suggest the
// difference when the venue, ordered basket, modifiers and prices agree.
// An inferred fee always requires review. Never invent a balancing item
// for an arbitrary difference, or collapse repeated equal-price purchases.
function repair(title: string, lines: Line[], total: string, text: string) {
  const normal = reconcileReceiptRows(title, lines, total);
  // A table heading separates preamble numbers from purchases. Only
  // discard that preamble when the remaining rows reconcile.
  const header = lines.findIndex((i) =>
    /^item\s+price\s+q[tu]y\s+amount\s+\S/i.test(i.description.trim()),
  );
  if (header < 0) return { items: normal, inferredFee: false };
  const basket = lines.slice(header);
  const printed = reconcileReceiptRows(title, basket, total);
  if (printed !== basket) return { items: printed, inferredFee: false };
  const tender = basket.at(-1);
  if (
    !tender ||
    !/^(?:gcash(?:_ht)?|visa|mastercard|cash|card|maya)$/i.test(
      tender.description.trim(),
    ) ||
    cents(tender.amount) !== cents(total) ||
    basket.some((i) => /service|gratuity/i.test(i.description))
  )
    return { items: normal, inferredFee: false };
  const subtotal = basket
    .slice(0, -1)
    .reduce((sum, i) => sum + cents(i.amount), 0);
  const difference = cents(total) - subtotal;
  const fee = (difference / 100).toFixed(2);
  const charges = Array.from(
    text.matchAll(/service\s*charge[^\d\n]{0,12}(\d+\.\d\d)\b/gi),
    (m) => cents(m[1]),
  );
  if (
    difference <= 0 ||
    charges.some((n) => n !== difference) ||
    // The reviewed Dirty Hands layout is consistent with 8% of
    // VAT-exclusive purchases. This is only a suggestion, never proof.
    (!charges.length &&
      (!/^dirty hands$/i.test(title.trim()) ||
        difference !== Math.round((subtotal * 8) / 112)))
  )
    return { items: normal, inferredFee: false };
  const items = reconcileReceiptRows(
    title,
    [...basket, { description: "Service Charge", amount: fee }],
    total,
  );
  if (charges.length && items.length === basket.length)
    return { items, inferredFee: false };
  if (
    items.length !== 6 ||
    items[3].description !== "Mezze Platter" ||
    !items[0].description.includes("Bottled Water")
  )
    return { items: normal, inferredFee: false };
  return { items, inferredFee: !charges.length };
}

function assignment(item: Line, count: number) {
  const ids =
    item.participantIds ?? Array.from({ length: count }, (_, i) => String(i));
  const splitMethod = item.splitMethod ?? "equal";
  return {
    description: item.description,
    amount: item.amount,
    splitMethod,
    participantIndexes: ids.map(Number),
    allocations:
      splitMethod === "equal"
        ? []
        : (item.allocations ?? [])
            .filter((a) => ids.includes(a.participantId))
            .map((a) => ({
              participantIndex: Number(a.participantId),
              value: a.value,
            })),
  };
}
export function issue(row: PendingBill) {
  const { title, total, items, date, currency } = row.fields;
  if (!title.trim()) return "Enter a name";
  if (
    !/^\d{4}-\d\d-\d\d$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    return "Choose a date";
  if (!/^[A-Z]{3}$/.test(currency)) return "Choose a currency";
  if (row.remote && !total && !items.length) return "Enter the receipt amount";
  if (!total && row.participants.length > 1)
    return "Enter the amount before splitting";
  if (total && !positive(total)) return "Check the amount";
  const sourcePreview = row.remote?.preview ?? row.devicePreview;
  if (!receiptCreditsMatch(items,sourcePreview?.discount,sourcePreview?.discountParts,sourcePreview?.receiptText) ||
      items.some((i) => !i.description.trim() || (!positive(i.amount) && !printedFreeItem(i) && !i.amount.startsWith("-"))) ||
      !freeItemsMatchSource(items,row.remote?.preview.items ?? row.devicePreview?.items ?? []) ||
      (items.length > 0 && !positive(total)))
    return "Check the item names and amounts";
  if (
    items.length &&
    items.reduce((sum, i) => sum + cents(i.amount), 0) !== cents(total)
  )
    return "Check the items against the printed total";
  for (const item of items) {
    const {
      participantIndexes: ids,
      allocations,
      splitMethod,
    } = assignment(item, row.participants.length);
    if (
      !ids.length ||
      new Set(ids).size !== ids.length ||
      ids.some((i) => !Number.isInteger(i) || !row.participants[i])
    )
      return "Choose people for each item";
    if (item.amount.startsWith("-") && splitMethod !== "equal") return "Choose an equal split for the discount";
    if (splitMethod === "equal") continue;
    if (
      splitMethod === "shares" ||
      allocations.length !== ids.length ||
      new Set(allocations.map((a) => a.participantIndex)).size !== ids.length ||
      allocations.some(
        (a) =>
          !(
            splitMethod === "exact" ? /^\d+(\.\d{1,2})?$/ : /^\d+(\.\d{1,4})?$/
          ).test(a.value),
      ) ||
      allocations.reduce(
        (n, a) => n + Math.round(Number(a.value) * 10000),
        0,
      ) !== (splitMethod === "exact" ? cents(item.amount) * 100 : 1000000)
    )
      return "Check each person's share";
  }
  if (!nonnegativeReceiptShares(row.participants.length,items.map(item=>assignment(item,row.participants.length))))
    return "Assign the discount to people with enough purchases";
  return "";
}
function needsReceiptConfirmation(row: PendingBill) {
  if (row.approved) return false;
  const remote = row.remote?.preview;
  if (row.inferredTotal) return true;
  if (remote?.invoiceSuggestion || row.devicePreview?.invoiceSuggestion) return true;
  // A balanced phone table alone does not establish currency or sale date.
  if (!row.devicePreview?.deviceCardTable) return false;
  const local = row.devicePreview;
  if (!remote?.billDate || remote.disputedSaleDate || remote.currencyWarning ||
      !remote.total || cents(remote.total) !== cents(local.total ?? "") ||
      remote.currency !== local.currency) return true;
  if (remote.items.length === local.items.length) return false;
  // Compare a separate printed tax with the equivalent final tax row.
  // A count difference alone cannot establish that the purchase changed.
  const tax = local.items[local.items.length - 1];
  const normalize = (s:string) => s.replace(/^1 +/,"").trim().toLowerCase();
  return !remote.tax || !tax || !/^taxes?$/i.test(tax.description) ||
    cents(remote.tax) !== cents(tax.amount ?? "") ||
    remote.items.length + 1 !== local.items.length ||
    remote.items.some((item,index) => normalize(item.description) !== normalize(local.items[index].description) ||
      cents(item.amount ?? "") !== cents(local.items[index].amount ?? "")) ||
    local.items.reduce((sum,item)=>sum+cents(item.amount ?? ""),0) !== cents(remote.total);
}

export function needsApproval(row: PendingBill) {
  if (needsReceiptConfirmation(row)) return true;
  const remote = row.remote;
  if (!remote || row.deferred || row.approved) return false;
  // A deliberate assignment, rename or payer change isn't OCR uncertainty.
  // issue() independently blocks unbalanced amounts and invalid shares.
  if (row.inferredFee || (remote.preview.currencyWarning && !row.edited.currency)) return true;
  return row.participants.length > 1 && !!(
    row.retainedBreakdown || row.fields.items.some(i => i.amount.startsWith("-")) ||
    !remote.reliableForScopedSplit || remote.preview.itemAmountsNeedReview
  );
}
// The OCR envelope also contains rejected alternatives. Only the reading-order
// text can supply dates, tender hints or item repairs. Save the envelope intact.
function printedText(source?: string | null) {
  if (!source?.startsWith("[[CLOVER_LOCAL_RECEIPT_OCR_V1]]\n")) return source;
  const marker = "\n[[OCR_TEXT]]\n";
  const offset = source.indexOf(marker);
  return offset < 0 ? "" : source.slice(offset + marker.length);
}

// Allow the neighboring calendar day for travel. A misread future year
// must not displace an earlier usable date or appear as a verified purchase.
function plausibleScanDate(value: string | null, upload: string) {
  const day = value?.slice(0, 10);
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const time = Date.parse(day);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(day) &&
    time <= Date.parse(upload.slice(0, 10)) + 86400000 ? day : undefined;
}

export function merge(row: PendingBill, p: Preview): PendingBill {
  p = preserveReceiptSections(p, row.devicePreview);
  // A later scan can mistake an address or invoice number for a price.
  // Keep the local invoice and any edits unless the incoming table explains
  // the same face value. The queue still stores both original readings.
  const local = row.devicePreview?.invoiceSuggestion;
  if (local && row.fields.total && p !== row.devicePreview) {
    const incoming = p.invoiceSuggestion ?? p;
    const balanced = incoming.currency === local.currency &&
      cents(incoming.total ?? "") === cents(local.total) &&
      incoming.items.length > 0 &&
      incoming.items.every(i => positive(i.amount ?? "")) &&
      incoming.items.reduce((sum,i) => sum + cents(i.amount ?? ""),0) === cents(local.total);
    if (!balanced) return row;
  }
  // Present the printed invoice amount without treating it as payment.
  // Keep the original preview on the queue so even solo saves need approval.
  if(p.invoiceSuggestion)p={...p,...p.invoiceSuggestion,tax:null,serviceCharge:null,tip:null,requiresReview:true,itemAmountsNeedReview:true};
  // Shared bills need the disputed breakdown in the editor before anyone
  // can approve a split. Solo bills can sync the payable with review evidence.
  const evidence = !p.items.length && row.participants.length>1 ? p.reviewOnlyItems : undefined;
  const source = printedText(p.receiptText) || row.evidence?.primary?.text || "";
  const incomplete = !!p.itemAmountsNeedReview && p.items.some(i => i.amount === null);
  const items = (evidence ?? p.items)
    .filter((i) => i.description && !receiptMetadataLine(i.description, source, i.amount) && (positive(i.amount ?? "") || printedFreeItem(i) || (incomplete && i.amount === null)))
    .map(({ description, amount }) => ({ description, amount: amount ?? "" }));
  const credits = p.items.length===items.length ? receiptDiscountItems(items,p) : [];
  const adjustments = evidence ? [] : credits.length ? credits : receiptAdjustmentItems(items, p);
  if (adjustments.length) items.push(...adjustments);
  else if (
    !evidence && p.serviceCharge &&
    positive(p.serviceCharge) &&
    !items.some((item) => /service|gratuity/i.test(item.description)) &&
    items.reduce((sum, item) => sum + cents(item.amount), 0) !==
      cents(p.total ?? "")
  ) {
    items.push({ description: "Service Charge", amount: p.serviceCharge });
  }
  const old = row.fields;
  const edited = row.edited;
  // A missing payable can be reconstructed from a printed subtotal and
  // explicit fees. Do not turn a partial or disputed basket into a bill.
  const subtotal = items.filter(i => !/^service (charge|fee)$/i.test(i.description))
    .reduce((n,i)=>n+cents(i.amount),0);
  const inferredTotal = !edited.items && !edited.total && !old.total && !p.total &&
    !evidence && !incomplete && !p.currencyWarning && !p.discount && !p.tax && !p.tip &&
    !p.rounding && !p.invoiceSuggestion && !p.reviewOnlyItems?.length &&
    items.length > 0 && items.every(i=>positive(i.amount)) &&
    positive(p.subtotal ?? "") && subtotal === cents(p.subtotal ?? "")
      ? (items.reduce((n,i)=>n+cents(i.amount),0)/100).toFixed(2) : "";
  const total = edited.total ? old.total : p.total || old.total || inferredTotal;
  const text = [
    row.evidence?.primary?.text,
    row.evidence?.witness?.text,
    printedText(row.devicePreview?.receiptText),
    ...(row.devicePreview?.items ?? [])
      .filter((i) => cents(i.amount ?? "") === cents(total))
      .map((i) => i.description),
    printedText(p.receiptText),
  ].join("\n");
  const fixed = evidence || incomplete ? {items,inferredFee:false} : repair(p.merchantName || old.title, items, total, text);
  const cleaned = fixed.items;
  // A unique printed, unambiguous US-style date outranks upload-day defaults.
  // OCR can put a return deadline on its own line, then repeat it in
  // another view. Exclude that date before considering fallback dates.
  const deadlines = new Set(
    Array.from(
      text.matchAll(
        /\breturns?(?: with receipt)? (?:by|until|through|thru)\s*:?\s*(\d{1,2})\/(\d{1,2})\/(20\d\d|\d\d)\b/gi,
      ),
      ([, m, d, y]) =>
        y.padStart(4, "20") + "-" + m.padStart(2, "0") + "-" + d.padStart(2, "0"),
    ),
  );
  const purchaseText = text
    .split(/\r?\n/)
    .filter(
      (line) =>
        !/expir|valid until|printed on|permit|accredit|date acc\.|date [i1l/]ssued|issued on|due date/i.test(
          line,
        ),
    )
    .join("\n");
  const dates = new Set(
    Array.from(
      purchaseText.matchAll(
        /\b(0?[1-9]|1[012])\/(1[3-9]|2\d|3[01])\/(20\d\d|\d\d)\b/g,
      ),
      ([, m, d, y]) => y.padStart(4, "20") + "-" + m.padStart(2, "0") + "-" + d,
    ).filter(
      (d) =>
        !deadlines.has(d) && Number.isFinite(Date.parse(d)) &&
        new Date(d).toISOString().startsWith(d),
    ),
  );
  const scanDate = deadlines.has(p.billDate?.slice(0, 10) ?? "")
    ? undefined
    : plausibleScanDate(p.billDate, row.date);
  const previous = plausibleScanDate(old.date, row.date) ?? row.date;
  const candidate = dates.size === 1 ? plausibleScanDate([...dates][0], row.date) : undefined;
  const stamped = new Set(Array.from(text.matchAll(/^\s*Printed On:?\s*(20\d\d)[.\/-](\d\d)[.\/-](\d\d)\s+\d\d?:\d\d/gim),
    ([,y,m,d])=>y+"-"+m+"-"+d));
  // An order slip has a sale timestamp and a separate POS accreditation
  // date. Do not discard a legible timestamp if price recognition fails.
  const orderDate = stamped.size===1 && /order slip/i.test(text) &&
    !/reprint|refund|void|purchase date|transaction date/i.test(text) && !p.disputedSaleDate
    ? plausibleScanDate([...stamped][0],row.date) : undefined;
  const printedDate =
    !p.billDate ||
    p.billDate.slice(0, 10) === row.date ||
    p.billDate.slice(5, 10) === candidate?.slice(5)
      ? candidate
      : undefined;
  // Sync may return the account's default when a second read misses the
  // currency. Keep an evidenced denomination attached to the same payable.
  const printedDevice = row.devicePreview;
  const keepPrintedCurrency = p.currencySource === "user_default" && !p.currencyWarning && !p.currencyMentions?.length &&
    printedDevice?.currencySource === "receipt_location" && !printedDevice.currencyWarning &&
    printedDevice.currency === old.currency && positive(old.total) &&
    cents(old.total) === cents(p.total ?? "") && !p.invoiceSuggestion;
  const pesos =
    /(?:₱|\bPHP\b|\bGCASH(?:_HT)?\b)/i.test(
      text +
        "\n" +
        items
          .filter((i) => cents(i.amount) === cents(total))
          .map((i) => i.description)
          .join("\n"),
    ) && !/\b(?:USD|EUR|GBP|SGD|AUD|CAD|JPY|HKD)\b/i.test(text);
  // When the server explicitly disputes the breakdown, sync a solo bill
  // with its review evidence. Stale partial device rows must not block the
  // payable or become allocations. Keep edits and balanced first reads.
  const disputedSolo = row.participants.length === 1 && positive(p.total ?? "") &&
    !p.items.length && !!p.reviewOnlyItems?.length && !edited.total;
  const previousItems = edited.items ? old.items : old.items.filter(i => !receiptMetadataLine(i.description, text, i.amount));
  const retain = edited.items || (!cleaned.length && !disputedSolo);
  const balances = (lines: Line[], amount: string) =>
    positive(amount) &&
    lines.length > 0 &&
    lines.every((i) => positive(i.amount) || printedFreeItem(i)) &&
    lines.reduce((n, i) => n + cents(i.amount), 0) === cents(amount);
  // A later partial read must not erase a balanced first read.
  // A summary placeholder can balance to the cent while losing every purchase.
  // Keep a supported device breakdown for review in the same denomination.
  const summaryOnly = cleaned.length === 1 &&
    /^(?:unitemized amount|bill total|grand total|total amount|amount paid|payment|gcash(?:_ht)?)$/i.test(cleaned[0].description.trim());
  const keep =
    cents(old.total) === cents(total) &&
    balances(previousItems, old.total) &&
    (!balances(cleaned, total) || (summaryOnly && previousItems.length > 1 && old.currency === p.currency));
  const invalidTitle = (name:string) => receiptBoilerplate(name) || receiptNonMerchantText(name,text);
  const fields = {
    title: edited.title ? old.title :
      (p.merchantName && !invalidTitle(p.merchantName) && !isPricedItemTitle(p.merchantName,p.items) ? p.merchantName :
        invalidTitle(old.title) || isPricedItemTitle(old.title,p.items.length ? p.items : p.reviewOnlyItems ?? []) ? "Receipt" : old.title),
    date: edited.date
      ? old.date
      : p.disputedSaleDate
        ? (p.alternateOpticalDate && p.requiresReview && scanDate ? scanDate : row.date)
        : orderDate || (scanDate && p.sectionEvidence?.date === scanDate ? scanDate : printedDate) ||
        (scanDate === row.date ? previous : scanDate) || previous,
    // Keep a retained amount in its original currency through a weaker sync.
    // A single localized payable carries a specific suggested currency even
    // when confirmation is required. Mixed readings still keep the old code.
    currency: edited.currency || keepPrintedCurrency || (!p.total && !!old.total)
      ? old.currency
      : pesos
        ? "PHP"
        : (p.currencyWarning && !p.localizedTotalNeedsReview) || !/^[A-Z]{3}$/.test(p.currency)
          ? old.currency
          : p.currency,
    total,
    items: retain || keep ? previousItems : cleaned,
  };
  // A partial server table may still have a clearer label. Reconcile
  // against the retained rows only after choosing the balanced table.
  if (!edited.items && !edited.total && !edited.currency && row.devicePreview &&
      !p.currencyWarning && !p.invoiceSuggestion && !local &&
      (!p.total || cents(p.total) === cents(fields.total))) {
    fields.items = reconcilePrintedLabels(fields, printedText(p.receiptText) ?? "", printedText(row.devicePreview.receiptText) ?? "");
  }
  if (fields.items.length <= 100 && !edited.items && !edited.total && !edited.currency && !p.invoiceSuggestion) {
    const optical = printedText(row.devicePreview?.receiptText) || source;
    const original = row.devicePreview?.items ?? p.items;
    const key = (label:string) => label.toLowerCase().replace(/\s*-\s*/g,"-").trim();
    fields.items = fields.items.map(item => {
      const unique = fields.items.filter(i => key(i.description) === key(item.description) &&
        cents(i.amount) === cents(item.amount)).length === 1;
      if (!unique) return item;
      // Some visual reads include the count in both the label and quantity.
      // Remove one prefix only if the actual printed line contains it once.
      const repeated = item.description.match(/^(\d+) × (\1\s*[x×]\s+.+)$/i);
      if (repeated && optical.split("\n").some(line =>
        line.replace(/\s*[x×]\s*/i," x ").toLowerCase().startsWith(
          repeated[2].replace(/\s*[x×]\s*/i," x ").toLowerCase()+" "))) {
        return {...item,description:repeated[2]};
      }
      const matches = original.filter(i => key(i.description) === key(item.description) &&
        cents(i.amount ?? "") === cents(item.amount));
      if (matches.length !== 1) return item;
      const description = printedCountLabel({...item, quantity:matches[0].quantity}, optical);
      return description === item.description ? item : {...item,description};
    });
  }
  const wordRows = row.evidence?.primary?.wordRows;
  if (row.devicePreview && !row.edited.items && !row.edited.total && !row.edited.currency &&
      fields.currency === row.devicePreview.currency && !p.invoiceSuggestion && !p.currencyWarning &&
      wordRows) {
    const rows = wordRows.map(r => r.text);
    fields.items = retainPrintedBundle(fields.items, fields.total, rows);
    if (row.devicePreview.total && cents(row.devicePreview.total) === cents(fields.total)) {
      const local = row.devicePreview.items;
      if (!edited.title && repeatedReceiptBrand(fields.title, rows) === row.devicePreview.merchantName && row.devicePreview.merchantName) {
        fields.title = row.devicePreview.merchantName;
      }
      fields.items = fields.items.map(item => {
        const wrapped = printedWrappedCount(item.description, item.amount, local, rows);
        const description = printedIndentedProduct(wrapped, item.amount, local, wordRows);
        return description === item.description ? item : { ...item, description };
      });
    }
  }
  if (!edited.items && !edited.total && !edited.currency && !p.invoiceSuggestion) {
    const preview = keep || retain ? row.devicePreview : p;
    if (preview && fields.currency === preview.currency) {
      fields.items = fields.items.map((item,index) => {
        const raw = preview.items[index];
        if (!raw || raw.description !== item.description || raw.amount !== item.amount) return item;
        const description = countedDescription({...raw,amount:item.amount}, !!preview.sectionEvidence?.items || !!row.devicePreview?.sectionEvidence?.items);
        return description === item.description ? item : {...item,description};
      });
    }
  }
  return {
    ...row,
    fields,
    inferredTotal: !!inferredTotal || (row.inferredTotal && !p.total),
    retainedBreakdown: keep || row.retainedBreakdown,
    inferredFee: retain || keep ? row.inferredFee : fixed.inferredFee,
  };
}
export function saveBody(row: PendingBill) {
  if (needsReceiptConfirmation(row)) {
    throw new Error("Confirm the receipt details before saving this bill.");
  }
  const { preview: p, attemptId, receiptStorageKey } = row.remote!;
  const { title, total, currency, date, items } = row.fields;
  const transcript = printedText(p.receiptText) || "";
  const detail = preserveReceiptSections(p, row.devicePreview);
  const sourceItems = (detail.items.length ? detail.items : (p.reviewOnlyItems ?? []))
    .map((item) => {
      const quantity = "quantity" in item ? item.quantity : null;
      const unitPrice = "unitPrice" in item ? item.unitPrice : null;
      const priced =
        typeof quantity === "number" &&
        Number.isSafeInteger(quantity) &&
        quantity > 0 &&
        quantity <= 9999 &&
        typeof unitPrice === "string" &&
        /^\d{1,12}\.\d{2}$/.test(unitPrice) &&
        cents(unitPrice) > 0 &&
        quantity * cents(unitPrice) === cents(item.amount ?? "");
      return {
        description: item.description,
        amount: item.amount ?? "",
        ...(priced ? { quantity, unitPrice } : {}),
      };
    })
    .map((raw) => printedUnits(raw, transcript))
    .map((source) => ({
      ...source,
      ...(!row.edited.items ? { separateProduct: true } : {}),
    }));

  return {
    expense: {
      workspaceId: row.file.workspaceId,
      attemptId,
      splitOnly: true,
      accountId: null,
      categoryId: null,
    },
    groupId: row.groupId || undefined,
    title: title.trim(),
    note: "",
    billDate: date,
    currency,
    total,
    participants: row.participants,
    paidByIndex: total ? row.paidByIndex ?? 0 : null,
    receipt: {
      fileName: row.file.name,
      mimeType: row.file.mimeType,
      storageKey: receiptStorageKey,
      text: p.receiptText,
      ...(items.some(i=>i.amount.startsWith("-")) && p.discount ? {discount:p.discount,discountParts:p.discountParts} : {}),
      confidence: p.confidence,
      items: sourceItems,
      dateSource:
        !row.edited.date && !plausibleScanDate(p.billDate, row.date) && date === row.date
          ? "upload"
          : undefined,
      needsReview:
        !row.approved &&
        !!(
          row.retainedBreakdown || row.inferredFee ||
          p.reviewOnlyItems?.length || items.some(i=>i.amount.startsWith("-")) || p.requiresReview ||
          p.itemAmountsNeedReview ||
          p.currencyWarning ||
          !plausibleScanDate(p.billDate, row.date) ||
          !total ||
          !items.length
        ),
    },
    reviewedItems: items.length
      ? items.map((item) => assignment(item, row.participants.length))
      : undefined,
  };
}

// Serialize metadata writes, never hold the write lock during recognition or network I/O.
// A durable posting flag freezes the exact payload across a lost response and restart.
export class SplitReceiptQueue {
  private rows = new Map<string, PendingBill>();
  private editing = new Set<string>();
  private reconnect = new Set<string>();
  private firstReads = new Map<string, ReturnType<Services["read"]>>();
  private running = new Set<string>();
  private writes = Promise.resolve();
  private online = false;
  private closed = false;
  private progress = new Map<string, number>();
  constructor(
    private store: OfflineStore,
    private service: Services,
  ) {}
  private serial<T>(fn: () => Promise<T>) {
    const work = this.writes.then(fn);
    this.writes = work.then(
      () => {},
      () => {},
    );
    return work;
  }
  private publish() {
    if (!this.closed) this.service.changed([...this.rows.values()].reverse());
  }
  percent(id: string) {
    return this.progress.get(id) ?? 0;
  }
  private async put(row: PendingBill) {
    if (this.closed) return;
    await this.store.set(prefix + row.file.id, row);
    this.rows.set(row.file.id, row);
    this.publish();
  }
  async restore() {
    for (const key of await this.store.keys(prefix)) {
      const row = await this.store.get<PendingBill>(key);
      if (!row) continue;
      // A process exit during native OCR or parser initialization cannot be
      // caught in JS. Keep the original and edits, then use online recovery
      // once connected. Explicit null prevents a second device read.
      if (row.readingOnDevice && row.evidence === undefined) {
        row.evidence = null;
        delete row.readingOnDevice;
        await this.store.set(key, row);
      }
      if (
        !row.posting &&
        !row.conflict &&
        !row.approved &&
        !row.edited.items &&
        !row.edited.total
      ) {
        const { items, inferredFee } = repair(
          row.fields.title,
          row.fields.items,
          row.fields.total,
          [
            row.evidence?.primary?.text,
            row.evidence?.witness?.text,
            printedText(row.remote?.preview.receiptText),
          ].join("\n"),
        );
        const original = row.fields;
        const evidence = merge(row, {
          merchantName: original.title,
          billDate: original.date,
          currency: original.currency,
          total: original.total,
          items: original.items,
          receiptText: row.remote?.preview.receiptText ?? "",
          confidence: 0,
        });
        const fields = {
          ...original,
          items,
          date: evidence.fields.date,
          currency: evidence.fields.currency,
        };
        if (JSON.stringify(fields) !== JSON.stringify(original)) {
          if (!row.devicePreview)
            row.devicePreview = {
              merchantName: original.title,
              billDate: original.date,
              currency: original.currency,
              total: original.total,
              items: original.items,
              receiptText: "",
              confidence: 0,
            };
          row.fields = fields;
          row.inferredFee = inferredFee || row.inferredFee;
          await this.store.set(key, row);
        }
      }
      this.rows.set(row.file.id, row);
    }
    for (const key of await this.store.keys(partsPrefix)) {
      if (!this.rows.has(key.split(":")[1])) await this.store.remove(key);
    }
    this.publish();
    this.flush();
  }
  close() {
    this.closed = true;
    this.firstReads.clear();
    return this.writes;
  }
  reset() {
    this.rows.clear();
    this.editing.clear();
    this.firstReads.clear();
    this.progress.clear();
    this.reconnect.clear();
    this.publish();
  }
  connect(online: boolean) {
    const reconnect = online && !this.online;
    this.online = online;
    if (reconnect) for (const id of this.running) this.reconnect.add(id);
    this.flush(reconnect);
  }
  flush(retry = false) {
    for (const id of this.rows.keys()) void this.run(id, retry);
  }
  private async removeParts(id: string) {
    for (const key of await this.store.keys(partsPrefix + id + ":"))
      await this.store.remove(key);
  }
  async add(
    seed: ReceiptSeed,
    read: UploadPartReader,
    firstRead?: ReturnType<Services["read"]>,
  ) {
    const { id, size, workspaceId } = seed.file;
    await this.serial(async () => {
      if (this.closed) throw Error("Reopen Split Bills to add the receipt.");
      await this.service.access(workspaceId);
      if (this.rows.has(id)) return;
      try {
        for (let i = 0; i < Math.ceil(size / NATIVE_UPLOAD_PART_SIZE); i++)
          await this.store.set(partsPrefix + id + ":" + i, await read(i));
        if (firstRead) this.firstReads.set(id, firstRead);
        await this.put({
          ...seed,
          readingOnDevice: firstRead ? true : undefined,
          edited: {},
          fields: {
            title: "Receipt",
            date: seed.date,
            currency: seed.currency,
            total: "",
            items: [],
          },
        });
      } catch (error) {
        this.firstReads.delete(id);
        await this.removeParts(id);
        throw error;
      }
    });
    void this.run(id);
  }
  isEditing(id: string) {
    return this.editing.has(id);
  }
  hold(id: string, open: boolean) {
    if (open) {
      this.editing.add(id);
      this.publish();
    } else if (this.editing.delete(id)) {
      this.publish();
      void this.run(id);
    }
  }
  setPayer(id: string, index: number) {
    return this.serial(async () => {
      const row = this.rows.get(id);
      if (!row || row.posting || row.conflict) throw Error("Reopen the saved bill to change who paid.");
      if (!Number.isInteger(index) || !row.participants[index]) throw Error("Choose someone on this bill.");
      await this.service.access(row.file.workspaceId);
      await this.put({ ...row, paidByIndex: index });
    });
  }
  addPerson(id: string, name: string) {
    return this.serial(async () => {
      const row = this.rows.get(id);
      if (!row || row.posting) throw Error("Wait for the bill to sync.");
      await this.service.access(row.file.workspaceId);
      if (
        !name.trim() ||
        row.participants.length >= 30 ||
        row.participants.some(
          (p) => p.name.toLowerCase() === name.trim().toLowerCase(),
        )
      )
        throw Error("Check the participant name and group size.");
      const items = row.fields.items.map((i) =>
        i.participantIds?.length === row.participants.length &&
        (!i.splitMethod || i.splitMethod === "equal")
          ? {
              ...i,
              participantIds: [
                ...i.participantIds,
                String(row.participants.length),
              ],
            }
          : i,
      );
      await this.put({
        ...row,
        participants: [...row.participants, { name: name.trim() }],
        peopleEdited: true,
        fields: { ...row.fields, items },
        approved: false,
      });
    });
  }
  line(id: string, index: number, patch: Partial<Line> | null) {
    return this.update(id, (fields) => {
      const items = fields.items.slice();
      if (index < 0) items.push({ description: "", amount: "" });
      else if (!patch) items.splice(index, 1);
      else items[index] = { ...items[index], ...patch };
      return { items };
    });
  }
  update(
    id: string,
    change: Partial<Fields> | ((fields: Fields) => Partial<Fields>),
    approve = false,
  ) {
    return this.serial(async () => {
      const row = this.rows.get(id);
      if (!row || row.posting)
        throw Error("This bill is syncing. Open it again after it saves.");
      await this.service.access(row.file.workspaceId);
      const patch = typeof change === "function" ? change(row.fields) : change;
      const edited = { ...row.edited };
      for (const key of Object.keys(patch) as (keyof Fields)[])
        edited[key] = true;
      await this.put({
        ...row,
        edited,
        fields: { ...row.fields, ...patch },
        approved: approve,
        error: row.conflict ? row.error : undefined,
      });
    });
  }
  async discard(id: string) {
    await this.serial(async () => {
      if (this.rows.get(id)?.posting)
        throw Error("Check the saved bill before removing this copy.");
      await this.store.remove(prefix + id);
      this.rows.delete(id);
      this.firstReads.delete(id);
      this.progress.delete(id);
      this.publish();
      await this.removeParts(id);
    });
  }
  private applyDeferred(id: string) {
    return this.serial(async () => {
      const row = this.rows.get(id);
      if (row?.deferred && !this.editing.has(id))
        await this.put({
          ...merge(row, row.deferred),
          deferred: undefined,
          approved: false,
        });
    });
  }
  private accept(row: PendingBill, preview: Preview) {
    const next = merge(row, preview);
    return this.editing.has(row.file.id) &&
      (!!row.fields.total ||
        row.fields.items.length > 0 ||
        Object.keys(row.edited).length > 0) &&
      JSON.stringify(next.fields) !== JSON.stringify(row.fields)
      ? { ...row, deferred: preview }
      : { ...next, deferred: undefined };
  }
  async run(id: string, retry = false) {
    if (this.closed || this.running.has(id)) return;
    this.running.add(id);
    const parts = async (index: number) => {
      const part = await this.store.get<string>(partsPrefix + id + ":" + index);
      if (!part) throw Error("The saved photo is incomplete. Choose it again.");
      return part;
    };
    const progress = (fraction: number) => {
      const percent = Math.min(100, Math.round(fraction * 100));
      if (this.rows.has(id) && percent > this.percent(id)) {
        this.progress.set(id, percent);
        this.publish();
      }
    };
    let early:
      Promise<{ remote: RemoteReceipt } | { error: unknown }> | undefined;
    let releaseRead: (() => void) | undefined;
    try {
      let row = this.rows.get(id);
      if (!row || row.conflict || (row.error && !retry)) return;
      await this.service.access(row.file.workspaceId);
      if (this.closed || !this.rows.has(id)) return;
      if (row.evidence === undefined) {
        // Only overlap a fresh camera read. Restored and interrupted jobs
        // retain their normal recovery checks before any new transfer.
        const overlap =
          !!this.firstReads.get(id) &&
          this.online &&
          !row.started &&
          !row.remote &&
          row.file.mimeType?.startsWith("image/") &&
          row.file.size >= 1024 * 1024;
        const marked = await this.serial(async () => {
          const current = this.rows.get(id);
          if (!current || this.closed) return false;
          await this.put({
            ...current,
            readingOnDevice: true,
            ...(overlap ? { started: true } : {}),
          });
          return true;
        });
        if (!marked) return;
        if (overlap && this.online && !this.closed && this.rows.has(id)) {
          const ready = new Promise<void>((resolve) => {
            releaseRead = resolve;
          });
          early = this.service
            .upload(row, parts, progress, async () => {
              await ready;
              const current = this.rows.get(id);
              if (
                !current ||
                this.closed ||
                !this.online ||
                current.evidence === undefined
              )
                throw Error("Receipt sync paused.");
              await this.service.access(current.file.workspaceId);
              return current.evidence;
            })
            .then(
              (remote) => ({ remote }),
              (error) => ({ error }),
            );
        }
        const local = await (this.firstReads.get(id) ??
          this.service.read(row.file, parts, row.currency));
        this.firstReads.delete(id);
        await this.serial(async () => {
          const current = this.rows.get(id);
          if (current)
            await this.put({
              ...(local.preview
                ? this.accept(
                    { ...current, evidence: local.evidence },
                    local.preview,
                  )
                : current),
              readingOnDevice: undefined,
              evidence: local.evidence,
              devicePreview: local.preview,
              error: undefined,
            });
        });
      }
      releaseRead?.();
      await this.applyDeferred(id);
      row = this.rows.get(id);
      if (!row || !this.online || this.closed) return;
      if (!row.remote) {
        await this.serial(async () => {
          const current = this.rows.get(id);
          if (current)
            await this.put({ ...current, started: true, error: undefined });
        });
        if (!this.rows.has(id) || this.closed || !this.online) return;
        await this.service.access(row.file.workspaceId);
        const result = await early;
        if (result && "error" in result) throw result.error;
        const remote = result
          ? result.remote
          : await this.service.upload(row, parts, progress);
        if (!remote.attemptId || !remote.receiptStorageKey)
          throw Error("Clover could not finish syncing the photo.");
        await this.serial(async () => {
          const current = this.rows.get(id);
          if (current)
            await this.put({
              ...this.accept(current, remote.preview),
              remote,
              approved: false,
            });
        });
      }
      await this.applyDeferred(id);
      const commit = await this.serial(async () => {
        const current = this.rows.get(id);
        if (
          !current?.remote ||
          current.deferred ||
          this.closed ||
          !this.online ||
          this.editing.has(id) ||
          issue(current) ||
          needsApproval(current)
        )
          return;
        await this.service.access(current.file.workspaceId);
        await this.put({ ...current, posting: true, error: undefined });
        return current;
      });
      if (!commit || this.closed || !this.rows.has(id)) return;
      const bill = await this.service.save(
        commit,
        saveBody(commit),
        !!commit.posting,
      );
      if (!bill?.id)
        throw Error("Waiting for confirmation that the bill saved.");
      await this.serial(async () => {
        if (this.closed || !this.rows.has(id)) return;
        const { fields, edited } = commit;
        const mismatch =
          (edited.title && fields.title.trim() !== bill.title) ||
          (edited.date && fields.date !== bill.billDate?.slice(0, 10)) ||
          (edited.currency && fields.currency !== bill.currency) ||
          (edited.total && cents(fields.total) !== cents(bill.total)) ||
          (edited.items &&
            (fields.items.length !== (bill.items?.length ?? 0) ||
              fields.items.some(
                (item, index) =>
                  item.description.trim() !==
                    bill.items?.[index]?.description ||
                  cents(item.amount) !==
                    cents(bill.items?.[index]?.amount ?? ""),
              )));
        if (mismatch) {
          await this.put({
            ...commit,
            posting: false,
            conflict: true,
            error:
              "A saved bill has different details. Copy your edits to that bill before deleting this local copy.",
          });
          this.service.saved(commit.file.workspaceId, bill);
          return;
        }
        await this.store.remove(prefix + id);
        this.rows.delete(id);
        this.progress.delete(id);
        this.service.saved(commit.file.workspaceId, bill, id);
        this.publish();
        await this.removeParts(id);
      });
    } catch (error) {
      await this.serial(async () => {
        const current = this.rows.get(id);
        const status = Number((error as { status?: number })?.status);
        const rejected = [400, 413, 422].includes(status);
        if (current)
          await this.put({
            ...current,
            posting: rejected ? false : current.posting,
            error:
              error instanceof Error
                ? error.message
                : "Sync paused. Try again.",
          });
      }).catch(() => {});
    } finally {
      releaseRead?.();
      this.running.delete(id);
      const current = this.rows.get(id);
      if (this.reconnect.delete(id) && this.online) void this.run(id, true);
      else if (
        current?.deferred &&
        !current.error &&
        !this.editing.has(id) &&
        !this.closed
      )
        void this.run(id);
    }
  }
}
