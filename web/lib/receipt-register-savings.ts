import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
const cents = (n: unknown) => Math.round(Number(n) * 100);
const money = (n: number) => (n / 100).toFixed(2);
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const exact = (n: unknown) =>
  typeof n === "number" &&
  Number.isSafeInteger(cents(n)) &&
  n > 0 &&
  cents(n) / 100 === n;

// Warehouse registers put a coupon code and a reference to the purchased
// SKU on each negative line. Never treat either identifier as a price.
// Recover an editable table only when the provider confirms every gross
// price and both transcripts independently show the same settlement.
export function recoverRegisterSavings(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  if (
    !h ||
    !p.backupParser?.schemaValidated ||
    !Array.isArray(v.line_items) ||
    !v.line_items.length ||
    v.line_items.length > 120 ||
    !exact(v.total) ||
    !exact(v.tax) ||
    !exact(v.subtotal) ||
    !exact(v.discount) ||
    v.currency !== "USD" ||
    typeof v.merchant_raw !== "string" ||
    !p.billDate ||
    p.billDate.slice(0, 10) !== v.transaction_date ||
    h.billDate !== p.billDate
  )
    return p;
  if (
    [p, h].some(
      (x) =>
        x.currency !== "USD" ||
        x.currencyWarning ||
        x.currencyMentions.some((c) => c !== "USD") ||
        x.participants.length ||
        x.splitAllocations.length ||
        [x.serviceCharge, x.tip, x.rounding].some(Number),
    ) ||
    [v.service_charge, v.tip, v.rounding].some(Number)
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (!a || !b || a === b) return p;
  const total = cents(v.total),
    tax = cents(v.tax),
    subtotal = cents(v.subtotal),
    discount = cents(v.discount);
  if (subtotal + tax !== total) return p;
  for (const t of [a, b]) {
    if (
      classifyUnsettledPurchaseDocument(t) ||
      /\b(?:refund|return|void|unpaid|deposit|partial|balance|cash)\b|[€£₱]/i.test(
        t,
      ) ||
      !/^APPROVED - Purchase$/im.test(t)
    )
      return p;
    const paid = [...t.matchAll(/^AMOUNT: *\$(\d+\.\d\d)$/gim)],
      sums = [...t.matchAll(/^SUBTOTAL +(\d+\.\d\d)\nTAX +(\d+\.\d\d)$/gim)];
    if (
      paid.length !== 1 ||
      cents(paid[0][1]) !== total ||
      sums.length !== 1 ||
      cents(sums[0][1]) !== subtotal ||
      cents(sums[0][2]) !== tax
    )
      return p;
  }
  const brand = a
    .split("\n")
    .slice(0, 2)
    .join(" ")
    .replace(/\bEWHOLESALE\b/i, "WHOLESALE");
  if (
    !key(brand) ||
    key(brand) !== key(v.merchant_raw) ||
    !a.split("\n").includes("**** TOTAL " + money(total)) ||
    !a.includes("INSTANT SAVINGS $ " + money(discount))
  )
    return p;
  const sections = b.split(/^.{0,3}Member +\d+ *$/im);
  if (sections.length !== 2) return p;
  const rows = sections[1]
    .split(/^SUBTOTAL /im)[0]
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s && s !== "E");
  const items: Bill["items"] = [],
    parts: string[] = [];
  const codes = new Set<string>();
  let previous = "",
    gross = 0;
  for (const row of rows) {
    const credit = /^E +(\d{6,14}) +\/(\d{4,12}) +(\d+\.\d\d)-$/.exec(row);
    if (credit) {
      if (
        previous !== credit[2] ||
        codes.has(credit[1]) ||
        !a.includes(credit[1] + " /" + previous + " " + credit[3]) ||
        !cents(credit[3]) ||
        cents(credit[3]) > cents(items.at(-1)?.amount)
      )
        return p;
      codes.add(credit[1]);
      parts.push(credit[3]);
      previous = "";
      continue;
    }
    const m = /^(?:E +)?(\d{4,12}) +(.+?) +(\d+\.\d\d)(?: +[A-Z])?$/.exec(row);
    const line = v.line_items[items.length];
    if (
      !m ||
      !line ||
      typeof line.description !== "string" ||
      !exact(line.amount) ||
      cents(line.amount) !== cents(m[3]) ||
      (line.currency && line.currency !== p.currency) ||
      line.participant_allocations?.length
    )
      return p;
    const name = line.description.replace(/^\d{4,12} +/, "").trim();
    if (!name || key(name) !== key(m[2]) || !/[a-z]/i.test(name)) return p;
    previous = m[1];
    gross += cents(m[3]);
    items.push({ description: name, amount: m[3] });
  }
  if (
    items.length !== v.line_items.length ||
    gross - discount !== subtotal ||
    parts.reduce((s, n) => s + cents(n), 0) !== discount
  )
    return p;
  return {
    ...p,
    merchantName: v.merchant_raw,
    items,
    subtotal: money(subtotal),
    tax: money(tax),
    discount: money(discount),
    discountParts: parts,
    total: money(total),
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(p.confidence, 35),
  };
}

// Some warehouse tills print the negative sign before a tax marker.
// Parse the full register block, including deposits and repeated coupons.
// Require a second date reading and a settled card amount. A damaged total
// stays reviewable and cannot authorize an automatic group allocation.
export function settledWarehouse(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h?.billDate ||
    p.currencyWarning ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length ||
    [p.tip, p.serviceCharge, p.rounding].some(Number)
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    a === b ||
    !/(?:TPD|CPN)\//.test(a) ||
    // A terminal invoice number between card authorization and approval
    // identifies the payment. Keep every other invoice or unpaid marker.
    classifyUnsettledPurchaseDocument(
      a.replace(
        /(^AUTH \$: [^\n]+\n)Invoice Number: \d+\n(?=Purchase - [^\n]+(?:\n[^\n]+){0,4}\n\d+ APPROVED - THANK YOU[^\n]*\nAMOUNT: \$\d+\.\d\d$)/im,
        "$1",
      ),
    ) ||
    /\b(?:void|refund|unpaid|partial|return|cash|USD|EUR|GBP)\b|[£€]/i.test(
      a + "\n" + b,
    )
  )
    return null;
  if (
    !/\b(?:AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK|YT) +[ABCEGHJ-NPRSTVXY]\d[A-Z] +\d[A-Z]\d\b/i.test(
      a,
    ) ||
    [p, h].some(
      (x) =>
        x.currencyMentions.some((c) => c !== "CAD") ||
        (x.currency !== "CAD" && x.currencySource !== "user_default"),
    )
  )
    return null;
  const date = h.billDate.slice(0, 10).replace(/-/g, "/");
  if (
    !a.includes(date) ||
    !b.includes(date) ||
    (p.billDate && p.billDate !== h.billDate)
  )
    return null;
  const sections = a.split(/^.{0,4}M[ae]mber +\d+ *$/im);
  if (sections.length !== 2) return null;
  const head = sections[0].trim().split("\n");
  if (
    !/^[a-z][a-z &'’-]{2,40}$/i.test(head[0]) ||
    !/^E?WHOLESALE$/i.test(head[1]) ||
    !key(head[0]).startsWith(key(b.trim().split("\n")[0])) ||
    key(b.trim().split("\n")[0]).length < 4
  )
    return null;
  const pieces = sections[1].split(/^SUBTOTAL +/im);
  if (pieces.length !== 2) return null;
  const recap = /^(\d+\.\d\d)\nTAX +(\d+\.\d\d)\n *TOTAL +([\d/., ]+)$/im.exec(
    pieces[1],
  );
  const paid = [...pieces[1].matchAll(/^AMOUNT: *\$(\d+\.\d\d)$/gim)];
  if (
    !recap ||
    recap.index !== 0 ||
    paid.length !== 1 ||
    !/\bAPPROVED\b/i.test(pieces[1]) ||
    !/\b(?:mastercard|visa|debit)\b/i.test(pieces[1])
  )
    return null;
  const total = paid[0][1];
  if (
    cents(recap[1]) + cents(recap[2]) !== cents(total) ||
    !cents(total) ||
    /\b(?:declined|voided)\b/i.test(pieces[1]) ||
    (recap[3].trim() !== total &&
      !(/^\d+\/\d+\.\d{2,3}$/.test(recap[3].trim()) &&
        recap[3].trim().replace("/", "").slice(0, total.length) === total)) ||
    (p.total && p.total !== total) ||
    (h.total && h.total !== total) ||
    (p.tax && p.tax !== recap[2]) ||
    (p.subtotal && p.subtotal !== recap[1])
  )
    return null;
  const items: Bill["items"] = [],
    parts: string[] = [];
  let last = "",
    sum = 0,
    discount = 0;
  for (const raw of pieces[0].split("\n")) {
    const line = raw.trim();
    if (!line || /^(?:\*+Bttm of Baske\**|[A-Z])$/i.test(line)) continue;
    const credit =
      /^\d{4,12} *(?:TPD|CPN)\/(\d{4,12}) +(\d+\.\d\d)-[A-Z]?$/.exec(line);
    if (credit) {
      if (
        last !== credit[1] ||
        !cents(credit[2]) ||
        cents(credit[2]) > cents(items.at(-1)?.amount)
      )
        return null;
      parts.push(credit[2]);
      discount += cents(credit[2]);
      last = "";
      continue;
    }
    const product =
      /^(\d{4,12}) *([A-Z][A-Z0-9 *+&'".:/-]{1,64}) +(\d+\.\d\d) *[A-Z]?$/i.exec(
        line,
      );
    const fee =
      /^(ENVIRO FEE(?: [A-Z])?|DEPOSIT(?: [A-Z]{1,3})?) +(\d+\.\d\d) *[A-Z]?$/i.exec(
        line,
      );
    if (!product && !fee) return null;
    const amount = product?.[3] ?? fee![2];
    if (!cents(amount)) return null;
    last = product?.[1] ?? "";
    const description = (product?.[2] ?? fee![1]).replace(
      /(?<=[A-Z])0+(?=[A-Z])/g,
      (z) => "O".repeat(z.length),
    );
    items.push({ description, amount });
    sum += cents(amount);
  }
  if (
    !parts.length ||
    !items.length ||
    items.length > 120 ||
    sum - discount !== cents(recap[1])
  )
    return null;
  return {
    ...p,
    merchantName: head[0] + " Wholesale",
    currency: "CAD",
    currencySource: "receipt_location",
    billDate: h.billDate,
    items,
    total,
    subtotal: recap[1],
    tax: recap[2],
    discount: money(discount),
    discountParts: parts,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(35, p.confidence),
  };
}

// Last guard for incomplete baskets. When a large "price" is exactly a
// printed integer product code, do not publish it as money. Keep the source
// and the description for review. Never touch an already balanced basket.
export function reviewRegisterNumbers(p: Bill): Bill {
  if (
    !p.items.length ||
    p.items.length > 200 ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length
  )
    return p;
  const gross = p.items.reduce((s, i) => s + cents(i.amount), 0);
  const adjusted =
    gross +
    cents(p.tax) +
    cents(p.tip) +
    cents(p.serviceCharge) +
    cents(p.rounding) -
    Math.abs(cents(p.discount));
  if (p.total && [gross, adjusted].includes(cents(p.total))) return p;
  const t = readLocalReceiptOcrText(p.receiptText);
  if (!t) return p;
  const codes = new Set<string>();
  const metadata = new Set<number>();
  for (const raw of t.split(/\r?\n/)) {
    const row = raw.trim();
    const meta =
      /^(?:tb[l1] +[\d/]+ +chk|auth|authorization|appr\. code|gst reg) *[:#]? *[a-z]?(\d{3,12})(?:[a-z]| +gst +\d+)?$/i.exec(
        row,
      );
    if (meta) metadata.add(Number(meta[1]));
    for (const match of row.matchAll(/\b(\d{8,14})\b/g)) {
      const name = key(
        row
          .replace(match[0], "")
          .replace(/ +[a-z]? *\d+\.\d\d *[a-z]?$/i, "")
          .replace(/ +[A-Z]$/, ""),
      );
      if (name.length >= 3) codes.add(name + "|" + Number(match[1]));
    }
  }
  let changed = false;
  const items = p.items.flatMap((i) => {
    if (!i.amount) return [i];
    const label = i.description.trim(),
      amount = cents(i.amount);
    if (
      /^(?:tb[l1] +[\d/]+ +chk +\d+ +gst|auth|authorization|appr\. code|gst reg)$/i.test(
        label,
      ) &&
      (metadata.has(amount) || metadata.has(Number(i.amount)))
    ) {
      changed = true;
      return [];
    }
    if (
      p.total &&
      amount === cents(p.total) &&
      /^(?:(?:to stay|to go|dine in|take out) +tota[l1]|(?:visa|mastercard|amex) +#?[x*]{4,} *\d{4})$/i.test(
        label,
      )
    ) {
      changed = true;
      return [];
    }
    if (
      amount > 0 &&
      (!p.total || amount > cents(p.total)) &&
      codes.has(
        key(label.replace(/\b\d{8,14}\b/g, "").replace(/ +[A-Z]$/, "")) +
          "|" +
          amount,
      )
    ) {
      changed = true;
      return [{ ...i, amount: null, unitPrice: null }];
    }
    return [i];
  });
  if (!changed) return p;
  return {
    ...p,
    items,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(30, p.confidence),
  };
}
