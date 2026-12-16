import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, it } from "vitest";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { sameGist, withoutOwnersAside } from "./memory-store.ts";

describe("db threads", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-db-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite") };
  const db = openDb(cfg);

  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads a remembered answer again only after a write, and finds a chat's last message", () => {
    let reads = 0;
    const names = db.untilWrite(() => (reads++, db.memory.shortNames().length));
    assert.equal(names(), 0);
    assert.equal(names(), 0);
    assert.equal(reads, 1);
    const at = new Date().toISOString();
    db.createThread("t-last", "Last", at);
    assert.equal(names(), 0);
    assert.equal(reads, 2);
    assert.equal(db.lastMessage("t-last"), undefined);
    for (const id of ["l1", "l2", "l3"]) db.addMessage({ id, thread_id: "t-last", role: "user", content: id, emotion: null, model: null, sentences: null, agent_id: null, created_at: at });
    // Same second: the last one added, as listMessages ends.
    assert.equal(db.lastMessage("t-last")!.id, "l3");
    assert.equal(db.listMessages("t-last").at(-1)!.id, "l3");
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

    const handed = db.setActiveAgent("t1", "capella", new Date().toISOString());
    assert.equal(handed?.active_agent_id, "capella");

    assert.equal(thread.voice_locale, "en");
    const localized = db.setVoiceLocale("t1", "jp", new Date().toISOString());
    assert.equal(localized?.voice_locale, "jp");
  });
});

describe("near-duplicate likes and avoids (owner, 3 Dec 13:46)", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-db-gist-"));
  const db = openDb({ ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite") });
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("the same thing in other words is one line; a different thing is not", () => {
    const same: [string, string][] = [
      ["The owner does not like fish much.", "The owner does not like fish much (I do not like fish much)."],
      ["The owner doesn't like fish.", "The owner does not like fish much."],
      ["The owner really loves chicken.", "The owner loves chicken."],
      ["The owner doesn't like fish (魚).", "The owner doesn't like fish."],
    ];
    for (const [a, b] of same) assert.equal(sameGist(a, b), true, `${a} | ${b}`);
    const different: [string, string][] = [
      ["The owner likes fish.", "The owner does not like fish."],
      ["The owner loves chicken.", "The owner loves chicken and beef."],
      ['The owner loves the song "My Way".', 'The owner loves the song "Yesterday".'],
    ];
    for (const [a, b] of different) assert.equal(sameGist(a, b), false, `${a} | ${b}`);
  });

  it("takes the owner's words glued on in brackets off a line, keeping a Japanese gloss, a title or a detail", () => {
    assert.equal(withoutOwnersAside("The owner does not like fish much (I do not like fish much)."), "The owner does not like fish much.");
    assert.equal(withoutOwnersAside("The owner loves chicken (I really love it)."), "The owner loves chicken.");
    assert.equal(withoutOwnersAside("The owner doesn't like fish (魚)."), "The owner doesn't like fish (魚).");
    assert.equal(withoutOwnersAside('The owner loves the song "My Way".'), 'The owner loves the song "My Way".');
    assert.equal(withoutOwnersAside("The owner loves Mozart (classical)."), "The owner loves Mozart (classical).");
  });

  it("a near-duplicate under the same list key lands on the row already there; under another key it's its own", () => {
    const now = new Date().toISOString();
    const first = db.memory.save({ content: "The owner does not like fish much.", key: "food.avoid", now });
    const again = db.memory.save({ content: "The owner doesn't like fish (I do not like fish much).", key: "food.avoid", now });
    assert.equal(again.memory.id, first.memory.id);
    assert.equal(again.existing, true);
    assert.equal(again.memory.content, "The owner does not like fish much.");
    const other = db.memory.save({ content: "The owner does not like fish much.", key: "music.avoid", now });
    assert.equal(other.memory.id, first.memory.id, "the same words are always the same row");
    const unkeyed = db.memory.save({ content: "The owner does not like fish at all, really.", kind: "fact", now });
    assert.notEqual(unkeyed.memory.id, first.memory.id);
  });
});
