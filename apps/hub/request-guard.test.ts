import assert from "node:assert/strict";
import Fastify from "fastify";
import { describe, it } from "vitest";
import { registerErrorHandler, SERVER_ERROR } from "./error-handler.ts";
import { allowedHost, allowedOrigin, devOriginsFromEnv, extraHostsFromEnv, PAGE_CSP, registerRequestGuard } from "./request-guard.ts";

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
    // 16 Dec: another page on this host at another port is same-site: refused for the API, reads too, unless it is
    // the development page (Vite, whose own requests come through its proxy as same-origin anyway).
    const sameSite = { host: "127.0.0.1:8787", "sec-fetch-site": "same-site" };
    assert.equal((await call("GET", { ...sameSite, "sec-fetch-mode": "cors", origin: "http://127.0.0.1:3000" })).statusCode, 403);
    assert.equal((await call("GET", { ...sameSite, "sec-fetch-mode": "no-cors" })).statusCode, 403);
    assert.equal((await call("POST", { ...sameSite, "sec-fetch-mode": "cors", origin: "http://localhost:3000" })).statusCode, 403);
    assert.equal((await call("GET", { ...sameSite, "sec-fetch-mode": "cors", origin: "http://127.0.0.1:5173" })).statusCode, 200);
    assert.equal((await call("POST", { ...sameSite, "sec-fetch-mode": "cors", origin: "http://localhost:5173" })).statusCode, 200);
    // The hub's page itself, opened by a link from another port, still opens.
    assert.equal((await app.inject({ method: "GET", url: "/", headers: { ...sameSite, "sec-fetch-mode": "navigate" } })).statusCode, 200);
    await app.close();
  });

  it("takes NEF_DEV_ORIGIN as the development page instead", async () => {
    const app = Fastify();
    registerRequestGuard(app, [], devOriginsFromEnv("http://127.0.0.1:4000/"));
    app.get("/api/x", async () => ({ ok: true }));
    const call = (origin: string) => app.inject({ method: "GET", url: "/api/x", headers: { host: "127.0.0.1:8787", "sec-fetch-site": "same-site", "sec-fetch-mode": "cors", origin } });
    assert.equal((await call("http://127.0.0.1:4000")).statusCode, 200);
    assert.equal((await call("http://127.0.0.1:5173")).statusCode, 403);
    assert.deepEqual(devOriginsFromEnv(undefined), ["http://127.0.0.1:5173", "http://localhost:5173"]);
    await app.close();
  });

  it("refuses to be loaded into another page's frame, embed or object", async () => {
    const app = Fastify();
    registerRequestGuard(app);
    app.get("/", async (_request, reply) => reply.type("text/html; charset=utf-8").send("<p>page</p>"));
    const open = (headers: Record<string, string>) => app.inject({ method: "GET", url: "/", headers: { host: "127.0.0.1:8787", ...headers } });
    for (const dest of ["iframe", "frame", "embed", "object"]) {
      for (const site of ["cross-site", "same-site", "none"]) {
        assert.equal((await open({ "sec-fetch-site": site, "sec-fetch-mode": "navigate", "sec-fetch-dest": dest })).statusCode, 403, `${site} ${dest}`);
      }
    }
    // Opened as a page, by a link or typed: fine.
    assert.equal((await open({ "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" })).statusCode, 200);
    assert.equal((await open({ "sec-fetch-site": "none", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" })).statusCode, 200);
    assert.equal((await open({})).statusCode, 200);
    await app.close();
  });

  it("tells browsers never to frame it, sniff types or send a referrer, and gives pages a content policy", async () => {
    const app = Fastify();
    registerRequestGuard(app);
    app.get("/", async (_request, reply) => reply.type("text/html; charset=utf-8").send("<p>page</p>"));
    app.get("/own", async (_request, reply) => reply.type("text/html").header("content-security-policy", "default-src 'none'").send("<p>own</p>"));
    app.get("/api/x", async () => ({ ok: true }));
    for (const url of ["/", "/own", "/api/x", "/missing"]) {
      const res = await app.inject({ method: "GET", url, headers: { host: "127.0.0.1:8787" } });
      assert.equal(res.headers["x-frame-options"], "DENY", url);
      assert.equal(res.headers["x-content-type-options"], "nosniff", url);
      assert.equal(res.headers["referrer-policy"], "no-referrer", url);
    }
    const page = await app.inject({ method: "GET", url: "/", headers: { host: "127.0.0.1:8787" } });
    assert.equal(page.headers["content-security-policy"], PAGE_CSP);
    assert.match(PAGE_CSP, /frame-ancestors 'none'/);
    assert.match(PAGE_CSP, /script-src 'self' blob:/);
    assert.equal((await app.inject({ method: "GET", url: "/own", headers: { host: "127.0.0.1:8787" } })).headers["content-security-policy"], "default-src 'none'");
    assert.equal((await app.inject({ method: "GET", url: "/api/x", headers: { host: "127.0.0.1:8787" } })).headers["content-security-policy"], "frame-ancestors 'none'");
    // Refusals carry them too.
    assert.equal((await app.inject({ method: "GET", url: "/api/x", headers: { host: "evil.example.com" } })).headers["x-frame-options"], "DENY");
    await app.close();
  });
});

describe("error answers", () => {
  it("says nothing about the hub's insides on a 5xx, and keeps a 4xx's reason", async () => {
    const app = Fastify();
    const logged: string[] = [];
    registerErrorHandler(app, (line, error) => logged.push(`${line} ${(error as Error).message}`));
    app.get("/boom", async () => {
      throw new Error("SQLITE_CORRUPT at /Users/someone/data/nefarith.sqlite");
    });
    app.post("/echo", async (request) => request.body);
    const boom = await app.inject({ method: "GET", url: "/boom" });
    assert.equal(boom.statusCode, 500);
    assert.deepEqual(boom.json(), { error: SERVER_ERROR });
    assert.doesNotMatch(boom.body, /SQLITE|Users/);
    assert.equal(logged.length, 1);
    assert.match(logged[0]!, /GET \/boom failed: SQLITE_CORRUPT/);
    const bad = await app.inject({ method: "POST", url: "/echo", headers: { "content-type": "application/json" }, payload: "{not json" });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json().statusCode, 400);
    assert.equal(typeof bad.json().message, "string");
    await app.close();
  });
});
