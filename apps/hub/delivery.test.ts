import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { loadAgents } from "./agents.ts";
import { loadConfig } from "./config.ts";
import { DELIVERY_TABLES, deliveryFor, deliveryTableName, designFor, segmentsFor } from "./delivery.ts";
import { MOODS } from "./mood.ts";
import { createSpeechJobs } from "./speech-job.ts";

describe("segmentsFor", () => {
  const agents = loadAgents(loadConfig().root);
  const capella = agents.get("capella")!;

  it("groups sentences by mood and carries each mood to the voice", () => {
    const sentences = JSON.stringify([
      { index: 0, emotion: "default", text: "Hmph.", charStart: 0 },
      { index: 1, emotion: "default", text: "Fine.", charStart: 6 },
      { index: 2, emotion: "bright", text: "Thanks, though.", charStart: 12 },
    ]);
    const segments = segmentsFor(capella, "en", "Hmph. Fine. Thanks, though.", sentences);
    assert.equal(segments.length, 2);
    assert.equal(segments[0]?.text, "Hmph. Fine.");
    assert.match(segments[1]?.instruct ?? "", /Flustered and pleased/);
  });

  it("falls back to the whole message when no sentences are stored", () => {
    const segments = segmentsFor(capella, "jp", "べ、別に。", null);
    assert.equal(segments.length, 1);
    assert.match(segments[0]?.instruct ?? "", /Japanese/);
  });

  it("gives every companion a distinct voice design", () => {
    const bases = [...agents.values()].map((agent) => agent.design.base);
    assert.equal(new Set(bases).size, bases.length);
  });
});

describe("mood delivery tables", () => {
  const agents = loadAgents(loadConfig().root);

  it("picks the table from NEF_MOOD_DELIVERY, tuned unless asked for classic", () => {
    assert.equal(deliveryTableName({}), "tuned");
    assert.equal(deliveryTableName({ NEF_MOOD_DELIVERY: " Classic " }), "classic");
    assert.equal(deliveryTableName({ NEF_MOOD_DELIVERY: "louder" }), "tuned");
  });

  it("keeps the classic table exactly as it was: pace and volume, no pitch", () => {
    const classic = DELIVERY_TABLES.classic.moods;
    assert.deepEqual(classic.happy, { tempo: 1.05, gain: 1, pitch: 0 });
    assert.deepEqual(classic.heartbroken, { tempo: 0.88, gain: 0.78, pitch: 0 });
    for (const mood of MOODS) assert.equal(classic[mood].pitch, 0, mood);
    assert.equal(DELIVERY_TABLES.classic.agents, undefined);
  });

  it("keeps the tuned table inside what the voice lab found clean", () => {
    for (const mood of MOODS) {
      for (const agent of agents.values()) {
        const d = deliveryFor({ mood, intensity: 1 }, agent.id, "tuned");
        // At most ~+2 dB: Qwen peaks near 0.5 and the speech server limits the rest.
        assert.ok(d.gain <= 1.25 && d.gain >= 0.4, `${mood} ${agent.id} gain ${d.gain}`);
        assert.ok(d.tempo >= 0.8 && d.tempo <= 1.2, `${mood} ${agent.id} tempo ${d.tempo}`);
        assert.ok(Math.abs(d.pitch) <= 2, `${mood} ${agent.id} pitch ${d.pitch}`);
      }
    }
    assert.deepEqual(deliveryFor({ mood: "neutral", intensity: 1 }, "nef", "tuned"), { tempo: 1, gain: 1, pitch: 0 });
  });

  it("makes every tuned mood a bigger change than the classic one", () => {
    const size = (d: { tempo: number; gain: number; pitch: number }) =>
      Math.abs(Math.log(d.tempo)) / 0.1 + Math.abs(20 * Math.log10(d.gain)) / 3 + Math.abs(d.pitch);
    for (const mood of MOODS.filter((m) => m !== "neutral")) {
      const tuned = deliveryFor({ mood, intensity: 1 }, "nef", "tuned");
      const classic = deliveryFor({ mood, intensity: 1 }, "nef", "classic");
      assert.ok(size(tuned) > size(classic), `${mood}: ${JSON.stringify(tuned)} vs ${JSON.stringify(classic)}`);
    }
  });

  it("scales the change with intensity", () => {
    const faint = deliveryFor({ mood: "happy", intensity: 0.1 }, "sonora", "tuned");
    const strong = deliveryFor({ mood: "happy", intensity: 1 }, "sonora", "tuned");
    assert.ok(Math.abs(faint.pitch) < Math.abs(strong.pitch) && faint.tempo < strong.tempo);
  });

  it("never pushes a companion's pitch toward her neighbour on the cast's pitch ladder", () => {
    const up = (id: string) => deliveryFor({ mood: "scared", intensity: 1 }, id, "tuned").pitch;
    const down = (id: string) => deliveryFor({ mood: "heartbroken", intensity: 1 }, id, "tuned").pitch;
    // Lab limits for keeping her speaker ID (docs/voice/mood-delivery.md).
    assert.ok(up("nef") <= 0.6 && up("yuri") <= 0.8, `${up("nef")} ${up("yuri")}`);
    assert.ok(down("amethyst") >= -0.5, String(down("amethyst")));
    assert.ok(up("sonora") >= up("nef"));
  });

  it("caches a reply's audio per mood table", () => {
    const nef = agents.get("nef")!;
    const jobs = createSpeechJobs({
      cfg: { speech: "qwen" },
      voice: {} as Parameters<typeof createSpeechJobs>[0]["voice"],
      speechCache: {} as Parameters<typeof createSpeechJobs>[0]["speechCache"],
    });
    const message = { id: "m1", content: "Hi.", sentences: null, mood: "happy", mood_intensity: 0.8 };
    const before = process.env.NEF_MOOD_DELIVERY;
    try {
      process.env.NEF_MOOD_DELIVERY = "classic";
      const classic = jobs.speechJob(message, nef, "en").key;
      process.env.NEF_MOOD_DELIVERY = "tuned";
      const tuned = jobs.speechJob(message, nef, "en").key;
      assert.notEqual(classic, tuned);
      assert.equal(jobs.speechJob({ ...message, mood: null }, nef, "en").key.includes("tuned"), false);
    } finally {
      if (before === undefined) delete process.env.NEF_MOOD_DELIVERY;
      else process.env.NEF_MOOD_DELIVERY = before;
    }
  });

  it("is never louder than her normal voice unless clearly angry or laughing", () => {
    for (const table of ["classic", "tuned"] as const) {
      for (const mood of MOODS) {
        for (const intensity of [0.2, 0.5, 0.59, 1]) {
          const { gain } = deliveryFor({ mood, intensity }, "sonora", table);
          if (gain > 1) assert.ok((mood === "angry" || mood === "laughing") && intensity >= 0.6, `${table} ${mood} ${intensity} gain ${gain}`);
        }
      }
    }
    assert.ok(deliveryFor({ mood: "angry", intensity: 0.9 }, "capella", "tuned").gain > 1);
    assert.equal(deliveryFor({ mood: "happy", intensity: 1 }, "sonora", "tuned").gain, 1);
  });
});

describe("Japanese voices", () => {
  const agents = loadAgents(loadConfig().root);

  it("sends each companion's picked Japanese voice with her design", () => {
    const mode = (id: string) => {
      const ja = designFor(agents.get(id as never)!).ja;
      return ja?.engine === "irodori" ? ja.mode : ja?.engine;
    };
    for (const id of ["yuri", "capella", "sonora"]) assert.equal(mode(id), "caption", id);
    for (const id of ["nef", "amethyst"]) assert.equal(mode(id), "clone", id);
  });

  it("caches Japanese audio by her Japanese voice, and English by her English design", () => {
    const jobs = createSpeechJobs({ cfg: { speech: "qwen" }, voice: {} as never, speechCache: {} as never });
    const yuri = agents.get("yuri")!;
    const msg = (content: string) => ({ id: "m1", content, sentences: null, mood: null, mood_intensity: null });
    const jp = jobs.speechJob(msg("急がなくていい。"), yuri, "jp").key;
    const en = jobs.speechJob(msg("Take your time."), yuri, "en").key;
    const recaptioned = { ...yuri, design: { ...yuri.design, ja: { ...yuri.design.ja, caption: "落ち着いた声。" } } };
    assert.notEqual(jobs.speechJob(msg("急がなくていい。"), recaptioned, "jp").key, jp);
    assert.equal(jobs.speechJob(msg("Take your time."), recaptioned, "en").key, en);
    const redesigned = { ...yuri, design: { ...yuri.design, base: "A calm voice." } };
    assert.notEqual(jobs.speechJob(msg("Take your time."), redesigned, "en").key, en);
    assert.equal(jobs.speechJob(msg("急がなくていい。"), redesigned, "jp").key, jp);
  });
});
