import { useSyncExternalStore } from "react";
import { isLocked, pageLock, type LockState, type LockStore } from "./lock.ts";

/** A padlock, shut or open. */
export function LockGlyph({ open = false, className = "lock-glyph" }: { open?: boolean; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <rect x="3" y="7" width="10" height="7.2" rx="2" fill="currentColor" />
      <path d={open ? "M5.4 7V5a2.6 2.6 0 0 1 5.1-.7" : "M5.4 7V5a2.6 2.6 0 0 1 5.2 0v2"} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** The page's lock, re-rendering on every change. */
export function useLock(store: LockStore = pageLock()) {
  return useSyncExternalStore(store.subscribe, store.get);
}

export type LockedWhat = "memory" | "notes" | "reminders" | "logs";

const WHAT: Record<LockedWhat, { title: string; body: string }> = {
  memory: { title: "Your memories are locked", body: "Unlock to see what she remembers and change it." },
  notes: { title: "Your notes are locked", body: "Unlock to read and edit them." },
  reminders: { title: "Your reminders are locked", body: "She still tells you when one goes off, without saying what it is." },
  logs: { title: "Logs are locked", body: "Unlock to see what she did and what it cost." },
};

/** A drawer tab while this session is locked: what's hidden, and the way in. */
export function LockedPanel({ what, onUnlock }: { what: LockedWhat; onUnlock: () => void }) {
  const copy = WHAT[what];
  return (
    <section className="locked-panel" aria-labelledby={`locked-${what}`}>
      <span className="locked-mark" aria-hidden="true">
        <LockGlyph className="locked-mark-glyph" />
      </span>
      <p className="locked-title" id={`locked-${what}`}>
        {copy.title}
      </p>
      <p className="logs-note locked-body">{copy.body}</p>
      <button type="button" className="btn btn-primary" onClick={onUnlock}>
        Unlock
      </button>
    </section>
  );
}

/**
 * In the top bar while the lock is on: "Locked" (opens the sheet) while this session is locked, or a quiet
 * "Lock" to lock it again now. Nothing while the lock is off.
 */
export function LockPill({ lock, onUnlock, onLock }: { lock: LockState | null; onUnlock: () => void; onLock: () => void }) {
  if (!lock?.on) return null;
  if (isLocked(lock)) {
    return (
      <button type="button" className="pill lock-pill locked" onClick={onUnlock} title="Private things are locked. Unlock to see them.">
        <LockGlyph />
        <span className="lock-pill-label">Locked</span>
      </button>
    );
  }
  return (
    <button type="button" className="pill lock-pill" onClick={onLock} title="Lock memories, reminders and chats on this device now">
      <LockGlyph open />
      <span className="lock-pill-label">Lock</span>
    </button>
  );
}
