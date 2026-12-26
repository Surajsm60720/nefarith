import { isAgentId, normalizeVoiceLocale } from "../agents.ts";
import { firingPlan, reminderLine, type Reminder, type ReminderEvent } from "../reminders.ts";
import { MAC } from "../speaker.ts";
import { MAX_AHEAD_MS, MIN_AHEAD_MS } from "./ntfy.ts";
import { DAY, plainText, postUntil } from "./personal-words.ts";
import type { Notice, NotifyDeps, Source } from "./types.ts";

/** This close to going off, whoever is at the Mac (or has the app open) hears it there instead. */
const SOON_MS = 45_000;
/** ntfy takes 250 messages a day: the soonest are enough, the rest follow as these go off. */
const MAX_WAITING = 30;
const PREFIX = "reminder-";

/**
 * Reminders the iPhone doesn't have. Its app rings from its own schedule, as fresh as the last time it was
 * open; one it doesn't report (`speaker.covers`) waits at ntfy, which delivers it even while this Mac sleeps.
 */
export function reminderNotices(deps: NotifyDeps) {
  const { db, center, events, speaker, now } = deps;
  const idOf = (reminder: Pick<Reminder, "id">) => `${PREFIX}${reminder.id}`;
  const coveredByPhone = (id: number, dueAt: string) => db.devices.list().some((device) => speaker.covers(device.id, id, dueAt));
  /** The device the owner used last is where they are, with its app open: it shows and says the reminder itself. */
  const someoneThere = () => {
    const current = speaker.current();
    return current === MAC ? deps.atMac.is && events.hasStream(null) : events.hasStream(current);
  };
  const notice = (reminder: Reminder, late = false): Omit<Notice, "key"> => {
    const thread = reminder.thread_id ? db.getThread(reminder.thread_id) : undefined;
    const dueMs = Date.parse(reminder.due_at);
    return {
      kind: "reminder",
      agent: reminder.agent_id && isAgentId(reminder.agent_id) ? reminder.agent_id : "nef",
      text: reminderLine({ text: plainText(reminder.text, 200), late, dueMs, nowMs: late ? now().getTime() : dueMs, timeZone: deps.timeZone(), locale: normalizeVoiceLocale(thread?.voice_locale) }),
      open: "reminders",
    };
  };

  async function run() {
    const at = now().getTime();
    const waiting = db.reminders.pending().filter((reminder) => {
      const ahead = Date.parse(reminder.due_at) - at;
      return ahead > 0 && ahead <= MAX_AHEAD_MS;
    });
    const keep = new Set<string>();
    let misses = 0;
    for (const reminder of waiting.slice(0, MAX_WAITING)) {
      if (coveredByPhone(reminder.id, reminder.due_at)) continue;
      const ahead = Date.parse(reminder.due_at) - now().getTime();
      // Its chat is in a risk session: the hub holds the reminder back, so the phone doesn't get it either.
      if (ahead <= SOON_MS && (someoneThere() || !firingPlan(db, reminder, now()))) continue;
      keep.add(idOf(reminder));
      if (ahead < MIN_AHEAD_MS || misses >= 2) continue;
      if (!(await center.schedule(idOf(reminder), new Date(reminder.due_at), notice(reminder)))) misses += 1;
    }
    for (const id of center.scheduledIds(PREFIX)) {
      if (keep.has(id)) continue;
      const reminder = db.reminders.get(Number(id.slice(PREFIX.length)));
      const sends = center.scheduledAt(id);
      // Went off while quiet hours hold it for the morning, or is just going off: it still has to arrive.
      const due = reminder ? Date.parse(reminder.due_at) : 0;
      if (reminder && sends && due <= now().getTime() && (reminder.status === "fired" || reminder.status === "pending")) continue;
      if (!(await center.unschedule(id))) return;
    }
  }

  return {
    sources: [{ id: "reminders", everyMs: 10_000, kinds: ["reminder"], run }] satisfies Source[],
    /**
     * One just went off in the hub. Set too late for ntfy, or ntfy couldn't be reached: the phone is told
     * now, unless it rings itself, ntfy already has it, or the owner is where she says it.
     */
    async fired(event: ReminderEvent): Promise<void> {
      const reminder = db.reminders.get(event.id);
      if (!reminder || !center.wants("reminder")) return;
      const sends = center.scheduledAt(idOf(reminder));
      if (sends && sends.getTime() >= Date.parse(event.dueAt) - 1000) return;
      if (coveredByPhone(event.id, event.dueAt) || someoneThere()) return;
      await postUntil(deps, { ...notice(reminder, event.late), key: `reminder:${event.id}:${event.firedAt}` }, now().getTime() + DAY);
    },
  };
}
