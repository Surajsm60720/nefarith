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
import "./stage.css";

/**
 * The stage on its own, for the iPhone app's web view (`/stage.html`): her
 * Live2D figure in her light, nothing else. No chat, no audio, no API calls
 * but the cast and the model files. The app drives it through `window.nefStage`
 * and plays her voice itself, feeding the page what it plays for lip sync.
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

/** Read by the stage's own loop once per frame, so the mouth is computed only when it's drawn. */
const voice = {
  get current(): VoiceFrame {
    if (reduced.matches) return { amp: 0 };
    return feed.frame(performance.now());
  },
};

function StagePage() {
  const [cast, setCast] = useState<CastManifest | null>(null);
  const [input, setInput] = useState<Required<Pick<StageInput, "agentId" | "emotion" | "activity">>>({
    agentId: params.get("agent") ?? "nef",
    emotion: "default",
    activity: "idle",
  });
  const moodSeq = useRef<number | null>(null);
  const available = useLive2DCast();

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
  const activity = input.activity === "listening" ? "idle" : input.activity;
  const style = agent
    ? ({ "--accent": agent.accent, "--glow": glowFor(agent.id, agent.accent) } as CSSProperties)
    : undefined;

  function onStatus(status: StageStatus, detail: string) {
    post({ type: "status", status, detail });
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
              <Live2DStage agent={agent} emotion={input.emotion} voice={voice} activity={activity} onStatus={onStatus} />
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
