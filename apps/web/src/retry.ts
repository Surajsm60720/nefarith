import { backoffMs } from "./reminders.ts";

/** "Failed to fetch" and its kin: the request never got an answer. */
export function isUnreachable(error: unknown): boolean {
  return error instanceof TypeError;
}

/**
 * Run `run` until it succeeds: after a failure it waits (backing off as the event stream does, 1 s to 30 s) and tries
 * again, and straight away when the browser is back online or the tab is shown.
 * Returns a stop function.
 */
export function keepTrying(
  run: () => Promise<void>,
  opts: { onFail?: (error: unknown, failures: number) => void; delay?: (failures: number) => number } = {},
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
        opts.onFail?.(error, failures);
        if (!stopped) timer = setTimeout(attempt, delay(failures));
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
