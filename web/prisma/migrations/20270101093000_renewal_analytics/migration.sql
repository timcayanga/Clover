CREATE TABLE "RenewalAnalyticsCycle" (
  "key" TEXT PRIMARY KEY,
  "paidKey" TEXT,
  "series" TEXT NOT NULL,
  "attemptedAt" TIMESTAMP(3) NOT NULL,
  "failedAt" TIMESTAMP(3),
  "paidAt" TIMESTAMP(3)
);
CREATE INDEX "RenewalAnalyticsCycle_series_attemptedAt_idx"
  ON "RenewalAnalyticsCycle" ("series", "attemptedAt");
CREATE UNIQUE INDEX "RenewalAnalyticsCycle_paidKey_key" ON "RenewalAnalyticsCycle" ("paidKey");
