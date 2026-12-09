import type { OpticalTextLine } from "../../shared/device-text-evidence";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { minor, money } from "./receipt-balanced-columns";
export function reviewTable(p: Bill, items: Bill["items"], pay: number) {
  if (
    !pay ||
    (p.total && minor(p.total) !== pay) ||
    !items.length ||
    items.some((i) => !minor(i.amount)) ||
    items.reduce((s, i) => s + Number(minor(i.amount)), 0) !== pay
  )
    return null;
  return {
    ...p,
    items,
    total: money(pay),
    subtotal: money(pay),
    tax: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(50, p.confidence),
  };
}

// Grocery tills can print the price on a separate promotion or extension
// line. Bind only adjacent lines and require both the printed count and tender.
function groceryExtensions(p: Bill, t: string) {
  if (
    p.invoiceSuggestion ||
    p.discount ||
    p.tip ||
    p.rounding ||
    p.serviceCharge ||
    /^(?:void|refund|return|discount)\b/im.test(t)
  )
    return null;
  const m = t.match(
    /^GROCERY\s*\n([\s\S]{1,6000}?)\nTOTAL\s*\nTOTAL TAX 0?\.00\nTOTAL (\d+\.\d\d)\nPAYMENTS\n[^\n]*TENDER (\d+\.\d\d)\n[^\n]*\nNUMBER OF ITEMS (\d+)\b/im,
  );
  if (!m || minor(m[2]) !== minor(m[3])) return null;
  const rows = m[1].split("\n"),
    items: Bill["items"] = [];
  for (let i = 0; i < rows.length; i++) {
    const item = rows[i].match(/^\*?\d{5,15}\s+(.+)$/);
    if (!item) return null;
    const direct = item[1].match(/^(.+?) (\d+\.\d\d) [A-Z]\.?$/);
    let units: Pick<Bill["items"][number], "quantity" | "unitPrice"> = {};
    let label = direct?.[1] ?? item[1],
      amount = direct?.[2];
    if (!amount) {
      const next = rows[++i] ?? "";
      const sale = next.match(/^w[aä]s \d+\.\d\d now (\d+\.\d\d) [A-Z]\.?$/i);
      const qty = next.match(/^(\d+)\s*@\s*(\d*\.\d\d) (\d+\.\d\d) [A-Z]\.?$/);
      if (
        qty &&
        Number(qty[1]) * Math.round(Number(qty[2]) * 100) !== minor(qty[3])
      )
        return null;
      if (qty)
        units = {
          quantity: Number(qty[1]),
          unitPrice: Number(qty[2]).toFixed(2),
        };
      amount = sale?.[1] ?? qty?.[3];
      if (!amount) return null;
    }
    items.push({ description: label, amount, ...units });
  }
  if (items.length !== Number(m[4])) return null;
  const logo = t.split("\n")[0].trim();
  const merchantName =
    /^[a-z]{3,24}$/i.test(logo) &&
    t.toLowerCase().includes(logo.toLowerCase() + ".com")
      ? logo
      : p.merchantName;
  return reviewTable({ ...p, merchantName }, items, Number(minor(m[2])));
}

// A sandwich or meal can have unpriced options below the priced line.
// Keep the options in raw evidence. Never turn them into extra charges.
function counterOptions(p: Bill, t: string) {
  if (p.serviceCharge) return null;
  const shop = t.match(/^([^\n#]{2,50})#\d[\d-]*\s+Phone\s+[\d()-]+/im);
  const m = t.match(
    /^Qty Size Item\n([\s\S]{1,2500}?)\nSub Total (\d+\.\d\d)\nTaxable Amount (\d+\.\d\d)\nSales Tax \(([\d.]+)%\) (\d+\.\d\d)\nTotal \([^)\n]+\) (\d+\.\d\d)\n(?:Credit Card|Debit Card) (\d+\.\d\d)$/im,
  );
  if (
    !shop ||
    !m ||
    minor(m[6]) !== minor(m[7]) ||
    Math.round((Number(minor(m[3])) * Number(m[4])) / 100) !== minor(m[5])
  )
    return null;
  const items: Bill["items"] = [];
  for (const row of m[1].split("\n")) {
    if (/^(?:1|.* 0\.00)$/.test(row) || (items.length && /^-[^\d]+$/.test(row)))
      continue;
    const v = row.match(/^(\d+ .+) (\d+\.\d\d)$/);
    if (!v) return null;
    items.push({ description: v[1], amount: v[2] });
  }
  if (items.reduce((s, i) => s + Number(minor(i.amount)), 0) !== minor(m[2]))
    return null;
  return reviewTable(
    { ...p, merchantName: shop[1].trim() },
    [...items, { description: "Tax", amount: m[5] }],
    Number(minor(m[6])),
  );
}

// Read a vertical menu backwards from the count, leaving the VAT
// breakdown below Amount Due alone. The rate is never a money value.
function countedService(p: Bill, t: string) {
  if (
    p.invoiceSuggestion ||
    p.tip ||
    p.discount ||
    p.rounding ||
    p.currencyWarning ||
    p.currency !== "GBP"
  )
    return null;
  const m =
    /^(\d{1,2}) Item\(s\)\n£(\d+[.,]\d\d)\n([\d.]+)% Service Charge(?: @ \3%)?\n£(\d+[.,]\d\d)\nAmount Due\n£(\d+[.,]\d\d)$/im.exec(
      t,
    );
  if (!m) return null;
  const cents = (v: string) => Number(minor(v.replace(",", ".")));
  const net = cents(m[2]),
    fee = cents(m[4]),
    due = cents(m[5]);
  if (
    !net ||
    !fee ||
    net + fee !== due ||
    Math.round((net * Number(m[3])) / 100) !== fee ||
    (p.serviceCharge && minor(p.serviceCharge) !== fee)
  )
    return null;
  const rows = t.slice(0, m.index).trim().split("\n");
  // A single unpriced watermark may separate the table and count.
  if (!rows.at(-1)?.startsWith("£")) rows.pop();
  const items: Bill["items"] = [];
  while (items.length < Number(m[1])) {
    const value = rows.pop()?.match(/^£(\d+[.,]\d\d)$/),
      label = rows.pop();
    if (
      !value ||
      !label ||
      !/[a-z]/i.test(label) ||
      /total|tax|paid|change|discount/i.test(label)
    )
      return null;
    items.unshift({ description: label, amount: money(cents(value[1])) });
  }
  if (rows.at(-1)?.startsWith("£")) return null;
  return reviewTable(
    { ...p, serviceCharge: null },
    [...items, { description: "Service Charge", amount: money(fee) }],
    due,
  );
}

export function registerProof(p: Bill, t: string) {
  if (
    p.disputedSaleDate ||
    p.invoiceSuggestion ||
    p.participants?.length ||
    p.splitAllocations?.length ||
    p.items.some((i) => i.participantIds?.length) ||
    p.currencyWarning ||
    p.discount ||
    p.tip ||
    p.rounding ||
    /^(?:void|refund|return|discount|coupon)\b/im.test(t)
  )
    return null;
  return (
    twoTaxCash(p, t) ??
    unitMenu(p, t) ??
    dineIn(p, t) ??
    singleFood(p, t) ??
    barcodeBasket(p, t) ??
    departmentGroups(p, t) ??
    numberedMenu(p, t) ??
    inclusiveGst(p, t) ??
    tenderTable(p, t) ??
    countedService(p, t)
  );
}

// Some registers suffix every charged line with its tax class. The
// repeated TOTAL-TAX is a cross-check, never another charge.
function taxClassSale(p: Bill, t: string) {
  const m = t.match(
    /^SUBTOTAL \$(\d+\.\d\d)\nTAX(\d) \$(\d+\.\d\d)\nTOTAL-TAX \$\3\nTOTAL \$(\d+\.\d\d)\nCASH \$(\d+\.\d\d)\nCHANGE \$(\d+\.\d\d)\.?$/im,
  );
  if (
    !m ||
    m.index == null ||
    Number(minor(m[5])) - Number(minor(m[6])) !== minor(m[4]) ||
    Number(minor(m[1])) + Number(minor(m[3])) !== minor(m[4])
  )
    return null;
  const rows = t.slice(0, m.index).trim().split("\n"),
    items: Bill["items"] = [];
  while (rows.length) {
    const price = rows.at(-1)?.match(/^(?:(.+) )?\$(\d+\.\d\d)T(\d)$/);
    if (!price) break;
    if (price[3] !== m[2]) return null;
    rows.pop();
    const label = price[1] ?? rows.pop();
    if (!label || !/[a-z]/i.test(label)) return null;
    const q = rows.join("\n").match(/(?:^|\n)(\d+)x[ \n][@0](\d+\.\d\d)$/i);
    if (q) {
      if (Number(q[1]) * Number(minor(q[2])) !== minor(price[2])) return null;
      rows.splice(-(/\dx\n/i.test(q[0]) ? 2 : 1));
    }
    items.unshift({
      description: label,
      amount: price[2],
      ...(q ? { quantity: Number(q[1]), unitPrice: q[2] } : {}),
    });
  }
  if (!items.length || rows.some((row) => /\$\d/.test(row))) return null;
  return reviewTable(
    p,
    [...items, { description: "Tax", amount: m[3] }],
    Number(minor(m[4])),
  );
}

// A single charged product can be surrounded by free promotional lines.
// Only accept the charged row when subtotal, tax and tender all agree.
function takeOutSale(p: Bill, t: string) {
  const shop = t.match(/^([^\n#]+) #\d+\n/);
  const m = t.match(
    /^(1 [^\n]+)\n(\d+\.\d\d)\nSubtotal\n\2\nTax\n(\d+\.\d\d)\nTake-Out Total\n(\d+\.\d\d)\nCashless\n\4\nChange\n0\.00$/im,
  );
  if (
    !shop ||
    !m ||
    m.index == null ||
    p.serviceCharge ||
    /\b[1-9]\d*\.\d\d\b/.test(t.slice(0, m.index))
  )
    return null;
  return reviewTable(
    { ...p, merchantName: shop[1].trim() },
    [
      { description: m[1], amount: m[2] },
      { description: "Tax", amount: m[3] },
    ],
    Number(minor(m[4])),
  );
}
// When OCR substitutes 's' for a dollar sign, require item extensions
// and an independently printed inclusive GST breakdown before recovery.
function inclusiveGst(p: Bill, t: string) {
  if (p.serviceCharge || !["SGD", "AUD", "NZD"].includes(p.currency))
    return null;
  const m =
    /^Grand Total [: ]*[s$](\d+\.\d\d)\n\(([\d.]+)% GST *: *\$(\d+\.\d\d)\)$/im.exec(
      t,
    );
  if (!m) return null;
  const due = Number(minor(m[1])),
    rate = Number(m[2]);
  if (Math.round((due * rate) / (100 + rate)) !== minor(m[3])) return null;
  const rows = t.slice(0, m.index).trim().split("\n"),
    items: Bill["items"] = [];
  while (rows.length) {
    const value = rows.at(-1)?.match(/^\$(\d+\.\d\d)$/);
    if (!value) break;
    rows.pop();
    const name = rows.pop()?.match(/^1\s*x\s+(.+)$/i);
    if (!name) return null;
    items.unshift({ description: name[1], amount: value[1] });
  }
  return items.length >= 2 ? reviewTable(p, items, due) : null;
}

// Product numbers in an explicitly headed table are not multipliers.
// Only strip a second leading number when the header specifies an item ID.
function numberedMenu(p: Bill, t: string) {
  const m = t.match(
    /^Item Description Qty Amount\n([\s\S]{1,3000}?)\nS[UÜ]B TOTAL £(\d+\.\d\d)\nService Charge (\d+\.\d\d)\nTOTAL £(\d+\.\d\d)$/im,
  );
  if (
    !m ||
    p.currency !== "GBP" ||
    (p.serviceCharge && minor(p.serviceCharge) !== minor(m[3]))
  )
    return null;
  const items: Bill["items"] = [];
  for (const row of m[1].split("\n")) {
    const item = row.match(/^\d+ (?:\d+ )?([a-z].+?) (\d+\.\d\d)$/i);
    if (!item) return null;
    items.push({
      description: item[1].replace(/([a-z])0(?=[a-z])/gi, "$1o"),
      amount: item[2],
    });
  }
  if (items.reduce((s, i) => s + Number(minor(i.amount)), 0) !== minor(m[2]))
    return null;
  return reviewTable(
    { ...p, serviceCharge: null },
    [...items, { description: "Service Charge", amount: m[3] }],
    Number(minor(m[4])),
  );
}

// On tilted paper the nth price may sit level with the next description.
// Pair columns by rank only when count, spacing, and total independently agree.
export function offsetPriceColumn(
  p: Bill,
  t: string,
  lines: OpticalTextLine[],
) {
  if (
    p.invoiceSuggestion ||
    p.currencyWarning ||
    p.disputedSaleDate ||
    p.discount ||
    p.tip ||
    p.rounding ||
    p.serviceCharge ||
    /^(refund|void|discount|return)\b/im.test(t)
  )
    return null;
  if (
    p.participants.length ||
    p.splitAllocations.length ||
    p.items.some((i) => i.participantIds?.length)
  )
    return null;
  const cash = cashGeometry(p, lines) ?? shiftedTender(p, lines);
  if (cash) return cash;
  const y = (l: OpticalTextLine) => (l.box[1] + l.box[3]) / 2;
  const sorted = [...lines].sort((a, b) => y(a) - y(b));
  const counts = sorted.filter((l) =>
    /^\d+ (?:items?|it)$/i.test(l.text.trim()),
  );
  if (counts.length !== 1) return null;
  const count = parseInt(counts[0].text, 10);
  if (count < 3 || count > 100) return null;
  const before = sorted.filter((l) => y(l) < y(counts[0]));
  const prices = before.filter((l) =>
    /^(?:£|RM) *\d+[.,] *\d\d$/i.test(l.text),
  );
  if (prices.length !== count) return null;
  const symbol = prices[0].text.startsWith("£") ? "£" : "RM";
  if (
    p.currency !== (symbol === "£" ? "GBP" : "MYR") ||
    prices.some((l) => !l.text.startsWith(symbol))
  )
    return null;
  const gap = (y(prices[count - 1]) - y(prices[0])) / (count - 1);
  const left = Math.min(...prices.map((l) => l.box[0]));
  if (gap <= 0 || prices.some((l) => l.box[0] - left > 0.09)) return null;
  const words = before.filter(
    (l) =>
      l.box[0] < left - 0.07 &&
      y(l) >= y(prices[0]) - 1.4 * gap &&
      y(l) <= y(prices[count - 1]) + 0.55 * gap &&
      /[a-z]{2}/i.test(l.text),
  );
  const columns = words
    .map((anchor) =>
      words.filter((l) => Math.abs(l.box[0] - anchor.box[0]) < 0.065),
    )
    .filter(
      (c) =>
        c.length === count &&
        c.every(
          (l, i) =>
            Math.abs(y(prices[i]) - y(l) - (y(prices[0]) - y(c[0]))) <
            gap * 0.6,
        ),
    );
  if (
    !columns.length ||
    columns.some((c) => c.some((l, i) => l !== columns[0][i]))
  )
    return null;
  const items = columns[0].map((l, i) => ({
    description: l.text,
    amount: prices[i].text
      .slice(symbol.length)
      .replace(/ /g, "")
      .replace(",", "."),
  }));
  const totals = [
    ...sorted
      .map((l) => l.text)
      .join("\n")
      .matchAll(
        /^(?:Total(?: To Pay)?|Amount Due)[: ]*\n?(£|RM) *(\d+[.,] *[\dO]{2})$/gim,
      ),
  ];
  if (totals.length !== 1 || totals[0][1] !== symbol) return null;
  const due = Number(
    minor(totals[0][2].replace(/ /g, "").replace(",", ".").replace(/O/g, "0")),
  );
  if (totals[0][2].includes("O")) {
    const vat = t.match(/GST SUBTOTAL RM([\d .]+)\n[\d.]+% GST RM([\d .]+)/i);
    if (
      !vat ||
      Number(minor(vat[1].replace(/ /g, ""))) +
        Number(minor(vat[2].replace(/ /g, ""))) !==
        due
    )
      return null;
  }
  const head = t.split("\n");
  let merchantName = p.merchantName;
  if (/^[A-Z &'-]+ RESTAURANT$/.test(head[1] ?? "") && merchantName === head[0])
    merchantName += " " + head[1];
  // Corroborate a damaged logo with the repeated branch heading and website.
  const domain = t.match(/\bwww\.([a-z]+)\.com\b/i)?.[1]?.toLowerCase();
  if (domain)
    for (const line of head.slice(1, 4)) {
      const words = line.split(" ");
      while (words.length) {
        if (
          words.join("").toLowerCase() === domain &&
          head[0].replace(/ /g, "").toLowerCase().slice(0, -1) ===
            domain.slice(0, -1)
        )
          merchantName = words.join(" ");
        words.pop();
      }
    }
  return reviewTable({ ...p, merchantName }, items, due);
}

// When the invoice identifier itself repeats the printed day, it can
// disambiguate a short local date without guessing from the device clock.
function barcodeBasket(p: Bill, t: string) {
  if (p.currency !== "MYR" || p.serviceCharge) return null;
  const m = t.match(
    /^Cashier:[^\n]+\n([\s\S]{1,4000}?)\nItem (\d+) Tota[il] with GST @ [\d.]+% (\d+\.\d\d)\nQ[rt]y (\d+) Rounding 0\.00\nTotal Saving 0\.00 Total \3\nTender\nCash (\d+\.\d\d)\nChange (\d+\.\d\d)$/im,
  );
  if (!m || Number(minor(m[5])) - Number(minor(m[6])) !== minor(m[3]))
    return null;
  const rows = m[1].split("\n"),
    items: Bill["items"] = [];
  let qty = 0;
  for (let i = 0; i < rows.length; i += 2) {
    const ext = rows[i + 1]?.match(
      /^\d{8,14} (\d+\.\d\d)\*(\d+) (\d+\.\d\d) [A-Z]$/,
    );
    if (!ext || Number(minor(ext[1])) * Number(ext[2]) !== minor(ext[3]))
      return null;
    qty += Number(ext[2]);
    items.push({
      description: rows[i],
      amount: ext[3],
      quantity: Number(ext[2]),
      unitPrice: ext[1],
    });
  }
  if (items.length !== Number(m[2]) || qty !== Number(m[4])) return null;
  const d = t.match(/^Tax Invoice: ([A-Z0-9 ]+) (\d\d)\/(\d\d)\/(\d\d)$/im);
  let billDate = p.billDate;
  if (!billDate && d) {
    const iso = "20" + d[4] + "-" + d[3] + "-" + d[2];
    const date = new Date(iso);
    if (
      d[1].replace(/ /g, "").includes(iso.replace(/-/g, "")) &&
      Number.isFinite(+date) &&
      date.toISOString().startsWith(iso)
    )
      billDate = date.toISOString();
  }
  return reviewTable({ ...p, billDate }, items, Number(minor(m[3])));
}

// Preserve the printed quantities on grouped totals. A department
// summary is not a purchase. A possible negative payable stays in review.
function departmentGroups(p: Bill, t: string) {
  if (p.serviceCharge || p.currency !== "GBP") return null;
  const m = t.match(
    /^TABLE NO\.?\s*\d+\n([\s\S]{1,3000}?)\nTOTAL ([-•]?)(\d+\.\d\d)\nSERVICE IS NOT INCLUDED$/im,
  );
  if (!m) return null;
  let count = 0,
    net = 0,
    groups = 0;
  const items: Bill["items"] = [];
  for (const row of m[1].split("\n")) {
    const v = row.match(/^(\d+) (.+?) (•?)(\d+\.\d\d)$/);
    if (!v) return null;
    const value = Number(minor(v[4]));
    if (!v[3] && /(?:SALES|DONATIONS)$/i.test(v[2])) {
      if (!count || Number(v[1]) !== count || net !== value) return null;
      count = net = 0;
      groups++;
      continue;
    }
    count += Number(v[1]);
    net += value;
    items.push({
      description: v[1] === "1" ? v[2] : v[1] + " " + v[2],
      amount: v[4],
    });
  }
  if (count || groups < 2) return null;
  const merchantName = p.merchantName ?? t.split("\n")[0];
  // A space inside a four-digit year before a second full clock is
  // a segmentation error. Never reinterpret an unrelated hour as a year.
  const split = t.match(/\b(\d\d)-(\d\d)-(20) (\d\d) \d\d:\d\d\b/);
  let billDate = p.billDate;
  if (split && Number(split[1]) > 12) {
    const iso = split[3] + split[4] + "-" + split[2] + "-" + split[1];
    const date = new Date(iso);
    if (
      Number.isFinite(+date) &&
      date.toISOString().startsWith(iso) &&
      (!billDate ||
        billDate.startsWith("20" + split[3] + "-" + split[2] + "-" + split[1]))
    )
      billDate = date.toISOString();
  }
  const result = reviewTable(
    { ...p, merchantName, billDate },
    items,
    Number(minor(m[3])),
  );
  return result && m[2] === "-"
    ? { ...result, total: null, subtotal: null }
    : result;
}

// An address and a timestamp on a US guest check can recover a date
// the general reader left blank. Reject conflicting days and rollover.
export function datedGuestCheck(p: Bill, t: string): Bill {
  if (
    p.currency !== "USD" ||
    p.currencyWarning ||
    p.disputedSaleDate ||
    p.invoiceSuggestion ||
    p.billDate
  )
    return p;
  const rows = t.trim().split("\n");
  const header = rows.slice(0, 6).join("\n");
  if (
    !/\b(?:[A-Z]{2} +\d{5}(?:-\d{4})?|Florida|California|Texas|New York) *$/im.test(
      header,
    ) ||
    !/^(?:Server:|CHK )/im.test(t) ||
    !/\d:\d\d *(?:AM|PM)\b/i.test(t)
  )
    return p;
  const dates = [...t.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(20\d\d)\b/g)].map(
    (m) => m[3] + "-" + m[1].padStart(2, "0") + "-" + m[2].padStart(2, "0"),
  );
  if (new Set(dates).size !== 1) return p;
  const d = new Date(dates[0]);
  if (!Number.isFinite(+d) || !d.toISOString().startsWith(dates[0])) return p;
  const merchantName =
    /(?:cafe|restaurant|bar|grill|kitchen)$/i.test(rows[0]) &&
    /^\d+ /.test(rows[1]) &&
    rows[2] === p.merchantName
      ? rows[0]
      : p.merchantName;
  return {
    ...p,
    merchantName,
    billDate: d.toISOString(),
    requiresReview: true,
    confidence: Math.min(50, p.confidence),
  };
}

function singleFood(p: Bill, t: string) {
  if (p.currency !== "USD" || p.serviceCharge) return null;
  const m = t.match(
    /^1 (.+) (\d+\.\d\d)\nFood \$\2\n\*?Tax \$(\d+\.\d\d)\nTotal Paid \$(\d+\.\d\d)\nChange [^\n]*\$0\.00\n(?:Visa|Mastercard|Amex) \$\4$/im,
  );
  if (!m) return null;
  return reviewTable(
    { ...p, merchantName: t.split("\n")[0] },
    [
      { description: m[1], amount: m[2] },
      { description: "Tax", amount: m[3] },
    ],
    Number(minor(m[4])),
  );
}

// A printed "1x" row contains both the unit price and the extension.
// Count the extension once. HST is added only if the payable proves it.
function unitMenu(p: Bill, t: string) {
  if (p.serviceCharge || p.currency !== "CAD") return null;
  const m = t.match(
    /^Qty Product Price Sum\n([\s\S]{1,4000}?)\nSubtotal \$(\d+\.\d\d)\n\$(\d+\.\d\d)\nHST\nTOTAL [S$](\d+\.\d\d)$/im,
  );
  if (!m || Number(minor(m[2])) + Number(minor(m[3])) !== minor(m[4]))
    return null;
  const items: Bill["items"] = [];
  for (const row of m[1].split("\n")) {
    const v = row.match(/^(\d+)x (.+) (\d+\.\d\d) (\d+\.\d\d)$/);
    if (!v || Number(v[1]) * Number(minor(v[3])) !== minor(v[4])) return null;
    items.push({
      description: v[1] + "x " + v[2],
      amount: v[4],
      quantity: Number(v[1]),
      unitPrice: v[3],
    });
  }
  return reviewTable(
    p,
    [...items, { description: "HST", amount: m[3] }],
    Number(minor(m[4])),
  );
}

function dineIn(p: Bill, t: string) {
  if (p.serviceCharge) return null;
  const m = t.match(
    /^Dine In\n([\s\S]{1,2000}?)\n(?:[a-z]{1,2},\n)?(?:[A-Z0-9]{1,2}:\d\d[AP]M )?Total Due (\d+\.\d\d)$/im,
  );
  if (!m) return null;
  const items: Bill["items"] = [];
  for (const row of m[1].split("\n")) {
    const v = row.match(/^(\d+) ([A-Za-z].*) (\d+\.\d\d)$/);
    if (!v || /tax|total|tender|paid|change/i.test(v[2])) return null;
    items.push({
      description: v[1] === "1" ? v[2] : v[1] + " " + v[2],
      amount: v[3],
    });
  }
  return reviewTable(p, items, Number(minor(m[2])));
}

// Reconstruct sloped two-column tills from the measured displacement
// between summary labels and prices. Require every anchor to agree,
// including cash change, before joining unpriced continuation lines.
function cashGeometry(p: Bill, lines: OpticalTextLine[]) {
  const y = (l: OpticalTextLine) => (l.box[1] + l.box[3]) / 2;
  const sorted = [...lines].sort((a, b) => y(a) - y(b));
  const labels = sorted.filter((l) =>
    /^(?:subtotal|tax|(?:to stay |take out )?total|cash|change)$/i.test(
      l.text.trim(),
    ),
  );
  if (
    labels.length !== 5 ||
    !/^subtotal tax (?:to stay |take out )?total cash change$/i.test(
      labels.map((l) => l.text.trim()).join(" "),
    )
  )
    return null;
  const prices = sorted.filter(
    (l) =>
      /^\$?\d+[.,][\dO]{2}$/.test(l.text) && l.box[0] > labels[0].box[0] + 0.18,
  );
  if (prices.length < 7) return null;
  const value = (l: OpticalTextLine) =>
    Number(minor(l.text.replace("$", "").replace(",", ".").replace(/O/g, "0")));
  const summary = prices.slice(-5),
    [net, tax, due, paid, change] = summary.map(value);
  if (
    !net ||
    !tax ||
    net + tax !== due ||
    paid - change !== due ||
    summary.some((l, i) => i !== 2 && l.text.includes("O"))
  )
    return null;
  const offsets = labels
    .map((l, i) => y(l) - y(summary[i]))
    .sort((a, b) => a - b);
  const delta = offsets[2],
    tol = Math.min(0.025, (y(labels[1]) - y(labels[0])) * 0.48);
  if (offsets.some((d) => Math.abs(d - delta) > tol)) return null;
  const goods = prices.slice(0, -5);
  if (
    goods.some(
      (l) =>
        l.text.includes("O") || Math.abs(l.box[0] - summary[0].box[0]) > 0.09,
    ) ||
    goods.reduce((s, l) => s + value(l), 0) !== net
  )
    return null;
  const names = sorted.filter(
    (l) =>
      l.box[0] < summary[0].box[0] - 0.15 &&
      y(l) >= y(goods[0]) + delta - tol &&
      y(l) < y(labels[0]) - tol &&
      /[a-z]/i.test(l.text),
  );
  const items: Bill["items"] = [];
  for (const name of names) {
    const matches = goods.filter(
      (l) => Math.abs(y(l) + delta - y(name)) <= tol,
    );
    if (matches.length === 1 && matches[0] === goods[items.length])
      items.push({ description: name.text, amount: money(value(matches[0])) });
    else if (
      !matches.length &&
      items.length &&
      name.box[0] > labels[0].box[0] + 0.01
    )
      items[items.length - 1].description += " " + name.text;
    else return null;
  }
  if (items.length !== goods.length) return null;
  return reviewTable(
    p,
    [...items, { description: "Tax", amount: money(tax) }],
    due,
  );
}
// Some providers report tax separately even when it is already included
// in each product, or repeat it as individual tax rows. Require the exact
// printed payable, cash less change, and every price before using that list.
export function inclusiveCashProof(
  p: Bill,
  t: string,
  visual: unknown,
): Bill | null {
  if (
    !visual ||
    typeof visual !== "object" ||
    p.currencyWarning ||
    p.invoiceSuggestion ||
    p.disputedSaleDate ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.items.some((i) => i.participantIds?.length) ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding
  )
    return null;
  const b = visual as Record<string, unknown>;
  if (
    !Array.isArray(b.line_items) ||
    !b.line_items.length ||
    b.line_items.length > 100 ||
    Number(b.tip) ||
    Number(b.discount) ||
    Number(b.service_charge) ||
    Number(b.rounding) ||
    (Array.isArray(b.split_allocations) && b.split_allocations.length)
  )
    return null;
  const cash = t.match(
    /^Total(?: RM Incl\. of GST)? (\d+\.\d\d)\n(?:Cash|Comptant) -?(\d+\.\d\d)\n(?:Change|Monnaie) (\d+\.\d\d)$/im,
  );
  const due = Number(minor(b.total)),
    tax = Number(minor(b.tax));
  if (
    !cash ||
    !tax ||
    due !== minor(cash[1]) ||
    due !== Number(minor(cash[2])) - Number(minor(cash[3])) ||
    !p.total ||
    minor(p.total) !== due
  )
    return null;
  const inclusive =
    p.currency === "MYR" &&
    /Total RM Incl\. of GST/i.test(cash[0]) &&
    ["RM", "MYR"].includes(String(b.currency));
  const separate =
    p.currency === "CAD" &&
    (!b.currency || b.currency === "CAD") &&
    /SOMME PARTIELLE/i.test(t) &&
    /TPS/i.test(t) &&
    /TVQ/i.test(t);
  if (!inclusive && !separate) return null;
  if (
    p.items.length &&
    p.items.reduce((s, i) => s + Number(minor(i.amount)), 0) +
      Number(minor(p.tax)) ===
      due
  )
    return null;
  const rows = t.slice(0, cash.index).split("\n");
  const items: Bill["items"] = [];
  let explicit = 0;
  for (const item of b.line_items) {
    if (!item || typeof item.description !== "string" || !minor(item.amount))
      return null;
    const name = item.description.trim(),
      amount = money(Number(minor(item.amount)));
    const taxRow = /\b(?:TPS|TVQ)\b/i.test(name);
    if (taxRow) explicit += Number(minor(amount));
    const at = rows.findIndex((row, i) => {
      const suffix = row
        .trim()
        .split(/\s+/)
        .filter((w) => !/^T$/i.test(w))
        .pop();
      if (
        !suffix ||
        !(
          suffix === amount ||
          (taxRow &&
            amount.startsWith("0.") &&
            [amount.slice(1), amount.slice(2)].includes(suffix))
        )
      )
        return false;
      return (i ? rows[i - 1] + " " : "")
        .concat(row)
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "")
        .includes(name.toLowerCase().replace(/[^a-z0-9]/g, ""));
    });
    if (!name || at < 0) return null;
    rows.splice(at, 1);
    items.push({ description: name, amount });
  }
  if (separate && (explicit !== tax || Number(minor(b.subtotal)) + tax !== due))
    return null;
  if (
    inclusive &&
    (explicit || !t.includes(money(due - tax) + " " + money(tax)))
  )
    return null;
  const name = typeof b.merchant_raw === "string" ? b.merchant_raw.trim() : "";
  const header = t
    .split("\n")
    .slice(0, 3)
    .join(" ")
    .toLowerCase()
    .replace(/\s+/g, " ");
  const merchantName =
    name && header.includes(name.toLowerCase()) ? name : p.merchantName;
  return reviewTable({ ...p, merchantName }, items, due);
}

// Only these readers independently establish both payment and item sums.
// Re-run their checks server-side before omitting the online image read.
export function tenderTable(p: Bill, t: string) {
  if (
    p.invoiceSuggestion ||
    p.disputedSaleDate ||
    p.currencyWarning ||
    p.discount ||
    p.tip ||
    p.rounding ||
    p.serviceCharge ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.items.some((i) => i.participantIds?.length) ||
    /^(?:void|refund|return|discount|coupon)\b/im.test(t)
  )
    return null;
  const payables = t
    .split("\n")
    .filter(
      (row) =>
        /^(?:grand total|total(?: due| paid)?|amount due|take-out total)\b/i.test(
          row,
        ) &&
        !/^total(?:-tax| tax| savings)\b/i.test(row) &&
        /\d+[.,]\d\d/.test(row),
    );
  if (payables.length > 1) return null;
  return (
    taxClassSale(p, t) ??
    takeOutSale(p, t) ??
    groceryExtensions(p, t) ??
    counterOptions(p, t)
  );
}

// Two identical summary values and an exact charged basket can survive
// damaged subtotal headings. Explicit kitchen instructions stay in the
// original text and are never charged. Do not infer amounts for other rows.
export function corroboratedSummary(p: Bill, t: string, other: string) {
  if (
    !t ||
    !other ||
    p.invoiceSuggestion ||
    p.disputedSaleDate ||
    p.currencyWarning ||
    p.discount ||
    p.tip ||
    p.rounding ||
    p.serviceCharge ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.items.some((i) => i.participantIds?.length) ||
    /^(?:void|refund|return|discount|coupon|unpaid)\b/im.test(t)
  )
    return p;
  if (
    p.total &&
    p.items.length &&
    p.items.reduce((s, i) => s + Number(minor(i.amount)), 0) +
      Number(minor(p.tax)) ===
      minor(p.total)
  )
    return p;
  const tax = twoTaxCash(p, other);
  if (
    tax?.total &&
    t.includes("TOTAL " + tax.total) &&
    t.includes("SOMME PARTIELLE " + tax.items[0].amount) &&
    t.includes("COMPTANT ") &&
    t.includes("MONNAIE ")
  )
    return tax;
  const m = t.match(
    /^Table: *\d+\n([\s\S]{1,3500}?)\nSUB TOTA[L.]*: *\$?(\d+\.\d\d)\nAMOUNT D[A-Z]{1,4}: *\$?\2$/im,
  );
  if (!m || !other.includes(m[2]) || !m[1].includes(">")) return p;
  const items: Bill["items"] = [];
  for (const row of m[1].split("\n")) {
    if (/^>[^\d.]+$/.test(row)) continue;
    const v = row.match(/^([a-z].+?) (\d+\.\d\d)$/i);
    if (!v || /tax|subtotal|paid|change|cash|discount/i.test(v[1])) return p;
    items.push({ description: v[1], amount: v[2] });
  }
  return reviewTable(p, items, Number(minor(m[2]))) ?? p;
}

// A clipped payable may retain only the cents. Recover the missing
// leading digits only when the item, subtotal, both printed tax rates,
// provincial tax cents and cash change all independently reconcile.
function twoTaxCash(p: Bill, t: string) {
  if (p.currency !== "CAD" || p.serviceCharge) return null;
  const m = t.match(
    /^VENTE\n1 ([^\n]+) \d{2,5}\n\d{8,14} (\d+\.\d\d)\nSOMME PARTIELLE \2\n\d+ ([\d.]+)% *TPS(?: (\d*\.\d\d))?\n\d+ ([\d.]+)% *TVQ (\d*\.?\d\d)\nTOTAL (\d*\.\d\d)\nCOMPTANT (\d+\.\d\d)\nMONNAIE (\d+\.\d\d)$/im,
  );
  if (!m) return null;
  const net = Number(minor(m[2])),
    due = Number(minor(m[8])) - Number(minor(m[9]));
  const first = Math.round((net * Number(m[3])) / 100),
    second = due - net - first;
  const printed = Number(m[6].replace(".", ""));
  if (
    !first ||
    !second ||
    printed !== second ||
    !money(due).endsWith(m[7]) ||
    (m[4] && Math.round(Number(m[4]) * 100) !== first)
  )
    return null;
  if (
    ![net, net + first].some(
      (base) => Math.round((base * Number(m[5])) / 100) === second,
    )
  )
    return null;
  const header = t.split("\n").slice(0, 5).join("\n");
  const branch = header.match(/^([A-Z][A-Z &'-]+) \d{2,6} ([A-Z]+)$/m);
  const merchantName =
    branch && header.includes(branch[2] + " QC") ? branch[1] : p.merchantName;
  return reviewTable(
    { ...p, merchantName },
    [
      { description: m[1], amount: m[2] },
      { description: m[3] + "% TPS", amount: money(first) },
      { description: m[5] + "% TVQ", amount: money(second) },
    ],
    due,
  );
}

// On sloping receipts the right column can land one row below the
// description. Read the columns independently. Use the printed tax rate,
// subtotal, payable, tender and change as separate checks.
export function shiftedTender(p: Bill, lines: OpticalTextLine[]) {
  if (
    p.currencyWarning ||
    p.disputedSaleDate ||
    p.invoiceSuggestion ||
    p.discount ||
    p.tip ||
    p.rounding ||
    p.serviceCharge ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.items.some((i) => i.participantIds?.length)
  )
    return null;
  const y = (l: OpticalTextLine) => (l.box[1] + l.box[3]) / 2;
  const ordered = [...lines].sort((a, b) => y(a) - y(b));
  if (
    ordered.some((l) =>
      /^(refund|void|return|discount|coupon|unpaid)\b/i.test(l.text),
    )
  )
    return null;
  const tax = ordered.find((l) => /^tax +\d+(?:[.,]\d+)?%$/i.test(l.text));
  const cash = ordered.find((l) => /^cash tender$/i.test(l.text));
  const change = ordered.find((l) => /^change$/i.test(l.text));
  if (
    !tax ||
    !cash ||
    !change ||
    y(tax) >= y(cash) ||
    y(cash) >= y(change) ||
    !ordered.some(
      (l) => /^a[mn]ount due$/i.test(l.text) && y(l) > y(tax) && y(l) < y(cash),
    )
  )
    return null;
  const value = (l: OpticalTextLine) =>
    /^\$?\d*[.,] *\d\d$/.test(l.text)
      ? Math.round(Number(l.text.replace(/[$ ]/g, "").replace(",", ".")) * 100)
      : null;
  const right = ordered.filter(
    (l) => l.box[0] > tax.box[0] + 0.2 && value(l) !== null,
  );
  if (right.length < 6 || right.length > 100) return null;
  const [sub, fee, due, paid, back] = right.slice(-5).map((l) => value(l)!);
  if (
    !sub ||
    !fee ||
    sub + fee !== due ||
    paid - back !== due ||
    Math.round(
      (sub * parseFloat(tax.text.replace(/^tax +/i, "").replace(",", "."))) /
        100,
    ) !== fee
  )
    return null;
  const prices = right.slice(0, -5);
  if (prices.reduce((s, l) => s + value(l)!, 0) !== sub) return null;
  const delta = y(right[right.length - 2]) - y(cash);
  const tolerance = (y(change) - y(cash)) * 0.45;
  if (
    tolerance <= 0 ||
    Math.abs(y(right[right.length - 1]) - y(change) - delta) > tolerance ||
    Math.abs(y(right[right.length - 4]) - y(tax) - delta) > tolerance
  )
    return null;
  const used = new Set<OpticalTextLine>();
  const items: Bill["items"] = [];
  for (const amount of prices) {
    const names = ordered.filter(
      (l) =>
        l.box[0] < amount.box[0] - 0.1 &&
        Math.abs(y(l) + delta - y(amount)) <= tolerance &&
        /[a-z]/i.test(l.text),
    );
    if (
      names.length !== 1 ||
      used.has(names[0]) ||
      /tax|total|tender|change|refund|void|discount/i.test(names[0].text)
    )
      return null;
    used.add(names[0]);
    items.push({ description: names[0].text, amount: money(value(amount)!) });
  }
  return reviewTable(
    p,
    [...items, { description: "Tax", amount: money(fee) }],
    due,
  );
}
export function sameTenderAcrossViews(
  p: Bill,
  primary: OpticalTextLine[],
  detail: OpticalTextLine[],
) {
  const table = shiftedTender(p, primary);
  if (
    !table ||
    !p.billDate ||
    !p.merchantName ||
    !p.total ||
    table.total !== p.total ||
    table.items.length !== p.items.length
  )
    return false;
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const labels = new Set(detail.map((l) => key(l.text)));
  const prices = detail.map((l) => l.text.replace(/^\$/, "").replace(",", "."));
  if (
    !labels.has(key(p.merchantName)) ||
    prices.filter((v) => v === p.total).length < 2
  )
    return false;
  return p.items.every((item, i) => {
    const pos = prices.indexOf(item.amount ?? "");
    if (pos < 0 || item.amount !== table.items[i].amount) return false;
    prices.splice(pos, 1);
    if (i === p.items.length - 1) return item.description === "Tax";
    const raw = table.items[i].description;
    return (
      labels.has(key(item.description)) &&
      key(raw.replace("\\", "l")) === key(item.description) &&
      !item.description.includes("\\")
    );
  });
}
