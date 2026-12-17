import { useEffect, useRef, useState, type RefObject } from "react";
import type { CastAgent } from "./cast.ts";
import { moodForEmotion } from "./expressions.ts";
import { GazeController, gazeTarget } from "./gaze.ts";
import { haruValues, restMouthFor, viewerAngles, type HaruPose, type HaruValues } from "./live2d/haruParams.ts";
import { MoodTracker, personaBlush, personaFor, personaGaze, personaHead, withPersona } from "./live2d/personas.ts";
import { applyLife, lifeInput, StageLife } from "./live2d/life.ts";
import { fillPost, rigCaps, rigExtras, rigFor, rigPost, rigValues, touchFrameFor } from "./live2d/rigs.ts";
import { castModels, faceMatrix, Live2DModel, portraitMatrix, releaseShaders } from "./live2d/runtime.ts";
import "./live2d/live2d.css";
import { coveredByWindow, onCoverChange, shouldLoadModel } from "./stageCover.ts";
import { MoodPicker, moodPickerEnabled } from "./MoodPicker.tsx";
import { composeFace, MoodMixer } from "./moods.ts";
import { approach, blinkWeight, musicGroove, nextBlinkIn, profileFor } from "./motion.ts";
import type { StageStatus, VoiceFrame } from "./Stage.tsx";
import { StageSigil } from "./StageSigil.tsx";
import { musicPlaying } from "./stageModel.ts";
import { stageMoodAge, stageMoodFor } from "./stageMood.ts";
import {
  busyReaction,
  DRAG_SPRING,
  DRAG_START_PX,
  FOLLOW_SPRING,
  kindForZone,
  LineGate,
  PatMeter,
  pointerGaze,
  reactionFor,
  dragReach,
  intoCanvas,
  setDownReaction,
  springStep,
  TouchTally,
  TOUCH_LEVELS,
  zoneAt,
  zoneBoxes,
  type Spring1,
  type StageTouch,
  type TouchKind,
  type TouchReaction,
  type TouchZone,
} from "./stageTouch.ts";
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
  /**
   * She was touched and has something to say about it: the page asks the hub
   * for her line (stageTouch.ts). Her face has already reacted. Not called
   * while she's answering, or more often than LineGate allows.
   */
  onTouch?: (touch: StageTouch) => void;
  /** Called inside the press itself (pointerdown and pointerup), so the page can unlock sound there. */
  onGesture?: () => void;
  /**
   * Out of sight this long (window closed or hidden, or another app's window over it), her model and its textures are freed
   * for the speech engines; she loads again, from memory, when the stage is seen. The last frame
   * stays up meanwhile. Off when not given.
   */
  releaseHiddenMs?: number;
  /**
   * Smooth pacing: 60 frames a second at rest and the display's own rate while she's busy (120 on
   * ProMotion). Without it (the phone): 30 at rest, 60 busy, for the battery.
   */
  smooth?: boolean;
  /**
   * Where the pointer is on her, for the page's hint (touchHint.ts): a zone when it comes onto a
   * part that can be touched (and when it moves to another), `off` when it leaves her, `press` when
   * she's pressed (a tap or a drag starts) and `pat` when a rub on her head starts. Only on a change, never every frame. A mouse or pen only.
   */
  onHover?: (hover: StageHover) => void;
};

/** What `onHover` reports: the pointer on a part of her (client px), off her, pressing her, or a pat started. */
export type StageHover = { kind: "on"; zone: TouchZone; x: number; y: number } | { kind: "off" } | { kind: "press" } | { kind: "pat" };

/** Time between frames while she's busy (60 a second) and once she's calm (30), on any display rate. */
const BUSY_FRAME_MS = 1000 / 60;
const CALM_FRAME_MS = 1000 / 30;
/** Smooth pacing: every display frame while she's busy, 60 a second once she's calm. */
const SMOOTH_BUSY_FRAME_MS = 0;
const SMOOTH_CALM_FRAME_MS = 1000 / 60;
/** And while the drawer covers the stage (20 a second). */
const COVERED_FRAME_MS = 1000 / 20;
/** How long she has to be calm before the frame rate drops, so a release or a last word settles at full rate. */
const CALM_AFTER_MS = 1500;
/** With no model drawn (loading, freed, failed), how often the loop looks for one to load. */
const EMPTY_CHECK_MS = 250;
/** Back from being freed: her last frame stands in this long before the loading mark shows. */
const SLOW_RETURN_MS = 700;
/** A model that drew before and now failed (the hub restarting) is tried again, backing off to this. */
const RETRY_FIRST_MS = 2000;
const RETRY_MAX_MS = 30_000;

/** Every model's face takes this share of the stage height, centred this far down, so the cast reads at one height. */
const FACE_SHARE = 0.24;
const FACE_Y = 0.35;

/** How much a touch makes her step back (shrinks her a little, as if a step further away) and lean away. */
const RECOIL_SCALE = 0.04;
const RECOIL_LEAN = 0.12;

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
export function Live2DStage({ agent, emotion, voice, activity, onStatus, onTouch, onGesture, onHover, releaseHiddenMs, smooth }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const smoothRef = useRef(smooth);
  smoothRef.current = smooth;
  const live = useRef({ emotion, activity });
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const agentRef = useRef(agent);
  agentRef.current = agent;
  const onStatusRef = useRef(onStatus);
  const onTouchRef = useRef(onTouch);
  onTouchRef.current = onTouch;
  const onGestureRef = useRef(onGesture);
  onGestureRef.current = onGesture;
  const onHoverRef = useRef(onHover);
  onHoverRef.current = onHover;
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
    let releaseTimer = 0;
    /** Her model was freed out of sight (releaseHiddenMs) and her last frame is still on the canvas. */
    let frozen = false;
    /** Whose model was freed: loaded again, she carries on with her mood, life and pose. */
    let resumeId: string | null = null;
    let slowTimer = 0;
    let retryTimer = 0;
    let retryMs = RETRY_FIRST_MS;
    /** Loading again on its own after a failure: the error stays up until it works. */
    let retrying = false;
    let profile = profileFor(agentRef.current.id);
    let mixer = new MoodMixer(agentRef.current.id);
    let eyes = new GazeController();
    let restMouth = restMouthFor(agentRef.current.id);
    // Per-companion character (Ellie's look-away and fast blush, Yuri's calm); null for the others.
    let persona = personaFor(agentRef.current.id);
    let tracker = new MoodTracker(agentRef.current.id);
    let moodSeq = -1;
    let fallbackEmotion: string | null = null;
    // Cheeks, squeezed eyes, free arms, the thinking pose and idle life (life.ts), fitted to her rig once it's loaded.
    let life = new StageLife({ arms: false, body: true, cheekPuff: false, squeeze: false, furrow: false, handToFace: false, eyeSmile: true });
    const lifeIn = lifeInput();

    // ---- Touch: handlers only note what the pointer did; the frame loop does the work. ----
    const stageEl = mount.closest<HTMLElement>(".stage") ?? mount;
    const input = {
      /** The pointer is over the stage (and the window is in front): her eyes may follow it. */
      inside: false,
      x: 0,
      y: 0,
      /** A press on the canvas, not yet seen by the frame loop. */
      down: false,
      downX: 0,
      downY: 0,
      /** The press ended (or was cancelled), not yet seen by the frame loop. */
      up: false,
      pressId: -1,
      rectDirty: true,
      /** The last pointer was a mouse or a pen (it can hover); a finger can't. */
      hovers: false,
      /** The pointer is over her canvas itself, not a pill, chip or box drawn over the stage. */
      onCanvas: false,
    };
    const rect = { left: 0, top: 0, width: 1, height: 1 };
    /** The matrix she was last drawn with: her place plus the drag and step back. Reused every frame. */
    const drawn = new Float32Array(16);
    let drawnReady = false;
    const press = {
      active: false,
      onHer: false,
      zone: null as TouchZone | null,
      mode: "none" as "none" | "press" | "pat" | "drag",
      startX: 0,
      startY: 0,
      /** Clip-space point where the drag began. */
      startNX: 0,
      startNY: 0,
      lastMX: 0,
      lastMY: 0,
      /** Her side under the last press (life.ts LifeInput.grab); kept after release while she answers it. */
      grab: 0,
    };
    let pat = new PatMeter();
    let tally = new TouchTally();
    let gate = new LineGate();
    /** The pat level her face last showed (lines can lag behind it while she speaks). */
    let patShown = 0;
    const offX: Spring1 = { x: 0, v: 0 };
    const offY: Spring1 = { x: 0, v: 0 };
    let dragging = false;
    /** Her touch face holds until then; then her own mood comes back. */
    let touchHold = -1;
    let touchFace = false;
    let recoilTarget = 0;
    let awayUntil = -1;
    /** When she last asked for a line: her speaking soon after is that line, not a reply. */
    let lineAt = -Infinity;
    let follow = 0;
    let pointerYaw = 0;
    let pointerPitch = 0;
    let shownDragging = false;
    let shownHeld = false;
    /** The part of her under a resting (hovering) pointer, as last reported; and where the pointer was then. */
    let hoverZone: TouchZone | null = null;
    let hoverX = NaN;
    let hoverY = NaN;
    /** Whether a press was last reported (once per press, so a held hint goes away). */
    let pressShown = false;
    /** This press has already reported its pat. */
    let patSaid = false;

    function resetTouch() {
      pat = new PatMeter();
      tally = new TouchTally();
      gate = new LineGate();
      patShown = 0;
      offX.x = offX.v = offY.x = offY.v = 0;
      press.active = false;
      press.mode = "none";
      dragging = false;
      touchHold = -1;
      touchFace = false;
      recoilTarget = 0;
      awayUntil = -1;
      lineAt = -Infinity;
    }

    const onPointerMove = (event: PointerEvent) => {
      input.hovers = event.pointerType !== "touch";
      input.onCanvas = mount.contains(event.target as Node);
      input.inside = true;
      input.x = event.clientX;
      input.y = event.clientY;
    };
    const onPointerEnter = (event: PointerEvent) => {
      input.rectDirty = true;
      onPointerMove(event);
    };
    const onPointerLeave = (event: PointerEvent) => {
      // A held press (captured) keeps going; otherwise she stops following.
      if (event.pointerId !== input.pressId || !press.active) input.inside = false;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (input.pressId !== -1 && input.pressId !== event.pointerId) return;
      // No text selection, no focus jump, no long-press callout while touching her.
      event.preventDefault();
      input.pressId = event.pointerId;
      input.down = true;
      input.up = false;
      input.downX = input.x = event.clientX;
      input.downY = input.y = event.clientY;
      input.inside = true;
      input.rectDirty = true;
      try {
        mount.setPointerCapture(event.pointerId);
      } catch {
        // Not capturable (synthetic event): the press still works over the canvas.
      }
      onGestureRef.current?.();
    };
    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerId !== input.pressId) return;
      input.up = true;
      input.x = event.clientX;
      input.y = event.clientY;
      input.pressId = -1;
      if (event.type === "pointerup") onGestureRef.current?.();
      // A finger lifted is gone: she looks back at the viewer.
      if (event.pointerType !== "mouse") input.inside = false;
    };
    /** Out of the window or out of sight: never follow, and let go of anything held. */
    const onAway = () => {
      if (document.visibilityState === "visible" && document.hasFocus()) return;
      input.inside = false;
      if (input.pressId !== -1) {
        input.pressId = -1;
        input.up = true;
      }
    };
    stageEl.addEventListener("pointermove", onPointerMove);
    stageEl.addEventListener("pointerenter", onPointerEnter);
    stageEl.addEventListener("pointerleave", onPointerLeave);
    mount.addEventListener("pointerdown", onPointerDown);
    mount.addEventListener("pointerup", onPointerUp);
    mount.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("blur", onAway);
    document.addEventListener("visibilitychange", onAway);

    const canvas = document.createElement("canvas");
    mount.appendChild(canvas);
    // No depth or stencil buffer: Live2D draws with the depth test off and clips with its own mask textures, so a
    // retina-sized (multisampled) depth buffer would only take memory.
    const attrs: WebGLContextAttributes = { alpha: true, premultipliedAlpha: true, antialias: true, depth: false, stencil: false };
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
      const sized = canvas.width !== width || canvas.height !== height;
      if (sized) {
        canvas.width = width;
        canvas.height = height;
      }
      input.rectDirty = true;
      if (haru) {
        const f = haru.rig.framing;
        // Framed in her stage box; the canvas may reach past it under the top bar and the dock (Stage.tsx).
        const style = getComputedStyle(mount);
        const bleedTop = Math.max(0, parseFloat(style.getPropertyValue("--bleed-top")) || 0) * dpr;
        const bleedBottom = Math.max(0, parseFloat(style.getPropertyValue("--bleed-bottom")) || 0) * dpr;
        const aspect = width / Math.max(1, height - bleedTop - bleedBottom);
        const framed = haru.face
          ? faceMatrix(haru.face, aspect, FACE_SHARE * (f.faceScale ?? 1), FACE_Y + (f.faceY ?? 0))
          : portraitMatrix(haru.bounds, aspect, f.top, f.span);
        mvp = intoCanvas(framed, height, bleedTop, bleedBottom);
      }
      // A new size clears the canvas. Resize observers run after this frame's draw and before
      // the paint, so draw again now, or a side view opening shows a blank frame.
      if (sized && haru) redrawNow?.(performance.now());
      // Freed, her last frame just went with the old size: the loading mark until she's back.
      if (sized && frozen) {
        frozen = false;
        report("loading", `Loading ${agentRef.current.displayName} (Live2D)…`);
      }
    }
    let redrawNow: ((now: number) => void) | null = null;
    const observer = new ResizeObserver(() => resize());
    observer.observe(mount);
    resize();

    // Lost context: stop drawing into it at once; rebuild everything when the browser restores it.
    const onLost = (event: Event) => {
      event.preventDefault();
      cancelAnimationFrame(frame);
      window.clearTimeout(emptyTimer);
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


    /** Clears the canvas: someone else's last frame mustn't stand in for her. */
    function clearCanvas() {
      frozen = false;
      if (!gl || gl.isContextLost()) return;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }

    /** Load whoever holds the stage; the previous model keeps drawing until hers is ready. */
    function swapTo(who: CastAgent) {
      if (!gl || loadingId === who.id) return;
      loadingId = who.id;
      const requested = performance.now();
      const cold = !seen.has(who.id);
      window.clearTimeout(slowTimer);
      if (frozen && who.id === resumeId) {
        // Back from being freed: her last frame stands in, and the loading mark shows only if this is slow.
        slowTimer = window.setTimeout(() => {
          if (!disposed && loadingId === who.id) report("loading", `Loading ${who.displayName} (Live2D)…`);
        }, SLOW_RETURN_MS);
      } else if (!haru && !retrying) {
        if (frozen) clearCanvas();
        report("loading", `Loading ${who.displayName} (Live2D)…`);
      }
      retrying = false;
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
          window.clearTimeout(slowTimer);
          retryMs = RETRY_FIRST_MS;
          // The same companion back after being freed carries on where she was.
          const resumed = who.id === resumeId;
          resumeId = null;
          frozen = false;
          haru?.release();
          haru = loaded;
          shownId = who.id;
          loadingId = null;
          seen.add(who.id);
          if (!resumed) {
            // Her own posture, moods, and gaze start fresh.
            profile = profileFor(who.id);
            mixer = new MoodMixer(who.id);
            eyes = new GazeController();
            restMouth = restMouthFor(who.id);
            persona = personaFor(who.id);
            tracker = new MoodTracker(who.id);
            moodSeq = -1;
            fallbackEmotion = null;
            life = new StageLife(rigCaps(loaded.rig, (id) => loaded.has(id)));
          }
          resetTouch();
          resize();
          swapLog.push({ agentId: who.id, requested, ready: performance.now(), cold });
          report("ready", `${who.displayName} on stage (Live2D)`);
        })
        .catch((error: unknown) => {
          if (disposed || loadingId !== who.id) return;
          window.clearTimeout(slowTimer);
          loadingId = null;
          failedId = who.id;
          const message = error instanceof Error ? error.message : String(error);
          console.warn("[live2d]", error);
          haru?.release();
          haru = null;
          shownId = null;
          if (frozen) clearCanvas();
          // She drew before, so this is passing (the hub restarting reads as no models at all): try
          // again, backing off. A model that was never there isn't asked for again on its own.
          const known = seen.has(who.id);
          if (known || !/404/.test(message)) {
            window.clearTimeout(retryTimer);
            retryTimer = window.setTimeout(() => {
              if (disposed || failedId !== who.id) return;
              failedId = null;
              retrying = true;
            }, retryMs);
            retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
          }
          if (/404/.test(message) && !known) report("missing", `No 2D model for ${who.displayName} (npm run live2d:rigs)`);
          else report("error", message || "Live2D model didn't load");
        });
    }

    if (!gl) report("error", "WebGL isn't available for the Live2D stage.");
    else swapTo(agentRef.current);

    // Out of sight for a while (hidden, or covered by another app's window): free her model and
    // textures (hundreds of MB on the GPU). Nothing is drawn meanwhile anyway; the frame loop loads
    // her again on the first frame back, her last frame standing in until hers is drawn.
    const outOfSight = () => document.hidden || coveredByWindow();
    const onVisibility = () => {
      window.clearTimeout(releaseTimer);
      if (!releaseHiddenMs || !outOfSight()) return;
      releaseTimer = window.setTimeout(() => {
        if (disposed || !outOfSight() || !haru) return;
        resumeId = shownId;
        haru.release();
        haru = null;
        shownId = null;
        loadingId = null;
        frozen = true;
      }, releaseHiddenMs);
    };
    document.addEventListener("visibilitychange", onVisibility);
    onVisibility();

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
      // A touch face holds; then her own mood comes back, settled (a new one waits until then).
      if (touchFace) {
        if (now < touchHold) return;
        touchFace = false;
        recoilTarget = 0;
        moodSeq = -1;
        fallbackEmotion = null;
      }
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

    /** Show a touch face now: her mood mixer takes it like any mood, and it holds for a few seconds. */
    function react(r: TouchReaction, now: number) {
      mixer.set(r.mood, r.intensity, now);
      tracker.set(r.mood, r.intensity, now);
      eyes.react(now);
      touchFace = true;
      touchHold = now + r.hold;
      recoilTarget = r.recoil;
      if (r.away) awayUntil = now + r.hold;
    }

    /** A touch: her face at once, and a line when she's free to say one. */
    function touched(kind: TouchKind, level: number, now: number, state: string) {
      const id = shownId;
      if (!id) return;
      const r = reactionFor(id, kind, level);
      // Speaking soon after asking for a line is that line: faces stay full, only lines wait.
      const ownLine = state !== "idle" && now - lineAt < 8;
      if (state !== "idle" && !ownLine) {
        // Mid-reply: a lighter face, never a line or a step back; her reply goes on.
        react(busyReaction(r), now);
        life.touch(kind, level, r.mood, now, eyes.side);
        return;
      }
      if (gate.quiet(now, kind)) {
        // Turned away after the last straw: she stays turned away a little longer.
        if (awayUntil > now) awayUntil = Math.max(awayUntil, now + 1.5);
        return;
      }
      react(r, now);
      life.touch(kind, level, r.mood, now, eyes.side);
      if (state !== "idle" || !gate.open(now, kind)) return;
      gate.said(now, kind, level);
      lineAt = now;
      if (level >= TOUCH_LEVELS[kind] && kind !== "pat") tally.reset(kind);
      onTouchRef.current?.({ agentId: id, kind, level });
    }

    /** Client pixels → her model space, through the matrix she was last drawn with. */
    function toModelX(clientX: number) {
      const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
      return (nx - drawn[12]!) / drawn[0]!;
    }
    function toModelY(clientY: number) {
      const ny = 1 - ((clientY - rect.top) / rect.height) * 2;
      return (ny - drawn[13]!) / drawn[5]!;
    }
    function toClipX(clientX: number) {
      return ((clientX - rect.left) / rect.width) * 2 - 1;
    }
    function toClipY(clientY: number) {
      return 1 - ((clientY - rect.top) / rect.height) * 2;
    }

    /** The pointer's part in the frame loop: presses, pats, drags, and where her eyes go. */
    function touchFrame(model: Live2DModel, now: number, dt: number, state: string, still: boolean) {
      if (input.rectDirty) {
        input.rectDirty = false;
        const box = canvas.getBoundingClientRect();
        rect.left = box.left;
        rect.top = box.top;
        rect.width = Math.max(1, box.width);
        rect.height = Math.max(1, box.height);
      }
      const face = model.face ?? model.bounds;
      const frame = touchFrameFor(model.rig);
      const faceH = Math.max(face.maxY - face.minY, 1e-6);

      if (input.down && drawnReady) {
        input.down = false;
        const mx = toModelX(input.downX);
        const my = toModelY(input.downY);
        press.active = true;
        press.onHer = model.hitTest(mx, my);
        press.zone = press.onHer ? zoneAt(mx, my, face, frame, model.hitAreas) : null;
        // Which of her sides: model x grows to the viewer's right, which is her left.
        const offCentre = (mx - (face.minX + face.maxX) / 2) / Math.max(face.maxX - face.minX, 1e-6);
        press.grab = Math.abs(offCentre) < 0.25 ? 0 : offCentre > 0 ? -1 : 1;
        // Off her (the light around her, below her waist): nothing to react to.
        if (!press.zone) press.onHer = false;
        press.mode = press.onHer ? "press" : "none";
        press.startX = input.downX;
        press.startY = input.downY;
        press.startNX = toClipX(input.downX) - offX.x;
        press.startNY = toClipY(input.downY) - offY.x;
        press.lastMX = mx;
        press.lastMY = my;
      }

      if (press.active && press.onHer) {
        const travel = Math.hypot(input.x - press.startX, input.y - press.startY);
        if (press.mode === "press" && travel > DRAG_START_PX) {
          // A rub on her head is a pat (on her face, a cheek rub too); anywhere else, moving the press picks her up.
          if (press.zone === "head" || press.zone === "face") {
            press.mode = "pat";
            if (!patSaid) {
              patSaid = true;
              onHoverRef.current?.({ kind: "pat" });
            }
          }
          else {
            press.mode = "drag";
            dragging = true;
            touched("drag", 1, now, state);
          }
        }
        const mx = toModelX(input.x);
        const my = toModelY(input.y);
        if (press.mode === "pat") {
          const zone = zoneAt(mx, my, face, frame, model.hitAreas);
          const rubbed = Math.hypot(mx - press.lastMX, my - press.lastMY) / faceH;
          if (zone === "head" || zone === "face") pat.rub(rubbed, now);
          if (zone === "face") life.rubFace(rubbed, now);
        }
        press.lastMX = mx;
        press.lastMY = my;
        if (press.mode === "drag" && !still) {
          // Anywhere on the stage: the point she was picked up by follows the pointer to the canvas's edge.
          springStep(offX, dragReach(toClipX(input.x), press.startNX), dt, FOLLOW_SPRING.stiffness, FOLLOW_SPRING.damping);
          springStep(offY, dragReach(toClipY(input.y), press.startNY), dt, FOLLOW_SPRING.stiffness, FOLLOW_SPRING.damping);
        }
      }

      if (input.up) {
        input.up = false;
        if (press.active && press.onHer && press.zone) {
          if (press.mode === "drag") react(setDownReaction(shownId ?? "nef"), now);
          else if (press.mode === "press") {
            const kind = kindForZone(press.zone);
            if (kind === "pat") pat.tap(now);
            else touched(kind, tally.hit(kind, now), now, state);
          }
        }
        press.active = false;
        press.mode = "none";
        dragging = false;
        patSaid = false;
      }

      // Under a resting mouse: which part of her, for the cursor and the page's hint. Looked at only
      // when the pointer has moved, so a still pointer costs nothing.
      if (press.active !== pressShown) {
        pressShown = press.active;
        if (pressShown) onHoverRef.current?.({ kind: "press" });
      }
      if (!press.active && (input.x !== hoverX || input.y !== hoverY || !input.inside || !input.onCanvas)) {
        hoverX = input.x;
        hoverY = input.y;
        let zone: TouchZone | null = null;
        if (input.inside && input.hovers && input.onCanvas && drawnReady) {
          const mx = toModelX(input.x);
          const my = toModelY(input.y);
          zone = model.hitTest(mx, my) ? zoneAt(mx, my, face, frame, model.hitAreas) : null;
        }
        if (zone !== hoverZone) {
          hoverZone = zone;
          if (zone) mount.dataset.touch = zone;
          else delete mount.dataset.touch;
          onHoverRef.current?.(zone ? { kind: "on", zone, x: input.x, y: input.y } : { kind: "off" });
        }
      }

      // Back to her place: springs retarget from wherever she is, so a grab mid-way just carries on.
      if (!dragging || still) {
        springStep(offX, 0, dt, DRAG_SPRING.stiffness, DRAG_SPRING.damping);
        springStep(offY, 0, dt, DRAG_SPRING.stiffness, DRAG_SPRING.damping);
        if (still) offX.x = offX.v = offY.x = offY.v = 0;
      }

      // Pats: the meter falls when the rubbing stops; each new level shows a face, and a line when she's free.
      pat.update(now, dt);
      patShown = Math.min(patShown, pat.level());
      const due = pat.due();
      if (due) {
        const free = state === "idle" && gate.open(now, "pat");
        if (free || due > patShown) {
          patShown = Math.max(patShown, due);
          touched("pat", due, now, state);
          if (free) pat.mark(due);
        }
      }

      // Her eyes on the pointer while it's over the stage; back to you when it leaves.
      const followWanted = input.inside && now >= awayUntil;
      if (followWanted && model.face) {
        const fx = (face.minX + face.maxX) / 2;
        const fy = (face.minY + face.maxY) / 2;
        const sx = rect.left + ((drawn[0]! * fx + drawn[12]! + 1) / 2) * rect.width;
        const sy = rect.top + ((1 - (drawn[5]! * fy + drawn[13]!)) / 2) * rect.height;
        const g = pointerGaze(input.x - sx, input.y - sy, rect.height);
        pointerYaw = approach(pointerYaw, g.yaw, 14, dt);
        pointerPitch = approach(pointerPitch, g.pitch, 14, dt);
      }
      follow = approach(follow, followWanted ? 1 : 0, followWanted ? 5 : 2.2, dt);

      if (dragging !== shownDragging) {
        shownDragging = dragging;
        if (dragging) mount.dataset.dragging = "";
        else delete mount.dataset.dragging;
      }
      // Reduced motion: no follow or spring, she just dims a little while held.
      const held = dragging && still;
      if (held !== shownHeld) {
        shownHeld = held;
        if (held) mount.dataset.held = "";
        else delete mount.dataset.held;
      }
    }

    // Frame rate, smooth (Mac and browser): every display frame while she's busy (120 on ProMotion),
    // 60 once she has been calm a moment (nobody pointing at her or holding her, no voice). Otherwise
    // (the phone): 60 busy, 30 calm. Behind the drawer, 20 either way; breathing, blinks and hair still move.
    let drawnAt = -Infinity;
    let busyAt = performance.now();
    let tickAt = -Infinity;
    /** The display's own frame time, measured (60 Hz, 90, 120, 144…). */
    let refreshMs = 1000 / 60;
    let seenX = NaN;
    let seenY = NaN;
    // Another app's window covers the whole stage (the Mac app says so; macOS still calls the page
    // visible while its corners peek out): the loop stops, the last frame stays, and it starts again
    // when she's uncovered.
    let emptyTimer = 0;
    const onCover = () => {
      onVisibility();
      if (coveredByWindow() || disposed) return;
      cancelAnimationFrame(frame);
      window.clearTimeout(emptyTimer);
      frame = requestAnimationFrame(tick);
    };
    const tick = (now: number) => {
      if (coveredByWindow()) return;
      // No model drawn and none on its way (freed, failed, none to show): look a few times a second.
      const slow = !haru && !loadingId;
      if (slow) emptyTimer = window.setTimeout(() => (frame = requestAnimationFrame(tick)), EMPTY_CHECK_MS);
      else frame = requestAnimationFrame(tick);
      // The display's frame time, from back-to-back frames only.
      if (tickAt > -Infinity) refreshMs += (Math.min(Math.max(now - tickAt, 4), 34) - refreshMs) * 0.1;
      tickAt = slow ? -Infinity : now;
      const { activity: doing } = live.current;
      const covered = Boolean(stageEl.closest("[inert]"));
      // Chats or the Library open beside her (the page's data-drawer): she's still in view and can be touched, so
      // a pointer on her or her voice still runs at full rate; at rest she draws as behind the drawer.
      const behind = covered || Boolean(stageEl.closest("[data-drawer]"));
      // A pointer resting over the stage is calm once her eyes have settled; only a moving one keeps her busy.
      const pointerMoved = input.inside && !covered && (input.x !== seenX || input.y !== seenY);
      seenX = input.x;
      seenY = input.y;
      if (
        pointerMoved ||
        input.down ||
        input.up ||
        press.active ||
        doing === "speaking" ||
        doing === "sample" ||
        devTalkRef.current ||
        voiceRef.current.current.amp > 0.001
      ) {
        busyAt = now;
      }
      // Behind the open drawer (the room is inert under its scrim) she only needs to breathe.
      const busy = now - busyAt <= CALM_AFTER_MS;
      const gap = behind && !busy
        ? COVERED_FRAME_MS
        : smoothRef.current
          ? (busy ? SMOOTH_BUSY_FRAME_MS : SMOOTH_CALM_FRAME_MS)
          : (busy ? BUSY_FRAME_MS : CALM_FRAME_MS);
      // Draw on the display frame nearest each due time, so 90 and 144 Hz average the same rates.
      if (now < drawnAt + gap - refreshMs / 2) return;
      drawnAt = Math.max(drawnAt + gap, now - refreshMs / 2);
      drawFrame(now);
    };
    /** One frame: also called straight from a resize, since resizing the canvas clears it. */
    function drawFrame(now: number) {
      const dt = Math.min(Math.max((now - last) / 1000, 0), 0.1);
      last = now;
      t += dt;
      const wanted = agentRef.current;
      if (failedId && wanted.id !== failedId) failedId = null;
      if (gl && !gl.isContextLost() && shouldLoadModel({ wantedId: wanted.id, shownId, loadingId, failedId, outOfSight: outOfSight() })) {
        swapTo(wanted);
      }
      if (!haru || !mvp || !gl) return;

      const { emotion: emotionNow, activity: state } = live.current;
      const { amp: level, mouth: liveMouth } = voiceRef.current.current;
      const shape = devTalkRef.current ? fakeMouth(t) : liveMouth;
      const speaking = devTalkRef.current || state === "speaking";
      const still = reducedRef.current;
      touchFrame(haru, t, dt, state, still);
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

      // Life: touch > speaking > thinking > idle, on her arms, head and body; her cheeks and eyes on top.
      lifeIn.thinking = state === "thinking";
      lifeIn.speaking = speaking;
      lifeIn.amp = devTalkRef.current ? (shape?.open ?? 0) * 0.6 : level;
      lifeIn.breathe = Math.sin(breath);
      lifeIn.energy = energy;
      lifeIn.still = still;
      lifeIn.side = eyes.side;
      lifeIn.dragging = dragging && !still;
      lifeIn.grab = press.grab;
      lifeIn.mood = mood.dominant;
      const lf = life.update(lifeIn, t, dt);

      // Her eyes go up and away only once the thinking pose has begun, never for a quick reply.
      const look = eyes.update(t, dt, personaGaze(mood.gaze, persona, weights), { thinking: lf.think > 0.5, still });
      const head = personaHead(persona, weights);
      // Blinks stay under reduced motion: they're small, and a face that never blinks reads as wrong.
      if (look.blink && t - lastBlink > 0.6) {
        lastBlink = t;
        blinkAt = t + nextBlinkIn(profile.blinkEvery * lf.blinkEvery);
      }
      if (t >= blinkAt) {
        lastBlink = t;
        blinkAt = t + nextBlinkIn(profile.blinkEvery * lf.blinkEvery);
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
        { blink: blinkWeight(lastBlink + (t - lastBlink) / lf.blinkSlow, lastBlink), open: jaw, visemes: vowels, laughPulse, talk: talkLevel },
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
      // Touch: a step back, turning away at the last straw, and a sway while she's carried.
      const recoil = still ? 0 : smooth("recoil", touchFace ? recoilTarget : 0, touchFace && recoilTarget > 0 ? 9 : 2.5, dt);
      const away = smooth("away", t < awayUntil ? 1 : 0, t < awayUntil ? 4 : 2, dt);
      const carried = still ? 0 : Math.max(-0.3, Math.min(0.3, -offX.v * 0.35));
      // Her eyes follow the pointer over the stage (the head a little), blended with her own gaze.
      const eyeYaw = look.eyeYaw + (pointerYaw - look.eyeYaw) * follow + away * 0.25 * eyes.side;
      const eyePitch = look.eyePitch + (pointerPitch - look.eyePitch) * follow - away * 0.08;
      const headYaw = look.headYaw + (pointerYaw * 0.45 - look.headYaw) * follow;
      const headPitch = look.headPitch + (pointerPitch * 0.4 - look.headPitch) * follow;
      const pose: HaruPose = {
        eyeYaw: eyeYaw + viewer.yaw,
        eyePitch: eyePitch + viewer.pitch,
        headYaw: headYaw + viewer.yaw * 0.4,
        headPitch: headPitch + viewer.pitch * 0.4,
        chin: smooth("chin", profile.chin + body.chin + head.chin + 0.06 * lf.think, 3, dt) - recoil * 0.04,
        tilt: smooth("tilt", profile.headTilt + body.tilt, 3, dt) + music.tilt + smooth("carried", carried, 8, dt),
        turn: smooth("turn", (body.turn + head.turn) * eyes.side, 2.5, dt) + away * 0.5 * eyes.side,
        lean: smooth("lean", body.lean, 3, dt) - recoil * RECOIL_LEAN,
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
      const values = applyLife(withPersona(haruValues(face, pose, restMouth, blush), persona, weights), lf, life.caps);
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
      // Where she's drawn: her place, plus a drag and a step back.
      const scale = 1 - RECOIL_SCALE * recoil;
      drawn.set(mvp);
      drawn[0] = mvp[0]! * scale;
      drawn[5] = mvp[5]! * scale;
      drawn[12] = mvp[12]! * scale + offX.x;
      drawn[13] = mvp[13]! * scale + offY.x;
      drawnReady = true;
      // Parameters her physics writes (arms, a body that follows the head) get the life layer on top, after physics.
      const post = rigPost(rig);
      const devPost = picker ? (window as unknown as { __live2dPost?: Record<string, number> }).__live2dPost : undefined;
      haru.draw(
        dt,
        drawn,
        canvas.width,
        canvas.height,
        devPost ? { ids: Object.keys(devPost), values: Float32Array.from(Object.values(devPost)) } : post && fillPost(post, values),
      );

      if (picker) {
        // Dev audition: where her face is on screen, for close-up screenshots.
        const b = haru.bounds;
        const headY = b.maxY - (b.maxY - b.minY) * 0.13;
        const cx = (b.minX + b.maxX) / 2;
        const box = canvas.getBoundingClientRect();
        const sx = drawn[0]!;
        const sy = drawn[5]!;
        const px = sx * cx + drawn[12]!;
        const py = sy * headY + drawn[13]!;
        const screenX = (x: number) => box.left + ((sx * x + drawn[12]! + 1) / 2) * box.width;
        const screenY = (y: number) => box.top + ((1 - (sy * y + drawn[13]!)) / 2) * box.height;
        (window as unknown as { __moodStage?: unknown }).__moodStage = {
          renderer: "live2d",
          mood: mood.dominant,
          x: box.left + ((px + 1) / 2) * box.width,
          y: box.top + ((1 - py) / 2) * box.height,
          r: (b.maxY - b.minY) * 0.07 * sy * 0.5 * box.height,
          // Touch zones on screen, and what the touch is doing, for the dev checks.
          zones: haru.face
            ? Object.fromEntries(
                Object.entries(zoneBoxes(haru.face, touchFrameFor(rig))).map(([zone, z]) => [
                  zone,
                  { left: screenX(z.minX), right: screenX(z.maxX), top: screenY(z.maxY), bottom: screenY(z.minY) },
                ]),
              )
            : null,
          life: { think: lf.think, deep: lf.deep, puff: lf.puff, squeeze: lf.squeeze, blush: lf.blush, weights: { ...lf.weights }, arms: { ...lf.arms }, caps: life.caps },
          touch: { press: press.active ? `${press.mode}:${press.zone ?? "off"}` : null, pat: pat.value, patLevel: pat.level(), dragging, offset: [offX.x, offY.x], follow, recoil, away },
        };
      }
    }
    redrawNow = drawFrame;
    frame = requestAnimationFrame(tick);
    const stopCoverWatch = onCoverChange(onCover);

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      stopCoverWatch();
      observer.disconnect();
      stageEl.removeEventListener("pointermove", onPointerMove);
      stageEl.removeEventListener("pointerenter", onPointerEnter);
      stageEl.removeEventListener("pointerleave", onPointerLeave);
      mount.removeEventListener("pointerdown", onPointerDown);
      mount.removeEventListener("pointerup", onPointerUp);
      mount.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("blur", onAway);
      document.removeEventListener("visibilitychange", onAway);
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearTimeout(releaseTimer);
      window.clearTimeout(slowTimer);
      window.clearTimeout(retryTimer);
      window.clearTimeout(emptyTimer);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      haru?.release();
      haru = null;
      releaseShaders();
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      if (canvas.parentElement === mount) mount.removeChild(canvas);
    };
  }, [picker, attempt, releaseHiddenMs]);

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
