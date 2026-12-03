/**
 * Per-companion character on top of the shared mood recipes: how a companion
 * carries herself on Haru when the mesh can't change. A persona sets her
 * resting pose (arm set, chin, head turn, resting brows and mouth, how often
 * her eyes come back to the viewer) and per-mood touches (extra parameter
 * offsets, gaze, blush speed and weight, and a mood she slips into after
 * another, like a laugh she cuts short).
 *
 * Pure data and maths, so each override can be unit-tested. Companions
 * without a persona look exactly as the shared recipes make them.
 */

import { envelopeAt, intensityScale, recipeFor, RELEASE_SECONDS, RETUNE_SECONDS, type GazeRecipe, type Mood } from "../moods.ts";
import type { HaruParam, HaruValues } from "./haruParams.ts";

export type Offsets = Partial<Record<HaruParam, number>>;

export type PersonaMood = {
  /** Stage-value offsets added at this mood's weight. */
  offsets?: Offsets;
  /** Gaze fields pulled toward these values at this mood's weight. */
  gaze?: Partial<GazeRecipe>;
  /** Extra head turn away (radians, toward the side her eyes avoid) and chin (+ up). */
  turn?: number;
  chin?: number;
  /** Blush she reaches in this mood (0..1) and how fast (seconds to full). */
  blush?: number;
  blushAttack?: number;
  /** After `after` seconds in this mood she slips into another (a laugh she catches). */
  then?: { after: number; mood: Mood; intensity: number };
};

export type Persona = {
  rest: {
    chin: number;
    turn: number;
    offsets: Offsets;
    gaze: Partial<GazeRecipe>;
  };
  moods: Partial<Record<Mood, PersonaMood>>;
};

/**
 * Ellie (Capella), the tsundere: chin up, head turned a little
 * away with her eyes sliding back to check on you; a "hmph" at rest, never
 * quite angry. Her tsundere is the strongest in the cast; she blushes fast;
 * she hides a smile by looking away and cuts a laugh short.
 */
export const ELLIE: Persona = {
  rest: {
    chin: 0.07,
    turn: 0.12,
    // Slightly lowered, angled brows and narrowed eyes: sulky, not cross.
    offsets: {
      PARAM_BROW_L_Y: -0.2,
      PARAM_BROW_R_Y: -0.2,
      PARAM_BROW_L_ANGLE: -0.3,
      PARAM_BROW_R_ANGLE: -0.3,
      PARAM_BROW_L_FORM: -0.25,
      PARAM_BROW_R_FORM: -0.25,
      PARAM_EYE_FORM: -0.15,
    },
    // Eyes mostly off to the side her head is turned, peeking back now and then.
    gaze: { avert: 0.6, awayYaw: 0.32, awayPitch: 0.02, headFollow: 0.15, saccades: 1.2 },
  },
  moods: {
    tsundere: {
      offsets: {
        PARAM_BROW_L_ANGLE: -0.4,
        PARAM_BROW_R_ANGLE: -0.4,
        PARAM_BROW_L_FORM: -0.35,
        PARAM_BROW_R_FORM: -0.35,
        PARAM_EYE_FORM: -0.2,
        PARAM_MOUTH_FORM: -0.4,
      },
      gaze: { avert: 0.92, awayYaw: 0.5, headFollow: 0.5 },
      turn: 0.1,
      chin: 0.04,
      blush: 0.9,
      blushAttack: 0.3,
    },
    flustered: {
      gaze: { avert: 0.85 },
      blush: 1,
      blushAttack: 0.05,
    },
    // A reluctant small smile she hides by looking away.
    happy: {
      offsets: { PARAM_MOUTH_FORM: -0.45, PARAM_EYE_L_SMILE: -0.3, PARAM_EYE_R_SMILE: -0.3 },
      gaze: { avert: 0.85, awayYaw: 0.45, headFollow: 0.55 },
      turn: 0.14,
      blush: 0.35,
      blushAttack: 0.5,
    },
    // A laugh slips out, then she catches herself.
    laughing: { then: { after: 1.1, mood: "tsundere", intensity: 0.45 }, blush: 0.4, blushAttack: 0.4 },
    jealous: { offsets: { PARAM_MOUTH_FORM: -0.25 }, turn: 0.06 },
    angry: { offsets: { PARAM_BROW_L_Y: -0.2, PARAM_BROW_R_Y: -0.2 } },
  },
};

/**
 * Yuri, the calm older sister: soft half-lidded eyes and a gentle small smile
 * at rest, steady eye contact with slow, few saccades, chin level.
 */
export const YURI: Persona = {
  rest: {
    chin: 0.01,
    turn: 0,
    offsets: {
      PARAM_EYE_L_OPEN: -0.22,
      PARAM_EYE_R_OPEN: -0.22,
      PARAM_MOUTH_FORM: 0.12,
      PARAM_BROW_L_Y: 0.08,
      PARAM_BROW_R_Y: 0.08,
    },
    gaze: { avert: 0.1, saccades: 0.7, headFollow: 0.45 },
  },
  moods: {
    // A warm, unhurried laugh rather than a burst.
    laughing: { then: { after: 1.8, mood: "happy", intensity: 0.6 } },
  },
};

const PERSONAS: Readonly<Record<string, Persona>> = { capella: ELLIE, yuri: YURI };

export function personaFor(agentId: string): Persona | null {
  return PERSONAS[agentId] ?? null;
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

type Layer = {
  mood: Mood;
  intensity: number;
  /** A retune glides from this level, as the mixer's does, so rig switches never pop. */
  from: number;
  retunedAt: number;
  start: number;
  releasedAt: number | null;
  chained: boolean;
};

function levelAt(layer: Layer, t: number): number {
  const x = clamp01((t - layer.retunedAt) / RETUNE_SECONDS);
  return layer.from + (layer.intensity - layer.from) * (x * x * (3 - 2 * x));
}

/**
 * Mirrors the stage's mood changes and gives each mood's weight 0..1 at time
 * t (the shared envelope, then a release fade), so persona touches rise and
 * settle with the face they belong to.
 */
export class MoodTracker {
  private layers: Layer[] = [];

  constructor(private agentId: string) {}

  set(mood: Mood, intensity: number, t: number) {
    const live = this.layers.find((l) => l.releasedAt === null);
    if (live && live.mood === mood) {
      if (Math.abs(live.intensity - intensity) > 1e-3) {
        live.from = levelAt(live, t);
        live.intensity = intensity;
        live.retunedAt = t;
      }
      return;
    }
    if (live) live.releasedAt = t;
    if (mood !== "neutral" && intensity > 0) {
      this.layers.push({ mood, intensity, from: intensity, retunedAt: t, start: t, releasedAt: null, chained: false });
    }
  }

  /** The live mood and how long it has shown, or null at rest. */
  live(t: number): { mood: Mood; age: number } | null {
    const live = this.layers.find((l) => l.releasedAt === null);
    return live ? { mood: live.mood, age: t - live.start } : null;
  }

  /** Each mood's weight now; "neutral" is whatever no mood claims. */
  weights(t: number): Partial<Record<Mood, number>> {
    const out: Partial<Record<Mood, number>> = {};
    this.layers = this.layers.filter((l) => l.releasedAt === null || t - l.releasedAt < RELEASE_SECONDS * 2);
    let total = 0;
    for (const l of this.layers) {
      const env = Math.min(1, envelopeAt(recipeFor(l.mood, this.agentId).envelope, t - l.start));
      const release = l.releasedAt === null ? 1 : Math.exp(-(t - l.releasedAt) / (RELEASE_SECONDS / 3));
      const w = clamp01(env * release * Math.min(1, intensityScale(levelAt(l, t))));
      out[l.mood] = Math.max(out[l.mood] ?? 0, w);
      total += w;
    }
    out.neutral = clamp01(1 - total);
    return out;
  }

  /** If the live mood has a follow-on due, mark it taken and return it (once). */
  due(persona: Persona | null, t: number): { mood: Mood; intensity: number } | null {
    const live = this.layers.find((l) => l.releasedAt === null);
    if (!persona || !live || live.chained) return null;
    const then = persona.moods[live.mood]?.then;
    if (!then || t - live.start < then.after) return null;
    live.chained = true;
    return { mood: then.mood, intensity: then.intensity };
  }

}

type Weights = Partial<Record<Mood, number>>;

function eachMood(persona: Persona, weights: Weights, fn: (m: PersonaMood, w: number) => void) {
  for (const [mood, m] of Object.entries(persona.moods) as [Mood, PersonaMood][]) {
    const w = weights[mood] ?? 0;
    if (w > 1e-4) fn(m, w);
  }
}

/** The gaze recipe after her resting habit and mood touches. */
export function personaGaze(base: GazeRecipe, persona: Persona | null, weights: Weights): GazeRecipe {
  if (!persona) return base;
  const out = { ...base };
  const pull = (target: Partial<GazeRecipe>, w: number) => {
    for (const [k, v] of Object.entries(target) as [keyof GazeRecipe, number][]) out[k] += (v - out[k]) * clamp01(w);
  };
  pull(persona.rest.gaze, weights.neutral ?? 1);
  eachMood(persona, weights, (m, w) => m.gaze && pull(m.gaze, w));
  return out;
}

/** Extra head turn away and chin from her rest and moods (radians). */
export function personaHead(persona: Persona | null, weights: Weights): { turn: number; chin: number } {
  if (!persona) return { turn: 0, chin: 0 };
  let turn = persona.rest.turn;
  let chin = persona.rest.chin;
  eachMood(persona, weights, (m, w) => {
    turn += (m.turn ?? 0) * w;
    chin += (m.chin ?? 0) * w;
  });
  return { turn, chin };
}

/**
 * Her blush. A mood's own blush
 * rises over its `blushAttack` from the moment it starts (`age` seconds ago),
 * faster than the shared envelope, and never lowers what the recipe gives.
 */
export function personaBlush(
  base: number,
  persona: Persona | null,
  weights: Weights,
  live: { mood: Mood; age: number } | null,
): number {
  if (!persona) return base;
  let blush = base;
  eachMood(persona, weights, (m, w) => {
    if (m.blush !== undefined) blush = Math.max(blush, m.blush * w);
  });
  const fast = live ? persona.moods[live.mood] : undefined;
  if (fast?.blush !== undefined && fast.blushAttack !== undefined && live) {
    blush = Math.max(blush, fast.blush * clamp01(live.age / fast.blushAttack));
  }
  return clamp01(blush);
}

/** Parameter offsets: her resting brows (as much as no mood claims) plus each mood's own. */
export function withPersona(values: HaruValues, persona: Persona | null, weights: Weights): HaruValues {
  if (!persona) return values;
  const out = { ...values };
  const add = (offsets: Offsets, w: number) => {
    for (const [k, v] of Object.entries(offsets) as [HaruParam, number][]) out[k] += v * w;
  };
  add(persona.rest.offsets, weights.neutral ?? 1);
  eachMood(persona, weights, (m, w) => m.offsets && add(m.offsets, w));
  return out;
}
