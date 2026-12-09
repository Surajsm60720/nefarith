import { useRef, type KeyboardEvent } from "react";

type Props<T extends string> = {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  /** Items size to their words instead of sharing the width evenly. */
  fit?: boolean;
};

/**
 * A segmented track that acts as a radio group: one stop on the Tab key (the chosen item), and the
 * arrow keys, Home and End move the choice.
 */
export function Segmented<T extends string>({ label, options, value, onChange, fit = false }: Props<T>) {
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const at = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = options.length - 1;
    const to =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? (at + 1) % options.length
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? (at - 1 + options.length) % options.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (to == null) return;
    event.preventDefault();
    onChange(options[to]!.value);
    items.current[to]?.focus();
  };

  return (
    <div className={`logs-seg${fit ? " fit" : ""}`} role="radiogroup" aria-label={label} onKeyDown={onKey}>
      {options.map((option, index) => (
        <button
          key={option.value}
          ref={(node) => {
            items.current[index] = node;
          }}
          type="button"
          role="radio"
          aria-checked={index === at}
          tabIndex={index === at ? 0 : -1}
          className={`logs-seg-item${index === at ? " active" : ""}`}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
