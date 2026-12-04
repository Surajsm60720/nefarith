import { appNicknames, matchApp, viewNamed, type MacAction, type WindowArrangement, type WindowOp } from "./app-actions.ts";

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
  /^(?:hey|hi|hello|ok(?:ay)?|so|um+|uh+|er+|ah+|right|alright|well|now|and|also|then|oh|yeah|yes)\b[\s,.!]*/,
  /^(?:once again|one more time|once more)\b[\s,]+(?=\S)/,
  new RegExp(String.raw`^(?:${CAST})\b[\s,.!]*`),
  /^(?:can|could|would|will) you(?: please)?(?: (?:go ahead and|just|quickly|maybe))?\s+/,
  /^(?:please|kindly)\s+/,
  /^(?:i(?:'d| would) like you to|i want you to|i need you to|you can)\s+/,
  /^(?:go ahead and|just|quickly)\s+/,
  /^(?:try (?:to|and)|please try to|maybe)\s+/,
];
const TRAIL = /[\s,]*(?:for me|please|now|then|right now|real quick|quickly|thanks|thank you|if you can|if you could|if you don't mind|for a second|for a sec)\s*$/;

/** "try opening Discord" → "open Discord": the verb after "try", as a command. */
const GERUNDS: Record<string, string> = {
  opening: "open", launching: "launch", starting: "start", closing: "close", quitting: "quit", killing: "kill",
  minimising: "minimise", minimizing: "minimize", maximising: "maximise", maximizing: "maximize", hiding: "hide",
  moving: "move", putting: "put", snapping: "snap", restoring: "restore", switching: "switch", bringing: "bring",
  making: "make", centring: "centre", centering: "center", resizing: "resize", getting: "get", firing: "fire",
  loading: "load", booting: "boot", running: "run", showing: "show", focusing: "focus", shrinking: "shrink",
};
const TRY_GERUND = new RegExp(String.raw`^(?:try(?:ing)?|attempt)\s+(?:(force)[\s-]+)?(${Object.keys(GERUNDS).join("|")})\b`);

/** The sentence with the politeness around a command taken off: "Hey Yuri, can you open Chrome for me?" → "open chrome". */
export function commandCore(sentence: string): string {
  let text = sentence
    .toLowerCase()
    .replace(/[’]/g, "'")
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
  | { kind: "window"; op: WindowOp; target: CommandTarget; arrangement?: WindowArrangement; width?: number; height?: number };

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

/** Every installed app the text names, in order. "Orion browser" names Orion. */
function appMentions(text: string, apps: string[]): Mention[] {
  const lower = text.toLowerCase().replace(/[’]/g, "'");
  const found: Mention[] = [];
  for (const app of apps) {
    if (viewNamed(app.toLowerCase())) continue;
    for (const alias of appAliases(app)) {
      const re = new RegExp(String.raw`(?<![\p{L}\p{N}])${alias.split(" ").map(escaped).join(String.raw`[^\p{L}\p{N}]+`)}(?![\p{L}\p{N}])`, "gu");
      for (const m of lower.matchAll(re)) found.push({ app, at: m.index!, end: m.index! + m[0].length });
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
  const bare = said.replace(/\s+(?:window|windows|app|application|browser)$/, "").trim();
  const name = matchApp(bare, apps, { strict: true });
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
export function parseMacCommands(text: string, apps: string[], options: { recentApp?: string; recent?: RecentTarget } = {}): MacCommand[] {
  if (!apps.length) return [];
  const recent = options.recent ?? (options.recentApp ? { app: options.recentApp } : undefined);
  const context: Context = { mentions: appMentions(text, apps), text: text.toLowerCase().replace(/[’]/g, "'"), recent, at: 0 };
  const commands: MacCommand[] = [];
  // Sentences, then clauses: commas, "and", "then", "and then".
  const SPLIT = /(?<=[.!?。])\s+|\n+|\s*,\s*(?:and then|and|then)?\s*|\s+(?:and then|and|then)\s+/giu;
  let from = 0;
  const clauses: { raw: string; at: number }[] = [];
  for (const m of text.matchAll(SPLIT)) {
    clauses.push({ raw: text.slice(from, m.index), at: from });
    from = m.index! + m[0].length;
  }
  clauses.push({ raw: text.slice(from), at: from });
  for (const { raw, at } of clauses) {
    // "and the left half" is no clause, but "now" / "okay" leads are stripped by commandCore.
    const core = commandCore(raw);
    if (!core) continue;
    context.at = at;
    const command = readOne(core, apps, context, raw);
    if (!command) continue;
    commands.push(command);
    // "…and put it on the left": "it" is the app just named.
    if (command.kind === "open_app") context.current = command.name;
    else if (command.kind === "window" && command.target.kind === "app") context.current = command.target.name;
  }
  // "do it again" stands alone: next to other commands it's those.
  const repeat = commands.filter((command) => command.kind === "repeat");
  return repeat.length && repeat.length < commands.length ? commands.filter((command) => command.kind !== "repeat") : commands.slice(0, repeat.length ? 1 : undefined);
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
export function parseMacCommand(text: string, apps: string[], options: { recentApp?: string; recent?: RecentTarget } = {}): MacCommand | null {
  return parseMacCommands(text, apps, options)[0] ?? null;
}

/** The app a command or action is about, for "it" next time. */
export function appOf(action: MacAction): string | undefined {
  return action.type === "open_app" ? action.name : action.target === "app" ? action.app : undefined;
}

/** The action event the page or native talk carries out. */
export function commandAction(command: MacCommand): MacAction | null {
  if (command.kind === "missing_app" || command.kind === "repeat") return null;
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
