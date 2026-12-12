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

export function pesoRetailSummary(rows: OpticalTextLine[]) {
  const text = rows.map(r => r.text.trim());
  if (!/VAT\s*reg(?:istered)?\.?\s*TIN/i.test(text.join("\n")) ||
      text.some(s => /\b(?:refund|void|unpaid|declined|balance due)\b/i.test(s))) return null;
  // Till printers can put the entire amount in its own narrow column.
  const joined = text.join("\n");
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
