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
          _lang: string,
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
        if (clip.statusCode === 204) {
          // The end of her speech, said outright, with how many clips the reply had.
          assert.equal(clip.headers["x-nef-speech-end"], "1");
          assert.equal(Number(clip.headers["x-nef-clip-count"]), i);
          break;
        }
        assert.equal(clip.statusCode, 200);
        assert.equal(clip.headers["x-nef-clip-index"], String(i));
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
    assert.match(systems[1] ?? "", /\[memory fact #\d+\] The owner takes oat milk in coffee\./);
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
      // Many turns in one test: past the hub's per-minute ceiling (turn-limit.ts).
      turnLimits: { perMinute: 1000 },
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
    // A preference comes along when the message bears on it, not into every turn (reply-shape.ts relevantMemories).
    const next = await say("put some music on", "Something warm.");
    assert.match(next.context, /\[memory preference #\d+\] The owner loves jazz\./);
    const dinner = await say("what's for dinner", "Something warm.");
    assert.doesNotMatch(dinner.context, /The owner loves jazz/);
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
    assert.match(yes.context, /\[memory fact #\d+\] The owner runs every morning at 6\./);
    assert.ok(yes.all.findIndex((e) => e.name === "memory") > yes.all.findIndex((e) => e.name === "user"));
  });

  it("never lets a yes to something else make a new line active or replace a key", async () => {
    const offered = await say("put something on", "Want me to put on lo-fi?");
    assert.deepEqual(offered.done.remembered, []);
    const sure = await say("sure", "On it.\nremember preference key=music.likes The owner likes lo-fi.");
    assert.equal(sure.memory, undefined);
    assert.equal(sure.done.remembered[0].status, "proposed");
    const [jazz] = (await memories("?kind=preference&status=active")).filter((m: { key: string }) => m.key === "music.likes");
    assert.equal(jazz.content, "The owner loves jazz.");
    // She asked whether to keep it but wrote no line: a yes saves nothing.
    await say("I can't stand cilantro", "Soap in leaf form. Want me to remember that?");
    const yes = await say("yes please", "Done.\nremember preference key=food.avoid The owner can't stand cilantro.");
    assert.equal(yes.memory, undefined);
    assert.equal(yes.done.remembered[0].status, "proposed");
    await app.inject({ method: "POST", url: `/api/memories/${yes.done.remembered[0].id}/reject` });
    await app.inject({ method: "POST", url: `/api/memories/${sure.done.remembered[0].id}/reject` });
  });

  it("accepts only what the last reply asked about out loud", async () => {
    const silent = await say("I've got a cat now", "A cat. Good.\npropose_remember fact The owner has a cat.");
    assert.equal(silent.done.remembered[0].status, "proposed");
    const yes = await say("yes", "Yes what?");
    assert.equal(yes.memory, undefined);
    assert.equal((await memories("?status=proposed")).some((m: { id: number }) => m.id === silent.done.remembered[0].id), true);

    const asked = await say("I've stopped eating meat", "Since when? Want me to remember that?\npropose_remember fact The owner is vegetarian.");
    await say("since march", "Huh. Okay.");
    const late = await say("yeah", "Yeah what?");
    assert.equal(late.memory, undefined, "the question was two replies ago");
    assert.equal((await memories("?status=proposed")).some((m: { id: number }) => m.id === asked.done.remembered[0].id), true);
  });

  it("hides a directive behind a leaked control tag, and leaves a spoken 'remember to…' alone", async () => {
    const leaked = await say("I've got two dogs", "Two? Want me to remember that?\npropose_remember fact The owner has two dogs.\n<reasoning_effort>0</reasoning_effort>");
    assert.equal(leaked.done.content, "Two? Want me to remember that?");
    assert.equal(leaked.shown.includes("reasoning_effort"), false);
    assert.equal(leaked.done.remembered[0].status, "proposed");
    const water = await say("night", "Night. Remember to drink water!");
    assert.equal(water.done.content, "Night. Remember to drink water!");
    assert.deepEqual(water.done.remembered, []);
    const line = await say("bye", "Bye.\nremember to stretch");
    assert.match(line.done.content, /remember to stretch/);
    assert.deepEqual(line.done.remembered, []);
  });

  it("doesn't revive what the owner turned down when they say not to remember", async () => {
    // Turned down earlier (the lo-fi proposal); a companion line can't bring it back.
    const turned = await say("don't remember that", "Fine.\nremember preference key=music.likes The owner likes lo-fi.");
    assert.deepEqual(turned.done.remembered, []);
    assert.equal((await memories("?status=archived")).some((m: { content: string }) => m.content === "The owner likes lo-fi."), true);
    assert.equal((await memories("?kind=preference&status=active")).find((m: { key: string }) => m.key === "music.likes").content, "The owner loves jazz.");
    const question = await say("do you remember when we went to Kyoto?", "Barely.\nremember The owner went to Kyoto.");
    assert.equal(question.done.remembered[0].status, "proposed");
    await app.inject({ method: "POST", url: `/api/memories/${question.done.remembered[0].id}/reject` });
  });

  it("saves one copy when two companions write the same line in one turn", async () => {
    replies.push("Tea. Fine.\nremember The owner likes tea.", "Tea, noted.\nremember the owner likes tea");
    const all = events(
      (
        await app.inject({
          method: "POST",
          url: `/api/threads/${threadId}/messages`,
          payload: { content: "Nef and Ellie, remember I like tea" },
        })
      ).body,
    );
    const dones = all.filter((e) => e.name === "done").map((e) => e.data.remembered);
    assert.equal(dones.length, 2);
    assert.equal(dones[0][0].status, "active");
    assert.deepEqual(dones[1], []);
    assert.equal((await memories()).filter((m: { content: string }) => /likes tea/i.test(m.content)).length, 1);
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
    assert.match(next.context, /\[memory fact #\d+\] The owner's sister is Meera\./);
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
    assert.match(asked.context, /\[memory development #\d+\] Chose Friday for the cutover\./);

    const early = await say("did the cutover happen", `Not sure.\ndone ${taskId}`);
    assert.deepEqual(early.done.completed, []);
    assert.equal(early.shown.includes("done"), false);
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
    assert.deepEqual(Object.keys(memory).sort(), ["agent_id", "content", "corrected_at", "created_at", "id", "key", "kind", "previous_content", "status", "thread_id", "updated_at"]);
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
    assert.equal((await app.inject({ method: "PATCH", url: `/api/memories/${task.id}`, payload: { kind: "task", key: "x" } })).statusCode, 400);
    // A single-valued label held by another row is taken; likes and avoids add up, so they never are.
    await app.inject({ method: "POST", url: "/api/memories", payload: { content: "Sleeps at midnight.", key: "schedule.sleep" } });
    const conflict = await app.inject({ method: "PATCH", url: `/api/memories/${memory.id}`, payload: { key: "schedule.sleep" } });
    assert.deepEqual([conflict.statusCode, conflict.json().reason], [409, "key-taken"]);
    assert.equal(typeof conflict.json().error, "string");
    const missing = await app.inject({ method: "PATCH", url: "/api/memories/99999", payload: { content: "x" } });
    assert.deepEqual([missing.statusCode, missing.json().reason], [404, "not-found"]);
    const missingAccept = await app.inject({ method: "POST", url: "/api/memories/99999/accept" });
    assert.deepEqual([missingAccept.statusCode, missingAccept.json().reason], [404, "not-found"]);
    const notProposed = await app.inject({ method: "POST", url: `/api/memories/${task.id}/reject` });
    assert.deepEqual([notProposed.statusCode, notProposed.json().reason], [409, "not-proposed"]);
    assert.equal((await app.inject({ method: "GET", url: "/api/memories?status=nope" })).statusCode, 400);
    assert.ok((await memories("?kind=&status=")).length > 0);
    assert.ok((await memories()).every((m: { status: string }) => m.status !== "archived"));

    // Same words again: the existing row, 200 not 201.
    const again = await app.inject({ method: "POST", url: "/api/memories", payload: { content: "wakes to ellie's voice" } });
    assert.equal(again.statusCode, 200);
    assert.deepEqual([again.json().existing, again.json().memory.id, again.json().replaced], [true, memory.id, null]);
    // A new value under a key says what it replaced.
    const swap = await app.inject({ method: "POST", url: "/api/memories", payload: { content: "Wakes to Sunny's voice.", key: "wake.capella" } });
    assert.equal(swap.statusCode, 200);
    assert.deepEqual(swap.json().replaced, { id: memory.id, content: "Wakes to Ellie's voice." });
    const fresh = await app.inject({ method: "POST", url: "/api/memories", payload: { content: "Likes rain.", kind: "fact" } });
    assert.deepEqual([fresh.statusCode, fresh.json().existing, fresh.json().replaced], [201, false, null]);
    // completed is only for an open task.
    const notTask = await app.inject({ method: "PATCH", url: `/api/memories/${fresh.json().memory.id}`, payload: { status: "completed" } });
    assert.deepEqual([notTask.statusCode, notTask.json().reason], [400, "not-task"]);
    const waitingTask = db.memory.add({ content: "Call the bank.", kind: "task", status: "proposed", now: new Date().toISOString() });
    const notOpen = await app.inject({ method: "PATCH", url: `/api/memories/${waitingTask.id}`, payload: { status: "completed" } });
    assert.deepEqual([notOpen.statusCode, notOpen.json().reason], [409, "not-open"]);
    // A key with no kind makes it a preference; archiving lets the key go.
    const keyed = await app.inject({ method: "PATCH", url: `/api/memories/${fresh.json().memory.id}`, payload: { key: "weather.likes" } });
    assert.deepEqual([keyed.json().memory.kind, keyed.json().memory.key], ["preference", "weather.likes"]);
    const archived = await app.inject({ method: "PATCH", url: `/api/memories/${fresh.json().memory.id}`, payload: { status: "archived" } });
    assert.equal(archived.json().memory.key, null);
    const reuse = await app.inject({ method: "POST", url: "/api/memories", payload: { content: "Likes snow.", key: "weather.likes" } });
    assert.equal(reuse.json().replaced, null);

    const proposal = db.memory.add({ content: "Hates mornings.", status: "proposed", now: new Date().toISOString() });
    const rejected = await app.inject({ method: "POST", url: `/api/memories/${proposal.id}/reject` });
    assert.equal(rejected.json().memory.status, "archived");
    assert.equal((await app.inject({ method: "DELETE", url: `/api/memories/${proposal.id}` })).statusCode, 204);
    const badId = await app.inject({ method: "DELETE", url: "/api/memories/abc" });
    assert.deepEqual([badId.statusCode, badId.json().reason], [404, "not-found"]);
  });
});

describe("the owner's own wake phrase and house language", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-wake-"));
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
      anthropic: scripted(["mood happy 0.4\nAlways, for you.", "mood neutral 0.3\nOkay.", "mood neutral 0.3\nHi."], systems),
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

  it("brings her on stage when a message opens with the phrase saved in Settings", async () => {
    const saved = await app.inject({ method: "POST", url: "/api/memories", payload: { content: "Calls Yuri with “Sis”", key: "wake.yuri" } });
    assert.equal(saved.statusCode, 201);
    const threadId = (await app.inject({ method: "POST", url: "/api/threads", payload: {} })).json().thread.id as string;
    const res = await app.inject({ method: "POST", url: `/api/threads/${threadId}/messages`, payload: { content: "Sis, got a minute?" } });
    const seen = events(res.body).filter((e) => e.name === "agent").map((e) => e.data.id);
    assert.deepEqual(seen, ["yuri"]);
  });

  it("starts new chats in Japanese when that's the house language, and keeps English replies under English", async () => {
    assert.equal((await app.inject({ method: "PATCH", url: "/api/settings", payload: { replyLanguage: "jp" } })).statusCode, 200);
    const jp = (await app.inject({ method: "POST", url: "/api/threads", payload: {} })).json().thread;
    assert.equal(jp.voice_locale, "jp");
    await app.inject({ method: "PATCH", url: "/api/settings", payload: { replyLanguage: "en" } });
    const en = (await app.inject({ method: "POST", url: "/api/threads", payload: {} })).json().thread;
    assert.equal(en.voice_locale, "en");
    await app.inject({ method: "POST", url: `/api/threads/${en.id}/messages`, payload: { content: "元気？" } });
    assert.match(systems.at(-1) ?? "", /Reply in English this turn/);
    await app.inject({ method: "PATCH", url: "/api/settings", payload: { replyLanguage: null } });
    await app.inject({ method: "POST", url: `/api/threads/${en.id}/messages`, payload: { content: "元気？" } });
    assert.match(systems.at(-1) ?? "", /Reply in natural spoken Japanese/);
  });
});
