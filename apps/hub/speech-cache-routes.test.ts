import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { createSpeechCache } from "./speech-cache.ts";
import { registerSpeechCacheRoutes } from "./speech-cache-routes.ts";
import { createSpeechDisk } from "./speech-disk.ts";
import type { SpeechResult } from "./voice.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const clip = (bytes: number): SpeechResult => ({ audio: Buffer.alloc(bytes), contentType: "audio/wav", wallMs: 1, voiceId: "v", chars: 1 });

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "nef-speech-routes-"));
  dirs.push(dir);
  const speechCache = createSpeechCache({
    disk: createSpeechDisk({ dir, maxBytes: () => 512 * 1024 * 1024 }),
    persist: (key) => key.startsWith("touch."),
  });
  const log: string[] = [];
  const app = Fastify();
  registerSpeechCacheRoutes(app, {
    speechCache,
    pause: (paused) => log.push(paused ? "pause" : "resume"),
    asLive: async (work) => {
      log.push("live");
      return work();
    },
  });
  await app.ready();
  return { app, dir, speechCache, log };
}

describe("speech cache routes", () => {
  it("counts saved lines on disk and replies in memory", async () => {
    const { app, speechCache } = await setup();
    await speechCache.getOrSpeak("touch.nef.pat.1.0.en:en:qwen:aa", "Hi", async () => clip(1024 * 1024));
    await speechCache.getOrSpeak("touch.yuri.pat.1.0.jp:ja:qwen:aa", "Hi", async () => clip(1024 * 1024));
    await speechCache.getOrSpeak("reply1:en:qwen", "Hello", async () => clip(2 * 1024 * 1024));
    const stats = (await app.inject({ url: "/api/speech-cache/stats" })).json();
    expect(stats.disk.clips).toBe(2);
    expect(stats.disk.limitMB).toBe(512);
    expect(stats.disk.mb).toBeCloseTo(2, 1);
    expect(stats.disk.groups.map((g: { agentId: string; lang: string }) => `${g.agentId}:${g.lang}`)).toEqual(["nef:en", "yuri:ja"]);
    expect(stats.memory).toMatchObject({ clips: 1, mb: 2 });
  });

  it("clears after pausing the pre-render, and only its own files", async () => {
    const { app, dir, speechCache, log } = await setup();
    await speechCache.getOrSpeak("touch.nef.pat.1.0.en:en:qwen:aa", "Hi", async () => clip(10));
    writeFileSync(join(dir, "other.txt"), "keep");
    const res = await app.inject({ method: "POST", url: "/api/speech-cache/clear" });
    expect(res.statusCode).toBe(200);
    expect(res.json().removed).toEqual({ disk: 1, memory: 0 });
    expect(log).toEqual(["pause", "live", "resume"]);
    expect(readdirSync(dir)).toEqual(["other.txt"]);
  });

  it("won't clear for another machine", async () => {
    const { app } = await setup();
    const res = await app.inject({ method: "POST", url: "/api/speech-cache/clear", remoteAddress: "100.64.0.9" });
    expect(res.statusCode).toBe(403);
  });
});
