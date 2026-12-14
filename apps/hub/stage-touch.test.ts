import Fastify from "fastify";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AGENT_IDS, loadAgents } from "./agents.ts";
import { createSpeechCache } from "./speech-cache.ts";
import type { SpeechJobs } from "./speech-job.ts";
import {
  parseTouchClipId,
  registerStageTouchRoutes,
  touchClipId,
  touchLevel,
  touchLines,
  TouchLinePicker,
  TOUCH_KINDS,
} from "./stage-touch.ts";
import { TOUCH_LEVELS, TOUCH_LINES } from "./stage-touch-lines.ts";
import { isMostlyJapanese } from "./turn-context.ts";

const agents = loadAgents(resolve(import.meta.dirname, "../.."));

/** A speech path that "renders" the text itself and counts renders. */
function fakeSpeech(fail = false) {
  const rendered: string[] = [];
  const speech = {
    speechJob: (message: { id: string; content: string }, agent: { id: string }) => ({
      locale: isMostlyJapanese(message.content) ? "jp" : "en",
      key: `${message.id}:${agent.id}`,
      speak: async (text: string) => {
        rendered.push(text);
        if (fail) throw Object.assign(new Error("voice down"), { speech: { status: 503, message: "Voices are still starting" } });
        return { audio: Buffer.from(text), contentType: "audio/wav", wallMs: 1, voiceId: agent.id, chars: text.length };
      },
    }),
    prepareSpeech: () => undefined,
  } as unknown as SpeechJobs;
  return { speech, rendered };
}

async function makeApp(options: { fail?: boolean; locale?: "en" | "jp" } = {}) {
  const app = Fastify();
  const { speech, rendered } = fakeSpeech(options.fail);
  const speechCache = createSpeechCache();
  registerStageTouchRoutes(app, { agents, speech, speechCache, houseLocale: () => options.locale ?? "en", random: () => 0.3 });
  await app.ready();
  return { app, rendered, speechCache };
}

const settle = () => new Promise((r) => setTimeout(r, 20));

describe("touch lines", () => {
  it("has lines for every companion, kind and level, in English and Japanese", () => {
    for (const id of AGENT_IDS) {
      for (const kind of TOUCH_KINDS) {
        expect(TOUCH_LINES[id][kind]).toHaveLength(TOUCH_LEVELS[kind]);
        for (let level = 1; level <= TOUCH_LEVELS[kind]; level += 1) {
          const lines = touchLines(id, kind, level);
          expect(lines.length, `${id} ${kind} ${level}`).toBeGreaterThanOrEqual(3);
          for (const [en, ja] of lines) {
            expect(en.length).toBeLessThan(60);
            expect(isMostlyJapanese(en)).toBe(false);
            expect(isMostlyJapanese(ja), ja).toBe(true);
            // Spoken aloud: no stage directions or emoji.
            expect(en + ja).not.toMatch(/[*\p{Extended_Pictographic}]/u);
          }
        }
      }
    }
  });

  it("never says her own name about herself", () => {
    for (const id of AGENT_IDS) {
      const agent = agents.get(id)!;
      const all = TOUCH_KINDS.flatMap((kind) => TOUCH_LINES[id][kind].flat().map(([en]) => en)).join(" ");
      expect(all).not.toContain(agent.displayName);
      expect(all).not.toContain(agent.shortName);
    }
  });

  it("clamps levels to the kind's top level and refuses nonsense", () => {
    expect(touchLevel("pat", "5")).toBe(3);
    expect(touchLevel("drag", "2")).toBe(1);
    expect(touchLevel("face", "0")).toBeNull();
    expect(touchLevel("face", "x")).toBeNull();
  });

  it("round-trips clip ids and refuses ones that point at no line", () => {
    const clip = { agentId: "capella", kind: "chest", level: 2, index: 1, locale: "jp" } as const;
    expect(parseTouchClipId(touchClipId(clip))).toEqual(clip);
    expect(parseTouchClipId("capella.chest.2.99.jp")).toBeNull();
    expect(parseTouchClipId("capella.chest.7.0.jp")).toBeNull();
    expect(parseTouchClipId("someone.chest.1.0.en")).toBeNull();
    expect(parseTouchClipId("capella.kiss.1.0.en")).toBeNull();
    expect(parseTouchClipId("../../etc")).toBeNull();
  });
});

describe("TouchLinePicker", () => {
  it("goes through every line before repeating, and never repeats back to back", () => {
    let seed = 1;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const picker = new TouchLinePicker(random);
    const seen: number[] = [];
    for (let i = 0; i < 40; i += 1) seen.push(picker.next("k", 4));
    for (let start = 0; start < 40; start += 4) expect(new Set(seen.slice(start, start + 4)).size).toBe(4);
    for (let i = 1; i < seen.length; i += 1) expect(seen[i]).not.toBe(seen[i - 1]);
  });

  it("peeks at the line that comes next", () => {
    const picker = new TouchLinePicker(() => 0.5);
    const next = picker.peek("k", 3);
    expect(picker.next("k", 3)).toBe(next);
  });
});

describe("touch routes", () => {
  it("answers with her line and a clip, and starts rendering it and the next one", async () => {
    const { app, rendered } = await makeApp();
    const res = await app.inject({ method: "GET", url: "/api/stage/touch/nef/pat/1/en" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(touchLines("nef", "pat", 1).map(([en]) => en)).toContain(body.line);
    expect(body.gloss).toBeNull();
    expect(body.clip).toMatch(/^\/api\/stage\/touch-clip\/nef\.pat\.1\.\d\.en$/);
    await settle();
    // Her line, the next pat line, and one first-level line of each other kind (the warm-up).
    expect(rendered[0]).toBe(body.line);
    expect(rendered.length).toBeGreaterThanOrEqual(2);
    expect(rendered.length).toBeLessThanOrEqual(2 + TOUCH_KINDS.length);
    const clip = await app.inject({ method: "GET", url: body.clip });
    expect(clip.statusCode).toBe(200);
    expect(clip.headers["content-type"]).toBe("audio/wav");
    expect(decodeURIComponent(String(clip.headers["x-nef-clip-text"]))).toBe(body.line);
    expect(clip.headers["x-nef-speech-cache"]).toBe("hit");
    await app.close();
  });

  it("speaks Japanese with the English as a gloss, and follows the house language for auto", async () => {
    const { app } = await makeApp({ locale: "jp" });
    const res = await app.inject({ method: "GET", url: "/api/stage/touch/amethyst/chest/2/auto" });
    const body = res.json();
    expect(body.locale).toBe("jp");
    const pair = touchLines("amethyst", "chest", 2).find(([, ja]) => ja === body.line);
    expect(pair).toBeDefined();
    expect(body.gloss).toBe(pair![0]);
    await app.close();
  });

  it("never gives the same line twice in a row", async () => {
    const { app } = await makeApp();
    let last = "";
    for (let i = 0; i < 12; i += 1) {
      const body = (await app.inject({ method: "GET", url: "/api/stage/touch/sonora/belly/1/en" })).json();
      expect(body.line).not.toBe(last);
      last = body.line;
    }
    await app.close();
  });

  it("refuses unknown companions, kinds and levels", async () => {
    const { app } = await makeApp();
    expect((await app.inject({ method: "GET", url: "/api/stage/touch/bob/pat/1/en" })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/stage/touch/nef/kiss/1/en" })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/stage/touch/nef/pat/0/en" })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/stage/touch-clip/nef.pat.1.99.en" })).statusCode).toBe(404);
    await app.close();
  });

  it("still gives the line when the voice is down; the clip says it failed", async () => {
    const { app } = await makeApp({ fail: true });
    const body = (await app.inject({ method: "GET", url: "/api/stage/touch/yuri/drag/1/en" })).json();
    expect(body.line).toBeTruthy();
    const clip = await app.inject({ method: "GET", url: body.clip });
    expect(clip.statusCode).toBe(502);
    expect(clip.headers["x-nef-clip-failed"]).toBe("1");
    await app.close();
  });

  it("logs where each clip came from and how long it took", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const { app } = await makeApp();
      const body = (await app.inject({ method: "GET", url: "/api/stage/touch/nef/face/1/en" })).json();
      const id = body.clip.split("/").pop();
      await app.inject({ method: "GET", url: body.clip });
      await app.inject({ method: "GET", url: body.clip });
      const lines = log.mock.calls.map((call) => String(call[0]));
      expect(lines).toContain(`[stage] touch nef face 1 line ${id} from mac`);
      // The line request starts her voice: the first ask waits on that render, the next is from memory.
      expect(lines.some((line) => new RegExp(`^\\[stage\\] clip ${id} (rendering, waited|memory) \\d+ms from mac$`).test(line))).toBe(true);
      expect(lines.some((line) => new RegExp(`^\\[stage\\] clip ${id} memory \\d+ms from mac$`).test(line))).toBe(true);
      await app.close();
    } finally {
      log.mockRestore();
    }
  });

  it("keeps and logs what became of each line on the device", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const { app } = await makeApp();
      const since = Date.now();
      const post = (payload: unknown) => app.inject({ method: "POST", url: "/api/stage/touch-result", payload: payload as object });
      expect((await post({ clip: "/api/stage/touch-clip/nef.pat.1.0.en", outcome: "played", via: "app", ms: 1200 })).statusCode).toBe(200);
      expect((await post({ outcome: "skipped", reason: "she's answering" })).statusCode).toBe(200);
      expect((await post({ clip: "nef.arm.1.0.en", outcome: "failed", reason: "no sound" })).statusCode).toBe(200);
      expect((await post({ outcome: "maybe" })).statusCode).toBe(400);
      expect((await post({ clip: "nef.face.1.0.en\n[stage] forged", outcome: "failed", reason: "a\u001b[2Jb" })).statusCode).toBe(200);
      const lines = log.mock.calls.map((call) => String(call[0]));
      expect(lines).toContain("[stage] touch result played nef.pat.1.0.en via app from mac 1200ms");
      expect(lines).toContain("[stage] touch result skipped: she's answering (no line) via page from mac");
      expect(lines).toContain("[stage] touch result failed: a [2Jb nef.face.1.0.en [stage] forged via page from mac");
      const got = (await app.inject({ method: "GET", url: `/api/stage/touch-results?since=${since}` })).json();
      expect(got.counts).toEqual({ played: 1, skipped: 1, failed: 2 });
      expect(got.results[0]).toMatchObject({ clip: "nef.pat.1.0.en", outcome: "played", via: "app", from: "mac" });
      const later = (await app.inject({ method: "GET", url: `/api/stage/touch-results?since=${Date.now() + 1000}` })).json();
      expect(later.counts).toEqual({ played: 0, skipped: 0, failed: 0 });
      await app.close();
    } finally {
      log.mockRestore();
    }
  });
});
