import { Suspense, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Face } from "./faces.tsx";
import type { StageHover } from "./Live2DStage.tsx";
import { hintHover, hintPatted, readHint } from "./touchHint.ts";
import type { CastAgent } from "./cast.ts";
import { figureFor, useLive2DCast } from "./live2d/renderMode.ts";
import { PresenceMark } from "./PresenceMark.tsx";
import { glowFor, type PresencePhase } from "./presenceMark.ts";
import { StageBoundary } from "./StageBoundary.tsx";
import { lazyPanel } from "./lazyPanel.tsx";
import { postNative } from "./nativeBridge.ts";
import { GROOVE_BEAT_HZ } from "./motion.ts";
import { hiddenNote, useStageModel } from "./stageModel.ts";
import { StageSigil } from "./StageSigil.tsx";
import { dialogueView } from "./stageSteps.ts";
import type { StageTouch } from "./stageTouch.ts";
import { isMostlyJapanese } from "./text.ts";
import type { Visemes } from "./visemes.ts";

/** Where the touch hint sits (stage px) while it shows: just right of where the pointer came onto her. */
type HintAt = { x: number; y: number };

/**
 * The touch hint: on the first 3 times the pointer comes onto her, or until the first pat, then
 * never again on this device (touchHint.ts). No light on her, no outline: only the hint and the
 * pointer becoming a hand.
 */
function useTouchHint(stage: RefObject<HTMLElement | null>) {
  const [at, setAt] = useState<HintAt | null>(null);
  const state = useRef(readHint());
  /** The pointer is on her now: moving from one part of her to another, or a press, is the same visit. */
  const visiting = useRef(false);
  const onHover = (hover: StageHover) => {
    if (hover.kind === "pat") {
      state.current = hintPatted(state.current);
      setAt(null);
      return;
    }
    if (hover.kind === "off" || hover.kind === "press") {
      if (hover.kind === "off") visiting.current = false;
      setAt(null);
      return;
    }
    if (visiting.current) return;
    visiting.current = true;
    const step = hintHover(state.current);
    state.current = step.state;
    const box = stage.current?.getBoundingClientRect();
    if (step.show && box) setAt({ x: hover.x - box.left, y: hover.y - box.top });
  };
  return { at, onHover };
}

/** Out of sight this long (the window closed or hidden, or another app's window over it), her model is freed until the stage is seen again. */
const RELEASE_HIDDEN_MS = 2 * 60_000;

// Each companion's 2D model; the Live2D runtime loads with this chunk.
// Its import can be tried again (Retry on the stage's note); React keeps a failed lazy() failed for good.
const Live2DStage = lazyPanel(async () => (await import("./Live2DStage.tsx")).Live2DStage);

/** What changes every frame while she speaks: read by the stage's own loop, never through a re-render. */
export type VoiceFrame = { amp: number; mouth?: { open: number; shape: Visemes } };

/** Where her figure is: nothing yet, on its way, drawn, not built, or failed. */
export type StageStatus = "empty" | "loading" | "ready" | "missing" | "error";

export type PresenceState = {
  state: "idle" | "thinking" | "speaking" | "sample";
  emotion: string;
  line: string;
  amp: number;
  /** How open the mouth is and which vowel shape, for lip sync while speaking. */
  mouth?: { open: number; shape: Visemes };
};

type Props = {
  /** Who the light is on: the speaker, or whoever holds the stage. */
  agent: CastAgent | null;
  cast: CastAgent[];
  activeId: string;
  speakingId: string | null;
  /** A roundtable: everyone is at the table; `waiting` are still to speak this round, in order. */
  table?: { waiting: readonly string[] } | null;
  presence: PresenceState;
  /** The live voice level and mouth (the page writes it each frame, and the stage's --amp with it). */
  voice: RefObject<VoiceFrame>;
  /** The stage element, so the page can set --amp without re-rendering. */
  stageRef?: RefObject<HTMLElement | null>;
  /** What she's doing, as the presence mark shows it (listening, thinking, speaking, resting). */
  phase: PresencePhase;
  /** The live mic level (0..1), so her mark rises with your voice while she listens. */
  level?: () => number;
  /** The line shown in the dialogue box. */
  caption: string;
  /** Her connector step while it runs ("Checking your calendar…"): shown in place of her line until her next words. */
  working?: string | null;
  /** Announce the line to screen readers (spoken lines only, not streaming text). */
  announce: boolean;
  onSelect: (id: CastAgent["id"]) => void;
  onStageStatus: (status: StageStatus, detail: string) => void;
  /** English under the dialogue line when it's Japanese. */
  gloss?: string;
  /** She's looking at the owner's screen, or at them through the camera, for this turn. */
  looking?: "screen" | "camera" | null;
  /** Camera mode is on (apps/hub/camera-mode.ts): "Camera on" with Turn off, on every surface. */
  cameraOn?: boolean;
  /** "Camera on" in the Mac app; "Mac camera on" anywhere else, since it's the Mac's camera, not this device's. */
  cameraLabel?: string;
  onCameraOff?: () => void;
  /** What the owner just said, shown above her line while she answers. */
  heard?: { text: string; gloss?: string; spoken: boolean } | null;
  /** Memory notes from this turn, above the dialogue box. */
  notes?: ReactNode;
  /** Small actions under her line (Done and Snooze for a reminder she just said). */
  lineActions?: ReactNode;
  /** She was touched on stage and has something to say about it (Live2DStage `onTouch`). */
  onTouch?: (touch: StageTouch) => void;
  /** Inside a press on her, so sound can be unlocked there. */
  onGesture?: () => void;
};


/** The window is in front and the page can be seen: music moves the stage only then. */
function useInFront(): boolean {
  const read = () => typeof document !== "undefined" && !document.hidden && document.hasFocus();
  const [front, setFront] = useState(read);
  useEffect(() => {
    const sync = () => setFront(read());
    window.addEventListener("focus", sync);
    window.addEventListener("blur", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.removeEventListener("focus", sync);
      window.removeEventListener("blur", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
  return front;
}

/**
 * With the model off, her mark centres in the free space between the cast strip and the
 * dialogue: the stage's `--top-h` and `--front-h` follow their sizes, only while it's off.
 */
function useFreeSpace(stage: RefObject<HTMLElement | null>, front: RefObject<HTMLElement | null>, on: boolean) {
  useEffect(() => {
    const el = stage.current;
    const below = front.current;
    if (!on || !el || !below) return;
    const cast = el.querySelector<HTMLElement>(".cast");
    const sync = () => {
      const box = el.getBoundingClientRect();
      el.style.setProperty("--front-h", `${Math.max(0, box.bottom - below.getBoundingClientRect().top)}px`);
      el.style.setProperty("--top-h", `${cast ? Math.max(0, cast.getBoundingClientRect().bottom - box.top) : 0}px`);
    };
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    observer.observe(below);
    if (cast) observer.observe(cast);
    sync();
    return () => {
      observer.disconnect();
      el.style.removeProperty("--front-h");
      el.style.removeProperty("--top-h");
    };
  }, [stage, front, on]);
}

/**
 * Her canvas reaches up under the top bar and down under the dock, to the window's edges: both are
 * see-through, so a stage cut at their edges cut her fingers off at a line that isn't there. The
 * stage's `--bleed-top` and `--bleed-bottom` say how far; Live2DStage still frames her in the stage
 * box, and the top bar and the dock sit above her.
 */
function useBleed(stage: RefObject<HTMLElement | null>, on: boolean) {
  useEffect(() => {
    const el = stage.current;
    const house = el?.closest<HTMLElement>(".house");
    if (!on || !el || !house) return;
    const sync = () => {
      const box = el.getBoundingClientRect();
      const outer = house.getBoundingClientRect();
      el.style.setProperty("--bleed-top", `${Math.max(0, Math.round(box.top - outer.top))}px`);
      el.style.setProperty("--bleed-bottom", `${Math.max(0, Math.round(outer.bottom - box.bottom))}px`);
    };
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    observer.observe(house);
    sync();
    return () => {
      observer.disconnect();
      el.style.removeProperty("--bleed-top");
      el.style.removeProperty("--bleed-bottom");
    };
  }, [stage, on]);
}

export function Stage({
  agent,
  cast,
  activeId,
  speakingId,
  table,
  presence,
  voice,
  stageRef,
  phase,
  level,
  caption,
  working,
  announce,
  onSelect,
  onStageStatus,
  gloss,
  heard,
  looking,
  cameraOn,
  cameraLabel = "Camera on",
  onCameraOff,
  notes,
  lineActions,
  onTouch,
  onGesture,
}: Props) {
  const state = presence.state === "sample" ? "idle" : presence.state;
  // Her step only while a connector runs; a plain turn waits quietly, then her words (stageSteps.ts).
  const line = dialogueView({ words: caption, step: working ?? null, thinking: state === "thinking", rest: presence.line });
  // "wait" holds the stage empty for the one availability probe; "missing" shows her sigil and a note.
  const figure = figureFor(agent?.id, useLive2DCast());
  // Mac app only: her model can be off (Settings) or hidden while the Mac is busy. Then it isn't
  // drawn at all (Live2DStage unmounts and frees its GL context) and her mark stands in.
  const model = useStageModel();
  const modelOff = figure === "2d" && !model.show;
  const note = hiddenNote(model);
  const inFront = useInFront();
  const ownStage = useRef<HTMLElement | null>(null);
  const frontRef = useRef<HTMLDivElement>(null);
  useFreeSpace(ownStage, frontRef, modelOff);
  useBleed(ownStage, figure === "2d" && !modelOff);
  const hint = useTouchHint(ownStage);
  const setStage = (el: HTMLElement | null) => {
    ownStage.current = el;
    if (stageRef) (stageRef as { current: HTMLElement | null }).current = el;
  };

  return (
    <section
      ref={setStage}
      className="stage"
      data-state={state}
      data-emotion={presence.emotion}
      data-phase={phase}
      data-table={table ? "" : undefined}
      data-model={modelOff ? "off" : undefined}
      data-music={(model.music && inFront) || undefined}
      style={{ ["--beat" as string]: `${(1 / GROOVE_BEAT_HZ).toFixed(3)}s` }}
      aria-label={table ? "Stage, everyone at the table" : "Stage"}
    >
      <div className="spotlight" aria-hidden="true" />
      <div className="figure">
        <StageBoundary resetKey={agent?.id} onRetry={Live2DStage.reload}>
          {agent && modelOff ? (
            <StageSigil agent={agent} />
          ) : agent && figure === "2d" ? (
            <Suspense fallback={<StageSigil agent={agent} />}>
              <Live2DStage
                agent={agent}
                emotion={presence.emotion}
                voice={voice}
                activity={presence.state}
                onStatus={onStageStatus}
                onTouch={onTouch}
                onGesture={onGesture}
                onHover={hint.onHover}
                releaseHiddenMs={RELEASE_HIDDEN_MS}
                smooth
              />
            </Suspense>
          ) : agent && figure === "missing" ? (
            <StageSigil agent={agent} note="missing" />
          ) : null}
        </StageBoundary>
      </div>

      {hint.at ? (
        <p className="touch-hint" role="note" style={{ left: hint.at.x, top: hint.at.y }}>
          Click to tap. Hold and move to pat.
        </p>
      ) : null}

      <div className="stage-front" ref={frontRef}>
        {notes}
        {cameraOn ? (
          <div className="camera-cue">
            <svg className="camera-cue-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <rect x="2.5" y="6.5" width="13" height="11" rx="2.6" fill="currentColor" />
              <path d="M15.5 10.6 21 7.4v9.2l-5.5-3.2z" fill="currentColor" />
            </svg>
            <span role="status">{cameraLabel}</span>
            {onCameraOff ? (
              <button type="button" className="camera-cue-off" onClick={onCameraOff} aria-label="Turn the camera off">
                Turn off
              </button>
            ) : null}
          </div>
        ) : null}
        {/* In camera mode every message brings a frame: "Camera on" already says so. */}
        {looking && !(cameraOn && looking === "camera") ? (
          <p className="look-cue" role="status">
            <span className="look-dot" aria-hidden="true" />
            {looking === "screen" ? "Looking at your screen" : "Looking at you through the camera"}
          </p>
        ) : null}
        {modelOff && note ? (
          <p className="model-cue">
            <span role="status">{note}</span>
            <button type="button" className="model-cue-show" aria-label="Show her model anyway" onClick={() => postNative({ type: "stageModel", show: true })}>
              Show
            </button>
          </p>
        ) : null}
        {heard ? (
          <p className="heard">
            <span className="heard-label">{heard.spoken ? "You said" : "You"}</span>
            <span className="heard-text" lang={isMostlyJapanese(heard.text) ? "ja" : undefined}>
              {heard.text}
            </span>
            {heard.gloss ? (
              <span className="heard-gloss" lang="en">
                {heard.gloss}
              </span>
            ) : null}
          </p>
        ) : null}
        <div className="dialogue" data-phase={phase} aria-live={announce ? "polite" : "off"}>
          {agent ? <Face agent={agent} size={38} className="dialogue-face" /> : null}
          <div className="dialogue-words">
          <p className="nameplate sr-only">{agent?.displayName ?? "Nefarith"}</p>
          <p
            className={`dialogue-line${line.mode === "waiting" ? " waiting" : line.mode === "step" ? " waiting working" : ""}`}
            lang={line.mode === "line" && isMostlyJapanese(line.text) ? "ja" : undefined}
          >
            {line.text}
          </p>
          {gloss && caption && line.mode === "line" ? (
            <p className="dialogue-gloss" lang="en">
              <span className="sr-only">In English: </span>
              {gloss}
            </p>
          ) : null}
          </div>
          {agent ? <PresenceMark phase={phase} level={level} tint={glowFor(agent.id, agent.accent)} className="dialogue-mark" /> : null}
        </div>
        {lineActions}
      </div>

      {/* The name chip (StageChrome.tsx) chooses who's here; at the table every seat shows instead. */}
      {table ? (
      <nav className="cast" aria-label="At the table">
        {cast.map((member) => {
          const active = member.id === activeId;
          const speaking = member.id === speakingId;
          const waiting = Boolean(table?.waiting.includes(member.id)) && !speaking;
          const tint = glowFor(member.id, member.accent);
          // Only the one on stage moves; the others rest, so the strip costs nothing while idle.
          const markPhase: PresencePhase = speaking ? "speaking" : active ? phase : "idle";
          return (
            <button
              key={member.id}
              type="button"
              className="token"
              aria-pressed={active}
              aria-label={`${member.displayName}${active ? ", on stage" : ""}${waiting ? ", about to speak" : ""}`}
              data-speaking={speaking || undefined}
              data-waiting={waiting || undefined}
              title={member.shortName === member.displayName ? member.displayName : `${member.displayName}, “${member.shortName}” for short`}
              style={{ ["--token" as string]: member.accent, ["--token-glow" as string]: tint }}
              onClick={() => onSelect(member.id)}
            >
              <span className="token-sigil" aria-hidden="true">
                {/* At the table everyone is present: each seat shows her mark (still unless she's on stage). */}
                {active || speaking || table ? (
                  <PresenceMark phase={markPhase} level={active ? level : undefined} tint={tint} />
                ) : (
                  member.displayName.charAt(0)
                )}
              </span>
              <span className="token-name">{member.displayName}</span>
            </button>
          );
        })}
      </nav>
      ) : null}
    </section>
  );
}
