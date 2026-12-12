import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";
import { editableReceiptItems } from "../../shared/split-bill-experience";

const cents = (s: string) => Math.round(Number(s) * 100);
const priced = /^(.+?) *:* *\$? *(\d{1,7}\.\d\d)$/;
const amount = /\d+\.\d\d\b/;
const fee =
  /^(?:carry out|delivery fee|surcharge(?: +\d+(?:\.\d+)?% *(?:SC\*?)?)?)$/i;

// Rebuild only an incomplete preview. Read every priced line above the
// subtotal, never a subset selected for its sum. Postal codes, table IDs,
// timestamps and suggested tips outside the basket are not purchases.
export function recoverBoundedBasket(p: Bill): Bill {
  return readBasket(p, false);
}

function readBasket(p: Bill, paired: boolean): Bill {
  if (
    !p.total ||
    !p.subtotal ||
    !p.tax ||
    !cents(p.tax) ||
    p.currencyWarning ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length ||
    [p.tip, p.rounding, p.discount].some(Number) ||
    (!paired && editableReceiptItems(p).length)
  )
    return p;
  const t = readLocalReceiptOcrText(p.receiptText);
  if (
    !t ||
    classifyUnsettledPurchaseDocument(t) ||
    hasConflictingCashSettlement(t) ||
    hasConflictingReceiptTotalReading(
      readReceiptOpticalEvidence(p.receiptText),
    ) ||
    /\b(?:void|refund|discount|deposit|unpaid|partial|coupon|reversal|credit applied|tip paid)\b|(?:[-−(] *\$?|\$ *-)\d+\.\d\d/i.test(
      t,
    )
  )
    return p;
  const lines = t
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const starts = lines.filter((s) => /^sub *total\b/i.test(s)),
    ends = lines.filter((s) =>
      /^(?:grand )?total(?: due)? *:* *\$? *\d/i.test(s),
    );
  if (starts.length !== 1 || ends.length !== 1) return p;
  const start = lines.indexOf(starts[0]),
    end = lines.indexOf(ends[0]);
  if (
    start < 1 ||
    end <= start ||
    end - start > 4 ||
    priced.exec(starts[0])?.[2] !== p.subtotal ||
    priced.exec(ends[0])?.[2] !== p.total
  )
    return p;
  const extras: Bill["items"] = [];
  let taxed = false;
  for (const line of lines.slice(start + 1, end)) {
    if (/^register +[a-z]?#?\d+$/i.test(line)) continue;
    const m = priced.exec(line);
    if (!m) return p;
    if (/^(?:sales )?tax(?: total)?$/i.test(m[1])) {
      if (taxed || m[2] !== p.tax) return p;
      taxed = true;
    } else if (fee.test(m[1]) && cents(m[2]) > 0 && !extras.length) {
      const rate = m[1].match(/(\d+(?:\.\d+)?)%/);
      if (
        rate &&
        Math.round((cents(p.subtotal) * Number(rate[1])) / 100) !== cents(m[2])
      )
        return p;
      extras.push({ description: m[1], amount: m[2] });
    } else if (!/^sub w\/tax$/i.test(m[1]) || m[2] !== p.total) return p;
  }
  if (
    !taxed ||
    cents(p.subtotal) +
      cents(p.tax) +
      extras.reduce((s, x) => s + cents(x.amount!), 0) !==
      cents(p.total)
  )
    return p;
  for (const line of lines.slice(end + 1)) {
    if (
      /^(?:balance due|amount due|total|grand total)\b/i.test(line) &&
      priced.exec(line)?.[2] !== p.total
    )
      return p;
    if (
      /^(?:tip|gratuity|service charge)\b/i.test(line) &&
      !/^tip suggestions$/i.test(line)
    )
      return p;
  }
  const items: Bill["items"] = [];
  const body = lines.slice(0, start);
  const first = body.findIndex((s) => amount.test(s));
  if (first < 0 || body.length - first > 180) return p;
  for (let i = first; i < body.length; i++) {
    const line = body[i],
      m = priced.exec(line);
    if (!m) {
      if (/^extras$/i.test(line)) continue;
      if (
        !items.length ||
        (!(paired && /^\*+ *cook [a-z ]+$/i.test(line)) &&
          !/^(?:tall|small|large|medium|\*+ *cook [a-z ]+ *\*+)$/i.test(line))
      )
        return p;
      items[items.length - 1].description +=
        " " + line.replace(/\*/g, "").trim();
      continue;
    }
    let label = m[1].trim();
    if (
      /^1$/.test(label) &&
      body[i + 1] &&
      /^[a-z][a-z '&-]{2,70}$/i.test(body[i + 1])
    )
      label = body[++i];
    if (
      !/[a-z]/i.test(label) ||
      amount.test(label) ||
      !cents(m[2]) ||
      /\b(?:total|subtotal|tax|change|balance|tender(?:ed|$| +(?:amount|type|total))|cash|card|payment|visa|tip|gratuity|paid|table|server|check|order|register|invoice|date|time)\b/i.test(
        label,
      )
    )
      return p;
    items.push({ description: label, amount: m[2] });
  }
  if (
    items.length < 2 ||
    items.reduce((s, x) => s + cents(x.amount!), 0) !== cents(p.subtotal)
  )
    return p;
  if (p.serviceCharge) {
    const charges = items.filter((x) =>
      /^(?:atm|service|delivery) (?:charge|fee)$/i.test(x.description),
    );
    if (
      extras.length ||
      charges.length !== 1 ||
      charges[0].amount !== p.serviceCharge
    )
      return p;
  }
  // Footer slogans and explanatory notes are never useful merchant names.
  const footer = lines
    .slice(end + 1)
    .map((s) => s.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const merchant = p.merchantName ?? "";
  const footerOnly =
    /^(?:we look forward|thank you|of the increases|visit us|it pays to|please visit)\b/i.test(
      merchant,
    ) &&
    footer.some((s) =>
      s.startsWith(merchant.toLowerCase().replace(/[^a-z0-9]/g, "")),
    );
  const result: Bill = {
    ...p,
    merchantName: footerOnly ? null : p.merchantName,
    serviceCharge: null,
    items: [...items, ...extras],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
  return editableReceiptItems(result).length === result.items.length + 1
    ? result
    : p;
}

// A generic second heading ("Restaurant", "Cafe") can displace the
// distinctive name above it. Require both headers, the order and the
// entire priced basket to agree before foregoing a visual fallback.
export function pairedVenueBasket(a: Bill, b?: Bill | null): Bill | null {
  if (
    !b ||
    !a.billDate ||
    a.billDate !== b.billDate ||
    a.currency !== b.currency ||
    a.total !== b.total ||
    a.subtotal !== b.subtotal ||
    a.tax !== b.tax ||
    !a.merchantName ||
    !/^(restaurant|cafe|bakery|bar|grill|diner|bistro)$/i.test(
      a.merchantName,
    ) ||
    a.merchantName.toLowerCase() !== b.merchantName?.toLowerCase()
  )
    return null;
  const texts = [a, b].map(
    (p) => readLocalReceiptOcrText(p.receiptText)?.trim() ?? "",
  );
  if (!texts[0] || texts[0] === texts[1]) return null;
  const headers = texts.map((text) => {
    const [name, kind] = text.split(/\r?\n/);
    const order = [...text.matchAll(/^order *# *:?(?: +)?(\d+)\b/gim)];
    const dates = [...text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(20\d\d)\b/g)];
    if (
      !/^[A-Za-z][A-Za-z '&.-]{3,52}$/.test(name) ||
      /\b(receipt|customer|order|thank|welcome|invoice|copy|payment|cash|total|guest)\b/i.test(
        name,
      ) ||
      kind?.toLowerCase() !== a.merchantName!.toLowerCase() ||
      order.length !== 1 ||
      !dates.length ||
      dates.some(
        (m) =>
          Number(m[2]) <= 12 ||
          [m[3], m[1].padStart(2, "0"), m[2]].join("-") !==
            a.billDate!.slice(0, 10),
      )
    )
      return null;
    return { name: name + " " + kind, id: order[0][1] };
  });
  const [h, k] = headers;
  if (
    !h ||
    !k ||
    h.name.toLowerCase() !== k.name.toLowerCase() ||
    h.id !== k.id
  )
    return null;
  const left = readBasket(a, true),
    right = readBasket(b, true);
  if (
    left === a ||
    right === b ||
    left.items.length !== right.items.length ||
    left.items.some(
      (item, i) =>
        item.amount !== right.items[i].amount ||
        item.description.toLowerCase() !==
          right.items[i].description.toLowerCase(),
    )
  )
    return null;
  return { ...left, merchantName: h.name, deviceItemEvidence: b.receiptText };
}
