import { forwardRef, type ReactNode } from "react";
import type { CastAgent } from "./cast.ts";
import { noticeAsk, noticeText, type MemoryNotice } from "./memory.ts";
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
};

/** One quiet line in the script: what was saved, or what is waiting for your OK. */
function Notice({
  notice,
  all,
  nameFor,
  onOpenMemory,
}: {
  notice: MemoryNotice;
  all: MemoryNotice[];
  nameFor: (agentId: string) => string;
  onOpenMemory?: () => void;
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
        </span>
      </p>
    </li>
  );
}


/** The full conversation, like a visual novel's backlog. */
export const Script = forwardRef<HTMLElement, Props>(function Script(
  { lines, agentFor, thinkingAgent, onStageName, replayingId, canReplay, onReplay, notices = [], nameFor, onOpenMemory, announcement = "" },
  ref,
) {
  const named = nameFor ?? ((id: string) => agentFor(id)?.shortName ?? id);
  const anchored = new Set(lines.map((line) => line.id));
  const notesAfter = (id: string | null): ReactNode[] =>
    notices
      .filter((notice) => (id === null ? !notice.afterId || !anchored.has(notice.afterId) : notice.afterId === id))
      .map((notice) => <Notice key={notice.id} notice={notice} all={notices} nameFor={named} onOpenMemory={onOpenMemory} />);
  return (
    <section className="script" ref={ref} aria-label="Conversation">
      {lines.length === 0 && !thinkingAgent ? (
        <div className="script-empty">
          <p className="script-empty-title">Say hi to {onStageName}.</p>
          <p>
            Ask for anything. Call someone by name to bring her in: “Ellie, can you…”. Anyone can hand you to whoever
            fits the job.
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
