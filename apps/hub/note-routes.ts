import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { isAgentId } from "./agents.ts";
import type { Db } from "./db.ts";
import { cleanNoteText, NOTE_MAX, type Note } from "./note-store.ts";
import type { EventStream } from "./sse.ts";

const noteText = z
  .string()
  .transform(cleanNoteText)
  .pipe(z.string().min(1, "A note can't be empty").max(NOTE_MAX, `A note can be at most ${NOTE_MAX} characters`));
const noteBody = z.object({
  text: noteText,
  threadId: z.string().trim().min(1).max(64).optional(),
  agentId: z.string().trim().refine(isAgentId, "agentId must be a known companion").optional(),
});
const notePatch = z.object({ text: noteText });
const noteQuery = z.object({
  // A longer search is cut, not refused: only the first 200 characters count.
  q: z.string().transform((value) => value.slice(0, 200)).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

const zodError = (error: z.ZodError) => error.issues.map((issue) => issue.message).join("; ");

/** What the page gets: the row, in the page's own names. */
export function noteView(note: Note) {
  return {
    id: note.id,
    text: note.text,
    agentId: note.agent_id,
    threadId: note.thread_id,
    createdAt: note.created_at,
    updatedAt: note.updated_at,
  };
}

/**
 * The Notes tab: list and search, add, edit, delete. Every change, from here
 * or a companion's note tool, goes out as a `notes` event on /api/events so
 * open pages refresh.
 */
export function registerNoteRoutes(app: FastifyInstance, deps: { db: Db; events: EventStream; now: () => Date }) {
  const { db, events, now } = deps;
  const unsubscribe = db.notes.subscribe((change) => events.broadcast("notes", change));
  app.addHook("onClose", async () => unsubscribe());

  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "That note is gone. It may have been deleted elsewhere.", reason: "not-found" });
  const noteId = (request: { params: unknown }) => {
    const raw = (request.params as { id: string }).id;
    return /^\d+$/.test(raw) ? Number(raw) : null;
  };

  app.get("/api/notes", async (request, reply) => {
    const parsed = noteQuery.safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error), reason: "invalid" });
    const q = parsed.data.q?.trim() ?? "";
    const limit = parsed.data.limit ?? 200;
    const notes = q ? db.notes.search(q, limit) : db.notes.list(limit);
    return { notes: notes.map(noteView), total: db.notes.count(), query: q };
  });

  app.get("/api/notes/:id", async (request, reply) => {
    const id = noteId(request);
    const note = id == null ? undefined : db.notes.get(id);
    if (!note) return notFound(reply);
    return { note: noteView(note) };
  });

  app.post("/api/notes", async (request, reply) => {
    const parsed = noteBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error), reason: "invalid" });
    const threadId = parsed.data.threadId && db.getThread(parsed.data.threadId) ? parsed.data.threadId : null;
    const note = db.notes.add({ text: parsed.data.text, agentId: parsed.data.agentId ?? null, threadId, now: now().toISOString() });
    return reply.code(201).send({ note: noteView(note) });
  });

  app.patch("/api/notes/:id", async (request, reply) => {
    const id = noteId(request);
    if (id == null) return notFound(reply);
    const parsed = notePatch.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error), reason: "invalid" });
    const note = db.notes.update(id, parsed.data.text, now().toISOString());
    if (!note) return notFound(reply);
    return { note: noteView(note) };
  });

  app.delete("/api/notes/:id", async (request, reply) => {
    const id = noteId(request);
    if (id == null || !db.notes.remove(id)) return notFound(reply);
    return reply.code(204).send();
  });
}
