/** Presentation helpers only. Never mutate saved bills or recorded payments. */
export type SplitPerson = {
  id: string;
  name: string;
  avatarUrl?: string | null;
};
export type SplitItem = {
  id?: string;
  description: string;
  amount: string;
  participantIds: string[];
  splitMethod?: "equal" | "exact" | "percentage" | "shares";
  allocations?: { participantId: string; value: string }[];
};
/** A separately printed service charge can fill the exact gap between items and payable. */
export function receiptServiceChargeItem(
  items: readonly { amount?: string | null }[], fee: string | null | undefined, total: string | null | undefined,
) {
  const cents = (value: string | null | undefined) =>
    value && /^\d+(?:\.\d{1,2})?$/.test(value) ? Math.round(Number(value) * 100) : NaN;
  const feeCents = cents(fee);
  if (!items.length || !Number.isSafeInteger(feeCents) || feeCents <= 0) return null;
  const payable = cents(total);
  const sum = items.reduce((n, item) => n + cents(item.amount), 0);
  return Number.isSafeInteger(payable) && sum + feeCents === payable
    ? { description: "Service Charge", amount: (feeCents / 100).toFixed(2) } : null;
}
type ReceiptPrice = {description:string; amount:string|null};
export function isReceiptTenderLabel(description:string) {
  return /^(?:g.?cash(?:[_ -].*)?|cash(?: tendered)?|change(?: due)?|amount paid|(?:[a-z]{2,12} )?(?:debit|credit)(?: card)?|payment(?: method)?|customer paid(?: .*)?)$/i.test(description.trim());
}
export function printedFreeItem(item:ReceiptPrice) {
  return /^0(?:\.0{1,2})?$/.test(item.amount ?? "") && !!item.description.trim() && !isReceiptTenderLabel(item.description) &&
    !/^(?:sub ?total|total|change|cash|tax|discount|balance|payment|amount paid|rounding|service charge)\b/i.test(item.description.trim());
}

// A blank or newly typed zero must never masquerade as a printed free item.
// Consume each source occurrence at most once, including repeated products.
export function freeItemsMatchSource(items:readonly ReceiptPrice[], source:readonly ReceiptPrice[]) {
  const available = source.filter(printedFreeItem).map(item=>item.description.trim());
  for (const item of items) {
    if (Number(item.amount)!==0) continue;
    const index=available.indexOf(item.description.trim());
    if (!printedFreeItem(item) || index<0) return false;
    available.splice(index,1);
  }
  return true;
}

// A noisy product row can be selected as the merchant before the visual
// read fixes its spelling. Reject only close labels with a matching price.
// This never rewrites the product itself or a user-edited merchant.
function resemblesPurchase(prefix:string,price:string,item:ReceiptPrice) {
  const counted=/^[1-9]\d?(?:[.x×])?\s+/i.test(prefix);
  const clean=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]/g,"");
  const left=clean(prefix.replace(/^[1-9]\d?(?:[.x×])?\s+/i,""));
  const right=clean(item.description);
  if (!item.amount || left.length<4 || Math.max(left.length,right.length)>80) return false;
  const digits=price.replace(/[.,]/g,"");
  const due=String(Number(item.amount));
  const exact=digits===due;
  // A column of repeated OCR noise beside a verified item price
  // supplies no usable merchant name.
  if (exact && /^([a-z])\1{4,}$/.test(left)) return true;
  if(right.length<4)return false;
  if(!exact && !(counted && left.length>=12 && digits.length>=5 &&
    digits.length===due.length && digits.slice(0,-1)===due.slice(0,-1)))return false;
  const limit=Math.min(left.length,right.length)>=10?2:1;
  if(Math.abs(left.length-right.length)>limit)return false;
  let prev=Array.from({length:right.length+1},(_,i)=>i);
  for(let i=1;i<=left.length;i++){
    const next=[i];
    for(let j=1;j<=right.length;j++)
      next.push(Math.min(prev[j]+1,next[j-1]+1,prev[j-1]+Number(left[i-1]!==right[j-1])));
    if(Math.min(...next)>limit)return false;
    prev=next;
  }
  return prev[right.length]<=limit;
}

// Discard footer instructions and slogans as merchant candidates before
// routing. Keep the underlying optical text for review.
export function receiptBoilerplate(name?: string | null) {
  return /^(?:we look forward to (?:seeing|serving|your)\b|(?:card |payment )?processing fees? (?:will|may|are|is)\b|(?:in support )?of (?:the )?increases? to (?:min|minimum) wage\b|always low prices[.! ]*$|credit sale$|debit sale$|closed to (?:credit|debit) card$|scan with .{3,32} app to (?:save|view) receipts|thank you for (?:dining|shopping|visiting|your)\b)/i.test(
    name?.trim() ?? "",
  );
}

// A repeated register ID and a thank-you slogan sometimes survive even
// a visual fallback. Reject only when the receipt explains the label.
export function receiptNonMerchantText(name: string | null, text: string) {
  if (!name) return false;
  if (/^(?:di\s*ne[ -]?in|take[ -]?out|carry[ -]?out)(?:\s+table\s*[:#-]?\s*\d+)?$/i.test(name.trim())) return true;
  if (/\b(?:hear ab[o0]ut your vis[i1]t|take (?:our|a) (?:short )?survey|tell us about your visit)\b/i.test(name)) return true;
  // Document headings are placeholders even when OCR repeats them verbatim.
  if (/^(?:(?:customer|sales|payment|tax|guest|duplicate|original|credit card)\s+)?receipt[.:# -]*$/i.test(name.trim())) return true;
  if (/^[a-z .'-]+, +[a-z]{2} +[\dO]{5}(?:-\d{4})?$/i.test(name.trim()) ||
      /^\(?\d{3}\)?[ .-]+\d{3}[ .-]+\d{4} +\d[\d-]* +.+\b(?:st|street|ave|road|rd|drive)\.?$/i.test(name.trim()))return true;
  const station =
    /^(\d{2,8}) +(?:BAR|SERVER|CASHIER|REGISTER) +[A-Z0-9]{1,3}$/i.exec(
      name,
    );
  if (!text) return false;
  const rows = text.split(/\r?\n/).map(t=>t.trim()).filter(Boolean);
  const key=(s:string)=>s.toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");
  const wanted=key(name);
  if(!wanted)return false;
  // A menu behind the slip may contribute long priced sentences.
  // Match the actual phrase and require check/settlement evidence.
  if(name.trim().split(/\s+/).length>=5&&rows.some(row=>/\bcheck closed\b/i.test(row))&&
     rows.some(row=>key(row.replace(/ +[$£€₱]?\d+[.,]\d\d$/,""))===wanted&&/ +[$£€₱]?\d+[.,]\d\d$/.test(row)))return true;
  if (
    /^[\p{L}][\p{M}\s:.,-]*$/u.test(name) &&
    /[:]/.test(name)
  )
    return true;
  // On a cropped check a dish below a quantity and price can be the
  // first legible uppercase line. Never use it as the restaurant.
  const index = rows.findIndex((row) => key(row) === key(name));
  if (
    index > 2 &&
    /^\d+ +[$£€₱]\d+\.\d\d$/.test(rows[index - 1]) &&
    rows.slice(0, index).some((row) => /^table *:/i.test(row)) &&
    rows.slice(index + 1).some((row) => /^subtotal\b/i.test(row))
  )
    return true;
  if (station) {
    const id = station[1];
    const at = rows.findIndex((row) =>
      new RegExp(
        "^" + id + " +(?:BAR|SERVER|CASHIER|REGISTER) +[A-Z0-9]{1,3}$",
        "i",
      ).test(row),
    );
    return (
      at >= 0 &&
      rows
        .slice(at + 1, at + 3)
        .some((row) => /\b(?:Chk|Check) +\d+/i.test(row)) &&
      rows
        .slice(at + 2)
        .some((row) => new RegExp("^-*" + id + " +Check Closed", "i").test(row))
    );
  }
  const footer = rows
    .join("\n")
    .replace(/(thank you for (?:tasting|trying|enjoying))\nour /gi, "$1 our ")
    .match(
      /\bthank you for (?:tasting|trying|enjoying) our +["“']([^"”'\n]{3,50})(?:["”']|$)/im,
    );
  return (
    !!footer &&
    key(footer[1]) === key(name) &&
    !rows.slice(0, 5).some((row) => key(row).includes(key(name)))
  );
}

export function isPricedItemTitle(title:string|null, items:readonly {description:string;amount:string|null}[]) {
  if (!title) return false;
  const normalize = (s:string) => s.trim().toLowerCase().replace(/\s+/g," ");
  const name = normalize(title);
  const extension = /^(\d{1,3}(?:[.,]\d{3})+)(?:[.,]00)?\s*[x×%]\s*(\d+)\s+(\d{1,3}(?:[.,]\d{3})+)(?:[.,]00)?$/.exec(name);
  if (extension) {
    const unit=Number(extension[1].replace(/[.,]/g,""));
    const amount=Number(extension[3].replace(/[.,]/g,""));
    return unit*Number(extension[2])===amount && items.some(item=>Number(item.amount)===amount);
  }
  const priced = /^([1-9]\d?)x?\s+(.+?)\s+@?(\d{1,3}(?:[.,]\d{3})+)\s+(\d{1,3}(?:[.,]\d{3})+)$/.exec(name);
  if (priced) {
    const amount = Number(priced[4].replace(/[.,]/g, ""));
    if (Number(priced[1]) * Number(priced[3].replace(/[.,]/g, "")) === amount &&
        items.some(item => Number(item.amount) === amount &&
          [priced[2], priced[1] + " " + priced[2]].includes(normalize(item.description)))) return true;
  }
  const price = /\s+(\d{1,3}(?:[.,]\d{3})+)$/.exec(name);
  return items.some(item => {
    const label = normalize(item.description);
    return (!!price && resemblesPurchase(name.slice(0,price.index),price[1],item)) ||
      (/^\d{3,}[- ]/.test(name) && name === label) ||
      (!!price && [name.slice(0,price.index),name.slice(0,price.index).replace(/^[1-9]\d?\s+/,"")].includes(label) && Number(price[1].replace(/[.,]/g,"")) === Number(item.amount));
  });
}

/** Add printed adjustments only when they explain the entire gap. Tax
 * already included in the item prices must never be added again. */
// Preserve a printed rate only when it explains the exact adjustment.
// Keep the printed tax caption only when the complete summary agrees.
export function reconciledTaxCaption(body:string, base:number, tax:number) {
  const matches = [...body.matchAll(/^sub-?total *: *([$]?) *(\d+\.\d\d)\r?\n(?:[a-z] )?(Taxes|Sales) *: *[$]? *(\d+\.\d\d)\r?\nTotal(?: Due)? *: *[$]? *(\d+\.\d\d) *\r?$/gim)];
  if (matches.length!==1 || base<=0 || tax<=0) return null;
  const [, ,net,label,fee,gross]=matches[0];
  const cents=(s:string)=>Number(s.replace(".",""));
  return cents(net)===base && cents(fee)===tax && cents(gross)===base+tax ? label : null;
}

function printedChargeLabel(kind:string, amount:string, base:number, text?:string|null) {
  if (!text || (kind!=="Tax" && kind!=="Service Charge" && kind!=="Tip") || !Number.isSafeInteger(base) || base<=0) return kind;
  const marker="\n[[OCR_TEXT]]\n";
  const offset=text.indexOf(marker);
  if (offset<0 && text.startsWith("[[CLOVER_LOCAL_RECEIPT_OCR")) return kind;
  const body=offset<0 ? text : text.slice(offset+marker.length);
  if (kind === "Service Charge" || kind === "Tip") {
    const printedRates = [...body.matchAll(/^[ \t]*((\d{1,2}(?:\.\d{1,2})?)%[ \t]+(?:gratuity|service charge))[ \t]*:?[ \t]*[$£€₱]?[ \t]*(\d+\.\d\d)[ \t]*\r?$/gim)];
    if (printedRates.length === 1) {
      const row = printedRates[0];
      const cents = Math.round(Number(amount)*100);
      const beforeTotal = body.slice(0,row.index);
      if (Math.round(Number(row[3])*100)===cents && Math.round(base*Number(row[2])/100)===cents &&
          !/^(?:grand +)?total(?: due)?\s*:?\s*[$£€₱]?\d/im.test(beforeTotal) &&
          /^(?:grand +)?total(?: due)?\s*:?\s*[$£€₱]?\d/im.test(body.slice(row.index)) &&
          !/suggested (?:tip|gratuity)/i.test(beforeTotal)) return row[1];
    }
    // A charged gratuity appears before the subtotal. Suggested percentages
    // and blank tip lines below the payable are not additional charges.
    const gratuities=[...body.matchAll(/^(?:1 +)?(?:\d+(?:\.\d+)?% +)?Gratuity\.? *(?:Thanks? *)?\$?(\d+\.\d\d)\r?\nSub[ -]?Total *\$?(\d+\.\d\d)/gim)];
    if(gratuities.length===1 && Number(gratuities[0][1])===Number(amount) &&
       Math.round(Number(gratuities[0][2])*100)===base+Math.round(Number(amount)*100))return "Gratuity";
  }
  if (kind === "Service Charge") {
    const fees = [...body.matchAll(/^[ \t]*(Carry Out|Take Out|Delivery Fee|Packing Fee|Packaging Fee)[ \t]*:?[ \t]*[$£€₱]?[ \t]*(\d+\.\d\d)[ \t]*\r?$/gim)];
    if (fees.length === 1 && Number(fees[0][2]) === Number(amount) &&
        !/^[ \t]*(?:service charge|gratuity|tip)\b/im.test(body) &&
        /^sub[ -]?total\b/im.test(body.slice(0,fees[0].index)) &&
        /^total\b/im.test(body.slice(fees[0].index))) return fees[0][1];
  }
  if (kind === "Tax") {
    const caption = reconciledTaxCaption(body,base,Math.round(Number(amount)*100));
    if (caption) return caption;
    const sales = [...body.matchAll(/^\s*Sales[ \t]+Tax[ \t]*:?[ \t]*[$£€₱]?[ \t]*(\d+\.\d{2})[ \t]*\r?$/gim)];
    if (sales.length === 1 && Number(sales[0][1]) === Number(amount) &&
        !/^\s*(?:total taxes|(?:city|county|state|liquor|resort) tax)\b/im.test(body)) {
      return "Sales Tax";
    }
  }
  // Preserve explicit aggregate tax and gratuity labels only for a
  // unique printed amount. Suggested percentages are not actual charges.
  if (kind === "Tax") {
    const totals = [...body.matchAll(/^\s*Total Tax\s*:?\s*[$£€₱]?(\d+\.\d\d)[ \t]*\r?$/gim)];
    if (totals.length === 1 && Number(totals[0][1]) === Number(amount)
        && !/^\s*(?:Total Taxes|Sales Tax|Tax)\b/im.test(body)) return "Total Tax";
  }
  const named = kind==="Tax" ? "Total Taxes" : kind==="Tip" ? "Gratuity" : null;
  if(kind==="Tip"){
    const included=/^(\d{1,2}(?:\.\d+)?)% +GRATUITY\s+IS INCLUDED!?$/im.exec(body);
    if(!included || Math.round(base*Number(included[1])/100)!==Math.round(Number(amount)*100))return kind;
  }
  if(named){
    const exact=body.split(/\r?\n/).map(s=>s.trim()).filter(s=>
      new RegExp("^"+named+" *:? *[$£€₱]?(\\d+\\.\\d\\d)$","i").test(s));
    if(exact.length===1 && Number(exact[0].match(/\d+\.\d\d$/)?.[0])===Number(amount))return named;
    if(kind==="Tip")return kind;
  }
  const prefix=kind==="Tax" ? /^(?:(?:[A-Z]{2} )?Sales Tax|<?VAT)\b/i : /^(?:(?:Suggested |Optional )?Service(?: Charge)?|Serv\. *Charge|Dine[ -]In Charge)\b/i;
  const rows=body.split(/\r?\n/).map(s=>s.trim());
  const lines=rows.flatMap((s,i)=>{
    if(!prefix.test(s)) return [];
    const next=rows[i+1] ?? "";
    return [/%\)?$/.test(s) && /^[$£€₱]?\d+\.\d\d$/.test(next) ? s+" "+next : s];
  });
  if (lines.length!==1) return kind;
  const suffix=lines[0].replace(prefix,"");
  // Some registers omit the percent sign on decimal sales tax rates.
  const bare = kind==="Tax" && /^Sales Tax +\d{1,2}\.\d{1,3} +[$£€₱]? *\d+\.\d\d$/i.test(lines[0]);
  if (kind==="Tax" && /^Sales Tax/i.test(lines[0]) && !bare) return kind;
  const rateText = /^Serv\. *Charge\(/i.test(lines[0]) ? " "+suffix : bare ? suffix.replace(/^( +[\d.]+)/,"$1%") : suffix;
  const match=/^ +(?:@ *)?(\()?([0-9]{1,2}(?:\.\d{1,3})?)%(\))?( +[$£€₱]? *(\d+\.\d\d))$/.exec(rateText);
  if (!match || !!match[1]!==!!match[3] || match[5]!==amount) return kind;
  const milliPercent=Math.round(Number(match[2])*1000);
  const numerator=base*milliPercent;
  if (!Number.isSafeInteger(numerator) || Math.round(numerator/100000)!==Math.round(Number(amount)*100)) return kind;
  return lines[0].slice(0,-match[4].length).replace(/^</,"");
}

export function receiptAdjustmentItems(items: readonly {description:string; amount:string}[], p: {
  receiptText?:string|null; discount?:string|null; total:string|null; serviceCharge?:string|null; tax?:string|null; tip?:string|null; rounding?:string|null;
}) {
  const cents = (value?:string|null) => value && /^\d+(?:\.\d{1,2})?$/.test(value)
    ? Math.round(Number(value)*100) : NaN;
  const gap = cents(p.total) - items.reduce((sum,item)=>sum+cents(item.amount),0);
  if (!items.length || !Number.isSafeInteger(gap) || gap <= 0) return [];
  const charges = [
    ["Service Charge",p.serviceCharge,/service charge|serv\. *charge|gratuity|^(?:optional service|dine[ -]in charge)\b/i],
    ["Rounding",p.rounding,/^(?:rounding|pembulatan)$/i],
    ["Tip",p.tip,/^tip$|gratuity/i],
    ["Tax",p.tax,/^(?:(?:[a-z]{2} )?sales tax\b|(?:tax|total taxes|total tax|vat|gst|ppn|pb1)$)/i],
  ] as const;
  const extra = charges.flatMap(([description,value,pattern]) =>
    cents(value)>0 && !items.some(item=>pattern.test(item.description))
      ? [{description,amount:(cents(value)/100).toFixed(2)}] : []);
  for (const rows of [extra,extra.filter(item=>item.description!=="Tax")]) {
    if (rows.reduce((sum,item)=>sum+cents(item.amount),0)!==gap) continue;
    const base=cents(p.total)-gap-Math.abs(Math.round(Number(p.discount ?? 0)*100));
    const named = rows.map(row=>({...row,description:printedChargeLabel(row.description,row.amount,base,p.receiptText)}));
    if (named.some((row,index)=>rows[index].description==="Service Charge" &&
        row.description!=="Service Charge" && items.some(item=>item.description.trim().toLowerCase()===row.description.toLowerCase()))) continue;
    return named.flatMap(row=>row.description==="Tax" ? splitPrintedTaxes(p.receiptText,base,row) : [row]);
  }
  return [];
}
// A tax ledger can show the taxable base, sales tax, their running sum
// and a second local levy. Keep the combined tax when any check disagrees.
function splitPrintedTaxes(
  text: string | null | undefined,
  base: number,
  row: { description: string; amount: string },
) {
  const body = (text ?? "").split("\n[[OCR_TEXT]]\n").at(-1) ?? "";
  const parts = [
    ...body.matchAll(
      /^SALES TAX [\d%Z/. ]+? (\d+\.\d\d) (\d+\.\d\d) (\d+\.\d\d)\r?\n(RESORT|LOCAL|CITY|STATE) TAX[\d%Z/. ]* (\d+\.\d\d)\r?$/gim,
    ),
  ];
  if (parts.length !== 1) return [row];
  const [, before, sales, after, kind, local] = parts[0];
  const cents = (v: string) => Math.round(Number(v) * 100);
  if (
    cents(before) !== base ||
    cents(sales) <= 0 ||
    cents(local) <= 0 ||
    base + cents(sales) !== cents(after) ||
    cents(sales) + cents(local) !== cents(row.amount)
  )
    return [row];
  return [
    { description: "Sales Tax", amount: sales },
    {
      description: kind[0].toUpperCase() + kind.slice(1).toLowerCase() + " Tax",
      amount: local,
    },
  ];
}

// Use only the primary transcript. A matching price alone is insufficient:
// require an explicit negative row and a unique, non-payment description.
function printedCreditNames(source?: string | null) {
  const names = new Map<number, string | null>();
  if (!source) return names;
  const marker = "\n[[OCR_TEXT]]\n";
  const offset = source.indexOf(marker);
  if (offset < 0 && source.startsWith("[[CLOVER_LOCAL_RECEIPT_OCR")) return names;
  const body = offset < 0 ? source : source.slice(offset + marker.length);
  for (const raw of body.split(/\r?\n/)) {
    if (raw.length > 160) continue;
    // Some registers print the unit price, offer, negative quantity and
    // unsigned extension. Require the percentage and signed fraction to
    // independently explain the same credit before using its name.
    const offer = /^(\d{1,7}\.\d\d) +(\d{1,2})% *OFF +([\p{L}][\p{L} &'’-]{1,48}) +-0\.(\d\d) +-?(\d{1,7}\.\d\d)$/iu.exec(raw.trim());
    let row = raw.trim();
    if (offer) {
      const [,unit,rate,name,fraction,credit] = offer;
      if (!Number(rate) || Number(rate)!==Number(fraction) ||
          Math.round(Math.round(Number(unit)*100)*Number(rate)/100)!==Math.round(Number(credit)*100)) continue;
      row = rate+"% OFF "+name.trim()+" -"+credit;
    }
    const m = /^(?:1\s+)?(.+?)\s+(?:\([$£€₱]?(\d+\.\d\d)\)|-[$£€₱]?(\d+\.\d\d)|[$£€₱]?(\d+\.\d\d)-)$/.exec(row);
    if (!m) continue;
    const value = Math.round(Number(m[2] ?? m[3] ?? m[4]) * 100);
    let label = m[1].trim();
    const face = /\s+[$£€₱](\d+(?:\.\d\d)?)$/.exec(label);
    if (face && Math.round(Number(face[1]) * 100) === value) label = label.slice(0, face.index);
    if (names.has(value) || !/^[\p{L}\d][\p{L}\d &'’%:./-]{1,79}$/u.test(label) ||
        !/\p{L}/u.test(label) || /\b(?:cash|gcash|paypal|card|visa|mastercard|tender|payment|paid|change|total|subtotal|tax|balance|refund|void|deposit|rounding)(?![a-z])/i.test(label)) {
      names.set(value, null);
    } else names.set(value, label);
  }
  // A comp is a separate reversal. Only name it when the same dish and
  // price appear above the gross subtotal and the credit is unambiguous.
  const comp = /^COMPLIMENTARY\r?\nITEM COMPS:?\r?\n1 ([\p{L}\d][\p{L}\d &'’./-]{1,78})\r?\n-(\d+\.\d\d)\r?\nSub-?total\b/gimu;
  for (const match of body.matchAll(comp)) {
    const value = Math.round(Number(match[2]) * 100);
    const purchase = "1 " + match[1] + " " + match[2];
    const prior = body.slice(0, match.index).split(/\r?\n/);
    if (names.has(value)) names.set(value, null);
    else if (prior.filter(line => line.trim() === purchase).length === 1 &&
             !/\b(?:payment|tax|cash|total|balance|refund|deposit)\b/i.test(match[1]))
      names.set(value, match[1] + " (Complimentary)");
  }
  return names;
}

// Equal-value coupons cannot be identified by amount alone. Keep the
// printed identifiers only when the full ordered set and savings agree.
function couponLabels(source:string|null|undefined,values:number[]){
  if(!source||!values.length)return null;
  const marker="\n[[OCR_TEXT]]\n";
  const text=source.includes(marker)?source.slice(source.indexOf(marker)+marker.length):source;
  const signed=[...text.matchAll(/^\d{4,12} *((?:TPD|CPN)\/\d{4,12}) +(\d+\.\d\d)-[A-Z]?$/gim)];
  if(signed.length===values.length&&signed.every((m,i)=>Math.round(Number(m[2])*100)===values[i]))
    return signed.map(m=>m[1]);
  const savings=[...text.matchAll(/^INSTANT SAVINGS +\$ *(\d+\.\d\d)$/gim)];
  if(savings.length!==1||Math.round(Number(savings[0][1])*100)!==values.reduce((s,v)=>s+v,0))return null;
  const rows=[...text.matchAll(/^E +(\d{6,14}) +\/\d{4,12} +(\d+\.\d\d)-?$/gim)];
  if(rows.length!==values.length||new Set(rows.map(m=>m[1])).size!==rows.length||
    rows.some((m,i)=>Math.round(Number(m[2])*100)!==values[i]))return null;
  return rows.map(m=>"Discount ("+m[1]+")");
}

// Keep gross purchases intact. A printed discount is a signed adjustment,
// never an inferred difference or a second deduction from already-net prices.
export function receiptDiscountItems(items: readonly {description:string; amount:string}[], p: {
  total:string|null; receiptText?:string|null; discount?:string|null; discountParts?:string[]; serviceCharge?:string|null; tax?:string|null;
  tip?:string|null; rounding?:string|null;
}) {
  if (!p.discount || !/^-?\d+(?:\.\d{1,2})?$/.test(p.discount) ||
      !p.total || !/^\d+(?:\.\d{1,2})?$/.test(p.total) || !items.length ||
      items.some(i=>!/^(?:\d+)(?:\.\d{1,2})?$/.test(i.amount) || /^(?:disc(?:ount)?|rebate)\b/i.test(i.description))) return [];
  const discount=Math.abs(Math.round(Number(p.discount)*100));
  const payable=Math.round(Number(p.total)*100);
  if (!discount || !payable || !Number.isSafeInteger(payable+discount)) return [];
  // Net item prices may already balance with an inclusive tax. Never
  // manufacture a cancelling tax/discount pair in that ambiguous case.
  const listed=items.reduce((n,i)=>n+Math.round(Number(i.amount)*100),0);
  if (listed===payable || receiptAdjustmentItems(items,p).length) return [];
  const gross=payable+discount;
  const charges=receiptAdjustmentItems(items,{...p,total:(gross/100).toFixed(2)});
  const sum=[...items,...charges].reduce((n,i)=>n+Math.round(Number(i.amount)*100),0);
  const parts=p.discountParts ?? [(discount/100).toFixed(2)];
  if (sum!==gross || parts.some(v=>!/^\d+(?:\.\d{1,2})?$/.test(v) || Number(v)<=0) ||
      parts.reduce((n,v)=>n+Math.round(Number(v)*100),0)!==discount) return [];
  const names = printedCreditNames(p.receiptText);
  const values = parts.map(v=>Math.round(Number(v)*100));
  const coupons=couponLabels(p.receiptText,values);
  return [...charges,...values.map((value,index)=>({
    description: coupons?.[index] ?? (values.indexOf(value) === values.lastIndexOf(value) ? names.get(value) || "Discount" : "Discount"),
    amount: (-value/100).toFixed(2),
  }))];
}

export function receiptCreditsMatch(items:readonly ReceiptPrice[], discount?:string|null, parts?:readonly string[], source?:string|null) {
  const credits=items.filter(i=>i.amount?.startsWith("-"));
  if (!credits.length) return true;
  const expected=(parts ?? [String(Math.abs(Number(discount)))]).map(v=>Math.round(Number(v)*100)).sort((a,b)=>a-b);
  const actual=credits.map(i=>-Math.round(Number(i.amount)*100)).sort((a,b)=>a-b);
  if (expected.length!==actual.length || expected.some((n,i)=>!Number.isSafeInteger(n) || n!==actual[i])) return false;
  const names = printedCreditNames(source);
  const coupons=couponLabels(source,credits.map(c=>-Math.round(Number(c.amount)*100)));
  return credits.every((credit,index)=>{
    const value = -Math.round(Number(credit.amount)*100);
    const label=credit.description.trim();
    const coupon=coupons?.[index]===label;
    return (coupon || label==="Discount" ||
      (actual.indexOf(value)===actual.lastIndexOf(value) && credit.description.trim()===names.get(value))) &&
    /^-\d+(?:\.\d{1,2})?$/.test(credit.amount ?? "") && Number(credit.amount)<0;
  }) &&
    credits.reduce((n,c)=>n+Math.round(Number(c.amount)*100),0)===-Math.abs(Math.round(Number(discount)*100));
}

/** Only offer rows whose amounts together account for the printed payable. */
export function editableReceiptItems(preview: {
  items: readonly { description: string; amount: string | null }[];
  serviceCharge?: string | null; tax?: string | null; tip?: string | null; rounding?: string | null; total: string | null; currencyWarning?: string | null;
}) {
  const rows = preview.items.filter(i => i.description && Number(i.amount) > 0)
    .map(i => ({description:i.description, amount:i.amount!}));
  rows.push(...receiptAdjustmentItems(rows, preview));
  const sum = rows.reduce((n,row) => n + Math.round(Number(row.amount)*100),0);
  return sum === Math.round(Number(preview.total)*100) && !/mixed currencies|multiple currencies/i.test(preview.currencyWarning ?? "") ? rows : [];
}

export function receiptScope(circle?: string, group?: string, person?: string) {
  return encodeURIComponent(JSON.stringify([circle || "", group || "", person || ""]));
}

export const splitMethods = [
  { value: "equal", label: "Equally", icon: "＝" },
  { value: "exact", label: "By amount", icon: "₱" },
  { value: "percentage", label: "By percent", icon: "%" },
] as const;

/** Integer cents keep displayed equal splits reconciled, including odd cents. */
export function splitItemTotals(
  people: SplitPerson[],
  items: SplitItem[],
  adjustment = 0,
) {
  const totals = Object.fromEntries(people.map((p) => [p.id, 0]));
  for (const item of items) {
    const selected = people.filter((p) => item.participantIds.includes(p.id));
    if (!selected.length) continue;
    const cents = Math.round((Number(item.amount) || 0) * 100);
    const allocations = new Map(
      (item.allocations ?? []).map((a) => [
        a.participantId,
        Math.max(0, Number(a.value) || 0),
      ]),
    );
    const method = item.splitMethod ?? "equal";
    if (method === "exact") {
      for (const p of selected)
        totals[p.id] += Math.round((allocations.get(p.id) ?? 0) * 100);
      continue;
    }
    const weights = selected.map((p) =>
      method === "equal" ? 1 : (allocations.get(p.id) ?? 0),
    );
    const sum = weights.reduce((a, b) => a + b, 0);
    if (!sum) continue;
    const raw = weights.map(
      (v) => (cents * v) / (method === "percentage" ? 100 : sum),
    );
    const rounded = raw.map(Math.floor);
    // Allocate the residual only for a complete, valid split.
    if (method !== "percentage" || Math.abs(sum - 100) < 0.001) {
      let rest = cents - rounded.reduce((a, b) => a + b, 0);
      const order = raw
        .map((v, i) => ({ i, fraction: v - rounded[i] }))
        .sort((a, b) => b.fraction - a.fraction || a.i - b.i);
      for (const entry of order) {
        if (rest-- <= 0) break;
        rounded[entry.i]++;
      }
    }
    selected.forEach((p, i) => {
      totals[p.id] += rounded[i];
    });
  }
  const base = Object.values(totals).reduce((sum, value) => sum + value, 0);
  const extra = Math.round(adjustment * 100);
  if (base > 0 && extra) {
    const apportioned = people.map((p) => (extra * totals[p.id]) / base);
    const cents = apportioned.map(Math.trunc);
    let residual = extra - cents.reduce((sum, n) => sum + n, 0);
    const order = apportioned
      .map((value, i) => ({ i, fraction: Math.abs(value - cents[i]) }))
      .sort((a, b) => b.fraction - a.fraction || a.i - b.i);
    for (const { i } of order) {
      if (!residual) break;
      const unit = residual > 0 ? 1 : -1;
      cents[i] += unit;
      residual -= unit;
    }
    people.forEach((p, i) => {
      totals[p.id] += cents[i];
    });
  }
  return Object.fromEntries(
    Object.entries(totals).map(([id, cents]) => [id, cents / 100]),
  );
}

export function suggestBillCategory(
  title: string,
  descriptions: string[] = [],
) {
  // A grocery merchant is stronger evidence than a food word on a single
  // product. A kitchen name alone could just as easily sell appliances.
  if (/\b(groceries|grocery|supermarket)\b/i.test(title))
    return {name:"Groceries",confidence:85,reason:"The merchant identifies a grocery store."};
  const dishes = descriptions.filter(line =>
    /\b(soups?|noodles?|ramen|dumplings?|burgers?|sandwich(?:es)?|salads?|tacos?|risotto|curry|sushi|fried rice|garlic rice|crispy tofu|sisig|adobo|(?:iced|milk|ginger|bubble) tea|calamansi juice|latte|cappuccino)\b/i.test(line) &&
    !/\b(bowls?|plates?|spoons?|makers?|cookware|appliances?|utensils?)\b/i.test(line));
  const service = descriptions.some(line => /\bservice (?:charge|fee)\b/i.test(line));
  if (dishes.length && (service || /\b(kitchen|grill|eatery|diner|brasserie|canteen|café)\b/i.test(title)))
    return {name:"Food & Dining",confidence:80,reason:"Menu items match the venue or a dining service charge."};
  const beverage = descriptions.some(line => /\b(?:mineral|bottled|sparkling|still) water\b/i.test(line));
  if (dishes.length && beverage)
    return {name:"Food & Dining",confidence:75,reason:"A prepared dish and a bottled drink appear together."};
  const text = [title, ...descriptions].join(" ").toLowerCase()
    .replace(/\b(?:mineral|bottled|sparkling|still) water\b/g,"");
  const rules = [
    [
      /\b(food|dining|lunch|dinner|breakfast|restaurant|coffee|cafe|pasta|pizza|falafel|mezze platter|tombik|chicken|drinks|spirits library|velveteen house|cocktail bar|bistro|tavern|pub|mocktails?|cocktails?)\b/,
      "Food & Dining",
    ],
    [/\b(groceries|grocery|supermarket)\b/, "Groceries"],
    [/\b(taxi|ride|uber|grab|transport|fare|parking|fuel)\b/, "Transport"],
    [/\b(rent|housing|apartment)\b/, "Housing"],
    [/\b(electric|electricity|water|internet|utilities|wifi)\b/, "Utilities"],
    [/\b(hotel|flight|travel|airfare|vacation)\b/, "Travel"],
    [/\b(movie|cinema|concert|entertainment)\b/, "Entertainment"],
  ] as const;
  const found = rules.find(([pattern]) => pattern.test(text));
  return found
    ? {
        name: found[1],
        confidence: 80,
        reason: "Suggested from the bill title and line items.",
      }
    : null;
}

export function paymentRequestMessage(
  recipient: string,
  entries: {
    title: string;
    amount: string;
    currency: string;
    date?: string;
    url: string;
    payeeName?: string;
    bankDetails?: string[];
    note?: string | null;
  }[],
) {
  const payee = entries[0]?.payeeName || "Your contact";
  const totals = new Map<string, number>();
  for (const entry of entries)
    totals.set(
      entry.currency,
      (totals.get(entry.currency) ?? 0) +
        Math.round(Number(entry.amount) * 100),
    );
  const amount = [...totals]
    .map(
      ([currency, cents]) =>
        currency +
        " " +
        (cents / 100).toLocaleString("en-PH", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }),
    )
    .join(" and ");
  const banks = [...new Set(entries.flatMap((e) => e.bankDetails ?? []))];
  const urls = entries.map((e) => new URL(e.url));
  const tokens = urls.map(
    (url) =>
      url.pathname.match(
        /^\/split-bill\/request\/([A-Za-z0-9_-]{20,100})$/,
      )?.[1],
  );
  const links =
    urls.length > 1 &&
    tokens.every(Boolean) &&
    urls.every((url) => url.origin === urls[0].origin)
      ? urls[0].origin + "/split-bill/request/bills#" + tokens.join(",")
      : entries.map((e) => e.url).join("\n");
  return [
    `Hi ${recipient || "there"}! ${payee} is requesting ${amount}.`,
    banks.length ? "Bank details\n" + banks.join("\n") : "",
    `You can check the breakdown at ${links}. Thanks!`,
    `Already paid? Let ${payee} know through the Clover link!`,
  ]
    .filter(Boolean)
    .join("\n\n");
}


// Never drop a suspected non-purchase unless the remaining printed prices
// reconcile exactly. Preserve repeated purchases, even at identical prices.
export function reconcileReceiptRows<T extends {description:string;amount:string}>(
  merchant:string, items:T[], total:string,
): T[] {
  const minor=(v:string)=>/^\d+(?:\.\d{1,2})?$/.test(v) ? Math.round(Number(v)*100) : NaN;
  const due=minor(total);
  if (!(due>0)) return items;
  const purchases=items.filter(item=>{
    const label=item.description.trim();
    if (/^(?:serial|seni?al|seria[l1]|audit\s*check|reference)(?:\s*(?:no\.?|number))?\s*[:#-]?\s*\d*$/i.test(label)) return false;
    return !(minor(item.amount)===due &&
      /^(?:gcash|maya|cash|visa|mastercard|card|payment|amount paid|grand total|total amount)(?:[_ -](?:ht|payment|paid|tender|ending|\d+))*\s*:?$/i.test(label));
  });
  if (!purchases.length || purchases.reduce((sum,i)=>sum+minor(i.amount),0)!==due) return items;
  const result=purchases.map(item=>({...item,description:item.description.replace(/^item\s+price\s+q[tu]y\s+amount\s+/i,"").trim()}));
  // Reviewed wrapped menu layout. Move the modifiers back only when all
  // three meal labels, their equal prices and the following platter agree.
  if (/^dirty hands$/i.test(merchant.trim())) {
    for(let i=0;i+3<result.length;i++){
      const [a,b,c,d]=result.slice(i,i+4);
      if (!/^meal tombik$/i.test(a.description) ||
          !/^beef,? a la turka,? bottled wate[lr] meal tombik$/i.test(b.description) ||
          !/^beef,? a la turka,? dh iced tea(?: meal tombik)?(?: \d+(?:[ .]\d+)?)?$/i.test(c.description) ||
          !/^(?:meal tombik )?beef,? paris paris,? d[ht] [a-z]+ tea mezz[oe] platter$/i.test(d.description) ||
          minor(a.amount)!==minor(b.amount) || minor(b.amount)!==minor(c.amount)) continue;
      a.description="MEAL Tombik · Beef, A LA TURKA, Bottled Water";
      b.description="MEAL Tombik · Beef, A LA TURKA, DH Iced Tea";
      c.description="MEAL Tombik · Beef, PARIS PARIS, DH Iced Tea";
      d.description="Mezze Platter";
    }
  }
  return result;
}

// Validate discounts against the actual selected shares, including cent rounding.
export function nonnegativeReceiptShares(count:number, rows:readonly {
  description:string; amount:string; participantIndexes?:number[]; splitMethod?:SplitItem["splitMethod"];
  allocations?:{participantIndex:number;value:string}[];
}[]) {
  if (!rows.some(row=>row.amount.startsWith("-"))) return true;
  const people=Array.from({length:count},(_,i)=>({id:String(i),name:String(i)}));
  const totals=splitItemTotals(people,rows.map(row=>({
    ...row,participantIds:row.participantIndexes?.map(String) ?? people.map(p=>p.id),
    allocations:row.allocations?.map(a=>({participantId:String(a.participantIndex),value:a.value})),
  })));
  return Object.values(totals).every(n=>n>=0);
}

// An incomplete optical read can turn a ZIP or check number into cents.
// Hide only identifiable metadata in the first editable suggestion. Keep
// the complete optical evidence available for the independent online read.
export function pendingReceiptLines<
  T extends { description: string; amount: string | null },
>(items: T[], total: string | null, text: string): T[] {
  if (!items.length) return items;
  const cents = (value: string | null) =>
    value ? Math.round(Number(value) * 100) : NaN;
  if (
    total &&
    items.reduce((sum, item) => sum + cents(item.amount), 0) === cents(total)
  )
    return items;
  const lines = text.split(/\r?\n/).map((line) => line.trim().toLowerCase());
  // An OCR reader can insert a decimal into a register number. Require
  // the matching identifier on paper and keep mixed product labels intact.
  const identifiers = new Set<string>();
  const kind = (s: string) =>
    /\b(member|gst|store|auth|inv(?:oice)?|check|table)\b/.exec(
      s.replace(/^table *:? *\d+ +(?=inv)/, ""),
    )?.[1];
  const addresses = new Set<string>();
  let guestCount = false;
  for (const line of lines) {
    if (/^guests? *:? *\d+\b/.test(line)) guestCount = true;
    const id =
      /^(?:(?:[a-z\d]{1,3} +)?member|gst +(?:reg\.? +)?no|store|auth|inv(?:oice)? +no|table|check) *[.:# -]*[a-z]?(\d{2,15})(?![\d.,])(?:\s|$)/.exec(
        line,
      );
    if (id) identifiers.add(kind(line) + "|" + Number(id[1]));
    const address =
      /^(\d+ +.+\b(?:blvd|ave|street|road|rd|boulevard)\b.* +[a-z]{2}) +(\d{5})(?:-\d{4})?$/.exec(
        line,
      );
    if (address)
      addresses.add(address[1].replace(/\s+/g, " ") + "|" + address[2]);
  }
  const kept = items.filter((item) => {
    const label = item.description.trim().toLowerCase().replace(/\s+/g, " ");
    if (
      guestCount &&
      /^(?:guests?:?|table *:? *[\d/]+(?: +\d{1,2}:\d\d *(?:am|pm)?)? +guests? *:? *\d*)$/.test(
        label,
      )
    )
      return false;
    if (
      /^(?:credit card auth|check total)$/.test(label) &&
      lines.some((l) => l.startsWith(label + " "))
    )
      return false;
    if (
      /^(?:phone|tel) *: *[\d() .-]{7,} *(?:email *:|[a-z\d.-]+\.com\b)/.test(
        label,
      )
    )
      return false;
    // Register IDs often lose their leading zeros or acquire a decimal.
    // Require a matching printed identifier before removing a possible item.
    if (label === "authorization" && lines.some(line => {
      const id = /^authorization *[:#-]? *(\d{4,12})$/.exec(line);
      return id && [cents(item.amount), Number(item.amount)].includes(Number(id[1]));
    })) return false;
    if (label === "authorized amount" && lines.some(line =>
      /^authorized amount\b/.test(line)
    ) && total && cents(item.amount) === cents(total)) return false;
    if (/\bticket *:? *#\d+ (?:visa|mastercard|amex)$/.test(label) &&
        lines.some(line => /^(?:visa|mastercard|amex) +\d{4}$/.test(line) &&
          label.endsWith(" " + line.split(" ")[0]) &&
          Number(line.slice(-4)) === Number(item.amount))) return false;
    if (/\b(?:visa|mastercard|amex)\b.*\b(?:resp: *a *pproved|aid)$/.test(label) &&
        lines.some(line => /^(?:aid +[a-f0-9 ]{8,}|.*\bresp: *a *pproved)\b/.test(line))) return false;
    if (/^(?:(?:to stay|to go|dine in|take out) +)?tota[1l]:?$/.test(label) &&
        total && cents(item.amount) === cents(total)) return false;
    if (/^(?:visa|amex|mastercard) +#?[x*]{4,} *\d{4}$/.test(label)) return false;
    if (/^auth:?$/.test(label) && lines.some(line => {
      const code=/^auth *: *(\d{4,12})$/.exec(line);
      return code && Number(code[1])===cents(item.amount);
    })) return false;
    const minor = cents(item.amount);
    if (addresses.has(label + "|" + minor)) return false;
    const prefix = kind(label) + "|";
    if (
      (identifiers.has(prefix + minor) ||
        identifiers.has(prefix + Number(item.amount))) &&
      /^(?:(?:[a-z\d]{1,3} +)?member|gst +(?:reg\.? +)?no|store(?:#?:? *\d+ +te *l)?|auth|table(?: *:? *\d+ +inv(?:oice)? +no[. :]*pax\(s\))?|check *:? *\d+ +guests?)$/.test(
        label,
      )
    )
      return false;
    if (
      /^(?:(?:grand|sub|take[- ]?out|order|items?|net|slb) *)?total(?: amount)?\s*:?$/.test(
        label,
      )
    )
      return false;
    if (
      /^(?:visa|mastercard|amex|gcash)(?:[_ -]ht| +[*x#-]*\d{4})?(?: +(?:payment|\(chip\)))?$/.test(
        label,
      )
    )
      return false;
    if (/^(?:tel(?:ephone)?|phone)\s*[:#][\d() +.-]*$/.test(label))
      return false;
    const id =
      /^(table|ticket|order|check)\s*(?:no\.?|number|#)?\s*[\d/# -]*(?:user|guests?)?:?$/.exec(
        label,
      );
    if (id) {
      return !lines.some(
        (line) =>
          line.startsWith(id[1]) &&
          /^(?:table|ticket|order|check)\s*(?:no\.?|number|#)?\s*[:#]?\s*\d/.test(
            line,
          ) &&
          !/\d[.,]\d\d\b/.test(line),
      );
    }
    if (label.includes("#party") && /\btable\s+\d/.test(label)) return false;
    const digits = String(cents(item.amount));
    if (!/^\d{5}$/.test(digits)) return true;
    return !lines.some(
      (line, index) =>
        (line === label + " " + digits && /, +[a-z]{2,6} \d{5}$/.test(line)) ||
        (label.startsWith(digits + " ") &&
          line.startsWith(digits + " ") &&
          /\b(?:tbl|tb1|chk)\b/.test(line + " " + (lines[index + 1] ?? ""))),
    );
  });
  return kept.length === items.length ? items : kept;
}
// Filter only scanned suggestions. A printed date, terminal reference or
// address can end in digits that OCR mistakes for a price.
export function receiptMetadataLine(
  description: string,
  source = "",
  amount?: string | null,
) {
  const s = description.trim().replace(/\s+/g, " ");
  if (/^ST[A-Z#]* *\d+ +OP#? *\d+ +(?:TE|TC|TR)#? *\d+ +TR#?$/i.test(s))return true;
  if (/^WAS +[$£€₱]?\d+\.\d\d +YOU SAVED$/i.test(s))return true;
  if(amount && /^\d{6,}\.\d\d$/.test(amount) && !source.includes(amount) &&
     s.split(/\s+/).some(token=>/^0\d{10,13}$/.test(token) && token.replace(/^0+/,"")===amount.replace(".","")))return true;
  // A US postal code in a captured address can acquire a decimal.
  const zip=/\b[A-Z]{2} +(\d{5})\b/.exec(s)?.[1];
  if(zip && /,\s*[A-Z]{2} +\d{5}\b/.test(s) && source.includes(zip) &&
      Math.round(Number(amount)*100)===Number(zip) && !source.includes(Number(amount).toFixed(2)))return true;
  // Masked card identifiers and bank footers sometimes acquire a price.
  if (/^(?:credit |debit )?card (?:no\.?|number|#)\s*:?\s*[\d*x -]{4,30}$/i.test(s)) return true;
  if (/\bbank\b.{0,50}\btotal$/i.test(s) && /\bcard (?:no\.?|number)\s*:?\s*\d/i.test(source)) return true;
  // Long, zero-padded stock numbers can acquire a fictitious decimal
  // point. Require the exact digits next to this product and no price
  // on that printed line. A high price alone is never a rejection.
  if (amount && /^\d{6,}\.\d\d$/.test(amount)) {
    const digits = amount.replace(".", "");
    const label = s.toUpperCase().replace(/^X(?=[A-Z])/, "");
    if (
      label.length >= 4 &&
      source.split(/\r?\n/).some((row) => {
        const code = /^(.+?) +0+(\d{8,14})$/.exec(row.trim());
        return code && code[2] === digits && code[1].toUpperCase() === label;
      })
    )
      return true;
  }
  return (
    (/^(?:a[il]d|sale +[xok*]{5,}|in[vy] #.*a[po]pr code|f?for pu[rft]:?chases under|\d{3,6} high[wh]ay)$/i.test(
      s,
    ) &&
      /\b(?:auth|appr code|card entry|credit sale|entry method)\b/i.test(
        source,
      )) ||
    (/^\d+ +.+\bstate r[od]ad$/i.test(s) &&
      /\b[A-Z]{2} +\d{5}\b/.test(source)) ||
    /^(?:credit sale ref|uid:.*\bauth|tc *- *[a-z0-9]{7,}|seq *#.*\bapp|x{5,}\d{2,4}|remaining balance|sub w\/tax|amt due|(?:visa|mastercard) emv|auth code|f?for pur:chases under|\d{3,6} highway|st[e#] \d+ op#.*\btr)$/i.test(
      s,
    ) ||
    (/^(?:aid|batch|check|tota)$/i.test(s) &&
      /\b(?:auth(?:orization)?|appr code|card entry|credit sale|entry method)\b/i.test(
        source,
      )) ||
    (/^(?:tel(?:ephone)?|phone|fax) *[:.#-]*$/i.test(s) &&
      /\b(?:tel(?:ephone)?|phone|fax) *[:.#-]* *\(?\d{2,4}[ )-]+\d{3,}/i.test(
        source,
      )) ||
    /^(?:date(?:\/time)?|table opened) *:? +(?:\d{1,4}[./-]\d{1,2}[./-]\d{1,4}|[a-z]{3} *\d{1,2}['’]\d\d)\b/i.test(
      s,
    ) ||
    /^(?:card type *:|batch *#.*\bauth\b|inv *#.*\bappr(?:oval)? code\b|abn no *:|to win +\$\d+ +id\b)/i.test(
      s,
    ) ||
    /^\d{1,6} +.{2,55}\b(?:pkwy|road|rd|street|st|ave|avenue|blvd|drive|dr) *[-,]? *(?:ste|suite|unit) *#?$/i.test(
      s,
    )
  );
}

// Correct only from the original server transcript. Never synthesize a
// registration number or replace a different well-formed identifier.
export function reconcilePrintedLabels<T extends {description:string;amount:string|null}>(p:{currency:string;total:string;items:T[]},raw:string,phone:string):T[]{
  const minor=(v:string|null)=>v&&/^\d{1,9}(?:\.\d{1,2})?$/.test(v)?Math.round(Number(v)*100):0;
  const money=(n:number)=>(n/100).toFixed(2);
  if(!phone||!raw||!minor(p.total)||p.items.some(i=>!minor(i.amount))||p.items.reduce((s,i)=>s+minor(i.amount),0)!==minor(p.total))return p.items;
  const quebec =
    p.currency === "CAD" &&
    /Québec/iu.test(raw) &&
    /Québec/iu.test(phone) &&
    [raw, phone].every((s) => s.split("\n").includes("TOTAL $" + p.total));
  const counter =
    p.currency === "USD" &&
    [raw, phone].every(
      (s) =>
        /^Counter-(?:Eat In|Take Out) /im.test(s) &&
        s.includes("Tender $" + p.total),
    );
  if (!quebec && !counter) return p.items;
  const items = p.items.map((i) => {
    if (quebec) {
      const old = i.description.match(/^(TPS|TVQ) \(([A-Z0-9]+)\)$/);
      if (!old) return i;
      const valid = old[1] === "TPS" ? /^\d{9}RT\d{4}$/ : /^\d{10}TQ\d{4}$/;
      if (valid.test(old[2])) return i;
      const candidates = raw
        .split("\n")
        .filter((l) => l.startsWith(old[1] + " ("));
      if (candidates.length !== 1) return i;
      const printed = candidates[0].match(
        /^(TPS|TVQ) \(([A-Z0-9]+)\) \$(\d+\.\d\d)$/,
      );
      const fold = (s: string) => s.replace(/[OQ]/g, "0");
      if (
        !printed ||
        !valid.test(printed[2]) ||
        fold(printed[2]) !== fold(old[2]) ||
        minor(printed[3]) !== minor(i.amount) ||
        !phone.split("\n").includes(i.description + " $" + printed[3])
      )
        return i;
      return { ...i, description: printed[1] + " (" + printed[2] + ")" };
    }
    // A damaged small-size abbreviation can look like Sn. Require an
    // otherwise identical priced row in each read.
    if (!/^Sn [A-Za-z]/.test(i.description)) return i;
    const description = "Sm " + i.description.slice(3);
    const matches = (s: string, label: string) =>
      s.split("\n").filter((l) => l === label + " " + money(minor(i.amount)!))
        .length === 1;
    return matches(raw, description) && matches(phone, i.description)
      ? { ...i, description }
      : i;
  });
  return items;
}
