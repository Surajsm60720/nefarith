/**
 * What the stage's state looks like on Live2D's Haru (the standard sample:
 * twin tails, one-piece dress, arm-change pose): pure maths from the shared
 * mood blend (the same {@link MoodMixer} recipes the 3D stage uses), lip sync,
 * blink, and gaze to Haru's parameter values.
 *
 * The mood recipes are written as VRoid face morphs (BRW_Angry, EYE_Joy, …).
 * Each morph is mapped onto Haru's own parameters here, with the directions
 * taken from Haru's expressions: Angry.exp3 sets EyeForm -1, BrowAngle -0.5,
 * BrowForm -0.5, MouthForm -2; Sad.exp3 sets EyeForm +1, BrowAngle +0.3;
 * Smile.exp3 closes the eyes (EyeOpen -1) into smile arcs (EyeSmile 1);
 * Surprised.exp3 opens them past 1 and shrinks the pupils (EyeBallForm -1);
 * Blushing.exp3 (PARAM_TERE 1 plus a shy face) is applied for blush. This
 * Haru has no tear parameter, so tears don't show.
 *
 * Parameter ranges (from haru.moc3): angles ±30, body ±10, EyeOpen 0..2
 * (rest 1), MouthForm -1..1 with rest +1 (her default smile), ArmA -1..1 (rest
 * 0.5), ArmB -1..5 (rest 0).
 */

import type { FaceMorph, FaceOutput, Mood } from "../moods.ts";

/** Every Haru parameter the stage drives. Values outside a parameter's range are clamped by the model. */
export const HARU_PARAMS = [
  "PARAM_ANGLE_X",
  "PARAM_ANGLE_Y",
  "PARAM_ANGLE_Z",
  "PARAM_TERE",
  "PARAM_EYE_L_OPEN",
  "PARAM_EYE_R_OPEN",
  "PARAM_EYE_L_SMILE",
  "PARAM_EYE_R_SMILE",
  "PARAM_EYE_FORM",
  "PARAM_EYE_BALL_FORM",
  "PARAM_EYE_BALL_X",
  "PARAM_EYE_BALL_Y",
  "PARAM_BROW_L_Y",
  "PARAM_BROW_R_Y",
  "PARAM_BROW_L_X",
  "PARAM_BROW_R_X",
  "PARAM_BROW_L_ANGLE",
  "PARAM_BROW_R_ANGLE",
  "PARAM_BROW_L_FORM",
  "PARAM_BROW_R_FORM",
  "PARAM_MOUTH_FORM",
  "PARAM_MOUTH_OPEN_Y",
  "PARAM_BODY_ANGLE_X",
  "PARAM_BODY_ANGLE_Y",
  "PARAM_BODY_ANGLE_Z",
  "PARAM_BREATH",
  "PARAM_ARM_L_A",
  "PARAM_ARM_R_A",
  "PARAM_ARM_L_B",
  "PARAM_ARM_R_B",
] as const;

export type HaruParam = (typeof HARU_PARAMS)[number];
export type HaruValues = Record<HaruParam, number>;

/** One entry of an exp3.json expression. */
export type ExpressionParam = { Id: string; Value: number; Blend?: "Add" | "Multiply" | "Overwrite" };

/**
 * The arm-change pose (haru.pose3.json): each arm is either set A (relaxed,
 * down) or set B (crossed). The framework's pose fades between them when these
 * part "parameters" change, so the switch is a cross-fade, not a pop.
 */
export const ARM_PARTS = {
  relaxed: ["PARTS_01_ARM_L_A_001", "PARTS_01_ARM_R_A_001"],
  crossed: ["PARTS_01_ARM_L_B_001", "PARTS_01_ARM_R_B_001"],
} as const;

/** Moods that fold her arms. */
const CROSSED_MOODS: ReadonlySet<Mood> = new Set(["tsundere", "jealous", "angry"]);

export function armsCrossedFor(mood: Mood): boolean {
  return CROSSED_MOODS.has(mood);
}

/** The pose part values for relaxed or crossed arms. */
export function armParts(crossed: boolean): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of ARM_PARTS.relaxed) out[id] = crossed ? 0 : 1;
  for (const id of ARM_PARTS.crossed) out[id] = crossed ? 1 : 0;
  return out;
}

/** Body and head state for one frame, radians as the 3D stage uses them. */
export type HaruPose = {
  /** Head yaw from the gaze (+ = toward screen right) and pitch (+ = up). */
  headYaw: number;
  headPitch: number;
  /** Eye direction relative to the viewer, radians. */
  eyeYaw: number;
  eyePitch: number;
  /** Mood posture, already smoothed: chin (+ up), tilt, turn away, lean (+ toward viewer). */
  chin: number;
  tilt: number;
  turn: number;
  lean: number;
  /** Arms drawn in (+) or loose (-). */
  arms: number;
  /** Breathing phase -1..1 and idle sway -1..1, already scaled by energy. */
  breathe: number;
  sway: number;
  /** Laugh bounce 0..1 and fear trembling -1..1. */
  hop: number;
  shiver: number;
};

const DEG = 180 / Math.PI;

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

type Morphs = Record<FaceMorph, number>;

/** Brows from the brow morphs. Signs follow Haru's exp3 files (see the header). */
export function browsFor(m: Morphs) {
  return {
    y: -0.65 * m.BRW_Angry + 0.35 * m.BRW_Joy + 0.3 * m.BRW_Fun + 0.9 * m.BRW_Surprised + 0.15 * m.BRW_Sorrow,
    x: -0.5 * m.BRW_Angry - 0.45 * m.BRW_Sorrow,
    angle: -0.9 * m.BRW_Angry + 0.9 * m.BRW_Sorrow + 0.2 * m.BRW_Surprised,
    form: -1 * m.BRW_Angry - 0.7 * m.BRW_Sorrow + 0.7 * m.BRW_Joy + 0.5 * m.BRW_Fun,
  };
}

/**
 * Eye openness, smile arcs, and shape. `blink` is what composeFace left for
 * the blink (it already gives way to mood closure).
 */
export function eyesFor(m: Morphs, blink: number) {
  const closure = clamp(m.EYE_Close + m.EYE_Joy + 0.5 * m.EYE_Fun + 0.3 * m.EYE_Angry + 0.25 * m.EYE_Sorrow, 0, 1);
  const wide = clamp(0.6 * m.EYE_Spread + 0.8 * m.EYE_Surprised, 0, 1);
  // A blink closes what is left; wide eyes give way to it.
  const open = clamp((1 - closure) * (1 - blink) + wide * 0.4 * (1 - blink), 0, 1.4);
  return {
    open,
    smile: clamp(m.EYE_Joy + 0.8 * m.EYE_Fun, 0, 1),
    form: clamp(0.8 * m.EYE_Sorrow - 1 * m.EYE_Angry, -1, 1),
    ballForm: clamp(-0.7 * m.EYE_Surprised, -1, 0),
  };
}

/**
 * Mouth: lip sync owns the opening; vowel shape and mood pull the corners.
 * Haru's MouthForm runs from -1 (corners down, rounder) to +1 (smile, spread);
 * this returns the offset from her resting mouth.
 */
export function mouthFor(face: FaceOutput) {
  const m = face.morphs;
  const v = face.visemes;
  const speech = clamp(v.aa + v.ih + v.ou + v.ee + v.oh, 0, 1);
  const open = Math.max(
    speech * 1.05,
    0.45 * m.MTH_Joy,
    0.5 * m.MTH_Surprised,
    0.35 * m.MTH_Large,
  ) * (1 - 0.6 * m.MTH_Small * (1 - speech));
  const moodForm =
    1 * m.MTH_Fun + 0.8 * m.MTH_Joy + 0.6 * m.MTH_Up - 1 * m.MTH_Angry - 0.9 * m.MTH_Sorrow - 0.7 * m.MTH_Down -
    0.35 * m.MTH_Small - 0.5 * m.MTH_U - 0.6 * m.MTH_Surprised;
  // Spread vowels (e, i) widen toward a smile shape; round ones (o, u) pull in.
  const vowelForm = speech > 0 ? (0.55 * (v.ee + v.ih) - 0.65 * (v.ou + v.oh)) / Math.max(speech, 1e-3) : 0;
  const form = moodForm + vowelForm * speech;
  return { open: clamp(open, 0, 1), form: clamp(form, -1, 1) };
}

/** Her resting MouthForm: Haru's default is a full smile (+1); Nef's is drier. */
export const REST_MOUTH = 0.35;

/**
 * Each companion's resting mouth, from her character note: Nef dry and
 * knowing, Yuri a calm warmth, Ellie a "hmph", corners just down, Amy a
 * shy small smile, Sunny a big bright one.
 */
export const REST_MOUTHS: Readonly<Record<string, number>> = {
  nef: REST_MOUTH,
  yuri: 0.55,
  capella: -0.1,
  amethyst: 0.4,
  sonora: 0.9,
};

export function restMouthFor(agentId: string): number {
  return REST_MOUTHS[agentId] ?? REST_MOUTH;
}

/** Haru's parameter values for one frame, before blush. */
export function haruValues(face: FaceOutput, pose: HaruPose, crossed = false, restMouth = REST_MOUTH): HaruValues {
  const m = face.morphs;
  const brows = browsFor(m);
  const eyes = eyesFor(m, face.blink);
  const mouth = mouthFor(face);

  // Head: Haru turns ±30°. The eyes lead and the head follows (the gaze controller's headYaw).
  const yaw = (pose.turn + pose.headYaw) * DEG * 0.9 + pose.sway * 3 + pose.shiver * 1.2;
  const pitch = pose.chin * DEG * 1.1 + pose.headPitch * DEG * 0.9 + pose.hop * 4 + pose.breathe * 0.6;
  const roll = -pose.tilt * DEG * 1.1 + pose.sway * 1.5 + pose.shiver * 0.8;

  return {
    PARAM_ANGLE_X: clamp(yaw, -30, 30),
    PARAM_ANGLE_Y: clamp(pitch, -30, 30),
    PARAM_ANGLE_Z: clamp(roll, -30, 30),
    PARAM_TERE: 0,
    PARAM_EYE_L_OPEN: eyes.open,
    PARAM_EYE_R_OPEN: eyes.open,
    PARAM_EYE_L_SMILE: eyes.smile,
    PARAM_EYE_R_SMILE: eyes.smile,
    PARAM_EYE_FORM: eyes.form,
    PARAM_EYE_BALL_FORM: eyes.ballForm,
    // Eyes reach their edge around 0.35 rad off the viewer.
    PARAM_EYE_BALL_X: clamp(pose.eyeYaw / 0.35, -1, 1),
    PARAM_EYE_BALL_Y: clamp(pose.eyePitch / 0.3, -1, 1),
    PARAM_BROW_L_Y: clamp(brows.y, -1, 1),
    PARAM_BROW_R_Y: clamp(brows.y, -1, 1),
    PARAM_BROW_L_X: clamp(brows.x, -1, 1),
    PARAM_BROW_R_X: clamp(brows.x, -1, 1),
    PARAM_BROW_L_ANGLE: clamp(brows.angle, -1, 1),
    PARAM_BROW_R_ANGLE: clamp(brows.angle, -1, 1),
    PARAM_BROW_L_FORM: clamp(brows.form, -1, 1),
    PARAM_BROW_R_FORM: clamp(brows.form, -1, 1),
    PARAM_MOUTH_FORM: clamp(restMouth + mouth.form, -1, 1),
    PARAM_MOUTH_OPEN_Y: mouth.open,
    // Body: a fraction of the head turn, the lean, and the idle sway (Haru's body turns ±10).
    PARAM_BODY_ANGLE_X: clamp(pose.turn * DEG * 0.35 + pose.sway * 2.5, -10, 10),
    PARAM_BODY_ANGLE_Y: clamp(pose.lean * DEG * 1.2 + pose.hop * 3, -10, 10),
    PARAM_BODY_ANGLE_Z: clamp(-pose.tilt * DEG * 0.3 + pose.sway * 1.2, -10, 10),
    PARAM_BREATH: clamp((pose.breathe + 1) / 2, 0, 1),
    // Relaxed arms hang at rest 0.5 and draw in or loosen with the mood; the
    // crossed set (B) holds the fold her own motions use, with a breath of movement.
    PARAM_ARM_L_A: clamp(0.5 + pose.arms * 0.8, -1, 1),
    PARAM_ARM_R_A: clamp(0.5 + pose.arms * 0.8, -1, 1),
    PARAM_ARM_L_B: crossed ? clamp(CROSSED_ARM_L + pose.breathe * 0.1, -1, 5) : 0,
    PARAM_ARM_R_B: crossed ? clamp(CROSSED_ARM_R + pose.breathe * 0.1, -1, 5) : 0,
  };
}

/** Arm B values for the fold, from Haru's own crossed-arm motion (haru_m_05). */
export const CROSSED_ARM_L = 3;
export const CROSSED_ARM_R = -1;

/**
 * Add an exp3 expression on top, scaled by `weight` 0..1, the way the
 * framework blends expressions: Add adds value × weight, Multiply scales by
 * 1 + (value − 1) × weight, Overwrite moves toward value. Ids not driven here are ignored.
 */
export function withExpression(values: HaruValues, expression: readonly ExpressionParam[], weight: number): HaruValues {
  const w = clamp(weight, 0, 1);
  if (w <= 0) return values;
  const out = { ...values };
  for (const p of expression) {
    if (!(p.Id in out)) continue;
    const id = p.Id as HaruParam;
    if (p.Blend === "Multiply") out[id] = out[id] * (1 + (p.Value - 1) * w);
    else if (p.Blend === "Overwrite") out[id] = out[id] + (p.Value - out[id]) * w;
    else out[id] = out[id] + p.Value * w;
  }
  return out;
}

/**
 * Blush through Haru's Blushing expression: its PARAM_TERE (the cheek flush)
 * follows the blush fully; the rest of it (a shy face) at `faceWeight` (half by default), so a
 * blushing tsundere still looks cross.
 */
export function withBlush(values: HaruValues, blushing: readonly ExpressionParam[] | null, blush: number, faceWeight = 0.5): HaruValues {
  if (!blushing) return { ...values, PARAM_TERE: clamp(blush, 0, 1) };
  const tere = blushing.filter((p) => p.Id === "PARAM_TERE");
  const face = blushing.filter((p) => p.Id !== "PARAM_TERE");
  return withExpression(withExpression(values, tere, blush), face, blush * faceWeight);
}

/**
 * Where the viewer is, as angles for the gaze: a tracked point in camera
 * space (metres, x right, y up) seen from a portrait about `distance` away.
 */
export function viewerAngles(point: { x: number; y: number } | null, distance = 0.6): { yaw: number; pitch: number } {
  if (!point) return { yaw: 0, pitch: 0 };
  return { yaw: Math.atan2(point.x, distance), pitch: Math.atan2(point.y, distance) };
}
