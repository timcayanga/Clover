import {
  inferReceiptLocationCurrency,
  readPrintedReceiptCurrency,
} from "./receipt-currency-evidence";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { receiptNonMerchantText } from "../../shared/split-bill-experience";
import {
  getExplicitEvidenceDates,
  suggestedUSPurchaseDate,
} from "./receipt-date-evidence";
import { balanced, eligible, minor, sum } from "./receipt-checked-layout";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { money } from "./receipt-balanced-columns";

type Items = Bill["items"];
const banned =
  /\b(?:discount|cash|change|total|subtotal|tip|tax|tender|balance|visa|mastercard|refund|deposit|coupon|paid|payment|debit|credit|service charge)\b/i;
function heading(text: string) {
  const h = text
    .split("\n")[0]
    .trim()
    .replace(/([A-Z])"S$/, "$1'S")
    .replace(/([A-Z])0(?=[A-Z])/g, "$1O");
  return h.length <= 85 &&
    /\p{L}{3}/u.test(h) &&
    !banned.test(h) &&
    !receiptNonMerchantText(h, text) &&
    !/@|https?:|\d{5}|\b(?:table|welcome|thank|order|receipt|invoice|copy|date|phone)\b/i.test(
      h,
    )
    ? h
    : null;
}
function stamp(t: string) {
  const s = t
    .replace(/([a-z]{3,9} +\d{1,2})\. +(20\d\d)/gi, "$1, $2")
    .replace(
      /\b(\d{1,2})([a-z0]{3})['’] *(\d\d)(?= +\d+:\d\d)/gi,
      (_, d, m, y) => d + " " + m.replace(/0/g, "O") + " 20" + y,
    )
    .replace(
      /(\d+:\d\d[^\n]{0,20})\b([a-z]{3})\.(\d\d)['’°](\d\d)\b/gi,
      "$1$2 $3 20$4",
    );
  const dates = getExplicitEvidenceDates(s);
  return dates.length === 1 ? dates[0] : null;
}
function product(
  name: string,
  value: number,
  quantity?: number,
): Items[number] | null {
  const title = name.trim();
  if (
    !/\p{L}/u.test(title) ||
    title.length > 160 ||
    banned.test(title) ||
    /[£€$%]|\d[.,]\d\d\b/.test(title) ||
    value <= 0
  )
    return null;
  return {
    description: title,
    amount: money(value),
    ...(quantity ? { quantity } : {}),
  };
}
function euro(p: Bill, t: string): Bill | null {
  if (
    p.currency !== "EUR" &&
    (p.currencyMentions.length || /[$£₱]|\b(?:USD|GBP|CAD|AUD|CHF)\b/i.test(t))
  )
    return null;
  return p.currency === "EUR"
    ? p
    : {
        ...p,
        currency: "EUR",
        currencyMentions: ["EUR"],
        currencySource: "receipt_location",
      };
}
// A quantity column may precede a line extension. Never multiply that
// extension again. Keep each occurrence and require the complete subtotal.
function register(p: Bill, t: string) {
  const end = [
    ...t.matchAll(
      /^(?:S(?:UB|U8) *TOTAL[: ]*\$?(\d+\.\d\d)\n)?(?:SALES +)?(?:TAX|TA>|TXTL)[: ]+\$?(\d+\.\d\d)\n(?:GRAND )?TOT[A]?L(?: DUE)?[: ]+\$?(\d+\.\d\d)$/gim,
    ),
  ];
  if (end.length !== 1) return null;
  const [_, sub, tax, due] = end[0],
    before = t.slice(0, end[0].index).trim().split("\n");
  const pay = minor(due),
    vat = minor(tax);
  if (sub && minor(sub) + vat !== pay) return null;
  const items: Items = [];
  let explicit = false;
  for (const original of before.reverse()) {
    const row = original
      .replace(/^1(?=[A-Z] )/, "1 ")
      .replace(/([A-Z]\.)0(?=\.[A-Z])/g, "$1O");
    if (!items.length && /^(?:Tota[|:]?:?|:)$/i.test(row)) continue;
    const sku = row.match(/^(.+?) +\$(\d*\.\d\d) +\[\d+\] +\$(\d+\.\d\d)$/);
    const q = row.match(/^([1-9]\d?)\.? +(.+?) +\$?(\d+\.\d\d)$/);
    if (!sku && !q) break;
    if (sku && minor(sku[2]) !== minor(sku[3])) return null;
    const item = sku
      ? product(sku[1], minor(sku[3]))
      : product(q![2], minor(q![3]), Number(q![1]));
    if (!item) return null;
    explicit ||= !!sku;
    items.unshift(item);
  }
  if (!items.length || sum(items) + vat !== pay) return null;
  const cash = t.match(
    /^CASH +\$?(\d+\.\d\d)\n(?:CHNG|CHANGE) +\$?(\d+\.\d\d)$/im,
  );
  if (!sub && (!cash || minor(cash[1]) - minor(cash[2]) !== pay)) return null;
  const date =
      stamp(t) ??
      usDay(t) ??
      (p.currency === "USD" && /^[(]\d{3}[)] \d{3}-\d{4}$/m.test(t)
        ? suggestedUSPurchaseDate(t, true)
        : null),
    h = heading(t);
  const merchant =
    h &&
    (!p.merchantName ||
      /\b(?:LLC|INC)\.?$/i.test(h) ||
      /\b(?:pay|bill|off|survey)\b/i.test(p.merchantName))
      ? h
      : p.merchantName;
  if (
    !explicit &&
    p.total &&
    p.billDate &&
    p.merchantName &&
    sum(p.items) === sum(items) &&
    p.items.length === items.length &&
    !/\n1[A-Z] |[A-Z]\.0\.[A-Z]/.test(t)
  )
    return null;
  return balanced({ ...p, billDate: p.billDate ?? date }, items, pay, {
    tax: vat,
    merchant: merchant ?? undefined,
    settled: !!(
      explicit &&
      sub &&
      p.billDate &&
      p.merchantName === h &&
      /^Cash \$/im.test(t)
    ),
  });
}
function french(p: Bill, t: string) {
  const end = t.match(/^Total à Payer: *(\d+[.,]\d\d) (?:EUR|UR|€)$/im);
  const header = t.match(/^Table\b.*$/im);
  if (!end || !header || !/^SIRET /im.test(t) || !/^TVA /im.test(t))
    return null;
  const body = t
    .slice(header.index! + header[0].length, end.index)
    .split(/^TVA /im)[0];
  const items: Items = [];
  let label = "";
  for (const row of body.trim().split("\n")) {
    const m = row.match(/^(.*?)(?:^| +)(\d+[.,]\d\d)$/);
    label = (label + " " + (m ? m[1] : row)).trim();
    if (!m) continue;
    const q = label.match(/^([1-9]) +(.+)$/);
    const item = product(
      q ? q[2] : label,
      minor(m[2]),
      q ? Number(q[1]) : undefined,
    );
    if (!item) return null;
    items.push(item);
    label = "";
  }
  const local = euro(p, t);
  if (!local || label) return null;
  return balanced(
    { ...local, billDate: p.billDate ?? stamp(t) },
    items,
    minor(end[1]),
    { merchant: heading(t) ?? undefined },
  );
}
function spanish(p: Bill, t: string) {
  const start = t.match(
    /^TOTAL PENDIENTE DE PAG[O0D]: *(\d+,\d\d)\n[^\n]*\nARTICULO PRECIO\nUND\n/im,
  );
  if (!start || !/^Madrid 28\d{3}$/im.test(t) || !/^N\. MESA:/im.test(t))
    return null;
  const rows = t
    .slice(start.index! + start[0].length)
    .split(/^NOTA /im)[0]
    .trim()
    .split("\n");
  const items: Items = [];
  for (let i = 0; i < rows.length; i += 2) {
    if (!/^\d+,\d\d$/.test(rows[i]) || !rows[i + 1]) return null;
    const q = rows[i + 1].match(/^([1-9]) (.+)$/);
    const item = product(
      (q ? q[2] : rows[i + 1]).replace(/([a-z])00\b/gi, "$1oo"),
      minor(rows[i]),
      q ? Number(q[1]) : undefined,
    );
    if (!item) return null;
    items.push(item);
  }
  const local = euro(p, t);
  if (!local) return null;
  return balanced(local, items, minor(start[1]), {
    merchant: heading(t) ?? undefined,
  });
}
export function anchoredTable(original: Bill): Bill {
  if (
    original.participants?.length ||
    original.splitAllocations?.length ||
    original.invoiceSuggestion ||
    original.disputedSaleDate
  )
    return original;
  let p =
    original.discount === "0.00" &&
    /^Discount Total: 0[.]00$/im.test(
      readLocalReceiptOcrText(original.receiptText) ?? "",
    )
      ? { ...original, discount: null }
      : original;
  const t =
    readLocalReceiptOcrText(p.receiptText)
      ?.trim()
      .replace(/^Discount Total: 0[.]00$/gim, "")
      .replace(/^Sub[.] Total:/gim, "Subtotal:") ?? "";
  if (
    p.currency === "MIXED" &&
    !p.currencyMentions.length &&
    p.currencyWarning?.startsWith("Currency is not shown") &&
    /^For Here$/im.test(t)
  ) {
    const location = inferReceiptLocationCurrency(t);
    if (location && !readPrintedReceiptCurrency(t, location.currency))
      p = {
        ...p,
        currency: location.currency,
        currencySource: "receipt_location",
        currencyWarning: null,
      };
  }
  if (
    p.checkedLayout ||
    !eligible(p, t) ||
    classifyUnsettledPurchaseDocument(t) ||
    p.currency === "MIXED" ||
    /\b(?:discount|deposit|coupon|gratuity|cashback)\b/i.test(t)
  )
    return original;
  return (
    leadingPrices(p, t) ??
    foodCourt(p, t) ??
    counter(p, t) ??
    columns(p, t) ??
    retail(p, t) ??
    british(p, t) ??
    twoColumns(p, t) ??
    register(p, t) ??
    french(p, t) ??
    spanish(p, t) ??
    storeHeader(original, t) ??
    original
  );
}

function retail(p: Bill, t: string) {
  if (
    p.currency !== "USD" ||
    !/^MANAGER[: ]/im.test(t) ||
    !/^ST# .*TR#/im.test(t) ||
    !p.total ||
    sum(p.items) <= 0 ||
    !p.tax ||
    sum(p.items) + minor(p.tax) !== minor(p.total)
  )
    return null;
  const merchant = heading(t)?.replace(/\*+$/, "");
  const date = suggestedUSPurchaseDate(t, true);
  if (
    !merchant ||
    !date ||
    !/^MANAGER /i.test(p.merchantName ?? "") ||
    p.billDate
  )
    return null;
  return {
    ...p,
    merchantName: merchant,
    billDate: date,
    requiresReview: true,
    itemAmountsNeedReview: true,
    checkedLayout: "suggestion" as const,
    confidence: 40,
  };
}

function british(p: Bill, t: string) {
  if (p.currency !== "GBP" || !t.includes("£")) return null;
  const service = t.match(
    /^Total Qty (\d+)\nSub Total\n£(\d+\.\d\d)\nService Charge\n\(([\d.]+)%\) £(\d+\.\d\d)\nTotal £(\d+\.\d\d)\nAmount Due £\5$/im,
  );
  if (service && /^London$/im.test(t)) {
    const parts = t.split(/^PRODUCT PRICE QTY TOTAL$/im);
    if (parts.length !== 2) return null;
    const items: Items = [];
    let count = 0;
    for (const row of parts[1].split(service[0])[0].trim().split("\n")) {
      const m = row.match(/^(.+) £(\d+\.?\d\d) (\d+) *£(\d+\.\d\d)$/);
      if (!m) {
        if (!items.length || !/^\p{L}[\p{L} ]{1,48}$/u.test(row)) return null;
        items[items.length - 1].description += " " + row;
        continue;
      }
      if (minor(m[2]) * Number(m[3]) !== minor(m[4])) return null;
      const i = product(m[1], minor(m[4]), Number(m[3]));
      if (!i) return null;
      items.push(i);
      count += Number(m[3]);
    }
    const day = t.match(
      /^Order Details[^\n]*? (\d\d)\/(\d\d)\/(20\d\d) \d\d:\d\d/im,
    );
    const iso = day && [day[3], day[2], day[1]].join("-");
    if (
      !iso ||
      !Number.isFinite(Date.parse(iso)) ||
      !new Date(iso).toISOString().startsWith(iso) ||
      count !== Number(service[1]) ||
      sum(items) !== minor(service[2]) ||
      Math.round((sum(items) * Number(service[3])) / 100) !== minor(service[4])
    )
      return null;
    return balanced(
      { ...p, billDate: p.billDate ?? iso, serviceCharge: null },
      items,
      minor(service[5]),
      { fee: minor(service[4]) },
    );
  }
  const sections = t.match(
    /^Total Fo+D £(\d+\.\d\d)\nTotal Drink [E£](\d+\.\d\d)\nAmount Due £(\d+\.\d\d)\nVat Reg No\.?(\d[\d ]*)$/im,
  );
  if (sections && sections[4] && /^CUSTOMER BILL$/im.test(t)) {
    const body = t.slice(0, sections.index).split(/^Drinks *=+$/im);
    if (
      body.length !== 2 ||
      minor(sections[1]) + minor(sections[2]) !== minor(sections[3])
    )
      return null;
    const items: Items = [];
    let drinks: number | null = null;
    const lines = body[1].trim().split("\n");
    for (let j = 0; j < lines.length; j++) {
      if (/^=+ .* =+$/.test(lines[j])) {
        drinks ??= sum(items);
        continue;
      }
      const m = lines[j].match(/^(\d+) (.+)$/);
      if (!m || !/^\d+\.\d\d$/.test(lines[j + 1])) return null;
      const i = product(
        m[2].replace(/^0(?=[a-z]{2})/, "O"),
        minor(lines[++j]),
        Number(m[1]),
      );
      if (!i) return null;
      items.push(i);
    }
    if (
      drinks !== minor(sections[2]) ||
      (p.tax && !sections[4].replace(/ /g, "").endsWith(String(Number(p.tax))))
    )
      return null;
    return balanced({ ...p, tax: null }, items, minor(sections[3]), {
      merchant: heading(t) ?? undefined,
    });
  }
  const balance = t.match(/^BALANCE DUE £(\d+\.\d\d)\nCard £\1$/im);
  if (!balance || !/^VAT No/im.test(t)) return null;
  const parts = t
    .slice(0, balance.index)
    .split(/^QTY DESCRIPTION PRICE AMOUNT$/im);
  if (parts.length !== 2) return null;
  const items: Items = [];
  for (const row of parts[1].trim().split("\n")) {
    const m = row.match(/^(\d+) *(.+) £(\d+\.\d\d) [E£](\d+[.,]\d\d) [A-Z]$/);
    if (!m || minor(m[3]) * Number(m[1]) !== minor(m[4])) return null;
    const i = product(m[2], minor(m[4]), Number(m[1]));
    if (!i) return null;
    items.push(i);
  }
  const h = t.match(/^([\p{L} ]{3,40})\n\1 .*plc\b/imu);
  if (!h || !/^CHANGE £0.00$/m.test(t) || !/^\w+ of ite\w+: \d+$/im.test(t))
    return null;
  // A VAT registration number can be mistaken for a tax extension.
  // Ignore it only when the priced basket already equals the card charge.
  if (
    p.tax &&
    (!/^VAT No[.]? *[0-9]{8,}$/im.test(t) || /^(?:tax|vat) +[£0-9]/im.test(t))
  )
    return null;
  return balanced({ ...p, tax: null }, items, minor(balance[1]), {
    merchant: h[1],
  });
}
function twoColumns(p: Bill, t: string) {
  const end = t.match(
    /^(\d+\.\d\d)\nSub Total\n(\d+\.\d\d)\nSales Tax\nTotal (\d+\.\d\d)\nTotal Due \3$/im,
  );
  if (!end) return null;
  const parts = t
    .slice(0, end.index)
    .split(/^Qty Description Amount\nPrice\n\*+ DINE-IN \*+$/im);
  if (parts.length !== 2) return null;
  const lines = parts[1]
    .trim()
    .replace(/(\d+\.\d\d) (\d+\.\d\d)$/gm, "$1\n$2")
    .split("\n");
  const items: Items = [];
  for (let j = 0; j < lines.length; j += 2) {
    const m = lines[j].match(/^(\d+) (.+) (\d+\.\d\d)$/);
    if (
      !m ||
      !/^\d+\.\d\d$/.test(lines[j + 1]) ||
      Number(m[1]) * minor(m[3]) !== minor(lines[j + 1])
    )
      return null;
    const i = product(m[2], minor(lines[j + 1]), Number(m[1]));
    if (!i) return null;
    items.push(i);
  }
  if (sum(items) !== minor(end[1])) return null;
  const h = heading(t);
  return balanced(
    { ...p, billDate: p.billDate ?? stamp(t) },
    items,
    minor(end[3]),
    {
      tax: minor(end[2]),
      merchant:
        h && t.split("\n")[1] === "Restaurant" ? h + " Restaurant" : undefined,
    },
  );
}
function columns(p: Bill, t: string) {
  const grid = t.match(
    /^Product Quantity Price Subtotal\n([\s\S]{1,5000}?)\nAmount\n(\d+\.\d\d)\nTotal \(([A-Z]{3})\)\n\2$/im,
  );
  if (grid && grid[3] === p.currency) {
    const items: Items = [];
    for (const row of grid[1].split("\n")) {
      const m = row.match(/^(.+?)(?: (\d+))? (\d+\.\d\d) (\d+\.\d\d)$/);
      if (!m || Number(m[2] ?? 1) * minor(m[3]) !== minor(m[4])) return null;
      const i = product(m[1], minor(m[4]), Number(m[2] ?? 1));
      if (!i) return null;
      items.push(i);
    }
    return balanced(p, items, minor(grid[2]));
  }
  if (p.currency !== "GBP") return null;
  const service = t.match(
    /^Item Total\n£ *(\d+\.\d\d)\nOptional Service Charge (\d+\.\d\d)%£ *(\d+\.\d\d)\nTotal (\d+\.\d\d)$/im,
  );
  if (service) {
    const items: Items = [],
      lines = t.slice(0, service.index).trim().split("\n");
    while (lines.length >= 2) {
      const m = lines[lines.length - 2].match(/^(\d+)x (.+?)(?: £)?$/i);
      if (!m || !/^\d+\.\d\d$/.test(lines.at(-1)!)) break;
      const i = product(m[2], minor(lines.pop()!), Number(m[1]));
      if (!i) return null;
      items.unshift(i);
      lines.pop();
    }
    const fee = minor(service[3]),
      sub = sum(items);
    if (Math.round((sub * minor(service[2])) / 10000) !== fee) return null;
    // Allow a disputed subtotal only as an editable suggestion when the
    // percentage, fee, full item sum and printed payable independently agree.
    const h = heading(t);
    return balanced(p, items, minor(service[4]), {
      fee,
      merchant:
        h && t.toLowerCase().includes("www." + h.toLowerCase() + ".")
          ? h
          : undefined,
    });
  }
  const sale = t.match(
    /^TOTAL TO PAY (\d+\.\d\d)\nCARD SALES £\1\nTotal Saving Today £(\d+\.\d\d)$/im,
  );
  if (sale) {
    const lines = t.slice(0, sale.index).trim().split("\n"),
      items: Items = [];
    let saved = 0;
    while (lines.length >= 2) {
      const m = lines[lines.length - 2].match(
        /^(.+) (\d+\.\d\d) NOW (\d+\.\d\d)$/,
      );
      const v = lines.at(-1)!.match(/^SAVING (\d+)P$/);
      if (!m || !v || minor(m[2]) - minor(m[3]) !== Number(v[1])) break;
      const i = product(m[1], minor(m[3]));
      if (!i) return null;
      items.unshift(i);
      saved += Number(v[1]);
      lines.splice(-2);
    }
    if (saved !== minor(sale[2])) return null;
    return balanced(p, items, minor(sale[1]), {
      merchant: heading(t) ?? undefined,
    });
  }
  const pairs = t.match(
    /^DATE [\d/]+\n£(\d+\.\d\d)\n(.+)\n\2 [£E](\d+\.\d\d)\nTOTAL £(\d+\.\d\d)$/im,
  );
  if (pairs && pairs[1] === pairs[3]) {
    const i = product(pairs[2], minor(pairs[1])),
      h = heading(t);
    if (i)
      return balanced(p, [i, { ...i }], minor(pairs[4]), {
        merchant:
          h && t.split("\n")[1] === "RESTAURANT"
            ? h + " Restaurant"
            : undefined,
      });
  }
  return null;
}
function usDay(t: string) {
  if (!/^\(\d{3}\) \d{3}-\d{4}$/m.test(t) || !/^Order Number:/im.test(t))
    return null;
  const d = t.match(/^(\d{1,2})\/(\d{1,2})\/(20\d\d) \d+:\d+:\d+ [AP]M$/im);
  if (!d) return null;
  return stamp(
    d[3] + "-" + d[1].padStart(2, "0") + "-" + d[2].padStart(2, "0"),
  );
}
function counter(p: Bill, t: string) {
  // Counter slips sometimes put the storefront below the card agreement.
  // A quoted modifier already included in the sole base price must stay
  // in raw evidence. Require matching subtotal, tax, tender and US address.
  const m = t.match(
    /^For Here\n(.+) \$(\d+\.\d\d)\n([^\n]+ \$\d+\.\d\d)\n[^\d\n]+\nSubtotal \$\2\nTax \$(\d+\.\d\d)\nTotal \$(\d+\.\d\d)\nVisa ending \d+ \$\5$/im,
  );
  const footer = t.match(
    /card issuer agreement\.\n([^\n]+)\n\d+ [^\n]+\n(?:[^\n]+\n)?[^\n]+, [A-Z]{2},? \d{5}\n\(\d{3}\)/i,
  );
  if (!m || !footer || p.currency !== "USD") return null;
  const i = product(m[1], minor(m[2])),
    h = heading(footer[1]);
  if (!i || !h) return null;
  const date = stamp(t.replace(/([A-Za-z]+ )O(\d, 20\d\d)/g, "$10$2"));
  return balanced({ ...p, billDate: p.billDate ?? date }, [i], minor(m[5]), {
    merchant: h,
    tax: minor(m[4]),
  });
}

// Rotated tables can interleave the price of one row and the name of
// the next. Ask for one local detail view only for recognizable headings.
export function tableWidth(p: Bill, t: string) {
  if (
    p.checkedLayout ||
    !eligible(p, t) ||
    classifyUnsettledPurchaseDocument(t)
  )
    return null;
  if (
    p.currency === "USD" &&
    /^NUMBER OF ITEMS \d+$/im.test(t) &&
    /^TOTAL TAX/im.test(t) &&
    /TENDER \d+\.\d\d/im.test(t)
  )
    return 1100;
  if (/^PVP IMPORTE$/im.test(t) && /^BASE IMPONIBLE /im.test(t)) return 1700;
  if (/^Qte Articles$/im.test(t) && /^Net A Payer \(Eur\)/im.test(t))
    return 1100;
  if (
    /^SUMME\(EUR\):/im.test(t) ||
    (/^ARTICULO Und\.IMPORTE$/im.test(t) && /Total Tiquet/i.test(t))
  )
    return 1700;
  return null;
}
export function pairedTable(p: Bill, t: string, other: string): Bill | null {
  if (
    !tableWidth(p, t) ||
    !eligible(p, other) ||
    classifyUnsettledPurchaseDocument(other) ||
    /\b(?:discount|coupon|deposit)\b/i.test(t + "\n" + other)
  )
    return null;
  if (p.currency === "USD" && /^NUMBER OF ITEMS /im.test(t))
    return grocery(p, t, other);
  const local = euro(p, t);
  if (!local) return null;
  if (/^PVP IMPORTE$/im.test(t)) return inclusiveColumns(local, t, other);
  const net = t.match(/^Net A Payer \(Eur\) (\d+\.\d\d)$/im);
  if (net) {
    const due = minor(net[1]),
      vat = other.match(/^(\d+\.\d\d) (\d+\.\d\d)\ntotal$/im);
    if (
      !vat ||
      minor(vat[1]) + minor(vat[2]) !== due ||
      !other.includes(net[1]) ||
      (p.total && minor(p.total) !== minor(vat[1]) && minor(p.total) !== due)
    )
      return null;
    const lines = t
      .split(/^Qte Articles\n/im)[1]
      ?.split(net[0])[0]
      .trim()
      .split("\n");
    const labels = other.split(/^Qte Articles\n/im)[1]?.split("\n");
    if (!lines || !labels) return null;
    const items: Items = [];
    for (let j = 0; j < lines.length; j += 2) {
      const prices = lines[j].match(/^(\d+\.\d\d)[^\d](\d+\.\d\d)$/);
      const q = lines[j + 1]?.match(/^(\d+) (.+)$/),
        alt = labels[j + 1]?.match(/^(\d+) (.+)$/);
      if (
        !prices ||
        !q ||
        !alt ||
        q[1] !== alt[1] ||
        Number(q[1]) * minor(prices[1]) !== minor(prices[2])
      )
        return null;
      const key = (s: string) => s.toLowerCase().replace(/ /g, "");
      if (key(q[2]) !== key(alt[2])) return null;
      const item = product(alt[2], minor(prices[2]), Number(q[1]));
      if (!item) return null;
      items.push(item);
    }
    const h = t.match(
      /^(SARL)\.? ([\p{L}-]+) (?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche) /imu,
    );
    const d = other.match(/\b(\d\d?) ma *i (20\d\d)\b/i);
    const date =
      d && new RegExp(d[1] + " ma *i " + d[2], "i").test(t)
        ? stamp(d[2] + "-05-" + d[1].padStart(2, "0"))
        : null;
    return balanced(
      { ...local, total: null, billDate: p.billDate ?? date },
      items,
      due,
      { merchant: h ? h[1] + " " + h[2] : undefined },
    );
  }
  const menu = t.match(/^SUMME\(EUR\): (\d+\.\d\d)$/im);
  if (menu) return codedMenu(local, t, other, minor(menu[1]));
  const ticket = t.match(/^Total Tiquet[^\d\n]*(\d+,\d\d)$/im);
  if (
    ticket &&
    other.includes(ticket[1] + "EUROS") &&
    /^IVA INCLUIDO$/im.test(other)
  ) {
    const rows = t
      .split(/^ARTICULO Und\.IMPORTE\n/im)[1]
      ?.split(ticket[0])[0]
      .trim()
      .split("\n");
    if (!rows || rows.length < 3 || rows.length > 160) return null;
    // Only use a majority spelling when repeated equal-price rows differ
    // by a single optical substitution and the detail view confirms it.
    const parsed = rows.map((r) => r.match(/^(.+?)-? 1 (\d+,\d\d)$/));
    const name = parsed
      .map((m) => m?.[1].replace(/(\p{L})0\b/gu, "$1O"))
      .find(
        (s) =>
          s &&
          parsed.filter((m) => m?.[1].replace(/(\p{L})0\b/gu, "$1O") === s)
            .length >
            rows.length / 2,
      );
    if (!name || !other.includes(name)) return null;
    const items: Items = [];
    for (const m of parsed) {
      if (
        !m ||
        m[2] !== parsed[0]?.[2] ||
        name.length !== m[1].length ||
        [...name].filter((c, j) => c !== m[1][j]).length > 1
      )
        return null;
      const i = product(name, minor(m[2]));
      if (!i) return null;
      items.push(i);
    }
    const d = t.match(/Fecha (\d\d)\.(\d\d)\.(20\d\d)/i);
    const date =
      d && other.includes(d[0]) ? stamp([d[3], d[2], d[1]].join("-")) : null;
    const h = heading(other),
      a = heading(t);
    return balanced(
      { ...local, billDate: p.billDate ?? date },
      items,
      minor(ticket[1]),
      {
        merchant:
          h &&
          a &&
          a.length === h.length &&
          [...a].filter((c, j) => c !== h[j]).length <= 1
            ? h
            : undefined,
      },
    );
  }
  return null;
}
function foodCourt(p: Bill, t: string) {
  const end = t.match(
    /^CASH (\d+\.\d\d)\nFOOD (\d+\.\d\d)\nTAX (\d+\.\d\d)\nPAYMENT \1$/im,
  );
  if (!end || !/^Chk# /im.test(t)) return null;
  const body = t.slice(0, end.index).split(/^For Here$/im)[1];
  if (!body) return null;
  const items: Items = [];
  for (const row of body.trim().split("\n")) {
    const m = row.match(/^(\d+) (.+) (\d+\.\d\d)$/);
    if (!m) {
      if (
        !items.length ||
        !/^\p{L}[\p{L} ]{1,40}$/u.test(row) ||
        banned.test(row)
      )
        return null;
      items[items.length - 1].description += " " + row;
      continue;
    }
    const i = product(m[2], minor(m[3]), Number(m[1]));
    if (!i) return null;
    items.push(i);
  }
  if (sum(items) !== minor(end[2])) return null;
  return balanced(p, items, minor(end[1]), {
    merchant: heading(t) ?? undefined,
    tax: minor(end[3]),
  });
}
function codedMenu(p: Bill, t: string, other: string, due: number) {
  // Recover an interleaved menu code from a neighboring line only when
  // both views agree on the products, charged extensions and total.
  const match = other.match(/^SUMME\(EUR\): (\d+\.\d[O0-9])$/im);
  if (!match || minor(match[1].replace("O", "0")) !== due) return null;
  const body = t.split(/^Datu\w: .*$/im)[1]?.split(/^SUMME\(/im)[0];
  if (!body) return null;
  const rows = body.trim().split("\n"),
    items: Items = [];
  for (let j = 0; j < rows.length; j++) {
    const a = rows[j],
      b = rows[j + 1] ?? "";
    const direct = a.match(/^(\d+) *x [A-Z\d]+ (.+) (\d+\.\d\d)$/i);
    const after = a.match(/^1 *x [A-Z\d]+ (\d+\.\d\d)$/i);
    const before = a.match(/^(.+) (\d+\.\d\d)$/);
    const multiple = a.match(/^(\d+) *x [A-Z\d]+ (.+)$/i),
      unit = b.match(/^(\d+)x (\d+\.\d\d) (\d+\.\d\d)$/i);
    let i: Items[number] | null;
    if (direct) i = product(direct[2], minor(direct[3]), Number(direct[1]));
    else if (after) {
      i = product(b, minor(after[1]), 1);
      j++;
    } else if (before && /^1 *x [A-Z\d]+$/i.test(b)) {
      i = product(before[1], minor(before[2]), 1);
      j++;
    } else if (
      multiple &&
      unit &&
      multiple[1] === unit[1] &&
      Number(unit[1]) * minor(unit[2]) === minor(unit[3])
    ) {
      i = product(multiple[2], minor(unit[3]), Number(unit[1]));
      j++;
    } else return null;
    if (!i || !other.includes(i.description) || !other.includes(i.amount!))
      return null;
    items.push(i);
  }
  const h = heading(t),
    a = t.split("\n")[1],
    b = other.split("\n")[1];
  const merchant =
    h &&
    h === heading(other) &&
    /^\p{L}{3,30}$/u.test(b) &&
    a.length === b.length &&
    [...a].filter((c, j) => c !== b[j]).length <= 1
      ? h + " " + b
      : undefined;
  return balanced(p, items, due, { merchant });
}
function inclusiveColumns(p: Bill, t: string, other: string) {
  // Spanish VAT-inclusive register. A clipped leading total digit may be
  // suggested only when the independent extensions AND tax recap agree.
  const end = t.match(
    /^BASE IMPONIBLE (\d+,\d\d)\nIMPUESTO \d+% (\d+,\d\d)\nTOTAL (\d+,\d\d)\nIMPUESTOS INCLUIDOS$/im,
  );
  const day = other.match(/FECHA: *(\d\d)\/(\d\d)\/(20\d\d)\b/i);
  if (
    !end ||
    !day ||
    !/^B\d{8}$/m.test(t) ||
    !/^.+ - \d{5} \p{L}+$/mu.test(t) ||
    !t.replace(/ /g, "").includes(day.slice(1).join("/"))
  )
    return null;
  const due = minor(end[1]) + minor(end[2]);
  if (
    !other.includes(end[1]) ||
    !other.includes(end[2]) ||
    !(
      due === minor(end[3]) ||
      (String(due).slice(1) === end[3].replace(",", "") && end[3].length >= 4)
    )
  )
    return null;
  const body = t.split(/^UDS DESCRIPCION\n/im)[1]?.split(end[0])[0];
  if (!body) return null;
  const lines = body
    .trim()
    .replace(/^([\p{L} ]+) (\d+,\d\d \d+,\d\d)$/gmu, "$1\n$2")
    .split("\n");
  const items: Items = [];
  while (lines.length) {
    const prices = lines.shift()!.match(/^(\d+,\d\d) (\d+,\d\d)$/);
    if (!prices) return null;
    const words: string[] = [];
    while (lines.length && !/^\d+,/.test(lines[0])) words.push(lines.shift()!);
    const label = words
      .filter(
        (w, k) =>
          !(
            w === "1" &&
            k === 1 &&
            prices[1] === prices[2] &&
            other.includes(
              "1 " + words[0].normalize("NFD").replace(/\p{M}/gu, ""),
            )
          ),
      )
      .join(" ")
      .match(/^(?:(\d+) )?(.+)$/);
    if (!label) return null;
    const q = Number(label[1] ?? 1);
    if (q * minor(prices[1]) !== minor(prices[2])) return null;
    const name = label[2]
      .split(" ")
      .map((word) => {
        const plain = word
          .normalize("NFD")
          .replace(/\p{M}/gu, "")
          .replace(/O0/g, "O");
        return !other.includes(word) && other.split(/\s+/).includes(plain)
          ? plain
          : word;
      })
      .join(" ");
    const i = product(name, minor(prices[2]), q);
    if (!i) return null;
    items.push(i);
  }
  const h = heading(other),
    base = heading(t);
  if (
    !h ||
    !base ||
    Math.abs(h.length - base.length) > 1 ||
    !h.split(" ").some((w) => w.length >= 4 && t.split("\n")[1].includes(w))
  )
    return null;
  return balanced(
    { ...p, billDate: p.billDate ?? stamp([day[3], day[2], day[1]].join("-")) },
    items,
    due,
    { merchant: h },
  );
}

// A repeated storefront followed by a store number is stronger evidence
// than the first product. Keep partial headers editable and routed online.
function storeHeader(p: Bill, t: string) {
  const lines = t.split("\n");
  const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]/gu, "");
  const branch = lines[2]?.match(/^(.+) #\d+$/);
  let name: string | null = null;
  if (branch && key(branch[1]) === key(lines[0] + " " + lines[1]))
    name = heading(branch[1]);
  else if (!p.merchantName && /^Dine In # \d+$/i.test(lines[1] ?? ""))
    name = heading(lines[0].replace(/ +#?\d{3,6}$/, ""));
  else if (
    /\b(?:km|urb)\b/i.test(p.merchantName ?? "") &&
    /^Factura /im.test(t)
  ) {
    const shop = lines
      .slice(0, 10)
      .find((l) => /^Restaurante +\p{L}/iu.test(l));
    if (shop) name = heading(shop);
  }
  return name && name !== p.merchantName
    ? {
        ...p,
        merchantName: name,
        requiresReview: true,
        confidence: Math.min(40, p.confidence),
      }
    : null;
}
// Grocery tills often put an offer such as "1 @ 2/ 3.00" above the
// purchased line. Count only tax-coded extensions. Check any readable
// offer against that extension, and require the independent item count.
function grocery(p: Bill, t: string, other: string) {
  const count = t.match(/^NUMBER OF ITEMS (\d+)$/im);
  const recap = other.match(
    /^SUBTOTAL(?: (\d+\.\d\d))?\nTOTAL TAX (\d+\.\d\d)\nTOTAL (\d+\.\d\d)\n(?:Visa|Mastercard) TENDER \3$/im,
  );
  const day = other.match(/^(\d\d)\/(\d\d)\/(\d\d)\n\d\d:\d\d:\d\d$/m);
  if (
    !count ||
    !recap ||
    !day ||
    Number(day[2]) <= 12 ||
    !t.includes(day[0]) ||
    !t.includes("TOTAL " + recap[3] + "\n") ||
    !other.includes(count[0]) ||
    !/^CASH CHANGE \.00$/im.test(t)
  )
    return null;
  const date = stamp("20" + day[3] + "-" + day[1] + "-" + day[2]);
  if (!date || (p.billDate && p.billDate.slice(0, 10) !== date)) return null;
  const items: Items = [];
  let label = "",
    offer: number | null = null;
  for (const row of other
    .split(day[0])[1]
    .split(recap[0])[0]
    .trim()
    .split("\n")) {
    const promo = row.match(/^1[@09©] +(\d+)\/(?: *(\d+\.\d\d))?$/);
    if (promo) {
      if (label || offer !== null || !Number(promo[1])) return null;
      offer = promo[2] ? minor(promo[2]) / Number(promo[1]) : null;
      continue;
    }
    const m = row.match(/^(?:(.+) +)?(\d*\.\d\d) +[A-Z]{1,2}$/);
    if (!m) {
      if (label || !/^\p{L}/u.test(row)) return null;
      label = row;
      continue;
    }
    if (offer !== null && offer !== minor(m[2])) return null;
    let title = [label, m[1]].filter(Boolean).join(" ");
    // A trailing run of zeros inside a word can come from a damaged
    // detail view. Keep the primary label only for a unique same-price row.
    if (/[A-Z]00+$/.test(title)) {
      const tokens = title.split(" ");
      tokens.pop();
      const initial = t.split("\n"),
        matches = initial.filter(
          (l, i) =>
            tokens.length >= 2 &&
            l.startsWith(tokens.join(" ") + " ") &&
            /^[A-Z ]+$/.test(l) &&
            initial[i + 1]?.startsWith(m[2] + " "),
        );
      if (matches.length === 1) title = matches[0];
    }
    const i = product(title, minor(m[2]), 1);
    if (!i) return null;
    items.push(i);
    label = "";
    offer = null;
  }
  const merchant = other
    .split("\n")
    .slice(0, 5)
    .map((l) => l.match(/^(.+) #\d+$/)?.[1])
    .find(Boolean);
  if (
    !merchant ||
    !t.toLowerCase().includes("at " + merchant.toLowerCase()) ||
    !heading(merchant) ||
    label ||
    offer !== null ||
    items.length !== Number(count[1]) ||
    (recap[1] && minor(recap[1]) !== sum(items))
  )
    return null;
  return balanced(
    { ...p, billDate: p.billDate ?? date },
    items,
    minor(recap[3]),
    { merchant, tax: minor(recap[2]) },
  );
}

// On narrow till rolls the right-hand price column may sort one line
// above the description. Validate quantities, extensions, tax and both
// payment readings together before exposing the reconstructed basket.
function leadingPrices(p: Bill, t: string) {
  const end = t.match(
    /^(\d+\.\d\d)\nCredit Card\n(\d+)\nTotal item sold:\n(\d+\.\d\d)\nSub Total:[ \n]+(\d+\.\d\d)\nGST Add [O0]n\n\1\nTotal:\n\1\nPay:$/im,
  );
  if (!end || p.currency !== "SGD" || !/^Singapore \d{6}$/im.test(t))
    return null;
  const head = t
    .slice(0, end.index)
    .trim()
    .split(/^.*\d{2}:\d{2}:\d{2}$/m);
  if (head.length !== 2) return null;
  const rows = head[1].trim().split("\n"),
    items: Items = [];
  let count = 0;
  while (rows.length) {
    let line = rows.shift()!,
      price = 0;
    if (/^\d+\.\d\d$/.test(line)) {
      price = minor(line);
      line = rows.shift() ?? "";
    } else {
      const inline = line.match(/^(.+) (\d+\.\d\d)$/);
      if (!inline) return null;
      line = inline[1];
      price = minor(inline[2]);
    }
    const m = line.match(/^(\d+) (.+)$/);
    if (!m) return null;
    const qty = Number(m[1]);
    let label = m[2];
    if (qty > 1) {
      if (price % qty !== 0) return null;
      const unit = money(price / qty);
      // An OCR glyph immediately before the exact unit price may be
      // a damaged @ sign. Never use this inference to change a charge.
      if (
        !label.endsWith(unit) ||
        !/ [@8e]$/.test(label.slice(0, -unit.length))
      )
        return null;
      label = label.slice(0, -unit.length - 1).trim();
    }
    const i = product(label, price, qty);
    if (!i) return null;
    // The compact editor displays only description and extension. Keep
    // the verified count there as well as in structured allocation data.
    if (qty > 1) {
      i.description = qty + " × " + i.description;
      i.unitPrice = money(price / qty);
    }
    items.push(i);
    count += qty;
  }
  if (count !== Number(end[2]) || sum(items) !== minor(end[3])) return null;
  const restored = balanced(p, items, minor(end[1]), { tax: minor(end[4]) });
  return restored;
}

export function excludeHeaderCharges(p: Bill): Bill {
  if (
    p.checkedLayout ||
    p.participants?.length ||
    p.splitAllocations?.length ||
    p.items.some((i) => i.participantIds?.length)
  )
    return p;
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  // A six-digit postal or registration number can be read as a money
  // amount by inserting a decimal point. Require the candidate's full
  // label and undivided digits to appear together above the item table.
  const boundary = t.search(/^(?:dish|item|qty|desc(?:ription)?|product)\b[^\n]{0,60}\b(?:price|rate|amount|total)\b/im);
  const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const prefix = boundary >= 0 ? " " + words(t.slice(0, boundary)) + " " : "";
  const body = boundary >= 0 ? " " + words(t.slice(boundary)) + " " : "";
  const items = p.items.filter((i) => {
    const s = i.description.trim();
    if (prefix && i.amount && /^\d{4,9}\.\d{2}$/.test(i.amount)) {
      const name = words(s);
      const literal = i.amount.replace(".", "");
      if (name.length >= 4 && prefix.includes(" " + name + " " + literal + " ") &&
          !body.includes(" " + name + " ")) return false;
    }

    if (
      /^(?:(?:GST|VAT|TIN) (?:REG )?(?:NO|NUMBER)|PAYMENT BY|QTY (?:ITEM|ITM)|[5S][0OU]BTOTAL)$/i.test(
        s,
      )
    )
      return false;
    if (/^Factura\b/i.test(s) && /^Factura [^\n]*: *\d{3,}$/im.test(t))
      return false;
    if (
      /^Singapore$/i.test(s) &&
      /^Singapore \d{6}$/im.test(t) &&
      i.amount &&
      t.toLowerCase().includes("singapore " + String(minor(i.amount)))
    )
      return false;
    if (
      /^For Reser\p{L}+[, ]+Please /iu.test(s) ||
      /\bStall\s*\d+ Cover:\d+$/i.test(s)
    )
      return false;
    return true;
  });
  return items.length === p.items.length
    ? p
    : {
        ...p,
        items,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(30, p.confidence),
      };
}
