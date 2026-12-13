import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { minor, money } from "./receipt-balanced-columns";

// A separated tax value on a one-item exact-cash slip can be rejoined only
// when the amount due, payment and zero change independently agree.
export function exactCounterTax(p: Bill, text: string): Bill | null {
  if (
    p.invoiceSuggestion ||
    p.currencyWarning ||
    p.currency === "MIXED" ||
    p.discount ||
    p.tip ||
    p.rounding ||
    p.serviceCharge ||
    /\b(?:void|refund|discount|coupon|deposit|gratuity)\b/i.test(text)
  )
    return null;
  const m = text.match(
    /^Cashier:[^\n]*\n([\p{L}][\p{L} '-]{1,50}) (\d+\.\d\d)\n([\p{L}][\p{L} '-]{1,40})\n(\d+\.[\dt]\d)\nTax\n\$(\d+\.\d\d)\n(?:CARRY OUT|DINE IN|TAKE OUT)\nEXACT CASH \$(\d+\.\d\d)\n\$0\.00\nChange$/imu,
  );
  if (
    !m ||
    /\b(?:tax|total|cash|payment|balance|change)\b/i.test(m[1] + " " + m[3])
  )
    return null;
  const price = minor(m[2]),
    tax = minor(m[4].replace("t", "1")),
    pay = minor(m[5]);
  if (
    !price ||
    !tax ||
    !pay ||
    tax > price * 0.3 ||
    price + tax !== pay ||
    minor(m[6]) !== pay ||
    (p.total && minor(p.total) !== pay)
  )
    return null;
  return {
    ...p,
    items: [{ description: m[1] + " " + m[3], amount: money(price) }],
    subtotal: money(price),
    tax: money(tax),
    total: money(pay),
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(50, p.confidence),
  };
}

// The modifier and sales-tax rate are part of the breakdown. Reconcile the
// two print readings only when the order, card payment and closed date agree.
export function pairedCounterTax(
  p: Bill,
  server: string,
  phone: string,
): Bill | null {
  if (
    p.currency !== "USD" ||
    p.currencyWarning ||
    p.invoiceSuggestion ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding ||
    server === phone
  )
    return null;
  const parse = (text: string) => {
    if (
      /\b(?:refund|void|discount|coupon|deposit|gratuity|tip|cashback)\b/i.test(
        text,
      )
    )
      return null;
    const heading = text
      .trim()
      .split("\n")[0]
      .match(/^(.{3,60}) #\d{2,9}$/);
    const state = text.match(
      /^[A-Za-z .'-]+, (AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)(?: \d{5})?$/m,
    );
    const stamps = [...text.matchAll(/^(\d\d)\/(\d\d)\/(20\d\d) \d\d:\d\d/gm)];
    if (
      !heading ||
      !state ||
      stamps.length !== 2 ||
      stamps[0][0] !== stamps[1][0] ||
      !/Check Closed/i.test(text)
    )
      return null;
    const [, mm, dd, yy] = stamps[0],
      iso = yy + "-" + mm + "-" + dd;
    if (
      !(Date.parse(iso) <= Date.now() + 86400000) ||
      !new Date(iso).toISOString().startsWith(iso) ||
      (p.billDate && !p.billDate.startsWith(iso))
    )
      return null;
    const m = text.match(
      /^[OD]rder\n([T1]\d)\s*([A-Za-z][A-Za-z '-]{2,45}) (\d+\.\d\d)\n([A-Za-z ]+) (\d?\/\d")\nS(?:[a-z]b|un)total \$(\d+\.\d\d)\nTax (\d+[.,]\d+)[%X] \$(\d+\.\d\d)\nTota[il] \$(\d+\.\d\d)\nChange Due \$0\.00\nPa[a-z]+s\n(?:Visa|Mastercard|Amex) (\d+\.\d\d)$/im,
    );
    if (!m) return null;
    const price = minor(m[3]),
      rate = Number(m[7].replace(",", ".")),
      tax = minor(m[8]),
      pay = minor(m[9]);
    if (
      !price ||
      !tax ||
      !pay ||
      rate > 25 ||
      Math.round((price * rate) / 100) !== tax ||
      minor(m[6]) !== price ||
      price + tax !== pay ||
      minor(m[10]) !== pay ||
      (p.total && minor(p.total) !== pay)
    )
      return null;
    return { heading, state: state[0], iso, m, price, rate, tax, pay };
  };
  const a = parse(server),
    b = parse(phone);
  if (
    !a ||
    !b ||
    a.heading[0] !== b.heading[0] ||
    a.state !== b.state ||
    a.iso !== b.iso ||
    a.price !== b.price ||
    a.tax !== b.tax ||
    a.rate !== b.rate
  )
    return null;
  const x = a.m,
    y = b.m;
  if (
    !/^T\d$/.test(y[1]) ||
    (x[1].replace("1", "T") !== y[1] && x[1] !== y[1]) ||
    x[2].replace(/i/g, "l") !== y[2].replace(/i/g, "l") ||
    x[4] !== y[4] ||
    !/^\d\/[1-9]"$/.test(x[5]) ||
    !x[5].endsWith(y[5])
  )
    return null;
  return {
    ...p,
    merchantName: a.heading[1],
    billDate: a.iso + "T00:00:00.000Z",
    items: [
      {
        description: y[1] + " " + x[2] + " " + x[4] + " " + x[5],
        amount: money(a.price),
      },
      { description: "Tax " + a.rate + "%", amount: money(a.tax) },
    ],
    subtotal: money(a.price),
    tax: null,
    total: money(a.pay),
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(55, p.confidence),
  };
}

// Use the weekday as an independent checksum on a damaged spelled month.
// Both readings must identify the same unique calendar day.
function datedRegister(text: string) {
  const matches = [
    ...text.matchAll(
      /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+([a-z]{4,10})\s+(\d{1,2}),\s*(20\d\d)$/gim,
    ),
  ];
  if (
    matches.length !== 1 ||
    /\b(?:expires?|delivery|deadline|reprint|valid until)\b/i.test(text)
  )
    return null;
  const [, weekday, word, d, y] = matches[0];
  const dates =
    "January February March April May June July August September October November December"
      .split(" ")
      .flatMap((month, index) => {
        const token = word.toLowerCase(),
          expected = month.toLowerCase();
        if (
          !token.startsWith(expected.slice(0, 3)) ||
          !token.endsWith(expected.slice(-2)) ||
          Math.abs(token.length - expected.length) > 1
        )
          return [];
        const date = new Date(Date.UTC(Number(y), index, Number(d)));
        if (
          date.getUTCMonth() !== index ||
          date.getUTCDate() !== Number(d) ||
          date.valueOf() > Date.now() + 86400000 ||
          date.toUTCString().slice(0, 3).toLowerCase() !== weekday.toLowerCase()
        )
          return [];
        return [date.toISOString()];
      });
  return dates.length === 1 ? dates[0] : null;
}
export function corroborateRegisterDay(
  p: Bill,
  server: string,
  phone: string,
): Bill {
  if (p.billDate || !p.total || p.invoiceSuggestion || server === phone)
    return p;
  const day = datedRegister(server);
  if (!day || day !== datedRegister(phone)) return p;
  for (const text of [server, phone]) {
    const totals = [...text.matchAll(/^TOTAL\s+[$£€]?(\d+\.\d\d)$/gim)];
    if (
      totals.length !== 1 ||
      minor(totals[0][1]) !== minor(p.total) ||
      /\b\d{1,4}[/-]\d{1,2}[/-]\d{1,4}\b/.test(text)
    )
      return p;
  }
  return {
    ...p,
    billDate: day,
    requiresReview: true,
    confidence: Math.min(55, p.confidence),
  };
}
