import { z } from "zod";
import type { AdapterContext, ConnectorAdapter } from "../types.ts";
import { ownerTimeZone } from "../../reminders.ts";
import { clip, guardedFetch } from "./http.ts";
import {
  accountsFor,
  eachAccount,
  GOOGLE_SCOPE,
  googleAuth,
  googleCall,
  googleClientConfig,
  googleClientSecrets,
  googleIdentify,
  oneAccount,
  type GoogleAccount,
  type GoogleDeps,
} from "./google.ts";
import { localStamp } from "./calendar-shared.ts";

/**
 * Gmail (id `gmail`): recent unread mail, search, one message as plain text, and drafts, straight
 * from the Gmail API (https://developers.google.com/workspace/gmail/api/reference/rest). Reads
 * use `gmail.readonly`; drafts `gmail.compose`. There is no send: a draft waits in Gmail for the
 * owner, and its text is copied to the Mac's clipboard. Mail is someone else's words: the gateway
 * hands it to her marked as outside data.
 */

export const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";

/** How much of one message's body she gets. */
export const BODY_CAP = 3000;
const HEADERS = ["From", "To", "Cc", "Subject", "Date", "Reply-To", "Message-ID", "References"];

const oneLine = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\r\n]*$/, "must be one line");
/** A Gmail message id: hex. */
const messageId = z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/, "isn't a Gmail message id");

export const summaryInput = z.object({ hours: z.number().int().min(1).max(168).optional(), limit: z.number().int().min(1).max(25).optional() }).strict();
export const searchInput = z.object({ query: oneLine(300), limit: z.number().int().min(1).max(25).optional() }).strict();
export const readInput = z.object({ id: messageId }).strict();
export const draftInput = z
  .object({
    to: oneLine(500).optional(),
    subject: oneLine(250),
    body: z.string().min(1).max(20_000),
    /** The message this answers: the draft joins its thread. */
    replyTo: messageId.optional(),
  })
  .strict();
type DraftInput = z.infer<typeof draftInput>;

type Header = { name?: string; value?: string };
type Part = { mimeType?: string; filename?: string; headers?: Header[]; body?: { data?: string; size?: number }; parts?: Part[] };
type Message = { id: string; threadId?: string; labelIds?: string[]; snippet?: string; internalDate?: string; payload?: Part };

export function createGmailConnector(deps: GoogleDeps = { fetch: guardedFetch, now: () => Date.now(), timeZone: ownerTimeZone }): ConnectorAdapter {
  const call = <T>(ctx: AdapterContext, who: GoogleAccount, path: string, request?: Parameters<typeof googleCall>[4], allow404 = false) =>
    googleCall<T>(deps, ctx, who, `${GMAIL_API}${path}`, request, allow404);

  /** Message ids for a search, newest first. */
  async function list(ctx: AdapterContext, who: GoogleAccount, q: string, limit: number): Promise<string[]> {
    const found = await call<{ messages?: { id: string }[] }>(ctx, who, "/messages", { query: { q, maxResults: limit } });
    return (found?.messages ?? []).map((message) => message.id).slice(0, limit);
  }

  /** Headers and snippet only (format=metadata). */
  async function meta(ctx: AdapterContext, who: GoogleAccount, id: string, allow404 = false): Promise<Message | null> {
    return call<Message>(ctx, who, `/messages/${encodeURIComponent(id)}`, { query: { format: "metadata", metadataHeaders: HEADERS } }, allow404);
  }

  /** One line per message, across the accounts asked about, newest first. */
  async function rows(ctx: AdapterContext, q: string, limit: number) {
    const accounts = accountsFor(ctx);
    const found = await eachAccount(accounts, async (who) => {
      const ids = await list(ctx, who, q, limit);
      const messages = await Promise.all(ids.map((id) => meta(ctx, who, id, true)));
      return messages.filter((message): message is Message => Boolean(message));
    });
    const several = accounts.length > 1;
    return found
      .flatMap(({ who, value }) => value.map((message) => ({ message, who })))
      .sort((a, b) => Number(b.message.internalDate ?? 0) - Number(a.message.internalDate ?? 0))
      .slice(0, limit)
      .map(({ message, who }) => row(message, several ? who.label : undefined, deps.timeZone()));
  }

  return {
    manifest: {
      id: "gmail",
      name: "Gmail",
      blurb: "Your recent mail, search and reading, and drafts she can start for you. She never sends.",
      kind: "builtin",
      version: 1,
      category: "mail",
      icon: "envelope.fill",
      docs: "gmail.md",
      auth: googleAuth([GOOGLE_SCOPE("gmail.readonly"), GOOGLE_SCOPE("gmail.compose")]),
      actions: [
        {
          id: "summary",
          tier: "read",
          description:
            'Unread mail from the last hours across every signed-in account (or one, with account): params {"hours": 1–168 (default 24), "limit": 1–25 (default 10)}. Sender, subject, snippet, time, labels, id; important ones marked. For a quick summary of the inbox.',
          input: summaryInput,
        },
        {
          id: "search",
          tier: "read",
          description: 'Searches with Gmail\'s own search words: params {"query": "from:alex is:unread", "limit": 1–25 (default 10)}. Sender, subject, date, snippet, id.',
          input: searchInput,
        },
        {
          id: "read",
          tier: "read",
          description: 'One message: params {"id": "<id from summary or search>"} (with its account when there are several). Headers and the body as plain text, quoted history left out, capped at about 3,000 characters.',
          input: readInput,
        },
        {
          id: "draft",
          tier: "draft",
          description:
            'Starts a draft in Gmail and copies its text to the clipboard; never sends: params {"subject", "body", "to"?, "replyTo"?: "<message id>"}. A reply joins that message\'s thread and goes to its sender unless "to" is given. With several accounts, say which one.',
          input: draftInput,
          summary: (params) => draftSummary(params as DraftInput),
          // A reply with no "to" goes to the original's Reply-To or sender: looked up, so the gateway checks
          // the real recipient in a turn that read outside text.
          recipients: async (params, ctx) => {
            const input = draftInput.parse(params ?? {});
            if (input.to || !input.replyTo) return input.to ? [input.to] : [];
            const original = await meta(ctx, oneAccount(ctx, "draft from"), input.replyTo, true);
            if (!original) throw new Error("The message to reply to wasn't found in that account.");
            const header = (name: string) => oneHeaderLine(headerOf(original.payload, name));
            const to = header("Reply-To") || header("From");
            return to ? [to] : [];
          },
        },
      ],
      secrets: googleClientSecrets,
      config: googleClientConfig,
    },

    identify: (ctx) => googleIdentify(deps, ctx),

    async check(ctx) {
      const accounts = accountsFor(ctx);
      const profiles = await eachAccount(accounts, (who) => call<{ emailAddress?: string; messagesTotal?: number }>(ctx, who, "/profile"));
      return { ok: true, detail: `Reads ${profiles.map(({ who, value }) => value?.emailAddress ?? who.label).join(", ")}.` };
    },

    async invoke(action, params, ctx) {
      switch (action) {
        case "summary": {
          const { hours = 24, limit = 10 } = summaryInput.parse(params ?? {});
          const after = Math.floor((deps.now() - hours * 3_600_000) / 1000);
          // Gmail's search box words: unread, newer than the cut-off, not spam or trash.
          const messages = await rows(ctx, `is:unread after:${after} -in:spam -in:trash`, limit);
          return { hours, unread: messages.length, important: messages.filter((message) => message.important).length, messages };
        }
        case "search": {
          const { query, limit = 10 } = searchInput.parse(params ?? {});
          return { query, messages: await rows(ctx, query, limit) };
        }
        case "read": {
          const { id } = readInput.parse(params ?? {});
          // Without an account, the message is looked for in each one.
          for (const who of accountsFor(ctx)) {
            const message = await call<Message>(ctx, who, `/messages/${encodeURIComponent(id)}`, { query: { format: "full" } }, true);
            if (message) return readable(message, accountsFor(ctx).length > 1 ? who.label : undefined, deps.timeZone());
          }
          throw new Error("No message with that id. Search again for it.");
        }
        case "draft": {
          const input = draftInput.parse(params ?? {});
          const who = oneAccount(ctx, "draft from");
          let to = input.to;
          let subject = input.subject;
          let thread: { threadId?: string; inReplyTo?: string; references?: string } = {};
          if (input.replyTo) {
            const original = await meta(ctx, who, input.replyTo, true);
            if (!original) throw new Error("The message to reply to wasn't found in that account.");
            // Taken from someone else's mail: no line breaks get into the draft's headers.
            const header = (name: string) => oneHeaderLine(headerOf(original.payload, name));
            to ??= header("Reply-To") || header("From");
            if (!/^re:/i.test(subject)) {
              const theirs = header("Subject");
              subject = theirs ? (/^re:/i.test(theirs) ? theirs : `Re: ${theirs}`) : subject;
            }
            const messageIdHeader = header("Message-ID");
            thread = {
              threadId: original.threadId,
              inReplyTo: messageIdHeader || undefined,
              references: [header("References"), messageIdHeader].filter(Boolean).join(" ") || undefined,
            };
          }
          const raw = base64Url(buildMessage({ to, subject, body: input.body, inReplyTo: thread.inReplyTo, references: thread.references }));
          const made = await call<{ id?: string; message?: { id?: string; threadId?: string } }>(ctx, who, "/drafts", {
            method: "POST",
            body: { message: { raw, ...(thread.threadId ? { threadId: thread.threadId } : {}) } },
          });
          return {
            drafted: true,
            draftId: made?.id,
            account: who.label,
            to: to ?? null,
            subject,
            reply: Boolean(input.replyTo),
            note: "Saved as a draft in Gmail, not sent. The text is on the clipboard.",
            clipboard: input.body,
          };
        }
        default:
          throw new Error(`no action "${action}"`);
      }
    },
  };
}

/** "Draft a reply to alex@example.com: “Re: Dinner”." */
export function draftSummary(input: DraftInput): string {
  const subject = `“${clip(input.subject, 80)}”`;
  if (input.replyTo) return input.to ? `Draft a reply to ${clip(input.to, 80)}: ${subject}.` : `Draft a reply: ${subject}.`;
  return input.to ? `Draft an email to ${clip(input.to, 80)}: ${subject}.` : `Draft an email: ${subject}.`;
}

export function headerOf(part: Part | undefined, name: string): string {
  const found = part?.headers?.find((header) => header.name?.toLowerCase() === name.toLowerCase());
  return found?.value?.trim() ?? "";
}

/** One message as a list row. */
function row(message: Message, account: string | undefined, timeZone: string) {
  const labels = message.labelIds ?? [];
  const at = Number(message.internalDate);
  return compactRow({
    id: message.id,
    from: clip(headerOf(message.payload, "From"), 100),
    subject: clip(headerOf(message.payload, "Subject"), 150) || "(no subject)",
    snippet: clip(decodeEntities(message.snippet ?? ""), 200),
    time: Number.isFinite(at) && at > 0 ? localStamp(at, timeZone) : undefined,
    unread: labels.includes("UNREAD") || undefined,
    important: labels.includes("IMPORTANT") || undefined,
    labels: labelWords(labels),
    account,
  });
}

/** The labels worth saying: user labels and categories, not the system ones every message has. */
function labelWords(labels: string[]): string[] | undefined {
  const words = labels
    .filter((label) => !["UNREAD", "IMPORTANT", "INBOX", "SENT", "DRAFT", "SPAM", "TRASH", "CHAT"].includes(label))
    .map((label) => (label.startsWith("CATEGORY_") ? label.slice(9).toLowerCase() : label))
    .slice(0, 6);
  return words.length ? words : undefined;
}

function compactRow<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined && field !== "")) as T;
}

/** One message to read: headers, then the body as plain text without quoted history. */
export function readable(message: Message, account: string | undefined, timeZone: string) {
  const { text, cut } = bodyText(message.payload);
  const at = Number(message.internalDate);
  const attachments = attachmentNames(message.payload);
  return compactRow({
    id: message.id,
    from: clip(headerOf(message.payload, "From"), 150),
    to: clip(headerOf(message.payload, "To"), 300),
    cc: clip(headerOf(message.payload, "Cc"), 300),
    subject: clip(headerOf(message.payload, "Subject"), 200) || "(no subject)",
    time: Number.isFinite(at) && at > 0 ? localStamp(at, timeZone) : undefined,
    labels: labelWords(message.labelIds ?? []),
    account,
    attachments: attachments.length ? attachments : undefined,
    body: text || clip(decodeEntities(message.snippet ?? ""), 300),
    cut: cut || undefined,
  });
}

function attachmentNames(part: Part | undefined, out: string[] = []): string[] {
  if (!part) return out;
  if (part.filename) out.push(clip(part.filename, 80));
  for (const child of part.parts ?? []) attachmentNames(child, out);
  return out.slice(0, 10);
}

/** The first text/plain part, else text/html turned into text; quoted history dropped, capped. */
export function bodyText(payload: Part | undefined): { text: string; cut: boolean } {
  const plain = findPart(payload, "text/plain");
  const html = plain ? undefined : findPart(payload, "text/html");
  const chosen = plain ?? html;
  if (!chosen?.body?.data) return { text: "", cut: false };
  const decoded = decodeData(chosen.body.data, charsetOf(chosen));
  const asText = html ? htmlToText(decoded) : decoded;
  const trimmed = dropQuoted(asText).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\n{3,}/g, "\n\n").trim();
  if (trimmed.length <= BODY_CAP) return { text: trimmed, cut: false };
  return { text: `${trimmed.slice(0, BODY_CAP - 1)}…`, cut: true };
}

function findPart(part: Part | undefined, type: string): Part | undefined {
  if (!part) return undefined;
  if (part.mimeType?.toLowerCase() === type && !part.filename && part.body?.data) return part;
  for (const child of part.parts ?? []) {
    const found = findPart(child, type);
    if (found) return found;
  }
  return undefined;
}

function charsetOf(part: Part): string {
  const type = headerOf(part, "Content-Type");
  return /charset="?([^";\s]+)"?/i.exec(type)?.[1]?.toLowerCase() ?? "utf-8";
}

/** Gmail's base64url body bytes, read in the part's charset. */
function decodeData(data: string, charset: string): string {
  const bytes = Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", reg: "®", trade: "™", bull: "•", middot: "·", zwnj: "", zwj: "" };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1]?.toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** HTML mail as plain text: no scripts, styles or quoted blocks; line breaks kept; links as their text. */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/gi, "")
      // Gmail's and Outlook's quoted history, and plain blockquotes.
      .replace(/<div[^>]*class="[^"]*gmail_quote[^"]*"[\s\S]*$/i, "")
      .replace(/<div[^>]*id="?(?:appendonsend|divRplyFwdMsg)"?[\s\S]*$/i, "")
      .replace(/<blockquote\b[\s\S]*?<\/blockquote\s*>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|tr|h[1-6]|table|ul|ol)\s*>/gi, "\n")
      .replace(/<li\b[^>]*>/gi, "• ")
      .replace(/<[^>]+>/g, "")
      .replace(/[ \t\f\v\u00a0]+/g, " "),
  )
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Cuts the history under "On … wrote:" (and Outlook's "-----Original Message-----"), and "> " lines. */
export function dropQuoted(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const joined = `${line} ${lines[index + 1] ?? ""}`;
    if (/^\s*-{2,}\s*Original Message\s*-{2,}/i.test(line) || /^\s*_{10,}\s*$/.test(line)) break;
    if (/^\s*On\b.{4,200}\bwrote:\s*$/i.test(line) || (/^\s*On\b/i.test(line) && /\bwrote:\s*$/i.test(joined) && !/wrote:\s*$/i.test(line))) break;
    if (/^\s*>/.test(line)) continue;
    out.push(line);
  }
  return out.join("\n");
}

/** A header value: plain ASCII as is, anything else as an RFC 2047 encoded word. */
export function encodeHeader(value: string): string {
  const clean = oneHeaderLine(value);
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

/** A header value on one line: CR and LF (and any other control character) become spaces. */
export const oneHeaderLine = (value: string) => value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

/** An address list split on its commas, never inside quotes ("Doe, Jane" <jane@example.com>) or angle brackets. */
export function splitAddresses(value: string): string[] {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  let angle = false;
  for (let index = 0; index < value.length; index++) {
    const char = value[index]!;
    if (char === "\\" && quoted && index + 1 < value.length) {
      current += char + value[++index];
      continue;
    }
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === "<") angle = true;
    else if (!quoted && char === ">") angle = false;
    if (char === "," && !quoted && !angle) {
      out.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  out.push(current);
  return out.map((entry) => entry.trim()).filter(Boolean);
}

/** The address list for To: names with non-ASCII text encoded, addresses kept, all on one line. */
export function encodeAddresses(value: string): string {
  return splitAddresses(oneHeaderLine(value))
    .map((entry) => {
      const match = /^(.*?)\s*<([^<>\s]+@[^<>\s]+)>$/.exec(entry);
      if (!match) return entry;
      const name = match[1]!.replace(/^"|"$/g, "").replace(/\\(.)/g, "$1").trim();
      return name ? `${/^[\x20-\x7e]*$/.test(name) ? `"${name.replace(/["\\]/g, "")}"` : encodeHeader(name)} <${match[2]}>` : `<${match[2]}>`;
    })
    .join(", ");
}

/**
 * An RFC 2822 message (https://datatracker.ietf.org/doc/html/rfc2822) for drafts.create: CRLF line
 * ends, UTF-8 plain text sent as base64 in 76-character lines, threading headers for replies.
 */
export function buildMessage(input: { to?: string; subject: string; body: string; inReplyTo?: string; references?: string }): string {
  const headers = [
    ...(input.to ? [`To: ${encodeAddresses(input.to)}`] : []),
    `Subject: ${encodeHeader(input.subject)}`,
    ...(input.inReplyTo ? [`In-Reply-To: ${oneHeaderLine(input.inReplyTo)}`] : []),
    ...(input.references ? [`References: ${oneHeaderLine(input.references)}`] : []),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
  ];
  const body = Buffer.from(input.body.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64").replace(/.{1,76}/g, "$&\r\n");
  return `${headers.join("\r\n")}\r\n\r\n${body}`;
}

/** base64url without padding, as `message.raw` wants. */
export function base64Url(text: string): string {
  return Buffer.from(text, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export const gmailConnector = createGmailConnector();
