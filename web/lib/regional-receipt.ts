import type { ReceiptPreviewResult } from "./split-bill";

// Suggestions only. Never turn regional number formatting into proof of payment.
function malaysianDate(text: string) {
  const dates = new Set<string>();
  for (const m of text.matchAll(
    /\b(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})\b/g,
  )) {
    // A short ambiguous day and a two-digit year can be a clipped stamp.
    if (m[1].length === 1 && m[3].length === 2) return null;
    const day = +m[1],
      month = +m[2],
      year = +m[3] + (m[3].length === 2 ? 2000 : 0);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      year < 2000 ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    )
      return null;
    dates.add(date.toISOString().slice(0, 10));
  }
  return dates.size === 1 ? [...dates][0] : null;
}

function header(lines: string[]) {
  for (const [index, raw] of lines.slice(0, 6).entries()) {
    const next = lines[index + 1] ?? "";
    const line = /^sdn\.?\s*bhd\.?$/i.test(next)
      ? raw + " " + next
      : next.toUpperCase().startsWith(raw.toUpperCase() + " ") &&
          /\bsdn\.?\s*bhd\b/i.test(next)
        ? next
        : raw;
    if (
      /^(?:tax invoice|cash sale|receipt|invoice|posted|thank you|account|no\.|lot\b|tel\b|date\b|gst\b|address|copy\b)/i.test(
        line,
      )
    )
      continue;
    const name = line
      .replace(/\s+(?:phone|tel)\b.*$/i, "")
      .replace(/\bSDN[. ]+B(?:MD|H)\.?$/i, "SDN BHD")
      .replace(/\bSDN[. ]+HHD\.?$/i, "SDN BHD")
      .replace(/\s5\/B$/i, " S/B")
      .replace(/\s*\((?:co\.|\d{3,}-).*$/i, "")
      .replace(/\s+\d{5,}-[A-Z]\b.*/i, "")
      .trim();
    if (
      /[a-z]{3}/i.test(name) &&
      !/\b(?:jalan|jln|street|cashier|customer|registration|counter)\b|[:@]/i.test(
        name,
      )
    )
      return name;
  }
  return null;
}

function rupiah(value: string) {
  const digits = value.replace(/[.,]/g, "");
  return Number.isSafeInteger(+digits) && +digits > 0 ? +digits : null;
}
const integer = String.raw`(?:\d{1,3}(?:,\d{3})+|\d{1,3}(?:\.\d{3})+|\d+)`;
const price = new RegExp(String.raw`(?:^|\s)(?:Rp\.?\s*)?(${integer})$`, "i");
function purchases(rows: string[], total: number) {
  const items = [];
  let pending = "";
  for (const row of rows) {
    if (
      /^(?:sub\s*t|total|tax|service|cash|change|discount|pb\s*1|rounding|payment|tunai|kembali|ppn|grand\s+total)/i.test(
        row,
      )
    )
      break;
    const match = price.exec(row);
    let label = match ? row.slice(0, match.index).trim() : row;
    label = label
      .replace(/^\d+\s*[x×]\s*[\d.,]+$/i, "")
      .replace(/^\d+\s+/, "")
      .trim();
    if (!match) {
      pending = label;
      continue;
    }
    const amount = rupiah(match[1]);
    const description = label || pending;
    pending = "";
    if (
      amount &&
      /[a-z]{2}/i.test(description) &&
      !/\b(?:serial|invoice|table|qty|price|phone|date|visa|card|gcash|debit|items|subtotal|time|receipt)\b/i.test(
        description,
      )
    )
      items.push({ description, amount: amount.toFixed(2) });
  }
  return items.reduce((sum, i) => sum + Number(i.amount), 0) === total
    ? items
    : [];
}

export function regionalSuggestion(
  text: string,
  preview: ReceiptPreviewResult,
  allowDate: boolean,
  allowAmount = true,
): ReceiptPreviewResult {
  const idr = preview.currency === "IDR";
  if (
    (!idr && preview.currency !== "MYR") ||
    preview.currencyWarning ||
    /\b(?:refund|void|cancelled|credit note|quotation|estimate|proforma)\b/i.test(
      text,
    )
  )
    return preview;
  const lines = text
    .split(/\r?\n/)
    .map((s) => s.trim().replace(/(\d)([.,])\s+(?=\d)/g, "$1$2"))
    .filter(Boolean);
  if (!idr) {
    if (!/\b(?:malaysia|myr|sdn\s*bhd|jalan)\b|\bRM(?=\s|\d|\))/i.test(text))
      return preview;
    // A disputed payable must not erase an independently legible header.
    const merchant = header(lines);
    const name =
      merchant &&
      (!preview.merchantName ||
        /\b(?:jalan|jln)\b/i.test(preview.merchantName) ||
        preview.merchantName
          .toUpperCase()
          .startsWith(merchant.toUpperCase() + " ") ||
        merchant.toUpperCase() ===
          preview.merchantName.toUpperCase() + " SDN BHD")
        ? merchant
        : preview.merchantName;
    const date =
      preview.billDate ??
      (allowDate &&
      !/\b(?:expiry|expires|due date|valid until|delivery date|birth)\b/i.test(
        text,
      )
        ? malaysianDate(text)
        : null);
    if (name !== preview.merchantName || date !== preview.billDate)
      preview = {
        ...preview,
        merchantName: name,
        billDate: date,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(45, preview.confidence),
      };
  }
  if (!allowAmount) return preview;
  if (/[$₱€£]|\b(?:USD|PHP|EUR|SGD|GBP)\b/i.test(text)) return preview;
  // Cash less change can corroborate a damaged decimal separator. Never
  // derive a payable from tender alone, including when change is missing.
  const tenderCents = (label: string) => {
    const pattern = new RegExp(
      "^" + label + "\\s*:?\\s*(?:RM\\s*)?(\\d+)[.,](\\d{2})$",
      "i",
    );
    const hits = lines.map((l) => pattern.exec(l)).filter((m) => m !== null);
    return hits.length === 1 ? Number(hits[0][1] + hits[0][2]) : null;
  };
  const cash = tenderCents("cash(?: received)?"),
    change = tenderCents("change(?: due)?");
  const paid = cash !== null && change !== null ? cash - change : null;
  const values = new Set<number>();
  const final = new Set<number>();
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const row = lines[i].replace(/^[* ]+/, "");
    if (/^(?:gst|tax)\s+summary/i.test(row)) break;
    const label =
      /^(?:(?:grand|nett?|final|rounded)\s+)?total(?:\b|incl)|^(?:amount\s+)?due\b/i.exec(
        row,
      );
    if (
      !label ||
      /\b(?:qty|item|quantity|savings|discount|change|paid|items|supplies|excluding|excluded|excl|before|gross)\b/i.test(
        row,
      ) ||
      /^total\s+(?:gst|tax)\b/i.test(row)
    )
      continue;
    let tail = row
      .slice(label[0].length)
      .replace(/\b(?:rm|myr|idr|rp)\.?\s*/gi, " ")
      .trim();
    if (!/\d/.test(tail))
      tail +=
        " " + (lines[i + 1] ?? "").replace(/^(?:rm|myr|idr|rp)\.?\s*/i, "");
    tail = tail.replace(/^[\s.:=]+/, "").trim();
    if (/\b(?:USD|PHP|EUR|SGD|GBP)\b|[$₱€£]|-\s*\d/i.test(tail)) continue;
    if (!idr && paid !== null) {
      tail = tail.replace(/(\d+)[, ](\d{2})$/, (raw, whole, fraction) =>
        Number(whole + fraction) === paid ? whole + "." + fraction : raw,
      );
    }
    const match = idr
      ? price.exec(tail)
      : /(?:^|\s)(\d+(?:,\d{3})*\.\d{2})$/.exec(tail);
    if (!match) continue;
    // Never borrow a payment, item count or a tax-only amount from the next row.
    const qualifier = tail
      .slice(0, match.index)
      .replace(/[():,;.<>=@]/g, " ")
      .trim();
    if (
      qualifier &&
      !qualifier
        .split(/\s+/)
        .every((word) =>
          /^(?:amount|due|payable|rounded|adj|adjustment|sales?|incl\w*|of|with|after|rounding|gst|tax|rm|myr|idr|rp|\d+%)$/i.test(
            word,
          ),
        )
    )
      continue;
    if (/^(?:gst|tax)$/i.test(qualifier)) continue;
    const value = idr ? rupiah(match[1]) : Number(match[1].replace(/,/g, ""));
    if (!value || !Number.isFinite(value)) continue;
    end = Math.min(end, i);
    values.add(value);
    if (/\b(?:rounded|final|nett?|grand|after adj)\b/i.test(row))
      final.add(value);
  }
  const candidates = final.size ? final : values;
  if (values.size > 1 && !/rounding|subtotal|sub total/i.test(text))
    return preview;
  if (candidates.size !== 1) return preview;
  let value = [...candidates][0];
  if (!idr && !final.size) {
    // Never present the pre-rounding value when the net line is damaged.
    if (lines.some((l) => /^(?:n?ett?|rounded|final) total\b/i.test(l)))
      return preview;
    const adjustments = lines.filter((l) => /^rounding\b/i.test(l));
    if (adjustments.length) {
      const m =
        /^rounding(?: adj(?:ustment)?)?\s*:?\s*([+-]?)\s*(?:RM\s*)?([0O])[.]([0-9]{2})$/i.exec(
          adjustments[0],
        );
      if (m && Number(m[3]) > 0) {
        const adjusted =
          Math.round(value * 100) + (m[1] === "-" ? -1 : 1) * Number(m[3]);
        if (
          adjustments.length !== 1 ||
          Number(m[3]) > 5 ||
          adjusted !== (paid ?? cash)
        )
          return preview;
        value = adjusted / 100;
      } else if (!m && cash !== Math.round(value * 100)) return preview;
    }
  }
  if (!idr && paid !== null && Math.round(value * 100) !== paid) return preview;
  if (preview.total && Number(preview.total) !== value) return preview;
  let service = 0,
    tax = 0;
  if (idr)
    for (const row of lines.slice(0, end)) {
      const amount = price.exec(row);
      if (!amount) continue;
      if (/^service\b/i.test(row)) service += rupiah(amount[1]) ?? 0;
      if (/^(?:\d+%\s+)?(?:pb-?1|tax|ppn)\b/i.test(row))
        tax += rupiah(amount[1]) ?? 0;
    }
  const items = idr
    ? purchases(lines.slice(0, end), value - service - tax)
    : [];
  // Do not infer cents from a pre-rounding amount or a conflicting cash settlement.
  if (
    !idr &&
    !final.size &&
    /rounding[^\n]*[.,]\d*[1-9]/i.test(text) &&
    !lines.some(
      (l) =>
        /^(?:cash|card)\s*:?\s*(?:RM\s*)?/i.test(l) &&
        l.endsWith(value.toFixed(2)),
    )
  )
    return preview;
  if (idr && !items.length && !/\b(?:idr|rp|tunai|kembalian)\b/i.test(text))
    return preview;
  const replaceItems =
    items.length &&
    !preview.serviceCharge &&
    !preview.tax &&
    !preview.discount &&
    !preview.tip &&
    !preview.rounding &&
    preview.items.reduce((sum, i) => sum + Number(i.amount), 0) !== value;
  if (preview.total && !replaceItems) return preview;
  return {
    ...preview,

    total: value.toFixed(2),
    ...(replaceItems
      ? {
          items,
          serviceCharge: service ? service.toFixed(2) : null,
          tax: tax ? tax.toFixed(2) : null,
        }
      : {}),
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, preview.confidence),
  };
}
