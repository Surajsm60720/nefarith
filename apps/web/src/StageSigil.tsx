import type { CastAgent } from "./cast.ts";

export type SigilNote = "loading" | "missing" | "error";

/**
 * A companion without a figure on stage: her initial in two rings, lit by her
 * voice. Shown while her 2D model loads, when it isn't built, or when it
 * failed, with a short note for the owner in the last two cases.
 */
export function StageSigil({ agent, note }: { agent: CastAgent; note?: SigilNote }) {
  return (
    <div className="sigil">
      <span className="sigil-ring outer" aria-hidden="true" />
      <span className="sigil-ring inner" aria-hidden="true" />
      <span className="sigil-letter" aria-hidden="true">
        {agent.displayName.charAt(0)}
      </span>
      {note === "loading" ? <p className="sigil-note">{agent.displayName} is getting ready…</p> : null}
      {note === "missing" ? (
        <p className="sigil-note" role="status">
          Her 2D model isn't built yet. Run <code>npm run live2d:rigs</code>.
        </p>
      ) : null}
      {note === "error" ? (
        <p className="sigil-note" role="status">
          Her 2D model didn't load.
        </p>
      ) : null}
    </div>
  );
}
