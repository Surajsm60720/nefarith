import { randomBytes, randomInt, scrypt as scryptCallback, timingSafeEqual, type ScryptOptions } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyRequest } from "fastify";
import { fromNativeClient } from "./connectors/routes.ts";
import { isLocalRequest } from "./devices.ts";
import type { DeviceKind } from "./voice-id.ts";

/**
 * "Lock memories and reminders" (docs/apps/ARCHITECTURE.md, "Knowing your voice, the lock, and interrupting").
 *
 * A privacy screen against people in the room, not against malware on this Mac: the database is
 * plain SQLite and calls from this machine are trusted. The passcode is the real lock; a voice
 * unlock needs the owner's voice saying a fresh phrase this hub just issued to that device.
 *
 * Unlocked is per session: the Mac app, a linked device (by its token), or a browser on this Mac
 * (an HttpOnly cookie issued on unlock). Sessions live in memory: a hub restart locks everything.
 */

export const PASSCODE = /^\d{4,8}$/;
/** Tries before the waits start, and the waits after each further wrong one. */
export const FREE_TRIES = 5;
export const BACKOFF_MINUTES = [1, 5, 15, 60] as const;
export const DEFAULT_IDLE_MINUTES = 10;
/** Turning the lock off or changing the passcode needs the passcode this recently. */
export const FRESH_PASSCODE_MS = 5 * 60_000;
export const PHRASE_MS = 60_000;
/** A phrase said in a longer clip than this, or among more than this many other words, doesn't count. */
export const PHRASE_MAX_SECONDS = 8;
export const PHRASE_EXTRA_WORDS = 6;
/** Japanese has no spaces: this many characters beyond the phrase's own. */
export const PHRASE_EXTRA_CHARS_JP = 12;
/**
 * The unlock cookie: HttpOnly, SameSite=Strict, host-only (no Domain, so only the host that set it gets it
 * back: 127.0.0.1 and localhost are separate), Path=/ so the stage page and /api both carry it.
 */
export const UNLOCK_COOKIE = "nef_unlock";
/** Browser ids kept at once (unlocked or waiting on a phrase); the oldest go first. */
const MAX_BROWSERS = 256;

export type SessionKind = "mac" | "device" | "browser" | "local";
export type Session = { key: string; kind: SessionKind; deviceKind: DeviceKind; cookie?: string };
export type UnlockMethod = "passcode" | "voice" | "biometric";

const SCRYPT = { N: 16_384, r: 8, p: 1, keylen: 32 } as const;

function scrypt(password: string, salt: Buffer, keylen: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((done, fail) => scryptCallback(password, salt, keylen, options, (error, key) => (error ? fail(error) : done(key))));
}

export async function hashPasscode(code: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(code, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function passcodeMatches(code: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const key = await scrypt(code, Buffer.from(salt, "base64"), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/** The lock's lasting state, in the hub's database. The passcode only ever as a scrypt hash. */
export function createLockStore(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS lock_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  const get = (key: string) => (db.prepare(`SELECT value FROM lock_state WHERE key = ?`).get(key) as { value: string } | undefined)?.value ?? null;
  const set = (key: string, value: string | null) => {
    if (value === null) db.prepare(`DELETE FROM lock_state WHERE key = ?`).run(key);
    else db.prepare(`INSERT INTO lock_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value);
  };
  return {
    passcodeHash: () => get("passcode"),
    setPasscodeHash: (hash: string | null) => set("passcode", hash),
    on: () => get("on") === "1",
    setOn: (on: boolean) => set("on", on ? "1" : "0"),
    idleMinutes: () => {
      const value = Number(get("idle_minutes"));
      return Number.isInteger(value) && value > 0 ? value : DEFAULT_IDLE_MINUTES;
    },
    setIdleMinutes: (minutes: number) => set("idle_minutes", String(minutes)),
    /** Wrong passcodes in a row, hub-wide, kept across restarts. */
    failures: () => Number(get("failures") ?? 0) || 0,
    blockedUntil: () => {
      const value = get("blocked_until");
      return value ? Date.parse(value) : 0;
    },
    recordFailure(nowMs: number): { failures: number; blockedUntil: number } {
      const failures = this.failures() + 1;
      set("failures", String(failures));
      let blockedUntil = 0;
      if (failures >= FREE_TRIES) {
        const minutes = BACKOFF_MINUTES[Math.min(failures - FREE_TRIES, BACKOFF_MINUTES.length - 1)]!;
        blockedUntil = nowMs + minutes * 60_000;
        set("blocked_until", new Date(blockedUntil).toISOString());
      }
      return { failures, blockedUntil };
    },
    clearFailures() {
      set("failures", null);
      set("blocked_until", null);
    },
  };
}

export type LockStore = ReturnType<typeof createLockStore>;

/** Two short words to say, per reply language: easy to hear, hard to guess within a minute. */
const EN_WORDS = [
  "amber", "anchor", "apple", "arrow", "autumn", "bamboo", "banjo", "basil", "beacon", "berry", "biscuit", "blossom",
  "bridge", "bronze", "cactus", "candle", "canyon", "carrot", "castle", "cedar", "cherry", "cinnamon", "clover", "cobalt",
  "comet", "copper", "coral", "cricket", "crystal", "dolphin", "dragon", "falcon", "feather", "forest", "garden", "ginger",
  "glacier", "harbor", "hazel", "honey", "island", "jasmine", "jungle", "kettle", "lantern", "lemon", "lily", "magnet",
  "maple", "marble", "meadow", "mango", "meteor", "mirror", "nutmeg", "ocean", "olive", "orchid", "otter", "panda",
  "parrot", "pebble", "pepper", "pillow", "planet", "pumpkin", "rabbit", "raven", "river", "rocket", "saddle", "salmon",
  "silver", "sparrow", "spider", "sunset", "thunder", "tiger", "tulip", "velvet", "violin", "walnut", "willow", "window",
];
/** Japanese words, with how to read them (Hepburn romaji, shown under the word) and the spellings a transcript may use (katakana is matched as hiragana). */
const JP_WORDS: { say: string; read: string; match: string[] }[] = [
  { say: "りんご", read: "ringo", match: ["りんご", "林檎"] },
  { say: "さくら", read: "sakura", match: ["さくら", "桜"] },
  { say: "うみ", read: "umi", match: ["うみ", "海"] },
  { say: "やま", read: "yama", match: ["やま", "山"] },
  { say: "そら", read: "sora", match: ["そら", "空"] },
  { say: "ほし", read: "hoshi", match: ["ほし", "星"] },
  { say: "つき", read: "tsuki", match: ["つき", "月"] },
  { say: "かぜ", read: "kaze", match: ["かぜ", "風"] },
  { say: "はな", read: "hana", match: ["はな", "花"] },
  { say: "ねこ", read: "neko", match: ["ねこ", "猫"] },
  { say: "いぬ", read: "inu", match: ["いぬ", "犬"] },
  { say: "とり", read: "tori", match: ["とり", "鳥"] },
  { say: "くも", read: "kumo", match: ["くも", "雲", "蜘蛛"] },
  { say: "かわ", read: "kawa", match: ["かわ", "川"] },
  { say: "もり", read: "mori", match: ["もり", "森"] },
  { say: "ゆき", read: "yuki", match: ["ゆき", "雪"] },
  { say: "あめ", read: "ame", match: ["あめ", "雨", "飴"] },
  { say: "みかん", read: "mikan", match: ["みかん", "蜜柑"] },
  { say: "たまご", read: "tamago", match: ["たまご", "卵", "玉子"] },
  { say: "かがみ", read: "kagami", match: ["かがみ", "鏡"] },
  { say: "まくら", read: "makura", match: ["まくら", "枕"] },
  { say: "ぶどう", read: "budō", match: ["ぶどう", "葡萄"] },
  { say: "めがね", read: "megane", match: ["めがね", "眼鏡"] },
  { say: "ひこうき", read: "hikōki", match: ["ひこうき", "飛行機"] },
  { say: "たいよう", read: "taiyō", match: ["たいよう", "太陽"] },
  { say: "にじ", read: "niji", match: ["にじ", "虹"] },
  { say: "こおり", read: "kōri", match: ["こおり", "氷"] },
  { say: "かえる", read: "kaeru", match: ["かえる", "蛙"] },
  { say: "うさぎ", read: "usagi", match: ["うさぎ", "兎"] },
  { say: "きつね", read: "kitsune", match: ["きつね", "狐"] },
];

const toHiragana = (text: string) => text.replace(/[ァ-ヶ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0x60));
const plain = (text: string) => toHiragana(text.normalize("NFKC").toLowerCase()).replace(/[^\p{L}\p{N}]+/gu, " ");

type Phrase = { text: string; lang: "en" | "jp"; words: string[][]; expires: number; reading?: string };

export function makePhrase(lang: "en" | "jp", nowMs: number): Phrase {
  if (lang === "jp") {
    const first = randomInt(JP_WORDS.length);
    let second = randomInt(JP_WORDS.length - 1);
    if (second >= first) second += 1;
    const pick = [JP_WORDS[first]!, JP_WORDS[second]!];
    // Joined with と ("A and B"): said as one phrase, the recogniser keeps the words apart; without it, it
    // fuses them (かがみ いぬ came back as カガミング).
    return { text: pick.map((word) => word.say).join(" と "), reading: pick.map((word) => word.read).join(" to "), lang, words: pick.map((word) => word.match.map(toHiragana)), expires: nowMs + PHRASE_MS };
  }
  const first = randomInt(EN_WORDS.length);
  let second = randomInt(EN_WORDS.length - 1);
  if (second >= first) second += 1;
  const pick = [EN_WORDS[first]!, EN_WORDS[second]!];
  return { text: pick.join(" "), lang, words: pick.map((word) => [word]), expires: nowMs + PHRASE_MS };
}

/**
 * Both words heard, in the transcript (whole words in English, anywhere in Japanese), and not buried in a
 * long one: at most PHRASE_EXTRA_WORDS other words (PHRASE_EXTRA_CHARS_JP characters in Japanese), so a
 * guest can't just talk for a minute hoping the words come up.
 */
export function phraseHeard(phrase: Pick<Phrase, "lang" | "words"> & { text?: string }, transcript: string): boolean {
  const heard = plain(transcript);
  if (phrase.lang === "en") {
    const list = heard.split(" ").filter(Boolean);
    if (list.length > phrase.words.length + PHRASE_EXTRA_WORDS) return false;
    const words = new Set(list);
    return phrase.words.every((spellings) => spellings.some((word) => words.has(word)));
  }
  const joined = heard.replace(/\s+/g, "");
  const own = (phrase.text ?? phrase.words.map((spellings) => spellings[0] ?? "").join("")).replace(/\s+/g, "").length;
  if (joined.length > own + PHRASE_EXTRA_CHARS_JP) return false;
  return phrase.words.every((spellings) => spellings.some((word) => joined.includes(word)));
}

function cookieValue(request: Pick<FastifyRequest, "headers">, name: string): string | null {
  const cookie = request.headers.cookie;
  if (typeof cookie !== "string") return null;
  for (const part of cookie.split(";")) {
    const eq = part.indexOf("=");
    if (eq >= 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || null;
  }
  return null;
}

export function unlockCookie(id: string): string {
  return `${UNLOCK_COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/`;
}
export function clearedUnlockCookie(): string {
  return `${UNLOCK_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
}

type Unlocked = { until: number; method: UnlockMethod; passcodeAt: number | null };
type CheckResult = { ok: true } | { ok: false; reason: "no-passcode" | "wrong" | "wait"; retryAfterMs?: number; triesLeft?: number };

/**
 * The lock as the hub runs it: lasting state from `store`, unlocked sessions and spoken phrases in memory.
 */
export function createLock(deps: { store: LockStore; now?: () => number }) {
  const { store } = deps;
  const now = deps.now ?? Date.now;
  const unlocked = new Map<string, Unlocked>();
  const phrases = new Map<string, Phrase>();
  /** Browser sessions on this Mac, by cookie id: unlocked ones, and ones given a phrase to say. */
  const browsers = new Set<string>();
  /** The Mac app's stage (a page in it): its browser session follows the `mac` session's. */
  let stageKey: string | null = null;
  const MAC_KEY = "mac";
  const idleMs = () => store.idleMinutes() * 60_000;
  /** Whose unlock a session's state is: the stage's is the Mac app's. */
  const ownerKey = (key: string) => (key === stageKey ? MAC_KEY : key);
  const newBrowser = (): Session => {
    const id = randomBytes(24).toString("base64url");
    browsers.add(id);
    // Oldest first: a Set keeps insertion order.
    while (browsers.size > MAX_BROWSERS) dropBrowser(`browser:${browsers.values().next().value as string}`);
    return { key: `browser:${id}`, kind: "browser", deviceKind: "browser", cookie: id };
  };
  const dropBrowser = (key: string) => {
    unlocked.delete(key);
    phrases.delete(key);
    if (key.startsWith("browser:")) browsers.delete(key.slice("browser:".length));
    if (key === stageKey) stageKey = null;
  };
  /** Wrong tries are checked one at a time (a promise chain): concurrent guesses each use up a try. */
  let attempts: Promise<unknown> = Promise.resolve();

  const lock = {
    on: () => store.on(),
    hasPasscode: () => store.passcodeHash() !== null,
    idleMinutes: () => store.idleMinutes(),

    /**
     * Who is asking: the Mac app (local, `x-nef-client: macos`, no Origin), a linked device (its token),
     * a browser on this Mac with an unlock cookie, or anything else on this Mac (`local`, never unlocked).
     */
    session(request: FastifyRequest): Session {
      if (fromNativeClient(request)) return { key: "mac", kind: "mac", deviceKind: "mac" };
      if (request.device) {
        return { key: `device:${request.device.id}`, kind: "device", deviceKind: request.device.platform === "ios" ? "iphone" : "browser" };
      }
      const cookie = isLocalRequest(request) ? cookieValue(request, UNLOCK_COOKIE) : null;
      if (cookie && browsers.has(cookie)) return { key: `browser:${cookie}`, kind: "browser", deviceKind: "browser", cookie };
      return { key: "local", kind: "local", deviceKind: "browser" };
    },

    /** Unlocked, and not idle past the timeout. The Mac app's stage is unlocked exactly while the Mac app is. */
    isUnlocked(key: string): boolean {
      const owner = ownerKey(key);
      const entry = unlocked.get(owner);
      if (!entry) return false;
      if (entry.until <= now()) {
        unlocked.delete(owner);
        // The Mac app timed out: its stage goes with it.
        if (owner === MAC_KEY && stageKey) dropBrowser(stageKey);
        return false;
      }
      return true;
    },
    /** May this session see private things: the lock is off, or it's unlocked. */
    privateOk(key: string): boolean {
      return !store.on() || lock.isUnlocked(key);
    },
    /** A request from an unlocked session keeps it unlocked for another idle period. */
    touch(key: string) {
      // The stage's requests count as the Mac app's activity (it's a page in the app), never past it.
      const entry = unlocked.get(ownerKey(key));
      if (entry && entry.until > now()) entry.until = now() + idleMs();
    },
    until(key: string): string | null {
      return lock.isUnlocked(key) ? new Date(unlocked.get(ownerKey(key))!.until).toISOString() : null;
    },
    /** Unlocked, and the passcode was typed in this session at some point (not only a voice or Touch ID). */
    unlockedWithPasscode(key: string): boolean {
      return lock.isUnlocked(key) && unlocked.get(ownerKey(key))!.passcodeAt != null;
    },
    /** Unlocked with the passcode in the last five minutes: needed to change it or turn the lock off. */
    freshPasscode(key: string): boolean {
      const at = lock.isUnlocked(key) ? unlocked.get(ownerKey(key))!.passcodeAt : null;
      return at != null && now() - at <= FRESH_PASSCODE_MS;
    },
    /**
     * A browser session for a cookieless page on this Mac, so a phrase it asks for is its own (not shared by
     * every cookieless caller). Not unlocked: the caller sets the cookie.
     */
    browserFor(session: Session): Session {
      return session.kind === "local" ? newBrowser() : session;
    },
    /**
     * Unlocks a session. A browser without a session yet gets one: the caller sets the cookie.
     * `local` (curl, a page with no cookie) is turned into a browser session.
     */
    unlock(session: Session, method: UnlockMethod): Session {
      const target = session.kind === "local" ? newBrowser() : session;
      // The stage unlocks with the Mac app (`unlockStage`), never on its own.
      if (target.key === stageKey) {
        lock.unlock({ key: MAC_KEY, kind: "mac", deviceKind: "mac" }, method);
        return target;
      }
      const previous = unlocked.get(target.key);
      unlocked.set(target.key, {
        until: now() + idleMs(),
        method,
        passcodeAt: method === "passcode" ? now() : (previous?.passcodeAt ?? null),
      });
      return target;
    },
    /**
     * The Mac app's stage: a new browser session tied to the `mac` session (each Mac unlock replaces the
     * last one). It's unlocked exactly while the Mac app is; locking or timing out the Mac app locks it.
     */
    unlockStage(): Session {
      if (stageKey) dropBrowser(stageKey);
      const stage = newBrowser();
      stageKey = stage.key;
      return stage;
    },
    lockSession(session: Session) {
      const owner = ownerKey(session.key);
      unlocked.delete(owner);
      dropBrowser(session.key);
      // Locking the Mac app (or its stage) locks both.
      if (owner === MAC_KEY && stageKey) dropBrowser(stageKey);
    },
    lockAll() {
      unlocked.clear();
      browsers.clear();
      phrases.clear();
      stageKey = null;
    },

    /** Waiting out a run of wrong tries (passcode or voice): how long is left, or 0. */
    waitMs(): number {
      return Math.max(0, store.blockedUntil() - now());
    },
    /** A failed voice unlock counts as a wrong try too (the same hub-wide counter and waits). */
    recordVoiceFailure(): { retryAfterMs?: number; triesLeft: number } {
      const { failures, blockedUntil } = store.recordFailure(now());
      return blockedUntil ? { retryAfterMs: blockedUntil - now(), triesLeft: 0 } : { triesLeft: Math.max(0, FREE_TRIES - failures) };
    },

    /**
     * Checks a passcode against the hub-wide attempt counter. One check at a time, and each is counted
     * before the (slow) hash: guesses sent together still wait their turn and use up a try each.
     */
    checkPasscode(code: string): Promise<CheckResult> {
      const run = attempts.then(async (): Promise<CheckResult> => {
        const hash = store.passcodeHash();
        if (!hash) return { ok: false, reason: "no-passcode" };
        const blocked = store.blockedUntil();
        if (blocked > now()) return { ok: false, reason: "wait", retryAfterMs: blocked - now() };
        // Counted first: a right one clears it below.
        const { failures, blockedUntil } = store.recordFailure(now());
        if (PASSCODE.test(code) && (await passcodeMatches(code, hash))) {
          store.clearFailures();
          return { ok: true };
        }
        if (blockedUntil) return { ok: false, reason: "wait", retryAfterMs: blockedUntil - now() };
        return { ok: false, reason: "wrong", triesLeft: Math.max(0, FREE_TRIES - failures) };
      });
      attempts = run.catch(() => undefined);
      return run;
    },
    async setPasscode(code: string) {
      store.setPasscodeHash(await hashPasscode(code));
      store.clearFailures();
    },
    /** "Forgot passcode", from the Mac app only: no passcode, the lock off, every session locked. */
    resetPasscode() {
      store.setPasscodeHash(null);
      store.clearFailures();
      store.setOn(false);
      lock.lockAll();
    },
    setOn(on: boolean) {
      store.setOn(on);
    },
    setIdleMinutes(minutes: number) {
      store.setIdleMinutes(minutes);
    },

    /** A new phrase for this session to say (the last one stops counting). */
    issuePhrase(session: Session, lang: "en" | "jp"): { phrase: string; reading?: string; lang: "en" | "jp"; expiresAt: string } {
      const phrase = makePhrase(lang, now());
      phrases.set(session.key, phrase);
      // A Japanese phrase comes with its romaji reading, for the apps to show under it.
      return { phrase: phrase.text, ...(phrase.reading ? { reading: phrase.reading } : {}), lang, expiresAt: new Date(phrase.expires).toISOString() };
    },
    /** A phrase is waiting for this session and hasn't run out. */
    phrasePending(key: string): boolean {
      const phrase = phrases.get(key);
      if (phrase && phrase.expires > now()) return true;
      phrases.delete(key);
      return false;
    },
    /** The waiting phrase's language, to hear it in. */
    phraseLang(key: string): "en" | "jp" | null {
      return lock.phrasePending(key) ? phrases.get(key)!.lang : null;
    },
    /** Is this session's waiting phrase in `transcript`? Doesn't use it up. */
    phraseMatches(key: string, transcript: string): boolean {
      return lock.phrasePending(key) && phraseHeard(phrases.get(key)!, transcript);
    },
    /**
     * Was this session's phrase said in `transcript`? Any answer uses the phrase up: one try per phrase.
     * "none" when there's no phrase waiting (or it ran out).
     */
    takePhrase(key: string, transcript: string): "heard" | "not-heard" | "none" {
      const phrase = phrases.get(key);
      phrases.delete(key);
      if (!phrase || phrase.expires <= now()) return "none";
      return phraseHeard(phrase, transcript) ? "heard" : "not-heard";
    },
    view(session: Session) {
      return { on: store.on(), unlocked: lock.isUnlocked(session.key), until: lock.until(session.key), hasPasscode: lock.hasPasscode(), idleMinutes: store.idleMinutes() };
    },
  };
  return lock;
}

export type Lock = ReturnType<typeof createLock>;

/**
 * A fired reminder as a locked device gets it: that there is one, not what it says. Spoken alerts say
 * `line` ("You have a reminder."); notifications show it too. The full event comes once unlocked
 * (GET /api/reminders).
 */
/** What a reminder says while locked: that there is one, nothing more. */
export function lockedReminderLine(lang: "en" | "jp" = "en"): string {
  return lang === "jp" ? "リマインダーがあります。" : "You have a reminder.";
}

export function lockedReminder<T extends object>(event: T, lang: "en" | "jp" = "en"): T {
  return { ...event, text: "", line: lockedReminderLine(lang), locked: true };
}
