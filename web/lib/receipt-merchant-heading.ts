type Box = { text: string; box: number[] };
const key = (s: string) =>
  s
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\d]/gu, "");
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
