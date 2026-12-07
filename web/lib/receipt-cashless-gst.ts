// A tax invoice alone does not prove payment. Require a single register
// table followed by matching subtotal, GST-inclusive total and card tender.
export function cashlessGstTable(source: string) {
  if (!/cashless (?:visa|mastercard)/i.test(source)) return null;
  const t = source.trim().replace(/\r/g, "");
  if (
    !/^Singapore +\d{6}$/im.test(t) ||
    !/^TAX INVOICE$/im.test(t) ||
    /\b(?:refund|void|pending|declined|cancelled|canceled|unpaid|partial|partially|rejected|unsuccessful|overdue|reversed|authorization|preauthorization|balance|due|outstanding|quote|estimate|deposit|change|discount|tip|gratuity|failed|reversal|adjustment|provisional|USD|EUR|MYR)\b/i.test(
      t,
    )
  )
    return null;
  const parts = t.split(/^QTY +ITEM +TOTAL$/im);
  if (
    parts.length !== 2 ||
    /\b(?:total|payment|paid|cashless|tender)\b|\d+\.\d\d\b/i.test(parts[0])
  )
    return null;
  const merchantName = parts[0].split("\n")[0].trim();
  if (
    !/^[\p{L}][\p{L}\d '&.’-]{2,79}$/u.test(merchantName) ||
    /invoice|receipt/i.test(merchantName)
  )
    return null;
  if (
    (parts[0].match(/\b\d{1,4}[./-]\d{1,2}[./-]\d{1,4}\b/g) ?? []).length !== 1
  )
    return null;
  const stamps = [...parts[0].matchAll(/\b(\d\d)\/(\d\d)\/(20\d\d)\b/g)];
  if (stamps.length !== 1) return null;
  const [, d, m, y] = stamps[0],
    day = y + "-" + m + "-" + d;
  if (
    Number(d) <= 12 ||
    !Number.isFinite(Date.parse(day)) ||
    new Date(day).toISOString().slice(0, 10) !== day ||
    Date.parse(day) > Date.now() + 86400000
  )
    return null;
  const rows = parts[1].trim().split("\n");
  const summary =
    /^Subtotal +(\d{1,6}\.\d\d)\n(?:Take-Out|Dine-In) Total \(incl GST\) +\1\nCashless (Visa|Mastercard) +\1\nTOTAL INCLUDES GST OF +(\d{1,6}\.\d\d)$/i.exec(
      rows.splice(-4).join("\n"),
    );
  if (!summary || rows.length < 2 || rows.length > 100) return null;
  const [, total, paymentMethod, gst] = summary;
  const cents = (s: string) => Math.round(Number(s) * 100);
  if (!cents(gst) || cents(gst) >= cents(total)) return null;
  const items = [];
  for (const row of rows) {
    const match = /^1 +(\p{L}[\p{L}\d '&./()-]{1,80}?) +(\d{1,6}\.\d\d)$/u.exec(
      row,
    );
    if (
      !match ||
      !cents(match[2]) ||
      /\b(?:tax|gst|subtotal|total|cashless|visa|mastercard)\b/i.test(match[1])
    )
      return null;
    items.push({ description: "1 " + match[1], amount: match[2] });
  }
  if (items.reduce((n, i) => n + cents(i.amount), 0) !== cents(total))
    return null;
  return {
    merchantName,
    billDate: day + "T00:00:00.000Z",
    items,
    total,
    subtotal: total,
    paymentMethod,
  };
}
