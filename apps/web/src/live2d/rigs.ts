/**
 * How each Live2D rig is driven. The stage computes one set of values in its
 * own parameter space (haruParams.ts, named after Live2D's standard Haru, whose
 * ids it uses); a rig profile maps them onto that model's own parameter ids and
 * adds what only it has: switches held at a value, mood-specific parameters,
 * and parts with no switch that are hidden.
 *
 * Ids and ranges were read from each model's cdi3.json / vtube.json and the
 * moc3. Nothing of the models themselves is in this file.
 */

import type { Mood } from "../moods.ts";
import { DEFAULT_TOUCH_FRAME, type TouchFrame } from "../stageTouch.ts";
import type { HaruParam, HaruValues } from "./haruParams.ts";

/** One rig parameter fed from a stage value: rig = offset + scale × value. */
export type ParamTarget = { id: string; scale?: number; offset?: number };

export type RigProfile = {
  id: string;
  /** Stage value → this rig's parameter(s). Unlisted values aren't driven. */
  params: Partial<Record<HaruParam, ParamTarget[]>>;
  /** Parameters held at a value every frame (switches: outfits, accessories). */
  constants?: Record<string, number>;
  /** Parameters added at a mood's weight (a rig's own "angry face" switch, tears, eye shapes). */
  moodParams?: Partial<Record<Mood, Record<string, number>>>;
  /** Parameters driven by tears 0..1 (value at full tears). */
  tearsParams?: Record<string, number>;
  /**
   * Framing. Models are framed by their face (`faceParts`) so the whole cast
   * reads at one head height (`faceScale` / `faceY` trim it per rig); `top` and
   * `span` frame the whole model when no face is found.
   */
  framing: { top: number; span: number; faceScale?: number; faceY?: number };
  /** Part ids whose drawables make up the face (skin only, not hair), for framing. */
  faceParts?: string[];
  /** Parts never shown (pieces the model has no switch for), hidden every frame. */
  hiddenParts?: string[];
  /** Largest texture edge uploaded to the GPU on a desktop (larger ones are scaled down while decoding; phones cap at 2048). */
  maxTexture: number;
  /**
   * Where her head, face, arms, chest and stomach are for touch, trimmed from
   * the shared frame around her face (stageTouch.ts). Used when the model has
   * no HitAreas of its own (none of the cast's do).
   */
  touch?: Partial<TouchFrame>;
};

/** Cubism's standard ids (ParamAngleX, ParamEyeLOpen, …) for the stage values that have one. */
const STANDARD: Partial<Record<HaruParam, ParamTarget[]>> = {
  PARAM_ANGLE_X: [{ id: "ParamAngleX" }],
  PARAM_ANGLE_Y: [{ id: "ParamAngleY" }],
  PARAM_ANGLE_Z: [{ id: "ParamAngleZ" }],
  PARAM_BODY_ANGLE_X: [{ id: "ParamBodyAngleX" }],
  PARAM_BODY_ANGLE_Y: [{ id: "ParamBodyAngleY" }],
  PARAM_BODY_ANGLE_Z: [{ id: "ParamBodyAngleZ" }],
  PARAM_EYE_L_OPEN: [{ id: "ParamEyeLOpen" }],
  PARAM_EYE_R_OPEN: [{ id: "ParamEyeROpen" }],
  PARAM_EYE_L_SMILE: [{ id: "ParamEyeLSmile" }],
  PARAM_EYE_R_SMILE: [{ id: "ParamEyeRSmile" }],
  PARAM_EYE_BALL_X: [{ id: "ParamEyeBallX" }],
  PARAM_EYE_BALL_Y: [{ id: "ParamEyeBallY" }],
  PARAM_BROW_L_Y: [{ id: "ParamBrowLY" }],
  PARAM_BROW_R_Y: [{ id: "ParamBrowRY" }],
  PARAM_BROW_L_ANGLE: [{ id: "ParamBrowLAngle" }],
  PARAM_BROW_R_ANGLE: [{ id: "ParamBrowRAngle" }],
  PARAM_BROW_L_FORM: [{ id: "ParamBrowLForm" }],
  PARAM_BROW_R_FORM: [{ id: "ParamBrowRForm" }],
  PARAM_MOUTH_FORM: [{ id: "ParamMouthForm" }],
  PARAM_MOUTH_OPEN_Y: [{ id: "ParamMouthOpenY" }],
  PARAM_BREATH: [{ id: "ParamBreath" }],
  PARAM_TERE: [{ id: "ParamCheek" }],
};

/**
 * Strawberry Angel (dreamboxworkshop), for Nef. No eye-smile or brow-angle
 * parameters: laughing uses its "><" eyes (Param81), tears its crying layer
 * (Param12), angry and heartbroken a touch of its gloom shading (Param14).
 * ParamEyeForm/ParamEyeForm2 are per-eye shape keys; left at rest.
 */
export const ANGEL_RIG: RigProfile = {
  id: "angel",
  params: {
    ...STANDARD,
    PARAM_EYE_L_SMILE: [{ id: "Param81", scale: 0.9 }],
    PARAM_EYE_R_SMILE: [],
    PARAM_BROW_L_ANGLE: [],
    PARAM_BROW_R_ANGLE: [],
  },
  faceParts: ["Part13"],
  moodParams: {
    heartbroken: { Param12: 1, Param14: 0.35 },
    angry: { Param14: 0.4 },
    flustered: { ParamCheek2: 0.8 },
  },
  framing: { top: -0.04, span: 0.5 },
  maxTexture: 4096,
};

/**
 * Alexia, for Yuri. Her toggles run 0..30. Standard face ids plus her own:
 * Param58 blush, Param59 tears, Param57/Param53 anger, Param44 sweat,
 * Param43 question mark. Sunglasses, glasses, the cigarette pose and the
 * eye-colour switches are held off or set in `constants`; her animal ears are
 * hidden by part. She has no switch for her fangs; the texture copy cuts them
 * back to ordinary teeth (fangTrim in tools/live2d/live2d_mesh_recolor.py).
 */
export const ALEXIA_RIG: RigProfile = {
  id: "alexia",
  params: { ...STANDARD, PARAM_TERE: [{ id: "Param58", scale: 30 }] },
  // Both eye-colour switches on: one colour for both eyes (recoloured violet). Sunglasses, glasses, arms-crossed pose off.
  constants: { Param11: 0, Param64: 0, Param61: 0, Param62: 30, Param63: 30 },
  // No switch for these: animal ears (head and hood), tail, sunglasses, the hand-to-mouth action pose.
  hiddenParts: ["Part21", "Part22", "Part15", "ArtMesh202_Skinning", "Part9", "Part10", "Part13"],
  tearsParams: { Param59: 30 },
  moodParams: {
    angry: { Param57: 14 },
    scared: { Param44: 30 },
    flustered: { Param44: 12 },
  },
  faceParts: ["Part38"],
  framing: { top: -0.04, span: 0.5 },
  maxTexture: 4096,
};

/**
 * CincauCincai, for Ellie. Standard angles and eyes; her own switches: Param6
 * normal blush (on at rest), Param7 heavy blush, Param13/16/14 the mad brows
 * and eyes, Param8 gloom lines, Param3 confusion, Param tears, Param15 shock
 * eyes. Param9/Param10 dress and beret, Param12 must stay 0.
 */
export const CINCAU_RIG: RigProfile = {
  id: "cincau",
  params: {
    ...STANDARD,
    PARAM_MOUTH_OPEN_Y: [{ id: "ParamMouthOpen" }],
    PARAM_EYE_L_SMILE: [],
    PARAM_EYE_R_SMILE: [{ id: "ParamEyeRSmile" }],
    PARAM_TERE: [{ id: "Param7" }],
  },
  // Dress on, beret off (she reads as herself in the dress; no hairband exists to keep).
  constants: { Param9: 1, Param10: 0, Param12: 0 },
  tearsParams: { Param: 1 },
  moodParams: {
    angry: { Param13: 1, Param16: 1, Param14: 1 },
    tsundere: { Param13: 0.45, Param16: 0.45, Param14: 0.35 },
    heartbroken: { Param8: 0.55 },
    flustered: { Param3: 0.8 },
    scared: { Param15: 0.8 },
  },
  faceParts: ["Wajah"],
  framing: { top: -0.04, span: 0.5 },
  maxTexture: 4096,
};

/**
 * IceGirl (TianyeLulu), for Amy. Standard face ids, plus her own switches:
 * Param31 blush, Param44 tears, Param33 anger mark, Param50 embarrassed
 * lines, Param34 question mark, JingYa surprised mouth, WaiZui crooked mouth.
 * The crown (Param40) and ice wings (Param41) are switched off; Param51 0
 * keeps her long loose hair (1 is twin tails).
 */
export const ICE_RIG: RigProfile = {
  id: "ice",
  params: { ...STANDARD, PARAM_TERE: [{ id: "Param31" }] },
  // Param40/Param41 at 1 hide the crown and the ice wings; Param51 0 is her long loose hair.
  constants: { Param40: 1, Param41: 1 },
  tearsParams: { Param44: 1 },
  moodParams: {
    angry: { Param33: 1 },
    scared: { JingYa: -0.8, Param50: 0.5 },
    flustered: { Param50: 0.8 },
    jealous: { WaiZui: 0.45 },
    tsundere: { WaiZui: -0.35 },
  },
  faceParts: ["Part15"],
  framing: { top: -0.04, span: 0.5 },
  maxTexture: 4096,
};

/**
 * TUBASA_014, for Sunny (recoloured honey and amber, rounded ears; see
 * tools/live2d/live2d_mesh_recolor.py). Brows are split L/R under non-standard
 * ids; ParamCheek is her blush; Param87 her angry face.
 */
export const TUBASA_RIG: RigProfile = {
  id: "tubasa",
  params: {
    ...STANDARD,
    PARAM_BROW_L_Y: [{ id: "ParamBrowRY2" }],
    PARAM_BROW_R_Y: [{ id: "ParamBrowRY" }],
    PARAM_BROW_L_FORM: [{ id: "ParamBrowRForm3" }],
    PARAM_BROW_R_FORM: [{ id: "ParamBrowRForm" }],
    PARAM_BROW_L_ANGLE: [{ id: "ParamBrowRAngle2" }],
    PARAM_BROW_R_ANGLE: [{ id: "ParamBrowRAngle" }],
  },
  faceParts: ["Part7"],
  moodParams: {
    angry: { Param87: 1 },
    tsundere: { Param87: 0.35 },
    jealous: { Param87: 0.3 },
  },
  framing: { top: -0.06, span: 0.4 },
  maxTexture: 4096,
};

export const RIGS: Readonly<Record<string, RigProfile>> = {
  angel: ANGEL_RIG,
  alexia: ALEXIA_RIG,
  cincau: CINCAU_RIG,
  ice: ICE_RIG,
  tubasa: TUBASA_RIG,
};

/** The rig profile a model's build entry names, or null if it isn't known (no 2D for her). */
export function rigFor(id: string | undefined): RigProfile | null {
  return (id && RIGS[id]) || null;
}

/** The touch zones' frame for a rig: the shared one with the rig's trims. */
export function touchFrameFor(rig: Pick<RigProfile, "touch">): TouchFrame {
  return rig.touch ? { ...DEFAULT_TOUCH_FRAME, ...rig.touch } : DEFAULT_TOUCH_FRAME;
}

/** Map stage values onto rig parameter values (id → value). */
export function rigValues(rig: RigProfile, values: Partial<HaruValues>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [from, targets] of Object.entries(rig.params) as [HaruParam, ParamTarget[]][]) {
    const v = values[from];
    if (v === undefined) continue;
    for (const t of targets) out[t.id] = (out[t.id] ?? 0) + (t.offset ?? 0) + (t.scale ?? 1) * v;
  }
  return out;
}

/** The rig's switches, its mood parameters at each mood's weight, and its tears. */
export function rigExtras(rig: RigProfile, weights: Partial<Record<Mood, number>>, tears = 0): Record<string, number> {
  const out: Record<string, number> = { ...rig.constants };
  if (tears > 1e-4) for (const [id, v] of Object.entries(rig.tearsParams ?? {})) out[id] = (out[id] ?? 0) + v * Math.min(1, tears);
  for (const [mood, params] of Object.entries(rig.moodParams ?? {}) as [Mood, Record<string, number>][]) {
    const w = weights[mood] ?? 0;
    if (w <= 1e-4) continue;
    for (const [id, v] of Object.entries(params)) out[id] = (out[id] ?? 0) + v * w;
  }
  return out;
}
