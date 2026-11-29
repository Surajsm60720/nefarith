import { presenceFor, withClockNote } from "./clock.ts";
import { toModelHistory } from "./sentences.ts";

type TurnMessage = {
  role: "user" | "assistant";
  content: string;
  sentences?: string | null;
  agent_id?: string | null;
};

export type TurnSpeaker = {
  /** Agent answering this turn. */
  id: string;
  /** Display tag for every agent id, e.g. { nef: "Nef" }. */
  names: Record<string, string>;
};

/**
 * Prompt messages for one turn. The stored history is not modified.
 * Replies from other companions are tagged with their name so the speaker
 * does not mistake them for its own words.
 */
export function buildModelMessages(
  history: TurnMessage[],
  now: Date,
  timeZone: string,
  speaker?: TurnSpeaker,
) {
  const note = presenceFor(now, timeZone).modelNote;
  const converted = toModelHistory(history).map((message, index) => {
    const agentId = history[index]?.agent_id;
    if (!speaker || message.role !== "assistant" || !agentId || agentId === speaker.id) {
      return message;
    }
    const name = speaker.names[agentId] ?? agentId;
    return { ...message, content: `[${name}] ${message.content}` };
  });
  return withClockNote(converted, note);
}
