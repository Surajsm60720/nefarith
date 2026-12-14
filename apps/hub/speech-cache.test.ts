import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { createSpeechCache } from "./speech-cache.ts";
import type { SpeechResult } from "./voice.ts";

function fakeResult(wallMs: number): SpeechResult {
  return {
    audio: Buffer.from("wav"),
    contentType: "audio/wav",
    wallMs,
    voiceId: "voice_test",
    chars: 5,
  };
}

describe("speech cache", () => {
  it("prepares once and returns a hit on the next speak", async () => {
    let calls = 0;
    const cache = createSpeechCache();
    const speak = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return fakeResult(20);
    };

    cache.prepare("m1", "Ready.", speak);
    assert.equal(cache.status("m1").status, "pending");

    const first = await cache.getOrSpeak("m1", "Ready.", speak);
    assert.equal(first.cache, "wait");
    assert.equal(cache.status("m1").status, "ready");

    const second = await cache.getOrSpeak("m1", "Ready.", speak);
    assert.equal(second.cache, "hit");
    assert.equal(calls, 1);
  });

  it("keeps a synchronous provider failure inside the cache", async () => {
    const cache = createSpeechCache();
    const speak = () => {
      throw Object.assign(new Error("ELEVENLABS_API_KEY is not set"), {
        speech: { status: 503, message: "ELEVENLABS_API_KEY is not set" },
      });
    };
    assert.doesNotThrow(() => cache.prepare("m3", "Hello.", speak));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const state = cache.status("m3");
    assert.equal(state.status, "error");
    assert.equal(state.error, "ELEVENLABS_API_KEY is not set");
    await assert.rejects(() => cache.getOrSpeak("m3", "Hello.", speak), /ELEVENLABS_API_KEY is not set/);
  });

  it("starts synthesis on a cache miss", async () => {
    let calls = 0;
    const cache = createSpeechCache();
    const spoken = await cache.getOrSpeak("m2", "Ready.", async () => {
      calls += 1;
      return fakeResult(12);
    });
    assert.equal(spoken.cache, "miss");
    assert.equal(calls, 1);
  });

  it("keeps memory under its bound, dropping the clip played longest ago", async () => {
    const cache = createSpeechCache({ memoryMaxBytes: 25 });
    const clip = (bytes: number) => async () => ({ ...fakeResult(1), audio: Buffer.alloc(bytes) });
    await cache.getOrSpeak("a", "A", clip(10));
    await cache.getOrSpeak("b", "B", clip(10));
    // Playing "a" again makes "b" the oldest.
    assert.equal((await cache.getOrSpeak("a", "A", clip(10))).cache, "hit");
    await cache.getOrSpeak("c", "C", clip(10));
    assert.equal(cache.status("b").status, "idle");
    assert.equal(cache.status("a").status, "ready");
    assert.equal(cache.status("c").status, "ready");
    assert.deepEqual(cache.memoryStats(), { entries: 2, bytes: 20, maxBytes: 25 });
    cache.forget(["a"]);
    assert.deepEqual(cache.memoryStats(), { entries: 1, bytes: 10, maxBytes: 25 });
    assert.equal(cache.clearMemory(), 1);
    assert.deepEqual(cache.memoryStats(), { entries: 0, bytes: 0, maxBytes: 25 });
  });
});
