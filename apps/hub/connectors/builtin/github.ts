import { z } from "zod";
import { NeedsRefresh, type AccountIdentity, type AdapterContext, type ConnectorAdapter } from "../types.ts";
import { ago, bodyReason, clip, duration, requestJson, type FetchLike } from "./http.ts";

/**
 * GitHub (id `github`): pull requests, commits, project status and CI, read with a GitHub App's user
 * access token. The Mac app signs in with the device flow and pushes the token (8 hours) under the
 * account's `token`; a 401 throws NeedsRefresh so the Mac refreshes it.
 *
 * REST (https://docs.github.com/en/rest, version 2022-11-28) for repos, commits, pulls, releases and
 * Actions; GraphQL (https://docs.github.com/en/graphql) where one request replaces many: the three
 * searches behind `needs_me`, `repos` with their counts and CI state, and `pr` with its review
 * decision and checks. Answers are kept 60 s per account; the rate-limit headers are read on every
 * answer and nothing is sent while a limit is used up.
 */

export const API = "https://api.github.com";
export const API_VERSION = "2022-11-28";
export const CACHE_MS = 60_000;
/** Below this many requests left, results carry a note. */
const LOW_REMAINING = 100;

export type GithubDeps = { fetch: FetchLike; now: () => number };
const realDeps: GithubDeps = { fetch: (url, init) => fetch(url, init), now: () => Date.now() };

const repoField = z.string().trim().min(1).max(200);
const branchField = z.string().trim().min(1).max(200).regex(/^[^\s~^:?*[\\]+$/, "isn't a branch name");
export const reposInput = z.object({ limit: z.number().int().min(1).max(20).optional() }).strict();
export const repoInput = z.object({ repo: repoField }).strict();
export const commitsInput = z
  .object({
    repo: repoField,
    branch: branchField.optional(),
    since: z
      .string()
      .trim()
      .refine((value) => Number.isFinite(Date.parse(value)), "isn't a date (use 2026-12-01 or an ISO time)")
      .optional(),
    limit: z.number().int().min(1).max(30).optional(),
  })
  .strict();
export const prInput = z.object({ repo: repoField, number: z.number().int().min(1) }).strict();
export const ciInput = z.object({ repo: repoField, branch: branchField.optional() }).strict();

/** `owner/name`, a bare `name` (the signed-in user's), or a github.com link. */
export function parseRepo(raw: string): { owner?: string; name: string } {
  const value = raw
    .trim()
    .replace(/^https?:\/\/(www\.)?github\.com\//i, "")
    .replace(/^github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
  const match = /^(?:([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/)?([A-Za-z0-9._-]{1,100})$/.exec(value);
  if (!match || match[2] === "." || match[2] === "..") throw new Error(`"${clip(raw, 60)}" isn't a repository (use owner/name)`);
  return { ...(match[1] ? { owner: match[1] } : {}), name: match[2]! };
}

type Limit = { remaining: number; reset: number };
type Cached = { at: number; value: unknown };

/** Shared by every call of one adapter: answers for 60 s, and what each rate limit has left. */
export function createGithubState() {
  return { cache: new Map<string, Cached>(), limits: new Map<string, Limit>(), lowest: new Map<string, number>() };
}
type GithubState = ReturnType<typeof createGithubState>;

const resourceOf = (path: string) => (path === "/graphql" ? "graphql" : path.startsWith("/search/") ? "search" : "core");
const clock = (epochSeconds: number) => new Date(epochSeconds * 1000).toISOString().slice(11, 16) + " UTC";

export class GithubClient {
  constructor(
    private readonly deps: GithubDeps,
    private readonly state: GithubState,
    private readonly ctx: AdapterContext,
  ) {}

  private get who(): string {
    return this.ctx.account ?? "default";
  }

  private token(): string {
    const token = this.ctx.secret("token")?.trim();
    if (!token) throw new Error("it isn't signed in");
    return token;
  }

  private url(path: string, query: Record<string, string> = {}): URL {
    const url = new URL(API + path);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    return url;
  }

  private cacheKey(method: string, path: string, query: Record<string, string> = {}, body?: unknown): string {
    return `${this.who}|${method}|${this.url(path, query)}|${body ? JSON.stringify(body) : ""}`;
  }

  /** One request: cached answers first, then the rate limit, then GitHub. */
  private async send(method: "GET" | "POST", path: string, query: Record<string, string> = {}, body?: unknown): Promise<{ status: number; body: unknown; headers: Headers } | { cached: unknown }> {
    const url = this.url(path, query);
    const key = this.cacheKey(method, path, query, body);
    const now = this.deps.now();
    const hit = this.state.cache.get(key);
    if (hit && now - hit.at < CACHE_MS) return { cached: hit.value };

    const resource = resourceOf(path);
    const limit = this.state.limits.get(`${this.who}|${resource}`);
    if (limit && limit.remaining <= 0 && limit.reset * 1000 > now) throw new Error(`GitHub's ${resource} limit is used up until ${clock(limit.reset)}`);

    const response = await requestJson(this.deps.fetch, url.toString(), {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${this.token()}`,
        "X-GitHub-Api-Version": API_VERSION,
        "User-Agent": "nefarith-hub",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: this.ctx.signal,
    });
    const remaining = Number(response.headers.get("x-ratelimit-remaining"));
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    const named = response.headers.get("x-ratelimit-resource") || resource;
    if (Number.isFinite(remaining) && response.headers.get("x-ratelimit-remaining") !== null) {
      this.state.limits.set(`${this.who}|${named}`, { remaining, reset: Number.isFinite(reset) ? reset : 0 });
      if (named === "core" || named === "graphql") this.state.lowest.set(`${this.who}|${named}`, remaining);
    }
    return { ...response };
  }

  /** The answer's body, or the reason she's told. 401 means the token ran out: the Mac refreshes it. */
  private async fetchJson(method: "GET" | "POST", path: string, query?: Record<string, string>, body?: unknown, allow: number[] = []): Promise<{ status: number; body: unknown }> {
    const answer = await this.send(method, path, query, body);
    if ("cached" in answer) return { status: 200, body: answer.cached };
    const { status, headers } = answer;
    if (status === 401) throw new NeedsRefresh(this.ctx.account);
    if (status >= 200 && status < 300) {
      // A GraphQL answer with errors (a missing permission, say) isn't kept: the next ask tries again.
      const partial = path === "/graphql" && Array.isArray((answer.body as { errors?: unknown } | null)?.errors);
      if (!partial) {
        this.state.cache.set(this.cacheKey(method, path, query, body), { at: this.deps.now(), value: answer.body });
        if (this.state.cache.size > 300) this.state.cache.delete(this.state.cache.keys().next().value!);
      }
      return { status, body: answer.body };
    }
    if (allow.includes(status)) return { status, body: answer.body };
    if ((status === 403 || status === 429) && (headers.get("x-ratelimit-remaining") === "0" || headers.get("retry-after"))) {
      const retry = Number(headers.get("retry-after"));
      if (Number.isFinite(retry) && retry > 0) throw new Error(`GitHub asked to slow down; try again in ${duration(retry)}`);
      const reset = Number(headers.get("x-ratelimit-reset"));
      throw new Error(`GitHub's rate limit is used up${Number.isFinite(reset) && reset ? ` until ${clock(reset)}` : ""}`);
    }
    if (status === 403) {
      const needs = headers.get("x-accepted-github-permissions");
      throw new Error(needs ? `the GitHub App isn't allowed to read that (it needs: ${clip(needs, 80)})` : `GitHub refused it${bodyReason(answer.body) ? `: ${bodyReason(answer.body)}` : ""}`);
    }
    if (status === 404) throw new Error("GitHub found nothing there (wrong name, or the GitHub App isn't installed on that repository)");
    const reason = bodyReason(answer.body);
    throw new Error(`GitHub answered ${status}${reason ? `: ${reason}` : ""}`);
  }

  async rest<T = unknown>(path: string, query?: Record<string, string>, allow?: number[]): Promise<{ status: number; body: T }> {
    return (await this.fetchJson("GET", path, query, undefined, allow)) as { status: number; body: T };
  }

  /** GraphQL: data, and what partly failed (a missing permission leaves a field empty, not the whole answer). */
  async graphql<T>(query: string, variables: Record<string, unknown>): Promise<{ data: T; problems: string[] }> {
    const { body } = await this.fetchJson("POST", "/graphql", undefined, { query, variables });
    const record = (body ?? {}) as { data?: T | null; errors?: { message?: string; type?: string }[] };
    const problems = (record.errors ?? []).map((error) => clip(error.message ?? error.type ?? "part of it failed", 160));
    if (!record.data) throw new Error(problems[0] ?? "GitHub's answer was empty");
    return { data: record.data, problems: [...new Set(problems)].slice(0, 3) };
  }

  /** The signed-in user (GET /user), kept 60 s like everything else. */
  async viewer(): Promise<{ id: number; login: string; name: string | null; avatar_url: string | null }> {
    const { body } = await this.rest<{ id: number; login: string; name: string | null; avatar_url: string | null }>("/user");
    if (!body || typeof body.login !== "string") throw new Error("GitHub didn't say who this is");
    return body;
  }

  /** `owner/name`, with a bare name taken as the signed-in user's. */
  async repo(raw: string): Promise<{ owner: string; name: string; full: string }> {
    const parsed = parseRepo(raw);
    const owner = parsed.owner ?? (await this.viewer()).login;
    return { owner, name: parsed.name, full: `${owner}/${parsed.name}` };
  }

  /** A note when a limit runs low, so she can say so. */
  lowNote(): string | null {
    for (const resource of ["core", "graphql"]) {
      const left = this.state.lowest.get(`${this.who}|${resource}`);
      if (left !== undefined && left < LOW_REMAINING) return `Only ${left} GitHub requests left this hour.`;
    }
    return null;
  }
}

const enc = encodeURIComponent;
const repoPath = (repo: { owner: string; name: string }) => `/repos/${enc(repo.owner)}/${enc(repo.name)}`;
const firstLine = (text: unknown, max = 100) => clip(typeof text === "string" ? text.split("\n")[0] : "", max);
const sha7 = (sha: unknown) => (typeof sha === "string" ? sha.slice(0, 7) : null);

type Rollup = { state?: string } | null | undefined;
const rollupState = (rollup: Rollup) => (rollup?.state ? rollup.state.toLowerCase() : "none");
const lastCommitRollup = (commits: { nodes?: { commit?: { statusCheckRollup?: Rollup } }[] } | undefined) => commits?.nodes?.[0]?.commit?.statusCheckRollup;

// ---- needs_me --------------------------------------------------------------------------------

export const NEEDS_ME_QUERY = `query NeedsMe($review: String!, $mine: String!, $assigned: String!) {
  review: search(query: $review, type: ISSUE, first: 10) { issueCount nodes { ... on PullRequest { number title url updatedAt isDraft author { login } repository { nameWithOwner } } } }
  mine: search(query: $mine, type: ISSUE, first: 10) { issueCount nodes { ... on PullRequest { number title url updatedAt isDraft reviewDecision repository { nameWithOwner } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } } }
  assigned: search(query: $assigned, type: ISSUE, first: 10) { issueCount nodes { ... on Issue { number title url updatedAt repository { nameWithOwner } } } }
}`;

type SearchNode = {
  number?: number;
  title?: string;
  url?: string;
  updatedAt?: string;
  isDraft?: boolean;
  author?: { login?: string } | null;
  repository?: { nameWithOwner?: string };
  reviewDecision?: string | null;
  commits?: { nodes?: { commit?: { statusCheckRollup?: Rollup } }[] };
};
type Search = { issueCount?: number; nodes?: (SearchNode | null)[] } | null;

async function needsMe(client: GithubClient, now: number) {
  const { data, problems } = await client.graphql<{ review: Search; mine: Search; assigned: Search }>(NEEDS_ME_QUERY, {
    review: "is:open is:pr archived:false review-requested:@me sort:updated-desc",
    mine: "is:open is:pr archived:false author:@me sort:updated-desc",
    assigned: "is:open is:issue archived:false assignee:@me sort:updated-desc",
  });
  const nodes = (search: Search) => (search?.nodes ?? []).filter((node): node is SearchNode => Boolean(node && node.number));
  const base = (node: SearchNode) => ({ repo: clip(node.repository?.nameWithOwner, 100), number: node.number!, title: clip(node.title, 100), updated: ago(node.updatedAt, now) });
  return {
    reviewRequested: {
      count: data.review?.issueCount ?? 0,
      prs: nodes(data.review).map((node) => ({ ...base(node), by: clip(node.author?.login, 40), ...(node.isDraft ? { draft: true } : {}) })),
    },
    myOpenPrs: {
      count: data.mine?.issueCount ?? 0,
      prs: nodes(data.mine).map((node) => ({
        ...base(node),
        review: (node.reviewDecision ?? "none").toLowerCase(),
        checks: rollupState(lastCommitRollup(node.commits)),
        ...(node.isDraft ? { draft: true } : {}),
      })),
    },
    assignedIssues: { count: data.assigned?.issueCount ?? 0, issues: nodes(data.assigned).map(base) },
    ...(problems.length ? { couldntRead: problems } : {}),
  };
}

// ---- repos -----------------------------------------------------------------------------------

export const REPOS_QUERY = `query Repos($n: Int!) {
  viewer { repositories(first: $n, orderBy: { field: PUSHED_AT, direction: DESC }, ownerAffiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER], isArchived: false) {
    nodes { nameWithOwner isPrivate pushedAt pullRequests(states: OPEN) { totalCount } issues(states: OPEN) { totalCount }
      defaultBranchRef { name target { ... on Commit { statusCheckRollup { state } } } } } } }
}`;

type RepoNode = {
  nameWithOwner?: string;
  isPrivate?: boolean;
  pushedAt?: string;
  pullRequests?: { totalCount?: number };
  issues?: { totalCount?: number };
  defaultBranchRef?: { name?: string; target?: { statusCheckRollup?: Rollup } } | null;
};

async function repos(client: GithubClient, limit: number, now: number) {
  const { data, problems } = await client.graphql<{ viewer: { repositories: { nodes: (RepoNode | null)[] } } }>(REPOS_QUERY, { n: limit });
  return {
    repos: (data.viewer?.repositories?.nodes ?? []).filter(Boolean).map((node) => ({
      repo: clip(node!.nameWithOwner, 100),
      ...(node!.isPrivate ? { private: true } : {}),
      pushed: ago(node!.pushedAt, now),
      openPrs: node!.pullRequests?.totalCount ?? 0,
      openIssues: node!.issues?.totalCount ?? 0,
      defaultBranch: clip(node!.defaultBranchRef?.name, 60) || null,
      ci: rollupState(node!.defaultBranchRef?.target?.statusCheckRollup),
    })),
    ...(problems.length ? { couldntRead: problems } : {}),
  };
}

// ---- commits ---------------------------------------------------------------------------------

type RestCommit = { sha?: string; html_url?: string; commit?: { message?: string; author?: { name?: string; date?: string } }; author?: { login?: string } | null };

const shapeCommit = (entry: RestCommit, now: number) => ({
  sha: sha7(entry.sha),
  author: clip(entry.author?.login ?? entry.commit?.author?.name, 40),
  message: firstLine(entry.commit?.message),
  when: ago(entry.commit?.author?.date, now),
});

async function commits(client: GithubClient, input: z.infer<typeof commitsInput>, now: number) {
  const repo = await client.repo(input.repo);
  const query: Record<string, string> = { per_page: String(input.limit ?? 10) };
  if (input.branch) query.sha = input.branch;
  if (input.since) query.since = new Date(Date.parse(input.since)).toISOString();
  // 409: the repository is empty.
  const { status, body } = await client.rest<RestCommit[]>(`${repoPath(repo)}/commits`, query, [409]);
  const list = status === 409 || !Array.isArray(body) ? [] : body;
  return { repo: repo.full, ...(input.branch ? { branch: input.branch } : {}), ...(input.since ? { since: input.since } : {}), commits: list.map((entry) => shapeCommit(entry, now)) };
}

// ---- Actions ---------------------------------------------------------------------------------

type Run = {
  id?: number;
  name?: string;
  workflow_id?: number;
  head_branch?: string;
  head_sha?: string;
  event?: string;
  status?: string;
  conclusion?: string | null;
  run_started_at?: string;
  created_at?: string;
  updated_at?: string;
  html_url?: string;
  run_attempt?: number;
};
type Job = { name?: string; conclusion?: string | null; steps?: { name?: string; conclusion?: string | null }[] };

const FAILED = new Set(["failure", "timed_out", "startup_failure", "action_required"]);

function shapeRun(run: Run, now: number) {
  const started = Date.parse(run.run_started_at ?? run.created_at ?? "");
  const ended = Date.parse(run.updated_at ?? "");
  const done = run.status === "completed";
  return {
    workflow: clip(run.name, 80),
    result: done ? (run.conclusion ?? "unknown") : (run.status ?? "unknown"),
    branch: clip(run.head_branch, 60),
    sha: sha7(run.head_sha),
    event: run.event ?? null,
    started: ago(run.run_started_at ?? run.created_at, now),
    ...(done && Number.isFinite(started) && Number.isFinite(ended) && ended >= started ? { took: duration((ended - started) / 1000) } : {}),
    url: typeof run.html_url === "string" ? run.html_url : null,
  };
}

/** The latest run of each workflow among recent runs (newest first). */
function latestPerWorkflow(runs: Run[]): Map<number, Run> {
  const latest = new Map<number, Run>();
  for (const run of runs) if (run.workflow_id !== undefined && !latest.has(run.workflow_id)) latest.set(run.workflow_id, run);
  return latest;
}

async function ci(client: GithubClient, input: z.infer<typeof ciInput>, now: number) {
  const repo = await client.repo(input.repo);
  const branch = input.branch ?? (await client.rest<{ default_branch?: string }>(repoPath(repo))).body.default_branch ?? undefined;
  const { body } = await client.rest<{ total_count?: number; workflow_runs?: Run[] }>(`${repoPath(repo)}/actions/runs`, {
    per_page: "10",
    ...(branch ? { branch } : {}),
  });
  const runs = body?.workflow_runs ?? [];
  // Why the latest failures failed: their failing jobs and steps (up to three runs).
  const failing = runs.filter((run) => run.status === "completed" && FAILED.has(run.conclusion ?? "") && run.id !== undefined).slice(0, 3);
  const jobs = await Promise.all(
    failing.map((run) =>
      client
        .rest<{ jobs?: Job[] }>(`${repoPath(repo)}/actions/runs/${run.id}/jobs`, { filter: "latest", per_page: "30" })
        .then(({ body: answer }) =>
          (answer?.jobs ?? [])
            .filter((job) => FAILED.has(job.conclusion ?? ""))
            .slice(0, 5)
            .map((job) => ({ job: clip(job.name, 80), steps: (job.steps ?? []).filter((step) => FAILED.has(step.conclusion ?? "")).slice(0, 3).map((step) => clip(step.name, 80)) })),
        )
        .catch(() => null),
    ),
  );
  const failedJobs = new Map(failing.map((run, index) => [run.id!, jobs[index]]));
  return {
    repo: repo.full,
    ...(branch ? { branch } : {}),
    runs: runs.map((run) => {
      const shaped = shapeRun(run, now);
      const failed = run.id !== undefined ? failedJobs.get(run.id) : undefined;
      return failed === undefined ? shaped : { ...shaped, failedJobs: failed ?? "couldn't read its jobs" };
    }),
    ...(runs.length ? {} : { note: "No workflow runs here (no GitHub Actions on this branch, or none yet)." }),
  };
}

async function workflows(client: GithubClient, repoRaw: string, now: number) {
  const repo = await client.repo(repoRaw);
  const [{ body: listed }, { body: recent }] = await Promise.all([
    client.rest<{ total_count?: number; workflows?: { id?: number; name?: string; path?: string; state?: string }[] }>(`${repoPath(repo)}/actions/workflows`, { per_page: "30" }),
    client.rest<{ workflow_runs?: Run[] }>(`${repoPath(repo)}/actions/runs`, { per_page: "100" }),
  ]);
  const latest = latestPerWorkflow(recent?.workflow_runs ?? []);
  return {
    repo: repo.full,
    count: listed?.total_count ?? listed?.workflows?.length ?? 0,
    workflows: (listed?.workflows ?? []).map((flow) => {
      const run = flow.id !== undefined ? latest.get(flow.id) : undefined;
      return {
        name: clip(flow.name, 80),
        file: clip(flow.path?.split("/").pop(), 80),
        state: flow.state ?? "unknown",
        lastRun: run ? (({ workflow: _workflow, ...rest }) => rest)(shapeRun(run, now)) : null,
      };
    }),
  };
}

// ---- repo_status -----------------------------------------------------------------------------

async function repoStatus(client: GithubClient, repoRaw: string, now: number) {
  const repo = await client.repo(repoRaw);
  const { body: info } = await client.rest<{ default_branch?: string; description?: string | null; private?: boolean; archived?: boolean; pushed_at?: string; open_issues_count?: number }>(repoPath(repo));
  const branch = info.default_branch ?? "main";
  const [recentCommits, pulls, release, runs] = await Promise.allSettled([
    client.rest<RestCommit[]>(`${repoPath(repo)}/commits`, { sha: branch, per_page: "5" }, [409]),
    client.rest<{ number?: number; title?: string; draft?: boolean; user?: { login?: string }; updated_at?: string }[]>(`${repoPath(repo)}/pulls`, {
      state: "open",
      sort: "updated",
      direction: "desc",
      per_page: "10",
    }),
    client.rest<{ tag_name?: string; name?: string; published_at?: string }>(`${repoPath(repo)}/releases/latest`, undefined, [404]),
    client.rest<{ workflow_runs?: Run[] }>(`${repoPath(repo)}/actions/runs`, { branch, per_page: "30" }),
  ]);
  const why = (result: PromiseRejectedResult) => clip(result.reason instanceof Error ? result.reason.message : String(result.reason), 140);
  // A 401 anywhere means the sign-in ran out: say that, not a half answer.
  for (const result of [recentCommits, pulls, release, runs]) if (result.status === "rejected" && result.reason instanceof NeedsRefresh) throw result.reason;
  return {
    repo: repo.full,
    ...(info.description ? { description: clip(info.description, 140) } : {}),
    ...(info.private ? { private: true } : {}),
    ...(info.archived ? { archived: true } : {}),
    defaultBranch: branch,
    pushed: ago(info.pushed_at, now),
    lastCommits:
      recentCommits.status === "fulfilled"
        ? recentCommits.value.status === 409 || !Array.isArray(recentCommits.value.body)
          ? []
          : recentCommits.value.body.map((entry) => shapeCommit(entry, now))
        : { error: why(recentCommits) },
    openPrs:
      pulls.status === "fulfilled"
        ? {
            count: Array.isArray(pulls.value.body) && pulls.value.body.length === 10 ? "10+" : (pulls.value.body?.length ?? 0),
            prs: (pulls.value.body ?? []).slice(0, 5).map((pull) => ({
              number: pull.number,
              title: clip(pull.title, 100),
              by: clip(pull.user?.login, 40),
              updated: ago(pull.updated_at, now),
              ...(pull.draft ? { draft: true } : {}),
            })),
          }
        : { error: why(pulls) },
    latestRelease:
      release.status === "fulfilled"
        ? release.value.status === 404
          ? null
          : { tag: clip(release.value.body.tag_name, 60), name: clip(release.value.body.name, 80), published: ago(release.value.body.published_at, now) }
        : { error: why(release) },
    workflows:
      runs.status === "fulfilled"
        ? [...latestPerWorkflow(runs.value.body?.workflow_runs ?? []).values()].slice(0, 8).map((run) => shapeRun(run, now))
        : { error: why(runs) },
  };
}

// ---- pr --------------------------------------------------------------------------------------

export const PR_QUERY = `query PullRequest($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    number title url state isDraft merged mergedAt createdAt updatedAt author { login } baseRefName headRefName
    reviewDecision mergeable changedFiles additions deletions comments { totalCount }
    reviews(last: 20) { nodes { author { login } state } }
    reviewRequests(first: 10) { nodes { requestedReviewer { ... on User { login } ... on Team { name } } } }
    commits(last: 1) { nodes { commit { oid statusCheckRollup { state contexts(first: 50) { totalCount nodes {
      __typename ... on CheckRun { name status conclusion } ... on StatusContext { context state } } } } } } }
  } }
}`;

type PrNode = {
  number?: number;
  title?: string;
  url?: string;
  state?: string;
  isDraft?: boolean;
  merged?: boolean;
  mergedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
  author?: { login?: string } | null;
  baseRefName?: string;
  headRefName?: string;
  reviewDecision?: string | null;
  mergeable?: string;
  changedFiles?: number;
  additions?: number;
  deletions?: number;
  comments?: { totalCount?: number };
  reviews?: { nodes?: ({ author?: { login?: string } | null; state?: string } | null)[] };
  reviewRequests?: { nodes?: ({ requestedReviewer?: { login?: string; name?: string } | null } | null)[] };
  commits?: {
    nodes?: {
      commit?: {
        statusCheckRollup?: {
          state?: string;
          contexts?: { totalCount?: number; nodes?: ({ __typename?: string; name?: string; status?: string; conclusion?: string | null; context?: string; state?: string } | null)[] };
        } | null;
      };
    }[];
  };
};

/** One result per check: a check run's conclusion (or status while running), a status context's state. */
function checkResult(node: { __typename?: string; status?: string; conclusion?: string | null; state?: string }): string {
  if (node.__typename === "CheckRun") return (node.status === "COMPLETED" ? (node.conclusion ?? "unknown") : (node.status ?? "unknown")).toLowerCase();
  return (node.state ?? "unknown").toLowerCase();
}
const BAD = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure", "error"]);

async function pullRequest(client: GithubClient, input: z.infer<typeof prInput>, now: number) {
  const repo = await client.repo(input.repo);
  const { data, problems } = await client.graphql<{ repository: { pullRequest: PrNode | null } | null }>(PR_QUERY, { owner: repo.owner, name: repo.name, number: input.number });
  const pr = data.repository?.pullRequest;
  if (!pr) throw new Error(`${repo.full} has no pull request #${input.number} that this sign-in can see`);
  const rollup = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup;
  const contexts = (rollup?.contexts?.nodes ?? []).filter(Boolean) as NonNullable<NonNullable<NonNullable<typeof rollup>["contexts"]>["nodes"]>[number][];
  const counts: Record<string, number> = {};
  for (const node of contexts) {
    const result = checkResult(node!);
    counts[result] = (counts[result] ?? 0) + 1;
  }
  const latestReview = new Map<string, string>();
  for (const review of pr.reviews?.nodes ?? []) {
    const who = review?.author?.login;
    // Comments don't change someone's verdict.
    if (who && review?.state && review.state !== "COMMENTED") latestReview.set(who, review.state.toLowerCase());
  }
  const state = pr.merged ? "merged" : (pr.state ?? "unknown").toLowerCase();
  return {
    repo: repo.full,
    number: pr.number,
    title: clip(pr.title, 120),
    state,
    ...(pr.isDraft ? { draft: true } : {}),
    by: clip(pr.author?.login, 40),
    branch: `${clip(pr.headRefName, 60)} → ${clip(pr.baseRefName, 60)}`,
    opened: ago(pr.createdAt, now),
    updated: ago(pr.updatedAt, now),
    ...(pr.merged ? { mergedWhen: ago(pr.mergedAt, now) } : {}),
    reviewDecision: (pr.reviewDecision ?? "none").toLowerCase(),
    reviews: Object.fromEntries([...latestReview].slice(0, 8)),
    waitingOn: (pr.reviewRequests?.nodes ?? [])
      .map((request) => clip(request?.requestedReviewer?.login ?? request?.requestedReviewer?.name, 40))
      .filter(Boolean),
    checks: {
      overall: rollupState(rollup),
      total: rollup?.contexts?.totalCount ?? contexts.length,
      counts,
      failing: contexts.filter((node) => BAD.has(checkResult(node!))).slice(0, 8).map((node) => clip(node!.name ?? node!.context, 80)),
    },
    ...(state === "open" ? { mergeable: (pr.mergeable ?? "unknown").toLowerCase() } : {}),
    changedFiles: pr.changedFiles ?? null,
    additions: pr.additions ?? null,
    deletions: pr.deletions ?? null,
    comments: pr.comments?.totalCount ?? 0,
    url: pr.url ?? null,
    ...(problems.length ? { couldntRead: problems } : {}),
  };
}

// ---- the adapter -----------------------------------------------------------------------------

export function createGithubConnector(deps: GithubDeps = realDeps): ConnectorAdapter {
  const state = createGithubState();
  const clientFor = (ctx: AdapterContext) => new GithubClient(deps, state, ctx);
  const withNote = (client: GithubClient, result: object) => {
    const note = client.lowNote();
    return note ? { ...result, rateLimit: note } : result;
  };
  return {
    manifest: {
      id: "github",
      name: "GitHub",
      blurb: "Pull requests, commits, project status and CI: what needs you and whether the build passed.",
      kind: "builtin",
      version: 1,
      category: "coding",
      icon: "chevron.left.forwardslash.chevron.right",
      docs: "github.md",
      auth: { kind: "oauth", provider: "github", flow: "device", scopes: [], multiAccount: false },
      actions: [
        {
          id: "needs_me",
          tier: "read",
          description: "What needs the owner: PRs where their review is requested, their own open PRs with review state and checks, issues assigned to them.",
          input: z.object({}).strict(),
        },
        {
          id: "repos",
          tier: "read",
          description: 'Their most recently pushed repositories with open PR and issue counts and the default branch\'s CI state. params {"limit"?: 1–20, default 8}.',
          input: reposInput,
        },
        {
          id: "repo_status",
          tier: "read",
          description: 'One project\'s status: default branch, last commits, open PRs, latest release, latest run of each workflow. params {"repo": "owner/name" or "name"}.',
          input: repoInput,
        },
        {
          id: "commits",
          tier: "read",
          description: 'Recent commits (author, message, when). params {"repo", "branch"?, "since"?: date, "limit"?: 1–30, default 10}.',
          input: commitsInput,
        },
        {
          id: "pr",
          tier: "read",
          description: 'One pull request: state, review decision and reviews, checks (failing ones named), mergeable, files changed, additions/deletions, comments. params {"repo", "number"}.',
          input: prInput,
        },
        {
          id: "ci",
          tier: "read",
          description: 'Recent GitHub Actions runs on a branch (default branch if left out) with result and how long they took; failed runs name the failing jobs and steps. params {"repo", "branch"?}.',
          input: ciInput,
        },
        { id: "workflows", tier: "read", description: 'A repository\'s workflows, whether each is active, and its last run. params {"repo"}.', input: repoInput },
      ],
      secrets: [],
      config: [{ key: "client_id", label: "Client ID", type: "text", placeholder: "Iv23li…", required: true }],
    },
    async identify(ctx): Promise<AccountIdentity> {
      const user = await clientFor(ctx).viewer();
      return {
        account: String(user.id ?? user.login),
        name: clip(user.name, 80) || user.login,
        handle: user.login,
        ...(typeof user.avatar_url === "string" ? { avatarUrl: user.avatar_url } : {}),
      };
    },
    async check(ctx) {
      const client = clientFor(ctx);
      const user = await client.viewer();
      const left = state.lowest.get(`${ctx.account ?? "default"}|core`);
      return { ok: true, detail: `Signed in as @${user.login}.${left !== undefined ? ` ${left} requests left this hour.` : ""}` };
    },
    async invoke(action, params, ctx) {
      const client = clientFor(ctx);
      const now = deps.now();
      const input = params ?? {};
      switch (action) {
        case "needs_me":
          return withNote(client, await needsMe(client, now));
        case "repos":
          return withNote(client, await repos(client, reposInput.parse(input).limit ?? 8, now));
        case "repo_status":
          return withNote(client, await repoStatus(client, repoInput.parse(input).repo, now));
        case "commits":
          return withNote(client, await commits(client, commitsInput.parse(input), now));
        case "pr":
          return withNote(client, await pullRequest(client, prInput.parse(input), now));
        case "ci":
          return withNote(client, await ci(client, ciInput.parse(input), now));
        case "workflows":
          return withNote(client, await workflows(client, repoInput.parse(input).repo, now));
        default:
          throw new Error(`no action "${action}"`);
      }
    },
  };
}

export const githubConnector = createGithubConnector();
