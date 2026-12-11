import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import { loadAgents } from "./agents.ts";
import type { createAnthropic } from "./anthropic.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import type { ToolCall } from "./memory-tools.ts";
import { fireDueReminders } from "./reminders.ts";
import { parseReply } from "./sentences.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createVoice } from "./voice.ts";
import { EmbedError, type Embedding } from "./voice-id.ts";

/*
 * Voices, the lock and guest mode over HTTP (voice-lock-routes.ts, lock.ts, turn-who.ts), with a fake
 * voice server (transcripts and embeddings set per test) and a scripted model.
 */

/** A 16 kHz mono 16-bit PCM WAV of `seconds` of quiet tone. */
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

function unit(axis: number, dim = 8): Float32Array {
  const vector = new Float32Array(dim);
  vector[axis] = 1;
  return vector;
}
const OWNER = unit(0);
const MUM = unit(3);
const STRANGER = unit(6);

function sseEvents(body: string): Array<{ event: string; data: Record<string, unknown> }> {
  return body
    .split("\n\n")
    .filter((chunk) => chunk.startsWith("event:"))
    .map((chunk) => ({
      event: /^event: (.*)$/m.exec(chunk)?.[1] ?? "message",
      data: JSON.parse(/^data: (.*)$/m.exec(chunk)?.[1] ?? "{}") as Record<string, unknown>,
    }));
}

const cookieFrom = (res: { headers: Record<string, unknown> }): string => {
  const header = res.headers["set-cookie"];
  const value = Array.isArray(header) ? header[0] : String(header ?? "");
  return value.split(";")[0]!;
};

describe("voices, the lock and guest mode", () => {
  const cfg = loadConfig();
  const dir = mkdtempSync(join(tmpdir(), "nef-voicelock-"));
  const testCfg = { ...cfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
  const agents = loadAgents(cfg.root);
  let db: Db;
  let app: FastifyInstance;
  let skew = 0;

  // The fake voice server.
  let heardText = "hello there";
  let voiceNow: Float32Array = OWNER;
  let speech = 3;
  let embedDelay = 0;
  let embedFails = false;
  const transcriber = {
    async transcribe() {
      return { text: heardText, lang: "en" as const, ms: 1 };
    },
  };
  const embedder = {
    status: () => "ready" as const,
    async embed(): Promise<Embedding> {
      if (embedDelay) await new Promise((done) => setTimeout(done, embedDelay));
      if (embedFails) throw new EmbedError(503, "loading", "loading");
      return { embedding: voiceNow, dim: voiceNow.length, model: "fake-ecapa", seconds: speech, speechSeconds: speech };
    },
  };

  // The scripted model: what each reply was given.
  type Seen = { trailing: string; tools: string[]; history: string[] };
  const seen: Seen[] = [];
  const script: { words: string; calls?: ToolCall[] }[] = [];
  const toolResults: { name: string; status: string }[] = [];
  const anthropic: ReturnType<typeof createAnthropic> = {
    health: async () => ({ ok: true, detail: "scripted" }),
    async streamReply(args) {
      seen.push({ trailing: args.trailingContext ?? "", tools: (args.tools ?? []).map((tool) => tool.name), history: args.history.map((message) => message.content) });
      const step = script.shift() ?? { words: "mood calm 0.4\nOkay." };
      if (step.calls?.length) {
        const round = await args.onToolCalls!(step.calls, { hiddenWords: false });
        round.results.forEach((result, index) => toolResults.push({ name: step.calls![index]!.name, status: result.status }));
      }
      args.handlers.onText(step.words);
      const parsed = parseReply(step.words);
      args.handlers.onDone({ text: step.words, emotion: parsed.emotion, model: "claude-haiku-5-5", sentences: parsed.sentences, latencyMs: 1, ttftMs: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, thinking: "off" });
    },
  };

  /** A browser on this Mac unlocked with the passcode: its cookie. */
  let owner = "";
  const as = (cookie?: string, more: Record<string, string> = {}) => ({ ...(cookie ? { cookie } : {}), ...more });

  beforeAll(async () => {
    db = openDb(testCfg);
    app = await createApp({
      cfg: testCfg,
      db,
      anthropic,
      voice: createVoice({ ...testCfg, kokoroUrl: "http://127.0.0.1:59999" }),
      speechCache: createSpeechCache(),
      agents,
      transcriber: transcriber as never,
      embedder,
      now: () => new Date(Date.now() + skew),
      reminderIntervalMs: 50,
    });
  });

  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    seen.length = 0;
    script.length = 0;
    toolResults.length = 0;
    heardText = "hello there";
    voiceNow = OWNER;
    speech = 3;
    embedDelay = 0;
    embedFails = false;
  });

  const sample = (profile: string, cookie?: string, kind = "mac") =>
    app.inject({ method: "POST", url: "/api/voice-id/samples", headers: as(cookie, { "content-type": "audio/wav", "x-nef-profile": profile, "x-nef-device-kind": kind, "x-nef-name": "Suraj" }), payload: wav() });
  const newThread = async (cookie?: string) => (await app.inject({ method: "POST", url: "/api/threads", headers: as(cookie), payload: {} })).json().thread.id as string;
  const listen = (threadId: string, cookie?: string, headers: Record<string, string> = {}) =>
    app.inject({ method: "POST", url: `/api/threads/${threadId}/listen`, headers: as(cookie, { "content-type": "audio/wav", ...headers }), payload: wav() });
  const typed = (threadId: string, content: string, cookie?: string, extra: Record<string, unknown> = {}) =>
    app.inject({ method: "POST", url: `/api/threads/${threadId}/messages`, headers: as(cookie), payload: { content, ...extra } });

  it("enrols the owner and named guests; one owner; short clips refused with a plain note", async () => {
    const before = (await app.inject({ method: "GET", url: "/api/voice-id" })).json();
    assert.equal(before.enabled, false);
    assert.deepEqual(before.lock, { on: false, unlocked: false, until: null, hasPasscode: false, idleMinutes: 10 });

    speech = 1.8;
    const short = await sample("new-owner");
    assert.equal(short.statusCode, 422);
    assert.equal(short.json().quality.ok, false);
    assert.match(short.json().quality.note, /too short/i);
    // Nothing was made from it.
    assert.equal((await app.inject({ method: "GET", url: "/api/voice-id" })).json().profiles.length, 0);

    speech = 3;
    const first = await sample("new-owner");
    assert.equal(first.statusCode, 200);
    assert.deepEqual(first.json().samples, { mac: 1, iphone: 0, browser: 0 });
    assert.equal(first.json().quality.ok, true);
    assert.equal((await sample("new-owner")).statusCode, 409);
    assert.equal((await sample(String(first.json().profileId))).json().samples.mac, 2);

    voiceNow = MUM;
    const mum = await sample(`new-guest:${encodeURIComponent("Mum")}`);
    assert.equal(mum.statusCode, 200);

    const view = (await app.inject({ method: "GET", url: "/api/voice-id" })).json();
    assert.equal(view.enabled, true);
    assert.deepEqual(view.profiles.map((profile: { name: string; role: string }) => [profile.name, profile.role]), [["Suraj", "owner"], ["Mum", "guest"]]);
    // Embeddings never leave the hub.
    assert.ok(!JSON.stringify(view).includes("embedding"));
  });

  it("guards voices once there's a passcode: unlocked to enrol, change or delete", async () => {
    // The first passcode is set in the Mac app (or an unlocked session), never by a page.
    const page = await app.inject({ method: "POST", url: "/api/lock/passcode", payload: { passcode: "2468" } });
    assert.equal(page.statusCode, 403);
    assert.equal((await app.inject({ method: "GET", url: "/api/lock" })).json().lock.hasPasscode, false);
    const set = await app.inject({ method: "POST", url: "/api/lock/passcode", headers: { "x-nef-client": "macos" }, payload: { passcode: "2468" } });
    assert.equal(set.statusCode, 200);
    assert.equal(set.json().lock.unlocked, true);
    // A browser on this Mac unlocks with it: its cookie.
    const unlocked = await app.inject({ method: "POST", url: "/api/lock/unlock", payload: { passcode: "2468" } });
    owner = cookieFrom(unlocked);
    assert.match(String(unlocked.headers["set-cookie"]), /^nef_unlock=[\w-]+; HttpOnly; SameSite=Strict; Path=\//);
    // The view is of the new browser session.
    assert.equal(unlocked.json().lock.unlocked, true);

    const mumId = (await app.inject({ method: "GET", url: "/api/voice-id" })).json().profiles[1].id as number;
    assert.equal((await sample("new-guest:Dad")).statusCode, 423);
    assert.equal((await app.inject({ method: "PATCH", url: `/api/voice-id/profiles/${mumId}`, payload: { name: "Mom" } })).statusCode, 423);
    assert.equal((await app.inject({ method: "DELETE", url: `/api/voice-id/profiles/${mumId}` })).statusCode, 423);
    assert.equal((await app.inject({ method: "DELETE", url: "/api/voice-id" })).statusCode, 423);
    // A second passcode change needs the passcode.
    assert.equal((await app.inject({ method: "POST", url: "/api/lock/passcode", payload: { passcode: "1357" } })).statusCode, 423);

    const renamed = await app.inject({ method: "PATCH", url: `/api/voice-id/profiles/${mumId}`, headers: as(owner), payload: { name: "Mom" } });
    assert.equal(renamed.statusCode, 200);
    assert.equal(renamed.json().profile.name, "Mom");
    assert.equal((await app.inject({ method: "GET", url: "/api/lock", headers: as(owner) })).json().lock.unlocked, true);
  });

  it("turns the lock on only with a passcode, and off only with it fresh", async () => {
    // Someone else can't turn it on to lock the owner out: an unlocked session, the Mac app, or the passcode.
    assert.equal((await app.inject({ method: "PATCH", url: "/api/lock/settings", payload: { on: true } })).json().reason, "passcode-needed");
    assert.equal((await app.inject({ method: "PATCH", url: "/api/lock/settings", headers: as(owner), payload: { on: true } })).json().lock.on, true);
    assert.deepEqual((await app.inject({ method: "PATCH", url: "/api/lock/settings", payload: { on: false } })).json().reason, "passcode-needed");
    const wrong = await app.inject({ method: "PATCH", url: "/api/lock/settings", payload: { on: false, passcode: "0000" } });
    assert.equal(wrong.statusCode, 401);
    assert.equal(wrong.json().triesLeft, 4);
    // The owner's browser typed it just now: it may turn it off without typing it again.
    assert.equal((await app.inject({ method: "PATCH", url: "/api/lock/settings", headers: as(owner), payload: { on: false } })).json().lock.on, false);
    assert.equal((await app.inject({ method: "PATCH", url: "/api/lock/settings", payload: { idleMinutes: 30 } })).statusCode, 423);
    assert.equal((await app.inject({ method: "PATCH", url: "/api/lock/settings", headers: as(owner), payload: { on: true, idleMinutes: 15 } })).json().lock.idleMinutes, 15);
  });

  it("answers 423 on every private route while locked, and everything once unlocked", async () => {
    const now = new Date().toISOString();
    const memory = db.memory.save({ content: "Banks with Example Bank", kind: "fact", key: null, status: "active", agentId: null, origin: "owner", now }).memory;
    const note = db.notes.add({ text: "Loan number 1234", now });
    db.reminders.add({ text: "Call the bank", dueAt: new Date(Date.now() + 3_600_000).toISOString(), now });
    const threadId = await newThread(owner);
    const reply = { id: "m-private", thread_id: threadId, role: "assistant" as const, content: "Your loan is 1234.", emotion: null, model: null, sentences: null, agent_id: "nef", created_at: now };
    db.addMessage({ ...reply, id: "u-private", role: "user", content: "what's my loan number?", agent_id: null });
    db.addMessage(reply);

    const privateRoutes: Array<[string, string, unknown?]> = [
      ["GET", "/api/memories"],
      ["POST", "/api/memories", { content: "x" }],
      ["PATCH", `/api/memories/${memory.id}`, { content: "y" }],
      ["DELETE", `/api/memories/${memory.id}`],
      ["POST", `/api/memories/${memory.id}/accept`],
      ["GET", "/api/reminders"],
      ["POST", "/api/reminders", { text: "x", at: "in 5 minutes" }],
      ["POST", "/api/reminders/1/done"],
      ["GET", "/api/notes"],
      ["GET", `/api/notes/${note.id}`],
      ["PATCH", `/api/notes/${note.id}`, { text: "z" }],
      ["GET", "/api/usage/events"],
      ["GET", "/api/usage/report"],
      ["GET", "/api/usage/export.csv"],
      ["GET", "/api/usage/daily"],
      ["GET", "/api/search?q=loan"],
      ["GET", "/api/connectors/calls"],
      ["GET", `/api/threads/${threadId}`],
      ["POST", "/api/messages/m-private/gloss"],
      ["POST", "/api/messages/m-private/prepare-speech"],
      ["POST", `/api/threads/${threadId}/speak`, { messageId: "m-private" }],
      // Changing a private chat is closed too: rename, delete (one, many, by age) and bring back.
      ["PATCH", `/api/threads/${threadId}`, { title: "Mine now" }],
      ["DELETE", `/api/threads/${threadId}`],
      ["POST", "/api/threads/delete", { ids: [threadId] }],
      ["POST", `/api/threads/${threadId}/restore`],
      ["POST", "/api/threads/restore", { ids: [threadId] }],
    ];
    for (const [method, url, payload] of privateRoutes) {
      const res = await app.inject({ method: method as "GET", url, ...(payload ? { payload: payload as object } : {}) });
      assert.equal(res.statusCode, 423, `${method} ${url}`);
      assert.equal(res.json().error, "locked", `${method} ${url}`);
    }
    // The chat list shows the chat, not its title.
    const listed = (await app.inject({ method: "GET", url: "/api/threads" })).json().threads.find((thread: { id: string }) => thread.id === threadId);
    assert.deepEqual([listed.title, listed.locked], ["Locked chat", true]);

    assert.equal((await app.inject({ method: "GET", url: "/api/memories", headers: as(owner) })).statusCode, 200);
    assert.equal((await app.inject({ method: "GET", url: `/api/threads/${threadId}`, headers: as(owner) })).statusCode, 200);
    assert.equal((await app.inject({ method: "GET", url: "/api/search?q=loan", headers: as(owner) })).statusCode, 200);
    assert.equal((await app.inject({ method: "GET", url: "/api/threads", headers: as(owner) })).json().threads.find((thread: { id: string }) => thread.id === threadId).locked, undefined);
  });

  it("guest mode: a locked typed turn gets nothing private, no tools, and saves nothing", async () => {
    const threadId = await newThread(owner);
    // Earlier in the chat, unlocked: private.
    script.push({ words: "mood calm 0.4\nYour loan number is 1234." });
    await typed(threadId, "remind me what my loan number is", owner);
    seen.length = 0;

    script.push({ words: "mood calm 0.4\nNoted!", calls: [{ id: "c1", name: "save_memory", input: { kind: "fact", content: "The guest likes tea" } }] });
    const res = await typed(threadId, "Hi! Do you remember my bank and my notes? Remember I like tea.");
    assert.equal(res.statusCode, 200);
    const [reply] = seen;
    assert.ok(reply);
    assert.deepEqual(reply.tools, []);
    assert.ok(!/Example Bank|1234|Loan number/.test(reply.trailing), reply.trailing);
    assert.ok(!reply.history.some((line) => /1234/.test(line)), "the chat's earlier private messages are withheld");
    assert.match(reply.trailing, /private things are locked/);
    assert.deepEqual(toolResults, [{ name: "save_memory", status: "refused" }]);
    assert.ok(!db.memory.list({}).some((memory) => /tea/.test(memory.content)));

    const stored = db.listMessages(threadId).slice(-2);
    assert.deepEqual(stored.map((message) => message.is_private), [0, 0]);
  });

  it("a fired reminder reaches a locked stream without its words, live and replayed", async () => {
    await app.listen({ port: 0, host: "127.0.0.1" });
    const port = (app.server.address() as AddressInfo).port;
    const reminder = db.reminders.add({ text: "Take the blue pills", dueAt: new Date(Date.now() - 1000).toISOString(), now: new Date().toISOString() });
    const read = async (cookie?: string) => {
      const controller = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/api/events`, { headers: as(cookie), signal: controller.signal });
      const reader = res.body!.getReader();
      let text = "";
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && !new RegExp(`"id":${reminder.id},`).test(text)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
      controller.abort();
      return sseEvents(text).find((event) => event.event === "reminder" && event.data.id === reminder.id)?.data;
    };
    // Live: both streams are open when it goes off (the scheduler runs every 50 ms here).
    const [locked, open] = await Promise.all([read(), read(owner)]);
    assert.ok(locked && open);
    assert.equal(locked.text, "");
    assert.equal(locked.line, "You have a reminder.");
    assert.equal(locked.locked, true);
    assert.equal(open.text, "Take the blue pills");
    // Replayed to a stream opened later (not yet seen).
    fireDueReminders({ db, now: new Date() });
    const replay = await read();
    assert.equal(replay?.text, "");
    // Said out loud while locked: her voice gets only the generic line, so the speak route doesn't
    // refuse a reminder's message (here the voice server is absent, so it fails further on); any
    // other private reply in that chat stays 423.
    const fired = db.reminders.get(reminder.id)!;
    assert.ok(fired.message_id && fired.thread_id);
    const spoken = await app.inject({ method: "POST", url: `/api/threads/${fired.thread_id}/speak`, payload: { messageId: fired.message_id } });
    assert.notEqual(spoken.statusCode, 423, spoken.body);
    assert.ok(!spoken.body.includes("blue pills"));
  });

  it("unlocks by voice only with this device's fresh phrase and the owner's voice", async () => {
    // A page with no cookie gets one with its phrase: the phrase is that page's alone.
    const asked = await app.inject({ method: "GET", url: "/api/lock/phrase?lang=en" });
    const page = cookieFrom(asked);
    assert.match(page, /^nef_unlock=/);
    const phrase = asked.json();
    assert.equal(phrase.phrase.split(" ").length, 2);
    // Another cookieless caller has no phrase waiting.
    heardText = phrase.phrase;
    assert.equal((await app.inject({ method: "POST", url: "/api/lock/unlock", headers: { "content-type": "audio/wav" }, payload: wav() })).json().reason, "no-phrase");
    const unlock = () => app.inject({ method: "POST", url: "/api/lock/unlock", headers: as(page, { "content-type": "audio/wav" }), payload: wav() });
    const newPhrase = () => app.inject({ method: "GET", url: "/api/lock/phrase?lang=en", headers: as(page) });

    // The phrase, but not the owner's voice.
    heardText = phrase.phrase;
    voiceNow = STRANGER;
    assert.equal((await unlock()).json().reason, "not-owner");
    // Used up: one try per phrase.
    voiceNow = OWNER;
    assert.equal((await unlock()).json().reason, "no-phrase");

    // The owner's voice, the wrong words.
    await newPhrase();
    heardText = "open sesame";
    assert.equal((await unlock()).json().reason, "not-heard");

    // A stale phrase.
    const stale = (await newPhrase()).json();
    heardText = stale.phrase;
    skew += 61_000;
    assert.equal((await unlock()).statusCode, 409);
    skew -= 61_000;

    // Both: unlocked, with a cookie for this browser.
    const fresh = (await newPhrase()).json();
    heardText = `um, ${fresh.phrase}`;
    const ok = await unlock();
    assert.equal(ok.statusCode, 200);
    // The page's own cookie is unlocked now (no new one).
    const cookie = page;
    assert.equal((await app.inject({ method: "GET", url: "/api/memories", headers: as(cookie) })).statusCode, 200);
    // A voice unlock isn't the passcode: it can't turn the lock off.
    assert.equal((await app.inject({ method: "PATCH", url: "/api/lock/settings", headers: as(cookie), payload: { on: false } })).statusCode, 423);
    await app.inject({ method: "POST", url: "/api/lock/lock", headers: as(cookie) });
    assert.equal((await app.inject({ method: "GET", url: "/api/memories", headers: as(cookie) })).statusCode, 423);
  });

  it("the phrase said in a spoken turn unlocks too, and isn't kept as a message", async () => {
    const threadId = await newThread(owner);
    const asked = await app.inject({ method: "GET", url: "/api/lock/phrase?lang=en" });
    const page = cookieFrom(asked);
    heardText = asked.json().phrase;
    const res = await listen(threadId, page);
    const events = sseEvents(res.body);
    const lockEvent = events.find((event) => event.event === "lock");
    assert.equal(lockEvent?.data.voiceUnlock, "unlocked");
    assert.equal(lockEvent?.data.unlocked, true);
    assert.ok(!events.some((event) => event.event === "user"));
    assert.equal(db.listMessages(threadId).length, 0);
    assert.equal((await app.inject({ method: "GET", url: "/api/memories", headers: as(page) })).statusCode, 200);
  });

  it("goes on as unsure when the embedding is late or fails, with no tone line", async () => {
    const threadId = await newThread(owner);
    embedDelay = 1500;
    const slow = sseEvents((await listen(threadId, owner, { "x-nef-device-kind": "mac" })).body);
    assert.equal(slow.find((event) => event.event === "voice")?.data.identity, "unsure");
    assert.ok(slow.some((event) => event.event === "done"));
    assert.ok(!/It's the owner talking|You're talking with/.test(seen.at(-1)!.trailing));
    embedDelay = 0;
    embedFails = true;
    const failed = sseEvents((await listen(threadId, owner)).body);
    assert.equal(failed.find((event) => event.event === "voice")?.data.identity, "unsure");
  });

  it("knows a guest by voice: formal tone, and guest mode even on an unlocked device", async () => {
    const threadId = await newThread(owner);
    voiceNow = MUM;
    const res = sseEvents((await listen(threadId, owner)).body);
    assert.deepEqual(res.find((event) => event.event === "voice")?.data, { identity: "guest", name: "Mom", carried: false, private: false });
    assert.match(seen.at(-1)!.trailing, /You're talking with Mom, not Suraj: polite, a little more formal, kind/);
    assert.deepEqual(seen.at(-1)!.tools, []);
    assert.equal(db.listMessages(threadId)[0]?.from_guest, 1);
  });

  it("the owner's voice on an unlocked device: warm, everything, carried over a short clip, and learned from", async () => {
    const threadId = await newThread(owner);
    const before = (await app.inject({ method: "GET", url: "/api/voice-id" })).json().profiles[0].samples.browser as number;
    const res = sseEvents((await listen(threadId, owner)).body);
    assert.equal(res.find((event) => event.event === "voice")?.data.identity, "owner");
    assert.match(seen.at(-1)!.trailing, /It's the owner talking/);
    assert.ok(seen.at(-1)!.tools.includes("save_memory"));
    // Unlocked with the passcode, and sure: the clip joins their samples for this kind of device.
    assert.equal((await app.inject({ method: "GET", url: "/api/voice-id" })).json().profiles[0].samples.browser, before + 1);

    speech = 1;
    const short = sseEvents((await listen(threadId, owner)).body);
    assert.deepEqual(short.find((event) => event.event === "voice")?.data, { identity: "owner", carried: true, private: true, name: "Suraj" });
    // A stranger ends it at once.
    speech = 3;
    voiceNow = STRANGER;
    const stranger = sseEvents((await listen(threadId, owner)).body);
    assert.equal(stranger.find((event) => event.event === "voice")?.data.identity, "unknown");
    assert.match(seen.at(-1)!.trailing, /someone whose voice you don't know, not Suraj/);
  });

  it("wake-word turns go through the same check", async () => {
    const threadId = await newThread(owner);
    voiceNow = MUM;
    const res = sseEvents((await listen(threadId, owner, { "x-nef-trigger": "wake" })).body);
    assert.equal(res.find((event) => event.event === "voice")?.data.identity, "guest");
  });

  it("with the lock off, a known guest is formal and nothing is saved from their words", async () => {
    await app.inject({ method: "PATCH", url: "/api/lock/settings", headers: as(owner), payload: { on: false, passcode: "2468" } });
    const threadId = await newThread();
    voiceNow = MUM;
    heardText = "remember that I love jazz";
    script.push({ words: "mood calm 0.4\nNoted.\nremember: fact They love jazz" });
    const res = sseEvents((await listen(threadId)).body);
    assert.equal(res.find((event) => event.event === "voice")?.data.private, true);
    const reply = seen.at(-1)!;
    assert.ok(!reply.tools.includes("save_memory"));
    assert.ok(reply.tools.includes("open_view"));
    assert.match(reply.trailing, /aren't Suraj's/);
    assert.ok(!db.memory.list({}).some((memory) => /jazz/.test(memory.content)));
    // An unknown voice with the lock off: formal, but its saves are the owner's (a mis-scored owner keeps them).
    voiceNow = STRANGER;
    const stranger = sseEvents((await listen(threadId)).body);
    assert.equal(stranger.find((event) => event.event === "voice")?.data.identity, "unknown");
    assert.ok(seen.at(-1)!.tools.includes("save_memory"));
    assert.match(seen.at(-1)!.trailing, /someone whose voice you don't know/);
    await app.inject({ method: "PATCH", url: "/api/lock/settings", headers: as(owner), payload: { on: true } });
  });

  it("Touch ID and the passcode reset are the Mac app's alone", async () => {
    assert.equal((await app.inject({ method: "POST", url: "/api/lock/unlock", payload: { biometric: true } })).statusCode, 403);
    const mac = await app.inject({ method: "POST", url: "/api/lock/unlock", headers: { "x-nef-client": "macos" }, payload: { biometric: true } });
    assert.equal(mac.statusCode, 200);
    assert.equal(mac.json().lock.unlocked, true);
    assert.equal(mac.json().stageCookie.name, "nef_unlock");
    const stage = `nef_unlock=${mac.json().stageCookie.value}`;
    assert.equal((await app.inject({ method: "GET", url: "/api/memories", headers: as(stage) })).statusCode, 200);

    assert.equal((await app.inject({ method: "POST", url: "/api/lock/reset-passcode" })).statusCode, 403);
    const reset = await app.inject({ method: "POST", url: "/api/lock/reset-passcode", headers: { "x-nef-client": "macos" } });
    assert.equal(reset.statusCode, 200);
    assert.deepEqual([reset.json().lock.on, reset.json().lock.hasPasscode], [false, false]);
    assert.equal((await app.inject({ method: "GET", url: "/api/memories" })).statusCode, 200);
  });

  it("deletes all voice data", async () => {
    assert.equal((await app.inject({ method: "DELETE", url: "/api/voice-id" })).statusCode, 204);
    assert.deepEqual((await app.inject({ method: "GET", url: "/api/voice-id" })).json().profiles, []);
  });
});
