import { presenceFor, withClockNote } from "./clock.ts";
import { toModelHistory } from "./sentences.ts";

type TurnMessage = {
  role: "user" | "assistant";
  content: string;
  sentences?: string | null;
};

/** Prompt messages for one turn. The stored history is not modified. */
export function buildModelMessages(history: TurnMessage[], now: Date, timeZone: string) {
  const note = presenceFor(now, timeZone).modelNote;
  return withClockNote(toModelHistory(history), note);
}
