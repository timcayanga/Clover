# Splitting a receipt with Clover

In Ask Clover, choose **Split a receipt**. In Split Bills, a Group or a Circle, open the bill entry form and choose **Split with Clover** before uploading. This keeps the bill open for review even when Clover recognizes every item. Guided upload requires a connection. For offline use, capture through regular Upload and assign items in Bill Details.

Give one instruction per line. For example,

    Split between me, Alex and Kai
    Tea for Alex and Kai
    Discount for Kai
    1 Pad Thai for Alex
    Other 2 Pad Thai split between me and Kai
    Everything else equally

Choose **Apply split**. Check the scanned prices, payer and individual shares. Edit the assignments and amounts in the usual item grid. Save, open the relevant balance and choose **Request Payment**. Saving alone never sends a request.

## Interpretation and checks

- The instructions use local matching and cent arithmetic. They do not require a separate AI call. Unsupported wording, conflicting assignments and unmatched items need clarification or manual editing.
- Use existing member names in Groups and Circles. For a new standalone bill, the first line can introduce single names. Add people with multiword names in the editor first.
- Repeated items can be separate lines or a counted line such as “3 × Pad Thai”. If the receipt omitted quantity, check it and edit the description before assigning individual units.
- The remainder rule includes unassigned fees. Assign a personal discount explicitly. Shared credits that cannot divide evenly require manual review. Negative shares are rejected.
- The create and edit routes check guided allocations against the bill total. A separate payment action uses saved balances. Existing editable item grids offer instructions when the full amount is represented in the lines. Resolve separate adjustments first.

## Verification

The five-person example uses constructed prices because only the instructions and final shares were supplied. The expected shares are PHP 577.49, 1,078.74, 577.49, 157.14 and 757.49. The total is PHP 3,148.35.

From web, run the following checks.

- `node_modules/.bin/tsx scripts/conversational-split-regression.ts` checks assignment rules and 1,100 cent cases.
- `node scripts/conversational-split-browser.cjs` exercises the editor with simulated receipt and save responses. It uses Playwright from qa and accepts CHROMIUM_PATH.
- `node scripts/direct-split-entry-regression.cjs` exercises the native editor with simulated device services.
- `node_modules/.bin/tsx scripts/direct-split-entry-db-regression.ts --execute` requires disposable local PostgreSQL configured for that harness. It disables external fetch, checks save, edit, reload and retry, and creates an isolated payment link.
- From mobile, run `node scripts/adviser-layout-check.mjs` to check native Ask handoff and composer layout.

Before release, verify real camera input, contact selection, installed layouts, offline reconnect and the recipient view with designated QA accounts. Compare the allocation grid with [the approved frame](https://www.figma.com/design/UsTXQ097UfcINO8TKqGwPk/?node-id=4285-5301). The new instruction controls still need a visual comparison.
