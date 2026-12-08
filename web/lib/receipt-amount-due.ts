import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";
const cents = (n: unknown) =>
  /^\d{1,8}(?:\.\d{1,2})?$/.test(String(n)) ? Math.round(Number(n) * 100) : NaN;
const format = (n: number) => (n / 100).toFixed(2);
const key = (s: string) =>
  s
    .toLowerCase()
    .replace(/1/g, "l")
    .replace(/[^a-z0-9]/g, "");

// Numbered tax registers can end with a zero-rate bucket. Never take the
// last tax as the entire tax. Require complete price sequences, a visual
// reading and independently printed totals before restoring editable rows.
export function recoverAmountDue(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  const total = cents(v.total),
    tax = cents(v.tax),
    sub = cents(v.subtotal);
  if (
    !h ||
    (p.items.length > 0 &&
      p.items.reduce((sum, row) => sum + cents(row.amount), 0) === sub) ||
    p === h ||
    v.currency !== "USD" ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 90 ||
    !(tax > 0 && sub > 0 && sub + tax === total) ||
    v.tip ||
    v.discount ||
    v.rounding ||
    v.service_charge ||
    !Array.isArray(v.line_items) ||
    v.line_items.length > 100 ||
    [p, h].some(
      (x) =>
        x.currency !== "USD" ||
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        Number(x.tip) ||
        Number(x.discount) ||
        Number(x.rounding) ||
        Number(x.serviceCharge) ||
        (x.total && cents(x.total) !== total) ||
        hasConflictingReceiptTotalReading(
          readReceiptOpticalEvidence(x.receiptText),
        ),
    )
  )
    return p;
  const items: Bill["items"] = [];
  for (const i of v.line_items) {
    if (
      !i ||
      i.participant_allocations?.length ||
      typeof i.description !== "string"
    )
      return p;
    if (i.amount == null) {
      if (i.quantity || i.unit_price || /\d+\.\d\d/.test(i.description))
        return p;
      continue;
    }
    const amount = cents(i.amount),
      q = Number(i.quantity ?? 1);
    if (
      !(amount > 0) ||
      !Number.isInteger(q) ||
      q < 1 ||
      q > 999 ||
      (i.unit_price != null && q * cents(i.unit_price) !== amount) ||
      !i.description.trim() ||
      /\b(?:cash|tax|total|subtotal|change|tip|payment|tender|gratuity)\b/i.test(
        i.description,
      )
    )
      return p;
    items.push({
      description: i.description.trim(),
      amount: format(amount),
      quantity: q,
    });
  }
  if (!items.length || items.reduce((s, i) => s + cents(i.amount), 0) !== sub)
    return p;
  function read(x: Bill) {
    const t = readLocalReceiptOcrText(x.receiptText)
      ?.trim()
      .replace(/(\d)[.,] *(\d\d)\b/g, "$1.$2");
    if (
      !t ||
      classifyUnsettledPurchaseDocument(t) ||
      hasConflictingCashSettlement(t) ||
      /\b(?:EUR|GBP|PHP|CAD|AUD|fee|refund|void|discount|deposit|partial|unpaid|cash|change|paid|tender|balance|reversal)\b|[€£₱−]|[-(] *\$?\d+\.\d\d/i.test(
        t,
      )
    )
      return null;
    const m =
      /^(?:sub *total:?|counter[- ](?:eat in|take out)) +\$?(\d+\.\d\d)\n((?:tax[^\n]*\n)+(?:\d\n)?)(?:amount|ancount) due:? *\$([I\d]\d*\.\d\d)$/im.exec(
        t,
      );
    if (
      !m ||
      cents(m[1]) !== sub ||
      t.match(/\bdue\b/gi)?.length !== 1 ||
      /\d+\.\d\d|\$|\b(?:charge|amount)\b/i.test(t.slice(m.index + m[0].length))
    )
      return null;
    if (
      m[3] !== format(total) &&
      !(m[3].startsWith("I") && m[3].slice(1) === format(total).slice(1))
    )
      return null;
    const numbered = [...m[2].matchAll(/^Tax (\d+): (\d+\.\d\d)$/gim)];
    let exactTax = false;
    if (numbered.length) {
      if (
        numbered.length !== m[2].trim().split("\n").length ||
        new Set(numbered.map((r) => r[1])).size !== numbered.length ||
        numbered.filter((r) => cents(r[2]) > 0).length !== 1 ||
        numbered.reduce((s, r) => s + cents(r[2]), 0) !== tax
      )
        return null;
      exactTax = true;
    } else {
      const pct = /^tax (\d+\.\d\d)% (?:(\d+\.\d\d)|\. *(\d\d)\n(\d))$/i.exec(
        m[2].trim(),
      );
      if (
        !pct ||
        Math.round((sub * Number(pct[1])) / 100) !== tax ||
        cents(pct[2] ?? pct[4] + "." + pct[3]) !== tax
      )
        return null;
      exactTax = !!pct[2];
    }
    const body = t.slice(0, m.index);
    if (/\b(?:total|subtotal|tax|charge|payment)\b/i.test(body)) return null;
    const prices = body.match(/\d+\.\d\d/g) ?? [];
    if (
      prices.length !== items.length ||
      prices.some((n, i) => n !== items[i].amount)
    )
      return null;
    return {
      rows: body.split("\n").filter((line) => /\d+\.\d\d/.test(line)),
      exactTax,
      exactTotal: m[3] === format(total),
    };
  }
  const a = read(p),
    b = read(h);
  if (
    !a ||
    !b ||
    !(a.exactTax || b.exactTax) ||
    !(a.exactTotal || b.exactTotal)
  )
    return p;
  // A label must occur beside its own price, never just somewhere on the slip.
  for (const [index, item] of items.entries()) {
    const label = key(item.description.replace(/^\d+ +/, ""));
    const adjacent =
      label &&
      [a, b].some(({ rows }) => {
        const line = rows[index] ?? "";
        const match = /^(.+?) +\$?(\d+\.\d\d),?$/.exec(line);
        if (!match || match[2] !== item.amount) return false;
        const prefix = /^(\d+) +/.exec(match[1]);
        if (prefix ? Number(prefix[1]) !== item.quantity : item.quantity !== 1)
          return false;
        const printed = key(match[1].replace(/^\d+ +/, ""));
        return (
          printed === label ||
          (label.length >= 10 &&
            printed.length === label.length &&
            label.replace(/[^0-9]/g, "") === printed.replace(/[^0-9]/g, "") &&
            [...label].filter((c, i) => c !== printed[i]).length === 1)
        );
      });
    if (!adjacent) return p;
  }
  return {
    ...p,
    items,
    subtotal: format(sub),
    tax: format(tax),
    total: format(total),
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// Some registers include the percentage service fee in Sub/Ttl. A single
// disputed row can be recovered if both readers agree on the subtotal, tax, tender and fee rate
// and exactly one observed price makes the pre-fee basket balance.
export function recoverInclusiveFee(
  p: Bill,
  phone: Bill | null | undefined,
  visual: Record<string, unknown>,
): Bill {
  if (
    !phone ||
    phone === p ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 85 ||
    (visual.currency != null && visual.currency !== "USD") ||
    visual.tip ||
    visual.discount ||
    visual.rounding ||
    !Array.isArray(visual.line_items)
  )
    return p;
  const total = cents(visual.total),
    sub = cents(visual.subtotal),
    fee = cents(visual.service_charge),
    tax = cents(visual.tax);
  if (!(total === sub + tax && tax > 0 && sub > fee && fee > 0)) return p;

  function read(b: Bill) {
    if (
      b.currency !== "USD" ||
      b.currencyWarning ||
      b.participants.length ||
      b.splitAllocations.length ||
      b.reviewOnlyItems?.length ||
      [b.discount, b.tip, b.rounding].some(Number) ||
      (b.total && cents(b.total) !== total) ||
      hasConflictingReceiptTotalReading(
        readReceiptOpticalEvidence(b.receiptText),
      )
    )
      return null;
    const t = readLocalReceiptOcrText(b.receiptText)
      ?.trim()
      .replace(/(\d),(\d\d)\b/g, "$1.$2");
    if (
      !t ||
      classifyUnsettledPurchaseDocument(t) ||
      hasConflictingCashSettlement(t) ||
      /\b(?:refund|void|change|tip|discount|deposit|partial|balance|reversal)\b|[-−(] *\$?\d+\.\d\d/i.test(
        t,
      )
    )
      return null;
    const end =
      /^serv(?:ice)?[. ]+charge\((\d+(?:\.\d+)?)([%X])\) (\d+\.\d\d)\nsub(?:\/tt[l1]| *total) (\d+\.\d\d)\ntax (\d+\.\d\d)\n\*?(?:drv thru|total|take out|dine in) (\d+\.\d\d)\ncash (\d+\.\d\d)$/im.exec(
        t,
      );
    if (
      !end ||
      end.index + end[0].length !== t.length ||
      cents(end[4]) !== sub ||
      cents(end[5]) !== tax ||
      cents(end[6]) !== total ||
      cents(end[7]) !== total ||
      Math.round(((sub - fee) * Number(end[1])) / 100) !== fee
    )
      return null;
    const rows = [...t.slice(0, end.index).matchAll(/^(.+?) +(\d+\.\d\d)$/gm)];
    return {
      rows,
      rate: Number(end[1]),
      confirmed: end[2] === "%" && cents(end[3]) === fee,
    };
  }
  const a = read(p),
    b = read(phone);
  if (
    !a ||
    !b ||
    a.rate !== b.rate ||
    !a.confirmed ||
    a.rows.length !== b.rows.length
  )
    return p;
  const priced = visual.line_items.filter((i) => i?.amount != null);
  // A truncated visual answer may end partway through the menu. Recover
  // only an ordered suffix present in both optical tables. Never infer a
  // price by subtraction. The same single-digit and total checks below apply.
  const partial = priced.length >= 2 && priced.length < a.rows.length;
  if (!partial && (p.backupParser.confidence ?? 0) < 90) return p;
  if (partial) {
    // An unpriced visual row may contradict the inferred suffix.
    if (visual.line_items.length !== priced.length) return p;
    const normalize = (t: string) =>
      t
        .replace(/^1 *(?=\*| )/, "")
        .replace(/\*/g, "")
        .trim();
    for (let i = priced.length; i < a.rows.length; i++) {
      const label = normalize(a.rows[i][1]),
        alt = normalize(b.rows[i][1]);
      const l = key(label),
        r = key(alt);
      if (
        l.length < 5 ||
        l.length !== r.length ||
        l.replace(/\D/g, "") !== r.replace(/\D/g, "") ||
        [...l].filter((c, j) => c !== r[j]).length > 1
      )
        return p;
      priced.push({ description: label, amount: Number(a.rows[i][2]) });
    }
  }
  if (
    !priced.length ||
    priced.length !== a.rows.length ||
    visual.line_items.some(
      (i) =>
        !i ||
        i.participant_allocations?.length ||
        (i.amount == null &&
          (i.unit_price || /\d+\.\d\d/.test(String(i.description)))),
    )
  )
    return p;
  const items: Bill["items"] = [];
  let disputed = 0,
    sum = 0;
  const clean = (s: string) =>
    s
      .replace(/^1(?=\*)/, "")
      .replace(/\*/g, "")
      .replace(/^1 +/, "")
      .trim();
  function sameLabel(raw: string, label: string) {
    const observed = key(clean(raw)),
      expected = key(label);
    if (observed === expected) return true;
    if (
      expected.length < 6 ||
      observed.length !== expected.length ||
      observed.replace(/\D/g, "") !== expected.replace(/\D/g, "")
    )
      return false;
    return [...expected].filter((c, i) => c !== observed[i]).length === 1;
  }
  for (const [i, row] of priced.entries()) {
    if (
      typeof row.description !== "string" ||
      Number(row.quantity ?? 1) !== 1 ||
      (row.unit_price != null && cents(row.unit_price) !== cents(row.amount))
    )
      return p;
    const label = clean(row.description),
      left = cents(a.rows[i][2]),
      right = cents(b.rows[i][2]);
    if (
      !key(label) ||
      /\b(?:payment|tax|cash|charge|total|subtotal|tender|fee)\b/i.test(
        label,
      ) ||
      !sameLabel(a.rows[i][1], label) ||
      (cents(row.amount) !== left && cents(row.amount) !== right) ||
      !(right > 0 && left > 0)
    )
      return p;
    if (left !== right) {
      if (
        !sameLabel(b.rows[i][1], label) ||
        String(left).length !== String(right).length ||
        [...String(left)].filter((digit, j) => digit !== String(right)[j])
          .length !== 1
      )
        return p;
      disputed++;
    }
    // The visual price must be observed. Only accept the phone price when
    // it uniquely reconciles the basket and both names match.
    items.push({ description: label, amount: format(right), quantity: 1 });
    sum += right;
  }
  if (disputed !== 1 || sum + fee !== sub) return p;
  const merchantName =
    typeof visual.merchant_raw === "string" &&
    phone.merchantName === visual.merchant_raw
      ? phone.merchantName
      : p.merchantName;
  return {
    ...p,
    merchantName,
    items,
    subtotal: format(sum),
    serviceCharge: format(fee),
    tax: format(tax),
    total: format(total),
    deviceItemEvidence: phone.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// Restaurant checks can print two subtotals and join the closing clock to
// TOTAL. Each menu row already carries its extended price.
export function recoverTimedCheck(p: Bill): Bill {
  if (
    p.total ||
    p.currencyWarning ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length ||
    p.discountParts?.length ||
    Number(p.rounding) ||
    Number(p.serviceCharge) ||
    hasConflictingReceiptTotalReading(readReceiptOpticalEvidence(p.receiptText))
  )
    return p;
  const text = readLocalReceiptOcrText(p.receiptText)?.trim();
  if (
    !text ||
    classifyUnsettledPurchaseDocument(text) ||
    hasConflictingCashSettlement(text) ||
    /\b(?:refund|void|partial|deposit|change|reversal|balance|payment|tender)\b/i.test(
      text,
    )
  )
    return p;
  const recap =
    /^Sub Total: (\d+\.\d\d)\n(?:OPEN \$DISCOUNT \*Discount\*: (\d+\.\d\d)\n)?Tax (\d+\.\d\d)\nSub Total: (\d+\.\d\d)\n(?:GRATUITY (\d+(?:\.\d+)?) (\d+\.\d\d)\n)?\d\d?\/\d\d? +\d\d?:[0-5]\d[ap]m? *TOTAL *: *(\d+\.\d\d)$/im.exec(
      text,
    );
  if (!recap || /\d+\.\d\d/.test(text.slice(recap.index + recap[0].length)))
    return p;
  const sub = cents(recap[1]),
    discount = cents(recap[2] ?? 0),
    tax = cents(recap[3]),
    net = cents(recap[4]),
    tip = cents(recap[6] ?? 0),
    total = cents(recap[7]);
  if (
    !(
      total > 0 &&
      sub > discount &&
      sub - discount + tax === net &&
      net + tip === total
    ) ||
    (tip && Math.round((sub * Number(recap[5])) / 100) !== tip) ||
    (p.tax && cents(p.tax) !== tax) ||
    (p.discount && cents(p.discount) !== discount) ||
    (p.tip && cents(p.tip) !== tip)
  )
    return p;
  const items: Bill["items"] = [];
  let sum = 0;
  for (const line of text.slice(0, recap.index).split("\n")) {
    if (!/\d+\.\d\d/.test(line)) continue;
    const row = /^(?:(\d+) +)?(.+?) +(\d+\.\d\d)$/.exec(line);
    if (
      !row ||
      !/\p{L}/u.test(row[2]) ||
      /\d+\.\d\d|\b(?:total|tax|cash|gratuity|discount|charge|tip)\b/i.test(
        row[2],
      )
    )
      return p;
    const quantity = Number(row[1] ?? 1);
    if (!(quantity > 0 && quantity <= 999 && cents(row[3]) > 0)) return p;
    items.push({ description: row[2], quantity, amount: row[3] });
    sum += cents(row[3]);
  }
  if (sum !== sub) return p;
  return {
    ...p,
    // A seating zone on a cropped check is not a merchant. Supply the
    // normal editable placeholder so the phone drops its earlier guess.
    merchantName: /^T\d+ +(?:main dining|patio|bar|dining room)$/i.test(
      p.merchantName ?? "",
    )
      ? "Receipt"
      : p.merchantName,
    items,
    subtotal: format(sub),
    tax: format(tax),
    discount: discount ? format(discount) : null,
    tip: tip ? format(tip) : null,
    total: format(total),
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(p.confidence, 40),
  };
}

// Some card slips print an order total, then the matching card tender,
// then an additional tip. A shifted OCR column can label the tender as
// the tip. Only suggest the combined payable when the phone and visual
// reading identify the same separate tip and every charge reconciles.
export function recoverPostTenderTip(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  if (
    !h ||
    p.total ||
    !p.tip ||
    !p.items.length ||
    p.currency !== v.currency ||
    h.currency !== p.currency ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        [x.discount, x.rounding, x.serviceCharge].some(Number),
    ) ||
    [v.discount, v.service_charge, v.rounding].some(Number)
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    a === b ||
    [a, b].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        hasConflictingCashSettlement(t) ||
        /\b(?:suggested|optional|recommended|refund|void|unpaid|balance|deposit|discount|gratuity|change|cash|partial|included)\b|%/i.test(
          t,
        ) ||
        (t.match(/tip\s*:/gi) || []).length !== 1 ||
        (t.match(/total\b/gi) || []).length !== 2,
    )
  )
    return p;
  const recap =
    /^sub *total\s+\$(\d+\.\d\d)\s+(?:sales )?tax\s+\$(\d+\.\d\d)\s+order total\s+\$(\d+\.\d\d)\s+(visa|mastercard|amex)\s+\$\3\s+[+4]? *tip: *\$(\d+\.\d\d)\s*\n[^$]*$/im.exec(
      b,
    );
  if (!recap || b.slice(recap.index + recap[0].length).trim()) return p;
  const [, sub, tax, total, card, tip] = recap;
  const amount = cents(total) + cents(tip);
  if (
    !cents(tip) ||
    cents(tip) >= cents(total) ||
    cents(sub) + cents(tax) !== cents(total) ||
    cents(p.tip) !== cents(total) ||
    cents(p.subtotal) !== cents(sub) ||
    cents(v.total) !== cents(total) ||
    cents(v.tip) !== cents(tip) ||
    cents(v.tax) !== cents(tax) ||
    cents(v.subtotal) !== cents(sub) ||
    key(String(v.payment_method)) !== key(card) ||
    p.items.reduce((s, i) => s + cents(i.amount), 0) !== cents(sub)
  )
    return p;
  if (
    [p, h].some(
      (x) =>
        (x.tax && cents(x.tax) !== cents(tax)) ||
        (x.total && ![cents(total), amount].includes(cents(x.total))) ||
        (x.tip && ![cents(total), cents(tip)].includes(cents(x.tip))),
    )
  )
    return p;
  const shifted =
    /^sub *total\s+\$(\d+\.\d\d)\s+(?:sales )?tax\s+\$(\d+\.\d\d)\s+order total\s+\$(\d+\.\d\d)\s+(visa|mastercard|amex)\s+tip: *\$\3\s+card#?: *[*X]+\d{4} +\$(\d+\.\d\d)\s*\d*\s*$/i.exec(
      a.slice(a.search(/^sub *total\s/im)),
    );
  if (
    !shifted ||
    shifted.slice(1).join("|").toLowerCase() !==
      recap.slice(1).join("|").toLowerCase()
  )
    return p;
  return {
    ...p,
    tax,
    tip,
    total: format(amount),
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}
