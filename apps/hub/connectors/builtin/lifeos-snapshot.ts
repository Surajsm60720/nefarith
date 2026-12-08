import { LifeosRefused } from "./lifeos-folder.ts";

/**
 * LifeOS's `snapshot.json` (schemaVersion 1, docs/connectors/lifeos.md), read as outside data: every row is
 * picked field by field into a known shape (strings cleaned and capped, numbers checked), so nothing else in
 * the file reaches her. `enums` come from the file when it has them (each value held to a strict shape), else
 * from the contract's lists.
 */

export const SCHEMA_VERSION = 1;
/** A snapshot older than this is still used, marked `stale`. */
export const STALE_MS = 7 * 86_400_000;

export const SNAPSHOT_WORDS = {
  newer: "LifeOS snapshot is a newer format than this Nefarith.",
  unreadable: "LifeOS's snapshot couldn't be read (it isn't the JSON LifeOS writes).",
} as const;

export type Enums = {
  categories: string[];
  games: string[];
  entertainment: string[];
  gameEventTypes: string[];
  recurrence: string[];
  notificationTriggers: string[];
};

/** The lists in lifeos.md, for a snapshot without `enums` (or with a list missing). */
export const CONTRACT_ENUMS: Readonly<Enums> = Object.freeze({
  categories: ["irl", "game", "entertainment"],
  games: ["Genshin Impact", "Honkai Star Rail", "Wuthering Waves", "Other"],
  entertainment: ["Anime", "Manga", "Manhwa", "Book", "Show"],
  gameEventTypes: [
    "dailies", "weeklies", "mainQuestline", "worldQuests", "characterBuilding", "materialFarming", "mapExploration", "shopReset",
    "updateRelease", "preInstall", "livestream", "albumRelease", "bannerWindow", "battlePass", "endgameContent", "inGameEvents", "irlTieIn",
  ],
  recurrence: ["daily", "weekly", "monthly", "everyNMonths"],
  notificationTriggers: ["fixedTime", "relativeToStart", "ifNotCompletedBy", "fixedDateTime", "relativeToEnd"],
});

/** The games an event type belongs to (`Entry.supportsEventType`). */
export const EVENT_TYPE_GAMES = ["Genshin Impact", "Honkai Star Rail", "Wuthering Waves"] as const;

export type Place = { name: string; latitude?: number; longitude?: number };
export type Expenses = { lines: { title: string; amount: string }[]; balances: { person: string; amount: string }[] };
export type Recurrence = { frequency: string; interval: number; daysOfWeek?: number[]; end?: string; occurrenceCount?: number };

export type LifeEvent = {
  id: string;
  title: string;
  category: string;
  subCategory: string | null;
  eventType: string | null;
  startMs: number;
  /** The end LifeOS wrote, else start + duration; NaN when it has neither. */
  endMs: number;
  isAllDay: boolean;
  isEventWindow: boolean;
  durationSeconds: number | null;
  notes: string;
  locations: Place[];
  expenses: Expenses | null;
  recurrence: Recurrence | null;
};
export type Ongoing = { id: string; title: string; game: string | null; eventType: string | null; startMs: number; endMs: number; daysLeft: number | null };
export type Pity = {
  id: string;
  game: string;
  name: string;
  presetKey: string | null;
  currentPity: number | null;
  hardPity: number | null;
  softPity: number | null;
  isGuaranteed: boolean | null;
  guaranteeKind: string | null;
  lifetimePulls: number | null;
  updatedAt: string | null;
};
export type Rule = { ruleId: string; entryId: string | null; title: string; triggerKind: string | null; fireHint: string | null; isActive: boolean };

export type Snapshot = {
  exportedAt: string | null;
  exportedMs: number;
  events: LifeEvent[];
  ongoing: Ongoing[];
  pity: Pity[];
  notifications: Rule[];
  enums: Enums;
  /** Which lists came from the file (the rest are the contract's). */
  enumsFromFile: (keyof Enums)[];
};

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null);
const rows = (value: unknown): Raw[] => (Array.isArray(value) ? value.flatMap((item): Raw[] => { const row = record(item); return row ? [row] : []; }) : []);

/** One plain line: no control or invisible characters, no angle brackets, capped. */
export function clean(value: unknown, max = 200): string {
  if (typeof value !== "string") return "";
  const line = value.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/[<>]/g, "'").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
const maybe = (value: unknown, max = 80): string | null => clean(value, max) || null;
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const time = (value: unknown): number => (typeof value === "string" ? Date.parse(value) : Number.NaN);
const id = (value: unknown): string => clean(value, 64).replace(/[^0-9A-Za-z_-]/g, "");
/** An amount as LifeOS writes it ("180", 180.5), as text. */
const amount = (value: unknown): string => (typeof value === "number" && Number.isFinite(value) ? String(value) : clean(value, 20));

/** An enum value as it may reach her: short, plain words or an identifier. Anything else is dropped. */
const ENUM_VALUE = /^[\p{L}\p{N}][\p{L}\p{N} .&'’+-]{0,39}$/u;
const ENUM_MAX = 40;

function readEnums(raw: unknown): { enums: Enums; fromFile: (keyof Enums)[] } {
  const given = record(raw);
  const enums = {} as Enums;
  const fromFile: (keyof Enums)[] = [];
  for (const key of Object.keys(CONTRACT_ENUMS) as (keyof Enums)[]) {
    const list = Array.isArray(given?.[key]) ? (given![key] as unknown[]) : [];
    const values = [...new Set(list.filter((value): value is string => typeof value === "string" && ENUM_VALUE.test(value.trim())).map((value) => value.trim()))].slice(0, ENUM_MAX);
    if (values.length) {
      enums[key] = values;
      fromFile.push(key);
    } else enums[key] = [...CONTRACT_ENUMS[key]];
  }
  return { enums, fromFile };
}

function readPlace(raw: Raw): Place | null {
  const name = clean(raw.name, 120);
  if (!name) return null;
  const latitude = num(raw.latitude);
  const longitude = num(raw.longitude);
  return latitude !== null && longitude !== null ? { name, latitude, longitude } : { name };
}

function readExpenses(raw: unknown): Expenses | null {
  const given = record(raw);
  if (!given) return null;
  const lines = rows(given.lines).slice(0, 30).map((line) => ({ title: clean(line.title, 80), amount: amount(line.amount) }));
  const balances = rows(given.balances).slice(0, 30).map((line) => ({ person: clean(line.person, 80), amount: amount(line.amount) }));
  return lines.length || balances.length ? { lines, balances } : null;
}

function readRecurrence(raw: unknown): Recurrence | null {
  const given = record(raw);
  const frequency = clean(given?.frequency, 30);
  if (!given || !frequency) return null;
  const out: Recurrence = { frequency, interval: Math.max(1, Math.round(num(given.interval) ?? 1)) };
  const days = Array.isArray(given.daysOfWeek) ? given.daysOfWeek.filter((day): day is number => Number.isInteger(day) && day >= 1 && day <= 7) : [];
  if (days.length) out.daysOfWeek = [...new Set(days)].sort();
  if (typeof given.end === "string" && Number.isFinite(Date.parse(given.end))) out.end = given.end;
  const count = num(given.occurrenceCount);
  if (count !== null && count > 0) out.occurrenceCount = Math.round(count);
  return out;
}

function readEvent(raw: Raw): LifeEvent | null {
  const eventId = id(raw.id);
  const title = clean(raw.title, 200);
  const startMs = time(raw.start);
  if (!eventId || !title || !Number.isFinite(startMs)) return null;
  const duration = num(raw.durationSeconds);
  const given = time(raw.end);
  const endMs = Number.isFinite(given) ? given : duration !== null && duration > 0 ? startMs + duration * 1000 : Number.NaN;
  return {
    id: eventId,
    title,
    category: clean(raw.category, 30),
    subCategory: maybe(raw.subCategory),
    eventType: maybe(raw.eventType, 40),
    startMs,
    endMs,
    isAllDay: raw.isAllDay === true,
    isEventWindow: raw.isEventWindow === true,
    durationSeconds: duration !== null && duration >= 0 ? duration : null,
    notes: clean(raw.notes, 500),
    locations: rows(raw.locations).slice(0, 10).flatMap((place) => readPlace(place) ?? []),
    expenses: readExpenses(raw.expenses),
    recurrence: readRecurrence(raw.recurrence),
  };
}

function readOngoing(raw: Raw): Ongoing | null {
  const rowId = id(raw.id);
  const title = clean(raw.title, 200);
  if (!rowId || !title) return null;
  const left = num(raw.daysLeft);
  return { id: rowId, title, game: maybe(raw.game), eventType: maybe(raw.eventType, 40), startMs: time(raw.start), endMs: time(raw.end), daysLeft: left === null ? null : Math.round(left) };
}

function readPity(raw: Raw): Pity | null {
  const rowId = id(raw.id);
  const game = clean(raw.game, 80);
  if (!rowId || !game) return null;
  const count = (value: unknown) => {
    const n = num(value);
    return n === null ? null : Math.round(n);
  };
  return {
    id: rowId,
    game,
    name: clean(raw.name, 80) || "Banner",
    presetKey: maybe(raw.presetKey, 60),
    currentPity: count(raw.currentPity),
    hardPity: count(raw.hardPity),
    softPity: count(raw.softPity),
    isGuaranteed: typeof raw.isGuaranteed === "boolean" ? raw.isGuaranteed : null,
    guaranteeKind: maybe(raw.guaranteeKind, 40),
    lifetimePulls: count(raw.lifetimePulls),
    updatedAt: Number.isFinite(time(raw.updatedAt)) ? (raw.updatedAt as string) : null,
  };
}

function readRule(raw: Raw): Rule | null {
  const ruleId = id(raw.ruleId ?? raw.id);
  if (!ruleId) return null;
  return {
    ruleId,
    entryId: id(raw.entryId) || null,
    title: clean(raw.title, 200) || "(no title)",
    triggerKind: maybe(raw.triggerKind, 40),
    fireHint: maybe(raw.fireHint, 120),
    isActive: raw.isActive !== false,
  };
}

/** The file's text as a snapshot. Throws plain words for a newer format or text that isn't one. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new LifeosRefused(SNAPSHOT_WORDS.unreadable);
  }
  const top = record(raw);
  if (!top) throw new LifeosRefused(SNAPSHOT_WORDS.unreadable);
  const version = top.schemaVersion;
  if (typeof version === "number" && version > SCHEMA_VERSION) throw new LifeosRefused(SNAPSHOT_WORDS.newer);
  if (version !== SCHEMA_VERSION) throw new LifeosRefused(SNAPSHOT_WORDS.unreadable);
  const exportedMs = time(top.exportedAt);
  const { enums, fromFile } = readEnums(top.enums);
  return {
    exportedAt: Number.isFinite(exportedMs) ? new Date(exportedMs).toISOString().replace(/\.000Z$/, "Z") : null,
    exportedMs,
    events: rows(top.events).flatMap((row) => readEvent(row) ?? []).sort((a, b) => a.startMs - b.startMs),
    ongoing: rows(top.ongoing).flatMap((row) => readOngoing(row) ?? []),
    pity: rows(top.pity).flatMap((row) => readPity(row) ?? []),
    notifications: rows(top.notifications).flatMap((row) => readRule(row) ?? []),
    enums,
    enumsFromFile: fromFile,
  };
}

/** Over a week old (or of no known age). */
export const isStale = (snapshot: Pick<Snapshot, "exportedMs">, nowMs: number) => !Number.isFinite(snapshot.exportedMs) || nowMs - snapshot.exportedMs > STALE_MS;

/** Letters and digits only, lower case: "In-game events" and "inGameEvents" compare the same. */
const squash = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** What people call the games, for her words and the owner's ("genshin", "star rail", "wuwa"). */
const GAME_NICKNAMES: Record<string, string> = {
  genshin: "Genshin Impact",
  gi: "Genshin Impact",
  genshinimpact: "Genshin Impact",
  starrail: "Honkai Star Rail",
  honkaistarrail: "Honkai Star Rail",
  hsr: "Honkai Star Rail",
  honkai: "Honkai Star Rail",
  wuwa: "Wuthering Waves",
  wutheringwaves: "Wuthering Waves",
  wuthering: "Wuthering Waves",
};
/** What people call event types ("in-game event" is `inGameEvents`). */
const TYPE_NICKNAMES: Record<string, string> = {
  ingameevent: "inGameEvents",
  daily: "dailies",
  weekly: "weeklies",
  weeklyboss: "weeklies",
  banner: "bannerWindow",
  banners: "bannerWindow",
  update: "updateRelease",
  patch: "updateRelease",
  version: "updateRelease",
  preload: "preInstall",
  stream: "livestream",
  specialprogram: "livestream",
  battlepass: "battlePass",
  endgame: "endgameContent",
  mainquest: "mainQuestline",
  archonquest: "mainQuestline",
  worldquest: "worldQuests",
  farming: "materialFarming",
  exploration: "mapExploration",
  shop: "shopReset",
  collab: "irlTieIn",
};

/**
 * Her value as one of `allowed`: exact, else by letters and digits in any case, else by a nickname (games and
 * event types), else a trailing "s" either way. Null when it's none of them.
 */
export function matchEnum(value: string, allowed: readonly string[], nicknames?: "games" | "types"): string | null {
  const exact = allowed.find((entry) => entry === value);
  if (exact) return exact;
  const key = squash(value);
  if (!key) return null;
  const found = allowed.find((entry) => squash(entry) === key) ?? allowed.find((entry) => squash(entry) === `${key}s` || `${squash(entry)}s` === key);
  if (found) return found;
  const nick = nicknames === "games" ? GAME_NICKNAMES[key] : nicknames === "types" ? TYPE_NICKNAMES[key] : undefined;
  return nick && allowed.includes(nick) ? nick : null;
}

/** "inGameEvents" → "in-game event", "mainQuestline" → "main questline": how a type is said aloud. */
export function typeWords(eventType: string): string {
  if (eventType === "inGameEvents") return "in-game event";
  if (eventType === "irlTieIn") return "IRL tie-in";
  return eventType.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
}

/*
 * Short refs (8 Dec: she read two event UUIDs aloud). Reads give each event a `ref`, the shortest start of its
 * id (at least REF_MIN characters, lower case) that no other event's id in the snapshot starts with, and
 * edit_event takes it back: an exact id first, else the one event whose id starts with it. A ref that two
 * events' ids start with is refused, never guessed, and so is one shorter than any ref given out.
 */
export const REF_MIN = 6;
const refsKept = new WeakMap<readonly LifeEvent[], Map<string, string>>();

/** Each event's ref in this list, by its id (ids sorted, so each is compared with its two neighbours only). */
export function refsOf(events: readonly LifeEvent[]): Map<string, string> {
  const kept = refsKept.get(events);
  if (kept) return kept;
  const ids = [...new Set(events.map((event) => event.id.toLowerCase()))].sort();
  const shared = (a: string | undefined, b: string) => {
    if (a === undefined) return 0;
    let length = 0;
    while (length < a.length && length < b.length && a[length] === b[length]) length += 1;
    return length;
  };
  const byId = new Map<string, string>();
  ids.forEach((id, index) => {
    const length = Math.min(id.length, Math.max(REF_MIN, Math.max(shared(ids[index - 1], id), shared(ids[index + 1], id)) + 1));
    byId.set(id, id.slice(0, length));
  });
  const refs = new Map<string, string>();
  for (const event of events) refs.set(event.id, byId.get(event.id.toLowerCase())!);
  refsKept.set(events, refs);
  return refs;
}

export const refOf = (events: readonly LifeEvent[], event: LifeEvent): string => refsOf(events).get(event.id) ?? event.id.toLowerCase();

/** The one event a ref names: `found`, else `none` or `ambiguous` (more than one id starts with it). */
export function findByRef(events: readonly LifeEvent[], ref: string): { found: LifeEvent } | { none: true } | { ambiguous: number } {
  const wanted = ref.trim().replace(/^#/, "").toLowerCase();
  if (!wanted) return { none: true };
  const exact = events.filter((event) => event.id.toLowerCase() === wanted);
  if (exact.length === 1) return { found: exact[0]! };
  if (exact.length > 1) return { ambiguous: exact.length };
  if (wanted.length < REF_MIN) return { none: true };
  const starts = events.filter((event) => event.id.toLowerCase().startsWith(wanted));
  if (starts.length === 1) return { found: starts[0]! };
  return starts.length ? { ambiguous: starts.length } : { none: true };
}
