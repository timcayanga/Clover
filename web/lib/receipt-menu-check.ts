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
  // Some phone reads put both prices below their labels. Require the
  // same choice between the same two priced dishes in the other read.
  const choice = (
    item: Bill["items"][number],
    next?: Bill["items"][number],
  ) => {
    if (
      !next?.amount ||
      !/^(?:soft drinks?|beverages?|drinks?|side(?: dish)?|flavou?r|ice cream|soup of the day)$/.test(
        item.description.toLowerCase().replace(/^1 +/, "").trim(),
      )
    )
      return null;
    const label = (s: string) => norm(s.replace(/^1 +/, ""));
    const hits = lines.flatMap((line, k) => {
      const m = priced.exec(line),
        following = priced.exec(lines[k + 2] ?? "");
      const tail = lines[k + 1] ?? "";
      if (
        !m ||
        !following ||
        m[2] !== item.amount ||
        following[2] !== next.amount ||
        label(m[1]) !== label(item.description) ||
        label(following[1]) !== label(next.description) ||
        !/^[a-z][a-z '&.-]{1,36}$/i.test(tail) ||
        /\b(?:total|tax|server|change|payment|subtotal|tip|cash|table|order|guest|service|charge|discount|kitchen|seat|void|paid|balance|tender|dine in|take out)\b/i.test(
          tail,
        ) ||
        p.items.some((r) => label(r.description) === label(tail))
      )
        return [];
      return [tail];
    });
    if (hits.length !== 1) return null;
    const matches = other.filter(
      (s, j) =>
        norm(s) === norm(hits[0]) &&
        label(other[j - 2] ?? "") === label(item.description) &&
        other[j - 1]?.replace(/^[$£€₱]/, "") === item.amount &&
        label(other[j + 1] ?? "") === label(next.description) &&
        other[j + 2]?.replace(/^[$£€₱]/, "") === next.amount,
    );
    return matches.length === 1 ? hits[0] : null;
  };
  let changed = false;
  const items = p.items.map((item, i) => {
    const next = p.items[i + 1];
    if (!item.amount) return item;
    const selected = choice(item, next);
    if (selected) {
      changed = true;
      return { ...item, description: item.description + " · " + selected };
    }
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
    // A beverage choice can sit between two priced purchases while
    // the phone places the first price on its own line.
    if (
      /\b(?:drink|beverage|soda|juice|tea|coffee)\b/i.test(item.description) &&
      /^[a-z][a-z '-]{2,32}$/i.test(tail) &&
      next?.amount &&
      following &&
      following[2] === next.amount &&
      dish(following[1]) === norm(next.description) &&
      !/\b(?:total|tax|server|charge|payment|discount|subtotal|tip|cash|table|order|guest|change|tender|service|paid|receipt)\b/i.test(
        tail,
      ) &&
      !p.items.some((row) => norm(row.description) === norm(tail))
    ) {
      const matches = other.filter((line, j) => {
        const after = priced.exec(other[j + 1] ?? "");
        return (
          line === tail &&
          dish(other[j - 2] ?? "") === norm(item.description) &&
          other[j - 1]?.replace(/^[$£€₱]/, "") === item.amount &&
          after?.[2] === next.amount &&
          !!after &&
          dish(after[1]) === norm(next.description)
        );
      });
      if (matches.length === 1) {
        changed = true;
        return { ...item, description: item.description + " · " + tail };
      }
    }
    // A final exclusion belongs to the dish only when both reads
    // put it between the same price and the same dining-mode marker.
    if (
      !next &&
      /^no [a-z][a-z '-]{1,28}$/i.test(tail) &&
      /^(?:eat-in|dine-in|take-out|to go)$/i.test(lines[k + 2] ?? "") &&
      !/\b(?:tax|change|charge|tip|refund|payment)\b/i.test(tail)
    ) {
      const hits = other.filter((line, j) => {
        const before = priced.exec(other[j - 1] ?? "");
        return (
          line.replace(/^(?:tio|ro) /i, "no ").toLowerCase() ===
            tail.toLowerCase() &&
          before &&
          before[2] === item.amount &&
          dish(before[1]) === norm(item.description) &&
          other[j + 1] === lines[k + 2]
        );
      });
      if (hits.length === 1) {
        changed = true;
        return { ...item, description: item.description + " · " + tail };
      }
    }
    if (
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
    const subtotal =
      /^(?:(?:bar|food) +)?sub *tota[lt]:? +[$£€₱]?(\d+\.\d\d)$/i;
    const boundary = subtotal.exec(lines[k + 2] ?? "");
    const samePrevious =
      prevRow &&
      prevRow[2] === item.amount &&
      dish(prevRow[1]) === norm(item.description);
    const endsAtSubtotal =
      boundary && samePrevious && subtotal.exec(after)?.[1] === boundary[1];
    const nextMatches =
      next?.amount &&
      following &&
      following[2] === next.amount &&
      dish(following[1]) === norm(next.description);
    const same =
      nextMatches &&
      samePrevious &&
      nextRow &&
      nextRow[2] === next.amount &&
      dish(nextRow[1]) === norm(next.description);
    const shifted =
      nextMatches &&
      dish(before) === norm(item.description) &&
      other[j - 2]?.replace(/^[$£€₱]/, "") === item.amount &&
      after.replace(/^[$£€₱]/, "") === next.amount &&
      dish(other[j + 2] ?? "") === norm(next.description);
    if (!endsAtSubtotal && !same && !shifted) return item;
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

// On tilted receipts the final price can be paired with an unpriced modifier
// above it. A missing price leaves a double gap in the price column. Require
// both engines to see the same gap, numbered product and subtotal boundary.
export function alignLastMenuPrice(p: Bill, h?: Bill | null): Bill {
  if (
    !h ||
    h === p ||
    h.receiptText === p.receiptText ||
    h.currencyWarning ||
    (h.total && h.total !== p.total) ||
    !p.total ||
    p.items.length < 4 ||
    p.items.length > 100 ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length ||
    p.currencyWarning ||
    p.items.some((i) => !i.amount || !/^\d+\.\d\d$/.test(i.amount))
  )
    return p;
  const last = p.items[p.items.length - 1];
  const subtotal = p.items.reduce((sum, i) => sum + cents(i.amount!), 0);
  if (
    !cents(last.amount!) ||
    subtotal + cents(p.tax ?? "0") !== cents(p.total) ||
    [p.tip, p.rounding, p.discount, p.serviceCharge].some(Number)
  )
    return p;
  function proposed(source: string) {
    const lines = readReceiptOpticalEvidence(source);
    const middle = (r: (typeof lines)[number]) => (r.box[1] + r.box[3]) / 2;
    const ends = lines.filter((r) => /^sub *total:?$/i.test(r.text));
    if (ends.length !== 1) return null;
    const end = ends[0];
    const labels = lines
      .filter((r) => r.box[2] < 0.65 && middle(r) < middle(end))
      .sort((a, b) => middle(a) - middle(b));
    const product = labels.at(-1),
      modifier = labels.at(-2);
    if (!product || !modifier || key(modifier.text) !== key(last.description))
      return null;
    const name = /^1 +([a-z][a-z '&.()/-]{2,70})$/i.exec(product.text)?.[1];
    if (
      !name ||
      /\b(?:tax|total|cash|change|tip|discount|charge|paid|payment|order|table|guest|server|with|extra|add|no)\b/i.test(
        name,
      ) ||
      p.items.some((i) => key(i.description) === key(name))
    )
      return null;
    const prices = lines
      .filter((r) => r.box[0] > 0.65 && /^\d+\.\d\d$/.test(r.text))
      .sort((a, b) => middle(a) - middle(b));
    const stop = prices.findIndex(
      (r) => cents(r.text) === subtotal && middle(r) > middle(product),
    );
    if (stop < p.items.length) return null;
    const column = prices.slice(stop - p.items.length, stop);
    const price = column.at(-1)!;
    if (
      column.some(
        (r, i) =>
          r.text !== p.items[i].amount ||
          Math.abs(r.box[2] - price.box[2]) > 0.035,
      )
    )
      return null;
    const gaps = column.slice(1).map((r, i) => middle(r) - middle(column[i]));
    const finalGap = gaps.pop()!;
    const pitch = gaps.reduce((s, g) => s + g, 0) / gaps.length;
    const offset = middle(price) - middle(product);
    if (
      !(pitch > 0) ||
      gaps.some((g) => Math.abs(g - pitch) > 0.5 * pitch) ||
      Math.abs(finalGap - 2 * pitch) > 0.35 * pitch ||
      Math.abs(middle(product) - middle(modifier) - pitch) > 0.4 * pitch ||
      Math.abs(offset) > pitch ||
      Math.abs(middle(prices[stop]) - middle(end) - offset) > 0.5 * pitch
    )
      return null;
    return name;
  }
  const name = proposed(p.receiptText);
  if (!name || name !== proposed(h.receiptText)) return p;
  return {
    ...p,
    items: [
      ...p.items.slice(0, -1),
      { ...last, description: name, quantity: 1 },
    ],
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// An item subtotal can be correct even when a separately printed fee is
// missing from the parsed summary. Require both transcripts to contain the
// whole price sequence, and high-confidence optical evidence for each field.
export function matchingFeeSummary(
  p: Bill,
  witness?: Bill | null,
): Bill | null {
  if (
    !witness ||
    witness === p ||
    !p.merchantName ||
    !p.billDate ||
    !p.total ||
    !p.subtotal ||
    p.currency !== "USD" ||
    p.items.length < 2 ||
    p.items.length > 60 ||
    [p, witness].some(
      (x) =>
        x.currencyWarning ||
        x.currency !== p.currency ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        Number(x.tip) ||
        Number(x.discount) ||
        Number(x.rounding) ||
        Number(x.serviceCharge) ||
        (x.total && x.total !== p.total) ||
        (x.billDate && x.billDate !== p.billDate),
    )
  )
    return null;
  const raw = readLocalReceiptOcrText(p.receiptText)?.trim(),
    other = readLocalReceiptOcrText(witness.receiptText)?.trim();
  if (
    !raw ||
    !other ||
    raw === other ||
    [raw, other].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        hasConflictingCashSettlement(t) ||
        /\b(?:void|refund|unpaid|partial|deposit|discount|tip|gratuity|payment|paid|cash|change|tender|credit|service charge|CAD|EUR|PHP)\b|[€₱£]|[-(] *\$?\d+\.\d\d/i.test(
          t,
        ),
    )
  )
    return null;
  const evidence = readReceiptOpticalEvidence(p.receiptText);
  if (
    receiptDateDisagreements(evidence).length ||
    hasConflictingReceiptTotalReading(evidence)
  )
    return null;
  const date = /^(\d\d)\/(\d\d)\/(20\d\d)$/.exec(
    evidence.find((r) => /^\d\d\/\d\d\/20\d\d$/.test(r.text))?.text ?? "",
  );
  if (
    !date ||
    Number(date[2]) <= 12 ||
    p.billDate.slice(0, 10) !== date[3] + "-" + date[1] + "-" + date[2] ||
    !/\b[A-Z]{2} +\d{5}(?:-\d{4})?$/m.test(raw) ||
    [raw, other].some(
      (t) =>
        t.split("\n")[0] !== p.merchantName ||
        !t.includes(date[0]) ||
        t.match(/\d{1,2}\/\d{1,2}\/\d{2,4}/g)?.length !== 1,
    )
  )
    return null;
  const summary =
    /^Subtotal (\d+\.\d\d)\n(?:[a-z]{2,18}\n)?Tax (\d+\.\d\d)\n((?:Cust(?:omer)? Assistance|Processing|Convenience|Delivery|Packaging) Fee) (\d+\.\d\d)\nTotal (\d+\.\d\d)\nBalance Due \5$/im.exec(
      raw,
    );
  if (!summary) return null;
  const [, sub, tax, feeName, fee, total] = summary;
  if (
    sub !== p.subtotal ||
    total !== p.total ||
    (p.tax && p.tax !== tax) ||
    !cents(fee) ||
    !cents(tax) ||
    cents(sub) + cents(tax) + cents(fee) !== cents(total) ||
    !key(other).includes(key(feeName)) ||
    [raw, other].some(
      (t) =>
        t.match(/\bfee\b/gi)?.length !== 1 ||
        t.match(/\btax\b/gi)?.length !== 1,
    )
  )
    return null;
  const amounts: string[] = [],
    tokens = [p.merchantName, date[0], feeName, "Tax", "Subtotal", "Total"];
  let end = summary.index,
    sum = 0;
  for (const row of [...p.items].reverse()) {
    if (
      !row.amount ||
      !/^\d+\.\d\d$/.test(row.amount) ||
      !cents(row.amount) ||
      !/[a-z]/i.test(row.description) ||
      /\b(?:tax|fee|total|charge|server|table|guest)\b/i.test(
        row.description,
      ) ||
      !key(other).includes(key(row.description))
    )
      return null;
    const line = row.description + " " + row.amount + "\n";
    if (!raw.slice(0, end).endsWith(line)) return null;
    end -= line.length;
    sum += cents(row.amount);
    tokens.push(row.description);
    amounts.unshift(row.amount);
  }
  amounts.push(sub, tax, fee, total, total);
  if (
    sum !== cents(sub) ||
    [raw, other].some(
      (t) => (t.match(/\d+\.\d\d/g) ?? []).join("|") !== amounts.join("|"),
    )
  )
    return null;
  const trusted = evidence
    .filter((r) => (r.confidence ?? 0) >= 0.96)
    .map((r) => r.text);
  for (const token of [...tokens, ...amounts]) {
    const i = trusted.indexOf(token);
    if (i < 0) return null;
    trusted.splice(i, 1);
  }
  return {
    ...p,
    items: [
      ...p.items,
      { description: "Tax", amount: tax },
      { description: feeName, amount: fee },
    ],
    tax,
    deviceItemEvidence: witness.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// A year in a logo and a check number are outside the order. When the
// entire card sale is independently accounted for, use just the priced
// product and corroborated modifiers between the timestamp and subtotal.
export function matchingSingleCardSale(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    h === p ||
    !p.merchantName ||
    p.merchantName !== h.merchantName ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    !p.total ||
    p.total !== h.total ||
    [p, h].some(
      (x) =>
        x.currency !== "USD" ||
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        [x.tip, x.discount, x.rounding, x.serviceCharge].some(Number),
    )
  )
    return null;
  function read(b: Bill) {
    const t = readLocalReceiptOcrText(b.receiptText)?.trim(),
      evidence = readReceiptOpticalEvidence(b.receiptText);
    if (
      !t ||
      receiptDateDisagreements(evidence).length ||
      hasConflictingReceiptTotalReading(evidence) ||
      classifyUnsettledPurchaseDocument(t) ||
      hasConflictingCashSettlement(t) ||
      !t.split("\n").includes(b.merchantName!) ||
      !/\b[A-Z]{2} +\d{5}(?:-\d{4})?$/m.test(t) ||
      /\b(?:void|refund|discount|unpaid|partial|tip|gratuity|cash|change|deposit|declined|reversal|CAD|EUR|GBP|PHP)\b|[€£₱]/i.test(
        t,
      ) ||
      t.match(/\d{1,2}\/\d{1,2}\/\d{2,4}/g)?.length !== 1
    )
      return null;
    const order =
      /^Ordered: (\d{1,2})\/(\d{1,2})\/(\d{2}|20\d\d) (\d{1,2}:\d\d [AP]M)\n(1 [a-z][a-z '&.()/-]{1,80}) \$(\d+\.\d\d)\n((?:[a-z0-9 '&.()/-]{1,50}\n){0,3})Subtotal \$\6\nTax \$(\d+\.\d\d)\nTotal \$(\d+\.\d\d)$/im.exec(
        t,
      );
    if (!order) return null;
    const [, month, day, year, time, label, amount, tail, tax, total] = order;
    const date = [
      year.length === 2 ? "20" + year : year,
      month.padStart(2, "0"),
      day.padStart(2, "0"),
    ].join("-");
    const after = t.slice(order.index + order[0].length);
    if (
      b.billDate!.slice(0, 10) !== date ||
      b.total !== total ||
      b.tax !== tax ||
      !cents(amount) ||
      !cents(tax) ||
      cents(amount) + cents(tax) !== cents(total) ||
      !/^Authori[sz]ation Approved$/im.test(after) ||
      !/^Transact *ion Type Sale$/im.test(after) ||
      /[$]|\d+[.,]\d\d\b/.test(t.slice(0, order.index) + after) ||
      /\b(?:total|tax|charge|payment|fee|balance|subtotal)\b|\d+[.,]\d\d/i.test(
        label + " " + tail,
      )
    )
      return null;
    return {
      time,
      label,
      amount,
      tax,
      notes: tail.trim().split("\n").filter(Boolean),
    };
  }
  const a = read(p),
    b = read(h);
  if (
    !a ||
    !b ||
    a.time !== b.time ||
    a.label !== b.label ||
    a.amount !== b.amount ||
    a.tax !== b.tax ||
    a.notes.length !== b.notes.length
  )
    return null;
  const clean = (s: string) => s.replace(/\b01?l(?=[a-z]{3,}\b)/gi, "Ol");
  const notes: string[] = [];
  for (const [i, raw] of a.notes.entries()) {
    const note = clean(raw);
    if (key(note) !== key(clean(b.notes[i]))) {
      // Keep a disputed trailing annotation in the optical evidence.
      if (
        i !== a.notes.length - 1 ||
        !/^[a-z]+$/i.test(raw) ||
        !/^[a-z]+$/i.test(b.notes[i])
      )
        return null;
      continue;
    }
    if (!/^[a-z][a-z '&.()/-]*$/i.test(note)) return null;
    notes.push(note);
  }
  return {
    ...p,
    subtotal: a.amount,
    items: [
      {
        description: [a.label, ...notes].join(" · "),
        quantity: 1,
        amount: a.amount,
      },
    ],
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// The same priced menu word must appear in both transcripts. Limit repairs
// to known OCR substitutions, with a unique dictionary match. In particular
// never infer a product from a price alone or remove numeric product codes.
export function pairedMenuSpelling(p: Bill, h?: Bill | null): Bill {
  if (
    !h ||
    !p.items.length ||
    p.items.length > 120 ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (!a || !b || a === b) return p;
  const vocabulary = new Set([
    ...menuWords,
    "veggie",
    "drink",
    "vegetarian",
    "traditional",
    "grilled",
    "special",
    "original",
    "organic",
  ]);
  function indexed(text: string) {
    const index = new Map<number, string[][]>();
    for (const row of text.split(/\r?\n/)) {
      const m = /^(.{1,150})\s+[$£€₱]? *(\d{1,7}\.\d\d)\s*$/.exec(row);
      if (!m) continue;
      const price = cents(m[2]),
        entries = index.get(price) ?? [];
      entries.push(m[1].toLowerCase().match(/[a-z0-9]+/g) ?? []);
      index.set(price, entries);
    }
    return index;
  }
  const left = indexed(a),
    right = indexed(b);
  const resembles = (w: string, target: string) =>
    w.length === target.length &&
    [...w].every(
      (c, i) =>
        c === target[i] ||
        (c === "1" && "il".includes(target[i])) ||
        (c === "r" && target[i] === "n") ||
        (c === "l" && target[i] === "i"),
    );
  let changed = false;
  const items = p.items.map((item) => {
    if (!item.amount) return item;
    const l = left.get(cents(item.amount)),
      r = right.get(cents(item.amount));
    if (!r) return item;
    // Short menu abbreviations are ambiguous. Only accept an observed
    // r/n repair when the entire label matches at this price and the
    // original spelling occurs once in the other transcript.
    const words = item.description.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    // A cut with a weight or a preparation followed by a food noun
    // supplies context for narrow letter confusions. Require the same
    // damaged word in both price columns and keep the suggested edit open.
    const culinary = item.description.replace(
      /\b[a-z]{5,14}(?= +(?:steak|fish|rice|vegetables|dumplings|shrimp|broccoli|\d{1,2}\b))/gi,
      (word) => {
        const lower = word.toLowerCase();
        if (
          !l ||
          l.length !== 1 ||
          r.length !== 1 ||
          !l[0].includes(lower) ||
          !r[0].some((token) => token.replace(/0$/, "o") === lower)
        )
          return word;
        const terms = [
          "steamed",
          "grilled",
          "roasted",
          "braised",
          "smoked",
          "sauteed",
          "delmonico",
          "tenderloin",
          "sirloin",
          "ribeye",
        ];
        if (terms.includes(lower)) return word;
        const candidates = terms.filter(
          (term) =>
            term.length === lower.length &&
            [...term].filter((c, j) => c !== lower[j]).length === 1 &&
            [...term].every(
              (c, j) =>
                c === lower[j] ||
                ["nm", "ae", "li", "il"].includes(lower[j] + c),
            ),
        );
        if (candidates.length !== 1) return word;
        const clean = candidates[0];
        return word === word.toUpperCase()
          ? clean.toUpperCase()
          : word[0] === word[0].toUpperCase()
            ? clean[0].toUpperCase() + clean.slice(1)
            : clean;
      },
    );
    if (culinary !== item.description) {
      changed = true;
      return { ...item, description: culinary };
    }
    const abbreviated = item.description
      .match(/\b[a-z]{3,9}r\b/gi)
      ?.find((word) =>
        /^(?:blkbn|chkn|bcn|brwn|grn|onion|salmon|chicken)$/i.test(
          word.slice(0, -1) + "n",
        ),
      );
    if (
      abbreviated &&
      a.toLowerCase().split(abbreviated.toLowerCase()).length === 2
    ) {
      const corrected =
        abbreviated.slice(0, -1) + (abbreviated.endsWith("R") ? "N" : "n");
      const target = words
        .map((w) =>
          w === abbreviated.toLowerCase() ? corrected.toLowerCase() : w,
        )
        .join(" ");
      const matches = r.filter(
        (row) => row.join(" ").replace(/^1 /, "") === target,
      );
      if (matches.length === 1) {
        changed = true;
        return {
          ...item,
          description: item.description.replace(abbreviated, corrected),
        };
      }
    }
    if (!l) return item;
    // A dropped letter can survive both optical reads. Restrict phrase
    // corrections to common dishes with one matching price in both.
    if (
      /\bFench +(?:Toast|Fries|Onion)\b/i.test(item.description) &&
      [l, r].every(
        (rows) =>
          rows.length === 1 &&
          rows[0].join(" ").replace(/^1 /, "") === words.join(" "),
      )
    ) {
      changed = true;
      return {
        ...item,
        description: item.description.replace(/\bFench\b/i, "French"),
      };
    }
    const description = item.description.replace(
      /\b[a-zA-Z1]{5,}\b/g,
      (word) => {
        const w = word.toLowerCase();
        if (vocabulary.has(w) || !/[1rl]/.test(w)) return word;
        // Equal prices are common. Require exactly one matching word
        // at that price in each read, even if other products cost the same.
        const options = [...vocabulary].filter((t) => {
          if (!resembles(w, t)) return false;
          const hits = [l, r].map((rows) =>
            rows.flat().filter((x) => resembles(x, t)),
          );
          return (
            hits.every((words) => words.length === 1) &&
            hits.some((words) => words[0] === w) &&
            (hits.some((words) => words[0] === t) || w.includes("1"))
          );
        });
        if (options.length !== 1) return word;
        const t = options[0];
        return word === word.toUpperCase()
          ? t.toUpperCase()
          : word[0] === word[0].toUpperCase()
            ? t[0].toUpperCase() + t.slice(1)
            : t;
      },
    );
    if (description === item.description) return item;
    changed = true;
    return { ...item, description };
  });
  return changed
    ? {
        ...p,
        items,
        deviceItemEvidence: p.deviceItemEvidence ?? h.receiptText,
        requiresReview: true,
        confidence: Math.min(45, p.confidence),
      }
    : p;
}

// A table/guest line can get glued to the first purchase in both parsers.
// Retry the row boundaries using the printed table, without paying for a
// third read. Require two complete, independently balanced item sequences.
export function pairedGuestTable(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !p.merchantName ||
    !h.merchantName ||
    key(p.merchantName) !== key(h.merchantName) ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    !p.currency ||
    p.currency !== h.currency ||
    p.receiptText === h.receiptText ||
    p.items.length < 2 ||
    p.items.length !== h.items.length
  )
    return null;
  const parse = (bill: Bill) => {
    if (
      !bill.total ||
      !bill.tax ||
      !bill.subtotal ||
      bill.currencyWarning ||
      [bill.discount, bill.tip, bill.serviceCharge, bill.rounding].some(Number)
    )
      return null;
    const text = readLocalReceiptOcrText(bill.receiptText);
    const guests = /^table\s*:\s*\d+\s+guests\s*:\s*\d+\b/i;
    if (
      !text ||
      !guests.test(bill.items[0].description) ||
      /\b(?:void|refund|discount|tip|service charge|gratuity|deposit|balance|partial|change)\b/i.test(
        text,
      ) ||
      classifyUnsettledPurchaseDocument(text) ||
      hasConflictingCashSettlement(text)
    )
      return null;
    const evidence = readReceiptOpticalEvidence(bill.receiptText);
    if (
      receiptDateDisagreements(evidence).length ||
      hasConflictingReceiptTotalReading(evidence)
    )
      return null;
    const rows = text
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const at = rows.findIndex(
      (s) => guests.test(s) && /^table\s*:\s*\d+\s+guests\s*:\s*\d+$/i.test(s),
    );
    if (
      at < 0 ||
      key(rows[0]) !== key(bill.merchantName!) ||
      rows.filter((s) => /^total\b/i.test(s)).length !== 1
    )
      return null;
    const end = at + 1 + bill.items.length;
    const sums = rows
      .slice(end, end + 3)
      .map((s) => s.replace(/\s/g, ""))
      .join("|")
      .match(
        /^subtotal:?(\d+\.\d\d)\|tax\d?:?(\d+\.\d\d)\|total:?\$?(\d+\.\d\d)$/i,
      );
    if (
      !sums ||
      cents(sums[1]) !== cents(bill.subtotal) ||
      cents(sums[2]) !== cents(bill.tax) ||
      cents(sums[3]) !== cents(bill.total) ||
      cents(bill.subtotal) + cents(bill.tax) !== cents(bill.total)
    )
      return null;
    const items = [];
    for (const [i, item] of bill.items.entries()) {
      const m = rows[at + 1 + i]?.match(
        /^1\s+((?:\([a-z]{1,4}\)\s*)?[a-z][a-z '&-]{2,48})\s+(\d+\.\d\d)$/i,
      );
      if (
        !m ||
        !item.amount ||
        cents(item.amount) !== cents(m[2]) ||
        cents(item.amount) <= 0 ||
        !key(item.description).endsWith(key(m[1]))
      )
        return null;
      items.push({
        ...item,
        amount: item.amount,
        description: m[1].replace(/\)\s*/, ") "),
        quantity: 1,
        unitPrice: item.amount,
        wrapped: false,
      });
    }
    return items.reduce((sum, i) => sum + cents(i.amount), 0) ===
      cents(bill.subtotal)
      ? items
      : null;
  };
  const a = parse(p),
    b = parse(h);
  if (
    !a ||
    !b ||
    a.some(
      (item, i) =>
        item.description.toLowerCase() !== b[i].description.toLowerCase() ||
        cents(item.amount) !== cents(b[i].amount),
    ) ||
    p.tax !== h.tax ||
    p.total !== h.total
  )
    return null;
  return {
    ...p,
    items: a,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, p.confidence),
  };
}

// A wrapped combo can put the price on the meal and its choices below it.
// Use both readings of that same priced block. Never spell-correct a
// merchant, a stock identifier, or a word from a different meal.
export function pairedMenuTerms(p: Bill, raw: string, phone?: string): Bill {
  if (
    !phone ||
    !p.items.length ||
    p.items.length > 120 ||
    p.participants.length ||
    p.splitAllocations.length
  )
    return p;
  const a = readLocalReceiptOcrText(raw),
    b = readLocalReceiptOcrText(phone);
  if (!a || !b || a === b) return p;
  function blocks(text: string) {
    const result = new Map<number, string[]>();
    let active: string[] | undefined;
    for (const row of text.split(/\r?\n/)) {
      const price = /^(.+?) +[$£€₱]?(\d{1,7}\.\d\d)\s*$/.exec(row);
      if (price) {
        const n = cents(price[2]);
        active = [price[1]];
        result.set(n, result.has(n) ? [] : active);
      } else if (
        active &&
        active.length < 10 &&
        /^[a-z][a-z '&-]{1,42}$/i.test(row)
      )
        active.push(row);
      else active = undefined;
    }
    return result;
  }
  const left = blocks(a),
    right = blocks(b);
  let changed = false;
  const items = p.items.map((item) => {
    if (!item.amount) return item;
    const l = left.get(cents(item.amount)),
      r = right.get(cents(item.amount));
    if (!l?.length || !r?.length) return item;
    let description = item.description;
    // Recover a dropped qualifier only from matching quantity, label
    // and extended price. Never infer the unit price from damaged digits.
    const qualified = [l, r].map((rows) =>
      /^(\d{1,2}) +([a-z]{3,14} +[a-z]{3,18}) +\d+\.\d\d$/i.exec(rows[0]),
    );
    const [u, v] = qualified;
    if (
      u &&
      v &&
      u[1] === v[1] &&
      Number(u[1]) === item.quantity &&
      u[2] === v[2] &&
      u[2].endsWith(" " + description) &&
      !/^(?:item|total|tax|amount|price|qty|cash|card|subtotal) /i.test(u[2])
    )
      description = u[2];
    if (
      /^ADD Leaf Lettu$/i.test(description) &&
      [l, r].every((rows) => /^ADD Leaf Lett[a-z. ]{1,5}$/i.test(rows[0]))
    )
      description = "ADD Leaf Lettuce";
    // Common narrow glyph errors. Require the observed variant in one
    // read and either the correct word or a matching damaged form in both.
    const rules: [RegExp, RegExp, string, boolean][] = [
      [
        /\b(Med|Sm|Lg|Small|Medium|Large|French|Curly) +Frtes\b/i,
        /\b(?:Med|Sm|Lg|Small|Medium|Large|French|Curly) +Fr[ti]es\b/i,
        "$1 Fries",
        false,
      ],
      [/\bDr +Peppen\b/i, /\bDr +Peppe[nr]\b/i, "Dr Pepper", true],
      [
        /\bPren +(Dog|Burger|Glass|Wine|Beer|Cocktail)\b/i,
        /\bPre[nm] +(?:Dog|Burger|Glass|Wine|Beer|Cocktail)\b/i,
        "Prem $1",
        true,
      ],
      [
        /\bAnerican +(Ch|Cheese)\b/i,
        /\bA[nm]erican +ch(?:a|eese)?\b/i,
        "American $1",
        true,
      ],
      [/\bVegg1e\b/i, /\bVegg[1it]e\b/i, "Veggie", false],
      [
        /\bDb1 +(Qtr|Burger|Cheese)\b/i,
        /\bDb[1l] +(?:Qtr|Burger|Cheese)/i,
        "Dbl $1",
        true,
      ],
    ];
    for (const [bad, variant, replacement, requireClean] of rules) {
      if (!bad.test(description)) continue;
      const hits = [l, r].map((rows) =>
        rows.filter((row) => variant.test(row)),
      );
      if (hits.some((h) => h.length !== 1) || !hits.some((h) => bad.test(h[0])))
        continue;
      if (requireClean && hits.every((h) => bad.test(h[0]))) continue;
      const normalize = (s: string) =>
        s
          .toLowerCase()
          .replace(/ +/g, " ")
          .replace(/fries|frtes/g, "fries")
          .replace(/vegg[1it]e/g, "veggie")
          .replace(/american cha$/, "american ch");
      const phrase = normalize(
        description.match(bad)![0].replace(bad, replacement),
      );
      if (
        !hits.every(
          (h) =>
            normalize(h[0].match(variant)![0].replace(bad, replacement)) ===
            phrase,
        )
      )
        continue;
      description = description.replace(bad, replacement);
    }
    if (description === item.description) return item;
    changed = true;
    return { ...item, description };
  });
  return changed
    ? {
        ...p,
        items,
        requiresReview: true,
        confidence: Math.min(p.confidence, 55),
      }
    : p;
}
