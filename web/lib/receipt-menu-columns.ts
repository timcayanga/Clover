import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { amount, balanced, sum } from "./receipt-checked-layout";
import { money } from "./receipt-balanced-columns";
import { meta } from "./receipt-layout-features";

// On cafe tickets a priced product is often followed by unpriced preparation
// and size options. A separate, right-aligned quantity is also common on menus.
// Read only the contiguous basket proved by the printed subtotal and payment.
export function menuColumnBasket(p: Bill, lines: string[]): Bill | null {
  if (p.discount || p.rounding || p.serviceCharge || p.currency === "MIXED")
    return null;
  const priced = /^(.+?)\s+\$\s*(\d{1,7}\.\d{2})$/;
  const end = lines.findIndex((s) => /^sub[ -]?total:?\s+\$/i.test(s));
  if (end < 2) return null;
  const net = amount(priced.exec(lines[end])?.[2] ?? "");
  const qtyHeader = lines
    .slice(0, end)
    .findIndex((s) => /^(?:item\s+)?qty\s+price$/i.test(s));
  const items: Bill["items"] = [];
  let options: string[] = [],
    hasOptions = false,
    first = end;
  for (let i = end - 1; i >= 0; i--) {
    if (i === qtyHeader) break;
    const row = priced.exec(lines[i]);
    if (!row) {
      // A modifier starts with a preparation or size. Reject an orphan
      // continuation or an amount that could itself be another charge.
      if (
        qtyHeader < 0 &&
        /^(?:hot|iced|cold|small|medium|large|regular|decaf)\b/i.test(
          lines[i],
        ) &&
        /^[\p{L}\p{N} &,'’.-]{2,80}$/u.test(lines[i]) &&
        !/\d[.,]\d{2}/.test(lines[i])
      ) {
        options.unshift(lines[i].replace(/\b([1-9]\d?)0z\b/gi, "$1oz"));
        if (options.length > 3) return null;
        continue;
      }
      break;
    }
    let label = row[1],
      quantity: number | undefined;
    if (qtyHeader >= 0) {
      const q = /^(.+?)\s+([1-9]\d?)$/.exec(label);
      if (!q) return null;
      label = q[1];
      quantity = Number(q[2]);
    }
    if (
      !/\p{L}{2}/u.test(label) ||
      meta.test(label) ||
      /\d[.,]\d{2}/.test(label)
    )
      return null;
    if (options.length) {
      label += ", " + options.join(", ");
      hasOptions = true;
      options = [];
    }
    items.unshift({
      description: label,
      amount: money(amount(row[2])),
      ...(quantity ? { quantity } : {}),
    });
    first = i;
  }
  if (
    options.length ||
    items.length < 2 ||
    items.length > 100 ||
    sum(items) !== net ||
    (!hasOptions && qtyHeader < 0) ||
    (qtyHeader >= 0 && first !== qtyHeader + 1) ||
    lines.slice(0, first).some((s) => priced.test(s))
  )
    return null;
  let index = end + 1,
    tax = 0,
    tip = 0;
  const taxRow = priced.exec(lines[index] ?? "");
  if (
    taxRow &&
    /^(?:sales tax|tax|\d{1,2}(?:\.\d+)?% [A-Z]{2} meals tax)$/i.test(taxRow[1])
  ) {
    tax = amount(taxRow[2]);
    index++;
  }
  const gratuity = priced.exec(lines[index] ?? "");
  if (gratuity && /^(?:tip|gratuity)$/i.test(gratuity[1])) {
    tip = amount(gratuity[2]);
    index++;
  }
  const total = priced.exec(lines[index++] ?? "");
  if (!total || !/^(?:grand )?total:?$/i.test(total[1])) return null;
  const gross = amount(total[2]);
  const tender =
    /^(?:visa\b.*?|mastercard\b.*?|a[mn]ount due:?)\s+[$S]\s*(\d+\.\d{2})$/i.exec(
      lines[index] ?? "",
    );
  if (
    !tender ||
    amount(tender[1]) !== gross ||
    net + tax + tip !== gross ||
    (p.tip && amount(p.tip) !== tip) ||
    (p.tax && amount(p.tax) !== tax)
  )
    return null;
  if (
    lines
      .slice(index + 1)
      .some((s) =>
        /\b(?:refund|amount due|balance due|total|change|charged|paid)\b/i.test(
          s,
        ),
      )
  )
    return null;
  // Keep jurisdiction-specific charges named exactly as printed.
  if (taxRow && tax && !/^(?:sales tax|tax)$/i.test(taxRow[1])) {
    items.push({ description: taxRow[1], amount: money(tax) });
    tax = 0;
  }
  return balanced({ ...p, tip: null, tax: null }, items, gross, { tax, tip });
}

// Weighted register sales can place the weight and unit price one row above
// a generic department code. The payable is neither a product nor a fee.
export function weighedDepartmentSale(p: Bill, lines: string[]): Bill | null {
  if (p.discount || p.tip || p.rounding || p.currency === "MIXED") return null;
  const start = lines.findIndex((s) => /^\d{1,4}[.]\d{1,3}\s*[x×]\s/i.test(s));
  if (
    start < 0 ||
    lines.slice(0, start).some((s) => /[$£€₱]\s*\d+[.,]\d{2}/.test(s))
  )
    return null;
  const weight = /^(\d{1,4}\.\d{1,3})\s*[x×]\s+[@0]\s*(\d{1,4}\.\d{2})$/i.exec(
    lines[start],
  );
  const dept = /^dept\s*#\s*\d+\s+\$(\d+\.\d{2})(?:T\d)?$/i.exec(
    lines[start + 1] ?? "",
  );
  const summary =
    /^subtotal\s+\$(\d+\.\d{2})\n(total[- ]tax)\s+\$(\d+\.\d{2})\ntotal\s+\$(\d+\.\d{2})\n(?:charge|visa|card)\s+\$(\d+\.\d{2})$/i.exec(
      lines.slice(start + 2, start + 6).join("\n"),
    );
  if (
    !weight ||
    !dept ||
    !summary ||
    lines
      .slice(start + 6)
      .some((s) => /\d[.,]\d{2}|\b(?:refund|void|discount|due)\b/i.test(s))
  )
    return null;
  const net = amount(summary[1]),
    tax = amount(summary[3]),
    gross = amount(summary[4]);
  const [whole, fraction] = weight[1].split(".");
  const scale = 10 ** fraction.length,
    extended = (Number(whole) * scale + Number(fraction)) * amount(weight[2]);
  if (
    Math.round(extended / scale) !== net ||
    amount(dept[1]) !== net ||
    net + tax !== gross ||
    amount(summary[5]) !== gross ||
    (p.tax && amount(p.tax) !== tax) ||
    (p.serviceCharge &&
      (amount(p.serviceCharge) !== gross ||
        !/^charge\s/i.test(lines[start + 5])))
  )
    return null;
  return balanced(
    { ...p, tax: null, serviceCharge: null },
    [
      { description: weight[1] + "x @" + weight[2], amount: money(net) },
      { description: summary[2], amount: money(tax) },
    ],
    gross,
  );
}

// UK restaurant receipts print VAT a second time under the payable.
// Its net + tax proves the merchandise subtotal; only the service fee is extra.
export function vatInclusiveMenu(p: Bill, lines: string[]): Bill | null {
  if (p.currency !== "GBP" || p.discount || p.tip || p.rounding) return null;
  const i = lines.findIndex((l) => /^subtotal:?\s+\d+\.\d{2}$/i.test(l));
  if (i < 2) return null;
  const proof =
    /^subtotal:?\s+(\d+\.\d{2})\n((\d{1,2}(?:\.\d+)?)% service charge)\s+(\d+\.\d{2})\ntotal:?\s+£\s*(\d+\.\d{2})\nsales[- ]vat vat rate vat amt total\n(\d+\.\d{2})\s+(\d+(?:\.\d+)?)%\s+(\d+\.\d{2})\s+(\d+\.\d{2})$/i.exec(
      lines.slice(i, i + 5).join("\n"),
    );
  if (!proof) return null;
  const net = amount(proof[1]),
    charge = amount(proof[4]),
    pay = amount(proof[5]),
    untaxed = amount(proof[6]),
    vat = amount(proof[8]);
  if (
    untaxed + vat !== net ||
    amount(proof[9]) !== net ||
    Math.abs((untaxed * Number(proof[7])) / 100 - vat) > 1 ||
    Math.round((net * Number(proof[3])) / 100) !== charge ||
    net + charge !== pay ||
    (p.serviceCharge && amount(p.serviceCharge) !== charge)
  )
    return null;
  // A VAT registration number can be mistaken for an additional tax.
  if (
    p.tax &&
    amount(p.tax) !== vat &&
    !lines.slice(i + 5).some((l) => {
      const reg = /^VAT:\s+\d+(?:\s+\d+)*\s+(\d{2,4})$/i.exec(l);
      return (
        reg && Number(reg[1]) === Number(p.tax) && Number(p.tax) > pay / 100
      );
    })
  )
    return null;
  if (
    lines
      .slice(i + 5)
      .some((l) => /\b(?:balance|amount due|total|refund|discount)\b/i.test(l))
  )
    return null;
  const items: Bill["items"] = [];
  for (let j = i - 1; j >= 0; j--) {
    const row = /^([1-9]\d?)\s+(.+?)\s+(\d+\.\d{2})$/.exec(lines[j]);
    if (!row) {
      if (lines.slice(0, j + 1).some((l) => /\s\d+\.\d{2}$/.test(l)))
        return null;
      break;
    }
    if (meta.test(row[2]) || !/\p{L}{2}/u.test(row[2])) return null;
    items.unshift({
      description: row[2],
      quantity: Number(row[1]),
      amount: money(amount(row[3])),
    });
  }
  if (items.length < 2 || sum(items) !== net) return null;
  return balanced(
    { ...p, tax: null, serviceCharge: null },
    [...items, { description: proof[2], amount: money(charge) }],
    pay,
  );
}

// A few tills emit the numeric tax and payable in detached boxes above
// their headings. A single B/8 substitution is defensible only when every
// numbered product reconciles to the independently printed subtotal.
export function detachedTaxMenu(p: Bill, lines: string[]): Bill | null {
  if (
    p.discount ||
    p.tip ||
    p.rounding ||
    p.serviceCharge ||
    p.currency !== "USD"
  )
    return null;
  const at = lines.findIndex((l) => /^subtotal\s+\$\d+\.\d\d$/i.test(l));
  if (
    at < 2 ||
    !/^tax$/i.test(lines[at + 2] ?? "") ||
    !/^total$/i.test(lines[at + 4] ?? "")
  )
    return null;
  const read = (s: string) => amount(/^\$(\d+\.\d{2})$/.exec(s)?.[1] ?? "");
  const net = read(lines[at].split(/\s+/).at(-1) ?? ""),
    tax = read(lines[at + 1]),
    gross = read(lines[at + 3]);
  if (
    net + tax !== gross ||
    (p.tax && amount(p.tax) !== tax) ||
    lines
      .slice(at + 5)
      .some((l) => /\b(?:due|balance|total|change|discount|refund)\b/i.test(l))
  )
    return null;
  const start = lines.findIndex((l) =>
    /^[1-9]\d?\s+.+\s+[$S][\dB]+\.\d{2}$/.test(l),
  );
  if (
    start < 0 ||
    start >= at ||
    lines.slice(0, start).some((l) => /\s[$S]\d+\.\d{2}$/.test(l))
  )
    return null;
  let confusions = 0,
    free = false;
  const items: Bill["items"] = [];
  for (const line of lines.slice(start, at)) {
    const row = /^([1-9]\d?)\s+(.+?)\s+[$S](\d{1,6}|B)\.(\d{2})$/.exec(line);
    if (row) {
      if (meta.test(row[2]) || !/\p{L}{2}/u.test(row[2])) return null;
      if (row[3] === "B") confusions++;
      items.push({
        description: row[2],
        amount: money(amount((row[3] === "B" ? "8" : row[3]) + "." + row[4])),
        quantity: Number(row[1]),
      });
      free = false;
    } else if (
      items.length &&
      /^[\p{L}][\p{L} -]+\s+\$[O0]{1,2}[.,]00$/u.test(line)
    ) {
      free = true;
    } else if (!(free && /^[a-z/]{1,4}$/.test(line))) return null;
  }
  if (
    items.length < 2 ||
    items.length > 80 ||
    confusions > 1 ||
    sum(items) !== net
  )
    return null;
  return balanced({ ...p, tax: null }, items, gross, { tax });
}

// Indented, unpriced lines under a purchased meal describe its contents.
// Use the horizontal and vertical bounds from the same OCR pass, and corroborate
// the section using its subtotal, tax, payable and actual cash returned.
export function indentedMenuBasket(
  p: Bill,
  rows: readonly { text: string; box: readonly number[] }[],
): Bill | null {
  if (p.tip || p.discount || p.rounding || p.serviceCharge) return null;
  const at = rows.findIndex((r) =>
    /^sub[. -]*total:?\s+\$\d+[.,]\d{2}$/i.test(r.text),
  );
  if (at < 3) return null;
  const text = rows.map((r) => r.text.trim());
  const summary =
    /^sub[. -]*total:?\s+\$(\d+[.,]\d{2})\n(?:sales )?tax:?\s+\$(\d+\.\d{2})\ntotal:?\s+\$(\d+\.\d{2})$/i.exec(
      text.slice(at, at + 3).join("\n"),
    );
  if (!summary) return null;
  const tender = text.slice(at + 3, at + 5);
  const cash = tender
    .map((s) =>
      /^(?:cash(?: tendered)?|next dollar):?\s+\$(\d+\.\d{2})$/i.exec(s),
    )
    .find(Boolean);
  const change = tender
    .map((s) => /^change:?\s+\$(\d+\.\d{2})$/i.exec(s))
    .find(Boolean);
  const net = amount(summary[1]),
    tax = amount(summary[2]),
    pay = amount(summary[3]);
  if (
    !cash ||
    !change ||
    amount(cash[1]) - amount(change[1]) !== pay ||
    net + tax !== pay ||
    (p.tax && amount(p.tax) !== tax)
  )
    return null;
  const order = text
    .slice(0, at)
    .map((s) => /^order\s*(?:number|unber|no\.?|#)\s*:?\s*\d+$/i.test(s))
    .lastIndexOf(true);
  if (
    order < 0 ||
    text.slice(0, order).some((s) => /\s\$?\d+[.]\d{2}$/.test(s)) ||
    text
      .slice(at + 5)
      .some((s) =>
        /\b(?:refund|void|total|balance|change|paid)\b.*\d[.]\d{2}/i.test(s),
      )
  )
    return null;
  const items: Bill["items"] = [];
  let left = 0,
    right = 0,
    previousBottom = 0,
    hasIndented = false;
  for (const { text: line, box } of rows.slice(order + 1, at)) {
    const priced = /^(.+?)\s+\$?(\d+\.\d{2})$/.exec(line);
    if (priced) {
      if (meta.test(priced[1]) || !/\p{L}{2}/u.test(priced[1])) return null;
      items.push({ description: priced[1], amount: money(amount(priced[2])) });
      left = box[0];
      right = box[2];
    } else {
      const last = items.at(-1),
        height = box[3] - box[1];
      if (
        !last ||
        !/^[\p{L}][\p{L} '\u2019&-]{1,55}$/u.test(line) ||
        meta.test(line) ||
        height <= 0 ||
        box[0] - left < 0.012 ||
        right - box[2] < 0.025 ||
        box[1] < previousBottom - height * 0.3 ||
        box[1] - previousBottom > height * 1.35 ||
        last.description.length + line.length > 230
      )
        return null;
      last.description += " " + line;
      hasIndented = true;
    }
    previousBottom = box[3];
  }
  if (!hasIndented || sum(items) !== net) return null;
  return balanced({ ...p, tax: null }, items, pay, { tax });
}
