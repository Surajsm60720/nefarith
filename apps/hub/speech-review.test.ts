import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { AGENT_IDS, loadAgents } from "./agents.ts";
import { loadConfig } from "./config.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createSpeechDisk } from "./speech-disk.ts";
import { createSpeechJobs } from "./speech-job.ts";
import { createTouchPrerender, type PrerenderDeps } from "./touch-prerender.ts";
import { createVoice, SPEECH_STOPPED, type SpeechResult } from "./voice.ts";

/** Review of the touch-voice work (13 Dec): each defect it found, kept fixed. */
const dir = mkdtempSync(join(tmpdir(), "nef-speech-review-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cfg = loadConfig();
const agents = loadAgents(cfg.root);
const nef = agents.get("nef")!;
const jobs = () =>
  createSpeechJobs({ cfg: { speech: "qwen" }, voice: createVoice({ ...cfg, kokoroUrl: "http://127.0.0.1:59999" }), speechCache: createSpeechCache() });
const stopped = () => Object.assign(new Error(SPEECH_STOPPED.message), { speech: SPEECH_STOPPED });
const clip = (): SpeechResult => ({ audio: Buffer.from("RIFF"), contentType: "audio/wav", voiceId: "qwen-design", chars: 3, wallMs: 1 }) as SpeechResult;

describe("touch voices, after review", () => {
  it("keys a kept clip by its words: an edited line never replays the old audio", () => {
    const speech = jobs();
    const one = speech.speechJob({ id: "touch.nef.head.1.0.en", content: "Hey, that tickles.", sentences: null }, nef, "en");
    const edited = speech.speechJob({ id: "touch.nef.head.1.0.en", content: "Hey! That tickles.", sentences: null }, nef, "en");
    expect(one.key).not.toBe(edited.key);
    expect(one.key.startsWith("touch.nef.head.1.0.en:en:")).toBe(true);
  });

  it("counts hearing them as live work, so a background render gives way", async () => {
    const speech = jobs();
    let told = 0;
    speech.onLive(() => (told += 1));
    let during = true;
    await speech.live(async () => {
      during = speech.liveIdle(0);
    });
    expect(during).toBe(false);
    expect(told).toBe(1);
  });

  it("sees live speech that starts while /health is asked, and renders nothing", async () => {
    const listeners = new Set<() => void>();
    let idle = true;
    let rendered = 0;
    const deps: PrerenderDeps = {
      agents: AGENT_IDS,
      houseLocale: () => "en",
      engine: () => "qwen",
      loadedModel: async () => {
        // A reply starts speaking while the voice server is asked what it holds.
        idle = false;
        for (const listener of listeners) listener();
        return "qwen";
      },
      idle: () => idle,
      cached: () => false,
      render: async () => {
        rendered += 1;
      },
      onLive: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      room: () => ({ used: 0, max: 512 * 1024 * 1024 }),
    };
    const result = await createTouchPrerender(deps).pass();
    expect(result.result).toBe("busy");
    expect(rendered).toBe(0);
    expect(listeners.size).toBe(0);
  });

  it("a background render that gave way leaves no error, and a touch waiting on it renders it itself", async () => {
    const cache = createSpeechCache();
    let background!: () => void;
    const held = new Promise<void>((resolve) => (background = resolve));
    const first = cache.getOrSpeak("touch.k", "hi", async () => {
      await held;
      throw stopped();
    });
    const waiting = cache.getOrSpeak("touch.k", "hi", async () => clip());
    background();
    await expect(first).rejects.toThrow(SPEECH_STOPPED.message);
    expect((await waiting).voiceId).toBe("qwen-design");
    const other = cache.getOrSpeak("touch.j", "hi", async () => {
      throw stopped();
    });
    await expect(other).rejects.toThrow();
    expect(cache.status("touch.j").status).toBe("idle");
  });

  it("clears temp files a cut-off write left behind, at start", () => {
    const folder = join(dir, "clips");
    createSpeechDisk({ dir: folder, maxBytes: () => 1 << 20 }).put("touch.a", clip());
    writeFileSync(join(folder, "abc.clip.123.tmp"), "half");
    createSpeechDisk({ dir: folder, maxBytes: () => 1 << 20 });
    expect(readdirSync(folder).some((name) => name.endsWith(".tmp"))).toBe(false);
    expect(existsSync(folder)).toBe(true);
  });
});
