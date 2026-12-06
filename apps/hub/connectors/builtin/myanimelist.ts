import { NeedsRefresh, type AdapterContext, type ConnectorAdapter } from "../types.ts";
import {
  airingInput,
  airingWord,
  compact,
  createPacer,
  createReadCache,
  emptyInput,
  formatWord,
  listInput,
  pacedFetch,
  pickTitle,
  progressText,
  realHttp,
  scoreOutOf10,
  searchInput,
  seasonWord,
  signedIn,
  type Entry,
  type Found,
  type HttpDeps,
  type ListStatus,
} from "./anime.ts";

/**
 * MyAnimeList (id `myanimelist`): the owner's anime list, recent changes and stats, and anime
 * lookups, from MyAnimeList's API v2 (https://myanimelist.net/apiconfig/references/api/v2) with
 * the access token the Mac app gets from the authorization-code flow with PKCE. Only GETs. Answers
 * have the same shape as AniList's, so she doesn't need to know which site the owner uses.
 */

export const MAL_API = "https://api.myanimelist.net/v2";

/**
 * Her statuses → MyAnimeList's `status` values (watching, completed, on_hold, dropped,
 * plan_to_watch). MyAnimeList has no rewatching status: a rewatch is a flag, `is_rewatching`.
 */
export const MAL_STATUS: Record<Exclude<ListStatus, "rewatching">, string> = {
  watching: "watching",
  planning: "plan_to_watch",
  completed: "completed",
  paused: "on_hold",
  dropped: "dropped",
};
const FROM_MAL: Record<string, ListStatus> = Object.fromEntries(Object.entries(MAL_STATUS).map(([ours, theirs]) => [theirs, ours as ListStatus]));

/** The fields asked for on list rows: only what an Entry needs. */
const LIST_FIELDS = "list_status,num_episodes,alternative_titles,status,broadcast";
const SEARCH_FIELDS = "alternative_titles,media_type,num_episodes,status,start_season,mean,genres";

type RawListStatus = {
  status?: string | null;
  score?: number;
  num_episodes_watched?: number;
  /** The reference's own example spells it this way. */
  num_watched_episodes?: number;
  is_rewatching?: boolean;
  updated_at?: string;
};
type RawAnime = {
  id?: number;
  title?: string;
  alternative_titles?: { en?: string | null; ja?: string | null } | null;
  num_episodes?: number;
  status?: string;
  media_type?: string;
  start_season?: { year?: number; season?: string } | null;
  mean?: number;
  genres?: { id: number; name: string }[];
  broadcast?: { day_of_the_week?: string; start_time?: string | null } | null;
};
type ListRow = { node: RawAnime; list_status?: RawListStatus };

/** Enough for a spoken answer. */
const WATCHING_SHOWN = 12;

export const AIRING_UNAVAILABLE =
  "MyAnimeList doesn't publish episode air times, so this can't say what airs soon. If AniList is on, its airing action can (connector anilist, action airing).";

export function createMyAnimeListConnector(deps: HttpDeps = realHttp): ConnectorAdapter {
  const pacer = createPacer("MyAnimeList", deps);
  const cache = createReadCache(deps.now);

  /**
   * One GET. With the account's token as a Bearer token; without one (public data) with the client
   * ID in `X-MAL-CLIENT-ID`. 401 → NeedsRefresh; 403 is how MyAnimeList says it's limiting.
   */
  async function get<T>(ctx: AdapterContext, path: string, query: Record<string, string | number>, opts: { auth?: boolean } = {}): Promise<T> {
    const { account, token } = signedIn(ctx);
    const useToken = opts.auth !== false;
    if (useToken && !token) throw new NeedsRefresh(ctx.account ?? account);
    const clientId = ctx.config.client_id?.trim();
    if (!useToken && !clientId) throw new Error("it needs its client ID, set in the Mac app.");
    const url = new URL(`${MAL_API}${path}`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
    const response = await pacedFetch(pacer, deps, url.toString(), {
      method: "GET",
      headers: { Accept: "application/json", ...(useToken ? { Authorization: `Bearer ${token}` } : { "X-MAL-CLIENT-ID": clientId! }) },
      signal: ctx.signal,
    });
    if (response.status === 401 && useToken) throw new NeedsRefresh(ctx.account ?? account);
    let body: (T & { error?: string; message?: string }) | undefined;
    try {
      body = (await response.json()) as typeof body;
    } catch {
      body = undefined;
    }
    if (!response.ok || !body) {
      if (response.status === 403) throw new Error("MyAnimeList refused the request; it may be limiting requests. Try again in a minute.");
      const said = [body?.error, body?.message].filter(Boolean).join(": ").slice(0, 160);
      throw new Error(said ? `${said} (HTTP ${response.status})` : `it answered HTTP ${response.status}.`);
    }
    return body;
  }

  async function me(ctx: AdapterContext) {
    return get<{ id: number; name: string; picture?: string }>(ctx, "/users/@me", { fields: "picture" });
  }

  async function rows(ctx: AdapterContext, query: Record<string, string | number>): Promise<ListRow[]> {
    const data = await get<{ data?: ListRow[] }>(ctx, "/users/@me/animelist", { fields: LIST_FIELDS, nsfw: "true", ...query });
    return data.data ?? [];
  }

  const read = <T>(ctx: AdapterContext, action: string, params: unknown, load: () => Promise<T>) =>
    cache.read(`${signedIn(ctx).account}|${action}|${JSON.stringify(params ?? {})}`, load);

  return {
    manifest: {
      id: "myanimelist",
      name: "MyAnimeList",
      blurb: "What you're watching on MyAnimeList, your list, your stats and anime lookups.",
      kind: "builtin",
      version: 1,
      category: "media",
      icon: "list.and.film",
      docs: "myanimelist.md",
      auth: { kind: "oauth", provider: "mal", flow: "pkce", scopes: [], multiAccount: false },
      actions: [
        {
          id: "watching",
          tier: "read",
          description: "What they're watching now (and rewatching): title, progress watched / total, their score, the weekly broadcast slot (Japan time) where known, last updated.",
          input: emptyInput,
        },
        {
          id: "list",
          tier: "read",
          description: 'Their list for one status: params {"status": "watching" | "planning" | "completed" | "paused" | "dropped" | "rewatching", "limit": 1–20 (default 10)}. Most recently updated first.',
          input: listInput,
        },
        {
          id: "airing",
          tier: "read",
          description: "MyAnimeList has no airing schedule: this only says so. For what airs soon, use AniList's airing if AniList is on.",
          input: airingInput,
        },
        {
          id: "updates",
          tier: "read",
          description: "What changed on their list lately: the entries updated most recently, with status, progress and score.",
          input: emptyInput,
        },
        {
          id: "search",
          tier: "read",
          description: 'Looks a title up: params {"query": "Monster"}. Format, episodes, airing status, season, average score out of 10, genres. Up to 3 matches.',
          input: searchInput,
        },
        {
          id: "stats",
          tier: "read",
          description: "Their anime totals: count, episodes, days watched, mean score out of 10, count per status, and top genres from their 300 most recently updated entries.",
          input: emptyInput,
        },
      ],
      // Only the Mac app uses it (MyAnimeList's token and refresh requests need it when the app type has one); the hub never sends it.
      secrets: [{ key: "client_secret", label: "Client secret", help: "Only if MyAnimeList gave your app one. Leave empty otherwise.", optional: true }],
      config: [{ key: "client_id", label: "Client ID", type: "text", placeholder: "From myanimelist.net › API", required: true }],
    },

    async identify(ctx) {
      const who = await me(ctx);
      return compact({ account: String(who.id), name: who.name, handle: who.name, avatarUrl: who.picture || undefined });
    },

    async check(ctx) {
      if (!signedIn(ctx).token) return { ok: false, error: "Not signed in." };
      const who = await me(ctx);
      return { ok: true, detail: `Signed in as ${who.name}.` };
    },

    async invoke(action, params, ctx) {
      switch (action) {
        case "watching":
          return read(ctx, action, params, async () => {
            // One more than is shown, to know whether there are more.
            const list = await rows(ctx, { status: "watching", sort: "list_updated_at", limit: WATCHING_SHOWN + 1 });
            return compact({ watching: list.slice(0, WATCHING_SHOWN).map((row) => toEntry(row)), more: list.length > WATCHING_SHOWN ? true : undefined });
          });
        case "list": {
          const { status, limit = 10 } = listInput.parse(params ?? {});
          return read(ctx, action, { status, limit }, async () => {
            if (status === "rewatching") {
              // A flag, not a status: look through the recently updated rows for it.
              const list = (await rows(ctx, { sort: "list_updated_at", limit: 100 })).filter((row) => row.list_status?.is_rewatching);
              return { status, count: list.length, entries: list.slice(0, limit).map((row) => toEntry(row, false)) };
            }
            const list = await rows(ctx, { status: MAL_STATUS[status], sort: "list_updated_at", limit });
            return { status, count: list.length, entries: list.map((row) => toEntry(row, false)) };
          });
        }
        case "airing":
          airingInput.parse(params ?? {});
          return { available: false, note: AIRING_UNAVAILABLE };
        case "updates":
          return read(ctx, action, params, async () => {
            const list = await rows(ctx, { sort: "list_updated_at", limit: 8 });
            return { changes: list.map((row) => toEntry(row, false)) };
          });
        case "search": {
          const { query } = searchInput.parse(params ?? {});
          // Public data: sent with the client ID, not the account's token.
          return cache.read(`public|search|${query.toLowerCase()}`, async () => {
            const data = await get<{ data?: { node: RawAnime }[] }>(ctx, "/anime", { q: query, limit: 3, fields: SEARCH_FIELDS }, { auth: false });
            return { query, results: (data.data ?? []).map((row) => toFound(row.node)) };
          });
        }
        case "stats":
          return read(ctx, action, params, async () => {
            const user = await get<{ anime_statistics?: RawStats }>(ctx, "/users/@me", { fields: "anime_statistics" });
            const stats = user.anime_statistics;
            if (!stats) throw new Error("it didn't send any stats.");
            const recent = await get<{ data?: ListRow[] }>(ctx, "/users/@me/animelist", { fields: "genres,list_status", sort: "list_updated_at", limit: 300, nsfw: "true" });
            return compact({
              count: stats.num_items ?? 0,
              episodesWatched: stats.num_episodes ?? 0,
              daysWatched: Math.round((stats.num_days_watched ?? 0) * 10) / 10,
              meanScore: scoreOutOf10(stats.mean_score),
              byStatus: compact({
                watching: stats.num_items_watching,
                planning: stats.num_items_plan_to_watch,
                completed: stats.num_items_completed,
                paused: stats.num_items_on_hold,
                dropped: stats.num_items_dropped,
              }),
              topGenres: topGenres(recent.data ?? []),
            });
          });
        default:
          throw new Error(`no action "${action}"`);
      }
    },
  };
}

type RawStats = {
  num_items?: number;
  num_items_watching?: number;
  num_items_completed?: number;
  num_items_on_hold?: number;
  num_items_dropped?: number;
  num_items_plan_to_watch?: number;
  num_episodes?: number;
  num_days_watched?: number;
  mean_score?: number;
};

/** "Saturdays 23:00 JST" from MyAnimeList's broadcast (Japan time). */
export function broadcastWords(broadcast: RawAnime["broadcast"]): string | undefined {
  const day = broadcast?.day_of_the_week?.toLowerCase();
  if (!day || day === "other") return undefined;
  const name = `${day.charAt(0).toUpperCase()}${day.slice(1)}s`;
  return broadcast?.start_time ? `${name} ${broadcast.start_time} JST` : name;
}

/** One list row, the same shape as AniList's. */
export function toEntry(row: ListRow, withSlot = true): Entry {
  const anime = row.node;
  const status = row.list_status ?? {};
  const title = pickTitle(anime.alternative_titles?.en, anime.title, anime.alternative_titles?.ja);
  const ours = status.is_rewatching ? "rewatching" : FROM_MAL[status.status ?? ""] ?? "watching";
  return compact({
    ...title,
    status: ours,
    progress: progressText(status.num_episodes_watched ?? status.num_watched_episodes, anime.num_episodes),
    score: scoreOutOf10(status.score),
    airs: withSlot && anime.status === "currently_airing" ? broadcastWords(anime.broadcast) : undefined,
    updated: status.updated_at?.slice(0, 10),
  }) as Entry;
}

export function toFound(anime: RawAnime): Found {
  const title = pickTitle(anime.alternative_titles?.en, anime.title, anime.alternative_titles?.ja);
  return compact({
    ...title,
    romaji: anime.title && anime.title !== title.title ? anime.title : undefined,
    format: formatWord(anime.media_type),
    episodes: anime.num_episodes || undefined,
    status: airingWord(anime.status),
    season: seasonWord(anime.start_season?.season, anime.start_season?.year),
    score: scoreOutOf10(anime.mean),
    genres: anime.genres?.length ? anime.genres.slice(0, 5).map((genre) => genre.name) : undefined,
  }) as Found;
}

/** The five genres seen most among what they've watched (not plan-to-watch), with their mean score. */
export function topGenres(list: ListRow[]): { genre: string; count: number; meanScore?: number }[] {
  const seen = new Map<string, { count: number; total: number; scored: number }>();
  for (const row of list) {
    if (row.list_status?.status === "plan_to_watch") continue;
    const score = row.list_status?.score ?? 0;
    for (const genre of row.node.genres ?? []) {
      const entry = seen.get(genre.name) ?? { count: 0, total: 0, scored: 0 };
      entry.count += 1;
      if (score > 0) {
        entry.total += score;
        entry.scored += 1;
      }
      seen.set(genre.name, entry);
    }
  }
  return [...seen.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([genre, entry]) => compact({ genre, count: entry.count, meanScore: entry.scored ? Math.round((entry.total / entry.scored) * 10) / 10 : undefined }));
}

export const myAnimeListConnector = createMyAnimeListConnector();
