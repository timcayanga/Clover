import { splitReceiptPromotionalFooter } from "./receipt-promotional-footer";

// Hermes lacks supportedValuesOf. Keep the same allowlist as server ICU
// (generated with Intl.supportedValuesOf("currency").join(" ")) on those devices.
const codes = new Set(typeof Intl.supportedValuesOf === "function"
  ? Intl.supportedValuesOf("currency")
  : "AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HRK HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SLL SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VES VND VUV WST XAF XCD XCG XDR XOF XPF XSU YER ZAR ZMW ZWG ZWL".split(" "));
export function isReceiptCurrencyCode(value: string) {
  return codes.has(value) && value !== "XXX" && value !== "ALL";
}

const marks: Record<string, string> = {
  "₱": "PHP", "PHP": "PHP", "US$": "USD", "HK$": "HKD", "S$": "SGD",
  "A$": "AUD", "NZ$": "NZD", "C$": "CAD", "NT$": "TWD",
  "E£": "EGP", "EG£": "EGP", "RUPIAH": "IDR", "PESO FILIPINO": "PHP", "€": "EUR", "£": "GBP", "฿": "THB", "₩": "KRW", "원": "KRW", "₫": "VND",
  "₹": "INR", "RP": "IDR", "RM": "MYR", "円": "JPY", "元": "CNY",
};
export function qualifiedReceiptCurrencyMark(value: string) {
  const mark = value.trim().normalize("NFKC").toUpperCase();
  return /^(?:EG?£|[A-Z]{1,2}\$)$/.test(mark) ? marks[mark] ?? null : null;
}
const token = /(?<![\p{L}])(?:EG?£|(?:US|HK|NZ|NT|S|A|C)\$|(?:rupiah|peso filipino|[A-Z]{3}|Rp\.?|RM)(?![\p{L}])|[₱$€£฿₩원₫₹¥円元])/giu;
const saleTotal = /^(?:bill\s+amount|grand\s+total|bill\s+total|total(?:\s+(?:amount|paid|due|bayar))?|amount\s+(?:due|paid|to\s+pay)|sale\s+amount|jumlah\s+bayar|合計|결제금액|합\s*계)(?=$|[\s:：=\d₱$€£฿₩₫₹¥])/iu;
const declaredCurrency = /^\s*(?:(?:sale|transaction|purchase|receipt)\s+)?currency\s*[:：=]/iu;
const secondaryAmount = /^(?:\W*\b(?:cash|change|tender(?:ed)?|card(?: payment)?|payment(?:\s+(?:amount|currency))?|refund|settlement|dcc|conversion|exchange rate|equivalent|converted|balance|promo(?:tion)?|coupon|voucher|rewards?)\b)|^(?:points?\s+(?:earned|balance)|(?:amount|total)\s+(?:in|converted))\b/iu;
const dollarRegions = new Set(["USD", "CAD", "AUD", "NZD", "SGD", "HKD", "TWD"]);
const yenRegions = new Set(["JPY", "CNY"]);

function currencyMarks(line: string, allowBareMark: boolean, region: string | null) {
  const matches = new Map<string, string>();
  for (const match of line.matchAll(token)) {
    const raw = match[0];
    const before = line.slice(0, match.index);
    const after = line.slice(match.index + raw.length);
    if (!allowBareMark && !/\d\s*$/u.test(before) && !/^\s*\d/u.test(after)) continue;
    // Order and authorization IDs can contain digit-delimited currency
    // abbreviations (for example 8RP8). A mark embedded in a longer
    // alphanumeric identifier does not describe a monetary amount.
    if (/^\s*(?:(?:order|auth(?:orization)?|approval|reference|ref|invoice|ticket|transaction)\b|(?:https?:\/\/|r\/))/i.test(line) && /^[a-z]+\.?$/i.test(raw) && /[a-z0-9]$/i.test(before) && /^[a-z0-9]/i.test(after) &&
        (/[a-z][a-z0-9]*$/i.test(before) || /^[a-z0-9]*[a-z]/i.test(after))) continue;
    // Masked account suffixes can end in three letters that resemble an ISO code.
    if (/[x*•]{2,}\d{0,6}$/i.test(before) && !/^\s*\d+[.,]\d{2}/.test(after)) continue;
    // SVC is also an ISO code. A service charge is not a currency declaration.
    if (/^SVC$/i.test(raw) && /^\s*(?:chg|charge|fee)\b/i.test(after)) continue;
    const cleaned = raw.replace(/\.$/u, "").toUpperCase();
    // A quantity followed by "TRY 2 COMBO $10.39" is a product
    // description. Keep genuine TRY amounts next to prices and totals.
    if (cleaned === "TRY" && /^\s*\d+\s+$/.test(before) &&
        /^\s*\d+\s+[a-z][^$]*\$\s*\d+[.,]\d{2}\b/i.test(after)) continue;
    // A clock suffix (often OCR for HRS) has no monetary amount.
    if (!allowBareMark && /\b(?:[01]?\d|2[0-3]):[0-5]\d\s*$/.test(before) &&
        !after.trim()) continue;
    // OCR joins the count to a serving unit in "1CUP BISQUE 5.00".
    if (!allowBareMark && cleaned === "CUP" && /^\s*\d{1,2}$/.test(before) &&
        /^\s+\p{L}/u.test(after)) continue;
    // OCR may read the PM suffix of a clock as RM (for example 8:48RM).
    if (cleaned === "RM" && !allowBareMark && /\b(?:0?[1-9]|1[0-2]):[0-5]\d\s*$/.test(before) &&
        !/^\s*\d/.test(after)) continue;
    // Slash-delimited, zero-padded catalogue references can look like
    // Malaysian prices. Keep genuine RM amounts, including RM0.50.
    if (cleaned === "RM" && !allowBareMark && /[/(#-]\s*$/.test(before) &&
        /^00\d{2,}(?=$|[)\s/-])/.test(after)) continue;
    // A counted serving such as "1 CUP SOUP" uses CUP as a unit.
    if (cleaned === "CUP" && !allowBareMark && /^\s*\d{1,2}\s+$/.test(before) &&
        /^\s+\p{L}/u.test(after)) continue;
    // A menu label ending in CUP before a price is ambiguous. Keep
    // explicit currency declarations, totals and post-price units.
    if (cleaned === "CUP" && !allowBareMark && /\p{L}/u.test(before) &&
        !/\d[.,]\d+\s*$/.test(before) && /^\s+\d/.test(after)) continue;
    // A free service modifier on a menu is not evidence of Salvadoran currency.
    if (cleaned === "SVC" && !allowBareMark && /[a-z]/i.test(before) &&
        /^\s+0[.,]00\s*$/.test(after)) continue;
    // SVC is also a currency code. A service percentage is not a currency declaration.
    if (cleaned === "SVC" && /^\s*:?\s*\d+(?:[.,]\d+)?\s*%/.test(after)) continue;
    if (cleaned === "SVC" && /\d(?:[.,]\d+)?\s*%\s*$/.test(before) &&
        /^\s+\d+[.,]\d{2}\s*$/.test(after)) continue;
    // Uppercase ISO codes on generic rows avoid interpreting part of an
    // item name as a currency (e.g. "try 10"). Labelled totals accept OCR case.
    const acceptableCode = allowBareMark || raw === cleaned;
    let currency = marks[cleaned] ?? (acceptableCode && isReceiptCurrencyCode(cleaned) ? cleaned : null);
    if (raw === "$" && region && dollarRegions.has(region)) currency = region;
    if (raw === "¥" && region && yenRegions.has(region)) currency = region;
    if (currency) matches.set(currency, raw);
  }
  return matches;
}

const regions: [string, RegExp][] = [
  ["PHP", /\bPhilippines\b|\bCity of (?:Makati|Mandaluyong|Taguig|Pasig|Quezon|Cebu|Davao)\b|\b(?:Makati|Mandaluyong|Taguig|Pasig|Quezon|Cebu|Davao)\s+City\b|\bBIR\b.{0,50}\b(?:permit|accr(?:ed(?:itation)?)?|TIN)\b/i],
  ["IDR", /\bIndonesia\b|\b(?:Jakarta|Surabaya|Bandung|Denpasar)\b.{0,60}\b\d{5}\b/i],
  ["KRW", /\b(?:South Korea|Republic of Korea)\b|(?:서울|부산|인천|대구|대전|광주|울산)(?:특별시|광역시)|대한민국/u],
  ["SGD", /\bSingapore\s+\d{6}\b/i],
  ["MAD", /\b(?:Morocco|Maroc)\b|\b15000[ \t]+Kh[eé]misset\b/i],
  ["MYR", /\bMalaysia\b/i], ["THB", /\bThailand\b/i],
  ["VND", /\bViet\s*Nam\b/i], ["JPY", /\bJapan\b|日本国/u],
  ["HKD", /\bHong Kong\b/i], ["AUD", /\bAustralia\b/i], ["CAD", /\bCanada\b/i],
  ["CNY", /\b(?:mainland China|People.s Republic of China)\b|中华人民共和国/u],
  ["TWD", /\bTaiwan\b/i],
  ["NZD", /\bNew Zealand\b/i], ["GBP", /\bUnited Kingdom\b/i],
  ["USD", /\bUnited States(?: of America)?\b/i],
];

// A product origin is not the shop location. Require both an inventory
// identifier and a separate price, leaving ordinary address lines intact.
export function stockLabelIndexes(lines: string[]) {
  const labels = new Set<number>();
  for (let i=0;i+2<lines.length;i++) {
    if (/^\s*\d{7,14}\s*$/.test(lines[i+1]) &&
        /^\s*\d+(?:[.,]\d+)*(?:\s+\d+(?:[.,]\d+)*)?\s*$/.test(lines[i+2]) &&
        !/\b(?:address|street|road|city|tel|phone|postal|zip)\b/i.test(lines[i])) labels.add(i);
  }
  return labels;
}

/** Strong printed location clues suggest a currency, never rewrite source text.
 * Conflicting regions deliberately fall back to the user's preference. */
export function receiptLocationCandidates(text: string) {
  const lines = text.normalize("NFKC").split(/\r?\n/);
  const products = stockLabelIndexes(lines);
  const source = lines.filter((_, i) => !products.has(i)).join("\n");
  const matches = regions.flatMap(([currency, pattern]) => {
    const match = source.match(pattern);
    return match ? [{ currency, evidence: match[0] }] : [];
  });
  // A UK postcode beside a domestic London phone number and VAT ID
  // supports GBP even when OCR turns a zero in the postcode into O.
  const header = source.split(/\r?\n/).slice(0, 14).join("\n");
  // Restrict airport location hints to a US terminal address. An itinerary,
  // product name or destination alone does not establish the sale currency.
  const terminal = header.match(/^(?:Newark Liberty|Los Angeles|San Francisco|John F[.]? Kennedy|Denver|Miami|Orlando|Seattle-Tacoma) (?:Intl[.]?|International) Airport\r?\nTerminal [A-Z0-9]+ (?:Food Court|Concourse|Gate|Level)\b/im);
  if (terminal && !/\b(?:itinerary|boarding pass|departure|arrival)\b/i.test(source))
    matches.push({currency:"USD",evidence:terminal[0]});
  // A checksummed Australian Business Number and GST together distinguish
  // Australian register receipts from other dollar regions.
  const abn = header.match(/^ *A\.?B\.?N\.? *:? *((?:\d[ -]*){10}\d) *$/im);
  if (
    abn &&
    /\bGST\b/i.test(source) &&
    !matches.some((m) => m.currency === "AUD")
  ) {
    const digits = abn[1].replace(/\D/g, "");
    const weights = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
    const sum = weights.reduce(
      (n, weight, i) => n + weight * (Number(digits[i]) - (i === 0 ? 1 : 0)),
      0,
    );
    if (sum % 89 === 0) matches.push({ currency: "AUD", evidence: abn[0] });
  }
  const post = header.match(/\b[A-Z]{1,2}[0-9O][A-Z0-9]? +\d[A-Z]{2}\b/i);
  if (
    post &&
    /\b020(?:[ -]*\d){8}\b/.test(header) &&
    /\bVAT *(?:number|no\.?) *:? *(?:\d[ -]*){9}(?!\d)/i.test(source) &&
    !matches.some((m) => m.currency === "GBP")
  )
    matches.push({ currency: "GBP", evidence: post[0] });
  // Require independent local signals. GST and "Rs" alone are shared
  // across countries, and a menu in Italian need not be in Italy.
  const canadianPost = header.match(
    /\b[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z] *\d[ABCEGHJ-NPRSTV-Z]\d\b/i,
  );
  if (
    canadianPost &&
    /\bGST\s*#\s*:?\s*\d{9}\b/i.test(source) &&
    !matches.some((m) => m.currency === "CAD")
  )
    matches.push({ currency: "CAD", evidence: canadianPost[0] });
  const indianTax = header.match(
    /\bGST(?:IN)?[ :.-]+\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]{3}\b/i,
  );
  if (
    indianTax &&
    /\b[A-Z]{3,}[ ,-]+[1-9]\d{5}\b/i.test(header) &&
    /\btotal +Rs\.? *\d/i.test(source) &&
    !matches.some((m) => m.currency === "INR")
  )
    matches.push({ currency: "INR", evidence: indianTax[0] });
  // Pre-GST Indian bills identify the seller with an eleven-digit TIN.
  // Require a city and PIN together in the header and a separate VAT charge.
  const indianAddress = header.match(/\b(?:New Delhi|Mumbai|Kolkata|Chennai|Bengaluru|Bangalore|Hyderabad|Pune)[ ,:-]+[1-9]\d{5}\b/i);
  if (indianAddress && /\bTIN\s+No\.?[ .:-]+\d{11}\b/i.test(header) &&
      /^\*?VAT\b[^\n]*\d+[.,]\d{2}\s*$/im.test(source) && !matches.some(m=>m.currency==="INR"))
    matches.push({currency:"INR",evidence:indianAddress[0]});
  const fiscal = source.match(/\bdocumento\s+fiscale\b/i);
  if (
    fiscal &&
    /\bCOPERTI +\d+/i.test(header) &&
    /\b[A-Z]{3,} +\([A-Z]{2}\)/i.test(header) &&
    /^TOTALE +\d+[.,]\d\d *$/im.test(source) &&
    !matches.some((m) => m.currency === "EUR")
  )
    matches.push({ currency: "EUR", evidence: fiscal[0] });
  const malaysia =
    header.match(/\b\d{5}[ ,]+Kuala Lumpur\b/i) ??
    (/\bSdn\.?\s+Bhd\.?\b/i.test(header) && /\bGST ID No\.? *:/i.test(header)
      ? header.match(/\b(?:Selangor|Kuala Lumpur|Penang|Johor Bahru|Kuching)\b/i) : null) ??
    (/\bTel\.? *:? *\+?60(?:[ -]*\d){8,10}\b/i.test(header)
      ? header.match(
          /\b\d{5}[ ,]+(?:Langkaw[it1]|Selangor|Penang|Johor Bahru|Malacca|Kuching)\b/i,
        )
      : null);
  if (malaysia && !matches.some((m) => m.currency === "MYR"))
    matches.push({ currency: "MYR", evidence: malaysia[0] });
  // Combine independent address, phone and tax clues. Keep conflicting
  // countries in the candidate list so the caller can abstain.
  const add = (currency: string, clue: RegExpMatchArray | null) => {
    if (clue && !matches.some((m) => m.currency === currency))
      matches.push({ currency, evidence: clue[0] });
  };
  const address = header.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (/\b(?:VAT|Tel\s*(?:No\.?)?\s*:?\s*[0O]\d{3,4})\b/i.test(source))
    add("GBP", address.match(/\bLondon +[A-Z]{1,2}\d[A-Z\d]? +\d[A-Z]{2}\b/i));
  if (/\bTel\s*(?:No\.?)?\s*:?\s*[0O](?:[ -]*\d){10}\b/i.test(header))
    add("GBP", address.match(/, +[A-Z]{1,2}\d[A-Z\d]? +\d[A-Z]{2}\b/i));
  if (/\b(?:HST|GST|TPS|TVQ)\b/i.test(source)) {
    // A province immediately followed by a Canadian postal code and
    // a domestic tax label is stronger than the account's default dollar.
    add("CAD", address.match(/\b(?:A\.?B|B\.?C|M\.?B|N\.?[BLSUT]|O\.?N|P\.?E|Q\.?C|S\.?K|Y\.?T)\.?[, ]+[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z] *\d[ABCEGHJ-NPRSTV-Z]\d\b/i));
    add("CAD", address.match(/\b(?:Toronto,? *ON|Montreal,? *QC)\b/i));
    if (/\.ca\b/i.test(source) && /\((?:416|647|905|289|365)\)/.test(header))
      add(
        "CAD",
        address.match(/\bON[ _]+[A-Z][A-Z0-9][A-Z] +[0-9][A-Z][0-9]\b/i),
      );
    if (/\.ca\b/i.test(source))
      add(
        "CAD",
        address.match(
          /\b(?:ON|QC|BC|AB)[ _]+[A-Z][0-9][A-Z] +[0-9][A-Z][0-9]\b/i,
        ),
      );
  }
  if (/\bSDN\.? +BHD\b/i.test(header) && /\bGST\b/i.test(header))
    add("MYR", header.match(/\b\d{5}[ ,]+Kuala Lu(?:rn|m)pur\b/i));
  // A Dubai landline corroborates a Jumeirah Lakes Towers cluster address.
  // Neither the abbreviation nor a domestic calling prefix is unique alone.
  if (/\b(?:Tel|Phone)[:. ]+(?:\+971[ -]?4|04)(?:[ -]?\d){7}\b/i.test(header))
    add("AED", header.match(/\b(?:JLT|Jumeirah Lakes Towers) +Cluster +[A-Z]\b/i));
  add(
    "AED",
    header.match(
      /^ *(?:Jumeirah Beach Residence|Dubai Marina|Downtown Dubai) *$/im,
    ),
  );
  return matches;
}

export function inferReceiptLocationCurrency(text: string) {
  const matches = receiptLocationCandidates(text);
  return matches.length === 1 ? matches[0] : null;
}

/** Purchase total and declared transaction currency outrank currencies on line items or tender. */
export function readPrintedReceiptCurrency(text: string, region: string | null = null) {
  const { body } = splitReceiptPromotionalFooter(text.normalize("NFKC"));
  const primary = new Map<string, string>();
  const amounts = new Map<string, string>();
  const lines = body.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  // LE can be ordinary text on a French receipt. Require Egyptian context
  // and the repeated unit alongside actual prices on distinct sale rows.
  if (/\b(?:Egypt|Egyptian|Cairo)\b/i.test(body)) {
    const priced = lines.filter(line => !secondaryAmount.test(line) &&
      /(?:\bL\.?E\.?[ \t]*\d+[.,]\d{1,2}\b|\b\d+(?:[.,]\d{1,2})?[ \t]+L\.E\.?(?=\s|$))/u.test(line));
    if (new Set(priced).size >= 2) amounts.set("EGP", "LE");
  }
  for (const [index, line] of lines.entries()) {
    if (secondaryAmount.test(line)) continue;
    // An OCR-damaged OPEN timestamp (e.g. 3PEN) can look like Peruvian
    // currency. Require a timestamp and a neighboring CLOSE marker.
    if (/^[03O]PEN *:? *[0-9Il]{1,2}\/[0-9Il]{1,2}\/\d{2,4} +\d{1,2} *: *\d{2}/i.test(line) &&
        /^CLOSE\b/i.test(lines[index+1]??"")) continue;
    // Currency units above a printed price column also survive OCR as a
    // separate line. Require a financial column heading adjacent to the unit.
    // A till can declare the currency in the line-total column while
    // printing bare numbers for every price. Ignore product and tender text.
    const priceColumn = /^(?:item|desc(?:ription)?|sku)\b.{0,32}\b(?:qty|quantity)\b.{0,16}\bprice\s+(?:([A-Z]{2,3})\s*\(total\)|total\s*\(([A-Z]{2,3})\))$/i.exec(line);
    if (priceColumn && lines.slice(index + 1).some(row =>
      /^(?:sub\s*total|grand total)\s*:?\s*\d+[.,]\d{2}$/i.test(row))) {
      const unit = priceColumn[1] ?? priceColumn[2];
      if (unit === unit.toUpperCase()) {
        for (const [currency, evidence] of currencyMarks(unit, true, region)) amounts.set(currency, evidence);
      }
    }
    const previousLine = lines[index - 1] ?? "";
    const amountTaxHeader = /^tax code\s*%?$/i.test(previousLine) ? lines[index - 2] ?? "" : previousLine;
    // Bare RM can also mean room. Require an item heading and a priced row.
    // Explicit currency on the payable still takes precedence.
    if (/^(?:qty|oty|quantity)\s+(?:items?|description)(?:\s+(?:price|amount|amt))?\s+RM$/i.test(line) &&
        lines.slice(index + 1, index + 6).some(row =>
          /[a-z].*\s\d[\d,]*\.\d{2}(?:\s+(?:SR|ZR|ES|TX))?$/i.test(row) &&
          !saleTotal.test(row) && !secondaryAmount.test(row))) {
      amounts.set("MYR", line);
    }
    const pairedUnits = /^\(RM\)\s+\(RM\)$/i.test(line) &&
      /\b(?:(?:amount|amt)\s+tax|(?:unit\s+)?price\s+(?:total|amount|amt))\s*$/i.test(amountTaxHeader);
    if (pairedUnits || /\b(?:amount|amt|price)[ \t]*\(RM\)(?=$|\s)/i.test(line) ||
        (/^\(RM\)$/i.test(line) && /\b(?:amount|amt|price)\s*$/i.test(lines[index - 1] ?? ""))) {
      amounts.set("MYR", "(RM)");
    }
    const match = line.match(saleTotal) ?? line.match(declaredCurrency);
    if (match) {
      const value = line.slice(match[0].length).replace(/^\s*[:：=]\s*/u, "");
      const next = lines[index + 1] ?? "";
      const wrapped = /^[\s:：=]*$/u.test(value) && !secondaryAmount.test(next) && !saleTotal.test(next);
      const amountText = (wrapped ? next : value).trim();
      // The plain P glyph is ambiguous outside a peso-denominated receipt.
      // Require a printed Philippine location on this document as well.
      if (/^P[ \t]*\d[\d,]*\.\d{2}$/u.test(amountText) && inferReceiptLocationCurrency(body)?.currency === "PHP") {
        primary.set("PHP", "P");
      }
      for (const [currency, evidence] of currencyMarks(amountText, true, region)) {
        primary.set(currency, evidence);
      }
      continue;
    }
    // Between subtotal and payable, SVC often labels the service fee,
    // including flat charges with no percent sign. Preserve explicit codes
    // on the total, currency declaration and ordinary product prices.
    if (/^svc\s*:?\s*\d[\d.,]*$/i.test(line) &&
        lines.slice(Math.max(0,index-5),index).some(s=>/^sub\s*(?:total|ttl)\b/i.test(s)) &&
        lines.slice(index+1,index+6).some(s=>saleTotal.test(s))) continue;
    for (const [currency, evidence] of currencyMarks(line, false, region)) amounts.set(currency, evidence);
  }
  // A payment or rewards balance is secondary. A labeled balance due
  // can supply a missing currency when it repeats the final printed total.
  if (!primary.size && !amounts.size) {
    const totals = lines.flatMap(line => /^(?:grand +)?total(?: +due)? *:? *(\d+[.,]\d\d)$/i.exec(line)?.slice(1) ?? []);
    const final = totals[totals.length - 1];
    for (const line of lines) {
      const due = /^balance +due *:? *([£€₱]|[A-Z]{3}) *(\d+[.,]\d\d)$/i.exec(line);
      if (!due || due[2] !== final) continue;
      for (const [currency, evidence] of currencyMarks(line, false, region)) amounts.set(currency, evidence);
    }
  }
  const candidates = primary.size ? primary : amounts;
  if (candidates.size > 1) return { kind: "conflict" as const, currencies: [...candidates.keys()].sort() };
  const entry = candidates.entries().next().value;
  return entry ? { kind: "printed" as const, currency: entry[0], evidence: entry[1] } : null;
}

type ReceiptCurrencyCandidate = {
  currency: string | null;
  currency_source_text?: string | null;
  confidence_score: number;
  parser_evidence: { page?: number | null; source_text?: string | null; reason: string };
};

export function hasRegionalReceiptCurrencyEvidence(currency: string | null, text: string) {
  if (currency === "KRW") return /\bKRW\b|[₩￦]|\d[\d,.\s]*원(?=$|[\s).,])/iu.test(text);
  // An isolated Rp token without its printed amount is incomplete evidence.
  // Requiring the monetary context also rejects symbols appended by inference.
  if (currency === "IDR") return /\b(?:IDR|rupiah)\b|\bRp\.?[ \t]*\d/iu.test(text);
  return true;
}

// Model confidence is not proof of a currency. Enforce the regional evidence
// contract before creating rows; the unmodified model response stays in audit.
export function enforceRegionalReceiptCurrencyEvidence<T extends ReceiptCurrencyCandidate>(details: T): T {
  const evidence = [details.currency_source_text, details.parser_evidence.source_text].filter(Boolean).join("\n");
  if (hasRegionalReceiptCurrencyEvidence(details.currency, evidence)) return details;
  return { ...details, currency: null,
    confidence_score: Math.min(details.confidence_score, details.confidence_score <= 1 ? .5 : 50),
    parser_evidence: { ...details.parser_evidence,
      reason: `${details.parser_evidence.reason} Currency requires review: no quoted currency evidence.` },
  };
}
