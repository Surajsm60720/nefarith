/** Talking to the cast: states and what the owner is told about them. */

export type TalkPhase = "idle" | "opening" | "listening" | "sending";
/** hold: hold Space to say one thing. conversation: the mic button's hands-free mode; ends on a pause, reopens after replies. */
export type TalkMode = "hold" | "conversation";

/** Why the last attempt didn't go through, or something worth saying about it. */
export type TalkNotice =
  | "denied"
  | "no-mic"
  | "unsupported"
  | "mic-failed"
  | "loading"
  | "down"
  | "off"
  | "offline"
  | "busy"
  | "gone"
  | "bad-audio"
  | "failed"
  /** The hub's turn limits said no (HTTP 429): its own message is shown. */
  | "limit"
  | "silence"
  | "too-short"
  | "quiet";

/** Why the hub couldn't take a recording. */
export type SubmitFailure = "loading" | "down" | "off" | "offline" | "busy" | "gone" | "bad-audio" | "failed" | "limit";

/** What the hub made of a recording. */
export type SubmitResult =
  | "replied"
  | "silence"
  /** Heard, but the reply failed; the page already shows why. */
  | "turn-failed"
  /** The owner called it off before the words came back. */
  | "cancelled"
  | { reason: SubmitFailure; message?: string };

/** Why the hub turned a recording away, from its status and reason. */
export function failureFor(status: number, reason: string | undefined): SubmitFailure {
  // The hub's turn limits, whatever reason it gives: its message is shown, and nothing retries.
  if (status === 429) return "limit";
  if (status === 409) return "busy";
  if (status === 404) return "gone";
  if (status === 400 || status === 413 || status === 415) return "bad-audio";
  if (reason === "loading" || reason === "down" || reason === "off") return reason;
  return "failed";
}

const ERRORS = new Set<TalkNotice>([
  "denied",
  "no-mic",
  "unsupported",
  "mic-failed",
  "loading",
  "down",
  "off",
  "offline",
  "busy",
  "gone",
  "bad-audio",
  "failed",
  "limit",
]);

export function isTalkError(notice: TalkNotice | null): boolean {
  return notice !== null && ERRORS.has(notice);
}

export type TalkView = {
  phase: TalkPhase;
  mode: TalkMode;
  /** Sent, waiting for the words to come back. */
  transcribing: boolean;
  notice: TalkNotice | null;
  /** The hub's own words for the notice, when it gave any (a "limit"). */
  noticeMessage?: string;
  conversation: boolean;
  /** The owner is typing instead, so conversation mode isn't listening. */
  typing?: boolean;
  /** A companion is thinking or speaking. */
  thinking: boolean;
  speaking: boolean;
  speakerName: string;
};

/** The status line for talking, or "" when there's nothing to say. */
export function talkLine(view: TalkView): string {
  const { phase, mode, notice, speakerName } = view;
  if (phase === "opening") return "Opening the mic…";
  if (phase === "listening") {
    if (mode === "hold") return "Listening. Let go of Space to send.";
    return notice === "silence" ? "Didn't catch that. Go ahead." : "Listening. Pause when you're done, tap the mic to stop.";
  }
  if (phase === "sending" && view.transcribing) return "Catching what you said…";
  if (notice) return noticeLine(notice, mode, view.noticeMessage);
  if (view.conversation && view.typing) return "Listening paused while you type. Send it, clear the box, or tap the mic to talk again.";
  if (view.conversation && view.thinking) return `${speakerName} is thinking. Listening resumes when she's done.`;
  if (view.conversation && view.speaking) return `Listening resumes when ${speakerName} is done.`;
  return "";
}

/** A 429 with no message of its own. */
export const LIMIT_LINE = "Too many messages just now. Try again in a minute.";

function noticeLine(notice: TalkNotice, mode: TalkMode, message?: string): string {
  switch (notice) {
    case "denied":
      return "The mic is blocked. Allow it for this site in the browser, then tap the mic.";
    case "no-mic":
      return "No mic found. Plug one in, or type instead.";
    case "unsupported":
      return "This browser can't use the mic here. Type instead.";
    case "mic-failed":
      return "The mic didn't open. Tap it to try again.";
    case "loading":
      return "Speech recognition is still loading. Try again in a minute, or type.";
    case "down":
      return "The voice server isn't running, so nothing can be heard. Type instead.";
    case "off":
      return "Listening is off, since you chose to mostly type. Turn it on in the Mac app's Settings › Voice, or type.";
    case "offline":
      return "Can't reach the hub. Check it's running, then try again.";
    case "busy":
      return "Still answering. Wait for the reply, then talk.";
    case "gone":
      return "This chat isn't there anymore. Open another one.";
    case "bad-audio":
      return "That recording didn't work. Try again.";
    case "failed":
      return "Transcription failed. Try again.";
    case "limit":
      return message?.trim() || LIMIT_LINE;
    case "silence":
      return "Didn't catch that. Try again.";
    case "too-short":
      return mode === "hold" ? "Hold Space while you talk." : "Too short. Say it again.";
    case "quiet":
      return "Stopped listening after a quiet half minute. Tap the mic to talk.";
  }
}
