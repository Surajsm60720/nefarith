/**
 * The stage's own parameter space: pure maths from the shared mood blend (the
 * {@link MoodMixer} recipes in moods.ts), lip sync, blink, and gaze
 * to one set of values, under the ids of Live2D's standard sample Haru
 * (PARAM_ANGLE_X, PARAM_EYE_L_OPEN, …). Each model's rig profile (rigs.ts)
 * then maps these onto its own parameters.
 *
 * The mood recipes are written as face shapes (BRW_Angry, EYE_Joy, …);
 * each is mapped here onto brows, eyes, and mouth, with directions following
 * the usual Cubism conventions: angry pulls the brows down (BrowForm −1,
 * EyeForm −1), sad lifts their inner ends (BrowAngle +), a smile closes the
 * eyes into arcs (EyeSmile), surprise opens them wide and shrinks the pupils.
 *
 * Ranges: angles ±30, body ±10, eyes open 0..1 (rest 1), mouth form −1..1.
 * The life layer's values (cheek puff, squeeze, furrow, arms, hand to face,
 * shoulder) rest at 0 here and are written by life.ts `applyLife`: arms run
 * −1 (in, against her) .. +1 (out, raised), forearms and hands −1..1, cheek
 * puff, squeeze, furrow and hand-to-face 0..1.
 */

import { moodClosure, type FaceMorph, type FaceOutput } from "../moods.ts";

/** Every value the stage drives. Values outside a model parameter's range are clamped by the model. */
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
  // Life layer (life.ts): rest at 0, written by applyLife; rigs without them skip them.
  "PARAM_CHEEK_PUFF",
  "PARAM_EYE_SQUEEZE",
  "PARAM_BROW_FURROW",
  "PARAM_ARM_L_A",
  "PARAM_ARM_R_A",
  "PARAM_ARM_L_B",
  "PARAM_ARM_R_B",
  "PARAM_HAND_L",
  "PARAM_HAND_R",
  "PARAM_HAND_FACE",
  "PARAM_HAND_FACE_POS",
  "PARAM_SHOULDER",
] as const;

export type HaruParam = (typeof HARU_PARAMS)[number];
export type HaruValues = Record<HaruParam, number>;

/** Body and head state for one frame, in radians. */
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
  /** Breathing phase -1..1 and idle sway -1..1, already scaled by energy. */
  breathe: number;
  sway: number;
  /** Laugh bounce 0..1, and the startle's flinch 0..1 (one pulse, see moods.ts startleAt). */
  hop: number;
  startle: number;
};

const DEG = 180 / Math.PI;

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

type Morphs = Record<FaceMorph, number>;

/** Brows from the brow morphs (signs as in the header). */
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
  // Lids lowered by a mood (sleepy, cross, sad) soften the eyes but never close
  // them past SOFT_LID_MAX (moods.ts); only smile arcs (joy, fun) close them further.
  const closure = moodClosure(m);
  const wide = clamp(0.6 * m.EYE_Spread + 0.8 * m.EYE_Surprised, 0, 1);
  // The blink is already the share the mood left open (composeFace), so a full
  // blink shuts the eyes from any mood; wide shapes have given way to it there.
  const open = clamp(1 - closure - blink + wide * 0.4 * (1 - blink), 0, 1.4);
  return {
    open,
    smile: clamp(m.EYE_Joy + 0.8 * m.EYE_Fun, 0, 1),
    form: clamp(0.8 * m.EYE_Sorrow - 1 * m.EYE_Angry, -1, 1),
    ballForm: clamp(-0.7 * m.EYE_Surprised, -1, 0),
  };
}

/**
 * Mouth: lip sync owns the opening; vowel shape and mood pull the corners.
 * MouthForm runs from -1 (corners down, rounder) to +1 (smile, spread);
 * this returns the offset from her resting mouth.
 */
export function mouthFor(face: FaceOutput) {
  const m = face.morphs;
  const v = face.visemes;
  const speech = clamp(v.aa + v.ih + v.ou + v.ee + v.oh, 0, 1);
  // A mood's own open mouth (a grin, a gasp) gives way while she talks (the
  // smoothed talking level, not the jaw, so it never pops open between
  // syllables); a small mouth narrows it, never speech.
  const moodOpen =
    Math.max(0.45 * m.MTH_Joy, 0.5 * m.MTH_Surprised, 0.35 * m.MTH_Large) * (1 - 0.6 * m.MTH_Small) * (1 - clamp(face.talk ?? 0, 0, 1));
  const open = Math.max(speech * 1.05, moodOpen);
  const moodForm =
    1 * m.MTH_Fun + 0.8 * m.MTH_Joy + 0.6 * m.MTH_Up - 1 * m.MTH_Angry - 0.9 * m.MTH_Sorrow - 0.7 * m.MTH_Down -
    0.35 * m.MTH_Small - 0.5 * m.MTH_U - 0.6 * m.MTH_Surprised;
  // Spread vowels (e, i) widen toward a smile shape; round ones (o, u) pull in.
  const vowelForm = speech > 0 ? (0.55 * (v.ee + v.ih) - 0.65 * (v.ou + v.oh)) / Math.max(speech, 1e-3) : 0;
  const form = moodForm + vowelForm * speech;
  return { open: clamp(open, 0, 1), form: clamp(form, -1, 1) };
}

/** A resting mouth: a little above neutral. */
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

/** The stage's values for one frame. */
export function haruValues(face: FaceOutput, pose: HaruPose, restMouth = REST_MOUTH, blush = 0): HaruValues {
  const m = face.morphs;
  const brows = browsFor(m);
  const eyes = eyesFor(m, face.blink);
  const mouth = mouthFor(face);

  // Head turns ±30°. The eyes lead and the head follows (the gaze controller's headYaw).
  // The startle: a quick pull back, chin tucked a touch, shoulders drawn in; then gone.
  const yaw = (pose.turn + pose.headYaw) * DEG * 0.9 + pose.sway * 3;
  const pitch = pose.chin * DEG * 1.1 + pose.headPitch * DEG * 0.9 + pose.hop * 4 + pose.breathe * 0.6 - pose.startle * 3;
  const roll = -pose.tilt * DEG * 1.1 + pose.sway * 1.5;

  return {
    PARAM_ANGLE_X: clamp(yaw, -30, 30),
    PARAM_ANGLE_Y: clamp(pitch, -30, 30),
    PARAM_ANGLE_Z: clamp(roll, -30, 30),
    PARAM_TERE: clamp(blush, 0, 1),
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
    // Body: a fraction of the head turn, the lean, and the idle sway (bodies turn ±10).
    PARAM_BODY_ANGLE_X: clamp(pose.turn * DEG * 0.35 + pose.sway * 2.5, -10, 10),
    PARAM_BODY_ANGLE_Y: clamp(pose.lean * DEG * 1.2 + pose.hop * 3 - pose.startle * 4, -10, 10),
    PARAM_BODY_ANGLE_Z: clamp(-pose.tilt * DEG * 0.3 + pose.sway * 1.2, -10, 10),
    // A startle catches the breath: a quick gasp in.
    PARAM_BREATH: clamp((pose.breathe + 1) / 2 + pose.startle * 0.5, 0, 1),
    PARAM_CHEEK_PUFF: 0,
    PARAM_EYE_SQUEEZE: 0,
    PARAM_BROW_FURROW: 0,
    PARAM_ARM_L_A: 0,
    PARAM_ARM_R_A: 0,
    PARAM_ARM_L_B: 0,
    PARAM_ARM_R_B: 0,
    PARAM_HAND_L: 0,
    PARAM_HAND_R: 0,
    PARAM_HAND_FACE: 0,
    PARAM_HAND_FACE_POS: 0,
    PARAM_SHOULDER: 0,
  };
}

/**
 * Where the viewer is, as angles for the gaze: a tracked point in camera
 * space (metres, x right, y up) seen from a portrait about `distance` away.
 */
export function viewerAngles(point: { x: number; y: number } | null, distance = 0.6): { yaw: number; pitch: number } {
  if (!point) return { yaw: 0, pitch: 0 };
  return { yaw: Math.atan2(point.x, distance), pitch: Math.atan2(point.y, distance) };
}
