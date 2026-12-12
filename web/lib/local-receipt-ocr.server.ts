import type { ImagePreview } from "./import-image-validation.server";
import { Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { encodeLocalReceiptOcr } from "./local-receipt-ocr-envelope";

export type LocalReceiptOcrTimings = {
  outcome?: "read" | "empty" | "busy" | "timeout" | "unavailable" | "failed";
  threads?: number;
  runtimeInitMs?: number;
  modelInitMs?: number;
  localOcrMs?: number;
  detectionAndCropsMs?: number;
  textRecognitionMs?: number;
};

let worker: Worker | null = null;
let busy = false;
let waitingForWorker = false;
let inFlight: Promise<void> | null = null;
let retiring: Promise<void> | null = null;
let cooldownUntil = 0;
export async function shutdownLocalReceiptOcr() {
  if (retiring) return retiring;
  const current = worker;
  if (!current) return;
  worker = null;
  const finished = inFlight;
  retiring = (async () => {
    // ONNX can still be inside a native callback when the caller times out.
    // Terminate only after the worker acknowledges completion or exits.
    try {
      if (finished) await finished;
      if (current.threadId !== -1) {
        // Model creation can still be running even if no scan is active.
        // Release ONNX sessions on their owning thread before tearing it down.
        await new Promise<void>((resolve) => {
          const timeout = setTimeout(() => done(), 15000);
          const done = () => {
            clearTimeout(timeout);
            current.off("exit", done);
            current.off("message", released);
            resolve();
          };
          const released = (message: { modelsReleased?: boolean }) => {
            if (message?.modelsReleased) done();
          };
          current.once("exit", done);
          current.on("message", released);
          current.ref();
          try { current.postMessage({ releaseModels: true }); }
          catch { done(); }
        });
        if (current.threadId !== -1) await current.terminate();
      }
    } finally {
      retiring = null;
    }
  })();
  return retiring;
}
/** Load the worker runtime while the route decodes a new photo. No image is sent here. */
export function prepareLocalReceiptOcr() {
  if (retiring || Date.now() < cooldownUntil) return null;
  if (worker) return worker;
  const workerPath = [
    join(process.cwd(), "lib/receipt-ocr-worker.cjs"),
    join(process.cwd(), "web/lib/receipt-ocr-worker.cjs"),
  ].find(existsSync);
  if (!workerPath) return null;
  try {
    const created = new Worker(workerPath, { resourceLimits: { maxOldGenerationSizeMb: 192 } });
    created.on("error", () => {
      if (worker === created) {
        worker = null;
        cooldownUntil = Date.now() + 60000;
      }
    });
    created.on("exit", () => {
      if (worker === created) worker = null;
    });
    created.unref();
    worker = created;
    return worker;
  } catch {
    cooldownUntil = Date.now() + 60000;
    return null;
  }
}
/** Bounded, CPU-only recognition. Failure retains the existing OCR/backup path. */
export async function readLocalReceiptImage(
  preview: ImagePreview,
  timings?: LocalReceiptOcrTimings,
): Promise<string | null> {
  let timeoutMs = 25_000;
  // Two different photos can arrive together. Allow one to wait
  // for active recognition. Never queue behind a timed-out or retiring worker.
  if (busy && inFlight && !retiring && !waitingForWorker) {
    const queuedAt = Date.now();
    waitingForWorker = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([inFlight, new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); })]);
    } finally {
      clearTimeout(timer);
      waitingForWorker = false;
      timeoutMs -= Date.now() - queuedAt;
    }
  }
  if (timeoutMs <= 0 || busy || inFlight || retiring || Date.now() < cooldownUntil) {
    if (timings) timings.outcome = timeoutMs <= 0 ? "timeout" : busy || inFlight ? "busy" : "unavailable";
    return null;
  }
  const startedAt = Date.now();
  try {
    const current = prepareLocalReceiptOcr();
    if (!current) {
      if (timings) timings.outcome = "unavailable";
      return null;
    }
    busy = true;
    let acknowledge!: () => void;
    inFlight = new Promise<void>(resolve => { acknowledge = resolve; });
    return await new Promise<string | null>((resolve) => {
      let returned = false;
      const finish = (text: string | null, failed: boolean) => {
        if (failed) {
          cooldownUntil = Date.now() + 60000;
          void shutdownLocalReceiptOcr();
        }
        if (!failed && !inFlight) current.unref();
        if (returned) return;
        if (timings) timings.outcome = failed ? "failed" : text ? "read" : inFlight ? "timeout" : "empty";
        returned = true;
        clearTimeout(timer);
        console.info("[receipt-local-ocr]", {
          engine: "ppocr-v5-local", outcome: text ? "review_preview" : "fallback", elapsedMs: Date.now() - startedAt,
        });
        resolve(text);
      };
      const done = () => {
        current.removeListener("message", onMessage);
        current.removeListener("error", onError);
        current.removeListener("exit", onError);
        acknowledge();
        inFlight = null;
      };
      const onMessage = (message: {
        ok?: boolean;
        timings?: LocalReceiptOcrTimings;
        result?: { text: string; [key: string]: unknown };
      }) => {
        done();
        if (timings && !returned && message.timings) Object.assign(timings, message.timings);
        finish(!returned && message.ok && message.result?.text.trim() ? encodeLocalReceiptOcr(message.result) : null, !message.ok);
      };
      const onError = () => {
        done();
        finish(null, true);
      };
      // A slow recognition can finish successfully after the caller falls
      // back. Keep the worker reserved until its reply, then reuse it.
      const timer = setTimeout(() => finish(null, false), timeoutMs);
      current.once("message", onMessage);
      current.once("error", onError);
      current.once("exit", onError);
      current.ref();
      try {
        current.postMessage({ preview, measure: Boolean(timings) });
      } catch {
        onError();
      }
    });
  } catch {
    cooldownUntil = Date.now() + 60000;
    if (timings) timings.outcome = "failed";
    await shutdownLocalReceiptOcr();
    return null;
  } finally {
    busy = false;
  }
}
