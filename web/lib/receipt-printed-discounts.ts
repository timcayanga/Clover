// Recover item-level credits only from explicit negative amounts. Some tills
// print a net subtotal while listing gross purchases. Preserve the original
// evidence and normalize the working subtotal to gross exactly once.
export function printedRupiahDiscounts(
  text: string,
  raw: Record<string, unknown>,
) {
  if (
    !Array.isArray(raw.line_items) ||
    !raw.line_items.length ||
    Number(raw.confidence_score) < 75 ||
    !(Number(raw.confidence_score) <= 100) ||
    /\b(?:refund|void|cancelled|unpaid|deposit|rounding|pembulatan)\b/i.test(
      text,
    )
  )
    return null;
  const rows = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const money = (s: string) => Number(s.replace(/[.,]/g, ""));
  const credits: number[] = [];
  const printedPrices: number[] = [];
  const free: string[] = [];
  const totals: number[] = [],
    subtotals: number[] = [];
  const taxes: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const summary =
      /^(sub\s*total|grand total|total|tax(?:\s*\([\d.]+%\))?)\s*:?\s*(?:Rp\.?\s*)?(\d{1,3}(?:[.,]\d{3})+|\d+)$/i.exec(
        row,
      );
    if (summary) {
      (/^sub/i.test(row) ? subtotals : /^tax/i.test(row) ? taxes : totals).push(
        money(summary[2]),
      );
      continue;
    }
    if (/^disc item\b/i.test(row)) {
      const amount = /^(?:amount\s+)?-(\d{1,3}(?:[.,]\d{3})+|\d+)$/i.exec(
        rows[++i] ?? "",
      );
      if (!amount) return null;
      const rate = /([\d.]+)%/.exec(row);
      const value = money(amount[1]);
      if (
        rate &&
        Math.round(
          (printedPrices[printedPrices.length - 1] * Number(rate[1])) / 100,
        ) !== value
      )
        return null;
      credits.push(value);
      continue;
    }
    const inline = /\bdiscount\b[^\d]*\((\d{1,3}(?:[.,]\d{3})+)\)$/i.exec(row);
    if (inline) {
      credits.push(money(inline[1]));
      continue;
    }
    if (/\b(?:discount|disc|refund)\b/i.test(row)) return null;
    const price = /^(.+?)\s+(\d{1,3}(?:[.,]\d{3})+|0)$/.exec(row);
    if (
      !price ||
      /^(cash|change|paid|total|tax|card|other|amount|service|tender|debit|visa)\b/i.test(
        row,
      )
    )
      continue;
    const value = money(price[2]);
    if (value) printedPrices.push(value);
    else if (/^[\p{L}][\p{L} .'-]{2,64}$/u.test(price[1])) free.push(price[1]);
  }
  if (
    !credits.length ||
    credits.some((n) => !Number.isSafeInteger(n) || n <= 0) ||
    totals.length !== 1 ||
    subtotals.length !== 1 ||
    taxes.length > 1 ||
    totals[0] !== Number(raw.total) ||
    (taxes[0] ?? 0) !== Number(raw.tax ?? 0) ||
    Number(raw.service_charge ?? 0) !== 0 ||
    Number(raw.tip ?? 0) !== 0
  )
    return null;
  const purchases = raw.line_items.filter((i) => Number(i?.amount) > 0);
  if (
    purchases.length !== printedPrices.length ||
    purchases.some((item, i) => Number(item.amount) !== printedPrices[i]) ||
    raw.line_items.some((i) => i?.amount == null || Number(i.amount) < 0)
  )
    return null;
  const gross = printedPrices.reduce((a, b) => a + b, 0),
    discount = credits.reduce((a, b) => a + b, 0);
  if (
    gross - discount !== subtotals[0] ||
    subtotals[0] + (taxes[0] ?? 0) !== totals[0] ||
    ![0, gross, subtotals[0]].includes(Number(raw.subtotal ?? 0)) ||
    ![0, discount].includes(Math.abs(Number(raw.discount ?? 0)))
  )
    return null;
  // Each free row needs its own printed zero. Do not synthesize a purchase
  // from footer text, even if that would leave the payable unchanged.
  const remaining = [...free];
  for (const item of raw.line_items.filter((i) => Number(i.amount) === 0)) {
    const index = remaining.findIndex(
      (label) => label.toLowerCase() === String(item.description).toLowerCase(),
    );
    if (index < 0) return null;
    remaining.splice(index, 1);
  }
  const extras = remaining
    .filter((label) => /^(?:plastik|bag|paper bag|carry bag)\b/i.test(label))
    .map((description) => ({ description, amount: 0 }));
  return {
    backup: {
      ...raw,
      subtotal: gross,
      discount,
      line_items: [...raw.line_items, ...extras],
    },
    parts: credits.map((n) => n.toFixed(2)),
  };
}
