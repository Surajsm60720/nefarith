import { describe, expect, it } from "vitest";
import { composeFace, MoodMixer, RECIPES, type Mood } from "../moods.ts";
import { haruValues, restMouthFor, withBlush, type HaruPose } from "./haruParams.ts";
import { ArmLatch, ELLIE, MoodTracker, YURI, personaBlush, personaCrossed, personaFor, personaGaze, personaHead, withPersona } from "./personas.ts";

const REST: HaruPose = { headYaw: 0, headPitch: 0, eyeYaw: 0, eyePitch: 0, chin: 0, tilt: 0, turn: 0, lean: 0, arms: 0, breathe: 0, sway: 0, hop: 0, shiver: 0 };
const CLOSED = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };

/** Haru's values for a companion `at` seconds into a mood, with her persona applied as the stage does. */
function frame(agentId: string, mood: Mood, at = 5, intensity = 1) {
  const mixer = new MoodMixer(agentId);
  const tracker = new MoodTracker(agentId);
  mixer.set(mood, intensity, 0);
  tracker.set(mood, intensity, 0);
  const m = mixer.sample(at);
  const weights = tracker.weights(at);
  const persona = personaFor(agentId);
  const face = composeFace(m.face, { blink: 0, open: 0, visemes: CLOSED, laughPulse: 0 }, m.visemeScale);
  const blush = personaBlush(m.blush, persona, weights, tracker.live(at));
  const head = personaHead(persona, weights);
  const pose = { ...REST, chin: m.body.chin + head.chin, turn: m.body.turn + head.turn };
  const values = withPersona(withBlush(haruValues(face, pose, false, restMouthFor(agentId)), null, blush.blush, blush.face), persona, weights);
  return { values, blush: blush.blush, gaze: personaGaze(m.gaze, persona, weights), head };
}

describe("personas", () => {
  it("Ellie and Yuri have one; everyone else is untouched", () => {
    expect(personaFor("capella")).toBe(ELLIE);
    expect(personaFor("yuri")).toBe(YURI);
    for (const id of ["nef", "amethyst", "sonora"]) expect(personaFor(id)).toBeNull();
    const base = RECIPES.neutral.gaze;
    expect(personaGaze(base, null, { neutral: 1 })).toBe(base);
    expect(personaHead(null, {})).toEqual({ turn: 0, chin: 0 });
    expect(personaBlush(0.3, null, {}, null)).toEqual({ blush: 0.3, face: 0.5 });
  });
});

describe("Ellie at rest", () => {
  const rest = frame("capella", "neutral");

  it("folds her arms, chin up, head turned a little away", () => {
    expect(personaCrossed(ELLIE, "neutral", false)).toBe(true);
    expect(rest.head.chin).toBeGreaterThan(0.05);
    expect(rest.head.turn).toBeGreaterThan(0.08);
  });

  it("eyes mostly off to the side, peeking back (not steady contact)", () => {
    expect(rest.gaze.avert).toBeGreaterThan(0.5);
    expect(rest.gaze.headFollow).toBeLessThan(0.3);
  });

  it("a hmph: mouth corners down, brows lowered and angled, but not angry", () => {
    const angry = frame("capella", "angry");
    expect(rest.values.PARAM_MOUTH_FORM).toBeLessThan(0);
    expect(rest.values.PARAM_BROW_L_ANGLE).toBeLessThan(-0.2);
    expect(rest.values.PARAM_BROW_L_Y).toBeLessThan(0);
    expect(rest.values.PARAM_BROW_L_ANGLE).toBeGreaterThan(angry.values.PARAM_BROW_L_ANGLE);
    expect(rest.values.PARAM_TERE).toBe(0);
  });
});

describe("Ellie's moods", () => {
  it("tsundere is the strongest in the cast: sharper brows, a pout, more blush, looks away", () => {
    const ellie = frame("capella", "tsundere");
    for (const id of ["nef", "yuri", "amethyst", "sonora"]) {
      const other = frame(id, "tsundere");
      expect(ellie.values.PARAM_BROW_L_ANGLE, id).toBeLessThan(other.values.PARAM_BROW_L_ANGLE);
      expect(ellie.values.PARAM_MOUTH_FORM, id).toBeLessThan(other.values.PARAM_MOUTH_FORM);
      expect(ellie.blush, id).toBeGreaterThanOrEqual(other.blush);
      expect(ellie.gaze.avert, id).toBeGreaterThanOrEqual(other.gaze.avert);
    }
  });

  it("flustered blushes faster and fuller, with more of the Blushing face", () => {
    const early = frame("capella", "flustered", 0.05);
    const nefEarly = frame("nef", "flustered", 0.05);
    expect(early.blush).toBeGreaterThan(0.9);
    expect(early.blush).toBeGreaterThan(nefEarly.blush + 0.2);
    const tracker = new MoodTracker("capella");
    tracker.set("flustered", 1, 0);
    expect(personaBlush(0.5, ELLIE, tracker.weights(3), tracker.live(3)).face).toBeGreaterThan(0.8);
  });

  it("happy is a small reluctant smile she hides by looking away", () => {
    const ellie = frame("capella", "happy");
    const nef = frame("nef", "happy");
    expect(ellie.values.PARAM_MOUTH_FORM).toBeLessThan(nef.values.PARAM_MOUTH_FORM - 0.4);
    expect(ellie.gaze.avert).toBeGreaterThan(0.7);
    expect(ellie.head.turn).toBeGreaterThan(nef.head.turn);
    expect(ellie.blush).toBeGreaterThan(0.2);
  });

  it("a laugh slips out, then she catches herself (once)", () => {
    const tracker = new MoodTracker("capella");
    tracker.set("laughing", 0.9, 0);
    expect(tracker.due(ELLIE, 0.5)).toBeNull();
    expect(tracker.due(ELLIE, 1.2)).toEqual({ mood: "tsundere", intensity: 0.45 });
    expect(tracker.due(ELLIE, 2)).toBeNull();
    // Others laugh as long as the laugh lasts.
    const nef = new MoodTracker("nef");
    nef.set("laughing", 0.9, 0);
    expect(nef.due(personaFor("nef"), 5)).toBeNull();
  });

  it("arms stay folded except when scared or heartbroken", () => {
    for (const mood of ["tsundere", "flustered", "happy", "laughing", "jealous", "angry", "whisper"] as const) {
      expect(personaCrossed(ELLIE, mood, false), mood).toBe(true);
    }
    expect(personaCrossed(ELLIE, "scared", true)).toBe(false);
    expect(personaCrossed(ELLIE, "heartbroken", true)).toBe(false);
    // Without a persona the shared rule decides.
    expect(personaCrossed(null, "happy", false)).toBe(false);
  });
});

describe("MoodTracker", () => {
  it("weights rise with the mood and fall back to neutral after it's released", () => {
    const tr = new MoodTracker("capella");
    tr.set("happy", 1, 0);
    expect(tr.weights(0).neutral).toBeCloseTo(1);
    expect(tr.weights(3).happy).toBeGreaterThan(0.8);
    tr.set("neutral", 0, 3);
    expect(tr.weights(5).neutral).toBeGreaterThan(0.95);
    expect(tr.live(5)).toBeNull();
  });
});

describe("ArmLatch", () => {
  it("switches only after the new arm set has held, and starts where it's told", () => {
    const latch = new ArmLatch(0.35);
    expect(latch.update(true, 0)).toBe(true);
    expect(latch.update(false, 1)).toBe(true);
    expect(latch.update(false, 1.2)).toBe(true);
    expect(latch.update(false, 1.4)).toBe(false);
    // A flicker shorter than the hold never shows.
    expect(latch.update(true, 2)).toBe(false);
    expect(latch.update(false, 2.1)).toBe(false);
    expect(latch.update(false, 3)).toBe(false);
  });
});

describe("Yuri at rest", () => {
  it("soft half-lidded eyes, a gentle small smile, steady unhurried gaze", () => {
    const yuri = frame("yuri", "neutral");
    const nef = frame("nef", "neutral");
    expect(yuri.values.PARAM_EYE_L_OPEN).toBeLessThan(0.85);
    expect(yuri.values.PARAM_EYE_L_OPEN).toBeGreaterThan(0.6);
    expect(yuri.values.PARAM_MOUTH_FORM).toBeGreaterThan(nef.values.PARAM_MOUTH_FORM);
    expect(yuri.gaze.saccades).toBeLessThan(nef.gaze.saccades);
    expect(yuri.gaze.avert).toBeLessThan(0.2);
  });
});

