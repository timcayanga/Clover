import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { afterProductValuePaint, createProductValueVisit, hasReportValue, REPORT_VALUE_PROPERTIES } from "../../shared/product-value-view";

const report = (income = 0, expense = 0, transfers = 0, count = 0) => ({
  coverage: { transactionCount: count },
  analysis: { current: { income, expense }, transferActivity: { count: transfers } },
});
assert.equal(hasReportValue(undefined), false);
assert.equal(hasReportValue([]), false);
assert.equal(hasReportValue([report()]), false);
assert.equal(hasReportValue([report(0, 0, 0, 1)]), false, "zero drafts are not value");
assert.equal(hasReportValue([report(100, 0, 0, 0)]), false, "no real covered rows");
assert.equal(hasReportValue([report(0, 200, 0, 1)]), true);
assert.equal(hasReportValue([report(-5, 0, 0, 1)]), true, "a real reversal still has value");
assert.equal(hasReportValue([report(0, 0, 1, 0)]), false, "hidden transfers do not count as visible value");
assert.equal(hasReportValue([report(0, 0, 1, 0)], { showTransfers: true }), true, "shown transfer activity is real content despite separate spending coverage");
assert.equal(hasReportValue([report(0, 200, 0, 1)], { locked: true }), false, "a paywall is not a report result");
assert.equal(hasReportValue([report(NaN, Infinity, 0, 1)]), false);

function frames() {
  let id = 0;
  const pending = new Map<number, () => void>();
  const request = (callback: () => void) => { pending.set(++id, callback); return id; };
  const cancel = (token: number) => { pending.delete(token); };
  const tick = () => { const tasks = [...pending.values()]; pending.clear(); tasks.forEach(callback => callback()); };
  return { request, cancel, tick, paint: () => { tick(); tick(); } };
}

const frame = frames();
let captures = 0;
const visit = createProductValueVisit(callback => afterProductValuePaint(frame.request, frame.cancel, callback), () => { captures++; });
const visible = { scope: "private-profile-never-emitted", focused: true, foreground: true, hasData: true };
visit.update({ ...visible, hasData: false }); frame.paint(); assert.equal(captures, 0);
visit.update(visible); frame.tick(); assert.equal(captures, 0, "wait for committed content paint");
visit.update({ ...visible, foreground: false }); frame.paint(); assert.equal(captures, 0, "background before paint cancels");
visit.update(visible); frame.paint(); assert.equal(captures, 1);
visit.update(visible); frame.paint(); assert.equal(captures, 1, "rerender does not create another visit");
visit.update({ ...visible, hasData: false }); visit.update(visible); frame.paint(); assert.equal(captures, 1, "reload remains same visit");
visit.update({ ...visible, focused: false }); visit.update(visible); frame.paint(); assert.equal(captures, 2, "return to route is another visit");
visit.update({ ...visible, foreground: false }); visit.update(visible); frame.paint(); assert.equal(captures, 3, "foreground return is another visit");
visit.update({ ...visible, scope: "another-private-profile" }); frame.paint(); assert.equal(captures, 4);
let late: (() => void) | undefined;
const raced = createProductValueVisit(callback => { late = callback; return () => {}; }, () => { throw Error("canceled callback must not run"); });
raced.update(visible); raced.cancel(); late?.();

// Run the actual hooks under lifecycle doubles; the adapters must observe focus,
// AppState/visibility, late data, and listener cleanup rather than just mounting.
function hooks() {
  let index = 0;
  const refs: Array<{ current: unknown }> = [];
  const states: unknown[] = [];
  const effects: Array<{ deps: unknown[]; cleanup?: () => void }> = [];
  let scheduled: Array<() => void> = [];
  return {
    react: {
      useRef(value: unknown) { const slot = index++; return refs[slot] ??= { current: value }; },
      useState(value: unknown) { const slot = index++; if (!(slot in states)) states[slot] = value; return [states[slot], (next: unknown) => { states[slot] = next; }]; },
      useEffect(effect: () => (() => void) | undefined, deps: unknown[]) {
        const slot = index++;
        const previous = effects[slot];
        if (previous && deps.every((value, i) => Object.is(value, previous.deps[i]))) return;
        scheduled.push(() => { previous?.cleanup?.(); effects[slot] = { deps, cleanup: effect() }; });
      },
    },
    render(work: () => void) { index = 0; work(); const pending = scheduled; scheduled = []; pending.forEach(effect => effect()); },
    unmount() { effects.forEach(effect => effect?.cleanup?.()); },
  };
}
function loadHook(file: string, imports: Record<string, unknown>, globals: Record<string, unknown> = {}) {
  const module = { exports: {} as { useReportValueView: (scope: string, ready: boolean) => void } };
  const source = readFileSync(resolve(process.cwd(), file), "utf8");
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { module, exports: module.exports, require: (name: string) => { assert(name in imports, name); return imports[name]; }, ...globals });
  return module.exports.useReportValueView;
}
const shared = { afterProductValuePaint, createProductValueVisit, REPORT_VALUE_PROPERTIES };
const properties: unknown[] = [];
const capture = (event: string, payload: unknown) => { assert.equal(event, "product_value_viewed"); properties.push(payload); };
const webFrames = frames(), webHooks = hooks();
const document = Object.assign(new EventTarget(), { visibilityState: "visible", hasFocus: () => true });
const window = Object.assign(new EventTarget(), { requestAnimationFrame: webFrames.request, cancelAnimationFrame: webFrames.cancel });
const webHook = loadHook("components/product-value-view.ts", {
  react: webHooks.react,
  "./posthog-analytics": { capturePostHogClientEvent: capture },
  "../../shared/product-value-view": shared,
}, { window, document });
webHooks.render(() => webHook("private-profile", false)); webFrames.paint(); assert.equal(properties.length, 0);
webHooks.render(() => webHook("private-profile", true)); webFrames.paint(); assert.equal(properties.length, 1);
document.visibilityState = "hidden"; document.dispatchEvent(new Event("visibilitychange"));
document.visibilityState = "visible"; document.dispatchEvent(new Event("visibilitychange")); webFrames.paint(); assert.equal(properties.length, 2);
webHooks.unmount();
document.visibilityState = "hidden"; document.dispatchEvent(new Event("visibilitychange"));
document.visibilityState = "visible"; document.dispatchEvent(new Event("visibilitychange")); webFrames.paint(); assert.equal(properties.length, 2);

const nativeFrames = frames(), nativeHooks = hooks();
let focused = false;
let appStateListener: ((state: string) => void) | undefined;
let removed = false;
const nativeHook = loadHook("../mobile/src/product-value-view.ts", {
  react: nativeHooks.react,
  "react-native": { AppState: { currentState: "active", addEventListener(_name: string, listener: (state: string) => void) { appStateListener = listener; return { remove: () => { removed = true; appStateListener = undefined; } }; } } },
  "expo-router": { useIsFocused: () => focused },
  "../../shared/analytics": { telemetry: capture },
  "../../shared/product-value-view": shared,
}, { requestAnimationFrame: nativeFrames.request, cancelAnimationFrame: nativeFrames.cancel });
nativeHooks.render(() => nativeHook("private-profile", true)); nativeFrames.paint(); assert.equal(properties.length, 2, "unfocused cached native route is excluded");
focused = true; nativeHooks.render(() => nativeHook("private-profile", true)); nativeFrames.paint(); assert.equal(properties.length, 3);
appStateListener?.("background"); nativeHooks.render(() => nativeHook("private-profile", true)); nativeFrames.paint(); assert.equal(properties.length, 3);
appStateListener?.("active"); nativeHooks.render(() => nativeHook("private-profile", true)); nativeFrames.paint(); assert.equal(properties.length, 4);
nativeHooks.unmount(); assert.equal(removed, true);
for (const payload of properties) assert.deepEqual(payload, { feature: "reports", contract_version: 1 }, "never send Profile IDs or financial contents");
console.log("Product value views: actual web/native hooks, empty data, two-frame paint, foreground/focus returns, deduplication, cancellation and privacy passed.");
