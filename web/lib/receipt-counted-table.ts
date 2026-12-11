import { suggestedUSPurchaseDate } from "./receipt-date-evidence";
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

// A register can identify each row by UPC rather than printing a quantity.
// Check the footer count, basket, tax and every tender against change. Keep
// repeated purchases as distinct rows, even when their labels and UPCs match.
export function upcRegister(p: Bill, lines: string[]): Bill | null {
  if (
    p.currency !== "USD" ||
    p.tip ||
    p.discount ||
    p.serviceCharge ||
    p.rounding
  )
    return null;
  const register = lines.findIndex((s) => /\bST#\s*\d+.*\bTR#\s*\d+/i.test(s));
  const subtotalRow = lines.findIndex((s) =>
    /^subtotal\s+\d+\.\d{2}$/i.test(s),
  );
  const totalRow = lines.findIndex((s) => /^total\s+\d+\.\d{2}$/i.test(s));
  const end = subtotalRow >= 0 ? subtotalRow : totalRow;
  if (totalRow < 1 || end < 1) return null;
  const product =
    /^(.+?)\s+(\d{8,14})[A-Z]?\s+(?:[A-Z]\s+)?(\d+[.,]\d{2})(?:\s+[A-Z0])?$/i;
  let start = register + 1;
  if (register < 0) {
    start = end;
    while (start > 0 && product.test(lines[start - 1])) start--;
    if (lines.slice(0, start).some((s) => /\s\d+[.,]\d{2}(?:\s|$)/.test(s)))
      return null;
  }
  if (end <= start || end - start > 100) return null;
  const goods: Bill["items"] = [];
  for (const line of lines.slice(start, end)) {
    const item = product.exec(line);
    if (
      !item ||
      !/\p{L}{2}/u.test(item[1]) ||
      (meta.test(item[1]) && !/^(?:utility bill|payment fee)$/i.test(item[1]))
    )
      return null;
    goods.push({ description: item[1], amount: money(amount(item[3])) });
  }
  const net = sum(goods);
  if (
    subtotalRow >= 0 &&
    amount(lines[subtotalRow].split(/\s+/).at(-1) ?? "") !== net
  )
    return null;
  let i = subtotalRow >= 0 ? subtotalRow + 1 : totalRow,
    tax = 0;
  const taxRow = /^(tax\s+\d+)\s+\d+(?:\.\d+)?\s*%\s+(\d+\.\d{2})$/i.exec(
    lines[i] ?? "",
  );
  if (taxRow) {
    tax = amount(taxRow[2]);
    i++;
  }
  if (p.tax && amount(p.tax) !== tax) return null;
  if (
    i !== totalRow ||
    amount(lines[i++].split(/\s+/).at(-1) ?? "") !== net + tax
  )
    return null;
  let paid = 0;
  while (i < lines.length) {
    const tender =
      /^(?:shopping card|cash|debit|credit|visa|mastercard|amex) tend\s+(\d+\.\d{2})$/i.exec(
        lines[i],
      );
    if (!tender) break;
    paid += amount(tender[1]);
    i++;
  }
  const change = /^change due\s+(\d+\.\d{2})$/i.exec(lines[i++] ?? "");
  if (!change || paid - amount(change[1]) !== net + tax) return null;
  const remainder = lines.slice(i);
  const counts = remainder.filter((s) => /^#\s*ite[mn]s sold\s+\d+$/i.test(s));
  if (
    counts.length !== 1 ||
    Number(counts[0].match(/\d+$/)?.[0]) !== goods.length ||
    remainder.some(
      (s) =>
        /^(?:subtotal|total|balance due|change due)\s+\d+[.,]\d{2}/i.test(s) &&
        !(
          /^total /i.test(s) &&
          amount(s.split(/\s+/).at(-1) ?? "") === net + tax
        ),
    )
  )
    return null;
  return balanced(p, goods, net + tax, { tax });
}

// Multiple identical, separately printed SKU rows provide a spelling witness
// within one capture. Use this route only for a reconciled single-product till.
export function repeatedSkuSale(p: Bill, rows: string[]) {
  const item = p.items[0];
  if (
    !item ||
    p.items.length < 3 ||
    p.items.length > 100 ||
    !p.requiresReview ||
    !p.itemAmountsNeedReview ||
    p.disputedSaleDate ||
    !p.merchantName ||
    !p.billDate ||
    p.currency !== "USD" ||
    !p.total ||
    p.reviewOnlyItems?.length ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.items.some(
      (i) =>
        i.participantIds?.length ||
        i.complimentary ||
        (i.quantity && i.quantity !== 1) ||
        i.description !== item.description ||
        i.amount !== item.amount,
    )
  )
    return false;
  const match = /^(.+\p{L}.*?)\s+(\d{8,14})$/u.exec(item.description);
  if (!match || !rows.includes(p.merchantName)) return false;
  const stamps = rows.filter((row) =>
    /^\d{2}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/.test(row),
  );
  if (
    stamps.length !== 2 ||
    stamps[0] !== stamps[1] ||
    suggestedUSPurchaseDate(rows.join("\n"), true) !== p.billDate
  )
    return false;
  const start = rows.findIndex((row) => /^ST#\s*\d+.*\bTR#\s*\d+/i.test(row));
  if (start < 0) return false;
  const basket = rows.slice(start + 1, start + 1 + p.items.length);
  const next = rows.slice(start + 1 + p.items.length);
  const sameProduct = (row: string) =>
    row.replace(/ [A-Z0-9]$/, "") === item.description + " " + item.amount;
  if (
    basket.length !== p.items.length ||
    !basket.every(sameProduct) ||
    !next[0]?.startsWith("SUBTOTAL ") ||
    !next[1]?.startsWith("TAX ") ||
    !next[2]?.startsWith("TOTAL ") ||
    !next[3]?.endsWith(" TEND " + p.total) ||
    !next.includes("CHANGE DUE 0.00") ||
    !next.includes("# ITEMS SOLD " + p.items.length)
  )
    return false;
  const rate = /^TAX \d+ (\d+(?:\.\d+)?) % (\d+\.\d{2})$/i.exec(next[1]);
  if (
    !rate ||
    Math.round((amount(p.subtotal ?? "") * Number(rate[1])) / 100) !==
      amount(rate[2])
  )
    return false;
  // Payment reference and survey text may separate the tender and change.
  // Preserve all other receipt rows for the ordinary count and money checks.
  const change = next.indexOf("CHANGE DUE 0.00");
  if (
    next
      .slice(4, change)
      .some((line) =>
        /\b(?:discount|subtotal|total|tend|change|refund|void|deposit|rounding)\b/i.test(
          line,
        ),
      )
  )
    return false;
  const checked = upcRegister(p, [
    ...rows.slice(0, start + 1),
    ...basket,
    ...next.slice(0, 4),
    ...next.slice(change),
  ]);
  return (
    checked?.total === p.total &&
    checked.tax === p.tax &&
    checked.subtotal === p.subtotal &&
    checked.items.length === p.items.length
  );
}

// Some tills append the tax class to each price and print a separate levy
// for each class. Derive the class-to-rate association from the cents on
// the receipt, including the marked-down price actually charged.
export function classPricedRegister(p: Bill, lines: string[]): Bill | null {
  if (
    p.currency !== "USD" ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding
  )
    return null;
  const start = lines.findIndex((line) =>
    /^ST#\s*\d+.*\bTR#\s*\d+/i.test(line),
  );
  const end = lines.findIndex((line) => /^SUBTOTAL\s*\d+[.]\d{2}$/i.test(line));
  if (start < 0 || end <= start + 1 || end - start > 120) return null;
  const goods: Bill["items"] = [];
  const bases = new Map<string, number>();
  for (const line of lines.slice(start + 1, end)) {
    const former = /^REDUCED TO CLEAR WAS (\d+\.\d{2})$/i.exec(line);
    if (
      former &&
      goods.length &&
      amount(former[1]) > amount(goods.at(-1)!.amount!)
    )
      continue;
    const row =
      /^(.+?)\s+([\dO]{8,14})\s+[A-Z]?\s*(\d+\.\d{2})\s+([A-Z])$/i.exec(line);
    if (
      !row ||
      /O.*O/i.test(row[2]) ||
      !/\p{L}{2}/u.test(row[1]) ||
      meta.test(row[1])
    )
      return null;
    goods.push({ description: row[1], amount: row[3] });
    bases.set(row[4], (bases.get(row[4]) ?? 0) + amount(row[3]));
  }
  const subtotal = sum(goods);
  if (subtotal !== amount(lines[end].replace(/^SUBTOTAL\s*/i, ""))) return null;
  const levies: Bill["items"] = [];
  const seen = new Set<string>();
  for (let i = end + 1; i < lines.length; i++) {
    // Register noise between the percent and amount is allowed only if it
    // has no decimal point. Each amount must match one unique printed class.
    const levy =
      /^TAX\s+(\d+)\s+(\d+(?:\.\d+)?)\s*%(?:\d{1,4})?\s+(\d+\.\d{2})[oO]?$/i.exec(
        lines[i],
      );
    if (!levy) break;
    const rate = Number(levy[2]);
    const matching = [...bases].filter(
      ([, base]) => Math.round((base * rate) / 100) === amount(levy[3]),
    );
    if (
      rate <= 0 ||
      rate >= 100 ||
      matching.length !== 1 ||
      seen.has(matching[0][0]) ||
      levies.some((item) => item.description.startsWith("Tax " + levy[1] + " "))
    )
      return null;
    seen.add(matching[0][0]);
    levies.push({
      description: "Tax " + levy[1] + " (" + rate + "%)",
      amount: levy[3],
    });
  }
  if (levies.length < 2 || seen.size !== bases.size) return null;
  const tax = sum(levies),
    payable = subtotal + tax,
    i = end + levies.length + 1;
  const printed = /^TOTAL[.o]*\s+(\d+\.\d{2})$/i.exec(lines[i] ?? "");
  const paid =
    /^(?:debit|credit|cash|visa|mastercard) tend (\d+\.\d{2})$/i.exec(
      lines[i + 1] ?? "",
    );
  const counts = lines
    .slice(i + 3)
    .filter((row) => /^#\s*items sold\b/i.test(row));
  if (
    !printed ||
    amount(printed[1]) !== payable ||
    !paid ||
    amount(paid[1]) !== payable ||
    !/^change due 0\.00$/i.test(lines[i + 2] ?? "") ||
    counts.length !== 1 ||
    Number(/^#\s*items sold\s+(\d+)\b/i.exec(counts[0])?.[1]) !==
      goods.length ||
    (p.tax && amount(p.tax) !== tax)
  )
    return null;
  if (p.subtotal && amount(p.subtotal) !== subtotal && p.checkedLayout)
    return null;
  const bill = balanced({ ...p, tax: null }, [...goods, ...levies], payable);
  return bill && { ...bill, subtotal: money(subtotal), tax: money(tax) };
}
