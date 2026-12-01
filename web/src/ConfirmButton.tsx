import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * Two presses to do something you can't take back: the first arms it (it
 * turns red and says so), the second does it. It disarms on its own after a
 * few seconds or when focus leaves.
 */
export function ConfirmButton(props: {
  label: ReactNode;
  confirmLabel: string;
  /** Read out when armed. */
  hint: string;
  onConfirm: () => void;
  disabled?: boolean;
  busy?: boolean;
  className?: string;
  /** For a button whose label is an icon: its name, unarmed. */
  ariaLabel?: string;
  /** Defaults to the Memory panel's small pill. */
  baseClass?: string;
}) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<number | null>(null);
  const clear = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  const base = props.baseClass ?? "memory-action";
  return (
    <>
      <button
        type="button"
        className={`${base}${props.className ? ` ${props.className}` : ""}${armed ? " armed" : ""}`}
        disabled={props.disabled}
        aria-disabled={props.busy || undefined}
        aria-label={armed ? undefined : props.ariaLabel}
        onClick={() => {
          if (props.busy) return;
          clear();
          if (armed) {
            setArmed(false);
            props.onConfirm();
            return;
          }
          setArmed(true);
          timer.current = window.setTimeout(() => setArmed(false), 3500);
        }}
        onBlur={() => {
          clear();
          setArmed(false);
        }}
      >
        {armed ? props.confirmLabel : props.label}
      </button>
      <span className="sr-only" aria-live="polite">
        {armed ? props.hint : ""}
      </span>
    </>
  );
}
