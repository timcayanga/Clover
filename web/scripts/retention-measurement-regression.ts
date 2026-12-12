import assert from "node:assert/strict";
import { buildRetentionQuery, summarizeRetention, summarizeActivation } from "../lib/retention-measurement";
const now = new Date("2026-12-12T00:00:00Z");
const start = new Date("2026-09-13T00:00:00Z");
const accounts = [
  { id: "a", clerkUserId: "user_a", createdAt: new Date("2026-11-01T00:00:00Z") },
  { id: "b", clerkUserId: "user_b", createdAt: new Date("2026-12-10T00:00:00Z") },
  { id: "c", clerkUserId: "user_c", createdAt: new Date("2026-12-10T00:00:00.001Z") },
];
const summary = summarizeRetention(accounts, [{ account_key: "a", active_7d: 1, active_30d: 1, prior_30d: 1, d1: 1, d7: 0, d30: 1 }], now, start);
assert.deepEqual(summary.days, [
  { day: 1, eligible: 2, returned: 1, rate: .5 },
  { day: 7, eligible: 1, returned: 0, rate: 0 },
  { day: 30, eligible: 1, returned: 1, rate: 1 },
]);
assert.equal(summary.active7d, 1);
assert.equal(summary.returning7d, 1);
assert.equal(summarizeRetention([], [], now, start).days[0].rate, null);
const sql = buildRetentionQuery(accounts, "staging", now, start);
assert.match(sql, /staging:user_a/);
assert.match(sql, /staging:a/);
assert.match(sql, /GROUP BY a.account_key/);
assert.match(sql, /timestamp >= a.signup_at \+ INTERVAL 1 DAY AND timestamp < a.signup_at \+ INTERVAL 2 DAY/);
assert.match(sql, /product_value_viewed/);
assert.doesNotMatch(sql, /event IN \([^)]*screen_viewed|event IN \([^)]*file_uploaded/);
assert.equal((sql.match(/AS account_key/g) ?? []).length, 7);
console.log("Retention measurement passed: mature windows, silent non-returners, account aliases and unavailable denominators.");

assert.deepEqual(summarizeActivation([
  { createdAt: new Date("2026-12-10T00:00:00Z"), transactionAt: new Date("2026-12-11T00:00:00Z"), displayedAt: null },
  { createdAt: new Date("2026-12-11T00:00:00.001Z"), transactionAt: null, displayedAt: null },
  { createdAt: new Date("2026-12-10T00:00:00Z"), transactionAt: null, displayedAt: new Date("2026-12-11T00:00:00.001Z") },
  { createdAt: new Date("2026-12-09T00:00:00Z"), transactionAt: null, displayedAt: null },
], now), { eligible: 3, available24h: 1, displayed24h: 0 });
