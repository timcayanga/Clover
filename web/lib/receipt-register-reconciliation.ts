import { editableReceiptItems } from "../../shared/split-bill-experience";
import type { ReceiptPreviewResult } from "./split-bill";

import {
  hasConflictingReceiptTotalReading,
  receiptDateDisagreements,
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const cents = (s: string) => Math.round(Number(s) * 100);
const money = (n: number) => (n / 100).toFixed(2);
type Bill = ReceiptPreviewResult;
// A matching price alone cannot identify an item. Require distinctive
// printed words near that price, allowing minor OCR damage in a longer name.
function supportsLabel(label: string, segment: string) {
  const words = label
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 4);
  const evidence = new Set(segment.toLowerCase().split(/[^a-z]+/));
  return (
    words.length > 0 &&
    words.filter((word) => evidence.has(word)).length * 2 >= words.length
  );
}

function review(p: Bill, patch: Partial<Bill>): Bill {
  return {
    ...p,
    ...patch,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Use the printed price sequence as an independent check on the visual read.
// Summary charges must each be printed and must explain the exact difference.
// Never pick a subset of prices simply because it adds to the total.
export function reconcilePrintedExtensions(
  p: Bill,
  phone: Bill | null | undefined,
  visual: Record<string, unknown> | null,
): Bill {
  if (
    !phone ||
    !visual ||
    !p.total ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 80 ||
    !p.itemAmountsNeedReview ||
    editableReceiptItems(p).length > 0 ||
    (p.currency !== phone.currency &&
      !(p.currency === "MYR" && phone.currencySource === "user_default")) ||
    p.currency === "MIXED" ||
    (phone.total && phone.total !== p.total) ||
    [phone, p].some(
      (b) =>
        b.currencyWarning ||
        b.participants.length ||
        b.splitAllocations.length ||
        b.reviewOnlyItems?.length ||
        b.tip ||
        hasConflictingReceiptTotalReading(
          readReceiptOpticalEvidence(b.receiptText),
        ),
    ) ||
    visual.tip ||
    !Array.isArray(visual.line_items) ||
    !visual.line_items.length ||
    visual.line_items.length > 120
  )
    return p;
  const source = readLocalReceiptOcrText(p.receiptText),
    device = readLocalReceiptOcrText(phone.receiptText);
  // A fluctuating visual score must not discard an independently balanced
  // inventory table. Only this reviewed path may use the lower score.
  if ((p.backupParser.confidence ?? 0) < 90) {
    if (!source || !device || source === device || visual.discount ||
        p.currency !== "MYR" || phone.currency !== "MYR" ||
        [source,device].some(t => classifyUnsettledPurchaseDocument(t) ||
          /\b(?:void|refund|unpaid|reversal|deposit|partial|USD|SGD|EUR)\b/i.test(t))) return p;
    const payments = [...device.matchAll(/^Cash +-(\d+\.\d\d)$/gim)];
    const gross = [...device.matchAll(/^Total RM Including GST \d+% +(\d+\.\d\d)$/gim)];
    if (payments.length !== 1 || gross.length !== 1 ||
        payments[0][1] !== p.total || gross[0][1] !== p.total) return p;
    return inclusiveInventory(p,phone,visual,source) ?? p;
  }
  const coded =
    source && device && barcodeCash(p, phone, visual, source, device);
  if (coded) return coded;
  if (p.currency !== phone.currency) return p;
  const raw = source && netPriceEvidence(source, visual.discount);
  // An aggregate discount is descriptive only if every printed reduction
  // was already applied to its corresponding net price and their sum agrees.
  if (visual.discount && (!raw || /discount/i.test(raw))) return p;
  const levy = visual.discount ? null : readLevies(p);
  if (
    levy &&
    (!visual.currency || visual.currency === p.currency) &&
    device &&
    !classifyUnsettledPurchaseDocument(device) &&
    !hasConflictingCashSettlement(device) &&
    phone.total === p.total &&
    Number(visual.total) === Number(p.total) &&
    Number(visual.subtotal) === Number(levy.subtotal) &&
    Number(visual.service_charge) === Number(levy.serviceCharge) &&
    levy.items.length === visual.line_items.length &&
    levy.items.every((i, j) => {
      const v = (visual.line_items as Array<Record<string, unknown>>)[j];
      return (
        v &&
        (!v.participant_allocations ||
          (Array.isArray(v.participant_allocations) &&
            !v.participant_allocations.length)) &&
        Number(v.amount) === Number(i.amount) &&
        Number(v.quantity ?? 1) === i.quantity &&
        key(String(v.description).replace(/^\d+ +/, "")) === key(i.description)
      );
    })
  )
    return review(p, { ...levy, deviceItemEvidence: phone.receiptText });

  if (
    source &&
    device &&
    p.currency === "MYR" &&
    ![source, device].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        /\b(?:void|refund|unpaid|reversal|deposit|partial)\b/i.test(t),
    )
  ) {
    const inventory = inclusiveInventory(p, phone, visual, source);
    if (inventory) return inventory;
  }
  if (p.currency !== visual.currency) return p;
  if (
    !source ||
    !raw ||
    /discount/i.test(raw) ||
    !device ||
    (!/original price/i.test(source) && /discount/i.test(device)) ||
    [raw, device].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        hasConflictingCashSettlement(t) ||
        /\b(?:refund|void|deposit|unpaid|partial|coupon|reversal|credit note|no payment received)\b/i.test(
          t,
        ) ||
        /^(?:gratuity|tip)\b.*\d[.,]\d\d/im.test(t),
    )
  )
    return p;
  const amount = (v: unknown) =>
    /^\d{1,8}(?:\.\d{1,2})?$/.test(String(v)) ? cents(String(v)) : NaN;
  const total = amount(p.total);
  if (!total || amount(visual.total) !== total) return p;
  const text = raw
    .replace(/\r/g, "")
    .replace(/[£$€]/g, "")
    .replace(/(charge(?: *\([^\n]*\))?)\s*\n *(?=\d+\.\d\d)/gi, "$1 ");
  const summary = text.search(
    /^ *(?:items total|sub[ -]?total|dine in charge)\b/im,
  );
  if (summary < 0) return p;
  const table = text.slice(0, summary),
    footer = text.slice(summary);
  const sale = /original price/i.test(source);
  if (
    [p, phone].some(
      (b) =>
        b.discount &&
        (!sale ||
          !source
            .split(/\r?\n/)
            .some(
              (l) => /^Discount:/i.test(l) && l.endsWith("-$" + b.discount),
            )),
    )
  )
    return p;
  const rows = [...table.matchAll(/(?:^|[ \tE])(\d+\.\d\d) *(?=\n|$)/gm)];
  if (
    rows.length !== visual.line_items.length ||
    [...table.matchAll(/\d+\.\d\d\b/g)].length !== rows.length
  )
    return p;
  const items: Bill["items"] = [];
  let sum = 0;
  for (const [i, v] of visual.line_items.entries()) {
    const label =
      typeof v?.description === "string" ? v.description.trim() : "";
    const q = Number(v?.quantity ?? 1),
      unit = amount(v?.unit_price),
      extended = amount(v?.amount);
    const printed = amount(rows[i][1]);
    const segment = table
      .slice(i ? rows[i - 1].index! + rows[i - 1][0].length : 0, rows[i].index)
      .trim()
      .split("\n")
      .slice(-3)
      .join(" ");
    if (
      /[-−] *$/.test(segment) ||
      !label ||
      !printed ||
      !Number.isInteger(q) ||
      q < 1 ||
      q > 100 ||
      !extended ||
      v.participant_allocations?.length ||
      /\b(?:tax|subtotal|total|tender|change|cash|payment|charge|balance|serial)\b/i.test(
        label,
      ) ||
      !supportsLabel(label, segment)
    )
      return p;
    if (
      q > 1 &&
      !(sale && segment.endsWith("× " + q)) &&
      !new RegExp("(?:^|\\n) *" + q + "(?: +|[x×])", "i").test(
        table.slice(
          i ? rows[i - 1].index! + rows[i - 1][0].length : 0,
          rows[i].index,
        ),
      )
    )
      return p;
    if (v.unit_price != null && (!unit || ![unit, unit * q].includes(extended)))
      return p;
    // Some visual reads multiply an already extended price by quantity.
    // Require the quoted source row and optical label to agree verbatim.
    // The entire printed subtotal, charges and payable must still reconcile.
    const quote = String(v.parser_evidence?.source_text ?? "").trim();
    const doubled =
      q > 1 &&
      printed === unit &&
      extended === unit * q &&
      quote === q + " " + label + " " + rows[i][1] &&
      (segment === q + " " + label || segment.endsWith(" " + q + " " + label));
    const value = doubled ? printed : extended;
    if (
      printed !== value ||
      (!unit && q > 1 && !sale) ||
      (unit && unit * q !== value && !(q > 1 && unit === value))
    )
      return p;
    sum += value;
    items.push({
      description: label,
      amount: money(value),
      quantity: q,
      unitPrice: unit * q === value ? money(unit) : null,
    });
  }
  const values = new Map<string, number>();
  const cash = footer.match(
    /(?:^|\n)Cash +(\d+\.\d\d)\nChange +(\d+\.\d\d)(?=\n|$)/i,
  );
  if (cash && cents(cash[1]) - cents(cash[2]) !== total) return p;
  for (const row of footer.replace(cash?.[0] ?? "", "").split("\n")) {
    const m =
      /^ *(items total|sub[ -]?total|(?:suggested )?(?:service|dine in) charge|(?:[A-Z]{2} )?(?:sales )?tax|gst|rounding[^\d\n:]*|total(?: to pay)?|amount due)\b(.*?)[: ]+(\d+\.\d\d) *$/i.exec(
        row,
      );
    if (!m) {
      if (
        /^(?:total|amount due|balance due|subtotal|tax|service charge)\b/i.test(
          row,
        ) ||
        /\d+\.\d\d\b/.test(row)
      )
        return p;
      continue;
    }
    if (/[-−]/.test(m[2])) return p;
    const kind = /^items|^sub/i.test(m[1])
      ? "subtotal"
      : /charge/i.test(m[1])
        ? "service"
        : /tax|gst/i.test(m[1])
          ? "tax"
          : /^round/i.test(m[1])
            ? "round"
            : "total";
    if (
      values.has(kind) &&
      (kind !== "total" || values.get(kind) !== amount(m[3]))
    )
      return p;
    values.set(kind, amount(m[3]));
  }
  const fee = values.get("service") ?? 0,
    tax = values.get("tax") ?? 0,
    round = values.get("round") ?? 0,
    sub = values.get("subtotal");
  if (!fee && !tax && !round) return p;
  if (
    values.get("total") !== total ||
    !sub ||
    ![sum, sum + fee].includes(sub) ||
    amount(visual.subtotal) !== sub ||
    amount(visual.service_charge ?? 0) !== fee ||
    amount(visual.tax ?? 0) !== tax ||
    round > 5 ||
    (visual.rounding != null && amount(visual.rounding) !== round) ||
    sum + fee + tax + round !== total
  )
    return p;
  return review(p, {
    items,
    discount: null,
    subtotal: money(sum),
    serviceCharge: fee ? money(fee) : null,
    tax: tax ? money(tax) : null,
    rounding: round ? money(round) : null,
    deviceItemEvidence: phone.receiptText,
    backupParser: {
      ...p.backupParser,
      reason:
        "Printed prices and charges reconcile with the visual reading. Review before splitting.",
    },
  });
}

// Remove comparison prices only after every discounted line proves its net
// amount. An "each" annotation also has to extend to that same amount.
function netPriceEvidence(raw: string, discount?: unknown): string | null {
  if (!/original price/i.test(raw)) return discount ? null : raw;
  const lines = raw.split(/\r?\n/),
    out: string[] = [];
  let groups = 0,
    reductions = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const original = /^Original Price +\$(\d+\.\d\d)$/i.exec(line);
    if (!original) {
      out.push(line);
      continue;
    }
    const lineBeforeDiscount = out.at(-1) ?? "";
    const sale = lineBeforeDiscount.match(/\$(\d+\.\d\d)$/);
    const reduction = /^Discount:[^$]*-\$(\d+\.\d\d)$/i.exec(
      lines[++i]?.trim() ?? "",
    );
    if (!sale || !reduction) return null;
    const net = cents(sale[1]),
      off = cents(reduction[1]),
      rate = /\((\d{1,2})%\)/.exec(lines[i]);
    // The charged amount is independently read and must match every printed
    // net price and the subtotal below. A damaged comparison price is usable
    // only when the printed rate independently proves the discount in cents.
    if (
      !net ||
      !off ||
      (rate
        ? Number(rate[1]) * (net + off) !== 100 * off
        : cents(original[1]) !== net + off)
    )
      return null;
    if (
      /^[a-z ]+$/i.test(lines[i + 1]?.trim() ?? "") &&
      /^\(\$[0-9.]+ each\)$/i.test(lines[i + 2]?.trim() ?? "")
    )
      out.push(lines[++i]);
    const each = /^\(\$(\d+\.\d\d) each\)$/i.exec(lines[i + 1]?.trim() ?? "");
    if (each) {
      const q = lineBeforeDiscount.match(/[×x] *(\d+) +\$/);
      if (!q || Number(q[1]) * cents(each[1]) !== cents(original[1]))
        return null;
      i++;
    }
    reductions += off;
    groups++;
  }
  if (discount && Number(discount) !== reductions / 100) return null;
  if (!groups || out.filter((l) => /\$\d+\.\d\d$/.test(l)).length < groups)
    return null;
  return out.join("\n");
}

// Tax-inclusive inventory registers print either quantity/unit/extension
// followed by a wrapped product name, or the product first and an optional
// quantity extension below. Bind each SKU to one visual row in print order.
function inclusiveInventory(
  p: Bill,
  phone: Bill,
  v: Record<string, unknown>,
  text: string,
): Bill | null {
  if (
    p.currency !== "MYR" ||
    /^(?:amount due|balance due|deposit|voucher|credit|debit|payment pending)\b/im.test(
      text,
    ) ||
    !["RM", "MYR"].includes(String(v.currency)) ||
    !Array.isArray(v.line_items) ||
    !p.total ||
    Number(p.rounding) ||
    p.serviceCharge ||
    v.service_charge ||
    v.rounding ||
    Number(p.discount) ||
    Number(phone.discount)
  )
    return null;
  const rows = text
    .split(/\r?\n/)
    .map((s) => s.trim().replace(/ +/g, " "))
    .join("\n");
  const marker =
    /^(?:Item Qty S\/Price Amount Tax|Description Amount TX)$/im.exec(rows);
  if (!marker) return null;
  const data = rows.slice(marker.index + marker[0].length).trim();
  const summary =
    /^Tota[li] Qty (\d+) (\d+\.\d\d)\nTotal Sales \(Excluding GST\) (\d+\.\d\d)\nDiscount 0\.00\nTotal GST : (\d+\.\d\d)\nRounding : 0\.00\nTotal Sales \(Inclusive of GST\) : \2\nCASH : \2\nChange : 0\.00\nGST SUMMARY\nTax Code % Amt \(RM\) Tax\(RM\)\nSR \d+ \3 \4\nTotal : \3 \4\n\4$/im.exec(
      data,
    );
  const rounded =
    /^Tota[li] RM Including GST \d+% (\d+\.\d\d)\nRounding Adj\. 0\.00\nTotal Rounded \1\nCash -\1\nGST SR \d+% \1 (\d+\.\d\d)\nAmt\. Excl\. GST (\d+\.\d\d)\nNo\. of Items (\d+)$/im.exec(
      data,
    );
  const end = summary ?? rounded;
  if (
    !end ||
    !!summary === !!rounded ||
    /\d+\.\d\d\b|\b(?:cash|refund|credit|total|paid|balance)\b/i.test(
      data.slice(end.index + end[0].length),
    )
  )
    return null;
  const [count, gross, net, tax] = summary
    ? summary.slice(1)
    : [end[4], end[1], end[3], end[2]];
  if (
    gross !== p.total ||
    Number(v.total) !== Number(gross) ||
    Number(v.subtotal) !== Number(net) ||
    Number(v.tax) !== Number(tax) ||
    cents(net) + cents(tax) !== cents(gross) ||
    !cents(tax)
  )
    return null;
  const lines = data.slice(0, end.index).trim().split("\n"),
    items: Bill["items"] = [];
  let units = 0,
    sum = 0;
  while (lines.length) {
    const row = lines.shift()!;
    const a = summary
      ? /^(\d{3,}) (\d+) (\d+\.\d\d) (\d+\.\d\d) SR$/i.exec(row)
      : null;
    const b = rounded ? /^(\d{5,}) (.+?) (\d+\.\d\d) SR$/i.exec(row) : null;
    const c = rounded && !b ? /^(\d{5,}) (.+)$/.exec(row) : null;
    const ext = c
      ? /^(\d+) pc (\d+\.\d\d) (\d+\.\d\d) SR$/i.exec(lines.shift() ?? "")
      : null;
    if (!a && !b && !(c && ext)) return null;
    const sku = (a ?? b ?? c)![1],
      label = a ? lines.shift() : (b ?? c)![2],
      q = Number(a?.[2] ?? ext?.[1] ?? 1),
      unit = a?.[3] ?? ext?.[2] ?? b?.[3],
      amount = a?.[4] ?? ext?.[3] ?? b?.[3];
    const item = v.line_items[items.length];
    if (
      !label ||
      !unit ||
      !amount ||
      !q ||
      q > 999 ||
      !cents(unit) ||
      cents(unit) * q !== cents(amount) ||
      !item ||
      item.participant_allocations?.length ||
      Number(item.quantity ?? 1) !== q ||
      Number(item.amount) !== Number(amount) ||
      (item.unit_price != null && Number(item.unit_price) !== Number(unit)) ||
      /\b(?:total|cash|tax|change|payment|refund|discount)\b/i.test(label)
    )
      return null;
    let name = String(item.description ?? "")
      .replace(new RegExp("^" + sku + " +"), "")
      .trim();
    const pack = / (\d+) pc @ *(\d+\.\d\d)$/i.exec(name);
    if (ext && pack && Number(pack[1]) === q && pack[2] === unit)
      name = name.slice(0, pack.index);
    const x = key(name),
      y = key(label);
    const same = sameInventoryLabel(x, y);
    const device = readLocalReceiptOcrText(phone.receiptText);
    // When both optical reads agree on a unique label and price, keep
    // that printed abbreviation instead of a different visual transcription.
    if (
      !x ||
      (!same &&
        (!b ||
          device?.split(/\r?\n/).filter(
            (l) =>
              l
                .trim()
                .replace(/ +/g, " ")
                .replace(/^\d{5,} /, "") === row.slice(sku.length + 1),
          ).length !== 1))
    )
      return null;
    items.push({
      description: same ? name : label,
      quantity: q,
      unitPrice: unit,
      amount,
    });
    units += q;
    sum += cents(amount);
  }
  if (
    units !== Number(count) ||
    sum !== cents(gross) ||
    items.length !== v.line_items.length
  )
    return null;
  const merchant = String(v.merchant_raw ?? "").trim(),
    brand = merchant.split(" ")[0];
  const branch =
    brand.length >= 4 &&
    rows
      .slice(0, marker.index)
      .split("\n")
      .some((l) => key(l) === key(merchant)) &&
    items.some((i) => key(i.description).startsWith(key(brand)));
  return review(p, {
    merchantName: branch ? merchant : p.merchantName,
    items,
    subtotal: gross,
    tax: null,
    deviceItemEvidence: phone.receiptText,
    backupParser: {
      ...p.backupParser!,
      reason:
        "Item prices include GST. The quantity, payment and tax summary agree. Review product descriptions before splitting.",
    },
  });
}

function sameInventoryLabel(a: string, b: string) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 8 || Math.abs(a.length - b.length) > 1)
    return false;
  let i = 0;
  while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
  return (
    a.slice(i + Number(a.length >= b.length)) ===
    b.slice(i + Number(b.length >= a.length))
  );
}

// A register can print amounts above their labels or recap already included
// tax in several bands. Recover only a complete, independently priced table.
export function recoverRegisterRecap(
  p: Bill,
  phone: Bill | null | undefined,
  v: Record<string, unknown> | null,
): Bill {
  // Some reads treat the printed net and fee as the entire basket. Only
  // reconsider that exact summary when both transcripts identify the fee.
  const summaryOnly = !!p.total && p.items.length === 2 &&
    /^net total$/i.test(p.items[0].description.trim()) &&
    /^s\.?chrg +\d+%$/i.test(p.items[1].description.trim()) &&
    p.tax === p.items[1].amount && !p.serviceCharge;
  if (
    !phone ||
    !v ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 90 ||
    (p.total && !summaryOnly &&
      (!p.itemAmountsNeedReview || editableReceiptItems(p).length > 0)) ||
    !Array.isArray(v.line_items) ||
    !v.line_items.length ||
    v.line_items.length > 100 ||
    v.discount ||
    v.tip ||
    v.rounding ||
    [phone, p].some(
      (b) =>
        b.currencyWarning ||
        b.currency === "MIXED" ||
        b.tip ||
        Number(b.discount) ||
        b.participants.length ||
        b.splitAllocations.length ||
        b.reviewOnlyItems?.length ||
        hasConflictingReceiptTotalReading(
          readReceiptOpticalEvidence(b.receiptText),
        ),
    )
  )
    return p;
  const raw = readLocalReceiptOcrText(p.receiptText),
    device = readLocalReceiptOcrText(phone.receiptText);
  if (
    !raw ||
    !device ||
    [raw, device].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        hasConflictingCashSettlement(t) ||
        /\b(?:unpaid|refund|void|partial|deposit|discount|coupon|reversal|gratuity|no payment received)\b/i.test(
          t,
        ),
    )
  )
    return p;
  const text = raw
    .split(/\r?\n/)
    .map((s) => s.trim().replace(/ +/g, " "))
    .join("\n");
  if (summaryOnly && (raw === device ||
      !/^NET TOTAL \d+\.\d\d\nS\.?CHRG /im.test(text) ||
      (text.match(/^NET TOTAL /gim) ?? []).length !== 1 ||
      (device.match(/^NET TOTAL /gim) ?? []).length !== 1)) return p;
  const total = cents(String(v.total));
  if (
    !Number.isSafeInteger(total) ||
    total <= 0 ||
    [p, phone].some((b) => b.total && cents(b.total) !== total)
  )
    return p;
  let currency = String(v.currency ?? p.currency)
    .toUpperCase()
    .replace(/^RM$/, "MYR");
  // Resolve a provider country guess only when both local reads used the
  // profile default and independently contain a Malaysian contact and locality.
  const location = (s: string) => {
    const city =
      /^(\d{5}) +(Kuala Lumpur|Penang|Johor Bahru|Langkaw[i1t]|Malacca|Selangor|Petaling Jaya)$/im.exec(
        s,
      );
    const tel = /^Tel: *\+?(6[0O]\d{8,10}) *$/im.exec(s);
    return city && tel
      ? city[1] +
          city[2].toLowerCase().replace(/langkaw[1t]/, "langkawi") +
          tel[1].replace(/O/i, "0").slice(0, 7)
      : null;
  };
  const disputedLocation =
    (currency === "IDR" || !v.currency) &&
    [p, phone].every((b) => b.currencySource === "user_default") &&
    !/\b(?:IDR|RP|Rupiah|USD|SGD|EUR)\b|[$€]/i.test(text + " " + device) &&
    location(text) &&
    location(text) === location(device) &&
    /^PLEASE PAY /im.test(text);
  if (disputedLocation) currency = "MYR";
  if (
    [p, phone].some(
      (b) => b.currency !== currency && b.currencySource !== "user_default",
    )
  )
    return p;
  // A rounded GST summary can prove the payable even when an individual
  // price is disputed. Preserve those items and require review.
  const rounded =
    /^(?:\d+ )?subtotal (\d+\.\d\d)\nGST (\d+)%: (\d+\.\d\d)\nRounding Adj\.? (0\.0[1-5])\nNet Total (\d+\.\d\d)$/im.exec(
      text,
    );
  if (
    !p.total &&
    rounded &&
    [p, phone].every((b) => !b.rounding || b.rounding === rounded[4]) &&
    currency === "MYR" &&
    /\bITEM RM$/im.test(text) &&
    /\+60\d/.test(text) &&
    Number(v.subtotal) === Number(rounded[1]) &&
    Number(v.tax) === Number(rounded[3]) &&
    !v.service_charge &&
    Math.round((cents(rounded[1]) * Number(rounded[2])) / 100) ===
      cents(rounded[3]) &&
    cents(rounded[1]) + cents(rounded[3]) + cents(rounded[4]) === total &&
    cents(rounded[5]) === total &&
    device.includes(rounded[5]) &&
    !/^(?:total|net total|amount due|balance due|cash|paid|change)\b/im.test(
      text.replace(rounded[0], ""),
    )
  ) {
    return review(p, {
      currency,
      currencySource: "receipt_location",
      total: rounded[5],
      subtotal: rounded[1],
      tax: rounded[3],
      rounding: rounded[4],
      deviceItemEvidence: phone.receiptText,
      backupParser: {
        ...p.backupParser,
        reason:
          "The printed subtotal, GST and rounding agree. Check the individual item prices before splitting.",
      },
    });
  }
  if (Number(p.rounding) || Number(phone.rounding)) return p;
  const inclusive = summaryOnly ? p : inclusiveService(p, phone, v, text, device);
  if (inclusive !== p) return inclusive;
  const shifted =
    /^(\d+\.\d\d)\nSubtotal\n(\d*\.\d\d)\nSales Tax\n(\d+\.\d\d)\nTotal$/im.exec(
      text,
    );
  const service =
    /^NET TOTAL (\d+\.\d\d)\nS\.?CHRG (\d+)% (\d+\.\d\d)\nSub-Total (\d+\.\d\d)\nROUNDING ADJ 0\.00\nPLEASE PAY \4$/im.exec(
      text,
    );
  const bands =
    /^HT *Service Co[mn]pris T[UV]A TTC\n((?:T[UV]A [^\n]*? \d+\.\d\d \d+\.\d\d \d+\.\d\d\n)+)(?:[BD]ont Service [^\n]+\n)?TOTAL (\d+\.\d\d)$/im.exec(
      text,
    );
  const mark = shifted ?? service ?? bands;
  if (!mark || [shifted, service, bands].filter(Boolean).length !== 1) return p;
  const head = text.slice(0, mark.index),
    tail = text.slice(mark.index + mark[0].length);
  if (
    /^(?:total|amount due|balance|cash|tip|payment|tax|subtotal)\b/im.test(
      head + "\n" + tail,
    ) ||
    /^.*[-−] *\d+\.\d\d/m.test(head)
  )
    return p;
  let tax = 0,
    fee = 0;
  if (shifted) {
    tax = cents(shifted[2]);
    if (
      currency !== p.currency ||
      !tax ||
      cents(shifted[3]) !== total ||
      cents(shifted[1]) + tax !== total ||
      Number(v.subtotal) !== Number(shifted[1]) ||
      Number(v.tax) !== Number(shifted[2]) ||
      v.service_charge ||
      !device.includes(shifted[3])
    )
      return p;
  } else if (service) {
    fee = cents(service[3]);
    // Some providers put the service amount in the tax slot. Require the
    // second optical read to identify that exact fee and no separate tax.
    const misplacedFee =
      v.service_charge == null &&
      Number(v.tax) === Number(service[3]) &&
      !/\b(?:tax|gst|vat)\b/i.test(text + "\n" + device) &&
      device.split(/\r?\n/).some((line) => {
        const match = /^S\.?CHRG +(\d+)[%X] +(\d+\.\d\d)$/i.exec(line.trim());
        return match && match[1] === service[2] && match[2] === service[3];
      });
    const grossSummary = summaryOnly && misplacedFee &&
      p.items[0].amount === service[1] && p.items[1].amount === service[3] &&
      Number(v.subtotal) === Number(service[4]) &&
      device.split(/\r?\n/).some(line => line.trim() === "NET TOTAL " + service[1]) &&
      ![p,phone].some(x=>x.reviewOnlyItems?.length || x.splitAllocations.length || x.participants.length);
    if (
      (summaryOnly && !grossSummary) ||
      currency !== "MYR" ||
      !/^\d{5} [A-Z][A-Z0-9 .-]{2,40}$/im.test(head) ||
      !/^Tel: *\+?6[0O]\d{8,10}/im.test(head) ||
      !fee ||
      cents(service[4]) !== total ||
      cents(service[1]) + fee !== total ||
      cents(service[1]) * Number(service[2]) !== fee * 100 ||
      (!grossSummary && Number(v.subtotal) !== Number(service[1])) ||
      (!misplacedFee && Number(v.service_charge) !== Number(service[3])) ||
      (v.tax != null && Number(v.tax) !== Number(service[3])) ||
      !device.includes("PLEASE PAY " + service[4])
    )
      return p;
  } else if (bands) {
    // A missing provider denomination must not turn inclusive VAT bands
    // into extra purchases. Require matching French registration and locality
    // before replacing profile defaults, then prove every gross band below.
    if (!v.currency && [p, phone].every(b =>
      b.currencySource === "user_default" && !b.currencyMentions.length
    ) && !/[$£₱¥]|\b(?:USD|GBP|CHF|CAD|AUD|SGD|PHP)\b/i.test(text + "\n" + device)) {
      const registration = (t: string) => {
        const place = [...t.matchAll(/^([0-9]{5} +[A-Z][A-Z .-]{2,40}) *$/gim)];
        const ids = [...t.matchAll(/^RCS\.? *([0-9 ]+) *$/gim)];
        const id = ids[0]?.[1].replace(/ /g, "");
        return place.length === 1 && ids.length === 1 && id?.length === 14
          ? key(place[0][1]) + id : null;
      };
      const id = registration(text);
      if (id && id === registration(device)) currency = "EUR";
    }
    if (
      currency !== "EUR" ||
      !/^\d{5} [A-Z][A-Z .-]{2,40}$/im.test(head) ||
      !/^RCS\.? *[\d ]{14,}/im.test(tail) ||
      cents(bands[2]) !== total ||
      !device.includes(bands[2])
    )
      return p;
    let gross = 0;
    for (const row of bands[1].trim().split("\n")) {
      const [net, vat, withTax] = row.split(" ").slice(-3).map(cents);
      if (net + vat !== withTax) return p;
      gross += withTax;
    }
    if (gross !== total) return p;
  }
  const rows = head
    .split("\n")
    .filter((line) => /\d+\.\d\d\b/.test(line) && !/^tel\s*:/i.test(line));
  if (rows.length !== v.line_items.length) return p;
  const items: Bill["items"] = [];
  for (const [i, row] of rows.entries()) {
    const m = /^(\d+) (.+?) (\d+\.\d\d)$/.exec(row),
      item = v.line_items[i];
    if (
      !m ||
      !item ||
      !Number(m[1]) ||
      Number(item.quantity ?? 1) !== Number(m[1]) ||
      Number(item.amount) !== Number(m[3]) ||
      !cents(m[3]) ||
      item.participant_allocations?.length ||
      /\b(?:tax|total|cash|payment|change|discount|service charge)\b/i.test(
        m[2],
      )
    )
      return p;
    const label = String(item.description ?? "")
      .trim()
      .replace(/^\d+ +/, "");
    // Faded uppercase V often reads as U. Require the same full label
    // and price on the phone before accepting this narrow optical variant.
    const fold = (s: string) => key(s).replace(/v/g, "u");
    const variant =
      bands &&
      fold(label) === fold(m[2]) &&
      device.split(/\r?\n/).some((l) => fold(l) === fold(m[1] + label + m[3]));
    if ((!key(label).startsWith(key(m[2])) && !variant) || key(m[2]).length < 3)
      return p;
    items.push({
      description: label,
      amount: m[3],
      quantity: Number(m[1]),
      unitPrice: null,
    });
  }
  if (items.reduce((n, i) => n + cents(i.amount!), 0) + fee + tax !== total)
    return p;
  const name = String(v.merchant_raw ?? "").trim(),
    header = head.split("\n").slice(0, 5).map(key);
  const named =
    name &&
    key(name).length >= 4 &&
    (header.includes(key(name)) ||
      tail
        .split("\n")
        .some(
          (l) =>
            /^[\w.-]+\.[a-z]{2,}$/i.test(l) &&
            key(l.split(".")[0]).includes(key(name)),
        ));
  return review(p, {
    items,
    total: money(total),
    subtotal: money(total - tax - fee),
    tax: tax ? money(tax) : null,
    serviceCharge: fee ? money(fee) : null,
    merchantName: named ? name : p.merchantName,
    // Keep the suggested denomination attached to this single payable in
    // the offline editor. The warning still requires confirmation.
    localizedTotalNeedsReview: disputedLocation
      ? true
      : p.localizedTotalNeedsReview,
    currencyWarning: disputedLocation
      ? "The printed location suggests MYR. Check the currency before splitting."
      : p.currencyWarning,
    currency,
    currencySource:
      currency === p.currency ? p.currencySource : "receipt_location",
    deviceItemEvidence: phone.receiptText,
    backupParser: {
      ...p.backupParser,
      reason:
        "The printed register summary agrees with the item prices. Review the receipt before splitting.",
    },
  });
}

// The taxable base, first tax and intermediate gross are distinct from
// the second levy and service. Check every extension before combining taxes.
// Fiscal registers sometimes read the percent sign as 7, Z or a slash.
// Require the printed rate digits and every intermediate cent amount.
function printedLevyRates(source?: string | null) {
  const body = source && readLocalReceiptOcrText(source);
  if (!body) return null;
  const blocks = [
    ...body
      .replace(/[ \t]+/g, " ")
      .matchAll(
        /^SALES TAX (\d{1,2})(?:%|Z|7|\/)\.? (\d+\.\d\d) (\d+\.\d\d) (\d+\.\d\d)\r?\n(RESORT|LOCAL|CITY|STATE) TAX *(\d{1,2})(?:%|Z|7|\/)\.? (\d+\.\d\d)\r?\nSER[VU]ICE *(\d{1,2})(?:%|Z|7|\/)\.? (\d+\.\d\d)\r?\nTOTAL (\d+\.\d\d)\s*$/gim,
      ),
  ];
  if (blocks.length !== 1) return null;
  const m = blocks[0];
  const cents = (i: number) => Math.round(Number(m[i]) * 100);
  const base = cents(2);
  const agrees = (rate: number, amount: number) =>
    Number(m[rate]) > 0 &&
    Math.round((base * Number(m[rate])) / 100) === cents(amount);
  if (
    !Number.isSafeInteger(cents(10)) ||
    base <= 0 ||
    base + cents(3) !== cents(4) ||
    cents(4) + cents(7) + cents(9) !== cents(10) ||
    !agrees(1, 3) ||
    !agrees(6, 7) ||
    !agrees(8, 9)
  )
    return null;
  return {
    sales: "Sales Tax " + m[1] + "%",
    local: m[5].toUpperCase() + " Tax " + m[6] + "%",
    service: "Service " + m[8] + "%",
  };
}

function readLevies(b: Bill) {
  const text = readLocalReceiptOcrText(b.receiptText);
  if (
    !text ||
    !b.total ||
    b.currencyWarning ||
    b.currency === "MIXED" ||
    b.tip ||
    b.discount ||
    b.rounding ||
    b.participants.length ||
    b.splitAllocations.length ||
    b.reviewOnlyItems?.length ||
    classifyUnsettledPurchaseDocument(text) ||
    hasConflictingCashSettlement(text) ||
    hasConflictingReceiptTotalReading(
      readReceiptOpticalEvidence(b.receiptText),
    ) ||
    /\b(?:void|refund|partial|deposit|unpaid|discount|tip|gratuity)\b/i.test(
      text,
    )
  )
    return null;
  const rows = text
    .split(/\r?\n/)
    .map((s) => s.trim().replace(/ +/g, " "))
    .join("\n");
  const recap =
    /^TAX and SER[VU]ICE Det ?ail\n[^\n\d]*\nSALES TAX [^\n]*? (\d+\.\d\d) (\d+\.\d\d) (\d+\.\d\d)\n(?:RESORT|LOCAL|CITY|STATE) TAX[\d%Z/. ]* (\d+\.\d\d)\nSER[VU]ICE[\d%Z/. ]* (\d+\.\d\d)\nTOTAL (\d+\.\d\d)$/im.exec(
      rows,
    );
  if (
    !recap ||
    recap[6] !== b.total ||
    /\d+\.\d\d\b|^(?:total|balance|due)\b/im.test(
      rows.slice(recap.index + recap[0].length),
    )
  )
    return null;
  const [base, first, gross, second, service, total] = recap
    .slice(1)
    .map(cents);
  if (
    !base ||
    !first ||
    !second ||
    !service ||
    base + first !== gross ||
    gross + second + service !== total
  )
    return null;
  const items: Bill["items"] = [];
  for (const line of rows.slice(0, recap.index).split("\n")) {
    if (!/\d+\.\d\d\b/.test(line)) continue;
    const m = /^(\d+) (.+?) (\d+\.\d\d)(?: (\d+\.\d\d))? \d$/.exec(line);
    if (
      !m ||
      !Number(m[1]) ||
      !cents(m[3]) ||
      /\d+\.\d\d|\b(?:total|cash|tax|balance|payment|tender|change)\b/i.test(
        m[2],
      )
    )
      return null;
    const value = m[4] ?? m[3];
    if (Number(m[1]) * cents(m[3]) !== cents(value)) return null;
    items.push({
      quantity: Number(m[1]),
      description: m[2],
      unitPrice: m[3],
      amount: value,
    });
  }
  if (items.reduce((s, i) => s + cents(i.amount!), 0) !== base) return null;
  return {
    items,
    subtotal: money(base),
    tax: money(first + second),
    serviceCharge: money(service),
  };
}

export function matchingLevyReceipt(p: Bill, h?: Bill | null) {
  if (
    !h ||
    p === h ||
    !p.merchantName ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    p.merchantName !== h.merchantName ||
    p.total !== h.total ||
    p.currency !== h.currency
  )
    return null;
  if (
    [p, h].some(
      (b) =>
        receiptDateDisagreements(readReceiptOpticalEvidence(b.receiptText))
          .length,
    )
  )
    return null;
  const a = readLevies(p);
  if (!a || JSON.stringify(a) !== JSON.stringify(readLevies(h))) return null;
  return review(p, { ...a, deviceItemEvidence: h.receiptText });
}

// Preserve meaningful printed descriptors after the monetary checks. Do not
// use spelling similarity to move a price or join two separately priced rows.
export function corroborateRegisterLabels(
  p: Bill,
  phone: Bill | null | undefined,
  visual: Record<string, unknown>,
): Bill {
  if (
    !phone ||
    p.participants.length ||
    p.splitAllocations.length ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 90 ||
    !Array.isArray(visual.line_items) ||
    visual.line_items.length !== p.items.length ||
    !editableReceiptItems(p).length
  )
    return p;
  const text = readLocalReceiptOcrText(p.receiptText),
    device = readLocalReceiptOcrText(phone.receiptText);
  if (!text || !device) return p;
  const words = new Set(text.toLowerCase().match(/[a-z]{5,}/g) ?? []);
  const rows = text.split(/\r?\n/).map((s) => s.trim());
  const compact = key(device);
  let changed = false;
  const items = p.items.map((item, i) => {
    const v = (visual.line_items as Record<string, unknown>[])[i];
    if (
      !item.amount ||
      !v ||
      Number(v.amount) !== Number(item.amount) ||
      typeof v.description !== "string"
    )
      return item;
    let description = item.description;
    const old = description.split(/\s+/),
      suggested = v.description.trim().split(/\s+/);
    if (old.length === suggested.length)
      description = old
        .map((word, j) => {
          const replacement = suggested[j];
          if (
            word.length < 5 ||
            !words.has(replacement.toLowerCase()) ||
            word.length !== replacement.length
          )
            return word;
          const diff = [...word.toLowerCase()].filter(
            (c, k) => c !== replacement[k].toLowerCase(),
          );
          return diff.length === 1 &&
            word.toLowerCase().replace(/[il]/g, "i") ===
              replacement.toLowerCase().replace(/[il]/g, "i")
            ? replacement
            : word;
        })
        .join(" ");
    // A single, unpriced mixed-case modifier between two priced rows must
    // occupy that same position in both reads, including the first price.
    const next = p.items[i + 1];
    if (next && key(item.description) === key(v.description)) {
      const positions = rows.flatMap((row, j) =>
        key(row.replace(/^1 +/, "")) === key(item.description + item.amount)
          ? [j]
          : [],
      );
      if (positions.length === 1) {
        const j = positions[0],
          tail = rows[j + 1] ?? "",
          following = rows[j + 2] ?? "";
        if (
          /^[A-Z][a-z]+(?: [A-Z][a-z]+){1,3}$/.test(tail) &&
          !/\b(?:total|tax|table|order|server|guest|payment|receipt|thank|cash|change|discount|balance|charge|menu|specials|tip|card|check|subtotal|www)\b/i.test(
            tail,
          ) &&
          next.amount &&
          key(following.replace(/^1 +/, "")) ===
            key(next.description + next.amount) &&
          ["", "1"].some((q) =>
            compact.includes(
              key(item.description + item.amount + tail) +
                q +
                key(next.description),
            ),
          )
        )
          description += " " + tail;
      }
    }
    if (description === item.description) return item;
    changed = true;
    return { ...item, description };
  });
  let serviceCharge = p.serviceCharge;
  if (serviceCharge && Number(serviceCharge) > 0) {
    const fees = rows
      .map((row) =>
        /^(medical|customer|cust|delivery|booking|convenience|processing|packaging|environmental)(?: [a-z]+){0,2} fee (?=[$£€]?\d+\.\d\d$)/i.exec(
          row,
        ),
      )
      .filter(Boolean);
    const fee = fees[0];
    if (
      fees.length === 1 &&
      fee &&
      fee.input.slice(fee[0].length).replace(/^[$£€]/, "") === serviceCharge &&
      [key(fee[0] + serviceCharge), key(serviceCharge + fee[0])].some((t) =>
        compact.includes(t),
      ) &&
      !items.some((i) => /\b(?:fee|charge)\b/i.test(i.description)) &&
      editableReceiptItems(p).some(
        (i) => i.description === "Service Charge" && i.amount === serviceCharge,
      )
    ) {
      items.push({
        description: fee[0].trim(),
        amount: serviceCharge,
        quantity: 1,
        unitPrice: serviceCharge,
      });
      serviceCharge = null;
      changed = true;
    }
  }
  return changed ? { ...p, items, serviceCharge, requiresReview: true } : p;
}

// Some tills print separate local and sales taxes. Expand an already included
// adjustment only when both optical tables independently give the same split.
export function preservePrintedCharges(p: Bill, phone?: Bill | null): Bill {
  if (
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length ||
    !p.total ||
    !editableReceiptItems(p).length
  )
    return p;
  // Keep the original receipt text, including ordering instructions. A free
  // product is still a product. Exclude only explicit zero-cost instructions.
  const items = p.items.filter(
    (i) =>
      !(
        i.amount &&
        /^0(?:\.0+)?$/.test(i.amount) &&
        /^(?:here|for here|to go|dine in|take out|no (?:cheese|sour cream|onions?|ice|salt|sugar|sauce))$/i.test(
          i.description.trim(),
        )
      ),
  );
  const base = items.length === p.items.length ? p : { ...p, items };
  if (
    phone &&
    p.tax &&
    p.serviceCharge &&
    p.currency === phone.currency &&
    p.total === phone.total
  ) {
    const split = (b: Bill) => {
      const ledger = readLevies(b);
      const raw = readLocalReceiptOcrText(b.receiptText);
      if (
        !ledger ||
        ledger.tax !== p.tax ||
        ledger.serviceCharge !== p.serviceCharge ||
        !raw
      )
        return null;
      const match =
        /^SALES TAX [^\n]*? \d+\.\d\d (\d+\.\d\d) \d+\.\d\d\r?\n(RESORT|LOCAL|CITY|STATE) TAX[\d%Z/. ]* (\d+\.\d\d)$/im.exec(
          raw,
        );
      if (!match || cents(match[1]) + cents(match[3]) !== cents(p.tax!))
        return null;
      return [
        { description: "Sales Tax", amount: match[1] },
        { description: match[2].toUpperCase() + " Tax", amount: match[3] },
      ];
    };
    const parts = split(p);
    if (parts && JSON.stringify(parts) === JSON.stringify(split(phone))) {
      const rates = printedLevyRates(p.receiptText);
      const verified =
        rates &&
        JSON.stringify(rates) ===
          JSON.stringify(printedLevyRates(phone.receiptText))
          ? rates
          : null;
      // Itemize the service once, just like the two taxes. Older clients
      // otherwise synthesize a generic charge and lose the printed rate.
      const detailed = verified
        ? [
            { ...parts[0], description: verified.sales },
            { ...parts[1], description: verified.local },
            { description: verified.service, amount: p.serviceCharge },
          ]
        : parts;
      const expanded = review(base, {
        items: [
          ...items,
          ...detailed.map((i) => ({ ...i, quantity: 1, unitPrice: i.amount })),
        ],
        serviceCharge: verified ? null : p.serviceCharge,
        tax: null,
      });
      if (editableReceiptItems(expanded).length) return expanded;
    }
  }
  if (
    !phone ||
    !p.tax ||
    !p.subtotal ||
    p.currency !== phone.currency ||
    p.currencyWarning ||
    phone.currencyWarning ||
    (phone.total && phone.total !== p.total) ||
    cents(p.subtotal) + cents(p.tax) !== cents(p.total) ||
    items.reduce((s, i) => s + cents(i.amount ?? "NaN"), 0) !==
      cents(p.subtotal) ||
    !editableReceiptItems(p).some(
      (i) => i.description === "Tax" && i.amount === p.tax,
    )
  )
    return base;
  const read = (b: Bill) => {
    const text = readLocalReceiptOcrText(b.receiptText);
    if (!text || /\b(?:included|inclusive|exempt|refund|void)\b/i.test(text))
      return [];
    return Array.from(
      text.matchAll(
        /^ *([a-z]+(?: +[a-z]+){0,4} +tax) *:? *(?:\r?\n *)?\$?(\d+\.\d\d) *$/gim,
      ),
      ([, description, amount]) => ({
        description,
        amount,
        quantity: 1,
        unitPrice: amount,
      }),
    );
  };
  const taxes = read(p);
  if (
    taxes.length < 2 ||
    taxes.some(
      (i) =>
        cents(i.amount) <= 0 ||
        /\b(?:total|net|before|after)\b/i.test(i.description),
    ) ||
    new Set(taxes.map((i) => key(i.description))).size !== taxes.length ||
    taxes.reduce((s, i) => s + cents(i.amount), 0) !== cents(p.tax) ||
    JSON.stringify(taxes).toLowerCase() !==
      JSON.stringify(read(phone)).toLowerCase()
  )
    return base;
  const expanded = review(base, { items: [...items, ...taxes], tax: null });
  return editableReceiptItems(expanded).length ? expanded : base;
}

// Warehouse registers print a product code and a tax band on each extension.
// A membership multiplier is not a purchase quantity. Count units only from
// adjacent quantity × unit price rows and verify the register's unit count.
export function recoverCodedBasket(
  p: Bill,
  visual: Record<string, unknown>,
): Bill {
  if (
    p.items.length ||
    p.reviewOnlyItems?.length ||
    p.participants.length ||
    p.splitAllocations.length ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 90 ||
    !p.total ||
    !p.tax ||
    !p.subtotal ||
    p.currencyWarning ||
    p.currency === "MIXED" ||
    p.currency !== visual.currency ||
    p.discount ||
    p.serviceCharge ||
    p.tip ||
    p.rounding ||
    !Array.isArray(visual.line_items) ||
    !visual.line_items.length ||
    visual.line_items.length > 150 ||
    Number(p.total) !== Number(visual.total) ||
    Number(p.tax) !== Number(visual.tax) ||
    Number(p.subtotal) !== Number(visual.subtotal) ||
    cents(p.tax) + cents(p.subtotal) !== cents(p.total)
  )
    return p;
  const raw = readLocalReceiptOcrText(p.receiptText);
  if (
    !raw ||
    classifyUnsettledPurchaseDocument(raw) ||
    /\b(?:refund|void|return|discount|coupon|deposit|tip)\b/i.test(raw)
  )
    return p;
  const rows = raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const count = rows.filter((s) =>
    /^total number of items sold\s*[:=-]?\s*\d+$/i.test(s),
  );
  const sub = rows.indexOf("SUBTOTAL " + p.subtotal);
  if (
    count.length !== 1 ||
    rows.filter((s) => /^\**\s*TOTAL\s+[\d$]/i.test(s)).length !== 1 ||
    sub < 1 ||
    rows[sub + 1] !== "TAX " + p.tax ||
    !/^\**\s*TOTAL\s+/i.test(rows[sub + 2] ?? "") ||
    !/^(?:check(?:\/member prntd)?|debit|credit|visa|mastercard|cash) \d+\.\d\d$/i.test(
      rows[sub + 3] ?? "",
    ) ||
    rows[sub + 3].split(" ").pop() !== p.total ||
    rows[sub + 4] !== "CHANGE 0.00"
  )
    return p;
  const printed = rows[sub + 2].match(/(\d+\.\d\d)\s*$/);
  if (printed && printed[1] !== p.total) return p;
  const product = /^(?:[A-Z] )?\d{4,13} (.+?) (\d+\.\d\d) [A-Z]$/;
  const first = rows.findIndex((s) => product.test(s));
  if (first < 0 || first >= sub) return p;
  let units = 0,
    sum = 0;
  const items: Bill["items"] = [];
  for (let j = first - Number(/@/.test(rows[first - 1] ?? "")); j < sub; j++) {
    const multi = rows[j].match(/^(\d{1,3}) @ (\d+\.\d\d)$/);
    if (multi) j++;
    const row = product.exec(rows[j] ?? "");
    const v = visual.line_items[items.length];
    if (
      !row ||
      !v ||
      typeof v.description !== "string" ||
      !key(v.description) ||
      !row[1]
        .split(/\s+/)
        .some(
          (_, index, words) =>
            key(words.slice(index).join(" ")) === key(v.description),
        ) ||
      Number(row[2]) !== Number(v.amount)
    )
      return p;
    const quantity = Number(multi?.[1] ?? 1),
      unitPrice = multi?.[2] ?? row[2];
    if (
      !quantity ||
      cents(unitPrice) <= 0 ||
      quantity * cents(unitPrice) !== cents(row[2]) ||
      (v.unit_price != null && Number(v.unit_price) !== Number(unitPrice))
    )
      return p;
    units += quantity;
    sum += cents(row[2]);
    items.push({ description: row[1], quantity, unitPrice, amount: row[2] });
  }
  if (
    items.length !== visual.line_items.length ||
    units !== Number(count[0].match(/\d+$/)?.[0]) ||
    sum !== cents(p.subtotal)
  )
    return p;
  const recovered = review(p, { items });
  return editableReceiptItems(recovered).length === items.length + 1
    ? recovered
    : p;
}

// A UK till may print two totals, with optional service between them and
// included VAT below. Require the complete summary and every extension twice.
// A register can literally print backslash-n inside a product code.
// Preserve it only when both raw optical boxes contain that exact token.
export function printedRegisterLabel(label: string, first: string, second: string) {
  if (!label.includes("\\n")) return label;
  const reads = [first, second].map(readReceiptOpticalEvidence);
  return label.replace(/\S*\\n\S*/g, token =>
    /\w\\n\w/.test(token) && first !== second &&
    reads.every(rows => rows.some(row => row.text.split(/\s+/).includes(token)))
      ? token : token.replace(/\\n/g, " "),
  );
}

function inclusiveService(
  p: Bill,
  phone: Bill,
  v: Record<string, unknown> | null,
  text: string,
  device: string,
): Bill {
  if (
    p.currency !== "GBP" ||
    phone.currency !== "GBP" ||
    (v && (v.currency !== "GBP" || !Array.isArray(v.line_items)))
  )
    return p;
  const recap =
    /^Total (\d+\.\d\d)\nOptional Service (\d+(?:\.\d+)?)% (\d+\.\d\d)\nTotal (\d+\.\d\d)\nBalance Due £ *\4\n\d+(?:\.\d+)?% Net: (\d+\.\d\d) VAT: (\d+\.\d\d)$/im;
  const normalize = (s: string) =>
    s.replace(/\r/g, "").replace(/Opt +ional/gi, "Optional");
  const a = recap.exec(normalize(text)),
    b = recap.exec(normalize(device));
  if (!a || !b || a[0] !== b[0] || a[0].length > 300) return p;
  const [, sub, percent, fee, total, net, vat] = a;
  if (
    cents(net) + cents(vat) !== cents(sub) ||
    cents(sub) + cents(fee) !== cents(total) ||
    Math.round((cents(sub) * Math.round(Number(percent) * 100)) / 10000) !==
      cents(fee) ||
    [p, phone].some((x) => x.total && x.total !== total) ||
    (v &&
      (Number(v.total) !== Number(total) ||
        Number(v.subtotal) !== Number(sub) ||
        Number(v.service_charge) !== Number(fee) ||
        (v.tax != null && Number(v.tax) !== Number(vat))))
  )
    return p;
  const prices = (s: string, m: RegExpExecArray) =>
    s
      .slice(0, m.index)
      .split("\n")
      .filter((l) => /\d+\.\d\d\s*$/.test(l));
  const lines = prices(normalize(text), a);
  if (
    !lines.length ||
    lines.length > 100 ||
    (v && lines.length !== (v.line_items as unknown[]).length) ||
    JSON.stringify(lines) !== JSON.stringify(prices(normalize(device), b)) ||
    [normalize(text), normalize(device)].some((s) =>
      /^(?:total|balance due|subtotal|cash|payment|change)\b/im.test(
        s.replace(recap, ""),
      ),
    )
  )
    return p;
  const items: Bill["items"] = [];
  for (const [i, line] of lines.entries()) {
    const m = /^(.+?)(?: \((\d+) *@ *(\d+\.\d\d)\))? (\d+\.\d\d)$/.exec(line),
      item = (v?.line_items as Record<string, unknown>[] | undefined)?.[i];
    if (
      !m ||
      !key(m[1]) ||
      (v &&
        (!item ||
          (Array.isArray(item.participant_allocations) &&
            item.participant_allocations.length) ||
          key(m[1]) !== key(String(item.description ?? "")) ||
          Number(item.amount) !== Number(m[4]))) ||
      !cents(m[4]) ||
      Number(m[2] ?? 1) * cents(m[3] ?? m[4]) !== cents(m[4])
    )
      return p;
    items.push({
      // The saved split row retains only the label and extended amount.
      description: printedRegisterLabel(
        m[2] ? line.slice(0, line.lastIndexOf(" ")) : m[1],
        p.receiptText,
        phone.receiptText,
      ),
      quantity: Number(m[2] ?? 1),
      unitPrice: m[3] ?? m[4],
      amount: m[4],
    });
  }
  if (items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(sub)) return p;
  return review(p, {
    items,
    total,
    subtotal: sub,
    tax: null,
    serviceCharge: fee,
    deviceItemEvidence: phone.receiptText,
  });
}

// When the visual route returns no payable, two optical reads may still
// independently prove a single purchase and a vertically displaced tax recap.
export function recoverSingleRegisterTotal(p: Bill, h?: Bill | null): Bill {
  if (
    !h ||
    p === h ||
    p.currency !== h.currency ||
    [p, h].some(
      (b) =>
        b.total ||
        b.currency === "MIXED" ||
        b.currencyWarning ||
        b.tip ||
        b.serviceCharge ||
        b.discount ||
        b.rounding ||
        b.participants.length ||
        b.splitAllocations.length ||
        b.reviewOnlyItems?.length ||
        hasConflictingReceiptTotalReading(
          readReceiptOpticalEvidence(b.receiptText),
        ),
    )
  )
    return p;
  const read = (b: Bill) => {
    const raw = readLocalReceiptOcrText(b.receiptText);
    if (
      !raw ||
      classifyUnsettledPurchaseDocument(raw) ||
      hasConflictingCashSettlement(raw) ||
      /\b(?:void|refund|deposit|discount|change|unpaid|partial|gratuity|tip paid)\b/i.test(
        raw,
      )
    )
      return null;
    const tail = raw
      .split(/\r?\nSuggested Tips\b/i)
      .slice(1)
      .join("\n");
    if (/\b(?:total|due|balance|paid|tender|payment|cash)\b/i.test(tail))
      return null;
    const text = raw
      .split(/\r?\nSuggested Tips\b/i)[0]
      .trim()
      .replace(/\s+/g, " ");
    const m =
      /(\d+\.\d\d) Subtotal (\d*\.\d\d) Sales Tax (\d+\.\d\d) Total$/i.exec(
        text,
      );
    if (
      !m ||
      !cents(m[1]) ||
      !cents(m[2]) ||
      cents(m[1]) + cents(m[2]) !== cents(m[3]) ||
      (b.tax && cents(b.tax) !== cents(m[2]))
    )
      return null;
    const head = text.slice(0, m.index);
    if (
      /\b(?:total|tax|subtotal|payment|balance)\b|[-−] *\d/i.test(head) ||
      head.match(/\d+\.\d\d/g)?.length !== 1
    )
      return null;
    const lines = raw.split(/\r?\n/).map((l) => l.trim());
    const labels = lines.flatMap((line, i) => {
      const label = /^1 +([a-z][a-z '&.-]{1,60}?) +(\d+\.\d\d)$/i.exec(line);
      if (label && label[2] === m[1]) return [label[1]];
      if (
        line === m[1] &&
        /^1 +[a-z][a-z '&.-]{1,60}$/i.test(lines[i + 1] ?? "")
      )
        return [lines[i + 1].replace(/^1 +/, "")];
      return [];
    });
    if (labels.length !== 1) return null;
    return {
      description: labels[0],
      subtotal: m[1],
      tax: money(cents(m[2])),
      total: m[3],
    };
  };
  const a = read(p);
  if (!a || JSON.stringify(a) !== JSON.stringify(read(h))) return p;
  return review(p, {
    subtotal: a.subtotal,
    tax: a.tax,
    total: a.total,
    deviceItemEvidence: h.receiptText,
    items: [
      {
        description: a.description,
        amount: a.subtotal,
        unitPrice: a.subtotal,
        quantity: 1,
      },
    ],
  });
}

// Bypass the paid reader only for a complete, independently witnessed basket.
// Keep the same review and source evidence as a reconciled visual suggestion.
export function pairedRegisterPreview(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    p === h ||
    !p.billDate ||
    p.currency !== h.currency ||
    !["GBP", "MYR"].includes(p.currency) ||
    (h.billDate && h.billDate.slice(0, 10) !== p.billDate.slice(0, 10)) ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        Number(x.discount) ||
        Number(x.rounding) ||
        Number(x.tip),
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText)?.trim(),
    b = readLocalReceiptOcrText(h.receiptText)?.trim();
  if (
    !a ||
    !b ||
    [a, b].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        hasConflictingCashSettlement(t) ||
        /\b(?:void|refund|partial|unpaid|deposit|voucher|coupon|reversal|gratuity|tip)\b/i.test(
          t,
        ),
    )
  )
    return null;
  const guest = pairedGuestTable(p, h, a, b);
  if (guest) return guest;
  const [y, m, d] = p.billDate.slice(0, 10).split("-");
  if (
    ![a, b].every((t) => {
      const dates = t.match(/\b\d{1,2}\/\d{1,2}\/\d{4}\b/g);
      return dates?.length === 1 && dates[0] === d + "/" + m + "/" + y;
    })
  )
    return null;
  if (
    [p, h].some((x) => {
      const e = readReceiptOpticalEvidence(x.receiptText);
      return (
        receiptDateDisagreements(e).length ||
        hasConflictingReceiptTotalReading(e)
      );
    })
  )
    return null;
  if (p.currency === "GBP") {
    const title = a.split(/\r?\n/)[0];
    if (
      !/^[A-Z][a-zA-Z '&.-]{2,55}$/.test(title) ||
      /\b(?:receipt|invoice|copy|welcome|customer|order|sale|payment|thank|statement)\b/i.test(
        title,
      ) ||
      [p, h].some(
        (x) =>
          x.merchantName &&
          key(x.merchantName) !== key(title) &&
          ![a, b].every((t) =>
            t
              .split(/Balance Due/i)[1]
              ?.toLowerCase()
              .includes(x.merchantName!.toLowerCase()),
          ),
      ) ||
      title !== b.split(/\r?\n/)[0] ||
      ![a, b].every(
        (t) =>
          /^[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}$/m.test(t) &&
          /^VAT Number \d+$/im.test(t) &&
          !/discount|[-−] *£?\d+\.\d\d/i.test(t),
      )
    )
      return null;
    const result = inclusiveService(p, h, null, a, b);
    return result === p ? null : { ...result, merchantName: title };
  }
  if (
    !p.merchantName ||
    p.merchantName !== h.merchantName ||
    !p.total ||
    p.total !== h.total
  )
    return null;
  const read = (s: string) => {
    const rows = s.split(/\r?\n/).map((l) => l.trim());
    const start = rows.findIndex((l) =>
      /^Item Qty S\/Price Amount Tax$/i.test(l),
    );
    if (
      start < 1 ||
      !rows.slice(0, start).includes(p.merchantName!) ||
      !/Tax Code % Amt \(RM\)/i.test(s)
    )
      return null;
    const items: Bill["items"] = [],
      codes: string[] = [];
    let j = start + 1,
      units = 0,
      sum = 0;
    while (j < rows.length) {
      const row = /^(\d{3,}) (\d{1,3}) (\d+\.?\d\d) (\d+\.\d\d) SR$/.exec(
        rows[j],
      );
      if (!row) break;
      const label = rows[j + 1],
        q = Number(row[2]),
        unit = Number(row[3].replace(".", ""));
      if (
        !label ||
        !/[a-z]/i.test(label) ||
        /\b(?:tax|total|cash|change|discount)\b/i.test(label) ||
        !unit ||
        !q ||
        q * unit !== cents(row[4])
      )
        return null;
      codes.push(row[1]);
      items.push({
        description: row[1] + " " + label,
        amount: row[4],
        quantity: q,
        unitPrice: money(unit),
      });
      units += q;
      sum += cents(row[4]);
      j += 2;
    }
    const recap =
      /^Tota[li] (?:Qty )?(\d+) (\d+\.\d\d) (?:Qty )?Total Sales \(Excluding GST\) (\d+\.\d\d) Discount 0\.00 Total GST (\d+\.\d\d) Rounding 0\.00 Total Sales \(Inclusive of GST\) \2 CASH \2 Change 0\.00 GST SUMMARY /i.exec(
        rows
          .slice(j)
          .join(" ")
          .replace(/ *: */g, " ")
          .replace(/(\d)\. +(\d\d)\b/g, "$1.$2")
          .replace(/(Excluding GST\)|Discount) (\d+) (\d\d)\b/gi, "$1 $2.$3"),
      );
    if (
      !recap ||
      !items.length ||
      units !== Number(recap[1]) ||
      recap[2] !== p.total ||
      sum !== cents(p.total!) ||
      cents(recap[3]) + cents(recap[4]) !== sum ||
      rows.filter((l) => /^SR \d+ /.test(l)).length !== 1 ||
      rows.slice(j).filter((l) => /^Total GST\b/i.test(l)).length !== 1 ||
      rows.slice(j).filter((l) => /^Total Sales\b/i.test(l)).length !== 2 ||
      !rows.some(
        (l) =>
          /^SR \d+ /.test(l) && l.endsWith(" " + recap[3] + " " + recap[4]),
      ) ||
      rows.slice(j).filter((l) => /^cash\b/i.test(l)).length !== 1 ||
      rows
        .slice(j)
        .some((l) =>
          /^(?:balance|amount due|payment|grand total|total due|total payable|amount paid|card|refund)\b/i.test(
            l,
          ),
        )
    )
      return null;
    return {
      items,
      proof: JSON.stringify([
        codes,
        recap.slice(1),
        items.map((i) => [key(i.description), i.amount, i.quantity]),
      ]),
    };
  };
  const first = read(a);
  return first && first.proof === read(b)?.proof
    ? review(p, {
        items: first.items,
        subtotal: p.total,
        tax: null,
        serviceCharge: null,
        deviceItemEvidence: h.receiptText,
      })
    : null;
}

// Compare net prices in print order. Repeated "Original Price" rows are
// comparisons, not charges. Both reads must agree on each actual reduction.
export function pairedNetSale(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !p.total ||
    p.total !== h.total ||
    p.currency !== "USD" ||
    h.currency !== p.currency ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    !p.merchantName ||
    p.merchantName !== h.merchantName ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        Number(x.tip) ||
        Number(x.serviceCharge) ||
        Number(x.rounding) ||
        hasConflictingReceiptTotalReading(
          readReceiptOpticalEvidence(x.receiptText),
        ) ||
        receiptDateDisagreements(readReceiptOpticalEvidence(x.receiptText))
          .length,
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    !netPriceEvidence(a) ||
    [a, b].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        hasConflictingCashSettlement(t) ||
        /\b(?:void|refund|deposit|unpaid|partial|tip|coupon|gratuity|credit|reversal)\b/i.test(
          t,
        ),
    )
  )
    return null;
  function read(text: string) {
    const summary =
      /^Subtotal \$(\d+\.\d\d)\n([A-Z]{2} Sales Tax \((\d+(?:\.\d+)?)%\)) \$(\d+\.\d\d)\nTotal \$(\d+\.\d\d)\nCash \$(\d+\.\d\d)\n(?:Change \$(\d+\.\d\d)|\$(\d+\.\d\d)\nChange)$/m.exec(
        text,
      );
    if (
      !summary ||
      summary[5] !== p.total ||
      cents(summary[1]) + cents(summary[4]) !== cents(summary[5]) ||
      Math.round((cents(summary[1]) * Number(summary[3])) / 100) !==
        cents(summary[4]) ||
      cents(summary[6]) - cents(summary[7] ?? summary[8]) !==
        cents(summary[5]) ||
      /\$|\d+\.\d\d|\b(?:total|paid|cash|balance|discount)\b/i.test(
        text.slice(summary.index + summary[0].length),
      )
    )
      return null;
    const lines = text
      .slice(0, summary.index)
      .split("\n")
      .map((l) => l.trim());
    const items: Bill["items"] = [],
      proof: string[] = [],
      reductions: string[] = [];
    let sum = 0;
    for (let i = 0; i < lines.length; i++) {
      const sale = /^(.+?) \$(\d+\.\d\d)$/.exec(lines[i]);
      if (!sale) {
        if (
          /^(\(\$\d+\.\d\d each\))$/i.test(lines[i]) &&
          items.length &&
          /[x×] *\d+$/i.test(items[items.length - 1].description)
        )
          continue;
        if (
          /\$|\d+\.\d\d|\b(?:total|subtotal|paid|cash|balance|discount|original price)\b/i.test(
            lines[i],
          )
        )
          return null;
        continue;
      }
      const original = lines[++i] ?? "",
        off = /^Discount:[^$]*\((\d{1,2})%\) -\$(\d+\.\d\d)$/i.exec(
          lines[++i] ?? "",
        );
      if (
        !/^Original Price(?: [\d.$-]+)?$/i.test(original) ||
        !off ||
        !cents(sale[2]) ||
        !cents(off[2]) ||
        (cents(sale[2]) + cents(off[2])) * Number(off[1]) !==
          100 * cents(off[2]) ||
        /\b(?:payment|total|tax|discount|cash|change|tip)\b/i.test(sale[1])
      )
        return null;
      const label = sale[1].replace(/×/g, "x");
      if (!/[a-z]/i.test(label)) return null;
      proof.push(key(label), sale[2], off[2]);
      reductions.push(off[2]);
      sum += cents(sale[2]);
      items.push({ description: label, amount: sale[2] });
    }
    if (
      items.length < 2 ||
      items.length > 120 ||
      sum !== cents(summary[1]) ||
      [p, h!].some(
        (x) =>
          (x.discount && !reductions.includes(x.discount)) ||
          (x.tax && x.tax !== summary[4]),
      )
    )
      return null;
    return {
      items,
      subtotal: summary[1],
      tax: summary[4],
      proof: JSON.stringify([summary.slice(1, 7), proof]),
    };
  }
  const first = read(a);
  if (!first || first.proof !== read(b)?.proof) return null;
  return review(p, {
    items: first.items,
    subtotal: first.subtotal,
    tax: first.tax,
    discount: null,
    discountParts: undefined,
    deviceItemEvidence: h.receiptText,
  });
}

// A register may report GST already included in each barcode price. Require
// the tender, change, unit count, tax recap and ordered visual amounts to agree.
function barcodeCash(
  p: Bill,
  h: Bill,
  v: Record<string, unknown>,
  a: string,
  b: string,
): Bill | null {
  if (
    p.currency !== "MYR" ||
    !["RM", "MYR"].includes(String(v.currency)) ||
    (h.currency !== "MYR" && h.currencySource !== "user_default") ||
    !p.total ||
    Number(v.total) !== Number(p.total) ||
    v.discount ||
    v.service_charge ||
    v.rounding ||
    [p, h].some(
      (x) =>
        Number(x.discount) || Number(x.serviceCharge) || Number(x.rounding),
    ) ||
    !Array.isArray(v.line_items) ||
    !a.includes("GST Reg No") ||
    [a, b].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        hasConflictingCashSettlement(t) ||
        /\b(?:discount|refund|deposit|partial|void|unpaid|reversal|voucher|credit|coupon|tip)\b/i.test(
          t,
        ),
    )
  )
    return null;
  const recap =
    /^SUBTOTAL (\d+\.\d\d)\nTOTAL\(INCL GST\) \1\nCASH (\d+\.\d\d)\nCHANGE\.? DUE (\d+\.\d\d)\nITE[MN]S PURCHASED: (\d+)\nGST - RATE [^\n]*\(RM\)[^\n]*\n(\d+)% (\d+\.\d\d) (\d+\.\d\d)$/im.exec(
      a,
    );
  if (
    !recap ||
    recap[1] !== p.total ||
    cents(recap[2]) - cents(recap[3]) !== cents(p.total) ||
    cents(recap[6]) + cents(recap[7]) !== cents(p.total) ||
    Math.round((cents(recap[6]) * Number(recap[5])) / 100) !==
      cents(recap[7]) ||
    Number(v.tax) !== Number(recap[7]) ||
    ![Number(p.total), Number(recap[6])].includes(Number(v.subtotal)) ||
    [
      ...b.matchAll(
        /^(?:total(?:\([^)]*\))?|subtotal|balance due|amount due) +(\d+\.\d\d)/gim,
      ),
    ].some((m) => m[1] !== p.total) ||
    (b.match(/^cash\b/gim) ?? []).length !== 1 ||
    !b.includes("CASH " + recap[2]) ||
    !b.includes("DUE " + recap[3]) ||
    !b.includes(recap[6] + " " + recap[7]) ||
    /\d+\.\d\d|\b(?:total|paid|cash|balance)\b/i.test(
      a.slice(recap.index + recap[0].length),
    )
  )
    return null;
  const head = a.slice(0, recap.index).trim().split(/\r?\n/);
  const start = head.findIndex((l) => /^[IJ]TEM # \d{8,14}$/i.test(l));
  if (
    start < 1 ||
    /\d+\.\d\d|\b(?:total|balance|payment)\b/i.test(
      head.slice(0, start).join("\n"),
    )
  )
    return null;
  const codes = Array.from(
    b.matchAll(/^[IJ]TE[MH] # (\d{8,14})$/gim),
    (m) => m[1],
  );
  const deviceRows = b.split(/^[IJ]TE[MH] # \d{8,14}$/gim).slice(1);
  const items: Bill["items"] = [];
  for (let i = start; i < head.length; i += 2) {
    const code = /^[IJ]TEM # (\d{8,14})$/i.exec(head[i]);
    const row = /^(.+?)(?: 1)? (\d+\.\d\d)S?$/.exec(head[i + 1] ?? "");
    const item = v.line_items[items.length];
    if (
      !code ||
      codes[items.length] !== code[1] ||
      !row ||
      Array.from(
        (deviceRows[items.length] ?? "")
          .split(/^subtotal\b/im)[0]
          .matchAll(/\d+\.\d\d/g),
      ).some((m) => m[0] !== row[2]) ||
      !item ||
      item.participant_allocations?.length ||
      Number(item.quantity ?? 1) !== 1 ||
      Number(item.amount) !== Number(row[2]) ||
      !cents(row[2]) ||
      (item.unit_price != null && Number(item.unit_price) !== Number(row[2])) ||
      !sameInventoryLabel(key(row[1]), key(String(item.description ?? ""))) ||
      /\b(?:total|tax|cash|payment|balance|change)\b/i.test(row[1])
    )
      return null;
    items.push({
      description: "ITEM # " + code[1] + " " + row[1],
      amount: row[2],
    });
  }
  if (
    items.length !== codes.length ||
    items.length !== Number(recap[4]) ||
    items.length !== v.line_items.length ||
    items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(p.total)
  )
    return null;
  const title = b.trim().split("\n")[0].trim();
  return review(p, {
    merchantName:
      /^[A-Z]{4,30}$/.test(title) &&
      p.merchantName?.startsWith(title + " ") &&
      a.trim().startsWith(title + " ")
        ? title
        : p.merchantName,
    items,
    subtotal: p.total,
    tax: null,
    deviceItemEvidence: h.receiptText,
  });
}

// Dine-in registers sometimes extract the entire price column one line ahead
// of the product column. Compare both sequences independently, in full, and
// use only the read with an explicit line-to-price association for display.
export function pairedDiningOrder(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !p.merchantName ||
    !p.total ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    (h.total && h.total !== p.total) ||
    [p, h].some(
      (x) =>
        x.currency !== "USD" ||
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        Number(x.discount) ||
        Number(x.tip) ||
        Number(x.rounding) ||
        hasConflictingReceiptTotalReading(
          readReceiptOpticalEvidence(x.receiptText),
        ) ||
        receiptDateDisagreements(readReceiptOpticalEvidence(x.receiptText))
          .length,
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    ![a, b].every(
      (t) =>
        /^Ordered:$/m.test(t) &&
        !classifyUnsettledPurchaseDocument(t) &&
        !hasConflictingCashSettlement(t) &&
        !/\b(?:void|refund|unpaid|deposit|partial|discount|reversal|coupon|amount due|balance due)\b/i.test(
          t,
        ),
    )
  )
    return null;
  const [year, month, day] = p.billDate.slice(0, 10).split("-");
  if (
    ![a, b].every((t) => {
      const dates = [
        ...t.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{2}|20\d\d)\b/g),
      ];
      return (
        dates.length === 1 &&
        Number(dates[0][1]) === Number(month) &&
        Number(dates[0][2]) === Number(day) &&
        Number(day) > 12 &&
        (dates[0][3] === year || "20" + dates[0][3] === year)
      );
    })
  )
    return null;
  const domain = (t: string) =>
    /^www\.([a-z0-9]+)\.com$/im.exec(t)?.[1]?.toLowerCase();
  if (
    !domain(a) ||
    domain(a) !== domain(b) ||
    key(p.merchantName) !== domain(a) ||
    !a.split("\n").includes(p.merchantName) ||
    (h.merchantName &&
      key(h.merchantName) !== domain(a) &&
      key(h.merchantName) !== "www" + domain(a) + "com")
  )
    return null;
  const recap =
    /^Dine In Charge \((\d{1,2}\.\d\d)%\)\n\$(\d+\.\d\d)\nSubtotal \$(\d+\.\d\d)\nTax \$(\d+\.\d\d)\nTotal \$(\d+\.\d\d)$/im.exec(
      a,
    );
  if (
    !recap ||
    recap[5] !== p.total ||
    cents(recap[3]) + cents(recap[4]) !== cents(p.total) ||
    [p, h].some(
      (x) =>
        (x.tax && x.tax !== recap[4]) ||
        (x.serviceCharge && x.serviceCharge !== recap[2]),
    )
  )
    return null;
  const clean = b
    .replace(/(\d)\. +(\d\d)\b/g, "$1.$2")
    .replace(/(\$\d+\.\d\d)0\b/g, "$1");
  const prices = (t: string) => t.match(/\$\d+\.\d\d\b/g) ?? [];
  if (
    JSON.stringify(prices(a)) !== JSON.stringify(prices(clean)) ||
    !clean.includes("Dine In Charge") ||
    !clean.replace(/ +/g, "").includes("DineInCharge(" + recap[1] + "%)") ||
    /(?:^|\n)(?:paid|balance|tip|payment|cash|change)\b/i.test(clean) ||
    /\d+\.\d\d\b/.test(
      clean.replace(/\$\d+\.\d\d\b/g, "").replace(/\d+\.\d\d%/g, ""),
    ) ||
    !/\bSubtotal\b/i.test(clean) ||
    !/\bTax\b/i.test(clean) ||
    [a, clean].some((t) => t.replace(/\$\d+\.\d\d\b/g, "").includes("$")) ||
    /\$|\d+\.\d\d|^(?:subtotal|tax|total|cash|paid|payment|tip|balance)\b/im.test(
      a.slice(recap.index + recap[0].length),
    )
  )
    return null;
  const body = a.slice(0, recap.index).split("\nOrdered:\n");
  const other = clean.split("\nOrdered:\n");
  if (body.length !== 2 || other.length !== 2) return null;
  const labels = other[1]
    .split("Dine In Charge")[0]
    .replace(/\$\d+\.\d\d/g, "")
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
  const lines = body[1]
    .trim()
    .split("\n")
    .map((x) => x.trim());
  const items: Bill["items"] = [];
  const similar = (left: string, right: string) => {
    const norm = (t: string) => key(t.normalize("NFKD"));
    const x = norm(left),
      y = norm(right);
    if (x === y) return true;
    if (
      Math.min(x.length, y.length) < 9 ||
      x.replace(/\D/g, "") !== y.replace(/\D/g, "")
    )
      return false;
    let i = 0;
    while (i < x.length && x[i] === y[i]) i++;
    return (
      x.slice(i + 1) === y.slice(i + 1) ||
      x.slice(i + 1) === y.slice(i) ||
      x.slice(i) === y.slice(i + 1)
    );
  };
  while (lines.length) {
    let line = lines.shift()!;
    if (/^\d{1,2}$/.test(line) && lines.length) line += " " + lines.shift();
    if (!line.includes("$") && lines[0]?.startsWith("$"))
      line += " " + lines.shift();
    const m = /^(.+?) \$(\d+\.\d\d)$/.exec(line);
    if (
      !m ||
      !cents(m[2]) ||
      !/[a-z]/i.test(m[1]) ||
      /\b(?:cash|tax|subtotal|total|tip|charge|change|payment|balance)\b/i.test(
        m[1],
      )
    )
      return null;
    let description = m[1].replace(/ +/g, " ");
    let witness = labels.shift();
    if (!witness) return null;
    // A standalone year immediately after a price belongs to the preceding
    // label only when the second transcript also puts that year there.
    if (/^(19|20)\d\d$/.test(lines[0] ?? "") && lines[0] === labels[0]) {
      description += " " + lines.shift();
      witness += " " + labels.shift();
    }
    const full = /^\d+ /.test(description) ? description : "1 " + description;
    if (!similar(full, witness)) return null;
    const q = Number(full.split(" ")[0]);
    if (!Number.isInteger(q) || q < 1 || q > 99) return null;
    items.push({ description: full, amount: m[2], quantity: q });
  }
  const sum = items.reduce((s, i) => s + cents(i.amount!), 0);
  if (
    labels.length ||
    !items.length ||
    items.length > 120 ||
    prices(a).length !== items.length + 4 ||
    sum + cents(recap[2]) !== cents(recap[3]) ||
    Math.round((sum * cents(recap[1])) / 10000) !== cents(recap[2])
  )
    return null;
  return review(p, {
    items,
    subtotal: money(sum),
    serviceCharge: recap[2],
    tax: recap[4],
    deviceItemEvidence: h.receiptText,
  });
}

// A guest check with a separate SC line is usable for review when both
// readings agree on the complete table and the charge is exactly ten percent.
function pairedGuestTable(p: Bill, h: Bill, a: string, b: string): Bill | null {
  if (
    p.currency !== "GBP" ||
    !p.total ||
    p.total !== h.total ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    !p.merchantName ||
    key(p.merchantName) !== key(h.merchantName ?? "") ||
    [p, h].some(
      (x) =>
        Number(x.tax) ||
        receiptDateDisagreements(readReceiptOpticalEvidence(x.receiptText))
          .length ||
        hasConflictingReceiptTotalReading(
          readReceiptOpticalEvidence(x.receiptText),
        ),
    )
  )
    return null;
  const [year, month, day] = p.billDate.slice(0, 10).split("-");
  if (Number(day) <= 12) return null;
  const read = (text: string) => {
    const dates = text.match(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g);
    const [head, body, ...extra] = text.split(
      /^Qty Code Item Description Price$/im,
    );
    if (
      !body ||
      extra.length ||
      !/^GUEST CHECK$/im.test(head) ||
      key(head.split("\n")[0]) !== key(p.merchantName!) ||
      dates?.length !== 1 ||
      dates[0] !== day + "/" + month + "/" + year.slice(-2) ||
      /\d+\.\d\d|\b(?:subtotal|total|balance|paid|change|cash|discount|payment)\b/i.test(
        head,
      )
    )
      return null;
    const lines = body.trim().split(/\r?\n/);
    if (lines.pop() !== "Total: £" + p.total) return null;
    const fee = /^SC (\d+\.\d\d)$/i.exec(lines.pop() ?? "");
    if (
      !fee ||
      !cents(fee[1]) ||
      !lines.length ||
      lines.length > 120 ||
      [p, h].some((x) => x.serviceCharge && x.serviceCharge !== fee[1])
    )
      return null;
    const items: Bill["items"] = [];
    let sum = 0;
    for (const line of lines) {
      const m = /^(?:(\d{1,2})x )?([a-z][a-z '&.-]{1,70}) (\d+\.\d\d)$/i.exec(
        line,
      );
      if (
        !m ||
        !cents(m[3]) ||
        Number(m[1] ?? 1) < 1 ||
        /\b(?:tax|total|subtotal|charge|sc|cash|payment|change|balance|discount|paid|tip)\b/i.test(
          m[2],
        )
      )
        return null;
      items.push({
        description: m[2],
        quantity: Number(m[1] ?? 1),
        amount: m[3],
      });
      sum += cents(m[3]);
    }
    if (
      Math.round(sum / 10) !== cents(fee[1]) ||
      sum + cents(fee[1]) !== cents(p.total!)
    )
      return null;
    return { items, subtotal: money(sum), serviceCharge: fee[1] };
  };
  const first = read(a);
  return first && JSON.stringify(first) === JSON.stringify(read(b))
    ? review(p, { ...first, deviceItemEvidence: h.receiptText })
    : null;
}

// A gift card sale and its activation confirmation describe one purchase.
// The store number beside the operator ID is not the transaction date.
// Restrict this recovery to a single US cash purchase with two timestamps.
export function pairedGiftActivation(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    p.receiptText === h.receiptText ||
    [p, h].some(
      (x) =>
        x.currency !== "USD" ||
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        [x.tax, x.tip, x.discount, x.serviceCharge, x.rounding].some(Number),
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    a === b ||
    !/^.+ (?:A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY]) \d{5}$/m.test(
      a,
    ) ||
    [a, b].some((t) =>
      /\b(?:refund|return|void|declined|cancelled|reversal|reload|fee|pending|failed)\b/i.test(
        t,
      ),
    )
  )
    return null;
  function read(text: string, primary: boolean) {
    const rows = text
      .trim()
      .split(/\r?\n/)
      .map((s) => s.trim().replace(/ +/g, " "));
    const at = rows.findIndex((s) => /^gif *t car[d)] /i.test(s));
    if (
      at < 1 ||
      rows
        .slice(0, at)
        .some((s) => /\d+\.\d\d\b|\b(?:total|activation)\b/i.test(s))
    )
      return;
    const [sale, sub, total, cash, change, activation] = rows.slice(at, at + 6);
    const price =
      /^gif *t car[d)] +[\d/ -]{4,24} +(\d+\.\d\d)(?: [0O])?$/i.exec(sale)?.[1];
    if (
      !activation ||
      !price ||
      !cents(price) ||
      !/^sub[ti]o[t1l]al /i.test(sub) ||
      sub.split(" ").at(-1) !== price ||
      !/^total? /i.test(total) ||
      !(primary ? /^cash t/i : /^cas(?:h|ii) t/i).test(cash) ||
      !/^chang?e d/i.test(change) ||
      !/^(?:shop[. ]card |gift card )?activation /i.test(activation) ||
      activation.split(" ").at(-1)?.replace(",", ".") !== price
    )
      return;
    const printed = total.split(" ").at(-1)!;
    if ((primary ? printed : printed.replace("(", "0")) !== price) return;
    const tender = cash.split(" ").at(-1)!,
      back = change.split(" ").at(-1)!;
    if (
      ![tender, back].every((s) => /^\d+\.\d\d$/.test(s)) ||
      cents(tender) - cents(back) !== cents(price)
    )
      return;
    const tail = rows.slice(at + 6);
    if (
      tail.some((s) =>
        /\b(?:activation|subtotal|total|cash|change|gift card)\b/i.test(s),
      )
    )
      return;
    if (tail.some((row) => /\b(?:expires?|birth|valid until)\b/i.test(row)))
      return;
    const dates = tail.flatMap(
      (s) =>
        /^\(?([\dO]{2}\/\d\d\/\d\d) +\d\d[: ]\d\d:\d\d$/i
          .exec(s)?.[1]
          ?.replace(/^O/, "0") ?? [],
    );
    if (dates.length !== 2 || dates[0] !== dates[1]) return;
    return { price, date: dates[0], tender, back, head: rows.slice(0, 5) };
  }
  const l = read(a, true),
    r = read(b, false);
  if (
    !l ||
    !r ||
    l.price !== r.price ||
    l.tender !== r.tender ||
    l.back !== r.back ||
    l.date !== r.date
  )
    return null;
  const [m, d, y] = l.date.split("/");
  const iso = "20" + y + "-" + m + "-" + d + "T00:00:00.000Z";
  const stamp = Date.parse(iso);
  if (
    !Number.isFinite(stamp) ||
    new Date(stamp).toISOString() !== iso ||
    stamp > Date.now() + 86400000 ||
    [p, h].some(
      (x) =>
        (x.billDate && x.billDate.slice(0, 10) !== iso.slice(0, 10)) ||
        (x.total && cents(x.total) !== cents(l.price)),
    )
  )
    return null;
  const names = l.head.filter(
    (s) =>
      /^[a-z][a-z '&-]{3,40}$/i.test(s) &&
      !receiptHeaderNoise(s) &&
      r.head.some(
        (t) => t.replace(/ +[>*]+$/, "").toLowerCase() === s.toLowerCase(),
      ),
  );
  if (
    names.length !== 1 ||
    [p, h].some(
      (x) =>
        x.merchantName &&
        !receiptHeaderNoise(x.merchantName) &&
        key(x.merchantName) !== key(names[0]),
    )
  )
    return null;
  return review(p, {
    merchantName: names[0],
    billDate: iso,
    total: l.price,
    subtotal: l.price,
    items: [{ description: "Gift Card", amount: l.price }],
    paymentMethod: "Cash",
    tenders: [],
    receiptAccountMatch: null,
    reviewOnlyItems: [],
    deviceItemEvidence: h.receiptText,
  });
}
function receiptHeaderNoise(s: string) {
  return /\b(?:manager|customer|receipt|cashier|store|copy|welcome|thank|sales|invoice)\b/i.test(
    s,
  );
}
