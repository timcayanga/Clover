import { repeatedReceiptBrand } from "../../shared/receipt-printed-brand";
type Box = { text: string; box: number[] };
const key = (s: string) =>
  s
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\d]/gu, "");
const keyWords = (s: string) => s.toLowerCase().match(/[a-z]+/g) ?? [];
const kind = /^(restaurant|caf[eé]|bakery|bar|market|hotel|grill)$/i;
const plausible = (s: string) =>
  s.length >= 3 &&
  s.length <= 75 &&
  /^[\p{L}][\p{L}\p{M} '\u2019&.,-]*$/u.test(s) &&
  !/\b(?:cash|welcome|paid|invoice|bill|receipt|ticket|total|thank|guest|tender|table|server|tax|visit|phone|sale|copy)\b/i.test(
    s,
  );
export function readMerchantHeading(
  current: string | null,
  boxes: Box[],
): string | null {
  const name = key(current ?? "");
  const rows = boxes
    .filter((b) => b.box[1] < 0.38)
    .sort((a, b) => a.box[1] - b.box[1])
    .slice(0, 8);
  const ordered = [...boxes].sort((a, b) => a.box[1] - b.box[1]);
  const repeated = repeatedReceiptBrand(
    current,
    ordered.slice(0, 12).map((b) => b.text),
  );
  if (repeated) return repeated;
  // A merchant's printed web address can confirm a missing letter in its logo.
  // Restrict this to single-word headings and domains printed before the sale.
  const heading = rows[0]?.text.trim() ?? "";
  if (/^[a-z]{3,30}$/i.test(heading) && plausible(heading)) {
    const domains = new Set<string>();
    for (const row of ordered.slice(0, 14)) {
      if (/\b(?:subtotal|qty|cashier|quantity)\b/i.test(row.text)) break;
      const site =
        /\bwww\.\s*([a-z]{4,31})\.\s*(?:com|restaurant|cafe|net|shop)\b/i.exec(
          row.text,
        );
      if (site) domains.add(site[1].toLowerCase());
    }
    if (domains.size === 1) {
      const brand = [...domains][0],
        printed = heading.toLowerCase();
      if (
        brand === printed ||
        (brand.length === printed.length + 1 &&
          [...brand].some(
            (_, i) => brand.slice(0, i) + brand.slice(i + 1) === printed,
          ))
      ) {
        return heading === heading.toUpperCase()
          ? brand.toUpperCase()
          : brand[0].toUpperCase() + brand.slice(1);
      }
    }
  }
  // An address sometimes wins the merchant ranking when the logo is faint.
  // Require that exact address below the first heading and a printed phone
  // or postal address nearby. Join a split letter only with a second spelling.
  const address = rows[1]?.text.trim() ?? "";
  if (
    name &&
    name === key(address) &&
    /^\d+\s+[\p{L}][^$£€₱]*$/u.test(address) &&
    !/\d+[.,]\d\d/.test(address) &&
    plausible(heading) &&
    ordered
      .slice(2, 8)
      .some((b) =>
        /^(?:tel(?:ephone)?|phone)\s*[:(]|^singapore\s+\d{6}$/i.test(b.text),
      )
  ) {
    const tokens = new Set(ordered.slice(2).flatMap((b) => keyWords(b.text)));
    return heading.replace(
      /\b([a-z]{3,}) ([a-z])\b/gi,
      (original, left, right) =>
        tokens.has((left + right).toLowerCase()) ? left + right : original,
    );
  }
  for (let i = 0; i < Math.min(ordered.length - 2, 18); i++) {
    const match = /^restaurant:\s+(.+)$/i.exec(ordered[i].text);
    if (!match || !plausible(match[1])) continue;
    const next = ordered[i + 1].text.trim();
    if (/^address:\s*$/i.test(next)) return match[1];
    if (plausible(next) && /^address:\s*$/i.test(ordered[i + 2].text.trim()))
      return match[1] + " " + next;
  }
  for (let i = 0; i + 2 < rows.length; i++) {
    const a = rows[i],
      b = rows[i + 1],
      c = rows[i + 2];
    // The merchant identity ends where the printed street address starts.
    if (!/^\d{1,6}\s+[\p{L}]/u.test(c.text) || b.box[1] - a.box[3] > 0.09)
      continue;
    const heading = a.text.trim(),
      following = b.text.trim();
    if (
      key(heading) === "receipt" &&
      name === "receipt" &&
      plausible(following)
    )
      return following;
    if (
      plausible(heading) &&
      plausible(following) &&
      (name === key(heading) || name === key(following))
    ) {
      if (
        (heading.endsWith("&") && name === key(heading)) ||
        (kind.test(following) && name === key(following))
      )
        return heading + " " + following;
    }
  }
  return current;
}
