import {stationMenu,stationText} from "./receipt-station-menu";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { reviewedCalendarDay, readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { receiptEditDistance } from "./receipt-paired-header";

const key = (s: string) =>
  s
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
const cents = (v: unknown) =>
  typeof v === "number" &&
  Number.isFinite(v) &&
  Math.abs(v * 100 - Math.round(v * 100)) < 1e-6
    ? Math.round(v * 100)
    : NaN;
const fmt = (n: number) => (n / 100).toFixed(2);
// Only repair scanner suggestions. Never replace assigned, complimentary,
// credited or already accepted rows.
function protectedBasket(p: Bill, printedTable?: number) {
  return !!(
    p.participants.length ||
    p.splitAllocations.length ||
    p.currencyWarning ||
    p.currency === "MIXED" ||
    p.items.some(
      (i) =>
        i.participantIds?.length ||
        i.complimentary ||
        (Number(i.amount) < 0 &&
          !(
            printedTable &&
            /^Table$/i.test(i.description) &&
            -Number(i.amount) === printedTable
          )),
    ) ||
    (p.total &&
      p.items.length &&
      !p.requiresReview &&
      !p.itemAmountsNeedReview &&
      p.confidence >= 80)
  );
}
function printedDay(value: unknown, text: string) {
  if (typeof value !== "string" || !/^20\d\d-\d\d-\d\d$/.test(value))
    return null;
  const date = new Date(value + "T00:00:00Z");
  if (
    !Number.isFinite(+date) ||
    +date > Date.now() + 86400000 ||
    !date.toISOString().startsWith(value)
  )
    return null;
  const [y, m, d] = value.split("-").map(Number);
  const month = "JanFebMarAprMayJunJulAugSepOctNovDec".slice(
    (m - 1) * 3,
    m * 3,
  );
  if (
    new RegExp(
      "\\b" + month + " *0?" + d + "['’] *" + (y % 100) + "\\b",
      "i",
    ).test(text)
  )
    return date.toISOString();
  const dates = [
    ...text.matchAll(/\b(\d{1,4})([.\/-]) *(\d{1,2})\2 *(\d{2,4})\b/g),
  ];
  if (
    !dates.length ||
    dates.some((t) => {
      const [a, b, c] = [t[1], t[3], t[4]].map(Number);
      return (
        !(a === y && b === m && c === d) &&
        !(
          (c === y || c === y % 100) &&
          ((a === m && b === d) || (a === d && b === m))
        )
      );
    })
  )
    return null;
  return date.toISOString();
}
function amounts(text: string) {
  return [...text.matchAll(/(?<!\d)(\d{1,7})[.,] *(\d\d)(?!\d)/g)].map(
    (m) => Number(m[1]) * 100 + Number(m[2]),
  );
}
function merchant(raw: unknown, source: string, second: string) {
  if (typeof raw !== "string" || raw.length > 100 || key(raw).length < 3)
    return null;
  const head = (s: string) =>
    s
      .trim()
      .split(/\r?\n/)
      .slice(0, 8)
      .map((t) => t.trim());
  const lines = head(source),
    target = key(raw);
  if (
    lines[0] &&
    lines[1] &&
    key(lines[0] + lines[1]) === target &&
    new RegExp("^Store[.: ]+" + key(lines[1]) + " *$", "im").test(source)
  )
    return lines[0];
  if (
    /^(?:restaurant|cafe|hotel)$/i.test(lines[0]) &&
    /^[A-Za-zÀ-ÿ-]{4,25}$/.test(lines[1]) &&
    target.startsWith(key(lines[0])) &&
    receiptEditDistance(target, key(lines[0] + lines[1])) <= 2
  )
    return lines[0] + " " + lines[1];
  if (
    lines.slice(0, 4).map(key).join("") === target &&
    /^(?:hotel|inn|regency)$/i.test(lines[1])
  )
    return lines.slice(0, 2).join(" ");
  if (
    lines.length >= 3 &&
    key(lines[0] + lines[1] + lines[2]) === target &&
    /\b(?:cafe|restaurant|bar)$/i.test(lines[2]) &&
    source
      .toLowerCase()
      .includes((lines[0] + " " + lines[1] + " ").toLowerCase())
  )
    return lines[0] + " " + lines[1];
  const options = lines
    .flatMap((s, i) => [s, s + " " + (lines[i + 1] ?? "")])
    .filter((s) => s.length <= 100 && key(s).length >= 3);
  if (options.some((s) => key(s) === target))
    return raw.trim().replace(/\s+/g, " ");
  if (
    target.length >= 8 &&
    options.some((s) => receiptEditDistance(key(s), target) === 1) &&
    key(source.slice(100)).includes(target.slice(0, 7))
  )
    return raw.trim();
  const other = key(head(second).join(" "));
  const firstWord = raw.trim().split(/\s+/)[0];
  if (
    key(firstWord).length >= 6 &&
    receiptEditDistance(key(lines[0]), key(firstWord)) === 1 &&
    other.includes(key(firstWord).slice(0, -1)) &&
    /airport/i.test(source)
  )
    return firstWord;
  // Exclude a descriptive tagline when the domain corroborates the shorter brand.
  const words = raw.trim().split(/\s+/);
  for (let n = 2; n < words.length; n++) {
    const prefix = words.slice(0, n).join(" "),
      k = key(prefix);
    if (
      k.length >= 7 &&
      /\b(?:cuisine|restaurant|cafe)\b/i.test(words.slice(n).join(" ")) &&
      [...source.matchAll(/\bwww\.([a-z]{6,})\./gi)].some(
        (m) => receiptEditDistance(key(m[1]), k) <= 1,
      )
    )
      return prefix;
  }
  const brand = target.replace(/coffee$/, "");
  if (
    brand.length >= 5 &&
    options.some((s) => key(s) === brand) &&
    other.includes(brand)
  )
    return raw.trim();
  if (
    target.length >= 5 &&
    key(source).includes(target + "restaurant") &&
    key(second).includes(target)
  )
    return raw.trim();
  if (
    target.length >= 6 &&
    options.some((s) => receiptEditDistance(key(s), target) === 1) &&
    other.includes(target.slice(0, -1))
  )
    return raw.trim();
  if (
    target.length >= 6 &&
    [source, second].some((t) =>
      [
        ...t.matchAll(
          /(?:www\.)?([a-z]{5,})\.co(?:m|ns)\.(?:sg|uk|au)|([a-z]{5,})\.com/gi,
        ),
      ].some((m) => receiptEditDistance(key(m[1] ?? m[2]), target) <= 1),
    ) &&
    /\b(?:restaurant|cuisine|table)\b/i.test(source)
  )
    return raw.trim();
  return (
    options.find(
      (s) =>
        (other.includes(key(s)) || /^(restaurant|cafe|hotel|bar) /i.test(s)) &&
        receiptEditDistance(key(s), target) === 1,
    ) ?? null
  );
}
function supportedName(name: string, text: string, other: string) {
  const word = key(name);
  if (!word) return false;
  if (text.includes(word) || other.includes(word)) return true;
  return false;
}
// Rescue a complete visual basket only when the optical evidence supports
// every price occurrence, every product, and the payable independently.
// Keep the source envelope and require review before any shared allocation.
export function reviewVerifiedBasket(
  p: Bill,
  raw: string,
  secondary: string | undefined,
  v?: Record<string, unknown>,
): Bill {
  if (
    !v ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 70 ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.currencyWarning ||
    p.currency === "MIXED" ||
    Number(p.discount) ||
    Number(p.rounding) ||
    !Array.isArray(v.line_items) ||
    !v.line_items.length ||
    v.line_items.length > 100 ||
    (Array.isArray(v.split_allocations) && v.split_allocations.length)
  )
    return p;
  const a = readLocalReceiptOcrText(raw)?.trim(),
    b = secondary ? (readLocalReceiptOcrText(secondary) ?? "") : "";
  if (
    !a ||
    classifyUnsettledPurchaseDocument(a) ||
    /(?:^|\s)- *[$€£]?\d+[.,]\d\d\b/m.test(a) ||
    /\b(?:refund|voided|cashback|discount|complimentary|free item|partial payment|coupon)\b/i.test(
      a.replace(/^Discount *: *0[.,]00 *$/gim, ""),
    )
  )
    return p;
  // Some registers print the SKU on the priced row and the sale name
  // underneath. A quantity of one plus an inclusive tax recap distinguishes
  // this layout from two independently charged products.
  // A table identifier such as T-04 can be misread as a credit.
  const tableNumber = /^Table *: *T-(\d{1,4}) *$/im.exec(a);
  if (protectedBasket(p, Number(tableNumber?.[1]))) return p;
  const single = singleInclusiveRow(a);
  if (
    (p.backupParser.confidence ?? 0) >= 80 &&
    single &&
    b !== a &&
    b.includes(single[2]) &&
    amounts(b).includes(cents(Number(single[1]))) &&
    cents(Number(single[3])) + cents(Number(single[4])) === cents(v.total) &&
    cents(v.total) === cents(Number(single[1])) &&
    Number(p.total) === v.total &&
    (!v.currency ||
      v.currency === p.currency ||
      (v.currency === "RM" && p.currency === "MYR")) &&
    v.line_items.some(
      (r) =>
        r &&
        key(String(r.description)) === key(single[2]) &&
        r.amount === v.total,
    ) &&
    !v.line_items.some((r) => r?.participant_allocations?.length) &&
    !p.serviceCharge &&
    !p.tip &&
    !v.discount &&
    !v.tip &&
    !v.service_charge
  )
    return {
      ...p,
      items: [{ description: single[2], amount: single[1] }],
      subtotal: single[1],
      tax: null,
      reviewOnlyItems: [],
      requiresReview: true,
      itemAmountsNeedReview: true,
      confidence: Math.min(45, p.confidence),
    };
  // Bilingual menus may put translated names below the price rows.
  // Require a printed count, exact payable, adjacent price evidence and
  // independently supported names. Leave conflicting dates for review.
  const count = /^Line *: *(\d+) +Total\b/im.exec(a);
  const trade = typeof v.merchant_raw === "string" ? v.merchant_raw.trim() : "";
  const heading =
    trade &&
    !/restaurant$/i.test(trade) &&
    [a, b].every((t) =>
      t
        .split("\n")
        .slice(0, 5)
        .some((l) => /^restaurant$/i.test(l)),
    )
      ? trade + " Restaurant"
      : trade;
  if (
    count &&
    b &&
    b !== a &&
    Number(count[1]) === v.line_items.length &&
    v.currency === p.currency &&
    p.currency === "USD" &&
    !p.tip &&
    !p.serviceCharge &&
    !v.tip &&
    !v.service_charge &&
    !v.discount &&
    !v.tax &&
    typeof v.merchant_raw === "string" &&
    (!p.total || cents(Number(p.total)) === cents(v.total)) &&
    typeof v.total === "number" &&
    a.split("\n").includes("$" + fmt(cents(v.total))) &&
    b.includes("$" + fmt(cents(v.total))) &&
    key(v.merchant_raw).length >= 12 &&
    v.merchant_raw.length <= 100 &&
    [a, b].every((source) => {
      const lines = source.split("\n").slice(0, 5),
        target = key(heading);
      return lines.some((t, i) => {
        if (key(t) === target) return true;
        const printed = key(t + (lines[i + 1] ?? ""));
        return (
          printed.startsWith(target.slice(0, 5)) &&
          printed.endsWith(target.slice(-5)) &&
          receiptEditDistance(printed, target) <=
            Math.min(7, Math.floor(target.length * 0.24))
        );
      });
    })
  ) {
    const lines = a.split("\n"),
      used = new Set<number>(),
      items: Bill["items"] = [];
    let sum = 0;
    for (const r of v.line_items) {
      if (
        !r ||
        r.participant_allocations?.length ||
        typeof r.description !== "string" ||
        key(r.description).length < 7 ||
        !(cents(r.amount) > 0) ||
        r.quantity > 1
      )
        break;
      const i = lines.findIndex(
        (t, k) =>
          k > 0 &&
          !used.has(k) &&
          amounts(lines[k - 1]).includes(cents(r.amount)) &&
          receiptEditDistance(key(t), key(r.description)) <=
            Math.min(
              b
                .split("\n")
                .some(
                  (other) =>
                    receiptEditDistance(key(other), key(r.description)) <= 4,
                )
                ? 4
                : 3,
              Math.floor(key(r.description).length / 5),
            ),
      );
      if (i < 0) break;
      used.add(i);
      items.push({ description: r.description, amount: fmt(cents(r.amount)) });
      sum += cents(r.amount);
    }
    if (items.length === v.line_items.length && sum === cents(v.total))
      return {
        ...p,
        merchantName: heading,
        billDate: p.disputedSaleDate ? p.billDate : reviewedCalendarDay(raw, p.billDate),
        items,
        total: fmt(sum),
        subtotal: fmt(sum),
        tax: null,
        reviewOnlyItems: [],
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(35, p.confidence),
      };
  }
  // Moderate visual confidence can only supply the counted, independently
  // priced review basket above. Keep the stricter gate everywhere else.
  if ((p.backupParser.confidence ?? 0) < 80) return p;
  const cash = reviewCashGlyph(p, a, b, v);
  if (cash) return cash;
  const computed = reviewNumberedExtensions(p, a, b, v);
  if (computed) return computed;
  const total = cents(v.total);
  if (!(total > 0) || (p.total && Math.round(Number(p.total) * 100) !== total))
    return p;
  const currency = v.currency === "RM" ? "MYR" : v.currency;
  const location =
    /\bEURO\b|€/.test(a) ||
    (/\bAmsterdam\b/i.test(a) && /\bBTW\b/i.test(a)) ||
    (/\bNIE\b/.test(a) && /\bCALLE\b/i.test(a) && /\bIVA\b/.test(a))
      ? "EUR"
      : /\bS[It]NGAPORE\b|\.sg\b/i.test(a) &&
          /\b(?:GST|Singapore|Tel)\b/i.test(a)
        ? "SGD"
        : /\bSdn Bhd\b/i.test(a) && /\b(?:RM|Govt Tax)\b/i.test(a)
          ? "MYR"
          : null;
  const php =
    currency === "PHP" &&
    p.currency === "USD" &&
    /\.ph\b|philippines?\b/i.test(a) &&
    /₱|\bPHP\b|\bP +\d+\.\d\d/i.test(a) &&
    !/[\$]|\bUSD\b/.test(a);
  const resolved = php
    ? "PHP"
    : location && p.currency === "USD" && !/\bUSD\b/.test(a)
      ? location
      : p.currency;
  if (
    currency &&
    currency !== resolved &&
    !(currency === "USD" && location === resolved && !/\bUSD\b/.test(a))
  )
    return p;
  if (
    resolved !== p.currency &&
    (p.currencySource === "receipt_location" ||
      p.currencyMentions?.some((c) => c !== resolved))
  )
    return p;
  const sources = {
    currency: resolved,
    ...(resolved !== p.currency
      ? { currencySource: "receipt_location" as const }
      : {}),
  };
  const prices = amounts(a);
  const take = (n: number) => {
    const i = prices.indexOf(n);
    if (i < 0) return false;
    prices.splice(i, 1);
    return true;
  };
  const subtotalOnly = !take(total);
  if (
    subtotalOnly &&
    !(
      p.total === fmt(total) &&
      cents(v.subtotal) + cents(v.tax) === total &&
      prices.includes(cents(v.subtotal)) &&
      /sales.tax/i.test(a) &&
      amounts(b).includes(cents(v.tax))
    )
  )
    return p;
  if (
    !/(?:tot[a4]|tota|amount|payment due|balance due|betrag|summe|totaal|grand|cash|paid)/i.test(
      a,
    )
  )
    return p;
  const table = a.split(/\r?\n/);
  if (
    /^(?:grand )?total\s+[$£€]?\d+[.,]\d\d\s*$/im.test(a) &&
    table.some(
      (t) =>
        /^(?:grand )?total +[$£€]?\d+[.,]\d\d *$/i.test(t) &&
        amounts(t)[0] !== total,
    )
  )
    return p;
  const left = key(a),
    right = key(b),
    items: Bill["items"] = [];
  let sum = 0;
  for (const row of v.line_items) {
    if (
      !row ||
      row.participant_allocations?.length ||
      (row.currency && row.currency !== (currency || p.currency))
    )
      return p;
    if (row.amount == null) return p;
    const cost = cents(row.amount);
    let q = row.quantity ?? 1;
    // A quantity token can actually be a size code (e.g. 1S). Retain
    // the printed extension, without asserting a count, only if the row
    // explicitly prints the same unit and extended price.
    if (
      q > 1 &&
      cents(row.unit_price) === cost &&
      table.some(
        (t) =>
          key(t).includes(key(String(row.description))) &&
          amounts(t).filter((n) => n === cost).length === 2,
      )
    )
      q = 1;

    if (
      !(cost > 0) ||
      !Number.isSafeInteger(q) ||
      q < 1 ||
      q > 1000 ||
      (row.unit_price != null && cents(row.unit_price) * q !== cost) ||
      typeof row.description !== "string"
    )
      return p;
    let name = row.description.trim();
    if (
      /^[A-Z ]+ X$/.test(name) &&
      table.some(
        (t) =>
          t.startsWith(name.slice(0, -2) + " ") &&
          /\d{10,14}/.test(t) &&
          amounts(t).includes(cost),
      )
    )
      name = name.slice(0, -2);
    if (
      /^\d+ +[x×] +\d+[.,]\d\d$/i.test(name) &&
      v.line_items.some(
        (t) =>
          t !== row &&
          t?.amount === row.amount &&
          key(a).includes(key(String(t?.description ?? ""))),
      ) &&
      amounts(a).filter((n) => n === cost).length ===
        v.line_items.filter((t) => t.amount === row.amount).length - 1
    )
      continue;
    name = name.replace(/ +\d{10,14}$/, "");
    if (
      !name ||
      name.length > 180 ||
      /^(?:sub[ -]?total|total|tax|vat|gst|tip|service charge|cash|change|balance|payment|visa|mastercard|gcash|amount due)\b/i.test(
        name,
      )
    )
      return p;
    // Prefer a clearly printed accent over a one-character visual error.
    const optical = table.filter(
      (t) =>
        amounts(t).includes(cost) && /^[A-Za-zÀ-ÿ]{9,} +\d+[.,]\d\d/.test(t),
    );
    const spelling = optical[0]?.split(" ")[0];
    if (
      optical.length === 1 &&
      spelling &&
      receiptEditDistance(key(spelling), key(name)) === 1 &&
      spelling.normalize("NFD") !== spelling
    )
      name = spelling;
    // A doubled letter is easy to hallucinate. Preserve the printed spelling
    // when both transcripts agree on the word and its adjacent price.
    const single = table
      .map((t) => /^\d+ +([a-z]{5,}) +\d+% +[€£$]/i.exec(t))
      .filter(
        (m) =>
          m &&
          receiptEditDistance(key(m[1]), key(name)) === 1 &&
          key(b).includes(key(m[1])) &&
          m[0] &&
          m.input.includes(String(cost)),
      );
    if (single.length === 1 && single[0]) name = single[0][1];
    const label = key(name);
    if (!label) return p;
    // A matching sum cannot validate two products with swapped prices.
    const named = table.filter(
      (t) => key(t).includes(label) && amounts(t).length,
    );
    if (named.length && !named.some((t) => amounts(t).includes(cost))) return p;
    const near = table.some((line) => {
      if (!amounts(line).includes(cost)) return false;
      const printed = key(line.replace(/^\d+ +/, ""));
      return (
        label.length >= 5 &&
        [label.length - 1, label.length, label.length + 1].some(
          (k) => receiptEditDistance(printed.slice(0, k), label) <= 1,
        )
      );
    });
    if (!take(cost)) {
      // A lost decimal must appear on the named line in both optical reads.
      const compact = new RegExp("(?:€|£|\\$) *" + cost + "(?!\\d)");
      if (
        !table.some((t) => key(t).includes(label) && compact.test(t)) ||
        !compact.test(b) ||
        !/[€£$]/.test(a)
      )
        return p;
    }
    if (!near && !supportedName(name, left, right)) {
      const withoutFlag = name.replace(/ +[A-Z]$/, "");
      if (withoutFlag === name || !supportedName(withoutFlag, left, right))
        return p;
      name = withoutFlag;
    }
    const matches = table.flatMap((t, i) =>
      amounts(t).includes(cost) && key(t).includes(label) ? [i] : [],
    );
    const note =
      matches.length === 1 ? table[matches[0] + 1]?.trim() : undefined;
    if (
      note &&
      /^x +[a-z][a-z -]{2,30}$/i.test(note) &&
      right.includes(key(note))
    )
      name += " " + note;
    items.push({
      description: name,
      amount: fmt(cost),
      ...(q > 1
        ? {
            quantity: q,
            unitPrice:
              row.unit_price == null ? null : fmt(cents(row.unit_price)),
          }
        : {}),
    });
    sum += cost;
  }
  if (!items.length) return p;
  // Tax group suffixes are register metadata only if the matching tax
  // group is actually printed. Keep product model numbers otherwise.
  if (
    items.length >= 2 &&
    items.every((i) => / T\d$/.test(i.description)) &&
    items.every((i) =>
      a.toUpperCase().includes("TAX" + i.description.slice(-1) + " AMT"),
    )
  ) {
    for (const item of items) item.description = item.description.slice(0, -3);
  }
  const extra = [
    ...a.matchAll(
      /^Donation(?:\(s\))?\s+([^\d£€$\n]{1,50}) *[£€$](\d+\.\d\d) *$/gim,
    ),
  ];
  if (
    extra.length === 1 &&
    !items.some((i) => /donation/i.test(i.description)) &&
    key(b).includes(key(extra[0][1]))
  ) {
    const amount = cents(Number(extra[0][2]));
    if (!take(amount)) return p;
    items.push({
      description: "Donation(s) " + extra[0][1].trim(),
      amount: fmt(amount),
    });
    sum += amount;
  }
  const printedTax = [...a.matchAll(/^Tax Total +[$£€]?(\d+\.\d\d) *$/gim)];
  const inferred =
    printedTax.length === 1 &&
    /tax total/i.test(b) &&
    amounts(b).includes(cents(Number(printedTax[0][1])))
      ? Number(printedTax[0][1])
      : 0;
  let tax = cents(v.tax ?? inferred),
    fee = cents(v.service_charge ?? 0);
  const tip = cents(v.tip ?? 0);
  const service = /^(?:Svc|Scv)\.?C +(\d+)% +(\d+\.\d\d)$/im.exec(a);
  if (
    service &&
    !fee &&
    tax === cents(Number(service[2])) &&
    tax === Math.round((sum * Number(service[1])) / 100) &&
    !/^(?:tax|gst|vat)\b/im.test(a)
  ) {
    fee = tax;
    tax = 0;
  }

  if (
    ![tax, fee, tip].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    (fee && !take(fee)) ||
    (tip && !take(tip))
  )
    return p;
  if (v.discount) return p;
  const gap = total - sum - fee - tip;
  if (gap !== tax && gap !== 0) return p;
  if (gap === 0 && tax && !/(?:incl|vat|mwst|gst|tax|btw)/i.test(a)) return p;
  const levies = [
    ...a.matchAll(/^Tax +(\d+) +\d+(?:\.\d+)? *% +([\d]+\.\d\d) *$/gim),
  ];
  if (gap && levies.length > 1) {
    if (levies.reduce((s, m) => s + cents(Number(m[2])), 0) !== gap) return p;
    for (const m of levies) {
      items.push({ description: "Tax " + m[1], amount: m[2] });
      sum += cents(Number(m[2]));
    }
  } else if (gap && !take(gap)) return p;
  if (fee) {
    const label =
      /^(\d+% SVC CHG|(?:Svc|Scv)\.?C +\d+%|Optional Service Charge +\d+%)\s+[$£€]?(\d+\.\d\d) *$/im.exec(
        a,
      );
    if (
      label &&
      cents(Number(label[2])) === fee &&
      !items.some((i) => /service|svc|scv/i.test(i.description))
    ) {
      items.push({
        description: label[1].replace(/^Scv/i, "Svc"),
        amount: fmt(fee),
      });
      sum += fee;
      fee = 0;
    }
  }
  const gst = /^(\d+% GST) +[$£€]?(\d+\.\d\d) *$/im.exec(a);
  if (
    gst &&
    gap === tax &&
    gap > 0 &&
    cents(Number(gst[2])) === gap &&
    levies.length === 0
  ) {
    items.push({ description: gst[1], amount: fmt(tax) });
    sum += tax;
    tax = 0;
  }
  const day = p.disputedSaleDate ? null : printedDay(v.transaction_date, a);
  let title = merchant(v.merchant_raw, a, b);
  // Some logos abbreviate the trading name and repeat it underneath.
  // Expand only when both wrapped headings overlap at both ends.
  const wrap = /^([a-z]{4,}) +&[a-z]? +([a-z]{4,}) +([a-z]{3,})$/i.exec(
    table[1] ?? "",
  );
  const repeated = /^(The +[a-z]+) +([a-z]+) +([a-z]+) +([a-z]+)$/i.exec(
    table[2] ?? "",
  );
  if (
    wrap &&
    repeated &&
    key(repeated[1]) === "the" + key(table[0]) &&
    key(wrap[3]) === key(repeated[4]) &&
    receiptEditDistance(key(wrap[1]), key(repeated[2])) <= 1 &&
    wrap[2].length >= 7 &&
    key(wrap[2])[0] === key(repeated[3])[0] &&
    receiptEditDistance(key(wrap[2]), key(repeated[3])) <= 4 &&
    typeof v.merchant_raw === "string" &&
    key(v.merchant_raw).includes(key(table[0] + repeated[2]))
  )
    title =
      repeated[1] + " " + repeated[2] + " & " + wrap[2] + " " + repeated[4];
  const header = {
    merchantName: title ?? p.merchantName,
    billDate: p.billDate ?? day,
  };

  const current =
    p.items.reduce((s, i) => s + Math.round(Number(i.amount) * 100), 0) +
    [p.serviceCharge, p.tip, p.tax].reduce<number>(
      (s, n) => s + Math.round(Number(n) * 100),
      0,
    );
  const complete =
    p.total &&
    current === total &&
    p.items.length &&
    p.items.every((i) => Number(i.amount) > 0);
  // Do not replace a balanced basket with a different set of prices.
  if (
    !complete &&
    p.items.some((i) => i.quantity && i.quantity > 1) &&
    !items.every((item, k) => item.quantity === p.items[k]?.quantity) &&
    !(
      new RegExp("^" + items.length + "\\s+Number Items$", "im").test(a) &&
      items.every((i) =>
        table.some(
          (t) =>
            key(t).includes(key(i.description)) &&
            amounts(t).filter((n) => n === cents(Number(i.amount))).length ===
              2,
        ),
      )
    )
  )
    return p;
  const same =
    items.length === p.items.length &&
    items.every((i, k) => Number(i.amount) === Number(p.items[k].amount));
  if (complete && (!same || p.items.some((i) => i.quantity || i.unitPrice))) {
    if (!title && !day && resolved === p.currency) return p;
    return {
      ...p,
      ...header,
      ...sources,
      requiresReview: true,
      confidence: Math.min(45, p.confidence),
    };
  }
  if (
    complete &&
    same &&
    p.items.every((i, k) => key(i.description) === key(items[k].description)) &&
    header.merchantName === p.merchantName &&
    header.billDate === p.billDate &&
    resolved === p.currency
  )
    return p;
  return {
    ...p,
    ...header,
    ...sources,
    total: fmt(total),
    subtotal: fmt(sum),
    items,
    serviceCharge: fee ? fmt(fee) : null,
    tip: tip ? fmt(tip) : null,
    tax: tax && gap && levies.length < 2 ? fmt(gap) : null,
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Net extensions already include line discounts. Require both price columns,
// the printed savings, subtotal, tax and final charge before using them.
export function pairedNetExtensions(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    [p, h].some(
      (x) =>
        protectedBasket(x) ||
        x.currencyWarning ||
        x.disputedSaleDate ||
        x.participants.length ||
        x.splitAllocations.length ||
        [x.tip, x.serviceCharge, x.rounding].some(Number),
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText)?.trim(),
    b = readLocalReceiptOcrText(h.receiptText)?.trim();
  if (
    !a ||
    !b ||
    a === b ||
    classifyUnsettledPurchaseDocument(a) ||
    /\b(?:return|refund|void|exchange|credit memo|coupon|deposit)\b/i.test(a)
  )
    return null;
  const summary =
    /^Total Discount\nSubtotal (\d+\.\d\d)\nT\d Taxable Amount \1\nT\d \([\d.]+%\) Tax (\d+\.\d\d)\nTotal Tax \2\nTotal (\d+\.\d\d)$/im.exec(
      a,
    );
  const heading = a.split("\n")[0];
  const branch = /^([A-Za-z][A-Za-z &'’-]{1,50}) - (\d{2,6})$/.exec(heading);
  const name =
    branch &&
    b.split("\n").includes(heading) &&
    new RegExp("\\bStore: 0*" + branch[2] + "\\b").test(a)
      ? heading
      : p.merchantName;
  if (p.currency !== h.currency || (h.billDate && p.billDate !== h.billDate))
    return null;
  if (
    !summary ||
    !name ||
    !p.billDate ||
    !a.startsWith(name) ||
    !printedDay(p.billDate.slice(0, 10), a) ||
    !printedDay(p.billDate.slice(0, 10), b)
  )
    return null;
  const rows = [
    ...a.matchAll(
      /^([A-Z][A-Z0-9 &'-]+) (\d+\.\d\d) T\n\d+ +\d+ +1 @ (\d+\.\d\d)\nTrans\. Discount (\d+)% -?(\d+\.\d\d)$/gm,
    ),
  ];
  if (
    rows.length < 2 ||
    rows.length !== (a.match(/Trans\. Discount/gi) ?? []).length
  )
    return null;
  const sub = cents(Number(summary[1])),
    tax = cents(Number(summary[2])),
    total = cents(Number(summary[3]));
  const other = amounts(b);
  const consume = (n: number) => {
    const i = other.indexOf(n);
    if (i < 0) return false;
    other.splice(i, 1);
    return true;
  };
  if (
    sub + tax !== total ||
    !consume(sub) ||
    !consume(tax) ||
    !consume(total) ||
    [p, h].some((x) => x.total && Number(x.total) !== total / 100)
  )
    return null;
  let sum = 0,
    saved = 0;
  for (const [, label, net, unit, rate, discount] of rows) {
    const n = cents(Number(net)),
      u = cents(Number(unit)),
      d = cents(Number(discount));
    if (
      n <= 0 ||
      !key(b).includes(key(label)) ||
      !consume(n) ||
      n + d !== u ||
      Math.abs((u * Number(rate)) / 100 - d) > 1
    )
      return null;
    sum += n;
    saved += d;
  }
  if (sum !== sub || !consume(saved)) return null;
  return {
    ...p,
    merchantName: name,
    items: [
      ...rows.map((m) => ({ description: m[1], amount: m[2] })),
      {
        description: summary[0]
          .split("\n")[3]
          .slice(0, -summary[2].length)
          .trim(),
        amount: fmt(tax),
      },
    ],
    subtotal: fmt(total),
    tax: null,
    total: fmt(total),
    discount: null,
    discountParts: [],
    deviceItemEvidence: h.receiptText,
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(p.confidence, 40),
  };
}

// Keep reference numbers and register tax flags out of editable names.
// Only shorten a label when the corresponding printed field is identifiable.
export function reviewRegisterFields(
  p: Bill,
  raw: string,
  secondary?: string,
  visual?: Record<string, unknown>,
): Bill {
  if (
    protectedBasket(p) ||
    !p.total ||
    !p.items.length ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.currencyWarning
  )
    return p;
  const a = readLocalReceiptOcrText(raw)?.trim(),
    b = secondary && readLocalReceiptOcrText(secondary);
  if (!a || !b || a === b || classifyUnsettledPurchaseDocument(a)) return p;
  const head = a.split("\n").slice(0, 5);
  let title = p.merchantName;
  // Only detach a branch when it is explicitly identified as the store.
  if (
    head[0] &&
    head[1] &&
    key(title ?? "") === key(head[0] + head[1]) &&
    key(head[0]).length >= 4 &&
    key(head[1]).length >= 4 &&
    a
      .split("\n")
      .some(
        (t) =>
          /^Store[. :]+/i.test(t) && key(t).startsWith("store" + key(head[1])),
      )
  )
    title = head[0];
  const visualName =
    typeof visual?.merchant_raw === "string" ? visual.merchant_raw.trim() : "";
  if (
    visualName &&
    key(head[0]) === key(visualName) &&
    key(b.slice(0, 100)).includes(key(visualName)) &&
    /^\d+ /.test(title ?? "")
  )
    title = head[0];
  // Reject a locality picked as a merchant when the visual trade name
  // and a near-identical logo word both precede the street address.
  const brand = visualName.split(/\s+/).at(-1) ?? "";
  if (
    title &&
    /^[a-z .'-]+, [A-Z]{2}$/i.test(title) &&
    head.includes(title) &&
    brand.length >= 5 &&
    head
      .slice(0, 3)
      .some((t) => receiptEditDistance(key(t), key(brand)) <= 1) &&
    head.some((t) => /^\d+ +[a-z]/i.test(t))
  )
    title = visualName;
  const store = head.map((t) => /^(.+?) - #(\d{2,8})\b/.exec(t)).find(Boolean);
  if (
    store &&
    key(store[1]) === key(visualName) &&
    b
      .split("\n")
      .slice(0, 5)
      .some(
        (t) =>
          t.includes(store[2]) &&
          receiptEditDistance(key(t.split(store[2])[0]), key(store[1])) <= 1,
      )
  )
    title = store[1];
  const numbered = /^([a-z][a-z &'-]{2,50})#\d+(?:-\d+)? +Phone\b/i.exec(
    head[0],
  );
  if (
    numbered &&
    key(visualName).startsWith(key(numbered[1])) &&
    a
      .toLowerCase()
      .includes("thank you for making " + numbered[1].toLowerCase())
  )
    title = numbered[1];
  const branch = head.find((t) => / - #\d+\b/.test(t));
  if (
    branch &&
    visualName &&
    key(branch.split(" - #")[0]) === key(visualName) &&
    receiptEditDistance(
      key(b.split("\n")[0].replace(/ +\d+$/, "")),
      key(visualName),
    ) <= 1
  )
    title = branch.split(" - #")[0];
  const site = /^www\.([a-z]{4,})\.com\/([a-z]{4,})$/im.exec(a);
  if (
    site &&
    site[2].toLowerCase() === "club" + site[1].toLowerCase() &&
    a.split("\n").some((t) => key(t) === key(site[2])) &&
    /points earned/i.test(a) &&
    key(b).includes(key(site[2]))
  )
    title = site[1];
  // A clipped initial in a logo may recur as a full word on the menu.
  // Require one unique completion corroborated by the printed domain.
  const clipped = /^([A-Z]) +([A-Z]{4,})$/i.exec(visualName);
  const domain = /^www\.([a-z]{8,})\./im.exec(a);
  if (clipped && domain && /\b(?:table|menu)\b/i.test(a)) {
    const words = new Set(
      a.match(/[A-Za-z]{4,}/g)?.map((w) => w.toLowerCase()),
    );
    const candidates = [...words].filter(
      (word) =>
        word.startsWith(clipped[1].toLowerCase()) &&
        key(b).includes(word) &&
        receiptEditDistance(word + key(clipped[2]), key(domain[1])) <= 1,
    );
    if (candidates.length === 1)
      title =
        candidates[0][0].toUpperCase() +
        candidates[0].slice(1) +
        " " +
        clipped[2][0].toUpperCase() +
        clipped[2].slice(1).toLowerCase();
  }
  let currency = p.currency;
  if (
    p.currencySource !== "receipt_location" &&
    /^TOTALE EURO +\d+,\d\d$/im.test(a) &&
    /^TOTALE EURO$/im.test(b) &&
    !/(?:USD|\$)/.test(a)
  )
    currency = "EUR";
  let tax = p.tax;
  const notes = (text: string, name: string, price: number) => {
    const lines = text.split("\n");
    const hits = lines.flatMap((t, k) =>
      key(t).includes(key(name)) && amounts(t).includes(price) ? [k] : [],
    );
    if (hits.length !== 1) return "";
    const next = lines[hits[0] + 1]?.trim() ?? "";
    return /^x +[a-z][a-z -]{2,30}$/i.test(next) ? next : "";
  };
  const items = p.items.map((item) => {
    let name = item.description;
    const note = notes(a, name, cents(Number(item.amount)));
    if (note && key(note) === key(notes(b, name, cents(Number(item.amount)))))
      name += " " + note;
    // A separate SKU, colour and size block belongs to the original
    // transcript. Only use the standalone display title for a single
    // product, so variants of repeated products remain distinguishable.
    if (p.items.length === 1) {
      const apparel =
        /^Item Qty Price Amount\n([^\n]{4,80})\n\d{11,14} 1 \$(\d+\.\d\d) \$\2\nColor: [^\n]+ Size: /im.exec(
          a,
        );
      if (
        apparel &&
        cents(Number(item.amount)) === cents(Number(apparel[2])) &&
        key(name).startsWith(key(apparel[1])) &&
        key(b).includes(key(apparel[1]))
      )
        name = apparel[1];
    }
    // In a labelled size column the zero in “21 0z” and final 2 in
    // “21 02” can stand for o and z. Keep the digits corroborated by
    // both OCR passes. The visual reader can help with the product words.
    if (
      /^Qty Size Item Price$/im.test(a) &&
      Array.isArray(visual?.line_items)
    ) {
      const candidates = visual.line_items.filter(
        (r) =>
          typeof r?.description === "string" &&
          cents(r.amount) === cents(Number(item.amount)),
      );
      if (candidates.length === 1) {
        const label = candidates[0].description as string;
        const size = /^1 +(\d{1,2})[0o]z +([a-z ]+)$/i.exec(name);
        const words = label.replace(/^\d+ *oz +/i, "");
        if (
          size &&
          words !== label &&
          receiptEditDistance(key(words), key(size[2])) <= 1 &&
          b
            .split("\n")
            .some((t) => t.toLowerCase().startsWith("1 " + size[1] + "02 "))
        )
          name = size[1] + "oz " + words;
        if (
          /^\d+ +\d+" /.test(name) &&
          name.replace(/^\d+ +/, "") === label &&
          b.split("\n").includes("1 " + label)
        )
          name = label;
      }
    }
    const rx =
      /^RX# *\d{5,12} D\d+(?: QTY \w+)?$/.test(name) &&
      a.includes(name.split(" D")[0]) &&
      /\bQTY\b/.test(a);
    if (rx) name = "RX";
    else if (
      / \d{11,14}$/.test(name) &&
      /^ST# /m.test(a) &&
      a
        .split("\n")
        .some(
          (t) =>
            t.startsWith(name.replace(/ \d{11,14}$/, "") + " ") &&
            / \d{11,14}\b/.test(t),
        )
    )
      name = name.replace(/ \d{11,14}$/, "");
    const group = / T(\d)$/.exec(name);
    if (group && a.includes("TAX" + group[1] + " ") && a.includes(name))
      name = name.slice(0, -3);
    if (
      currency === "EUR" &&
      /^SERVICE *\/ *COPER[IT]O$/i.test(name) &&
      /SCONTRINO/i.test(a) &&
      /COPER[IT]O/i.test(b)
    )
      name = "Service / Coperto";
    return name === item.description ? item : { ...item, description: name };
  });
  // Preserve separate local and state taxes when their printed percentages
  // independently reproduce both charges and the combined tax.
  const rates = [
    ...a.matchAll(/^(L[oa]cal|State) Tax \((\d+(?:\.\d+)?)%\) (\d+\.\d\d)$/gim),
  ];
  if (
    tax &&
    rates.length === 2 &&
    /^L/i.test(rates[0][1]) &&
    /^State/i.test(rates[1][1]) &&
    !p.serviceCharge &&
    !p.tip &&
    !p.discount &&
    !p.rounding
  ) {
    const sub = items.reduce((n, i) => n + cents(Number(i.amount)), 0);
    if (
      sub + cents(Number(tax)) === cents(Number(p.total)) &&
      rates.every(
        (m) => Math.round((sub * Number(m[2])) / 100) === cents(Number(m[3])),
      ) &&
      rates.reduce((n, m) => n + cents(Number(m[3])), 0) === cents(Number(tax))
    ) {
      rates.forEach((m, i) =>
        items.push({
          description: (i ? "State" : "Local") + " Tax (" + m[2] + "%)",
          amount: m[3],
        }),
      );
      tax = null;
    }
  }
  // Some OCR readers classify a percentage service charge as sales tax.
  // Require a unique charge, explicit subtotal and exact arithmetic.
  const charge = [...a.matchAll(/^(S(?:vc|cv)\.?C) +(\d+)% +(\d+\.\d\d)$/gim)];
  if (
    charge.length === 1 &&
    tax &&
    !p.serviceCharge &&
    !p.discount &&
    !p.tip &&
    !p.rounding &&
    !/^(tax|gst|vat)\b/im.test(a)
  ) {
    const sum = items.reduce((n, i) => n + cents(Number(i.amount)), 0);
    const [, label, rate, value] = charge[0],
      amount = cents(Number(value));
    if (
      amount > 0 &&
      amount === cents(Number(tax)) &&
      sum + amount === cents(Number(p.total)) &&
      Math.round((sum * Number(rate)) / 100) === amount &&
      a.toUpperCase().includes("SUBTOTAL " + fmt(sum))
    ) {
      items.push({
        description: label.replace(/^Scv/i, "Svc") + " " + rate + "%",
        amount: value,
      });
      tax = null;
    }
  }
  if (
    tax === p.tax &&
    title === p.merchantName &&
    currency === p.currency &&
    items.every((i, k) => i === p.items[k])
  )
    return p;
  return {
    ...p,
    merchantName: title,
    currency,
    tax,
    items,
    ...(tax !== p.tax
      ? { subtotal: p.total, itemAmountsNeedReview: true }
      : {}),
    ...(currency !== p.currency
      ? { currencySource: "receipt_location" as const }
      : {}),
    requiresReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// A complete price ledger can resolve a partial visual response. Never
// manufacture a missing payable from a bare list of prices.
export function reviewPrintedLedger(
  p: Bill,
  raw: string,
  v?: Record<string, unknown>,
  secondary?: string,
): Bill {
  if (
    protectedBasket(p) ||
    !v ||
    !p.backupParser?.schemaValidated ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.disputedSaleDate ||
    p.currencyWarning ||
    Number(p.tip) ||
    Number(p.discount) ||
    v.tip
  )
    return p;
  if (
    (Array.isArray(v.split_allocations) && v.split_allocations.length) ||
    (Array.isArray(v.line_items) &&
      v.line_items.some((r) => r?.participant_allocations?.length))
  )
    return p;
  const a = readLocalReceiptOcrText(raw)?.trim();
  if (
    !a ||
    classifyUnsettledPurchaseDocument(a) ||
    /\b(?:refund|voided|deposit|partial payment|balance due|unpaid)\b/i.test(a)
  )
    return p;
  const safe = {
    ...p,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
  const agrees = (total: number) =>
    total > 0 &&
    (!p.total || cents(Number(p.total)) === total) &&
    (!v.total || cents(v.total) === total);
  const menu = reviewMenuExtensions(a, v);
  if (
    menu &&
    agrees(menu.total) &&
    !p.total &&
    p.merchantName &&
    p.billDate &&
    p.currency === (v.currency || p.currency)
  )
    return {
      ...safe,
      items: menu.items,
      subtotal: fmt(menu.sum),
      tax: fmt(menu.tax),
      total: fmt(menu.total),
      serviceCharge: null,
      reviewOnlyItems: [],
    };
  // Italian cover counts precede the actual charge. Its extension is a
  // single row, not another service fee on top of that row.
  const euro =
    /^EURO\n(\d+) X (\d+\.\d\d)\n([^\n]+) (\d+\.\d\d)\n([\s\S]{1,1800}?)\nTOTALE EURO (\d+),(\d\d)$/im.exec(
      a,
    );
  if (
    euro &&
    /SCONTRINO/i.test(a) &&
    !/(?:USD|\$)/.test(a) &&
    /COPER[IT]O/i.test(euro[3]) &&
    Number(euro[1]) * cents(Number(euro[2])) === cents(Number(euro[4]))
  ) {
    const total = Number(euro[6]) * 100 + Number(euro[7]);
    const date = /^(\d\d)-(\d\d)-(20\d\d) +\d\d:\d\d$/m.exec(a);
    const phone = secondary && readLocalReceiptOcrText(secondary)?.trim();
    const supported = !!(
      date &&
      phone &&
      phone !== a &&
      /^TOTALE EURO /m.test(phone) &&
      phone.split("\n").includes(date[0].split(" ")[0])
    );
    const day =
      date &&
      printedDay(
        date[3] + "-" + date[2] + "-" + date[1],
        supported ? a + "\n" + phone : a,
      );
    if (p.currencySource === "receipt_location" && p.currency !== "EUR")
      return p;
    if (
      !day ||
      (p.billDate &&
        !p.billDate.startsWith(day.slice(0, 10)) &&
        !(supported && v.transaction_date === p.billDate.slice(0, 10))) ||
      !agrees(total) ||
      cents(v.total) !== total ||
      !p.merchantName ||
      !a.startsWith(p.merchantName)
    )
      return p;
    const items: Bill["items"] = [
      {
        description: euro[3].replace(/COPERIO/i, "Coperto"),
        quantity: Number(euro[1]),
        unitPrice: euro[2],
        amount: euro[4],
      },
    ];
    for (const t of euro[5].split("\n")) {
      const m = /^([^\d]{2,80}) +(\d+\.\d\d)$/.exec(t);
      if (!m || !Number(m[2]) || /total|cash|tax|sconto/i.test(m[1])) return p;
      items.push({ description: m[1], amount: m[2] });
    }
    if (items.reduce((s, i) => s + cents(Number(i.amount)), 0) === total)
      return {
        ...safe,
        items,
        billDate: day,
        currency: "EUR",
        currencySource: "receipt_location",
        subtotal: fmt(total),
        total: fmt(total),
        tax: null,
        serviceCharge: null,
        reviewOnlyItems: [],
      };
  }
  // An included government tax can be embedded in the printed subtotal
  // even when individual menu prices are net. Count it only once.
  const rounded =
    /^QTY ITEM TOTAL\n([\s\S]{1,1200}?)\nEat-In Total \(incl Tax\) (\d+\.\d\d)\nRounding Adjust (0\.0[1-4])\nRounding (\d+\.\d\d)\nCash Tendered (\d+\.\d\d)\nChange (\d+\.\d\d)\nTOTAL INCLUDES (\d+)% Govt Tax OF (\d+\.\d\d)$/im.exec(
      a,
    );
  if (
    rounded &&
    /Cash Tendered/i.test(a) &&
    /Sdn Bhd/i.test(a) &&
    !/(?:USD|\$)/.test(a)
  ) {
    const date = printedDay(v.transaction_date, a),
      title = a.split("\n").find((t) => /\(#\d+\)$/.test(t.trim()));
    const sub = cents(Number(rounded[2])),
      total = cents(Number(rounded[4])),
      tax = cents(Number(rounded[8]));
    if (p.currencySource === "receipt_location" && p.currency !== "MYR")
      return p;
    if (
      !date ||
      (p.billDate && !p.billDate.startsWith(date.slice(0, 10))) ||
      !title ||
      !agrees(total) ||
      cents(v.total) !== total ||
      sub + cents(Number(rounded[3])) !== total ||
      cents(Number(rounded[5])) - cents(Number(rounded[6])) !== total
    )
      return p;
    const items: Bill["items"] = [];
    for (const t of rounded[1].split("\n")) {
      const m = /^1 (.+) (\d+\.\d\d)$/.exec(t);
      if (!m || !Number(m[2])) return p;
      items.push({ description: m[1], amount: m[2] });
    }
    if (
      items.reduce((s, i) => s + cents(Number(i.amount)), 0) + tax !== sub ||
      Math.round(((sub - tax) * Number(rounded[7])) / 100) !== tax
    )
      return p;
    return {
      ...safe,
      merchantName: title,
      billDate: date,
      currency: "MYR",
      currencySource: "receipt_location",
      items: [
        ...items,
        { description: "Govt Tax", amount: fmt(tax) },
        { description: "Rounding", amount: rounded[3] },
      ],
      subtotal: fmt(total),
      total: fmt(total),
      tax: null,
      rounding: null,
      serviceCharge: null,
      reviewOnlyItems: [],
    };
  }
  return p;
}

// Use the printed price column to distinguish preparation notes and
// wrapped modifiers from paid rows. Reject any unexplained line or cent.
function reviewMenuExtensions(text: string, v: Record<string, unknown>) {
  const table =
    /^ITEM QTY PRICE\n([\s\S]{1,2000}?)\nSubtotal \$(\d+)[.:](\d\d)\nTotal Taxes \$(\d+\.\d\d)\nGrand Total \$(\d+\.\d\d)$/im.exec(
      text,
    );
  if (!table || !Array.isArray(v.line_items) || v.service_charge || v.discount)
    return null;
  const sub = Number(table[2]) * 100 + Number(table[3]),
    tax = cents(Number(table[4])),
    total = cents(Number(table[5]));
  if (sub + tax !== total || total !== cents(v.total) || tax !== cents(v.tax))
    return null;
  const items: Bill["items"] = [];
  let sum = 0,
    pending = "";
  for (const line of table[1].split("\n")) {
    if (
      /^(rare|medium(?: rare| well)?|well done)$/i.test(line) &&
      items.length &&
      !pending
    ) {
      items[items.length - 1].description += " - " + line;
      continue;
    }
    if (/^[a-z ]+ mods? \* [a-z ]+\*?$/i.test(line) && !pending) {
      pending = line.replace(/ *\*$/, "");
      continue;
    }
    const m = /^(.+?) *(?:\$)(\d+\.\d\d)$/.exec(line);
    if (!m) return null;
    const price = cents(Number(m[2]));
    if (!(price > 0)) return null;
    let label = m[1].replace(/ +1$/, "");
    const unit = /^(.+) \((\d{1,2})[@0]\$(\d+\.\d\d)\)$/.exec(label);
    if (unit) {
      if (Number(unit[2]) * cents(Number(unit[3])) !== price) return null;
      label = unit[1];
    }
    const matches = v.line_items
      .filter(
        (r) =>
          r &&
          typeof r.description === "string" &&
          cents(r.amount) === price &&
          !r.participant_allocations?.length,
      )
      .map(
        (r) =>
          r.description
            .replace(/ *\(\d+[@0]\$\d+\.\d\d\)$/, "")
            .split(/ +(?:- +)?Medium$/i)[0],
      )
      .filter(
        (t) =>
          receiptEditDistance(
            key(t).replace(/1/g, "l"),
            key(label).replace(/1/g, "l"),
          ) <= 1,
      );
    if (pending) {
      if (
        !/ mods? /i.test(label) ||
        key(pending.split(" *")[0]) !==
          key(label.split(/ (?:ADD|REMOVE) /i)[0]) ||
        !v.line_items.some(
          (r) =>
            cents(r?.amount) === price &&
            key(String(r.description)).includes(key(pending.split(" *")[0])),
        )
      )
        return null;
      label = pending + " * " + label;
      pending = "";
    } else {
      if (matches.length !== 1) return null;
      label = matches[0];
    }
    items.push({
      description: label,
      amount: m[2],
      ...(unit ? { quantity: Number(unit[2]), unitPrice: unit[3] } : {}),
    });
    sum += price;
  }
  return !pending && sum === sub ? { items, sum, tax, total } : null;
}

// Cropped register slips sometimes stop immediately after sales tax.
// Offer arithmetic as an editable estimate only. Require both transcripts,
// the numbered sequence, visual labels and a matching subtotal and tax.
function reviewNumberedExtensions(
  p: Bill,
  a: string,
  b: string,
  v: Record<string, unknown>,
): Bill | null {
  if (
    p.total ||
    !p.billDate ||
    p.disputedSaleDate ||
    !b ||
    b === a ||
    !Array.isArray(v.line_items) ||
    v.discount ||
    v.tip ||
    v.service_charge ||
    p.tip ||
    p.serviceCharge ||
    v.currency !== p.currency ||
    typeof v.merchant_raw !== "string"
  )
    return null;
  const branch = /^(.+?) #([0-9]{3,8})$/.exec(v.merchant_raw.trim());
  const title =
    branch &&
    a
      .split("\n")
      .slice(0, 4)
      .some((t) => t.startsWith(branch[1] + " - #" + branch[2] + " "))
      ? branch[1]
      : v.merchant_raw.trim();
  if (
    !title ||
    !a
      .split("\n")
      .slice(0, 4)
      .some((t) => t.startsWith(title + " - #")) ||
    !printedDay(p.billDate.slice(0, 10), a) ||
    !printedDay(p.billDate.slice(0, 10), b)
  )
    return null;
  const footer =
    /^Subtotal +\$ *(\d+\.\d\d)\nSales[ _]Tax \(T\d\) +\$ *(\d+\.\d\d)(?: +[A-Z]{1,3})?$/i.exec(
      a.split("\n").slice(-2).join("\n"),
    );
  if (!footer || !/sales[ _]tax/i.test(b)) return null;
  const sub = cents(Number(footer[1])),
    tax = cents(Number(footer[2])),
    total = sub + tax;
  if (
    cents(v.subtotal) !== sub ||
    cents(v.tax) !== tax ||
    tax < 0 ||
    (v.total != null && cents(v.total) !== total)
  )
    return null;
  const rows = [
    ...a.matchAll(
      /^(\d{3}) +\d+ +\(\d+\) +T[O0-9] *\$ *(\d+\.\d\d)\n(?:[A-Z]{1,3}\n)?([^\n]{3,100})$/gm,
    ),
  ];
  if (rows.length < 2 || rows.length !== v.line_items.length) return null;
  const prices = amounts(b),
    items: Bill["items"] = [];
  let sum = 0;
  for (const [i, m] of rows.entries()) {
    const item = v.line_items[i],
      cost = cents(Number(m[2])),
      at = prices.indexOf(cost);
    let description =
      typeof item?.description === "string" ? item.description : "";
    // Prefer two matching printed descriptions over an expanded visual
    // paraphrase. Anchor the phone line to the same row number and price.
    const fold = (t: string) => key(t).replace(/i/g, "l");
    const phoneLines = b.split("\n");
    const paired = phoneLines.flatMap((line, j) =>
      line.startsWith(m[1] + " ") && amounts(line).includes(cost)
        ? [phoneLines[j + 1] ?? ""]
        : [],
    );
    if (paired.length === 1) {
      const other = paired[0];
      if (
        fold(other) === fold(m[3]) &&
        receiptEditDistance(key(description), key(m[3])) > 1
      )
        description = m[3];
      if (
        /^[a-z]+['’][a-z]+ /i.test(other) &&
        fold(m[3][0] + other) === fold(m[3])
      )
        description = m[3][0] + other;
    }
    if (
      Number(m[1]) !== i + 1 ||
      at < 0 ||
      cost <= 0 ||
      !item ||
      item.participant_allocations?.length ||
      item.quantity > 1 ||
      cents(item.amount) !== cost ||
      typeof item.description !== "string" ||
      key(item.description).length < 5 ||
      receiptEditDistance(key(description), key(m[3])) > 1
    )
      return null;
    prices.splice(at, 1);
    sum += cost;
    items.push({ description, amount: m[2] });
  }
  if (sum !== sub || !prices.includes(sub) || !prices.includes(tax))
    return null;
  return {
    ...p,
    merchantName: title,
    items,
    subtotal: fmt(sub),
    tax: fmt(tax),
    total: fmt(total),
    localizedTotalNeedsReview: true,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(35, p.confidence),
  };
}

// A damaged digit may recur in both the payable and tender. Only suggest
// arithmetic when the independent item extensions, unit count, subtotal,
// tax and change all agree, and the same single substitution explains both
// readings. Never replace an existing payable or allow unattended splitting.
function reviewCashGlyph(
  p: Bill,
  a: string,
  b: string,
  v: Record<string, unknown>,
): Bill | null {
  if (
    p.total ||
    p.disputedSaleDate ||
    !b ||
    a === b ||
    p.tip ||
    p.serviceCharge ||
    v.tip ||
    v.service_charge ||
    v.discount ||
    !Array.isArray(v.line_items) ||
    (v.currency && v.currency !== p.currency)
  )
    return null;
  const summary =
    /^SUB TOTAL (\d+\.\d\d)\nSALES TAX (\d+\.\d\d)\nTOTAL SALE (\d+\.\d\d)\nCASH (\d+\.\d\d)\nCHANGE (\d+\.\d\d)\n(\d+) TOTAL UNITS$/im.exec(
      a,
    );
  if (!summary) return null;
  const [sub, tax, printed, tender, change] = summary
    .slice(1, 6)
    .map((t) => cents(Number(t)));
  const total = sub + tax;
  if (
    !(total > 0) ||
    tax <= 0 ||
    change < 0 ||
    tender - change !== printed ||
    cents(v.subtotal) !== sub ||
    cents(v.tax) !== tax ||
    ![total, printed].includes(cents(v.total))
  )
    return null;
  const difference = (n: number, m: number) => {
    const left = String(n),
      right = String(m);
    if (left.length !== right.length) return "";
    const changes = [...left].flatMap((c, i) =>
      c === right[i] ? [] : [i + c + right[i]],
    );
    return changes.length === 1 ? changes[0] : "";
  };
  const correction = difference(printed, total);
  if (!correction || correction !== difference(tender, total + change))
    return null;
  const prices = amounts(b);
  if (![sub, tax, change].every((n) => prices.includes(n))) return null;
  const rows = [
    ...a
      .slice(0, summary.index)
      .matchAll(
        /^\d{4,12} +([A-Z][^\n]{1,80}?) *\**\n[^\n]{0,60}?(\d+\.\d\d) +(?:1 +)?(\d+\.\d\d)$/gm,
      ),
  ];
  if (rows.length < 2 || rows.length !== v.line_items.length) return null;
  const items: Bill["items"] = [];
  let sum = 0,
    count = 0;
  for (const [i, m] of rows.entries()) {
    const unit = cents(Number(m[2])),
      cost = cents(Number(m[3])),
      qty = cost / unit,
      row = v.line_items[i],
      at = prices.indexOf(cost);
    if (
      at < 0 ||
      !Number.isSafeInteger(qty) ||
      qty < 1 ||
      qty > 100 ||
      !row ||
      row.participant_allocations?.length ||
      cents(row.amount) !== cost ||
      key(String(row.description)) !== key(m[1]) ||
      (row.quantity != null &&
        row.quantity !== qty &&
        cents(row.unit_price) !== unit)
    )
      return null;
    prices.splice(at, 1);
    sum += cost;
    count += qty;
    items.push({
      description: m[1],
      amount: m[3],
      unitPrice: m[2],
      quantity: qty,
    });
  }
  if (sum !== sub || count !== Number(summary[6])) return null;
  return {
    ...p,
    items,
    subtotal: fmt(sub),
    tax: fmt(tax),
    total: fmt(total),
    billDate: p.billDate ?? printedDay(v.transaction_date, a),
    localizedTotalNeedsReview: true,
    itemAmountsNeedReview: true,
    requiresReview: true,
    confidence: Math.min(30, p.confidence),
    reviewOnlyItems: [],
  };
}

// A card register can print "Invoice #" inside the tender block. Recover
// editable products only. Keep invoice classification and payment review
// intact, since an authorization alone cannot establish settlement.
export function reviewCardRegister(p: Bill, raw: string): Bill {
  if (
    protectedBasket(p) ||
    p.total ||
    p.disputedSaleDate ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding
  )
    return p;
  const a = readLocalReceiptOcrText(raw)?.trim();
  if (
    !a ||
    classifyUnsettledPurchaseDocument(a) !== "unverified_invoice" ||
    /\b(?:unpaid|declined|pending|void|refund|deposit|partial|outstanding|pre.?auth\w*|balance due|estimate|reversal|USD)\b/i.test(
      a,
    )
  )
    return p;
  const ledger =
    /^PRODUCT QTY PRICE AMOUNT\n([\s\S]{1,3000}?)\nHST (\d{1,2})\.?% (\d+\.\d\d)\nTOTAL \$ *(\d+\.\d\d)\n(?:VISA|MASTERCARD|AMEX) [*X]{4,}\d{4}\nInvoice # \d+\nAuthori[sz]ation # (?=[A-Z0-9]*\d)[A-Z0-9]{5,12}$/im.exec(
      a,
    );
  if (
    !ledger ||
    !/^HST: *R\d{9}\b/im.test(a) ||
    !p.billDate ||
    !printedDay(p.billDate.slice(0, 10), a) ||
    (p.currencySource === "receipt_location" && p.currency !== "CAD")
  )
    return p;
  const header = a.slice(0, ledger.index).split("\n");
  const postal = header.findIndex((t) => /^[A-Z]\d[A-Z] ?\d[A-Z]\d$/i.test(t));
  const address = header.findIndex((t) => /^\d+ +[a-z]/i.test(t));
  if (address < 1 || postal <= address || postal > 10) return p;
  const names = header
    .slice(0, address)
    .filter(
      (t) =>
        /^[A-Za-z][A-Za-z &.'/-]{4,70}$/.test(t) &&
        !/invoice|receipt|terminal|welcome|product/i.test(t),
    );
  if (names.length !== 1) return p;
  const items: Bill["items"] = [];
  let sum = 0;
  for (const line of ledger[1].split("\n")) {
    const row = /^(.{2,100}?) +(?:(\d+) +)?(\d+\.\d\d) +\3$/.exec(line);
    if (
      !row ||
      !/[a-z]/i.test(row[1]) ||
      /\b(?:total|discount|change|cash|tax|payment)\b/i.test(row[1])
    )
      return p;
    const price = cents(Number(row[3]));
    if (!(price > 0)) return p;
    // A noisy quantity is deliberately left unset. Both printed prices
    // and the tax recap must support the extension independently.
    items.push({ description: row[1], amount: row[3] });
    sum += price;
  }
  const tax = cents(Number(ledger[3])),
    total = cents(Number(ledger[4]));
  if (
    items.length < 2 ||
    tax <= 0 ||
    sum + tax !== total ||
    Math.round((sum * Number(ledger[2])) / 100) !== tax
  )
    return p;
  return {
    ...p,
    merchantName: names[0],
    currency: "CAD",
    currencySource: "receipt_location",
    items: [
      ...items,
      { description: "HST " + ledger[2] + "%", amount: ledger[3] },
    ],
    subtotal: fmt(total),
    tax: null,
    total: fmt(total),
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(35, p.confidence),
  };
}

// Only called with the server worker result, never client-provided metadata.
export function reviewDenseRegister(p: Bill, raw: string): Bill | null {
  const text = readLocalReceiptOcrText(raw);
  if (
    !text ||
    !raw.includes('"denseReview":') ||
    !!(
      Number(p.tip) ||
      Number(p.serviceCharge) ||
      Number(p.discount) ||
      Number(p.rounding)
    ) ||
    protectedBasket(p) ||
    p.disputedSaleDate ||
    classifyUnsettledPurchaseDocument(text) ||
    (p.currencySource === "receipt_location" && p.currency !== "USD")
  )
    return null;
  try {
    const d = JSON.parse(raw.split("\n")[1]).denseReview;
    if (
      !d ||
      typeof d.merchant !== "string" ||
      !d.merchant ||
      !Array.isArray(d.items) ||
      d.items.length !== d.count ||
      d.count < 30 ||
      d.count > 100 ||
      !Number.isSafeInteger(d.levy) ||
      d.levy <= 0 ||
      !Number.isSafeInteger(d.subtotal) ||
      d.payable !== d.subtotal + d.levy ||
      (p.total && cents(Number(p.total)) !== d.payable) ||
      (p.billDate && p.billDate.slice(0, 10) !== d.day.slice(0, 10)) ||
      new Date(d.day).getTime() > Date.now() + 86400000 ||
      new Date(d.day).toISOString() !== d.day
    )
      return null;
    const items: Bill["items"] = [];
    let sum = 0;
    for (const i of d.items) {
      if (
        !i ||
        typeof i.description !== "string" ||
        !i.description.trim() ||
        !Number.isSafeInteger(i.cents) ||
        i.cents <= 0
      )
        return null;
      items.push({ description: i.description, amount: fmt(i.cents) });
      sum += i.cents;
    }
    if (sum !== d.subtotal) return null;
    return {
      ...p,
      receiptText: raw,
      merchantName: d.merchant,
      billDate: d.day,
      currency: "USD",
      currencySource: "receipt_location",
      items,
      subtotal: fmt(sum),
      tax: fmt(d.levy),
      total: fmt(d.payable),
      tip: null,
      serviceCharge: null,
      discount: null,
      discountParts: [],
      rounding: null,
      reviewOnlyItems: [],
      requiresReview: true,
      itemAmountsNeedReview: true,
      confidence: Math.min(40, p.confidence),
    };
  } catch {
    return null;
  }
}

// A US register may expose a clearer price column on the phone. Require
// both independent recaps and every optical label before skipping vision.
export function pairedTenderRegister(p: Bill, secondary?: string): Bill | null {
  if (
    !secondary ||
    protectedBasket(p) ||
    p.disputedSaleDate ||
    p.currency !== "USD" ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText)?.trim(),
    b = readLocalReceiptOcrText(secondary)?.trim();
  if (
    !a ||
    !b ||
    a === b ||
    classifyUnsettledPurchaseDocument(a) ||
    classifyUnsettledPurchaseDocument(b)
  )
    return null;
  const name = a.split("\n")[0];
  if (
    !/^[A-Za-z]{4,30}$/.test(name) ||
    ![a, b].every(
      (t) =>
        t.toLowerCase().includes(name.toLowerCase() + ".com/") &&
        /\b[A-Z]{2} \d{5}\nST# /.test(t) &&
        !/(?:refund|void|discount|coupon|declined|unpaid|\bCAD\b|\bMXN\b)/i.test(
          t,
        ),
    )
  )
    return null;
  const recap = (t: string) =>
    /^SUBTOTAL (\d+\.\d\d)\nTAX \d+ [\d.]+ [%X] (\d+\.\d\d)\nTOTAL (\d+\.\d\d)\n[A-Z ]+ TEND \3\nCHANGE DUE 0\.00$/m.exec(
      t,
    );
  const r = recap(a),
    s = recap(b);
  if (
    !r ||
    !s ||
    r.slice(1).join() !== s.slice(1).join() ||
    cents(+r[1]) + cents(+r[2]) !== cents(+r[3]) ||
    (p.total && cents(+p.total) !== cents(+r[3]))
  )
    return null;
  const dates = [a, b].map((t) =>
    Array.from(
      new Set(
        Array.from(
          t.matchAll(/^(\d\d\/\d\d\/\d\d) \d\d:\d\d:\d\d$/gm),
          (x) => x[1],
        ),
      ),
    ),
  );
  if (dates.some((d) => d.length !== 1 || d[0] !== dates[0][0])) return null;
  const [m, d, y] = dates[0][0].split("/"),
    day = printedDay("20" + y + "-" + m + "-" + d, a + "\n" + b);
  if (!day || (p.billDate && p.billDate.slice(0, 10) !== day.slice(0, 10)))
    return null;
  const body = (t: string) =>
    /^ST# .*TR# \d+\n([\s\S]{1,5000}?)\nSUBTOTAL /m.exec(t)?.[1].split("\n");
  const left = body(a),
    right = body(b);
  if (
    !left ||
    !right ||
    left.length !== right.length ||
    ![a, b].every(
      (t) => Number(/ITEMS SOLD (\d+)$/m.exec(t)?.[1]) === left.length,
    )
  )
    return null;
  const items: Bill["items"] = [];
  let sum = 0;
  for (const [i, line] of right.entries()) {
    const match = /^(.+?) (\d+\.\d\d) [A-Z]$/.exec(line);
    if (!match || !(+match[2] > 0) || /-\s*\d|\d-/.test(left[i])) return null;
    const label = (v: string) =>
      v
        .replace(/^RX# \d+ D\d+ [Q0]TY .+$/, "RX")
        .replace(/ \d{12,14}(?: .*)?$/, "")
        .trim();
    const description = label(match[1]);
    if (
      !/[a-z]/i.test(description) ||
      description !== label(left[i]) ||
      /RX#|TOTAL|TEND|PAYMENT|CHANGE|TAX/i.test(description)
    )
      return null;
    items.push({ description, amount: match[2] });
    sum += cents(+match[2]);
  }
  if (sum !== cents(+r[1])) return null;
  return {
    ...p,
    merchantName: name,
    billDate: day,
    items,
    subtotal: r[1],
    tax: r[2],
    total: r[3],
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Preserve the storefront when vision joins the outlet and parent brand.
// Only repair ambiguous vertical glyphs when a priced visual row supports it.
// A descriptive tagline sometimes displaces a logo. Only repair the
// spelling when the sign, both transcripts and the enhanced domain agree.
function reviewedSign(
  p: Bill,
  raw: string,
  a: string,
  b: string,
  v?: Record<string, unknown>,
) {
  if (
    !raw.includes('"domainReview":') ||
    !p.backupParser?.schemaValidated ||
    typeof v?.merchant_raw !== "string" ||
    !p.total ||
    !cents(v.total) ||
    cents(v.total) !== cents(+p.total) ||
    (v.currency && v.currency !== p.currency)
  )
    return;
  const sign =
    /^([a-z]{3,24}(?: +[a-z]{2,15})?) +(Authentic\w* .{2,40} Cuisine)$/i.exec(
      v.merchant_raw.trim(),
    );
  if (
    !sign ||
    !p.merchantName ||
    key(p.merchantName) !== key(a.split("\n")[0]) ||
    receiptEditDistance(key(sign[2]), key(p.merchantName)) >
      key(sign[2]).length * 0.35
  )
    return;
  try {
    const d = JSON.parse(raw.split("\n", 2)[1]).domainReview;
    const domain = (s: string) =>
      /^www\.([a-z]{6,24})\.[a-z]{2,4}\.([a-z]{2})$/i.exec(s.toLowerCase());
    const base = domain(d.original);
    if (
      !base ||
      !a.split("\n").slice(0, 10).includes(d.original) ||
      !Array.isArray(d.readings) ||
      d.readings.length !== 3
    )
      return;
    const votes = new Set<string>();
    for (const t of d.readings) {
      const m = domain(t.text);
      if (
        !m ||
        m[2] !== base[2] ||
        !Number.isFinite(t.confidence) ||
        t.confidence < 0.85
      )
        return;
      votes.add(m[1]);
    }
    const [stem] = votes,
      brand = key(sign[1]);
    if (
      votes.size !== 1 ||
      receiptEditDistance(base[1], stem) > 1 ||
      !b
        .split("\n")
        .slice(0, 12)
        .some((line) => {
          const m = /^w{2,3}\.([a-z]{5,24})\.[a-z. ]+$/i.exec(line.trim());
          if (!m) return false;
          const observed = key(m[1]);
          const distance = receiptEditDistance(observed, base[1]);
          return distance <= 1 || (distance === 2 && base[1].length === observed.length + 2);
        })
    )
      return;
    if (brand === stem) return sign[1];
    if (
      !sign[1].includes(" ") &&
      brand.length + 1 === stem.length &&
      brand[0] === stem[0] &&
      brand.endsWith(stem.slice(-1)) &&
      receiptEditDistance(brand, stem) === 1
    )
      return stem[0].toUpperCase() + stem.slice(1);
  } catch {
    return;
  }
}

// Correct an isolated OCR digit inside a word only if another reader
// saw the corresponding letter on the same uniquely priced quantity row.
function pairedWordGlyph(p: Bill, a: string, b: string): Bill {
  if (!p.items.some((i) => /[a-z]{2}[10][a-z]{2}/i.test(i.description)))
    return p;
  const rows = (text: string) =>
    Array.from(text.matchAll(/^(.{3,90}?) +([1-9]\d?) +\$?(\d+\.\d\d) *$/gm));
  const first = rows(a),
    second = rows(b);
  let changed = false;
  const items = p.items.map((i) => {
    const word = i.description;
    if (
      !/^[a-z ()'-]+[10][a-z ()'-]+$/i.test(word) ||
      !/[a-z]{2}[10][a-z]{2}/i.test(word)
    )
      return i;
    const price = (m: RegExpMatchArray) => cents(+m[3]) === cents(Number(i.amount));
    const left = first.filter(price),
      right = second.filter(price);
    if (left.length !== 1 || right.length !== 1 || left[0][2] !== right[0][2])
      return i;
    const clean = word.toLowerCase().replace("1", "l").replace("0", "o");
    const pair = [left[0][1], right[0][1]];
    if (!pair.includes(word) || !pair.some((t) => t.toLowerCase() === clean))
      return i;
    changed = true;
    return { ...i, description: pair.find((t) => t !== word)! };
  });
  return changed
    ? {
        ...p,
        items,
        requiresReview: true,
        confidence: Math.min(45, p.confidence),
      }
    : p;
}

// A disputed amount does not invalidate an independently corroborated
// storefront. Never use this evidence to change or confirm money fields.
function pairedStoreHeading(a: string, b: string, visual: unknown) {
  if (typeof visual !== "string") return;
  const [name, street] = a.split("\n"),
    [other, address] = b.split("\n");
  if (
    !name ||
    !other ||
    !street ||
    !address ||
    !/^\d{1,6} +.{2,60} +(?:AVE(?:NUE)?|ST(?:REET)?|RD|ROAD|BLVD|DRIVE)\.?$/i.test(
      street,
    ) ||
    key(street) !== key(address)
  )
    return;
  if (
    !/^[\p{L}][\p{L} &.'’-]{8,65}$/u.test(name) ||
    /\b(?:receipt|invoice|customer|ship|bill|payment|thank|order|delivery|sold to|return)\b/i.test(
      name,
    )
  )
    return;
  if (
    key(name) === key(visual) &&
    receiptEditDistance(key(name), key(other)) <= 1
  )
    return name;
}

export function reviewHeaderAndGlyphs(
  p: Bill,
  raw: string,
  secondary?: string,
  v?: Record<string, unknown>,
): Bill {
  const a = readLocalReceiptOcrText(raw)?.trim(),
    b = secondary && readLocalReceiptOcrText(secondary);
  if (!a || protectedBasket(p)) return p;
  if (b) p = pairedWordGlyph(p, a, b);
  if (b && !p.merchantName && p.backupParser?.schemaValidated) {
    const store = pairedStoreHeading(a, b, v?.merchant_raw);
    if (store) p = { ...p, merchantName: store, requiresReview: true, confidence: Math.min(45, p.confidence) };
  }
  const sign = b && reviewedSign(p, raw, a, b, v);
  if (sign) return { ...p, merchantName: sign, requiresReview: true, confidence: Math.min(40, p.confidence) };
  const grocery = b && reviewRegisterType(p, a, b);
  if (grocery) return grocery;
  // Reading order can put a short logo after a two-line business type.
  // A city/state line should not win over an independently read sign.
  if (
    b &&
    p.backupParser?.schemaValidated &&
    typeof v?.merchant_raw === "string" &&
    p.total &&
    cents(v.total) === cents(+p.total)
  ) {
    const name = v.merchant_raw.trim();
    const words =
      /^(?:(?:El|La|Le|The|Il) +)?([\p{L}]{5,22}) +([\p{L}]{3,20}) +(Food|Cafe|Restaurant|Market|Kitchen|Bakery|Grill|Bar)$/iu.exec(
        name,
      );
    const beforeAddress = a.split(
      /^\d+ +[A-Z].+\b(?:DR|RD|ST|AVE|BLVD|ROAD|STREET)\.?$/im,
    );
    const header = beforeAddress[0].split("\n");
    if (
      words &&
      beforeAddress.length === 2 &&
      header.length <= 9 &&
      header.some((t) => key(t) === key(words[2])) &&
      b
        .split("\n")
        .slice(0, 6)
        .some((t) => key(t) === key(words[3])) &&
      header.some((t) => key(t.replace(/^[a-z] +/, "")) === key(words[3])) &&
      header.some((t) => receiptEditDistance(key(t), key(words[1])) <= 1) &&
      b
        .split("\n")
        .slice(0, 6)
        .some((t) => key(t).startsWith(key(words[1]).slice(0, 3))) &&
      (!p.merchantName ||
        beforeAddress[1].split("\n").slice(0, 4).includes(p.merchantName))
    ) {
      return {
        ...p,
        merchantName: name,
        requiresReview: true,
        confidence: Math.min(50, p.confidence),
      };
    }
    // Two readers locating the same city below the street rule it out
    // as a seller even if they cannot agree on the sign above it.
    const city = p.merchantName?.trim();
    const belowStreet = (tail: string) =>
      tail.trim().split("\n")[0]?.trim().toLowerCase() === city?.toLowerCase();
    const other = b.split(/^\d+ +[A-Z].+\b(?:DR|RD|ST|AVE|BLVD|ROAD|STREET)\.?$/im);
    if (
      city &&
      /^[a-z .'-]+, +[A-Z]{2}(?: +\d{5})?$/i.test(city) &&
      beforeAddress.length === 2 &&
      other.length === 2 &&
      belowStreet(beforeAddress[1]) &&
      belowStreet(other[1]) &&
      !header.some((t) => key(t) === key(city))
    ) {
      p = {
        ...p,
        merchantName: null,
        requiresReview: true,
        confidence: Math.min(p.confidence, 35),
      };
    }

  }
  // Optical reading A has the complete initial. B preserves punctuation
  // but clips one leading letter. Require a unique price and matching suffix.
  if (b && /^Sales[ _]Tax /im.test(a)) {
    const fold = (s: string) => key(s).replace(/i/g, "l");
    const numbered = [
      ...a.matchAll(
        /^\d{3} +\d+ +\(\d+\) +T[O0-9] *\$ *(\d+\.\d\d)\n([^\n]{6,100})$/gm,
      ),
    ];
    let changed = false;
    const items = p.items.map((item) => {
      const rows = numbered.filter(
        (m) => cents(+m[1]) === cents(Number(item.amount)),
      );
      if (rows.length !== 1) return item;
      const label = rows[0][2];
      if (
        !/^[a-z]/i.test(label) ||
        (receiptEditDistance(fold(label), fold(item.description)) > 1 &&
          !(
            /^n[a-z]+['’][a-z] /i.test(item.description) &&
            /^m/i.test(label) &&
            fold(label) ===
              fold(
                "m" + item.description.slice(1).replace(/(['’][a-z]) /i, "$1s "),
              )
          ))
      )
        return item;
      const candidates = b
        .split("\n")
        .filter(
          (t) =>
            /^[a-z]+['’][a-z]+ /i.test(t) && fold(label[0] + t) === fold(label),
        );
      if (candidates.length !== 1) return item;
      changed = true;
      return { ...item, description: label[0] + candidates[0] };
    });
    if (changed)
      return {
        ...p,
        items,
        requiresReview: true,
        confidence: Math.min(45, p.confidence),
      };
  }

  // A short logo can repeat inside a longer printed trading name.
  // Require both a supporting subtitle and the same business type on
  // the full line. Never complete an unfamiliar brand from a dictionary.
  const [logo, subtitle, full] = a.split("\n");
  if (
    /^[A-Z]{4,24}$/.test(logo) &&
    full &&
    key(full).startsWith("the" + key(logo)) &&
    key(p.merchantName || "").includes(key(logo))
  ) {
    const parts = subtitle.match(
      /^([a-z]{4,}) +&[a-z]? +(Coffee|Espresso|Wine|Juice|Cocktail) +(Bar|House|Shop)$/i,
    );
    const tail = full.match(
      /^The +([a-z]+) +([a-z]+) +([a-z]+) +(Bar|House|Shop)$/i,
    );
    if (
      parts &&
      tail &&
      key(tail[1]) === key(logo) &&
      key(tail[4]) === key(parts[3]) &&
      receiptEditDistance(key(parts[1]), key(tail[2])) <= 1 &&
      key(parts[2])[0] === key(tail[3])[0] &&
      key(parts[2]).slice(-1) === key(tail[3]).slice(-1) &&
      receiptEditDistance(key(parts[2]), key(tail[3])) <=
        Math.floor(parts[2].length / 2)
    ) {
      return {
        ...p,
        merchantName:
          "The " +
          tail[1] +
          " " +
          tail[2] +
          " & " +
          parts[2][0].toUpperCase() +
          parts[2].slice(1) +
          " " +
          tail[4],
        requiresReview: true,
        confidence: Math.min(55, p.confidence),
      };
    }
  }
  const [brand, kind, outlet, parent, address] = a.split("\n");
  if (
    address &&
    /^\d+ /.test(address) &&
    /\b(?:cafe|restaurant|bar|grill|kitchen|bistro)$/i.test(outlet) &&
    key(brand + kind).length >= 5 &&
    key(parent).startsWith(key(brand + kind)) &&
    key(p.merchantName || "") === key(outlet + parent)
  )
    return {
      ...p,
      merchantName: outlet,
      requiresReview: true,
      confidence: Math.min(65, p.confidence),
    };
  if (
    !b ||
    p.currency !== "EUR" ||
    !/^Tisch /im.test(a) ||
    !/^Total [\d, ]+ €$/m.test(a)
  )
    return p;
  const printed = (t: string) =>
    /^vom +(\d\d?)\. *(\d\d?)\. *(20\d\d)$/im.exec(t);
  const dt = printed(a),
    other = printed(b);
  if (
    !dt ||
    !other ||
    dt.slice(1).join() !== other.slice(1).join() ||
    +dt[1] <= 12 ||
    p.disputedSaleDate
  )
    return p;
  const day = printedDay(
    dt[3] + "-" + dt[2].padStart(2, "0") + "-" + dt[1],
    a + "\n" + b,
  );
  if (!day || (p.billDate && p.billDate.slice(0, 10) !== day.slice(0, 10)))
    return p;
  const visual = Array.isArray(v?.line_items) ? v.line_items : [];
  const items = p.items.map((i) => {
    // Keep printed accents if the amount and all base letters match.
    const accented = a
      .split("\n")
      .map((t) => /^(.+?) +(\d+,\d\d) €$/.exec(t))
      .filter(
        (m) =>
          m &&
          /\p{M}/u.test(m[1].normalize("NFD")) &&
          key(m[1]) === key(i.description) &&
          cents(Number(m[2].replace(",", "."))) === cents(Number(i.amount)),
      );
    if (accented.length === 1) return { ...i, description: accented[0]![1] };
    const compact = (s: string) => s.replace(/\s/g, "").toLowerCase();
    const matches = visual.filter(
      (r) =>
        typeof r?.description === "string" &&
        cents(r.amount) === cents(Number(i.amount)) &&
        /l$/i.test(r.description) &&
        compact(r.description).slice(0, -1) ===
          compact(i.description).slice(0, -1) &&
        /(?:[a-z]!|\d[, .]\s*\d{1,2}1)$/i.test(i.description),
    );
    return matches.length === 1
      ? { ...i, description: matches[0].description }
      : i;
  });
  const [type, name, divider] = a.split("\n");
  const visualName =
    typeof v?.merchant_raw === "string" ? key(v.merchant_raw) : "";
  const joined = type + " " + name;
  const named =
    /^(Restaurant|Cafe|Bistro|Hotel|Gasthaus)$/i.test(type) &&
    /^[\p{L} '-]{4,35}$/u.test(name || "") &&
    /^[*=~-]{4,}$/.test(divider || "") &&
    visualName.startsWith(key(type)) &&
    receiptEditDistance(visualName, key(joined)) <= 3;
  return {
    ...p,
    items,
    merchantName: named ? joined : p.merchantName,
    billDate: day,
    requiresReview: true,
    confidence: Math.min(60, p.confidence),
  };
}

// Some Dutch tills alternate quantity/name and price. The phone preserves
// those bands even when the other reader joins the prices onto adjacent rows.
export function pairedCashMenu(p: Bill, secondary?: string): Bill | null {
  if (
    !secondary ||
    protectedBasket(p) ||
    p.disputedSaleDate ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText)?.trim(),
    b = readLocalReceiptOcrText(secondary)?.trim();
  if (
    !a ||
    !b ||
    a === b ||
    /korting|retour|refund|void|EUR.*USD|\b(?:USD|GBP)\b|[-−] *\d+,\d\d/i.test(
      a + b,
    )
  )
    return null;
  const m =
    /^Tafel #\d+\n([\s\S]{1,1800}?)\nTotaal (\d+,\d\d)\nBtw [\s\S]{1,120}?\nContant \2\n\d\d:\d\d (\d\d)\/(\d\d)\/(\d\d) \d+ ([A-Za-z]{5,30})$/m.exec(
      b,
    );
  if (
    !m ||
    +m[3] <= 12 ||
    !a.includes("Totaal " + m[2]) ||
    !a.includes("Contant " + m[2]) ||
    !a.endsWith(" " + m[6]) ||
    !b.endsWith(" " + m[6])
  )
    return null;
  if (
    (p.currencySource === "receipt_location" && p.currency !== "EUR") ||
    classifyUnsettledPurchaseDocument(a) ||
    classifyUnsettledPurchaseDocument(b)
  )
    return null;
  const day = printedDay("20" + m[5] + "-" + m[4] + "-" + m[3], a + "\n" + b);
  const kind = a.split("\n")[1];
  if (
    !day ||
    (p.billDate && !p.billDate.startsWith(day.slice(0, 10))) ||
    !kind ||
    !/(?:Restaurant|Cafe|Bistro)$/i.test(kind) ||
    b.split("\n")[1] !== kind ||
    ![a, b].every(
      (t) => receiptEditDistance(key(t.split("\n")[0]), key(m[6])) <= 2,
    )
  )
    return null;
  const money = (s: string) => cents(Number(s.replace(",", ".")));
  const total = money(m[2]),
    lines = m[1].split("\n"),
    items: Bill["items"] = [];
  if (
    lines.length % 2 ||
    lines.length > 120 ||
    (p.total && cents(+p.total) !== total)
  )
    return null;
  const table = a.split(/Tafel #\d+\n/)[1]?.split("\nTotaal ")[0];
  if (!table) return null;
  const prices = amounts(table);
  let sum = 0;
  if (prices.length !== lines.length / 2) return null;
  for (let i = 0; i < lines.length; i += 2) {
    const label = /^1 *[×x] +(.{2,70})$/.exec(lines[i]),
      value = money(lines[i + 1]);
    if (
      !label ||
      !/^\d+,\d\d$/.test(lines[i + 1]) ||
      !(value > 0) ||
      prices[i / 2] !== value
    )
      return null;
    const names = table
      .split("\n")
      .map((t) =>
        t.replace(/^(?:1 *)?[×x] +/, "").replace(/ +\d+[.,]\d\d$/, ""),
      )
      .filter((t) => key(t) === key(label[1]));
    if (!names.length || !/\p{L}/u.test(names[0])) return null;
    items.push({ description: names[0], amount: fmt(value) });
    sum += value;
  }
  if (sum !== total) return null;
  return {
    ...p,
    merchantName: m[6] + " " + kind,
    billDate: day,
    currency: "EUR",
    currencySource: "receipt_location",
    items,
    subtotal: fmt(sum),
    total: fmt(sum),
    tax: null,
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Unpriced meal modifiers belong to their parent. Keep repeated priced
// rows and require exact agreement on both transcripts and the weekday.
export function pairedStationMenu(p: Bill, secondary?: string): Bill | null {
  if (
    !secondary ||
    protectedBasket(p) ||
    p.disputedSaleDate ||
    p.currency !== "USD" ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText)?.trim(),
    b = readLocalReceiptOcrText(secondary)?.trim();
  if (!a || !b || a === b || stationText(a) !== stationText(b)) return null;
  return stationMenu(p, a);
}
// Thermal type often closes D into O. Only suggest a unique common grocery
// word on a priced barcode row. Never change a known word, a multiword
// brand or a confirmed purchase. Keep the optical spelling for review.
const groceryWords = new Set(
  `
ALMONDS APPLES AVOCADO BACON BREAD BUTTER CANDY CEREAL CHEDDAR CHEESE
CHICKEN CHOCOLATE CIDER COCOA COCONUT COFFEE COOKIES CORN CREAM DATES
DRESSING DRINK DONUTS DOUGH FLOUR FUDGE GARLIC GINGER GRAPES HONEY
LEMON MILK MUSTARD NOODLES OLIVES ONIONS ORANGES PASTA PEPPERS PICKLES
POTATOES POWDER PUDDING RADISH RICE SALAD SODA SPREAD SUGAR TOMATOES
VINEGAR WATER YOGURT
`
    .trim()
    .split(/\s+/),
);
function reviewRegisterType(p: Bill, a: string, b: string): Bill | null {
  if (
    !/^# ITEMS SOLD \d+$/im.test(a) ||
    !/^SUBTOTAL /im.test(a) ||
    !p.total ||
    !p.requiresReview ||
    !b
  )
    return null;
  let changed = false;
  const items = p.items.map((item) => {
    const word = item.description;
    if (
      !/^[A-Z]{5,12}$/.test(word) ||
      groceryWords.has(word) ||
      !word.includes("O")
    )
      return item;
    const rows = a
      .split("\n")
      .filter(
        (t) =>
          t.startsWith(word + " ") &&
          /^[A-Z]+ \d{12} (?:[A-Z] )?\d+\.\d\d [A-Z]$/.test(t) &&
          amounts(t).includes(cents(+item.amount!)),
      );
    if (rows.length !== 1) return item;
    const code = rows[0].split(" ")[1];
    if (
      !b
        .split("\n")
        .some(
          (t) =>
            t.startsWith(word + " " + code + " ") &&
            amounts(t).includes(cents(+item.amount!)),
        )
    )
      return item;
    const candidates = [...groceryWords].filter(
      (t) =>
        t.length === word.length &&
        t.includes("D") &&
        t.replace(/D/g, "O") === word &&
        receiptEditDistance(t, word) === 1,
    );
    if (candidates.length !== 1) return item;
    changed = true;
    return { ...item, description: candidates[0] };
  });
  return changed
    ? {
        ...p,
        items,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(35, p.confidence),
      }
    : null;
}

// Multi-rate registers may wrap an extension below its UPC. Keep each
// printed levy once. Validate every barcode, price, date and tender against
// the independent transcript before avoiding a paid read.
export function pairedBarcodeTaxes(p: Bill, secondary?: string): Bill | null {
  if (
    !secondary ||
    protectedBasket(p) ||
    !p.billDate ||
    p.disputedSaleDate ||
    p.currency !== "USD" ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding
  )
    return null;
  const normalize = (s: string) =>
    s.trim().replace(/(\d)[.,] *(\d\d)\b/g, "$1.$2");
  const a = normalize(readLocalReceiptOcrText(p.receiptText) ?? ""),
    b = normalize(readLocalReceiptOcrText(secondary) ?? "");
  if (
    !a ||
    !b ||
    a === b ||
    ![a, b].every(
      (t) =>
        printedDay(p.billDate!.slice(0, 10), t) &&
        !classifyUnsettledPurchaseDocument(t) &&
        !/(?:refund|void|discount|coupon|declined|unpaid|[-−] *\d+\.\d\d)/i.test(
          t,
        ),
    )
  )
    return null;
  const brand = a.split("\n")[0];
  if (!/^[A-Z* -]{4,36}$/.test(brand) || b.split("\n")[0] !== brand)
    return null;
  const parse = (t: string) => {
    const m =
      /^ST# .*TR# \d+\n([\s\S]{1,4000}?)\nSUBTOTAL (\d+\.\d\d)\n((?:TAX \d+ [\d.]+ % \d+\.\d\d\n){2,6})TOTAL (\d+\.\d\d)\n[A-Z ]+ TEND \4$/im.exec(
        t,
      );
    const count = /^# ITEMS SOLD (\d+)$/im.exec(t);
    if (!m || !count || !/^CHANGE DUE 0\.00$/im.test(t)) return null;
    const products = [];
    let sum = 0;
    const rows = m[1]
      .replace(/\nX\n/g, "\n")
      .replace(/\n(?=\d+\.\d\d(?: |\n|$))/g, " ")
      .split("\n");
    for (const line of rows) {
      const r =
        /^([A-Z0-9][A-Z0-9 &'-]{1,48}?) +(\d[\d ]{10,16}\d)(?: [A-Z])? (\d+\.\d\d)(?: [A-Z])?$/.exec(
          line,
        );
      if (!r || !(+r[3] > 0) || r[2].replace(/ /g, "").length !== 12)
        return null;
      products.push({
        description: r[1],
        code: r[2].replace(/ /g, ""),
        amount: r[3],
      });
      sum += cents(+r[3]);
    }
    if (products.length !== +count[1] || sum !== cents(+m[2])) return null;
    const taxes = m[3]
      .trim()
      .split("\n")
      .map((t) => ({
        description: t.split(" ").slice(0, 2).join(" ").toUpperCase(),
        amount: t.split(" ").pop()!,
      }));
    if (
      sum + taxes.reduce((s, i) => s + cents(+i.amount), 0) !== cents(+m[4]) ||
      cents(+m[4]) !== cents(Number(p.total))
    )
      return null;
    return { products, taxes };
  };
  const x = parse(a),
    y = parse(b);
  if (
    !x ||
    !y ||
    x.products.length !== y.products.length ||
    JSON.stringify(x.taxes) !== JSON.stringify(y.taxes)
  )
    return null;
  for (const [i, l] of x.products.entries()) {
    const r = y.products[i],
      fold = (s: string) => key(s).replace(/0/g, "o");
    if (
      l.code !== r.code ||
      l.amount !== r.amount ||
      !(
        fold(l.description) === fold(r.description) ||
        (a.includes("\nX\n") && r.description === l.description + " X")
      )
    )
      return null;
  }
  const review = {
    ...p,
    merchantName: brand,
    items: [
      ...x.products.map(({ description, amount }) => ({ description, amount })),
      ...x.taxes,
    ],
    subtotal: p.total,
    tax: null,
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(35, p.confidence),
  };
  return reviewRegisterType(review, a, b) ?? review;
}

// German table checks often print the volume suffix l like 1 and the
// final lowercase l like !. Only propose a correction on a matched price
// and a second matching label. Included VAT must not be added twice.
export function pairedEuroTable(p: Bill, secondary?: string): Bill | null {
  if (
    !secondary ||
    protectedBasket(p) ||
    p.disputedSaleDate ||
    p.currency !== "EUR" ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText)?.trim(),
    b = readLocalReceiptOcrText(secondary)?.trim();
  if (
    !a ||
    !b ||
    a === b ||
    ![a, b].every(
      (t) =>
        !classifyUnsettledPurchaseDocument(t) &&
        !/(storno|rabatt|gutschein|refund|void|[-−] *\d+,)/i.test(t),
    )
  )
    return null;
  const heading =
    /^(Restaurant|Cafe|Bistro|Gasthaus)\n([\p{L} '-]{4,35})\n[*=-]{4,}$/imu.exec(
      a,
    );
  const date = /^vom +(\d\d)\. *(\d\d?)\. *(20\d\d)$/im.exec(a);
  if (
    !heading ||
    !date ||
    +date[1] <= 12 ||
    !b
      .replace(/ /g, "")
      .toLowerCase()
      .includes(date[0].replace(/ /g, "").toLowerCase())
  )
    return null;
  const day = printedDay(
    date[3] + "-" + date[2].padStart(2, "0") + "-" + date[1],
    a + "\n" + b,
  );
  if (!day || (p.billDate && !p.billDate.startsWith(day.slice(0, 10))))
    return null;
  const table =
    /^Tisch [^\n]+\n([\s\S]{1,1800}?)\nTotal (\d+,\d\d) €\nNettoumsatz (\d+,\d\d) €\n[^\n]+\nenth\. MwSt \d+% (\d+,\d\d) €\nBar \2 €$/im.exec(
      a,
    );
  const money = (s: string) => cents(+s.replace(",", "."));
  if (
    !table ||
    money(table[2]) !== cents(Number(p.total)) ||
    money(table[3]) + money(table[4]) !== money(table[2])
  )
    return null;
  const other = b
    .replace(/, +/g, ",")
    .split(/\nTisch [^\n]+\n/i)[1]
    ?.split(/\nTotal\n/i);
  if (
    !other ||
    other.length !== 2 ||
    !(
      other[1].startsWith(table[2] + " €\n") ||
      other[0].endsWith("\n" + table[2] + " €")
    ) ||
    !other[1].includes("\n" + table[2] + " €\nBar")
  )
    return null;
  const pairs = other[0]
      .split("\n")
      .filter((t, i, lines) => i !== lines.length - 1 || t !== table[2] + " €"),
    items: Bill["items"] = [];
  let sum = 0;
  const rows = table[1].split("\n");
  if (rows.length * 2 !== pairs.length) return null;
  const volumes = rows.filter((t) =>
    / 0, *\d{1,2}1 \d+,\d\d €$/.test(t),
  ).length;
  for (const [i, t] of rows.entries()) {
    const row = /^(.+?) (\d+,\d\d) €$/.exec(t);
    if (
      !row ||
      pairs[2 * i] !== row[2] + " €" ||
      money(row[2]) <= 0 ||
      receiptEditDistance(key(row[1]), key(pairs[2 * i + 1])) > 1
    )
      return null;
    let description = row[1];
    if (
      volumes >= 2 &&
      / 0, *\d{1,2}1$/.test(description) &&
      /0,\d{1,2}1$/.test(pairs[2 * i + 1])
    )
      description = description.replace(/, +/g, ",").replace(/1$/, "l");
    if (
      volumes >= 2 &&
      key(description) === key(pairs[2 * i + 1]) &&
      /er!$/.test(description)
    )
      description = description.slice(0, -1) + "l";
    items.push({ description, amount: fmt(money(row[2])) });
    sum += money(row[2]);
  }
  if (sum !== money(table[2])) return null;
  return {
    ...p,
    merchantName: heading[1] + " " + heading[2],
    billDate: day,
    items,
    subtotal: p.total,
    tax: null,
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(35, p.confidence),
  };
}

function singleInclusiveRow(a: string) {
  return /^Item Qty S\/Price Amount Tax\n\d+ 1 (\d+\.\d\d) \1 [A-Z]+\n([^\n]{3,100})\nTotal Qty: 1 \1\nTotal Sales \(Excluding GST\) : (\d+\.\d\d)\nDiscount : 0\.00\nTotal GST : (\d+\.\d\d)\nRounding : 0\.00\nTotal Sales \(Inclusive of GST\) : \1\nCASH : \1\nChange : 0\.00$/im.exec(
    a,
  );
}

// Keep the printed tax-inclusive product price when the independent net
// and GST recap also reconciles. The recap is not a second purchase.
export function pairedInclusiveProduct(
  p: Bill,
  secondary?: string,
): Bill | null {
  if (
    !secondary ||
    protectedBasket(p) ||
    !p.merchantName ||
    !p.billDate ||
    p.disputedSaleDate ||
    p.currency !== "MYR" ||
    p.tip ||
    p.serviceCharge ||
    Number(p.discount ?? 0) !== 0 ||
    Number(p.rounding ?? 0) !== 0
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText)?.trim(),
    b = readLocalReceiptOcrText(secondary)?.trim();
  if (
    !a ||
    !b ||
    a === b ||
    ![a, b].every(
      (t) =>
        printedDay(p.billDate!.slice(0, 10), t) &&
        !classifyUnsettledPurchaseDocument(t) &&
        !/(refund|unpaid|voided|partial payment)/i.test(t),
    )
  )
    return null;
  const row = singleInclusiveRow(a);
  if (
    !row ||
    !b.split("\n").includes(row[2]) ||
    cents(+row[3]) + cents(+row[4]) !== cents(+row[1]) ||
    cents(Number(p.total)) !== cents(+row[1]) ||
    !(+row[1] > 0)
  )
    return null;
  const clean = b.replace(/ *: */g, " ").split("\n");
  if (
    ![
      "Total Qty 1 " + row[1],
      "Total Sales (Excluding GST) " + row[3],
      "Total GST " + row[4],
      "Total Sales (Inclusive of GST) " + row[1],
      "CASH " + row[1],
      "Change 0.00",
    ].every((t) => clean.includes(t))
  )
    return null;
  return {
    ...p,
    items: [{ description: row[2], amount: row[1] }],
    subtotal: row[1],
    tax: null,
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// A service charge may itself be taxable. Verify the base and both
// percentages, and pair each extension even when quantity wraps alone.
export function pairedServiceTax(p: Bill, secondary?: string): Bill | null {
  if (
    !secondary ||
    protectedBasket(p) ||
    !p.billDate ||
    p.disputedSaleDate ||
    !p.merchantName ||
    p.currency !== "SGD" ||
    p.tip ||
    p.discount ||
    p.rounding
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText)?.trim(),
    b = readLocalReceiptOcrText(secondary)?.trim();
  if (
    !a ||
    !b ||
    a === b ||
    ![a, b].every(
      (t) =>
        printedDay(p.billDate!.slice(0, 10), t) &&
        key(t.slice(0, 120)).includes(key(p.merchantName!)) &&
        /Singapore \d{6}/i.test(t) &&
        !classifyUnsettledPurchaseDocument(t) &&
        !/(refund|void|discount|deposit|unpaid|coupon|[-−] *\d+\.\d\d)/i.test(
          t,
        ),
    )
  )
    return null;
  const parse = (t: string) => {
    const m =
      /^Tab[1l]e [^\n]+ Pax *: *\d+\n([\s\S]{1,3000}?)\nSUBTTL (\d+\.\d\d)\n(\d+)% SVC CHG (\d+\.\d\d)\n(\d+)% GST (\d+\.\d\d)\nTOTAL (\d+\.\d\d)\n(?:MASTER|VISA|CASH|AMEX) \7$/im.exec(
        t.replace(/(\d)\. +(\d\d)\b/g, "$1.$2"),
      );
    if (!m) return null;
    const rows = m[1].split("\n"),
      items: Bill["items"] = [];
    let sum = 0;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i] === "1" && items.length) continue;
      const line = rows[i].replace(/^1 +/, ""),
        match = /^(.+?) (\d+\.\d\d)$/.exec(line);
      const price = match?.[2] ?? line,
        label = match?.[1] ?? rows[++i];
      if (
        !/^\d+\.\d\d$/.test(price) ||
        !(+price > 0) ||
        !label ||
        !/^\p{L}[^\d]{1,70}$/u.test(label) ||
        /total|tax|payment|change|service charge/i.test(label)
      )
        return null;
      sum += cents(+price);
      items.push({ description: label, amount: price });
    }
    const fee = cents(+m[4]),
      tax = cents(+m[6]);
    if (
      sum !== cents(+m[2]) ||
      Math.round((sum * +m[3]) / 100) !== fee ||
      Math.round(((sum + fee) * +m[5]) / 100) !== tax ||
      sum + fee + tax !== cents(+m[7]) ||
      cents(+m[7]) !== cents(Number(p.total))
    )
      return null;
    items.push(
      { description: m[3] + "% SVC CHG", amount: m[4] },
      { description: m[5] + "% GST", amount: m[6] },
    );
    return items;
  };
  const items = parse(a),
    other = parse(b);
  if (!items || JSON.stringify(items) !== JSON.stringify(other)) return null;
  return {
    ...p,
    items,
    subtotal: p.total,
    tax: null,
    serviceCharge: null,
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Packaging above a restaurant slip can dominate the first OCR lines.
// Anchor the seller to its address and require the complete same priced
// basket, printed date and gross amount in both independent transcripts.
function pairedAddressMenu(p: Bill, a: string, b: string): Bill | null {
  if (
    protectedBasket(p) ||
    !p.billDate ||
    p.disputedSaleDate ||
    p.currency !== "SGD" ||
    p.tip ||
    p.tax ||
    p.serviceCharge ||
    p.discount ||
    p.rounding
  )
    return null;
  function parse(text: string) {
    if (
      /\b(void|refund|discount|subtotal|change|deposit|balance)\b/i.test(
        text,
      ) ||
      text.match(/^Grand Total\b/gim)?.length !== 1
    )
      return null;
    const names = [
      ...text.matchAll(
        /^([A-Za-z][A-Za-z &'’-]{2,48})\n(Block +\d+,[^\n]+\n[^\n]+\nSingapore +\d{6})\nTel:/gim,
      ),
    ];
    if (names.length !== 1 || text.match(/^Date:/gim)?.length !== 1)
      return null;
    const m =
      /^Date: +(20\d\d)\/(\d\d)\/(\d\d) +\d\d:\d\d:\d\d\nServer: [^\n]+\n([\s\S]{1,3000}?)\nGrand Total *[$:] *(\d+\.\d\d)\s*(?:GST\s*\d*)?\s*$/im.exec(
        text,
      );
    if (
      !m ||
      (names[0].index ?? Infinity) >= m.index ||
      text.trim() !== text.slice(0, m.index + m[0].length).trim() ||
      m.slice(1, 4).join("-") !== p.billDate?.slice(0, 10) ||
      cents(+m[5]) !== cents(Number(p.total))
    )
      return null;
    const items: Bill["items"] = [];
    let sum = 0;
    for (const row of m[4].split("\n")) {
      if (/^(?:1 *x|x|\/)$/i.test(row)) continue;
      const line = /^([A-Za-z][A-Za-z &'’-]{1,60}) +\$(\d+\.\d\d)$/.exec(row);
      if (!line || +line[2] <= 0) return null;
      items.push({ description: line[1], amount: line[2] });
      sum += cents(+line[2])!;
    }
    if (items.length < 2 || sum !== cents(+m[5])) return null;
    return { merchantName: names[0][1], address: names[0][2], items };
  }
  const x = parse(a),
    y = parse(b);
  if (
    !x ||
    !y ||
    key(x.merchantName) !== key(y.merchantName) ||
    key(x.address) !== key(y.address) ||
    x.items.length !== y.items.length ||
    x.items.some(
      (t, j) =>
        key(t.description) !== key(y.items[j].description) ||
        t.amount !== y.items[j].amount,
    )
  )
    return null;
  return {
    ...p,
    merchantName: x.merchantName,
    items: x.items,
    subtotal: p.total,
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Layout markers only select a validator. Every validator still requires
// its own independent optical and financial checks before skipping vision.
export function pairedPrintedTable(p: Bill, secondary?: string): Bill | null {
  if (!secondary) return null;
  const text = readLocalReceiptOcrText(p.receiptText);
  if (!text) return null;
  if (/^ST# /m.test(text) && /ITEMS SOLD /i.test(text))
    return (
      pairedTenderRegister(p, secondary) ?? pairedBarcodeTaxes(p, secondary)
    );
  if (/^Station \d+$/im.test(text)) return pairedStationMenu(p, secondary);
  if (/^Tafel #/m.test(text)) return pairedCashMenu(p, secondary);
  if (/^Tisch /im.test(text)) return pairedEuroTable(p, secondary);
  if (/^Total Sales \(Inclusive of GST\)/im.test(text))
    return pairedInclusiveProduct(p, secondary);
  if (/^Grand Total *\$/im.test(text)) return pairedAddressMenu(p,text,readLocalReceiptOcrText(secondary) || "");
  if (/^SUBTTL /im.test(text)) return pairedServiceTax(p, secondary);
  return null;
}
