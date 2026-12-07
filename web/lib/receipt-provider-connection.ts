import { Agent, buildConnector } from "undici";

type Connect = ReturnType<typeof buildConnector>;

// A stalled TLS handshake used to consume the entire first timeout before
// trying another socket. Stagger at most two handshakes. Only the winning
// socket reaches the HTTP pool, so the provider receives just one request.
export function receiptConnector(connect: Connect, staggerMs = 500): Connect {
  return (options, done) => {
    // Never race two handshakes on the same tunnel or an unencrypted path.
    if (options.httpSocket || options.protocol !== "https:")
      return connect(options, done);
    let started = 0,
      pending = 0,
      finished = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      started++;
      pending++;
      const complete: Parameters<Connect>[1] = (...result) => {
        pending--;
        if (finished) {
          result[1]?.destroy();
          return;
        }
        const error = result[0] as NodeJS.ErrnoException | null;
        if (
          pending &&
          error?.code &&
          ["ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH"].includes(
            error.code,
          )
        )
          return;
        if (error?.code === "UND_ERR_CONNECT_TIMEOUT") {
          if (pending) return;
          if (started < 2) {
            clearTimeout(timer);
            open();
            return;
          }
        }
        finished = true;
        clearTimeout(timer);
        done(...result);
      };
      try {
        connect(options, complete);
      } catch (error) {
        if (finished) throw error;
        complete(
          error instanceof Error
            ? error
            : new Error("Receipt connection failed"),
          null,
        );
      }
    };
    timer = setTimeout(open, staggerMs);
    open();
  };
}

// Reuse warm TLS connections. Bound a stalled handshake, leaving time
// for one fresh connection on networks that intermittently drop SYNs.
export const receiptDispatcher = new Agent({
  connect: receiptConnector(buildConnector({ timeout: 1850, allowH2: false })),
  keepAliveTimeout: 30_000,
  keepAliveMaxTimeout: 60_000,
  allowH2: false,
  pipelining: 1,
});
