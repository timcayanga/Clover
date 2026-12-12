import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { buildFeatureFunnelQuery } from "../lib/feature-funnel-query";
import { FEATURE_FUNNEL_DEFINITIONS, type FeatureFunnelDefinition } from "../lib/feature-adoption";
import { getPostHogFeatureFunnels, getPlanBillingAnalytics, getPostHogGrowthAnalytics, getPostHogLiveAnalytics } from "@/lib/posthog-query";

const originalFetch = global.fetch;
const originalPersonalApiKey = process.env.POSTHOG_PERSONAL_API_KEY;
const originalProjectId = process.env.POSTHOG_PROJECT_ID;
const originalAppUrl = process.env.POSTHOG_APP_URL;
const originalVercelEnv = process.env.VERCEL_ENV;
const originalBetaStartedAt = process.env.NEXT_PUBLIC_ANALYTICS_BETA_STARTED_AT;

const restoreEnvironment = () => {
  global.fetch = originalFetch;

  const values = {
    POSTHOG_PERSONAL_API_KEY: originalPersonalApiKey,
    POSTHOG_PROJECT_ID: originalProjectId,
    POSTHOG_APP_URL: originalAppUrl,
    VERCEL_ENV: originalVercelEnv,
    NEXT_PUBLIC_ANALYTICS_BETA_STARTED_AT: originalBetaStartedAt,
  };

  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
};

// Execute the generated relational sequence against independent fixtures. SQLite
// supplies scalar equivalents for HogQL functions; live PostHog compilation is separate.
function verifyOrderedSequences() {
  const feature: FeatureFunnelDefinition = { key: "journey", label: "Journey", description: "", steps: [
    { key: "viewed", label: "", criteria: [{ event: "$pageview", pathPrefixes: ["/reports"] }, { event: "screen_viewed", pathPrefixes: ["/reports"] }] },
    { key: "started", label: "", criteria: [{ event: "start" }] },
    { key: "completed", label: "", criteria: [{ event: "complete" }] },
  ] };
  const reports = FEATURE_FUNNEL_DEFINITIONS.find(definition => definition.key === "reports")!;
  const query = buildFeatureFunnelQuery([feature, { ...reports, steps: reports.steps.slice(0, 2) }], "production", new Date("2026-10-01T00:00:00Z"), new Date("2026-10-20T00:00:00Z"), new Date("2026-10-25T00:00:00Z"));
  const result = spawnSync("python3", ["-c", String.raw`
import sqlite3,json,sys,re,datetime
q=json.load(sys.stdin)
db=sqlite3.connect(':memory:')
db.create_function('toString',1,lambda x:str(x) if x is not None else '')
db.create_function('toDateTime',1,lambda x:x)
db.create_function('startsWith',2,lambda x,y:x.startswith(y))
db.create_function('toUnixTimestamp64Milli',1,lambda value:round(datetime.datetime.fromisoformat(value.replace('Z','+00:00')).timestamp()*1000))
db.create_function('accurateCast',2,lambda value,kind:int(value))
class Funnel:
 def __init__(self):self.rows=[];self.window=0
 def step(self,window,timestamp,*conditions):self.window=window;self.rows.append((timestamp,conditions))
 def finalize(self):
  rows=sorted(self.rows);best=0
  # Independent exhaustive entry search, then earliest permissible next event.
  for entered,flags in rows:
   if not flags[0]:continue
   reached=1;previous=entered
   for index in range(1,len(flags)):
    matches=[t for t,c in rows if c[index] and previous<=t<=entered+self.window]
    if not matches:break
    previous=min(matches);reached+=1
   best=max(best,reached)
  return best
class CountIf:
 def __init__(self):self.count=0
 def step(self,value):self.count+=int(bool(value))
 def finalize(self):return self.count
db.create_aggregate('windowFunnel',-1,Funnel)
db.create_aggregate('countIf',1,CountIf)
db.execute('CREATE TABLE events (person_id TEXT, distinct_id TEXT, timestamp TEXT, event TEXT, properties TEXT)')
def add(person,day,event,path='',identity=None,env='production',extra=None):
 props={'analytics_environment':env,'screen':path,'$pathname':path};props.update(extra or {})
 db.execute('INSERT INTO events VALUES (?,?,?,?,?)',(person,identity or 'production:'+person,'2026-10-%02dT00:00:00.000Z'%day,event,json.dumps(props)))
# Earlier completion must not hide a valid later attempt. Web/native aliases merge.
add('retry',1,'complete');add('retry',2,'screen_viewed','/reports');add('retry',3,'start',identity='production:db-alias');add('retry',4,'complete')
# First attempt expires, but a later entry legitimately converts inside seven days.
add('late_retry',1,'$pageview','/reports');add('late_retry',2,'start');add('late_retry',15,'screen_viewed','/reports');add('late_retry',16,'start');add('late_retry',17,'complete')
# Beyond-window terminal event does not convert.
add('expired',1,'screen_viewed','/reports');add('expired',2,'start');add('expired',10,'complete')
# Missing middle step cannot convert; wrong route boundary cannot enter.
add('missing',1,'screen_viewed','/reports');add('missing',2,'complete')
add('wrong_route',1,'screen_viewed','/reports-other');add('wrong_route',2,'start');add('wrong_route',3,'complete')
# Merged anonymous route history counts only once identified in this environment.
add('merged',1,'screen_viewed','/reports',identity='anon-id');add('merged',2,'start');add('merged',3,'complete')
# Completely anonymous traffic and another environment cannot enter account funnel.
add('anonymous',1,'screen_viewed','/reports',identity='anon');add('anonymous',2,'start',identity='anon');add('anonymous',3,'complete',identity='anon')
add('retry',1,'screen_viewed','/reports',identity='staging:retry',env='staging')
# Entry cohort ends Oct20: later outcomes count but later entries do not.
add('after_end',19,'screen_viewed','/reports');add('after_end',20,'start');add('after_end',21,'complete')
add('excluded_entry',20,'screen_viewed','/reports');add('excluded_entry',21,'start');add('excluded_entry',22,'complete')
# Exact seven-day terminal boundary qualifies; beyond it does not.
add('boundary',1,'screen_viewed','/reports');add('boundary',2,'start');add('boundary',8,'complete')
add('beyond_boundary',1,'screen_viewed','/reports');add('beyond_boundary',2,'start');add('beyond_boundary',9,'complete')
db.execute("UPDATE events SET timestamp='2026-10-08T00:00:00.001Z' WHERE person_id='beyond_boundary' AND event='complete'")
# Execute real Report entry/load criteria: native data-backed view must match contract.
for person,feature,version in [('report_valid','reports',1),('report_wrong_feature','home',1),('report_wrong_version','reports',0)]:
 add(person,1,'screen_viewed','/reports');add(person,2,'product_value_viewed',extra={'feature':feature,'contract_version':version})
q=q.replace('windowFunnel(604800000)(', 'windowFunnel(604800000,')
q=re.sub(r'((?:e[.])?)properties[.]([\w$]+)',lambda m:"json_extract("+m[1]+"properties, '$.\""+m[2]+"\"')",q)
row=db.execute(q).fetchone()
assert row==(11,7,5,11,1),row
print(json.dumps(row))
`], { input: JSON.stringify(query), encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [11, 7, 5, 11, 1]);
  assert.ok(!FEATURE_FUNNEL_DEFINITIONS.flatMap(feature => feature.steps).some(step => step.criteria?.some(c => ["account_deleted", "account_reset", "billing_cancelled"].includes(c.event))));
}

const main = async () => {
  verifyOrderedSequences();
  try {
    delete process.env.POSTHOG_PERSONAL_API_KEY;
    process.env.POSTHOG_PROJECT_ID = "388373";

    const notConfigured = await getPostHogLiveAnalytics();
    assert.equal(notConfigured.status, "not_configured");
    assert.equal(notConfigured.errorCode, "missing_credentials");
    const growthNotConfigured = await getPostHogGrowthAnalytics();
    assert.equal(growthNotConfigured.status, "not_configured");
    assert.equal((await getPlanBillingAnalytics()).status, "not_configured");

    process.env.POSTHOG_PERSONAL_API_KEY = "test-personal-key";
    process.env.POSTHOG_PROJECT_ID = "388373";
    process.env.POSTHOG_APP_URL = "https://us.posthog.com";
    process.env.VERCEL_ENV = "preview";
    process.env.NEXT_PUBLIC_ANALYTICS_BETA_STARTED_AT = "2026-07-28T11:40:00.000Z";

    let capturedRequest: { url: string; authorization: string | null; body: string } | null = null;
    global.fetch = async (input, init) => {
      capturedRequest = {
        url: String(input),
        authorization: new Headers(init?.headers).get("Authorization"),
        body: typeof init?.body === "string" ? init.body : "",
      };

      return Response.json({
        columns: ["event_name", "event_count", "unique_users", "last_seen"],
        results: [
          ["file_uploaded", 12, 4, "2026-07-27T10:00:00Z"],
          ["import_processing_completed", "4", "3", "2026-07-26T09:00:00Z"],
        ],
        is_cached: true,
      });
    };

    const ready = await getPostHogLiveAnalytics();
    assert.equal(ready.status, "ready");
    assert.equal(ready.totalEvents, 16);
    assert.equal(ready.observedEventTypes, 2);
    assert.equal(ready.observedInstrumentedEvents, 2);
    assert.equal(ready.topEvents[0]?.name, "file_uploaded");
    assert.equal(ready.topEvents[0]?.uniqueUsers, 4);
    assert.equal(ready.isCached, true);
    assert.ok(capturedRequest);
    assert.match(capturedRequest.url, /\/api\/projects\/388373\/query\/$/);
    assert.equal(capturedRequest.authorization, "Bearer test-personal-key");
    assert.match(capturedRequest.body, /staging:%/);
    assert.match(capturedRequest.body, /2026-07-28T11:40:00\.000Z/);
    assert.equal(ready.rangeStartedAt, "2026-07-28T11:40:00.000Z");
    assert.doesNotMatch(capturedRequest.body, /test-personal-key/);

    const growthBodies: string[] = [];
    global.fetch = async (_input, init) => {
      const body = typeof init?.body === "string" ? init.body : "";
      growthBodies.push(body);
      if (body.includes("clover_admin_acquisition")) {
        return Response.json({ columns: ["channel", "source", "unique_visitors", "website_visits"], results: [["AI", "chatgpt.com", 5, 8]], is_cached: true });
      }
      if (body.includes("clover_admin_conversion")) {
        return Response.json({ columns: ["channel", "source", "converted_accounts"], results: [["AI", "chatgpt.com", 2]], is_cached: true });
      }
      if (body.includes("clover_admin_engagement")) {
        return Response.json({ columns: ["route", "views", "unique_visitors", "average_duration_ms", "average_scroll_percent"], results: [["/pricing", 6, 4, 12500, 72]], is_cached: true });
      }
      if (body.includes("clover_admin_website_locations")) {
        return Response.json({ columns: ["level", "country", "city", "people"], results: [["country", "Philippines", "", 5], ["city", "Philippines", "Manila", 4]], is_cached: true });
      }
      if (body.includes("clover_admin_active_account_locations")) {
        return Response.json({ columns: ["level", "country", "city", "people"], results: [["country", "Philippines", "", 3], ["city", "Philippines", "Manila", 2]], is_cached: true });
      }
      if (body.includes("clover_admin_heatmap_totals")) return Response.json({ columns: ["route", "clicks", "unique_visitors"], results: [["/pricing", 12, 4]], is_cached: true });
      return Response.json({ columns: ["route", "x_bucket", "y_bucket", "clicks", "unique_visitors"], results: [["/pricing", 2, 3, 7, 4], ["/pricing", 1, 1, 5, 3]], is_cached: true });
    };
    const growth = await getPostHogGrowthAnalytics("staging");
    assert.equal(growth.status, "ready");
    assert.equal(growth.sections.acquisition, "ready");
    assert.equal(growth.sections.engagement, "ready");
    assert.equal(growth.sections.heatmaps, "ready");
    assert.equal(growth.sections.geography, "ready");
    assert.equal(growth.websiteVisits, 8);
    assert.equal(growth.websitePageviews, 8);
    assert.equal(growth.channels[0]?.pageviews, 8);
    assert.equal(growth.uniqueVisitors, 5);
    assert.equal(growth.attributedAccounts, 2);
    assert.equal(growth.pages[0]?.averageScrollPercent, 72);
    assert.equal(growth.heatmaps[0]?.cells[0]?.count, 7);
    assert.equal(growth.heatmaps[0]?.uniqueVisitors, 4);
    assert.equal(growth.heatmaps[0]?.totalClicks, 12);
    assert.equal(growth.countries[0]?.country, "Philippines");
    assert.equal(growth.countries[0]?.activeAccounts, 3);
    assert.equal(growth.cities[0]?.city, "Manila");
    assert.equal(growth.cities[0]?.activeAccounts, 2);
    assert.equal(growthBodies.length, 7);
    assert.ok(growthBodies.every((body) => body.includes("analytics_environment")));
    assert.ok(growthBodies.some((body) => body.includes("is_public_website")));

    const cachedGrowthBodies: string[] = [];
    global.fetch = async (_input, init) => {
      const body = typeof init?.body === "string" ? init.body : "";
      cachedGrowthBodies.push(body);
      assert.doesNotMatch(body, /clover_admin_(website|active_account)_locations/);
      if (body.includes("clover_admin_acquisition")) return Response.json({ columns: ["channel", "source", "unique_visitors", "website_visits"], results: [["AI", "chatgpt.com", 5, 8]], is_cached: true });
      if (body.includes("clover_admin_conversion")) return Response.json({ columns: ["channel", "source", "converted_accounts"], results: [["AI", "chatgpt.com", 2]], is_cached: true });
      if (body.includes("clover_admin_engagement")) return Response.json({ columns: ["route", "views", "unique_visitors", "average_duration_ms", "average_scroll_percent"], results: [["/pricing", 6, 4, 12500, 72]], is_cached: true });
      if (body.includes("clover_admin_heatmap_totals")) return Response.json({ columns: ["route", "clicks", "unique_visitors"], results: [["/pricing", 12, 4]], is_cached: true });
      return Response.json({ columns: ["route", "x_bucket", "y_bucket", "clicks", "unique_visitors"], results: [["/pricing", 2, 3, 7, 4], ["/pricing", 1, 1, 5, 3]], is_cached: true });
    };
    const cachedGrowth = await getPostHogGrowthAnalytics("staging");
    assert.equal(cachedGrowth.sections.geography, "ready");
    assert.equal(cachedGrowth.geographySource, "fresh_cache");
    assert.equal(cachedGrowth.cities[0]?.city, "Manila");
    assert.equal(cachedGrowthBodies.length, 5);

    global.fetch = async (_input, init) => {
      const body = typeof init?.body === "string" ? init.body : "";
      if (body.includes("clover_admin_website_locations") || body.includes("clover_admin_active_account_locations")) {
        return new Response(null, { status: 504 });
      }
      if (body.includes("clover_admin_acquisition")) {
        return Response.json({ columns: ["channel", "source", "unique_visitors", "website_visits"], results: [["Direct", "direct", 3, 4]] });
      }
      if (body.includes("clover_admin_conversion")) {
        return Response.json({ columns: ["channel", "source", "converted_accounts"], results: [["Direct", "direct", 1]] });
      }
      if (body.includes("clover_admin_engagement")) {
        return Response.json({ columns: ["route", "views", "unique_visitors", "average_duration_ms", "average_scroll_percent"], results: [["/", 4, 3, 8000, 60]] });
      }
      if (body.includes("clover_admin_heatmap_totals")) return Response.json({ columns: ["route", "clicks", "unique_visitors"], results: [["/", 2, 2]] });
      return Response.json({ columns: ["route", "x_bucket", "y_bucket", "clicks", "unique_visitors"], results: [["/", 1, 1, 2, 2]] });
    };
    const partialGrowth = await getPostHogGrowthAnalytics("local");
    assert.equal(partialGrowth.status, "ready");
    assert.equal(partialGrowth.sections.acquisition, "ready");
    assert.equal(partialGrowth.sections.engagement, "ready");
    assert.equal(partialGrowth.sections.heatmaps, "ready");
    assert.equal(partialGrowth.sections.geography, "unavailable");
    assert.equal(partialGrowth.uniqueVisitors, 3);
    assert.equal(partialGrowth.pages[0]?.route, "/");
    assert.equal(partialGrowth.heatmaps[0]?.totalClicks, 2);

    global.fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      assert.match(body.query.query, /analytics_environment = 'staging'/);
      assert.match(body.query.query, /billing_payment_verified/);
      if (body.name.includes("_stages_")) return Response.json({ columns: ["event", "count", "unique_accounts"], results: [["billing_payment_verified", 4, 2]] });
      assert.match(body.query.query, /plan_schema_version = 3/);
      return Response.json({ columns: ["event", "plan", "provider", "platform", "count"], results: [["billing_renewed", "plus", "paddle", "server", "2"]] });
    };
    assert.deepEqual(await getPlanBillingAnalytics(), { status: "ready", stages: [{ event: "billing_payment_verified", count: 4, uniqueAccounts: 2 }], rows: [{ event: "billing_renewed", plan: "plus", provider: "paddle", platform: "server", count: 2 }] });
    global.fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.name.includes("heatmap_totals")) return new Response(null, { status: 503 });
      return Response.json({ columns: ["route", "x_bucket", "y_bucket", "clicks", "unique_visitors"], results: [["/pricing", 1, 1, 2, 2]] });
    };
    const missingTotals = await getPostHogGrowthAnalytics("staging");
    assert.equal(missingTotals.sections.heatmaps, "unavailable");
    assert.deepEqual(missingTotals.heatmaps, []);
    global.fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      assert.match(body.query.query, /screen_viewed/);
      assert.match(body.query.query, /e.properties.screen/);
      assert.match(body.query.query, /windowFunnel\(604800000\)/);
      assert.match(body.query.query, /accurateCast\(toUnixTimestamp64Milli/);

      assert.match(body.query.query, /environment_accounts/);
      const columns = FEATURE_FUNNEL_DEFINITIONS.flatMap(feature => feature.steps.filter(step => step.criteria?.length).map(step => `${feature.key}__${step.key}`));
      return Response.json({ columns, results: [columns.map(alias => alias === "authentication__viewed" ? 3 : alias === "authentication__started" ? 2 : alias === "authentication__completed" ? 1 : 0)] });
    };
    const funnels = await getPostHogFeatureFunnels("staging");
    assert.equal(funnels.conversionWindowDays, 7);
    assert.equal(funnels.identity, "posthog_person");
    assert.equal(funnels.counts.authentication__completed, 1);
    const expectedColumns = FEATURE_FUNNEL_DEFINITIONS.flatMap(feature => feature.steps.filter(step => step.criteria?.length).map(step => `${feature.key}__${step.key}`));
    const zeros = expectedColumns.map(() => 0);
    for (const payload of [
      {}, { columns: expectedColumns }, { columns: expectedColumns, results: [] },
      { columns: expectedColumns.slice(1), results: [zeros.slice(1)] },
      { columns: [expectedColumns[0], ...expectedColumns.slice(0, -1)], results: [zeros] },
      { columns: expectedColumns, results: [zeros.slice(1)] },
      { columns: expectedColumns, results: [zeros, zeros] },
      ...[null, "", -1, .5, "NaN"].map(value => ({ columns: expectedColumns, results: [[value, ...zeros.slice(1)]] })),
    ]) {
      global.fetch = async () => Response.json(payload);
      const malformed = await getPostHogFeatureFunnels("staging");
      assert.equal(malformed.status, "unavailable");
      assert.deepEqual(malformed.counts, {});
    }
    global.fetch = async () => Response.json({ columns: expectedColumns, results: [zeros] });
    const measuredZero = await getPostHogFeatureFunnels("staging");
    assert.equal(measuredZero.status, "ready");
    assert.equal(measuredZero.counts.authentication__viewed, 0);
    global.fetch = async () => new Response(null, { status: 401 });
    assert.equal((await getPlanBillingAnalytics()).status, "unavailable");
    const unauthorized = await getPostHogLiveAnalytics();
    assert.equal(unauthorized.status, "unavailable");
    assert.equal(unauthorized.errorCode, "unauthorized");

    global.fetch = async () => {
      throw new Error("network unavailable");
    };
    const networkFailure = await getPostHogLiveAnalytics();
    assert.equal(networkFailure.status, "unavailable");
    assert.equal(networkFailure.errorCode, "query_failed");

    console.log("PostHog query regression passed: configuration, aggregation, scoping, and fallback checks.");
  } finally {
    restoreEnvironment();
  }
};

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
