import { receiptNonMerchantText } from "../../shared/split-bill-experience";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  price,
  money,
  payable,
  key,
  minor,
  printedFields,
  extendPrintedHeading,
  offsetMenu,
} from "./receipt-balanced-columns";
// An independently read amount can recover a rejected table, but it cannot
// authorize a split. Retain the original evidence and require review.
export function corroboratedBreakdown(
  p: Bill,
  text: string,
  v?: Record<string, unknown>,
): Bill {
  if (
    !v ||
    p.currencyWarning ||
    p.currency === "MIXED" ||
    p.discount ||
    p.rounding ||
    v.discount ||
    !Array.isArray(v.line_items) ||
    !v.line_items.length ||
    !(Number(v.confidence_score) >= 75 && Number(v.confidence_score) <= 100)
  )
    return p;
  const total = minor(v.total);
  if (!total || (p.total && minor(p.total) !== total)) return p;
  const amounts = Array.from(
    text.matchAll(/(?:^|[^\d.,])(\d{1,7})[.,]\s*(\d\d)(?!\d)/g),
    (m) => Number(m[1]) * 100 + Number(m[2]),
  );
  const consume = (amount: number) => {
    const pos = amounts.indexOf(amount);
    if (pos < 0) return false;
    amounts.splice(pos, 1);
    return true;
  };
  if (
    (v.currency && p.currency && v.currency !== p.currency) ||
    !consume(total) ||
    /\b(?:refund|void|credit note|coupon|discount)\b/i.test(text)
  )
    return p;
  const printedTotals = text
    .split(/\r?\n/)
    .map((row) => row.trim().match(price))
    .filter((m) => m && payable.test(m[1].trim()));
  if (printedTotals.some((m) => Number(m![2]) * 100 + Number(m![3]) !== total))
    return p;
  const labels = key(text);
  const items: Bill["items"] = [];
  let sum = 0;
  for (const row of v.line_items) {
    const name =
      typeof row?.description === "string" ? row.description.trim() : "";
    const amount = minor(row?.amount);
    if (
      !name ||
      !amount ||
      !(
        Number(row.confidence_score) >= 65 &&
        Number(row.confidence_score) <= 100
      ) ||
      /^(?:sub.?total|total|cash|change|paid|card payment|tax|tip|service charge|balance|tender)\b/i.test(
        name,
      )
    )
      return p;
    const words: string[] = name.match(/[\p{L}]{3,}/gu) ?? [];
    if (
      !words.some((w) => labels.includes(key(w))) ||
      !consume(amount) ||
      /^(?:gcash|visa|mastercard|tender|payment|serial|invoice|balance|grand total|amount due)(?:\W|_|$)/i.test(
        name,
      )
    )
      return p;
    const q = Number(row.quantity ?? 1);
    if (!Number.isInteger(q) || q < 1 || q > 999) return p;
    if (row.unit_price != null && (minor(row.unit_price) ?? -1) * q !== amount)
      return p;
    items.push({
      description: q > 1 ? q + " × " + name : name,
      amount: money(amount),
    });
    sum += amount;
  }
  const subtotal = sum;
  for (const [field, description] of [
    ["service_charge", "Service Charge"],
    ["tip", "Tip"],
    ["tax", "Tax"],
  ]) {
    if (v[field] == null || v[field] === 0) continue;
    const amount = minor(v[field]);
    if (!amount) return p;
    if (
      field === "tax" &&
      sum === total &&
      minor(v.subtotal) === total - amount
    )
      continue;
    if (!consume(amount)) return p;
    items.push({ description, amount: money(amount) });
    sum += amount;
  }
  if (
    sum !== total ||
    (v.subtotal != null &&
      minor(v.subtotal) !== subtotal &&
      !(
        subtotal === total &&
        minor(v.tax) != null &&
        minor(v.subtotal) === total - minor(v.tax)!
      ))
  )
    return p;
  return {
    ...p,
    total: money(total),
    items,
    subtotal: money(subtotal),
    tax: null,
    serviceCharge: null,
    tip: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, p.confidence),
  };
}

export function reconcilePhotoEvidence(
  p: Bill,
  server: string,
  phone: string,
  v: Record<string, unknown>,
): Bill {
  if (
    p.invoiceSuggestion ||
    p.discount ||
    p.rounding ||
    p.currencyWarning ||
    p.currency === "MIXED"
  )
    return p;
  if (
    p.items.length > 150 ||
    server.length + phone.length > 50000 ||
    (Array.isArray(v.line_items) && v.line_items.length > 150)
  )
    return p;
  const text = server + "\n" + phone;
  if (/\b(?:refund|void|discount applied|coupon|balance forward)\b/i.test(text))
    return p;
  let fixed = printedFields(p, (phone + "\n" + server).trim(), v);
  if (fixed.merchantName && typeof v.merchant_raw === "string") {
    const extended =
      extendPrintedHeading(fixed.merchantName, phone, v.merchant_raw) ??
      fixed.merchantName;
    if (extended !== fixed.merchantName)
      fixed = {
        ...fixed,
        merchantName: extended,
        requiresReview: true,
        confidence: Math.min(60, fixed.confidence),
      };
  }
  // Restore a printed quantity only if the same label and extension occur
  // once in both reads and the unit price independently proves the count.
  if (
    Array.isArray(v.line_items) &&
    minor(v.total) === minor(p.total) &&
    minor(p.total)
  ) {
    const items = fixed.items.map((i) => {
      const same = (name: unknown, value: unknown) =>
        typeof name === "string" &&
        key(name) === key(i.description) &&
        minor(value) === minor(i.amount);
      const matches = (v.line_items as Record<string, unknown>[]).filter((r) =>
        same(r?.description, r?.amount),
      );
      if (
        matches.length !== 1 ||
        fixed.items.filter((j) => same(j.description, j.amount)).length !== 1
      )
        return i;
      const r = matches[0],
        q = Number(r.quantity),
        unit = minor(r.unit_price);
      if (
        !unit ||
        !Number.isInteger(q) ||
        q < 2 ||
        q > 99 ||
        unit * q !== minor(i.amount) ||
        /^\d+\s/.test(i.description) ||
        !(Number(r.confidence_score) >= 80)
      )
        return i;
      const supported = text
        .split("\n")
        .some(
          (l) =>
            key(l).includes(key(i.description)) &&
            l.includes(money(unit)) &&
            l.includes(money(unit * q)),
        );
      return supported
        ? {
            ...i,
            description: q + " × " + i.description.replace(/^[x×]\s+/i, ""),
          }
        : i;
    });
    if (items.some((i, k) => i !== fixed.items[k]))
      fixed = {
        ...fixed,
        items,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(65, fixed.confidence),
      };
  }
  if (minor(v.total) && minor(v.total) === minor(fixed.total)) {
    const items = fixed.items.map((i) =>
      recoverPrintedQuantity(agreedSpelling(i, server, phone), text),
    );
    if (items.some((i, k) => i !== fixed.items[k]))
      fixed = {
        ...fixed,
        items,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(60, fixed.confidence),
      };
  }
  const withOptions =
    minor(v.total) && minor(v.total) === minor(fixed.total)
      ? printedOptions(fixed.items, server)
      : fixed.items;
  if (withOptions.some((i, k) => i !== fixed.items[k]))
    fixed = {
      ...fixed,
      items: withOptions,
      requiresReview: true,
      itemAmountsNeedReview: true,
      confidence: Math.min(60, fixed.confidence),
    };
  const existing = p.items.reduce((s, i) => s + (minor(i.amount) ?? 0), 0);
  const charges = [p.tax, p.tip, p.serviceCharge].reduce(
    (s, i) => s + (minor(i) ?? 0),
    0,
  );
  if (
    p.items.length &&
    p.total &&
    (existing === minor(p.total) || existing + charges === minor(p.total))
  )
    return fixed;
  const recovered = corroboratedBreakdown(fixed, server, v);
  return recovered !== fixed
    ? recovered
    : corroboratedBreakdown(fixed, phone, v);
}

// Restore wrapped options lost by a visual read. Anchor on the unique extension,
// the last product word and the next priced row. Only attach short descriptions
// between two purchases, never headers, payment or summary text.
function printedOptions(items: Bill["items"], text: string) {
  const lines = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  return items.map((item, k) => {
    const next = items[k + 1],
      amount = minor(item.amount);
    if (
      !next ||
      !amount ||
      items.filter((j) => minor(j.amount) === amount).length !== 1
    )
      return item;
    const last = key(item.description.split(/\s+/).pop() ?? "");
    if (last.length < 5) return item;
    const anchors = lines.flatMap((s, i) => {
      const m = s.match(price);
      return m &&
        key(m[1]).endsWith(last) &&
        Number(m[2]) * 100 + Number(m[3]) === amount
        ? [i]
        : [];
    });
    if (anchors.length !== 1) return item;
    const options: string[] = [];
    for (const s of lines.slice(anchors[0] + 1, anchors[0] + 5)) {
      const m = s.match(price);
      if (m) {
        if (
          !options.length ||
          Number(m[2]) * 100 + Number(m[3]) !== minor(next.amount) ||
          key(m[1]) !== key(next.description)
        )
          return item;
        return {
          ...item,
          description: [item.description, ...options].join(" "),
        };
      }
      if (
        !/^[\p{L}][\p{L} '’-]{1,30}$/u.test(s) ||
        /\b(?:tax|fee|total|subtotal|guest|paid|cash|balance|card|visa|payment|table|order|server|discount|tip|change|thank|service|tender|qty|description|amount|price)\b/i.test(
          s,
        )
      )
        return item;
      options.push(s);
    }
    return item;
  });
}

export function retainOffsetMenu(
  p: Bill,
  phone: Bill | undefined,
  lines: import("../../shared/device-text-evidence").OpticalTextLine[],
  server: string,
  v: Record<string, unknown>,
): Bill {
  if (
    !phone ||
    !phone.requiresReview ||
    !phone.itemAmountsNeedReview ||
    !phone.total ||
    !phone.billDate ||
    !phone.merchantName ||
    p.currency !== phone.currency ||
    p.currencyWarning ||
    p.invoiceSuggestion ||
    p.discount ||
    p.rounding ||
    p.serviceCharge ||
    p.tip ||
    (p.total && minor(p.total) !== minor(phone.total)) ||
    minor(v.total) !== minor(phone.total) ||
    key(String(v.merchant_raw ?? "")) !== key(phone.merchantName) ||
    String(v.transaction_date ?? "").slice(0, 10) !==
      phone.billDate.slice(0, 10) ||
    (p.billDate && p.billDate.slice(0, 10) !== phone.billDate.slice(0, 10)) ||
    (v.currency && v.currency !== p.currency) ||
    v.discount ||
    v.tip ||
    v.service_charge ||
    !(Number(v.confidence_score) >= 75)
  )
    return p;
  const rebuilt = offsetMenu({ ...phone, total: null }, lines);
  if (
    !rebuilt ||
    minor(rebuilt.subtotal) !== minor(v.subtotal) ||
    minor(rebuilt.total) !== minor(v.total) ||
    minor(rebuilt.items.at(-1)?.amount) !== minor(v.tax)
  )
    return p;
  const summaryMatches = (pattern: RegExp, value: unknown) => {
    const matches = server
      .split(/\r?\n/)
      .map((l) => l.trim().match(price))
      .filter((m) => m && pattern.test(m[1].trim()));
    return (
      matches.length === 1 &&
      Number(matches[0]![2]) * 100 + Number(matches[0]![3]) === minor(value)
    );
  };
  if (
    !summaryMatches(/^subtotal$/i, v.subtotal) ||
    !summaryMatches(/^tax$/i, v.tax) ||
    !summaryMatches(/^total$/i, v.total)
  )
    return p;
  const sum = p.items.reduce((s, i) => s + (minor(i.amount) ?? 0), 0);
  if (
    p.total &&
    p.items.length &&
    (sum === minor(p.total) || sum + (minor(p.tax) ?? 0) === minor(p.total))
  )
    return p;
  return {
    ...p,
    merchantName: phone.merchantName,
    billDate: phone.billDate,
    items: rebuilt.items,
    total: rebuilt.total,
    subtotal: rebuilt.subtotal,
    tax: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, p.confidence),
  };
}

function recoverPrintedQuantity(item: Bill["items"][number], text: string) {
  const name = key(item.description),
    value = minor(item.amount);
  if (!value || !name || /^\d+\s/.test(item.description)) return item;
  const counts = new Set<number>();
  for (const line of text.split("\n")) {
    const m = line
      .trim()
      .match(/^(\d{1,2})\s+(.*?)\s+(?:(\d+\.\d\d)\s+)?[$£€]?(\d+\.\d\d)$/);
    if (!m || key(m[2]) !== name || minor(m[4]) !== value) continue;
    if (m[3] && Number(m[1]) * minor(m[3])! !== value) return item;
    counts.add(Number(m[1]));
  }
  const [q] = counts;
  if (
    counts.size !== 1 ||
    q < 2 ||
    !/(?:\bqty\b|\bquantity\b|\b[oq]ty\b|\bprice amt)/i.test(text)
  )
    return item;
  return {
    ...item,
    description: q + " × " + item.description.replace(/^[x×]\s+/i, ""),
  };
}

// Weighted groceries often put a bare weight on its own line. Only recover
// the basket when both scans agree on every description and extension in
// order, and the register and card totals independently match the sum.
function weightedBasket(text: string) {
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const end = rows.findIndex((r) => /^TL\s+\$/i.test(r));
  if (
    end < 0 ||
    !/^CREDIT\s+\$/i.test(rows[end + 1] ?? "") ||
    /discount|refund|void|coupon|change|tax|deposit/i.test(text)
  )
    return null;
  const dollar = (s: string) => {
    const m = s.match(/\$(\d+)\.\s*(\d\d)$/);
    return m ? minor(m[1] + "." + m[2]) : null;
  };
  const total = dollar(rows[end]);
  if (!total || dollar(rows[end + 1]) !== total) return null;
  const start = rows.findIndex((r) => /^REG\s+\d/i.test(r));
  if (start < 1 || start >= end) return null;
  const items: Bill["items"] = [];
  let sum = 0,
    weights = 0;
  for (let i = start + 1; i < end; i++) {
    const row = rows[i];
    if (/^\d+$/.test(row)) continue;
    if (/^\d{1,3}\.\s*\d\d$/.test(row)) {
      weights++;
      continue;
    }
    const amount = dollar(row);
    if (!amount) return null;
    let description = row
      .split("$")[0]
      .trim()
      .replace(/^\d+\s+/, "");
    if (!description && i + 1 < end) description = rows[++i];
    if (
      !/^[\p{L}][\p{L} '&.-]{1,60}$/u.test(description) ||
      /\b(total|cash|payment|credit|paid|balance|tender|card)\b/i.test(
        description,
      )
    )
      return null;
    items.push({ description, amount: money(amount) });
    sum += amount;
  }
  if (sum !== total || weights < 2 || items.length < 4) return null;
  return {
    items,
    total: money(total),
    header: key(rows.slice(0, start).join("")),
  };
}

export function crossRegister(
  p: Bill,
  server: string,
  phone: string,
  v: Record<string, unknown>,
): Bill {
  if (
    !phone ||
    !server ||
    phone === server ||
    p.invoiceSuggestion ||
    p.currencyWarning ||
    p.currency === "MIXED" ||
    p.discount ||
    p.rounding ||
    p.serviceCharge ||
    p.tip ||
    v.discount ||
    v.service_charge ||
    v.tip ||
    !(Number(v.confidence_score) >= 75) ||
    (v.currency && v.currency !== p.currency) ||
    !minor(v.total) ||
    (p.total && minor(p.total) !== minor(v.total))
  )
    return p;
  const name = typeof v.merchant_raw === "string" ? v.merchant_raw.trim() : "";
  const date = String(v.transaction_date ?? "").slice(0, 10);
  if (
    !name ||
    receiptNonMerchantText(name, server) ||
    !/^20\d\d-\d\d-\d\d$/.test(date) ||
    !(Date.parse(date) <= Date.now() + 86400000) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    (p.billDate && p.billDate.slice(0, 10) !== date)
  )
    return p;
  const complete =
    p.items.length &&
    p.total &&
    p.items.reduce((a, i) => a + (minor(i.amount) ?? 0), 0) +
      (minor(p.tax) ?? 0) ===
      minor(p.total);
  if (complete && p.billDate) return p;
  const review = {
    ...p,
    merchantName: name,
    billDate: date + "T00:00:00.000Z",
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, p.confidence),
  };
  const a = weightedBasket(server),
    b = weightedBasket(phone);
  if (
    a &&
    b &&
    a.header.startsWith(key(name)) &&
    b.header.startsWith(key(name)) &&
    a.total === b.total &&
    minor(a.total) === minor(v.total) &&
    !p.tax &&
    !v.tax &&
    a.items.length === b.items.length &&
    a.items.every(
      (i, k) =>
        i.amount === b.items[k].amount &&
        key(i.description) === key(b.items[k].description),
    )
  ) {
    const [y, m, d] = date.split("-");
    const stamp = "REG " + m + "-" + d + "-" + y;
    if (server.includes(stamp) && phone.includes(stamp))
      return complete
        ? review
        : { ...review, items: a.items, total: a.total, subtotal: a.total };
  }
  // The image reader may misread a unit price. Use the second transcript
  // only when every product agrees by name and the printed subtotal,
  // tax, cash less change and payable all independently reconcile.
  if (complete) return p;
  const header = server
    .trim()
    .split("\n")[0]
    .replace(/\s*#\s*\d+$/, "");
  if (
    key(header) !== key(name) ||
    !Array.isArray(v.line_items) ||
    !v.line_items.length ||
    !minor(v.tax) ||
    !minor(v.subtotal) ||
    /refund|coupon|discount|void|deposit/i.test(server + "\n" + phone)
  )
    return p;
  const [year, month, day] = date.split("-");
  const stamp = Number(month) + "/" + Number(day) + "/" + year;
  if (Number(day) <= 12 || !server.includes(stamp) || !phone.includes(stamp))
    return p;
  const printed = (label: RegExp) => {
    const matches = server
      .split("\n")
      .map((s) => s.trim().match(price))
      .filter((m) => m && label.test(m[1].trim()));
    return matches.length === 1
      ? Number(matches[0]![2]) * 100 + Number(matches[0]![3])
      : null;
  };
  const subtotal = printed(/^subtotal$/i),
    total = printed(/^total$/i),
    cash = printed(/^cash$/i),
    change = printed(/^change$/i);
  if (
    (p.tax && minor(p.tax) !== minor(v.tax)) ||
    !subtotal ||
    !total ||
    !cash ||
    change === null ||
    cash - change !== total ||
    minor(v.total) !== total ||
    minor(v.subtotal) !== subtotal ||
    subtotal + (minor(v.tax) ?? -1) !== total ||
    !/^tax\s*$/im.test(server)
  )
    return p;
  const items: Bill["items"] = [];
  for (const row of phone.split(/\r?\nsubtotal\b/i)[0].split("\n")) {
    const match = row.trim().match(/^1\s+(.+?)\s+\$?(\d+\.\d\d)$/);
    if (match) items.push({ description: match[1], amount: match[2] });
  }
  const visual = v.line_items;
  if (
    items.length < 2 ||
    items.length !== visual.length ||
    items.some(
      (i, k) =>
        key(i.description) !== key(String(visual[k]?.description ?? "")) ||
        Number(visual[k]?.quantity ?? 1) !== 1,
    ) ||
    items.reduce((s, i) => s + minor(i.amount)!, 0) !== subtotal
  )
    return p;
  return {
    ...review,
    items,
    subtotal: money(subtotal),
    tax: money(total - subtotal),
    total: money(total),
  };
}

// A visual transcription can misread a letter even when both OCR engines
// agree. Only repair one glyph on a unique, independently priced row.
function agreedSpelling(
  item: Bill["items"][number],
  server: string,
  phone: string,
) {
  const amount = minor(item.amount);
  if (!amount || !phone || !server || server === phone) return item;
  const names = (text: string) =>
    text.split("\n").flatMap((l) => {
      const m = l.trim().match(price);
      if (!m || Number(m[2]) * 100 + Number(m[3]) !== amount) return [];
      const label = m[1].trim().replace(/^1(?:\s+|[<«]+\s*)/, "");
      return /^(?:cash|total|payment|change|tax|visa|balance|tender|subtotal|card|tip|service charge)\b/i.test(
        label,
      )
        ? []
        : [label];
    });
  const a = names(server),
    b = names(phone);
  if (a.length !== 1 || b.length !== 1) return item;
  const expected = key(a[0]),
    other = key(b[0]),
    current = key(item.description);
  if (
    expected.length < 5 ||
    current.length !== expected.length ||
    !(
      other === expected ||
      (/^1\d+[x×]/i.test(b[0]) && other === "1" + expected)
    )
  )
    return item;
  const diffs = [...expected].filter((c, i) => c !== current[i]);
  if (
    diffs.length !== 1 ||
    expected.replace(/\D/g, "") !== current.replace(/\D/g, "")
  )
    return item;
  return { ...item, description: a[0] };
}
