import { forwardRef, type ReactNode } from "react";
import type { CastAgent } from "./cast.ts";
import { noticeAsk, noticeText, type MemoryNotice } from "./memory.ts";
import { chipLabel, chipText, type ReminderChip } from "./reminders.ts";
import { MicGlyph } from "./TalkControls.tsx";
import { isMostlyJapanese } from "./text.ts";

export type ScriptLine = {
  id: string;
  role: "user" | "assistant";
  content: string;
  agent_id?: string | null;
  /** Spoken lines get a small mic mark. */
  source?: "typed" | "voice";
  sample?: boolean;
};

type Props = {
  lines: ScriptLine[];
  agentFor: (id: string | null | undefined) => CastAgent | null;
  /** Who is thinking right now, if a reply hasn't started yet. */
  thinkingAgent: CastAgent | null;
  onStageName: string;
  replayingId: string | null;
  canReplay: boolean;
  onReplay: (messageId: string) => void;
  /** Memory saved, proposed or done during this chat, shown after the line it came with. */
  notices?: MemoryNotice[];
  nameFor?: (agentId: string) => string;
  onOpenMemory?: () => void;
  /** Read out once: everything the latest turn saved or asked. */
  announcement?: string;
  /** English under Japanese lines, by message id. Display only. */
  glosses?: Record<string, string>;
  onUndo?: (notice: MemoryNotice) => void;
  /** Reminders a reply set or cancelled, shown under it. */
  reminderChips?: ReminderChip[];
  onOpenReminders?: () => void;
};

/** The English under a Japanese line. */
export function Gloss({ text, className = "gloss" }: { text: string | undefined; className?: string }) {
  if (!text) return null;
  return (
    <p className={className} lang="en">
      <span className="sr-only">In English: </span>
      {text}
    </p>
  );
}

/** One quiet line in the script: what was saved, or what is waiting for your OK. */
export function Notice({
  notice,
  all,
  nameFor,
  onOpenMemory,
  onUndo,
}: {
  notice: MemoryNotice;
  all: MemoryNotice[];
  nameFor: (agentId: string) => string;
  onOpenMemory?: () => void;
  /** Put back what a correction replaced. */
  onUndo?: (notice: MemoryNotice) => void;
}) {
  const ask = noticeAsk(notice, all);
  return (
    <li className={`line note note-${notice.kind}`}>
      <p className="note-text">
        <span className="note-mark" aria-hidden="true" />
        <span>
          {noticeText(notice, nameFor)}
          {ask ? (
            <span className="note-ask">
              {" "}
              {ask.before}{" "}
              <button type="button" className="note-open" onClick={onOpenMemory}>
                {ask.link}
              </button>
              .
            </span>
          ) : null}
          {notice.kind === "updated" && !notice.undone && onUndo ? (
            <>
              {" "}
              <button type="button" className="note-open" onClick={() => onUndo(notice)}>
                Undo
              </button>
            </>
          ) : null}
        </span>
      </p>
    </li>
  );
}

/** Under a reply that set or cancelled a reminder: one small chip that opens Reminders. */
export function ReminderChipLine({ chip, onOpen }: { chip: ReminderChip; onOpen?: () => void }) {
  return (
    <li className={`line note note-reminder note-reminder-${chip.kind}`}>
      <button type="button" className="reminder-chip" aria-label={chipLabel(chip)} onClick={onOpen}>
        <BellGlyph />
        <span>{chipText(chip)}</span>
      </button>
    </li>
  );
}

export function BellGlyph() {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" focusable="false" className="bell-glyph">
      <path
        d="M8 2.2a3.6 3.6 0 0 0-3.6 3.6v2.4L3.2 10.6h9.6l-1.2-2.4V5.8A3.6 3.6 0 0 0 8 2.2zM6.6 12.6a1.5 1.5 0 0 0 2.8 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The full conversation, like a visual novel's backlog. */
export const Script = forwardRef<HTMLElement, Props>(function Script(
  {
    lines,
    agentFor,
    thinkingAgent,
    onStageName,
    replayingId,
    canReplay,
    onReplay,
    notices = [],
    nameFor,
    onOpenMemory,
    announcement = "",
    glosses = {},
    onUndo,
    reminderChips = [],
    onOpenReminders,
  },
  ref,
) {
  const named = nameFor ?? ((id: string) => agentFor(id)?.shortName ?? id);
  const anchored = new Set(lines.map((line) => line.id));
  const notesAfter = (id: string | null): ReactNode[] =>
    notices
      .filter((notice) => (id === null ? !notice.afterId || !anchored.has(notice.afterId) : notice.afterId === id))
      .map((notice) => <Notice key={notice.id} notice={notice} all={notices} nameFor={named} onOpenMemory={onOpenMemory} onUndo={onUndo} />)
      .concat(
        reminderChips
          .filter((chip) => (id === null ? !anchored.has(chip.afterId) : chip.afterId === id))
          .map((chip) => <ReminderChipLine key={chip.key} chip={chip} onOpen={onOpenReminders} />),
      );
  return (
    <section className="script" ref={ref} aria-label="Conversation">
      {lines.length === 0 && !thinkingAgent ? (
        <div className="script-empty">
          <p className="script-empty-title">Say hi to {onStageName}.</p>
          <p>
            Everything you and the cast say lands here. Call someone by name to bring her in: “Ellie, can you…”.
          </p>
        </div>
      ) : (
        <ol className="script-lines">
          {lines.map((line) => {
            if (line.role === "user") {
              return [
                <li key={line.id} className={`line you${line.source === "voice" ? " spoken" : ""}`}>
                  <p className="line-text" lang={isMostlyJapanese(line.content) ? "ja" : undefined}>
                    {line.source === "voice" ? (
                      <span className="spoken-mark" title="Said aloud">
                        <MicGlyph />
                        <span className="sr-only">Said aloud: </span>
                      </span>
                    ) : null}
                    {line.content}
                  </p>
                  <Gloss text={glosses[line.id]} />
                </li>,
                ...notesAfter(line.id),
              ];
            }
            const agent = agentFor(line.agent_id);
            const live = line.id === "live";
            return [
              <li
                key={line.id}
                className={`line them${live ? " live" : ""}`}
                style={{ ["--line-accent" as string]: agent?.accent ?? "#0a5c5c" }}
              >
                <div className="line-head">
                  <span className="line-name">{agent?.shortName ?? "Nef"}</span>
                  {!live && !line.sample ? (
                    <button
                      type="button"
                      className="replay"
                      onClick={() => onReplay(line.id)}
                      disabled={!canReplay}
                      aria-label={`Play ${agent?.shortName ?? "this"} line again`}
                    >
                      {replayingId === line.id ? "Playing…" : "Play"}
                    </button>
                  ) : null}
                </div>
                <p className="line-text" lang={isMostlyJapanese(line.content) ? "ja" : undefined}>
                  {line.content}
                </p>
                <Gloss text={glosses[line.id]} />
              </li>,
              ...notesAfter(line.id),
            ];
          })}
          {notesAfter(null)}
          {thinkingAgent ? (
            <li
              className="line them thinking"
              style={{ ["--line-accent" as string]: thinkingAgent.accent }}
              aria-label={`${thinkingAgent.shortName} is thinking`}
            >
              <div className="line-head">
                <span className="line-name">{thinkingAgent.shortName}</span>
              </div>
              <p className="line-text">
                <span className="dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
              </p>
            </li>
          ) : null}
        </ol>
      )}
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </section>
  );
});
