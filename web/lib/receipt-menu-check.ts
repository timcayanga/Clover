import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  receiptDateDisagreements,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";
const cents = (s: string) => Math.round(Number(s) * 100);
const key = (s: string) => s.toLowerCase().replace(/\s+/g, "");
const money = /(?<!\S)[£Et] *(\d+\.\d\d)\b/g;
const close = (a: string, b: string) =>
  a.length === b.length &&
  [...a].every((c, i) => c === b[i] || /^[a-z]{2}$/.test(c + b[i])) &&
  [...a].filter((c, i) => b[i] !== c).length <= 1;

// Only repair narrow OCR confusions in common menu words. Keep unknown names,
// numbers, unfamiliar words and the original optical evidence untouched.
const menuWords = new Set(
  "almond avocado basmati burger cappuccino caramel cheese chicken chocolate cinnamon coffee cream cucumber dumpling espresso hummus jasmine lemonade mango margarita mozzarella mushroom omelette parmesan quesadilla ramen salmon sandwich smart small smoothie tomato vanilla".split(
    " ",
  ),
);
export function menuSpelling(label: string) {
  return label.replace(/\b[a-zA-Z1]{5,}\b/g, (word) => {
    const lower = word.toLowerCase();
    if (menuWords.has(lower)) return word;
    const options = [...menuWords].filter(
      (w) =>
        w.length === word.length &&
        [...w].every(
          (c, i) =>
            c === lower[i] ||
            (c === "m" && lower[i] === "n") ||
            (c === "l" && lower[i] === "1"),
        ),
    );
    if (options.length !== 1) return word;
    return [...options[0]]
      .map((c, i) =>
        word[i] === lower[i] && word !== word.toUpperCase()
          ? c
          : c.toUpperCase(),
      )
      .join("");
  });
}

// A second OCR engine can place the price column one line below its label.
// Verify the complete sequences independently, including the service basis.
// A donation can be outside the service base. Never invent an unprinted fee.
export function pairedMenuCheck(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    p === h ||
    !p.merchantName ||
    p.merchantName !== h.merchantName ||
    !p.billDate ||
    p.billDate !== h.billDate
  )
    return null;
  function read(x: Bill) {
    const t = readLocalReceiptOcrText(x.receiptText)?.trim(),
      e = readReceiptOpticalEvidence(x.receiptText);
    if (
      !t ||
      x.currency !== "GBP" ||
      x.currencyWarning ||
      x.participants.length ||
      x.splitAllocations.length ||
      x.reviewOnlyItems?.length ||
      Number(x.tip) ||
      Number(x.discount) ||
      Number(x.rounding) ||
      receiptDateDisagreements(e).length ||
      hasConflictingReceiptTotalReading(e) ||
      classifyUnsettledPurchaseDocument(t) ||
      hasConflictingCashSettlement(t) ||
      /\b(?:refund|void|unpaid|partial|deposit|discount|reversal|tip|balance|payment|paid|cash|change|tender|credit|due|subtotal|gratuity)\b|[$€₱−]|[-(] *£? *\d+\.\d\d/i.test(
        t,
      )
    )
      return null;
    const m =
      /^Ite[mn]s Total £(\d+\.\d\d)\n(Suggested Service Charge \((\d{1,2}(?:\.\d{1,2})?)%\)) £(\d+\.\d\d)\nTotal to Pay £(\d+\.\d\d)\n(\d\d)\/(\d\d)\/(20\d\d) (\d\d:\d\d:\d\d Bill No\. \d+)$/im.exec(
        t,
      );
    if (
      !m ||
      !t.split("\n").includes(x.merchantName!) ||
      !x.billDate?.startsWith(m[8] + "-" + m[7] + "-" + m[6]) ||
      t.match(/\d{1,2}\/\d{1,2}\/\d{2,4}/g)?.length !== 1 ||
      t.match(/\btotal\b/gi)?.length !== 2 ||
      t.match(/service charge/gi)?.length !== 1
    )
      return null;
    const [, sub, feeLabel, rate, fee, total] = m;
    if (
      !cents(fee) ||
      cents(sub) + cents(fee) !== cents(total) ||
      x.serviceCharge !== fee ||
      (x.total && x.total !== total) ||
      /\d+\.\d\d/.test(t.slice(m.index + m[0].length))
    )
      return null;
    const body = t.slice(0, m.index);
    const amounts = Array.from(body.matchAll(money), (m) => m[1]);
    if (/\d+[.,]\d{2}|£|^\d+ *[×x](?! )/im.test(body.replace(money, "")))
      return null;
    const rows = body.split("\n").filter((l) => /^\d+ *[×x] /i.test(l));
    if (!rows.length || rows.length > 80 || rows.length !== amounts.length)
      return null;
    return { rows, amounts, sub, feeLabel, rate, fee, total, stamp: m[9] };
  }
  const a = read(p),
    b = read(h);
  if (
    !a ||
    !b ||
    a.stamp !== b.stamp ||
    a.sub !== b.sub ||
    a.feeLabel !== b.feeLabel ||
    a.fee !== b.fee ||
    JSON.stringify(a.amounts) !== JSON.stringify(b.amounts)
  )
    return null;
  const items: Bill["items"] = [];
  let sum = 0,
    donations = 0;
  for (const [i, line] of a.rows.entries()) {
    const r = /^([1-9]\d?) *[×x] (.{2,90}) [£E] *(\d+\.\d\d)$/i.exec(line);
    const w = /^([1-9]\d?) *[×x] (.{2,90})$/i.exec(
      b.rows[i].replace(money, "").trim(),
    );
    if (
      !r ||
      !w ||
      r[1] !== w[1] ||
      !close(key(r[2]), key(w[2])) ||
      r[3] !== a.amounts[i] ||
      !cents(r[3]) ||
      !/[a-z]/i.test(r[2]) ||
      /\b(?:tax|total|charge|vat)\b/i.test(r[2])
    )
      return null;
    const label = r[2].replace(/\(hal f\)/gi, (m) => m.replace(" ", ""));
    items.push({
      description: (r[1] === "1" ? "" : r[1] + " × ") + menuSpelling(label),
      quantity: Number(r[1]),
      amount: r[3],
    });
    sum += cents(r[3]);
    if (/\bdonation$/i.test(label)) donations += cents(r[3]);
  }
  if (
    sum !== cents(a.sub) ||
    ![sum, sum - donations].some(
      (base) => Math.abs((base * Number(a.rate)) / 100 - cents(a.fee)) < 1,
    )
  )
    return null;
  items.push({ description: a.feeLabel, amount: a.fee });
  return {
    ...p,
    items,
    subtotal: a.sub,
    total: a.total,
    tax: null,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// A kitchen modifier belongs to the preceding priced line only if both
// transcripts put it there, and the next priced product is identifiable.
// Do not move money or turn an unpriced modifier into another purchase.
export function retainMenuModifiers(p: Bill, h?: Bill | null): Bill {
  if (
    !h ||
    !p.total ||
    !p.items.length ||
    p.items.length > 120 ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (!a || !b) return p;
  const lines = a.split(/\r?\n/).map((s) => s.trim()),
    other = b.split(/\r?\n/).map((s) => s.trim());
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const dish = (s: string) => norm(s.replace(/^\d+ +/, ""));
  const priced = /^(.+?) +[$£€₱]?(\d+\.\d\d)$/;
  let changed = false;
  const items = p.items.map((item, i) => {
    const next = p.items[i + 1];
    if (!item.amount || !next?.amount) return item;
    const matches = lines.flatMap((line, k) => {
      const m = priced.exec(line);
      return m && m[2] === item.amount && dish(m[1]) === norm(item.description)
        ? [k]
        : [];
    });
    if (matches.length !== 1) return item;
    const k = matches[0],
      tail = lines[k + 1] ?? "",
      following = priced.exec(lines[k + 2] ?? "");
    if (
      !following ||
      following[2] !== next.amount ||
      dish(following[1]) !== norm(next.description) ||
      !/^(?:w[./] *|with |add |extra |no |ground |shredded |grilled |roasted |fried )[a-z][a-z '&.-]{1,36}$/i.test(
        tail,
      ) ||
      /\b(?:total|tax|server|charge|payment|discount|subtotal|tip|cash|table|order|guest|change|tender|service)\b/i.test(
        tail,
      ) ||
      p.items.some((r) => norm(r.description) === norm(tail))
    )
      return item;
    const positions = other.flatMap((s, j) =>
      norm(s) === norm(tail) ? [j] : [],
    );
    if (positions.length !== 1) return item;
    const j = positions[0],
      before = other[j - 1] ?? "",
      after = other[j + 1] ?? "";
    const prevRow = priced.exec(before),
      nextRow = priced.exec(after);
    const same =
      prevRow &&
      nextRow &&
      prevRow[2] === item.amount &&
      nextRow[2] === next.amount &&
      dish(prevRow[1]) === norm(item.description) &&
      dish(nextRow[1]) === norm(next.description);
    const shifted =
      dish(before) === norm(item.description) &&
      other[j - 2]?.replace(/^[$£€₱]/, "") === item.amount &&
      after.replace(/^[$£€₱]/, "") === next.amount &&
      dish(other[j + 2] ?? "") === norm(next.description);
    if (!same && !shifted) return item;
    changed = true;
    return { ...item, description: item.description + " · " + tail };
  });
  return changed
    ? {
        ...p,
        items,
        deviceItemEvidence: h.receiptText,
        requiresReview: true,
        confidence: Math.min(45, p.confidence),
      }
    : p;
}
