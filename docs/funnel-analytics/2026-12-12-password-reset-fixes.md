# Password-reset fixes — 12 December 2026

Status update, 13 December: another chat has integrated the fixes into live staging and build 94's source manifest. Production web remains on the earlier source. The held-release account below records this chat's earlier checks; see [the refreshed root-cause and release report](2026-12-13-root-cause-deep-dive.md) for current evidence and remaining package QA.

## Implementation

Integrated current live source b4f033c552b6d70e8a9c5d37d614905ab8f819dd into the persistent funnel-reporting checkout before changing authentication. Both live health and Vercel production metadata identified that source. Latest Split Bills and merchant artwork changes are retained; design-review merge conflicts were reconciled per path, preserving each independent review.

Implementation commits: `808819aec` and `f233be2f54af518f1d5436dc78569400a6fb4935`. The latter adds generic native reset-preparation messages and actual-component checks for both identifier rejection and preparation-time 504 recovery. Raw provider/identifier details are not shown by those reset-preparation branches.

- Shared recovery controller enforces one pending request and an absolute send deadline per normalized identifier and client/API environment. Accepted sends and ordinary retryable outcomes wait 30 seconds. HTTP 429 honors a valid numeric SDK retryAfter, with a 60-second fallback. Longer provider waits remain longer; no timer-driven email retries occur.
- Native and web send/resend handlers check the controller before contacting Clerk. Disabled controls show the remaining seconds. Stale callbacks and returning through Sign In cannot bypass the guard.
- Prepared Clerk reset resources are reused only when the identifier's stored attempt matches the current SDK attempt ID. Web resend additionally uses Clerk's supported reset factor and verified email-address reference. Switching identities/resources cannot reuse another reset verification.
- Native keeps code entry available after uncertain send/rate-limit outcomes only when the current prepared resource can verify it. Web preserves the previously prepared code-entry state after an uncertain resend. A valid received code can proceed without requiring another email.
- Signup/replacement-password compromised-password rejection is classified separately from an existing-account reset requirement. The compromised-password security setting, verification and session activation remain enforced.
- Fixed diagnostic stages distinguish send, verify, password save and errors. Native outcomes include a random recovery journey reference, attempt count and numeric wait. Safe provider-code allowlists remain; only hex/UUID Clerk request references are admitted. No password, OTP, email, raw provider message, token or arbitrary header is added to analytics.
- Existing form components, styling, imagery and navigation remain. Reviewed approved Figma sign-in section and Android form 2478:28887 with screenshot. Owner-request exceptions cover the necessary countdown/status text, control availability and existing code-entry recovery states. Pixel/device parity is not claimed.

## Validation

Passed:
- Shared recovery regression: waiting periods, long provider delay, stale/pending requests, identifier normalization, attempt identity, environment scope, remount persistence, uncertain send, policy context and diagnostic privacy.
- Actual native AuthForm regression: 429 with retryAfter=60 blocks repeat/stale sends and navigation bypass; prepared attempt is reused; a valid late code after 504 reaches replacement-password entry without a second send.
- Full native check:auth suite, including existing session recovery, authentication, Device Trust, onboarding and adjacent native regressions.
- Actual web reset form: rapid submit, 120-second provider wait, stale callback, navigation, prepared attempt reuse, 504 followed by valid code, and diagnostic privacy.
- Full web qa:auth-access suite, including existing Device Trust/MFA verification and staging isolation.
- Web and native TypeScript checks. Web required a 4 GiB Node heap on this machine; its default-heap attempt exhausted memory. The completed check passed after correcting the required Clerk reset-factor reference.
- Web and native design inventory checks; initial inventories unchanged.
- Final-source native check:auth and check:layout suites passed again, including generic reset-preparation failures and controlled retry after a failed preparation.
- Standalone iOS and Android JavaScript/Hermes exports passed. Each generated bundle is approximately 12 MB. These are preview/source compilation artifacts, not signed IPA/AAB files or installed-device verification.
- Standalone web production build passed, including page generation and all 320 function-trace checks. Largest trace: 146.61 MiB against a 240 MiB budget.

The new regressions are wired into existing qa:auth-access and check:auth commands. Fixture tests contact a disposable local/mock provider, not customer authentication services. They are not physical-device or exact-package QA.

## Limits and release status

**Implemented locally; deployment held.** No push, deployment, IPA/AAB, OTA update or store submission has occurred for this fix.

The required complete qa:prepush gate has not passed. The first complete attempt stopped in the unchanged app-migration benchmark at YNAB: 10,756 ms against 10,000 ms. That entire migration suite passed in an isolated rerun (YNAB 2,923 ms; 9,000 source rows 1,780 ms), but an isolated pass does not override the full gate. A subsequent attempt was intentionally stopped, with disposable PostgreSQL cleanup, to add the final generic preparation-error regression. The complete run on final commit f233be2f5 then stopped in the same unchanged suite at 9,000 source rows: 19,438 ms against 10,000 ms.

Both complete runs passed the real-worker parser/preservation gate, including the earlier problematic learning fixture (69 movements/signals, six completed jobs, exact preservation). The final run also passed the 1,000-row worker benchmark in 1,812 ms. Import parser, data engine, import worker and app-migration test sources remain byte-for-byte unchanged from the integrated live baseline; no financial assertions, expected corpus labels or performance limits were weakened.

Repository AGENTS.md says: "Run npm run qa:prepush ... before every push" and "Do not push if the command fails." Staging remains held until the complete gate passes. Passing standalone builds and auth regressions are not a release waiver. The original affected Clover version/device inventory remains in [the investigation](2026-12-12-password-reset-investigation.md).

Cooldown state is in client memory. It survives navigation/component remount and uses absolute time across foreground/background; a full process restart/browser reload can clear it. Provider-side rate limits remain the security boundary. No email/code/password or Clerk resource is persisted by this controller.

The existing 504s' upstream root cause remains unproven. Controlled retry/recovery and better safe diagnostics address the client behavior; they do not establish that an upstream service failure is fixed. Native changes require a future verified app package.

Evidence logs:
- /tmp/clover-auth-recovery-tests.log
- /tmp/clover-auth-native-regressions.log
- /tmp/clover-auth-web-regressions.log
- /tmp/clover-auth-web-types.log
- /tmp/clover-auth-native-types.log
- /tmp/clover-auth-reset-prepush.log
- /tmp/clover-auth-reset-prepush-retry.log (intentionally stopped for the final correction)
- /tmp/clover-auth-reset-prepush-final.log
- /tmp/clover-auth-app-migration-recheck.log
- /tmp/clover-auth-native-final-checks.log
- /tmp/clover-auth-native-build.log
- /tmp/clover-auth-web-build.log
