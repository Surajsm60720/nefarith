import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { EventStream } from "../sse.ts";
import type { Connectors } from "./gateway.ts";
import { isLocalRequest } from "../devices.ts";
import { registerMcpRoutes } from "./mcp/routes.ts";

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
/** The Mac app's answer to a held change. */
const heldBody = z.object({ confirm: z.boolean(), at: z.string().min(1).max(64) }).strict();
const HELD_NOTE = "This waits until you confirm it in Settings on the Mac.";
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
 * other machine, linked phones included; another local process that leaves them out can still pass.
 * Gates tokens, sign-outs, Mac replies, and config / allow-changes on connectors that hold a token.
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

export function registerConnectorRoutes(app: FastifyInstance, deps: { connectors: Connectors; events: EventStream; hubId?: () => string }) {
  const { connectors, events } = deps;
  const unsubscribe = connectors.subscribe((change) => events.broadcast("connectors", change));
  app.addHook("onClose", async () => unsubscribe());
  // MCP servers as connectors (mcp/routes.ts).
  registerMcpRoutes(app, { connectors, native: fromNativeClient, device: fromLinkedDevice });

  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "There's no connector by that name.", reason: "not-found" });
  const idOf = (request: FastifyRequest) => (request.params as { id: string }).id;

  app.get("/api/connectors", async () => {
    // LifeOS's folder is looked at again first (off the event loop, briefly), so its snapshot line is current.
    await connectors.refreshSync();
    const list = connectors.list();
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
    const device = fromLinkedDevice(request);
    const result = connectors.patch(id, parsed.data, { native: fromNativeClient(request), device, deviceId: device ? request.device!.id : null });
    if (!result.ok) {
      if (result.reason === "native-only") return reply.code(403).send({ error: result.error, reason: "native-only" });
      if (result.reason === "unlinked") return reply.code(401).send({ error: result.error, reason: "unlinked" });
      return reply.code(400).send({ error: result.error, reason: "invalid" });
    }
    // A new folder (LifeOS): answer with what's in it, not what the old one held.
    if (parsed.data.config && Object.keys(parsed.data.config).length && !result.held) {
      await connectors.refreshSync();
      return connectors.view(id) ?? result.connector;
    }
    // From a phone: what it switched on or changed waits for Confirm in the Mac app (`held` in the view).
    return result.held ? { ...result.connector, note: HELD_NOTE } : result.connector;
  });

  /** The Mac app's Confirm or Discard for a change a linked device left waiting; `at` is the change it showed. */
  app.post("/api/connectors/:id/held", async (request, reply) => {
    if (!fromNativeClient(request)) return reply.code(403).send({ error: "A phone's change is confirmed in Settings on the Mac.", reason: "native-only" });
    const parsed = heldBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "Send confirm (true or false) and the change's at.", reason: "invalid" });
    const result = connectors.decideHeld(idOf(request), parsed.data.confirm, parsed.data.at);
    if (!result.ok) return reply.code(result.reason === "not-found" ? 404 : result.reason === "changed" ? 409 : 400).send({ error: result.error, reason: result.reason });
    return result.connector;
  });

  app.post("/api/connectors/:id/check", async (request, reply) => {
    // Checking an MCP server that runs a command on the Mac starts that command: never from the phone.
    if (fromLinkedDevice(request) && !fromNativeClient(request) && connectors.mcpTransport(idOf(request)) && !connectors.mcpPhoneMay(idOf(request))) {
      return reply.code(403).send({ error: "This server was added in the Mac app, so it's checked there.", reason: "native-only" });
    }
    const result = await connectors.check(idOf(request));
    if (!result) return notFound(reply);
    return result;
  });

  const nativeOnly = (reply: FastifyReply) => reply.code(403).send({ error: "Tokens are added in the Mac app.", reason: "native-only" });

  /** Tokens for one account. `new` (or an account not seen before) is a sign-in: the hub asks the service whose it is. */
  async function putSecrets(request: FastifyRequest, reply: FastifyReply, account: string, legacy = false) {
    if (!fromNativeClient(request)) return nativeOnly(reply);
    const id = idOf(request);
    if (!connectors.has(id)) return notFound(reply);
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
   * Connectors from manifest files. Checking and adding are the Mac app's (it picks the file) and the
   * owner's paired phone's (a manifest only declares web requests: nothing in it runs on the Mac, and its
   * tokens still come only from the Mac app). A page can see them, turn them on or off and remove them,
   * never add one.
   */
  const addNativeOnly = (reply: FastifyReply) => reply.code(403).send({ error: "Connectors from a file are added in the Mac app.", reason: "native-only" });

  const mayAddManifest = (request: FastifyRequest) => fromNativeClient(request) || fromLinkedDevice(request);
  app.post("/api/connectors/manifests/check", async (request, reply) => {
    if (!mayAddManifest(request)) return addNativeOnly(reply);
    const parsed = manifestBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "Send the file's text as manifest.", errors: ["Send the file's text as manifest."], reason: "invalid" });
    const result = connectors.previewManifest(parsed.data.manifest);
    if (!result.ok) return reply.code(400).send({ error: result.errors[0], errors: result.errors, reason: "invalid" });
    return { preview: result.preview };
  });

  app.post("/api/connectors/manifests", async (request, reply) => {
    if (!mayAddManifest(request)) return addNativeOnly(reply);
    const parsed = manifestBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "Send the file's text as manifest.", errors: ["Send the file's text as manifest."], reason: "invalid" });
    // From the phone: recorded, so unlinking it switches the connector off (gateway.ts `deviceRemoved`).
    const result = connectors.installManifest(parsed.data.manifest, { device: fromLinkedDevice(request) ? request.device!.id : null });
    if (!result.ok) return reply.code(result.reason === "taken" ? 409 : result.reason === "unlinked" ? 401 : 400).send({ error: result.errors[0], errors: result.errors, reason: result.reason });
    return result.connector;
  });

  /**
   * Removes a connector added from a file. Built-ins can only be turned off. A phone removes only what it
   * added itself: what the Mac app added is removed there (a lost phone can't delete it for good).
   */
  app.delete("/api/connectors/:id", async (request, reply) => {
    const added = connectors.view(idOf(request));
    if (added && added.kind !== "builtin" && fromLinkedDevice(request) && !fromNativeClient(request) && added.addedByDevice !== request.device!.id) {
      const where = added.addedByDevice ? "from another device" : "in the Mac app";
      return reply.code(403).send({ error: `${added.name} was added ${where}, so it's removed in the Mac app. You can turn it off here.`, reason: "native-only" });
    }
    const result = connectors.removeConnector(idOf(request));
    if (!result.ok) return reply.code(result.reason === "not-found" ? 404 : 400).send({ error: result.error, reason: result.reason });
    return { removed: idOf(request) };
  });

  /**
   * Files' folders. Only the Mac app adds one (it owns the folder picker): `/api/mac/…` is local-only for
   * phones (device-routes.ts), and `fromNativeClient` keeps pages out. Anyone may see them; this machine removes them.
   */
  app.get("/api/connectors/files/folders", async (_request, reply) => {
    const folders = connectors.folders();
    if (!folders) return notFound(reply);
    return { folders };
  });

  app.post("/api/mac/files/folders", async (request, reply) => {
    if (!fromNativeClient(request)) return reply.code(403).send({ error: "Folders are added in the Mac app.", reason: "native-only" });
    const parsed = folderBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "Send the folder's path and read or write.", reason: "invalid" });
    const result = connectors.addFolder(parsed.data.path, parsed.data.mode);
    if (!result.ok) return reply.code(400).send({ error: result.error, reason: "invalid" });
    return { folders: result.folders };
  });

  app.delete("/api/connectors/files/folders/:folder", async (request, reply) => {
    // Folders are the Mac app's (it adds them): a phone can't take one away.
    if (fromLinkedDevice(request) && !fromNativeClient(request)) {
      return reply.code(403).send({ error: "Folders are added and removed in the Mac app, in Settings › Connections › Files.", reason: "native-only" });
    }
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
