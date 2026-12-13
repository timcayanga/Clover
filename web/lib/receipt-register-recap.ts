import { getExplicitEvidenceDates,validNumericReceiptDates } from "./receipt-date-evidence";
import { withoutSurveyDisclaimer } from "./receipt-promotional-footer";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { receiptMetadataLine } from "../../shared/split-bill-experience";

const cents = (s: string) => Math.round(Number(s) * 100);
function day(year: number, month: number, date: number) {
  const d = new Date(Date.UTC(year, month - 1, date));
  return d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === date &&
    +d <= Date.now() + 86400000
    ? d.toISOString()
    : null;
}

// VAT is already inside each marked price. Reconcile each band separately,
// including any weighed produce, before bypassing visual fallback.
export function inclusiveRandBasket(p: Bill): Bill | null {
  const t = readLocalReceiptOcrText(p.receiptText);
  const heading = t?.trim().split("\n")[0] ?? "";
  const footer = t?.match(/^Follow us on Facebook: (.+)$/im)?.[1];
  const merchantName =
    p.merchantName ||
    (/^[a-z][a-z &'-]{2,39}$/i.test(heading) &&
    footer?.toLowerCase().startsWith(heading.toLowerCase() + " ")
      ? heading
      : null);
  if (
    !t ||
    !merchantName ||
    p.currencyWarning ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.participants.length ||
    p.splitAllocations.length ||
    (p.currency !== "ZAR" && p.currencySource !== "user_default") ||
    p.currencyMentions?.some((c) => c !== "ZAR") ||
    !/\.za\b|\b(?:Nedbank|KZN)\b/i.test(t) ||
    !/^VAT No *: *\d{10}$/im.test(t) ||
    /\b(?:void|refund|change|reversal|USD|EUR)\b/i.test(t)
  )
    return null;
  const m =
    /^R\n([\s\S]{1,4800}?)\nTOTAL FOR (\d+) ITEMS (\d+\.\d\d)\nTENDERED [A-Za-z ]+ (\d+\.\d\d)\nTAX INVOICE\nVAT rate excl TAX incl\.\n0\.00% (\d+\.\d\d) 0\.00 (\d+\.\d\d) \*\n15\.00% (\d+\.\d\d) (\d+\.\d\d) (\d+\.\d\d) A\n[^\n]*DATE TIME\n[\d ]+ (\d\d)\.(\d\d)\.(\d\d) \d\d:\d\d$/m.exec(
      t,
    );
  if (
    !m ||
    m[3] !== m[4] ||
    m[5] !== m[6] ||
    cents(m[7]) + cents(m[8]) !== cents(m[9]) ||
    Math.round(cents(m[7]) * 0.15) !== cents(m[8]) ||
    cents(m[5]) + cents(m[9]) !== cents(m[3]) ||
    (p.total && cents(p.total) !== cents(m[3]))
  )
    return null;
  const date = day(2000 + Number(m[12]), Number(m[11]), Number(m[10]));
  if (!date || (p.billDate && p.billDate.slice(0, 10) !== date.slice(0, 10)))
    return null;
  const items: Bill["items"] = [];
  let exempt = 0,
    taxed = 0;
  const rows = m[1].split("\n");
  for (let i = 0; i < rows.length; i++) {
    let row = rows[i];
    const weight =
      /^(\d+\.\d{1,3})kg @ (\d+\.\d\d) R \/kg (\d+\.\d\d) ([A*])$/.exec(
        rows[i + 1] ?? "",
      );
    if (weight) {
      if (
        Math.round(Number(weight[1]) * cents(weight[2])) !== cents(weight[3]) ||
        / [A*]$/.test(row)
      )
        return null;
      row += " · " + rows[++i];
    }
    const item = /^(.{2,140}) (\d+\.\d\d) ([A*])$/.exec(row);
    if (!item || receiptMetadataLine(item[1]) || cents(item[2]) <= 0)
      return null;
    items.push({ description: item[1], amount: item[2] });
    if (item[3] === "A") taxed += cents(item[2]);
    else exempt += cents(item[2]);
  }
  if (
    items.length !== Number(m[2]) ||
    taxed !== cents(m[9]) ||
    exempt !== cents(m[5])
  )
    return null;
  return {
    ...p,
    merchantName,
    items,
    reviewOnlyItems: [],
    currency: "ZAR",
    currencySource: "receipt_location",
    billDate: date,
    total: m[3],
    subtotal: m[3],
    tax: null,
    requiresReview: true,
    confidence: Math.min(p.confidence, 70),
  };
}

// A paid recap can be certain even with an unreadable price column.
// Preserve it for editing, keeping allocation blocked until review.
export function retainPaidCounterTotal(p: Bill): Bill {
  if (
    p.total ||
    p.currency !== "USD" ||
    p.currencyWarning ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.participants.length ||
    p.splitAllocations.length
  )
    return p;
  const t = readLocalReceiptOcrText(p.receiptText);
  if (
    !t ||
    !/^.*\b[A-Z]{2} \d{5}(?:-\d{4})?$/m.test(t) ||
    /\b(?:refund|void|reversal|change due|gratuity|cash back)\b/i.test(
      withoutSurveyDisclaimer(t),
    )
  )
    return p;
  const m = [
    ...t.matchAll(
      /^Sub Total \$(\d+\.\d\d)\nSales Tax \$(\d+\.\d\d)\nOrder Total \$(\d+\.\d\d)\n(?:MasterCard|Visa|Amex) \$(\d+\.\d\d)\n[^\n]*\nAuthorization: [\w-]+\n[^\n]*Order Closed/gim,
    ),
  ];
  if (m.length !== 1) return p;
  const [, sub, tax, total, paid] = m[0];
  if (
    total !== paid ||
    cents(sub) <= 0 ||
    cents(sub) + cents(tax) !== cents(total) ||
    (p.subtotal && cents(p.subtotal) !== cents(sub)) ||
    (p.tax && cents(p.tax) !== cents(tax))
  )
    return p;
  const stamp = /^(\d{1,2})\/(1[3-9]|2\d|3[01])\/(20\d\d)\nOrder Id:/im.exec(t);
  const date = stamp && day(+stamp[3], +stamp[1], +stamp[2]);
  return {
    ...p,
    total,
    items: counterChoices(t, sub) ?? p.items,
    subtotal: sub,
    tax,
    billDate: p.billDate ?? (p.disputedSaleDate ? null : date),
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}
// Keep modifiers with the ordered item. A damaged final digit stays blank
// even when the combined remainder is known for several items.
function counterChoices(t: string, subtotal: string): Bill["items"] | null {
  const section = t.match(
    /^Employee: [^\n]+\n(?:\d+\n)?([\s\S]{1,3000}?)\nSub Total \$/im,
  );
  if (!section) return null;
  const items: Bill["items"] = [];
  let choices = 0,
    known = 0,
    low = 0,
    high = 0;
  for (const line of section[1].split("\n")) {
    const m = /^([1-9]\d? [A-Za-z].{1,80}?) \$(\d+\.\d\d|\d+\.\d[:?]?)$/.exec(
      line,
    );
    if (m) {
      const exact = /\.\d\d$/.test(m[2]);
      if (exact) known += cents(m[2]);
      else {
        const floor = cents(m[2].replace(/[:?]$/, ""));
        low += floor;
        high += floor + 9;
      }
      items.push({ description: m[1], amount: exact ? m[2] : null });
      continue;
    }
    const mod = /^([A-Za-z][A-Za-z '&-]{1,38})(?: \$?0\.00)?$/.exec(line);
    const parent = items.at(-1);
    if (
      !mod ||
      !parent ||
      receiptMetadataLine(mod[1]) ||
      /\b(?:tax|tip|discount|refund|total|fee)\b/i.test(mod[1])
    )
      return null;
    parent.description += " · " + mod[1];
    choices++;
  }
  const rest = cents(subtotal) - known;
  return choices && items.length >= 2 && rest >= low && rest <= high
    ? items
    : null;
}

// Some US grocery registers print the sale date beside a register ID
// below a dated return policy. Require the machine-readable digits too.
export function pairedSoldItems(p: Bill, phone?: Bill | null): Bill | null {
  if (
    !phone ||
    [p, phone].some(
      (x) =>
        x.currency !== "USD" ||
        x.currencyWarning ||
        x.currencyMentions?.some((c) => c !== "USD") ||
        x.disputedSaleDate ||
        x.participants.length ||
        x.splitAllocations.length ||
        [x.tax, x.discount, x.serviceCharge, x.tip, x.rounding].some(Number),
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(phone.receiptText);
  if (!a || !b) return null;
  const norm = (s: string) =>
    s
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toUpperCase()
      .replace(/0/g, "O")
      .replace(/\s/g, "");
  const parts = [a, b].map((t) => t.trim().split("\n"));
  const merchantName = parts[0].slice(0, 2).join(" ");
  if (
    !/^[A-Z][A-Z '&.-]{4,60}$/.test(merchantName) ||
    norm(merchantName) !== norm(parts[1].slice(0, 2).join(" ")) ||
    !a.toLowerCase().includes(merchantName.toLowerCase())
  )
    return null;
  const stamps = [a, b].map((t) => [
    ...t.matchAll(
      /^(\d{2,5}) (\d{2,6}) (\d\d)\/(\d\d)\/(20\d\d) (?:0[1-9]|1[012]):[0-5]\d [AP]M\n(\d{18,40})$/gm,
    ),
  ]);
  if (stamps.some((s) => s.length !== 1) || stamps[0][0][0] !== stamps[1][0][0])
    return null;
  const [, reg, order, mm, dd, yyyy, barcode] = stamps[0][0];
  if (
    ![order, order.padStart(5, "0")].some((id) =>
      barcode.includes(reg + id + mm + dd + yyyy),
    )
  )
    return null;
  const date = day(+yyyy, +mm, +dd);
  if (
    !date ||
    [p, phone].some(
      (x) => x.billDate && x.billDate.slice(0, 10) !== date.slice(0, 10),
    )
  )
    return null;
  const baskets = parts.map((rows) => {
    const address = rows.findIndex((r) =>
      /, [A-Z]{2} \d{5}(?:-\d{4})?$/.test(r),
    );
    if (address < 2 || address > 6 || parts[0][address] !== parts[1][address])
      return null;
    const body = rows.slice(address + 1).join("\n");
    const recap =
      /^Subtotal *: \$(\d+\.\d\d)\nNet Sal\s*es *: \$(\d+\.\d\d)\nTotal *: \$(\d+\.\d\d)\nSold Items: (\d+)\nPaid:$/m.exec(
        body,
      );
    if (
      !recap ||
      recap[1] !== recap[2] ||
      recap[1] !== recap[3] ||
      !p.total ||
      !phone.total ||
      [p, phone].some((x) => cents(x.total!) !== cents(recap[1])) ||
      /\b(?:void|refund|reversal|discount|coupon|CAD|AUD)\b/i.test(body)
    )
      return null;
    const list = body.slice(0, recap.index).trim().split("\n");
    const items: Bill["items"] = [];
    let count = 0,
      sum = 0;
    for (let i = 0; i < list.length; i++) {
      const multi = /^(\d{1,3}) @ \$(\d+\.\d\d) ea \$(\d+\.\d\d) *F$/.exec(
        list[i + 1] ?? "",
      );
      const single = /^(.+) \$(\d+\.\d\d) *F$/.exec(list[i]);
      if (Boolean(multi) === Boolean(single)) return null;
      let description = multi ? list[i] : single![1];
      const quantity = multi ? Number(multi[1]) : 1,
        unitPrice = multi ? multi[2] : single![2],
        amount = multi ? multi[3] : unitPrice;
      if (
        !quantity ||
        cents(unitPrice) <= 0 ||
        quantity * cents(unitPrice) !== cents(amount)
      )
        return null;
      if (multi) {
        const tag = / \$(\d+(?:\.\d\d)?)$/.exec(description);
        if (
          tag &&
          cents(tag[1]) === cents(unitPrice) &&
          !/(?:gift|card|voucher|credit|reload)/i.test(description)
        )
          description = description.slice(0, tag.index);
        i++;
      }
      if (!/[a-z]/i.test(description) || receiptMetadataLine(description))
        return null;
      items.push({ description, quantity, unitPrice, amount });
      count += quantity;
      sum += cents(amount);
    }
    return count === Number(recap[4]) && sum === cents(recap[1]) ? items : null;
  });
  const [items, other] = baskets;
  if (
    !items ||
    !other ||
    items.length !== other.length ||
    items.some(
      (item, i) =>
        item.quantity !== other[i].quantity ||
        item.amount !== other[i].amount ||
        norm(item.description) !== norm(other[i].description),
    )
  )
    return null;
  return {
    ...p,
    merchantName,
    items,
    reviewOnlyItems: [],
    subtotal: p.total,
    billDate: date,
    currencySource: "receipt_location",
    requiresReview: true,
    confidence: Math.min(p.confidence, 75),
  };
}

// A starred menu price already contains its share of tax. Keep the
// printed tax in the recap, and add only the portion outside menu prices.
// Require two agreeing tables and an independently consistent tax ratio.
export function mixedMenuTax(p: Bill, raw: string, phone?: string): Bill {
  if (
    !phone ||
    !p.total ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding ||
    p.currencyWarning ||
    p.participants.length ||
    p.splitAllocations.length
  )
    return p;
  const read = (source: string) => {
    const t = readLocalReceiptOcrText(source);
    if (!t || /\b(?:refund|void|reversal|gratuity|discount)\b/i.test(t))
      return null;
    const m =
      /^\(\*Item shown with tax included\)\nItems (\d+\.\d\d)\n[A-Za-z /]*tax (\d+\.\d\d)\nTOTAL (\d+\.\d\d)$/im.exec(
        t,
      );
    if (
      !m ||
      m[3] !== p.total ||
      cents(m[1]) + cents(m[2]) !== cents(m[3]) ||
      (p.tax && cents(p.tax) !== cents(m[2]))
    )
      return null;
    const lines = t.slice(0, m.index).trim().split("\n");
    const start = lines.findIndex((s) => /^\d+\.\./.test(s));
    if (start < 0) return null;
    const items: Bill["items"] = [];
    let inclusive = 0,
      exclusive = 0;
    for (const line of lines.slice(start)) {
      const row = /^([1-9]\d?)\.\.(\*?)(.+?) (\d+\.\d\d)$/.exec(line);
      if (!row) {
        const note = /^[|I] ([a-z][a-z -]{1,48})$/i.exec(line);
        if (!note || !items.length) return null;
        items[items.length - 1].description += " · " + note[1];
        continue;
      }
      if (receiptMetadataLine(row[3]) || !cents(row[4])) return null;
      items.push({
        description: row[1] + " " + row[2] + row[3],
        quantity: Number(row[1]),
        amount: row[4],
      });
      if (row[2]) inclusive += cents(row[4]);
      else exclusive += cents(row[4]);
    }
    const net = cents(m[1]),
      tax = cents(m[2]),
      included = inclusive + exclusive - net;
    if (
      !inclusive ||
      !exclusive ||
      included <= 0 ||
      included >= tax ||
      Math.abs(Math.round((inclusive * tax) / (net + tax)) - included) > 1
    )
      return null;
    return {
      items,
      subtotal: m[1],
      tax: m[2],
      extra: ((tax - included) / 100).toFixed(2),
    };
  };
  const a = read(raw),
    b = read(phone);
  if (
    !a ||
    !b ||
    a.subtotal !== b.subtotal ||
    a.tax !== b.tax ||
    a.extra !== b.extra ||
    a.items.length !== b.items.length
  )
    return p;
  const norm = (s: string) =>
    s.toLowerCase().replace(/0/g, "o").replace(/1/g, "l");
  for (const [i, item] of a.items.entries()) {
    const other = b.items[i];
    if (
      item.amount !== other.amount ||
      item.quantity !== other.quantity ||
      norm(item.description) !== norm(other.description)
    )
      return p;
    if (
      (other.description.match(/\d/g) ?? []).length <
      (item.description.match(/\d/g) ?? []).length
    )
      item.description = other.description;
  }
  return {
    ...p,
    items: [
      ...a.items,
      { description: "Tax not included in item prices", amount: a.extra },
    ],
    subtotal: a.subtotal,
    tax: a.tax,
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(55, p.confidence),
  };
}

// A narrow two-reader fast path for menus with wrapped options. One reader
// prints the price after each title, the other on the preceding line.
// Require exact item order, options, receipt header, payment and arithmetic.
export function pairedOptionMenu(p: Bill, other?: Bill | null): Bill | null {
  if (
    !other ||
    !p.merchantName ||
    !p.billDate ||
    !p.total ||
    !p.subtotal ||
    !p.tax ||
    p.currency !== "USD" ||
    other.currency !== p.currency ||
    [p, other].some(
      (x) =>
        x.currencyWarning ||
        x.disputedSaleDate ||
        x.discount ||
        x.serviceCharge ||
        x.tip ||
        x.rounding ||
        x.participants.length ||
        x.splitAllocations.length,
    ) ||
    (other.total && cents(other.total) !== cents(p.total)) ||
    (other.billDate && other.billDate !== p.billDate)
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText)?.trim(),
    b = readLocalReceiptOcrText(other.receiptText)?.trim();
  if (
    !a ||
    !b ||
    a === b ||
    [a, b].some(
      (t) =>
        t.split("\n")[0] !== p.merchantName ||
        /\b(?:refund|void|tip|discount|gratuity|surcharge|change|credit applied)\b/i.test(
          t,
        ) ||
        validNumericReceiptDates(t).length ||
        getExplicitEvidenceDates(t).join() !== p.billDate!.slice(0, 10),
    )
  )
    return null;
  const lines = a.split("\n");
  const first = lines.findIndex((l) => /\$\d+\.\d\d/.test(l));
  if (
    first < 1 ||
    !lines
      .slice(0, first - 1)
      .some(
        (l, i) =>
          /^[a-z .'-]+, [A-Z]{2}$/i.test(l) &&
          /^\d{5}-\d{4}$/.test(lines[i + 1]) &&
          b.includes(l + "\n" + lines[i + 1]),
      )
  )
    return null;
  const tail = lines.slice(first),
    summary = tail.findIndex((l) => l.startsWith("Subtotal "));
  if (summary < 2 || tail.length !== summary + 5) return null;
  const [sub, tax, total, label, payment] = tail.slice(summary);
  const paid =
    /^((?:Visa|Mastercard|Amex) \d{4}(?: \(Contactless\))?) (\$\d+\.\d\d)$/i.exec(
      payment,
    );
  if (
    !paid ||
    label !== "Total" ||
    total !== paid[2] ||
    total !== "$" + p.total ||
    sub !== "Subtotal $" + p.subtotal ||
    tax !== "Sales Tax $" + p.tax ||
    cents(p.subtotal) + cents(p.tax) !== cents(p.total)
  )
    return null;
  const expected: string[] = [],
    items: Bill["items"] = [];
  let sum = 0;
  for (const l of tail.slice(0, summary)) {
    const m = /^(.+?) \$(\d+\.\d\d)$/.exec(l);
    if (m) {
      expected.push("$" + m[2], m[1]);
      if (/^here$/i.test(m[1]) && m[2] === "0.00" && l === tail[summary - 1])
        continue;
      if (
        !m[1].includes(" - ") ||
        receiptMetadataLine(m[1]) ||
        !(cents(m[2]) > 0)
      )
        return null;
      items.push({ description: m[1], amount: m[2] });
      sum += cents(m[2]);
    } else {
      const item = items.at(-1);
      if (
        !item ||
        !/^\p{L}[\p{L} ,&'-]{0,79}$/u.test(l) ||
        item.description.length + l.length > 490
      )
        return null;
      item.description += " " + l;
      expected.push(l);
    }
  }
  expected.push(
    "$" + p.subtotal,
    "Subtotal",
    "$" + p.tax,
    "Sales Tax",
    total,
    label,
    total,
    paid[1],
  );
  const witness = b.replace(/^\$O\.00$/gm, "$0.00").split("\n");
  const j = witness.findIndex((l) => l.includes("$"));
  if (
    j < 1 ||
    witness.slice(j).join("\n") !== expected.join("\n") ||
    sum !== cents(p.subtotal) ||
    items.length < 2
  )
    return null;
  return {
    ...p,
    items,
    deviceItemEvidence: other.receiptText,
    reviewOnlyItems: [],
    requiresReview: true,
    confidence: Math.min(60, p.confidence),
  };
}
