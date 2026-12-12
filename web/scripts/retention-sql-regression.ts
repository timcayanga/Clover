import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { buildRetentionQuery, summarizeRetention, type RetentionActivity } from "../lib/retention-measurement";
const now = new Date("2026-12-12T12:00:00Z"), start = new Date("2026-09-13T12:00:00Z");
const accounts = [
  { id: "repeat", clerkUserId: "user_repeat", createdAt: new Date("2026-11-01T12:00:00Z") },
  { id: "never", clerkUserId: "user_never", createdAt: new Date("2026-11-01T12:00:00Z") },
  { id: "young", clerkUserId: "user_young", createdAt: new Date("2026-12-11T12:00:01Z") },
  { id: "old", clerkUserId: "user_old", createdAt: new Date("2026-01-01T12:00:00Z") },
];
const result = spawnSync("python3", ["-c", String.raw`
import sqlite3,json,sys,re,datetime
q=json.load(sys.stdin)
def epoch(s):return datetime.datetime.fromisoformat(s.replace('Z','+00:00')).timestamp()
db=sqlite3.connect(':memory:');db.row_factory=sqlite3.Row
db.create_function('toString',1,lambda x:str(x) if x is not None else '')
db.create_function('parseDateTimeBestEffort',1,epoch)
db.execute('CREATE TABLE events (distinct_id TEXT, timestamp REAL, event TEXT, properties TEXT)')
def add(alias,time,event='manual_transaction_created',props={}):
 db.execute('INSERT INTO events VALUES (?,?,?,?)',(alias,epoch(time),event,json.dumps(props)))
# Exact D1/D7/D30 boundaries across identified aliases of the same account.
add('production:user_repeat','2026-11-02T12:00:00Z')
add('production:repeat','2026-11-08T12:00:00Z')
add('production:user_repeat','2026-12-01T12:00:00Z')
add('production:user_repeat','2026-12-10T12:00:00Z','product_value_viewed',{'feature':'reports','contract_version':1})
# Exact end boundaries are excluded from the corresponding retention day.
add('production:user_never','2026-11-03T12:00:00Z')
add('production:user_never','2026-11-09T12:00:00Z')
add('production:user_never','2026-12-02T12:00:00Z')
# Wrong feature/contract, page views and another environment do not qualify.
add('production:user_never','2026-11-02T12:00:00Z','product_value_viewed',{'feature':'reports','contract_version':0})
add('production:user_never','2026-11-08T12:00:00Z','product_value_viewed',{'feature':'home','contract_version':1})
add('production:user_never','2026-12-10T12:00:00Z','$pageview')
add('staging:user_never','2026-12-10T12:00:00Z')
# Before signup and at now are excluded; old account is active outside signup cohort.
add('production:user_young','2026-12-11T12:00:00Z')
add('production:user_young','2026-12-12T12:00:00Z')
add('production:user_old','2026-12-11T12:00:00Z')
q=re.sub(r'INTERVAL (\d+) DAY',lambda m:str(int(m[1])*86400),q)
q=re.sub(r'properties[.]([\w$]+)',lambda m:"json_extract(properties, '$.\""+m[1]+"\"')",q)
print(json.dumps([dict(row) for row in db.execute(q)]))
`], { input: JSON.stringify(buildRetentionQuery(accounts, "production", now, start)), encoding: "utf8" });
assert.equal(result.status, 0, result.stderr);
const rows = JSON.parse(result.stdout) as RetentionActivity[];
assert.deepEqual(rows.find(row => row.account_key === "repeat"), { account_key: "repeat", active_7d: 1, active_30d: 1, prior_30d: 1, d1: 1, d7: 1, d30: 1 });
assert.equal(rows.length, 3);
assert.deepEqual(rows.find(row => row.account_key === "never"), { account_key: "never", active_7d: 0, active_30d: 1, prior_30d: 1, d1: 0, d7: 0, d30: 0 });
const summary = summarizeRetention(accounts, rows, now, start);
assert.equal(summary.active7d, 2);
assert.equal(summary.active30d, 3);
assert.equal(summary.returning7d, 1);
assert.deepEqual(summary.days, [1, 7, 30].map(day => ({ day, eligible: 2, returned: 1, rate: .5 })));
console.log("Retention SQL regression passed: aliases, value contract, exact windows, zero-event denominators and current activity.");
