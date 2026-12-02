import { useEffect, useRef, useState } from "react";
import type { CastAgent } from "./cast.ts";
import { moodForEmotion } from "./expressions.ts";
import { GazeController, gazeTarget } from "./gaze.ts";
import { armParts, armsCrossedFor, haruValues, restMouthFor, viewerAngles, withBlush, type HaruPose } from "./live2d/haruParams.ts";
import { ArmLatch, MoodTracker, personaBlush, personaCrossed, personaFor, personaGaze, personaHead, withPersona } from "./live2d/personas.ts";
import { rigExpressionWeights, rigExtras, rigFor, rigValues, HARU_RIG } from "./live2d/rigs.ts";
import { castModels, castModelUrl, faceMatrix, HaruModel, portraitMatrix, releaseShaders, STOCK_MODEL } from "./live2d/runtime.ts";
import "./live2d/live2d.css";
import { MoodPicker, moodPickerEnabled } from "./MoodPicker.tsx";
import { composeFace, MoodMixer } from "./moods.ts";
import { approach, blinkWeight, nextBlinkIn, profileFor } from "./motion.ts";
import { stageMoodFor } from "./stageMood.ts";
import type { Visemes } from "./visemes.ts";
import type { StageStatus } from "./VrmStage.tsx";

/**
 * The same viewer target the 3D stage uses: a camera-based face tracker calls
 * this with a point in camera space (metres, x right, y up), or null for the
 * screen itself. Both renderers read it every frame.
 */
export { setGazeTarget } from "./gaze.ts";

type Mouth = { open: number; shape: Visemes };

type Props = {
  agent: CastAgent;
  emotion: string;
  amp: number;
  mouth?: Mouth;
  activity: "idle" | "thinking" | "speaking" | "sample";
  onStatus?: (status: StageStatus, detail: string) => void;
};

type Variant = "cast" | "stock";

/** Every model's face takes this share of the stage height, centred this far down, so the cast reads at one height. */
const FACE_SHARE = 0.24;
const FACE_Y = 0.35;

/** Arm-set cross-fade: short enough that the two sets barely overlap (~7 frames). */
const POSE_FADE_SECONDS = 0.12;

/** `?haru=stock` shows Live2D's unmodified Haru, for comparing against the recolours. */
function variantFromUrl(): Variant {
  if (typeof window === "undefined") return "cast";
  return new URLSearchParams(window.location.search).get("haru") === "stock" ? "stock" : "cast";
}

/** Dev timing for the performance check: when each companion's model was asked for and when she was drawn. */
type SwapTiming = { agentId: string; requested: number; ready: number; cold: boolean };
const swapLog: SwapTiming[] = [];
if (typeof window !== "undefined") (window as unknown as { __live2dSwaps?: SwapTiming[] }).__live2dSwaps = swapLog;

/** Fake vowels for the dev picker's "Talk" toggle (same as the 3D stage). */
function fakeMouth(t: number): Mouth {
  const open = Math.max(0, Math.sin(t * 11) * 0.5 + Math.sin(t * 4.3) * 0.35 + 0.15);
  const phase = Math.floor(t * 5) % 5;
  const shape = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  shape[(["aa", "ih", "ou", "ee", "oh"] as const)[phase]] = 1;
  return { open, shape };
}

/**
 * The cast as Live2D portraits: Live2D's sample model Haru, recoloured per
 * companion, driven by the same mood blend, gaze, blink, and lip sync as the
 * 3D stage. Loads the Live2D runtime on first use.
 *
 * One canvas and GL context live as long as the 2D stage does. A handoff
 * swaps only the model: the new companion's set loads (from memory after the
 * first time), the outgoing one stays drawn until it's ready, then its
 * textures are released, so only one set is ever on the GPU.
 */
export function Live2DStage({ agent, emotion, amp, mouth, activity, onStatus }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const live = useRef({ emotion, amp, mouth, activity });
  const agentRef = useRef(agent);
  agentRef.current = agent;
  const onStatusRef = useRef(onStatus);
  const reducedRef = useRef(false);
  const [status, setStatus] = useState<StageStatus>("empty");
  // Who made the model on stage: Live2D's sample notice for Haru, the creator for third-party models.
  const [credit, setCredit] = useState<string | null>(null);
  const [picker] = useState(moodPickerEnabled);
  const [variant] = useState(variantFromUrl);
  // Bumped to rebuild the stage: after a lost GL context is restored, or from "Try again".
  const [attempt, setAttempt] = useState(0);
  const [devTalking, setDevTalking] = useState(false);
  const devTalkRef = useRef(false);
  devTalkRef.current = devTalking;

  live.current = { emotion, amp, mouth, activity };
  onStatusRef.current = onStatus;

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => {
      reducedRef.current = media.matches;
    };
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const mount = host;

    let disposed = false;
    let frame = 0;
    let haru: HaruModel | null = null;
    let mvp: Float32Array | null = null;
    // Who is drawn, and whose model is on its way.
    let shownId: string | null = null;
    let loadingId: string | null = null;
    const seen = new Set<string>();
    let profile = profileFor(agentRef.current.id);
    let mixer = new MoodMixer(agentRef.current.id);
    let eyes = new GazeController();
    let restMouth = restMouthFor(agentRef.current.id);
    // Live2D-only character (Ellie's folded arms, look-away, fast blush); null for most.
    let persona = personaFor(agentRef.current.id);
    let tracker = new MoodTracker(agentRef.current.id);
    let arms = new ArmLatch();
    let snapArms = true;
    let moodSeq = -1;
    let fallbackEmotion: string | null = null;

    const canvas = document.createElement("canvas");
    mount.appendChild(canvas);
    const attrs: WebGLContextAttributes = { alpha: true, premultipliedAlpha: true, antialias: true };
    const gl = (canvas.getContext("webgl2", attrs) ?? canvas.getContext("webgl", attrs)) as
      | WebGL2RenderingContext
      | WebGLRenderingContext
      | null;

    function report(next: StageStatus, detail: string) {
      if (disposed) return;
      setStatus(next);
      onStatusRef.current?.(next, detail);
    }

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.round(mount.clientWidth * dpr));
      const height = Math.max(1, Math.round(mount.clientHeight * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      if (haru) {
        const f = haru.rig.framing;
        mvp = haru.face
          ? faceMatrix(haru.face, width / height, FACE_SHARE * (f.faceScale ?? 1), FACE_Y + (f.faceY ?? 0))
          : portraitMatrix(haru.bounds, width / height, f.top, f.span);
      }
    }
    const observer = new ResizeObserver(() => resize());
    observer.observe(mount);
    resize();

    // Lost context: stop drawing into it at once; rebuild everything when the browser restores it.
    const onLost = (event: Event) => {
      event.preventDefault();
      cancelAnimationFrame(frame);
      haru?.release();
      haru = null;
      shownId = null;
      loadingId = null;
      releaseShaders();
      report("error", "The Live2D canvas lost its graphics context.");
    };
    const onRestored = () => {
      if (!disposed) setAttempt((n) => n + 1);
    };
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);

    /** Load whoever holds the stage; the previous model keeps drawing until hers is ready. */
    function swapTo(who: CastAgent) {
      if (!gl || loadingId === who.id) return;
      loadingId = who.id;
      const requested = performance.now();
      const cold = !seen.has(who.id);
      if (!haru) report("loading", `Loading ${who.shortName} (Live2D)…`);
      let modelCredit: string | null = null;
      const source =
        variant === "stock"
          ? Promise.resolve({ url: STOCK_MODEL, rig: HARU_RIG })
          : castModels().then((models) => {
              const entry = models.get(who.id);
              modelCredit = entry?.credit ?? null;
              return { url: entry?.url ?? castModelUrl(who.id), rig: rigFor(entry?.rig) };
            });
      source
        .then(({ url, rig }) => HaruModel.load(gl, url, rig))
        .then((loaded) => {
          if (disposed || loadingId !== who.id) {
            loaded.release();
            return;
          }
          haru?.release();
          haru = loaded;
          shownId = who.id;
          loadingId = null;
          seen.add(who.id);
          // Her own posture, moods, and gaze start fresh.
          profile = profileFor(who.id);
          mixer = new MoodMixer(who.id);
          eyes = new GazeController();
          restMouth = restMouthFor(who.id);
          persona = personaFor(who.id);
          tracker = new MoodTracker(who.id);
          arms = new ArmLatch();
          snapArms = true;
          // A short arm cross-fade: Haru's default 0.5 s shows both arm sets half-transparent.
          loaded.setPoseFade(POSE_FADE_SECONDS);
          moodSeq = -1;
          fallbackEmotion = null;
          resize();
          swapLog.push({ agentId: who.id, requested, ready: performance.now(), cold });
          setCredit(modelCredit);
          report("ready", `${who.shortName} on stage (Live2D)`);
        })
        .catch((error: unknown) => {
          if (disposed || loadingId !== who.id) return;
          loadingId = null;
          const message = error instanceof Error ? error.message : String(error);
          console.warn("[live2d]", error);
          haru?.release();
          haru = null;
          shownId = null;
          if (/404/.test(message)) report("missing", `No 2D set for ${who.shortName} (npm run live2d:fetch)`);
          else report("error", message || "Live2D model didn't load");
        });
    }

    if (!gl) report("error", "WebGL isn't available for the Live2D stage.");
    else swapTo(agentRef.current);

    // Smoothed state, so nothing snaps.
    const smoothed: Record<string, number> = {};
    const smooth = (name: string, target: number, rate: number, dt: number) => {
      const next = approach(smoothed[name] ?? 0, target, rate, dt);
      smoothed[name] = next;
      return next;
    };
    let jaw = 0;
    let blinkAt = 1 + Math.random() * 2;
    let lastBlink = -10;
    let last = performance.now();
    let t = 0;

    function syncMood(now: number, emotionNow: string) {
      if (!shownId) return;
      const stored = stageMoodFor(shownId);
      if (stored) {
        if (stored.seq === moodSeq) return;
        moodSeq = stored.seq;
        fallbackEmotion = null;
        mixer.set(stored.mood, stored.intensity, now);
        tracker.set(stored.mood, stored.intensity, now);
        eyes.react(now);
        return;
      }
      moodSeq = -1;
      if (emotionNow === fallbackEmotion) return;
      fallbackEmotion = emotionNow;
      const fallback = moodForEmotion(emotionNow);
      mixer.set(fallback.mood, fallback.intensity, now);
      tracker.set(fallback.mood, fallback.intensity, now);
    }

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const dt = Math.min(Math.max((now - last) / 1000, 0), 0.1);
      last = now;
      t += dt;
      const wanted = agentRef.current;
      if (gl && wanted.id !== shownId && wanted.id !== loadingId && !gl.isContextLost()) swapTo(wanted);
      if (!haru || !mvp || !gl) return;

      const { emotion: emotionNow, amp: level, activity: state } = live.current;
      const shape = devTalkRef.current ? fakeMouth(t) : live.current.mouth;
      const speaking = devTalkRef.current || state === "speaking";
      const still = reducedRef.current;
      syncMood(t, emotionNow);
      // A mood she slips out of on her own (Ellie cuts a laugh short).
      const next = tracker.due(persona, t);
      if (next) {
        mixer.set(next.mood, next.intensity, t);
        tracker.set(next.mood, next.intensity, t);
      }
      const weights = tracker.weights(t);
      const liveMood = tracker.live(t);
      const mood = mixer.sample(t);
      const body = mood.body;
      const energy = still ? 0 : profile.energy * Math.max(0.2, body.energy);
      const speed = profile.tempo;

      const look = eyes.update(t, dt, personaGaze(mood.gaze, persona, weights), { thinking: state === "thinking", still });
      const head = personaHead(persona, weights);
      // Blinks stay under reduced motion: they're small, and a face that never blinks reads as wrong.
      if (look.blink && t - lastBlink > 0.6) {
        lastBlink = t;
        blinkAt = t + nextBlinkIn(profile.blinkEvery);
      }
      if (t >= blinkAt) {
        lastBlink = t;
        blinkAt = t + nextBlinkIn(profile.blinkEvery);
      }

      // Lip sync: the jaw opens fast and closes a little slower; vowels blend underneath.
      const talking = speaking && shape;
      const jawTarget = talking ? Math.min(1, shape.open * 1.15) : 0;
      jaw = approach(jaw, jawTarget, jawTarget > jaw ? 38 : 16, dt);
      const vowels = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
      for (const name of ["aa", "ih", "ou", "ee", "oh"] as const) {
        vowels[name] = smooth(name, talking ? shape.shape[name] * jaw : 0, 26, dt);
      }
      const laughPulse = still ? 0 : mood.laugh * Math.max(0, Math.sin(t * Math.PI * 4.6)) ** 2;
      const face = composeFace(mood.face, { blink: blinkWeight(t, lastBlink), open: jaw, visemes: vowels, laughPulse }, mood.visemeScale);

      // The viewer: straight out of the screen unless a tracker says otherwise.
      const viewer = viewerAngles(gazeTarget());
      const laugh = still ? 0 : body.bounce * mood.laugh;
      const pose: HaruPose = {
        eyeYaw: look.eyeYaw + viewer.yaw,
        eyePitch: look.eyePitch + viewer.pitch,
        headYaw: look.headYaw + viewer.yaw * 0.4,
        headPitch: look.headPitch + viewer.pitch * 0.4,
        chin: smooth("chin", profile.chin + body.chin + head.chin + (state === "thinking" ? 0.06 : 0), 3, dt),
        tilt: smooth("tilt", profile.headTilt + body.tilt, 3, dt),
        turn: smooth("turn", (body.turn + head.turn) * eyes.side, 2.5, dt),
        lean: smooth("lean", body.lean, 3, dt),
        arms: smooth("arms", body.arms, 3, dt),
        breathe: Math.sin(t * 1.5 * speed) * Math.min(1, energy + (still ? 0.3 : 0)),
        sway: Math.sin(t * 0.6 * speed) * energy,
        hop: laugh * Math.abs(Math.sin(t * Math.PI * 4.6)) + (speaking && !devTalkRef.current ? level * 0.3 * energy : 0),
        shiver: still ? 0 : body.tremble * (Math.sin(t * 61) * 0.6 + Math.sin(t * 43) * 0.4),
      };

      const force = picker ? (window as unknown as { __live2dForce?: Record<string, number> }).__live2dForce : undefined;
      // Arms fold for the cross moods; the pose cross-fades the arm parts (~0.5 s).
      // Held for a moment before switching, so a passing blend doesn't flick them.
      const rig = haru.rig;
      const crossed = rig.armPose ? arms.update(personaCrossed(persona, mood.dominant, armsCrossedFor(mood.dominant)), t) : false;
      if (rig.armPose) {
        haru.setParts(armParts(crossed));
        if (snapArms) {
          haru.snapPose();
          snapArms = false;
        }
      }
      const blush = personaBlush(mood.blush, persona, weights, liveMood);
      // Values in Haru's space, then onto this rig's own parameters, toggles, and expressions.
      const base = haruValues(face, pose, crossed, restMouth);
      const blushed = rig.haruBlushing ? withBlush(base, haru.blushing, blush.blush, blush.face) : { ...base, PARAM_TERE: blush.blush };
      const values = withPersona(blushed, persona, weights);
      haru.apply(
        { ...rigValues(rig, values), ...force },
        rigExtras(rig, weights, mood.tears),
        rigExpressionWeights(rig, blush.blush, mood.tears, weights),
      );
      haru.draw(dt, mvp, canvas.width, canvas.height);

      if (picker) {
        // Dev audition: where her face is on screen, for close-up screenshots.
        const b = haru.bounds;
        const headY = b.maxY - (b.maxY - b.minY) * 0.13;
        const cx = (b.minX + b.maxX) / 2;
        const rect = canvas.getBoundingClientRect();
        const sx = mvp[0]!;
        const sy = mvp[5]!;
        const px = sx * cx + mvp[12]!;
        const py = sy * headY + mvp[13]!;
        (window as unknown as { __moodStage?: unknown }).__moodStage = {
          renderer: "live2d",
          mood: mood.dominant,
          x: rect.left + ((px + 1) / 2) * rect.width,
          y: rect.top + ((1 - py) / 2) * rect.height,
          r: (b.maxY - b.minY) * 0.07 * sy * 0.5 * rect.height,
        };
      }
    };
    frame = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      haru?.release();
      haru = null;
      releaseShaders();
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      if (canvas.parentElement === mount) mount.removeChild(canvas);
    };
  }, [picker, variant, attempt]);

  return (
    <div className="vrm-stage live2d-stage" data-status={status} data-renderer="live2d">
      <div className="vrm-canvas" ref={hostRef} aria-hidden="true" />
      {picker && status === "ready" ? (
        <MoodPicker agentId={agent.id} name={agent.shortName} talking={devTalking} onTalking={setDevTalking} />
      ) : null}
      {status !== "ready" && (
        <div className="sigil" aria-hidden={status === "missing"}>
          <span className="sigil-ring outer" />
          <span className="sigil-ring inner" />
          <span className="sigil-letter">{agent.displayName.charAt(0)}</span>
          {status === "loading" || status === "error" || status === "missing" ? (
            <p className="sigil-note">
              {status === "loading"
                ? `${agent.shortName} is getting ready…`
                : status === "missing"
                  ? "Live2D files aren't fetched yet."
                  : "Her Live2D model didn't load."}
            </p>
          ) : null}
        </div>
      )}
      {status === "error" ? (
        <button type="button" className="live2d-retry" onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </button>
      ) : null}
      {/* Live2D's Sample Data Terms require their notice whenever Haru is shown; third-party models credit their creator. */}
      {status === "ready" ? (
        <p className="live2d-notice">{credit ?? "This content uses sample data owned and copyrighted by Live2D Inc."}</p>
      ) : null}
    </div>
  );
}
