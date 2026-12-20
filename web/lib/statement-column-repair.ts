// Only inspect the right-hand reference/amount/balance columns of a ledger.
// Never repair a row solely because a number would make the arithmetic work.
const money = /[-+]?\d[\d,]*\.\d{2}\b/g;
const cents = (s: string) => Math.round(Number(s.replace(/,/g, "")) * 100);
export function statementColumnRepair(text: string) {
  if (!/\bamount\b[^\n]*running balance/i.test(text)) return null;
  const lines = text.split("\n");
  const dated = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) =>
      /^\s*\d{1,4}[-/. ](?:\d\d?|[a-z]{3,9})[-/., ]+\d{2,4}\b/i.test(line),
    );
  if (dated.length < 3) return null;
  const incomplete = dated.filter(
    ({ line }) => (line.match(money)?.length ?? 0) !== 2,
  );
  if (incomplete.length !== 1) return null;
  const { line, index } = incomplete[0];
  const match = line.match(
    /\b(\d{7,})\s+([\d,OolIS]+\.\d{2})\s+(\d[\d,]*\.\d{2})\s*$/,
  );
  if (!match || !/[OolIS]/.test(match[2]) || text.split(match[1]).length !== 2)
    return null;
  const at = dated.indexOf(incomplete[0]);
  const before = dated[at - 1]?.line.match(money);
  const after = dated[at + 1]?.line.match(money);
  if (
    !before ||
    !after ||
    Math.abs(cents(after[1]) - cents(match[3])) !== Math.abs(cents(after[0]))
  )
    return null;
  return (region: string) => {
    const candidates = region.split("\n").filter((l) => l.includes(match[1]));
    if (candidates.length !== 1) return null;
    const corrected = candidates[0].trim().split(/\s+/);
    const [reference, value, balance] = corrected.slice(-3);
    if (
      reference !== match[1] ||
      balance !== match[3] ||
      !/^\d[\d,]*\.\d{2}$/.test(value)
    )
      return null;
    if (
      value !==
      match[2].replace(/[Oo]/g, "0").replace(/[lI]/g, "1").replace(/S/g, "5")
    )
      return null;
    if (Math.abs(cents(before[1]) - cents(balance)) !== cents(value))
      return null;
    const resolved = lines.slice();
    resolved[index] = line.replace(match[0], match[0].replace(match[2], value));
    return resolved.join("\n");
  };
}
