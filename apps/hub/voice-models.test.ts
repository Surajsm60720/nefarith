import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterAll, describe, it } from "vitest";
import { createVoiceModels, parseStatus, registerVoiceModelRoutes, voicePython, type StatusRunner } from "./voice-models.ts";

const STATUS = {
  root: "/somewhere/tmp/kokoro",
  hubCache: "/somewhere/tmp/kokoro/hf-home/hub",
  diskFree: 5_000_000_000,
  items: [
    { key: "irodori", kind: "model", title: "Japanese voices (Irodori-TTS)", role: "Japanese replies.", repo: "mlx-community/Irodori-TTS-v4.1-Small-MF-8bit", state: "installed", reason: null, bytesDone: 355, bytesTotal: 355, check: { ok: true, at: "2026-12-05T10:00:00Z", loaded: true } },
    { key: "qwen-clone", kind: "model", title: "English voices (Qwen3-TTS)", role: "Replies.", repo: "mlx-community/Qwen3-TTS-12Hz-0.6B-Base-4bit", state: "partial", reason: "A download didn't finish (1 file).", bytesDone: 10, bytesTotal: 100, check: null },
    { key: "qwen-asr", kind: "model", title: "Speech recognition", role: "", repo: null, state: "weird", bytesDone: 0, bytesTotal: 8 },
  ],
  references: { path: "/somewhere/tmp/voices", exact: true, present: 4, expected: 5, missing: ["yuri"], items: [] },
};

const ja = { engine: "irodori" as const, mode: "caption" as const, caption: "温かい声。" };
const designs = () => [{ key: "nef", description: "warm", pitchHz: 195, ja }];

describe("voice model status", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-voice-models-"));
  mkdirSync(join(dir, "tmp/kokoro/venv/bin"), { recursive: true });
  writeFileSync(join(dir, "tmp/kokoro/venv/bin/python"), "");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("finds the venv's Python under the repo, or reports none", () => {
    assert.equal(voicePython(dir, {}), join(dir, "tmp/kokoro/venv/bin/python"));
    assert.equal(voicePython(join(dir, "nowhere"), {}), null);
  });

  it("keeps the CLI's fields and normalises unknown states", () => {
    const parsed = parseStatus(JSON.stringify(STATUS));
    assert.equal(parsed.items.length, 3);
    assert.equal(parsed.items[1].state, "partial");
    assert.equal(parsed.items[2].state, "missing");
    assert.equal(parsed.items[0].check?.loaded, true);
    assert.deepEqual(parsed.references.missing, ["yuri"]);
    assert.throws(() => parseStatus("{}"));
  });

  it("runs the CLI with the companions' designs on stdin, and caches the answer", async () => {
    let calls = 0;
    const seen: { args: string[]; stdin: string }[] = [];
    const run: StatusRunner = async (_python, args, stdin) => {
      calls += 1;
      seen.push({ args, stdin });
      return JSON.stringify(STATUS);
    };
    let clock = 0;
    const models = createVoiceModels({ root: dir, designs, env: {}, run, ttlMs: 1000, now: () => clock });
    const [a, b] = await Promise.all([models.get(), models.get()]);
    assert.equal(calls, 1, "one run for concurrent callers");
    assert.equal(a, b);
    assert.deepEqual(seen[0].args, ["-I", join(dir, "services/voice/models.py"), "status", "--json", "--no-hub", "--designs", "-"]);
    assert.deepEqual(JSON.parse(seen[0].stdin), [{ key: "nef", description: "warm", pitchHz: 195 }]);
    await models.get();
    assert.equal(calls, 1, "cached");
    clock = 2000;
    await models.get();
    assert.equal(calls, 2, "stale after the ttl");
    await models.get(true);
    assert.equal(calls, 3, "refresh reads again");
  });

  it("says how to set up when there's no voice environment, and when the CLI fails", async () => {
    const none = await createVoiceModels({ root: join(dir, "nowhere"), designs, env: {} }).get();
    assert.equal(none.available, false);
    assert.match(none.command, /npm run voices:download/);
    const failing = await createVoiceModels({ root: dir, designs, env: {}, run: async () => { throw new Error("boom\ntrace"); } }).get();
    assert.equal(failing.available, false);
    if (!failing.available) assert.match(failing.reason, /boom\)/);
  });

  it("serves the report and the designs", async () => {
    const app = Fastify();
    const models = createVoiceModels({ root: dir, designs, env: {}, run: async () => JSON.stringify(STATUS) });
    registerVoiceModelRoutes(app, { models, designs });
    const res = await app.inject({ method: "GET", url: "/api/voice/models?refresh=1" });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.available, true);
    assert.equal(body.items[0].key, "irodori");
    assert.equal(body.command, "npm run voices:download");
    const d = await app.inject({ method: "GET", url: "/api/voice/designs" });
    assert.deepEqual(d.json(), { designs: designs() });
    await app.close();
  });
});
