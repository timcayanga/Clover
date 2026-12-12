import {
  inferReceiptLocationCurrency,
  readPrintedReceiptCurrency,
} from "./receipt-currency-evidence";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { balanced, sum, amount } from "./receipt-checked-layout";
import { meta } from "./receipt-layout-features";
import { money } from "./receipt-balanced-columns";

export function taggedGrossBasket(p: Bill, rows: string[]) {
  const end = rows.findIndex((row) => /^sub-total: \d+\.\d{2}$/i.test(row));
  if (end < 2) return null;
  const vat = /^vat (\d{1,2}(?:\.\d+)?)% (\d+\.\d{2})$/i.exec(
    rows[end + 1] ?? "",
  );
  const total = /^total ([A-Z]{3}): (\d+\.\d{2})$/i.exec(rows[end + 2] ?? "");
  if (
    !vat ||
    !total ||
    total[1] !== p.currency ||
    rows[end + 2] !== rows[end + 3]
  )
    return null;
  const net = amount(rows[end].split(": ")[1]),
    tax = amount(vat[2]),
    gross = amount(total[2]);
  if (
    Math.round((net * Number(vat[1])) / 100) !== tax ||
    net + tax !== gross ||
    (p.tax && amount(p.tax) !== tax)
  )
    return null;
  const items: Bill["items"] = [];
  for (let i = end - 1; i >= 0; i--) {
    const m = /^(\d{1,3}) (.+?) (\d{1,7}\.\d{2})T$/.exec(rows[i]);
    if (!m) break;
    if (!Number(m[1]) || !/\p{L}/u.test(m[2]) || meta.test(m[2])) return null;
    items.push({ description: m[2], quantity: Number(m[1]), amount: m[3] });
  }
  if (
    items.length < 2 ||
    sum(items) !== gross ||
    rows
      .slice(end + 4)
      .some((t) => /^(?:total|balance due|refund|change|payment)\b/i.test(t))
  )
    return null;
  return balanced({ ...p, tax: null }, items.reverse(), gross);
}

// Some restaurant registers print integer rupees and decimal quantities.
// Check every extension plus the printed quantity count and both totals.
export function restaurantRateTable(p: Bill, rows: string[]) {
  const heading = rows.findIndex((row) =>
    /^description qty (?:rt\.|rate) amount$/i.test(row),
  );
  if (heading < 0 || p.currencyMentions?.some((code) => code !== "INR"))
    return null;
  const indianTaxId = rows
    .slice(0, heading)
    .some((row) =>
      /\bGST(?:IN|\s+\w{1,4})?\s*:\s*\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]\b/i.test(
        row,
      ),
    );
  if (!indianTaxId || !["INR", "USD"].includes(p.currency)) return null;
  const items: Bill["items"] = [];
  let quantity = 0;
  for (let i = heading + 1; i < rows.length; i++) {
    const total = /^total\s+(\d+)\s+(\d{1,7}(?:\.\d{2})?)$/i.exec(rows[i]);
    if (total) {
      const net = /^net total rs\.?\s+(\d{1,7}(?:\.\d{2})?)$/i.exec(
        rows[i + 1] ?? "",
      );
      const gross = Math.round(Number(total[2]) * 100);
      if (
        !net ||
        quantity !== Number(total[1]) ||
        gross !== Math.round(Number(net[1]) * 100) ||
        items.length < 2 ||
        sum(items) !== gross
      )
        return null;
      const names = rows
        .slice(0, heading)
        .filter((row) => /^[\p{L} &'.-]+ restaurant$/iu.test(row));
      return balanced({ ...p, currency: "INR" }, items, gross, {
        merchant: names.length === 1 ? names[0] : undefined,
      });
    }
    const m =
      /^(.+?)\s+(\d{1,3}(?:\.0{1,3})?)\s+(\d{1,7}(?:\.\d{2})?)\s+(\d{1,7}(?:\.\d{2})?)$/.exec(
        rows[i],
      );
    if (!m || !/\p{L}/u.test(m[1]) || meta.test(m[1])) return null;
    const count = Number(m[2]);
    const price = Math.round(Number(m[3]) * 100);
    const extension = Math.round(Number(m[4]) * 100);
    if (!count || !price || count * price !== extension) return null;
    items.push({
      description: m[1],
      quantity: count,
      unitPrice: money(price),
      amount: money(extension),
    });
    quantity += count;
  }
  return null;
}

// Registers with tax-inclusive item prices print both a net subtotal and a
// tax summary. Validate both representations and the tender before replacing
// any candidate lines. The gross line amounts already include the tax.
export function inclusivePriceTable(p: Bill, rows: string[]) {
  const start = rows.findIndex((row) => /^Qty Item Price$/i.test(row));
  if (start < 0) return null;
  const items: Bill["items"] = [];
  let i = start + 1;
  let counted = 0;
  const pattern = /^(?:(\d{1,3}) )?(.+?) ([A-Z]{3}) (\d{1,7}\.\d{2})$/;
  while (i < rows.length) {
    const m = pattern.exec(rows[i]);
    if (!m || /^subtotal$/i.test(m[2])) break;
    if (
      (m[1] ? +m[1] !== 1 : counted === 0) ||
      m[3] !== p.currency ||
      !/\p{L}/u.test(m[2]) ||
      meta.test(m[2]) ||
      amount(m[4]) <= 0
    )
      return null;
    if (m[1]) counted++;
    let description = m[2];
    i++;
    // A priced modifier can wrap inside the name column. Never absorb
    // another priced row, heading, payment or amount into the description.
    if (!m[1] && /^[\p{L}][\p{L} -]{1,30} \d{1,3}$/u.test(rows[i] ?? "") &&
        !meta.test(rows[i])) description += " " + rows[i++];
    items.push({description, quantity: 1, amount: m[4]});
  }
  if (items.length < 2 || !/^[A-Z]{3}$/.test(p.currency)) return null;
  const printed = (label: string) => {
    const match = new RegExp(
      "^" + label + " " + p.currency + " (\\d{1,7}\\.\\d{2})$",
      "i",
    ).exec((rows[i++] ?? "").replace(/(\d),\.(\d{2})$/, "$1.$2"));
    return match ? amount(match[1]) : NaN;
  };
  const net = printed("Subtotal");
  const tax = printed("VAT(?:\\(\\d+(?:\\.\\d+)?%\\))?");
  const gross = printed("Total");
  const cash = printed("Payment - Cash");
  const change = /^Change /i.test(rows[i] ?? "") ? printed("Change") : 0;
  if (
    sum(items) !== gross ||
    net + tax !== gross ||
    cash - change !== gross ||
    (p.tax && amount(p.tax) !== tax) ||
    rows[i] !== "Products Count " + counted
  )
    return null;
  // The printed breakdown remains available in the OCR envelope.
  return balanced({ ...p, tax: null }, items, gross);
}

// In a Qty / Description / Amount table the final column is the line
// extension. Multiplying it by the first column would charge by weight twice.
export function quantityAmountTable(p: Bill, rows: string[]) {
  const heading = rows.findIndex((row) =>
    /^qty\.?\s+descript\s*ion\s+amount$/i.test(row),
  );
  if (heading < 0) return null;
  const items: Bill["items"] = [];
  for (let i = heading + 1; i < rows.length; i++) {
    const row = rows[i];
    const end = /^total\s+([A-Z]{3})\s+(\d{1,7}\.\d{2})$/i.exec(row);
    if (end) {
      const payable = amount(end[2]);
      if (
        items.length < 2 ||
        end[1].toUpperCase() !== p.currency ||
        sum(items) !== payable ||
        rows.slice(i + 1).some((t) => /^total\s/i.test(t))
      )
        return null;
      const headingName = rows[0];
      const merchant =
        heading > 1 &&
        /\b(?:supermarket|hypermarket|grocers|market)$/i.test(headingName) &&
        headingName.length < 90 &&
        !meta.test(headingName)
          ? headingName
          : undefined;
      return balanced(p, items, payable, { merchant });
    }
    const match = /^(\d{1,3}(?:\.\d{1,3})?)\s+(.+?)\s+(\d{1,7}\.\d{2})$/.exec(
      row,
    );
    if (
      !match ||
      !Number(match[1]) ||
      !amount(match[3]) ||
      !/\p{L}/u.test(match[2]) ||
      meta.test(match[2])
    )
      return null;
    // Allocation accepts whole item counts. Keep a weight as printed text.
    items.push(
      Number.isInteger(Number(match[1]))
        ? {
            description: match[2],
            quantity: Number(match[1]),
            amount: match[3],
          }
        : { description: match[1] + " " + match[2], amount: match[3] },
    );
  }
  return null;
}
// A number at the far right ends the first printed line of a menu item;
// a wrapped description may continue beneath it before the next quantity.
export function wrappedServiceTable(p: Bill, rows: string[]) {
  const end = rows.findIndex((row) => /^sub-total:\s*\d+\.\d{2}$/i.test(row));
  if (end < 2) return null;
  const service = /^SC Total:\s*(\d+\.\d{2})$/i.exec(rows[end + 1] ?? "");
  const printed = /^(?:\d{1,2}:\d{2}:\d{2} )?Total:\s*(\d+\.\d{2})$/i.exec(
    rows[end + 2] ?? "",
  );
  if (!service || !printed) return null;
  const fee = amount(service[1]),
    gross = amount(printed[1]);
  const net = amount(rows[end].split(":").at(-1)!.trim());
  if (
    !fee ||
    net + fee !== gross ||
    (p.serviceCharge && amount(p.serviceCharge) !== fee)
  )
    return null;
  const items: Bill["items"] = [];
  let continuation: string | null = null;
  for (let i = end - 1; i >= 0; i--) {
    const row = rows[i];
    const m = /^(\d{1,3}) (.+?) (\d{1,7}\.\d{2})$/.exec(row);
    if (!m) {
      if (
        continuation ||
        !/^[\p{L}][\p{L} &'/-]{1,50}$/u.test(row) ||
        meta.test(row)
      )
        break;
      continuation = row;
      continue;
    }
    if (!+m[1] || !/\p{L}/u.test(m[2]) || meta.test(m[2])) return null;
    items.push({
      description: [m[2], continuation].filter(Boolean).join(" "),
      quantity: +m[1],
      amount: m[3],
    });
    continuation = null;
  }
  if (items.length < 2 || sum(items) !== net) return null;
  items.reverse();
  // Store the charge once as a receipt line, preserving the printed label.
  items.push({ description: "SC Total", amount: service[1] });
  const names = rows
    .slice(0, 4)
    .filter((s) => /^[\p{L}][\p{L} '&-]* dining room$/iu.test(s));
  const merchant =
    names.length === 1 && /^\d+\/F\b/i.test(p.merchantName ?? "")
      ? names[0]
      : undefined;
  return balanced({ ...p, serviceCharge: null }, items, gross, { merchant });
}

// Printed rate, quantity, extension and net payable provide separate checks.
// A bill subtotal alone must never be mistaken for the final charge.
export function rateTableWithCharges(
  p: Bill,
  text: string,
  suggestSingleExtension = false,
) {
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((r) => r.trim());
  const heading = rows.findIndex((r) =>
    /^dish name (?:qty|[a@]ty)\.? rate a[mns]ount$/i.test(r),
  );
  if (heading < 0) return null;
  let i = heading + 1;
  const items: Bill["items"] = [];
  let repaired = false;
  for (; i < rows.length; i++) {
    const row =
      /^(.+?) (\d{1,3}(?:\.00)?) (\d{1,6}(?:\.\d{2})?) (\d{1,7}\.\d{2})$/.exec(
        rows[i],
      );
    if (!row) break;
    const count = Number(row[2]),
      unit = Math.round(Number(row[3]) * 100);
    if (!count || !unit || !/\p{L}/u.test(row[1]) || meta.test(row[1]))
      return null;
    if (count * unit !== amount(row[4])) {
      const expected = money(unit);
      const droppedDigit = [...expected.split(".")[0]].some(
        (_, k) => expected.slice(0, k) + expected.slice(k + 1) === row[4],
      );
      if (!suggestSingleExtension || repaired || count !== 1 || !droppedDigit)
        return null;
      repaired = true;
    }
    items.push({
      description: row[1],
      quantity: count,
      unitPrice: money(unit),
      amount: money(count * unit),
    });
  }
  const subtotal = /^ite[mn]s(?: (\d+))? bill total\s*:\s*(\d+\.\d{2})$/i.exec(
    rows[i++] ?? "",
  );
  const service =
    /^service charge\s+(?:@|0)\s*(\d+(?:\.\d+)?)\s*:?\s+(\d+\.\d{2})$/i.exec(
      rows[i++] ?? "",
    );
  const vat = /^\*?VAT\s+@?\s*(\d+(?:\.\d+)?)\s*:\s*(\d+\.\d{2})$/i.exec(
    rows[i++] ?? "",
  );
  const rounding = /^R\. Off:\s*(0\.\d{2})$/i.exec(rows[i++] ?? "");
  const total = /^i?Net To\.? Pay\s*:\s*(\d+\.\d{2})$/i.exec(rows[i++] ?? "");
  if (!subtotal || !service || !vat || !rounding || !total || !items.length)
    return null;
  const sub = amount(subtotal[2]),
    fee = amount(service[2]),
    tax = amount(vat[2]),
    round = amount(rounding[1]),
    pay = amount(total[1]);
  if (
    (subtotal[1] && Number(subtotal[1]) !== items.length) ||
    (repaired && (items.length !== 1 || subtotal[1] !== "1")) ||
    sum(items) !== sub ||
    Math.round((sub * Number(service[1])) / 100) !== fee ||
    Math.round(((sub + fee) * Number(vat[1])) / 100) !== tax ||
    sub + fee + tax + round !== pay
  )
    return null;
  // Earlier OCR can select Bill Total or the VAT percentage as the payable
  // or tax. Override only those exact competing candidates on an editable read.
  const prior =
    suggestSingleExtension && p.requiresReview
      ? {
          ...p,
          total: p.total && amount(p.total) === sub ? null : p.total,
          tax: p.tax && Number(p.tax) === Number(vat[1]) ? null : p.tax,
        }
      : p;
  const location =
    prior.currencySource === "user_default" &&
    !prior.currencyMentions?.length &&
    !readPrintedReceiptCurrency(text)
      ? inferReceiptLocationCurrency(text)
      : null;
  return balanced(
    location
      ? {
          ...prior,
          currency: location.currency,
          currencySource: "receipt_location",
        }
      : prior,
    items,
    pay,
    { fee, tax, round },
  );
}

// When faint single-unit counts disappear between the name and prices,
// the identical unit price and extension establish one charged unit.
export function unitPriceAmountTable(p: Bill, rows: string[]) {
  const start = rows.findIndex((r) =>
    /^item (?:qty|gty) (?:price|pr[i1l]ce|pnce) amount$/i.test(r),
  );
  if (start < 0) return null;
  const items: Bill["items"] = [];
  for (let i = start + 1; i < rows.length; i++) {
    const end = /^grand total\s*:\s*(?:([A-Z]{3})\s+)?(\d+\.\d{2})$/i.exec(
      rows[i],
    );
    if (end) {
      const rupees = /^\(rounded off to nearest\s*ind[i1l]?an rupee\)$/i.test(
        rows[i + 1] ?? "",
      );
      const currency = rupees ? "INR" : p.currency;
      if (
        (!rupees && end[1] !== currency) ||
        (end[1] && end[1] !== currency) ||
        (currency !== p.currency &&
          (p.currency !== "USD" || p.currencyMentions?.length)) ||
        items.length < 2 ||
        sum(items) !== amount(end[2])
      )
        return null;
      return balanced({ ...p, currency }, items, amount(end[2]));
    }
    const m = /^(.+?) (\d{1,7}\.\d{2}) (\d{1,7}\.\d{2})$/.exec(rows[i]);
    if (!m || meta.test(m[1]) || !/\p{L}/u.test(m[1])) return null;
    const quantity = /^(.+?) (\d{1,3})$/.exec(m[1]);
    const units = quantity ? Number(quantity[2]) : 1;
    if (!units || !amount(m[2]) || units * amount(m[2]) !== amount(m[3]))
      return null;
    items.push({
      description: quantity ? quantity[1] : m[1],
      quantity: units,
      unitPrice: m[2],
      amount: m[3],
    });
  }
  return null;
}

// When unit price precedes quantity, treating the rightmost quantity as a
// name suffix corrupts the basket. Both the gross and net footer must agree.
export function priceBeforeQuantityTable(p: Bill, rows: string[]) {
  const start = rows.findIndex((row) =>
    /^description (?:unit )?price (?:quantity|[qoa]ty) total$/i.test(row),
  );
  if (start < 0) return null;
  const items: Bill["items"] = [];
  const denomination = (unit: string) =>
    unit === p.currency ||
    (unit === "LE" &&
      p.currency === "EGP" &&
      rows.some((row) => /\bEgypt\b/i.test(row)));
  for (let index = start + 1; index < rows.length; index++) {
    const row = rows[index];
    const gross = /^total amount\s*:?\s+([A-Z]{2,3})\s*(\d+[.]\d{2})$/i.exec(
      row,
    );
    if (gross) {
      const net = /^net amount\s*:?\s+([A-Z]{2,3})\s*(\d+[.]\d{2})$/i.exec(
        rows[index + 1] ?? "",
      );
      if (
        !net ||
        !denomination(gross[1]) ||
        net[1] !== gross[1] ||
        net[2] !== gross[2] ||
        !items.length ||
        sum(items) !== amount(gross[2]) ||
        rows
          .slice(index + 2)
          .some((line) =>
            /^(?:grand total|balance due|discount|refund)\b.*\d/i.test(line),
          )
      )
        return null;
      return balanced(p, items, amount(gross[2]));
    }
    const entry =
      /^(.+?)\s+([A-Z]{2,3})\s*(\d+[.]\d{1,2})\s+([1-9]\d{0,2})\s+([A-Z]{2,3})\s*(\d+[.]\d{2})$/.exec(
        row,
      );
    if (!entry) return null;
    const [, description, unit, printedUnit, count, extensionUnit, extension] =
      entry;
    const unitPrice =
      printedUnit.split(".")[1].length === 1 ? printedUnit + "0" : printedUnit;
    if (
      !denomination(unit) ||
      extensionUnit !== unit ||
      meta.test(description) ||
      !/\p{L}/u.test(description) ||
      Number(count) * amount(unitPrice) !== amount(extension)
    )
      return null;
    items.push({
      description,
      quantity: Number(count),
      unitPrice,
      amount: extension,
    });
  }
  return null;
}

// Some shops print the SKU, quantity and price before the description.
// Keep wrapped descriptions together within their own priced SKU block.
export function priceAboveDescription(p: Bill, rows: string[]) {
  const start = rows.findIndex(row => /^item\s*#\s+qty\s+price$/i.test(row));
  if (start < 1 || p.currencyWarning || p.discount || p.tip || p.serviceCharge) return null;
  const end = rows.findIndex((row,i) => i > start && /^\d{1,3} unit\(s\) subtotal:/i.test(row));
  if (end < start + 3 || end - start > 160) return null;
  const subtotal = /^(\d{1,3}) unit\(s\) subtotal:\s*([\d]+\.\d{2})$/i.exec(rows[end]);
  const printed = /^receipt total:\s*(\d+\.\d{2})$/i.exec(rows[end + 2] ?? "");
  const vat = /^\d+[.]?\d*\s*[\d ]*% VAT:\s*(\d+\.\d{2})$/i.exec(rows[end + 1] ?? "");
  if (!subtotal || !printed || !vat || subtotal[2] !== printed[1] ||
      amount(vat[1]) > amount(printed[1]) || (p.tax && amount(p.tax) !== amount(vat[1])) ||
      rows.slice(end + 3).some(row => /\b(?:total|refund|due|discount)\b.*\d/i.test(row))) return null;
  const items: Bill["items"] = [];
  const sku = /^\d{4,16}\s+([1-9]\d{0,2})\s+(\d{1,7}\.\d{2})$/;
  let units = 0;
  for (let i=start+1; i<end;) {
    const entry=sku.exec(rows[i++]);
    if (!entry) return null;
    const parts: string[]=[];
    while (i < end && !sku.test(rows[i])) {
      const name=rows[i++];
      if (parts.length >= 3 || !/\p{L}/u.test(name) || name.length > 90 || meta.test(name) || /\d[.,]\d{2}\b/.test(name)) return null;
      parts.push(name);
    }
    if (!parts.length) return null;
    const quantity=Number(entry[1]);
    units+=quantity;
    items.push({description:parts.join(" "),quantity,unitPrice:entry[2],amount:money(quantity * amount(entry[2]))});
  }
  if (units !== Number(subtotal[1])) return null;
  const first=rows[0], address=rows[1];
  const inBody=items.some(item => p.merchantName && item.description.toLowerCase().includes(p.merchantName.toLowerCase()));
  const merchant = inBody && /^[\p{L}][\p{L} &'.-]{1,50}$/u.test(first) && !meta.test(first) &&
    /^\d{1,5}\s+.*\b(?:street|st|road|rd|avenue|ave|lane)\b/i.test(address) ? first : undefined;
  return balanced({...p,tax:null}, items, amount(printed[1]), {merchant});
}
