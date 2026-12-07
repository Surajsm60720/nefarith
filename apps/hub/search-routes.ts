import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db, ThreadSearchHit } from "./db.ts";

const searchQuery = z.object({
  // A longer search is cut, not refused: only the first 200 characters count.
  q: z.string().transform((value) => value.replace(/\s+/g, " ").trim().slice(0, 200)),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/** Room either side of the match in a snippet. */
const AROUND = 60;

/** The words around the first match, on one line, with "…" where it was cut. */
export function snippet(content: string, query: string): string {
  const text = content.replace(/\s+/g, " ").trim();
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return text.length > AROUND * 2 ? `${text.slice(0, AROUND * 2).trimEnd()}…` : text;
  const start = Math.max(0, at - AROUND);
  const end = Math.min(text.length, at + query.length + AROUND);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

function resultView(hit: ThreadSearchHit, query: string) {
  return {
    thread: {
      id: hit.id,
      title: hit.title,
      active_agent_id: hit.active_agent_id,
      updated_at: hit.updated_at,
      last_active_at: hit.last_active_at,
    },
    titleMatch: Boolean(hit.title_match),
    hits: hit.hits,
    message: hit.message_id
      ? {
          id: hit.message_id,
          role: hit.message_role,
          agentId: hit.message_agent_id,
          createdAt: hit.message_at,
          snippet: snippet(hit.message_content ?? "", query),
        }
      : null,
  };
}

/**
 * Searching chats (the iPhone's Chats search): titles and message text, title matches first.
 * Each result carries its newest matching message, so the app can open the chat at it.
 */
export function registerSearchRoutes(app: FastifyInstance, deps: { db: Db }) {
  app.get("/api/search", async (request, reply) => {
    const parsed = searchQuery.safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "Send q: the words to look for.", reason: "invalid" });
    const { q } = parsed.data;
    if (!q) return { query: "", results: [] };
    const hits = deps.db.searchThreads(q, parsed.data.limit ?? 50);
    return { query: q, results: hits.map((hit) => resultView(hit, q)) };
  });
}
