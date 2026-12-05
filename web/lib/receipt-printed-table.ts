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
      /^[ \t]*(sub[ -]?total|subttl|service charge|svc(?: chrg)?|tax|pb1|ppn|vat|due?|grand total|total)[ \t]*:?[ \t]+(?:\d+(?:[.,]\d+)?[ \t]*%[ \t]+)?(\d{1,3}(?:[.,]\d{3})+)[ \t]*$/gim,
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
  const values = fields.map((m) => Number(m[2].replace(/[.,]/g, "")));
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
  const start = lines.findIndex((s) => /^sub\s*total\b/i.test(s));
  if (start < 1) return null;
  const money = (s: string) =>
    /^(?:0|\d{1,3}(?:[.,]\d{3})+)$/.test(s) ? Number(s.replace(/[.,]/g, "")) : NaN;
  const subtotal = /^sub\s*total\s*:?\s+([\d.,]+)$/i.exec(lines[start]);
  const tax = /^(?:pb\s*1|ppn|vat|tax)\s*:?\s+(?:\(?\d+(?:[.,]\d+)?\s*%\)?\s+)?([\d.,]+)$/i.exec(
    lines[start + 1] ?? "",
  );
  const total = /^(?:(\d+)\s+)?(?:grand\s+)?total\s*:?\s+([\d.,]+)$/i.exec(lines[start + 2] ?? "");
  if (!subtotal || !tax || !total) return null;
  const base = money(subtotal[1]),
    fee = money(tax[1]),
    due = money(total[2]);
  if (!Number.isSafeInteger(due) || base <= 0 || fee <= 0 || base + fee !== due) return null;
  const tail = lines.slice(start + 3).filter((s) => /\d/.test(s));
  if (tail.length) {
    const paid = /^(?:cash|bayar|tendered)\s*:?\s+([\d.,]+)$/i.exec(tail[0]);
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
    const row = /^([1-9]\d?)(?:\.0+)?\s+(.+?)\s+([\d.,]+)$/.exec(line);
    if (!row) {
      if (items.length || (/\d/.test(line) && !/^20\d\d-\d\d-\d\d$/.test(line))) return null;
      continue;
    }
    const amount = money(row[3]);
    if (
      !Number.isSafeInteger(amount) ||
      !/[\p{L}]/u.test(row[2]) ||
      /\b(?:total|cash|card|paid|payment|change|tax|serial|reference|invoice|gcash)\b/i.test(row[2])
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
