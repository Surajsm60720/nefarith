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
 * all written (or the hub has been out of reach that long, counted from the first failed request), the
 * page stops waiting and says why. A reply the hub forgot mid-way (stopped from another device, a hub
 * restart) ends like any other: what was scheduled plays out, then listening comes back.
 */

/** How one clip request came back (StreamPlayer.playClip). */
export type ClipResult = "played" | "end" | "pending" | "missing" | "failed" | "unreachable" | "stopped";

/**
 * What to do next: the next clip, the same one again (after RETRY_MS), the end (play out what's
 * scheduled, then listen), a stop (cut off), or "fallback": the hub never had live clips for this
 * reply, so nothing played and the caller speaks the whole message instead.
 */
export type ReplyStep = "next" | "retry" | "end" | "stop" | "fallback";

/** No new clip for this long after her words were all written: stop waiting for the end marker. */
export const GIVE_UP_MS = 30_000;
/** Before asking again for a clip the hub couldn't be reached for, or wasn't ready with. */
export const RETRY_MS = 500;
/** Clips in a row that couldn't be voiced before the rest of the reply is given up. */
export const MAX_FAILED_IN_A_ROW = 4;
/**
 * How long the page asks the hub to hold a clip request (`?wait=`): under WKWebView's own fetch
 * timeout (about 60 s with no bytes), so the hub answers "pending" and the page asks again.
 */
export const CLIP_WAIT_MS = 45_000;

/** The clip count the hub gave at the end, against the clips asked for: a warning when they differ. */
export function clipCountMismatch(asked: number, count: number | null): string | null {
  return count === null || count === asked ? null : `the hub said ${count} clips, the page asked for ${asked}`;
}

export function createReplyEnd(now: number) {
  let lastProgress = now;
  let failedInARow = 0;
  let anyPlayed = false;
  /** When the hub first couldn't be reached, in this run of failed requests; null while it answers. */
  let unreachableSince: number | null = null;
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
      // Any answer from the hub ends a run of unreachable requests.
      if (result !== "unreachable" && result !== "stopped") unreachableSince = null;
      switch (result) {
        case "stopped":
          return "stop";
        case "played":
          failedInARow = 0;
          anyPlayed = true;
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
          // Never known: the caller falls back. Forgotten mid-way: what played so far plays out.
          if (!anyPlayed) return "fallback";
          return end("the hub no longer knows this reply (stopped elsewhere, forgotten, or restarted)");
        case "pending":
          // The hub stopped waiting while her reply was still being written: ask again.
          return !turnOpen && stale(at) ? end(`no end of speech from the hub ${GIVE_UP_MS / 1000} s after the last clip`) : "retry";
        case "unreachable":
          unreachableSince ??= at;
          if (at - unreachableSince >= GIVE_UP_MS) return end(`the hub was out of reach for ${GIVE_UP_MS / 1000} s`);
          if (!turnOpen && stale(at)) return end(`no end of speech from the hub ${GIVE_UP_MS / 1000} s after the last clip`);
          return "retry";
      }
    },
  };
}

export type ReplyEnd = ReturnType<typeof createReplyEnd>;
