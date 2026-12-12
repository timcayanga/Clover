// PHP registers with quantity, unit price and extended price on each row.
// The count below the table is the sum of units, not the number of products.
export function printedRegisterExtensions(rows: string[]) {
  const lines = rows.map(row => row.trim());
  if (!lines.some(row => /^sales invoice$/i.test(row)) ||
      lines.some(row => /\b(?:refunded|void|discount|unpaid|outstanding)\b/i.test(row))) return null;
  const countIndex = lines.findIndex(row => /^\d+\s+Item(?:\(s\)|s\)?)$/i.test(row));
  if (countIndex < 2) return null;
  const count = Number.parseInt(lines[countIndex], 10);
  const summary = lines.slice(countIndex + 1, countIndex + 4);
  const total = /^TOTAL DUE PHP\s+([\d,]+\.\d{2})$/i.exec(summary[0] ?? "");
  const cash = /^CASH\s+(\d+,\d{2}|[\d,]+\.\d{2})$/i.exec(summary[1] ?? "");
  const change = /^CHANGE PHP\s+([\d,]+\.\d{2})$/i.exec(summary[2] ?? "");
  const cents = (s: string) => Math.round(Number(s.replace(/,/g, "")) * 100);
  if (!total || !cash || !change || cents(total[1]) <= 0 ||
      cents(cash[1].replace(/^(\d+),(\d{2})$/, "$1.$2")) - cents(change[1]) !== cents(total[1])) return null;
  const timestamp = /^(\d{2})\/(\d{2})\/(\d{4})\s+\d{1,2}:\d{2}\b/;
  const start = lines.findIndex(row => timestamp.test(row));
  if (start < 1 || start >= countIndex - 1 || countIndex - start > 150) return null;
  const date = timestamp.exec(lines[start])!;
  // The printed timestamp must disambiguate the month and day.
  if (+date[2] <= 12 || +date[1] < 1 || +date[1] > 12 || +date[3] < 1990 ||
      +date[3] > new Date().getUTCFullYear() ||
      new Date(Date.UTC(+date[3], +date[1] - 1, +date[2])).getUTCDate() !== +date[2]) return null;
  const items: {description: string; amount: string}[] = [];
  let units = 0, sum = 0;
  for (const row of lines.slice(start + 1, countIndex)) {
    const m = /^(?:(\d{1,3})\s+)?(.+?)\s+([@iIÖ])?\s*(\d+(?:\.\d{1,2})?)\s+(\d+\.\d{2})$/.exec(row);
    if (!m || !/\p{L}/u.test(m[2])) return null;
    const qty = Number(m[1] ?? 1), price = cents(m[4]), extended = cents(m[5]);
    // A missing quantity needs a printed unit marker. A missing marker
    // needs a quantity. Both are independently checked against the count.
    if ((!m[1] && !m[3]) || qty < 1 || price <= 0 || qty * price !== extended) return null;
    units += qty;
    sum += extended;
    items.push({description:m[2], amount:m[5]});
  }
  if (units !== count || sum !== cents(total[1])) return null;
  const [brand, repeatedBrand] = lines;
  const merchant = brand === repeatedBrand && /^[\p{L}][\p{L} .&'-]{2,65}$/u.test(brand) &&
    !/invoice|receipt|branch|subtotal|welcome|copy|customer/i.test(brand) ? brand : null;
  return {merchant, date:`${date[3]}-${date[1]}-${date[2]}`, currency:"PHP",
    total:(sum/100).toFixed(2), items};
}

// A quantity heading makes the first integer the number sold. Keep the
// extended price, even on slips that don't print a separate unit price.
export function printedCashSale(rows: string[]) {
  const head = rows.findIndex(row => /^QTY\s+CODE\s*\/\s*NAME\s+AMT$/i.test(row));
  const stop = rows.findIndex(row => /^PAYMENT DETAILS$/i.test(row));
  if (head < 1 || stop <= head + 1 || stop - head > 100 ||
      !rows.slice(stop + 1, stop + 3).some(row => /^PAYMENT MODE[.:]?\s+CASH$/i.test(row)) ||
      rows.some(row => /\b(?:unpaid|refund|void|discount|service charge|deposit)\b/i.test(row))) return null;
  const summary = rows.slice(stop + 1);
  function money(label: RegExp) {
    const hits = summary.map(s => label.exec(s)).filter(match => match !== null);
    return hits.length === 1 ? Math.round(Number(hits[0][1].replace(/,/g,"")) * 100) : NaN;
  }
  const total = money(/^TOTAL SALES\s+([\d,]+\.\d{2})$/i);
  if (!(total > 0) || money(/^CASH\s+([\d,]+\.\d{2})$/i) -
      money(/^CHANGE\s+([\d,]+\.\d{2})$/i) !== total) return null;
  const items: {description:string;amount:string}[] = [];
  for (const row of rows.slice(head + 1, stop)) {
    const item = /^(\d{1,3})\s+(.+?)\s+(\d+\.[0-9CO]{2})$/i.exec(row);
    if (!item || +item[1] < 1 || !/\p{L}/u.test(item[2])) return null;
    // Repair a round glyph only inside the decimal part of a price. Require
    // both the printed payable and settlement to verify the corrected sum.
    const amount = item[3].replace(/[CO]/gi,"0");
    if (+amount <= 0) return null;
    items.push({description:item[2],amount});
  }
  return items.reduce((sum, item) => sum + Math.round(+item.amount * 100), 0) === total
    ? {total:(total / 100).toFixed(2),items} : null;
}
