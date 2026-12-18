import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * Two presses to do something you can't take back: the first arms it (it
 * turns red and says so), the second does it. It disarms on its own after a
 * few seconds, when focus leaves, or when pressed while something else is
 * still saving. Both labels share one grid cell, so arming never moves the
 * buttons around it.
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
  /** Its name once armed, when `confirmLabel` alone doesn't say what goes ("Delete “Trip”?"). */
  confirmAriaLabel?: string;
  /** Defaults to a quiet button (`btn btn-quiet`). */
  baseClass?: string;
  /** "menuitem" inside a menu. */
  role?: string;
}) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<number | null>(null);
  const clear = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  // Disabled while armed (e.g. the chat started answering): start over next time.
  useEffect(() => {
    if (props.disabled) {
      clear();
      setArmed(false);
    }
  }, [props.disabled]);
  const base = props.baseClass ?? "btn btn-quiet";
  return (
    <>
      <button
        type="button"
        role={props.role}
        className={`${base}${props.className ? ` ${props.className}` : ""}${armed ? " armed" : ""}`}
        disabled={props.disabled}
        aria-disabled={props.busy || undefined}
        aria-label={armed ? props.confirmAriaLabel : props.ariaLabel}
        onClick={() => {
          clear();
          if (props.busy) {
            // Something is still saving: don't sit armed without saying so.
            setArmed(false);
            return;
          }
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
        <span className="confirm-labels">
          <span className={armed ? "confirm-off" : undefined}>{props.label}</span>
          <span className={armed ? undefined : "confirm-off"}>{props.confirmLabel}</span>
        </span>
      </button>
      <span className="sr-only" aria-live="polite">
        {armed ? props.hint : ""}
      </span>
    </>
  );
}
