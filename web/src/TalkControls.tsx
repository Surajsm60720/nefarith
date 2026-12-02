import type { Ref } from "react";
import type { TalkPhase } from "./talk.ts";

/** A small microphone, for the talk button and spoken lines in the script. */
export function MicGlyph({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
      <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
      <path
        d="M6 11a6 6 0 0 0 12 0M12 17v4M9 21h6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

type MicButtonProps = {
  phase: TalkPhase;
  /** Sent, words not back yet. */
  transcribing: boolean;
  /** Conversation mode is on: the button turns it off. */
  conversation: boolean;
  /** A companion is thinking or speaking: listening waits for her. */
  herTurn: boolean;
  /** The owner is typing: listening waits for the message. */
  typing: boolean;
  speakerName: string;
  disabled: boolean;
  onToggle: () => void;
  /** Receives `--mic-level` while listening. */
  meterRef: Ref<HTMLButtonElement>;
};

/** Where the mic is, for its look (`data-state`) and what it says it does. */
export type MicState = "off" | "opening" | "listening" | "hearing" | "her-turn" | "paused" | "on" | "holding";

export function micState(props: Pick<MicButtonProps, "phase" | "transcribing" | "conversation" | "herTurn" | "typing">): MicState {
  const { phase, transcribing, conversation, herTurn, typing } = props;
  if (!conversation) {
    // Outside conversation mode the mic only runs for a Space hold.
    if (phase === "opening" || phase === "listening") return "holding";
    if (phase === "sending" && transcribing) return "hearing";
    return "off";
  }
  if (phase === "opening") return "opening";
  if (phase === "listening") return "listening";
  if (phase === "sending" && transcribing) return "hearing";
  if (typing) return "paused";
  if (herTurn || phase === "sending") return "her-turn";
  return "on";
}

/**
 * The mic button turns conversation mode on and off: once on, it listens,
 * sends when you pause, and listens again after the reply. Its look says
 * which of those it's doing.
 */
export function MicButton(props: MicButtonProps) {
  const { disabled, onToggle, meterRef, speakerName } = props;
  const state = micState(props);
  const label: Record<MicState, string> = {
    off: "Start talking",
    holding: "Listening while you hold Space",
    opening: "Conversation on, opening the mic. Tap to stop",
    listening: "Conversation on, listening. Tap to stop",
    hearing: props.conversation ? "Conversation on, catching what you said. Tap to stop" : "Cancel",
    "her-turn": `Conversation on, ${speakerName} is answering. Tap to stop`,
    paused: "Conversation on, paused while you type. Tap to talk instead",
    on: "Conversation on. Tap to stop",
  };
  return (
    <button
      ref={meterRef}
      type="button"
      className="mic"
      data-phase={props.phase}
      data-state={state}
      aria-pressed={props.conversation}
      aria-label={label[state]}
      title={state === "off" ? "Talk hands-free (or hold Space to say one thing)" : label[state]}
      disabled={disabled}
      onClick={onToggle}
    >
      <MicGlyph />
    </button>
  );
}
