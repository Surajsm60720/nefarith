/**
 * How often the app asks whether the Mac's hub answers: every 30 s while it does (addresses
 * change: Wi‑Fi to cellular, Tailscale on and off), and every few seconds while it doesn't, so
 * the app connects on its own soon after the Mac wakes or the hub starts. Nothing runs while the
 * app is in the background; it checks at once when it comes back to the front.
 */

/** 3 s for the first half minute offline, then 10 s; 30 s once it answers. */
export function nextCheckMs(state: string, misses: number): number {
  if (state === 'online' || state === 'unauthorized' || state === 'unpaired') return 30_000
  return misses <= 10 ? 3_000 : 10_000
}

export type ConnectionChecker = {
  /** Check now (or right after the check under way), then carry on the schedule. */
  checkNow(): void
  /** The app went to the background: no checks until `resume`. */
  pause(): void
  /** Back in front: check at once. */
  resume(): void
  stop(): void
}

export function startConnectionChecks(refresh: () => Promise<{ state: string }>): ConnectionChecker {
  let timer: ReturnType<typeof setTimeout> | null = null
  let misses = 0
  let stopped = false
  let paused = false
  let inFlight = false
  /** Asked for while a check was under way: check again as soon as it ends. */
  let again = false

  const clear = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }

  const check = async () => {
    clear()
    if (stopped || paused) return
    if (inFlight) {
      again = true
      return
    }
    inFlight = true
    let state = 'offline'
    try {
      state = (await refresh()).state
    } catch {
      state = 'offline'
    }
    inFlight = false
    if (stopped || paused) return
    misses = state === 'offline' ? misses + 1 : 0
    if (again) {
      again = false
      void check()
      return
    }
    timer = setTimeout(() => void check(), nextCheckMs(state, misses))
  }

  void check()
  return {
    checkNow: () => void check(),
    pause() {
      paused = true
      again = false
      clear()
    },
    resume() {
      if (!paused) return
      paused = false
      misses = 0
      void check()
    },
    stop() {
      stopped = true
      clear()
    },
  }
}
