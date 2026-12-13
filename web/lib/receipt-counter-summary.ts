import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { eligible, balanced, amount, sum } from "./receipt-checked-layout";
import { money } from "./receipt-balanced-columns";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";

const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
function timestamp(t: string) {
  const dates = new Set<string>();
  for (const m of t.matchAll(
    /\b(?:(\d\d?)\s*([a-z]{3})|([a-z]{3})\s*(\d\d?))[' ]+((?:20)?\d\d)\s+\d\d?:\d\d(?:\s*[ap]m)?\b/gi,
  )) {
    const month = months.indexOf((m[2] || m[3]).toLowerCase()) + 1;
    const day = Number(m[1] || m[4]),
      year = Number(m[5].length === 2 ? "20" + m[5] : m[5]);
    const d = new Date(Date.UTC(year, month - 1, day));
    if (month && d.getUTCDate() === day && d.getTime() <= Date.now() + 86400000)
      dates.add(d.toISOString());
  }
  return dates.size === 1 ? [...dates][0] : null;
}
const cents = (v: string) => (v.includes(".") ? amount(v) : Number(v) * 100);
function menuWord(s: string) {
  return s.replace(/\bAnerican(o?)\b/gi, (word) =>
    word[1] === "N" ? word.replace("N", "M") : word.replace("n", "m"),
  );
}
// A check number, department subtotal and tender can all look like items.
// Read back from the unique department boundary and require the printed
// subtotal and payable to agree independently, including the charge.
export function counterSummary(p: Bill): Bill {
  const raw = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (
    p.checkedLayout ||
    !p.requiresReview ||
    !eligible(p, raw) ||
    classifyUnsettledPurchaseDocument(raw) ||
    /\b(?:unpaid|overdue|discount|coupon|refund|void|deposit (?!:?[ $]*0\.00)|cash back)\b/i.test(
      raw.split(/^TENDER\nCard £[0-9.]+$/im)[0],
    )
  )
    return p;
  const local =
    zeroRatedGoods(p, raw) ??
    germanRegister(p, raw) ??
    inclusiveStock(p, raw) ??
    codedMenu(p, raw) ??
    comboMeal(p, raw) ??
    reversedCharges(p, raw) ??
    savingsTable(p, raw) ??
    stockTable(p, raw) ??
    unitTable(p, raw) ??
    departmentCharges(p, raw) ??
    regionalTable(p, raw) ??
    serviceTicket(p, raw);
  if (local) return local;
  const t = raw
    .replace(/\b0ct(?=[' ])/gi, "Oct")
    .replace(/^Subtota /gim, "Subtotal ")
    .replace(/^State Tax /gim, "Tax ")
    .replace(/^\d+:\d\d [AP]M\nTotal Due /gim, "Total ")
    .replace(/^(1 [A-Za-z0-9 ']+)\n(\d+\.\d\d)(?=\nSubtotal )/gim, "$1 $2")
    .replace(/\bTota1\b/gi, "Total")
    .replace(/^SLBTOTAL$/gim, "Subtotal")
    .replace(
      /^(\$?\d+(?:\.\d\d)?)\n(\*?tax|subtotal|(?:\d+% )?service charge)$/gim,
      "$2 $1",
    );
  const end = [
    ...t.matchAll(
      /^(?:amount paid|total(?: paid)?)\s*:?\s*\$?(\d{1,7}(?:\.\d\d)?)$/gim,
    ),
  ];
  if (end.length !== 1) return p;
  const pay = cents(end[0][1]);
  const before = t.slice(0, end[0].index).trim();
  const match = before.match(
    /^(Food|Subtotal)\s*:?\s*\$?(\d+(?:\.\d\d)?)\n(\*?tax|(?:\d+% )?service charge)\s*:?\s*\$?(\d+(?:\.\d\d)?)$/im,
  );
  if (!match || (match.index ?? 0) + match[0].length !== before.length)
    return p;
  const sub = cents(match[2]),
    charge = cents(match[4]),
    tax = /tax/i.test(match[3]);
  if (sub + charge !== pay || charge > sub || !sub) return p;
  const header = before.slice(0, match.index).trim();
  const start = header.search(
    /^.*(?:\d\d?:\d\d\s*[ap]m|\d{4}-\d\d-\d\d \d\d[.:]\d\d).*$/im,
  );
  if (start < 0) return p;
  const rows = header
    .slice(start)
    .split("\n")
    .slice(1)
    .filter((s) => !/^(?:TO GO|ID: [\d #]+)$/i.test(s));
  const items: Bill["items"] = [];
  for (let i = 0; i < rows.length; i++) {
    let row = rows[i];
    if (/^\d+\.\d\d$/.test(row) && /^(?:1 )?[a-z]/i.test(rows[i + 1] ?? ""))
      row = rows[++i] + " " + row;
    const m = row.match(
      /^(?:1 )?([\p{L}][^\n]{0,90}?) (\$?)(\d{1,7}(?:\.\d\d)?)$/u,
    );
    if (
      !m ||
      (!m[2] && !m[3].includes(".")) ||
      /^(?:total|tax|subtotal|cash|visa|chk|change|paid|balance)\b/i.test(m[1])
    )
      return p;
    const separateUnit = rows[i + 1] === "1";
    if (separateUnit) i++;
    // A till abbreviation sometimes has its long description printed below.
    // Require the initial letters to match before treating it as a modifier.
    if (
      /^[A-Z ]+$/.test(m[1]) &&
      /^[A-Z][a-z]+ [A-Za-z ]+$/.test(rows[i + 1] ?? "") &&
      /^[A-Z][a-z]+$/.test(rows[i + 2] ?? "")
    ) {
      const long = rows[i + 1] + " " + rows[i + 2];
      if (
        long
          .split(" ")
          .map((w) => w[0])
          .join("") ===
        m[1]
          .split(" ")
          .slice(0, -1)
          .map((w) => w[0])
          .join("")
      )
        i += 2;
    }
    items.push({
      description: menuWord(
        m[1].replace(/\b0ATS\b|\bSOURD0UGH\b/g, (w) => w.replace("0", "O")),
      ),
      quantity: separateUnit || row.startsWith("1 ") ? 1 : null,
      amount: money(cents(m[3])),
    });
  }
  if (items.length < 2 || sum(items) !== sub) return p;
  const top = t.split("\n"),
    venue = top[0].trim();
  const hotel = top.find(
    (s, i) =>
      i > 1 &&
      i < 9 &&
      s.startsWith(venue + " ") &&
      /hotel|resort/i.test(top.slice(1, i).join(" ")),
  );
  const merchant =
    tax &&
    /^Food$/i.test(match[1]) &&
    top[1] === p.merchantName &&
    /hotel|resort|regency/i.test(top[1]) &&
    /^[\p{L} &'’-]{3,50}$/u.test(venue)
      ? venue
      : hotel;
  const hk =
    /^HONG\s*KONG$/im.test(t) &&
    /\b(?:road|avenue|street|floor)\b/i.test(t) &&
    !/(?:USD|US\$|SGD|CAD|AUD|NZD)/i.test(t);
  const billDate = p.billDate ?? timestamp(t);
  if (!billDate) return p;
  return (
    balanced(
      { ...p, billDate, currency: hk ? "HKD" : p.currency },
      items,
      pay,
      { merchant, ...(tax ? { tax: charge } : { fee: charge }) },
    ) ?? p
  );
}

// Interpret short dates only in a jurisdiction-specific fiscal layout.
// Do not replace an existing or disputed date.
function localDay(t: string) {
  const hits = [
    ...t.matchAll(/\b(\d{1,2})[/-](\d{1,2})[/-]((?:20)?\d\d)\s+\d\d?:\d\d\b/g),
  ];
  if (hits.length !== 1) return null;
  const [, day, month, y] = hits[0],
    year = +(y.length === 2 ? "20" + y : y);
  const d = new Date(Date.UTC(year, +month - 1, +day));
  return d.getUTCDate() === +day &&
    d.getUTCMonth() + 1 === +month &&
    d.getTime() <= Date.now() + 86400000
    ? d.toISOString()
    : null;
}
function regionalTable(p: Bill, t: string): Bill | null {
  const date = localDay(t);
  if (!date || (p.billDate && p.billDate.slice(0, 10) !== date.slice(0, 10)))
    return null;
  const italian = t.match(
    /^EURO\n([\s\S]{1,1800}?)\nTOTALE EURO (\d+,\d\d)\nCONTANTI \2$/im,
  );
  if (
    italian &&
    /\bp\.?\s*iva\b/i.test(t) &&
    !/(?:USD|GBP|CHF|\$|£)/i.test(t)
  ) {
    const rows = italian[1].split("\n"),
      items: Bill["items"] = [];
    for (let i = 0; i < rows.length; i++) {
      let row = rows[i];
      if (/^\d+,\d\d$/.test(row)) row = rows[++i] + " " + row;
      const m = row.match(/^([+\p{L}][\p{L} '’+.-]{1,80}) (\d+,\d\d)$/u);
      if (!m) return null;
      items.push({
        description: m[1].replace(/\bACDUA\b/g, "ACQUA"),
        amount: money(amount(m[2])),
        quantity: null,
      });
    }
    return balanced(
      { ...p, billDate: date, currency: "EUR" },
      items,
      amount(italian[2]),
    );
  }
  return null;
}
function serviceTicket(p: Bill, t: string): Bill | null {
  const m = t.match(
    /^Trans#?:? *\d+\nDate: [^\n]+\n([\s\S]{1,1600}?)\nItem Total: \$(\d+\.\d\d)\nDeposit: \$0\.00\nSubtotal: \$\2\nTax: \$0\.00\nTotal *: \$\2$/im,
  );
  if (!m || !p.billDate) return null;
  const rows = m[1].split("\n"),
    items: Bill["items"] = [];
  for (let i = 0; i < rows.length; i += 2) {
    const line = rows[i + 1]?.match(/^(.{2,70}) \$(\d+\.\d\d)$/);
    if (!line || !/^\p{L}[\p{L}’'-]+ \p{Lu}\.?$/u.test(rows[i])) return null;
    items.push({ description: line[1], amount: line[2], quantity: null });
  }
  const heading = t.match(/^([^\n]{2,50} &)\n([^\n]{2,50})\n\d+ /);
  return balanced(p, items, amount(m[2]), {
    merchant: heading ? heading[1] + " " + heading[2] : undefined,
  });
}

// Some tills print an extended price above the label. Keep repeated SKUs,
// and independently verify the unit multiplication before using that price.
function stockTable(p: Bill, t: string): Bill | null {
  const m = t.match(
    /^Qty Price Total\nDescript\s*ion\n([\s\S]{1,2400}?)\nSubtotal\n(\d+\.\d\d)\nTax\n(\d+\.\d\d)\nTotal\n(\d+\.\d\d)$/im,
  );
  if (!m || !p.billDate) return null;
  const lines = m[1].split("\n"),
    items: Bill["items"] = [];
  for (let i = 0; i < lines.length; i += 3) {
    const row = lines
      .slice(i, i + 3)
      .join(" ")
      .match(
        /^\d{5,14} (\d{1,4}(?:\.\d{1,3})?) (\d+\.\d\d) (?:(\d+\.\d\d) )?([A-Za-z][A-Za-z &'.\d-]*?)(?: (\d+\.\d\d))?$/,
      );
    if (!row || !!row[3] === !!row[5]) return null;
    const q = Number(row[1]),
      value = row[3] || row[5];
    if (!q || Math.round(q * amount(row[2])) !== amount(value)) return null;
    items.push({
      description: row[4],
      quantity: Number.isInteger(q) ? q : null,
      amount: value,
    });
  }
  return sum(items) === amount(m[2])
    ? balanced(p, items, amount(m[4]), { tax: amount(m[3]) })
    : null;
}
function unitTable(p: Bill, t: string): Bill | null {
  const date = localDay(t);
  const m = t.match(
    /^EURO\n([\s\S]{1,1800}?)\n(?:#BANCO[^\n]*\n)?TOTALE EURO (\d+,\d{1,2})\nCONTANTI\s+(\d+,\d\d)$/im,
  );
  if (
    !m ||
    !date ||
    !/\bp\.?iva\b/i.test(t) ||
    /USD|GBP|CHF|\$|£/i.test(t) ||
    (p.billDate && p.billDate.slice(0, 10) !== date.slice(0, 10))
  )
    return null;
  const pay = amount(m[3]);
  if (Math.round(Number(m[2].replace(",", ".")) * 100) !== pay) return null;
  const rows = m[1].split("\n"),
    items: Bill["items"] = [];
  for (let i = 0; i < rows.length; i += 2) {
    const unit = rows[i].match(/^(\d+) X (\d+,\d\d)$/i),
      label = rows[i + 1]?.match(/^(.{2,90}) (\d+,\d\d)$/);
    if (
      !unit ||
      !label ||
      Number(unit[1]) * amount(unit[2]) !== amount(label[2])
    )
      return null;
    items.push({
      description: label[1],
      quantity: Number(unit[1]),
      amount: money(amount(label[2])),
    });
  }
  return balanced({ ...p, currency: "EUR", billDate: date }, items, pay);
}
function departmentCharges(p: Bill, t: string): Bill | null {
  // Department summaries repeat delivery and food. Only the independently
  // percentage-checked service charge and tax are additional.
  const m = t.match(
    /^([\s\S]{1,1600}?)\nF[O0]{2}[DO0] \$(\d+\.\d\d)\nGRAT\/ SVC CHG \$(\d+\.\d\d)\n(\d{1,2})% ([A-Z ]+SVC CHG) \$(\d+\.\d\d)\nTAX \$(\d+\.\d\d)\n\d+:\d\d [AP]M\nTOTAL DUE \$(\d+\.\d\d)$/im,
  );
  if (!m || !/\bCHK \d+ TBL\b/i.test(m[1])) return null;
  const rows = m[1].split("\n"),
    delivery = rows.pop()?.match(/^(.+ DELIVERY CHARGE) (\d+\.\d\d)$/i);
  if (
    !delivery ||
    delivery[2] !== m[3] ||
    Math.round((amount(m[2]) * Number(m[4])) / 100) !== amount(m[6])
  )
    return null;
  const date = p.billDate ?? timestamp(t);
  if (!date) return null;
  const items: Bill["items"] = [];
  while (rows.length) {
    const row = rows.pop()!.match(/^1 (.+) (\d+\.\d\d)$/);
    if (!row) break;
    items.unshift({
      description: menuWord(row[1]),
      quantity: 1,
      amount: row[2],
    });
  }
  if (
    sum(items) !== amount(m[2]) ||
    (p.serviceCharge &&
      p.serviceCharge !== delivery[2] &&
      p.serviceCharge !== m[6])
  )
    return null;
  items.push(
    { description: delivery[1], quantity: null, amount: delivery[2] },
    { description: m[4] + "% " + m[5], quantity: null, amount: m[6] },
  );
  return balanced(
    { ...p, billDate: date, serviceCharge: null },
    items,
    amount(m[8]),
    { tax: amount(m[7]) },
  );
}

function savingsTable(p: Bill, t: string): Bill | null {
  const m = t.match(
    /^SUBTOTAL (\d+\.\d\d)\n(T\d)- \1 @ ([\d.]+)% TAX (\d+\.\d\d)\nTOTAL \$(\d+\.\d\d)\n(?:AMEX|VISA|CASH|MASTERCARD) \5$/im,
  );
  if (
    !m ||
    !p.billDate ||
    Math.round((amount(m[1]) * Number(m[3])) / 100) !== amount(m[4])
  )
    return null;
  const rows = t.slice(0, m.index).trim().split("\n"),
    items: Bill["items"] = [];
  while (rows.length) {
    const saving = rows[rows.length - 1].match(
      /^Ite[mn]Pri\s*ce (\d+\.\d\d) YouSave (\d+\.\d\d)$/i,
    );
    if (!saving) break;
    rows.pop();
    let row = rows.pop() ?? "";
    if (/ \d{6,}\)$/.test(row) && /^\d+ C /.test(rows.at(-1) ?? ""))
      row = row.replace(/\)$/, "") + rows.pop();
    const sale = row.match(/^(.+?) \d{7,16} C (\d+\.\d\d) (T\d)$/);
    if (
      !sale ||
      sale[3] !== m[2] ||
      amount(saving[1]) - amount(saving[2]) !== amount(sale[2])
    )
      return null;
    items.unshift({ description: sale[1], amount: sale[2], quantity: 1 });
  }
  const thanks = t.match(/^THANK YOU FOR SHOPPING AT (.+)$/im)?.[1];
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (
    items.length < 2 ||
    sum(items) !== amount(m[1]) ||
    !thanks ||
    key(thanks) !== key(rows[0])
  )
    return null;
  return balanced(p, items, amount(m[5]), {
    merchant: thanks,
    tax: amount(m[4]),
  });
}

// VAT-inclusive UK shop tickets print quantities and extended prices beside
// barcodes, with the human label below. VAT is already inside these prices.
function inclusiveStock(p: Bill, t: string): Bill | null {
  const m = t.match(
    /^Sales\n([\s\S]{1,2500}?)\nTOTAL\nSUB TOTAL £(\d+\.\d\d)\nVAT £(\d+\.\d\d)\nTOTAL £(\d+\.\d\d)\nTENDER\nCard £\4$/im,
  );
  if (
    !m ||
    !p.billDate ||
    p.currency !== "GBP" ||
    amount(m[2]) + amount(m[3]) !== amount(m[4]) ||
    (p.tax && amount(p.tax) !== amount(m[3]))
  )
    return null;
  const rows = m[1].split("\n"),
    items: Bill["items"] = [];
  for (let i = 0; i < rows.length; i += 2) {
    const line = rows[i].match(/^\d{6,16} (\d+) £(\d+\.\d\d)$/);
    if (!line || !rows[i + 1] || amount(line[2]) % Number(line[1])) return null;
    items.push({
      description: rows[i + 1],
      amount: line[2],
      quantity: Number(line[1]),
    });
  }
  return balanced({ ...p, tax: null }, items, amount(m[4]));
}
function codedMenu(p: Bill, t: string): Bill | null {
  const m = t.match(
    /^Pax: *\d+\n([\s\S]{1,1800}?)\nSUBTTL\n(\d+) *\.(\d\d)\n(\d+)% SVC CHG (\d+\.\d\d)\n(\d+)% GST (\d+\.\d\d)\nTOTAL (\d+\.\d\d)\nCASH (\d+\.\d\d)\nCHANGE (\d+\.\d\d)$/im,
  );
  const date = localDay(t);
  if (
    !m ||
    !date ||
    p.billDate ||
    !/^GST Reg No\. *\d{2}-\d{7}-[A-Z]$/im.test(t) ||
    !/^Tel: *[36]\d{3} \d{4}$/im.test(t) ||
    /USD|MYR|AUD|HKD/i.test(t)
  )
    return null;
  const sub = Number(m[2] + m[3]),
    fee = amount(m[5]),
    tax = amount(m[7]),
    pay = amount(m[8]);
  if (
    Math.round((sub * Number(m[4])) / 100) !== fee ||
    Math.round(((sub + fee) * Number(m[6])) / 100) !== tax ||
    ![pay, Math.round(pay / 5) * 5].includes(amount(m[9]) - amount(m[10]))
  )
    return null;
  const items: Bill["items"] = [];
  for (const row of m[1]
    .replace(/\n(?:1 )?(?=\d+\.\d\d$)/gm, " ")
    .split("\n")) {
    const line = row.match(/^(?:1 )?(\(\d+\) *.+) (\d+\.\d\d)$/);
    if (!line) return null;
    items.push({ description: line[1], amount: line[2], quantity: null });
  }
  return sum(items) === sub
    ? balanced({ ...p, currency: "SGD", billDate: date }, items, pay, {
        fee,
        tax,
      })
    : null;
}
function comboMeal(p: Bill, t: string): Bill | null {
  const merchant = t.match(/^Wel+come To (.{2,45})$/im);
  if (!merchant || !/^Order Number: *\d+/im.test(t)) return null;
  const card = t.match(
    /^1 (.+) (\d+\.\d\d)\n(?:\* [^\n$]{1,65}\n){1,15}Tax (\d+\.\d\d)\nGrand Total (\d+\.\d\d)\nCredit C?ard \4$/im,
  );
  if (
    card &&
    p.billDate &&
    !/\d+\.\d\d/.test(card[0].split("\n").slice(1, -3).join(" "))
  )
    return balanced(
      p,
      [{ description: card[1], quantity: 1, amount: card[2] }],
      amount(card[4]),
      { merchant: merchant[1], tax: amount(card[3]) },
    );
  const cash = t.match(
    /^Order Number: *\d+\n(\d+\.\d\d)\n1 ([^\n]*Meal[^\n]*)\n(?:[a-z -]{2,45}\n){1,10}\$\1\nSub\. Total:\n\$(\d+\.\d\d)\nTax:\n\$(\d+\.\d\d)\nTotal:\n\$(\d+\.\d\d)\nChange\n\$(\d+\.\d\d)\nCash$/im,
  );
  if (
    !cash ||
    amount(cash[6]) - amount(cash[5]) !== amount(cash[4]) ||
    !/^.+, [A-Z]{2};?\n\(\d{3}\) \d{3}-\d{4}/m.test(t)
  )
    return null;
  const stamp = t.match(/^(\d\d?)\/(\d\d?)\/(20\d\d) \d+:\d+:\d+ [AP]M$/m);
  if (!stamp) return null;
  const date = localDay(stamp[2] + "/" + stamp[1] + "/" + stamp[3] + " 12:00");
  if (!date || (p.billDate && p.billDate.slice(0, 10) !== date.slice(0, 10)))
    return null;
  return balanced(
    { ...p, billDate: date },
    [{ description: cash[2], amount: cash[1], quantity: 1 }],
    amount(cash[4]),
    { merchant: merchant[1], tax: amount(cash[3]) },
  );
}
function reversedCharges(p: Bill, t: string): Bill | null {
  const m = t.match(
    /^(\d+\.\d\d)\nSubtotal\n(\d+\.\d\d)\nTax\n(\d+\.\d\d)\n(Surcharge [^\n]+)\n(\d+\.\d\d)\nTotal\nBalance Due \5$/im,
  );
  if (!m || !p.billDate || (p.tax && p.tax !== m[2] && p.tax !== m[3]))
    return null;
  const rows = t.slice(0, m.index).trim().split("\n"),
    items: Bill["items"] = [];
  while (rows.length >= 2 && /^\d+\.\d\d$/.test(rows[rows.length - 2])) {
    const description = rows.pop()!;
    items.unshift({
      description: description.replace(/\bSkiny\b/gi, "Skinny"),
      amount: rows.pop()!,
      quantity: null,
    });
  }
  if (sum(items) !== amount(m[1])) return null;
  items.push({ description: m[4], amount: m[3], quantity: null });
  return balanced({ ...p, tax: null }, items, amount(m[5]), {
    tax: amount(m[2]),
    merchant: p.merchantName?.replace(/'5\b/g, "'S"),
  });
}

export function needsCounterView(p: Bill, t: string) {
  return (
    p.requiresReview &&
    !p.checkedLayout &&
    !p.total &&
    eligible(p, t.replace(/\bvoid where\s+prohibi\s*ted\b/gi, "")) &&
    !classifyUnsettledPurchaseDocument(t) &&
    (hasServiceExtension(t) ||
      (p.currency === "GBP" &&
        /VAT\s+Reg No/i.test(t) &&
        /Service \(/i.test(t)) ||
      (p.currency === "MYR" &&
        /^Tax Receipt$/im.test(t) &&
        /Srv Chg/i.test(t)) ||
      (/SIMPLIFIED TAX INVOICE/i.test(t) &&
        t.includes("(RM)") &&
        t.includes("GST SUMMARY")) ||
      (/^Rec\.Gratuity/im.test(t) &&
        /^Grand Total/im.test(t) &&
        p.currency === "GBP") ||
      (/Round Adjust/i.test(t) && /^Singapore \d{6}/im.test(t)) ||
      (/^Eat In$/im.test(t) && /VAT # 4[\d ]+/i.test(t)))
  );
}
export function pairedCounter(p: Bill, raw: string, t: string): Bill | null {
  if (
    !needsCounterView(p, raw) ||
    t.length > 30000 ||
    classifyUnsettledPurchaseDocument(t) ||
    /\b(?:refund|discount applied|reversal|cancelled)\b/i.test(t)
  )
    return null;
  const register =
    serviceExtension(p, raw, t) ??
    inclusiveMenu(p, raw, t) ??
    roundedRegister(p, raw, t) ??
    discountedStock(p, raw, t);
  if (register) return register;
  // Use a second local rendering to separate currency glyphs from prices.
  // A peeled leading digit must also have an independently printed price.
  const uk = t.match(
    /^Date: [^\n]+\n([\s\S]{1,2200}?)\nSub-Tota *l\nRec\.Gratuity [£L](\d+\.\d\d)\n[£L](\d+\.\d\d)\nGrand Total\n[£c]?(\d+\.\d\d)$/im,
  );
  if (
    uk &&
    p.currency === "GBP" &&
    p.billDate &&
    raw.includes(uk[2]) &&
    raw.includes(uk[3])
  ) {
    const lines = uk[1].split("\n"),
      items: Bill["items"] = [];
    for (let i = 0; i < lines.length; i += 2) {
      const label = lines[i].match(/^(.+?)(?: (\d+))?$/),
        price = lines[i + 1]?.match(/^(?:(\d+) )?[£LR&]?(\d+\.\d\d)$/);
      if (!label || !price || (label[2] && price[1])) return null;
      let value = price[2];
      if (
        /^2\d\.\d\d$/.test(value) &&
        !raw.includes(value) &&
        raw.includes("R" + value.slice(1))
      )
        value = value.slice(1);
      items.push({
        description: label[1].replace(/(\p{L}{4}) ing\b/gu, "$1ing"),
        amount: value,
        quantity: Number(label[2] || price[1]) || null,
      });
    }
    if (sum(items) !== amount(uk[2])) return null;
    const vat = t.match(/^VAT NUMBER (\d{8,12})$/im);
    if (
      p.tax &&
      (!vat ||
        !vat[1].endsWith(String(amount(p.tax))) ||
        amount(p.tax) <= amount(uk[4]))
    )
      return null;
    const repeated = t
      .split("\n")
      .find(
        (s) =>
          s.length >= 4 &&
          p.merchantName?.startsWith(s + " (") &&
          raw.split("\n").includes(s),
      );
    return balanced({ ...p, tax: null }, items, amount(uk[4]), {
      fee: amount(uk[3]),
      merchant: repeated,
    });
  }
  const sg = t.match(
    /^Cashier:[^\n]*\n([\s\S]{1,1500}?)\nSub-Total (\d+\.\d\d)\n(\d+)% GST (\d+\.\d\d)\nRound Adjust (0\.0\d)\n\d+:\d+ TOTAL (\d+\.\d\d)$/im,
  );
  if (
    sg &&
    p.currency === "SGD" &&
    !p.billDate &&
    raw.includes(sg[6]) &&
    raw.includes(sg[4]) &&
    Math.round((amount(sg[2]) * Number(sg[3])) / 100) === amount(sg[4])
  ) {
    const date = localDay(t),
      merchant = t.match(/^([^\n]+)\nRestaurant\n\d+ [^\n]+Road$/im)?.[1];
    if (!date || !merchant || !raw.includes(merchant)) return null;
    const items: Bill["items"] = [];
    for (const row of sg[1].split("\n")) {
      const m = row.match(/^(?:(\d+) )?(.+) (\d+\.\d\d)$/);
      if (!m) return null;
      items.push({
        description: m[2],
        quantity: m[1] ? Number(m[1]) : null,
        amount: m[3],
      });
    }
    if (sum(items) !== amount(sg[2])) return null;
    return balanced({ ...p, billDate: date }, items, amount(sg[6]), {
      merchant: merchant + " Restaurant",
      tax: amount(sg[4]),
      round: amount(sg[5]),
    });
  }
  const za = t.match(
    /^(?:[A-Z]\n)?([^\n]+)\n([^\n]+)\nTel: 0[1-9][\d ]+\nVAT # (4[\d ]+)\n[^\n]+\nTbl [^\n]+\n([^\n]+)\nEat In\n([\s\S]{1,1400}?)\n\d+:\d+ Total (\d+\.\d\d)$/im,
  );
  if (
    za &&
    !p.billDate &&
    za[3].replace(/ /g, "").length === 10 &&
    raw.includes(za[6]) &&
    raw.includes(za[1]) &&
    raw.includes(za[2])
  ) {
    const date = timestamp(za[4].replace(/(\d)0ct/i, "$1Oct"));
    if (!date) return null;
    const items: Bill["items"] = [];
    for (const row of za[5].split("\n")) {
      const m = row.match(/^(\d+) (.+?)(?: @ (\d+\.\d\d))? (\d+\.\d\d)$/);
      if (
        !m ||
        (Number(m[1]) > 1 && !m[3]) ||
        (m[3] && amount(m[3]) * Number(m[1]) !== amount(m[4]))
      )
        return null;
      const description = m[2]
        .replace(/(\d)m1\b/g, "$1ml")
        .replace(/\bDb1\b/gi, "Dbl");
      items.push({ description, quantity: Number(m[1]), amount: m[4] });
    }
    return balanced(
      { ...p, billDate: date, currency: "ZAR" },
      items,
      amount(za[6]),
      { merchant: za[1] + " " + za[2] },
    );
  }
  return null;
}

function zeroRatedGoods(p: Bill, t: string): Bill | null {
  const m = t.match(
    /^Price Tax Tax Code\n([\s\S]{1,1800}?)\n"?Total Qty: (\d+)\.00 (\d+\.\d\d)\nTotal Includes GST 0% \3\nCustomer's Payment\nCash (\d+\.\d\d)\nChange (\d+\.\d\d)$/im,
  );
  if (
    !m ||
    p.currency !== "MYR" ||
    !p.billDate ||
    !t.includes("Amount (RM)") ||
    amount(m[4]) - amount(m[5]) !== amount(m[3])
  )
    return null;
  const rows = m[1].split("\n"),
    items: Bill["items"] = [];
  for (let i = 0; i < rows.length; i += 2) {
    const line = rows[i + 1]?.match(
      /^(?:1 )?1 [A-Z]+ (\d+\.?\d*) (\d+\.\d\d) \2 ZR\w$/,
    );
    if (!line || line[1].replace(".", "") !== line[2].replace(".", ""))
      return null;
    items.push({ description: rows[i], amount: line[2], quantity: 1 });
  }
  return items.length === Number(m[2])
    ? balanced(p, items, amount(m[3]))
    : null;
}
function germanRegister(p: Bill, t: string): Bill | null {
  const heading = t.match(/^([^\n]+)\n([A-Za-zäöüÄÖÜß ]+ GmbH)\n[^\n]*\d+/);
  if (
    !heading ||
    heading[1] !== p.merchantName ||
    p.currency !== "EUR" ||
    !p.billDate ||
    !p.total ||
    !/^MWSt /im.test(t) ||
    !/^Bar \d+,\d\d$/im.test(t)
  )
    return null;
  const items = p.items.map((i) => ({
    ...i,
    description: i.description.replace(/(\d,\d)1$/, (s, v) =>
      /bier|wein|wasser|saft/i.test(i.description) ? v + "l" : s,
    ),
  }));
  return balanced(p, items, amount(p.total), {
    merchant:
      heading[1] + " " + heading[2].replace(/Gastronom ie/i, "Gastronomie"),
  });
}

// A second rendering can distinguish a rounded cash total from the pre-round
// total. Verify the two rates, the printed adjustment and all product prices.
function roundedRegister(p: Bill, raw: string, other: string): Bill | null {
  if (
    p.currency !== "MYR" ||
    !p.billDate ||
    !/^Tax Receipt$/im.test(raw) ||
    !/^GST ID:/im.test(other)
  )
    return null;
  const m = raw
    .replace(/^(\d+\.\d\d)\n(\d+% Srv Chg)$/im, "$2 $1")
    .match(
      /EAT IN\n([\s\S]{1,1400}?)\n(\d+\.\d\d)\nSubtotal\n(\d+)% Srv Chg (\d+\.\d\d)\nGST G(\d+)% (\d+\.\d\d)\nTotal: (\d+\.\d\d)\n(0\.0\d)\n/i,
    );
  const due = other.match(
    /^Total: (\d+\.\d\d)\n(0\.0\d)\nTotal (\d+\.\d\d)$/im,
  );
  if (!m || !due || due[1] !== m[7] || due[2] !== m[8]) return null;
  const sub = amount(m[2]),
    fee = amount(m[4]),
    tax = amount(m[6]),
    round = amount(m[8]),
    pay = amount(due[3]);
  if (
    Math.round((sub * Number(m[3])) / 100) !== fee ||
    (Math.round(((sub + fee) * Number(m[5])) / 100) !== tax &&
      !printedTaxSummary(raw, other, sub + fee, tax)) ||
    sub + fee + tax !== amount(m[7]) ||
    Math.round(amount(m[7]) / 5) * 5 !== pay ||
    amount(m[7]) + round !== pay
  )
    return null;
  const items: Bill["items"] = [];
  for (const row of m[1].split("\n")) {
    if (row === "1") continue;
    const match = row.match(/^(.+) (\d+\.\d\d) S$/);
    if (!match || !other.includes(match[2] + " S")) return null;
    items.push({ description: match[1], quantity: null, amount: match[2] });
  }
  return sum(items) === sub
    ? balanced(p, items, pay, { fee, tax, round })
    : null;
}
function discountedStock(p: Bill, raw: string, t: string): Bill | null {
  if (
    !p.billDate ||
    !raw.includes("(RM)") ||
    !t.includes("GST SUMMARY") ||
    !t.includes("SIMPLIFIED TAXINVOICE")
  )
    return null;
  const m = t.match(
    /^\(R.\)\n([\s\S]{1,1800}?)\n(\d+\.\d\d)\nTotal Qty\. *:\nSUB-TOTAL\. \(EX\) \2\nTOTAL TAX (\d+\.\d\d)\nROUNDING 0.00\nTOTAL (\d+\.\d\d)\nCASH \4\nCHANGE 0.00$/im,
  );
  if (!m || !raw.includes(m[4]) || !raw.includes(m[3])) return null;
  const rows = m[1].split("\n"),
    items: Bill["items"] = [];
  for (let i = 0; i < rows.length; i++) {
    const line = rows[i].match(
      /^(\d{4,14}) (?:(\d+) )?\d+[.,]\d\d \d+[.,]\d\d (\d+\.\d\d) *[+*]$/,
    );
    if (!line || !raw.includes(line[1]) || !rows[i + 1]?.startsWith("-"))
      return null;
    let label = rows[++i].replace(/^- */, "");
    while (i + 1 < rows.length && /^[A-Z ]{1,32}$/.test(rows[i + 1]))
      label += " " + rows[++i];
    items.push({
      description: line[1] + " " + label,
      quantity: line[2] ? Number(line[2]) : null,
      amount: line[3],
    });
  }
  const heading = t.split("\n")[0];
  if (!/^[A-Z &.]{4,64}$/.test(heading)) return null;
  const name = heading.replace(/ E (?=[A-Z]+$)/, " & ");
  return sum(items) === amount(m[2])
    ? balanced({ ...p, currency: "MYR" }, items, amount(m[4]), {
        merchant: name,
        tax: amount(m[3]),
      })
    : null;
}

// A central crop is useful when the same narrow glyph is read as I, l,
// or T across stock labels. Only change plain words with corroboration
// on distinct rows. Never rewrite a product number or unit.
export function stockNeedsCrop(p: Bill) {
  return (
    p.checkedLayout === "suggestion" &&
    p.currency === "GBP" &&
    p.items.length >= 2 &&
    /^Sales$/m.test(readLocalReceiptOcrText(p.receiptText) ?? "") &&
    p.items.some((i) =>
      /\b[A-Z][a-z]+I\b|\b[A-Z][IT]{3,}\b/.test(i.description),
    )
  );
}
export function stockSpelling(p: Bill, other: string): Bill {
  if (!stockNeedsCrop(p) || !p.total || !other.includes("Card £" + p.total))
    return p;
  const raw = readLocalReceiptOcrText(p.receiptText) ?? "";
  const labels = (t: string) =>
    new Map(
      [...t.matchAll(/^(\d{6,16} \d+ £\d+\.\d\d)\n([^\n]+)$/gm)].map((m) => [
        m[1],
        m[2],
      ]),
    );
  const a = labels(raw),
    b = labels(other);
  if (
    a.size !== p.items.length ||
    b.size !== a.size ||
    [...a.keys()].some((k) => !b.has(k))
  )
    return p;
  const shape = (s: string) => s.toLowerCase().replace(/[ilt]/g, "l");
  const candidates = new Map<string, Map<string, Set<string>>>();
  for (const [id, label] of [...a, ...b])
    for (const w of label.split(" ")) {
      if (!/^[A-Z][a-z]{3,}$/.test(w)) continue;
      const key = shape(w),
        words = candidates.get(key) ?? new Map<string, Set<string>>(),
        ids = words.get(w) ?? new Set<string>();
      ids.add(id);
      words.set(w, ids);
      candidates.set(key, words);
    }
  const items = p.items.map((i) => ({
    ...i,
    description: i.description.replace(/\b[A-Z][A-Za-z]{3,}\b/g, (w) => {
      const words = candidates.get(shape(w));
      if (!words || words.size !== 1 || !/[IT]$/.test(w)) return w;
      const [[word, ids]] = [...words];
      return ids.size >= 2 && /[il]$/.test(word) ? word : w;
    }),
  }));
  return items.some((i, j) => i.description !== p.items[j].description)
    ? { ...p, items }
    : p;
}

// Some tills round tax per product. Require the printed taxable base and
// charge together in both summaries and limit drift to a few cents.
function printedTaxSummary(a: string, b: string, base: number, tax: number) {
  const match = (t: string) =>
    [...t.matchAll(/GST [G@](\d+)%: *(\d+\.\d\d) (\d+\.\d\d)/gi)].some(
      (m) =>
        amount(m[2]) === base &&
        amount(m[3]) === tax &&
        Math.abs(Math.round((base * Number(m[1])) / 100) - tax) <= 2,
    );
  const ordered = (t: string) =>
    t.replace(/^(\d+\.\d\d)\/?\n(S=GST [G@]\d+%: *\d+\.\d\d)$/gim, "$2 $1");
  return match(ordered(a)) && match(ordered(b));
}

// Never multiply an already extended price a second time. A damaged pound
// sign can resemble a leading digit. Only remove it when the two readings
// disagree on that digit and the independent subtotal closes exactly.
function inclusiveMenu(p: Bill, raw: string, t: string): Bill | null {
  if (p.currency !== "GBP" || !p.billDate) return null;
  const m = t.match(
    /\n(\d+x[^\n]+\n(?:\d+x[^\n]+\n){1,30})S(?:u)?btotal: £(\d+\.\d\d)\nService [^\n]*?(\d+\.\d\d)%\): £(\d+)[:.](\d\d)\nTotal:\nVAT [^\n]*[if]ncluded in total:[^\n]*\nT.nd.red: [E£](\d+\.\d\d)\nCh.nge: [E£](\d+\.\d\d)\nCash:\n£(\d+\.\d\d)/i,
  );
  if (!m || !raw.includes(m[2])) return null;
  const sub = amount(m[2]),
    fee = Number(m[4] + m[5]),
    pay = amount(m[8]);
  if (
    Math.round((sub * Number(m[3])) / 100) !== fee ||
    amount(m[6]) - amount(m[7]) !== pay ||
    sub + fee !== pay
  )
    return null;
  const items: Bill["items"] = [];
  for (const row of m[1].trim().split("\n")) {
    const line = row.match(/^(\d+)x *(.+?) ([£E]?)(\d+)[.,](\d\d)$/i);
    if (!line) return null;
    let whole = line[4];
    if (!line[3] && whole.length >= 2 && Number(whole + line[5]) > sub) {
      const tail = whole.slice(1);
      if (
        !raw
          .replace(/,/g, ".")
          .split("\n")
          .some(
            (s) =>
              s.endsWith(tail + "." + line[5]) &&
              !s.endsWith(whole + "." + line[5]),
          )
      )
        return null;
      whole = tail;
    }
    const value = Number(whole + line[5]),
      q = Number(line[1]);
    if (!q || value % q) return null;
    items.push({
      description: line[2],
      amount: money(value),
      quantity: q,
      unitPrice: money(value / q),
    });
  }
  return balanced(p, items, pay, { fee });
}
export function hasServiceExtension(t: string) {
  return (
    /\d+% (?:SVC|SWC) \d+\.\d\d/i.test(t) &&
    /\bTTL \d+[.,]\d\d/i.test(t) &&
    /service charge is included/i.test(t)
  );
}
function serviceExtension(p: Bill, raw: string, t: string): Bill | null {
  if (
    !hasServiceExtension(raw) ||
    !hasServiceExtension(t) ||
    p.currency !== "USD" ||
    !/ALL OUR (?:P|F)RICES ARE IN US[$S]/i.test(t)
  )
    return null;
  const m = t.match(
    /^([A-Z]{3})(\d\d)(\d\d) (\d+:\d\d [AP]M|\d+:\d\d[AP]M)\n([\s\S]{1,600}?)\n[A-Z]+ TTL (\d+\.\d\d)\n(\d+)% SVC (\d+\.\d\d)\nTAX [^\n]+ (\d+\.\d\d)\n[^\n]*TOTAL US\S+ (\d+\.\d\d)$/im,
  );
  if (
    !m ||
    !raw.includes(m[10]) ||
    !raw.includes(m[8]) ||
    !raw.includes(m[9]) ||
    Math.round((amount(m[6]) * Number(m[7])) / 100) !== amount(m[8])
  )
    return null;
  const date = timestamp(m[1] + m[2] + " " + m[3] + " " + m[4]);
  if (
    !date ||
    !raw.includes(m[1] + m[2] + " " + m[3]) ||
    (p.billDate && date.slice(0, 10) !== p.billDate.slice(0, 10))
  )
    return null;
  const items: Bill["items"] = [];
  for (const row of m[5].split("\n")) {
    const line = row.match(
      /^(\d+) *([A-Z0][A-Z. ]+?) (?:(\d+\.\d\d) )?(\d+\.\d\d)$/i,
    );
    if (!line) return null;
    const q = Number(line[1]),
      v = amount(line[4]);
    const other = raw
      .replace(/,/g, ".")
      .split("\n")
      .filter((s) => s.startsWith(line[1]) && s.includes(line[2]));
    if (other.length !== 1 || !q) return null;
    const cents = line[3]
      ? q * amount(line[3])
      : amount(other[0].split(" ").pop()!);
    if (
      !Number.isSafeInteger(cents) ||
      cents % q ||
      (line[3] && (v !== cents || !other[0].includes(line[3])))
    )
      return null;
    items.push({
      description: q+" "+line[2].replace(/^0INNER$/i, "DINNER")+(line[3]?" @ "+line[3]:""),
      quantity: q,
      unitPrice: money(cents / q),
      amount: money(cents),
    });
  }
  // The price declaration is never a merchant. Leave it open for the
  // independent visual reader when the logo itself cannot be read.
  const merchantName = /prices are in|frices are in/i.test(p.merchantName ?? "")
    ? null
    : p.merchantName;
  return sum(items) === amount(m[6])
    ? balanced({ ...p, billDate: date, merchantName }, items, amount(m[10]), {
        fee: amount(m[8]),
        tax: amount(m[9]),
      })
    : null;
}
