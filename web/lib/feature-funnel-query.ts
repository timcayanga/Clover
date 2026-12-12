import type { FeatureFunnelCriterion, FeatureFunnelDefinition } from "./feature-adoption";

export const FEATURE_FUNNEL_WINDOW_DAYS = 7;
const quote = (value: string) => `'${value.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
export function featureCriterionSql(criterion: FeatureFunnelCriterion, alias = "e") {
  const event = [`${alias}.event = ${quote(criterion.event)}`, ...Object.entries(criterion.properties ?? {}).map(([key, value]) => {
    if (!["feature", "contract_version"].includes(key)) throw new Error("Unsupported funnel property");
    return `toString(${alias}.properties.${key}) = ${quote(String(value))}`;
  })].join(" AND ");
  if (!criterion.pathPrefixes?.length) return event;
  const property = criterion.event === "screen_viewed" ? "screen" : "$pathname";
  const path = `toString(${alias}.properties.${property})`;
  // Match route boundaries, so /accounts does not also match /accounts-other.
  const paths = criterion.pathPrefixes.map(prefix => `(${path} = ${quote(prefix)} OR startsWith(${path}, ${quote(prefix + "/")}))`).join(" OR ");
  return `(${event} AND (${paths}))`;
}

/** Ordered account progression. windowFunnel keeps the best valid chain across
 * re-entries; the outer aggregation counts each merged person once per step.
 * Integer milliseconds preserve the exact seven-day boundary without DateTime64.
 * The selected range admits entries; outcomes are observed up to seven days later or now.
 * This is account progression, not same-request or same-document success.
 */
export function buildFeatureFunnelQuery(features: FeatureFunnelDefinition[], environment: string, from: Date, to: Date, observationAt = new Date()) {
  const observationEnd = new Date(Math.min(+observationAt, +to + FEATURE_FUNNEL_WINDOW_DAYS * 86400000));
  const identityStart = new Date(+from - 90 * 86400000);
  const environmentMatch = `(toString(e.properties.analytics_environment) = ${quote(environment)} OR toString(e.distinct_id) LIKE ${quote(environment + ":%")})`;
  const aggregates: string[] = [];
  const counts: string[] = [];
  const eventNames = new Set<string>();
  for (const feature of features) {
    const steps = feature.steps.filter(step => step.criteria?.length);
    if (!steps.length) continue;
    const conditions = steps.map((step, index) => {
      for (const criterion of step.criteria!) eventNames.add(criterion.event);
      const condition = `(${step.criteria!.map(c => featureCriterionSql(c)).join(" OR ")})`;
      return index === 0 ? `(${condition} AND e.timestamp < toDateTime(${quote(to.toISOString())}))` : condition;
    });
    const level = `${feature.key}__level`;
    aggregates.push(`windowFunnel(${FEATURE_FUNNEL_WINDOW_DAYS * 86400000})(accurateCast(toUnixTimestamp64Milli(e.timestamp), 'UInt64'), ${conditions.join(", ")}) AS ${level}`);
    steps.forEach((step, index) => counts.push(`countIf(${level} >= ${index + 1}) AS ${feature.key}__${step.key}`));
  }
  return `WITH environment_accounts AS (
    SELECT DISTINCT person_id AS account_id FROM events
    WHERE timestamp >= toDateTime(${quote(identityStart.toISOString())})
      AND timestamp < toDateTime(${quote(observationEnd.toISOString())})
      AND toString(distinct_id) LIKE ${quote(environment + ":%")}
  ), per_person AS (
    SELECT e.person_id AS account_id, ${aggregates.join(",\n")}
    FROM events e
    WHERE e.timestamp >= toDateTime(${quote(from.toISOString())})
      AND e.timestamp < toDateTime(${quote(observationEnd.toISOString())})
      AND ${environmentMatch}
      AND e.person_id IN (SELECT account_id FROM environment_accounts)
      AND e.event IN (${[...eventNames].map(quote).join(",")})
    GROUP BY e.person_id
  ) SELECT ${counts.join(",\n")} FROM per_person`;
}
