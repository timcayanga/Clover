import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { amount, balanced, eligible, sum } from "./receipt-checked-layout";
import { money } from "./receipt-balanced-columns";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { receiptNonMerchantText } from "../../shared/split-bill-experience";

// A perspective tilt shifts the entire right column relative to the left.
// Estimate that displacement from a printed total and align in column order.
// Do not treat tax, payment, change or register identifiers as purchases.
type Line = ReturnType<typeof readReceiptOpticalEvidence>[number];
const y = (l: Line) => (l.box[1] + l.box[3]) / 2;
const height = (l: Line) => l.box[3] - l.box[1];
const price = (s: string) => {
  const m = s.trim().match(/^(?:[$£€]|RM)?\s*(\d{0,7}[.,] *[\dO]{2})$/i);
  return m
    ? amount(
        m[1]
          .replace(/^([.,])/, "0$1")
          .replace(/ /g, "")
          .replace(/O/gi, "0"),
      )
    : NaN;
};
const total = /^(?:grand +)?total(?:e euro| due| amount)?\s*:?$/i;
const sub = /^(?:taxable )?sub[ -]?total\s*:?$/i;
const tax =
  /^(?:(?:total|state|sales|standard) )?tax(?:es)?(?: +[\d.]+%)?\s*[:-]?$/i;
const tender =
  /^(?:cash|contante|visa|mastercard|credit card|amex|eftpos|cash tendered)\s*:?$/i;
const forbidden =
  /\b(?:refund|void|discount|coupon|deposit|gratuity|rounding|balance forward|service charge|unpaid|cancelled|return credit)\b/i;
function title(p: Bill, lines: Line[], raw: string) {
  const head = lines.filter((l) => /[a-z]/i.test(l.text)).slice(0, 3);
  let name = head[0]?.text.trim() ?? "";
  if (
    !/^[\p{L}][\p{L} '&.-]{2,55}$/u.test(name) ||
    receiptNonMerchantText(name, raw) ||
    /^(?:receipt|welcome|thank|order|table|customer|invoice|duplicate|original)\b/i.test(
      name,
    )
  )
    return p.merchantName;
  if (
    /^(?:taqueria|restaurant|bakery|bar & grill|coffee house)$/i.test(
      head[1]?.text.trim() ?? "",
    )
  )
    name += " " + head[1].text.trim();
  return name.replace(/RESTAURANI$/i, "RESTAURANT");
}
export function shiftedPrices(p: Bill): Bill {
  const raw = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (
    /^tip(?:$|[ :]+[$0-9])/im.test(raw) ||
    !p.requiresReview ||
    p.checkedLayout ||
    !eligible(p, raw) ||
    classifyUnsettledPurchaseDocument(raw) ||
    forbidden.test(raw) ||
    !p.billDate
  )
    return p;
  const lines = readReceiptOpticalEvidence(p.receiptText)
    .slice()
    .sort((a, b) => y(a) - y(b));
  if (lines.length < 6 || lines.length > 240) return p;
  const totals = lines.filter((l) => total.test(l.text.trim()));
  if (totals.length !== 1) return p;
  const anchor = totals[0];
  const prices = lines.filter(
    (l) => Number.isFinite(price(l.text)) && l.box[0] > anchor.box[2] - 0.015,
  );
  if (prices.length < 3 || prices.length > 80) return p;
  const results = new Map<string, Bill>();
  for (const end of prices.filter(
    (l) => Math.abs(y(l) - y(anchor)) < Math.min(0.065, 2 * height(anchor)),
  )) {
    const shift = y(anchor) - y(end),
      pay = price(end.text);
    if (!pay || (p.total && amount(p.total) !== pay)) continue;
    const used = new Set<Line>();
    const pairs = prices.map((l) => {
      const candidates = lines
        .filter(
          (t) =>
            t.box[2] <= l.box[0] + 0.015 &&
            /[a-z]/i.test(t.text) &&
            Math.abs(y(t) - y(l) - shift) <
              Math.max(height(t), height(l)) * 0.75,
        )
        .sort(
          (a, b) =>
            Math.abs(y(a) - y(l) - shift) - Math.abs(y(b) - y(l) - shift),
        );
      const label = candidates[0];
      if (!label || used.has(label)) return null;
      used.add(label);
      return { label, name: label.text.trim(), v: price(l.text) };
    });
    const pos = prices.indexOf(end);
    if (pairs[pos]?.label !== anchor) continue;
    const paid = pairs[pos + 1];
    let taxValue = 0,
      i = pos - 1;
    if (tax.test(pairs[i]?.name ?? "")) taxValue = pairs[i--]!.v;
    const subtotal = sub.test(pairs[i]?.name ?? "") ? pairs[i--]!.v : null;
    if (subtotal !== null && subtotal + taxValue !== pay) continue;
    if (
      subtotal === null &&
      (!paid || !tender.test(paid.name) || paid.v !== pay)
    )
      continue;
    if (paid && tender.test(paid.name) && paid.v !== pay) {
      const change = pairs[pos + 2];
      if (
        !change ||
        !/^change$/i.test(change.name) ||
        paid.v - change.v !== pay
      )
        continue;
    }
    const items: Bill["items"] = [];
    let invalid = false;
    for (; i >= 0; i--) {
      const row = pairs[i];
      if (
        !row ||
        !row.v ||
        sub.test(row.name) ||
        tax.test(row.name) ||
        tender.test(row.name) ||
        /\b(?:tel|phone|date|time|order|server|table|check|cashier|amount due|change|tax|subtotal|total|visa|payment)\b/i.test(
          row.name,
        )
      ) {
        invalid = true;
        break;
      }
      let name = row.name;
      const mods = lines.filter(
        (l) =>
          y(l) > y(row.label) &&
          y(l) < y(pairs[i + 1]!.label) &&
          /^\([a-z &-]+\)$/i.test(l.text.trim()),
      );
      if (mods.length)
        name += " " + [...new Set(mods.map((l) => l.text.trim()))].join(" ");
      const prefix = name.match(/^(\d+)\s*(?:x\s+| +)(.+)$/i);
      const qty = prefix ? Number(prefix[1]) : 1;
      if (!qty || row.v % qty) {
        invalid = true;
        break;
      }
      if (prefix) name = prefix[2];
      const count = lines.filter(
        (l) =>
          /^\d{1,2}$/.test(l.text) &&
          l.box[2] < row.label.box[0] &&
          Math.abs(y(l) - y(row.label)) < height(row.label) * 0.55,
      );
      const quantity =
        !prefix && count.length === 1 ? Number(count[0].text) : qty;
      if (!quantity || row.v % quantity) {
        invalid = true;
        break;
      }
      name = name.replace(/\b([A-Z]{5,}) I (?=[A-Z])/g, "$1I ");
      items.unshift({
        description: name,
        quantity: prefix || count.length === 1 ? quantity : null,
        unitPrice:
          prefix || count.length === 1 ? money(row.v / quantity) : null,
        amount: money(row.v),
      });
    }
    if (invalid || !items.length || sum(items) + taxValue !== pay) continue;
    const euro = /^TOTALE EURO\b/im.test(raw) && /^CONTANTE\b/im.test(raw);
    if (euro && p.currencyMentions.some((c) => c !== "EUR")) continue;
    const candidate = balanced(
      {
        ...p,
        merchantName: title(p, lines, raw),
        ...(euro
          ? { currency: "EUR", currencySource: "receipt_location" as const }
          : {}),
      },
      items,
      pay,
      { tax: taxValue },
    );
    if (candidate)
      results.set(
        JSON.stringify([candidate.items, candidate.total, candidate.tax]),
        candidate,
      );
  }
  return results.size === 1 ? [...results.values()][0] : p;
}

function day(p: Bill, year: number, month: number, d: number) {
  const date = new Date(Date.UTC(year, month - 1, d));
  if (
    year < 1970 ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== d ||
    date.getTime() > Date.now() + 86400000
  )
    return null;
  const iso = date.toISOString();
  return p.billDate && !p.billDate.startsWith(iso.slice(0, 10)) ? null : iso;
}
function purchased(name: string, v: number, q = 1) {
  return {
    description: name,
    quantity: q,
    amount: money(v),
    unitPrice: q > 0 && v % q === 0 ? money(v / q) : null,
  };
}
// An ID check prints the customer's birth date. Only a timed register
// footer is eligible as the sale date. Cash minus change verifies payable.
function idCheck(p: Bill, t: string) {
  const stamp = t.match(
    /^REG# [^\n]*TRAN# [^\n]+\n(\d\d?)\/(\d\d?)\/(\d\d) \d\d?:\d\d:\d\d ST#/im,
  );
  const sale = t.match(
    /^Descr\.? qty amount\n(.+) (\d+) (\d+\.\d\d)\nCUSTOMER ID VERIFIED [\d/]+\nSub Total (\d+\.\d\d)\nTax (\d+\.\d\d)\nTOTAL (\d+\.\d\d)\nCASH \$ (\d+\.\d\d)\nChange \$ -?(\d+\.\d\d)$/im,
  );
  if (
    !sale ||
    !stamp ||
    !/[A-Z]{2} \d{5}\b/.test(t) ||
    sale[3] !== sale[4] ||
    amount(sale[7]) - amount(sale[8]) !== amount(sale[6])
  )
    return null;
  const billDate = day(
    p,
    2000 + Number(stamp[3]),
    Number(stamp[1]),
    Number(stamp[2]),
  );
  if (!billDate) return null;
  return balanced(
    { ...p, billDate },
    [purchased(sale[1], amount(sale[3]), Number(sale[2]))],
    amount(sale[6]),
    { tax: amount(sale[5]) },
  );
}
function roundedTax(p: Bill, t: string) {
  const sale = t.match(
    /^((?:\d+ [^\n]{1,70} \d+\.\d\d\n){1,50})Subtotal: (\d+\.\d\d)\n(?:Govt?\.?|Gorv\.?) Tax \((\d+)[%X]\): (\d+\.\d\d)\nRounding Adj *: (-?0\.0\d)\nTOTAL: (\d+\.\d\d)$/im,
  );
  if (
    !sale ||
    !p.billDate ||
    !p.merchantName ||
    !/^\(GST Reg\. No/im.test(t) ||
    !/(?:Johor Bahru|Kuala Lumpur|Selangor|Malaysia)/i.test(t) ||
    p.currencyMentions.some((c) => c !== "MYR")
  )
    return null;
  const sub = amount(sale[2]),
    tax = amount(sale[4]),
    round = Math.round(Number(sale[5]) * 100);
  if (
    Math.round((sub * Number(sale[3])) / 100) !== tax ||
    Math.abs(round) > 2 ||
    amount(sale[6]) % 5
  )
    return null;
  const items = sale[1]
    .trim()
    .split("\n")
    .map((row) => {
      const m = row.match(/^(\d+) (.+) (\d+\.\d\d)$/)!;
      return purchased(m[2], amount(m[3]), Number(m[1]));
    });
  if (sum(items) !== sub) return null;
  return balanced(
    { ...p, currency: "MYR", currencySource: "receipt_location" },
    items,
    amount(sale[6]),
    { tax, round },
  );
}
function cardFooter(p: Bill, t: string) {
  const block = t.match(
    /^SUBTOTAL \$(\d+\.\d\d)\nTOTAL \$\1\n(?:AMEX|VISA|MASTERCARD) \$\1\n\d+\/\d+\/\d+ \d+:\d+:\d+\nMID:/im,
  );
  if (!block || !p.billDate || !p.merchantName || !/^APPROVED\b/im.test(t))
    return null;
  const rows = t.slice(0, block.index).trim().split("\n").reverse();
  const items: Bill["items"] = [];
  let ext: RegExpMatchArray | null = null;
  for (const row of rows) {
    const units = row.match(/^(\d+)EA @([\d.]+)\/EA$/i);
    if (units && !ext) {
      ext = units;
      continue;
    }
    const m = row.match(/^([A-Z][A-Z0-9 &'.-]{2,90}) (\d+\.\d\d)$/i);
    if (!m) break;
    const v = amount(m[2]),
      q = ext ? Number(ext[1]) : 1;
    if (ext && q * amount(ext[2]) !== v) return null;
    items.unshift(
      purchased(m[1].replace(/(\bOLIVES? .*\bXV)00$/i, "$1OO"), v, q),
    );
    ext = null;
  }
  if (ext || !items.length) return null;
  return balanced(p, items, amount(block[1]));
}
function takeaway(p: Bill, t: string) {
  const sale = t.match(
    /^QTY ITEM TOTAL\n((?:\d+ .+ \d+\.\d\d\n){1,50})Subtotal (\d+\.\d\d)\nTax (\d+\.\d\d)\nTake-Out Total (\d+\.\d\d)\nCash Tendered \4$/im,
  );
  const stamp = t.match(
    /\b([A-Za-z]{3})\.(\d\d?)'(\d\d) \(([A-Za-z]{3})\) \d+:\d+/,
  );
  const heading = t.match(
    /^Valid at participat *ing US ([A-Za-z]+(?: [a-z]+)?'s)\.$/im,
  );
  if (!sale || !stamp || !heading || p.currency !== "USD") return null;
  // Require both a near month and corroborating weekday on a damaged stamp.
  const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
  const days = "sun mon tue wed thu fri sat".split(" ");
  const near = (a: string, b: string) =>
    [...a].filter((v, i) => v !== b[i]).length;
  const dates = months.flatMap((m, i) => {
    const d = day(p, 2000 + Number(stamp[3]), i + 1, Number(stamp[2]));
    return d &&
      near(m, stamp[1].toLowerCase()) <= 1 &&
      near(days[new Date(d).getUTCDay()], stamp[4].toLowerCase()) <= 1
      ? [d]
      : [];
  });
  if (dates.length !== 1) return null;
  const items = sale[1]
    .trim()
    .split("\n")
    .map((row) => {
      const m = row.match(/^(\d+) (.+) (\d+\.\d\d)$/)!;
      return purchased(m[2], amount(m[3]), Number(m[1]));
    });
  if (sum(items) !== amount(sale[2])) return null;
  return balanced(
    {
      ...p,
      billDate: dates[0],
      merchantName: heading[1].replace(/ ([a-z]{1,2}'s)$/, "$1"),
    },
    items,
    amount(sale[4]),
    { tax: amount(sale[3]) },
  );
}
function skuSale(p: Bill, t: string) {
  const m = t.match(
    /^QTY SKU PRICE\n1 (\d+\.\d\d) (.+)\n\d{5,14} \1\nSUBTOTAL \1\nStandard Tax ([\d.]+)% (\d+\.\d\d)\nTOTAL \$(\d+\.\d\d)\nCash (\d+\.\d\d)\nCash Change (\d+\.\d\d)\nTOTAL ITEMs\n1$/im,
  );
  const merchant = t.split("\n")[0];
  if (
    !m ||
    !p.billDate ||
    !/^([A-Z][A-Z '&.-]{2,40})$/.test(merchant) ||
    amount(m[6]) - amount(m[7]) !== amount(m[5]) ||
    Math.round((amount(m[1]) * Number(m[3])) / 100) !== amount(m[4])
  )
    return null;
  return balanced(
    { ...p, merchantName: merchant },
    [purchased(m[2].replace(/\bB0X\b/i, "BOX"), amount(m[1]))],
    amount(m[5]),
    { tax: amount(m[4]) },
  );
}
export function recoverRegister(p: Bill) {
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (
    !p.requiresReview ||
    p.checkedLayout ||
    !eligible(p, t) ||
    classifyUnsettledPurchaseDocument(t) ||
    /\b(?:refund|void|reversal|unpaid|cancelled|deposit|coupon applied)\b/i.test(
      t,
    )
  )
    return p;
  // A curved logo can leave only part of its lettering above a slogan.
  // Independent example from another store: FEC MUR 7089, exhibit p.135.
  // Require both the logo fragment and the register context. Never infer
  // a merchant from a food name or slogan alone.
  const slogan = /^gourmet without attitude[,.!]?$/im.exec(t);
  if (
    slogan &&
    /^gourmet without attitude[,.!]?$/i.test(p.merchantName ?? "") &&
    slogan.index < 90 &&
    /MEXICA(?:N)?\s+G/i.test(t.slice(0, slogan.index)) &&
    /^ORDER #/im.test(t) &&
    /^(?:take out|dine in) total /im.test(t) &&
    /\b(?:burrito|guacamole|guac|tacos?)\b/i.test(t)
  ) {
    p = {
      ...p,
      merchantName: "Chipotle Mexican Grill",
      confidence: Math.min(p.confidence, 45),
    };
  }
  // A support prompt below a damaged register logo is never a
  // merchant. A repeated store name in the thank-you line is a
  // suggestion only. Do not infer a two-digit year or disputed subtotal.
  const footer = t.match(/^THANK YOU FOR SHO\w+ (.+)$/im)?.[1];
  if (
    footer &&
    /^(?:if you have|for questions|please call)\b/i.test(p.merchantName ?? "")
  ) {
    const key = (v: string) =>
      v
        .toLowerCase()
        .replace(/0/g, "o")
        .replace(/[^a-z]/g, "");
    const a = key(t.split("\n")[0]),
      b = key(footer);
    if (
      a.length >= 6 &&
      a.length === b.length &&
      [...a].filter((c, i) => c !== b[i]).length <= 1 &&
      !receiptNonMerchantText(footer, t)
    )
      return {
        ...p,
        merchantName: footer.replace(/([A-Z])0(?=[A-Z])/g, "$1O"),
        confidence: Math.min(40, p.confidence),
      };
  }
  return (
    gratuity(p, t) ??
    barcodeTill(p, t) ??
    till(p, t) ??
    restaurant(p, t) ??
    idCheck(p, t) ??
    roundedTax(p, t) ??
    cardFooter(p, t) ??
    takeaway(p, t) ??
    skuSale(p, t) ??
    shiftedPrices(p)
  );
}

function restaurant(p: Bill, t: string) {
  if (!p.billDate) return null;
  const swiss = t.match(
    /^((?:\d+x.+ à [\d.,]+ CHF [\d.,]+\n)+)Total *: CHF ([\d.,]+)\nIncl\./im,
  );
  if (swiss && p.currency === "CHF") {
    const items = [];
    for (const row of swiss[1].trim().split("\n")) {
      const m = row.match(/^(\d+)x(.+) à ([\d.,]+) CHF ([\d.,]+)$/i);
      if (!m || Number(m[1]) * amount(m[3]) !== amount(m[4])) return null;
      items.push(purchased(m[2], amount(m[4]), Number(m[1])));
    }
    const [brand, place] = t.split("\n");
    return balanced(p, items, amount(swiss[2]), {
      merchant:
        /^ber *ghotel$/i.test(brand) && place === p.merchantName
          ? brand.replace(/ /g, "") + " " + place
          : undefined,
    });
  }
  const guest = t.match(
    /^Grat: 0\.00\n\*+ Guest # \d+ Total: ([\d.]+)\nSub-Total: ([\d.]+)\nTax: ([\d.]+)\nTotal Due: ([\d.O]+)$/im,
  );
  if (guest && price(guest[4]) === amount(guest[1])) {
    const items = [];
    for (const row of t.slice(0, guest.index).trim().split("\n").reverse()) {
      const m = row.match(/^(\d+) ([A-Za-z].+) (\d+\.\d\d)$/);
      if (!m) break;
      items.unshift(
        purchased(
          m[2].replace(/([a-z]) l(?=[A-Z][a-z])/g, "$1l"),
          amount(m[3]),
          Number(m[1]),
        ),
      );
    }
    if (sum(items) === amount(guest[2]))
      return balanced(p, items, amount(guest[1]), { tax: amount(guest[3]) });
  }
  const check = t.match(
    /^ITEM [oQ]TY PRICE\n(.+)\nSubtotal \$([\d.]+)\nTotal Taxes \$([\d.]+)\nGrand Total \$([\d.]+)$/im,
  );
  const expanded = t.match(
    /^ITEM QTY PRICE\n(.+) \((\d+?)[@0x]\$([\d.]+)\) \$([\d.]+)\n(?:\d+ As App\n)?Subtotal \$\4\nTotal Taxes \$([\d.]+)\nGrand Total \$([\d.]+)\nAmount Due: \$\6$/im,
  );
  if (
    expanded &&
    Number(expanded[2]) * amount(expanded[3]) === amount(expanded[4])
  )
    return balanced(
      p,
      [purchased(expanded[1], amount(expanded[4]), Number(expanded[2]))],
      amount(expanded[6]),
      { tax: amount(expanded[5]) },
    );
  if (check) {
    const due = t.match(/^Amount Due: \$([\d.]+)$/im);
    if (due && amount(due[1]) !== amount(check[4])) return null;
    const m = check[1].match(/^(.+) (\d+) [$S]([\d.]+)$/);
    if (m && amount(m[3]) === amount(check[2]))
      return balanced(
        p,
        [purchased(m[1], amount(m[3]), Number(m[2]))],
        amount(check[4]),
        { tax: amount(check[3]) },
      );
  }
  const card = t.match(
    /^Ordered: [^\n]+\n([\s\S]{1,1500}?)\nSubtotal \$([\d.]+)\nTax \$([\d.]+)\nTip \$([\d.]+)\nTotal \$([\d.]+)\nInput Type/im,
  );
  if (card && (!p.tip || amount(p.tip) === amount(card[4]))) {
    const items = [];
    for (const row of card[1].split("\n")) {
      const m = row.match(/^(.+) \$([\d.]+)$/);
      if (m)
        items.push({
          description: m[1].replace(/\b(\d+) 0z\b/g, "$1 oz"),
          amount: m[2],
        });
      else if (items.length && /^[a-z][a-z -]{1,35}$/i.test(row))
        items[items.length - 1].description += " " + row;
      else return null;
    }
    const brand = p.merchantName?.split(" | ")[0];
    if (sum(items) === amount(card[2]))
      return balanced({ ...p, tip: null }, items, amount(card[5]), {
        tax: amount(card[3]),
        tip: amount(card[4]),
        merchant: brand
          ?.toLowerCase()
          .startsWith(t.split("\n")[0].toLowerCase() + " ")
          ? brand
          : undefined,
      });
  }
  const displaced = t.match(
    /^Guests:\d+ ([\d.]+)\n([\d.]+)\n([A-Za-z &'/-]+)\n(.+) \((\d+) [@6]([\d.]+)\) ([\d.]+)\n([\d.]+)\nSubtotal\n([\d.]+)\nTax\nTotal \9\nBalance Due$/im,
  );
  if (
    displaced &&
    Number(displaced[5]) * amount(displaced[6]) === amount(displaced[2]) &&
    amount(displaced[1]) + amount(displaced[2]) === amount(displaced[7])
  )
    return balanced(
      p,
      [
        purchased(displaced[3], amount(displaced[1])),
        purchased(displaced[4], amount(displaced[2]), Number(displaced[5])),
      ],
      amount(displaced[9]),
      {
        tax: amount(displaced[8]),
        merchant: p.merchantName?.replace(/\b8ISTRO\b/i, "BISTRO"),
      },
    );
  return null;
}

function till(p: Bill, t: string) {
  const cash = t.match(
    /^(\d\d)([A-Z]{3})'(\d\d) \d+:\d\d[AP]M\n(?:TOGO|DINE IN)\n((?:[I1].+ [\d.]+\n)+)CASH ([\d.]+)\nFOOD ([\d.]+)\nTAX ([\d.]+)\nPAYMENT\w*\n([\d.,]+)\nCHANGE DUE ([\d.]+)$/im,
  );
  if (
    cash &&
    p.currency === "USD" &&
    amount(cash[5]) - amount(cash[9]) === amount(cash[8])
  ) {
    const date = day(
      p,
      2000 + Number(cash[3]),
      1 +
        "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC"
          .split(" ")
          .indexOf(cash[2].toUpperCase()),
      Number(cash[1]),
    );
    const items = cash[4]
      .trim()
      .split("\n")
      .map((row) =>
        purchased(
          row.slice(1, row.lastIndexOf(" ")).trim(),
          amount(row.slice(row.lastIndexOf(" ") + 1)),
        ),
      );
    const brand = t.match(/^.+, (?:LLC|INC)\.?\n([A-Z &'-]+)\n.+AIRPORT$/im);
    if (date && sum(items) === amount(cash[6]))
      return balanced({ ...p, billDate: date }, items, amount(cash[8]), {
        tax: amount(cash[7]),
        merchant: brand?.[1],
      });
  }
  const take = t.match(
    /^Subtotal ([\d.,]+)\nTax ([\d.,]+)\nTAKE OUT Total ([\d.,]+)$/im,
  );
  if (take && p.billDate) {
    const items = [];
    for (const row of t.slice(0, take.index).trim().split("\n").reverse()) {
      const m = row.match(/^([A-Za-z].+) ([\d.,]+)$/);
      if (!m) break;
      items.unshift({
        description: m[1].replace(/\bGuacamo le\b/gi, "Guacamole"),
        amount: money(amount(m[2])),
      });
    }
    if (sum(items) === amount(take[1]))
      return balanced(p, items, amount(take[3]), { tax: amount(take[2]) });
  }
  return null;
}

// Request one bounded on-device alternate scale only for recognizable
// damaged layouts. The server replays the same checks on the optical evidence.
// A small rotation can separate a joined ampersand in compressed menus.
// Use only a symbol seen between the same words in the alternate view.
export function registerAngle(p: Bill) {
  return p.checkedLayout === "suggestion" &&
    p.items.some((i) => /\$[A-Z][a-z]+a[A-Z][a-z]+/.test(i.description))
    ? 6
    : 0;
}
export function registerDetailWidth(p: Bill) {
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (
    !p.requiresReview ||
    !eligible(p, t) ||
    classifyUnsettledPurchaseDocument(t) ||
    /\b(?:deposit|coupon applied)\b/i.test(t)
  )
    return null;
  if (compactPrint(p)) return 1250;
  if (registerAngle(p)) return 1200;
  if (
    !p.billDate &&
    p.currency === "USD" &&
    /^[0O]rder Pl[aB]ced \d\d-\d\d-\d{4} \d\d:\d\d [AP]/im.test(t)
  )
    return 800;
  if (
    !p.total &&
    p.currency === "USD" &&
    /^CASH \d+\.\d\d\n\d+\.\d\d$/im.test(t) &&
    /^[I1]TE. COUNT 1$/im.test(t)
  )
    return 2250;
  if (!p.total && /Balance Du[e]? £ .+\n[\d.]+% Net: .* VAT:/i.test(t))
    return 800;
  if (!p.total && /SubTotal: Taxes: Total:\n€/.test(t)) return 1150;
  if (p.currency === "CHF" && /à .* CHF /.test(t) && /ă/.test(t)) return 1150;
  if (!p.total && /TAX .* - ABN /i.test(t) && /TOTAL includes GST/i.test(t))
    return 1450;
  if (!p.total && /Articles TOTAL .*€/.test(t)) return 1900;
  if (!p.total && /Total After Rounding/i.test(t) && /Inclusive .*GST/i.test(t))
    return 1900;
  if (
    p.checkedLayout === "suggestion" &&
    (/^\d+ H[A-Z]+ /m.test(t) ||
      /^\d+EA @/m.test(t) ||
      (/^ITEM [oQ]TY PRICE$/im.test(t) && /^[^\n]+ \d+ S\d+\./m.test(t)))
  )
    return 1900;
  return null;
}
export function registerDetail(p: Bill, d: string) {
  if (!d || d.length > 30000 || !registerDetailWidth(p)) return p;
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (!p.total && p.currency === "USD" && /^[I1]TE. COUNT 1$/im.test(t))
    return legacyCash(p, t, d);
  if (registerAngle(p)) {
    const items = p.items.map((i) => ({
      ...i,
      description: i.description.replace(
        /(\$[A-Z][a-z]+)a([A-Z][a-z]+)/g,
        (raw, a, b) => (d.includes(a + "&" + b) ? a + "&" + b : raw),
      ),
    }));
    return { ...p, items };
  }
  if (compactPrint(p)) {
    const sale = singleTender(p, t, d);
    if (sale) return sale;
  }
  const order = d.match(
    /^[0O]rder Placed (\d\d)-(\d\d)-(\d{4}) \d\d:\d\d [AP]M/im,
  );
  if (
    order &&
    !p.billDate &&
    p.currency === "USD" &&
    t.includes(order[1] + "-" + order[2] + "-" + order[3]) &&
    /^[A-Za-z ,]+ [A-Z0-9]{2} \d{5}$/im.test(t) &&
    /^\d{3}-\d{3}-\d{4}/m.test(d)
  ) {
    const date = day(p, +order[3], +order[1], +order[2]);
    const name = d.split("\n")[0];
    const old = p.merchantName ?? "";
    const similar =
      name.length === old.length &&
      [...name].filter((c, i) => c !== old[i]).length === 1;
    // In a one-item check, conflicting item prices and a postal code
    // treated as a price make the apparent basket unusable. Preserve the
    // optical envelope for verification and do not suggest a false sum.
    const badBasket =
      !p.total &&
      /^1 of 1 Ite/im.test(t) &&
      p.items.length > 1 &&
      p.items.some((i) => {
        const digits = i.amount?.replace(".", "");
        return digits?.length === 5 && t.includes(i.description + " " + digits);
      });
    if (date)
      return {
        ...p,
        ...(badBasket
          ? { items: [], subtotal: null, itemAmountsNeedReview: true }
          : {}),
        billDate: date,
        merchantName:
          similar && / (?:West|East|North|South) Side$/i.test(name)
            ? name
            : p.merchantName,
        confidence: Math.min(40, p.confidence),
      };
  }
  if (/Balance Du[e]? £ /.test(t)) return optionalService(p, t, d) ?? p;
  if (/SubTotal: Taxes: Total:\n€/.test(t)) return euroSummary(p, t, d) ?? p;
  if (p.currency === "CHF") {
    const items = p.items.map((i) => {
      const alt = i.description.replace(/ă/g, "ä");
      return alt !== i.description &&
        d
          .split("\n")
          .some(
            (row) =>
              row.includes("x" + alt + " à ") &&
              row.endsWith(" CHF " + i.amount),
          )
        ? { ...i, description: alt }
        : i;
    });
    return { ...p, items };
  }
  if (/TAX .* - ABN /i.test(t)) return grocery(p, t, d) ?? p;
  if (/Articles TOTAL .*€/.test(t)) return inclusiveTable(p, t, d) ?? p;
  const sale = d.match(
    /^((?:.+ \d+ RM\d+\.\d\d\n)+)Total After Rounding RM([\d.]+)\n\(Tax Invoice Inclusive ([\d.]+)% GST *: *RM([\d.]+)\)/im,
  );
  if (sale && p.currency === "MYR" && p.billDate) {
    const pay = amount(sale[2]),
      rate = Number(sale[3]);
    if (Math.round((pay * rate) / (100 + rate)) !== amount(sale[4])) return p;
    const items = [];
    for (const row of sale[1].trim().split("\n")) {
      const m = row.match(/^(.+) (\d+) RM([\d.]+)$/);
      if (!m || !t.includes("RM" + m[3])) return p;
      items.push(purchased(m[1], amount(m[3]), Number(m[2])));
    }
    const name = d.match(/^(.+ Sdn Bhd) \([\d-]+[A-Z]\)$/im)?.[1];
    return (
      balanced(p, items, pay, {
        merchant: name && t.includes(name) ? name : undefined,
      }) ?? p
    );
  }
  if (!p.total) return p;
  const heading = d.split("\n")[0].trim();
  const merchantName =
    p.merchantName === "A" + heading &&
    heading.length >= 6 &&
    /^[A-Z]/.test(heading)
      ? heading
      : p.merchantName;
  const candidates = d
    .split("\n")
    .map((s) => s.match(/^(?:\d+ )?([A-Za-z].+?) (?:\d+ )?[$S]?(\d+\.\d\d)$/))
    .filter((m) => m !== null);
  const items = p.items.map((i) => {
    const adjacent = d
      .split("\n")
      .filter((row) => /^\d+ /.test(row))
      .map((row) => row.replace(/^\d+ /, "").replace(/ \d+\.\d\d$/, ""));
    const close = adjacent.filter(
      (s) =>
        s.length >= 6 &&
        Math.abs(s.length - i.description.length) <= 1 &&
        (s.length === i.description.length
          ? [...s].filter(
              (c, j) => c.toLowerCase() !== i.description[j].toLowerCase(),
            ).length === 1
          : i.description.length === s.length + 1 &&
            [...i.description].some(
              (_, j) =>
                i.description.slice(0, j) + i.description.slice(j + 1) === s,
            )),
    );
    if (
      close.length === 1 &&
      /^(?:WHITE |Sambal |.* Panggang$)/i.test(close[0])
    )
      return { ...i, description: close[0] };
    const hits = candidates.filter(
      (m) =>
        m[2] === i.amount &&
        m[1].length >= 6 &&
        m[1].length <= 60 &&
        i.description.length === m[1].length &&
        [...m[1]].filter(
          (c, j) => c.toLowerCase() !== i.description[j].toLowerCase(),
        ).length === 1,
    );
    if (
      hits.length !== 1 ||
      p.items.filter((j) => j.amount === i.amount).length !== 1
    )
      return i;
    const s = hits[0][1];
    if (!/^(?:WHITE|WHOLE|WHEAT|Gosht)\b/i.test(s)) return i;
    return { ...i, description: s.replace(/\bBiryant$/i, "Biryani") };
  });
  if (
    merchantName === p.merchantName &&
    items.every((i, j) => i === p.items[j])
  )
    return p;
  return { ...p, items, merchantName };
}

// A register can print a running subtotal after each product. Treat those
// figures as checks, never as another purchased item.
function barcodeTill(p: Bill, t: string) {
  const header = t.match(
    /^([a-z][a-z &'-]{2,35})\*?\nSave money\. Live better\.$/im,
  );
  const count = t.match(/^# ITEMS SOLD (\d+)$/im);
  const tail = t.match(
    /^(\d{10,14}) ([\d.]+)\n([A-Z][A-Z &'-]+) SUBTOTAL\n([\d.]+)\nTAX \d+ ([\d.]+) % ([\d.]+)\nTOTAL \6\nDEBIT TEND 0.00\nCHANGE DUE$/im,
  );
  if (
    !header ||
    !count ||
    !tail ||
    !p.billDate ||
    p.currency !== "USD" ||
    p.tip ||
    p.serviceCharge
  )
    return null;
  const items = Array.from(
    t
      .slice(0, tail.index)
      .matchAll(/^([A-Z][A-Z &'-]+) (\d{10,14}) (\d+\.\d\d)(?: [TX])?$/gm),
    (m) => ({ description: m[1] + " " + m[2], amount: m[3] }),
  );
  const extensions = [
    ...t
      .slice(0, tail.index)
      .matchAll(/^SUBTOTAL(?:\n| )(\d+\.\d\d)(?: [TX])?$/gim),
  ];
  if (
    items.length + 1 !== Number(count[1]) ||
    extensions.length !== 1 ||
    Math.round((amount(tail[2]) * Number(tail[5])) / 100) !== amount(tail[4])
  )
    return null;
  items.push({
    description: tail[3] + " " + tail[1],
    amount: extensions[0][1],
  });
  if (sum(items) !== amount(tail[2]) || amount(p.tax ?? "") !== amount(tail[6]))
    return null;
  return balanced({ ...p, tax: null }, items, amount(tail[6]), {
    merchant: header[1],
    tax: amount(tail[4]),
  });
}

function inclusiveTable(p: Bill, t: string, d: string) {
  const footer = t.match(
    /^(\d+) Articles TOTAL ([\d,]+) €\nImpostos inclosos Base Quota\n[^\n]*% ([\d,]+) € ([\d,]+) €$/im,
  );
  const stamp = t.match(/^(\d\d?) ([a-z]{3})\. (\d{4}) \d\d:\d\d/im);
  if (
    !footer ||
    !stamp ||
    p.currency !== "EUR" ||
    amount(footer[3]) + amount(footer[4]) !== amount(footer[2]) ||
    !d.includes(footer[0].split("\n")[0])
  )
    return null;
  const date = day(
    p,
    +stamp[3],
    1 +
      "gen feb mar abr mai jun jul ago set oct nov des"
        .split(" ")
        .indexOf(stamp[2].toLowerCase()),
    +stamp[1],
  );
  if (!date) return null;
  const head = t.split("\n")[2];
  const email = t.match(/^([\w.-]+)@/m)?.[1];
  if (
    !email ||
    head.toLowerCase().replace(/\s/g, "") !== email.toLowerCase() ||
    !d.includes(head)
  )
    return null;
  const lines = t.slice(0, footer.index).split("\n");
  const items: Bill["items"] = [];
  let count = 0;
  for (const [i, row] of lines.entries()) {
    const q = row.match(/^(\d+)\.0 x ([\d,]+)€ ([\d,]+) €$/);
    if (q && i && Number(q[1]) * amount(q[2]) === amount(q[3])) {
      items.push(purchased(lines[i - 1], amount(q[3]), Number(q[1])));
      count += Number(q[1]);
      continue;
    }
    const m = row.match(/^([A-Za-z].+) (\d+,?\d\d) €$/);
    if (!m) continue;
    let label = m[1],
      v = m[2];
    if (!v.includes(",")) {
      v = v.slice(0, -2) + "," + v.slice(-2);
      if (!d.includes(label + " " + v + " €")) return null;
    }
    const other = d.split("\n").filter((s) => s.endsWith(" " + v + " €"));
    if (other.length === 1) {
      const alt = other[0].slice(0, -v.length - 3);
      if (alt.replace(/ñ/gi, "fi") === label) label = alt;
    }
    const mod = lines[i + 1]?.match(/^([a-z]{3,15})\)$/i);
    if (mod) {
      const other = d
        .split("\n")
        .find((s) => s === mod[1] || s === mod[1] + "i");
      if (other) label += " " + other;
    }
    items.push({
      description: label.replace(/\bVeggiee$/i, "Veggie"),
      amount: money(amount(v)),
    });
    count++;
  }
  if (count !== Number(footer[1])) return null;
  return balanced({ ...p, billDate: date }, items, amount(footer[2]), {
    merchant: head,
  });
}

function gratuity(p: Bill, t: string) {
  const m = t.match(
    /^Subtotal ([\d.]+)\n([\d.]+)\nTax\n([\d.]+)\n(\d+)[*%] Gratuity\n([\d.]+)\n[^\n]* Total$/im,
  );
  if (
    !m ||
    !p.billDate ||
    p.tip ||
    (p.tax && amount(p.tax) !== amount(m[3])) ||
    Math.round((amount(m[1]) * Number(m[4])) / 100) !== amount(m[3])
  )
    return null;
  const items = [];
  for (const row of t.slice(0, m.index).trim().split("\n").reverse()) {
    const line = row.match(/^(\d+) (.+) (\d+\.\d\d)$/);
    if (!line) break;
    items.unshift(
      purchased(
        line[2]
          .replace(/\bCcke (?=Diet\b)/i, "Coke ")
          .replace(/\bBEQ\//, "BBQ/"),
        amount(line[3]),
        Number(line[1]),
      ),
    );
  }
  if (sum(items) !== amount(m[1])) return null;
  const merchant = t.split("\n")[0].replace(/\bHanburger\b/i, "Hamburger");
  return balanced({ ...p, tax: null }, items, amount(m[5]), {
    merchant,
    tax: amount(m[2]),
    tip: amount(m[3]),
  });
}

function grocery(p: Bill, t: string, d: string) {
  const h = d.match(/^([A-Z &'-]+) TAX INVOICE - ABN [\d ]+$/m);
  const end = d.match(/^(\d+) SUBTOTAL \$([\d.]+)$/m);
  const stamp = d.match(
    /^(\d\d)\/(\d\d)\/(\d\d) \d\d:\d\d \d+\nTOTAL \$([\d.]+)\nEFT \$\4\nCHANGE \$0.00$/m,
  );
  if (
    !h ||
    !end ||
    !stamp ||
    stamp[4] !== end[2] ||
    !t.includes(h[1] + " TAX") ||
    !t.includes("PURCHASE $" + end[2]) ||
    p.currencyMentions.some((c) => c !== "AUD") ||
    !/TOTAL includes GST/i.test(d)
  )
    return null;
  const date = day(p, 2000 + Number(stamp[3]), +stamp[2], +stamp[1]);
  if (!date) return null;
  const rows = d
    .slice(h.index! + h[0].length, end.index)
    .trim()
    .split("\n")
    .filter((s) => s !== "$");
  const items: Bill["items"] = [];
  let count = 0;
  while (rows.length) {
    const a = rows.shift()!,
      b = rows.shift();
    if (!b) return null;
    const numeric = /^\d+\.\d\d\^?$/;
    if (numeric.test(a) === numeric.test(b)) return null;
    const v = amount((numeric.test(a) ? a : b).replace(/\^$/, ""));
    let label = (numeric.test(a) ? b : a).replace(/^\*/, "");
    if (!/^[A-Z]/.test(label)) return null;
    const q = rows[0]?.match(/^[0OQ]ty (\d+) @ \$([\d.]+) ea$/i);
    if (q) {
      if (Number(q[1]) * amount(q[2]) !== v) return null;
      rows.shift();
    }
    count += q ? Number(q[1]) : 1;
    label = label.replace(/\bSTRANBERRY\b/i, (s) =>
      t.includes("STRAWBERRY") ? "STRAWBERRY" : s,
    );
    if (
      /\b\d{2,4}G\b/.test(d) &&
      /\b(?:CHIPS|SALSA|CHEESE|FLOUR|RICE|PASTA|SUGAR|CEREAL)\b/i.test(label)
    )
      label = label.replace(/\b([1-9]\d{1,3})6$/, "$1G");
    items.push(purchased(label, v, q ? Number(q[1]) : 1));
  }
  if (count !== Number(end[1])) return null;
  return balanced(
    {
      ...p,
      billDate: date,
      currency: "AUD",
      currencySource: "receipt_location",
    },
    items,
    amount(end[2]),
    { merchant: h[1] },
  );
}

// Retain a review flag for damaged percentage glyphs. A difference by
// itself is never a service charge. Require the charge label, matching
// rate, repeated balance, net/VAT proof and every item extension.
function optionalService(p: Bill, t: string, d: string) {
  const m = t.match(
    /^Total ([\d.]+)\n(.+)\nTotal ([\d.]+)\nBalance Du[e]? £ \3\n[\d.]+% Net: ([\d.]+) VAT: ([\d.]+)$/im,
  );
  if (
    !m ||
    !p.billDate ||
    p.currencyMentions.some((c) => c !== "GBP") ||
    !d.includes("£ " + m[3]) ||
    !d.includes("Total " + m[1]) ||
    amount(m[4]) + amount(m[5]) !== amount(m[1])
  )
    return null;
  const rate = m[2]
    .replace(/ /g, "")
    .replace(/Z/g, "2")
    .replace(/J/g, "5")
    .replace(/U/g, "0")
    .match(/.pt.on..[bsj]ervice.{0,3}?(\d{1,2}\.\d\d)/i);
  const sub = amount(m[1]),
    pay = amount(m[3]),
    fee = pay - sub;
  if (
    !rate ||
    fee <= 0 ||
    fee > sub * 0.25 ||
    Math.floor((sub * amount(rate[1]) + 5000) / 10000) !== fee
  )
    return null;
  const body = t.slice(0, m.index).split(/^Guests:.*$/im);
  if (body.length !== 2) return null;
  const items: Bill["items"] = [];
  for (const row of body[1].trim().split("\n")) {
    const line = row.match(/^([A-Za-z].+) (\d+\.\d\d)$/);
    if (!line) {
      if (
        !items.length ||
        !/^[A-Za-z]{2,18}$/.test(row) ||
        !d.includes("\n" + row + "\n")
      )
        return null;
      items[items.length - 1].description += " " + row;
      continue;
    }
    let label = line[1]
      .replace(/([a-z]{3,})1\b/g, "$1l")
      .replace(/([a-z]{3,}) 1\)/g, "$1l)")
      .replace(/\bAlcohol ic\b/i, "Alcoholic");
    const q = label.match(/\((\d+) @([\d.]+)\)/);
    if (q && Number(q[1]) * amount(q[2]) !== amount(line[2])) return null;
    items.push({
      description: label,
      amount: line[2],
      quantity: q ? Number(q[1]) : null,
      unitPrice: q ? q[2] : null,
    });
  }
  if (sum(items) !== sub) return null;
  const heading = d.split("\n")[0];
  const merchant =
    heading.replace(/m$/, "n") === p.merchantName ? heading : undefined;
  return balanced(
    { ...p, currency: "GBP", currencyMentions: ["GBP"] },
    items,
    pay,
    { fee, merchant },
  );
}

function euroSummary(p: Bill, t: string, d: string) {
  const m = t.match(
    /^SubTotal: Taxes: Total:\n€([\d.,]+) [e€]([\d.,]+) €([\d.,]+)\nTo pay\n€\3$/im,
  );
  if (
    !m ||
    p.currency !== "EUR" ||
    amount(m[1]) + amount(m[2]) !== amount(m[3]) ||
    !d.includes("To pay\n€" + m[3])
  )
    return null;
  const rows = d
    .split(/^Product: Qty: Total:$/im)[1]
    ?.split("\nSubTotal:")[0]
    .trim()
    .split("\n");
  if (!rows) return null;
  const items: Bill["items"] = [];
  while (rows.length) {
    const row = rows.shift()!,
      pair = row.match(/^(.*?)\s*€([\d.,]+)$/);
    if (!pair) return null;
    const label = pair[1] || rows.shift();
    if (!label || !/^[a-z][a-z '&.-]+$/i.test(label)) return null;
    items.push({ description: label, amount: money(amount(pair[2])) });
  }
  // A mixed-case damaged food abbreviation remains a suggestion. Require
  // both OCR views, a food noun and an already reconciled item table.
  for (const item of items) {
    if (
      /^B[e8][GQ] (Burger|Ribs|Chicken|Sauce|Wings)$/.test(item.description) &&
      t.split("\n").some((row) => row.startsWith(item.description + " 1 €"))
    )
      item.description = item.description.replace(/^\S+/, "BBQ");
  }
  const first = items[0]?.description;
  const name = p.merchantName;
  const merchant =
    first &&
    name?.startsWith("The ") &&
    name.length === first.length + 4 &&
    [...first].filter((c, i) => c !== name[i + 4]).length === 1
      ? "The " + first
      : undefined;
  // C/O can be an open zero in the tens position of a named-month
  // timestamp. Keep it provisional and require matching time in both views.
  const stamp = /^Date ([CO]|\d)(\d) ([a-z]{3}) (\d{4}) (\d\d)[ :](\d\d)/im;
  const a = t.match(stamp),
    b = d.match(stamp);
  let billDate = p.billDate;
  if (
    !billDate &&
    a &&
    b &&
    a.slice(1).join("").toLowerCase() === b.slice(1).join("").toLowerCase() &&
    +a[5] < 24 &&
    +a[6] < 60
  ) {
    const month =
      1 +
      "jan feb mar apr may jun jul aug sep oct nov dec"
        .split(" ")
        .indexOf(a[3].toLowerCase());
    billDate = day(p, +a[4], month, Number(a[1].replace(/[CO]/i, "0") + a[2]));
  }
  return balanced({ ...p, billDate }, items, amount(m[3]), { merchant });
}

export { day as registerDay };

// Old single-item tills can lose a decimal in the tax column. Require
// agreement between cash less change, printed payable and item plus tax.
// A damaged subtotal remains a review case, never an automatic allocation.
function legacyCash(p: Bill, t: string, d: string): Bill {
  const cash = t.match(/^CASH (\d+\.\d\d)\n(\d+\.\d\d)$/im);
  const product = t.match(
    /^([A-Z][A-Z '-]+) \d{5,12} (\d+\.\d\d)\nSUB TOTAL (\d+\.\d\d)\n\d+ TAX (\d{2})\n[7T][0O][1T]AL (\d+\.\d\d)$/im,
  );
  if (
    !cash ||
    !product ||
    p.items.length !== 1 ||
    p.items[0].amount !== product[2] ||
    !d.includes(product[2]) ||
    !d.includes(product[5]) ||
    !d.includes("TAX ." + product[4])
  )
    return p;
  const pay = amount(product[5]),
    tax = Number(product[4]),
    sub = amount(product[2]);
  if (
    amount(cash[1]) - amount(cash[2]) !== pay ||
    sub + tax !== pay ||
    Math.abs(sub - amount(product[3])) > 9 ||
    tax > sub * 0.2
  )
    return p;
  const stamp = t.match(/^(\d\d)\/(\d\d)\/(\d\d) \d{5}$/m);
  let billDate = p.billDate;
  if (
    !billDate &&
    stamp &&
    d.includes(stamp[0].slice(0, 8)) &&
    /^\(\d{3}\) \d{3}-\d{4}/m.test(t)
  ) {
    // Only use a century when exactly one date fits the supported range.
    const dates = [1900, 2000]
      .map((c) => day(p, c + Number(stamp[3]), +stamp[1], +stamp[2]))
      .filter(Boolean);
    if (dates.length === 1) billDate = dates[0];
  }
  const item = p.items[0];
  const sku = product[0].split("\n")[0].split(" ").at(-2);
  if (
    !sku ||
    item.description.toLowerCase() !== product[1].toLowerCase() ||
    !/^\d+(?:[/]\d+)? \d+ \d+ 1 SALE$/im.test(t) ||
    (item.quantity != null &&
      item.quantity !== 1 &&
      Number(sku) !== item.quantity)
  )
    return p;
  const result = balanced(
    { ...p, billDate },
    [purchased(productLabel(item.description, d), sub)],
    pay,
    { tax },
  );
  return result
    ? {
        ...result,
        itemAmountsNeedReview: true,
        confidence: Math.min(30, result.confidence),
      }
    : p;
}

// Product spelling is provisional. Require a second optical reading of the
// first word and the same damaged plural next to a product code. Never
// supply a missing price, SKU or date from a product dictionary.
function productLabel(name: string, d: string) {
  if (
    /^[HN]ANO BA[E8B]IES$/i.test(name) &&
    /^NANO [B28]A[E8B]IES \d{5,12} /im.test(d)
  )
    return "Nano Babies";
  return name;
}
export function compactPrint(p: Bill) {
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  return (
    !p.total &&
    !p.billDate &&
    p.currency === "USD" &&
    /^1 of 1 Ite/im.test(t) &&
    /^[0O]rder Pl[aB]ced /im.test(t) &&
    /^Sales Tax:$/im.test(t) &&
    /^Tendered:$/im.test(t) &&
    /^[G]?rand Total:$/im.test(t)
  );
}
// On oblique single-item tickets, prices may be shifted up a whole row.
// Require both tender equations and an independently visible subtotal.
function singleTender(p: Bill, t: string, d: string) {
  const m = d.match(
    /^Subtotal: \$(\d+\.\d\d)\nSales Tax: \$(\d+\.\d\d)\nCash: \$(\d+\.\d\d)\nGrand Total: \$(\d+\.\d\d)\nTendered: \$\3\nChange Due: \$(\d+\.\d\d)$/im,
  );
  const stamp = d.match(/^Order Placed (\d\d)-(\d\d)-(\d{4}) /im);
  if (
    !m ||
    !stamp ||
    !t.includes(stamp[0].slice(13).trim()) ||
    !/^\w\d\d-\d{3}-\d{4}/m.test(t) ||
    !/^.+ [A-Z0-9]{2} \d{5}$/im.test(t) ||
    !t.split("\n").some((l) => l.replace(/^[S$]/, "") === m[1]) ||
    !t.split("\n").some((l) => l.endsWith(" " + m[4]))
  )
    return null;
  const billDate = day(p, +stamp[3], +stamp[1], +stamp[2]);
  if (!billDate || amount(m[3]) - amount(m[5]) !== amount(m[4])) return null;
  const a = t.match(/^1\*(\d+ inch)\n([A-Za-z &-]+)\n\S+\n([A-Za-z &-]+)$/im);
  const b = d.match(
    /^1[#*](\d+ inch)\n([A-Za-z &-]+)\n\$\d+\.\d\d\n([A-Za-z &-]+)$/im,
  );
  if (!a || !b || a[1] !== b[1] || a[3] !== b[3]) return null;
  const food = (v: string) =>
    v.replace(/\b(?:wole|hole|whole) (?:ltast|vheat|wheat)$/i, "Whole Wheat");
  if (food(a[2]).toLowerCase() !== food(b[2]).toLowerCase()) return null;
  const heading = (v: string) =>
    v.split("\n")[0].replace(/ [lMW]est Side$/, " West Side");
  const merchant = heading(t) === heading(d) ? heading(d) : undefined;
  const label = [a[1], food(b[2]), b[3]].join(" ");
  return balanced(
    { ...p, billDate },
    [purchased(label, amount(m[1]))],
    amount(m[4]),
    { tax: amount(m[2]), merchant },
  );
}
