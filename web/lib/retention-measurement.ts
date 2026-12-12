/** Recorded value activity, not a claim that a screen was read or data was correct. */
export const RETENTION_DAYS = [1, 7, 30] as const;
export const VALUE_ACTION_EVENTS = [
  "manual_transaction_created", "transaction_confirmation_completed", "import_confirmed",
  "review_item_accepted", "review_item_edited", "transaction_confirmed_without_edit",
  "transaction_edited_before_confirmation", "recurring_item_confirmed", "recurring_occurrence_updated",
  "adviser_action_completed", "insight_action_taken", "split_bill_completed", "split_bill_settled",
  "circle_contribution_recorded", "circle_transaction_shared", "goal_target_saved", "goal_progress_updated",
] as const;

export type RetentionAccount = { id: string; clerkUserId: string; createdAt: Date };
export type RetentionActivity = { account_key: string; active_7d: number; active_30d: number; prior_30d: number; d1: number; d7: number; d30: number };
export type RetentionDay = { day: 1 | 7 | 30; eligible: number; returned: number; rate: number | null };
export const sqlLiteral = (value: string) => `'${value.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;

export function valueActivityPredicate() {
  return `(event IN (${VALUE_ACTION_EVENTS.map(sqlLiteral).join(",")}) OR
    (event = 'product_value_viewed' AND toString(properties.feature) = 'reports' AND toString(properties.contract_version) = '1'))`;
}

/** Identified aliases collapse to one Clover account; never merge accounts by email. */
export function buildRetentionQuery(accounts: RetentionAccount[], environment: string, now: Date, cohortStart: Date) {
  if (!accounts.length) throw new Error("Retention query needs accounts");
  const rows = accounts.flatMap(account => [...new Set([account.clerkUserId, account.id])].map(alias =>
    `SELECT ${sqlLiteral(`${environment}:${alias}`)} AS alias, ${sqlLiteral(account.id)} AS account_key, parseDateTimeBestEffort(${sqlLiteral(account.createdAt.toISOString())}) AS signup_at`));
  const end = `parseDateTimeBestEffort(${sqlLiteral(now.toISOString())})`;
  const start = `parseDateTimeBestEffort(${sqlLiteral(cohortStart.toISOString())})`;
  return `WITH accounts AS (${rows.join(" UNION ALL ")})
    SELECT a.account_key AS account_key,
      max(timestamp >= ${end} - INTERVAL 7 DAY) AS active_7d,
      max(timestamp >= ${end} - INTERVAL 30 DAY) AS active_30d,
      max(timestamp >= ${end} - INTERVAL 30 DAY AND timestamp < ${end} - INTERVAL 7 DAY) AS prior_30d,
      ${RETENTION_DAYS.map(day => `max(timestamp >= a.signup_at + INTERVAL ${day} DAY AND timestamp < a.signup_at + INTERVAL ${day + 1} DAY) AS d${day}`).join(",\n")}
    FROM events JOIN accounts a ON toString(distinct_id) = a.alias
    WHERE timestamp >= ${start} AND timestamp < ${end} AND timestamp >= a.signup_at
      AND ${valueActivityPredicate()}
    GROUP BY a.account_key LIMIT ${accounts.length + 1}`;
}

export function summarizeRetention(accounts: RetentionAccount[], activity: RetentionActivity[], now: Date, cohortStart: Date) {
  const byId = new Map(activity.map(row => [row.account_key, row]));
  const cohorts = accounts.filter(account => account.createdAt >= cohortStart && account.createdAt <= now);
  const days: RetentionDay[] = RETENTION_DAYS.map(day => {
    // Only a full observation day is eligible, including signups with no events.
    const eligible = cohorts.filter(account => +account.createdAt + (day + 1) * 86_400_000 <= +now);
    const returned = eligible.filter(account => Number(byId.get(account.id)?.[`d${day}` as "d1" | "d7" | "d30"]) > 0).length;
    return { day, eligible: eligible.length, returned, rate: eligible.length ? returned / eligible.length : null };
  });
  const values = [...byId.values()];
  return { days, active7d: values.filter(row => row.active_7d > 0).length,
    active30d: values.filter(row => row.active_30d > 0).length,
    returning7d: values.filter(row => row.active_7d > 0 && row.prior_30d > 0).length };
}

export function summarizeActivation(rows: Array<{ createdAt: Date; transactionAt: Date | null; displayedAt: Date | null }>, now: Date) {
  const eligible = rows.filter(row => +row.createdAt + 86_400_000 <= +now);
  const within = (start: Date, result: Date | null) => result !== null && +result >= +start && +result <= +start + 86_400_000;
  return { eligible: eligible.length, available24h: eligible.filter(row => within(row.createdAt, row.transactionAt)).length,
    displayed24h: eligible.filter(row => within(row.createdAt, row.displayedAt)).length };
}

