import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildTransactionDetailDraft, detailDraftTypeToTransactionType } from "../lib/transaction-detail-draft";
import { formatTransactionRecordAmount } from "../../shared/transaction-record-display";
import { buildTransactionUpdatePayload } from "../lib/transaction-update-payload";

const sourceTransaction = {
  merchantRaw: "Fund transfer",
  merchantClean: "Fund Transfer",
  date: "2026-08-05T00:00:00.000Z",
  accountId: "account-1",
  categoryId: "category-transfers",
  amount: "1000.00",
  currency: "PHP",
  type: "transfer" as const,
  isExcluded: false,
  isTransfer: true,
};

const draft = buildTransactionDetailDraft(sourceTransaction, {
  merchantClean: "Fund Transfer",
  effectiveType: "transfer",
  categoryId: "category-transfers",
  isTransfer: true,
});

assert.equal(draft.type, "transfer", "opening a Transfer must not reduce it to Expense");
assert.equal(detailDraftTypeToTransactionType("transfer"), "transfer");
assert.deepEqual(
  { type: buildTransactionUpdatePayload(draft, sourceTransaction).type, isTransfer: buildTransactionUpdatePayload(draft, sourceTransaction).isTransfer },
  { type: "transfer", isTransfer: true },
  "saving the details editor must persist Transfer consistently"
);

const expense = { amount: "-29600", currency: "KRW", type: "expense" };
assert.match(formatTransactionRecordAmount(expense, "en-PH"), /^−KRW\s29,600$/);
assert.equal(formatTransactionRecordAmount(expense, "en-PH", "detail-total"), "₩29,600");
assert.equal(formatTransactionRecordAmount({ ...expense, amount: "" }, "en-PH", "detail-total"), "Amount needs review");

const transactionsPage = readFileSync(new URL("../app/transactions/page.tsx", import.meta.url), "utf8");
const accountDetailPage = readFileSync(new URL("../app/accounts/[accountId]/page.tsx", import.meta.url), "utf8");
const detailPage = readFileSync(new URL("../app/transactions/[transactionId]/page.tsx", import.meta.url), "utf8");
const detailRoute = readFileSync(new URL("../app/api/transactions/[transactionId]/route.ts", import.meta.url), "utf8");
const globalStyles = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

assert.match(transactionsPage, /router\.push\(`\/transactions\/\$\{encodeURIComponent\(transaction\.id\)\}`/);
assert.match(
  transactionsPage,
  /refreshOpenTransactionDetail[\s\S]{0,700}?fetch\(`\/api\/transactions\/\$\{encodeURIComponent\(transactionId\)\}`[\s\S]{0,120}?cache: "no-store"/,
  "Desktop details must open from the visible row immediately, then refresh post-visible receipt fields without a page navigation."
);
assert.match(
  transactionsPage,
  /void refreshOpenTransactionDetail\(transaction\.id, initialDraft\)/,
  "Opening Transaction Details must request the latest enriched line items."
);
assert.match(transactionsPage, /data-detail-field=\{label\}/);
assert.match(accountDetailPage, /className="transaction-drawer-form__amount-type-row"/);
assert.match(globalStyles, /\.transaction-drawer-select__icon\s*\{[^}]*z-index:\s*2;/s);
assert.match(globalStyles, /@media \(max-width: 1100px\)[\s\S]*?\.transaction-drawer-form__amount-type-row\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\);/);
assert.match(detailPage, /<option value="transfer">Transfer<\/option>/, "Mobile inline editing must retain the transfer type option.");
assert.match(detailPage, /editing \? "Edit transaction" : "Transaction details"/, "Mobile details must distinguish view and edit states.");
assert.match(detailPage, /Save changes/, "Mobile edits must require an explicit save.");
assert.match(detailPage, /beginEditing\(field\)/, "Clicking a visible detail must enter editing without a separate Edit action.");
assert.match(detailPage, /transaction-detail-page__delete-button/, "Mobile deletion must remain available at the bottom of the page.");
assert.match(detailPage, /method: "PATCH"/);
assert.match(detailPage, /method: "DELETE"/);
assert.match(detailPage, /TransactionAccountPicker/, "The full details page must show institution icons in account choices.");
assert.match(detailPage, /TransactionCategoryPicker/, "The full details page must show category icons in category choices.");
assert.match(detailPage, /AccountBrandMark/, "The full details page must show the account icon in read mode.");
assert.match(detailPage, /mobileBackHref="\/transactions"/, "The shared mobile header must own the single back action.");
assert.match(detailPage, /transaction-detail-page__line-items-view/, "Read mode must retain a visible Line Items section.");
assert.match(detailPage, /<QuickAddLineItem/, "An empty Line Items section must provide an inline add control.");
assert.match(globalStyles, /@media \(min-width: 768px\)[\s\S]*?transaction-cross-feature-actions__buttons \.button[\s\S]*?min-height:\s*28px;/, "Desktop Transaction Details cross-feature actions must remain compact.");
assert.match(detailRoute, /export async function GET/);
assert.match(detailRoute, /assertWorkspaceAccess\(userId, transaction\.workspaceId\)/);
assert.match(detailRoute, /type: \{ not: "investment" \}/, "Investment holdings must not be returned as transaction accounts.");

const reviewControls = readFileSync(new URL("../components/transaction-review-controls.tsx", import.meta.url), "utf8");
const signIn = readFileSync(new URL("../components/clerk-auth-screen.tsx", import.meta.url), "utf8");
for (const screen of [transactionsPage, detailPage]) {
  assert.match(screen, /className="transaction-detail-value"/);
  assert.doesNotMatch(screen, /className="[^"]*transaction-(?:drawer|detail-page)__edit-button/);
  assert.doesNotMatch(screen, /selectedTransactionPrimaryReviewChips|confidenceLabel/);
}
assert.doesNotMatch(reviewControls, />Edit details</);
assert.match(globalStyles, /\.transaction-drawer \.transaction-detail-value,[\s\S]*?background: transparent;[\s\S]*?font: 400 13px/);
assert.match(transactionsPage, /transaction-detail-amount">\{formatTransactionRecordAmount/);
assert.match(signIn, /mode === "sign-in" \? "alex@example\.com"/);
assert.match(signIn, /mode === "sign-in" \? "\*{8}"/);
assert.match(signIn, /<span>Stay signed in<\/span>/);
assert.doesNotMatch(signIn, /New to Clover\?/);

for (const component of ["split-bill-workspace", "recurring-calendar-detail", "home-transaction-review-card"]) {
  const source = readFileSync(new URL(`../components/${component}.tsx`, import.meta.url), "utf8");
  for (const marker of ["transaction-drawer-view__amount", "transaction-detail-amount", "transaction-drawer-view__facts", "<TransactionDetailLabel"]) {
    assert.ok(source.includes(marker), `${component} must use ${marker}`);
  }
}
console.log("Transaction detail page regression passed.");
