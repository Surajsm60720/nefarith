import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";

describe("db threads", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-db-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite") };
  const db = openDb(cfg);

  after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("creates a thread, stores messages, and flips long session", () => {
    const now = new Date().toISOString();
    const thread = db.createThread("t1", "Hello", now);
    assert.equal(thread.long_session, 0);

    db.addMessage({
      id: "m1",
      thread_id: "t1",
      role: "user",
      content: "Remember that reload keeps this.",
      emotion: null,
      model: null,
      created_at: now,
    });
    db.addMessage({
      id: "m2",
      thread_id: "t1",
      role: "assistant",
      content: "Stored.",
      emotion: "quiet",
      model: "claude-haiku-5-5",
      created_at: now,
    });

    const messages = db.listMessages("t1");
    assert.equal(messages.length, 2);
    assert.equal(messages[1]?.emotion, "quiet");

    const updated = db.setLongSession("t1", true, new Date().toISOString());
    assert.equal(updated?.long_session, 1);
    assert.equal(db.getThread("t1")?.long_session, 1);
  });
});
