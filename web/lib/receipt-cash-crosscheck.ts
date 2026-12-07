// A plausible but wrong subtotal can make the visual reader's summary balance.
// Check a separate printed payable against tender and change before accepting it.
export function rupiahCashConflict(text: string, raw: Record<string, unknown>) {
  if (
    !Number(raw.total) ||
    /\b(?:refund|void|cancelled|unpaid|deposit|split payment|rounding|pembulatan|discount|tip|service)\b/i.test(
      text,
    )
  )
    return null;
  const rows = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const money = (s: string) =>
    /^\d{1,3}(?:[.,]\d{3})+$/.test(s) ? Number(s.replace(/[.,]/g, "")) : NaN;
  const summary = rows
    .join("\n")
    .match(
      /(?:^|\n)(?:(?:dine in|take away|grand) )?total\s*:?\s*(?:rp\.?\s*)?([\d.,]+)\s+cash\s*:?\s*(?:[re]p\.?\s*)?([\d.,]+)\s+(?:change|ehange|kembali)\s*:?\s*(?:rp\.?\s*)?([\d.,]+)$/i,
    );
  if (!summary || (text.match(/\btotal\b/gi) ?? []).length !== 1) return null;
  const [due, cash, change] = summary.slice(1).map(money);
  if (
    ![due, cash, change].every(Number.isSafeInteger) ||
    due <= 0 ||
    cash - change !== due ||
    due === Number(raw.total)
  )
    return null;
  const disputed = {
    due,
    items: [] as { description: string; amount: string }[],
    tax: 0,
  };
  const tax = Number(raw.tax);
  const before = rows.join("\n").slice(0, summary.index).split("\n");
  const taxLine = before.pop()?.replace(/^(?:tax|pb1)\s*:?\s*/i, "") ?? "";
  if (
    !Array.isArray(raw.line_items) ||
    !raw.line_items.length ||
    !(tax > 0) ||
    money(taxLine) !== tax ||
    [raw.discount, raw.service_charge, raw.tip, raw.rounding].some(
      (v) => Number(v) !== 0 && v != null,
    )
  )
    return disputed;
  // A damaged subtotal is exactly the field in dispute. Require the complete
  // ordered purchase column and a separately printed tax before retaining rows.
  if (
    !/^su\S*\s+[\d.,]+$/i.test(before.pop() ?? "") ||
    before.length !== raw.line_items.length
  )
    return disputed;
  const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const items = [];
  for (const [i, item] of raw.line_items.entries()) {
    const value = Number(item?.amount),
      label = String(item?.description ?? "").trim();
    const price = before[i].match(/\s([\d.,]+)$/);
    const optical = words(before[i].slice(0, price?.index));
    const visual = words(label);
    const differences = [...optical].filter(
      (letter, j) => letter !== visual[j],
    ).length;
    if (
      visual.length !== optical.length ||
      differences > Math.floor(visual.length / 4) ||
      !price ||
      money(price[1]) !== value ||
      value <= 0 ||
      !/[a-z]/i.test(label) ||
      /\b(?:total|cash|change|tax|paid|tender|card)\b/i.test(label) ||
      (item.currency && item.currency !== "IDR") ||
      (item.quantity != null && Number(item.quantity) !== 1) ||
      (item.unit_price != null && Number(item.unit_price) !== value)
    )
      return disputed;
    items.push({ description: label, amount: value.toFixed(2) });
  }
  return items.reduce((n, i) => n + Number(i.amount), tax) === due
    ? { due, items, tax }
    : disputed;
}
