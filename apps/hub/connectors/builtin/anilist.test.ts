import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";
import { CONNECTOR_GUIDE, createConnectors } from "../gateway.ts";
import { createConnectorSecrets } from "../secrets.ts";
import { createConnectorStore } from "../store.ts";
import { NeedsRefresh, type AdapterContext, type ConnectorAccount } from "../types.ts";
import { ANILIST_ENDPOINT, ANILIST_STATUS, anilistConnector, createAniListConnector, QUERIES } from "./anilist.ts";
import { CACHE_MS, type HttpDeps } from "./anime.ts";

/** A made-up token: never a real one. */
const TOKEN = "fake-anilist-token-0001";
const NOW = Date.parse("2026-12-06T10:00:00Z");
const NOW_S = NOW / 1000;

type Sent = { url: string; auth: string | null; query: string; variables: Record<string, unknown> };
type Reply = { status?: number; headers?: Record<string, string>; body: unknown };

/** A stubbed fetch: answers by which fixed query was sent, and keeps what was sent. */
function fakeAniList(answer: (sent: Sent) => Reply) {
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
      const body = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
      const headers = new Headers(init.headers);
      const entry = { url, auth: headers.get("authorization"), query: body.query, variables: body.variables };
      sent.push(entry);
      const reply = answer(entry);
      return new Response(JSON.stringify(reply.body), {
        status: reply.status ?? 200,
        headers: { "Content-Type": "application/json", "X-RateLimit-Limit": "90", "X-RateLimit-Remaining": "80", ...reply.headers },
      });
    }) as typeof fetch,
  };
  return { deps, sent, slept, tick: (ms: number) => (clock += ms) };
}

const account: ConnectorAccount = { account: "5001", name: "Sunny", handle: "Sunny", email: null, avatarUrl: null, status: "ready", connectedAt: "2026-12-06T09:00:00Z" };
const ctxOf = (token: string | null = TOKEN): AdapterContext => ({
  config: { client_id: "12345" },
  secret: (key) => (key === "token" ? token ?? undefined : undefined),
  secretFor: (_who, key) => (key === "token" ? token ?? undefined : undefined),
  account: "5001",
  accounts: [account],
  signal: new AbortController().signal,
});

const frieren = {
  status: "CURRENT",
  progress: 5,
  score: 9,
  updatedAt: NOW_S - 3600,
  media: { id: 154587, episodes: 28, title: { english: "Frieren: Beyond Journey's End", romaji: "Sousou no Frieren", native: "葬送のフリーレン" }, nextAiringEpisode: { episode: 8, airingAt: NOW_S + 13 * 3600 } },
};
const meshi = {
  status: "REPEATING",
  progress: 2,
  score: 0,
  updatedAt: NOW_S - 86_400,
  media: { id: 153518, episodes: null, title: { english: null, romaji: "Dungeon Meshi", native: "ダンジョン飯" }, nextAiringEpisode: null },
};

function standard(sent: Sent): Reply {
  if (sent.query === QUERIES.viewer) return { body: { data: { Viewer: { id: 5001, name: "Sunny", avatar: { large: "https://img.anili.st/user/5001.png" } } } } };
  if (sent.query === QUERIES.list) return { body: { data: { Page: { pageInfo: { total: 2 }, mediaList: [frieren, meshi] } } } };
  if (sent.query === QUERIES.airing)
    return {
      body: {
        data: {
          Page: {
            airingSchedules: [
              { episode: 8, airingAt: NOW_S + 13 * 3600, media: { id: 154587, episodes: 28, title: frieren.media.title } },
              { episode: 9, airingAt: NOW_S + 7 * 86_400 - 60, media: { id: 154587, episodes: 28, title: frieren.media.title } },
            ],
          },
        },
      },
    };
  if (sent.query === QUERIES.updates)
    return {
      body: {
        data: {
          changes: { mediaList: [frieren] },
          activity: { activities: [{ status: "watched episode", progress: "5", createdAt: NOW_S - 3600, media: { title: frieren.media.title } }, {}, null] },
        },
      },
    };
  if (sent.query === QUERIES.search)
    return {
      body: {
        data: {
          Page: {
            media: [
              { title: { english: "Kaiju No. 8", romaji: "Kaijuu 8-gou", native: "怪獣８号" }, format: "TV", episodes: 12, status: "FINISHED", season: "SPRING", seasonYear: 2024, meanScore: 77, weightedScore: 78, genres: ["Action", "Sci-Fi"], description: "dropped" },
            ],
          },
        },
      },
    };
  if (sent.query === QUERIES.stats)
    return {
      body: {
        data: {
          Viewer: {
            statistics: {
              anime: {
                count: 120,
                meanScore: 76.4,
                episodesWatched: 1500,
                minutesWatched: 36_000,
                statuses: [{ status: "COMPLETED", count: 90 }, { status: "PLANNING", count: 20 }, { status: "CURRENT", count: 10 }],
                genres: [{ genre: "Fantasy", count: 40, meanScore: 80 }, { genre: "Slice of Life", count: 30, meanScore: 78.5 }],
              },
            },
          },
        },
      },
    };
  return { status: 400, body: { errors: [{ message: "unexpected query" }] } };
}

describe("AniList connector", () => {
  it("has a sign-in, read-only manifest", () => {
    const { manifest } = anilistConnector;
    assert.equal(manifest.id, "anilist");
    assert.equal(manifest.name, "AniList");
    assert.equal(manifest.category, "media");
    assert.equal(manifest.docs, "anilist.md");
    assert.ok(manifest.icon);
    assert.deepEqual(manifest.auth, { kind: "oauth", provider: "anilist", flow: "implicit", scopes: [], multiAccount: false });
    assert.deepEqual(manifest.secrets, []);
    assert.deepEqual(manifest.config.map((field) => [field.key, field.type, field.required]), [["client_id", "text", true]]);
    assert.deepEqual(manifest.actions.map((action) => [action.id, action.tier]), [
      ["watching", "read"], ["list", "read"], ["airing", "read"], ["updates", "read"], ["search", "read"], ["stats", "read"],
    ]);
    const input = (id: string) => manifest.actions.find((action) => action.id === id)!.input;
    assert.equal(input("list").safeParse({ status: "planning", limit: 20 }).success, true);
    assert.equal(input("list").safeParse({ status: "plan_to_watch" }).success, false);
    assert.equal(input("list").safeParse({ status: "watching", limit: 21 }).success, false);
    assert.equal(input("airing").safeParse({ days: 7 }).success, true);
    assert.equal(input("airing").safeParse({ days: 8 }).success, false);
    assert.equal(input("search").safeParse({ query: "" }).success, false);
    assert.equal(input("search").safeParse({ query: "x", raw: "{ Viewer }" }).success, false);
    assert.equal(input("watching").safeParse({ query: "mutation" }).success, false);
    // Fixed queries only, none of them a change.
    for (const query of Object.values(QUERIES)) assert.equal(/mutation/i.test(query), false);
  });

  it("maps every status to AniList's names", () => {
    assert.deepEqual(ANILIST_STATUS, { watching: "CURRENT", planning: "PLANNING", completed: "COMPLETED", paused: "PAUSED", dropped: "DROPPED", rewatching: "REPEATING" });
  });

  it("identifies the signed-in account and checks it", async () => {
    const fake = fakeAniList(standard);
    const adapter = createAniListConnector(fake.deps);
    assert.deepEqual(await adapter.identify!(ctxOf()), { account: "5001", name: "Sunny", handle: "Sunny", avatarUrl: "https://img.anili.st/user/5001.png" });
    assert.equal(fake.sent[0]!.url, ANILIST_ENDPOINT);
    assert.equal(fake.sent[0]!.auth, `Bearer ${TOKEN}`);
    assert.deepEqual(await adapter.check!(ctxOf()), { ok: true, detail: "Signed in as Sunny." });
    assert.deepEqual(await adapter.check!(ctxOf(null)), { ok: false, error: "Not signed in." });
  });

  it("reads what they're watching, with progress, score and the next episode", async () => {
    const fake = fakeAniList(standard);
    const adapter = createAniListConnector(fake.deps);
    const result = (await adapter.invoke("watching", {}, ctxOf())) as { count: number; watching: Record<string, unknown>[] };
    assert.deepEqual(fake.sent[0]!.variables, { userId: 5001, statuses: ["CURRENT", "REPEATING"], perPage: 12 });
    assert.equal(result.count, 2);
    const [first, second] = result.watching;
    assert.equal(first!.title, "Frieren: Beyond Journey's End");
    assert.equal(first!.native, "葬送のフリーレン");
    assert.equal(first!.progress, "5 / 28");
    assert.equal(first!.score, 9);
    assert.equal(first!.behind, 2);
    assert.deepEqual((first!.nextEpisode as { episode: number; in: string }).episode, 8);
    assert.equal((first!.nextEpisode as { in: string }).in, "13 h");
    assert.match((first!.nextEpisode as { airsAt: string }).airsAt, /^2026-12-0[67]T\d\d:\d\d[+-]\d\d:\d\d$/);
    assert.equal(first!.updated, "2026-12-06");
    // Romaji when there's no English title; unscored and unknown totals left plain.
    assert.deepEqual(second, { title: "Dungeon Meshi", native: "ダンジョン飯", status: "rewatching", progress: "2 / ?", updated: "2026-12-05" });
  });

  it("lists one status, mapped to AniList's name", async () => {
    const fake = fakeAniList(standard);
    const adapter = createAniListConnector(fake.deps);
    for (const [ours, theirs] of Object.entries(ANILIST_STATUS)) {
      await adapter.invoke("list", { status: ours, limit: 3 }, ctxOf());
      assert.deepEqual(fake.sent.at(-1)!.variables, { userId: 5001, statuses: [theirs], perPage: 3 });
    }
    const result = (await adapter.invoke("list", { status: "paused" }, ctxOf())) as { status: string; entries: Record<string, unknown>[] };
    assert.equal(fake.sent.at(-1)!.variables.perPage, 10);
    assert.equal(result.status, "paused");
    assert.equal("nextEpisode" in result.entries[0]!, false);
    await assert.rejects(adapter.invoke("list", { status: "on_hold" }, ctxOf()));
  });

  it("finds episodes airing soon from the watching list", async () => {
    const fake = fakeAniList(standard);
    const adapter = createAniListConnector(fake.deps);
    const result = (await adapter.invoke("airing", { days: 7 }, ctxOf())) as { days: number; episodes: Record<string, unknown>[] };
    assert.equal(fake.sent.length, 2);
    assert.deepEqual(fake.sent[1]!.variables, { mediaIds: [154587, 153518], from: NOW_S - 1, to: NOW_S + 7 * 86_400 });
    assert.equal(result.episodes.length, 2);
    assert.equal(result.episodes[0]!.title, "Frieren: Beyond Journey's End");
    assert.equal(result.episodes[0]!.episode, 8);
    assert.equal(result.episodes[0]!.of, 28);
    assert.equal(result.episodes[0]!.behind, 2);
    assert.equal(result.episodes[1]!.in, "6 days 23 h");
    // Default: a day ahead. The watching ids are reused from the cache.
    await adapter.invoke("airing", {}, ctxOf());
    assert.equal(fake.sent.length, 3);
    assert.equal(fake.sent[2]!.variables.to, NOW_S + 86_400);
  });

  it("says plainly when nothing is being watched", async () => {
    const fake = fakeAniList((sent) => (sent.query === QUERIES.list ? { body: { data: { Page: { pageInfo: { total: 0 }, mediaList: [] } } } } : standard(sent)));
    const result = await createAniListConnector(fake.deps).invoke("airing", {}, ctxOf());
    assert.deepEqual(result, { days: 1, episodes: [], note: "Nothing on their watching list." });
    assert.equal(fake.sent.length, 1);
  });

  it("reads recent changes and activity", async () => {
    const fake = fakeAniList(standard);
    const result = (await createAniListConnector(fake.deps).invoke("updates", {}, ctxOf())) as { changes: Record<string, unknown>[]; activity: Record<string, unknown>[] };
    assert.deepEqual(fake.sent[0]!.variables, { userId: 5001 });
    assert.equal(result.changes[0]!.title, "Frieren: Beyond Journey's End");
    assert.deepEqual(result.activity, [{ did: "watched episode 5", title: "Frieren: Beyond Journey's End", at: "2026-12-06T09:00:00.000Z" }]);
  });

  it("searches without the account's token, keeping only the fields asked for", async () => {
    const fake = fakeAniList(standard);
    const result = await createAniListConnector(fake.deps).invoke("search", { query: "Kaiju No. 8" }, ctxOf());
    assert.equal(fake.sent[0]!.auth, null);
    assert.deepEqual(fake.sent[0]!.variables, { search: "Kaiju No. 8" });
    assert.deepEqual(result, {
      query: "Kaiju No. 8",
      results: [{ title: "Kaiju No. 8", native: "怪獣８号", romaji: "Kaijuu 8-gou", format: "TV", episodes: 12, status: "finished", season: "Spring 2024", score: 7.8, genres: ["Action", "Sci-Fi"] }],
    });
  });

  it("reads stats: counts, mean score out of 10, top genres", async () => {
    const fake = fakeAniList(standard);
    const result = await createAniListConnector(fake.deps).invoke("stats", {}, ctxOf());
    assert.deepEqual(result, {
      count: 120,
      episodesWatched: 1500,
      daysWatched: 25,
      meanScore: 7.6,
      byStatus: { completed: 90, planning: 20, watching: 10 },
      topGenres: [{ genre: "Fantasy", count: 40, meanScore: 8 }, { genre: "Slice of Life", count: 30, meanScore: 7.9 }],
    });
  });

  it("asks for a fresh sign-in on a 401 or AniList's invalid-token error", async () => {
    const on401 = createAniListConnector(fakeAniList(() => ({ status: 401, body: { errors: [{ message: "Unauthorized.", status: 401 }] } })).deps);
    await assert.rejects(on401.invoke("watching", {}, ctxOf()), (error) => error instanceof NeedsRefresh && error.account === "5001");
    await assert.rejects(on401.identify!(ctxOf()), NeedsRefresh);
    const invalid = createAniListConnector(fakeAniList(() => ({ status: 400, body: { data: null, errors: [{ message: "Invalid token", status: 400 }] } })).deps);
    await assert.rejects(invalid.invoke("stats", {}, ctxOf()), NeedsRefresh);
    // No token at all for the account: the same.
    await assert.rejects(createAniListConnector(fakeAniList(standard).deps).invoke("watching", {}, ctxOf(null)), NeedsRefresh);
  });

  it("turns other errors into one plain line without the token", async () => {
    const fake = fakeAniList(() => ({ status: 500, body: { data: null, errors: [{ message: "Internal Server Error", status: 500 }] } }));
    await assert.rejects(createAniListConnector(fake.deps).invoke("watching", {}, ctxOf()), (error: Error) => error.message === "Internal Server Error (HTTP 500)" && !error.message.includes(TOKEN));
  });

  it("waits out a short 429 once, and refuses a long one without sending more", async () => {
    let calls = 0;
    const short = fakeAniList((sent) => (++calls === 1 ? { status: 429, headers: { "Retry-After": "2", "X-RateLimit-Remaining": "0" }, body: { data: null, errors: [{ message: "Too Many Requests.", status: 429 }] } } : standard(sent)));
    const adapter = createAniListConnector(short.deps);
    const result = (await adapter.invoke("watching", {}, ctxOf())) as { count: number };
    assert.equal(result.count, 2);
    assert.deepEqual(short.slept, [2000]);
    assert.equal(short.sent.length, 2);

    const long = fakeAniList(() => ({ status: 429, headers: { "Retry-After": "30", "X-RateLimit-Remaining": "0" }, body: { data: null, errors: [{ message: "Too Many Requests.", status: 429 }] } }));
    const slow = createAniListConnector(long.deps);
    await assert.rejects(slow.invoke("watching", {}, ctxOf()), /AniList asked for a pause \(too many requests\)\. Try again in about 30 seconds\./);
    assert.equal(long.sent.length, 1);
    assert.deepEqual(long.slept, []);
    // Still in the quiet period: refused at once, nothing sent.
    long.tick(10_000);
    await assert.rejects(slow.invoke("stats", {}, ctxOf()), /about 20 seconds/);
    assert.equal(long.sent.length, 1);
    long.tick(20_000);
    await assert.rejects(slow.invoke("stats", {}, ctxOf()));
    assert.equal(long.sent.length, 2);
  });

  it("paces itself when few requests are left", async () => {
    const fake = fakeAniList((sent) => ({ ...standard(sent), headers: { "X-RateLimit-Limit": "30", "X-RateLimit-Remaining": "1" } }));
    const adapter = createAniListConnector(fake.deps);
    await adapter.invoke("watching", {}, ctxOf());
    await adapter.invoke("stats", {}, ctxOf());
    assert.deepEqual(fake.slept, [2000]);
  });

  it("keeps answers for 60 seconds per account", async () => {
    const fake = fakeAniList(standard);
    const adapter = createAniListConnector(fake.deps);
    await adapter.invoke("watching", {}, ctxOf());
    await adapter.invoke("watching", {}, ctxOf());
    assert.equal(fake.sent.length, 1);
    await adapter.invoke("list", { status: "watching" }, ctxOf());
    assert.equal(fake.sent.length, 2);
    // Another account reads its own.
    const other: AdapterContext = { ...ctxOf(), account: "6002", accounts: [{ ...account, account: "6002" }] };
    await adapter.invoke("watching", {}, other);
    assert.equal(fake.sent.length, 3);
    assert.equal(fake.sent[2]!.variables.userId, 6002);
    fake.tick(CACHE_MS);
    await adapter.invoke("watching", {}, ctxOf());
    assert.equal(fake.sent.length, 4);
    // A failure isn't kept.
    let fail = true;
    const flaky = createAniListConnector(fakeAniList((sent) => (fail ? { status: 500, body: {} } : standard(sent))).deps);
    await assert.rejects(flaky.invoke("stats", {}, ctxOf()));
    fail = false;
    assert.equal(((await flaky.invoke("stats", {}, ctxOf())) as { count: number }).count, 120);
  });

  it("keeps a full watching list small", async () => {
    const many = Array.from({ length: 12 }, (_, index) => ({
      ...frieren,
      media: { ...frieren.media, id: index, title: { english: `A rather long English title for show number ${index}`, romaji: "Romaji", native: "とても長い日本語のタイトルです" } },
    }));
    const fake = fakeAniList((sent) => (sent.query === QUERIES.list ? { body: { data: { Page: { pageInfo: { total: 64 }, mediaList: many } } } } : standard(sent)));
    const result = (await createAniListConnector(fake.deps).invoke("watching", {}, ctxOf())) as { more: number };
    assert.equal(result.more, 52);
    assert.ok(JSON.stringify(result).length < 4000, `${JSON.stringify(result).length} characters`);
  });

  it("refuses unknown actions", async () => {
    await assert.rejects(createAniListConnector(fakeAniList(standard).deps).invoke("update_progress", {}, ctxOf()), /no action/);
  });
});

describe("AniList through the gateway", () => {
  it("signs in, reads, and its context line matches its docs page", async () => {
    const raw = new DatabaseSync(":memory:");
    const fake = fakeAniList(standard);
    const connectors = createConnectors({
      store: createConnectorStore(raw),
      secrets: createConnectorSecrets({}),
      adapters: [createAniListConnector(fake.deps)],
      env: {},
      now: () => NOW,
      master: () => ({ enabled: true, source: "default" }),
    });
    connectors.patch("anilist", { enabled: true, config: { client_id: "12345" } }, { native: true });
    assert.equal(connectors.contextLine(), "[connectors] AniList (not signed in)");
    const signed = await connectors.setAccountSecrets("anilist", "new", { token: TOKEN, expires_at: "2027-12-06T10:00:00Z" });
    assert.ok(signed.ok, JSON.stringify(signed));
    assert.equal(signed.account, "5001");
    const line = connectors.contextLine()!;
    assert.equal(line, `[connectors] AniList (on: @Sunny): watching, list, airing, updates, search, stats. ${CONNECTOR_GUIDE}`);
    const page = readFileSync(new URL("../../../../docs/connectors/anilist.md", import.meta.url), "utf8");
    assert.ok(page.includes(line.replace(`. ${CONNECTOR_GUIDE}`, "").replace("@Sunny", "@yourname")), "docs/connectors/anilist.md shows the context line");

    const read = await connectors.invoke({ connector: "anilist", action: "watching" });
    assert.equal(read.ok, true);
    assert.match(read.content, /Frieren/);
    assert.equal(read.content.includes(TOKEN), false);
  });
});
