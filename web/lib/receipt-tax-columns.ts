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
) {
  if (
    !items.length ||
    /\b(?:void|refund|unpaid|deposit|discount|change|gratuity|service charge|partial payment)\b/i.test(
      text,
    )
  )
    return false;
  // Ignore an explicitly empty department, but never discard a paid subtotal.
  const normalized = text.replace(
    /^(?:bar|food) subtotal:\s*\$?0\.00[ \t]*$/gim,
    "",
  );
  const summaries = [
    ...normalized.matchAll(
      /^(?:(?:(?:food|bar) )?sub[ -]?total|subtot|amount(?=\s*:))\b/gim,
    ),
  ];
  if (
    summaries.length !== 1 ||
    (text.match(/^(?:grand )?total\b/gim) ?? []).length !== 1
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
        /^\d+ +\$\d+\.\d{2}$/.test(above) &&
        values(above)[0] === amount
      ) {
        found = true;
      }
      if (found) break;
    }
    if (!found) return false;
    sum += amount;
  }
  return sum === printed[0];
}
