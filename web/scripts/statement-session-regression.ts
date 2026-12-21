import { verifiedPrintedWallet } from "../lib/gcash-printed-pages";
import { recoverGoTymeCell } from "../lib/gotyme-row-recovery";
import { brokenGoTymeColumns, completeGoTymeRead, incompletePrintedStatement, looksLikeGoTymePrint, maskedGoSave } from "../lib/gotyme-pages";
import { greenStatementBanner, mayaCreditGuide, mayaCreditPage, mayaSourceDirection, completeMayaTable, mayaFeeSchedule, mayaLedger, statementPageBalance, verifiedDepositLedger } from "../lib/mobile-ledger";
import { inferCanonicalImportedAccountProduct } from "../lib/imported-account-identity";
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
function printedWalletTests() {
  const heading = "Date and Time Description Reference No. Debit Credit Balance";
  const wallet = "09123456789";
  const fixture = (offset: number) => Array.from({length: 4}, (_, i) => {
    const other = "0991111111" + (i + offset);
    const pair = i % 2 ? wallet+" to "+other : other+" to "+wallet;
    return `2025-01-01 01:0${offset+i} PM Transfer from ${pair} 100000000000${offset+i} 10.00 ${i%2?"5.00":"15.00"}`;
  }).join("\n");
  const start = {id:"one", text:`GCash Transaction History\n2025-01-01 to 2025-01-31\n${heading}\nSTARTING BALANCE 5.00\n${fixture(0)}`};
  const end = {id:"two",text:`${heading}\n${fixture(4)}\nENDING BALANCE 5.00\nTotal Debit 40.00\nTotal Credit 40.00`};
  const result = verifiedPrintedWallet(end,[start]);
  assert.equal(result?.accountNumber,wallet);
  assert.equal(result?.walletRows.length,4);
  assert.equal(verifiedPrintedWallet(start,[end])?.walletRows.length,4);
  assert.equal(verifiedPrintedWallet(end,[]),null);
  for(const text of [end.text.replace("15.00","15.01"),end.text.replace("40.00","30.00"),end.text.replace(wallet,"09100000000"),end.text.replace("1000000000004","1000000000000")]){
    assert.equal(verifiedPrintedWallet(start,[{...end,text}]),null);
  }
}

function layoutTests() {
  printedWalletTests();
  const table = "Date Details Credits Debits Running Balance";
  const footer = "All figures are in PHP.\nDocument ID: ABCDEF123456";
  const goHeader = `GoTyme Bank Account
Account Number: 123456789012
Period: Feb 01 2025 - Feb 28 2025
Opening balance PHP 0.00
Total Credit PHP 100.00
Total Debit PHP 35.00
Closing balance PHP 65.00
${table}
02-01-2025 Inbound transfer 100.00 0.00 100.00
${footer}
Page 1 of 2`;
  const tail = `${table}
02-02-2025 Card payment 000 36.00 6500
${footer}
Page 20f 2`;
  const link = (text:string,...others:string[])=>resolveStatementSiblings({id:"tail",text},others.map((text,i)=>({id:String(i),text})));
  const pixels = Buffer.alloc(600 * 800 * 3, 255);
  const pageFrame = {data:pixels, width:600, height:800};
  assert(!looksLikeGoTymePrint(pageFrame));
  pixels.fill(Buffer.from([0,245,250]),780*600*3);
  assert(!looksLikeGoTymePrint(pageFrame), "A footer alone does not select a reader");
  for (let y=25;y<50;y++) pixels.fill(Buffer.from([0,245,250]),(600*y+30)*3,(600*y+100)*3);
  assert(looksLikeGoTymePrint(pageFrame));
  assert(!looksLikeGoTymePrint({...pageFrame,width:400,height:1200}));
  assert(completeGoTymeRead(goHeader));
  assert(completeGoTymeRead(tail));
  assert(!completeGoTymeRead(goHeader.replace("100.00 0.00", "100m 0.00")));
  assert(!completeGoTymeRead(goHeader.replace("GoTyme", "Other")));
  assert(!completeGoTymeRead(goHeader.replace("123456789012", "****1234")));
  const masked = goHeader.replace("Account Number: 123456789012","Go Save No.: *******12345");
  assert(maskedGoSave(masked));
  assert(!maskedGoSave(goHeader));
  assert(!link(tail,masked));
  assert(incompletePrintedStatement(footer+"\nRequest Date: September 01, Page 2 of"));
  assert(!incompletePrintedStatement(footer+"\nRequest Date: September 01, Page 2 of 3"));
  assert(!incompletePrintedStatement("Request Date: September 01, Page 2 of"));
  const matchGo = link(tail,goHeader);
  assert(matchGo && "goTyme" in matchGo);
  assert.equal(matchGo.accountNumber,"123456789012");
  assert.equal(matchGo.goTyme.lines[0].normalized,"02-02-2025 Card payment 0.00 35.00 65.00");
  assert.match(matchGo.goTyme.lines[0].source,/36\.00/);
  assert.equal(link(tail),null);
  assert.equal(link(tail,goHeader.replace("ABCDEF","ABCXYZ")),null);
  assert.equal(link(tail,goHeader,goHeader.replace("123456789012","987654321098")),null);
  assert.equal(link(tail,goHeader.replace("65.00","64.00")),null);
  assert.equal(link(tail.replace("36.00","88.00"),goHeader),null);
  assert.equal(link(tail.replace("02-02","02-29"),goHeader),null);
  assert.equal(link(tail.replace("02-02","01-29"),goHeader),null);
  assert.equal(link(tail.replace("20f","1 of"),goHeader),null);
  assert.equal(link(tail.replace("36.00","35.00").replace("6500","11.00"),goHeader),null);

  const activity = `BILLING STATEMENT
Your Maya Easy Credit Transactions
Date Reference No. Description Amount
11/03/2026 123456789 Transfer to Wallet 500.00
11/04/2026 123456790 Repayment (100.00)`;
  const cover = `Account 1111-2222-3333
Coverage Period Nov 1, 2026 - Nov 30, 2026
Your Total Maya Easy Credit Statement Summary
Previous Balance PHP 50.00
Total Current Transactions PHP 500.00
Payments Made PHP 100.00
Service Fee Charged PHP 0.00
Documentary Stamp Tax PHP 0.00
Penalties Incurred PHP 0.00
TOTAL AMOUNT DUE PHP 450.00`;
  const bind = (...headers: string[]) => resolveStatementSiblings({id:"detail",text:activity},headers.map((text,i)=>({text,id:String(i)})));
  assert.equal(bind(), null);
  assert.equal(bind(cover)?.accountNumber,"1111-2222-3333");
  assert.equal(bind(cover.replace("Nov 1,", "Nov 5,")),null);
  assert.equal(bind(cover.replace("500.00","510.00")),null);
  assert.equal(bind(cover,cover.replace("3333","4444")),null);
  const savings = `Statement of Account
Statement date: 1 June 2026
Maya Savings Summary
Account number Starting balance 0.00 PHP
7777 5555 1111 Deposits 20.00 PHP
Ending balance 15.00 PHP
Transactions
1-31 May 2026
Date and time Description Amount (PHP) Balance (PHP)
1 May, 10:42 AM Wallet Transfer 20.00 20.00
Reference ID: abcd123456
1 May, 11:33 AM Wallet Transfer -5.00 15.00
Reference ID: abcd123457
InstaPay fees`;
  const items=parseImportText(savings,"UnionBank.png","image/png");
  assert.deepEqual(items.map(r=>[r.date,r.type,r.amount]),[["2026-05-01","income","20.00"],["2026-05-01","expense","5.00"]]);
  assert.equal(statementPageBalance(items),15);
  assert.equal(mayaLedger(savings.replace("-5.00","-4.00")),null);
  const depositHistory=`Account Number    4444 5555 7777
TRANSACTION HISTORY AS OF MAY 15, 2026
Date    Check No. Ref. No.   Description    Debit Credit Balance
05/15/26 UB123456 BILLS PAYMENT PHP 40.00 PHP 60.00
05/14/26 $12345678 Interest PHP 1.00 PHP 100.00`;
  const depositRows=parseImportText(depositHistory,"x.png","image/png");
  assert.equal(verifiedDepositLedger(depositHistory,depositRows),true);
  assert.equal(verifiedDepositLedger(depositHistory.replace("60.00","61.00"),depositRows),false);

  const card = {
    id: "card",
    text: "UnionBank\nAccounts ADD MANAGE\nSavings ****4321\nAvailable Balance\nPHP 900.00",
  };
  const list = {
    id: "history",
    text: "Account Details Download\nTransaction History\nReceived Sent\nInterest PHP 2.17 |\nMay 01, 2026",
  };
  const match = resolveStatementSiblings(list, [card]);
  assert.equal(match?.accountNumber, "4321");
  assert.equal(
    resolveStatementSiblings(list, [card, { id: "other", text: card.text.replace("4321", "5432") }]),
    null,
  );
  assert.equal(parseImportText(list.text, "IMG_1388.PNG", "image/png").length, 0);
  for (const name of ["IMG_1363.PNG", "MayaSavings.png", "unknown.png"]) {
    const rows = parseImportText(list.text, name, "image/png", { accountNumber: match?.accountNumber });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].amount, "2.17");
    assert.equal(rows[0].accountNumber, "4321");
    const t =
      "Transactions\nMay 01, 2026\nReceived money from 10:11 AM\nMaya ₱12.34\nMay 02, 2026\nSent money via\nMay 03, 2026\nPurchased on 9:00 AM\nStore - ₱2.10";
    const movements = parseImportText(t, name, "image/png");
    assert.deepEqual(
      movements.map((r) => [r.date, r.amount]),
      [
        ["2026-05-01", "12.34"],
        ["2026-05-03", "2.10"],
      ],
    );
    assert.equal(
      inferCanonicalImportedAccountProduct({
        fileName: name,
        name: "Maya Wallet",
        institution: "Maya",
        type: "wallet",
      })?.type,
      "wallet",
    );
  }
  const native =
    "Maya Savings\nStatement Coverage Period\n1234-5678-9000 Maya Savings\n05/01/2026 Deposit 1234567 PHP 10.00 PHP 110.00\n05/02/2026 Transfer 2345678 - PHP 2.10 PHP 107.90";
  const signed = native
    .replace("Statement Coverage Period", "Statement Coverage Period: 1 May 2026 - 31 May 2026")
    .replace("05/01", "TRANSACTION NO. AMOUNT (PHP) RUNNING BALANCE\n05/01")
    .replace(/Deposit|Transfer/g,"Wallet Transfer");
  assert.deepEqual(
    parseImportText(signed,"UnionBank.pdf","application/pdf").map(row => row.rawPayload?.parsedDirectionType),
    ["income","expense"]
  );
  const summary = "STARTING BALANCE + TOTAL INCOMING - TOTAL OUTGOING + TOTAL GROSS -TOTALTAX ENDING BALANCE\n(PHP)\nPHP 100.00 PHP 10.00 PHP 2.10 PHP 0.00 PHP 0.00 PHP 107.90";
  const mayaPrinted = signed + "\n" + summary;
  const greenPixels = Buffer.alloc(600 * 800 * 3,255);
  greenPixels.fill(Buffer.from([0,180,100]),0,110*600*3);
  assert(greenStatementBanner({...pageFrame,data:greenPixels}));
  assert(!greenStatementBanner(pageFrame));
  assert(completeMayaTable(mayaPrinted));
  assert(!completeMayaTable(mayaPrinted.replace("PHP 107.90","PHP 109.90")));
  assert(!completeMayaTable(mayaPrinted.replace("05/02/2026","05022026")));
  const schedule = "Statement Coverage Period: 1 May 2026 - 31 May 2026\nMaya Bank\nTABLE OF FEES AND CHARGES\nDormancy Fee Waived";
  assert(mayaFeeSchedule(schedule));
  assert(!mayaFeeSchedule(schedule + "\n" + signed));
  const modernFees = "Maya Savings (1234) Statement date: 1 August 2025\nFees and charges\nInstaPay transfer fee\nDormancy Fee";
  assert(mayaFeeSchedule(modernFees));
  assert(!mayaFeeSchedule(modernFees + "\n16 Jul, 11:58 PM Wallet Transfer 15.00 15.00"));
  const guide = "Pay your Maya Easy Credit bill on the app: Credit dashboard Review payment details";
  assert(mayaCreditGuide(guide));
  const draw = "01/22/2025 12345678 Transfer to Wallet 500.00";
  const creditActivityExample = "Your Maya Credit Transactions\nDate Reference No. Description Amount\n" + draw;
  assert(mayaCreditPage(creditActivityExample));
  assert(!mayaCreditPage(creditActivityExample + "\n01/23/2025 illegible"));
  assert(!mayaCreditGuide(guide + "\n" + draw));
  const creditEvidence = {kind:"maya_credit_transaction", verifiedCreditDue:510, amountSign:"debit"};
  assert.equal(mayaSourceDirection(creditEvidence),"expense");
  assert.equal(mayaSourceDirection({...creditEvidence,amountSign:"credit"}),"income");
  assert.equal(mayaSourceDirection({...creditEvidence,verifiedCreditDue:undefined}),undefined);
  assert.equal(mayaSourceDirection({...creditEvidence,userConfirmedDirectionType:"income"}),"income");
  const transferEvidence = parseImportText(signed,"IMG_002.png","image/png").map(r=>r.rawPayload);
  assert.deepEqual(transferEvidence.map(mayaSourceDirection),["income","expense"]);
  assert.equal(mayaSourceDirection({...transferEvidence[0],userConfirmedDirectionType:"expense"}),"expense");
  assert.equal(mayaSourceDirection({kind:"other",parsedDirectionType:"expense"}),undefined);
  assert.equal(mayaLedger(signed)?.closing, null);
  assert.equal(mayaLedger(signed + "\n" + summary)?.closing, 107.9);
  assert.equal(mayaLedger(signed + "\n" + summary.replace("PHP 107.90", ""))?.closing, null);
  assert.equal(statementPageBalance([{rawPayload:{mayaStatementPage:true,printedClosingBalance:0}}]),0);
  assert.equal(statementPageBalance([{rawPayload:{mayaStatementPage:true,balance:101}}]),null);
  assert.equal(statementPageBalance([{rawPayload:{kind:"unionbank_mobile_screenshot_transaction"}}]),null);
  assert.equal(statementPageBalance([{rawPayload:{kind:"account_snapshot_marker"}}]),undefined);
  const printed = native
    .split("\n")
    .slice(-2)
    .map((line, i) => ({
      date: i ? "2026-05-02" : "2026-05-01",
      amount: i ? "2.10" : "10.00",
      rawPayload: { line, kind: "maya_savings_transaction", balance: i ? 107.9 : 110 },
    }));
  assert.equal(verifiedDepositLedger(native, printed), true);
  assert.equal(verifiedDepositLedger(native.replace("- PHP", "PHP"), printed), false);
  assert.equal(verifiedDepositLedger(native, printed.slice(1)), false);
  assert.equal(
    verifiedDepositLedger(
      native,
      printed.map((r) => ({ ...r, accountNumber: "000000000000" })),
    ),
    false,
  );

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
async function printedMovementTests() {
  const width = 1000, height = 1400;
  const data = Buffer.alloc(width * height * 3, 255);
  for (let row = 0; row < 5; row++) {
    for (let y = 400 + row * 36; y < 410 + row * 36; y++) {
      const offset = (width * y + 715) * 3;
      data.fill(0, offset, offset + 60);
    }
  }
  const header = "GoTyme Bank Account\nAccount Number: 123456789012\nDate Details Credits Debits Running Balance";
  const footer = "All figures are in PHP.\nDocument ID: ABCDEF123456\nPage 1 of 2";
  const rows = ["10.00","20.00","30.00","40.00","50.00"].map((amount,i) =>
    `01-02-2025 Deposit ${i===2 ? "10m" : "10.00"} 0.00 ${amount}`);
  const input = [header,...rows,footer].join("\n");
  const recover = (cells: string) => recoverGoTymeCell(input,{data,width,height},async () => cells);
  assert.equal(await recover("10.00 0.00 30.00"),input.replace("10m","10.00"));
  assert.equal(await recover("10.00 0.00 31.00"),null);
  assert.equal(await recover("11.00 0.00 30.00"),null);
  assert.equal(await recover("0.00 10.00 30.00"),null);
  data.fill(255);
  assert.equal(await recover("10.00 0.00 30.00"),null);
  assert(!brokenGoTymeColumns(input));
  assert(brokenGoTymeColumns([header,...Array(9).fill("01-02-2025 Deposit 10.00"),footer].join("\n")));
}
async function test() {
  await printedMovementTests();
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
