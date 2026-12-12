-- Expression index for retry recovery. Keep the JSON key literal in the
-- corresponding query so prepared statements can use this index.
CREATE INDEX CONCURRENTLY "SplitBill_user_attempt_idx"
ON "SplitBill" ("userId", ("rawPayload" -> 'directEntryAttemptId'));
