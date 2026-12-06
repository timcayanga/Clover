import type { OpticalTextLine } from "../../shared/device-text-evidence";

// A narrow printer may strand the last letter above the quantity and
// amount row. Require a unique alignment and independently priced extension.
export function joinedReceiptWord(
  description: string,
  amount: string | null,
  currency: string,
  lines: OpticalTextLine[],
) {
  if (!amount || currency !== "IDR" || !/[a-z]{4}$/.test(description) || lines.length > 350) return null;
  const heads = lines.filter((l) => l.text.trim().toLowerCase() === description.toLowerCase());
  if (heads.length !== 1) return null;
  const head = heads[0],
    h = head.box[3] - head.box[1];
  if (h <= 0 || (head.confidence ?? 0) < 0.9) return null;
  const y = (l: OpticalTextLine) => ((l.box[1] + l.box[3]) / 2 - head.box[3]) / h;
  const below = lines.filter((l) => y(l) > 0 && y(l) < 2).sort((a, b) => y(a) - y(b));
  if (below.length !== 4) return null;
  const [letter, ...prices] = below;
  if (
    !/^[a-z]$/.test(letter.text) ||
    (letter.confidence ?? 0) < 0.95 ||
    Math.abs(letter.box[0] - head.box[0]) > h / 2 ||
    y(letter) > 1 ||
    prices.some((l) => y(l) - y(letter) < 0.45 || (l.confidence ?? 0) < 0.9)
  )
    return null;
  const [qty, unit, extended] = prices.sort((a, b) => a.box[0] - b.box[0]);
  const money = (s: string) => (/^\d{1,3}(?:[.,]\d{3})+$/.test(s) ? Number(s.replace(/[.,]/g, "")) : NaN);
  if (
    !/^[1-9]\d?$/.test(qty.text) ||
    money(extended.text) !== Number(amount) ||
    Number(qty.text) * money(unit.text) !== Number(amount)
  )
    return null;
  return description + letter.text;
}

// Compare a visual label with a unique printed quantity/unit/extension row.
// Never remove a leading product number on spelling similarity alone.
export function printedExtensionLabel(
  text: string,
  item: { description: string; amount: string | null; quantity?: number | null },
) {
  const matches = [
    ...text.matchAll(
      /^[ \t]*([1-9]\d?)(x?)[ \t]+(.+?)[ \t]+@?(\d{1,3}(?:[.,]\d{3})+)[ \t]+(\d{1,3}(?:[.,]\d{3})+)[ \t]*$/gim,
    ),
  ].filter(
    ([, qty, , , unit, amount]) =>
      Number(qty) === item.quantity &&
      Number(unit.replace(/[.,]/g, "")) * Number(qty) === Number(item.amount) &&
      Number(amount.replace(/[.,]/g, "")) === Number(item.amount),
  );
  if (matches.length !== 1) return null;
  const [, qty, , printed] = matches[0];
  const label = item.description;
  // Both amounts already account for the quantity. Strip only a repeated
  // column prefix, retaining product codes and the visual spelling.
  const rest = label.startsWith(qty + " ") ? label.slice(qty.length + 1).trim() : "";
  const comparable = (s: string) => s.toLowerCase().replace(/0/g, "o");
  if (rest && comparable(rest) === comparable(printed)) return rest;
  // Uppercase I embedded between lowercase letters is a common visual
  // substitution for lowercase l. Require an independent literal reading.
  if (label !== printed && label.replace(/([a-z])I(?=[a-z])/g, "$1l") === printed) return printed;
  return null;
}

// A quantity can be misread as the product name on two-line register layouts.
// Only use an adjacent name with a distinct stock code and a unique extension.
export function quantityOnlyLabel(text:string,item:{description:string;amount:string|null;quantity?:number|null}) {
  if (!/^[1-9]\d?$/.test(item.description) || (item.quantity!=null && item.quantity!==Number(item.description))) return null;
  const rows=text.split(/\r?\n/).map(s=>s.trim());
  const hits=rows.flatMap((row,index)=>{
    const m=/^([1-9]\d?)\s+(\d{1,3}(?:[.,]\d{3})+)\s+(\d{1,3}(?:[.,]\d{3})+)$/.exec(row);
    const units=(s:string)=>Number(s.replace(/[.,]/g,""));
    return m && m[1]===item.description && units(m[2])*Number(m[1])===units(m[3]) && units(m[3])===Number(item.amount)?[index]:[];
  });
  if(hits.length!==1)return null;
  const label=/^([\p{L}][\p{L} .'-]{2,64})\s+([A-Z\d]{6,18})$/u.exec(rows[hits[0]-1]??"");
  if(!label || !/[A-Z]/.test(label[2]) || !/\d/.test(label[2]) ||
     /\b(?:invoice|receipt|cash|card|payment|tax|order no|serial|table|customer|cashier|total|reference|phone|transaction|ref)\b/i.test(label[1]))return null;
  return label[1].trim();
}

// Preserve a product variant letter dropped by the visual reader only when
// both the optical row and the local parser put it after the quantity.
export function printedVariantLabel(text:string,item:{description:string;amount:string|null;quantity?:number|null},
  local:readonly {description:string;amount:string|null}[]) {
  if (!item.quantity || !item.amount) return null;
  const candidates=local.filter(row=>row.amount===item.amount &&
    /^[A-Z] /.test(row.description) && row.description.slice(2).toLowerCase()===item.description.toLowerCase());
  if (candidates.length!==1 || local.filter(row=>row.amount===item.amount).length!==1) return null;
  const label=candidates[0].description;
  const rows=text.split(/\r?\n/).filter(row=>{
    const match=/^\s*(\d+)\s+(.+?)\s+(\d{1,3}(?:[.,]\d{3})+)\s*$/.exec(row);
    return match && Number(match[1])===item.quantity && match[2]===label &&
      Number(match[3].replace(/[.,]/g,""))===Number(item.amount);
  });
  return rows.length===1?label:null;
}

// A visual reader may remove a brand printed in the purchased product name.
// Preserve the full optical label only with matching local row, count and price.
export function printedCountSuffix(text:string,item:{description:string;amount:string|null;quantity?:number|null},
  local:readonly {description:string;amount:string|null}[]) {
  if (!item.quantity || !item.amount) return null;
  const matches=text.split(/\r?\n/).flatMap(row=>{
    const m=/^([\p{L}][\p{L} .'-]{2,80})\s+[x×]\s*(\d+)\s+(\d{1,3}(?:[.,]\d{3})+)$/iu.exec(row.trim());
    if (!m || Number(m[2])!==item.quantity || Number(m[3].replace(/[.,]/g,""))!==Number(item.amount) ||
        !m[1].toLowerCase().endsWith(" "+item.description.toLowerCase()) ||
        /\b(?:cash|total|change|tax|payment|invoice|receipt|order|table|cashier)\b/i.test(m[1])) return [];
    const full=row.trim().slice(0,-m[3].length).trim();
    return local.some(i=>i.description===full && i.amount===item.amount)?[m[1].trim()]:[];
  });
  return matches.length===1?matches[0]:null;
}

// Normalize a printed Indonesian restaurant tax already included as a row.
// Require agreement with the summary and rate to avoid counting that tax twice.
export function printedRestaurantTax(label:string,amount:string|null,subtotal:string|null,tax:string|null,total:string|null) {
  const m=/^PB[- ]?1\s+(\d{1,2}(?:[.,]\d{1,2})?)\s*%$/i.exec(label.trim());
  if (!m || !amount || Number(amount)<=0 || Number(amount)!==Number(tax) ||
      Number(subtotal)+Number(tax)!==Number(total)) return false;
  return Math.round(Number(subtotal)*Number(m[1].replace(",","."))/100)===Number(tax);
}

// A zero-price quantity printed above a named free purchase is metadata,
// even if the visual reader emitted a separate row for it.
export function collapseFreeCount(text:string, raw:Record<string,unknown>) {
  if(!Array.isArray(raw.line_items))return raw;
  const rows=text.split(/\r?\n/).map(s=>s.trim().replace(/\s+/g," ").toLowerCase());
  let changed=false;
  const items=raw.line_items.flatMap((item,index,all)=>{
    const match=/^([1-9]\d?)[x×]$/i.exec(item?.description);
    const next=all[index+1];
    if(!match || item.amount!==0 || item.quantity!==Number(match[1]) || next?.amount!==0 ||
       !/^free\s+\p{L}/iu.test(next.description) || (next.quantity!=null && next.quantity!==item.quantity))return [item];
    const hits=rows.filter((row,i)=>row===match[1]+"x @0 0" && rows[i+1]===next.description.toLowerCase());
    if(hits.length!==1)return [item];
    changed=true;
    return [];
  });
  return changed?{...raw,line_items:items}:raw;
}

// A single counted register row may be mistaken for a merchant heading.
// Recover only a matching printed label followed by a stock reference,
// unit price, zero discount and identical extension.
export function registerProduct(text:string,name:string|null,items:readonly {description:string;amount:string|null}[]) {
  if(!name || items.length!==1 || items[0].description!=="1")return null;
  const match=/^([\p{L}0 .'-]+?)\s+\/\s+([a-z\d]{6,18})\r?\n(\d{1,3}(?:[.,]\d{3})+)\s+0[.,]00\s+\3$/imu.exec(text);
  const key=(s:string)=>s.toLowerCase().replace(/0/g,"o");
  return match && /[a-z]/i.test(match[2]) && /\d/.test(match[2]) &&
    key(match[1])===key(name) && Number(match[3].replace(/[.,]/g,""))===Number(items[0].amount) ? name:null;
}
