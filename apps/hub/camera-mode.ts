/*
 * Camera mode (owner's plan r23): the camera stays on for a conversation, and each message the owner
 * sends from the Mac brings one fresh frame (capture.ts). The hub keeps only this small state, in
 * memory: when it started, when the owner last said something, and when it lapses. Started only by
 * the Mac app (its stage button, or the owner's own "keep the camera on" from the Mac); anyone may end
 * it. A restart forgets it, so the Mac tears its session down when its event stream drops.
 *
 * It ends after `CAMERA_MODE_IDLE_MS` with no owner message, when the owner says so or presses the
 * button, when the camera switch goes off, when the Mac locks, sleeps or quits, or when the Mac app's
 * event stream closes. Every change goes out as a `camera_mode` event (app.ts).
 */

/** Ten minutes with no message from the owner ends it. */
export const CAMERA_MODE_IDLE_MS = 10 * 60_000;

/** Why camera mode ended. */
export const CAMERA_MODE_ENDS = ["owner", "idle", "switch_off", "away", "quit", "failed", "mac_gone", "chat_changed"] as const;
export type CameraModeEnd = (typeof CAMERA_MODE_ENDS)[number];

/** What every surface sees: on or off, since when, when it lapses, and why it last ended. */
export type CameraModeView = { on: boolean; since: string | null; expiresAt: string | null; ended?: CameraModeEnd };

export function createCameraMode(opts: { idleMs?: number; now?: () => number } = {}) {
  const idleMs = opts.idleMs ?? CAMERA_MODE_IDLE_MS;
  const now = opts.now ?? Date.now;
  let state: { since: number; lastOwner: number } | null = null;
  let ended: CameraModeEnd | undefined;
  let timer: NodeJS.Timeout | null = null;
  const listeners = new Set<(view: CameraModeView) => void>();

  const view = (): CameraModeView =>
    state
      ? { on: true, since: new Date(state.since).toISOString(), expiresAt: new Date(state.lastOwner + idleMs).toISOString() }
      : { on: false, since: null, expiresAt: null, ...(ended ? { ended } : {}) };
  const notify = () => {
    const current = view();
    for (const listener of listeners) {
      try {
        listener(current);
      } catch {
        // A closed stream can't stop the others hearing it.
      }
    }
  };
  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const arm = () => {
    clearTimer();
    if (!state) return;
    timer = setTimeout(() => {
      timer = null;
      expire();
    }, Math.max(0, state.lastOwner + idleMs - now()) + 50);
    timer.unref?.();
  };
  /** Lapsed: ten minutes since the owner's last message. */
  const expire = () => {
    if (state && now() - state.lastOwner >= idleMs) stop("idle");
    else arm();
  };
  function stop(reason: CameraModeEnd): boolean {
    if (!state) return false;
    state = null;
    ended = reason;
    clearTimer();
    notify();
    return true;
  }

  return {
    view,
    /** On right now (a lapsed mode ends here, before anyone reads it as on). */
    isOn(): boolean {
      if (state && now() - state.lastOwner >= idleMs) stop("idle");
      return state !== null;
    },
    /** Starts it, or keeps it going from now. True when it wasn't on. The caller checks who asked. */
    start(): boolean {
      const at = now();
      const was = state !== null && now() - state.lastOwner < idleMs;
      state = { since: was && state ? state.since : at, lastOwner: at };
      ended = undefined;
      arm();
      notify();
      return !was;
    },
    /** Ends it. True when it was on. */
    stop,
    /** The owner sent a message from the Mac: ten more minutes. */
    touch(): void {
      if (!state) return;
      state.lastOwner = now();
      arm();
    },
    /** Hears every change (app.ts sends it to every open stream). Returns a way to stop hearing. */
    onChange(listener: (view: CameraModeView) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** The hub is closing. */
    close(): void {
      clearTimer();
      listeners.clear();
    },
  };
}

export type CameraMode = ReturnType<typeof createCameraMode>;
