import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  receiptDateDisagreements,
} from "./local-receipt-ocr-envelope";
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

// Cross-check the visual result against the actual printed rows. Some tills
// print the extended amount beside the count without printing a unit price.
export function corroboratePrintedColumns(
  bill: Bill,
  visual: Record<string, unknown>,
): Bill {
  const raw = readLocalReceiptOcrText(bill.receiptText)?.trim();
  if (
    !raw ||
    !bill.backupParser?.schemaValidated ||
    (bill.backupParser.confidence ?? 0) < 85 ||
    !Array.isArray(visual.line_items) ||
    !visual.line_items.length ||
    visual.line_items.length > 120 ||
    bill.participants.length ||
    bill.splitAllocations.length ||
    bill.reviewOnlyItems?.length ||
    [
      bill.discount,
      bill.tip,
      bill.serviceCharge,
      bill.rounding,
      visual.discount,
      visual.tip,
      visual.service_charge,
      visual.rounding,
    ].some(Number) ||
    /\b(?:refund|reversal|void|deposit|unpaid|partial|discount|change)\b/i.test(
      raw,
    ) ||
    typeof visual.total !== "number" ||
    visual.total <= 0 ||
    (!!bill.total && Number(bill.total) !== visual.total)
  )
    return bill;
  const rows = raw
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
  const merchant =
    typeof visual.merchant_raw === "string" ? visual.merchant_raw.trim() : "";
  const heading =
    merchant.length >= 4 &&
    [rows[0], rows.slice(0, 2).join(" ")].some((x) => key(x) === key(merchant));
  if (
    !!bill.total &&
    bill.currency === "INR" &&
    /^(?:item(?: name)? (?:rate|price) qty amount)$/im.test(raw) &&
    bill.items.length === visual.line_items.length &&
    bill.items.every((x, i) => {
      const y = (visual.line_items as Record<string, unknown>[])[i];
      return (
        y &&
        key(x.description) === key(String(y.description)) &&
        Number(x.amount) === y.amount
      );
    })
  ) {
    const dates = [
      ...raw.matchAll(/\bBill Date\s*:? *(\d\d)[.\/-](\d\d)[.\/-](\d{4})\b/gi),
    ];
    const d = dates[0],
      iso = d && d[3] + "-" + d[2] + "-" + d[1];
    const confirmed =
      dates.length === 1 &&
      iso === visual.transaction_date &&
      Number.isFinite(Date.parse(iso)) &&
      new Date(iso).toISOString().slice(0, 10) === iso &&
      !receiptDateDisagreements(readReceiptOpticalEvidence(bill.receiptText))
        .length;
    return {
      ...bill,
      merchantName: heading ? merchant : bill.merchantName,
      billDate:
        !bill.billDate && confirmed
          ? new Date(iso).toISOString()
          : bill.billDate,
      requiresReview: true,
      confidence: Math.min(45, bill.confidence),
    };
  }
  const swiss =
    /^CHE-\d{3}\.\d{3}\.\d{3} MWST$/im.test(raw) &&
    /Tel\.? *\+41\b/i.test(raw) &&
    // The model may select the parenthesized euro equivalent. The
    // basket is still verifiable, while the settlement currency needs review.
    (visual.currency === "CHF" || visual.currency === "EUR" || visual.currency == null) &&
    bill.currency === "EUR";
  const italian =
    bill.currency === "EUR" &&
    visual.currency === "EUR" &&
    /documento\s+fiscale/i.test(raw);
  if (!swiss && !italian) return bill;
  const ends = rows.filter((x) => /^(?:totale|total) +\d+\.\d\d$/i.test(x));
  if (ends.length !== 1 || Number(ends[0].split(/ +/)[1]) !== visual.total)
    return bill;
  const end = rows.indexOf(ends[0]);
  if (italian && rows.slice(end + 1).some((x) => /\d/.test(x))) return bill;
  const start = rows.findIndex((x) =>
    swiss ? /^Tisch +\d+$/i.test(x) : /^\d\d\/\d\d\/\d{4} +\d\d:\d\d$/.test(x),
  );
  if (
    start < 0 ||
    start >= end ||
    rows.slice(0, start).some((x) => /\d+[.,]\d\d\b/.test(x))
  )
    return bill;
  const table = rows.slice(start + 1, end);
  if (
    swiss &&
    /^[a-z]{2,12}$/i.test(table.at(-1) ?? "") &&
    table.length === visual.line_items.length + 1
  )
    table.pop();
  if (table.length !== visual.line_items.length) return bill;
  const items: Bill["items"] = [];
  for (const [i, row] of table.entries()) {
    const m = /^(?:(\d{1,2}) +(?:× +)?)?(.+?) +(\d+\.\d\d)$/.exec(row),
      v = visual.line_items[i];
    if (
      !m ||
      !v ||
      typeof v.description !== "string" ||
      v.participant_allocations?.length ||
      Number(m[3]) !== v.amount ||
      !v.amount ||
      /\b(?:subtotal|tax|vat|tip|change|cash|card|paid|total)\b/i.test(m[2])
    )
      return bill;
    const printed = m[2].replace(/\b0(?=[a-z]{3})/gi, "O");
    const a = key(printed),
      b = key(v.description);
    // Keep the printed spelling if the second read dropped a doubled letter.
    if (
      !a ||
      (a !== b &&
        !(
          a.length >= 10 &&
          a.replace(/([a-z])\1/g, "$1") === b.replace(/([a-z])\1/g, "$1")
        ))
    )
      return bill;
    items.push({ description: printed, amount: m[3] });
  }
  if (
    items.reduce((s, i) => s + Math.round(Number(i.amount) * 100), 0) !==
    Math.round(visual.total * 100)
  )
    return bill;
  const result = {
    ...bill,
    items,
    merchantName: heading ? merchant : bill.merchantName,
    total: visual.total.toFixed(2),
    subtotal: visual.total.toFixed(2),
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, bill.confidence),
  };
  if (!swiss) return Number(bill.tax) || Number(visual.tax) ? bill : result;
  const recap =
    /^\d+(?:\.\d+)?% MwSt (\d+\.\d\d) (\d+\.\d\d) (\d+\.\d\d)$/im.exec(raw);
  if (
    !recap ||
    Number(recap[3]) !== visual.total ||
    Math.round(Number(recap[1]) * 100) + Math.round(Number(recap[2]) * 100) !==
      Math.round(Number(recap[3]) * 100) ||
    !/^\(€\d+\.\d\d\)$/m.test(raw)
  )
    return bill;
  return {
    ...result,
    localizedTotalNeedsReview: true,
    currencyWarning:
      "Check the currency. The receipt shows euros and Swiss tax details.",
    currencyMentions: ["EUR", "CHF"],
  };
}

// A basic register may print a tax department instead of product names.
// Preserve repeated charges and the printed department. Do not infer products.
// Require one visual entry per printed row, independent evidence for a damaged
// cent digit, and agreement on tax, tender and the full payable.
export function corroborateTaxDepartments(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  if (
    !h ||
    !p.total ||
    !p.billDate ||
    p.currency !== h.currency ||
    p.currencyWarning ||
    h.currencyWarning ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 90 ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length ||
    !Array.isArray(v.line_items) ||
    v.line_items.length < 3 ||
    v.line_items.length > 150 ||
    v.currency !== p.currency ||
    v.total !== Number(p.total) ||
    [
      p.tip,
      p.discount,
      p.serviceCharge,
      p.rounding,
      v.tip,
      v.discount,
      v.service_charge,
      v.rounding,
    ].some(Number)
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText)?.trim(),
    b = readLocalReceiptOcrText(h.receiptText)?.trim();
  if (
    !a ||
    !b ||
    a === b ||
    [a, b].some((t) =>
      /\b(?:refund|return|void|change|balance|tip|deposit|partial|discount)\b/i.test(
        t,
      ),
    )
  )
    return p;
  const footer =
    /^TAX(\d+) \$(\d+)[. ](\d\d)-?\nTOTAL \$(\d+\.\d\d)\nCASH \$\4$/im.exec(a);
  if (
    !footer ||
    Number(footer[4]) !== v.total ||
    /\d+\.\d\d/.test(a.slice(footer.index + footer[0].length))
  )
    return p;
  const tax = footer[2] + "." + footer[3],
    last = v.line_items.at(-1);
  if (
    !last ||
    key(String(last.description)) !== "tax" + footer[1] ||
    last.amount !== Number(tax) ||
    (v.tax != null && v.tax !== Number(tax)) ||
    (p.tax && Number(p.tax) !== Number(tax)) ||
    !b.includes("$" + tax) ||
    b.split("$" + footer[4]).length !== 3
  )
    return p;
  const head = a
    .slice(0, footer.index)
    .trim()
    .split("\n")
    .filter((t) => t.trim() !== "-");
  const start = head.findIndex((t) => /^TAXABLE T\d+ /i.test(t));
  if (
    start < 1 ||
    head.length - start !== v.line_items.length - 1 ||
    head.slice(0, start).some((t) => /\$\d/.test(t))
  )
    return p;
  const witness = b
    .split("\n")
    .filter((t) => /^TAXA[A-Z]+ T[\dI]+ \$/i.test(t));
  if (witness.length !== head.length - start) return p;
  const items: Bill["items"] = [];
  let sum = 0,
    damaged = 0;
  for (const [i, row] of head.slice(start).entries()) {
    const m = /^(TAXABLE T(\d+)) \$(\d+\.\d[\d%])(?: \d)?$/i.exec(row),
      candidate = v.line_items[i];
    if (
      !m ||
      m[2] !== footer[1] ||
      !candidate ||
      key(String(candidate.description)) !== key(m[1]) ||
      typeof candidate.amount !== "number" ||
      candidate.amount <= 0 ||
      candidate.participant_allocations?.length
    )
      return p;
    const amount = candidate.amount.toFixed(2);
    if (Number(amount) !== candidate.amount) return p;
    if (m[3] !== amount) {
      if (
        ++damaged > 1 ||
        m[3] !== amount.slice(0, -1) + "%" ||
        witness[i].split("$")[1]?.replace(/[- ]+$/, "") !== amount
      )
        return p;
    }
    sum += Math.round(candidate.amount * 100);
    items.push({ description: m[1], amount });
  }
  if (sum + Math.round(Number(tax) * 100) !== Math.round(Number(p.total) * 100))
    return p;
  return {
    ...p,
    items,
    subtotal: (sum / 100).toFixed(2),
    tax,
    deviceItemEvidence: h.receiptText,
    confidence: Math.min(40, p.confidence),
    requiresReview: true,
    itemAmountsNeedReview: true,
  };
}

// A single extended price sometimes fills both provider price fields.
// Drop the unsupported unit price only when the exact count, label and
// extended price appear together and all printed sums agree. Leave the
// original provider payload intact for audit.
export function reconcileRepeatedUnitPrices(
  p: Bill,
  v: Record<string, unknown>,
) {
  const items = v.line_items;
  if (
    !Array.isArray(items) ||
    !items.length ||
    items.length > 120 ||
    !p.total ||
    v.total !== Number(p.total) ||
    p.currencyWarning ||
    v.currency !== p.currency ||
    typeof v.subtotal !== "number" ||
    !(Number(v.confidence_score) >= 85) ||
    [v.discount, v.tip, v.rounding].some(Number) ||
    !items.some((i) => i?.quantity > 1 && i.unit_price === i.amount)
  )
    return v;
  const cents = (x: unknown) => Math.round(Number(x) * 100);
  if (
    items.some(
      (i) =>
        typeof i?.amount !== "number" ||
        i.amount <= 0 ||
        i.participant_allocations?.length,
    ) ||
    items.reduce((s, i) => s + cents(i.amount), 0) !== cents(v.subtotal) ||
    cents(v.subtotal) + cents(v.tax ?? 0) + cents(v.service_charge ?? 0) !==
      cents(v.total)
  )
    return v;
  const raw = readLocalReceiptOcrText(p.receiptText);
  if (!raw || /\b(?:refund|void|discount|partial|deposit)\b/i.test(raw))
    return v;
  const rows = raw.split(/\r?\n/).map((s) => s.trim());
  const single = (pattern: RegExp, value: unknown) => {
    const matches = rows.flatMap((s) => pattern.exec(s)?.slice(1) ?? []);
    return matches.length === 1 && cents(matches[0]) === cents(value);
  };
  if (
    !single(
      /^sub[ /-]?(?:total|tt[l1]) *:? *[$£€]?(\d+\.\d\d)$/i,
      v.subtotal,
    ) ||
    !single(/^(?:grand )?total(?: due)? *:? *[$£€]?(\d+\.\d\d)$/i, v.total) ||
    (v.service_charge &&
      !single(
        /^service(?: charge)? *:? *[$£€]?(\d+\.\d\d)$/i,
        v.service_charge,
      )) ||
    (v.tax && !single(/^tax *:? *[$£€]?(\d+\.\d\d)$/i, v.tax))
  )
    return v;
  let changed = false;
  const line_items = items.map((i) => {
    if (
      !Number.isSafeInteger(i.quantity) ||
      i.quantity <= 1 ||
      i.unit_price !== i.amount ||
      typeof i.description !== "string" ||
      !key(i.description)
    )
      return i;
    const matches = rows.filter((row) => {
      const m = /^(\d+) +(.+?) +[$£€]?(\d+\.\d\d)$/.exec(row);
      return (
        m &&
        Number(m[1]) === i.quantity &&
        key(m[2]) === key(i.description) &&
        Number(m[3]) === i.amount
      );
    });
    if (
      matches.length !== 1 ||
      items.filter(
        (j) => j.description === i.description && j.amount === i.amount,
      ).length !== 1
    )
      return i;
    changed = true;
    return { ...i, unit_price: null };
  });
  return changed ? { ...v, line_items } : v;
}
