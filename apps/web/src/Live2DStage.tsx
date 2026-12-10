import { useEffect, useRef, useState, type RefObject } from "react";
import type { CastAgent } from "./cast.ts";
import { moodForEmotion } from "./expressions.ts";
import { GazeController, gazeTarget } from "./gaze.ts";
import { haruValues, restMouthFor, viewerAngles, type HaruPose, type HaruValues } from "./live2d/haruParams.ts";
import { MoodTracker, personaBlush, personaFor, personaGaze, personaHead, withPersona } from "./live2d/personas.ts";
import { rigExtras, rigFor, rigValues } from "./live2d/rigs.ts";
import { castModels, faceMatrix, Live2DModel, portraitMatrix, releaseShaders } from "./live2d/runtime.ts";
import "./live2d/live2d.css";
import { MoodPicker, moodPickerEnabled } from "./MoodPicker.tsx";
import { composeFace, MoodMixer } from "./moods.ts";
import { approach, blinkWeight, musicGroove, nextBlinkIn, profileFor } from "./motion.ts";
import type { StageStatus, VoiceFrame } from "./Stage.tsx";
import { StageSigil } from "./StageSigil.tsx";
import { musicPlaying } from "./stageModel.ts";
import { stageMoodAge, stageMoodFor } from "./stageMood.ts";
import type { Visemes } from "./visemes.ts";

/**
 * Where the viewer is: a camera-based face tracker calls this with a point in
 * camera space (metres, x right, y up), or null for the screen itself. The
 * stage reads it every frame.
 */
export { setGazeTarget } from "./gaze.ts";

type Mouth = { open: number; shape: Visemes };

type Props = {
  agent: CastAgent;
  emotion: string;
  /** The live voice level and mouth, read every frame. */
  voice: RefObject<VoiceFrame>;
  activity: "idle" | "thinking" | "speaking" | "sample";
  onStatus?: (status: StageStatus, detail: string) => void;
};

/** Every model's face takes this share of the stage height, centred this far down, so the cast reads at one height. */
const FACE_SHARE = 0.24;
const FACE_Y = 0.35;

/** Dev timing for the performance check: when each companion's model was asked for and when she was drawn. */
type SwapTiming = { agentId: string; requested: number; ready: number; cold: boolean };
const swapLog: SwapTiming[] = [];
if (typeof window !== "undefined") (window as unknown as { __live2dSwaps?: SwapTiming[] }).__live2dSwaps = swapLog;

/** Fake vowels for the dev picker's "Talk" toggle. */
function fakeMouth(t: number): Mouth {
  const open = Math.max(0, Math.sin(t * 11) * 0.5 + Math.sin(t * 4.3) * 0.35 + 0.15);
  const phase = Math.floor(t * 5) % 5;
  const shape = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  shape[(["aa", "ih", "ou", "ee", "oh"] as const)[phase]] = 1;
  return { open, shape };
}

/**
 * The cast as Live2D portraits: each companion's licensed model, recoloured
 * to her design (`npm run live2d:rigs`), driven by the shared mood blend,
 * gaze, blink, and lip sync. Loads the Live2D runtime on first use.
 *
 * One canvas and GL context live as long as the stage does. A handoff
 * swaps only the model: the new companion's model loads (from memory after
 * the first time), the outgoing one stays drawn until it's ready, then its
 * textures are released, so only one model is ever on the GPU.
 */
export function Live2DStage({ agent, emotion, voice, activity, onStatus }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const live = useRef({ emotion, activity });
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const agentRef = useRef(agent);
  agentRef.current = agent;
  const onStatusRef = useRef(onStatus);
  const reducedRef = useRef(false);
  const [status, setStatus] = useState<StageStatus>("empty");
  const [picker] = useState(moodPickerEnabled);
  // Bumped to rebuild the stage: after a lost GL context is restored, or from "Try again".
  const [attempt, setAttempt] = useState(0);
  const [devTalking, setDevTalking] = useState(false);
  const devTalkRef = useRef(false);
  devTalkRef.current = devTalking;

  live.current = { emotion, activity };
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
    let haru: Live2DModel | null = null;
    let mvp: Float32Array | null = null;
    // Who is drawn, and whose model is on its way.
    let shownId: string | null = null;
    let loadingId: string | null = null;
    // Whose model just failed: not asked for again until someone else is on stage (or "Try again").
    let failedId: string | null = null;
    const seen = new Set<string>();
    let profile = profileFor(agentRef.current.id);
    let mixer = new MoodMixer(agentRef.current.id);
    let eyes = new GazeController();
    let restMouth = restMouthFor(agentRef.current.id);
    // Per-companion character (Ellie's look-away and fast blush, Yuri's calm); null for the others.
    let persona = personaFor(agentRef.current.id);
    let tracker = new MoodTracker(agentRef.current.id);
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
      if (!haru) report("loading", `Loading ${who.displayName} (Live2D)…`);
      castModels()
        .then((models) => {
          const entry = models.get(who.id);
          const rig = rigFor(entry?.rig);
          if (!entry || !rig) throw new Error(`404: no 2D model for ${who.displayName}`);
          // The stage went away (model turned off, a rebuild) while the list loaded: load nothing into a dead context.
          if (disposed || loadingId !== who.id) return null;
          return Live2DModel.load(gl, entry.url, rig);
        })
        .then((loaded) => {
          if (!loaded) return;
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
          moodSeq = -1;
          fallbackEmotion = null;
          resize();
          swapLog.push({ agentId: who.id, requested, ready: performance.now(), cold });
          report("ready", `${who.displayName} on stage (Live2D)`);
        })
        .catch((error: unknown) => {
          if (disposed || loadingId !== who.id) return;
          loadingId = null;
          failedId = who.id;
          const message = error instanceof Error ? error.message : String(error);
          console.warn("[live2d]", error);
          haru?.release();
          haru = null;
          shownId = null;
          if (/404/.test(message)) report("missing", `No 2D model for ${who.displayName} (npm run live2d:rigs)`);
          else report("error", message || "Live2D model didn't load");
        });
    }

    if (!gl) report("error", "WebGL isn't available for the Live2D stage.");
    else swapTo(agentRef.current);

    // Smoothed state, so nothing snaps.
    const smoothed: Record<string, number> = { breathRate: 1 };
    const smooth = (name: string, target: number, rate: number, dt: number) => {
      const next = approach(smoothed[name] ?? 0, target, rate, dt);
      smoothed[name] = next;
      return next;
    };
    let jaw = 0;
    let blinkAt = 1 + Math.random() * 2;
    let lastBlink = -10;
    // Breathing phase, advanced by the mood's breathing tempo so a change of pace never jumps.
    let breath = 0;
    let last = performance.now();
    let t = 0;
    // Music on the Mac: how much she's moving to it (eased 0..1), and whether the window is in front.
    let groove = 0;
    let inFront = true;
    let frontCheckAt = 0;

    function syncMood(now: number, emotionNow: string) {
      if (!shownId) return;
      const stored = stageMoodFor(shownId);
      if (stored) {
        if (stored.seq === moodSeq) return;
        moodSeq = stored.seq;
        fallbackEmotion = null;
        // A mood that began a while ago (stored reply, handoff back) resumes settled.
        const age = stageMoodAge(stored);
        // Always pass the age: a remount mid-startle mustn't replay the flinch.
        mixer.set(stored.mood, stored.intensity, now, age);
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
      if (failedId && wanted.id !== failedId) failedId = null;
      if (gl && wanted.id !== shownId && wanted.id !== loadingId && wanted.id !== failedId && !gl.isContextLost()) swapTo(wanted);
      if (!haru || !mvp || !gl) return;

      const { emotion: emotionNow, activity: state } = live.current;
      const { amp: level, mouth: liveMouth } = voiceRef.current.current;
      const shape = devTalkRef.current ? fakeMouth(t) : liveMouth;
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
      breath += dt * 1.5 * speed * smooth("breathRate", body.breathRate, 1.5, dt);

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
      // Mood mouth shapes give way to speech by whether she's talking, eased, not by each syllable.
      const talkLevel = smooth("talk", talking ? 1 : 0, 4, dt);
      const face = composeFace(
        mood.face,
        { blink: blinkWeight(t, lastBlink), open: jaw, visemes: vowels, laughPulse, talk: talkLevel },
        mood.visemeScale,
      );

      // Music playing on the Mac, with this window in front: she sways and bobs to it, less while she talks.
      if (t >= frontCheckAt) {
        frontCheckAt = t + 0.5;
        inFront = !document.hidden && document.hasFocus();
      }
      groove = approach(groove, !still && inFront && musicPlaying() ? (speaking ? 0.4 : 1) : 0, 1.2, dt);
      const music = musicGroove(t, groove, profile.energy);

      // The viewer: straight out of the screen unless a tracker says otherwise.
      const viewer = viewerAngles(gazeTarget());
      const laugh = still ? 0 : body.bounce * mood.laugh;
      const pose: HaruPose = {
        eyeYaw: look.eyeYaw + viewer.yaw,
        eyePitch: look.eyePitch + viewer.pitch,
        headYaw: look.headYaw + viewer.yaw * 0.4,
        headPitch: look.headPitch + viewer.pitch * 0.4,
        chin: smooth("chin", profile.chin + body.chin + head.chin + (state === "thinking" ? 0.06 : 0), 3, dt),
        tilt: smooth("tilt", profile.headTilt + body.tilt, 3, dt) + music.tilt,
        turn: smooth("turn", (body.turn + head.turn) * eyes.side, 2.5, dt),
        lean: smooth("lean", body.lean, 3, dt),
        breathe: Math.sin(breath) * Math.min(1, energy + (still ? 0.3 : 0)),
        sway: Math.sin(t * 0.6 * speed) * energy + music.sway,
        // The laugh bounce is sin², not |sin|, so it eases through the bottom instead of a hard kink.
        // Speech lifts her a little with the voice, smoothed so the raw level never jitters the head.
        hop:
          laugh * Math.sin(t * Math.PI * 4.6) ** 2 +
          smooth("talkHop", speaking && !devTalkRef.current ? level * 0.3 * energy : 0, 6, dt) +
          music.hop,
        startle: still ? 0 : body.startle,
      };

      const force = picker ? (window as unknown as { __live2dForce?: Record<string, number> }).__live2dForce : undefined;
      const rig = haru.rig;
      const blush = personaBlush(mood.blush, persona, weights, liveMood);
      // The stage's values, then onto this rig's own parameters and switches.
      const values = withPersona(haruValues(face, pose, restMouth, blush), persona, weights);
      const driven = { ...rigValues(rig, values), ...force };
      haru.apply(driven, rigExtras(rig, weights, mood.tears));
      if (picker) {
        // Dev audition: a per-frame trace of the stage values, for the motion checks.
        const trace = (window as unknown as { __live2dTrace?: { t: number; v: HaruValues; r: Record<string, number> }[] }).__live2dTrace;
        if (trace) trace.push({ t, v: values, r: driven });
        const w = window as unknown as { __live2dRanges?: Record<string, unknown>; __live2dRangesFor?: string };
        if (w.__live2dRangesFor !== shownId) {
          w.__live2dRangesFor = shownId ?? undefined;
          w.__live2dRanges = Object.fromEntries(Object.keys(driven).map((id) => [id, haru!.range(id)]));
        }
      }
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
  }, [picker, attempt]);

  return (
    <div className="stage-model" data-status={status} data-renderer="live2d">
      <div className="stage-canvas" ref={hostRef} aria-hidden="true" />
      {picker && status === "ready" ? (
        <MoodPicker agentId={agent.id} name={agent.displayName} talking={devTalking} onTalking={setDevTalking} />
      ) : null}
      {status !== "ready" ? (
        <StageSigil agent={agent} note={status === "empty" ? undefined : status} />
      ) : null}
      {status === "error" ? (
        <button type="button" className="live2d-retry" onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </button>
      ) : null}
    </div>
  );
}
