import { overlappingGCryptoTradeIndices } from "../lib/gcrypto-screenshot-overlap";
import { statementColumnRepair } from "../lib/statement-column-repair";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prisma } from "../lib/prisma";
import { preflightPdfPassword } from "../lib/import-file-text.server";
import { claimStatementUnlock } from "../lib/statement-unlock";
import { parseImportText } from "../lib/import-parser";
import {
  ledgerEvidence,
  resolveStatementSiblings,
  statementLayout,
} from "../lib/statement-siblings";
import { uploadObject } from "../lib/s3";
import { makeImportFileBytesFingerprint } from "../lib/import-file-text.server";
import { processImportFileText } from "../workers/import-processor";
const source = (suffix: string) =>
  readFileSync("scripts/fixtures/statement-session/cly" + suffix);
function layoutTests() {
  const deposit = parseImportText(
    "< Deposit accounts\nCHECKING ACCOUNT PHP 9,500.00\n1234567890 Available balance\nAPR 10\nFund Transfer\nAmount - PHP 500.00",
    "screen.png", "image/png",
  );
  assert.equal(deposit.length, 1);
  assert.equal(deposit[0].amount, "500.00");
  assert.match(String(deposit[0].accountName), /BPI/);
  const wallet = parseImportText(
    "Transaction History\nAs of May 1, 2026\nApr 29, 2026\n10:05 AM\nCashin from PDAX +200.00",
    "screen.png", "image/png",
  );
  assert.equal((wallet[0]?.rawPayload as { kind?: string })?.kind, "gcash_mobile_screenshot_transaction");
  const history = ["10:05 AM", "10:06 AM"].map((timeText, index) => ({
    date: "2026-04-29", amount: "200.00", currency: "PHP", accountId: "wallet",
    rawPayload: { source: "gcash_mobile_screenshot", timeText, line: timeText + " Cashin from PDAX +200.00", sourceRowIndex: index + 1 },
    importFileId: "previous",
  }));
  assert.equal(overlappingGCryptoTradeIndices(history, history).size, 2);
  assert.equal(overlappingGCryptoTradeIndices(history, history.slice(1)).size, 0);
  assert.equal(overlappingGCryptoTradeIndices(history, history.map(r => ({ ...r, accountId: "other" }))).size, 0);
  const columns =
    "Date & Time Transaction Details Amount (PHP) Running Balance";
  const row = "01 Nov 2026 10:30 AM Cash In 10034556 100.00 100.00";
  const page = { id: "continuation", text: columns + "\n" + row };
  const header = (bank: string) => ({
    id: "header",
    text: [
      bank,
      "Statement of Account",
      "Account Number: 1234567890123",
      "Transactions for November 2026",
      page.text,
    ].join("\n"),
  });
  assert.deepEqual(
    parseImportText(page.text, "Screenshot.png", "image/png").map((r) =>
      Number(r.amount),
    ),
    [100],
  );
  for (const name of [
    "Maya Savings",
    "BPI",
    "BDO",
    "UnionBank",
    "Metrobank",
    "CIMB",
    "Security Bank",
    "HSBC",
    "Landbank",
    "RCBC",
  ]) {
    const context = resolveStatementSiblings(page, [header(name)]);
    assert.ok(context?.institution.startsWith(name.split(" ")[0]), name);
    assert.equal(context.accountNumber, "1234567890123");
  }
  const broken = [
    columns,
    row,
    "02 Nov 2026 Cash In 20034556 2O.00 120.00",
    "03 Nov 2026 Cash In 30034556 30.00 150.00",
  ].join("\n");
  const repair = statementColumnRepair(broken);
  assert.ok(repair);
  assert.equal(
    repair("20034556 20.00 120.00"),
    broken.replace("2O.00", "20.00"),
  );
  assert.equal(repair("20034556 21.00 120.00"), null);
  assert.equal(repair("20034557 20.00 120.00"), null);
  assert.equal(statementColumnRepair(broken.replace("150.00", "140.00")), null);
  const maya = header("Maya Savings");
  const next = {
    id: "next",
    text: [
      "Page 2 of 2",
      columns,
      "03 Nov 2026 Cash In 30034556 30.00 150.00",
      "04 Nov 2026 Cash In 40034556 40.00 190.00",
    ].join("\n"),
  };
  const prior = {
    id: "prior",
    text:
      "Page 1 of 2\n" +
      maya.text +
      "\n02 Nov 2026 Cash In 20034556 20.00 120.00",
  };
  assert.equal(
    resolveStatementSiblings(next, [prior])?.institution,
    "Maya Bank",
  );
  assert.equal(
    resolveStatementSiblings(
      { ...next, text: next.text.replace("150.00", "150.01") },
      [prior],
    ),
    null,
  );
  const first = statementLayout(maya.text + "\n" + row);
  assert.ok(first);
  assert.equal(
    first,
    statementLayout(page.text + "\n" + row.replace("10034556", "67874534")),
  );
  assert.notEqual(
    first,
    statementLayout(
      page.text.replace("Running Balance", "Credit") + "\n" + row,
    ),
  );
  for (const bad of [
    "Account Number: 9999999990123",
    "USD",
    "Maya Wallet",
    "Time Deposit",
    "Transactions for October 2026",
    "BPI",
  ]) {
    assert.equal(
      resolveStatementSiblings({ ...page, text: bad + "\n" + page.text }, [
        maya,
      ]),
      null,
      bad,
    );
  }
  assert.equal(resolveStatementSiblings(page, [maya, header("BPI")]), null);
  assert.equal(
    resolveStatementSiblings(page, [header("Transfer from Maya Savings")]),
    null,
  );
  assert.equal(
    resolveStatementSiblings(
      { ...page, text: page.text.replace("10034556", "10034557") },
      [maya],
    ),
    null,
  );
  assert.notEqual(
    ledgerEvidence({ line: row }),
    ledgerEvidence({ line: row.replace("10034556", "10034557") }),
  );
  assert.equal(ledgerEvidence({ line: "01 Nov 2026 Cash In 100.00" }), null);
}
async function test() {
  layoutTests();
  assert.match(
    process.env.DATABASE_URL!,
    /@127\.0\.0\.1:\d+\/clover_migration_qa$/,
  );
  const user = await prisma.user.create({
    data: {
      clerkUserId: "qa",
      email: "qa@example.invalid",
      environment: "staging",
    },
  });
  const { id: workspaceId } = await prisma.workspace.create({
    data: { userId: user.id, name: "Screens" },
  });
  const { id } = await prisma.importFile.create({
    data: {
      workspaceId,
      status: "failed",
      processingPhase: "password_required",
      fileName: "test.pdf",
      fileType: "application/pdf",
      storageKey: "qa/test.pdf",
    },
  });
  const pdf = source(".pdf");
  const second = source("-second.pdf");
  const other = await prisma.workspace.create({
    data: { userId: user.id, name: "Second protected PDF" },
  });
  const secondFile = await prisma.importFile.create({
    data: {
      workspaceId: other.id,
      status: "failed",
      processingPhase: "password_required",
      fileName: "second.pdf",
      fileType: "application/pdf",
      storageKey: "qa/second.pdf",
    },
  });
  await Promise.all([
    assert.rejects(preflightPdfPassword(pdf)),
    assert.rejects(preflightPdfPassword(second)),
  ]);
  await assert.rejects(
    claimStatementUnlock(secondFile.id, other.id, second, "test-only"),
  );
  await assert.rejects(claimStatementUnlock(id, workspaceId, pdf, "wrong"));
  assert.equal(
    (await prisma.importFile.findUniqueOrThrow({ where: { id } }))
      .processingPhase,
    "password_required",
  );
  assert.equal(
    await claimStatementUnlock(id, "different-workspace", pdf, "test-only"),
    false,
  );
  assert.deepEqual(
    await Promise.all([
      claimStatementUnlock(id, workspaceId, pdf, "test-only"),
      claimStatementUnlock(secondFile.id, other.id, second, "another-test"),
    ]),
    [true, true],
  );
  assert.ok(!(await claimStatementUnlock(id, workspaceId, pdf, "test-only")));

  const run = async (id: string, bytes: Buffer, password?: string) => {
    const start = performance.now();
    const f = await prisma.importFile.findUniqueOrThrow({ where: { id } });
    await uploadObject(f.storageKey, bytes, f.fileType);
    const result = await processImportFileText(id, {
      sourceBytes: bytes,
      password,
      actorUserId: user.clerkUserId,
      qaSource: "import_processing",
      importMode: "statement",
    });
    console.log(
      "RESULT",
      f.fileName,
      result.status,
      result.confirmedTransactionsCount,
      result.imported,
      result.metadata?.institution,
      Math.round(performance.now() - start),
    );
  };
  const verify = async (w: string) => {
    const rows = await prisma.transaction.findMany({
      where: { workspaceId: w, deletedAt: null },
      orderBy: { date: "asc" },
      include: { account: true },
    });
    assert.equal(rows.length, 7, "overlap must be saved once");
    assert.equal(new Set(rows.map((r) => r.accountId)).size, 1);
    assert.equal(rows[0].account.institution, "Maya Bank");
    assert.equal(rows[0].account.accountNumber, "1234567890123");
    assert.deepEqual(
      rows.map((r) => [
        r.date.toISOString().slice(0, 10),
        r.currency,
        Number(r.amount),
      ]),
      Array.from({ length: 7 }, (_, i) => [
        "2026-11-0" + (i + 1),
        "PHP",
        10 * (i + 1),
      ]),
    );
    return JSON.stringify(rows);
  };
  await Promise.all([
    run(id, pdf, "test-only"),
    run(secondFile.id, second, "another-test"),
  ]);
  const otherRows = await prisma.transaction.findMany({
    where: { workspaceId: other.id },
    include: { account: true },
    orderBy: { date: "asc" },
  });
  assert.equal(otherRows.length, 7);
  assert.ok(
    otherRows.every(
      (r, i) =>
        r.account.accountNumber === "3210987654321" &&
        r.date.toISOString().startsWith("2026-10-0" + (i + 1)) &&
        Number(r.amount) === (i + 1) * 10 &&
        r.currency === "PHP",
    ),
  );
  const baseline = await verify(workspaceId);
  assert.equal(
    await claimStatementUnlock(id, workspaceId, pdf, "test-only"),
    false,
  );
  await run(id, pdf, "test-only");
  assert.equal(await verify(workspaceId), baseline);
  const cancelled = await prisma.importFile.create({
    data: {
      workspaceId,
      status: "failed",
      processingPhase: "cancelled",
      fileName: "cancel.pdf",
      fileType: "application/pdf",
      storageKey: "qa/cancel.pdf",
    },
  });
  assert.equal(
    await claimStatementUnlock(cancelled.id, workspaceId, pdf, "test-only"),
    false,
  );
  for (const parallel of ["parallel", "sequential", "reverse"]) {
    const w = await prisma.workspace.create({
      data: { userId: user.id, name: "screen" + parallel },
    });
    const start = performance.now();
    const page = async (i: number) => {
      const bytes = source(i + ".png");
      const f = await prisma.importFile.create({
        data: {
          workspaceId: w.id,
          fileName: "Screenshot" + i + ".png",
          storageKey: "qa/" + w.id + i,
          fileType: "image/png",
          sourceFingerprint: makeImportFileBytesFingerprint(bytes),
        },
      });
      if (parallel === "reverse" && i !== 0)
        await assert.rejects(run(f.id, bytes), /Add the screenshot/);
      else await run(f.id, bytes);
    };
    if (parallel === "parallel") await Promise.all([0, 1, 2].map(page));
    else
      for (const i of parallel === "reverse" ? [2, 1, 0] : [0, 1, 2])
        await page(i);
    await verify(w.id);
    const elapsed = Math.round(performance.now() - start);
    assert.equal(
      await prisma.auditLog.count({
        where: { workspaceId: w.id, action: "import.statement_continuation" },
      }),
      2,
    );
    console.log("SUMMARY", parallel, elapsed, "ms");
    assert.ok(elapsed < 10000);
  }
  assert.equal(await verify(workspaceId), baseline);
  console.log("PASS encrypted PDF and screenshot continuations");
}
test().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
