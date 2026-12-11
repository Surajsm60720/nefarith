import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  createLockStore,
  failureText,
  idleChoices,
  INITIAL_UNLOCK,
  installLockWatch,
  isLocked,
  lockApi,
  lockSignature,
  stageLockChanged,
  minutesText,
  readLock,
  reasonOf,
  unlockResultFrom,
  unlockStep,
  waitText,
  type LockState,
  type UnlockSheetState,
  readPhrase,
} from "./lock.ts";

const LOCKED: LockState = { on: true, unlocked: false, until: null, hasPasscode: true, idleMinutes: 10 };
const OPEN: LockState = { on: true, unlocked: true, until: "2026-12-11T10:00:00.000Z", hasPasscode: true, idleMinutes: 10 };

/** A fetch that answers from a script and remembers what it was asked. */
function fakeFetch(answer: (url: string, init?: RequestInit) => { status: number; body?: unknown; headers?: Record<string, string> }) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    const { status, body, headers } = answer(url, init);
    return new Response(status === 204 ? null : JSON.stringify(body ?? {}), { status, headers: { "content-type": "application/json", ...headers } });
  }) as typeof fetch;
  return { fetcher, calls };
}

describe("reading the lock", () => {
  it("reads {lock} or the lock itself, and says when private things are hidden", () => {
    assert.deepEqual(readLock({ lock: { ...LOCKED, idleMinutes: 5 } }), { ...LOCKED, idleMinutes: 5 });
    assert.deepEqual(readLock(OPEN), OPEN);
    assert.equal(readLock({ error: "locked" }), null);
    assert.equal(isLocked(LOCKED), true);
    assert.equal(isLocked(OPEN), false);
    assert.equal(isLocked({ ...LOCKED, on: false }), false);
    assert.equal(isLocked(null), false);
  });

  it("knows a 423's reason", () => {
    assert.equal(reasonOf({ error: "locked", reason: "locked" }), "locked");
    assert.equal(reasonOf({ error: "locked", reason: "unlock-needed" }), "unlock-needed");
    assert.equal(reasonOf({ error: "locked", reason: "passcode-needed" }), "passcode-needed");
    assert.equal(reasonOf(null), "locked");
  });

  it("says times the way the Mac pane does", () => {
    assert.equal(minutesText(1), "1 minute");
    assert.equal(minutesText(10), "10 minutes");
    assert.equal(minutesText(60), "1 hour");
    assert.equal(minutesText(240), "4 hours");
    assert.deepEqual(idleChoices(10), [1, 5, 10, 15, 30, 60, 120, 240]);
    assert.deepEqual(idleChoices(7), [1, 5, 7, 10, 15, 30, 60, 120, 240]);
    assert.equal(waitText(60_000), "Too many tries. Try again in 1 minute.");
    assert.equal(waitText(299_000), "Too many tries. Try again in 5 minutes.");
    assert.equal(waitText(12_000), "Too many tries. Try again in 12 seconds.");
  });
});

describe("what an unlock came back as", () => {
  it("reads success, wrong tries, waits and the phrase's failures", () => {
    assert.deepEqual(unlockResultFrom(200, { lock: OPEN }), { ok: true, lock: OPEN });
    assert.deepEqual(unlockResultFrom(401, { reason: "wrong", triesLeft: 2 }), { ok: false, kind: "wrong", triesLeft: 2 });
    assert.deepEqual(unlockResultFrom(429, { reason: "wait", retryAfter: 300 }), { ok: false, kind: "wait", retryAfter: 300 });
    assert.deepEqual(unlockResultFrom(429, {}, "90"), { ok: false, kind: "wait", retryAfter: 90 });
    assert.equal((unlockResultFrom(401, { reason: "not-owner", error: "x" }) as { kind: string }).kind, "not-owner");
    assert.equal((unlockResultFrom(409, { reason: "no-phrase" }) as { kind: string }).kind, "no-phrase");
    assert.equal((unlockResultFrom(0, {}) as { kind: string }).kind, "offline");
    assert.equal((unlockResultFrom(500, { error: "boom" }) as { kind: string }).kind, "failed");
  });

  it("puts it in the owner's words", () => {
    assert.equal(failureText({ kind: "wrong", triesLeft: 2 }), "That passcode isn't right. 2 tries left before a wait.");
    assert.equal(failureText({ kind: "wrong", triesLeft: 1 }), "That passcode isn't right. 1 try left before a wait.");
    assert.equal(failureText({ kind: "not-owner" }), "That didn't sound like you. Use your passcode.");
    assert.equal(failureText({ kind: "wait", retryAfter: 60 }), "Too many tries. Try again in 1 minute.");
  });
});

describe("the unlock sheet's steps", () => {
  const run = (events: Parameters<typeof unlockStep>[1][], from: UnlockSheetState = INITIAL_UNLOCK) => events.reduce(unlockStep, from);

  it("checks a passcode, and a wrong one says how many tries are left", () => {
    const checking = run([{ type: "open" }, { type: "check" }]);
    assert.equal(checking.step, "checking");
    // A second press while checking does nothing.
    assert.equal(unlockStep(checking, { type: "check" }), checking);
    const wrong = unlockStep(checking, { type: "result", result: { ok: false, kind: "wrong", triesLeft: 3 }, now: 0 });
    assert.equal(wrong.step, "ready");
    assert.deepEqual(wrong.message, { tone: "error", text: "That passcode isn't right. 3 tries left before a wait." });
  });

  it("waits out too many tries, counting down, then lets you try again", () => {
    const waiting = run([{ type: "check" }, { type: "result", result: { ok: false, kind: "wait", retryAfter: 120 }, now: 1000 }]);
    assert.equal(waiting.waitUntil, 121_000);
    assert.equal(waiting.message?.text, "Too many tries. Try again in 2 minutes.");
    // Nothing is tried meanwhile.
    assert.equal(unlockStep(waiting, { type: "check" }), waiting);
    assert.equal(unlockStep(waiting, { type: "fetch" }), waiting);
    const later = unlockStep(waiting, { type: "tick", now: 100_000 });
    assert.equal(later.message?.text, "Too many tries. Try again in 21 seconds.");
    const over = unlockStep(later, { type: "tick", now: 121_000 });
    assert.equal(over.waitUntil, null);
    assert.equal(over.message, null);
    // Closing and opening again keeps the wait: it's the hub's.
    assert.equal(unlockStep(waiting, { type: "open" }).waitUntil, 121_000);
  });

  it("says the words: fetch, record, check; a voice that isn't yours goes back to the passcode", () => {
    const phrase = { text: "amber river", lang: "en" as const, expiresAt: 60_000 };
    const recording = run([{ type: "fetch" }, { type: "phrase", phrase }, { type: "record" }]);
    assert.equal(recording.mode, "phrase");
    assert.equal(recording.step, "recording");
    const notYou = run([{ type: "check" }, { type: "result", result: { ok: false, kind: "not-owner" }, now: 0 }], recording);
    assert.equal(notYou.mode, "passcode");
    assert.equal(notYou.phrase, null);
    assert.equal(notYou.message?.text, "That didn't sound like you. Use your passcode.");
  });

  it("words that didn't match need new words; a mic that didn't open says why", () => {
    const phrase = { text: "amber river", lang: "en" as const, expiresAt: 60_000 };
    const misheard = run([{ type: "phrase", phrase }, { type: "record" }, { type: "check" }, { type: "result", result: { ok: false, kind: "not-heard" }, now: 0 }]);
    assert.equal(misheard.mode, "phrase");
    assert.equal(misheard.phrase, null);
    const noMic = run([{ type: "phrase", phrase }, { type: "record" }, { type: "mic-failed", text: "The mic is blocked." }]);
    assert.equal(noMic.step, "ready");
    assert.equal(noMic.message?.text, "The mic is blocked.");
    assert.equal(run([{ type: "phrase", phrase }, { type: "record" }, { type: "stopped" }]).step, "ready");
  });

  it("finishes on success", () => {
    const done = run([{ type: "check" }, { type: "result", result: { ok: true, lock: OPEN }, now: 0 }]);
    assert.equal(done.step, "done");
  });
});

describe("the page's lock store", () => {
  const manual = () => {
    const timers: { fn: () => void; ms: number }[] = [];
    return { timers, setTimer: (fn: () => void, ms: number) => timers.push({ fn, ms }), clearTimer: () => undefined };
  };

  it("a 423 marks this session locked and reads the rest from the hub", async () => {
    const { fetcher } = fakeFetch(() => ({ status: 200, body: { lock: { ...LOCKED, idleMinutes: 15 } } }));
    const store = createLockStore({ api: lockApi(fetcher), ...manual() });
    store.sawLocked("locked");
    assert.equal(isLocked(store.get().lock), true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(store.get().lock?.idleMinutes, 15);
    // "Enter your passcode" for one change isn't the session being locked.
    const other = createLockStore({ api: lockApi(fetcher), ...manual() });
    other.set(OPEN);
    other.sawLocked("passcode-needed");
    assert.equal(isLocked(other.get().lock), false);
  });

  it("asking to unlock opens the sheet; unlocking answers true and tells panels to reload", async () => {
    const store = createLockStore({ api: lockApi(fakeFetch(() => ({ status: 200, body: {} })).fetcher), ...manual() });
    store.set(LOCKED);
    const asked = store.requestUnlock("Unlock to open this chat.");
    assert.equal(store.get().ask?.why, "Unlock to open this chat.");
    store.set(OPEN);
    assert.equal(await asked, true);
    assert.equal(store.get().ask, null);
    assert.equal(store.get().unlocks, 1);
  });

  it("closing the sheet answers false", async () => {
    const store = createLockStore({ api: lockApi(fakeFetch(() => ({ status: 200, body: {} })).fetcher), ...manual() });
    store.set(LOCKED);
    const asked = store.requestUnlock();
    store.dismiss();
    assert.equal(await asked, false);
    assert.equal(store.get().unlocks, 0);
  });

  it("reads the lock again when the idle time runs out", () => {
    const clock = manual();
    const store = createLockStore({ api: lockApi(fakeFetch(() => ({ status: 200, body: { lock: LOCKED } })).fetcher), now: () => Date.parse(OPEN.until!) - 60_000, ...clock });
    store.set(OPEN);
    assert.equal(clock.timers.length, 1);
    assert.equal(clock.timers[0]!.ms, 61_500);
  });

  it("hears about every 423 the page gets, and leaves the response alone", async () => {
    const store = createLockStore({ api: lockApi(fakeFetch(() => ({ status: 200, body: { lock: LOCKED } })).fetcher), ...manual() });
    const target = { fetch: fakeFetch((url) => (url.startsWith("/api/memories") ? { status: 423, body: { error: "locked", reason: "locked" } } : { status: 200, body: {} })).fetcher };
    const undo = installLockWatch(store, target);
    const ok = await target.fetch("/api/settings");
    assert.equal(ok.status, 200);
    assert.equal(store.get().lock, null);
    const res = await target.fetch("/api/memories");
    assert.equal(res.status, 423);
    assert.deepEqual(await res.json(), { error: "locked", reason: "locked" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(isLocked(store.get().lock), true);
    undo();
  });
});

describe("talking to the hub", () => {
  it("sends the passcode as JSON and the words as a WAV, with this page's cookie", async () => {
    const { fetcher, calls } = fakeFetch((url) =>
      url.startsWith("/api/lock/phrase") ? { status: 200, body: { phrase: "amber river", lang: "en", expiresAt: "2026-12-11T10:01:00.000Z" } } : { status: 401, body: { reason: "wrong", triesLeft: 4 } },
    );
    const api = lockApi(fetcher);
    assert.deepEqual(await api.unlockWithPasscode("1234"), { ok: false, kind: "wrong", triesLeft: 4 });
    assert.equal(calls[0]!.url, "/api/lock/unlock");
    assert.equal(calls[0]!.init?.credentials, "same-origin");
    assert.equal(calls[0]!.init?.body, JSON.stringify({ passcode: "1234" }));
    const phrase = await api.phrase();
    assert.ok(phrase.ok && phrase.phrase.text === "amber river");
    assert.equal(calls[1]!.url, "/api/lock/phrase", "English by default: no lang asked for");
    assert.equal(phrase.ok && phrase.phrase.reading, undefined);
    await api.unlockWithPhrase(new Blob(["RIFF"], { type: "audio/wav" }));
    assert.equal((calls[2]!.init?.headers as Record<string, string>)["content-type"], "audio/wav");
    assert.equal(calls[2]!.init?.credentials, "same-origin");
  });

  it("says when turning the lock off needs the passcode", async () => {
    const { fetcher, calls } = fakeFetch(() => ({ status: 423, body: { error: "locked", reason: "passcode-needed" } }));
    const answer = await lockApi(fetcher).settings({ on: false });
    assert.equal(answer.ok, false);
    assert.equal(!answer.ok && answer.reason, "passcode-needed");
    assert.equal(calls[0]!.init?.method, "PATCH");
  });

  it("Japanese words come with their romaji", () => {
    const phrase = readPhrase({ phrase: "さくら つき", reading: "sakura tsuki", lang: "jp", expiresAt: "2026-12-11T10:01:00.000Z" });
    assert.equal(phrase?.lang, "jp");
    assert.equal(phrase?.reading, "sakura tsuki");
    assert.equal(readPhrase({ phrase: "amber river", reading: "  ", lang: "en" })?.reading, undefined);
  });

  it("no voice set up: the words can't be asked for", async () => {
    const { fetcher } = fakeFetch(() => ({ status: 409, body: { reason: "no-voice", error: "Record your voice in Settings first." } }));
    const answer = await lockApi(fetcher).phrase();
    assert.equal(!answer.ok && answer.kind, "no-voice");
  });
});

describe("telling the Mac app the stage's lock changed", () => {
  const on = lockSignature({ on: true, unlocked: false });
  const open = lockSignature({ on: true, unlocked: true });

  it("tells it when the stage unlocked or locked itself", () => {
    assert.equal(stageLockChanged(on, open, null), true);
    assert.equal(stageLockChanged(open, on, null), true);
  });

  it("not on the first reading, nor with no change", () => {
    assert.equal(stageLockChanged(null, open, null), false);
    assert.equal(stageLockChanged(open, open, null), false);
    assert.equal(lockSignature(null), null);
  });

  it("not for a change the app itself just announced", () => {
    assert.equal(stageLockChanged(on, open, open), false);
  });
});
