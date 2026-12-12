import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import * as measurement from "../lib/retention-measurement";
import type { RetentionAnalytics } from "../lib/retention-analytics";
const columns = ["account_key", "active_7d", "active_30d", "prior_30d", "d1", "d7", "d30"];
const now = new Date("2026-12-12T00:00:00Z");
const account = (id: string) => ({ id, clerkUserId: `user_${id}`, createdAt: new Date("2026-11-01T00:00:00Z") });
let configured = true, databaseCalls = 0, queryCalls = 0, databaseFails = false;
let accounts = [account("a")], responses: any[] = [];
const dependencies: Record<string, unknown> = {
  "server-only": {},
  "./prisma": { prisma: { user: { findMany: async (options: any) => { databaseCalls++; assert.equal(options.take, 2001); if (databaseFails) throw new Error("Fixture DB failure"); return accounts; } } } },
  "./analytics-audience": { customerAnalyticsUserWhere: async (environment: string) => { assert.equal(environment, "production"); return { environment }; } },
  "./admin": { getAdminDataEnvironment: () => "production" },
  "./analytics": { getBehaviorAnalyticsStartedAt: () => new Date("2026-08-31T00:00:00Z") },
  "./retention-measurement": measurement,
  "./posthog-query": {
    getQueryConfig: () => configured ? { personalApiKey: "fixture", projectId: "fixture", appUrl: "https://invalid.test" } : null,
    queryPostHog: async (_config: unknown, sql: string, name: string, environment: string) => {
      queryCalls++; assert.match(sql, /production:user_/); assert.match(name, /clover_admin_retention_v1_production_/); assert.equal(environment, "production");
      assert.ok(responses.length, "Unexpected query"); return responses.shift();
    },
    rowsAsRecords: (payload: any) => Array.isArray(payload.results) ? payload.results.filter(Array.isArray).map((row: any[]) => Object.fromEntries(payload.columns.map((column: string, index: number) => [column, row[index]]))) : [],
  },
};
const code = transformSync(readFileSync("lib/retention-analytics.ts", "utf8"), { loader: "ts", format: "cjs" }).code;
const mod = { exports: {} as { getRetentionAnalytics: (now: Date) => Promise<RetentionAnalytics> } };
new Function("require", "module", "exports", code)((id: string) => { assert.ok(id in dependencies, id); return dependencies[id]; }, mod, mod.exports);
const get = () => mod.exports.getRetentionAnalytics(now);
const ok = (results: unknown) => ({ ok: true, payload: { columns, results } });
function unavailable(value: RetentionAnalytics, errorCode: string) {
  assert.equal(value.status, "unavailable"); assert.equal(value.errorCode, errorCode);
  assert.equal(value.active7d, null); assert.equal(value.active30d, null); assert.equal(value.returning7d, null); assert.deepEqual(value.days, []);
}
async function main() {
  configured = false; const missing = await get();
  assert.equal(missing.status, "not_configured"); assert.equal(missing.errorCode, "missing_credentials"); assert.equal(missing.active7d, null); assert.equal(databaseCalls, 0);
  configured = true; accounts = []; const empty = await get();
  assert.equal(empty.status, "ready"); assert.equal(queryCalls, 0); assert.equal(empty.active7d, 0); assert.ok(empty.days.every(day => day.eligible === 0 && day.rate === null));
  accounts = [account("a")]; responses = [ok([])]; const silent = await get();
  assert.equal(silent.status, "ready"); assert.ok(silent.days.every(day => day.eligible === 1 && day.returned === 0 && day.rate === 0));
  for (const payload of [{}, { columns }, { columns, results: null }, { columns, results: "invalid" }, { columns, results: [null] }, { columns, results: [["a", 0]] }, { columns, results: [["a", null, 0, 0, 0, 0, 0]] }]) {
    responses = [{ ok: true, payload }]; unavailable(await get(), "invalid_response");
  }
  responses = [ok([["a", 1, 1, 1, 1, 1, 1], ["a", 1, 1, 1, 1, 1, 1]])]; unavailable(await get(), "invalid_response");
  responses = [ok([["outside", 0, 0, 0, 0, 0, 0]])]; unavailable(await get(), "invalid_response");
  // Second-batch failure must not leak successful first-batch counts.
  accounts = Array.from({ length: 201 }, (_, i) => account(String(i))); queryCalls = 0;
  responses = [ok([["0", 1, 1, 1, 1, 1, 1]]), { ok: false, errorCode: "timeout" }]; unavailable(await get(), "timeout"); assert.equal(queryCalls, 2);
  accounts = Array.from({ length: 2001 }, (_, i) => account(String(i))); queryCalls = 0;
  unavailable(await get(), "population_limit"); assert.equal(queryCalls, 0);
  databaseFails = true; unavailable(await get(), "query_failed");
  console.log("Retention transport passed: missing access, empty populations, silent users, malformed/duplicate data, limits and all-or-nothing batches.");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
