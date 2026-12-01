/**
 * What the stage's state looks like on Live2D's Haru: pure maths from the
 * shared mood blend (the same {@link MoodMixer} recipes the 3D stage uses),
 * lip sync, blink, and gaze to Haru's parameter values.
 *
 * The mood recipes are written as VRoid face morphs (BRW_Angry, EYE_Joy, …).
 * Each morph is mapped onto Haru's own parameters here, with the directions
 * taken from Haru's expressions (F01–F08.exp3.json): F03 (angry) pulls the
 * brows down with BrowForm -1 and EyeForm -1, F04 (sad) lifts BrowAngle and
 * sets EyeForm +1, F05 closes the eyes into smile arcs, F06 (surprise) opens
 * the eyes past 1 and shrinks the pupils with EyeBallForm, F07 adds ParamTere
 * (the blush). Haru also has ParamTear for tears.
 */

import type { FaceMorph, FaceOutput } from "../moods.ts";

/** Every Haru parameter the stage drives. Values outside a parameter's range are clamped by the model. */
export const HARU_PARAMS = [
  "ParamAngleX",
  "ParamAngleY",
  "ParamAngleZ",
  "ParamTere",
  "ParamEyeLOpen",
  "ParamEyeROpen",
  "ParamEyeLSmile",
  "ParamEyeRSmile",
  "ParamEyeForm",
  "ParamEyeBallForm",
  "ParamTear",
  "ParamEyeBallX",
  "ParamEyeBallY",
  "ParamBrowLY",
  "ParamBrowRY",
  "ParamBrowLX",
  "ParamBrowRX",
  "ParamBrowLAngle",
  "ParamBrowRAngle",
  "ParamBrowLForm",
  "ParamBrowRForm",
  "ParamMouthForm",
  "ParamMouthOpenY",
  "ParamBodyAngleX",
  "ParamBodyAngleY",
  "ParamBodyAngleZ",
  "ParamBreath",
  "ParamArmLA",
  "ParamArmRA",
] as const;

export type HaruParam = (typeof HARU_PARAMS)[number];
export type HaruValues = Record<HaruParam, number>;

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
 * Haru's MouthForm runs from -1 (corners down, rounder) to +1 (smile, spread).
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

/** Haru's parameter values for one frame. */
export function haruValues(face: FaceOutput, blush: number, tears: number, pose: HaruPose): HaruValues {
  const m = face.morphs;
  const brows = browsFor(m);
  const eyes = eyesFor(m, face.blink);
  const mouth = mouthFor(face);

  // Head: Haru turns ±30°. The eyes lead and the head follows (the gaze controller's headYaw).
  const yaw = (pose.turn + pose.headYaw) * DEG * 0.9 + pose.sway * 3 + pose.shiver * 1.2;
  const pitch = pose.chin * DEG * 1.1 + pose.headPitch * DEG * 0.9 + pose.hop * 4 + pose.breathe * 0.6;
  const roll = -pose.tilt * DEG * 1.1 + pose.sway * 1.5 + pose.shiver * 0.8;

  return {
    ParamAngleX: clamp(yaw, -30, 30),
    ParamAngleY: clamp(pitch, -30, 30),
    ParamAngleZ: clamp(roll, -30, 30),
    ParamTere: clamp(blush, 0, 1),
    ParamEyeLOpen: eyes.open,
    ParamEyeROpen: eyes.open,
    ParamEyeLSmile: eyes.smile,
    ParamEyeRSmile: eyes.smile,
    ParamEyeForm: eyes.form,
    ParamEyeBallForm: eyes.ballForm,
    // Haru's tears only well at the lower lids, so let them reach full sooner.
    ParamTear: clamp(tears * 1.3, 0, 1),
    // Eyes reach their edge around 0.35 rad off the viewer.
    ParamEyeBallX: clamp(pose.eyeYaw / 0.35, -1, 1),
    ParamEyeBallY: clamp(pose.eyePitch / 0.3, -1, 1),
    ParamBrowLY: clamp(brows.y, -1, 1),
    ParamBrowRY: clamp(brows.y, -1, 1),
    ParamBrowLX: clamp(brows.x, -1, 1),
    ParamBrowRX: clamp(brows.x, -1, 1),
    ParamBrowLAngle: clamp(brows.angle, -1, 1),
    ParamBrowRAngle: clamp(brows.angle, -1, 1),
    ParamBrowLForm: clamp(brows.form, -1, 1),
    ParamBrowRForm: clamp(brows.form, -1, 1),
    ParamMouthForm: mouth.form,
    ParamMouthOpenY: mouth.open,
    // Body: a fraction of the head turn, the lean, and the idle sway (Haru's body turns ±10).
    ParamBodyAngleX: clamp(pose.turn * DEG * 0.35 + pose.sway * 2.5, -10, 10),
    ParamBodyAngleY: clamp(pose.lean * DEG * 1.2 + pose.hop * 3, -10, 10),
    ParamBodyAngleZ: clamp(-pose.tilt * DEG * 0.3 + pose.sway * 1.2, -10, 10),
    ParamBreath: clamp((pose.breathe + 1) / 2, 0, 1),
    ParamArmLA: clamp(pose.arms * 6, -10, 10),
    ParamArmRA: clamp(pose.arms * 6, -10, 10),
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
