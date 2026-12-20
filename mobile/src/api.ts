import { splitBillReadErrorCode } from "../../shared/split-bill-read";
import { nativeUploadRejection } from "../../shared/native-upload";
import { boundedRequest, RequestCancelledError, RequestTimeoutError } from "./request-lifecycle";
import { apiBase } from "./api-base";
export { apiBase } from "./api-base";
import { beginTelemetry, requestTelemetry, telemetry, newTelemetryId, getTelemetryHeaders } from "../../shared/analytics";
export class NetworkError extends Error {}
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public data?: { current?: Record<string, unknown>; reconnectRequired?: boolean; upgradeRequired?: boolean; code?: unknown },
  ) {
    super(message);
  }
}
function receiptMultipartRequest(url: string, headers: Headers, body: FormData, signal: AbortSignal, progress: (fraction: number) => void): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    if (signal.aborted) { reject(new Error("Upload cancelled.")); return; }
    xhr.open("POST", url);
    headers.forEach((value, key) => xhr.setRequestHeader(key, value));
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total > 0) progress(event.loaded / event.total);
    };
    xhr.upload.onload = () => progress(1);
    xhr.onerror = () => reject(new Error("Receipt upload lost its connection."));
    xhr.onabort = () => reject(new Error("Upload cancelled."));
    xhr.onload = () => {
      if (!xhr.status) { reject(new Error("Receipt upload lost its connection.")); return; }
      resolve(new Response(xhr.responseText, {status: xhr.status}));
    };
    xhr.onloadend = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort);
    xhr.send(body);
  });
}
export async function apiRequest<T>(
  token: string,
  path: string,
  options: RequestInit & { onUploadProgress?: (fraction: number) => void } = {},
  format: "json" | "text" = "json",
): Promise<T> {
  // Final receipt recognition can run for the endpoint's full five-minute budget.
  const url = new URL(`${apiBase()}/api/mobile/v1/${path}`);
  const readingReceipt = url.pathname === "/api/mobile/v1/split-bill-receipts/preview" && !url.searchParams.has("action");
  const operation_id = newTelemetryId();
  const started = Date.now();
  const description = requestTelemetry(path, options.method);
  const finish = description ? beginTelemetry((options.method ?? "GET").toUpperCase() === "GET" ? "data_load" : "flow", { ...description, operation_id }) : () => {};
  let status = 0;
  const serverTimings: Record<string, number> = {};
  try {
    const result = await boundedRequest(async signal => {
    if (!url.pathname.startsWith("/api/mobile/v1/"))
      throw new Error("Invalid mobile API path.");
    const headers = new Headers(options.headers);
    for (const [key, value] of Object.entries(getTelemetryHeaders())) headers.set(key, value);
    headers.set("x-clover-operation-id", operation_id);
    headers.set("Authorization", `Bearer ${token}`);
    if (typeof options.body === "string")
      headers.set("Content-Type", "application/json");
    const response = await (readingReceipt && options.onUploadProgress && options.body instanceof FormData
      ? receiptMultipartRequest(url.toString(), headers, options.body, signal, options.onUploadProgress)
      : fetch(url.toString(), {
      ...options,
      headers,
      signal,
      credentials: "omit",
      cache: "no-store",
    })).catch((e: Error) => {
      if (signal.aborted) throw e;
      throw new NetworkError(e.message || "Connection unavailable.");
    });
    status = response.status;
    if (description?.operation === "GET /transactions") {
      const timings = response.headers.get("Server-Timing") ?? "";
      for (const match of timings.matchAll(/(?:^|, )tx_(scope|query|rows|projection);dur=(\d{1,6}(?:\.\d)?)(?=,|$)/g)) {
        serverTimings[`server_${match[1]}_ms`] = Number(match[2]);
      }
    }
    if (response.ok && format === "text") {
      if (!response.headers.get("content-type")?.includes("text/csv"))
        throw new Error("Unexpected export format.");
      const text = await response.text();
      return text as T;
    }
    const data = await response.json().catch(() => null);
    if (!response.ok)
      throw new ApiError(
        data?.error ?? "Clover could not complete the request.",
        response.status,
        data,
      );
    if (!data)
      throw new Error("Clover returned an unexpected response. Please retry.");
    return data as T;
    }, { signal: options.signal, timeoutMs: readingReceipt ? 315_000 :
      path.includes("/process") || path.startsWith("finverse/") || path.startsWith("uploads/") ||
      path.startsWith("split-bill-receipts/") || path.startsWith("adviser/chat") ? 120000 :
      path.startsWith("billing/store") ? 60000 : 25000 });
    finish("completed", { status, ...serverTimings });
    if (format === "json" && description && (options.method ?? "GET").toUpperCase() === "GET") telemetry("data_ready", { ...description, duration_ms: Date.now() - started, timing_boundary: "response_body_consumed" });
    return result;
  } catch (error) {
    const canceled = error instanceof RequestCancelledError;
    const timedOut = error instanceof RequestTimeoutError;
    const code = description?.read_surface && error instanceof ApiError
      ? splitBillReadErrorCode(error.data?.code)
      : undefined;
    const uploadRejection = error instanceof ApiError && error.status === 422 &&
      description?.operation === "POST /uploads/:id/complete"
      ? nativeUploadRejection(error.data?.code) : undefined;
    if (uploadRejection === "password_required") finish("input_required", {status:422, reason:"password_required"});
    else finish(canceled ? "canceled" : "failed", { ...(code ? { error_code: code } : {}), ...(uploadRejection ? { upload_rejection: uploadRejection } : {}), status: error instanceof ApiError ? error.status : 0,
      reason: canceled ? error.reason : timedOut ? "timeout" : error instanceof ApiError ? "http" : "network_or_response" });
    if (timedOut) throw new NetworkError(path.includes("/process")
      ? "The connection timed out. Check the import status before trying the upload again."
      : error.message);
    throw error;
  }
}
