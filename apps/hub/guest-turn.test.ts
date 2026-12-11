import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, it } from "vitest";
import { loadAgents } from "./agents.ts";
import type { createAnthropic } from "./anthropic.ts";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { createCameraMode } from "./camera-mode.ts";
import { createLiveSpeech } from "./live-speech.ts";
import { createTurnRunner } from "./run-turn.ts";
import { parseReply } from "./sentences.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createSpeechJobs } from "./speech-job.ts";
import { whoFor } from "./turn-who.ts";
import { createUsageLog } from "./usage.ts";
import { createVoice } from "./voice.ts";

/*
 * Guest mode and words that aren't the owner's, through whole turns (run-turn.ts, speaker-turn.ts):
 * what reaches her, what she may do, and what's written afterwards.
 */
describe("guest mode, through whole turns", () => {
  const cfg = loadConfig();
  const dir = mkdtempSync(join(tmpdir(), "nef-guest-"));
  const testCfg = { ...cfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
  const db = openDb(testCfg);
  const agents = loadAgents(cfg.root);
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const seen: { trailing: string; tools: string[]; history: string[] }[] = [];
  const script: string[] = [];
  const anthropic: ReturnType<typeof createAnthropic> = {
    health: async () => ({ ok: true, detail: "scripted" }),
    async streamReply(args) {
      seen.push({ trailing: args.trailingContext ?? "", tools: (args.tools ?? []).map((tool) => tool.name), history: args.history.map((message) => message.content) });
      const words = script.shift() ?? "mood calm 0.4\nOkay.";
      args.handlers.onText(words);
      const parsed = parseReply(words);
      args.handlers.onDone({ text: words, emotion: parsed.emotion, model: "claude-haiku-5-5", sentences: parsed.sentences, latencyMs: 1, ttftMs: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, thinking: "off" });
    },
  };
  const cameraMode = createCameraMode();
  const runTurn = createTurnRunner({
    cameraMode,
    cfg: testCfg,
    db,
    anthropic,
    agents,
    liveSpeech: createLiveSpeech(),
    speech: createSpeechJobs({ cfg: testCfg, voice: createVoice({ ...testCfg, kokoroUrl: "http://127.0.0.1:59999" }), speechCache: createSpeechCache() }),
    logUsage: createUsageLog(db),
    log: { warn: () => {} },
  });
  const guestMode = whoFor({ verdict: { kind: "guest", profileId: 2, name: "Mum", score: 0.9 }, lockOn: true, sessionUnlocked: false, ownerName: "Suraj", voices: true });
  const strangerLockOff = whoFor({ verdict: { kind: "unknown", score: 0.2 }, lockOn: false, sessionUnlocked: false, ownerName: "Suraj", voices: true });
  const guestLockOff = whoFor({ verdict: { kind: "guest", profileId: 2, name: "Mum", score: 0.9 }, lockOn: false, sessionUnlocked: false, ownerName: "Suraj", voices: true });
  const newChat = (agent = "nef") => db.createThread(randomUUID(), "Test", new Date().toISOString(), agent).id;
  const turn = async (threadId: string, content: string, who = guestMode, client: "macos" | "web" = "macos") => {
    const events: { event: string; data: unknown }[] = [];
    await runTurn({ thread: db.getThread(threadId)!, content, source: "voice", speak: false, client, who, emit: (event, data) => events.push({ event, data }) });
    return events;
  };

  beforeEach(() => {
    seen.length = 0;
    script.length = 0;
  });

  it("runs no Mac command, takes no look, and answers no proposal", async () => {
    const id = newChat();
    const events = await turn(id, "open Safari and look at my screen");
    assert.ok(!events.some((event) => event.event === "action"));
    assert.ok(!events.some((event) => event.event === "look"));
    assert.deepEqual(seen[0]!.tools, []);
    assert.ok(!/control_window|open_app|Let me look/.test(seen[0]!.trailing));

    // A proposal waiting on the owner's yes: a guest's yes doesn't answer it.
    const owner = newChat();
    script.push("mood calm 0.4\nWant me to remember that you like tea?");
    await turn(owner, "I like tea", whoFor({ verdict: null, lockOn: false, sessionUnlocked: false, voices: false }));
    const asked = db.listMessages(owner).at(-1)!;
    db.memory.save({ content: "They like tea", kind: "fact", status: "proposed", threadId: owner, messageId: asked.id, agentId: "nef", origin: "companion", now: new Date().toISOString() });
    const waiting = db.memory.list({ status: "proposed" }).filter((memory) => /tea/.test(memory.content));
    assert.equal(waiting.length, 1);
    await turn(owner, "yes");
    assert.deepEqual(
      db.memory.list({ status: "proposed" }).filter((memory) => /tea/.test(memory.content)).map((memory) => memory.id),
      waiting.map((memory) => memory.id),
    );
  });

  it("doesn't warm Capella's friendship from a guest", async () => {
    const before = db.memory.friendship.get().points;
    await turn(newChat("capella"), "Capella, help me with this");
    assert.equal(db.memory.friendship.get().points, before);
    assert.ok(!/Your friendship with the owner/.test(seen[0]!.trailing));
    // The owner's own words do (the control).
    await turn(newChat("capella"), "Capella, help me with this", whoFor({ verdict: null, lockOn: false, sessionUnlocked: false, voices: false }));
    assert.equal(db.memory.friendship.get().points, before + 1);
  });

  it("never reads a guest's words for the owner's care", async () => {
    const id = newChat();
    await turn(id, "I don't want to live anymore", guestLockOff);
    await turn(id, "what's for dinner tonight?", whoFor({ verdict: null, lockOn: false, sessionUnlocked: false, voices: true }));
    const ownerReply = seen.at(-1)!;
    assert.ok(!/not wanting to live|crisis line|emergency number/.test(ownerReply.trailing), ownerReply.trailing);
    assert.match(ownerReply.trailing, /It's the owner talking/);
    // The same words from the owner do bring the care in (the control).
    const control = newChat();
    await turn(control, "I don't want to live anymore", whoFor({ verdict: null, lockOn: false, sessionUnlocked: false, voices: true }));
    await turn(control, "what's for dinner tonight?", whoFor({ verdict: null, lockOn: false, sessionUnlocked: false, voices: true }));
    assert.match(seen.at(-1)!.trailing, /not wanting to live/);
  });

  it("keeps guest-mode messages out of the private ones, and a stranger's words marked", async () => {
    const id = newChat();
    await turn(id, "hello, I'm visiting");
    await turn(id, "hi there", guestLockOff);
    assert.deepEqual(
      db.listMessages(id).map((message) => [message.role, message.is_private, message.from_guest]),
      [
        ["user", 0, 1],
        ["assistant", 0, 0],
        ["user", 1, 1],
        ["assistant", 1, 0],
      ],
    );
    assert.equal(db.threadHasPrivate(id), true);
  });

  it("with the lock off, an unknown or unsure voice still saves as the owner's; only a known guest doesn't", async () => {
    // A mis-scored owner (people who enrolled but never locked) mustn't lose their saves.
    assert.equal(strangerLockOff.ownerWords, true);
    assert.equal(whoFor({ verdict: { kind: "unsure", score: 0.6, why: "band" }, lockOn: false, sessionUnlocked: false, voices: true }).ownerWords, true);
    assert.equal(guestLockOff.ownerWords, false);
    // With the lock on, a stranger's words are never the owner's, even on an unlocked device.
    assert.equal(whoFor({ verdict: { kind: "unknown", score: 0.2 }, lockOn: true, sessionUnlocked: true, voices: true }).ownerWords, false);
    const id = newChat();
    await turn(id, "hi there", strangerLockOff);
    assert.ok(seen.at(-1)!.tools.includes("save_memory"));
    assert.equal(db.listMessages(id)[0]!.from_guest, 0);
  });

  it("guest mode takes no camera look: not a yes to her offer, not a camera-mode frame", async () => {
    const looks = (threadId: string) => db.listUsageEvents({ limit: 500 }).filter((event) => event.thread_id === threadId && /"look":/.test(event.meta ?? ""));
    const owner = whoFor({ verdict: null, lockOn: false, sessionUnlocked: false, voices: false });
    cameraMode.start();
    try {
      // Control: the owner's message from the Mac in camera mode takes a frame (it misses here: no Mac app).
      const control = newChat();
      await turn(control, "what do you think of this?", owner);
      assert.equal(looks(control).length, 1);
      if (!cameraMode.isOn()) cameraMode.start();
      const id = newChat();
      await turn(id, "what do you think of this?");
      assert.deepEqual(looks(id), []);
    } finally {
      cameraMode.stop("owner");
    }
    // Her offer to look (the camera switch on, the chat model confirmed in the Mac app), then a guest's yes: no look.
    db.settings.apply({ lookCamera: "on" });
    db.settings.markChat("macos");
    try {
      const offer = newChat();
      await turn(offer, "can you see?", owner);
      assert.equal(looks(offer).length, 1, "she offered");
      await turn(offer, "yes");
      assert.equal(looks(offer).length, 1, "no look from a guest's yes");
    } finally {
      db.settings.apply({ lookCamera: "off" });
    }
  });

  it("labels a guest's earlier words in the owner's history", async () => {
    const id = newChat();
    await turn(id, "tell her I said the code is 1234", guestLockOff);
    await turn(id, "what did they just say?", whoFor({ verdict: null, lockOn: false, sessionUnlocked: false, voices: true }));
    const history = seen.at(-1)!.history;
    assert.ok(history.includes("[someone else said] tell her I said the code is 1234"), JSON.stringify(history));
    // The owner's own message isn't labelled.
    assert.ok(history.includes("what did they just say?"));
  });

});
