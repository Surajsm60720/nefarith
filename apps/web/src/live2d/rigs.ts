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

/**
 * One rig parameter fed from a stage value: rig = offset + scale × value.
 * `post` targets are parameters the model's own physics writes (Nef's arms,
 * Yuri's body): they're added after physics instead, on top of its sway.
 */
export type ParamTarget = { id: string; scale?: number; offset?: number; post?: boolean };

export type RigProfile = {
  id: string;
  /**
   * The model has a raised right arm but no left one, and is drawn near enough symmetrical to mirror:
   * held by her left hand, she's drawn mirrored so the raised arm comes up on that side (Amy).
   */
  mirrorWave?: boolean;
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
  // Cubism's standard arm ids, for a rig that has them (none of the cast does; missing ids are skipped).
  PARAM_ARM_L_A: [{ id: "ParamArmLA", scale: 10 }],
  PARAM_ARM_R_A: [{ id: "ParamArmRA", scale: 10 }],
  PARAM_ARM_L_B: [{ id: "ParamArmLB", scale: 10 }],
  PARAM_ARM_R_B: [{ id: "ParamArmRB", scale: 10 }],
  PARAM_HAND_L: [{ id: "ParamHandL" }],
  PARAM_HAND_R: [{ id: "ParamHandR" }],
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
    // Squeezed shut: her "><" eyes. A puff: the blush-and-breath layer (no cheek shape of her own).
    PARAM_EYE_SQUEEZE: [{ id: "Param81" }],
    PARAM_CHEEK_PUFF: [{ id: "ParamCheek2", scale: 0.7 }],
    // Arms: physics swings them from the body angles (手 / 手r), so the pose rides on top. −1 in, +1 out.
    PARAM_ARM_L_A: [{ id: "Param30", post: true }],
    PARAM_ARM_R_A: [{ id: "Param36", post: true }],
    PARAM_ARM_L_B: [{ id: "Param31", post: true }],
    PARAM_ARM_R_B: [{ id: "Param37", post: true }],
    PARAM_HAND_L: [{ id: "Param32", post: true }],
    PARAM_HAND_R: [{ id: "Param38", post: true }],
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
  params: {
    ...STANDARD,
    PARAM_TERE: [{ id: "Param58", scale: 30 }],
    PARAM_CHEEK_PUFF: [{ id: "Param21" }],
    PARAM_EYE_SQUEEZE: [{ id: "Param51" }, { id: "Param52" }],
    // Her body follows her head through physics; the stage's sway and lean ride on top (her body runs ±30).
    PARAM_BODY_ANGLE_X: [{ id: "ParamBodyAngleX", post: true }],
    PARAM_BODY_ANGLE_Y: [{ id: "ParamBodyAngleY", post: true }],
    PARAM_BODY_ANGLE_Z: [{ id: "ParamBodyAngleZ", post: true }],
  },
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
    // No brows of her own but the mad ones: a furrow is a share of them.
    PARAM_BROW_FURROW: [{ id: "Param13", scale: 0.7 }, { id: "Param16", scale: 0.7 }],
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
  mirrorWave: true,
  params: {
    ...STANDARD,
    PARAM_TERE: [{ id: "Param31" }],
    // No body angles: physics swings both arms (双手, 手) from her head; the pose rides on top (±20).
    PARAM_ARM_L_A: [{ id: "Param29", scale: 10, post: true }],
    PARAM_ARM_R_A: [{ id: "Param30", scale: 10, post: true }],
    // Her raised right arm (挥手): Param59 brings it in, Param58 takes the hand from a wave (−1) to her cheek (+1).
    PARAM_HAND_FACE: [{ id: "Param59" }],
    PARAM_HAND_FACE_POS: [{ id: "Param58" }],
  },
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
    // Her brows are physics outputs of the inner-brow inputs, so a furrow pulls those down.
    PARAM_BROW_FURROW: [{ id: "Param35", scale: -0.8 }, { id: "Param36", scale: -0.8 }],
    PARAM_CHEEK_PUFF: [{ id: "Param86" }],
    PARAM_SHOULDER: [{ id: "Param84", scale: 10 }],
    // Arms rotate at the shoulder, elbow and wrist (Param64–66 right, 69–71 left).
    PARAM_ARM_L_A: [{ id: "Param69" }],
    PARAM_ARM_R_A: [{ id: "Param64", scale: -1 }],
    PARAM_ARM_L_B: [{ id: "Param70" }],
    PARAM_ARM_R_B: [{ id: "Param65", scale: -1 }],
    PARAM_HAND_L: [{ id: "Param71" }],
    PARAM_HAND_R: [{ id: "Param66", scale: -1 }],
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
    for (const t of targets) if (!t.post) out[t.id] = (out[t.id] ?? 0) + (t.offset ?? 0) + (t.scale ?? 1) * v;
  }
  return out;
}

/** A rig's post-physics layer: its `post` targets in a fixed order, and the values rewritten each frame. */
export type RigPost = { readonly ids: readonly string[]; readonly values: Float32Array; readonly from: readonly HaruParam[]; readonly scale: Float32Array; readonly offset: Float32Array };

const postCache = new WeakMap<RigProfile, RigPost | null>();

/** The rig's post layer (built once per rig), or null if it has no post targets. */
export function rigPost(rig: RigProfile): RigPost | null {
  let post = postCache.get(rig);
  if (post !== undefined) return post;
  const ids: string[] = [];
  const from: HaruParam[] = [];
  const scale: number[] = [];
  const offset: number[] = [];
  for (const [param, targets] of Object.entries(rig.params) as [HaruParam, ParamTarget[]][]) {
    for (const t of targets) {
      if (!t.post) continue;
      ids.push(t.id);
      from.push(param);
      scale.push(t.scale ?? 1);
      offset.push(t.offset ?? 0);
    }
  }
  post = ids.length
    ? { ids, from, values: new Float32Array(ids.length), scale: Float32Array.from(scale), offset: Float32Array.from(offset) }
    : null;
  postCache.set(rig, post);
  return post;
}

/** Fill the post layer from this frame's stage values. Allocates nothing. */
export function fillPost(post: RigPost, values: Partial<HaruValues>): RigPost {
  for (let i = 0; i < post.ids.length; i += 1) post.values[i] = post.offset[i]! + post.scale[i]! * (values[post.from[i]!] ?? 0);
  return post;
}

/** What a rig can really move, from the ids it maps that the loaded model has. */
export type RigCaps = {
  /** Upper arms that move (directly or on top of physics). */
  arms: boolean;
  /** Body angles (else the sway goes into her head). */
  body: boolean;
  cheekPuff: boolean;
  squeeze: boolean;
  furrow: boolean;
  /** A hand that can come up to her face or chin. */
  handToFace: boolean;
  eyeSmile: boolean;
};

/** A rig's capabilities against a model: `has` says whether the model has a parameter. */
export function rigCaps(rig: RigProfile, has: (id: string) => boolean): RigCaps {
  const any = (param: HaruParam) => (rig.params[param] ?? []).some((t) => has(t.id));
  return {
    arms: any("PARAM_ARM_L_A") || any("PARAM_ARM_R_A"),
    body: any("PARAM_BODY_ANGLE_X") || any("PARAM_BODY_ANGLE_Z"),
    cheekPuff: any("PARAM_CHEEK_PUFF"),
    squeeze: any("PARAM_EYE_SQUEEZE"),
    furrow: any("PARAM_BROW_FURROW"),
    handToFace: any("PARAM_HAND_FACE"),
    eyeSmile: any("PARAM_EYE_L_SMILE") || any("PARAM_EYE_R_SMILE"),
  };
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
