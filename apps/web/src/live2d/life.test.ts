import { describe, expect, it } from "vitest";
import { composeFace, MoodMixer } from "../moods.ts";
import { springStep, type Spring1 } from "../stageTouch.ts";
import { haruValues, type HaruPose } from "./haruParams.ts";
import {
  applyLife,
  GestureDriver,
  layerWeights,
  lifeInput,
  SQUEEZE_HOLD,
  SQUEEZE_IN,
  springFor,
  StageLife,
  THINK_DEEP,
  THINK_DELAY,
  ThinkClock,
} from "./life.ts";
import { ALEXIA_RIG, ANGEL_RIG, CINCAU_RIG, fillPost, ICE_RIG, rigCaps, rigPost, rigValues, TUBASA_RIG, type RigCaps } from "./rigs.ts";

const DT = 1 / 60;
const ALL: RigCaps = { arms: true, body: true, cheekPuff: true, squeeze: true, furrow: true, handToFace: true, eyeSmile: true };
const NONE: RigCaps = { arms: false, body: false, cheekPuff: false, squeeze: false, furrow: false, handToFace: false, eyeSmile: false };
const REST: HaruPose = { headYaw: 0, headPitch: 0, eyeYaw: 0, eyePitch: 0, chin: 0, tilt: 0, turn: 0, lean: 0, breathe: 0, sway: 0, hop: 0, startle: 0 };

function restValues() {
  const mixer = new MoodMixer("nef");
  mixer.set("neutral", 1, 0);
  const m = mixer.sample(5);
  return haruValues(composeFace(m.face, { blink: 0, open: 0, visemes: { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 }, laughPulse: 0 }, 1), REST);
}

/** Run a life layer for `seconds` with the input as set, returning the last frame. */
function run(life: StageLife, input: ReturnType<typeof lifeInput>, from: number, seconds: number) {
  let t = from;
  let f = life.frame;
  for (let i = 0; i < Math.round(seconds / DT); i += 1) {
    t += DT;
    f = life.update(input, t, DT);
  }
  return { t, f };
}

describe("layer priorities", () => {
  const w = { touch: 0, speak: 0, think: 0, idle: 0 };
  it("touch beats speaking beats thinking beats idle, and the weights sum to one", () => {
    expect(layerWeights(1, 1, 1, w)).toEqual({ touch: 1, speak: 0, think: 0, idle: 0 });
    expect(layerWeights(0, 1, 1, w)).toEqual({ touch: 0, speak: 1, think: 0, idle: 0 });
    expect(layerWeights(0, 0, 1, w)).toEqual({ touch: 0, speak: 0, think: 1, idle: 0 });
    expect(layerWeights(0, 0, 0, w)).toEqual({ touch: 0, speak: 0, think: 0, idle: 1 });
    for (const [a, b, c] of [[0.3, 0.6, 0.9], [0.5, 0, 0.5], [0.1, 0.2, 0.3], [2, -1, 0.5]]) {
      const x = layerWeights(a!, b!, c!, w);
      expect(x.touch + x.speak + x.think + x.idle).toBeCloseTo(1);
      expect(Math.min(x.touch, x.speak, x.think, x.idle)).toBeGreaterThanOrEqual(0);
    }
  });

  it("a half-blended touch leaves the rest to speech, not to thinking", () => {
    const x = layerWeights(0.5, 1, 1, w);
    expect(x.speak).toBeCloseTo(0.5);
    expect(x.think).toBe(0);
  });
});

describe("springs", () => {
  it("settle on the target with a little overshoot and no runaway on long frames", () => {
    const { k, c } = springFor(60, 0.62);
    const s: Spring1 = { x: 0, v: 0 };
    let peak = 0;
    for (let i = 0; i < 120; i += 1) {
      springStep(s, 1, DT, k, c);
      peak = Math.max(peak, s.x);
    }
    expect(peak).toBeGreaterThan(1.01);
    expect(peak).toBeLessThan(1.15);
    expect(s.x).toBeCloseTo(1, 2);
    const t: Spring1 = { x: 0, v: 0 };
    springStep(t, 1, 5, k, c);
    expect(Math.abs(t.x)).toBeLessThan(1.2);
  });

  it("forearms trail the upper arm: they peak later", () => {
    const life = new StageLife(ALL);
    const input = lifeInput();
    input.dragging = true;
    let t = 0;
    let armPeakAt = 0;
    let forePeakAt = 0;
    let arm = -Infinity;
    let fore = -Infinity;
    for (let i = 0; i < 90; i += 1) {
      t += DT;
      const f = life.update(input, t, DT);
      if (f.arms.la > arm) [arm, armPeakAt] = [f.arms.la, t];
      if (f.arms.lh > fore) [fore, forePeakAt] = [f.arms.lh, t];
    }
    expect(forePeakAt).toBeGreaterThan(armPeakAt);
  });
});

describe("thinking", () => {
  it("shows nothing for a quick reply, eases in after the delay, and deepens later", () => {
    const clock = new ThinkClock();
    let t = 0;
    const step = (until: number, thinking = true, speaking = false) => {
      while (t < until - 1e-9) {
        t += DT;
        clock.update(thinking, speaking, t, DT);
      }
    };
    step(THINK_DELAY - 0.05);
    expect(clock.level).toBe(0);
    step(THINK_DELAY + 1);
    expect(clock.level).toBeGreaterThan(0.85);
    expect(clock.deep).toBe(0);
    step(THINK_DEEP + 2);
    expect(clock.deep).toBeGreaterThan(0.8);
    // Speech starts: gone within a third of a second.
    step(t + 0.33, false, true);
    expect(clock.level).toBeLessThan(0.08);
    expect(clock.deep).toBeLessThan(0.08);
  });

  it("starts over when a new wait begins", () => {
    const clock = new ThinkClock();
    let t = 0;
    for (; t < 0.9; t += DT) clock.update(true, false, t, DT);
    for (let i = 0; i < 10; i += 1, t += DT) clock.update(false, false, t, DT);
    const restart = t;
    for (; t < restart + 1; t += DT) clock.update(true, false, t, DT);
    expect(clock.level).toBe(0);
  });

  it("brings a hand up and the gaze up and aside, and slows the blinks", () => {
    const life = new StageLife(ALL);
    const input = lifeInput();
    input.thinking = true;
    const { f } = run(life, input, 0, THINK_DEEP + 2);
    expect(f.weights.think).toBeGreaterThan(0.95);
    expect(f.arms.rb).toBeGreaterThan(0.7);
    expect(f.arms.face).toBeGreaterThan(0.9);
    expect(f.gazeY).toBeGreaterThan(0.5);
    expect(Math.abs(f.gazeX)).toBeGreaterThan(0.5);
    expect(f.blinkEvery).toBeGreaterThan(1.5);
    expect(f.blinkSlow).toBeGreaterThan(1.5);
    expect(Math.abs(f.headRoll)).toBeGreaterThan(5);
  });
});

describe("speech gestures", () => {
  it("move a hand on an emphasis and open both at a sentence's end, the same way every time", () => {
    const run1 = () => {
      const g = new GestureDriver();
      const beats: number[] = [];
      let phrase = 0;
      for (let i = 0; i < 240; i += 1) {
        const t = i * DT;
        const voiced = t % 2 < 1.4;
        const amp = voiced ? Math.max(0, Math.sin(t * Math.PI * 4)) ** 2 * 0.7 : 0;
        g.update(true, amp, DT);
        beats.push(Math.max(g.left, g.right));
        phrase = Math.max(phrase, g.phrase);
      }
      return { beats, phrase };
    };
    const a = run1();
    expect(Math.max(...a.beats)).toBeGreaterThan(0.5);
    expect(a.phrase).toBeGreaterThan(0.9);
    expect(run1().beats).toEqual(a.beats);
  });

  it("a steady hum is not an emphasis", () => {
    const g = new GestureDriver();
    for (let i = 0; i < 60; i += 1) g.update(true, 0.4, DT);
    const after = Math.max(g.left, g.right);
    for (let i = 0; i < 120; i += 1) g.update(true, 0.4, DT);
    expect(Math.max(g.left, g.right)).toBeLessThanOrEqual(after);
  });
});

describe("touch on her face and body", () => {
  it("a poke puffs her cheek and blushes, then springs back", () => {
    const life = new StageLife(ALL);
    const input = lifeInput();
    life.touch("face", 1, "tsundere", 0);
    const early = run(life, input, 0, 0.2);
    expect(early.f.puff).toBeGreaterThan(0.8);
    expect(early.f.blush).toBeGreaterThan(0.1);
    const late = run(life, input, early.t, 4);
    expect(late.f.puff).toBeLessThan(0.02);
    expect(late.f.blush).toBeLessThan(0.1);
  });

  it("a chest touch squeezes the eyes shut fast, holds, then opens with a glance away", () => {
    const life = new StageLife(ALL);
    const input = lifeInput();
    life.touch("chest", 1, "angry", 0, 1);
    const shut = run(life, input, 0, SQUEEZE_IN + 0.05);
    expect(shut.f.squeeze).toBe(1);
    expect(shut.f.furrow).toBeGreaterThan(0.9);
    const held = run(life, input, shut.t, SQUEEZE_HOLD - 0.2);
    expect(held.f.squeeze).toBe(1);
    const open = run(life, input, held.t, 0.6);
    expect(open.f.squeeze).toBe(0);
    expect(open.f.gazeWeight).toBeGreaterThan(0.9);
    expect(open.f.gazeX).toBeLessThan(0);
    const later = run(life, input, open.t, 3);
    expect(later.f.gazeWeight).toBe(0);
  });

  it("pats warm her up only from the second level", () => {
    const life = new StageLife(ALL);
    const input = lifeInput();
    life.touch("pat", 1, "happy", 0);
    expect(run(life, input, 0, 1).f.blush).toBeLessThan(0.01);
    life.touch("pat", 3, "happy", 1);
    expect(run(life, input, 1, 1).f.blush).toBeGreaterThan(0.4);
  });

  it("a touch reaction takes her hands even mid-sentence", () => {
    const life = new StageLife(ALL);
    const input = lifeInput();
    input.speaking = true;
    input.amp = 0.3;
    run(life, input, 0, 1);
    life.touch("chest", 1, "flustered", 1);
    const { f } = run(life, input, 1, 0.5);
    expect(f.weights.touch).toBeGreaterThan(0.95);
    expect(f.arms.la).toBeLessThan(-0.5);
  });
});

describe("reduced motion", () => {
  it("keeps faces and blinks, drops sway, gestures and big moves", () => {
    const life = new StageLife(ALL);
    const input = lifeInput();
    input.still = true;
    input.energy = 0;
    input.thinking = true;
    input.dragging = true;
    life.touch("chest", 1, "angry", 0);
    const shut = run(life, input, 0, 0.3);
    expect(shut.f.squeeze).toBe(1);
    const { f } = run(life, input, shut.t, 6);
    for (const v of Object.values(f.arms)) expect(Math.abs(v)).toBeLessThan(1e-6);
    expect(Math.abs(f.headRoll) + Math.abs(f.bodyX) + Math.abs(f.bodyZ) + Math.abs(f.headYaw)).toBeLessThan(1e-6);
  });
});

describe("rig fallbacks", () => {
  const has = (ids: string[]) => (id: string) => ids.includes(id);

  it("reads what a rig can do from the ids its model really has", () => {
    expect(rigCaps(ANGEL_RIG, has(["Param30", "Param36", "ParamBodyAngleX", "Param81", "ParamCheek2"]))).toMatchObject({
      arms: true,
      body: true,
      squeeze: true,
      cheekPuff: true,
      handToFace: false,
    });
    expect(rigCaps(ICE_RIG, has(["Param29", "Param59", "ParamEyeLSmile"]))).toMatchObject({ arms: true, body: false, handToFace: true, eyeSmile: true });
    expect(rigCaps(CINCAU_RIG, has(["ParamBodyAngleX", "Param13"]))).toMatchObject({ arms: false, cheekPuff: false, furrow: true });
    // Cubism's standard arm ids are mapped, but a model without them has no arms.
    expect(rigCaps(ALEXIA_RIG, has(["ParamBodyAngleX", "Param21"])).arms).toBe(false);
  });

  it("without a cheek shape a poke is a pout and more blush; without body angles the sway goes to her head", () => {
    const life = new StageLife(NONE);
    const input = lifeInput();
    life.touch("face", 1, "tsundere", 0);
    const { f } = run(life, input, 0, 0.2);
    const base = restValues();
    const withPuff = applyLife(restValues(), f, ALL);
    const fallback = applyLife(restValues(), f, NONE);
    expect(fallback.PARAM_MOUTH_FORM).toBeLessThan(withPuff.PARAM_MOUTH_FORM);
    expect(fallback.PARAM_TERE).toBeGreaterThan(withPuff.PARAM_TERE);
    expect(withPuff.PARAM_MOUTH_FORM).toBeCloseTo(base.PARAM_MOUTH_FORM);
    f.bodyZ = 4;
    f.headRoll = 0;
    expect(applyLife(restValues(), f, NONE).PARAM_ANGLE_Z - base.PARAM_ANGLE_Z).toBeCloseTo(2.4);
    expect(applyLife(restValues(), f, ALL).PARAM_ANGLE_Z - base.PARAM_ANGLE_Z).toBeCloseTo(0);
  });

  it("squeezed shut closes the eyes on any rig, over her smile arcs", () => {
    const f = new StageLife(NONE).frame;
    f.squeeze = 1;
    const v = restValues();
    v.PARAM_EYE_L_SMILE = 0.8;
    applyLife(v, f, NONE);
    expect(v.PARAM_EYE_L_OPEN).toBe(0);
    expect(v.PARAM_EYE_R_OPEN).toBe(0);
    expect(v.PARAM_EYE_L_SMILE).toBe(0);
  });

  it("parameters her physics writes go after physics, not in the driven set", () => {
    const v = restValues();
    v.PARAM_ARM_L_A = 0.5;
    v.PARAM_BODY_ANGLE_X = 3;
    expect(rigValues(ANGEL_RIG, v).Param30).toBeUndefined();
    const post = rigPost(ANGEL_RIG)!;
    fillPost(post, v);
    expect(post.values[post.ids.indexOf("Param30")]).toBeCloseTo(0.5);
    expect(rigPost(ANGEL_RIG)).toBe(post);
    expect(rigValues(ALEXIA_RIG, v).ParamBodyAngleX).toBeUndefined();
    const ap = fillPost(rigPost(ALEXIA_RIG)!, v);
    expect(ap.values[ap.ids.indexOf("ParamBodyAngleX")]).toBeCloseTo(3);
    expect(rigPost(CINCAU_RIG)).toBeNull();
    // TUBASA's physics holds her arms near rest, so her arm pose also goes on after it.
    expect(rigValues(TUBASA_RIG, v).Param69).toBeUndefined();
    const tp = fillPost(rigPost(TUBASA_RIG)!, v);
    expect(tp.values[tp.ids.indexOf("Param69")]).toBeCloseTo(0.5);
  });
});

describe("carried", () => {
  const run = (grab: number) => {
    const life = new StageLife(rigCaps(ICE_RIG, (id) => ["Param29", "Param30", "Param58", "Param59"].includes(id)));
    const input = { ...lifeInput(), dragging: true, grab };
    life.touch("drag", 1, "neutral", 0, 1);
    let out = life.update(input, 0, 1 / 60);
    for (let i = 1; i < 120; i++) out = life.update(input, i / 60, 1 / 60);
    return out.arms;
  };
  it("never raises an arm or turns, whichever side she's held by", () => {
    for (const grab of [-1, 0, 1]) expect(run(grab).face).toBeCloseTo(0, 3);
  });
  it("opens both arms the same on either side", () => {
    for (const grab of [-1, 0, 1]) {
      const a = run(grab);
      expect(a.la).toBeGreaterThan(0.3);
      expect(a.la).toBeCloseTo(a.ra, 3);
    }
  });
});
