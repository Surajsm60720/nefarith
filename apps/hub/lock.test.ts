import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";
import {
  BACKOFF_MINUTES,
  createLock,
  createLockStore,
  DEFAULT_IDLE_MINUTES,
  FREE_TRIES,
  hashPasscode,
  lockedReminder,
  makePhrase,
  passcodeMatches,
  phraseHeard,
  PHRASE_EXTRA_CHARS_JP,
  PHRASE_EXTRA_WORDS,
  PHRASE_MS,
  type Session,
} from "./lock.ts";

const mac: Session = { key: "mac", kind: "mac", deviceKind: "mac" };
const phone: Session = { key: "device:p1", kind: "device", deviceKind: "iphone" };

describe("passcode hashing", () => {
  it("stores only a salted scrypt hash and checks it", async () => {
    const hash = await hashPasscode("4821");
    assert.match(hash, /^scrypt\$16384\$8\$1\$/);
    assert.ok(!hash.includes("4821"));
    assert.notEqual(hash, await hashPasscode("4821"));
    assert.equal(await passcodeMatches("4821", hash), true);
    assert.equal(await passcodeMatches("4822", hash), false);
  });
});

describe("attempts and waits", () => {
  it("allows five tries, then growing waits, kept across a restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nef-lock-"));
    const file = join(dir, "lock.sqlite");
    let clock = Date.parse("2026-12-11T10:00:00Z");
    try {
      const first = createLock({ store: createLockStore(new DatabaseSync(file)), now: () => clock });
      await first.setPasscode("2468");
      for (let i = 1; i < FREE_TRIES; i += 1) {
        const result = await first.checkPasscode("0000");
        assert.deepEqual(result, { ok: false, reason: "wrong", triesLeft: FREE_TRIES - i });
      }
      const fifth = await first.checkPasscode("0000");
      assert.equal(fifth.ok === false && fifth.reason, "wait");
      assert.equal(fifth.ok === false && fifth.retryAfterMs, BACKOFF_MINUTES[0] * 60_000);

      // The hub restarts: the count and the wait are still there.
      const second = createLock({ store: createLockStore(new DatabaseSync(file)), now: () => clock });
      const during = await second.checkPasscode("2468");
      assert.equal(during.ok === false && during.reason, "wait");
      clock += BACKOFF_MINUTES[0] * 60_000 + 1;
      const sixth = await second.checkPasscode("1111");
      assert.equal(sixth.ok === false && sixth.retryAfterMs, BACKOFF_MINUTES[1] * 60_000);
      clock += BACKOFF_MINUTES[1] * 60_000 + 1;
      assert.deepEqual(await second.checkPasscode("2468"), { ok: true });
      // A right one clears the count.
      assert.deepEqual(await second.checkPasscode("9999"), { ok: false, reason: "wrong", triesLeft: FREE_TRIES - 1 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("concurrent guesses", () => {
  it("are checked one at a time: 40 at once, the right one 30th, only 5 are tried before the wait", async () => {
    const store = createLockStore(new DatabaseSync(":memory:"));
    const lock = createLock({ store });
    await lock.setPasscode("7351");
    const codes = Array.from({ length: 40 }, (_, i) => (i === 30 ? "7351" : String(1000 + i)));
    const results = await Promise.all(codes.map((code) => lock.checkPasscode(code)));
    const wrong = results.filter((result) => !result.ok && result.reason === "wrong").length;
    const waits = results.filter((result) => !result.ok && result.reason === "wait").length;
    assert.equal(wrong, FREE_TRIES - 1);
    assert.equal(waits, 40 - (FREE_TRIES - 1));
    assert.deepEqual(results[30], { ok: false, reason: "wait", retryAfterMs: results[30]!.ok ? 0 : results[30]!.retryAfterMs });
    assert.equal(store.failures(), FREE_TRIES);
  });

  it("count a try before the hash, and a right one still clears it", async () => {
    const store = createLockStore(new DatabaseSync(":memory:"));
    const lock = createLock({ store });
    await lock.setPasscode("7351");
    const pending = lock.checkPasscode("0000");
    // The hash takes a while; the try is already counted (a hub killed mid-hash still has it).
    await new Promise((done) => setImmediate(done));
    assert.equal(store.failures(), 1);
    await pending;
    assert.deepEqual(await lock.checkPasscode("7351"), { ok: true });
    assert.equal(store.failures(), 0);
  });

  it("a failed voice unlock uses up a try too, and waits apply to it", () => {
    const store = createLockStore(new DatabaseSync(":memory:"));
    const lock = createLock({ store });
    for (let i = 1; i < FREE_TRIES; i += 1) assert.equal(lock.recordVoiceFailure().triesLeft, FREE_TRIES - i);
    assert.ok((lock.recordVoiceFailure().retryAfterMs ?? 0) > 0);
    assert.ok(lock.waitMs() > 0);
  });
});

describe("sessions", () => {
  it("unlocks per session, times out when idle, and knows a fresh passcode", () => {
    let clock = 0;
    const lock = createLock({ store: createLockStore(new DatabaseSync(":memory:")), now: () => clock });
    lock.setOn(true);
    assert.equal(lock.privateOk("mac"), false);
    lock.unlock(mac, "passcode");
    assert.equal(lock.privateOk("mac"), true);
    assert.equal(lock.privateOk(phone.key), false);
    assert.equal(lock.freshPasscode("mac"), true);
    clock = 6 * 60_000;
    assert.equal(lock.freshPasscode("mac"), false);
    lock.touch("mac");
    clock += DEFAULT_IDLE_MINUTES * 60_000 - 1;
    assert.equal(lock.isUnlocked("mac"), true);
    clock += 2;
    assert.equal(lock.isUnlocked("mac"), false);
    // Touch ID unlocks but isn't a fresh passcode.
    lock.unlock(mac, "biometric");
    assert.equal(lock.freshPasscode("mac"), false);
    assert.equal(lock.unlockedWithPasscode("mac"), false);
    // The lock off: everyone sees everything.
    lock.setOn(false);
    assert.equal(lock.privateOk(phone.key), true);
  });

  it("gives an anonymous local caller a browser session on unlock", () => {
    const lock = createLock({ store: createLockStore(new DatabaseSync(":memory:")) });
    const after = lock.unlock({ key: "local", kind: "local", deviceKind: "browser" }, "passcode");
    assert.equal(after.kind, "browser");
    assert.ok(after.cookie && after.cookie.length >= 30);
    assert.equal(lock.isUnlocked(after.key), true);
    assert.equal(lock.isUnlocked("local"), false);
  });

  it("ties the Mac app's stage to the Mac app: it locks and times out with it, and each unlock replaces it", () => {
    let clock = 0;
    const lock = createLock({ store: createLockStore(new DatabaseSync(":memory:")), now: () => clock });
    lock.setOn(true);
    lock.unlock(mac, "biometric");
    const stage = lock.unlockStage();
    assert.equal(lock.isUnlocked(stage.key), true);
    // A new Mac unlock: a new stage; the old one no longer works.
    const next = lock.unlockStage();
    assert.equal(lock.isUnlocked(stage.key), false);
    assert.equal(lock.isUnlocked(next.key), true);
    // Locking the Mac app locks its stage.
    lock.lockSession(mac);
    assert.equal(lock.isUnlocked(next.key), false);

    // The stage's activity counts as the Mac app's, never beyond it: they time out together.
    lock.unlock(mac, "biometric");
    const third = lock.unlockStage();
    clock += DEFAULT_IDLE_MINUTES * 60_000 - 1000;
    lock.touch(third.key);
    clock += DEFAULT_IDLE_MINUTES * 60_000 - 1000;
    assert.equal(lock.isUnlocked("mac"), true);
    assert.equal(lock.until(third.key), lock.until("mac"));
    clock += DEFAULT_IDLE_MINUTES * 60_000;
    assert.equal(lock.isUnlocked(third.key), false);
    assert.equal(lock.isUnlocked("mac"), false);
    // Locking from the stage locks the Mac app too.
    lock.unlock(mac, "biometric");
    const fourth = lock.unlockStage();
    lock.lockSession(fourth);
    assert.equal(lock.isUnlocked("mac"), false);
  });
});

describe("unlock phrases", () => {
  it("are two different words, heard in a transcript, one try, for a minute", () => {
    let clock = 0;
    const lock = createLock({ store: createLockStore(new DatabaseSync(":memory:")), now: () => clock });
    const { phrase } = lock.issuePhrase(mac, "en");
    const [a, b] = phrase.split(" ");
    assert.ok(a && b && a !== b);
    assert.equal(lock.phraseMatches("mac", `ok ${a}`), false);
    assert.equal(lock.phraseMatches("mac", `${a.toUpperCase()}, ${b}!`), true);
    assert.equal(lock.takePhrase("mac", "something else"), "not-heard");
    assert.equal(lock.takePhrase("mac", `${a} ${b}`), "none");

    lock.issuePhrase(mac, "en");
    clock += PHRASE_MS + 1;
    assert.equal(lock.phrasePending("mac"), false);
  });

  it("hears Japanese in kana, katakana or kanji", () => {
    const phrase = { lang: "jp" as const, words: [["さくら", "桜"], ["ねこ", "猫"]] };
    assert.equal(phraseHeard(phrase, "サクラ、ネコ"), true);
    assert.equal(phraseHeard(phrase, "桜猫"), true);
    assert.equal(phraseHeard(phrase, "桜だけ"), false);
    // Said joined with と, as the phrase now reads.
    assert.equal(phraseHeard({ ...phrase, text: "さくら と ねこ" }, "桜と猫。"), true);
    assert.match(makePhrase("jp", 0).text, /^\S+ と \S+$/);
    // A Japanese phrase comes with its romaji, word for word; an English one needs none.
    const jp = makePhrase("jp", 0);
    assert.match(jp.reading ?? "", /^[a-zōū]+ to [a-zōū]+$/);
    assert.equal(makePhrase("en", 0).reading, undefined);
    // Buried in a long ramble: doesn't count.
    assert.equal(phraseHeard({ ...phrase, text: "さくら ねこ" }, `さくらねこ${"あ".repeat(PHRASE_EXTRA_CHARS_JP + 1)}`), false);
  });

  it("don't count among more than a few other words", () => {
    const phrase = { lang: "en" as const, words: [["amber"], ["otter"]] };
    assert.equal(phraseHeard(phrase, "um okay amber otter"), true);
    const filler = Array.from({ length: PHRASE_EXTRA_WORDS }, () => "la").join(" ");
    assert.equal(phraseHeard(phrase, `${filler} amber otter`), true);
    assert.equal(phraseHeard(phrase, `${filler} la amber otter`), false);
  });
});

describe("locked reminders", () => {
  it("say there's a reminder, not what it is", () => {
    const shown = lockedReminder({ id: 3, text: "Call the bank about the loan", line: "Time to call the bank about the loan.", dueAt: "x" });
    assert.deepEqual(shown, { id: 3, text: "", line: "You have a reminder.", dueAt: "x", locked: true });
    assert.equal(lockedReminder({ text: "x", line: "y" }, "jp").line, "リマインダーがあります。");
  });
});

describe("the lock guard's idle clock", () => {
  it("counts the owner using the app, not the Mac's background traffic", async () => {
    const { default: Fastify } = await import("fastify");
    const { registerLockGuard } = await import("./voice-lock-routes.ts");
    let clock = 0;
    const lock = createLock({ store: createLockStore(new DatabaseSync(":memory:")), now: () => clock });
    lock.setOn(true);
    const app = Fastify();
    registerLockGuard(app, { lock });
    app.post("/api/mac/now-playing", async () => ({ ok: true }));
    app.get("/api/memories", async () => ({ memories: [] }));
    await app.ready();
    const asMac = { "x-nef-client": "macos" };
    lock.unlock(mac, "passcode");
    const key = mac.key;
    // Background pushes every minute for longer than the idle time: still locks.
    for (let minute = 1; minute <= DEFAULT_IDLE_MINUTES + 1; minute++) {
      clock = minute * 60_000;
      await app.inject({ method: "POST", url: "/api/mac/now-playing", headers: asMac, payload: {} });
    }
    assert.equal(lock.isUnlocked(key), false);
    // Real use keeps it open.
    lock.unlock(mac, "passcode");
    for (let minute = 1; minute <= DEFAULT_IDLE_MINUTES + 1; minute++) {
      clock += 60_000;
      assert.equal((await app.inject({ method: "GET", url: "/api/memories", headers: asMac })).statusCode, 200);
    }
    assert.equal(lock.isUnlocked(key), true);
    await app.close();
  });
});
