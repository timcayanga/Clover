export const isUnionDepositLedger = (text: string) =>
  /TRANSACTION HISTORY AS OF/i.test(text) &&
  /Date Check No\. Ref\. No\. Description Debit Credit Balance/i.test(text);
export function mayaLedger(text: string) {
  const period = text.match(
    /statement coverage period:\s*(\d{1,2} \w+ \d{4} - \d{1,2} \w+ \d{4})/i,
  )?.[1];
  if (
    !period ||
    !/Maya Bank,? Inc|Maya Savings/i.test(text) ||
    !/TRANSACTION NO\.?\s+AMOUNT \(PHP\)\s+RUNNING BALANCE/i.test(text)
  )
    return null;
  const account = text.match(/\b(\d{4}-\d{4}-\d{4})[ \t]+Maya Savings\b/i)?.[1];
  // Only the labelled six-column summary states the closing balance.
  // The last visible transaction may be several pages before the end.
  const summary =
    account &&
    text.match(
      /STARTING BALANCE[^\n]*TOTAL INCOMING[^\n]*TOTAL OUTGOING[^\n]*ENDING BALANCE\s*\n[^\n]*\n([^\n]+)/i,
    );
  const values = summary
    ? [...summary[1].matchAll(/PHP\s*([\d,]+\.\d\d)\b/gi)]
    : [];
  const closing =
    values.length === 6 ? Number(values[5][1].replaceAll(",", "")) : null;
  return { period, account, closing };
}
export function ubHistory(text: string) {
  return (
    /Account Details\s+[^\n]{0,9}Download\s+Transaction History\s+[^\n]*Received\s+Sent/i.test(
      text,
    ) && /\bPHP\s*[\d,]+\.\d\d/i.test(text)
  );
}
export function ubCard(text: string) {
  if (
    !/UnionBank/i.test(text) ||
    !/Accounts\s+ADD\s*[|\/]?\s*MANAGE/i.test(text)
  )
    return null;
  const matches = Array.from(
    text.matchAll(
      /Savings[^\n]*?\*{3,}(\d{4})\s+Available Balance\s+PHP\s*([\d,]+\.\d{2})/gi,
    ),
  );
  if (
    !matches.length ||
    new Set(matches.map((m) => m[1] + "|" + m[2])).size !== 1
  )
    return null;
  return {
    account: matches[0][1],
    balance: Number(matches[0][2].replaceAll(",", "")),
  };
}

// Native text only. Bind each movement to one printed occurrence, its own
// reference, day and two currency columns. The two banks sort in opposite order.
export function verifiedDepositLedger(
  text: string,
  rows: readonly {
    date?: unknown;
    amount?: unknown;
    rawPayload?: unknown;
    accountNumber?: unknown;
    institution?: unknown;
  }[],
) {
  const maya =
    /\bMaya Savings\b/i.test(text) && /Statement Coverage Period/i.test(text);
  const ub = isUnionDepositLedger(text);
  if (maya === ub || rows.length < 2) return false;
  const accountPattern = maya
    ? /\b(\d{4}-\d{4}-\d{4})[ \t]+Maya Savings\b/gi
    : /^Account Number[ \t]+(\d{4} \d{4} \d{4})$/gim;
  const accounts = new Set(
    [...text.matchAll(accountPattern)].map((m) => m[1].replace(/\D/g, "")),
  );
  if (accounts.size !== 1) return false;
  const lines = text
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter((x) => /^\d{1,2}\/\d{1,2}\/\d{2,4}\b/.test(x));
  if (lines.length !== rows.length) return false;
  const cents = (x: string) => Math.round(Number(x.replaceAll(",", "")) * 100);
  const printedRows = new Set<string>();
  let previous: number | undefined;
  for (const [i, row] of rows.entries()) {
    const line = lines[maya ? i : lines.length - 1 - i];
    const stamp = line.match(/^(\d\d)\/(\d\d)\/(\d\d(?:\d\d)?) /);
    const pair = line.match(
      /(-\s*)?PHP\s*([\d,]+\.\d\d)\s+PHP\s*([\d,]+\.\d\d)$/,
    );
    const ref = maya
      ? line.match(/\b(\d{7,})\s+-?\s*PHP/)?.[1]
      : line.match(/^\S+\s+((?:UB|S)\d{5,})\s/)?.[1];
    if (!stamp || !pair || !ref || printedRows.has(line)) return false;
    printedRows.add(line);
    const day =
      (stamp[3].length === 2 ? "20" : "") +
      stamp[3] +
      "-" +
      stamp[1] +
      "-" +
      stamp[2];
    const amount = cents(pair[2]),
      balance = cents(pair[3]);
    const raw = row.rawPayload as {
      line?: string;
      balance?: number;
      balanceText?: string;
      kind?: string;
    } | null;
    if (
      !raw?.line?.includes(ref) ||
      (maya
        ? raw.kind !== "maya_savings_transaction"
        : row.institution !== "UnionBank of the Philippines") ||
      (row.accountNumber &&
        !accounts.has(String(row.accountNumber).replace(/\D/g, ""))) ||
      day !== row.date ||
      !Number.isSafeInteger(balance) ||
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      cents(String(row.amount)) !== amount ||
      cents(String(raw.balance ?? raw.balanceText?.replace(/^PHP */i, ""))) !==
        balance
    )
      return false;
    if (
      previous !== undefined &&
      (maya
        ? balance - previous !== (pair[1] ? -amount : amount)
        : Math.abs(balance - previous) !== amount)
    )
      return false;
    previous = balance;
  }
  return true;
}

// undefined leaves other import families alone. null means the visible
// history has no authority to update the account balance.
export function statementPageBalance(
  rows: readonly { rawPayload?: unknown }[],
): number | null | undefined {
  if (!rows.length) return undefined;
  const values = rows.map(
    (row) => row.rawPayload as Record<string, unknown> | null,
  );
  if (
    values.every((r) => r?.kind === "unionbank_mobile_screenshot_transaction")
  )
    return null;
  if (!values.every((r) => r?.mayaStatementPage === true)) return undefined;
  const closing = values[0]?.printedClosingBalance;
  return typeof closing === "number" && Number.isFinite(closing)
    ? closing
    : null;
}
