# Password-reset investigation — 12 December 2026

## Finding

A reproducible client retry-handling defect can amplify password-reset friction: native Send reset code/Resend code requests have single-flight protection but no cooldown after a completed request, and ignore Clerk's retryAfter. The security rejection, rate limit and service/network errors are distinct:

1. form_password_pwned / HTTP 422: compromised-password policy rejection; not proof of a Clover or device defect.
2. HTTP 429 at reset-code sending: provider rate limit. The exact exhausted counter and applicable waiting period cannot be recovered from existing telemetry.
3. HTTP 504 at password sign-in, reset preparation or code sending: reported provider/server failure; exact upstream root cause is unproven.
4. form_identifier_not_found / HTTP 422 during reset preparation: the provider could not find the supplied identifier, rather than evidence of failed OTP delivery.
5. Older generic code-verification errors lack enough metadata for a narrower diagnosis.

No production authentication requests, password resets, security settings, customer records or installed apps were changed during investigation. The owner subsequently authorized implementation; see [fixes and release status](2026-12-12-password-reset-fixes.md).

## Evidence scope and identity correction

PostHog project [388373](https://us.posthog.com/project/388373), 1 November through 12 December 2026 21:00 Manila (13:00 UTC). Production only, with the same known audience, person, staff/reviewer, synthetic-email and simulator exclusions used in the onboarding analysis. Database-assigned staff exclusions remain unavailable through the direct connector.

**All reset-related affected identities in this inventory are unlinked:** no production account namespace on the error's distinct ID, no current linked email, and no identified flag observed. Counts are anonymous PostHog people, not verified unique Clover accounts. Several people with the same device-model string do not prove several physical devices. QA/reviewer traffic cannot be ruled out for unlinked identities. Prior percentages describe observed telemetry people and must not be presented as verified distinct-customer prevalence.

Device model, OS, version and build are app-reported metadata, not independently verified hardware/package provenance. No evidence establishes that a particular manufacturer or OS causes the failures.

Current production auth source at b4f033c552b6d70e8a9c5d37d614905ab8f819dd matches the inspected mobile/app/auth.tsx byte-for-byte (SHA-256 d1aab06a559ad2211d1d4fba10f8b79122cab9d9ab6bb70acb0709b1df580df5). Native build 92 maps to e6b1567e0610eaff9d3fb8559320843b6b57e074 via the retained 1.3.1 release manifest; later web deployment does not update that binary.

## Recorded versions and devices

Rows include reset-operation failures and compromised-password rejections. Counts can include repeated attempts; do not sum anonymous people across releases.

| Platform | Clover version (build) | Reported model | Reported OS version | Error events | Anonymous people | Observed issue |
|---|---|---|---|---:|---:|---|
| Android | 1.1.1 (54) | OnePlus8Pro | 11 | 2 | 1 | Generic reset-code authentication error |
| Android | 1.1.3 (56) | OnePlus8Pro | 11 | 28 | 2 | Compromised password at login |
| Android | 1.1.5 (58) | OnePlus8Pro | 11 | 45 | 2 | Compromised password; reset send 429 |
| Android | 1.1.6 (59) | OnePlus8Pro | 11 | 36 | 2 | Compromised password; reset 429 and 504 |
| Android | 1.1.7 (60) | OnePlus8Pro | 11 | 35 | 2 | Compromised password; reset send 429 |
| Android | 1.1.7 (63) | OnePlus8Pro | 11 | 23 | 2 | Compromised password; reset send 429/504 |
| Android | 1.2.0 (65) | OnePlus8Pro | 11 | 41 | 2 | Compromised password; reset send 429 |
| Android | 1.3.0 (91) | OnePlus8Pro | 11 | 33 | 2 | Compromised password; reset send 429 |
| Android | 1.3.1 (92) | OnePlus8Pro | 11 | 39 | 3 | Compromised password; reset 429/504 |
| Android | 1.1.5 (58) | SM-A576B | 17 | 2 | 1 | Compromised password rejected during signup |
| iOS | 1.1.2 (55) | iPhone 15 Pro Max | 27.2 | 3 | 1 | Reset-preparation credential error, older sparse metadata |
| iOS | 1.1.2 (55) | iPhone 16 Pro | 27.2.1 | 1 | 1 | Reset-preparation credential error, older sparse metadata |
| iOS | 1.1.6 (59) | iPhone 16 Pro | 27.2.1 | 1 | 1 | Identifier not found during reset preparation |
| iOS | 1.2.0 (65) | iPhone 16 Pro | 27.2.1 | 4 | 1 | Identifier not found during reset preparation |
| iOS | 1.2.0 (65) | iPhone 14 Pro Max | 27.2.1 | 2 | 1 | Compromised password rejected during signup |

No matching iOS reset-operation failure was recorded on 1.3.1 (92) in this inventory. The previously reported generic iOS sign-in/signup errors are not automatically password-reset incidents.

For OnePlus8Pro build 92, the 39 reset-related events comprise 22 password-policy rejections, ten reset-send 429s and seven reset preparation/send 504s. Five additional 504s at password sign-in, affecting two overlapping anonymous people, were recorded in the broader auth investigation and are outside the reset-specific 39.

## Why these happen

### Password policy

Clerk checks compromised passwords. On signup/password replacement, the user should choose another password. At sign-in, the supported recovery is the password-reset flow. Clover correctly starts that recovery on Android after a password-stage rejection; this behavior was introduced before the onboarding redesign.

Clover's authFailure currently maps a signup rejection and a sign-in rejection to the same password_reset_required reason. This overstates reset necessity in signup analytics. Proposed correction: preserve the safe provider code and classify policy rejection by context; signup/new-password should be labelled rejected proposed password, while an existing-account sign-in can require reset.

Sources: [Clerk password protection](https://clerk.com/docs/guides/secure/password-protection-and-rules), [custom forgot-password handling](https://clerk.com/docs/guides/development/custom-flows/authentication/forgot-password).

### Throttling and repeated recovery

The component prevents simultaneous submissions with pending.current and disables controls while busy. It also avoids re-creating the same reset attempt while preparedResetEmail remains set. These protections already exist.

The missing protection is across sequential requests. After a failed code send, busy is cleared and the Send reset code button becomes available immediately. Resend code has the same limitation. Neither the component nor authFailure uses retryAfter, although the installed ClerkAPIResponseError exposes that field. Returning to sign-in and triggering compromised-password handling clears preparedResetEmail and restarts recovery, so a fix must survive step changes rather than guard only one button.

Clerk's documented 429 behavior includes a Retry-After waiting period; frontend limits can be shared by IP. Repeated requests from a device or shared network can contribute, but existing telemetry does not identify the exact limit or prove Clover was the only source.

Source: [Clerk rate limits](https://clerk.com/docs/guides/how-clerk-works/system-limits).

### 504 and uncertain delivery

The event classification provider_unavailable comes from status >= 500. Existing provider_code=other discards the precise underlying provider code, and trace IDs/retry timing were not retained.

Some 7 December 504s were reported after 109–791 ms, so these events do not establish a long device-side timeout. An upstream service, intermediary or injected QA response cannot be distinguished without request traces. Do not diagnose an Android/OnePlus defect, Clerk outage or email delivery outage from these events alone.

The code advances to reset-code only after sendCode returns success. If a send has an uncertain outcome, users remain on the request screen even though a code might have been delivered. That possibility is not proof of actual delivery here.

## Timeline example

7 December, Manila:
- 22:38:44: compromised-password rejection.
- 22:38:45: automatic reset-code send reports 504.
- 22:39:09, 22:40:09 and 22:40:35: reset-send operations report completion.
- 22:41:44: first recorded reset-send 429.
- 22:44:21–22:47:45: repeated reset-send 429s, interleaved with fresh password-policy rejections.

This is a model/build-level sequence across overlapping anonymous identities, not a proven single-person request trace. A successful send response is not proof of inbox delivery, verified code or completed password change.

## Reproduction

Used the existing AuthForm component harness and real installed ClerkAPIResponseError class, with a local mocked provider response. The fixture rejected the password as compromised, then returned HTTP 429 with retryAfter=60 on each reset-code send.

After each response settled, the Send reset code control was enabled. Three sequential requests were accepted in **18 ms**, despite a 60-second retry period. Existing concurrent-tap protection still passed.

Output:
```json
{"investigation":"429 retryAfter=60 ignored by current UI","sendCalls":3,"elapsedMs":18,"resetFailures":3}
```

This is a deterministic UI/component reproduction, not live-provider traffic or on-device QA. The full existing auth-entry recovery checks also passed. Local log: /tmp/clover-auth-reset-investigation.log. Temporary harness file was removed; product/test sources were unchanged.

## Proposed fixes and acceptance checks

1. **Enforce a shared send cooldown.** Honor validated SDK retryAfter for 429s. Apply a normal resend interval after accepted sends, with a documented conservative fallback when metadata is absent. Preserve the deadline across step changes and prevent automatic/manual sends from bypassing it. Keep the existing single-flight guard. Do not disable unrelated Google/Apple recovery unnecessarily.
2. **Keep the reset journey stable.** Reuse a valid reset attempt and identifier until the provider requires a new one. Avoid sending another code just because the user revisited Sign In. Explain the password-security requirement using the current shared UI.
3. **Handle uncertain send outcomes.** For 5xx/network failures, retain the current reset context, provide a controlled retry and allow users to enter an already received code where the provider state permits. Do not loop or automatically resend without a bound; a timeout may hide a completed side effect.
4. **Separate policy, input and service errors.** Signup/new-password compromised-password rejection means choose another password. Identifier-not-found recovery needs a generic account-safe explanation and alternate login path, without exposing account existence. Invalid/expired verification codes remain distinct.
5. **Retain safe diagnostics.** Add approved bounded retry timing, reset-journey correlation, attempt number and explicit send/verify/password-save/finalize outcomes. Capture provider request correlation in controlled diagnostics. Extend only reviewed provider-code allowlists; do not send passwords, OTPs, emails, raw provider messages or arbitrary headers into analytics.
6. **Verify provider traces for 504s.** Match the incident timestamps with Clerk application/request logs and the corresponding network path. Existing PostHog data cannot establish this root cause. No authenticated Clerk log connection was available during this task.

Required acceptance cases: repeated taps while pending; successive taps after 429; cooldown surviving Back/Sign In and foreground/remount; server retry period longer than default; successful code send; 504 followed by late code; wrong/expired code; rejected replacement password; finalization retry; Google/Apple fallback; identity change; offline reconnect. Verify on the reported OnePlus8Pro/Android 11 configuration and iOS, then exact native packages. UI adjustments must follow approved Figma authority.

Priority: implement cooldown/stable recovery first, add diagnostics for 504 resolution, and ship a verified native release. A web-only deployment will not fix installed iOS/Android code. Keep compromised-password protection enabled.
