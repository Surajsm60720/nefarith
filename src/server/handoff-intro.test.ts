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
    assert.equal(done.data.remembered[0].content, "The owner takes oat milk in coffee.");
    assert.ok(!first.some((e) => e.name === "delta" && /remember The/.test(e.data.text)));

    await app.inject({ method: "POST", url: `/api/threads/${threadId}/messages`, payload: { content: "make me a coffee" } });
    assert.match(systems[1] ?? "", /\[memory\] The owner takes oat milk in coffee\./);
    assert.match(systems[1] ?? "", /friendship with the owner: guarded/);

    const list = (await app.inject({ method: "GET", url: "/api/memories" })).json().memories;
    assert.equal(list.length, 1);
    const friendship = (await app.inject({ method: "GET", url: "/api/friendship" })).json().capella;
    assert.equal(friendship.points, 2);
    assert.equal(friendship.next, 10);

    assert.equal((await app.inject({ method: "DELETE", url: `/api/memories/${list[0].id}` })).statusCode, 200);
    assert.equal((await app.inject({ method: "DELETE", url: `/api/memories/${list[0].id}` })).statusCode, 404);
    assert.equal((await app.inject({ method: "POST", url: "/api/memories", payload: { content: "" } })).statusCode, 400);
    assert.equal((await app.inject({ method: "POST", url: "/api/friendship/reset" })).json().capella.points, 0);
  });
});
