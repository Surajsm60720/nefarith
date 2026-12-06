import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, it } from "vitest";
import { z } from "zod";
import { roundGuidance, roundSettled } from "../memory-tools.ts";
import { createSettingsStore } from "../settings.ts";
import type { EventStream } from "../sse.ts";
import { asksForChange, confirmAnswer } from "./consent.ts";
import { createConnectors, PENDING_TTL_MS, REFRESH_GRACE_MS, type ConnectorChange } from "./gateway.ts";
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

function fakeMail() {
  const seen: Seen[] = [];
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
  return { adapter, seen, identified };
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

/** One turn's toolbox: the owner's message (id and words) and her calls in that reply. */
function turn(env: ReturnType<typeof setup>, message: string, text: string, opts: { threadId?: string; previousReply?: string } = {}) {
  const clipboard: ClipboardAction[] = [];
  const box = createConnectorToolbox({
    connectors: env.connectors,
    threadId: opts.threadId ?? "t1",
    agentId: "nef",
    ownerText: text,
    ownerMessage: message,
    previousReply: opts.previousReply,
    onClipboard: (action) => clipboard.push(action),
  });
  return {
    box,
    clipboard,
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
    assert.equal(env.connectors.contextLine(), "[connectors] Fake Mail (on: me@example.com, work@example.com): inbox");
    assert.match(env.connectors.describe(), /accounts: me@example\.com, work@example\.com\n {2}inbox: Unread mail\.\n {2}Changes are off\./);
    env.connectors.patch("fakemail", { allowChanges: true }, NATIVE);
    assert.equal(env.connectors.contextLine(), "[connectors] Fake Mail (on: me@example.com, work@example.com): inbox, draft_reply, add_event, delete_event, leaky");
    assert.match(env.connectors.describe(), /add_event \(change: waits for their yes\)/);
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
      assert.deepEqual(result, { content: "Changes are off for Fake Mail. Turn them on in Settings › Connections.", status: "declined" });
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
    assert.equal(audit.summary, "Draft a reply to Sam. (me@example.com)");
    assert.equal(audit.account, "u-100");

    // A short yes to her offer counts as asking too.
    const offered = turn(env, "m3", "yes please", { previousReply: "Want me to draft a reply to Sam?" });
    assert.equal((await offered.invoke({ action: "draft_reply", params: { to: "Sam", text: "thanks" }, account: "u-100" })).status, "read");
  });

  it("never runs a write on the first call, even when the ask was explicit", async () => {
    const ask = turn(env, "m1", "yes, add the dentist on Tuesday at 10, do it now, go ahead");
    const result = await ask.invoke({ action: "add_event", params: { title: "Dentist", when: "Tue 9 Dec 10:00–11:00" }, account: "u-100" });
    assert.equal(result.status, "pending");
    assert.match(result.content, /^<connector_pending id="[a-f0-9]{10}">Add “Dentist”, Tue 9 Dec 10:00–11:00\. \(me@example\.com\)<\/connector_pending>$/);
    assert.equal(env.seen.length, 0);
    // Deletes too.
    const del = await ask.invoke({ action: "delete_event", params: { title: "Dentist" }, account: "u-100" });
    assert.equal(del.status, "pending");
    assert.equal(env.seen.length, 0);
    // Confirming in the same reply doesn't run it: the owner hasn't answered yet.
    const early = await ask.confirm(pendingId(result.content));
    assert.equal(early.status, "refused");
    assert.equal(env.seen.length, 0);
    assert.equal(env.connectors.pendingChanges().length, 2);
    // She's told to read it back and ask; she always says something after it.
    assert.equal(roundSettled([result], "Sure."), false);
    assert.match(roundGuidance([result], { spoken: "Sure.", hiddenWords: false, next: "speak" }), /read the change .* back .* ask/);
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
    // Once only.
    assert.equal((await yes.confirm(id)).status, "declined");
    assert.equal(env.seen.length, 1);
    const audit = env.connectors.calls(1)[0]!;
    assert.equal(audit.ok, true);
    assert.equal(audit.summary, "Add “Dentist”, Tue 10:00. (me@example.com)");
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
    const leak = await turn(env, "m1", "do the leaky thing").invoke({ action: "leaky", account: "u-100" });
    assert.equal(leak.content.includes(TOKEN_ME), false);
    const done = await turn(env, "m2", "yes").confirm(pendingId(leak.content));
    assert.equal(done.content.includes(TOKEN_ME), false);
    assert.equal(JSON.stringify(env.connectors.calls(50)).includes(TOKEN_ME), false);
    assert.equal(JSON.stringify(env.connectors.list()).includes(TOKEN_ME), false);
    assert.equal(JSON.stringify(env.changes).includes(TOKEN_ME), false);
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
    for (const text of ["no", "nope, cancel it", "yes but at 11", "actually make it Wednesday", "wait", "yes?", "はい？", "いや", "やめて", "ちょっと待って", "違う、水曜日", "what's the weather?", "yeah right", "はいはい", "", "maybe"]) {
      assert.notEqual(confirmAnswer(text), "yes", text);
    }
  });

  it("knows when the owner asks for a draft", () => {
    assert.equal(asksForChange("draft a reply to Sam"), true);
    assert.equal(asksForChange("メールの返信を書いて"), true);
    assert.equal(asksForChange("how are you?"), false);
    assert.equal(asksForChange("yes please", "Want me to draft a reply?"), true);
    assert.equal(asksForChange("yes please", "It was sunny today."), false);
  });
});
