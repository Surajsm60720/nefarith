import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, it, vi } from "vitest";

/** Every request the hub sends to the (stubbed) Anthropic client. */
const sent = vi.hoisted(() => [] as Array<Record<string, any>>);
/** Replies to give, in order; the default once they run out. */
const script = vi.hoisted(() => [] as string[]);

vi.mock("@anthropic-ai/sdk", () => {
  class FakeAnthropic {
    messages = {
      stream(params: Record<string, any>) {
        sent.push(params);
        const listeners: Array<(delta: string) => void> = [];
        const text = script.shift() ?? "neutral 0.3\nMm, okay. Let's see.";
        return {
          on(event: string, listener: (delta: string) => void) {
            if (event === "text") listeners.push(listener);
            return this;
          },
          async finalMessage() {
            for (const listener of listeners) listener(text);
            return {
              model: params.model,
              content: [{ type: "text", text }],
              stop_reason: "end_turn",
              usage: { input_tokens: 10, output_tokens: 8, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
            };
          },
        };
      },
    };
    models = { list: async () => ({ data: [] }) };
  }
  return { default: FakeAnthropic };
});

const { loadAgents } = await import("./agents.ts");
const { createAnthropic } = await import("./anthropic.ts");
const { loadConfig } = await import("./config.ts");
const { openDb } = await import("./db.ts");
const { createLiveSpeech } = await import("./live-speech.ts");
const { createTurnRunner } = await import("./run-turn.ts");
const { createSpeechCache } = await import("./speech-cache.ts");
const { createSpeechJobs } = await import("./speech-job.ts");
const { createUsageLog } = await import("./usage.ts");
const { createVoice } = await import("./voice.ts");
type Db = ReturnType<typeof openDb>;

describe("model tier through the real turn path (Anthropic client stubbed)", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-model-tier-"));
  const real = loadConfig();
  const cfg = {
    ...real,
    dataDir: dir,
    dbPath: join(dir, "test.sqlite"),
    notesDir: join(dir, "notes"),
    anthropicApiKey: "test-key",
    // A direct API address: the hub adds its own cache markers.
    anthropicBaseUrl: "https://api.anthropic.com",
    modelFast: "claude-haiku-5-5",
    modelDeep: "claude-sonnet-5-5",
  };
  const agents = loadAgents(cfg.root);
  let db: Db;
  let runTurn: ReturnType<typeof createTurnRunner>;

  beforeAll(() => {
    db = openDb(cfg);
    runTurn = createTurnRunner({
      cfg,
      db,
      anthropic: createAnthropic(cfg),
      agents,
      liveSpeech: createLiveSpeech(),
      speech: createSpeechJobs({ cfg, voice: createVoice({ ...cfg, kokoroUrl: "http://127.0.0.1:59999" }), speechCache: createSpeechCache() }),
      logUsage: createUsageLog(db),
      log: { warn: () => {} },
    });
  });
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    sent.length = 0;
  });

  const say = async (threadId: string, content: string) => {
    const thread = db.getThread(threadId)!;
    await runTurn({ thread, content, source: "voice", speak: false, emit: () => {} });
    return sent.at(-1)!;
  };
  const lastTier = (threadId: string) => {
    const event = db.listUsageEvents({ kind: "llm", limit: 50 }).find((e) => e.thread_id === threadId)!;
    return { model: event.model, tier: JSON.parse(event.meta ?? "{}").tier };
  };
  /** The hub's cache markers: the system prompt and the last stable message. */
  const assertCached = (request: Record<string, any>) => {
    assert.deepEqual(request.system[0].cache_control, { type: "ephemeral" });
    const marked = request.messages.filter(
      (m: any) => Array.isArray(m.content) && m.content.some((block: any) => block.cache_control),
    );
    assert.equal(marked.length, 1);
  };

  it("Amy chats on Haiku and plans a migration on Sonnet, with cache markers on both", async () => {
    const thread = db.createThread("amy-1", "New chat", new Date().toISOString(), "amethyst");

    const chat = await say(thread.id, "Hi. No work right now, I just wanted to talk to you for a bit.");
    assert.equal(chat.model, "claude-haiku-5-5");
    assert.deepEqual(chat.thinking, { type: "disabled" });
    assertCached(chat);
    assert.equal(lastTier(thread.id).tier.tier, "fast");

    const plan = await say(thread.id, "I need to move our user database from SQLite to Postgres without losing anything. Where do we start?");
    assert.equal(plan.model, "claude-sonnet-5-5");
    assert.equal(plan.thinking, undefined, "deep replies think adaptively (no thinking field)");
    assertCached(plan);
    const logged = lastTier(thread.id);
    assert.equal(logged.model, "claude-sonnet-5-5");
    assert.equal(logged.tier.tier, "deep");
    assert.match(logged.tier.reason, /data/);

    const followUp = await say(thread.id, "ok and option 2?");
    assert.equal(followUp.model, "claude-sonnet-5-5");
    assert.match(lastTier(thread.id).tier.reason, /follow-up/);

    const thanks = await say(thread.id, "thanks, that's really lovely of you");
    assert.equal(thanks.model, "claude-haiku-5-5");
    assert.deepEqual(thanks.thinking, { type: "disabled" });

    const compliment = await say(thread.id, "You're brilliant, you know.");
    assert.equal(compliment.model, "claude-haiku-5-5");
    assert.equal(compliment.thinking, undefined);
    assert.deepEqual(compliment.output_config, { effort: "low" });
  });

  it("other companions keep their fixed tier: Nef stays fast even on a migration", async () => {
    const thread = db.createThread("nef-1", "New chat", new Date().toISOString(), "nef");
    const request = await say(thread.id, "Plan the migration of our billing tables to the new schema, carefully.");
    assert.equal(request.model, "claude-haiku-5-5");
    // Only auto-tier companions log the analyzer's call.
    assert.equal(lastTier(thread.id).tier, null);
  });

  it("a long session runs everyone deep", async () => {
    const now = new Date().toISOString();
    db.createThread("nef-2", "New chat", now, "nef");
    db.setLongSession("nef-2", true, now);
    assert.equal((await say("nef-2", "hey")).model, "claude-sonnet-5-5");
    db.createThread("amy-2", "New chat", now, "amethyst");
    db.setLongSession("amy-2", true, now);
    assert.equal((await say("amy-2", "hey")).model, "claude-sonnet-5-5");
  });

  it("the owner can ask Amy for the cheaper model on real work", async () => {
    const thread = db.createThread("amy-3", "New chat", new Date().toISOString(), "amethyst");
    const request = await say(thread.id, "Use the cheaper model, but compare Stripe and Paddle for me.");
    assert.equal(request.model, "claude-haiku-5-5");
  });
});

describe("Sonnet never gets thinking disabled, whatever the tiers are set to", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-model-tier-sonnet-"));
  const real = loadConfig();
  const cfg = {
    ...real,
    dataDir: dir,
    dbPath: join(dir, "test.sqlite"),
    notesDir: join(dir, "notes"),
    anthropicApiKey: "test-key",
    anthropicBaseUrl: "https://api.anthropic.com",
    // Someone points the fast tier at Sonnet 5.5.
    modelFast: "claude-sonnet-5-5",
    modelDeep: "claude-sonnet-5-5",
  };
  const agents = loadAgents(cfg.root);
  let db: Db;
  let runTurn: ReturnType<typeof createTurnRunner>;
  beforeAll(() => {
    db = openDb(cfg);
    runTurn = createTurnRunner({
      cfg,
      db,
      anthropic: createAnthropic(cfg),
      agents,
      liveSpeech: createLiveSpeech(),
      speech: createSpeechJobs({ cfg, voice: createVoice({ ...cfg, kokoroUrl: "http://127.0.0.1:59999" }), speechCache: createSpeechCache() }),
      logUsage: createUsageLog(db),
      log: { warn: () => {} },
    });
  });
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    sent.length = 0;
    script.length = 0;
  });
  const noDisabled = () => {
    assert.ok(sent.length > 0);
    for (const request of sent) {
      assert.equal(request.model, "claude-sonnet-5-5");
      assert.notEqual(request.thinking?.type, "disabled", JSON.stringify(request.thinking));
    }
  };

  it("on a plain chat reply (thinking off becomes between_tools)", async () => {
    const thread = db.createThread("s-1", "New chat", new Date().toISOString(), "nef");
    await runTurn({ thread, content: "hey", source: "typed", speak: false, emit: () => {} });
    noDisabled();
    assert.deepEqual(sent[0].thinking, { type: "between_tools" });
  });

  it("on the retry after a reply that was only a mood line", async () => {
    script.push("mood neutral 0.3\n", "mood neutral 0.3\nThere we go.");
    const thread = db.createThread("s-2", "New chat", new Date().toISOString(), "nef");
    await runTurn({ thread, content: "hey", source: "typed", speak: false, emit: () => {} });
    assert.equal(sent.length, 2, "the empty reply got one retry");
    noDisabled();
  });

  it("on a summon: the companion called on answers without disabled thinking too", async () => {
    script.push("mood neutral 0.3\nThat one's Ellie's.\nsummon capella sort the downloads folder", "mood neutral 0.3\nFine. Give it here.");
    const thread = db.createThread("s-3", "New chat", new Date().toISOString(), "nef");
    await runTurn({ thread, content: "can you sort my downloads folder", source: "typed", speak: false, emit: () => {} });
    assert.equal(sent.length, 2, "Nef, then Capella");
    noDisabled();
  });
});
