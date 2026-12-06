import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";
import { createConnectors, type ConnectorChange } from "../gateway.ts";
import { createConnectorSecrets } from "../secrets.ts";
import { createConnectorStore } from "../store.ts";
import { NeedsRefresh, type AdapterContext } from "../types.ts";
import { API_VERSION, CACHE_MS, createGithubConnector, githubConnector, parseRepo } from "./github.ts";

/**
 * GitHub with a stubbed fetch. REST fixtures follow GitHub's REST docs (users, commits, pulls,
 * releases, workflow runs, workflow jobs, workflows); GraphQL fixtures are the shapes a live
 * GitHub answered to these same queries (search, viewer.repositories, pullRequest).
 */

const TOKEN = "ghu_fakeUserAccessToken000000000000001";
const NOW = Date.parse("2026-12-06T12:00:00Z");
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();

const USER = { id: 4242, login: "octo", name: "Octo Cat", avatar_url: "https://avatars.githubusercontent.com/u/4242?v=4" };
const rollup = (state: string) => ({ nodes: [{ commit: { statusCheckRollup: { state } } }] });

const GRAPHQL: Record<string, unknown> = {
  NeedsMe: {
    data: {
      review: { issueCount: 1, nodes: [{ number: 214, title: "Faster boot", url: "https://github.com/acme/app/pull/214", updatedAt: iso(60 * 26), isDraft: false, author: { login: "amy" }, repository: { nameWithOwner: "acme/app" } }] },
      mine: {
        issueCount: 2,
        nodes: [
          { number: 7, title: "Fix the stage", url: "https://github.com/octo/nefarith/pull/7", updatedAt: iso(20), isDraft: false, reviewDecision: "APPROVED", repository: { nameWithOwner: "octo/nefarith" }, commits: rollup("SUCCESS") },
          { number: 8, title: "WIP voices", url: "https://github.com/octo/nefarith/pull/8", updatedAt: iso(90), isDraft: true, reviewDecision: null, repository: { nameWithOwner: "octo/nefarith" }, commits: { nodes: [{ commit: { statusCheckRollup: null } }] } },
        ],
      },
      assigned: { issueCount: 1, nodes: [{ number: 31, title: "Crash on wake", url: "https://github.com/octo/nefarith/issues/31", updatedAt: iso(5), repository: { nameWithOwner: "octo/nefarith" } }, {}] },
    },
  },
  Repos: {
    data: {
      viewer: {
        repositories: {
          nodes: [
            { nameWithOwner: "octo/nefarith", isPrivate: true, pushedAt: iso(30), pullRequests: { totalCount: 2 }, issues: { totalCount: 5 }, defaultBranchRef: { name: "main", target: { statusCheckRollup: { state: "FAILURE" } } } },
            { nameWithOwner: "octo/dotfiles", isPrivate: false, pushedAt: iso(60 * 24 * 3), pullRequests: { totalCount: 0 }, issues: { totalCount: 0 }, defaultBranchRef: { name: "master", target: { statusCheckRollup: null } } },
          ],
        },
      },
    },
  },
  PullRequest: {
    data: {
      repository: {
        pullRequest: {
          number: 7, title: "Fix the stage", url: "https://github.com/octo/nefarith/pull/7", state: "OPEN", isDraft: false, merged: false, mergedAt: null,
          createdAt: iso(60 * 48), updatedAt: iso(20), author: { login: "octo" }, baseRefName: "main", headRefName: "fix/stage",
          reviewDecision: "CHANGES_REQUESTED", mergeable: "MERGEABLE", changedFiles: 9, additions: 120, deletions: 30, comments: { totalCount: 4 },
          reviews: { nodes: [{ author: { login: "amy" }, state: "APPROVED" }, { author: { login: "amy" }, state: "COMMENTED" }, { author: { login: "sunny" }, state: "CHANGES_REQUESTED" }] },
          reviewRequests: { nodes: [{ requestedReviewer: { login: "yuri" } }, { requestedReviewer: { name: "core" } }] },
          commits: { nodes: [{ commit: { oid: "abc", statusCheckRollup: { state: "FAILURE", contexts: { totalCount: 3, nodes: [
            { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE" },
            { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
            { __typename: "StatusContext", context: "ci/netlify", state: "PENDING" },
          ] } } } }] },
        },
      },
    },
  },
};

const commit = (sha: string, message: string, minutesAgo: number, login: string | null = "octo") => ({
  sha,
  html_url: `https://github.com/octo/nefarith/commit/${sha}`,
  commit: { message, author: { name: "Octo Cat", email: "octo@example.com", date: iso(minutesAgo) } },
  author: login ? { login } : null,
});
const run = (id: number, workflowId: number, name: string, conclusion: string | null, minutesAgo: number, tookMinutes = 3, branch = "main") => ({
  id, name, workflow_id: workflowId, head_branch: branch, head_sha: `sha${id}0000000`, event: "push",
  status: conclusion ? "completed" : "in_progress", conclusion,
  run_started_at: iso(minutesAgo), created_at: iso(minutesAgo), updated_at: iso(minutesAgo - tookMinutes),
  html_url: `https://github.com/octo/nefarith/actions/runs/${id}`,
});
const RUNS = { total_count: 3, workflow_runs: [run(903, 1, "CI", "failure", 20), run(902, 2, "Release", "success", 60, 5), run(901, 1, "CI", "success", 120)] };

const REST: Record<string, unknown> = {
  "/user": USER,
  "/repos/octo/nefarith": { full_name: "octo/nefarith", default_branch: "main", description: "Companions on your Mac", private: true, archived: false, pushed_at: iso(30), open_issues_count: 7 },
  "/repos/octo/nefarith/commits": [commit("1111111aaaa", "feat: stage lights\n\nlong body", 30), commit("2222222bbbb", "fix: voices", 200, null)],
  "/repos/octo/nefarith/pulls": [{ number: 7, title: "Fix the stage", draft: false, user: { login: "octo" }, updated_at: iso(20) }],
  "/repos/octo/nefarith/releases/latest": { tag_name: "v0.8.2", name: "Voices", published_at: iso(60 * 24 * 2) },
  "/repos/octo/nefarith/actions/runs": RUNS,
  "/repos/octo/nefarith/actions/runs/903/jobs": {
    total_count: 2,
    jobs: [
      { name: "test", conclusion: "failure", steps: [{ name: "Set up job", conclusion: "success" }, { name: "Run npm test", conclusion: "failure" }] },
      { name: "build", conclusion: "success", steps: [] },
    ],
  },
  "/repos/octo/nefarith/actions/workflows": {
    total_count: 3,
    workflows: [
      { id: 1, name: "CI", path: ".github/workflows/ci.yml", state: "active" },
      { id: 2, name: "Release", path: ".github/workflows/release.yml", state: "active" },
      { id: 3, name: "Old nightly", path: ".github/workflows/nightly.yml", state: "disabled_manually" },
    ],
  },
};

type Seen = { method: string; url: URL; headers: Record<string, string>; body: { query?: string; variables?: Record<string, unknown> } | null };
type Answer = { status?: number; body: unknown; headers?: Record<string, string> };

function stub(override?: (seen: Seen) => Answer | undefined) {
  const seen: Seen[] = [];
  let clock = NOW;
  const fetch = async (raw: string, init?: RequestInit) => {
    const entry: Seen = {
      method: init?.method ?? "GET",
      url: new URL(raw),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    };
    seen.push(entry);
    let answer = override?.(entry);
    if (!answer) {
      if (entry.url.pathname === "/graphql") {
        const name = /query (\w+)/.exec(entry.body?.query ?? "")?.[1] ?? "";
        answer = GRAPHQL[name] ? { body: GRAPHQL[name] } : { body: { errors: [{ message: "unknown query" }] } };
      } else {
        answer = entry.url.pathname in REST ? { body: REST[entry.url.pathname] } : { status: 404, body: { message: "Not Found" } };
      }
    }
    return new Response(JSON.stringify(answer.body), {
      status: answer.status ?? 200,
      headers: { "content-type": "application/json", "x-ratelimit-remaining": "4990", "x-ratelimit-reset": String(NOW / 1000 + 3600), "x-ratelimit-resource": entry.url.pathname === "/graphql" ? "graphql" : "core", ...answer.headers },
    });
  };
  return { seen, adapter: createGithubConnector({ fetch, now: () => clock }), tick: (ms: number) => (clock += ms) };
}

const signal = new AbortController().signal;
function ctxOf(token: string | undefined = TOKEN, account = "4242"): AdapterContext {
  return { config: { client_id: "Iv23liFakeClientId" }, secret: (key) => (key === "token" ? token : undefined), secretFor: () => undefined, accounts: [], account, signal };
}

describe("GitHub connector", () => {
  it("signs in with a GitHub App's device flow and only reads", () => {
    const { manifest } = githubConnector;
    assert.equal(manifest.id, "github");
    assert.equal(manifest.category, "coding");
    assert.equal(manifest.docs, "github.md");
    assert.deepEqual(manifest.auth, { kind: "oauth", provider: "github", flow: "device", scopes: [], multiAccount: false });
    assert.deepEqual(manifest.secrets, []);
    assert.deepEqual(manifest.config.map((field) => [field.key, field.type, field.required]), [["client_id", "text", true]]);
    assert.deepEqual(manifest.actions.map((action) => action.id), ["needs_me", "repos", "repo_status", "commits", "pr", "ci", "workflows"]);
    assert.ok(manifest.actions.every((action) => action.tier === "read"));
    const input = (id: string) => manifest.actions.find((action) => action.id === id)!.input;
    assert.equal(input("pr").safeParse({ repo: "octo/nefarith", number: 7 }).success, true);
    assert.equal(input("pr").safeParse({ repo: "octo/nefarith", number: 0 }).success, false);
    assert.equal(input("repos").safeParse({ limit: 21 }).success, false);
    assert.equal(input("commits").safeParse({ repo: "x", since: "yesterday-ish" }).success, false);
    assert.equal(input("commits").safeParse({ repo: "x", since: "2026-12-01", limit: 5 }).success, true);
    assert.equal(input("ci").safeParse({ repo: "x", branch: "feat/a b" }).success, false);
    assert.equal(input("workflows").safeParse({ repo: "x", token: "y" }).success, false);
  });

  it("reads a repository as owner/name, a bare name or a link", () => {
    assert.deepEqual(parseRepo("octo/nefarith"), { owner: "octo", name: "nefarith" });
    assert.deepEqual(parseRepo("nefarith"), { name: "nefarith" });
    assert.deepEqual(parseRepo("https://github.com/octo/nefarith.git"), { owner: "octo", name: "nefarith" });
    assert.throws(() => parseRepo("octo/../etc"), /isn't a repository/);
    assert.throws(() => parseRepo("a/b/c"), /isn't a repository/);
    assert.throws(() => parseRepo(".."), /isn't a repository/);
  });

  it("identifies the account from GET /user with the right headers", async () => {
    const { adapter, seen } = stub();
    assert.deepEqual(await adapter.identify!(ctxOf()), { account: "4242", name: "Octo Cat", handle: "octo", avatarUrl: USER.avatar_url });
    assert.equal(seen[0]!.url.toString(), "https://api.github.com/user");
    assert.deepEqual(seen[0]!.headers, {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${TOKEN}`,
      "X-GitHub-Api-Version": API_VERSION,
      "User-Agent": "nefarith-hub",
    });
    assert.deepEqual(await adapter.check!(ctxOf()), { ok: true, detail: "Signed in as @octo. 4990 requests left this hour." });
  });

  it("answers needs_me from three searches in one GraphQL request", async () => {
    const { adapter, seen } = stub();
    const result = (await adapter.invoke("needs_me", {}, ctxOf())) as Record<string, any>;
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.method, "POST");
    const variables = seen[0]!.body!.variables!;
    assert.match(String(variables.review), /is:pr.*review-requested:@me/);
    assert.match(String(variables.mine), /is:pr.*author:@me/);
    assert.match(String(variables.assigned), /is:issue.*assignee:@me/);
    assert.deepEqual(result.reviewRequested.prs, [{ repo: "acme/app", number: 214, title: "Faster boot", updated: "1 day, 2 hours ago", by: "amy" }]);
    assert.deepEqual(result.myOpenPrs.prs.map((pr: { number: number; review: string; checks: string }) => [pr.number, pr.review, pr.checks]), [[7, "approved", "success"], [8, "none", "none"]]);
    assert.equal(result.myOpenPrs.prs[1].draft, true);
    assert.equal(result.assignedIssues.issues.length, 1);
    assert.equal("rateLimit" in result, false);
  });

  it("lists recent repos with counts and CI state", async () => {
    const { adapter, seen } = stub();
    const result = (await adapter.invoke("repos", { limit: 2 }, ctxOf())) as { repos: Record<string, unknown>[] };
    assert.equal(seen[0]!.body!.variables!.n, 2);
    assert.deepEqual(result.repos[0], { repo: "octo/nefarith", private: true, pushed: "30 minutes ago", openPrs: 2, openIssues: 5, defaultBranch: "main", ci: "failure" });
    assert.equal(result.repos[1]!.ci, "none");
  });

  it("gives a repo's status, resolving a bare name against the signed-in user", async () => {
    const { adapter, seen } = stub();
    const result = (await adapter.invoke("repo_status", { repo: "nefarith" }, ctxOf())) as Record<string, any>;
    assert.equal(seen[0]!.url.pathname, "/user");
    assert.equal(result.repo, "octo/nefarith");
    assert.equal(result.defaultBranch, "main");
    assert.deepEqual(result.lastCommits[0], { sha: "1111111", author: "octo", message: "feat: stage lights", when: "30 minutes ago" });
    assert.equal(result.lastCommits[1].author, "Octo Cat");
    assert.equal(result.openPrs.count, 1);
    assert.deepEqual(result.latestRelease, { tag: "v0.8.2", name: "Voices", published: "2 days ago" });
    assert.deepEqual(result.workflows.map((entry: { workflow: string; result: string }) => [entry.workflow, entry.result]), [["CI", "failure"], ["Release", "success"]]);
    const runsCall = seen.find((entry) => entry.url.pathname.endsWith("/actions/runs"))!;
    assert.equal(runsCall.url.searchParams.get("branch"), "main");
  });

  it("says there's no release when there isn't one", async () => {
    const { adapter } = stub((entry) => (entry.url.pathname.endsWith("/releases/latest") ? { status: 404, body: { message: "Not Found" } } : undefined));
    const result = (await adapter.invoke("repo_status", { repo: "octo/nefarith" }, ctxOf())) as Record<string, unknown>;
    assert.equal(result.latestRelease, null);
  });

  it("lists commits with branch, since and limit", async () => {
    const { adapter, seen } = stub();
    const result = (await adapter.invoke("commits", { repo: "octo/nefarith", branch: "dev", since: "2026-12-01", limit: 5 }, ctxOf())) as { commits: unknown[] };
    const params = seen[0]!.url.searchParams;
    assert.equal(params.get("sha"), "dev");
    assert.equal(params.get("since"), "2026-12-01T00:00:00.000Z");
    assert.equal(params.get("per_page"), "5");
    assert.equal(result.commits.length, 2);
    // An empty repository answers 409.
    const empty = stub((entry) => (entry.url.pathname.endsWith("/commits") ? { status: 409, body: { message: "Git Repository is empty." } } : undefined));
    assert.deepEqual(((await empty.adapter.invoke("commits", { repo: "octo/empty" }, ctxOf())) as { commits: unknown[] }).commits, []);
  });

  it("reads a pull request: reviews, checks, mergeable, size", async () => {
    const { adapter, seen } = stub();
    const result = (await adapter.invoke("pr", { repo: "octo/nefarith", number: 7 }, ctxOf())) as Record<string, any>;
    assert.deepEqual(seen[0]!.body!.variables, { owner: "octo", name: "nefarith", number: 7 });
    assert.equal(result.state, "open");
    assert.equal(result.reviewDecision, "changes_requested");
    assert.deepEqual(result.reviews, { amy: "approved", sunny: "changes_requested" });
    assert.deepEqual(result.waitingOn, ["yuri", "core"]);
    assert.deepEqual(result.checks, { overall: "failure", total: 3, counts: { failure: 1, success: 1, pending: 1 }, failing: ["test"] });
    assert.equal(result.mergeable, "mergeable");
    assert.deepEqual([result.changedFiles, result.additions, result.deletions, result.comments], [9, 120, 30, 4]);
    const missing = stub((entry) => (entry.url.pathname === "/graphql" ? { body: { data: { repository: { pullRequest: null } }, errors: [{ type: "NOT_FOUND", message: "Could not resolve to a PullRequest with the number of 99." }] } } : undefined));
    await assert.rejects(missing.adapter.invoke("pr", { repo: "octo/nefarith", number: 99 }, ctxOf()), /has no pull request #99/);
  });

  it("names the failing jobs and steps of failed runs", async () => {
    const { adapter, seen } = stub();
    const result = (await adapter.invoke("ci", { repo: "octo/nefarith" }, ctxOf())) as { branch: string; runs: Record<string, any>[] };
    assert.equal(result.branch, "main");
    assert.deepEqual(result.runs[0], {
      workflow: "CI",
      result: "failure",
      branch: "main",
      sha: "sha9030",
      event: "push",
      started: "20 minutes ago",
      took: "3 minutes",
      url: "https://github.com/octo/nefarith/actions/runs/903",
      failedJobs: [{ job: "test", steps: ["Run npm test"] }],
    });
    assert.equal("failedJobs" in result.runs[1]!, false);
    assert.equal(seen.find((entry) => entry.url.pathname.endsWith("/jobs"))!.url.searchParams.get("filter"), "latest");
  });

  it("lists workflows with their state and last run", async () => {
    const { adapter } = stub();
    const result = (await adapter.invoke("workflows", { repo: "octo/nefarith" }, ctxOf())) as { workflows: Record<string, any>[] };
    assert.deepEqual(result.workflows.map((flow) => [flow.name, flow.file, flow.state, flow.lastRun?.result ?? null]), [
      ["CI", "ci.yml", "active", "failure"],
      ["Release", "release.yml", "active", "success"],
      ["Old nightly", "nightly.yml", "disabled_manually", null],
    ]);
  });

  it("asks for a refresh on 401", async () => {
    const { adapter } = stub(() => ({ status: 401, body: { message: "Bad credentials" } }));
    await assert.rejects(adapter.invoke("needs_me", {}, ctxOf()), (error) => error instanceof NeedsRefresh && error.account === "4242");
    await assert.rejects(adapter.invoke("commits", { repo: "octo/nefarith" }, ctxOf()), NeedsRefresh);
    // repo_status reads in parallel: a 401 on any of them is still a refresh, not a half answer.
    const partly = stub((entry) => (entry.url.pathname.endsWith("/pulls") ? { status: 401, body: { message: "Bad credentials" } } : undefined));
    await assert.rejects(partly.adapter.invoke("repo_status", { repo: "octo/nefarith" }, ctxOf()), NeedsRefresh);
  });

  it("keeps answers 60 s per account", async () => {
    const { adapter, seen, tick } = stub();
    await adapter.invoke("needs_me", {}, ctxOf());
    await adapter.invoke("needs_me", {}, ctxOf());
    assert.equal(seen.length, 1);
    await adapter.invoke("needs_me", {}, ctxOf(TOKEN, "other"));
    assert.equal(seen.length, 2);
    tick(CACHE_MS + 1);
    await adapter.invoke("needs_me", {}, ctxOf());
    assert.equal(seen.length, 3);
  });

  it("stops at a used-up rate limit and notes a low one", async () => {
    const reset = NOW / 1000 + 600;
    let calls = 0;
    const { adapter, seen } = stub(() => {
      calls += 1;
      return calls === 1
        ? { status: 403, body: { message: "API rate limit exceeded" }, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) } }
        : undefined;
    });
    await assert.rejects(adapter.invoke("commits", { repo: "octo/nefarith" }, ctxOf()), /rate limit is used up until 12:10 UTC/);
    await assert.rejects(adapter.invoke("workflows", { repo: "octo/nefarith" }, ctxOf()), /core limit is used up until 12:10 UTC/);
    assert.equal(seen.length, 1);
    const slow = stub(() => ({ status: 429, body: { message: "secondary rate limit" }, headers: { "retry-after": "60" } }));
    await assert.rejects(slow.adapter.invoke("commits", { repo: "octo/nefarith" }, ctxOf()), /slow down; try again in 1 minute/);
    const lowAdapter = createGithubConnector({ fetch: fetchLow, now: () => NOW });
    const result = (await lowAdapter.invoke("commits", { repo: "octo/nefarith" }, ctxOf())) as { rateLimit?: string };
    assert.equal(result.rateLimit, "Only 42 GitHub requests left this hour.");
  });

  it("words 403 for a missing permission and 404", async () => {
    const forbidden = stub(() => ({ status: 403, body: { message: "Resource not accessible by integration" }, headers: { "x-accepted-github-permissions": "actions=read" } }));
    await assert.rejects(forbidden.adapter.invoke("workflows", { repo: "octo/nefarith" }, ctxOf()), /isn't allowed to read that \(it needs: actions=read\)/);
    const missing = stub(() => ({ status: 404, body: { message: "Not Found" } }));
    await assert.rejects(missing.adapter.invoke("commits", { repo: "octo/nope" }, ctxOf()), /isn't installed on that repository/);
  });

  it("reports what a GraphQL answer couldn't read", async () => {
    const { adapter, seen } = stub((entry) =>
      entry.url.pathname === "/graphql"
        ? { body: { data: (GRAPHQL.Repos as { data: unknown }).data, errors: [{ type: "FORBIDDEN", message: "Resource not accessible by integration" }] } }
        : undefined,
    );
    const result = (await adapter.invoke("repos", {}, ctxOf())) as { couldntRead?: string[] };
    assert.deepEqual(result.couldntRead, ["Resource not accessible by integration"]);
    // A partial answer isn't kept.
    await adapter.invoke("repos", {}, ctxOf());
    assert.equal(seen.length, 2);
  });

  it("through the gateway: not signed in, then read, then a 401 asks the Mac to refresh", async () => {
    let expired = false;
    const { adapter } = stub((entry) => (expired && entry.url.pathname !== "/user" ? { status: 401, body: { message: "Bad credentials" } } : undefined));
    const connectors = createConnectors({
      store: createConnectorStore(new DatabaseSync(":memory:")),
      secrets: createConnectorSecrets({}),
      adapters: [adapter],
      env: {},
      master: () => ({ enabled: true, source: "default" }),
      now: () => NOW,
    });
    const changes: ConnectorChange[] = [];
    connectors.subscribe((change) => changes.push(change));
    connectors.patch("github", { enabled: true }, { native: true });
    assert.equal(connectors.view("github")!.status, "needs_config");
    connectors.patch("github", { config: { client_id: "Iv23liFakeClientId" } }, { native: true });
    assert.equal(connectors.view("github")!.statusText, "Not signed in.");
    const signedIn = await connectors.setAccountSecrets("github", "new", { token: TOKEN, expires_at: new Date(NOW + 8 * 3_600_000).toISOString() });
    assert.ok(signedIn.ok, JSON.stringify(signedIn));
    assert.deepEqual(connectors.view("github")!.accounts.map((account) => [account.account, account.handle, account.name]), [["4242", "octo", "Octo Cat"]]);
    const read = await connectors.invoke({ connector: "github", action: "needs_me" });
    assert.equal(read.ok, true);
    assert.match(read.content, /Faster boot/);
    expired = true;
    const stale = await connectors.invoke({ connector: "github", action: "commits", params: { repo: "octo/nefarith" } });
    assert.equal(stale.ok, false);
    assert.match(stale.content, /being renewed/);
    assert.ok(changes.some((change) => change.changed === "github" && change.refresh === "4242"));
    assert.equal(connectors.view("github")!.accounts[0]!.status, "needs_refresh");
  });
});

/** An answer with only 42 requests left. */
async function fetchLow(raw: string, _init?: RequestInit): Promise<Response> {
  const path = new URL(raw).pathname;
  const body = path === "/user" ? USER : REST[path];
  return new Response(JSON.stringify(body ?? []), { status: 200, headers: { "content-type": "application/json", "x-ratelimit-remaining": "42", "x-ratelimit-reset": String(NOW / 1000 + 3600), "x-ratelimit-resource": "core" } });
}
