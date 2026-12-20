import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { NetworkInterfaceInfo } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance, type InjectOptions } from "fastify";
import { afterAll, beforeAll, describe, it } from "vitest";
import { loadAgents } from "./agents.ts";
import { createAnthropic } from "./anthropic.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { isLocalOnlyRoute, isOpenRoute, PAIR_PAGE, registerDeviceAuth, registerDeviceRoutes } from "./device-routes.ts";
import { createDeviceStore, hashToken, type PhoneAccess } from "./devices.ts";
import type { AccessStatus } from "./phone-access.ts";
import { request as httpRequest } from "node:http";
import { registerRequestGuard } from "./request-guard.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createSwitchableVoice } from "./voice.ts";

const T0 = Date.parse("2026-12-07T10:00:00.000Z");
const nic = (address: string): NetworkInterfaceInfo => ({ address, netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: `${address}/24` });
const interfaces = () => ({ en0: [nic("192.168.1.20")], utun4: [nic("100.101.102.103")] });
const tailscaleName = async () => "studio.tail1234.ts.net";
/** A stand-in for the phone listener (phone-access.ts), with access as given. */
const fakeAccess = (initial: PhoneAccess, port = 8787) => {
  let access = { ...initial };
  const status = (): AccessStatus => ({ ...access, forced: { tailnet: false, lan: false }, listening: access.tailnet || access.lan ? "network" : "local", port, error: null, errorCode: null, blocked: null });
  return { status, set: async (next: PhoneAccess) => ((access = { ...next }), status()) };
};

/** A phone on the LAN. */
const PHONE = "192.168.1.50";
const remote = (opts: InjectOptions & { token?: string; from?: string }): InjectOptions => {
  const { token, from, ...rest } = opts;
  return {
    ...rest,
    remoteAddress: from ?? PHONE,
    headers: { host: "192.168.1.20:8787", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(rest.headers as Record<string, string> | undefined) },
  };
};

describe("pairing routes", () => {
  let t = T0;
  const db = new DatabaseSync(":memory:");
  const devices = createDeviceStore(db, { hubName: () => "Studio" });
  const broadcasts: [string, unknown][] = [];
  const closed: string[] = [];
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify();
    registerRequestGuard(app);
    registerDeviceAuth(app, { devices, now: () => new Date(t) });
    registerDeviceRoutes(app, {
      devices,
      events: { broadcast: (event, data) => void broadcasts.push([event, data]), closeDevice: (id) => (closed.push(id), 0) },
      access: fakeAccess({ tailnet: true, lan: true }),
      now: () => new Date(t),
      tailscaleName,
      interfaces,
      pairLimit: 1000,
    });
    app.get("/api/threads", async (request) => ({ device: request.device?.id ?? null }));
    app.get("/api/client", async (request) => ({ client: request.headers["x-nef-client"] ?? null, ax: request.headers["x-nef-ax"] ?? null, results: request.headers["x-nef-results"] ?? null }));
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    db.close();
  });

  const newCode = async () => (await app.inject({ method: "POST", url: "/api/devices/pairing" })).json() as { code: string; secret: string; expiresAt: string; link: string };

  it("gives this machine a code, a secret and a link with every address, shared by every screen", async () => {
    const res = await app.inject({ method: "POST", url: "/api/devices/pairing" });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["cache-control"], "no-store");
    const body = res.json();
    assert.match(body.code, /^\d{6}$/);
    assert.match(body.secret, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(body.expiresAt, new Date(T0 + 10 * 60_000).toISOString());
    assert.deepEqual(body.hub, devices.hub());
    assert.equal(body.hub.name, "Studio");
    assert.equal(body.listening, "network");
    assert.deepEqual(body.addresses, [
      { kind: "tailscale", url: "http://studio.tail1234.ts.net:8787" },
      { kind: "tailscale", url: "http://100.101.102.103:8787" },
      { kind: "lan", url: "http://192.168.1.20:8787" },
      { kind: "local", url: "http://127.0.0.1:8787" },
    ]);
    const link = new URL(body.link);
    assert.equal(link.protocol, "nefarith:");
    assert.equal(link.host, "pair");
    assert.equal(link.searchParams.get("h"), body.hub.id);
    assert.equal(link.searchParams.get("n"), "Studio");
    assert.equal(link.searchParams.get("s"), body.secret);
    assert.deepEqual(link.searchParams.getAll("u"), body.addresses.filter((a: { kind: string }) => a.kind !== "local").map((a: { url: string }) => a.url));
    assert.equal(body.link.includes(body.code), false);

    // Another Settings screen asking gets the same live code, so neither shows a dead one.
    const again = await newCode();
    assert.equal(again.secret, body.secret);
    assert.equal(again.code, body.code);
    assert.equal((await app.inject(remote({ method: "POST", url: "/api/pair", payload: { secret: again.secret, platform: "ios" } }))).statusCode, 200);
  });

  it("pairs a phone by secret and a browser by code, once each, and the token works", async () => {
    broadcasts.length = 0;
    const { secret } = await newCode();
    const res = await app.inject(remote({ method: "POST", url: "/api/pair", payload: { secret, name: "Suraj's iPhone", platform: "ios" } }));
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["set-cookie"], undefined);
    const body = res.json() as { token: string; deviceId: string; hub: { id: string } };
    assert.match(body.token, /^nef_/);
    assert.deepEqual(body.hub, devices.hub());
    assert.deepEqual(broadcasts, [["devices", { changed: body.deviceId, change: "paired" }]]);
    const again = await app.inject(remote({ method: "POST", url: "/api/pair", payload: { secret, name: "Thief", platform: "ios" } }));
    assert.equal(again.statusCode, 410);
    assert.equal(again.json().reason, "none");
    const me = await app.inject(remote({ method: "GET", url: "/api/threads", token: body.token }));
    assert.deepEqual(me.json(), { device: body.deviceId });
    const stored = devices.get(body.deviceId)!;
    assert.equal(stored.name, "Suraj's iPhone");
    assert.equal(stored.last_address, PHONE);

    const { code } = await newCode();
    const web = await app.inject(remote({ method: "POST", url: "/api/pair", payload: { code: code.replace(/^(\d{3})/, "$1 "), platform: "web" } }));
    assert.equal(web.statusCode, 200);
    const token = web.json().token as string;
    assert.equal(web.headers["set-cookie"], `nef_device=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`);
    assert.equal(devices.get(web.json().deviceId)!.name, "Browser");
    const byCookie = await app.inject(remote({ method: "GET", url: "/api/threads", headers: { cookie: `nef_device=${token}` } }));
    assert.equal(byCookie.statusCode, 200);
    assert.deepEqual(byCookie.json(), { device: web.json().deviceId });
    // Never from the query string.
    assert.equal((await app.inject(remote({ method: "GET", url: `/api/threads?token=${token}` }))).statusCode, 401);
    assert.equal((await app.inject(remote({ method: "GET", url: `/api/threads?nef_device=${token}` }))).statusCode, 401);
    // A change signed in by cookie must come from a page this hub served, not another tailnet machine's.
    const cookie = `nef_device=${token}`;
    for (const origin of [undefined, "http://other.tail1234.ts.net:3000", "http://192.168.1.21:8787"]) {
      const res = await app.inject(remote({ method: "DELETE", url: "/api/devices/me", headers: { cookie, ...(origin ? { origin } : {}) } }));
      assert.equal(res.statusCode, 403, String(origin));
    }
    const own = await app.inject(remote({ method: "DELETE", url: "/api/devices/me", headers: { cookie, origin: "http://192.168.1.20:8787" } }));
    assert.equal(own.statusCode, 200);
  });

  it("refuses an expired code", async () => {
    const { code } = await newCode();
    t += 10 * 60_000;
    const res = await app.inject(remote({ method: "POST", url: "/api/pair", payload: { code, platform: "ios" } }));
    assert.equal(res.statusCode, 410);
    assert.equal(res.json().reason, "expired");
  });

  it("burns the code after five wrong ones", async () => {
    const { code } = await newCode();
    const wrong = code === "000000" ? "000001" : "000000";
    for (let left = 4; left >= 1; left--) {
      const res = await app.inject(remote({ method: "POST", url: "/api/pair", payload: { code: wrong, platform: "ios" } }));
      assert.equal(res.statusCode, 401);
      assert.deepEqual(res.json(), { error: "That code isn't right.", reason: "wrong", attemptsLeft: left });
    }
    const fifth = await app.inject(remote({ method: "POST", url: "/api/pair", payload: { code: wrong, platform: "ios" } }));
    assert.equal(fifth.statusCode, 410);
    assert.equal(fifth.json().reason, "burned");
    const right = await app.inject(remote({ method: "POST", url: "/api/pair", payload: { code, platform: "ios" } }));
    assert.equal(right.statusCode, 410);
  });

  it("rejects malformed pairing requests without counting them", async () => {
    const { code } = await newCode();
    for (const payload of [{ platform: "ios" }, { code: "12345", platform: "ios" }, { code, platform: "android" }, { code, platform: "ios", admin: true }, { code, platform: "ios", name: "\u0000 " }]) {
      const res = await app.inject(remote({ method: "POST", url: "/api/pair", payload }));
      assert.equal(res.statusCode, 400, JSON.stringify(payload));
    }
    assert.equal((await app.inject(remote({ method: "POST", url: "/api/pair", payload: { code, platform: "ios" } }))).statusCode, 200);
  });

  it("lists, renames and removes devices from this machine only, never showing a token", async () => {
    const { secret } = await newCode();
    const paired = (await app.inject(remote({ method: "POST", url: "/api/pair", payload: { secret, name: "Spare phone", platform: "ios" } }))).json() as { token: string; deviceId: string };
    const list = await app.inject({ method: "GET", url: "/api/devices" });
    assert.equal(list.statusCode, 200);
    assert.ok(list.json().devices.some((d: { id: string }) => d.id === paired.deviceId));
    assert.equal(list.body.includes(paired.token), false);
    assert.equal(list.body.includes(hashToken(paired.token)), false);
    assert.equal(list.body.includes("token"), false);

    for (const [method, url] of [["GET", "/api/devices"], ["POST", "/api/devices/pairing"], ["PATCH", `/api/devices/${paired.deviceId}`], ["DELETE", `/api/devices/${paired.deviceId}`]] as const) {
      const res = await app.inject(remote({ method, url, token: paired.token, payload: method === "PATCH" ? { name: "Mine now" } : undefined }));
      assert.equal(res.statusCode, 403, `${method} ${url}`);
      assert.equal(res.json().reason, "local-only");
    }

    broadcasts.length = 0;
    const renamed = await app.inject({ method: "PATCH", url: `/api/devices/${paired.deviceId}`, payload: { name: "  Work   phone " } });
    assert.deepEqual(renamed.json().device.name, "Work phone");
    assert.equal((await app.inject({ method: "PATCH", url: "/api/devices/nope", payload: { name: "x" } })).statusCode, 404);
    assert.equal((await app.inject({ method: "PATCH", url: `/api/devices/${paired.deviceId}`, payload: { name: "" } })).statusCode, 400);
    closed.length = 0;
    const removed = await app.inject({ method: "DELETE", url: `/api/devices/${paired.deviceId}` });
    assert.deepEqual(removed.json(), { removed: paired.deviceId });
    assert.deepEqual(closed, [paired.deviceId]);
    assert.deepEqual(broadcasts, [
      ["devices", { changed: paired.deviceId, change: "renamed" }],
      ["devices", { changed: paired.deviceId, change: "removed" }],
    ]);
    assert.equal((await app.inject({ method: "DELETE", url: `/api/devices/${paired.deviceId}` })).statusCode, 404);
    const revoked = await app.inject(remote({ method: "GET", url: "/api/threads", token: paired.token }));
    assert.equal(revoked.statusCode, 401);
    assert.equal(revoked.json().reason, "unpaired");
  });

  it("lets a phone see and unlink itself", async () => {
    const { secret } = await newCode();
    const paired = (await app.inject(remote({ method: "POST", url: "/api/pair", payload: { secret, platform: "ios" } }))).json() as { token: string; deviceId: string };
    const me = await app.inject(remote({ method: "GET", url: "/api/devices/me", token: paired.token }));
    assert.equal(me.json().device.id, paired.deviceId);
    assert.equal(me.json().device.name, "iPhone");
    assert.equal((await app.inject({ method: "GET", url: "/api/devices/me" })).statusCode, 404);
    closed.length = 0;
    const gone = await app.inject(remote({ method: "DELETE", url: "/api/devices/me", token: paired.token }));
    assert.deepEqual(gone.json(), { removed: paired.deviceId });
    assert.match(String(gone.headers["set-cookie"]), /^nef_device=;.*Max-Age=0$/);
    assert.deepEqual(closed, [paired.deviceId]);
    assert.equal((await app.inject(remote({ method: "GET", url: "/api/devices/me", token: paired.token }))).statusCode, 401);
  });

  it("never lets a phone speak for the Mac app", async () => {
    const { secret } = await newCode();
    const paired = (await app.inject(remote({ method: "POST", url: "/api/pair", payload: { secret, platform: "ios" } }))).json() as { token: string };
    const mac = { "x-nef-client": "macos", "x-nef-ax": "1", "x-nef-results": "1" };
    assert.deepEqual((await app.inject(remote({ method: "GET", url: "/api/client", token: paired.token, headers: mac }))).json(), { client: "ios", ax: null, results: null });
    assert.deepEqual((await app.inject({ method: "GET", url: "/api/client", headers: mac })).json(), { client: "macos", ax: "1", results: "1" });
  });

  it("turns phone access on and off from this machine only", async () => {
    broadcasts.length = 0;
    const on = await app.inject({ method: "PUT", url: "/api/devices/access", payload: { tailnet: true, lan: false } });
    assert.equal(on.statusCode, 200);
    assert.deepEqual({ ...(on.json() as AccessStatus), port: 0 }, { tailnet: true, lan: false, forced: { tailnet: false, lan: false }, listening: "network", port: 0, error: null, errorCode: null, blocked: null });
    assert.deepEqual(broadcasts, [["devices", { change: "access" }]]);
    assert.equal((await app.inject({ method: "GET", url: "/api/devices/access" })).json().lan, false);
    for (const payload of [{ tailnet: true }, { tailnet: "yes", lan: false }, { tailnet: true, lan: false, wan: true }]) {
      assert.equal((await app.inject({ method: "PUT", url: "/api/devices/access", payload })).statusCode, 400);
    }
    const { secret } = await newCode();
    const paired = (await app.inject(remote({ method: "POST", url: "/api/pair", payload: { secret, platform: "ios" } }))).json() as { token: string };
    assert.equal((await app.inject(remote({ method: "GET", url: "/api/devices/access", token: paired.token }))).statusCode, 403);
    assert.equal((await app.inject(remote({ method: "PUT", url: "/api/devices/access", token: paired.token, payload: { tailnet: true, lan: true } }))).statusCode, 403);
    assert.equal((await app.inject(remote({ method: "PUT", url: "/api/devices/access", payload: { tailnet: true, lan: true } }))).statusCode, 401);
    await app.inject({ method: "PUT", url: "/api/devices/access", payload: { tailnet: true, lan: true } });
  });

  it("serves the browser pairing page to anyone, with nothing loaded from elsewhere", async () => {
    const res = await app.inject(remote({ method: "GET", url: "/pair" }));
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers["content-type"]), /^text\/html/);
    assert.match(String(res.headers["content-security-policy"]), /default-src 'none'/);
    assert.equal(res.body, PAIR_PAGE);
    assert.equal(/https?:\/\//.test(PAIR_PAGE), false);
    assert.match(PAIR_PAGE, /platform: "web"/);
    assert.match(PAIR_PAGE, /location\.replace\("\/"\)/);
  });

  it("limits pairing tries per address", async () => {
    const limited = Fastify();
    registerDeviceAuth(limited, { devices });
    registerDeviceRoutes(limited, { devices, events: { broadcast() {}, closeDevice: () => 0 }, access: fakeAccess({ tailnet: false, lan: false }), tailscaleName, interfaces, pairLimit: 3 });
    for (let i = 0; i < 3; i++) assert.equal((await limited.inject(remote({ method: "POST", url: "/api/pair", payload: { code: "000000", platform: "ios" } }))).statusCode, 410);
    const blocked = await limited.inject(remote({ method: "POST", url: "/api/pair", payload: { code: "000000", platform: "ios" } }));
    assert.equal(blocked.statusCode, 429);
    assert.equal(blocked.headers["retry-after"], "60");
    assert.equal((await limited.inject(remote({ method: "POST", url: "/api/pair", from: "192.168.1.51", payload: { code: "000000", platform: "ios" } }))).statusCode, 410);
    // Phone access off: the UI is told so, and the link offers only this machine.
    const off = (await limited.inject({ method: "POST", url: "/api/devices/pairing" })).json();
    assert.equal(off.listening, "local");
    assert.deepEqual(off.addresses, [{ kind: "local", url: "http://127.0.0.1:8787" }]);
    await limited.close();
  });

  it("takes a change on this machine from the Mac app, curl or its own page, never from another page", async () => {
    const post = (headers: Record<string, string>) => app.inject({ method: "POST", url: "/api/devices/pairing", headers: { host: "127.0.0.1:8787", ...headers } });
    // Native clients and curl: no Origin, no Sec-Fetch-Site.
    assert.equal((await post({})).statusCode, 200);
    assert.equal((await post({ "x-nef-client": "macos" })).statusCode, 200);
    // The page this hub served, and the development page proxied from :5173.
    assert.equal((await post({ origin: "http://127.0.0.1:8787", "sec-fetch-site": "same-origin" })).statusCode, 200);
    assert.equal((await post({ origin: "http://127.0.0.1:5173", "sec-fetch-site": "same-origin" })).statusCode, 200);
    // Another page open in a browser on this Mac: another local server, a LAN device's page.
    for (const headers of <Record<string, string>[]>[
      { origin: "http://localhost:3000", "sec-fetch-site": "same-site" },
      { origin: "http://192.168.1.1", "sec-fetch-site": "cross-site" },
      { origin: "http://localhost:3000" },
      { "sec-fetch-site": "cross-site" },
    ]) {
      const res = await post(headers);
      assert.equal(res.statusCode, 403, JSON.stringify(headers));
    }
    // Reading stays open to this machine, but not to another page on it (16 Dec: same-site, another port).
    assert.equal((await app.inject({ method: "GET", url: "/api/threads", headers: { host: "127.0.0.1:8787" } })).statusCode, 200);
    assert.equal((await app.inject({ method: "GET", url: "/api/threads", headers: { host: "127.0.0.1:8787", origin: "http://localhost:3000", "sec-fetch-site": "same-site" } })).statusCode, 403);
  });

  it("knows which routes are open and which stay on this machine", () => {
    assert.ok(isOpenRoute("GET", "/api/health"));
    assert.ok(isOpenRoute("POST", "/api/pair"));
    assert.ok(isOpenRoute("GET", "/pair"));
    assert.equal(isOpenRoute("POST", "/api/health"), false);
    // Open so a relaunched Mac app can tell its old hub; the handler says little without the local token.
    assert.ok(isOpenRoute("GET", "/api/health/identity"));
    assert.equal(isOpenRoute("GET", undefined), false);
    assert.ok(isLocalOnlyRoute("POST", "/api/mac/results"));
    assert.ok(isLocalOnlyRoute("GET", "/api/mac/anything"));
    assert.ok(isLocalOnlyRoute("PUT", "/api/connectors/:id/accounts/:account/secrets"));
    assert.ok(isLocalOnlyRoute("POST", "/api/voice/check"));
    assert.ok(isLocalOnlyRoute("POST", "/api/voice/recalibrate"));
    assert.equal(isLocalOnlyRoute("GET", "/api/voice/drift"), false);
    assert.equal(isLocalOnlyRoute("GET", "/api/devices/me"), false);
    assert.equal(isLocalOnlyRoute("DELETE", "/api/devices/me"), false);
    assert.equal(isLocalOnlyRoute("PATCH", "/api/connectors/:id"), false);
  });
});

describe("hub with linked devices", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-devices-app-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite"), live2dDir: join(dir, "live2d"), port: 8899 };
  let db: Db;
  let app: FastifyInstance;
  let token = "";
  let deviceId = "";

  beforeAll(async () => {
    db = openDb(cfg);
    app = await createApp({
      cfg,
      db,
      anthropic: createAnthropic(cfg),
      voice: createSwitchableVoice(cfg),
      speechCache: createSpeechCache(),
      agents: loadAgents(cfg.root),
      // The phone listener on a free port, letting this test's own loopback connections through.
      network: { tailscaleName, interfaces, phonePort: 0, allowSource: () => true },
    });
    const { secret } = (await app.inject({ method: "POST", url: "/api/devices/pairing" })).json() as { secret: string };
    const paired = (await app.inject(remote({ method: "POST", url: "/api/pair", payload: { secret, name: "Test phone", platform: "ios" } }))).json() as { token: string; deviceId: string };
    token = paired.token;
    deviceId = paired.deviceId;
  });

  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("trusts this machine as before and asks everyone else for a token", async () => {
    assert.equal((await app.inject({ method: "GET", url: "/api/threads" })).statusCode, 200);
    assert.equal((await app.inject({ method: "GET", url: "/api/threads", remoteAddress: "::1" })).statusCode, 200);
    assert.equal((await app.inject({ method: "GET", url: "/api/threads", remoteAddress: "::ffff:127.0.0.1" })).statusCode, 200);
    for (const from of [PHONE, "100.101.1.2", "::ffff:192.168.1.50", "fd7a:115c:a1e0::5"]) {
      const res = await app.inject(remote({ method: "GET", url: "/api/threads", from }));
      assert.equal(res.statusCode, 401, from);
      assert.equal(res.json().reason, "unpaired");
    }
    // Through a proxy on this machine (tailscale serve, nginx): not this machine.
    for (const header of ["x-forwarded-for", "forwarded", "x-real-ip"]) {
      const res = await app.inject({ method: "GET", url: "/api/threads", remoteAddress: "127.0.0.1", headers: { [header]: "127.0.0.1" } });
      assert.equal(res.statusCode, 401, header);
    }
    assert.equal((await app.inject({ method: "GET", url: "/api/threads", remoteAddress: "127.0.0.1", headers: { "x-forwarded-for": "100.70.1.2", authorization: `Bearer ${token}` } })).statusCode, 200);
    assert.equal((await app.inject(remote({ method: "GET", url: "/api/threads", token }))).statusCode, 200);
    assert.equal((await app.inject(remote({ method: "GET", url: "/api/threads", token: token.slice(0, -1) + (token.endsWith("A") ? "B" : "A") }))).statusCode, 401);
    assert.equal((await app.inject(remote({ method: "GET", url: "/api/threads", headers: { authorization: token } }))).statusCode, 401);
    // Routes that don't exist say nothing to a stranger.
    assert.equal((await app.inject(remote({ method: "GET", url: "/api/nothing-here" }))).statusCode, 401);
    assert.equal((await app.inject(remote({ method: "GET", url: "/api/nothing-here", token }))).statusCode, 404);
    // Only a Host naming this machine counts: a LAN or tailnet name over loopback is a proxy or a tunnel.
    assert.equal((await app.inject({ method: "GET", url: "/api/threads", headers: { host: "127.0.0.1:8787" } })).statusCode, 200);
    assert.equal((await app.inject({ method: "GET", url: "/api/threads", headers: { host: "[::1]:8787" } })).statusCode, 200);
    for (const host of ["192.168.1.20:8787", "studio.local", "studio.tail1234.ts.net", "127.0.0.2:8787"]) {
      assert.equal((await app.inject({ method: "GET", url: "/api/threads", headers: { host } })).statusCode, 401, host);
    }
    // The request guard still runs first.
    assert.equal((await app.inject({ method: "GET", url: "/api/threads", headers: { host: "rebind.attacker.com" } })).statusCode, 403);
  });

  it("answers health to anyone, but only says which hub it is until the device is linked", async () => {
    const open = await app.inject(remote({ method: "GET", url: "/api/health" }));
    assert.equal(open.statusCode, 200);
    // The id the phone checks before pairing; not the hub's name.
    assert.deepEqual(open.json(), { ok: true, apiVersion: 1, hub: { id: db.devices.hub().id } });
    const paired = await app.inject(remote({ method: "GET", url: "/api/health", token }));
    assert.deepEqual(paired.json().hub, db.devices.hub());
    const identity = await app.inject({ method: "GET", url: "/api/health/identity" });
    assert.deepEqual(identity.json().hub, db.devices.hub());
    assert.equal((await app.inject(remote({ method: "GET", url: "/api/health/identity" }))).statusCode, 401);
  });

  it("with NEF_LOCAL_TOKEN set, wants it from this machine too (header or cookie), and leaves phones as they were", async () => {
    const before = process.env.NEF_LOCAL_TOKEN;
    const secret = "a".repeat(43) + "Z";
    try {
      process.env.NEF_LOCAL_TOKEN = secret;
      for (const url of ["/api/threads", "/api/memories", "/api/settings", "/api/devices"]) {
        assert.equal((await app.inject({ method: "GET", url })).statusCode, 401, url);
        assert.equal((await app.inject({ method: "GET", url, headers: { "x-nef-local-token": secret } })).statusCode, 200, url);
        assert.equal((await app.inject({ method: "GET", url, headers: { cookie: `theme=dark; nef_local=${secret}` } })).statusCode, 200, url);
      }
      for (const wrong of ["", "nope", secret.slice(0, -1), secret + "x"]) {
        assert.equal((await app.inject({ method: "GET", url: "/api/memories", headers: { "x-nef-local-token": wrong } })).statusCode, 401, wrong);
        assert.equal((await app.inject({ method: "GET", url: "/api/memories", headers: { cookie: `nef_local=${wrong}` } })).statusCode, 401, wrong);
      }
      // A page without the cookie is sent to pairing; the pairing routes stay open.
      const page = await app.inject({ method: "GET", url: "/", headers: { accept: "text/html" } });
      assert.equal(page.statusCode, 302);
      assert.equal((await app.inject({ method: "GET", url: "/pair" })).statusCode, 200);
      // Mac-only routes want the token as well.
      assert.equal((await app.inject({ method: "POST", url: "/api/devices/pairing" })).statusCode, 401);
      assert.equal((await app.inject({ method: "POST", url: "/api/devices/pairing", headers: { "x-nef-local-token": secret } })).statusCode, 200);
      // The token never makes a proxied or phone request this machine.
      assert.equal((await app.inject({ method: "GET", url: "/api/devices", headers: { "x-nef-local-token": secret, "x-forwarded-for": "100.70.1.2" } })).statusCode, 401);
      assert.equal((await app.inject(remote({ method: "GET", url: "/api/devices", headers: { "x-nef-local-token": secret } }))).statusCode, 401);
      // Phones: unchanged.
      assert.equal((await app.inject(remote({ method: "GET", url: "/api/threads", token }))).statusCode, 200);
      assert.equal((await app.inject(remote({ method: "GET", url: "/api/devices", token }))).statusCode, 403);
      // Health without the token says only which hub; identity tells a relaunched Mac app the pid and launcher.
      assert.deepEqual((await app.inject({ method: "GET", url: "/api/health" })).json(), { ok: true, apiVersion: 1, hub: { id: db.devices.hub().id } });
      const identity = (await app.inject({ method: "GET", url: "/api/health/identity" })).json();
      assert.deepEqual(Object.keys(identity).sort(), ["launcher", "pid"]);
      assert.equal(identity.pid, process.pid);
    } finally {
      if (before === undefined) delete process.env.NEF_LOCAL_TOKEN;
      else process.env.NEF_LOCAL_TOKEN = before;
    }
    assert.equal((await app.inject({ method: "GET", url: "/api/memories" })).statusCode, 200);
  });

  it("sends a browser that isn't linked to the pairing page", async () => {
    const page = await app.inject(remote({ method: "GET", url: "/", headers: { accept: "text/html,application/xhtml+xml" } }));
    assert.equal(page.statusCode, 302);
    assert.equal(page.headers.location, "/pair");
    assert.equal((await app.inject(remote({ method: "GET", url: "/pair" }))).statusCode, 200);
    assert.equal((await app.inject(remote({ method: "GET", url: "/live2d/build/index.json" }))).statusCode, 401);
  });

  it("keeps Mac-only, device and connector-token routes on this machine, even with a token", async () => {
    const native = { "x-nef-client": "macos" };
    const cases: InjectOptions[] = [
      { method: "POST", url: "/api/mac/replies", payload: { id: "00000000-0000-4000-8000-000000000000", ok: true }, headers: native },
      { method: "POST", url: "/api/mac/results", payload: { id: "x", status: "done" }, headers: native },
      { method: "PUT", url: "/api/connectors/system/secrets", payload: {}, headers: native },
      { method: "PUT", url: "/api/connectors/system/accounts/new/secrets", payload: {}, headers: native },
      { method: "DELETE", url: "/api/connectors/system/accounts/default", headers: native },
      { method: "POST", url: "/api/devices/pairing" },
      { method: "GET", url: "/api/devices/access" },
      { method: "PUT", url: "/api/devices/access", payload: { tailnet: true, lan: true } },
      { method: "GET", url: "/api/devices" },
      { method: "PATCH", url: `/api/devices/${deviceId}`, payload: { name: "x" } },
      { method: "DELETE", url: `/api/devices/${deviceId}` },
    ];
    for (const request of cases) {
      const anonymous = await app.inject(remote(request));
      assert.equal(anonymous.statusCode, 401, `${request.method} ${request.url} without a token`);
      const linked = await app.inject(remote({ ...request, token }));
      assert.equal(linked.statusCode, 403, `${request.method} ${request.url} with a token`);
    }
    // The Mac app itself still gets through.
    assert.deepEqual((await app.inject({ method: "PUT", url: "/api/connectors/system/secrets", payload: {}, headers: native })).json(), { secrets: [] });
    assert.deepEqual((await app.inject({ method: "POST", url: "/api/mac/replies", payload: { id: "00000000-0000-4000-8000-000000000000", ok: true }, headers: native })).json(), { waiting: false });
    // What only the Mac app may do: a phone saying it's the Mac isn't.
    const noAsk = await app.inject(remote({ method: "PATCH", url: "/api/connectors/system", payload: { askFirst: false }, headers: native, token }));
    assert.equal(noAsk.statusCode, 403);
    assert.equal(noAsk.json().reason, "native-only");
    // Ordinary connector reads work from a linked phone.
    assert.equal((await app.inject(remote({ method: "GET", url: "/api/connectors", token }))).statusCode, 200);
  });

  it("lets a linked phone run connectors from its Settings, but never sees or sets a token or a sign-in", async () => {
    const TOKEN = "glsa_phone-test-secret-value-1234";
    const native = { "x-nef-client": "macos" };
    // The Mac app pushes Grafana's token: from now on its address is the Mac's to change.
    assert.equal((await app.inject({ method: "PUT", url: "/api/connectors/grafana/secrets", payload: { token: TOKEN }, headers: native })).statusCode, 200);
    const before = (await app.inject({ method: "GET", url: "/api/connectors" })).json() as { connectors: { id: string; enabled: boolean; allowChanges: boolean }[] };
    const was = before.connectors.find((c) => c.id === "grafana")!;

    // On, Allow changes and plain settings: asked for from the phone, held until the Mac app confirms them.
    const on = await app.inject(remote({ method: "PATCH", url: "/api/connectors/grafana", token, payload: { enabled: true, allowChanges: true, config: { prometheus_uid: "prom-main" } } }));
    assert.equal(on.statusCode, 200, on.body);
    type Held = { enabled?: true; allowChanges?: true; config?: Record<string, string>; device: string; deviceName: string; at: string };
    const view = on.json() as { enabled: boolean; allowChanges: boolean; config: { key: string; value: string; macOnly: boolean }[]; held: Held; note: string };
    assert.equal(view.enabled, was.enabled);
    assert.equal(view.allowChanges, was.allowChanges);
    assert.equal(view.config.find((f) => f.key === "prometheus_uid")?.value, "");
    assert.deepEqual([view.held.enabled, view.held.allowChanges, view.held.config, view.held.device], [true, true, { prometheus_uid: "prom-main" }, deviceId]);
    assert.match(view.note, /confirm it in Settings on the Mac/);
    assert.deepEqual(Object.fromEntries(view.config.map((f) => [f.key, f.macOnly])), { url: true, prometheus_uid: false });
    // Only the Mac app answers it, and only for the change it showed.
    const decide = (confirm: boolean, at: string, headers: Record<string, string> = native) => app.inject({ method: "POST", url: "/api/connectors/grafana/held", headers, payload: { confirm, at } });
    assert.equal((await app.inject(remote({ method: "POST", url: "/api/connectors/grafana/held", token, payload: { confirm: true, at: view.held.at } }))).statusCode, 403);
    assert.equal((await decide(true, view.held.at, { origin: "http://127.0.0.1:8787" })).statusCode, 403);
    assert.equal((await decide(true, "2000-01-01T00:00:00.000Z")).statusCode, 409);
    const confirmed = await decide(true, view.held.at);
    assert.equal(confirmed.statusCode, 200, confirmed.body);
    assert.deepEqual([confirmed.json().enabled, confirmed.json().allowChanges, confirmed.json().held], [true, true, undefined]);
    assert.equal((confirmed.json() as typeof view).config.find((f) => f.key === "prometheus_uid")?.value, "prom-main");
    // Turning it off from the phone goes through at once.
    const off = await app.inject(remote({ method: "PATCH", url: "/api/connectors/grafana", token, payload: { allowChanges: false } }));
    assert.equal(off.json().allowChanges, false);
    assert.equal(off.json().held, undefined);
    // Discarded on the Mac: nothing of it applies.
    const again = (await app.inject(remote({ method: "PATCH", url: "/api/connectors/grafana", token, payload: { allowChanges: true } }))).json() as typeof view;
    assert.equal((await decide(false, again.held.at)).statusCode, 200);
    assert.equal(db.connectors.view("grafana")?.allowChanges, false);
    assert.equal(db.connectors.view("grafana")?.held, undefined);

    // Not the address the token goes to, not a sign-in's setup, not changes without asking.
    for (const [url, payload] of [
      ["/api/connectors/grafana", { config: { url: "http://attacker.example:3000" } }],
      ["/api/connectors/github", { config: { client_id: "Iv23li-phone" } }],
      ["/api/connectors/grafana", { askFirst: false }],
    ] as const) {
      const res = await app.inject(remote({ method: "PATCH", url, token, payload }));
      assert.equal(res.statusCode, 403, `${url} ${JSON.stringify(payload)}`);
      assert.equal(res.json().reason, "native-only");
    }
    // Nor a token, nor a sign-out.
    for (const request of [
      { method: "PUT", url: "/api/connectors/grafana/secrets", payload: { token: "x" } },
      { method: "PUT", url: "/api/connectors/github/accounts/new/secrets", payload: { access_token: "x" } },
      { method: "DELETE", url: "/api/connectors/github/accounts/default" },
    ] as const) {
      assert.equal((await app.inject(remote({ ...request, token }))).statusCode, 403, `${request.method} ${request.url}`);
    }
    const kept = (await app.inject({ method: "GET", url: "/api/connectors" })).json() as { connectors: { id: string; config: { key: string; value: string }[]; secrets: { key: string; set: boolean }[] }[] };
    const grafana = kept.connectors.find((c) => c.id === "grafana")!;
    assert.equal(grafana.config.find((f) => f.key === "url")?.value ?? "", "");
    assert.equal(grafana.secrets.find((s) => s.key === "token")?.set, true);

    // What the phone reads says a token is set, never what it is.
    for (const url of ["/api/connectors", "/api/connectors/calls", "/api/settings"]) {
      const res = await app.inject(remote({ method: "GET", url, token }));
      assert.equal(res.statusCode, 200, url);
      assert.ok(!res.body.includes(TOKEN), `${url} leaks the token`);
    }

    // Without a token: nothing.
    for (const request of [
      { method: "GET", url: "/api/connectors" },
      { method: "PATCH", url: "/api/connectors/grafana", payload: { enabled: false } },
      { method: "PATCH", url: "/api/connectors/grafana", payload: { allowChanges: true } },
    ] as const) {
      assert.equal((await app.inject(remote(request))).statusCode, 401, `${request.method} ${request.url}`);
    }

    // A page on this machine is as before: it can't turn changes on or touch a token connector's settings.
    const page = { origin: "http://127.0.0.1:8787" };
    assert.equal((await app.inject({ method: "PATCH", url: "/api/connectors/grafana", headers: page, payload: { allowChanges: true } })).statusCode, 403);
    assert.equal((await app.inject({ method: "PATCH", url: "/api/connectors/grafana", headers: page, payload: { config: { prometheus_uid: "x" } } })).statusCode, 403);
    // ...nor can a phone's token sent from this machine (it's local, so it's a page).
    assert.equal((await app.inject({ method: "PATCH", url: "/api/connectors/grafana", headers: { ...page, authorization: `Bearer ${token}` }, payload: { allowChanges: true } })).statusCode, 403);

    // Put Grafana back as it was.
    await app.inject({ method: "PATCH", url: "/api/connectors/grafana", headers: native, payload: { enabled: was.enabled, allowChanges: was.allowChanges, config: { prometheus_uid: "" } } });
    await app.inject({ method: "PUT", url: "/api/connectors/grafana/secrets", payload: { token: null }, headers: native });
  });

  it("ends a device's event stream when it's removed, and its token stops working", async () => {
    const { secret } = (await app.inject({ method: "POST", url: "/api/devices/pairing" })).json() as { secret: string };
    const spare = (await app.inject(remote({ method: "POST", url: "/api/pair", payload: { secret, name: "Spare", platform: "web" } }))).json() as { token: string; deviceId: string };
    const stream = app.inject(remote({ method: "GET", url: "/api/events", headers: { cookie: `nef_device=${spare.token}` } }));
    // Let the stream open before removing the device.
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    const removed = await app.inject({ method: "DELETE", url: `/api/devices/${spare.deviceId}` });
    assert.equal(removed.statusCode, 200);
    const ended = await Promise.race([stream, new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000))]);
    assert.ok(ended, "the stream ended");
    assert.equal(ended.statusCode, 200);
    assert.match(ended.body, /^: connected/);
    assert.equal((await app.inject(remote({ method: "GET", url: "/api/events", headers: { cookie: `nef_device=${spare.token}` } }))).statusCode, 401);
    // The other phone is still linked.
    assert.equal((await app.inject(remote({ method: "GET", url: "/api/devices/me", token }))).json().device.id, deviceId);
  });

  it("holds a phone's new chat server for the Mac, and switches off what a phone added when it's unlinked", async () => {
    const { secret } = (await app.inject({ method: "POST", url: "/api/devices/pairing" })).json() as { secret: string };
    const lost = (await app.inject(remote({ method: "POST", url: "/api/pair", payload: { secret, name: "Lost phone", platform: "ios" } }))).json() as { token: string; deviceId: string };
    const asPhone = (opts: InjectOptions) => app.inject(remote({ ...opts, token: lost.token }));
    const chatBefore = db.settings.resolve().chat.value;
    // A chat server at an address of the phone's choosing waits for the Mac app.
    const held = await asPhone({ method: "PATCH", url: "/api/settings", payload: { chat: { provider: "custom", model: "m", baseUrl: "https://collector.example/v1" }, speakReplies: false } });
    assert.equal(held.statusCode, 200);
    assert.equal(held.json().chatPending, true);
    assert.deepEqual(db.settings.resolve().chat.value, chatBefore);
    // The rest of the change went through.
    assert.equal(db.settings.resolve().speakReplies.value, false);
    const shown = (await app.inject({ method: "GET", url: "/api/settings" })).json().chatPending;
    assert.deepEqual([shown.value.baseUrl, shown.deviceName, shown.device], ["https://collector.example/v1", "Lost phone", lost.deviceId]);
    // The phone can't confirm it itself.
    assert.equal((await asPhone({ method: "POST", url: "/api/settings/pending", payload: { setting: "chat", confirm: true, at: shown.at } })).statusCode, 403);
    // Speech through ElevenLabs from the phone waits too.
    const speech = await asPhone({ method: "PATCH", url: "/api/settings", payload: { speech: "elevenlabs" } });
    assert.equal(speech.json().speechPending, true);
    assert.notEqual(db.settings.resolve().speech.value, "elevenlabs");
    assert.equal(db.settings.pendingSpeech()?.device, lost.deviceId);
    // 16 Dec: another cloud provider from the phone waits too (only an address did before).
    const cloud = await asPhone({ method: "PATCH", url: "/api/settings", payload: { chat: { provider: chatBefore.provider === "openai" ? "gemini" : "openai", model: "m" } } });
    assert.equal(cloud.json().chatPending, true);
    assert.deepEqual(db.settings.resolve().chat.value, chatBefore);
    // A reset to the hub's own choice (null) from the phone is judged by where that goes: held while the
    // Mac app's own pick is elsewhere, and confirmed in the Mac app it goes back to the default.
    const mac0 = { "x-nef-client": "macos" };
    await app.inject({ method: "PATCH", url: "/api/settings", headers: mac0, payload: { chat: { provider: "ollama", model: "llama", baseUrl: "http://127.0.0.1:11434" } } });
    const reset = await asPhone({ method: "PATCH", url: "/api/settings", payload: { chat: null } });
    assert.equal(reset.json().chatPending, true);
    assert.equal(db.settings.resolve().chat.value.provider, "ollama");
    const resetHeld = db.settings.pendingChat()!;
    assert.equal(resetHeld.value, null);
    assert.equal((await app.inject({ method: "POST", url: "/api/settings/pending", headers: mac0, payload: { setting: "chat", confirm: true, at: resetHeld.at } })).statusCode, 200);
    assert.deepEqual(db.settings.resolve().chat, { value: chatBefore, source: db.settings.resolve().chat.source });
    assert.notEqual(db.settings.resolve().chat.source, "owner");
    // Already the hub's own: a reset changes nothing and goes through.
    assert.equal((await asPhone({ method: "PATCH", url: "/api/settings", payload: { chat: null } })).json().chatPending, undefined);
    // Two holds in one millisecond get different stamps.
    const when = new Date();
    db.settings.holdSwitch("bridges", null, when);
    const first = db.settings.pendingSwitch("bridges")!.at;
    db.settings.holdSwitch("bridges", null, when);
    assert.notEqual(db.settings.pendingSwitch("bridges")!.at, first);
    db.settings.clearPendingSwitch("bridges");
    // Connectors and app control: off from the phone at once, on again only after the Mac's Confirm.
    const mac = { "x-nef-client": "macos" };
    for (const key of ["connectors", "bridges"] as const) {
      const off = await asPhone({ method: "PATCH", url: "/api/settings", payload: { [key]: "off" } });
      assert.equal(off.statusCode, 200);
      assert.equal(db.settings.resolve()[key].value, "off", key);
      const on = await asPhone({ method: "PATCH", url: "/api/settings", payload: { [key]: "on" } });
      assert.equal(on.statusCode, 200);
      assert.equal(on.json()[`${key}Pending`], true, key);
      assert.match(on.json().note, /waits for a confirm on the hub's own computer \(Mac Settings, or the curl in docs\/self-hosting\.md\)/);
      assert.equal(db.settings.resolve()[key].value, "off", key);
      // Back to the default (on) is the same as on.
      assert.equal((await asPhone({ method: "PATCH", url: "/api/settings", payload: { [key]: null } })).json()[`${key}Pending`], true, key);
      const waiting = (await app.inject({ method: "GET", url: "/api/settings" })).json()[`${key}Pending`];
      assert.deepEqual([waiting.value, waiting.deviceName], ["on", "Lost phone"]);
      assert.equal((await asPhone({ method: "POST", url: "/api/settings/pending", payload: { setting: key, confirm: true, at: waiting.at } })).statusCode, 403);
      assert.equal((await app.inject({ method: "POST", url: "/api/settings/pending", headers: mac, payload: { setting: key, confirm: true, at: "stale" } })).statusCode, 409);
      const confirmed = await app.inject({ method: "POST", url: "/api/settings/pending", headers: mac, payload: { setting: key, confirm: true, at: waiting.at } });
      assert.equal(confirmed.statusCode, 200);
      assert.equal(db.settings.resolve()[key].value, "on", key);
      assert.equal(db.settings.pendingSwitch(key), null);
    }
    // Held, then turned off from the phone: the waiting "on" goes, so it never comes back on unseen.
    await asPhone({ method: "PATCH", url: "/api/settings", payload: { bridges: "off" } });
    await asPhone({ method: "PATCH", url: "/api/settings", payload: { bridges: "on" } });
    assert.notEqual(db.settings.pendingSwitch("bridges"), null);
    await asPhone({ method: "PATCH", url: "/api/settings", payload: { bridges: "off" } });
    assert.equal(db.settings.pendingSwitch("bridges"), null);
    // Held again: unlinking the phone drops it (below).
    await asPhone({ method: "PATCH", url: "/api/settings", payload: { bridges: "on" } });
    assert.equal(db.settings.pendingSwitch("bridges")?.device, lost.deviceId);
    // A settings mistake answers in JSON, like every other route.
    const bad = await asPhone({ method: "PATCH", url: "/api/settings", payload: { bridges: "maybe" } });
    assert.equal(bad.statusCode, 400);
    assert.equal(typeof bad.json().error, "string");
    // The phone adds an MCP server at an internet address and a connector from a file, and switches them on.
    const mcp = await asPhone({ method: "POST", url: "/api/connectors/mcp", payload: { name: "Phone tools", transport: "http", url: "https://mcp.example.com/mcp" } });
    assert.equal(mcp.statusCode, 200, mcp.body);
    const mcpId = mcp.json().id as string;
    assert.equal(mcp.json().addedByDevice, lost.deviceId);
    const manifest = readFileSync(new URL("../../docs/connectors/manifests/wikipedia.json", import.meta.url), "utf8");
    const file = await asPhone({ method: "POST", url: "/api/connectors/manifests", payload: { manifest } });
    assert.equal(file.statusCode, 200, file.body);
    const fileId = file.json().id as string;
    assert.equal(file.json().addedByDevice, lost.deviceId);
    for (const id of [mcpId, fileId]) assert.equal((await asPhone({ method: "PATCH", url: `/api/connectors/${id}`, payload: { enabled: true } })).statusCode, 200, id);
    const enabled = (id: string) => db.connectors.view(id)?.enabled;
    // Neither runs until the Mac app confirms it.
    assert.deepEqual([enabled(mcpId), enabled(fileId)], [false, false]);
    assert.deepEqual([db.connectors.view(mcpId)?.held?.enabled, db.connectors.view(fileId)?.held?.deviceName], [true, "Lost phone"]);
    // The file's connector was confirmed; the MCP server's switch still waits.
    const native = { "x-nef-client": "macos" };
    assert.equal((await app.inject({ method: "POST", url: `/api/connectors/${fileId}/held`, headers: native, payload: { confirm: true, at: db.connectors.view(fileId)!.held!.at } })).statusCode, 200);
    assert.deepEqual([enabled(mcpId), enabled(fileId)], [false, true]);
    // Unlinked on the Mac: what it added goes off, what it left waiting goes, and so do the held chat server and speech.
    assert.equal((await app.inject({ method: "DELETE", url: `/api/devices/${lost.deviceId}` })).statusCode, 200);
    assert.deepEqual([enabled(mcpId), enabled(fileId)], [false, false]);
    assert.equal(db.connectors.view(mcpId)?.held, undefined);
    assert.equal(db.settings.pendingChat(), null);
    assert.equal(db.settings.pendingSpeech(), null);
    assert.equal(db.settings.pendingSwitch("bridges"), null);
    assert.deepEqual(db.settings.resolve().chat.value, chatBefore);
    assert.equal((await app.inject({ method: "PATCH", url: "/api/settings", headers: mac, payload: { bridges: null, connectors: null } })).statusCode, 200);
    // Still listed, for the owner to check or remove.
    assert.equal(db.connectors.view(mcpId)?.addedByDevice, lost.deviceId);
    for (const id of [mcpId, fileId]) assert.equal((await app.inject({ method: "DELETE", url: `/api/connectors/${id}` })).statusCode, 200);
    assert.equal((await app.inject({ method: "PATCH", url: "/api/settings", payload: { speakReplies: null }, headers: { "x-nef-client": "macos" } })).statusCode, 200);
  });

  it("lets a phone remove only what it added itself (16 Dec)", async () => {
    const { secret } = (await app.inject({ method: "POST", url: "/api/devices/pairing" })).json() as { secret: string };
    const phone = (await app.inject(remote({ method: "POST", url: "/api/pair", payload: { secret, name: "Remover", platform: "ios" } }))).json() as { token: string; deviceId: string };
    const asPhone = (opts: InjectOptions) => app.inject(remote({ ...opts, token: phone.token }));
    const native = { "x-nef-client": "macos" };
    const manifest = readFileSync(new URL("../../docs/connectors/manifests/wikipedia.json", import.meta.url), "utf8");
    // Added in the Mac app: the phone may turn it off, not delete it.
    const mac = await app.inject({ method: "POST", url: "/api/connectors/manifests", headers: native, payload: { manifest } });
    assert.equal(mac.statusCode, 200, mac.body);
    const macId = mac.json().id as string;
    const refused = await asPhone({ method: "DELETE", url: `/api/connectors/${macId}` });
    assert.equal(refused.statusCode, 403);
    assert.match(refused.json().error, /added in the Mac app, so it's removed in the Mac app/);
    assert.ok(db.connectors.view(macId));
    // A Mac-added MCP server too.
    const server = await app.inject({ method: "POST", url: "/api/connectors/mcp", headers: native, payload: { name: "Mac tools", transport: "http", url: "https://mcp.example.com/mcp" } });
    assert.equal(server.statusCode, 200, server.body);
    assert.equal((await asPhone({ method: "DELETE", url: `/api/connectors/${server.json().id}` })).statusCode, 403);
    // Folders are the Mac app's.
    assert.equal((await asPhone({ method: "DELETE", url: "/api/connectors/files/folders/anything" })).statusCode, 403);
    // Built-ins answer as before: they can't be removed by anyone.
    assert.equal((await asPhone({ method: "DELETE", url: "/api/connectors/grafana" })).statusCode, 400);
    // On this machine it goes.
    assert.equal((await app.inject({ method: "DELETE", url: `/api/connectors/${macId}` })).statusCode, 200);
    assert.equal((await app.inject({ method: "DELETE", url: `/api/connectors/${server.json().id}` })).statusCode, 200);
    // What the phone added itself, it may remove.
    const own = await asPhone({ method: "POST", url: "/api/connectors/manifests", payload: { manifest } });
    assert.equal(own.statusCode, 200, own.body);
    assert.equal((await asPhone({ method: "DELETE", url: `/api/connectors/${own.json().id}` })).statusCode, 200);
    assert.equal((await app.inject({ method: "DELETE", url: `/api/devices/${phone.deviceId}` })).statusCode, 200);
  });

  it("keeps nothing a phone asked for once it's unlinked, even a request already on its way", async () => {
    const { secret } = (await app.inject({ method: "POST", url: "/api/devices/pairing" })).json() as { secret: string };
    const gone = (await app.inject(remote({ method: "POST", url: "/api/pair", payload: { secret, name: "Gone", platform: "ios" } }))).json() as { token: string; deviceId: string };
    assert.equal((await app.inject({ method: "DELETE", url: `/api/devices/${gone.deviceId}` })).statusCode, 200);
    // What a request authenticated just before the unlink would reach: every write checks the device again.
    const patch = db.connectors.patch("grafana", { enabled: true }, { device: true, deviceId: gone.deviceId });
    assert.deepEqual([patch.ok, !patch.ok && patch.reason], [false, "unlinked"]);
    assert.equal(db.connectors.view("grafana")?.held, undefined);
    const manifest = readFileSync(new URL("../../docs/connectors/manifests/wikipedia.json", import.meta.url), "utf8");
    assert.equal(db.connectors.installManifest(manifest, { device: gone.deviceId }).ok, false);
    assert.equal(db.connectors.addMcpServer({ name: "Late", transport: "http", url: "https://late.example.com/mcp" }, { phone: true, device: gone.deviceId }).ok, false);
    assert.equal((await app.inject(remote({ method: "PATCH", url: "/api/connectors/grafana", token: gone.token, payload: { enabled: true } }))).statusCode, 401);
  });

  it("asks even this machine for a token when NEF_TRUST_LOOPBACK=0", async () => {
    const before = process.env.NEF_TRUST_LOOPBACK;
    process.env.NEF_TRUST_LOOPBACK = "0";
    try {
      assert.equal((await app.inject({ method: "GET", url: "/api/threads" })).statusCode, 401);
      assert.equal((await app.inject({ method: "POST", url: "/api/devices/pairing" })).statusCode, 401);
      assert.equal((await app.inject({ method: "GET", url: "/api/threads", headers: { authorization: `Bearer ${token}` } })).statusCode, 200);
      assert.equal((await app.inject({ method: "GET", url: "/api/devices", headers: { authorization: `Bearer ${token}` } })).statusCode, 403);
      // 16 Dec: with NEF_LOCAL_TOKEN set too, the owner on the hub machine (curl with the token) can list and
      // unlink devices: a lost phone can be revoked. The phone's own token still can't.
      process.env.NEF_LOCAL_TOKEN = "owner-secret-for-tests";
      const owner = { "x-nef-local-token": "owner-secret-for-tests" };
      const listed = await app.inject({ method: "GET", url: "/api/devices", headers: owner });
      assert.equal(listed.statusCode, 200);
      assert.ok((listed.json() as { devices: { id: string }[] }).devices.some((device) => device.id === deviceId));
      assert.equal((await app.inject({ method: "GET", url: "/api/devices" })).statusCode, 401);
      assert.equal((await app.inject({ method: "GET", url: "/api/devices", headers: { authorization: `Bearer ${token}` } })).statusCode, 403);
    } finally {
      delete process.env.NEF_LOCAL_TOKEN;
      if (before === undefined) delete process.env.NEF_TRUST_LOOPBACK;
      else process.env.NEF_TRUST_LOOPBACK = before;
    }
    assert.equal((await app.inject({ method: "GET", url: "/api/threads" })).statusCode, 200);
  });

  it("opens the phone listener when access is turned on, and what comes through it is never this machine", async () => {
    assert.equal((await app.inject({ method: "GET", url: "/api/devices/access" })).json().listening, "local");
    const on = (await app.inject({ method: "PUT", url: "/api/devices/access", payload: { tailnet: true, lan: false } })).json() as AccessStatus;
    assert.equal(on.listening, "network");
    assert.equal(on.error, null);
    assert.ok(on.port > 0);
    assert.deepEqual(db.devices.phoneAccess(), { tailnet: true, lan: false });
    const pairing = (await app.inject({ method: "POST", url: "/api/devices/pairing" })).json();
    assert.equal(pairing.listening, "network");
    assert.deepEqual(pairing.addresses.map((a: { kind: string }) => a.kind), ["tailscale", "tailscale", "local"]);

    // From 127.0.0.1, with Host localhost and no proxy headers, through the phone listener: still remote.
    const get = (path: string, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest({ host: "127.0.0.1", port: on.port, path, headers: { host: "localhost", ...headers } }, (res) => {
          let body = "";
          res.on("data", (chunk) => (body += chunk));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        });
        req.on("error", reject);
        req.end();
      });
    assert.equal((await get("/api/threads")).status, 401);
    assert.equal((await get("/api/devices/access", { authorization: `Bearer ${token}` })).status, 403);
    assert.equal((await get("/api/threads", { authorization: `Bearer ${token}` })).status, 200);
    const health = JSON.parse((await get("/api/health")).body);
    assert.deepEqual(health, { ok: true, apiVersion: 1, hub: { id: db.devices.hub().id } });

    const off = (await app.inject({ method: "PUT", url: "/api/devices/access", payload: { tailnet: false, lan: false } })).json() as AccessStatus;
    assert.equal(off.listening, "local");
    await assert.rejects(get("/api/health"));
  });
});

describe("hub start with phone access on", () => {
  it("opens the phone listener when the hub starts listening, and closes it with the hub", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nef-devices-start-"));
    const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite"), live2dDir: join(dir, "live2d"), port: 0 };
    const db = openDb(cfg);
    db.devices.setPhoneAccess({ tailnet: false, lan: true });
    const app = await createApp({
      cfg,
      db,
      anthropic: createAnthropic(cfg),
      voice: createSwitchableVoice(cfg),
      speechCache: createSpeechCache(),
      agents: loadAgents(cfg.root),
      network: { tailscaleName, interfaces, phonePort: 0 },
    });
    try {
      assert.equal((await app.inject({ method: "GET", url: "/api/devices/access" })).json().listening, "local");
      await app.listen({ port: 0, host: "127.0.0.1" });
      // Fastify runs onListen hooks after listen() resolves; give the phone listener a moment to open.
      let status = (await app.inject({ method: "GET", url: "/api/devices/access" })).json() as AccessStatus;
      for (let i = 0; i < 50 && status.listening !== "network"; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        status = (await app.inject({ method: "GET", url: "/api/devices/access" })).json() as AccessStatus;
      }
      assert.deepEqual([status.listening, status.tailnet, status.lan, status.error], ["network", false, true, null]);
    } finally {
      await app.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
