import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { loadAgents } from "./agents.ts";
import { createAnthropic } from "./anthropic.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { parseReply } from "./sentences.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createVoice } from "./voice.ts";

type Anthropic = ReturnType<typeof createAnthropic>;

/** A model that replays scripted replies and records each system prompt. */
function scripted(replies: string[], systems: string[]): Anthropic {
  return {
    health: async () => ({ ok: true, detail: "scripted" }),
    async streamReply(args) {
      systems.push(`${args.system}\n${args.trailingContext ?? ""}`);
      const raw = replies.shift() ?? "…";
      args.handlers.onText(raw);
      const parsed = parseReply(raw);
      args.handlers.onDone({
        text: raw,
        emotion: parsed.emotion,
        model: "claude-haiku-5-5",
        sentences: parsed.sentences,
        latencyMs: 1,
        ttftMs: 1,
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        thinking: "off",
      });
    },
  };
}

function events(body: string) {
  return body
    .split("\n\n")
    .filter(Boolean)
    .map((chunk) => {
      const name = /event: (\w+)/.exec(chunk)?.[1] ?? "";
      const data = JSON.parse(/data: (.*)/.exec(chunk)?.[1] ?? "{}");
      return { name, data };
    });
}

describe("summon intro", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-intro-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite") };
  const agents = loadAgents(cfg.root);
  const systems: string[] = [];
  let db: Db;
  let app: FastifyInstance;

  beforeAll(async () => {
    db = openDb(cfg);
    app = await createApp({
      cfg,
      db,
      anthropic: scripted(
        [
          "That's a real job. Ellie, yours.\nsummon capella renaming files",
          "Hmph. Fine. Which folder?\nsummon sonora she types faster",
        ],
        systems,
      ),
      voice: createVoice({ ...cfg, kokoroUrl: "http://127.0.0.1:59999" }),
      speechCache: createSpeechCache(),
      agents,
    });
  });

  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("speaks the reply and the intro as live clips, without the summon line", async () => {
    const replies = ["That's a real job. Ellie, yours.\nsummon capella renaming files", "Hmph. Fine. Which folder?"];
    const voiceDir = mkdtempSync(join(tmpdir(), "nef-live-"));
    const liveDb = openDb({ ...cfg, dataDir: voiceDir, dbPath: join(voiceDir, "t.sqlite") });
    const spoken: string[] = [];
    const liveApp = await createApp({
      cfg: { ...cfg, dataDir: voiceDir, notesDir: join(voiceDir, "notes") },
      db: liveDb,
      anthropic: scripted(replies, []),
      voice: {
        health: async () => ({ ok: true, detail: "test" }),
        speakStream: async (
          text: string,
          _voiceId: string,
          _lang: string,
          _speed: number,
          _segments: unknown,
          _design: unknown,
          onStart: (start: { contentType: string; sampleRate: number | null }) => void,
          onChunk: (chunk: Buffer) => void,
        ) => {
          spoken.push(text);
          onStart({ contentType: "audio/pcm", sampleRate: 24000 });
          onChunk(Buffer.from(text));
          return { wallMs: 1, voiceId: "test", chars: text.length };
        },
      } as unknown as ReturnType<typeof createVoice>,
      speechCache: createSpeechCache(),
      agents,
    });
    const threadId = (await liveApp.inject({ method: "POST", url: "/api/threads", payload: {} })).json().thread.id;
    const res = await liveApp.inject({
      method: "POST",
      url: `/api/threads/${threadId}/messages`,
      payload: { content: "rename my screenshots", speak: true },
    });
    const ids = events(res.body).filter((e) => e.name === "agent").map((e) => e.data.speechId as string);
    assert.equal(ids.length, 2);
    const heard: string[] = [];
    for (const id of ids) {
      for (let i = 0; ; i += 1) {
        const clip = await liveApp.inject({ method: "GET", url: `/api/speech/${id}/${i}` });
        if (clip.statusCode === 204) break;
        assert.equal(clip.statusCode, 200);
        heard.push(clip.body);
      }
    }
    assert.equal(heard.join(" "), "That's a real job. Ellie, yours. Hmph. Fine. Which folder?");
    assert.ok(!spoken.some((text) => /summon/.test(text)));
    await liveApp.close();
    liveDb.close();
    rmSync(voiceDir, { recursive: true, force: true });
  });

  it("lets the summoned companion speak once, in the same stream", async () => {
    const created = await app.inject({ method: "POST", url: "/api/threads", payload: {} });
    const threadId = created.json().thread.id as string;
    const res = await app.inject({
      method: "POST",
      url: `/api/threads/${threadId}/messages`,
      payload: { content: "rename my screenshots" },
    });
    const stream = events(res.body);
    const agentsSeen = stream.filter((e) => e.name === "agent").map((e) => e.data.id);
    const done = stream.filter((e) => e.name === "done");
    assert.deepEqual(agentsSeen, ["nef", "capella"]);
    assert.equal(done.length, 2);
    assert.equal(done[0]?.data.agent_id, "nef");
    assert.equal(done[1]?.data.agent_id, "capella");
    assert.equal(done[1]?.data.content, "Hmph. Fine. Which folder?");
    assert.match(systems[1] ?? "", /Nef just brought you on stage \(renaming files\)/);
    assert.doesNotMatch(systems[0] ?? "", /brought you on stage/);
    // The intro's own summon moves the stage but does not chain a third turn.
    assert.equal(systems.length, 2);
    assert.equal(done[1]?.data.activeAgentId, "sonora");
  });
});

describe("owner's choice sticks", () => {
  it("ignores a hand_back in the reply of a companion the owner called by name", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nef-stay-"));
    const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "t.sqlite"), notesDir: join(dir, "notes") };
    const db = openDb(cfg);
    const app = await createApp({
      cfg,
      db,
      anthropic: scripted(["Um, it's おはよう.\nhand_back light chat"], []),
      voice: createVoice({ ...cfg, kokoroUrl: "http://127.0.0.1:59999" }),
      speechCache: createSpeechCache(),
      agents: loadAgents(cfg.root),
    });
    const threadId = (await app.inject({ method: "POST", url: "/api/threads", payload: {} })).json().thread.id;
    const res = await app.inject({
      method: "POST",
      url: `/api/threads/${threadId}/messages`,
      payload: { content: "amy, how do you say good morning in japanese?" },
    });
    const done = events(res.body).find((e) => e.name === "done")!;
    assert.equal(done.data.agent_id, "amethyst");
    assert.equal(done.data.activeAgentId, "amethyst");
    assert.equal(done.data.handoff, null);
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("asking several companions at once", () => {
  it("lets each named companion answer in order, the later one adding to the first", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nef-group-"));
    const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "t.sqlite"), notesDir: join(dir, "notes") };
    const db = openDb(cfg);
    const notes: string[] = [];
    const app = await createApp({
      cfg,
      db,
      anthropic: scripted(["Hmph. Time each stage.", "Um, and write the numbers down?"], notes),
      voice: createVoice({ ...cfg, kokoroUrl: "http://127.0.0.1:59999" }),
      speechCache: createSpeechCache(),
      agents: loadAgents(cfg.root),
    });
    const threadId = (await app.inject({ method: "POST", url: "/api/threads", payload: {} })).json().thread.id;
    const res = await app.inject({
      method: "POST",
      url: `/api/threads/${threadId}/messages`,
      payload: { content: "awww thats so nice of you.... ellie, amy anything to add??" },
    });
    const done = events(res.body).filter((e) => e.name === "done");
    assert.deepEqual(done.map((e) => e.data.agent_id), ["capella", "amethyst"]);
    assert.equal(done.at(-1)?.data.activeAgentId, "amethyst");
    assert.match(notes[0] ?? "", /You answer first/);
    assert.match(notes[1] ?? "", /Ellie just answered/);
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("memory and friendship", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-mem-"));
  const cfg = {
    ...loadConfig(),
    dataDir: dir,
    dbPath: join(dir, "test.sqlite"),
    notesDir: join(dir, "notes"),
  };
  const agents = loadAgents(cfg.root);
  const systems: string[] = [];
  let db: Db;
  let app: FastifyInstance;

  beforeAll(async () => {
    db = openDb(cfg);
    app = await createApp({
      cfg,
      db,
      anthropic: scripted(
        [
          "Oat milk. Got it, I'll remember.\nremember The owner takes oat milk in coffee.",
          "Fine. One oat latte, coming up.",
        ],
        systems,
      ),
      voice: createVoice({ ...cfg, kokoroUrl: "http://127.0.0.1:59999" }),
      speechCache: createSpeechCache(),
      agents,
    });
  });

  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("saves a remembered fact, hides the line, and recalls it next turn", async () => {
    const threadId = (await app.inject({ method: "POST", url: "/api/threads", payload: {} })).json().thread.id;
    await app.inject({ method: "POST", url: `/api/threads/${threadId}/handoff`, payload: { agentId: "capella" } });
    const first = events(
      (await app.inject({ method: "POST", url: `/api/threads/${threadId}/messages`, payload: { content: "remember I take oat milk in my coffee" } })).body,
    );
    const done = first.find((e) => e.name === "done")!;
    assert.equal(done.data.content, "Oat milk. Got it, I'll remember.");
    assert.deepEqual(done.data.remembered, [
      { id: done.data.remembered[0].id, content: "The owner takes oat milk in coffee.", kind: "fact", status: "active" },
    ]);
    assert.ok(!first.some((e) => e.name === "delta" && /remember The/.test(e.data.text)));

    await app.inject({ method: "POST", url: `/api/threads/${threadId}/messages`, payload: { content: "make me a coffee" } });
    assert.match(systems[1] ?? "", /\[memory fact\] The owner takes oat milk in coffee\./);
    assert.match(systems[1] ?? "", /friendship with the owner: guarded/);

    const list = (await app.inject({ method: "GET", url: "/api/memories" })).json().memories;
    assert.equal(list.length, 1);
    const friendship = (await app.inject({ method: "GET", url: "/api/friendship" })).json().capella;
    assert.equal(friendship.points, 2);
    assert.equal(friendship.next, 10);

    assert.equal((await app.inject({ method: "DELETE", url: `/api/memories/${list[0].id}` })).statusCode, 204);
    assert.equal((await app.inject({ method: "DELETE", url: `/api/memories/${list[0].id}` })).statusCode, 404);
    assert.equal((await app.inject({ method: "POST", url: "/api/memories", payload: { content: "" } })).statusCode, 400);
    assert.equal((await app.inject({ method: "POST", url: "/api/friendship/reset" })).json().capella.points, 0);
  });
});

describe("intentional memory", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-intent-"));
  const cfg = {
    ...loadConfig(),
    dataDir: dir,
    dbPath: join(dir, "test.sqlite"),
    notesDir: join(dir, "notes"),
  };
  const agents = loadAgents(cfg.root);
  const systems: string[] = [];
  const replies: string[] = [];
  let db: Db;
  let app: FastifyInstance;
  let threadId = "";

  const say = async (content: string, reply: string) => {
    replies.push(reply);
    const before = systems.length;
    const body = (await app.inject({ method: "POST", url: `/api/threads/${threadId}/messages`, payload: { content } })).body;
    const all = events(body);
    return {
      all,
      done: all.find((e) => e.name === "done")!.data,
      memory: all.find((e) => e.name === "memory")?.data,
      context: systems.slice(before).join("\n"),
      shown: all.filter((e) => e.name === "delta").map((e) => e.data.text).join(""),
    };
  };
  const memories = async (query = "") => (await app.inject({ method: "GET", url: `/api/memories${query}` })).json().memories;

  beforeAll(async () => {
    db = openDb(cfg);
    app = await createApp({
      cfg,
      db,
      anthropic: scripted(replies, systems),
      voice: createVoice({ ...cfg, kokoroUrl: "http://127.0.0.1:59999" }),
      speechCache: createSpeechCache(),
      agents,
    });
    threadId = (await app.inject({ method: "POST", url: "/api/threads", payload: {} })).json().thread.id;
  });

  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("saves the owner's own ask at once, as a keyed preference", async () => {
    const turn = await say(
      "remember I love jazz",
      "Jazz. Noted.\nremember preference key=Music.Like The owner loves jazz.",
    );
    assert.equal(turn.done.remembered[0].status, "active");
    assert.equal(turn.done.remembered[0].kind, "preference");
    const [saved] = await memories("?kind=preference");
    assert.equal(saved.key, "music.likes");
    // Preferences come along even when nothing in the message matches.
    const next = await say("what's for dinner", "Something warm.");
    assert.match(next.context, /\[memory preference\] The owner loves jazz\./);
  });

  it("holds a companion's own idea until the owner says yes out loud", async () => {
    const asked = await say(
      "back from my run, I go every morning at six",
      "Every morning? Show-off. Want me to remember that?\nremember The owner runs every morning at 6.",
    );
    assert.equal(asked.shown.includes("remember The owner"), false);
    assert.equal(asked.done.remembered[0].status, "proposed");
    const proposalId = asked.done.remembered[0].id;
    assert.equal((await memories("?status=proposed"))[0].id, proposalId);

    const yes = await say("Yeah, sure.", "Done. Six it is.");
    assert.deepEqual(yes.memory, { accepted: [{ id: proposalId, content: "The owner runs every morning at 6." }], rejected: [] });
    // Accepted before the reply ran, so it already knows.
    assert.match(yes.context, /\[memory fact\] The owner runs every morning at 6\./);
    assert.ok(yes.all.findIndex((e) => e.name === "memory") > yes.all.findIndex((e) => e.name === "user"));
  });

  it("saves at once when she writes the line only after the owner's yes", async () => {
    const asked = await say("I can't stand cilantro", "Soap in leaf form. Want me to remember that?");
    assert.deepEqual(asked.done.remembered, []);
    const yes = await say("yes please", "Done.\nremember preference key=food.avoid The owner can't stand cilantro.");
    assert.equal(yes.memory, undefined);
    assert.equal(yes.done.remembered[0].status, "active");
    assert.equal(yes.done.remembered[0].kind, "preference");
  });

  it("archives a proposal on a clear no, and ignores yes when nothing is waiting", async () => {
    const asked = await say(
      "I had ramen again",
      "Again? Should I remember you live on ramen?\npropose_remember preference key=food.likes The owner loves ramen.",
    );
    assert.equal(asked.done.remembered[0].status, "proposed");
    const no = await say("No thanks.", "Fine. Forgotten.");
    assert.equal(no.memory.rejected[0].content, "The owner loves ramen.");
    assert.doesNotMatch(no.context, /ramen\./);
    assert.equal((await memories("?status=archived"))[0].content, "The owner loves ramen.");
    const idle = await say("yes", "Yes what?");
    assert.equal(idle.memory, undefined);
  });

  it("keeps a proposal waiting through an unrelated reply, then the panel accepts it", async () => {
    const asked = await say("my sister is called Meera", "Meera. Pretty. Keep that?\npropose_remember fact The owner's sister is Meera.");
    const id = asked.done.remembered[0].id;
    const other = await say("Yes but only if you also tell me a joke", "No jokes.");
    assert.equal(other.memory, undefined);
    assert.doesNotMatch(other.context, /Meera\./);
    const accepted = await app.inject({ method: "POST", url: `/api/memories/${id}/accept` });
    assert.equal(accepted.json().memory.status, "active");
    assert.equal((await app.inject({ method: "POST", url: `/api/memories/${id}/accept` })).statusCode, 409);
    const next = await say("what's Meera up to", "No idea. Ask her.");
    assert.match(next.context, /\[memory fact\] The owner's sister is Meera\./);
  });

  it("saves house work, caps it at two, and closes a task by voice", async () => {
    const work = await say(
      "ok that's the move planned",
      [
        "Planned. Don't touch it till Friday.",
        "remember development Planned the Postgres move.",
        "remember development Chose Friday for the cutover.",
        "remember development Wrote the rollback notes.",
        "remember task Run the Postgres cutover on Friday.",
      ].join("\n"),
    );
    assert.equal(work.done.remembered.length, 2);
    assert.ok(work.done.remembered.every((m: { status: string }) => m.status === "active"));
    const task = (await memories("?kind=task"))[0];
    assert.equal(task, undefined, "the third work line is the task, past the cap");

    const tasked = await say("add the cutover as a task", "Fine.\nremember task Run the Postgres cutover on Friday.");
    const taskId = tasked.done.remembered[0].id;
    const asked = await say("did the cutover happen", "Not yet.");
    assert.match(asked.context, new RegExp(`\\[memory task #${taskId}\\] Run the Postgres cutover on Friday\\.`));
    assert.match(asked.context, /\[memory development\] Chose Friday for the cutover\./);

    const finished = await say("the cutover's done", `Finally.\ndone #${taskId}\ndone ${tasked.done.remembered[0].id + 999}`);
    assert.equal(finished.shown.includes("done"), false);
    assert.deepEqual(finished.done.completed, [{ id: taskId, content: "Run the Postgres cutover on Friday." }]);
    const after = await say("anything open?", "Nope.");
    assert.doesNotMatch(after.context, /\[memory task #\d+\]/);
  });

  it("serves the memory API", async () => {
    const created = await app.inject({ method: "POST", url: "/api/memories", payload: { content: "Wakes to Ellie's voice.", key: "Wake Ellie" } });
    assert.equal(created.statusCode, 201);
    const memory = created.json().memory;
    assert.deepEqual(Object.keys(memory).sort(), ["agent_id", "content", "created_at", "id", "key", "kind", "status", "thread_id", "updated_at"]);
    assert.equal(memory.kind, "preference");
    assert.equal(memory.key, "wake.capella");
    assert.equal(memory.status, "active");
    assert.equal((await app.inject({ method: "POST", url: "/api/memories", payload: { content: "x", kind: "fact", key: "a" } })).statusCode, 400);
    assert.equal((await app.inject({ method: "POST", url: "/api/memories", payload: { content: "x", kind: "mood" } })).statusCode, 400);
    const task = (await app.inject({ method: "POST", url: "/api/memories", payload: { content: "Book the dentist.", kind: "task" } })).json().memory;
    assert.equal(task.key, null);

    const patched = await app.inject({ method: "PATCH", url: `/api/memories/${task.id}`, payload: { content: "Book the dentist for March." } });
    assert.equal(patched.json().memory.content, "Book the dentist for March.");
    assert.ok(patched.json().memory.updated_at >= task.updated_at);
    const done = await app.inject({ method: "PATCH", url: `/api/memories/${task.id}`, payload: { status: "completed" } });
    assert.equal(done.json().memory.status, "completed");
    assert.ok((await memories("?status=completed")).some((m: { id: number }) => m.id === task.id));
    assert.equal((await app.inject({ method: "PATCH", url: `/api/memories/${task.id}`, payload: {} })).statusCode, 400);
    assert.equal((await app.inject({ method: "PATCH", url: `/api/memories/${task.id}`, payload: { status: "proposed" } })).statusCode, 400);
    assert.equal((await app.inject({ method: "PATCH", url: `/api/memories/${task.id}`, payload: { key: "x" } })).statusCode, 400);
    assert.equal((await app.inject({ method: "PATCH", url: `/api/memories/${memory.id}`, payload: { key: "music.likes" } })).statusCode, 400);
    assert.equal((await app.inject({ method: "PATCH", url: "/api/memories/99999", payload: { content: "x" } })).statusCode, 404);
    assert.equal((await app.inject({ method: "POST", url: "/api/memories/99999/accept" })).statusCode, 404);
    assert.equal((await app.inject({ method: "POST", url: `/api/memories/${task.id}/reject` })).statusCode, 409);
    assert.equal((await app.inject({ method: "GET", url: "/api/memories?status=nope" })).statusCode, 400);
    assert.ok((await memories("?kind=&status=")).length > 0);
    assert.ok((await memories()).every((m: { status: string }) => m.status !== "archived"));

    const proposal = db.memory.add({ content: "Hates mornings.", status: "proposed", now: new Date().toISOString() });
    const rejected = await app.inject({ method: "POST", url: `/api/memories/${proposal.id}/reject` });
    assert.equal(rejected.json().memory.status, "archived");
    assert.equal((await app.inject({ method: "DELETE", url: `/api/memories/${proposal.id}` })).statusCode, 204);
    assert.equal((await app.inject({ method: "DELETE", url: "/api/memories/abc" })).statusCode, 404);
  });
});
