import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { meta } from "./receipt-layout-features";
import { balanced, amount, sum } from "./receipt-checked-layout";
import { money } from "./receipt-balanced-columns";
// Some item tables put the complete description above four numeric columns.
// A zero discount, quantity extension, subtotal and settlement must all agree.
export function separateExtensions(p: Bill, lines: string[]): Bill | null {
  const start = lines.findIndex((s) =>
    /^item price discount [q0]ty subtotal$/i.test(s),
  );
  const end = lines.findIndex((s, i) => i > start && /^subtotal\b/i.test(s));
  if (
    start < 0 ||
    end <= start + 1 ||
    p.tax ||
    p.tip ||
    p.discount ||
    p.rounding ||
    p.serviceCharge
  )
    return null;
  const items: Bill["items"] = [];
  let label: string[] = [];
  for (const line of lines.slice(start + 1, end)) {
    const m = /^(\d+[.,]\d{2})\s+(0[.,]00)\s+([1-9]\d?)\s+(\d+[.,]\d{2})$/.exec(
      line,
    );
    if (!m) {
      if (
        !/\p{L}{2}/u.test(line) ||
        meta.test(line) ||
        /\d[.,]\d{2}/.test(line) ||
        label.length >= 4
      )
        return null;
      label.push(line);
      continue;
    }
    if (!label.length || amount(m[1]) * Number(m[3]) !== amount(m[4]))
      return null;
    items.push({ description: label.join(" "), amount: money(amount(m[4])) });
    label = [];
  }
  const pay = sum(items);
  if (!pay || label.length || items.length < 2) return null;
  const printed = (line: string, title: string) => {
    const match = new RegExp(
      "^" + title + "\\s+(?:RM|[$£€₱])?\\s*(\\d+[.,]\\d{2})$",
      "i",
    ).exec(line);
    return match ? amount(match[1]) : NaN;
  };
  const settlement = lines.slice(end);
  if (printed(settlement[0], "subtotal") !== pay) return null;
  let i = 1;
  if (/^discount\s+-?(?:RM|[$£€₱])?[0O][.,]00$/i.test(settlement[i] ?? "")) i++;
  const cash = printed(settlement[i + 1] ?? "", "cash");
  const change = printed(settlement[i + 2] ?? "", "change");
  if (
    printed(settlement[i] ?? "", "total") !== pay ||
    cash - change !== pay ||
    settlement
      .slice(i + 3)
      .some((line) => /\b(?:total|balance|refund|discount|due)\b/i.test(line))
  )
    return null;
  return balanced(p, items, pay, {});
}

// Some printers stack summary labels and values on alternating baselines.
// Preserve the printed charge name when tax and surcharge are combined.
export function stackedSummary(p: Bill, lines: string[]): Bill | null {
  const moneyLine = /^(?:[$£€₱]|RM)?\s*(\d{1,7})[.,]\s*(\d{2})$/i;
  const subtotalLabel = /^su[b8]\s*total\s*:?$/i;
  const chargeLabel =
    /^(tax(?: and [\p{L} ]{1,28}surcharge)?|sales tax|vat|gst|service charge)\s*:?$/iu;
  const totalLabel = /^(?:grand\s+)?total\s*:?$/i;
  const cents = (s: string) => {
    const m = moneyLine.exec(s.trim());
    return m ? Number(m[1] + m[2]) : 0;
  };
  const start = lines.findIndex((s) => subtotalLabel.test(s));
  if (
    start < 1 ||
    lines.filter((s) => subtotalLabel.test(s)).length !== 1 ||
    lines.filter((s) => totalLabel.test(s)).length !== 1
  )
    return null;
  const subAmount = cents(lines[start + 1] ?? "");
  const charge = chargeLabel.exec(lines[start + 2] ?? "");
  const chargeAmount = cents(lines[start + 3] ?? "");
  const pay = cents(lines[start + 5] ?? "");
  if (
    !subAmount ||
    !chargeAmount ||
    !charge ||
    !totalLabel.test(lines[start + 4] ?? "") ||
    subAmount + chargeAmount !== pay
  )
    return null;
  const known = [subAmount, chargeAmount, pay];
  if (
    (p.total && !known.includes(amount(p.total))) ||
    (p.tax && !known.includes(amount(p.tax))) ||
    p.serviceCharge ||
    p.tip ||
    p.rounding
  )
    return null;
  const items: Bill["items"] = [];
  for (const line of lines.slice(0, start)) {
    const m = /^(.+?)\s+((?:[$£€₱]|RM)?\s*\d{1,7}[.,]\s*\d{2})$/i.exec(line);
    if (!m) {
      if (items.length || cents(line)) return null;
      continue;
    }
    if (meta.test(m[1]) || !/\p{L}{2}/u.test(m[1]) || /\d+[.,]\d\d/.test(m[1]))
      return null;
    items.push({ description: m[1], amount: money(cents(m[2])) });
  }
  if (sum(items) !== subAmount || !items.length) return null;
  const rest = lines.slice(start + 6).join("\n");
  if (/\b(?:balance due|total|surcharge|refund|discount)\b/i.test(rest))
    return null;
  const inferred = { ...p, total: null, tax: null };
  if (/service charge/i.test(charge[1]))
    return balanced(inferred, items, pay, { fee: chargeAmount });
  if (!/surcharge/i.test(charge[1]))
    return balanced(inferred, items, pay, { tax: chargeAmount });
  return balanced(
    inferred,
    [...items, { description: charge[1], amount: money(chargeAmount) }],
    pay,
  );
}

// Prices in parentheses are unit prices. The rightmost charge is already
// extended. On inclusive receipts the items sum to gross before payment.
export function inclusiveExtensions(p: Bill, lines: string[]): Bill | null {
  const summary = lines.findIndex((s) => /^sub[ -]?total\s*:/i.test(s));
  if (
    summary < 2 ||
    p.tax ||
    p.tip ||
    p.discount ||
    p.serviceCharge ||
    p.rounding
  )
    return null;
  const match = lines
    .slice(summary, summary + 4)
    .join("\n")
    .match(
      /^sub[ -]?total:\s*[$£€₱]?\s*(\d+[.,]\d{2})\n(?:GST|VAT|tax):\s*[$£€₱]?\s*(\d+[.,]\d{2})\nTotal:\s*[$£€₱]?\s*(\d+[.,]\d{2})\n(?:card|paid):?\s*[$£€₱]?\s*(\d+[.,]\d{2})$/i,
    );
  if (!match) return null;
  const [net, tax, gross, paid] = match.slice(1).map(amount);
  if (
    net + tax !== gross ||
    gross !== paid ||
    !tax ||
    (p.total && amount(p.total) !== gross)
  )
    return null;
  const items: Bill["items"] = [];
  let extensions = 0;
  for (const line of lines.slice(0, summary)) {
    if (/^order type\s*:/i.test(line)) continue;
    const row = /^(.+?)\s+(\d+[.,]\d{2})$/.exec(line);
    if (!row) {
      if (items.length) return null;
      continue;
    }
    const unit = /^([1-9]\d?)\s*[x×]\s+(.+)\s+\((\d+[.,]\d{2})\)$/i.exec(
      row[1],
    );
    const title = unit?.[2] ?? row[1];
    // A tender can be a food item. An explicit count, unit price and
    // matching extension distinguish the menu label from settlement.
    const metadataLabel = unit
      ? title.replace(
          /\btenders? (?=burgers?\b|sandwich(?:es)?\b)|\bchicken tenders?\b/gi,
          "",
        )
      : title;
    if (
      meta.test(metadataLabel) ||
      (unit && Number(unit[1]) * amount(unit[3]) !== amount(row[2]))
    )
      return null;
    if (!unit && (!/\p{L}{2}/u.test(row[1]) || /\d[.,]\d\d/.test(row[1])))
      return null;
    if (unit) extensions++;
    items.push({
      description: row[1],
      ...(unit
        ? { quantity: Number(unit[1]), unitPrice: money(amount(unit[3])) }
        : {}),
      amount: money(amount(row[2])),
    });
  }
  if (
    !extensions ||
    items.length < 2 ||
    sum(items) !== gross ||
    lines
      .slice(summary + 4)
      .some((s) => /\b(?:total|tip|refund|deposit|change|discount)\b/i.test(s))
  )
    return null;
  return balanced(p, items, gross, {});
}

// Some POS printers follow each charged item with a unit-price explanation.
// Keep the charged line only when the subtotal, tax, total and tender agree.
export function explainedUnitPrices(p: Bill, lines: string[]): Bill | null {
  if (p.discount || p.serviceCharge || p.tip || p.rounding) return null;
  const end = lines.findIndex((line) => /^subtotal\s+\$\s*\d/i.test(line));
  if (end < 4) return null;
  const summary =
    /^subtotal\s+\$\s*(\d+\.\d{2})\n((?:sales\s*(?:&|8|and)\s*use\s+)?tax)(?:\s+\d+(?:\.\d+)?%)?\s+\$\s*(\d+\.\d{2})\ntotal\s+\$\s*(\d+\.\d{2})\n(?:credit card(?: auth)?|card|paid)\s+\$\s*(\d+\.\d{2})$/i.exec(
      lines.slice(end).join("\n"),
    );
  if (!summary) return null;
  const net = amount(summary[1]),
    tax = amount(summary[3]),
    gross = amount(summary[4]);
  if (
    net + tax !== gross ||
    amount(summary[5]) !== gross ||
    (p.total && amount(p.total) !== gross) ||
    (p.tax && amount(p.tax) !== tax)
  )
    return null;
  const items: Bill["items"] = [];
  let start = end;
  while (start >= 2) {
    const basis =
      /^\d+[\d.]*\s*[\p{L}]+\s*\(?@\s*\$\s*\d+\.\d{2}\s*\/\s*(?:\d+\s*)?[\p{L}]+\)?$/u.exec(
        lines[start - 1],
      );
    const product = /^(\d+)\s+(.+?)\s+\$\s*(\d+\.\d{2})$/.exec(
      lines[start - 2],
    );
    if (!basis || !product) break;
    if (!/\p{L}{2}/u.test(product[2]) || meta.test(product[2])) return null;
    items.unshift({
      description:
        product[1] === "1" ? product[2] : product[1] + "x " + product[2],
      amount: money(amount(product[3])),
    });
    start -= 2;
  }
  if (
    items.length < 2 ||
    sum(items) !== net ||
    lines.slice(0, start).some((s) => /\$\s*\d+\.\d{2}/.test(s))
  )
    return null;
  const label = summary[2].replace(/\s*8\s*(?=use\s+tax)/i, "&");
  return balanced(
    p,
    [...items, { description: label, amount: money(tax) }],
    gross,
  );
}

// Fixed-price restaurants can print a single SKU purchased many times.
// Service is applied to net, then tax to net plus service. The two printed
// percentages and final card charge independently check the extended amount.
export function quantityWithPercentCharges(
  p: Bill,
  lines: string[],
): Bill | null {
  if (
    !p.currency ||
    p.currency === "MIXED" ||
    p.discount ||
    p.tip ||
    p.rounding
  )
    return null;
  const at = lines.findIndex((s) => /^(?:subttl|sub[ -]?total)\s+/i.test(s));
  if (at < 1) return null;
  const product =
    /^([1-9]\d{0,2})\s+(.+?)\s+([A-Z]{3})(\d+[.]\d{2})\s+(\d+[.]\d{2})$/.exec(
      lines[at - 1],
    );
  if (
    !product ||
    product[3] !== p.currency ||
    meta.test(product[2]) ||
    lines.slice(0, at - 1).some((l) => /\s\d+\.\d{2}$/.test(l))
  )
    return null;
  const proof =
    /^(?:subttl|sub[ -]?total)\s+(\d+\.\d{2})\n((\d{1,2}(?:\.\d+)?)%\s+(?:svc chg|service charge))\s+(\d+\.\d{2})\n((\d{1,2}(?:\.\d+)?)%\s+(?:gst|vat|tax))\s+(\d+\.\d{2})\ntotal\s+(\d+\.\d{2})\n(?:mc|mastercard|visa|card)\s+(\d+\.\d{2})$/i.exec(
      lines.slice(at, at + 5).join("\n"),
    );
  if (!proof) return null;
  const qty = Number(product[1]),
    unit = amount(product[4]),
    net = amount(proof[1]),
    service = amount(proof[4]),
    tax = amount(proof[7]),
    gross = amount(proof[8]);
  if (
    net !== qty * unit ||
    net !== amount(product[5]) ||
    Math.round((net * Number(proof[3])) / 100) !== service ||
    Math.round(((net + service) * Number(proof[6])) / 100) !== tax ||
    net + service + tax !== gross ||
    gross !== amount(proof[9]) ||
    (p.serviceCharge && amount(p.serviceCharge) !== service) ||
    (p.tax && amount(p.tax) !== tax)
  )
    return null;
  if (
    lines
      .slice(at + 5)
      .some((s) => /\b(?:refund|deposit|total|void|change|tender)\b/i.test(s))
  )
    return null;
  // These charges are explicit bill items. The editor subtotal includes
  // every item so sync can retain the printed names and amounts.
  return balanced(
    { ...p, tax: null, serviceCharge: null },
    [
      {
        description: product[2] + " " + product[3] + product[4],
        amount: money(net),
        unitPrice: money(unit),
        quantity: qty,
      },
      { description: proof[2], amount: money(service) },
      { description: proof[5], amount: money(tax) },
    ],
    gross,
  );
}
