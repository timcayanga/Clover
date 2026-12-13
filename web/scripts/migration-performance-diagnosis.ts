/** Read-only synthetic diagnosis. Does not load customer files or write a database. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { Session } from "node:inspector";
import { performance, PerformanceObserver } from "node:perf_hooks";
import { parseImportText, parseStructuredTransactionCsv } from "@/lib/import-parser";
import { enrichParsedRowsWithTraining } from "@/lib/data-engine";

const destination = process.argv[2];
if (!destination || !/^\/tmp\/clover-migration-diagnosis-[A-Za-z0-9_-]+$/.test(destination)) throw new Error("Supply a dedicated /tmp/clover-migration-diagnosis-* output directory");
mkdirSync(destination, { recursive: true });
let networkCalls = 0;
globalThis.fetch = async () => { networkCalls++; throw new Error("Network forbidden in synthetic migration diagnosis"); };
const gc: Array<{ start: number; duration: number }> = [];
const observer = new PerformanceObserver(list => {
  for (const entry of list.getEntries()) gc.push({ start: entry.startTime, duration: entry.duration });
});
observer.observe({ entryTypes: ["gc"] });
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
const measure = async (fn: () => unknown | Promise<unknown>) => {
  const before = process.memoryUsage(), cpu = process.cpuUsage(), resources = process.resourceUsage(), started = performance.now();
  const value = await fn();
  const ended = performance.now(), used = process.cpuUsage(cpu), after = process.memoryUsage(), final = process.resourceUsage();
  await settle(); await settle();
  return { value, stats: { wallMs: ended - started, cpuMs: (used.user + used.system) / 1000,
    gcMs: gc.filter(e => e.start >= started && e.start < ended).reduce((n, e) => n + e.duration, 0),
    heapDeltaMiB: (after.heapUsed - before.heapUsed) / 1048576, rssMiB: after.rss / 1048576,
    involuntarySwitches: final.involuntaryContextSwitches - resources.involuntaryContextSwitches,
    majorPageFaults: final.majorPageFault - resources.majorPageFault } };
};
const fixture = (source: "actual" | "ynab", n: number) => source === "actual"
  ? "Account,Date,Payee,Notes,Category_Group,Category,Amount,Split_Amount,Cleared,Currency\n" + Array.from({ length: n }, (_, i) => [
    `Checking,2026-09-01,Shop ${i},(SPLIT INTO 2),,,0,-50,Cleared,USD`,
    `Checking,2026-09-01,Shop ${i},(SPLIT 1 OF 2) Shirt,Living,Clothing,-30,0,Cleared,USD`,
    `Checking,2026-09-01,Shop ${i},(SPLIT 2 OF 2) Snacks,Living,Food,-20,0,Cleared,USD`,
  ].join("\n")).join("\n")
  : "Account,Flag,Date,Payee,Category Group,Category,Memo,Outflow,Inflow,Cleared,Currency\n" + Array.from({ length: n }, (_, i) =>
    `YNAB,Blue,2026-09-01,Shop ${i},Living,Food,Receipt,25,0,Cleared,USD`).join("\n");
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const session = new Session();
session.connect();
const command = (method: string, params: any = {}) => new Promise<any>((resolve, reject) => session.post(method as any, params, (error: any, result: any) => error ? reject(error) : resolve(result)));
const results: unknown[] = [];
async function run(source: "actual" | "ynab", count: number, profile = false) {
  const text = fixture(source, count);
  if (profile) { await command("Debugger.enable"); await command("Profiler.enable"); await command("Profiler.start"); }
  const parsed = await measure(() => parseImportText(text, "export.csv", "text/csv", { currency: "PHP" }));
  const rows = parsed.value as ReturnType<typeof parseImportText>;
  const enriched = await measure(() => enrichParsedRowsWithTraining({ workspaceId: "offline-diagnosis", rows }));
  if (profile) {
    const result = await command("Profiler.stop");
    writeFileSync(`${destination}/${source}-${count}.cpuprofile`, JSON.stringify(result.profile));
    const files: Record<string, number> = {};
    const nodeById = new Map(result.profile.nodes.map((n:any) => [n.id, n]));
    for (const id of result.profile.samples) {
      const frame = (nodeById.get(id) as any).callFrame;
      const key = frame.url || frame.functionName || "unknown";
      files[key] = (files[key] ?? 0) + 1;
    }
    writeFileSync(`${destination}/${source}-${count}-self-samples.json`, JSON.stringify(Object.fromEntries(Object.entries(files).sort((a,b) => b[1]-a[1]).map(([key,hits])=>[key,{hits,percent:100*hits/result.profile.samples.length}])), null, 2));
    const counts = new Map<number, number>();
    for (const id of result.profile.samples) counts.set(id, (counts.get(id) ?? 0) + 1);
    const hotspots = [];
    const { SourceMapConsumer } = createRequire(import.meta.url)("next/dist/compiled/source-map/source-map.js");
    for (const [id, hits] of [...counts].sort((a,b) => b[1]-a[1]).slice(0,30)) {
      const frame = result.profile.nodes.find((n:any) => n.id === id).callFrame;
      let original: any = null;
      if (frame.url.includes("/web/lib/")) {
        const { scriptSource } = await command("Debugger.getScriptSource", { scriptId: frame.scriptId });
        const map = scriptSource.match(/sourceMappingURL=data:application\/json(?:;charset=[^;,]+)?;base64,([A-Za-z0-9+/=]+)/);
        if (map) {
          const raw = JSON.parse(Buffer.from(map[1], "base64").toString());
          const consumer = await new SourceMapConsumer(raw);
          original = consumer.originalPositionFor({line:frame.lineNumber+1,column:frame.columnNumber});
          const sourceIndex = raw.sources.indexOf(original.source);
          original.code = raw.sourcesContent?.[sourceIndex]?.split("\n")[original.line-1];
          if (!original.code && original.source?.startsWith("/")) original.code = readFileSync(original.source, "utf8").split("\n")[original.line-1];
          consumer.destroy?.();
        }
      }
      hotspots.push({frame,percent:100*hits/result.profile.samples.length,original});
    }
    writeFileSync(`${destination}/${source}-${count}-hotspots.json`,JSON.stringify(hotspots,null,2));
  }
  const direct = await measure(() => parseStructuredTransactionCsv(text, "export.csv", "text/csv", { currency: "PHP" }));
  assert.equal(digest(rows), digest(direct.value), "Direct parser must preserve every field of the full-route result");
  assert.equal(rows.length, source === "actual" ? count * 2 : count);
  assert.equal(networkCalls, 0);
  const result = { source, count, inputRows: source === "actual" ? count * 3 : count, outputRows: rows.length, profile,
    parse: parsed.stats, enrich: enriched.stats, direct: direct.stats, exactOutputDigest: digest(rows), networkCalls };
  results.push(result); console.log(JSON.stringify(result));
}
async function main() {
  if (process.argv[3] !== "profile") {
  await run("actual", 100);
  for (const count of [500, 1500, 3000]) await run("actual", count);
  for (const count of [1000, 5000, 10000]) await run("ynab", count);
  }
  await run("actual", 3000, true);
  await run("ynab", 10000, true);
  writeFileSync(`${destination}/results.json`, JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, results }, null, 2));
  observer.disconnect(); session.disconnect();
}
main().catch(error => { console.error(error); observer.disconnect(); session.disconnect(); process.exitCode = 1; });
