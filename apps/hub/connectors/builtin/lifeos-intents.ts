import { z } from "zod";
import { withAliases } from "../params.ts";
import { addDays, clockWords, dayOf, dayWords, isDay, readTime, spanWords, startOfDay, timeText } from "./calendar-shared.ts";
import { LifeosRefused } from "./lifeos-folder.ts";
import { clockText, durationSecondsOf, recurrenceOfInput, remindersOfInput, timeTextOf } from "./lifeos-normalise.ts";
import { EVENT_TYPE_GAMES, matchEnum, typeWords, type Enums, type LifeEvent } from "./lifeos-snapshot.ts";

/**
 * LifeOS changes (docs/connectors/lifeos.md, "Intent"): what `add_event` and `edit_event` take, the checks LifeOS
 * itself runs before it saves an event (so a change it would turn down is refused here, before anything is
 * written), the intent's `fields`, and the one-sentence read-back. Enum values are held to the snapshot's
 * `enums`, else the contract's lists.
 */

const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\r\n]*$/, "must be one line");
const amountInput = z.union([
  z.number().nonnegative().max(1e9),
  z.string().trim().regex(/^\d{1,9}(?:\.\d{1,2})?$/, 'an amount like "180" or "12.50"'),
]);
const placeInput = z
  .object({ name: line(120), latitude: z.number().min(-90).max(90).optional(), longitude: z.number().min(-180).max(180).optional() })
  .strict()
  .refine((place) => (place.latitude === undefined) === (place.longitude === undefined), { message: "give both coordinates, or neither" });
const expensesInput = z
  .object({
    lines: z.array(z.object({ title: z.string().trim().max(80).regex(/^[^\r\n]*$/), amount: amountInput }).strict()).max(20).optional(),
    balances: z.array(z.object({ person: line(80), amount: amountInput }).strict()).max(20).optional(),
  })
  .strict();
const recurrenceInput = withAliases(
  z
    .object({
      frequency: line(30),
      interval: z.number().int().min(1).max(366).optional(),
      daysOfWeek: z.array(z.number().int().min(1).max(7)).max(7).optional(),
      end: timeText.optional(),
      occurrenceCount: z.number().int().min(1).max(1000).optional(),
    })
    .strict(),
  { weekdays: "daysOfWeek", days: "daysOfWeek", every: "interval", until: "end", count: "occurrenceCount" },
);

/** LifeOS's reminder triggers (its NotificationTriggerKind), as an intent's `notifications` names them. */
const TRIGGER_KINDS = ["fixedTime", "relativeToStart", "ifNotCompletedBy", "fixedDateTime", "relativeToEnd"] as const;
const reminderInput = z
  .object({
    triggerKind: z.enum(TRIGGER_KINDS),
    at: z.string().trim().max(40).optional(),
    triggerInterval: z.number().int().min(-30 * 86_400).max(86_400).optional(),
    messageTemplate: z.string().trim().max(200).regex(/^[^\r\n]*$/, "must be one line").optional(),
    isActive: z.boolean().optional(),
  })
  .strict();
/** The most reminders one event takes from here. */
const REMINDERS_MAX = 5;

/** The fields both actions take. `intentId` and `readBack` are the hub's own, set when the change is read back. */
const fieldShape = {
  title: line(200).optional(),
  category: line(40).optional(),
  subCategory: line(60).nullable().optional(),
  eventType: line(40).nullable().optional(),
  start: timeText.optional(),
  end: timeText.optional(),
  isAllDay: z.boolean().optional(),
  durationSeconds: z.number().int().min(0).max(400 * 86_400).nullable().optional(),
  notes: z.string().max(2000).optional(),
  locations: z.array(placeInput).max(5).optional(),
  expenses: expensesInput.nullable().optional(),
  recurrence: recurrenceInput.nullable().optional(),
  /** Reminders LifeOS fires for it ([] = none, the owner said no). */
  notifications: z.array(reminderInput).max(REMINDERS_MAX).optional(),
  intentId: z.uuid().optional(),
  readBack: z.string().max(600).optional(),
};

/**
 * LifeOS changes add and edit; there is no delete (lifeos.md). What she's told when she tries one anyway
 * (8 Dec: `action: "delete"`, then `delete: true`, then a bare edit), said once, with no retry.
 */
export const NO_DELETE_WORDS =
  "Not sent: LifeOS changes can't delete an event (Nefarith can only add events and change them). Tell them in one sentence that they can delete it in LifeOS on their phone, and don't try again.";

/** Keys that ask for a delete outright ("delete": true), and keys whose words name one ("action": "delete"). */
const DELETE_FLAGS = /^(?:delete|deleted|remove|removed|cancel|cancelled|canceled|trash|trashed|erase|archive|archived|isdeleted|isremoved|iscancelled)$/i;
const DELETE_VERB_KEYS = /^(?:action|op|operation|mode|change|kind|intent|status|do|command)$/i;
const DELETE_WORD = /delet|remov|cancel|trash|eras|discard|destroy/i;

/** Her params try to delete: a delete flag that's set, or an action named as one. */
function triesDelete(raw: Record<string, unknown>): boolean {
  return Object.entries(raw).some(([key, value]) => (DELETE_FLAGS.test(key) && value !== false && value !== null && value !== undefined) || (DELETE_VERB_KEYS.test(key) && typeof value === "string" && DELETE_WORD.test(value)));
}

/**
 * The names she reaches for first, moved onto the real ones; a day with a bare "18:00" start is one start; a
 * place given as text is one place. A try at a delete is refused here, in plain words she says once.
 */
function shapeInput(raw: unknown, ctx: z.RefinementCtx): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  if (triesDelete(raw as Record<string, unknown>)) {
    ctx.addIssue({ code: "custom", message: NO_DELETE_WORDS, params: { plain: true } });
    return z.NEVER;
  }
  const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  const move = (alias: string, real: string) => {
    if (!(alias in out) || real in out) return;
    out[real] = out[alias];
    delete out[alias];
  };
  move("name", "title");
  move("game", "subCategory");
  move("subcategory", "subCategory");
  move("sub_category", "subCategory");
  move("type", "eventType");
  // 16 Dec, real-model run: "gameEventType" (twice), beside "game" and "date".
  for (const alias of ["gameEventType", "game_event_type", "event_type", "eventtype", "eventKind"]) move(alias, "eventType");
  move("allDay", "isAllDay");
  move("allday", "isAllDay");
  move("all_day", "isAllDay");
  move("isAllday", "isAllDay");
  for (const alias of ["day", "startDate", "start_date", "startDay"]) {
    const value = out[alias];
    if (!("date" in out) && typeof value === "string" && isDay(value.trim())) move(alias, "date");
  }
  move("place", "location");
  // A yes/no she sends for "does it repeat?" and "a reminder?" (16 Dec: `oneOff: true`, `recurring: false`,
  // `notify: false`, `reminder: false`): a no is the answer "none"; a bare yes says nothing yet (the hub asks when).
  const said = (keys: readonly string[]) => {
    for (const key of keys) {
      if (!(key in out) || typeof out[key] !== "boolean") continue;
      const value = out[key] as boolean;
      delete out[key];
      return value;
    }
    return undefined;
  };
  const oneOff = said(["oneOff", "one_off", "isOneOff", "oneoff", "single", "once"]);
  const repeats = said(["recurring", "repeats", "repeat", "isRecurring", "recurrence"]);
  if (out.recurrence === undefined && (oneOff === true || repeats === false)) out.recurrence = null;
  const reminds = said(["notify", "remind", "reminder", "reminders", "notification", "notifications", "alert", "alerts", "hasReminder", "wantsReminder"]);
  if (out.notifications === undefined && reminds === false) out.notifications = [];
  move("description", "notes");
  move("note", "notes");
  move("repeat", "recurrence");
  move("repeats", "recurrence");
  move("recurring", "recurrence");
  move("rrule", "recurrence");
  move("reminders", "notifications");
  move("reminder", "notifications");
  move("alerts", "notifications");
  move("alert", "notifications");
  move("startTime", "start");
  move("startsAt", "start");
  move("endTime", "end");
  move("endsAt", "end");
  // The event's ref, under the names she may give it (the intent's own `entryId` is the full id, set after the read-back).
  move("entryId", "ref");
  move("id", "ref");
  move("eventId", "ref");
  if (typeof out.location === "string" && out.location.trim() && !("locations" in out)) {
    out.locations = [{ name: out.location }];
    delete out.location;
  }
  move("location", "locations");
  if (out.locations && !Array.isArray(out.locations) && typeof out.locations === "object") out.locations = [out.locations];
  const date = typeof out.date === "string" ? out.date.trim() : "";
  if (isDay(date)) {
    // "18:00", "6pm", "6:30 pm" beside a day.
    const clockOf = (value: unknown) => (typeof value === "string" ? clockText(value) : null);
    if (out.start === undefined && clockOf(out.time)) {
      out.start = `${date}T${clockOf(out.time)}`;
      delete out.time;
    } else if (out.start === undefined) out.start = date;
    else if (clockOf(out.start)) out.start = `${date}T${clockOf(out.start)}`;
    if (clockOf(out.end)) out.end = `${date}T${clockOf(out.end)}`;
    delete out.date;
  }
  // A clock time beside a start that's only a day ("start": "2026-12-17", "time": "18:00").
  if (typeof out.start === "string" && isDay(out.start.trim()) && typeof out.time === "string" && clockText(out.time)) {
    out.start = `${out.start.trim()}T${clockText(out.time)}`;
    delete out.time;
  }
  // Times in the one form the checks read ("2026-12-09 6pm" → "2026-12-09T18:00").
  if (out.start !== undefined) out.start = timeTextOf(out.start);
  if (out.end !== undefined) out.end = timeTextOf(out.end);
  // A length in words or minutes, under the names she reaches for.
  for (const [key, unit] of [["duration", "minutes"], ["durationMinutes", "minutes"], ["minutes", "minutes"], ["durationHours", "hours"], ["hours", "hours"], ["length", "minutes"]] as const) {
    if (!(key in out)) continue;
    if (out.durationSeconds === undefined) {
      const seconds = out[key] === null ? null : durationSecondsOf(out[key], unit);
      if (seconds !== undefined) out.durationSeconds = seconds;
    }
    delete out[key];
  }
  if (typeof out.durationSeconds === "string") out.durationSeconds = durationSecondsOf(out.durationSeconds, "seconds") ?? out.durationSeconds;
  if ("recurrence" in out) out.recurrence = recurrenceOfInput(out.recurrence);
  if ("notifications" in out) out.notifications = remindersOfInput(out.notifications);
  if (out.locations === null) out.locations = [];
  return out;
}

export const addEventInput = z.preprocess(shapeInput, z.object(fieldShape).strict());
/** The fields an edit may change: anything in it but the ref and the hub's own two. */
const CHANGE_KEYS = Object.keys(fieldShape).filter((key) => key !== "intentId" && key !== "readBack");
export const NOTHING_TO_CHANGE_WORDS =
  "Not sent: that edit names no field to change. Send the ref with only the fields that change. LifeOS changes can't delete an event: if they want it gone, they delete it in LifeOS on their phone.";
export const editEventInput = z.preprocess(
  shapeInput,
  z
    .object({ ref: line(64), ...fieldShape })
    .strict()
    .superRefine((input, ctx) => {
      if (!CHANGE_KEYS.some((key) => (input as Record<string, unknown>)[key] !== undefined)) ctx.addIssue({ code: "custom", message: NOTHING_TO_CHANGE_WORDS, params: { plain: true } });
    }),
);
export const withdrawInput = z.object({ intentId: z.uuid() }).strict();

export type AddParams = z.infer<typeof addEventInput>;
export type EditParams = z.infer<typeof editEventInput>;

/** What an intent's `fields` hold, as LifeOS reads them. */
export type IntentFields = {
  title?: string;
  category?: string;
  subCategory?: string | null;
  eventType?: string | null;
  start?: string;
  isAllDay?: boolean;
  durationSeconds?: number | null;
  notes?: string;
  locations?: { name: string; latitude?: number; longitude?: number }[];
  expenses?: { lines: { title: string; amount: string }[]; balances: { person: string; amount: string }[] } | null;
  recurrence?: { frequency: string; interval: number; daysOfWeek?: number[]; end?: string; occurrenceCount?: number } | null;
  notifications?: IntentReminder[];
};

/** One reminder as LifeOS's intent reads it (NefarithIntentApplier `notificationKeys`). */
export type IntentReminder = {
  triggerKind: (typeof TRIGGER_KINDS)[number];
  triggerDate?: string;
  triggerInterval?: number;
  messageTemplate: string;
  isActive: boolean;
};

/** The event as it would be once LifeOS applies the change: what's checked and read back. */
export type Whole = {
  title: string;
  category: string;
  subCategory: string | null;
  eventType: string | null;
  startMs: number;
  isAllDay: boolean;
  durationSeconds: number | null;
  notes: string;
  locations: NonNullable<IntentFields["locations"]>;
  expenses: IntentFields["expenses"] | null;
  recurrence: IntentFields["recurrence"] | null;
  /** Reminders as LifeOS reads them; undefined on an edit that doesn't change them. */
  notifications?: IntentReminder[];
};

const refuse = (why: string): never => {
  throw new LifeosRefused(why);
};
const list = (values: readonly string[]) => (values.length <= 1 ? values.join("") : `${values.slice(0, -1).join(", ")} or ${values.at(-1)}`);
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.000Z$/, "Z");
const amountText = (value: number | string) => (typeof value === "number" ? String(Math.round(value * 100) / 100) : value);

function category(value: string, enums: Enums): string {
  return matchEnum(value, enums.categories) ?? refuse(`“${value}” isn't a LifeOS category. It's ${list(enums.categories)}.`);
}

/** The game or the kind of entertainment, as LifeOS names it; null for IRL. */
function subCategoryFor(cat: string, value: string | null | undefined, enums: Enums): string | null {
  if (cat === "game") {
    if (!value) return null;
    return matchEnum(value, enums.games, "games") ?? refuse(`“${value}” isn't a game LifeOS knows. It knows ${list(enums.games)}.`);
  }
  if (cat === "entertainment") {
    if (!value) return null;
    return matchEnum(value, enums.entertainment) ?? refuse(`“${value}” isn't a kind LifeOS knows. It's ${list(enums.entertainment)}.`);
  }
  if (value) refuse("IRL events don't take a game or a kind. Leave subCategory out.");
  return null;
}

function eventTypeFor(value: string, enums: Enums): string {
  return matchEnum(value, enums.gameEventTypes, "types") ?? refuse(`“${value}” isn't an event type LifeOS knows. It knows ${list(enums.gameEventTypes)}.`);
}

/** Start and length from what she sent: a day is all day; `end` is turned into a length. */
function timing(input: { start?: string; end?: string; isAllDay?: boolean; durationSeconds?: number | null }, timeZone: string, fallback?: { startMs: number; isAllDay: boolean }) {
  const read = (value: string) => {
    try {
      return readTime(value, timeZone);
    } catch (error) {
      return refuse((error as Error).message);
    }
  };
  const given = input.start !== undefined ? read(input.start) : null;
  const startMs = given?.ms ?? fallback?.startMs ?? Number.NaN;
  const isAllDay = input.isAllDay ?? (given ? given.date !== undefined : fallback?.isAllDay ?? false);
  let durationSeconds = input.durationSeconds;
  if (input.end !== undefined) {
    if (durationSeconds !== undefined && durationSeconds !== null) refuse('Give "end" or "durationSeconds", not both.');
    const end = read(input.end);
    // A last day, for an all-day event or window, counts whole.
    const endMs = end.date !== undefined ? startOfDay(addDays(end.date, 1), timeZone) : end.ms;
    if (!(endMs > startMs)) refuse("The end has to be after the start.");
    durationSeconds = Math.round((endMs - startMs) / 1000);
  }
  // An all-day event starts at their midnight, whatever time came with it (LifeOS moves it there too).
  const dayStart = isAllDay && Number.isFinite(startMs) ? startOfDay(dayOf(startMs, timeZone), timeZone) : startMs;
  return { startMs: dayStart, isAllDay, durationSeconds, startGiven: given !== null };
}

/** LifeOS's own checks (NefarithIntentApplier): anything it would turn down is refused here first. */
function checkWhole(whole: Whole, enums: Enums): void {
  if (whole.category === "game" && !whole.subCategory) refuse(`Say which game: ${list(enums.games)}.`);
  if (whole.category === "entertainment" && !whole.subCategory) refuse(`Say which kind: ${list(enums.entertainment)}.`);
  if (whole.eventType) {
    const canHave = whole.category === "game" && (EVENT_TYPE_GAMES as readonly string[]).includes(whole.subCategory ?? "");
    if (!canHave) refuse(`Event types are only for ${list([...EVENT_TYPE_GAMES])}. Leave eventType out${whole.category === "game" ? "" : " for this one"}.`);
  }
  if (whole.locations.length && whole.category !== "irl") refuse("A place only goes on an IRL event.");
  if (whole.expenses && (whole.category !== "irl" || whole.recurrence)) refuse("Expenses only go on IRL events that don't repeat.");
  if (whole.recurrence) {
    whole.recurrence.frequency = matchEnum(whole.recurrence.frequency, enums.recurrence) ?? refuse(`“${whole.recurrence.frequency}” isn't a repeat LifeOS knows. It's ${list(enums.recurrence)}.`);
    if (whole.recurrence.daysOfWeek?.length && whole.recurrence.frequency !== "weekly") refuse("Days of the week only go with a weekly repeat.");
    if (whole.recurrence.end && Date.parse(whole.recurrence.end) < whole.startMs) refuse("The repeat has to end after the event starts.");
    if (whole.recurrence.end && whole.recurrence.occurrenceCount) refuse("Give the repeat an end day or a number of times, not both.");
  }
  const reminders = whole.notifications ?? [];
  if (reminders.length) {
    const game = whole.category === "game" ? whole.subCategory : null;
    const allowed = whole.category === "irl" || (game !== null && (EVENT_TYPE_GAMES as readonly string[]).includes(game));
    if (!allowed) refuse(`LifeOS reminders are only for IRL plans and ${list([...EVENT_TYPE_GAMES])} events. Leave notifications out for this one.`);
    for (const reminder of reminders) {
      if (reminder.triggerKind === "ifNotCompletedBy" && whole.category !== "game") refuse("“If not done by” reminders are only for game events LifeOS tracks as done. Use a reminder at a time instead.");
      if (reminder.triggerKind === "relativeToEnd") {
        if (whole.recurrence || (whole.durationSeconds ?? 0) < 86_400) refuse("A reminder before the end needs an event that runs more than a day and doesn't repeat.");
      }
      if (reminder.triggerKind === "relativeToStart" && Math.abs(reminder.triggerInterval ?? 0) > 86_400) refuse("A reminder before or after the start can be at most a day away.");
    }
  }
}

/**
 * Reminders as LifeOS reads them: a clock time is put on the event's first day on their clock (LifeOS uses its
 * hour and minute), a date and time becomes an exact time, offsets are seconds (whole days before the end).
 */
function remindersOf(value: z.infer<typeof reminderInput>[] | undefined, startMs: number, timeZone: string): IntentReminder[] | undefined {
  if (value === undefined) return undefined;
  const day = Number.isFinite(startMs) ? dayOf(startMs, timeZone) : null;
  return value.map((reminder) => {
    const out: IntentReminder = { triggerKind: reminder.triggerKind, messageTemplate: reminder.messageTemplate || "Reminder: {title}", isActive: reminder.isActive ?? true };
    const clock = reminder.at ? clockText(reminder.at) : null;
    switch (reminder.triggerKind) {
      case "fixedTime":
      case "ifNotCompletedBy":
        if (!clock || !day) refuse(`Say what time the reminder goes off (like 21:00).`);
        out.triggerDate = iso(readTime(`${day}T${clock}`, timeZone).ms);
        break;
      case "fixedDateTime": {
        const when = reminder.at && !clock ? timeTextOf(reminder.at) : null;
        if (typeof when !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(when)) refuse("Say the reminder's day and time (like 2026-12-09T09:00).");
        try {
          out.triggerDate = iso(readTime(when as string, timeZone).ms);
        } catch (error) {
          refuse((error as Error).message);
        }
        break;
      }
      case "relativeToStart":
        out.triggerInterval = reminder.triggerInterval ?? 0;
        break;
      case "relativeToEnd": {
        const days = Math.round((reminder.triggerInterval ?? 0) / 86_400);
        out.triggerInterval = Math.min(0, Math.max(-30, days)) * 86_400;
        if (clock && day) out.triggerDate = iso(readTime(`${day}T${clock}`, timeZone).ms);
        break;
      }
    }
    return out;
  });
}

const placesOf = (places: z.infer<typeof placeInput>[] | undefined) =>
  (places ?? []).map((place) => (place.latitude !== undefined && place.longitude !== undefined ? { name: place.name, latitude: place.latitude, longitude: place.longitude } : { name: place.name }));
const expensesOf = (value: z.infer<typeof expensesInput> | null | undefined): Whole["expenses"] => {
  if (!value) return null;
  const lines = (value.lines ?? []).map((entry) => ({ title: entry.title, amount: amountText(entry.amount) }));
  const balances = (value.balances ?? []).map((entry) => ({ person: entry.person, amount: amountText(entry.amount) }));
  return lines.length || balances.length ? { lines, balances } : null;
};
/**
 * A repeat as LifeOS reads it. Its end goes as an exact time (LifeOS reads only "2026-12-31T18:29:59Z"): a day is
 * the end of that day on their clock.
 */
const recurrenceOf = (value: z.infer<typeof recurrenceInput> | null | undefined, timeZone: string): Whole["recurrence"] => {
  if (!value) return null;
  const out: NonNullable<Whole["recurrence"]> = { frequency: value.frequency, interval: value.interval ?? 1 };
  if (value.daysOfWeek?.length) out.daysOfWeek = [...new Set(value.daysOfWeek)].sort((a, b) => a - b);
  if (value.end) {
    try {
      const end = readTime(value.end, timeZone);
      out.end = iso(end.date !== undefined ? startOfDay(addDays(end.date, 1), timeZone) - 1000 : end.ms);
    } catch (error) {
      refuse((error as Error).message);
    }
  }
  if (value.occurrenceCount) out.occurrenceCount = value.occurrenceCount;
  return out;
};

/**
 * A new event's `fields`, checked: everything LifeOS needs is there (else she's told what to ask for), every
 * value is one LifeOS knows, and the rules hold. Throws plain words.
 */
export function addFields(input: AddParams, enums: Enums, timeZone: string): { fields: IntentFields; whole: Whole } {
  const missing: string[] = [];
  if (!input.title) missing.push("a title");
  if (!input.start) missing.push("when it starts");
  if (!input.category) missing.push(`whether it's ${list(enums.categories)}`);
  const cat = input.category ? category(input.category, enums) : null;
  const sub = cat ? subCategoryFor(cat, input.subCategory, enums) : null;
  if (cat === "game" && !sub) missing.push(`which game (${list(enums.games)})`);
  if (cat === "entertainment" && !sub) missing.push(`which kind (${list(enums.entertainment)})`);
  const eventType = input.eventType ? eventTypeFor(input.eventType, enums) : null;
  if (cat === "game" && sub && (EVENT_TYPE_GAMES as readonly string[]).includes(sub) && !eventType) missing.push("the event type (an in-game event, dailies, a banner…)");
  if (missing.length) refuse(`Not read back yet: ask them for ${list(missing)}, then call again with it.`);
  const when = timing(input, timeZone);
  const whole: Whole = {
    title: input.title!,
    category: cat!,
    subCategory: sub,
    eventType,
    startMs: when.startMs,
    isAllDay: when.isAllDay,
    durationSeconds: when.durationSeconds ?? null,
    notes: input.notes ?? "",
    locations: placesOf(input.locations),
    expenses: expensesOf(input.expenses),
    recurrence: recurrenceOf(input.recurrence, timeZone),
    notifications: remindersOf(input.notifications, when.startMs, timeZone) ?? [],
  };
  checkWhole(whole, enums);
  const fields: IntentFields = {
    title: whole.title,
    category: whole.category,
    subCategory: whole.subCategory,
    eventType: whole.eventType,
    start: iso(whole.startMs),
    isAllDay: whole.isAllDay,
    durationSeconds: whole.durationSeconds,
    notes: whole.notes,
    locations: whole.locations,
    expenses: whole.expenses ?? null,
    recurrence: whole.recurrence ?? null,
    notifications: whole.notifications ?? [],
  };
  return { fields, whole };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * An edit's `fields`: only what changes, checked against the event as it will be. Moving an event to IRL drops
 * its game and type; to a game without event types, its type. Throws plain words.
 */
export function editFields(input: EditParams, event: LifeEvent, enums: Enums, timeZone: string): { fields: IntentFields; whole: Whole; before: Whole } {
  const before: Whole = {
    title: event.title,
    category: event.category,
    subCategory: event.subCategory,
    eventType: event.eventType,
    startMs: event.startMs,
    isAllDay: event.isAllDay,
    durationSeconds: event.durationSeconds,
    notes: event.notes,
    locations: event.locations.map((place) => ({ ...place })),
    expenses: event.expenses,
    // A copy: the checks below settle its frequency, and the kept snapshot isn't theirs to change.
    recurrence: event.recurrence ? { ...event.recurrence, ...(event.recurrence.daysOfWeek ? { daysOfWeek: [...event.recurrence.daysOfWeek] } : {}) } : null,
  };
  const cat = input.category !== undefined ? category(input.category, enums) : before.category;
  let sub = input.subCategory !== undefined ? subCategoryFor(cat, input.subCategory, enums) : before.subCategory;
  let eventType = input.eventType !== undefined ? (input.eventType === null ? null : eventTypeFor(input.eventType, enums)) : before.eventType;
  if (cat === "irl" && input.subCategory === undefined) sub = null;
  if (input.category !== undefined && cat !== before.category && input.subCategory === undefined && cat !== "irl") {
    refuse(cat === "game" ? `Say which game too: ${list(enums.games)}.` : `Say which kind too: ${list(enums.entertainment)}.`);
  }
  const typed = cat === "game" && (EVENT_TYPE_GAMES as readonly string[]).includes(sub ?? "");
  if (!typed && input.eventType === undefined) eventType = null;
  const when = timing(input, timeZone, { startMs: before.startMs, isAllDay: before.isAllDay });
  const whole: Whole = {
    title: input.title ?? before.title,
    category: cat,
    subCategory: sub,
    eventType,
    startMs: when.startMs,
    isAllDay: when.isAllDay,
    durationSeconds: when.durationSeconds !== undefined ? when.durationSeconds : before.durationSeconds,
    notes: input.notes ?? before.notes,
    locations: input.locations !== undefined ? placesOf(input.locations) : before.locations,
    expenses: input.expenses !== undefined ? expensesOf(input.expenses) : before.expenses,
    recurrence: input.recurrence !== undefined ? recurrenceOf(input.recurrence, timeZone) : before.recurrence,
    notifications: remindersOf(input.notifications, when.startMs, timeZone),
  };
  if (cat !== "irl" && input.locations === undefined) whole.locations = [];
  if ((cat !== "irl" || whole.recurrence) && input.expenses === undefined) whole.expenses = null;
  checkWhole(whole, enums);
  const fields: IntentFields = {};
  if (whole.title !== before.title) fields.title = whole.title;
  if (whole.category !== before.category) fields.category = whole.category;
  if (whole.subCategory !== before.subCategory) fields.subCategory = whole.subCategory;
  if (whole.eventType !== before.eventType) fields.eventType = whole.eventType;
  if (whole.startMs !== before.startMs || (when.startGiven && whole.isAllDay !== before.isAllDay)) fields.start = iso(whole.startMs);
  if (whole.isAllDay !== before.isAllDay) fields.isAllDay = whole.isAllDay;
  if (whole.durationSeconds !== before.durationSeconds) fields.durationSeconds = whole.durationSeconds;
  if (whole.notes !== before.notes) fields.notes = whole.notes;
  if (!same(whole.locations, before.locations)) fields.locations = whole.locations;
  if (!same(whole.expenses, before.expenses)) fields.expenses = whole.expenses ?? null;
  if (!same(whole.recurrence, before.recurrence)) fields.recurrence = whole.recurrence ?? null;
  if (whole.notifications !== undefined) fields.notifications = whole.notifications;
  if (!Object.keys(fields).length) refuse(`Nothing to change: “${before.title}” already looks like that in LifeOS, so nothing was sent. LifeOS changes can't delete an event: if they want it gone, they delete it in LifeOS on their phone. Say so in one sentence; don't try again.`);
  return { fields, whole, before };
}

const DAYS = ["", "Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "every day", "every 2 weeks on Mon, Thu", "every 3 months". */
export function repeatWords(recurrence: { frequency: string; interval: number; daysOfWeek?: number[] } | null | undefined): string {
  if (!recurrence) return "";
  const n = recurrence.interval > 1 ? recurrence.interval : 1;
  const unit = { daily: "day", weekly: "week", monthly: "month", everyNMonths: "month" }[recurrence.frequency] ?? recurrence.frequency;
  const base = n > 1 ? `every ${n} ${unit}s` : `every ${unit}`;
  const days = recurrence.daysOfWeek?.length ? ` on ${recurrence.daysOfWeek.map((day) => DAYS[day] ?? String(day)).join(", ")}` : "";
  return `${base}${days}`;
}

/** When it is, in words: "Wed 9 Dec 18:00–19:00", "Wed 9 Dec 18:00", "Wed 9 Dec (all day)", a window's days. */
export function whenWords(whole: { startMs: number; isAllDay: boolean; durationSeconds: number | null }, timeZone: string): string {
  const seconds = whole.durationSeconds ?? 0;
  if (whole.isAllDay) {
    const first = dayOf(whole.startMs, timeZone);
    const last = seconds > 86_400 ? dayOf(whole.startMs + seconds * 1000 - 1, timeZone) : first;
    return last > first ? `${dayWords(first)} – ${dayWords(last)} (all day)` : `${dayWords(first)} (all day)`;
  }
  return spanWords({ startMs: whole.startMs, endMs: whole.startMs + Math.max(0, seconds) * 1000 }, timeZone);
}

const kindWords = (whole: Pick<Whole, "category" | "subCategory" | "eventType">) =>
  whole.category === "irl" ? "IRL" : [whole.subCategory ?? whole.category, whole.eventType ? typeWords(whole.eventType) : ""].filter(Boolean).join(", ");
const quote = (text: string, max = 80) => `“${text.length > max ? `${text.slice(0, max - 1)}…` : text}”`;
const placeWords = (places: Whole["locations"]) => places.map((place) => place.name).join(" and ");
/** A long note, cut at a word so the read-back stays one sentence. */
const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max).replace(/\s+\S*$/, "")}…`;
};

const expenseWords = (expenses: Whole["expenses"]) =>
  expenses ? [...expenses.lines.map((entry) => `${entry.title || "a line"} ${entry.amount}`), ...expenses.balances.map((entry) => `${entry.person} owes ${entry.amount}`)].join(", ") : "";

/** "a reminder 30 min before", "a reminder at 21:00 if not done", "a reminder 1 day before it ends". */
export function reminderWords(reminders: readonly IntentReminder[] | undefined, timeZone: string): string {
  if (!reminders?.length) return "";
  const one = (reminder: IntentReminder) => {
    const at = reminder.triggerDate ? clockWords(Date.parse(reminder.triggerDate), timeZone) : "";
    switch (reminder.triggerKind) {
      case "relativeToStart": {
        const minutes = Math.round((reminder.triggerInterval ?? 0) / 60);
        if (minutes === 0) return "at the start";
        const size = Math.abs(minutes) % 60 === 0 ? `${Math.abs(minutes) / 60} h` : `${Math.abs(minutes)} min`;
        return `${size} ${minutes < 0 ? "before" : "after"} the start`;
      }
      case "fixedTime":
        return `at ${at}`;
      case "ifNotCompletedBy":
        return `at ${at} if not done`;
      case "fixedDateTime":
        return reminder.triggerDate ? `on ${dayWords(dayOf(Date.parse(reminder.triggerDate), timeZone))} ${at}` : "once";
      case "relativeToEnd": {
        const days = Math.round(-(reminder.triggerInterval ?? 0) / 86_400);
        return `${days ? `${days} day${days === 1 ? "" : "s"} before it ends` : "on its last day"}${at ? ` at ${at}` : ""}`;
      }
    }
  };
  return `${reminders.length === 1 ? "a reminder" : "reminders"} ${reminders.map(one).join(" and ")}`;
}

/**
 * A new event, read back in one sentence: title, when, kind, then every detail that runs, said even when it's none
 * ("one-off, no reminder, no note"; IRL: "no place, no expenses"), so a bare yes is to exactly that (16 Dec review).
 */
export function addReadBack(whole: Whole, timeZone: string): string {
  const parts = [`Add ${quote(whole.title)}, ${whenWords(whole, timeZone)}`, kindWords(whole)];
  const irl = whole.category === "irl";
  if (whole.locations.length) parts.push(`at ${placeWords(whole.locations)}`);
  else if (irl) parts.push("no place");
  if (whole.expenses) parts.push(`expenses ${expenseWords(whole.expenses)}`);
  else if (irl && !whole.recurrence) parts.push("no expenses");
  parts.push(whole.recurrence ? `repeating ${repeatWords(whole.recurrence)}` : "one-off");
  parts.push(whole.notifications?.length ? reminderWords(whole.notifications, timeZone) : "no reminder");
  parts.push(whole.notes ? `note ${quote(clip(whole.notes, 80))}` : "no note");
  return parts.join(", ");
}

/** An edit, read back: the event as it is now, then each change. */
export function editReadBack(fields: IntentFields, whole: Whole, before: Whole, timeZone: string): string {
  const changes: string[] = [];
  if (fields.title !== undefined) changes.push(`rename it ${quote(whole.title)}`);
  if (fields.start !== undefined || fields.isAllDay !== undefined || fields.durationSeconds !== undefined) changes.push(`make it ${whenWords(whole, timeZone)}`);
  if (fields.category !== undefined || fields.subCategory !== undefined || fields.eventType !== undefined) changes.push(`make it ${kindWords(whole)}`);
  if (fields.locations !== undefined) changes.push(whole.locations.length ? `place ${placeWords(whole.locations)}` : "no place");
  if (fields.expenses !== undefined) changes.push(whole.expenses ? `expenses ${expenseWords(whole.expenses)}` : "no expenses");
  if (fields.recurrence !== undefined) changes.push(whole.recurrence ? `repeat ${repeatWords(whole.recurrence)}` : "no repeat");
  if (fields.notes !== undefined) changes.push(whole.notes ? `note ${quote(clip(whole.notes, 80))}` : "no notes");
  if (fields.notifications !== undefined) changes.push(fields.notifications.length ? reminderWords(fields.notifications, timeZone) : "no reminders");
  return `Change ${quote(before.title)} (${whenWords(before, timeZone)}): ${changes.join("; ")}`;
}

/** Every number in the owner's words: coordinates may only come from them. */
export function coordinatesProblem(params: { locations?: { latitude?: number; longitude?: number }[] }, words: readonly string[]): string | null {
  const given = (params.locations ?? []).flatMap((place) => [place.latitude, place.longitude]).filter((value): value is number => typeof value === "number");
  if (!given.length) return null;
  const said = words.join(" ").match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  const theirs = given.every((value) => said.some((number) => Math.abs(number - value) < 1e-9));
  return theirs ? null : "Not read back: those coordinates aren't in their own words. Send the place's name only; coordinates go in only when they give them.";
}
