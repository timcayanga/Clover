import { parseGcashImportText } from "./import-parser";
import { printedWalletTable } from "./printed-ledger-image";
import { isSourceReviewRequiredError } from "./import-source-review";
type Page = { id: string; text: string };
const cents = (s: string) => Number(s.replace(/[,.]/g, ""));
const cells =
  /^(\d{4}-\d\d-\d\d) \d\d:\d\d [AP]M .+? (\d{12,}) ([\d,]+\.\d\d) ([\d,]+\.\d\d|\d{3,})$/;
function readPage(page: Page) {
  const lines = page.text
    .replace(/Histor\s*\ny\b/i, "History")
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/^\s*\||\|\s*$/g, "")
        .trim()
        .replace(/[ \t]+/g, " "),
    );
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || /^\d{4}-\d\d-\d\d to \d{4}-\d\d-\d\d$/.test(line)) continue;
    const m = cells.exec(line);
    if (!m) {
      if (/\d\d:\d\d|^\d{4}-|\d{12,} [\d,.]+ [\d,.]+$/.test(line)) return null;
      continue;
    }
    const amount = cents(m[3]),
      balance = cents(m[4]);
    if (
      !Number.isSafeInteger(amount) ||
      !Number.isSafeInteger(balance) ||
      !amount
    )
      return null;
    // Only a fixed-point running balance can lose the decimal. Require every
    // signed movement and both printed summary totals below before using it.
    if (!m[4].includes("."))
      lines[i] = line.slice(0, -2) + "." + m[4].slice(-2);
    entries.push({ date: m[1], ref: m[2], amount, balance, source: line });
  }
  if (!entries.length) return null;
  return { page, text: lines.join("\n"), entries };
}
export function verifiedPrintedWallet(current: Page, others: Page[]) {
  const unique = new Map([[current.text, current]]);
  for (const p of others)
    if (printedWalletTable(p.text) && !unique.has(p.text))
      unique.set(p.text, p);
  const pages = Array.from(unique.values(), readPage).filter((p) => p !== null);
  const starts = pages.filter((p) => /GCash Transaction History/i.test(p.text));
  if (starts.length !== 1) return null;
  const first = starts[0],
    range = first.text.match(/(\d{4}-\d\d-\d\d) to (\d{4}-\d\d-\d\d)/);
  const opening = first.text.match(/^STARTING BALANCE ([\d,]+\.\d\d)$/im);
  if (!range || !opening) return null;
  let previous = cents(opening[1]),
    day = range[1],
    credit = 0,
    debit = 0;
  const chain = [first],
    seen = new Set<string>();
  let owner: string | undefined;
  for (const p of chain) {
    // A mention of another bank is not an account identifier. Require
    // independent owner evidence on each page, consistent with the sign.
    let witnesses = 0;
    for (const row of p.entries) {
      const transfer = row.source.match(
        /Transfer from (09\d{9}) to (09\d{9})/i,
      );
      if (transfer) {
        const wallet = row.balance > previous ? transfer[2] : transfer[1];
        if (owner && owner !== wallet) return null;
        owner = wallet;
        witnesses++;
      }
      if (
        row.date < day ||
        row.date > range[2] ||
        seen.has(row.ref) ||
        Math.abs(row.balance - previous) !== row.amount
      )
        return null;
      if (row.balance > previous) credit += row.amount;
      else debit += row.amount;
      previous = row.balance;
      day = row.date;
      seen.add(row.ref);
    }
    if (witnesses < 2) return null;
    if (/ENDING BALANCE/i.test(p.text)) break;
    const next = pages.filter(
      (q) =>
        !chain.includes(q) &&
        q.entries[0].date >= day &&
        Math.abs(q.entries[0].balance - previous) === q.entries[0].amount,
    );
    if (next.length !== 1) return null;
    chain.push(next[0]);
  }
  const last = chain[chain.length - 1],
    mine = chain.find((p) => p.page.id === current.id);
  if (!mine) return null;
  for (const [label, total] of [
    ["ENDING BALANCE", previous],
    ["Total Debit", debit],
    ["Total Credit", credit],
  ] as const) {
    const found = last.text.match(
      new RegExp("^" + label + " ([\\d,]+\\.\\d\\d)$", "im"),
    );
    if (!found || cents(found[1]) !== total) return null;
  }
  try {
    const parsed = parseGcashImportText(chain.map((p) => p.text).join("\n"));
    const account = parsed?.metadata.accountNumber;
    if (
      !parsed ||
      !account ||
      account !== owner ||
      parsed.rows.length !== seen.size ||
      parsed.rows.some((r) => !r.rawPayload?.completeNativeLedger)
    )
      return null;
    const all = chain.flatMap((p) => p.entries);
    const rows = parsed.rows.flatMap((row, i) => {
      const entry = all[i],
        raw = row.rawPayload;
      if (
        !mine.entries.includes(entry) ||
        String(raw?.referenceNo) !== entry.ref
      )
        return [];
      return [
        {
          ...row,
          confidence: 92,
          rawPayload: {
            ...raw,
            completeNativeLedger: false,
            printedWalletClosing: previous / 100,
            source: entry.source,
          },
        },
      ];
    });
    if (rows.length !== mine.entries.length) return null;
    return {
      anchor: first.page.id,
      accountNumber: account,
      accountName: "GCash " + account.slice(-4),
      accountType: "wallet" as const,
      institution: "GCash",
      currency: "PHP",
      confidence: 92,
      reason: "GCash statement reconciled across printed pages",
      parserHeader: "",
      walletRows: rows,
    };
  } catch (e) {
    if (isSourceReviewRequiredError(e)) return null;
    throw e;
  }
}
