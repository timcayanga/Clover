import { singlePrintedPurchaseDate } from "./receipt-date-evidence";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { amount, balanced, sum } from "./receipt-checked-layout";
import { meta } from "./receipt-layout-features";

// The exchange-rate row corroborates the currency and payable. A separate
// barcode/quantity row must immediately precede each printed extension.
export function barcodeExtensions(p: Bill, rows: string[]): Bill | null {
  const end = rows.findIndex((row) => /^total\s*:\s*\d+[.]\d{2}$/i.test(row));
  if (end < 2) return null;
  const total = amount(rows[end].match(/\d+[.]\d{2}$/)![0]);
  const count = /^items\s*:\s*(\d*)$/i.exec(rows[end + 1] ?? "");
  const exchange =
    /^1\s*[*x]\s*(\d+\.\d{2})\s+([A-Z]{3})\s+rate\s*=\s*1(?:\.0+)?$/i.exec(
      rows[end + 3] ?? "",
    );
  const paid = rows[end + 2] ?? "";
  const card =
    /^(?:offline |online )?cards?\s+([A-Z]{3})\s+(\d+\.\d{2})$/i.exec(paid);
  const matchedPayment = exchange
    ? exchange[2] === p.currency && amount(exchange[1]) === total
    : card?.[1] === p.currency && !/\brate\s*=/i.test(rows[end + 3] ?? "");
  if (
    !count ||
    count[1] === "0" ||
    Number(count[1]) > 100 ||
    !matchedPayment ||
    amount(paid.match(/\s(\d+\.\d{2})$/)?.[1] ?? "") !== total
  )
    return null;
  // A free-parking voucher is a separate entitlement issued by some tills.
  // The basket still has to match both the money paid and the printed count.
  const voucher =
    /^parking free coupon[_ ]*$/i.test(rows[end - 2] ?? "") &&
    /^\(\s*\d+\.\d{2}\s*\)\s+coup\.?$/i.test(rows[end - 1] ?? "");
  const basketEnd = voucher ? end - 2 : end;
  const skuPrefix = /^\d{8,14}\s+\d/;
  // Some registers leave the item count blank. In that case require an
  // unbroken run of barcode, unit price and extension pairs plus a card tender.
  const start = count[1]
    ? basketEnd - Number(count[1]) * 2
    : rows.findIndex((row) => skuPrefix.test(row));
  if (
    !count[1] &&
    (!card || basketEnd - start < 4 || (basketEnd - start) % 2 !== 0)
  )
    return null;
  if (
    start < 0 ||
    rows.slice(0, start).some((row) => /^\d{8,14}\s+\d+\b/.test(row))
  )
    return null;
  const items: Bill["items"] = [];
  for (let i = start; i < basketEnd; i += 2) {
    const sku =
      /^\d{8,14}\s+(\d{1,3})(?:\s*[x×]\s*(\d+[.,]\d{2}))?\s+V[0-9O]$/i.exec(
        rows[i],
      );
    const item = /^(.+?)\s+(\d+\.\d{2})$/.exec(rows[i + 1]);
    if (
      !sku ||
      !item ||
      (!count[1] && !sku[2]) ||
      Number(sku[1]) < 1 ||
      !/\p{L}{2}/u.test(item[1]) ||
      meta.test(item[1]) ||
      (sku[2]
        ? Number(sku[1]) * amount(sku[2]) !== amount(item[2])
        : Number(sku[1]) !== 1)
    )
      return null;
    // In a product weight, the character before kg/g/ml must be a number.
    const description = item[1].replace(/\b[lI](kg|ml)\b/g, "1$1");
    items.push({
      description,
      amount: item[2],
      quantity: Number(sku[1]),
      unitPrice: sku[2]?.replace(",", ".") ?? null,
    });
  }
  const candidate = balanced(p, items, total);
  if (!candidate) return null;
  const printedDomain = rows.flatMap((row) =>
    [...row.matchAll(/\bwww\.([a-z0-9-]+)\.[a-z]{2,}\b/gi)].map((m) =>
      m[1].toLowerCase(),
    ),
  );
  const merchant = rows
    .slice(0, 5)
    .map((row) => row.split(/[,;]/)[0].trim())
    .find(
      (name) =>
        /^[\p{L}][\p{L} &'.-]{2,55}$/u.test(name) &&
        printedDomain.includes(name.toLowerCase().replace(/[^a-z0-9]/g, "")),
    );
  // The footer's register ID sometimes embeds the sale date. Two possible
  // regional interpretations are safe to resolve only if exactly one occurs.
  let billDate = p.billDate;
  const dateHeader = rows.findIndex((row) =>
    /^date time store p[o0]s receipt$/i.test(row),
  );
  const stamp =
    dateHeader >= 0 &&
    /^(\d{2})[.](\d{2})[.](20\d{2}) \d{2}:\d{2}\b/.exec(
      rows[dateHeader + 1] ?? "",
    );
  if (!billDate && !p.disputedSaleDate && stamp) {
    const ids = rows
      .slice(dateHeader + 2)
      .filter((row) => /^\d{18,40}$/.test(row));
    const dates = [
      ...new Set([
        stamp[3] + stamp[2] + stamp[1],
        stamp[3] + stamp[1] + stamp[2],
      ]),
    ].filter((date) => ids.some((id) => id.includes(date)));
    if (dates.length === 1) {
      const iso = dates[0].replace(
        /^(....)(..)(..)$/,
        "$1-$2-$3T00:00:00.000Z",
      );
      const d = new Date(iso);
      if (Number.isFinite(d.getTime()) && d.toISOString() === iso)
        billDate = iso;
    }
  }
  return { ...candidate, merchantName: merchant ?? p.merchantName, billDate };
}

// Thermal card terminals may stagger the printed charge names and prices
// by one visual row. Read both columns in order inside the fare table.
// A separate approved card purchase must repeat the complete payable.
function staggeredMeterCharges(p: Bill, rows: string[]): Bill | null {
  const start = rows.findIndex(row => /^fare inc gst$/i.test(row));
  if (start < 1 || p.currency !== "AUD" || p.currencyWarning ||
      p.currencyMentions.some(code => code !== "AUD")) return null;
  const end = rows.findIndex((row, i) => i > start && /^total\s+\$\s*\d+\.\d{2}$/i.test(row));
  if (end < start + 3 || end > start + 7) return null;
  const table = rows.slice(start, end).join(" ");
  const priced = /\$\s*(\d{1,7}\.\d{2})(?![\d.])/g;
  const prices = Array.from(table.matchAll(priced), match => match[1]);
  const labels = table.replace(priced, " ").replace(/\s+/g, " ").trim();
  if (prices.length !== 3 || !/^fare inc GST service fee (?:service|svc) fee GST$/i.test(labels) ||
      amount(prices[0]) < amount(prices[1]) || amount(prices[1]) < amount(prices[2])) return null;
  const payable = rows[end].split("$")[1].trim();
  const footer = rows.slice(end + 1).join("\n");
  if (!new RegExp("^AUD " + payable.replace(".", "\\.") + "\\npurchase\\napproved 0+$", "im").test(footer) ||
      rows.filter(row => /^(?:total|purchase|approved)\b/i.test(row)).length !== 3 ||
      !rows.some(row => /^taxi no\s+\w+$/i.test(row)) || !rows.some(row => /^drop off\b/i.test(row)) ||
      rows.some(row => /\b(?:tip|discount|refund|void|declined|unpaid|partial|conversion|CAD|USD|NZD|SGD)\b/i.test(row))) return null;
  // Use a greeting only when it repeats the full printed heading.
  const head = rows.slice(0, start);
  const thanks = head.findIndex(row => /^thank you for$/i.test(row));
  const operator = /^using ([\p{L}][\p{L} .&'-]{1,45})$/iu.exec(head[thanks + 1] ?? "")?.[1];
  const merchant = thanks > 0 && operator && head.slice(0, thanks).join(" ").toLowerCase() === operator.toLowerCase() ? operator : undefined;
  return balanced(p, [
    {description: "FARE INC GST", amount: prices[0]},
    {description: "SERVICE FEE", amount: prices[1]},
    {description: labels.replace(/^fare inc GST service fee /i, ""), amount: prices[2]},
  ], amount(payable), {merchant});
}

// A terminal slip can contain the fare, fee and tax-inclusive total. The
// card ID, pick-up/drop-off fields and batch metadata are outside the basket.
export function approvedTaxiFare(p: Bill, rows: string[]): Bill | null {
  const staggered = staggeredMeterCharges(p, rows);
  if (staggered) return staggered;
  // Cash meters close with an inclusive fare and a separate total. The
  // operator named in the greeting can differ from the terminal brand.
  const invoice = rows.findIndex(row => /^tax\s*invoice$/i.test(row));
  if (invoice >= 0 && /^\**\s*cash receipt$/i.test(rows[invoice + 1] ?? "")) {
    const header = rows.slice(0, invoice);
    const body = rows.slice(invoice + 2);
    if (p.currency !== "AUD" || p.currencyWarning || p.currencyMentions?.some(c => c !== "AUD") ||
        !body.some(row => /^ABN\s+\d{11}$/i.test(row)) ||
        !body.some(row => /^taxi (?:no\.?|id)\s+\w+$/i.test(row)) ||
        !body.some(row => /^pick up\b/i.test(row)) || !body.some(row => /^drop off\b/i.test(row)) ||
        rows.some(row => /\b(?:USD|CAD|NZD|tip|fee|surcharge|discount|refund|void|declined|outstanding|estimate)\b/i.test(row))) return null;
    const fare = /^(fare inc GST)\s+\$([0-9]{1,7}\.\d{2})$/i.exec(body.at(-2) ?? "");
    const total = /^total\s+\$([0-9]{1,7})[. ](\d{2})$/i.exec(body.at(-1) ?? "");
    if (!fare || !total || fare[2] !== total[1] + "." + total[2] ||
        body.slice(0, -2).some(row => /\$|\b(?:fare|total)\b/i.test(row))) return null;
    const operators = header.flatMap(row => {
      const match = /\byou for using ([\p{L}][\p{L} '.&-]{1,40} (?:cabs?|taxi(?:s)?))$/iu.exec(row);
      return match ? [match[1]] : [];
    });
    return balanced(p, [{description: fare[1], amount: fare[2]}], amount(fare[2]),
      {merchant: operators.length === 1 ? operators[0] : undefined});
  }
  // A metered card ride can show tax on the service fee separately from
  // the GST-inclusive fare. The card purchase repeats the exact payable.
  const logo = rows.slice(0, 2).join(" ");
  const repeatedLogo = /^[\p{L}][\p{L} &'-]{2,40}$/u.test(logo) &&
    rows[2]?.toLowerCase() === "thank you for using " + logo.toLowerCase() && invoice === 3;
  // The terminal prints an independent PURCHASE AUD amount. Within its
  // four-row fare table a faint dollar sign or decimal point may read as S
  // or a space. Never apply these substitutions to IDs or unlabeled digits.
  if (repeatedLogo && rows.some(row => /^purchase AUD \d+\.\d{2}$/i.test(row))) {
    rows = rows.map(row => row.replace(
      /^(fare inc gst|service fee(?: gst)?|svc fee gst|total) +[S$] *(\d{1,7})[. ](\d{2})$/i,
      (_all, label, whole, cents) => label + " $" + whole + "." + cents,
    ));
  }
  const firstFare = rows.findIndex(row => /^fare inc gst\s+\$/i.test(row));
  if (firstFare >= 0 && p.currency === "AUD" && !p.currencyWarning &&
      !p.currencyMentions?.some(code => code !== "AUD") &&
      (repeatedLogo || rows.some(row => /^ABN\s+\d{11}$/i.test(row))) && rows.some(row => /^taxi no\s+\w+$/i.test(row)) &&
      rows.some(row => /^pick up\b/i.test(row)) && rows.some(row => /^drop off\b/i.test(row))) {
    const cardEnd = rows.findIndex((row, index) => index > firstFare && /^purchase AUD /i.test(row));
    const charges = /^(fare inc gst)\s+\$\s*(\d+\.\d{2})\n(service fee)\s+\$\s*(\d+\.\d{2})\n((?:svc|service) fee GST)\s+\$?\s*(\d+\.\d{2})\ntotal\s+\$\s*(\d+\.\d{2})$/i.exec(
      rows.slice(firstFare, firstFare + 4).join("\n"));
    if (charges && cardEnd >= firstFare + 4 && /^approved 0+$/i.test(rows[cardEnd + 1] ?? "") &&
        rows[cardEnd].split(/\s+/).at(-1) === charges[7] &&
        rows.filter(row => /^(?:total |purchase |approved |fare inc gst |service fee |svc fee )/i.test(row)).length === 6 &&
        !rows.some(row => /\b(?:refund|void|cancelled|declined|unpaid|partial|discount|tip|USD|CAD|NZD)\b/i.test(row))) {
      // The standalone document heading is not an "invoice date" label.
      const datedRows = rows.filter(row => !/^tax invoice$/i.test(row));
      const date = !p.billDate && !p.disputedSaleDate ? singlePrintedPurchaseDate(datedRows.join("\n")) : null;
      const header = rows.slice(0, firstFare);
      // An initialism and a word can form a two-line logo above TAX INVOICE.
      // Replace only a title that is itself the mis-segmented document type.
      const merchant = repeatedLogo ? logo : p.merchantName?.replace(/\s/g, "").toLowerCase() === "taxinvoice" &&
        header[2]?.replace(/\s/g, "").toLowerCase() === "taxinvoice" &&
        /^[A-Z]{2,4}$/.test(header[0]) && /^[\p{L}][\p{L}’-]{3,24}$/u.test(header[1]) &&
        !meta.test(header[0]) && !meta.test(header[1]) ? header[0] + " " + header[1] : undefined;
      return balanced({...p, billDate: p.billDate ?? date}, [
        {description: charges[1], amount: charges[2]},
        {description: charges[3], amount: charges[4]},
        {description: charges[5], amount: charges[6]},
      ], amount(charges[7]), {merchant});
    }
  }
  if (
    !rows.some((s) => /^taxi (?:nu+mber|no\.?|id)\b/i.test(s)) ||
    !rows.some((row) => /^TAX INVOICE$/i.test(row)) ||
    !rows.some((row) => /^DROP OFF(?:$|:)/i.test(row)) ||
    !rows.some((s) => /^approved\s+0+$/i.test(s))
  )
    return null;
  const start = rows.findIndex((s) => /^fare\s+\$\d+\.\d{2}$/i.test(s));
  if (start < 0) return null;
  const table = rows.slice(start).join("\n");
  const matched =
    /^fare\s+\$(\d+\.\d{2})\ntotal fare\s+\$(\d+\.\d{2})\ninc gst\nservice fee\s+\$(\d+\.\d{2})\ninc gst\ntotal ([A-Z]{3})\s+\$(\d+\.\d{2})\napproved 0+\b/i.exec(
      table,
    );
  // A clearly labeled AUD payable can disambiguate a lone dollar sign.
  // Keep competing printed currencies and existing review flags in review.
  const printedAud = matched?.[4] === "AUD" && p.currency === "USD" && !p.currencyWarning &&
    !rows.some(row => /\b(?:USD|NZD|CAD|SGD|HKD|EUR|GBP|DCC|conversion|exchange rate)\b|US\$/i.test(row));
  if (!matched || matched[1] !== matched[2] || (!printedAud && p.currency !== matched[4]))
    return null;
  const result = balanced(
    printedAud ? { ...p, currency: "AUD" } : p,
    [
      { description: "Fare", amount: matched[1] },
      { description: "Service Fee", amount: matched[3] },
    ],
    amount(matched[5]),
  );
  if (!result) return null;
  const heading =
    rows[0]?.toUpperCase() === "TAX INVOICE" &&
    /^[\p{L}][\p{L} &'.-]{2,50}$/u.test(rows[1] ?? "") &&
    !meta.test(rows[1])
      ? rows[1]
      : p.merchantName;
  return { ...result, merchantName: heading };
}

// Canadian Interac receipts can list the fare simply as "Amount". An
// approved terminal slip, a taxi heading and a Canadian province identify
// the context. Never turn a general card slip into itemized merchandise.
export function taxiTerminalSale(p: Bill, rows: string[]): Bill | null {
  const header = rows.slice(0, 7);
  const merchant = header.find(
    (s) => /^[\p{L}][\p{L} '&.-]{2,60}$/u.test(s) && /\btaxi\b/i.test(s),
  );
  if (
    !merchant ||
    !header.some((s) => /\b(?:ON|BC|AB|QC|MB|SK|NS|NB|NL|PE)\b/.test(s)) ||
    !rows.some((s) => /\binterac\b/i.test(s)) ||
    !rows.some((s) => /^(?:\d+ )?approved\b/i.test(s)) ||
    !["CAD", "USD"].includes(p.currency) ||
    rows.some((s) => /\b(?:USD|US DOLLARS|DCC)\b/i.test(s))
  )
    return null;
  const at = rows.findIndex((s) => /^amount\s+\$\s*\d+\.\d{2}$/i.test(s));
  if (at < 0) return null;
  const match =
    /^amount\s+\$\s*(\d+\.\d{2})\ntip\s+\$\s*(\d+\.\d{2})\n(?:surcharge\s+\$\s*(\d+\.\d{2})\n)?total\s+\$\s*(\d+\.\d{2})(?:\n|$)/i.exec(
      rows.slice(at).join("\n"),
    );
  if (
    !match ||
    rows.filter((s) => /^total\s+\$/.test(s.toLowerCase())).length !== 1
  )
    return null;
  const items = [{ description: "Amount", amount: match[1] }];
  if (match[3]) items.push({ description: "Surcharge", amount: match[3] });
  if (p.tip && amount(p.tip) !== amount(match[2])) return null;
  const date = singlePrintedPurchaseDate(rows.join("\n"));
  if (date && p.billDate && p.billDate.slice(0, 10) !== date.slice(0, 10))
    return null;
  return balanced(
    {
      ...p,
      total: p.total === match[1] ? null : p.total,
      currency: "CAD",
      tip: null,
      billDate: p.billDate ?? date,
    },
    items,
    amount(match[4]),
    { tip: amount(match[2]), merchant },
  );
}

// Clothing and other SKU tills put the product description above a row
// containing the barcode, quantity, list price and extension. A markdown
// can make the extension smaller than the list price.
export function skuVatSale(p: Bill, rows: string[]): Bill | null {
  // ML Kit may put the rightmost column by itself on the following
  // optical row. Join only a structural label or an incomplete SKU tuple
  // to its expected next cell. The count and tender are checked below.
  // Normalize optical variants only in complete structural labels. Keep
  // descriptions, amounts, dates, and the original OCR evidence untouched.
  rows = rows.filter(row => !/^[ .:]+$/.test(row)).map(row => row
    .replace(/^salesreceipt$/i, "Sales Receipt")
    .replace(/^totalamount(?=[. :]+(?:LE )?\d+\.\d{2}$)/i, "Total Amount")
    .replace(/^[i1l][ti]e[mn] name qty price total$/i, "Item Name Qty Price Total")
    .replace(/^total (ite[mna]s)[.*: ]+(\d{1,3})$/i, "Total $1 $2")
    .replace(/^ite[mnu] na[mnrs]e(?= qty price(?: total)?$)/i, "Item Name")
    .replace(/^total ite[mna]s(?=[. :]+(?:\d{1,3})?$)/i, "Total Items")
    .replace(/^total a[mnu][ocd]unt(?=[. :]+(?:LE )?(?:\d+\.\d{2})?$)/i, "Total Amount"));
  const needsCell = (label: string, cell: string) =>
    (/^ite[mn] na[mn]e qty price$/i.test(label) && /^total$/i.test(cell)) ||
    (/^total ite[mn]s[.: ]*$/i.test(label) && /^\d{1,3}$/.test(cell)) ||
    (/^(?:total without VAT|sales VAT\s*\([^)]{1,8}\)|total a[mn][oc]unt)[.: ]*$/i.test(
      label,
    ) &&
      /^(?:LE\s*)?\d+\.\d{2}$/i.test(cell)) ||
    (/^(?:cash|cards?)\s*\(EGP\)$/i.test(label) && /^LE\s+\d+\.\d{2}$/i.test(cell)) ||
    (/^\d{8,14}\s+(?:\d{1,3}\s+)?\d+\.\d{2}$/.test(label) &&
      /^\d+\.\d{2}$/.test(cell));
  rows = rows.flatMap((row, i) => {
    const previous = rows[i - 1] ?? "",
      next = rows[i + 1] ?? "";
    if (needsCell(previous, row)) return [];
    return [needsCell(row, next) ? row + " " + next : row];
  });
  const start = rows.findIndex((s, i) =>
    /^ite[mn] na[mn]e qty price total$/i.test(s) ||
    (/^ite[mn] na[mn]e qty price$/i.test(s) && /^total\s*[(]?$/i.test(rows[i-1] ?? "")),
  );
  const end = rows.findIndex((s) => /^total ite[mn]s[. :]+\d*$/i.test(s));
  if (
    !["EGP", "USD"].includes(p.currency) ||
    rows.some((s) => /\b(?:USD|EUR|GBP|CAD|FX conversion)\b/i.test(s)) ||
    start < 0 ||
    end <= start ||
    end - start > 201 ||
    !rows.some((s, i) => /^sales receipt$/i.test(s) ||
      (/^sale[sb]$/i.test(s) && /^receipt$/i.test(rows[i + 1] ?? "")))
  )
    return null;
  const printedCount = rows[end].match(/\d+$/)?.[0];
  const pairCount = (end - start - 1) / 2;
  if (
    !Number.isInteger(pairCount) ||
    pairCount < 1 ||
    (printedCount !== undefined && Number(printedCount) !== pairCount)
  )
    return null;
  const items: Bill["items"] = [];
  for (let i = start + 1; i < end; i += 2) {
    const name = rows[i],
      row = /^\d{8,14}\s+(?:(\d{1,3})\s+)?(\d+\.\d{2})\s+(\d+\.\d{2})$/.exec(
        rows[i + 1],
      );
    if (
      !row ||
      !/\p{L}{2}/u.test(name) ||
      meta.test(name) ||
      (row[1] && Number(row[1]) < 1) ||
      (!printedCount &&
        Number(row[1] ?? 1) * amount(row[2]) !== amount(row[3])) ||
      Number(row[1] ?? 1) * amount(row[2]) < amount(row[3])
    )
      return null;
    items.push({
      description: name,
      amount: row[3],
      quantity: row[1] ? Number(row[1]) : null,
    });
  }
  const net = /^tota[l!] wi\s*thout vat[ .:]+(?:LE\s+)?(\d+\.\d{2})$/i.exec(
    rows[end + 1] ?? "",
  );
  const vat =
    /^sales [vu]at\s*\([^)]{1,8}\)[ .:]+(?:LE\s+)?(\d+\.\d{2})$/i.exec(
      rows[end + 2] ?? "",
    );
  const pay = /^total a[mn][ocd]unt[ .:]+(?:LE\s+)?(\d+\.\d{2})$/i.exec(
    rows[end + 3] ?? "",
  );
  if (
    !net ||
    !vat ||
    !pay ||
    amount(net[1]) + amount(vat[1]) !== amount(pay[1]) ||
    sum(items) !== amount(pay[1])
  )
    return null;
  let i = end + 4,
    paid = 0;
  for (; i < rows.length; i++) {
    const tender =
      /^(?:cash|cards?)\s*\(EGP\s*\)\s*(?:LE\s+)?(\d+\.\d{2})$/i.exec(rows[i]);
    if (!tender) break;
    paid += amount(tender[1]);
  }
  const change =
    /^change back\s*\(cash\s*\(EGP\s*\)\)\s*(?:LE\s+)?(\d+\.\d{2})$/i.exec(
      rows[i] ?? "",
    );
  if (paid - (change ? amount(change[1]) : 0) !== amount(pay[1])) return null;
  const footer = rows.slice(i + (change ? 1 : 0));
  if (
    footer.some((s) =>
      /^(?:cash|card|change|total amount|refund|void|returned)\b/i.test(s),
    )
  )
    return null;
  if (p.tax && amount(p.tax) !== amount(vat[1])) {
    const registrations = rows
      .slice(0, start)
      .filter((line) => /^vat no[ .:#]+\d{8,14}$/i.test(line));
    if (
      registrations.length !== 1 ||
      Number(registrations[0].match(/\d+$/)![0]) !== amount(p.tax) ||
      amount(p.tax) <= amount(pay[1])
    )
      return null;
  }
  const head = rows.slice(0, start);
  const dated = head.filter((line) =>
    /^date[.: ]+\d{1,2}-[a-z]{3}-\d{2}$/i.test(line),
  );
  const clock = /^ti[mnb]e[ .:]+(?:[01]?\d|2[0-3]):[0-5]\d$/i;
  const stamp =
    dated.length === 1 && clock.test(head[head.indexOf(dated[0]) + 1] ?? "")
      ? dated[0].replace(/^date[.: ]+/i, "").replace(/-(\d{2})$/, "-20$1")
      : null;
  const date = singlePrintedPurchaseDate(
    stamp
      ? head.map((line) => (line === dated[0] ? stamp : line)).join("\n")
      : head.join("\n"),
  );
  if (date && p.billDate && p.billDate.slice(0, 10) !== date.slice(0, 10))
    return null;
  return balanced(
    { ...p, tax: null, currency: "EGP", billDate: p.billDate ?? date },
    items,
    amount(pay[1]),
  );
}

// Some retailers print the product name above its SKU and extended price,
// then an RFID identifier on a third line. The VAT summary describes the
// same sale and must not become a second set of products.
export function taggedInventorySale(p: Bill, rows: string[]): Bill | null {
  if (p.currency !== "EGP" || p.currencyWarning ||
      p.currencyMentions?.some(code => code !== "EGP")) return null;
  const index = rows.findIndex(row => /^\d{1,3} items?\s*\(s\)$/i.test(row));
  if (index < 4) return null;
  const count = parseInt(rows[index], 10);
  if (count < 1 || count > 60) return null;
  const printed = /^tota[l1] (?:EG?£|ES) (\d{1,7}\. ?[0-9O]{2})$/i.exec(rows[index-1]);
  const tender = /^card (?:EG?£|E) (\d{1,7}\.\d{2})$/i.exec(rows[index+1] ?? "");
  const tax = /^\d{1,2}% EG?£ (\d{1,7}\. ?\d{2}) EG?£ (\d{1,7}\. ?\d{2})$/.exec(rows[index+3] ?? "");
  if (!printed || !tender || !tax || !/^rate vat amt amt excl$/i.test(rows[index+2] ?? "")) return null;
  const pay = amount(tender[1]);
  const vat = amount(tax[1].replace(" ", ""));
  if (amount(printed[1].replace(" ", "").replace(/O/gi, "0")) !== pay ||
      vat + amount(tax[2].replace(" ", "")) !== pay ||
      (p.tax && amount(p.tax) !== vat)) return null;
  if (rows.filter(row => /^RFID\s*:/i.test(row)).length !== count) return null;
  const items: Bill["items"] = [];
  let cursor = index - 2;
  while (items.length < count) {
    if (!/^RFID\s*:\s*\d{4,20}$/i.test(rows[cursor--] ?? "")) return null;
    const sku = rows[cursor--] ?? "";
    // Some optical rows put the price above the barcode. The RFID footer
    // bounds each product, so equal prices and repeated SKUs stay separate.
    const price = /^\d{5,14} EG?£ (\d{1,7}\.\d{2})$/.exec(sku) ??
      (/^\d{5,14}$/.test(sku) ? /^EG?£ (\d{1,7}\.\d{2})$/.exec(rows[cursor--] ?? "") : null);
    const name = rows[cursor--];
    if (!price || !name || !/\p{L}{2}/u.test(name) || meta.test(name) || name.length > 120) return null;
    items.push({description: name, amount: price[1]});
  }
  if (cursor < 0) return null;
  items.reverse();
  return balanced({...p,tax:null},items,pay);
}

// SKU registers sometimes put the pack size on the next line. A priced SKU
// starts a product. Only an explicit size/quantity suffix can continue it.
export function catalogCashBasket(p: Bill, rows: string[]): Bill | null {
  const start = rows.findIndex(row => /^item description amount$/i.test(row));
  if (start < 0 || p.currency !== "EGP" || p.currencyWarning || p.currencyMentions?.some(c => c !== "EGP")) return null;
  const end = rows.findIndex((row, i) => i > start && /^total\s/i.test(row));
  if (end < start + 2 || end > start + 150) return null;
  const summary = /^total\s+L\.?E\.?\s*(\d+\.\d{2})\nVAT\s+L\.?E\.?\s*(\d+\.\d{2})\nCASH Tendered\s+L\.?E\.?\s*(\d+\.\d{2})\nChange (?:CASH|Due)\s+L\.?E\.?\s*(\d+\.\d{2})$/i.exec(rows.slice(end, end + 4).join("\n"));
  if (!summary) return null;
  const pay = amount(summary[1]), vat = amount(summary[2]);
  if (amount(summary[3]) - amount(summary[4]) !== pay || vat >= pay ||
      (p.tax && amount(p.tax) !== vat) || rows.slice(end + 4).some(row =>
        /\b(?:total|change|cash|refund|balance)\b.*\d[.,]\d{2}/i.test(row))) return null;
  const items: Bill["items"] = [];
  for (const row of rows.slice(start + 1, end)) {
    if (/^={3,}$/.test(row)) continue;
    const product = /^\d{2,14}\s+(.+?)\s+L\.?E\.?\s*(\d{1,7})[. ](\d{2})$/i.exec(row);
    if (product && /\p{L}{2}/u.test(product[1]) && !meta.test(product[1])) {
      items.push({description: product[1], amount: product[2] + "." + product[3]});
    } else if (items.length && /^(?:\d{1,4}\s*)?(?:PCS?|ML|KG|G|L|BOX)$|^[\p{L}][\p{L} -]{1,22}\/\d{1,4}$/iu.test(row)) {
      items[items.length - 1].description += " " + row;
    } else {
      return null;
    }
  }
  // Prices already include VAT when their sum equals the gross cash charge.
  return balanced({...p, tax: null}, items, pay);
}

// On a stored-value card issue slip, the balance and approval references
// describe the purchased card. They are separate from the debit/card tender.
export function issuedGiftCard(p: Bill, rows: string[]): Bill | null {
  const at = rows.findIndex(row => /^gift card$/i.test(row));
  if (at < 1 || p.currency !== "USD" || p.currencyWarning || p.tax || p.serviceCharge ||
      p.discount || p.tip || p.rounding || rows.filter(row => /^gift card$/i.test(row)).length !== 1 ||
      !rows.some(row => /^gift card issue\b/i.test(row))) return null;
  const value = /^\$?(\d{1,6}\.\d{2})(?: [A-Z])?$/.exec(rows[at-1])?.[1];
  if (!value || !/^card no[.:\s]+[\dX*•]{8,}(?:\s+<\w>)?$/i.test(rows[at+1] ?? "") ||
      !/^auth\.? no[.:\s]+\d+$/i.test(rows[at+3] ?? "") ||
      !/^redeemable for merchandise only$/i.test(rows[at+4] ?? "") ||
      !/^sold:\s*1\s+returned:\s*0\s+deleted:\s*0$/i.test(rows[at+7] ?? "")) return null;
  const proof = [/^balance:\s*\$?(\d+\.\d{2})$/i, /^subtotal\s+\$(\d+\.\d{2})$/i,
    /^total\s+\$(\d+\.\d{2})$/i, /^(?:debit|visa|mastercard)\s+\$(\d+\.\d{2})$/i];
  const positions = [at+2, at+5, at+6, at+8];
  if (proof.some((label,i) => label.exec(rows[positions[i]] ?? "")?.[1] !== value) ||
      rows.some((row,i) => !positions.includes(i) && i !== at-1 &&
        (/\d+[.,]\d{2}\b/.test(row) || /\b(?:void|refund|declined|reload|unpaid|split tender)\b/i.test(row)))) return null;
  return balanced(p, [{description:rows[at],amount:value}], amount(value));
}
