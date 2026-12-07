import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { EventStream } from "../sse.ts";
import type { Connectors } from "./gateway.ts";
import { isLocalRequest } from "../devices.ts";

/**
 * /api/connectors…: the Mac's Settings › Connections, and the Connections section of
 * the page's Settings tab in a browser.
 * No route ever returns a token. Every change goes out as a `connectors`
 * event on /api/events ({ changed: id | "master" }, plus `refresh: account` when
 * an account's access token stopped working); pages refetch the list.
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

const zodError = (error: z.ZodError) =>
  error.issues.map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message)).join("; ");

/**
 * The Mac app: it says so, sends no Origin (a browser page always does), and calls from this
 * machine (devices.ts `isLocalRequest`: loopback, not through a proxy). This refuses pages and
 * every other machine, linked phones included; another local client that leaves out Origin can
 * still pass. Gates tokens, sign-outs, Mac replies, and config / allow-changes on connectors that hold a token.
 */
export function fromNativeClient(request: Pick<FastifyRequest, "headers"> & { socket?: { remoteAddress?: string } | null }): boolean {
  const client = request.headers["x-nef-client"];
  const native = typeof client === "string" && client.trim().toLowerCase() === "macos";
  return native && request.headers.origin === undefined && isLocalRequest(request);
}

/**
 * The owner's paired phone (or another linked device), by its token, from another machine. It may
 * turn changes on and change config other than sign-in setup and a token connector's address; tokens
 * and sign-ins stay with the Mac app. A page on this machine is neither (loopback stays as it was).
 */
function fromLinkedDevice(request: FastifyRequest): boolean {
  return request.device != null && !isLocalRequest(request);
}

export function registerConnectorRoutes(app: FastifyInstance, deps: { connectors: Connectors; events: EventStream }) {
  const { connectors, events } = deps;
  const unsubscribe = connectors.subscribe((change) => events.broadcast("connectors", change));
  app.addHook("onClose", async () => unsubscribe());

  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "There's no connector by that name.", reason: "not-found" });
  const idOf = (request: FastifyRequest) => (request.params as { id: string }).id;

  app.get("/api/connectors", async () => connectors.list());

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
    const result = connectors.patch(id, parsed.data, { native: fromNativeClient(request), device: fromLinkedDevice(request) });
    if (!result.ok) {
      if (result.reason === "native-only") return reply.code(403).send({ error: result.error, reason: "native-only" });
      return reply.code(400).send({ error: result.error, reason: "invalid" });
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
    if (!fromNativeClient(request)) return nativeOnly(reply);
    const id = idOf(request);
    if (!connectors.has(id)) return notFound(reply);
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
