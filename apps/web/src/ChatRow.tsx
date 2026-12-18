import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { CastAgent } from "./cast.ts";
import { Face } from "./faces.tsx";
import { MOOD_LEGEND, moodRuns, moodRunsLabel } from "./moodWords.ts";

/*
 * The pieces of a Past chats row, as the iPhone's Chats list has them (apps/ios ChatsScreen.tsx):
 * her face (two faces for a roundtable), the strip of her moods through the chat, the legend for
 * its colours, and the menu a row opens on right-click or a long press.
 */

type FaceAgent = Pick<CastAgent, "id" | "displayName" | "accent">;

/** Her face, or for a roundtable the one who spoke last over a second, as the iPhone's `Duo`. */
export function ChatFace({ agent, second, size = 44 }: { agent: FaceAgent; second?: FaceAgent; size?: number }) {
  if (!second) return <Face agent={agent} size={size} className="thread-face" />;
  const small = Math.round(size * 0.68);
  return (
    <span className="thread-duo" aria-hidden="true" style={{ width: size, height: size }}>
      <Face agent={agent} size={small} />
      <Face agent={second} size={small} />
    </span>
  );
}

/** Her moods through the chat's last 12 replies, as a thin bar of runs. */
export function MoodStrip({ moods }: { moods: readonly (string | null)[] | null | undefined }) {
  const runs = moods?.length ? moodRuns(moods.slice(-12)) : [];
  if (!runs.length) return null;
  return (
    <span className="mood-strip" role="img" aria-label={`Her moods: ${moodRunsLabel(runs).toLowerCase()}`}>
      {runs.map((run, index) => (
        <span key={index} className="mood-run" data-family={run.family} style={{ flexGrow: run.weight }} />
      ))}
    </span>
  );
}

/** One line over the list: what the strip's colours mean. */
export function MoodLegend() {
  return (
    <ul className="mood-legend" aria-label="Mood colours">
      {MOOD_LEGEND.map((entry) => (
        <li key={entry.family}>
          <span className="mood-run" data-family={entry.family} aria-hidden="true" />
          {entry.label}
        </li>
      ))}
    </ul>
  );
}

export type MenuAt = { x: number; y: number; from: HTMLElement | null };

/**
 * A small menu in the panel's colours, opened at a point (the pointer, or under a button). It sits
 * on the page itself, so the panel's glass never clips it. Arrow keys move, Escape and a press
 * elsewhere close it, and focus goes back to what opened it.
 */
export function PanelMenu({ at, label, onClose, children }: { at: MenuAt; label: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const menu = box.current;
    if (!menu) return;
    const { width, height } = menu.getBoundingClientRect();
    const margin = 8;
    const left = Math.min(Math.max(margin, at.x), window.innerWidth - width - margin);
    const top = at.y + height + margin > window.innerHeight ? Math.max(margin, at.y - height) : at.y;
    setPlace({ left, top });
  }, [at]);

  // Focus the first item once it's placed (a hidden menu can't take focus).
  const placed = place != null;
  useEffect(() => {
    if (placed) box.current?.querySelector<HTMLElement>("[role^='menuitem']:not(:disabled)")?.focus();
  }, [placed]);

  useEffect(() => {
    const away = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) close.current();
    };
    const gone = () => close.current();
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("resize", gone);
    window.addEventListener("blur", gone);
    // The list scrolling under it would leave it pointing at the wrong row.
    const scrolled = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) close.current();
    };
    window.addEventListener("scroll", scrolled, true);
    return () => {
      window.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("resize", gone);
      window.removeEventListener("blur", gone);
    };
  }, []);

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    // Inside a menu, Escape only closes the menu (not the Chats panel around it).
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      close.current();
      at.from?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    const items = [...(box.current?.querySelectorAll<HTMLElement>("[role^='menuitem']:not(:disabled)") ?? [])];
    if (!items.length) return;
    event.preventDefault();
    const now = items.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (now + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
    items[next]?.focus();
  };

  return createPortal(
    <div
      ref={box}
      className="panel-menu"
      role="menu"
      aria-label={label}
      onKeyDown={onKey}
      onContextMenu={(event) => event.preventDefault()}
      style={place ? { left: place.left, top: place.top } : { left: at.x, top: at.y, visibility: "hidden" }}
    >
      {children}
    </div>,
    document.body,
  );
}

const HOLD_MS = 480;
const SLOP_PX = 10;

/**
 * Hold a finger on a row to open its menu, as on the iPhone. Only touch and pen: a mouse has the
 * right button. The tap that ends a hold doesn't also open the chat.
 */
export function useLongPress(onHold: (x: number, y: number, target: HTMLElement) => void) {
  const timer = useRef<number | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const held = useRef(false);
  const cancel = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    start.current = null;
  };
  useEffect(() => cancel, []);
  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      held.current = false;
      if (event.pointerType === "mouse") return;
      const target = event.currentTarget;
      start.current = { x: event.clientX, y: event.clientY };
      timer.current = window.setTimeout(() => {
        held.current = true;
        const point = start.current ?? { x: event.clientX, y: event.clientY };
        cancel();
        navigator.vibrate?.(8);
        onHold(point.x, point.y, target);
      }, HOLD_MS);
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (start.current && Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > SLOP_PX) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    /** True once, right after a hold: the click it ends is swallowed. */
    takeHeld: () => {
      const was = held.current;
      held.current = false;
      return was;
    },
  };
}
