# Onboarding before/after analysis — 12 December 2026

Snapshot cutoff: 12 December 2026, 21:00 Asia/Manila (13:00 UTC). PostHog project [388373](https://us.posthog.com/project/388373). This is an observational analysis of recorded people, not an experiment or a download-to-customer conversion rate.

## Conclusion

There is not enough evidence to say the shortened onboarding increased completion. Android setup was faster in two observed new-build completions, but the sample is too small. Web has only two post-change setup entrants. Important screens are not individually observable in the current telemetry.

## Release and scope

- Web removal of the general plan-selection and financial-comfort screens is commit d0614a4b8494de62eafa7c1fd2cab0aacd15939a, committed 6 December 2026 at 16:13 Manila. The exact deployment-ready instant was not re-established here, so exclude 6 December from the after period rather than treat commit time as exposure.
- Native direct setup is commit e6b1567e0610eaff9d3fb8559320843b6b57e074, committed 7 December at 21:44 Manila. The retained store release source manifest maps that exact commit to version 1.3.1, build 92. Production-targeted telemetry from build 92 appears on both iOS and Android from 7 December around 22:37 Manila. Uploads and observed packages do not establish public store availability for everyone.
- Pre-change mobile uses builds 65/91 (1.2.0/1.3.0), which continued appearing after build 92. Calendar date alone does not determine native exposure. Experimental/test builds 77–90 were not pooled into the primary comparison.
- Current production and staging health both reported b4f033c552b6d70e8a9c5d37d614905ab8f819dd during this analysis. The analytics fixes in this chat remain separate local commits; these results were queried directly through PostHog.
- Before: 22 November–5 December, inclusive, Manila. Web after: 7 December 00:00–11 December 21:00. Native after: 7 December 22:30–11 December 21:00, build 92 only. The last 24 hours are excluded from the primary after entry period to allow a 24-hour conversion window.
- These unequal observation periods provide rate/count descriptions, not a traffic-volume comparison. A matched 3–5 December versus 8–10 December web sensitivity check had seven Sign In viewers before and no recorded entrants after; it cannot establish an effect.

## What changed in the flow

Old: opening tutorial (native) → authentication → Terms → general Plus/Pro/Free offer for eligible Free users → financial-comfort/default-currency question → first action → setup saved.

New: opening tutorial (native) → authentication → Terms → first action/default currency → setup saved. Bank connection can still expose contextual Plus/Pro offers. Upload/manual and Skip remain paths.

Setup completion is an accepted setup choice/server onboarding save, including Skip. It is not proof of a successful import, first usable financial result, confirmed accuracy, or activation. Native setup is queued locally and later flushed to the server, so the server completion timestamp can include sync delay. Native currently forwards start_action=native instead of preserving the selected method/skip; method-specific completion is therefore unavailable from that event.

## Mobile results

All funnels are ordered within 24 hours and count unique PostHog people.

| Observed milestone | Android before, builds 65/91 | Android after, build 92 | iOS before, builds 65/91 | iOS after, build 92 |
|---|---:|---:|---:|---:|
| Store download | Unavailable | Unavailable | Unavailable | Unavailable |
| Tutorial 1: Your money, together in Clover | Unavailable | Unavailable | Unavailable | Unavailable |
| Tutorial 2: Bring your accounts into Clover | Unavailable | Unavailable | Unavailable | Unavailable |
| Tutorial 3: See where your money goes | Unavailable | Unavailable | Unavailable | Unavailable |
| Tutorial 4: Ask Clover / Take your next step | Unavailable | Unavailable | Unavailable | Unavailable |
| Authentication route viewed | 27 | 5 | 29 | 4 |
| Setup route viewed after authentication, includes Terms | 14 | 2 | 18 | 0 |
| Setup completed after those steps | 12 | 2 | 15 | 0 |
| Authentication-route → setup completion | 44.4% | 40.0% | 51.7% | 0/4 observed |
| Setup-route → completion | 85.7% (12/14) | 100% (2/2) | 83.3% (15/18) | No entrants |
| Median setup-route → completion, separate two-step query | 47 s | 23 s | 44 s | Unavailable |

Authentication viewers include returning logins; the authentication-to-setup gaps are not counts of failed new-user registrations. Users who never launch cannot appear here. SDK session_started is initialization, not a verified install or stable first-ever-open event. Existing identity continuity and coverage can also lose earlier steps.

Provisional update through the snapshot, including immature entrants: iOS build 92 has six authentication viewers → one setup viewer → one completion, with 16 s from setup view to completion. This is one observed success, not a matured 16.7% signup-conversion estimate. Android remains five → two → two in the ordered funnel.

An independent build-92 coverage check found **three Android server completion people** but only two with any recorded setup screen in this period. One successful account therefore cannot enter the screen-based funnel. Do not report that missing screen as abandonment, and do not replace the denominator with only users who emitted every event.

## Web results

Mobile browsers are included in web, not native. Sign In is a different acquisition route from Sign Up.

| Ordered milestone | Before | After |
|---|---:|---:|
| Sign In page viewed | 26 | 4 |
| Subsequently viewed onboarding route | 0 | 0 |
| Subsequently displayed post-Terms onboarding | 0 | 0 |
| Subsequently completed setup | 0 | 0 |

This is the requested Sign In path. It does not say all website acquisition failed: returning users may go directly Home, and new users can start on Sign Up.

Starting independently from the onboarding route captures the available setup sample:

| Milestone | Before | After |
|---|---:|---:|
| Onboarding route viewed, includes Terms | 3 | 2 |
| Post-Terms onboarding_started in sequence | 2 | 2 |
| Completion after that tracked intermediate step | 2 | 1 |
| Completion directly from onboarding-route cohort, without requiring intermediate telemetry | **3/3 (100%)** | **1/2 (50%)** |
| Median onboarding-route → completion in direct two-step query | 40 s | 16 s |

One pre-change person completed without the intermediate onboarding_started event. The longer three-step funnel would incorrectly describe that missing event as noncompletion. The measured post-change result is one completion and one unobserved completion within the window; these counts are too small to establish that conversion decreased or time improved.

No per-screen event separates the old general plan offer from the comfort question on web. They share /onboarding. The post-Terms onboarding_started event also does not independently measure Terms acceptance.

## Historical page-level evidence

Build 59, 15–20 November, has older native_onboarding_stage events. After the same known exclusions, a 24-hour ordered funnel gives:

| Historical milestone | Android | iOS |
|---|---:|---:|
| Auth form | 13 | 14 |
| Signup verified | 6 | 5 |
| Financial-comfort page viewed | 6 | 5 |
| First-action page viewed | 6 | 5 |
| Setup completed | 6 | 5 |

All users observed reaching verified signup in this specific older instrumented sequence reached completion. The gap is before verification, but the auth-form denominator mixes intent and is not proof that signup itself failed. Plan selection, Terms and tutorial pages are absent from this sequence. These older data must not substitute for missing page telemetry on builds 65/91/92: dedicated native stage events stop after November in the inspected window, while later builds still emit generic screen views and server completion events.

## Measurement and interpretation limits

Production events only. Known event audience/exclusion flags, current-person exclusion flags, configured staff/reviewer email exclusions, synthetic email suffixes and PostHog test filters were applied. Native simulators flagged as such were excluded. Unknown/anonymous people are retained at entry; they are not certified external customers. Live database-assigned staff exclusions were unavailable to this direct connector analysis. Identity joins use PostHog's person resolution, not email merging. Bot coverage follows project test filters; this is not a complete independent bot audit.

PostHog declares lifecycle install events but none were seen in the last 30 days. No joined App Store Connect/Play Console download export was available to this analysis. Store clicks, observed launches and store downloads are different measures. An aggregate store download total alone would not permit a person-level ordered funnel.

## Recommended next measurement work

1. Add a durable onboarding journey ID and explicit flow_version to screen exposure and outcome events. Preserve signup versus login intent and original platform/build; do not overwrite attribution with later devices.
2. Measure each tutorial page, authentication/verification state, Terms view/acceptance, first-action view/method, skip, local setup completion and server setup completion separately. Include actual rendered exposure, not only route navigation. Retain both local and server timestamps.
3. Preserve native completion method and skip; distinguish completion without data from first usable persisted/displayed result.
4. Bring in first-time downloads/installs separately from App Store Connect and Play Console. Use a verified install-to-first-open attribution bridge if person-level acquisition linkage is required.
5. Continue collecting matured cohorts after coverage is verified. Compare the same signup-intent population, platform/build and conversion window. Do not call the observed differences causal lift.

No tracking configuration, saved metric, dashboard, customer data or deployment was changed for this analysis.

