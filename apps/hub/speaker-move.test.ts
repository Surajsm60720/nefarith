import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { z } from "zod";
import type { ToolCall } from "./memory-tools.ts";
import { scriptedHub } from "./connectors/turn-harness.ts";
import type { ConnectorAdapter } from "./connectors/types.ts";
import { stopCancelsReadBack } from "./speaker-routes.ts";

/** Her voice moving to another device mid read-back (r47 review 1): the change still waits for the yes. */

const added: unknown[] = [];
const calendar: ConnectorAdapter = {
  manifest: {
    id: "movecal",
    name: "Move Calendar",
    blurb: "A calendar for tests.",
    kind: "builtin",
    version: 1,
    category: "calendar",
    icon: "calendar",
    docs: "movecal.md",
    auth: { kind: "none" },
    actions: [
      {
        id: "add",
        tier: "write",
        change: "add",
        description: "Adds.",
        input: z.object({ title: z.string().min(1), when: z.string().min(1) }).strict(),
        summary: (params) => `Add “${(params as { title: string }).title}”, ${(params as { when: string }).when}.`,
      },
    ],
    secrets: [],
    config: [],
  },
  async invoke(_action, params) {
    added.push(params);
    return { ok: true };
  },
};

describe("her voice moves to the phone during a read-back", () => {
  const { db, script, rounds, runTurn } = scriptedHub([calendar], "speaker-move");
  const invoke = (params: Record<string, unknown>): ToolCall => ({ id: "toolu_add", name: "connector_invoke", input: { connector: "movecal", action: "add", params } });
  const say = (threadId: string, content: string, source: "typed" | "voice") =>
    runTurn({ thread: db.getThread(threadId)!, content, source, speak: false, emit: () => {} });
  /** What /api/speech/stop does with this reason (app.ts). */
  const stop = (reason: string, ids: string[]) => {
    if (stopCancelsReadBack(reason)) db.connectors.speechStopped(ids);
  };
  const replyOf = (threadId: string) => db.listMessages(threadId).filter((message) => message.role === "assistant").at(-1)!;

  it("keeps the change waiting, and the yes said on the phone runs it", async () => {
    const thread = db.createThread("move-1", "New chat", new Date().toISOString(), "nef");
    script.push({ calls: [invoke({ title: "Dentist", when: "Tue 8 Dec 10:00" })], words: "mood calm 0.4\nShall I add it?" });
    await say(thread.id, "add the dentist tomorrow at 10", "typed");
    assert.equal(rounds.at(-1)!.results[0]!.status, "pending");
    // The owner picks up the phone: the Mac stops her mid read-back, as "moved".
    stop("moved", [replyOf(thread.id).id]);
    assert.equal(db.connectors.pendingChanges().length, 1);
    script.push({ calls: [], words: "mood happy 0.5\nDone." });
    await say(thread.id, "yes", "voice");
    assert.deepEqual(added, [{ title: "Dentist", when: "Tue 8 Dec 10:00" }]);
  });

  it("still cancels a read-back the owner cut off", async () => {
    const thread = db.createThread("move-2", "New chat", new Date().toISOString(), "nef");
    script.push({ calls: [invoke({ title: "Gym", when: "Tue 8 Dec 18:00" })], words: "mood calm 0.4\nShall I add it?" });
    await say(thread.id, "add the gym tomorrow at 6pm", "typed");
    assert.equal(db.connectors.pendingChanges().length, 1);
    stop("cutoff", [replyOf(thread.id).id]);
    assert.equal(db.connectors.pendingChanges().length, 0);
    script.push({ calls: [], words: "mood calm 0.4\nOkay." });
    await say(thread.id, "yes", "voice");
    assert.equal(added.length, 1, "nothing more ran");
  });
});
