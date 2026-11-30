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
  /** Sent, words not back yet: tapping calls it off. */
  transcribing: boolean;
  disabled: boolean;
  onToggle: () => void;
  /** Receives `--mic-level` while listening. */
  meterRef: Ref<HTMLButtonElement>;
};

/** Tap to talk; tap again to send. The button is the mic's light. */
export function MicButton({ phase, transcribing, disabled, onToggle, meterRef }: MicButtonProps) {
  const live = phase === "listening";
  const cancellable = phase === "opening" || (phase === "sending" && transcribing);
  const label = live ? "Send what you said" : cancellable ? "Cancel" : phase === "sending" ? "Waiting for the reply" : "Talk";
  return (
    <button
      ref={meterRef}
      type="button"
      className="mic"
      data-phase={phase}
      aria-pressed={live || phase === "opening"}
      aria-label={label}
      title={phase === "idle" ? "Talk (or hold Space)" : label}
      disabled={disabled || (phase === "sending" && !transcribing)}
      onClick={onToggle}
    >
      <MicGlyph />
    </button>
  );
}

/**
 * Conversation mode: listening resumes after each reply. While it's on the
 * mic stays open between turns, and the toggle says so.
 */
export function ConversationToggle({ on, micHeld, onToggle }: { on: boolean; micHeld: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={`talk-mode${on ? " on" : ""}${micHeld ? " held" : ""}`}
      aria-pressed={on}
      title={micHeld ? "The mic stays on while Conversation is on" : undefined}
      onClick={onToggle}
    >
      {micHeld ? <MicGlyph className="talk-mode-mic" /> : <span className="voice-dot" aria-hidden="true" />}
      Conversation
      {micHeld ? <span className="talk-mode-note">mic on</span> : null}
    </button>
  );
}
