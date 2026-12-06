import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";
import {
  editableReceiptItems,
  receiptDiscountItems,
} from "../../shared/split-bill-experience";
const cents = (n: unknown) =>
  /^-?\d{1,8}(?:\.\d{1,2})?$/.test(String(n))
    ? Math.round(Number(n) * 100)
    : NaN;
const money = (n: number) => (n / 100).toFixed(2);
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
type Visual = Record<string, unknown>;

// A tax line mistaken for a second product is recoverable when one register
// read has the full SKU and price, both have the same tender, and the printed
// tax rate independently reproduces the remaining amount.
function singleSku(
  p: Bill,
  v: Visual,
  a: string,
  b: string,
): Partial<Bill> | null {
  if (
    !Array.isArray(v.line_items) ||
    v.line_items.length !== 2 ||
    v.discount ||
    p.discount
  )
    return null;
  for (const [full, other] of [
    [a, b],
    [b, a],
  ]) {
    const m =
      /^([A-Z][A-Z0-9 .&'-]{2,45}) +(\d{10,14}) (\d+\.\d\d) [A-Z]\nSUBTOTAL \3\nTAX \d+ (\d+\.\d{1,3}) *%?\s+(\d+\.\d\d)\nTOTAL (\d+\.\d\d)\nDEBIT TEND \6\nCHANGE DUE 0\.00$/im.exec(
        full,
      );
    if (
      !m ||
      !/^# ITEMS SOLD 1$/im.test(full) ||
      !other.includes(m[2]) ||
      !other.includes("DEBIT TEND " + m[6]) ||
      !other.includes("CHANGE DUE 0.00") ||
      !other.includes(m[5]) ||
      m[6] !== p.total ||
      cents(v.subtotal) !== cents(m[3]) ||
      cents(v.tax) !== cents(m[5]) ||
      Math.round((cents(m[3]) * Number(m[4])) / 100) !== cents(m[5]) ||
      cents(m[3]) + cents(m[5]) !== cents(m[6]) ||
      [full, other].some(
        (t) =>
          t.match(/^TOTAL /gim)?.length !== 1 ||
          t.match(/^# ITEMS SOLD /gim)?.length !== 1 ||
          !/^# ITEMS SOLD 1$/im.test(t) ||
          t.match(/^TAX /gim)?.length !== 1 ||
          !new RegExp(
            "^TAX [0-9]+ " +
              m[4].replace(".", "\\.") +
              " *%?\\s+" +
              m[5].replace(".", "\\.") +
              "$",
            "im",
          ).test(t) ||
          /^(?!SUBTOTAL |TOTAL |DEBIT TEND |CHANGE DUE |TAX |\d+\.\d\d TOTAL PURCHASE)[^\n]+ +\d+\.\d\d(?: [A-Z])?$/im.test(
            t.replace(m[0], ""),
          ) ||
          t.match(/^SUBTOTAL\b/gim)?.length !== 1 ||
          /^TOTAL (\d+\.\d\d)$/im.exec(t)?.[1] !== m[6] ||
          /^DEBIT TEND (\d+\.\d\d)$/im.exec(t)?.[1] !== m[6] ||
          t.match(/^DEBIT TEND/gim)?.length !== 1 ||
          t.match(/^CHANGE DUE/gim)?.length !== 1 ||
          (t.match(/\b\d+\.\d\d\b/g) ?? []).some(
            (n) => ![m[3], m[5], m[6], "0.00"].includes(n),
          ) ||
          /^(?:amount due|balance|paid|cash|grand total|tip)\b/im.test(t) ||
          /\b(?:discount|credit|coupon|return|cashback)\b/i.test(t),
      )
    )
      continue;
    const [product, tax] = v.line_items;
    if (
      key(String(product?.description)) !== key(m[1]) ||
      cents(product.amount) !== cents(m[3]) ||
      Number(product.quantity ?? 1) !== 1 ||
      !/^tax\b/i.test(tax?.description ?? "") ||
      cents(tax.amount) !== cents(m[5])
    )
      continue;
    return {
      items: [{ description: m[1].trim() + " " + m[2], amount: m[3] }],
      subtotal: m[3],
      tax: m[5],
    };
  }
  return null;
}

// Consume the whole priced sequence, including the signed credit. One optical
// read must agree exactly with the visual amounts. A single damaged digit on
// the other read is tolerable only with independent net, tax and payable proof.
function signedSale(
  p: Bill,
  h: Bill,
  v: Visual,
  a: string,
  b: string,
): Partial<Bill> | null {
  if (
    !Array.isArray(v.line_items) ||
    v.line_items.filter((x) => cents(x?.amount) < 0).length !== 1
  )
    return null;
  const sub = cents(v.subtotal),
    tax = cents(v.tax),
    total = cents(p.total);
  if (
    !(sub > 0 && tax > 0 && sub + tax === total) ||
    [p, h].some((x) => x.tax && cents(x.tax) !== tax)
  )
    return null;
  const items: Bill["items"] = [],
    proof: { label: string; amount: number; quantity: number }[] = [];
  let sum = 0,
    credit = 0;
  for (const i of v.line_items) {
    const label = String(i.description ?? "").trim(),
      amount = cents(i.amount),
      q = Number(i.quantity ?? 1);
    if (
      !amount ||
      !/[a-z]/i.test(label) ||
      !Number.isInteger(q) ||
      q < 1 ||
      q > 999 ||
      /\b(?:tax|total|subtotal|tender|payment|cash|balance|tip|change|gratuity|refund)\b/i.test(
        label,
      )
    )
      return null;
    proof.push({ label: key(label), amount, quantity: q });
    if (amount < 0) {
      if (!/\b(?:comp|discount|coupon|rebate)\b/i.test(label)) return null;
      credit = -amount;
    } else {
      if (i.unit_price != null && cents(i.unit_price) * q !== amount)
        return null;
      items.push({ description: label, amount: money(amount), quantity: q });
    }
    sum += amount;
  }
  if (
    sum !== sub ||
    !items.length ||
    [v.discount, p.discount, h.discount].some(
      (x) => Number(x) && Math.abs(cents(x)) !== credit,
    )
  )
    return null;
  const check = (text: string) => {
    const t = text.replace(/(\d)\. +(\d\d)\b/g, "$1.$2");
    const recap =
      /^(?:net +total|sub *total) *:? *\$?(\d+\.\d\d)\n(?:state +)?tax *:? *\$?(\d+\.\d\d)\ntotall? *:? *\$?(\d+\.\d\d)$/im.exec(
        t,
      );
    if (
      !recap ||
      cents(recap[1]) !== sub ||
      cents(recap[2]) !== tax ||
      cents(recap[3]) !== total
    )
      return Infinity;
    const tail = t.slice(recap.index + recap[0].length);
    if (
      (tail.match(/\d+\.\d\d/g) ?? []).some((n) => cents(n) !== total) ||
      /(?:[-(] *\$?\d|\b(?:change|refund|tip|balance)\b)/i.test(tail)
    )
      return Infinity;
    if (
      [
        ...tail.matchAll(
          /^(?:amount due|balance|total(?: due)?|paid|cash|tip) *:? *\$?(\d+\.\d\d)/gim,
        ),
      ].some((m) => cents(m[1]) !== total)
    )
      return Infinity;
    let j = 0,
      errors = 0;
    for (const line of t.slice(0, recap.index).split("\n")) {
      if (!/\d+\.\d\d/.test(line)) continue;
      const m = /^(?:\d+ +)?(.+?) +(\(-?|-)?\$?(\d+\.\d\d)(\))?$/.exec(
          line.trim(),
        ),
        expected = proof[j++];
      if (
        !m ||
        !expected ||
        Number(/^([0-9]+) +/.exec(line.trim())?.[1] ?? 1) !==
          expected.quantity ||
        key(m[1]) !== expected.label ||
        !!m[2] !== expected.amount < 0 ||
        !!m[4] !== !!m[2]?.startsWith("(")
      )
        return Infinity;
      if (cents(m[3]) !== Math.abs(expected.amount)) {
        const exact = money(expected.amount);
        if (
          expected.amount < 0 ||
          exact.length !== m[3].length ||
          [...exact].filter((c, k) => m[3][k] !== c).length !== 1
        )
          return Infinity;
        errors++;
      }
    }
    return j === proof.length ? errors : Infinity;
  };
  if (check(a) + check(b) > 1) return null;
  const result = {
    ...p,
    items,
    subtotal: money(sub),
    tax: money(tax),
    discount: money(credit),
    discountParts: [money(credit)],
  };
  return receiptDiscountItems(
    items.map((i) => ({ description: i.description, amount: i.amount! })),
    result,
  ).length
    ? result
    : null;
}

export function recoverPricedProof(
  p: Bill,
  h: Bill | null | undefined,
  v: Visual,
): Bill {
  if (
    !h ||
    !p.total ||
    p.currency !== "USD" ||
    h.currency !== p.currency ||
    v.currency !== p.currency ||
    cents(v.total) !== cents(p.total) ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 90 ||
    editableReceiptItems(p).length ||
    receiptDiscountItems(
      p.items.map((i) => ({
        description: i.description,
        amount: i.amount ?? "",
      })),
      p,
    ).length ||
    v.tip ||
    v.service_charge ||
    v.rounding ||
    !Array.isArray(v.line_items) ||
    v.line_items.length > 120 ||
    v.line_items.some((i) => !i || i.participant_allocations?.length) ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        Number(x.tip) ||
        Number(x.serviceCharge) ||
        Number(x.rounding) ||
        (x.total && x.total !== p.total) ||
        hasConflictingReceiptTotalReading(
          readReceiptOpticalEvidence(x.receiptText),
        ),
    )
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    [a, b].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        hasConflictingCashSettlement(t) ||
        /\b(?:void|refund|deposit|unpaid|partial|reversal|gratuity|tip paid)\b/i.test(
          t,
        ),
    )
  )
    return p;
  const proof = singleSku(p, v, a, b) ?? signedSale(p, h, v, a, b);
  return proof
    ? {
        ...p,
        ...proof,
        deviceItemEvidence: h.receiptText,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(45, p.confidence),
        backupParser: {
          ...p.backupParser,
          reason:
            "The register summary supports these prices. Check the breakdown before splitting.",
        },
      }
    : p;
}
