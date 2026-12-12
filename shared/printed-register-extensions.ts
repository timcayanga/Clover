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

// A cash register may include a tax status after every line extension.
// The payable, cash and change are independent of a damaged SKU table.
export function pesoCashSettlement(rows: string[]) {
  if (rows.some(s => /\b(?:unpaid|void|refund|balance due|split tender|deposit)\b/i.test(s))) return null;
  const amount = "([0-9]+(?:,[0-9]{3})*\\.[0-9]{2})";
  const summary = new RegExp("^Total\\s+(?:Php|Ptp|₱)\\s+"+amount+"$","i");
  const cash = new RegExp("^Cash\\s+"+amount+"$","i");
  const change = new RegExp("^Change\\s+(?:Php|₱)\\s+"+amount+"$","i");
  const hits = rows.flatMap((s,i) => summary.test(s.trim()) ? [i] : []);
  if (hits.length !== 1 || !rows.some(s => /VAT REG TIN/i.test(s))) return null;
  const i = hits[0], due = rows[i].trim().match(summary)![1];
  const paid = cash.exec(rows[i+1]?.trim() ?? ""), returned = change.exec(rows[i+2]?.trim() ?? "");
  const minor = (s:string) => Math.round(Number(s.replace(/,/g,""))*100);
  return paid && returned && minor(due)>0 && minor(paid[1])-minor(returned[1]) === minor(due)
    ? (minor(due)/100).toFixed(2) : null;
}

// Pair a barcode description with the following tax-marked extended price.
// A product size in the description cannot become its price. When unit and
// extension disagree, retain the name and leave its amount open for review.
export function pesoSkuLines(rows: string[], total: string) {
  if (pesoCashSettlement(rows) !== total) return null;
  const due = rows.findIndex(row => /^total\s+(?:php|ptp|₱)\s+\d/i.test(row));
  const count = /^(?:item|[a-z]{2,4}) purchased:\s*(\d+)$/i.exec(rows[due+3] ?? "");
  const start = rows.findIndex(row => /^[\dC]\d{9,13}\s+\S/i.test(row));
  if (start < 0 || !count || +count[1] > 100) return null;
  const items: {description:string; amount:string | null}[] = [];
  const disputed: {index:number; unit:string; extension:string}[] = [];
  let units = 0;
  for (let i=start; i<due && /^[\dC]\d{9,13}\s+\S/i.test(rows[i]); i+=2) {
    const description = rows[i].replace(/^[\dC]\d{9,13}\s+/i,"").trim();
    const extension = /^(?:(\d+)\s*[x×]\s*(\d+\.\d{2})\s+)?(\d+\.\d{2})\s+[VNE]$/i.exec(rows[i+1] ?? "");
    if (!extension || !/\p{L}/u.test(description)) return null;
    const quantity = Number(extension[1] ?? 1);
    if (!quantity || quantity > 100 || Number(extension[3]) <= 0) return null;
    units += quantity;
    const valid = !extension[2] || Math.round(Number(extension[2])*100)*quantity === Math.round(Number(extension[3])*100);
    if (!valid && quantity === 1) disputed.push({index:items.length,unit:extension[2],extension:extension[3]});
    items.push({description,amount:valid ? extension[3] : null});
  }
  if (units !== +count[1] || !items.length || !items.some(item=>item.amount)) return null;
  const sum = items.reduce((n,row)=>n+Math.round(Number(row.amount)*100),0);
  const target = Math.round(Number(total)*100);
  if (items.some(row=>row.amount===null) ? sum >= target : sum !== target) return null;
  // For one unit the register prints the same price twice. A unique residue
  // can resolve different damaged digits if every digit survives in one of
  // those readings and the remaining basket has independent cash proof.
  if (disputed.length === 1 && items.filter(item => item.amount === null).length === 1 &&
      rows.some(row => /^total discount\s+0\.00$/i.test(row)) &&
      !rows.some(row => /(?:fee|surcharge|deposit|coupon|saving|service charge|rounding|tip)\b/i.test(row) || (/discount/i.test(row) && !/^total discount\s+0\.00$/i.test(row)))) {
    const {index,unit,extension} = disputed[0];
    const value = ((target-sum)/100).toFixed(2);
    const differsOnce = (s:string) => s.length === value.length &&
      [...s].filter((ch,i) => ch !== value[i]).length === 1;
    if (differsOnce(unit) && differsOnce(extension) &&
        [...value].every((ch,i) => ch === unit[i] || ch === extension[i]))
      items[index].amount = value;
  }
  return items;
}

// Till layout with tax-marked extensions and optional "unit price X count"
// on the next line. The item count, cash settlement and calendar weekday
// independently constrain a damaged total and locale.
export function countedCashRegister(rows: string[]) {
  const text = rows.join("\n");
  if (!/\bphilipp\s*ines\b/i.test(text) || !/^INVOICE\s*#/im.test(text) ||
      /\b(?:refund|unpaid|void|discount|service charge|tip|balance due|USD|HKD|SGD|CAD|AUD|EUR)\b|[$€£¥]/i.test(text)) return null;
  const stamp = rows.find(row=>/^\d{2}\/\d{2}\/\d{4}\([A-Za-z]{3}\)\s+\d{1,2}:\d{2}/.test(row));
  const date = stamp && /^(\d{2})\/(\d{2})\/(\d{4})\(([A-Za-z]{3})\)/.exec(stamp);
  if (!date) return null;
  const utc = new Date(Date.UTC(+date[3],+date[1]-1,+date[2]));
  if (utc.getUTCMonth()+1 !== +date[1] || utc.getUTCDate() !== +date[2] ||
      ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][utc.getUTCDay()].toLowerCase() !== date[4].toLowerCase()) return null;
  const start=rows.findIndex(s=>/^STAFF\s*:/i.test(s))+1;
  const end=rows.findIndex(s=>/^Total\s*\(\d+\)/i.test(s));
  if (!start || end<=start || end-start>180) return null;
  const summary=/^Total\s*\((\d+)\)\s+([\dTIlO]+\.\d{2})$/i.exec(rows[end]);
  const cash=/^CASH\s+(\d+\.\d{2})$/i.exec(rows[end+1]??"");
  const change=/^CHANGE\s+(\d+\.\d{2})$/i.exec(rows[end+2]??"");
  if (!summary || !cash || !change) return null;
  const cents=(s:string)=>Math.round(Number(s)*100);
  const target=cents(cash[1])-cents(change[1]);
  if (target<=0 || cents(summary[2].replace(/[TIl]/gi,"1").replace(/O/gi,"0"))!==target) return null;
  const items:{description:string;amount:string}[]=[];
  let units=0,sum=0;
  for (let i=start;i<end;i++) {
    const line=rows[i].trim();
    const single=/^(.+?)\s+(\d+\.\d{2})[VNE]$/i.exec(line);
    const multi=single ? null : /^(\d+\.\d{2})\s*[X×]\s*(\d+)(?:\s+(\d+\.\d{2})[VNE])?$/i.exec(rows[i+1]??"");
    if (!single && !multi) return null;
    const description=single?single[1]:line;
    if (!/\p{L}/u.test(description) || /\b(?:subtotal|cash|change|discount|payment|tender)\b/i.test(description)) return null;
    const quantity=multi?+multi[2]:1, amount=single?cents(single[2]):cents(multi![1])*quantity;
    if (!quantity || amount<=0 || (multi && multi[3] && cents(multi[3])!==amount)) return null;
    items.push({description,amount:(amount/100).toFixed(2)});
    sum+=amount; units+=quantity;
    if (multi) i++;
  }
  return units===+summary[1] && sum===target ? {currency:"PHP",date:utc.toISOString().slice(0,10),
    total:(sum/100).toFixed(2),items} : null;
}
