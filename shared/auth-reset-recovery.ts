/** In-memory only: never persist identifiers, codes, passwords or Clerk resources. */
export function authRetryAfterSeconds(error: unknown) {
  const value = (error as { retryAfter?: unknown } | null)?.retryAfter;
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.min(Math.ceil(value), 2_147_483) : undefined;
}

export class AuthResetCooldownError extends Error {
  readonly seconds: number;
  constructor(seconds: number) { super(`Please wait ${seconds} seconds before requesting another code.`); this.seconds = seconds; }
}

export function authRequestDiagnostics(error: unknown) {
  const trace = (error as { clerkTraceId?: unknown } | null)?.clerkTraceId;
  return {
    ...(authRetryAfterSeconds(error) ? { retry_after_seconds: authRetryAfterSeconds(error) } : {}),
    // Only hex/UUID request references; never arbitrary provider text/headers.
    ...(typeof trace === "string" && /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(trace) ? { auth_request_id: trace } : {}),
  };
}

export function createAuthResetRecovery(now: () => number = Date.now) {
  const entries = new Map<string, { until: number; pending: boolean; preparedId?: string; requested: boolean; sends: number; journey: string }>();
  const state = (identifier: string) => {
    const key = identifier.trim().toLowerCase();
    let entry = entries.get(key);
    if (!entry) {
      // Keep this short-lived client cache bounded; never evict an active wait.
      for (const [id, value] of entries) if (entries.size >= 32 && !value.pending && value.until <= now()) entries.delete(id);
      entry = { until: 0, pending: false, requested: false, sends: 0, journey: `${now().toString(36)}-${Math.random().toString(36).slice(2, 12)}` };
      entries.set(key, entry);
    }
    return entry;
  };
  return {
    remaining(identifier: string) {
      const entry = state(identifier);
      return Math.max(entry.pending ? 1 : 0, Math.ceil((entry.until - now()) / 1000));
    },
    begin(identifier: string) {
      const entry = state(identifier);
      if (entry.pending || entry.until > now()) return false;
      entry.pending = true;
      entry.until = now() + 30_000;
      entry.sends++;
      return true;
    },
    prepared(identifier: string, attemptId: string | undefined) {
      const entry = state(identifier);
      entry.preparedId = attemptId;
      entry.requested = false;
    },
    reusable(identifier: string, attemptId: string | undefined) {
      return Boolean(attemptId && state(identifier).preparedId === attemptId);
    },
    requested(identifier: string) { state(identifier).requested = true; },
    canVerify(identifier: string, attemptId: string | undefined) {
      const entry = state(identifier);
      return Boolean(attemptId && entry.preparedId === attemptId && entry.requested);
    },
    finish(identifier: string, error?: unknown) {
      const entry = state(identifier);
      entry.pending = false;
      const status = (error as { status?: unknown } | null)?.status;
      const wait = authRetryAfterSeconds(error) ?? (status === 429 ? 60 : 30);
      entry.until = Math.max(entry.until, now() + wait * 1000);
    },
    diagnostics(identifier: string) {
      const entry = state(identifier);
      return { reset_journey_id: entry.journey, reset_send_attempt: entry.sends, retry_after_seconds: Math.max(0, Math.ceil((entry.until - now()) / 1000)) };
    },
  };
}

// Survives component remounts and navigation, scoped to the client/API environment.
const scopes = new Map<string, ReturnType<typeof createAuthResetRecovery>>();
export function authResetRecovery(scope: string) {
  let recovery = scopes.get(scope);
  if (!recovery) { recovery = createAuthResetRecovery(); scopes.set(scope, recovery); }
  return recovery;
}
