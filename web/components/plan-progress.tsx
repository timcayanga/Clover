import type { ReactNode } from "react";

export function PlanProgress({ label, percent, overLimit, children }: {
  label: string;
  percent: number | null;
  overLimit?: boolean;
  children: ReactNode;
}) {
  const value = percent !== null && Number.isFinite(percent) ? percent : null;
  const filled = Math.max(0, Math.min(value ?? 0, 100));
  const text = value === null ? "—" : `${Math.round(value)}%`;
  return (
    <div className="plan-donut">
      <div className="plan-donut__ring" role="img" aria-label={`${label} · ${value === null ? "No target" : text}`}>
        <svg viewBox="0 0 100 100" aria-hidden="true" fill="none" strokeWidth="10">
          <circle cx="50" cy="50" r="43" stroke="var(--stroke)" />
          {filled > 0 && <circle cx="50" cy="50" r="43" pathLength="100" transform="rotate(-90 50 50)"
            stroke={overLimit ? "var(--bad)" : "#03a8c0"} strokeDasharray={`${filled} 100`} />}
        </svg>
        <strong>{text}</strong>
      </div>
      <div className="plan-donut__copy">
        <span>{label}</span>
        {children}
      </div>
    </div>
  );
}
