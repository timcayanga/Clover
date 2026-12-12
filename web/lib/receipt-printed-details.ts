import { receiptAdjustmentItems } from "../../shared/split-bill-experience";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { receiptEditDistance } from "./receipt-paired-header";

const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
const matchesLetters = (source: string, word: string) => {
  const a = plain(source),
    b = plain(word);
  return (
    a.length === b.length &&
    [...a].every(
      (c, i) =>
        c === b[i] ||
        (c === "1" && b[i] === "l") ||
        (/[0o]/.test(c) && b[i] === "d"),
    )
  );
};
const priced = /^(.+?) +\$?(\d+[.,]\d\d)(?: +[A-Z]{2})?$/;
function rows(text: string) {
  const lines = text
    .replace(/^([^\n$]{3,72})\n(\$?\d+[.,]\d\d)$/gm, "$1 $2")
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim());
  return lines.flatMap((l, i) => {
    const m = priced.exec(l);
    if (!m) return [];
    const notes: string[] = [];
    for (const next of lines.slice(i + 1, i + 5)) {
      if (
        !next ||
        /\d|[$£€]|^(?:tax|total|subtotal|paid|cash|change)\b/i.test(next)
      )
        break;
      notes.push(next.replace(/^\*+|\*+$/g, "").trim());
    }
    return [{ title: m[1], amount: Number(m[2].replace(",", ".")), notes }];
  });
}

// Match repeated prices by occurrence in BOTH transcripts. Never transfer
// kitchen instructions between equal-price dishes or turn them into charges.
export function reviewPrintedDetails(
  p: Bill,
  raw: string,
  second?: string,
): Bill {
  if (
    !second ||
    !p.total ||
    !p.items.length ||
    p.items.length > 100 ||
    p.participants.length ||
    p.splitAllocations.length
  )
    return p;
  const a = readLocalReceiptOcrText(raw),
    b = readLocalReceiptOcrText(second);
  if (!a || !b || a === b) return p;
  const left = rows(a),
    right = rows(b);
  let changed = false;
  const items = p.items.map((item, i) => {
    const amount = Number(item.amount);
    if (!(amount > 0)) return item;
    const matches = p.items.filter((x) => Number(x.amount) === amount);
    const index = p.items
      .slice(0, i)
      .filter((x) => Number(x.amount) === amount).length;
    const l = left.filter((x) => x.amount === amount),
      r = right.filter((x) => x.amount === amount);
    if (l.length !== matches.length || r.length !== matches.length) return item;
    const x = l[index],
      y = r[index];
    let name = item.description;
    // Only restore a culinary word when one read spells it in full and
    // the other differs by at most one character at the same price.
    const menuWords = [
      "shrimp",
      "chicken",
      "salmon",
      "steak",
      "burger",
      "coffee",
      "salad",
    ];
    name = name.replace(/\b[a-z]{4,9}\b/gi, (word) => {
      const options = menuWords.filter(
        (t) =>
          receiptEditDistance(word.toLowerCase(), t) <= 2 &&
          [x, y].every((z) => {
            const title = plain(z.title.replace(/^1 +/, ""));
            const candidate = plain(item.description.replace(/^1 +/, ""));
            return (
              receiptEditDistance(title, candidate) <=
              Math.max(2, Math.floor(candidate.length / 4))
            );
          }) &&
          [x, y].some((z) => z.title.toLowerCase().split(/\W+/).includes(t)) &&
          [x, y].every((z) =>
            z.title
              .toLowerCase()
              .split(/\W+/)
              .some((u) => receiptEditDistance(u, t) <= 1),
          ),
      );
      return options.length === 1 && options[0] !== word.toLowerCase()
        ? word === word.toUpperCase()
          ? options[0].toUpperCase()
          : /^[A-Z]/.test(word)
            ? options[0][0].toUpperCase() + options[0].slice(1)
            : options[0]
        : word;
    });
    // OCR can turn the abbreviated fillet label into a model number.
    // Only interpret it in a repeated weight column with culinary wording.
    if (
      /^\d+oz F11 (?:Bearn|Au Po|Steak|Mignon)\b/i.test(name) &&
      /ste[aes]+khouse/i.test(a + " " + b) &&
      p.items.filter((t) => /^\d+oz F11 /i.test(t.description)).length >= 2 &&
      [x, y].every((t) =>
        plain(t.title).replace("0z", "oz").endsWith(plain(name)),
      )
    )
      name = name.replace(" F11 ", " Fil ");

    // Recover letters in repeated alphabetic abbreviations only when a
    // second reader actually printed the word at the same price.
    if (/^[a-z0-9]{6,16}$/i.test(name) && /\d/.test(name)) {
      const word = [x.title, y.title].find((t) => /^([a-z]{3,8})\1$/i.test(t));
      if (
        word &&
        [name, x.title, y.title].every((t) => matchesLetters(t, word))
      )
        name = word;
    }
    const strip = (s: string) => s.replace(/^\d+ +(?:× +)?/, "");
    const title = strip(name);
    // Keep diacritics by default. Only prefer an unaccented spelling
    // where the other read supplies it and the script shows OCR noise.
    if (
      /\p{M}/u.test(title.normalize("NFD")) &&
      strip(x.title) === title &&
      /^[a-z ]+$/i.test(strip(y.title)) &&
      plain(title) === plain(strip(y.title)) &&
      /\b(?:nigiri|sashimi|udon|maki)\b/i.test(a) &&
      /\byaki\b/i.test(title)
    )
      name = name.slice(0, -title.length) + strip(y.title);
    // A service mode repeated on several price rows is not a dish.
    if (
      (a.match(/^Dine in +(?:\d|\$)/gim) ?? []).length >= 2 &&
      /^Dine in\b/i.test(x.title) &&
      /^Dine in\b/i.test(y.title)
    )
      name = name.replace(/ +Dine in(?= +\d+oz$|$)/i, "");
    // Require the same order and substantial label agreement before
    // attaching unpriced notes. The second read can have a damaged vowel.
    const prefix = plain(name).replace(/0/g, "o").slice(0, 6);
    if (
      prefix.length === 6 &&
      [x, y].every(
        (t) =>
          plain(t.title).includes(prefix) ||
          receiptEditDistance(
            plain(t.title.replace(/^1 +/, "")).replace(/0/g, "o").slice(0, 6),
            prefix,
          ) <= 2,
      )
    ) {
      // Two separate servings with the same printed option may lose
      // different trailing letters. Keep just the shared, legible option
      // word when the remainder consists of isolated damaged characters.
      const option = (t: string) =>
        /^([a-z]{5,24}) +[a-z] +[a-z]{1,2}$/i.exec(t)?.[1];
      const common = option(x.notes[0] ?? "");
      if (
        common &&
        matches.length > 1 &&
        !/^(?:total|order|table|guest|check|server|change|amount|price|taxes|cashier|payment|subtotal|balance)$/i.test(
          common,
        ) &&
        matches.every(
          (t) => plain(t.description) === plain(item.description),
        ) &&
        l.every(
          (z) =>
            option(z.notes[0] ?? "") === common &&
            plain(z.title).includes(prefix),
        ) &&
        !plain(name).includes(plain(common))
      )
        name += " · " + common;
      const dressing = (t: string) =>
        t.replace(/^[whm]\/ +/i, "").replace(/^oress /i, "dress ");
      const side = (t: string) =>
        receiptEditDistance(plain(dressing(t)), "dressonside") <= 1;

      // Restore common kitchen notes only when the same option occurs
      // beneath the same price in both readings. Keep uncertain text out.
      const options = [
        "SD Chop Sld",
        "W/ Drs Blue Chs",
        "No Dressing",
        "Extra Cheese",
        "Blue Cheese",
        "No Onions",
      ];
      for (const [j, n] of x.notes.entries()) {
        const other = y.notes[j];
        if (!other) continue;
        const near = options.filter((opt) =>
          [n, other].every(
            (t) =>
              receiptEditDistance(plain(t), plain(opt)) <=
              Math.floor(plain(opt).length / 5),
          ),
        );
        if (near.length === 1 && !plain(name).includes(plain(near[0])))
          name += " · " + near[0];
      }
      if (
        x.notes.some(side) &&
        y.notes.some(side) &&
        !/dress on side/i.test(name)
      )
        name +=
          " · " +
          (x.notes.some((t) => side(t) && /^[whm]\//i.test(t)) ? "W/ " : "") +
          "Dress on Side";
      for (const note of x.notes) {
        const clean = /^hot sauce(?: +[a-z]{1,2})?$/i.test(note)
          ? "Hot Sauce"
          : note;
        if (
          !/^(?:hot sauce|neat|on the rocks|no ice|extra spicy|cook medium|well done|medium rare|[a-z '-]+ cabernet sauvignon)$/i.test(
            clean,
          )
        )
          continue;
        const k = plain(clean);
        if (
          plain(name).includes(k) ||
          !y.notes.some(
            (t) =>
              receiptEditDistance(plain(t).slice(0, k.length), k) <=
              Math.floor(k.length / 7),
          )
        )
          continue;
        name += " · " + clean;
      }
    }
    // A stock-coded row can repeat the retailer's brand as a product
    // prefix. Require the exact brand in both headers and a second priced
    // product, and only repair the I/T glyph confusion.
    const brand = p.merchantName?.split(" ")[0];
    if (
      brand &&
      /^I[A-Z]{3,9}$/.test(brand) &&
      name.startsWith("T" + brand.slice(1) + " ") &&
      [a, b].every((t) =>
        t
          .split("\n")
          .slice(0, 9)
          .some((line) => line.startsWith(brand + " ")),
      ) &&
      [left, right].every((rs) =>
        rs.some(
          (z) => /^\d{7,14} /.test(z.title) && z.title.split(" ")[1] === brand,
        ),
      ) &&
      [x, y].every(
        (z) => /^\d{7,14} /.test(z.title) && z.title.endsWith(" " + name),
      )
    )
      name = brand + name.slice(brand.length);
    if (!name || name === item.description || name.length > 450) return item;
    changed = true;
    return { ...item, description: name };
  });
  return changed
    ? {
        ...p,
        items,
        requiresReview: true,
        confidence: Math.min(p.confidence, 45),
      }
    : p;
}

// Some counter registers repeat the order mode as the subtotal label.
// A detached tax digit is usable only when the other read, the printed
// percentage and both payables independently support its position.
export function pairedCounterMode(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !p.merchantName ||
    p.merchantName !== h.merchantName ||
    !p.currency ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    !p.total ||
    p.total !== h.total ||
    p.currency !== h.currency ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.disputedSaleDate ||
        x.discount ||
        x.tip ||
        x.serviceCharge ||
        x.rounding ||
        x.participants.length ||
        x.splitAllocations.length,
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    a === b ||
    /\b(?:refund|void|discount|tip|coupon|deposit|gratuity|partial|change)\b/i.test(
      a + "\n" + b,
    )
  )
    return null;
  const parse = (s: string) => {
    if (!s.includes(p.merchantName!) || !s.includes(p.billDate!.slice(0, 10)))
      return null;
    const m =
      /^(Counter[- ](?:Eat In|Take Out|Carry Out))\n([\s\S]{1,2200}?)\n\1 (\d+\.\d\d)\nTAX (\d{1,2}(?:\.\d+)?)% (?:(\d+\.\d\d)|\. *(\d\d)\n(\d))\nAmount Due \$?(\d+)\. *(\d\d)\s*$/im.exec(
        s,
      );
    if (!m || s.slice(0, m.index).match(/\d+\.\d\d|amount due/i)) return null;
    const tax = m[5] ?? m[7] + "." + m[6],
      total = m[8] + "." + m[9];
    const cents = (t: string) => Math.round(Number(t) * 100);
    if (
      total !== p.total ||
      cents(m[3]) + cents(tax) !== cents(total) ||
      Math.round((cents(m[3]) * Number(m[4])) / 100) !== cents(tax)
    )
      return null;
    const items: { name: string; amount: string; notes: string[] }[] = [];
    for (const line of m[2].split("\n")) {
      const row = /^([*a-z0-9][a-z0-9* '&/-]{0,75}) +(\d+\.\d\d)$/i.exec(line);
      if (row && cents(row[2]) > 0)
        items.push({
          name: row[1].replace(/^\*+ */, ""),
          amount: row[2],
          notes: [],
        });
      else if (items.length && /^>? *[a-z][a-z ]{1,44}$/i.test(line))
        items[items.length - 1].notes.push(line.replace(/^> */, ""));
      else return null;
    }
    if (
      items.length < 2 ||
      items.reduce((sum, i) => sum + cents(i.amount), 0) !== cents(m[3])
    )
      return null;
    return { items, tax, clear: !!m[5], subtotal: m[3], rate: Number(m[4]) };
  };
  const l = parse(a),
    r = parse(b);
  if (
    !l ||
    !r ||
    (!l.clear && !r.clear) ||
    [p, h].some((x) => x.tax && x.tax !== l.tax) ||
    l.tax !== r.tax ||
    l.rate !== r.rate ||
    l.items.length !== r.items.length
  )
    return null;
  const items: Bill["items"] = [];
  for (const [i, x] of l.items.entries()) {
    const y = r.items[i];
    if (x.amount !== y.amount || x.notes.length !== y.notes.length) return null;
    let name = x.name;
    if (plain(name) !== plain(y.name)) {
      if (!matchesLetters(name, y.name) || !/^([a-z]{3,8})\1$/i.test(y.name))
        return null;
      name = y.name;
    }
    for (const [j, note] of x.notes.entries()) {
      const other = y.notes[j];
      if (plain(note) === plain(other)) name += " · " + other;
      else if (
        /^NO +[A-Z ]+$/.test(other) &&
        receiptEditDistance(plain(note), plain(other)) === 1
      )
        name += " · " + other;
      else return null;
    }
    items.push({ description: name, amount: x.amount });
  }
  return {
    ...p,
    items,
    tax: l.tax,
    subtotal: l.subtotal,
    reviewOnlyItems: [],
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// A seat check can include gratuity in its subtotal and leave an empty
// additional-tip line. Preserve that distinction and never use tip examples.
export function pairedSeatCheck(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    p.currency !== h.currency ||
    !p.merchantName ||
    !p.currency ||
    (h.merchantName && h.merchantName !== p.merchantName) ||
    (p.billDate && h.billDate && p.billDate !== h.billDate) ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.discount ||
        x.rounding ||
        x.participants.length ||
        x.splitAllocations.length,
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText)?.trim(),
    b = readLocalReceiptOcrText(h.receiptText)?.trim();
  if (
    !a ||
    !b ||
    a === b ||
    [a, b].some(
      (t) =>
        t.split("\n")[0] !== p.merchantName ||
        /\b(?:void|refund|partial|deposit|discount|paid|change)\b/i.test(t),
    )
  )
    return null;
  const cents = (s: string) => Math.round(Number(s) * 100);
  function parse(t: string) {
    const split = t.split(/^Seat +\d+[>* ]*$/im);
    if (split.length !== 2) return null;
    const m =
      /^(?:1 +)?Gratuity\.?\s+(\d+\.\d\d)\nSub Total (\d+\.\d\d)\nSales Tax (\d+\.\d\d)\nC[hr]eck Total \$? *(\d+\.\d\d)$/im.exec(
        split[1],
      );
    if (!m || cents(m[2]) + cents(m[3]) !== cents(m[4])) return null;
    const after = split[1]
      .slice(m.index + m[0].length)
      .replace(/^\d+% tip is \$?\d+\.\d\d *$/gim, "");
    if (/\d+[.,]\d\d|\$|(?:tip|charge|total) *:? *\d/i.test(after)) return null;
    const items: { description: string; amount: string }[] = [];
    let pending: string[] = [];
    for (const line of split[1].slice(0, m.index).trim().split("\n")) {
      const price = /^(.*?) +(\d+\.\d\d)$/.exec(line);
      const part = (price ? price[1] : line)
        .replace(/^1 +/, "")
        .replace(/^Dine in\b */i, "")
        .replace(/^(\d+)0z$/i, "$1oz");
      if (part) pending.push(part);
      if (!price) continue;
      const description = pending.join(" ");
      pending = [];
      if (
        !/[a-z]/i.test(description) ||
        description.length > 180 ||
        /\b(?:tax|tip|total|gratuity|cash|coupon)\b|\d+\.\d\d/i.test(
          description,
        ) ||
        !cents(price[2])
      )
        return null;
      items.push({ description, amount: price[2] });
    }
    if (
      pending.length ||
      items.length < 2 ||
      items.length > 60 ||
      items.reduce((s, x) => s + cents(x.amount), 0) + cents(m[1]) !==
        cents(m[2])
    )
      return null;
    return { items, fee: m[1], subtotal: m[2], tax: m[3], total: m[4] };
  }
  const l = parse(a),
    r = parse(b);
  if (
    !l ||
    !r ||
    l.fee !== r.fee ||
    l.tax !== r.tax ||
    l.total !== r.total ||
    l.items.length !== r.items.length ||
    [p, h].some(
      (x) =>
        (x.total && x.total !== l.total) ||
        (x.tax && x.tax !== l.tax) ||
        (x.tip && x.serviceCharge) ||
        (x.tip && x.tip !== l.fee) ||
        (x.serviceCharge && x.serviceCharge !== l.fee),
    )
  )
    return null;
  const norm = (s: string) => plain(s).replace(/8/g, "b").replace(/1/g, "l");
  if (
    l.items.some(
      (x, i) =>
        x.amount !== r.items[i].amount ||
        receiptEditDistance(norm(x.description), norm(r.items[i].description)) >
          Math.floor(norm(x.description).length / 10) +
            (/\d+oz$/i.test(x.description) &&
            /\d+0$/.test(r.items[i].description)
              ? 1
              : 0),
    )
  )
    return null;
  return {
    ...p,
    billDate: p.billDate ?? suggestedCheckDay(p, h, a, b),
    items: [...l.items, { description: "Gratuity", amount: l.fee }],
    subtotal: l.subtotal,
    tax: l.tax,
    total: l.total,
    tip: null,
    serviceCharge: null,
    deviceItemEvidence: h.receiptText,
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// The phone may retain a column-order transcript while the server can read
// the tax ledger horizontally. Carry only reconciled charges into editable
// rows. Consume their summary fields so clients cannot add them twice.
export function reviewPrintedCharges(p: Bill, text: string): Bill {
  if (
    !p.total ||
    p.discount ||
    p.rounding ||
    p.tip ||
    p.participants.length ||
    p.splitAllocations.length ||
    !p.items.length ||
    p.items.some(
      (i) =>
        !i.amount ||
        Number(i.amount) <= 0 ||
        /^(?:(?:sales|local|city|state|resort) )?tax\b|^(?:gratuity|service charge|tip)\b/i.test(
          i.description,
        ),
    )
  )
    return p;
  const cents = (s: string | null) => Math.round(Number(s) * 100);
  const base = p.items.reduce((s, i) => s + cents(i.amount), 0);
  if (base + cents(p.tax) + cents(p.serviceCharge) !== cents(p.total)) return p;
  const rows = receiptAdjustmentItems(
    p.items.map((i) => ({ description: i.description, amount: i.amount! })),
    { ...p, receiptText: text },
  );
  const taxes = rows.filter((r) => / Tax$/.test(r.description));
  const split =
    taxes.length === 2 &&
    taxes.reduce((s, r) => s + cents(r.amount), 0) === cents(p.tax);
  const fee = rows.find(
    (r) =>
      r.description === "Gratuity" &&
      cents(r.amount) === cents(p.serviceCharge),
  );
  const added = [...(fee ? [fee] : []), ...(split ? taxes : [])];
  if (!added.length) return p;
  return {
    ...p,
    items: [...p.items, ...added],
    subtotal: (
      (base + added.reduce((s, r) => s + cents(r.amount), 0)) /
      100
    ).toFixed(2),
    tax: split ? null : p.tax,
    serviceCharge: fee ? null : p.serviceCharge,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// Suggest a US month-first reading only on a review-required seat check.
// Both headers must explicitly label the same date. Preserve disputes.
function suggestedCheckDay(p: Bill, h: Bill, a: string, b: string) {
  if (p.currency !== "USD" || p.disputedSaleDate || h.disputedSaleDate)
    return null;
  const headers = [a, b].map((t) => t.split(/^Seat +\d+/im)[0]);
  if (
    !headers.every(
      (t) =>
        /\bGuest Check\b/i.test(t) &&
        /\b[2-9]\d{2}-[2-9]\d{2}-\d{4}\b/.test(t) &&
        /\b\d{1,2}:\d{2} *(?:AM|PM)\b/i.test(t),
    ) ||
    !headers.some((t) =>
      /^\d+ .+ (?:St|Ave|Rd|Blvd|Street|Road|Avenue)\.? *$/im.test(t),
    ) ||
    ![a, b].every(
      (t) =>
        /^Sales Tax /im.test(t) &&
        ![
          ...t.matchAll(
            /\b(?:expiry|expires|reprint|due date|delivery date)\b/gi,
          ),
        ].length &&
        [...t.matchAll(/\b\d{1,4}[./-]\d{1,2}[./-]\d{1,4}\b/g)].length === 1,
    )
  )
    return null;
  const dates = headers.map((t) =>
    /\bDate +([01]?\d)\/([0-3]?\d)\/(20\d\d|\d\d)\b/i.exec(t),
  );
  const m = dates[0];
  if (!m || m.slice(1).join("/") !== dates[1]?.slice(1).join("/")) return null;
  const iso =
    m[3].padStart(4, "20") +
    "-" +
    m[1].padStart(2, "0") +
    "-" +
    m[2].padStart(2, "0");
  const date = new Date(iso + "T00:00:00Z");
  if (
    !Number.isFinite(+date) ||
    +date > Date.now() + 86400000 ||
    !date.toISOString().startsWith(iso) ||
    (h.billDate && !h.billDate.startsWith(iso))
  )
    return null;
  return date.toISOString();
}

// Apply crop suggestions only to a unique, exactly priced product row.
// A code, price, or other numeric field must never be rewritten.
export function reviewProductGlyphs(p: Bill, raw: string): Bill {
  if (
    !raw.includes('"productGlyphs":') ||
    p.participants.length ||
    p.splitAllocations.length
  )
    return p;
  const text = readLocalReceiptOcrText(raw);
  if (!text) return p;
  let meta;
  try {
    meta = JSON.parse(raw.split("\n", 2)[1]);
  } catch {
    return p;
  }
  if (
    meta?.engine !== "ppocr-v5-local" ||
    !Array.isArray(meta.productGlyphs) ||
    meta.productGlyphs.length > 4
  )
    return p;
  const rows = text
    .split(/\r?\n/)
    .map((t) =>
      /^(.{1,64}?) +\d{10,14}[A-Z]? +(\d+\.\d\d)(?: +[A-Z0-9])?$/.exec(t),
    )
    .filter((t) => t !== null);
  if (rows.length < 4) return p;
  let changed = false;
  const items = p.items.map((item) => {
    const s = item.description;
    if (
      !/^[A-Z][A-Z0-9 ]{4,30}$/.test(s) ||
      p.items.filter((i) => i.description === s).length !== 1
    )
      return item;
    const matches = rows.filter((r) => r[1] === s);
    if (matches.length !== 1 || Number(matches[0][2]) !== Number(item.amount))
      return item;
    const hints = meta.productGlyphs.filter(
      (h: { original?: string } | null) => h?.original === s,
    );
    if (hints.length !== 1) return item;
    const { corrected, reason, confidence } = hints[0];
    if (
      typeof corrected !== "string" ||
      corrected === s ||
      !Number.isFinite(confidence) ||
      confidence < 0.65
    )
      return item;
    const valid =
      reason === "printed-unit"
        ? s.replace(/\b([1-9]\d?)0Z\b/, "$1OZ") === corrected
        : reason === "printed-letter" &&
          [...s].some(
            (c, j) =>
              c === "I" && s.slice(0, j) + "T" + s.slice(j + 1) === corrected,
          );
    if (!valid) return item;
    changed = true;
    return { ...item, description: corrected };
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
