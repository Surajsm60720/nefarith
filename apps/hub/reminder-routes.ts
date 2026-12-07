import { fromNativeClient } from "./connectors/routes.ts";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { isAgentId } from "./agents.ts";
import type { Db } from "./db.ts";
import {
  REMINDER_UNDO_MS,
  reminderEvent,
  reminderView,
  resolveApiTime,
  TEXT_MAX,
  type ReminderTimeResult,
  type ReminderUpdateResult,
} from "./reminders.ts";
import type { EventStream } from "./sse.ts";

const DAY_MS = 86_400_000;
const reminderText = z
  .string()
  .transform((value) => value.replace(/\s+/g, " ").trim())
  .pipe(z.string().min(1, "text can't be empty").max(TEXT_MAX, `text can be at most ${TEXT_MAX} characters`));
const reminderAt = z.string().trim().min(1).max(40);
const reminderBody = z.object({
  text: reminderText,
  at: reminderAt,
  threadId: z.string().trim().min(1).max(64).optional(),
  agentId: z.string().trim().refine(isAgentId, "agentId must be a known companion").optional(),
});
const reminderPatch = z
  .object({ text: reminderText.optional(), at: reminderAt.optional() })
  .refine((value) => value.text !== undefined || value.at !== undefined, { message: "nothing to change" });
/** `firedAt`: the going-off a notification was about. A snoozed, edited or finished one refuses it. */
const firedAt = z.string().trim().min(1).max(40).optional();
const snoozeBody = z.object({ minutes: z.number().int().min(1).max(7 * 24 * 60), firedAt });
const doneBody = z.object({ firedAt }).optional();

const zodError = (error: z.ZodError) =>
  error.issues.map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message)).join("; ");

const REMINDER_ERRORS = {
  "not-found": [404, "Reminder not found"],
  "not-pending": [409, "Only a reminder still waiting can have its words changed; one that went off can be given a new time"],
  "not-cancelled": [409, "That reminder wasn't cancelled"],
  expired: [404, "Too late to bring that one back"],
  cancelled: [409, "That reminder was cancelled"],
  stale: [409, "That reminder has changed since; open Reminders to see where it is"],
} as const;

/**
 * The page's reminders: the push channel (/api/events) and the list and
 * actions behind the Reminders panel. Times come in as ISO with an offset or
 * the owner's local "YYYY-MM-DDTHH:MM"; every item carries `dueLocal` words.
 */
export function registerReminderRoutes(
  app: FastifyInstance,
  deps: {
    db: Db;
    events: EventStream;
    now: () => Date;
    timeZone: () => string;
    /** How long a cancelled reminder can be restored; defaults to REMINDER_UNDO_MS. */
    undoMs?: number;
    /** Other events a new stream starts with (the memories waiting count); `native` when it's the Mac app's. */
    onConnect?: (stream: { native: boolean }) => [event: string, data: unknown][];
  },
) {
  const { db, events, now, timeZone } = deps;
  const undoMs = deps.undoMs ?? REMINDER_UNDO_MS;
  const view = (reminder: Parameters<typeof reminderView>[0]) => reminderView(reminder, now().getTime(), timeZone());
  const send = (reply: FastifyReply, result: ReminderUpdateResult | { ok: false; error: "stale" }) => {
    if (result.ok) return { reminder: view(result.reminder) };
    const [code, error] = REMINDER_ERRORS[result.error];
    return reply.code(code).send({ error, reason: result.error });
  };
  const timeError = (reply: FastifyReply, time: Extract<ReminderTimeResult, { ok: false }>) =>
    reply.code(400).send({ error: time.reason.charAt(0).toUpperCase() + time.reason.slice(1), reason: time.code });
  /** A notification's action names the going-off it showed: only that one, still waiting, takes it. */
  const staleFire = (id: number, fired: string | undefined) => {
    if (fired === undefined) return false;
    const current = db.reminders.get(id);
    return Boolean(current && (current.status !== "fired" || current.fired_at !== fired));
  };
  const reminderId = (request: { params: unknown }) => {
    const raw = (request.params as { id: string }).id;
    return /^\d+$/.test(raw) ? Number(raw) : null;
  };

  /**
   * Long-lived: every hub event (`reminder`, `settings`, `memories`) as it happens. On connect,
   * fired reminders the page hasn't marked seen come again, so a nudge missed
   * while the page was shut arrives when it opens.
   */
  app.get("/api/events", async (request, reply) => {
    const zone = timeZone();
    const missed = db.reminders.unseenFired().map((reminder) => ["reminder", { ...reminderEvent(db, reminder, zone), replay: true }] as [string, unknown]);
    // The Mac app's stream also carries hub → Mac requests (mac-requests.ts); a page's never does.
    const native = fromNativeClient(request);
    // A linked phone's stream is ended when the phone is unlinked (device-routes.ts).
    events.connect(reply, [...missed, ...(deps.onConnect?.({ native }) ?? [])], { native, deviceId: request.device?.id ?? null });
  });

  /**
   * The panel's lists. `cancelled` holds cancels that can still be undone,
   * each with `restoreBefore`, so Undo survives a reload or another tab.
   */
  app.get("/api/reminders", async () => {
    const at = now().getTime();
    const since = new Date(at - 7 * DAY_MS).toISOString();
    const cancelled = db.reminders.cancelledSince(new Date(at - undoMs).toISOString()).map((reminder) => ({
      ...view(reminder),
      restoreBefore: new Date(Date.parse(reminder.cancelled_at!) + undoMs).toISOString(),
    }));
    return {
      now: new Date(at).toISOString(),
      undoMs,
      pending: db.reminders.pending().map(view),
      recent: db.reminders.recent(since).map(view),
      cancelled,
    };
  });

  app.post("/api/reminders", async (request, reply) => {
    const parsed = reminderBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error), reason: "invalid" });
    const at = now();
    const time = resolveApiTime(parsed.data.at, at.getTime(), timeZone());
    if (!time.ok) return timeError(reply, time);
    const threadId = parsed.data.threadId && db.getThread(parsed.data.threadId) ? parsed.data.threadId : null;
    const reminder = db.reminders.add({
      text: parsed.data.text,
      dueAt: new Date(time.dueMs).toISOString(),
      threadId,
      agentId: parsed.data.agentId ?? null,
      now: at.toISOString(),
    });
    return reply.code(201).send({ reminder: view(reminder) });
  });

  app.patch("/api/reminders/:id", async (request, reply) => {
    const id = reminderId(request);
    if (id == null) return send(reply, { ok: false, error: "not-found" });
    const parsed = reminderPatch.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error), reason: "invalid" });
    let dueAt: string | undefined;
    if (parsed.data.at !== undefined) {
      const time = resolveApiTime(parsed.data.at, now().getTime(), timeZone());
      if (!time.ok) return timeError(reply, time);
      dueAt = new Date(time.dueMs).toISOString();
    }
    return send(reply, db.reminders.update(id, { text: parsed.data.text, dueAt }));
  });

  app.post("/api/reminders/:id/done", async (request, reply) => {
    const id = reminderId(request);
    if (id == null) return send(reply, { ok: false, error: "not-found" });
    const parsed = doneBody.safeParse(request.body ?? undefined);
    if (!parsed.success) return reply.code(400).send({ error: "firedAt must be a time", reason: "invalid" });
    if (staleFire(id, parsed.data?.firedAt)) return send(reply, { ok: false, error: "stale" });
    return send(reply, db.reminders.done(id, now().toISOString()));
  });

  app.post("/api/reminders/:id/seen", async (request, reply) => {
    const id = reminderId(request);
    if (id == null) return send(reply, { ok: false, error: "not-found" });
    return send(reply, db.reminders.markSeen(id, now().toISOString()));
  });

  app.post("/api/reminders/:id/snooze", async (request, reply) => {
    const id = reminderId(request);
    if (id == null) return send(reply, { ok: false, error: "not-found" });
    const parsed = snoozeBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "minutes must be a whole number from 1 to 10080", reason: "invalid" });
    if (staleFire(id, parsed.data.firedAt)) return send(reply, { ok: false, error: "stale" });
    const dueAt = new Date(now().getTime() + parsed.data.minutes * 60_000).toISOString();
    return send(reply, db.reminders.snooze(id, dueAt));
  });

  /** Cancel, with Undo for `undoMs` (like a deleted chat): the response says until when. */
  app.delete("/api/reminders/:id", async (request, reply) => {
    const id = reminderId(request);
    if (id == null) return send(reply, { ok: false, error: "not-found" });
    const at = now();
    const result = db.reminders.cancel(id, at.toISOString());
    if (!result.ok) return send(reply, result);
    return { reminder: view(result.reminder), undoMs, restoreBefore: new Date(at.getTime() + undoMs).toISOString() };
  });

  app.post("/api/reminders/:id/restore", async (request, reply) => {
    const id = reminderId(request);
    if (id == null) return send(reply, { ok: false, error: "not-found" });
    return send(reply, db.reminders.restore(id, now().toISOString(), undoMs));
  });
}
