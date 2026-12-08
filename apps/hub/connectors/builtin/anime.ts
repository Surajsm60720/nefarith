import { z } from "zod";
import type { AdapterContext } from "../types.ts";
import { guardedFetch, reachError, type FetchLike } from "./http.ts";

/**
 * What AniList and MyAnimeList share: the statuses she says, the shape of a list entry, the action
 * inputs, a 60-second read cache per account, and polite pacing (rate-limit headers, 429s waited
 * out only when the wait fits inside the gateway's 10 seconds). Each service maps its own names
 * onto these, so she gets the same answer whichever one the owner uses.
 */

/** The statuses she uses, the same for both services. */
export const LIST_STATUSES = ["watching", "planning", "completed", "paused", "dropped", "rewatching"] as const;
export type ListStatus = (typeof LIST_STATUSES)[number];

export const emptyInput = z.object({}).strict();
export const listInput = z.object({ status: z.enum(LIST_STATUSES), limit: z.number().int().min(1).max(20).optional() }).strict();
export const airingInput = z.object({ days: z.number().int().min(1).max(7).optional() }).strict();
export const searchInput = z.object({ query: z.string().trim().min(1).max(100) }).strict();

/** One title on the owner's list, as she reads it. Fields that are unknown are left out. */
export type Entry = {
  title: string;
  /** The Japanese title, for replies in Japanese. */
  native?: string;
  status: ListStatus;
  /** "5 / 12", or "5 / ?" when the total isn't known. */
  progress: string;
  /** The owner's score out of 10; left out when unscored. */
  score?: number;
  /** When the next episode airs, where the service knows. */
  nextEpisode?: { episode: number; airsAt: string; in: string };
  /** Episodes already aired that they haven't watched (AniList, while airing). */
  behind?: number;
  /** A weekly broadcast slot (MyAnimeList), when there's no exact time. */
  airs?: string;
  /** The day it was last changed (YYYY-MM-DD). */
  updated?: string;
};

/** A title found by `search`. */
export type Found = {
  title: string;
  native?: string;
  romaji?: string;
  format?: string;
  episodes?: number;
  status?: string;
  season?: string;
  /** Average score out of 10. */
  score?: number;
  genres?: string[];
};

/** English where there is one, else romaji; the native title beside it. */
export function pickTitle(english: string | null | undefined, romaji: string | null | undefined, native?: string | null): { title: string; native?: string } {
  const title = clean(english) || clean(romaji) || clean(native) || "Untitled";
  const jp = clean(native);
  return jp && jp !== title ? { title, native: jp } : { title };
}

function clean(text: string | null | undefined): string {
  return (text ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 100);
}

export function progressText(done: number | null | undefined, total: number | null | undefined): string {
  return `${done ?? 0} / ${total && total > 0 ? total : "?"}`;
}

/** A score out of 10 with one decimal; 0 (unscored) and nonsense become undefined. */
export function scoreOutOf10(value: number | null | undefined, scale: 10 | 100 = 10): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.round((scale === 100 ? value / 10 : value) * 10) / 10;
}

/** "TV", "MOVIE", "tv", "ona" → "TV", "Movie", "ONA"… */
export function formatWord(format: string | null | undefined): string | undefined {
  if (!format) return undefined;
  const words: Record<string, string> = {
    tv: "TV", tv_short: "TV short", movie: "Movie", special: "Special", ova: "OVA", ona: "ONA", music: "Music", unknown: "",
  };
  const word = words[format.toLowerCase()];
  return word === undefined ? format : word || undefined;
}

/** "RELEASING", "currently_airing" → "airing"; "FINISHED", "finished_airing" → "finished"… */
export function airingWord(status: string | null | undefined): string | undefined {
  if (!status) return undefined;
  const words: Record<string, string> = {
    releasing: "airing", currently_airing: "airing",
    finished: "finished", finished_airing: "finished",
    not_yet_released: "not aired yet", not_yet_aired: "not aired yet",
    cancelled: "cancelled", hiatus: "on hiatus",
  };
  return words[status.toLowerCase()] ?? status.toLowerCase();
}

export function seasonWord(season: string | null | undefined, year: number | null | undefined): string | undefined {
  if (!season && !year) return undefined;
  const name = season ? season.charAt(0).toUpperCase() + season.slice(1).toLowerCase() : "";
  return [name, year ?? ""].filter(Boolean).join(" ");
}

/** A moment in the hub's own time zone, with its offset: "2026-12-06T23:00+05:30". */
export function localIso(ms: number): string {
  const date = new Date(ms);
  const offset = -date.getTimezoneOffset();
  const pad = (value: number) => String(Math.abs(value)).padStart(2, "0");
  const local = new Date(ms + offset * 60_000).toISOString().slice(0, 16);
  return `${local}${offset >= 0 ? "+" : "-"}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
}

/** "3 h 20 min", "2 days 4 h", "12 min". */
export function untilWords(seconds: number): string {
  if (seconds <= 0) return "now";
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return hours ? `${days} day${days === 1 ? "" : "s"} ${hours} h` : `${days} day${days === 1 ? "" : "s"}`;
  if (hours) return minutes ? `${hours} h ${minutes} min` : `${hours} h`;
  return `${Math.max(1, minutes)} min`;
}

/** Plain ISO from seconds since 1970. */
export const isoFromSeconds = (seconds: number | null | undefined) => (typeof seconds === "number" && seconds > 0 ? new Date(seconds * 1000).toISOString() : undefined);

/** Leaves out undefined fields so results stay small. */
export function compact<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined && field !== null && field !== "")) as T;
}

/** The account a call is for (these connectors have one), and its access token. */
export function signedIn(ctx: AdapterContext): { account: string; token: string | undefined } {
  const account = ctx.account ?? ctx.accounts[0]?.account ?? "default";
  return { account, token: ctx.accounts.length ? ctx.secretFor(account, "token") : ctx.secret("token") };
}

export type HttpDeps = {
  fetch: FetchLike;
  now: () => number;
  /** Waits `ms`, or rejects when the call is given up. */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
};

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("It was stopped."));
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(new Error("It was stopped."));
    };
    signal.addEventListener("abort", stop, { once: true });
  });
}

export const realHttp: HttpDeps = { fetch: guardedFetch, now: () => Date.now(), sleep };

export const CACHE_MS = 60_000;
const CACHE_MAX = 200;

/** Answers kept for 60 seconds, per account, action and params. Failures aren't kept. */
export function createReadCache(now: () => number) {
  const entries = new Map<string, { at: number; value: unknown }>();
  return {
    async read<T>(key: string, load: () => Promise<T>): Promise<T> {
      const hit = entries.get(key);
      if (hit && now() - hit.at < CACHE_MS) return hit.value as T;
      const value = await load();
      entries.delete(key);
      entries.set(key, { at: now(), value });
      while (entries.size > CACHE_MAX) entries.delete(entries.keys().next().value!);
      return value;
    },
    clear: () => entries.clear(),
  };
}

/** The gateway stops a call after 10 s; a wait is only worth it when the retry still fits. */
export const MAX_WAIT_MS = 5_000;

/**
 * Paces requests to one service: reads `X-RateLimit-Limit` / `X-RateLimit-Remaining` from each
 * answer and, when few are left, spaces the next request evenly across the minute. A 429 sets a
 * quiet period from `Retry-After` (or `X-RateLimit-Reset`); a call that would wait longer than it
 * can is refused at once with the wait in words, and nothing is sent meanwhile.
 */
export function createPacer(name: string, deps: Pick<HttpDeps, "now" | "sleep">) {
  let limit: number | undefined;
  let remaining: number | undefined;
  let lastAt = 0;
  let quietUntil = 0;

  const busy = (ms: number) => new Error(`${name} asked for a pause (too many requests). Try again in about ${Math.max(1, Math.ceil(ms / 1000))} seconds.`);

  return {
    /** Before a request: wait if a short wait is enough, else refuse. */
    async before(signal: AbortSignal, budget = MAX_WAIT_MS): Promise<void> {
      const now = deps.now();
      let wait = 0;
      if (quietUntil > now) wait = quietUntil - now;
      else if (limit && remaining !== undefined && remaining <= 2) wait = Math.max(0, lastAt + Math.ceil(60_000 / limit) - now);
      if (wait <= 0) return;
      if (wait > budget) throw busy(wait);
      await deps.sleep(wait, signal);
    },
    /** After an answer: note what's left, or the quiet period a 429 asks for. Returns the wait a 429 asked for. */
    after(headers: Headers, status: number): number | undefined {
      const now = deps.now();
      lastAt = now;
      const limitHeader = Number(headers.get("x-ratelimit-limit"));
      const remainingHeader = Number(headers.get("x-ratelimit-remaining"));
      if (headers.has("x-ratelimit-limit") && Number.isFinite(limitHeader) && limitHeader > 0) limit = limitHeader;
      if (headers.has("x-ratelimit-remaining") && Number.isFinite(remainingHeader)) remaining = remainingHeader;
      if (status !== 429) return undefined;
      const retryAfter = Number(headers.get("retry-after"));
      const reset = Number(headers.get("x-ratelimit-reset"));
      const wait =
        headers.has("retry-after") && Number.isFinite(retryAfter) && retryAfter >= 0
          ? retryAfter * 1000
          : headers.has("x-ratelimit-reset") && Number.isFinite(reset) && reset * 1000 > now
            ? reset * 1000 - now
            : 60_000; // AniList documents a one-minute timeout.
      quietUntil = Math.max(quietUntil, now + wait);
      return wait;
    },
    busy,
  };
}
export type Pacer = ReturnType<typeof createPacer>;

/**
 * One request under the pacer: a 429 is waited out once when the wait fits in what's left of
 * the call (`started` + `MAX_WAIT_MS`), else refused with the wait in words.
 */
export async function pacedFetch(
  pacer: Pacer,
  deps: HttpDeps,
  url: string,
  init: RequestInit & { signal: AbortSignal },
): Promise<Response> {
  const started = deps.now();
  for (let attempt = 0; ; attempt++) {
    await pacer.before(init.signal, MAX_WAIT_MS - (deps.now() - started));
    let response: Response;
    try {
      response = await deps.fetch(url, init);
    } catch (error) {
      // The same plain words as every other connector: a code, never the message (it can name addresses).
      throw reachError(error, init.signal);
    }
    const wait = pacer.after(response.headers, response.status);
    if (response.status !== 429) return response;
    await response.body?.cancel().catch(() => undefined);
    const left = MAX_WAIT_MS - (deps.now() - started);
    if (attempt > 0 || wait === undefined || wait > left) throw pacer.busy(wait ?? 60_000);
  }
}
