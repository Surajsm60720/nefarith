import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { agentById, isCastAgentId, loadCastManifest, type CastAgent, type CastManifest } from "./cast.ts";
import { figureFor, useLive2DCast } from "./live2d/renderMode.ts";
import { isMood } from "./moods.ts";
import { glowFor } from "./presenceMark.ts";
import type { StageStatus, VoiceFrame } from "./Stage.tsx";
import { StageBoundary } from "./StageBoundary.tsx";
import { capFrameRate, decodePcm16, MouthFeed } from "./stageFeed.ts";
import { setStageMood } from "./stageMood.ts";
import { StageSigil } from "./StageSigil.tsx";
import type { StageTouch } from "./stageTouch.ts";
import type { StreamPlayer } from "./streamPlayer.ts";
import { fetchTouchLine, playTouchClip, readingMs } from "./touchVoice.ts";
import "./stage.css";

/**
 * The stage on its own, for the iPhone app's web view (`/stage.html`): her
 * Live2D figure in her light, nothing else. No chat and no API calls but the
 * cast, the model files, and her lines when she's touched. The app drives it
 * through `window.nefStage` and plays her voice itself, feeding the page what
 * it plays for lip sync.
 *
 * Touching her (stageTouch.ts) is the one thing the page does on its own: her
 * face reacts here, her line comes from the hub, and the page plays that
 * line's clip itself (sound unlocked inside the tap) and tells the app the
 * words as a `touchLine` status, so the app shows them where her lines go.
 */

const Live2DStage = lazy(async () => {
  const mod = await import("./Live2DStage.tsx");
  return { default: mod.Live2DStage };
});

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
    nefStage?: { set(input: StageInput): void; feed(pcm16Base64: string): void; clear(): void };
  }
}

const params = new URLSearchParams(location.search);
const fps = Number(params.get("fps"));
if (fps > 0 && fps < 60) capFrameRate(window, fps);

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
        setInput((current) => ({
          agentId: next.agentId && isCastAgentId(next.agentId) ? next.agentId : current.agentId,
          emotion: next.emotion ?? current.emotion,
          activity: next.activity ?? current.activity,
        }));
        if (next.activity && next.activity !== "speaking") feed.clear();
        // The app started something of its own (listening, a reply): her touch line gives way.
        if (next.activity && next.activity !== "idle") touchPlayer.current?.stop();
      },
      feed(pcm) {
        feed.push(decodePcm16(pcm), performance.now());
      },
      clear() {
        feed.clear();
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

  /** She was touched and has a line for it: words to the app, voice played here. */
  async function onTouch(touch: StageTouch) {
    if (touchBusy.current || activityRef.current !== "idle") return;
    touchBusy.current = true;
    let shown = false;
    try {
      const said = await fetchTouchLine(touch, "auto");
      if (!said || activityRef.current !== "idle") return;
      post({ type: "status", status: "touchLine", detail: JSON.stringify({ agentId: touch.agentId, line: said.line, gloss: said.gloss }) });
      shown = true;
      let spoke = false;
      if (said.clip && audio?.state === "running") {
        setTouchSpeaking(true);
        spoke = await playTouchClip(
          audio,
          said.clip,
          (frame) => {
            touchFrame = frame.amp > 0 || frame.mouth ? frame : null;
          },
          (player) => {
            touchPlayer.current = player;
          },
          reduced.matches,
        );
      }
      if (!spoke) await new Promise((resolve) => setTimeout(resolve, readingMs(said.line)));
    } finally {
      if (shown) post({ type: "status", status: "touchLine", detail: "" });
      touchFrame = null;
      touchPlayer.current = null;
      touchBusy.current = false;
      setTouchSpeaking(false);
    }
  }

  useEffect(() => {
    if (agent && figure === "missing") post({ type: "status", status: "missing", detail: "No 2D model" });
  }, [agent, figure]);

  return (
    <main className="stage" data-state={activity} data-emotion={input.emotion} style={style} aria-label="Stage">
      <div className="spotlight" aria-hidden="true" />
      <div className="figure">
        <StageBoundary resetKey={agent?.id}>
          {agent && figure === "2d" ? (
            <Suspense fallback={<StageSigil agent={agent} />}>
              <Live2DStage
                agent={agent}
                emotion={input.emotion}
                voice={voice}
                activity={activity}
                onStatus={onStatus}
                onTouch={(touch) => void onTouch(touch)}
                onGesture={unlockAudio}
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

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");
createRoot(root).render(<StagePage />);
