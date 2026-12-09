import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { minor, money, key } from "./receipt-balanced-columns";

function eligible(p: Bill, t: string) {
  return (
    !p.disputedSaleDate &&
    !p.localizedTotalNeedsReview &&
    !p.reviewOnlyItems?.length &&
    !p.discountParts?.length &&
    !p.invoiceSuggestion &&
    !p.currencyWarning &&
    p.currency !== "MIXED" &&
    !p.tip &&
    !p.discount &&
    !p.rounding &&
    !p.serviceCharge &&
    !/\b(?:refund|void|cashback|deposit|coupon|discount|service charge|credit note)\b/i.test(
      t,
    )
  );
}
function reviewed(p: Bill, items: Bill["items"], pay: number): Bill | null {
  if (
    p.currencyMentions.some((c) => c !== p.currency) ||
    !pay ||
    !items.length ||
    items.some((i) =>
      /^(?:payment|cash|change|tender|total|subtotal|visa|mastercard|gcash)(?:$|[ _:-])/i.test(
        i.description.trim(),
      ),
    ) ||
    items.some((i) => !minor(i.amount)) ||
    (p.total && minor(p.total) !== pay) ||
    items.reduce((s, i) => s + (minor(i.amount) ?? 0), 0) !== pay
  )
    return null;
  return {
    ...p,
    total: money(pay),
    subtotal: money(pay),
    tax: null,
    items,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, p.confidence),
  };
}

// A sloped receipt can place the rightmost price one OCR line before
// its product. Read each ordered column separately, preserving duplicate
// purchases. Reject gaps, extra prices and disagreement with cash/change.
function stock(p: Bill, t: string) {
  if (!eligible(p, t)) return null;
  const footer = t.match(
    /^TOTAL ([£$€])(\d+\.\d\d)\nCASH \1(\d+\.\d\d)\nCHANGE DUE \1(\d+\.\d\d)\n(?:No\. )?ITEMS SOLD (\d+)$/im,
  );
  if (!footer || !footer.index) return null;
  const [, symbol, gross, paid, back, count] = footer;
  const pay = minor(gross),
    cash = minor(paid),
    change = minor(back),
    n = Number(count);
  if (
    !pay ||
    !cash ||
    change == null ||
    cash - change !== pay ||
    n < 2 ||
    n > 150 ||
    (symbol === "£" && p.currency !== "GBP") ||
    (symbol === "€" && p.currency !== "EUR")
  )
    return null;
  const names: string[] = [],
    codes: string[] = [],
    prices: string[] = [];
  const rows = t.slice(0, footer.index).trim().split("\n");
  let missing = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    let s = rows[i].trim();
    if (!s || /^[!*]+$/.test(s)) continue;
    if (names.length === n && codes.length === n && prices.length === n) {
      if (/\b\d{10,14}\b|[£$€]\d+\.\d\d/.test(s)) return null;
      break;
    }
    const v = s.match(/(?:^|\s)([£$€])(\d+\.\d\d)([A-Z]|0)$/);
    if (v) {
      if (v[1] !== symbol || !minor(v[2])) return null;
      // A terminal zero may be an OCR-damaged tax code. Only accept
      // this reading with other explicit tax codes and exact arithmetic.
      if (v[3] === "0") missing++;
      prices.unshift(v[2]);
      s = s.slice(0, v.index).trim();
    }
    const code = s.match(/(?:^|\s)(\d{10,14})$/);
    if (code) {
      codes.unshift(code[1]);
      s = s.slice(0, code.index).trim();
    }
    if (s) {
      if (
        !/\p{L}/u.test(s) ||
        s.length > 65 ||
        /[£$€]|\b(?:cash|change|tax|total|tender|payment|visa|balance)\b/i.test(
          s,
        )
      )
        return null;
      names.unshift(s);
    }
    if (
      Math.max(names.length, codes.length, prices.length) -
        Math.min(names.length, codes.length, prices.length) >
      1
    )
      return null;
  }
  if (missing === n || [names, codes, prices].some((a) => a.length !== n))
    return null;
  const bill = reviewed(
    p,
    names.map((description, i) => ({ description, amount: prices[i] })),
    pay,
  );
  return bill ? { bill, codes } : null;
}
export function countedStock(p: Bill, t: string) {
  return stock(p, t)?.bill ?? null;
}
export function pairedStockSale(p: Bill, t: string, u: string) {
  if (!u || t === u || !p.billDate || !p.merchantName) return null;
  const merchant = key(p.merchantName);
  if (
    !merchant ||
    ![t, u].every((s) =>
      s
        .split("\n")
        .slice(0, 9)
        .some((l) => key(l) === merchant),
    )
  )
    return null;
  const a = stock(p, t),
    b = stock(p, u);
  if (
    !a ||
    !b ||
    a.codes.length !== b.codes.length ||
    !a.codes.every(
      (c, i) =>
        c === b.codes[i] &&
        a.bill.items[i].amount === b.bill.items[i].amount &&
        key(a.bill.items[i].description) === key(b.bill.items[i].description),
    )
  )
    return null;
  return a.bill;
}

// In a food court the stall and venue often share a header. Keep both
// printed names. Included GST is already part of the gross payment.
export function inclusiveStall(p: Bill, t: string): Bill | null {
  if (!eligible(p, t) || !/\bStall \d+/i.test(t)) return null;
  const header = t.trim().split("\n");
  const end = t
    .replace(/^(\d+) (\d+\.\d\d)\nTOTAL\n\2$/im, "$1 TOTAL $2\n$2")
    .match(
      /^(\d+)\s+TOTAL\s+(\d+\.\d\d)\n(\d+\.\d\d)\nCASH\n(\d+\.\d\d)\nIncl[.,] GST (\d{1,2})[%3]\n0\.00\nCHANGE$/im,
    );
  if (!end || !end.index || end[2] !== end[3]) return null;
  const pay = minor(end[2]),
    gst = minor(end[4]),
    rate = Number(end[5]);
  if (
    !pay ||
    !gst ||
    !rate ||
    rate > 30 ||
    Math.abs(Math.round((pay * rate) / (100 + rate)) - gst) > 1
  )
    return null;
  const block = t
    .slice(0, end.index)
    .split(/^[QO]ty Descriptions\s+Amount\s*$/im);
  if (block.length !== 2) return null;
  const items: Bill["items"] = [];
  let qty = 0;
  for (const row of block[1].trim().split("\n")) {
    const m = row.match(/^(?:(\d{1,2}) )?(.+?) (\d+\.\d\d)$/);
    if (
      !m ||
      !minor(m[3]) ||
      !/\p{L}/u.test(m[2]) ||
      /\b(?:total|tax|cash|payment|change|gst)\b/i.test(m[2])
    )
      return null;
    const count = Number(m[1] ?? 1);
    if (!count) return null;
    qty += count;
    items.push({ description: m[2], quantity: count, amount: m[3] });
  }
  if (qty !== Number(end[1])) return null;
  const venue = header[0],
    stall = header[1];
  const merchantName =
    header[2]?.startsWith(venue + " @ ") && stall.length < 50
      ? venue + " " + stall.replace(/^(.+) \1$/i, "$1")
      : p.merchantName;
  return reviewed({ ...p, merchantName }, items, pay);
}

// Item tax and tender can sit on separate lines. Repeated seat summaries
// represent the same tax and total, never two additional purchases.
function taxRecap(p: Bill, t: string): Bill | null {
  if (!eligible(p, t)) return null;
  const single = t.match(
    /^([^\n]{2,70}) (\d+\.\d\d)T\n\d{8,14}\nSubtotal\s+\$(\d+\.\d\d)\nItem Tax\s+\$?(\d+\.\d\d)\nTotal\s+\$(\d+\.\d\d)\nNumber of Item[^\n]{0,8} Sold: 1\nNumber of Ite[^\n]{0,9} Returned: 0\n(?:Visa|Mastercard|Cash|Amex) \$(\d+\.\d\d)$/im,
  );
  if (single) {
    const [, description, price, net, tax, pay, tender] = single;
    if (
      net !== price ||
      pay !== tender ||
      !minor(tax) ||
      !minor(price) ||
      !/\p{L}/u.test(description) ||
      /\b(?:cash|total|change|payment)\b/i.test(description)
    )
      return null;
    return reviewed(
      p,
      [
        { description, amount: price },
        { description: "Item Tax", amount: tax },
      ],
      minor(pay) ?? 0,
    );
  }
  const seat = t.match(
    /^\*+\s*SEAT # \d+ \*+\n([\s\S]{1,1400}?)\n(TAX\d+ AMT) \$(\d+\.\d\d)\nTOTAL \$(\d+\.\d\d)\n\*+ ALL \*+\nSUBTOTAL \$(\d+\.\d\d)\n\2 \$(\3)\nTOTAL \$(\4)$/im,
  );
  if (!seat || t.match(/SEAT #/gi)?.length !== 1) return null;
  const items: Bill["items"] = [];
  for (const line of seat[1].split("\n")) {
    const m = line.match(/^(.+?) \$(\d+\.\d\d)$/);
    if (
      !m ||
      !minor(m[2]) ||
      /\b(?:total|tax|payment|cash|change|tender)\b/i.test(m[1])
    )
      return null;
    items.push({ description: m[1], amount: m[2] });
  }
  if (
    items.reduce((s, i) => s + Number(minor(i.amount)), 0) !== minor(seat[5]) ||
    !minor(seat[3])
  )
    return null;
  return reviewed(
    p,
    [...items, { description: seat[2], amount: seat[3] }],
    minor(seat[4]) ?? 0,
  );
}

function localDate(p: Bill, y: number, m: number, d: number) {
  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d ||
    date.valueOf() > Date.now() + 86400000
  )
    return null;
  const iso = date.toISOString();
  return p.billDate && !p.billDate.startsWith(iso.slice(0, 10)) ? null : iso;
}
const euros = (s: string) => minor(s.replace(",", "."));
function frenchDining(p: Bill, t: string): Bill | null {
  if (!eligible(p, t) || p.currencyMentions.some((c) => c !== "EUR"))
    return null;
  const fr = t.match(/^Date\s*:\s*(\d\d)\/(\d\d)\/(20\d\d)-?\s+\d\d:\d\d$/im);
  const be = t.match(
    /^(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche) (\d{1,2}) ([a-zéûôè]+) (20\d\d) \d\d:\d\d$/im,
  );
  if (!!fr === !!be) return null;
  let date: string | null = null,
    block: string | undefined,
    pay: number | null = null;
  if (fr) {
    if (!/\bTTC EUR\b/i.test(t) || !/\bTVA\b/i.test(t)) return null;
    date = localDate(p, +fr[3], +fr[2], +fr[1]);
    const m = t.match(
      /^[^\n]*Désignation Px Unit Total TTC\n([\s\S]{1,2500}?)\n[^\n]*TTC EUR (\d+,\d\d)$/im,
    );
    if (!m) return null;
    block = m[1];
    pay = euros(m[2]);
  } else if (be) {
    if (!/1000 Bruxel\s*les/i.test(t) || !/\bHTVA TAXE TVAC\b/i.test(t))
      return null;
    const months =
      "janvier février mars avril mai juin juillet août septembre octobre novembre décembre".split(
        " ",
      );
    date = localDate(
      p,
      +be[4],
      months.indexOf(be[3].toLowerCase()) + 1,
      +be[2],
    );
    if (
      !date ||
      new Date(date).getUTCDay() !==
        "dimanche lundi mardi mercredi jeudi vendredi samedi"
          .split(" ")
          .indexOf(be[1].toLowerCase())
    )
      return null;
    const m = t.match(
      /^(?:TABLE \d+ )?Couvert\s*\(s\)\s*\d+\n([\s\S]{1,2500}?)\nTOTAL (\d+[.,]\d\d)$/im,
    );
    const vat = t.match(/^TOTAL (\d+[.,]\d\d) (\d+[.,]\d\d) (\d+[.,]\d\d)$/im);
    if (!m || !vat) return null;
    block = m[1];
    pay = euros(m[2]);
    if (
      euros(vat[3]) !== pay ||
      Number(euros(vat[1])) + Number(euros(vat[2])) !== pay
    )
      return null;
  }
  if (!date || !block || !pay) return null;
  const items: Bill["items"] = [];
  for (const row of block.split("\n")) {
    const m = row
      .replace(/^(1)(\d{1,3},\d+ CL )/i, "$1 $2")
      .match(/^(\d{1,2}) (.+?) (?:(\d+[.,]\d\d) )?(\d+[.,]\d\d)$/);
    if (
      !m ||
      !+m[1] ||
      !/\p{L}/u.test(m[2]) ||
      /\b(?:total|tva|service|remise|acompte)\b/i.test(m[2])
    )
      return null;
    const v = euros(m[4]),
      q = +m[1];
    if (
      !v ||
      ((q > 1 || fr || m[3]) && (!m[3] || Number(euros(m[3])) * q !== v))
    )
      return null;
    items.push({
      description: (q > 1 ? q + " " : "") + m[2],
      amount: money(v),
      quantity: q,
      unitPrice: money(v / q),
    });
  }
  const heading = t.trim().split("\n")[0];
  if (!/^[\p{L}\d .&'-]{3,55}$/u.test(heading) || !/\p{L}/u.test(heading))
    return null;
  return reviewed(
    {
      ...p,
      billDate: date,
      merchantName: heading,
      currency: "EUR",
      currencySource: "receipt_location",
    },
    items,
    pay,
  );
}
export function countedSale(p: Bill, t: string) {
  return (
    percentageMenu(p, t) ??
    canadianDining(p, t) ??
    singleCounter(p, t) ??
    (!/^Tax Invoice$/im.test(t) ? exclusiveGst(p, t) : null) ??
    provincialTax(p, t) ??
    coveredDinner(p, t) ??
    shoeSale(p, t) ??
    closedCard(p, t) ??
    countedStock(p, t) ??
    inclusiveStall(p, t) ??
    taxRecap(p, t) ??
    frenchDining(p, t)
  );
}

// A retail size between the product and extension is not another price.
// Exclude the exchange policy below change from the sale itself.
function shoeSale(p: Bill, t: string, allowTenderReview=false) {
  const m = t.match(
    /^SKU Descrip\w* SP Siz\w* W\w* [Q@]ty Amount\n([^\n]+) (\d{1,2}(?:\.5)?) (\d+\.\d\d)\nTax (\d+\.\d\d)\nTotal \$\s*(\d+\.\d\d)\nAmount Paid (\d+\.\d\d)\nChange \$\s*(\d+\.\d\d)$/im,
  );
  if (
    !m ||
    !eligible(p, withoutExchangePolicy(t)) ||
    !/^Trans Type: \d+ Sale$/im.test(t)
  )
    return null;
  const pay = minor(m[5]),
    cash = minor(m[6]),
    change = minor(m[7]);
  if (
    !pay ||
    !cash ||
    change == null ||
    (cash - change !== pay && (!allowTenderReview || Math.abs(cash-change-pay)>9)) ||
    !minor(m[3]) ||
    !minor(m[4])
  )
    return null;
  return reviewed(
    p,
    [
      { description: m[1], amount: m[3] },
      { description: "Tax", amount: m[4] },
    ],
    pay,
  );
}
function closedCard(p: Bill, t: string) {
  if (!eligible(p, t)) return null;
  const m = t.match(
    /^Subtotal: \$(\d+\.\d\d)\n\$(\d+\.\d\d)\nTax:\n\$(\d+\.\d\d)\nTota[l1]:\n\$0\.00\nChange Due\n(.{4,50}) CREDIT CARD \$(\d+\.\d\d)\nCheck Closed$/im,
  );
  if (!m || m[3] !== m[5] || !minor(m[2])) return null;
  const name = key(m[4]);
  if (
    name.length < 7 ||
    !t
      .slice(0, m.index)
      .split("\n")
      .some((l) => {
        const k = key(l);
        return (
          k.length === name.length &&
          [...k].filter((c, i) => name[i] !== c).length <= 1
        );
      })
  )
    return null;
  const block = t
    .slice(0, m.index)
    .match(/^CHK \d+\n[^\n]*\d:\d\d [AP]M\n([\s\S]+)$/im);
  if (!block) return null;
  const items: Bill["items"] = [];
  for (const l of block[1].trim().split("\n")) {
    const row = l.match(/^1 (.+) (\d+\.\d\d)$/);
    if (!row || !minor(row[2])) return null;
    items.push({ description: row[1], amount: row[2] });
  }
  if (items.reduce((s, i) => s + Number(minor(i.amount)), 0) !== minor(m[1]))
    return null;
  return reviewed(
    { ...p, merchantName: m[4] },
    [...items, { description: "Tax", amount: m[2] }],
    minor(m[3]) ?? 0,
  );
}
function sameLabel(a: string, b: string) {
  const x = key(a),
    y = key(b);
  return (
    x === y ||
    (x.length >= 7 &&
      x.length === y.length &&
      x.replace(/\D/g, "") === y.replace(/\D/g, "") &&
      [...x].filter((c, i) => c !== y[i]).length === 1)
  );
}
export function pairedCountedSale(p: Bill, t: string, u: string) {
  if (!u || u === t) return null;
  const sized = corroboratedSizeSale(p, t, u);
  if (sized) return sized;
  if (!eligible(p, t) || !eligible(p, u)) return null;
  const stockSale = pairedStockSale(p, t, u);
  if (stockSale || stock(p, t) || stock(p, u)) return stockSale;
  const a = countedSale(p, t);
  if (!a?.merchantName || !a.billDate || !a.total) return null;
  const b = countedSale(p, u);

  if (
    b &&
    b.total === a.total &&
    b.currency === a.currency &&
    b.billDate === a.billDate &&
    b.items.length === a.items.length &&
    a.items.every(
      (i, j) =>
        i.amount === b.items[j].amount &&
        sameLabel(i.description, b.items[j].description),
    ) &&
    key(a.merchantName).replace(/0/g, "o") ===
      key(b.merchantName ?? "").replace(/0/g, "o") &&
    [t, u].every((s) =>
      key(s.slice(0, 220))
        .replace(/0/g, "o")
        .includes(key(a.merchantName!).replace(/0/g, "o")),
    )
  )
    return a;

  return null;
}

// Preserve the printed GST instead of charging it twice or discarding it.
// The exclusive and inclusive breakdowns must agree with every extension.
function exclusiveGst(p: Bill, t: string) {
  if (
    !eligible(p, t) ||
    !/\bKuala Lumpur\b/i.test(t) ||
    !/GST Reg\. No/i.test(t) ||
    p.currencyMentions.some((c) => c !== "MYR")
  )
    return null;
  const stamp = t.match(/^Date\s*:\s*(\d\d)-(\d\d)-(20\d\d) \d\d:\d\d/m);
  const m = t.match(
    /^Description [QO]ty U\.price Total TAX\n([\s\S]{1,2200}?)\nTotal \(Excluding GST\): (\d+\.\d\d)\nGST Payab\s*le: (\d+\.\d\d)\nTotal \(Inclusive of GST\): (\d+\.\d\d)$/im,
  );
  if (!stamp || !m) return null;
  const date = localDate(p, +stamp[3], +stamp[2], +stamp[1]),
    net = minor(m[2]),
    tax = minor(m[3]),
    pay = minor(m[4]);
  if (!date || !net || !tax || net + tax !== pay) return null;
  const rows = m[1].split("\n"),
    items: Bill["items"] = [];
  if (rows.length % 2) return null;
  for (let i = 0; i < rows.length; i += 2) {
    const v = rows[i + 1].match(
      /^(\d+) *[x×] (\d+\.\d\d) (\d+\.\d\d) [A-Z]{1,3}$/i,
    );
    if (
      !v ||
      !minor(v[3]) ||
      +v[1] * Number(minor(v[2])) !== minor(v[3]) ||
      !/\p{L}/u.test(rows[i])
    )
      return null;
    items.push({
      description: rows[i],
      quantity: +v[1],
      unitPrice: v[2],
      amount: v[3],
    });
  }
  const lines = t.trim().split("\n"),
    heading = lines[0];
  if (!key(heading) || !lines.slice(1, 5).some((s) => key(s) === key(heading)))
    return null;
  return reviewed(
    {
      ...p,
      merchantName: heading,
      currency: "MYR",
      currencySource: "receipt_location",
      billDate: date,
    },
    [...items, { description: "GST Payable", amount: m[3] }],
    pay,
  );
}
function provincialTax(p: Bill, t: string) {
  if (
    !eligible(p, t) ||
    !/\bCanada\b/i.test(t) ||
    p.currencyMentions.some((c) => c !== "CAD")
  )
    return null;
  const m = t.match(
    /^(\d{4}-\d\d-\d\d) \d\d:\d\d[^\n]*\n([\s\S]{1,2000}?)\nSUB-TOTAL\s+\$(\d+\.\d\d)\n(TPS \([A-Z0-9]+\)) \$(\d+\.\d\d)\n(TVQ \([A-Z0-9]+\)) \$(\d+\.\d\d)\nTOTAL \$(\d+\.\d\d)$/im,
  );
  if (!m) return null;
  const date = localDate(
      p,
      +m[1].slice(0, 4),
      +m[1].slice(5, 7),
      +m[1].slice(8),
    ),
    net = minor(m[3]),
    a = minor(m[5]),
    b = minor(m[7]),
    pay = minor(m[8]);
  if (!date || !net || !a || !b || net + a + b !== pay) return null;
  const items: Bill["items"] = [];
  for (const row of m[2].replace(/\n(?=\$)/g, " ").split("\n")) {
    const v = row.match(/^(\d+\.\s*\p{L}.+) \$(\d+\.\d\d)$/u);
    if (!v || !minor(v[2])) return null;
    items.push({ description: v[1], amount: v[2] });
  }
  const head = t.trim().split("\n")[0];
  return reviewed(
    {
      ...p,
      merchantName: head,
      currency: "CAD",
      currencySource: "receipt_location",
      billDate: date,
    },
    [
      ...items,
      { description: m[4], amount: m[5] },
      { description: m[6], amount: m[7] },
    ],
    pay,
  );
}
function coveredDinner(p: Bill, t: string) {
  if (
    !eligible(p, t) ||
    !/\bLondon\b/i.test(t) ||
    !t.includes("Inclusive of VAT") ||
    p.currencyMentions.some((c) => c !== "GBP")
  )
    return null;
  const stamp = t.match(/\d\d?:\d\d[ap]m (\d\d)\/(\d\d)\/(\d\d) Covers:/i);
  const block = t.match(
    /^Table No\s*:[^\n]+\n([\s\S]{1,2000}?)\n£(\d+\.\d\d)\nAmount Due\n£(\d+\.\d\d)\nVAT Included$/im,
  );
  if (!stamp || !block) return null;
  const date = localDate(p, 2000 + Number(stamp[3]), +stamp[2], +stamp[1]),
    pay = minor(block[2]);
  if (!date || !pay || !minor(block[3]) || Number(minor(block[3])) >= pay)
    return null;
  const values = Array.from(block[1].matchAll(/£(\d+\.\d\d)/g), (m) => m[1]);
  const names = block[1]
    .replace(/£\d+\.\d\d/g, "")
    .trim()
    .split(/\n(?=\d+ \p{L})/u)
    .map((s) => s.replace(/\s+/g, " ").trim());
  if (
    names.length !== values.length ||
    names.some((s) => !/^\d+ \p{L}/u.test(s))
  )
    return null;
  const head = t.trim().split("\n")[0];
  if (
    !t
      .split("\n")
      .slice(1, 4)
      .some((s) => key(s) === key(head))
  )
    return null;
  return reviewed(
    {
      ...p,
      merchantName: head,
      billDate: date,
      currency: "GBP",
      currencySource: "receipt_location",
    },
    names.map((description, i) => ({ description, amount: values[i] })),
    pay,
  );
}

// Separate promotional copy and register IDs from the actual store.
// Only retain an unpriced modifier when the single priced row accounts
// for the entire subtotal and the card charge independently agrees.
function singleCounter(p: Bill, t: string) {
  if (!eligible(p, t) || !p.billDate) return null;
  const store = t.match(/^(.{2,50} Restaurant) #\d+$/im);
  const order = t.match(
    /^1 ([^\n]{2,60}) (\d+\.\d\d)\n(1 [^\d\n]{2,40})\nSubtotal (\d+\.\d\d)\nTax (\d+\.\d\d)\nTake-Out Total (\d+\.\d\d)\nCash\s*less \6$/im,
  );
  if (
    store &&
    order &&
    order[2] === order[4] &&
    t.split("\n").some((s) => key(s) === key(store[1])) &&
    t.split("\n").includes("TRANSACTION AMOUNT " + order[6])
  ) {
    return reviewed(
      { ...p, merchantName: store[1].replace(/\s+'/g, "'") },
      [
        { description: "1 " + order[1] + " " + order[3], amount: order[2] },
        { description: "Tax", amount: order[5] },
      ],
      minor(order[6]) ?? 0,
    );
  }
  const header = t.match(
    /^SALE RECEIPT\nStore #\d+ [^\n]+\n([\p{L} &' .-]{3,55})\n\d+ /imu,
  );
  const item = t.match(
    /^[- ]+ITEM [- ]+[0Q]TY PRICE MEMO PLU\n(.{2,60}?) 1 T[D0]?\$ *(\d+\.\d\d)[^\n]*\nSUBTOTAL *\$ *(\d+\.\d\d)\nSales T[xX] \$ *(\d+\.\d\d)\nTAKE-OUT \*+TOTAL \$ *(\d+\.\d\d)\nCash AMT TEND \$ *(\d+[.,]\d\d)\nCHANGE DUE[S$]? *(\d+\.\d\d)$/im,
  );
  if (
    !header ||
    !item ||
    item[2] !== item[3] ||
    !Number.isSafeInteger(minor(item[7])) ||
    Number(euros(item[6])) - Number(minor(item[7])) !== minor(item[5])
  )
    return null;
  return reviewed(
    { ...p, merchantName: header[1] },
    [
      { description: item[1], amount: item[2] },
      { description: "Sales Tax", amount: item[4] },
    ],
    minor(item[5]) ?? 0,
  );
}

// Some narrow tables put each price above its description. Anchor both
// columns to the subtotal, then verify service, GST and tender separately.
function percentageMenu(p: Bill, t: string) {
  if (
    !eligible(p, t) ||
    p.currency !== "SGD" ||
    !/^.*Singapore \d{6}$/im.test(t)
  )
    return null;
  const m = t.match(
    /^Cashier:[^\n]*\n([\s\S]{1,1800}?)\n(\d+\.\d\d)\nSub-Total\n(\d+\.\d\d)\n(\d{1,2})% Svc Charge\n(\d{1,2})% GST (\d+\.\d\d)\n(\d+\.\d\d)\n(?:\d\d:\d\d )?TOTAL\n\7\n(?:VISA|Master|Cash)/im,
  );
  if (!m) return null;
  const net = minor(m[2]),
    fee = minor(m[3]),
    tax = minor(m[6]),
    pay = minor(m[7]);
  if (
    !net ||
    !fee ||
    !tax ||
    !pay ||
    Math.round((net * Number(m[4])) / 100) !== fee ||
    Math.round(((net + fee) * Number(m[5])) / 100) !== tax ||
    net + fee + tax !== pay
  )
    return null;
  const rows = m[1].split("\n");
  let price = rows.shift();
  const items: Bill["items"] = [];
  for (const line of rows) {
    const row = line.match(/^(\d{1,2}) (.+?)(?: (\d+\.\d\d))?$/);
    if (
      !row ||
      !Number(row[1]) ||
      !price ||
      !minor(price) ||
      !/\p{L}/u.test(row[2]) ||
      /\b(?:total|tax|cash|change|payment)\b/i.test(row[2])
    )
      return null;
    items.push({
      description: row[2],
      quantity: Number(row[1]),
      amount: price,
    });
    price = row[3];
  }
  if (price || !items.length) return null;
  const merchantName = t.trim().split("\n")[0];
  if (
    !/^[\p{L} &'-]{3,48}$/u.test(merchantName) ||
    !key(t.slice(m.index! + m[0].length)).includes(key(merchantName))
  )
    return null;
  return reviewed(
    { ...p, merchantName },
    [
      ...items,
      { description: m[4] + "% Svc Charge", amount: m[3] },
      { description: m[5] + "% GST", amount: m[6] },
    ],
    pay,
  );
}

// A Canadian postal code plus a GST registration and a matching tax
// calculation disambiguate dollar amounts when the app defaults to USD.
function canadianDining(p: Bill, t: string) {
  if (
    !eligible(p, t) ||
    !/\b(?:AB|BC|ON|QC|MB|SK|NS|NB|NL|PE|NT|NU|YT) [A-Z]\d[A-Z] \d[A-Z]\d\b/i.test(
      t,
    ) ||
    !/^\d{9}RT[O0]\d{3}$/im.test(t)
  )
    return null;
  const m = t.match(
    /^Guests: *\d+\n([\s\S]{1,1800}?)\nSub Total:\s+(\d+\.\d\d)\n([\p{L} ]*GST) (\d+\.\d\d)\nTotal Due: (\d+\.\d\d)$/imu,
  );
  if (!m) return null;
  const net = minor(m[2]),
    tax = minor(m[4]),
    pay = minor(m[5]);
  if (
    !net ||
    !tax ||
    !pay ||
    Math.round(net * 0.05) !== tax ||
    net + tax !== pay
  )
    return null;
  const items: Bill["items"] = [];
  const rows = m[1].replace(/\n(?=\d+\.\d\d$)/gm, " ").split("\n");
  for (const row of rows) {
    const v = row.match(/^(\d+) (.+) (\d+\.\d\d)$/);
    if (!v || !+v[1] || !minor(v[3]) || !/\p{L}/u.test(v[2])) return null;
    items.push({ description: v[2], amount: v[3], quantity: +v[1] });
  }
  const heading = t.trim().split("\n")[0];
  if (!/^[\p{L} &'’-]{3,65}$/u.test(heading)) return null;
  return reviewed(
    {
      ...p,
      merchantName: heading,
      currency: "CAD",
      currencySource: "receipt_location",
    },
    [...items, { description: m[3], amount: m[4] }],
    pay,
  );
}

// A later cleanup pass can mistake an address or slogan for the store,
// or flatten modifiers and printed charges. Restore a complete table only
// when the visual read independently agrees on the amount and merchant.
// Never let this promote an uncertain scan to an automatic split.
export function retainCountedEvidence(
  p: Bill,
  server: string,
  phone: string,
  v: Record<string, unknown>,
) {
  const name = typeof v.merchant_raw === "string" ? v.merchant_raw.trim() : "";
  if (
    !key(name) ||
    !/\p{L}/u.test(name) ||
    name.length > 75 ||
    !minor(v.total) ||
    !Array.isArray(v.line_items) ||
    p.disputedSaleDate ||
    !eligible(p, server) ||
    !eligible(p, phone)
  )
    return p;
  const printed = (s: string) =>
    s.split("\n").some((l) => key(l.replace(/\s+#\d+$/, "")) === key(name));
  if (!printed(server) && !printed(phone)) return p;
  const base = { ...p, merchantName: name };
  for (const text of [server, phone]) {
    const a = countedSale(base, text);
    if (
      !a ||
      minor(a.total) !== minor(v.total) ||
      (v.currency && v.currency !== a.currency) ||
      !a.billDate ||
      String(v.transaction_date) !== a.billDate.slice(0, 10)
    )
      continue;
    const lines = v.line_items.filter(
      (x): x is { amount: number; description: unknown } =>
        !!x && typeof x === "object" && !!minor(x.amount),
    );
    if (
      !lines.length ||
      lines.length > a.items.length ||
      !lines.every(
        (x, i) =>
          minor(x.amount) === minor(a.items[i].amount) &&
          typeof x.description === "string" &&
          !!key(x.description) &&
          key(a.items[i].description).includes(key(x.description)),
      )
    )
      continue;
    if (
      a.items
        .slice(lines.length)
        .some((i) => !/\b(?:tax\d*|gst|tps|tvq|svc)\b/i.test(i.description))
    )
      continue;
    if (
      ![server, phone].every(
        (s) => s.includes(a.total!) || s.includes(a.total!.replace(".", ",")),
      )
    )
      continue;
    if (
      key(a.merchantName ?? "") !== key(name) &&
      !sameLabel(a.merchantName ?? "", name)
    )
      continue;
    return { ...a, merchantName: name };
  }
  return p;
}

// Keep a printed tax label when both reads identify exactly the same
// charge. Do not infer a new charge from a difference in the total.
export function retainTaxLabel(p: Bill, a: string, b: string) {
  if (
    !p.total ||
    !eligible(p, a) ||
    !eligible(p, b) ||
    p.tax ||
    p.items.filter((i) => /^tax$/i.test(i.description)).length !== 1
  )
    return p;
  const i = p.items.find((i) => /^tax$/i.test(i.description))!;
  const cents = minor(i.amount);
  if (
    !cents ||
    p.items.reduce((s, row) => s + Number(minor(row.amount)), 0) !==
      minor(p.total)
  )
    return p;
  function label(text: string) {
    const hits = Array.from(
      text.matchAll(
        /^(Taxes|Sales|[\p{L} -]{2,35} \d{1,2}(?:\.\d{1,3})?%) *:?\s*\$?(\d+\.\d\d)$/gimu,
      ),
    ).filter((m) => minor(m[2]) === cents);
    if (hits.length !== 1) return null;
    const m = hits[0];
    if (
      !/sub[- ]?total|taxable/i.test(text.slice(0, m.index)) ||
      !text.slice(m.index).includes(p.total!)
    )
      return null;
    return m[1];
  }
  const x = label(a),
    y = label(b);
  if (!x || !y || key(x) !== key(y)) return p;
  return {
    ...p,
    items: p.items.map((row) => (row === i ? { ...row, description: x } : row)),
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(p.confidence, 60),
  };
}

// For a French VAT sale, two identical printed timestamps with an
// explicit local postal address outweigh a month-first visual guess.
// Keep the discrepancy reviewable and preserve the original OCR.
export function frenchSaleDay(
  p: Bill,
  a: string,
  b: string,
  visual: Record<string, unknown>,
) {
  if (
    p.disputedSaleDate ||
    p.currency !== "EUR" ||
    !p.total ||
    minor(visual.total) !== minor(p.total) ||
    !eligible(p, a) ||
    !eligible(p, b)
  )
    return p;
  const name =
    typeof visual.merchant_raw === "string" ? visual.merchant_raw.trim() : "";
  if (
    !/^[\p{L} &'’-]{3,55}$/u.test(name) ||
    ![a, b].some((t) => key(t.trim().split("\n")[0]) === key(name))
  )
    return p;
  const stamp = (t: string) =>
    /^[0-9]{5} [\p{L} -]+$/mu.test(t) &&
    /\bTVA\b/i.test(t) &&
    /TTC EUR/i.test(t)
      ? t.match(/^Date *: *(\d\d)\/(\d\d)\/(20\d\d) *-? *(\d\d:\d\d)$/im)
      : null;
  const x = stamp(a),
    y = stamp(b);
  if (!x || !y || x.slice(1).join() !== y.slice(1).join()) return p;
  const date = localDate({ ...p, billDate: null }, +x[3], +x[2], +x[1]);
  if (!date) return p;
  const possible = [date.slice(0, 10), x[3] + "-" + x[1] + "-" + x[2]];
  if (
    (p.billDate && !possible.includes(p.billDate.slice(0, 10))) ||
    !possible.includes(String(visual.transaction_date))
  )
    return p;
  return {
    ...p,
    merchantName: name,
    billDate: date,
    requiresReview: true,
    confidence: Math.min(60, p.confidence),
  };
}

// A restaurant invoice can establish what was billed without establishing
// that anyone paid. Keep the payable solely in the confirmation suggestion.
export function printedInvoiceSuggestion(p: Bill, t: string): Bill | null {
  if (
    !/^\s*(?:Tax )?Invoice\s*$/im.test(t) ||
    p.total ||
    p.invoiceSuggestion ||
    p.participants.length ||
    p.splitAllocations.length ||
    !eligible(p, t) ||
    /\b(?:paid|change|deposit|tender|balance forward|credit|part payment)\b/i.test(
      t,
    )
  )
    return null;
  const sale = nzRegisterInvoice(p,t) ?? exclusiveGst(p, t) ?? dirhamInvoice(p, t) ?? australianTab(p, t);
  if (!sale?.total || sale.items.some((i) => !i.amount)) return null;
  return {
    ...p,
    subtotal: null,
    tax: null,
    merchantName: sale.merchantName,
    billDate: sale.billDate,
    currency: sale.currency,
    currencySource: sale.currencySource,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
    invoiceSuggestion: {
      currency: sale.currency,
      total: sale.total,
      items: sale.items.map((i) => ({
        description: i.description,
        amount: i.amount!,
      })),
    },
  };
}
function dirhamInvoice(p: Bill, t: string) {
  if (!/\bDubai\b/i.test(t) || !/Dirhams Only/i.test(t) || !/^\(971\)/m.test(t))
    return null;
  const stamp = t.match(/^Memo#[^\n]* (\d\d)-([A-Za-z]{3})-(20\d\d)$/m);
  const table = t.match(
    /^Product Qty Amount\n([\s\S]{1,1800}?)\nSub Total (\d+\.\d\d)\n\2\nTotal Qty: (\d+) Amt:$/im,
  );
  if (!table || !stamp) return null;
  const month =
    "jan feb mar apr may jun jul aug sep oct nov dec"
      .split(" ")
      .indexOf(stamp[2].toLowerCase()) + 1;
  const date = localDate(p, +stamp[3], month, +stamp[1]);
  if (!date) return null;
  const items: Bill["items"] = [];
  for (const row of table[1].replace(/\n1\n/g, "\n").split("\n")) {
    const m = row.match(/^([\p{L} .'&-]+?)(?: 1)? (\d+\.\d\d)$/u);
    if (!m) return null;
    items.push({ description: m[1], amount: m[2] });
  }
  if (items.length !== Number(table[3])) return null;
  return reviewed(
    {
      ...p,
      billDate: date,
      currency: "AED",
      currencySource: "receipt_location",
    },
    items,
    minor(table[2]) ?? 0,
  );
}
function australianTab(p: Bill, t: string) {
  if (
    !/^A\.?B\.?N\.? *[:=] *\d{2} \d{3} \d{3} \d{3}$/im.test(t) ||
    !/^Bar Tab No\./im.test(t)
  )
    return null;
  const m = t.match(
    /^Check # \d+\n([\s\S]{1,1800}?)\nSubtotal: \$(\d+\.\d\d)\nBalance: \$\2\nGratuity *:\s*$/im,
  );
  if (!m) return null;
  const items: Bill["items"] = [];
  for (const row of m[1].split("\n")) {
    const v = row.match(/^(.+?)(?: (\d{1,2}))? (\d+\.\d\d)$/);
    if (!v || !/\p{L}/u.test(v[1]) || v[2] === "0") return null;
    items.push({ description: v[1], amount: v[3] });
  }
  const merchantName = /^\d+[- ]/.test(p.merchantName ?? "")
    ? null
    : p.merchantName;
  return reviewed(
    { ...p, merchantName, currency: "AUD", currencySource: "receipt_location" },
    items,
    minor(m[2]) ?? 0,
  );
}

// Recover printed fee labels after generic adjustment normalization. The
// merchandise rows, adjustment amounts and both printed totals must agree.
export function retainRegionalPrint(
  p: Bill,
  server: string,
  phone: string,
  v?: Record<string, unknown>,
): Bill {
  if (
    !p.total ||
    !p.billDate ||
    p.currencyWarning ||
    p.disputedSaleDate ||
    p.invoiceSuggestion ||
    p.discount ||
    p.tip ||
    p.rounding ||
    !server ||
    !phone
  )
    return p;
  const total = p.total;
  if (![server, phone].every((t) => t.includes(total))) return p;
  const base = { ...p, serviceCharge: null, tax: null };
  const menu = percentageMenu(base, phone) ?? canadianDining(base, phone);
  if (
    menu &&
    menu.total === total &&
    menu.items.every((i) => server.includes(i.amount!)) &&
    menu.items.length >= p.items.length &&
    p.items.every((i, k) => minor(i.amount) === minor(menu.items[k].amount)) &&
    (!p.serviceCharge ||
      menu.items.some(
        (i) =>
          /Svc Charge/i.test(i.description) &&
          minor(i.amount) === minor(p.serviceCharge),
      )) &&
    (!p.tax ||
      menu.items.some(
        (i) => /GST/i.test(i.description) && minor(i.amount) === minor(p.tax),
      ))
  ) {
    const merchandise = menu.items.filter(
      (i) => !/\b(?:GST|Svc Charge)\b/i.test(i.description),
    );
    if (
      merchandise.length <= p.items.length &&
      merchandise.every((i, k) =>
        sameLabel(i.description, p.items[k].description),
      ) &&
      menu.items
        .slice(merchandise.length)
        .every((i) => key(server).includes(key(i.description)))
    ) {
      return {
        ...menu,
        merchantName: p.merchantName || menu.merchantName,
        items: menu.items.map((i, k) =>
          k < merchandise.length
            ? { ...i, description: p.items[k].description }
            : i,
        ),
      };
    }
  }
  if (
    !v ||
    v.currency !== "CAD" ||
    minor(v.total) !== minor(total) ||
    p.currencyMentions.some((c) => c !== "CAD") ||
    !/GST\s*\/\s*HST\s*\d{9}\s*RT\s*\d{4}/i.test(phone) ||
    ![server, phone].every(
      (t) =>
        /\b(?:Alberta|Ontario|Quebec|British Columbia|Manitoba|Saskatchewan)\b/i.test(
          t,
        ) && /STORE #\d+/i.test(t),
    )
  )
    return p;
  const name = typeof v.merchant_raw === "string" ? v.merchant_raw.trim() : "";
  const header = phone
    .split(/STORE #/i)[0]
    .split("\n")
    .map((s) => s.replace(/\s+[^\p{L}\d ]\w?$/u, ""))
    .join(" ");
  const merchantName =
    /\b(?:contest|rules|regulations)\b/i.test(p.merchantName ?? "") &&
    /^[\p{L} &'’-]{3,60}$/u.test(name) &&
    key(header).includes(key(name))
      ? name
      : p.merchantName;
  return {
    ...p,
    merchantName,
    currency: "CAD",
    currencySource: "receipt_location",
    requiresReview: true,
    confidence: Math.min(p.confidence, 60),
  };
}

// Refund policy boilerplate often follows the settled cash line. Allow only
// the narrow negative policy wording, never a refund event or a void.
export function withoutExchangePolicy(t: string) {
  return t.replace(/^no exchange\/refund (?:on|without) [^\n]*$/gim, (line) =>
    /\d+[.,]\d\d|\b(?:void|credited|returned)\b/i.test(line) ? line : "",
  );
}
function corroboratedSizeSale(p: Bill, a: string, b: string) {
  if (
    !p.billDate ||
    !p.merchantName ||
    !eligible(p, withoutExchangePolicy(a)) ||
    !eligible(p, withoutExchangePolicy(b))
  )
    return null;
  const sale = shoeSale(p, a);
  if (
    !sale ||
    !sale.total ||
    ![a, b].every(
      (t) =>
        key(t.trim().split("\n")[0]) === key(p.merchantName!) &&
        /^How Paid: \d+ Cash$/im.test(t),
    )
  )
    return null;
  const row = b.match(
    /^([^\n]+?) \d{1,2}(?:\.5)? (\d+\.\d\d)\nTax (\d+\.\d\d)\nTotal \$ *(\d+\.\d\d)\nAmount Paid \d+\.\d\d\nChange \$ *(\d+\.\d\d)$/im,
  );
  if (
    !row ||
    key(row[1]) !== key(sale.items[0].description) ||
    row[2] !== sale.items[0].amount ||
    row[3] !== sale.items[1].amount ||
    row[4] !== sale.total ||
    !a.includes("Change $ " + row[5])
  )
    return null;
  return sale;
}

// Separate purchase timestamps from offer expiration. US month-first
// order requires state sales tax evidence and both exact timestamps.
export function registerTimestamp(p: Bill, a: string, b: string) {
  if (
    p.billDate ||
    p.disputedSaleDate ||
    p.currency !== "USD" ||
    p.currencyWarning ||
    p.invoiceSuggestion
  )
    return p;
  const stamp = (s: string) =>
    Array.from(
      s.matchAll(
        /^(\d\d)\/(\d\d)\/(20\d\d) (\d\d:\d\d [AP]M) EXPIRES (\d\d)\/(\d\d)\/(\d\d)$/gim,
      ),
    );
  const x = stamp(a),
    y = stamp(b);
  if (
    x.length !== 1 ||
    y.length !== 1 ||
    x[0][0] !== y[0][0] ||
    !/\b(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY) TAX \d/i.test(
      a + "\n" + b,
    )
  )
    return p;
  const [, m, d, year, , em, ed, ey] = x[0],
    day = localDate(p, +year, +m, +d),
    expiry = localDate(p, 2000 + Number(ey), +em, +ed);
  if (!day || !expiry || expiry <= day) return p;
  return {
    ...p,
    billDate: day,
    requiresReview: true,
    confidence: Math.min(60, p.confidence),
  };
}

// Older mobile clients already gate even solo saves on invoiceSuggestion.
// Reuse that confirmation envelope for a visual-only payable, leaving the
// document type intact. A reviewed amount can remain editable without
// creating a transaction from an unsupported number.
export function guardVisualPayable(
  p: Bill,
  original: Bill,
  server: string,
  phone: string,
  visual?: Record<string, unknown>,
): Bill {
  if (
    !visual ||
    original.total ||
    p.invoiceSuggestion ||
    !p.total ||
    minor(p.total) !== minor(visual.total) ||
    !minor(p.total) ||
    p.items.length ||
    p.reviewOnlyItems?.length
  )
    return p;
  const cents = minor(p.total)!;
  const seen = (t: string) =>
    Array.from(t.matchAll(/(?:^|[^\d.,])(\d{1,9}[.,]\d{2})(?!\d)/g)).some(
      (m) => euros(m[1]) === cents,
    );
  if (seen(server) || seen(phone)) return p;
  return {
    ...p,
    total: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(25, p.confidence),
    invoiceSuggestion: { currency: p.currency, total: p.total, items: [] },
    backupParser: {
      ...p.backupParser,
      model: p.backupParser?.model ?? null,
      promptVersion: p.backupParser?.promptVersion ?? null,
      confidence: p.backupParser?.confidence ?? null,
      schemaValidated: p.backupParser?.schemaValidated ?? null,
      reason:
        "Confirm the amount. Neither OCR reading supports the visual total.",
    },
  };
}


// A damaged cash tender digit need not erase the printed payable. Require
// independent server support before the mobile queue can save it.
export function sizeSaleForReview(p:Bill,t:string){
 const sale=shoeSale(p,t,true);
 return sale?{...sale,deviceCardTable:true}:null;
}

// A tax invoice with a repeated total is useful for review, but the second
// number alone is not proof of payment. Only call from printedInvoiceSuggestion.
function nzRegisterInvoice(p: Bill, t: string) {
  if (
    !/^TAX INVOICE\nGST# ?\d{3}-\d{3}-\d{3}$/im.test(t) ||
    !/^Phone 0[34679]-\d{3}-\d{4}$/im.test(t)
  )
    return null;
  const head = t.match(/^CALL\nAGAIN\n([A-Z][A-Z '&.-]{3,42})$/m);
  const stamp = t.match(/^REG (\d\d)-(\d\d)-(20\d\d) \d\d:\d\d$/m);
  const block = t.match(
    /\n((?:1 [^\n$]{1,70} \$\d+\.\d\d\n){1,60})TOTAL \$(\d+\.[ O0-9]{2,3})\n\$(\d+\.\d\d)\nTAX INVOICE/i,
  );
  if (
    !head ||
    !stamp ||
    !block ||
    block[2].replace(/ /g, "").replace(/O/gi, "0") !== block[3]
  )
    return null;
  const billDate = localDate(p, +stamp[3], +stamp[2], +stamp[1]);
  if (!billDate) return null;
  const items = block[1]
    .trim()
    .split("\n")
    .map((row) => {
      const [name, amount] = row.slice(2).split(" $");
      return {
        description: name.replace(/^0(?=[A-Z]{4})/, "O"),
        amount,
        quantity: 1,
      };
    });
  return reviewed(
    {
      ...p,
      billDate,
      merchantName: head[1],
      currency: "NZD",
      currencySource: "receipt_location",
    },
    items,
    minor(block[3]) ?? 0,
  );
}
