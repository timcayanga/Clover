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
