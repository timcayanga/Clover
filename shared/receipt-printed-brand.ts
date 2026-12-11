// A branch heading with a phone number can precede the two-line trading name.
// Accept the short name only when printed again in a longer branch heading.
export function repeatedReceiptBrand(
  current: string | null,
  lines: string[],
): string | null {
  const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]/gu, "");
  // The store number and street anchor a trading name repeated on a
  // separately printed payment slip. Exclude branches with different numbers.
  const numbered = /^(.+?)\s+#\s*(\d{1,4})$/.exec(lines[0] ?? "");
  if (
    numbered &&
    /^[\p{L}\d][\p{L}\d '&.-]{2,65}$/u.test(numbered[1]) &&
    (current === lines[0] ||
      /\b(?:customer services?|for inquiries|thank you)\b/i.test(
        current ?? "",
      )) &&
    /^\d+\s+\p{L}/u.test(lines[1] ?? "") &&
    lines.slice(5).some((b, i) => {
      const repeat = /^(.+?)\s*#\s*(\d{1,4})$/.exec(b);
      return (
        repeat &&
        repeat[2] === numbered[2] &&
        key(repeat[1]) === key(numbered[1]) &&
        key(lines[i + 6] ?? "") === key(lines[1])
      );
    })
  )
    return numbered[1];
  if (
    !current ||
    !lines.slice(0, 3).some((s) => /\(\d{3}\)\s*\d{3}-\d{4}/.test(s))
  )
    return null;
  const upper = (s: string) =>
    s.length >= 3 &&
    s.length <= 55 &&
    s === s.toUpperCase() &&
    /^[\p{L}][\p{L}\p{M} &+'’.-]*$/u.test(s) &&
    !/\b(?:check|phone|server|receipt|invoice|table|order|station|customer)\b/i.test(
      s,
    );
  for (let i = 0; i + 2 < Math.min(lines.length, 12); i++) {
    const a = lines[i],
      b = lines[i + 1],
      branch = lines[i + 2];
    if (!upper(a) || !upper(b)) continue;
    const brand = key(a + b);
    if (
      brand.length < 6 ||
      !key(current).startsWith(brand) ||
      !(current === branch || /\(\d{3}\)\s*\d{3}-\d{4}/.test(current))
    )
      continue;
    const words = branch.trim().split(/\s+/);
    for (let j = 1; j < words.length; j++) {
      const printed = words.slice(0, j).join(" ");
      if (key(printed) === brand) return printed;
    }
  }
  return null;
}
