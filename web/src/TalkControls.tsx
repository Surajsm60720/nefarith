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
  disabled: boolean;
  onToggle: () => void;
  /** Receives `--mic-level` while listening. */
  meterRef: Ref<HTMLButtonElement>;
};

/** Tap to talk; tap again to send. The button is the mic's light. */
export function MicButton({ phase, disabled, onToggle, meterRef }: MicButtonProps) {
  const live = phase === "listening";
  const label =
    phase === "listening" ? "Send what you said" : phase === "opening" ? "Cancel" : phase === "sending" ? "Sending" : "Talk";
  return (
    <button
      ref={meterRef}
      type="button"
      className="mic"
      data-phase={phase}
      aria-pressed={live || phase === "opening"}
      aria-label={label}
      title={phase === "idle" ? "Talk (or hold Space)" : label}
      disabled={disabled || phase === "sending"}
      onClick={onToggle}
    >
      <MicGlyph />
    </button>
  );
}

/** Conversation mode: the mic reopens after each reply. */
export function ConversationToggle({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button type="button" className={`talk-mode${on ? " on" : ""}`} aria-pressed={on} onClick={onToggle}>
      <span className="voice-dot" aria-hidden="true" />
      Conversation
    </button>
  );
}
