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
    ordered.map((b) => b.text),
  );
  if (repeated) return repeated;
  // A large storefront logo above a tagline and a phone number can be read
  // as one merchant. Keep only the logo when the register corroborates it.
  const [logo, tagline, contact] = ordered;
  if (
    logo &&
    tagline &&
    contact &&
    plausible(logo.text) &&
    (name === key(tagline.text) || name === key(logo.text + tagline.text)) &&
    logo.box[3] - logo.box[1] > 1.6 * (tagline.box[3] - tagline.box[1]) &&
    /^\(?\s*\d{3}\s*\)?[ .-]+\d{3}[ .-]+\d{4}$/.test(contact.text.trim()) &&
    ordered
      .slice(3, 10)
      .some((row) => /\bST#\s*\d+.*\bOP#\s*\d+/i.test(row.text))
  ) {
    return logo.text.trim();
  }
  // A merchant's printed web address can confirm a missing letter in its logo.
  // Restrict this to single-word headings and domains printed before the sale.
  const heading = rows[0]?.text.trim() ?? "";
  // Strip a greeting only when the current name contains it and the header
  // is followed by a register identifier. Do not turn a loyalty invitation
  // or survey into the name of a business.
  const greeting = /^we\s?lcome to (.+)$/i.exec(heading);
  if (
    greeting &&
    key(heading) === name &&
    plausible(greeting[1]) &&
    !/\b(?:rewards|loyalty|club|survey|offer|program|website)\b/i.test(
      greeting[1],
    ) &&
    ordered
      .slice(1, 12)
      .some((b) =>
        /\b(?:store|check|receipt|order)\s*(?:no\.?|number)?\s*[#:]\s*\d+/i.test(
          b.text,
        ),
      )
  )
    return greeting[1];
  // A possessive storefront name can end in the city, followed by several
  // cuisine descriptors. Verify both the city on the address and that the
  // current guess consists entirely of those descriptors before replacing it.
  const city = /^[\p{L}][\p{L}’' .-]+['’]s of ([\p{L}][\p{L} .-]+)$/iu.exec(
    heading,
  );
  if (
    city &&
    plausible(heading) &&
    ordered.slice(1, 7).some((b) => {
      const address = /^([\p{L} .-]+),\s*[A-Z]{2}\s+\d{5}(?:-\d{4})?$/u.exec(
        b.text,
      );
      return address && key(address[1]) === key(city[1]);
    })
  ) {
    const words = keyWords(current ?? ""),
      descriptors = ordered.slice(1, 3).flatMap((b) => keyWords(b.text));
    if (
      words.length &&
      words.length === descriptors.length &&
      words.slice().sort().join(" ") === descriptors.sort().join(" ")
    )
      return heading;
  }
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

// On a stacked storefront logo the Latin recognizer may emit a very
// uncertain name above a clearly read second rendering. Use it only as
// an editable suggestion, when both occupy the same logo and the address
// below is visibly smaller. Ordinary heading/tagline layouts stay untouched.
export function stackedLogoSuggestion(current: string | null, boxes: (Box & {confidence?: number})[]) {
  if (!current) return null;
  const header = boxes.filter(line => line.box[1] < 0.45).sort((a, b) => a.box[1] - b.box[1]);
  const [first, second, address] = header;
  if (!address || key(first.text) !== key(current) ||
      !(first.confidence != null && first.confidence < 0.4 && second.confidence != null && second.confidence >= 0.8) ||
      !plausible(second.text) || !/^\p{Lu}[\p{L}’'-]+(?: \p{Lu}[\p{L}’'-]+){1,3}$/u.test(second.text) ||
      /\b(?:since|store|special|best|fresh|quality|branch|location|center|centre|city|road|street)\b/i.test(second.text)) return null;
  const height = first.box[3] - first.box[1], otherHeight = second.box[3] - second.box[1];
  const width = first.box[2] - first.box[0], otherWidth = second.box[2] - second.box[0];
  if (!(height > 0 && width > 0 && otherHeight >= 0.8 * height && otherHeight < 1.6 * height &&
        otherWidth >= 0.7 * width && otherWidth < 1.4 * width &&
        Math.abs(second.box[0] + second.box[2] - first.box[0] - first.box[2]) < 0.25 * width &&
        second.box[1] >= first.box[3] && second.box[1] - first.box[3] < height &&
        address.box[3] - address.box[1] < 0.55 * otherHeight &&
        header.slice(2).some(line => /^sales receipt$/i.test(line.text)))) return null;
  return second.text.trim();
}

// Correct a split word in the store heading only if the same word is
// printed intact elsewhere on the receipt and the glyphs match.
export function corroboratedHeadingWord(name: string | null, rows: string[]) {
  if (!name || rows[0]?.toLowerCase() !== name.toLowerCase()) return null;
  const glyph = (s:string) => s.toLowerCase().replace(/[1il]/g,"l").replace(/0/g,"o");
  const tokens = new Set(rows.slice(1).flatMap(s => s.toLowerCase().match(/\b[a-z]{5,}\b/g) ?? []));
  const fixed = name.replace(/\b([A-Z]+[01][A-Z]*) ([A-Z]{2,})\b/g,(pair,a:string,b:string) => {
    const found = [...tokens].filter(word => glyph(word) === glyph(a+b));
    return found.length === 1 ? found[0].toUpperCase() : pair;
  });
  return fixed !== name ? fixed : null;
}
