import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSpeechCache } from "./speech-cache.ts";
import { createSpeechDisk } from "./speech-disk.ts";
import type { SpeechResult } from "./voice.ts";

const dirs: string[] = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "nef-speech-disk-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const clip = (bytes: number, text = "x"): SpeechResult => ({
  audio: Buffer.alloc(bytes, text),
  contentType: "audio/wav",
  wallMs: 12,
  voiceId: "qwen-design",
  chars: text.length,
  audioMs: 800,
  engine: "qwen3-tts",
});

describe("speech disk", () => {
  it("keeps a clip across a new store on the same folder (a hub restart)", () => {
    const dir = tempDir();
    const first = createSpeechDisk({ dir, maxBytes: () => 1_000_000 });
    expect(first.put("touch.nef.pat.1.0.en:en:qwen:abcd1234", clip(100, "a"))).toBe(true);
    const second = createSpeechDisk({ dir, maxBytes: () => 1_000_000 });
    const back = second.get("touch.nef.pat.1.0.en:en:qwen:abcd1234");
    expect(back?.audio.length).toBe(100);
    expect(back?.contentType).toBe("audio/wav");
    expect(back?.engine).toBe("qwen3-tts");
    expect(second.has("touch.nef.pat.1.0.en:en:qwen:abcd1234")).toBe(true);
    // Her voice changed: a different key, so it misses.
    expect(second.get("touch.nef.pat.1.0.en:en:qwen:ffff0000")).toBeNull();
  });

  it("evicts the least recently used clips past the bound", () => {
    const dir = tempDir();
    let max = 10_000;
    const disk = createSpeechDisk({ dir, maxBytes: () => max });
    for (const key of ["a", "b", "c"]) disk.put(key, clip(3_000));
    // "a" is the oldest by write, but it was just played: "b" goes first.
    const old = new Date(Date.now() - 60_000);
    for (const name of readdirSync(dir)) utimesSync(join(dir, name), old, old);
    disk.get("a");
    max = 7_000;
    expect(disk.evict()).toBe(1);
    expect(disk.has("a")).toBe(true);
    expect(disk.usedBytes()).toBeLessThanOrEqual(7_000);
    expect([disk.has("b"), disk.has("c")].filter(Boolean)).toHaveLength(1);
  });

  it("drops a torn file instead of playing it", () => {
    const dir = tempDir();
    const disk = createSpeechDisk({ dir, maxBytes: () => 1_000_000 });
    disk.put("k", clip(10));
    const name = readdirSync(dir)[0]!;
    writeFileSync(join(dir, name), Buffer.from([0, 0, 0, 99, 1, 2]));
    expect(disk.get("k")).toBeNull();
    expect(disk.has("k")).toBe(false);
  });
});

describe("speech cache with a disk", () => {
  it("saves persisted keys to disk and serves them after a restart without rendering", async () => {
    const dir = tempDir();
    let renders = 0;
    const speak = async () => {
      renders += 1;
      return clip(50);
    };
    const make = () =>
      createSpeechCache({ disk: createSpeechDisk({ dir, maxBytes: () => 1_000_000 }), persist: (key) => key.startsWith("touch.") });
    const before = make();
    expect((await before.getOrSpeak("touch.a", "Hi.", speak)).cache).toBe("miss");
    expect(before.status("touch.a").status).toBe("ready");
    const after = make();
    expect(after.status("touch.a").status).toBe("ready");
    expect((await after.getOrSpeak("touch.a", "Hi.", speak)).cache).toBe("hit");
    after.prepare("touch.a", "Hi.", speak);
    expect(renders).toBe(1);
    // Replies stay in memory only.
    await after.getOrSpeak("m1:en:qwen", "Reply.", speak);
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it("counts clips per companion and language, and clears only its own files", () => {
    const dir = tempDir();
    const disk = createSpeechDisk({ dir, maxBytes: () => 1_000_000 });
    disk.put("touch.nef.pat.1.0.en:en:qwen:abcd1234", clip(100));
    disk.put("touch.nef.face.1.0.en:en:qwen:abcd1234", clip(50));
    disk.put("touch.yuri.pat.1.0.jp:ja:qwen:abcd1234", clip(30));
    writeFileSync(join(dir, "notes.txt"), "keep me");
    const stats = disk.stats();
    expect(stats.clips).toBe(3);
    expect(stats.maxBytes).toBe(1_000_000);
    expect(stats.groups.map((g) => [g.agentId, g.lang, g.clips])).toEqual([
      ["nef", "en", 2],
      ["yuri", "ja", 1],
    ]);
    expect(stats.bytes).toBe(stats.groups.reduce((sum, g) => sum + g.bytes, 0));
    expect(disk.clear()).toBe(3);
    expect(disk.stats().clips).toBe(0);
    expect(readdirSync(dir)).toEqual(["notes.txt"]);
  });

  it("counts a clip whose header claims to be huge without reading it", () => {
    const dir = tempDir();
    const disk = createSpeechDisk({ dir, maxBytes: () => 1_000_000 });
    const bogus = Buffer.alloc(16);
    bogus.writeUInt32BE(0xffffffff, 0);
    writeFileSync(join(dir, `${"a".repeat(40)}.clip`), bogus);
    const stats = disk.stats();
    expect(stats.clips).toBe(1);
    expect(stats.groups).toEqual([{ agentId: "?", lang: "?", clips: 1, bytes: 16 }]);
  });
});
