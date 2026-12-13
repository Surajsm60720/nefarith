import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Connectors } from "../gateway.ts";
import { MCP_ASK_MODES, serverInput } from "./config.ts";

/**
 * /api/connectors/mcp…: MCP servers in Settings › Connections (docs/apps/mcp.md).
 *
 * - Adding and editing a server (what runs, or where it goes) are the Mac app's (`native`): a page that could
 *   change the command could run anything as the owner.
 * - The owner's paired phone (`device`, by its token, from another machine) may add and edit servers at an
 *   https address on another machine, and turn their tools on. Never a stdio server: it can't add one, turn
 *   one into one, edit, Test or Refresh one (that runs its command), switch one on or turn its tools on.
 * - Test and Refresh run a server the owner already saved, so any other client may ask for them.
 * - Any client may turn a tool off and set "always ask"; turning a tool on is the Mac app's (and the
 *   phone's, for a server at an address); "never ask" is the Mac app's.
 * - Removing goes through DELETE /api/connectors/:id, open to any client, like a connector from a file.
 * Secret values (env tokens, auth headers) go through PUT /api/connectors/:id/secrets?install=…, from the Mac app.
 */

const toolBody = z
  .object({
    tool: z.string().min(1).max(200),
    enabled: z.boolean().optional(),
    ask: z.enum(MCP_ASK_MODES).optional(),
  })
  .strict();

/**
 * Why the phone may not save this server, or null: it must be at an https address on another machine.
 * Plain http, this Mac's own addresses and anything that runs a command stay with the Mac app.
 */
export function phoneServerProblem(input: { transport: string; url?: string }): string | null {
  if (input.transport !== "http") return "Servers that run a command on the Mac are added in the Mac app.";
  let url: URL;
  try {
    url = new URL((input.url ?? "").trim());
  } catch {
    return null; // checkServerInput says what's wrong with it
  }
  if (url.protocol !== "https:") return "From the phone, a server's address must start with https://.";
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "0.0.0.0" || /^127\./.test(host) || host.startsWith("::ffff:127.")) {
    return "A server on the Mac itself is added in the Mac app.";
  }
  return null;
}

export function registerMcpRoutes(
  app: FastifyInstance,
  deps: { connectors: Connectors; native: (request: FastifyRequest) => boolean; device?: (request: FastifyRequest) => boolean },
) {
  const { connectors } = deps;
  app.addHook("onClose", async () => connectors.shutdown());

  const nativeOnly = (reply: FastifyReply) => reply.code(403).send({ error: "MCP servers are added and changed in the Mac app.", reason: "native-only" });
  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "There's no MCP server by that name.", reason: "not-found" });
  const idOf = (request: FastifyRequest) => (request.params as { id: string }).id;
  const invalid = (reply: FastifyReply, error: string) => reply.code(400).send({ error, reason: "invalid" });
  const shapeError = "Send name, transport (stdio or http), and command and args, or url.";

  app.get("/api/connectors/mcp", async () => ({ servers: connectors.list().connectors.filter((connector) => connector.kind === "mcp") }));

  const phone = (request: FastifyRequest) => !deps.native(request) && (deps.device?.(request) ?? false);
  const phoneRefused = (reply: FastifyReply, error: string) => reply.code(403).send({ error, reason: "native-only" });
  const stdioFromPhone = (request: FastifyRequest) => phone(request) && connectors.mcpTransport(idOf(request)) === "stdio";

  app.post("/api/connectors/mcp", async (request, reply) => {
    if (!deps.native(request) && !phone(request)) return nativeOnly(reply);
    const parsed = serverInput.safeParse(request.body ?? {});
    if (!parsed.success) return invalid(reply, shapeError);
    if (phone(request)) {
      const why = phoneServerProblem(parsed.data);
      if (why) return phoneRefused(reply, why);
    }
    const result = connectors.addMcpServer(parsed.data);
    if (!result.ok) return invalid(reply, result.error);
    return result.connector;
  });

  app.put("/api/connectors/mcp/:id", async (request, reply) => {
    if (!deps.native(request) && !phone(request)) return nativeOnly(reply);
    const parsed = serverInput.safeParse(request.body ?? {});
    if (!parsed.success) return invalid(reply, shapeError);
    if (phone(request)) {
      const transport = connectors.mcpTransport(idOf(request));
      if (!transport) return notFound(reply);
      if (transport === "stdio") return phoneRefused(reply, "This server runs a command on the Mac, so it's changed in the Mac app.");
      const why = phoneServerProblem(parsed.data);
      if (why) return phoneRefused(reply, why);
    }
    const result = await connectors.editMcpServer(idOf(request), parsed.data);
    if (!result.ok) return result.reason === "not-found" ? notFound(reply) : invalid(reply, result.error);
    return result.connector;
  });

  /** Runs (or reaches) the server and lists its tools; the connector's view comes back with them. */
  const test = async (request: FastifyRequest, reply: FastifyReply) => {
    const id = idOf(request);
    // Testing a stdio server runs its command: not from the phone.
    if (stdioFromPhone(request)) return phoneRefused(reply, "This server runs a command on the Mac, so it's tested in the Mac app.");
    const result = await connectors.testMcpServer(id);
    if (!result) return notFound(reply);
    if (!result.ok) return reply.code(502).send({ error: result.error, reason: "unreachable", connector: connectors.view(id) });
    return { ...result, connector: connectors.view(id) };
  };
  app.post("/api/connectors/mcp/:id/test", test);
  app.post("/api/connectors/mcp/:id/refresh", test);

  app.patch("/api/connectors/mcp/:id/tools", async (request, reply) => {
    const parsed = toolBody.safeParse(request.body ?? {});
    if (!parsed.success) return invalid(reply, "Send the tool's name, and enabled or ask (auto, always or never).");
    const { tool, ...body } = parsed.data;
    const result = connectors.setMcpTool(idOf(request), tool, body, { native: deps.native(request), device: phone(request) });
    if (!result.ok) {
      if (result.reason === "native-only") return reply.code(403).send({ error: result.error, reason: "native-only" });
      if (result.reason === "not-found") return reply.code(404).send({ error: result.error, reason: "not-found" });
      return invalid(reply, result.error);
    }
    return result.connector;
  });
}
