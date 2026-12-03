/**
 * What each mood looks like on a companion: face, blush, tears, body, gaze.
 *
 * Pure data and maths, no renderer, so every recipe can be unit-tested and
 * tuned without a browser. The stage samples a {@link MoodMixer} every frame
 * and hands the result to {@link composeFace}, which settles who owns which
 * morph when the mood, the blink, and lip sync all want the same face.
 */

export const MOODS = [
  "neutral",
  "happy",
  "laughing",
  "tsundere",
  "flustered",
  "jealous",
  "angry",
  "heartbroken",
  "scared",
  "whisper",
] as const;

export type Mood = (typeof MOODS)[number];

export function isMood(value: unknown): value is Mood {
  return typeof value === "string" && (MOODS as readonly string[]).includes(value);
}

/**
 * The face vocabulary the recipes are written in: brows (BRW_), eyes (EYE_),
 * and mouth (MTH_) shapes, each 0..1. The names follow the common anime-face
 * blendshape set; live2d/haruParams.ts maps them onto Live2D parameters.
 */
export const FACE_MORPHS = [
  "BRW_Angry",
  "BRW_Fun",
  "BRW_Joy",
  "BRW_Sorrow",
  "BRW_Surprised",
  "EYE_Angry",
  "EYE_Close",
  "EYE_Fun",
  "EYE_Joy",
  "EYE_Sorrow",
  "EYE_Surprised",
  "EYE_Spread",
  "MTH_Up",
  "MTH_Down",
  "MTH_Angry",
  "MTH_Small",
  "MTH_Large",
  "MTH_Fun",
  "MTH_Joy",
  "MTH_Sorrow",
  "MTH_Surprised",
  "MTH_U",
] as const;

export type FaceMorph = (typeof FACE_MORPHS)[number];
export type Face = Partial<Record<FaceMorph, number>>;

/** Posture offsets added to the idle pose. Radians unless noted. */
export type BodyRecipe = {
  /** Chin: + up, - down. */
  chin: number;
  /** Head tilt to the side (+ = toward her right shoulder, as the idle uses). */
  tilt: number;
  /** Head turned away from the viewer (always away from where the eyes go). */
  turn: number;
  /** Upper body lean: + toward the viewer, - back. */
  lean: number;
  /** Idle sway and breathing size (1 = her usual). */
  energy: number;
  /** Laugh bounce size (0 = none). Dropped under reduced motion. */
  bounce: number;
  /**
   * A one-off flinch when the mood arrives (0 = none): she pulls back for a
   * moment and settles within {@link STARTLE_SECONDS}. Never a sustained
   * tremble, which reads as a glitch on a 2D rig. Dropped under reduced motion.
   */
  startle: number;
  /** Breathing tempo (1 = her usual): fear breathes quicker and shallower, grief slower. */
  breathRate: number;
};

/** Where her eyes go. */
export type GazeRecipe = {
  /** Share of the time spent looking away from the viewer (0 = steady contact). */
  avert: number;
  /** How far away she looks, sideways and up/down (radians, + = up). */
  awayYaw: number;
  awayPitch: number;
  /** How much the head follows the eyes when she looks away (0 = side-eye). */
  headFollow: number;
  /** Small saccades per second around the fixation point. */
  saccades: number;
};

export type MoodRecipe = {
  /**
   * Face shape weights. Recipes may go past 1 (they were tuned on faces
   * whose shapes barely read below ~0.6 and whose joy eyes only close near
   * 1): the blend is clamped after intensity and envelope scale it down.
   */
  face: Face;
  /** Cheek blush 0..1 (lines appear above ~0.6). */
  blush: number;
  /** Tears 0..1: welling above ~0.25, falling drops above ~0.55. */
  tears: number;
  body: BodyRecipe;
  gaze: GazeRecipe;
  /**
   * How wide lip sync may open at the most (1 = fully). A soft mood trims only
   * the widest opening; the movement itself stays (see {@link MIN_VISEME_SCALE}).
   */
  visemeScale: number;
  /** Onset and settle: seconds to peak, overshoot, the level she settles to, and how fast. */
  envelope: Envelope;
};

export type Envelope = { attack: number; peak: number; sustain: number; settle: number };

const STILL_BODY: BodyRecipe = { chin: 0, tilt: 0, turn: 0, lean: 0, energy: 1, bounce: 0, startle: 0, breathRate: 1 };
const EYE_CONTACT: GazeRecipe = { avert: 0.12, awayYaw: 0.28, awayPitch: 0.04, headFollow: 0.35, saccades: 1.6 };
const EASE: Envelope = { attack: 0.25, peak: 1.05, sustain: 0.85, settle: 2 };

type RecipeInput = Partial<Omit<MoodRecipe, "body" | "gaze">> & {
  body?: Partial<BodyRecipe>;
  gaze?: Partial<GazeRecipe>;
};

function recipe(input: RecipeInput): MoodRecipe {
  return {
    face: input.face ?? {},
    blush: input.blush ?? 0,
    tears: input.tears ?? 0,
    body: { ...STILL_BODY, ...input.body },
    gaze: { ...EYE_CONTACT, ...input.gaze },
    visemeScale: input.visemeScale ?? 1,
    envelope: input.envelope ?? EASE,
  };
}

/** Every mood at full intensity. */
export const RECIPES: Record<Mood, MoodRecipe> = {
  neutral: recipe({}),

  // A warm, closed smile: soft brows, cheeks lifting the lower lids.
  happy: recipe({
    face: { BRW_Joy: 0.5, BRW_Fun: 0.5, EYE_Fun: 0.6, EYE_Joy: 0.35, MTH_Fun: 1.2, MTH_Joy: 0.3, MTH_Up: 0.4 },
    body: { chin: 0.04, tilt: 0.05, energy: 1.25 },
    gaze: { avert: 0.08 },
  }),

  // Eyes squeezed into arcs, open grin, a bouncing laugh; settles into a smile.
  laughing: recipe({
    face: { BRW_Joy: 1.1, EYE_Joy: 2.4, MTH_Joy: 1.3 },
    tears: 0.2,
    body: { chin: 0.08, tilt: 0.07, energy: 1.4, bounce: 1 },
    gaze: { avert: 0.05, saccades: 0.6 },
    envelope: { attack: 0.15, peak: 1, sustain: 0.6, settle: 3.5 },
  }),

  // Pout, cross brows, chin up and turned away, eyes off to the side, pink cheeks.
  tsundere: recipe({
    face: { BRW_Angry: 0.9, EYE_Angry: 0.8, MTH_Angry: 0.7, MTH_U: 0.35 },
    blush: 0.7,
    body: { chin: 0.08, tilt: -0.07, turn: 0.24, lean: -0.02 },
    gaze: { avert: 0.85, awayYaw: 0.5, awayPitch: 0.05, headFollow: 0.3, saccades: 0.8 },
    envelope: { attack: 0.2, peak: 1.1, sustain: 0.85, settle: 1.6 },
  }),

  // Wide eyes, worried brows, a tiny mouth, a strong blush, a small flinch, and a glance down and away.
  flustered: recipe({
    face: { BRW_Sorrow: 1.1, BRW_Surprised: 0.3, EYE_Spread: 0.7, MTH_Small: 1.2, MTH_Angry: 0.35 },
    blush: 1,
    body: { chin: -0.13, tilt: 0.09, turn: 0.16, lean: -0.01, energy: 0.8, startle: 0.3, breathRate: 1.15 },
    gaze: { avert: 0.75, awayYaw: 0.38, awayPitch: -0.24, headFollow: 0.4, saccades: 1.4 },
    envelope: { attack: 0.12, peak: 1.15, sustain: 0.85, settle: 1.4 },
  }),

  // Narrowed eyes sliding sideways, a small pout, head barely turned: side-eye.
  jealous: recipe({
    face: { BRW_Angry: 0.6, BRW_Sorrow: 0.45, EYE_Angry: 1, EYE_Close: 0.3, MTH_Angry: 0.7, MTH_U: 0.3 },
    blush: 0.25,
    body: { chin: -0.06, tilt: -0.12, turn: 0.12 },
    gaze: { avert: 0.7, awayYaw: 0.55, awayPitch: -0.02, headFollow: 0.1, saccades: 0.6 },
  }),

  // Hard brows, glaring eyes, mouth set, chin down, leaning in.
  angry: recipe({
    face: { BRW_Angry: 1.5, EYE_Angry: 1.5, MTH_Angry: 1.3, MTH_Large: 0.3 },
    blush: 0.08,
    body: { chin: -0.11, lean: 0.1, energy: 0.7 },
    gaze: { avert: 0.02, saccades: 0.4 },
    envelope: { attack: 0.18, peak: 1.12, sustain: 0.9, settle: 1.6 },
  }),

  // Crumpled brows, wet eyes, corners down, head a little bowed and leaning in,
  // slow sighing breath. She still meets your eyes: grief here is shared, not
  // turned away, so her face stays open and present.
  heartbroken: recipe({
    face: { BRW_Sorrow: 1.4, EYE_Sorrow: 1.1, MTH_Angry: 0.35, MTH_Sorrow: 0.55 },
    tears: 1,
    body: { chin: -0.1, tilt: 0.08, lean: 0.06, energy: 0.6, breathRate: 0.75 },
    gaze: { avert: 0.35, awayYaw: 0.16, awayPitch: -0.2, headFollow: 0.3, saccades: 0.6 },
    envelope: { attack: 0.7, peak: 1, sustain: 1, settle: 2 },
  }),

  // A startle (eyes thrown wide, a flinch back) that settles within ~0.6 s into
  // a still, attentive worry: brows up and pinched, eyes open on you, quick
  // shallow breath. No trembling: held fear is stillness.
  scared: recipe({
    face: { BRW_Surprised: 0.8, BRW_Sorrow: 1, EYE_Surprised: 1.2, EYE_Spread: 0.6, MTH_Surprised: 0.6, MTH_Small: 0.4 },
    body: { chin: -0.07, lean: -0.08, energy: 0.55, startle: 1, breathRate: 1.3 },
    gaze: { avert: 0.15, awayYaw: 0.22, awayPitch: 0.02, headFollow: 0.2, saccades: 1.2 },
    envelope: { attack: 0.1, peak: 1.15, sustain: 0.75, settle: 1.2 },
  }),

  // Soft eyes, a gentle smile, small mouth, leaning in and holding your eyes.
  // Lip sync stays clear: only the widest opening is trimmed.
  whisper: recipe({
    face: { EYE_Fun: 0.4, EYE_Close: 0.12, BRW_Fun: 0.5, BRW_Sorrow: 0.3, MTH_Small: 0.45, MTH_Fun: 0.5 },
    blush: 0.2,
    body: { chin: -0.03, tilt: 0.09, lean: 0.07, energy: 0.5, breathRate: 0.85 },
    gaze: { avert: 0.03, saccades: 0.5 },
    visemeScale: 0.88,
    envelope: { attack: 0.45, peak: 1, sustain: 1, settle: 2 },
  }),
};

type Flavour = Partial<Record<Mood, RecipeInput>>;

/**
 * Per-companion flavour, from each character note. A flavoured face replaces
 * the base face; posture and gaze merge key by key.
 */
export const FLAVOURS: Record<string, Flavour> = {
  // Nef: dry and knowing. A smaller smile, a lazier laugh.
  nef: {
    happy: { face: { BRW_Fun: 0.6, EYE_Fun: 0.85, MTH_Fun: 1.2, MTH_Up: 0.6 } },
    laughing: { body: { bounce: 0.7 } },
  },
  // Yuri: composed older sister. Contained laugh, softer pout, less body.
  yuri: {
    laughing: { face: { BRW_Joy: 0.8, EYE_Joy: 2.2, MTH_Joy: 0.7, MTH_Fun: 0.8 }, body: { bounce: 0.55 } },
    tsundere: { blush: 0.5, body: { turn: 0.22 } },
  },
  // Ellie: the tsundere. Chin up, turned well away, a real pout and a hot blush.
  capella: {
    tsundere: {
      face: { BRW_Angry: 1.1, EYE_Angry: 1, MTH_Angry: 0.8, MTH_U: 0.45 },
      blush: 0.85,
      body: { chin: 0.12, turn: 0.28, tilt: -0.1 },
      gaze: { avert: 0.9, awayYaw: 0.55 },
    },
    angry: { blush: 0.15 },
  },
  // Amy: shy. Flustered goes chin-down behind her fringe and very red.
  amethyst: {
    flustered: { blush: 1, body: { chin: -0.16 }, gaze: { avert: 0.85, awayPitch: -0.32 } },
    happy: { blush: 0.2 },
  },
  // Sunny: big and bright. Bigger grin, bigger laugh.
  sonora: {
    happy: { face: { BRW_Joy: 0.7, EYE_Fun: 0.7, MTH_Fun: 0.8, MTH_Joy: 0.75, MTH_Up: 0.3 } },
    laughing: { body: { bounce: 1.35 } },
  },
};

/** The recipe for a mood on a given companion. */
export function recipeFor(mood: Mood, agentId: string): MoodRecipe {
  const base = RECIPES[mood];
  const flavour = FLAVOURS[agentId]?.[mood];
  if (!flavour) return base;
  return {
    face: flavour.face ? { ...flavour.face } : base.face,
    blush: flavour.blush ?? base.blush,
    tears: flavour.tears ?? base.tears,
    body: { ...base.body, ...flavour.body },
    gaze: { ...base.gaze, ...flavour.gaze },
    visemeScale: flavour.visemeScale ?? base.visemeScale,
    envelope: flavour.envelope ?? base.envelope,
  };
}

/** Intensity 0..1 → how strongly the recipe shows. Low intensities still read. */
export function intensityScale(intensity: number): number {
  const i = clamp01(intensity);
  return i <= 0 ? 0 : 0.45 + 0.55 * i;
}

/**
 * Envelope level at `age` seconds after the mood arrived: a fast rise to the
 * peak, then a slow settle to the sustain level, like a real reaction.
 */
export function envelopeAt(env: Envelope, age: number): number {
  if (age <= 0) return 0;
  if (age < env.attack) {
    const x = age / env.attack;
    return env.peak * (x * x * (3 - 2 * x));
  }
  const since = age - env.attack;
  return env.sustain + (env.peak - env.sustain) * Math.exp(-since / Math.max(0.05, env.settle / 3));
}

/** A startle is over by then: a flinch, then still. */
export const STARTLE_SECONDS = 0.6;

/**
 * The startle's flinch 0..1 at `age` seconds into the mood: up in ~70 ms,
 * then one smooth settle to rest by {@link STARTLE_SECONDS}. A single pulse,
 * never an oscillation.
 */
export function startleAt(age: number): number {
  const rise = 0.07;
  if (age <= 0 || age >= STARTLE_SECONDS) return 0;
  if (age < rise) {
    const x = age / rise;
    return x * x * (3 - 2 * x);
  }
  return 0.5 * (1 + Math.cos((Math.PI * (age - rise)) / (STARTLE_SECONDS - rise)));
}

/**
 * Lip sync keeps at least this share of its opening in every mood, so speech
 * always reads; a soft mood only trims the widest opening.
 */
export const MIN_VISEME_SCALE = 0.85;

/** Seconds for a released mood to fade to ~5%. */
export const RELEASE_SECONDS = 0.6;

/** Seconds a same-mood intensity change takes to glide to its new level. */
export const RETUNE_SECONDS = 0.2;

/**
 * One mood in the blend. Intensity glides from `from` to `intensity` after
 * `retunedAt`, so a provisional guess refined by the final mood never pops.
 */
type Layer = {
  mood: Mood;
  intensity: number;
  from: number;
  retunedAt: number;
  start: number;
  releasedAt: number | null;
};

function levelAt(layer: Layer, t: number): number {
  const x = clamp01((t - layer.retunedAt) / RETUNE_SECONDS);
  return layer.from + (layer.intensity - layer.from) * (x * x * (3 - 2 * x));
}

/** Everything the stage needs from the current mood blend, for one frame. */
export type MoodFrame = {
  face: Record<FaceMorph, number>;
  blush: number;
  tears: number;
  body: BodyRecipe;
  gaze: GazeRecipe;
  visemeScale: number;
  /** 0..1 burst at the start of a laugh, for the bounce and the "ha ha" mouth. */
  laugh: number;
  /** The mood that weighs most right now. */
  dominant: Mood;
};

function emptyFace(): Record<FaceMorph, number> {
  const face = {} as Record<FaceMorph, number>;
  for (const name of FACE_MORPHS) face[name] = 0;
  return face;
}

/**
 * Cross-fades moods over time. `set` starts a new reaction and releases the
 * previous one; `sample` returns the blended face, body, and gaze.
 */
export class MoodMixer {
  private layers: Layer[] = [];

  constructor(private agentId: string) {}

  get current(): { mood: Mood; intensity: number } | null {
    const live = this.layers.find((layer) => layer.releasedAt === null);
    return live ? { mood: live.mood, intensity: live.intensity } : null;
  }

  /**
   * Start (or retune) a mood at time `t`. `age` is how many seconds ago the
   * mood actually began (a stored reply, or a stage that just remounted), so
   * an old mood resumes at its settled level instead of replaying its onset.
   */
  set(mood: Mood, intensity: number, t: number, age = 0) {
    const level = clamp01(intensity);
    const live = this.layers.find((layer) => layer.releasedAt === null);
    if (live && live.mood === mood) {
      // Same mood again (the final read after a provisional one): keep the
      // reaction running and glide to the new strength.
      if (Math.abs(live.intensity - level) > 1e-3) {
        live.from = levelAt(live, t);
        live.intensity = level;
        live.retunedAt = t;
      }
      return;
    }
    if (live) live.releasedAt = t;
    if (mood !== "neutral" && level > 0) {
      this.layers.push({ mood, intensity: level, from: level, retunedAt: t, start: t - Math.max(0, age), releasedAt: null });
    }
  }

  sample(t: number): MoodFrame {
    const face = emptyFace();
    const body: BodyRecipe = { ...STILL_BODY };
    const gaze: GazeRecipe = { ...EYE_CONTACT, avert: 0, saccades: 0 };
    let blush = 0;
    let tears = 0;
    let visemeShift = 0;
    let laugh = 0;
    let total = 0;
    let dominant: Mood = "neutral";
    let best = 0;

    this.layers = this.layers.filter((layer) => layer.releasedAt === null || t - layer.releasedAt < RELEASE_SECONDS * 2);
    for (const layer of this.layers) {
      const r = recipeFor(layer.mood, this.agentId);
      const release = layer.releasedAt === null ? 1 : Math.exp(-(t - layer.releasedAt) / (RELEASE_SECONDS / 3));
      const env = envelopeAt(r.envelope, t - layer.start) * release;
      const level = levelAt(layer, t);
      const w = env * intensityScale(level);
      if (w <= 1e-4) continue;
      // Contact/attitude weights are not intensity-scaled past full: a faint
      // tsundere still looks away, just less often.
      const share = Math.min(1, env);
      total += share;
      if (w > best) {
        best = w;
        dominant = layer.mood;
      }
      for (const name of FACE_MORPHS) face[name] += (r.face[name] ?? 0) * w;
      blush += r.blush * w;
      // Tears follow the raw intensity, so a mild sadness doesn't cry.
      tears += r.tears * level * env;
      body.chin += r.body.chin * w;
      body.tilt += r.body.tilt * w;
      body.turn += r.body.turn * w;
      body.lean += r.body.lean * w;
      body.energy += (r.body.energy - 1) * w;
      body.bounce += r.body.bounce * w;
      // The flinch belongs to the onset only (a resumed mood doesn't replay it).
      body.startle += r.body.startle * startleAt(t - layer.start) * release * intensityScale(level);
      body.breathRate += (r.body.breathRate - 1) * Math.min(1, w);
      gaze.avert += r.gaze.avert * share;
      gaze.awayYaw += (r.gaze.awayYaw - EYE_CONTACT.awayYaw) * share;
      gaze.awayPitch += (r.gaze.awayPitch - EYE_CONTACT.awayPitch) * share;
      gaze.headFollow += (r.gaze.headFollow - EYE_CONTACT.headFollow) * share;
      gaze.saccades += r.gaze.saccades * share;
      visemeShift += (r.visemeScale - 1) * w;
      if (layer.mood === "laughing") {
        // The burst: strong for the first seconds of the laugh, then gone.
        const age = t - layer.start;
        laugh += Math.max(0, Math.min(1, age / 0.15)) * Math.exp(-age / 2.2) * release * intensityScale(level);
      }
    }

    // Whatever share no mood claims falls back to ordinary eye contact.
    const rest = Math.max(0, 1 - total);
    gaze.avert += EYE_CONTACT.avert * rest;
    gaze.saccades += EYE_CONTACT.saccades * rest;

    for (const name of FACE_MORPHS) face[name] = clamp01(face[name]);
    return {
      face,
      blush: clamp01(blush),
      tears: clamp01(tears),
      body: { ...body, startle: clamp01(body.startle) },
      gaze,
      visemeScale: Math.max(MIN_VISEME_SCALE, Math.min(1, 1 + visemeShift)),
      laugh: clamp01(laugh),
      dominant,
    };
  }
}

/** How much of each mood mouth shape survives while the jaw is open for speech. */
const MOUTH_KEEP: Partial<Record<FaceMorph, number>> = {
  MTH_Fun: 0.5,
  MTH_Joy: 0.35,
  MTH_Sorrow: 0.55,
  MTH_Angry: 0.45,
  MTH_Up: 0.5,
  MTH_Down: 0.5,
  MTH_Large: 0.2,
  MTH_Small: 0,
  MTH_U: 0,
  MTH_Surprised: 0,
};

/** The most a mood's lowered lids (sleepy, cross, sad) close the eyes: soft, never slits. Smile arcs may close further. */
export const SOFT_LID_MAX = 0.4;

/** How far the mood has closed the eyes: lowered lids capped at {@link SOFT_LID_MAX}, plus smile arcs. */
export function moodClosure(m: Record<FaceMorph, number>): number {
  const lids = Math.min(SOFT_LID_MAX, m.EYE_Close + 0.3 * m.EYE_Angry + 0.25 * m.EYE_Sorrow);
  return clamp01(lids + m.EYE_Joy + 0.5 * m.EYE_Fun);
}

/** Morphs that hold the eyes open wide; a blink must win over them. */
const EYE_WIDE: FaceMorph[] = ["EYE_Spread", "EYE_Surprised"];

export type VisemeWeights = { aa: number; ih: number; ou: number; ee: number; oh: number };

export type FaceInputs = {
  /** Blink pulse 0..1 from the blink timer. */
  blink: number;
  /** Jaw openness 0..1 from lip sync (0 when not speaking). */
  open: number;
  /** Vowel shapes already scaled by openness. */
  visemes: VisemeWeights;
  /** Laugh burst mouth pulse 0..1 (used only when not speaking). */
  laughPulse: number;
  /**
   * Whether she is talking, smoothed 0..1 (the stage eases it over ~¼ s).
   * Mood mouth shapes give way by this, not by the jaw, so the mouth never
   * snaps shut and pops open again between syllables. Without it the jaw is used.
   */
  talk?: number;
};

export type FaceOutput = {
  morphs: Record<FaceMorph, number>;
  blink: number;
  visemes: VisemeWeights;
  /** How far mood mouth shapes have given way to speech, 0..1. */
  talk?: number;
};

/**
 * Settle the face when mood, blink, and lip sync overlap:
 * - Lip sync owns the open mouth. Mood mouth shapes fade as the jaw opens,
 *   each keeping only the share that still reads with an open mouth.
 * - The blink fills only what the mood leaves open (half-lidded + blink ≤ 1),
 *   and wide-eye shapes give way while it closes.
 * - The laugh's "ha ha" uses the vowel channel, but only when she isn't talking.
 */
export function composeFace(face: Record<FaceMorph, number>, input: FaceInputs, visemeScale = 1): FaceOutput {
  const morphs = { ...face };
  const open = clamp01(input.open);
  const talk = input.talk === undefined ? clamp01(open * 1.6) : clamp01(input.talk);
  for (const [name, keep] of Object.entries(MOUTH_KEEP) as [FaceMorph, number][]) {
    morphs[name] = morphs[name] * (1 - talk * (1 - keep));
  }

  // The blink fills only what the mood leaves open, so lids + blink close fully.
  const blink = clamp01(input.blink) * (1 - moodClosure(morphs));
  for (const name of EYE_WIDE) morphs[name] = morphs[name] * (1 - clamp01(input.blink));

  // A soft ceiling: small and mid openings pass through, only the widest is trimmed.
  const trim = 1 - Math.max(MIN_VISEME_SCALE, Math.min(1, visemeScale));
  const soft = (v: number) => {
    const x = clamp01(v);
    return x * (1 - trim * x);
  };
  const visemes: VisemeWeights = {
    aa: soft(input.visemes.aa),
    ih: soft(input.visemes.ih),
    ou: soft(input.visemes.ou),
    ee: soft(input.visemes.ee),
    oh: soft(input.visemes.oh),
  };
  if (open < 0.05 && input.laughPulse > 0) visemes.aa = Math.max(visemes.aa, clamp01(input.laughPulse) * 0.4);
  return { morphs, blink, visemes, talk };
}

export function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}
