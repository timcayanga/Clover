# Clover growth workspace

This chat and folder cover signup, activation, upgrades and retention across desktop web, mobile web, iOS and Android. Created 12 December 2026 at the owner's request.

## Working instructions

- Read the current product spec and app-wide AGENTS.md before implementation. Preserve confirmed financial records and existing Figma authority.
- Reference General Chat (`01a07e7e-ef81-7230-8ac7-183c6a7dd319`) for release, reliability and product decisions; reference Figma (`01a08fbb-c447-7282-9fcd-2b09f75bc983`) for approved flows and design work. Read relevant recent turns again when making a decision; these chats continue changing.
- Establish the actual production/staging SHA before every audit. This workspace's checkout may be older than deployed Clover. Inspect exact source, without switching or modifying another chat's active checkout.
- Distinguish proposed design, approved design, implemented source, deployed web and verified installed native package. Record app version/build for native evidence. A web release does not establish installed native parity.
- Separate source instrumentation, accepted ingestion, query-visible events, database outcomes and experimental evidence. Never infer live coverage from an event-name list.
- Use the PostHog server's matching skills before PostHog product/data questions. If authentication is blocked, report it and continue independently useful code/design analysis.
- Compare external customers separately from staff, demo, tests, staging, simulators and unknown audiences. Preserve diagnostic evidence separately.
- Use account-level unique customers for signup, activation and paid conversion; deduplicate Profiles, devices, retries and renewals. Preserve the signup-time platform, plan and acquisition cohort.
- Keep intent, attempt, available result, displayed result, confirmed accuracy, verified payment and unlocked access as separate milestones.
- Every proposed test records the problem, evidence, target platform/build, approved Figma reference, hypothesis, eligible denominator, primary metric, guardrails, observation window, result and decision.
- Treat signup, paid conversion and retention as linked outcomes. Optimize paid customers per signup and durable customer value, not only clicks or paywall conversion among a shrinking exposed group.
- Label recommendations as hypotheses until customer evidence supports them. With small samples report counts and uncertainty; do not claim causal lift from before/after comparisons.
- Keep analytics payloads free of financial contents, filenames, raw URLs/tokens, transcripts and arbitrary UI text. Reuse the existing safe event vocabulary.
- Prefer one focused audit or implementation agent at a time when useful. No standing automation, production configuration change, experiment launch or redesign is implied by this charter.

## Initial artifacts

- [Initial audit and experiment backlog](2026-12-12-audit.md)
- [Implemented corrections, validation and release status](2026-12-12-fixes.md)
- [Onboarding before/after analysis](2026-12-12-onboarding-before-after.md)
- [Password-reset causes, affected versions/devices and proposed fixes](2026-12-12-password-reset-investigation.md)
- [Password-reset implementation and release verification](2026-12-12-password-reset-fixes.md)
- [Deeper authentication and migration-performance causes, with current integrated release status](2026-12-13-root-cause-deep-dive.md)
- [Next-priority implementation, package checks and trace readiness](2026-12-13-next-priorities.md)

## Suggested scorecard

| Objective | Primary outcome | Supporting diagnostics |
|---|---|---|
| Signup | New customer accounts per eligible acquisition visitor/first app open | CTA, auth provider start/completion, terms, platform, source |
| Activation | Customers seeing their first persisted usable result within 24h of signup | Time to result, source method, failure/review burden, confirmed accuracy |
| Upgrade | New verified paying customers per eligible Free signup within 7/30d | Offer exposure, preparation blocks, provider checkout, payment, access latency |
| Retention | D1/D7/D30 meaningful return and weekly retained activated customers | Repeat import, review, report use, bill settlement, goal/budget/recurring progress |
| Paid retention | Paid cohorts still subscribed and using value features | Renewal, expiry, refunds, cancellations, billing recovery |

Use only matured cohorts. Define exact-day return as a meaningful action during [24n, 24(n+1)) hours after the chosen cohort anchor; keep rolling and calendar-week retention separately named. Review whether each product's natural weekly/monthly cadence requires additional windows. Read-only value actions qualify when the real content is loaded and visible; opening an empty screen does not.
