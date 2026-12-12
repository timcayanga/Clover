import { singlePrintedPurchaseDate } from "./receipt-date-evidence";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  receiptDateDisagreements,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
const key = (s: string) => s.toLowerCase().replace(/\s/g, "");
const cents = (s: string) => Math.round(Number(s) * 100);
const unsafe =
  /\b(?:refund|return|void|unpaid|tip|deposit|credit|change|balance|partial|service|gratuity)\b/i;
function table(p: Bill) {
  if (
    !p.total ||
    !p.billDate ||
    !p.merchantName ||
    p.currencyWarning ||
    p.currencyMentions.some((c) => c !== p.currency) ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length ||
    [p.tax, p.tip, p.rounding, p.serviceCharge, p.discount].some(Number)
  )
    return null;
  if (!/Item *\|? *QTY *\|? *Amount/i.test(p.receiptText.slice(-16000)))
    return null;
  const t = readLocalReceiptOcrText(p.receiptText);
  if (!t || unsafe.test(t) || classifyUnsettledPurchaseDocument(t)) return null;
  const optical = readReceiptOpticalEvidence(p.receiptText);
  if (
    receiptDateDisagreements(optical).length ||
    hasConflictingReceiptTotalReading(optical)
  )
    return null;
  const match =
    /^Item *\|? *QTY *\|? *Amount\n([\s\S]{1,5000}?)\nTotal *: *(\d+\.\d\d)\nSub Total *: *\2\nTaxes *: *0\.00\nDiscount *: *0\.00\s*$/im.exec(
      t,
    );
  if (
    !match ||
    t.slice(match.index + match[0].length).trim() ||
    match[2] !== p.total ||
    !cents(p.total)
  )
    return null;
  const head = t.slice(0, match.index);
  if (
    key(head.split("\n")[0]) !== key(p.merchantName) ||
    !head.includes("Date: " + p.billDate.slice(0, 10)) ||
    /\d+\.\d\d/.test(head)
  )
    return null;
  return match[1].split("\n").map((x) => x.trim());
}
// Preserve repeated purchases. A count belongs to its own row, never to
// the previous item. A zero tax or discount summary is not a purchase.
export function readUnitColumns(p: Bill): Bill | null {
  const rows = table(p);
  if (!rows || rows.length < 2 || rows.length > 80) return null;
  const items: Bill["items"] = [];
  for (const line of rows) {
    const m = /^([a-z][a-z0-9 &'().-]{1,75}) +1 +(\d+\.\d\d)$/i.exec(line);
    if (
      !m ||
      !cents(m[2]) ||
      /\b(total|tax|discount|payment|cash|paid)\b/i.test(m[1])
    )
      return null;
    items.push({ description: m[1], quantity: 1, amount: m[2] });
  }
  if (items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(p.total!))
    return null;
  return {
    ...p,
    items,
    subtotal: p.total,
    tax: null,
    discount: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}
// Secondary OCR may lose leading price digits in a narrow column. Only
// accept matching suffixes in order, with a complete phone table, two
// matching printed totals and at least one exact extended price.
export function pairedUnitColumns(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    p.receiptText === h.receiptText ||
    p.total !== h.total ||
    p.currency !== h.currency ||
    p.billDate !== h.billDate ||
    key(p.merchantName ?? "") !== key(h.merchantName ?? "")
  )
    return null;
  const full = readUnitColumns(h),
    rows = table(p);
  if (!full || !rows) return null;
  let exact = 0;
  const items: Bill["items"] = [];
  for (const i of full.items) {
    const line = rows.shift();
    if (!line) return null;
    const label = key(i.description);

    let pos = 0;
    while (pos < line.length && key(line.slice(0, pos)).length < label.length)
      pos++;
    if (
      key(line.slice(0, pos)) !== label ||
      !/\s|^$/.test(line.slice(pos, pos + 1))
    )
      return null;
    let tail = line.slice(pos).trim().replace(/^1 +/, "");
    // A repeated identical row can lose its price. Preserve both only
    // when the complete table charges them equally and both totals agree.
    const previous = items.at(-1);
    if (
      !tail &&
      previous &&
      key(previous.description) === label &&
      previous.amount === i.amount
    ) {
      items.push({ ...i, description: line.slice(0, pos) });
      continue;
    }
    if (!tail) tail = rows.shift() ?? "";
    // A tilted price can split into cents and whole units in reverse order.
    if (/^\d{2}$/.test(tail) && /^\d+\.$/.test(rows[0] ?? ""))
      tail = rows.shift()! + tail;
    if (tail === i.amount) exact++;
    else if (!/^(?:\d+\.)?\d{2}$/.test(tail) && !/^\d+\.$/.test(tail))
      return null;
    else if (
      /^\d+\.$/.test(tail)
        ? !i.amount!.startsWith(tail)
        : tail !== i.amount!.slice(-2)
    )
      return null;
    items.push({ ...i, description: line.slice(0, pos) });
  }
  if (rows.length || exact < 2) return null;
  return {
    ...p,
    items,
    subtotal: p.total,
    tax: null,
    discount: null,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// A guest-check form behind the receipt can look like a shop heading.
// Anchor the shop to its printed domain and address. Only read purchases
// inside the priced table, even when a price wraps onto its own line.
function pricedGuestTable(p: Bill) {
  if (
    !p.total ||
    !p.tax ||
    !p.subtotal ||
    p.currencyWarning ||
    p.participants.length ||
    p.splitAllocations.length ||
    [p.tip, p.discount, p.serviceCharge, p.rounding].some(Number)
  )
    return null;
  const text = readLocalReceiptOcrText(p.receiptText);
  if (!text || unsafe.test(text) || classifyUnsettledPurchaseDocument(text))
    return null;
  const rows = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const start = rows.findIndex((s) => /^qty +name +u\/p +price$/i.test(s));
  const end = rows.findIndex((s) => /^subtotal *:/i.test(s));
  if (
    start < 3 ||
    end <= start ||
    rows.slice(end + 3).some((s) => /\d[.,]\d\d/.test(s))
  )
    return null;
  const merchant = rows.slice(0, start).filter(
    (s, i) =>
      /^[a-z][a-z &'-]{3,60}$/i.test(s) &&
      /^\d+ +[a-z]/i.test(rows[i + 1]) &&
      rows.slice(i + 2, start).some((url) => {
        const domain = /^https?:\/\/(?:w{2,3}\.)?([a-z]+)\.com\/?$/i.exec(
          key(url),
        );
        return domain && domain[1] === s.toLowerCase().replace(/[^a-z]/g, "");
      }),
  );
  if (merchant.length !== 1) return null;
  const summary = rows.slice(end, end + 3).join(" ");
  const m =
    /^subtotal *: *(\d+\.\d\d) +tax *\(([\d.]+)%\) *: *(\d+\.\d\d) +total *: *(\d+\.\d\d)$/i.exec(
      summary,
    );
  if (
    !m ||
    m[1] !== p.subtotal ||
    m[3] !== p.tax ||
    m[4] !== p.total ||
    !Number.isFinite(Number(m[2])) ||
    Math.abs(Math.round((cents(m[1]) * Number(m[2])) / 100) - cents(m[3])) >
      1 ||
    cents(m[1]) + cents(m[3]) !== cents(m[4])
  )
    return null;
  const items = [];
  for (let i = start + 1; i < end; i++) {
    let line = rows[i];
    if (/^\d+[.,]\d\d$/.test(rows[i + 1])) line += " " + rows[++i];
    const item =
      /^(?:([1-9]\d?) +)?([a-z][a-z '&()\d.-]{1,80}?) +(?:(\d+[.,]\d\d) +)?(\d+[.,]\d\d)$/i.exec(
        line,
      );
    if (!item || /\b(?:total|tax|discount|paid|cash)\b/i.test(item[2]))
      return null;
    const amount = item[4].replace(",", ".");
    const unit = item[3]?.replace(",", ".");
    const detached = /^[1-9]\d?$/.test(rows[i + 1]) ? rows[++i] : undefined;
    if (!cents(amount) || (detached && item[1])) return null;
    items.push({
      name: item[2],
      amount,
      unit,
      count: Number(item[1] ?? detached ?? 0),
    });
  }
  if (
    !items.length ||
    items.reduce((sum, i) => sum + cents(i.amount), 0) !== cents(p.subtotal)
  )
    return null;
  return { merchant: merchant[0], items };
}

export function pairedGuestPrices(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    p.currency !== h.currency ||
    p.total !== h.total ||
    p.tax !== h.tax ||
    p.subtotal !== h.subtotal ||
    p.receiptText === h.receiptText ||
    !/U\/P +PRICE/i.test(p.receiptText)
  )
    return null;
  const a = pricedGuestTable(p),
    b = pricedGuestTable(h);
  if (
    !a ||
    !b ||
    a.merchant !== b.merchant ||
    a.items.length !== b.items.length
  )
    return null;
  const items: Bill["items"] = [];
  for (const [i, left] of a.items.entries()) {
    const right = b.items[i];
    if (
      left.name !== right.name ||
      left.amount !== right.amount ||
      (left.count && right.count && left.count !== right.count)
    )
      return null;
    const quantity = left.count || right.count;
    if (!quantity) return null;
    // A damaged unit price can only be resolved by an observed count
    // and an independently matching extended amount on both reads.
    const unitPrice = [left.unit, right.unit].find(
      (v) => v && cents(v) * quantity === cents(left.amount),
    );
    if (!unitPrice && (quantity !== 1 || left.unit || right.unit)) return null;
    items.push({
      description: quantity > 1 ? quantity + " × " + left.name : left.name,
      quantity,
      unitPrice: unitPrice ?? left.amount,
      amount: left.amount,
    });
  }
  return {
    ...p,
    merchantName: a.merchant,
    items,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// A single pass is sufficient for an editable suggestion when every unit
// extension and the printed final total independently check out.
export function pricedTicket(p: Bill, h?: Bill | null): Bill | null {
  if (
    !/ITEMS? +QTY +PRICE +TOTAL/i.test(p.receiptText) ||
    p.currency !== "USD" ||
    p.currencyWarning ||
    p.currencyMentions.some((code) => code !== p.currency) ||
    p.participants.length ||
    p.splitAllocations.length ||
    [p.tax, p.tip, p.rounding, p.serviceCharge, p.discount].some(Number)
  )
    return null;
  const text = readLocalReceiptOcrText(p.receiptText);
  if (!text || unsafe.test(text)) return null;
  // Show the printed invoice as editable evidence only. The original text
  // keeps the settlement guard active in canSaveReceiptForReview.
  const state = classifyUnsettledPurchaseDocument(text);
  if (state && state !== "unverified_invoice") return null;
  const evidence = readReceiptOpticalEvidence(p.receiptText);
  if (
    receiptDateDisagreements(evidence).length ||
    hasConflictingReceiptTotalReading(evidence)
  )
    return null;
  const rows = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const start = rows.findIndex((s) => /^items? +qty +price +total$/i.test(s));
  const end = rows.findIndex((s) => /^total *:/i.test(s));
  if (
    start < 3 ||
    end <= start + 1 ||
    rows.slice(end + 1).some((s) => /\d/.test(s))
  )
    return null;
  const total = /^total *: *\$ *(\d{1,6}\.\d\d)$/i.exec(rows[end])?.[1];
  if (
    !total ||
    [p, h].some(
      (x) =>
        x &&
        (x.currency !== p.currency ||
          x.currencyWarning ||
          (x.total && cents(x.total) !== cents(total)) ||
          /\bsub[ -]?total\b/i.test(
            readLocalReceiptOcrText(x.receiptText) ?? "",
          ) ||
          [x.tax, x.serviceCharge, x.tip, x.discount, x.rounding].some(Number)),
    )
  )
    return null;
  const head = rows.slice(0, start).join("\n");
  const heading =
    /^((?:[a-z &'’-]{2,30}\n){1,3}(?:restaurant|cafe|bistro))\n#?\d/im.exec(
      head,
    );
  if (
    !heading ||
    heading.index !== 0 ||
    !/\b(?:ticket|invoice)\b/i.test(head) ||
    /\d+\.\d\d\b/.test(head)
  )
    return null;
  const merchantName = heading[1].replace(/\n/g, " ");
  if (
    !p.merchantName ||
    !merchantName.toLowerCase().endsWith(p.merchantName.toLowerCase())
  )
    return null;
  // The ticket date and clock can be on adjacent labeled lines.
  const dated = head.replace(
    /(\bDate: *\d{1,2}-[a-z]{3}-\d\d)\n(?:Table [^\n]{1,24} )?Time: *(\d{1,2}:\d\d)/i,
    "$1 $2",
  );
  const billDate = singlePrintedPurchaseDate(dated);
  if (
    !billDate ||
    Date.parse(billDate) > Date.now() + 86400000 ||
    [p, h].some((x) => x?.billDate && x.billDate !== billDate)
  )
    return null;
  const items: Bill["items"] = [];
  for (const line of rows.slice(start + 1, end)) {
    const m =
      /^([a-z][a-z\d &'().-]{1,75}) +([1-9]\d?) +(\d{1,6}\.\d\d) +(\d{1,6}\.\d\d)$/i.exec(
        line,
      );
    if (
      !m ||
      /\b(?:tax|discount|payment|cash|total)\b/i.test(m[1]) ||
      !cents(m[3]) ||
      Number(m[2]) * cents(m[3]) !== cents(m[4])
    )
      return null;
    items.push({
      description: m[2] === "1" ? m[1] : m[2] + " × " + m[1],
      quantity: Number(m[2]),
      unitPrice: m[3],
      amount: m[4],
    });
  }
  if (items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(total))
    return null;
  return {
    ...p,
    merchantName,
    billDate,
    items,
    total,
    subtotal: total,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(50, p.confidence),
  };
}
