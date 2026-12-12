import type { RetentionAnalytics } from "@/lib/retention-analytics";
import Link from "next/link";

export type AdminCommandCenterSnapshot = {
  valueRetention: RetentionAnalytics;
  adoptionBase: number;
  adoptionRange: {
    from: string;
    to: string;
    isFiltered: boolean;
  };
  metrics: Array<{
    label: string;
    value: string;
    note?: string | null;
    href?: string | null;
  }>;
  funnels: Array<{
    name: string;
    steps: Array<{
      label: string;
      count: number;
    }>;
  }>;
  /** Legacy database data-entry counts; valueRetention is the measured activity/cohort source. */
  retention: {
    active30d: number;
    active7d: number;
    returning7d: number;
  };
  activity: Array<{
    label: string;
    signups: number;
    imports: number;
  }>;
  adoption: Array<{
    key: string;
    label: string;
    description: string;
    status: "live" | "fallback";
    steps: Array<{
      label: string;
      count: number | null;
      source: "PostHog" | "Database" | "Unavailable";
    }>;
  }>;
  attention: Array<{
    label: string;
    value: number;
    status: "good" | "warning" | "danger";
    href: string;
  }>;
};

type Props = {
  snapshot: AdminCommandCenterSnapshot;
};

export function AdminCommandCenter({ snapshot }: Props) {
  const maxActivity = Math.max(
    1,
    ...snapshot.activity.flatMap((item) => [item.signups, item.imports]),
  );
  const totalSignups = snapshot.activity.reduce((total, item) => total + item.signups, 0);
  const totalImports = snapshot.activity.reduce((total, item) => total + item.imports, 0);
  const valueRetention = snapshot.valueRetention;
  const day7 = valueRetention.days.find(row => row.day === 7);
  const retentionRate = valueRetention.status === "ready" && day7?.rate !== null && day7?.rate !== undefined ? `${Math.round(day7.rate * 100)}%` : "—";
  const adoptionFrom = snapshot.adoptionRange.from.slice(0, 10);
  const adoptionTo = snapshot.adoptionRange.to.slice(0, 10);

  return (
    <section className="admin-command-center">
      <div className="admin-kpi-grid" aria-label="Key metrics">
        {snapshot.metrics.map((metric) => (
          <Link
            className="admin-kpi"
            href={metric.href ?? "/admin/analytics"}
            key={metric.label}
          >
            <span>{metric.label}</span>
            <strong>{metric.value}</strong>
            {metric.note ? <small>{metric.note}</small> : null}
          </Link>
        ))}
      </div>

      <div className="admin-dashboard-grid">
        <section
          className="admin-compact-panel admin-compact-panel--wide"
          aria-labelledby="admin-activity-title"
        >
          <div className="admin-compact-panel__head">
            <h2 id="admin-activity-title">Eight-week activity</h2>
            <div className="admin-chart-legend">
              <span>
                <i className="is-signup" />
                Signups
              </span>
              <span>
                <i className="is-import" />
                Imports
              </span>
            </div>
          </div>
          <div
            className="admin-activity-chart"
            role="img"
            aria-label="Weekly signups and imports"
          >
            {snapshot.activity.map((item) => (
              <div className="admin-activity-chart__week" key={item.label}>
                <div className="admin-activity-chart__bars">
                  <span
                    className="is-signup"
                    style={{
                      height: `${Math.max(3, (item.signups / maxActivity) * 100)}%`,
                    }}
                    tabIndex={0}
                    data-tooltip={`${item.signups.toLocaleString()} signups · ${totalSignups ? Math.round((item.signups / totalSignups) * 100) : 0}% of 8-week signups`}
                    aria-label={`${item.label}: ${item.signups} signups, ${totalSignups ? Math.round((item.signups / totalSignups) * 100) : 0} percent of eight-week signups`}
                  />
                  <span
                    className="is-import"
                    style={{
                      height: `${Math.max(3, (item.imports / maxActivity) * 100)}%`,
                    }}
                    tabIndex={0}
                    data-tooltip={`${item.imports.toLocaleString()} imports · ${totalImports ? Math.round((item.imports / totalImports) * 100) : 0}% of 8-week imports`}
                    aria-label={`${item.label}: ${item.imports} imports, ${totalImports ? Math.round((item.imports / totalImports) * 100) : 0} percent of eight-week imports`}
                  />
                </div>
                <small>{item.label}</small>
              </div>
            ))}
          </div>
        </section>

        <section
          className="admin-compact-panel"
          aria-labelledby="admin-retention-title"
        >
          <div className="admin-compact-panel__head">
            <h2 id="admin-retention-title">Recorded value activity</h2>
            <strong className="admin-rate">{retentionRate} D7</strong>
          </div>
          <div className="admin-retention-diagram">
            <div>
              <strong>{valueRetention.status === "ready" ? valueRetention.active30d?.toLocaleString() : "—"}</strong>
              <span>Active 30d</span>
            </div>
            <i aria-hidden="true" />
            <div>
              <strong>{valueRetention.status === "ready" ? valueRetention.active7d?.toLocaleString() : "—"}</strong>
              <span>Active 7d</span>
            </div>
            <i aria-hidden="true" />
            <div>
              <strong>{valueRetention.status === "ready" ? valueRetention.returning7d?.toLocaleString() : "—"}</strong>
              <span>Active last 7d and prior 23d</span>
            </div>
          </div>
        </section>
      </div>

      <section
        className="admin-compact-panel"
        aria-labelledby="admin-funnels-title"
      >
        <div className="admin-compact-panel__head">
          <h2 id="admin-funnels-title">Database adoption</h2>
          <Link href="/admin/analytics">Details</Link>
        </div>
        <div className="admin-funnel-grid">
          {snapshot.funnels.map((funnel) => {
            const firstCount = funnel.steps[0]?.count ?? 0;
            const lastCount = funnel.steps.at(-1)?.count ?? 0;
            const conversion = firstCount
              ? Math.min(100, Math.round((lastCount / firstCount) * 100))
              : 0;
            return (
              <article className="admin-compact-funnel" key={funnel.name}>
                <div className="admin-compact-funnel__title">
                  <strong>{funnel.name}</strong>
                  <span>
                    Current state
                  </span>
                </div>
                {funnel.steps.map((step) => (
                  <div className="admin-compact-funnel__step" key={step.label}>
                    <span>{step.label}</span>
                    <div>
                      <i
                        style={{
                          width: `${firstCount ? Math.min(100, Math.max(2, (step.count / firstCount) * 100)) : 0}%`,
                        }}
                      />
                    </div>
                    <strong>{step.count.toLocaleString()}</strong>
                  </div>
                ))}
              </article>
            );
          })}
        </div>
      </section>

      <div className="admin-dashboard-grid">
        <section
          className="admin-compact-panel admin-compact-panel--wide"
          aria-labelledby="admin-adoption-title"
        >
          <div className="admin-compact-panel__head">
            <div>
              <h2 id="admin-adoption-title">Feature adoption</h2>
              <span>Identified customers · ordered event steps within 7 days; recent entrants may have incomplete observation; database adoption shown separately</span>
            </div>
            <form className="admin-adoption-range" action="/admin" method="get">
              <label>
                <span>From</span>
                <input name="adoptionFrom" type="date" defaultValue={adoptionFrom} max={adoptionTo} />
              </label>
              <label>
                <span>To</span>
                <input name="adoptionTo" type="date" defaultValue={adoptionTo} min={adoptionFrom} />
              </label>
              <button type="submit">Apply</button>
              {snapshot.adoptionRange.isFiltered ? <Link href="/admin">Reset</Link> : null}
            </form>
          </div>
          <div className="admin-feature-funnels">
            {snapshot.adoption.map((feature) => {
              const posthogSteps = feature.steps.filter((step) => step.source === "PostHog");
              const databaseSteps = feature.steps.filter((step) => step.source === "Database");
              const firstTracked = posthogSteps[0];
              const fallbackCount = Math.max(0, ...databaseSteps.map((step) => step.count ?? 0));
              const displayedSteps = posthogSteps.length
                ? posthogSteps
                : [];
              const baseline = firstTracked?.count ?? snapshot.adoptionBase;
              const chartWidth = 420;
              const chartHeight = 82;
              const points = displayedSteps.map((step, index) => {
                const rate = baseline ? Math.min(100, Math.round(((step.count ?? 0) / baseline) * 100)) : 0;
                return {
                  ...step,
                  rate,
                  x: displayedSteps.length === 1 ? chartWidth / 2 : (index / (displayedSteps.length - 1)) * chartWidth,
                  y: 8 + ((100 - rate) / 100) * (chartHeight - 22),
                };
              });
              const pointString = points.map((point) => `${point.x},${point.y}`).join(" ");
              return (
                <article className="admin-feature-line" key={feature.key}>
                  <div className="admin-feature-line__head">
                    <strong>{feature.label}</strong>
                    <span>{firstTracked ? `${firstTracked.count?.toLocaleString()} entrants` : databaseSteps.length ? `${fallbackCount.toLocaleString()} adopters (database)` : "Unavailable"}</span>
                  </div>
                  {points.length ? (
                    <>
                      <svg className="admin-feature-line__chart" viewBox={`0 0 ${chartWidth} ${chartHeight}`} role="img" aria-label={`${feature.label} funnel`}>
                        <line x1="0" x2={chartWidth} y1="8" y2="8" className="admin-feature-line__guide" />
                        <polyline points={pointString} className="admin-feature-line__path" />
                        {points.map((point) => (
                          <g key={`${feature.key}-${point.label}`}>
                            <circle cx={point.x} cy={point.y} r="4" className="admin-feature-line__point" />
                            <title>{`${point.label}: ${point.count?.toLocaleString()} users · ${point.rate}% of viewers`}</title>
                          </g>
                        ))}
                      </svg>
                      <div className="admin-feature-line__steps" style={{ gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))` }}>
                        {points.map((point, index) => (
                          <span key={`${feature.key}-${point.label}-step`}>
                            <strong>{index + 1}. {point.label}</strong>
                            <small>{point.rate}%</small>
                          </span>
                        ))}
                      </div>
                    </>
                  ) : <p className="admin-feature-line__empty">Tracked steps unavailable. Database counts, when available, describe current adoption rather than an ordered funnel.</p>}
                </article>
              );
            })}
          </div>
        </section>

        <section
          className="admin-compact-panel"
          aria-labelledby="admin-attention-title"
        >
          <div className="admin-compact-panel__head">
            <h2 id="admin-attention-title">Needs attention</h2>
            <Link href="/admin/operations">Open</Link>
          </div>
          <div className="admin-attention-table">
            {snapshot.attention.map((item) => (
              <Link href={item.href} key={item.label}>
                <i className={`is-${item.status}`} />
                <span>{item.label}</span>
                <strong>{item.value.toLocaleString()}</strong>
              </Link>
            ))}
          </div>
        </section>
      </div>
    </section>
  );
}
