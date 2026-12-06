import type { OpticalTextLine } from "../../shared/device-text-evidence";
import type { ReceiptPreviewResult } from "./split-bill";

const money = (cents: number) => (cents / 100).toFixed(2);
const price = /(?:^|\s)\$?\s*(\d{1,7})\.\s*(\d{2})$/;
const middle = (line: OpticalTextLine) => (line.box[1] + line.box[3]) / 2;
const height = (line: OpticalTextLine) => line.box[3] - line.box[1];

const nearSameRow = (a: OpticalTextLine, b: OpticalTextLine) =>
  Math.abs(middle(a) - middle(b)) < Math.max(height(a), height(b));

// On angled checks the right column can be a whole line above or below
// its label. Preserve the order within each column and verify both sums.
export function readTaxColumns(
  lines: OpticalTextLine[],
  preview: ReceiptPreviewResult,
) {
  if (!lines.length) return null;
  const labels: { line: OpticalTextLine; name: string }[] = [];
  const prices: { line: OpticalTextLine; cents: number }[] = [];
  for (const line of [...lines].sort((a, b) => middle(a) - middle(b))) {
    const text = line.text.trim();
    if (
      /\b(?:refund|discount|void|deposit|gratuity|change|surcharge|credit applied|partial|split tender|balance remaining|service charge|cash back|amount remaining)\b|\(\$?\d+\.\d\d\)|-\$?\d+\.\d\d/i.test(
        text,
      )
    )
      return null;
    const match = price.exec(text);
    if (match) prices.push({ line, cents: Number(match[1] + match[2]) });
    const name = text.slice(0, match?.index).trim().replace(/:$/, "");
    if (name) labels.push({ line, name });
  }
  const compact = (name: string) => name.toLowerCase().replace(/[ -]/g, "");
  const bases = labels.filter((row) => compact(row.name) === "subtotal");
  if (bases.length !== 1) return null;
  const start = labels.indexOf(bases[0]);
  const taxLabel = labels[start + 1];
  const dueFirst =
    /^due$/i.test(labels[start + 2]?.name ?? "") &&
    labels[start + 3] &&
    nearSameRow(labels[start + 2].line, labels[start + 3].line);
  const totalLabel = labels[start + (dueFirst ? 3 : 2)];
  if (
    !taxLabel ||
    !totalLabel ||
    !/^(sales)?tax(es|1)?$/.test(compact(taxLabel.name)) ||
    !/^(grand)?tota[l1](due)?$/.test(compact(totalLabel.name))
  )
    return null;
  if (
    labels.some(
      (row) =>
        row !== totalLabel &&
        /^(grand)?tota[l1](due)?$/.test(compact(row.name)),
    )
  )
    return null;

  const near = (left: OpticalTextLine, right: OpticalTextLine) =>
    left === right ||
    (right.box[0] >= left.box[2] &&
      Math.abs(middle(left) - middle(right)) <=
        2 * Math.max(height(left), height(right)));
  const matchesDue = (due: number, printed: number) =>
    due === printed || money(due).slice(1) === money(printed);
  // A unit price may be attached to the item text. Use the separate
  // rightmost extension when both prices occur on the same row.
  const amounts = prices.filter(({ line }, i) => {
    const right = (other: (typeof prices)[number] | undefined) =>
      other && other.line.box[0] > line.box[2] && nearSameRow(line, other.line);
    return !right(prices[i - 1]) && !right(prices[i + 1]);
  });
  const candidates = amounts.filter(
    (amount, i) =>
      near(bases[0].line, amount.line) &&
      amounts[i + 2] &&
      matchesDue(amount.cents + amounts[i + 1].cents, amounts[i + 2].cents) &&
      near(taxLabel.line, amounts[i + 1].line) &&
      near(totalLabel.line, amounts[i + 2].line),
  );
  if (candidates.length !== 1) return null;
  const index = amounts.indexOf(candidates[0]);
  const subtotal = amounts[index].cents;
  const tax = amounts[index + 1].cents;
  const printed = amounts[index + 2].cents;
  const due = subtotal + tax;
  if (!subtotal || tax > subtotal || !printed) return null;

  if (
    preview.total &&
    ![printed, due].includes(Math.round(Number(preview.total) * 100))
  )
    return null;
  if (amounts.slice(index + 3).some((row) => row.cents && row.cents !== due))
    return null;

  const taxable = /^taxable$/i.test(labels[start - 1]?.name ?? "");
  if (taxable && amounts[index - 1]?.cents !== subtotal) return null;
  const end = taxable ? index - 1 : index;
  let sum = 0;
  let first = end;
  while (first > 0 && sum < subtotal) sum += amounts[--first].cents;
  if (sum !== subtotal || end - first < 2) return null;
  // Keep a complete existing breakdown, including its quantities and modifiers.
  if (
    preview.total === money(due) &&
    preview.subtotal === money(subtotal) &&
    preview.items.reduce(
      (sum, item) => sum + Math.round(Number(item.amount) * 100),
      0,
    ) === subtotal
  )
    return null;
  const summary = {
    subtotal: money(subtotal),
    tax: money(tax),
    total: money(due),
  };
  // Use the summary's vertical offset to align angled price columns.
  // A detached modifier between purchases must not shift every later price.
  const offsets = [bases[0], taxLabel, totalLabel]
    .map((label, i) => middle(label.line) - middle(amounts[index + i].line))
    .sort((a, b) => a - b);
  const offset = offsets[1];
  const fallback = printed !== due ? summary : null;
  const items = [];
  let previous = -1;
  for (let i = first; i < end; i++) {
    const amount = amounts[i];
    let best = -1;
    let distance = Infinity;
    for (let j = previous + 1; j < start; j++) {
      const line = labels[j].line;
      const delta = middle(line) - middle(amount.line);
      if (delta > offset + 3 * height(amount.line)) break;
      if (!near(line, amount.line)) continue;
      const error = line === amount.line ? 0 : Math.abs(delta - offset);
      if (error < distance) {
        best = j;
        distance = error;
      }
    }
    if (best < 0 || distance > height(amount.line)) return fallback;
    previous = best;
    const description = labels[best].name.replace(/^\d{1,2}[. ]+/, "").trim();
    if (items.length >= 150) return null;
    if (
      !/[a-z]/i.test(description) ||
      /\b(?:total|subtotal|tax|cash|paid|balance|tip|visa|server|guests?|table|order|check)\b/i.test(
        description,
      )
    )
      return fallback;
    items.push({ description, amount: money(amount.cents) });
  }
  return { ...summary, items };
}

// When OCR interleaves the price column one row late, the displayed
// "total" can actually be the cash tender or the tax. Only repair that
// specific displacement when the complete printed summary balances.
export function shiftedRegisterSummary(text: string, previous: string | null) {
  if (
    !previous ||
    /\b(?:refund|void|partial|deposit|discount|tip|gratuity|service charge|split tender)\b/i.test(
      text,
    )
  )
    return null;
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter(Boolean);
  if (
    rows.filter((row) => /^sub[ -]?total\b/i.test(row)).length !== 1 ||
    rows.filter((row) => /^(?:(?:grand )?total|amount due)\b/i.test(row))
      .length !== 1
  )
    return null;
  const i = rows.findIndex((row) => /^sub[ -]?total\b/i.test(row));
  const cents = (value: string) => {
    const match = /^\$?\s*(\d{1,7})\s*\.\s*(\d{2})$/.exec(value);
    return match ? Number(match[1] + match[2]) : NaN;
  };
  const labeled = (index: number, label: RegExp) => {
    const row = rows[index] ?? "";
    return label.test(row) ? cents(row.replace(label, "")) : NaN;
  };
  const base = labeled(i, /^sub[ -]?total:?\s+/i);
  const cash = labeled(i + 1, /^total:?\s+/i);
  const change = labeled(i + 2, /^cash:?\s+/i);
  if (
    base > 0 &&
    cents(rows[i - 1]) === base &&
    change > 0 &&
    cash - change === base &&
    previous === money(cash) &&
    /^change:?$/i.test(rows[i + 3])
  ) {
    return { subtotal: money(base), total: money(base) };
  }
  if (
    !/^sub[ -]?total:?$/i.test(rows[i]) ||
    !/^(?:sales )?tax:?$/i.test(rows[i + 2])
  )
    return null;
  const subtotal = cents(rows[i + 1]);
  const tax = labeled(i + 3, /^amount due:?\s+/i);
  const due = cents(rows[i + 4]);
  if (
    subtotal > 0 &&
    tax > 0 &&
    tax < subtotal &&
    subtotal + tax === due &&
    previous === money(tax) &&
    labeled(i - 1, /^amount\s*d(?:ue)?:?\s+/i) === due
  ) {
    return { subtotal: money(subtotal), tax: money(tax), total: money(due) };
  }
  return null;
}

// The two readers sometimes agree on every printed number but disagree on
// row boundaries. Check the two ordered columns independently. Repeated
// purchases must consume separate occurrences of both the name and price.
export function corroboratesTaxTable(
  text: string,
  items: { description: string; amount: string }[],
  subtotal: string,
  tax: string,
  total: string,
  includedFee?: string | null,
) {
  if (
    !items.length ||
    /\b(?:void|refund|unpaid|deposit|discount|change|service charge|partial payment)\b/i.test(
      text,
    )
  )
    return false;
  // Ignore an explicitly empty department, but never discard a paid subtotal.
  // A takeaway amount can serve as the payable only with a matching
  // card tender immediately below it. Keep unrelated tender values disputed.
  const normalized = text
    .replace(
      /^Sub[ /-]?Tt[1l]\s+(\d+\.\d\d)\nTax[ \t]+(?:\d+(?:\.\d+)?%[ \t]+)?(\d+\.\d\d)\n(?:to-go|take out|dine in) +(\d+\.\d\d)\n(?:visa|mastercard|amex) +\3$/im,
      "Subtotal $1\nTax $2\nTotal $3",
    )
    .replace(/^(?:bar|food) subtotal:\s*\$?0\.00[ \t]*$/gim, "");
  const summaries = [
    ...normalized.matchAll(
      /^(?:(?:(?:food|bar) )?sub[ -]?total|subtot|amount(?=\s*:))\b/gim,
    ),
  ];
  if (!summaries.length)
    summaries.push(...normalized.matchAll(/^food(?=\s+\$?\d)/gim));
  if (
    summaries.length !== 1 ||
    (normalized.match(/^(?:grand )?total\b/gim) ?? []).length !== 1
  )
    return false;
  const body = normalized.slice(0, summaries[0].index);
  const footer = normalized.slice(summaries[0].index);
  const values = (s: string) =>
    Array.from(s.matchAll(/(?:^|[\s$])(\d{1,7})\s*\.\s*(\d\d)(?!\d)/g), (m) =>
      Number(m[1] + m[2]),
    );
  const cents = (s: string) => Math.round(Number(s) * 100);
  const printed = values(footer);
  if (
    !/^(?:sales )?tax\b/im.test(footer) ||
    printed.length !== 3 ||
    printed[0] !== cents(subtotal) ||
    printed[1] !== cents(tax) ||
    printed[2] !== cents(total) ||
    printed[0] + printed[1] !== printed[2] ||
    printed[1] > printed[0]
  )
    return false;
  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const rows = body
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter(Boolean);
  let nextRow = 0,
    sum = 0;
  for (const item of items) {
    const name = normalize(item.description);
    const amount = cents(item.amount);
    if (
      name.length < 3 ||
      !/[a-z]/.test(name) ||
      amount < 0 ||
      /^(?:tax|subtotal|total|cash|payment|guest|change|tip)\b/i.test(
        item.description,
      )
    )
      return false;
    const firstUnused = nextRow;
    let found = false;
    while (nextRow < rows.length) {
      const row = rows[nextRow++];
      if (!normalize(row).includes(name)) continue;
      const same = values(row).at(-1) === amount;
      const below = rows[nextRow];
      const above = nextRow - 2 >= firstUnused ? rows[nextRow - 2] : undefined;
      if (same) found = true;
      else if (
        below &&
        /^\$?\d+\.\d{2}$/.test(below) &&
        values(below)[0] === amount
      ) {
        nextRow++;
        found = true;
      } else if (
        above &&
        /^(?:\d+ +)?\$\d+\.\d{2}$/.test(above) &&
        values(above)[0] === amount
      ) {
        found = true;
      }
      if (found) break;
    }
    if (!found) return false;
    sum += amount;
  }
  if (!includedFee || !Number(includedFee))
    return !/\bgratuity\b/i.test(body) && sum === printed[0];
  // The printed subtotal already includes gratuity. Require its own line
  // and a matching rate before separating it from the food subtotal.
  const fees = [
    ...body.matchAll(
      /^(\d{1,2}(?:\.\d+)?)% +gratuity(?: +[a-z]+)* +\$?(\d+\.\d\d)$/gim,
    ),
  ];
  return (
    fees.length === 1 &&
    cents(fees[0][2]) === cents(includedFee) &&
    Math.round((sum * Number(fees[0][1])) / 100) === cents(includedFee) &&
    sum + cents(includedFee) === printed[0]
  );
}

// Guest checks often put each price on its own line. Only accept a complete
// basket followed by a single ordered subtotal, tax, optional gratuity and total.
export function readGuestCheck(text: string) {
  if (
    !/sub[ -]?total/i.test(text) ||
    /\b(?:void|refund|discount|change|deposit|unpaid|partial|suggested|tip|service charge)\b/i.test(
      text,
    )
  )
    return null;
  const rows = text
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter(Boolean);
  const start = rows.findIndex((row) => /^sub[ -]?total\b/i.test(row));
  if (
    start < 1 ||
    rows.filter((row) => /^sub[ -]?total\b/i.test(row)).length !== 1
  )
    return null;
  const footer = rows.slice(start, start + 8).join(" ");
  const match =
    /^sub[ -]?total\s*:?\s*\$?(\d+\.\d\d) (?:sales )?tax\s*:?\s*\$?(\d+\.\d\d) (?:grat(?:uity)?\s+(?:\d{1,2}%?\s+)?\$?(\d+\.\d\d) )?(?:\d{1,2}\/\d{1,2} \d{1,2}:\d\d[ap]m?\s*)?(?:grand )?total\s*:?\s*\$?(\d+\.\d\d)(?= |$)/i.exec(
      footer,
    );
  if (!match) return null;
  const remaining = footer.slice(match[0].length);
  if (
    /\d+\.\d\d|\b(?:total|balance|cash|paid)\b/i.test(remaining) ||
    rows
      .slice(start + 8)
      .some((row) => /\b(?:total|balance|cash|paid)\b/i.test(row)) ||
    rows.slice(0, start).some((row) => /^(?:grand )?total\b/i.test(row))
  )
    return null;
  const cents = (v: string) => Math.round(Number(v) * 100);
  const [, subtotal, tax, gratuity, total] = match;
  if (
    !(cents(subtotal) > 0) ||
    cents(tax) > cents(subtotal) ||
    cents(subtotal) + cents(tax) + cents(gratuity ?? "0") !== cents(total)
  )
    return null;
  const items = [];
  let sum = 0;
  for (let i = start - 1; i >= 0 && sum < cents(subtotal); i--) {
    let row = rows[i];
    if (/^guest\s*\d+$/i.test(row)) continue;
    if (
      !items.length &&
      /^food\s+\$?\d+\.\d\d$/i.test(row) &&
      row.endsWith(subtotal)
    )
      continue;
    if (/^\$?\d+\.\d\d$/.test(row) && i > 0) row = rows[--i] + " " + row;
    const item = /^(?:1\s+)?(.+?)\s+\$?(\d{1,6}\.\d\d)$/.exec(row);
    if (
      !item ||
      !/[a-z]/i.test(item[1]) ||
      /^\d+\s|\b(?:tax|total|subtotal|paid|cash|balance|change|check|server|table|card|visa|payment|guests?)\b/i.test(
        item[1],
      ) ||
      /\d\.\d\d\b/.test(item[1])
    )
      return null;
    items.push({ description: item[1], amount: item[2] });
    sum += cents(item[2]);
  }
  if (sum !== cents(subtotal)) return null;
  return {
    subtotal,
    tax,
    serviceCharge: gratuity ?? null,
    total,
    items: items.reverse(),
  };
}

// Some registers print tax-inclusive extensions alongside tax-exclusive
// unit prices. Keep the unit basis only when both columns and tax balance.
export function readInclusiveExtensions(text: string) {
  if (
    !/item +price +qty +value/i.test(text) ||
    /\b(?:discount|refund|void|gratuity|tip|service charge)\b/i.test(text)
  )
    return null;
  const lines = text
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter(Boolean);
  const start = lines.findIndex((row) =>
    /^item +price +qty +value$/i.test(row),
  );
  const end = lines.findIndex((row) => /^items? count\s*:/i.test(row));
  if (start < 0 || end <= start + 1) return null;
  const count = /^items? count:\s*(\d+)$/i.exec(lines[end]);
  const footer =
    /^subtotal: ?\$?(\d+\.\d\d) (?:[A-Z]{2} |sales )?tax (\d+(?:\.\d+)?)%: ?\$?(\d+\.\d\d) total:? ?\$?(\d+\.\d\d)(?: |$)/i.exec(
      lines.slice(end + 1).join(" "),
    );
  if (!count || !footer) return null;
  const [, subtotal, rate, tax, total] = footer;
  const cents = (s: string) => Math.round(Number(s) * 100);
  let base = 0,
    charged = 0,
    units = 0;
  const items = [];
  for (const row of lines.slice(start + 1, end)) {
    const match =
      /^(.+?) +\$?(\d+\.\d\d) +[x×] *(\d{1,3}) +\$?(\d+\.\d\d)$/i.exec(row);
    if (!match) return null;
    const [, description, unitPrice, qty, extension] = match;
    const quantity = Number(qty),
      amount = cents(unitPrice) * quantity;
    if (
      !quantity ||
      !amount ||
      !/[a-z]/i.test(description) ||
      Math.abs(
        amount + Math.round((amount * Number(rate)) / 100) - cents(extension),
      ) > 1
    )
      return null;
    base += amount;
    charged += cents(extension);
    units += quantity;
    items.push({ description, unitPrice, quantity, amount: money(amount) });
  }
  if (
    units !== Number(count[1]) ||
    base !== cents(subtotal) ||
    charged !== cents(total) ||
    base + cents(tax) !== charged ||
    Math.round((base * Number(rate)) / 100) !== cents(tax)
  )
    return null;
  return { subtotal, tax, total, items };
}

// A seat total belongs to one diner. Require each seat, the combined
// receipt and the final balance to agree before suggesting the whole bill.
export function readSeatTotals(text: string) {
  if (
    !/^seat +\d+ *$/im.test(text) ||
    /\b(?:refund|void|discount|deposit|partial|paid|service charge)\b/i.test(
      text,
    )
  )
    return null;
  const sections = text.split(/^seat +(\d+) *$/im);
  if (sections.length < 5 || !/^guests?:? +(\d+) *$/im.test(sections[0]))
    return null;
  const guests = Number(/^guests?:? +(\d+) *$/im.exec(sections[0])?.[1]);
  if (guests !== (sections.length - 1) / 2) return null;
  const cents = (s: string) => Math.round(Number(s) * 100);
  const items = [];
  let base = 0,
    taxes = 0;
  const summary =
    /^sub[ -]?total:? +\$?(\d+\.\d\d)\ntax:? +\$?(\d+\.\d\d)\nt[oc]tal:? +\$?(\d+\.\d\d)$/im;
  for (let i = 1; i < sections.length; i += 2) {
    if (Number(sections[i]) !== (i + 1) / 2) return null;
    const section = sections[i + 1].trim();
    const match = summary.exec(section);
    if (!match) return null;
    let sum = 0;
    for (const row of section.slice(0, match.index).split("\n")) {
      if (!row.trim() || /^[* =-]+$/.test(row.trim())) continue;
      const item = /^(.+?) +\$?(\d+\.\d\d)$/.exec(row.trim());
      if (
        !item ||
        !/[a-z]/i.test(item[1]) ||
        /\b(?:tax|total|cash|change|tip|payment)\b/i.test(item[1])
      )
        return null;
      sum += cents(item[2]);
      items.push({ description: item[1], amount: item[2] });
    }
    if (
      !sum ||
      sum !== cents(match[1]) ||
      sum + cents(match[2]) !== cents(match[3])
    )
      return null;
    base += sum;
    taxes += cents(match[2]);
    const rest = section.slice(match.index + match[0].length).trim();
    if (i + 2 < sections.length) {
      if (rest) return null;
      continue;
    }
    const combined = summary.exec(rest);
    if (
      !combined ||
      combined.index !== 0 ||
      cents(combined[1]) !== base ||
      cents(combined[2]) !== taxes ||
      cents(combined[3]) !== base + taxes
    )
      return null;
    const balance = /^balance due:? +\$?(\d+\.\d\d)(?:\n|$)/i.exec(
      rest.slice(combined[0].length).trim(),
    );
    if (!balance || cents(balance[1]) !== base + taxes) return null;
  }
  return {
    items,
    subtotal: money(base),
    tax: money(taxes),
    total: money(base + taxes),
  };
}

// Some cash registers omit the leading zero on cents and abbreviate the
// footer. Verify every priced row in order, including repeated purchases.
export function corroboratesCashFooter(
  text: string,
  items: readonly { description: string; amount: string | null }[],
  subtotal: string,
  tax: string,
  total: string,
) {
  if (
    items.length < 2 ||
    /\b(?:void|refund|discount|deposit|tip|change due|balance|subtotal|service charge)\b/i.test(
      text,
    )
  )
    return false;
  const rows = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const start = rows.findIndex((s) =>
    /^(?:tax|txtl|totl|total|cash|chng|change)\b/i.test(s),
  );
  if (start < 0) return false;
  const footer = rows.slice(start, start + 4);
  const cents = (v: string) => Math.round(Number(v) * 100);
  const labels = [
    /^(?:tax|txtl)$/,
    /^(?:totl|total)$/,
    /^cash$/,
    /^(?:chng|change)$/,
  ];
  const amounts = footer.map((s, i) => {
    const m = /^(\w+):? +\$?(\d{0,7}\.\d\d)$/.exec(s);
    return m && labels[i].test(m[1].toLowerCase()) ? cents(m[2]) : -1;
  });
  const [fee, due, paid, change] = amounts;
  if (
    fee <= 0 ||
    fee !== cents(tax) ||
    due !== cents(total) ||
    cents(subtotal) + fee !== due ||
    change < 0 ||
    paid - change !== due
  )
    return false;
  if (
    rows
      .slice(start + 4)
      .some((s) =>
        /(?:^|\s)\$?\d*\.\d\d\b|^(?:tax|txtl|totl|total|cash|chng|change)\b/i.test(s),
      )
  )
    return false;
  const priced = rows
    .slice(0, start)
    .map((s) => /^(.+?) +\$?(\d{0,7}\.\d\d)$/.exec(s))
    .filter(Boolean);
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  return (
    priced.length === items.length &&
    items.reduce((sum, i) => sum + cents(i.amount ?? ""), 0) ===
      cents(subtotal) &&
    items.every((item, i) => {
      const row = priced[i];
      return (
        !!row &&
        !!item.amount &&
        cents(item.amount) > 0 &&
        cents(row[2]) === cents(item.amount) &&
        key(item.description).length >= 3 &&
        [row[1], row[1].replace(/^T?\d+ +/i, "")].some(
          (label) => key(label) === key(item.description),
        )
      );
    })
  );
}
