/**
 * How each Live2D rig is driven. The stage computes one set of values in
 * Haru's parameter space (haruParams.ts); a rig profile maps them onto that
 * model's own parameter ids and adds what only it has: toggle constants,
 * mood-specific parameters, and exp3 expressions for blush, tears, and moods.
 *
 * Ids and ranges were read from each model's cdi3.json / vtube.json and the
 * moc3 (all standard Cubism ranges: angles ±30, body ±10, eyes 0..1 or 0..2,
 * mouth form −1..1). Nothing of the models themselves is in this file.
 */

import type { Mood } from "../moods.ts";
import { HARU_PARAMS, type HaruParam, type HaruValues } from "./haruParams.ts";

/** One rig parameter fed from a Haru-space value: rig = offset + scale × value. */
export type ParamTarget = { id: string; scale?: number; offset?: number };

export type RigProfile = {
  id: string;
  /** Haru-space value → this rig's parameter(s). Unlisted values aren't driven. */
  params: Partial<Record<HaruParam, ParamTarget[]>>;
  /** Parameters held at a value every frame (toggles: colour sets, accessories). */
  constants?: Record<string, number>;
  /** Parameters added at a mood's weight (a rig's own "angry face" switch, tears, eye shapes). */
  moodParams?: Partial<Record<Mood, Record<string, number>>>;
  /** exp3 files (relative to the model3.json) by name. */
  expressions?: Record<string, string>;
  /** Which expression carries blush and tears, and which come in with a mood (at its weight × the given weight). */
  blushExpression?: string;
  tearsExpression?: string;
  moodExpressions?: Partial<Record<Mood, { name: string; weight: number }[]>>;
  /** Haru's arm-change pose (pose3 arm sets). */
  armPose?: boolean;
  /** One of Live2D's sample models (their Sample Data Terms require an on-stage notice while it shows). */
  liveSample?: boolean;
  /** Haru's Blushing exp3 uses Haru's ids, so it's applied in Haru space (withBlush). */
  haruBlushing?: boolean;
  /**
   * Framing. Models with `faceParts` are framed by their face so the whole cast
   * reads at one head height (`faceScale` / `faceY` trim it per rig); `top` and
   * `span` frame the whole model when no face is found.
   */
  framing: { top: number; span: number; faceScale?: number; faceY?: number };
  /** Part ids whose drawables make up the face (skin only, not hair), for framing. */
  faceParts?: string[];
  /** Parts never shown (pieces the model has no switch for), hidden every frame. */
  hiddenParts?: string[];
  /** Parameters driven by tears 0..1 (value at full tears). */
  tearsParams?: Record<string, number>;
  /** Largest texture edge uploaded to the GPU on a desktop (larger ones are scaled down while decoding; phones cap at 2048). */
  maxTexture: number;
};

const same = (ids: readonly HaruParam[], map: (id: HaruParam) => string): Partial<Record<HaruParam, ParamTarget[]>> =>
  Object.fromEntries(ids.map((id) => [id, [{ id: map(id) }]]));

/** Cubism's standard ids (ParamAngleX, ParamEyeLOpen, …) for the Haru-space values that have one. */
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

/** Live2D's standard Haru: our values are already in her space. */
export const HARU_RIG: RigProfile = {
  id: "haru",
  liveSample: true,
  params: same(HARU_PARAMS, (id) => id),
  armPose: true,
  haruBlushing: true,
  faceParts: ["PARTS_01_FACE_001"],
  framing: { top: -0.07, span: 0.74 },
  maxTexture: 1024,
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
 * Narielle, for Amy. Full standard face set; its exp3s carry blush, tears,
 * and the scared and upset faces. Colour sets are parameters (Param clothes,
 * Param3 hair, Param4 eyes); the stage picks the set nearest Amy's design.
 */
export const NARIELLE_RIG: RigProfile = {
  id: "narielle",
  params: { ...STANDARD, PARAM_TERE: [] },
  // Its own colour sets: hair −1 is black with tinted tips (recoloured amethyst), eyes 2 violet.
  constants: { Param3: -1, Param4: 2 },
  expressions: {
    blush: "blush.exp3.json",
    cry: "cry.exp3.json",
    scared: "scared.exp3.json",
    upset: "upset.exp3.json",
    squeezed: "squeezed eyes.exp3.json",
  },
  blushExpression: "blush",
  tearsExpression: "cry",
  moodExpressions: {
    scared: [{ name: "scared", weight: 1 }],
    heartbroken: [{ name: "upset", weight: 0.8 }],
    angry: [{ name: "upset", weight: 0.6 }],
    jealous: [{ name: "upset", weight: 0.35 }],
  },
  framing: { top: -0.04, span: 0.5 },
  maxTexture: 4096,
};

/**
 * TUBASA_014, for Sunny (recoloured honey and amber, rounded ears; see
 * scripts/live2d_mesh_recolor.py). Brows are split L/R under non-standard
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

/**
 * Kuro-chan (kuroch), for Yuri. A standard face set with brow angles and
 * eye smiles; ParamCheek is her blush. No tears or extra mood switches.
 */
export const KURO_RIG: RigProfile = {
  id: "kuro",
  params: { ...STANDARD },
  framing: { top: -0.04, span: 0.5 },
  maxTexture: 4096,
};

/**
 * Epsilon (Live2D's sample, for Amy). Haru's parameter ids, plus her own tears
 * (PARAM_TEAR), anger mark (PARAM_RAGE) and sweat drop (PARAM_SWEAT); blush
 * through her Blushing expression, as Haru's.
 */
export const EPSILON_RIG: RigProfile = {
  id: "epsilon",
  liveSample: true,
  params: same(
    HARU_PARAMS.filter((id) => !id.startsWith("PARAM_ARM_")),
    (id) => id,
  ),
  haruBlushing: true,
  tearsParams: { PARAM_TEAR: 1 },
  moodParams: {
    angry: { PARAM_RAGE: 1 },
    scared: { PARAM_SWEAT: 0.8 },
    flustered: { PARAM_SWEAT: 0.4 },
  },
  faceParts: ["PARTS_01_FACE_001"],
  framing: { top: -0.06, span: 0.6 },
  maxTexture: 1024,
};

/**
 * The owner's yellow-haired model (source unknown, local testing only), for
 * Yuri. Standard ids; ParamCheek is the blush.
 */
export const YELLOW_RIG: RigProfile = {
  id: "yellow",
  params: { ...STANDARD },
  faceParts: ["Part01Face001"],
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
 * Alexia, for Yuri. Her toggles run 0..30. Standard face ids plus her own:
 * Param58 blush, Param59 tears, Param57/Param53 anger, Param44 sweat,
 * Param43 question mark. Sunglasses, glasses, the cigarette pose and the
 * eye-colour switches are held off or set in `constants`; her animal ears are
 * hidden by part.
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

export const RIGS: Readonly<Record<string, RigProfile>> = {
  cincau: CINCAU_RIG,
  alexia: ALEXIA_RIG,
  ice: ICE_RIG,
  epsilon: EPSILON_RIG,
  yellow: YELLOW_RIG,
  kuro: KURO_RIG,
  haru: HARU_RIG,
  angel: ANGEL_RIG,
  narielle: NARIELLE_RIG,
  tubasa: TUBASA_RIG,
};

export function rigFor(id: string | undefined): RigProfile {
  return (id && RIGS[id]) || HARU_RIG;
}

/** Map Haru-space values onto rig parameter values (id → value). */
export function rigValues(rig: RigProfile, values: Partial<HaruValues>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [from, targets] of Object.entries(rig.params) as [HaruParam, ParamTarget[]][]) {
    const v = values[from];
    if (v === undefined) continue;
    for (const t of targets) out[t.id] = (out[t.id] ?? 0) + (t.offset ?? 0) + (t.scale ?? 1) * v;
  }
  return out;
}

/** The rig's toggles plus its mood parameters at each mood's weight. */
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

/** Expression weights this frame: blush, tears, and each mood's own faces. */
export function rigExpressionWeights(
  rig: RigProfile,
  blush: number,
  tears: number,
  weights: Partial<Record<Mood, number>>,
): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (name: string | undefined, w: number) => {
    if (!name || w <= 1e-4) return;
    out[name] = Math.min(1, (out[name] ?? 0) + w);
  };
  add(rig.blushExpression, blush);
  add(rig.tearsExpression, tears);
  for (const [mood, list] of Object.entries(rig.moodExpressions ?? {}) as [Mood, { name: string; weight: number }[]][]) {
    for (const e of list) add(e.name, (weights[mood] ?? 0) * e.weight);
  }
  return out;
}
