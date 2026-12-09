import { receiptEditDistance } from "./receipt-paired-header";
import {
  editableReceiptItems,
  receiptNonMerchantText,
} from "../../shared/split-bill-experience";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";

type Items = Bill["items"];
import { minor, amount, sum, eligible } from "./receipt-checked-layout";
// The visual reader can resolve a faint letter without replacing the
// phone's amounts. Require the same ordered basket and purchase date.
// This never authorizes automatic allocation.
export function corroborateCheckedPrint(
  current: Bill,
  phone: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  // Preserve the phone's location currency when a visual reader quotes
  // the same local currency symbol and prices but normalization fell back.
  if (
    phone?.checkedLayout &&
    phone.currency === "MYR" &&
    v.currency === "RM" &&
    current.currencySource === "user_default" &&
    !current.currencyWarning &&
    !current.currencyMentions.length &&
    current.total === phone.total &&
    Number(v.total) === Number(phone.total) &&
    phone.total &&
    /\bRM\b/.test(readLocalReceiptOcrText(phone.receiptText) ?? "") &&
    !current.participants?.length &&
    !current.splitAllocations?.length &&
    current.requiresReview
  )
    current = {
      ...current,
      currency: "MYR",
      currencySource: "receipt_location",
      confidence: Math.min(45, current.confidence),
    };
  if (
    phone?.checkedLayout === "suggestion" &&
    current.requiresReview &&
    phone.total &&
    current.total === phone.total &&
    !current.disputedSaleDate &&
    !current.currencyWarning &&
    !current.invoiceSuggestion &&
    !current.participants?.length &&
    !current.splitAllocations?.length
  ) {
    const raw = readLocalReceiptOcrText(phone.receiptText) ?? "";
    const first = raw.split("\n")[0].toLowerCase();
    // A near-identical storefront in two optical views outranks a stray
    // uncorroborated word when the server has no visual merchant evidence.
    if (
      !v.merchant_raw &&
      first.length >= 5 &&
      phone.merchantName?.toLowerCase().startsWith(first) &&
      phone.billDate?.slice(0, 10) === current.billDate?.slice(0, 10) &&
      !receiptNonMerchantText(phone.merchantName, raw) &&
      /^APPROVED - Purchase$/im.test(raw)
    )
      return {
        ...current,
        merchantName: phone.merchantName,
        confidence: Math.min(45, current.confidence),
      };
    // A survey invitation is never a storefront. Use the visual heading
    // only when the independent prices agree, retaining date uncertainty.
    if (
      !phone.merchantName &&
      typeof v.merchant_raw === "string" &&
      v.merchant_raw.length <= 100 &&
      Number(v.confidence_score) >= 85 &&
      !receiptNonMerchantText(v.merchant_raw, raw) &&
      receiptNonMerchantText(current.merchantName, raw) &&
      Array.isArray(v.line_items) &&
      v.line_items.length === phone.items.length &&
      v.line_items.every(
        (r, j) =>
          typeof r?.amount === "number" &&
          Math.round(r.amount * 100) === amount(phone.items[j].amount ?? ""),
      )
    )
      return {
        ...current,
        merchantName: v.merchant_raw,
        confidence: Math.min(45, current.confidence),
      };
  }
  if (
    !phone ||
    !phone.checkedLayout ||
    !current.requiresReview ||
    !phone.total ||
    !phone.billDate ||
    !phone.merchantName ||
    !eligible(phone, readLocalReceiptOcrText(phone.receiptText) ?? "") ||
    current.disputedSaleDate ||
    current.currencyWarning ||
    current.invoiceSuggestion ||
    current.participants?.length ||
    current.splitAllocations?.length ||
    current.items.some((i) => i.participantIds?.length) ||
    (current.total && amount(current.total) !== amount(phone.total)) ||
    (current.billDate &&
      current.billDate.slice(0, 10) !== phone.billDate.slice(0, 10)) ||
    v.transaction_date !== phone.billDate.slice(0, 10) ||
    typeof v.total !== "number" ||
    Math.round(v.total * 100) !== amount(phone.total) ||
    typeof v.merchant_raw !== "string" ||
    Number(v.confidence_score) < 85 ||
    !Number.isFinite(Number(v.confidence_score))
  )
    return current;
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]/gu, "");
  const near = (a: string, b: string) => {
    if (a === b) return true;
    if (
      Math.min(a.length, b.length) < 4 ||
      Math.abs(a.length - b.length) > 2 ||
      Math.max(a.length, b.length) > 120
    )
      return false;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const row = [i];
      for (let j = 1; j <= b.length; j++)
        row.push(
          Math.min(
            row[j - 1] + 1,
            prev[j] + 1,
            prev[j - 1] + Number(a[i - 1] !== b[j - 1]),
          ),
        );
      prev = row;
    }
    return prev[b.length] <= Math.min(3, Math.ceil(a.length / 4));
  };
  const rows = v.line_items;
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length !== phone.items.length ||
    !near(norm(phone.merchantName), norm(v.merchant_raw)) ||
    !v.merchant_raw.trim() ||
    v.merchant_raw.length > 100
  )
    return current;
  const items: Items = [];
  for (const [j, i] of phone.items.entries()) {
    let r = rows[j];
    if (r && typeof r.description === "string") {
      const stripped = r.description.replace(/^[A-Z]{1,4}\d{3,}\s+/i, "");
      if (
        stripped !== r.description &&
        near(norm(i.description), norm(stripped))
      ) {
        const code = r.description.split(/\s+/)[0];
        if ((readLocalReceiptOcrText(phone.receiptText) ?? "").includes(code))
          r = { ...r, description: stripped };
      }
    }
    if (
      !r ||
      typeof r.description !== "string" ||
      !r.description.trim() ||
      r.description.length > 150 ||
      typeof r.amount !== "number" ||
      Math.round(r.amount * 100) !== amount(i.amount ?? "") ||
      !(Number(r.confidence_score) >= 85) ||
      !near(norm(i.description), norm(r.description))
    )
      return current;
    items.push({ ...i, description: r.description });
  }
  if (phone.checkedLayout !== "suggestion") {
    if (
      norm(current.merchantName ?? "") === norm(v.merchant_raw) ||
      current.items.length !== items.length ||
      !current.total ||
      current.currency !== phone.currency ||
      current.items.some(
        (i, j) =>
          amount(i.amount ?? "") !== amount(items[j].amount ?? "") ||
          norm(i.description) !== norm(items[j].description),
      )
    )
      return current;
    return {
      ...current,
      merchantName: v.merchant_raw,
      requiresReview: true,
      itemAmountsNeedReview: true,
      confidence: Math.min(65, current.confidence),
    };
  }
  if (
    current.currency !== phone.currency ||
    sum(items) !== amount(phone.total) ||
    (v.currency && v.currency !== phone.currency) ||
    current.discount ||
    current.tip ||
    current.serviceCharge ||
    current.rounding ||
    current.reviewOnlyItems?.length
  )
    return current;
  return {
    ...current,
    merchantName: v.merchant_raw,
    items,
    total: phone.total,
    subtotal: phone.subtotal,
    tax: phone.tax,
    billDate: phone.billDate,
    backupParser: current.backupParser,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(50, current.confidence),
  };
}

// Restore a dropped leading decimal only when another optical view
// prints it, the same cash and change digits occur once, and they settle
// the independently reconciled payable exactly. Never alter raw text.
export function cashDecimalEvidence(
  raw: string,
  detail: string,
  total: string | null,
) {
  const a = raw.match(/^CASH\s+(\d+\.\d\d)\nCHANGE\s+(\d\d)$/im);
  const b = detail.match(/^CASH\s+(\d+\.\d\d)\nCHANGE\s+0?\.(\d\d)$/im);
  if (
    !a ||
    !b ||
    !total ||
    a[1] !== b[1] ||
    a[2] !== b[2] ||
    minor(a[1]) - Number(a[2]) !== amount(total)
  )
    return null;
  for (const text of [raw, detail]) {
    if (
      text.match(/^CASH\b/gim)?.length !== 1 ||
      text.match(/^CHANGE\b/gim)?.length !== 1 ||
      !text.includes("TOTAL " + total) ||
      /\b(?:visa|mastercard|split tender|cash back)\b/i.test(text)
    )
      return null;
  }
  return raw.replace(a[0], "CASH " + a[1] + "\nCHANGE 0." + a[2]);
}

// One bad optical price must not discard independent spelling evidence
// elsewhere in the table. Keep every phone amount, position and modifier.
function supportedDetails(
  local: Bill,
  selected: Bill,
  v: Record<string, unknown>,
): Bill {
  const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]/gu, "");
  if (!Array.isArray(v.line_items) || v.line_items.length > 160)
    return selected;
  // Attach unpriced continuations only to the preceding visual row.
  const rows: {
    description: string;
    amount: number;
    confidence_score: number;
  }[] = [];
  for (const row of v.line_items) {
    if (!row || typeof row.description !== "string" || !row.description.trim())
      return selected;
    if (row.amount === null) {
      const prev = rows[rows.length - 1];
      if (!prev) return selected;
      prev.description += " " + row.description;
      prev.confidence_score = Math.min(
        prev.confidence_score,
        Number(row.confidence_score),
      );
    } else rows.push({ ...row });
  }
  if (
    local.checkedLayout !== "suggestion" ||
    !local.merchantName ||
    !hasCheckedBreakdown(local) ||
    local.invoiceSuggestion ||
    selected.invoiceSuggestion ||
    local.currencyWarning ||
    selected.currencyWarning ||
    local.participants?.length ||
    local.splitAllocations?.length ||
    typeof v.merchant_raw !== "string" ||
    key(v.merchant_raw) !== key(local.merchantName) ||
    !(Number(v.confidence_score) >= 80 && Number(v.confidence_score) <= 100) ||
    (v.currency && v.currency !== local.currency) ||
    selected.currency !== local.currency ||
    Number(selected.total) !== Number(local.total) ||
    Number(v.total) !== Number(local.total) ||
    local.items.length > 80 ||
    selected.participants?.length ||
    selected.splitAllocations?.length ||
    local.items.some(
      (i) =>
        i.participantIds?.length ||
        i.complimentary ||
        i.description.length > 120,
    ) ||
    rows.length !== local.items.length ||
    (selected.billDate && selected.billDate.slice(0, 10) !== v.transaction_date)
  )
    return selected;
  const samePrice = (j: number) =>
    typeof rows[j]?.amount === "number" &&
    Math.round(rows[j].amount * 100) === amount(local.items[j].amount ?? "");
  const agrees = local.items.every((_, j) => samePrice(j));
  // A date conflict cannot invalidate spelling on a separately matched row.
  // Only suggest the alternate day when the visual reader independently
  // agrees with the entire printed basket. Keep the dispute flag for review.
  const date = local.disputedSaleDate ? local.alternateOpticalDate : null;
  const resolveDate =
    !!date &&
    date === v.transaction_date &&
    Number(v.confidence_score) >= 85 &&
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date &&
    agrees &&
    Number(v.subtotal) === Number(local.subtotal) &&
    Number(v.tax ?? 0) === Number(local.tax ?? 0) &&
    Number(v.service_charge ?? 0) === Number(local.serviceCharge ?? 0);
  if (
    local.billDate &&
    v.transaction_date &&
    local.billDate.slice(0, 10) !== v.transaction_date
  )
    return selected;
  if (
    !local.billDate &&
    !resolveDate &&
    !agrees &&
    !rows.every((_, j) => samePrice(j) || Number(rows[j].confidence_score) < 90)
  )
    return selected;
  const items = local.items.map((item, j) => {
    const r = rows[j],
      label = r?.description;
    if (
      !samePrice(j) ||
      !(
        Number(r.confidence_score) >= 80 && Number(r.confidence_score) <= 100
      ) ||
      typeof label !== "string" ||
      label.length > 120 ||
      !label.trim() ||
      item.description.length > 120 ||
      /\b(?:total|tax|payment|cash|visa|mastercard|change)\b/i.test(label)
    )
      return item;
    const a = key(item.description),
      b = key(label);
    if (
      !a ||
      !b ||
      a === b ||
      (item.description.match(/\d+/g) ?? []).join("|") !==
        (label.match(/\d+/g) ?? []).join("|") ||
      /\b(?:no|without|allergy|extra|minus)\b/i.test(
        item.description + " " + label,
      ) ||
      label.trim().split(/\s+/).length <
        item.description.trim().split(/\s+/).length ||
      receiptEditDistance(a, b) >
        Math.floor(
          Math.max(a.length, b.length) *
            (Number(r.confidence_score) >= 90 || agrees ? 0.34 : 0.2),
        )
    )
      return item;
    // A one-letter change in a short name is often a different product.
    // Preserve it unless the optical text independently contains the replacement.
    const words = item.description.toLowerCase().split(/\s+/);
    const proposed = label.toLowerCase().split(/\s+/);
    const raw = readLocalReceiptOcrText(local.receiptText)?.toLowerCase() ?? "";
    if (
      words.length === proposed.length &&
      proposed.some(
        (w, k) => w.length <= 4 && key(w) !== key(words[k]) && !raw.includes(w),
      )
    )
      return item;
    // Equal prices need unique text support, even if the two reads changed order.
    if (
      local.items.some(
        (other, k) =>
          k !== j &&
          amount(other.amount ?? "") === amount(item.amount ?? "") &&
          receiptEditDistance(key(other.description), b) <=
            receiptEditDistance(a, b),
      )
    )
      return item;
    return { ...item, description: label.trim() };
  });
  if (!resolveDate && items.every((item, j) => item === local.items[j]))
    return selected;
  return {
    ...local,
    backupParser: selected.backupParser,
    items,
    billDate: resolveDate ? date : local.billDate,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, local.confidence),
  };
}

export function hasCheckedQuantities(p: Bill) {
  return (
    p.checkedLayout === "suggestion" &&
    p.requiresReview &&
    p.items.length >= 8 &&
    p.items.every(
      (i) => Number.isSafeInteger(i.quantity) && Number(i.quantity) > 0,
    ) &&
    hasCheckedBreakdown(p)
  );
}

// Choose an entire monetary breakdown. Never splice a visually read total
// onto unrelated rows, and never downgrade a balanced table to a partial one.
export function retainCheckedReview(
  local: Bill,
  remote: Bill,
  visual?: Record<string, unknown>,
): Bill {
  const aligned = visual
    ? corroborateCheckedPrint(remote, local, visual)
    : remote;
  const conflict =
    !visual ||
    !aligned.total ||
    Number(aligned.total) !== Number(local.total) ||
    (visual.total != null && Number(visual.total) !== Number(local.total)) ||
    aligned.currency !== local.currency ||
    !!aligned.invoiceSuggestion ||
    !!aligned.currencyWarning ||
    (hasCheckedBreakdown(local) && !hasCheckedBreakdown(aligned));
  const selected =
    conflict || local.disputedSaleDate || hasCheckedQuantities(local)
      ? { ...local, backupParser: remote.backupParser }
      : aligned;
  return {
    ...(visual && !conflict
      ? supportedDetails(local, selected, visual)
      : selected),
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(50, selected.confidence),
  };
}

export function hasCheckedBreakdown(p: Bill) {
  const rows = editableReceiptItems(p);
  return (
    !!p.total &&
    Number(p.total) > 0 &&
    rows.length > 0 &&
    rows.every((i) => i.amount != null && Number.isFinite(Number(i.amount))) &&
    rows.reduce((s, i) => s + Math.round(Number(i.amount) * 100), 0) ===
      Math.round(Number(p.total) * 100)
  );
}
