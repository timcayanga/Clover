import { receiptEditDistance } from "./receipt-paired-header";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { readLocalReceiptOcrText, readReceiptOpticalEvidence } from "./local-receipt-ocr-envelope";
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

function linesIncludeTotal(text: string, total: string) {
  return text.split(/\s+/).includes(total);
}

// Long register tapes can have a slanted price column. Match the ordered
// extensions independently of the OCR line breaks. Never solve an unknown
// amount by subtracting other items from the total.
export function recoverRegisterColumn(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  if (
    !h ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 80 ||
    !Array.isArray(v.line_items) ||
    v.line_items.length < 5 ||
    v.line_items.length > 160 ||
    !exact(v.total) ||
    !exact(v.subtotal) ||
    !(v.tax === 0 || exact(v.tax)) ||
    v.currency !== "USD" ||
    [v.discount, v.tip, v.rounding, v.service_charge].some(Number) ||
    [p, h].some(
      (x) =>
        x.currency !== "USD" ||
        x.currencyWarning ||
        [x.tip, x.discount, x.rounding, x.serviceCharge].some(Number) ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        (x.total && cents(x.total) !== cents(v.total)),
    )
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    a === b ||
    classifyUnsettledPurchaseDocument(a) ||
    classifyUnsettledPurchaseDocument(b) ||
    /\b(?:discount|refund|coupon|void|return|deposit)\b/i.test(a)
  )
    return p;
  if (
    p.items.length &&
    p.items.every((i) => exact(Number(i.amount))) &&
    p.items.reduce((s, i) => s + cents(i.amount), 0) === cents(v.subtotal) &&
    cents(p.tax) === cents(v.tax) &&
    cents(p.total) === cents(v.total)
  )
    return p;
  const parts = a.split(/^SUBTOTAL +(\d+\.\d\d) *$/im);
  if (parts.length !== 3 || cents(parts[1]) !== cents(v.subtotal)) return p;
  const [body, , footer] = parts;
  const total = [...footer.matchAll(/^TOTAL +(\d+\.\d\d) *$/gim)];
  const taxes = [
    ...footer.matchAll(
      /^(?:TOTAL )?TAX +(?:(?:\d+ +)?\d+\.\d+ *% +)?(\d*\.\d\d) *$/gim,
    ),
  ];
  if (
    total.length !== 1 ||
    cents(total[0][1]) !== cents(v.total) ||
    !taxes.length ||
    taxes.reduce((s, m) => s + cents(m[1]), 0) !== cents(v.tax) ||
    cents(v.subtotal) + cents(v.tax) !== cents(v.total)
  )
    return p;
  const visual = v.line_items;
  if (
    visual.some(
      (i) =>
        !i ||
        typeof i.description !== "string" ||
        !key(i.description) ||
        !exact(i.amount) ||
        i.participant_allocations?.length,
    )
  )
    return p;
  type Entry = { amount: number; code?: string };
  let prices: Entry[] = [];
  const foodStamps = /\bFS$/im.test(body);
  if (foodStamps) {
    if (
      !linesIncludeTotal(b, total[0][1]) ||
      (body.match(/\b\d{9,13}\b/g) ?? []).length !== visual.length
    )
      return p;
    prices = Array.from(
      body.matchAll(/(?:^|[ \n])(\d*\.\d\d)\s+FS *$/gim),
      (m) => ({ amount: cents(m[1]) }),
    );
    if (prices.length !== visual.length) return p;
  } else {
    // Mixed tax flags. Require the phone to repeat every extension in order,
    // including a coded product omitted by the visual reader.
    const tender = /^CASH TEND +(\d+\.\d\d)\nCHANGE DUE +(\d+\.\d\d)$/im.exec(
      footer,
    );
    if (!tender || cents(tender[1]) - cents(tender[2]) !== cents(v.total))
      return p;
    for (const line of body.split("\n")) {
      const m = /(?:^| )(\d+\.\d\d)(?: +[RXY])? *$/.exec(line);
      if (!m) continue;
      const code = /^(\d{8,14}) +\d{10,14} +[A-Z] +/.exec(line)?.[1];
      prices.push({ amount: cents(m[1]), code });
    }
    if (
      prices.length !== visual.length + 1 ||
      prices.filter((i) => i.code).length !== 1
    )
      return p;
    if (
      !b.split(/\s+/).includes(prices.find((x) => x.code)!.code!) ||
      !b.includes(parts[1]) ||
      !b.includes(tender[1]) ||
      !b.includes(tender[2])
    )
      return p;
    const stream = Array.from(
      b
        .split(/^SUBTOTAL /im)[0]
        .matchAll(/(?:^| )(\d+\.\d\d)(?: +[RXY])? *$/gm),
      (m) => cents(m[1]),
    );
    if (
      !stream.some((_, i) => prices.every((x, j) => x.amount === stream[i + j]))
    )
      return p;
  }
  if (
    prices.some((x) => x.amount <= 0) ||
    prices.reduce((s, x) => s + x.amount, 0) !== cents(v.subtotal)
  )
    return p;
  // Product names and price columns drift vertically on long tapes.
  // Require one optical label per extension and ordered agreement at
  // neighboring positions before preferring a complete printed label.
  const labels = foodStamps
    ? body
        .split("\n")
        .map((line) =>
          line
            .replace(/\b\d{9,13}\b.*$/, "")
            .replace(/(?:^| )\d*\.\d\d(?: +FS)? *$/i, "")
            .replace(/^FS$/i, "")
            .trim(),
        )
        .filter((line) => /[A-Za-z]/.test(line))
        .slice(-prices.length)
    : [];
  const similar = (a: string, b: string) => {
    const grams = (s: string) =>
      Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2));
    const x = grams(key(a)),
      y = grams(key(b));
    return (
      x.length > 0 &&
      y.length > 0 &&
      x.filter((g) => y.includes(g)).length >=
        Math.max(x.length, y.length) * 0.45
    );
  };
  const ordered =
    labels.length === visual.length &&
    labels.filter((s, i) => similar(s, visual[i].description)).length >=
      labels.length * 0.85;
  const items: Bill["items"] = [];
  let changed = 0,
    index = 0,
    matched = 0;
  const words = key(body),
    phoneWords = key(b);
  for (const { amount, code } of prices) {
    if (code) {
      items.push({ description: code, quantity: 1, amount: money(amount) });
      continue;
    }
    const row = visual[index++];
    if (
      !row ||
      (row.quantity != null &&
        (!Number.isFinite(row.quantity) || row.quantity <= 0))
    )
      return p;
    if (words.includes(key(row.description))) matched++;
    if (amount !== cents(row.amount)) {
      const left = money(amount),
        right = money(cents(row.amount));
      if (
        !foodStamps ||
        ++changed > 1 ||
        left.length !== right.length ||
        [...left].filter((c, i) => c !== right[i]).length !== 1 ||
        Number(row.quantity ?? 1) !== 1
      )
        return p;
    }
    let description = row.description;
    if (ordered) {
      const i = index - 1;
      const label = labels[i].replace(/\\/g, "/").replace(/\b0(?=[A-Z])/g, "O");
      const anchored =
        labels.length >= 8 &&
        i > 0 &&
        i + 1 < labels.length &&
        similar(labels[i - 1], visual[i - 1].description) &&
        similar(labels[i + 1], visual[i + 1].description);
      if (
        (similar(label, description) || anchored) &&
        label.length <= 80 &&
        !/\d{5}|\b(?:tax|subtotal|cash|total)\b/i.test(label)
      ) {
        description =
          key(label).replace(/0/g, "o") ===
            key(description).replace(/0/g, "o") && label.includes("0")
            ? description
            : label;
      }
    } else if (!foodStamps) {
      const matches = body
        .split("\n")
        .filter((line) => line.includes(money(amount)))
        .map((line) => /^([A-Z][A-Z /-]+) +\d{10,14}\b/.exec(line)?.[1]?.trim())
        .filter(
          (label): label is string =>
            !!label &&
            phoneWords.includes(key(label)) &&
            Math.abs(key(label).length - key(description).length) <= 2 &&
            key(label).slice(0, 2) === key(description).slice(0, 2),
        );
      if (matches.length === 1) description = matches[0];
    }
    items.push({
      description,
      quantity: row.quantity ?? 1,
      amount: money(amount),
    });
  }
  if (index !== visual.length || matched < visual.length * 0.55) return p;
  const date = typeof v.transaction_date === "string" ? v.transaction_date : "";
  const us = /^(\d{4})-(\d\d)-(\d\d)$/.exec(date);
  const stamp = us && us[2] + "/" + us[3] + "/" + us[1].slice(2);
  const supported =
    stamp &&
    a.includes(stamp) &&
    b.includes(stamp) &&
    (!h.billDate || h.billDate.slice(0, 10) === date) &&
    new Date(date + "T00:00:00Z").toJSON()?.startsWith(date);
  return {
    ...p,
    items,
    billDate: p.billDate ?? (supported ? date + "T00:00:00.000Z" : null),
    subtotal: parts[1],
    tax: cents(v.tax) ? money(cents(v.tax)) : null,
    total: total[0][1],
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(30, p.confidence),
  };
}

// A cropped register total may lose a leading digit in one reading and
// its decimal in another. Never reconstruct from arithmetic alone. Require
// the full decimal in the optical alternatives, the same digits on the
// phone when visible and two matching ordered price columns including reversals.
export function recoverClippedRegister(
  p: Bill,
  raw: string,
  phone?: string,
): Bill {
  if (
    p.total ||
    p.participants.length ||
    p.splitAllocations.length ||
    !phone ||
    phone === raw ||
    p.currencyWarning ||
    [p.tip, p.serviceCharge, p.rounding].some(Number)
  )
    return p;
  const a = readLocalReceiptOcrText(raw),
    b = readLocalReceiptOcrText(phone);
  if (
    !a ||
    !b ||
    a === b ||
    !/^tota[il] +\d+\.\d\d\s*$/im.test(a) ||
    [a, b].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        /\b(?:refund|void|cash|tender|change|deposit|balance)\b/i.test(t),
    )
  )
    return p;
  function read(source: string) {
    const boxes = readReceiptOpticalEvidence(source);
    const mid = (x: (typeof boxes)[number]) => (x.box[1] + x.box[3]) / 2;
    const column = boxes
      .filter(
        (x) =>
          x.box[0] > 0.61 && /^\d+(?:\.\d\d)?(?: *-? *[AEFNT])?$/.test(x.text),
      )
      .sort((x, y) => mid(x) - mid(y));
    if (column.length < 7) return;
    const rows = column.map((x, i) => {
      const radius = Math.min(
        0.014,
        (mid(x) - (i ? mid(column[i - 1]) : 0)) * 0.48,
        ((column[i + 1] ? mid(column[i + 1]) : 1) - mid(x)) * 0.48,
      );
      const label = boxes
        .filter(
          (y) =>
            y.box[2] < x.box[0] &&
            Math.abs(mid(y) - mid(x)) < radius &&
            !/^[AEFNT]$/.test(y.text),
        )
        .sort((s, t) => s.box[0] - t.box[0])
        .map((y) => y.text)
        .join(" ");
      return {
        label,
        box: x,
        price: x.text.replace(/ *([AEFNT])$/, "").trim(),
      };
    });
    // Some phone crops end immediately after tax. Accept a missing
    // witness only at this exact boundary, never over a conflicting total.
    const clipped =
      source === phone &&
      /^tax$/i.test(rows[rows.length - 1].label) &&
      /(?:^|\n)tax +\d+\.\d\d\s*$/i.test(b ?? "");
    const total = clipped ? undefined : rows.pop();
    const [sub, tax] = rows.splice(-2);
    if (
      !/^s[a-z]{1,3}btotal$/i.test(sub.label) ||
      !/^tax$/i.test(tax.label) ||
      ![sub, tax].every((x) => /^\d+\.\d\d$/.test(x.price))
    )
      return;
    return { rows, sub, tax, total };
  }
  const l = read(raw),
    r = read(phone);
  if (
    !l ||
    !r ||
    l.rows.length !== r.rows.length ||
    l.sub.price !== r.sub.price ||
    l.tax.price !== r.tax.price ||
    l.rows.length < 5 ||
    !l.total ||
    !/^tota[il]$/i.test(l.total.label) ||
    (p.tax && cents(p.tax) !== cents(l.tax.price)) ||
    (p.subtotal && cents(p.subtotal) !== cents(l.sub.price))
  )
    return p;
  const total = money(cents(l.sub.price) + cents(l.tax.price));
  if (
    (r.total && r.total.price.replace(".", "") !== total.replace(".", "")) ||
    !total.endsWith(l.total.price) ||
    !l.total.box.alternatives?.some(
      (x) => x.text === total && (x.confidence ?? 0) >= 0.9,
    )
  )
    return p;
  const items = [],
    parts: string[] = [];
  let sum = 0,
    discount = 0;
  for (const [j, row] of l.rows.entries()) {
    const other = r.rows[j];
    if (!/^\d+\.\d\d-?$/.test(row.price) || row.price !== other.price) return p;
    if (row.price.endsWith("-")) {
      if (![row, other].every((x) => /\d{5,} *\/ *\d{4,}/.test(x.label)))
        return p;
      const value = row.price.slice(0, -1);
      parts.push(value);
      discount += cents(value);
      continue;
    }
    const clean = (s: string) =>
      s
        .replace(/^[-:= ]+/, "")
        .replace(/^[EF] *=? +/i, "")
        .replace(/^[\d:)]{3,} +/, "")
        .replace(/^\*([^*]+)\*$/, "$1")
        .trim();
    let label = clean(row.label);
    const second = clean(other.label);
    if (
      ![label, second].every(
        (x) =>
          x.length <= 100 &&
          /[a-z]{2}/i.test(x) &&
          !/(?:subtotal|member|account|tax|total)/i.test(x),
      )
    )
      return p;
    const normalized = (s: string) =>
      key(s.normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
    if (receiptEditDistance(normalized(label), normalized(second)) > 2)
      return p;
    // A quantity and unit price are independent evidence. Remove the damaged
    // stock number between them and the description only if both copies
    // identify the same product and the extension is exact.
    const bulk =
      /^(\d{1,2}) *@ *(\d+\.\d\d) +[\d ]+[A-Z]?[\d ]+ +([a-z][a-z ]+)$/i;
    const m = bulk.exec(label),
      n = bulk.exec(second);
    if (
      m &&
      n &&
      m[1] === n[1] &&
      m[2] === n[2] &&
      m[3] === n[3] &&
      Number(m[1]) * cents(m[2]) === cents(row.price)
    ) {
      label = m[1] + " × " + m[3] + " @ " + m[2];
    } else if (label.replace(/(?<=[A-Z])0(?=[A-Z])/g, "O") === second) {
      label = second;
    }
    sum += cents(row.price);
    items.push({ description: label, amount: row.price });
  }
  if (
    sum - discount !== cents(l.sub.price) ||
    !parts.length ||
    (p.discount && cents(p.discount) !== discount)
  )
    return p;
  return {
    ...p,
    items,
    subtotal: l.sub.price,
    tax: l.tax.price,
    total,
    discount: money(discount),
    discountParts: parts,
    deviceItemEvidence: phone,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(30, p.confidence),
  };
}

// Some grocery tills print TAX and BAL together. Tare weights and PLU
// identifiers look like prices. Read the tagged extensions instead and
// independently verify each weighed extension before replacing a bad sum.
export function recoverWeightedBalance(
  p: Bill,
  raw: string,
  phone?: string,
): Bill {
  if (
    p.total ||
    p.currencyWarning ||
    p.participants.length ||
    p.splitAllocations.length ||
    [p.tip, p.serviceCharge, p.rounding].some(Number) ||
    !phone
  )
    return p;
  const a = readLocalReceiptOcrText(raw),
    b = readLocalReceiptOcrText(phone);
  if (!a || !b || a === b || !a.includes("TARE")) return p;
  function read(text: string, primary: boolean) {
    if (
      classifyUnsettledPurchaseDocument(text) ||
      /\b(refund|void|deposit|change|subtotal|tender|payment)\b/i.test(text)
    )
      return;
    const rows = text
      .trim()
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean);
    const end = /^\** *TAX +(\d*\.\d\d|\d{2}) +BAL +(\d+\.\d\d)$/i.exec(
      rows.pop() ?? "",
    );
    if (!end || (primary && !end[1].includes("."))) return;
    const tax = end[1].includes(".") ? cents(end[1]) : Number(end[1]);
    const items: Bill["items"] = [],
      parts: string[] = [],
      weights: string[] = [];
    let sum = 0,
      discount = 0,
      weight: number | undefined;
    for (const row of rows) {
      const scale =
        /^(\d+\.\d+) +[l1i]b +@ +(\d+\.\d\d) +\/[l1i]b +TARE *= *\.?\d+$/i.exec(
          row,
        );
      if (scale) {
        if (weight !== undefined) return;
        weights.push(scale[1] + "@" + scale[2]);
        weight = Math.round(Number(scale[1]) * cents(scale[2]) + 1e-8);
        continue;
      }
      if (/^ITEM *=? *\d{4,8}$/i.test(row)) continue;
      const coupon = /^\*?VC +.+? +off\b.* +(\d+\.\d\d)-$/i.exec(row);
      if (coupon && items.length && weight === undefined) {
        discount += cents(coupon[1]);
        parts.push(coupon[1]);
        continue;
      }
      const m = /^\*? *(.{2,80}?) +(\d+\.\d\d) +[A-Z]$/.exec(row);
      if (!m) {
        if (
          items.length ||
          weight !== undefined ||
          /\d+\.\d\d|\b(?:tax|bal|total)\b/i.test(row)
        )
          return;
        continue;
      }
      if (
        !/[a-z]{2}/i.test(m[1]) ||
        cents(m[2]) <= 0 ||
        (weight !== undefined && weight !== cents(m[2]))
      )
        return;
      items.push({ description: m[1], amount: m[2] });
      sum += cents(m[2]);
      weight = undefined;
    }
    if (
      weight !== undefined ||
      !weights.length ||
      !items.length ||
      sum - discount + tax !== cents(end[2])
    )
      return;
    return { items, parts, weights, sum, discount, tax, total: end[2] };
  }
  const l = read(a, true),
    r = read(b, false);
  if (
    !l ||
    !r ||
    l.total !== r.total ||
    l.tax !== r.tax ||
    l.parts.join() !== r.parts.join() ||
    l.weights.join() !== r.weights.join() ||
    l.items.length !== r.items.length ||
    (p.tax && cents(p.tax) !== l.tax) ||
    (p.discount && cents(p.discount) !== l.discount) ||
    l.items.some(
      (item, i) =>
        item.amount !== r.items[i].amount ||
        receiptEditDistance(
          key(item.description),
          key(r.items[i].description),
        ) > 1,
    )
  )
    return p;
  return {
    ...p,
    items: l.items,
    total: l.total,
    subtotal: money(l.sum - l.discount),
    tax: money(l.tax),
    discount: l.discount ? money(l.discount) : null,
    discountParts: l.parts,
    deviceItemEvidence: phone,
    confidence: Math.min(35, p.confidence),
    requiresReview: true,
    itemAmountsNeedReview: true,
  };
}

// On skewed register slips the right column can be one line below its
// heading throughout the recap. Require both complete price sequences,
// SKU-linked reversals and the independently balanced final amount.
export function recoverShiftedRegister(
  p: Bill,
  raw: string,
  phone?: string,
): Bill {
  if (
    !phone ||
    p.total ||
    p.currencyWarning ||
    p.participants.length ||
    p.splitAllocations.length ||
    [p.tip, p.serviceCharge, p.rounding].some(Number)
  )
    return p;
  const a = readLocalReceiptOcrText(raw),
    b = readLocalReceiptOcrText(phone);
  if (!a || !b || a === b) return p;
  function read(text: string) {
    if (
      classifyUnsettledPurchaseDocument(text) ||
      /\b(refund|void|cash|tender|change|deposit|balance)\b/i.test(text)
    )
      return;
    const recap =
      /^SUBTOTAL\s+TAX +(\d+\.\d\d)\s+\** *TOTAL +(\d+\.\d\d)\s+(\d+(?:\.\d\d)?)$/i;
    const pos = text.search(/^SUBTOTAL\s*$/im);
    if (pos < 0) return;
    const m = recap.exec(text.slice(pos).trim());
    if (!m) return;
    const items: { sku: string; description: string; amount: string }[] = [],
      credits: string[] = [];
    let sum = 0,
      discount = 0;
    const rows = text
      .slice(0, pos)
      .trim()
      .replace(
        /^(\d+\.\d\d *[A-Z]?)\r?\n(\d{3,12} +[A-Z][A-Z ]{2,40})$/gm,
        "$2 $1",
      )
      .split(/\r?\n/);
    for (const row of rows) {
      const price = /^(.+?) +(\d+\.\d\d)(-?) *[A-Z]?,?$/.exec(
        row.trim().replace(/^[EF] +/, ""),
      );
      if (!price) {
        if (
          /\d+\.\d\d|\b(?:total|subtotal|tax)\b/i.test(row) ||
          (items.length && !/^(?:[AEFIT]|\.+|\*{4}.*\*{4})$/.test(row.trim()))
        )
          return;
        continue;
      }
      if (!cents(price[2])) return;
      if (price[3]) {
        const id = /^(\d{5,}) *[V/] *(\d{3,})$/.exec(price[1]);
        if (
          !id ||
          items.at(-1)?.sku !== id[2] ||
          cents(price[2]) > cents(items.at(-1)!.amount)
        )
          return;
        credits.push(id[1] + "/" + id[2] + ":" + price[2]);
        discount += cents(price[2]);
        continue;
      }
      const product =
        /^(\d{3,12}) *(\D.*)$/.exec(price[1]) ??
        /^(\d{3,12}) +(.+)$/.exec(price[1]);
      if (!product || !/[a-z]{2}/i.test(product[2])) return;
      items.push({
        sku: product[1],
        description: product[2].trim().replace(/^\*+/, ""),
        amount: price[2],
      });
      sum += cents(price[2]);
    }
    if (!credits.length || sum - discount !== cents(m[1])) return;
    return { items, credits, discount, subtotal: m[1], tax: m[2], total: m[3] };
  }
  const l = read(a),
    r = read(b);
  if (
    !l ||
    !r ||
    l.items.length !== r.items.length ||
    l.credits.join() !== r.credits.join() ||
    l.subtotal !== r.subtotal ||
    l.tax !== r.tax ||
    !/^\d+\.\d\d$/.test(l.total) ||
    cents(l.subtotal) + cents(l.tax) !== cents(l.total) ||
    (p.tax && p.tax !== l.subtotal && p.tax !== l.tax) ||
    (p.discount && cents(p.discount) !== l.discount)
  )
    return p;
  // A missing decimal and one omitted digit are allowed in the second
  // total only if the full primary total is exact. Never replace a dispute.
  const digits = l.total.replace(".", "");
  if (
    r.total.includes(".")
      ? r.total !== l.total
      : r.total !== digits &&
        !(
          r.total.length === digits.length - 1 &&
          [...digits].some(
            (_, i) => digits.slice(0, i) + digits.slice(i + 1) === r.total,
          )
        )
  )
    return p;
  const normalize = (s: string) =>
    s
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\$/g, "S")
      .replace(/0/g, "O");
  const items = [];
  for (const [i, x] of l.items.entries()) {
    const y = r.items[i];
    if (
      x.sku !== y.sku ||
      x.amount !== y.amount ||
      key(normalize(x.description)) !== key(normalize(y.description))
    )
      return p;
    const description = x.description.replace(/[$0](?=[A-Z])/g, (c, j) =>
      normalize(y.description)[j] === normalize(c) &&
      !/[0-9]/.test(y.description[j])
        ? normalize(c)
        : c,
    );
    items.push({ description, amount: x.amount });
  }
  return {
    ...p,
    items,
    subtotal: l.subtotal,
    tax: l.tax,
    total: l.total,
    discount: money(l.discount),
    discountParts: l.credits.map((s) => s.split(":")[1]),
    deviceItemEvidence: phone,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(p.confidence, 30),
  };
}

// Australian registers can show both a unit price and an extended price,
// followed by a smaller gift-card tender. Stop at the GST-inclusive total.
// Match both extension columns, including the sign of every discount.
export function recoverInclusiveRegister(
  p: Bill,
  raw: string,
  phone?: string,
): Bill {
  if (
    !phone ||
    p.total ||
    p.currencyWarning ||
    p.participants.length ||
    p.splitAllocations.length ||
    (p.currency !== "AUD" &&
      (p.currencySource !== "user_default" || p.currencyMentions?.length)) ||
    [p.tip, p.serviceCharge, p.rounding, p.tax, p.discount].some(Number)
  )
    return p;
  const a = readLocalReceiptOcrText(raw),
    b = readLocalReceiptOcrText(phone);
  if (
    !a ||
    !b ||
    a === b ||
    !/^ABN(?: No)?[: ]+[\d ]{11,16}$/im.test(a) ||
    !/\b(?:VIC|NSW|QLD|WA|SA|TAS|NT|ACT) +\d{4}\b/i.test(a) ||
    [a, b].some((t) =>
      /\b(refund|void|cancelled|USD|NZD|CAD|SGD|EUR|GBP|PHP)\b/i.test(t),
    )
  )
    return p;
  function read(text: string, source: string) {
    const totals = [
      ...text.matchAll(/TOTAL\s*\( *INCL GST\) +(\d+:?\.\d\d|\d+)\s*$/gim),
    ];
    if (totals.length !== 1) return;
    const boxes = readReceiptOpticalEvidence(source).sort(
      (x, y) => x.box[1] - y.box[1],
    );
    const end = boxes.find((x) => /INCL GST/i.test(x.text));
    if (!end) return;
    const before = boxes.filter((x) => x.box[1] < end.box[1]);
    const anchor = before.find((x) => /^\d+\.\d\d *[AZ]$/.test(x.text));
    if (!anchor) return;
    const column = before.filter(
      (x) =>
        Math.abs(x.box[0] - anchor.box[0]) < 0.035 &&
        /^\d+\.\d\d(?:-?[ ]*[AZ])?$/.test(x.text),
    );
    if (column.length < 3) return;
    return {
      before,
      column,
      total: totals[0][1].replace(":", ""),
      prices: column.map((x) => x.text.replace(/ *[AZ]$/, "")),
    };
  }
  const l = read(a, raw),
    r = read(b, phone);
  if (
    !l ||
    !r ||
    !/^\d+\.\d\d$/.test(l.total) ||
    l.total.replace(".", "") !== r.total.replace(".", "") ||
    l.prices.join() !== r.prices.join()
  )
    return p;
  const items = [],
    parts: string[] = [];
  let gross = 0,
    discount = 0;
  for (const [j, x] of l.column.entries()) {
    const value = l.prices[j].replace("-", "");
    const top = j ? l.column[j - 1].box[1] : x.box[1] - 0.03;
    const bottom = l.column[j + 1]?.box[1] ?? x.box[1] + 0.03;
    const names = l.before.filter(
      (y) =>
        y.box[1] > top &&
        y.box[1] <= x.box[1] + 0.002 &&
        y.box[0] < x.box[0] - 0.05 &&
        /^[A-Z][A-Z&/ .\d-]{2,48}$/.test(y.text) &&
        !/^\d/.test(y.text),
    );
    const unit = l.before.filter(
      (y) =>
        y.text === value &&
        y.box[0] < x.box[0] - 0.035 &&
        y.box[1] >= x.box[1] &&
        y.box[1] < bottom,
    );
    if (names.length !== 1 || unit.length !== 1 || !cents(value)) return p;
    if (l.prices[j].endsWith("-")) {
      if (!items.length || cents(value) > cents(items[items.length - 1].amount))
        return p;
      parts.push(value);
      discount += cents(value);
    } else {
      items.push({ description: names[0].text, amount: value });
      gross += cents(value);
    }
  }
  if (!parts.length || gross - discount !== cents(l.total)) return p;
  // Preserve conflicting printed subtotals. A computed subtotal from
  // misread stock identifiers is weaker than two balanced price columns.
  if (p.subtotal && cents(p.subtotal) !== gross - discount &&
      [a, b].some(text => /\bsub\s*total\b/i.test(text))) return p;
  return {
    ...p,
    ...(p.currency === "AUD"
      ? {}
      : { receiptAccountMatch: null, tenders: [], paymentMethod: null }),
    items,
    currency: "AUD",
    currencySource: "receipt_location",
    total: l.total,
    subtotal: l.total,
    discount: money(discount),
    discountParts: parts,
    deviceItemEvidence: phone,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(p.confidence, 30),
  };
}
