import { summarizeActivation } from "./retention-measurement";
import "server-only";
import { prisma } from "./prisma";
import { customerAnalyticsSqlPredicate } from "./analytics-audience-sql";
import { getAdminDataEnvironment } from "./admin";
import { getBehaviorAnalyticsStartedAt } from "./analytics";

export type ActivationAnalytics = { status: "ready" | "unavailable"; cohortStartedAt: string; eligible: number | null;
  available24h: number | null; displayed24h: number | null };

/** Read-only account cohort: silent users stay in the denominator; Profiles do not multiply people. */
export async function getActivationAnalytics(now = new Date()): Promise<ActivationAnalytics> {
  const start = new Date(Math.max(+getBehaviorAnalyticsStartedAt(), +now - 90 * 86_400_000));
  const base: ActivationAnalytics = { status: "unavailable", cohortStartedAt: start.toISOString(), eligible: null, available24h: null, displayed24h: null };
  try {
    const rows = await prisma.$queryRaw<Array<{ createdAt: Date; transactionAt: Date | null; displayedAt: Date | null }>>`
      SELECT u."createdAt" AS "createdAt",
        (SELECT min(t."createdAt") FROM "Transaction" t JOIN "Workspace" w ON w.id=t."workspaceId"
         WHERE w."userId"=u.id AND t."deletedAt" IS NULL AND t."isExcluded"=false AND t.amount<>0
           AND t."reviewStatus" NOT IN ('rejected','duplicate_skipped') AND t."createdAt">=u."createdAt") AS "transactionAt",
        (SELECT min(a."createdAt") FROM "AuditLog" a JOIN "Workspace" w ON w.id=a."workspaceId"
         WHERE w."userId"=u.id AND a."actorUserId"=u.id AND a.action='activation.result_displayed'
           AND a.entity='Activation' AND a."createdAt">=u."createdAt") AS "displayedAt"
      FROM "User" u WHERE ${customerAnalyticsSqlPredicate("u", getAdminDataEnvironment())}
        AND u."createdAt">=${start} AND u."createdAt"<=${now}`;
    return { ...base, status: "ready", ...summarizeActivation(rows, now) };
  } catch {
    return base;
  }
}
