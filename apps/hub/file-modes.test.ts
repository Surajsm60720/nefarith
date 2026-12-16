import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, it } from "vitest";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { privateDir, readableByOthers, sqliteFiles, writeSecretFile } from "./file-modes.ts";
import { createSpeechDisk } from "./speech-disk.ts";

const mode = (path: string) => statSync(path).mode & 0o777;

describe("the hub's files are the owner's alone", () => {
  const root = mkdtempSync(join(tmpdir(), "nef-modes-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("tightens a data folder and database an older hub left open", () => {
    const dataDir = join(root, "data");
    mkdirSync(dataDir, { mode: 0o755 });
    chmodSync(dataDir, 0o755);
    const dbPath = join(dataDir, "nefarith.sqlite");
    const db = openDb({ ...loadConfig(), dataDir, dbPath });
    db.close();
    for (const path of sqliteFiles(dbPath).filter(existsSync)) chmodSync(path, 0o644);
    const again = openDb({ ...loadConfig(), dataDir, dbPath });
    try {
      assert.equal(mode(dataDir), 0o700);
      for (const path of sqliteFiles(dbPath).filter(existsSync)) assert.equal(mode(path), 0o600, path);
      assert.ok(existsSync(`${dbPath}-wal`));
    } finally {
      again.close();
    }
  });

  it("makes new folders 0700, the speech cache's too", () => {
    const nested = join(root, "a", "b");
    privateDir(nested);
    assert.equal(mode(nested), 0o700);
    const cache = join(root, "speech-cache");
    const disk = createSpeechDisk({ dir: cache, maxBytes: () => 1024 * 1024 });
    disk.put("touch.nef.x:en:1", { audio: Buffer.from("RIFF"), contentType: "audio/wav", voiceId: "v" } as never);
    assert.equal(mode(cache), 0o700);
  });

  it("writes a launch secret 0600, removes it when there is none, and spots a readable .env", () => {
    const file = join(root, "local-token");
    writeSecretFile(file, "abc");
    assert.equal(readFileSync(file, "utf8"), "abc\n");
    assert.equal(mode(file), 0o600);
    assert.equal(readableByOthers(file), false);
    writeSecretFile(file, null);
    assert.equal(existsSync(file), false);
    const env = join(root, ".env");
    writeFileSync(env, "X=1\n");
    chmodSync(env, 0o644);
    assert.ok(readableByOthers(env));
    chmodSync(env, 0o600);
    assert.equal(readableByOthers(env), false);
    assert.equal(readableByOthers(join(root, "missing")), false);
  });
});
