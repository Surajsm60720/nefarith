import { lazy, Suspense, type ReactNode } from "react";
import type { CastAgent } from "./cast.ts";
import { hasLive2D, rendererFor, useStageRenderer } from "./live2d/renderMode.ts";
import { StageBoundary } from "./StageBoundary.tsx";
import { isMostlyJapanese } from "./text.ts";
import type { Visemes } from "./visemes.ts";
import type { StageStatus } from "./VrmStage.tsx";

const VrmStage = lazy(async () => {
  const mod = await import("./VrmStage.tsx");
  return { default: mod.VrmStage };
});

// Live2D (Nef only, for comparing against the VRM): loaded only when picked.
const Live2DStage = lazy(async () => {
  const mod = await import("./Live2DStage.tsx");
  return { default: mod.Live2DStage };
});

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
  presence: PresenceState;
  /** The line shown in the dialogue box. */
  caption: string;
  /** Announce the line to screen readers (spoken lines only, not streaming text). */
  announce: boolean;
  onSelect: (id: CastAgent["id"]) => void;
  onStageStatus: (status: StageStatus, detail: string) => void;
  /** English under the dialogue line when it's Japanese. */
  gloss?: string;
  /** What the owner just said, shown above her line while she answers. */
  heard?: { text: string; gloss?: string; spoken: boolean } | null;
  /** Memory notes from this turn, above the dialogue box. */
  notes?: ReactNode;
};


/** Accent colours are dark; on the night stage they need a lifted tint to glow. */
function glow(accent: string, amount: number) {
  return `color-mix(in oklab, ${accent} ${amount}%, white)`;
}

export function Stage({
  agent,
  cast,
  activeId,
  speakingId,
  presence,
  caption,
  announce,
  onSelect,
  onStageStatus,
  gloss,
  heard,
  notes,
}: Props) {
  const state = presence.state === "sample" ? "idle" : presence.state;
  const renderers = useStageRenderer();
  const renderer = rendererFor(agent?.id, renderers.chosen, renderers.available === true);
  const FigureStage = renderer === "2d" ? Live2DStage : VrmStage;
  return (
    <section
      className="stage"
      data-state={state}
      data-emotion={presence.emotion}
      style={{ ["--amp" as string]: presence.amp.toFixed(3) }}
      aria-label="Stage"
    >
      <div className="spotlight" aria-hidden="true" />
      <div className="figure">
        <StageBoundary resetKey={agent?.id}>
        {agent ? (
          <Suspense fallback={null}>
            <FigureStage
              key={renderer}
              agent={agent}
              emotion={presence.emotion}
              amp={presence.amp}
              mouth={presence.mouth}
              activity={presence.state}
              onStatus={onStageStatus}
            />
          </Suspense>
        ) : null}
        </StageBoundary>
      </div>

      {agent && hasLive2D(agent.id) && renderers.available ? (
        <div className="renderer-switch" role="group" aria-label={`Show ${agent.shortName} as`}>
          {(["3d", "2d"] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={renderer === option}
              title={option === "3d" ? "3D model (VRM)" : "2D model (Live2D)"}
              onClick={() => renderers.choose(option)}
            >
              {option.toUpperCase()}
            </button>
          ))}
        </div>
      ) : null}

      <div className="stage-front">
        {notes}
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
        <div className="dialogue" aria-live={announce ? "polite" : "off"}>
          <p className="nameplate">{agent?.shortName ?? "Nef"}</p>
          <p
            className={`dialogue-line${state === "thinking" && !caption ? " waiting" : ""}`}
            lang={isMostlyJapanese(caption) ? "ja" : undefined}
          >
            {caption || (state === "thinking" ? "…" : presence.line)}
          </p>
          {gloss && caption ? (
            <p className="dialogue-gloss" lang="en">
              <span className="sr-only">In English: </span>
              {gloss}
            </p>
          ) : null}
        </div>
      </div>

      <nav className="cast" aria-label="Companions">
        {cast.map((member) => {
          const active = member.id === activeId;
          const speaking = member.id === speakingId;
          return (
            <button
              key={member.id}
              type="button"
              className="token"
              aria-pressed={active}
              aria-label={`${member.displayName}${active ? ", on stage" : ""}`}
              data-speaking={speaking || undefined}
              style={{ ["--token" as string]: member.accent, ["--token-glow" as string]: glow(member.accent, 55) }}
              onClick={() => onSelect(member.id)}
            >
              <span className="token-sigil" aria-hidden="true">
                {member.displayName.charAt(0)}
              </span>
              <span className="token-name">{member.shortName}</span>
            </button>
          );
        })}
      </nav>
    </section>
  );
}
