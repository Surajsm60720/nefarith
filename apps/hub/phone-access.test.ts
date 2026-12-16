import assert from "node:assert/strict";
import { request as httpRequest, type Agent } from "node:http";
import { createServer } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, it } from "vitest";
import { isLocalRequest, type PhoneAccess } from "./devices.ts";
import { accessBlockFromEnv, accessFromEnv, allowedSource, createPhoneAccess, sourceKind, unknownAccessWords } from "./phone-access.ts";

describe("which connections the phone listener takes", () => {
  it("knows the tailnet and the LAN by address", () => {
    const cases: [string, ReturnType<typeof sourceKind>][] = [
      ["100.64.0.1", "tailscale"],
      ["100.127.255.255", "tailscale"],
      ["::ffff:100.101.102.103", "tailscale"],
      ["fd7a:115c:a1e0::1", "tailscale"],
      ["fd7a:115c:a1e0:ab12:4843:cd96:6258:b240", "tailscale"],
      ["10.1.2.3", "lan"],
      ["172.16.0.1", "lan"],
      ["172.31.255.255", "lan"],
      ["192.168.1.50", "lan"],
      ["::ffff:192.168.1.50", "lan"],
      ["fd12:3456:789a::1", "lan"],
      ["fc00::1", "lan"],
      ["fe80::1%en0", "lan"],
      ["febf::1", "lan"],
      ["127.0.0.1", null],
      ["::1", null],
      ["::ffff:127.0.0.1", null],
      ["100.63.255.255", null],
      ["100.128.0.1", null],
      ["172.32.0.1", null],
      ["8.8.8.8", null],
      ["2001:db8::1", null],
      ["fd::1", null],
      ["fec0::1", null],
      ["192.168.1.256", null],
      ["", null],
    ];
    for (const [address, kind] of cases) assert.equal(sourceKind(address), kind, address);
    assert.equal(sourceKind(undefined), null);
  });

  it("lets each network in only when it's turned on", () => {
    const off = { tailnet: false, lan: false };
    for (const address of ["100.64.0.1", "192.168.1.50", "fd7a:115c:a1e0::1", "127.0.0.1"]) assert.equal(allowedSource(address, off), false, address);
    assert.ok(allowedSource("100.64.0.1", { tailnet: true, lan: false }));
    assert.equal(allowedSource("192.168.1.50", { tailnet: true, lan: false }), false);
    assert.ok(allowedSource("192.168.1.50", { tailnet: false, lan: true }));
    assert.equal(allowedSource("100.64.0.1", { tailnet: false, lan: true }), false);
    assert.equal(allowedSource("8.8.8.8", { tailnet: true, lan: true }), false);
    assert.equal(allowedSource("127.0.0.1", { tailnet: true, lan: true }), false);
  });

  it("reads NEF_PHONE_ACCESS", () => {
    assert.equal(accessFromEnv(undefined), null);
    assert.equal(accessFromEnv(" "), null);
    assert.deepEqual(accessFromEnv("tailnet"), { tailnet: true, lan: false });
    assert.deepEqual(accessFromEnv(" LAN , tailnet "), { tailnet: true, lan: true });
    assert.deepEqual(accessFromEnv("off"), { tailnet: false, lan: false });
    // Words it doesn't know: warned about, and read as unset.
    for (const value of ["everything", "on", "1", "lan,on"]) {
      assert.equal(accessFromEnv(value), null, value);
      assert.ok(unknownAccessWords(value).length, value);
      assert.match(accessBlockFromEnv(value, 8899) ?? "", /port 8899/, value);
    }
    assert.deepEqual(unknownAccessWords("tailnet, lan"), []);
  });

  it("keeps phones out with NEF_PHONE_ACCESS=off, or on another port unless it's set", () => {
    assert.equal(accessBlockFromEnv(undefined, 8787), null);
    assert.equal(accessBlockFromEnv("lan", 8787), null);
    for (const value of ["off", " OFF ", "0", "none"]) assert.match(accessBlockFromEnv(value, 8787) ?? "", /NEF_PHONE_ACCESS=off/, value);
    // 16 Dec: a throwaway hub on a copied data folder opened the network listener its copy had on.
    assert.match(accessBlockFromEnv(undefined, 8899) ?? "", /port 8899/);
    assert.match(accessBlockFromEnv("", 8899) ?? "", /port 8899/);
    assert.equal(accessBlockFromEnv("tailnet", 8899), null);
    assert.match(accessBlockFromEnv("off", 8899) ?? "", /NEF_PHONE_ACCESS=off/);
  });
});

describe("phone listener", () => {
  const cleanup: (() => Promise<unknown>)[] = [];
  afterEach(async () => {
    while (cleanup.length) await cleanup.pop()!();
  });

  async function hub(opts: { allowSource?: (address: string | undefined, access: PhoneAccess) => boolean; forced?: PhoneAccess; port?: number; blocked?: string } = {}) {
    const app: FastifyInstance = Fastify();
    app.get("/who", async (request) => ({ local: isLocalRequest(request), from: request.socket.remoteAddress }));
    await app.ready();
    let saved: PhoneAccess = { tailnet: false, lan: false };
    const access = createPhoneAccess({
      server: app.server,
      port: opts.port ?? 0,
      load: () => saved,
      save: (next) => void (saved = next),
      forced: opts.forced,
      blocked: opts.blocked,
      allowSource: opts.allowSource,
    });
    cleanup.push(async () => {
      await access.close();
      await app.close();
    });
    return { app, access, saved: () => saved };
  }

  const get = (port: number, path = "/who", agent?: Agent) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path, agent, headers: { host: "localhost" } }, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on("error", reject);
      req.end();
    });

  it("opens only while access is on, and what it accepts is never this machine", async () => {
    const { access, saved } = await hub({ allowSource: () => true });
    assert.equal(access.status().listening, "local");
    const on = await access.set({ tailnet: true, lan: false });
    assert.equal(on.listening, "network");
    assert.deepEqual(saved(), { tailnet: true, lan: false });
    assert.ok(on.port > 0);
    const res = await get(on.port);
    assert.equal(res.status, 200);
    // Loopback address, Host localhost, no proxy headers: still not local, because of the listener it came in on.
    assert.equal(JSON.parse(res.body).local, false);
    const off = await access.set({ tailnet: false, lan: false });
    assert.equal(off.listening, "local");
    await assert.rejects(get(on.port));
  });

  it("never opens while blocked, whatever is saved or chosen", async () => {
    const { access, saved } = await hub({ allowSource: () => true, blocked: "Turned off where the hub was started (NEF_PHONE_ACCESS=off)." });
    const status = await access.set({ tailnet: true, lan: true });
    assert.equal(status.listening, "local");
    assert.deepEqual([status.tailnet, status.lan], [false, false]);
    assert.match(status.blocked ?? "", /NEF_PHONE_ACCESS=off/);
    // The owner's choice is kept for a hub started without the block.
    assert.deepEqual(saved(), { tailnet: true, lan: true });
  });

  it("drops connections from anywhere access isn't on for, before reading a byte", async () => {
    // The real source check, with this test's 127.0.0.1 standing in for an address it refuses.
    const { access } = await hub({ allowSource: (address, on) => address !== "::ffff:127.0.0.1" && address !== "127.0.0.1" && allowedSource(address, on) });
    const on = await access.set({ tailnet: true, lan: true });
    await assert.rejects(get(on.port), /ECONNRESET|socket hang up|EPIPE/);
  });

  it("treats loopback on the phone listener as this machine (localhost resolving to ::1)", async () => {
    const { access } = await hub();
    const on = await access.set({ tailnet: true, lan: false });
    const res = await get(on.port);
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).local, true);
  });

  it("closes open connections that a narrower setting no longer allows", async () => {
    let allowed = true;
    const { access } = await hub({ allowSource: () => allowed });
    const on = await access.set({ tailnet: true, lan: true });
    const { Agent: HttpAgent } = await import("node:http");
    const agent = new HttpAgent({ keepAlive: true, maxSockets: 1 });
    cleanup.push(async () => agent.destroy());
    assert.equal((await get(on.port, "/who", agent)).status, 200);
    allowed = false;
    await access.set({ tailnet: true, lan: false });
    // The kept-alive socket was closed; a new one is refused.
    await assert.rejects(get(on.port, "/who", agent));
  });

  it("can't be turned off from Settings when the environment turned it on", async () => {
    const { access } = await hub({ forced: { tailnet: true, lan: false }, allowSource: () => true });
    const status = await access.apply();
    assert.equal(status.listening, "network");
    const still = await access.set({ tailnet: false, lan: false });
    assert.deepEqual([still.tailnet, still.lan, still.forced], [true, false, { tailnet: true, lan: false }]);
    assert.equal(still.listening, "network");
    // Set from the environment, it is the access exactly: a saved "lan" (a copied data folder) doesn't add to it.
    const more = await access.set({ tailnet: true, lan: true });
    assert.deepEqual([more.tailnet, more.lan], [true, false]);
  });

  it("says why when the port is taken", async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen({ port: 0, host: "::", ipv6Only: false }, resolve));
    cleanup.push(() => new Promise((resolve) => blocker.close(resolve)));
    const port = (blocker.address() as { port: number }).port;
    const { access } = await hub({ port });
    const status = await access.set({ tailnet: true, lan: false });
    assert.equal(status.listening, "local");
    assert.equal(status.errorCode, "EADDRINUSE");
    assert.match(status.error ?? "", new RegExp(`port ${port}`));
  });

  it.runIf(process.platform === "darwin")("shares the main listener's port, which keeps 127.0.0.1", async () => {
    const { app, access } = await hub({ allowSource: () => true });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const port = (app.server.address() as { port: number }).port;
    const shared = createPhoneAccess({ server: app.server, port, load: () => ({ tailnet: true, lan: false }), save() {}, allowSource: () => true });
    cleanup.push(() => shared.close());
    const status = await shared.apply();
    assert.equal(status.error, null);
    assert.equal(status.listening, "network");
    // 127.0.0.1 goes to the more specific main listener: this machine.
    assert.equal(JSON.parse((await get(port)).body).local, true);
    void access;
  });
});
