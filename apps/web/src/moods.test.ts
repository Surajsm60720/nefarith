import { describe, expect, it } from "vitest";
import { GazeController } from "./gaze.ts";
import {
  composeFace,
  envelopeAt,
  FACE_MORPHS,
  intensityScale,
  isMood,
  MIN_VISEME_SCALE,
  MOODS,
  MoodMixer,
  RECIPES,
  recipeFor,
  type FaceMorph,
} from "./moods.ts";
import { clearStageMood, resetStageMoods, setStageMood, stageMoodAge, stageMoodFor } from "./stageMood.ts";

const NO_SPEECH = { blink: 0, open: 0, visemes: { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 }, laughPulse: 0 };

function faceOf(entries: Partial<Record<FaceMorph, number>>): Record<FaceMorph, number> {
  const face = {} as Record<FaceMorph, number>;
  for (const name of FACE_MORPHS) face[name] = entries[name] ?? 0;
  return face;
}

/** Sample a mood held for `seconds` on a companion. */
function held(mood: (typeof MOODS)[number], intensity = 1, seconds = 3, agent = "nef") {
  const mixer = new MoodMixer(agent);
  mixer.set(mood, intensity, 0);
  return mixer.sample(seconds);
}

describe("mood contract", () => {
  it("knows exactly the agreed moods", () => {
    expect([...MOODS]).toEqual([
      "neutral",
      "happy",
      "laughing",
      "tsundere",
      "flustered",
      "jealous",
      "angry",
      "heartbroken",
      "scared",
      "whisper",
    ]);
    expect(isMood("tsundere")).toBe(true);
    expect(isMood("bright")).toBe(false);
    expect(isMood(3)).toBe(false);
  });

  it("only uses shapes the stage maps onto Live2D", () => {
    for (const mood of MOODS) {
      for (const name of Object.keys(RECIPES[mood].face)) expect(FACE_MORPHS).toContain(name);
    }
  });
});

describe("recipes read as their mood", () => {
  it("each non-neutral mood moves the face", () => {
    for (const mood of MOODS.filter((m) => m !== "neutral")) {
      const frame = held(mood);
      const total = FACE_MORPHS.reduce((sum, name) => sum + frame.face[name], 0);
      expect(total, mood).toBeGreaterThan(1);
    }
    const calm = held("neutral");
    expect(FACE_MORPHS.every((name) => calm.face[name] === 0)).toBe(true);
  });

  it("laughing shuts the eyes into arcs; happy keeps them open", () => {
    expect(held("laughing", 0.6, 1).face.EYE_Joy).toBe(1);
    expect(held("happy").face.EYE_Joy).toBe(0);
  });

  it("blush and tears go where they belong", () => {
    expect(held("flustered").blush).toBeGreaterThan(0.8);
    expect(held("tsundere", 1, 3, "capella").blush).toBeGreaterThan(held("tsundere", 1, 3, "nef").blush);
    expect(held("heartbroken").tears).toBeGreaterThan(0.8);
    expect(held("heartbroken", 0.3).tears).toBeLessThan(0.35);
    expect(held("angry").tears).toBe(0);
  });

  it("looks away when flustered, tsundere, or jealous; holds contact when angry or whispering", () => {
    for (const mood of ["flustered", "tsundere", "jealous"] as const) expect(held(mood).gaze.avert, mood).toBeGreaterThan(0.5);
    for (const mood of ["angry", "whisper"] as const) expect(held(mood).gaze.avert, mood).toBeLessThan(0.1);
    // Jealous side-eye: eyes move, the head barely does.
    expect(held("jealous").gaze.headFollow).toBeLessThan(held("tsundere").gaze.headFollow);
  });

  it("leans in to whisper, back when scared, and bounces only when laughing", () => {
    expect(held("whisper").body.lean).toBeGreaterThan(0);
    expect(held("scared").body.lean).toBeLessThan(0);
    expect(held("laughing", 1, 0.5).laugh).toBeGreaterThan(0.5);
    expect(held("laughing", 1, 8).laugh).toBeLessThan(0.05);
    expect(held("happy").laugh).toBe(0);
  });

  it("gives companions their own flavour", () => {
    expect(recipeFor("tsundere", "capella").body.chin).toBeGreaterThan(recipeFor("tsundere", "nef").body.chin);
    expect(recipeFor("flustered", "amethyst").body.chin).toBeLessThan(recipeFor("flustered", "nef").body.chin);
    expect(recipeFor("laughing", "sonora").body.bounce).toBeGreaterThan(recipeFor("laughing", "yuri").body.bounce);
    expect(recipeFor("angry", "unknown")).toBe(RECIPES.angry);
  });
});

describe("intensity and timing", () => {
  it("scales with intensity but still shows a little", () => {
    expect(intensityScale(0)).toBe(0);
    expect(intensityScale(0.1)).toBeGreaterThan(0.4);
    expect(intensityScale(1)).toBe(1);
    expect(intensityScale(2)).toBe(1);
    expect(held("angry", 0.3).face.BRW_Angry).toBeLessThan(held("angry", 1).face.BRW_Angry);
  });

  it("rises fast, overshoots, then settles", () => {
    const env = RECIPES.scared.envelope;
    expect(envelopeAt(env, 0)).toBe(0);
    expect(envelopeAt(env, env.attack)).toBeCloseTo(env.peak);
    expect(envelopeAt(env, 10)).toBeCloseTo(env.sustain, 3);
    expect(envelopeAt(env, env.attack / 2)).toBeLessThan(envelopeAt(env, env.attack));
  });

  it("reacts within a frame or two of a mood arriving", () => {
    const mixer = new MoodMixer("nef");
    mixer.set("angry", 1, 0);
    expect(mixer.sample(0.05).face.BRW_Angry).toBeGreaterThan(0.05);
  });

  it("cross-fades to a new mood and drops the old one", () => {
    const mixer = new MoodMixer("nef");
    mixer.set("angry", 1, 0);
    mixer.set("happy", 1, 2);
    const mid = mixer.sample(2.1);
    expect(mid.face.BRW_Angry).toBeGreaterThan(0);
    const later = mixer.sample(4);
    expect(later.face.BRW_Angry).toBe(0);
    expect(later.dominant).toBe("happy");
    expect(mixer.current).toEqual({ mood: "happy", intensity: 1 });
  });

  it("neutral releases whatever was showing", () => {
    const mixer = new MoodMixer("nef");
    mixer.set("heartbroken", 1, 0);
    mixer.set("neutral", 1, 3);
    const after = mixer.sample(5);
    expect(after.tears).toBe(0);
    expect(after.face.BRW_Sorrow).toBe(0);
    expect(after.gaze.avert).toBeGreaterThan(0);
  });

  it("a provisional mood refined by the final one glides instead of popping", () => {
    // The hub sends a quick keyword guess, then the real read with her first word.
    const maxStep = (mixer: MoodMixer, from: number, to: number) => {
      let last = mixer.sample(from).face.BRW_Angry;
      let worst = 0;
      for (let t = from + 1 / 120; t <= to; t += 1 / 120) {
        const now = mixer.sample(t).face.BRW_Angry;
        worst = Math.max(worst, Math.abs(now - last));
        last = now;
      }
      return worst;
    };
    for (const [first, second] of [[0.4, 0.9], [0.9, 0.3]] as const) {
      // Refined after the onset: no 120 Hz frame jumps more than a few percent.
      const late = new MoodMixer("nef");
      late.set("angry", first, 0);
      late.sample(0.5);
      late.set("angry", second, 0.5);
      expect(maxStep(late, 0.5, 1.2), `${first}->${second} late`).toBeLessThan(0.05);
      // Refined during the onset: no steeper than a plain onset straight to the final level.
      const early = new MoodMixer("nef");
      early.set("angry", first, 0);
      early.sample(0.008);
      early.set("angry", second, 0.008);
      const plain = new MoodMixer("nef");
      plain.set("angry", Math.max(first, second), 0);
      expect(maxStep(early, 0, 0.6)).toBeLessThanOrEqual(maxStep(plain, 0, 0.6) * 1.05);
    }
  });

  it("a retune keeps the reaction's onset running (no restart)", () => {
    const mixer = new MoodMixer("nef");
    mixer.set("scared", 0.5, 0);
    mixer.set("scared", 0.6, 0.05);
    const a = new MoodMixer("nef");
    a.set("scared", 0.6, 0);
    // Half a second in, both are past the onset and nearly the same.
    expect(Math.abs(mixer.sample(0.5).face.EYE_Surprised - a.sample(0.5).face.EYE_Surprised)).toBeLessThan(0.02);
  });

  it("an old mood resumes settled: no onset overshoot, tears already flowing", () => {
    const fresh = new MoodMixer("nef");
    fresh.set("heartbroken", 1, 10);
    const resumed = new MoodMixer("nef");
    resumed.set("heartbroken", 1, 10, 30);
    expect(fresh.sample(10.05).tears).toBeLessThan(0.2);
    expect(resumed.sample(10.05).tears).toBeGreaterThan(0.9);
    expect(resumed.sample(10.05).face.BRW_Sorrow).toBeCloseTo(resumed.sample(20).face.BRW_Sorrow, 5);
  });

  it("re-sending the same mood retunes without restarting from zero", () => {
    const mixer = new MoodMixer("nef");
    mixer.set("happy", 1, 0);
    const before = mixer.sample(3).face.MTH_Fun;
    mixer.set("happy", 0.4, 3);
    const right = mixer.sample(3.01).face.MTH_Fun;
    expect(right).toBeGreaterThan(0.3);
    expect(mixer.sample(8).face.MTH_Fun).toBeLessThan(before);
  });
});

describe("composeFace priorities", () => {
  it("blink only fills what the mood leaves open", () => {
    const halfLidded = composeFace(faceOf({ EYE_Close: 0.4 }), { ...NO_SPEECH, blink: 1 });
    expect(halfLidded.blink).toBeCloseTo(0.6);
    expect(halfLidded.morphs.EYE_Close + halfLidded.blink).toBeLessThanOrEqual(1 + 1e-9);
    const shut = composeFace(faceOf({ EYE_Joy: 1 }), { ...NO_SPEECH, blink: 1 });
    expect(shut.blink).toBe(0);
  });

  it("wide eyes give way to a blink", () => {
    const out = composeFace(faceOf({ EYE_Spread: 0.8 }), { ...NO_SPEECH, blink: 1 });
    expect(out.morphs.EYE_Spread).toBe(0);
    expect(out.blink).toBe(1);
  });

  it("lip sync owns the open mouth; smiles survive partly, small mouths not at all", () => {
    const face = faceOf({ MTH_Fun: 1, MTH_Small: 1, MTH_U: 1, BRW_Angry: 1 });
    const talking = composeFace(face, { ...NO_SPEECH, open: 1, visemes: { aa: 1, ih: 0, ou: 0, ee: 0, oh: 0 } });
    expect(talking.morphs.MTH_Fun).toBeCloseTo(0.5);
    expect(talking.morphs.MTH_Small).toBe(0);
    expect(talking.morphs.MTH_U).toBe(0);
    expect(talking.morphs.BRW_Angry).toBe(1);
    expect(talking.visemes.aa).toBe(1);
    const quiet = composeFace(face, NO_SPEECH);
    expect(quiet.morphs.MTH_Small).toBe(1);
  });

  it("a soft mood trims only the widest opening, never below the lip-sync floor", () => {
    // Even a scale below the floor keeps 85% at full open, and mid openings almost whole.
    const out = composeFace(faceOf({}), { ...NO_SPEECH, open: 1, visemes: { aa: 1, ih: 0, ou: 0, ee: 0, oh: 0.5 } }, 0.3);
    expect(out.visemes.aa).toBeCloseTo(MIN_VISEME_SCALE);
    expect(out.visemes.oh).toBeGreaterThan(0.5 * 0.92);
    const whisper = composeFace(faceOf({}), { ...NO_SPEECH, open: 1, visemes: { aa: 1, ih: 0, ou: 0, ee: 0, oh: 0 } }, RECIPES.whisper.visemeScale);
    expect(whisper.visemes.aa).toBeGreaterThanOrEqual(MIN_VISEME_SCALE);
    expect(whisper.visemes.aa).toBeLessThan(1);
  });

  it("the laugh's ha-ha opens the mouth only when she isn't talking", () => {
    expect(composeFace(faceOf({}), { ...NO_SPEECH, laughPulse: 1 }).visemes.aa).toBeGreaterThan(0.3);
    const talking = composeFace(faceOf({}), { ...NO_SPEECH, open: 0.5, laughPulse: 1, visemes: { aa: 0.1, ih: 0, ou: 0, ee: 0, oh: 0 } });
    expect(talking.visemes.aa).toBeCloseTo(0.1);
  });
});

describe("gaze", () => {
  /** A repeatable random source. */
  function seeded(seed = 7) {
    let x = seed;
    return () => {
      x = (x * 16807) % 2147483647;
      return x / 2147483647;
    };
  }

  function awayShare(avert: number, headFollow = 0.4) {
    const eyes = new GazeController(seeded());
    const gaze = { avert, awayYaw: 0.4, awayPitch: 0, headFollow, saccades: 1 };
    let away = 0;
    let blinks = 0;
    const steps = 60 * 120;
    for (let i = 0; i < steps; i += 1) {
      const out = eyes.update(i / 60, 1 / 60, gaze);
      if (Math.abs(out.eyeYaw) > 0.2) away += 1;
      if (out.blink) blinks += 1;
    }
    return { away: away / steps, blinks };
  }

  it("holds eye contact most of the time by default", () => {
    expect(awayShare(0.12).away).toBeLessThan(0.3);
  });

  it("looks away most of the time when the mood wants it", () => {
    expect(awayShare(0.85).away).toBeGreaterThan(0.5);
  });

  it("blinks with big gaze shifts", () => {
    expect(awayShare(0.85).blinks).toBeGreaterThan(5);
  });

  it("a new avoiding mood looks away at once; an open one keeps contact", () => {
    for (const [avert, away] of [[0.85, true], [0.1, false]] as const) {
      const eyes = new GazeController(() => 0.99);
      const gaze = { avert, awayYaw: 0.5, awayPitch: 0, headFollow: 0.3, saccades: 0 };
      eyes.update(5, 1 / 60, gaze);
      eyes.react(5);
      let out = eyes.update(5.2, 1 / 60, gaze);
      for (let i = 0; i < 20; i += 1) out = eyes.update(5.2 + i / 60, 1 / 60, gaze);
      expect(Math.abs(out.eyeYaw) > 0.3, String(avert)).toBe(away);
    }
  });

  it("side-eye moves the eyes, not the head", () => {
    const eyes = new GazeController(() => 0.01);
    const gaze = { avert: 0.95, awayYaw: 0.5, awayPitch: 0, headFollow: 0.1, saccades: 0 };
    let out = eyes.update(0, 1 / 60, gaze);
    for (let i = 1; i < 240; i += 1) out = eyes.update(1.5 + i / 60, 1 / 60, gaze);
    expect(Math.abs(out.eyeYaw)).toBeGreaterThan(0.3);
    expect(Math.abs(out.headYaw)).toBeLessThan(0.08);
  });
});

describe("stage mood store", () => {
  it("takes the SSE payload and stored messages, rejects junk", () => {
    clearStageMood();
    expect(setStageMood({ agentId: "capella", mood: "tsundere", intensity: 0.9 })).toBe(true);
    expect(stageMoodFor("capella")).toMatchObject({ mood: "tsundere", intensity: 0.9 });
    expect(setStageMood({ agent_id: "nef", mood: "happy", mood_intensity: 2 })).toBe(true);
    expect(stageMoodFor("nef")?.intensity).toBe(1);
    expect(setStageMood({ agentId: "nef", mood: "bright" })).toBe(false);
    expect(setStageMood({ mood: "happy" })).toBe(false);
    expect(stageMoodFor("nef")?.mood).toBe("happy");
    const before = stageMoodFor("nef")!.seq;
    setStageMood({ agentId: "nef", mood: "happy", intensity: 0.5 });
    expect(stageMoodFor("nef")!.seq).toBeGreaterThan(before);
    clearStageMood("nef");
    expect(stageMoodFor("nef")).toBeNull();
    expect(stageMoodFor("capella")).not.toBeNull();
  });

  it("ages moods: live ones are new, stored ones keep their time", () => {
    clearStageMood();
    setStageMood({ agentId: "nef", mood: "happy", intensity: 0.5 });
    expect(stageMoodAge(stageMoodFor("nef")!)).toBeLessThan(1);
    setStageMood({ agent_id: "yuri", mood: "whisper", mood_intensity: 0.5, created_at: new Date(Date.now() - 60_000).toISOString() });
    expect(stageMoodAge(stageMoodFor("yuri")!)).toBeGreaterThan(55);
    setStageMood({ agent_id: "sonora", mood: "happy", created_at: "not a date" });
    expect(stageMoodAge(stageMoodFor("sonora")!)).toBeLessThan(1);
  });

  it("opening a thread drops other threads' moods and takes each companion's newest reply", () => {
    clearStageMood();
    setStageMood({ agentId: "amethyst", mood: "flustered", intensity: 1 });
    resetStageMoods([
      { role: "assistant", agent_id: "capella", mood: "angry", mood_intensity: 0.4 },
      { role: "user", agent_id: "capella", mood: "happy" },
      { role: "assistant", agent_id: "nef", mood: "happy", mood_intensity: 0.6 },
      { role: "assistant", agent_id: "capella", mood: "tsundere", mood_intensity: 0.8 },
      { role: "assistant", agent_id: "nef" },
    ]);
    expect(stageMoodFor("amethyst")).toBeNull();
    expect(stageMoodFor("capella")).toMatchObject({ mood: "tsundere", intensity: 0.8 });
    // Nef's newest reply predates moods: she falls back to its emotion, not an older mood.
    expect(stageMoodFor("nef")).toBeNull();
  });
});
