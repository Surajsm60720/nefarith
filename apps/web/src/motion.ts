/**
 * How each companion carries herself on stage. Pure numbers so they can be
 * tuned per character without touching the renderer. Angles are radians.
 */
export type MotionProfile = {
  /** Idle sway and breathing size (1 = baseline). */
  energy: number;
  /** Idle speed (1 = baseline). */
  tempo: number;
  /** Head tilt to the side at rest (+ = her right). */
  headTilt: number;
  /** Chin: + up (confident), - down (shy). */
  chin: number;
  /** Average seconds between blinks. */
  blinkEvery: number;
  /** How readily her eyes wander off the camera (0 = steady gaze). */
  glance: number;
};

const BASE: MotionProfile = {
  energy: 1,
  tempo: 1,
  headTilt: 0,
  chin: 0,
  blinkEvery: 4,
  glance: 0.4,
};

/** Personality in posture, read from each character note. */
export const PROFILES: Record<string, MotionProfile> = {
  // Relaxed, a little lazy, dry: loose sway, easy head tilt, slow tempo.
  nef: { ...BASE, energy: 0.9, tempo: 0.8, headTilt: 0.06, chin: 0.01, blinkEvery: 4.5, glance: 0.5 },
  // Composed older sister: upright, still, steady gaze.
  yuri: { ...BASE, energy: 0.6, tempo: 0.75, headTilt: -0.03, chin: 0.03, blinkEvery: 5, glance: 0.2 },
  // Prickly finisher: chin up, tight posture, quick, looks away when flustered.
  capella: { ...BASE, energy: 0.8, tempo: 1.2, headTilt: 0, chin: 0.06, blinkEvery: 3.5, glance: 0.7 },
  // Shy hard worker: small, still, chin down, blinks more, glances away.
  amethyst: { ...BASE, energy: 0.5, tempo: 0.85, headTilt: 0.05, chin: -0.07, blinkEvery: 3, glance: 0.8 },
  // Bright and fast: big bouncy sway, quick tempo, playful tilt.
  sonora: { ...BASE, energy: 1.6, tempo: 1.4, headTilt: 0.09, chin: 0.04, blinkEvery: 3.8, glance: 0.5 },
};

export function profileFor(agentId: string): MotionProfile {
  return PROFILES[agentId] ?? BASE;
}

/**
 * Blink weight (0 open … 1 shut) at time `t` for a blink that started at
 * `start`: a fast close and a slightly slower open, ~150ms in total.
 */
export function blinkWeight(t: number, start: number): number {
  const dt = t - start;
  if (dt < 0 || dt > 0.15) return 0;
  return dt < 0.06 ? dt / 0.06 : 1 - (dt - 0.06) / 0.09;
}

/** Seconds until the next blink: irregular, around `every`, sometimes a double blink. */
export function nextBlinkIn(every: number, random: () => number = Math.random): number {
  if (random() < 0.12) return 0.22; // quick double blink
  return every * (0.5 + random());
}

/** Move `current` toward `target` at a rate that is frame-rate independent. */
export function approach(current: number, target: number, ratePerSecond: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-ratePerSecond * dt));
}

/** The beat she moves to while music plays: we don't hear the track, so one easy tempo (~100 bpm). */
export const GROOVE_BEAT_HZ = 100 / 60;

/**
 * Swaying and bobbing to music: a bob on every beat (sin², so it eases through the bottom),
 * a side-to-side sway over two beats, and a small head tilt with it. `amount` (0..1) is eased
 * in and out by the stage, so starting or stopping never snaps; `energy` is her character's.
 */
export function musicGroove(t: number, amount: number, energy: number): { sway: number; hop: number; tilt: number } {
  if (amount <= 0) return { sway: 0, hop: 0, tilt: 0 };
  const scale = amount * Math.min(1.3, Math.max(0.5, energy));
  const beat = Math.PI * GROOVE_BEAT_HZ * t;
  return {
    sway: Math.sin(beat) * 0.55 * scale,
    hop: Math.sin(beat) ** 2 * 0.4 * scale,
    tilt: Math.sin(beat) * 0.03 * scale,
  };
}
