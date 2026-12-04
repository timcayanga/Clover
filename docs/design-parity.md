# Clover design review

Use the current approved Figma frame for each surface and platform. Only an explicit request from the owner permits a departure. Record the request and limit the exception to its scope. A newer implementation screenshot does not by itself change the approved design.

Online, offline, queued, retrying, syncing and saved transactions use the same list row, detail screen, navigation, field controls and layout within each feature. Adapt data and persistence behind those components. Show a short status or actionable warning in the existing layout only when necessary. Keep edits, amounts and selections through reconnect. Never introduce a second editor for temporary data.

Start with [Split Bills](https://www.figma.com/design/UsTXQ097UfcINO8TKqGwPk/?node-id=4285-4929), [item allocation](https://www.figma.com/design/UsTXQ097UfcINO8TKqGwPk/?node-id=4285-5301), [Transactions](https://www.figma.com/design/FNnCmCj90szZAnZ6twMPCy/?node-id=50-723) and [Transaction Details](https://www.figma.com/design/FNnCmCj90szZAnZ6twMPCy/?node-id=52-290). For other surfaces use the relevant feature implementation notes and verify the current approved node in Figma. If unclear, reuse the existing shared component and report the unresolved comparison. Do not silently introduce a new design.

Run node tools/design/check.mjs mobile and node tools/design/check.mjs web for the corresponding checkout. The inventories record initial source hashes only. Never regenerate them to clear failures. For each flagged path compare the changed states to the approved frame, then add or replace its entry in the corresponding reviews JSON with the reported digest, frame URL, check (comparison evidence, platform, states and any untested scope), and matchesDesign set to true for alignment or ownerRequest quoting the specific authorized departure. Record removals with digest "removed". Review these records alongside the diff. Keep shared component tests in place.

Compare compact and large widths, light and dark themes, text scaling, keyboard, empty and populated lists, offline launch, edit, retry, reconnect and reload. Capture the same fixture before and after sync. Check spacing, typography, icons, navigation, actions, accessibility and one surviving record. Record actual platform and build. Source checks detect changes to covered files and cannot certify screenshots, runtime data, remote configuration or owner approval. Do not claim untested visual parity.

## Release checks

CI runs both design checks before application tests. Web prebuild also checks the web inventory, including source archives without Git metadata. The mobile release stamp runs the mobile check and the shared Split Bills rendering tests. Keep the original inventory digests pinned. A changed hash needs a review entry. Record only the scope actually compared. A matching hash establishes source continuity only.

For responsive work, start with the Screens file pages for Organize, Understand & Plan, Together & Settings and First Run & Web. The [spending chapter](https://www.figma.com/design/FNnCmCj90szZAnZ6twMPCy/?node-id=2465-747577) and [sign-in](https://www.figma.com/design/FNnCmCj90szZAnZ6twMPCy/?node-id=2465-737894) have dedicated responsive references. Verify the current approved revision before editing. An automated check cannot authenticate an owner request or assess visual equivalence.
