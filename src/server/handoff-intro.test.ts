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
      systems.push(`${args.system}\n${args.stageNote ?? ""}`);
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
