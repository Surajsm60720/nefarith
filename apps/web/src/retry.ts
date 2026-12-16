import { backoffMs } from "./reminders.ts";

/** "Failed to fetch" and its kin: the request never got an answer. */
export function isUnreachable(error: unknown): boolean {
  return error instanceof TypeError;
}

/**
 * Worth trying again: no answer at all, or a 5xx (the hub restarting, a proxy in front of it).
 * A 4xx is the hub's answer (not linked, not allowed) and trying again won't change it.
 */
export function isRetryable(error: unknown): boolean {
  if (isUnreachable(error)) return true;
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" && status >= 500;
}

/**
 * Run `run` until it succeeds: after a failure it waits (backing off as the event stream does, 1 s to 30 s) and tries
 * again, and straight away when the browser is back online or the tab is shown.
 * Only failures `retry` accepts (by default isRetryable) are tried again; any other ends it
 * (onFail is told, with `final` true). Returns a stop function.
 */
export function keepTrying(
  run: () => Promise<void>,
  opts: {
    onFail?: (error: unknown, failures: number, final: boolean) => void;
    delay?: (failures: number) => number;
    retry?: (error: unknown) => boolean;
  } = {},
): () => void {
  const delay = opts.delay ?? ((failures: number) => backoffMs(failures - 1));
  let stopped = false;
  let running = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hasWindow = typeof window !== "undefined" && typeof document !== "undefined";

  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    if (hasWindow) {
      window.removeEventListener("online", back);
      document.removeEventListener("visibilitychange", back);
    }
  };
  const attempt = () => {
    if (stopped || running) return;
    clearTimeout(timer);
    running = true;
    run().then(
      () => {
        running = false;
        stop();
      },
      (error: unknown) => {
        running = false;
        if (stopped) return;
        failures += 1;
        const final = !(opts.retry ?? isRetryable)(error);
        opts.onFail?.(error, failures, final);
        if (final) stop();
        else if (!stopped) timer = setTimeout(attempt, delay(failures));
      },
    );
  };
  function back() {
    if (failures > 0 && document.visibilityState === "visible") attempt();
  }
  if (hasWindow) {
    window.addEventListener("online", back);
    document.addEventListener("visibilitychange", back);
  }
  attempt();
  return stop;
}

/**
 * Which chat the page opens once the thread list arrives. `pickedBefore` is the
 * open chat as loading began, `pickedNow` as it ended: if it changed meanwhile
 * (picked from the list, or a reminder opened its chat), that choice stands.
 */
export function bootThread(
  list: { id: string }[],
  pickedBefore: string | null,
  pickedNow: string | null,
): { keep: true } | { keep: false; id: string | null } {
  // A chat a reminder just made may not be in this list yet: it still stands.
  if (pickedNow && pickedNow !== pickedBefore) return { keep: true };
  if (pickedNow && list.some((thread) => thread.id === pickedNow)) return { keep: false, id: pickedNow };
  return { keep: false, id: list[0]?.id ?? null };
}
