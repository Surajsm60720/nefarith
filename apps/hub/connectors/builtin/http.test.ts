import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, it } from "vitest";
import type { Socket } from "node:net";
import { createPacer, pacedFetch } from "./anime.ts";
import { createGrafanaConnector } from "./grafana.ts";
import { addressKind, createGuardedFetch, embeddedV4, FetchRefused, MAX_BODY_BYTES, requestJson, requestText } from "./http.ts";

/**
 * The fetch guard: where a connector's request may go, redirects, the hub's own port, the body cap
 * and the timeout. A real server on 127.0.0.1 answers; names are resolved by a stand-in, so nothing
 * here leaves this machine.
 */

let server: Server;
let port = 0;
const seen: string[] = [];
/** Every connection the server took, and whether it has closed. */
const sockets: { socket: Socket; closed: boolean }[] = [];
const routes: Record<string, (req: IncomingMessage, res: ServerResponse) => void> = {
  "/ok": (_req, res) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ hello: "there" })),
  "/zipped": (_req, res) => res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" }).end(gzipSync(JSON.stringify({ packed: true }))),
  "/same": (_req, res) => res.writeHead(302, { location: "/ok" }).end(),
  "/metadata": (_req, res) => res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" }).end(),
  "/elsewhere": (_req, res) => res.writeHead(301, { location: `http://localhost:${port}/ok` }).end(),
  "/loop": (_req, res) => res.writeHead(302, { location: "/loop" }).end(),
  "/huge": (_req, res) => {
    // No Content-Length: the cap has to hold while reading.
    res.writeHead(200, { "content-type": "text/plain" });
    const chunk = "x".repeat(64 * 1024);
    let sent = 0;
    const pump = () => {
      while (sent <= MAX_BODY_BYTES + chunk.length) {
        sent += chunk.length;
        if (!res.write(chunk)) return void res.once("drain", pump);
      }
      res.end();
    };
    pump();
  },
  "/slow": () => {
    // Never answers.
  },
  "/empty": (_req, res) => res.writeHead(204).end(),
};

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url} host=${req.headers.host}`);
    const route = routes[(req.url ?? "").split("?")[0]!];
    if (route) route(req, res);
    else res.writeHead(404).end();
  });
  server.on("connection", (socket) => {
    const entry = { socket, closed: false };
    sockets.push(entry);
    socket.on("close", () => {
      entry.closed = true;
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const local = (path: string) => `http://127.0.0.1:${port}${path}`;
/** A name that resolves to these addresses. */
const names = (table: Record<string, string[]>) => async (hostname: string) => {
  const found = table[hostname];
  if (!found) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
  return found.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
};
const refused = async (work: Promise<unknown>, words: RegExp) => {
  await assert.rejects(work, (error: unknown) => {
    assert.ok(error instanceof FetchRefused, `expected a refusal, got ${String(error)}`);
    assert.match((error as Error).message, words);
    return true;
  });
};

describe("addressKind", () => {
  it("sorts addresses into loopback, private, public and blocked", () => {
    for (const ip of ["127.0.0.1", "::1", "[::1]", "::ffff:127.0.0.1"]) assert.equal(addressKind(ip), "loopback", ip);
    for (const ip of ["10.1.2.3", "192.168.1.20", "172.16.0.5", "172.31.255.1", "100.101.102.103", "fd7a:115c:a1e0::1", "::ffff:c0a8:0114"]) assert.equal(addressKind(ip), "private", ip);
    for (const ip of ["1.1.1.1", "93.184.216.34", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111"]) assert.equal(addressKind(ip), "public", ip);
    for (const ip of [
      "169.254.169.254", // cloud metadata
      "169.254.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "fe80::1",
      "ff02::1",
      "fd00:ec2::254", // AWS IPv6 metadata
      "::ffff:169.254.169.254",
      "::ffff:a9fe:a9fe", // the same, as the URL parser writes it
      "64:ff9b::a9fe:a9fe", // the same through NAT64
      "64:ff9b:1::a9fe:a9fe", // local-use NAT64
      "2002:a9fe:a9fe::1", // 6to4
      "::ffff:0:a9fe:a9fe", // IPv4-translated
      "::a9fe:a9fe", // IPv4-compatible
      "198.18.0.5", // benchmarking, as a literal
      "192.0.0.170",
      "not-an-address",
    ]) assert.equal(addressKind(ip), "blocked", ip);
    for (const ip of ["2002:c0a8:0101::1", "64:ff9b:1::a00:1", "0:0:0:0:0:ffff:c0a8:0101"]) assert.equal(addressKind(ip), "private", ip);
    assert.equal(addressKind("0:0:0:0:0:ffff:7f00:1"), "loopback");
    // The documentation ranges aren't routed; they're left as public.
    for (const ip of ["192.0.2.10", "198.51.100.7", "203.0.113.9"]) assert.equal(addressKind(ip), "public", ip);
  });

  it("finds the IPv4 address inside every IPv6 form that carries one", () => {
    assert.equal(embeddedV4("::ffff:10.0.0.1"), "10.0.0.1");
    assert.equal(embeddedV4("::ffff:a00:1"), "10.0.0.1");
    assert.equal(embeddedV4("[64:ff9b::a00:1]"), "10.0.0.1");
    assert.equal(embeddedV4("64:ff9b:1::a00:1"), "10.0.0.1");
    assert.equal(embeddedV4("2002:a00:1::"), "10.0.0.1");
    assert.equal(embeddedV4("::1"), null);
    assert.equal(embeddedV4("::"), null);
    assert.equal(embeddedV4("2606:4700:4700::1111"), null);
  });
});

describe("the fetch guard", () => {
  it("reads from an address on this machine over http, unpacking a compressed answer", async () => {
    const fetch = createGuardedFetch({ hubPort: 1 });
    assert.deepEqual((await requestJson(fetch, local("/ok"), { method: "GET" })).body, { hello: "there" });
    assert.deepEqual((await requestJson(fetch, local("/zipped"), { method: "GET" })).body, { packed: true });
    const empty = await fetch(local("/empty"));
    assert.equal(empty.status, 204);
  });

  it("follows a redirect on the same host, and refuses one to another host or to the metadata address", async () => {
    const fetch = createGuardedFetch({ hubPort: 1 });
    assert.deepEqual((await requestJson(fetch, local("/same"), { method: "GET" })).body, { hello: "there" });
    const before = seen.length;
    await refused(requestJson(fetch, local("/metadata"), { method: "GET" }), /another address \(169\.254\.169\.254\)/);
    await refused(requestJson(fetch, local("/elsewhere"), { method: "GET" }), /another address \(localhost:\d+\)/);
    // Only the redirecting requests themselves reached the server.
    assert.deepEqual(seen.slice(before).map((line) => line.split(" ")[1]), ["/metadata", "/elsewhere"]);
    await refused(fetch(local("/loop")), /too many times/);
  });

  it("never reaches the metadata address or other link-local, reserved or unspecified ones", async () => {
    const fetch = createGuardedFetch({ hubPort: 1 });
    for (const url of ["http://169.254.169.254/latest/meta-data/", "https://169.254.169.254/", "http://[fe80::1]/", "http://0.0.0.0:8080/", "http://2852039166/", "http://[::ffff:169.254.169.254]/"]) {
      await refused(fetch(url), /can't be reached from the hub/);
    }
    // A name that answers only with the metadata address.
    const named = createGuardedFetch({ hubPort: 1, resolve: names({ "meta.example": ["169.254.169.254", "fe80::1"] }) });
    await refused(named("https://meta.example/"), /can't be reached from the hub/);
  });

  it("drops the addresses a name may not reach and connects only to the rest", async () => {
    const fetch = createGuardedFetch({ hubPort: 1, resolve: names({ "mixed.example": ["169.254.169.254", "127.0.0.1"] }) });
    const before = seen.length;
    assert.equal((await fetch(`http://mixed.example:${port}/ok`)).status, 200);
    assert.deepEqual(seen.slice(before), [`GET /ok host=mixed.example:${port}`]);
  });

  it("lets a fixed public host answer from a fake-IP proxy's range, and nothing else there", async () => {
    // The proxy's address isn't refused for a name that must be public; it just doesn't answer here.
    const fake = createGuardedFetch({ reach: "public", hubPort: 1, timeoutMs: 300, resolve: names({ "api.example": ["198.18.0.5"] }) });
    await assert.rejects(fake("https://api.example/"), (error: unknown) => !/can't be reached from the hub|only reach the internet/.test((error as Error).message));
    // A literal one, or one for an address the owner typed, still is.
    await refused(fake("https://198.18.0.5/"), /can't be reached from the hub/);
    const typed = createGuardedFetch({ reach: "private", hubPort: 1, resolve: names({ "nas.example": ["198.18.0.5"] }) });
    await refused(typed("https://nas.example/"), /can't be reached from the hub/);
  });

  it("refuses the hub's own port on this machine, by address or by a name for it", async () => {
    const fetch = createGuardedFetch({ hubPort: port, resolve: names({ "localhost": ["127.0.0.1"], "sneaky.example": ["127.0.0.1"] }) });
    await refused(fetch(local("/ok")), /the hub's own address/);
    await refused(fetch(`http://localhost:${port}/ok`), /the hub's own address/);
    await refused(fetch(`http://sneaky.example:${port}/ok`), /the hub's own address/);
    // One of this machine's own LAN addresses on that port too.
    const own = createGuardedFetch({ hubPort: 8787, ownAddresses: () => ["192.168.1.5"] });
    await refused(own("http://192.168.1.5:8787/api/memories"), /the hub's own address/);
    // The same address written inside IPv6, either way round.
    await refused(own("http://[::ffff:192.168.1.5]:8787/api/memories"), /the hub's own address/);
    const mapped = createGuardedFetch({ hubPort: 8787, ownAddresses: () => ["::ffff:192.168.1.5"], resolve: names({ "me.example": ["192.168.1.5"] }) });
    await refused(mapped("http://me.example:8787/api/memories"), /the hub's own address/);
  });

  it("sends plain http only to the owner's own network", async () => {
    const fetch = createGuardedFetch({ hubPort: 1, resolve: names({ "public.example": ["93.184.216.34"], "nas.local": ["127.0.0.1"] }) });
    await refused(fetch("http://public.example/"), /plain http and isn't on your network, so the hub won't send to it/);
    await refused(fetch("http://93.184.216.34/"), /plain http and isn't on your network/);
    // A name on the network is fine (here it answers from this machine).
    assert.equal((await fetch(`http://nas.local:${port}/ok`)).status, 200);
  });

  it("keeps a manifest's fixed host on the internet, and an address the owner typed on their network", async () => {
    const publicOnly = createGuardedFetch({ reach: "public", hubPort: 1, resolve: names({ "rebind.example": ["127.0.0.1"], "router.example": ["192.168.1.1"] }) });
    await refused(publicOnly("https://rebind.example/"), /only reach the internet/);
    await refused(publicOnly("https://router.example/"), /only reach the internet/);
    await refused(publicOnly(local("/ok")), /only reach the internet/);
    const privateOnly = createGuardedFetch({ reach: "private", hubPort: 1, resolve: names({ "far.example": ["93.184.216.34"] }) });
    await refused(privateOnly("https://far.example/"), /isn't on your network/);
    assert.equal((await privateOnly(local("/ok"))).status, 200);
  });

  it("refuses other schemes and addresses with a name and password in them", async () => {
    const fetch = createGuardedFetch({ hubPort: 1 });
    await refused(fetch("file:///etc/passwd"), /only http and https/);
    await refused(fetch(`http://user:pass@127.0.0.1:${port}/ok`), /name and password/);
  });

  it("stops reading past the 4 MB cap, with or without a Content-Length", async () => {
    const fetch = createGuardedFetch({ hubPort: 1 });
    await assert.rejects(requestText(fetch, local("/huge"), { method: "GET" }), /too large to read/);
    const raw = await fetch(local("/huge"));
    await assert.rejects(raw.text(), /too large to read/);
  });

  it("tells a built-in's Settings check plainly when its typed http address is on the internet", async () => {
    const fetch = createGuardedFetch({ hubPort: 1, resolve: names({ "grafana.example": ["93.184.216.34"] }) });
    const grafana = createGrafanaConnector({ fetch, now: () => Date.now() });
    const ctx = { config: { url: "http://grafana.example:3000" }, secret: () => "a-token", accounts: [], secretFor: () => "a-token", signal: AbortSignal.timeout(5000) };
    await assert.rejects(grafana.check!(ctx as never), /plain http and isn't on your network, so the hub won't send to it\. Use https, or an address on your network/);
  });

  it("closes a kept-alive connection once it sits idle", async () => {
    const fetch = createGuardedFetch({ hubPort: 1, idleMs: 150 });
    const before = sockets.length;
    await (await fetch(local("/ok"))).text();
    const opened = sockets.slice(before);
    assert.equal(opened.length, 1);
    assert.equal(opened[0]!.closed, false);
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(opened[0]!.closed, true);
  });

  it("says why a request failed by its code, never by the message (which can name an address)", async () => {
    const failing = (error: unknown) => async () => Promise.reject(error);
    const direct = Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:443"), { code: "ECONNREFUSED" });
    await assert.rejects(requestText(failing(direct), "https://x.example/", { method: "GET" }), (error: unknown) => (error as Error).message === "couldn't reach it (ECONNREFUSED)");
    const wrapped = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    await assert.rejects(requestText(failing(wrapped), "https://x.example/", { method: "GET" }), (error: unknown) => (error as Error).message === "couldn't reach it (ENOTFOUND)");
    // AniList and MyAnimeList go through the same words.
    const deps = { fetch: failing(direct), now: () => Date.now(), sleep: async () => undefined };
    await assert.rejects(pacedFetch(createPacer("AniList", deps), deps, "https://graphql.anilist.co", { method: "POST", signal: AbortSignal.timeout(5000) }), (error: unknown) => {
      assert.equal((error as Error).message, "couldn't reach it (ECONNREFUSED)");
      return true;
    });
  });

  it("gives up on a service that doesn't answer", async () => {
    const fetch = createGuardedFetch({ hubPort: 1, timeoutMs: 150 });
    await refused(requestJson(fetch, local("/slow"), { method: "GET" }), /didn't answer in time/);
  });
});
