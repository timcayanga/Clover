// Offline release evidence. One independently labeled first attempt per receipt
// and scenario. Keep labels and raw traces private. Missing attempts count against
// the gate. Never combine devices, networks, or cached retries into a single rate.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function lower95(k, n) {
  if (!Number.isInteger(k) || !Number.isInteger(n) || k < 0 || k > n || !n)
    throw Error("Invalid sample");
  if (!k) return 0;
  // Exact one-sided Clopper-Pearson by bisection on the binomial upper tail.
  let low = 0,
    high = 1,
    logChoose = 0;
  for (let i = 1; i <= k; i++) logChoose += Math.log((n - i + 1) / i);
  for (let step = 0; step < 60; step++) {
    const p = (low + high) / 2;
    if (p >= k / n) {
      high = p;
      continue;
    }
    let term = Math.exp(logChoose + k * Math.log(p) + (n - k) * Math.log1p(-p)),
      tail = term;
    for (let i = k; i < n; i++) {
      term *= (((n - i) / (i + 1)) * p) / (1 - p);
      tail += term;
    }
    if (tail < 0.05) low = p;
    else high = p;
  }
  return low;
}
const text = (x) =>
  typeof x === "string"
    ? x.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ")
    : "";
const cents = (x) => (Number.isSafeInteger(x) ? x : null);
const lines = (items) =>
  items.map((i) => JSON.stringify([text(i.name), cents(i.cents)])).sort();
function exact(label, p) {
  return (
    !!p &&
    ["merchant", "currency", "date", "category"].every(
      (k) => text(label[k]) && text(label[k]) === text(p[k]),
    ) &&
    cents(label.cents) !== null &&
    label.cents === p.cents &&
    Array.isArray(label.items) &&
    label.items.length > 0 &&
    label.items.every((i) => text(i.name) && cents(i.cents) !== null) &&
    Array.isArray(p.items) &&
    JSON.stringify(lines(label.items)) === JSON.stringify(lines(p.items))
  );
}
export function assess(cases, attempts) {
  const ids = new Set(),
    results = new Map(),
    groups = new Map();
  for (const a of attempts) {
    const key = JSON.stringify([a.scenario, a.sha256]);
    if (results.has(key)) throw Error("Duplicate first attempt");
    results.set(key, a);
  }
  for (const c of cases) {
    const key = JSON.stringify([c.scenario, c.sha256]);
    if (
      !c.scenario ||
      !/^[a-f0-9]{64}$/.test(c.sha256) ||
      ids.has(key) ||
      !exact(c, c) ||
      c.items.reduce((sum, item) => sum + item.cents, 0) !== c.cents ||
      !/^\d{4}-\d{2}-\d{2}$/.test(c.date) ||
      !Number.isFinite(Date.parse(c.date)) ||
      new Date(c.date).toISOString().slice(0, 10) !== c.date ||
      !/^[A-Z]{3}$/.test(c.currency)
    )
      throw Error("Incomplete or duplicate label");
    ids.add(key);
    const a = results.get(key) ?? {};
    results.delete(key);
    const counts = groups.get(c.scenario) ?? {
      n: 0,
      preview: 0,
      saved: 0,
      speed: 0,
      recovery: 0,
      design: 0,
      joint: 0,
    };
    const checks = {
      design: a.sharedRowsAndDetails === true,
      preview:
        exact(c, a.preview) &&
        Number.isFinite(a.visibleMs) &&
        a.visibleMs >= 0 &&
        a.visibleMs < 2000,
      saved: exact(c, a.saved) && exact(c, a.reopened),
      speed:
        Number.isFinite(a.finishedMs) &&
        a.finishedMs >= 0 &&
        Number.isFinite(a.visibleMs) &&
        a.visibleMs >= 0 &&
        a.finishedMs >= a.visibleMs &&
        a.finishedMs < 10000,
      recovery:
        a.count === 1 &&
        !!a.id &&
        a.id === a.retryId &&
        a.lostResponse === true &&
        a.editsPreserved === true,
    };
    counts.n++;
    for (const [k, v] of Object.entries(checks)) if (v) counts[k]++;
    if (
      Object.values(checks).every(Boolean) &&
      a.crashed === false &&
      a.cached === false
    )
      counts.joint++;
    groups.set(c.scenario, counts);
  }
  if (results.size || !groups.size)
    throw Error("Unmatched attempts or empty plan");
  return Array.from(groups, ([scenario, c]) => ({
    ...c,
    scenario,
    lower95: lower95(c.joint, c.n),
    passed: lower95(c.joint, c.n) >= 0.95,
  }));
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const read = (p) => JSON.parse(readFileSync(p, "utf8"));
  const summary = assess(read(process.argv[2]), read(process.argv[3]));
  console.log(JSON.stringify(summary, null, 2));
  if (summary.some((s) => !s.passed)) process.exitCode = 1;
}
