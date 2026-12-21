export const isUnionDepositLedger = (text: string) =>
  /TRANSACTION HISTORY AS OF/i.test(text) &&
  /Date Check No\. Ref\. No\. Description Debit Credit Balance/i.test(
    text.replace(/[ \t]+/g, " "),
  );
export function mayaLedger(text: string) {
  const activity = savingsActivity(text);
  if (activity) return activity;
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
    : /\bAccount Number[ \t]+(\d{4} \d{4} \d{4})[ \t]*$/gim;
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
      : line.match(/^\S+\s+((?:UB|S|\$§?)\d{5,})\s/)?.[1];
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
  const walletClosing=values[0]?.printedWalletClosing;
  if(typeof walletClosing==="number" && Number.isFinite(walletClosing) &&
    values.every(r=>r?.bank==="GCash" && r.printedWalletClosing===walletClosing && r.balanceReconciled===true)) return walletClosing;
  const goClosing = values[0]?.verifiedGoTymeClosing;
  if (
    typeof goClosing === "number" &&
    Number.isFinite(goClosing) &&
    values.every(
      (r) => r?.bank === "GoTyme" && r.verifiedGoTymeClosing === goClosing,
    )
  )
    return goClosing;
  const due = values[0]?.verifiedCreditDue;
  if (
    typeof due === "number" &&
    Number.isFinite(due) &&
    values.every(
      (r) =>
        (r?.kind === "maya_credit_transaction" ||
          r?.kind === "account_snapshot_marker") &&
        r.verifiedCreditDue === due,
    )
  )
    return due;
  if (!values.every((r) => r?.mayaStatementPage === true)) return undefined;
  const closing = values[0]?.printedClosingBalance;
  return typeof closing === "number" && Number.isFinite(closing)
    ? closing
    : null;
}

// A credit activity sheet has transaction references, not an account number.
export function mayaCreditActivity(text: string) {
  return (
    /Your Maya (?:Easy )?Credit Transactions/i.test(text) &&
    /Date\s+(?:Transaction|Reference) No\.?\s+Description/i.test(text) &&
    !/\bAccount\s+\d{4}-\d{4}-\d{4}/i.test(text)
  );
}

export function matchingCreditAccount(summary: string, activity: string) {
  const product = activity.match(
    /Your (Maya (?:Easy )?Credit) Transactions/i,
  )?.[1];
  if (
    !product ||
    !mayaCreditActivity(activity) ||
    !summary
      .toLowerCase()
      .includes("your total " + product.toLowerCase() + " statement summary")
  )
    return null;
  const account = summary.match(/\bAccount[ \t]+(\d{4}-\d{4}-\d{4})\b/i)?.[1];
  if (!account) return null;
  const period = summary.match(
    /Coverage Period\s+([a-z]+ \d+, \d{4})\s*-\s*([a-z]+ \d+, \d{4})/i,
  );
  if (!period) return null;
  const start = Date.parse(period[1] + " UTC"),
    end = Date.parse(period[2] + " UTC");
  if (!(end >= start && end - start <= 35 * 86400000)) return null;
  const amounts = new Map<string, number>();
  const cents = (s: string) => Math.round(Number(s.replaceAll(",", "")) * 100);
  for (const line of activity.split(/\r?\n/)) {
    if (!/^\s*\d+\//.test(line)) continue;
    const m = line
      .trim()
      .match(
        /^\d+\/\d+\/\d{4}\s+\d+\s+(Transfer to Wallet|Service Fee|DST|Repayment|Penalty Fee)\s+(\(?)([\d,]+\.\d\d)(\)?)$/i,
      );
    if (
      !m ||
      Boolean(m[2]) !== Boolean(m[4]) ||
      Boolean(m[2]) !== /^repayment$/i.test(m[1])
    )
      return null;
    const [month, date, year] = line
      .trim()
      .split(/\s/)[0]
      .split("/")
      .map(Number);
    const day = Date.UTC(year, month - 1, date);
    if (
      !(day >= start && day <= end) ||
      new Date(day).getUTCDate() !== date ||
      month < 1 ||
      month > 12
    )
      return null;
    const key = m[1].toLowerCase();
    amounts.set(key, (amounts.get(key) ?? 0) + cents(m[3]));
  }
  if (amounts.size < 2) return null;
  for (const [item, label] of Object.entries({
    "transfer to wallet": "Total Current Transactions",
    "service fee": "Service Fee Charged",
    dst: "Documentary Stamp Tax",
    repayment: "Payments Made",
    "penalty fee": "Penalties Incurred",
  })) {
    const money = summary.match(
      new RegExp(label + "\\s+PHP\\s+([\\d,]+\\.\\d{2})\\b", "i"),
    );
    if (!money || cents(money[1]) !== (amounts.get(item) ?? 0)) return null;
  }
  const due = summary.match(/^TOTAL AMOUNT DUE\s+PHP\s+([\d,]+\.\d\d)/im)?.[1];
  const opening = summary.match(
    /Previous Balance\s+PHP\s+([\d,]+\.\d\d)/i,
  )?.[1];
  const movement = [...amounts].reduce(
    (total, [k, n]) => total + (k === "repayment" ? -n : n),
    0,
  );
  if (!due || !opening || cents(opening) + movement !== cents(due)) return null;
  return { account, product, due: cents(due) / 100 };
}

// Consumer Savings exports use a vertical summary and timed movements.
// Keep cents signed until the entire page reconciles, including page seams.
export function savingsActivity(text: string) {
  if (
    !/Date and time\s+Description\s+Amount \(PHP\)\s+Balance \(PHP\)/i.test(
      text,
    )
  )
    return null;
  const stamp = text.match(/Statement date:\s*(\d+ [A-Za-z]+ \d{4})/i);
  const range = text.match(/^(\d{1,2})-(\d{1,2}) ([A-Za-z]{3}) (\d{4})\b/im);
  if (!stamp || !range || !/Reference ID:/i.test(text)) return null;
  const month =
    "jan feb mar apr may jun jul aug sep oct nov dec"
      .split(" ")
      .indexOf(range[3].toLowerCase()) + 1;
  if (!month) return null;
  const period = stamp[1] + " " + range[0];
  const account = text.match(
    /Account number[ \t]+Starting balance[ \t]+[\d,]+\.\d\d PHP\s+(\d{4} \d{4} \d{4})[ \t]+Deposits/i,
  )?.[1];
  if (account && !/Maya Savings|Maya Bank|PAPHPHM1XXX/i.test(text)) return null;
  if (!account && /Account number|Starting balance/i.test(text)) return null;
  const cents = (n: string) => Math.round(Number(n.replace(/[ ,]/g, "")) * 100);
  const money = (label: string) =>
    text.match(new RegExp(label + "[ \\t]+([\\d,]+\\.\\d\\d) PHP", "i"))?.[1];
  const open = money("Starting balance"),
    close = money("Ending balance");
  const page = account ? 1 : Number(text.match(/Page (\d+) of \d+/i)?.[1]);
  if (!account && !(page >= 2)) return null;
  const rows = [];
  if (account && (!open || !close)) return null;
  let previous = account && open ? cents(open) : null;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const m = line.match(
      /^(\d+) ([a-z]{3}), \d+:\d+ [AP]M\s+(.+?)\s+(-? *[\d,]+\.\d\d)\s+([\d,]+\.\d\d)$/i,
    );
    if (!m) continue;
    const refLine = /^Amount \(PHP\)\s+Balance \(PHP\)$/i.test(
      lines[i + 1]?.trim() ?? "",
    )
      ? lines[i + 2]
      : lines[i + 1];
    const ref = refLine?.match(/Reference ID:\s*(\w{7,})/i)?.[1];
    const delta = cents(m[4]),
      balance = cents(m[5]);
    const day = Number(m[1]);
    if (
      !ref ||
      !delta ||
      !Number.isSafeInteger(delta) ||
      !Number.isSafeInteger(balance) ||
      m[2].toLowerCase() !== range[3].toLowerCase() ||
      day < Number(range[1]) ||
      day > Number(range[2]) ||
      new Date(Date.UTC(+range[4], month - 1, day)).getUTCDate() !== day ||
      (previous !== null && balance - previous !== delta)
    )
      return null;
    const date = [
      range[4],
      String(month).padStart(2, "0"),
      String(day).padStart(2, "0"),
    ].join("-");
    rows.push({
      date,
      delta,
      balance,
      ref,
      title: m[3],
      line: line + " " + refLine.trim(),
    });
    previous = balance;
  }
  if (
    !rows.length ||
    rows.length !== (text.match(/Reference ID:/gi) ?? []).length ||
    rows.length !== (text.match(/\d+:\d+ [AP]M/gi) ?? []).length ||
    new Set(rows.map((r) => r.ref)).size !== rows.length
  )
    return null;
  return {
    period,
    account,
    closing: account && close ? cents(close) / 100 : null,
    rows,
    page,
  };
}

// Visual hints choose reader capacity and language only, never an account.
export function greenStatementBanner({
  data,
  width,
  height,
}: {
  data: Uint8Array;
  width: number;
  height: number;
}) {
  if (width < 600 || width / height < 0.68 || width / height > 0.8)
    return false;
  let green = 0,
    paper = 0;
  for (let x = 1; x <= 40; x++) {
    for (const y of [0.02, 0.11, 0.16]) {
      const i =
        3 * (Math.floor(height * y) * width + Math.floor((width * x) / 41));
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2];
      if (y === 0.16) paper += Number(Math.min(r, g, b) > 210);
      else green += Number(g > 140 && g > r + 100 && g > b + 45 && b > 50);
    }
  }
  return green >= 68 && paper >= 27;
}

// Routing hints only. The sibling matcher still checks the account,
// coverage period, each category total and the closing balance.
export function mayaCreditPage(text: string) {
  if (mayaCreditActivity(text)) {
    const dated = text.split(/\r?\n/).filter(line => /^\s*\d+\//.test(line));
    return dated.length > 0 && dated.every(line =>
      /^\s*\d+\/\d+\/\d{4}\s+\d+\s+.+\s+\(?[\d,]+\.\d\d\)?\s*$/.test(line));
  }
  return /Your Total Maya (?:Easy )?Credit Statement Summary/i.test(text) &&
    /Account\s+\d{4}-\d{4}-\d{4}/i.test(text) &&
    /^TOTAL AMOUNT DUE\s+PHP\s*[\d,]+\.\d\d/im.test(text) &&
    /Coverage Period/i.test(text);
}

export function mayaCreditGuide(text: string) {
  if (!/Pay your Maya (?:Easy )?Credit bill on the app/i.test(text) ||
      /\d+\/\d+\/\d+|Statement Summary|Credit Transactions|Reference No|Transaction No|Transfer to Wallet|Repayment/i.test(text)) return false;
  return (/Credit dashboard/i.test(text) && /Review payment details/i.test(text)) ||
    (/Total Transaction Amount/i.test(text) && /Deduct: Payments Made/i.test(text) &&
      /Documentary Stamp Tax/i.test(text) && /Total Amount Due/i.test(text));
}

export function mayaFeeSchedule(text: string) {
  if (/Maya Savings\s*\(\d{4}\)/i.test(text) && /Statement date:/i.test(text) &&
      /Fees and charges/i.test(text) && /InstaPay transfer fee/i.test(text) &&
      /Dormancy Fee/i.test(text) &&
      !/Reference ID|Date and time|Starting balance|\d+ [a-z]{3}, \d+:\d+|\d+\/\d+\/\d+/i.test(text)) return true;
  return (
    /Statement Coverage Period:/i.test(text) &&
    /Maya Bank/i.test(text) &&
    /TABLE OF FEES AND CHARGES/i.test(text) &&
    /Dormancy Fee/i.test(text) &&
    !/\d{1,2}\/\d{1,2}\/\d{2,4}|RUNNING\s*BALANCE|TRANSACTION DETAILS/i.test(
      text,
    )
  );
}

export function completeMayaTable(text: string) {
  // The separately printed balance page has no movements to re-read.
  if (
    /Statement Coverage Period:/i.test(text) &&
    /Maya Bank/i.test(text) &&
    /ENDING BALANCE\s+PHP\s*[\d,]+\.\d{2}\s+[* ]*NOTHING FOLLOWS/i.test(text) &&
    !/\d{1,2}\/\d{1,2}\/\d{2,4}|PHP\s*[\d,]+\.\d\d\s+PHP/i.test(text)
  )
    return true;
  const page = mayaLedger(text);
  if (
    !page ||
    (page.account ? page.closing === null : /ACCOUNT NUMBER/i.test(text))
  )
    return false;
  let previous: number | undefined;
  const dates = text.split("\n").filter((line) => /^\s*\d+\/\d+\//.test(line));
  for (const line of dates) {
    const m = line.match(
      /^\s*\d\d\/\d\d\/\d{4}\s+.+?\s+\d{7,}\s+(-\s*)?PHP\s*([\d,]+\.\d\d)\s+PHP\s*([\d,]+\.\d\d)\s*$/i,
    );
    if (!m) return false;
    const amount = Number(m[2].replace(/[,.]/g, "")),
      balance = Number(m[3].replace(/[,.]/g, ""));
    if (
      previous !== undefined &&
      previous + (m[1] ? -amount : amount) !== balance
    )
      return false;
    previous = balance;
  }
  return (
    dates.length > 0 &&
    dates.length ===
      (text.match(/PHP\s*[\d,]+\.\d\d\s+PHP\s*[\d,]+\.\d\d\s*$/gim) ?? [])
        .length -
        Number(!!page.account)
  );
}

export function mayaSourceDirection(raw: unknown) {
  if (!raw || typeof raw !== "object") return undefined;
  const p = raw as Record<string, unknown>;
  if (p.kind === "maya_credit_transaction" && typeof p.verifiedCreditDue === "number") {
    if (p.userConfirmedDirectionType === "income" || p.userConfirmedDirectionType === "expense")
      return p.userConfirmedDirectionType;
    if (p.amountSign === "debit") return "expense";
    if (p.amountSign === "credit") return "income";
    return undefined;
  }
  if (p.kind !== "maya_savings_transaction") return undefined;
  const direction = p.userConfirmedDirectionType ?? p.parsedDirectionType;
  return direction === "income" || direction === "expense"
    ? direction
    : undefined;
}
