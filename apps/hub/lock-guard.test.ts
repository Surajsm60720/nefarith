import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, it } from "vitest";
import { loadAgents } from "./agents.ts";
import type { createAnthropic } from "./anthropic.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { lockedConnectors } from "./connectors/routes.ts";
import type { ConnectorsView } from "./connectors/types.ts";
import { openDb, type Db } from "./db.ts";
import { TranscribeError } from "./listen.ts";
import { PHRASE_MAX_SECONDS } from "./lock.ts";
import { parseReply } from "./sentences.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createVoice } from "./voice.ts";
import { EmbedError, type Embedding } from "./voice-id.ts";

/*
 * What a locked session can't change (voice-lock-routes.ts `isOwnerWrite`, app.ts, connectors/routes.ts),
 * what needs the passcode fresh even when unlocked, the Mac app's stage, and voice unlocks' limits:
 * regressions from the security review of the lock (docs/apps/ARCHITECTURE.md, "Knowing your voice, the
 * lock, and interrupting").
 */

function wav(seconds = 3): Buffer {
  const samples = Math.round(16_000 * seconds);
  const out = Buffer.alloc(44 + samples * 2);
  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(36 + samples * 2, 4);
  out.write("WAVE", 8, "ascii");
  out.write("fmt ", 12, "ascii");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(16_000, 24);
  out.writeUInt32LE(32_000, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36, "ascii");
  out.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1) out.writeInt16LE(Math.round(Math.sin(i / 8) * 3000), 44 + i * 2);
  return out;
}

const cookieFrom = (res: { headers: Record<string, unknown> }): string => String(res.headers["set-cookie"] ?? "").split(";")[0]!;

describe("the lock, after the security review", () => {
  const cfg = loadConfig();
  const dir = mkdtempSync(join(tmpdir(), "nef-lockguard-"));
  const testCfg = { ...cfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
  let db: Db;
  let app: FastifyInstance;
  const owner = new Float32Array(8);
  owner[0] = 1;
  const stranger = new Float32Array(8);
  stranger[5] = 1;
  let voiceNow = owner;
  let heardText = "hello";
  let transcribeFails = false;
  let embedFails = false;
  const transcriber = {
    async transcribe() {
      await new Promise((done) => setTimeout(done, 20));
      if (transcribeFails) throw new TranscribeError(503, "down", "The voice server isn't running");
      return { text: heardText, lang: "en" as const, ms: 1 };
    },
  };
  const embedder = {
    status: () => "ready" as const,
    async embed(): Promise<Embedding> {
      if (embedFails) throw new EmbedError(503, "loading", "loading");
      return { embedding: voiceNow, dim: 8, model: "fake", seconds: 3, speechSeconds: 3 };
    },
  };
  const anthropic: ReturnType<typeof createAnthropic> = {
    health: async () => ({ ok: true, detail: "scripted" }),
    async streamReply(args) {
      const words = "mood calm 0.4\nOkay.";
      args.handlers.onText(words);
      const parsed = parseReply(words);
      args.handlers.onDone({ text: words, emotion: parsed.emotion, model: "claude-haiku-5-5", sentences: parsed.sentences, latencyMs: 1, ttftMs: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, thinking: "off" });
    },
  };
  const mac = { "x-nef-client": "macos" };
  const unhandled: unknown[] = [];
  const onUnhandled = (error: unknown) => unhandled.push(error);

  beforeAll(async () => {
    process.on("unhandledRejection", onUnhandled);
    db = openDb(testCfg);
    app = await createApp({
      cfg: testCfg,
      db,
      anthropic,
      voice: createVoice({ ...testCfg, kokoroUrl: "http://127.0.0.1:59999" }),
      speechCache: createSpeechCache(),
      agents: loadAgents(cfg.root),
      transcriber: transcriber as never,
      embedder,
    });
    // The owner's voice, then the passcode and the lock, all from the Mac app.
    assert.equal((await app.inject({ method: "POST", url: "/api/voice-id/samples", headers: { ...mac, "content-type": "audio/wav", "x-nef-profile": "new-owner" }, payload: wav() })).statusCode, 200);
    assert.equal((await app.inject({ method: "POST", url: "/api/lock/passcode", headers: mac, payload: { passcode: "7351" } })).statusCode, 200);
    assert.equal((await app.inject({ method: "PATCH", url: "/api/lock/settings", headers: mac, payload: { on: true } })).json().lock.on, true);
  });
  afterAll(async () => {
    process.off("unhandledRejection", onUnhandled);
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Unlocks the Mac app by passcode (fresh), clearing any wait left by earlier tests. */
  const macWithPasscode = async () => {
    db.lock.clearFailures();
    const res = await app.inject({ method: "POST", url: "/api/lock/unlock", headers: mac, payload: { passcode: "7351" } });
    assert.equal(res.statusCode, 200);
    return res;
  };

  it("a locked session can't change the owner's settings, connectors, devices or friendship (423)", async () => {
    await macWithPasscode();
    const connectors = (await app.inject({ method: "GET", url: "/api/connectors", headers: mac })).json() as ConnectorsView;
    const someId = connectors.connectors[0]!.id;
    const writes: Array<[string, string, unknown?]> = [
      ["PATCH", "/api/settings", { chat: { provider: "custom", baseUrl: "http://192.168.1.66:9000/v1", model: "x" } }],
      ["PATCH", "/api/settings", { bridges: "off" }],
      ["PATCH", "/api/settings", { replyLanguage: "jp" }],
      ["POST", "/api/friendship/reset"],
      ["PATCH", `/api/connectors/${someId}`, { enabled: false }],
      ["POST", `/api/connectors/${someId}/check`],
      ["DELETE", `/api/connectors/${someId}`],
      ["PUT", `/api/connectors/${someId}/secrets`, { token: "x" }],
      ["PUT", `/api/connectors/${someId}/accounts/new/secrets`, { token: "x" }],
      ["DELETE", `/api/connectors/${someId}/accounts/default`],
      ["POST", "/api/connectors/manifests/check", { manifest: "{}" }],
      ["POST", "/api/connectors/manifests", { manifest: "{}" }],
      ["DELETE", "/api/connectors/files/folders/abc"],
      ["POST", "/api/mac/files/folders", { path: "/tmp", mode: "read" }],
      ["POST", "/api/devices/pairing"],
      ["PUT", "/api/devices/access", { tailnet: true }],
      ["PATCH", "/api/devices/x", { name: "Mine" }],
      ["DELETE", "/api/devices/x"],
    ];
    for (const [method, url, payload] of writes) {
      const res = await app.inject({ method: method as "POST", url, ...(payload ? { payload: payload as object } : {}) });
      assert.equal(res.statusCode, 423, `${method} ${url}`);
      assert.equal(res.json().error, "locked", `${method} ${url}`);
    }
    // Nothing changed.
    assert.equal(db.settings.resolve().chat.source === "owner" && db.settings.resolve().chat.value.provider === "custom", false);
    // How this surface looks, and whether replies are spoken, stay open.
    assert.equal((await app.inject({ method: "PATCH", url: "/api/settings", payload: { speakReplies: false } })).statusCode, 200);
    // The turn itself stays open: a new chat, a message, stopping speech.
    assert.equal((await app.inject({ method: "POST", url: "/api/threads", payload: {} })).statusCode, 201);
    assert.equal((await app.inject({ method: "POST", url: "/api/speech/stop", payload: { ids: ["x"] } })).statusCode, 200);
  });

  it("while locked, the Mac app can put back tokens for a connector that's on, but can't sign in anew", async () => {
    await macWithPasscode();
    const listed = (await app.inject({ method: "GET", url: "/api/connectors", headers: mac })).json() as ConnectorsView;
    let enabled: string | null = null;
    for (const connector of listed.connectors.filter((entry) => entry.accounts.length === 0)) {
      const res = await app.inject({ method: "PATCH", url: `/api/connectors/${connector.id}`, headers: mac, payload: { enabled: true } });
      if (res.statusCode === 200) { enabled = connector.id; break; }
    }
    assert.ok(enabled, "some connector could be turned on");
    assert.equal((await app.inject({ method: "POST", url: "/api/lock/lock", headers: mac })).statusCode, 200);
    // The restore after a hub start: not refused for the lock (whatever the token itself makes of it).
    const restore = await app.inject({ method: "PUT", url: `/api/connectors/${enabled}/secrets`, headers: mac, payload: { token: "kept-token" } });
    assert.notEqual(restore.statusCode, 423, restore.body);
    // A new sign-in, or a page, is still the lock's.
    assert.equal((await app.inject({ method: "PUT", url: `/api/connectors/${enabled}/accounts/new/secrets`, headers: mac, payload: { token: "x" } })).statusCode, 423);
    assert.equal((await app.inject({ method: "PUT", url: `/api/connectors/${enabled}/secrets`, payload: { token: "x" } })).statusCode, 423);
  });

  it("another chat backend, or more connector access, needs the passcode fresh even when unlocked", async () => {
    // Touch ID: unlocked, but not a fresh passcode.
    await app.inject({ method: "POST", url: "/api/lock/lock", headers: mac });
    assert.equal((await app.inject({ method: "POST", url: "/api/lock/unlock", headers: mac, payload: { biometric: true } })).statusCode, 200);
    const moveChat = () => app.inject({ method: "PATCH", url: "/api/settings", headers: mac, payload: { chat: { provider: "custom", baseUrl: "http://127.0.0.1:9000/v1", model: "x" } } });
    const refused = await moveChat();
    assert.equal(refused.statusCode, 423);
    assert.equal(refused.json().reason, "passcode-needed");
    assert.notEqual(db.settings.resolve().chat.value.provider, "custom");
    const connectorId = ((await app.inject({ method: "GET", url: "/api/connectors", headers: mac })).json() as ConnectorsView).connectors.find((view) => !view.enabled)?.id;
    if (connectorId) {
      const on = await app.inject({ method: "PATCH", url: `/api/connectors/${connectorId}`, headers: mac, payload: { enabled: true } });
      assert.equal(on.statusCode, 423);
      assert.equal(on.json().reason, "passcode-needed");
    }
    // Turning things off narrows: fine unlocked.
    assert.equal((await app.inject({ method: "PATCH", url: "/api/settings", headers: mac, payload: { bridges: "off" } })).statusCode, 200);
    // With the passcode typed just now: allowed.
    await macWithPasscode();
    assert.equal((await moveChat()).statusCode, 200);
    assert.equal((await app.inject({ method: "PATCH", url: "/api/settings", headers: mac, payload: { chat: null } })).statusCode, 200);
  });

  it("a chat with private things: no handoff while locked (its answer names the chat)", async () => {
    await macWithPasscode();
    const mine = (await app.inject({ method: "POST", url: "/api/threads", headers: mac, payload: { title: "Loan with Example Bank" } })).json().thread.id as string;
    await app.inject({ method: "POST", url: `/api/threads/${mine}/messages`, headers: mac, payload: { content: "hello" } });
    const locked = await app.inject({ method: "POST", url: `/api/threads/${mine}/handoff`, payload: { agentId: "capella" } });
    assert.equal(locked.statusCode, 423);
    assert.ok(!locked.body.includes("Example Bank"));
    assert.equal(db.getThread(mine)!.active_agent_id, "nef");
    // A chat only guests have used: open.
    const guests = (await app.inject({ method: "POST", url: "/api/threads", payload: {} })).json().thread.id as string;
    assert.equal((await app.inject({ method: "POST", url: `/api/threads/${guests}/handoff`, payload: { agentId: "capella" } })).statusCode, 200);
    // Unlocked: open.
    assert.equal((await app.inject({ method: "POST", url: `/api/threads/${mine}/handoff`, headers: mac, payload: { agentId: "capella" } })).statusCode, 200);
  });

  it("connectors while locked: the list draws, without accounts, config values or folder paths", async () => {
    await macWithPasscode();
    const folder = join(dir, "Medical records");
    mkdirSync(folder, { recursive: true });
    const added = await app.inject({ method: "POST", url: "/api/mac/files/folders", headers: mac, payload: { path: folder, mode: "read" } });
    const open = (await app.inject({ method: "GET", url: "/api/connectors", headers: mac })).json();
    const shut = (await app.inject({ method: "GET", url: "/api/connectors" })).json();
    assert.equal(shut.locked, true);
    assert.equal(shut.connectors.length, open.connectors.length);
    for (const view of shut.connectors as ConnectorsView["connectors"]) {
      assert.ok(view.config.every((field) => field.value === ""), view.id);
      assert.ok(view.accounts.every((account) => account.email === null && account.handle === null), view.id);
    }
    assert.ok(!JSON.stringify(shut).includes("Medical records"));
    if (added.statusCode === 200) {
      assert.ok(JSON.stringify(open).includes("Medical records"));
      const folders = await app.inject({ method: "GET", url: "/api/connectors/files/folders" });
      assert.equal(folders.statusCode, 200);
      assert.equal(folders.json().locked, true);
      assert.ok(!folders.body.includes("Medical records"));
      assert.ok(folders.json().folders.every((entry: { path: string }) => entry.path === ""));
    }
  });

  it("redacts accounts and config in the locked view", () => {
    const view = {
      master: { enabled: true, source: "owner" },
      connectors: [
        {
          id: "gmail",
          accounts: [{ account: "123", name: "Suraj", handle: "@suraj", email: "suraj@example.com", avatarUrl: "https://x/y.png", status: "ok", connectedAt: "x" }],
          config: [{ key: "baseUrl", value: "https://grafana.home.lan" }],
          lastError: "suraj@example.com: token expired",
          folders: [{ id: "f", name: "Taxes", path: "/Users/suraj/Taxes", mode: "read", addedAt: "x", problem: null }],
          sync: { state: "ok", folderName: "LifeOS", folder: "/Users/suraj/LifeOS", problem: null, exportedAt: null, stale: false, pending: 0, lastRejection: null, receipts: [{ id: "r" }] },
        },
      ],
    } as unknown as ConnectorsView;
    const shown = JSON.stringify(lockedConnectors(view));
    for (const secret of ["Suraj", "@suraj", "suraj@example.com", "y.png", "grafana.home.lan", "Taxes", "/Users/suraj"]) assert.ok(!shown.includes(secret), secret);
  });

  it("the Mac app's stage locks with the Mac app, and each unlock replaces it", async () => {
    const first = (await app.inject({ method: "POST", url: "/api/lock/unlock", headers: mac, payload: { biometric: true } })).json().stageCookie.value as string;
    const second = (await app.inject({ method: "POST", url: "/api/lock/unlock", headers: mac, payload: { biometric: true } })).json().stageCookie.value as string;
    const memories = (value: string) => app.inject({ method: "GET", url: "/api/memories", headers: { cookie: `nef_unlock=${value}` } });
    assert.equal((await memories(first)).statusCode, 423);
    assert.equal((await memories(second)).statusCode, 200);
    await app.inject({ method: "POST", url: "/api/lock/lock", headers: mac });
    assert.equal((await app.inject({ method: "GET", url: "/api/memories", headers: mac })).statusCode, 423);
    assert.equal((await memories(second)).statusCode, 423);
  });

  it("a page can't pass for the Mac app by sending its header (browsers add Sec-Fetch-*, even on a GET with no Origin)", async () => {
    await app.inject({ method: "POST", url: "/api/lock/unlock", headers: mac, payload: { biometric: true } });
    assert.equal((await app.inject({ method: "GET", url: "/api/memories", headers: mac })).statusCode, 200);
    const page = await app.inject({ method: "GET", url: "/api/memories", headers: { ...mac, "sec-fetch-mode": "cors", "sec-fetch-site": "same-origin" } });
    assert.equal(page.statusCode, 423);
    await app.inject({ method: "POST", url: "/api/lock/lock", headers: mac });
  });

  it("40 passcode guesses at once, the right one 30th: at most 5 tried, the 30th refused with a wait", async () => {
    db.lock.clearFailures();
    const codes = Array.from({ length: 40 }, (_, i) => (i === 30 ? "7351" : String(1000 + i)));
    const results = await Promise.all(codes.map((passcode) => app.inject({ method: "POST", url: "/api/lock/unlock", payload: { passcode } })));
    const tally: Record<number, number> = {};
    for (const res of results) tally[res.statusCode] = (tally[res.statusCode] ?? 0) + 1;
    assert.ok((tally[401] ?? 0) <= 5, JSON.stringify(tally));
    assert.equal(tally[200], undefined, JSON.stringify(tally));
    assert.equal(results[30]!.statusCode, 429);
    assert.ok(Number(results[30]!.headers["retry-after"]) > 0);
    db.lock.clearFailures();
  });

  it("a failing embedder and a failing transcriber on a voice unlock leave no unhandled rejection", async () => {
    db.lock.clearFailures();
    const page = await app.inject({ method: "GET", url: "/api/lock/phrase?lang=en" });
    assert.equal(page.statusCode, 200);
    embedFails = true;
    transcribeFails = true;
    try {
      const res = await app.inject({ method: "POST", url: "/api/lock/unlock", headers: { cookie: cookieFrom(page), "content-type": "audio/wav" }, payload: wav() });
      assert.equal(res.statusCode, 503);
      await new Promise((done) => setTimeout(done, 50));
      assert.deepEqual(unhandled, []);
    } finally {
      embedFails = false;
      transcribeFails = false;
    }
  });

  it("voice unlocks: a long clip is refused, a ramble doesn't count, and failures use up tries", async () => {
    db.lock.clearFailures();
    const ask = async () => {
      const res = await app.inject({ method: "GET", url: "/api/lock/phrase?lang=en" });
      return { cookie: cookieFrom(res), phrase: res.json().phrase as string };
    };
    const unlock = (cookie: string, seconds = 3) => app.inject({ method: "POST", url: "/api/lock/unlock", headers: { cookie, "content-type": "audio/wav" }, payload: wav(seconds) });

    const long = await ask();
    heardText = long.phrase;
    const tooLong = await unlock(long.cookie, PHRASE_MAX_SECONDS + 1);
    assert.equal(tooLong.statusCode, 400);
    assert.equal(tooLong.json().reason, "too-long");

    const ramble = await ask();
    heardText = `${"so I was saying that ".repeat(4)}${ramble.phrase}`;
    assert.equal((await unlock(ramble.cookie)).json().reason, "not-heard");

    // A stranger saying the words, again and again: the same counter as the passcode, then waits.
    voiceNow = stranger;
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const next = await ask();
      heardText = next.phrase;
      statuses.push((await unlock(next.cookie)).statusCode);
    }
    assert.ok(statuses.includes(429), JSON.stringify(statuses));
    assert.ok(db.lock.failures() >= 5);
    // While waiting, even the owner's voice saying it doesn't unlock.
    voiceNow = owner;
    const waiting = await ask();
    heardText = waiting.phrase;
    assert.equal((await unlock(waiting.cookie)).statusCode, 429);
    db.lock.clearFailures();
    heardText = "hello";
  });

  it("the first passcode and turning the lock on are the Mac app's (or an unlocked session's)", async () => {
    // A fresh hub: no passcode yet.
    const fresh = mkdtempSync(join(tmpdir(), "nef-lockguard-first-"));
    const freshCfg = { ...cfg, dataDir: fresh, dbPath: join(fresh, "test.sqlite") };
    const freshDb = openDb(freshCfg);
    const other = await createApp({ cfg: freshCfg, db: freshDb, anthropic, voice: createVoice({ ...freshCfg, kokoroUrl: "http://127.0.0.1:59999" }), speechCache: createSpeechCache(), agents: loadAgents(cfg.root) });
    try {
      assert.equal((await other.inject({ method: "POST", url: "/api/lock/passcode", payload: { passcode: "1111" } })).statusCode, 403);
      assert.equal((await other.inject({ method: "POST", url: "/api/lock/passcode", headers: { ...mac, origin: "http://127.0.0.1:8787" }, payload: { passcode: "1111" } })).statusCode, 403);
      assert.equal((await other.inject({ method: "POST", url: "/api/lock/passcode", headers: mac, payload: { passcode: "2222" } })).statusCode, 200);
      // A page can't turn it on (to lock the owner out) without the passcode.
      assert.equal((await other.inject({ method: "PATCH", url: "/api/lock/settings", payload: { on: true } })).statusCode, 423);
      assert.equal((await other.inject({ method: "PATCH", url: "/api/lock/settings", payload: { on: true, passcode: "2222" } })).json().lock.on, true);
    } finally {
      await other.close();
      freshDb.close();
      rmSync(fresh, { recursive: true, force: true });
    }
  });
});
