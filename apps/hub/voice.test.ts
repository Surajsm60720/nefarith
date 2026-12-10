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

  it("reports when the voice server is down", async () => {
    const cfg = {
      ...loadConfig(),
      speech: "qwen" as const,
      kokoroUrl: "http://127.0.0.1:59999",
    };
    const health = await createVoice(cfg).health();
    assert.equal(health.ok, false);
    assert.match(health.detail, /Voice server/);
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
      const stream = voice.speakStream("Hello there.", "en", undefined, undefined, () => {}, () => {
        chunks += 1;
        if (chunks === 2) controller.abort();
      }, undefined, controller.signal);
      await assert.rejects(stream, (error: unknown) => getSpeechError(error).status === 499);
      assert.ok(Date.now() - started < 2000);
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(slow.closed, ["/v1/audio/stream"]);

      // Whole-clip renders too.
      const whole = new AbortController();
      const speaking = voice.speak("Hello there.", "en", undefined, undefined, undefined, whole.signal);
      setTimeout(() => whole.abort(), 100);
      await assert.rejects(speaking, (error: unknown) => getSpeechError(error).status === 499);
    } finally {
      await slow.close();
    }
  });
});

describe("the local voice server", () => {
  /** A voice server that records each request and answers with `answer`. */
  type Answer = { status: number; headers: Record<string, string>; body: Buffer | string };
  async function fakeServer(answer: (path: string) => Answer) {
    const { createServer } = await import("node:http");
    const seen: { path: string; body: Record<string, unknown> }[] = [];
    const server = createServer((request, response) => {
      const parts: Buffer[] = [];
      request.on("data", (part: Buffer) => parts.push(part));
      request.on("end", () => {
        const path = request.url ?? "";
        if (request.method === "POST") seen.push({ path, body: JSON.parse(Buffer.concat(parts).toString("utf8")) });
        const { status, headers, body } = answer(path);
        response.writeHead(status, headers);
        response.end(body);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    return { seen, url: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => server.close(resolve)) };
  }

  const design = { key: "nef", description: "A warm voice.", pitchHz: 195, ja: { engine: "irodori" as const, mode: "caption" as const, caption: "温かい声。" } };

  it("sends the language and her design, and reports the engine that spoke", async () => {
    const server = await fakeServer((path): Answer =>
      path === "/health"
        ? { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ ok: true, qwen: "ready", irodori: "ready" }) }
        : { status: 200, headers: { "content-type": "audio/wav", "x-speech-engine": "irodori" }, body: Buffer.alloc(0) },
    );
    try {
      const voice = createVoice({ ...loadConfig(), speech: "qwen", kokoroUrl: server.url });
      assert.deepEqual(await voice.health(), { ok: true, detail: "ok (qwen3-tts ready)" });
      const result = await voice.speak("こんにちは。", "j", [{ text: "こんにちは。", instruct: "" }], design);
      assert.equal(result.engine, "irodori");
      assert.equal(result.voiceId, "irodori");
      const body = server.seen[0]?.body ?? {};
      assert.equal(body.lang_code, "j");
      assert.deepEqual(body.design, design);
      assert.equal("voice" in body || "speed" in body || "engine" in body, false);
    } finally {
      await server.close();
    }
  });

  it("passes the server's reason through when a voice isn't downloaded", async () => {
    const message = "The Japanese voice (Irodori-TTS) isn't downloaded. Download it in Settings › Voice, or run npm run voices:download.";
    const server = await fakeServer(() => ({ status: 503, headers: { "content-type": "application/json" }, body: JSON.stringify({ error: message }) }));
    try {
      const voice = createVoice({ ...loadConfig(), speech: "qwen", kokoroUrl: server.url });
      await assert.rejects(voice.speak("こんにちは。", "j", undefined, design), (error: unknown) => {
        const mapped = getSpeechError(error);
        return mapped.status === 503 && mapped.message === message;
      });
      await assert.rejects(
        voice.speakStream("こんにちは。", "j", undefined, design, () => {}, () => {}),
        (error: unknown) => getSpeechError(error).message === message,
      );
    } finally {
      await server.close();
    }
  });
});
