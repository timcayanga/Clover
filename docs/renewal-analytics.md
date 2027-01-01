# Renewal measurement

The Admin billing table counts one event of each kind per observed cycle. Filter PostHog to server events with renewal_schema_version = 1. Use renewal_cycle_key to join across dates. For a success rate, cohort by the attempt and allow time for retries.

- billing_renewal_attempted means a renewal was observed. If the provider only reports an outcome, the first outcome also establishes the attempt.
- billing_payment_failed means at least one failed renewal payment. Retries within the same cycle count once.
- billing_renewed requires a verified positive recurring payment. A renewal can succeed after a failure.
- billing_payment_recovered is the subset of paid renewals with earlier failure evidence. Never add it to paid revenue.

Paddle uses the recurring transaction period and subscription. Enable transaction.completed and transaction.payment_failed on the signed webhook destination for best coverage. The subscription path also checks a matching completed invoice on period advancement or recovery. A missing invoice, unpaid period, credit-only invoice or date extension cannot establish payment. PayPal uses the preceding verified sale on the same subscription. History that predates collection can leave the first observed sale unclassified.

App Store and Google Play use RevenueCat production billing issues and priced renewals with a verified product and explicit buyer. Trial conversions, shared purchases and subscriptions from other providers are excluded from this path. Late purchases can match the latest open failure on the same customer, product and original store transaction within 30 days. Events without matching evidence can be undercounted.

The analytics table stores only hashed keys and dates. It does not grant access or issue charges. PostHog delivery remains best effort. Legacy billing_renewed counts inferred from expiration changes are excluded from Admin. Historical PostHog events remain unchanged.
