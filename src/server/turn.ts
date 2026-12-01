import { withTimeNotes } from "./clock.ts";
import { stripControlTags } from "./directive-gate.ts";
import { toModelHistory } from "./sentences.ts";

type TurnMessage = {
  role: "user" | "assistant";
  content: string;
  sentences?: string | null;
  agent_id?: string | null;
  created_at?: string | null;
};

export type TurnSpeaker = {
  /** Agent answering this turn. */
  id: string;
  /** Display name for every agent id, e.g. { nef: "Nef" }. */
  names: Record<string, string>;
};

/**
 * Prompt messages for one turn. The stored history is not modified.
 *
 * Only the speaker's own replies are sent as assistant turns. Other
 * companions' replies go on the user side as quoted speech ("[Nef said] …"),
 * so the model never sees name-tagged lines in its own voice and never learns
 * to write them — that is what made companions answer as each other.
 */
export function buildModelMessages(
  history: TurnMessage[],
  now: Date,
  timeZone: string,
  speaker?: TurnSpeaker,
) {
  // Older replies may carry a leaked control tag; replaying it primes the model to leak again.
  const flattened = toModelHistory(history).map((message, index) => ({
    role: message.role,
    content: message.role === "assistant" ? stripControlTags(message.content) : message.content,
    created_at: history[index]?.created_at,
  }));
  const timed = withTimeNotes(flattened, now, timeZone);
  return timed.map((message, index) => {
    const agentId = history[index]?.agent_id;
    if (!speaker || message.role !== "assistant" || !agentId || agentId === speaker.id) {
      return { role: message.role, content: message.content };
    }
    const name = speaker.names[agentId] ?? agentId;
    return { role: "user" as const, content: `[${name} said] ${message.content}` };
  });
}
