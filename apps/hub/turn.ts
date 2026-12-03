import { withTimeNotes } from "./clock.ts";
import { stripControlTags } from "./directive-gate.ts";
import { isMood } from "./mood.ts";
import { extractMoodLines } from "./mood-line.ts";
import { toModelHistory } from "./sentences.ts";

type TurnMessage = {
  role: "user" | "assistant";
  content: string;
  sentences?: string | null;
  agent_id?: string | null;
  created_at?: string | null;
  mood_line?: string | null;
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
    // A mood line that leaked into an older reply is never replayed as speech.
    content:
      message.role === "assistant"
        ? extractMoodLines(stripControlTags(message.content), history[index]?.agent_id ?? "", true).text
        : message.content,
    created_at: history[index]?.created_at,
  }));
  const timed = withTimeNotes(flattened, now, timeZone);
  const built = timed.map((message, index) => {
    const agentId = history[index]?.agent_id;
    if (!speaker || message.role !== "assistant" || !agentId || agentId === speaker.id) {
      // Her own past replies keep the mood line she actually wrote (not an
      // override), so every turn shows her the habit; the stored text never has it.
      const written = history[index]?.mood_line;
      if (speaker && message.role === "assistant" && agentId === speaker.id && written && isMood(written.split(" ")[0])) {
        return { role: message.role, content: `mood ${written}\n${message.content}` };
      }
      return { role: message.role, content: message.content };
    }
    const name = speaker.names[agentId] ?? agentId;
    return { role: "user" as const, content: `[${name} said] ${message.content}`, quoted: true };
  });
  // The owner's words next to a quoted companion merge into one user turn with it. Unmarked, they
  // read as the companion still talking: on 3 Dec Sunny thanked Nef for the owner's "I am safe
  // right now" and Yuri talked about the owner as "them". There they're marked as the owner's.
  const quoted = (index: number) => Boolean(built[index] && "quoted" in built[index]);
  return built.map((message, index) => {
    if ("quoted" in message) return { role: message.role, content: message.content };
    const owner = message.role === "user" && history[index]?.role === "user";
    return owner && (quoted(index - 1) || quoted(index + 1)) ? { role: message.role, content: `${OWNER_LABEL} ${message.content}` } : message;
  });
}

/** Marks the owner's own lines where they sit among other companions' quoted ones. */
export const OWNER_LABEL = "[The owner said]";
