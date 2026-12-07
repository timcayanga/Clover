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
  const repeated = summaryCredit(rows, raw, raw.line_items);
  if (repeated) return repeated;
  let verifiedRates = 0;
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
    // A wrapped extension is usable only with the same printed quantity,
    // unit price, product and extended price in the independent read.
    const count = /^([1-9]\d?)\s*[x×]$/i.exec(row);
    if (count && /^\d{3,9}$/.test(rows[i+1] ?? "") &&
        /^\d{1,3}(?:[.,]\d{3})+$/.test(rows[i+3] ?? "")) {
      const quantity = Number(count[1]);
      const unit = Number(rows[i+1]);
      const amount = money(rows[i+3]);
      const matching = raw.line_items.filter(item =>
        item?.description === rows[i+2] && Number(item.quantity) === quantity &&
        Number(item.unit_price) === unit && Number(item.amount) === amount);
      if (matching.length !== 1 || quantity * unit !== amount) return null;
      printedPrices.push(amount);
      i += 3;
      continue;
    }
    if (/^disc ite[mh]\b/i.test(row)) {
      const amount = /^(?:a[mh]ount\s+)?-(\d{1,3}(?:[.,]\d{3})+|\d+)$/i.exec(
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
      if (rate && printedPrices.length === credits.length + 1) verifiedRates++;
      credits.push(value);
      continue;
    }
    const inline = /\bdiscount\b[^\d]*\((\d{1,3}(?:[.,]\d{3})+)\)$/i.exec(row);
    if (inline) {
      const value = money(inline[1]);
      const rate = /\(([\d.]+)%\)\s*$/.exec(rows[i + 1] ?? "");
      if (rate) {
        if (
          Math.round(
            (printedPrices[printedPrices.length - 1] * Number(rate[1])) / 100,
          ) !== value
        )
          return null;
        if (printedPrices.length === credits.length + 1) verifiedRates++;
      }
      credits.push(value);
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
    (![0, discount].includes(Math.abs(Number(raw.discount ?? 0))) &&
      !(
        credits.length > 1 &&
        verifiedRates === credits.length &&
        credits.length === purchases.length &&
        credits.every((credit, i) => credit < printedPrices[i]) &&
        Number(raw.subtotal) === subtotals[0]
      ))
  )
    return null;
  // Each free row needs its own printed zero. Do not synthesize a purchase
  // from footer text, even if that would leave the payable unchanged.
  const remaining = [...free];
  const restored = raw.line_items.map((i) => ({ ...i }));
  for (const item of restored.filter((i) => Number(i.amount) === 0)) {
    let index = remaining.findIndex(
      (label) => label.toLowerCase() === String(item.description).toLowerCase(),
    );
    // Packaging labels often differ by one faint letter. Require a unique
    // printed zero-price bag, preserving the provider text in the raw read.
    if (index < 0 && /^plastik |^paper bag /i.test(item.description)) {
      const name = String(item.description).toLowerCase();
      const near = remaining.flatMap((label, j) =>
        label.length === name.length &&
        label.slice(0, 7).toLowerCase() === name.slice(0, 7) &&
        [...label.toLowerCase()].filter((c, k) => c !== name[k]).length === 1
          ? [j]
          : [],
      );
      if (near.length === 1) {
        index = near[0];
        item.description = remaining[index];
      }
    }
    // A free item may differ by one letter between readers. Preserve
    // the visual spelling only with a unique zero row and verified rates.
    if (index < 0 && verifiedRates === purchases.length &&
        Number(item.confidence_score) >= 90 && Number(item.confidence_score) <= 100 &&
        /^[a-z]{4,} [a-z]{4,}$/i.test(item.description)) {
      const name = item.description.toLowerCase();
      const near = remaining.flatMap((label, j) =>
        label.length === name.length && label.split(" ")[0].toLowerCase() === name.split(" ")[0] &&
        [...label.toLowerCase()].filter((letter,k) => letter !== name[k]).length === 1 ? [j] : []);
      if (near.length === 1) index = near[0];
    }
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
      line_items: [...restored, ...extras],
    },
    parts: credits.map((n) => n.toFixed(2)),
  };
}

// Some tills repeat one membership credit below a gross subtotal. Require
// both printed negatives and the entire settlement before collapsing it.
function summaryCredit(
  rows: string[],
  raw: Record<string, unknown>,
  items: Record<string, unknown>[],
) {
  const negative = items.filter((i) => Number(i?.amount) < 0);
  const purchases = items.filter((i) => Number(i?.amount) > 0);
  if (
    negative.length !== 1 ||
    !purchases.length ||
    purchases.length + 1 !== items.length ||
    Number(raw.service_charge ?? 0) ||
    Number(raw.tip ?? 0) ||
    Number(raw.rounding ?? 0)
  )
    return null;
  const lines = rows.join("\n");
  const tail =
    /^(.+?)\s+-(\d{1,3}(?:[.,]\d{3})+)\nsubtotal:?\s+([\d.,]+)\ndiscount:?\s+-([\d.,]+)\n(?:pb1|tax):?\s+([\d.,]+)\ntotal:?\s+([\d.,]+)(?:\ncash:?\s+([\d.,]+))?$/im.exec(
      lines,
    );
  if (
    !tail ||
    tail.index + tail[0].length !== lines.length ||
    !/\b(?:member|discount|promo|rebate)\b/i.test(tail[1])
  )
    return null;
  const money = (s: string) =>
    /^(?:\d+|\d{1,3}(?:[.,]\d{3})+)$/.test(s)
      ? Number(s.replace(/[.,]/g, ""))
      : NaN;
  const credit = money(tail[2]),
    gross = money(tail[3]),
    tax = money(tail[5]),
    due = money(tail[6]);
  if (
    credit <= 0 ||
    due <= 0 ||
    money(tail[4]) !== credit ||
    Number(negative[0].amount) !== -credit ||
    Math.abs(Number(raw.discount)) !== credit ||
    Number(raw.subtotal) !== gross ||
    Number(raw.tax) !== tax ||
    Number(raw.total) !== due ||
    gross - credit + tax !== due ||
    (tail[7] && money(tail[7]) !== due) ||
    purchases.reduce((n, i) => n + Number(i.amount), 0) !== gross
  )
    return null;
  const body = lines.slice(0, tail.index).trim().split("\n");
  if (
    body.length !== purchases.length * 2 ||
    !purchases.every((item, i) => {
      const name = String(item.description ?? "")
        .trim()
        .toLowerCase();
      return (
        name.length >= 3 &&
        body[2 * i].toLowerCase().endsWith(name) &&
        money(body[2 * i + 1]) === Number(item.amount)
      );
    })
  )
    return null;
  return {
    backup: { ...raw, discount: credit, line_items: purchases },
    parts: [credit.toFixed(2)],
  };
}
