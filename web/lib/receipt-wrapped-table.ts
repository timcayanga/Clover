import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { amount, balanced, sum } from "./receipt-checked-layout";
import { money } from "./receipt-balanced-columns";
import { meta } from "./receipt-layout-features";

// In a narrow item column, a single price can appear midway down a wrapped
// description. The next quantity starts the next item even when the previous
// row already contained a price. The summary independently proves every charge.
export function wrappedQuantityTable(p: Bill, lines: string[]): Bill | null {
  if (p.rounding || p.discount || p.serviceCharge) return null;
  const end = lines.findIndex((s) =>
    /^sub[ -]?total\s*:?\s+\$\d+[.]\d{2}$/i.test(s),
  );
  if (end < 3) return null;
  const hasTip = /^(?:tip|gratuity)\b/i.test(lines[end + 2] ?? "");
  const summary =
    /^sub[ -]?total\s*:?\s+\$(\d+\.\d{2})\n(?:sales )?tax\s*:?\s+\$(\d+\.\d{2})\n(?:(tip|gratuity)\s*:?\s+\$(\d+\.\d{2})\n)?total\s*:?\s+\$(\d+\.\d{2})$/i.exec(
      lines.slice(end, end + (hasTip ? 4 : 3)).join("\n"),
    );
  if (!summary) return null;
  const [net, tax, tip, gross] = [
    summary[1],
    summary[2],
    summary[4] ?? "0.00",
    summary[5],
  ].map(amount);
  if (
    net + tax + tip !== gross ||
    (p.tax && amount(p.tax) !== tax) ||
    (p.tip && amount(p.tip) !== tip)
  )
    return null;
  const prefix = lines.slice(0, end);
  const start = prefix.findIndex(
    (l) =>
      /^(?:[1-9]\d?)(?:\s+[^#:]|$)/.test(l) &&
      !/\b(?:street|st|ave|road|suite|ste|floor|guests|items)\b/i.test(l),
  );
  if (start < 0) return null;
  let name: string[] = [],
    qty = 0,
    cents = 0,
    split = false;
  const items: Bill["items"] = [];
  function finish() {
    if (!qty || !name.length || !cents) return false;
    items.push({
      description: (qty === 1 ? "" : qty + " ") + name.join(" "),
      amount: money(cents),
      quantity: qty,
    });
    return true;
  }
  for (const line of prefix.slice(start)) {
    const head = /^([1-9]\d?)(?:\s+|$)/.exec(line);
    if (head) {
      if (qty && !finish()) return null;
      qty = Number(head[1]);
      name = [];
      cents = 0;
    }
    const content = line.slice(head?.[0].length ?? 0);
    if (!content) continue;
    const priced = /(?:^|\s)\$(\d+[.]\d{2})$/.exec(content);
    const label = (priced ? content.slice(0, priced.index) : content).trim();
    if (
      label &&
      (meta.test(label) ||
        !/[\p{L}]/u.test(label) ||
        /[#$@]|\d+[.,]\d{2}/.test(label))
    )
      return null;
    if (!head && (cents || !label)) split = true;
    if (label) name.push(label);
    if (name.length > 4) return null;
    if (priced) {
      if (cents) return null;
      cents = amount(priced[1]);
    }
  }
  if (!finish() || !split || items.length < 2 || sum(items) !== net)
    return null;
  const footer = lines.slice(end + (summary[3] ? 4 : 3));
  if (
    footer.some((l) =>
      /\b(?:refund|total|discount|deposit|due|change|void)\b/i.test(l),
    )
  )
    return null;
  return balanced({ ...p, tax: null, tip: null }, items, gross, { tax, tip });
}

// A register may print the extended price on the first line of a product
// description and continue the name on subsequent rows. Column headings,
// unit-price arithmetic, and two independent footer amounts bound the table.
export function wrappedExtendedTable(p: Bill, rows: string[]): Bill | null {
  const start = rows.findIndex((row) =>
    /^(?:product|item|description) (?:qty\.?|quantity) (?:unit )?price (?:subtotal|amount|total)$/i.test(
      row,
    ),
  );
  if (start < 0) return null;
  const items: Bill["items"] = [];
  let continuations = 0;
  for (let i = start + 1; i < rows.length; i++) {
    const subtotal = /^(?:amount|subtotal)\s*:?\s+(\d{1,7}\.\d{2})$/i.exec(
      rows[i],
    );
    if (subtotal) {
      const total = /^total\s+\(?([A-Z]{3})\)?\s*:?\s+(\d{1,7}\.\d{2})$/i.exec(
        rows[i + 1] ?? "",
      );
      if (
        !total ||
        total[1] !== p.currency ||
        subtotal[1] !== total[2] ||
        items.length < 2 ||
        sum(items) !== amount(total[2]) ||
        rows
          .slice(i + 2)
          .some((row) =>
            /^(?:(?:grand|net)\s+)?(?:total|refund|balance due)\b.*\d/i.test(
              row,
            ),
          )
      )
        return null;
      return balanced(p, items, amount(total[2]));
    }
    const price = /^(.+?)\s+(\d{1,7}\.\d{2})\s+(\d{1,7}\.\d{2})$/.exec(rows[i]);
    if (price) {
      const count = /^(.+?)\s+(\d{1,3})$/.exec(price[1]);
      const qty = count ? Number(count[2]) : 1,
        name = count ? count[1] : price[1];
      if (
        !qty ||
        !/\p{L}/u.test(name) ||
        meta.test(name) ||
        !amount(price[2]) ||
        qty * amount(price[2]) !== amount(price[3])
      )
        return null;
      items.push({
        description: name,
        quantity: qty,
        unitPrice: price[2],
        amount: price[3],
      });
      continuations = 0;
    } else {
      const previous = items.at(-1);
      if (
        !previous ||
        continuations >= 3 ||
        !/^[\p{L}][\p{L}\p{M} &,'’/()-]{0,60}$/u.test(rows[i]) ||
        meta.test(rows[i])
      )
        return null;
      previous.description += " " + rows[i];
      continuations++;
    }
  }
  return null;
}
