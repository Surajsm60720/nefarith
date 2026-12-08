import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, it } from "vitest";
import { loadAgents } from "./agents.ts";
import { createAnthropic } from "./anthropic.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { createSpeaker, MAC, type SavedSpeaker } from "./speaker.ts";
import { registerSpeakerRoutes } from "./speaker-routes.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createVoice } from "./voice.ts";

describe("one speaker at a time", () => {
  const setup = () => {
    let t = 1_000;
    const linked = new Set(["phone", "tablet"]);
    const streams = new Set<string>([MAC]);
    const speaker = createSpeaker({ now: () => (t += 1000), linked: (id) => linked.has(id), streaming: (id) => streams.has(id) });
    return { speaker, linked, streams };
  };
  const due = { id: 7, dueAt: "2026-12-08T18:00:00.000Z" };

  it("is the Mac until another device is used, and follows each use", () => {
    const { speaker } = setup();
    assert.equal(speaker.current(), MAC);
    assert.equal(speaker.claim("phone"), true);
    assert.equal(speaker.current(), "phone");
    assert.equal(speaker.claim("phone"), false, "same device again: no change to announce");
    assert.equal(speaker.claim(MAC), true);
    assert.equal(speaker.current(), MAC);
  });

  it("falls back to the Mac when the speaker is unlinked", () => {
    const { speaker, linked } = setup();
    speaker.claim("phone");
    linked.delete("phone");
    assert.equal(speaker.current(), MAC);
    assert.equal(speaker.forget("phone"), true);
    assert.equal(speaker.forget("tablet"), false);
  });

  it("has the speaker say a reminder while it's there: a stream open, or the going-off on its own schedule", () => {
    const { speaker, streams } = setup();
    speaker.claim("phone");
    streams.add("phone");
    assert.equal(speaker.sayerFor(due), "phone");
    // In the background (no stream), but it rings that going-off itself.
    streams.delete("phone");
    speaker.reportAlerts("phone", [{ id: 7, dueAt: "2026-12-08T18:00:00Z", ring: false }]);
    assert.equal(speaker.sayerFor(due), MAC, "a quiet notification says nothing to anyone");
    speaker.reportAlerts("phone", [{ id: 7, dueAt: "2026-12-08T18:00:00Z", ring: true }]);
    assert.equal(speaker.sayerFor(due), "phone");
    // Snoozed since: the phone's schedule is for the old time, so the Mac says it.
    assert.equal(speaker.sayerFor({ id: 7, dueAt: "2026-12-08T18:10:00.000Z" }), MAC);
  });

  it("falls back to whoever was used most recently and is there, else the Mac", () => {
    const { speaker, streams } = setup();
    speaker.claim("tablet");
    speaker.claim("phone");
    streams.delete(MAC);
    streams.add("tablet");
    assert.equal(speaker.sayerFor(due), "tablet");
    streams.delete("tablet");
    assert.equal(speaker.sayerFor(due), MAC, "nobody there: the Mac, which re-reads missed reminders when it reconnects");
    // A report from the Mac itself means nothing: it says reminders when its apps are open.
    speaker.claim(MAC);
    speaker.reportAlerts(MAC, [{ ...due, ring: true }]);
    assert.equal(speaker.covers(MAC, due.id, due.dueAt), false);
  });
});

describe("the speaker across restarts, and its sequence", () => {
  it("keeps who it is, the order of use and what each phone rings for; every claim moves the sequence on", () => {
    let saved: SavedSpeaker | null = null;
    const store = { load: () => saved, save: (state: SavedSpeaker) => (saved = structuredClone(state)) };
    const deps = { now: () => 5_000, linked: (id: string) => id === "phone", streaming: () => false, store };
    const before = createSpeaker(deps);
    assert.equal(before.seq(), 0);
    before.claim("phone");
    before.claim("phone");
    assert.equal(before.seq(), 2, "a claim with no change still counts, so older events are told apart");
    before.reportAlerts("phone", [{ id: 3, dueAt: "2026-12-08T18:00:00Z", ring: true }]);
    const after = createSpeaker(deps);
    assert.equal(after.current(), "phone");
    assert.equal(after.seq(), 2);
    assert.equal(after.covers("phone", 3, "2026-12-08T18:00:00.000Z"), true);
    assert.equal(after.sayerFor({ id: 3, dueAt: "2026-12-08T18:00:00Z" }), "phone");
    // A broken saved state starts fresh.
    const broken = createSpeaker({ ...deps, store: { load: () => { throw new Error("bad json"); }, save: () => {} } });
    assert.equal(broken.current(), MAC);
  });
});

describe("claiming with a turn", () => {
  it("claims only for a turn the hub accepts, never one it refuses", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nef-speaker-claim-"));
    const db = openDb({ ...baseCfg, dataDir: dir, dbPath: join(dir, "test.sqlite") });
    const phone = db.devices.create({ name: "Owner's iPhone", platform: "ios", now: new Date() });
    const app = Fastify();
    app.decorateRequest("device", null);
    app.addHook("onRequest", async (request) => {
      request.device = request.headers["x-test-phone"] ? phone.device : null;
    });
    const routes = registerSpeakerRoutes(app, { devices: db.devices, events: { broadcastEach: () => {}, hasStream: () => false } });
    // Stand-ins for the turn routes: one streams (raw 200, as a turn does), the other is refused busy.
    app.post("/api/threads/:id/messages", async (request, reply) => {
      if ((request.params as { id: string }).id === "busy") return reply.code(409).send({ error: "busy" });
      reply.hijack();
      reply.raw.writeHead(200, { "content-type": "text/event-stream" });
      reply.raw.end("event: done\ndata: {}\n\n");
    });
    try {
      await app.inject({ method: "POST", url: "/api/threads/busy/messages", headers: { "x-test-phone": "1" }, payload: {} });
      assert.equal(routes.speaker.current(), MAC, "a refused turn claims nothing");
      await app.inject({ method: "POST", url: "/api/threads/t1/messages", headers: { "x-test-phone": "1" }, payload: {} });
      assert.equal(routes.speaker.current(), phone.device.id);
      // Who it is goes only to that device: others get a kind and a name.
      assert.deepEqual(routes.view(null).speaker, { kind: "ios", name: "Owner's iPhone" });
      assert.equal(routes.view(phone.device.id).speaker.id, phone.device.id);
      // Kept across a restart (hub_meta).
      const again = registerSpeakerRoutes(Fastify(), { devices: db.devices, events: { broadcastEach: () => {}, hasStream: () => false } });
      assert.equal(again.speaker.current(), phone.device.id);
      assert.equal(again.speaker.seq(), routes.speaker.seq());
    } finally {
      await app.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---- Over HTTP, through the whole app ----

const baseCfg = loadConfig();
const agents = loadAgents(baseCfg.root);

type Stream = { events: () => { name: string; data: Record<string, unknown> }[]; close: () => void; closed: Promise<void> };

/** Opens /api/events (with a device token, or as this machine) and collects what arrives. */
function openStream(base: string, token?: string): Promise<Stream> {
  return new Promise((resolve, reject) => {
    let body = "";
    let done: () => void = () => {};
    const closed = new Promise<void>((r) => (done = r));
    const req = httpRequest(`${base}/api/events`, { headers: token ? { authorization: `Bearer ${token}` } : {} }, (res: IncomingMessage) => {
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      res.on("close", () => done());
      resolve({
        events: () =>
          body
            .split("\n\n")
            .filter((block) => block.startsWith("event: "))
            .map((block) => {
              const [head, data] = block.split("\n");
              return { name: head!.slice(7), data: JSON.parse(data!.slice(6)) };
            }),
        close: () => req.destroy(),
        closed,
      });
    });
    req.on("error", (error) => (error.message.includes("socket hang up") ? done() : reject(error)));
    req.end();
  });
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const lastOf = (stream: Stream, name: string) => stream.events().filter((event) => event.name === name).at(-1)?.data;

describe("one speaker at a time, over HTTP", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-speaker-"));
  const cfg = { ...baseCfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
  const db = openDb(cfg);
  let clock = new Date("2026-12-08T09:00:00Z");
  let app: FastifyInstance;
  let base = "";
  const phone = db.devices.create({ name: "Owner's iPhone", platform: "ios", now: clock });

  beforeAll(async () => {
    app = await createApp({
      cfg,
      db,
      anthropic: createAnthropic(cfg),
      voice: createVoice(cfg),
      speechCache: createSpeechCache(),
      agents,
      now: () => clock,
      timeZone: "Europe/London",
      reminderIntervalMs: 30,
    });
    base = await app.listen({ port: 0, host: "127.0.0.1" });
  });
  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("tells each app on connect whether it plays her voice, and moves when another is used", async () => {
    const mac = await openStream(base);
    const iphone = await openStream(base, phone.token);
    await wait(60);
    assert.deepEqual(lastOf(mac, "speaker"), { here: true, seq: 0, speaker: { id: MAC, kind: "mac", name: db.devices.hub().name } });
    assert.deepEqual(lastOf(iphone, "speaker"), { here: false, seq: 0, speaker: { kind: "mac", name: db.devices.hub().name } });

    // Pressing talk on the phone: the Mac goes quiet at once.
    const claimed = await app.inject({ method: "POST", url: "/api/speaker", headers: { authorization: `Bearer ${phone.token}` } });
    assert.deepEqual(claimed.json(), { here: true, seq: 1, speaker: { id: phone.device.id, kind: "ios", name: "Owner's iPhone" } });
    await wait(40);
    // The Mac hears who, never the phone's id.
    assert.deepEqual(lastOf(mac, "speaker"), { here: false, seq: 1, speaker: { kind: "ios", name: "Owner's iPhone" } });
    assert.equal(lastOf(iphone, "speaker")?.here, true);

    // A turn the hub refuses (no such chat) doesn't take it back; pressing talk on the Mac does.
    await app.inject({ method: "POST", url: "/api/threads/nope/messages", payload: { content: "hi" } });
    await wait(40);
    assert.equal(lastOf(mac, "speaker")?.here, false);
    await app.inject({ method: "POST", url: "/api/speaker" });
    await wait(40);
    const count = mac.events().filter((event) => event.name === "speaker").length;
    assert.equal(lastOf(mac, "speaker")?.here, true);
    assert.equal(lastOf(iphone, "speaker")?.here, false);
    // Using the same device again sends nothing new.
    await app.inject({ method: "POST", url: "/api/speaker" });
    await wait(40);
    assert.equal(mac.events().filter((event) => event.name === "speaker").length, count);
    mac.close();
    iphone.close();
  });

  it("has only the speaker say a reminder; the Mac takes over when the phone isn't there and didn't schedule it", async () => {
    const mac = await openStream(base);
    const iphone = await openStream(base, phone.token);
    await app.inject({ method: "POST", url: "/api/speaker", headers: { authorization: `Bearer ${phone.token}` } });
    const first = db.reminders.add({ text: "stretch", dueAt: new Date(clock.getTime() + 60_000).toISOString(), threadId: null, agentId: null, now: clock.toISOString() });
    clock = new Date(clock.getTime() + 61_000);
    await wait(150);
    const said = (stream: Stream, id: number) => stream.events().find((event) => event.name === "reminder" && event.data.id === id)?.data.speakHere;
    assert.equal(said(mac, first.id), false);
    assert.equal(said(iphone, first.id), true);

    // The phone went to the background (stream closed) with the next one on its own schedule.
    iphone.close();
    await iphone.closed;
    const scheduled = db.reminders.add({ text: "tea", dueAt: new Date(clock.getTime() + 60_000).toISOString(), threadId: null, agentId: null, now: clock.toISOString() });
    const unscheduled = db.reminders.add({ text: "post", dueAt: new Date(clock.getTime() + 60_000).toISOString(), threadId: null, agentId: null, now: clock.toISOString() });
    const report = await app.inject({
      method: "PUT",
      url: "/api/speaker/alerts",
      headers: { authorization: `Bearer ${phone.token}` },
      payload: { reminders: [{ id: scheduled.id, dueAt: scheduled.due_at, ring: true }, { id: unscheduled.id, dueAt: unscheduled.due_at, ring: false }] },
    });
    assert.equal(report.statusCode, 200);
    // Only a linked device reports its own alerts.
    assert.equal((await app.inject({ method: "PUT", url: "/api/speaker/alerts", payload: { reminders: [] } })).statusCode, 400);
    await wait(30);
    clock = new Date(clock.getTime() + 61_000);
    await wait(150);
    assert.equal(said(mac, scheduled.id), false, "the phone rings that one itself");
    assert.equal(said(mac, unscheduled.id), true, "the phone only shows it quietly: the Mac says it");
    mac.close();
  });

  it("goes back to the Mac when the phone is unlinked", async () => {
    await app.inject({ method: "POST", url: "/api/speaker", headers: { authorization: `Bearer ${phone.token}` } });
    const mac = await openStream(base);
    await wait(40);
    assert.equal(lastOf(mac, "speaker")?.here, false);
    assert.equal((await app.inject({ method: "DELETE", url: `/api/devices/${phone.device.id}` })).statusCode, 200);
    await wait(40);
    assert.equal(lastOf(mac, "speaker")?.here, true);
    assert.equal((await app.inject({ method: "GET", url: "/api/speaker" })).json().speaker.id, MAC);
    mac.close();
  });
});
