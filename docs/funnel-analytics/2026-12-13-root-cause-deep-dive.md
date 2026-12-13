# Authentication and migration performance causes — 13 December 2026

## Conclusions and confidence

| Finding | Evidence | Confidence / practical implication |
|---|---|---|
| Old client amplifies reset rate limits | Actual component accepted three sequential mocked 429/retryAfter=60 sends in 18 ms. No cooldown after a settled request; navigation could restart preparation. | Confirmed client defect. Cooldown/stable resource fixes are implemented and included in integrated source. Does not identify the provider's original exhausted counter. |
| Password policy failures combine two different situations | `form_password_pwned`: existing password requires recovery; proposed signup/replacement password must be changed. | Confirmed interpretation from recorded codes, source and Clerk documentation. Keep security protection; distinguish these analytics outcomes. |
| Failed/uncertain code sending can strand the user | Previous client only showed code entry after a successful send response. | Confirmed client behavior. A code might still arrive after an uncertain response; actual delivery in these incidents is unproven. Prepared-resource recovery is now implemented. |
| Historical 504 origin remains unresolved | Ten reset-stage 504s and eight password-login 504s; all app-reported Android/OnePlus8Pro. Fast recorded durations, no retained provider request traces. | Cannot attribute to device, Clerk, email, Vercel, network intermediary or injected QA. Capture request traces and correlate provider logs. |
| Benchmark cost is deterministic parsing | Separate parse/enrich timing, CPU profiles, network blocked, source-preservation early return. | Confirmed. AI/database tuning does not address this timer. |
| Redundant general-purpose inference increases parser cost | Per-row bank normalization, merchant regex rules and regional text analysis dominate sampled CPU; migration wrapper replaces several derived labels afterward. | Confirmed execution/cost; narrower safe migration path is an optimization candidate, not an implemented or proven performance fix. |
| Shared-host conditions contribute to timing variability | Same final source/input varies between runs; measured wall/CPU gaps and involuntary switches; concurrent workloads and memory compression observed. | Supported contributor. Exact cause of historical 19.4 s and 10.8 s failures is not proven because those runs lack stage/resource telemetry. |

## Password-reset causal chain

Clerk can correctly reject an existing compromised password before completing sign-in. Clover then prepares a reset and requests an email code. Previously, a failed request immediately re-enabled sending and ignored the SDK's `retryAfter`; returning through Sign In could restart recovery. This creates an amplification loop: policy-required recovery → repeated requests → provider throttle → immediately available retry. Concurrent-tap protection existed and did not prevent sequential retries.

The provider's precise throttling key/limit is unknown. Clerk documents 429 waiting periods and IP-based frontend limits, so a shared network can contribute. This evidence does not show that Clover alone exhausted the limit. The correction honors valid numeric provider waits, uses a conservative fallback, retains a normal resend interval, and prevents navigation/stale callbacks from bypassing the in-memory controller. A complete process/browser restart can clear local cooldown; provider limits remain authoritative. [Clerk rate limits](https://clerk.com/docs/guides/how-clerk-works/system-limits).

At signup or new-password entry, a compromised proposed password means choose another password; it does not imply an existing account needs recovery. The old shared classification conflated these contexts. At sign-in the recovery requirement is intentional. Do not disable compromised-password protection to reduce the error count. [Clerk password protection](https://clerk.com/docs/guides/secure/password-protection-and-rules).

The iOS identifier-not-found preparation events indicate the supplied identifier was not found, rather than proving OTP delivery failed. Generic/account-safe guidance is appropriate. The older iOS credential/code errors lack enough metadata for a more precise cause. The complete version/device/OS inventory remains in [the original investigation](2026-12-12-password-reset-investigation.md).

## 504 investigation

Refreshed PostHog project 388373 from 1 November through the query time on 13 December Manila, production native events with known exclusions. [SQL and aggregate results](2026-12-13-auth-5xx-evidence.json).

| Clover version (build) | Reported device / OS | Reset preparation/send 504s | Password-login 504s | Reset duration range |
|---|---|---:|---:|---|
| 1.1.6 (59) | OnePlus8Pro / Android 11 | 2 | 0 | 226–857 ms |
| 1.1.7 (63) | OnePlus8Pro / Android 11 | 1 | 3 | 689 ms |
| 1.3.1 (92) | OnePlus8Pro / Android 11 | 7 | 5 | 145–1,722 ms |

These are repeated event counts, not unique customers. Build 92's login failures took 109–298 ms. Latest matching event was 9 December; no matching iOS 504 surfaced in this query. Metadata is app-reported and does not verify hardware or exact binary. Affected reset identities remain unlinked/anonymous; multiple IDs can represent repeated installations or QA. This concentration does not establish a OnePlus defect or population-wide error rate.

Native source calls the Clerk SDK through `ClerkProvider` configured with the public key, without a `proxyUrl` in the inspected provider configuration. These reset operations do not ordinarily traverse Clover's Vercel application API. Consequently a Clover function-timeout explanation is unsupported. This source topology does not prove what every historical binary or network intermediary actually did.

`provider_unavailable` was derived from status >= 500 and the retained provider code is `other`. A 504 is the reported response status, not a measurement of how long a gateway waited. Fast app durations neither prove a device timeout nor rule out a gateway returning an already determined upstream failure. There is no proof here that an email was sent or reached an inbox.

What would resolve it: a provider request ID tied to the failing operation/timestamp, the corresponding Clerk request/application log, actual response origin/endpoint and, for delivery claims, provider email delivery evidence. The new safe trace diagnostics admit bounded hex/UUID request references; historical records cannot be backfilled. No authenticated Clerk request-log connection was found, and the available Brave tabs did not expose a Clerk dashboard. No real password-reset/email request was sent to reproduce the incident; local mocks cannot prove the historical upstream cause. More providers may exist in the [plugin directory](https://chatgpt.com/plugins).

## Migration benchmark: what is slow

The failing assertions measure `parseImportText` plus `enrichParsedRowsWithTraining`. The Actual case is 3,000 split groups / 9,000 input rows / 6,000 output movements; YNAB is 10,000 input/output rows. Fixture generation is outside the timer. Enrichment returns through the source-preserving migration branch before loading training context, database data or AI. Profiling imports/startup is excluded from the timed phase.

New read-only [diagnostic script](../../web/scripts/migration-performance-diagnosis.ts) creates synthetic fixtures, blocks fetch, checks row counts, hashes every field of full-route and direct-parser outputs for exact equality, and records wall/CPU/GC/resource measurements and CPU profiles. It does not write a database or alter import behavior. [Results and hotspots](2026-12-13-migration-performance-evidence.json).

| Case | First unprofiled run: parse / enrich | Final unprofiled run: parse / enrich | Historical full-gate failure |
|---|---|---|---|
| Actual 9,000 source rows | 1,430 / 3 ms | 1,291 / 3 ms | 19,438 ms total |
| YNAB 10,000 rows | 2,961 / 4 ms | 5,260 / 14 ms | 10,756 ms total |

Measured enrichment is under 0.6% of parse+enrich in the large cases. No fetch requests occurred. Actual scaling at 500/1,500/3,000 groups was 239/663/1,291 ms in the final unprofiled run. The initial YNAB scaling was approximately linear; the final 10,000-row run slowed while wall time exceeded CPU time. There is no evidence here of a runaway quadratic split-validation algorithm.

CPU profiles show, as **self samples**, not inclusive stack time:

- Actual: import-parser 28.1%, merchant-labels 21.1%, Indonesian text helpers 13.8%, bank helpers 10.5%, Korean text helpers 8.3%, migration adapter 6.9%, GC 3.6%.
- YNAB: import-parser 28.4%, Indonesian text helpers 16.9%, merchant-labels 15.3%, bank helpers 13.2%, Korean text helpers 10.3%, GC 6.4%.

Concrete repeated work includes `normalizeKey` (Unicode normalization, case folding and regex replacement), re-normalizing constant bank names inside searches, and `ruleMatchesMerchantText` testing normalized/compact merchant strings against rule collections. The generic canonical CSV parser runs this inference even for recognized migration exports. The wrapper subsequently restores source merchant, description, category, direction and confidence while retaining raw/source/reconciliation evidence. That makes avoiding discarded inference a plausible improvement; it does **not** justify bypassing currency, amount, date, balance, duplicate, split or safety checks.

Direct structured parsing was usually faster with exactly identical output hashes for these fixtures, but the final profiled Actual direct pass was slower than full routing. Fixed execution order, warm-up, profiler overhead and an uncontrolled shared host confound a precise routing speedup. Treat this comparison as localization evidence, not a promised percentage improvement. GC consumed about 3–6% of profile samples, insufficient evidence for a GC-only explanation.

Earlier failed runs coincided with Java/Gradle, clang, browser QA and recording workloads. The final diagnostic also showed timing/resource variability and compressed memory, but cumulative VM counters cannot establish swap activity during a particular benchmark. Do not call the historical failures harmless flakes or claim the auth changes caused them: parser/test sources were unchanged, and no before/after benchmark on an isolated host establishes a regression.

## Recommended correction order

1. Complete exact-package native auth QA on OnePlus8Pro/Android 11 and iOS for accepted send, long 429 wait, Back/remount, uncertain 504 with valid late code, wrong/expired code and rejected replacement password. Verify build/package provenance. The source-level harnesses already pass these supported recovery cases.
2. Resolve new 504s through bounded request traces and provider logs. Retain service failures separately from policy/input failures and abandonment; require linked/cohort-qualified customer denominators before prevalence claims.
3. Precompute constant normalized bank keys and reuse per-call normalized input while preserving matching order and output. Validate exact equality and existing corpus rules.
4. Design a narrowly scoped recognized-migration parsing path that avoids subsequently discarded merchant/category inference while retaining all validation, review reasons and raw payloads. Require complete field equality for reviewed fixtures and full parser/preservation corpus replay. This analysis does not implement a financial pipeline change.
5. Record stage/resource telemetry around existing performance assertions and run release benchmarks without concurrent heavy local jobs. Keep the 10-second guard and mandatory full gate. Do not replace the gate with the synthetic diagnostic or raise limits to obtain a pass.

## Release status, checked 13 December 07:53 Manila

- Production health: `b4f033c552b6d70e8a9c5d37d614905ab8f819dd`, deployment `dpl_73WM4oMRPj6mrJsYUPYMB5Bm7wDE`.
- Staging health: `1317be7cc332ab00a70ee98887d0f9b59f71d56a`, deployment `dpl_4Z9LPxthQnvcrcJ3VNR8C4LXb2cc`.
- Both auth-fix commits are ancestors of the staging SHA. Build 94's retained source manifest identifies that same SHA, version 1.3.2, API `https://clover.ph`. Brave's Play Console showed latest internal release 94 (1.3.2); General Chat records the owner's confirmation that the OnePlus has the Play-signed build 94 installed. These establish integration/package context, not completed reset-runtime QA or a public native rollout.
- This chat's earlier full-gate failures remain valid historical evidence. Another chat subsequently integrated/deployed source; the earlier statement that staging was held is superseded by this live check. This investigation made no push, deployment, store submission, auth configuration change or financial-data mutation.

Diagnostic source: local `46896f824` plus the new manual script; same import/parser/enrichment/test files as staging, except staging has 13 additional merchant-label lines. Full profiles, logs/results and host snapshot are retained under `/Users/TimCayanga1/Documents/Clover Analytics Evidence/2026-12-13-root-causes`. Raw customer files were not used. Required full prepush gate was not rerun for this analysis-only change; diagnostic checks are not a release waiver.
