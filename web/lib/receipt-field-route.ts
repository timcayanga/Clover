import { printedLabelGlyphs as glyphs } from "../../shared/receipt-section-evidence";
import { settledRideSummary } from "../../shared/receipt-payment-summary";
import type { OpticalTextLine } from "../../shared/device-text-evidence";
import type { ReceiptPreviewResult } from "./split-bill";
import { singlePrintedPurchaseDate } from "./receipt-date-evidence";
import type { ImagePreview } from "./import-image-validation.server";
import { isReceiptTenderLabel } from "../../shared/split-bill-experience";

type Field = "merchant" | "items" | "date";
export type ReceiptFieldRegion = { field: Field; top: number; bottom: number; left?: number; right?: number };
type Route = ReceiptFieldRegion;
const money = (v: unknown) =>
  /^\d{1,8}(?:\.\d{1,2})?$/.test(String(v)) ? Math.round(Number(v) * 100) : NaN;

// Both parsers must agree with independent printed section evidence for the
// fields we omit. A balanced sum alone cannot establish the product labels.
export function receiptFieldRoute(
  local: ReceiptPreviewResult | null | undefined,
  online: ReceiptPreviewResult,
  boxes: OpticalTextLine[],
): Route | null {
  const proof = local?.sectionEvidence;
  if (
    !local ||
    !proof ||
    !proof.printedCurrency ||
    !proof.total ||
    local.total !== proof.total ||
    online.total !== proof.total ||
    local.currency !== proof.currency ||
    online.currency !== proof.currency ||
    local.invoiceSuggestion ||
    online.invoiceSuggestion ||
    local.currencyWarning ||
    online.currencyWarning ||
    [local, online].some(
      (p) =>
        p.participants.length ||
        p.splitAllocations.length ||
        p.discount ||
        p.tip ||
        p.tax ||
        p.serviceCharge ||
        p.rounding,
    )
  )
    return null;
  const uncertain: Field[] = [];
  if (
    !proof.merchant ||
    local.merchantName !== proof.merchant ||
    online.merchantName !== proof.merchant
  )
    uncertain.push("merchant");
  if (
    local.disputedSaleDate ||
    online.disputedSaleDate ||
    !proof.date ||
    online.billDate !== proof.date ||
    local.billDate !== proof.date
  )
    uncertain.push("date");
  const items = proof.items;
  if (
    !items?.length ||
    ![local, online].every(
      (p) =>
        p.items.length === items.length &&
        p.items.every(
          (v, i) =>
            v.description === items[i].description &&
            money(v.amount) === money(items[i].amount),
        ),
    ) ||
    items.reduce((n, v) => n + money(v.amount), 0) !== money(proof.total)
  )
    uncertain.push("items");
  if (uncertain.length !== 1 || !boxes.length) return null;
  const field = uncertain[0];
  const headers = boxes.filter(
    (v) =>
      /^(?:description|item(?: name)?|product)(?:\s+(?:unit|qty|quantity|price|amount|total)){0,5}$/i.test(
        v.text.trim(),
      ) && v.box[2] - v.box[0] > v.box[3] - v.box[1],
  );
  if (
    !headers.length ||
    Math.max(...headers.map((v) => v.box[1])) -
      Math.min(...headers.map((v) => v.box[1])) >
      0.035
  )
    return null;
  const head = headers[0].box;
  const ends = boxes.filter(
    (v) =>
      /^(?:sub\s*total|grand total|total(?: amount)?)(?:\s*[:.]?\s*(?:[$₱€£]|[A-Z]{3})?\s*\d[\d,.]*)?$/i.test(
        v.text.trim(),
      ) && v.box[1] > head[3],
  );
  if (!ends.length) return null;
  const boundary = Math.min(...ends.map((v) => v.box[1]));
  const dates = boxes.filter((v) =>
    /^(?:(?:sale|purchase)\s+)?date\s*:/i.test(v.text.trim()),
  );
  const dateBox = dates.length === 1 ? dates[0].box : null;
  if (field === "date" && (!dateBox || dateBox[1] >= head[1])) return null;
  const top =
    field === "merchant"
      ? 0
      : Math.max(0, (field === "date" ? dateBox![1] : head[1]) - 0.015);
  const bottom =
    field === "merchant"
      ? head[1]
      : field === "date"
        ? Math.min(head[1], dateBox![3] + 0.025)
        : boundary;
  if (bottom - top < 0.025 || bottom - top > 0.65 || bottom > 1) return null;
  if (
    field === "items" &&
    !boxes.some(
      (v) => v.box[1] >= head[3] && v.box[3] <= bottom && /\d/.test(v.text),
    )
  )
    return null;
  return { field, top, bottom };
}

export function receiptFieldPixels(
  r: Omit<Route, "field">,
  frame: ImagePreview,
): ImagePreview {
  const top = Math.floor(frame.height * r.top);
  const end = Math.ceil(frame.height * r.bottom);
  const stride = frame.width * 3;
  if (r.left !== undefined && r.right !== undefined) {
    const left = Math.floor(frame.width * r.left);
    const right = Math.ceil(frame.width * r.right);
    const width = right - left;
    const data = Buffer.alloc(width * (end - top) * 3);
    for (let y = top; y < end; y++) {
      frame.data.copy(data, (y-top) * width * 3, y*stride + left*3, y*stride + right*3);
    }
    return {data, width, height: end - top};
  }
  return {
    data: frame.data.subarray(top * stride, end * stride),
    width: frame.width,
    height: end - top,
  };
}

export async function receiptFieldPage(
  field: Omit<Route, "field">,
  frame: ImagePreview,
) {
  const { default: sharp } = await import("sharp");
  const { data, width, height } = receiptFieldPixels(field, frame);
  const bytes = await sharp(data, { raw: { width, height, channels: 3 } })
    .resize({ width: 1600, withoutEnlargement: true })
    .jpeg({ quality: 92 })
    .toBuffer();
  return {
    page: 1,
    dataUrl: "data:image/jpeg;base64," + bytes.toString("base64"),
  };
}

// A field read has no authority to replace any other financial value. Use
// explicit merchant/date labels or complete priced rows with an independent
// printed payable. Unreadable rows remain open for a visual review.
export function applyFieldText(
  field: Field,
  base: ReceiptPreviewResult,
  text: string,
) {
  const rows = text
    .split(/\r?\n/)
    .map((v) => v.trim())
    .filter(Boolean);
  if (field === "merchant") {
    // Independent OCR of the isolated logo can corroborate the spelling.
    if (base.merchantName && rows.some(row => row.toLowerCase() === base.merchantName!.toLowerCase()))
      return {...base, requiresReview: true};
    const names = rows.flatMap((row) => {
      const m =
        /^(?:merchant|store name|trading name)\s*:\s*([\p{L}][\p{L}\p{N} '&.-]{1,64})$/iu.exec(
          row,
        );
      return m ? [m[1].trim()] : [];
    });
    return names.length === 1
      ? { ...base, merchantName: names[0], requiresReview: true }
      : null;
  }
  if (field === "date") {
    const cashierStamp = rows.some(row => /^cashier\b/i.test(row)) &&
      rows.some(row => /\b\d{1,2}:\d{2}:\s*\d{2}\b/.test(row)) &&
      !rows.some(row => /permit|accred|issued|printed|expir/i.test(row));
    const dated = rows.some((row) => /^(?:(?:sale|purchase)\s+)?date\s*:/i.test(row));
    const date = (dated || cashierStamp) && singlePrintedPurchaseDate(text);
    if (cashierStamp && !dated && date && date.slice(5,10) !== base.billDate?.slice(5,10)) return null;
    return date && !base.disputedSaleDate
      ? { ...base, billDate: date, requiresReview: true }
      : null;
  }
  const items = [];
  for (const row of rows) {
    if (
      /^(?:description|item(?: name)?|product)(?:\s+(?:unit|qty|quantity|price|amount|total)){0,5}$/i.test(
        row,
      )
    )
      continue;
    const match =
      /^([\p{L}][\p{L}\p{N} &’'(),/.-]{0,90}?)\s+([0-9]{1,7}[.,]\d{2})$/u.exec(
        row,
      );
    if (
      !match ||
      /\d[.,]\d{2}\b|^(?:total|subtotal|service charge|tax|amount|cash|change)\b/i.test(
        match[1],
      ) ||
      isReceiptTenderLabel(match[1])
    )
      return null;
    const amount = match[2].replace(",", ".");
    if (!(money(amount) > 0)) return null;
    items.push({ description: match[1].trim(), amount });
  }
  if (
    !items.length || !preservesPrintedAmounts(base, items) ||
    items.reduce((sum, v) => sum + money(v.amount), 0) !== money(base.total)
  )
    return null;
  return { ...base, items, itemAmountsNeedReview: true, requiresReview: true };
}

// Preserve independently verified item extensions while refining their text.
function preservesPrintedAmounts(base: ReceiptPreviewResult, rows: {amount:string|null}[]) {
  const evidence = base.sectionEvidence;
  if (!evidence?.printedCurrency || !evidence.items?.length || !evidence.total ||
      evidence.total !== base.total || !evidence.items.every((row,i) =>
        row.amount === base.items[i]?.amount && row.description === base.items[i]?.description)) return true;
  return rows.length === evidence.items.length && rows.every((row,i) => money(row.amount) === money(evidence.items![i].amount));
}

export function scopedReceiptResult(
  field: Field,
  base: ReceiptPreviewResult,
  read: ReceiptPreviewResult,
) {
  if (!read.backupParser?.schemaValidated) return base;
  const review = { backupParser: read.backupParser, requiresReview: true };
  if (field === "merchant")
    return read.merchantName && read.merchantName !== base.merchantName
      ? { ...base, ...review, merchantName: read.merchantName }
      : base;
  if (field === "date")
    return read.billDate &&
      !read.disputedSaleDate &&
      read.billDate !== base.billDate
      ? { ...base, ...review, billDate: read.billDate }
      : base;
  if (
    !read.items.length || !preservesPrintedAmounts(base, read.items) ||
    read.items.some(
      (v) =>
        !v.description.trim() ||
        /^(?:sub\s*total|total|change|quantity|amount)\b/i.test(
          v.description,
        ) ||
        isReceiptTenderLabel(v.description) ||
        !(money(v.amount) > 0),
    ) ||
    read.items.reduce((n, v) => n + money(v.amount), 0) !== money(base.total)
  )
    return base;
  return { ...base, ...review, ...(read.sectionEvidence?.refinedLabels ? {sectionEvidence:read.sectionEvidence} : {}), items: read.items };
}

// For several uncertain fields, retain the storefront, table and monetary
// summary together. Drop only margins and a clearly separated nonfinancial
// footer. Tenders, currencies, adjustments and later dated text extend the crop.
export function receiptContentRegion(boxes: OpticalTextLine[]) {
  const settled = settledRideSummary(boxes);
  if (settled) return settled.region;
  const heads = boxes.filter(
    ({ text, box }) =>
      /^(?:item|description|product)(?:\s+(?:price|qty|quantity|amount|total))*$/i.test(
        text.trim(),
      ) && box[2] - box[0] > box[3] - box[1],
  );
  if (
    !heads.length ||
    Math.max(...heads.map((v) => v.box[1])) -
      Math.min(...heads.map((v) => v.box[1])) >
      0.05
  )
    return null;
  const headerEnd = Math.max(...heads.map((v) => v.box[3]));
  const bounds = boxes.filter(
    (v) =>
      v.box[1] > headerEnd &&
      /^(?:grand total|total(?: amount| due| paid)?|amount paid)\b/i.test(
        v.text,
      ) &&
      !/^total (?:items|qty|points)/i.test(v.text),
  );
  if (
    !bounds.length ||
    !boxes.some((v) => v.box[3] < headerEnd && /\p{L}{3}/u.test(v.text))
  )
    return null;
  const summary = Math.max(...bounds.map((v) => v.box[3]));
  const relevant = boxes.filter(
    (v) =>
      v.box[1] <= summary + 0.035 ||
      /\d|[$₱£€¥]|\b(?:paid|currency|tender|cash|balance|change|refund|tax|service|discount|tip|rounding|total|customer copy|receipt)\b/i.test(
        v.text,
      ),
  );
  const top = Math.max(0, Math.min(...boxes.map((v) => v.box[1])) - 0.055);
  const bottom = Math.min(
    1,
    Math.max(...relevant.map((v) => v.box[3])) + 0.045,
  );
  if (bottom - top < 0.15 || bottom - top > 0.82) return null;
  return { top, bottom };
}

// The general backup merger may retain the original items when a cropped
// photo contains no total. Here the complete receipt already proved each
// extension. Use only optically similar names from the matching priced row.
export function scopedRegisterLabels(base: ReceiptPreviewResult, merged: ReceiptPreviewResult, raw: Record<string,unknown>) {
  const proof = base.sectionEvidence;
  if (!merged.backupParser?.schemaValidated || !proof?.printedCurrency || !proof.items?.length ||
      proof.total !== base.total || proof.items.length !== base.items.length ||
      !Array.isArray(raw.line_items) || raw.line_items.length !== base.items.length) return merged;
  const visual = raw.line_items;
  if (!base.items.every((item,i) => item.description === proof.items![i].description &&
      money(item.amount) === money(proof.items![i].amount) && money(visual[i]?.amount) === money(item.amount))) return merged;
  const items = base.items.map((item,i) => {
    const row = visual[i];
    const printed = typeof row?.parser_evidence?.source_text === "string" ?
      /^\d+\s+(.+?)\s+@\d/.exec(row.parser_evidence.source_text)?.[1] : null;
    const candidate = printed ?? row?.description;
    const size = typeof candidate === "string" && /(\d+)(ml|kg|mg|g|l)$/i.exec(candidate);
    // Anchor the suffix on the visual read. The final letter of a product
    // name can itself look like a digit (e.g. the "o" in mango).
    const stem = size ? item.description.slice(0, -size[0].length) : "";
    const sized = size && stem.length >= 4 &&
      item.description.toLowerCase().endsWith(size[2].toLowerCase()) &&
      glyphs(item.description.slice(stem.length)) === glyphs(size[0]) &&
      stem.slice(-4).toLowerCase() === candidate.slice(0,size.index).slice(-4).toLowerCase() &&
      row.parser_evidence?.source_text?.includes(size[0]) ? stem + size[0] : null;
    const label = typeof candidate === "string" && glyphs(candidate) === glyphs(item.description) ? candidate : sized;
    if (typeof label !== "string" || !label.trim() || !(row.confidence_score >= 85) ||
        typeof row.parser_evidence?.source_text !== "string" || (label !== sized && !row.parser_evidence.source_text.includes(label)) ||
        glyphs(label) !== glyphs(item.description) || isReceiptTenderLabel(label)) return item;
    // Keep the compact register spelling when the second read inserts spaces
    // inside a single printed product code.
    const description = /\s/.test(item.description) ? label.trim() : label.replace(/\s/g,"");
    return {...item,description};
  });
  return items.some((item,i) => item.description !== base.items[i].description) ?
    {...merged,items,sectionEvidence:{...proof,refinedLabels:true,items:items.map((item,i)=>({description:item.description,amount:proof.items![i].amount}))}} : merged;
}
