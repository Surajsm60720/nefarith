import { Suspense, useEffect, useRef, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { agentById, isCastAgentId, loadCastManifest, type CastAgent, type CastManifest } from "./cast.ts";
import { figureFor, useLive2DCast } from "./live2d/renderMode.ts";
import { isMood } from "./moods.ts";
import { glowFor } from "./presenceMark.ts";
import type { StageStatus, VoiceFrame } from "./Stage.tsx";
import { StageBoundary } from "./StageBoundary.tsx";
import { lazyPanel } from "./lazyPanel.tsx";
import { capFrameRate, decodePcm16, MouthFeed } from "./stageFeed.ts";
import { setStageMood } from "./stageMood.ts";
import { StageSigil } from "./StageSigil.tsx";
import type { StageTouch } from "./stageTouch.ts";
import type { StreamPlayer } from "./streamPlayer.ts";
import {
  fetchTouchLine,
  playTouchClip,
  fetchTouchClip,
  playTouchMedia,
  readingMs,
  reportTouchResult,
  TOUCH_WAIT_MAX_MS,
  type TouchMediaHandle,
  type TouchResultReport,
} from "./touchVoice.ts";
import "./stage.css";

/**
 * The stage on its own, for the iPhone app's web view (`/stage.html`): her
 * Live2D figure in her light, nothing else. No chat and no API calls but the
 * cast, the model files, and her lines when she's touched. The app drives it
 * through `window.nefStage` and plays her voice itself, feeding the page what
 * it plays for lip sync.
 *
 * Touching her (stageTouch.ts) is the one thing the page does on its own: her
 * face reacts here, her line comes from the hub, and the page tells the app
 * the words as a `touchLine` status, so the app shows them where her lines go.
 * The app plays the line's clip itself (`touchClip`, when it says so with
 * `window.nefNative.touchAudio`), through its own player: no gesture unlock,
 * the silent switch doesn't mute it, and her mouth follows it like a reply.
 * An older app leaves it to the page (sound unlocked inside the tap).
 */

// Its import can be tried again (Retry on the stage's note); React keeps a failed lazy() failed for good.
const Live2DStage = lazyPanel(async () => (await import("./Live2DStage.tsx")).Live2DStage);

type Activity = "idle" | "listening" | "thinking" | "speaking";

type StageInput = {
  agentId?: string;
  /** The sentence emotion (bright, quiet, concerned, default): her face when no mood is set. */
  emotion?: string;
  activity?: Activity;
  /** The hub's mood for this turn; `seq` changes when a new one arrives. */
  mood?: { agentId?: string; mood: string; intensity?: number; seq: number } | null;
};

type NativeBridge = { postMessage(message: unknown): void };

declare global {
  interface Window {
    nefStage?: {
      set(input: StageInput): void;
      feed(pcm16Base64: string): void;
      clear(): void;
      /** The app finished (or never started) the touch clip it was asked for. */
      touchDone?(id: number, played: boolean): void;
    };
    /** Set by the app before the page loads. */
    nefNative?: { touchAudio?: number; touchTest?: number };
    /** Simulator check: `count` touches through the page's own touch path. */
    nefTouchTest?: (count: number, gapMs?: number, start?: number) => Promise<void>;
  }
}

const params = new URLSearchParams(location.search);
const fps = Number(params.get("fps"));
if (fps > 0 && fps < 60) capFrameRate(window, fps);
// The iPhone draws its own see-through controls over her, so the page adds no fade or dark edge.
if (params.get("edge") === "none") document.documentElement.dataset.edge = "none";

function post(message: Record<string, unknown>) {
  try {
    const handlers = (window.webkit?.messageHandlers ?? {}) as { nefStage?: NativeBridge };
    handlers.nefStage?.postMessage(message);
  } catch {
    // Not in the app (a browser preview): nobody to tell.
  }
}

const feed = new MouthFeed();
const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

/** Her voice for a touch line while it plays here: lip sync from what's sounding. */
let touchFrame: VoiceFrame | null = null;

/** Read by the stage's own loop once per frame, so the mouth is computed only when it's drawn. */
const voice = {
  get current(): VoiceFrame {
    if (reduced.matches) return { amp: 0 };
    return touchFrame ?? feed.frame(performance.now());
  },
};

/** The app plays touch clips (TalkEngine) rather than the page. */
const nativeTouchAudio = Boolean(window.nefNative?.touchAudio);

/** Touch clips the app is playing, by id: resolved when it says it's done. */
const nativeTouches = new Map<number, (played: boolean) => void>();
let nativeTouchSeq = 0;

/**
 * Ask the app to play her line's clip. Resolves true once it has played, false if
 * it never started. If the app never answers, the line still clears in time.
 */
function playTouchNatively(clip: string, agentId: string, line: string): Promise<boolean> {
  const id = ++nativeTouchSeq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(false), NATIVE_TOUCH_GIVE_UP_MS);
    function finish(played: boolean) {
      clearTimeout(timer);
      nativeTouches.delete(id);
      resolve(played);
    }
    nativeTouches.set(id, finish);
    ownTouchLine = true;
    post({ type: "touchClip", id, url: clip, agentId, line });
  });
}

/**
 * The app is saying (or about to say) a touch line this page asked for. Its `speaking` is that line,
 * not a reply, until the app says it's doing something else: `touchDone` comes back before the app's
 * phase does, so a touch queued behind the line mustn't take that `speaking` for a reply.
 */
let ownTouchLine = false;

/**
 * She's answering: thinking about a reply or saying one. A touch line then gives way (her face still
 * reacts). Listening isn't answering: in a conversation she says it, and the app's mic waits.
 */
function answering(activity: Activity): boolean {
  return activity === "thinking" || (activity === "speaking" && !ownTouchLine);
}

/** What became of a touch line, to the hub: through the app when there is one (this page can only GET there). */
function report(result: TouchResultReport) {
  if (window.webkit?.messageHandlers && nativeTouchAudio) post({ type: "touchResult", ...result });
  else reportTouchResult(result);
}

/** Rendering (30 s at most in the app), a line before it, plus the longest line. */
const NATIVE_TOUCH_GIVE_UP_MS = 60_000;

let audio: AudioContext | null = null;
/** Inside a tap: start (or resume) the page's sound, which WebKit allows only from a gesture. */
function unlockAudio() {
  try {
    const Ctx = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    if (!audio || audio.state === "closed") audio = new Ctx();
    if (audio.state === "suspended") void audio.resume().catch(() => undefined);
  } catch {
    // No sound here: her line still shows.
  }
}

function StagePage() {
  const [cast, setCast] = useState<CastManifest | null>(null);
  const [input, setInput] = useState<Required<Pick<StageInput, "agentId" | "emotion" | "activity">>>({
    agentId: params.get("agent") ?? "nef",
    emotion: "default",
    activity: "idle",
  });
  const moodSeq = useRef<number | null>(null);
  const available = useLive2DCast();
  /** Her touch line is playing: she's speaking on this page, whatever the app last said. */
  const [touchSpeaking, setTouchSpeaking] = useState(false);
  const touchBusy = useRef(false);
  const touchPlayer = useRef<StreamPlayer | null>(null);
  /** A touch line playing through an audio element (the fallback), if one is. */
  const touchMedia = useRef<TouchMediaHandle | null>(null);
  /** The app started something of its own while her touch line played here: it gave way. */
  const touchStopped = useRef(false);
  const activityRef = useRef(input.activity);
  activityRef.current = input.activity;

  useEffect(() => {
    let live = true;
    void loadCastManifest().then((manifest) => live && setCast(manifest));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    window.nefStage = {
      set(next) {
        if (next.mood && next.mood.seq !== moodSeq.current) {
          moodSeq.current = next.mood.seq;
          if (isMood(next.mood.mood)) {
            setStageMood({ agentId: next.mood.agentId ?? next.agentId, mood: next.mood.mood, intensity: next.mood.intensity });
          }
        }
        if (next.activity) {
          activityRef.current = next.activity;
          // The app moved on from the touch line it was saying: its next `speaking` is a reply.
          if (next.activity !== "speaking") ownTouchLine = false;
        }
        setInput((current) => ({
          agentId: next.agentId && isCastAgentId(next.agentId) ? next.agentId : current.agentId,
          emotion: next.emotion ?? current.emotion,
          activity: next.activity ?? current.activity,
        }));
        if (next.activity && next.activity !== "speaking") feed.clear();
        // The app started a reply of its own: her touch line gives way.
        if (next.activity && answering(next.activity) && (touchPlayer.current || touchMedia.current)) {
          touchStopped.current = true;
          touchPlayer.current?.stop();
          touchMedia.current?.stop();
        }
      },
      feed(pcm) {
        feed.push(decodePcm16(pcm), performance.now());
      },
      clear() {
        feed.clear();
      },
      touchDone(id, played) {
        // Never started: the app's `speaking`, if any, isn't this line.
        if (!played) ownTouchLine = false;
        nativeTouches.get(id)?.(played);
      },
    };
    post({ type: "boot" });
    return () => {
      delete window.nefStage;
    };
  }, []);

  const agent: CastAgent | null = cast && isCastAgentId(input.agentId) ? agentById(cast, input.agentId) : null;
  const figure = figureFor(agent?.id, available);
  const activity = touchSpeaking ? "speaking" : input.activity === "listening" ? "idle" : input.activity;
  const style = agent
    ? ({ "--accent": agent.accent, "--glow": glowFor(agent.id, agent.accent) } as CSSProperties)
    : undefined;

  function onStatus(status: StageStatus, detail: string) {
    post({ type: "status", status, detail });
  }

  /** A touch that came while her last line was still on its way: said right after it (the newest one). */
  const touchWaiting = useRef<{ touch: StageTouch; at: number } | null>(null);

  /**
   * She was touched and has a line for it: words to the app, voice played by the app (or here, in a
   * browser). Said whenever she isn't answering: idle, or listening in a conversation (the app holds
   * its mic while she says it). A reply in progress wins: the touch gets only her face.
   */
  async function onTouch(touch: StageTouch, at = performance.now()) {
    const ms = () => performance.now() - at;
    if (touchBusy.current) {
      // Her last line is still coming or playing: this one follows it.
      if (touchWaiting.current) report({ outcome: "skipped", reason: "a newer touch came", ms: performance.now() - touchWaiting.current.at });
      touchWaiting.current = { touch, at };
      return;
    }
    if (answering(activityRef.current)) return report({ outcome: "skipped", reason: "she's answering", ms: ms() });
    touchBusy.current = true;
    let shown = false;
    try {
      const said = await fetchTouchLine(touch, "auto");
      if (!said) return report({ outcome: "failed", reason: "no line from the hub", ms: ms() });
      if (answering(activityRef.current)) return report({ clip: said.clip, outcome: "skipped", reason: "she's answering", ms: ms() });
      post({ type: "status", status: "touchLine", detail: JSON.stringify({ agentId: touch.agentId, line: said.line, gloss: said.gloss }) });
      shown = true;
      let spoke = false;
      if (!said.clip) {
        report({ outcome: "failed", reason: "no voice for the line", ms: ms() });
      } else if (nativeTouchAudio) {
        // The app plays it (and says what became of it); its own `speaking` shows on this page as the activity.
        spoke = await playTouchNatively(said.clip, touch.agentId, said.line);
      } else {
        // In a browser (no app): this page plays it, from bytes fetched once.
        const voice = await fetchTouchClip(said.clip);
        let via = "web audio";
        if (!voice) {
          report({ clip: said.clip, outcome: "failed", reason: "the clip didn't come", ms: ms() });
        } else if (answering(activityRef.current)) {
          report({ clip: said.clip, outcome: "skipped", reason: "she's answering", ms: ms() });
        } else {
          setTouchSpeaking(true);
          try {
            if (audio?.state === "running") {
              spoke = await playTouchClip(
                audio,
                voice.url,
                (frame) => {
                  touchFrame = frame.amp > 0 || frame.mouth ? frame : null;
                },
                (player) => {
                  touchPlayer.current = player;
                },
                reduced.matches,
              );
            }
            if (!spoke && !touchStopped.current) {
              // Web Audio wouldn't start: a plain audio element still can (no lip sync).
              via = `audio element, web audio ${audio?.state ?? "not started"}`;
              spoke = await playTouchMedia(voice.url, (handle) => {
                touchMedia.current = handle;
              });
            }
          } finally {
            voice.release();
          }
          if (spoke) report({ clip: said.clip, outcome: "played", reason: via === "web audio" ? undefined : via, ms: ms() });
          else if (touchStopped.current) report({ clip: said.clip, outcome: "skipped", reason: "she's answering", ms: ms() });
          else report({ clip: said.clip, outcome: "failed", reason: `didn't play (${via})`, ms: ms() });
        }
      }
      if (!spoke) await new Promise((resolve) => setTimeout(resolve, readingMs(said.line)));
    } finally {
      if (shown) post({ type: "status", status: "touchLine", detail: "" });
      touchFrame = null;
      touchPlayer.current = null;
      touchMedia.current = null;
      touchStopped.current = false;
      touchBusy.current = false;
      setTouchSpeaking(false);
      const next = touchWaiting.current;
      touchWaiting.current = null;
      if (next) {
        // A touch from a while ago is stale: her face answered it at the time.
        if (performance.now() - next.at < TOUCH_WAIT_MAX_MS) setTimeout(() => void onTouchRef.current(next.touch, next.at), 0);
        else report({ outcome: "skipped", reason: "waited too long", ms: performance.now() - next.at });
      }
    }
  }
  const onTouchRef = useRef(onTouch);
  onTouchRef.current = onTouch;

  useEffect(() => {
    // Simulator check (`-NefTouchTest <n>`, apps/ios StageWebHost, which sets `nefNative.touchTest`): touches
    // of every kind on each companion, through the same path as a finger on her. Not there otherwise.
    if (!window.nefNative?.touchTest && !import.meta.env.DEV) return;
    window.nefTouchTest = async (count: number, gapMs = 1200, start = 0) => {
      const agents = ["nef", "amethyst", "sonora", "yuri", "capella"];
      const kinds = ["face", "arm", "chest", "belly", "drag", "pat"] as const;
      for (let i = start; i < start + count; i += 1) {
        const kind = kinds[i % kinds.length]!;
        const touched = onTouchRef.current({ agentId: agents[Math.floor(i / kinds.length) % agents.length]!, kind, level: 1 + (i % 2) });
        // A gap under a second is rapid fire: the next touch lands while this line is still going.
        if (gapMs >= 1000) await touched;
        await new Promise((resolve) => setTimeout(resolve, gapMs));
      }
    };
    return () => {
      delete window.nefTouchTest;
    };
  }, []);

  useEffect(() => {
    if (agent && figure === "missing") post({ type: "status", status: "missing", detail: "No 2D model" });
  }, [agent, figure]);

  return (
    <main className="stage" data-state={activity} data-emotion={input.emotion} style={style} aria-label="Stage">
      <div className="spotlight" aria-hidden="true" />
      <div className="figure">
        <StageBoundary resetKey={agent?.id} onRetry={Live2DStage.reload}>
          {agent && figure === "2d" ? (
            <Suspense fallback={<StageSigil agent={agent} />}>
              <Live2DStage
                agent={agent}
                emotion={input.emotion}
                voice={voice}
                activity={activity}
                onStatus={onStatus}
                onTouch={(touch) => void onTouch(touch)}
                onGesture={nativeTouchAudio ? undefined : unlockAudio}
              />
            </Suspense>
          ) : agent && figure === "missing" ? (
            <StageSigil agent={agent} note="missing" />
          ) : null}
        </StageBoundary>
      </div>
    </main>
  );
}

/**
 * `?portrait=1&agent=<id>`: no stage, just her face as a still for the iPhone's lists
 * (stagePortrait.ts), posted to the app as `portrait`. Shown on the page too, for a browser check.
 */
async function portraitOnly(agentId: string) {
  try {
    const { makePortrait } = await import("./stagePortrait.ts");
    const size = Math.max(64, Math.min(512, Number(params.get("size")) || 192));
    const face = await makePortrait(agentId, size);
    post({ type: "portrait", ...face });
    const img = document.createElement("img");
    img.src = face.png;
    img.alt = agentId;
    img.dataset.portrait = agentId;
    img.style.cssText = "position:fixed;left:0;top:0;width:" + size + "px;height:" + size + "px";
    document.body.appendChild(img);
  } catch (error) {
    post({ type: "portraitFailed", agentId, detail: error instanceof Error ? error.message : String(error) });
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");
const portraitAgent = params.get("portrait") ? params.get("agent") : null;
if (portraitAgent) void portraitOnly(portraitAgent);
else createRoot(root).render(<StagePage />);
