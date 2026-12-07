import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  receiptDateDisagreements,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";

const cents = (n: string) => Math.round(Number(n) * 100);
const key = (s: string) =>
  s
    .normalize("NFD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

// Some registers print the extended price beside a quantity, then add
// service, GST on that combined base, and cash rounding. Never multiply an
// already extended price. Check each stage independently before skipping AI.
export function pairedGstTable(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    h === p ||
    !p.merchantName ||
    !h.merchantName ||
    !key(p.merchantName) ||
    key(p.merchantName) !== key(h.merchantName) ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    !p.total ||
    p.total !== h.total
  )
    return null;
  const read = (x: Bill) => {
    const t = readLocalReceiptOcrText(x.receiptText)?.trim(),
      e = readReceiptOpticalEvidence(x.receiptText);
    if (
      !t ||
      x.currency !== "SGD" ||
      x.currencyWarning ||
      x.participants.length ||
      x.splitAllocations.length ||
      x.reviewOnlyItems?.length ||
      Number(x.discount) ||
      Number(x.tip) ||
      receiptDateDisagreements(e).length ||
      hasConflictingReceiptTotalReading(e) ||
      classifyUnsettledPurchaseDocument(t) ||
      hasConflictingCashSettlement(t)
    )
      return null;
    if (
      !/\bSingapore +\d{6}\b/i.test(t) ||
      key(t.split("\n")[0]) !== key(p.merchantName!) ||
      /\b(?:void|refund|return|discount|deposit|payment|cash|tip|gratuity|balance|USD|MYR|EUR|PHP|unpaid|partial)\b|[€£₱]/i.test(
        t,
      )
    )
      return null;
    const stamp = /^(20\d\d-\d\d-\d\d) \d\d:\d\d:\d\d$/m.exec(t);
    if (
      !stamp ||
      stamp[1] !== p.billDate!.slice(0, 10) ||
      t.match(/\d{4}-\d\d-\d\d/g)?.length !== 1
    )
      return null;
    const recap =
      /^Subtotal: (\d+\.\d\d)\n[G6]ST \((\d{1,2}[%7]) of (\d+\.\d\d)\): (\d+\.\d\d)\nService Charge \(\d{1,2}[%7]\): (\d+\.\d\d)\nRounding adj\p{L}{0,12}: (\d+\.\d\d)\nTotal: (\d+\.\d\d)\nAmount Due: \7$/imu.exec(
        t,
      );
    if (
      !recap ||
      recap.index <= stamp.index ||
      /\d+\.\d\d|\b(?:total|subtotal|due|tender)\b/i.test(
        t.slice(0, stamp.index) + "\n" + t.slice(recap.index + recap[0].length),
      )
    )
      return null;
    const [, sub, rate, base, tax, fee, round, total] = recap;
    if (
      !cents(sub) ||
      !cents(tax) ||
      !cents(fee) ||
      cents(round) > 2 ||
      cents(base) !== cents(sub) + cents(fee) ||
      cents(base) + cents(tax) + cents(round) !== cents(total) ||
      total !== x.total ||
      sub !== x.subtotal ||
      fee !== x.serviceCharge ||
      (x.tax && x.tax !== tax) ||
      (x.rounding && x.rounding !== round)
    )
      return null;
    const rows = t
      .slice(stamp.index + stamp[0].length, recap.index)
      .trim()
      .split("\n")
      .map((l) => /^([1-9]\d?) (.{2,90}) ([A-Z]?\d*\.\d\d)$/.exec(l));
    return { rows, sub, rate, base, tax, fee, round, stamp: stamp[0] };
  };
  const a = read(p),
    b = read(h);
  if (
    !a ||
    !b ||
    a.stamp !== b.stamp ||
    a.sub !== b.sub ||
    a.tax !== b.tax ||
    a.fee !== b.fee ||
    a.round !== b.round ||
    a.rows.length !== b.rows.length
  )
    return null;
  const rate = [a.rate, b.rate].find((r) => r.endsWith("%"));
  if (
    !rate ||
    [a.rate, b.rate].some((r) => r !== rate && r !== rate.replace("%", "7")) ||
    Math.round((cents(a.base) * parseInt(rate, 10)) / 100) !== cents(a.tax)
  )
    return null;
  const items: Bill["items"] = [];
  let damaged = 0;
  for (const [i, r] of a.rows.entries()) {
    const w = b.rows[i];
    if (
      !r ||
      !w ||
      r[1] !== w[1] ||
      !/[a-z]/i.test(r[2]) ||
      key(r[2]).replace(/0/g, "o") !== key(w[2]).replace(/0/g, "o") ||
      /\b(?:tax|total|subtotal|charge|paid|tender|rounding)\b/i.test(r[2]) ||
      !/^\d+\.\d\d$/.test(r[3]) ||
      !cents(r[3])
    )
      return null;
    if (
      r[3] !== w[3] &&
      (!/^[A-Z]/.test(w[3]) || r[3].slice(1) !== w[3].slice(1) || ++damaged > 1)
    )
      return null;
    // The saved bill has no quantity column. Retain the printed count in
    // the label while keeping the amount as the extended line price.
    items.push({
      description: r[1] + " × " + r[2],
      quantity: Number(r[1]),
      amount: r[3],
    });
  }
  if (items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(a.sub))
    return null;
  return {
    ...p,
    items,
    tax: a.tax,
    rounding: a.round,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Some registers prefix the subtotal with the number of lines. Restrict the
// basket to the printed table. A single disputed cents digit can be suggested
// only when the visual read, repeated tax base and final payable all agree.
export function recoverCountedGst(
  bill: Bill,
  phone: Bill | null | undefined,
  visual: Record<string, unknown>,
): Bill {
  if (
    !phone ||
    bill.currency !== "MYR" ||
    !["RM", "MYR"].includes(String(visual.currency)) ||
    !bill.backupParser?.schemaValidated ||
    (bill.backupParser.confidence ?? 0) < 90 ||
    !Array.isArray(visual.line_items) ||
    visual.line_items.length > 120 ||
    [visual.tip, visual.discount, visual.service_charge].some(Number) ||
    [bill, phone].some(
      (x) =>
        x.currencyWarning ||
        (x.currency !== "MYR" && x.currencySource !== "user_default") ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        Number(x.serviceCharge) ||
        Number(x.tip) ||
        Number(x.discount) ||
        hasConflictingReceiptTotalReading(
          readReceiptOpticalEvidence(x.receiptText),
        ),
    )
  )
    return bill;
  const raw = readLocalReceiptOcrText(bill.receiptText);
  const witness = readLocalReceiptOcrText(phone.receiptText);
  if (
    !raw ||
    !witness ||
    raw === witness ||
    [raw, witness].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        hasConflictingCashSettlement(t) ||
        /\b(?:void|refund|discount|partial|unpaid|deposit|credit|tip|gratuity|payment|cash|change|tender|balance|USD|SGD|EUR)\b|[$€£₱]/i.test(
          t,
        ) ||
        t.match(/^Net Total /gim)?.length !== 1,
    )
  )
    return bill;
  const header = /^(?:qty|oty|quantity) +items? +RM *$/im.exec(raw);
  const recap =
    /^(\d+) +Sub *Total +(\d+\.\d\d)\nGST +(\d{1,2}(?:\.\d+)?)%:? +(\d+\.\d\d)\nRounding Adj\.? +(-?0\.0[012])\nNet Total +(\d+\.\d\d)$/im.exec(
      raw,
    );
  if (
    !header ||
    !recap ||
    header.index >= recap.index ||
    /\d+\.\d\d/.test(raw.slice(0, header.index))
  )
    return bill;
  const [, count, subtotal, rate, tax, rounding, total] = recap;
  const footer = raw.slice(recap.index + recap[0].length);
  const summary =
    /^SR:[^\n]*? +(\d+(?:\.\d+)?)% +(\d+\.\d\d) +(\d+\.\d\d)$/im.exec(footer);
  if (
    !summary ||
    Number(summary[1]) !== Number(rate) ||
    summary[2] !== subtotal ||
    summary[3] !== tax ||
    /\d+\.\d\d/.test(footer.replace(summary[0], "")) ||
    !witness
      .split("\n")
      .some((line) => line.trim().toLowerCase() === "net total " + total) ||
    [bill, phone].some((x) => x.total && x.total !== total) ||
    Number(visual.total) !== Number(total) ||
    Number(visual.subtotal) !== Number(subtotal) ||
    (visual.rounding != null && Number(visual.rounding) !== Number(rounding)) ||
    Number(visual.tax) !== Number(tax) ||
    !cents(tax) ||
    Math.round((cents(subtotal) * Number(rate)) / 100) !== cents(tax) ||
    cents(subtotal) + cents(tax) + cents(rounding) !== cents(total) ||
    cents(total) % 5 !== 0 ||
    (bill.items.length === Number(count) &&
      bill.items.reduce((s, i) => s + cents(i.amount ?? ""), 0) ===
        cents(subtotal))
  )
    return bill;

  const rows = raw
    .slice(header.index + header[0].length, recap.index)
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s && !/^(?:dine in|take away)$/i.test(s));
  if (rows.length !== visual.line_items.length) return bill;
  const items: Bill["items"] = [];
  let correction: string | null = null;
  for (const [index, row] of rows.entries()) {
    const candidate = visual.line_items[index];
    if (
      !candidate ||
      typeof candidate.description !== "string" ||
      candidate.participant_allocations?.length ||
      /\b(?:tax|total|subtotal|rounding|charge|service|gst|paid)\b/i.test(row)
    )
      return bill;
    const priced = /^(.+?) +(\d+\.\d\d) SR$/i.exec(row);
    const printed = (priced?.[1] ?? row).trim();
    const quantity = Number(candidate.quantity ?? 1);
    if (
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      quantity > 99 ||
      !/[a-z]/i.test(printed) ||
      key(printed.replace(/^\d+ +/, "")) !==
        key(candidate.description.replace(/^\d+ +/, "")) ||
      Number(/^(\d+) +/.exec(printed)?.[1] ?? 1) !== quantity
    )
      return bill;
    if (!priced) {
      if (
        !items.length ||
        candidate.amount != null ||
        candidate.unit_price != null ||
        /[.,]\d{2}/.test(row)
      )
        return bill;
      items[items.length - 1].description += " · " + printed;
      continue;
    }
    if (/[.,]\d{2}/.test(printed)) return bill;
    const price = Number(candidate.amount);
    if (
      !Number.isFinite(price) ||
      price <= 0 ||
      Number(price.toFixed(2)) !== price ||
      (candidate.unit_price != null &&
        cents(String(candidate.unit_price)) * quantity !== cents(String(price)))
    )
      return bill;
    const amount = price.toFixed(2);
    if (amount !== priced[2]) {
      if (
        correction ||
        amount.split(".")[0] !== priced[2].split(".")[0] ||
        [...amount].filter((c, i) => c !== priced[2][i]).length !== 1 ||
        (candidate.confidence_score ?? 0) < 90
      )
        return bill;
      correction =
        "One item price differs between reads. Check it against the printed subtotal.";
    }
    items.push({ description: printed, quantity, amount });
  }
  if (
    items.length !== Number(count) ||
    !items.length ||
    items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(subtotal)
  )
    return bill;
  return {
    ...bill,
    items,
    subtotal,
    tax,
    rounding,
    total,
    deviceItemEvidence: phone.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, bill.confidence),
    backupParser: {
      ...bill.backupParser,
      reason: correction ?? "Item count, tax summary and rounded total agree.",
    },
  };
}
