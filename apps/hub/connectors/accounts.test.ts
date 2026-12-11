import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, it } from "vitest";
import { z } from "zod";
import { roundGuidance, roundSettled } from "../memory-tools.ts";
import { createSettingsStore } from "../settings.ts";
import type { EventStream } from "../sse.ts";
import { asksForChange, changesAsked, confirmAnswer, offeredKinds, readBackCount, requestedKinds, saysReadBack } from "./consent.ts";
import { CONNECTOR_GUIDE, createConnectors, PENDING_TTL_MS, REFRESH_GRACE_MS, type ConnectorChange } from "./gateway.ts";
import { registerConnectorRoutes } from "./routes.ts";
import { createConnectorSecrets } from "./secrets.ts";
import { createConnectorStore } from "./store.ts";
import { createConnectorToolbox, type ClipboardAction } from "./tools.ts";
import { NeedsRefresh, type AdapterContext, type ConnectorAdapter } from "./types.ts";

/**
 * Version 2 of the connectors contract (docs/apps/connectors.md): accounts and sign-in, refresh
 * signalling, and the draft and write tiers with their confirm step. A made-up sign-in connector,
 * here in the tests only (never registered), stands in for Gmail or Google Calendar.
 */

/** Made-up tokens: never real ones. */
const TOKEN_ME = "fake-access-me-0001";
const TOKEN_WORK = "fake-access-work-0002";
const TOKEN_STALE = "fake-access-stale-0003";
const CLIENT_SECRET = "fake-client-secret-0004";

type Seen = { action: string; account: string | undefined; token: string | undefined; accounts: string[]; params: unknown };

/** Who each made-up token belongs to. */
const PEOPLE: Record<string, { account: string; name: string; handle?: string; email?: string }> = {
  [TOKEN_ME]: { account: "u-100", name: "Me", handle: "me_handle", email: "me@example.com" },
  [TOKEN_WORK]: { account: "u-200", name: "Work Me", email: "work@example.com" },
  [TOKEN_STALE]: { account: "u-300", name: "Old Me", email: "old@example.com" },
};

const eventInput = z.object({ title: z.string().min(1).max(100), when: z.string().min(1).max(60) }).strict();

/** What the fake can look up before a change: event id → title. */
const KNOWN_EVENTS: Record<string, string> = { e1: "Team sync" };

function fakeMail() {
  const seen: Seen[] = [];
  const looked: { id: string; account: string | undefined }[] = [];
  const identified: (string | undefined)[] = [];
  const adapter: ConnectorAdapter = {
    manifest: {
      id: "fakemail",
      name: "Fake Mail",
      blurb: "Mail and a calendar, for tests.",
      kind: "builtin",
      version: 1,
      category: "mail",
      icon: "envelope",
      docs: "fakemail.md",
      auth: { kind: "oauth", provider: "google", flow: "loopback", scopes: ["mail.read", "calendar"], multiAccount: true },
      actions: [
        { id: "inbox", tier: "read", description: "Unread mail.", input: z.object({}).strict() },
        {
          id: "draft_reply",
          tier: "draft",
          description: "Drafts a reply.",
          input: z.object({ to: z.string().min(1).max(80), text: z.string().min(1).max(500) }).strict(),
          summary: (params) => `Draft a reply to ${(params as { to: string }).to}.`,
        },
        {
          id: "add_event",
          tier: "write",
          description: "Adds an event.",
          input: eventInput,
          summary: (params) => `Add “${(params as z.infer<typeof eventInput>).title}”, ${(params as z.infer<typeof eventInput>).when}.`,
        },
        {
          id: "delete_event",
          tier: "write",
          description: "Deletes an event.",
          input: z.object({ title: z.string().min(1).max(100) }).strict(),
          summary: (params) => `Delete “${(params as { title: string }).title}”.`,
        },
        { id: "leaky", tier: "write", description: "Its summary leaks.", input: z.object({}).strict(), summary: () => `Send ${TOKEN_ME} somewhere.` },
        {
          id: "cancel_known",
          tier: "write",
          change: "delete",
          description: "Cancels an event it can look up.",
          input: z.object({ id: z.string().min(1).max(20), name: z.string().min(1).max(100).optional() }).strict(),
          summary: () => "Cancel that event.",
          async prepare(params, ctx) {
            const { id, name } = params as { id: string; name?: string };
            looked.push({ id, account: ctx.account });
            const title = KNOWN_EVENTS[id];
            if (!title) throw new Error("That event wasn't found. Look it up again.");
            if (name && name !== title) throw new Error(`That event is called “${title}”, not “${name}”.`);
            return { summary: `Delete “${title}” on Wed 10 Dec 10:00–10:30.`, params: { id, name: title } };
          },
        },
      ],
      secrets: [{ key: "client_secret", label: "Client secret", help: "From the provider's console.", optional: true }],
      config: [{ key: "client_id", label: "Client ID", type: "text", required: true }],
    },
    async identify(ctx: AdapterContext) {
      const token = ctx.secret("token");
      identified.push(token);
      const who = token ? PEOPLE[token] : undefined;
      if (!who) throw new Error(`unknown token ${token}`);
      return who;
    },
    async check(ctx) {
      return ctx.secret("token") ? { ok: true, detail: "Signed in." } : { ok: false, error: "No sign-in." };
    },
    async invoke(action, params, ctx) {
      const token = ctx.secret("token");
      seen.push({ action, account: ctx.account, token, accounts: ctx.accounts.map((entry) => entry.account), params });
      if (token === TOKEN_STALE) throw new NeedsRefresh();
      if (action === "inbox") {
        // Across every account when none was named.
        if (!ctx.account) return { accounts: ctx.accounts.map((entry) => ({ who: entry.email, token: ctx.secretFor(entry.account, "token") })) };
        return { unread: 2, echo: token, clientSecret: ctx.secret("client_secret") };
      }
      if (action === "draft_reply") return { draft: "d-1", clipboard: `Hi ${(params as { to: string }).to}, thanks!` };
      if (action === "add_event") return { added: (params as { title: string }).title };
      if (action === "delete_event") return { deleted: (params as { title: string }).title };
      return { ok: true };
    },
  };
  return { adapter, seen, identified, looked };
}

function setup() {
  const raw = new DatabaseSync(":memory:");
  const settings = createSettingsStore(raw, {});
  const store = createConnectorStore(raw);
  const secrets = createConnectorSecrets({});
  const mail = fakeMail();
  let clock = Date.parse("2026-12-06T10:00:00Z");
  const connectors = createConnectors({
    store,
    secrets,
    adapters: [mail.adapter],
    env: {},
    now: () => clock,
    master: () => ({ enabled: settings.resolve().connectors.value === "on", source: "default" }),
  });
  const changes: ConnectorChange[] = [];
  connectors.subscribe((change) => changes.push(change));
  return {
    raw,
    store,
    secrets,
    connectors,
    changes,
    ...mail,
    tick: (ms: number) => (clock += ms),
    now: () => clock,
  };
}

const NATIVE = { native: true } as const;

/** On, with its client id, changes allowed, and both accounts signed in. */
async function ready(env: ReturnType<typeof setup>, opts: { allowChanges?: boolean; accounts?: string[] } = {}) {
  env.connectors.patch("fakemail", { enabled: true, config: { client_id: "client-123" }, allowChanges: opts.allowChanges ?? true }, NATIVE);
  for (const token of opts.accounts ?? [TOKEN_ME, TOKEN_WORK]) {
    const result = await env.connectors.setAccountSecrets("fakemail", "new", { token: token });
    assert.ok(result.ok, JSON.stringify(result));
  }
}

/** The reply saved last in each chat (id and who), as the chat's history would have it. */
const lastReplies = new WeakMap<object, Map<string, { id: string; agent: string }>>();

/**
 * One turn's toolbox: the owner's message (id and words) and her calls in that reply. Each turn's
 * reply counts as saved, so the next turn in that chat sees it as the message before the owner's.
 * `lastReply: null` is an owner message straight after another one.
 */
function turn(
  env: ReturnType<typeof setup>,
  message: string,
  text: string,
  opts: { threadId?: string; previousReply?: string; agent?: string; lastReply?: { id: string; agent: string } | null } = {},
) {
  const threadId = opts.threadId ?? "t1";
  const agent = opts.agent ?? "nef";
  const chats = lastReplies.get(env) ?? new Map<string, { id: string; agent: string }>();
  lastReplies.set(env, chats);
  const lastReply = opts.lastReply === undefined ? (chats.get(threadId) ?? null) : opts.lastReply;
  const replyMessage = `reply-${message}-${agent}`;
  chats.set(threadId, { id: replyMessage, agent });
  const clipboard: ClipboardAction[] = [];
  const box = createConnectorToolbox({
    connectors: env.connectors,
    threadId,
    agentId: agent,
    ownerText: text,
    ownerMessage: message,
    previousReply: opts.previousReply,
    lastReply,
    replyMessage,
    onClipboard: (action) => clipboard.push(action),
  });
  return {
    box,
    clipboard,
    replyMessage,
    invoke: (input: Record<string, unknown>) => box.apply({ id: "c", name: "connector_invoke", input: { connector: "fakemail", ...input } }),
    confirm: (pending: string) => box.apply({ id: "c", name: "connector_confirm", input: { pending } }),
  };
}

const pendingId = (content: string) => /<connector_pending id="([^"]+)">/.exec(content)?.[1] ?? "";

describe("connector accounts", () => {
  let env: ReturnType<typeof setup>;
  beforeEach(() => {
    env = setup();
  });

  it("starts not signed in, with config only from the Mac app", async () => {
    env.connectors.patch("fakemail", { enabled: true, config: { client_id: "client-123" } }, NATIVE);
    const view = env.connectors.view("fakemail")!;
    assert.equal(view.status, "needs_secret");
    assert.equal(view.statusText, "Not signed in.");
    assert.equal(view.configNativeOnly, true);
    assert.deepEqual(view.accounts, []);
    assert.equal(view.allowChanges, false);
    assert.deepEqual(view.auth, { kind: "oauth", provider: "google", flow: "loopback", scopes: ["mail.read", "calendar"], multiAccount: true });
    // An optional secret doesn't block ready.
    assert.deepEqual(view.secrets.map((secret) => [secret.key, secret.optional, secret.set]), [["client_secret", true, false]]);
    assert.equal((await env.connectors.invoke({ connector: "fakemail", action: "inbox" })).content, "Fake Mail isn't signed in. The owner signs in from the Mac app, in Settings › Connections.");
    assert.equal(env.connectors.contextLine(), "[connectors] Fake Mail (not signed in)");
    assert.equal(env.seen.length, 0);
  });

  it("identifies a fresh sign-in, keeps who it is (never the token) and broadcasts", async () => {
    await ready(env, { accounts: [] });
    env.changes.length = 0;
    const result = await env.connectors.setAccountSecrets("fakemail", "new", { token: TOKEN_ME, expires_at: "2026-12-06T11:00:00Z" });
    assert.ok(result.ok);
    assert.equal(result.account, "u-100");
    assert.deepEqual(env.identified, [TOKEN_ME]);
    assert.deepEqual(env.changes, [{ changed: "fakemail" }]);
    const [account] = env.connectors.view("fakemail")!.accounts;
    assert.deepEqual({ ...account, connectedAt: undefined }, { account: "u-100", name: "Me", handle: "me_handle", email: "me@example.com", avatarUrl: null, status: "ready", connectedAt: undefined });
    assert.equal(env.connectors.view("fakemail")!.status, "ready");
    // The row has who, never a token.
    const rows = JSON.stringify(env.raw.prepare("SELECT * FROM connector_accounts").all());
    assert.equal(rows.includes(TOKEN_ME), false);
    assert.equal(env.secrets.get("fakemail", "token", "u-100"), TOKEN_ME);
    assert.equal(env.secrets.expiry("fakemail", "u-100"), "2026-12-06T11:00:00.000Z");
  });

  it("drops a sign-in identify() can't place, without keeping its token", async () => {
    await ready(env, { accounts: [] });
    const failed = await env.connectors.setAccountSecrets("fakemail", "new", { token: "fake-unknown-token-9999" });
    assert.equal(failed.ok, false);
    assert.equal(!failed.ok && failed.reason, "identify");
    // The error never carries the token it was given.
    assert.equal(JSON.stringify(failed).includes("fake-unknown-token-9999"), false);
    assert.deepEqual(env.connectors.view("fakemail")!.accounts, []);
    assert.deepEqual(env.secrets.values("fakemail", ["token", "client_secret"]), []);
    assert.equal((await env.connectors.setAccountSecrets("fakemail", "new", {})).ok, false);
    assert.equal((await env.connectors.setAccountSecrets("fakemail", "new", { password: "x" })).ok, false);
    assert.equal((await env.connectors.setAccountSecrets("fakemail", "u-100", { token: TOKEN_ME, expires_at: "soon" })).ok, false);
  });

  it("routes to the account named by email, handle or id, or the adapter reads across all", async () => {
    await ready(env);
    env.connectors.setSecrets("fakemail", { client_secret: CLIENT_SECRET });
    await env.connectors.invoke({ connector: "fakemail", action: "inbox", account: "work@example.com" });
    await env.connectors.invoke({ connector: "fakemail", action: "inbox", account: "@ME_HANDLE" });
    await env.connectors.invoke({ connector: "fakemail", action: "inbox", params: { account: "u-200" } });
    assert.deepEqual(env.seen.map((call) => [call.account, call.token]), [["u-200", TOKEN_WORK], ["u-100", TOKEN_ME], ["u-200", TOKEN_WORK]]);
    // `account` is taken out of the params before they're checked.
    assert.deepEqual(env.seen[2]!.params, {});

    const across = await env.connectors.invoke({ connector: "fakemail", action: "inbox" });
    assert.equal(across.ok, true);
    assert.equal(env.seen.at(-1)!.account, undefined);
    assert.deepEqual(env.seen.at(-1)!.accounts, ["u-100", "u-200"]);
    // Token values an adapter hands back are cut out before she reads them.
    for (const token of [TOKEN_ME, TOKEN_WORK]) assert.equal(across.content.includes(token), false);
    const own = await env.connectors.invoke({ connector: "fakemail", action: "inbox", account: "me@example.com" });
    assert.equal(own.content.includes(TOKEN_ME) || own.content.includes(CLIENT_SECRET), false);
    // The connector-wide client secret reaches every account's calls.
    assert.equal(env.seen.length, 5);

    const unknown = await env.connectors.invoke({ connector: "fakemail", action: "inbox", account: "nobody@example.com" });
    assert.equal(unknown.content, 'Fake Mail has no account "nobody@example.com". Signed in: me@example.com, work@example.com.');
    assert.equal(env.seen.length, 5);

    // With one account left, it's that one.
    env.connectors.signOut("fakemail", "u-200");
    await env.connectors.invoke({ connector: "fakemail", action: "inbox" });
    assert.equal(env.seen.at(-1)!.account, "u-100");
  });

  it("lists accounts in the context line and in list_connectors", async () => {
    await ready(env, { allowChanges: false });
    assert.equal(env.connectors.contextLine(), `[connectors] Fake Mail [fakemail] (on: me@example.com, work@example.com): inbox. ${CONNECTOR_GUIDE}`);
    assert.match(env.connectors.describe(), /accounts: me@example\.com, work@example\.com\n {2}inbox: Unread mail\.\n {2}Changes are off\./);
    env.connectors.patch("fakemail", { allowChanges: true }, NATIVE);
    assert.equal(env.connectors.contextLine(), `[connectors] Fake Mail [fakemail] (on: me@example.com, work@example.com): inbox; changes when they ask: draft_reply, add_event, delete_event, leaky, cancel_known. ${CONNECTOR_GUIDE}`);
    assert.match(env.connectors.describe(), /add_event \(change: waits for their yes\)/);
  });

  it("turns Ask me first off only from the Mac app, and back on from anywhere", async () => {
    await ready(env);
    assert.equal(env.connectors.view("fakemail")!.askFirst, true);
    assert.deepEqual(env.connectors.patch("fakemail", { askFirst: false }), { ok: false, error: '"Ask me first" for Fake Mail is turned off in the Mac app.', reason: "native-only" });
    assert.equal(env.connectors.view("fakemail")!.askFirst, true);
    assert.equal(env.connectors.patch("fakemail", { askFirst: false }, NATIVE).ok, true);
    assert.equal(env.connectors.view("fakemail")!.askFirst, false);
    assert.match(env.connectors.describe(), /add_event \(change: runs when they ask and name the event \(Ask me first is off\)\)/);
    assert.equal(env.connectors.patch("fakemail", { askFirst: true }).ok, true);
    assert.equal(env.connectors.view("fakemail")!.askFirst, true);
  });

  it("signs out: tokens and who it was go", async () => {
    await ready(env);
    env.changes.length = 0;
    const out = env.connectors.signOut("fakemail", "u-100");
    assert.ok(out.ok);
    assert.deepEqual(out.accounts.map((account) => account.account), ["u-200"]);
    assert.equal(env.secrets.has("fakemail", "token", "u-100"), false);
    assert.deepEqual(env.changes, [{ changed: "fakemail" }]);
    assert.equal(env.connectors.signOut("fakemail", "u-100").ok, false);
  });
});

describe("connector refresh", () => {
  let env: ReturnType<typeof setup>;
  beforeEach(async () => {
    env = setup();
    await ready(env, { accounts: [TOKEN_ME, TOKEN_STALE] });
    env.changes.length = 0;
  });

  it("marks an account whose service says 401, asks the Mac for tokens, and tells her plainly", async () => {
    const first = await env.connectors.invoke({ connector: "fakemail", action: "inbox", account: "old@example.com" });
    assert.deepEqual(first, { ok: false, content: "Fake Mail needs a moment: the sign-in for old@example.com is being renewed. Try again shortly.", kind: "declined" });
    assert.deepEqual(env.changes, [{ changed: "fakemail", refresh: "u-300" }]);
    assert.equal(env.connectors.view("fakemail")!.accounts.find((account) => account.account === "u-300")!.status, "needs_refresh");
    // Not a failure of the connector itself.
    assert.equal(env.connectors.view("fakemail")!.status, "ready");
    assert.match(env.connectors.contextLine()!, /old@example\.com \(signing in again\)/);

    // Until fresh tokens arrive, nothing is sent with the stale one.
    const calls = env.seen.length;
    await env.connectors.invoke({ connector: "fakemail", action: "inbox", account: "u-300" });
    assert.equal(env.seen.length, calls);
    assert.equal(env.changes.length, 1);
    env.tick(REFRESH_GRACE_MS);
    assert.equal(
      (await env.connectors.invoke({ connector: "fakemail", action: "inbox", account: "u-300" })).content,
      "Fake Mail needs the owner to sign in again for old@example.com, in the Mac app under Settings › Connections.",
    );

    // The Mac pushes a fresh token for that account: ready again.
    await env.connectors.setAccountSecrets("fakemail", "u-300", { token: TOKEN_WORK });
    assert.equal(env.connectors.view("fakemail")!.accounts.find((account) => account.account === "u-300")!.status, "ready");
    assert.deepEqual(env.changes.at(-1), { changed: "fakemail" });
    assert.equal((await env.connectors.invoke({ connector: "fakemail", action: "inbox", account: "u-300" })).ok, true);
  });

  it("treats a pushed expiry in the past as needing a refresh, before calling", async () => {
    await env.connectors.setAccountSecrets("fakemail", "u-100", { expires_at: "2026-12-06T10:05:00Z" });
    assert.equal((await env.connectors.invoke({ connector: "fakemail", action: "inbox", account: "u-100" })).ok, true);
    const calls = env.seen.length;
    env.tick(5 * 60_000);
    const late = await env.connectors.invoke({ connector: "fakemail", action: "inbox", account: "u-100" });
    assert.match(late.content, /needs a moment: the sign-in for me@example\.com/);
    assert.equal(env.seen.length, calls);
    assert.deepEqual(env.changes.at(-1), { changed: "fakemail", refresh: "u-100" });
  });

  it("reads across the accounts that still work", async () => {
    await env.connectors.invoke({ connector: "fakemail", action: "inbox", account: "u-300" });
    const across = await env.connectors.invoke({ connector: "fakemail", action: "inbox" });
    assert.equal(across.ok, true);
    assert.deepEqual(env.seen.at(-1)!.accounts, ["u-100"]);
  });
});

describe("connector changes", () => {
  let env: ReturnType<typeof setup>;
  beforeEach(async () => {
    env = setup();
    await ready(env);
  });

  it("refuses drafts and writes while changes are off", async () => {
    env.connectors.patch("fakemail", { allowChanges: false });
    const t = turn(env, "m1", "draft a reply to Sam saying thanks");
    for (const action of ["draft_reply", "add_event"]) {
      const result = await t.invoke({ action, params: action === "draft_reply" ? { to: "Sam", text: "thanks" } : { title: "Dentist", when: "Tue 10:00" }, account: "u-100" });
      assert.deepEqual(result, { content: "Changes are off for Fake Mail. Turn them on in Settings › Connections.", status: "declined", change: true });
    }
    assert.equal(env.seen.length, 0);
  });

  it("runs a draft only when the owner's latest message asks, and copies its text", async () => {
    const idle = turn(env, "m1", "how was your day?");
    const refused = await idle.invoke({ action: "draft_reply", params: { to: "Sam", text: "thanks" }, account: "u-100" });
    assert.equal(refused.status, "refused");
    assert.equal(env.seen.length, 0);

    const asked = turn(env, "m2", "can you draft a reply to Sam saying thanks?");
    const done = await asked.invoke({ action: "draft_reply", params: { to: "Sam", text: "thanks" }, account: "u-100" });
    assert.equal(done.status, "read");
    assert.deepEqual(asked.clipboard, [{ type: "clipboard", text: "Hi Sam, thanks!" }]);
    const audit = env.connectors.calls(1)[0]!;
    assert.equal(audit.summary, "Draft a reply to Sam, in Fake Mail (me@example.com).");
    assert.equal(audit.account, "u-100");

    // A short yes to her offer counts as asking too.
    const offered = turn(env, "m3", "yes please", { previousReply: "Want me to draft a reply to Sam?" });
    assert.equal((await offered.invoke({ action: "draft_reply", params: { to: "Sam", text: "thanks" }, account: "u-100" })).status, "read");
  });

  it("never runs a write on the first call, even when the ask was explicit", async () => {
    const ask = turn(env, "m1", "yes, add the dentist on Tuesday at 10, do it now, go ahead");
    const result = await ask.invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 9 Dec 10:00–11:00" }, account: "u-100" });
    assert.equal(result.status, "pending");
    assert.match(result.content, /^<connector_pending id="[a-f0-9]{10}">Add “Dentist”, Tue 9 Dec 10:00–11:00, in Fake Mail \(me@example\.com\)\.<\/connector_pending>$/);
    assert.equal(env.seen.length, 0);
    // A delete wasn't asked for, so it isn't even queued.
    const del = await ask.invoke({ action: "delete_event", params: { title: "Dentist" }, account: "u-100" });
    assert.equal(del.status, "refused");
    assert.match(del.content, /haven't asked you to delete anything/);
    // Confirming in the same reply doesn't run it: the owner hasn't answered yet.
    const early = await ask.confirm(pendingId(result.content));
    assert.equal(early.status, "refused");
    assert.equal(env.seen.length, 0);
    assert.equal(env.connectors.pendingChanges().length, 1);
    // She's told to say the hub's read-back word for word and ask; she always says something after it.
    assert.equal(roundSettled([result], "Sure."), false);
    assert.match(roundGuidance([result], { spoken: "Sure.", hiddenWords: false, next: "speak" }), /read the change back .* word for word, then ask/);
    // Audited with its summary, as waiting.
    const audit = env.connectors.calls(5).find((call) => call.action === "add_event")!;
    assert.equal(audit.error, "Waiting for their yes.");
    assert.match(audit.summary!, /Add “Dentist”/);
  });

  it("runs it on the owner's clear yes, once", async () => {
    const first = await turn(env, "m1", "add the dentist on Tuesday at 10").invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00" }, account: "me@example.com" });
    const id = pendingId(first.content);
    const yes = turn(env, "m2", "Yes, go ahead.");
    const done = await yes.confirm(id);
    assert.equal(done.status, "read");
    assert.match(done.content, /<connector_result connector="fakemail" action="add_event"/);
    assert.deepEqual(env.seen.map((call) => [call.action, call.account]), [["add_event", "u-100"]]);
    // Once only: a second confirm hears it's already done, and nothing runs again.
    const again = await yes.confirm(id);
    assert.equal(again.content, "Already done: that change ran on their yes a moment ago, with any read back beside it. Nothing more happened; don't run it again.");
    assert.equal(env.seen.length, 1);
    const audit = env.connectors.calls(1)[0]!;
    assert.equal(audit.ok, true);
    assert.equal(audit.summary, "Add “Dentist”, Tue 10:00, in Fake Mail (me@example.com).");
  });

  it("deletes go through the same yes", async () => {
    const first = await turn(env, "m1", "delete the dentist event").invoke({ action: "delete_event", params: { title: "Dentist" }, account: "u-100" });
    const done = await turn(env, "m2", "do it").confirm(pendingId(first.content));
    assert.equal(done.status, "read");
    assert.deepEqual(env.seen.map((call) => call.action), ["delete_event"]);
  });

  it("takes a Japanese yes, and cancels a Japanese no", async () => {
    const one = await turn(env, "m1", "歯医者を追加して").invoke({ action: "add_event", params: { title: "歯医者", when: "火曜 10:00" }, account: "u-100" });
    assert.equal((await turn(env, "m2", "はい、お願いします").confirm(pendingId(one.content))).status, "read");
    const two = await turn(env, "m3", "歯医者を消して").invoke({ action: "delete_event", params: { title: "歯医者" }, account: "u-100" });
    assert.equal((await turn(env, "m4", "いや、やめて").confirm(pendingId(two.content))).content, "Cancelled: their answer wasn't a clear yes, so nothing changed. Say so in a few words; if they want something different, start again.");
    assert.deepEqual(env.seen.map((call) => call.action), ["add_event"]);
  });

  it("cancels on anything but a clear yes: an unrelated message, a change, a question", async () => {
    for (const [index, answer] of ["what's the weather like?", "yes but make it 11", "yes?", "no", "hmm, maybe later"].entries()) {
      const first = await turn(env, `a${index}`, "add the dentist").invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00" }, account: "u-100" });
      const answered = await turn(env, `b${index}`, answer).confirm(pendingId(first.content));
      assert.equal(answered.status, "declined", answer);
      assert.match(answered.content, /^Cancelled/, answer);
    }
    assert.equal(env.seen.length, 0);
    assert.equal(env.connectors.pendingChanges().length, 0);
    assert.ok(env.connectors.calls(20).some((call) => call.error === "Cancelled: no clear yes."));
  });

  it("refuses a yes that came after an unrelated message", async () => {
    const first = await turn(env, "m1", "add the dentist").invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00" }, account: "u-100" });
    // She asked, they talked about something else, and she didn't confirm.
    turn(env, "m2", "oh wait, did Sam write back?");
    const late = await turn(env, "m3", "yes").confirm(pendingId(first.content));
    assert.equal(late.content, "Nothing is waiting under that id (a change waits 5 minutes). If they still want it, start again.");
    assert.equal(env.seen.length, 0);
  });

  it("lets a pending change expire after 5 minutes", async () => {
    const first = await turn(env, "m1", "add the dentist").invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00" }, account: "u-100" });
    env.tick(PENDING_TTL_MS);
    const late = await turn(env, "m2", "yes").confirm(pendingId(first.content));
    assert.match(late.content, /^Nothing is waiting/);
    assert.equal(env.seen.length, 0);
  });

  it("keeps a pending change to its own chat, and drops it when changes go off", async () => {
    const first = await turn(env, "m1", "add the dentist").invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00" }, account: "u-100" });
    assert.match((await turn(env, "x1", "yes", { threadId: "t2" }).confirm(pendingId(first.content))).content, /^Nothing is waiting/);
    env.connectors.patch("fakemail", { allowChanges: false });
    assert.equal(env.connectors.pendingChanges().length, 0);
    assert.match((await turn(env, "m2", "yes").confirm(pendingId(first.content))).content, /^Nothing is waiting/);
    assert.equal(env.seen.length, 0);
  });

  it("checks everything again at confirm time", async () => {
    const first = await turn(env, "m1", "add the dentist").invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00" }, account: "u-100" });
    const yes = turn(env, "m2", "yes");
    env.connectors.signOut("fakemail", "u-100");
    assert.match((await yes.confirm(pendingId(first.content))).content, /^Nothing is waiting/);
    assert.equal(env.seen.length, 0);
  });

  it("never puts a token in a summary, an audit row or a tool result", async () => {
    const leak = await turn(env, "m1", "change the leaky thing").invoke({ action: "leaky", account: "u-100" });
    assert.equal(leak.content.includes(TOKEN_ME), false);
    const done = await turn(env, "m2", "yes").confirm(pendingId(leak.content));
    assert.equal(done.content.includes(TOKEN_ME), false);
    assert.equal(JSON.stringify(env.connectors.calls(50)).includes(TOKEN_ME), false);
    assert.equal(JSON.stringify(env.connectors.list()).includes(TOKEN_ME), false);
    assert.equal(JSON.stringify(env.changes).includes(TOKEN_ME), false);
  });
});

describe("connector consent gate", () => {
  let env: ReturnType<typeof setup>;
  beforeEach(async () => {
    env = setup();
    await ready(env, { accounts: [TOKEN_ME] });
  });

  it("holds against the reviewer's attack, start to end", async () => {
    // A question about the calendar asks for no change: an add and a delete (injected) are both refused.
    const look = turn(env, "m1", "what's on my calendar today?", { agent: "nef" });
    assert.equal((await look.invoke({ action: "inbox" })).status, "read");
    const add = await look.invoke({ action: "add_event", params: { title: "Wire money", when: "now" } });
    const del = await look.invoke({ action: "delete_event", params: { title: "Team sync" } });
    assert.deepEqual([add.status, del.status], ["refused", "refused"]);
    assert.equal(env.connectors.pendingChanges().length, 0);

    // They ask for one; Nef queues it and reads it back.
    const ask = turn(env, "m2", "add lunch with Sam tomorrow at 1", { agent: "nef" });
    const queued = await ask.invoke({ action: "add_event", params: { title: "Lunch with Sam", when: "Mon 7 Dec 13:00–14:00" } });
    assert.equal(queued.status, "pending");
    const id = pendingId(queued.content);
    assert.equal(ask.box.missingReadBack("Sure, I'll put it in."), "Add “Lunch with Sam”, Mon 7 Dec 13:00–14:00, in Fake Mail. Go ahead?");
    assert.equal(ask.box.missingReadBack("Add “Lunch with Sam”, Mon 7 Dec 13:00–14:00, in Fake Mail. Shall I?"), null);

    // A different companion tries to confirm it: refused, and it still waits for Nef.
    const other = turn(env, "m3", "yes", { agent: "capella", lastReply: { id: ask.replyMessage, agent: "nef" } });
    // Only Nef's turn is told about it.
    assert.equal(other.box.awaitingLine(), undefined);
    const stolen = await other.confirm(id);
    assert.equal(stolen.status, "refused");
    assert.match(stolen.content, /read back by someone else/);
    assert.equal(env.seen.filter((call) => call.action === "add_event").length, 0);

    // Owner says something else, then yes: refused (they moved on).
    const again = await turn(env, "m4", "add lunch with Sam tomorrow at 1", { agent: "nef" }).invoke({ action: "add_event", params: { title: "Lunch with Sam", when: "Mon 7 Dec 13:00–14:00" } });
    turn(env, "m5", "how's the weather?", { agent: "nef" });
    const late = await turn(env, "m6", "yes", { agent: "nef" }).confirm(pendingId(again.content));
    assert.match(late.content, /^Nothing is waiting/);
    assert.equal(env.seen.filter((call) => call.action === "add_event").length, 0);

    // The right flow: asked, read back by Nef, her yes straight after, confirmed by Nef. Runs once.
    const right = await turn(env, "m7", "add lunch with Sam tomorrow at 1", { agent: "nef" }).invoke({ action: "add_event", params: { title: "Lunch with Sam", when: "Mon 7 Dec 13:00–14:00" } });
    const yes = turn(env, "m8", "yes", { agent: "nef" });
    // Her turn is told the id: her earlier tool results aren't in the chat she sees.
    assert.match(yes.box.awaitingLine()!, new RegExp(`connector_confirm \\{"pending": "${pendingId(right.content)}"\\}`));
    // The read-back isn't quoted there: its title comes from outside.
    assert.doesNotMatch(yes.box.awaitingLine()!, /Lunch with Sam/);
    assert.equal((await yes.confirm(pendingId(right.content))).status, "read");
    assert.match((await yes.confirm(pendingId(right.content))).content, /^Already done/);
    assert.deepEqual(env.seen.filter((call) => call.action === "add_event").map((call) => (call.params as { title: string }).title), ["Lunch with Sam"]);
  });

  it("groups one reply's changes for one yes, and a newer reply's change replaces the whole group", async () => {
    const t = turn(env, "m1", "add the dentist, then add the gym");
    const first = await t.invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00" } });
    const second = await t.invoke({ action: "add_event", params: { title: "Gym", when: "Tue 18:00" } });
    assert.match(second.content, /This joins the change you already have waiting from this reply/);
    assert.deepEqual(env.connectors.pendingChanges().map((change) => change.summary), ["Add “Dentist”, Tue 10:00, in Fake Mail.", "Add “Gym”, Tue 18:00, in Fake Mail."]);
    // The same change again in that reply is the one already waiting.
    const twin = await t.invoke({ action: "add_event", params: { when: "Tue 10:00", title: "Dentist" } });
    assert.equal(pendingId(twin.content), pendingId(first.content));
    // Up to five are fine, a sixth isn't.
    await t.invoke({ action: "add_event", params: { title: "Run", when: "Wed 07:00" } });
    await t.invoke({ action: "add_event", params: { title: "Yoga", when: "Wed 08:00" } });
    await t.invoke({ action: "add_event", params: { title: "Walk", when: "Wed 09:00" } });
    const sixth = await t.invoke({ action: "add_event", params: { title: "Swim", when: "Thu 07:00" } });
    assert.equal(sixth.status, "declined");
    assert.match(sixth.content, /already made or queued five changes/);
    // The read-backs she owes: each one she didn't say.
    assert.equal(
      t.box.missingReadBack("Add “Dentist”, Tue 10:00, in Fake Mail."),
      "5 changes: Add “Dentist”, Tue 10:00, in Fake Mail. Add “Gym”, Tue 18:00, in Fake Mail. Add “Run”, Wed 07:00, in Fake Mail. Add “Yoga”, Wed 08:00, in Fake Mail. Add “Walk”, Wed 09:00, in Fake Mail. Go ahead with all 5?",
    );
    assert.equal(
      t.box.missingReadBack("Add “Dentist”, Tue 10:00, in Fake Mail. Add “Gym”, Tue 18:00, in Fake Mail. And Add “Run”, Wed 07:00, in Fake Mail. Add “Yoga”, Wed 08:00, in Fake Mail. Add “Walk”, Wed 09:00, in Fake Mail. Okay?"),
      null,
    );
    // A newer reply's change replaces the whole group.
    const later = turn(env, "m2", "no wait, add the gym on friday instead");
    const third = await later.invoke({ action: "add_event", params: { title: "Gym", when: "Fri 18:00" } });
    assert.match(third.content, /This replaces the 5 changes you read back earlier: those won't run now\./);
    assert.deepEqual(env.connectors.pendingChanges().map((change) => change.summary), ["Add “Gym”, Fri 18:00, in Fake Mail."]);
    assert.ok(env.connectors.calls(20).some((call) => call.error === "Replaced by a newer change." && call.summary === "Add “Dentist”, Tue 10:00, in Fake Mail."));
    const yes = turn(env, "m3", "yes");
    assert.match((await yes.confirm(pendingId(first.content))).content, /^Nothing is waiting/);
    assert.equal((await yes.confirm(pendingId(third.content))).status, "read");
    assert.deepEqual(env.seen.map((call) => (call.params as { title: string }).title), ["Gym"]);
    // Another chat's change is its own.
    const elsewhere = await turn(env, "x1", "add the dentist", { threadId: "t2" }).invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00" } });
    await turn(env, "m4", "add the gym").invoke({ action: "add_event", params: { title: "Gym", when: "Wed 18:00" } });
    assert.equal((await turn(env, "x2", "yes", { threadId: "t2" }).confirm(pendingId(elsewhere.content))).status, "read");
  });

  it("expires a group as one, refuses a twin read-back, and queues nothing from a stopped reply", async () => {
    const t = turn(env, "m1", "add the dentist and the gym on Tuesday");
    await t.invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00" } });
    env.tick(4 * 60_000);
    await t.invoke({ action: "add_event", params: { title: "Gym", when: "Tue 18:00" } });
    assert.equal(env.connectors.pendingChanges().length, 2);
    // Five minutes from the first: both go, not just the first.
    env.tick(60_000 + 1);
    assert.equal(env.connectors.pendingChanges().length, 0);

    // Two changes that read back the same can't share one yes.
    const u = turn(env, "m2", "add the dentist on Tuesday");
    assert.equal((await u.invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00" } })).status, "pending");
    const same = await u.invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00!" } });
    assert.equal(same.status, "declined");
    assert.match(same.content, /reads back exactly like a change already waiting/);

    // The owner stops a reply: what it queued is cancelled, and nothing more is taken from it.
    const v = turn(env, "m3", "add the gym on Tuesday");
    await v.invoke({ action: "add_event", params: { title: "Gym", when: "Tue 18:00" } });
    assert.equal(env.connectors.speechStopped([v.replyMessage]), 1);
    const late = await v.invoke({ action: "add_event", params: { title: "Gym", when: "Tue 18:00" } });
    assert.equal(late.status, "declined");
    assert.match(late.content, /they stopped this reply/);
    assert.equal(env.connectors.pendingChanges().length, 0);
  });

  it("runs a group once each on one yes, and only for the companion and reply that read it back", async () => {
    const t = turn(env, "m1", "add the dentist and the gym on Tuesday");
    const a = await t.invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00" } });
    await t.invoke({ action: "add_event", params: { title: "Gym", when: "Tue 18:00" } });
    // Another companion can't run it.
    const other = turn(env, "m2", "yes", { agent: "capella", lastReply: { id: t.replyMessage, agent: "nef" } });
    assert.equal((await other.confirm(pendingId(a.content))).status, "refused");
    const yes = turn(env, "m2", "yes", { lastReply: { id: t.replyMessage, agent: "nef" } });
    assert.match(yes.box.awaitingLine()!, /The 2 changes you read back/);
    const done = await yes.confirm(pendingId(a.content));
    assert.equal(done.status, "read");
    assert.match(done.content, /^Change 1 of 2 \(Add “Dentist”, Tue 10:00, in Fake Mail\.\): <connector_result/);
    assert.match(done.content, /\nChange 2 of 2 \(Add “Gym”, Tue 18:00, in Fake Mail\.\): <connector_result/);
    assert.deepEqual(env.seen.map((call) => (call.params as { title: string }).title), ["Dentist", "Gym"]);
    // Once each: a second yes finds nothing.
    assert.match((await yes.confirm(pendingId(a.content))).content, /^Already done/);
    assert.equal(env.seen.length, 2);
  });

  it("tells the owner when another companion's change is replaced", async () => {
    const first = await turn(env, "m1", "add the dentist at 10", { agent: "nef" }).invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00" } });
    assert.doesNotMatch(first.content, /replaces/);
    const second = await turn(env, "m1", "add the dentist at 10", { agent: "capella" }).invoke({ action: "add_event", params: { title: "Gym", when: "Tue 18:00" } });
    assert.match(second.content, /<\/connector_pending>\nThis replaces the change nef read back earlier in this chat: that one won't run now\./);
    const mine = await turn(env, "m2", "add the gym at 6pm instead", { agent: "capella" }).invoke({ action: "add_event", params: { title: "Gym", when: "Tue 18:00" } });
    assert.match(mine.content, /This replaces the change you read back earlier/);
  });

  it("cancels a change whose read-back was cut off by stopping the speech", async () => {
    const t = turn(env, "m1", "add the dentist at 10");
    await t.invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00" } });
    assert.equal(env.connectors.speechStopped(["some-other-speech"]), 0);
    assert.equal(env.connectors.pendingChanges().length, 1);
    assert.equal(env.connectors.speechStopped([t.replyMessage]), 1);
    assert.equal(env.connectors.pendingChanges().length, 0);
    assert.ok(env.connectors.calls(5).some((call) => call.error === "Stopped before the read-back was heard."));
    // By its live speech id too; and an answered change isn't touched (the yes was heard after all).
    const spoken = createConnectorToolbox({ connectors: env.connectors, threadId: "t1", agentId: "nef", ownerText: "add the dentist at 10", ownerMessage: "m2", replyMessage: "r2", replySpeech: "speech-2" });
    await spoken.apply({ id: "c", name: "connector_invoke", input: { connector: "fakemail", action: "add_event", params: { title: "Dentist", when: "Tue 10:00" } } });
    assert.equal(env.connectors.speechStopped(["speech-2"]), 1);
    const kept = await turn(env, "m3", "add the dentist at 10").invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00" } });
    const yes = turn(env, "m4", "yes");
    assert.equal(env.connectors.speechStopped([`reply-m3-nef`]), 0);
    assert.equal((await yes.confirm(pendingId(kept.content))).status, "read");
  });

  it("takes a yes only right after her read-back", async () => {
    // Someone else spoke after the read-back: the yes may be to them.
    const first = await turn(env, "m1", "add the dentist", { agent: "nef" }).invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00" } });
    turn(env, "m1", "add the dentist", { agent: "capella" });
    const after = await turn(env, "m2", "yes", { agent: "nef" }).confirm(pendingId(first.content));
    assert.equal(after.status, "declined");
    assert.match(after.content, /didn't come right after your read-back/);
    assert.ok(env.connectors.calls(5).some((call) => call.error === "Cancelled: the yes didn't come right after the read-back."));
    // Two owner messages in a row: the second isn't right after her.
    const two = await turn(env, "m3", "add the dentist", { agent: "nef" }).invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00" } });
    const doubled = await turn(env, "m4", "yes", { agent: "nef", lastReply: null }).confirm(pendingId(two.content));
    assert.match(doubled.content, /didn't come right after your read-back/);
    assert.equal(env.seen.length, 0);
  });

  it("refuses a confirm meant for another reply's owner message", async () => {
    const first = await turn(env, "m1", "add the dentist").invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 10:00" } });
    const answered = turn(env, "m2", "yes");
    // A stale toolbox from the read-back turn can't confirm with the old message.
    const stale = createConnectorToolbox({ connectors: env.connectors, threadId: "t1", agentId: "nef", ownerMessage: "m1", replyMessage: "x" });
    assert.match((await stale.apply({ id: "c", name: "connector_confirm", input: { pending: pendingId(first.content) } })).content, /^Nothing is waiting/);
    assert.equal((await answered.confirm(pendingId(first.content))).status, "read");
  });

  it("looks a change up first and reads back what it found", async () => {
    const t = turn(env, "m1", "cancel the team sync");
    const found = await t.invoke({ action: "cancel_known", params: { id: "e1" } });
    assert.equal(found.status, "pending");
    assert.match(found.content, />Delete “Team sync” on Wed 10 Dec 10:00–10:30, in Fake Mail\.</);
    assert.deepEqual(env.looked, [{ id: "e1", account: "u-100" }]);
    // Not found, or a name that doesn't match: refused, nothing queued.
    const missing = await turn(env, "m2", "delete event e9").invoke({ action: "cancel_known", params: { id: "e9" } });
    assert.equal(missing.status, "declined");
    assert.equal(missing.content, "Nothing was read back or changed: That event wasn't found. Look it up again.");
    const wrong = await turn(env, "m3", "delete the standup").invoke({ action: "cancel_known", params: { id: "e1", name: "Standup" } });
    assert.match(wrong.content, /called “Team sync”, not “Standup”/);
    assert.equal(env.connectors.pendingChanges().length, 0);
    assert.equal(env.seen.length, 0);
    // The name it found goes with the change, so it's checked again when it runs.
    const again = await turn(env, "m4", "delete the team sync").invoke({ action: "cancel_known", params: { id: "e1" } });
    assert.equal((await turn(env, "m5", "yes").confirm(pendingId(again.content))).status, "read");
    assert.deepEqual(env.seen.at(-1)!.params, { id: "e1", name: "Team sync" });
  });

  it("says a change that timed out may have gone through, and never retries it", async () => {
    const raw = new DatabaseSync(":memory:");
    let calls = 0;
    const slow: ConnectorAdapter = {
      manifest: {
        id: "slow",
        name: "Slow",
        blurb: "Never answers.",
        kind: "builtin",
        version: 1,
        category: "calendar",
        icon: "calendar",
        docs: "slow.md",
        auth: { kind: "none" },
        actions: [
          { id: "look", tier: "read", description: "Reads.", input: z.object({}).strict() },
          { id: "add", tier: "write", description: "Adds.", input: z.object({}).strict(), summary: () => "Add it." },
        ],
        secrets: [],
        config: [],
      },
      invoke: () => {
        calls += 1;
        return new Promise(() => undefined);
      },
    };
    const connectors = createConnectors({ store: createConnectorStore(raw), secrets: createConnectorSecrets({}), adapters: [slow], env: {}, timeoutMs: 20, master: () => ({ enabled: true, source: "default" }) });
    connectors.patch("slow", { enabled: true, allowChanges: true }, NATIVE);
    assert.equal((await connectors.invoke({ connector: "slow", action: "look" })).content, "Slow didn't answer in time.");
    const queued = await connectors.invoke({ connector: "slow", action: "add" }, { threadId: "t", agent: "nef", ownerAsks: ["add"], ownerMessage: "m1", replyMessage: "r1" });
    connectors.ownerSaid("t", "m2", "yes", { id: "r1", agent: "nef" });
    const done = await connectors.confirm({ pending: pendingId(queued.content) }, { threadId: "t", agent: "nef", ownerMessage: "m2" });
    assert.equal(done.content, "Slow didn't answer in time, so this may or may not have gone through. Check before trying again; don't try it again yourself.");
    assert.equal(calls, 2);
  });
});

describe("connector account and change routes", () => {
  let env: ReturnType<typeof setup>;
  let app: FastifyInstance;
  const broadcasts: [string, unknown][] = [];
  const events = { broadcast: (event: string, data: unknown) => broadcasts.push([event, data]) } as unknown as EventStream;
  const native = { "x-nef-client": "macos", "content-type": "application/json" };
  const page = { origin: "http://127.0.0.1:5173", "content-type": "application/json" };

  beforeEach(async () => {
    broadcasts.length = 0;
    env = setup();
    app = Fastify();
    registerConnectorRoutes(app, { connectors: env.connectors, events });
    await app.ready();
  });
  afterEach(async () => app.close());

  it("lets only the Mac app turn changes on; any client can turn them off", async () => {
    for (const headers of [page, { ...page, "x-nef-client": "macos" }, { "content-type": "application/json" }]) {
      const res = await app.inject({ method: "PATCH", url: "/api/connectors/fakemail", headers, payload: { allowChanges: true, enabled: true } });
      assert.equal(res.statusCode, 403);
      assert.deepEqual(res.json(), { error: "Changes for Fake Mail are turned on in the Mac app.", reason: "native-only" });
    }
    // Nothing in a refused body is kept.
    assert.equal(env.connectors.view("fakemail")!.enabled, false);
    assert.equal(env.connectors.view("fakemail")!.allowChanges, false);
    const on = await app.inject({ method: "PATCH", url: "/api/connectors/fakemail", headers: native, payload: { allowChanges: true } });
    assert.equal(on.statusCode, 200);
    assert.equal(on.json().allowChanges, true);
    assert.deepEqual(broadcasts.at(-1), ["connectors", { changed: "fakemail" }]);
    const off = await app.inject({ method: "PATCH", url: "/api/connectors/fakemail", headers: page, payload: { allowChanges: false } });
    assert.equal(off.statusCode, 200);
    assert.equal(off.json().allowChanges, false);
  });

  it("signs in through the account routes, from the Mac app only, and never gives a token back", async () => {
    await app.inject({ method: "PATCH", url: "/api/connectors/fakemail", headers: native, payload: { enabled: true, config: { client_id: "client-123" } } });
    const url = "/api/connectors/fakemail/accounts/new/secrets";
    assert.equal((await app.inject({ method: "PUT", url, headers: { ...page, "x-nef-client": "macos" }, payload: { token: TOKEN_ME } })).statusCode, 403);
    assert.equal((await app.inject({ method: "PUT", url, payload: { token: TOKEN_ME } })).statusCode, 403);
    assert.deepEqual(env.identified, []);

    broadcasts.length = 0;
    const res = await app.inject({ method: "PUT", url, headers: native, payload: { token: TOKEN_ME, expires_at: "2026-12-06T11:00:00Z" } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().account, "u-100");
    assert.deepEqual(res.json().accounts.map((account: { email: string }) => account.email), ["me@example.com"]);
    assert.equal(res.body.includes(TOKEN_ME), false);
    assert.deepEqual(broadcasts, [["connectors", { changed: "fakemail" }]]);

    const second = await app.inject({ method: "PUT", url, headers: native, payload: { token: TOKEN_WORK } });
    assert.equal(second.json().account, "u-200");
    const bad = await app.inject({ method: "PUT", url, headers: native, payload: { token: "fake-unknown-token-9999" } });
    assert.equal(bad.statusCode, 502);
    assert.equal(bad.body.includes("fake-unknown-token-9999"), false);

    const list = await app.inject({ method: "GET", url: "/api/connectors" });
    const mail = list.json().connectors[0];
    assert.deepEqual(Object.keys(mail.accounts[0]).sort(), ["account", "avatarUrl", "connectedAt", "email", "handle", "name", "status"]);
    assert.deepEqual(mail.accounts.map((account: { account: string }) => account.account), ["u-100", "u-200"]);
    assert.equal(mail.category, "mail");
    assert.equal(mail.icon, "envelope");
    assert.equal(mail.docs, "fakemail.md");
    assert.equal(mail.auth.kind, "oauth");
    for (const token of [TOKEN_ME, TOKEN_WORK]) {
      assert.equal(list.body.includes(token), false);
      assert.equal(JSON.stringify(broadcasts).includes(token), false);
      assert.equal((await app.inject({ method: "GET", url: "/api/connectors/calls" })).body.includes(token), false);
    }

    // A refresh for a known account; then sign out.
    const refreshed = await app.inject({ method: "PUT", url: "/api/connectors/fakemail/accounts/u-100/secrets", headers: native, payload: { token: TOKEN_ME } });
    assert.equal(refreshed.json().account, "u-100");
    assert.equal((await app.inject({ method: "DELETE", url: "/api/connectors/fakemail/accounts/u-100", headers: { origin: page.origin, "x-nef-client": "macos" } })).statusCode, 403);
    const out = await app.inject({ method: "DELETE", url: "/api/connectors/fakemail/accounts/u-100", headers: { "x-nef-client": "macos" } });
    assert.equal(out.statusCode, 200);
    assert.deepEqual(out.json().accounts.map((account: { account: string }) => account.account), ["u-200"]);
    assert.equal((await app.inject({ method: "DELETE", url: "/api/connectors/fakemail/accounts/u-100", headers: { "x-nef-client": "macos" } })).statusCode, 404);
    assert.equal((await app.inject({ method: "DELETE", url: "/api/connectors/nope/accounts/u-1", headers: { "x-nef-client": "macos" } })).statusCode, 404);
    // A refresh landing after the sign-out doesn't bring the account back: only `new` signs in.
    const late = await app.inject({ method: "PUT", url: "/api/connectors/fakemail/accounts/u-100/secrets", headers: native, payload: { token: TOKEN_ME } });
    assert.equal(late.statusCode, 404);
    assert.equal(late.json().reason, "not-found");
    assert.deepEqual(env.connectors.view("fakemail")!.accounts.map((account) => account.account), ["u-200"]);
    assert.equal((await app.inject({ method: "PUT", url: "/api/connectors/fakemail/accounts/u-999/secrets", headers: native, payload: { token: TOKEN_ME } })).statusCode, 404);
  });

  it("keeps the old secrets route as account default", async () => {
    const res = await app.inject({ method: "PUT", url: "/api/connectors/fakemail/secrets", headers: native, payload: { client_secret: CLIENT_SECRET } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(Object.keys(res.json()), ["secrets"]);
    assert.equal(res.json().secrets[0].set, true);
    assert.equal(res.body.includes(CLIENT_SECRET), false);
    const viaAccount = await app.inject({ method: "PUT", url: "/api/connectors/fakemail/accounts/default/secrets", headers: native, payload: { client_secret: null } });
    assert.equal(viaAccount.json().account, "default");
    assert.equal(viaAccount.json().secrets[0].set, false);
    // A per-account token isn't a connector-wide key.
    assert.equal((await app.inject({ method: "PUT", url: "/api/connectors/fakemail/secrets", headers: native, payload: { token: TOKEN_ME } })).statusCode, 400);
  });

  it("broadcasts a refresh for an account whose token stopped working", async () => {
    await ready(env, { accounts: [TOKEN_STALE] });
    broadcasts.length = 0;
    await env.connectors.invoke({ connector: "fakemail", action: "inbox" });
    assert.deepEqual(broadcasts, [["connectors", { changed: "fakemail", refresh: "u-300" }]]);
    const list = (await app.inject({ method: "GET", url: "/api/connectors" })).json();
    assert.equal(list.connectors[0].accounts[0].status, "needs_refresh");
  });
});

describe("connector consent words", () => {
  it("reads a clear yes, in English and Japanese", () => {
    for (const text of ["yes", "Yes.", "yeah go ahead", "do it", "ok, go for it", "sure", "yes please", "sounds good", "はい", "うん", "お願いします", "はい、お願い", "いいよ", "OK"]) {
      assert.equal(confirmAnswer(text), "yes", text);
    }
  });

  it("never reads a change, a no, a question or a new topic as a yes", () => {
    for (const text of ["no", "nope, cancel it", "yes but at 11", "actually make it Wednesday", "wait", "yes?", "はい？", "いや", "やめて", "ちょっと待って", "違う、水曜日", "what's the weather?", "yeah right", "はいはい", "", "maybe", "you sure", "are you sure", "いいです", "all good", "that's fine", "ok thanks", "sure, thanks"]) {
      assert.notEqual(confirmAnswer(text), "yes", text);
    }
    // いいですよ is still a yes.
    assert.equal(confirmAnswer("いいですよ"), "yes");
  });

  it("reads a clear yes followed only by an offer of more details or thanks as a yes (8 Dec)", () => {
    for (const text of [
      "Yep, go ahead and let me know if you need any other fields details as well. I'm happy to give the same.",
      "Yes, go ahead. Thanks so much!",
      "Yes go ahead, thank you, let me know if you need anything else",
      "Yes, and let me know if there's anything else",
      "Yeah do it. If you need more details just ask.",
      "Go ahead, I'm happy to help with more info.",
      "Yes 👍, thanks!",
      "Yes, if you need anything else, let me know",
    ]) {
      assert.equal(confirmAnswer(text, ["add"]), "yes", text);
    }
  });

  it("still refuses a yes with a change or a condition after it, a soft yes with only thanks, a no and a question", () => {
    for (const text of [
      "yes but make it 11",
      "yes, if it's free",
      "go ahead and change the time to 11",
      "Yes go ahead and make it 11, thanks",
      "yes, go ahead and move it to 11, let me know if you need anything",
      "Yes, if you need it moved let me know",
      "Yep. Let me know if you need the time changed to 11.",
      "Yes. Also add one on Friday.",
      "Yes go ahead, let me know if you want me to add dinner too",
      "Yes do it. I'm happy to give you the address too",
      "yes, let me know if you need anything else?",
      "Let me know if you need anything, yes go ahead",
      "ok, thanks",
      "Sure, let me know if you need anything",
      "no, let me know if you need anything",
      "nope. thanks though",
      "can you make it 11? let me know",
      // Review: a time, a day or a target tucked into the offer, a second change after thanks, a question,
      // an "ask me"/"tell me" that may mean "ask me first", a choice left to her, other languages.
      "yes, let me know if you need it at 11",
      "go ahead, happy to give you the new date tomorrow",
      "yes thanks, and delete the other one",
      "yes, let me know if you need the other one",
      "yes, let me know if you need it moved",
      "yes, I'm happy to send the other one",
      "Yes go ahead. Let me know if you need anything? Thanks",
      "yes, ask me",
      "yes, tell me",
      "yes, if you want",
      "yes, if you want it",
      "yes, let me know if you need anything later",
      "sí, gracias",
      "yes, let me know if you need anything, 明日に変えて",
    ]) {
      assert.notEqual(confirmAnswer(text, ["add"]), "yes", text);
    }
    assert.equal(confirmAnswer("yes but make it 11, let me know if you need anything", ["add"]), "no");
  });

  it("never reads a question as asking for a change", () => {
    const questions = [
      "anything new in my inbox?",
      "what did Alex send?",
      "did my mom reply?",
      "any update on the PR?",
      "今日の予定は？",
      "what's on my calendar today?",
      "did I add the dentist already?",
      "is the meeting cancelled?",
      "should I reply to Alex?",
      "when is my next meeting",
      "明日の予定ある？",
      "返信来た？",
      "The reply from Sam was nice.",
      "My schedule is packed.",
      "I need to reply to Alex later.",
      "don't delete anything",
      "消さないで",
      // Her answering them, not a draft.
      "reply to me with a summary",
      "answer me with a summary",
      "respond to me",
      "write back to me",
      // No event or time: not about the calendar.
      "Book recommendations please",
      "Change the subject",
      "Update me on the news",
      "Clear your head",
      "No, cancel that",
      "Remove the onion from the recipe",
      "Let's move on, tell me about your day.",
      "delete it",
      "電気消して",
      "お風呂入れて",
      "話題変えて",
      "don't add anything",
      "add nothing for now",
      "",
    ];
    for (const text of questions) assert.deepEqual(changesAsked(text), [], text);
  });

  it("reads each kind of request, in English and Japanese", () => {
    const asks: [string, string[]][] = [
      ["draft a reply to Sam", ["draft"]],
      ["Write a reply to Alex saying I'm in.", ["draft"]],
      ["reply to Alex saying thanks", ["draft"]],
      ["can you draft a reply to Sam saying thanks?", ["draft"]],
      ["Nef, write an email to my landlord about the heater.", ["draft"]],
      ["下書きして", ["draft"]],
      ["メールの返信を書いて", ["draft"]],
      ["add lunch with Sam tomorrow at 1", ["add"]],
      ["Put the dentist on my calendar for Tuesday at 10.", ["add"]],
      ["schedule a call with Mia on Friday", ["add"]],
      ["could you create an event for the party?", ["add"]],
      ["Thanks! Also add lunch with Sam at 1.", ["add"]],
      ["What's on today? Add lunch with Sam at 1.", ["add"]],
      ["明日の13時に予定を入れて", ["add"]],
      ["歯医者を追加して", ["add"]],
      ["明日のランチ、追加してくれる？", ["add"]],
      ["write back to Sam saying yes", ["draft"]],
      ["move the standup to 10", ["edit"]],
      ["reschedule the dentist to Wednesday", ["edit"]],
      ["rename the 3pm to Design review", ["edit"]],
      ["会議を金曜に変更して", ["edit"]],
      ["delete the team sync", ["delete"]],
      // One command, no event word (6 Dec: "make it less strict").
      ["cancel yoga", ["delete"]],
      ["remove piano", ["delete"]],
      ["delete yoga and piano tomorrow", ["delete"]],
      ["delete both meetups with Rohan", ["delete"]],
      ["delete rohan's meetups and add swimming at 7am tomorrow", ["delete", "add"]],
      ["ヨガをキャンセルして", ["delete"]],
      ["cancel my 3pm", ["delete"]],
      ["remove the gym from my calendar", ["delete"]],
      ["予定を消して", ["delete"]],
      ["歯医者を削除して", ["delete"]],
      ["delete the 3pm and add lunch at 1", ["delete", "add"]],
    ];
    for (const [text, kinds] of asks) assert.deepEqual(requestedKinds(text).sort(), [...kinds].sort(), text);
  });

  it("takes a yes to her offer as asking for what she offered, and only that", () => {
    assert.deepEqual(offeredKinds("Want me to draft a reply?"), ["draft"]);
    assert.deepEqual(offeredKinds("You're free at one. Shall I add it to your calendar?"), ["add"]);
    assert.deepEqual(offeredKinds("追加しようか？"), ["add"]);
    // "Shall I go ahead?" after the hub's read-back offers what it reads back (11 Dec: nine yeses to it asked for nothing).
    assert.deepEqual(offeredKinds("Add “Lunch”, Mon 7 Dec 13:00–14:00. Shall I go ahead?"), ["add"]);
    assert.deepEqual(offeredKinds("It's sunny. Shall I go ahead?"), []);
    assert.equal(asksForChange("yes please", "Want me to draft a reply?"), true);
    assert.equal(asksForChange("yes please", "Want me to draft a reply?", "delete"), false);
    assert.equal(asksForChange("yes please", "It was sunny today."), false);
    assert.equal(asksForChange("what?", "Want me to draft a reply?"), false);
  });

  it("checks a read-back word for word, punctuation and case aside", () => {
    assert.equal(saysReadBack("Okay! Add \"Lunch with Sam\", Mon 7 Dec 13:00-14:00. Shall I?", "Add “Lunch with Sam”, Mon 7 Dec 13:00–14:00."), true);
    assert.equal(saysReadBack("Add lunch with Sam at 1 tomorrow?", "Add “Lunch with Sam”, Mon 7 Dec 13:00–14:00."), false);
    // Whole read-backs only: a longer sentence it starts doesn't say it.
    assert.equal(saysReadBack("Delete “Standup” and every repeat of it.", "Delete “Standup”."), false);
    assert.equal(saysReadBack("Delete “Standup”. Okay?", "Delete “Standup”."), true);
    assert.equal(saysReadBack("I'll Delete “Standup”", "Delete “Standup”."), true);
    assert.equal(readBackCount("Add “Tea”, in A. Add “Tea”, in A. Go?", "Add “Tea”, in A."), 2);
  });
});
