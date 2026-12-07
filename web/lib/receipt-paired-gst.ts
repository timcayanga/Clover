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
    (visual.currency != null && !["RM", "MYR"].includes(String(visual.currency))) ||
    !bill.backupParser?.schemaValidated ||
    (bill.backupParser.confidence ?? 0) < 70 ||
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
    // A missing model currency is acceptable only with the printed RM
    // column above, Malaysian phone prefix and independent tax evidence.
    (visual.currency == null && !/\+60\d/.test(raw)) ||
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
  // For a less confident visual response, require the independent phone
  // transcript to repeat both the tax and the number of priced entries.
  // The existing checks still require exact subtotal, tax recap, rounding,
  // payable, labels and all but one decimal digit of the printed prices.
  const witnessedTax = witness.split("\n").some(line =>
    /^GST /i.test(line.trim()) && line.trim().endsWith(" " + tax)) &&
    witness.split("\n").filter(line => / \d+\.\d\d SR *$/i.test(line)).length === Number(count);
  if (visual.currency == null && !witnessedTax) return bill;
  if ((bill.backupParser.confidence ?? 0) < 90 && !witnessedTax) return bill;
  // Some readers omit a modifier with no separate price. Align a copy
  // only when both optical transcripts place it between the same products.
  const aligned = visual.line_items.slice();
  if (witnessedTax && aligned.length === Number(count) && rows.length === aligned.length + 1) {
    const label = (line: string) => key(line.replace(/^1 +/, "").replace(/ +\d+\.\d\d SR$/i, ""));
    const i = rows.findIndex(line => !/ \d+\.\d\d SR$/i.test(line));
    const text = rows[i] ?? "";
    if (i <= 0 || i >= rows.length - 1 || !/^\d{1,2} +[a-z][a-z -]{4,}$/i.test(text) ||
        /\b(?:cash|card|payment|discount|refund|void|tip|balance)\b/i.test(text)) return bill;
    const lines = witness.split("\n").map(s => s.trim()).filter(Boolean);
    const matches = lines.filter((line, j) => j > 0 && j + 1 < lines.length &&
      (key(line) === key(text) || key(line) === key(text.slice(0,-1))) &&
      label(lines[j-1]) === label(rows[i-1]) && label(lines[j+1]) === label(rows[i+1]));
    if (matches.length !== 1) return bill;
    aligned.splice(i, 0, { description: text, quantity: Number(text.split(" ")[0]) });
  }
  if (rows.length !== aligned.length) return bill;
  const items: Bill["items"] = [];
  let correction: string | null = null;
  // A low document score can reflect an unpriced modifier. Accept only a
  // unique cents repair that can be derived independently from the printed
  // subtotal. Keep every existing tax, phone, item and review check.
  const weakDocument = (bill.backupParser.confidence ?? 0) < 80;
  const printedPrices = rows.flatMap(row => {
    const match = / (\d+\.\d\d) SR$/i.exec(row);
    return match ? [match[1]] : [];
  });
  if (weakDocument) {
    if (!witnessedTax || printedPrices.length !== Number(count) || !visual.currency) return bill;
    const delta = cents(subtotal) - printedPrices.reduce((sum, value) => sum + cents(value), 0);
    const repairs = printedPrices.filter(value => {
      const corrected = ((cents(value) + delta) / 100).toFixed(2);
      return Number(corrected) > 0 && corrected.split(".")[0] === value.split(".")[0] &&
        [...value].filter((digit, i) => digit !== corrected[i]).length === 1;
    });
    if (repairs.length !== 1) return bill;
  }
  let disputedWhole = false;
  for (const [index, row] of rows.entries()) {
    const candidate = aligned[index];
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
    let amount = price.toFixed(2);
    if (amount !== priced[2]) {
      const differsByOne = (a: string, b: string) =>
        a.length === b.length && [...a].filter((c, i) => c !== b[i]).length === 1;
      if (!differsByOne(amount, priced[2]) ||
          (candidate.confidence_score ?? 0) < (witnessedTax ? 80 : 90)) return bill;
      if (amount.split(".")[0] !== priced[2].split(".")[0]) {
        // A provider can misread a whole digit. Keep the printed extension
        // only if the phone agrees on the same unique product and whole part.
        // A separate cents disagreement cannot offset a whole-unit difference.
        if (disputedWhole || quantity !== 1 || !witnessedTax) return bill;
        const matches = witness.split("\n").flatMap(line => {
          const m = /^(?:1 +)?(.+?) +(\d+\.\d\d) SR$/i.exec(line.trim());
          return m && key(m[1]) === key(printed.replace(/^1 +/, "")) ? [m[2]] : [];
        });
        if (matches.length !== 1 || matches[0].split(".")[0] !== priced[2].split(".")[0] ||
            (matches[0] !== priced[2] && !differsByOne(matches[0], priced[2]))) return bill;
        disputedWhole = true;
        amount = priced[2];
      } else {
        if (correction) return bill;
        correction = "One item price differs between reads. Check it against the printed subtotal.";
      }
    }
    items.push({ description: printed, quantity, amount });
  }
  if (
    (weakDocument && (!correction || disputedWhole)) ||
    items.length !== Number(count) ||
    !items.length ||
    items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(subtotal)
  )
    return bill;
  // Two damaged storefront readings can support the visual spelling when
  // one omits a letter and the other substitutes that same letter. Require
  // the other word verbatim on the phone and within one glyph on paper.
  const name = typeof visual.merchant_raw === "string" ? visual.merchant_raw.trim() : "";
  const [brand, suffix] = name.toLowerCase().split(" ");
  const [left, tail] = raw.split("\n")[0].trim().toLowerCase().split(" ");
  const [right, end] = witness.split("\n")[0].trim().toLowerCase().split(" ");
  const heading = /^[a-z]{6,25} [a-z]{3,25}$/i.test(name) &&
    key(bill.merchantName ?? "") === left + tail && key(phone.merchantName ?? "") === right + end &&
    end === suffix && tail?.length === suffix.length &&
    [...suffix].filter((c,i)=>tail[i]!==c).length<=1 && left.length===brand.length &&
    [...brand].some((c,i)=>left[i]!==c && brand.slice(0,i)+brand.slice(i+1)===right &&
      left.slice(0,i)+left.slice(i+1)===right);
  return {
    ...bill,
    merchantName: heading ? name : bill.merchantName,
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
      reason: disputedWhole ? "Item prices differ between reads. Check the suggested amounts against the receipt." : correction ?? "Item count, tax summary and rounded total agree.",
    },
  };
}

// A register may put an EAN above each product. Verify the check digit,
// the ordered codes in both reads, cash less change and the inclusive tax
// recap. Keep invoice numbers outside the basket.
function validEan(code: string) {
  return (
    /^\d{13}$/.test(code) &&
    !/^(\d)\1+$/.test(code) &&
    [...code].reduce(
      (sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1),
      0,
    ) %
      10 ===
      0
  );
}
export function pairedBarcodeSale(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    h === p ||
    p.currency !== "MYR" ||
    (h.currency !== p.currency && h.currencySource !== "user_default") ||
    !p.total ||
    p.subtotal !== p.total ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    !p.merchantName ||
    (h.total && h.total !== p.total) ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        [x.tip, x.discount, x.rounding, x.serviceCharge].some(Number),
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText)?.trim(),
    b = readLocalReceiptOcrText(h.receiptText)?.trim();
  if (
    !a ||
    !b ||
    a === b ||
    [p, h].some(
      (x) =>
        hasConflictingReceiptTotalReading(
          readReceiptOpticalEvidence(x.receiptText),
        ) ||
        receiptDateDisagreements(readReceiptOpticalEvidence(x.receiptText))
          .length > 0,
    ) ||
    [a, b].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        /\b(?:void|refund|discount|partial|unpaid|credit|tip|deposit|reversal|balance|USD|SGD|EUR)\b/i.test(
          t,
        ) ||
        t.match(/^CASH /gim)?.length !== 1 ||
        t.match(/^CHANGE/gim)?.length !== 1,
    )
  )
    return null;
  const recap =
    /^SUBTOTAL (\d+\.\d\d)\nTOTAL\(INCL GST\) \1\nCASH (\d+\.\d\d)\nCHANGE\.? DUE (\d+\.\d\d)\nITE[MN]S PURCHASED: (\d+)\nGST [^\n]*\(RM\)[^\n]*\n(\d+(?:\.\d+)?)% (\d+\.\d\d) (\d+\.\d\d)$/im.exec(
      a,
    );
  if (!recap) return null;
  const [, total, cash, change, count, rate, base, tax] = recap;
  if (
    total !== p.total ||
    cents(cash) - cents(change) !== cents(total) ||
    cents(base) + cents(tax) !== cents(total) ||
    Math.round((cents(base) * Number(rate)) / 100) !== cents(tax) ||
    !b.includes("CASH " + cash + "\n") ||
    !b.replace("CHANGE.", "CHANGE").includes("CHANGE DUE " + change + "\n") ||
    !b.includes(base + " " + tax) ||
    b.match(/^ITE[MN]S PURCHASED: (\d+)$/im)?.[1] !== count ||
    /\d+\.\d\d/.test(a.slice(recap.index + recap[0].length))
  )
    return null;
  const parts = a.slice(0, recap.index).split(/^RM\s*$/m);
  if (
    parts.length !== 2 ||
    /\d+\.\d\d/.test(parts[0]) ||
    !parts[0].split("\n").includes(p.merchantName)
  )
    return null;
  const rows = parts[1].trim().split("\n");
  const codes = [...b.matchAll(/^[IJ]TE[MH] # (\d{13})\n([^\n]+)/gim)];
  if (
    rows.length !== 2 * Number(count) ||
    codes.length !== Number(count) ||
    !codes.length ||
    codes.length > 80
  )
    return null;
  const items: Bill["items"] = [];
  for (const [i, other] of codes.entries()) {
    const code = /^[IJ]TE[MH] # (\d{13})$/i.exec(rows[2 * i])?.[1];
    const product = /^(.+?) (\d+\.\d\d)S?$/.exec(rows[2 * i + 1]);
    if (
      !code ||
      !validEan(code) ||
      code !== other[1] ||
      !product ||
      !cents(product[2])
    )
      return null;
    if (
      / [2-9]\d*$/.test(product[1]) ||
      /\b(?:fee|charge|subtotal|total|tax|cash)\b/i.test(product[1])
    )
      return null;
    const label = product[1].replace(/ 1$/, "");
    const alt = /^(.+?)(?: (\d+\.\d\d)S? *\$?)?$/.exec(other[2]);
    if (
      !alt ||
      (alt[2] && alt[2] !== product[2]) ||
      !/[a-z]/i.test(label) ||
      /\d+\.\d\d/.test(label)
    )
      return null;
    const left = key(label),
      right = key(alt[1].replace(/ 1$/, ""));
    if (
      left !== right &&
      (left.length < 8 ||
        left.length !== right.length ||
        [...left].filter((c, j) => c !== right[j]).length !== 1 ||
        left.replace(/\D/g, "") !== right.replace(/\D/g, ""))
    )
      return null;
    items.push({
      description: "ITEM # " + code + " · " + label,
      amount: product[2],
    });
  }
  if (items.reduce((sum, i) => sum + cents(i.amount!), 0) !== cents(total))
    return null;
  const brand = b.split("\n")[0];
  const supported =
    /^[A-Z]{5,25}$/.test(brand) &&
    a.startsWith(brand + " ") &&
    p.merchantName.startsWith(brand + " ") &&
    h.merchantName?.startsWith(brand + " ");
  return {
    ...p,
    merchantName: supported ? brand : p.merchantName,
    items,
    tax,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}
