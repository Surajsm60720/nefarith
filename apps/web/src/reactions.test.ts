/**
 * Limits that keep every mood reading as a person, not a glitch, on every
 * companion: lip sync stays readable, a startle is brief, eyes never close to
 * slits, and nothing in the posture oscillates while a mood is held.
 */
import { describe, expect, it } from "vitest";
import { GazeController } from "./gaze.ts";
import { haruValues, REST_MOUTH, restMouthFor, type HaruPose } from "./live2d/haruParams.ts";
import { composeFace, MIN_VISEME_SCALE, MOODS, MoodMixer, STARTLE_SECONDS, startleAt, type Mood } from "./moods.ts";

const CAST = ["nef", "yuri", "capella", "amethyst", "sonora"];
const CRISIS: Mood[] = ["scared", "heartbroken", "whisper"];
const CLOSED = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
const POSE: HaruPose = { headYaw: 0, headPitch: 0, eyeYaw: 0, eyePitch: 0, chin: 0, tilt: 0, turn: 0, lean: 0, breathe: 0, sway: 0, hop: 0, startle: 0 };

function mixerFor(mood: Mood, agent: string, intensity = 1) {
  const mixer = new MoodMixer(agent);
  mixer.set(mood, intensity, 0);
  return mixer;
}

/** Mouth opening the stage shows for a jaw sweep 0..1 on an "aa", at time t of the mood. */
function mouthSweep(mood: Mood, agent: string, t: number, talk = 1, jaws = [0, 0.15, 0.3, 0.5, 0.7, 0.85, 1]): number[] {
  const frame = mixerFor(mood, agent).sample(t);
  return jaws.map((jaw) => {
    const out = composeFace(frame.face, { blink: 0, open: jaw, visemes: { ...CLOSED, aa: jaw }, laughPulse: 0, talk }, frame.visemeScale);
    return haruValues(out, POSE, restMouthFor(agent), frame.blush).PARAM_MOUTH_OPEN_Y;
  });
}

function eyesOpen(mood: Mood, agent: string, t: number, intensity = 1) {
  const frame = mixerFor(mood, agent, intensity).sample(t);
  const out = composeFace(frame.face, { blink: 0, open: 0, visemes: CLOSED, laughPulse: 0 }, frame.visemeScale);
  const v = haruValues(out, POSE, REST_MOUTH, frame.blush);
  return { open: v.PARAM_EYE_L_OPEN, smile: v.PARAM_EYE_L_SMILE };
}

describe("lip-sync floor", () => {
  const neutral = mouthSweep("neutral", "nef", 3);
  for (const agent of CAST) {
    for (const mood of MOODS) {
      it(`${agent} ${mood}: speech keeps at least 85% of its movement`, () => {
        for (const t of [0.3, 1, 3, 8]) {
          const sweep = mouthSweep(mood, agent, t);
          // Movement: how far the mouth travels from closed to fully open speech.
          const range = Math.max(...sweep) - Math.min(...sweep);
          expect(range, `t=${t}`).toBeGreaterThanOrEqual((Math.max(...neutral) - Math.min(...neutral)) * MIN_VISEME_SCALE - 0.08);
          // Every step of the sweep reads: mid openings are not squashed.
          for (let i = 1; i < sweep.length; i++) expect(sweep[i]!, `t=${t} step ${i}`).toBeGreaterThanOrEqual(neutral[i]! * MIN_VISEME_SCALE - 0.02);
        }
        expect(mixerFor(mood, agent).sample(3).visemeScale).toBeGreaterThanOrEqual(MIN_VISEME_SCALE);
      });
    }
  }
});

describe("mouth follows the jaw", () => {
  const cases: [Mood, string][] = [["scared", "nef"], ["laughing", "nef"], ["happy", "sonora"], ["scared", "amethyst"], ["laughing", "sonora"]];
  for (const [mood, agent] of cases) {
    it(`${agent} ${mood}: mouth-open only rises as the jaw opens, at any talking level`, () => {
      const jaws = Array.from({ length: 41 }, (_, i) => i / 40);
      for (const t of [0.3, 1, 3]) {
        for (const talk of [0, 0.3, 0.7, 1]) {
          const sweep = mouthSweep(mood, agent, t, talk, jaws);
          for (let i = 1; i < sweep.length; i++) expect(sweep[i]!, `t=${t} talk=${talk} jaw=${jaws[i]}`).toBeGreaterThanOrEqual(sweep[i - 1]! - 1e-9);
        }
      }
    });
  }
});

describe("startle", () => {
  it("is one pulse: up within 0.1 s, then only down, and over by STARTLE_SECONDS (≤ 0.6 s)", () => {
    expect(STARTLE_SECONDS).toBeLessThanOrEqual(0.6);
    expect(startleAt(0)).toBe(0);
    expect(startleAt(0.08)).toBeGreaterThan(0.95);
    let previous = Infinity;
    for (let t = 0.08; t <= 1; t += 1 / 120) {
      const v = startleAt(t);
      expect(v).toBeLessThanOrEqual(previous + 1e-9);
      previous = v;
    }
    expect(startleAt(STARTLE_SECONDS)).toBe(0);
  });

  for (const agent of CAST) {
    for (const mood of MOODS) {
      it(`${agent} ${mood}: no flinch after ${STARTLE_SECONDS} s, nothing oscillates while held`, () => {
        const mixer = mixerFor(mood, agent);
        let previous = mixer.sample(STARTLE_SECONDS).body;
        expect(previous.startle).toBe(0);
        // Held posture glides: tiny change per 60 fps frame, and never reverses quickly.
        for (let t = STARTLE_SECONDS + 1 / 60; t < 8; t += 1 / 60) {
          const body = mixer.sample(t).body;
          expect(body.startle).toBe(0);
          for (const key of ["chin", "tilt", "turn", "lean", "energy", "breathRate"] as const) {
            expect(Math.abs(body[key] - previous[key]), `${key} at ${t.toFixed(2)}`).toBeLessThan(0.01);
          }
          previous = body;
        }
      });
    }
  }

  it("a mood resumed after a while (stored reply) doesn't flinch again", () => {
    const mixer = new MoodMixer("nef");
    mixer.set("scared", 1, 10, 5);
    for (let t = 10; t < 11; t += 0.05) expect(mixer.sample(t).body.startle).toBe(0);
  });
});

describe("eye-open floor", () => {
  for (const agent of CAST) {
    for (const mood of MOODS) {
      it(`${agent} ${mood}: eyes soften but never close to slits`, () => {
        for (const t of [0.15, 0.4, 1, 3, 8]) {
          for (const intensity of [0.5, 1]) {
            const eyes = eyesOpen(mood, agent, t, intensity);
            // Smile arcs (happy, laughing) close the eyes on purpose; everything else stays open.
            if (eyes.smile >= 0.5) continue;
            expect(eyes.open, `t=${t} i=${intensity}`).toBeGreaterThanOrEqual(CRISIS.includes(mood) ? 0.65 : 0.55);
          }
        }
      });
    }
  }

  it("a full blink shuts the eyes from every mood", () => {
    for (const agent of CAST) {
      for (const mood of MOODS) {
        const frame = mixerFor(mood, agent).sample(3);
        const out = composeFace(frame.face, { blink: 1, open: 0, visemes: CLOSED, laughPulse: 0 }, frame.visemeScale);
        expect(haruValues(out, POSE, REST_MOUTH, frame.blush).PARAM_EYE_L_OPEN, `${agent} ${mood}`).toBeLessThan(0.02);
      }
    }
  });

  it("crisis moods never draw smile arcs that close the eyes", () => {
    for (const agent of CAST) for (const mood of CRISIS) expect(eyesOpen(mood, agent, 3).smile, `${agent} ${mood}`).toBeLessThan(0.5);
  });
});

describe("gaze", () => {
  it("a turned-away mood never swings her head across sides twice within 8 s", () => {
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const gaze = new GazeController(random);
    const sulk = { avert: 0.9, awayYaw: 0.5, awayPitch: 0, headFollow: 0.5, saccades: 1 };
    let side = gaze.side;
    let last = -Infinity;
    let switches = 0;
    for (let t = 0; t < 600; t += 1 / 30) {
      gaze.update(t, 1 / 30, sulk);
      if (gaze.side !== side) {
        expect(t - last).toBeGreaterThanOrEqual(8);
        last = t;
        side = gaze.side;
        switches += 1;
      }
    }
    expect(switches).toBeGreaterThan(0);
  });
});
