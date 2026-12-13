import {strongerPrintedLabel} from "./receipt-secondary-print";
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
    // Keep printed spelling when a later reader substitutes a synonym
    // or spelling variant. Ignore combining marks in faint optical text.
    const fold = (s:string) => s.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase();
    const printed = fold(raw);
    if (printed.includes(fold(item.description)) && !printed.includes(fold(label.trim()))) return item;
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
  // Equal totals alone cannot justify merging two separately assignable
  // purchases, or turning printed menu codes into parts of their names.
  const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const keys = local.items.map((i) =>
    JSON.stringify([key(i.description), i.amount]),
  );
  const lostRepeat =
    aligned.items.length < local.items.length &&
    new Set(keys).size < keys.length;
  const addedCodes =
    aligned.items.length === local.items.length &&
    local.items.length > 1 &&
    aligned.items.some((i) => /^[A-Z]*\d+[ ]/.test(i.description)) &&
    local.items.every((i, j) => {
      const r = aligned.items[j];
      return (
        r.amount === i.amount &&
        key(r.description).replace(/^[a-z0-9]{1,4} +/, "") ===
          key(i.description)
      );
    });
  // Do not let a second reader erase a product prefix or replace a
  // known letter with a placeholder at the same charge.
  const stripped = local.items.length === aligned.items.length &&
    local.items.some((item,i) => {
      const next = aligned.items[i];
      return next.amount === item.amount &&
        ((/[?�]/.test(next.description) && !/[?�]/.test(item.description)) ||
        (/^[A-Z] /.test(item.description) && key(item.description.slice(2)) === key(next.description)));
    });
  const keepRows = hasCheckedBreakdown(local) && (lostRepeat || addedCodes || stripped);
  const selected =
    conflict ||
    keepRows ||
    local.disputedSaleDate ||
    hasCheckedQuantities(local)
      ? { ...local, backupParser: remote.backupParser }
      : aligned;
  const checked = visual && !conflict && !keepRows
      ? supportedDetails(local, selected, visual)
      : selected;
  const final =
    visual && !conflict
      ? corroborateUnitLabels(local, checked, visual)
      : checked;
  // A shorter visual heading sometimes drops a branch or a letter. Only
  // restore it when the original heading contains the whole longer name.
  const compact = (s: string) =>
    s
      .normalize("NFC")
      .toLowerCase()
      .replace(/[^\p{L}\d]/gu, "");
  const full = compact(local.merchantName ?? "");
  const shorter = compact(final.merchantName ?? "");
  const heading = compact(
    (readLocalReceiptOcrText(local.receiptText) ?? "")
      .split("\n")
      .slice(0, 3)
      .join(" "),
  );
  const lostName =
    !conflict &&
    local.checkedLayout === "suggestion" &&
    full.length <= 80 &&
    shorter.length >= 6 &&
    full.length > shorter.length &&
    heading.includes(full) &&
    !heading.includes(shorter) &&
    full.length === shorter.length + 1 &&
    receiptEditDistance(full, shorter) === 1;
  const lostBranch =
    !conflict &&
    local.checkedLayout === "suggestion" &&
    shorter.length >= 6 &&
    full.length <= 80 &&
    full.startsWith(shorter) &&
    local.merchantName
      ?.toLowerCase()
      .startsWith((final.merchantName ?? "").toLowerCase() + " ") &&
    (readLocalReceiptOcrText(local.receiptText) ?? "")
      .split("\n")
      .slice(0, 3)
      .some(
        (line) =>
          compact(line) === full.slice(shorter.length) &&
          /^[\p{L} '-]{2,32}$/u.test(line) &&
          !receiptNonMerchantText(line, local.receiptText),
      ) &&
    heading.includes(full);
  // Preserve a printed product identifier or volume when visual cleanup
  // removed it. Never transfer labels between unequal prices or rows.
  const source = readLocalReceiptOcrText(local.receiptText) ?? "";
  const sameRows =
    final.billDate === local.billDate &&
    final.items.length === local.items.length &&
    final.items.every(
      (item, i) => Number(item.amount) === Number(local.items[i].amount),
    );
  const items =
    !conflict && local.checkedLayout === "suggestion" && sameRows
      ? final.items.map((item, index) => {
          const old = local.items[index];
          if (Number(old.amount) !== Number(item.amount)) return item;
          const sku = old.description.match(/^(\d{8,14}) (.+)$/);
          const lostSku =
            sku &&
            source.includes(sku[1]) &&
            compact(sku[2]) === compact(item.description);
          const lostUnit =
            /\d[,\.]\d+l$/i.test(old.description) &&
            old.description.slice(0, -1) + "1" === item.description &&
            /\b(?:beer|bier|wine|wein|water|wasser|juice|saft)\b|bier\b/i.test(
              old.description,
            );
          const oilCode = /\bOLIVES? .*\bXVOO$/i.test(old.description) &&
            old.description.slice(0, -2) + "00" === item.description;
          return oilCode || lostSku ||
            lostUnit ||
            strongerPrintedLabel(old, item.description)
            ? { ...item, description: old.description }
            : item;
        })
      : final.items;
  // Visual cleanup can reintroduce an earlier OCR error. Restore only labels
  // reconstructed from two optical views with an unambiguous price and a
  // matching basket. A disagreement stays editable and requires review.
  const paired =
    sameRows &&
    local.billDate &&
    local.currency === final.currency &&
    local.total &&
    Number(local.total) === Number(final.total) &&
    local.pairedItemLabels;
  const reviewedItems = paired
    ? items.map((item, index) => {
        const original = local.items[index];
        if (
          !original.amount ||
          items.filter((row) => Number(row.amount) === Number(original.amount))
            .length !== 1
        )
          return item;
        if (
          !paired.some(
            (row) =>
              row.amount === original.amount &&
              row.description === original.description,
          )
        )
          return item;
        return { ...item, description: original.description };
      })
    : items;
  return identifyRegisterCharges(
    {
      ...final,
      items: reviewedItems,
      merchantName:
        lostName || lostBranch || (!conflict && sameRows && local.checkedLayout === "suggestion" &&
          local.merchantName === source.split("\n")[0] &&
          shorter.replace(/([a-z])\1\1/gi, "$1$1") === full) ? local.merchantName : final.merchantName,
      requiresReview: true,
      itemAmountsNeedReview: true,
      confidence: Math.min(50, selected.confidence),
    },
    visual,
  );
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

// A damaged total can sit above a correctly printed card charge. Recover
// only an editable suggestion when independent OCR sees every extension,
// the tender, the same merchant and day, and the visual tax closes exactly.
export function recoverCardExtensions(
  p: Bill,
  v: Record<string, unknown>,
): Bill {
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (
    p.total ||
    !p.requiresReview ||
    !p.backupParser?.schemaValidated ||
    !Array.isArray(v.line_items) ||
    v.line_items.length > 160 ||
    (v.split_allocations instanceof Array && v.split_allocations.length > 0) ||
    !eligible(p, t) ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding ||
    !p.billDate ||
    p.billDate.slice(0, 10) !== v.transaction_date ||
    !p.merchantName ||
    p.merchantName.toLowerCase() !== String(v.merchant_raw).toLowerCase() ||
    receiptNonMerchantText(p.merchantName, t) ||
    p.currency === "MIXED" ||
    v.currency !== p.currency ||
    v.discount ||
    v.tip ||
    v.service_charge ||
    !v.line_items.length ||
    !/^Tax\b/im.test(t) ||
    /\b(?:split tender|change|cash|balance due|declined|pending|partial|discount|refund)\b/i.test(
      t,
    )
  )
    return p;
  const cents = (n: unknown) =>
    typeof n === "number" &&
    Number.isSafeInteger(Math.round(n * 100)) &&
    Math.round(n * 100) / 100 === n &&
    n > 0
      ? Math.round(n * 100)
      : NaN;
  const due = cents(v.total),
    tax = cents(v.tax),
    sub = cents(v.subtotal);
  const pay = [...t.matchAll(/^(?:visa|mastercard|amex) +\$?(\d+\.\d\d)$/gim)];
  if (
    pay.length !== 1 ||
    minor(pay[0][1]) !== due ||
    sub + tax !== due ||
    (p.tax && Number(p.tax) !== v.tax)
  )
    return p;
  const tokens =
    t
      .slice(0, t.search(/^Tax\b/im))
      .match(/\b\d+\.\d\d\b/g)
      ?.map(minor) ?? [];
  const items: Items = [];
  for (const row of v.line_items) {
    const value = cents(row?.amount),
      idx = tokens.indexOf(value);
    if (
      idx < 0 ||
      typeof row.description !== "string" ||
      !row.description.trim() ||
      /\b(?:tax|subtotal|total|payment|cash|tip|visa|change)\b/i.test(
        row.description,
      ) ||
      (row.quantity != null && row.quantity !== 1) ||
      row.participant_allocations?.length ||
      !(row.confidence_score >= 80 && row.confidence_score <= 100) ||
      (row.unit_price != null && row.unit_price !== row.amount) ||
      !String(row.parser_evidence?.source_text).includes(
        (value / 100).toFixed(2),
      )
    )
      return p;
    tokens.splice(idx, 1);
    items.push({
      description: row.description,
      amount: (value / 100).toFixed(2),
    });
  }
  if (sum(items) !== sub) return p;
  return {
    ...p,
    items,
    total: (due / 100).toFixed(2),
    subtotal: (sub / 100).toFixed(2),
    tax: (tax / 100).toFixed(2),
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// Recover a sale header only from independent evidence. A policy heading
// or street address can otherwise survive even a successful visual read.
export function recoverPrintedStore(p: Bill, v: Record<string, unknown>): Bill {
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (
    !p.requiresReview ||
    !p.backupParser?.schemaValidated ||
    !p.total ||
    Number(p.total) !== v.total ||
    !eligible(p, t) ||
    p.currency !== v.currency ||
    typeof v.merchant_raw !== "string" ||
    !(Number(v.confidence_score) >= 88)
  )
    return p;
  const name = v.merchant_raw.trim(),
    key = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]/gu, "");
  if (
    name.length > 80 ||
    key(name).length < 5 ||
    receiptNonMerchantText(name, t) ||
    /\b(?:policy|expires|cashier|customer|receipt|total|refund|payment|order|invoice)\b|@|https?:/i.test(
      name,
    )
  )
    return p;
  const header = t.split("\n").slice(0, 14);
  const policy = /\bpolicy\b.*\bexpires\b/i.test(p.merchantName ?? "");
  const printed = header.some((l) => key(l) === key(name));
  const brand = key(name.replace(/^the +/i, ""));
  if (
    !printed &&
    !(
      policy &&
      brand.length >= 6 &&
      header.some(
        (l) =>
          key(l.match(/\b(?:txt|text) ([a-z0-9]+) to \d+/i)?.[1] ?? "") ===
          brand,
      )
    )
  )
    return p;
  if (
    !policy &&
    !/\b(?:km|urb|street|avenue|road|calle)\b/i.test(p.merchantName ?? "")
  )
    return p;
  let billDate = p.billDate;
  if (
    policy &&
    !billDate &&
    p.currency === "USD" &&
    /\b[A-Z]{2} \d{5}\b/.test(header.join("\n"))
  ) {
    const d = header
      .join("\n")
      .match(/\b(\d\d)\/(\d\d)\/(\d\d) \d+:\d+ [AP]M\b/i);
    const iso = d && "20" + d[3] + "-" + d[1] + "-" + d[2];
    if (
      iso &&
      iso === v.transaction_date &&
      Number.isFinite(Date.parse(iso)) &&
      new Date(iso).toISOString().startsWith(iso)
    )
      billDate = iso;
  }
  return {
    ...p,
    merchantName: name,
    billDate,
    requiresReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Tax-inclusive restaurants print a taxable base below gross item prices.
// Match the entire ordered basket against OCR. Do not add VAT a second time.
export function recoverGrossExtensions(
  p: Bill,
  v: Record<string, unknown>,
): Bill {
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (
    !p.requiresReview ||
    !p.backupParser?.schemaValidated ||
    !eligible(p, t) ||
    !p.total ||
    p.currency !== "EUR" ||
    v.currency !== p.currency ||
    Number(p.total) !== v.total ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding ||
    v.discount ||
    v.tip ||
    v.service_charge ||
    !Array.isArray(v.line_items) ||
    !v.line_items.length ||
    v.line_items.length > 100 ||
    !p.billDate ||
    p.billDate.slice(0, 10) !== v.transaction_date
  )
    return p;
  const recap = t.match(
    /^Base [^\n]*?(\d+[.,]\d\d)\nI\.?V\.?A\.? [^\n]*?(\d+[.,]\d\d)\nTotal: (\d+[.,]\d\d) €$/im,
  );
  if (
    !recap ||
    minor(recap[1]) + minor(recap[2]) !== minor(p.total) ||
    minor(recap[3]) !== minor(p.total) ||
    Number(v.tax) !== minor(recap[2]) / 100 ||
    Number(v.subtotal) !== minor(recap[1]) / 100
  )
    return p;
  const rows = t
    .slice(0, recap.index)
    .trim()
    .split(/^.*CONCEPTO PRECIO .*$/im)[1]
    ?.trim()
    .split("\n");
  if (!rows || rows.length !== v.line_items.length) return p;
  const items: Items = [];
  let matched = 0;
  for (const [j, r] of v.line_items.entries()) {
    const m = rows[j].match(/^(?:\d+ )?(.+) (\d+[.,]\d\d) (\d+[.,]\d\d)$/);
    if (
      !m ||
      typeof r?.description !== "string" ||
      !(r.confidence_score >= 80) ||
      typeof r.amount !== "number" ||
      r.amount <= 0 ||
      r.amount !== Number(r.amount.toFixed(2)) ||
      r.participant_allocations?.length
    )
      return p;
    const key = (s: string) => s.toLowerCase().replace(/[^\p{L}]/gu, "");
    if (
      !key(r.description) ||
      receiptEditDistance(key(m[1]), key(r.description)) >
        Math.ceil(key(m[1]).length * 0.32) ||
      /\b(?:tax|total|cash|payment|discount|iva)\b/i.test(r.description)
    )
      return p;
    if (minor(m[3]) === Math.round(r.amount * 100)) matched++;
    if (
      r.quantity != null &&
      (!Number.isSafeInteger(r.quantity) || r.quantity < 1 || r.quantity > 999)
    )
      return p;
    items.push({
      description: r.description,
      amount: r.amount.toFixed(2),
      quantity: r.quantity ?? undefined,
    });
  }
  if (matched < Math.ceil(rows.length * 0.7) || sum(items) !== minor(p.total))
    return p;
  return {
    ...p,
    items,
    subtotal: p.total,
    tax: null,
    itemAmountsNeedReview: true,
    requiresReview: true,
    confidence: Math.min(p.confidence, 40),
  };
}

// A wrapped modifier can be returned as an unpriced row. Recover a
// reviewable basket only if the printed extension sequence is independently
// visible on the phone, and the quoted subtotal, tax and total all reconcile.
export function recoverWrappedVisual(
  p: Bill,
  phone: Bill | null | undefined,
  v: Record<string, unknown> | undefined,
): Bill {
  if (
    !v ||
    !phone ||
    p.reviewOnlyItems?.length ||
    p.disputedSaleDate ||
    phone.disputedSaleDate ||
    !p.backupParser?.schemaValidated ||
    p.invoiceSuggestion ||
    phone.invoiceSuggestion ||
    p.participants?.length ||
    p.splitAllocations?.length ||
    p.items.some((i) => i.participantIds?.length) ||
    phone.participants?.length ||
    phone.splitAllocations?.length ||
    hasCheckedBreakdown(p) ||
    p.currencyWarning ||
    v.currency !== p.currency ||
    p.currency !== phone.currency ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding ||
    v.discount ||
    v.tip ||
    v.service_charge ||
    !Array.isArray(v.line_items) ||
    v.line_items.length > 80
  )
    return p;
  const cents = (x: unknown) =>
    typeof x === "number" &&
    x > 0 &&
    Number.isSafeInteger(Math.round(x * 100)) &&
    Math.abs(Math.round(x * 100) - x * 100) < 1e-6
      ? Math.round(x * 100)
      : NaN;
  const sub = cents(v.subtotal),
    tax = cents(v.tax),
    total = cents(v.total);
  if (
    sub + tax !== total ||
    (p.tax && amount(p.tax) !== tax) ||
    (p.subtotal && amount(p.subtotal) !== sub) ||
    [phone.total, p.total].some((value) => value && amount(value) !== total)
  )
    return p;
  const quote = String(
    (v.parser_evidence as { source_text?: unknown })?.source_text ?? "",
  ).replace(/(\d),(\d\d)\b/g, "$1.$2");
  const money = (n: number) => (n / 100).toFixed(2);
  if (
    ![sub, tax, total].every((n) => quote.split(/[^0-9.]+/).includes(money(n)))
  )
    return p;
  const raw = readLocalReceiptOcrText(phone.receiptText) ?? "";
  if (
    !/\btax\b/i.test(raw) ||
    !/(?:visa|mastercard|debit|cash|paid)/i.test(raw) ||
    /\b(?:refund|void|unpaid|partial|deposit|discount|gratuity|tip|change due)\b/i.test(
      raw,
    )
  )
    return p;
  const prices: string[] = raw.match(/\b\d+\.\d\d\b/g) ?? [];
  const items: Items = [];
  let index = 0;
  for (const row of v.line_items) {
    const name =
      typeof row?.description === "string" ? row.description.trim() : "";
    if (
      !name ||
      name.length > 150 ||
      !row.parser_evidence?.source_text ||
      row.participant_allocations?.length ||
      /\b(?:tax|total|subtotal|discount|tip|change|payment|visa|cash|balance|coupon|free|void|refund)\b/i.test(
        name,
      )
    )
      return p;
    if (row.amount === null) {
      if (
        !items.length ||
        row.quantity ||
        row.unit_price ||
        /\d/.test(name) ||
        !name
          .split(/\s+/)
          .some(
            (w: string) =>
              w.length >= 4 && raw.toLowerCase().includes(w.toLowerCase()),
          )
      )
        return p;
      items[items.length - 1].description += " " + name;
      continue;
    }
    const n = cents(row.amount);
    if (
      !Number.isFinite(n) ||
      row.quantity > 1 ||
      (row.unit_price != null && cents(row.unit_price) !== n)
    )
      return p;
    index = prices.indexOf(money(n), index);
    if (index < 0) return p;
    index++;
    items.push({ description: name, amount: money(n) });
  }
  if (items.length < 2 || sum(items) !== sub || prices.length !== items.length)
    return p;
  return {
    ...p,
    items,
    subtotal: money(sub),
    tax: money(tax),
    total: money(total),
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// Restore typography on counted till rolls without changing one cent or
// inferring a date from an unreadable month. Require every extension and
// the quantity at the beginning of each independent source quote.
function corroborateUnitLabels(
  local: Bill,
  p: Bill,
  v: Record<string, unknown>,
): Bill {
  if (
    !local.items.some((i) => i.unitPrice && /^\d+ × /.test(i.description)) ||
    !Array.isArray(v.line_items) ||
    v.line_items.length !== local.items.length ||
    !(Number(v.confidence_score) >= 80 && Number(v.confidence_score) <= 100) ||
    !local.merchantName ||
    typeof v.merchant_raw !== "string" ||
    v.currency !== local.currency ||
    p.participants?.length ||
    p.splitAllocations?.length
  )
    return p;
  const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const items: Items = [];
  for (let j = 0; j < local.items.length; j++) {
    const item = local.items[j],
      row = v.line_items[j],
      label = row?.description;
    const quote = row?.parser_evidence?.source_text;
    if (
      typeof label !== "string" ||
      typeof quote !== "string" ||
      !item.quantity ||
      !quote.startsWith(item.quantity + " ") ||
      !compact(quote).includes(compact(label)) ||
      Math.round(Number(row.amount) * 100) !== amount(item.amount ?? "")
    )
      return p;
    const old = item.description.replace(/^\d+ × /, "");
    if (
      !label.trim() ||
      label.length > 120 ||
      receiptEditDistance(compact(old), compact(label)) > 1 ||
      old.replace(/\D/g, "") !== label.replace(/\D/g, "")
    )
      return p;
    items.push({
      ...item,
      description: (item.quantity > 1 ? item.quantity + " × " : "") + label,
    });
  }
  const raw = readLocalReceiptOcrText(local.receiptText) ?? "";
  const head = raw.split("\n").slice(0, 2);
  const merchant = v.merchant_raw.trim();
  const glyphs = (s: string) =>
    s
      .toLowerCase()
      .replace(/8/g, "&")
      .replace(/[iIl|]/g, "l")
      .replace(/[^a-z&]/g, "");
  const supported =
    merchant.length >= 6 &&
    merchant.length <= 80 &&
    head.some((s) => s.trim() === local.merchantName) &&
    [head.join(" "), head.slice().reverse().join(" ")].some(
      (s) => glyphs(s) === glyphs(merchant),
    );
  return { ...p, items, merchantName: supported ? merchant : p.merchantName };
}

// Only name otherwise unidentified register charges if the independent
// image read prints each rate and extension, and the math agrees. Keep
// these as individual rows so an aggregate tax cannot be counted twice.
export function identifyRegisterCharges(
  p: Bill,
  v?: Record<string, unknown>,
): Bill {
  const unknown = p.items.filter(
    (i) => i.description === "Unidentified charge",
  );
  if (
    !p.billDate ||
    !unknown.length ||
    p.checkedLayout !== "suggestion" ||
    !p.requiresReview ||
    p.tax ||
    !p.total ||
    !v ||
    Number(v.total) !== Number(p.total) ||
    v.currency !== p.currency ||
    v.transaction_date !== p.billDate?.slice(0, 10) ||
    !Array.isArray(v.line_items)
  )
    return p;
  const purchases = p.items.filter(
    (i) => i.description !== "Unidentified charge",
  );
  const sub = sum(purchases),
    tax = sum(unknown);
  if (
    !tax ||
    sub + tax !== amount(p.total) ||
    Math.round(Number(v.tax) * 100) !== tax ||
    Math.round(Number(v.subtotal) * 100) !== sub ||
    v.line_items.length !== purchases.length
  )
    return p;
  const quote = String(
    (v.parser_evidence as { source_text?: unknown })?.source_text ?? "",
  );
  const taxes = [...quote.matchAll(/^(TAX +\d+ +([\d.]+) *%) +([\d.]+)$/gim)];
  if (
    (taxes.length && taxes.length !== unknown.length) ||
    new Set(taxes.map((m) => m[3])).size !== taxes.length ||
    new Set(unknown.map((i) => i.amount)).size !== unknown.length
  )
    return p;
  const labels = new Map<string, string>();
  for (const m of taxes) {
    if (
      !unknown.some((i) => i.amount === m[3]) ||
      !(Number(m[2]) > 0 && Number(m[2]) <= 100) ||
      purchases.filter(
        (i) =>
          Math.round((amount(i.amount ?? "") * Number(m[2])) / 100) ===
          amount(m[3]),
      ).length !== 1
    )
      return p;
    labels.set(m[3], m[1]);
  }
  const rows = v.line_items as {
    amount?: number;
    description?: string;
    parser_evidence?: { source_text?: string };
  }[];
  if (
    !purchases.every(
      (i) =>
        rows.filter((r) => r && Number(r.amount) === Number(i.amount))
          .length === 1,
    )
  )
    return p;
  const items = p.items.map((i) => {
    if (i.description === "Unidentified charge")
      return { ...i, description: labels.get(i.amount!) ?? i.description };
    const row = rows.find((r) => r && Number(r.amount) === Number(i.amount));
    const label = row?.description;
    if (
      typeof label !== "string" ||
      !label ||
      label.length > 120 ||
      typeof row?.parser_evidence?.source_text !== "string" ||
      !row.parser_evidence.source_text.includes(label)
    )
      return i;
    const code = label.match(/ (\d{10,14})$/)?.[1];
    const old = i.description.match(/ ([OQ\d]{10,14})$/i)?.[1];
    if (
      !code ||
      !old ||
      old.replace(/[OQ]/gi, "0") !== code ||
      receiptEditDistance(label.toUpperCase(), i.description.toUpperCase()) > 3
    )
      return i;
    return { ...i, description: label };
  });
  if (items.every((i, j) => i.description === p.items[j].description)) return p;
  return {
    ...p,
    items,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}
