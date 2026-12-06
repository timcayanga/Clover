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

// Two OCR engines can disagree even when the phone could not assemble a
// complete bill. Use its spelling only with a unique matching printed price,
// a near-identical label and an independently recognized ordinary food word.
// Never use this evidence to change a price, quantity or settlement.
export function corroboratedMenuSpelling(
  description: string,
  amount: string | null,
  phoneText: string,
  lines: OpticalTextLine[],
) {
  if (
    !amount ||
    !Number.isSafeInteger(Number(amount)) ||
    Number(amount) <= 0 ||
    description.length > 100 ||
    lines.length > 350
  )
    return null;
  const words = description.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const known =
    /^(?:small|large|medium|milk|coffee|chicken|water|ayam|bakwan|tahu|teh|nasi|rice|bread|tea|juice|salad|soup)$/;
  const rows = phoneText
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const money = (s: string) => (/^\d{1,3}(?:[.,]\d{3})+$/.test(s) ? Number(s.replace(/[.,]/g, "")) : NaN);
  const matches: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const next = rows[i + 1] ?? "";
    const extension = /^(\d{1,2})\s*[x×]\s+([\d.,]+)\s+([\d.,]+)$/i.exec(next);
    const inline = /^(.+?) +(\d{1,3}(?:[.,]\d{3})+)$/.exec(rows[i]);
    const price = inline
      ? money(inline[2])
      : extension && Number(extension[1]) * money(extension[2]) === money(extension[3])
        ? money(extension[3])
        : money(next);
    if (price !== Number(amount)) continue;
    const name = (inline?.[1] ?? rows[i]).replace(/^1\s+/, "");
    const printed = name.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    if (
      printed.length !== words.length ||
      printed.length < 2 ||
      name.length > 100 ||
      !lines.some((l) => l.text.trim() === name && (l.confidence ?? 0) >= 0.75)
    )
      continue;
    const changes = printed.flatMap((word, j) => (word === words[j] ? [] : [j]));
    if (changes.length !== 1) continue;
    const j = changes[0],
      before = words[j],
      after = printed[j];
    if (
      !known.test(after) ||
      known.test(before) ||
      before.length !== after.length ||
      [...before].filter((c, k) => c !== after[k]).length !== 1
    )
      continue;
    // Preserve the server's punctuation, including variant parentheses.
    let k = 0;
    matches.push(
      description.replace(/[a-z0-9]+/gi, (word) =>
        k++ === j
          ? word === word.toUpperCase()
            ? after.toUpperCase()
            : word[0] === word[0].toUpperCase()
              ? after[0].toUpperCase() + after.slice(1)
              : after
          : word,
      ),
    );
  }
  return matches.length === 1 ? matches[0] : null;
}

// Keep numeric brand names unless the register explicitly counts one product
// and both readers agree on its quantity, price and unprefixed name.
export function repeatedRegisterCount(
  text: string,
  item: { description: string; amount: string | null; quantity?: number | null },
  local: readonly { description: string; amount: string | null }[],
) {
  const count = item.quantity;
  if (
    !count ||
    count < 2 ||
    !Number.isInteger(count) ||
    local.length !== 1 ||
    local[0].amount !== item.amount ||
    item.description !== count + " " + local[0].description ||
    !/^\p{L}/u.test(local[0].description)
  )
    return null;
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim());
  if (
    lines.filter((s) => /^total +(item|qty)\b/i.test(s)).length !== 2 ||
    !lines.some((s) => /^total +item +1$/i.test(s)) ||
    !lines.some((s) => Number(/^total +qty +(\d+)$/i.exec(s)?.[1]) === count)
  )
    return null;
  const priced = lines.filter((s) => s.startsWith(item.description + " "));
  const amount = priced[0]?.slice(item.description.length + 1);
  return priced.length === 1 &&
    /^\d{1,3}(?:[.,]\d{3})+$/.test(amount) &&
    Number(amount.replace(/[.,]/g, "")) === Number(item.amount)
    ? local[0].description
    : null;
}

// OCR sometimes reads zero as O in a stock code. Only remove the code
// when the visual reader quotes the same code, product and price separately.
export function quotedStockLabel(description: string, amount: string | null, visual: string, quote: string) {
  const prefix = /^([0-9O]{6,14}) +(.+)$/.exec(description);
  const source = /^(\d{6,14}) +(.+) +(\d{1,3}(?:[.,]\d{3})+)$/.exec(quote.trim());
  if (
    !prefix ||
    !source ||
    !prefix[1].includes("O") ||
    prefix[1].replace(/O/g, "0") !== source[1] ||
    prefix[2] !== visual ||
    source[2] !== visual ||
    !/\p{L}/u.test(visual) ||
    Number(source[3].replace(/[.,]/g, "")) !== Number(amount)
  )
    return null;
  return visual;
}

// A reader can copy the price into the name field. Recover the preceding
// stock label only when exactly one quantity × unit row supports that price.
export function nameAboveExtension(
  text: string,
  item: { description: string; amount: string | null; quantity?: number | null; unitPrice?: string | null },
) {
  const printed = /^\d{1,3}(?:[.,]\d{3})+$/;
  const value = (s: string) => Number(s.replace(/[.,]/g, ""));
  if (
    !printed.test(item.description) ||
    value(item.description) !== Number(item.amount) ||
    !item.quantity ||
    Number(item.unitPrice) * item.quantity !== Number(item.amount)
  )
    return null;
  const rows = text.split(/\r?\n/).map((s) => s.trim());
  const hits = rows.flatMap((line, i) => {
    const m = /^(\d+) +([\d.,]+) +([\d.,]+)$/.exec(line);
    return m &&
      printed.test(m[2]) &&
      printed.test(m[3]) &&
      Number(m[1]) === item.quantity &&
      value(m[2]) === Number(item.unitPrice) &&
      value(m[3]) === Number(item.amount)
      ? [i]
      : [];
  });
  if (hits.length !== 1) return null;
  const label = /^\d{4,14} +([\p{L}][\p{L}\d .&'/-]{2,80})$/u.exec(rows[hits[0] - 1] ?? "")?.[1];
  return label &&
    !/\b(?:total|subtotal|payment|change|cash|card|tax|discount|refund|balance|reference)\b/i.test(label)
    ? label
    : null;
}
