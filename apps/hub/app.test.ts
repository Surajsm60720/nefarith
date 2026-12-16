import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import { loadAgents } from "./agents.ts";
import { createApp, trimInvisible } from "./app.ts";
import { createAnthropic } from "./anthropic.ts";
import { createSwitchableChat } from "./chat-backend.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import type { VoiceDesignRef } from "./delivery.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createSwitchableVoice } from "./voice.ts";
import type { FastifyInstance } from "fastify";

describe("fastify routes", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-app-"));
  const live2dDir = join(dir, "live2d");
  mkdirSync(join(live2dDir, "build"), { recursive: true });
  writeFileSync(join(live2dDir, "build", "index.json"), JSON.stringify({ agents: ["nef"], models: { nef: { url: "build/rigs/nef/nef.model3.json", rig: "angel" } } }));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite"), live2dDir };
  const agents = loadAgents(cfg.root);
  let db: Db;
  let app: FastifyInstance;

  beforeAll(async () => {
    db = openDb(cfg);
    app = await createApp({
      cfg,
      db,
      anthropic: createAnthropic(cfg),
      voice: createSwitchableVoice(cfg),
      speechCache: createSpeechCache(),
      agents,
    });
  });

  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("says who started it, without touching the network", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health/identity" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { pid: number; launcher: string };
    assert.equal(body.pid, process.pid);
    assert.equal(body.launcher, process.env.NEF_LAUNCHER?.trim() || "terminal");
  });

  it("takes Mac replies only from the Mac app, and asks nothing of a Mac that isn't connected", async () => {
    const { macRequests, MacUnavailable } = await import("./mac-requests.ts");
    const id = "00000000-0000-4000-8000-000000000000";
    const page = await app.inject({ method: "POST", url: "/api/mac/replies", payload: { id, ok: true }, headers: { "x-nef-client": "macos", origin: "http://127.0.0.1:5173" } });
    assert.equal(page.statusCode, 403);
    const mac = await app.inject({ method: "POST", url: "/api/mac/replies", payload: { id, ok: true }, headers: { "x-nef-client": "macos" } });
    assert.deepEqual(mac.json(), { waiting: false });
    assert.equal((await app.inject({ method: "POST", url: "/api/mac/replies", payload: { id: "x" }, headers: { "x-nef-client": "macos" } })).statusCode, 400);
    // No Mac app stream is open in this test: the request fails at once instead of waiting.
    await assert.rejects(macRequests.ask("calendar", "status", {}), (error: unknown) => error instanceof MacUnavailable);
  });

  it("takes results and whether music plays only from the Mac app", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const page = { "x-nef-client": "macos", origin: "http://127.0.0.1:5173" };
    assert.equal((await app.inject({ method: "POST", url: "/api/mac/results", payload: { id, status: "done" }, headers: page })).statusCode, 403);
    assert.equal((await app.inject({ method: "POST", url: "/api/mac/results", payload: { id, status: "done" } })).statusCode, 403);
    assert.equal((await app.inject({ method: "POST", url: "/api/mac/results", payload: { id, status: "done" }, headers: { "x-nef-client": "macos" } })).statusCode, 200);
    const { musicState } = await import("./system-controls.ts");
    assert.equal((await app.inject({ method: "POST", url: "/api/mac/now-playing", payload: { playing: true }, headers: page })).statusCode, 403);
    assert.equal(musicState.playing(), false);
    assert.equal((await app.inject({ method: "POST", url: "/api/mac/now-playing", payload: { playing: true }, headers: { "x-nef-client": "macos" } })).statusCode, 200);
    assert.equal(musicState.playing(), true);
    musicState.set(false);
  });

  it("takes the Mac's headphones only from the Mac app", async () => {
    const { audioOutputs } = await import("./system-controls.ts");
    const payload = { name: "AirPods Pro", kind: "airpods", headphones: true };
    const page = await app.inject({ method: "POST", url: "/api/mac/audio-output", payload, headers: { "x-nef-client": "macos", origin: "http://127.0.0.1:5173" } });
    assert.equal(page.statusCode, 403);
    assert.equal((await app.inject({ method: "POST", url: "/api/mac/audio-output", payload: { ...payload, kind: "toaster" }, headers: { "x-nef-client": "macos" } })).statusCode, 400);
    const mac = await app.inject({ method: "POST", url: "/api/mac/audio-output", payload, headers: { "x-nef-client": "macos" } });
    assert.equal(mac.statusCode, 200);
    assert.deepEqual(audioOutputs.current(), payload);
    audioOutputs.take();
  });

  it("turns sound, screen and music on only from the Mac app; anyone may turn it off", async () => {
    const page = await app.inject({ method: "PATCH", url: "/api/settings", payload: { systemControls: "on" } });
    assert.equal(page.statusCode, 403);
    // Clearing it falls back to the default, on: the same as turning it on.
    assert.equal((await app.inject({ method: "PATCH", url: "/api/settings", payload: { systemControls: null } })).statusCode, 403);
    const off = await app.inject({ method: "PATCH", url: "/api/settings", payload: { systemControls: "off" } });
    assert.equal(off.statusCode, 200);
    assert.equal((off.json() as { settings: { systemControls: { value: string } } }).settings.systemControls.value, "off");
    const mac = await app.inject({ method: "PATCH", url: "/api/settings", payload: { systemControls: "on" }, headers: { "x-nef-client": "macos" } });
    assert.equal(mac.statusCode, 200);
    assert.equal((mac.json() as { settings: { systemControls: { value: string } } }).settings.systemControls.value, "on");
  });

  it("shares settings: a voice change applies without a restart, and other sites can't change it", async () => {
    const before = (await app.inject({ method: "GET", url: "/api/settings" })).json() as { speech: { value: string } };
    const target = before.speech.value === "elevenlabs" ? "qwen" : "elevenlabs";
    // From a page (or a phone), speech through ElevenLabs waits for the Mac app's Confirm: every reply's words would go there.
    if (target === "elevenlabs") {
      const held = await app.inject({ method: "PATCH", url: "/api/settings", payload: { speech: target } });
      assert.equal(held.statusCode, 200);
      assert.deepEqual((held.json() as { changed: string[]; speechPending?: boolean }).changed, []);
      assert.equal((held.json() as { speechPending?: boolean }).speechPending, true);
      const shown = (await app.inject({ method: "GET", url: "/api/settings" })).json() as { speech: { value: string }; speechPending: { value: string; at: string; device: string | null } };
      assert.equal(shown.speech.value, before.speech.value);
      assert.equal(shown.speechPending.value, "elevenlabs");
      assert.equal(shown.speechPending.device, null);
      const stale = await app.inject({ method: "POST", url: "/api/settings/pending", headers: { "x-nef-client": "macos" }, payload: { setting: "speech", confirm: true, at: "2000-01-01T00:00:00.000Z" } });
      assert.equal(stale.statusCode, 409);
      assert.equal((await app.inject({ method: "POST", url: "/api/settings/pending", payload: { setting: "speech", confirm: true, at: shown.speechPending.at } })).statusCode, 403);
      const discarded = await app.inject({ method: "POST", url: "/api/settings/pending", headers: { "x-nef-client": "macos" }, payload: { setting: "speech", confirm: false, at: shown.speechPending.at } });
      assert.equal(discarded.statusCode, 200);
      assert.equal(((await app.inject({ method: "GET", url: "/api/settings" })).json() as { speechPending: unknown }).speechPending, null);
    }
    const res = await app.inject({ method: "PATCH", url: "/api/settings", payload: { speech: target }, headers: { "x-nef-client": "macos" } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual((res.json() as { changed: string[] }).changed, ["speech"]);
    assert.equal(cfg.speech, target);
    assert.equal((await app.inject({ method: "PATCH", url: "/api/settings", payload: { speech: "loud" } })).statusCode, 400);
    // An older app may still send the removed Kokoro engine: it means the local voices.
    const old = await app.inject({ method: "PATCH", url: "/api/settings", payload: { speech: "kokoro" } });
    assert.equal(old.statusCode, 200);
    assert.equal(cfg.speech, "qwen");
    const blocked = await app.inject({ method: "PATCH", url: "/api/settings", payload: { speech: "qwen" }, headers: { origin: "https://evil.example.com" } });
    assert.equal(blocked.statusCode, 403);
    await app.inject({ method: "PATCH", url: "/api/settings", payload: { speech: null } });
  });

  it("serves connectors, with the master switch in shared settings and tokens only from the Mac app", async () => {
    const seen: string[] = [];
    const stop = db.connectors.subscribe((change) => seen.push(change.changed));
    const list = (await app.inject({ method: "GET", url: "/api/connectors" })).json() as { master: { enabled: boolean; source: string }; connectors: { id: string; status: string }[] };
    assert.deepEqual(list.master, { enabled: true, source: "default" });
    assert.deepEqual(list.connectors.find((c) => c.id === "system")?.status, "off");
    const off = await app.inject({ method: "PATCH", url: "/api/settings", payload: { connectors: "off" } });
    assert.deepEqual((off.json() as { changed: string[] }).changed, ["connectors"]);
    assert.deepEqual(seen, ["master"]);
    const after = (await app.inject({ method: "GET", url: "/api/connectors" })).json() as { master: { source: string }; connectors: { status: string }[] };
    assert.equal(after.master.source, "setting");
    assert.ok(after.connectors.every((c) => c.status === "master_off"));
    await app.inject({ method: "PATCH", url: "/api/settings", payload: { connectors: null } });
    const page = await app.inject({ method: "PUT", url: "/api/connectors/system/secrets", payload: {}, headers: { "x-nef-client": "macos", origin: "http://127.0.0.1:5173" } });
    assert.equal(page.statusCode, 403);
    const mac = await app.inject({ method: "PUT", url: "/api/connectors/system/secrets", payload: {}, headers: { "x-nef-client": "macos" } });
    assert.deepEqual(mac.json(), { secrets: [] });
    stop();
  });

  it("lists the cast registry", async () => {
    const res = await app.inject({ method: "GET", url: "/api/agents" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { agents: Array<{ id: string; shortName: string }> };
    assert.ok(body.agents.some((agent) => agent.id === "capella" && agent.shortName === "Ellie"));
  });

  it("gives the owner's own short name from a name.<id> memory, and the default back once it's archived", async () => {
    const saved = await app.inject({
      method: "POST",
      url: "/api/memories",
      payload: { kind: "preference", key: "name.capella", content: "Calls Capella “Elle”" },
    });
    assert.ok(saved.statusCode < 300, saved.body);
    const capella = async () =>
      ((await app.inject({ method: "GET", url: "/api/agents" })).json() as { agents: Array<{ id: string; shortName: string; displayName: string; defaultShortName: string }> }).agents.find(
        (agent) => agent.id === "capella",
      )!;
    assert.deepEqual(
      { ...(await capella()) },
      { ...(await capella()), displayName: "Capella", shortName: "Elle", defaultShortName: "Ellie" },
    );
    const id = (saved.json() as { memory: { id: number } }).memory.id;
    await app.inject({ method: "PATCH", url: `/api/memories/${id}`, payload: { status: "archived" } });
    assert.equal((await capella()).shortName, "Ellie");
  });

  it("refuses a short name another companion goes by, and says why", async () => {
    const taken = await app.inject({
      method: "POST",
      url: "/api/memories",
      payload: { kind: "preference", key: "name.capella", content: "Calls Capella “Amy”" },
    });
    assert.equal(taken.statusCode, 400);
    assert.deepEqual(taken.json(), { error: "Amethyst already goes by Amy.", reason: "bad-name" });
    const unquoted = await app.inject({
      method: "POST",
      url: "/api/memories",
      payload: { kind: "preference", key: "name.capella", content: "The owner calls Capella by her full name." },
    });
    assert.equal(unquoted.statusCode, 400);
  });

  it("lists each chat with its last line and the moods of its last 12 replies, oldest first (15 Dec)", async () => {
    const id = (await app.inject({ method: "POST", url: "/api/threads", payload: { title: "Strip" } })).json().thread.id as string;
    const empty = (await app.inject({ method: "POST", url: "/api/threads", payload: { title: "Empty" } })).json().thread.id as string;
    const base = Date.parse("2026-12-15T09:00:00.000Z");
    const at = (i: number) => new Date(base + i * 1000).toISOString();
    for (let i = 0; i < 14; i++) {
      db.addMessage({ id: `s-u${i}`, thread_id: id, role: "user", content: `ask ${i}`, emotion: null, model: null, sentences: null, agent_id: null, created_at: at(i * 2) });
      db.addMessage({ id: `s-a${i}`, thread_id: id, role: "assistant", content: `reply ${i}`, emotion: null, model: null, sentences: null, agent_id: "yuri", mood: i === 13 ? null : `m${i}`, mood_intensity: 0.5, created_at: at(i * 2 + 1) });
    }
    const long = `${"word ".repeat(60)}end`;
    db.addMessage({ id: "s-last", thread_id: id, role: "user", content: long, emotion: null, model: null, sentences: null, agent_id: null, created_at: at(40) });
    const res = await app.inject({ method: "GET", url: "/api/threads" });
    type Row = { id: string; title: string; preview: string; preview_role: string | null; preview_agent_id: string | null; moods: (string | null)[] };
    const rows = (res.json() as { threads: Row[] }).threads;
    const strip = rows.find((row) => row.id === id)!;
    assert.equal(strip.title, "Strip");
    assert.equal(strip.preview_role, "user");
    assert.equal(strip.preview_agent_id, null);
    assert.ok(strip.preview.length <= 120 && strip.preview.endsWith("…"), strip.preview);
    assert.deepEqual(strip.moods, ["m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "m10", "m11", "m12", null]);
    assert.deepEqual(
      (({ preview, preview_role, preview_agent_id, moods }) => ({ preview, preview_role, preview_agent_id, moods }))(rows.find((row) => row.id === empty)!),
      { preview: "", preview_role: null, preview_agent_id: null, moods: [] },
    );
  });

  it("saves a reply to memory with her, the chat and the line, and lists the line it came from (15 Dec)", async () => {
    const id = (await app.inject({ method: "POST", url: "/api/threads", payload: { title: "Save" } })).json().thread.id as string;
    db.addMessage({ id: "mem-a1", thread_id: id, role: "assistant", content: "Your sister's birthday is 3 March.", emotion: null, model: null, sentences: null, agent_id: "sonora", created_at: new Date().toISOString() });
    const saved = await app.inject({
      method: "POST",
      url: "/api/memories",
      payload: { content: "Sister's birthday is 3 March.", agentId: "sonora", threadId: id, messageId: "mem-a1" },
    });
    assert.equal(saved.statusCode, 201, saved.body);
    const memory = (saved.json() as { memory: { id: number; agent_id: string | null; thread_id: string | null } }).memory;
    assert.equal(memory.agent_id, "sonora");
    assert.equal(memory.thread_id, id);
    const listed = (await app.inject({ method: "GET", url: "/api/memories" })).json() as { memories: { id: number; message_id: string | null }[] };
    assert.equal(listed.memories.find((row) => row.id === memory.id)?.message_id, "mem-a1");
    // A line from another chat, or one that isn't there, is left off; an unknown companion is refused.
    const stray = await app.inject({ method: "POST", url: "/api/memories", payload: { content: "Likes oolong.", threadId: id, messageId: "nope" } });
    assert.equal(stray.statusCode, 201);
    assert.equal(listed.memories.length >= 1, true);
    const strayId = (stray.json() as { memory: { id: number } }).memory.id;
    const again = (await app.inject({ method: "GET", url: "/api/memories" })).json() as { memories: { id: number; message_id: string | null }[] };
    assert.equal(again.memories.find((row) => row.id === strayId)?.message_id, null);
    assert.equal((await app.inject({ method: "POST", url: "/api/memories", payload: { content: "x y z", agentId: "nobody" } })).statusCode, 400);
    // Without them it saves as before: nobody's, no chat.
    const plain = (await app.inject({ method: "POST", url: "/api/memories", payload: { content: "Prefers tea." } })).json() as { memory: { agent_id: string | null; thread_id: string | null } };
    assert.deepEqual([plain.memory.agent_id, plain.memory.thread_id], [null, null]);
  });

  it("records handoffs in usage events and daily summary", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/threads",
      payload: { title: "Usage" },
    });
    const id = created.json().thread.id as string;
    const handoff = await app.inject({
      method: "POST",
      url: `/api/threads/${id}/handoff`,
      payload: { agentId: "sonora", reason: "speed" },
    });
    assert.equal(handoff.statusCode, 200);

    const events = await app.inject({ method: "GET", url: "/api/usage/events?kind=handoff&limit=20" });
    assert.equal(events.statusCode, 200);
    const list = events.json().events as Array<{ kind: string; detail: string | null }>;
    assert.ok(list.some((event) => event.kind === "handoff" && (event.detail || "").includes("sonora")));

    const daily = await app.inject({ method: "GET", url: "/api/usage/daily" });
    assert.equal(daily.statusCode, 200);
    assert.ok(daily.json().summary.handoffs >= 1);
  });

  it("stops live speech the page was playing, and rejects a bad stop request", async () => {
    const res = await app.inject({ method: "POST", url: "/api/speech/stop", payload: { ids: ["no-such-reply"] } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { stopped: 0 });
    assert.equal((await app.inject({ method: "POST", url: "/api/speech/stop", payload: { ids: [] } })).statusCode, 400);
    assert.equal((await app.inject({ method: "POST", url: "/api/speech/stop", payload: {} })).statusCode, 400);
    // Why it stopped: answering ("reply") or hearing it again ("replay") keeps a read-back waiting.
    for (const reason of ["reply", "replay", "moved", "cutoff"]) {
      assert.equal((await app.inject({ method: "POST", url: "/api/speech/stop", payload: { ids: ["x"], reason } })).statusCode, 200);
    }
    // Her voice moving to the phone isn't a cut-off: a read-back keeps waiting for the yes (from either device).
    const stopped: string[][] = [];
    const real = db.connectors.speechStopped;
    db.connectors.speechStopped = (ids: string[]) => (stopped.push(ids), 0);
    try {
      await app.inject({ method: "POST", url: "/api/speech/stop", payload: { ids: ["s-moved"], reason: "moved" } });
      await app.inject({ method: "POST", url: "/api/speech/stop", payload: { ids: ["s-cut"], reason: "cutoff" } });
    } finally {
      db.connectors.speechStopped = real;
    }
    assert.deepEqual(stopped, [["s-cut"]]);
    assert.equal((await app.inject({ method: "POST", url: "/api/speech/stop", payload: { ids: ["x"], reason: "other" } })).statusCode, 400);
  });

  it("serves the built 2D models, and nothing at the old 3D path", async () => {
    const res = await app.inject({ method: "GET", url: "/live2d/build/index.json" });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["cache-control"], "no-store");
    const body = res.json() as { models?: Record<string, { url: string }> };
    assert.equal(body.models?.nef?.url, "build/rigs/nef/nef.model3.json");
    assert.equal((await app.inject({ method: "GET", url: "/live2d/build/rigs/nef/missing.json" })).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: "/live2d/../config.ts" })).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: "/vrm/manifest.json" })).statusCode, 404);
  });

  it("speaks with the message agent voice after the thread hands off", async () => {
    const spoken: Array<{ lang?: string; agent?: string; ja?: string }> = [];
    const mockVoice = {
      health: async () => ({ ok: true, detail: "mock" }),
      speak: async (text: string, langCode?: string, _segments?: unknown, design?: VoiceDesignRef) => {
        spoken.push({ lang: langCode, agent: design?.key, ...(langCode === "j" ? { ja: design?.ja.engine } : {}) });
        return {
          audio: Buffer.from("RIFFmock"),
          contentType: "audio/wav",
          wallMs: 42,
          voiceId: langCode === "j" ? "irodori" : "qwen-design",
          chars: text.length,
        };
      },
    };
    const mockApp = await createApp({
      cfg,
      db,
      anthropic: createAnthropic(cfg),
      voice: mockVoice as ReturnType<typeof createSwitchableVoice>,
      speechCache: createSpeechCache(),
      agents,
    });

    const created = await mockApp.inject({
      method: "POST",
      url: "/api/threads",
      payload: { title: "Voice handoff" },
    });
    const threadId = created.json().thread.id as string;
    await mockApp.inject({
      method: "POST",
      url: `/api/threads/${threadId}/handoff`,
      payload: { agentId: "capella", reason: "task" },
    });

    const messageId = "msg-capella-voice";
    const now = new Date().toISOString();
    db.addMessage({
      id: messageId,
      thread_id: threadId,
      role: "assistant",
      content: "Fine. I'll take the checklist.",
      emotion: "default",
      model: "test",
      sentences: JSON.stringify([{ text: "Fine. I'll take the checklist.", emotion: "default" }]),
      agent_id: "capella",
      created_at: now,
    });

    // Active agent moves on; Say that must still use Capella's voice.
    await mockApp.inject({
      method: "POST",
      url: `/api/threads/${threadId}/handoff`,
      payload: { agentId: "nef", reason: "done" },
    });

    const res = await mockApp.inject({
      method: "POST",
      url: `/api/threads/${threadId}/speak`,
      payload: { messageId },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["x-nef-voice-id"], "qwen-design");
    assert.equal(res.headers["x-nef-agent-id"], "capella");
    assert.deepEqual(spoken.at(-1), { lang: "en", agent: "capella" });

    // The JP toggle never sends English text to a Japanese voice.
    const jpToggle = await mockApp.inject({
      method: "POST",
      url: `/api/threads/${threadId}/speak`,
      payload: { messageId, voiceLocale: "jp" },
    });
    assert.equal(jpToggle.statusCode, 200);
    assert.equal(jpToggle.headers["x-nef-voice-id"], "qwen-design");
    assert.equal(jpToggle.headers["x-nef-voice-locale"], "en");

    db.addMessage({
      id: "msg-capella-jp",
      thread_id: threadId,
      role: "assistant",
      content: "べ、別にあんたのためじゃないし。",
      emotion: "default",
      model: "test",
      sentences: null,
      agent_id: "capella",
      created_at: new Date().toISOString(),
    });
    const jp = await mockApp.inject({
      method: "POST",
      url: `/api/threads/${threadId}/speak`,
      payload: { messageId: "msg-capella-jp" },
    });
    assert.equal(jp.statusCode, 200);
    assert.equal(jp.headers["x-nef-voice-id"], "irodori");
    assert.equal(jp.headers["x-nef-voice-locale"], "jp");
    assert.deepEqual(spoken.at(-1), { lang: "j", agent: "capella", ja: "irodori" });

    await mockApp.close();
  });

  it("creates a thread, hands off, and rejects an empty message", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/threads",
      payload: { title: "Demo" },
    });
    assert.equal(created.statusCode, 201);
    const thread = created.json().thread as { id: string; active_agent_id: string };
    assert.equal(thread.active_agent_id, "nef");
    const id = thread.id;

    const handoff = await app.inject({
      method: "POST",
      url: `/api/threads/${id}/handoff`,
      payload: { agentId: "capella", reason: "task time" },
    });
    assert.equal(handoff.statusCode, 200);
    assert.equal(handoff.json().thread.active_agent_id, "capella");
    assert.equal(handoff.json().agent.shortName, "Ellie");

    const badHandoff = await app.inject({
      method: "POST",
      url: `/api/threads/${id}/handoff`,
      payload: { agentId: "paimon" },
    });
    assert.equal(badHandoff.statusCode, 400);

    const missing = await app.inject({
      method: "POST",
      url: `/api/threads/${id}/messages`,
      payload: { content: "   " },
    });
    assert.equal(missing.statusCode, 400);
    // 16 Dec: each mistake says what it is, and nothing but invisible characters is refused before a model call.
    const send = async (payload: unknown) => {
      const res = await app.inject({ method: "POST", url: `/api/threads/${id}/messages`, payload: payload as object });
      return [res.statusCode, (res.json() as { error: string }).error] as const;
    };
    assert.deepEqual(await send({}), [400, "content: required"]);
    assert.deepEqual(await send({ content: 5 }), [400, "content: must be text"]);
    assert.deepEqual(await send({ content: "\u200b" }), [400, "content: has nothing visible in it"]);
    assert.deepEqual(await send({ content: " \u200b\u2060\ufeff\u200d \u3164 " }), [400, "content: has nothing visible in it"]);
    assert.deepEqual(await send({ content: "x".repeat(20_001) }), [400, "content: can be at most 20,000 characters"]);
    // Trimming keeps emoji whole: a flag ends in tag characters, a heart in its variation selector.
    const scotland = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}";
    assert.equal(trimInvisible(`\u200b go ${scotland}\u200b `), `go ${scotland}`);
    assert.equal(trimInvisible("❤️"), "❤️");
    assert.equal(trimInvisible("\u200d👩‍💻\u200d"), "👩‍💻");
    const [badStatus, badInterrupt] = await send({ content: "hi", interrupted: { speechIds: "nope" } });
    assert.equal(badStatus, 400);
    assert.match(badInterrupt, /^interrupted\./);

    const session = await app.inject({
      method: "PATCH",
      url: `/api/threads/${id}`,
      // The long-session toggle went with the deeper model (9 Dec 2026): it's no longer a field.
      payload: { longSession: true },
    });
    assert.equal(session.statusCode, 400);
  });
});

describe("chat backend setting", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-chat-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite"), anthropicApiKey: "" };
  let db: Db;
  let app: FastifyInstance;
  const offVoice = { health: async () => ({ ok: false, detail: "off" }) } as unknown as ReturnType<typeof createSwitchableVoice>;

  beforeAll(async () => {
    db = openDb(cfg);
    // No keys in this environment, so health never reaches the network.
    const chat = createSwitchableChat(cfg, db.settings.resolve().chat.value, {});
    app = await createApp({ cfg, db, anthropic: chat, voice: offVoice, speechCache: createSpeechCache(), agents: loadAgents(cfg.root) });
  });

  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("switches the backend without a restart, reports it in health, and never shows a key", async () => {
    const health = async () => (await app.inject({ method: "GET", url: "/api/health" })).json() as { chat: { provider: string; model: string } };
    assert.equal((await health()).chat.provider, "anthropic");
    // From a page (or a phone), another provider waits for the Mac app's Confirm.
    const page = await app.inject({ method: "PATCH", url: "/api/settings", payload: { chat: { provider: "openai", model: "gpt-5.5" } } });
    assert.equal(page.statusCode, 200);
    assert.equal((page.json() as { chatPending?: boolean }).chatPending, true);
    assert.equal((await health()).chat.provider, "anthropic");
    const res = await app.inject({ method: "PATCH", url: "/api/settings", headers: { "x-nef-client": "macos" }, payload: { chat: { provider: "openai", model: "gpt-5.5" } } });
    assert.equal(res.statusCode, 200);
    // The Mac app's own pick replaces the one waiting.
    assert.equal((res.json() as { settings: { chatPending: unknown } }).settings.chatPending, null);
    assert.deepEqual((res.json() as { changed: string[] }).changed, ["chat"]);
    assert.deepEqual((await health()).chat, { provider: "openai", model: "gpt-5.5", baseUrl: "https://api.openai.com/v1" });
    const settings = await app.inject({ method: "GET", url: "/api/settings" });
    assert.deepEqual((settings.json() as { chat: unknown }).chat, { value: { provider: "openai", model: "gpt-5.5" }, source: "owner" });
    assert.equal(/key/i.test(JSON.stringify((settings.json() as { chat: unknown }).chat)), false);
    const keyed = await app.inject({ method: "PATCH", url: "/api/settings", payload: { chat: { provider: "openai", model: "m", apiKey: "sk-x" } } });
    assert.equal(keyed.statusCode, 400);
    // Back to the hub's own from a page is held too (it moves chats to another provider)…
    assert.equal((await app.inject({ method: "PATCH", url: "/api/settings", payload: { chat: null } })).json().chatPending, true);
    assert.equal((await health()).chat.provider, "openai");
    // …and from the Mac app it goes through.
    await app.inject({ method: "PATCH", url: "/api/settings", headers: { "x-nef-client": "macos" }, payload: { chat: null } });
    assert.equal((await health()).chat.provider, "anthropic");
  });
});

describe("usage logs: report, pages and CSV for a range", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-usage-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite"), anthropicApiKey: "" };
  let db: Db;
  let app: FastifyInstance;
  const offVoice = { health: async () => ({ ok: false, detail: "off" }) } as unknown as ReturnType<typeof createSwitchableVoice>;
  const row = (id: string, created_at: string, kind: string, extra: Record<string, unknown> = {}) =>
    db.addUsageEvent({
      id, created_at, kind: kind as "llm", thread_id: "t1", message_id: null, agent_id: "nef", provider: "anthropic", model: "claude-haiku-5-5",
      ok: 1, latency_ms: 1000, ttft_ms: 500, input_tokens: 100, output_tokens: 50, chars: 10, detail: null, meta: null,
      cache_read_tokens: 1000, cache_write_tokens: 200, cache_write_1h_tokens: 200, chars_in: 5, audio_ms: null, ...extra,
    });

  beforeAll(async () => {
    db = openDb(cfg);
    const chat = createSwitchableChat(cfg, db.settings.resolve().chat.value, {});
    app = await createApp({ cfg, db, anthropic: chat, voice: offVoice, speechCache: createSpeechCache(), agents: loadAgents(cfg.root) });
    db.createThread("t1", "Morning", "2026-12-01T00:00:00.000Z", "nef");
    for (let i = 0; i < 5; i += 1) row(`a${i}`, `2026-12-08T0${i}:00:00.000Z`, "llm");
    row("old", "2026-11-01T00:00:00.000Z", "llm");
    row("v1", "2026-12-08T05:00:00.000Z", "tts", { input_tokens: null, output_tokens: null, cache_read_tokens: null, cache_write_tokens: null, cache_write_1h_tokens: null, model: "qwen3-tts", audio_ms: 4000, meta: JSON.stringify({ billable: true }) });
  });
  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const range = "from=2026-12-08T00:00:00.000Z&to=2026-12-09T00:00:00.000Z&tz=UTC";

  it("reports only the range, with costs from the price table", async () => {
    const res = await app.inject({ method: "GET", url: `/api/usage/report?${range}` });
    assert.equal(res.statusCode, 200);
    const report = res.json();
    assert.equal(report.totals.calls, 5, "the November reply is outside the range");
    const each = (100 * 0.1 + 1000 * 0.01 + 200 * 0.1 * 2 + 50 * 0.5) / 1e6;
    assert.ok(Math.abs(report.totals.cost.total - 5 * each) < 1e-12, String(report.totals.cost.total));
    assert.equal(report.totals.voice.audioMs, 4000);
    assert.equal(report.byChat[0].label, "Morning");
    assert.equal(report.prices.asOf.length, 10);
  });

  it("pages through events newest first, filters by kind, and carries each one's cost parts", async () => {
    const first = (await app.inject({ method: "GET", url: `/api/usage/events?${range}&kind=llm&limit=2` })).json();
    assert.deepEqual(first.events.map((e: { id: string }) => e.id), ["a4", "a3"]);
    assert.ok(first.events[0].cost.cacheWrite > 0);
    assert.equal(first.events[0].cacheTtl, "1h");
    const second = (await app.inject({ method: "GET", url: `/api/usage/events?${range}&kind=llm&limit=2&before=${encodeURIComponent(first.next)}` })).json();
    assert.deepEqual(second.events.map((e: { id: string }) => e.id), ["a2", "a1"]);
    const both = (await app.inject({ method: "GET", url: `/api/usage/events?${range}&kind=llm,tts&limit=50` })).json();
    assert.equal(both.events.length, 6);
    assert.equal(both.next, null);
    const anyTime = (await app.inject({ method: "GET", url: "/api/usage/events?limit=50" })).json();
    assert.equal(anyTime.events.length, 7, "without a range: the newest events of any time, as older apps ask");
    assert.equal((await app.inject({ method: "GET", url: "/api/usage/events?kind=nope" })).statusCode, 400);
  });

  it("exports the range as CSV", async () => {
    const res = await app.inject({ method: "GET", url: `/api/usage/export.csv?${range}` });
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers["content-type"]), /text\/csv/);
    assert.match(String(res.headers["content-disposition"]), /nefarith-usage-2026-12-08-to-2026-12-08\.csv/, "one day, named for that day");
    const kolkata = await app.inject({ method: "GET", url: "/api/usage/export.csv?from=2026-12-01T18:30:00.000Z&to=2026-12-08T18:30:00.000Z&tz=Asia/Kolkata" });
    assert.match(String(kolkata.headers["content-disposition"]), /nefarith-usage-2026-12-02-to-2026-12-08\.csv/, "the owner's own days");
    assert.match(kolkata.body.split("\r\n")[0]!, /cost_cache_write_5m_usd,cost_cache_write_1h_usd/);
    assert.equal(res.body.trim().split("\r\n").length, 7, "header plus six events");
  });
});
