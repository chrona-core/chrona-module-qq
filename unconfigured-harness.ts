// A missing credential must never contact QQ, including a gateway connection.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { chrona, ModelError } from "chrona";
// The kernel uses the same code and message for read errors and missing credentials.
let reads = 0;
chrona.secret = async () => {
  throw new ModelError("unavailable", "Secret not configured", ++reads === 1 ? undefined : "unconfigured");
};
const denied = () => {
  appendFileSync(join(chrona.paths.data, "network-attempts"), "attempt\n");
  throw new Error("Network forbidden in unconfigured QQ test");
};
globalThis.fetch = Object.assign(denied, { preconnect: denied });
globalThis.WebSocket = new Proxy(globalThis.WebSocket, { construct: denied });
await import("./index");
