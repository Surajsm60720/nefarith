import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "vitest";
import { shortNameOf, shortNamesFrom, useShortNames } from "./cast-names.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { MemoryRejected } from "./memory-store.ts";

const now = "2026-12-06T10:00:00.000Z";

describe("the cast's short names in Memory", () => {
  let dir: string;
  let db: Db;
  const names = () => db.memory.shortNames().map((row) => [row.key, row.content]);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nef-names-"));
    db = openDb({ ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite") });
    useShortNames(() => shortNamesFrom(db.memory.shortNames()));
  });
  afterEach(() => {
    useShortNames(() => []);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("aren't added until the hub turns them on", () => {
    assert.deepEqual(names(), []);
  });

  it("are all there once on, defaults included, and never doubled", () => {
    db.memory.ensureShortNames(now);
    db.memory.ensureShortNames(now);
    assert.deepEqual(names(), [
      ["name.nef", "Calls Nefarith “Nef”"],
      ["name.yuri", "Calls Yuri “Yuri”"],
      ["name.capella", "Calls Capella “Ellie”"],
      ["name.amethyst", "Calls Amethyst “Amy”"],
      ["name.sonora", "Calls Sonora “Sunny”"],
    ]);
  });

  it("keep one the owner picked, and come back as the default when archived or deleted", () => {
    db.memory.save({ content: "Calls Capella “Elle”", kind: "preference", key: "name.capella", now });
    db.memory.ensureShortNames(now);
    assert.equal(shortNameOf("capella"), "Elle");
    const elle = db.memory.shortNames().find((row) => row.key === "name.capella")!;
    assert.equal(elle.content, "Calls Capella “Elle”");
    const id = db.memory.list({ kind: "preference" }).find((row) => row.key === "name.capella")!.id;
    assert.ok(db.memory.update(id, { status: "archived" }, now).ok);
    assert.equal(shortNameOf("capella"), "Ellie");
    assert.equal(names().find(([key]) => key === "name.capella")?.[1], "Calls Capella “Ellie”");
    const yuri = db.memory.list({ kind: "preference" }).find((row) => row.key === "name.yuri")!.id;
    assert.ok(db.memory.remove(yuri));
    assert.equal(names().find(([key]) => key === "name.yuri")?.[1], "Calls Yuri “Yuri”");
  });

  it("are rewritten to one shape, and a name that can't be hers isn't kept", () => {
    db.memory.ensureShortNames(now);
    const saved = db.memory.save({ content: "The owner calls Capella “Elle” from now on.", kind: "preference", key: "name.ellie", now });
    assert.equal(saved.memory.key, "name.capella");
    assert.equal(saved.memory.content, "Calls Capella “Elle”");
    assert.throws(() => db.memory.save({ content: "The owner calls Capella by her full name.", key: "name.capella", now }), MemoryRejected);
    assert.throws(() => db.memory.save({ content: "Calls Yuri “Elle”", key: "name.yuri", now }), /Capella already goes by Elle\./);
    const id = saved.memory.id;
    const bad = db.memory.update(id, { content: "Calls Capella “Amy”" }, now);
    assert.deepEqual(bad, { ok: false, error: "bad-name", why: "Amethyst already goes by Amy." });
    assert.equal(db.memory.correct(id, "Doesn't call Capella Ellie anymore", now), null);
    assert.equal(db.memory.correct(id, "Calls Capella “Cap” now", now)?.memory.content, "Calls Capella “Cap”");
  });

  it("stay out of what a turn recalls: the roster already names them", () => {
    db.memory.ensureShortNames(now);
    db.memory.save({ content: "Loves jazz.", kind: "preference", key: "music.likes", now });
    const recalled = db.memory.recallForTurn("hi");
    assert.ok(recalled.some((row) => row.key === "music.likes"));
    assert.ok(!recalled.some((row) => row.key?.startsWith("name.")));
  });
});
