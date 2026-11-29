import type { OpticalTextLine } from "../../shared/device-text-evidence";

// Some tills print the unit price and extended amount separately, with VAT
// excluded from the stated subtotal. Reconcile both summaries before use.
export function readRegisterInvoice(evidence: OpticalTextLine[]) {
  const lines = [...evidence].sort((a,b) => a.box[1] - b.box[1]);
  const index = (label: RegExp) => lines.findIndex(line => label.test(line.text.trim()));
  const header = index(/^sales invoice$/i);
  if (lines.filter(line => /^total:$/i.test(line.text)).length !== 1 ||
      lines.some(line => /^(?:balance due|amount due|partial payment|deposit|refund|void|unpaid)\b/i.test(line.text))) return null;
  const start = index(/^item$/i);
  const end = index(/^subtotal:$/i);
  const dates = lines.filter(line => /^receipt date:/i.test(line.text));
  const dateLine = dates.length === 1 ? dates[0] : undefined;
  if (!dateLine || header < 0 || start <= header || end <= start) return null;
  const date = /^receipt date:\s*(\d{4})[.-](\d{2})[.-](\d{2})\b/i.exec(dateLine.text);
  if (!date) return null;
  const billDate = date.slice(1).join("-");
  if (Number.isNaN(Date.parse(billDate)) || new Date(billDate).toISOString().slice(0,10) !== billDate) return null;
  const columns = lines.slice(start,start+4);
  if (columns.map(c => c.text.toLowerCase()).join(" ") !== "item price qty amount") return null;
  const amountX = (columns[2].box[2] + columns[3].box[0])/2;
  const body = lines.slice(start+4,end);
  const cents = (s:string) => /^\d[\d,]*[. ]\d{2}$/.test(s) ? Number(s.replace(/[, .]/g,"")) : NaN;
  const format = (n:number) => (n/100).toFixed(2);
  const items: {description:string;amount:string}[] = [];
  let labels:string[] = [];
  for (const line of body) {
    if (line.box[0] < columns[1].box[0] - .02 && /[a-z]/i.test(line.text)) labels.push(line.text);
    if (line.box[0] < amountX) continue;
    const amount = cents(line.text);
    if (!Number.isSafeInteger(amount) || amount <= 0 || !labels.length) return null;
    items.push({description:labels.join(" · "),amount:format(amount)});
    labels = [];
  }
  if (!items.length || labels.length) return null;
  function following(at:number) {
    const next = lines[at+1];
    return at >= end && next && next.box[2] >= columns[3].box[0] ? cents(next.text) : NaN;
  }
  const subtotal = following(end), vat = following(index(/^\d+(?:\.\d+)?% VAT:$/i));
  const fee = following(index(/^service charge\s*\(/i)), total = following(index(/^total:$/i));
  const sum = items.reduce((n,item) => n+cents(item.amount),0);
  const tender = index(/^(?:GCASH(?:_HT)?|cash|visa|mastercard)$/i);
  if (tender !== index(/^total:$/i)+2 || following(tender) !== total) return null;
  if (sum !== subtotal+vat || sum+fee !== total || fee < 0) return null;
  const address = lines.findIndex(line => line.box[1] < dateLine.box[1] && /^\d+.*[a-z].*(?:st(?:reet)?|sheet|road|avenue|poblac)/i.test(line.text));
  const brand = lines[address-1];
  if (!brand || !/^[A-Z][A-Z &'.-]{3,}$/.test(brand.text) || brand.box[0] < columns[0].box[0] || brand.box[2] > columns[3].box[2]+.03) return null;
  return {merchantName:brand.text, billDate, items, subtotal:format(sum), serviceCharge:format(fee), total:format(total)};
}
