/**
 * Life on stage, on top of her face and mood: cheeks that puff when poked,
 * eyes squeezed shut at a touch she doesn't like, arms and hands that move on
 * their own, a thinking pose while she's working, and the small idle motion
 * that keeps her from looking pinned in place.
 *
 * Layers blend in one priority: touch reaction > speaking > thinking > idle
 * ({@link layerWeights}). Each layer is a target pose for her arms; springs
 * with a little overshoot carry her there, and the forearms and hands trail
 * the upper arms for follow-through. Faces (puff, blush, squeeze, furrow) run
 * on their own envelopes and add on top.
 *
 * Pure maths over preallocated objects: the frame loop calls {@link StageLife.update}
 * every frame and nothing here allocates. What a rig can't do (no arms, no
 * body angles, no cheek shape) falls back per {@link RigCaps}; the rig maps
 * the stage values onto its own ids (rigs.ts).
 */

import type { Mood } from "../moods.ts";
import { approach } from "../motion.ts";
import { springStep, type Spring1, type TouchKind } from "../stageTouch.ts";
import type { HaruValues } from "./haruParams.ts";
import type { RigCaps } from "./rigs.ts";

/** Seconds of thinking before the pose starts, so a quick reply never gets one. */
export const THINK_DELAY = 1.2;
/** Seconds of thinking after which it deepens. */
export const THINK_DEEP = 4;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

// ---------- Priorities ----------

export type LayerWeights = { touch: number; speak: number; think: number; idle: number };

/**
 * How much each layer owns the pose: a touch reaction takes what it wants,
 * speaking takes what's left, thinking what's left after that, and idle the
 * rest. Weights always sum to 1. Writes into `out`.
 */
export function layerWeights(touch: number, speak: number, think: number, out: LayerWeights): LayerWeights {
  const t = clamp01(touch);
  const s = clamp01(speak) * (1 - t);
  const k = clamp01(think) * (1 - t) * (1 - clamp01(speak));
  out.touch = t;
  out.speak = s;
  out.think = k;
  out.idle = Math.max(0, 1 - t - s - k);
  return out;
}

// ---------- Thinking ----------

/**
 * When the thinking pose shows: nothing for the first {@link THINK_DELAY}
 * seconds, then it eases in; past {@link THINK_DEEP} it deepens. Speech
 * starting blends it out quickly; thinking ending without speech, a little slower.
 */
export class ThinkClock {
  private since = -1;
  /** 0..1: how far into the thinking pose she is. */
  level = 0;
  /** 0..1: how far into the deeper pose. */
  deep = 0;

  update(thinking: boolean, speaking: boolean, t: number, dt: number) {
    if (thinking && !speaking) {
      if (this.since < 0) this.since = t;
    } else this.since = -1;
    const age = this.since < 0 ? 0 : t - this.since;
    const want = age >= THINK_DELAY ? 1 : 0;
    const wantDeep = age >= THINK_DEEP ? 1 : 0;
    this.level = approach(this.level, want, speaking ? 9 : want ? 2.4 : 3, dt);
    this.deep = approach(this.deep, wantDeep, speaking ? 9 : wantDeep ? 1.1 : 3, dt);
  }

  reset() {
    this.since = -1;
    this.level = 0;
    this.deep = 0;
  }
}

// ---------- Springs ----------

/** A spring's stiffness and damping for a settle time and damping ratio (ratio < 1 overshoots a little). */
export function springFor(stiffness: number, ratio: number): { k: number; c: number } {
  return { k: stiffness, c: 2 * Math.sqrt(stiffness) * ratio };
}

/** Upper arms: about half a second, a touch of overshoot. */
const ARM = springFor(60, 0.62);
/** Forearms and hands: looser, so they trail and swing past. */
const FORE = springFor(48, 0.5);
/** Cheeks: a quick squish that wobbles once. */
const CHEEK = springFor(300, 0.45);
/** How much a forearm and hand trail their upper arm's speed. */
const TRAIL_FORE = 0.09;
const TRAIL_HAND = 0.14;

// ---------- Poses ----------

/** One arm pose: −1 in .. +1 out for upper arms, forearms and hands; hand-to-face 0..1 and its place; shoulders. */
export type ArmPose = {
  la: number;
  ra: number;
  lb: number;
  rb: number;
  lh: number;
  rh: number;
  face: number;
  facePos: number;
  shoulder: number;
};

export function armPose(): ArmPose {
  return { la: 0, ra: 0, lb: 0, rb: 0, lh: 0, rh: 0, face: 0, facePos: 0, shoulder: 0 };
}

const ARM_KEYS = ["la", "ra", "lb", "rb", "lh", "rh", "face", "facePos", "shoulder"] as const;

function setPose(p: ArmPose, la: number, ra: number, lb: number, rb: number, lh: number, rh: number, face = 0, facePos = 0, shoulder = 0) {
  p.la = la;
  p.ra = ra;
  p.lb = lb;
  p.rb = rb;
  p.lh = lh;
  p.rh = rh;
  p.face = face;
  p.facePos = facePos;
  p.shoulder = shoulder;
}

/** Layered sines at unrelated rates: smooth noise without a table or a random source. */
export function drift(t: number, seed: number): number {
  return (Math.sin(t * 0.31 + seed) * 0.5 + Math.sin(t * 0.77 + seed * 2.1) * 0.3 + Math.sin(t * 1.43 + seed * 3.7) * 0.2);
}

// ---------- Speech gestures ----------

/**
 * Beats from her voice: a syllable that jumps clear of the running level is
 * an emphasis (a hand moves with it), and a pause after a run of speech is a
 * sentence boundary (both hands settle with a small open beat). Not random:
 * the same voice gives the same gestures.
 */
export class GestureDriver {
  private fast = 0;
  private slow = 0;
  private voicedFor = 0;
  private quietFor = 0;
  private cooldown = 0;
  private count = 0;
  /** Each arm's beat 0..1 (decays), and the phrase-end beat. */
  left = 0;
  right = 0;
  phrase = 0;
  /** Nod with the emphasis, 0..1. */
  nod = 0;

  update(speaking: boolean, amp: number, dt: number) {
    const level = speaking ? clamp01(amp) : 0;
    this.fast = approach(this.fast, level, 30, dt);
    this.slow = approach(this.slow, level, 2.5, dt);
    this.cooldown -= dt;
    const decay = Math.exp(-dt / 0.45);
    this.left *= decay;
    this.right *= decay;
    this.phrase *= Math.exp(-dt / 0.6);
    this.nod *= Math.exp(-dt / 0.25);
    if (level > 0.06) {
      this.voicedFor += dt;
      this.quietFor = 0;
    } else {
      this.quietFor += dt;
      // A pause after real speech: the end of a sentence or clause.
      if (this.quietFor >= 0.3 && this.voicedFor >= 0.6) {
        this.phrase = 1;
        this.voicedFor = 0;
      }
      if (this.quietFor > 1.2) this.voicedFor = 0;
    }
    if (this.cooldown <= 0 && this.fast > 0.12 && this.fast > this.slow * 1.45 + 0.04) {
      // Mostly her dominant (right) hand; every third beat the other, every fifth both.
      const n = this.count++;
      const strength = clamp01(0.35 + this.fast * 2);
      if (n % 5 === 4) {
        this.left = Math.max(this.left, strength * 0.7);
        this.right = Math.max(this.right, strength * 0.7);
      } else if (n % 3 === 2) this.left = Math.max(this.left, strength);
      else this.right = Math.max(this.right, strength);
      this.nod = Math.max(this.nod, strength);
      this.cooldown = 0.38;
    }
  }

  reset() {
    this.fast = this.slow = this.voicedFor = this.quietFor = this.cooldown = 0;
    this.left = this.right = this.phrase = this.nod = 0;
    this.count = 0;
  }
}

// ---------- The life layer ----------

/** What the stage tells the life layer each frame (one object, rewritten). */
export type LifeInput = {
  thinking: boolean;
  speaking: boolean;
  /** Her voice level 0..1. */
  amp: number;
  /** Breathing, −1..1 (the stage's own phase). */
  breathe: number;
  /** Her character's energy (motion.ts), already zero under reduced motion. */
  energy: number;
  /** Reduced motion: faces and blinks only, no sway, gestures or big moves. */
  still: boolean;
  /** The side she looks away to (GazeController.side). */
  side: number;
  /** She's being carried (dragged). */
  dragging: boolean;
  /** Which of her sides the press is on: +1 her right (the viewer's left), −1 her left, 0 the middle. */
  grab: number;
  /** The mood she's showing, for how she takes a touch. */
  mood: Mood;
};

export function lifeInput(): LifeInput {
  return { thinking: false, speaking: false, amp: 0, breathe: 0, energy: 1, still: false, side: 1, dragging: false, grab: 0, mood: "neutral" };
}

/** What the life layer adds this frame (one object, rewritten). Angles in degrees. */
export type LifeFrame = {
  puff: number;
  blush: number;
  squeeze: number;
  furrow: number;
  /** Eyes a little lowered (deep thought), 0..1. */
  lids: number;
  /** Where her eyes go (−1..1, the eye-ball units) and how much that wins over her own gaze. */
  gazeX: number;
  gazeY: number;
  gazeWeight: number;
  headYaw: number;
  headPitch: number;
  headRoll: number;
  bodyX: number;
  bodyY: number;
  bodyZ: number;
  /** Blinks: how much further apart, and how much slower each one is (1 = as usual). */
  blinkEvery: number;
  blinkSlow: number;
  arms: ArmPose;
  weights: LayerWeights;
  /** 0..1 thinking pose and its deeper part, for the stage (gaze, chin). */
  think: number;
  deep: number;
};

function lifeFrame(): LifeFrame {
  return {
    puff: 0,
    blush: 0,
    squeeze: 0,
    furrow: 0,
    lids: 0,
    gazeX: 0,
    gazeY: 0,
    gazeWeight: 0,
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    bodyX: 0,
    bodyY: 0,
    bodyZ: 0,
    blinkEvery: 1,
    blinkSlow: 1,
    arms: armPose(),
    weights: { touch: 0, speak: 0, think: 0, idle: 1 },
    think: 0,
    deep: 0,
  };
}

/** How a chest or stomach touch plays: squeeze in this fast, hold, open, then the glance away. */
export const SQUEEZE_IN = 0.07;
export const SQUEEZE_HOLD = 0.85;
export const SQUEEZE_OUT = 0.22;
export const GLANCE_HOLD = 1.4;

const ANNOYED: ReadonlySet<Mood> = new Set<Mood>(["angry", "tsundere", "jealous"]);

export class StageLife {
  readonly frame = lifeFrame();
  readonly think = new ThinkClock();
  readonly gestures = new GestureDriver();
  private readonly springs: Record<(typeof ARM_KEYS)[number], Spring1> = {
    la: { x: 0, v: 0 },
    ra: { x: 0, v: 0 },
    lb: { x: 0, v: 0 },
    rb: { x: 0, v: 0 },
    lh: { x: 0, v: 0 },
    rh: { x: 0, v: 0 },
    face: { x: 0, v: 0 },
    facePos: { x: 0, v: 0 },
    shoulder: { x: 0, v: 0 },
  };
  private readonly target = armPose();
  private readonly idlePose = armPose();
  private readonly speakPose = armPose();
  private readonly thinkPose = armPose();
  private readonly touchPose = armPose();
  private readonly cheek: Spring1 = { x: 0, v: 0 };
  private puffUntil = -Infinity;
  private rubbing = 0;
  private blushTarget = 0;
  private blushUntil = -Infinity;
  private blush = 0;
  private squeezeAt = -Infinity;
  private annoyed = false;
  private touchUntil = -Infinity;
  private touchKind: TouchKind | null = null;
  private flustered = false;
  private touchW = 0;
  private speakW = 0;
  private glanceSide = 1;

  constructor(public caps: RigCaps) {}

  /** A touch she's reacting to (already decided by stageTouch.ts): her face and hands answer it. */
  touch(kind: TouchKind, level: number, mood: Mood, t: number, side = 1) {
    this.flustered = mood === "flustered" || mood === "scared";
    this.annoyed = ANNOYED.has(mood);
    if (kind === "face") {
      // A poke on her cheek: it puffs (or squishes), and a little colour.
      this.puffUntil = t + 0.45 + 0.15 * level;
      this.cheek.v += 6;
      this.blushUp(0.25 + 0.1 * level, t + 2.2);
      this.hold(kind, t + 1.1);
    } else if (kind === "chest" || kind === "belly") {
      // A hard blink into eyes squeezed shut, held, then open with a glance away.
      this.squeezeAt = t;
      this.glanceSide = -side;
      this.blushUp(this.annoyed ? 0.25 : 0.5, t + 3);
      this.hold(kind, t + SQUEEZE_IN + SQUEEZE_HOLD + 0.9);
    } else if (kind === "pat") {
      // Pats warm her up: a soft blush from the second level.
      if (level >= 2) this.blushUp(level >= 3 ? 0.55 : 0.3, t + 3.5);
      this.hold(kind, t + 1.6);
    } else if (kind === "arm") {
      this.hold(kind, t + 0.9);
    } else if (kind === "drag") {
      this.hold(kind, t + 0.8);
    }
  }

  /** Her face is being rubbed (pointer travel in face heights this frame): the cheek squishes while it lasts. */
  rubFace(amount: number, t: number) {
    this.rubbing = Math.min(1, this.rubbing + amount * 6);
    if (this.rubbing > 0.2) this.blushUp(0.3, t + 1.5);
  }

  private blushUp(amount: number, until: number) {
    this.blushTarget = Math.max(this.blushTarget, amount);
    this.blushUntil = Math.max(this.blushUntil, until);
  }

  private hold(kind: TouchKind, until: number) {
    this.touchKind = kind;
    this.touchUntil = Math.max(this.touchUntil, until);
  }

  /** A new companion on stage, or a fresh start: everything at rest. */
  reset() {
    for (const k of ARM_KEYS) this.springs[k].x = this.springs[k].v = 0;
    this.cheek.x = this.cheek.v = 0;
    this.puffUntil = this.blushUntil = this.squeezeAt = this.touchUntil = -Infinity;
    this.rubbing = this.blushTarget = this.blush = this.touchW = this.speakW = 0;
    this.touchKind = null;
    this.think.reset();
    this.gestures.reset();
  }

  update(input: LifeInput, t: number, dt: number): LifeFrame {
    const f = this.frame;
    const caps = this.caps;
    const move = input.still ? 0 : 1;
    const energy = input.energy;

    // ---- Faces: cheeks, blush, squeeze. Kept under reduced motion (they're expressions, not movement). ----
    this.rubbing = approach(this.rubbing, 0, 3, dt);
    const puffWant = Math.max(t < this.puffUntil ? 1 : 0, this.rubbing);
    springStep(this.cheek, puffWant, dt, CHEEK.k, CHEEK.c);
    f.puff = clamp(this.cheek.x, 0, 1.1);
    if (t >= this.blushUntil) this.blushTarget = 0;
    this.blush = approach(this.blush, this.blushTarget, this.blushTarget > this.blush ? 6 : 0.8, dt);
    f.blush = this.blush;

    const since = t - this.squeezeAt;
    let squeeze = 0;
    if (since >= 0) {
      if (since < SQUEEZE_IN) squeeze = since / SQUEEZE_IN;
      else if (since < SQUEEZE_IN + SQUEEZE_HOLD) squeeze = 1;
      else if (since < SQUEEZE_IN + SQUEEZE_HOLD + SQUEEZE_OUT) squeeze = 1 - (since - SQUEEZE_IN - SQUEEZE_HOLD) / SQUEEZE_OUT;
    }
    // Ease the opening so it doesn't read as a linear wipe.
    f.squeeze = squeeze * squeeze * (3 - 2 * squeeze);
    f.furrow = f.squeeze * (this.annoyed ? 1 : 0.45);
    // The glance away once the eyes open, fading back over GLANCE_HOLD.
    const opened = since - SQUEEZE_IN - SQUEEZE_HOLD;
    const glance = opened > 0 && opened < GLANCE_HOLD + 0.6 ? clamp01(1 - (opened - GLANCE_HOLD) / 0.6) * clamp01(opened / 0.15) : 0;

    // ---- Who owns the pose ----
    const touchActive = t < this.touchUntil && move > 0;
    if (!touchActive && t >= this.touchUntil) this.touchKind = null;
    this.touchW = approach(this.touchW, touchActive || input.dragging ? 1 : 0, touchActive || input.dragging ? 10 : 2.5, dt);
    this.speakW = approach(this.speakW, input.speaking ? 1 : 0, input.speaking ? 5 : 2, dt);
    this.think.update(input.thinking, input.speaking, t, dt);
    const w = layerWeights(this.touchW, this.speakW, this.think.level, f.weights);
    f.think = this.think.level;
    f.deep = this.think.deep;

    // ---- Arm poses per layer ----
    const side = input.side >= 0 ? 1 : -1;
    // Idle: a slow sway in layered drift, lifting a little with each breath in.
    const breath = input.breathe * 0.07;
    const sway = 0.12 * energy;
    setPose(
      this.idlePose,
      breath + drift(t, 0.3) * sway,
      breath + drift(t, 2.1) * sway,
      drift(t * 0.8, 4.2) * sway * 0.8,
      drift(t * 0.8, 5.9) * sway * 0.8,
      drift(t * 1.1, 1.7) * sway,
      drift(t * 1.1, 3.3) * sway,
      0,
      0,
      input.breathe * 0.15,
    );
    // Speaking: hands engaged a little, and a beat with each emphasis; open at the end of a sentence.
    this.gestures.update(input.speaking, input.amp, dt);
    const g = this.gestures;
    setPose(
      this.speakPose,
      0.08 + g.left * 0.35 + g.phrase * 0.18 + breath,
      0.08 + g.right * 0.35 + g.phrase * 0.18 + breath,
      0.2 + g.left * 0.6 + g.phrase * 0.25,
      0.2 + g.right * 0.6 + g.phrase * 0.25,
      g.left * 0.5 - g.phrase * 0.3,
      g.right * 0.5 - g.phrase * 0.3,
      0,
      0,
      g.phrase * 0.25,
    );
    // Thinking: her right hand comes up toward her chin (or to her cheek, on a rig with that arm).
    const d = this.think.deep;
    setPose(this.thinkPose, -0.15, -0.55 - 0.15 * d, 0.1, 0.85 + 0.15 * d, 0, 0.5, 1, 1, 0.15);
    // Touch: depends on what was touched.
    const k = input.dragging ? "drag" : this.touchKind;
    // Held by her left hand: that arm reaches out to you. The raised arm on rigs that have one is her right,
    // so it only comes up when she's held by her right side or the middle (Amy: only her right arm can wave).
    const byLeft = input.grab < 0;
    if (k === "drag") {
      if (byLeft) setPose(this.touchPose, 1, 0.35, 0.9, 0.3, 0.8, 0.2, 0, 0, 0.6);
      else setPose(this.touchPose, 0.9, 0.9, 0.7, 0.7, 0.6, 0.6, 1, -1, 0.6);
    }
    else if (k === "chest" || k === "belly") {
      // Hands in toward herself, shoulders up; flustered, a hand to her face.
      if (this.flustered) setPose(this.touchPose, -0.85, -0.6, 0.55, 0.9, 0.3, 0.6, 1, 1, 0.8);
      else setPose(this.touchPose, -0.7, -0.7, 0.45, 0.45, 0.2, 0.2, 0, 0, 0.7);
    } else if (k === "face") setPose(this.touchPose, 0, -0.2, 0.1, 0.5, 0, 0.3, this.flustered ? 1 : 0, 1, 0.35);
    else if (k === "pat") setPose(this.touchPose, -0.3, -0.3, 0.15, 0.15, 0.1, 0.1, 0, 0, 0.45);
    else if (k === "arm") {
      // The arm that was touched moves; the other barely does.
      if (byLeft) setPose(this.touchPose, 0.5, 0.1, 0.45, 0.1, 0.35, 0.05, 0, 0, 0.3);
      else if (input.grab > 0) setPose(this.touchPose, 0.1, 0.5, 0.1, 0.45, 0.05, 0.35, 0, 0, 0.3);
      else setPose(this.touchPose, 0.25, 0.25, 0.3, 0.3, 0.2, 0.2, 0, 0, 0.3);
    }
    else setPose(this.touchPose, 0, 0, 0, 0, 0, 0);

    for (const key of ARM_KEYS) {
      this.target[key] =
        (w.idle * this.idlePose[key] + w.speak * this.speakPose[key] + w.think * this.thinkPose[key] + w.touch * this.touchPose[key]) * move;
    }
    // Hand-to-face is a switch on the rigs that have it: only when it's clearly wanted, so it never hovers half-swapped.
    this.target.face = this.target.face > 0.55 ? 1 : 0;

    // Springs, with the forearms and hands trailing the upper arms' swing.
    const s = this.springs;
    springStep(s.la, this.target.la, dt, ARM.k, ARM.c);
    springStep(s.ra, this.target.ra, dt, ARM.k, ARM.c);
    springStep(s.lb, this.target.lb - s.la.v * TRAIL_FORE, dt, FORE.k, FORE.c);
    springStep(s.rb, this.target.rb - s.ra.v * TRAIL_FORE, dt, FORE.k, FORE.c);
    springStep(s.lh, this.target.lh - s.lb.v * TRAIL_HAND, dt, FORE.k, FORE.c);
    springStep(s.rh, this.target.rh - s.rb.v * TRAIL_HAND, dt, FORE.k, FORE.c);
    // A quick crossfade: the swapped-in arm is never seen half there for long.
    springStep(s.face, this.target.face, dt, 900, 2 * Math.sqrt(900));
    springStep(s.facePos, this.target.facePos, dt, ARM.k, ARM.c);
    springStep(s.shoulder, this.target.shoulder, dt, ARM.k, ARM.c);
    const a = f.arms;
    a.la = clamp(s.la.x, -1, 1);
    a.ra = clamp(s.ra.x, -1, 1);
    a.lb = clamp(s.lb.x, -1, 1);
    a.rb = clamp(s.rb.x, -1, 1);
    a.lh = clamp(s.lh.x, -1, 1);
    a.rh = clamp(s.rh.x, -1, 1);
    a.face = clamp01(s.face.x);
    a.facePos = clamp(s.facePos.x, -1, 1);
    a.shoulder = clamp(s.shoulder.x, -1, 1);

    // ---- Head, body, gaze ----
    // Without arms (or a body), the rest of her carries the motion so she doesn't look pinned.
    const bodyBoost = caps.arms ? 1 : 1.7;
    const headBoost = caps.body ? 1 : 1.5;
    const micro = energy * move;
    f.headYaw = drift(t * 0.9, 7.1) * 1.1 * micro + side * 4 * w.think * move;
    f.headPitch = drift(t * 0.7, 8.3) * 0.8 * micro + (3 + 2 * d) * w.think * move - g.nod * 2.5 * w.speak * move;
    f.headRoll = drift(t * 0.6, 9.7) * 0.9 * micro * headBoost + side * (6 + 3 * d + (caps.arms ? 0 : 2)) * w.think * move;
    f.bodyX = drift(t * 0.45, 2.9) * 1.2 * micro * bodyBoost + side * 1.5 * w.think * move;
    f.bodyY = (1.2 * w.speak - 0.8 * w.think) * move + (g.left + g.right) * 0.6 * w.speak * move;
    f.bodyZ = drift(t * 0.5, 6.3) * 1.0 * micro * bodyBoost + side * 1.6 * w.think * move;
    // Gaze: up and to the side in thought; away (to the other side, a little down) after a squeeze.
    const thinkGaze = w.think;
    f.gazeX = side * (0.62 + 0.15 * d) * thinkGaze;
    f.gazeY = (0.6 + 0.15 * d) * thinkGaze;
    f.gazeWeight = Math.max(thinkGaze, glance);
    if (glance > thinkGaze) {
      f.gazeX = this.glanceSide * 0.75;
      f.gazeY = -0.3;
    }
    f.lids = 0.12 * d * w.think;
    // Blinks slow down and come less often in thought.
    f.blinkEvery = 1 + 0.7 * w.think + 0.6 * d * w.think;
    f.blinkSlow = 1 + 0.6 * w.think + 0.5 * d * w.think;
    return f;
  }
}

/**
 * Put a life frame onto the stage's values for this frame, falling back where
 * the rig can't: no cheek shape is a pout and more blush; no squeeze shape is
 * eyes shut; no body angles go into the head, which also drives her hair.
 */
export function applyLife(v: HaruValues, f: LifeFrame, caps: RigCaps): HaruValues {
  v.PARAM_TERE = clamp01(v.PARAM_TERE + f.blush + (caps.cheekPuff ? 0 : 0.15 * f.puff));
  v.PARAM_CHEEK_PUFF = clamp01(f.puff);
  if (!caps.cheekPuff) v.PARAM_MOUTH_FORM = clamp(v.PARAM_MOUTH_FORM - 0.6 * clamp01(f.puff), -1, 1);
  v.PARAM_MOUTH_OPEN_Y *= 1 - 0.8 * clamp01(f.puff);

  // Squeezed shut overrides the blink and her lids; deep thought lowers them a little.
  const open = 1 - f.squeeze;
  v.PARAM_EYE_L_OPEN = Math.max(0, v.PARAM_EYE_L_OPEN - f.lids) * open;
  v.PARAM_EYE_R_OPEN = Math.max(0, v.PARAM_EYE_R_OPEN - f.lids) * open;
  v.PARAM_EYE_SQUEEZE = f.squeeze;
  // Her own smile arcs would read as happy with the eyes shut: they give way.
  v.PARAM_EYE_L_SMILE *= open;
  v.PARAM_EYE_R_SMILE *= open;
  v.PARAM_BROW_FURROW = f.furrow;
  if (f.furrow > 0) {
    v.PARAM_BROW_L_ANGLE = clamp(v.PARAM_BROW_L_ANGLE - 0.7 * f.furrow, -1, 1);
    v.PARAM_BROW_R_ANGLE = clamp(v.PARAM_BROW_R_ANGLE - 0.7 * f.furrow, -1, 1);
    v.PARAM_BROW_L_FORM = clamp(v.PARAM_BROW_L_FORM - 0.6 * f.furrow, -1, 1);
    v.PARAM_BROW_R_FORM = clamp(v.PARAM_BROW_R_FORM - 0.6 * f.furrow, -1, 1);
    v.PARAM_BROW_L_Y = clamp(v.PARAM_BROW_L_Y - 0.35 * f.furrow, -1, 1);
    v.PARAM_BROW_R_Y = clamp(v.PARAM_BROW_R_Y - 0.35 * f.furrow, -1, 1);
  }

  if (f.gazeWeight > 0) {
    const w = clamp01(f.gazeWeight);
    v.PARAM_EYE_BALL_X = clamp(v.PARAM_EYE_BALL_X + (f.gazeX - v.PARAM_EYE_BALL_X) * w, -1, 1);
    v.PARAM_EYE_BALL_Y = clamp(v.PARAM_EYE_BALL_Y + (f.gazeY - v.PARAM_EYE_BALL_Y) * w, -1, 1);
  }

  const bodyToHead = caps.body ? 0 : 0.6;
  v.PARAM_ANGLE_X = clamp(v.PARAM_ANGLE_X + f.headYaw + f.bodyX * bodyToHead, -30, 30);
  v.PARAM_ANGLE_Y = clamp(v.PARAM_ANGLE_Y + f.headPitch + f.bodyY * bodyToHead, -30, 30);
  v.PARAM_ANGLE_Z = clamp(v.PARAM_ANGLE_Z + f.headRoll + f.bodyZ * bodyToHead, -30, 30);
  v.PARAM_BODY_ANGLE_X = clamp(v.PARAM_BODY_ANGLE_X + f.bodyX, -10, 10);
  v.PARAM_BODY_ANGLE_Y = clamp(v.PARAM_BODY_ANGLE_Y + f.bodyY, -10, 10);
  v.PARAM_BODY_ANGLE_Z = clamp(v.PARAM_BODY_ANGLE_Z + f.bodyZ, -10, 10);

  const a = f.arms;
  v.PARAM_ARM_L_A = a.la;
  v.PARAM_ARM_R_A = a.ra;
  v.PARAM_ARM_L_B = a.lb;
  v.PARAM_ARM_R_B = a.rb;
  v.PARAM_HAND_L = a.lh;
  v.PARAM_HAND_R = a.rh;
  v.PARAM_HAND_FACE = a.face;
  v.PARAM_HAND_FACE_POS = a.facePos;
  v.PARAM_SHOULDER = a.shoulder;
  return v;
}
