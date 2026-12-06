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
    const values: string[] = normalize(text).match(/\b\d+\.\d\d\b/g) ?? [];
    const expected = [
      ...basket.items.map((i) => i.amount),
      basket.subtotal,
      basket.tax,
      basket.total,
    ];
    if (
      expected.some(
        (v) =>
          !v ||
          cents(v) <= 0 ||
          values.filter((x) => x === v).length !==
            expected.filter((x) => x === v).length,
      )
    )
      return null;
    if (
      values.some((v, i) => v !== expected[i]) ||
      values.length !== expected.length ||
      !/sub[ -]?t *o *t *a *l/i.test(text) ||
      !/\btax\b/i.test(text) ||
      !/\btotal\b/i.test(text)
    )
      return null;
    for (let i = 0; i < b.items.length; i++) {
      const a = basket.items[i],
        v = b.items[i];
      if (
        !key(v.description) ||
        key(a.description) !== key(v.description) ||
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
  return review(basket, { deviceItemEvidence: phone.receiptText });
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
  const normalize = (s: string) => key(s).replace(/0/g, "o");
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
