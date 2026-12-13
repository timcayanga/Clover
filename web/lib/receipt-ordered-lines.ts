import { singlePrintedPurchaseDate, suggestedUSPurchaseDate, weekdayRegisterDate } from "./receipt-date-evidence";
import { readGuestCheck } from "./receipt-tax-columns";
import type { ReceiptPreviewResult } from "./split-bill";
import type { OpticalTextLine } from "../../shared/device-text-evidence";
import {
  hasConflictingReceiptTotalReading,
  receiptDateDisagreements,
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const cents = (s: string) => Math.round(Number(s) * 100);
const money = (n: number) => (n / 100).toFixed(2);
type Bill = ReceiptPreviewResult;
function review(p: Bill, patch: Partial<Bill>): Bill {
  return {
    ...p,
    ...patch,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Each printed price must have a distinct partner in the existing basket.
// Attach only recognizable continuations. Never carry text across the footer.
export function restorePrintedDescriptions(p: Bill): Bill {
  if (
    !p.total ||
    !p.items.length ||
    p.items.length > 150 ||
    p.splitAllocations.length ||
    p.participants.length
  )
    return p;
  const text = readLocalReceiptOcrText(p.receiptText) ?? p.receiptText;
  // A table/check identifier occasionally appears before a complete basket.
  // Remove it only when all remaining amounts account for the printed due.
  const first = p.items[0];
  if (
    /^t(?:able|b[l1])\b.*\bch(?:ec)?k\b.*\bg(?:ue)?st\b/i.test(
      first.description,
    ) &&
    !p.tax &&
    !p.tip &&
    !p.discount &&
    !p.rounding &&
    (!p.serviceCharge ||
      p.items.some(
        (i) =>
          i.amount === p.serviceCharge &&
          /delivery charge$/i.test(i.description),
      )) &&
    p.items.length > 1 &&
    p.items.slice(1).every((item) => Number(item.amount) > 0) &&
    p.items.slice(1).reduce((sum, item) => sum + cents(item.amount!), 0) ===
      cents(p.total) &&
    text
      .split(/\r?\n/)
      .some(
        (row) =>
          /^amount due +\$?\d+\.\d\d$/i.test(row) &&
          cents(row.replace(/^amount due +\$?/i, "")) === cents(p.total!),
      )
  ) {
    return restorePrintedDescriptions(
      review(p, {
        items: p.items.slice(1),
        subtotal: p.total,
        serviceCharge: null,
      }),
    );
  }
  const rows = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const end = rows.findIndex((s) =>
    /^(?:sub[ /-]?(?:total|tt1)|amount due|sales tax|total due|grand total|total)\b/i.test(
      s,
    ),
  );
  if (end < 1) return p;
  const prices = rows
    .slice(0, end)
    .flatMap((s, i) => {
      const m = /^(?:1 +)?(.+?) +\$?(\d{1,6}\.\d\d)$/.exec(s);
      return m ? [{ i, name: m[1], amount: cents(m[2]) }] : [];
    })
    .slice(-p.items.length);
  if (
    prices.length !== p.items.length ||
    prices.some((v, i) => v.amount !== cents(p.items[i].amount ?? "NaN"))
  )
    return p;
  const items = p.items.map((i) => ({ ...i }));
  let changed = false;
  for (let i = 0; i < prices.length; i++) {
    const { name, amount, i: start } = prices[i],
      old = items[i].description;
    const next = prices[i + 1];
    const tail = rows
      .slice(start + 1, next?.i ?? end)
      .map((s) => s.replace(/^[-•] +/, ""));
    if (
      !amount ||
      tail.length > 4 ||
      tail.some(
        (s) =>
          s.length > 50 ||
          /\d[.,]\d\d|[:@#]|\b(?:cash|payment|table|order|total|tax|server|tip|card|change|discount|paid|balance|tel|receipt)\b/i.test(
            s,
          ),
      )
    )
      continue;
    const prefix = key(old) === key(name);
    const shifted =
      i > 0 &&
      key(old) === key(rows[start - 1] + " 1 " + name) &&
      key(items[i - 1].description).endsWith(key(rows[start - 1]));
    if (!prefix && !shifted) continue;
    const modifier = tail.every(
      (s, j) =>
        /^(?:no|con|sin|extra|sub|medium|rare|well done|sauce|on the side|shake|bacon)\b/i.test(
          s,
        ) ||
        (j > 0 && /^copa\b/i.test(s)) ||
        (j === 0 && /\bw\/$/i.test(name) && /^\d+ +[a-z]/i.test(s)),
    );
    const wrapped =
      tail.length === 1 &&
      !!next &&
      key(items[i + 1].description) === key(tail[0] + " 1 " + next.name);
    if (tail.length && !modifier && !wrapped) continue;
    const description = [name, ...tail].join(" ");
    if (description.length <= 150 && key(description) !== key(old)) {
      items[i].description = description;
      changed = true;
    }
  }
  // A free base followed immediately by a priced size is one product.
  for (let i = prices.length - 1; i > 0; i--) {
    const size = prices[i],
      base = prices[i - 1];
    if (
      base.amount !== 0 ||
      !size.amount ||
      size.i !== base.i + 1 ||
      !/^(?:sm|md|lg|small|medium|large)$/i.test(size.name) ||
      key(items[i].description) !== key(size.name) ||
      key(items[i - 1].description) !== key(base.name) ||
      !/^1 +/.test(rows[base.i]) ||
      /^\d/.test(rows[size.i]) ||
      (items[i].quantity ?? 1) !== 1 ||
      (items[i - 1].quantity ?? 1) !== 1
    )
      continue;
    items.splice(i - 1, 2, { ...items[i], description: base.name });
    changed = true;
  }
  return changed ? review(p, { items }) : p;
}

// A tilted receipt can put a price nearer the next label than its own.
// Use parallel columns only when every quantity, price and summary matches.
export function orderedSingleUnits(lines: OpticalTextLine[]) {
  const byY = (a: OpticalTextLine, b: OpticalTextLine) => a.box[1] - b.box[1];
  const labels = lines
    .filter((l) => /^1 +(?=.*[a-z])/i.test(l.text.trim()))
    .sort(byY);
  const prices = lines
    .filter((l) => /^\$?\d{1,6}\.\d\d$/.test(l.text.trim()))
    .sort(byY);
  if (
    labels.length < 3 ||
    prices.length !== labels.length + 3 ||
    labels.length > 120
  )
    return null;
  if (
    lines.some((l) =>
      /\b(?:refund|void|credit|tip|gratuity|service charge|change|discount|deposit|partial|unpaid|cash)\b/i.test(
        l.text,
      ),
    )
  )
    return null;
  const footer = [
    /^sub[ -]?total:?$/i,
    /^(?:sales )?tax:?$/i,
    /(?:^|\s|\d[ap])total:?$/i,
  ].map((pattern, i) =>
    lines.filter(
      (l) => pattern.test(l.text.trim()) && (i !== 2 || !/sub/i.test(l.text)),
    ),
  );
  if (footer.some((f) => f.length !== 1)) return null;
  const names = labels.concat(footer.map((f) => f[0]));
  const left = (l: OpticalTextLine) => l.box[0];
  const center = (l: OpticalTextLine) => (l.box[1] + l.box[3]) / 2;
  if (
    names.some((l, i) => i > 0 && center(l) <= center(names[i - 1])) ||
    Math.min(...prices.map(left)) <= Math.max(...labels.map(left))
  )
    return null;
  const shifts = names.map((l, i) => center(l) - center(prices[i]));
  const typical = shifts.slice().sort((a, b) => a - b)[
    Math.floor(shifts.length / 2)
  ];
  if (
    Math.abs(typical) > 0.13 ||
    shifts.some(
      (d, i) =>
        Math.abs(d - typical) >
        Math.max(0.025, 1.6 * (prices[i].box[3] - prices[i].box[1])),
    )
  )
    return null;
  const values = prices.map((l) => cents(l.text.trim().replace("$", "")));
  const [base, tax, total] = values.splice(labels.length);
  if (
    !base ||
    !tax ||
    base + tax !== total ||
    values.reduce((a, b) => a + b, 0) !== base
  )
    return null;
  const items = labels.map((l, i) => ({
    description: l.text.trim().replace(/^1 +/, ""),
    amount: money(values[i]),
    quantity: 1,
    unitPrice: money(values[i]),
  }));
  if (
    items.some((i) =>
      /\b(?:table|check|total|payment|visa|mastercard|tax|order|guest)\b/i.test(
        i.description,
      ),
    )
  )
    return null;
  return { items, subtotal: money(base), tax: money(tax), total: money(total) };
}

export function recoverOrderedColumns(p: Bill, phone?: Bill | null) {
  if (
    !phone ||
    phone.currency !== p.currency ||
    p.currency !== "USD" ||
    p.currencyWarning ||
    phone.currencyWarning ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.tip ||
    p.discount ||
    p.rounding ||
    p.serviceCharge
  )
    return p;
  const text = readLocalReceiptOcrText(p.receiptText) ?? p.receiptText;
  if (
    classifyUnsettledPurchaseDocument(text) ||
    hasConflictingCashSettlement(text)
  )
    return p;
  const check = orderedSingleUnits(
    readReceiptOpticalEvidence(phone.receiptText),
  );
  if (
    !check ||
    (p.total && p.total !== check.total) ||
    (phone.total && phone.total !== check.total)
  )
    return p;
  const amounts: string[] = text.match(/\b\d+\.\d\d\b/g) ?? [];
  if (
    ![check.subtotal, check.tax, check.total].every((v) => amounts.includes(v))
  )
    return p;
  if (
    (p.subtotal && p.subtotal !== check.subtotal) ||
    (p.tax && p.tax !== check.tax)
  )
    return p;
  const words = key(text.replace(/\d+\.\d\d/g, ""));
  let cursor = 0;
  for (const item of check.items) {
    const name = key(item.description);
    const at = words.indexOf(name, cursor);
    if (!name || at < 0) return p;
    cursor = at + name.length;
  }
  if (
    p.items.length === check.items.length &&
    p.items.every((v, i) => v.amount === check.items[i].amount)
  )
    return p;
  return review(p, { ...check, deviceItemEvidence: phone.receiptText });
}

// The two OCR engines must independently agree, including multiplicity.
// Keep the result editable and subject to the normal review gate.
// A unit price is not another purchase. Only collapse explicit count @ price
// annotations when the printed extension proves the multiplication.
function unitExtension(label: string, amount: string | null) {
  const m = /^(.+?)\s*\((\d{1,3})\s*@\s*\$?(\d+\.\d\d)\)$/.exec(label);
  if (
    !m ||
    !amount ||
    Number(m[2]) < 1 ||
    Number(m[2]) * cents(m[3]) !== cents(amount)
  )
    return null;
  return { description: m[1], quantity: Number(m[2]), unitPrice: m[3] };
}

// Only tolerate one optical glyph inside a word after both reads have
// independently proved the full price sequence. Never fold SKU digits,
// quantities or short labels. For two plausible letters require the same
// spelling elsewhere on the phone receipt.
function sameBasketDescription(
  server: string,
  phone: string,
  phoneText: string,
) {
  if (key(server) === key(phone)) return true;
  const words = (s: string): string[] =>
    s.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const a = words(server),
    b = words(phone);
  if (a.length !== b.length) return false;
  const differences = a.flatMap((word, i) =>
    word === b[i] ? [] : [[word, b[i]]],
  );
  if (differences.length !== 1) return false;
  const [expected, seen] = differences[0];
  if (!/^[a-z]{5,}$/.test(expected) || expected.length !== seen.length)
    return false;
  const changed = [...expected].flatMap((c, i) => (c === seen[i] ? [] : [i]));
  if (changed.length !== 1 || changed[0] < 2) return false;
  const i = changed[0];
  if (expected[i] === "l" && seen[i] === "1" && expected[i - 1] === "l")
    return true;
  return (
    expected[i] === "m" &&
    seen[i] === "n" &&
    words(phoneText).includes(expected)
  );
}

export function matchingPrintedBasket(server: Bill, phone?: Bill | null) {
  if (
    !phone ||
    phone === server ||
    !server.merchantName ||
    !server.billDate ||
    !server.total ||
    server.currency !== phone.currency ||
    server.merchantName !== phone.merchantName ||
    server.billDate !== phone.billDate ||
    server.total !== phone.total ||
    server.serviceCharge ||
    phone.serviceCharge ||
    server.currency === "MIXED"
  )
    return null;
  const normalize = (text: string) =>
    text
      .replace(/(^|\s)S(?=\d+[.,] *\d\d\b)/g, "$1$")
      .replace(/(\d)[,] *(\d\d)\b/g, "$1.$2")
      .replace(/(\d)\. +(\d\d)\b/g, "$1.$2");
  let basket = server;
  if (
    !server.tax ||
    !phone.tax ||
    server.subtotal !== phone.subtotal ||
    server.items.length !== phone.items.length
  ) {
    const raw = readLocalReceiptOcrText(server.receiptText);
    if (!raw || server.currency !== "USD") return null;
    const check = readGuestCheck(normalize(raw));
    if (
      !check ||
      check.total !== server.total ||
      check.serviceCharge ||
      [server, phone].some((b) => b.tax && b.tax !== check.tax)
    )
      return null;
    // Ignore only an obviously inflated subtotal polluted by register IDs.
    if (
      [server, phone].some(
        (b) =>
          b.subtotal &&
          b.subtotal !== check.subtotal &&
          cents(b.subtotal) <= cents(check.total),
      )
    )
      return null;
    basket = { ...server, ...check };
  }
  if (
    !basket.subtotal ||
    !basket.total ||
    !basket.tax ||
    basket.items.length < 2 ||
    basket.items.length !== phone.items.length ||
    (phone.tax && basket.tax !== phone.tax) ||
    (phone.subtotal &&
      cents(phone.subtotal) <= cents(basket.total) &&
      basket.subtotal !== phone.subtotal)
  )
    return null;
  if (
    cents(basket.subtotal) + cents(basket.tax) !== cents(basket.total) ||
    basket.items.reduce((s, i) => s + cents(i.amount ?? "NaN"), 0) !==
      cents(basket.subtotal)
  )
    return null;
  for (const b of [basket, phone]) {
    if (
      b.currencyWarning ||
      b.tip ||
      b.discount ||
      b.serviceCharge ||
      b.rounding ||
      b.participants.length ||
      b.splitAllocations.length ||
      b.reviewOnlyItems?.length
    )
      return null;
    const text = readLocalReceiptOcrText(b.receiptText);
    if (
      !text ||
      classifyUnsettledPurchaseDocument(text) ||
      hasConflictingCashSettlement(text) ||
      /\b(?:void|refund|tip|gratuity|discount|deposit|change|service charge|partial|unpaid|balance forward|comped)\b/i.test(
        text,
      )
    )
      return null;
    if (
      !text
        .split(/\r?\n/)
        .slice(0, 5)
        .some((l) => key(l) === key(server.merchantName!))
    )
      return null;
    const lines = readReceiptOpticalEvidence(b.receiptText);
    if (
      hasConflictingReceiptTotalReading(lines) ||
      receiptDateDisagreements(lines).length
    )
      return null;
    // Some registers repeat the payable as Balance Due. Ignore that echo
    // only after checking it against both reads. Keep conflicting values.
    const normalized = normalize(text);
    const balance = /^ *balance due *:? *\$?(\d+\.\d\d) *$/gim;
    const echoes = Array.from(normalized.matchAll(balance));
    if (
      echoes.length &&
      !/^ *total *:? *\$?\d+\.\d\d *$/im.test(
        normalized.slice(0, echoes[0].index),
      )
    )
      return null;
    if (echoes.some((m) => m[1] !== basket.total)) return null;
    const withoutEcho = normalized.replace(balance, "");
    const extensions = withoutEcho.replace(
      /^(.+\)) +(\d+\.\d\d) *$/gm,
      (row, label, amount) => (unitExtension(label, amount) ? amount : row),
    );
    const values = extensions.match(/\b\d+\.\d\d\b/g) ?? [];
    const needsWitness = echoes.length > 0 || extensions !== withoutEcho;
    const witnessed = needsWitness
      ? witnessedPriceColumn(
          normalized,
          basket.items,
          basket.subtotal,
          basket.tax,
          basket.total,
        )
      : null;
    const expected = [
      ...basket.items.map((i) => i.amount),
      basket.subtotal,
      basket.tax,
      basket.total,
    ];
    if (
      expected.some((v) => !v || cents(v) <= 0) ||
      values.length !== expected.length ||
      values.some((v, i) => v !== expected[i]) ||
      !/sub[ -]?t *o *t *a *l/i.test(text) ||
      !/\btax\b/i.test(text) ||
      !/\btotal\b/i.test(text) ||
      (needsWitness &&
        (!witnessed ||
          witnessed.items.some(
            (item, i) => item.description !== basket.items[i].description,
          )))
    )
      return null;
    for (let i = 0; i < b.items.length; i++) {
      const a = basket.items[i],
        v = b.items[i];
      const units = unitExtension(normalize(v.description), v.amount);
      if (
        (units &&
          ((v.quantity != null && v.quantity !== units.quantity) ||
            (v.unitPrice != null && v.unitPrice !== units.unitPrice))) ||
        !key(v.description) ||
        !sameBasketDescription(a.description, v.description, text) ||
        a.amount !== v.amount ||
        (a.quantity ?? 1) !== (v.quantity ?? 1) ||
        !key(text).includes(key(v.description)) ||
        /\b(?:total|tax|cash|payment|table|order|card|check|server)\b/i.test(
          v.description,
        )
      )
        return null;
    }
  }
  const items = basket.items.map((item) => {
    const units = unitExtension(normalize(item.description), item.amount);
    return units ? { ...item, ...units } : item;
  });
  return review(basket, { items, deviceItemEvidence: phone.receiptText });
}
// A takeout service label can appear between the last item and a repeated
// subtotal. Require the printed tax rate and payable as independent checks.
export function singleTakeout(p: Bill) {
  if (
    p.total ||
    p.currency !== "USD" ||
    p.currencyWarning ||
    p.tip ||
    p.discount ||
    p.serviceCharge ||
    p.rounding ||
    p.participants.length ||
    p.splitAllocations.length
  )
    return p;
  const text = readLocalReceiptOcrText(p.receiptText) ?? p.receiptText;
  if (
    classifyUnsettledPurchaseDocument(text) ||
    hasConflictingCashSettlement(text) ||
    /\b(?:refund|void|discount|tip|deposit|grand total|balance due)\b/i.test(
      text,
    )
  )
    return p;
  const m =
    /^([^\n]{2,60}?) +\$?(\d+\.\d\d)\n([a-z][a-z /-]{1,60})\n(?:counter[- ]+)?take[- ]?out\n\$?(\d+\.\d\d)\ntax +(\d+(?:\.\d+)?)%\n\$?(\d*\.?\d\d)\namount due\n\$?(\d+\.\d\d)$/im.exec(
      text,
    );
  if (
    !m ||
    (text.match(/\bamount due\b/gi) ?? []).length !== 1 ||
    !/[a-z]/i.test(m[1])
  )
    return p;
  const base = cents(m[2]),
    tax = m[6].includes(".") ? cents(m[6]) : Number(m[6]);
  if (
    !base ||
    !tax ||
    base !== cents(m[4]) ||
    Math.round((base * Number(m[5])) / 100) !== tax ||
    base + tax !== cents(m[7])
  )
    return p;
  return review(p, {
    items: [{ description: m[1] + " " + m[3], amount: m[2] }],
    subtotal: m[2],
    tax: money(tax),
    total: m[7],
  });
}

// Recover a damaged local basket only when the visual reader's ordered
// prices and names can be traced back to distinct printed rows. Tax may be
// split across jurisdictions. Tender and change never count as purchases.
export function verifiedTaxBasket(
  text: string,
  items: Bill["items"],
  total: string,
  tax: string,
  subtotal: string | null,
) {
  // Suggested percentages following the payable are not charged tips.
  text = text.replace(
    /^(?:tip not included|suggested gratuity|(?:sugg|egg|eg)ested tip)(?=[^\n]*%|\n\d+%)[\s\S]*$/im,
    (tail) => (/\b(?:total|paid|balance|amount due)\b/i.test(tail) ? tail : ""),
  );
  text = text
    .replace(
      /^(subtotal|sale[s]? tax|total) *:? *\n[$S]?(\d+\.\d\d)$/gim,
      "$1 $2",
    )
    .replace(/^sale tax /gim, "Sales Tax ")
    .replace(/^original ttl +/gim, "Subtotal ")
    .replace(/^TA\.X /gim, "Tax ")
    .replace(/^CG (?=\$?\d)/gim, "Change ")
    .replace(/^\d{1,2}\/\d{1,2} +\d{1,2}:\d\d +(?=total\b)/gim, "")
    .replace(/^sub total: +(\d+\.\d\d)\n(total *: +(\1))$/im, "$2");
  if (
    !items.length ||
    items.length > 120 ||
    cents(tax) <= 0 ||
    classifyUnsettledPurchaseDocument(text) ||
    /\b(?:void|refund|deposit|partial|discount|coupon|gratuity|service charge|unpaid|balance forward|complimentary)\b/i.test(
      text,
    )
  )
    return null;
  const rows = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const due = rows.flatMap((s, i) => {
    const m =
      /^(?:\d{1,2}:\d{1,2}[ap]m +)?(?:total(?: due)?|amount due|drive thru|payment) *:? *\$?(\d+\.\d\d)$/i.exec(
        s,
      );
    return m ? [{ i, value: m[1] }] : [];
  });
  if (due.length !== 1 || cents(due[0].value) !== cents(total)) return null;
  const base = cents(total) - cents(tax);
  if (
    base <= 0 ||
    (subtotal && cents(subtotal) !== base) ||
    items.reduce((a, b) => a + cents(b.amount ?? "NaN"), 0) !== base
  )
    return null;
  const before = rows.slice(0, due[0].i);
  const priced = before.flatMap((s, i) => {
    const m = /^(.+?) +\$?(\d+\.\d\d)$/.exec(s);
    return m ? [{ i, label: m[1], amount: cents(m[2]) }] : [];
  });
  const taxes = priced.filter((v) =>
    /^(?:(?:[A-Z]{2,5} +)?(?:sales )?tax(?: *\(\d+(?:\.\d+)?%\)| +\d+)?|ta%|[A-Z]{2} sales|restaurant) *:?$/i.test(
      v.label,
    ),
  );
  if (!taxes.length || taxes.reduce((s, v) => s + v.amount, 0) !== cents(tax))
    return null;
  const summaries = priced.filter((v) =>
    /^(?:(?:food|bar) +)?sub[ -]?total *:?$|^(?:net total|amount) *:?$/i.test(
      v.label,
    ),
  );
  if (summaries.length && summaries.reduce((s, v) => s + v.amount, 0) !== base)
    return null;
  const cash = text.match(/^cash(?: tendered)? *:? *\$?(\d+\.\d\d)$/im);
  const change = text.match(/^change(?: due)? *:? *-?\$?(\d+\.\d\d)$/im);
  if (cash && cents(cash[1]) - cents(change?.[1] ?? "0") !== cents(total))
    return null;
  if (!cash && change && cents(change[1]) !== 0) return null;
  for (const match of text.matchAll(
    /^(?:etender credit|received|balance due) *:? *\$?(\d+\.\d\d)$/gim,
  )) {
    if (cents(match[1]) !== cents(total)) return null;
  }
  const footer = Math.min(...[...summaries, ...taxes].map((v) => v.i));
  if (
    priced.some(
      (v) => v.i >= footer && !summaries.includes(v) && !taxes.includes(v),
    )
  )
    return null;
  const card = priced.filter((v) =>
    /^(?:visa|mastercard|amex)$/i.test(v.label),
  );
  if (card.length && (card.length !== 1 || card[0].amount !== cents(total)))
    return null;
  const goods = priced.filter(
    (v) =>
      v.i < footer &&
      !card.includes(v) &&
      !/^(?:cash|food|[1l]iquor) *:?$/i.test(v.label),
  );
  if (goods.length !== items.length) return null;
  if (
    !summaries.length &&
    !cash &&
    !new RegExp(
      "^(?:etender credit|received) *:? *\\$?" +
        total.replace(".", "\\.") +
        "$",
      "im",
    ).test(text)
  ) {
    const departments = priced.filter((v) =>
      /^(?:food|[1l]iquor) *:?$/i.test(v.label),
    );
    if (departments.reduce((s, v) => s + v.amount, 0) !== base) return null;
  }
  for (let i = 0; i < goods.length; i++) {
    const item = items[i],
      v = goods[i];
    if (
      !v.amount ||
      v.amount !== cents(item.amount ?? "NaN") ||
      /\b(?:total|cash|tender|payment|tax|tip|visa|mastercard|change|table|server)\b/i.test(
        item.description,
      )
    )
      return null;
    const window = before.slice(v.i, goods[i + 1]?.i ?? footer).join(" ");
    const tokens = item.description.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    if (
      !tokens.length ||
      !tokens.every(
        (t) =>
          key(window).includes(t) ||
          (/^[a-z0-9]{2,}$/.test(t) &&
            key(window).replace(/0/g, "o").includes(t.replace(/0/g, "o"))),
      )
    )
      return null;
  }
  return money(base);
}

// Trace adjustments through the intermediate printed balances. A percentage
// guide, savings slogan or difference alone cannot authorize an adjustment.
export function adjustedBasket(
  text: string,
  items: Bill["items"],
  summary: {
    total: string | null;
    subtotal: string | null;
    tax: string | null;
    tip: string | null;
    serviceCharge: string | null;
    discount: string | null;
  },
) {
  const { total, subtotal, tax, tip, serviceCharge, discount } = summary;
  if (
    !total ||
    !subtotal ||
    !tax ||
    !items.length ||
    items.length > 100 ||
    classifyUnsettledPurchaseDocument(text) ||
    /\b(?:refund|void|deposit|partial|cancelled)\b/i.test(text)
  )
    return null;
  const compact = text
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\$ +(?=\d)/g, "$");
  if (
    (
      compact.match(
        /^(?:check total|total(?: charge)?|\*?drv thru) *:? *\$?\d+\.\d\d/gim,
      ) ?? []
    ).length !== 1
  )
    return null;
  const footer =
    /^(?:sub[ -]?total|sub\/tt1) *:? *\$?(\d+\.\d\d)\n(?:sales )?tax(?: 1)? *:? *\$?(\d+\.\d\d)\n((?:order |check |\*?drv thru |total)[^\n]*)(?:\n([^\n]+)\n([^\n]+))?/im.exec(
      compact,
    );
  if (!footer || footer[1] !== subtotal || footer[2] !== tax) return null;
  // A reader can include the printed gratuity both in the item array and
  // in the tip field. Remove that duplicate only when the printed footer,
  // every purchase and the resulting payable all reconcile below.
  const last = items.at(-1);
  if (tip && !discount && !serviceCharge && last?.amount === tip &&
      /^gratuity[.:]?$/i.test(last.description.trim()) &&
      /^gratuity[.:]? +\$?\d+\.\d\d$/im.test(compact.slice(0,footer.index))) {
    items = items.slice(0,-1);
    if (!items.length) return null;
  }
  const gross = items.reduce((sum, i) => sum + cents(i.amount ?? "NaN"), 0);
  const due = cents(subtotal) + cents(tax);
  let body = compact.slice(0, footer.index).trim();
  if (discount && tip && !serviceCharge) {
    const credit =
      /^(?:online offer|coupon|discount|promo) +\(\$?(\d+\.\d\d)\)$/im.exec(
        body,
      );
    const after = /^order total *:? *\$?(\d+\.\d\d)$/i.exec(footer[3]);
    const charged = /^(?:\d+(?:\.\d+)?% )?tips? *:? *\$?(\d+\.\d\d)$/i.exec(
      footer[4] ?? "",
    );
    const final = /^total *:? *\$?(\d+\.\d\d)$/i.exec(footer[5] ?? "");
    if (
      !credit ||
      credit[1] !== discount ||
      !after ||
      cents(after[1]) !== due ||
      !charged ||
      charged[1] !== tip ||
      !final ||
      final[1] !== total ||
      gross - cents(discount) !== cents(subtotal) ||
      due + cents(tip) !== cents(total)
    )
      return null;
    body = body.replace(credit[0], "");
  } else if (!discount && !!tip !== !!serviceCharge) {
    const charge =
      /^(gratuity\.?|serv(?:ice)?[. ]+charge)(?:\(\d+(?:\.\d+)?%\))? *:? *\$?(\d+\.\d\d)$/im.exec(
        body,
      );
    const final =
      /^(?:check total|total|\*?drv thru) *:? *\$?(\d+\.\d\d)$/i.exec(
        footer[3],
      );
    if (
      !charge ||
      charge[2] !== (tip ?? serviceCharge) ||
      !final ||
      final[1] !== total ||
      due !== cents(total) ||
      gross + cents(charge[2]) !== cents(subtotal)
    )
      return null;

    body = body.replace(charge[0], "");
  } else return null;
  const prices = [...body.matchAll(/^.+? +\$?(\d+\.\d\d)$/gm)];
  if (prices.length !== items.length) return null;
  // A standalone dine-in marker can be omitted by the visual reader.
  const normalize = (s: string) => key(s.replace(/\bdine in\b/gi,"")).replace(/0/g, "o");
  let cursor = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (
      prices[i][1] !== item.amount ||
      Number(item.amount) <= 0 ||
      /\b(?:tax|payment|total|cash|change|tip|discount)\b/i.test(
        item.description,
      )
    )
      return null;
    const name = normalize(item.description.replace(/^1 +/, ""));
    const end = prices[i].index! + prices[i][0].length;
    const words = normalize(body.slice(cursor, end).replace(/\d+\.\d\d/g, ""));
    if (!name || !words.includes(name)) return null;
    cursor = end;
  }
  return { ...summary, subtotal: money(gross), items };
}

// Some registers repeat the payable on either side of the subtotal, and
// print "You saved" below it. Only treat savings as informational when every
// priced row, the printed tax and both payable readings reconcile exactly.
export function repeatedPayable(
  text: string,
  items: Bill["items"],
  subtotal: string | null,
  tax: string | null,
  total: string | null,
  discount: string | null,
) {
  if (
    !subtotal ||
    !tax ||
    !total ||
    !items.length ||
    items.length > 100 ||
    classifyUnsettledPurchaseDocument(text) ||
    /\b(?:refund|void|gratuity|tip|deposit|coupon|discount|partial|balance|service charge)\b/i.test(
      text,
    )
  )
    return null;
  const rows = text
    .replace(/\r/g, "")
    .replace(/\$ *(?=\d)/g, "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const dues = rows.flatMap((s, i) => {
    const m =
      /^(?:(?:\d{1,2}:\d\d *(?:am|pm)|\d+\.\d\d) +)?tota[l1] due *:? *(\d+\.\d\d)$/i.exec(
        s,
      );
    return m ? [{ i, value: m[1] }] : [];
  });
  if (
    dues.length !== 2 ||
    dues.some((d) => d.value !== total) ||
    rows.filter((s) => /\btota[l1]\b/i.test(s)).length !== 2
  )
    return null;
  const middle = rows.slice(dues[0].i + 1, dues[1].i);
  const amounts = middle.join(" ").match(/\d+\.\d\d/g) ?? [];
  if (
    amounts.length !== 2 ||
    amounts[0] !== subtotal ||
    amounts[1] !== tax ||
    !middle.some((s) => /^sub *total *:? *\d+\.\d\d$/i.test(s)) ||
    !middle.some((s) => /^tax\b/i.test(s)) ||
    cents(subtotal) + cents(tax) !== cents(total)
  )
    return null;
  const leading = /^(\d+\.\d\d) /.exec(rows[dues[0].i]);
  if (leading && leading[1] !== tax) return null;
  const footer = rows.slice(dues[1].i + 1);
  const savings = footer.filter((s) => /\d+\.\d\d/.test(s));
  if (
    discount
      ? savings.length !== 1 ||
        !/^you saved[. :]+\d+\.\d\d$/i.test(savings[0]) ||
        !savings[0].endsWith(" " + discount)
      : savings.length > 1 || (savings.length === 1 && !/^you saved[. :]+\d+\.\d\d$/i.test(savings[0]))
  )
    return null;
  const priced = rows.slice(0, dues[0].i).filter((s) => /\d+\.\d\d/.test(s));
  if (
    priced.length !== items.length ||
    items.reduce((sum, i) => sum + cents(i.amount ?? "NaN"), 0) !==
      cents(subtotal)
  )
    return null;
  // Use the printed row boundaries to keep unpriced modifiers with their
  // parent. A leading unit count may also be present in the visual label.
  const detailed: Bill["items"] = [];
  let cursor = 0;
  for (let i = 0; i < items.length; i++) {
    const m = /^(1 +)?(.+?) +(\d+\.\d\d)$/.exec(priced[i]);
    if (
      !m ||
      m[3] !== items[i].amount ||
      cents(m[3]) <= 0 ||
      !key(m[2]) ||
      /\b(?:cash|credit|debit|change|tender|payment|tax)\b/i.test(m[2])
    )
      return null;
    const start = rows.indexOf(priced[i], cursor);
    cursor = start + 1;
    const end =
      i + 1 === priced.length ? dues[0].i : rows.indexOf(priced[i + 1], cursor);
    const modifiers = rows.slice(cursor, end);
    if (
      start < 0 ||
      end < cursor ||
      modifiers.length > 10 ||
      modifiers.some(
        (line) =>
          !/^[a-z][a-z &'.,()-]{0,48}$/i.test(line) ||
          /\b(?:tax|total|payment|tender|cash|server|table|guests?|change|card|thank|order)\b/i.test(
            line,
          ),
      )
    )
      return null;
    const description = [m[2], ...modifiers].join(" ");
    const label = m[1]
      ? items[i].description.replace(/^1 +/, "")
      : items[i].description;
    if (key(label) !== key(m[2]) && key(label) !== key(description))
      return null;
    detailed.push({ ...items[i], description });
  }
  return { items: detailed, subtotal, tax, total, discount: null };
}

// A register can print several tax jurisdictions. A single optical tax
// reading is only a component if every intervening tax row is accounted for.
export function combinedRegisterTax(
  text: string,
  items: Bill["items"],
  subtotal: string | null,
  tax: string | null,
  total: string | null,
  localTax: string | null,
) {
  if (
    !subtotal ||
    !tax ||
    !total ||
    !items.length ||
    items.length > 150 ||
    classifyUnsettledPurchaseDocument(text) ||
    /\b(?:void|refund|coupon|discount|deposit|gratuity|partial)\b/i.test(text)
  )
    return null;
  const rows = text
    .split(/\r?\n/)
    .map((s) => s.trim().replace(/\$ *(?=\d)/g, ""))
    .filter(Boolean);
  const start = rows.findIndex((s) => /^subtotal *:? */i.test(s));
  const ends = rows.filter((s) => /^total *:? *\d+\.\d\d$/i.test(s));
  if (
    start < items.length ||
    ends.length !== 1 ||
    rows[start].replace(/^subtotal *:? */i, "") !== subtotal ||
    ends[0].replace(/^total *:? */i, "") !== total
  )
    return null;
  const taxes = rows
    .slice(start + 1, rows.indexOf(ends[0]))
    .map((s) => /^tax\s*\d* +\d+(?:\.\d+)? *% +(\d+\.\d\d)$/i.exec(s)?.[1]);
  if (
    taxes.length < 2 ||
    taxes.some((v) => !v) ||
    taxes.reduce((sum, v) => sum + cents(v!), 0) !== cents(tax) ||
    cents(subtotal) + cents(tax) !== cents(total) ||
    (localTax && localTax !== tax && !taxes.includes(localTax))
  )
    return null;
  const body = rows.slice(0, start);
  const coded = /^(.+?) +\d{8,14}[a-z]* +(?:[a-z] +)?(\d+\.\d\d)(?: +[a-z])?$/i;
  if (body.filter((s) => coded.test(s)).length !== items.length) return null;
  for (let i = 0; i < items.length; i++) {
    const m = coded.exec(body[start - items.length + i]);
    if (
      !m ||
      m[2] !== items[i].amount ||
      cents(m[2]) <= 0 ||
      !key(m[1]) ||
      key(m[1]) !== key(items[i].description)
    )
      return null;
  }
  if (items.reduce((sum, v) => sum + cents(v.amount!), 0) !== cents(subtotal))
    return null;
  return { items, subtotal, tax, total };
}

// Two internally balanced readings can disagree by one faint tax digit.
// Keep the printed candidates in the audit reason. Only prefer the other
// pair when phone evidence independently contains the entire footer and
// the visual reader agrees on every purchased line. Never auto-split it.
export function corroboratedTaxCorrection(
  p: Bill,
  phone: Bill | null | undefined,
  visual: Record<string, unknown>,
): Bill {
  const moneyValue = (v: unknown) => {
    if (typeof v !== "string" && typeof v !== "number") return null;
    if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(String(v))) return null;
    return Number(v).toFixed(2);
  };
  const total = moneyValue(visual.total),
    tax = moneyValue(visual.tax);
  if (
    !phone ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 90 ||
    !total ||
    !tax ||
    !p.total ||
    !p.tax ||
    !p.subtotal ||
    total === p.total ||
    total !== phone.total ||
    visual.currency !== p.currency ||
    phone.currency !== p.currency ||
    moneyValue(visual.subtotal) !== p.subtotal ||
    !p.items.length ||
    !Array.isArray(visual.line_items) ||
    visual.line_items.length !== p.items.length ||
    [visual.discount, visual.tip, visual.service_charge, visual.rounding].some(
      (v) => v != null && Number(v) !== 0,
    ) ||
    [p, phone].some(
      (b) =>
        b.currencyWarning ||
        b.tip ||
        b.discount ||
        b.rounding ||
        b.serviceCharge ||
        b.participants.length ||
        b.splitAllocations.length ||
        b.reviewOnlyItems?.length ||
        b.tenders?.length,
    )
  )
    return p;
  if (
    cents(p.subtotal) + cents(p.tax) !== cents(p.total) ||
    cents(p.subtotal) + cents(tax) !== cents(total) ||
    cents(tax) <= 0 ||
    cents(p.tax) <= 0 ||
    Math.abs(cents(total) - cents(p.total)) >= 100 ||
    p.items.reduce((s, i) => s + cents(i.amount ?? "NaN"), 0) !==
      cents(p.subtotal)
  )
    return p;
  for (let i = 0; i < p.items.length; i++) {
    const v = visual.line_items[i],
      item = p.items[i];
    if (
      !v ||
      typeof v.description !== "string" ||
      !key(item.description) ||
      key(v.description) !== key(item.description) ||
      !item.amount ||
      cents(item.amount) <= 0 ||
      moneyValue(v.amount) !== item.amount
    )
      return p;
  }
  const text = readLocalReceiptOcrText(phone.receiptText) ?? phone.receiptText;
  const values: string[] = text.match(/\b\d+\.\d\d\b/g) ?? [];
  const footer =
    /^sub *total *:?\s*\$?(\d+\.\d\d)\s+tax(?: +\d+)? *:?\s*\$?(\d+\.\d\d)\s+total *:?\s*\$?(\d+\.\d\d) *$/im.exec(
      text,
    );
  if (
    !footer ||
    footer[1] !== p.subtotal ||
    footer[2] !== tax ||
    footer[3] !== total ||
    values.includes(p.total) ||
    /\b(?:tip|refund|void|gratuity|change|deposit|partial|service charge|discount)\b/i.test(
      text,
    ) ||
    classifyUnsettledPurchaseDocument(text) ||
    hasConflictingReceiptTotalReading(
      readReceiptOpticalEvidence(phone.receiptText),
    )
  )
    return p;
  return review(p, {
    total,
    tax,
    backupParser: {
      ...p.backupParser,
      reason:
        "Phone and visual reads agree on tax " +
        tax +
        " and total " +
        total +
        ". Server OCR read " +
        p.tax +
        " and " +
        p.total +
        ". Confirm before splitting.",
    },
  });
}

// Recover only a complete, ordered price column. A plausible sum alone
// cannot distinguish repeated items from a tender, subtotal or register ID.
export function witnessedPriceColumn(
  text: string,
  items: Bill["items"],
  subtotal: string | null,
  tax: string | null,
  total: string | null,
  reviewCashSubtotal = false,
) {
  // A register timestamp such as 0210-19.45 #01 ... REG0002
  // is not a negative price. Ignore only that complete metadata row.
  text = text
    .replace(
      /^\d{4}-(?:[01]\d|2[0-3])\.[0-5]\d +#\d+ +[a-z]{3}\.?\d{1,2}'\d\d +REG\d+ *$/gim,
      "",
    )
    .replace(/^TA\.X(?= +[$]?\d+\.\d\d *$)/gim, "Tax");
  if (
    /(?:[-−(]\s*[$£€]?\d+[.,]\d\d|\d+[.,]\d\d-|\b(?:surcharge|refund|discount|deposit|fee|gratuity(?! +not included)|tip(?! +guide\b))\b)/i.test(
      text,
    ) ||
    !subtotal ||
    !tax ||
    !total ||
    items.some(
      (i) =>
        !i.amount ||
        !/^\d+\.\d\d$/.test(i.amount) ||
        (i.quantity != null &&
          (i.quantity <= 0 ||
            (i.unitPrice != null &&
              Math.round(i.quantity * cents(i.unitPrice)) !==
                cents(i.amount)))),
    ) ||
    items.length < 1 ||
    items.length > 120 ||
    classifyUnsettledPurchaseDocument(text) ||
    hasConflictingCashSettlement(text)
  )
    return null;
  // Some visual reads invent an unprinted subtotal. In a review-only
  // repair, derive it only if the item column, tax, payable and tender
  // less change all agree below. Never override a printed subtotal.
  if (
    reviewCashSubtotal &&
    /^ *(?:cg|chng|chg)\b/im.test(text) &&
    !/\b(?:sub[ -]?total|net|discount|coupon|savings|rebate)\b/i.test(text)
  ) {
    subtotal = money(items.reduce((s, i) => s + cents(i.amount ?? "NaN"), 0));
  }
  if (
    cents(subtotal) + cents(tax) !== cents(total) ||
    cents(tax) <= 0 ||
    items.reduce((s, i) => s + cents(i.amount ?? "NaN"), 0) !== cents(subtotal)
  )
    return null;
  const rows = text
    // Some phones return a label and its standalone amount on adjacent
    // lines. Only join an unpriced label to a single decimal amount.
    .replace(
      /^(sub[ -]?total|(?:sales )?tax|(?:order |grand |check )?total|balance due)\b([^\d\n]{0,18})\r?\n[ \t]*([$£€]?\d+\.\d\d)[ \t]*$/gim,
      "$1 $3",
    )
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[$£€][ \t]*(?=\d)/g, "")
    .replace(/(^|\s)\.(\d\d)\b/g, "$10.$2")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  // Some tills label both the net and the tax-inclusive amount
  // “subtotal”. Only reinterpret the latter when the card payment repeats
  // it immediately and both summary amounts reconcile with the items.
  const subs = rows.flatMap((v, i) =>
    /^sub *total *:? *\d+\.\d\d$/i.test(v) ? [i] : [],
  );
  if (
    subs.length === 2 &&
    subs[1] === subs[0] + 2 &&
    rows[subs[0]].endsWith(" " + subtotal) &&
    /^tax(?: +\d+)? *:? *(\d+\.\d\d)$/i.exec(rows[subs[0] + 1])?.[1] === tax &&
    rows[subs[1]].endsWith(" " + total) &&
    /^(?:credit|debit) card *:? *(\d+\.\d\d)$/i.exec(
      rows[subs[1] + 1] ?? "",
    )?.[1] === total
  )
    rows[subs[1]] = "Total " + total;
  const due =
    /^(?:grand +total|order +total|check +total|total(?: due)?|amount due|t[o0]tl|tl\.?) *:? *(\d+\.\d\d)$/i;
  const end = rows.findIndex((s) => due.test(s));
  if (
    end < 1 ||
    rows.some((s) => due.test(s) && due.exec(s)![1] !== total) ||
    due.exec(rows[end])![1] !== total
  )
    return null;
  if (
    rows.some((row) => {
      const balance =
        /^(?:balance due|authorized amount) *:? *(\d+\.\d\d)$/i.exec(row);
      return balance && balance[1] !== total;
    })
  )
    return null;
  // Abbreviated change lines are independent evidence. Do not
  // accept a matching item column when cash less change contradicts it.
  const settlement = rows.slice(end + 1);
  if (rows.some((row) => /^(?:cg|chng|chg)\b/i.test(row))) {
    const tenders = settlement.filter((row) =>
      /^(?:cash|cg|chng|chg|change|card|visa|debit|credit)\b/i.test(row),
    );
    const paid = /^cash *:? *(\d+\.\d\d)$/i.exec(tenders[0] ?? "");
    const change = /^(?:cg|chng|chg) *:? *(\d+\.\d\d)$/i.exec(tenders[1] ?? "");
    if (
      tenders.length !== 2 ||
      !paid ||
      !change ||
      cents(paid[1]) - cents(change[1]) !== cents(total)
    )
      return null;
  }
  const before = rows.slice(0, end);
  if (
    before.some((s) =>
      /\b(?:refund|void|coupon|discount|partial|deposit|gratuity|tip|service charge|unpaid)\b/i.test(
        s,
      ),
    )
  )
    return null;
  const decimal = /(?:^|\s)(\d+\.\d\d)(?: +[a-z])?$/i;
  const sub = before.findIndex((s) =>
    /^(?:sub[ -]?total|net total|taxable sales|total \d+ items?\(s\)|net)(?=[: ]|$)/i.test(
      s,
    ),
  );
  // Some tills print only a tax row and the payable. In that case
  // the complete ordered product column must independently prove the net.
  const isTax = (row: string) =>
    /^(?:(?:sales )?tax|txtl|<?vat|gst)\b/i.test(row);
  const boundary = sub < 0 ? before.findIndex(isTax) : sub;
  if (boundary < 1 || (sub >= 0 && decimal.exec(before[sub])?.[1] !== subtotal))
    return null;
  const footer = before.slice(sub < 0 ? boundary : sub + 1);
  const taxes = footer.filter(isTax);
  if (
    !taxes.length ||
    taxes.reduce((s, row) => s + cents(decimal.exec(row)?.[1] ?? "NaN"), 0) !==
      cents(tax) ||
    footer.some((s) => !taxes.includes(s) && /\d+\.\d\d/.test(s))
  )
    return null;
  const column = before.slice(0, boundary).flatMap((row, i) => {
    const m = decimal.exec(row);
    return m ? [{ i, amount: m[1], label: row.slice(0, m.index) }] : [];
  });
  if (column.length !== items.length) return null;
  const clean = (s: string) => key(s).replace(/0/g, "o");
  const named = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i],
      line = column[i];
    if (
      line.amount !== item.amount ||
      /\b(?:tax|total|tender|cash|payment|visa|change|debit|credit|balance|server|table)\b/i.test(
        item.description + " " + line.label,
      )
    )
      return null;
    // Preserve short preparation instructions only when both boundaries
    // are priced rows and the intervening text has no price or footer.
    const tails = before.slice(line.i + 1, column[i + 1]?.i ?? boundary);
    const block = clean(
      [
        line.label,
        ...before.slice(line.i + 1, column[i + 1]?.i ?? boundary),
      ].join(" "),
    );
    const label = clean(item.description.replace(/^1 +/, ""));
    if (label.length < 2 || !block.includes(label)) return null;
    const modifiers = tails.filter((t) =>
      /^(?:no |extra |without |with |light |crispy$|medium rare$|well done$)/i.test(
        t,
      ),
    );
    named.push(
      modifiers.length &&
        modifiers.length === tails.length &&
        modifiers.every((t) => /^[a-z '-]{2,40}$/i.test(t)) &&
        clean(line.label.replace(/^\d+ +/, "")) === label
        ? {
            ...item,
            description: item.description + " (" + modifiers.join(", ") + ")",
          }
        : item,
    );
  }
  return { items: named, subtotal, tax, total };
}
// ML Kit can return a supermarket price column apart from its names.
// Require the printed count, each SKU row in order and one contiguous
// sequence of prices ending in subtotal, tax and payable. Keep both reads.
export function reconcileDetachedRegister(
  p: Bill,
  phone: Bill | null | undefined,
  visual: Record<string, unknown> | null,
): Bill {
  if (
    !phone ||
    !visual ||
    !p.total ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 90 ||
    p.currency !== phone.currency ||
    visual.currency !== p.currency ||
    p.currency === "MIXED" ||
    (phone.total && phone.total !== p.total) ||
    !Array.isArray(visual.line_items) ||
    !visual.line_items.length ||
    visual.line_items.length > 120 ||
    [visual.discount, visual.tip, visual.service_charge, visual.rounding].some(
      (v) => v != null && Number(v) !== 0,
    ) ||
    [p, phone].some(
      (b) =>
        b.currencyWarning ||
        b.tip ||
        b.serviceCharge ||
        b.rounding ||
        b.discount ||
        b.participants.length ||
        b.splitAllocations.length ||
        b.reviewOnlyItems?.length ||
        hasConflictingReceiptTotalReading(
          readReceiptOpticalEvidence(b.receiptText),
        ),
    )
  )
    return p;
  const raw = readLocalReceiptOcrText(phone.receiptText),
    server = readLocalReceiptOcrText(p.receiptText);
  if (
    !raw ||
    !server ||
    [raw, server].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        hasConflictingCashSettlement(t) ||
        /\b(?:void|refund|coupon|discount|deposit|partial|gratuity|tip|fee)\b|[-−]\s*\$?\d+\.\d\d/i.test(
          t,
        ),
    )
  )
    return p;
  const price = (v: unknown) =>
    typeof v === "number" && v > 0 && /^\d{1,9}(?:\.\d{1,2})?$/.test(String(v))
      ? v.toFixed(2)
      : null;
  const subtotal = price(visual.subtotal),
    tax = price(visual.tax);
  if (
    !subtotal ||
    !tax ||
    price(visual.total) !== p.total ||
    cents(subtotal) + cents(tax) !== cents(p.total)
  )
    return p;
  // A lone department summary can be the subtotal. Require every
  // priced row in both reads and a separate tax and payable. Permit a
  // one-letter typo when two independent readings support each character.
  if (
    /^food +\$?\d+\.\d\d\s*\ntax +\$?\d+\.\d\d\s*\ntotal +\$?\d+\.\d\d\s*$/im.test(
      server,
    ) &&
    (!p.tax || p.tax === tax) &&
    !(
      Array.isArray(visual.split_allocations) && visual.split_allocations.length
    ) &&
    p.items.reduce((sum, v) => sum + cents(v.amount ?? "0"), 0) +
      cents(p.tax ?? "0") !==
      cents(p.total)
  ) {
    const labels = raw.split(/\r?\n/).map(row=>key(row.replace(/ +\$?\d+\.\d\d *$/,"")));
    const printed = server.split(/\r?\n/).flatMap((row) => {
      const m = /^(.+?) +\$?(\d+\.\d\d)$/.exec(row.trim());
      return m ? [[key(m[1]), m[2]]] : [];
    });
    const items: Bill["items"] = [];
    for (const [i, v] of visual.line_items.entries()) {
      let name = typeof v?.description === "string" ? v.description.trim() : "";
      const seen = printed[i]?.[0],
        amount = price(v?.amount);
      let label = key(name);
      // If the server and provider each misread a different letter, keep
      // the actual phone label only when its own printed price agrees.
      if (seen && amount && !labels.includes(label) && label.length >= 8 && seen.length === label.length) {
        const witnesses = raw.split(/\r?\n/).flatMap(row => {
          const m = /^(.+?) +\$?(\d+\.\d\d)$/.exec(row.trim());
          if (!m || m[2] !== amount) return [];
          const candidate = key(m[1]);
          if (candidate.length !== label.length || !/^[a-z]+$/.test(candidate)) return [];
          const differences = (other:string) => [...candidate].filter((c,j)=>c!==other[j]).length;
          return differences(label)===1 && differences(seen)===1 &&
            [...candidate].every((c,j)=>c===label[j] || c===seen[j]) ? [m[1]] : [];
        });
        if (witnesses.length===1) {
          name=witnesses[0];
          label=key(name);
        }
      }
      if (
        !label ||
        !seen ||
        !amount ||
        amount !== printed[i][1] ||
        !labels.includes(label) ||
        (seen !== label &&
          (label.length < 8 ||
            seen.length !== label.length ||
            [...seen].filter((c, j) => c !== label[j]).length !== 1)) ||
        Number(v.quantity ?? 1) !== 1 ||
        (v.unit_price != null && price(v.unit_price) !== amount) ||
        v.participant_allocations?.length ||
        /^(?:tax|total|tip|cash|payment|change|balance|tender)\b/i.test(name)
      )
        return p;
      items.push({
        description: name,
        amount,
        quantity: v.quantity ?? null,
        unitPrice: price(v.unit_price),
      });
    }
    const values = [...raw.matchAll(/(?:^| )\$?(\d+\.\d\d) *$/gm)].map(
      (m) => m[1],
    );
    if (
      JSON.stringify(printed.slice(items.length)) ===
        JSON.stringify([
          ["food", subtotal],
          ["tax", tax],
          ["total", p.total],
        ]) &&
      JSON.stringify(values) ===
        JSON.stringify([...items.map((v) => v.amount), subtotal, tax, p.total]) &&
      items.reduce((sum, v) => sum + cents(v.amount!), 0) === cents(subtotal)
    )
      return review(p, {
        items,
        subtotal,
        tax,
        deviceItemEvidence: phone.receiptText,
      });
  }
  const count = [...server.matchAll(/\bitems sold\s*:?\s*(\d+)\b/gi)];
  const totals = [...server.matchAll(/^ *total *:? *\$?(\d+\.\d\d) *$/gim)];
  if (
    count.length !== 1 ||
    Number(count[0][1]) !== visual.line_items.length ||
    totals.length !== 1 ||
    totals[0][1] !== p.total
  )
    return p;
  const rows = [
    ...server
      .slice(0, totals[0].index)
      .matchAll(/^ *(.+?) +[0-9O]{10,14}(?: +[A-Z])? *$/gm),
  ];
  if (rows.length !== visual.line_items.length) return p;
  const items: Bill["items"] = [];
  for (const [index, v] of visual.line_items.entries()) {
    const amount = price(v?.amount);
    if (
      !amount ||
      typeof v.description !== "string" ||
      !key(v.description) ||
      key(v.description) !== key(rows[index][1]) ||
      Number(v.quantity ?? 1) !== 1 ||
      (v.unit_price != null && price(v.unit_price) !== amount) ||
      /\b(?:total|tax|cash|payment|change|tender)\b/i.test(v.description)
    )
      return p;
    items.push({
      description: v.description,
      amount,
      quantity: v.quantity ?? null,
      unitPrice: price(v.unit_price),
    });
  }
  if (items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(subtotal))
    return p;
  const values = [
    ...raw.matchAll(/(?:^| )\$?(\d+\.\d\d)(?: +[A-Z])? *$/gm),
  ].map((m) => m[1]);
  const required = [...items.map((i) => i.amount), subtotal, tax, p.total];
  if (!values.some((_, i) => required.every((v, j) => values[i + j] === v)))
    return p;
  if (
    p.items.length &&
    p.items.reduce((s, i) => s + cents(i.amount ?? "NaN"), 0) +
      cents(p.tax ?? "0") ===
      cents(p.total)
  )
    return p;
  return review(p, {
    items,
    subtotal,
    tax,
    deviceItemEvidence: phone.receiptText,
    backupParser: {
      ...p.backupParser,
      reason:
        "The printed product count and codes match the phone price column and visual total. Review the items.",
    },
  });
}

// An unreadable item must not erase an independently evidenced payable.
// This repairs only the editable amount. Never infer items or a balancing fee.
export function printedPayableForReview(
  text: string,
  subtotal: string | null,
  tax: string | null,
  total: string | null,
  tip: string | null,
  service: string | null,
) {
  if (
    !subtotal ||
    (!tax && (!service || cents(service) <= 0)) ||
    !total ||
    [subtotal, ...(tax ? [tax] : []), total].some((v) => cents(v) <= 0) ||
    classifyUnsettledPurchaseDocument(text) ||
    hasConflictingCashSettlement(text) ||
    /\b(?:refund|void|partial|deposit|unpaid|balance forward|discount|change due|coupon)\b/i.test(
      text,
    )
  )
    return null;
  const rows = text
    .replace(/[$£€][ \t]*/g, "")
    .replace(/(\d) *\. *(\d\d)\b/g, "$1.$2")
    .split(/\r?\n/)
    .map((v) => v.trim());
  const matches = (pattern: RegExp, want: string | null) => {
    const found = rows.flatMap((row) => pattern.exec(row)?.slice(1) ?? []);
    return want && cents(want) > 0
      ? found.length > 0 && found.every((v) => v === want)
      : !found.length;
  };
  if (
    !matches(
      /^(?:\d{1,2}:\d\d\s*[ap]m +)?(?:(?:grand|order|check) +total|total(?: due| to pay)?|amount due|payment due|balance due|authorized amount) *:? *(\d+\.\d\d)$/i,
      total,
    ) ||
    !matches(/^(?:sub[ -]?total|net total|items total) *:? *(\d+\.\d\d)$/i, subtotal) ||
    !matches(/^(?:(?:sales )?tax|gst|vat)(?: +\d+(?:\.\d+)?%)? *:? *(\d+\.\d\d)$/i, tax) ||
    !matches(/^(?:tip|gratuity) *:? *(\d+\.\d\d)$/i, tip) ||
    !matches(
      /^(?:suggested )?serv(?:ice|\.)? *charge(?: *\(\d+(?:\.\d+)?%\))? *:? *(\d+\.\d\d)$/i,
      service,
    )
  )
    return null;
  return cents(subtotal) +
    cents(tax ?? "0") +
    cents(tip ?? "0") +
    cents(service ?? "0") ===
    cents(total)
    ? total
    : null;
}

// Two engines can damage different letters in a storefront heading. Only
// suggest a common business word when both first lines independently put
// it within one character and the visual reader supplies the full spelling.
const storefrontTerms = new Set(
  "bakery bar bistro brewery cafe coffee diner dining grocery grill hotel house kitchen market pizza restaurant shop store supermarket tap".split(
    " ",
  ),
);
function nearStoreWord(read: string, word: string) {
  if (read === word) return true;
  if (!storefrontTerms.has(word)) return false;
  if (read.length === word.length)
    return [...read].filter((c, i) => c !== word[i]).length === 1;
  return (
    read.length + 1 === word.length &&
    [...word].some((_, i) => word.slice(0, i) + word.slice(i + 1) === read)
  );
}

function damagedStoreHeading(p: Bill, phone: Bill, name: string) {
  const heading = (x: Bill) =>
    readLocalReceiptOcrText(x.receiptText)
      ?.trim()
      .split("\n")[0]
      .trim()
      .toLowerCase();
  const a = heading(p),
    b = heading(phone);
  if (
    !a ||
    !b ||
    a === b ||
    a !== p.merchantName?.toLowerCase() ||
    b !== phone.merchantName?.toLowerCase() ||
    !/^[a-z]{2,20}(?: +[a-z]{2,20}){1,4}$/i.test(name)
  )
    return false;
  const words = name.toLowerCase().split(/ +/);
  const first = a.split(/ +/),
    second = b.split(/ +/);
  return (
    words.join("").length >= 9 &&
    [first, second].every((parts) => {
      return (
        parts.length === words.length &&
        parts.filter((word, i) => word !== words[i]).length <= 2 &&
        parts.some((word, i) => word === words[i] || words[i].length >= 6) &&
        parts.every((word, i) => nearStoreWord(word, words[i]))
      );
    }) &&
    words.every((word, i) => first[i] !== second[i] || first[i] === word)
  );
}

// A phone heading and the visual read can disprove a server selection
// such as a branch address, survey URL or cuisine tagline.
export function corroborateMerchant(
  p: Bill,
  phone: Bill | null | undefined,
  visual: Record<string, unknown> | null,
): Bill {
  const name =
    typeof visual?.merchant_raw === "string" ? visual.merchant_raw.trim() : "";
  // Promotional survey banners can precede the actual store header.
  // Require the visual store and its branch number verbatim in that header.
  const branch = /^([a-z][a-z '&.-]{2,65}) +#?\d{5,8}$/i.exec(name);
  if (
    branch &&
    /\b(?:chance to win|take our survey|survey code|enter to win)\b/i.test(p.merchantName ?? "") &&
    p.backupParser?.schemaValidated &&
    (p.backupParser.confidence ?? 0) >= 90 &&
    !/\b(?:code|survey|order|phone|receipt|ticket|invoice|cashier|member|register)\b/i.test(name) &&
    (readLocalReceiptOcrText(p.receiptText) ?? "").split(/\r?\n/).slice(0, 14)
      .some((line) => line.trim().toLowerCase() === name.toLowerCase())
  ) {
    return { ...p, merchantName: branch[1].trim(), requiresReview: true, confidence: Math.min(45, p.confidence) };
  }
  if (
    !phone ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 90 ||
    !/[a-z]{3}/i.test(name) ||
    name.length > 80 ||
    key(name) === key(p.merchantName ?? "") ||
    /\b(?:tax|table|invoice|server|receipt|guest|phone|card|cashier|total|survey)\b|https?:|www\./i.test(
      name,
    ) ||
    p.items.some((i) => key(i.description) === key(name))
  )
    return p;
  const header = (b: Bill) =>
    (readLocalReceiptOcrText(b.receiptText) ?? "")
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(0, 5)
      .map(key);
  // Check numbers often share the merchant line. A logo can also be
  // detached above a generic second line in only one optical reading.
  const heading = (b: Bill) => (readLocalReceiptOcrText(b.receiptText) ?? "")
    .split(/\r?\n/)
    .map(line => key(line.replace(/\s+(?:check|ticket|order)\s*#?\s*\d+\s*$/i, "")))
    .filter(Boolean).slice(0, 2);
  const server = heading(p);
  const device = heading(phone);
  const proposed = key(name);
  const existing = key(p.merchantName ?? "");
  const stacked = (a: string[], b: string[]) =>
    a.length === 2 && a.join("") === proposed && b[0] === existing &&
    a[1] === existing && /^(?:familyrestaurant|restaurant|cafe|barandgrill|bakery|coffeehouse)$/.test(existing);
  const paired = proposed.length >= 5 && server.includes(proposed) && device.includes(proposed) &&
    !server.includes(existing) && !device.includes(existing);
  if ((paired || stacked(server, device) || stacked(device, server)) &&
      !/\b(?:address|street|avenue|order|ticket|check|thank|welcome|subtotal|payment)\b/i.test(name)) {
    return {
      ...p, merchantName: name, deviceItemEvidence: phone.receiptText,
      requiresReview: true, confidence: Math.min(45, p.confidence),
    };
  }
  if (damagedStoreHeading(p, phone, name)) {
    return {
      ...p,
      merchantName: name,
      deviceItemEvidence: phone.receiptText,
      requiresReview: true,
      confidence: Math.min(40, p.confidence),
    };
  }
  if (!header(phone).includes(key(name))) return p;
  const current = p.merchantName ?? "";
  const near =
    key(name).length >= 8 &&
    header(p).includes(key(current)) &&
    key(name).length === key(current).length &&
    [...key(current)].filter((c, i) => c !== key(name)[i]).length === 1;
  const secondary =
    !current ||
    /\b(?:airport|cuisine|phone|tel|street|road|avenue)\b|www\.|\.com\b/i.test(
      current,
    );
  if (
    !near &&
    key(phone.merchantName ?? "") !== key(name) &&
    !(
      header(p).includes(key(name)) &&
      (secondary || header(p)[0] === key(name))
    )
  )
    return p;
  return {
    ...p,
    merchantName: name,
    deviceItemEvidence: phone.receiptText,
    requiresReview: true,
    confidence: Math.min(45, p.confidence),
  };
}
// A cash and card menu prints two possible totals. A cash tender and
// change must select the same one as the tax arithmetic and visual read.
export function cashMenuPurchase(
  text: string,
  items: Bill["items"],
  subtotal: string | null,
  tax: string | null,
  total: string | null,
) {
  if (
    !subtotal ||
    !tax ||
    !total ||
    items.length !== 1 ||
    items[0].amount !== subtotal ||
    cents(subtotal) <= 0 ||
    cents(tax) <= 0 ||
    cents(subtotal) + cents(tax) !== cents(total) ||
    classifyUnsettledPurchaseDocument(text) ||
    hasConflictingCashSettlement(text) ||
    /\b(?:refund|discount|void|tip|partial|deposit|gratuity|unpaid|fee|balance due|card paid)\b|[-−]\s*\$?\d+\.\d\d/i.test(
      text,
    )
  )
    return null;
  const rows = text
    .split(/\r?\n/)
    .map((v) => v.trim())
    .filter(Boolean);
  const priced = rows.flatMap((row) => {
    const m = /^(.+?)\s*:?\s*\$?(\d+\.\d\d)$/.exec(row);
    return m ? [{ name: m[1].trim(), value: m[2] }] : [];
  });
  if (priced.length !== 7) return null;
  const [product, sub, levy, cash, card, paid, change] = priced;
  if (
    !/^sub *total$/i.test(sub.name) ||
    !/(?:tax|ax)$/i.test(levy.name) ||
    !/^cash *total$/i.test(cash.name) ||
    !/^card *total$/i.test(card.name) ||
    !/^cash$/i.test(paid.name) ||
    !/^change$/i.test(change.name) ||
    product.value !== subtotal ||
    sub.value !== subtotal ||
    levy.value !== tax ||
    cash.value !== total ||
    cents(paid.value) - cents(change.value) !== cents(total)
  )
    return null;
  const label = key(product.name.replace(/^\d+ +/, ""));
  if (label.length < 4 || !key(items[0].description).startsWith(label))
    return null;
  return { items, subtotal, tax, total };
}

// A per-person check repeats the same tax in the guest and whole-check
// summaries. Only collapse them when there is one guest and the payment
// block independently proves that the entire amount is still due.
export function singleGuestRecap(
  text: string,
  items: Bill["items"],
  subtotal: string | null,
  tax: string | null,
  total: string | null,
) {
  if (
    /\b(?:discount|void|refund|partial|deposit|tip|gratuity)\b/i.test(text) ||
    !subtotal ||
    !tax ||
    !total ||
    !items.length ||
    cents(subtotal) + cents(tax) !== cents(total) ||
    cents(tax) <= 0
  )
    return null;
  const rows = text
    .split(/\r?\n/)
    .map((s) => s.trim().replace(/\$ *(?=\d)/g, ""))
    .filter(Boolean);
  const start = rows.findIndex((s) => /^person +1$/i.test(s));
  if (start < 0 || rows.filter((s) => /^person +\d+$/i.test(s)).length !== 1)
    return null;
  const end = start + 1 + items.length;
  const recap = rows
    .slice(end, end + 4)
    .map((s) => s.toLowerCase().replace(/[: ]+/g, " "));
  if (
    recap.join("|") !==
    [
      "tax " + tax,
      "person 1 sub total " + total,
      "complete sub total " + subtotal,
      "sales tax " + tax,
    ].join("|")
  )
    return null;
  const rest = rows.slice(end + 4);
  if (
    !rest.some((s) => /^amount paid *:? *0\.00$/i.test(s)) ||
    !rest.some((s) => /^amount due *:? *(\d+\.\d\d)$/i.exec(s)?.[1] === total)
  )
    return null;
  if (
    [...rows.slice(0, start), ...rest].some(
      (s) =>
        /\d+\.\d\d/.test(s) &&
        !/^amount paid *:? *0\.00$/i.test(s) &&
        /^(?:amount due|total|[- >]+) *:? *(\d+\.\d\d)$/i.exec(s)?.[1] !==
          total,
    )
  )
    return null;
  let sum = 0;
  for (const [i, item] of items.entries()) {
    const m = /^(\d+) +(.+) +(\d+\.\d\d)$/.exec(rows[start + 1 + i]);
    if (
      !m ||
      key(m[2]) !== key(item.description) ||
      m[3] !== item.amount ||
      Number(m[1]) !== (item.quantity ?? 1) ||
      cents(m[3]) <= 0
    )
      return null;
    sum += cents(m[3]);
  }
  return sum === cents(subtotal) ? { items, subtotal, tax, total } : null;
}

// “Dont TVA” discloses tax already included in French menu prices. Require
// both the extended purchases and every net/tax pair to prove the gross.
export function includedVatRecap(
  text: string,
  items: Bill["items"],
  subtotal: string | null,
  tax: string | null,
  total: string | null,
) {
  if (
    /\b(?:refund|void|avoir|annulation|remboursement)\b/i.test(text) ||
    !total ||
    subtotal !== total ||
    !tax ||
    !items.length ||
    cents(tax) <= 0
  )
    return null;
  const rows = text
    .replace(/(\d),(\d)/g, "$1.$2")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const end = rows.findIndex(
    (s) => /^sous total *:? *€ *(\d+\.\d\d)$/i.exec(s)?.[1] === total,
  );
  if (
    end < items.length ||
    rows.filter((s) => /^sous total/i.test(s)).length !== 1
  )
    return null;
  let i = end,
    gross = 0;
  for (const item of [...items].reverse()) {
    const unitBelow = /^\((\d+\.\d\d)\)$/.exec(rows[i - 1] ?? "");
    if (unitBelow) i--;
    const row =
      /^(.+?) +(\d+) *x +(?:\( *(\d+\.\d\d) *\) +)?(\d+\.\d\d)$/i.exec(
        rows[--i] ?? "",
      );
    if (
      !row ||
      Boolean(row[3]) === Boolean(unitBelow) ||
      key(row[1]) !== key(item.description) ||
      Number(row[2]) !== item.quantity ||
      !item.unitPrice ||
      item.unitPrice !== (row[3] ?? unitBelow?.[1]) ||
      row[4] !== item.amount ||
      cents(row[4]) <= 0 ||
      cents(item.unitPrice) * item.quantity !== cents(row[4])
    )
      return null;
    gross += cents(row[4]);
  }
  let j = end + 1,
    net = 0,
    vat = 0;
  while (j < rows.length) {
    const levy = /^dont tva +(\d+(?:\.\d+)?) *% *:? *(\d+\.\d\d)$/i.exec(
      rows[j],
    );
    if (!levy) break;
    const basis = /^h\.taxe +(\d+(?:\.\d+)?) *% *:? *(\d+\.\d\d)$/i.exec(
      rows[j + 1] ?? "",
    );
    if (
      !basis ||
      basis[1] !== levy[1] ||
      Math.abs(
        Math.round((cents(basis[2]) * Number(levy[1])) / 100) - cents(levy[2]),
      ) > 1
    )
      return null;
    net += cents(basis[2]);
    vat += cents(levy[2]);
    j += 2;
  }
  if (
    [...rows.slice(0, i), ...rows.slice(j)].some(
      (s) =>
        !/^tel\b/i.test(s) &&
        /\d+\.\d\d|\b(?:total|remise|acompte|solde|pourboire|tva)\b/i.test(s),
    )
  )
    return null;
  return gross === cents(total) && net + vat === gross && vat === cents(tax)
    ? { items, subtotal: total, total, tax: null }
    : null;
}

// Recover only an absent date. Both optical reads and the visual date
// must agree. A US register may drop the month separator. Day-first
// order additionally needs UK location evidence when ambiguous.
// Compact register clocks sometimes fool the visual reader into using the
// year twice (e.g. Sep30'17 becomes September 17). Require matching clocks
// in both optical reads and at least one literal day reading.
function registerClock(text: string) {
  if (!text ||
      /\b(?:expiry|expires?|valid until|birth|due date|reprint|reservation|delivery date)\b/i.test(text)) return null;
  const stamp = /^[ \t]*(?:([a-z]{3})([0O]?\d|[12]\d|3[01])|(\d{1,2})([a-z]{3}))(?:['’°] *| +)(\d\d) +((?:[01]?\d|2[0-3]):[0-5]\d(?:[AP][MH])?)[ \t]*$/gim;
  const matches = [...text.matchAll(stamp)];
  if (matches.length !== 1) return null;
  const [, month, day, firstDay, lastMonth, year, time] = matches[0];
  const digits = (day ?? firstDay).replace(/O/i, "0");
  const normalized = digits + (month ?? lastMonth) + " " + year + " " + time;
  const date = singlePrintedPurchaseDate(normalized);
  if (!date || date !== singlePrintedPurchaseDate(text.replace(stamp, normalized))) return null;
  return { date, time: time.toUpperCase(), literal: !/O/i.test(day ?? firstDay) };
}

function pairedRegisterDate(p: Bill, phone: Bill) {
  if ([p, phone].some(read =>
    receiptDateDisagreements(readReceiptOpticalEvidence(read.receiptText)).length
  )) return null;
  const text = readLocalReceiptOcrText(p.receiptText) ?? "";
  const deviceText = readLocalReceiptOcrText(phone.receiptText) ?? "";
  const server = registerClock(text);
  if (!server) {
    const weekday = !p.billDate && weekdayRegisterDate(text);
    return weekday && weekday === weekdayRegisterDate(deviceText) ? weekday : null;
  }
  const device = registerClock(deviceText);
  if (!device || device.date !== server.date || device.time !== server.time ||
      (!server.literal && !device.literal)) return null;
  const repeatedYear = p.billDate?.slice(0, 7) === server.date.slice(0, 7) &&
    p.billDate.slice(8, 10) === server.date.slice(2, 4);
  return !p.billDate || repeatedYear ? server.date : null;
}

export function corroboratePurchaseTimestamp(
  p: Bill,
  phone: Bill | null | undefined,
  visual: Record<string, unknown>,
): Bill {
  if (phone && phone !== p && p.backupParser?.schemaValidated &&
      (p.backupParser.confidence ?? 0) >= 80) {
    const printed = pairedRegisterDate(p, phone);
    if (printed && printed !== p.billDate && (!phone.billDate || phone.billDate === printed)) {
      return {
        ...p,
        billDate: printed,
        deviceItemEvidence: phone.receiptText,
        requiresReview: true,
        confidence: Math.min(45, p.confidence),
      };
    }
  }
  const iso = visual.transaction_date;
  if (
    !phone ||
    p.billDate ||
    p.currencyWarning ||
    phone.currencyWarning ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 80 ||
    typeof iso !== "string" ||
    !/^20\d\d-\d\d-\d\d$/.test(iso)
  )
    return p;
  const date = new Date(iso + "T00:00:00.000Z");
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== iso ||
    (phone.billDate && phone.billDate.slice(0, 10) !== iso)
  )
    return p;
  const [year, month, day] = iso.split("-");
  const uk = p.currency === "GBP";
  const text = readLocalReceiptOcrText(p.receiptText) ?? "";
  // Require both optical readings and the visual date to agree. A default
  // dollar preference alone does not establish month-first ordering.
  if (p.currency === "USD" && phone.currency === "USD") {
    const device = readLocalReceiptOcrText(phone.receiptText) ?? "";
    const dates = (source: string) => [
      ...source.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(20\d\d|\d\d)\b/g),
    ];
    const corroborated = [text, device].every((source) => {
      const found = dates(source);
      return (
        found.length > 0 &&
        found.every((m) => m[0] === found[0][0]) &&
        Number(found[0][1]) === Number(month) &&
        Number(found[0][2]) === Number(day) &&
        (found[0][3] === year || "20" + found[0][3] === year) &&
        !/\b(?:expiry|expires?|valid until|birth|due date|dd\/mm)\b/i.test(
          source,
        ) &&
        !/\b\d{1,4}[./-]\d{1,2}[./-]\d{2,4}\b/.test(
          source.split(found[0][0]).join(" "),
        )
      );
    });
    if (
      corroborated &&
      ((p.backupParser.confidence ?? 0) >= 90
        ? [text, device].some(
            (source) =>
              suggestedUSPurchaseDate(source, true) === date.toISOString(),
          )
        : [text, device].every(
            (source) =>
              dates(source).length >= 2 &&
              suggestedUSPurchaseDate(source, true) === date.toISOString() &&
              source
                .split(/\r?\n/)
                .filter(
                  (line) =>
                    dates(line).length && /\b\d{1,2}:\d{2}\b/.test(line),
                ).length >= 2,
          )) &&
      [p, phone].every(
        (b) =>
          !receiptDateDisagreements(readReceiptOpticalEvidence(b.receiptText))
            .length,
      )
    ) {
      return {
        ...p,
        billDate: date.toISOString(),
        deviceItemEvidence: phone.receiptText,
        requiresReview: true,
        confidence: Math.min(45, p.confidence),
      };
    }
  }
  if ((p.backupParser.confidence ?? 0) < 90) return p;
  if (uk) {
    if (
      !/\b[A-Z]{1,2}\d[A-Z0-9]? +\d[A-Z]{2}\b/i.test(text) ||
      !/\+44|\.co\.uk\b|\bLondon\b/i.test(text)
    )
      return p;
  } else if (p.currency !== "USD" || Number(day) <= 12) return p;
  for (const b of [p, phone]) {
    const raw = readLocalReceiptOcrText(b.receiptText) ?? "";
    const tokens = [
      ...raw.matchAll(/\b(\d{2}\/?\d{2}\/20\d\d) +\d{1,2}:\d\d\b/g),
    ];
    const expected = uk
      ? day + "/" + month + "/" + year
      : month + (b === phone ? "/" : "") + day + "/" + year;
    if (
      tokens.length !== 1 ||
      tokens[0][1] !== expected ||
      /\b(?:expiry|expires?|valid until|birth|reprint|due date)\b/i.test(raw) ||
      receiptDateDisagreements(readReceiptOpticalEvidence(b.receiptText))
        .length ||
      /\b\d{1,4}[./-]\d{1,2}[./-]\d{2,4}\b/.test(raw.replace(tokens[0][0], ""))
    )
      return p;
  }
  return {
    ...p,
    billDate: date.toISOString(),
    deviceItemEvidence: phone.receiptText,
    requiresReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Retail GST and restaurant VAT summaries often disclose a tax already
// included in every extension. Treat it as disclosure only when the net,
// tax, full item column, any separate service and payable all agree.
export function taxIncludedBasket(
  text: string,
  items: Bill["items"],
  subtotal: string | null,
  tax: string | null,
  total: string | null,
  service: string | null,
) {
  if (
    !subtotal ||
    !tax ||
    !total ||
    !items.length ||
    cents(tax) <= 0 ||
    classifyUnsettledPurchaseDocument(text) ||
    /\b(?:refund|void|discount|deposit|coupon|tip|gratuity|partial|unpaid)\b|[-−] *[£$€]?\d+\.\d\d/i.test(
      text,
    )
  )
    return null;
  const gross = items.reduce((s, i) => s + cents(i.amount ?? "NaN"), 0);
  const net = gross - cents(tax);
  if (
    net <= 0 ||
    ![gross, net].includes(cents(subtotal)) ||
    gross + cents(service ?? "0") !== cents(total)
  )
    return null;
  const rows = text
    .split(/\r?\n/)
    .map((s) => s.trim().replace(/[£€$] */g, ""))
    .filter(Boolean);
  const end = rows.findIndex(
    (s) =>
      /^(?:sub *total|gross amount|total(?: +qty)?)\b/i.test(s) ||
      /^\d+ +item\(s\) /i.test(s),
  );
  if (end < items.length) return null;
  const summary = rows.slice(end);
  const amounts = (s: string) =>
    [...s.matchAll(/\b(\d+\.\d\d)\b(?!%)/g)].map((m) => cents(m[1]));
  const due = summary.filter((s) =>
    /^(?:total\b(?! *(?:qty|gst|ite[mn]s? sold|\(excluding))|a[mn]ount due|balance due)/i.test(
      s,
    ),
  );
  if (
    !due.length ||
    amounts(due[due.length - 1]).at(-1) !== cents(total) ||
    due.some((s) => ![gross, cents(total)].includes(amounts(s).at(-1) ?? -1))
  )
    return null;
  if (
    summary.some((s) => {
      const value = amounts(s).at(-1);
      if (/^amount paid\b/i.test(s)) return value !== cents(total);
      if (/^amount change\b/i.test(s)) return value !== 0;
      if (/^(?:sub *total|\d+ +item\(s\))/i.test(s)) return value !== gross;
      if (/^(?:total gst|gst payable|sales tax)\b/i.test(s))
        return value !== cents(tax);
      if (/^(?:grand total|total due)\b/i.test(s))
        return value !== cents(total);
      return false;
    })
  )
    return null;
  const paid = summary.filter((s) => /^cash *:? *\d/i.test(s));
  const change = summary.filter((s) => /^change\b/i.test(s));
  if (
    (paid.length || change.length) &&
    (paid.length !== 1 ||
      change.length !== 1 ||
      amounts(paid[0])[0] - amounts(change[0])[0] !== cents(total))
  )
    return null;
  if (
    summary.some((s) => /^rounding/i.test(s) && amounts(s).some((v) => v !== 0))
  )
    return null;
  const fees = summary.filter((s) =>
    /^(?:optional +)?service(?: charge)?\b/i.test(s),
  );
  if (
    service
      ? fees.length !== 1 || amounts(fees[0]).at(-1) !== cents(service)
      : fees.length
  )
    return null;
  if (!/\b(?:gst|vat|net tax gross)\b/i.test(summary.join(" "))) return null;
  const rowsWithTax = summary.filter((s) =>
    /\b(?:tax|gst|vat)\b|%|^\d+\.\d\d +\d+\.\d\d/.test(s.toLowerCase()),
  );
  if (
    !rowsWithTax.some((s) => {
      const a = amounts(s);
      return (
        a[0] === net &&
        a[1] === cents(tax) &&
        (a.length === 2 || (a.length === 3 && a[2] === gross))
      );
    })
  )
    return null;
  const body = rows.slice(0, end);
  const priced = body.flatMap((s, i) => {
    const m = /(?:^| +)(\d+\.\d\d) *(?:SR|S)?$/i.exec(s);
    return m ? [{ i, amount: m[1], prefix: s.slice(0, m.index).trim() }] : [];
  });
  if (priced.length !== items.length) return null;
  const normalized = [...items];
  const printedCount = /^(\d+) +item\(s\) /i.exec(rows[end]);
  for (const [i, item] of items.entries()) {
    const row = priced[i],
      label = key(item.description);
    if (
      !label ||
      row.amount !== item.amount ||
      cents(row.amount) <= 0 ||
      /\b(?:payment|total|balance|tax|tender|change|cash)\b/i.test(
        item.description,
      )
    )
      return null;
    const qty = item.quantity ?? 1;
    if (!Number.isInteger(qty) || qty < 1) return null;
    if (
      item.unitPrice &&
      Math.round(Number(item.unitPrice) * 100) * qty !== cents(row.amount)
    )
      return null;
    const unit = /^(\d+) *(?:[x×] *)?(\d+\.\d{2,4})$/i.exec(row.prefix);
    if (unit) {
      if (
        !row.i ||
        key(body[row.i - 1]) !== label ||
        Number(unit[1]) !== qty ||
        Math.round(Number(unit[2]) * qty * 100) !== cents(row.amount)
      )
        return null;
    } else {
      const multi = unitExtension(row.prefix, row.amount);
      if (multi) {
        if (multi.quantity !== qty || key(multi.description) !== label)
          return null;
      } else if (
        qty > 1 &&
        Number(printedCount?.[1]) === items.length &&
        key(row.prefix) === label &&
        Number(/ +[x×] *(\d+)$/i.exec(row.prefix)?.[1]) === qty
      ) {
        // The register counts this as one priced pack. Preserve its printed
        // size in the label without inventing a separate per-piece price.
        normalized[i] = { ...item, quantity: 1, unitPrice: row.amount };
      } else if (
        qty !== 1 ||
        ![key(row.prefix), key(row.prefix.replace(/ +1$/, ""))].includes(label)
      )
        return null;
    }
  }
  return {
    items: normalized,
    subtotal: money(gross),
    tax: null,
    serviceCharge: service,
    total,
  };
}
