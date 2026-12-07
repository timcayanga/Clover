import type { ReceiptPreviewResult } from "./split-bill";

// Avoid a paid read when a simple two-column receipt has an independent
// tender, an exact printed payable and every purchased row in order.
// This only changes routing. Existing review requirements remain in force.
export function matchesPrintedCashTable(text: string, p: ReceiptPreviewResult) {
  if (!p.total || !p.billDate || !p.items.length || p.tax || p.discount || p.tip || p.rounding) return false;
  const rows = text
    .split(/\r?\n/)
    .map((x) => x.trim().replace(/\s+/g, " "))
    .filter(Boolean);
  const header = rows.findIndex((x) => /^(item|description|product) amount$/i.test(x));
  if (header < 0 || rows.slice(0, header).some((x) => /\d\.\d\d\b/.test(x))) return false;
  let i = header + 1,
    cents = 0;
  for (const item of p.items) {
    if (
      !item.amount ||
      !/^\d+\.\d\d$/.test(item.amount) ||
      rows[i++]?.toLowerCase() !== (item.description + " " + item.amount).toLowerCase()
    )
      return false;
    cents += Math.round(Number(item.amount) * 100);
  }
  if (/^subtotal /i.test(rows[i] ?? "") && rows[i++].toLowerCase() !== "subtotal " + (cents / 100).toFixed(2))
    return false;
  if (p.serviceCharge) {
    if (rows[i++]?.toLowerCase() !== "service charge " + p.serviceCharge) return false;
    cents += Math.round(Number(p.serviceCharge) * 100);
  }
  return (
    cents === Math.round(Number(p.total) * 100) &&
    rows.length === i + 2 &&
    rows[i].toUpperCase() === "TOTAL " + p.currency + " " + p.total &&
    rows[i + 1].toUpperCase() === "CASH " + p.total
  );
}

// Whole-rupiah tills may use both separators on the same slip. Require an
// exact cash-minus-change witness and all item prices, including free rows.
export function readGroupedCashTable(text: string, netPrices = false) {
  const rows = text
    .split(/\r?\n/)
    .map((x) => x.trim().replace(/([.,])\s+(?=\d{3}\b)/g, "$1"))
    .filter(Boolean);
  const money = (s: string) =>
    /^(?:0|\d{1,3}(?:[.,]\d{3})+)$/.test(s) ? Number(s.replace(/[.,]/g, "")) : NaN;
  const label = /^(grand\s*total|total|tl|cash|change[d]?|cg|sub\s*total)\s*[:·]?\s*(?:Rp\.?\s*)?([\d.,]+)$/i;
  const amounts = (re: RegExp) =>
    rows.flatMap((row) => {
      const m = label.exec(row);
      return m && re.test(m[1]) ? [money(m[2])] : [];
    });
  const totals = amounts(/^(grand\s*total|total|tl)$/i),
    cash = amounts(/^cash$/i);
  const change = amounts(/^(cg|changed?)$/i),
    subs = amounts(/^sub/i);
  const total = totals[0];
  if (
    totals.length !== 1 ||
    !(total > 0) ||
    cash.length !== 1 ||
    change.length > 1 ||
    cash[0] - (change[0] ?? 0) !== total ||
    subs.some((s) => s !== total)
  )
    return null;
  const items: { description: string; amount: string }[] = [];
  let lastPurchase = -1;
  let gross = 0,
    discount = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (label.test(row) || /^\d+(?:\.00)?\s*x\s*(?:@\d+|items)$/i.test(row)) continue;
    const rate = /^disc item\s+-?(\d+(?:\.\d+)?)%$/i.exec(row);
    if (rate) {
      const amount = money(/^amount\s+-([\d.,]+)$/i.exec(rows[++i] ?? "")?.[1] ?? "");
      if (
        lastPurchase !== i - 2 ||
        !items.length ||
        amount >= Number(items[items.length - 1].amount) ||
        amount !== Math.round((Number(items[items.length - 1].amount) * Number(rate[1])) / 100)
      )
        return null;
      if (netPrices) {
        const item = items[items.length - 1];
        item.amount = (Number(item.amount) - amount).toFixed(2);
      }
      discount += amount;
      continue;
    }
    const match = /^(.+?)\s+(?:Rp\.?\s*)?([\d.,]+)$/i.exec(row);
    if (!match) {
      if (/\d/.test(row) || /total|tax|service|discount|refund|void/i.test(row)) return null;
      continue;
    }
    const description = match[1],
      amount = money(match[2]);
    if (
      !Number.isSafeInteger(amount) ||
      !/\p{L}/u.test(description) ||
      /\b(?:total|amount|cash|tax|discount|change|paid|card|service|reference|serial|invoice|order|table|qty|id)\b/i.test(
        description,
      )
    )
      return null;
    lastPurchase = i;
    gross += amount;
    items.push({ description: description.replace(/^1\s+(?=\p{L})/u, ""), amount: amount.toFixed(2) });
  }
  return items.length && gross - discount === total
    ? {
        items,
        total: total.toFixed(2),
        subtotal: (netPrices ? total : gross).toFixed(2),
        discount: discount && !netPrices ? discount.toFixed(2) : null,
      }
    : null;
}

// Some tills print a pre-tax TOTAL followed by GRAND TOTAL. Others put
// the amount on the line immediately before TOTAL. Never infer a payable
// from tender alone. This is an editable suggestion, even with two witnesses.
export function groupedPayableForReview(text: string) {
  if (/\b(?:refund|void|cancelled|estimate|quotation|deposit|balance due)\b/i.test(text)) return null;
  const rows = text
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter(Boolean);
  const money = (s: string) => {
    if (/^\d{1,3}(?: \d{3})+$/.test(s)) return Number(s.replace(/ /g, ""));
    if (/^\d{1,3}$/.test(s)) return Number(s);
    if (!/^\d{1,3}(?:\.\d{3})+(?:,00)?$|^\d{1,3}(?:,\d{3})+(?:\.00)?$/.test(s)) return NaN;
    return Number(s.replace(/[.,]00$/, "").replace(/[.,]/g, ""));
  };
  const totals: number[] = [],
    grand: number[] = [],
    taxes: number[] = [],
    cash: number[] = [],
    change: number[] = [];
  for (const [i, row] of rows.entries()) {
    if (/^total items?\w?\s*:?\s*\d{1,3}$/i.test(row)) continue;
    const match =
      /^(grand total|total|tl|tax|ppn|cash|t[ul]nai|cg|changed?|kembali(?:an)?)\b[.: ]*(?:\d+(?:[.,]\d+)?\s*%\s+)?(.*)$/i.exec(
        row,
      );
    if (!match) continue;
    const label = match[1].toLowerCase().replace(/^tl$/, "total").replace(/^cg$/, "change");
    const token =
      label === "cash" && !match[2]
        ? /^tendered:\s*(.+)$/i.exec(rows[i + 1] ?? "")?.[1]
        : match[2] ||
          (label === "total" ? rows[i - 1] : /^changed?$/.test(label) ? (rows[i + 1] ?? rows[i - 1]) : "");
    const value = money(token ?? "");
    const target =
      label === "total"
        ? totals
        : label === "grand total"
          ? grand
          : /^(tax|ppn)$/.test(label)
            ? taxes
            : /^(change|kembali)/.test(label)
              ? change
              : cash;
    target.push(value);
  }
  if (totals.length !== 1 || grand.length > 1 || taxes.length > 1 || cash.length !== 1 || change.length !== 1)
    return null;
  const total = grand[0] ?? totals[0];
  if (!Number.isSafeInteger(total) || total < 1000 || cash[0] - change[0] !== total) return null;
  if (grand.length && (taxes.length !== 1 || totals[0] + taxes[0] !== total)) return null;
  return {
    total: total.toFixed(2),
    ...(grand.length ? { subtotal: totals[0].toFixed(2), tax: taxes[0].toFixed(2) } : {}),
  };
}

// A clipped DUE label is usable for review only when the whole printed
// summary agrees to the rupiah. Never turn category subtotals into purchases.
export function groupedChargeSummary(text: string) {
  if (/\b(?:refund|void|cancelled|discount|deposit|unpaid|balance due)\b/i.test(text)) return null;
  const normalized = text.replace(/([.,])[ \t]+(?=\d{3}\b)/g, "$1");
  const fields = [
    ...normalized.matchAll(
      /^[ \t]*(sub[ -]?total|subttl|service charge|svc(?: chrg)?|tax|pb1|ppn|vat|due?|grand total|total)[ \t]*:?[ \t]+(?:\d+(?:[.,]\d+)?[ \t]*%[ \t]+)?(\d{1,3}(?:[., ]\d{3})+)[ \t]*$/gim,
    ),
  ];
  const labels = fields.map((m) => m[1].toLowerCase()).join("|");
  if (
    !/^(?:sub[ -]?total|subttl)\|(?:(?:service charge|svc(?: chrg)?)\|)?(?:(?:tax|pb1|ppn|vat)\|)?(?:due?|grand total|total)$/.test(
      labels,
    ) ||
    fields.length < 3
  )
    return null;
  const values = fields.map((m) => Number(m[2].replace(/[., ]/g, "")));
  const base = values[0],
    total = values[values.length - 1];
  const fee = /^(service|svc)/i.test(fields[1][1]) ? values[1] : 0;
  const tax = /^(tax|pb1|ppn|vat)$/i.test(fields[fields.length - 2][1]) ? values[values.length - 2] : 0;
  if (!values.every((v) => Number.isSafeInteger(v) && v > 0) || base + fee + tax !== total) return null;
  return {
    subtotal: base.toFixed(2),
    total: total.toFixed(2),
    ...(fee ? { serviceCharge: fee.toFixed(2) } : {}),
    ...(tax ? { tax: tax.toFixed(2) } : {}),
  };
}

// Recover only a complete priced block. The caller has already established
// the payable independently. Keep repeated purchases and reject stray amounts.
export function groupedItemsForReview(
  text: string,
  payable: { total: string; subtotal?: string; tax?: string },
) {
  const rows = text
    .replace(/([.,])[ \t]+(?=\d{3}\b)/g, "$1")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const money = (s: string) => Number(s.replace(/,00$/, "").replace(/[.,]/g, ""));
  const taxRows = rows.flatMap((row) => {
    const m = /^(?:p\.rest|tax|ppn)\s+\d+(?:[.,]\d+)?\s*%\s+([\d.,]+)$/i.exec(row);
    return m ? [money(m[1])] : [];
  });
  if (taxRows.length > 1) return null;
  const tax = payable.tax ?? (taxRows.length ? taxRows[0].toFixed(2) : undefined);
  const target = payable.subtotal ? Number(payable.subtotal) : Number(payable.total) - Number(tax ?? 0);
  const items: { description: string; amount: string }[] = [];
  const recaps: number[] = [];
  let expectedCount: number | undefined;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    // Priced purchases followed by the same standalone payable
    // immediately above TOTAL is common on small cash registers.
    if (
      items.length > 0 &&
      expectedCount === undefined &&
      /^total$/i.test(rows[i + 1] ?? "") &&
      /^\d{1,3}(?:[.,]\d{3})+$/.test(row) &&
      money(row) === target &&
      items.reduce((sum, item) => sum + Number(item.amount), 0) === target &&
      !recaps.length
    ) {
      return { items, subtotal: target.toFixed(2) };
    }
    const count = /^total items?\w?\s*:?\s*(\d+)$/i.exec(row);
    if (count) {
      expectedCount = Number(count[1]);
      break;
    }
    if (/^(?:sub\s*(?:total|fatal|ttl)|total|grand total|tl)\b/i.test(row)) break;
    const recap = /^(?:food|beverages|others)\s+([\d.,]+)$/i.exec(row);
    if (recap) {
      recaps.push(money(recap[1]));
      continue;
    }
    if (recaps.length) return null;
    const inline = /^(.+?)\s+(\d{1,3}(?:[.,]\d{3})+(?:,00)?)\.?$/.exec(row);
    const pair = /^(\d{1,3}(?:[.,]\d{3})+(?:,00)?)\s+(?:[x×%]1\$?\s+)?(\d{1,3}(?:[.,]\d{3})+(?:,00)?)$/i.exec(
      rows[i + 1] ?? "",
    );
    let description: string, amount: number;
    const following = /^1\s+(\d{1,3}(?:[.,]\d{3})+)\s+\1(?:\s+[A-Z]{1,2})?$/.exec(row);
    if (following && /^[\p{L}][\p{L} .'-]+$/u.test(rows[i + 1] ?? "")) {
      description = rows[++i];
      amount = money(following[1]);
    } else if (pair && !inline && money(pair[1]) === money(pair[2])) {
      description = row;
      amount = money(pair[2]);
      i++;
    } else if (inline) {
      description = inline[1];
      amount = money(inline[2]);
      const unit = /\s+(\d{1,3}(?:[.,]\d{3})+)$/.exec(description);
      if (unit) {
        const price = money(unit[1]);
        if (!price || amount % price !== 0) return null;
        description = description
          .slice(0, unit.index)
          .replace(/ 1$/, "")
          .replace(/^\d+\s+/, "");
      }
    } else {
      if (!items.length && /^[\p{L}]+\d[\p{L}]+$/u.test(row)) continue;
      if (/\d|discount|refund|void|coupon|deposit/i.test(row)) return null;
      continue;
    }
    if (
      !/\p{L}/u.test(description) ||
      /\b(?:tax|discount|change|cash|paid|service|card|serial|reference|invoice|subtotal|total|debit|payment|gcash)\b/i.test(
        description,
      )
    )
      return null;
    items.push({ description, amount: amount.toFixed(2) });
  }
  if (
    items.length < 2 ||
    (expectedCount !== undefined && items.length !== expectedCount) ||
    (recaps.length && recaps.reduce((a, b) => a + b, 0) !== target) ||
    items.reduce((sum, item) => sum + Number(item.amount), 0) !== target
  )
    return null;
  // Only interpret a whole column as counts when all extended prices divide
  // exactly and at least one row carries a single-unit count.
  const counts = items.map((item) => /^([1-9]\d?)\s+(?=\p{L})/u.exec(item.description));
  const column =
    counts.some((m) => m?.[1] === "1") &&
    counts.every((m, i) => m && Number(items[i].amount) % Number(m[1]) === 0);
  const purchases = items.map((item, i) => {
    const count = counts[i];
    return count && (column || count[1] === "1")
      ? { ...item, description: item.description.slice(count[0].length), quantity: Number(count[1]) }
      : item;
  });
  return { items: purchases, subtotal: target.toFixed(2), ...(tax ? { tax } : {}) };
}

// Registers often print a product on its own line followed by a SKU,
// quantity, unit price and extension. Keep repeated products. Require a
// second printed witness to the total and exact arithmetic on every row.
export function extendedRegisterTable(text: string) {
  if (
    /\b(?:void|refund|cancelled|deposit|unpaid|discount|coupon|balance due|tax|service charge)\b/i.test(text)
  )
    return null;
  const rows = text
    .replace(/^(?:cash)[ \t]*\r?\n[ \t]*tendered:/gim, "Cash:")
    .replace(/\b(\d{1,3}(?:\.\d{3})+),00\b/g, "$1")
    .split(/\r?\n/)
    .map((s) => s.trim().replace(/([.,])\s+(?=\d{3}\b)/g, "$1"))
    .filter(Boolean);
  const value = (s: string) =>
    /^(?:0|\d{1,3}(?:[.,]\d{3})+)$/.test(s) ? Number(s.replace(/[.,]/g, "")) : NaN;
  const index = rows.findIndex((s) =>
    /^(?:sub\s*total|grand\s*total|total|no of lines?\b|no of line\(s\))/i.test(s),
  );
  if (index < 1) return null;
  const footer = rows.slice(index);
  // Some tills wrap the payable below its heading. Accept only a
  // standalone grouped price and retain the independent tender check.
  for (let i = 0; i < footer.length - 1; i++) {
    if (/^total[.:]?$/i.test(footer[i]) && /^\d{1,3}(?:[.,]\d{3})+$/.test(footer[i + 1])) {
      footer.splice(i, 2, "Total " + footer[i + 1]);
    }
  }
  const totals: number[] = [],
    subs: number[] = [],
    payments: number[] = [],
    changes: number[] = [];
  let units: number | undefined, count: number | undefined;
  for (const row of footer) {
    if (/^total ite[mn]s?:?$/i.test(row)) continue;
    const counts = /^no of line\(s\):\s*(\d+)\s+qty\(s\):\s*(\d+)$/i.exec(row);
    if (counts) {
      count = Number(counts[1]);
      units = Number(counts[2]);
      continue;
    }
    const qty = /^total items?\s*:?\s*(\d+)$/i.exec(row);
    if (qty) {
      units = Number(qty[1]);
      continue;
    }
    const m =
      /^(sub\s*total|grand\s*total|total|cash(?:idr)?|(?:debit|debet) card|card|e-money|flazz \d+|change(?: due)?)\s*[.:]?\s*([\d.,]+)$/i.exec(
        row,
      );
    if (!m) {
      if (/\d|total|payment|cash|card/i.test(row)) return null;
      continue;
    }
    (/^sub/i.test(m[1])
      ? subs
      : /total/i.test(m[1])
        ? totals
        : /change/i.test(m[1])
          ? changes
          : payments
    ).push(value(m[2]));
  }
  const total = totals[0];
  if (
    totals.length !== 1 ||
    !Number.isSafeInteger(total) ||
    total <= 0 ||
    subs.length > 1 ||
    subs.some((v) => v !== total) ||
    payments.length !== 1 ||
    changes.length > 1 ||
    payments[0] - (changes[0] ?? 0) !== total
  )
    return null;
  const items: { description: string; amount: string; quantity: number; unitPrice: string }[] = [];
  for (let i = 0; i < index; i++) {
    const label = rows[i],
      next = rows[i + 1];
    const first = /^(?:\d{4,}\s+)?(\d{1,3})\s*(?:[x×]\s*|\s+)([\d.,]+)\s+([\d.,]+)$/i.exec(next);
    const extension = /^0\s*[x×%]\s*1$/i.test(next) ? next + " 0" : next;
    const last = /^([\d.,]+)\s*[x×%]\s*(\d{1,3})\s+([\d.,]+)$/i.exec(extension);
    const single = /^1\s+(.+?)\s+([\d.,]+)$/.exec(label);
    if (!first && !last && !single) {
      if (!items.length && /^(?:date\s*:?\s*)?20\d\d-\d\d-\d\d$/i.test(label)) continue;
      if (items.length || /\d/.test(label)) return null;
      continue;
    }
    const description = single?.[1] ?? label;
    if (
      !/\p{L}/u.test(description) ||
      /\b(?:cash|payment|total|serial|reference|change|card|invoice)\b/i.test(description)
    )
      return null;
    const quantity = single ? 1 : Number(first?.[1] ?? last?.[2]);
    const unit = value(single?.[2] ?? first?.[2] ?? last![1]);
    const amount = value(single?.[2] ?? first?.[3] ?? last![3]);
    if (!quantity || !Number.isSafeInteger(amount) || quantity * unit !== amount) return null;
    if (!single) i++;
    // A starred zero-price modifier belongs to its preceding purchase.
    if (!amount && /^\*.+\*$/.test(description) && items.length) continue;
    items.push({ description, quantity, unitPrice: unit.toFixed(2), amount: amount.toFixed(2) });
  }
  if (
    !items.length ||
    (count !== undefined && count !== items.length) ||
    (units !== undefined && units !== items.reduce((s, r) => s + r.quantity, 0)) ||
    items.reduce((s, r) => s + Number(r.amount), 0) !== total
  )
    return null;
  return { items, total: total.toFixed(2), subtotal: total.toFixed(2) };
}

// Some registers show gross extensions, then a trailing-minus discount
// directly under each affected product. The printed subtotal is already net.
// Preserve the source text and expose net allocations for review only.
export function discountedRegisterTable(text: string) {
  const rows = text
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
  const money = (s: string) => (/^\d{1,3}(?:[.,]\d{3})*$/.test(s) ? Number(s.replace(/[.,]/g, "")) : NaN);
  const footer = rows
    .slice(-3)
    .map(
      (s, i) =>
        [
          /^subtotal:\s*([\d.,]+)$/i,
          /^total:\s*([\d.,]+)$/i,
          /^(?:[a-z ]+ )?(?:eft|cash|debit):\s*([\d.,]+)$/i,
        ][i].exec(s)?.[1],
    );
  const total = money(footer[0] ?? "");
  if (
    footer.length !== 3 ||
    !Number.isSafeInteger(total) ||
    total <= 0 ||
    footer.some((s) => money(s ?? "") !== total)
  )
    return null;
  const items: { description: string; amount: string; quantity: null; unitPrice: null }[] = [];
  let discounted = false;
  for (let i = 0; i < rows.length - 3; ) {
    const unit = /^(\d+(?:\.\d{1,3})?)\s*[x×]\s*([\d.,]+)$/i.exec(rows[i++]);
    const row = /^(.+?)\s+([\d.,]+)$/.exec(rows[i++]);
    if (
      !unit ||
      !row ||
      !/[a-z]/i.test(row[1]) ||
      /\b(total|void|refund|tax|discount|change|payment)\b/i.test(row[1])
    )
      return null;
    let amount = money(row[2]);
    if (!Number.isSafeInteger(amount) || amount !== Math.round(Number(unit[1]) * money(unit[2]))) return null;
    const discount = /^(?:[a-z ]+ )?discount\s+([\d.,]+)-$/i.exec(rows[i]);
    if (discount) {
      amount -= money(discount[1]);
      discounted = true;
      i++;
    }
    if (!(amount > 0)) return null;
    items.push({ description: row[1], amount: amount.toFixed(2), quantity: null, unitPrice: null });
  }
  if (!discounted || items.reduce((s, r) => s + Number(r.amount), 0) !== total) return null;
  return { items, subtotal: total.toFixed(2), total: total.toFixed(2) };
}

export function matchesExtendedRegister(text: string, p: ReceiptPreviewResult) {
  if (p.currency !== "IDR" || !p.total || p.discount || p.tax || p.tip || p.rounding || p.serviceCharge)
    return false;
  const table = extendedRegisterTable(text);
  return (
    !!table &&
    table.total === p.total &&
    (!p.subtotal || p.subtotal === table.subtotal) &&
    table.items.length === p.items.length &&
    table.items.every(
      (r, i) =>
        r.description === p.items[i].description &&
        r.amount === p.items[i].amount &&
        r.quantity === (p.items[i].quantity ?? 1) &&
        r.unitPrice === (p.items[i].unitPrice ?? (r.quantity === 1 ? r.amount : null)),
    )
  );
}

// Short till format with independent item count, units, payable and cash.
export function countedCashTable(text: string) {
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const count = /^items?\s*:\s*(\d+)\s+subtotal\.?\s+([\d.,]+)$/i.exec(rows.at(-4) ?? "");
  const due = /^pcs\s+(\d+)\s+due\s+([\d.,]+)$/i.exec(rows.at(-3) ?? "");
  if (!count || !due || !/^cash$/i.test(rows.at(-2) ?? "") || Number(count[1]) !== rows.length - 4)
    return null;
  const money = (s: string) => (/^\d{1,3}(?:[.,]\d{3})+$/.test(s) ? Number(s.replace(/[.,]/g, "")) : NaN);
  const total = money(count[2]);
  if (!Number.isSafeInteger(total) || total <= 0 || money(due[2]) !== total || money(rows.at(-1)!) !== total)
    return null;
  const items: { description: string; amount: string; quantity: number; unitPrice: null }[] = [];
  for (const row of rows.slice(0, -4)) {
    const m = /^([1-9]\d?)\s+(.+?)\s+([\d.,]+)$/.exec(row);
    if (
      !m ||
      !/[a-z]/i.test(m[2]) ||
      /\b(?:refund|void|discount|change|tax|total|payment|cash)\b/i.test(m[2]) ||
      !money(m[3])
    )
      return null;
    items.push({
      description: m[2],
      amount: money(m[3]).toFixed(2),
      quantity: Number(m[1]),
      unitPrice: null,
    });
  }
  if (
    items.reduce((s, i) => s + Number(i.amount), 0) !== total ||
    items.reduce((s, i) => s + i.quantity, 0) !== Number(due[1])
  )
    return null;
  return { items, subtotal: total.toFixed(2), total: total.toFixed(2) };
}

// The leading count and trailing extension belong to the same physical
// row. A fractional product name after the count must survive unchanged.
// Require independent subtotal, tax and total witnesses before proposing it.
export function countedTaxTable(text: string) {
  if (
    /\b(?:discount|refund|cancelled|void|deposit|unpaid|service|rounding|pembulatan|tip|balance due)\b/i.test(
      text,
    )
  )
    return null;
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  // Skew can separate labels and prices. Only repair a split register
  // when its printed item count, tax rate and cash settlement all agree.
  const count = /^(\d+)\s+items?[,.:]?$/i.exec(lines.at(-1) ?? "");
  if (count && /^cash\b/i.test(lines.at(-2) ?? "")) {
    lines.pop();
    const end = lines.length - 2;
    if (/^total$/i.test(lines[end]) && /^[\d.,]+$/.test(lines[end - 1] ?? "")) {
      lines.splice(end - 1, 2, "Total " + lines[end - 1]);
    }
    if (!/^total\s+[\d.,]+$/i.test(lines.at(-2) ?? "")) return null;
    lines[lines.length - 2] = count[1] + " " + lines[lines.length - 2];
    const taxIndex = lines.length - 3;
    lines[taxIndex] = (lines[taxIndex] ?? "").replace(
      /^p\.?\s*rest\s+(\d{1,2})%?\s+([\d.,]+)$/i, "Tax $1% $2",
    );
    if (taxIndex < 2 || !lines[taxIndex].includes("%")) return null;
    for (let k = taxIndex - 3; k >= 0; k--) {
      const pair = /^([1-9]\d?)\s+([\d.,]+)$/.exec(lines[k]);
      if (pair && /^\p{L}[\p{L} '-]+$/u.test(lines[k + 1])) {
        lines.splice(k, 2, pair[1] + " " + lines[k + 1] + " " + pair[2]);
      }
    }
  }
  const start = lines.findIndex((s) => /^sub\s*total\b/i.test(s));
  if (start < 1) return null;
  const money = (s: string) =>
    /^(?:0|\d{1,3}(?:[.,]\d{3})+)$/.test(s) ? Number(s.replace(/[.,]/g, "")) : NaN;
  const subtotal = /^sub\s*total\s*:?\s+([\d.,]+)$/i.exec(lines[start]);
  const tax = /^(?:pb\s*1|ppn|vat|tax)\s*:?\s+(?:\(?\d+(?:[.,]\d+)?\s*%\)?\s+)?([\d.,]+)$/i.exec(
    lines[start + 1] ?? "",
  );
  const total = /^(?:(\d+)\s+)?(?:(?:grand|dine\s+in|take\s+away)\s+)?total\s*:?\s+([\d.,]+)$/i.exec(lines[start + 2] ?? "");
  if (!subtotal || !tax || !total) return null;
  const base = money(subtotal[1]),
    fee = /^\d{1,3}$/.test(tax[1]) ? Number(tax[1]) : money(tax[1]),
    due = money(total[2]);
  if (!Number.isSafeInteger(due) || base <= 0 || fee <= 0 || base + fee !== due) return null;
  const rate = /(\d+(?:[.,]\d+)?)\s*%/.exec(lines[start + 1]);
  if (rate && Math.abs((base * Number(rate[1].replace(",", "."))) / 100 - fee) > 1) return null;
  const tail = lines.slice(start + 3).filter((s) => /\d/.test(s));
  if (tail.length) {
    const paid = /^(?:cash|bayar|tendered)\s*:?\s+(?:Rp\.?\s*)?([\d.,]+)$/i.exec(tail[0]);
    const change = /^(?:change|kembali)\s*:?\s+([\d.,]+)$/i.exec(tail[1] ?? "");
    if (
      !paid ||
      tail.length > 2 ||
      (tail.length === 2 && !change) ||
      money(paid[1]) - money(change?.[1] ?? "0") !== due
    )
      return null;
  }
  const items: { description: string; quantity: number; amount: string; unitPrice: null }[] = [];
  for (const line of lines.slice(0, start)) {
    // Some registers omit quantities. Require a cash settlement and a
    // printed tax rate as additional checks before suggesting single units.
    const plain = tail.length && rate && !total[1]
      ? /^(\p{L}.*?)\s+([\d.,]+)$/u.exec(line)
      : null;
    const row = plain ? [line, "1", plain[1], plain[2]] : /^([1-9]\d?)(?:\.0+)?\s+(.+?)\s+([\d.,]+)$/.exec(line);
    if (!row) {
      if (items.length || (/\d/.test(line) && !/^20\d\d-\d\d-\d\d$/.test(line))) return null;
      continue;
    }
    const amount = money(row[3]);
    if (
      !Number.isSafeInteger(amount) ||
      !/[\p{L}]/u.test(row[2]) ||
      /\b(?:total|cash|card|paid|payment|change|tax|serial|reference|invoice|gcash|phone|table|order|date|time|address|tel|vat|tin|balance|subtotal|receipt)\b/i.test(row[2])
    )
      return null;
    items.push({ description: row[2], quantity: Number(row[1]), amount: amount.toFixed(2), unitPrice: null });
  }
  if (
    !items.length ||
    items.reduce((s, i) => s + Number(i.amount), 0) !== base ||
    (total[1] && items.reduce((s, i) => s + i.quantity, 0) !== Number(total[1]))
  )
    return null;
  return { items, subtotal: base.toFixed(2), tax: fee.toFixed(2), total: due.toFixed(2) };
}

// Only protect the exact table. A changed amount, quantity or adjustment must
// still go through the ordinary review path.
export function matchesCountedTaxTable(text: string, p: ReceiptPreviewResult) {
  if (
    p.currency !== "IDR" ||
    p.currencyWarning ||
    !p.tax ||
    p.discount ||
    p.tip ||
    p.rounding ||
    p.serviceCharge
  )
    return false;
  const table = countedTaxTable(text);
  return (
    !!table &&
    table.total === p.total &&
    table.tax === p.tax &&
    table.subtotal === p.subtotal &&
    table.items.length === p.items.length &&
    table.items.every((row, i) => {
      const item = p.items[i];
      return (
        row.description === item.description &&
        row.amount === item.amount &&
        row.quantity === (item.quantity ?? 1) &&
        (!item.unitPrice || Number(item.unitPrice) * row.quantity === Number(row.amount))
      );
    })
  );
}

// A clipped grouped price can look like a decimal. Try the missing zero
// only when every product and an independent cash settlement prove it.
// Keep the original OCR intact and require review.
export function clippedCashTable(text: string) {
  if (/\b(?:refund|void|cancelled|unpaid|discount|deposit|balance due)\b/i.test(text)) return null;
  const totals = text.match(/^[ \t]*(?:grand[ \t]+)?total\b.*$/gim);
  if (totals?.length !== 1 || !/\s\d{1,3}[.,]\d{2}\s*$/.test(totals[0])) return null;
  if (!/^[ \t]*(?:changed?|cg)\b/im.test(text)) return null;
  const table = readGroupedCashTable(text.replace(totals[0], totals[0].trimEnd() + "0"));
  return table && table.items.length >= 2 && !table.discount ? table : null;
}

// Some registers show gross product prices followed by an item-level
// discount and a NET subtotal. Keep repeated purchases separate. Apply
// the reduction once to the immediately preceding row, only with exact
// percentage, subtotal and payable evidence. The raw OCR keeps gross prices.
export function netPromotionalTable(text: string) {
  if (
    !/\bdisc(?:ount)?\s+-?\d+%/i.test(text) ||
    /\b(?:refund|void|cancelled|deposit|unpaid|balance due)\b/i.test(text)
  )
    return null;
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const money = (token?: string) => (token ? Number(token.replace(/[.,]/g, "")) : NaN);
  const subtotal = money(/^(?:subttl|sub\s*total)\s+(\d{1,3}(?:[.,]\d{3})+)$/i.exec(lines.at(-4) ?? "")?.[1]);
  const service = money(
    /^(?:svc chg|service charge)\s+(?:[\d.]+%\s+)?(\d{1,3}(?:[.,]\d{3})+)$/i.exec(lines.at(-3) ?? "")?.[1],
  );
  const tax = money(
    /^(?:pb1|tax|vat|ppn)\s+(?:[\d.]+%\s+)?(\d{1,3}(?:[.,]\d{3})+)$/i.exec(lines.at(-2) ?? "")?.[1],
  );
  const total = money(/^(?:grand\s+)?total\s+(\d{1,3}(?:[.,]\d{3})+)$/i.exec(lines.at(-1) ?? "")?.[1]);
  if (!Number.isSafeInteger(total) || subtotal <= 0 || subtotal + service + tax !== total) return null;
  const items: { description: string; amount: string }[] = [];
  let discounted = false,
    canDiscount = false;
  for (const line of lines.slice(0, -4)) {
    const reduction = /^disc(?:ount)?\s+-?(\d{1,3})%(?:\s*\([\w-]+\))?\s+-(\d{1,3}(?:[.,]\d{3})+)$/i.exec(
      line,
    );
    if (reduction) {
      const last = items.at(-1);
      if (!last || !canDiscount) return null;
      const price = Number(last.amount),
        rate = Number(reduction[1]),
        off = money(reduction[2]);
      if (rate <= 0 || rate > 100 || price * rate !== off * 100) return null;
      last.amount = (price - off).toFixed(2);
      discounted = true;
      canDiscount = false;
      continue;
    }
    const row = /^(?:1\s+)?(.+?)\s+(\d{1,3}(?:[.,]\d{3})+)$/.exec(line);
    if (
      !row ||
      !/\p{L}/u.test(row[1]) ||
      /\b(?:total|cash|change|disc|discount|tax|payment|paid|card|serial|invoice|reference|gcash|subtotal)\b/i.test(
        row[1],
      )
    )
      return null;
    items.push({ description: row[1], amount: money(row[2]).toFixed(2) });
    canDiscount = true;
  }
  if (!discounted || items.reduce((sum, row) => sum + Number(row.amount), 0) !== subtotal) return null;
  return {
    items,
    subtotal: subtotal.toFixed(2),
    serviceCharge: service.toFixed(2),
    tax: tax.toFixed(2),
    total: total.toFixed(2),
    discount: null,
  };
}

// These review paths only handle whole rupiah with explicit grouping.
function positiveGrouped(value: string) {
  if (!/^[1-9]\d{0,2}([.,])\d{3}(?:\1\d{3})*$/.test(value)) return NaN;
  const amount = Number(value.replace(/[.,]/g, ""));
  return Number.isSafeInteger(amount) ? amount : NaN;
}
const groupedOrZero = (value: string) => (value === "0" ? 0 : positiveGrouped(value));

// Mixed voucher/cash registers can print the count of charged units beside
// the subtotal. Zero-priced modifiers remain visible and do not add units.
// This table is only a review suggestion, never evidence of a payment account.
export function voucherRegisterForReview(text: string) {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const start = lines.findIndex((s) => /^items\s*:/i.test(s));
  if (
    start < 1 ||
    lines.length !== start + 6 ||
    /\b(?:refund|void|unpaid|discount|cancelled|deposit)\b/i.test(text)
  )
    return null;
  const money = groupedOrZero;
  const counts = /^items\s*:\s*(\d+)\s+([\d.,]+)$/i.exec(lines[start]);
  const tax = /^(?:tax|vat|ppn)\s+(\d+(?:[.]\d+)?)%\s+([\d.,]+)$/i.exec(lines[start + 1]);
  const total = /^(?:grand\s+)?total\s+([\d.,]+)$/i.exec(lines[start + 2]);
  const voucher = /^(?:[\w-]+\s+){0,3}voucher\s+([\d.,]+)$/i.exec(lines[start + 3]);
  const cash = /^(?:cash|tunai)\s+([\d.,]+)$/i.exec(lines[start + 4]);
  const change = /^(?:change|kembali)\s+([\d.,]+)$/i.exec(lines[start + 5]);
  if (!counts || !tax || !total || !voucher || !cash || !change) return null;
  const base = money(counts[2]),
    fee = money(tax[2]),
    due = money(total[1]);
  if (
    !Number.isSafeInteger(due) ||
    base <= 0 ||
    base + fee !== due ||
    Math.round((base * Number(tax[1])) / 100) !== fee ||
    money(change[1]) > money(cash[1]) ||
    money(voucher[1]) + money(cash[1]) - money(change[1]) !== due
  )
    return null;
  const items = [];
  for (const line of lines.slice(0, start)) {
    const row = /^(?:-\s*)?(.+?)\s+([1-9]\d?)\s+([\d.,]+)$/.exec(line);
    if (
      !row ||
      !/[\p{L}]/u.test(row[1]) ||
      /\b(?:total|cash|card|paid|tax|voucher|change|serial|payment|gcash)\b/i.test(row[1])
    )
      return null;
    const amount = money(row[3]);
    if (!Number.isSafeInteger(amount)) return null;
    items.push({ description: row[1], quantity: Number(row[2]), amount: amount.toFixed(2), unitPrice: null });
  }
  if (
    items.reduce((s, i) => s + Number(i.amount), 0) !== base ||
    items.reduce((s, i) => s + (Number(i.amount) > 0 ? i.quantity : 0), 0) !== Number(counts[1])
  )
    return null;
  return { items, subtotal: base.toFixed(2), tax: fee.toFixed(2), total: due.toFixed(2) };
}

// Some registers put a redeemable voucher below the payable. Treat it as
// tender only if the two payments cover the total and the tax rate agrees.
export function splitTenderForReview(text: string) {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const start = lines.findIndex((s) => /^sub\s*total\b/i.test(s));
  if (start < 1 || /\b(?:refund|void|unpaid|discount|cancelled|deposit|change|kembali)\b/i.test(text))
    return null;
  const amount = (s: string) =>
    /^[1-9]\d{0,2}(?:[.,]\d{3})+$/.test(s) ? Number(s.replace(/[.,]/g, "")) : NaN;
  const subtotal = /^sub\s*total\s*:?\s+([\d.,]+)$/i.exec(lines[start]);
  const tax = /^(?:tax|vat|ppn|pb1|p\.?\s*rest)\s+(\d+)\s*%\s+([\d.,]+)$/i.exec(lines[start + 1] ?? "");
  const tail = lines.slice(start + 2);
  const due = /^(?:total\s+([\d.,]+)|([\d.,]+)\s+total)$/i.exec(tail.slice(0, -3).join(" "));
  const coupon = /^(?:kupon|coupon|voucher)\s+([\d.,]+)$/i.exec(tail.at(-3) ?? "");
  const paid = /^(?:t-cash|cash|tunai|debit|credit card)\s+([\d.,]+)$/i.exec(tail.at(-2) ?? "");
  const count = /^(\d+)\s+items?[,.:]?$/i.exec(tail.at(-1) ?? "");
  if (!subtotal || !tax || !due || !coupon || !paid || !count || Number(count[1]) !== start) return null;
  const base = amount(subtotal[1]),
    fee = amount(tax[2]),
    total = amount(due[1] || due[2]);
  if (
    !Number.isSafeInteger(total) ||
    base + fee !== total ||
    Math.round((base * Number(tax[1])) / 100) !== fee ||
    amount(coupon[1]) + amount(paid[1]) !== total
  )
    return null;
  const items = [];
  for (const line of lines.slice(0, start)) {
    const row = /^(.+?)\s+([\d.,]+)$/.exec(line);
    if (
      !row ||
      !/[\p{L}]/u.test(row[1]) ||
      /\b(?:total|cash|payment|tax|voucher|serial|paid|card|gcash)\b/i.test(row[1])
    )
      return null;
    items.push({ description: row[1], amount: amount(row[2]).toFixed(2), quantity: null, unitPrice: null });
  }
  if (items.reduce((sum, i) => sum + Number(i.amount), 0) !== base) return null;
  return { items, subtotal: base.toFixed(2), tax: fee.toFixed(2), total: total.toFixed(2) };
}

// Wrapped retail rows followed by a subtotal and an exact cash payment.
// A nonzero discount or missing line breaks this proof.
export function wrappedCashForReview(text: string) {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !/^[*=_-]+$/.test(s));
  if (
    lines.length < 4 ||
    lines.length % 2 ||
    /\b(?:cancel|refund|void|unpaid|deposit|tax|change|discount|serial|invoice|voucher|payment|balance)\b/i.test(
      text,
    )
  )
    return null;
  const subtotal = /^sub\s*total\s*:?\s+([\d.,]+)$/i.exec(lines.at(-2)!);
  const paid = /^(?:cash|tunai)\s*:?\s+([\d.,]+)$/i.exec(lines.at(-1)!);
  const money = positiveGrouped;
  if (!subtotal || !paid) return null;
  const due = money(subtotal[1]);
  if (!Number.isSafeInteger(due) || money(paid[1]) !== due) return null;
  const items = [];
  for (let i = 0; i < lines.length - 2; i += 2) {
    const description = lines[i];
    const row = /^([1-9]\d?)\s*[x×]\s*([\d.,]+)\s+0(?:[.,]00)?\s+([\d.,]+)$/i.exec(lines[i + 1]);
    if (
      !row ||
      !/[\p{L}]/u.test(description) ||
      /\b(?:total|cash|tunai|gcash|card|paid)\b/i.test(description)
    )
      return null;
    const quantity = Number(row[1]),
      unit = money(row[2]),
      amount = money(row[3]);
    if (quantity * unit !== amount) return null;
    items.push({ description, quantity, unitPrice: unit.toFixed(2), amount: amount.toFixed(2) });
  }
  if (items.reduce((s, item) => s + Number(item.amount), 0) !== due) return null;
  return { items, subtotal: due.toFixed(2), total: due.toFixed(2), tax: null };
}

// A quantity-only line describes the next extended price. It is never
// another purchase. Require every extension and an independent card tender.
export function cardExtensionsForReview(text: string) {
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const money = positiveGrouped;
  const payment = /^(?:credit|debit)(?: card)?\s+\*?([\d.,]+)$/i.exec(rows.pop() ?? "");
  if (!payment) return null;
  const paid = money(payment[1]);
  const amount = rows.pop() ?? "";
  if (!Number.isSafeInteger(paid) || paid !== money(amount) || !/^total$/i.test(rows.pop() ?? ""))
    return null;
  const items = [];
  let pending: null | { quantity: number; unit: number } = null;
  for (const s of rows) {
    const qty = /^([1-9]\d?)\s*[x×]\s+([\d.,]+)$/i.exec(s);
    if (qty) {
      if (pending) return null;
      pending = { quantity: Number(qty[1]), unit: money(qty[2]) };
      continue;
    }
    const row = /^(.+?)\s+[·.]?\s*([\d.,]+)$/.exec(s);
    if (
      !row ||
      !/[\p{L}]/u.test(row[1]) ||
      /\b(?:total|tax|payment|cash|card|void|refund|discount|voucher|serial|change|service|paid|gcash)\b/i.test(
        row[1],
      )
    )
      return null;
    const price = money(row[2]);
    if (!Number.isSafeInteger(price) || (pending && pending.quantity * pending.unit !== price)) return null;
    items.push({
      description: row[1],
      amount: price.toFixed(2),
      quantity: pending?.quantity ?? null,
      unitPrice: pending?.unit.toFixed(2) ?? null,
    });
    pending = null;
  }
  if (pending || items.reduce((sum, i) => sum + Number(i.amount), 0) !== paid) return null;
  return { items, subtotal: paid.toFixed(2), tax: null, total: paid.toFixed(2) };
}

// Some tills print the tax breakdown below tax-inclusive menu prices.
// Keep the exact extensions when quantity, unit price, cash and change
// agree. A one-rupiah tax discrepancy remains visible for review.
export function inclusiveExtensionsForReview(text: string) {
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const money = groupedOrZero;
  const summary = rows.splice(-5);
  const m =
    /^(?:PB1|VAT|PPN|TAX):? ([\d.,]+)\nSubtotal:? ([\d.,]+)\nTotal:? ([\d.,]+)\nCash:? ([\d.,]+)\nChange:? ([\d.,]+)$/i.exec(
      summary.join("\n"),
    );
  if (!m) return null;
  const [tax, subtotal, due, cash, change] = m.slice(1).map(money);
  if (
    ![tax, subtotal, due, cash, change].every(Number.isSafeInteger) ||
    !tax ||
    !subtotal ||
    Math.abs(tax + subtotal - due) > 1 ||
    cash - change !== due
  )
    return null;
  const items = [];
  for (const s of rows) {
    if (items.length && /^\d{1,3}%$/.test(s)) continue;
    const row = /^([1-9]\d?)\s*[x×]\s+(.+?)\s+@([\d.,]+)\s+([\d.,]+)$/i.exec(s);
    if (
      !row ||
      !/[\p{L}]/u.test(row[2]) ||
      /\b(?:total|tax|payment|cash|card|void|refund|discount|voucher|serial|change|service|paid|gcash)\b/i.test(
        row[2],
      )
    )
      return null;
    const quantity = Number(row[1]),
      unit = money(row[3]),
      price = money(row[4]);
    if (!price || quantity * unit !== price) return null;
    items.push({ description: row[2], quantity, unitPrice: unit.toFixed(2), amount: price.toFixed(2) });
  }
  if (!items.length || items.reduce((sum, i) => sum + Number(i.amount), 0) !== due) return null;
  return { items, total: due.toFixed(2), tax: tax.toFixed(2), subtotal: subtotal.toFixed(2) };
}

// OCR sometimes separates groups with a colon and misreads unpriced
// customization percentages as prices. Accept only a complete cash proof.
export function countedModifierTable(text: string) {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const summary = lines.splice(-5);
  const m =
    /^sub\s*total:? ([\d.,:]+)\n(?:pajak|tax|vat|ppn) (\d+)% ([\d.,]+)\n(\d+) total ([\d.,]+)\n(?:tendered|cash|tunai) ([\d.,]+)\n(?:kembali|change) ([\d.,]+)$/i.exec(
      summary.join("\n"),
    );
  if (!m || /\b(?:void|refund|discount|unpaid|deposit|cancelled)\b/i.test(text)) return null;
  const money = groupedOrZero;
  const base = money(m[1].replace(":", ".")),
    tax = money(m[3]),
    due = money(m[5]);
  if (
    !Number.isSafeInteger(due) ||
    !tax ||
    base + tax !== due ||
    Math.round((base * Number(m[2])) / 100) !== tax ||
    money(m[6]) - money(m[7]) !== due
  )
    return null;
  const items = [];
  for (const line of lines) {
    if (items.length && /^\*(?:\d+x\s+)?[\p{L} ]+\s+\d{1,3}%$/iu.test(line)) continue;
    const row = /^(?:([1-9]\d?)\s+)?(.+?)\s+([\d.,]+)$/.exec(line);
    if (
      !row ||
      !/[\p{L}]/u.test(row[2]) ||
      /\b(?:total|tax|payment|cash|card|voucher|serial|change|service|paid|gcash)\b/i.test(row[2])
    )
      return null;
    items.push({
      description: row[2],
      amount: money(row[3]).toFixed(2),
      quantity: Number(row[1] ?? 1),
      unitPrice: null,
    });
  }
  if (
    items.reduce((sum, i) => sum + i.quantity, 0) !== Number(m[4]) ||
    items.reduce((sum, i) => sum + Number(i.amount), 0) !== base
  )
    return null;
  return { items, subtotal: base.toFixed(2), tax: tax.toFixed(2), total: due.toFixed(2) };
}

// A thermal printer may leave a space where OCR expects a grouping mark.
// Interpret it only in whole-rupiah registers with independent arithmetic.
export function settledWholeRegister(text: string) {
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const money = (s: string) =>
    /^(?:0|\d{1,3}(?:[., ]\d{3})+)$/.test(s) ? Number(s.replace(/[., ]/g, "")) : NaN;
  const price = "([0-9]{1,3}(?:[., ]\\d{3})+|0)";
  const take = (label: string) => {
    const m = new RegExp("^(?:" + label + ")\\s*:?\\s+" + price + "$", "i").exec(rows.at(-1) ?? "");
    if (!m) return null;
    rows.pop();
    return money(m[1]);
  };
  const change = take("change|kembali");
  const cash = take("cash|tunai");
  const totalRow = new RegExp(
    "^(?:(\\d+)\\s+)?(?:(?:grand|for here|dine in|take away)\\s*)?total\\s*:?\\s+" + price + "$",
    "i",
  ).exec(rows.pop() ?? "");
  if (!totalRow) return null;
  const total = money(totalRow[2]);
  if (
    !Number.isSafeInteger(total) ||
    total <= 0 ||
    (cash === null ? change !== null : cash - (change ?? 0) !== total)
  )
    return null;
  const taxLine = /^(?:pb1[- ]tax\s+tax|tax|ppn|pajak\s+resto?)\s*:?\s+(.+)$/i.exec(rows.at(-1) ?? "");
  const rate =
    taxLine && !Number.isFinite(money(taxLine[1])) ? /^(\d{1,2})%?\s+(.+)$/.exec(taxLine[1]) : null;
  const tax = taxLine ? money(rate?.[2] ?? taxLine[1]) : null;
  if (taxLine) rows.pop();
  const service = take("servi(?:ce)?\\s+charge");
  const subtotal = take("sub\\s*total");
  if ((tax !== null || service !== null) && subtotal === null) return null;
  if (cash === null && (!totalRow[1] || !tax || !subtotal)) return null;
  const base = subtotal ?? total;
  if (base + (tax ?? 0) + (service ?? 0) !== total) return null;
  if (tax) {
    if (rate && Math.abs(((base + (service ?? 0)) * Number(rate[1])) / 100 - tax) > 1) return null;
  }
  const items = [];
  for (const row of rows) {
    if (
      /\b(?:void|refund|cancelled|unpaid|deposit|discount|receipt|total|tax|service|change|cash|card|payment|gcash|serial|invoice|reference|paid|balance|tip|rounding)\b/i.test(
        row,
      )
    )
      return null;
    const m = new RegExp("^(?:([1-9]\\d?)\\s+)?(\\p{L}.*?)\\s+" + price + "$", "u").exec(row);
    if (!m) {
      if (items.length || /\d/.test(row)) return null;
      continue;
    }
    const value = money(m[3]);
    if ((!m[1] && !subtotal) || !Number.isSafeInteger(value) || value <= 0 || /\d\s*$/.test(m[2]))
      return null;
    items.push({ description: m[2], amount: value.toFixed(2), quantity: Number(m[1] ?? 1), unitPrice: null });
  }
  if (
    !items.length ||
    items.reduce((s, i) => s + Number(i.amount), 0) !== base ||
    (totalRow[1] && items.reduce((s, i) => s + i.quantity, 0) !== Number(totalRow[1]))
  )
    return null;
  return {
    items,
    total: total.toFixed(2),
    subtotal: subtotal?.toFixed(2) ?? null,
    tax: tax?.toFixed(2) ?? null,
    serviceCharge: service?.toFixed(2) ?? null,
  };
}

// Some registers print both the number of distinct rows and total units.
// Use both checks, cash less change and each printed extension before
// accepting an OCR-confused count. Never infer a missing price.
export function countedSettlement(text: string) {
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const money = (s: string) =>
    /^(?:0|\d{1,3}(?:[.,]\d{3})+)$/.test(s) ? Number(s.replace(/[.,]/g, "")) : NaN;
  const change = /^(?:change|kembali)\s*:?\s+([\d.,]+)$/i.exec(rows.pop() ?? "");
  const cash = /^(?:cash|tunai)\s*:?\s+([\d.,]+)$/i.exec(rows.pop() ?? "");
  const countLine = rows.pop() ?? "";
  const amountLine = rows.pop() ?? "";
  const pieces = /^pcs\s+(\d+)\s+due\s*:?\s+([\d.,]+)$/i.exec(countLine);
  const units = pieces ?? /^qty\s*:\s*(\d+)$/i.exec(countLine);
  const total = pieces
    ? /^ite?ms?\s*:\s*(\d+)\s+subtotal[.:]?\s+([\d.,]+)$/i.exec(amountLine)
    : /^ite?ms?\s*:\s*(\d+)\s+total\s*:?\s+([\d.,]+)$/i.exec(amountLine);
  if (!change || !cash || !units || !total || !rows.length || rows.length !== Number(total[1])) return null;
  const due = money(total[2]);
  if (
    !Number.isSafeInteger(due) ||
    due <= 0 ||
    (pieces && money(pieces[2]) !== due) ||
    money(cash[1]) - money(change[1]) !== due
  )
    return null;
  const items = [];
  for (const line of rows) {
    const m = /^([1-9]\d?|[1-9]\.\d|I)\s*(\p{L}.*?)\s+([\d.,]+)$/u.exec(line);
    if (
      !m ||
      /\b(?:total|tax|cash|change|payment|refund|void|discount|service|deposit|card|paid|cancelled|unpaid)\b/i.test(
        m[2],
      )
    )
      return null;
    const quantity = Number(m[1] === "I" ? "1" : m[1].replace(".", ""));
    const amount = money(m[3]);
    const unit = /^(.+?)\s+(\d{1,3}(?:[.,]\d{3})+)$/.exec(m[2]);
    if (
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      (quantity > 1 && !unit) ||
      (unit && money(unit[2]) * quantity !== amount)
    )
      return null;
    items.push({
      description: unit?.[1] ?? m[2],
      quantity,
      amount: amount.toFixed(2),
      unitPrice: unit ? money(unit[2]).toFixed(2) : null,
    });
  }
  if (
    items.reduce((n, i) => n + i.quantity, 0) !== Number(units[1]) ||
    items.reduce((n, i) => n + Number(i.amount), 0) !== due
  )
    return null;
  return { items, subtotal: due.toFixed(2), total: due.toFixed(2) };
}

// Single-item till slips sometimes put the price below an unpriced
// preparation instruction. Keep the instruction in the raw evidence.
export function singleCashExtension(text: string) {
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter(Boolean);
  if (
    rows.length < 6 ||
    rows.length > 8 ||
    /\b(?:void|refund|cancelled|unpaid|discount|tax|service|deposit|card|tip)\b/i.test(text)
  )
    return null;
  const amount = (s?: string) =>
    s === "0" ? 0 : s && /^\d{1,3}(?:[.,]\d{3})+$/.test(s) ? Number(s.replace(/[.,]/g, "")) : NaN;
  const change = amount(/^changed?\s*:?\s+([\d.,]+)$/i.exec(rows.pop()!)?.[1]);
  const cash = amount(/^cash\s*:?\s+([\d.,]+)$/i.exec(rows.pop()!)?.[1]);
  const due = amount(/^(?:grand\s*)?total\s*:?\s+([\d.,]+)$/i.exec(rows.pop()!)?.[1]);
  const subtotal = amount(/^sub[- ]?total\s*:?\s+([\d.,]+)$/i.exec(rows.pop()!)?.[1]);
  const prices = /^@\s*([\d.,]+)\s+([\d.,]+)$/.exec(rows.pop()!);
  if (
    !prices ||
    !Number.isSafeInteger(due) ||
    due <= 0 ||
    cash - change !== due ||
    subtotal !== due ||
    amount(prices[1]) !== due ||
    amount(prices[2]) !== due
  )
    return null;
  if (/^(?:less|no|extra|normal) (?:ice|sugar|milk)$/i.test(rows.at(-1) ?? "")) rows.pop();
  const description = rows.pop();
  if (
    !description ||
    !/^\p{L}[\p{L} '&-]{2,60}$/u.test(description) ||
    rows.length > 1 ||
    rows.some((row) => /\d/.test(row)) ||
    /\b(?:subtotal|total|payment|cash|change|balance)\b/i.test([...rows, description].join(" "))
  )
    return null;
  const total = due.toFixed(2);
  return { total, subtotal: total, items: [{ description, quantity: 1, unitPrice: total, amount: total }] };
}

// Preserve a proven breakdown even if another field needs a visual read.
// The editable review flag remains in place for these register layouts.
export function matchesExactCashExtension(text: string, p: ReceiptPreviewResult) {
  if (
    p.currency !== "IDR" ||
    p.currencyWarning ||
    p.tax ||
    p.serviceCharge ||
    p.tip ||
    p.discount ||
    p.rounding
  )
    return false;
  const printed = singleCashExtension(text) ?? countedSettlement(text);
  return (
    !!printed &&
    printed.total === p.total &&
    printed.subtotal === p.subtotal &&
    printed.items.length === p.items.length &&
    printed.items.every(
      (row, i) =>
        row.description === p.items[i].description &&
        row.amount === p.items[i].amount &&
        row.quantity === p.items[i].quantity,
    )
  );
}

// A two-line till format prints quantity and unit price above the name.
// Require every extension, the taxable base, payable and tender to agree.
export function pairedTaxRegister(text: string) {
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    rows.length < 7 ||
    rows.length > 205 ||
    /\b(?:void|refund|cancelled|unpaid|discount|service|deposit|tip)\b/i.test(text)
  )
    return null;
  const amount = (s?: string) =>
    s === "0" ? 0 : s && /^\d{1,3}(?:[., ]\d{3})+$/.test(s) ? Number(s.replace(/[., ]/g, "")) : NaN;
  const change = amount(/^(?:cg|change)\s+[·.]?([\d., ]+)$/i.exec(rows.pop()!)?.[1]);
  const cash = amount(/^cash\s+[·.]?([\d., ]+)$/i.exec(rows.pop()!)?.[1]);
  const due = amount(/^(?:tl|total)\s+[·.]?([\d., ]+)$/i.exec(rows.pop()!)?.[1]);
  const charge = /^tx(\d)\s+[·.]?([\d., ]+)$/i.exec(rows.pop()!);
  const tax = amount(charge?.[2]);
  const band = charge?.[1];
  const base = /^ta(\d)\s+[·.]?([\d., ]+)$/i.exec(rows.pop()!);
  const subtotal = amount(base?.[2]);
  if (
    !base ||
    band !== base[1] ||
    !Number.isSafeInteger(due) ||
    tax <= 0 ||
    subtotal + tax !== due ||
    cash - change !== due ||
    rows.length % 2
  )
    return null;
  const items = [];
  for (let i = 0; i < rows.length; i += 2) {
    const unit = /^([1-9]\d?)x\s+([\d.,]+)$/i.exec(rows[i]);
    const line = /^(\p{L}.*?)\s+[·.]?\s*(\d{1,3}(?:[.,]\d{3})+)$/u.exec(rows[i + 1]);
    if (!unit || !line || /\b(?:total|cash|change|payment|tax)\b/i.test(line[1])) return null;
    const quantity = Number(unit[1]),
      price = amount(unit[2]),
      extended = amount(line[2]);
    if (price <= 0 || quantity * price !== extended) return null;
    items.push({
      description: line[1].trim(),
      quantity,
      unitPrice: price.toFixed(2),
      amount: extended.toFixed(2),
    });
  }
  if (items.reduce((sum, row) => sum + Number(row.amount), 0) !== subtotal) return null;
  return { items, subtotal: subtotal.toFixed(2), tax: tax.toFixed(2), total: due.toFixed(2) };
}

// Some registers print a shared stock-code prefix immediately before
// each separate price. The numeric suffix can look like an amount.
// Keep codes in raw OCR. Use the separate prices only when the footer
// verifies both the number of units and their sum.
export function stockCodeRegister(text: string) {
  if (
    /\b(?:void|refund|cancelled|unpaid|deposit|subtotal|total|tax|discount|change|service charge)\b/i.test(
      text,
    )
  )
    return null;
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const footer = /^qty\s*:\s*(\d+)\s+amount\s*:\s*(\d{1,3}(?:[.,]\d{3})+)$/i.exec(rows.pop() ?? "");
  if (!footer || Number(footer[1]) < 2 || rows.length > 400) return null;
  const money = (s: string) => Number(s.replace(/[.,]/g, ""));
  const items = [];
  let prefix = "";
  let label: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const m = /^(.+?)\s+([A-Z]{2,4})\d{5,10}$/.exec(rows[i]);
    if (!m) {
      if (label.length >= 2 || !/\p{L}/u.test(rows[i]) || /\d[.,]\d{2,3}\s*$/.test(rows[i])) return null;
      label.push(rows[i]);
      continue;
    }
    if (prefix && prefix !== m[2]) return null;
    prefix = m[2];
    const price = rows[++i];
    if (!/^\d{1,3}(?:[.,]\d{3})+$/.test(price) || !Number.isSafeInteger(money(price)) || !money(price))
      return null;
    const description = [...label, m[1]].join(" ");
    if (!/\p{L}/u.test(description) || description.length > 240) return null;
    const amount = money(price).toFixed(2);
    items.push({ description, amount, quantity: 1, unitPrice: amount });
    label = [];
  }
  const due = money(footer[2]);
  if (
    label.length ||
    !Number.isSafeInteger(due) ||
    items.length !== Number(footer[1]) ||
    items.reduce((sum, item) => sum + Number(item.amount), 0) !== due
  )
    return null;
  return { items, total: due.toFixed(2), subtotal: due.toFixed(2) };
}

// In some registers the priced row is a stock number and the following
// line is the product name. Verify both totals and every unit extension.
export function pricedCodeRegister(text: string) {
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (
    rows.length > 205 ||
    /\b(?:void|cancelled|refund|discount|deposit|unpaid|change|tax|service charge)\b/i.test(text)
  )
    return null;
  const net = /^net total\s*:?\s*(\d+\.\d\d)$/i.exec(rows.pop() ?? "");
  if (/^[a-z]{1,12}$/i.test(rows.at(-1) ?? "")) rows.pop();
  const gross = /^gross total\s*:?\s*(\d+\.\d\d)$/i.exec(rows.pop() ?? "");
  if (!net || !gross || gross[1] !== net[1] || Number(net[1]) <= 0) return null;
  if (/^\d+$/.test(rows[0]) && Number(rows.shift()) * 2 !== rows.length) return null;
  if (rows.length < 4 || rows.length % 2) return null;
  const items = [];
  const codes: string[] = [];
  let cents = 0;
  for (let i = 0; i < rows.length; i += 2) {
    const price = /^([A-Z]{2,8}\d{3,12})\s+([1-9]\d?)\s+(\d+\.\d\d)\s+(\d+\.\d\d)$/.exec(rows[i]);
    const description = rows[i + 1];
    if (!price || !/\p{L}/u.test(description) || description.length > 240 || /\d[.,]\d\d$/.test(description))
      return null;
    const quantity = Number(price[2]),
      extension = Number(price[4].replace(".", ""));
    if (extension <= 0 || quantity * Number(price[3].replace(".", "")) !== extension) return null;
    cents += extension;
    codes.push(price[1]);
    items.push({ description, quantity, unitPrice: price[3], amount: price[4] });
  }
  if (!Number.isSafeInteger(cents) || cents !== Number(net[1].replace(".", ""))) return null;
  return { codes, table: { items, total: net[1], subtotal: net[1] } };
}

// On some registers the quantity follows the description. Require multiple
// rows, different counts, an exact tax calculation and full card settlement
// before separating those digits from the names. Keep the result reviewable.
export function trailingCountCardTable(text: string) {
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  while (/^[-□ ]+0?$/.test(rows[0] ?? "")) rows.shift();
  if (rows.length < 7 || rows.length > 105) return null;
  const footer = rows.slice(-5).join("\n");
  const match =
    /^sub *total +([\d.,]+)\n(?:ppn|tax|vat) +(\d{1,2})%(?: +\(\2%\))? +([\d.,]+)\ntotal +([\d.,]+)\n(?:kartu|card) +([\d.,]+)\n(?:kembali|change) +0$/i.exec(
      footer,
    );
  if (!match) return null;
  const money = (s: string) => (/^\d{1,3}(?:[.,]\d{3})+$/.test(s) ? Number(s.replace(/[.,]/g, "")) : NaN);
  const base = money(match[1]),
    tax = money(match[3]),
    due = money(match[4]);
  if (
    !Number.isSafeInteger(due) ||
    due !== money(match[5]) ||
    base + tax !== due ||
    Math.round((base * Number(match[2])) / 100) !== tax
  )
    return null;
  const items = [];
  for (const line of rows.slice(0, -5)) {
    const row = /^(.+?) +([1-9]\d?) +([\d.,]+)$/.exec(line);
    if (
      !row ||
      !/\p{L}/u.test(row[1]) ||
      /\b(?:void|refund|cancelled|unpaid|discount|service|tax|total|subtotal|cash|card|change|payment)\b/i.test(
        row[1],
      )
    )
      return null;
    const amount = money(row[3]),
      quantity = Number(row[2]);
    if (!(amount > 0) || amount % quantity !== 0) return null;
    items.push({ description: row[1], quantity, amount: amount.toFixed(2), unitPrice: null });
  }
  if (
    new Set(items.map((i) => i.quantity)).size < 2 ||
    items.reduce((sum, i) => sum + Number(i.amount), 0) !== base
  )
    return null;
  return { items, subtotal: base.toFixed(2), tax: tax.toFixed(2), total: due.toFixed(2) };
}

// A single ungrouped extension, subtotal and exact cash tender. A blank
// change label is allowed only when the cashier received the exact amount.
export function ungroupedCashExtension(text: string) {
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .join("\n");
  const m =
    /^([\p{L}][\p{L} .'&-]{2,70}) +([1-9]\d?) +(\d{4,9}) +(\d{4,9})\nsub *total +\4\ntunai +\4(?:\nkembalian(?: +0)?)?$/iu.exec(
      rows,
    );
  if (
    !m ||
    /\b(?:void|refund|cancelled|unpaid|discount|service|tax|total|subtotal|cash|payment)\b/i.test(m[1]) ||
    !(Number(m[4]) > 0) ||
    Number(m[2]) * Number(m[3]) !== Number(m[4])
  )
    return null;
  const total = Number(m[4]).toFixed(2);
  return {
    total,
    subtotal: total,
    tax: null,
    items: [{ description: m[1], quantity: Number(m[2]), unitPrice: Number(m[3]).toFixed(2), amount: total }],
  };
}

// On narrow receipts the phone may join a single-unit quantity to its
// price. Require the other reader to see the same label and both prices,
// and the phone's independent tender minus change to match the entire table.
export function pairedCashEvidence(phone: string, server: string) {
  if (
    [phone, server].some(
      (text) =>
        text.length > 20000 ||
        /\b(?:void|refund|cancelled|unpaid|discount|service|tax|deposit|tip|balance due)\b/i.test(text),
    )
  )
    return null;
  const rows = (text: string) =>
    text
      .trim()
      .toLowerCase()
      .split(/\r?\n/)
      .map((s) => s.trim().replace(/\s+/g, " "))
      .filter(Boolean);
  const source = rows(phone),
    other = rows(server);
  if (source.length < 7 || source.length > 103 || source.length % 2 === 0) return null;
  const value = (s: string) => (/^\d{1,3}(?:,\d{3})+$/.test(s) ? Number(s.replace(/,/g, "")) : NaN);
  const end = source.length - 3;
  const summary = /^total (\S+)\ncash (\S+)\nchange (\S+)$/.exec(source.slice(end).join("\n"));
  if (!summary) return null;
  const due = value(summary[1]);
  if (
    !Number.isSafeInteger(due) ||
    value(summary[2]) - value(summary[3]) !== due ||
    other.filter((s) => /^(?:cash|change)\b/.test(s)).length !== 2 ||
    other.filter((s) => s === "cash " + summary[2]).length !== 1 ||
    other.filter((s) => s === "change " + summary[3]).length !== 1 ||
    other.some((s) => /^(?:grand )?total\b/.test(s) && s !== "total " + summary[1])
  )
    return null;
  const names = phone
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const items = [];
  let last = -1;
  for (let i = 0; i < end; i += 2) {
    const label = source[i],
      m = /^1\s*(\d{1,3}(?:,\d{3})+) (\1)$/.exec(source[i + 1]);
    const index = other.indexOf(label);
    if (
      !m ||
      !/\p{L}/u.test(label) ||
      /\b(?:total|cash|change|paid|card|payment)\b/.test(label) ||
      index <= last ||
      index !== other.lastIndexOf(label) ||
      other[index + 1] !== m[1] + " " + m[1]
    )
      return null;
    last = index;
    items.push({ description: names[i], amount: value(m[1]).toFixed(2), quantity: 1 });
  }
  return items.reduce((sum, i) => sum + Number(i.amount), 0) === due
    ? { total: due.toFixed(2), items }
    : null;
}
