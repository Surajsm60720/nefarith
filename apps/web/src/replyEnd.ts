/**
 * When her reply's voice is over, clip by clip (docs/apps/ARCHITECTURE.md, "When she has finished").
 *
 * The page asks the hub for clip 0, 1, 2… The hub holds each request until that clip exists, so a
 * slow render (Irodori takes seconds per Japanese clip) is a wait, never the end. Her speech is over
 * only when the hub says so (a 204 with `x-nef-speech-end`), and listening comes back only after every
 * clip has played out of the speakers (StreamPlayer.finished) and a short tail (REOPEN_MS).
 *
 * The safety valves: a clip the hub couldn't voice is skipped (the rest still play); a hub that can't
 * be reached is asked again; and when nothing new has come for GIVE_UP_MS after her reply's words were
 * all written (or the hub has been out of reach that long), the page stops waiting and says why.
 */

/** How one clip request came back (StreamPlayer.playClip). */
export type ClipResult = "played" | "end" | "pending" | "missing" | "failed" | "unreachable" | "stopped";

/** What to do next: the next clip, the same one again (after RETRY_MS), or stop asking. */
export type ReplyStep = "next" | "retry" | "end" | "stop";

/** No new clip for this long after her words were all written: stop waiting for the end marker. */
export const GIVE_UP_MS = 30_000;
/** Before asking again for a clip the hub couldn't be reached for, or wasn't ready with. */
export const RETRY_MS = 500;
/** Clips in a row that couldn't be voiced before the rest of the reply is given up. */
export const MAX_FAILED_IN_A_ROW = 4;

export function createReplyEnd(now: number) {
  let lastProgress = now;
  let failedInARow = 0;
  let why: string | null = null;
  const stale = (at: number) => at - lastProgress >= GIVE_UP_MS;
  const end = (reason: string): ReplyStep => {
    why = reason;
    return "end";
  };

  return {
    /** Why the reply ended: "end" when the hub said so; otherwise what gave out. Null while it goes on. */
    get reason(): string | null {
      return why;
    },

    /** Something came (a clip, her words finished): the give-up clock starts again from `at`. */
    progress(at: number) {
      lastProgress = Math.max(lastProgress, at);
    },

    /**
     * Waiting on a clip request: has it gone on too long? Only once her words are all written
     * (`turnOpen` false): until then a tool call can hold up her next sentence for a while.
     */
    overdue(at: number, turnOpen: boolean): boolean {
      return !turnOpen && stale(at);
    },

    step(result: ClipResult, at: number, turnOpen: boolean): ReplyStep {
      switch (result) {
        case "stopped":
          return "stop";
        case "played":
          failedInARow = 0;
          lastProgress = Math.max(lastProgress, at);
          return "next";
        case "failed":
          // The hub couldn't voice this one: skip it, the next may play. Still wait for the end.
          lastProgress = Math.max(lastProgress, at);
          failedInARow += 1;
          return failedInARow >= MAX_FAILED_IN_A_ROW ? end(`${failedInARow} clips in a row couldn't be voiced`) : "next";
        case "end":
          return end("end");
        case "missing":
          return end("the hub doesn't know this reply");
        case "pending":
          // The hub stopped waiting while her reply was still being written: ask again.
          return !turnOpen && stale(at) ? end(`no end of speech from the hub ${GIVE_UP_MS / 1000} s after the last clip`) : "retry";
        case "unreachable":
          if (stale(at)) {
            return end(turnOpen ? `the hub was out of reach for ${GIVE_UP_MS / 1000} s` : `no end of speech from the hub ${GIVE_UP_MS / 1000} s after the last clip`);
          }
          return "retry";
      }
    },
  };
}

export type ReplyEnd = ReturnType<typeof createReplyEnd>;
