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

// Some registers delimit the basket with an order number or quantity header,
// then repeat its value in the payment summary. Numeric address and approval
// fields outside that section must never become products.
export function registerBasket(p: Bill, lines: string[]): Bill | null {
  const end = lines.findIndex((s) =>
    /^sub[ -]?total\s*:?\s+(?:(?:USD\$|\$)\s*)?\d+\.\d{2}$/i.test(s),
  );
  if (end < 2 || p.serviceCharge || p.rounding || p.discount) return null;
  const boundary = lines
    .slice(0, end)
    .map((s) =>
      /^(?:order (?:no\.?|number)\s*:\s*\d+|qty\s+(?:size\s+)?(?:item|description)\s+(?:total|amount|price))$/i.test(
        s,
      ),
    )
    .lastIndexOf(true);
  if (boundary < 0 || end - boundary > 81) return null;
  const net = amount(lines[end].match(/\d+\.\d{2}$/)![0]);
  const summary =
    /^((?:sales )?tax(?: \(\d{1,2}(?:[.%]\d*)?\))?|tip):?\s+\$?(\d+\.\d{2})\n(?:take[- ]out )?total(?: \((?:eat in|take out)\))?\s*:?\s+(?:(USD\$|\$)\s*)?(\d+\.\d{2})$/i.exec(
      lines.slice(end + 1, end + 3).join("\n"),
    );
  if (!summary || (summary[3] === "USD$" && p.currency !== "USD")) return null;
  const pay = amount(summary[4]),
    adjustment = amount(summary[2]);
  if (net + adjustment !== pay) return null;
  const footer = lines.slice(end + 3);
  const cash =
    /^cash tendered\s+\$?(\d+\.\d{2})\nchange\s+\$?(\d+\.\d{2})$/i.exec(
      footer.slice(0, 2).join("\n"),
    );
  const approved =
    footer.some((s) => /^approved$/i.test(s)) &&
    footer.some((s) => /^purchase$/i.test(s)) &&
    footer.some((s) => /^approval code\s*:\s*\w+$/i.test(s));
  const card =
    /^(?:credit|debit) card\s+\$?(\d+\.\d{2})\nchange\s+\$?0\.00$/i.exec(
      footer.slice(0, 2).join("\n"),
    );
  if (
    cash
      ? amount(cash[1]) - amount(cash[2]) !== pay
      : card
        ? amount(card[1]) !== pay
        : !approved
  )
    return null;
  if (
    footer
      .slice(cash || card ? 2 : 0)
      .some((s) =>
        /\b(?:total|balance|tax|tip|change|cash|tender)\b.*\d[.,]\d{2}/i.test(
          s,
        ),
      )
  )
    return null;
  const items: Bill["items"] = [];
  for (const line of lines.slice(boundary + 1, end)) {
    const row = /^(.+?)\s+\$?(\d+\.\d{2})$/.exec(line);
    if (
      !row ||
      !/\p{L}{2}/u.test(row[1]) ||
      meta.test(row[1]) ||
      /\d[.,]\d{2}/.test(row[1])
    )
      return null;
    const counted =
      /^qty\b/i.test(lines[boundary]) && /^(\d{1,3})\s+(.+)$/.exec(row[1]);
    if (counted && Number(counted[1]) < 1) return null;
    items.push({
      description: counted ? counted[2] : row[1],
      amount: money(amount(row[2])),
    });
  }
  if (sum(items) !== net) return null;
  const tip = summary[1].toLowerCase() === "tip" ? adjustment : 0,
    tax = adjustment - tip;
  if ((p.tip && amount(p.tip) !== tip) || (p.tax && amount(p.tax) !== tax))
    return null;
  const rate = /^(sales tax) \((\d{1,2})(%|3)\)$/i.exec(summary[1]);
  if (rate && Math.round((net * Number(rate[2])) / 100) === tax) {
    // A smudged percent sign can resemble a 3. The printed net and tax
    // independently verify the percentage before we include it in the label.
    return balanced(
      { ...p, tip: null, tax: null },
      [
        ...items,
        { description: rate[1] + " (" + rate[2] + "%)", amount: money(tax) },
      ],
      pay,
    );
  }
  return balanced({ ...p, tip: null }, items, pay, { tip, tax });
}

// A numbered-product register may wrap a description before the quantity,
// unit price and extended price. Item numbers start a block even when its
// name has digits. Only the amount at the end of the block is chargeable.
export function numberedProductBasket(p: Bill, lines: string[]): Bill | null {
  if (p.tip || p.discount || p.rounding || p.serviceCharge || p.tax)
    return null;
  const start = lines.findIndex((s) => /^description\s+amount$/i.test(s));
  const stop = lines.findIndex((s, i) => i > start && /^total\s/i.test(s));
  if (start < 0 || stop <= start + 2 || stop - start > 240) return null;
  const totalRow = /^total\s+(LE|EGP|USD|PHP|MYR|SGD|CAD|AUD|GBP|EUR)\s+(\d+[., ]\d{2})$/i.exec(lines[stop]);
  const cash = /^cash\s+-?(\d+[.,]\d{2})$/i.exec(lines[stop + 1] ?? "");
  if (!totalRow || !cash) return null;
  const currency = totalRow[1].toUpperCase();
  const saleCurrency = currency === "LE" ? "EGP" : currency;
  if (saleCurrency !== p.currency) {
    // Distinguish the account default from a competing printed currency.
    // LE on the total needs independent Egyptian context above the table.
    if (saleCurrency !== "EGP" || p.currencyWarning || p.currencyMentions?.length ||
        !lines.slice(0, start).some(row => /\b(?:Egypt|Misr|Cairo)\b|مصر/i.test(row)) ||
        lines.some(row => /(?:[$€£₱]|\b(?:USD|CAD|AUD|GBP|EUR|PHP|SAR|AED)\b)/i.test(row))) return null;
    p = { ...p, currency: saleCurrency, currencyMentions: [saleCurrency] };
  }
  const pay = amount(totalRow[2].replace(" ", "."));
  const change = /^change\s+(\d+[.,]\d{2})$/i.exec(lines[stop + 2] ?? "");
  const countAt = stop + (change ? 3 : 2);
  const printedCount = /^number of [il]tems:\s*(\d*)$/i.exec(lines[countAt] ?? "");
  // Without a change row, only exact cash and an explicit quantity certify
  // the sale. A missing count is tolerable when cash less change, every SKU
  // block and the printed total independently agree.
  if (!printedCount || (!change && !printedCount[1]) ||
      amount(cash[1]) - (change ? amount(change[1]) : 0) !== pay) return null;
  const items: Bill["items"] = [];
  let count = 0;
  for (let i = start + 1; i < stop;) {
    if (!/^item no(?:\.?\s*:|\.)\s*\d+$/i.test(lines[i++])) return null;
    const row = /^(.+?)\s+(\d+\.\d{2})(?:\s+[A-Z])?$/.exec(lines[i] ?? "");
    let name: string,
      qty = 1,
      unitPrice: string | undefined,
      extension: number;
    if (row) {
      name = row[1];
      extension = amount(row[2]);
      i++;
    } else {
      name = lines[i++] ?? "";
      let extensionRow = lines[i++] ?? "";
      // In a narrow quantity column the recognizer sometimes places the
      // quantity alone immediately above or below the rest of this SKU.
      const unitOnly = /^(?:pcs?|ea)\s*@\s*\d+\.\d{2}\s+\d+\.\d{2}(?:\s+[A-Z])?$/i;
      if (/^\d{1,3}$/.test(extensionRow) && unitOnly.test(lines[i] ?? "")) {
        extensionRow += " " + lines[i++];
      } else if (unitOnly.test(extensionRow) && /^\d{1,3}$/.test(lines[i] ?? "")) {
        extensionRow = lines[i++] + " " + extensionRow;
      }
      const ext =
        /^(\d{1,3})\s+(?:pcs?|ea)\s*@\s*(\d+\.\d{2})\s+(\d+\.\d{2})(?:\s+[A-Z])?$/i.exec(
          extensionRow,
        );
      if (!ext) return null;
      qty = Number(ext[1]);
      unitPrice = ext[2];
      extension = amount(ext[3]);
      if (qty < 1 || qty * amount(ext[2]) !== extension) return null;
    }
    if (!/\p{L}{2}/u.test(name) || meta.test(name) || /\d[.,]\d{2}/.test(name))
      return null;
    items.push({ description: name, quantity: qty, ...(unitPrice ? { unitPrice } : {}), amount: money(extension) });
    count += qty;
  }
  if (
    (!!printedCount[1] && count !== Number(printedCount[1])) ||
    sum(items) !== pay ||
    lines
      .slice(countAt + 1)
      .some((s) => /\b(?:total|change|refund|balance)\b.*\d[.,]\d{2}/i.test(s))
  )
    return null;
  return balanced(p, items, pay);
}

// Hardware and department stores print SKU, abbreviated product, a tax
// class and either the price or a separate quantity × unit-price extension.
export function wrappedSkuBasket(p: Bill, lines: string[]): Bill | null {
  const start = lines.findIndex((v) => /^sale cashier\b/i.test(v));
  const end = lines.findIndex((v) => /^subtotal\s+\d+\.\d{2}$/i.test(v));
  if (
    start < 0 ||
    end <= start + 1 ||
    end - start > 180 ||
    p.tip ||
    p.discount ||
    p.serviceCharge ||
    p.rounding
  )
    return null;
  const summary =
    /^subtotal (\d+\.\d{2})\nsales tax (\d+\.\d{2})\ntotal \$?(\d+\.\d{2})\n[x*]+\d{4}\s+(?:visa|discover|mastercard|amex)\nUSD\$\s+(\d+\.\d{2})$/i.exec(
      lines.slice(end, end + 5).join("\n"),
    );
  if (!summary || p.currency !== "USD" || summary[3] !== summary[4])
    return null;
  const net = amount(summary[1]),
    tax = amount(summary[2]),
    pay = amount(summary[3]);
  if (
    net + tax !== pay ||
    (p.tax && amount(p.tax) !== tax) ||
    lines
      .slice(end + 5)
      .some((s) =>
        /^(?:total|balance|sales tax|cash|change|refund)\b.*\d[.,]\d{2}/i.test(
          s,
        ),
      )
  )
    return null;
  const sku =
    /^(?:\d{8,14}|\d{4}-\d{3}-\d{3})\s+(.+?)\s+<[A-Z]>(?:\s+(\d+\.\d{2}))?$/;
  const items: Bill["items"] = [];
  for (let i = start + 1; i < end;) {
    const base = sku.exec(lines[i++]);
    if (!base) return null;
    const detail = lines[i++];
    if (
      !detail ||
      sku.test(detail) ||
      !/\p{L}{2}/u.test(detail) ||
      /^\d+@/.test(detail) ||
      meta.test(detail)
    )
      return null;
    let extension = base[2],
      qty = 1,
      unit: string | undefined;
    if (!extension) {
      const multi = /^(\d{1,3})\s*@\s*(\d+\.\d{2})\s+(\d+\.\d{2})$/.exec(
        lines[i++] ?? "",
      );
      if (!multi || Number(multi[1]) * amount(multi[2]) !== amount(multi[3]))
        return null;
      qty = Number(multi[1]);
      unit = multi[2];
      extension = multi[3];
    }
    if (qty < 1 || meta.test(base[1])) return null;
    items.push({
      description: detail,
      quantity: qty,
      unitPrice: unit ?? null,
      amount: extension,
    });
  }
  if (sum(items) !== net) return null;
  return balanced(p, items, pay, { tax });
}

// The card payment can be printed either side of a till summary. Treat it
// as corroboration. Retain unpriced preparation instructions with the drink.
export function cardCounterBasket(p: Bill, lines: string[]): Bill | null {
  if (p.tip || p.discount || p.serviceCharge || p.rounding) return null;
  const till = lines.findIndex((s) => /\bDrawer:\s*\d+\s+Reg:\s*\d+$/i.test(s));
  const end = lines.findIndex((s) => /^subtotal \$\d+\.\d{2}$/i.test(s));
  if (till < 0 || end <= till + 2 || end - till > 100) return null;
  const summary =
    /^subtotal \$(\d+\.\d{2})\n(tax (\d+(?:\.\d+)?)%) \$(\d+\.\d{2})\ntotal \$(\d+\.\d{2})\nchange due \$0\.00$/i.exec(
      lines.slice(end, end + 4).join("\n"),
    );
  if (!summary) return null;
  const net = amount(summary[1]),
    tax = amount(summary[4]),
    pay = amount(summary[5]);
  if (
    Math.round((net * Number(summary[3])) / 100) !== tax ||
    net + tax !== pay ||
    (p.tax && amount(p.tax) !== tax)
  )
    return null;
  const card = /^(?:visa|mastercard|amex|discover) (\d+\.\d{2})$/i;
  const payments = lines
    .slice(till + 1)
    .map((s) => card.exec(s))
    .filter((m) => m !== null);
  if (payments.length !== 1 || amount(payments[0][1]) !== pay) return null;
  const items: Bill["items"] = [];
  for (const s of lines.slice(till + 1, end)) {
    if (card.test(s) || /^X{5,}\d{0,4}$/i.test(s)) continue;
    const priced = /^(.+?)\s+(\d+\.\d{2})$/.exec(s);
    if (priced) {
      if (
        meta.test(priced[1]) ||
        !/\p{L}{2}/u.test(priced[1]) ||
        /\d[.,]\d{2}/.test(priced[1])
      )
        return null;
      items.push({ description: priced[1], amount: priced[2] });
      continue;
    }
    if (!items.length && /^(?:drive thru|[od]rder|dine in|take out)$/i.test(s))
      continue;
    if (
      items.length &&
      /^(?:decaf|no ice|extra hot|light ice|no whip|oat milk|soy milk)$/i.test(
        s,
      )
    ) {
      items[items.length - 1].description += " " + s;
      continue;
    }
    return null;
  }
  if (
    sum(items) !== net ||
    lines
      .slice(end + 4)
      .some((s) =>
        /^(?:total|balance due|refund|change due)\s+\$?\d+[.,]\d{2}/i.test(s),
      )
  )
    return null;
  return balanced(
    { ...p, tax: null },
    [...items, { description: summary[2], amount: money(tax) }],
    pay,
  );
}
