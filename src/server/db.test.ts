import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, it } from "vitest";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";

describe("db threads", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-db-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite") };
  const db = openDb(cfg);

  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("creates a thread, stores messages, and flips long session", () => {
    const now = new Date().toISOString();
    const thread = db.createThread("t1", "Hello", now);
    assert.equal(thread.long_session, 0);

    assert.equal(thread.active_agent_id, "nef");

    db.addMessage({
      id: "m1",
      thread_id: "t1",
      role: "user",
      content: "Remember that reload keeps this.",
      emotion: null,
      model: null,
      sentences: null,
      agent_id: null,
      created_at: now,
    });
    db.addMessage({
      id: "m2",
      thread_id: "t1",
      role: "assistant",
      content: "Stored.",
      emotion: "quiet",
      model: "claude-haiku-5-5",
      sentences: JSON.stringify([{ index: 0, emotion: "quiet", text: "Stored.", charStart: 0 }]),
      agent_id: "nef",
      created_at: now,
    });

    const messages = db.listMessages("t1");
    assert.equal(messages.length, 2);
    assert.equal(messages[1]?.emotion, "quiet");
    assert.equal(messages[1]?.agent_id, "nef");
    assert.match(messages[1]?.sentences ?? "", /"quiet"/);

    const updated = db.setLongSession("t1", true, new Date().toISOString());
    assert.equal(updated?.long_session, 1);
    assert.equal(db.getThread("t1")?.long_session, 1);

    const handed = db.setActiveAgent("t1", "capella", new Date().toISOString());
    assert.equal(handed?.active_agent_id, "capella");

    assert.equal(thread.voice_locale, "en");
    const localized = db.setVoiceLocale("t1", "jp", new Date().toISOString());
    assert.equal(localized?.voice_locale, "jp");
  });
});
