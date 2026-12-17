/**
 * Touching her on stage: where a press lands on her (zones), how a rub on her
 * head builds up (PatMeter), how repeated taps escalate (TouchTally), when she
 * may say something again (LineGate), what her face does (reactionFor), and
 * the spring that carries her when she's dragged.
 *
 * Pure maths and data, no DOM or renderer, so it can be tested. Live2DStage
 * feeds it pointer positions in her model space from its frame loop; the page
 * asks the hub for her line (apps/hub/stage-touch.ts) when a reaction is due.
 *
 * Model space is the Live2D model's: y up. Zones are measured from her face
 * (the rig's face parts), in face heights down and face widths across, so one
 * set of numbers fits every model; a rig can trim them (rigs.ts `touch`).
 */

import type { Mood } from "./moods.ts";

export type TouchZone = "head" | "face" | "arm" | "chest" | "belly";
/** What she reacts to: a zone, or a rub on her head (pat), or being dragged. Same names as the hub's. */
export type TouchKind = "pat" | "face" | "arm" | "chest" | "belly" | "drag";

/** Levels each kind escalates through, as in apps/hub/stage-touch-lines.ts. */
export const TOUCH_LEVELS: Readonly<Record<TouchKind, number>> = { pat: 3, face: 2, arm: 2, chest: 3, belly: 3, drag: 1 };

export type Box = { minX: number; maxX: number; minY: number; maxY: number };

/**
 * Where each zone is, from the face's centre: heights in face heights (up is
 * positive), half-widths in face widths. Anime proportions: shoulders about a
 * face below the chin, the chest under them, the stomach under that.
 */
export type TouchFrame = {
  /** The top of the head pat area (hair included). */
  headTop: number;
  /** Half-width of the head area. */
  headHalf: number;
  /** Inside the face box, above this is forehead and fringe: a pat, not a poke on the face. */
  faceTop: number;
  /** Half-width of the face itself. */
  faceHalf: number;
  /** The bottom of the neck and shoulders (a tap there is like a tap on the arm). */
  shoulderBottom: number;
  chestBottom: number;
  bellyBottom: number;
  /** Half-width of the torso; outside it, to `armHalf`, are her arms. */
  bodyHalf: number;
  armHalf: number;
};

export const DEFAULT_TOUCH_FRAME: TouchFrame = {
  headTop: 1.5,
  headHalf: 1.05,
  faceTop: 0.22,
  faceHalf: 0.55,
  shoulderBottom: -1.05,
  chestBottom: -2.05,
  bellyBottom: -3.4,
  bodyHalf: 0.8,
  armHalf: 2.1,
};

/** A model's own hit area (model3.json HitAreas), measured at rest and named to a zone. */
export type HitArea = { zone: TouchZone; box: Box };

/** A model3.json HitArea name ("Head", "Body", "HitAreaHead"…) as a zone, or null if it isn't one. */
export function zoneForHitArea(name: string): TouchZone | null {
  const n = name.toLowerCase();
  if (/head|hair/.test(n)) return "head";
  if (/face|cheek/.test(n)) return "face";
  if (/arm|hand/.test(n)) return "arm";
  if (/belly|stomach|tummy|waist/.test(n)) return "belly";
  if (/chest|bust|body/.test(n)) return "chest";
  return null;
}

function inBox(box: Box, x: number, y: number): boolean {
  return x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY;
}

/**
 * Which part of her a point in model space is on: the model's own hit areas
 * first, then the frame around her face. Null below the stomach or off to the side.
 */
export function zoneAt(x: number, y: number, face: Box, frame: TouchFrame = DEFAULT_TOUCH_FRAME, areas: readonly HitArea[] = []): TouchZone | null {
  for (const area of areas) if (inBox(area.box, x, y)) return area.zone;
  const fw = Math.max(face.maxX - face.minX, 1e-6);
  const fh = Math.max(face.maxY - face.minY, 1e-6);
  const u = Math.abs(x - (face.minX + face.maxX) / 2) / fw;
  const v = (y - (face.minY + face.maxY) / 2) / fh;
  if (v > frame.headTop) return null;
  if (v > frame.faceTop) return u <= frame.headHalf ? "head" : null;
  if (v >= -0.5) return u <= frame.faceHalf ? "face" : u <= frame.headHalf ? "head" : null;
  if (v >= frame.shoulderBottom) return u <= frame.armHalf ? "arm" : null;
  if (v >= frame.chestBottom) return u <= frame.bodyHalf ? "chest" : u <= frame.armHalf ? "arm" : null;
  if (v >= frame.bellyBottom) return u <= frame.bodyHalf ? "belly" : u <= frame.armHalf ? "arm" : null;
  return null;
}

/** Zone boxes in model space, for the dev overlay and screenshots. */
export function zoneBoxes(face: Box, frame: TouchFrame = DEFAULT_TOUCH_FRAME): Record<TouchZone, Box> {
  const fw = face.maxX - face.minX;
  const fh = face.maxY - face.minY;
  const cx = (face.minX + face.maxX) / 2;
  const cy = (face.minY + face.maxY) / 2;
  const box = (half: number, top: number, bottom: number): Box => ({ minX: cx - half * fw, maxX: cx + half * fw, minY: cy + bottom * fh, maxY: cy + top * fh });
  return {
    head: box(frame.headHalf, frame.headTop, frame.faceTop),
    face: box(frame.faceHalf, frame.faceTop, -0.5),
    arm: box(frame.armHalf, -0.5, frame.bellyBottom),
    chest: box(frame.bodyHalf, frame.shoulderBottom, frame.chestBottom),
    belly: box(frame.bodyHalf, frame.chestBottom, frame.bellyBottom),
  };
}

/** The kind of reaction a tap on a zone gets (a tap on her head is a short pat). */
export function kindForZone(zone: TouchZone): TouchKind {
  return zone === "head" ? "pat" : zone;
}

// ---------- Head pats ----------

/** How far up the meter each face height of rubbing goes (about two seconds of rubbing to the second level). */
const RUB_GAIN = 0.1;
/** One frame's rub counts at most this many face heights, so a flick isn't a long rub. */
const RUB_STEP_MAX = 0.25;
/** A tap on the head: a short pat. */
const TAP_GAIN = 0.16;
/** Where each pat level starts. */
export const PAT_LEVELS = [0.12, 0.5, 0.86] as const;
/** The meter falls this much a second once the rubbing stops… */
const PAT_DECAY = 0.2;
/** …after this pause. */
const PAT_HOLD = 0.6;

/**
 * A rub on her head builds an intensity 0..1 that falls away when it stops.
 * Each level reached reacts once; the meter has to fall back below the first
 * level before the levels can react again.
 */
export class PatMeter {
  value = 0;
  private fired = 0;
  private lastRub = -Infinity;

  /** The pointer moved this many face heights while pressed on her head. */
  rub(distance: number, t: number) {
    if (!(distance > 0)) return;
    this.value = Math.min(1, this.value + Math.min(distance, RUB_STEP_MAX) * RUB_GAIN);
    this.lastRub = t;
  }

  /** A tap on her head. */
  tap(t: number) {
    this.value = Math.min(1, Math.max(this.value + TAP_GAIN, PAT_LEVELS[0] + 0.01));
    this.lastRub = t;
  }

  update(t: number, dt: number) {
    if (t - this.lastRub > PAT_HOLD) this.value = Math.max(0, this.value - PAT_DECAY * dt);
    if (this.value < PAT_LEVELS[0] * 0.5) this.fired = 0;
  }

  level(): number {
    let level = 0;
    for (const start of PAT_LEVELS) if (this.value >= start) level += 1;
    return level;
  }

  /** The level to react to now: one she hasn't reacted to since the meter last ran down, or 0. */
  due(): number {
    const level = this.level();
    return level > this.fired ? level : 0;
  }

  /** She reacted to this level. */
  mark(level: number) {
    this.fired = Math.max(this.fired, level);
  }
}

// ---------- Repeated taps ----------

/** Taps within this many seconds of each other count as "again". */
export const TALLY_WINDOW = 10;

/** Chest and stomach share a count: poking one then the other is still "again". */
function tallyGroup(kind: TouchKind): string {
  return kind === "chest" || kind === "belly" ? "body" : kind;
}

/** Counts recent taps on each part of her: the first is level 1, the next level 2, up to the kind's top. */
export class TouchTally {
  private readonly hits = new Map<string, number[]>();

  hit(kind: TouchKind, t: number): number {
    const group = tallyGroup(kind);
    const recent = (this.hits.get(group) ?? []).filter((at) => t - at < TALLY_WINDOW);
    recent.push(t);
    this.hits.set(group, recent);
    return Math.min(recent.length, TOUCH_LEVELS[kind]);
  }

  /** Start counting again (after she turned away). */
  reset(kind: TouchKind) {
    this.hits.delete(tallyGroup(kind));
  }
}

// ---------- When she speaks ----------

/** Least seconds between two lines, whatever was touched. */
export const LINE_GAP = 2.6;
/** After a kind's top level, it gets faces but no lines for this long: she turned away, or the pats are done. */
export const TOP_QUIET: Readonly<Record<TouchKind, number>> = { pat: 8, face: 5, arm: 5, chest: 7, belly: 7, drag: 4 };

/** Whether a touch may bring a line now, or only a face: keeps her from chattering. */
export class LineGate {
  private lastAt = -Infinity;
  private readonly quietUntil = new Map<string, number>();

  open(t: number, kind: TouchKind): boolean {
    return t - this.lastAt >= LINE_GAP && t >= (this.quietUntil.get(tallyGroup(kind)) ?? -Infinity);
  }

  /** Still turned away after the top level: a touch there gets nothing new. */
  quiet(t: number, kind: TouchKind): boolean {
    return t < (this.quietUntil.get(tallyGroup(kind)) ?? -Infinity);
  }

  said(t: number, kind: TouchKind, level: number) {
    this.lastAt = t;
    if (level >= TOUCH_LEVELS[kind]) this.quietUntil.set(tallyGroup(kind), t + TOP_QUIET[kind]);
  }
}

// ---------- Her face ----------

export type TouchReaction = {
  mood: Mood;
  intensity: number;
  /** How far she draws back, 0..1 (a step back and a lean away). */
  recoil: number;
  /** She turns her head and eyes away (the top level on her chest or stomach). */
  away: boolean;
  /** How long the face holds before her own mood comes back, seconds. */
  hold: number;
};

type R = [mood: Mood, intensity: number, recoil?: number, away?: boolean];
type Table = Record<TouchKind, R[]>;

/**
 * Each companion's faces, by kind and level. "scared" is the surprised flinch
 * (eyes wide, a startle), "flustered" the blush, "tsundere" the pout,
 * "laughing" the giggle. A step back on her chest and stomach, and at the top
 * level she turns away.
 */
const FACES: Record<string, Table> = {
  nef: {
    pat: [["happy", 0.35], ["happy", 0.6], ["flustered", 0.5]],
    face: [["scared", 0.3], ["tsundere", 0.45]],
    arm: [["happy", 0.25], ["tsundere", 0.35]],
    chest: [["flustered", 0.6, 0.6], ["angry", 0.45, 0.7], ["angry", 0.6, 0.8, true]],
    belly: [["scared", 0.4, 0.4], ["tsundere", 0.55, 0.5], ["angry", 0.55, 0.7, true]],
    drag: [["scared", 0.55]],
  },
  yuri: {
    pat: [["happy", 0.4], ["happy", 0.7], ["laughing", 0.45]],
    face: [["happy", 0.35], ["tsundere", 0.3]],
    arm: [["happy", 0.3], ["happy", 0.45]],
    chest: [["flustered", 0.5, 0.5], ["tsundere", 0.55, 0.6], ["angry", 0.45, 0.7, true]],
    belly: [["laughing", 0.4, 0.3], ["flustered", 0.5, 0.5], ["tsundere", 0.6, 0.7, true]],
    drag: [["scared", 0.4]],
  },
  capella: {
    pat: [["tsundere", 0.5], ["flustered", 0.6], ["flustered", 0.9]],
    face: [["scared", 0.45], ["angry", 0.5]],
    arm: [["tsundere", 0.5], ["angry", 0.45]],
    chest: [["flustered", 0.9, 0.8], ["angry", 0.7, 0.8], ["angry", 0.85, 0.9, true]],
    belly: [["flustered", 0.7, 0.6], ["angry", 0.6, 0.7], ["angry", 0.8, 0.8, true]],
    drag: [["scared", 0.5]],
  },
  amethyst: {
    pat: [["flustered", 0.45], ["happy", 0.6], ["flustered", 0.8]],
    face: [["scared", 0.5], ["flustered", 0.6]],
    arm: [["flustered", 0.4], ["scared", 0.35]],
    chest: [["flustered", 0.85, 0.8], ["scared", 0.6, 0.8], ["flustered", 0.9, 0.9, true]],
    belly: [["flustered", 0.6, 0.6], ["scared", 0.5, 0.7], ["flustered", 0.8, 0.8, true]],
    drag: [["scared", 0.7]],
  },
  sonora: {
    pat: [["happy", 0.6], ["laughing", 0.6], ["laughing", 0.9]],
    face: [["laughing", 0.45], ["happy", 0.5]],
    arm: [["happy", 0.5], ["laughing", 0.5]],
    chest: [["flustered", 0.6, 0.5], ["tsundere", 0.6, 0.6], ["angry", 0.45, 0.7, true]],
    belly: [["laughing", 0.7, 0.3], ["laughing", 0.9, 0.4], ["tsundere", 0.55, 0.6, true]],
    drag: [["laughing", 0.6]],
  },
};

/** Her face once she's put down again. */
const SET_DOWN: Record<string, R> = {
  nef: ["neutral", 0.3],
  yuri: ["happy", 0.3],
  capella: ["tsundere", 0.55],
  amethyst: ["flustered", 0.45],
  sonora: ["happy", 0.6],
};

function reaction([mood, intensity, recoil = 0, away = false]: R): TouchReaction {
  return { mood, intensity, recoil, away, hold: away ? 4.5 : recoil > 0 ? 3.5 : 3 };
}

/** Her face for a touch: by companion, kind and level (clamped to the kind's levels). */
export function reactionFor(agentId: string, kind: TouchKind, level: number): TouchReaction {
  const table = FACES[agentId] ?? FACES.nef!;
  const levels = table[kind];
  return reaction(levels[Math.max(0, Math.min(levels.length - 1, Math.round(level) - 1))]!);
}

export function setDownReaction(agentId: string): TouchReaction {
  return { ...reaction(SET_DOWN[agentId] ?? SET_DOWN.nef!), hold: 2.5 };
}

/** While she's answering, a touch gets only a lighter face: no line, no step back. */
export function busyReaction(r: TouchReaction): TouchReaction {
  return { ...r, intensity: r.intensity * 0.5, recoil: 0, away: false, hold: Math.min(r.hold, 2) };
}

// ---------- Dragging her ----------

/** A spring with a little give: about 1.5% overshoot (damping ratio 0.8). */
export const DRAG_SPRING = { stiffness: 170, damping: 2 * Math.sqrt(170) * 0.8 } as const;
/** While held she trails the pointer: softer, so she lags a little behind it. */
export const FOLLOW_SPRING = { stiffness: 90, damping: 2 * Math.sqrt(90) * 0.85 } as const;

export type Spring1 = { x: number; v: number };

/**
 * Advance a spring toward `target` by `dt` seconds (semi-implicit Euler in
 * steps of at most 1/120 s, so a long frame can't blow it up). Retargets from
 * where it is, so a grab mid-return just carries on.
 */
export function springStep(s: Spring1, target: number, dt: number, k: number, c: number): void {
  let left = Math.min(Math.max(dt, 0), 0.1);
  while (left > 1e-6) {
    const h = Math.min(left, 1 / 120);
    s.v += (-k * (s.x - target) - c * s.v) * h;
    s.x += s.v * h;
    left -= h;
  }
}

/**
 * Where a drag puts her, in clip space (the canvas is 2 across and 2 high): the point she was picked up
 * by follows the pointer anywhere on the canvas, which covers the whole visible stage; past its edge it
 * stops at the edge.
 */
export function dragReach(pointer: number, grabbed: number): number {
  return Math.max(-1, Math.min(1, pointer)) - grabbed;
}

/**
 * The canvas reaches past her stage box, under the top bar and the dock (`--bleed-top`, `--bleed-bottom`
 * on the stage), so she's never cut at an edge that isn't there. She's still framed in the stage box:
 * a matrix made for that box's clip space, mapped into the canvas's. Column-major; changes `matrix`.
 */
export function intoCanvas(matrix: Float32Array, canvasHeight: number, bleedTop: number, bleedBottom: number): Float32Array {
  if (canvasHeight <= 0 || (bleedTop <= 0 && bleedBottom <= 0)) return matrix;
  const top = Math.max(0, bleedTop);
  const bottom = Math.max(0, bleedBottom);
  const scale = Math.max(1e-6, canvasHeight - top - bottom) / canvasHeight;
  const shift = (bottom - top) / canvasHeight;
  // Row y of the matrix: y' = y·scale + shift·w.
  for (let column = 0; column < 4; column += 1) {
    matrix[column * 4 + 1] = matrix[column * 4 + 1]! * scale + shift * matrix[column * 4 + 3]!;
  }
  return matrix;
}

/** A press becomes a drag after this much travel, in CSS pixels. */
export const DRAG_START_PX = 10;

// ---------- Eyes on the pointer ----------

/** The furthest her eyes turn toward the pointer, radians (eyes at 0.35 rad are at their stops). */
const POINTER_YAW_MAX = 0.42;
const POINTER_PITCH_MAX = 0.32;

/**
 * Where to look for a pointer `dx`, `dy` CSS pixels from her face (y down, as
 * on screen), on a stage `height` pixels tall: as if the screen were about one
 * stage height from her eyes. Yaw + is screen right, pitch + is up.
 */
export function pointerGaze(dx: number, dy: number, height: number): { yaw: number; pitch: number } {
  const distance = Math.max(height, 1) * 1.1;
  const yaw = Math.atan2(dx, distance);
  const pitch = Math.atan2(-dy, distance);
  return {
    yaw: Math.max(-POINTER_YAW_MAX, Math.min(POINTER_YAW_MAX, yaw)),
    pitch: Math.max(-POINTER_PITCH_MAX, Math.min(POINTER_PITCH_MAX, pitch)),
  };
}

// ---------- What the page hears ----------

/** A reaction that wants her to say something: the page asks the hub for the line. */
export type StageTouch = { agentId: string; kind: TouchKind; level: number };
