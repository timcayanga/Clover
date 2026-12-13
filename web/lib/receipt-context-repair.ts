import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { money } from "./receipt-balanced-columns";

// Restore a damaged menu word only inside a list with an intact member of
// the same vocabulary. Mixed-case interior capitals are common OCR errors.
const fruit =
  "naranja limón lima manzana piña pera mango fresa melocotón uva melón plátano kiwi papaya sandía pomelo guayaba".split(
    " ",
  );
function juice(label: string) {
  if (
    !/\b(?:zumo|jugo|batido|néctar)\b/i.test(label) ||
    !label.includes("/") ||
    !fruit.some((f) => label.toLowerCase().split(/[ /]+/).includes(f))
  )
    return label;
  return label.replace(/\p{L}+/gu, (word) => {
    if (!/\p{Ll}\p{Lu}\p{Ll}/u.test(word)) return word;
    const matches = fruit.filter(
      (f) =>
        f.length === word.length &&
        Array.from(f).every(
          (c, i) =>
            c === word[i].toLowerCase() || (c === "ñ" && /[FÑ]/.test(word[i])),
        ),
    );
    return matches.length === 1
      ? word[0] === word[0].toUpperCase()
        ? matches[0][0].toUpperCase() + matches[0].slice(1)
        : matches[0]
      : word;
  });
}
function labelForReview(label: string) {
  // Abbreviated dosage forms on pharmacy tills. Never expand a brand,
  // strength or dose. Keep even a plausible correction reviewable.
  if (/\b(?:cgh|cough|expt|expectorant|antacid)\b/i.test(label))
    return label.replace(
      /\bSyr[eE](?=\.?$)/i,
      (s) => s.slice(0, 3) + (s === "SYRE" ? "P" : "p"),
    );
  return juice(label);
}
export function contextualLabels(p: Bill): Bill {
  if (
    !p.requiresReview ||
    p.participants?.length ||
    p.splitAllocations?.length ||
    p.items.some((i) => i.participantIds?.length)
  )
    return p;
  const items = p.items.map((i) => {
    const description = labelForReview(i.description);
    return description === i.description ? i : { ...i, description };
  });
  return items.some((i, j) => i !== p.items[j])
    ? {
        ...p,
        items,
        itemAmountsNeedReview: true,
        confidence: Math.min(40, p.confidence),
      }
    : p;
}
function day(m: string, d: string, y: string) {
  const iso = "20" + y + "-" + m.padStart(2, "0") + "-" + d.padStart(2, "0");
  const date = new Date(iso + "T00:00:00Z");
  return Number.isFinite(+date) && date.toISOString().startsWith(iso)
    ? date.toISOString()
    : null;
}
export function tenderEvidence(p: Bill, raw?: string): Bill {
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (
    !t ||
    p.checkedLayout ||
    p.invoiceSuggestion ||
    p.disputedSaleDate ||
    p.participants?.length ||
    p.splitAllocations?.length ||
    p.items.some((i) => i.participantIds?.length) ||
    classifyUnsettledPurchaseDocument(t) ||
    /\b(?:refund|cashback|declined|void|partial|deposit|reversal|change due)\b/i.test(
      t,
    )
  )
    return p;
  const review = {
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(30, p.confidence),
  };
  // The return deadline in a US card slip is not the timestamp at checkout.
  const debit = [
    ...t.matchAll(/^X{4,}\d{4} (?:DEBIT|CREDIT) USD[$S]? (\d+\.\d\d)$/gim),
  ];
  if (
    debit.length === 1 &&
    p.currency === "USD" &&
    !p.currencyWarning &&
    /RETURN POL/i.test(t)
  ) {
    const value = debit[0][1],
      before = t.slice(0, debit[0].index);
    const stamps = [
      ...before.matchAll(/^(\d\d)\/(\d\d)\/(\d\d) \d\d?:\d\d [AP]M$/gim),
    ];
    if (
      !Number.isFinite(+value) ||
      +value <= 0 ||
      stamps.length !== 1 ||
      !before
        .split("\n")
        .some(
          (l) => /^(?:TOTAL|SALES T)/i.test(l) && l.endsWith("$" + value),
        ) ||
      (p.total && +p.total !== +value)
    )
      return p;
    const [, m, d, y] = stamps[0];
    const items = p.items.filter(
      (i) =>
        !/(?:AUTH CODE|CHIP READ|RETURN POL|POLICY ID|^SALES T\b|X{4,}\d{4} (?:DEBIT|CREDIT))/i.test(
          i.description,
        ),
    );
    return {
      ...p,
      ...review,
      items,
      total: value,
      billDate: p.billDate ?? day(m, d, y),
    };
  }
  // A net + GST sum and independent cash minus change must agree. Do
  // not invent an item for the difference or override a printed conflict.
  if (
    !p.total &&
    !p.currencyWarning &&
    (!p.currencyMentions.length || p.currency === "MYR") &&
    /Tax\(RM\)/i.test(t) &&
    /GST Sum/i.test(t) &&
    /^CASH\nCASH CHANGE$/im.test(t)
  ) {
    const source = raw ?? t;
    const pair = source.match(
      /^([0-9]+\.\d\d)\n([0-9]+\.\d\d)\n[^\n]*Tax\(RM\)\n([0-9]+\.\d\d)/im,
    );
    const net = source.match(/A[mn]ount \([PR]M\)\s+(\d+\.\d\d)/i);
    const stamp = source.match(/^(\d\d) *\/(\d\d)\/(\d\d) \d\d:\d\d #/m);
    if (!pair || !net || !stamp) return p;
    const cents = (s: string) => Number(s.replace(".", ""));
    const total = cents(pair[1]) - cents(pair[2]);
    if (
      !Number.isSafeInteger(total) ||
      total <= 0 ||
      total !== cents(net[1]) + cents(pair[3])
    )
      return p;
    return {
      ...p,
      ...review,
      currency: "MYR",
      currencySource: "receipt_location",
      currencyWarning: null,
      total: money(total),
      billDate: p.billDate ?? day(stamp[2], stamp[1], stamp[3]),
    };
  }
  return p;
}

// A detached receipt footer is sometimes interleaved a row too early.
// Recover the invoice face value for review only. Neither a card brand
// nor reconciled arithmetic constitutes proof of settlement.
export function shiftedInvoice(p: Bill): Bill {
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (
    p.currency !== "SGD" ||
    p.currencyWarning ||
    p.invoiceSuggestion ||
    p.disputedSaleDate ||
    p.participants?.length ||
    p.splitAllocations?.length ||
    p.items.some((i) => i.participantIds?.length) ||
    classifyUnsettledPurchaseDocument(t) !== "unverified_invoice"
  )
    return p;
  const m = t.match(
    /^(?:VISA|MASTERCARD)\nPAYMENT BY: \$(\d+\.\d\d)\n[S5][U0O]BTOTAL: \$(\d+\.\d\d)\nSERVICE CHARGE: \$(\d+\.\d\d)\n(\d+(?:\.\d+)?)% GST: \$(\d+\.\d\d)\nTOTAL *: *$/im,
  );
  if (!m || (p.total && Number(p.total) !== Number(m[5]))) return p;
  const cents = (s: string) => Number(s.replace(".", ""));
  const [sub, fee, tax, total] = [m[1], m[2], m[3], m[5]].map(cents);
  if (
    !Number.isSafeInteger(total) ||
    sub + fee + tax !== total ||
    Math.round(((sub + fee) * Number(m[4])) / 100) !== tax
  )
    return p;
  const start = t.match(/^QTY ITM (\d+\.\d\d)$/im);
  if (!start || start.index! >= m.index!) return p;
  const body = t
    .slice(start.index! + start[0].length, m.index)
    .trim()
    .replace(/(\d\.) (\d\d)\b/g, "$1$2");
  const rows = body.split("\n"),
    items: { description: string; amount: string }[] = [];
  let price = start[1],
    name = "";
  const finish = () => {
    if (!name || !price) return false;
    items.push({ description: name, amount: price });
    name = "";
    return true;
  };
  for (const line of rows) {
    const match = line.match(/^(?:(.*) )?(\d+\.\d\d)$/);
    if (match) {
      // A bracketed instruction belongs to the preceding dish even when
      // OCR places the next price on the same line.
      const modifier = match[1]?.match(/^[t(\[]([a-z ]+)\]$/i);
      if (modifier) name += " [" + modifier[1] + "]";
      if (!finish()) return p;
      price = match[2];
      name = modifier ? "" : (match[1] ?? "");
    } else name = (name + " " + line).trim();
  }
  if (
    !finish() ||
    items.length < 2 ||
    items.some((i) =>
      /\b(?:tax|discount|void|payment|change|cash)\b/i.test(i.description),
    ) ||
    items.reduce((a, i) => a + cents(i.amount), 0) !== sub
  )
    return p;
  items.push(
    { description: "Service Charge", amount: m[2] },
    { description: "Tax", amount: m[3] },
  );
  const stamp = t.match(/\b(\d\d)\/ *(\d\d)\/(\d\d) \d\d:\d\d:\d\d/);
  let merchant = p.merchantName;
  const [brand, location, repeat] = t.split("\n");
  if (
    repeat?.length >= 4 &&
    brand.startsWith(repeat) &&
    /^[Q@][A-Z ]+$/.test(brand.slice(repeat.length)) &&
    /^[A-Z ]+$/.test(location)
  )
    merchant = repeat + " " + brand.slice(repeat.length + 1) + " " + location;
  return {
    ...p,
    merchantName: merchant,
    billDate: p.billDate ?? (stamp ? day(stamp[2], stamp[1], stamp[3]) : null),
    invoiceSuggestion: { currency: p.currency, total: m[5], items },
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(30, p.confidence),
  };
}

export function missingCounterDate(p: Bill) {
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  return (
    !p.billDate &&
    !p.disputedSaleDate &&
    !p.invoiceSuggestion &&
    p.currency === "USD" &&
    /Dine In #/i.test(t) &&
    /^Tax$/im.test(t) &&
    /^Total\nVisa$/im.test(t) &&
    !classifyUnsettledPurchaseDocument(t)
  );
}
export function counterDate(p: Bill, detail: string) {
  if (!missingCounterDate(p) || !/^Dine In #/im.test(detail)) return p;
  const dates = [...detail.matchAll(/^(\d{1,2})\/(\d{1,2})\/20(\d\d)$/gm)];
  if (dates.length !== 1 || Number(dates[0][2]) <= 12) return p;
  const [, m, d, y] = dates[0],
    billDate = day(m, d, y);
  return billDate
    ? {
        ...p,
        billDate,
        requiresReview: true,
        confidence: Math.min(35, p.confidence),
      }
    : p;
}

import { normalizeDeviceTextEvidence } from "../../shared/device-text-evidence";
import { amount, balanced, eligible } from "./receipt-checked-layout";
export function cashMenuRegion(p: Bill) {
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (
    p.currency === "MYR" &&
    p.total &&
    p.billDate &&
    !p.checkedLayout &&
    eligible(p, t) &&
    !classifyUnsettledPurchaseDocument(t) &&
    /^CASH\nCASH CHANGE$/im.test(t) &&
    /Tax\(RM\)/i.test(t) &&
    /GST Sum/i.test(t)
  )
    return { x: 0, y: 0.28, bottom: 0.76 };
  return undefined;
}
// For an angled till roll, the OCR engine may return the descriptions and
// price column in separate blocks. Require two matching printed totals,
// every price in order and explicit set modifiers. Keep the text editable.
export function cashMenu(p: Bill, input: unknown): Bill {
  if (!cashMenuRegion(p)) return p;
  const d = normalizeDeviceTextEvidence(input);
  if (
    !d?.complete ||
    d.source !== "google_mlkit" ||
    /\b(?:discount|void|refund|tip|deposit)\b/i.test(d.text)
  )
    return p;
  const lines = d.text.split("\n"),
    end = lines.indexOf(p.total!);
  if (end < 1 || lines[end + 1] !== p.total) return p;
  const prices = lines.slice(0, end).filter((l) => /^\d+\.\d\d$/.test(l));
  if (prices.length !== 2 || prices.some((v) => amount(v) <= 0)) return p;
  const i = lines.findIndex((l) => /^SET: /i.test(l));
  if (i < 2 || i >= end) return p;
  const labels = lines.slice(i - 2, i);
  if (
    labels.some(
      (l) =>
        !/^\p{L}[\p{L} +&'-]{2,60}$/u.test(l) ||
        /\b(?:order|tax|total|cash|server|cashier|invoice|change|payment)\b/i.test(
          l,
        ),
    )
  )
    return p;
  for (let j = i; j < end && /^SET: /i.test(lines[j]); j++)
    labels[1] += " " + lines[j];
  const items = labels.map((description, j) => ({
    description,
    amount: prices[j],
    quantity: 1,
  }));
  return balanced(p, items, amount(p.total!)) ?? p;
}
