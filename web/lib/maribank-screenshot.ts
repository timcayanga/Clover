// Printed statement images have no native PDF column or coverage proof.
export function mariBankPageIssue(text: string, assigned = false) {
  if (!/\bMariBank\b/i.test(text) || !/\bBANK\s+STATEMENT\b/i.test(text)) return null;
  const start = text.search(/SAVINGS\s*-\s*TRANSACTION\s+DETAILS/i);
  if (start < 0) {
    if (/Previous Day Savings Balance:/i.test(text) && /Interest Earnings are credited/i.test(text)
        && !/\b\d{1,2}\s+(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\s+.*\d\.\d\d/im.test(text))
      return "This page explains MariBank interest. Choose the transaction pages or original PDF.";
    if (!assigned && /\bS\/N\b/i.test(text) && !/MARIBANK\s+ACCOUNT/i.test(text) &&
        (/\bpage\s+(?:[2-9]|\d{2,})\s+of\s+\d+/i.test(text) || /SAVINGS\s*-\s*INTEREST\s*&\s*TAX/i.test(text)))
      return "This MariBank page lacks an account number. Upload the complete PDF to match all transactions.";
    return null;
  }
  const ledger = text.slice(start).split(/SAVINGS\s*-\s*INTEREST\s*&\s*TAX/i)[0];
  if (/\bNO RECENT TRANSACTION\b/i.test(ledger))
    return "MariBank marks this transaction table as empty. Upload the original PDF to verify the account balance.";
  if (!/\bpage\s+1\s+of\s+(?:[2-9]|\d{2,})\b/i.test(text)) return null;

  // A partial first page can look like a valid standalone ledger. Compare
  // gross movements, never just the net change, before allowing normal checks.
  const cents = (s: string) => Array.from(s.matchAll(/\b[\d,]+\.\d{2}\b/g),
    m => Number(m[0].replace(/[,.]/g, "")));
  const summary = text.slice(0, start).match(/^\s*SAVINGS\s+[\d,]+\.\d\d[^\n]*/im);
  const totals = summary ? cents(summary[0]) : [];
  if (totals.length !== 4 || totals[0] + totals[2] - totals[1] !== totals[3] ||
      cents(ledger).reduce((sum, n) => sum + n, 0) !== totals[1] + totals[2])
    return "These MariBank rows do not cover the statement totals. Upload the complete PDF to verify the remaining transactions.";
  return null;
}
