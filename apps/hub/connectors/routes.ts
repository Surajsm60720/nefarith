import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { EventStream } from "../sse.ts";
import type { Connectors } from "./gateway.ts";
import type { ConnectorsView, ConnectorView } from "./types.ts";
import { isLocalRequest } from "../devices.ts";

/**
 * /api/connectors…: the Mac's Settings › Connections, and the Connections section of
 * the page's Settings tab in a browser.
 * No route ever returns a token. Every change goes out as a `connectors`
 * event on /api/events ({ changed: id | "master" }, plus `refresh: account` when
 * an account's access token stopped working); pages refetch the list.
 * Connectors from a manifest file are checked and added only by the Mac app
 * (`/api/connectors/manifests…`); any client may remove one (`DELETE /api/connectors/:id`).
 */

const patchBody = z
  .object({
    enabled: z.boolean().optional(),
    allowChanges: z.boolean().optional(),
    askFirst: z.boolean().optional(),
    config: z.record(z.string(), z.string().max(2000)).optional(),
  })
  .strict();
/** Values are never echoed back in an error. */
const secretsBody = z.record(z.string().min(1).max(64), z.string().max(8192).nullable());
/** Account ids as the provider gives them (a user id), `default`, or `new` for a fresh sign-in. */
const accountParam = z.string().min(1).max(200).regex(/^[^\u0000-\u001f/]+$/);
const callsQuery = z.object({ limit: z.coerce.number().int().min(1).max(500).optional() });
/** A folder the owner picked in the Mac app (NSOpenPanel), for Files: read in it, or also write. */
const folderBody = z.object({ path: z.string().min(1).max(1024), mode: z.enum(["read", "write"]) }).strict();
/** A manifest file's text, as the Mac app read it (manifest.ts checks size and shape). */
const manifestBody = z.object({ manifest: z.string().min(1).max(256 * 1024) }).strict();

/** `?install=`: which install of a connector from a file the Mac app means. */
const installQuery = (request: FastifyRequest): string | null => {
  const value = (request.query as { install?: unknown } | undefined)?.install;
  return typeof value === "string" && value ? value : null;
};

const zodError = (error: z.ZodError) =>
  error.issues.map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message)).join("; ");

/**
 * The Mac app: it says so, sends no Origin and no Sec-Fetch-* headers (a browser adds Origin to every
 * POST and Sec-Fetch-* to every request, GETs included, and a page can't take them off), and calls from
 * this machine (devices.ts `isLocalRequest`: loopback, not through a proxy). This refuses pages and every
 * other machine, linked phones included; another local process that leaves them out can still pass:
 * local processes are trusted as the Mac app (the lock is a privacy screen against people nearby, not
 * against software on this Mac). Gates the lock's Mac-only steps, tokens, sign-outs, Mac replies, and
 * config / allow-changes on connectors that hold a token.
 */
export function fromNativeClient(request: Pick<FastifyRequest, "headers"> & { socket?: { remoteAddress?: string } | null }): boolean {
  const client = request.headers["x-nef-client"];
  const native = typeof client === "string" && client.trim().toLowerCase() === "macos";
  const browser = request.headers.origin !== undefined || request.headers["sec-fetch-mode"] !== undefined || request.headers["sec-fetch-site"] !== undefined;
  return native && !browser && isLocalRequest(request);
}

/**
 * The owner's paired phone (or another linked device), by its token, from another machine. It may
 * turn changes on and change config other than sign-in setup and a token connector's address; tokens
 * and sign-ins stay with the Mac app. A page on this machine is neither (loopback stays as it was).
 */
function fromLinkedDevice(request: FastifyRequest): boolean {
  return request.device != null && !isLocalRequest(request);
}

type Folders = NonNullable<ConnectorView["folders"]>;

/** Folders as a locked device sees them: that there are some and their mode, not their names or paths. */
export function lockedFolders(folders: Folders): Folders {
  return folders.map((folder) => ({ ...folder, name: "Folder", path: "" }));
}

/**
 * Connectors as a locked device sees them (the lock is on and it isn't unlocked): which ones there are, on
 * or off, and their status, so Settings still draws; no account names, emails or handles, no config values
 * (addresses, folders), no folder names or paths, no errors (they can quote an account). `locked: true` on
 * the list. Changing anything is 423 anyway (voice-lock-routes.ts `isOwnerWrite`).
 */
export function lockedConnectors(list: ConnectorsView): ConnectorsView & { locked: true } {
  const connector = (view: ConnectorView): ConnectorView => ({
    ...view,
    accounts: view.accounts.map((account) => ({ ...account, name: "Account", handle: null, email: null, avatarUrl: null })),
    config: view.config.map((field) => ({ ...field, value: "" })),
    lastError: null,
    ...(view.folders ? { folders: lockedFolders(view.folders) } : {}),
    ...(view.sync ? { sync: { ...view.sync, folderName: null, folder: null, problem: null, lastRejection: null, receipts: [] } } : {}),
  });
  return { ...list, connectors: list.connectors.map(connector), locked: true };
}

export function registerConnectorRoutes(
  app: FastifyInstance,
  deps: {
    connectors: Connectors;
    events: EventStream;
    hubId?: () => string;
    /** May this request see the owner's private things (lock.ts); without it, always. */
    privateOk?: (request: FastifyRequest) => boolean;
    /** The passcode was typed in this session lately, or the lock is off (voice-lock-routes.ts); without it, always. */
    freshPasscodeOk?: (request: FastifyRequest) => boolean;
  },
) {
  const { connectors, events } = deps;
  const privateOk = deps.privateOk ?? (() => true);
  const freshPasscodeOk = deps.freshPasscodeOk ?? (() => true);
  /** More access (turning on, changes on, Ask me first off, config, a token, a file, a folder) needs the passcode fresh while the lock is on. */
  const passcodeNeeded = (reply: FastifyReply) =>
    reply.code(423).send({ error: "locked", reason: "passcode-needed", message: "Enter your passcode first." });
  const unsubscribe = connectors.subscribe((change) => events.broadcast("connectors", change));
  app.addHook("onClose", async () => unsubscribe());

  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "There's no connector by that name.", reason: "not-found" });
  const idOf = (request: FastifyRequest) => (request.params as { id: string }).id;

  app.get("/api/connectors", async (request) => {
    // LifeOS's folder is looked at again first (off the event loop, briefly), so its snapshot line is current.
    await connectors.refreshSync();
    const list = privateOk(request) ? connectors.list() : lockedConnectors(connectors.list());
    let hub: string | undefined;
    try {
      hub = deps.hubId?.();
    } catch {
      hub = undefined;
    }
    return hub ? { ...list, hub } : list;
  });

  app.get("/api/connectors/calls", async (request, reply) => {
    const parsed = callsQuery.safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error), reason: "invalid" });
    return { calls: connectors.calls(parsed.data.limit ?? 50) };
  });

  app.patch("/api/connectors/:id", async (request, reply) => {
    const id = idOf(request);
    if (!connectors.has(id)) return notFound(reply);
    const parsed = patchBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error), reason: "invalid" });
    const { enabled, allowChanges, askFirst, config } = parsed.data;
    const widens = enabled === true || allowChanges === true || askFirst === false || Boolean(config && Object.keys(config).length);
    if (widens && !freshPasscodeOk(request)) return passcodeNeeded(reply);
    const result = connectors.patch(id, parsed.data, { native: fromNativeClient(request), device: fromLinkedDevice(request) });
    if (!result.ok) {
      if (result.reason === "native-only") return reply.code(403).send({ error: result.error, reason: "native-only" });
      return reply.code(400).send({ error: result.error, reason: "invalid" });
    }
    // A new folder (LifeOS): answer with what's in it, not what the old one held.
    if (parsed.data.config && Object.keys(parsed.data.config).length) {
      await connectors.refreshSync();
      return connectors.view(id) ?? result.connector;
    }
    return result.connector;
  });

  app.post("/api/connectors/:id/check", async (request, reply) => {
    const result = await connectors.check(idOf(request));
    if (!result) return notFound(reply);
    return result;
  });

  const nativeOnly = (reply: FastifyReply) => reply.code(403).send({ error: "Tokens are added in the Mac app.", reason: "native-only" });

  /** Tokens for one account. `new` (or an account not seen before) is a sign-in: the hub asks the service whose it is. */
  async function putSecrets(request: FastifyRequest, reply: FastifyReply, account: string, legacy = false) {
    const id = idOf(request);
    // The Mac app puts its kept tokens back after the hub starts (it holds them in the Keychain). With the
    // lock on that must still work, or every connector goes dark until an unlock: tokens for a connector
    // that's already on, for an account it already had (or its one implicit account), are a restore, not
    // a new sign-in. Anything else needs the passcode fresh.
    const view = connectors.view(id);
    const restore = fromNativeClient(request) && !!view?.enabled && (account === "default" ? view.accounts.length === 0 : view.accounts.some((known) => known.account === account));
    if (!restore && !privateOk(request)) return reply.code(423).send({ error: "locked" });
    if (!fromNativeClient(request)) return nativeOnly(reply);
    if (!view) return notFound(reply);
    if (!restore && !freshPasscodeOk(request)) return passcodeNeeded(reply);
    // A file's tokens name the install they were kept for: one for an earlier copy under this id isn't taken.
    const install = connectors.installOf(id);
    if (install !== null && installQuery(request) !== install) {
      return reply.code(409).send({ error: "That token was kept for an earlier copy of this connector, so it wasn't used.", reason: "stale-install" });
    }
    const who = accountParam.safeParse(account);
    if (!who.success) return reply.code(400).send({ error: "That isn't an account.", reason: "invalid" });
    const parsed = secretsBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "Send each token as a string, or null to clear it.", reason: "invalid" });
    const result = await connectors.setAccountSecrets(id, who.data, parsed.data);
    if (!result.ok) return reply.code(result.reason === "identify" ? 502 : result.reason === "not-found" ? 404 : 400).send({ error: result.error, reason: result.reason });
    // The old route answers as it always did.
    if (legacy) return { secrets: result.secrets };
    return { account: result.account, secrets: result.secrets, accounts: result.accounts };
  }

  /**
   * Connectors from manifest files. Checking and adding are the Mac app's (it picks the file); a page
   * or a phone can see them, turn them on or off and remove them, never add one.
   */
  const addNativeOnly = (reply: FastifyReply) => reply.code(403).send({ error: "Connectors from a file are added in the Mac app.", reason: "native-only" });

  app.post("/api/connectors/manifests/check", async (request, reply) => {
    if (!fromNativeClient(request)) return addNativeOnly(reply);
    const parsed = manifestBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "Send the file's text as manifest.", errors: ["Send the file's text as manifest."], reason: "invalid" });
    const result = connectors.previewManifest(parsed.data.manifest);
    if (!result.ok) return reply.code(400).send({ error: result.errors[0], errors: result.errors, reason: "invalid" });
    return { preview: result.preview };
  });

  app.post("/api/connectors/manifests", async (request, reply) => {
    if (!fromNativeClient(request)) return addNativeOnly(reply);
    if (!freshPasscodeOk(request)) return passcodeNeeded(reply);
    const parsed = manifestBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "Send the file's text as manifest.", errors: ["Send the file's text as manifest."], reason: "invalid" });
    const result = connectors.installManifest(parsed.data.manifest);
    if (!result.ok) return reply.code(result.reason === "taken" ? 409 : 400).send({ error: result.errors[0], errors: result.errors, reason: result.reason });
    return result.connector;
  });

  /** Removes a connector added from a file. Built-ins can only be turned off. */
  app.delete("/api/connectors/:id", async (request, reply) => {
    const result = connectors.removeConnector(idOf(request));
    if (!result.ok) return reply.code(result.reason === "not-found" ? 404 : 400).send({ error: result.error, reason: result.reason });
    return { removed: idOf(request) };
  });

  /**
   * Files' folders. Only the Mac app adds one (it owns the folder picker): `/api/mac/…` is local-only for
   * phones (device-routes.ts), and `fromNativeClient` keeps pages out. Anyone may see and remove them.
   */
  app.get("/api/connectors/files/folders", async (request, reply) => {
    const folders = connectors.folders();
    if (!folders) return notFound(reply);
    return privateOk(request) ? { folders } : { folders: lockedFolders(folders), locked: true };
  });

  app.post("/api/mac/files/folders", async (request, reply) => {
    if (!fromNativeClient(request)) return reply.code(403).send({ error: "Folders are added in the Mac app.", reason: "native-only" });
    if (!freshPasscodeOk(request)) return passcodeNeeded(reply);
    const parsed = folderBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "Send the folder's path and read or write.", reason: "invalid" });
    const result = connectors.addFolder(parsed.data.path, parsed.data.mode);
    if (!result.ok) return reply.code(400).send({ error: result.error, reason: "invalid" });
    return { folders: result.folders };
  });

  app.delete("/api/connectors/files/folders/:folder", async (request, reply) => {
    const result = connectors.removeFolder((request.params as { folder: string }).folder);
    if (!result.ok) return reply.code(404).send({ error: result.error, reason: result.reason });
    return { folders: result.folders };
  });

  /** The old route: account `default`. */
  app.put("/api/connectors/:id/secrets", async (request, reply) => putSecrets(request, reply, "default", true));

  app.put("/api/connectors/:id/accounts/:account/secrets", async (request, reply) =>
    putSecrets(request, reply, (request.params as { account: string }).account),
  );

  /** Sign out: the account's tokens and who it was go. */
  app.delete("/api/connectors/:id/accounts/:account", async (request, reply) => {
    if (!fromNativeClient(request)) return reply.code(403).send({ error: "Signing out happens in the Mac app.", reason: "native-only" });
    const id = idOf(request);
    if (!connectors.has(id)) return notFound(reply);
    const result = connectors.signOut(id, (request.params as { account: string }).account);
    if (!result.ok) return reply.code(404).send({ error: result.error, reason: "not-found" });
    return { accounts: result.accounts };
  });
}
