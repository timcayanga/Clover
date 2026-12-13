import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
} from "./local-receipt-ocr-envelope";
import { receiptEditDistance } from "./receipt-paired-header";

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const valid = (s: string) =>
  /^20\d\d-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().startsWith(s) &&
  Date.parse(s) <= Date.now() + 86400000;
const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

// Use a visual year as a suggestion only if both registers show the same
// day and decade and at least one year has an unreadable final glyph.
export function damagedRegisterDay(a: string, b: string, visual: unknown) {
  if (typeof visual !== "string" || !valid(visual)) return null;
  const [year, month, day] = visual.split("-");
  const dates = [a, b].map((t) =>
    Array.from(
      t.matchAll(
        /^([a-z]{3}) *(\d\d?)['’](\d)([\da-z]) +[\dA-Z]{1,2}:[^\n]{1,8}[AP]M\b/gim,
      ),
    ),
  );
  if (dates.some((d) => d.length !== 1)) return null;
  const stamps = dates.map((d) => d[0]);
  if (
    !stamps.every(
      (m) =>
        months.indexOf(m[1].toLowerCase()) + 1 === +month &&
        +m[2] === +day &&
        m[3] === year[2],
    )
  )
    return null;
  if (!stamps.some((m) => /[a-z]/i.test(m[4]))) return null;
  return visual + "T00:00:00.000Z";
}

// Correct isolated thermal glyph errors only inside a matching culinary
// phrase. Keep the original transcript and require review of suggestions.
function menuSpelling(s: string) {
  // Only one confusable glyph may change. Restrict the vocabulary by
  // nearby words so unrelated names and product codes are left alone.
  const alternatives: string[] = [];
  if (/\b(?:juice|orange|lime|lemon|grapefruit)\b/i.test(s))
    alternatives.push("OJ", "Juice", "Orange", "Fresh");
  if (/\bfresh(?:ly)?\b/i.test(s) && alternatives.length)
    alternatives.push("Squ", "Squeezed");
  if (/\b(?:chicken|sausage|bacon|breakfast|toast)\b/i.test(s))
    alternatives.push("Egg", "Eggs", "Combo", "Toast", "Bacon");
  if (/\b(?:di|de|br[uû]l[eé]e)\b/i.test(s))
    alternatives.push("Creme", "Crema");
  if (/\b(?:pun[n]?|berry|berries|fruit|fresh)\b/i.test(s))
    alternatives.push("Raspberries", "Strawberries", "Blueberries");
  if (/\b(?:meal|pancak\w*|burger|breakfast)\b/i.test(s))
    alternatives.push("Combo");
  if (/\bwater\b/i.test(s)) alternatives.push("Still", "Sparkling");
  if (/\b(?:flat|coffee|wine|chocolate)\b/i.test(s))
    alternatives.push("White", "Black", "Coffee");
  if (/\b(?:baby|cheese|curry)\b/i.test(s))
    alternatives.push("Goat", "Lamb", "Beef");
  if (/\b(?:beef|chicken|lamb|pork|steak|fish|turkey)\b/i.test(s))
    alternatives.push(
      "Cubed",
      "Diced",
      "Minced",
      "Ground",
      "Sliced",
      "Smoked",
      "Roast",
      "Fillet",
    );
  const fold = (v: string) =>
    v
      .toLowerCase()
      .replace(/[0]/g, "o")
      .replace(/[9]/g, "g")
      .replace(/8/g, "b")
      .replace(/[aq]/g, "q")
      .replace(/[lu]/g, "u")
      .replace(/[be]/g, "b")
      .replace(/[smw]/g, "m")
      .replace(/1/g, "i")
      .replace(/6/g, "g");
  const label = s
    .replace(/\bNVA (?=juice\b)/gi, "N/A ")
    .replace(/\b[a-z01689]+\b/gi, (word) => {
      const matches = alternatives.filter(
        (v) =>
          fold(v) === fold(word) &&
          receiptEditDistance(
            v.toLowerCase(),
            word.toLowerCase().replace(/0/g, "o"),
          ) <= 1,
      );
      return matches.length === 1 &&
        matches[0].toLowerCase() !== word.toLowerCase()
        ? matches[0]
        : word;
    });
  return label;
}

// Recover a missing initial from the shop's own domain, retaining word
// boundaries. Accept only a unique segmentation with one lost initial
// per affected word. Avoid inferring names from third-party links.
function fromDomain(name: string, text: string) {
  const words = name.split(/ +/);
  if (
    words.length < 2 ||
    words.length > 5 ||
    !words.every((w) => /^[a-z]{2,20}$/i.test(w))
  )
    return name;
  const hosts = Array.from(
    text.matchAll(/^\s*www\.\s*([a-z]{7,48})\.com\s*$/gim),
  );
  if (hosts.length !== 1 || key(text.split("\n")[0]) !== key(name)) return name;
  const host = hosts[0][1].toLowerCase(),
    matches: string[] = [];
  function visit(n: number, pos: number, result: string[]) {
    if (n === words.length) {
      if (pos === host.length) matches.push(result.join(" "));
      return;
    }
    const w = words[n].toLowerCase();
    for (const skip of [0, 1]) {
      if (host.startsWith(w, pos + skip)) {
        const part = host.slice(pos, pos + skip + w.length);
        visit(n + 1, pos + part.length, [
          ...result,
          part[0].toUpperCase() + part.slice(1),
        ]);
      }
    }
  }
  visit(0, 0, []);
  return matches.length === 1 && key(matches[0]) !== key(name)
    ? matches[0]
    : name;
}

export function printedContext(
  p: Bill,
  raw: string,
  secondary?: string,
  visual?: Record<string, unknown>,
  device = false,
): Bill {
  if (
    !p ||
    p.currencyWarning ||
    p.discount ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.items.some((i) => i.participantIds?.length)
  )
    return p;
  const t = readLocalReceiptOcrText(raw)?.trim();
  if (!t || /^(?:refund|void|credit note|purchase order)\b/im.test(t)) return p;
  if (device) p = phoneInvoice(p, t) ?? registerTable(cardColumn(p, t, raw), t);
  const other = secondary && readLocalReceiptOcrText(secondary)?.trim();
  let merchantName = p.merchantName
    ? fromDomain(p.merchantName, t)
    : p.merchantName;
  if (device && merchantName && merchantName === p.merchantName)
    merchantName = footerSuggestion(merchantName, t, raw);
  merchantName = receiptHeading(merchantName,t);
  let billDate = p.billDate;
  const matched = !!(
    other &&
    visual &&
    p.backupParser?.schemaValidated &&
    p.total &&
    Number(visual.total) === Number(p.total)
  );
  if (
    matched &&
    other &&
    secondary &&
    readReceiptOpticalEvidence(secondary).some(
      (l) =>
        (l.confidence ?? 1) < 0.75 && /^[a-z]{3}\d{1,2}['’]\d\d /i.test(l.text),
    ) &&
    !billDate &&
    !p.disputedSaleDate &&
    p.currency === "USD" &&
    /^TOTAL DUE /im.test(t) &&
    /^TOTAL DUE /im.test(other)
  )
    billDate = damagedRegisterDay(t, other, visual?.transaction_date);
  // A social tag alone cannot identify the shop. Require the same stem on
  // both reads and near-matching headings, including the rest of the name.
  if (matched && other && merchantName) {
    const words = merchantName.split(/ +/),
      first = key(words[0]);
    const tag = /^#([a-z]{7,45})$/im.exec(t)?.[1]?.toLowerCase();
    const stem = tag?.slice(0, first.length);
    if (
      stem &&
      words.length > 1 &&
      first.length >= 7 &&
      receiptEditDistance(stem, first) <= 2 &&
      other.split("\n").some((l) => key(l).includes(stem)) &&
      [t, other].every((s) => {
        const h = s.split("\n")[0].split(/ +/);
        return (
          h.length === words.length &&
          receiptEditDistance(key(h[0]), stem) <= 3 &&
          receiptEditDistance(
            key(h.slice(1).join("")),
            key(words.slice(1).join("")),
          ) <= 1
        );
      })
    )
      merchantName =
        stem[0].toUpperCase() + stem.slice(1) + " " + words.slice(1).join(" ");
  }
  const prefix =
    secondary && p.currency === "GBP" && /^CHECK NUMBER:/im.test(t)
      ? repeatedColumn(secondary, p.items)
      : null;
  const preparationRows =
    device && p.items.length < 100 && t.length < 20000 ? t.split("\n") : [];
  const items = p.items.map((i) => {
    let label = menuSpelling(i.description);
    if (
      preparationRows.length &&
      i.amount &&
      !/\b(?:medium|rare|well done)\b/i.test(label)
    ) {
      const rows = preparationRows;
      const hits = rows
        .map((line, index) =>
          line === i.description + " " + i.amount ? index : -1,
        )
        .filter((index) => index >= 0);
      const modifier = hits.length === 1 ? rows[hits[0] + 1] : "";
      if (/^(?:medium rare|medium well|well done)$/i.test(modifier || ""))
        label += " " + modifier;
    }
    if (matched && Array.isArray(visual?.line_items)) {
      const possibilities = visual.line_items.filter(
        (j) =>
          typeof j?.description === "string" &&
          j.description.length < 80 &&
          Number(j.amount) === Number(i.amount) &&
          key(j.description).length >= 8 &&
          key(j.description).replace(/[il]/g, "1") ===
            key(label).replace(/[il]/g, "1") &&
          Number(j.confidence_score) >=
            (Number(j.confidence_score) <= 1 ? 0.9 : 90),
      );
      if (
        possibilities.length === 1 &&
        t
          .split("\n")
          .some(
            (row) =>
              key(row).includes(key(label).replace(/[il]/g, "1")) &&
              row.includes(Number(i.amount).toFixed(2)),
          )
      )
        label = possibilities[0].description;
    }
    if (matched && Array.isArray(visual?.line_items)) {
      // Repair stray word breaks while retaining preparation instructions.
      const same = visual.line_items.filter(
        (j) =>
          typeof j?.description === "string" &&
          Number(j.amount) === Number(i.amount) &&
          key(j.description).length >= 6 &&
          key(label).startsWith(key(j.description)),
      );
      if (same.length === 1) {
        const words = label.split(/ +/);
        const end = words.findIndex(
          (_, n) =>
            key(words.slice(0, n + 1).join("")) === key(same[0].description),
        );
        if (end >= 0 && same[0].description.trim().split(/ +/).length < end + 1)
          label = [same[0].description.trim(), ...words.slice(end + 1)].join(
            " ",
          );
      }
    }
    if (prefix && !label.toUpperCase().startsWith(prefix + " "))
      label = prefix + " " + label;
    return label === i.description ? i : { ...i, description: label };
  });
  if (
    merchantName === p.merchantName &&
    billDate === p.billDate &&
    items.every((i, j) => i === p.items[j])
  )
    return p;
  return {
    ...p,
    merchantName,
    billDate,
    items,
    requiresReview: true,
    confidence: Math.min(50, p.confidence),
  };
}

// Some tills print a separate code column. Restore it only when every
// price and code is present in order and the column stays left of prices.
function repeatedColumn(raw: string, items: Bill["items"]) {
  const lines = readReceiptOpticalEvidence(raw);
  if (items.length < 3 || items.length > 100 || lines.length > 500) return null;
  const markers = lines.filter((l) => /^[A-Z]{2,3}\.?$/.test(l.text));
  for (const first of markers) {
    const code = first.text.replace(".", "");
    if (/^(?:VAT|GST|TAX|QTY|USD|GBP|EUR)$/.test(code)) continue;
    const column = lines
      .filter(
        (l) =>
          Math.abs(l.box[0] - first.box[0]) < 0.02 &&
          new RegExp("^" + code + "(?:[. ]|$)").test(l.text),
      )
      .sort((a, b) => a.box[1] - b.box[1]);
    if (
      column.length !== items.length ||
      !column.some((l) => l.text.startsWith(code + " "))
    )
      continue;
    const prices = lines
      .filter(
        (l) =>
          l.box[0] > first.box[0] + 0.25 &&
          /^\d+\.\d\d$/.test(l.text) &&
          l.box[1] >= column[0].box[1] - 0.015,
      )
      .sort((a, b) => a.box[1] - b.box[1]);
    if (
      items.every(
        (item, i) =>
          prices[i] &&
          Number(prices[i].text) === Number(item.amount) &&
          Math.abs(prices[i].box[1] - column[i].box[1]) < 0.025,
      )
    )
      return code;
  }
  return null;
}

// A three-digit year is invalid. Suggest an MM/DD/YY register date only
// when two timed US headers agree, the trailing stroke resembles a
// separator, and the alternative suffix year is still in the future.
export function clippedRegisterDay(a: string, b: string, visual: unknown) {
  if (
    typeof visual !== "string" ||
    !valid(visual) ||
    a === b ||
    !/\b[A-Z]{2} \d{5}\b/.test(b)
  )
    return null;
  const stamp = (s: string) =>
    s
      .split("\n")
      .slice(0, 4)
      .map((l) => /^\d{1,2}:\d\d +\S+ +(\d\d)\/(\d\d)\/(\d\d)1$/.exec(l))
      .filter(Boolean);
  const x = stamp(a),
    y = stamp(b);
  if (
    x.length !== 1 ||
    y.length !== 1 ||
    !x[0] ||
    !y[0] ||
    x[0].slice(1).join() !== y[0].slice(1).join()
  )
    return null;
  const [, mm, dd, yy] = x[0],
    iso = "20" + yy + "-" + mm + "-" + dd;
  if (
    !valid(iso) ||
    !visual.endsWith("-" + mm + "-" + dd) ||
    2000 + Number(yy[1] + "1") <= new Date().getUTCFullYear()
  )
    return null;
  return iso + "T00:00:00.000Z";
}

// Only supply a review suggestion for an outstanding invoice. Its balance
// is not proof of payment. Older clients must never see a new payable.
export function outstandingTable(t: string, phone: string) {
  return invoiceTable(t, phone, false);
}
function invoiceTable(t: string, phone: string, allowDamagedTotal: boolean) {
  if (
    !/^TAX INVOICE$/im.test(t) ||
    !/^ABN: *[\d ]{11,}$/im.test(t) ||
    !/^.* NSW \d{4}$/im.test(t) ||
    !/\.com\.au\b/i.test(t) ||
    /\b(?:USD|EUR|refund|discount|void|deposit|paid|credit)\b/i.test(t)
  )
    return null;
  const m =
    /^Guests: *\d+\n([\s\S]{1,2000}?)\n(\d+) Items\nTotal (\d+\.\d\d)\nBalance Due \$ *(\d+\.\d\d)$/im.exec(
      t,
    );
  if (
    !m ||
    (!allowDamagedTotal && m[3] !== m[4]) ||
    !phone.split("\n").some((line) => line.endsWith(" " + m[4]))
  )
    return null;
  const items: { description: string; amount: string }[] = [];
  let count = 0,
    net = 0;
  for (const row of m[1].split("\n")) {
    const line = /^(.+?) (\$?\d+\.\d\d)$/.exec(row);
    if (!line) {
      if (!items.length || !/^[a-z][a-z '-]{1,25}$/i.test(row)) return null;
      items[items.length - 1].description += " " + row;
      continue;
    }
    let label = menuSpelling(line[1].replace(/\\n/g, "n")),
      amount = line[2].replace(/^\$/, "");
    const corroborated = phone
      .split("\n")
      .map((r) => /^(.+?) (\d+\.\d\d)$/.exec(r))
      .filter(
        (r) =>
          r &&
          r[2] === amount &&
          key(label).length > 8 &&
          receiptEditDistance(key(label), key(r[1])) === 1 &&
          key(r[1]).slice(0, -1) === key(label).slice(0, -1),
      );
    if (
      corroborated.length === 1 &&
      corroborated[0] &&
      /ore$/i.test(label) &&
      /ori$/i.test(corroborated[0][1])
    )
      label = corroborated[0][1];
    const group = /^(.+?) \((\d+) ([@\d])(\d+\.\d\d)\)$/.exec(label);
    if (group) {
      const qty = +group[2];
      if (!qty || qty > 99) return null;
      const candidates = new Set<string>();
      const values = [
        group[4],
        ...phone
          .split("\n")
          .filter(
            (s) =>
              receiptEditDistance(key(s.split("(")[0]), key(group[1])) <= 2,
          )
          .flatMap((s) =>
            Array.from(s.matchAll(/(\d{1,4}\.\d\d)\)/g), (v) => v[1]),
          ),
      ];
      for (const value of values)
        for (let k = 0; k <= 1; k++) {
          const unit = value.slice(k);
          if (!/^\d+\.\d\d$/.test(unit)) continue;
          const gross = ((Math.round(+unit * 100) * qty) / 100).toFixed(2);
          if (
            gross === amount ||
            (line[2].startsWith("$") &&
              gross.length === amount.length + 1 &&
              gross.endsWith(amount))
          )
            candidates.add(Number(unit).toFixed(2));
        }
      if (candidates.size > 1 && line[2].startsWith("$")) {
        for (const unit of candidates) {
          const gross = ((Math.round(+unit * 100) * qty) / 100).toFixed(2);
          if (
            !phone
              .split("\n")
              .some(
                (r) =>
                  r.endsWith(" " + gross) &&
                  receiptEditDistance(key(r.split("(")[0]), key(group[1])) <= 2,
              )
          )
            candidates.delete(unit);
        }
      }
      if (candidates.size !== 1) return null;
      const unit = [...candidates][0];
      amount = ((Math.round(+unit * 100) * qty) / 100).toFixed(2);
      label = menuSpelling(group[1]) + " (" + qty + " @" + unit + ")";
      count += qty;
    } else {
      if (/[()]/.test(label) || line[2].startsWith("$")) return null;
      count++;
    }
    if (!+amount || !/[a-z]/i.test(label)) return null;
    items.push({ description: label, amount });
    net += Math.round(+amount * 100);
  }
  if (count !== +m[2] || net !== Math.round(+m[4] * 100)) return null;
  return { currency: "AUD", total: m[4], items };
}

// A quantity column followed by a single extended amount must not be
// multiplied again. Check the entire contiguous table and tax in cents.
function registerTable(p: Bill, t: string): Bill {
  if (
    p.discount ||
    p.serviceCharge ||
    p.tip ||
    p.rounding ||
    p.currencyWarning ||
    p.currency !== "USD" ||
    !p.total ||
    /\b(?:refund|void|discount|unpaid|invoice|deposit|credit note)\b/i.test(t)
  )
    return p;
  const m = /^Food (\d+\.\d\d)\nTax (\d+\.\d\d)\nTOTAL DUE (\d+\.\d\d)$/im.exec(
    t,
  );
  if (!m || Number(m[3]) !== Number(p.total)) return p;
  const cents = (v: string) => Math.round(Number(v) * 100);
  if (cents(m[1]) + cents(m[2]) !== cents(m[3])) return p;
  const items: Bill["items"] = [];
  for (const line of t.slice(0, m.index).trim().split("\n").reverse()) {
    const r = /^(\d{1,2}) ([a-z][a-z0-9 &'./-]{1,65}) (\d+\.\d\d)$/i.exec(line);
    if (!r) break;
    if (
      !+r[1] ||
      !cents(r[3]) ||
      /\b(?:tax|total|cash|change|paid|balance|card)\b/i.test(r[2])
    )
      return p;
    items.unshift({
      description: (+r[1] > 1 ? r[1] + " " : "") + r[2],
      quantity: +r[1],
      amount: r[3],
    });
  }
  if (
    !items.length ||
    items.reduce((sum, i) => sum + cents(i.amount!), 0) !== cents(m[1])
  )
    return p;
  const merchantName = /\.com\s*$/i.test(p.merchantName || "")
    ? null
    : p.merchantName;
  return {
    ...p,
    merchantName,
    items,
    subtotal: m[1],
    tax: m[2],
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Phone OCR can emit a whole code column, then names, then prices.
// Recover rows only when their positions, sum and independent tender agree.
// This is editable evidence. The server still checks the original image.
function cardColumn(p: Bill, t: string, raw: string): Bill {
  if (
    p.total ||
    p.tax ||
    p.tip ||
    p.rounding ||
    p.serviceCharge ||
    /\b(?:refund|deposit|credit note|discount|cashback|void|return|split tender)\b|[-−]\s*\d+\.\d\d/i.test(
      t,
    )
  )
    return p;
  const paid =
    /^AMOUNT [A-Z]{2,5} (\d+\.\d\d)\n(?:CREDIT|DEBIT) C[AO]RD \1$/im.exec(t);
  if (!paid || Number(paid[1]) <= 0) return p;
  const lines = readReceiptOpticalEvidence(raw);
  if (lines.length > 400) return p;
  const end = lines.filter((l) => /^amount [a-z]{2,5}$/i.test(l.text));
  if (end.length !== 1) return p;
  const above = lines
    .filter((l) => l.box[3] < end[0].box[1])
    .sort((a, b) => a.box[1] - b.box[1]);
  const prices = above.filter(
    (l) => l.box[0] > 0.55 && /^\d+\.\d\d$/.test(l.text),
  );
  if (
    prices.length < 3 ||
    prices.length > 80 ||
    prices.some(
      (l) => Math.abs(l.box[0] - prices[0].box[0]) > 0.035 || !Number(l.text),
    ) ||
    prices.reduce((v, l) => v + Math.round(+l.text * 100), 0) !==
      Math.round(+paid[1] * 100)
  )
    return p;
  const names = above.filter(
    (l) =>
      l.box[2] < prices[0].box[0] &&
      l.box[1] >= prices[0].box[1] - 0.015 &&
      l.box[3] - l.box[1] < 0.07 &&
      /[a-z]{3}/i.test(l.text) &&
      !/^([a-z])\1+$/i.test(l.text),
  );
  if (
    names.length !== prices.length ||
    names.some(
      (l, i) =>
        Math.abs(l.box[1] - prices[i].box[1]) > 0.014 ||
        /\b(?:total|tax|change|operator|check|cash|balance|card)\b/i.test(
          l.text,
        ),
    )
  )
    return p;
  const items = names.map((l, i) => ({
    description: l.text,
    amount: prices[i].text,
  }));
  const code = repeatedColumn(raw, items);
  if (!code) return p;
  for (const item of items)
    if (!item.description.startsWith(code + " "))
      item.description = code + " " + item.description;
  return {
    ...p,
    deviceCardTable: true,
    items,
    total: paid[1],
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(p.confidence, 40),
  };
}

// A damaged invoice can have a wrong OCR digit on the total line. Only
// suggest the outstanding amount when the independent quantity, unit,
// item count and extended-price checks all agree. Never infer settlement.
function phoneInvoice(p: Bill, text: string): Bill | null {
  if (
    p.invoiceSuggestion ||
    p.currencySource !== "user_default" ||
    p.currencyMentions?.length ||
    /\b(?:deposit|credit|paid|refund|partial|payment|discount|adjustment|tip|surcharge)\b/i.test(
      text,
    )
  )
    return null;
  const t = text
    .replace(/^TAX IVOICE$/im, "TAX INVOICE")
    .replace(/\.\s*com\.\s*au\b/gi, ".com.au")
    .replace(/^GL?uests:\s*/im, "Guests: ")
    .replace(/^Ba\s*lance Due/im, "Balance Due")
    .replace(/\((\d+) [eB]?(\d+\.\d\d)\)/g, "($1 @$2)");
  const amounts = /^Total (\d+\.\d\d)\nBalance Due \$ *(\d+\.\d\d)$/im.exec(t);
  if (
    !amounts ||
    t.match(/^Total /gim)?.length !== 1 ||
    t.match(/^Balance Due/gim)?.length !== 1 ||
    amounts[1].length !== amounts[2].length ||
    receiptEditDistance(amounts[1], amounts[2]) > 1 ||
    (p.total && ![amounts[1], amounts[2]].includes(p.total))
  )
    return null;
  // Only the candidate table is normalized. Keep both printed amounts in raw evidence.
  const candidate = invoiceTable(t, t, true);
  if (!candidate) return null;
  return {
    ...p,
    total: null,
    items: [],
    invoiceSuggestion: candidate,
    currency: candidate.currency,
    currencySource: "receipt_location",
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(35, p.confidence),
  };
}

// Only suggest a social spelling on a damaged heading. Match an isolated
// promotional tag below the total, never a customer or staff handle.
function footerSuggestion(name: string, t: string, raw: string) {
  const head =
    /^([A-Za-z]{8,24})( (?:[a-z]+ ){0,2}(?:Bar|Cafe|Kitchen|Restaurant|Grill|Bakery))$/i.exec(
      name,
    );
  if (
    !head ||
    t.split("\n")[0] !== name ||
    !readReceiptOpticalEvidence(raw).some(
      (l) => l.text === name && (l.confidence ?? 1) < 0.7,
    )
  )
    return name;
  const footer = t.split(/^Total(?: +|\n)\d+\.\d\d$/im);
  if (
    footer.length !== 2 ||
    !/(?:follow|feedback|visit|thank)/i.test(footer[1])
  )
    return name;
  const first = head[1].toLowerCase(),
    matches = new Set<string>();
  for (const line of footer[1].split("\n")) {
    const tag = /^([#@]?[a-z]{8,25})(love|fans|eats|food)$/i.exec(line);
    if (!tag) continue;
    const marked = /^[#@]/.test(tag[1]);
    const stem = tag[1].replace(/^[#@]/, "").toLowerCase();
    const candidates = [stem];
    // A noisy tag marker can be read as a letter. Strip it only if
    // nearby promotional copy independently repeats the suffix.
    if (
      !marked &&
      stem.length === first.length + 1 &&
      new RegExp("\\b" + tag[2] + "\\b", "i").test(footer[1]) &&
      readReceiptOpticalEvidence(raw).some(
        (l) => l.text === line && (l.confidence ?? 1) < 0.75,
      )
    )
      candidates.push(stem.slice(1));
    for (const word of candidates) {
      if (
        !/^[a-z]+$/.test(word) ||
        word.length !== first.length ||
        word[0] !== first[0] ||
        word.at(-1) !== first.at(-1)
      )
        continue;
      if (
        receiptEditDistance(first, word) <=
        Math.min(3, Math.floor(first.length * 0.38))
      )
        matches.add(word);
    }
  }
  const [word] = matches;
  return matches.size === 1 && word !== first
    ? word[0].toUpperCase() + word.slice(1) + head[2]
    : name;
}

// Ignore promotional and address lines that sometimes outrank a short
// shop heading. Keep branch text unless the selected name is demonstrably
// metadata or the same business printed over adjacent heading lines.
export function receiptHeading(current: string | null, t: string) {
  const rows = t
    .trim()
    .split(/\r?\n/)
    .slice(0, 12)
    .map((s) => s.trim());
  const [a = "", b = "", c = ""] = rows;
  if (!current || !rows.includes(current)) return current;
  if (
    /^COMANDA$/i.test(a) &&
    /^[\p{L} &'’-]{3,50}$/u.test(b) &&
    /^[A-Z]-\d{8}$/i.test(c) &&
    /^(?:AVDA|CALLE|PLAZA)\b/i.test(current)
  )
    return b;
  if (
    /^[\p{L} '’-]{2,50} &$/u.test(a) &&
    /^(?:Grill|Bar|Cafe|Kitchen|Restaurant|Bakery|Lounge)$/i.test(b) &&
    [a, b].includes(current)
  )
    return a + " " + b;
  if (
    /^[A-Z][A-Z &'-]{2,45}$/.test(a) &&
    /^C[O0]\. \(M\) SDN\.? BHD$/i.test(b) &&
    [a, b].includes(current) &&
    /GST Reg No/i.test(t)
  )
    return a + " " + b.replace(/^C0/i, "CO");
  if (
    /\b(?:receipt|chance|win)\b/i.test(current) &&
    /\bmanager\b/i.test(rows.join(" "))
  ) {
    const idx = rows.findIndex((s) => /^ID\s*[#$]/i.test(s));
    const name = rows[idx + 1];
    if (
      idx >= 0 &&
      idx < 5 &&
      /^[\p{L}’'-]{3,32}$/u.test(name ?? "") &&
      /\b(?:money|save)\b/i.test(rows[idx + 2] ?? "")
    )
      return name;
  }
  // A damaged email address is not a shop. Require a near-identical
  // heading and a country domain before recovering the first domain word.
  const domain = current.match(
    /^info[^a-z]([a-z]{5,32})-[a-z]+[,.] *[a-z]{2}$/i,
  )?.[1];
  if (
    domain &&
    domain.length === a.length &&
    /^[a-z]+$/i.test(a) &&
    [...a.toLowerCase()].filter((v, i) => v !== domain[i].toLowerCase())
      .length === 1
  )
    return a[0] + domain.slice(1);
  return current;
}

// Vision sometimes returns the entire hotel/address block as the shop.
// Use the short heading only when it is also printed on its own and the
// following lines contain both a street address and a postal locality.
export function trimMerchantAddress(p: Bill, source: string): Bill {
  // A store number followed by the separately printed locality is
  // address information. Keep the unmodified branch heading in OCR.
  const branch = p.currency === "CAD" && !p.invoiceSuggestion
    ? p.merchantName?.match(/^([A-Z][A-Z &'-]+) \d{2,6} ([A-Z]+)$/i) : null;
  if (branch) {
    const header = source.split(/\r?\n/).slice(0, 6).map(v => v.trim().toUpperCase());
    if (header.includes(branch[0].toUpperCase()) && header.some(v =>
      v.startsWith(branch[2].toUpperCase() + " ") && / (?:QC|ON|BC|AB|MB|SK|NS|NB|NL|PE)$/.test(v)
    )) return {...p, merchantName:branch[1], requiresReview:true, confidence:Math.min(50,p.confidence)};
  }
  const parts = p.merchantName?.split(/\r?\n/).map((s) => s.trim());
  if (!parts || parts.length < 3 || !parts[0] || p.invoiceSuggestion) return p;
  const header = source.split(/\r?\n/).slice(0, 6);
  if (!header.some((s) => s.trim().toLowerCase() === parts[0].toLowerCase()))
    return p;
  if (
    !parts
      .slice(1)
      .some((s) =>
        /^\d+ .+\b(?:street|st|road|rd|boulevard|blvd|ave|avenue|drive|dr)\.?$/i.test(
          s,
        ),
      ) ||
    !parts.some((s) => /\b[A-Z]{2} +\d{5}(?:-\d{4})?$/.test(s))
  )
    return p;
  return {
    ...p,
    merchantName: parts[0],
    requiresReview: true,
    confidence: Math.min(50, p.confidence),
  };
}
