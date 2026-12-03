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

describe("stopping a render", () => {
  /** A voice server that streams one piece of audio, then keeps rendering until the hub hangs up. */
  async function slowVoiceServer() {
    const { createServer } = await import("node:http");
    const closed: string[] = [];
    const server = createServer((request, response) => {
      request.resume();
      request.on("end", () => {
        response.writeHead(200, { "content-type": "audio/pcm", "x-sample-rate": "24000", "x-speech-engine": "qwen" });
        response.write(Buffer.alloc(4800));
        const timer = setInterval(() => response.write(Buffer.alloc(480)), 50);
        response.on("close", () => {
          clearInterval(timer);
          closed.push(request.url ?? "");
        });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    return { closed, port, close: () => new Promise((resolve) => server.close(resolve)) };
  }

  it("aborts the voice request when the owner interrupts, so the server stops rendering", async () => {
    const slow = await slowVoiceServer();
    try {
      const cfg = { ...loadConfig(), speech: "qwen" as const, kokoroUrl: `http://127.0.0.1:${slow.port}` };
      const voice = createVoice(cfg);
      const controller = new AbortController();
      let chunks = 0;
      const started = Date.now();
      const stream = voice.speakStream("Hello there.", "af_heart", "a", 1, undefined, undefined, () => {}, () => {
        chunks += 1;
        if (chunks === 2) controller.abort();
      }, undefined, controller.signal);
      await assert.rejects(stream, (error: unknown) => getSpeechError(error).status === 499);
      assert.ok(Date.now() - started < 2000);
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(slow.closed, ["/v1/audio/stream"]);

      // Whole-clip renders too.
      const whole = new AbortController();
      const speaking = voice.speak("Hello there.", "af_heart", "a", 1, undefined, undefined, undefined, whole.signal);
      setTimeout(() => whole.abort(), 100);
      await assert.rejects(speaking, (error: unknown) => getSpeechError(error).status === 499);
    } finally {
      await slow.close();
    }
  });
});
