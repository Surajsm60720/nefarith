import type { FastifyInstance } from "fastify";
import type { Db } from "./db.ts";
import type { EventStream } from "./sse.ts";

const DAY_MS = 86_400_000;

/**
 * Chats, memories and reminders changed elsewhere, pushed on /api/events so every open app
 * (the Mac, a page, a phone) refreshes without being reopened:
 *
 * - `threads` `{changed: [ids], removed: [ids]}`: a chat was made, renamed, handed to someone
 *   else, got a message, or was deleted (`removed`) or brought back (`changed`).
 * - `memory` `{waiting}`: any memory was added, edited, decided or forgotten. (`memories` stays
 *   the badge's own event, sent only when the waiting count moves.)
 * - `reminders` `{changed: true}`: a reminder was added, edited, done, snoozed, cancelled or restored.
 *
 * Changes come from requests (the owner on any device, or a companion's tool during a turn), so
 * each is found by comparing what the lists look like after any request that writes, and once a
 * second while one is running (a turn writes the owner's message well before her reply ends).
 * A fired reminder has its own `reminder` event.
 */
export function registerLiveChanges(app: FastifyInstance, deps: { db: Db; events: EventStream; now?: () => Date; pollMs?: number }) {
  const { db, events } = deps;
  const now = deps.now ?? (() => new Date());

  const threadSignatures = () =>
    new Map(db.listThreads().map((thread) => [thread.id, `${thread.title}|${thread.active_agent_id}|${thread.updated_at}|${thread.message_count}|${thread.last_active_at}`]));
  const memorySignature = () =>
    db.memory
      .list({ limit: 5000 })
      .map((memory) => `${memory.id}|${memory.status}|${memory.kind}|${memory.key ?? ""}|${memory.updated_at}|${memory.content}`)
      .join("\n");
  const reminderSignature = () => {
    const since = new Date(now().getTime() - 7 * DAY_MS).toISOString();
    return [...db.reminders.pending(), ...db.reminders.recent(since), ...db.reminders.cancelledSince(since)]
      .map((reminder) => `${reminder.id}|${reminder.status}|${reminder.due_at}|${reminder.text}|${reminder.seen_at ?? ""}|${reminder.cancelled_at ?? ""}`)
      .join("\n");
  };

  let threads = threadSignatures();
  let memories = memorySignature();
  let reminders = reminderSignature();
  /** Nothing written since the last look: nothing to compare (the lists are read whole). */
  let writes = db.writeCount();

  const check = () => {
    try {
      const count = db.writeCount();
      if (count === writes) return;
      writes = count;
      const nextThreads = threadSignatures();
      const changed = [...nextThreads].filter(([id, signature]) => threads.get(id) !== signature).map(([id]) => id);
      const removed = [...threads.keys()].filter((id) => !nextThreads.has(id));
      threads = nextThreads;
      if (changed.length || removed.length) events.broadcast("threads", { changed, removed });

      const nextMemories = memorySignature();
      if (nextMemories !== memories) {
        memories = nextMemories;
        events.broadcast("memory", { waiting: db.memory.countProposed() });
      }

      const nextReminders = reminderSignature();
      if (nextReminders !== reminders) {
        reminders = nextReminders;
        events.broadcast("reminders", { changed: true });
      }
    } catch {
      // The hub is closing.
    }
  };

  let running = 0;
  let poll: NodeJS.Timeout | null = null;
  const stopPoll = () => {
    if (poll) clearInterval(poll);
    poll = null;
  };

  app.addHook("onRequest", async (request, reply) => {
    if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") return;
    running += 1;
    if (!poll) {
      poll = setInterval(check, deps.pollMs ?? 1000);
      poll.unref();
    }
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      running -= 1;
      if (running <= 0) {
        running = 0;
        stopPoll();
      }
      check();
    };
    reply.raw.once("finish", end);
    reply.raw.once("close", end);
  });
  app.addHook("onClose", async () => stopPoll());

  return { check };
}
