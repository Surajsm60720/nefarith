import { withTimeNotes } from "./clock.ts";
import { stripControlTags } from "./directive-gate.ts";
import { isMood } from "./mood.ts";
import { extractMoodLines } from "./mood-line.ts";
import { selfNames } from "./reply-filter.ts";
import { toModelHistory } from "./sentences.ts";
import { customShortNames } from "./cast-names.ts";
import { LOOK_MARKER } from "./capture.ts";

type TurnMessage = {
  role: "user" | "assistant";
  content: string;
  sentences?: string | null;
  agent_id?: string | null;
  created_at?: string | null;
  mood_line?: string | null;
  /** She looked at the screen or through the camera for this owner's message (capture.ts). */
  look?: "screen" | "camera" | null;
};

export type TurnSpeaker = {
  /** Agent answering this turn. */
  id: string;
  /** Display name for every agent id, e.g. { nef: "Nef" }. */
  names: Record<string, string>;
};

/**
 * The most conversation one turn sends, in estimated tokens. A chat past it sends only its recent
 * part: the oldest messages are left out in steps of `HISTORY_STEP`, so what is sent stays the same
 * from turn to turn (the prompt cache holds) and moves on only once a step's worth has built up.
 * Every turn of a very long chat would otherwise send all of it, costing more each time and in the
 * end failing on the model's context limit. Memories carry what matters across (memory-store.ts).
 */
const HISTORY_TOKEN_BUDGET = 60_000;
export const HISTORY_STEP = 40;

/** About how many tokens: a token per four ASCII characters, one per character otherwise (Japanese). */
function tokenEstimate(text: string): number {
  let ascii = 0;
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) < 128) ascii += 1;
  return Math.ceil(ascii / 4) + (text.length - ascii);
}

/** The part of a chat a turn sends: all of it, or its recent part starting on an owner message. */
export function recentHistory<T extends { role: "user" | "assistant"; content: string }>(history: T[], budget = HISTORY_TOKEN_BUDGET): T[] {
  const costs = history.map((message) => tokenEstimate(message.content));
  let total = costs.reduce((sum, cost) => sum + cost, 0);
  if (total <= budget) return history;
  let cut = 0;
  while (total > budget && cut < history.length - 1) {
    for (let step = 0; step < HISTORY_STEP && cut < history.length - 1; step += 1) total -= costs[cut++]!;
  }
  // Never start on her side: the first owner message from the cut on, else the last one before it
  // (a giant reply, or one ending the chat, keeps more than the budget rather than start wrong).
  let start = history.findIndex((message, index) => index >= cut && message.role === "user");
  if (start < 0) start = history.findLastIndex((message, index) => index < cut && message.role === "user");
  return start <= 0 ? history : history.slice(start);
}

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
  history = recentHistory(history);
  // Older replies may carry a leaked control tag; replaying it primes the model to leak again.
  const flattened = toModelHistory(history).map((message, index) => ({
    role: message.role,
    // A mood line that leaked into an older reply is never replayed as speech.
    content:
      message.role === "assistant"
        ? extractMoodLines(stripControlTags(message.content), history[index]?.agent_id ?? "", true).text
        : withLookMarker(message.content, history[index]?.look),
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
    // The owner's own short name for her, if they've picked one since the hub started.
    const name = customShortNames().findLast((entry) => entry.id === agentId)?.name ?? speaker.names[agentId] ?? agentId;
    // A line that names her is marked as about her. Unmarked, on 4 Dec Nef's "Capella handles
    // that, she's the one" read to Ellie (Capella) as someone else, and she passed it to "Capella".
    const said = namesSaid(message.content, selfNames(speaker.id));
    const about = said.length ? `, about you: ${said.map((n) => `“${n}” is you`).join(", ")}` : "";
    return { role: "user" as const, content: `[${name} said${about}] ${message.content}`, quoted: true };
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

/** An owner's message she looked for keeps "[looked at your screen]" in place of the picture, which is never replayed. */
function withLookMarker(content: string, look: TurnMessage["look"]): string {
  return look === "screen" || look === "camera" ? `${content}\n${LOOK_MARKER[look]}` : content;
}

/** Marks the owner's own lines where they sit among other companions' quoted ones. */
const OWNER_LABEL = "[The owner said]";

/** Her names as written in a line ("Capella"), each once. */
function namesSaid(text: string, names: string[]): string[] {
  const found: string[] = [];
  for (const name of names) {
    const pattern = /^[a-z]+$/.test(name)
      ? new RegExp(String.raw`(?<![\p{L}\p{N}])${name}(?![\p{L}\p{N}])`, "iu")
      : new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "u");
    const written = pattern.exec(text)?.[0];
    if (written && !found.includes(written)) found.push(written);
  }
  return found;
}
