import { NeedsRefresh, type AdapterContext, type ConnectorAdapter } from "../types.ts";
import {
  airingInput,
  airingWord,
  compact,
  createPacer,
  createReadCache,
  emptyInput,
  formatWord,
  isoFromSeconds,
  listInput,
  localIso,
  pacedFetch,
  pickTitle,
  progressText,
  realHttp,
  scoreOutOf10,
  searchInput,
  seasonWord,
  signedIn,
  untilWords,
  type Entry,
  type Found,
  type HttpDeps,
  type ListStatus,
} from "./anime.ts";

/**
 * AniList (id `anilist`): the owner's anime list, what airs next, recent changes and stats, read
 * through AniList's GraphQL API (https://docs.anilist.co, POST https://graphql.anilist.co) with
 * the access token the Mac app gets from the implicit grant. Every action is one fixed query; she
 * can't write her own, and none of them is a mutation.
 */

export const ANILIST_ENDPOINT = "https://graphql.anilist.co";

/** Her statuses → AniList's MediaListStatus. */
export const ANILIST_STATUS: Record<ListStatus, string> = {
  watching: "CURRENT",
  planning: "PLANNING",
  completed: "COMPLETED",
  paused: "PAUSED",
  dropped: "DROPPED",
  rewatching: "REPEATING",
};
const FROM_ANILIST: Record<string, ListStatus> = Object.fromEntries(Object.entries(ANILIST_STATUS).map(([ours, theirs]) => [theirs, ours as ListStatus]));

const TITLE = "title { english romaji native }";
const ENTRY = `status progress score(format: POINT_10_DECIMAL) updatedAt
  media { id episodes ${TITLE} nextAiringEpisode { episode airingAt } }`;

export const QUERIES = {
  viewer: "query { Viewer { id name avatar { large medium } } }",
  list: `query ($userId: Int, $statuses: [MediaListStatus], $perPage: Int) {
  Page(page: 1, perPage: $perPage) {
    pageInfo { total }
    mediaList(userId: $userId, type: ANIME, status_in: $statuses, sort: [UPDATED_TIME_DESC]) { ${ENTRY} }
  }
}`,
  airing: `query ($mediaIds: [Int], $from: Int, $to: Int) {
  Page(page: 1, perPage: 50) {
    airingSchedules(mediaId_in: $mediaIds, airingAt_greater: $from, airingAt_lesser: $to, sort: [TIME]) {
      episode airingAt media { id episodes ${TITLE} }
    }
  }
}`,
  updates: `query ($userId: Int) {
  changes: Page(page: 1, perPage: 8) {
    mediaList(userId: $userId, type: ANIME, sort: [UPDATED_TIME_DESC]) { ${ENTRY} }
  }
  activity: Page(page: 1, perPage: 6) {
    activities(userId: $userId, type: ANIME_LIST, sort: [ID_DESC]) {
      ... on ListActivity { status progress createdAt media { ${TITLE} } }
    }
  }
}`,
  search: `query ($search: String) {
  Page(page: 1, perPage: 3) {
    media(search: $search, type: ANIME, isAdult: false, sort: [SEARCH_MATCH]) {
      ${TITLE} format episodes status season seasonYear meanScore weightedScore genres
    }
  }
}`,
  stats: `query {
  Viewer {
    statistics { anime {
      count meanScore episodesWatched minutesWatched
      statuses(sort: [COUNT_DESC]) { status count }
      genres(limit: 5, sort: [COUNT_DESC]) { genre count meanScore }
    } }
  }
}`,
} as const;

type Title = { english?: string | null; romaji?: string | null; native?: string | null };
type RawEntry = {
  status?: string;
  progress?: number | null;
  score?: number | null;
  updatedAt?: number | null;
  media?: { id?: number; episodes?: number | null; title?: Title; nextAiringEpisode?: { episode: number; airingAt: number } | null } | null;
};

/** Enough for a spoken answer; the rest is counted in `more`. */
const PER_PAGE_WATCHING = 12;

export function createAniListConnector(deps: HttpDeps = realHttp): ConnectorAdapter {
  const pacer = createPacer("AniList", deps);
  const cache = createReadCache(deps.now);

  /** One GraphQL request. 401 (or AniList's "Invalid token") → NeedsRefresh; other errors in plain words. */
  async function gql<T>(ctx: AdapterContext, query: string, variables: Record<string, unknown>, opts: { auth?: boolean } = {}): Promise<T> {
    const { account, token } = signedIn(ctx);
    const useToken = opts.auth !== false;
    if (useToken && !token) throw new NeedsRefresh(ctx.account ?? account);
    const response = await pacedFetch(pacer, deps, ANILIST_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(useToken ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ query, variables }),
      signal: ctx.signal,
    });
    let body: { data?: T | null; errors?: { message?: string; status?: number }[] } | undefined;
    try {
      body = (await response.json()) as typeof body;
    } catch {
      body = undefined;
    }
    const errors = body?.errors ?? [];
    const unauthorised = response.status === 401 || errors.some((error) => error.status === 401 || /invalid token|unauthori[sz]ed/i.test(error.message ?? ""));
    if (useToken && unauthorised) throw new NeedsRefresh(ctx.account ?? account);
    if (!response.ok || !body?.data) {
      const said = errors.map((error) => error.message).filter(Boolean).join("; ").slice(0, 160);
      if (response.status === 404 && /private/i.test(said)) throw new Error("that list is private.");
      throw new Error(said ? `${said} (HTTP ${response.status})` : `it answered HTTP ${response.status}.`);
    }
    return body.data;
  }

  async function viewer(ctx: AdapterContext) {
    const data = await gql<{ Viewer: { id: number; name: string; avatar?: { large?: string | null; medium?: string | null } | null } | null }>(ctx, QUERIES.viewer, {});
    if (!data.Viewer) throw new Error("it didn't say who is signed in.");
    return data.Viewer;
  }

  /** AniList's user id: the account id this hub keeps (identify() stores it), else asked once. */
  async function userId(ctx: AdapterContext): Promise<number> {
    const { account } = signedIn(ctx);
    const known = Number(account);
    if (Number.isSafeInteger(known) && known > 0) return known;
    return cache.read(`${account}|viewer`, async () => (await viewer(ctx)).id);
  }

  async function entries(ctx: AdapterContext, statuses: string[], perPage: number) {
    const data = await gql<{ Page: { pageInfo?: { total?: number }; mediaList: RawEntry[] } }>(ctx, QUERIES.list, {
      userId: await userId(ctx),
      statuses,
      perPage,
    });
    return { total: data.Page.pageInfo?.total, list: data.Page.mediaList ?? [] };
  }

  const read = <T>(ctx: AdapterContext, action: string, params: unknown, load: () => Promise<T>) =>
    cache.read(`${signedIn(ctx).account}|${action}|${JSON.stringify(params ?? {})}`, load);

  return {
    manifest: {
      id: "anilist",
      name: "AniList",
      blurb: "What you're watching on AniList, what airs next, your list and your stats.",
      kind: "builtin",
      version: 1,
      category: "media",
      icon: "play.tv",
      docs: "anilist.md",
      auth: { kind: "oauth", provider: "anilist", flow: "implicit", scopes: [], multiAccount: false },
      actions: [
        {
          id: "watching",
          tier: "read",
          description: "What they're watching now (and rewatching): title, progress watched / total, their score, when the next episode airs, last updated.",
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
          description: 'Episodes of shows they\'re watching that air soon, soonest first, with local times: params {"days": 1–7 (default 1)}.',
          input: airingInput,
        },
        {
          id: "updates",
          tier: "read",
          description: "What changed on their list lately: the entries updated most recently, and their latest list activity (\"watched episode 5\").",
          input: emptyInput,
        },
        {
          id: "search",
          tier: "read",
          description: 'Looks a title up: params {"query": "Frieren"}. Format, episodes, airing status, season, average score out of 10, genres. Up to 3 matches.',
          input: searchInput,
        },
        {
          id: "stats",
          tier: "read",
          description: "Their anime totals: count, episodes, days watched, mean score out of 10, count per status, top genres.",
          input: emptyInput,
        },
      ],
      secrets: [],
      config: [{ key: "client_id", label: "Client ID", type: "text", placeholder: "From anilist.co › Settings › Developer", required: true }],
    },

    async identify(ctx) {
      const who = await viewer(ctx);
      const avatar = who.avatar?.large ?? who.avatar?.medium ?? undefined;
      return compact({ account: String(who.id), name: who.name, handle: who.name, avatarUrl: avatar ?? undefined });
    },

    async check(ctx) {
      if (!signedIn(ctx).token) return { ok: false, error: "Not signed in." };
      const who = await viewer(ctx);
      return { ok: true, detail: `Signed in as ${who.name}.` };
    },

    async invoke(action, params, ctx) {
      const now = deps.now();
      switch (action) {
        case "watching":
          return read(ctx, action, params, async () => {
            const { total, list } = await entries(ctx, ["CURRENT", "REPEATING"], PER_PAGE_WATCHING);
            return compact({ count: total ?? list.length, watching: list.map((entry) => toEntry(entry, now)), more: total && total > list.length ? total - list.length : undefined });
          });
        case "list": {
          const { status, limit } = listInput.parse(params ?? {});
          return read(ctx, action, { status, limit }, async () => {
            const { total, list } = await entries(ctx, [ANILIST_STATUS[status]], limit ?? 10);
            return compact({ status, count: total ?? list.length, entries: list.map((entry) => toEntry(entry, now, false)) });
          });
        }
        case "airing": {
          const { days = 1 } = airingInput.parse(params ?? {});
          return read(ctx, action, { days }, async () => {
            const watching = await read(ctx, "airing-ids", {}, async () => (await entries(ctx, ["CURRENT", "REPEATING"], 50)).list);
            const ids = watching.map((entry) => entry.media?.id).filter((id): id is number => typeof id === "number");
            const progress = new Map(watching.map((entry) => [entry.media?.id, entry.progress ?? 0]));
            if (!ids.length) return { days, episodes: [], note: "Nothing on their watching list." };
            const from = Math.floor(now / 1000);
            const data = await gql<{ Page: { airingSchedules: { episode: number; airingAt: number; media?: { id?: number; episodes?: number | null; title?: Title } }[] } }>(ctx, QUERIES.airing, {
              mediaIds: ids,
              from: from - 1,
              to: from + days * 86_400,
            });
            const episodes = (data.Page.airingSchedules ?? []).slice(0, 20).map((slot) => {
              const title = pickTitle(slot.media?.title?.english, slot.media?.title?.romaji, slot.media?.title?.native);
              const watched = progress.get(slot.media?.id) ?? 0;
              return compact({
                ...title,
                episode: slot.episode,
                of: slot.media?.episodes ?? undefined,
                airsAt: localIso(slot.airingAt * 1000),
                in: untilWords(slot.airingAt - from),
                behind: slot.episode - 1 - watched > 0 ? slot.episode - 1 - watched : undefined,
              });
            });
            return { days, episodes };
          });
        }
        case "updates":
          return read(ctx, action, params, async () => {
            const data = await gql<{
              changes: { mediaList: RawEntry[] };
              activity: { activities: ({ status?: string; progress?: string | null; createdAt?: number; media?: { title?: Title } } | null)[] };
            }>(ctx, QUERIES.updates, { userId: await userId(ctx) });
            const activity = (data.activity?.activities ?? [])
              .filter((item): item is NonNullable<typeof item> => Boolean(item?.status))
              .map((item) =>
                compact({
                  did: [item.status, item.progress].filter(Boolean).join(" ").slice(0, 60),
                  title: pickTitle(item.media?.title?.english, item.media?.title?.romaji).title,
                  at: isoFromSeconds(item.createdAt),
                }),
              );
            return { changes: (data.changes?.mediaList ?? []).map((entry) => toEntry(entry, now, false)), activity };
          });
        case "search": {
          const { query } = searchInput.parse(params ?? {});
          // Public data: no account needed, and the token isn't sent.
          return cache.read(`public|search|${query.toLowerCase()}`, async () => {
            const data = await gql<{ Page: { media: RawMedia[] } }>(ctx, QUERIES.search, { search: query }, { auth: false });
            return { query, results: (data.Page.media ?? []).map(toFound) };
          });
        }
        case "stats":
          return read(ctx, action, params, async () => {
            const data = await gql<{ Viewer: { statistics?: { anime?: RawStats } } | null }>(ctx, QUERIES.stats, {});
            const anime = data.Viewer?.statistics?.anime;
            if (!anime) throw new Error("it didn't send any stats.");
            const mean = (value: number | null | undefined) => scoreOutOf10(value, typeof value === "number" && value > 10 ? 100 : 10);
            return compact({
              count: anime.count ?? 0,
              episodesWatched: anime.episodesWatched ?? 0,
              daysWatched: Math.round(((anime.minutesWatched ?? 0) / 1440) * 10) / 10,
              meanScore: mean(anime.meanScore),
              byStatus: Object.fromEntries((anime.statuses ?? []).map((entry) => [FROM_ANILIST[entry.status] ?? entry.status.toLowerCase(), entry.count])),
              topGenres: (anime.genres ?? []).map((entry) => compact({ genre: entry.genre, count: entry.count, meanScore: mean(entry.meanScore) })),
            });
          });
        default:
          throw new Error(`no action "${action}"`);
      }
    },
  };
}

type RawMedia = {
  title?: Title;
  format?: string | null;
  episodes?: number | null;
  status?: string | null;
  season?: string | null;
  seasonYear?: number | null;
  meanScore?: number | null;
  weightedScore?: number | null;
  genres?: string[] | null;
};

type RawStats = {
  count?: number;
  meanScore?: number | null;
  episodesWatched?: number;
  minutesWatched?: number;
  statuses?: { status: string; count: number }[];
  genres?: { genre: string; count: number; meanScore?: number | null }[];
};

/** One list row, small: title (+ native), status, progress, score, next episode, last updated. */
export function toEntry(raw: RawEntry, now: number, withNext = true): Entry {
  const title = pickTitle(raw.media?.title?.english, raw.media?.title?.romaji, raw.media?.title?.native);
  const next = withNext ? raw.media?.nextAiringEpisode : null;
  return compact({
    ...title,
    status: FROM_ANILIST[raw.status ?? ""] ?? "watching",
    progress: progressText(raw.progress, raw.media?.episodes),
    score: scoreOutOf10(raw.score),
    nextEpisode: next ? { episode: next.episode, airsAt: localIso(next.airingAt * 1000), in: untilWords(next.airingAt - Math.floor(now / 1000)) } : undefined,
    /** Aired episodes not yet watched. */
    behind: next && next.episode - 1 - (raw.progress ?? 0) > 0 ? next.episode - 1 - (raw.progress ?? 0) : undefined,
    updated: isoFromSeconds(raw.updatedAt)?.slice(0, 10),
  }) as Entry;
}

export function toFound(raw: RawMedia): Found {
  const title = pickTitle(raw.title?.english, raw.title?.romaji, raw.title?.native);
  const romaji = raw.title?.romaji?.trim();
  return compact({
    ...title,
    romaji: romaji && romaji !== title.title ? romaji : undefined,
    format: formatWord(raw.format),
    episodes: raw.episodes ?? undefined,
    status: airingWord(raw.status),
    season: seasonWord(raw.season, raw.seasonYear),
    score: scoreOutOf10(raw.weightedScore ?? raw.meanScore, 100),
    genres: raw.genres?.length ? raw.genres.slice(0, 5) : undefined,
  }) as Found;
}

export const anilistConnector = createAniListConnector();
