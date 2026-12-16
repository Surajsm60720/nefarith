import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { afterEach, describe, it } from "vitest";
import { loadConfig } from "./config.ts";
import { createTranscriber } from "./listen.ts";
import { createVoice } from "./voice.ts";

/** A stand-in voice server that keeps the headers of every request. */
async function recordingServer() {
  const seen: { path: string; headers: IncomingHttpHeaders }[] = [];
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      seen.push({ path: (request.url ?? "").split("?")[0]!, headers: request.headers });
      const path = request.url ?? "";
      if (path.startsWith("/v1/audio/transcribe")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ text: "hello", lang: "en", ms: 1, wait_ms: 0 }));
      } else if (path.startsWith("/v1/audio/stream")) {
        response.writeHead(200, { "content-type": "audio/pcm", "x-sample-rate": "24000", "x-speech-engine": "qwen" });
        response.end(Buffer.alloc(4800));
      } else {
        response.writeHead(200, { "content-type": "audio/wav", "x-speech-engine": "qwen" });
        response.end(Buffer.alloc(0));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { seen, url: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** 0.2 s of silence as a 16 kHz mono 16-bit WAV. */
function wav(): Buffer {
  const data = Buffer.alloc(16000 * 2 * 0.2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const design = { key: "nef", description: "A warm voice.", pitchHz: 195, ja: { engine: "irodori" as const, mode: "caption" as const, caption: "温かい声。" } };

describe("the hub's requests to the voice server", () => {
  const before = process.env.NEF_VOICE_TOKEN;
  afterEach(() => {
    if (before === undefined) delete process.env.NEF_VOICE_TOKEN;
    else process.env.NEF_VOICE_TOKEN = before;
  });

  it("carry NEF_VOICE_TOKEN when it's set, the right type, and nothing a browser would send", async () => {
    const server = await recordingServer();
    try {
      process.env.NEF_VOICE_TOKEN = "voice-launch-secret";
      const cfg = { ...loadConfig(), speech: "qwen" as const, kokoroUrl: server.url };
      const voice = createVoice(cfg);
      await voice.speak("Hello.", "en", undefined, design);
      await voice.speakStream("Hello.", "en", undefined, design, () => undefined, () => undefined);
      await createTranscriber(cfg).transcribe(wav(), { prefer: "en", names: [] });
      const paths = server.seen.map((entry) => entry.path);
      assert.deepEqual(paths, ["/v1/audio/speech", "/v1/audio/stream", "/v1/audio/transcribe"]);
      for (const { path, headers } of server.seen) {
        assert.equal(headers["x-nef-voice-token"], "voice-launch-secret", path);
        assert.equal(headers.origin, undefined, path);
        assert.equal(headers["sec-fetch-site"], undefined, path);
        assert.equal(headers.host, server.url.replace("http://", ""), path);
      }
      assert.match(String(server.seen[0]!.headers["content-type"]), /^application\/json/);
      assert.match(String(server.seen[2]!.headers["content-type"]), /^audio\/wav/);
      // Without it (a voice server started by hand), no token header at all.
      delete process.env.NEF_VOICE_TOKEN;
      await voice.speak("Hello.", "en", undefined, design);
      assert.equal(server.seen.at(-1)!.headers["x-nef-voice-token"], undefined);
    } finally {
      await server.close();
    }
  });
});
