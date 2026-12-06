import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { EventStream } from "../sse.ts";
import type { Connectors } from "./gateway.ts";

/**
 * /api/connectors…: the Mac's Settings › Connections, and the Connections section of
 * the page's Settings tab in a browser.
 * No route ever returns a token. Every change goes out as a `connectors`
 * event on /api/events ({ changed: id | "master" }); pages refetch the list.
 */

const patchBody = z
  .object({
    enabled: z.boolean().optional(),
    config: z.record(z.string(), z.string().max(2000)).optional(),
  })
  .strict();
/** Values are never echoed back in an error. */
const secretsBody = z.record(z.string().min(1).max(64), z.string().max(8192).nullable());
const callsQuery = z.object({ limit: z.coerce.number().int().min(1).max(500).optional() });

const zodError = (error: z.ZodError) =>
  error.issues.map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message)).join("; ");

/**
 * The Mac app: it says so, and sends no Origin (a browser page always does). This refuses
 * pages; another local or network client that leaves out Origin can still pass, the same
 * trust model as the rest of the hub. Gates tokens, and config on connectors that hold one.
 */
export function fromNativeClient(request: Pick<FastifyRequest, "headers">): boolean {
  const client = request.headers["x-nef-client"];
  const native = typeof client === "string" && client.trim().toLowerCase() === "macos";
  return native && request.headers.origin === undefined;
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
    const result = connectors.patch(id, parsed.data, { native: fromNativeClient(request) });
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

  app.put("/api/connectors/:id/secrets", async (request, reply) => {
    if (!fromNativeClient(request)) {
      return reply.code(403).send({ error: "Tokens are added in the Mac app.", reason: "native-only" });
    }
    const id = idOf(request);
    if (!connectors.has(id)) return notFound(reply);
    const parsed = secretsBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "Send each token as a string, or null to clear it.", reason: "invalid" });
    const result = connectors.setSecrets(id, parsed.data);
    if (!result.ok) return reply.code(400).send({ error: result.error, reason: "invalid" });
    return { secrets: result.secrets };
  });
}
