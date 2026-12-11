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
