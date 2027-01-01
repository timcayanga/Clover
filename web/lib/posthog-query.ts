import "server-only";
import { scopeCustomerAnalyticsQuery } from "./analytics-query-scope";

import {
  ANALYTICS_BETA_EPOCH,
  ANALYTICS_EVENT_NAMES,
  getAnalyticsBetaStartedAt,
  getBehaviorAnalyticsStartedAt,
  getAnalyticsEnvironment,
  type AnalyticsEventName,
} from "@/lib/analytics";
import { buildFeatureFunnelQuery, FEATURE_FUNNEL_WINDOW_DAYS } from "./feature-funnel-query";
import { FEATURE_FUNNEL_DEFINITIONS } from "@/lib/feature-adoption";

// PostHog's blocking query can exceed five seconds during cold periods. Admin
// analytics should wait a little longer instead of reporting a false outage.
const POSTHOG_QUERY_TIMEOUT_MS = 18_000;
const POSTHOG_GEOGRAPHY_QUERY_TIMEOUT_MS = 20_000;
const POSTHOG_GEOGRAPHY_CACHE_MS = 5 * 60_000;
const POSTHOG_GEOGRAPHY_STALE_MS = 60 * 60_000;
const POSTHOG_QUERY_EVENT_LIMIT = 250;

type PostHogQueryResponse = {
  columns?: unknown;
  results?: unknown;
  is_cached?: unknown;
};

export type PostHogFeatureFunnelResult = {
  status: "not_configured" | "ready" | "unavailable";
  counts: Record<string, number>;
  isCached: boolean;
  errorCode: PostHogLiveAnalytics["errorCode"];
  conversionWindowDays?: number;
  identity?: "posthog_person";
  observationCutoff?: string;
};

export type PostHogFeatureFunnelRange = {
  from: Date;
  to: Date;
};

export type PostHogEventAggregate = {
  name: string;
  count: number;
  uniqueUsers: number;
  lastSeen: string | null;
};

export type PostHogLiveAnalytics = {
  status: "not_configured" | "ready" | "unavailable";
  generatedAt: string;
  rangeStartedAt: string;
  rangeDays: number;
  isCached: boolean;
  totalEvents: number;
  observedEventTypes: number;
  instrumentedEventTypes: number;
  observedInstrumentedEvents: number;
  topEvents: PostHogEventAggregate[];
  missingInstrumentedEvents: AnalyticsEventName[];
  errorCode: "missing_credentials" | "timeout" | "unauthorized" | "rate_limited" | "query_failed" | null;
};

export type PostHogGrowthAnalytics = {
  status: PostHogLiveAnalytics["status"];
  generatedAt: string;
  trackingStartedAt: string;
  isCached: boolean;
  sections: {
    acquisition: PostHogLiveAnalytics["status"];
    engagement: PostHogLiveAnalytics["status"];
    heatmaps: PostHogLiveAnalytics["status"];
    geography: PostHogLiveAnalytics["status"];
  };
  geographySource: "live" | "fresh_cache" | "stale_cache" | null;
  /** Compatibility alias for websitePageviews; never a session count. */
  websiteVisits: number;
  websitePageviews: number;
  uniqueVisitors: number;
  attributedAccounts: number;
  channels: Array<{ channel: string; source: string; visitors: number; visits: number; pageviews: number; accounts: number }>;
  countries: Array<{ country: string; websiteVisitors: number; activeAccounts: number }>;
  cities: Array<{ city: string; country: string; websiteVisitors: number; activeAccounts: number }>;
  pages: Array<{ route: string; views: number; uniqueVisitors: number; averageDurationMs: number; averageScrollPercent: number }>;
  heatmaps: Array<{ route: string; totalClicks: number; uniqueVisitors: number; cells: Array<{ x: number; y: number; count: number }> }>;
  errorCode: PostHogLiveAnalytics["errorCode"];
};

const emptyResult = (
  status: PostHogLiveAnalytics["status"],
  errorCode: PostHogLiveAnalytics["errorCode"]
): PostHogLiveAnalytics => {
  const betaStartedAt = getAnalyticsBetaStartedAt();
  return {
    status,
    generatedAt: new Date().toISOString(),
    rangeStartedAt: betaStartedAt.toISOString(),
    rangeDays: Math.max(1, Math.ceil((Date.now() - betaStartedAt.getTime()) / 86_400_000)),
    isCached: false,
    totalEvents: 0,
    observedEventTypes: 0,
    instrumentedEventTypes: ANALYTICS_EVENT_NAMES.length,
    observedInstrumentedEvents: 0,
    topEvents: [],
    missingInstrumentedEvents: [...ANALYTICS_EVENT_NAMES],
    errorCode,
  };
};

export const getQueryConfig = () => {
  const personalApiKey = process.env.POSTHOG_PERSONAL_API_KEY?.trim() ?? "";
  const projectId = process.env.POSTHOG_PROJECT_ID?.trim() ?? "";
  const appUrl = process.env.POSTHOG_APP_URL?.trim().replace(/\/$/, "") || "https://us.posthog.com";

  if (!personalApiKey || !projectId) {
    return null;
  }

  try {
    const parsedUrl = new URL(appUrl);
    if (parsedUrl.protocol !== "https:" && !(parsedUrl.protocol === "http:" && parsedUrl.hostname === "localhost")) {
      return null;
    }

    return {
      personalApiKey,
      projectId,
      appUrl: parsedUrl.toString().replace(/\/$/, ""),
    };
  } catch {
    return null;
  }
};

const emptyGrowthResult = (
  status: PostHogGrowthAnalytics["status"],
  errorCode: PostHogGrowthAnalytics["errorCode"],
): PostHogGrowthAnalytics => ({
  status,
  generatedAt: new Date().toISOString(),
  trackingStartedAt: getBehaviorAnalyticsStartedAt().toISOString(),
  isCached: false,
  sections: { acquisition: status, engagement: status, heatmaps: status, geography: status },
  geographySource: null,
  websiteVisits: 0,
  websitePageviews: 0,
  uniqueVisitors: 0,
  attributedAccounts: 0,
  channels: [],
  countries: [],
  cities: [],
  pages: [],
  heatmaps: [],
  errorCode,
});

const toFiniteNumber = (value: unknown) => {
  const numericValue = typeof value === "number" ? value : Number(value);
  return Number.isFinite(numericValue) ? numericValue : 0;
};

const toIsoDate = (value: unknown) => {
  if (typeof value !== "string" || !value) {
    return null;
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

const parseEventRows = (payload: PostHogQueryResponse): PostHogEventAggregate[] => {
  if (!Array.isArray(payload.columns) || !Array.isArray(payload.results)) {
    return [];
  }

  const columns = payload.columns.filter((column): column is string => typeof column === "string");
  const eventIndex = columns.indexOf("event_name");
  const countIndex = columns.indexOf("event_count");
  const uniqueUsersIndex = columns.indexOf("unique_users");
  const lastSeenIndex = columns.indexOf("last_seen");

  if (eventIndex < 0 || countIndex < 0 || uniqueUsersIndex < 0 || lastSeenIndex < 0) {
    return [];
  }

  return payload.results
    .filter((row): row is unknown[] => Array.isArray(row))
    .map((row) => ({
      name: typeof row[eventIndex] === "string" ? row[eventIndex] : "",
      count: toFiniteNumber(row[countIndex]),
      uniqueUsers: toFiniteNumber(row[uniqueUsersIndex]),
      lastSeen: toIsoDate(row[lastSeenIndex]),
    }))
    .filter((row) => row.name && row.count > 0)
    .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name));
};

const errorCodeForResponse = (status: number): PostHogLiveAnalytics["errorCode"] => {
  if (status === 401 || status === 403) {
    return "unauthorized";
  }

  if (status === 429) {
    return "rate_limited";
  }

  return "query_failed";
};

const escapeHogQl = (value: string) => value.replaceAll("'", "''");

type PostHogQueryAttempt =
  | { ok: true; payload: PostHogQueryResponse }
  | { ok: false; errorCode: NonNullable<PostHogLiveAnalytics["errorCode"]> };

type GeographyData = Pick<PostHogGrowthAnalytics, "countries" | "cities">;

const geographyCache = new Map<string, GeographyData & { freshUntil: number; staleUntil: number }>();

export const queryPostHog = async (
  config: NonNullable<ReturnType<typeof getQueryConfig>>,
  query: string,
  name: string,
  environment: string,
  timeoutMs = POSTHOG_QUERY_TIMEOUT_MS,
): Promise<PostHogQueryAttempt> => {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${config.appUrl}/api/projects/${encodeURIComponent(config.projectId)}/query/`, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.personalApiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: { kind: "HogQLQuery", query: await scopeCustomerAnalyticsQuery(query, environment) }, name, refresh: "blocking" }),
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      const errorCode = errorCodeForResponse(response.status) ?? "query_failed";
      console.warn(JSON.stringify({ event: "admin_behavior_analytics_query_failed", environment, query: name, errorCode, durationMs: Date.now() - startedAt }));
      return { ok: false, errorCode };
    }
    return { ok: true, payload: (await response.json()) as PostHogQueryResponse };
  } catch (error) {
    const errorCode = error instanceof Error && error.name === "AbortError" ? "timeout" : "query_failed";
    console.warn(JSON.stringify({ event: "admin_behavior_analytics_query_failed", environment, query: name, errorCode, durationMs: Date.now() - startedAt }));
    return { ok: false, errorCode };
  } finally {
    clearTimeout(timeout);
  }
};

export const rowsAsRecords = (payload: PostHogQueryResponse) => {
  const columns = Array.isArray(payload.columns) ? payload.columns.filter((value): value is string => typeof value === "string") : [];
  const results = Array.isArray(payload.results) ? payload.results.filter((row): row is unknown[] => Array.isArray(row)) : [];
  return results.map((row) => Object.fromEntries(columns.map((column, index) => [column, row[index]])));
};

const parseGeography = (websiteLocationPayload: PostHogQueryResponse, activeLocationPayload: PostHogQueryResponse): GeographyData => {
  const websiteLocations = rowsAsRecords(websiteLocationPayload);
  const activeRows = rowsAsRecords(activeLocationPayload);
  const activeLocations = new Map(activeRows.map((row) => [
    `${String(row.level)}\u0000${String(row.country)}\u0000${String(row.city)}`,
    toFiniteNumber(row.people),
  ]));
  const websiteLocationKeys = new Set(websiteLocations.map((row) => `${String(row.level)}\u0000${String(row.country)}\u0000${String(row.city)}`));
  const countries = websiteLocations.filter((row) => row.level === "country").map((row) => ({
    country: String(row.country || "Unknown"),
    websiteVisitors: toFiniteNumber(row.people),
    activeAccounts: activeLocations.get(`country\u0000${String(row.country)}\u0000`) ?? 0,
  }));
  const cities = websiteLocations.filter((row) => row.level === "city").map((row) => ({
    city: String(row.city || "Unknown"),
    country: String(row.country || "Unknown"),
    websiteVisitors: toFiniteNumber(row.people),
    activeAccounts: activeLocations.get(`city\u0000${String(row.country)}\u0000${String(row.city)}`) ?? 0,
  }));
  for (const row of activeRows) {
    const key = `${String(row.level)}\u0000${String(row.country)}\u0000${String(row.city)}`;
    if (websiteLocationKeys.has(key)) continue;
    if (row.level === "country") countries.push({ country: String(row.country || "Unknown"), websiteVisitors: 0, activeAccounts: toFiniteNumber(row.people) });
    if (row.level === "city") cities.push({ city: String(row.city || "Unknown"), country: String(row.country || "Unknown"), websiteVisitors: 0, activeAccounts: toFiniteNumber(row.people) });
  }
  countries.sort((left, right) => right.websiteVisitors - left.websiteVisitors || right.activeAccounts - left.activeAccounts);
  cities.sort((left, right) => right.websiteVisitors - left.websiteVisitors || right.activeAccounts - left.activeAccounts);
  return { countries: countries.slice(0, 20), cities: cities.slice(0, 30) };
};

export async function getPostHogGrowthAnalytics(
  environment = getAnalyticsEnvironment(),
): Promise<PostHogGrowthAnalytics> {
  const config = getQueryConfig();
  if (!config) return emptyGrowthResult("not_configured", "missing_credentials");

  const startedAt = escapeHogQl(getBehaviorAnalyticsStartedAt().toISOString());
  const scopedEnvironment = escapeHogQl(environment);
  const activeStartedAt = escapeHogQl(new Date(Math.max(getBehaviorAnalyticsStartedAt().getTime(), Date.now() - 30 * 86_400_000)).toISOString());
  const environmentCondition = `toString(properties.analytics_environment) = '${scopedEnvironment}'`;
  const acquisitionQuery = `
    SELECT channel, source, count(*) AS unique_visitors, sum(visits) AS website_visits
    FROM (
      SELECT toString(distinct_id) AS visitor_id,
        argMin(toString(properties.acquisition_channel), timestamp) AS channel,
        argMin(toString(properties.acquisition_source), timestamp) AS source,
        count(*) AS visits
      FROM events
      WHERE event = '$pageview' AND timestamp >= toDateTime('${startedAt}') AND ${environmentCondition}
        AND properties.is_public_website = true
        AND notEmpty(toString(properties.acquisition_channel))
      GROUP BY visitor_id
    )
    GROUP BY channel, source ORDER BY unique_visitors DESC LIMIT 100
  `;
  const conversionQuery = `
    SELECT toString(properties.acquisition_channel) AS channel,
      toString(properties.acquisition_source) AS source,
      count(DISTINCT distinct_id) AS converted_accounts
    FROM events
    WHERE event = 'acquisition_identified' AND timestamp >= toDateTime('${startedAt}') AND ${environmentCondition}
    GROUP BY channel, source
  `;
  const engagementQuery = `
    SELECT coalesce(nullIf(toString(properties.public_resource_path), ''), toString(properties.route)) AS route, count(*) AS views,
      count(DISTINCT distinct_id) AS unique_visitors,
      avg(toFloat(properties.duration_ms)) AS average_duration_ms,
      avg(toFloat(properties.max_scroll_percent)) AS average_scroll_percent
    FROM events
    WHERE event = 'page_engagement' AND timestamp >= toDateTime('${startedAt}') AND ${environmentCondition}
    GROUP BY route ORDER BY views DESC LIMIT 30
  `;
  const heatmapQuery = `
    SELECT coalesce(nullIf(toString(properties.public_resource_path), ''), toString(properties.route)) AS route,
      floor(toFloat(properties.x_percent) / 20) AS x_bucket,
      floor(toFloat(properties.y_percent) / 20) AS y_bucket,
      count(*) AS clicks, count(DISTINCT distinct_id) AS unique_visitors
    FROM events
    WHERE event = 'ui_interaction' AND timestamp >= toDateTime('${startedAt}') AND ${environmentCondition}
    GROUP BY route, x_bucket, y_bucket ORDER BY clicks DESC LIMIT 500
  `;
  const heatmapTotalsQuery = `
    SELECT coalesce(nullIf(toString(properties.public_resource_path), ''), toString(properties.route)) AS route,
      count(*) AS clicks, count(DISTINCT distinct_id) AS unique_visitors
    FROM events
    WHERE event = 'ui_interaction' AND timestamp >= toDateTime('${startedAt}') AND ${environmentCondition}
    GROUP BY route ORDER BY clicks DESC LIMIT 30
  `;
  const websiteLocationQuery = `
    SELECT 'country' AS level, toString(properties.$geoip_country_name) AS country, '' AS city,
      count(DISTINCT distinct_id) AS people
    FROM events
    WHERE event = '$pageview' AND timestamp >= toDateTime('${startedAt}') AND ${environmentCondition}
      AND properties.is_public_website = true AND notEmpty(toString(properties.$geoip_country_name))
    GROUP BY country
    UNION ALL
    SELECT 'city' AS level, toString(properties.$geoip_country_name) AS country,
      toString(properties.$geoip_city_name) AS city, count(DISTINCT distinct_id) AS people
    FROM events
    WHERE event = '$pageview' AND timestamp >= toDateTime('${startedAt}') AND ${environmentCondition}
      AND properties.is_public_website = true AND notEmpty(toString(properties.$geoip_city_name))
    GROUP BY country, city
  `;
  const activeAccountLocationQuery = `
    SELECT 'country' AS level, toString(properties.$geoip_country_name) AS country, '' AS city,
      count(DISTINCT distinct_id) AS people
    FROM events
    WHERE event = 'page_engagement' AND timestamp >= toDateTime('${activeStartedAt}') AND ${environmentCondition}
      AND toString(distinct_id) LIKE '${scopedEnvironment}:%' AND notEmpty(toString(properties.$geoip_country_name))
    GROUP BY country
    UNION ALL
    SELECT 'city' AS level, toString(properties.$geoip_country_name) AS country,
      toString(properties.$geoip_city_name) AS city, count(DISTINCT distinct_id) AS people
    FROM events
    WHERE event = 'page_engagement' AND timestamp >= toDateTime('${activeStartedAt}') AND ${environmentCondition}
      AND toString(distinct_id) LIKE '${scopedEnvironment}:%' AND notEmpty(toString(properties.$geoip_city_name))
    GROUP BY country, city
  `;

  const now = Date.now();
  const cachedGeography = geographyCache.get(environment);
  const useFreshGeography = Boolean(cachedGeography && cachedGeography.freshUntil > now);
  const [acquisitionAttempt, conversionAttempt, engagementAttempt, heatmapAttempt, heatmapTotalsAttempt, websiteLocationAttempt, activeLocationAttempt] = await Promise.all([
    queryPostHog(config, acquisitionQuery, `clover_admin_acquisition_${environment}`, environment),
    queryPostHog(config, conversionQuery, `clover_admin_conversion_${environment}`, environment),
    queryPostHog(config, engagementQuery, `clover_admin_engagement_${environment}`, environment),
    queryPostHog(config, heatmapQuery, `clover_admin_heatmap_${environment}`, environment),
    queryPostHog(config, heatmapTotalsQuery, `clover_admin_heatmap_totals_${environment}`, environment),
    useFreshGeography
      ? Promise.resolve(null)
      : queryPostHog(config, websiteLocationQuery, `clover_admin_website_locations_${environment}`, environment, POSTHOG_GEOGRAPHY_QUERY_TIMEOUT_MS),
    useFreshGeography
      ? Promise.resolve(null)
      : queryPostHog(config, activeAccountLocationQuery, `clover_admin_active_account_locations_${environment}`, environment, POSTHOG_GEOGRAPHY_QUERY_TIMEOUT_MS),
  ]);

  const acquisitionReady = acquisitionAttempt.ok && conversionAttempt.ok;
  const conversions = acquisitionReady
    ? new Map(rowsAsRecords(conversionAttempt.payload).map((row) => [`${String(row.channel)}\u0000${String(row.source)}`, toFiniteNumber(row.converted_accounts)]))
    : new Map<string, number>();
  const channels = acquisitionReady
    ? rowsAsRecords(acquisitionAttempt.payload).map((row) => ({
        channel: String(row.channel || "Unknown"),
        source: String(row.source || "Unknown"),
        visitors: toFiniteNumber(row.unique_visitors),
        visits: toFiniteNumber(row.website_visits),
        pageviews: toFiniteNumber(row.website_visits),
        accounts: conversions.get(`${String(row.channel)}\u0000${String(row.source)}`) ?? 0,
      }))
    : [];
  const pages = engagementAttempt.ok
    ? rowsAsRecords(engagementAttempt.payload).map((row) => ({
        route: String(row.route || "/"),
        views: toFiniteNumber(row.views),
        uniqueVisitors: toFiniteNumber(row.unique_visitors),
        averageDurationMs: Math.round(toFiniteNumber(row.average_duration_ms)),
        averageScrollPercent: Math.round(toFiniteNumber(row.average_scroll_percent)),
      }))
    : [];
  const heatmapGroups = new Map<string, { totalClicks: number; uniqueVisitors: number; cells: Array<{ x: number; y: number; count: number }> }>();
  const heatmapReady = heatmapAttempt.ok && heatmapTotalsAttempt.ok;
  const heatmapTotals = heatmapTotalsAttempt.ok ? new Map(rowsAsRecords(heatmapTotalsAttempt.payload).map(row => [String(row.route || "/"), { totalClicks: toFiniteNumber(row.clicks), uniqueVisitors: toFiniteNumber(row.unique_visitors) }])) : new Map<string, { totalClicks: number; uniqueVisitors: number }>();
  if (heatmapReady && heatmapAttempt.ok) {
    for (const row of rowsAsRecords(heatmapAttempt.payload)) {
      const route = String(row.route || "/");
      const totals = heatmapTotals.get(route);
      if (!totals) continue;
      const current = heatmapGroups.get(route) ?? { ...totals, cells: [] };
      const count = toFiniteNumber(row.clicks);
      current.cells.push({ x: Math.min(4, toFiniteNumber(row.x_bucket)), y: Math.min(4, toFiniteNumber(row.y_bucket)), count });
      heatmapGroups.set(route, current);
    }
  }
  const heatmaps = Array.from(heatmapGroups, ([route, values]) => ({ route, ...values }))
    .sort((left, right) => right.totalClicks - left.totalClicks)
    .slice(0, 6);

  let geography: GeographyData = { countries: [], cities: [] };
  let geographySource: PostHogGrowthAnalytics["geographySource"] = null;
  if (useFreshGeography && cachedGeography) {
    geography = cachedGeography;
    geographySource = "fresh_cache";
  } else if (websiteLocationAttempt?.ok && activeLocationAttempt?.ok) {
    geography = parseGeography(websiteLocationAttempt.payload, activeLocationAttempt.payload);
    geographyCache.set(environment, {
      ...geography,
      freshUntil: now + POSTHOG_GEOGRAPHY_CACHE_MS,
      staleUntil: now + POSTHOG_GEOGRAPHY_STALE_MS,
    });
    geographySource = "live";
  } else if (cachedGeography && cachedGeography.staleUntil > now) {
    geography = cachedGeography;
    geographySource = "stale_cache";
  }

  const sections: PostHogGrowthAnalytics["sections"] = {
    acquisition: acquisitionReady ? "ready" : "unavailable",
    engagement: engagementAttempt.ok ? "ready" : "unavailable",
    heatmaps: heatmapReady ? "ready" : "unavailable",
    geography: geographySource ? "ready" : "unavailable",
  };
  const attempts = [acquisitionAttempt, conversionAttempt, engagementAttempt, heatmapAttempt, heatmapTotalsAttempt, websiteLocationAttempt, activeLocationAttempt]
    .filter((attempt): attempt is PostHogQueryAttempt => attempt !== null);
  const firstFailure = attempts.find((attempt) => !attempt.ok);
  const readyCount = Object.values(sections).filter((status) => status === "ready").length;
  const successfulPayloads = attempts.filter((attempt): attempt is Extract<PostHogQueryAttempt, { ok: true }> => attempt.ok).map((attempt) => attempt.payload);

  return {
    status: readyCount ? "ready" : "unavailable",
    generatedAt: new Date().toISOString(),
    trackingStartedAt: getBehaviorAnalyticsStartedAt().toISOString(),
    isCached: successfulPayloads.every((payload) => payload.is_cached === true) && geographySource !== "live",
    sections,
    geographySource,
    websiteVisits: channels.reduce((sum, item) => sum + item.pageviews, 0),
    websitePageviews: channels.reduce((sum, item) => sum + item.pageviews, 0),
    uniqueVisitors: channels.reduce((sum, item) => sum + item.visitors, 0),
    attributedAccounts: channels.reduce((sum, item) => sum + item.accounts, 0),
    channels,
    countries: geography.countries,
    cities: geography.cities,
    pages,
    heatmaps,
    errorCode: firstFailure && !firstFailure.ok ? firstFailure.errorCode : null,
  };
}

export async function getPostHogFeatureFunnels(
  environment = getAnalyticsEnvironment(),
  range?: PostHogFeatureFunnelRange,
): Promise<PostHogFeatureFunnelResult> {
  const config = getQueryConfig();
  if (!config) {
    return { status: "not_configured", counts: {}, isCached: false, errorCode: "missing_credentials" };
  }

  const measurableSteps = FEATURE_FUNNEL_DEFINITIONS.flatMap((feature) =>
    feature.steps
      .filter((step) => step.criteria?.length)
      .map((step) => ({ alias: `${feature.key}__${step.key}`, criteria: step.criteria ?? [] }))
  );
  const betaStartedAt = getAnalyticsBetaStartedAt();
  const from = range?.from ?? betaStartedAt;
  const to = range?.to ?? new Date();
  const rangeStart = from.toISOString();
  const rangeEnd = to.toISOString();
  const observationAt = new Date();
  const observationCutoff = new Date(Math.min(+observationAt, +to + FEATURE_FUNNEL_WINDOW_DAYS * 86400000)).toISOString();
  const query = buildFeatureFunnelQuery(FEATURE_FUNNEL_DEFINITIONS, environment, from, to, observationAt);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), POSTHOG_QUERY_TIMEOUT_MS);

  try {
    const response = await fetch(`${config.appUrl}/api/projects/${encodeURIComponent(config.projectId)}/query/`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.personalApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query: { kind: "HogQLQuery", query: await scopeCustomerAnalyticsQuery(query, environment) },
        name: `clover_admin_feature_funnels_${environment}_${ANALYTICS_BETA_EPOCH}_${rangeStart.slice(0, 10)}_${rangeEnd.slice(0, 10)}`,
        refresh: "blocking",
      }),
      cache: "no-store",
      signal: controller.signal,
    });

    if (!response.ok) {
      return { status: "unavailable", counts: {}, isCached: false, errorCode: errorCodeForResponse(response.status) };
    }

    const payload = (await response.json()) as PostHogQueryResponse;
    const expected = measurableSteps.map(({ alias }) => alias);
    const columns = payload.columns;
    const resultRows = payload.results;
    if (!Array.isArray(columns) || columns.length !== expected.length ||
        columns.some(column => typeof column !== "string") || new Set(columns).size !== columns.length ||
        expected.some(alias => !columns.includes(alias)) || !Array.isArray(resultRows) || resultRows.length !== 1 ||
        !Array.isArray(resultRows[0]) || resultRows[0].length !== columns.length) {
      return { status: "unavailable", counts: {}, isCached: false, errorCode: "query_failed" };
    }
    const row = resultRows[0];
    if (row.some(value => !(typeof value === "number" || typeof value === "string" && /^\d+$/.test(value)) ||
        !Number.isSafeInteger(Number(value)) || Number(value) < 0)) {
      return { status: "unavailable", counts: {}, isCached: false, errorCode: "query_failed" };
    }
    const counts = Object.fromEntries(expected.map(alias => [alias, Number(row[columns.indexOf(alias)])]));
    return { status: "ready", counts, isCached: payload.is_cached === true, errorCode: null, conversionWindowDays: FEATURE_FUNNEL_WINDOW_DAYS, identity: "posthog_person", observationCutoff };
  } catch (error) {
    return {
      status: "unavailable",
      counts: {},
      isCached: false,
      errorCode: error instanceof Error && error.name === "AbortError" ? "timeout" : "query_failed",
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function getPostHogLiveAnalytics(
  environment = getAnalyticsEnvironment()
): Promise<PostHogLiveAnalytics> {
  const config = getQueryConfig();
  if (!config) {
    return emptyResult("not_configured", "missing_credentials");
  }

  const betaStartedAt = getAnalyticsBetaStartedAt();
  const escapedBetaStartedAt = betaStartedAt.toISOString().replaceAll("'", "''");
  const distinctIdPrefix = `${environment.replaceAll("'", "''")}:%`;
  const query = `
    SELECT
      event AS event_name,
      count(*) AS event_count,
      count(DISTINCT distinct_id) AS unique_users,
      max(timestamp) AS last_seen
    FROM events
    WHERE timestamp >= toDateTime('${escapedBetaStartedAt}')
      AND event NOT LIKE '$%'
      AND toString(distinct_id) LIKE '${distinctIdPrefix}'
    GROUP BY event
    ORDER BY event_count DESC
    LIMIT ${POSTHOG_QUERY_EVENT_LIMIT}
  `;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), POSTHOG_QUERY_TIMEOUT_MS);

  try {
    const response = await fetch(`${config.appUrl}/api/projects/${encodeURIComponent(config.projectId)}/query/`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.personalApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query: {
          kind: "HogQLQuery",
          query: await scopeCustomerAnalyticsQuery(query, environment),
        },
        name: `clover_admin_event_coverage_${environment}_${ANALYTICS_BETA_EPOCH}`,
        refresh: "blocking",
      }),
      cache: "no-store",
      signal: controller.signal,
    });

    if (!response.ok) {
      return emptyResult("unavailable", errorCodeForResponse(response.status));
    }

    const payload = (await response.json()) as PostHogQueryResponse;
    const topEvents = parseEventRows(payload);
    const observedNames = new Set(topEvents.map((event) => event.name));
    const observedInstrumentedEvents = ANALYTICS_EVENT_NAMES.filter((event) => observedNames.has(event)).length;

    return {
      status: "ready",
      generatedAt: new Date().toISOString(),
      rangeStartedAt: betaStartedAt.toISOString(),
      rangeDays: Math.max(1, Math.ceil((Date.now() - betaStartedAt.getTime()) / 86_400_000)),
      isCached: payload.is_cached === true,
      totalEvents: topEvents.reduce((total, event) => total + event.count, 0),
      observedEventTypes: topEvents.length,
      instrumentedEventTypes: ANALYTICS_EVENT_NAMES.length,
      observedInstrumentedEvents,
      topEvents: topEvents.slice(0, 12),
      missingInstrumentedEvents: ANALYTICS_EVENT_NAMES.filter((event) => !observedNames.has(event)),
      errorCode: null,
    };
  } catch (error) {
    return emptyResult("unavailable", error instanceof Error && error.name === "AbortError" ? "timeout" : "query_failed");
  } finally {
    clearTimeout(timeout);
  }
}

export type PlanBillingAnalytics = {
  status: "ready" | "not_configured" | "unavailable";
  /** Independent event counts; uniqueAccounts includes identified environment-prefixed accounts only. Not correlated conversions. */
  stages: { event: string; count: number; uniqueAccounts: number }[];
  rows: { event: string; plan: string; provider: string; platform: string; count: number }[];
};
export async function getPlanBillingAnalytics(): Promise<PlanBillingAnalytics> {
  const config = getQueryConfig();
  if (!config) return { status: "not_configured", rows: [], stages: [] };
  const environment = getAnalyticsEnvironment();
  const query = `SELECT event,
    multiIf(properties.plan_schema_version = 3, coalesce(properties.target_plan, properties.selected_plan, properties.plan_tier, 'unknown'),
      properties.plan_tier = 'premium', 'pro', properties.plan_tier = 'pro', 'plus', properties.plan_tier = 'free', 'free', 'unknown') AS plan,
    coalesce(properties.billing_provider, 'unknown') AS provider,
    coalesce(properties.platform, 'unknown') AS platform, count() AS count
    FROM events WHERE timestamp >= now() - INTERVAL 30 DAY
      AND properties.analytics_environment = '${escapeHogQl(environment)}'
      AND (event NOT IN ('billing_renewed','billing_renewal_attempted','billing_payment_failed','billing_payment_recovered')
        OR (properties.renewal_schema_version = 1 AND properties.event_source = 'server'))
      AND event IN ('billing_started','billing_success','billing_renewal_attempted','billing_payment_failed','billing_payment_recovered','billing_renewed','billing_cancelled','billing_expired','billing_refunded','billing_restored','plan_changed','plan_grant_changed','plan_override_changed','plan_viewed','plan_selected','checkout_prepare_started','checkout_prepare_finished','checkout_started','checkout_outcome','billing_payment_verified','billing_access_verified')
    GROUP BY event, plan, provider, platform ORDER BY count DESC`;
  const stagesQuery = `SELECT event, count() AS count, count(DISTINCT multiIf(toString(distinct_id) LIKE '${escapeHogQl(environment)}:%', toString(person_id), NULL)) AS unique_accounts
    FROM events WHERE timestamp >= now() - INTERVAL 30 DAY
      AND properties.analytics_environment = '${escapeHogQl(environment)}'
      AND event IN ('plan_viewed','plan_selected','checkout_prepare_started','checkout_prepare_finished','checkout_started','checkout_outcome','billing_payment_verified','billing_access_verified')
    GROUP BY event ORDER BY event`;
  const [response, stageResponse] = await Promise.all([
    queryPostHog(config, query, `clover_plan_billing_${environment}`, environment),
    queryPostHog(config, stagesQuery, `clover_plan_billing_stages_${environment}`, environment),
  ]);
  if (!response.ok || !stageResponse.ok) return { status: "unavailable", rows: [], stages: [] };
  return { status: "ready", stages: rowsAsRecords(stageResponse.payload).map(row => ({ event: String(row.event), count: toFiniteNumber(row.count), uniqueAccounts: toFiniteNumber(row.unique_accounts) })), rows: rowsAsRecords(response.payload).map(row => ({ event: String(row.event), plan: String(row.plan), provider: String(row.provider), platform: String(row.platform), count: toFiniteNumber(row.count) })) };
}
