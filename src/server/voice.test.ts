import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { loadConfig } from "./config.ts";
import { createVoice, getSpeechError } from "./voice.ts";

describe("getSpeechError", () => {
  it("preserves ElevenLabs unreachable mapping", () => {
    const error = Object.assign(new Error("ElevenLabs unreachable"), {
      speech: { status: 503, message: "ElevenLabs unreachable" },
    });
    assert.deepEqual(getSpeechError(error), {
      status: 503,
      message: "ElevenLabs unreachable",
    });
  });

  it("falls back for plain errors", () => {
    assert.deepEqual(getSpeechError(new Error("boom")), {
      status: 500,
      message: "boom",
    });
  });

  it("reports when Kokoro is down", async () => {
    const cfg = {
      ...loadConfig(),
      speech: "kokoro" as const,
      kokoroUrl: "http://127.0.0.1:59999",
    };
    const health = await createVoice(cfg).health();
    assert.equal(health.ok, false);
    assert.match(health.detail, /Voice server|Kokoro/);
  });

  it("reports when ElevenLabs is not configured", async () => {
    const cfg = {
      ...loadConfig(),
      speech: "elevenlabs" as const,
      elevenLabsApiKey: "",
      elevenLabsVoiceId: "",
    };
    const health = await createVoice(cfg).health();
    assert.equal(health.ok, false);
    assert.match(health.detail, /ELEVENLABS_API_KEY/);
  });
});
