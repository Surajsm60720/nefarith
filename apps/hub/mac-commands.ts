import { appNicknames, matchApp, viewNamed, type ArrangeLayout, type MacAction, type WindowArrangement, type WindowOp } from "./app-actions.ts";
import { readSystem, type SystemOp } from "./system-controls.ts";

/**
 * Clear commands for apps and windows on the Mac, read straight from the
 * owner's newest message ("open Chrome", "minimise TextEdit", "put Safari on
 * the left half"). The hub carries these out itself before she answers: on
 * 4 Dec Yuri copied an earlier "I can't open other apps" from the chat instead
 * of calling open_app, and a prompt nudge couldn't stop that.
 *
 * Only a whole sentence shaped like a command counts, and only when what it
 * names is an installed app (matched strictly), this app's own window, or "this
 * window". Everyday speech ("open up to you", "I'll close the deal", "start a
 * story") never fires. Her own tools (open_app, control_window) stay for
 * anything less clear.
 */

const CAST = "nef|nefarith|yuri|ellie|capella|amy|amethyst|sunny|sonora";
const LEAD = [
  /^(?:hey|hi|hello|ok(?:ay)?|so|um+|uh+|er+|ah+|right|alright|well|now|and|also|then|oh|yeah|yes|anyway|anyways|like)\b[\s,.!]*/,
  /^(?:once again|one more time|once more)\b[\s,]+(?=\S)/,
  new RegExp(String.raw`^(?:${CAST})\b[\s,.!]*`),
  /^(?:can|could|would|will) you(?: please)?(?: (?:go ahead and|just|quickly|maybe))?\s+/,
  /^(?:please|kindly)\s+/,
  /^(?:i(?:'d| would) like you to|i want you to|i need you to|you can)\s+/,
  /^(?:go ahead and|just|quickly)\s+/,
  /^(?:try (?:to|and)|please try to|maybe)\s+/,
];
const TRAIL = /[\s,]*\b(?:for me|please|now|then|right now|real quick|quickly|thanks|thank you|if you can|if you could|if you don't mind|for a second|for a sec)\s*$/;

/** "try opening Discord" → "open Discord": the verb after "try", as a command. */
const GERUNDS: Record<string, string> = {
  opening: "open", launching: "launch", starting: "start", closing: "close", quitting: "quit", killing: "kill",
  minimising: "minimise", minimizing: "minimize", maximising: "maximise", maximizing: "maximize", hiding: "hide",
  moving: "move", putting: "put", snapping: "snap", restoring: "restore", switching: "switch", bringing: "bring",
  making: "make", centring: "centre", centering: "center", resizing: "resize", getting: "get", firing: "fire",
  loading: "load", booting: "boot", running: "run", showing: "show", focusing: "focus", shrinking: "shrink",
  playing: "play", pausing: "pause", resuming: "resume", skipping: "skip", muting: "mute", unmuting: "unmute",
};
const TRY_GERUND = new RegExp(String.raw`^(?:try(?:ing)?|attempt)\s+(?:(force)[\s-]+)?(${Object.keys(GERUNDS).join("|")})\b`);

/** The sentence with the politeness around a command taken off: "Hey Yuri, can you open Chrome for me?" → "open chrome". */
export function commandCore(sentence: string): string {
  let text = sentence
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/[?!.。]+$/u, "")
    .trim()
    // 10 Dec: I asked, "Could you play the music or pause the music?" — their own ask, quoted.
    .replace(/^["“”'‘]+|["“”'’]+$/gu, "")
    .replace(/[?!.。]+$/u, "")
    .trim();
  for (let changed = true; changed; ) {
    changed = false;
    for (const lead of LEAD) {
      const next = text.replace(lead, "");
      if (next !== text) {
        text = next.trim();
        changed = true;
      }
    }
    const gerund = text.replace(TRY_GERUND, (_m, force: string | undefined, verb: string) => `${force ? "force " : ""}${GERUNDS[verb]}`);
    if (gerund !== text) {
      text = gerund;
      changed = true;
    }
    const next = text.replace(TRAIL, "").replace(/[,]+$/, "").trim();
    if (next !== text) {
      text = next;
      changed = true;
    }
  }
  return text;
}

/** Who a command is about. */
export type CommandTarget = { kind: "app"; name: string } | { kind: "front" } | { kind: "self" } | { kind: "recent" };

export type MacCommand =
  | { kind: "open_app"; name: string }
  /** "open Photoshop" with nothing by that name installed: she says so. */
  | { kind: "missing_app"; name: string }
  /** "do it again": the last commands in this chat, once more (run-turn.ts keeps them). */
  | { kind: "repeat" }
  /** Tile these apps' windows; none: the windows on screen now. */
  | { kind: "arrange"; apps: string[]; layout?: ArrangeLayout }
  | { kind: "window"; op: WindowOp; target: CommandTarget; arrangement?: WindowArrangement; width?: number; height?: number }
  /** Sound, screen and music (system-controls.ts): "turn it down", "pause the music", "what's playing?". */
  | { kind: "system"; op: SystemOp; level?: number };

/**
 * The window in front (the frontmost app that isn't Nefarith: the pill never takes focus).
 * 4 Dec: "minimize my current window" meant Orion, in front.
 */
const FRONT =
  /^(?:(?:my|the|this|that)\s+)?(?:(?:current|present|front|frontmost|active|open|top|focused)\s+)?(?:window|app|application)(?:\s+(?:in front|on top|i'?m (?:in|on|using)))?$|^(?:the\s+)?(?:window|app) (?:in front|on top)$|^whatever(?:'s| is) (?:in front|on top|open)$|^(?:the|my|this)\s+browser$/;
const SELF = /^(?:the\s+)?nefarith(?:\s+(?:window|app))?$|^(?:your|our)\s+(?:own\s+)?(?:window|app)$|^yourself$/;

/**
 * "it", "that", "the window": the app this message named (or the one before in it), else the one
 * the last app command in this chat was about, else the window in front. 4 Dec: "Can you try to
 * maximize it?" right after "open Safari" did nothing.
 */
const PRONOUN =
  /^(?:it|that|this|that one|this one|that app|this app|that window|this window|the window|its window|the app|(?:the )?same(?: one| app| window| thing)?|that same (?:one|app|window)|the one|it again)$/;
/** Ops a bare "it" may do to the window in front with nothing named or recent: never quit, close or hide. */
const GENTLE: WindowOp[] = ["minimize", "maximize", "fullscreen", "move", "resize", "focus"];

/** What "it" last meant in this chat: an app, or whatever app was in front then (the Mac remembers which). */
export type RecentTarget = { app: string } | { front: true };

/** What "it" means while reading one message. */
type Context = { mentions: Mention[]; text: string; current?: string; recent?: RecentTarget; at: number };

/** An installed app named in the message, and where. */
type Mention = { app: string; at: number; end: number };

/** Vendors whose name can be left off ("Chrome" for Google Chrome). */
const VENDORS = new Set(["google", "microsoft", "adobe", "mozilla", "apple", "jetbrains", "affinity"]);
/** Words too ordinary to stand for an app on their own. */
const ORDINARY = new Set(["word", "code", "teams", "music", "photos", "mail", "maps", "news", "home", "books", "edge", "one", "remote", "drive", "meet"]);

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The ways the owner may say an app's name: in full, without its vendor, or by its initials ("vs code"). */
function appAliases(app: string): string[] {
  const words = app.toLowerCase().replace(/\.app$/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
  if (!words.length) return [];
  const out = new Set([words.join(" ")]);
  if (words.length > 1) out.add(words.join(""));
  // "TextEdit" heard as "text edit" (5 Dec: "Put text edit, calculator, and notes side by side" left TextEdit out).
  const humps = app.replace(/\.app$/, "").replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  if (humps.split(" ").length > words.length && humps.split(" ").every((word) => word.length > 1)) out.add(humps);
  if (words.length > 1 && VENDORS.has(words[0]!)) {
    const rest = words.slice(1).join(" ");
    if (!ORDINARY.has(rest)) out.add(rest);
  }
  for (const nick of appNicknames(app)) out.add(nick);
  if (words.length > 2) {
    // "visual studio code" → "vs code".
    out.add(`${words.slice(0, -1).map((word) => word[0]).join("")} ${words.at(-1)}`);
  }
  return [...out];
}

/**
 * Each app's names as patterns, built once per app name: every turn reads the
 * owner's words against every installed app (about a hundred), and building
 * the patterns afresh took most of a turn's local work. Null for an app that
 * is one of this app's own screens.
 */
const aliasPatterns = new Map<string, { alias: string; first: string; re: RegExp }[] | null>();
const ALIAS_PATTERNS_MAX = 2000;

function patternsFor(app: string) {
  let patterns = aliasPatterns.get(app);
  if (patterns !== undefined) return patterns;
  patterns = viewNamed(app.toLowerCase())
    ? null
    : appAliases(app).map((alias) => ({
        alias,
        first: alias.split(" ")[0]!,
        re: new RegExp(String.raw`(?<![\p{L}\p{N}])${alias.split(" ").map(escaped).join(String.raw`[^\p{L}\p{N}]+`)}(?![\p{L}\p{N}])`, "gu"),
      }));
  if (aliasPatterns.size >= ALIAS_PATTERNS_MAX) aliasPatterns.clear();
  aliasPatterns.set(app, patterns);
  return patterns;
}

/** Every installed app the text names, in order. "Orion browser" names Orion. */
function appMentions(text: string, apps: string[]): Mention[] {
  const lower = text.toLowerCase().replace(/[’]/g, "'");
  const found: Mention[] = [];
  for (const app of apps) {
    for (const { alias, first, re } of patternsFor(app) ?? []) {
      // The alias's first word, as written, must be in the text for the pattern to match.
      if (!lower.includes(first)) continue;
      for (const m of lower.matchAll(re)) {
        // "my notes", "the notes tab": this app's own Notes, not Apple's.
        if (viewNamed(lower.slice(Math.max(0, m.index! - 12), m.index! + m[0].length + 9)) === "notes" && alias === "notes") continue;
        found.push({ app, at: m.index!, end: m.index! + m[0].length });
      }
    }
  }
  // A longer name wins where two overlap ("google chrome" over "chrome").
  found.sort((a, b) => a.at - b.at || b.end - a.end);
  const kept: Mention[] = [];
  for (const mention of found) if (!kept.some((other) => mention.at < other.end && other.at < mention.end)) kept.push(mention);
  return kept;
}

/** Installed apps the message names ("textedit", "google chrome", "chrome", "vs code"), in order, once each. */
export function appsNamed(text: string, apps: string[]): string[] {
  return [...new Set(appMentions(text, apps).map((mention) => mention.app))];
}

/**
 * The app named last before `at`, unless two were named together just there ("Safari and Notes
 * are open, close it": which one?). 4 Dec: "It was Orion browser… Can you maximize the same?"
 */
function namedBefore(context: Context): string | null | undefined {
  const before = context.mentions.filter((mention) => mention.end <= context.at);
  const last = before.at(-1);
  if (!last) return undefined;
  const other = before.findLast((mention) => mention.app !== last.app);
  if (other && /^\s*(?:,|and|or|&|,\s*and|,\s*or)\s*$/i.test(context.text.slice(other.end, last.at))) return null;
  return last.app;
}

/** What a command's object names, or null: an installed app (strictly), this app, or the front window. */
function target(words: string, apps: string[], context: Context = NO_CONTEXT, op?: WindowOp): CommandTarget | null {
  const whole = words.trim();
  const said = whole.replace(/^(?:the|my)\s+/, "").trim();
  if (!said) return null;
  if (PRONOUN.test(whole) || PRONOUN.test(said)) {
    if (context.current) return { kind: "app", name: context.current };
    const named = namedBefore(context);
    if (named) return { kind: "app", name: named };
    if (named === null) return op && GENTLE.includes(op) ? { kind: "front" } : null;
    if (context.recent) return "app" in context.recent ? { kind: "app", name: context.recent.app } : { kind: "recent" };
    // "close this window" is plain enough to mean the one in front; a bare "close it" could be anything.
    return (op && GENTLE.includes(op)) || /\b(?:window|app)$/.test(said) ? { kind: "front" } : null;
  }
  if (SELF.test(whole) || SELF.test(said)) return { kind: "self" };
  if (FRONT.test(whole) || FRONT.test(said)) return { kind: "front" };
  // "the reminders", "my settings" are this app's own screens (open_view), not Apple's apps,
  // unless they say so ("the Reminders app", "System Settings").
  if (viewNamed(said) && !/\b(?:app|application|apple|system|mac)\b/.test(said)) return null;
  // "my notes", "the notes tab" are this app's Notes; "Notes", "the Notes app" stay Apple's.
  if (viewNamed(whole) === "notes") return null;
  const bare = said.replace(/\s+(?:window|windows|app|application|browser)$/, "").trim();
  // "Apple Notes", "apple music": Apple's own app under its plain name.
  const name = matchApp(bare, apps, { strict: true }) ?? (/^apple\s+\S/.test(bare) ? matchApp(bare.replace(/^apple\s+/, ""), apps, { strict: true }) : null);
  return name ? { kind: "app", name } : null;
}

const NO_CONTEXT: Context = { mentions: [], text: "", at: 0 };

type Rule = { re: RegExp; build: (m: RegExpMatchArray, apps: string[], context: Context, original: string) => MacCommand | null };

const windowOn = (op: WindowOp, extra: Partial<Extract<MacCommand, { kind: "window" }>> = {}) =>
  (m: RegExpMatchArray, apps: string[], context: Context = NO_CONTEXT): MacCommand | null => {
    const who = target(m[1]!, apps, context, op);
    return who ? { kind: "window", op, target: who, ...extra } : null;
  };

/** "Photoshop" as they said it: a capitalised name of a word or three, not a screen or "it". */
function missingName(words: string, original: string): string | null {
  const said = words.trim().replace(/^(?:the|my)\s+/, "").replace(/\s+(?:app|application)$/, "").trim();
  if (!said || said.split(/\s+/).length > 3 || PRONOUN.test(said) || FRONT.test(said) || viewNamed(said)) return null;
  const written = original.match(new RegExp(String.raw`\b(${said.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")})\b`, "i"))?.[1];
  return written && /^\p{Lu}/u.test(written) ? written : null;
}

const FULL = String.raw`full[\s-]?screen`;
const SIDE = String.raw`(?:on|to|onto|into|at|over to)\s+(?:the\s+)?(left|right)(?:\s+(?:half|side|hand side))?(?:\s+of\s+(?:the|my)\s+screen)?`;

const RULES: Rule[] = [
  // Opening: "open Chrome", "launch Notes", "start Music", "bring up Safari".
  // "do it again", "try that once more": the last commands in this chat.
  { re: /^(?:(?:do|try)\s+(?:it|that|this|the same)(?:\s+(?:again|once more|one more time))|again|once more|one more time|same again)$/, build: () => ({ kind: "repeat" }) },
  // "get Discord up", "fire Spotify up", "I'd like Discord open".
  {
    re: /^(?:get|fire|boot|load|spin|start)\s+(.+?)\s+(?:up|open|going|running|started)$/,
    build: (m, apps) => {
      const who = target(m[1]!, apps);
      return who?.kind === "app" ? { kind: "open_app", name: who.name } : null;
    },
  },
  {
    re: /^(?:i'?d like|i would like|i want|i need|i'd love|let's have|let's get)\s+(.+?)\s+(?:open|opened|up|running|launched)$/,
    build: (m, apps) => {
      const who = target(m[1]!, apps);
      return who?.kind === "app" ? { kind: "open_app", name: who.name } : null;
    },
  },
  {
    re: /^(?:open(?: up)?|launch|start(?: up)?|fire up|boot up|spin up|bring up|pull up|load up|run)\s+(.+)$/,
    build: (m, apps, _context, original) => {
      const who = target(m[1]!, apps);
      if (who?.kind === "app") return { kind: "open_app", name: who.name };
      if (who || !/^(?:open|launch|fire up|boot up)\b/.test(m[0]!)) return null;
      const missing = missingName(m[1]!, original);
      return missing ? { kind: "missing_app", name: missing } : null;
    },
  },
  { re: /^(?:switch (?:over )?to|focus(?: on)?|bring)\s+(.+?)(?:\s+(?:to the front|forward|up front|back(?: up)?))?$/, build: windowOn("focus") },
  { re: /^(?:un-?minimi[sz]e|restore|show)\s+(.+?)(?:\s+again)?$/, build: windowOn("focus") },
  // 4 Dec: "force quit Chrome" ran a plain quit (or nothing), and Chrome stayed.
  { re: /^(?:force[\s-]?(?:quit|close|kill)|kill)\s+(.+)$/, build: windowOn("force_quit") },
  { re: /^(?:quit|exit|close out of|shut down)\s+(.+?)(?:\s+(?:completely|entirely|altogether))?$/, build: windowOn("quit") },
  { re: /^close\s+(.+?)\s+(?:completely|entirely|altogether)$/, build: windowOn("quit") },
  { re: /^close\s+(.+)$/, build: windowOn("close") },
  { re: /^(?:minimi[sz]e|shrink)\s+(.+?)(?:\s+down)?(?:\s+(?:to|in|into) the dock)?$/, build: windowOn("minimize") },
  { re: /^(?:send|put|tuck)\s+(.+?)\s+(?:away\s+)?(?:down\s+)?(?:to|in|into) the dock$/, build: windowOn("minimize") },
  { re: new RegExp(String.raw`^(?:make|put|turn|set)\s+(.+?)\s+(?:go\s+)?(?:in(?:to)?\s+)?${FULL}(?:\s+mode)?$`), build: windowOn("fullscreen") },
  { re: new RegExp(String.raw`^(?:go\s+)?${FULL}\s+(?:on\s+)?(.+)$`), build: windowOn("fullscreen") },
  { re: /^(?:maximi[sz]e|zoom|expand)\s+(.+)$/, build: windowOn("maximize") },
  { re: /^make\s+(.+?)\s+(?:as big as it goes|fill the screen|take up the (?:whole )?screen)$/, build: windowOn("maximize") },
  { re: /^hide\s+(.+)$/, build: windowOn("hide") },
  {
    re: new RegExp(String.raw`^(?:put|move|snap|drag|send|place|tile|stick|make|get|shift)\s+(.+?)\s+(?:go\s+)?${SIDE}$`),
    build: (m, apps, context) => windowOn("move", { arrangement: m[2] as WindowArrangement })(m, apps, context),
  },
  // "what about the right side?" after a move: the same window, the other half.
  {
    re: /^(?:what|how) about\s+(?:the\s+)?(left|right)(?:\s+(?:half|side|hand side))?(?:\s+(?:instead|now))?$/,
    build: (m, apps, context) => windowOn("move", { arrangement: m[1] as WindowArrangement })(["", "it"] as unknown as RegExpMatchArray, apps, context),
  },
  { re: /^(?:centre|center)\s+(.+)$/, build: windowOn("move", { arrangement: "center" }) },
  { re: /^(?:put|move)\s+(.+?)\s+(?:in|to|into) the (?:middle|centre|center)(?: of the screen)?$/, build: windowOn("move", { arrangement: "center" }) },
  {
    re: /^(?:resize|make|set|size)\s+(.+?)\s+(?:to\s+)?(\d{3,4})\s*(?:by|x|×)\s*(\d{3,4})(?:\s*(?:pixels|px))?$/,
    build: (m, apps, context) => windowOn("resize", { width: Number(m[2]), height: Number(m[3]) })(m, apps, context),
  },
];

/**
 * Every clear app or window command in the owner's message, in order ("open Safari, put it on
 * the right side, maximise it and then quit it" is four). `apps` is what's installed
 * (`installedApps`); with none known, nothing fires. `recent`: what the last app or window
 * action in this chat was about, for "it" when the message names no app before it.
 */
export function parseMacCommands(text: string, apps: string[], options: MacCommandOptions = {}): MacCommand[] {
  // With no apps known (or app control off), only sound, screen and music commands can be read.
  if (!apps.length) return options.system ? systemOnly(text, options.music, options.playing) : [];
  const recent = options.recent ?? (options.recentApp ? { app: options.recentApp } : undefined);
  const context: Context = { mentions: appMentions(text, apps), text: text.toLowerCase().replace(/[’]/g, "'"), recent, at: 0 };
  const commands: MacCommand[] = [];
  /** Apps this message opened or acted on, in order: "open A, B and C and arrange them". */
  const touched: string[] = [];
  const touch = (name: string) => touched.includes(name) || touched.push(name);
  // A short answer to her offer of layouts ("the latter option", "side by side, please").
  // Only an answer: naming apps makes it a new ask (5 Dec: "Put Calculator and Chess side by side" re-tiled the last three).
  const chosen = (options.recentGroup?.length ?? 0) >= 2 && !context.mentions.length ? layoutChoice(text, options.offer) : null;
  if (chosen) return [{ kind: "arrange", apps: (options.recentGroup ?? []).slice(0, 6), layout: chosen }];
  for (const sentence of pieces(text, /(?<=[.!?。])\s+|\n+/gu, 0)) {
    let previous: MacCommand | null = null;
    // Clauses: commas, "and", "then", "and then".
    for (const { raw, at } of pieces(sentence.raw, /\s*,\s*(?:and then|and|then)?\s*|\s+(?:and then|and|then)\s+/giu, sentence.at)) {
      const core = commandCore(raw);
      if (!core) continue;
      context.at = at;
      const system = options.system ? readSystem(core, { music: options.music, playing: options.playing }) : null;
      if (system) {
        commands.push({ kind: "system", op: system.op, ...(system.level != null ? { level: system.level } : {}) });
        previous = null;
        continue;
      }
      // "…and arrange them so I can see them all": the rest of the sentence is the arrangement.
      const rest = text.slice(at, sentence.at + sentence.raw.length);
      if (arrangeClause(core, rest, apps)) {
        const command = readArrange(rest, apps, touched, options.recentGroup ?? []);
        if (command) commands.push(command);
        break;
      }
      let command = readOne(core, apps, context, raw);
      // "open Discord, Spotify and Octave": a bare name takes the verb before it.
      if (!command && previous) command = sameVerb(previous, core, apps, raw);
      if (!command) continue;
      commands.push(command);
      previous = command;
      // "…and put it on the left": "it" is the app just named.
      if (command.kind === "open_app") {
        context.current = command.name;
        touch(command.name);
      } else if (command.kind === "window" && command.target.kind === "app") {
        context.current = command.target.name;
        touch(command.target.name);
      }
    }
  }
  // "do it again" stands alone: next to other commands it's those.
  const repeat = commands.filter((command) => command.kind === "repeat");
  return repeat.length && repeat.length < commands.length ? commands.filter((command) => command.kind !== "repeat") : commands.slice(0, repeat.length ? 1 : undefined);
}

export type MacCommandOptions = {
  /** "Sound, screen and music" is on: read those commands too (system-controls.ts). */
  system?: boolean;
  /** Music is playing on the Mac, or this chat was just about it: bare "next one", "resume", "it's too loud" count. */
  music?: boolean;
  /** The Mac last said music is playing: "play or pause the music" pauses it, else plays. */
  playing?: boolean;
  recentApp?: string;
  recent?: RecentTarget;
  /** The apps of the last turn in this chat that acted on apps: "arrange them" means these. */
  recentGroup?: string[];
  /** Her reply just before this message: "the latter option" picks from the layouts it offered. */
  offer?: string;
};

/** Only the sound, screen and music commands in a message, clause by clause. */
function systemOnly(text: string, music = false, playing = false): MacCommand[] {
  const out: MacCommand[] = [];
  for (const sentence of pieces(text, /(?<=[.!?。])\s+|\n+/gu, 0)) {
    for (const { raw } of pieces(sentence.raw, /\s*,\s*(?:and then|and|then)?\s*|\s+(?:and then|and|then)\s+/giu, sentence.at)) {
      const system = readSystem(commandCore(raw), { music, playing });
      if (system) out.push({ kind: "system", op: system.op, ...(system.level != null ? { level: system.level } : {}) });
    }
  }
  return out;
}

/** Text split by `re`, each piece with where it starts in the whole message. */
function pieces(text: string, re: RegExp, base: number): { raw: string; at: number }[] {
  const out: { raw: string; at: number }[] = [];
  let from = 0;
  for (const m of text.matchAll(re)) {
    out.push({ raw: text.slice(from, m.index), at: base + from });
    from = m.index! + m[0].length;
  }
  out.push({ raw: text.slice(from), at: base + from });
  return out;
}

/** The previous command again for a clause that's only an app's name ("…, Spotify and Octave"). */
function sameVerb(previous: MacCommand, core: string, apps: string[], original: string): MacCommand | null {
  if (previous.kind !== "open_app" && previous.kind !== "missing_app" && !(previous.kind === "window" && previous.target.kind === "app")) return null;
  if (PRONOUN.test(core) || core.split(/\s+/).length > 4) return null;
  const name = matchApp(core.replace(/^(?:the|my)\s+/, "").replace(/\s+(?:app|application|browser)$/, ""), apps, { strict: true });
  if (previous.kind === "window") return name ? { ...previous, target: { kind: "app", name } } : null;
  if (name) return { kind: "open_app", name };
  // Only a name on its own ("…, Octave"): "open Notes, I like Music" names nothing missing.
  if (core.split(/\s+/).length > 2) return null;
  const missing = missingName(core, original);
  return missing && missing.split(/\s+/).every((word) => /^\p{Lu}/u.test(word)) ? { kind: "missing_app", name: missing } : null;
}

/*
 * Layouts named in words, in the order they come. 5 Dec: she offered "side by side, or one on the
 * left and two stacked on the right?" and "the latter option" ran nothing.
 */
const LAYOUT_WORDS: [ArrangeLayout, RegExp][] = [
  ["main_left", /stacked (?:up )?on the right|\bon the left(?: half| side)?,? (?:and|with) (?:the )?(?:other|others|rest|two|three|both)\b[^.?!]*\bright\b|\bleft (?:main|big)\b|\bbig one on the left\b/],
  ["main_right", /stacked (?:up )?on the left|\bon the right(?: half| side)?,? (?:and|with) (?:the )?(?:other|others|rest|two|three|both)\b[^.?!]*\bleft\b|\bright (?:main|big)\b|\bbig one on the right\b/],
  ["columns", /side[\s-]by[\s-]side|\bin columns\b|\bcolumns\b|next to each other|\bin a row\b|\bthirds\b|\bvertical split\b/],
  ["rows", /top and bottom|one above the other|on top of each other|stacked vertically|\bin rows\b|\brows\b|horizontal split/],
  ["grid", /\bgrid\b|\b2\s*(?:x|by|×)\s*2\b|two by two|four corners|\bquarters\b|\bquadrants\b/],
];

export function layoutsIn(text: string): ArrangeLayout[] {
  const lower = text.toLowerCase().replace(/[’]/g, "'");
  return LAYOUT_WORDS.flatMap(([layout, re]) => {
    const at = lower.search(re);
    return at >= 0 ? [{ layout, at }] : [];
  })
    .sort((a, b) => a.at - b.at)
    .map((found) => found.layout);
}

/** A clause that asks for windows to be arranged, not just mentions a layout. */
const ARRANGE_VERB = /^(?:re-?arrange|arrange|tile|lay (?:\w+ )?out|organi[sz]e|split (?:the |my )?screen|set (?:them|these|those) up)\b/;
const PLURAL = /\b(?:them|these|those|they|all|both|everything|the (?:windows|apps)|all (?:two|three|four|of them))\b/;
/** Words that put it on the screen ("arrange my windows"), not in a diary. */
const ON_SCREEN = /\b(?:windows?|apps|screen|desktop)\b/;
/** "set them up later": not now, so not a command. */
const DEFERRED = /\b(?:later|tomorrow|tonight|another time|some other time|next (?:time|week)|in a (?:bit|while|minute)|when i'?m (?:back|done|ready))\b/;
/** "arrange a meeting", "organise my week": an arrange verb with something other than windows. */
const OTHER_OBJECT = /^(?:re-?arrange|arrange|tile|organi[sz]e|lay out|set up)\s+(?:(?:a|an)\s|(?:the|my|our|some|your)\s+(?!(?:\w+\s+)?(?:windows?|apps?|screen|desktop)\b))/;
function arrangeClause(core: string, rest: string, apps: string[]): boolean {
  const about = commandCore(rest);
  if (DEFERRED.test(about)) return false;
  // "organise my week" isn't about windows: it names them, two apps, or a layout.
  const windowsMeant = PLURAL.test(about) || ON_SCREEN.test(about) || layoutsIn(about).length > 0 || appsNamed(about, apps).length >= 2;
  if (ARRANGE_VERB.test(core)) return windowsMeant && !OTHER_OBJECT.test(core);
  if (/^(?:put|place|set|get|have|make|show|lay|move)\b/.test(core) && layoutsIn(about).length && (PLURAL.test(about) || appsNamed(about, apps).length >= 2)) return true;
  // "put them so I can see them all": only after a verb that places them ("put the kids to bed so I can see them all" isn't).
  if (/^(?:put|place|lay|set|get|have|move|position|show|arrange|tile)\s+(?:them|these|those|all of them|all|both|everything|the (?:windows|apps))\b.*\bso (?:that )?i can see (?:them|these|those|all|both|everything)\b/.test(core)) return true;
  // "they're not tiled yet", "they aren't side by side": ends there, or says how or "yet".
  const not = core.match(/^(?:they(?:'re| are)|those are|these are|they aren't|those aren't|these aren't)\s+(?:still\s+)?(?:not\s+)?(?:tiled|arranged|side by side)\b(.*)$/);
  if (!not || !/(?:'re| are)\s+(?:still\s+)?not\b|aren't/.test(core)) return false;
  const after = not[1]!.trim();
  return !after || /^(?:yet|still|properly)\b/.test(after) || layoutsIn(after).length > 0;
}

/** The arrangement a clause asks for: the apps it names (two or more), else this message's, else the last turn's. */
function readArrange(rest: string, apps: string[], touched: string[], recentGroup: string[]): MacCommand | null {
  const named = appsNamed(rest, apps);
  const layout = layoutsIn(rest)[0];
  const chosen = named.length >= 2 ? named : touched.length >= 2 ? touched : recentGroup.length >= 2 ? recentGroup : named.length === 1 ? null : [];
  // With none known, everything on screen: only when they say windows or the screen ("they're not arranged by date" isn't).
  if (!chosen || (!chosen.length && !ON_SCREEN.test(rest.toLowerCase()))) return null;
  return { kind: "arrange", apps: chosen.slice(0, 6), ...(layout ? { layout } : {}) };
}

/** "the latter option", "the first one", "side by side please", "yes, do that": a pick from the layouts she offered. */
function layoutChoice(text: string, offer?: string): ArrangeLayout | null {
  if (!offer) return null;
  // An offer asks ("…, or stacked on the right?") or lists options; "They're side by side now." offers nothing.
  const offers = offer.includes("?") || /\b(?:option|options|one:|two:|either)\b/i.test(offer);
  const offered = offers && /\b(?:windows?|tile|tiled|tiling|arrange|stack(?:ed)?|screen|half|halves|layout)\b/i.test(offer) ? layoutsIn(offer) : [];
  if (!offered.length) return null;
  // A question ("what was the first thing you said?") or a no ("not the latter") picks nothing.
  if (/[?？]\s*$/.test(text.trim())) return null;
  const said = commandCore(text).replace(/[,.!]+/g, " ").replace(/\s+/g, " ").trim();
  if (!said || said.split(" ").length > 6 || /\b(?:no|not|nah|nope|don't|never|neither|nor|hate|ugly|worse|instead of)\b/.test(said)) return null;
  const named = layoutsIn(said);
  if (named.length === 1) return named[0]!;
  // The whole message is the pick: "the latter", "first one please", "the second option", "option b".
  const LEAD = String.raw`^(?:(?:yes|yeah|ok(?:ay)?|sure|hmm+|um+)\s+)?(?:(?:let's (?:do|go with)|go with|i'll (?:take|go with)|i'd like|i want|do|take|try)\s+)?(?:the\s+)?`;
  const TAIL = String.raw`(?:\s+(?:one|option|layout|choice|way))?(?:\s+(?:sounds good|works|is good|is fine|it is|then))?$`;
  if (new RegExp(`${LEAD}(?:latter|second|2nd)${TAIL}`).test(said) || new RegExp(`${LEAD}option (?:two|2|b)${TAIL}`).test(said)) return offered.length >= 2 ? offered.at(-1)! : null;
  if (new RegExp(`${LEAD}(?:former|first|1st)${TAIL}`).test(said) || new RegExp(`${LEAD}option (?:one|1|a)${TAIL}`).test(said)) return offered[0]!;
  // One layout offered ("Want them side by side?"): a plain yes takes it.
  if (offered.length === 1 && /^(?:yes|yeah|yep|sure|ok(?:ay)?|please|do it|do that|go ahead|sounds good|that works|perfect)\b/.test(said)) return offered[0]!;
  return null;
}

function readOne(core: string, apps: string[], context: Context, original: string): MacCommand | null {
  if (!core || core.length > 120) return null;
  for (const rule of RULES) {
    const m = core.match(rule.re);
    if (!m) continue;
    const command = rule.build(m, apps, context, original);
    if (!command) continue;
    // Nefarith doesn't quit itself mid-conversation.
    if (command.kind === "window" && command.target.kind === "self" && command.op === "quit") return null;
    return command;
  }
  return null;
}

/** The first command in the message, or null. */
export function parseMacCommand(text: string, apps: string[], options: MacCommandOptions = {}): MacCommand | null {
  return parseMacCommands(text, apps, options)[0] ?? null;
}

/** The app a command or action is about, for "it" next time. */
export function appOf(action: MacAction): string | undefined {
  if (action.type === "arrange" || action.type === "system") return undefined;
  return action.type === "open_app" ? action.name : action.target === "app" ? action.app : undefined;
}

/** The action event the page or native talk carries out. */
export function commandAction(command: MacCommand): MacAction | null {
  if (command.kind === "missing_app" || command.kind === "repeat") return null;
  if (command.kind === "arrange") return { type: "arrange", apps: command.apps, ...(command.layout ? { layout: command.layout } : {}) };
  if (command.kind === "system") return { type: "system", op: command.op, ...(command.level != null ? { level: command.level } : {}) };
  if (command.kind === "open_app") return { type: "open_app", name: command.name };
  const { op, target: who, arrangement, width, height } = command;
  return {
    type: "window",
    op,
    target: who.kind,
    ...(who.kind === "app" ? { app: who.name } : {}),
    ...(arrangement ? { arrangement } : {}),
    ...(width && height ? { width, height } : {}),
  };
}
