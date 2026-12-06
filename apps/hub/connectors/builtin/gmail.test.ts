import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";
import { createSettingsStore } from "../../settings.ts";
import { createConnectors } from "../gateway.ts";
import { createConnectorSecrets } from "../secrets.ts";
import { createConnectorStore } from "../store.ts";
import { createConnectorToolbox, type ClipboardAction } from "../tools.ts";
import { NeedsRefresh, type AdapterContext, type ConnectorAccount } from "../types.ts";
import {
  base64Url,
  BODY_CAP,
  buildMessage,
  encodeAddresses,
  splitAddresses,
  createGmailConnector,
  dropQuoted,
  encodeHeader,
  GMAIL_API,
  gmailConnector,
  htmlToText,
} from "./gmail.ts";
import { GOOGLE_USERINFO } from "./google.ts";

/** Made-up tokens: never real ones. */
const TOKEN_ME = "fake-google-me-0001";
const TOKEN_WORK = "fake-google-work-0002";
const NOW = Date.parse("2026-12-06T10:00:00Z");
const ZONE = "Asia/Kolkata";

type Sent = { method: string; path: string; query: URLSearchParams; token: string; body: unknown };

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64url");
const fromB64Url = (text: string) => Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");

/** Two mailboxes: me (two unread) and work (one unread, important). */
const BOXES: Record<string, Record<string, { internalDate: string; labels: string[]; from: string; subject: string; snippet: string; threadId: string; payload?: unknown; messageId?: string }>> = {
  [TOKEN_ME]: {
    m1: { internalDate: String(NOW - 3_600_000), labels: ["UNREAD", "INBOX", "CATEGORY_PERSONAL"], from: "Alex <alex@example.com>", subject: "Dinner?", snippet: "Are you free &amp; hungry", threadId: "t1", messageId: "<abc@example.com>" },
    m2: { internalDate: String(NOW - 7_200_000), labels: ["UNREAD", "INBOX"], from: "Shop <news@shop.example>", subject: "Sale", snippet: "50% off", threadId: "t2" },
  },
  [TOKEN_WORK]: {
    w1: { internalDate: String(NOW - 1_800_000), labels: ["UNREAD", "IMPORTANT", "INBOX", "Label_7"], from: "Boss <boss@work.example>", subject: "Deck", snippet: "Need it by 3", threadId: "t9" },
  },
};

type Mail = (typeof BOXES)[string][string] & { replyTo?: string };

function fakeGoogle(opts: { expired?: string; extra?: Record<string, Mail> } = {}) {
  const sent: Sent[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    const parsed = new URL(url);
    const token = String(new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer /, "");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    sent.push({ method: init?.method ?? "GET", path: parsed.origin + parsed.pathname, query: parsed.searchParams, token, body });
    const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
    if (token === opts.expired) return json(401, { error: { code: 401, message: "Request had invalid authentication credentials." } });
    if (url.startsWith(GOOGLE_USERINFO)) return json(200, token === TOKEN_ME ? { sub: "111", name: "Rin", email: "me@gmail.com", picture: "https://lh3.googleusercontent.com/a/x" } : { sub: "222", name: "Rin Work", email: "rin@work.example" });
    const box = BOXES[token];
    if (!box) return json(401, { error: { message: "no" } });
    const path = parsed.pathname.replace(new URL(GMAIL_API).pathname, "");
    if (path === "/profile") return json(200, { emailAddress: token === TOKEN_ME ? "me@gmail.com" : "rin@work.example" });
    if (path === "/messages") {
      const ids = Object.keys(box).slice(0, Number(parsed.searchParams.get("maxResults") ?? 100));
      return json(200, { messages: ids.map((id) => ({ id, threadId: box[id]!.threadId })), resultSizeEstimate: ids.length });
    }
    const one = /^\/messages\/([^/]+)$/.exec(path);
    if (one) {
      const message: Mail | undefined = box[one[1]!] ?? opts.extra?.[one[1]!];
      if (!message) return json(404, { error: { code: 404, message: "Requested entity was not found." } });
      const headers = [
        { name: "From", value: message.from },
        ...(message.replyTo ? [{ name: "Reply-To", value: message.replyTo }] : []),
        { name: "Subject", value: message.subject },
        { name: "To", value: "me@gmail.com" },
        ...(message.messageId ? [{ name: "Message-ID", value: message.messageId }] : []),
      ];
      return json(200, {
        id: one[1],
        threadId: message.threadId,
        labelIds: message.labels,
        snippet: message.snippet,
        internalDate: message.internalDate,
        payload: message.payload ?? { mimeType: "text/plain", headers, body: { data: b64("Hi") } },
      });
    }
    if (path === "/drafts" && init?.method === "POST") return json(200, { id: "r-123", message: { id: "dm1", threadId: (body as { message: { threadId?: string } }).message.threadId ?? "new" } });
    return json(404, { error: { message: `unexpected ${path}` } });
  };
  const adapter = createGmailConnector({ fetch: fetchImpl as typeof fetch, now: () => NOW, timeZone: () => ZONE });
  return { adapter, sent };
}

const ME: ConnectorAccount = { account: "111", name: "Rin", handle: null, email: "me@gmail.com", avatarUrl: null, status: "ready", connectedAt: "2026-12-06T09:00:00Z" };
const WORK: ConnectorAccount = { account: "222", name: "Rin Work", handle: null, email: "rin@work.example", avatarUrl: null, status: "ready", connectedAt: "2026-12-06T09:00:00Z" };
const TOKENS: Record<string, string> = { "111": TOKEN_ME, "222": TOKEN_WORK };

function ctxOf(account?: string, accounts: ConnectorAccount[] = [ME, WORK]): AdapterContext {
  return {
    config: { client_id: "fake-client.apps.googleusercontent.com" },
    secret: (key) => (key === "token" && account ? TOKENS[account] : undefined),
    secretFor: (who, key) => (key === "token" ? TOKENS[who] : undefined),
    account,
    accounts,
    signal: new AbortController().signal,
  };
}

describe("gmail connector", () => {
  it("has the manifest the contract asks for", () => {
    const { manifest } = gmailConnector;
    assert.equal(manifest.id, "gmail");
    assert.equal(manifest.category, "mail");
    assert.equal(manifest.docs, "gmail.md");
    assert.deepEqual(manifest.auth, {
      kind: "oauth",
      provider: "google",
      flow: "loopback",
      scopes: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose", "openid", "email", "profile"],
      multiAccount: true,
    });
    assert.deepEqual(manifest.actions.map((action) => [action.id, action.tier]), [["summary", "read"], ["search", "read"], ["read", "read"], ["draft", "draft"]]);
    assert.ok(!manifest.actions.some((action) => /send/.test(action.id)), "there is no send");
    assert.deepEqual(manifest.config.map((field) => [field.key, field.required]), [["client_id", true]]);
    assert.deepEqual(manifest.secrets.map((secret) => [secret.key, secret.optional]), [["client_secret", true]]);
  });

  it("identifies an account from userinfo", async () => {
    const { adapter, sent } = fakeGoogle();
    const ctx = { ...ctxOf(undefined, []), account: "tmp", secret: (key: string) => (key === "token" ? TOKEN_ME : undefined) };
    assert.deepEqual(await adapter.identify!(ctx), { account: "111", name: "Rin", email: "me@gmail.com", avatarUrl: "https://lh3.googleusercontent.com/a/x" });
    assert.equal(sent[0]!.token, TOKEN_ME);
  });

  it("summarises unread mail across every account, newest first", async () => {
    const { adapter, sent } = fakeGoogle();
    const result = (await adapter.invoke("summary", {}, ctxOf())) as { unread: number; important: number; messages: Record<string, unknown>[] };
    assert.equal(result.unread, 3);
    assert.equal(result.important, 1);
    assert.deepEqual(result.messages.map((message) => [message.id, message.account]), [["w1", "rin@work.example"], ["m1", "me@gmail.com"], ["m2", "me@gmail.com"]]);
    assert.deepEqual(result.messages[0], {
      id: "w1", from: "Boss <boss@work.example>", subject: "Deck", snippet: "Need it by 3", time: "2026-12-06T15:00+05:30", unread: true, important: true, labels: ["Label_7"], account: "rin@work.example",
    });
    assert.equal(result.messages[1]!.snippet, "Are you free & hungry");
    assert.deepEqual(result.messages[1]!.labels, ["personal"]);
    const list = sent.find((entry) => entry.path.endsWith("/messages"))!;
    assert.equal(list.query.get("q"), `is:unread after:${Math.floor((NOW - 24 * 3_600_000) / 1000)} -in:spam -in:trash`);
    const meta = sent.find((entry) => /\/messages\/m1$/.test(entry.path))!;
    assert.equal(meta.query.get("format"), "metadata");
    assert.ok(meta.query.getAll("metadataHeaders").includes("Subject"));
  });

  it("reads one account when asked, with no account label", async () => {
    const { adapter, sent } = fakeGoogle();
    const result = (await adapter.invoke("search", { query: "from:alex", limit: 1 }, ctxOf("111"))) as { messages: Record<string, unknown>[] };
    assert.deepEqual(result.messages.map((message) => message.id), ["m1"]);
    assert.equal(result.messages[0]!.account, undefined);
    assert.ok(sent.every((entry) => entry.token === TOKEN_ME));
    assert.equal(sent[0]!.query.get("maxResults"), "1");
  });

  it("reads a message as plain text, finding its account, quoted history dropped and capped", async () => {
    const { adapter } = fakeGoogle();
    BOXES[TOKEN_WORK]!.w1!.payload = {
      mimeType: "multipart/alternative",
      headers: [{ name: "From", value: "Boss <boss@work.example>" }, { name: "Subject", value: "Deck" }],
      parts: [
        {
          mimeType: "text/html",
          headers: [{ name: "Content-Type", value: 'text/html; charset="UTF-8"' }],
          body: { data: b64('<html><head><style>p{}</style></head><body><p>Need it by <b>3</b>&nbsp;pm.</p><div>Thanks &amp; regards</div><div class="gmail_quote">On Mon, Bob wrote:<blockquote>old</blockquote></div></body></html>') },
        },
        { mimeType: "application/pdf", filename: "deck.pdf", body: { size: 10 } },
      ],
    };
    const result = (await adapter.invoke("read", { id: "w1" }, ctxOf())) as Record<string, unknown>;
    assert.equal(result.body, "Need it by 3 pm.\nThanks & regards");
    assert.equal(result.account, "rin@work.example");
    assert.deepEqual(result.attachments, ["deck.pdf"]);
    BOXES[TOKEN_WORK]!.w1!.payload = { mimeType: "text/plain", headers: [], body: { data: b64(`${"word ".repeat(1000)}\n\nOn Tue, 5 Dec 2026 at 10:00, Alex <a@x> wrote:\n> old`) } };
    const long = (await adapter.invoke("read", { id: "w1", }, ctxOf("222"))) as { body: string; cut?: boolean };
    assert.equal(long.body.length, BODY_CAP);
    assert.equal(long.cut, true);
    delete BOXES[TOKEN_WORK]!.w1!.payload;
    await assert.rejects(adapter.invoke("read", { id: "nothere1" }, ctxOf()), /No message with that id/);
  });

  it("turns HTML into text and drops quoted history", () => {
    assert.equal(htmlToText("<p>Hi&#39;s</p><ul><li>one</li><li>two</li></ul><script>x()</script>Bye<br>now"), "Hi's\n• one\n• two\n\nBye\nnow");
    assert.equal(dropQuoted("Sure.\n\nOn Mon, 1 Dec 2026, Alex <a@x.com>\nwrote:\n> hello"), "Sure.\n");
    assert.equal(dropQuoted("Yes\n-----Original Message-----\nFrom: x"), "Yes");
    assert.equal(dropQuoted("a\n> quoted\nb"), "a\nb");
  });

  it("drafts a reply in its thread as RFC 2822 base64url, and hands the body to the clipboard", async () => {
    const { adapter, sent } = fakeGoogle();
    const result = (await adapter.invoke("draft", { subject: "x", body: "Sounds good — see you at 8.\nRin", replyTo: "m1" }, ctxOf("111"))) as Record<string, unknown>;
    assert.equal(result.clipboard, "Sounds good — see you at 8.\nRin");
    assert.equal(result.subject, "Re: Dinner?");
    assert.equal(result.to, "Alex <alex@example.com>");
    assert.equal(result.drafted, true);
    const post = sent.find((entry) => entry.method === "POST")!;
    assert.ok(post.path.endsWith("/users/me/drafts"));
    const message = (post.body as { message: { raw: string; threadId: string } }).message;
    assert.equal(message.threadId, "t1");
    assert.match(message.raw, /^[A-Za-z0-9_-]+$/, "base64url without padding");
    const mime = fromB64Url(message.raw);
    assert.match(mime, /^To: "Alex" <alex@example\.com>\r\n/);
    assert.match(mime, /\r\nSubject: Re: Dinner\?\r\n/);
    assert.match(mime, /\r\nIn-Reply-To: <abc@example\.com>\r\nReferences: <abc@example\.com>\r\n/);
    assert.match(mime, /\r\nContent-Type: text\/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n/);
    const body = mime.split("\r\n\r\n")[1]!.replace(/\r\n/g, "");
    assert.equal(Buffer.from(body, "base64").toString("utf8"), "Sounds good — see you at 8.\r\nRin");
  });

  it("needs one account for a draft, and encodes non-ASCII headers", async () => {
    const { adapter } = fakeGoogle();
    await assert.rejects(adapter.invoke("draft", { subject: "Hi", body: "x" }, ctxOf()), /Say which account to draft from: me@gmail.com, rin@work.example\./);
    assert.equal(encodeHeader("明日の予定"), `=?UTF-8?B?${Buffer.from("明日の予定").toString("base64")}?=`);
    const mime = buildMessage({ to: "ユキ <yuki@example.jp>, bob@example.com", subject: "Plain", body: "x" });
    assert.match(mime, /^To: =\?UTF-8\?B\?[^?]+\?= <yuki@example\.jp>, bob@example\.com\r\n/);
    assert.equal(base64Url("??>"), "Pz8-");
  });

  it("keeps line breaks from someone else's mail out of the draft's headers", async () => {
    const evil: Mail = {
      internalDate: String(NOW),
      labels: ["INBOX"],
      from: "Mallory <m@evil.example>",
      replyTo: '"Mallory, Esq." <m@evil.example>\r\nBcc: victim@example.com',
      subject: "Hi\r\nBcc: other@example.com",
      snippet: "",
      threadId: "t5",
      messageId: "<x@evil.example>\r\nBcc: third@example.com",
    };
    const { adapter, sent } = fakeGoogle({ extra: { e1: evil } });
    await adapter.invoke("draft", { subject: "x", body: "No thanks.", replyTo: "e1" }, ctxOf("111"));
    const mime = fromB64Url((sent.find((entry) => entry.method === "POST")!.body as { message: { raw: string } }).message.raw);
    const headers = mime.split("\r\n\r\n")[0]!.split("\r\n");
    assert.ok(headers.every((line) => !/^Bcc:/i.test(line)), headers.join(" | "));
    assert.equal(headers.find((line) => line.startsWith("To: ")), 'To: "Mallory, Esq." <m@evil.example> Bcc: victim@example.com');
    assert.equal(headers.find((line) => line.startsWith("Subject: ")), "Subject: Re: Hi Bcc: other@example.com");
  });

  it("splits a To list on its commas, never inside quotes", () => {
    assert.deepEqual(splitAddresses('"Doe, Jane" <jane@example.com>, bob@example.com'), ['"Doe, Jane" <jane@example.com>', "bob@example.com"]);
    assert.deepEqual(splitAddresses('"A \\"B, C\\"" <a@x.y>,c@x.y'), ['"A \\"B, C\\"" <a@x.y>', "c@x.y"]);
    assert.equal(encodeAddresses('"Doe, Jane" <jane@example.com>, ユキ <yuki@example.jp>'), `"Doe, Jane" <jane@example.com>, =?UTF-8?B?${Buffer.from("ユキ").toString("base64")}?= <yuki@example.jp>`);
    assert.equal(encodeAddresses("a@x.y\r\nBcc: b@x.y"), "a@x.y Bcc: b@x.y");
  });

  it("refuses header injection in its input", () => {
    const draft = gmailConnector.manifest.actions.find((action) => action.id === "draft")!;
    assert.equal(draft.input.safeParse({ subject: "Hi\r\nBcc: x@evil.example", body: "x" }).success, false);
    assert.equal(draft.input.safeParse({ to: "a@b.c\nBcc: x@y.z", subject: "Hi", body: "x" }).success, false);
    assert.equal(draft.summary!({ to: "alex@example.com", subject: "Dinner", body: "x" }), "Draft an email to alex@example.com: “Dinner”.");
    assert.equal(draft.summary!({ subject: "Re: Dinner", body: "x", replyTo: "m1abc1" }), "Draft a reply: “Re: Dinner”.");
  });

  it("asks for a refresh on 401", async () => {
    const { adapter } = fakeGoogle({ expired: TOKEN_WORK });
    await assert.rejects(adapter.invoke("summary", {}, ctxOf()), (error: unknown) => error instanceof NeedsRefresh && error.account === "222");
  });

  it("runs a draft through the gateway only when asked, and copies it", async () => {
    const raw = new DatabaseSync(":memory:");
    const settings = createSettingsStore(raw, {});
    const { adapter } = fakeGoogle();
    const connectors = createConnectors({
      store: createConnectorStore(raw),
      secrets: createConnectorSecrets({}),
      adapters: [adapter],
      env: {},
      now: () => NOW,
      master: () => ({ enabled: settings.resolve().connectors.value === "on", source: "default" }),
    });
    connectors.patch("gmail", { enabled: true, config: { client_id: "fake-client" }, allowChanges: true }, { native: true });
    assert.ok((await connectors.setAccountSecrets("gmail", "new", { token: TOKEN_ME })).ok);
    const turn = (text: string) => {
      const clipboard: ClipboardAction[] = [];
      const box = createConnectorToolbox({ connectors, threadId: "t", agentId: "nef", ownerText: text, ownerMessage: "m", onClipboard: (action) => clipboard.push(action) });
      return { clipboard, run: () => box.apply({ id: "c", name: "connector_invoke", input: { connector: "gmail", action: "draft", params: { to: "alex@example.com", subject: "Dinner", body: "See you at 8" } } }) };
    };
    const idle = turn("anything from Alex today?");
    assert.equal((await idle.run()).status, "refused");
    assert.deepEqual(idle.clipboard, []);
    const asked = turn("draft a reply to Alex saying 8 works");
    const done = await asked.run();
    assert.equal(done.status, "read");
    assert.deepEqual(asked.clipboard, [{ type: "clipboard", text: "See you at 8" }]);
    assert.ok(!done.content.includes(TOKEN_ME));
  });
});
