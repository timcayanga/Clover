import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { amount, balanced, sum } from "./receipt-checked-layout";
import { meta } from "./receipt-layout-features";
import { money } from "./receipt-balanced-columns";

const price = /^(.+?)\s+[$€£₱]?\s*(\d{1,7}[.,]\d{2})$/;
const continuation = /^[\p{L}][\p{L}\p{M} ’'-]{0,35}$/u;

// Start at the independently printed count and walk back through exactly that
// many products. This keeps table numbers and suggested tips outside the bill.
export function countedRestaurantTable(p: Bill, lines: string[]): Bill | null {
  const end = lines.findIndex((s) => /^\d{1,2}\s+items?$/i.test(s));
  if (end < 1 || p.discount || p.tip || p.rounding || p.serviceCharge)
    return null;
  const count = parseInt(lines[end], 10);
  if (!count || count > 50) return null;
  const tail = lines.slice(end + 1);
  const sub = price.exec(tail[0] ?? "");
  if (!sub || sub[1].replace(/[- :]/g, "").toLowerCase() !== "subtotal")
    return null;
  const goods: Bill["items"] = [];
  let index = end - 1;
  while (goods.length < count && index >= 0) {
    let label = "";
    if (continuation.test(lines[index]) && !meta.test(lines[index]))
      label = " " + lines[index--];
    const row = price.exec(lines[index--] ?? "");
    if (
      !row ||
      !/\p{L}{2}/u.test(row[1]) ||
      meta.test(row[1].replace(/\b(?:street|road|avenue)\b/gi, "")) ||
      /^\d+\s+.+\b(?:street|road|avenue)\b/i.test(row[1]) ||
      /[$€£₱]|\d[.,]\d{2}/.test(row[1])
    )
      return null;
    goods.unshift({
      description: row[1] + label,
      amount: money(amount(row[2])),
    });
  }
  const net = amount(sub[2]);
  if (
    goods.length !== count ||
    sum(goods) !== net ||
    lines.slice(0, index + 1).some((line) => price.test(line))
  )
    return null;
  const charges: Bill["items"] = [];
  let tax = 0;
  let j = 1;
  for (; j < tail.length; j++) {
    const row = price.exec(tail[j]);
    if (
      !row ||
      !/^(?:(?:sales|local|state) tax|tax|(?:labor|service) surcharge|service charge)$/i.test(
        row[1],
      )
    )
      break;
    if (
      charges.some((c) => c.description.toLowerCase() === row[1].toLowerCase())
    )
      return null;
    if (/tax$/i.test(row[1])) tax += amount(row[2]);
    charges.push({ description: row[1], amount: money(amount(row[2])) });
  }
  const total = price.exec(tail[j] ?? ""),
    due = price.exec(tail[j + 1] ?? "");
  if (
    !total ||
    !/^total:?$/i.test(total[1]) ||
    !due ||
    !/^balance due:?$/i.test(due[1])
  )
    return null;
  const gross = amount(total[2]);
  if (
    gross !== amount(due[2]) ||
    net + sum(charges) !== gross ||
    (p.tax && amount(p.tax) !== tax)
  )
    return null;
  if (
    tail
      .slice(j + 2)
      .some((s) =>
        /\b(?:refund|void|total|balance due|paid|tender|discount|deposit)\b/i.test(
          s,
        ),
      )
  )
    return null;
  // These charges are explicit bill items. The editor subtotal includes
  // every item so sync can retain the printed names and amounts.
  return balanced({ ...p, tax: null }, [...goods, ...charges], gross);
}

// Some UK tills print a counted subtotal and percentage service before the
// amount due, followed by a VAT analysis of the same goods. The VAT analysis
// is included in those prices and is a second check on the subtotal.
export function countedServiceTable(p: Bill, lines: string[]): Bill | null {
  if (p.currency !== "GBP" || p.rounding || p.discount || p.tip) return null;
  const end = lines.findIndex((l) => /^\d+ items?\(s\)\s+£/i.test(l));
  if (end < 2) return null;
  const summary = /^(\d{1,3}) items?\(s\)\s+£\s*(\d+\.\d{2})$/i.exec(
    lines[end],
  );
  const fee =
    /^((?:opt|optional)\s+(?:sc|svc ch|service charge):?\s*@?\s*(\d{1,2}(?:\.\d{1,2})?)%)\s+£\s*(\d+\.\d{2})$/i.exec(
      lines[end + 1] ?? "",
    );
  const due = /^amount due\s+[£EC]\s*(\d+\.\d{2})$/i.exec(lines[end + 2] ?? "");
  if (
    !summary ||
    !fee ||
    !due ||
    !/^rate net tax\b/i.test(lines[end + 3] ?? "")
  )
    return null;
  const net = amount(summary[2]),
    charge = amount(fee[3]),
    gross = amount(due[1]);
  if (
    net + charge !== gross ||
    Math.round((net * Number(fee[2])) / 100) !== charge ||
    (p.serviceCharge && amount(p.serviceCharge) !== charge)
  )
    return null;
  const vatBreakdown = lines.slice(end + 4).some((l) => {
    const m = /^£(\d+\.\d{2})\s+£(\d+\.\d{2})\s+£(\d+\.\d{2})$/.exec(l);
    return !!m && amount(m[1]) + amount(m[2]) === net && amount(m[3]) === net;
  });
  if (!vatBreakdown) return null;
  if (
    p.tax &&
    !lines.slice(end + 4).some((l) => {
      const id = /^VAT No\.?\s+(?:\d+\s+)+(\d+)$/i.exec(l);
      return (
        !!id && Number(id[1]) === Number(p.tax) && Number(p.tax) > gross / 100
      );
    })
  )
    return null;
  const items: Bill["items"] = [];
  let count = 0;
  for (let i = end - 1; i >= 0; i--) {
    const r = /^(.+?)\s+[£EC]\s*(\d+\.\d{2})$/.exec(lines[i]);
    if (!r) {
      if (lines.slice(0, i + 1).some((s) => /\s+[£EC]\s*\d+\.\d{2}$/i.test(s)))
        return null;
      break;
    }
    if (meta.test(r[1])) return null;
    const quantity = /^(\d+)\s+(.+)$/.exec(r[1]),
      q = quantity ? Number(quantity[1]) : 1;
    if (!q || q > 99) return null;
    const label = quantity?.[2] ?? r[1],
      unit = /\s+@(\d+\.\d{2})$/.exec(label);
    if (unit && q * amount(unit[1]) !== amount(r[2])) return null;
    count += q;
    items.unshift({
      description: label,
      amount: money(amount(r[2])),
      ...(quantity ? { quantity: q } : {}),
      ...(unit ? { unitPrice: money(amount(unit[1])) } : {}),
    });
  }
  if (count !== Number(summary[1]) || sum(items) !== net || items.length < 2)
    return null;
  if (
    lines.some((l) =>
      /\b(?:refund|discount|void|deposit|rounding)\b|[-−]\s*£\d/.test(
        l.toLowerCase(),
      ),
    )
  )
    return null;
  // These charges are explicit bill items. The editor subtotal includes
  // every item so sync can retain the printed names and amounts.
  return balanced(
    { ...p, tax: null, serviceCharge: null },
    [...items, { description: fee[1], amount: money(charge) }],
    gross,
  );
}

// On thermal print the dollar sign is often recognized as S. Interpret it
// only in the price column of a counted cash sale with matching change.
export function countedCashTable(p: Bill, lines: string[]): Bill | null {
  if (
    p.currency !== "USD" ||
    p.tax ||
    p.discount ||
    p.tip ||
    p.rounding ||
    p.serviceCharge
  )
    return null;
  const end = lines.findIndex((s) => /^ite[mn]s\s+\d{1,2}(?:\.00)?$/i.test(s));
  if (end < 1) return null;
  const count = Number(lines[end].split(/\s+/).at(-1));
  if (!count || count > end || count > 80) return null;
  const receipt = lines.join("\n");
  const summary =
    /^total\s+[$S]\s*(\d+\.\d{2})\ncash\s+[$S]\s*(\d+\.\d{2})\nchange\s+[$S]\s*(\d+\.\d{2})$/im.exec(
      lines.slice(end + 1, end + 4).join("\n"),
    );
  if (
    !summary ||
    !/\b[A-Z]{2}\s+\d{5}(?:-\d{4})?\b/.test(receipt) ||
    /\b(?:void|refund|discount|deposit|return|coupon)\b/i.test(receipt)
  )
    return null;
  const pay = amount(summary[1]);
  if (
    amount(summary[2]) - amount(summary[3]) !== pay ||
    lines
      .slice(end + 4)
      .some((s) => /\b(?:change|cash|total|balance)\b/i.test(s))
  )
    return null;
  const items: Bill["items"] = [];
  for (const row of lines.slice(end - count, end)) {
    const m = /^(.+?)\s+[$S]\s*(\d+\.\d{2})$/i.exec(row);
    if (!m || meta.test(m[1]) || !/\p{L}{2}/u.test(m[1])) return null;
    items.push({ description: m[1], amount: money(amount(m[2])) });
  }
  if (lines.slice(0, end - count).some((s) => /\s[$S]\s*\d+\.\d{2}$/i.test(s)))
    return null;
  return balanced(p, items, pay);
}

// Many card registers print the item count after payment. The tax row
// repeats its taxable base, so a tax class at the end of each product can
// be distinguished from the description without consulting a SKU list.
export function countedTaxClassTable(p: Bill, lines: string[]): Bill | null {
  if (
    p.currency !== "USD" ||
    p.discount ||
    p.rounding ||
    p.tip ||
    p.serviceCharge
  )
    return null;
  const end = lines.findIndex((s) => /^subtotal\s+\d+\.\d{2}$/i.test(s));
  if (end < 1) return null;
  const summary =
    /^subtotal\s+(\d+\.\d{2})\n(\d+\.\d{2})\s+(tax (\d{1,2}(?:\.\d+)?)%)\s+(\d+\.\d{2})\ntotal\s+(\d+\.\d{2})\n(?:credit|debit) card\s+(\d+\.\d{2})\n(?:0\.00\n)?item count (\d{1,3})$/i.exec(
      lines.slice(end, end + (lines[end + 4] === "0.00" ? 6 : 5)).join("\n"),
    );
  if (!summary) return null;
  const net = amount(summary[1]),
    tax = amount(summary[5]),
    total = amount(summary[6]),
    count = Number(summary[8]);
  if (
    count <= 0 ||
    count > end ||
    count > 80 ||
    amount(summary[2]) !== net ||
    Math.round((net * Number(summary[4])) / 100) !== tax ||
    net + tax !== total ||
    amount(summary[7]) !== total ||
    (p.tax && amount(p.tax) !== tax)
  )
    return null;
  const goods: Bill["items"] = [];
  for (const line of lines.slice(end - count, end)) {
    const row = /^(.+?)\s+(\d+\.\d{2})\s+(?:TC|T1|TAXABLE)$/i.exec(line);
    if (!row || !/\p{L}{2}/u.test(row[1]) || meta.test(row[1])) return null;
    goods.push({ description: row[1], amount: money(amount(row[2])) });
  }
  if (
    sum(goods) !== net ||
    lines.slice(0, end - count).some((l) => /\s\d+\.\d{2}(?:\s|$)/.test(l))
  )
    return null;
  if (
    lines
      .slice(end + 5)
      .some((l) =>
        /^\s*(?:total|balance due|cash|refund|void)\b.*\d+[.,]\d{2}/i.test(l),
      )
  )
    return null;
  return balanced(
    { ...p, tax: null },
    [...goods, { description: summary[3], amount: money(tax) }],
    total,
  );
}
