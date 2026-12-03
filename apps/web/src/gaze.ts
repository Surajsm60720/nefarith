/**
 * Where she looks, moment to moment.
 *
 * Mostly at the viewer, with the small saccades real eyes make while holding
 * contact, and with glances away whose rate, direction, and head follow come
 * from the mood (a tsundere looks off to the side with her head turned; a
 * jealous side-eye moves the eyes and barely the head). Large gaze shifts
 * often bring a blink with them, as in people.
 *
 * Angles are radians relative to looking straight at the viewer: yaw + is
 * toward screen right, pitch + is up.
 */

import type { GazeRecipe } from "./moods.ts";
import { approach } from "./motion.ts";

/** A point in camera space, metres (x right, y up, z toward the viewer). */
export type GazePoint = { x: number; y: number; z?: number };

let viewerPoint: GazePoint | null = null;

/**
 * Feed where the viewer is, in camera space (metres from the camera, x right,
 * y up). A camera-based face tracker can call this every frame; pass null to
 * go back to the camera itself.
 */
export function setGazeTarget(point: GazePoint | null) {
  viewerPoint = point ? { x: point.x, y: point.y, z: point.z ?? 0 } : null;
}

export function gazeTarget(): GazePoint | null {
  return viewerPoint;
}

export type GazeOutput = {
  /** Eye direction (fast). */
  eyeYaw: number;
  eyePitch: number;
  /** Head direction (slow, follows the eyes partway). */
  headYaw: number;
  headPitch: number;
  /** True on the frame a gaze shift wants a blink. */
  blink: boolean;
};

/** Least seconds between switches of the side she looks away to. */
const SIDE_HOLD = 8;

type Fixation = { yaw: number; pitch: number; away: boolean };

/**
 * Stateful but deterministic given its random source, so it can be tested.
 */
export class GazeController {
  private fixation: Fixation = { yaw: 0, pitch: 0, away: false };
  private jitter = { yaw: 0, pitch: 0 };
  private eye = { yaw: 0, pitch: 0 };
  private head = { yaw: 0, pitch: 0 };
  private shiftAt = 1.5;
  private saccadeAt = 0.4;
  private fresh = false;
  /** Which side she looks away to; sticky so a sulk keeps to one side. */
  side = 1;
  private sideAt = -Infinity;

  constructor(private random: () => number = Math.random) {}

  update(t: number, dt: number, gaze: GazeRecipe, options: { thinking?: boolean; still?: boolean } = {}): GazeOutput {
    let blink = false;
    const r = this.random;
    const avert = options.thinking ? 0.9 : Math.min(0.95, Math.max(0, gaze.avert));

    if (t >= this.shiftAt) {
      const from = this.fixation;
      let next: Fixation;
      const first = this.fresh;
      this.fresh = false;
      // Right after a new mood, a mood that avoids your eyes looks away at once.
      if (!from.away && (first ? avert > 0.5 : r() < avert)) {
        // Switching sides swings a turned-away head right across, so it's rare
        // and never within SIDE_HOLD seconds of the last switch.
        if (r() < 0.08 && t - this.sideAt >= SIDE_HOLD) {
          this.side = -this.side;
          this.sideAt = t;
        }
        const yaw = options.thinking ? 0.3 : gaze.awayYaw;
        const pitch = options.thinking ? 0.22 : gaze.awayPitch;
        next = { yaw: this.side * yaw * (0.8 + r() * 0.4), pitch: pitch * (0.8 + r() * 0.4), away: true };
        // Away holds longer the more she wants to avoid you.
        this.shiftAt = t + 0.8 + r() * 1.4 + avert * 1.6;
      } else {
        next = { yaw: 0, pitch: 0, away: false };
        // A high avert makes contact a brief peek back.
        const hold = avert > 0.6 ? 0.35 + r() * 0.6 : 1.4 + r() * 2.8 * (1 - avert);
        this.shiftAt = t + hold;
      }
      const distance = Math.hypot(next.yaw - from.yaw, next.pitch - from.pitch);
      if (distance > 0.15 && r() < 0.7) blink = true;
      this.fixation = next;
      this.jitter = { yaw: 0, pitch: 0 };
    }

    // Small saccades while fixating (eye only, ~1°).
    if (!options.still && gaze.saccades > 0 && t >= this.saccadeAt) {
      this.jitter = { yaw: (r() - 0.5) * 0.05, pitch: (r() - 0.5) * 0.03 };
      this.saccadeAt = t + (0.4 + r() * 1.2) / Math.max(0.2, gaze.saccades);
    }

    const eyeYaw = this.fixation.yaw + this.jitter.yaw;
    const eyePitch = this.fixation.pitch + this.jitter.pitch;
    // Saccades are fast (~50 ms); the head turns over ~half a second.
    this.eye.yaw = approach(this.eye.yaw, eyeYaw, 40, dt);
    this.eye.pitch = approach(this.eye.pitch, eyePitch, 40, dt);
    const follow = Math.min(1, Math.max(0, gaze.headFollow));
    const headRate = options.still ? 1.5 : 3.5;
    this.head.yaw = approach(this.head.yaw, this.fixation.yaw * follow, headRate, dt);
    this.head.pitch = approach(this.head.pitch, this.fixation.pitch * follow, headRate, dt);

    return { eyeYaw: this.eye.yaw, eyePitch: this.eye.pitch, headYaw: this.head.yaw, headPitch: this.head.pitch, blink };
  }

  /** A new mood arrived: decide where to look almost at once, from eye contact. */
  react(t: number) {
    this.fixation = { yaw: this.fixation.yaw, pitch: this.fixation.pitch, away: false };
    this.shiftAt = t + 0.12;
    this.fresh = true;
  }
}
