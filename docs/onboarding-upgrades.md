# Optional upgrades during onboarding

Figma: https://www.figma.com/design/eMYZz1h88TR3Vv40WAV6Mz?node-id=2-2

On web and native, accepting the terms opens Set up Clover directly. Users can upload, enter a transaction, or choose Connect a bank. Plus and Pro are offered in the bank path only, with two and five linked bank accounts respectively. The default currency can be changed on the setup screen. The flow leaves any saved financial-experience preference intact.

The first-action screen presents Connect a bank and Upload documents, with manual entry retained. Free users selecting bank connection see both paid offers inside onboarding; they can still upload or skip. Verified upgrades unlock the bank action without completing onboarding. The bank API remains responsible for enforcing current access.

Web checkout uses the existing verified regional offers, Paddle overlay and PayPal dialog. The screen never navigates to Settings or Pricing. Cancellation leaves the offer usable. Callback handlers are stable while a provider checkout is open, and PayPal dialogs close on approval/cancellation. Provider completion starts bounded server-entitlement checks; it does not grant access. Pending verification blocks another purchase but permits setup to continue. On web, a user-scoped session draft retains pending payment verification across reloads and migrates outstanding checkouts from the previous draft. It contains no payment details. Auth redirects and Circle/campaign completion destinations stay intact.

Native source uses existing RevenueCat Apple/Google products, ownership checks and server verification. Store prices and currencies come from actual product metadata. Canceled purchases return to the offer, pending payments block repeat purchase, and restore/status refresh remain available. Returning from background resumes a bounded verification check. Checkout completion releases the parent busy state before the bank action becomes available.

Plan view, selection, checkout preparation, checkout start and outcomes retain onboarding attribution and displayed currency. A completed provider callback remains distinct from verified billing outcomes and activation.

Checks include actual component lifecycle/provider callback tests, native onboarding return paths, SSR, approved regional pricing, and a real isolated database API test. Database QA verifies approval-pending versus paid, both tiers and store products, identity isolation, expiry, incomplete onboarding preservation, and exact confirmed transaction/account snapshots.

Native direct setup ships in 1.3.1. Older clients may still submit the optional experience preference.
