import "server-only";
import { prisma } from "./prisma";
import { customerAnalyticsUserWhere } from "./analytics-audience";
import { getAdminDataEnvironment } from "./admin";
import { getBehaviorAnalyticsStartedAt } from "./analytics";
import { getQueryConfig, queryPostHog, rowsAsRecords } from "./posthog-query";
import { buildRetentionQuery, summarizeRetention, type RetentionActivity, type RetentionDay } from "./retention-measurement";

export type RetentionAnalytics = {
  status: "ready" | "not_configured" | "unavailable";
  generatedAt: string;
  cohortStartedAt: string;
  definition: "recorded_value_v1";
  active7d: number | null;
  active30d: number | null;
  returning7d: number | null;
  days: RetentionDay[];
  errorCode: string | null;
};

export async function getRetentionAnalytics(now = new Date()): Promise<RetentionAnalytics> {
  const environment = getAdminDataEnvironment();
  const cohortStart = new Date(Math.max(+getBehaviorAnalyticsStartedAt(), +now - 90 * 86_400_000));
  const base: RetentionAnalytics = { status: "unavailable", generatedAt: now.toISOString(), cohortStartedAt: cohortStart.toISOString(),
    definition: "recorded_value_v1", active7d: null, active30d: null, returning7d: null, days: [], errorCode: null };
  const config = getQueryConfig();
  if (!config) return { ...base, status: "not_configured", errorCode: "missing_credentials" };
  try {
    const where = await customerAnalyticsUserWhere(environment);
    // Bound query size without silently sampling the customer population.
    const accounts = await prisma.user.findMany({ where: { AND: [where, { createdAt: { lte: now } }] },
      select: { id: true, clerkUserId: true, createdAt: true }, orderBy: { id: "asc" }, take: 2001 });
    if (accounts.length > 2000) return { ...base, errorCode: "population_limit" };
    const activity: RetentionActivity[] = [];
    for (let offset = 0; offset < accounts.length; offset += 200) {
      const batch = accounts.slice(offset, offset + 200);
      const result = await queryPostHog(config, buildRetentionQuery(batch, environment, now, cohortStart),
        `clover_admin_retention_v1_${environment}_${offset}`, environment);
      if (!result.ok) return { ...base, errorCode: result.errorCode };
      const required = ["account_key", "active_7d", "active_30d", "prior_30d", "d1", "d7", "d30"];
      const columns = result.payload.columns;
      if (!Array.isArray(columns) || required.some(key => !columns.includes(key)) || !Array.isArray(result.payload.results) || result.payload.results.some(row => !Array.isArray(row) || row.length < columns.length)) return { ...base, errorCode: "invalid_response" };
      const rows = rowsAsRecords(result.payload);
      const ids = new Set(batch.map(account => account.id));
      if (rows.length > batch.length || new Set(rows.map(row => row.account_key)).size !== rows.length || rows.some(row => !ids.has(String(row.account_key)))) return { ...base, errorCode: "invalid_response" };
      for (const row of rows) {
        const numeric = ["active_7d", "active_30d", "prior_30d", "d1", "d7", "d30"] as const;
        if (numeric.some(key => ![0, 1, "0", "1"].includes(row[key] as number | string))) return { ...base, errorCode: "invalid_response" };
        activity.push({ account_key: String(row.account_key), ...Object.fromEntries(numeric.map(key => [key, Number(row[key])])) } as RetentionActivity);
      }
    }
    return { ...base, status: "ready", ...summarizeRetention(accounts, activity, now, cohortStart) };
  } catch {
    return { ...base, errorCode: "query_failed" };
  }
}
