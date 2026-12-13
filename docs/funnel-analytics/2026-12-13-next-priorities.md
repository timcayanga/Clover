# Next priorities — 13 December 2026

## Implemented source changes

Merged integrated release `1317be7cc332ab00a70ee98887d0f9b59f71d56a` into the persistent funnel worktree before editing. Production health still identified `b4f033c552b6d70e8a9c5d37d614905ab8f819dd` at 08:02 Manila, while staging identified `1317be7cc`. Git main and staging also point to `1317be7cc`; a branch head does not establish which deployment serves production.

- Normalize constant bank-priority keys once and normalize each lookup input once, retaining the existing alias/priority matching order. No new bank matching rules or changed precedence.
- The private canonical migration parser avoids computing merchant title variants that the migration adapter immediately replaces with the source app's merchant fields. The public CSV API retains its previous generic behavior, including the existing fifth argument. The internal source-label switch is inaccessible through that API.
- Amount, currency, date, account, balance, duplicate, split, direction, category/review calculations and raw evidence remain in their existing paths. No database writes, financial-record repair, cache-version change or historical reprocessing is added.
- Mandatory migration benchmarks now print separate parse/enrich times, CPU time, involuntary context switches and major page faults before evaluating their existing assertions. Row expectations and 10-second budgets remain intact.
- Added permanent tests for literal migration payees versus generic CSV merchant simplification, Unicode bank names, alias precedence, label hygiene and priority. Existing reviewed financial labels/locks are unchanged.
- Extended actual native/web auth component tests to verify safe provider request-trace propagation. The native test uses the installed Clerk error class. Shared tests reject email/URL/oversized/newline trace strings. No auth product code changed in this increment.

## Evidence completed

[Machine-readable evidence](2026-12-13-priorities-evidence.json) retains the comparison, artifact hashes and exact auth source equality.

- Differential run against the pre-edit bundled parser: 71 comparisons /20,247 rows, including retained migration fixtures and non-receipt reviewed sources. Every returned field or thrown error matched; 249 bank lookups matched; zero fetch calls. Existing source labels were not regenerated from optimized output.
- Paired alternating-order local YNAB 10,000-row parse experiment: baseline 1,972/1,931/1,883 ms versus optimized 1,091/1,153/1,106 ms. Median improvement approximately 43%. This is a local microbenchmark on an uncontrolled shared host with different module bundling; it does not predict customer upload/processing latency or establish production lift.
- Updated full app-migration suite passed: Actual 9,000 input rows 907 ms; YNAB 10,000 rows 1,162 ms; Monarch 10,000 rows 1,106 ms; generic migration 10,000 rows 962 ms. Existing format, duplicate, direction, split, source evidence and enrichment assertions passed.
- Bank/context corpus, native `check:auth` and web `qa:auth-access` passed, including the new provider-trace checks. Actual form harnesses are not physical-device tests.
- Retained build 94 IPA and AAB re-inspected successfully for embedded source/environment provenance and exactly the canonical production Clerk public key in Hermes. Play-signed APK independently checked for embedded source and native manifest: version 1.3.2, build 94, app ID ph.clover.app. APK SHA-256 `78d1c40096185362d126f4eb06a608deef8643eacc4d3b61ceaebf96e2df2b4f`.
- All four inspected auth product files match build 94's source commit byte-for-byte. This connects the component checks to package source; it does not prove installed pixels, gestures, timing, email delivery or full password replacement.

Private replay passed: 44 retained original fixtures plus inline contracts, followed by the separate China Bank comparison of all 104 labelled rows (49 July /55 August). Existing coverage-gap inventory for EastWest, Landbank and UCPB remains explicit. Original files and expected labels were not changed. The required full prepush gate is being recorded below as it finishes. No targeted pass substitutes for the complete gate.

## 504 trace readiness and live ingestion

[Recent diagnostic evidence](2026-12-13-auth-diagnostic-verification.json) contains the bounded PostHog record query. Build 94 events now include reset journey, send attempt, retry timing, rejected-proposed-password and incorrect-code classifications. These events have unknown/unlinked audience metadata, so they must not be presented as verified customer failure rates or distinct customers.

A separate query explicitly filtering authentication status >=500 from 12 December to query time returned no records. `auth_request_id` is not yet observed in the failure-event schema; no recent 504/provider trace is available to correlate. Actual-component injected trace tests verify the supported capture path; they do not backfill historical IDs or establish the historical gateway cause.

Within the recent build 94 failures, six reset-send 429 events belong to two reset journeys. Their four within-journey repeat intervals are 85.596, 64.683, 61.578 and 71.521 seconds, all above the recorded 60-second wait. This supports cooldown behavior in the observed failed attempts; it does not measure unrecorded requests, success, process restarts, physical device count or inbox delivery. [Spacing evidence](2026-12-13-reset-spacing-evidence.json). Journey identifiers are omitted from the saved summary.

Read-only DNS inspection resolves `clerk.clover.ph` to `frontend-api.clerk.services`, consistent with the production public key checked inside the signed packages and the direct SDK configuration. Current DNS cannot prove historical routing or exclude other intermediaries.

For the next real 5xx incident:

1. Retain app version/build, platform, fixed operation/stage, response status, UTC timestamp, duration, reset journey and bounded provider request ID when present. Separate production customer evidence from staff/reviewer/unknown traffic. Never export credentials, codes, emails, tokens, raw error messages, arbitrary headers or financial contents.
2. Match that request ID and timestamp in authenticated Clerk request/application logs; inspect the actual endpoint and response origin. Clover application logs alone do not prove a direct Clerk request's root cause. Do not infer email delivery from a successful send response.
3. Inspect provider email delivery evidence separately when delivery is the question. Preserve controlled retry and late-code entry while investigating; do not repeatedly send codes to reproduce or weaken compromised-password protection.
4. If the provider exposes no trace, record the missing correlation rather than labelling it a proven Clerk/Android/Vercel defect. Use an authorized dedicated QA account for controlled reproduction, with account-owner credential entry when required.

## Installed-package auth QA remaining

General Chat is actively operating the OnePlus in build 94 release QA. This chat did not sign out, reset its account, send recovery emails, change credentials, install packages or interrupt that session. The iOS device/password-reset journey is likewise not verified here. Existing package inspection and source-matched harnesses are complete; real end-to-end account recovery remains pending.

Run on the exact Play/TestFlight package and a dedicated QA account: accepted code send; repeated request blocked; valid provider wait longer than default; Back/navigation/foreground cannot bypass wait; wrong and expired code; uncertain response with a valid already delivered code; rejected proposed replacement password; successful replacement and session activation; alternate Google/Apple recovery where supported. Server failure injection remains a controlled fixture unless a real response is observed. Account owner must enter/submit the replacement password during manual verification. Retain safe diagnostics and package provenance with the result.

Full diagnostic profiles/baseline modules, package inspections and private logs are retained outside Git under `/Users/TimCayanga1/Documents/Clover Analytics Evidence/2026-12-13-priorities`.

## Release checks and deployment

Full `npm run qa:prepush` starting after private replay, using Node 22.24.0 and this checkout's isolated PostgreSQL port 55583. Updated native dependencies match the integrated release lockfile (including Expo 58.1.3); no dependency ranges/lockfile were changed. No push or deployment by this increment yet.
