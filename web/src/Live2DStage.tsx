import { useEffect, useRef, useState } from "react";
import type { CastAgent } from "./cast.ts";
import { moodForEmotion } from "./expressions.ts";
import { GazeController, gazeTarget } from "./gaze.ts";
import { armParts, armsCrossedFor, haruValues, viewerAngles, withBlush, type HaruPose } from "./live2d/haruParams.ts";
import { HARU_MODELS, HaruModel, portraitMatrix, type HaruVariant } from "./live2d/runtime.ts";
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

/** `?haru=stock` shows Live2D's unmodified Haru, for comparing against the recolour. */
function variantFromUrl(): HaruVariant {
  if (typeof window === "undefined") return "nef";
  return new URLSearchParams(window.location.search).get("haru") === "stock" ? "stock" : "nef";
}

/** Fake vowels for the dev picker's "Talk" toggle (same as the 3D stage). */
function fakeMouth(t: number): Mouth {
  const open = Math.max(0, Math.sin(t * 11) * 0.5 + Math.sin(t * 4.3) * 0.35 + 0.15);
  const phase = Math.floor(t * 5) % 5;
  const shape = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  shape[(["aa", "ih", "ou", "ee", "oh"] as const)[phase]] = 1;
  return { open, shape };
}

/**
 * Nef as a Live2D portrait: Live2D's sample model Haru, recoloured toward
 * Nef's palette, driven by the same mood blend, gaze, blink, and lip sync as
 * the 3D stage. Loads the Live2D runtime on first use.
 */
export function Live2DStage({ agent, emotion, amp, mouth, activity, onStatus }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const live = useRef({ emotion, amp, mouth, activity });
  const onStatusRef = useRef(onStatus);
  const reducedRef = useRef(false);
  const [status, setStatus] = useState<StageStatus>("empty");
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
    const profile = profileFor(agent.id);
    const mixer = new MoodMixer(agent.id);
    const eyes = new GazeController();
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
      if (haru) mvp = portraitMatrix(haru.bounds, width / height);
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
      report("error", "The Live2D canvas lost its graphics context.");
    };
    const onRestored = () => {
      if (!disposed) setAttempt((n) => n + 1);
    };
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);

    if (!gl) {
      report("error", "WebGL isn't available for the Live2D stage.");
    } else {
      report("loading", `Loading ${agent.shortName} (Live2D)…`);
      HaruModel.load(gl, HARU_MODELS[variant])
        .then((loaded) => {
          if (disposed) {
            loaded.release();
            return;
          }
          haru = loaded;
          resize();
          report("ready", `${agent.shortName} on stage (Live2D)`);
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          console.warn("[live2d]", error);
          if (/404/.test(message)) report("missing", "Live2D files not fetched (npm run live2d:fetch)");
          else report("error", message || "Live2D model didn't load");
        });
    }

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
      const stored = stageMoodFor(agent.id);
      if (stored) {
        if (stored.seq === moodSeq) return;
        moodSeq = stored.seq;
        fallbackEmotion = null;
        mixer.set(stored.mood, stored.intensity, now);
        eyes.react(now);
        return;
      }
      moodSeq = -1;
      if (emotionNow === fallbackEmotion) return;
      fallbackEmotion = emotionNow;
      const fallback = moodForEmotion(emotionNow);
      mixer.set(fallback.mood, fallback.intensity, now);
    }

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const dt = Math.min(Math.max((now - last) / 1000, 0), 0.1);
      last = now;
      t += dt;
      if (!haru || !mvp || !gl) return;

      const { emotion: emotionNow, amp: level, activity: state } = live.current;
      const shape = devTalkRef.current ? fakeMouth(t) : live.current.mouth;
      const speaking = devTalkRef.current || state === "speaking";
      const still = reducedRef.current;
      syncMood(t, emotionNow);
      const mood = mixer.sample(t);
      const body = mood.body;
      const energy = still ? 0 : profile.energy * Math.max(0.2, body.energy);
      const speed = profile.tempo;

      const look = eyes.update(t, dt, mood.gaze, { thinking: state === "thinking", still });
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
        chin: smooth("chin", profile.chin + body.chin + (state === "thinking" ? 0.06 : 0), 3, dt),
        tilt: smooth("tilt", profile.headTilt + body.tilt, 3, dt),
        turn: smooth("turn", body.turn * eyes.side, 2.5, dt),
        lean: smooth("lean", body.lean, 3, dt),
        arms: smooth("arms", body.arms, 3, dt),
        breathe: Math.sin(t * 1.5 * speed) * Math.min(1, energy + (still ? 0.3 : 0)),
        sway: Math.sin(t * 0.6 * speed) * energy,
        hop: laugh * Math.abs(Math.sin(t * Math.PI * 4.6)) + (speaking && !devTalkRef.current ? level * 0.3 * energy : 0),
        shiver: still ? 0 : body.tremble * (Math.sin(t * 61) * 0.6 + Math.sin(t * 43) * 0.4),
      };

      const force = picker ? (window as unknown as { __live2dForce?: Record<string, number> }).__live2dForce : undefined;
      // Arms fold for the cross moods; the pose cross-fades the arm parts (~0.5 s).
      const crossed = armsCrossedFor(mood.dominant);
      haru.setParts(armParts(crossed));
      haru.apply({ ...withBlush(haruValues(face, pose, crossed), haru.blushing, mood.blush), ...force });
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
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      if (canvas.parentElement === mount) mount.removeChild(canvas);
    };
  }, [agent, picker, variant, attempt]);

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
      {/* Required by Live2D's Sample Data Terms whenever Haru is shown. */}
      <p className="live2d-notice">This content uses sample data owned and copyrighted by Live2D Inc.</p>
    </div>
  );
}
