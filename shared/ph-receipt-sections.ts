/** Philippine printed receipt experiment. All coordinates are upright, normalized.
 * Review-only suggestions. A payment amount alone never proves an item table. */
import type { OpticalTextLine } from "./device-text-evidence";

export type SectionName = "merchant" | "date" | "items" | "currency" | "total";
type MoneyLine = { description: string; amount: string };
type Band = { top: number; bottom: number };
const payable =
  /^(?:sale total|grand total|total(?: invoice| amount(?: due)?| sales?| due| payable|\s*\(incl\.? VAT\))?|amount due)\s*[:.]?\s*(?:(?:PHP|[₱P])\s*)?([\d,]+\.\d{2})\s*$/i;
const header =
  /\b(?:descr[i1]pt\s*(?:t?ion|ions)|description|item name).*(?:price|amount)/i;
const end =
  /^(?:[- ]*\d+(?:[.,]\s*\d+)?\s*it[ea][mn]|sub\s*tota[l1i]|sale total|total\b|cash\b|amount due|tendered)/i;
const fee =
  /^(?:gcash(?:_[a-z0-9]+)?|maya(?:_[a-z0-9]+)?|mastercard|visa|VAT|tax|change|cash|subtotal|total|amount due|payment|invoice|accreditation|permit|serial|plate number)\b/i;
const value = (s: string) => Math.round(Number(s.replace(/,/g, "")) * 100);
const cents = (n: number) => (n / 100).toFixed(2);
function band(rows: OpticalTextLine[]): Band | null {
  if (!rows.length) return null;
  const top = Math.max(0, Math.min(...rows.map((r) => r.box[1])) - 0.008);
  const bottom = Math.min(1, Math.max(...rows.map((r) => r.box[3])) + 0.008);
  return bottom > top && bottom - top < 0.72 ? { top, bottom } : null;
}
function readDay(s: string) {
  if (/permit|valid|issued|accredit|expiry/i.test(s)) return null;
  const m =
    /\b(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})\s*(?:time\s*:\s*)?\d{1,2}:\d{2}/i.exec(
      s,
    );
  if (!m) return null;
  const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const d = new Date(Date.UTC(year, Number(m[1]) - 1, Number(m[2])));
  return year >= 1990 &&
    year <= new Date().getUTCFullYear() &&
    d.getUTCMonth() + 1 === Number(m[1]) &&
    d.getUTCDate() === Number(m[2])
    ? d.toISOString().slice(0, 10)
    : null;
}
export function pricedSectionItems(
  rows: string[],
  total: number,
): MoneyLine[] | null {
  const items: MoneyLine[] = [];
  let pending = "";
  for (const text of rows) {
    if (
      /^(?:dine[ -]?i[nh]|take[ -]?out|[-.\s]+|[-\s]*\d+(?:\.\d+)?\s*item)/i.test(
        text,
      )
    )
      continue;
    if (fee.test(text)) return null;
    const m =
      /^(.*?)\s+(?:(?:PHP|₱|P)\s*)?([\d,]+[.:-]\d{2})(?:\s*[VT])?$/i.exec(text);
    if (!m) {
      if (pending || !/\p{L}/u.test(text)) return null;
      pending = text;
      continue;
    }
    const extended = value(m[2].replace(/[:-]/, "."));
    if (!Number.isSafeInteger(extended)) return null;
    let name = m[1].replace(/\s+VAT$/i, "");
    if (pending) {
      // The next row must actually be a quantity/unit-price or pump reading.
      const raw = name.trim().replace(/·/g, " ");
      const unit =
        /^(\d+(?:\.\d+)?)\s*(?:[x@×]|L\s*[x×])\s*(?:PHP|₱|P)?\s*([\d,]+\.\d{2,3})(?:\s*P\/L)?$/i.exec(
          raw,
        ) ??
        /^\(P\s*:\s*\d+\)\s*(\d+(?:\.\d+)?)\s+PHP\s*([\d,]+\.\d{2,3})$/i.exec(
          raw,
        );
      if (
        !unit ||
        Math.abs(
          Math.round(
            Number(unit[1]) * Number(unit[2].replace(/,/g, "")) * 100,
          ) - extended,
        ) > 1
      )
        return null;
      name = pending;
      pending = "";
    } else {
      name = name.replace(/^\d+(?:\.\d+)?\s+/, "");
    }
    name = name.replace(/^\d{8,14}\s+/, "").trim();
    if (!/\p{L}/u.test(name) || fee.test(name) || /\d+\.\d\d\b/.test(name))
      return null;
    items.push({ description: name, amount: cents(extended) });
  }
  return !pending &&
    items.length &&
    items.reduce((n, i) => n + value(i.amount), 0) === total
    ? items
    : null;
}
export function phReceiptSections(input: OpticalTextLine[]) {
  const rows = [...input].sort((a, b) => a.box[1] - b.box[1]);
  const text = rows.map((r) => r.text.trim());
  const joined = text.join("\n");
  const formHeader = text.findIndex((t) =>
    /(?:qty|aty|@ty).*unit.*(?:art|amount)|articles.*(?:unit|amount)/i.test(t),
  );
  const salesBox = text.findIndex(
    (t, i) => i > formHeader && /^total\s+sa[a-z]{2,4}$/i.test(t),
  );
  const ruledForm = formHeader >= 0 && salesBox > formHeader;
  const philippineTin =
    /\bTIN\s*:?\s*\d{3}[- ]\d{3}[- ]\d{3}[- ]\d{3,5}\b/i.test(joined);
  const phInvoice =
    philippineTin &&
    /VAT.{0,8}(?:Reg|TIN)|(?:NON|NO.)[- ]VAT/i.test(joined) &&
    /invoice/i.test(joined);
  if (
    !/(?:\bTIN\b|VAT.{0,8}REG)/i.test(joined) ||
    !(
      phInvoice ||
      (ruledForm && /(?:SC.?PWD|poblacion)/i.test(joined)) ||
      /(?:\bBIR\b|\.com\.ph\b|\bPhp\s*\d|\b(?:Manila|Muntinlupa|Bulacan|Mandaluyong|Makati|Philippines|Pasig|Parañaque)\b)/i.test(
        joined,
      )
    )
  )
    return null;
  const allTotals = rows.filter((r) => payable.test(r.text.trim()));
  const finalTotals = allTotals.filter((r) => !/^total sales?\b/i.test(r.text));
  const totals = finalTotals.length ? finalTotals : allTotals;
  const values = new Set(
    totals.map((r) => value(payable.exec(r.text.trim())![1])),
  );
  const total = values.size === 1 ? [...values][0] : null;
  const headerAt = text.findIndex(
    (t) =>
      header.test(t) ||
      /(?:qty|@ty|quantity).*(?:[ei]scription|item).*(?:price|amount)/i.test(t),
  );
  // Retail EAN rows and per-litre pump extensions may have no table heading.
  const implicit = text.findIndex(
    (t, i) =>
      /^\d{8,14}\s+\p{L}/u.test(t) ||
      (i + 1 < text.length &&
        /\bL\s*[x×]\s*\d+[.]\d+\s*P\/L/i.test(text[i + 1])),
  );
  const invoice = text.findIndex((t) => /sales invoice/i.test(t));
  const afterInvoice =
    invoice >= 0 && /\sVAT\s+P[\d,]+\.\d\d$/i.test(text[invoice + 1] || "")
      ? invoice + 1
      : -1;
  const start =
    headerAt >= 0 ? headerAt + 1 : implicit >= 0 ? implicit : afterInvoice;
  const stop =
    start < 0 ? -1 : text.findIndex((t, i) => i >= start && end.test(t));
  const table = start >= 0 && stop > start ? rows.slice(start, stop) : [];
  const dateBand = rows.filter(
    (r) =>
      !/issued|permit|accredit|valid|expir/i.test(r.text) &&
      /[0-9OBIl]{1,2}[/-][0-9OBIl]{1,2}[,/-][0-9OBIl]{2,4}.*?\d{1,2}:\d{2}/i.test(
        r.text,
      ),
  );
  const dates = rows.filter((r) => readDay(r.text));
  const days = new Set(dates.map((r) => readDay(r.text)));
  const foreign =
    /(?:\b(?:USD|SGD|CAD|EUR|GBP|AUD|THB|JPY|CNY)\b\s*[\d,.]+|[\d,.]+\s*\b(?:USD|SGD|CAD|EUR|GBP|AUD|THB|JPY|CNY)\b|[$€£¥]\s*\d)/i.test(
      joined,
    );
  return {
    currency: foreign ? null : "PHP",
    total: total === null ? null : cents(total),
    date: days.size === 1 ? [...days][0] : null,
    items:
      total !== null
        ? pricedSectionItems(
            table.map((r) => r.text.trim()),
            total,
          )
        : null,
    bands: {
      merchant: band(rows.slice(0, 2)),
      items:
        ruledForm && rows[formHeader].box[3] < rows[salesBox].box[1]
          ? { top: rows[formHeader].box[3], bottom: rows[salesBox].box[1] }
          : band(table),
      date: band(dateBand),
      total: band(
        totals.length
          ? totals
          : ruledForm
            ? rows.filter((r) => /total amount [dc]ue/i.test(r.text))
            : [],
      ),
    },
  };
}

// Recover an editable basket from the printed invoice body. Native OCR often
// returns separate label and price boxes, but its word rows retain their pairing.
export function paidPesoInvoice(rows: OpticalTextLine[]) {
  if (!rows.length) return null;
  const lines = [...rows].sort((a, b) => a.box[1] - b.box[1]).map(r => r.text.trim());
  const text = lines.join("\n");
  if (!/VAT registered TIN/i.test(text) || /\b(?:refund|void|unpaid|declined|discount|balance due)\b/i.test(text))
    return null;
  const invoice = lines.findIndex(line => /^\**\s*sales invoice\s*\**$/i.test(line));
  const end = lines.findIndex(line => /^sale total\s/i.test(line));
  if (invoice < 1 || end <= invoice + 1) return null;
  const sale = /^sale total\s+P(\d+(?:,\d{3})*\.\d{2})$/i.exec(lines[end]);
  if (!sale) return null;
  const total = value(sale[1]);
  const summary = lines.slice(end + 1, end + 7);
  // Accept I for 1 only in a corroborating monetary cell. Never repair a
  // product name or derive the payable from the tender.
  const readSummary = (line: string) => {
    const m = / P([I1-9]\d{0,2}(?:[,.]\d{3})+|\d+)\.(\d{2})$/i.exec(line);
    return m ? Number(m[1].replace(/^I/i, "1").replace(/[,.]/g, "") + m[2]) : null;
  };
  const invoices = summary.filter(s => /^total invoice\s/i.test(s));
  const tenders = summary.filter(s => /^(?:cash|credit card|debit card|other CCs|paymaya|gcash|visa|mastercard)\s+P/i.test(s));
  if (invoices.length !== 1 || readSummary(invoices[0]) !== total ||
      !Number.isSafeInteger(total) || total <= 0) return null;
  const paid = tenders.length === 1 && readSummary(tenders[0]) === total;
  const body = lines.slice(invoice + 1, end);
  let items = pricedSectionItems(body, total);
  if (!items && body.length === 2) {
    const pump = /^(\d+\.\d{3})L\s*[x×]\s*(\d+\.\d{3})P\/L\s+VAT\s+P([\d,]+\.\d{2})$/i.exec(body[1]);
    const code = /^\d{1,3}\s*-\s*[A-Z][A-Z0-9 -]{1,25}$/i.test(body[0]);
    if (code && pump) {
      const unit = Number(pump[2]), quantity = Number(pump[1]);
      // A dispenser prints litres to .001 L. Allow that rounding only when
      // it is backed by the invoice total and the VAT breakdown.
      const net = summary.map(s => /^VATable sales P([\d,]+\.\d{2})$/i.exec(s)).find(Boolean);
      const vat = summary.map(s => /^VAT amount P([\d,]+\.\d{2})$/i.exec(s)).find(Boolean);
      const validPrice = /^(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}$/.test(pump[3]);
      const digits = pump[3].replace(/,/g, "");
      const payableDigits = cents(total);
      const missingDigit = !validPrice && [...payableDigits].some((ch, i) =>
        ch !== "." && payableDigits.slice(0, i) + payableDigits.slice(i + 1) === digits);
      if (((validPrice && value(pump[3]) === total) || missingDigit) && ((validPrice && paid) || (net && vat && value(net[1]) + value(vat[1]) === total)) &&
          Math.abs(quantity * unit * 100 - total) <= 0.5 + unit * 0.05)
        items = [{description: body[0], amount: cents(total)}];
    }
  }
  if (!items || !items.length) return null;
  const proof = phReceiptSections(rows);
  if (!proof?.currency || !proof.date || (proof.total && proof.total !== cents(total))) return null;
  return {total: cents(total), items, date: proof.date, currency: proof.currency, paid};
}

// SKU/department rows commonly sit immediately below a long description.
// A nearby price cannot make an identifier suffix into a purchased item.
export function hasIdentifierOnlyLabel(items: MoneyLine[], printed: string[]) {
  const key = (s: string) => s.toUpperCase().replace(/[^\p{L}\p{N}]/gu, "");
  const suffixes = new Set<string>();
  const pricedNames = new Set<string>();
  for (const row of printed) {
    const sku = /^\s*\d{8,14}\s+([\p{L}]{2,8}(?:\s+[\p{L}]{2,8})?)\s*$/u.exec(row);
    if (sku) suffixes.add(key(sku[1]));
    const priced = /^(.+?)\s+(?:PHP|₱|P)?\s*[\d,]+\.\d{2}\s*[VNE]?$/i.exec(row);
    if (priced) pricedNames.add(key(priced[1]));
  }
  return items.some(({description}) => suffixes.has(key(description)) && !pricedNames.has(key(description)));
}

// A visual reader may resolve two uncertain regions together. Keep the two
// observations separate and accept only an exact match in integer centavos.
export function reconcileSectionSuggestions(
  totalLines: string[],
  itemLines: string[],
  opticalAmounts: string[],
) {
  if (
    totalLines.length !== 1 ||
    !itemLines.length ||
    itemLines.length > 200 ||
    [...totalLines, ...itemLines].some(
      (l) => typeof l !== "string" || l.length > 320,
    )
  )
    return null;
  // Keep decimal placement. A model can repeat the same hundred-fold error in
  // both the table and total, particularly on handwritten whole-peso slips.
  const normalizeWhole = (line: string) =>
    line.replace(/(\s)([\d,]+)$/, "$1$2.00");
  const m = payable.exec(normalizeWhole(totalLines[0].trim()));
  if (!m) return null;
  const total = value(m[1]);
  if (!Number.isSafeInteger(total) || total <= 0) return null;
  const independentlyRead = opticalAmounts.some((line) => {
    const price =
      /(?:^|\s)(?:PHP\s*|₱|P)?([0-9][\d,]*(?:\.\d{2})?)\s*(?:[VT])?$/i.exec(
        line.trim(),
      );
    if (price && value(price[1]) === total) return true;
    // A short, isolated numeric box can lose one glyph to OCR. Preserve the
    // literal decimal position; never convert e.g. a printed G29 into 6.29.
    const token = line.trim().toUpperCase();
    if (
      !/^[0-9GOB]+(?:\.[0-9GOB]{2})?$/.test(token) ||
      (token.match(/[GOB]/g) || []).length !== 1 ||
      (token.match(/\d/g) || []).length < 2
    )
      return false;
    const corrected = token.replace(
      /[GOB]/g,
      (ch) => ({ G: "6", O: "0", B: "8" })[ch]!,
    );
    return value(corrected) === total;
  });
  if (!independentlyRead) return null;
  const items = pricedSectionItems(itemLines.map(normalizeWhole), total);
  return items ? { total: cents(total), items } : null;
}

// Some tills print the software provider's legal name and VAT number below
// the sale. Replace that footer name only when the store heading is followed
// by a distinct operator attribution and the document identifies a peso sale.
export function pesoStoreHeading(rows: OpticalTextLine[], merchant: string | null) {
  if (!merchant || rows.length < 6) return null;
  const lines = rows.map(row => row.text.trim());
  const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]/gu, "");
  if (!lines.some(s => /\btotal\s+(?:php|₱)\s*\d/i.test(s))) return null;
  const footer = lines.findIndex(s => /^(?:posprovider|posvendor|softwaresupplier)$/.test(key(s)));
  if (footer < 3 || !lines.slice(footer + 1, footer + 3).some(s => key(s) === key(merchant))) return null;
  const [heading, operator] = lines;
  if (!/^(?:op(?:erate)?d|owned(?: and operated)?)\s+by\s*:/i.test(operator) ||
      !/^\p{L}[\p{L} &'’.-]{2,65}$/u.test(heading) || /receipt|invoice|customer|copy|reprint/i.test(heading)) return null;
  return heading;
}

// Thermal transit tickets print route, bus and driver references next to
// fares. Only passenger rows between the route and labelled total are charges.
export function pesoTransitFare(text: string[], defaultCurrency: string) {
  if (text.length < 7 || text.length > 40 || !text.some(s => /^bus\s*:/i.test(s)) ||
      text.some(s => /\b(?:void|refund|unpaid|cancelled|sample|estimate)\b/i.test(s))) return null;
  const [merchant, stamp] = text;
  if (!/^[\p{L}][\p{L} '&.-]{2,60}$/u.test(merchant) || /receipt|ticket|terminal|driver/i.test(merchant)) return null;
  const date = /^[A-Z]?\d{6,}\s+(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(20\d{2})\s+\d{1,2}:\d{2}\b/i.exec(stamp);
  if (!date) return null;
  const first = Number(date[1]), second = Number(date[2]);
  if (first <= 12 && second <= 12 && first !== second) return null;
  const day = Math.max(first, second), month = Math.min(first, second), year = Number(date[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (year > new Date().getUTCFullYear() || parsed.getUTCDate() !== day || parsed.getUTCMonth() + 1 !== month) return null;
  const totalRow = text.findIndex(s => /^total\s/i.test(s));
  if (totalRow < 4 || !/^payment mode\s*:\s*(?:cash|card|gcash|maya)$/i.test(text[totalRow + 1] ?? "")) return null;
  const total = /^total\s+(PHP|₱|P)\s*(\d+(?:,\d{3})*\.\d{2})$/i.exec(text[totalRow]);
  if (!total || (total[1].toUpperCase() === "P" && defaultCurrency !== "PHP")) return null;
  const route = text.findIndex((s,i) => i > 1 && i < totalRow && /\p{L}\s+-\s+\p{L}/u.test(s));
  if (route < 0 || route + 1 === totalRow) return null;
  const items: MoneyLine[] = [];
  for (const line of text.slice(route + 1, totalRow)) {
    const m = /^(adult|child|senior|student|regular|pwd)\s*:\s*(\d{1,3})\s*[x×]\s*(\d+(?:,\d{3})*\.\d{2})\s*=\s*(?:₱|P(?:HP)?)?\s*=?\s*(\d+(?:,\d{3})*\.\d{2})$/i.exec(line);
    if (!m || Number(m[2]) < 1 || Number(m[2]) * value(m[3]) !== value(m[4])) return null;
    items.push({description:m[1],amount:cents(value(m[4]))});
  }
  const sum = items.reduce((n, item) => n + value(item.amount), 0);
  if (sum <= 0 || !Number.isSafeInteger(sum) || sum !== value(total[2])) return null;
  return {merchant, date:parsed.toISOString(), currency:"PHP", total:cents(sum), items};
}

// A number below the description may be a stock code, price per kilo, or
// quantity. Only the extended price carries the till's V/E tax flag.
function countedRetailTable(rows: string[]) {
  const countAt = rows.findIndex(row => /^items purchased\s*:\s*\d+$/i.test(row));
  if (countAt < 0) return null;
  const count = Number(rows[countAt].split(":")[1]);
  const items: MoneyLine[] = [];
  const heading = rows.slice(0, countAt).findIndex(row => /^item\s+price\b.*\bamount$/i.test(row));
  if (heading < 0) return null;
  for (const row of rows.slice(heading + 1, countAt)) {
    if (/^[-=\s]+$/.test(row) || /^\d{7,14}(?:\s+[\w-]{1,8}){0,3}$/.test(row)) continue;
    const match = /^(.+?\p{L}.*?)\s+(\d+(?:,\d{3})*[.,]\d{2})\s*[VE]$/iu.exec(row);
    if (!match || fee.test(match[1])) return null;
    const amount = match[2].replace(/,(\d{2})$/, ".$1");
    const minor = value(amount);
    if (!Number.isSafeInteger(minor) || minor <= 0) return null;
    items.push({description:match[1], amount:cents(minor)});
  }
  return count > 1 && count === items.length ? items : null;
}

export function pesoRetailSummary(rows: OpticalTextLine[]) {
  const text = rows.map(r => r.text.trim());
  if (!/VAT\s*reg(?:istered)?\.?\s*T[I1]N/i.test(text.join("\n")) ||
      text.some(s => /\b(?:refund|void|unpaid|declined|balance due)\b/i.test(s))) return null;
  // Till printers can put the entire amount in its own narrow column.
  const joined = text.join("\n");
  // A cash slip may omit a currency symbol. Require Philippine invoice
  // identifiers, the printed item count, and an exact tender reconciliation.
  if (/\bMIN\s*:\s*\d/i.test(joined) && /\bSI\s+No\s*:/i.test(joined) &&
      !/\b(?:USD|EUR|AUD|SGD|MYR|HKD|CAD)\b|[$€£¥]/i.test(joined)) {
    // A right-aligned negative amount can sit a little above its CHANGE
    // label in a tilted photo. Only transpose this adjacent pair after cash.
    const footer = joined.replace(/^(Cash[ \t]*:[ \t]*[\d,]+\.\d{2})\n(-[\d,]+\.\d{2})\nChange[ \t]*:$/gim,
      "$1\nChange: $2");
    const summaries = [...footer.matchAll(/^Total\s*:\s*([\d,]+\.\d{2})\s*\nCash\s*:\s*([\d,]+\.\d{2})\s*\nChange\s*:\s*(-?[\d,]+\.\d{2})$/gim)];
    if (summaries.length === 1) {
      const [, payable, tender, change] = summaries[0];
      const minor = value(payable);
      const items = countedRetailTable(text);
      if (items && minor > 0 && value(tender) - Math.abs(value(change)) === minor &&
          items.reduce((sum, row) => sum + value(row.amount), 0) === minor)
        return {total:cents(minor), items};
    }
  }
  const totals = [...joined.matchAll(/^total[ \t]+(?:PHP|₱|P)[ \t]*:?[ \t]*(?:\n[ \t]*)?(\d+(?:,\d{3})*\.\d{2})[ \t]*$/gim)];
  const paid = [...joined.matchAll(/^(?:maya|gcash|rbank|debit card|credit card)[ \t]*:?[ \t]*(?:\n[ \t]*)?(?:PHP|₱|P)?[ \t]*(\d+(?:,\d{3})*\.\d{2})[ \t]*$/gim)];
  if (totals.length !== 1 || paid.length !== 1 || totals[0].index! >= paid[0].index!) return null;
  const gross = value(totals[0][1]);
  if (!Number.isSafeInteger(gross) || gross <= 0 || value(paid[0][1]) !== gross) return null;
  const before = joined.slice(0, totals[0].index).trimEnd().split("\n");
  const reversed: MoneyLine[] = [];
  for (let i = before.length - 1; i >= 1 && /^\d{8,14}$/.test(before[i]); i -= 2) {
    const item = /^(.+?\p{L}.*?)\s+(\d+(?:,\d{3})*\.\d{2})\s+[VNE]$/iu.exec(before[i-1]);
    if (!item || fee.test(item[1])) break;
    reversed.push({description:item[1],amount:cents(value(item[2]))});
  }
  const items = reversed.length > 1 && reversed.every(i => Number(i.amount) > 0) &&
    reversed.reduce((n, i) => n + value(i.amount), 0) === gross ? reversed.reverse() : null;
  return {total:cents(gross), items};
}

// Read the two columns in print order. A fold can move a price closer to the
// weight or stock code on the next line than to its own product description.
export function countedPesoColumns(lines: OpticalTextLine[]) {
  if (lines.length < 12 || lines.length > 320) return null;
  const cells = lines.map(({text, box}) => ({text:text.trim(), x:box[0], right:box[2],
    y:(box[1] + box[3]) / 2, h:box[3] - box[1]})).sort((a,b) => a.y - b.y);
  const only = (pattern: RegExp) => {
    const found = cells.filter(c => pattern.test(c.text));
    return found.length === 1 ? found[0] : null;
  };
  const item = only(/^ite[mn]$/i), amount = only(/^a[mn]ount$/i), end = only(/^items purchased\s*:$/i);
  if (!item || !amount || !end || amount.x - item.x < .18 || end.y <= item.y ||
      Math.abs(item.y - amount.y) > Math.max(item.h, amount.h) * 2 ||
      !cells.some(c => /^qty$/i.test(c.text) && c.x > item.x && c.x < amount.x &&
        Math.abs(c.y - amount.y) < amount.h * 2)) return null;
  const countCell = cells.filter(c => /^\d{1,2}$/.test(c.text) && c.x > end.right &&
    Math.abs(c.y - end.y) < 1.3 * end.h);
  if (countCell.length !== 1) return null;
  const count = Number(countCell[0].text);
  if (count < 3 || count > 80) return null;
  const footer = cells.filter(c => c.y >= Math.min(end.y, countCell[0].y));
  function footerAmount(label: RegExp) {
    const targets = footer.filter(c => label.test(c.text));
    if (targets.length !== 1) return null;
    const target = targets[0];
    const values = footer.filter(c => /^\d+(?:,\d{3})*\.\d{2}$/.test(c.text.replace(/ /g,"")) &&
      c.x > target.right && Math.abs(c.y - target.y) < target.h * .9);
    return values.length === 1 ? value(values[0].text.replace(/ /g,"")) : null;
  }
  const total = footerAmount(/^total(?: php)?\s*:$/i);
  if (!total || total !== footerAmount(/^(?:maya|gcash)\s*:$/i)) return null;
  const middle = cells.filter(c => c.y > Math.max(item.y, amount.y) + amount.h * .45 &&
    c.y < Math.min(end.y, countCell[0].y) - end.h * .5);
  if (middle.some(c => /\b(?:refund|discount|void|subtotal|deposit|return)\b/i.test(c.text))) return null;
  const prices = middle.filter(c => /^\d+(?:,\d{3})*\.\d{2}\s*[VE€]$/i.test(c.text) &&
    Math.abs(c.right - amount.right) < .085);
  const descriptions = middle.filter(c => c.x < item.right + .025 && c.right < amount.x &&
    /\p{L}{2}/u.test(c.text) && !/^\d{6,}/.test(c.text));
  if (descriptions.length !== count || prices.length !== count) return null;
  const items = descriptions.map((label,i) => ({
    description:label.text, amount:cents(value(prices[i].text.slice(0,-1).trim())),
  }));
  if (items.reduce((s,row) => s + value(row.amount), 0) !== total) return null;
  for (let i = 0; i < count; i++) {
    const label = descriptions[i], price = prices[i];
    if (Math.abs(label.y - price.y) > Math.max(price.h,label.h) * 1.55) return null;
    const weights = middle.filter(c => c.y > label.y && c.y < (descriptions[i + 1]?.y ?? end.y) &&
      /^\d+\.\d{2}\s+\d+\.\d{3}\s*K(?:IL|G)$/i.test(c.text));
    for (const weight of weights) {
      const [rate, kilos] = weight.text.split(/\s+/);
      if (Math.round(value(rate) * parseFloat(kilos)) !== value(items[i].amount)) return null;
    }
  }
  return {total:cents(total),items};
}

// Some till rolls print the legal name twice, first in capitals. Restrict
// recovery to the first two lines and allow at most two uncertain letters.
export function repeatedCompanyHeading(rows: string[]) {
  if (rows.length < 2) return null;
  const [a,b] = rows.slice(0,2).map(s => s.trim());
  if (a !== a.toUpperCase() || !/\b(?:INC|CORP|CORPORATION)\.?$/i.test(a) ||
      !/\b(?:INC|CORP|CORPORATION)\.?$/i.test(b)) return null;
  const normalize = (s:string) => s.toUpperCase().replace(/[^A-Z0-9]/g,"");
  const x = normalize(a), y = normalize(b);
  if (x.length < 12 || x.length !== y.length) return null;
  return Array.from(x).filter((c,i) => c !== y[i]).length <= 2 ? a : null;
}

export type PieceBasket = {merchant:string;total:string; rows:{description:string; amount:string|null;detail?:string}[]};

export function printedPieceBasket(rows: string[], strip?: unknown): PieceBasket | null {
  const text = rows.join("\n");
  if (!/\bPhilippines\b/i.test(text) || !/POS Serial No/i.test(text)) return null;
  // Return-policy prose follows the fiscal section. Check reversal and
  // settlement words within the sale itself, including the tender.
  const tenderAt = rows.findIndex(row => /^(?:MAYA|GCASH)\s+PHP\b/i.test(row));
  if (tenderAt < 0 || /\b(?:refund|void|discount applied|outstanding|partial payment|unpaid)\b/i.test(rows.slice(0,tenderAt+1).join("\n"))) return null;
  const last = rows.findIndex(row => /^ITEMS PURCHASED:\s*\d+$/i.test(row));
  const first = rows.findIndex(row => /^transaction number\s*:\s*\d+$/i.test(row));
  if (first < 2 || first >= last) return null;
  const summary = rows.slice(last + 1).join("\n");
  const one = (re:RegExp) => {
    const m = [...summary.matchAll(re)];
    return m.length === 1 ? value(m[0][1]) : null;
  };
  const total = one(/^Total\s+([\d,]+\.\d{2})$/gim);
  if (!total || total !== one(/^Sales:\s*([\d,]+\.\d{2})$/gim) ||
      total !== one(/^(?:MAYA|GCASH)\s+PHP\s+([\d,]+\.\d{2})$/gim)) return null;
  const body = rows.slice(first+1,last);
  if (body.length < 4 || body.length > 140 || body.length % 2) return null;
  const basket: PieceBasket = {merchant:rows[0],total:cents(total),rows:[]};
  if (!/\p{L}{2}/u.test(basket.merchant) || /[\d:]/.test(basket.merchant) ||
      !/\b(?:inc|corp)\.?$/i.test(rows[1])) return null;
  let count = 0;
  for (let i = 0; i < body.length; i += 2) {
    const description = body[i].trim();
    if (!/\p{L}{2}/u.test(description) || fee.test(description)) return null;
    const m = /^(?:(?:(\d{1,3})\s+)?PCS?\b\s*)?(?:[*x]\s*(\d+\.\d{2})\s+)?(?:(\d+\.\d{2})\s+V[E]?)?$/i.exec(body[i+1].trim());
    if (!m || !body[i+1].trim()) return null;
    const qty = Number(m[1] ?? 1);
    if (!qty || (m[2] && (!m[3] || value(m[2])*qty !== value(m[3])))) return null;
    count += qty;
    basket.rows.push({description,amount:m[3] ?? null});
  }
  if (count !== Number(rows[last].split(":")[1])) return null;
  if (Array.isArray(strip) && strip.length <= 160 && strip.every(s => typeof s === "string" && s.length <= 240)) {
    const pairs = strip.flatMap((text:string,i:number) => {
      const price = /^(?:[0-9\s]*PCS?\s*)?(?:[*x]\s*\d+\.\d{2}\s*)?(\d+\.\d{2})\s+VE?$/i.exec(text);
      return i && price && /\p{L}{2}/u.test(strip[i-1]) ? [{description:strip[i-1] as string,amount:price[1]}] : [];
    });
    const key = (v:string) => v.toLowerCase().replace(/[^\p{L}0-9]/gu,"");
    const similar = (a:string,b:string) => {
      const x = key(a), y = key(b);
      if (x.length < 8 || Math.abs(x.length-y.length) > 3) return false;
      const chunks = new Set(Array.from({length:y.length-2},(_,i)=>y.slice(i,i+3)));
      let hits = 0;
      for (let i=0;i<x.length-2;i++) if (chunks.has(x.slice(i,i+3))) hits++;
      return hits >= .72 * (Math.max(x.length,y.length)-2);
    };
    // Incomplete strips can still corroborate a label whose extension was
    // legible on both reads. Never transfer an unanchored price by similarity.
    for (const row of basket.rows) {
      if (!row.amount) continue;
      const candidates = pairs.filter(p => p.amount === row.amount && similar(row.description,p.description));
      if (candidates.length === 1 && basket.rows.filter(r => r.amount === row.amount &&
          similar(r.description,candidates[0].description)).length === 1) row.detail=candidates[0].description;
    }
    // Position, spelling and independently printed extension must all agree.
    if (pairs.length === basket.rows.length && pairs.every((p,i) => similar(basket.rows[i].description,p.description) &&
        (!basket.rows[i].amount || p.amount === basket.rows[i].amount)) &&
        pairs.reduce((sum,p)=>sum+value(p.amount),0) === total) {
      basket.rows = basket.rows.map((row,i)=>({...row, amount:pairs[i].amount, detail:pairs[i].description}));
    }
  }
  return basket;
}

export function matchPieceBasket(basket: PieceBasket, independent: {description:string;amount:string|null}[], secondText = "") {
  // Join OCR-split words only when a separate read contains that whole word.
  const source = [secondText, ...independent.map(row => row.description)].join("\n");
  const tokens = new Set(source.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  function restoreSpacing(label: string) {
    const words = label.split(/\s+/);
    const out: string[] = [];
    for (let i=0; i<words.length; i++) {
      const next = words[i+1];
      const together = (words[i]+(next ?? "")).toLowerCase();
      if (next && together.length >= 5 && tokens.has(together) && !tokens.has(words[i].toLowerCase()) &&
          /^\p{Ll}/u.test(next)) out.push(words[i]+words[++i]);
      else out.push(words[i]);
    }
    return out.join(" ");
  }
  const key = (s:string) => s.toUpperCase().replace(/\s+PCS?$/i,"").replace(/[^\p{L}\d]/gu,"");
  const items: MoneyLine[] = [];
  for (const row of basket.rows) {
    let amount = row.amount;
    if (!amount) {
      const name = key(row.description);
      if (name.length < 5 || basket.rows.filter(r => key(r.description) === name).length !== 1) return null;
      const matches = independent.filter(r => key(r.description) === name && /^\d+\.\d{2}$/.test(r.amount ?? ""));
      if (matches.length !== 1 || !matches[0].amount) return null;
      amount = matches[0].amount;
    }
    let description = restoreSpacing(row.description);
    if (row.detail && secondText) {
      const normalize = (s:string) => s.toLowerCase().replace(/[^\p{L}\d]/gu,"");
      // Preserve original spelling unless both the close-up and the
      // separate server read contain the same replacement word.
      const words = description.split(/\s+/);
      const alternatives = restoreSpacing(row.detail).split(/\s+/);
      const prefix = alternatives.slice(0,words.length);
      if (prefix.length === words.length) {
        for (let i=0;i<words.length;i++) {
          const a = normalize(words[i]), b = normalize(prefix[i]);
          if (a.length >= 5 && a.length === b.length && tokens.has(b) && !tokens.has(a) &&
              [...a].filter((c,k)=>c!==b[k]).length===1) words[i]=prefix[i];
        }
        description = words.join(" ");
      }
    }
    items.push({description,amount});
  }
  return items.reduce((s,i) => s + value(i.amount),0) === value(basket.total) ? items : null;
}

// Some fiscal tills print an invoice identifier beside the time, and cash
// tender and zero-rated tax after the basket. Trim only the outside rows
// when both cash/change and the entire remaining basket prove the payable.
export function boundedFiscalBasket(items: {description:string;amount:string|null}[], total:string|null, rows:string[]) {
  if (!total || items.length < 3 || items.length > 150) return null;
  const end = rows.findIndex(s => /^TOTAL\s+\d+(?:,\d{3})*\.\d{2}$/i.test(s.trim()));
  if (end < 1 || !/VAT SUM[MNH]+ARY/i.test(rows.slice(end).join(" "))) return null;
  const gross = value(total);
  if (value(rows[end].trim().split(/\s+/).at(-1)!) !== gross) return null;
  const cash = rows.slice(end+1).map(s=>/^Cash\s+([\d,]+\.\d{2})$/i.exec(s)).filter(m=>!!m);
  const change = rows.slice(end+1).map(s=>/^Ch(?:ange|enga) Due\s+\(([\d,]+\.\d{2})\)$/i.exec(s)).filter(m=>!!m);
  if (cash.length !== 1 || change.length !== 1 || value(cash[0][1])-value(change[0][1]) !== gross) return null;
  let first = 0, last = items.length;
  if (/^\d{1,2}:\d{2}\s*[AP]M\s+S[I1]\s+N[O0]\.?$/i.test(items[0].description)) first++;
  while (last > first) {
    const row = items[last-1];
    if (row.amount === null) return null;
    if (/^zero\s+[a-z]+\s+a[mn]t\s*\([z2]\)$/i.test(row.description) && value(row.amount) === 0) last--;
    else if (/^t[oa]tal tender$/i.test(row.description) && value(row.amount) === value(cash[0][1])) last--;
    else break;
  }
  if (first === 0 && last === items.length) return null;
  const basket = items.slice(first,last);
  return basket.length >= 2 && basket.every(i=>i.amount && value(i.amount)>0) &&
    basket.reduce((s,i)=>s+value(i.amount!),0) === gross ? basket : null;
}
