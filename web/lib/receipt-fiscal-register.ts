import { receiptEditDistance } from "./receipt-paired-header";
import type { ReceiptPreviewResult } from "./split-bill";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";

const identity = (text: string) =>
  text.toLowerCase().replace(/[^\p{L}\d]/gu, "");
const price = "(\\d{1,8}(?:,\\d{3})*\\.\\d{2})";
const cents = (value: string) =>
  Math.round(Number(value.replace(/,/g, "")) * 100);

// A till can print its purchase timestamp below the fiscal permit. Resolve
// numeric date order from the register's other printed dates and require an
// explicit purchase-date caption. A validity date alone cannot date the sale.
function purchaseTimestamp(text: string) {
  const stamp =
    /\bdate of purchase[.:]?\s*\n\s*(\d{2})\/(\d{2})\/(20\d{2})\s+(?:0?[1-9]|1[012]):[0-5]\d:[0-5]\d\s*[AP]M\s*$/i.exec(
      text,
    );
  if (!stamp) return null;
  const dates = Array.from(
    text.matchAll(
      /^(?:date issued|valid until|effectivity date)\s*:\s*(\d{2})\/(\d{2})\/\d{4}\s*$/gim,
    ),
  );
  const mdy = dates.some(
    ([, a, b]) => +a > 0 && +a <= 12 && +b > 12 && +b <= 31,
  );
  const dmy = dates.some(
    ([, a, b]) => +b > 0 && +b <= 12 && +a > 12 && +a <= 31,
  );
  if (mdy === dmy) return null;
  const [month, day] = mdy ? [+stamp[1], +stamp[2]] : [+stamp[2], +stamp[1]];
  const date = new Date(Date.UTC(+stamp[3], month - 1, day));
  return date.getUTCMonth() + 1 === month && date.getUTCDate() === day
    ? date.toISOString()
    : null;
}

export function fiscalRegisterSale(
  base: ReceiptPreviewResult,
  text: string,
): ReceiptPreviewResult | null {
  if (
    !/date of purchase/i.test(text) ||
    base.currencyWarning ||
    base.invoiceSuggestion ||
    base.currencyMentions.some((code) => code !== "PHP") ||
    base.participants.length ||
    base.splitAllocations.length ||
    /[$£€¥]|\b(?:USD|EUR|CAD|AUD|SGD|refund|void|discount|tip|service charge|unpaid|deposit)\b/i.test(
      text,
    ) ||
    classifyUnsettledPurchaseDocument(text)
  )
    return null;
  // Distinguish Philippine BIR fiscal receipts from other VAT jurisdictions.
  if (
    !/VAT REG\.? TIN\s+\d{3}-\d{3}-\d{3}/i.test(text) ||
    !/FINAL PERMIT TO USE NUMBER/i.test(text) ||
    !/\b(?:MANILA|PHILIPPINES|MAKATI|CEBU|DAVAO)\b/i.test(text)
  )
    return null;
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((row) => row.trim());
  const merchant = rows[0];
  const repeated = rows
    .find((row) => /^thank you for choosing\s+/i.test(row))
    ?.replace(/^thank you for choosing\s+/i, "");
  const date = purchaseTimestamp(rows.join("\n"));
  if (
    !date ||
    !repeated ||
    !merchant ||
    identity(merchant) !== identity(repeated)
  )
    return null;
  const start = rows.findIndex((row) =>
    /^[0Q]ty\s+description\s*\(s\)\s+price$/i.test(row),
  );
  const stop = rows.findIndex((row) => /^\d+\s+ite(?:m)?\(s\)$/i.test(row));
  if (start < 1 || stop <= start + 1 || stop - start > 120) return null;
  const amountAt = (label: string, index: number) => {
    const hit = new RegExp("^" + label + "\\s*:?\\s*" + price + "$", "i").exec(
      rows[index] ?? "",
    );
    return hit ? cents(hit[1]) : NaN;
  };
  const total = amountAt("TOTAL", stop + 1);
  if (
    !(total > 0) ||
    amountAt("CASH", stop + 2) - amountAt("CHANGE", stop + 3) !== total ||
    (base.total && cents(base.total) !== total)
  )
    return null;
  const taxBase = rows.findIndex((row) => /^VAT SALE\s*:/i.test(row));
  if (
    taxBase < stop ||
    amountAt("VAT SALE", taxBase) + amountAt("12% VAT", taxBase + 4) !==
      total ||
    amountAt("TOTAL SALE", taxBase + 3) !== total ||
    amountAt("VAT-EXEMPT SALE", taxBase + 1) !== 0 ||
    amountAt("VAT ZERO-RATED SALE", taxBase + 2) !== 0
  )
    return null;

  const items: ReceiptPreviewResult["items"] = [];
  let sum = 0,
    units = 0;
  const itemPattern = new RegExp(
    "^(\\d{1,3})\\s+(.+?)\\s+" + price + "V$",
    "i",
  );
  for (let i = start + 1; i < stop; i++) {
    const item = itemPattern.exec(rows[i]);
    if (!item || !+item[1] || !/\p{L}/u.test(item[2])) return null;
    const quantity = +item[1],
      amount = cents(item[3]);
    const unit = /^@\s*([\d,]+\.\d{2})$/.exec(rows[i + 1] ?? "");
    if (
      !(amount > 0) ||
      (quantity > 1 && !unit) ||
      (unit && cents(unit[1]) * quantity !== amount)
    )
      return null;
    if (unit) i++;
    units += quantity;
    sum += amount;
    items.push({
      description: item[2],
      amount: (amount / 100).toFixed(2),
      quantity,
      ...(unit ? { unitPrice: (cents(unit[1]) / 100).toFixed(2) } : {}),
    });
  }
  if (
    rows.filter((row) => /^total\s*:?\s*[\d,.]+$/i.test(row)).length !== 1 ||
    sum !== total ||
    units !== parseInt(rows[stop], 10)
  )
    return null;
  return {
    ...base,
    merchantName: merchant,
    billDate: date,
    currency: "PHP",
    currencySource: "receipt_location",
    total: (total / 100).toFixed(2),
    items,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(base.confidence, 65),
  };
}

// Some tills put quantity and price above each description. Require the
// entire ordered table, tender, tax recap, and item count before trusting a
// visual spelling. Never let a tax flag or a footer supplier become a purchase.
export function visualUnitRegister(
  base: ReceiptPreviewResult,
  text: string,
  witness: string,
  visual?: Record<string, unknown>,
) {
  if (
    !visual ||
    visual.currency !== "PHP" ||
    !base.backupParser?.schemaValidated ||
    !Array.isArray(visual.line_items) ||
    !visual.line_items.length ||
    visual.line_items.length > 80 ||
    base.invoiceSuggestion ||
    base.participants.length ||
    base.splitAllocations.length ||
    /\b(?:refund|void|unpaid|coupon|service charge|discount)\b|[$€£¥]|\b(?:USD|GBP|EUR)\b/i.test(
      text + "\n" + witness,
    ) ||
    !/\b(?:MAKATI|MANILA|PHILIPPINES)\b/i.test(text) ||
    !/VAT REG TIN/i.test(text) ||
    classifyUnsettledPurchaseDocument(text)
  )
    return null;
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((row) => row.trim());
  const start = rows.findIndex((row) => /^\s*[I1]\s*X\s+[@#\d]/i.test(row));
  const stop = rows.findIndex((row) =>
    /^VA[T1I]\s+SA[L1I]{1,2}[LE]S?\s+[\d,.]+$/i.test(row),
  );
  if (start < 2 || stop - start !== visual.line_items.length * 2) return null;
  const moneyEnd = (row: string) => {
    const match = /(\d+(?:,\d{3})*\.\d{2})\s*$/.exec(row);
    return match ? cents(match[1]) : NaN;
  };
  const payable = moneyEnd(rows[stop + 4] ?? "");
  if (
    !/^AM[T1I]\s+DUE\b/i.test(rows[stop + 4] ?? "") ||
    !/^CASH\s/i.test(rows[stop + 5] ?? "") ||
    !(payable > 0) ||
    cents(String(visual.total)) !== payable ||
    moneyEnd(rows[stop + 5]) !== payable ||
    !/^VAT\s+12[.,]0/i.test(rows[stop + 1] ?? "") ||
    moneyEnd(rows[stop]) + moneyEnd(rows[stop + 1]) !== payable ||
    moneyEnd(rows[stop + 2] ?? "") !== 0 ||
    moneyEnd(rows[stop + 3] ?? "") !== 0
  )
    return null;
  const count = /^[I1]{1,2}[TE]+M\s+(\d+)(?:\.00)?\s*X\s*[I1]TEMS$/i.exec(
    rows[stop + 6] ?? "",
  );
  if (!count) return null;
  const items: ReceiptPreviewResult["items"] = [];
  let sum = 0,
    units = 0;
  for (const [index, entry] of visual.line_items.entries()) {
    const qty = /^([I1]|\d{1,2})\s*X\s+/i.exec(rows[start + index * 2]);
    const line = /^(.+?)\s*V\s+(\d+\.\d{2})$/i.exec(
      rows[start + index * 2 + 1],
    );
    if (
      !qty ||
      !line ||
      typeof entry?.description !== "string" ||
      !(entry.confidence_score >= 70)
    )
      return null;
    const name = entry.description.replace(/\s+V$/i, "").trim();
    const key = identity(name);
    const amount = cents(line[2]);
    if (
      entry.confidence_score < 80 &&
      !witness.split(/\r?\n/).some((row) => {
        const seen = identity(row.replace(/\s*V(?:\s+[\d.,]+)?$/i, ""));
        return (
          seen.length >= key.length * 0.7 &&
          seen.length <= key.length * 1.3 &&
          receiptEditDistance(seen, key) <=
            Math.max(2, Math.floor(key.length * 0.32))
        );
      })
    )
      return null;
    if (
      key.length < 4 ||
      key.length > 80 ||
      amount <= 0 ||
      cents(String(entry.amount)) !== amount ||
      receiptEditDistance(identity(line[1]), key) >
        Math.max(1, Math.floor(key.length * 0.25))
    )
      return null;
    const quantity = Number(qty[1].replace(/i/i, "1"));
    if (
      !quantity ||
      (quantity > 1 && moneyEnd(rows[start + index * 2]) * quantity !== amount)
    )
      return null;
    units += quantity;
    sum += amount;
    items.push({
      description: name,
      quantity,
      amount: (amount / 100).toFixed(2),
    });
  }
  if (units !== Number(count[1]) || sum !== payable) return null;
  const name = visual.merchant_raw,
    raw = visual.parser_evidence as { source_text?: string } | undefined;
  if (
    typeof name !== "string" ||
    name.length > 80 ||
    name.length < 10 ||
    !raw?.source_text?.includes(name) ||
    receiptEditDistance(identity(rows.slice(0, 2).join(" ")), identity(name)) >
      name.length * 0.28
  )
    return null;
  // A weekday read separately from a second OCR view can verify one
  // conflicting year digit. Both views must indicate the same month.
  const monthDay = /(?:DATE|DAIE)\s+(\d{2})\/(\d{2})\/(20\d{2})\s+/i.exec(text);
  const weekday =
    /(?:DATE|DAIE|IAIE)\s+(\d{2})\/(\d{1,2})\/(20\d{2})\s+(SUN|MON|TUE|WED|THU|FRI|SAT)\b/i.exec(
      witness,
    );
  let billDate: string | null = null;
  if (
    weekday &&
    monthDay &&
    weekday[1] === monthDay[1] &&
    monthDay[2].startsWith(weekday[2]) &&
    receiptEditDistance(weekday[3], monthDay[3]) <= 1 &&
    +monthDay[2] > 12
  ) {
    const d = new Date(Date.UTC(+weekday[3], +weekday[1] - 1, +monthDay[2]));
    if (
      d.getUTCDate() === +monthDay[2] &&
      d.getUTCMonth() + 1 === +weekday[1] &&
      d.toUTCString().slice(0, 3).toUpperCase() === weekday[4].toUpperCase()
    )
      billDate = d.toISOString();
  }
  return {
    ...base,
    merchantName: name,
    billDate,
    sectionEvidence: { currency: "PHP", date: billDate?.slice(0, 10) },
    disputedSaleDate: !billDate,
    currency: "PHP",
    currencyWarning: null,
    currencySource: "receipt_location" as const,
    total: (sum / 100).toFixed(2),
    items,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, base.confidence),
  };
}

// Fuel pumps round the displayed volume to three decimals independently of
// the charge. Bound that rounding error at half a millilitre and still
// require invoice, tender and inclusive VAT recap to match exactly.
export function pesoFuelSale(p: ReceiptPreviewResult, text: string) {
  if (
    !/RETAIL SALE OF AUTO[A-Z]{0,6}TIVE FUEL/i.test(text) ||
    !/PHILIPPINES/i.test(text) ||
    !/VAT Registered/i.test(text) ||
    /[$€£¥]|\b(?:refund|void|unpaid|prepay|deposit|USD|GBP|EUR|SGD)\b/i.test(
      text,
    ) ||
    p.invoiceSuggestion ||
    p.participants.length ||
    p.splitAllocations.length ||
    classifyUnsettledPurchaseDocument(text)
  )
    return null;
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((row) => row.trim());
  const merchant = rows[0].replace(/\s*-\s*/g, " - ");
  const brand = merchant.split(" - ")[0];
  if (
    !brand ||
    !rows.some((row) =>
      row.toUpperCase().startsWith("OPERATOR: " + brand.toUpperCase() + " "),
    )
  )
    return null;
  const stamps = rows.filter((row) =>
    /^\d{2}\/\d{2}\/20\d{2}\s+\d{1,2}:\d{2}\s*[AP]M/i.test(row),
  );
  if (stamps.length !== 1) return null;
  const [month, day, year] = stamps[0].split(/\s/)[0].split("/").map(Number);
  const stamp = new Date(Date.UTC(year, month - 1, day));
  if (
    day <= 12 ||
    stamp.getUTCMonth() + 1 !== month ||
    stamp.getUTCDate() !== day
  )
    return null;
  const sale = rows.findIndex((row) => /^Sale\s*Total\s+P/i.test(row));
  const amountAt = (index: number, label: string) => {
    const hit = new RegExp("^" + label + "\\s+[P₱]" + price + "$", "i").exec(
      rows[index] ?? "",
    );
    return hit ? cents(hit[1]) : NaN;
  };
  const total = amountAt(sale, "Sale\\s*Total");
  if (
    rows.filter((row) => /^Sale\s*Total\s+[P₱]/i.test(row)).length !== 1 ||
    (p.total && cents(p.total) !== total) ||
    !(total > 0) ||
    amountAt(sale + 1, "CASH") !== total ||
    amountAt(sale + 2, "TOTAL INVOICE") !== total
  )
    return null;
  const volume = /^TOTAL VOLUME\s+(\d+\.\d{3})L$/i.exec(rows[sale + 3] ?? "");
  const net = amountAt(sale + 4, "VATable Sale");
  const tax = /^VAT\s*Amount\s+[PF₱]([\d,]+\.\d{2})$/i.exec(
    rows[sale + 5] ?? "",
  );
  if (
    !volume ||
    !tax ||
    net + cents(tax[1]) !== total ||
    Math.abs(Math.round(net * 0.12) - cents(tax[1])) > 1
  )
    return null;
  const start = rows.findIndex((row) => /^\d+\.\d{3}L\s*[x×]/i.test(row));
  const fuel =
    /^(\d+\.\d{3})L\s*[x×]\s*(\d+\.\d{2})\s+P\/L\s+VAT\s+P([\d,]+\.\d{2})$/i.exec(
      rows[start] ?? "",
    );
  const description = rows[start - 1];
  if (
    !fuel ||
    !description ||
    !/^\d{1,3}[- ]+[A-Z][A-Z -]{2,30}$/i.test(description) ||
    volume[1] !== fuel[1]
  )
    return null;
  const gross = cents(fuel[3]);
  if (
    Math.abs(Number(fuel[1]) * cents(fuel[2]) - gross) >
    0.0005 * cents(fuel[2]) + 0.5
  )
    return null;
  const adjustments = rows.slice(start + 1, sale);
  const credit = gross - total;
  if (credit < 0 || (!credit && adjustments.length)) return null;
  if (credit) {
    const unit =
      /^(\d+\.\d{2})\s*[x×]\s*P(\d+\.\d{2})\s+\(P([\d,]+\.\d{2})\)$/i.exec(
        adjustments.at(-1) ?? "",
      );
    if (
      !unit ||
      !/^\d*\s*[A-Z ]+ DISC$/i.test(adjustments.slice(0, -1).join(" ")) ||
      +unit[1] !== Number(Number(volume[1]).toFixed(2)) ||
      Math.round(+volume[1] * cents(unit[2])) !== credit ||
      cents(unit[3]) !== credit
    )
      return null;
  }
  const date = stamp.toISOString().slice(0, 10);
  return {
    ...p,
    merchantName: merchant,
    currency: "PHP",
    currencyWarning: null,
    currencySource: "receipt_location" as const,
    billDate: stamp.toISOString(),
    disputedSaleDate: false,
    sectionEvidence: { currency: "PHP", date },
    total: (total / 100).toFixed(2),
    discount: credit ? (credit / 100).toFixed(2) : null,
    items: [{ description, amount: (gross / 100).toFixed(2) }],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(65, p.confidence),
  };
}

// The visual read of a repeated SKU table may have a better header than
// either OCR transcript. Require its quoted header to match the printed
// top line and confirm the date against the labelled transaction timestamp.
export function skuHeaderFields(
  p: ReceiptPreviewResult,
  rows: string[],
  visual?: Record<string, unknown>,
) {
  if (
    !p.backupParser?.schemaValidated ||
    !visual ||
    visual.currency !== "PHP" ||
    !p.total ||
    Number(p.total) !== visual.total ||
    !p.items.length ||
    !Array.isArray(visual.line_items) ||
    visual.line_items.length !== p.items.length ||
    p.items.some(
      (row, i) =>
        !row.amount ||
        Number(row.amount) !==
          Number((visual.line_items as { amount?: number }[])[i]?.amount),
    )
  )
    return p;
  const name = visual.merchant_raw;
  const quote = (visual.parser_evidence as { source_text?: string } | undefined)
    ?.source_text;
  if (
    typeof name !== "string" ||
    name.length > 80 ||
    !quote?.split(/\r?\n/).some((row) => row.trim() === name.trim())
  )
    return p;
  const brand = identity(name.replace(/,?\s+(?:inc\.?|corp\.?)$/i, ""));
  if (
    brand.length < 10 ||
    !rows[0] ||
    identity(rows[0]).length > 80 ||
    receiptEditDistance(brand, identity(rows[0])) >
      Math.floor(brand.length * 0.2)
  )
    return p;
  const date = visual.transaction_date;
  const stamp = rows
    .map((row) =>
      /^trans\.?\s+[dl]ate:\s*(\d{2})\/([0-9CO]{2})\/(20\d{2})\s+\d{2}:\d{2}:\d{2}/i.exec(
        row,
      ),
    )
    .filter((x) => x !== null);
  if (
    typeof date !== "string" ||
    !/^20\d\d-\d\d-\d\d$/.test(date) ||
    stamp.length !== 1
  )
    return { ...p, merchantName: name };
  const [, month, rawDay, year] = stamp[0];
  const day = rawDay.replace(/[CO]/gi, "0");
  const stampDate = year + "-" + month + "-" + day;
  if (
    date !== stampDate ||
    !quote.includes(month + "/" + day + "/" + year) ||
    !Number.isFinite(Date.parse(date)) ||
    !new Date(date).toISOString().startsWith(date)
  )
    return { ...p, merchantName: name };
  return {
    ...p,
    merchantName: name,
    billDate: new Date(date).toISOString(),
    disputedSaleDate: false,
    sectionEvidence: { ...p.sectionEvidence, currency: "PHP", date },
    requiresReview: true,
  };
}

// The same till prints its supplier's permit date in the footer. Only the
// timestamp inside the sales header can establish the transaction date.
export function salesHeaderDate(
  text: string,
  visualDate?: unknown,
): string | null {
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((row) => row.trim());
  const invoice = rows.findIndex((row) => /^sales invoice$/i.test(row));
  const table = rows.findIndex((row) =>
    /^qty\s+description\s+amount$/i.test(row),
  );
  if (invoice < 0 || table <= invoice || table - invoice > 12) return null;
  if (
    rows.filter((row) => /^sales invoice$/i.test(row)).length !== 1 ||
    rows.filter((row) => /^qty\s+description\s+amount$/i.test(row)).length !== 1
  )
    return null;
  const stamps = rows
    .slice(invoice + 1, table)
    .filter((row) => /^date:/i.test(row));
  if (stamps.length !== 1) return null;
  const stamp =
    /^date:\s*(\d{1,2})\/(\d{1,2})\/(20\d\d)\s+time:\s*(?:0?[1-9]|1[0-2])[:.][0-5]\d:[0-5]\d\s*[ap]m$/i.exec(
      stamps[0],
    );
  if (!stamp) return null;
  // Establish the register's date convention independently of the visual model.
  const convention = rows.slice(table + 1).flatMap((row) => {
    const date =
      /^(?:ACC VALID UNTIL|PTU DATE ISSUED):\s*(\d{1,2})\/(\d{1,2})\/20\d\d$/i.exec(
        row,
      );
    if (!date) return [];
    if (+date[1] <= 12 && +date[2] > 12 && +date[2] <= 31) return ["mdy"];
    if (+date[2] <= 12 && +date[1] > 12 && +date[1] <= 31) return ["dmy"];
    return [];
  });
  if (new Set(convention).size !== 1) return null;
  const [month, day] =
    convention[0] === "mdy" ? [+stamp[1], +stamp[2]] : [+stamp[2], +stamp[1]];
  const date = new Date(Date.UTC(+stamp[3], month - 1, day));
  if (date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day)
    return null;
  const iso = date.toISOString().slice(0, 10);
  return visualDate === undefined || iso === visualDate ? iso : null;
}

// Some registers wrap stock codes under their description and use a separate
// amount column. Keep each quantity on its original row. A broken thousands
// separator is recoverable only when tender, tax and every extension agree.
export function corroboratedQuantitySale(
  base: ReceiptPreviewResult,
  text: string,
  visual: Record<string, unknown>,
) {
  if (
    !base.backupParser?.schemaValidated ||
    base.invoiceSuggestion ||
    base.currencyWarning ||
    base.participants.length ||
    base.splitAllocations.length ||
    (visual.currency !== "PHP" &&
      !(
        visual.currency == null &&
        /\b(?:PHILIPPINES|QUEZON CITY|MAKATI CITY)\b/i.test(text) &&
        /VAT REG\.? TIN:\s*\d{3}-\d{3}-\d{3}-\d{5}/i.test(text)
      )) ||
    base.currencyMentions.some((code) => code !== "PHP") ||
    !Array.isArray(visual.line_items) ||
    !visual.line_items.length ||
    visual.line_items.length > 80 ||
    /\b(refund|void|unpaid|deposit|discount|tip|service charge|coupon)\b|[$€£¥]/i.test(
      text,
    ) ||
    !/VAT REG\.? TIN:/i.test(text) ||
    classifyUnsettledPurchaseDocument(text)
  )
    return null;
  const date = salesHeaderDate(text, visual.transaction_date);
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((row) => row.trim());
  const merchant = rows[0];
  if (
    !date ||
    typeof visual.merchant_raw !== "string" ||
    identity(merchant) !== identity(visual.merchant_raw)
  )
    return null;
  const start = rows.findIndex((row) => /^QTY DESCRIPTION AMOUNT$/i.test(row));
  const footer = rows.findIndex((row) => /^Total QTY:\s*\d+$/i.test(row));
  if (start < 1 || footer <= start || footer - start > 500) return null;
  const expectedUnits = Number(rows[footer].split(":")[1]);
  const payment = rows.slice(footer + 1, footer + 8);
  const labels = [
    "AMOUNT DUE",
    "Cash",
    "Change",
    "VATABLE SALE",
    "VAT AMOUNT",
    "VAT EXEMPT SALE",
    "ZERO RATED SALE",
  ];
  const amounts = labels.map((label, i) => {
    const match = new RegExp(
      "^" + label + "\\s*:\\s*(\\d{1,8}(?:[,.]\\d{3})*\\.\\d{2})$",
      "i",
    ).exec(payment[i] ?? "");
    return match ? Number(match[1].replace(/[.,]/g, "")) : NaN;
  });
  const [total, cash, change, net, vat, exempt, zero] = amounts;
  if (
    !(total > 0) ||
    net + vat !== total ||
    cash - change !== total ||
    exempt !== 0 ||
    zero !== 0 ||
    Math.abs(Math.round(net * 0.12) - vat) > 1 ||
    cents(String(visual.total)) !== total ||
    (base.total && cents(base.total) !== total)
  )
    return null;

  const goods: ReceiptPreviewResult["items"] = [];
  let sum = 0,
    units = 0,
    i = start + 1;
  while (i < footer) {
    const head = /^(\d{1,3})\s+(.+?)\s+([\d,]+\.\d{2})$/.exec(rows[i++]);
    if (!head || !/\p{L}/u.test(head[2])) return null;
    let label = head[2],
      unit = NaN;
    while (i < footer && !/^\d{1,3}\s/.test(rows[i])) {
      const next = rows[i++];
      const match = /^(.*?)\s*[@G]P(\d+\.\d{2})(?:ea|8a)$/i.exec(next);
      if (match) {
        if (match[1]) label += " " + match[1];
        unit = cents(match[2]);
        break;
      }
      label += " " + next;
      if (label.length > 160) return null;
    }
    const quantity = +head[1],
      amount = cents(head[3]);
    const line = visual.line_items[goods.length];
    if (
      !quantity ||
      unit * quantity !== amount ||
      !line ||
      line.quantity !== quantity ||
      cents(String(line.amount)) !== amount ||
      cents(String(line.unit_price)) !== unit ||
      typeof line.description !== "string" ||
      line.confidence_score < 80
    )
      return null;
    // Use the visual label only when the optical description accounts for it.
    // Preserve optically detected stock codes omitted by the visual parser.
    const [body, code] = label.split(/\s+(?=[A-Z]{1,4}#)/i, 2);
    const target = code && !line.description.includes("#") ? body : label;
    if (
      receiptEditDistance(identity(line.description), identity(target)) >
      Math.max(1, Math.floor(target.length * 0.18))
    )
      return null;
    const description =
      target === body && code
        ? line.description + " " + code
        : line.description;
    goods.push({
      description,
      quantity,
      unitPrice: (unit / 100).toFixed(2),
      amount: (amount / 100).toFixed(2),
    });
    units += quantity;
    sum += amount;
  }
  if (
    goods.length !== visual.line_items.length ||
    units !== expectedUnits ||
    sum !== total
  )
    return null;
  return {
    ...base,
    merchantName: merchant,
    currency: "PHP",
    currencySource: "receipt_location" as const,
    total: (total / 100).toFixed(2),
    items: goods,
    billDate: date + "T00:00:00.000Z",
    disputedSaleDate: false,
    sectionEvidence: { ...base.sectionEvidence, currency: "PHP", date },
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(65, base.confidence),
  };
}
