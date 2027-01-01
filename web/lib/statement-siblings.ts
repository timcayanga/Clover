import {printedWalletTable} from "./printed-ledger-image";
import {verifiedPrintedWallet} from "./gcash-printed-pages";
import { goTymePage, verifiedGoTymePage } from "./gotyme-pages";
import {
  savingsActivity,
  mayaCreditActivity,
  matchingCreditAccount,
  mayaLedger,
  ubHistory,
  ubCard,
} from "./mobile-ledger";
import { createHash } from "node:crypto";
import { prisma } from "./prisma";
import { detectStatementMetadataFromText } from "./data-engine";

type Page = { id: string; text: string };
const normalize = (s: string) => s.toLowerCase().trim().replace(/\s+/g, " ");
const dated =
  /^(?:\d{1,4}[-/. ](?:\d{1,2}|[a-z]{3,9})[-/., ]+\d{2,4}|[a-z]{3,9} \d{1,2},? \d{4})\b/i;
const amounts = /\d[\d,]*\.\d{2}\b/g;
function describe(page: Page) {
  const lines = page.text.split(/\r?\n/).map(normalize).filter(Boolean);
  const start = lines.findIndex((l) => dated.test(l));
  const header = lines.slice(0, start < 0 ? 0 : Math.min(start, 35));
  const head = header.join("\n");
  const rows = lines
    .filter((l) => dated.test(l) && (l.match(amounts)?.length ?? 0) > 0)
    .slice(0, 120);
  const account = head
    .match(
      /(?:account|acct|a\/c)\s*(?:number|no\.?|#)\s*[:#-]?\s*([x*\d][x*\d -]{3,})/i,
    )?.[1]
    ?.replace(/[ -]/g, "");
  const product = head.match(
    /\b(time deposit|savings|wallet|checking|credit card|easy credit|current account)\b/,
  )?.[1];
  const currency = head.match(
    /\b(php|usd|eur|gbp|sgd|aud|cad|krw|jpy|hkd|myr)\b/,
  )?.[1];
  const period = head.match(
    /(?:transactions for|statement period|coverage period|period covered)[: ]+([^\n]+)/,
  )?.[1];
  const columns = header.find(
    (l) => /date/.test(l) && /balance|amount|debit|credit/.test(l),
  );
  const shape = (l: string) =>
    [l.match(amounts)?.length, /\d:\d\d/.test(l), /\b\d{7,}\b/.test(l)].join(
      "/",
    );
  return {
    page,
    header,
    rows,
    account,
    product,
    currency,
    period,
    columns,
    shape: rows.map(shape),
  };
}
// Versioned layout evidence contains no names, identifiers, amounts or dates.
// A layout is an OCR routing hint, never an account or transaction identity.
export function statementLayout(text: string) {
  const { columns, shape } = describe({ text, id: "" });
  if (!columns || shape.length < 2) return null;
  const roles = columns.match(
    /\b(?:date|time|amount|balance|debit|credit|details|description|reference|transaction|withdrawal|deposit)\b/g,
  );
  if (!roles || roles.length < 3) return null;
  return (
    "ledger-v1:" +
    createHash("sha256")
      .update(JSON.stringify([roles, [...new Set(shape)].sort()]))
      .digest("hex")
  );
}
type Description = ReturnType<typeof describe>;
function compatible(a: Description, b: Description) {
  if (
    a.account &&
    b.account &&
    (a.account.slice(-4) !== b.account.slice(-4) ||
      (/^\d{8,}$/.test(a.account) &&
        /^\d{8,}$/.test(b.account) &&
        a.account !== b.account))
  )
    return false;
  return (["product", "currency", "period", "columns"] as const).every(
    (k) => !a[k] || !b[k] || a[k] === b[k],
  );
}
// For disjoint pages, require the same labelled table, independent page or
// masked-account evidence and a balance chain across both sides of the seam.
function continues(a: Description, b: Description, matchingMayaPeriod = false) {
  if (
    (!matchingMayaPeriod &&
      (!a.columns ||
        a.columns !== b.columns ||
        !a.columns.includes("running balance"))) ||
    a.rows.length < 2 ||
    b.rows.length < 2
  )
    return false;
  const number = (d: Description) =>
    d.header.join(" ").match(/\bpage (\d+) (?:of|\/) (\d+)\b/);
  const x = number(a),
    y = number(b);
  const pages = x && y && Number(x[1]) + 1 === Number(y[1]) && x[2] === y[2];
  if (
    !matchingMayaPeriod &&
    !pages &&
    !(
      a.account &&
      b.account &&
      /^\d{4}$/.test(a.account.slice(-4)) &&
      a.account.slice(-4) === b.account.slice(-4)
    )
  )
    return false;
  const seam = [...a.rows.slice(-2), ...b.rows.slice(0, 2)];
  const numbers = seam.map((r) =>
    r.match(amounts)?.map((v) => Math.round(Number(v.replace(/,/g, "")) * 100)),
  );
  if (
    numbers.some(
      (pair) =>
        pair?.length !== 2 || !pair.every(Number.isSafeInteger) || !pair[0],
    )
  )
    return false;
  return numbers
    .slice(1)
    .every((pair, i) => Math.abs(pair![1] - numbers[i]![1]) === pair![0]);
}
function adjacent(a: Description, b: Description) {
  if (!compatible(a, b) || !a.shape.some((s) => b.shape.includes(s)))
    return false;
  if (
    a.account &&
    /^\d{8,}$/.test(a.account) &&
    a.account === b.account &&
    a.period &&
    a.period === b.period &&
    a.columns &&
    a.columns === b.columns
  )
    return true;
  if (continues(a, b) || continues(b, a)) return true;
  // Require an independently recognizable shared ledger row. An amount
  // and merchant alone are not an identity, even inside a single upload.
  return a.rows.some(
    (l) =>
      b.rows.includes(l) &&
      (/\b\d{7,}\b/.test(l) ||
        (/\d:\d\d/.test(l) && (l.match(amounts)?.length ?? 0) >= 2)),
  );
}

export function resolveStatementSiblings(current: Page, others: Page[]) {
  if (printedWalletTable(current.text)) return verifiedPrintedWallet(current,others);
  if (goTymePage(current.text)) return verifiedGoTymePage(current,others);
  if (mayaCreditActivity(current.text)) {
    const matches = others.flatMap((page) => {
      const match = matchingCreditAccount(page.text, current.text);
      return match ? [{ ...match, anchor: page.id }] : [];
    });
    if (new Set(matches.map((m) => m.account + "|" + m.due)).size !== 1)
      return null;
    const { anchor, account, product, due } = matches[0];
    return {
      anchor,
      creditDue: due,
      accountNumber: account,
      accountName: product,
      institution: "Maya",
      currency: "PHP",
      accountType: "credit_card" as const,
      confidence: 92,
      parserHeader: "",
      reason: "Maya credit summary matches all movement categories",
    };
  }
  const maya = mayaLedger(current.text);
  if (ubHistory(current.text) || (maya && !maya.account)) {
    const anchors = others.flatMap((page) => {
      if (!maya) {
        const card = ubCard(page.text);
        return card ? [{ page, account: card.account }] : [];
      }
      const header = mayaLedger(page.text);
      if (!header?.account || header.period !== maya.period) return [];
      const included = [page];
      for (const source of included) {
        for (const candidate of [current, ...others]) {
          const m = mayaLedger(candidate.text);
          if (
            !m ||
            m.period !== maya.period ||
            m.account ||
            included.includes(candidate)
          )
            continue;
          const left = describe(source),
            right = describe(candidate);
          // Consumer Savings has page numbers and signed balances. Older
          // layouts require four rows to establish a balance chain.
          const from = savingsActivity(source.text),
            to = savingsActivity(candidate.text);
          if (from || to) {
            if (
              from &&
              to &&
              from.page + 1 === to.page &&
              from.rows.at(-1)!.balance + to.rows[0].delta ===
                to.rows[0].balance &&
              !from.rows.some((r) => to.rows.some((next) => next.ref === r.ref))
            )
              included.push(candidate);
          } else if (continues(left, right, true)) included.push(candidate);
        }
      }
      return included.includes(current)
        ? [{ page, account: header.account }]
        : [];
    });
    if (new Set(anchors.map((a) => a.account)).size !== 1) return null;
    const { page, account } = anchors[0];
    return {
      anchor: page.id,
      accountNumber: account,
      accountName: maya ? "Maya Savings" : "UnionBank " + account,
      institution: maya ? "Maya Bank" : "UnionBank of the Philippines",
      currency: "PHP",
      accountType: "bank" as const,
      confidence: maya ? 90 : 82,
      parserHeader: "",
      reason: maya
        ? "Maya period and running balance chain"
        : "UnionBank history and unique recent savings card",
    };
  }
  const root = describe(current);
  if (!root.rows.length) return null;
  const group = [root];
  const rest = new Set(others.map(describe));
  for (const a of group)
    for (const b of rest)
      if (adjacent(a, b)) {
        group.push(b);
        rest.delete(b);
      }
  if (
    group.length === 1 ||
    group.some((a) => group.some((b) => !compatible(a, b)))
  )
    return null;
  const anchors = group.flatMap((d) => {
    // Identify from the header only. Never learn the bank from a transfer.
    const head = d.header.join("\n");
    if (!head) return [];
    const m = detectStatementMetadataFromText(head, "");
    if (
      !m.institution ||
      m.confidence < 80 ||
      !d.account ||
      !/^\d{8,}$/.test(d.account)
    )
      return [];
    const name = m.institution.toLowerCase().split(/\s+/)[0];
    if (
      !d.header.some(
        (l) =>
          (l === name || l.startsWith(name + " ")) &&
          !/transfer|from |sent |payment to/.test(l),
      )
    )
      return [];
    return [{ d, m }];
  });
  if (
    !anchors.length ||
    anchors.some((a) => a.m.institution !== anchors[0].m.institution)
  )
    return null;
  const { d, m } = anchors[0];
  if (d === root) return null;
  // Generic layout resemblance never overrides a different printed bank.
  for (const page of group) {
    const head = page.header.join("\n");
    if (!head) continue;
    const bank = detectStatementMetadataFromText(head, "").institution;
    if (bank && bank !== m.institution) return null;
  }
  const identity = group.find(
    (a) => a.account && /^\d{8,}$/.test(a.account),
  )?.account;
  if (
    !identity ||
    d.account !== identity ||
    (m.accountNumber && m.accountNumber.replace(/\D/g, "") !== identity)
  )
    return null;
  if (
    group.some((p) =>
      p.header.some(
        (line) =>
          /^(?:[a-z]+ )*(?:bank|wallet|savings|credit card)\b/.test(line) &&
          !d.header.includes(line) &&
          !/^(?:savings|wallet|credit card)$/.test(line),
      ),
    )
  )
    return null;
  const isMayaBank = /^maya\b/i.test(m.institution!);
  if (isMayaBank && d.product !== "savings") return null; // do not route a wallet or deposit into savings
  const savings = isMayaBank && d.product === "savings";
  return {
    anchor: d.page.id,
    institution: m.institution!,
    accountNumber: identity,
    accountType: m.accountType,
    accountName: savings ? "Maya Savings" : m.accountName,
    currency: m.currency,
    confidence: Math.min(90, m.confidence),
    parserHeader: savings ? "Maya Savings" : m.institution!,
    reason:
      "matching layout with ledger overlap, account period or adjacent balances",
  };
}

export async function recentStatementContext(
  workspaceId: string,
  owner: string,
  id: string,
  text: string,
  uploadedAt: Date,
) {
  const current = { id, text };
  const goPage = goTymePage(text);
  if (goPage?.count === 1) return verifiedGoTymePage(current, []);
  const d = describe(current);
  if (
    (!d.rows.length && !ubHistory(text) && !goPage && !printedWalletTable(text)) ||
    !Number.isFinite(uploadedAt.getTime())
  )
    return null;
  const load = () => prisma.$queryRaw<(Page & { pending: boolean })[]>`
    SELECT f.id, coalesce(left(c."extractedText",32000),'') AS text,
      (c."extractedText" IS NULL AND f.status='processing' AND f."uploadedAt">now()-interval '15 seconds') AS pending FROM "ImportFile" f
    JOIN "Workspace" w ON w.id=f."workspaceId"
    LEFT JOIN LATERAL (SELECT "extractedText" FROM "ImportFileExtractionCache"
      WHERE "workspaceId"=f."workspaceId" AND "fileFingerprint"=f."sourceFingerprint"
        AND "importMode"='statement' ORDER BY "updatedAt" DESC LIMIT 1) c ON true
    WHERE f."rawPurgedAt" IS NULL AND w.id=${workspaceId} AND w."userId"=${owner} AND f.id<>${id}
      AND f."fileType" LIKE 'image/%' AND (f.status IN ('processing','done') OR (f.status='failed' AND f."processingPhase"='source_review_required' AND f."processingMessage"=${waitingForHeader}))
      AND coalesce(f."processingPhase",'') NOT IN ('cancel_requested','paused','pause_requested')
      AND f."uploadedAt" BETWEEN ${new Date(+uploadedAt - 600000)} AND ${new Date(+uploadedAt + 600000)}
    ORDER BY f."uploadedAt" DESC LIMIT 12`;
  // A smaller continuation often completes OCR before the header. Only
  // yield for siblings still reading, never re-run OCR or wait on the model.
  let pages = await load();
  for (const delay of [180, 420, 850]) {
    if (goPage || printedWalletTable(text) || !pages.some((p) => p.pending)) break;
    await new Promise((resolve) => setTimeout(resolve, delay));
    pages = await load();
  }
  return resolveStatementSiblings(current, pages);
}

// Match the original line, including its reference, across different source
// images under the existing confirmation lock. Do not collapse equal purchases.
export function ledgerEvidence(payload: unknown) {
  if (!payload || typeof payload !== "object") return null;
  const { line } = payload as { line?: unknown };
  if (typeof line !== "string") return null;
  if (
    (payload as { kind?: string }).kind ===
      "unionbank_mobile_screenshot_transaction" &&
    /\bPHP\s*[\d,]+\.\d\d/.test(line)
  )
    return normalize(line).replace(/,\s*/g, ",");
  const value = normalize(line);
  if (
    !dated.test(value) ||
    !(/\b\d{7,}\b/.test(value) || /\b\d{1,2}:\d\d\b/.test(value)) ||
    (value.match(amounts)?.length ?? 0) < 2
  )
    return null;
  return value;
}

export const waitingForHeader =
  "Add the screenshot showing the bank and account number to match these transactions.";
export function continuationWithoutIdentity(text: string) {
  const page = describe({ id: "", text });
  return (
    !page.account &&
    page.rows.length >= 2 &&
    !!page.columns &&
    /running balance/.test(page.columns) &&
    page.rows.every((line) => !!ledgerEvidence({ line }))
  );
}

// Only reopen files held by our own structural check. A user action, edit,
// refusal from another validator or a surviving record wins every race.
export async function revisitPendingPages(
  anchorId: string,
  process: (id: string, text: string) => Promise<void>,
) {
  const anchor = await prisma.importFile.findUnique({
    where: { id: anchorId },
    select: {
      workspaceId: true,
      uploadedAt: true,
      fileType: true,
      workspace: { select: { userId: true } },
    },
  });
  if (!anchor?.fileType.startsWith("image/")) return;
  const { workspaceId, uploadedAt } = anchor;
  const waiting = {
    workspaceId,
    rawPurgedAt: null,
    status: "failed" as const,
    processingPhase: "source_review_required",
    processingMessage: waitingForHeader,
    confirmedAt: null,
    accountId: null,
    parsedRowsCount: 0,
    confirmedTransactionsCount: 0,
    transactions: { none: {} },
    parsedRows: { none: {} },
    uploadedAt: {
      gte: new Date(+uploadedAt - 600000),
      lte: new Date(+uploadedAt + 600000),
    },
  };
  const candidates = await prisma.importFile.findMany({
    where: waiting,
    select: {
      id: true,
      updatedAt: true,
      uploadedAt: true,
      sourceFingerprint: true,
    },
    take: 10,
  });
  const fingerprints = candidates.flatMap(f => f.sourceFingerprint ? [f.sourceFingerprint] : []);
  if (!fingerprints.length) return;
  // Fetch only the newest text per waiting image in one trip. Each candidate
  // still gets a fresh ownership check and conditional claim before replay.
  const latest = await prisma.$queryRaw<{fileFingerprint:string; extractedText:string}[]>`
    SELECT DISTINCT ON ("fileFingerprint") "fileFingerprint", "extractedText"
    FROM "ImportFileExtractionCache"
    WHERE "workspaceId"=${workspaceId} AND "importMode"='statement'
      AND "fileFingerprint" = ANY(${fingerprints}::text[])
    ORDER BY "fileFingerprint", "updatedAt" DESC, id DESC`;
  const byFingerprint = new Map(latest.map(c=>[c.fileFingerprint,c]));
  for (const f of candidates) {
    if (!f.sourceFingerprint) continue;
    const cached = byFingerprint.get(f.sourceFingerprint);
    if (!cached?.extractedText) continue;
    const match = await recentStatementContext(
      workspaceId,
      anchor.workspace.userId,
      f.id,
      cached.extractedText,
      f.uploadedAt,
    );
    if (!match || match.anchor !== anchorId) continue;
    const claim = await prisma.importFile.updateMany({
      where: { ...waiting, id: f.id, updatedAt: f.updatedAt },
      data: {
        status: "processing",
        processingPhase: "reading_account_details",
        processingMessage: "Matching statement pages…",
      },
    });
    if (!claim.count) continue;
    try {
      await process(f.id, cached.extractedText);
    } catch {
      await prisma.importFile.updateMany({
        where: {
          ...waiting,
          id: f.id,
          status: "processing",
          processingPhase: {
            in: [
              "reading_account_details",
              "identifying_transactions",
              "reconciling",
            ],
          },
          processingMessage: undefined,
        },
        data: {
          status: "failed",
          processingPhase: "source_review_required",
          processingMessage: waitingForHeader,
        },
      });
    }
  }
}
