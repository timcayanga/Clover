import type { OpticalTextLine } from "./device-text-evidence";

// A payment summary may be followed by one or more component tax invoices.
// Require the same price independently in the summary and payment sections
// before treating those invoices as supporting pages of the same purchase.
export function settledRideSummary(boxes: OpticalTextLine[]) {
  const rows = [...boxes].sort((a, b) => a.box[1] - b.box[1]);
  const summary = rows.find((row) =>
    /^payment summary$/i.test(row.text.trim()),
  );
  const invoice = rows.find((row) => /^tax invoice$/i.test(row.text.trim()));
  if (!summary || !invoice || summary.box[1] > 0.12) return null;
  const top = rows.filter(
    (row) => row.box[1] >= summary.box[1] && row.box[3] < invoice.box[1],
  );
  if (
    !top.some((row) => /^time of ride$/i.test(row.text.trim())) ||
    !top.some((row) => /^ride id$/i.test(row.text.trim()))
  )
    return null;
  const unique = (pattern: RegExp) => {
    const hits = top.filter((row) => pattern.test(row.text.trim()));
    return hits.length === 1 ? hits[0] : null;
  };
  const table = unique(/^bill details$/i);
  const total = unique(/^total amount$/i);
  const paid = unique(/^you paid using$/i);
  if (
    !table ||
    !total ||
    !paid ||
    table.box[3] >= total.box[1] ||
    total.box[3] >= paid.box[1]
  )
    return null;
  const atPrice = (row: OpticalTextLine) => {
    const m = /^(?:[·*₹$€£]|INR|USD|EUR|GBP)?\s*(\d{1,7}\.\d\d)$/i.exec(
      row.text.trim(),
    );
    return m ? Math.round(Number(m[1]) * 100) : null;
  };
  const basket = top.filter(
    (row) => row.box[1] >= table.box[3] && row.box[3] <= total.box[1],
  );
  const labels = basket.filter(
    (row) => row.box[0] < 0.5 && /\p{L}/u.test(row.text),
  );
  const prices = basket.filter(
    (row) => row.box[0] >= 0.5 && atPrice(row) !== null,
  );
  if (
    !labels.length ||
    labels.length !== prices.length ||
    basket.length !== labels.length + prices.length
  )
    return null;
  const overlaps = (a: OpticalTextLine, b: OpticalTextLine) =>
    Math.min(a.box[3], b.box[3]) - Math.max(a.box[1], b.box[1]) >
    0.35 * Math.min(a.box[3] - a.box[1], b.box[3] - b.box[1]);
  const items = [];
  let cents = 0;
  for (const label of labels) {
    const matches = prices.filter((row) => overlaps(row, label));
    if (
      matches.length !== 1 ||
      labels.filter((row) => overlaps(row, matches[0])).length !== 1
    )
      return null;
    const price = atPrice(matches[0])!;
    cents += price;
    items.push({
      description: label.text.trim(),
      amount: (price / 100).toFixed(2),
    });
  }
  const payable = top.filter(
    (row) =>
      row.box[0] > total.box[2] &&
      overlaps(total, row) &&
      atPrice(row) !== null,
  );
  const settlement = top.filter(
    (row) => row.box[1] >= paid.box[3] && atPrice(row) !== null,
  );
  if (
    !cents ||
    payable.length !== 1 ||
    settlement.length !== 1 ||
    atPrice(payable[0]) !== cents ||
    atPrice(settlement[0]) !== cents
  )
    return null;
  const logos = top.filter(
    (row) =>
      row.box[0] > summary.box[2] &&
      overlaps(row, summary) &&
      /^[\p{L}][\p{L}\p{N} '&.-]{1,48}$/u.test(row.text.trim()) &&
      rows.some(
        (other) =>
          other.box[1] >= invoice.box[1] &&
          other.box[1] < invoice.box[3] + 0.025 &&
          other.box[0] > invoice.box[2] &&
          other.text.trim() === row.text.trim(),
      ),
  );
  // Currency markers must accompany financial values. Map attribution and
  // copyright text often resemble currency symbols on ride screenshots.
  const monetaryRows = [...prices, ...payable, ...settlement];
  const explicit = monetaryRows
    .map((row) => row.text.trim().match(/^(INR|USD|GBP|EUR|₹|[$£€])/i)?.[1])
    .filter(Boolean);
  const currencies = new Set(
    explicit.map((value) =>
      value === "₹"
        ? "INR"
        : value === "€"
          ? "EUR"
          : value === "£"
            ? "GBP"
            : value?.toUpperCase(),
    ),
  );
  if (currencies.size > 1) return null;
  const domesticIndia =
    top.some((row) => /\bIndia\b/i.test(row.text)) &&
    rows.some((row) => /^GST (?:number|no)\b/i.test(row.text)) &&
    rows.some((row) => /^(?:C|S)GST\b/i.test(row.text));
  const [printed] = currencies;
  const currency =
    currencies.size === 1 && printed !== "$"
      ? printed
      : !currencies.size && domesticIndia
        ? "INR"
        : undefined;
  const logo = logos.length === 1 ? logos[0].text.trim() : null;
  // An operator can identify its trading name in ordinary type as well as
  // its stylized logo. Use the spelling printed twice in its role disclosure.
  const fold = (s: string) => s.toLowerCase().replace(/ı/g, "i");
  const aliases = new Set(rows.flatMap(({text}) => {
    const m = /\(([\p{L}][\p{L} '&.-]{1,45})\)\.\s+\1\s+acts (?:only )?as (?:an? )?(?:electronic commerce |payment |transport )?operator\b/iu.exec(text);
    return m && logo && fold(m[1]) === fold(logo) ? [m[1]] : [];
  }));
  const [operator] = aliases;
  return {
    items,
    corroboratedOperator: aliases.size === 1,
    currency,
    printedCurrency: !!printed && printed !== "$",
    merchantRegion: logos.length === 1 ? {
      field: "merchant" as const,
      top: Math.max(0, logos[0].box[1] - .01),
      bottom: Math.min(1, logos[0].box[3] + .008),
      left: Math.max(0, logos[0].box[0] - .045),
      right: Math.min(1, logos[0].box[2] + .045)
    } : null,
    rideTime: top.filter(row => row.box[0] > .5 && top.some(label =>
      /^time of ride$/i.test(label.text.trim()) && overlaps(label, row))).map(row => row.text),
    total: (cents / 100).toFixed(2),
    merchant: aliases.size === 1 ? operator : logo,
    region: { top: 0, bottom: (settlement[0].box[3] + invoice.box[1]) / 2 },
  };
}
