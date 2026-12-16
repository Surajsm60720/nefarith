import assert from "node:assert/strict";
import Fastify from "fastify";
import { describe, it } from "vitest";
import { createStartLimit, registerTurnLimits, TURN_LIMITS } from "./turn-limit.ts";
import { HISTORY_STEP, recentHistory } from "./turn.ts";

describe("turn limits", () => {
  it("counts starts per minute and per hour", () => {
    let at = 0;
    const limit = createStartLimit({ perMinute: 2, perHour: 3 }, () => at);
    assert.deepEqual(limit.hit(), { ok: true });
    assert.deepEqual(limit.hit(), { ok: true });
    assert.deepEqual(limit.hit(), { ok: false, retryAfterS: 60 });
    at = 61_000;
    assert.deepEqual(limit.hit(), { ok: true });
    at = 130_000;
    // Three in the hour already: the next one waits for the first to age out.
    assert.deepEqual(limit.hit(), { ok: false, retryAfterS: 3470 });
    at = 3_600_000;
    assert.deepEqual(limit.hit(), { ok: true });
  });

  it("refuses a turn past the minute's limit, and a new chat while too many answer", async () => {
    const app = Fastify();
    let running = 0;
    registerTurnLimits(app, { isBusy: (id) => id === "busy", running: () => running });
    app.post("/api/threads/:id/messages", async () => ({ ok: true }));
    app.post("/api/threads/:id/handoff", async () => ({ ok: true }));
    const send = (id = "a", path = "messages") => app.inject({ method: "POST", url: `/api/threads/${id}/${path}`, payload: {} });

    running = TURN_LIMITS.parallel;
    assert.equal((await send("a")).statusCode, 429);
    // Interrupting the chat that is answering takes that chat over: not one more.
    assert.equal((await send("busy")).statusCode, 200);
    running = 0;
    for (let i = 1; i < TURN_LIMITS.perMinute; i++) assert.equal((await send()).statusCode, 200);
    const refused = await send();
    assert.equal(refused.statusCode, 429);
    assert.equal(refused.json().reason, "rate-limited");
    assert.ok(Number(refused.headers["retry-after"]) >= 1);
    // Routes that don't call the model are never counted.
    assert.equal((await send("a", "handoff")).statusCode, 200);
    await app.close();
  });
});

describe("history window", () => {
  const line = (index: number) => ({ role: (index % 2 ? "assistant" : "user") as "user" | "assistant", content: `${index} ${"word ".repeat(40)}` });

  it("sends a short chat whole", () => {
    const history = Array.from({ length: 10 }, (_, index) => line(index));
    assert.equal(recentHistory(history, 10_000), history);
  });

  it("drops the oldest in steps, starting on an owner message, and keeps the cut between turns", () => {
    const history = Array.from({ length: 400 }, (_, index) => line(index));
    const sent = recentHistory(history, 3_000);
    assert.ok(sent.length < history.length);
    assert.equal(sent[0]!.role, "user");
    const cut = history.length - sent.length;
    assert.equal(cut % HISTORY_STEP, 0);
    // Two more messages: the same start, so the cached prefix still matches.
    const next = recentHistory([...history, line(400), line(401)], 3_000);
    assert.equal(next[0], sent[0]);
  });
});
