import assert from "node:assert/strict";
import Fastify from "fastify";
import { describe, it } from "vitest";
import { allowedHost, allowedOrigin, extraHostsFromEnv, registerRequestGuard } from "./request-guard.ts";

describe("request guard", () => {
  it("answers on this machine, the LAN and the tailnet, never a public domain", () => {
    for (const host of ["127.0.0.1:8787", "localhost:5173", "[::1]:8787", "192.168.1.20:8787", "10.0.0.4", "172.20.1.1", "100.101.102.103", "studio", "studio.local", "mac.tail1234.ts.net", "[fd7a:115c:a1e0::1]:8787"]) {
      assert.ok(allowedHost(host), host);
    }
    for (const host of [undefined, "", "evil.example.com", "8.8.8.8", "172.32.0.1", "100.128.0.1", "127.0.0.1.evil.com"]) {
      assert.equal(allowedHost(host), false, String(host));
    }
    assert.ok(allowedHost("nefarith.example.com", ["nefarith.example.com"]));
    assert.deepEqual(extraHostsFromEnv(" a.com, ,b.org "), ["a.com", "b.org"]);
  });

  it("lets changes in only from allowed pages, or from clients that send no Origin", () => {
    assert.ok(allowedOrigin(undefined));
    assert.ok(allowedOrigin("http://localhost:5173"));
    assert.ok(allowedOrigin("https://mac.tail1234.ts.net"));
    assert.equal(allowedOrigin("https://evil.example.com"), false);
    assert.equal(allowedOrigin("null"), false);
    assert.equal(allowedOrigin("not a url"), false);
  });

  it("blocks DNS rebinding and cross-site writes, and lets the app's own requests through", async () => {
    const app = Fastify();
    registerRequestGuard(app);
    app.get("/api/x", async () => ({ ok: true }));
    app.post("/api/x", async () => ({ ok: true }));
    app.get("/", async () => "page");
    const call = (method: "GET" | "POST", headers: Record<string, string>) => app.inject({ method, url: "/api/x", headers });
    assert.equal((await call("GET", { host: "127.0.0.1:8787" })).statusCode, 200);
    assert.equal((await call("GET", { host: "rebind.attacker.com" })).statusCode, 403);
    assert.equal((await call("POST", { host: "127.0.0.1:8787", origin: "http://localhost:5173" })).statusCode, 200);
    assert.equal((await call("POST", { host: "127.0.0.1:8787" })).statusCode, 200);
    assert.equal((await call("POST", { host: "127.0.0.1:8787", origin: "https://evil.example.com" })).statusCode, 403);
    // Reading from another site is the browser's same-origin rule; only changes are blocked here.
    assert.equal((await call("GET", { host: "127.0.0.1:8787", origin: "https://evil.example.com" })).statusCode, 200);
    // …but a browser says when another site started the request: an <img> there can't make the hub work.
    const crossSite = { host: "127.0.0.1:8787", "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" };
    assert.equal((await call("GET", crossSite)).statusCode, 403);
    assert.equal((await call("GET", { ...crossSite, "sec-fetch-mode": "navigate" })).statusCode, 403);
    // However the path is spelt.
    for (const url of ["/%61pi/x", "/%61%70%69/x", "//api/x", "/API/x"]) {
      assert.equal((await app.inject({ method: "GET", url, headers: { ...crossSite, "sec-fetch-mode": "navigate" } })).statusCode, 403, url);
    }
    // The owner following a link to the hub's page is fine; its own requests are same-origin.
    assert.equal((await app.inject({ method: "GET", url: "/", headers: { ...crossSite, "sec-fetch-mode": "navigate" } })).statusCode, 200);
    assert.equal((await call("GET", { host: "127.0.0.1:8787", "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" })).statusCode, 200);
    assert.equal((await call("GET", { host: "127.0.0.1:8787", "sec-fetch-site": "same-site", "sec-fetch-mode": "cors" })).statusCode, 200);
    await app.close();
  });
});
