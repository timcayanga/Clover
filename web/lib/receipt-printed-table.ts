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
export function readGroupedCashTable(text: string) {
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
  let gross = 0,
    discount = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (label.test(row) || /^\d+(?:\.00)?\s*x\s*(?:@\d+|items)$/i.test(row)) continue;
    const rate = /^disc item\s+-?(\d+(?:\.\d+)?)%$/i.exec(row);
    if (rate) {
      const amount = money(/^amount\s+-([\d.,]+)$/i.exec(rows[++i] ?? "")?.[1] ?? "");
      if (
        !items.length ||
        amount !== Math.round((Number(items[items.length - 1].amount) * Number(rate[1])) / 100)
      )
        return null;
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
    gross += amount;
    items.push({ description: description.replace(/^1\s+(?=\p{L})/u, ""), amount: amount.toFixed(2) });
  }
  return items.length && gross - discount === total
    ? {
        items,
        total: total.toFixed(2),
        subtotal: gross.toFixed(2),
        discount: discount ? discount.toFixed(2) : null,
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
        : match[2] || (label === "total" ? rows[i - 1] : label === "change" ? rows[i + 1] : "");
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
  const fields = [
    ...text.matchAll(
      /^[ \t]*(subtotal|service charge|svc chrg|tax|pb1|du[e]?|grand total|total)[ \t]*:?[ \t]+(?:\d+(?:[.,]\d+)?%[ \t]+)?(\d{1,3}(?:[.,]\d{3})+)[ \t]*$/gim,
    ),
  ];
  if (
    fields.length !== 4 ||
    !/^subtotal (service charge|svc chrg) (tax|pb1) (due?|grand total|total)$/i.test(
      fields.map((m) => m[1]).join(" "),
    )
  )
    return null;
  const [base, fee, tax, total] = fields.map((m) => Number(m[2].replace(/[.,]/g, "")));
  if (![base, fee, tax, total].every((v) => Number.isSafeInteger(v) && v > 0) || base + fee + tax !== total)
    return null;
  return {
    subtotal: base.toFixed(2),
    serviceCharge: fee.toFixed(2),
    tax: tax.toFixed(2),
    total: total.toFixed(2),
  };
}

// Recover only a complete priced block. The caller has already established
// the payable independently. Keep repeated purchases and reject stray amounts.
export function groupedItemsForReview(
  text: string,
  payable: { total: string; subtotal?: string; tax?: string },
) {
  const rows = text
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
    // A single priced purchase followed by the same standalone payable
    // immediately above TOTAL is common on small cash registers.
    if (
      items.length === 1 &&
      /^total$/i.test(rows[i + 1] ?? "") &&
      /^\d{1,3}(?:[.,]\d{3})+$/.test(row) &&
      money(row) === target &&
      Number(items[0].amount) === target &&
      !recaps.length
    ) {
      return { items, subtotal: target.toFixed(2) };
    }
    const count = /^total items?\w?\s*:?\s*(\d+)$/i.exec(row);
    if (count) {
      expectedCount = Number(count[1]);
      break;
    }
    if (/^(?:sub\s*(?:total|fatal)|total|grand total|tl)\b/i.test(row)) break;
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
    items.push({ description: description.replace(/^1\s+(?=\p{L})/u, ""), amount: amount.toFixed(2) });
  }
  if (
    items.length < 2 ||
    (expectedCount !== undefined && items.length !== expectedCount) ||
    (recaps.length && recaps.reduce((a, b) => a + b, 0) !== target) ||
    items.reduce((sum, item) => sum + Number(item.amount), 0) !== target
  )
    return null;
  return { items, subtotal: target.toFixed(2), ...(tax ? { tax } : {}) };
}
