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

describe("one model through the real turn path (Anthropic client stubbed): tough tasks never leave Haiku", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-one-model-"));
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
  };
  const agents = loadAgents(cfg.root);
  let db: Db;
  let runTurn: ReturnType<typeof createTurnRunner>;
  /** Every request sent in this block, for the closing check. */
  const all: Array<Record<string, any>> = [];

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
    all.push(...sent);
    sent.length = 0;
    script.length = 0;
  });

  const say = async (threadId: string, content: string) => {
    const thread = db.getThread(threadId)!;
    await runTurn({ thread, content, source: "voice", speak: false, emit: () => {} });
    return sent.at(-1)!;
  };
  const lastLogged = (threadId: string) => {
    const event = db.listUsageEvents({ kind: "llm", limit: 50 }).find((e) => e.thread_id === threadId)!;
    return { model: event.model, analysis: JSON.parse(event.meta ?? "{}").analysis };
  };
  /** The hub lines sent after the conversation this turn. */
  const trailing = (request: Record<string, any>) => JSON.stringify(request.messages.at(-1));
  /** The hub's cache markers: the system prompt and the last stable message. */
  const assertCached = (request: Record<string, any>) => {
    assert.deepEqual(request.system[0].cache_control, { type: "ephemeral" });
    const marked = request.messages.filter(
      (m: any) => Array.isArray(m.content) && m.content.some((block: any) => block.cache_control),
    );
    assert.equal(marked.length, 1);
  };

  it("Amy chats on Haiku without thinking and plans a migration on Haiku with full thinking, cache markers on both", async () => {
    const thread = db.createThread("amy-1", "New chat", new Date().toISOString(), "amethyst");

    const chat = await say(thread.id, "Hi. No work right now, I just wanted to talk to you for a bit.");
    assert.equal(chat.model, "claude-haiku-5-5");
    assert.deepEqual(chat.thinking, { type: "disabled" });
    assertCached(chat);
    assert.equal(lastLogged(thread.id).analysis.think, undefined);

    const plan = await say(thread.id, "I need to move our user database from SQLite to Postgres without losing anything. Where do we start?");
    assert.equal(plan.model, "claude-haiku-5-5");
    assert.equal(plan.thinking, undefined, "real work thinks adaptively (no thinking field)");
    assert.equal(plan.output_config, undefined, "at the model's default effort");
    assertCached(plan);
    const logged = lastLogged(thread.id);
    assert.equal(logged.model, "claude-haiku-5-5");
    assert.equal(logged.analysis.think, "full");
    assert.match(logged.analysis.reason, /data/);

    const followUp = await say(thread.id, "ok and option 2?");
    assert.equal(followUp.model, "claude-haiku-5-5");

    const compliment = await say(thread.id, "You're brilliant, you know.");
    assert.equal(compliment.model, "claude-haiku-5-5");
    assert.deepEqual(compliment.output_config, { effort: "low" });
  });

  const tough = [
    "Use your best model for this: plan our Postgres migration step by step, with a rollback plan.",
    "switch to sonnet for this and refactor our payment API, carefully",
    "use opus and debug this:\n```\nTypeError: Cannot read properties of undefined (reading 'id')\n    at handler (/app/api/users.ts:42:17)\n```",
    "Think it through: compare Stripe and Paddle for our pricing, taxes and invoices, pros and cons.",
    "Our production database keeps timing out after the deploy and I can't roll back. What do we do?",
  ];
  for (const message of tough) {
    it(`Amy answers on Haiku: ${message.split("\n")[0].slice(0, 60)}`, async () => {
      const thread = db.createThread(`amy-t-${tough.indexOf(message)}`, "New chat", new Date().toISOString(), "amethyst");
      const request = await say(thread.id, message);
      assert.equal(request.model, "claude-haiku-5-5");
      assert.equal(lastLogged(thread.id).model, "claude-haiku-5-5");
      assert.equal(lastLogged(thread.id).analysis.think, "full");
    });
  }

  it("a best-model ask is said plainly: one model, by name, then the answer", async () => {
    const thread = db.createThread("amy-best", "New chat", new Date().toISOString(), "amethyst");
    const request = await say(thread.id, "Use your best model for this one, please.");
    assert.equal(request.model, "claude-haiku-5-5");
    assert.match(trailing(request), /asked for your best or a bigger model/);
    assert.match(trailing(request), /Claude Haiku 5\.5/);
    assert.equal(lastLogged(thread.id).analysis.modelAsk, "best");
  });

  for (const agent of ["nef", "yuri", "capella", "sunny"]) {
    it(`${agent} stays on Haiku for real work and a best-model ask, and says so plainly`, async () => {
      const thread = db.createThread(`${agent}-1`, "New chat", new Date().toISOString(), agent);
      const work = await say(thread.id, "Plan the migration of our billing tables to the new schema, carefully.");
      assert.equal(work.model, "claude-haiku-5-5");
      const ask = await say(thread.id, "Switch to Sonnet and do it properly.");
      assert.equal(ask.model, "claude-haiku-5-5");
      assert.match(trailing(ask), /one model, Claude Haiku 5\.5/);
    });
  }

  it("a job another companion hands Amy runs on Haiku too", async () => {
    script.push("mood neutral 0.3\nThat's Amy's kind of job.\nsummon amethyst plan the Postgres migration and the rollback", "mood neutral 0.3\nOkay. Let's start with a backup.");
    const thread = db.createThread("nef-amy", "New chat", new Date().toISOString(), "nef");
    await runTurn({ thread, content: "we need to move our database to postgres", source: "typed", speak: false, emit: () => {} });
    assert.equal(sent.length, 2, "Nef, then Amethyst");
    for (const request of sent) assert.equal(request.model, "claude-haiku-5-5");
    assert.equal(lastLogged(thread.id).analysis.think, "full");
  });

  it("logs every billed request: a mood-only try's tokens join the retry's, with characters in and out", async () => {
    script.push("mood neutral 0.3\n", "mood neutral 0.3\nThere we go.");
    const thread = db.createThread("amy-retry", "New chat", new Date().toISOString(), "amethyst");
    await say(thread.id, "hey you");
    assert.equal(sent.length, 2, "the empty reply got one retry");
    const event = db.listUsageEvents({ kind: "llm", limit: 50 }).find((e) => e.thread_id === thread.id)!;
    assert.deepEqual([event.input_tokens, event.output_tokens, event.cache_read_tokens, event.cache_write_tokens], [20, 16, 0, 0]);
    assert.equal(event.chars_in, "hey you".length);
    assert.equal(event.chars, "There we go.".length);
    assert.equal(JSON.parse(event.meta!).rounds, 2);
  });

  it("a reply that is only a mood line twice still logs both billed tries", async () => {
    script.push("mood neutral 0.3\n", "mood happy 0.6\n");
    const thread = db.createThread("amy-mood-twice", "New chat", new Date().toISOString(), "amethyst");
    await say(thread.id, "hi");
    const event = db.listUsageEvents({ kind: "error", limit: 50 }).find((e) => e.thread_id === thread.id)!;
    assert.equal(event.detail, "reply had only a mood line, twice");
    assert.ok((event.input_tokens ?? 0) > 0, "both tries' input is on the error");
    assert.equal(JSON.parse(event.meta!).rounds, 2);
    assert.equal(event.chars_in, 2);
  });

  it("no request in this block named Sonnet or Opus, and no logged reply ran on one", () => {
    all.push(...sent);
    assert.ok(all.length >= 20, `${all.length} requests`);
    for (const request of all) assert.doesNotMatch(request.model, /sonnet|opus/);
    const replies = db.listUsageEvents({ kind: "llm", limit: 500 });
    assert.ok(replies.length >= 15);
    for (const event of replies) assert.equal(event.model, "claude-haiku-5-5");
  });
});

describe("Sonnet, if someone sets it as the chat model, never gets thinking disabled", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-model-tier-sonnet-"));
  const real = loadConfig();
  const cfg = {
    ...real,
    dataDir: dir,
    dbPath: join(dir, "test.sqlite"),
    notesDir: join(dir, "notes"),
    anthropicApiKey: "test-key",
    anthropicBaseUrl: "https://api.anthropic.com",
    // Someone types Sonnet 5.5 in as their chat model.
    modelFast: "claude-sonnet-5-5",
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
