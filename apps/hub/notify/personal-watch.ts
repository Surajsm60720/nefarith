import { FROM_SNAPSHOT } from "../connectors/builtin/lifeos.ts";
import { typeWords } from "../connectors/builtin/lifeos-snapshot.ts";
import { clockAt } from "./quiet.ts";
import { capital, DAY, HOUR, idFor, MINUTE, numberWord, plainText, postUntil, sayClockFully } from "./personal-words.ts";
import type { Notice, NotifyDeps, Source } from "./types.ts";

const LOOK_MS = 30 * MINUTE;
/** An airing missed by longer than this (the Mac slept) is old news. */
const AIRED_FRESH_MS = 12 * HOUR;
const EPISODES = "episodes";
/** The connector lists this many at most: with a full list, one not on it may only have been cut. */
const LISTED = 20;

type Coming = { id: string; at: number; text: string };

/**
 * New episodes of what's on the AniList Watching list, left at ntfy ahead of their airing time. MyAnimeList
 * can't stand in: it has no episode air times, only a weekly slot that also passes in the weeks a show skips.
 */
export function episodeSource(deps: NotifyDeps): Source {
  const { db, center, now } = deps;
  const notice = (coming: Coming): Omit<Notice, "key"> => ({ kind: "episode", agent: "sonora", text: coming.text });
  let lookedAt = -Infinity;

  async function look(kept: Coming[]): Promise<Coming[]> {
    const answer = await db.connectors.watch("anilist", "airing", { days: 3 });
    if (!answer.ok) return kept;
    const rows = (answer.result as { episodes?: { title?: string; episode?: number; airsAt?: string }[] }).episodes ?? [];
    const at = now().getTime();
    const listed = rows.flatMap((row): Coming[] => {
      const airs = Date.parse(row.airsAt ?? "");
      const title = plainText(row.title ?? "", 80);
      if (!title || typeof row.episode !== "number" || !Number.isFinite(airs) || airs <= at) return [];
      return [{ id: `episode-${idFor(title, row.episode)}`, at: airs, text: `Episode ${row.episode} of ${title} just aired.` }];
    });
    const ids = new Set(listed.map((coming) => coming.id));
    const lastListed = rows.length < LISTED ? Infinity : Math.max(...listed.map((coming) => coming.at));
    const rest: Coming[] = [];
    for (const coming of kept) {
      if (ids.has(coming.id)) continue;
      // Airing about now, or past where a full list ends: still true. Otherwise dropped, or moved out of reach.
      if (coming.at <= at + 5 * MINUTE || coming.at >= lastListed || !(await center.unschedule(coming.id))) rest.push(coming);
    }
    return [...rest, ...listed];
  }

  return {
    id: "episodes",
    everyMs: MINUTE,
    kinds: ["episode"],
    async run() {
      let coming = db.notify.get<Coming[]>(EPISODES) ?? [];
      if (now().getTime() - lookedAt >= LOOK_MS) {
        lookedAt = now().getTime();
        coming = await look(coming);
        db.notify.set(EPISODES, coming);
      }
      // Every time, not only after a look: the level, quiet hours or topic may have changed (the same one isn't sent twice).
      for (const next of coming.filter((one) => one.at > now().getTime()).sort((a, b) => a.at - b.at)) {
        if (!(await center.schedule(next.id, new Date(next.at), notice(next)))) break;
      }
      const at = now().getTime();
      const aired = coming.filter((next) => next.at <= at);
      if (!aired.length) return;
      db.notify.set(EPISODES, coming.filter((next) => next.at > at));
      for (const next of aired) {
        const sends = center.scheduledAt(next.id);
        if ((sends && sends.getTime() >= next.at - MINUTE) || at - next.at > AIRED_FRESH_MS) continue;
        await postUntil(deps, { ...notice(next), key: next.id }, next.at + 2 * DAY);
      }
    },
  };
}

const KINDS_OF_WINDOW: Record<string, string> = { bannerWindow: "banner", inGameEvents: "event", endgameContent: "endgame season", updateRelease: "version" };

/**
 * LifeOS windows in their last day, once each. Said by game and kind, never by title: they go into the morning
 * summary, and one the owner named themselves could say anything.
 */
export function lifeosCheck(deps: NotifyDeps): () => Promise<void> {
  const { db, now } = deps;
  return async () => {
    if (!deps.center.wants("lifeos")) return;
    const answer = await db.connectors.watch("lifeos", "ongoing");
    if (!answer.ok) return;
    const at = now().getTime();
    const ending = new Map<string, { game: string; type: string; endMs: number; count: number }>();
    for (const row of (answer.result as { ongoing?: { game?: string; eventType?: string; [FROM_SNAPSHOT]?: { endMs: number } }[] }).ongoing ?? []) {
      const endMs = row[FROM_SNAPSHOT]?.endMs;
      if (typeof endMs !== "number" || !(endMs > at) || endMs - at > DAY) continue;
      const game = plainText(row.game ?? "", 40);
      const type = row.eventType && /^[a-z]{1,30}$/i.test(row.eventType) ? (KINDS_OF_WINDOW[row.eventType] ?? typeWords(row.eventType)) : "";
      const key = idFor(game, type, endMs);
      ending.set(key, { game, type, endMs, count: (ending.get(key)?.count ?? 0) + 1 });
    }
    for (const [key, window] of ending) {
      // An end at midnight belongs to the day it closes. The day by name: this may be read tomorrow.
      const day = new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone: deps.timeZone() }).format(new Date(window.endMs - 1));
      const when = `on ${day} at ${sayClockFully(clockAt(new Date(window.endMs), deps.timeZone()))}`;
      const what = window.game ? `${window.game} ${window.type || "window"}` : "LifeOS window";
      const text = window.count === 1 ? `${/^[aeiou]/i.test(what) ? "An" : "A"} ${what} ends ${when}.` : `${capital(numberWord(window.count))} ${what}s end ${when}.`;
      await postUntil(deps, { kind: "lifeos", key: `lifeos:${key}`, agent: "nef", text, open: { connector: "lifeos" } }, window.endMs);
    }
  };
}
