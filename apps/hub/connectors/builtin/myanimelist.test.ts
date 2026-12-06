import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";
import { CONNECTOR_GUIDE, createConnectors } from "../gateway.ts";
import { createConnectorSecrets } from "../secrets.ts";
import { createConnectorStore } from "../store.ts";
import { NeedsRefresh, type AdapterContext, type ConnectorAccount } from "../types.ts";
import { CACHE_MS, type HttpDeps } from "./anime.ts";
import { AIRING_UNAVAILABLE, broadcastWords, createMyAnimeListConnector, MAL_API, MAL_STATUS, myAnimeListConnector, topGenres } from "./myanimelist.ts";

/** Made-up values: never real ones. */
const TOKEN = "fake-mal-token-0001";
const CLIENT_ID = "fake-mal-client-id-0002";
const NOW = Date.parse("2026-12-06T10:00:00Z");

type Sent = { path: string; query: Record<string, string>; auth: string | null; clientId: string | null; method: string };
type Reply = { status?: number; headers?: Record<string, string>; body: unknown };

function fakeMal(answer: (sent: Sent) => Reply) {
  let clock = NOW;
  const sent: Sent[] = [];
  const slept: number[] = [];
  const deps: HttpDeps = {
    now: () => clock,
    sleep: async (ms) => {
      slept.push(ms);
      clock += ms;
    },
    fetch: (async (url: string, init: RequestInit) => {
      const parsed = new URL(url);
      assert.equal(`${parsed.origin}/v2`, MAL_API);
      const headers = new Headers(init.headers);
      const entry = {
        path: parsed.pathname.replace(/^\/v2/, ""),
        query: Object.fromEntries(parsed.searchParams),
        auth: headers.get("authorization"),
        clientId: headers.get("x-mal-client-id"),
        method: init.method ?? "GET",
      };
      sent.push(entry);
      const reply = answer(entry);
      return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { "Content-Type": "application/json", ...reply.headers } });
    }) as typeof fetch,
  };
  return { deps, sent, slept, tick: (ms: number) => (clock += ms) };
}

const account: ConnectorAccount = { account: "6548478", name: "rin", handle: "rin", email: null, avatarUrl: null, status: "ready", connectedAt: "2026-12-06T09:00:00Z" };
const ctxOf = (token: string | null = TOKEN): AdapterContext => ({
  config: { client_id: CLIENT_ID },
  secret: (key) => (key === "token" ? token ?? undefined : undefined),
  secretFor: (_who, key) => (key === "token" ? token ?? undefined : undefined),
  account: "6548478",
  accounts: [account],
  signal: new AbortController().signal,
});

const apothecary = {
  node: {
    id: 54492,
    title: "Kusuriya no Hitorigoto",
    alternative_titles: { en: "The Apothecary Diaries", ja: "薬屋のひとりごと" },
    num_episodes: 24,
    status: "currently_airing",
    broadcast: { day_of_the_week: "saturday", start_time: "00:25" },
    genres: [{ id: 8, name: "Drama" }, { id: 7, name: "Mystery" }],
  },
  list_status: { status: "watching", score: 9, num_episodes_watched: 20, is_rewatching: false, updated_at: "2026-12-05T20:00:00+00:00" },
};
const monster = {
  node: { id: 19, title: "Monster", alternative_titles: { en: "", ja: "モンスター" }, num_episodes: 74, status: "finished_airing", genres: [{ id: 8, name: "Drama" }] },
  // The reference's own example spells the watched count this way.
  list_status: { status: "completed", score: 0, num_watched_episodes: 74, is_rewatching: true, updated_at: "2026-12-04T10:00:00+00:00" },
};
const planned = { node: { id: 1, title: "Cowboy Bebop", genres: [{ id: 1, name: "Action" }] }, list_status: { status: "plan_to_watch", score: 0, num_episodes_watched: 0, is_rewatching: false, updated_at: "2026-12-01T10:00:00+00:00" } };

function standard(sent: Sent): Reply {
  if (sent.path === "/users/@me" && sent.query.fields === "picture") return { body: { id: 6548478, name: "rin", picture: "https://cdn.myanimelist.net/images/userimages/6548478.jpg" } };
  if (sent.path === "/users/@me" && sent.query.fields === "anime_statistics")
    return {
      body: {
        id: 6548478,
        name: "rin",
        anime_statistics: { num_items_watching: 2, num_items_completed: 1, num_items_on_hold: 0, num_items_dropped: 0, num_items_plan_to_watch: 997, num_items: 1000, num_days_watched: 0.09, num_episodes: 8, mean_score: 7.9 },
      },
    };
  if (sent.path === "/users/@me/animelist") return { body: { data: [apothecary, monster, planned], paging: {} } };
  if (sent.path === "/anime")
    return {
      body: {
        data: [
          {
            node: {
              id: 19,
              title: "Monster",
              alternative_titles: { en: "Monster", ja: "モンスター", synonyms: [] },
              media_type: "tv",
              num_episodes: 74,
              status: "finished_airing",
              start_season: { year: 2004, season: "spring" },
              mean: 8.88,
              genres: [{ id: 8, name: "Drama" }, { id: 7, name: "Mystery" }],
              synopsis: "not asked for",
            },
          },
        ],
      },
    };
  return { status: 404, body: { error: "not_found" } };
}

describe("MyAnimeList connector", () => {
  it("has a sign-in, read-only manifest", () => {
    const { manifest } = myAnimeListConnector;
    assert.equal(manifest.id, "myanimelist");
    assert.equal(manifest.name, "MyAnimeList");
    assert.equal(manifest.category, "media");
    assert.equal(manifest.docs, "myanimelist.md");
    assert.ok(manifest.icon);
    assert.deepEqual(manifest.auth, { kind: "oauth", provider: "mal", flow: "pkce", scopes: [], multiAccount: false });
    assert.deepEqual(manifest.secrets.map((secret) => [secret.key, secret.optional]), [["client_secret", true]]);
    assert.deepEqual(manifest.config.map((field) => [field.key, field.required]), [["client_id", true]]);
    assert.deepEqual(manifest.actions.map((action) => [action.id, action.tier]), [
      ["watching", "read"], ["list", "read"], ["airing", "read"], ["updates", "read"], ["search", "read"], ["stats", "read"],
    ]);
  });

  it("maps statuses to MyAnimeList's names, with rewatching as its flag", async () => {
    assert.deepEqual(MAL_STATUS, { watching: "watching", planning: "plan_to_watch", completed: "completed", paused: "on_hold", dropped: "dropped" });
    const fake = fakeMal(standard);
    const adapter = createMyAnimeListConnector(fake.deps);
    for (const [ours, theirs] of Object.entries(MAL_STATUS)) {
      await adapter.invoke("list", { status: ours, limit: 4 }, ctxOf());
      assert.deepEqual(fake.sent.at(-1)!.query, { fields: "list_status,num_episodes,alternative_titles,status,broadcast", nsfw: "true", status: theirs, sort: "list_updated_at", limit: "4" });
    }
    const rewatching = (await adapter.invoke("list", { status: "rewatching" }, ctxOf())) as { entries: { title: string; status: string }[] };
    assert.equal(fake.sent.at(-1)!.query.status, undefined);
    assert.deepEqual(rewatching.entries.map((entry) => [entry.title, entry.status]), [["Monster", "rewatching"]]);
  });

  it("identifies the signed-in account with its picture, and checks it", async () => {
    const fake = fakeMal(standard);
    const adapter = createMyAnimeListConnector(fake.deps);
    assert.deepEqual(await adapter.identify!(ctxOf()), { account: "6548478", name: "rin", handle: "rin", avatarUrl: "https://cdn.myanimelist.net/images/userimages/6548478.jpg" });
    assert.equal(fake.sent[0]!.auth, `Bearer ${TOKEN}`);
    assert.equal(fake.sent[0]!.method, "GET");
    assert.deepEqual(await adapter.check!(ctxOf()), { ok: true, detail: "Signed in as rin." });
    assert.deepEqual(await adapter.check!(ctxOf(null)), { ok: false, error: "Not signed in." });
  });

  it("reads what they're watching in AniList's shape", async () => {
    const fake = fakeMal(standard);
    const result = (await createMyAnimeListConnector(fake.deps).invoke("watching", {}, ctxOf())) as { watching: Record<string, unknown>[] };
    assert.deepEqual(fake.sent[0]!.query, { fields: "list_status,num_episodes,alternative_titles,status,broadcast", nsfw: "true", status: "watching", sort: "list_updated_at", limit: "13" });
    assert.deepEqual(result.watching[0], {
      title: "The Apothecary Diaries",
      native: "薬屋のひとりごと",
      status: "watching",
      progress: "20 / 24",
      score: 9,
      airs: "Saturdays 00:25 JST",
      updated: "2026-12-05",
    });
    // No English title: the main (romaji) one; unscored left out; either spelling of the count.
    assert.deepEqual(result.watching[1], { title: "Monster", native: "モンスター", status: "rewatching", progress: "74 / 74", updated: "2026-12-04" });
  });

  it("says it has no airing schedule and points at AniList", async () => {
    const fake = fakeMal(standard);
    assert.deepEqual(await createMyAnimeListConnector(fake.deps).invoke("airing", { days: 3 }, ctxOf()), { available: false, note: AIRING_UNAVAILABLE });
    assert.match(AIRING_UNAVAILABLE, /AniList/);
    assert.equal(fake.sent.length, 0);
  });

  it("reads recent changes", async () => {
    const fake = fakeMal(standard);
    const result = (await createMyAnimeListConnector(fake.deps).invoke("updates", {}, ctxOf())) as { changes: { title: string }[] };
    assert.deepEqual(fake.sent[0]!.query, { fields: "list_status,num_episodes,alternative_titles,status,broadcast", nsfw: "true", sort: "list_updated_at", limit: "8" });
    assert.deepEqual(result.changes.map((entry) => entry.title), ["The Apothecary Diaries", "Monster", "Cowboy Bebop"]);
  });

  it("searches with the client ID, not the token", async () => {
    const fake = fakeMal(standard);
    const result = await createMyAnimeListConnector(fake.deps).invoke("search", { query: "Monster" }, ctxOf());
    assert.equal(fake.sent[0]!.auth, null);
    assert.equal(fake.sent[0]!.clientId, CLIENT_ID);
    assert.deepEqual(fake.sent[0]!.query, { q: "Monster", limit: "3", fields: "alternative_titles,media_type,num_episodes,status,start_season,mean,genres" });
    assert.deepEqual(result, {
      query: "Monster",
      results: [{ title: "Monster", native: "モンスター", format: "TV", episodes: 74, status: "finished", season: "Spring 2004", score: 8.9, genres: ["Drama", "Mystery"] }],
    });
  });

  it("reads stats with top genres from the list", async () => {
    const fake = fakeMal(standard);
    const result = await createMyAnimeListConnector(fake.deps).invoke("stats", {}, ctxOf());
    assert.deepEqual(result, {
      count: 1000,
      episodesWatched: 8,
      daysWatched: 0.1,
      meanScore: 7.9,
      byStatus: { watching: 2, planning: 997, completed: 1, paused: 0, dropped: 0 },
      topGenres: [{ genre: "Drama", count: 2, meanScore: 9 }, { genre: "Mystery", count: 1, meanScore: 9 }],
    });
    assert.deepEqual(fake.sent.map((entry) => entry.path), ["/users/@me", "/users/@me/animelist"]);
    assert.equal(fake.sent[1]!.query.limit, "300");
    assert.deepEqual(topGenres([]), []);
  });

  it("words the broadcast slot", () => {
    assert.equal(broadcastWords({ day_of_the_week: "sunday", start_time: "23:00" }), "Sundays 23:00 JST");
    assert.equal(broadcastWords({ day_of_the_week: "other" }), undefined);
    assert.equal(broadcastWords(null), undefined);
  });

  it("asks for a fresh sign-in on a 401", async () => {
    const fake = fakeMal(() => ({ status: 401, headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' }, body: { error: "invalid_token" } }));
    const adapter = createMyAnimeListConnector(fake.deps);
    await assert.rejects(adapter.invoke("watching", {}, ctxOf()), (error) => error instanceof NeedsRefresh && error.account === "6548478");
    await assert.rejects(adapter.identify!(ctxOf()), NeedsRefresh);
    await assert.rejects(createMyAnimeListConnector(fakeMal(standard).deps).invoke("stats", {}, ctxOf(null)), NeedsRefresh);
  });

  it("says a 403 is MyAnimeList limiting, and other errors plainly", async () => {
    await assert.rejects(createMyAnimeListConnector(fakeMal(() => ({ status: 403, body: {} })).deps).invoke("watching", {}, ctxOf()), /may be limiting requests/);
    await assert.rejects(createMyAnimeListConnector(fakeMal(() => ({ status: 400, body: { error: "invalid_parameter", message: "bad q" } })).deps).invoke("search", { query: "x" }, ctxOf()), /^Error: invalid_parameter: bad q \(HTTP 400\)$/);
  });

  it("waits out a short 429 once and refuses a long one", async () => {
    let calls = 0;
    const short = fakeMal((sent) => (++calls === 1 ? { status: 429, headers: { "Retry-After": "1" }, body: {} } : standard(sent)));
    await createMyAnimeListConnector(short.deps).invoke("updates", {}, ctxOf());
    assert.deepEqual(short.slept, [1000]);
    assert.equal(short.sent.length, 2);
    const long = fakeMal(() => ({ status: 429, headers: { "Retry-After": "45" }, body: {} }));
    await assert.rejects(createMyAnimeListConnector(long.deps).invoke("updates", {}, ctxOf()), /MyAnimeList asked for a pause.*45 seconds/);
    assert.equal(long.sent.length, 1);
  });

  it("keeps answers for 60 seconds", async () => {
    const fake = fakeMal(standard);
    const adapter = createMyAnimeListConnector(fake.deps);
    await adapter.invoke("watching", {}, ctxOf());
    await adapter.invoke("watching", {}, ctxOf());
    assert.equal(fake.sent.length, 1);
    fake.tick(CACHE_MS);
    await adapter.invoke("watching", {}, ctxOf());
    assert.equal(fake.sent.length, 2);
  });

  it("keeps a full watching list small", async () => {
    const many = Array.from({ length: 20 }, (_, index) => ({ ...apothecary, node: { ...apothecary.node, id: index, alternative_titles: { en: `A rather long English title for show number ${index}`, ja: "とても長い日本語のタイトルです" } } }));
    const fake = fakeMal(() => ({ body: { data: many } }));
    const result = (await createMyAnimeListConnector(fake.deps).invoke("watching", {}, ctxOf())) as { watching: unknown[]; more?: boolean };
    assert.equal(result.watching.length, 12);
    assert.equal(result.more, true);
    assert.ok(JSON.stringify(result).length < 4000, `${JSON.stringify(result).length} characters`);
  });
});

describe("MyAnimeList through the gateway", () => {
  it("signs in, reads, and its context line matches its docs page", async () => {
    const raw = new DatabaseSync(":memory:");
    const fake = fakeMal(standard);
    const connectors = createConnectors({
      store: createConnectorStore(raw),
      secrets: createConnectorSecrets({}),
      adapters: [createMyAnimeListConnector(fake.deps)],
      env: {},
      now: () => NOW,
      master: () => ({ enabled: true, source: "default" }),
    });
    connectors.patch("myanimelist", { enabled: true, config: { client_id: CLIENT_ID } }, { native: true });
    assert.equal(connectors.contextLine(), "[connectors] MyAnimeList (not signed in)");
    const signed = await connectors.setAccountSecrets("myanimelist", "new", { token: TOKEN, expires_at: "2026-12-06T11:00:00Z" });
    assert.ok(signed.ok, JSON.stringify(signed));
    const line = connectors.contextLine()!;
    assert.equal(line, `[connectors] MyAnimeList (on: @rin): watching, list, airing, updates, search, stats. ${CONNECTOR_GUIDE}`);
    const page = readFileSync(new URL("../../../../docs/connectors/myanimelist.md", import.meta.url), "utf8");
    assert.ok(page.includes(line.replace(`. ${CONNECTOR_GUIDE}`, "").replace("@rin", "@yourname")), "docs/connectors/myanimelist.md shows the context line");
    const read = await connectors.invoke({ connector: "myanimelist", action: "watching" });
    assert.equal(read.ok, true);
    assert.match(read.content, /Apothecary/);
    assert.equal(read.content.includes(TOKEN), false);
  });
});
