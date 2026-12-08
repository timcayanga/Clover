import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
} from "./local-receipt-ocr-envelope";
import { receiptEditDistance } from "./receipt-paired-header";
import {
  receiptDiscountItems,
  receiptMetadataLine,
} from "../../shared/split-bill-experience";

const menuSpelling = (s: string) =>
  s.replace(/^Veggle (?=sandwich\b|burger\b|wrap\b|pizza\b)/i, "Veggie ");
const cents = (n: unknown) => Math.round(Number(n) * 100);
const price = (n: unknown): n is number =>
  typeof n === "number" && n > 0 && n < 1e7 && cents(n) / 100 === n;
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const money = (n: number) => n.toFixed(2);
const flat = (s: string) => s.replace(/\s+/g, " ").trim();

// Recover suggestions only from two independent optical reads and the
// already available visual result. Never initiate an additional model call.
export function reviewDisplacedTable(
  p: Bill,
  a: string,
  b?: string,
  v?: Record<string, unknown>,
): Bill {
  if (
    !b ||
    a === b ||
    !v ||
    !p.backupParser?.schemaValidated ||
    p.currencyWarning ||
    p.discount ||
    p.tip ||
    p.rounding ||
    p.participants.length ||
    p.splitAllocations.length ||
    !price(v.total) ||
    !Array.isArray(v.line_items) ||
    !v.line_items.length ||
    v.line_items.length > 40 ||
    (v.currency === "SGD" &&
      p.tax &&
      price(v.tax) &&
      cents(p.tax) !== cents(v.tax)) ||
    (p.serviceCharge && cents(p.serviceCharge) !== cents(v.service_charge)) ||
    v.discount ||
    v.tip ||
    v.rounding ||
    (p.total && cents(p.total) !== cents(v.total))
  )
    return p;
  const total = money(v.total);
  const rows = v.line_items;
  if (
    rows.some(
      (i) =>
        !i ||
        typeof i.description !== "string" ||
        !i.description.trim() ||
        i.description.length > 90 ||
        i.participant_allocations?.length ||
        (i.currency && i.currency !== v.currency),
    )
  )
    return p;
  const reads = [a, b].map((s) => readLocalReceiptOcrText(s) ?? "");
  const review = {
    ...p,
    total,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
    reviewOnlyItems: [],
    receiptAccountMatch: null,
  };
  // One restaurant bundle may have unpriced components. Keep their names
  // together. Do not assign a price to each component or mark it paid.
  if (
    (v.currency === "SGD" ||
      ((v.currency == null ||
        (v.currency === "USD" && v.currency_source_text === "$")) &&
        p.currencySource === "user_default")) &&
    (!p.tax || cents(p.tax) === cents(v.tax)) &&
    (p.currency === "SGD" || p.currencySource === "user_default") &&
    (p.backupParser.confidence ?? 0) >= 90 &&
    price(v.subtotal) &&
    price(v.tax) &&
    price(v.service_charge) &&
    cents(v.subtotal) + cents(v.tax) + cents(v.service_charge) ===
      cents(v.total) &&
    rows.length >= 2 &&
    rows.filter((i) => i.amount != null).length === 1 &&
    rows.at(-1).amount === v.subtotal &&
    reads.every(
      (s) =>
        !/(?:\b(?:USD|EUR|AUD|MYR|PHP|CAD|HKD)\b|€|£|₱)/i.test(s) &&
        [...s.matchAll(/^TOTAL\s*\$\s*(\d+\.\s*\d\d)\s*$/gim)]
          .map((m) => m[1].replace(/\s/g, ""))
          .join() === total,
    ) &&
    reads.some((s) => {
      if (
        !/Singapore\s*\(?\d{6}\)?/i.test(s) ||
        !/GST REG/i.test(s) ||
        !/Pre\s*Settlement Bill/i.test(s)
      )
        return false;
      const recap =
        /\$(\d+\.\d\d) SUBTOTAL (\d+(?:\.\d+)?)% (?:Svr Chrg|Service Charge) \$(\d+\.\d\d) \$(\d+\.\d\d) (\d+(?:\.\d+)?)% GST TOTAL \$(\d+\.\d\d)/i.exec(
          flat(s),
        );
      return (
        !!recap &&
        recap[6] === total &&
        cents(recap[1]) === cents(v.subtotal) &&
        cents(recap[3]) === cents(v.service_charge) &&
        cents(recap[4]) === cents(v.tax) &&
        Math.round((cents(recap[1]) * Number(recap[2])) / 100) ===
          cents(recap[3]) &&
        Math.round(
          ((cents(recap[1]) + cents(recap[3])) * Number(recap[5])) / 100,
        ) === cents(recap[4])
      );
    })
  ) {
    const labels: string[] = [];
    for (const row of rows) {
      if (
        !Number.isInteger(row.quantity) ||
        row.quantity < 1 ||
        row.quantity > 99
      )
        return p;
      let name = flat(row.description);
      // For a displaced bundle column the visual reader sometimes joins
      // letters across words. Only use a unique printed component when a
      // second transcript independently supports its distinctive wording.
      if (!reads.some((t) => key(t).includes(key(name)))) {
        const matches = new Map<string, string>();
        for (const text of reads)
          for (const line of text.split("\n")) {
            const m =
              /^(\d+) +#? *([a-z][a-z0-9 ().-]{6,65}?)(?: +\$\d+\.\d\d)?$/i.exec(
                line,
              );
            if (!m || +m[1] !== row.quantity || receiptMetadataLine(m[2]))
              continue;
            const norm = (t: string) => key(t).replace(/1/g, "l");
            // A misread abbreviated prefix can affect several letters. Require
            // identical parenthetical size and the same component position.
            const prefix = /^[a-z]\. *[a-z]{4,} (\([a-z]+\))$/i;
            const size = prefix.exec(name)?.[1];
            const aligned =
              size &&
              prefix.exec(m[2])?.[1] === size &&
              text.split("\n").filter((l) => /^\d+ +# +/.test(l))[
                labels.length
              ] === line;
            if (receiptEditDistance(norm(m[2]), norm(name)) > (aligned ? 4 : 2))
              continue;
            const part = norm(m[2].replace(/^[a-z]\. +/i, ""));
            if (part.length >= 7 && reads.every((t) => norm(t).includes(part)))
              if (!matches.has(norm(m[2]))) matches.set(norm(m[2]), m[2]);
          }
        if (matches.size !== 1) return p;
        name = [...matches.values()][0];
      }
      if (
        key(name).length < 3 ||
        !reads.some((s) => key(s).includes(key(name)))
      )
        return p;
      labels.push((row.quantity > 1 ? row.quantity + " × " : "") + name);
    }
    const description = labels.join(" · ");
    if (
      description.length > 180 ||
      new Set(labels.map(key)).size !== labels.length
    )
      return p;
    return {
      ...review,
      currency: "SGD",
      currencySource: "receipt_location",
      subtotal: money(v.subtotal),
      tax: money(v.tax),
      serviceCharge: money(v.service_charge),
      paymentMethod: null,
      tenders: [],
      items: [{ description, amount: money(v.subtotal) }],
    };
  }
  // A stripe through the price column can turn decimal points into colons.
  // Accept only a complete ordered table, two matching balances and an exact
  // tax reconciliation. Never reinterpret colons in dates, IDs or clocks.
  if (
    p.currency !== v.currency ||
    p.serviceCharge ||
    v.service_charge ||
    !reads.every(
      (s) =>
        [...s.matchAll(/^Balance Due\s*\$?(\d+[.,]\d\d)\s*$/gim)]
          .map((m) => m[1].replace(",", "."))
          .join() === total,
    )
  )
    return p;
  for (const text of reads) {
    const table =
      /^Order Type:[^\n]*\n([\s\S]{1,1800}?)\nTotal Items (\d+)\nTax (\d+[.:]\d\d)\n(?:[A-Z]+ )?Total (\d+\.\d\d)$/im.exec(
        text,
      );
    if (!table || table[4] !== total) continue;
    const lines = table[1].split(/\r?\n/);
    if (
      lines.length < rows.length ||
      lines.length > 60 ||
      !lines.some((line) => / \d+:\d\d$/.test(line))
    )
      continue;
    const items: Bill["items"] = [];
    let sum = 0;
    // Visual models sometimes omit free modifiers. Restore only explicit,
    // unpriced instructions independently present on both transcripts.
    let cursor = 0;
    const witness = reads[text === reads[0] ? 1 : 0].split(/\r?\n/).map(flat);
    let witnessIndex = 0;
    for (const [i, line] of lines.entries()) {
      let row = rows[cursor];
      if (/^(?:no|add|extra|without) [a-z][a-z '’-]{1,64}$/i.test(line)) {
        const j = witness.findIndex(
          (s, k) => k >= witnessIndex && key(s) === key(line),
        );
        if (j >= 0) witnessIndex = j + 1;
        if (!row || key(row.description) !== key(line)) {
          if (j < 0) return p;
          row = { description: line, amount: null };
        } else cursor++;
      } else cursor++;
      if (!row) return p;
      const name = menuSpelling(flat(row.description));
      const match = /^(.+?) (\d{1,5}[.:]\d\d)$/.exec(lines[i]);
      const printed = match?.[1] ?? lines[i];
      if (
        key(name).length < 3 ||
        key(name).replace(/l/g, "i") !== key(printed).replace(/l/g, "i") ||
        receiptMetadataLine(name)
      )
        return p;
      if (!match) {
        if (
          (row.quantity != null && row.quantity !== 1) ||
          row.amount != null ||
          !items.length ||
          !/^(?:no|add|extra|without) /i.test(name)
        )
          return p;
        const prev = items[items.length - 1];
        if (prev.description.length + name.length > 175) return p;
        prev.description += " · " + name;
        continue;
      }
      if (row.quantity != null && row.quantity !== 1) return p;
      const amount = match[2].replace(":", ".");
      if (cents(amount) <= 0) return p;
      sum += cents(amount);
      items.push({ description: name, amount });
    }
    if (cursor !== rows.length) return p;
    const tax = table[3].replace(":", ".");
    if (items.length !== Number(table[2]) || sum + cents(tax) !== cents(total))
      continue;
    // A menu modifier can displace the shop when prices are damaged.
    // Require the same numbered storefront on both first lines, plus
    // the independent visual name. Do not replace another valid heading.
    const printedShop =
      typeof v.merchant_raw === "string" ? flat(v.merchant_raw) : "";
    const headers = reads.map((s) =>
      /^(.{3,70}?) +#(\d{2,12})\b/.exec(s.trim().split("\n")[0]),
    );
    const shop = printedShop.replace(/ +#\d{2,12}$/, "");
    const branch = printedShop.match(/ +#(\d{2,12})$/)?.[1];
    const restore =
      (!branch || branch === headers[0]?.[2]) &&
      !!shop &&
      (!p.merchantName ||
        key(p.merchantName) === key(printedShop) ||
        lines.some((line) => key(line) === key(p.merchantName ?? ""))) &&
      headers.every(
        (h) => h && key(h[1]) === key(shop) && h[2] === headers[0]?.[2],
      );
    return {
      ...review,
      ...(restore ? { merchantName: shop } : {}),
      items,
      subtotal: money(sum / 100),
      tax,
      paymentMethod: null,
      tenders: [],
    };
  }
  return p;
}

// Keep the printed relationship in the source. In the editable list a
// separately priced side already has its own row. Leave embedded modifiers,
// initials and ambiguous repeated purchases alone.
export function normalizePricedSides(p: Bill, a: string, b?: string): Bill {
  if (!b || a === b || p.participants.length || p.splitAllocations.length)
    return p;
  const reads = [a, b].map((s) =>
    (readLocalReceiptOcrText(s) ?? "").split(/\r?\n/).map(flat),
  );
  function clean<T extends Bill["items"][number]>(items: T[]) {
    return items.map((item, i) => {
      const match = /^(?:w\.|with) +([a-z][a-z '’-]+)$/i.exec(item.description);
      if (
        !match ||
        !i ||
        cents(item.amount) <= 0 ||
        items.filter((t) => key(t.description) === key(item.description))
          .length !== 1
      )
        return item;
      const parent = items[i - 1];
      if (
        !reads.every(
          (lines) =>
            lines.filter((line, j) => {
              const side = /^(.+) (\d+\.\d\d)$/.exec(line);
              const main = /^1 (.+) (\d+\.\d\d)$/.exec(lines[j - 1] ?? "");
              return (
                side &&
                main &&
                key(side[1]) === key(item.description) &&
                cents(side[2]) === cents(item.amount) &&
                cents(main[2]) === cents(parent.amount) &&
                key(main[1].replace(/\bvw\./gi, "w.")) ===
                  key(parent.description)
              );
            }).length === 1,
        )
      )
        return item;
      return { ...item, description: match[1] };
    });
  }
  return {
    ...p,
    items: clean(p.items),
    ...(p.reviewOnlyItems ? { reviewOnlyItems: clean(p.reviewOnlyItems) } : {}),
  };
}

// Some tills round the final payable independently. Keep the printed tax
// editable when the intermediate total proves it was additive. Never invent
// a balancing charge or allow an automatic split of the disputed cent.
export function retainDisputedTax(p: Bill, a: string, b?: string): Bill {
  if (
    !b ||
    a === b ||
    !p.tax ||
    !p.subtotal ||
    !p.total ||
    p.discount ||
    p.rounding ||
    p.currencyWarning ||
    p.tip ||
    p.serviceCharge ||
    p.reviewOnlyItems?.length ||
    p.splitAllocations.length ||
    p.participants.length
  )
    return p;
  const tax = cents(p.tax),
    sub = cents(p.subtotal),
    total = cents(p.total);
  if (
    !(tax > 0 && sub > 0 && total > 0) ||
    p.items.some(
      (i) =>
        !i.amount ||
        cents(i.amount) <= 0 ||
        /\b(tax|vat|gst|tip|service)\b/i.test(i.description),
    )
  )
    return p;
  const tips = p.items.filter((i) => /^gratuity$/i.test(i.description));
  if (tips.length !== 1) return p;
  const tip = cents(tips[0].amount);
  if (
    p.items.reduce((s, i) => s + cents(i.amount), 0) !== sub + tip ||
    Math.abs(sub + tax + tip - total) !== 1
  )
    return p;
  for (const source of [a, b]) {
    const text = readLocalReceiptOcrText(source) ?? "";
    const recap =
      /^Subtotal: *\$([\d.]+)\nTax:+ *\$([\d.]+)\nSub w\/Tax: *\$([\d.]+)\nGratuity: *\$([\d.]+)\nAmt Due: *\$([\d.]+)$/gim;
    const rows = [...text.replace(/\r/g, "").matchAll(recap)];
    if (
      rows.length !== 1 ||
      rows[0]
        .slice(1)
        .some(
          (s, i) =>
            !/^\d+\.\d\d$/.test(s) ||
            cents(s) !== [sub, tax, sub + tax, tip, total][i],
        )
    )
      return p;
  }
  const items = [...p.items];
  items.splice(items.indexOf(tips[0]), 0, {
    description: "Tax",
    amount: p.tax,
  });
  return {
    ...p,
    items,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// A trailing minus can be lost by the visual reader. Reconcile the entire
// ordered table against both transcripts before considering its heading.
export function reviewTrailingCredit(
  p: Bill,
  a: string,
  b?: string,
  v?: Record<string, unknown>,
): Bill {
  if (
    !b ||
    a === b ||
    !v ||
    !p.backupParser?.schemaValidated ||
    p.currencyWarning ||
    p.currency !== v.currency ||
    p.tip ||
    p.serviceCharge ||
    p.rounding ||
    p.participants.length ||
    p.splitAllocations.length ||
    !price(v.total) ||
    !price(v.tax) ||
    !price(v.subtotal) ||
    cents(p.total) !== cents(v.total) ||
    cents(v.subtotal) + cents(v.tax) !== cents(v.total) ||
    !Array.isArray(v.line_items) ||
    v.line_items.length < 2 ||
    v.line_items.length > 40
  )
    return p;
  const reads = [a, b].map((s) =>
    (readLocalReceiptOcrText(s) ?? "").split(/\r?\n/).map(flat),
  );
  const count = v.line_items.length;
  const creditLabel = v.line_items[count - 1]?.description;
  const tables = reads.map((lines) => {
    const i = lines.findIndex((s) => /^S[UL]BTOTAL /i.test(s));
    if (i < count) return [];
    const summary = lines.slice(i, i + 3).join(" ");
    const m =
      /^S[UL]BTOTAL (\d+\.\d\d) TAX (\d+\.\d\d) TOTAL(?: [DCQ]UE)? (\d+\.\d\d)$/i.exec(
        summary,
      );
    if (
      !m ||
      m
        .slice(1)
        .some((n, j) => cents(n) !== cents([v.subtotal, v.tax, v.total][j])) ||
      lines.slice(i + 3).some((s) => /\d+\.\d\d/.test(s))
    )
      return [];
    return lines.slice(i - count, i);
  });
  const items: { description: string; amount: string }[] = [];
  let sum = 0,
    credit = 0;
  for (const [i, row] of v.line_items.entries()) {
    const last = i === v.line_items.length - 1;
    if (
      !row ||
      typeof row.description !== "string" ||
      row.description.length > 100 ||
      (!last && row.quantity !== 1) ||
      (last && row.quantity != null && row.quantity !== 1) ||
      typeof row.amount !== "number" ||
      !price(Math.abs(row.amount)) ||
      (!last && row.amount < 0)
    )
      return p;
    const name = last
      ? flat(row.description)
      : flat(row.description).replace(/^1 +/, "");
    if (key(name).length < 3 || receiptMetadataLine(name)) return p;
    const labels = [];
    for (const t of tables) {
      const m = (last ? /^(.+) (\d+\.\d\d)-$/ : /^1 *(.+) (\d+\.\d\d)$/).exec(
        t[i] ?? "",
      );
      if (!m || cents(m[2]) !== cents(Math.abs(row.amount))) return p;
      labels.push(key(m[1]));
    }
    if (
      !labels.includes(key(name)) ||
      labels.some(
        (s) =>
          s.length > 110 || receiptEditDistance(s, key(name)) > (last ? 0 : 1),
      )
    )
      return p;
    if (last) credit = cents(Math.abs(row.amount));
    else {
      sum += cents(row.amount);
      items.push({ description: name, amount: money(row.amount) });
    }
  }
  if (
    sum - credit !== cents(v.subtotal) ||
    (p.discount && cents(p.discount) !== credit) ||
    (p.tax && cents(p.tax) !== cents(v.tax))
  )
    return p;
  const result = {
    ...p,
    items,
    reviewOnlyItems: [],
    subtotal: money(v.subtotal),
    tax: money(v.tax),
    discount: money(credit / 100),
    discountParts: [money(credit / 100)],
    requiresReview: true,
    confidence: Math.min(45, p.confidence),
  };
  if (
    !receiptDiscountItems(items, result).some(
      (i) =>
        cents(i.amount) === -credit && key(i.description) === key(creditLabel),
    )
  )
    return p;
  const name = typeof v.merchant_raw === "string" ? flat(v.merchant_raw) : "";
  const old = key(p.merchantName ?? ""),
    next = key(name);
  if (
    (p.backupParser.confidence ?? 0) >= 80 &&
    /^[a-z][a-z '’.-]{6,45}$/i.test(name) &&
    old.length >= 7 &&
    old.length <= 45 &&
    old === key(reads[0][0]) &&
    old.slice(0, 4) === next.slice(0, 4) &&
    receiptEditDistance(old, next) <= 2 &&
    p.billDate?.slice(0, 10) === v.transaction_date
  )
    result.merchantName = name;
  return result;
}

// A complete numbered counter order can be checked without a paid read.
// The second transcript must independently locate every label in order,
// the same register, calendar day and balance. Keep an editable review.
export function pairedCounterSubtotal(
  p: Bill,
  phone?: Bill | null,
): Bill | null {
  if (
    !phone ||
    p.receiptText === phone.receiptText ||
    p.currency !== "USD" ||
    phone.currency !== "USD" ||
    [p, phone].some(
      (x) =>
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.discount ||
        x.serviceCharge ||
        x.tip ||
        x.rounding,
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(phone.receiptText);
  if (
    !a ||
    !b ||
    a === b ||
    /\b(?:void|refund|cancelled|discount|coupon|change|gratuity|CAD|AUD)\b/i.test(
      a + "\n" + b,
    )
  )
    return null;
  const header = /^([a-z][a-z .’'&-]{2,65}) +#(\d{3,12})\b/i.exec(a);
  if (
    !header ||
    b
      .split("\n")[0]
      .match(/^(.*? +#\d{3,12})\b/)?.[1]
      .toLowerCase() !== header[0].toLowerCase() ||
    receiptMetadataLine(header[1])
  )
    return null;
  const table =
    /^Order Type:[^\n]*\n([\s\S]{1,1500}?)\nTotal Items (\d+) (\d+\.\d\d)\nTax (\d+\.\d\d)\n(?:[A-Z]+ )?Total (\d+\.\d\d)\nBalance Due \$(\d+\.\d\d)$/m.exec(
      a,
    );
  if (
    !table ||
    table[5] !== table[6] ||
    cents(table[3]) + cents(table[4]) !== cents(table[5]) ||
    [p, phone].some((x) => x.total && cents(x.total) !== cents(table[5]))
  )
    return null;
  if (
    [a, b].some(
      (t) =>
        [...t.matchAll(/^Balance Due /gm)].length !== 1 ||
        [...t.matchAll(/^(?:[A-Z]+ )?Total (\d+\.\d\d)$/gm)].some(
          (m) => m[1] !== table[5],
        ),
    )
  )
    return null;
  const balances = [...b.matchAll(/^Balance Due \$(\d+[.,]\d\d)$/gm)];
  if (balances.length !== 1 || balances[0][1].replace(",", ".") !== table[5])
    return null;
  const date = /\b(0[1-9]|1[012])\/(1[3-9]|2\d|3[01])\/(20\d\d)\b/.exec(a);
  if (
    !date ||
    !readReceiptOpticalEvidence(p.receiptText).some(
      (l) => l.text === date[0] && (l.confidence ?? 0) >= 0.98,
    )
  )
    return null;
  const iso = date[3] + "-" + date[1] + "-" + date[2],
    day = new Date(iso + "T00:00:00Z");
  if (
    !Number.isFinite(+day) ||
    day.toISOString().slice(0, 10) !== iso ||
    +day > Date.now() + 86400000
  )
    return null;
  for (const text of [a, b]) {
    const ds = [...text.matchAll(/\b(\d\d\/\d\d)\/(\d{4})\b/g)];
    if (
      ds.length !== 1 ||
      ds[0][1] !== date[0].slice(0, 5) ||
      (ds[0][2] !== date[3] &&
        Number(ds[0][2]) <= new Date().getUTCFullYear() + 1)
    )
      return null;
  }
  if (
    [p, phone].some(
      (x) =>
        x.billDate &&
        Date.parse(x.billDate) <= Date.now() &&
        x.billDate.slice(0, 10) !== iso,
    )
  )
    return null;
  const witness = b.split("\n").map(flat);
  let cursor = 0,
    sum = 0;
  const items: Bill["items"] = [];
  for (const line of table[1].split("\n")) {
    const m = /^([a-z][a-z '’&-]{1,60}) (\d+\.\d\d)$/i.exec(line);
    const label = m?.[1] ?? line;
    const j = witness.findIndex(
      (s, i) => i >= cursor && (s === label || s.startsWith(label + " ")),
    );
    if (j < 0 || receiptMetadataLine(label)) return null;
    cursor = j + 1;
    if (!m) {
      if (
        !items.length ||
        !/^(?:no|add|extra|without) [a-z '’-]{2,60}$/i.test(label) ||
        witness[j] !== label
      )
        return null;
      const last = items[items.length - 1];
      last.description += " · " + label;
      if (last.description.length > 180) return null;
      continue;
    }
    const other = witness[j].slice(label.length).trim();
    if (other && other.replace(/[L:,]/, ".") !== m[2]) return null;
    if (cents(m[2]) <= 0) return null;
    sum += cents(m[2]);
    items.push({ description: menuSpelling(label), amount: m[2] });
  }
  if (items.length !== Number(table[2]) || sum !== cents(table[3])) return null;
  return {
    ...p,
    merchantName: header[1],
    billDate: day.toISOString(),
    disputedSaleDate: false,
    subtotal: table[3],
    tax: table[4],
    total: table[5],
    items,
    reviewOnlyItems: [],
    requiresReview: true,
    confidence: Math.min(65, p.confidence),
  };
}

// Use two optical transcripts to attach options on count-first restaurant
// checks. Require the entire priced sequence and the visual quantities to
// reconcile before changing any label. Never move an amount between dishes.
export function reviewCountedOptions(
  p: Bill,
  raw: string,
  second?: string,
  v?: Record<string, unknown>,
): Bill {
  const a = readLocalReceiptOcrText(raw),
    b = second && readLocalReceiptOcrText(second);
  // Recover a missed payable only from the complete printed tax ladder.
  // The second zero tax row can be mistaken for the combined tax.
  if (
    !p.total &&
    a &&
    b &&
    v &&
    p.backupParser?.schemaValidated &&
    (p.backupParser.confidence ?? 0) >= 90 &&
    price(v.total) &&
    price(v.subtotal) &&
    price(v.tax) &&
    Array.isArray(v.line_items) &&
    !p.discount &&
    !p.tip &&
    !p.serviceCharge &&
    !p.rounding &&
    !v.discount &&
    !v.tip &&
    !v.service_charge &&
    (!p.subtotal || cents(p.subtotal) === cents(v.subtotal)) &&
    (!Number(p.tax) || cents(p.tax) === cents(v.tax)) &&
    !/\b(?:refund|void|deposit|partial|cancelled|discount)\b/i.test(a)
  ) {
    const footer = pairedFooter(a, b);
    const rows = v.line_items.filter((i) => i?.amount != null);
    if (
      footer &&
      footer[1] === money(v.subtotal) &&
      footer[2] === money(v.tax) &&
      footer[3] === money(v.total) &&
      cents(v.subtotal) + cents(v.tax) === cents(v.total) &&
      (a.match(/^amount due:/gim) ?? []).length === 1 &&
      !/^(?:total|gratuity|tip|balance due) *:? *\$?\d/im.test(a) &&
      rows.every((i) => price(i.amount) && typeof i.description === "string")
    ) {
      const candidate = {
        ...p,
        reviewOnlyItems: [],
        total: footer[3],
        subtotal: footer[1],
        tax: footer[2],
        items: rows.map((i) => ({
          description: i.description,
          amount: money(i.amount),
        })),
      };
      const checked = reviewCountedOptions(candidate, raw, second, v);
      return checked === candidate ? p : checked;
    }
  }
  if (
    !a ||
    !b ||
    a === b ||
    !v ||
    !p.backupParser?.schemaValidated ||
    !Array.isArray(v.line_items) ||
    !p.total ||
    !p.subtotal ||
    !price(v.total) ||
    !price(v.subtotal) ||
    cents(p.total) !== cents(v.total) ||
    cents(p.subtotal) !== cents(v.subtotal) ||
    p.currencyWarning ||
    (v.currency && v.currency !== p.currency) ||
    p.items.length < 3 ||
    p.items.length > 80 ||
    p.participants.length ||
    p.splitAllocations.length
  )
    return p;
  const table = a
    .split(/^sub[ -]?total\b/im)[0]
    .trim()
    .split("\n");
  const prices = table.flatMap((l, i) => {
    const m = /^(.+?) +\$?(\d+\.\d\d)$/.exec(l.trim());
    return m ? [{ i, label: m[1], value: m[2] }] : [];
  });
  const visual = v.line_items.filter((x) => x?.amount != null);
  if (
    prices.length !== p.items.length ||
    visual.length !== prices.length ||
    prices.reduce((sum, x) => sum + cents(x.value), 0) !== cents(p.subtotal)
  )
    return p;
  const witness = key(b);
  const items: Bill["items"] = [];
  let extended = false;
  for (const [j, line] of prices.entries()) {
    const original = p.items[j],
      reader = visual[j],
      q = reader.quantity;
    // An omitted unit price is recoverable only for a corroborated
    // quantity that divides the printed extended price into whole cents.
    const unit =
      reader.unit_price ??
      (Number.isSafeInteger(q) && q > 0 && cents(line.value) % q === 0
        ? cents(line.value) / q / 100
        : null);
    if (
      !Number.isSafeInteger(q) ||
      q < 1 ||
      q > 9999 ||
      !price(unit) ||
      !price(reader.amount) ||
      cents(unit) * q !== cents(line.value) ||
      cents(reader.amount) !== cents(line.value) ||
      cents(original.amount) !== cents(line.value) ||
      reader.participant_allocations?.length ||
      (reader.currency && reader.currency !== p.currency)
    )
      return p;
    const follow = table.slice(line.i + 1, prices[j + 1]?.i);
    const count = new RegExp("^" + q + " +");
    const detached = line.label === String(q);
    const title = detached ? follow.shift() : line.label.replace(count, "");
    if (
      !title ||
      !/[a-z]/i.test(title) ||
      receiptMetadataLine(title) ||
      follow.length > 3 ||
      follow.some(
        (t) =>
          !/^>? *[a-z][a-z ,&.'-]{0,65}$/i.test(t) || receiptMetadataLine(t),
      )
    )
      return p;
    const base = original.description.replace(count, "").split(" · ")[0];
    if (
      !count.test(original.description) ||
      (receiptEditDistance(key(title), key(base)) > 1 &&
        receiptEditDistance(key([title, ...follow].join(" ")), key(base)) >
          1) ||
      !witness.includes(String(q) + key(title)) ||
      !witness.includes(key(follow.join(" ")))
    )
      return p;
    // Keep the two-reader spelling where the visual reader differs by one letter.
    const description = title + (follow.length ? " · " + follow.join(" ") : "");
    if (description.length > 450) return p;
    extended ||= follow.length > 0;
    items.push({
      ...original,
      description: q + " × " + description,
      quantity: q,
      unitPrice: unit.toFixed(2),
    });
  }
  return extended
    ? {
        ...p,
        items,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(45, p.confidence),
      }
    : p;
}

// A single counter sale can be recovered when both reads agree on the
// whole payment equation, even if one misreads the merchant. Keep review.
export function reviewCashNet(
  p: Bill,
  raw: string,
  second?: string,
  v?: Record<string, unknown>,
): Bill {
  if (
    p.total ||
    !second ||
    !v ||
    !p.backupParser?.schemaValidated ||
    p.currencyWarning ||
    p.currency !== "USD" ||
    (v.currency && v.currency !== p.currency) ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding ||
    v.discount ||
    v.tip ||
    v.service_charge ||
    v.rounding ||
    !Array.isArray(v.line_items) ||
    v.line_items.length !== 1 ||
    !price(v.total) ||
    !price(v.tax) ||
    !price(v.subtotal)
  )
    return p;
  const a = readLocalReceiptOcrText(raw),
    b = readLocalReceiptOcrText(second);
  if (!a || !b || a === b) return p;
  const pattern =
    /^1 +([a-z0-9][a-z0-9 &'-]{1,60}) +(\d+\.\d\d)\nNET +(\d+\.\d\d)\nTXTL +(\d*\.\d\d)\nTOTL +(\d+\.\d\d)\nCASH +(\d+\.\d\d)\nCHNG +(\d*\.\d\d)$/im;
  const m = pattern.exec(a);
  if (
    !m ||
    pattern.exec(b)?.[0] !== m[0] ||
    [a, b].some((t) =>
      /\b(?:refund|void|tip|discount|coupon|CAD|AUD|balance|total)\b|[£€₱]|\d*\.\d\d\s*$/im.test(
        t.replace(pattern, "").replace(/^.*\bREG\w*$/gim, ""),
      ),
    )
  )
    return p;
  const [, description, value, base, tax, total, cash, change] = m;
  const row = v.line_items[0];
  if (
    !row ||
    row.participant_allocations?.length ||
    (row.currency && row.currency !== p.currency) ||
    (row.quantity != null && row.quantity !== 1) ||
    typeof row.description !== "string" ||
    key(row.description) !== key(description) ||
    receiptMetadataLine(description) ||
    value !== base ||
    !price(row.amount) ||
    money(row.amount) !== base ||
    money(v.subtotal) !== base ||
    cents(v.tax) !== cents(tax) ||
    money(v.total) !== total ||
    cents(base) + cents(tax) !== cents(total) ||
    cents(cash) - cents(change) !== cents(total)
  )
    return p;
  return {
    ...p,
    total,
    subtotal: base,
    tax: money(v.tax),
    items: [{ description, amount: value }],
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

function pairedFooter(a: string, b: string) {
  const footer =
    /^sub[ -]?total: +\$?(\d+\.\d\d)\ntax 1: +\$?(\d+\.\d\d)\ntax 2: +\$?0\.00\namount due: +\$?(\d+\.\d\d)$/im.exec(
      a,
    );
  if (
    !footer ||
    [a, b].some((t) => (t.match(/^[a-z]{4,8} due:/gim) ?? []).length !== 1)
  )
    return null;

  const other =
    /^sub[ -]?total: +\$?(\d+\.\d\d)\ntax 1: +\$?(\d+\.\d\d)\ntax 2: +\$?0\.00\n[a-z]{4,8} due: +\$?([\da-z]+\.\d\d)$/gim;
  const matches = [...b.matchAll(other)];
  if (matches.length !== 1) return null;
  const [, base, levy, due] = matches[0];
  return base === footer[1] &&
    levy === footer[2] &&
    due.length === footer[3].length &&
    (due.match(/[a-z]/gi) ?? []).length <= 1 &&
    [...due].every((ch, i) => ch === footer[3][i] || /[a-z]/i.test(ch))
    ? footer
    : null;
}

// When two OCR transcripts contain the same ordered basket, each extended
// price and both tax rows, the backup cannot add evidence about the arithmetic.
export function pairedTaxLadder(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !p.merchantName ||
    !p.billDate ||
    h.currency !== p.currency ||
    [p, h].some(
      (x) =>
        x.currencyWarning ||
        x.disputedSaleDate ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.discount ||
        x.tip ||
        x.serviceCharge ||
        x.rounding,
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    a === b ||
    /(?:^|\s)[−-]\$?\d|\b(?:refund|void|deposit|partial|cancelled|discount|balance due|coupon|change)\b|^(?:total|gratuity|tip) *:? *\$?\d/im.test(
      a + "\n" + b,
    )
  )
    return null;
  const f = pairedFooter(a, b);
  if (
    !f ||
    cents(f[1]) + cents(f[2]) !== cents(f[3]) ||
    [a, b].some((t) => (t.match(/^sub[ -]?total:/gim) ?? []).length !== 1) ||
    [p, h].some((x) => x.total && cents(x.total) !== cents(f[3]))
  )
    return null;
  const first = a.slice(0, f.index).trim().split("\n"),
    second = b.split(/^sub[ -]?total:/im)[0];
  const values = (t: string) =>
    [...t.matchAll(/\b\d+[.,]\d\d\b/g)].map((m) => m[0].replace(",", "."));
  const prices = values(second);
  if (
    prices.length < 3 ||
    prices.length > 80 ||
    prices.join() !== values(first.join("\n")).join()
  )
    return null;
  const lines = first.flatMap((l, i) => {
    const m = /^(.+?) +(\d+\.\d\d)$/.exec(l);
    return m ? [{ i, label: m[1], amount: m[2] }] : [];
  });
  if (
    lines.length !== prices.length ||
    lines.reduce((sum, x) => sum + cents(x.amount), 0) !== cents(f[1])
  )
    return null;
  let witness = key(second.replace(/\b\d+[.,]\d\d\b/g, " "));
  const items: Bill["items"] = [];
  for (const [i, line] of lines.entries()) {
    const rest = first.slice(line.i + 1, lines[i + 1]?.i);
    const count = /^([1-9]\d{0,2})(?: +(.+))?$/.exec(line.label);
    const q = count ? Number(count[1]) : 1;
    const name = count ? (count[2] ?? rest.shift()) : line.label;
    if (
      !name ||
      !/[a-z]/i.test(name) ||
      receiptMetadataLine(name) ||
      rest.length > 3 ||
      rest.some(
        (t) =>
          !/^>? *[a-z][a-z ,&.'-]{0,65}$/i.test(t) || receiptMetadataLine(t),
      ) ||
      !cents(line.amount) ||
      cents(line.amount) % q !== 0
    )
      return null;
    const label = name + (rest.length ? " · " + rest.join(" ") : "");
    const token = q + key(label),
      at = witness.indexOf(token);
    if (at < 0 || label.length > 450 || (i > 0 && at !== 0)) return null;
    witness = witness.slice(at + token.length);
    items.push({
      description: q + " × " + label,
      quantity: q,
      amount: line.amount,
      unitPrice: money(cents(line.amount) / q / 100),
    });
  }
  if (witness) return null;
  return {
    ...p,
    items,
    subtotal: f[1],
    tax: f[2],
    total: f[3],
    deviceItemEvidence: h.receiptText,
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}
