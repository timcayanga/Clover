import { singlePrintedPurchaseDate } from "./receipt-date-evidence";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { balanced, sum } from "./receipt-checked-layout";
import { meta } from "./receipt-layout-features";
import { money } from "./receipt-balanced-columns";

// Registers can repeat a unit price and a line extension in different columns.
// Keep the description verbatim. Only remove the pricing suffix if both numbers,
// the quantity, the complete basket and the settlement agree.
const value = "(\\d{1,7}(?:[.,] *\\d(?: *\\d)?)?)";
const units: Record<string, string> = {
  USD: "(?:USD|US\\$|\\$)",
  CAD: "(?:CAD|C\\$|\\$)",
  AUD: "(?:AUD|A\\$|\\$)",
  SGD: "(?:SGD|S\\$|\\$)",
  GBP: "(?:GBP|£)",
  EUR: "(?:EUR|€)",
  PHP: "(?:PHP|₱)",
  EGP: "(?:EGP|L\\.?E\\.?)",
  INR: "(?:INR|Rs\\.?|₹)",
};

function minor(s: string) {
  const [whole, fraction = ""] = s.replace(/ /g, "").split(/[.,]/);
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

// A stylized initial can be recognized twice on a logo. Confirm the
// spelling independently in the store's printed sign-off before repairing it.
function printedStoreHeading(current: string | null, rows: string[]) {
  const logo = rows[0] ?? "";
  if ((current && current !== logo) || !/^[A-Z0-9][A-Z]{4,29}$/.test(logo)) return;
  const footer = rows.findIndex((row) =>
    /^thank you for shopping(?: at)?$/i.test(row),
  );
  if (footer < 3) return;
  const brand = logo.slice(1);
  if (rows[footer + 1]?.split(/\s+/)[0].toUpperCase() !== brand) return;
  const suffix = (rows[1] ?? "").normalize("NFD").replace(/\p{M}/gu, "");
  // Restrict OCR substitutions to the printed retail descriptor.
  const matched = /^(FOO[DU]|GROCERY|DEPARTMENT) (?:S|5)TORES$/.exec(suffix);
  if (!matched) return;
  return (
    brand + " " + (matched[1] === "FOOU" ? "FOOD" : matched[1]) + " STORES"
  );
}

export function printedUnitExtensions(p: Bill, rows: string[]): Bill | null {
  const heading = rows.findIndex((s) =>
    /^descr[iIl]pt[iIl]on\s+(?:(?:pr[iIl]ce\s+[qo]ty\s+tota[l!])|(?:qty[\\|/Il]?we[iIl]ght\s+amount))$/i.test(
      s,
    ),
  );
  const text = rows.join("\n");
  if (
    heading < 0 ||
    rows.filter((s) => /^(?:sales|purchase|cash) receipt$/i.test(s)).length !==
      1 ||
    p.currencyWarning ||
    /\b(?:refund|return|void|coupon|discount applied|credit note|split tender|exchange rate)\b/i.test(
      text,
    )
  )
    return null;
  const localPound =
    /\b(?:Egypt|Cairo|EGP)\b/i.test(text) &&
    /\bL\.?E\.?\s*\d|\d\s+L\.E\b/.test(text);
  const printedCodes = [
    ...new Set(
      text.match(
        /\b(?:USD|CAD|AUD|SGD|GBP|EUR|PHP|EGP|INR|NZD|HKD|AED|JPY)\b/g,
      ) ?? [],
    ),
  ];
  if (
    printedCodes.length > 1 ||
    (localPound && printedCodes.some((code) => code !== "EGP"))
  )
    return null;
  const currency = localPound ? "EGP" : printedCodes[0];
  const unit = units[currency];
  if (
    !unit ||
    p.currencyMentions?.some((code) => code !== currency) ||
    (p.currency !== currency && p.currency !== "USD")
  )
    return null;
  const unitQuantity = new RegExp(
    "^(.+?)\\s+" +
      unit +
      "\\s*" +
      value +
      "(?:\\s+(\\d{1,3}))?\\s+" +
      unit +
      "\\s*" +
      value +
      "\\*?$",
    "i",
  );
  const weightPrice = new RegExp(
    "^(.+?)\\s+(\\d{1,4}(?:[.]\\d{1,3})?)\\s*@\\s*" +
      value +
      "\\s+" +
      unit +
      "\\s+" +
      value +
      "\\s+" +
      unit +
      "$",
    "i",
  );
  const weighted = /weight|we[lI]ght/i.test(rows[heading]);
  const priceAt = (label: string, row: string, suffix = false) => {
    const token = suffix ? value + "\\s*" + unit : unit + "\\s*" + value;
    const m = new RegExp("^" + label + "\\s*:?\\s*" + token + "$", "i").exec(
      row,
    );
    return m ? minor(m[1]) : null;
  };
  const items: Bill["items"] = [];
  let i = heading + 1;
  for (; i < rows.length; i++) {
    const row = (weighted ? weightPrice : unitQuantity).exec(rows[i]);
    if (!row) break;
    const name = row[1].trim();
    if (!/\p{L}{2}/u.test(name) || meta.test(name.split(/\s+/)[0])) return null;
    const qty = Number(weighted ? row[2] : (row[3] ?? 1));
    const unit = minor(weighted ? row[3] : row[2]);
    const extended = minor(row[4]);
    if (
      !(qty > 0 && unit > 0 && extended > 0) ||
      Math.round((Math.round(qty * 1000) * unit) / 1000) !== extended
    )
      return null;
    items.push({
      description: name,
      amount: money(extended),
      unitPrice: Number.isInteger(qty) ? money(unit) : null,
      quantity: Number.isInteger(qty) ? qty : null,
    });
  }
  if (!items.length) return null;
  const pay = sum(items);
  // Inclusive sales tax may be disclosed between the goods and the payable.
  const tax = priceAt("sales\\s*tax\\s+\\d+(?:\\.\\d+)?%", rows[i] ?? "");
  if (tax !== null) i++;
  const rawTotal = rows[i++] ?? "";
  const total =
    priceAt("total(?: amount)?", rawTotal) ??
    (/^total:\s*(\d+[.,]\d{2})$/i.test(rawTotal)
      ? minor(rawTotal.split(":")[1].trim())
      : null);
  // Some weight-based tills print the card settlement directly after the
  // item table. A damaged final digit can be checked against the exact card
  // debit, the item count and every quantity × unit price.
  if (weighted && /^credit card\b/i.test(rows[i] ?? "")) {
    const card = priceAt(
      "credit card(?:\\s*\\([^()]{1,16}\\))?",
      rows[i],
      true,
    );
    const printed = /^t[oa]tal:\s*(\d+\.\d[\d)])$/i.exec(rawTotal);
    const tender = /^total tendered:\s*(\d+\.\d[\d)])$/i.exec(
      rows[i + 1] ?? "",
    );
    const change = /^(?:.{0,14}\s+)?change [dc]ue:\s*0\.0[0)]$/i.test(
      rows[i + 2] ?? "",
    );
    const count = rows
      .slice(i + 3)
      .filter((row) => /^total items sold:\s*\d+$/i.test(row));
    const agrees = (digits: string) =>
      digits.endsWith(")")
        ? money(pay).slice(0, -1) === digits.slice(0, -1)
        : digits === money(pay);
    if (
      !printed ||
      !tender ||
      card !== pay ||
      !change ||
      count.length !== 1 ||
      Number(count[0].split(":")[1]) !== items.length ||
      !agrees(printed[1]) ||
      !agrees(tender[1]) ||
      rows
        .slice(i + 3)
        .some((row) =>
          /^(?:credit card|cash|tendered|total tendered|amount paid)\b/i.test(
            row,
          ),
        )
    )
      return null;
    return balanced({ ...p, currency }, items, pay);
  }
  if (total !== pay) return null;
  if (p.tax && Number(p.tax) !== 0 && tax !== Math.round(Number(p.tax) * 100)) {
    const vat = rows
      .slice(i)
      .map((s) => /^VAT:\s*(\d+[.,]\d{2})$/i.exec(s))
      .filter(Boolean);
    const sub = rows
      .slice(i)
      .map((s) => /^subtotal:\s*(\d+[.,]\d{2})$/i.exec(s))
      .filter(Boolean);
    if (
      tax !== null ||
      vat.length !== 1 ||
      sub.length !== 1 ||
      minor(vat[0]![1]) !== Math.round(Number(p.tax) * 100) ||
      minor(vat[0]![1]) + minor(sub[0]![1]) !== pay
    )
      return null;
  }
  let tender: number, change: number;
  if (weighted) {
    const cash = priceAt("cash", rows[i++] ?? "", true);
    const paid = /^tota[lt] tendered:\s*(\d+[.,]\d{2})$/i.exec(rows[i++] ?? "");
    const back = /^change due:\s*-?(\d+[.,]\d{2})$/i.exec(rows[i++] ?? "");
    if (cash === null || !paid || !back || cash !== minor(paid[1])) return null;
    tender = cash;
    change = minor(back[1]);
  } else {
    const due = priceAt("net amount", rows[i++] ?? "");
    const paid = priceAt(
      "(?:cash(?:\\s*\\(egypt\\))?|credit card) tendered",
      rows[i++] ?? "",
    );
    if (due !== pay || paid === null) return null;
    if (
      rows.slice(i).filter((s) => /^change (?:due|cash)\b/i.test(s)).length !==
      1
    )
      return null;
    const back = rows
      .slice(i, i + 4)
      .map((row) => priceAt("change (?:due|cash\\s*\\(egypt\\))", row))
      .filter((n) => n !== null);
    if (back.length !== 1) return null;
    tender = paid;
    change = back[0];
  }
  if (
    tender - change !== pay ||
    rows
      .slice(i)
      .some((s) =>
        /^total(?: amount)?\s*[:\d$£€₱]|^(?:credit card|card|cash)(?:\s*\([^)]*\))? tendered/i.test(
          s,
        ),
      )
  )
    return null;
  return balanced({ ...p, currency, tax: null }, items, pay, {
    merchant: printedStoreHeading(p.merchantName, rows),
  });
}

function saleDate(
  previous: string | null,
  day: string,
  month: string,
  year: string,
) {
  const number =
    "jan feb mar apr may jun jul aug sep oct nov dec"
      .split(" ")
      .indexOf(month.toLowerCase()) + 1;
  const date =
    year + "-" + String(number).padStart(2, "0") + "-" + day.padStart(2, "0");
  const iso = date + "T00:00:00.000Z";
  return number &&
    Number.isFinite(Date.parse(iso)) &&
    new Date(iso).toISOString() === iso &&
    (!previous || previous.slice(0, 10) === date)
    ? iso
    : null;
}

// Some registers prefix the payable with a product count. Use it to
// delimit item rows, then check cash less change independently.
export function countedBalanceDue(p: Bill, rows: string[]): Bill | null {
  const due = /^([1-9]\d?) balance due\s+£\s*(\d+\.\d{2})$/i;
  const end = rows.findIndex(row => due.test(row));
  if (end < 1 || p.currency !== "GBP" || p.currencyWarning ||
      rows.filter(row => due.test(row)).length !== 1) return null;
  const [, count, payable] = due.exec(rows[end])!;
  if (end < Number(count)) return null;
  const cash = /^cash\s+£\s*(\d+\.\d{2})$/i.exec(rows[end + 1] ?? "");
  const change = /^change\s+£\s*(\d+\.\d{2})$/i.exec(rows[end + 2] ?? "");
  if (!cash || !change || minor(cash[1]) - minor(change[1]) !== minor(payable)) return null;

  const items: Bill["items"] = [];
  for (const row of rows.slice(end - Number(count), end)) {
    const match = /^([^£]+?)\s+£\s*(\d+\.\d{2})$/.exec(row);
    if (!match || meta.test(match[1]) || !/\p{L}{2}/u.test(match[1])) return null;
    items.push({description: match[1], amount: money(minor(match[2]))});
  }
  const result = balanced(p, items, minor(payable), {settled: true});
  if (!result || p.billDate || p.disputedSaleDate) return result;
  const stamps = rows.slice(end + 3).flatMap(row => {
    const m = /^(?:[\w#-]+\s+)*([01]?\d|2[0-3]):[0-5]\d:[0-5]\d\s+(\d{1,2})([A-Z]{3})(20\d{2})$/i.exec(row);
    return m ? [saleDate(null, m[2], m[3], m[4])] : [];
  });
  return stamps.length === 1 && stamps[0] ? {...result, billDate: stamps[0]} : result;
}

// An approved card slip may show only Amount, optional Tip and Total.
// Preserve those roles exactly; neither the authorization nor the repeated
// total is another purchase. Leave a slip without a register date in review.
export function terminalChargeSummary(p: Bill, rows: string[]): Bill | null {
  const text = rows.join("\n");
  if (!["CAD","USD"].includes(p.currency) || p.currencyWarning ||
      p.currencyMentions.some(code => code !== "CAD") ||
      /\b(?:USD|DCC|cashback|refund|void|declined|unpaid|pre-?auth|adjustment|balance due)\b/i.test(text) ||
      !rows.some(s => /^[- ]*transaction record$/i.test(s)) ||
      !rows.some(s => /^auth\s*#\s*:?\s*\w+/i.test(s)) ||
      !rows.some(s => /^approved$/i.test(s)) || !rows.some(s => /^purchase$/i.test(s))) return null;
  const match = /^amount\s+\$\s*(\d+\.\d{2})\n(?:tip\s+\$\s*(\d+\.\d{2})\n)?total\s+\$\s*(\d+\.\d{2})$/im.exec(text);
  if (!match || rows.filter(row => /\$\s*\d+\.\d{2}/.test(row)).length !== (match[2] ? 3 : 2)) return null;
  const [,base,tip,paid] = match;
  const heading = rows.findIndex(s => /^[- ]*transaction record$/i.test(s));
  const merchant = rows[heading+1] ?? "";
  const address = rows[heading+2] ?? "";
  const city = rows[heading+3] ?? "";
  if (!/^[\p{L}][\p{L} '&.-]{2,64}$/u.test(merchant) || meta.test(merchant) ||
      !/^\d+[ -]+.+\b(?:ST|AVE|ROAD|RD|STREET)\b/i.test(address) ||
      !/^[A-Z][A-Z .'-]+ (?:AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK|YT)$/.test(city) ||
      (p.tip && Number(p.tip) !== Number(tip ?? 0))) return null;
  const stamp = rows.filter(s => /^[a-z]{3} \d{1,2},\s*20\d{2} \d{2}:\d{2}:\d{2}$/i.test(s));
  if (stamp.length !== 1) return null;
  const [,month,day,year] = /^([a-z]{3}) (\d{1,2}),\s*(20\d{2}) /i.exec(stamp[0])!;
  const date = saleDate(p.billDate,day,month,year);
  if (!date) return null;
  return balanced({...p, currency:"CAD", currencySource:"receipt_location", billDate:date, tip:null},
    [{description:"Amount", amount:base}], minor(paid), {tip:tip ? minor(tip) : 0, merchant});
}

// A terminal can call the pre-tip charge “Total”. The charged value appears
// on the card sale and again on the cardholder copy.
export function tippedCardSale(p: Bill, rows: string[]): Bill | null {
  const text = rows.join("\n");
  if (
    !["CAD", "USD"].includes(p.currency) ||
    p.currencyWarning ||
    p.currencyMentions?.some((code) => code !== "CAD") ||
    /\b(?:DCC|USD|AUD|refund|return|void|declined|partial|cashback|unpaid)\b|US\$/i.test(
      text,
    ) ||
    !/\b(?:AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK|YT)\s+[A-Z]\d[A-Z]\s*\d[A-Z]\d\b/.test(
      text,
    ) ||
    !rows.some((s) => /^auth (?:id|code):\s*\w+$/i.test(s))
  )
    return null;
  const sale =
    /^total +(?:CA)?\$([S\d]+\.\d{2})\ntip +(?:CA)?\$([S\d]+\.\d{2})\ncredit card sale +(?:CA)?[$Ş](\d+\.\d{2})$/gim;
  const matches = [...text.matchAll(sale)];
  if (
    matches.length !== 1 ||
    rows.filter((s) => /^total(?:\s|:|$)/i.test(s)).length !== 1 ||
    rows.filter((s) => /^tip(?:\s|:|$)/i.test(s)).length !== 1 ||
    rows.filter((s) => /^credit card sale\b/i.test(s)).length !== 1
  )
    return null;
  const [, printedBase, printedTip, paid] = matches[0];
  // S and 5 can be indistinguishable in thermal print. Only correct them
  // inside these two money slots when both reconcile to a separately
  // repeated, entirely numeric card charge.
  const base = printedBase.replace(/S/gi, "5");
  const tip = printedTip.replace(/S/gi, "5");
  if (
    minor(base) + minor(tip) !== minor(paid) ||
    !rows.some(
      (s) => s.replace(/^CA/i, "").split(/\s*\|\s*Method:/i)[0] === "$" + paid,
    ) ||
    (p.total && ![base, paid].includes(p.total)) ||
    (p.tip &&
      p.tip !== tip &&
      !(
        printedTip.includes("S") &&
        Number(p.tip) === Number(printedTip.replace(/S/g, ""))
      ))
  )
    return null;
  const footer = rows.findIndex((s) => /^thank you for choosing /i.test(s));
  const signoff =
    footer >= 0 ? rows[footer].replace(/^thank you for choosing /i, "") : "";
  const head = rows.slice(
    0,
    rows.findIndex((s) => /^total +(?:CA)?\$/i.test(s)),
  );
  const town = head
    .map(
      (s) =>
        /^([A-Z][A-Z .'-]+), [A-Z]{2} [A-Z]\d[A-Z] ?\d[A-Z]\d$/i.exec(s)?.[1],
    )
    .find(Boolean);
  const candidates = signoff
    ? [signoff + " " + (rows[footer + 1] ?? ""), signoff]
    : [];
  if (town) {
    for (const name of head.slice(0, 3)) {
      if (
        head.some((s) => s.toLowerCase() === (name + " " + town).toLowerCase())
      )
        candidates.push(name);
    }
  }
  // Some terminals print the merchant only once above its street address.
  // Require a complete transaction block to pair that header with this sale.
  const transaction = head.findIndex(s => /^transaction\s+#?\d+$/i.test(s));
  const items: Bill["items"] = [];
  if (transaction >= 0 && transaction < head.length - 1) {
    for (const row of head.slice(transaction + 1)) {
      const item = /^(.+?)\s+(?:CA)?\$(\d+\.\d{2})$/.exec(row);
      if (!item || !/\p{L}{2}/u.test(item[1]) || meta.test(item[1])) return null;
      items.push({description: item[1], amount: item[2]});
    }
    if (!items.length || sum(items) !== minor(base)) return null;
    if (transaction > 2 && /^[\p{L}][\p{L} .&'-]{2,64}$/u.test(head[0]) &&
        !meta.test(head[0]) && /^\d+ .+\b(?:street|avenue|road|st|ave|rd)\b/i.test(head[1]) &&
        /, (?:AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK|YT) [A-Z]\d[A-Z] ?\d[A-Z]\d$/.test(head[2]))
      candidates.push(head[0]);
  }
  const merchant = candidates
    .map((s) => s.replace(/\.$/, "").trim())
    .filter((s) => /^[\p{L}][\p{L} .&'-]{2,64}$/u.test(s))
    .map((name) => head.find((s) => s.toLowerCase() === name.toLowerCase()))
    .find(Boolean);
  if (!merchant) return null;
  const stamp = rows
    .map((s) =>
      /^(\d{1,2})-([a-z]{3})\.?-(20\d{2})\s+\d{1,2}:\d{2}:\d{2}\s*[ap](?:\.?m\.?)?$/i.exec(
        s,
      ),
    )
    .filter(Boolean);
  // The card terminal may timestamp both the purchase and authorization.
  if (!stamp.length || new Set(stamp.map(m => m!.slice(1).join("-").toLowerCase())).size !== 1)
    return null;
  const [, d, m, y] = stamp[0]!;
  const iso = saleDate(p.billDate, d, m, y);
  if (!iso) return null;
  return balanced(
    { ...p, total: null, tip: null, billDate: iso, currency: "CAD" },
    items.length ? items : [{ description: "Total", amount: base }],
    minor(paid),
    { tip: minor(tip), merchant },
  );
}

// A pump prints volume and unit price to three decimals, but charges in cents.
// Require the printed grade, unit and payable together on the same pump ticket.
export function printedPumpSale(p: Bill, rows: string[]): Bill | null {
  const text = rows.join("\n");
  if (
    p.currency !== "USD" ||
    p.currencyWarning ||
    /\b(?:refund|void|pre-?auth(?:orization)?|deposit|discount|cashback|CAD|AUD|SGD)\b/i.test(
      text,
    )
  )
    return null;
  const pump = rows.findIndex((s) => /^pump\s*#?\s*\d{1,3}$/i.test(s));
  if (pump < 2 || rows.filter((s) => /^pump\s*#?\s*\d/i.test(s)).length !== 1)
    return null;
  const grade = rows[pump + 1] ?? "";
  const volume = /^gallons\s*:?\s*(\d{1,3})\.(\d{3})$/i.exec(
    rows[pump + 2] ?? "",
  );
  const rate = /^price\s*\/\s*(?:g|gal)\s*:?\s*\$\s*(\d{1,2})\.(\d{3})$/i.exec(
    rows[pump + 3] ?? "",
  );
  const total = /^total[1l]?\s*:?\s*\$\s*(\d{1,5})\.\s*(\d{2})$/i.exec(
    rows[pump + 4] ?? "",
  );
  if (
    !/^(?:unleaded(?: (?:regular|plus|premium))?|regular(?: unleaded)?|premium(?: unleaded)?|diesel(?: fuel)?)$/i.test(
      grade,
    ) ||
    !volume ||
    !rate ||
    !total ||
    rows.filter((s) => /^total[1l]?\s*:?\s*\$/i.test(s)).length !== 1
  )
    return null;
  const pay = Number(total[1] + total[2]);
  if (
    Math.round(
      (Number(volume[1] + volume[2]) * Number(rate[1] + rate[2])) / 10000,
    ) !== pay
  )
    return null;
  const name = rows[0].trim();
  if (
    !/^[\p{L}][\p{L}\p{M}\d .&'-]{2,60}$/u.test(name) ||
    /^(?:welcome|thank you|receipt|invoice)\b/i.test(name) ||
    !/^\d{1,6} [\p{L}\d .'#-]+$/u.test(rows[1]) ||
    !/^[\p{L} .'-]+, [A-Z]{2} \d{5}(?:-\d{4})?$/u.test(rows[2] ?? "")
  )
    return null;
  const stamps = rows
    .slice(3, pump)
    .map((s) =>
      /^([A-Z][a-z]{2}) (\d{1,2}) (?:[01]?\d|2[0-3]):[0-5]\d:[0-5]\d (20\d{2})$/.exec(
        s,
      ),
    )
    .filter(Boolean);
  if (stamps.length !== 1) return null;
  const [, month, day, year] = stamps[0]!;
  const iso = saleDate(p.billDate, day, month, year);
  if (!iso) return null;
  return balanced(
    { ...p, billDate: iso },
    [{ description: grade, amount: money(pay) }],
    pay,
    { merchant: name },
  );
}

// A register can round the displayed volume while billing the exact meter
// reading. Keep the printed extension only if the table, VAT and settlement
// independently agree. Never turn the rounded volume into an exact quantity.
export function printedMeterCharge(
  p: Bill,
  lines: string[],
  witness?: Record<string, unknown>,
): Bill | null {
  if (
    !p.requiresReview ||
    p.reviewOnlyItems?.length ||
    p.currencyWarning ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding ||
    !/^[A-Z]{3}$/.test(p.currency) ||
    p.items.some((i) => i.participantIds?.length || i.complimentary)
  )
    return null;
  const heads = lines.flatMap((s, i) =>
    /^description\s+qty\.?\s+price\s+[\p{L}]{3,9}$/iu.test(s) ? [i] : [],
  );
  if (
    heads.length !== 1 ||
    lines.some((s) =>
      /^(?:refund|return|void|discount|preauthorization)\b/i.test(s),
    )
  )
    return null;
  const start = heads[0] + 1,
    label = lines[start],
    currency = p.currency;
  if (!label || !/\p{L}{2}/u.test(label) || meta.test(label)) return null;
  const extension = new RegExp(
    "^(\\([^()]{1,20}\\))?\\s*(\\d{1,5})\\.(\\d{1,3})\\s+" +
      currency +
      "(\\d+\\.\\d{2})\\s+" +
      currency +
      "(\\d+\\.\\d{2})(?: [A-Z])?$",
    "i",
  ).exec(lines[start + 1] ?? "");
  if (!extension) return null;
  const [, suffix, whole, fraction, unit, gross] = extension;
  const scale = 10 ** fraction.length,
    volume = Number(whole + fraction),
    rate = minor(unit),
    pay = minor(gross);
  // Half a displayed volume increment plus half a cent of money rounding.
  if (
    ![rate, pay, volume, volume * rate, pay * scale].every(
      Number.isSafeInteger,
    ) ||
    !rate ||
    !pay ||
    !volume ||
    volume % scale === 0 ||
    Math.abs(volume * rate - pay * scale) * 2 > rate + scale ||
    (p.total && p.total !== gross) ||
    (p.items.length && sum(p.items) === pay)
  )
    return null;
  const printed = (prefix: string) =>
    new RegExp("^" + prefix + " " + currency + "(\\d+\\.\\d{2})$", "i");
  const grossRow = printed("total \\(incl\\. VAT\\)");
  if (
    grossRow.exec(lines[start + 2] ?? "")?.[1] !== gross ||
    lines.filter((s) => grossRow.test(s)).length !== 1
  )
    return null;
  const tail = lines.slice(start + 3);
  const amounts = (prefix: string) =>
    tail.flatMap((s) => {
      const m = printed(prefix).exec(s);
      return m ? [m[1]] : [];
    });
  const net = amounts("Subtotal \\(\\d+(?:\\.\\d+)?% VAT\\)"),
    taxes = amounts("VAT Am[o0]u[nr]t"),
    tender = amounts("payment cash tendered");
  if (
    net.length !== 1 ||
    taxes.length !== 1 ||
    tender.length !== 1 ||
    tender[0] !== gross ||
    minor(net[0]) + minor(taxes[0]) !== pay ||
    (p.tax && p.tax !== taxes[0]) ||
    (p.subtotal && p.subtotal !== net[0])
  )
    return null;
  let description = label + (suffix ? " " + suffix : "");
  if (witness) {
    if (
      p.items.length ||
      witness.currency !== currency ||
      Number(witness.total) !== Number(gross) ||
      !Array.isArray(witness.line_items) ||
      witness.line_items.length !== 1
    )
      return null;
    const row = witness.line_items[0],
      key = (s: string) =>
        s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
    if (
      !row ||
      typeof row.description !== "string" ||
      key(row.description) !== key(description) ||
      Number(row.amount) !== Number(gross) ||
      Number(row.quantity) !== Number(whole + "." + fraction) ||
      Number(row.unit_price) !== Number(unit) ||
      !(
        Number(row.confidence_score) >= 85 &&
        Number(row.confidence_score) <= 100
      )
    )
      return null;
    description = row.description;
  }
  // A dealer heading and a separately printed branded product agree on
  // the storefront. This avoids using a street from the top of the slip.
  const headsWithDealer = lines.slice(0, start).flatMap((line) => {
    const m = /^([A-Z][A-Z0-9 '&.-]{1,32})\s+Dealer\s*:/.exec(line);
    return m && label.toLowerCase().startsWith(m[1].toLowerCase() + " ")
      ? [m[1]]
      : [];
  });
  return {
    ...p,
    merchantName:
      headsWithDealer.length === 1 ? headsWithDealer[0] : p.merchantName,
    items: [{ description, amount: gross }],
    subtotal: net[0],
    tax: taxes[0],
    total: gross,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(p.confidence, 50),
    checkedLayout: "suggestion",
  };
}

// Currency prefixes delimit the two price columns even when the OCR engine
// splits off the cents. Interpret confusable glyphs only inside numeric cells.
export function recoverDamagedPriceColumns(p: Bill, rows: string[]): Bill | null {
  const unit = units[p.currency];
  if (!unit || p.currencyWarning || p.currencyMentions?.some(code => code !== p.currency)) return null;
  const header = /^descr[il]pt[il]on pr[il]ce [aoq]ty tota[l!]$/i;
  const start = rows.findIndex(row => header.test(row));
  if (start < 0 || rows.filter(row => header.test(row)).length !== 1) return null;
  const numberCell = "([0-9ISOl]+[.,][0-9ISOl]{0,2})";
  const prefix = unit + "\\s*";
  const product = new RegExp("^(.+?)\\s+" + prefix + numberCell +
    "(?:\\s+([1-9]\\d?))?\\s+" + prefix + "([0-9ISOl]+[.,][0-9ISOle?]{0,2})\\*?$", "i");
  const normalized = (s: string) => s.toUpperCase().replace(/[IL]/g, "1").replace(/S/g, "5").replace(/O/g, "0").replace(",", ".");
  const items: Bill["items"] = [];
  let i = start + 1;
  if (/^[= ─-]{3,}$/.test(rows[i] ?? "")) i++;
  while (i < rows.length) {
    const m = product.exec(rows[i]);
    if (!m) break;
    const name = m[1].trim();
    if (!/\p{L}{2}/u.test(name) || meta.test(name)) return null;
    const quantity = Number(m[3] || 1);
    const price = minor(normalized(m[2]));
    let gross = normalized(m[4]);
    const following = rows[i + 1] ?? "";
    if (/^\d{2}$/.test(following) && /[.,][0-9E?]?$/.test(gross)) {
      const cents = gross.split(".")[1];
      if (/^\d$/.test(cents) && !following.startsWith(cents)) return null;
      gross = gross.split(".")[0] + "." + following;
      i++;
    }
    if (!/^\d{1,7}\.\d{0,2}$/.test(gross) || !price || quantity * price !== minor(gross)) return null;
    items.push({description: name, quantity, unitPrice: money(price), amount: money(minor(gross))});
    i++;
  }
  if (items.length < 2) return null;
  const tail = rows.slice(i);
  if (tail.length < 3 || tail.some(row => /\b(?:refund|discount|split tender|cashback|service charge|gratuity)\b/i.test(row))) return null;
  const tender = new RegExp("^cash\\b[^0-9]{0,32}\\s+" + prefix + "(\\d+[.,]\\d{2})$", "i");
  const change = new RegExp("^change\\b[^0-9]{0,32}\\s+" + prefix + "(\\d+[.,]\\d{2})$", "i");
  const matches = (pattern: RegExp) => tail.flatMap(row => {
    const m = pattern.exec(row); return m ? [m[1]] : [];
  });
  const cashIndex = tail.findIndex(row => tender.test(row));
  if (cashIndex < 1 || !change.test(tail[cashIndex + 1] ?? "") ||
      tail.slice(0, cashIndex).some(row => !/^(?:sales\s*tax\b|salesTax\s|(?:t[oa][tl]al|n[eo]t) am(?:ou|nou)nt\b)/i.test(row))) return null;
  const cash = matches(tender), back = matches(change);
  const payable = matches(new RegExp("^(?:t[oa][tl]al|n[eo]t) am(?:ou|nou)nt\\s*:?\\s*" + prefix + numberCell + "$", "i"));
  const pay = sum(items);
  if (cash.length !== 1 || back.length !== 1 || !payable.length ||
      payable.some(v => minor(normalized(v)) !== pay) || minor(cash[0]) - minor(back[0]) !== pay) return null;
  const heading = rows[0]?.trim(), descriptor = rows[1]?.trim();
  const merchant = printedStoreHeading(p.merchantName, rows) ?? (heading && p.merchantName === heading &&
    /^(?:FOOD|GROCERY|DEPARTMENT) STORES?$/i.test(descriptor) &&
    !/(?:food|grocery|department) stores?$/i.test(heading)
    ? heading + " " + descriptor : undefined);
  const result = balanced(p, items, pay, {merchant});
  if (!result || result.billDate || result.disputedSaleDate) return result;
  // On a labeled register timestamp a faint second slash can become "1".
  // Only repair an unambiguously day-first date and validate the whole receipt.
  const original = rows.join("\n");
  const repaired = original.replace(
    /^(date[ \t]*:[ \t]*)(1[3-9]|2\d|3[01])\/(0?[1-9]|1[0-2])1(20\d\d)(?=[ \t]+time[ \t]*:[ \t]*(?:[01]?\d|2[0-3]):[0-5]\d\b)/gim,
    "$1$2/$3/$4",
  );
  if (repaired === original) return result;
  const date = singlePrintedPurchaseDate(repaired);
  return date ? {...result, billDate: date} : result;
}
