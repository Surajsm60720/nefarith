import type { CastAgent } from "./cast.ts";
import { NUDGES_SHOWN, nudgeBody, nudgeLateNote, type Nudge } from "./reminders.ts";

type Props = {
  nudges: Nudge[];
  nameFor: (agentId: string) => string;
  agentFor: (id: string | null | undefined) => CastAgent | null;
  onDone: (nudge: Nudge) => void;
  onSnooze: (nudge: Nudge) => void;
  onDismiss: (nudge: Nudge) => void;
  /** Read out once per arrival. */
  announcement: string;
};

/**
 * Reminders that just went off, small, on the stage: her line (or what it
 * was and when it was due, if it went off late) with Done, Snooze 10 min
 * and Dismiss. They
 * stay until handled; the oldest few show, the rest wait behind them.
 */
export function ReminderNudges({ nudges, nameFor, agentFor, onDone, onSnooze, onDismiss, announcement }: Props) {
  const shown = nudges.slice(0, NUDGES_SHOWN);
  const more = nudges.length - shown.length;
  return (
    <div className="nudges">
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
      {shown.length ? (
        <ul className="nudge-list" aria-label="Reminders that went off">
          {shown.map((nudge) => {
            const accent = agentFor(nudge.agentId)?.accent ?? "#0a5c5c";
            const busy = nudge.busy || undefined;
            return (
              <li
                key={nudge.id}
                className={`nudge${nudge.late ? " late" : ""}`}
                style={{ ["--nudge-accent" as string]: `color-mix(in oklab, ${accent} 45%, white)` }}
                aria-busy={busy}
              >
                <p className="nudge-head">
                  <span className="nudge-mark" aria-hidden="true" />
                  {nameFor(nudge.agentId)}
                </p>
                <p className="nudge-line">{nudgeBody(nudge)}</p>
                {nudge.late ? <p className="nudge-note">{nudgeLateNote(nudge)}</p> : null}
                {nudge.error ? (
                  <p className="nudge-error" role="alert">
                    {nudge.error}
                  </p>
                ) : null}
                <div className="nudge-actions">
                  <button type="button" className="nudge-action primary" aria-disabled={busy} onClick={() => onDone(nudge)}>
                    Done
                  </button>
                  <button type="button" className="nudge-action" aria-disabled={busy} onClick={() => onSnooze(nudge)}>
                    Snooze 10 min
                  </button>
                  <button
                    type="button"
                    className="nudge-action quiet"
                    aria-label={`Dismiss: ${nudge.text}`}
                    onClick={() => onDismiss(nudge)}
                  >
                    Dismiss
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      {more > 0 ? <p className="nudge-more">{more} more waiting</p> : null}
    </div>
  );
}
