import { forwardRef, type ReactNode } from "react";
import type { CastAgent } from "./cast.ts";
import { noticeAsk, noticeCanUndo, noticeCard, noticeText, type MemoryNotice } from "./memory.ts";
import { chipLabel, chipText, sentenceCase, shortWhen, type ReminderChip } from "./reminders.ts";
import { Face } from "./faces.tsx";
import { chatTheme, moodBubble, moodTurns, useMoodWord } from "./moodWords.ts";
import { Icon } from "./icons.tsx";
import type { CSSProperties } from "react";
import { MicGlyph } from "./TalkControls.tsx";
import { isMostlyJapanese } from "./text.ts";

type ScriptLine = {
  id: string;
  role: "user" | "assistant";
  content: string;
  agent_id?: string | null;
  /** Spoken lines get a small mic mark. */
  source?: "typed" | "voice";
  /** She looked at the owner's screen or at them for this line; only that is kept, never the picture. */
  look?: "screen" | "camera" | null;
  /** How she felt as she answered: a word above her line when it turns, and her bubble's tint. */
  mood?: string | null;
  sample?: boolean;
};

type Props = {
  /** Her face, name and mood at the top (ChatHeader); the lines scroll on under it. */
  header?: ReactNode;
  lines: ScriptLine[];
  agentFor: (id: string | null | undefined) => CastAgent | null;
  /** Who is thinking right now, if a reply hasn't started yet. */
  thinkingAgent: CastAgent | null;
  /** What she's doing while she answers ("Checking your calendar…"), in place of the dots. */
  thinkingLabel?: string | null;
  onStageName: string;
  replayingId: string | null;
  canReplay: boolean;
  onReplay: (messageId: string) => void;
  /** Memory saved, proposed or done during this chat, shown after the line it came with. */
  notices?: MemoryNotice[];
  nameFor?: (agentId: string) => string;
  onOpenMemory?: () => void;
  /** Where a note notice's link goes (Notes). */
  onOpenNotes?: () => void;
  /** Read out once: everything the latest turn saved or asked. */
  announcement?: string;
  /** English under Japanese lines, by message id. Display only. */
  glosses?: Record<string, string>;
  onUndo?: (notice: MemoryNotice) => void;
  /** Reminders a reply set or cancelled, shown under it. */
  reminderChips?: ReminderChip[];
  onOpenReminders?: () => void;
  /** Done or Snooze under a line a reminder went off as. */
  onReminderAction?: (chip: ReminderChip, action: "done" | "snooze") => void;
  /** Take back a reminder a reply set (its card's Undo). */
  onUndoReminder?: (chip: ReminderChip) => void;
};

/**
 * The top of This chat, as the iPhone's chat header: her face on its own, and overlapping its
 * lower edge her name and her mood now in a glass capsule, like Messages. No band behind it: the
 * lines scroll on underneath and fade as they go.
 */
export function ChatHeader({ agent, title }: { agent: CastAgent | null; title?: string }) {
  const mood = useMoodWord(agent?.id);
  return (
    <div className="chat-header">
      {agent ? <Face agent={agent} size={52} className="chat-header-face" /> : null}
      <p className="chat-header-capsule">
        <span className="chat-header-name">{title ?? agent?.displayName ?? "Nefarith"}</span>
        {mood && agent ? (
          <span className="chat-header-mood" style={{ color: mood.caption }}>
            {mood.en}
          </span>
        ) : null}
      </p>
    </div>
  );
}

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
  onOpenNotes,
  onUndo,
}: {
  notice: MemoryNotice;
  all: MemoryNotice[];
  nameFor: (agentId: string) => string;
  onOpenMemory?: () => void;
  onOpenNotes?: () => void;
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
              <button type="button" className="note-open" onClick={notice.note ? onOpenNotes : onOpenMemory}>
                {ask.link}
              </button>
              .
            </span>
          ) : null}
          {(notice.kind === "updated" || notice.kind === "note-edited") && !notice.undone && onUndo ? (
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

/** Under a reply that set or cancelled a reminder, a chip that opens Reminders; under a line one went off as, Done and Snooze. */
export function ReminderChipLine({
  chip,
  onOpen,
  onAct,
}: {
  chip: ReminderChip;
  onOpen?: () => void;
  /** A reminder that went off: Done or Snooze 10 min. */
  onAct?: (chip: ReminderChip, action: "done" | "snooze") => void;
}) {
  if (chip.kind === "fired") {
    return (
      <li className="line note note-reminder note-reminder-fired">
        <FiredActions chip={chip} onAct={onAct} />
      </li>
    );
  }
  return (
    <li className={`line note note-reminder note-reminder-${chip.kind}`}>
      <button type="button" className="reminder-chip" aria-label={chipLabel(chip)} onClick={onOpen}>
        <BellGlyph />
        <span>{chipText(chip)}</span>
      </button>
    </li>
  );
}

/** Two quiet actions under the line a reminder went off as. */
export function FiredActions({ chip, onAct }: { chip: ReminderChip; onAct?: (chip: ReminderChip, action: "done" | "snooze") => void }) {
  const busy = chip.busy || undefined;
  return (
    <div className="fired-actions" role="group" aria-label={chipLabel(chip)} aria-busy={busy}>
      <button type="button" className="reminder-chip" data-reminder-line={chip.afterId} aria-disabled={busy} onClick={() => !chip.busy && onAct?.(chip, "done")}>
        <span>Done</span>
      </button>
      <button type="button" className="reminder-chip quiet" data-reminder-line={chip.afterId} aria-disabled={busy} onClick={() => !chip.busy && onAct?.(chip, "snooze")}>
        <span>Snooze 10 min</span>
      </button>
      {chip.error ? (
        <span className="fired-error" role="alert">
          {chip.error}
        </span>
      ) : null}
    </div>
  );
}

/**
 * What she saved or set in this chat, as the iPhone's saved cards: a round node with its symbol in
 * her colour, what it is, the thing itself, and Undo where it can be taken back. Notices that are
 * only a sentence (a missed save, a cut-off reply) stay a quiet line.
 */
export function NoticeCard({
  notice,
  all,
  nameFor,
  onOpenMemory,
  onOpenNotes,
  onUndo,
}: {
  notice: MemoryNotice;
  all: MemoryNotice[];
  nameFor: (agentId: string) => string;
  onOpenMemory?: () => void;
  onOpenNotes?: () => void;
  onUndo?: (notice: MemoryNotice) => void;
}) {
  const { title, body } = noticeCard(notice, nameFor);
  if (!title) return <Notice notice={notice} all={all} nameFor={nameFor} onOpenMemory={onOpenMemory} onOpenNotes={onOpenNotes} onUndo={onUndo} />;
  const ask = noticeAsk(notice, all);
  const quiet = notice.kind === "rejected" || notice.undone;
  return (
    <li className={`line chat-card note-${notice.kind}${quiet ? " quiet" : ""}`}>
      <span className="chat-card-node" aria-hidden="true">
        <Icon name={notice.note ? "bookmark" : "brain"} size={17} />
      </span>
      <div className="chat-card-words">
        <p className="chat-card-title">{title}</p>
        <p className="chat-card-body">
          {body}
          {ask ? (
            <span className="note-ask">
              {" "}
              {ask.before}{" "}
              <button type="button" className="note-open" onClick={notice.note ? onOpenNotes : onOpenMemory}>
                {ask.link}
              </button>
              .
            </span>
          ) : null}
        </p>
      </div>
      {onUndo && noticeCanUndo(notice) ? (
        <button type="button" className="chat-card-undo" onClick={() => onUndo(notice)} aria-label={`Undo: ${title}, ${body}`}>
          Undo
        </button>
      ) : null}
    </li>
  );
}

/** A reminder a reply set or cancelled, as a card: opens Reminders, and a set one has Undo. */
export function ReminderCard({ chip, onOpen, onUndo }: { chip: ReminderChip; onOpen?: () => void; onUndo?: (chip: ReminderChip) => void }) {
  const set = chip.kind === "set";
  return (
    <li className={`line chat-card note-reminder-${chip.kind}${set ? "" : " quiet"}`}>
      <span className="chat-card-node" aria-hidden="true">
        <Icon name="bell" size={17} />
      </span>
      <button type="button" className="chat-card-words chat-card-open" aria-label={chipLabel(chip)} onClick={onOpen}>
        <span className="chat-card-title">{set ? `Reminder · ${shortWhen(chip.dueLocal)}` : "Reminder cancelled"}</span>
        <span className="chat-card-body">{sentenceCase(chip.text)}</span>
      </button>
      {set && onUndo ? (
        <button type="button" className="chat-card-undo" onClick={() => onUndo(chip)} aria-label={`Undo the reminder: ${chip.text}`}>
          Undo
        </button>
      ) : null}
    </li>
  );
}

function BellGlyph() {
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

/** Her bubble's colours, as custom properties. */
function bubbleStyle(agentId: string | null | undefined, mood: string | null | undefined, accent?: string): CSSProperties {
  const theme = chatTheme(agentId);
  return {
    ["--bubble" as string]: moodBubble(theme, mood),
    ["--bubble-ink" as string]: theme.ink,
    ["--bubble-gloss" as string]: theme.glossInk,
    ["--line-accent" as string]: accent ?? theme.accent,
  };
}

/**
 * The full conversation, as the iPhone's chat: her lines in light bubbles in her colour (the English
 * under a Japanese line, smaller), yours in a dark pill at the right, a small word over her lines
 * when her mood turns, and cards for what she saved or set, with Undo.
 */
export const Script = forwardRef<HTMLElement, Props>(function Script(
  {
    header,
    lines,
    agentFor,
    thinkingAgent,
    thinkingLabel,
    onStageName,
    replayingId,
    canReplay,
    onReplay,
    notices = [],
    nameFor,
    onOpenMemory,
    onOpenNotes,
    announcement = "",
    glosses = {},
    onUndo,
    reminderChips = [],
    onOpenReminders,
    onReminderAction,
    onUndoReminder,
  },
  ref,
) {
  const named = nameFor ?? ((id: string) => agentFor(id)?.displayName ?? id);
  const anchored = new Set(lines.map((line) => line.id));
  const turns = moodTurns(lines);
  // Names over her bubbles only when more than one of them talks in this chat (a table).
  const speakers = new Set(lines.filter((line) => line.role === "assistant").map((line) => line.agent_id ?? ""));
  if (thinkingAgent) speakers.add(thinkingAgent.id);
  const showNames = speakers.size > 1;
  const notesAfter = (id: string | null): ReactNode[] =>
    notices
      .filter((notice) => (id === null ? !notice.afterId || !anchored.has(notice.afterId) : notice.afterId === id))
      .map((notice) => <NoticeCard key={notice.id} notice={notice} all={notices} nameFor={named} onOpenMemory={onOpenMemory} onOpenNotes={onOpenNotes} onUndo={onUndo} />)
      .concat(
        reminderChips
          .filter((chip) => (id === null ? !anchored.has(chip.afterId) : chip.afterId === id))
          .map((chip) =>
            chip.kind === "fired" ? (
              <ReminderChipLine key={chip.key} chip={chip} onOpen={onOpenReminders} onAct={onReminderAction} />
            ) : (
              <ReminderCard key={chip.key} chip={chip} onOpen={onOpenReminders} onUndo={onUndoReminder} />
            ),
          ),
      );
  return (
    <>
    {header}
    <section className={`script${header ? " under-header" : ""}`} ref={ref} aria-label="Conversation">
      {lines.length === 0 && !thinkingAgent ? (
        <div className="script-empty">
          <p className="script-empty-title">Say hi to {onStageName}.</p>
          <p>
            Everything you and the cast say shows up here. Call someone by name to bring her in: “{agentFor("capella")?.shortName ?? "Ellie"}, can you…”.
          </p>
        </div>
      ) : (
        <ol className="script-lines">
          {lines.map((line) => {
            if (line.role === "user") {
              return [
                <li key={line.id} className={`line you${line.source === "voice" ? " spoken" : ""}`}>
                  <div className="bubble">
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
                  </div>
                  {line.look ? (
                    <p className="line-look">{line.look === "screen" ? "Looked at your screen. The picture wasn't kept." : "Looked at you through the camera. The picture wasn't kept."}</p>
                  ) : null}
                </li>,
                ...notesAfter(line.id),
              ];
            }
            const agent = agentFor(line.agent_id);
            const name = agent?.displayName ?? "Nefarith";
            const live = line.id === "live";
            const turn = turns.get(line.id);
            return [
              turn ? (
                <li key={`mood-${line.id}`} className="line mood-turn" style={{ color: turn.caption }}>
                  {showNames ? `${name} · ${turn.en}` : turn.en}
                </li>
              ) : null,
              <li key={line.id} className={`line them${live ? " live" : ""}`} style={bubbleStyle(line.agent_id, line.mood)}>
                {showNames ? <p className="line-name">{name}</p> : null}
                <div className="bubble-row">
                  <div className="bubble">
                    {showNames ? null : <span className="sr-only">{name}: </span>}
                    <p className="line-text" lang={isMostlyJapanese(line.content) ? "ja" : undefined}>
                      {line.content}
                    </p>
                    <Gloss text={glosses[line.id]} />
                  </div>
                  {!live && !line.sample ? (
                    <button
                      type="button"
                      className="replay"
                      onClick={() => onReplay(line.id)}
                      disabled={!canReplay}
                      aria-label={replayingId === line.id ? `Playing ${name}'s line` : `Play ${name}'s line again`}
                      title={replayingId === line.id ? "Playing…" : "Play again"}
                      data-playing={replayingId === line.id || undefined}
                    >
                      <Icon name={replayingId === line.id ? "speaker" : "play"} size={14} />
                    </button>
                  ) : null}
                </div>
              </li>,
              ...notesAfter(line.id),
            ];
          })}
          {notesAfter(null)}
          {thinkingAgent ? (
            <li
              className="line them thinking"
              style={bubbleStyle(thinkingAgent.id, null)}
              aria-label={thinkingLabel ? `${thinkingAgent.displayName}: ${thinkingLabel}` : `${thinkingAgent.displayName} is thinking`}
            >
              {showNames ? <p className="line-name">{thinkingAgent.displayName}</p> : null}
              <div className="bubble-row">
                <div className="bubble">
                  <p className="line-text">
                    {thinkingLabel ? (
                      <span className="line-working">{thinkingLabel}</span>
                    ) : (
                      <span className="dots" aria-hidden="true">
                        <span />
                        <span />
                        <span />
                      </span>
                    )}
                  </p>
                </div>
              </div>
            </li>
          ) : null}
        </ol>
      )}
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </section>
    </>
  );
});
