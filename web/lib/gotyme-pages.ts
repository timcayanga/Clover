// GoTyme printed ledgers. A page may contain other people's account numbers.
// Require the entire document to agree before trusting any reconstructed amount.
type Page = { id: string; text: string };
const cents = (s: string) => Number(s.replace(/[.,]/g, ""));
const money = (n: number) => (n / 100).toFixed(2);
export function goTymePage(text: string) {
  if (
    !/Date\s+Details\s+Crea?dits\s+Debits\s+Running\s+Balance/i.test(text) ||
    !/All\s*figures are in PHP/i.test(text)
  )
    return null;
  const id = text.match(/Document ID:\s*([A-Z0-9]{10,24})\b/i)?.[1];
  const p = text.match(/Page\s*([1-9lI])\s*0?[o0]f\s*(\d+)\b/i);
  if (!id || !p || !Number(p[2]) || Number(p[2]) > 9) return null;
  return { id, index: Number(p[1]) || 1, count: Number(p[2]) };
}
function near(a: number, b: number) {
  const x = String(a),
    y = String(b);
  if (x.length === y.length)
    return [...x].filter((c, i) => c !== y[i]).length === 1;
  return (
    y.length === x.length + 1 &&
    [...y].some(
      (digit, i) => digit === "1" && y.slice(0, i) + y.slice(i + 1) === x,
    )
  );
}
type Line = {
  page: number;
  source: string;
  date: string;
  label: string;
  delta: number;
  balance: number;
};
type State = {
  credit: number;
  debit: number;
  balance: number;
  cost: number;
  path: number[];
  tie: boolean;
};
function solve(rows: Line[], opening: number, credits: number, debits: number) {
  let states: State[] = [
    { credit: 0, debit: 0, balance: opening, cost: 0, path: [], tie: false },
  ];
  for (const r of rows) {
    const next = new Map<string, State>();
    for (const s of states) {
      const diff = r.balance - s.balance;
      for (const delta of new Set([r.delta, diff])) {
        if (Math.sign(delta) !== Math.sign(r.delta) || !delta) continue;
        const balance = s.balance + delta,
          credit = s.credit + Math.max(delta, 0),
          debit = s.debit + Math.max(-delta, 0);
        if (balance < 0 || credit > credits || debit > debits) continue;
        // A wrong balance can make two adjacent *correct* amounts appear wrong.
        // Only consider a missing thin 1 or a single 5/6 glyph confusion for amounts.
        if (delta !== r.delta) {
          const seen = String(Math.abs(r.delta)),
            candidate = String(Math.abs(delta));
          if (
            !near(Math.abs(r.delta), Math.abs(delta)) ||
            (seen.length === candidate.length &&
              seen.replaceAll("6", "5") !== candidate.replaceAll("6", "5"))
          )
            continue;
        }
        // A thin leading 1 may vanish alongside a 5 read as 6. Never
        // extrapolate a movement from an already damaged balance.
        if (
          balance !== r.balance &&
          !near(r.balance, balance) &&
          "1" + r.balance !== String(balance).replace("5", "6")
        )
          continue;
        const cost =
          s.cost +
          Number(balance !== r.balance) +
          3 * Number(delta !== r.delta);
        const key = credit + ":" + debit,
          old = next.get(key);
        if (!old || old.cost > cost)
          next.set(key, {
            credit,
            debit,
            balance,
            cost,
            path: [...s.path, delta],
            tie: s.tie,
          });
        else if (old.cost === cost) old.tie = true;
      }
    }
    if (next.size > 128) return null;
    states = [...next.values()];
  }
  return states.find(
    (s) => s.credit === credits && s.debit === debits && !s.tie,
  );
}
export function verifiedGoTymePage(current: Page, others: Page[]) {
  const doc = goTymePage(current.text);
  if (!doc) return null;
  const pages = new Map<number, Page>();
  for (const p of [current, ...others]) {
    const ref = goTymePage(p.text);
    if (ref?.id !== doc.id) continue;
    if (ref.count !== doc.count || ref.index > doc.count) return null;
    const old = pages.get(ref.index);
    if (old && old.text !== p.text) return null;
    pages.set(ref.index, p);
  }
  const first = pages.get(1);
  if (!first || pages.size !== doc.count) return null;
  const header = first.text.split(/Date\s+Details/i)[0];
  const account = header.match(/Account Number:\s*(\d{12})\b/i)?.[1];
  if (
    !account ||
    new Set(
      Array.from(header.matchAll(/Account Number:\s*(\d+)/gi), (m) => m[1]),
    ).size !== 1 ||
    !/GoTyme Bank Account/i.test(header)
  )
    return null;
  const totals = Array.from(
    header.matchAll(
      /(Opening balance|Total Credit|Total Debit|Closing balance)\s+P(?:HP)?\s*([\d,]+\.\d\d)/gi,
    ),
  );
  if (
    totals.map((m) => m[1].toLowerCase()).join() !==
    "opening balance,total credit,total debit,closing balance"
  )
    return null;
  const [opening, credits, debits, closing] = totals.map((m) => cents(m[2]));
  if (
    ![opening, credits, debits, closing].every(Number.isSafeInteger) ||
    opening + credits - debits !== closing
  )
    return null;
  const period = header.match(
    /Period:\s*([a-z]{3}) +(\d\d) *(\d{4})\s*-\s*([a-z]{3}) +(\d\d) *(\d{4})/i,
  );
  if (!period) return null;
  const start = Date.parse(
      period[1] + " " + period[2] + " " + period[3] + " UTC",
    ),
    end = Date.parse(period[4] + " " + period[5] + " " + period[6] + " UTC");
  if (
    !Number.isFinite(start + end) ||
    end < start ||
    period[2] !== new Date(start).toISOString().slice(8, 10) ||
    period[5] !== new Date(end).toISOString().slice(8, 10)
  )
    return null;
  const rows: Line[] = [];
  let previous = start;
  for (let page = 1; page <= pages.size; page++) {
    const text = pages.get(page)!.text;
    if (page > 1 && /Account Number:/i.test(text)) return null;
    const before = rows.length;
    for (const source of text.split("\n")) {
      if (!/\d-\d\d-\d{4}/.test(source)) continue;
      const m = source
        .trim()
        .match(
          /^(\d\d?)-(\d\d)-(\d{4})\s+(.+?)\s+([\d.,]+)\s+([\d.,]+)\s+([\d.,n]+)$/,
        );
      if (!m || !m[4].trim() || ![m[5], m[6], m[7]].every((v) => /\d/.test(v)))
        return null;
      const months = m[1].length === 2 ? [m[1]] : ["0" + m[1], "1" + m[1]];
      const dates = months
        .map((mm) => m[3] + "-" + mm + "-" + m[2])
        .filter(
          (d) =>
            Date.parse(d) >= previous &&
            Date.parse(d) <= end &&
            new Date(d).toISOString().startsWith(d),
        );
      if (dates.length !== 1) return null;
      previous = Date.parse(dates[0]);
      const [c, d, b] = [m[5], m[6], m[7].replace(/^n\./, "11")].map(cents);
      if (![c, d, b].every(Number.isSafeInteger) || !!c === !!d) return null;
      rows.push({
        page,
        source,
        date: dates[0],
        label: m[4].trim(),
        delta: c - d,
        balance: b,
      });
    }
    if (rows.length === before || rows.length > 500) return null;
  }
  const best = solve(rows, opening, credits, debits);
  if (!best || best.balance !== closing) return null;
  let running = opening;
  const lines = rows.flatMap((r, i) => {
    const delta = best.path[i];
    running += delta;
    if (r.page !== doc.index) return [];
    const [y, m, d] = r.date.split("-");
    return [
      {
        source: r.source,
        normalized: [
          m + "-" + d + "-" + y,
          r.label,
          money(Math.max(delta, 0)),
          money(Math.max(-delta, 0)),
          money(running),
        ].join(" "),
      },
    ];
  });
  return {
    anchor: first.id,
    accountNumber: account,
    institution: "GoTyme",
    accountName: "GoTyme " + account.slice(-4),
    accountType: "bank" as const,
    currency: "PHP",
    confidence: 92,
    reason: "Same document and reconciled GoTyme ledger",
    parserHeader: "GoTyme Bank Account",
    goTyme: { lines, closing: closing / 100 },
  };
}

// Use colour only to choose the initial OCR language. It never establishes
// the bank, the document identity or any financial field.
export function looksLikeGoTymePrint(frame: {
  data: Uint8Array;
  width: number;
  height: number;
}) {
  const { data, width, height } = frame;
  if (width < 600 || width / height < 0.69 || width / height > 0.8)
    return false;
  const cyan = (x: number, y: number) => {
    const at = 3 * Math.floor(height * y) * width + 3 * Math.floor(width * x);
    return (
      data[at + 1] > 165 &&
      data[at + 2] > 180 &&
      data[at] + 80 < Math.min(data[at + 1], data[at + 2])
    );
  };
  let footer = 0,
    logo = 0;
  for (let x = 1; x < 40; x++) if (cyan(x / 40, 0.988)) footer++;
  if (footer < 35) return false;
  for (let y = 5; y < 32; y++)
    for (let x = 10; x < 80; x++) if (cyan(x / 400, y / 400)) logo++;
  return logo > 30;
}
export function completeGoTymeRead(text: string) {
  const page = goTymePage(text);
  if (!page || page.index > page.count) return false;
  if (
    page.index === 1 &&
    (!/GoTyme Bank Account/i.test(text) ||
      !/Account Number:\s*\d{12}\b/i.test(text))
  )
    return false;
  const rows = text.split("\n").filter((line) => /\d-\d\d-\d{4}/.test(line));
  return (
    rows.length > 0 &&
    rows.every((line) =>
      /^\s*\d\d?-\d\d-\d{4}\s+.+?\s+[\d.,]+\s+[\d.,]+\s+[\d.,n]+\s*$/.test(
        line,
      ),
    )
  );
}

// An incomplete page count cannot establish a complete document. In
// particular a disclosure footer may be the only content on a page.
export function incompletePrintedStatement(text: string) {
  return (
    /Request Date:[^\n]*\bPage\s+[1-9]\s+of[ \t]*$/im.test(text) &&
    (/Statement of Account/i.test(text) ||
      /Document\s+ID:\s*[A-Z0-9]{10,24}/i.test(text))
  );
}

export function maskedGoSave(text: string) {
  return (
    goTymePage(text)?.index === 1 &&
    /Go\s*Save No\.?\s*:\s*[*•]{3,}\d{3,6}\b/i.test(text) &&
    !/Account Number:\s*\d{12}\b/i.test(text)
  );
}

// After the alternate read, a collapsed table needs a clearer source.
// A missing account header cannot repair missing amount columns.
export function brokenGoTymeColumns(text: string) {
  if (!goTymePage(text)) return false;
  const rows = text.split("\n").filter(line => /^\s*\d\d?-\d\d-\d{4}\b/.test(line));
  const intact = rows.filter(line => /\s[\d,.]+\s+[\d,.]+\s+[\d,.n]+\s*$/.test(line));
  return rows.length >= 8 && intact.length * 2 < rows.length;
}
