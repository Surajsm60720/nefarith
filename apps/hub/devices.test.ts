import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "vitest";
import {
  clearedDeviceCookie,
  createDeviceStore,
  createPairing,
  createRateLimit,
  deviceCookie,
  deviceView,
  hashToken,
  hasLocalToken,
  hubNameFrom,
  isLocalRequest,
  isLoopback,
  isLoopbackSocket,
  isNetworkSocket,
  markNetworkSocket,
  newDeviceToken,
  PAIRING_TTL_MS,
  requestAddress,
  SEEN_EVERY_MS,
  tokenFrom,
} from "./devices.ts";

const T0 = Date.parse("2026-12-07T10:00:00.000Z");

describe("device store", () => {
  it("keeps only the token's hash, finds a live device by its token, and forgets a revoked one", () => {
    const db = new DatabaseSync(":memory:");
    const devices = createDeviceStore(db, { hubName: () => "Studio" });
    const { device, token } = devices.create({ name: "Suraj's iPhone", platform: "ios", address: "100.101.1.2", now: new Date(T0) });
    assert.match(token, /^nef_[A-Za-z0-9_-]{43}$/);
    const row = db.prepare("SELECT * FROM devices WHERE id = ?").get(device.id) as Record<string, unknown>;
    assert.equal(row.token_hash, hashToken(token));
    assert.equal(JSON.stringify(row).includes(token), false);
    assert.equal(row.last_address, "100.101.1.2");

    assert.equal(devices.findByToken(token)?.id, device.id);
    assert.equal("token_hash" in devices.findByToken(token)!, false);
    assert.equal(devices.findByToken(newDeviceToken()), undefined);
    assert.equal(devices.findByToken(""), undefined);
    assert.equal(devices.findByToken(token + "x"), undefined);
    // A hash in place of the token is not a token.
    assert.equal(devices.findByToken(hashToken(token)), undefined);

    assert.deepEqual(devices.list().map((d) => d.id), [device.id]);
    assert.deepEqual(Object.keys(deviceView(device)).sort(), ["createdAt", "id", "lastAddress", "lastSeenAt", "name", "platform"]);
    assert.equal(devices.revoke(device.id, new Date(T0 + 1000)), true);
    assert.equal(devices.revoke(device.id, new Date(T0 + 2000)), false);
    assert.equal(devices.findByToken(token), undefined);
    assert.deepEqual(devices.list(), []);
    assert.equal(devices.rename(device.id, "Old phone"), undefined);
    assert.ok(devices.get(device.id)?.revoked_at);
    db.close();
  });

  it("notes when a device was last seen at most once a minute", () => {
    const db = new DatabaseSync(":memory:");
    const devices = createDeviceStore(db);
    const { device } = devices.create({ name: "Browser", platform: "web", now: new Date(T0) });
    assert.equal(devices.touch(device, "192.168.1.9", new Date(T0 + SEEN_EVERY_MS - 1)), false);
    assert.equal(devices.touch(device, "192.168.1.9", new Date(T0 + SEEN_EVERY_MS)), true);
    const seen = devices.get(device.id)!;
    assert.equal(seen.last_seen_at, new Date(T0 + SEEN_EVERY_MS).toISOString());
    assert.equal(seen.last_address, "192.168.1.9");
    assert.equal(devices.touch(seen, "192.168.1.10", new Date(T0 + SEEN_EVERY_MS + 5_000)), false);
    db.close();
  });

  it("keeps the hub's id across restarts and names it after the machine", () => {
    const dir = mkdtempSync(join(tmpdir(), "nef-devices-"));
    try {
      const path = join(dir, "hub.sqlite");
      const first = new DatabaseSync(path);
      const id = createDeviceStore(first, { hubName: () => "Studio" }).hub().id;
      first.close();
      const again = new DatabaseSync(path);
      assert.deepEqual(createDeviceStore(again, { hubName: () => "Studio" }).hub(), { id, name: "Studio" });
      again.close();
      assert.match(id, /^[0-9a-f-]{36}$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const store = createDeviceStore(new DatabaseSync(":memory:"));
    assert.deepEqual(store.phoneAccess(), { tailnet: false, lan: false });
    store.setPhoneAccess({ tailnet: true, lan: false });
    assert.deepEqual(store.phoneAccess(), { tailnet: true, lan: false });
    assert.equal(hubNameFrom("Surajs-MacBook-Pro.local"), "Surajs-MacBook-Pro");
    assert.equal(hubNameFrom("studio"), "studio");
    assert.equal(hubNameFrom(".local"), "Nefarith");
  });
});

describe("pairing codes", () => {
  it("takes the secret or the code once, and shares the live code", () => {
    let t = T0;
    const pairing = createPairing({ now: () => t });
    assert.deepEqual(pairing.redeem({ code: "123456" }), { ok: false, reason: "none" });
    const first = pairing.issue();
    assert.match(first.code, /^\d{6}$/);
    assert.match(first.secret, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(first.expiresAt, new Date(T0 + PAIRING_TTL_MS).toISOString());
    const second = pairing.issue();
    if (second.secret !== first.secret) assert.equal(pairing.redeem({ secret: first.secret }).ok, false);
    assert.deepEqual(pairing.redeem({ secret: second.secret }), { ok: true });
    assert.deepEqual(pairing.redeem({ secret: second.secret }), { ok: false, reason: "none" });

    const third = pairing.issue();
    t += 1000;
    assert.deepEqual(pairing.issue(), third, "a second screen gets the same live code");
    assert.deepEqual(pairing.redeem({ code: third.code }), { ok: true });
    assert.equal(pairing.active(), false);
  });

  it("expires after ten minutes", () => {
    let t = T0;
    const pairing = createPairing({ now: () => t });
    const code = pairing.issue();
    t += PAIRING_TTL_MS - 1;
    assert.equal(pairing.active(), true);
    t += 1;
    assert.equal(pairing.active(), false);
    assert.deepEqual(pairing.redeem({ code: code.code }), { ok: false, reason: "expired" });
    assert.deepEqual(pairing.redeem({ code: code.code }), { ok: false, reason: "none" });
  });

  it("replaces the live code once it has two minutes or less left", () => {
    let t = T0;
    const pairing = createPairing({ now: () => t });
    const first = pairing.issue();
    t += PAIRING_TTL_MS - 2 * 60_000;
    const next = pairing.issue();
    assert.notEqual(next.expiresAt, first.expiresAt);
    assert.equal(pairing.redeem({ secret: first.secret }).ok, first.secret === next.secret);
  });

  it("burns the typed code after five wrong tries, even if the sixth is right; the secret still works", () => {
    const pairing = createPairing({ now: () => T0 });
    const live = pairing.issue();
    const wrong = live.code === "000000" ? "000001" : "000000";
    for (let left = 4; left >= 1; left--) assert.deepEqual(pairing.redeem({ code: wrong }), { ok: false, reason: "wrong", attemptsLeft: left });
    assert.deepEqual(pairing.redeem({ code: wrong }), { ok: false, reason: "burned" });
    assert.deepEqual(pairing.redeem({ code: live.code }), { ok: false, reason: "burned" });
    // Guessing can't lock out the QR code: its secret still pairs.
    assert.deepEqual(pairing.redeem({ secret: live.secret }), { ok: true });
    // A burned code is never handed to another screen.
    const burnedAgain = pairing.issue();
    for (let i = 0; i < 5; i++) pairing.redeem({ code: burnedAgain.code === "000000" ? "000001" : "000000" });
    assert.notEqual(pairing.issue().secret, burnedAgain.secret);
    // A wrong secret is refused but doesn't count against the code; the secret is checked when both come.
    const next = pairing.issue();
    assert.equal(pairing.redeem({ secret: "nope", code: next.code }).ok, false);
    assert.deepEqual(pairing.redeem({}), { ok: false, reason: "wrong", attemptsLeft: 4 });
  });
});

describe("rate limit", () => {
  it("allows `limit` tries a window per address", () => {
    let t = T0;
    const limit = createRateLimit({ limit: 3, windowMs: 60_000, now: () => t });
    for (let i = 0; i < 3; i++) assert.deepEqual(limit.hit("a"), { ok: true });
    assert.deepEqual(limit.hit("a"), { ok: false, retryAfterS: 60 });
    assert.deepEqual(limit.hit("b"), { ok: true });
    t += 59_000;
    assert.deepEqual(limit.hit("a"), { ok: false, retryAfterS: 1 });
    t += 1_000;
    assert.deepEqual(limit.hit("a"), { ok: true });
  });
});

describe("who is asking", () => {
  const req = (remoteAddress: string | undefined, headers: Record<string, string> = {}) => ({ headers: { host: "127.0.0.1:8787", ...headers }, socket: { remoteAddress } });

  it("counts loopback without proxy headers as this machine", () => {
    for (const address of ["127.0.0.1", "127.8.9.10", "::1", "::ffff:127.0.0.1"]) assert.ok(isLoopback(address), address);
    for (const address of [undefined, "", "192.168.1.2", "100.64.0.1", "::ffff:192.168.1.2", "fe80::1", "127.0.0.1.evil", "1127.0.0.1"]) {
      assert.equal(isLoopback(address), false, String(address));
    }
    assert.ok(isLocalRequest(req("127.0.0.1")));
    assert.ok(isLocalRequest(req("::ffff:127.0.0.1")));
    assert.equal(isLocalRequest(req("192.168.1.20")), false);
    assert.equal(isLocalRequest({ headers: { host: "localhost" } }), false);
    // Host must name this machine exactly.
    for (const host of ["localhost", "LOCALHOST:5173", "127.0.0.1", "[::1]:8787", "[::1]"]) assert.ok(isLocalRequest(req("127.0.0.1", { host })), host);
    for (const host of ["", "192.168.1.20:8787", "studio.local", "localhost.evil.com", "127.0.0.2", "[::1]x", "[::1]:", "app.localhost"]) {
      assert.equal(isLocalRequest(req("127.0.0.1", { host })), false, host);
    }
    assert.equal(isLocalRequest({ headers: {}, socket: { remoteAddress: "127.0.0.1" } }), false);
    // A socket the phone listener accepted is never this machine, whatever it says.
    const tagged = { remoteAddress: "127.0.0.1" };
    markNetworkSocket(tagged);
    assert.ok(isNetworkSocket(tagged));
    assert.equal(isLocalRequest({ headers: { host: "localhost" }, socket: tagged }), false);
    const before = process.env.NEF_TRUST_LOOPBACK;
    try {
      process.env.NEF_TRUST_LOOPBACK = "0";
      assert.equal(isLocalRequest(req("127.0.0.1")), false);
      // 16 Dec: with NEF_LOCAL_TOKEN set too, showing it from this machine is local (unlinking a lost phone);
      // without it, through a proxy, or from the phone listener, still not.
      const tokenBefore = process.env.NEF_LOCAL_TOKEN;
      try {
        process.env.NEF_LOCAL_TOKEN = "owner-secret";
        assert.ok(isLocalRequest(req("127.0.0.1", { "x-nef-local-token": "owner-secret" })));
        assert.equal(isLocalRequest(req("127.0.0.1")), false);
        assert.equal(isLocalRequest(req("127.0.0.1", { "x-nef-local-token": "wrong" })), false);
        assert.equal(isLocalRequest(req("127.0.0.1", { "x-nef-local-token": "owner-secret", "x-forwarded-for": "100.64.0.9" })), false);
        assert.equal(isLocalRequest(req("192.168.1.20", { "x-nef-local-token": "owner-secret" })), false);
      } finally {
        if (tokenBefore === undefined) delete process.env.NEF_LOCAL_TOKEN;
        else process.env.NEF_LOCAL_TOKEN = tokenBefore;
      }
      process.env.NEF_TRUST_LOOPBACK = "1";
      assert.ok(isLocalRequest(req("127.0.0.1")));
    } finally {
      if (before === undefined) delete process.env.NEF_TRUST_LOOPBACK;
      else process.env.NEF_TRUST_LOOPBACK = before;
    }
    // Passed on by a proxy on this machine (tailscale serve, nginx): someone else, wherever they are.
    for (const header of ["x-forwarded-for", "forwarded", "x-real-ip"]) {
      assert.equal(isLocalRequest(req("127.0.0.1", { [header]: "127.0.0.1" })), false, header);
    }
    assert.equal(requestAddress(req("::ffff:192.168.1.20")), "192.168.1.20");
    assert.equal(requestAddress(req("127.0.0.1", { "x-forwarded-for": "100.70.1.2, 127.0.0.1" })), "100.70.1.2");
    // From another machine the forwarded header is the sender's word only: the socket is kept.
    assert.equal(requestAddress(req("192.168.1.20", { "x-forwarded-for": "8.8.8.8" })), "192.168.1.20");
  });

  it("wants NEF_LOCAL_TOKEN from this machine when it is set, compared whole", () => {
    const before = process.env.NEF_LOCAL_TOKEN;
    try {
      delete process.env.NEF_LOCAL_TOKEN;
      assert.ok(hasLocalToken({ headers: {} }));
      process.env.NEF_LOCAL_TOKEN = "s3cret-launch-token";
      assert.equal(isLocalRequest(req("127.0.0.1")), false);
      assert.ok(isLocalRequest(req("127.0.0.1", { "x-nef-local-token": "s3cret-launch-token" })));
      assert.ok(isLocalRequest(req("127.0.0.1", { cookie: "a=1; nef_local=s3cret-launch-token" })));
      for (const wrong of ["", " ", "s3cret-launch-toke", "s3cret-launch-tokenX", "S3CRET-LAUNCH-TOKEN"]) {
        assert.equal(isLocalRequest(req("127.0.0.1", { "x-nef-local-token": wrong })), false, wrong);
        assert.equal(isLocalRequest(req("127.0.0.1", { cookie: `nef_local=${wrong}` })), false, wrong);
      }
      // A device cookie isn't the local token.
      assert.equal(isLocalRequest(req("127.0.0.1", { cookie: "nef_device=s3cret-launch-token" })), false);
      // The token doesn't make another machine local.
      assert.equal(isLocalRequest(req("192.168.1.20", { "x-nef-local-token": "s3cret-launch-token" })), false);
      assert.ok(isLoopbackSocket(req("127.0.0.1")));
      assert.equal(isLoopbackSocket(req("192.168.1.20")), false);
    } finally {
      if (before === undefined) delete process.env.NEF_LOCAL_TOKEN;
      else process.env.NEF_LOCAL_TOKEN = before;
    }
  });

  it("reads the token from Authorization or the cookie, never the query", () => {
    const token = newDeviceToken();
    assert.equal(tokenFrom({ headers: { authorization: `Bearer ${token}` } }), token);
    assert.equal(tokenFrom({ headers: { authorization: `bearer  ${token} ` } }), token);
    assert.equal(tokenFrom({ headers: { cookie: `theme=dark; nef_device=${token}; other=1` } }), token);
    // A bad Authorization is a bad token: the cookie isn't tried behind it.
    assert.equal(tokenFrom({ headers: { authorization: "Basic abc", cookie: `nef_device=${token}` } }), "");
    assert.equal(tokenFrom({ headers: { cookie: "xnef_device=abc" } }), null);
    assert.equal(tokenFrom({ headers: {} }), null);
    assert.equal(deviceCookie(token), `nef_device=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`);
    assert.match(clearedDeviceCookie(), /^nef_device=; HttpOnly; SameSite=Strict; Path=\/; Max-Age=0$/);
  });
});
