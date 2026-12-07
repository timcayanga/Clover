import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  receiptConnector,
  receiptDispatcher,
} from "../lib/receipt-provider-connection";

async function run() {
  const options = { hostname: "localhost", protocol: "https:", port: "443" };
  for (const code of [
    "UND_ERR_CONNECT_TIMEOUT",
    "ECONNRESET",
    "CERT_HAS_EXPIRED",
  ]) {
    let connections = 0,
      completions = 0;
    receiptConnector((_, done) => {
      connections++;
      done(Object.assign(new Error(code), { code }), null);
    })(options, (error) => {
      assert.ok(error);
      completions++;
    });
    assert.equal(connections, code === "UND_ERR_CONNECT_TIMEOUT" ? 2 : 1);
    assert.equal(completions, 1);
  }
  // Force the first handshake to stall. The second wins, and a late
  // successful socket must be closed without another HTTP dispatch.
  const { Socket } = await import("node:net");
  type Callback = Parameters<Parameters<typeof receiptConnector>[0]>[1];
  for (const firstTimesOut of [false, true]) {
    const callbacks: Callback[] = [];
    const winner = new Socket(),
      late = new Socket();
    let delivered = 0;
    receiptConnector((_, cb) => {
      callbacks.push(cb);
    }, 5)(options, (error, socket) => {
      assert.ifError(error);
      assert.equal(socket, winner);
      delivered++;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(callbacks.length, 2);
    if (firstTimesOut)
      callbacks[0](
        Object.assign(new Error(), { code: "UND_ERR_CONNECT_TIMEOUT" }),
        null,
      );
    callbacks[1](null, winner);
    if (!firstTimesOut) {
      callbacks[0](null, late);
      assert.equal(late.destroyed, true);
    }
    assert.equal(delivered, 1);
    winner.destroy();
    late.destroy();
  }
  let posts = 0;
  const server = createServer((req, res) => {
    posts++;
    req.resume();
    res.writeHead(503);
    res.end("busy");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");
    const init = {
      method: "POST",
      body: "fixture",
      dispatcher: receiptDispatcher,
    };
    const response = await fetch("http://127.0.0.1:" + addr.port, init);
    assert.equal(response.status, 503);
    assert.equal(await response.text(), "busy");
    assert.equal(posts, 1);
    console.log(
      "PASS bounded connection setup, certificate failure and single POST",
    );
  } finally {
    await receiptDispatcher.close();
    server.close();
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
