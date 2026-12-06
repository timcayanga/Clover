import { Agent, buildConnector } from "undici";

type Connect = ReturnType<typeof buildConnector>;

// Retry only socket establishment. The pool cannot send headers or photo
// bytes until it receives a connected socket. Never replay an HTTP request.
export function receiptConnector(connect: Connect): Connect {
  return (options, done) => {
    connect(options, (...result) => {
      const error = result[0] as NodeJS.ErrnoException | null;
      if (error?.code === "UND_ERR_CONNECT_TIMEOUT") {
        connect(options, done);
        return;
      }
      done(...result);
    });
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
