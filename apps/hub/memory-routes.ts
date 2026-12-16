import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { isAgentId } from "./agents.ts";
import type { Db } from "./db.ts";
import { MEMORY_KINDS, MEMORY_STATUSES, MemoryRejected, normalizeMemoryKey, type MemoryUpdateResult, type SaveResult } from "./memory-store.ts";
import { FRIENDSHIP_DAILY_CAP, friendshipLevel } from "./turn-context.ts";

/** The Memory panel's routes (every surface's) and Capella's friendship: `/api/memories…`, `/api/friendship…`. */

const blankToUndefined = (value: unknown) => (value === "" ? undefined : value);
const memoryKind = z.enum(MEMORY_KINDS);
const memoryContent = z.string().trim().min(1).max(500);
const memoryKey = z.string().trim().max(64).nullable();
const memoryQuery = z.object({
  kind: z.preprocess(blankToUndefined, memoryKind.optional()),
  status: z.preprocess(blankToUndefined, z.enum(MEMORY_STATUSES).optional()),
});
const memoryBody = z.object({
  content: memoryContent,
  kind: memoryKind.optional(),
  key: memoryKey.optional(),
  // A reply saved from the chat (the iPhone's Save to memory): whose it was, and where.
  agentId: z.string().trim().refine(isAgentId, "agentId must be a known companion").optional(),
  threadId: z.string().trim().min(1).max(64).optional(),
  messageId: z.string().trim().min(1).max(64).optional(),
});
const memoryPatch = z
  .object({
    content: memoryContent.optional(),
    kind: memoryKind.optional(),
    key: memoryKey.optional(),
    status: z.enum(["active", "completed", "archived"]).optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), { message: "nothing to change" });

const zodError = (error: z.ZodError) =>
  error.issues.map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message)).join("; ");

export function registerMemoryRoutes(app: FastifyInstance, db: Db) {
  const memoryId = (request: { params: unknown }) => {
    const raw = (request.params as { id: string }).id;
    return /^\d+$/.test(raw) ? Number(raw) : null;
  };
  const MEMORY_ERRORS = {
    "not-found": [404, "Memory not found"],
    "key-taken": [409, "Another memory already uses that key"],
    "not-proposed": [409, "Memory is not waiting for approval"],
    "not-task": [400, "Only a task can be completed"],
    "not-open": [409, "Only an open task can be completed"],
    "bad-name": [400, "That isn't a name she can go by"],
  } as const;
  const sendMemoryResult = (reply: FastifyReply, result: MemoryUpdateResult) => {
    if (result.ok) return { memory: result.memory };
    if (result.error === "bad-name") return reply.code(400).send({ error: result.why, reason: result.error });
    const [code, error] = MEMORY_ERRORS[result.error];
    return reply.code(code).send({ error, reason: result.error });
  };
  /** A key is only for preferences; a key without a kind makes it one. */
  const keyFor = (kind: string | undefined, key: string | null | undefined) => {
    if (key == null || key === "") return { ok: true as const, key: key === undefined ? undefined : null };
    if (kind && kind !== "preference") return { ok: false as const, error: "key is only for preferences" };
    const normalized = normalizeMemoryKey(key);
    return normalized ? { ok: true as const, key: normalized } : { ok: false as const, error: "key has no usable characters" };
  };

  app.get("/api/memories", async (request, reply) => {
    const parsed = memoryQuery.safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error) });
    return { memories: db.memory.listWithMessages(parsed.data) };
  });

  app.post("/api/memories", async (request, reply) => {
    const parsed = memoryBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error) });
    const key = keyFor(parsed.data.kind, parsed.data.key);
    if (!key.ok) return reply.code(400).send({ error: key.error });
    // A chat or line that isn't there (deleted, mistyped) is left off rather than refused.
    const threadId = parsed.data.threadId && db.getThread(parsed.data.threadId) ? parsed.data.threadId : null;
    const message = parsed.data.messageId ? db.getMessage(parsed.data.messageId) : undefined;
    const messageId = message && (!threadId || message.thread_id === threadId) ? message.id : null;
    let saved: SaveResult;
    try {
      saved = db.memory.save({
        content: parsed.data.content,
        kind: key.key ? "preference" : (parsed.data.kind ?? "fact"),
        key: key.key,
        status: "active",
        agentId: parsed.data.agentId ?? null,
        threadId: threadId ?? message?.thread_id ?? null,
        messageId,
        origin: "owner",
        now: new Date().toISOString(),
      });
    } catch (error) {
      // A short name that can't be one ("Amy" for Capella): say why.
      if (error instanceof MemoryRejected) return reply.code(400).send({ error: error.message, reason: "bad-name" });
      throw error;
    }
    return reply.code(saved.existing ? 200 : 201).send(saved);
  });

  app.patch("/api/memories/:id", async (request, reply) => {
    const id = memoryId(request);
    if (id == null || !db.memory.get(id)) return sendMemoryResult(reply, { ok: false, error: "not-found" });
    const parsed = memoryPatch.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error) });
    const key = keyFor(parsed.data.kind, parsed.data.key);
    if (!key.ok) return reply.code(400).send({ error: key.error });
    // Like POST: a key with no kind makes it a preference.
    const kind = parsed.data.kind ?? (key.key ? "preference" : undefined);
    return sendMemoryResult(reply, db.memory.update(id, { ...parsed.data, kind, key: key.key }, new Date().toISOString()));
  });

  app.post("/api/memories/:id/accept", async (request, reply) => {
    const id = memoryId(request);
    if (id == null) return sendMemoryResult(reply, { ok: false, error: "not-found" });
    return sendMemoryResult(reply, db.memory.accept(id, new Date().toISOString()));
  });

  app.post("/api/memories/:id/reject", async (request, reply) => {
    const id = memoryId(request);
    if (id == null) return sendMemoryResult(reply, { ok: false, error: "not-found" });
    return sendMemoryResult(reply, db.memory.reject(id, new Date().toISOString()));
  });

  // Put back what a companion's correction replaced ("Updated: … → …" in chat, "Changed from …" in Memory).
  app.post("/api/memories/:id/undo-correction", async (request, reply) => {
    const id = memoryId(request);
    const current = id == null ? null : db.memory.get(id);
    if (id == null || !current) return reply.code(404).send({ error: "No such memory", reason: "not-found" });
    const memory = db.memory.undoCorrection(id, new Date().toISOString());
    if (!memory) return reply.code(409).send({ error: "Nothing to undo", reason: "nothing-to-undo" });
    return { memory };
  });

  app.delete("/api/memories/:id", async (request, reply) => {
    const id = memoryId(request);
    if (id == null || !db.memory.remove(id)) {
      return sendMemoryResult(reply, { ok: false, error: "not-found" });
    }
    return reply.code(204).send();
  });

  const friendshipView = () => {
    const state = db.memory.friendship.get();
    const level = friendshipLevel(state.points);
    return { points: state.points, level: level.name, next: level.next, dailyCap: FRIENDSHIP_DAILY_CAP };
  };

  app.get("/api/friendship", async () => ({ capella: friendshipView() }));

  app.post("/api/friendship/reset", async () => {
    db.memory.friendship.reset();
    return { capella: friendshipView() };
  });
}
