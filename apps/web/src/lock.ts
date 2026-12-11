/**
 * "Lock memories and reminders" on this page (docs/apps/ARCHITECTURE.md, "Knowing your voice, the lock,
 * and interrupting"). A browser's session is the hub's HttpOnly `nef_unlock` cookie: same-origin fetches
 * carry it, so nothing here stores a secret. The store keeps this session's lock as the hub last said,
 * learns about a lock from any 423 the page meets (installLockWatch), and opens the unlock sheet when
 * something the owner asked for needs it (requestUnlock).
 */

export type LockState = {
  on: boolean;
  unlocked: boolean;
  /** When this session locks again if nothing is asked of the hub (ISO), while unlocked. */
  until: string | null;
  hasPasscode: boolean;
  idleMinutes: number;
};

/** Why the hub said 423: private things are locked, a change needs unlocking, or it needs the passcode itself. */
export type LockReason = "locked" | "unlock-needed" | "passcode-needed";

/** The idle timeouts Settings offers (the Mac pane's choices). */
export const IDLE_CHOICES = [1, 5, 10, 15, 30, 60, 120, 240] as const;

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** The hub's `{lock}` (or the lock itself), or null when it isn't one. */
export function readLock(raw: unknown): LockState | null {
  const outer = record(raw);
  const r = record(outer?.lock) ?? outer;
  if (!r || typeof r.on !== "boolean" || typeof r.unlocked !== "boolean") return null;
  const idle = typeof r.idleMinutes === "number" && Number.isFinite(r.idleMinutes) ? Math.round(r.idleMinutes) : 10;
  return {
    on: r.on,
    unlocked: r.unlocked,
    until: typeof r.until === "string" && r.until ? r.until : null,
    hasPasscode: r.hasPasscode === true,
    idleMinutes: Math.min(240, Math.max(1, idle)),
  };
}

/** The lock is on and this session can't see private things. */
export function isLocked(state: LockState | null | undefined): boolean {
  return Boolean(state?.on && !state.unlocked);
}

/** A 423's reason; anything unknown counts as "locked". */
export function reasonOf(body: unknown): LockReason {
  const reason = record(body)?.reason;
  return reason === "unlock-needed" || reason === "passcode-needed" ? reason : "locked";
}

/** "1 minute", "10 minutes", "1 hour", "4 hours". */
/** On and unlocked as one comparable value; null before the hub has said. */
export function lockSignature(state: Pick<LockState, "on" | "unlocked"> | null | undefined): string | null {
  if (!state) return null;
  return `${state.on ? "on" : "off"}:${state.unlocked ? "unlocked" : "locked"}`;
}

/**
 * The Mac app's stage tells the app when its lock changed: not the first reading (nothing changed), and not a
 * change the app itself just announced (`host`), so the two never echo each other.
 */
export function stageLockChanged(before: string | null, now: string | null, host: string | null): boolean {
  return before !== null && now !== null && before !== now && now !== host;
}

export function minutesText(minutes: number): string {
  if (minutes % 60 === 0) return minutes === 60 ? "1 hour" : `${minutes / 60} hours`;
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

/** The idle choices, with the hub's own value added when it's another one. */
export function idleChoices(current: number): number[] {
  const base: number[] = [...IDLE_CHOICES];
  return base.includes(current) ? base : [...base, current].sort((a, b) => a - b);
}

/** "Locks again at 4:05 pm if you're away", while unlocked. */
export function untilText(state: LockState, locale?: string): string | null {
  if (!state.unlocked || !state.until) return null;
  const at = Date.parse(state.until);
  if (!Number.isFinite(at)) return null;
  const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(at);
  return `Locks again at ${time} if you're away`;
}

/** "Too many tries. Try again in 5 minutes." for a wait of `ms`. */
export function waitText(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 60) return `Too many tries. Try again in ${seconds} second${seconds === 1 ? "" : "s"}.`;
  const minutes = Math.ceil(seconds / 60);
  return `Too many tries. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

export const PASSCODE = /^\d{4,8}$/;

// ---------- Unlocking: what the hub answered, and the sheet's states ----------

export type UnlockFailure =
  | { kind: "wrong"; triesLeft: number }
  | { kind: "wait"; retryAfter: number }
  | { kind: "not-heard" | "not-owner" | "unsure" | "too-long" | "no-phrase" | "no-voice" | "no-passcode" | "loading" | "down" | "offline" | "failed"; message?: string };

export type UnlockResult = { ok: true; lock: LockState | null } | ({ ok: false } & UnlockFailure);

/** What an unlock (passcode or phrase) came back as, from the status and body. */
export function unlockResultFrom(status: number, body: unknown, retryAfterHeader?: string | null): UnlockResult {
  const b = record(body) ?? {};
  if (status >= 200 && status < 300) return { ok: true, lock: readLock(b) };
  const reason = typeof b.reason === "string" ? b.reason : "";
  const message = typeof b.error === "string" ? b.error : undefined;
  if (status === 0) return { ok: false, kind: "offline" };
  if (status === 429 || reason === "wait") {
    const fromBody = typeof b.retryAfter === "number" && Number.isFinite(b.retryAfter) ? b.retryAfter : NaN;
    const fromHeader = Number(retryAfterHeader);
    const seconds = Number.isFinite(fromBody) ? fromBody : Number.isFinite(fromHeader) && fromHeader > 0 ? fromHeader : 60;
    return { ok: false, kind: "wait", retryAfter: Math.max(1, Math.ceil(seconds)) };
  }
  if (status === 401 && reason === "wrong") {
    const left = typeof b.triesLeft === "number" && Number.isFinite(b.triesLeft) ? Math.max(0, Math.floor(b.triesLeft)) : 0;
    return { ok: false, kind: "wrong", triesLeft: left };
  }
  if (reason === "not-heard" || reason === "not-owner" || reason === "unsure" || reason === "too-long" || reason === "no-phrase" || reason === "no-voice" || reason === "no-passcode" || reason === "loading" || reason === "down") {
    return { ok: false, kind: reason, message };
  }
  return { ok: false, kind: "failed", message };
}

/** What the sheet says about a failed unlock. */
export function failureText(failure: UnlockFailure): string {
  switch (failure.kind) {
    case "wrong":
      return failure.triesLeft > 0
        ? `That passcode isn't right. ${failure.triesLeft} ${failure.triesLeft === 1 ? "try" : "tries"} left before a wait.`
        : "That passcode isn't right.";
    case "wait":
      return waitText(failure.retryAfter * 1000);
    case "not-heard":
      return "That didn't match the words. Get new words and try again.";
    case "not-owner":
    case "unsure":
      return "That didn't sound like you. Use your passcode.";
    case "too-long":
      return "Say just the two words. Get new words and try again.";
    case "no-phrase":
      return "Those words ran out. Get new words and try again.";
    case "no-voice":
      return "Record your voice in Settings first. Use your passcode for now.";
    case "no-passcode":
      return "There's no passcode yet. Set one in the Nefarith app on your Mac.";
    case "loading":
      return "Speech recognition is still loading. Use your passcode, or try again in a minute.";
    case "down":
      return "The voice server isn't running. Use your passcode.";
    case "offline":
      return "Can't reach the hub. Check it's running, then try again.";
    case "failed":
      return failure.message ? sentence(failure.message) : "That didn't work. Try again.";
  }
}

const sentence = (text: string) => (/[.!?。]$/.test(text) ? text : `${text}.`);

/** `reading`: the romaji under Japanese words (only when Japanese was asked for). */
export type Phrase = { text: string; lang: "en" | "jp"; reading?: string; expiresAt: number };

export function readPhrase(raw: unknown, now = Date.now()): Phrase | null {
  const r = record(raw);
  if (!r || typeof r.phrase !== "string" || !r.phrase.trim()) return null;
  const expires = typeof r.expiresAt === "string" ? Date.parse(r.expiresAt) : NaN;
  const reading = typeof r.reading === "string" && r.reading.trim() ? r.reading.trim() : undefined;
  return { text: r.phrase.trim(), lang: r.lang === "jp" ? "jp" : "en", ...(reading ? { reading } : {}), expiresAt: Number.isFinite(expires) ? expires : now + 60_000 };
}

/**
 * The unlock sheet, without React: which way in (passcode or the phrase), what it's doing, and what
 * it says. Pure, so every path is tested.
 */
export type UnlockSheetState = {
  mode: "passcode" | "phrase";
  /** checking: a passcode or recording is with the hub. fetching: asking for words. recording: the mic is on. */
  step: "ready" | "checking" | "fetching" | "recording" | "done";
  message: { tone: "error" | "info"; text: string } | null;
  /** Wrong tries: nothing is tried until then (ms since epoch). */
  waitUntil: number | null;
  phrase: Phrase | null;
};

export type UnlockSheetEvent =
  | { type: "open" }
  | { type: "mode"; mode: "passcode" | "phrase" }
  | { type: "check" }
  | { type: "fetch" }
  | { type: "phrase"; phrase: Phrase }
  | { type: "record" }
  | { type: "result"; result: UnlockResult; now: number }
  | { type: "mic-failed"; text: string }
  | { type: "stopped" }
  | { type: "tick"; now: number };

export const INITIAL_UNLOCK: UnlockSheetState = { mode: "passcode", step: "ready", message: null, waitUntil: null, phrase: null };

export function unlockStep(state: UnlockSheetState, event: UnlockSheetEvent): UnlockSheetState {
  switch (event.type) {
    case "open":
      // A wait carries over: it's the hub's, not the sheet's.
      return { ...INITIAL_UNLOCK, waitUntil: state.waitUntil, message: state.waitUntil ? state.message : null };
    case "mode":
      if (state.step === "checking" || state.step === "recording") return state;
      return { ...state, mode: event.mode, step: "ready", phrase: event.mode === "phrase" ? state.phrase : null, message: state.waitUntil ? state.message : null };
    case "check":
      if (state.waitUntil !== null || state.step === "checking") return state;
      return { ...state, step: "checking", message: null };
    case "fetch":
      if (state.waitUntil !== null) return state;
      return { ...state, mode: "phrase", step: "fetching", message: null, phrase: null };
    case "phrase":
      return { ...state, mode: "phrase", step: "ready", phrase: event.phrase, message: null };
    case "record":
      if (!state.phrase || state.waitUntil !== null) return state;
      return { ...state, step: "recording", message: null };
    case "mic-failed":
      return { ...state, step: "ready", message: { tone: "error", text: event.text } };
    case "stopped":
      return state.step === "recording" ? { ...state, step: "ready" } : state;
    case "result": {
      const { result, now } = event;
      if (result.ok) return { ...state, step: "done", message: null, waitUntil: null };
      const text = failureText(result);
      if (result.kind === "wait") {
        return { ...state, step: "ready", message: { tone: "error", text }, waitUntil: now + result.retryAfter * 1000, phrase: null };
      }
      // A phrase is one try: whatever happened, the next needs new words.
      const phraseFailed = state.mode === "phrase";
      // The voice can't unlock here: back to the passcode, which always can.
      const toPasscode = result.kind === "not-owner" || result.kind === "unsure" || result.kind === "no-voice";
      return {
        ...state,
        step: "ready",
        mode: toPasscode ? "passcode" : state.mode,
        phrase: phraseFailed ? null : state.phrase,
        message: { tone: "error", text },
      };
    }
    case "tick":
      if (state.waitUntil === null) return state;
      if (event.now >= state.waitUntil) return { ...state, waitUntil: null, message: null };
      return { ...state, message: { tone: "error", text: waitText(state.waitUntil - event.now) } };
  }
}

// ---------- Talking to the hub ----------

type Fetch = typeof fetch;

async function send(fetcher: Fetch, path: string, init?: RequestInit): Promise<{ status: number; body: unknown; retryAfter: string | null }> {
  try {
    const res = await fetcher(path, { cache: "no-store", credentials: "same-origin", ...init });
    const body = res.status === 204 ? {} : await res.json().catch(() => ({}));
    return { status: res.status, body, retryAfter: res.headers.get("retry-after") };
  } catch {
    return { status: 0, body: {}, retryAfter: null };
  }
}

const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export type LockApi = ReturnType<typeof lockApi>;

export function lockApi(fetcher: Fetch = (...args) => fetch(...args)) {
  return {
    async state(): Promise<LockState | null> {
      const { status, body } = await send(fetcher, "/api/lock");
      return status === 200 ? readLock(body) : null;
    },
    async unlockWithPasscode(passcode: string): Promise<UnlockResult> {
      const { status, body, retryAfter } = await send(fetcher, "/api/lock/unlock", json({ passcode }));
      return unlockResultFrom(status, body, retryAfter);
    },
    /** New words to say, and (for a page with no session yet) the cookie they belong to. */
    async phrase(lang?: "en" | "jp"): Promise<{ ok: true; phrase: Phrase } | ({ ok: false } & UnlockFailure)> {
      const { status, body, retryAfter } = await send(fetcher, `/api/lock/phrase${lang ? `?lang=${lang}` : ""}`);
      const phrase = status === 200 ? readPhrase(body) : null;
      if (phrase) return { ok: true, phrase };
      const result = unlockResultFrom(status === 200 ? 500 : status, body, retryAfter);
      return result.ok ? { ok: false, kind: "failed" } : result;
    },
    async unlockWithPhrase(wav: Blob): Promise<UnlockResult> {
      const { status, body, retryAfter } = await send(fetcher, "/api/lock/unlock", { method: "POST", headers: { "content-type": "audio/wav" }, body: wav });
      return unlockResultFrom(status, body, retryAfter);
    },
    async lockNow(): Promise<LockState | null> {
      const { body } = await send(fetcher, "/api/lock/lock", { method: "POST" });
      return readLock(body);
    },
    /** Lock on or off, or the idle minutes. 423 says what it needs (an unlock or the passcode). */
    async settings(patch: { on?: boolean; idleMinutes?: number; passcode?: string }): Promise<{ ok: true; lock: LockState | null } | { ok: false; status: number; reason: string; result: UnlockResult }> {
      const { status, body, retryAfter } = await send(fetcher, "/api/lock/settings", { ...json(patch), method: "PATCH" });
      if (status === 200) return { ok: true, lock: readLock(body) };
      const reason = typeof record(body)?.reason === "string" ? String(record(body)!.reason) : "";
      return { ok: false, status, reason, result: unlockResultFrom(status, body, retryAfter) };
    },
    /** A new passcode, with the current one (or after a passcode unlock in the last few minutes). */
    async setPasscode(passcode: string, current?: string): Promise<{ ok: true; lock: LockState | null } | { ok: false; status: number; reason: string; result: UnlockResult }> {
      const { status, body, retryAfter } = await send(fetcher, "/api/lock/passcode", json(current === undefined ? { passcode } : { passcode, current }));
      if (status === 200) return { ok: true, lock: readLock(body) };
      const reason = typeof record(body)?.reason === "string" ? String(record(body)!.reason) : "";
      return { ok: false, status, reason, result: unlockResultFrom(status, body, retryAfter) };
    },
  };
}

// ---------- The page's lock: one store ----------

export type UnlockAsk = { why: string; seq: number };

export type LockStoreState = {
  lock: LockState | null;
  /** The unlock sheet is up, and why. */
  ask: UnlockAsk | null;
  /** Bumped on every unlock, so panels reload what they couldn't show. */
  unlocks: number;
};

/**
 * This page's lock: what the hub last said, the unlock sheet, and who is waiting on it. Panels read it with
 * useSyncExternalStore; requestUnlock resolves true once unlocked (to send again) or false when the sheet closes.
 */
export function createLockStore(deps: { api: LockApi; now?: () => number; setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (id: unknown) => void }) {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let state: LockStoreState = { lock: null, ask: null, unlocks: 0 };
  const listeners = new Set<() => void>();
  let waiting: Array<(unlocked: boolean) => void> = [];
  let timer: unknown = null;
  let seq = 0;

  const emit = () => {
    for (const listener of listeners) listener();
  };

  /** Read the lock again once this session's idle time runs out (the hub locks it then). */
  const schedule = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
    const until = state.lock?.unlocked && state.lock.on && state.lock.until ? Date.parse(state.lock.until) : NaN;
    if (!Number.isFinite(until)) return;
    // A little after, so the hub has locked it; never sooner than a few seconds.
    timer = setTimer(() => {
      timer = null;
      void store.refresh();
    }, Math.min(2 ** 31 - 1, Math.max(3000, until - now() + 1500)));
  };

  const store = {
    get: (): LockStoreState => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** What the hub says now; returns it. */
    set(lock: LockState | null) {
      if (!lock) return;
      const was = state.lock;
      const opened = isLocked(was) && !isLocked(lock);
      state = { ...state, lock, unlocks: opened ? state.unlocks + 1 : state.unlocks };
      if (!isLocked(lock) && state.ask) {
        // Unlocked (here, by voice in a turn, or by the Mac app): whoever waited sends again.
        state = { ...state, ask: null };
        const resolve = waiting;
        waiting = [];
        for (const done of resolve) done(true);
      }
      schedule();
      emit();
    },
    async refresh(): Promise<LockState | null> {
      const lock = await deps.api.state();
      if (lock) store.set(lock);
      return lock;
    },
    /** A 423 from any route: private things are locked for this session. */
    sawLocked(reason: LockReason) {
      if (reason === "passcode-needed") return;
      const lock = state.lock;
      if (lock && lock.on && !lock.unlocked) return;
      state = { ...state, lock: { ...(lock ?? { until: null, hasPasscode: true, idleMinutes: 10 }), on: reason === "locked" ? true : (lock?.on ?? true), unlocked: false, until: null } };
      schedule();
      emit();
      // The rest (idle minutes, whether there's a passcode) as the hub has it.
      void store.refresh();
    },
    /** Open the unlock sheet. Resolves true once unlocked, false if it's closed first. */
    requestUnlock(why = ""): Promise<boolean> {
      seq += 1;
      state = { ...state, ask: { why, seq } };
      emit();
      return new Promise((resolve) => waiting.push(resolve));
    },
    /** The sheet closed without unlocking. */
    dismiss() {
      if (!state.ask) return;
      state = { ...state, ask: null };
      const resolve = waiting;
      waiting = [];
      for (const done of resolve) done(false);
      emit();
    },
    /** Lock this session now. */
    async lockNow(): Promise<void> {
      const lock = await deps.api.lockNow();
      store.set(lock ?? (state.lock ? { ...state.lock, unlocked: false, until: null } : null));
    },
    dispose() {
      if (timer !== null) clearTimer(timer);
      timer = null;
      listeners.clear();
    },
  };
  return store;
}

export type LockStore = ReturnType<typeof createLockStore>;

/** The 423s of the routes that mean "private things are locked" (not a 423 a route gives for its own reasons). */
export function lockedResponse(url: string, status: number): boolean {
  if (status !== 423) return false;
  try {
    const path = new URL(url, "http://page.invalid").pathname;
    return path.startsWith("/api/");
  } catch {
    return false;
  }
}

/**
 * Every 423 the page meets tells the store, whichever panel asked: the lock shows at once, and the drawer
 * shows its locked state instead of an error. The response itself is untouched.
 */
export function installLockWatch(store: LockStore, target: { fetch: Fetch } = window): () => void {
  const original = target.fetch;
  const watched: Fetch = async (input, init) => {
    const res = await original.call(target, input, init);
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (lockedResponse(url, res.status)) {
      void res
        .clone()
        .json()
        .then((body: unknown) => store.sawLocked(reasonOf(body)), () => store.sawLocked("locked"));
    }
    return res;
  };
  target.fetch = watched;
  return () => {
    if (target.fetch === watched) target.fetch = original;
  };
}

let shared: LockStore | null = null;

/** The page's one lock store. */
export function pageLock(): LockStore {
  if (!shared) shared = createLockStore({ api: lockApi() });
  return shared;
}
