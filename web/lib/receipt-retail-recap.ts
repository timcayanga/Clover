import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
const cents = (s: string) => Math.round(Number(s) * 100);
const key = (s: string) =>
  s
    .toLowerCase()
    .replace(/0/g, "o")
    .replace(/1/g, "i")
    .replace(/[^a-z0-9]/g, "");

// Recover a clipped total only from an explicit matching tender. The visual
// reader supplies candidate rows, never an inferred balancing adjustment.
export function retailTender(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  if (
    !h ||
    p.total ||
    h.total ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 85 ||
    !Array.isArray(v.line_items) ||
    !v.line_items.length ||
    v.line_items.length > 120 ||
    typeof v.total !== "number" ||
    v.total <= 0 ||
    v.currency !== p.currency ||
    h.currency !== p.currency ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        [x.discount, x.tip, x.serviceCharge, x.rounding].some(Number),
    ) ||
    [v.discount, v.tip, v.service_charge, v.rounding].some(Number)
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText)?.trim(),
    b = readLocalReceiptOcrText(h.receiptText)?.trim();
  if (
    !a ||
    !b ||
    a === b ||
    [a, b].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        /\b(?:refund|return|void|partial|discount|deposit|tip|balance|reversal)\b/i.test(
          t,
        ),
    )
  )
    return p;
  const total = v.total.toFixed(2);
  if (Number(total) !== v.total) return p;
  const review = {
    ...p,
    total,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
  const item = v.line_items[0];
  if (v.line_items.length === 1) {
    if (
      !item ||
      typeof item.description !== "string" ||
      !key(item.description) ||
      item.amount !== v.total ||
      item.participant_allocations?.length ||
      Number(v.tax) ||
      Number(p.tax) ||
      v.subtotal !== v.total ||
      !p.merchantName ||
      !p.billDate ||
      !b.includes("\nTOTAL\n" + total + "\nVISA TEND\n") ||
      !/^CHANGE DUE 0\.00\n# ITEMS SOLD 1$/im.test(b) ||
      b.match(/^TOTAL$/gim)?.length !== 1
    )
      return p;
    const code = /^(\d{10,14}[A-Z]?) (\d+\.\d\d) N\n([^\n]+)\nSUBTOTAL$/im.exec(
      a,
    );
    if (
      !code ||
      code[2] !== total ||
      !key(code[3]).startsWith(key(item.description)) ||
      !b
        .split("\n")
        .some((row) => key(row) === key(item.description + " " + code[1]))
    )
      return p;
    return {
      ...review,
      subtotal: total,
      items: [{ description: item.description, amount: total }],
    };
  }
  // A repeated card amount and the register's tax recap can disambiguate
  // a damaged headline. Check the independent percentage and row count.
  const recap =
    /^([A-Z]) (\d+\.\d+) *% TAX RATE (\d+\.\d\d)\nTOTAL *TAX \3\nTOTAL NUMBER OF *ITEM SOLD[^\d\n]*(\d+)$/im.exec(
      a,
    );
  if (
    !recap ||
    Number(recap[3]) !== v.tax ||
    Number(recap[4]) < 2 ||
    v.subtotal == null
  )
    return p;
  const tax = recap[3],
    sub = Number(v.subtotal).toFixed(2);
  if (
    cents(sub) + cents(tax) !== cents(total) ||
    Math.round((cents(sub) * Number(recap[2])) / 100) !== cents(tax)
  )
    return p;
  for (const t of [a, b]) {
    if (
      t.match(/^AMOUNT \$/gim)?.length !== 1 ||
      !t.includes("\nAMOUNT $" + total + "\n") ||
      !t
        .split("\n")
        .some(
          (line) =>
            /^(?:Visa|Mastercard) /i.test(line) && line.endsWith(" " + total),
        ) ||
      !/^CHANGE [0O]\.00$/im.test(t) ||
      !t.includes("\nSUBTOTAL " + sub + "\n") ||
      !t
        .replace(/,/g, ".")
        .split("\n")
        .some((line) => /^TOTAL *TAX /i.test(line) && line.endsWith(" " + tax))
    )
      return p;
  }
  if ([a, b].some((t) => /^TOTAL +\$?\d+[.,]\d\d$/im.test(t))) return p;
  const candidates = v.line_items.filter((i) => i && i.amount != null);
  if (
    candidates.length !== Number(recap[4]) ||
    v.line_items.some(
      (i) =>
        !i ||
        i.participant_allocations?.length ||
        (i.amount == null && !/\bmember\b/i.test(String(i.description))),
    )
  )
    return p;
  const rows = (t: string) =>
    t.split("\nSUBTOTAL ")[0].split("\n").slice(-candidates.length);
  const left = rows(a),
    right = rows(b);
  const items: Bill["items"] = [];
  for (const [i, c] of candidates.entries()) {
    const parse = (s: string) =>
      /^(\d{5,12}) *(.+?) (\d+\.\d\d) ([A-Z])$/.exec(
        s?.replace(/,/g, ".") ?? "",
      );
    const x = parse(left[i]),
      y = parse(right[i]);
    if (
      !x ||
      !y ||
      x[3] !== y[3] ||
      x[4] !== recap[1] ||
      y[4] !== recap[1] ||
      Number(x[3]) !== c.amount ||
      !cents(x[3]) ||
      key(x[2]) !== key(y[2]) ||
      !/[a-z]/i.test(x[2])
    )
      return p;
    const label =
      /[a-z]0[a-z]/i.test(x[2]) && !/[a-z]0[a-z]/i.test(y[2]) ? y[2] : x[2];
    items.push({ description: label, amount: x[3] });
  }
  if (items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(sub)) return p;
  // Logos can be split across two rows. Require a complete first word
  // in one read, a matching suffix in the other and the same second row.
  const [first, second] = a.split("\n"),
    [other, repeat] = b.split("\n");
  const name = typeof v.merchant_raw === "string" ? v.merchant_raw.trim() : "";
  const words = name.split(/ +/);
  const heading =
    words.length === 2 &&
    first.length >= 4 &&
    other === words[0] &&
    other.endsWith(first) &&
    second === repeat &&
    words[1].length >= 6 &&
    (second === words[1] || second.slice(1) === words[1]) &&
    p.merchantName === second;
  // Date order is supported by a US state and ZIP in the shop address.
  // Require the same register timestamp in both reads and the visual date.
  const stamp = /^(\d\d)\/(\d\d)\/(\d{4}) (\d\d:\d\d)\b/m.exec(a);
  const iso = stamp && stamp[3] + "-" + stamp[1] + "-" + stamp[2];
  const us =
    /, (?:AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY) \d{5}\b/.test(
      b.split("\n").slice(0, 8).join("\n"),
    );
  const dated =
    us &&
    p.currency === "USD" &&
    stamp &&
    iso &&
    iso === v.transaction_date &&
    b.includes("\n" + stamp[0] + " ") &&
    Number.isFinite(Date.parse(iso)) &&
    new Date(iso).toISOString().slice(0, 10) === iso &&
    [a, b].every((t) =>
      [...t.matchAll(/\b\d\d\/\d\d\/\d{4}\b/g)].every(
        (m) => m[0] === stamp[0].slice(0, 10),
      ),
    );
  return {
    ...review,
    subtotal: sub,
    tax,
    items,
    merchantName: heading ? name : p.merchantName,
    billDate: !p.billDate && dated ? iso + "T00:00:00.000Z" : p.billDate,
  };
}
