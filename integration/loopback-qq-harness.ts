// Test subprocess entry. Official QQ URLs are translated only to the fixture's loopback listener.
import { QQ_API_BASE, QQ_TOKEN_URL } from "../official";

const endpoint = new URL(process.env.QQ_TEST_ENDPOINT!);
if (endpoint.protocol !== "http:" || endpoint.hostname !== "127.0.0.1") throw Error("QQ fixture requires a loopback endpoint");
const http = globalThis.fetch;
globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.href === QQ_TOKEN_URL) return http(new URL("/token", endpoint), init);
  if (url.origin === QQ_API_BASE) return http(new URL(url.pathname, endpoint), init);
  if (url.origin === "https://multimedia.nt.qq.com.cn") return http(new URL(`/media${url.pathname}`, endpoint), init);
  throw Error(`Unexpected network origin ${url.origin}`);
}, { preconnect: () => { throw Error("Unexpected preconnect"); } });

globalThis.WebSocket = new Proxy(globalThis.WebSocket, {
  construct(Socket, [url]) {
    if (url !== "wss://gateway.invalid/qq") throw Error("Unexpected QQ gateway URL");
    return new Socket(`ws://${endpoint.host}/qq`);
  },
});
await import(`${process.env.CHRONA_MODULE}/index.ts`);
