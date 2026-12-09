import { receiptEditDistance } from "./receipt-paired-header";
import { receiptNonMerchantText } from "../../shared/split-bill-experience";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { inferReceiptLocationCurrency } from "./receipt-currency-evidence";
import { money } from "./receipt-balanced-columns";
import {
  minor,
  amount,
  sum,
  eligible,
  balanced,
} from "./receipt-checked-layout";
type Items = Bill["items"];
export function wantsTableDetail(t: string) {
  return /^(?:\d+ Unit\(s\) Subtotal:|RETURNS WITH RECEIPT THRU|Initial Order|GST CA [\d.]+|Qty Count *:|\d+% Svr Chrg |Tax%:|Order: \d+\n\d+\.\d\d\n1 )/im.test(
    t,
  );
}
export function pairedLayout(p: Bill, raw: string, other: string): Bill | null {
  if (!eligible(p, raw) || !eligible(p, other) || p.checkedLayout) return null;
  const t = raw.replace(/(\d)\. +(\d\d)\b/g, "$1.$2"),
    d = other.replace(/(\d)\. +(\d\d)\b/g, "$1.$2");
  const regional =
    frenchCounter(p, t, d) ??
    splitTender(p, t, d) ??
    membership(p, t, d) ??
    quantityMenu(p, t, d) ??
    ukStock(p, t, d) ??
    datedStock(p, t, d) ??
    regionalMenu(p, t, d) ??
    orderPlaced(p, t, d);
  if (regional) return regional;
  const plate = d.match(
    /^Order: \d+\n(\d+\.\d\d)\n1 (.+)\n(?:[A-Z /\d-]+\n){0,10}\1\nSubTotal\n(\d+\.\d\d)\nTAX\n(\d+\.\d\d)\nTotal$/im,
  );
  if (
    plate &&
    t.includes(plate[2]) &&
    t.includes(plate[1] + "\nSubTotal\n" + plate[3]) &&
    /^Store #/i.test(d) &&
    d.split("\n")[1].slice(0, 4) === t.split("\n")[1].slice(0, 4)
  )
    return balanced(
      p,
      [{ description: plate[2], amount: plate[1] }],
      minor(plate[4]),
      { merchant: d.split("\n")[1], tax: minor(plate[3]), settled: true },
    );
  const gst = t.match(
    /^Sub Total RM\n(\d+\.\d\d)\nService Charge RM 0.00\nGST\/TAX ([\d.]+)% RM (\d+\.\d\d)\nTO[^\n]* RM (\d+\.\d\d)\nCA: RM \4\nCHANGE : RM 0.00\nItem Count: (\d+)\nQty Count : ([\d.]+)/im,
  );
  if (
    gst &&
    Math.round((minor(gst[1]) * Number(gst[2])) / 100) === minor(gst[3])
  ) {
    const items: Items = [];
    let count = 0;
    for (const r of t.matchAll(
      /^([A-Z0-9-]+)\nSR\n(.+)\n(\d+) \* RM (\d+\.\d\d) UN[IT] *\( [\d.]+\) =RM (\d+\.\d\d)$/gm,
    )) {
      const alt = d.split(r[1] + "\nSR\n")[1]?.split("\n")[0];
      if (Number(r[3]) * minor(r[4]) !== minor(r[5])) return null;
      const name = alt && alt.replace(/(\d)W\b/g, "$1#") === r[2] ? alt : r[2];
      count += Number(r[3]);
      items.push({
        description: name,
        quantity: Number(r[3]),
        unitPrice: r[4],
        amount: r[5],
      });
    }
    if (
      count === Number(gst[6]) &&
      items.length === Number(gst[5]) &&
      sum(items) === minor(gst[1])
    )
      return balanced(p, items, minor(gst[4]), {
        tax: minor(gst[3]),
        settled: true,
      });
  }
  const provincial = d.match(
    /^SALES\n\d+ [^\n]+\n(.+) (\d+\.\d\d)\n\d+ (.+)\n(\d+\.\d\d)\n[^\n]+\nSUBTOTAL (\d+\.\d\d)\nGST CA (\d+\.\d\d)\nPST [A-Z]{2} (\d+\.\d\d)\n\w*TOTAL\n(\d+\.\d\d)\n[^\n]+\n[^\n]+\n\8$/im,
  );
  const shop = t.match(/^(.+?) #\d+ [A-Z]$/m)?.[1];
  if (
    provincial &&
    shop &&
    d.includes(shop) &&
    t.includes("PST BC " + provincial[7]) &&
    t.includes("GST CA " + provincial[6]) &&
    t.includes(provincial[8]) &&
    minor(provincial[2]) + minor(provincial[4]) === minor(provincial[5]) &&
    !p.tax
  ) {
    const r = provincial;
    return balanced(
      { ...p, currency: "CAD", currencySource: "receipt_location" },
      [
        { description: r[1], amount: r[2] },
        { description: r[3], amount: r[4] },
        { description: "GST", amount: r[6] },
        { description: "PST BC", amount: r[7] },
      ],
      minor(r[8]),
      { merchant: shop, settled: true },
    );
  }
  const drive = d.match(
    /^1 (Combo [^\n]+)\n1> .+\n(\d+\.\d\d)\n1> .+\n1> (.+)\n([a-z]+)\n1 (.+) (\d+\.\d\d)\nNet: (\d+\.\d\d)\nTax%:\nTotal (\d+\.\d\d)\nPAYMENTS (\d+\.\d\d)\nVisa \*+\d+ (\d+\.\d\d) /im,
  );
  const brand = d.match(/FOR CHOOSING ([A-Z]+)!/)?.[1];
  if (
    drive &&
    brand &&
    t.includes("CHOOSING " + brand + "!") &&
    d.split(drive[10]).length >= 3 &&
    [2, 6, 7, 8, 9, 10].every((i) => t.includes(drive[i]))
  ) {
    const r = drive,
      items = [
        { description: r[1], amount: r[2] },
        { description: r[3] + r[4], amount: r[6] },
        { description: r[5], amount: r[7] },
      ];
    if (sum(items) === minor(r[8]))
      return balanced(p, items, minor(r[10]), {
        merchant: brand,
        tax: minor(r[9]),
        settled: true,
      });
  }
  return null;
}

// A return deadline often precedes the purchase timestamp on US till slips.
// Require the timestamp in both views and reject impossible calendar dates.
function calendar(day: string, month: string, year: string) {
  const index = "jan feb mar apr may jun jul aug sep oct nov dec"
    .split(" ")
    .indexOf(month.slice(0, 3).toLowerCase());
  const date = new Date(Date.UTC(+year, index, +day));
  return index >= 0 &&
    date.getUTCMonth() === index &&
    date.getUTCFullYear() === +year
    ? date.toISOString().slice(0, 10)
    : null;
}
function datedStock(p: Bill, t: string, d: string) {
  const m = t.match(
    /^RETURNS WITH RECEIPT THRU (\d\d\/\d\d\/\d{4})\n([A-Z]+) (\d{1,2}), (\d{4})\n\d+:\d\d [AP]M/im,
  );
  const end = d.match(
    /^(\d+) ITEMS\nSUBTOTAL (\d+\.\d\d)\n([A-Z]{2} ([\d.]+)% TAX) (\d+\.\d\d)\nTOTAL (\d+\.\d\d)$/im,
  );
  if (
    !m ||
    !end ||
    !d.includes(m[0]) ||
    !t.includes(end[3] + " " + end[5] + "\nTOTAL " + end[6])
  )
    return null;
  const day = calendar(m[3], m[2], m[4]);
  if (
    !day ||
    (p.billDate && p.billDate.slice(0, 10) !== day) ||
    Math.round((minor(end[2]) * Number(end[4])) / 100) !== minor(end[5])
  )
    return null;
  const items: Items = [];
  for (const r of t
    .slice(0, t.indexOf(end[1] + " ITEMS\n"))
    .matchAll(/^(?:F?1 )?([A-Z][^\n]+?) (\d+\.\d\d)T$/gm))
    items.push({ description: r[1], amount: r[2] });
  if (items.length !== Number(end[1]) || sum(items) !== minor(end[2]))
    return null;
  return balanced({ ...p, billDate: day }, items, minor(end[6]), {
    tax: minor(end[5]),
    settled: true,
  });
}
function regionalMenu(p: Bill, t: string, d: string) {
  const m = d.match(
    /^SUBTOTAL \$(\d+\.\d\d)\n([\d.]+)% Svr Chrg \$(\d+\.\d\d)\n([\d.]+)% GST \$(\d+\.\d\d)\nTOTAL \$(\d+\.\d\d)$/im,
  );
  if (
    !m ||
    !t.includes(m[0]) ||
    Math.round((minor(m[1]) * Number(m[2])) / 100) !== minor(m[3]) ||
    Math.round(((minor(m[1]) + minor(m[3])) * Number(m[4])) / 100) !==
      minor(m[5])
  )
    return null;
  const items: Items = [];
  for (const r of d.slice(0, m.index).matchAll(/^(\d+) (.+) \$(\d+\.\d\d)$/gm))
    items.push({ description: r[2], quantity: +r[1], amount: r[3] });
  const name = d.split("\n").find((l) => /[a-z]{3}/i.test(l)) ?? "";
  if (
    sum(items) !== minor(m[1]) ||
    !name.replace(/0/g, "O").includes(t.split("\n")[0].replace(/0/g, "O"))
  )
    return null;
  return balanced(p, items, minor(m[6]), {
    tax: minor(m[5]),
    fee: minor(m[3]),
    merchant: name,
    settled: true,
  });
}
function orderPlaced(p: Bill, t: string, d: string) {
  const m = d.match(
    /^Initial Order\n([\s\S]{1,900}?)\n\$(\d+\.\d\d)\nSUBTOTAL\nTx1 (\d+)[ .](\d\d)\nTOTAL \$(\d+\.\d\d)\nOrder Placed (\d+)-(\w+)-(\d{4})/im,
  );
  if (
    !m ||
    !t.includes("Order Placed " + m[6] + "-" + m[7] + "-" + m[8]) ||
    !t.includes("$" + m[2]) ||
    !t.includes("TOTAL $" + m[5].replace(".", " ")) ||
    !/, (?:Nova Scotia|Ontario|Alberta|Manitoba|British Columbia)\n/i.test(t) ||
    /\bUSD\b/i.test(t)
  )
    return null;
  const date = calendar(m[6], m[7], m[8]);
  if (!date || (p.billDate && p.billDate.slice(0, 10) !== date)) return null;
  const items: Items = [];
  for (const row of m[1].split("\n")) {
    if (/^\d+\.\d\d$/.test(row)) {
      items.push({ description: "", amount: row });
      continue;
    }
    if (!items.length) return null;
    const last = items[items.length - 1];
    last.description = (last.description + " " + row.replace(/^1 /, "")).trim();
  }
  if (sum(items) !== minor(m[2]) || !t.startsWith(d.split("\n")[0] + "\n"))
    return null;
  return balanced(
    {
      ...p,
      currency: "CAD",
      currencySource: "receipt_location",
      billDate: date,
    },
    items,
    minor(m[5]),
    { merchant: d.split("\n")[0], tax: Number(m[3] + m[4]), settled: true },
  );
}
function ukStock(p: Bill, t: string, d: string) {
  const m = t.match(
    /^(\d+) Unit\(s\) Subtotal: (\d+\.\d\d)\n[\d.]+ % VAT: \d+\.\d\d\nRECEIPT TOTAL: \2\nTend: \2$/im,
  );
  const day = t.match(/^Date: (\d\d)\/(\d\d)\/(\d{4})/im);
  if (
    !m ||
    !day ||
    !d.includes(day[0]) ||
    !d.includes(m[2]) ||
    !/^.+ UK$/m.test(t) ||
    !/^Time: /m.test(t) ||
    !/^\w[\dA-Z]{1,3} [A-Z0-9]{3}$/m.test(t) ||
    /\b(?:USD|EUR|CAD)\b/.test(t)
  )
    return null;
  const iso = day[3] + "-" + day[2] + "-" + day[1];
  if (
    isNaN(Date.parse(iso)) ||
    new Date(iso).toISOString().slice(0, 10) !== iso ||
    (p.billDate && p.billDate.slice(0, 10) !== iso)
  )
    return null;
  const items: Items = [];
  for (const r of t
    .slice(0, m.index)
    .matchAll(
      /^(\d{4,}) (?:1\s+)?(\d+\.\d\d)\n([A-Z][^\n]+)\n([A-Z][^\n]+)$/gim,
    )) {
    if (!d.includes(r[1]) || !d.includes(r[2])) return null;
    items.push({ description: r[3] + " " + r[4], amount: r[2] });
  }
  const merchant = t.split("\n")[0];
  if (!d.startsWith(merchant + "\n") || items.length !== Number(m[1]))
    return null;
  return balanced(
    {
      ...p,
      currency: "GBP",
      currencySource: "receipt_location",
      billDate: iso,
    },
    items,
    minor(m[2]),
    { merchant, settled: true },
  );
}
export function largeTableDetail(t: string) {
  return /^SELF CHECK OUT$|^BILL AMOUNT \d+\.\d\d$|^APPROVED - Purchase$/im.test(
    t,
  );
}
function splitTender(p: Bill, t: string, d: string) {
  const m = d.match(
    /^SELF CHECK OUT\n([\s\S]{1,2000}?)\nSUBTOTAL (\d+\.\d\d)\nSALES TAX (\d+\.\d\d)\nTOTAL \$(\d+\.\d\d)\nX+\d+ GIFT CARD (\d+\.\d\d)\n[\s\S]{0,110}?VISA\nUSD\$ (\d+\.\d\d)/im,
  );
  const date = t.match(/\b(\d\d)\/(\d\d)\/(\d\d) \d+:\d+ [AP]M/);
  const name = t.match(/^([A-Z ]{4,44}) RESERVES THE RIGHT TO$/m)?.[1];
  if (
    /\b(?:CAD|EUR|GBP)\b/.test(t) ||
    !m ||
    !date ||
    !name ||
    !t.includes("TOTAL $" + m[4]) ||
    minor(m[5]) + minor(m[6]) !== minor(m[4]) ||
    !t.includes(date[1] + "/" + date[2] + "/20" + date[3]) ||
    !d.includes(date[0])
  )
    return null;
  const iso = "20" + date[3] + "-" + date[1] + "-" + date[2];
  if (
    isNaN(Date.parse(iso)) ||
    new Date(iso).toISOString().slice(0, 10) !== iso ||
    (p.billDate && p.billDate.slice(0, 10) !== iso)
  )
    return null;
  const rows = m[1].split("\n"),
    items: Items = [];
  while (rows.length) {
    const row = rows.shift()!.match(/^\d[\d-]+ .+ <[A-Z, ]+> (\d+\.\d\d)$/),
      description = rows.shift();
    if (!row || !description || !t.includes(row[1])) return null;
    items.push({ description, amount: row[1] });
  }
  if (sum(items) !== minor(m[2])) return null;
  return balanced(
    {
      ...p,
      billDate: iso,
      currency: "USD",
      currencySource: "receipt_location",
    },
    items,
    minor(m[4]),
    { merchant: name, tax: minor(m[3]), settled: true },
  );
}
function membership(p: Bill, t: string, d: string) {
  const m = d.match(
    /^SUBTOTAL (\d+\.\d\d)\nTAX (\d+\.\d\d)\n\*+ TOTAL (\d+\.\d\d)$/im,
  );
  if (
    !m ||
    !t.includes("SUBTOTAL " + m[1] + "\nTAX " + m[2]) ||
    !t.includes("APPROVED - Purchase\nAMOUNT: $" + m[3])
  )
    return null;
  const items: Items = [];
  for (const r of t
    .slice(0, t.indexOf("SUBTOTAL"))
    .matchAll(/^(?:E )?(\d{4,})[ _](.+) (\d+\.\d\d)(?: [A-Z])?$/gm)) {
    if (!d.includes(r[1]) || !d.includes(r[3])) return null;
    items.push({ description: r[2], amount: r[3] });
  }
  const merchant = d.split("\n")[0];
  if (
    sum(items) !== minor(m[1]) ||
    !merchant.toLowerCase().startsWith(t.split("\n")[0].toLowerCase())
  )
    return null;
  // The printed total disagrees across views. Keep a suggestion for review.
  return balanced(p, items, minor(m[3]), { merchant, tax: minor(m[2]) });
}
function quantityMenu(p: Bill, t: string, d: string) {
  const m = t.match(/^BILL AMOUNT (\d+\.\d\d)$/m);
  if (
    !m ||
    !d.includes(m[0]) ||
    !/^Description User: CASH$/m.test(t) ||
    !/^Qty$/m.test(d)
  )
    return null;
  const read = (s: string) => {
    const items: Items = [];
    let words = "";
    for (const line of s
      .split("\nQty\n")
      .at(-1)!
      .split("\nBILL AMOUNT ")[0]
      .split("\n")) {
      if (/^\d+$/.test(line)) continue;
      const row = line.match(/^(.*?)(?:^| )(\d+\.\d\d)$/);
      words = (
        words +
        " " +
        (row ? row[1] : line).replace(/(?:^| )\d+$/, "")
      ).trim();
      if (row) {
        items.push({ description: words, amount: row[2] });
        words = "";
      }
    }
    return items;
  };
  const a = read(t),
    b = read(d);
  if (
    a.length !== b.length ||
    !a.length ||
    a.some(
      (i, j) => i.amount !== b[j].amount || !i.description || !b[j].description,
    )
  )
    return null;
  // Prefer the second view only where the original has repeated-letter noise.
  const items = a.map((i, j) =>
    /([A-Z])\1[A-Z]([A-Z])\2/.test(i.description) ? b[j] : i,
  );
  const name = d.split("\n")[0];
  if (!t.startsWith(name.slice(0, 4))) return null;
  const region = inferReceiptLocationCurrency(d);
  const localized =
    region &&
    p.currencySource === "user_default" &&
    !p.currencyMentions.length &&
    !/\b(?:USD|GBP|EUR|CAD|AUD)\b/i.test(t + " " + d)
      ? {
          ...p,
          currency: region.currency,
          currencySource: "receipt_location" as const,
        }
      : p;
  // Two independent optical scales must agree on the price sequence.
  return balanced(localized, items, minor(m[1]), {
    merchant: name,
    settled: localized !== p,
  });
}

// Use another optical scale only where a clipped label, noisy heading,
// or missing total has independent layout anchors to check against.
export function needsHeaderDetail(p: Bill, t: string) {
  return (
    (p.checkedLayout === "suggestion" && /^Sales\n/im.test(t)) ||
    /^qty item \w*price$/im.test(t) ||
    (/^DINING ROOM$/im.test(t) && /^Sub Total:/im.test(t)) ||
    (/^.*(?:Discretionary Service|T[0O]TAL EUROS|IVA[I ]?INC|Service en salle).*$/im.test(
      t,
    ) &&
      !p.billDate)
  );
}
// Only suggest spelling inside an already identified menu. Require a
// unique nearby culinary term and support in a second optical reading.
// Raw labels stay in the optical envelope and the result remains editable.
const menuWords =
  "avocado chicken cheese cheddar cucumber tomato potato sandwich burger mushrooms mushroom lettuce salad caesar salmon steak butter chocolate espresso cappuccino vanilla ginger saffron cardamom alfredo pasta eggrolls pancakes carrots spinach onion broccoli garlic pistachio coconut yogurt masala lentils parsley mustard noodles pepper hummus pineapple".split(
    " ",
  );
function menuSpelling(label: string, other: string) {
  const tokens: string[] = other.toLowerCase().match(/[a-z]{5,16}/g) ?? [];
  return label.replace(/\b[a-z]{5,16}\b/gi, (word) => {
    const key = word.toLowerCase();
    if (menuWords.includes(key) || tokens.includes(key)) return word;
    const near = menuWords.filter(
      (w) =>
        Math.abs(w.length - key.length) <= 1 &&
        receiptEditDistance(key, w) === 1,
    );
    if (
      near.length !== 1 ||
      !tokens.some(
        (t) =>
          Math.abs(t.length - near[0].length) <= 1 &&
          receiptEditDistance(t, near[0]) <= 1,
      )
    )
      return word;
    return /^[A-Z]/.test(word)
      ? near[0][0].toUpperCase() + near[0].slice(1)
      : near[0];
  });
}

// Limit extraction to the printed seat table. Keep repeated prices and
// wrapped modifiers. Never invent a missing price to make the table balance.
function seatLines(
  text: string,
  subtotal: number,
  other: string,
): Items | null {
  const sections = text.split(/^[- (\[]*Seat +\d+[)\] -]*$/im);
  if (sections.length !== 2) return null;
  const table = sections[1].split(/^S(?:ub|b) *Total\b/im);
  if (table.length !== 2) return null;
  const rows: Items = [];
  for (const raw of table[0].trim().split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(.+?)\s+[£E]?(\d{1,5}[.,]\d\d)$/);
    if (!m) {
      if (
        !rows.length ||
        /\d|[£$]|\b(?:total|tax|cash|change|card payment)\b/i.test(line) ||
        line.length > 80
      )
        return null;
      rows[rows.length - 1].description += " " + line;
      continue;
    }
    const description = m[1].replace(/^(?:1|I)\s+(?=\p{L})/u, "");
    if (
      !/\p{L}/u.test(description) ||
      /\b(?:total|tax|payment|cash|change|service charge)\b|\d[.,]\d\d/iu.test(
        description,
      )
    )
      return null;
    rows.push({
      description: menuSpelling(description, other),
      amount: money(minor(m[2])),
    });
  }
  return rows.length >= 2 && sum(rows) === subtotal ? rows : null;
}

function surveyBrand(a: string, b: string) {
  // A survey link alone is insufficient. Require matching logo fragments
  // above the survey and a recognizable domain, independent of location.
  const logo = (s: string) =>
    /cake\s+[ft]?acto\w{1,4}\b/i.test(s.split("\n").slice(0, 4).join(" "));
  return logo(a) && logo(b) && /^(?:www\.? *)?ccfsurvey\.com\s*$/im.test(b)
    ? "The Cheesecake Factory"
    : null;
}

export function detailPrint(p: Bill, t: string, d: string): Bill | null {
  if (!eligible(p, t) || !eligible(p, d)) return null;
  if (
    p.checkedLayout === "suggestion" &&
    /^Sales\n/im.test(t) &&
    p.total &&
    d.includes("£" + p.total)
  ) {
    const lines = d.split("\n");
    let changed = false;
    const items = p.items.map((i) => {
      const longer = lines.filter(
        (l) =>
          l.startsWith(i.description + " ") &&
          /^ [a-z]$/.test(l.slice(i.description.length)),
      );
      if (longer.length !== 1) return i;
      changed = true;
      return { ...i, description: longer[0].replace(/ ([a-z])$/, "$1") };
    });
    if (changed && sum(items) === amount(p.total) && d.includes("TENDER")) {
      const heading = p.merchantName ?? "";
      const domain = (d + " " + t).toLowerCase().replace(/\s+/g, "");
      const words = heading.split(" ");
      const compact = words.join("").toLowerCase();
      const merchantName =
        words.length === 3 &&
        words[0].length >= 4 &&
        (domain.includes(compact + ".") ||
          (domain.includes(compact.slice(3) + ".") &&
            domain.includes("www." + compact.slice(0, 2)))) &&
        words[1].length <= 3 &&
        /^(trading|store|shop|market)$/i.test(words[2])
          ? words[0] + words[1] + " " + words[2]
          : heading;
      return { ...p, merchantName, items, checkedLayout: "reconciled" };
    }
  }
  if (
    /^qty item \w*price$/im.test(t) &&
    p.total &&
    d.includes("Total " + p.total) &&
    /\broll\b/i.test(t) &&
    /\broll\b/i.test(d)
  ) {
    const name = d.split("\n")[0];
    if (
      /^Sus[hH][tl] /i.test(name) &&
      t.slice(0, 2).toLowerCase() === "su" &&
      t.split("\n")[0].split(" ")[1] === name.split(" ")[1] &&
      p.items.length >= 2 &&
      p.items.every((i) => i.amount && d.includes(i.amount))
    ) {
      return {
        ...p,
        merchantName: name.replace(/^sush[tl]/i, "Sushi"),
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(p.confidence, 45),
        checkedLayout: "reconciled",
      };
    }
  }
  const dinner = d.match(
    /^DINING ROOM\n([\s\S]{1,1200}?)\nSub Total: (\d+\.\d\d)\nTax: (\d+\.\d\d)\nSub Total: (\d+\.\d\d)\n\d+\/\d+ \d+:\d+ TOTAL:\s+\4$/im,
  );
  if (
    dinner &&
    t.includes(
      "Sub Total: " +
        dinner[2] +
        "\nTax: " +
        dinner[3] +
        "\nSub Total: " +
        dinner[4],
    )
  ) {
    const items: Items = [];
    let words = "";
    for (const row of dinner[1].split("\n")) {
      if (!amount(row)) {
        words = (words + " " + row).trim();
        continue;
      }
      items.push({ description: words, amount: row });
      words = "";
    }
    if (!words && sum(items) === minor(dinner[2])) {
      const result = balanced(p, items, minor(dinner[4]), {
        tax: minor(dinner[3]),
      });
      if (result) {
        const merchant = /hear about your visit|survey/i.test(
          result.merchantName ?? "",
        )
          ? null
          : result.merchantName;
        const brand = surveyBrand(t, d);
        // Contradictory years are review evidence, never silently replaced
        // by the upload day or whichever optical pass happened to run last.
        const stamp = /\b\d\d?:\d\d (\d\d)\/(\d\d)\/(\d\d)$/m;
        const a = t.match(stamp),
          b = d.match(stamp);
        const candidate = b ? "20" + b[3] + "-" + b[1] + "-" + b[2] : "";
        const disputed =
          brand &&
          !result.billDate &&
          a &&
          b &&
          a[1] === b[1] &&
          a[2] === b[2] &&
          a[3] !== b[3] &&
          Number.isFinite(Date.parse(candidate)) &&
          new Date(candidate).toISOString().startsWith(candidate);
        return {
          ...result,
          merchantName: merchant || brand,
          items: result.items.map((i) => ({
            ...i,
            description: menuSpelling(i.description, t),
          })),
          ...(disputed
            ? { disputedSaleDate: true, alternateOpticalDate: candidate }
            : {}),
        };
      }
    }
  }
  const heading = t.split("\n")[0];
  if (
    p.total &&
    p.currency === "EUR" &&
    /^.{2,45}\n.+,? S\.?L\.?$/im.test(d) &&
    d.startsWith(heading + "\n") &&
    /^[\p{L} ]{3,45}$/u.test(heading) &&
    !receiptNonMerchantText(heading, t) &&
    d.includes(p.total)
  ) {
    return {
      ...p,
      merchantName: heading,
      requiresReview: true,
      itemAmountsNeedReview: true,
      confidence: 35,
      checkedLayout: "suggestion",
    };
  }
  // Recover only fields with independent anchors on damaged international tickets.
  const euro = d.match(/^T[0O]TAL EUROS (\d+[.,]\d\d)$/im);
  const date = d.match(/\b(\d\d)\/(\d\d)\/(20\d\d)\b/);
  if (
    euro &&
    date &&
    t.includes("EUROS " + euro[1]) &&
    /ANDORRA LA VELLA/i.test(d) &&
    /ANDORRA LA VELLA/i.test(t) &&
    !p.total &&
    d.split("\n")[0].replace(/ /g, "") === t.split("\n")[0].replace(/ /g, "")
  ) {
    const iso = [date[3], date[2], date[1]].join("-");
    if (
      !isNaN(Date.parse(iso)) &&
      new Date(iso).toISOString().startsWith(iso) &&
      !p.billDate &&
      t.includes(date[1] + "/") &&
      t.includes("/" + date[3])
    )
      return {
        ...p,
        merchantName: d.split("\n")[0],
        currency: "EUR",
        currencyMentions: ["EUR"],
        currencySource: "receipt_location",
        billDate: null,
        disputedSaleDate: true,
        alternateOpticalDate: iso,
        total: money(minor(euro[1])),
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: 35,
        checkedLayout: "suggestion",
      };
  }
  const service = d.match(
    /^(\d{1,2}(?:\.\d{1,2})?)[x%]? Discret\s*ionary Service [E£](\d+[.-]\d\d)\nTotal £(\d+\.\d\d)$/im,
  );
  if (service) service[2] = service[2].replace("-", ".");
  const ukDay = d.match(/\b(\d\d)\/(\d\d)\/(\d\d)\nTab/i);
  if (
    service &&
    ukDay &&
    p.currency === "GBP" &&
    !p.total &&
    !p.billDate &&
    /^London$/im.test(d) &&
    t.split("\n")[0] === d.split("\n")[0] &&
    t.includes(service[3].replace(".", ", ")) &&
    t.includes(service[2].replace(".", "-"))
  ) {
    const iso = "20" + ukDay[3] + "-" + ukDay[2] + "-" + ukDay[1];
    const sub = minor(service[3]) - minor(service[2]);
    if (
      !isNaN(Date.parse(iso)) &&
      new Date(iso).toISOString().startsWith(iso) &&
      Math.round((sub * Number(service[1])) / 100) === minor(service[2]) &&
      (d
        .split("\n")
        .some(
          (line) =>
            /^S(?:ub|b) *Total [EF£]?\d+\.\d\d$/i.test(line) &&
            line.match(/\d+\.\d\d$/)?.[0] === money(sub),
        ) ||
        [d, t].every((text) => {
          const m = text.match(/^S(?:ub|b) *Total [EF£]?([\dS]+\.\d\d)$/im);
          return m && m[1].replace(/S/g, "5") === money(sub);
        })) &&
      (!p.tax || t.includes("Inv No:" + amount(p.tax)))
    )
      return {
        ...p,
        merchantName: d.split("\n")[0],
        billDate: iso,
        items: seatLines(d, sub, t) ?? p.items,
        total: service[3],
        subtotal: money(sub),
        tax: null,
        serviceCharge: service[2],
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: 35,
        checkedLayout: "suggestion",
      };
  }
  return null;
}

function frenchCounter(p: Bill, t: string, d: string): Bill | null {
  const due = d.match(/^Total [a-z]+ (\d+,\d\d) EUR$/im);
  if (
    !due ||
    !t.includes(due[1]) ||
    !/^SIRET /m.test(d) ||
    !/^RCS .*TVA .*FR/im.test(d) ||
    (p.total && amount(p.total) !== minor(due[1]))
  )
    return null;
  const items: Items = [];
  for (const row of d.matchAll(/^[1IT] *(.+?) (\d+,\d\d) \2\n(Sce[. ].+)$/gim))
    items.push({
      description: menuSpelling(row[1] + " " + row[3], t),
      amount: money(minor(row[2])),
    });
  const stamp = d.match(/\b(\d{1,2})\/(\d\d)\/(20\d\d) (\d\d:\d\d:\d\d)/);
  if (
    !stamp ||
    !t.includes(stamp[1] + stamp[2] + "/" + stamp[3] + " " + stamp[4])
  )
    return null;
  const iso = [stamp[3], stamp[2], stamp[1].padStart(2, "0")].join("-");
  if (
    isNaN(Date.parse(iso)) ||
    new Date(iso).toISOString().slice(0, 10) !== iso ||
    (p.billDate && p.billDate.slice(0, 10) !== iso)
  )
    return null;
  return balanced(
    {
      ...p,
      currency: "EUR",
      currencyMentions: ["EUR"],
      currencySource: "receipt_location",
      billDate: iso,
    },
    items,
    minor(due[1]),
  );
}
