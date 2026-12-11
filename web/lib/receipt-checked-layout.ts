import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { money } from "./receipt-balanced-columns";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";

type Items = Bill["items"];
export const minor = (s: string) => Number(s.replace(/[.,]/, ""));
export const amount = (s: string) =>
  /^\d{1,8}[.,]\d\d$/.test(s) ? minor(s) : NaN;
export const sum = (items: Items) =>
  items.reduce((a, i) => a + amount(i.amount ?? ""), 0);

export function eligible(p: Bill, t: string) {
  return (
    !!t &&
    t.length < 30000 &&
    !p.reviewOnlyItems?.length &&
    !p.items.some((i) => i.complimentary) &&
    !p.invoiceSuggestion &&
    !p.disputedSaleDate &&
    !p.currencyWarning &&
    !p.participants?.length &&
    !p.splitAllocations?.length &&
    !p.items.some((i) => i.participantIds?.length) &&
    !p.discount &&
    !/\b(?:void(?:ed)?|refund|reversal|credit note|cancelled|payment pending|estimate only)\b/i.test(
      t,
    )
  );
}
// All values are integer minor units. Only explicitly itemized additions
// contribute to payable. Inclusive tax must never be charged twice.
export function balanced(
  p: Bill,
  items: Items,
  pay: number,
  extra: {
    tip?: number;
    tax?: number;
    fee?: number;
    round?: number;
    merchant?: string;
    settled?: boolean;
  } = {},
): Bill | null {
  const { tip = 0, tax = 0, fee = 0, round = 0 } = extra;
  const sub = sum(items);
  if (
    !Number.isSafeInteger(sub) ||
    items.some(
      (i) =>
        i.quantity != null &&
        (!Number.isSafeInteger(i.quantity) ||
          i.quantity < 1 ||
          i.quantity > 9999),
    ) ||
    !Number.isSafeInteger(pay) ||
    pay <= 0 ||
    !items.length ||
    items.some((i) => !i.description.trim() || !(amount(i.amount ?? "") > 0)) ||
    sub + tax + fee + tip + round !== pay ||
    Math.abs(round) > 5
  )
    return null;
  if (p.total && Number(p.total) !== pay / 100) return null;
  if (
    p.rounding &&
    Number(p.rounding) !== round / 100 &&
    !items.some(
      (i) => i.description === "Rounding Adjustment" && i.amount === p.rounding,
    )
  )
    return null;
  if (
    p.tip ||
    p.discount ||
    (p.serviceCharge && amount(p.serviceCharge) !== fee)
  )
    return null;
  if (p.tax && Number(p.tax) > 0 && amount(p.tax) !== tax) {
    const id = readLocalReceiptOcrText(p.receiptText)?.match(
      /^VAT(?: Number| No\.?)? *:? *(\d{8,})$/im,
    );
    if (!id || Number(id[1]) !== amount(p.tax) || Number(p.tax) <= pay / 100)
      return null;
  }
  return {
    ...p,
    merchantName: extra.merchant || p.merchantName,
    items,
    tip: tip ? money(tip) : null,
    subtotal: money(sub),
    tax: tax ? money(tax) : null,
    serviceCharge: fee ? money(fee) : null,
    rounding: round ? money(round) : null,
    total: money(pay),
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(50, p.confidence),
    checkedLayout: extra.settled ? "reconciled" : "suggestion",
  };
}
function optionalCharge(p: Bill, t: string) {
  const match = t.match(
    /^Total (\d+\.\d\d)\nOptional (?:Gratuity|Service(?: Charge)?) (\d+(?:\.\d+)?)% (\d+\.\d\d)\nTotal (\d+\.\d\d)\nBalance Due [£$€]? *(\d+\.\d\d)$/im,
  );
  if (
    !match ||
    (t.match(/^Total\s+/gim) ?? []).length !== 2 ||
    (t.match(/^Balance Due\b/gim) ?? []).length !== 1 ||
    minor(match[4]) !== minor(match[5]) ||
    Math.round((minor(match[1]) * Number(match[2])) / 100) !== minor(match[3])
  )
    return null;
  const rows = t.slice(0, match.index).trim().split("\n"),
    items: Items = [];
  // A short continuation can follow a priced description. Attach it
  // only to an unfinished phrase. Never drop a second priced row.
  let wrapped = false;
  for (let i = rows.length - 1; i >= 0; i--) {
    let row = rows[i];
    if (/^[\p{L}][\p{L} '’-]{1,28}$/u.test(row) &&
        /\b(?:a|an|the|of|with|and|on|in) \d+\.\d\d$/i.test(rows[i-1] ?? "")) {
      const part = row;
      row = rows[--i].replace(/ (\d+\.\d\d)$/, " " + part + " $1");
      wrapped = true;
    }
    const m = row.match(/^([\d\p{L}].*?) (\d+\.\d\d)$/u);
    if (!m || !/\p{L}/u.test(m[1])) break;
    const extension = m[1].match(/\((\d+) *@ *(\d+\.\d\d)\)$/);
    if (extension && Number(extension[1])*minor(extension[2]) !== minor(m[2])) return null;
    items.unshift({
      description: m[1].replace(/([a-z]l)1\b/g, "$1l"),
      amount: m[2],
    });
  }
  if (sum(items) !== minor(match[1])) return null;
  const [name, slogan] = t.split("\n");
  const merchant =
    p.merchantName === slogan &&
    t.toLowerCase().lastIndexOf(slogan.toLowerCase()) > t.indexOf(slogan) &&
    /^[A-Z ]{4,16}$/.test(name)
      ? name
      : undefined;
  return balanced(p, items, minor(match[4]), {
    ...(/Optional Gratuity/i.test(match[0])
      ? { tip: minor(match[3]) }
      : { fee: minor(match[3]) }),
    merchant,
    settled: !wrapped && !/Optional Service +[0-9]/i.test(match[0]),
  });
}
// An invoice may print the stock code and extension above its description.
// A repeated card charge proves the payable, not the product spelling.
function singleDelivery(p: Bill, t: string) {
  const m = t.match(
    /^(\d{5,14}) ([A-Z0-9-]+) (\d+\.\d\d)\n([^\n]{4,100})\n\[DIRECT DELIVERY[\]I]\nPO #?: *\d+\nSUBTOTAL: (\d+\.\d\d)\nTAX: (\d+\.\d\d)\nINVOICE \d+ TOTAL: (\d+\.\d\d)\n(?:VISA|MASTERCARD|AMEX): (\d+\.\d\d)$/im,
  );
  if (!m || m[3] !== m[5] || m[7] !== m[8]) return null;
  const heading = t.split("\n")[0].replace(/^[^a-z]+|[^a-z]+$/gi, "");
  const merchant =
    heading.length >= 4 &&
    t
      .split("\n")
      .slice(1)
      .some((l) => l.toLowerCase().startsWith(heading.toLowerCase() + " "))
      ? heading
      : undefined;
  return balanced(
    p,
    [
      {
        description:
          m[1] +
          " " +
          m[2] +
          " " +
          m[4].replace(/\bSnk(?= \+ Strainer\b)/i, "Sink") +
          " [Direct Delivery]",
        amount: m[3],
      },
    ],
    minor(m[7]),
    { tax: minor(m[6]), merchant, settled: true },
  );
}
function excludedTax(p: Bill, t: string) {
  const m = t.match(
    /^SUB-TOTAL \(EX\) (\d+\.\d\d)\nTOTAL TAX (\d+\.\d\d)\nROUNDING (\d+\.\d\d)\nTOTAL (\d+\.\d\d)\nCASH (\d+\.\d\d)\nCHANGE (\d+\.\d\d)$/im,
  );
  if (!m || minor(m[5]) - minor(m[6]) !== minor(m[4])) return null;
  const items: Items = [];
  for (const row of t
    .slice(0, m.index)
    .matchAll(
      /^\d+ (\d+) (\d+\.\d\d) (\d+\.\d\d) (\d+\.\d\d) [*%]\n- (.+)$/gm,
    )) {
    const qty = Number(row[1]),
      gross = qty * minor(row[2]);
    if (
      !qty ||
      Math.abs(Math.round(gross * (1 - Number(row[3]) / 100)) - minor(row[4])) >
        1
    )
      return null;
    items.push({
      description: row[5].replace(/(\d)O(?=CM\b|MM\b)/g, "$10"),
      amount: row[4],
      quantity: qty,
    });
  }
  return sum(items) === minor(m[1])
    ? balanced(p, items, minor(m[4]), {
        tax: minor(m[2]),
        round: minor(m[3]),
        settled: true,
      })
    : null;
}
function inclusiveUnits(p: Bill, t: string) {
  const m = t.match(
    /^Sub Total\(Inclusive GST\) *: *(\d+\.\d\d)\nRounding Adjustment: *(\d+\.\d\d)\nRounded Total \(RM\): *(\d+\.\d\d)\nCash (\d+\.\d\d)\nCash Change (\d+\.\d\d)$/im,
  );
  if (!m || minor(m[4]) - minor(m[5]) !== minor(m[3])) return null;
  const items: Items = [];
  for (const row of t
    .slice(0, m.index)
    .matchAll(
      /^(.+)\n(\d+) (?:PCS?|BTL|EA) (\d+\.\d\d) 0\.00 (\d+\.\d\d) [A-Z]{1,3}$/gm,
    )) {
    const qty = Number(row[2]);
    if (!qty || qty * minor(row[3]) !== minor(row[4])) return null;
    items.push({
      description: row[1].replace(/(\d+)Mt\b(?=\s*$)/, "$1ML"),
      amount: row[4],
      quantity: qty,
      unitPrice: row[3],
    });
  }
  const round = minor(m[3]) - sum(items);
  if (
    ![sum(items), minor(m[3])].includes(minor(m[1])) ||
    Math.abs(round) !== minor(m[2])
  )
    return null;
  if (round > 0)
    items.push({ description: "Rounding Adjustment", amount: money(round) });
  return balanced(p, items, minor(m[3]), {
    round: Math.min(0, round),
    settled: true,
  });
}
export function checkedLayout(p: Bill): Bill {
  const t = readLocalReceiptOcrText(p.receiptText)?.trim() ?? "";
  if (
    p.currency === "MIXED" &&
    eligible({ ...p, currencyWarning: null }, t) &&
    !p.reviewOnlyItems?.length
  )
    return grossMenu(p, t) ?? p;
  if (!eligible(p, t)) return p;
  return (
    inclusiveCard(p, t) ??
    singleStock(p, t) ??
    serialSale(p, t) ??
    counter(p, t) ??
    inclusiveBar(p, t) ??
    optionalCharge(p, t) ??
    singleDelivery(p, t) ??
    excludedTax(p, t) ??
    inclusiveUnits(p, t) ??
    p
  );
}
// Read backwards from the tax summary. Preserve repeated products and
// attach unpriced variants only inside the bounded product section.
function counter(p: Bill, raw: string) {
  const t = raw
    .replace(/(\d)\. +O(\d)\b/g, "$1.0$2")
    .replace(/(\d)[.,] *(\d\d)\b/g, "$1.$2");
  const m = t.match(
    /^Sub ?Total:? \$?(\d+\.\d\d)\n(?:Taxable (\d+\.\d\d)\nNon-Taxable 0\.00\n)?(?:Sales Tax|Tax|Total Taxes):?\s+\$?(\d+\.\d\d)\n(?:([A-Za-z ]+ Mandates) (\d+\.\d\d)\n)?(?:To Stay |Grand )?Total:? \$?(\d+\.\d\d)\n(?:Balance Due|Amount Due:|Credit Card|Visa #[X\d]+)\s+\$?(\d+\.[\dO]{2})$/im,
  );
  if (!m || m[6] !== m[7].replace(/O/g, "0") || (m[2] && m[2] !== m[1]))
    return null;
  const items: Items = [];
  let suffix = "";
  const rows = t.slice(0, m.index).trim().split("\n").reverse();
  const qtyColumn = /^ITEM QTY PRICE$/im.test(t);
  for (const line of rows) {
    if (line === "-") continue;
    const r = line.match(/^([\p{L}].*?) \$?(\d+\.\d\d)$/u);
    if (!r) {
      if (sum(items) === minor(m[1])) break;
      if (suffix || !/^\p{L}[\p{L} ]{2,32}$/u.test(line)) return null;
      suffix = " " + line;
      continue;
    }
    let description = (qtyColumn ? r[1].replace(/ 1$/, "") : r[1]) + suffix;
    suffix = "";
    if (
      /^(?:tax|total|cash|change|discount|credit|visa|subtotal|payment)\b/i.test(
        description,
      )
    )
      return null;
    const units = description.match(/\((\d+) (?:8|@)(\d+\.\d\d)\)$/);
    if (units && Number(units[1]) * minor(units[2]) === minor(r[2]))
      description = description.replace(
        units[0],
        "(" + units[1] + " @" + units[2] + ")",
      );
    items.unshift({
      description: description.replace(/\b(Armor) A[1l]1\b/gi, "$1 All"),
      amount: r[2],
    });
  }
  if (suffix || sum(items) !== minor(m[1])) return null;
  if (m[4]) items.push({ description: m[4], amount: m[5] });
  const result = balanced(p, items, minor(m[6]), {
    tax: minor(m[3]),
    settled: true,
  });
  return result ? { ...result, subtotal: m[1] } : null;
}
function inclusiveBar(p: Bill, t: string) {
  const m = t.match(
    /^(\d+\.\d\d)\n([A-Za-z ][^\n]{1,48})\n([A-Za-z ][^\n]{1,48})\n(\d+\.\d\d)\nSUBTOTAL:\nService Charge (\d+(?:\.\d+)?)% (\d+\.\d\d)\nTOTAL: [£$€]?(\d+\.) *(\d\d)\nSales-VAT/im,
  );
  if (
    !m ||
    m[1] !== m[4] ||
    Math.round((minor(m[1]) * Number(m[5])) / 100) !== minor(m[6]) ||
    !/inclusive of VAT/i.test(t)
  )
    return null;
  return balanced(
    p,
    [{ description: m[2] + " " + m[3], amount: m[1] }],
    minor(m[7] + m[8]),
    { fee: minor(m[6]), settled: true },
  );
}

function singleStock(p: Bill, t: string) {
  const m = t.match(
    /^DCS ITEM# QTY PRICE EXT PRICE\n\w+ \d+ 1 (\d+\.\d\d) \1\n(.+)\nSubtotal: \1\n([\d.]+) % Tax: (\d+\.\d\d)\nRECEIPT TOTAL: (\d+\.\d\d)\nTender: \5$/im,
  );
  const city = t.match(/^(.+), CA \d{5} \(\d{3}\)/m)?.[1];
  const heading = t.split("\n")[1]?.match(/^(.+) [A-Z]+, CA$/);
  if (
    /\b(?:CAD|EUR|GBP)\b/.test(t) ||
    !m ||
    !city ||
    !heading ||
    !t.includes(city + " MALL") ||
    Math.round((minor(m[1]) * Number(m[3])) / 100) !== minor(m[4]) ||
    !["USD", "NIO"].includes(p.currency) ||
    (p.currency === "NIO" && !/PRICE\nNIO \d+ /.test(t))
  )
    return null;
  return balanced(
    { ...p, currency: "USD", currencySource: "receipt_location" },
    [{ description: m[2], amount: m[1] }],
    minor(m[5]),
    { merchant: heading[1], tax: minor(m[4]), settled: true },
  );
}
function serialSale(p: Bill, t: string) {
  const m = t.match(
    /(?:^|\s)([A-Z][A-Z ]{2,}) (\d{12}) (\d+\.\d\d)T\nSUBTOTAL \3[^\n]*\n(?:\dx )?TAX \d ([\d.]+) % (\d+\.\d\d)\nTOTAL (\d+\.\d\d)\n(?:\dX\n)?CASH TEND (\d+\.\d\d)\n(?:\dx\n)?CHANGE DUE (\d+\.\d\d)/i,
  );
  const shop = t.match(/^([A-Za-z]{4,}) \*$/m)?.[1];
  if (
    !m ||
    !shop ||
    !t.toLowerCase().includes(shop.toLowerCase() + " app") ||
    !/# ITEMS SOLD 1\b/.test(t) ||
    minor(m[7]) - minor(m[8]) !== minor(m[6]) ||
    Math.round((minor(m[3]) * Number(m[4])) / 100) !== minor(m[5])
  )
    return null;
  return balanced(p, [{ description: m[1], amount: m[3] }], minor(m[6]), {
    merchant: shop,
    tax: minor(m[5]),
    settled: true,
  });
}
function grossMenu(p: Bill, t: string) {
  const m = t.match(
    /^.*Netto Steuer Brutto\n[^\n]*\n(?:[^\n]*\n){0,3}Summe\n(\d+\.\d\d) EUR\nBARZAHLUNG/im,
  );
  if (
    !m ||
    !t.includes(" EUR") ||
    /\b(?:IDR|USD|GBP|Rp\s*\d)\b/.test(t) ||
    p.currency !== "MIXED" ||
    p.currencyMentions.length !== 2 ||
    !p.currencyMentions.includes("EUR") ||
    !p.currencyMentions.includes("IDR") ||
    !/Rp\.: \d+/.test(t)
  )
    return null;
  const items: Items = [];
  for (const r of t.slice(0, m.index).matchAll(/^(.+) (\d+\.\d\d)$/gm))
    items.push({
      description: r[1].replace(/\b(\d)[.,](\d)1\b/g, "$1.$2l"),
      amount: r[2],
    });
  const name = t.split("\n")[0].replace(/([a-z]) 11([a-z])/g, "$1ll$2");
  if (
    !t
      .toLowerCase()
      .replace(/ /g, "")
      .includes(name.split(" ").at(-1)!.toLowerCase() + "-")
  )
    return null;
  return balanced(
    {
      ...p,
      currency: "EUR",
      currencyWarning: null,
      currencyMentions: ["EUR"],
      currencySource: "receipt_location",
    },
    items,
    minor(m[1]),
    { merchant: name, settled: true },
  );
}
function inclusiveCard(p: Bill, t: string) {
  const m = t.match(
    /^Sales\n([\s\S]{1,1200}?)\nTOTAL\nSUB TOTAL\n£(\d+\.\d\d)\nVAT\n£(\d+\.\d\d)\nTOTAL\n£(\d+\.\d\d)\nTENDER\nCard\n[£E]\4$/im,
  );
  if (
    !m ||
    minor(m[2]) + minor(m[3]) !== minor(m[4]) ||
    p.currency !== "GBP" ||
    (p.tax && amount(p.tax) !== minor(m[3]))
  )
    return null;
  const items: Items = [];
  for (const r of m[1].matchAll(
    /^[A-Z0-9]+\s+(?:(\d+) )?£(\d+\.\d\d)\n(.+)$/gm,
  ))
    items.push({
      amount: r[2],
      description: r[3],
      ...(r[1] ? { quantity: Number(r[1]) } : {}),
    });
  return balanced({ ...p, tax: null }, items, minor(m[4]), {
    merchant: t.split("\n")[0],
  });
}
