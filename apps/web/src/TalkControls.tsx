import { useRef, type Ref } from "react";
import { PresenceMark } from "./PresenceMark.tsx";
import type { PresencePhase } from "./presenceMark.ts";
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
  /** Conversation mode is on. */
  conversation: boolean;
  /** A companion is thinking (her reply is still coming). */
  thinking: boolean;
  /** A companion is speaking (her words are in). */
  speaking: boolean;
  /** The owner is typing: listening waits for the message. */
  typing: boolean;
  speakerName: string;
  disabled: boolean;
  onToggle: () => void;
  /** Receives `--mic-level` while listening. */
  meterRef: Ref<HTMLButtonElement>;
};

/** Where the mic is, for its look (`data-state`) and what a tap does. */
export type MicState =
  | "off"
  | "holding"
  | "opening"
  | "listening"
  | "hearing"
  | "thinking"
  | "speaking"
  | "paused"
  | "on";

type StateProps = Pick<MicButtonProps, "phase" | "transcribing" | "conversation" | "thinking" | "speaking" | "typing">;

export function micState({ phase, transcribing, conversation, thinking, speaking, typing }: StateProps): MicState {
  if (phase === "sending" && transcribing) return "hearing";
  if (!conversation) {
    // Outside conversation mode the mic only runs for a Space hold.
    return phase === "opening" || phase === "listening" ? "holding" : "off";
  }
  if (phase === "opening") return "opening";
  if (phase === "listening") return "listening";
  if (typing) return "paused";
  if (thinking || phase === "sending") return "thinking";
  if (speaking) return "speaking";
  return "on";
}

/** What a tap does in each state, said as the button's tooltip (TalkController.tapAction agrees). */
export function tapHint(state: MicState, conversation: boolean, speakerName: string): string {
  switch (state) {
    case "off":
      return "Turn on conversation mode (or hold Space to say one thing)";
    case "holding":
      return "Send what you said";
    case "hearing":
      return conversation ? "Drop what you just said and keep listening" : "Cancel";
    case "speaking":
      return `Interrupt ${speakerName} and talk`;
    case "paused":
      return "Talk instead of typing";
    default:
      return "Turn off conversation mode";
  }
}

/** Which presence mark the button shows for each state; null keeps the plain mic. */
export function markFor(state: MicState): PresencePhase | null {
  switch (state) {
    case "holding":
    case "listening":
      return "listening";
    case "hearing":
    case "thinking":
      return "thinking";
    case "speaking":
      return "speaking";
    case "paused":
    case "on":
      return "idle";
    default:
      return null;
  }
}

/** The live level `useTalk` writes on the button, for the listening ribbons. */
function levelOf(button: HTMLButtonElement | null): number {
  return Number(button?.style.getPropertyValue("--mic-level")) || 0;
}

/**
 * The mic button is conversation mode: on, it listens, sends when you pause,
 * and listens again after the reply. Its name stays "Conversation mode" and
 * aria-pressed says on or off; its look (shape and icon, not only colour)
 * says what it's doing, and its tooltip what a tap does.
 */
export function MicButton(props: MicButtonProps) {
  const { disabled, onToggle, meterRef, speakerName, conversation } = props;
  const state = micState(props);
  const hint = tapHint(state, conversation, speakerName);
  const mark = markFor(state);
  const own = useRef<HTMLButtonElement | null>(null);
  const setRef = (node: HTMLButtonElement | null) => {
    own.current = node;
    if (typeof meterRef === "function") meterRef(node);
    else if (meterRef) (meterRef as { current: HTMLButtonElement | null }).current = node;
  };
  return (
    <button
      ref={setRef}
      type="button"
      className="mic"
      data-phase={props.phase}
      data-state={state}
      aria-label="Conversation mode"
      aria-pressed={conversation}
      title={hint}
      disabled={disabled}
      onClick={onToggle}
    >
      {mark ? (
        <PresenceMark phase={mark} level={mark === "listening" ? () => levelOf(own.current) : undefined} />
      ) : (
        <MicGlyph />
      )}
    </button>
  );
}
