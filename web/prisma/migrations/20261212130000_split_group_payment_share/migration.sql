CREATE TABLE "SplitBillGroupPaymentShare" (
    "token" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "audience" JSONB NOT NULL,
    "paymentProfileIds" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SplitBillGroupPaymentShare_pkey" PRIMARY KEY ("token")
);

CREATE UNIQUE INDEX "SplitBillGroupPaymentShare_scopeKey_key" ON "SplitBillGroupPaymentShare"("scopeKey");
CREATE INDEX "SplitBillGroupPaymentShare_groupId_idx" ON "SplitBillGroupPaymentShare"("groupId");
CREATE INDEX "SplitBillGroupPaymentShare_userId_idx" ON "SplitBillGroupPaymentShare"("userId");

ALTER TABLE "SplitBillGroupPaymentShare" ADD CONSTRAINT "SplitBillGroupPaymentShare_groupId_fkey"
    FOREIGN KEY ("groupId") REFERENCES "SplitBillGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SplitBillGroupPaymentShare" ADD CONSTRAINT "SplitBillGroupPaymentShare_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
