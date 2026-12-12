/** One observation per focused foreground visit, after nonempty content paints.
 * This records displayed product value, not proof of reading or accuracy.
 */
export function createProductValueVisit(
  scheduleAfterPaint: (callback: () => void) => () => void,
  capture: () => void,
) {
  let scope = "";
  let active = false;
  let hasData = false;
  let emitted = false;
  let generation = 0;
  let cancel: (() => void) | undefined;
  const stop = () => { generation += 1; cancel?.(); cancel = undefined; };
  return {
    update(next: { scope: string; focused: boolean; foreground: boolean; hasData: boolean }) {
      const nextActive = next.focused && next.foreground;
      if (scope !== next.scope || active && !nextActive) {
        stop();
        emitted = false;
      }
      scope = next.scope;
      active = nextActive;
      hasData = next.hasData;
      if (!active || !hasData || !scope) { stop(); return; }
      if (emitted || cancel) return;
      const expected = generation;
      cancel = scheduleAfterPaint(() => {
        if (generation !== expected) return;
        cancel = undefined;
        if (!active || !hasData || emitted || !scope) return;
        emitted = true;
        try { capture(); } catch { /* Telemetry never affects the report. */ }
      });
    },
    cancel: stop,
  };
}

/** Two frames allow the committed content to paint before observation. */
export function afterProductValuePaint(
  request: (callback: () => void) => number,
  cancel: (id: number) => void,
  callback: () => void,
) {
  let second: number | undefined;
  const first = request(() => { second = request(callback); });
  return () => { cancel(first); if (second !== undefined) cancel(second); };
}

export const REPORT_VALUE_PROPERTIES = { feature: "reports", contract_version: 1 } as const;

/** Use current report coverage, not account setup, sample rows or empty charts. */
export function hasReportValue(reports: readonly {
  coverage?: { transactionCount: number };
  analysis: { current: { income: number; expense: number }; transferActivity: { count: number } };
}[] | undefined, options: { locked?: boolean; showTransfers?: boolean } = {}) {
  if (options.locked) return false;
  return Boolean(reports?.some(report =>
    ((report.coverage?.transactionCount ?? 0) > 0 &&
      [report.analysis.current.income, report.analysis.current.expense].some(amount => Number.isFinite(amount) && amount !== 0)) ||
    options.showTransfers === true && report.analysis.transferActivity.count > 0));
}
