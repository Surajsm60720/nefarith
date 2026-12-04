import { matchApp, viewNamed, type MacAction, type WindowArrangement, type WindowOp } from "./app-actions.ts";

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
  /^(?:hey|hi|hello|ok(?:ay)?|so|um+|uh+|er+|right|alright|well|now|and|also|then|oh)\b[\s,.!]*/,
  new RegExp(String.raw`^(?:${CAST})\b[\s,.!]*`),
  /^(?:can|could|would|will) you(?: please)?(?: (?:go ahead and|just|quickly|maybe))?\s+/,
  /^(?:please|kindly)\s+/,
  /^(?:i(?:'d| would) like you to|i want you to|i need you to|you can)\s+/,
  /^(?:go ahead and|just|quickly)\s+/,
  /^(?:try (?:to|and)|please try to|maybe)\s+/,
];
const TRAIL = /[\s,]*(?:for me|please|now|right now|real quick|quickly|thanks|thank you|if you can|if you could|if you don't mind|for a second|for a sec)\s*$/;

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
    const next = text.replace(TRAIL, "").replace(/[,]+$/, "").trim();
    if (next !== text) {
      text = next;
      changed = true;
    }
  }
  return text;
}

/** Who a command is about. */
export type CommandTarget = { kind: "app"; name: string } | { kind: "front" } | { kind: "self" };

export type MacCommand =
  | { kind: "open_app"; name: string }
  /** "open Photoshop" with nothing by that name installed: she says so. */
  | { kind: "missing_app"; name: string }
  | { kind: "window"; op: WindowOp; target: CommandTarget; arrangement?: WindowArrangement; width?: number; height?: number };

/**
 * The window in front (the frontmost app that isn't Nefarith: the pill never takes focus).
 * 4 Dec: "minimize my current window" meant Orion, in front.
 */
const FRONT =
  /^(?:(?:my|the|this|that)\s+)?(?:(?:current|front|frontmost|active|open|top)\s+)?(?:window|app|application)(?:\s+(?:in front|on top|i'?m (?:in|on|using)))?$|^(?:the\s+)?(?:window|app) (?:in front|on top)$|^whatever(?:'s| is) (?:in front|on top|open)$|^(?:the|my|this)\s+browser$/;
const SELF = /^(?:the\s+)?nefarith(?:\s+(?:window|app))?$|^(?:your|our)\s+(?:own\s+)?(?:window|app)$|^yourself$/;

/**
 * "it", "that", "the window": the app this message named (or the one before in it), else the one
 * the last app command in this chat was about, else the window in front. 4 Dec: "Can you try to
 * maximize it?" right after "open Safari" did nothing.
 */
const PRONOUN = /^(?:it|that|this|that one|this one|that app|this app|that window|this window|the window|its window|the app)$/;
/** Ops a bare "it" may do to the window in front with nothing named or recent: never quit, close or hide. */
const GENTLE: WindowOp[] = ["minimize", "maximize", "fullscreen", "move", "resize", "focus"];

/** What "it" means while reading one message. */
type Context = { named: string[]; current?: string; recent?: string };

/** Installed apps the message names, whole words and strictly ("textedit", "google chrome"). */
export function appsNamed(text: string, apps: string[]): string[] {
  const words = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
  return apps.filter((app) => {
    const name = app.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    if (!name || viewNamed(name)) return false;
    return words.includes(` ${name} `) || (name.includes(" ") && words.replace(/ /g, "").includes(name.replace(/ /g, "")));
  });
}

/** What a command's object names, or null: an installed app (strictly), this app, or the front window. */
function target(words: string, apps: string[], context: Context = { named: [] }, op?: WindowOp): CommandTarget | null {
  const whole = words.trim();
  const said = whole.replace(/^(?:the|my)\s+/, "").trim();
  if (!said) return null;
  if (PRONOUN.test(whole) || PRONOUN.test(said)) {
    const known = context.current ?? (context.named.length === 1 ? context.named[0] : undefined) ?? context.recent;
    if (known) return { kind: "app", name: known };
    // "close this window" is plain enough to mean the one in front; a bare "close it" could be anything.
    return (op && GENTLE.includes(op)) || /\b(?:window|app)$/.test(said) ? { kind: "front" } : null;
  }
  if (SELF.test(whole) || SELF.test(said)) return { kind: "self" };
  if (FRONT.test(whole) || FRONT.test(said)) return { kind: "front" };
  // "the reminders", "my settings" are this app's own screens (open_view), not Apple's apps,
  // unless they say so ("the Reminders app", "System Settings").
  if (viewNamed(said) && !/\b(?:app|application|apple|system|mac)\b/.test(said)) return null;
  const bare = said.replace(/\s+(?:window|windows|app|application)$/, "").trim();
  const name = matchApp(bare, apps, { strict: true });
  return name ? { kind: "app", name } : null;
}

type Rule = { re: RegExp; build: (m: RegExpMatchArray, apps: string[], context: Context, original: string) => MacCommand | null };

const windowOn = (op: WindowOp, extra: Partial<Extract<MacCommand, { kind: "window" }>> = {}) =>
  (m: RegExpMatchArray, apps: string[], context: Context = { named: [] }): MacCommand | null => {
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
  {
    re: /^(?:open(?: up)?|launch|start(?: up)?|fire up|bring up|pull up|load up)\s+(.+)$/,
    build: (m, apps, _context, original) => {
      const who = target(m[1]!, apps);
      if (who?.kind === "app") return { kind: "open_app", name: who.name };
      if (who || !/^(?:open|launch)\b/.test(m[0]!)) return null;
      const missing = missingName(m[1]!, original);
      return missing ? { kind: "missing_app", name: missing } : null;
    },
  },
  { re: /^(?:switch (?:over )?to|focus(?: on)?|bring)\s+(.+?)(?:\s+(?:to the front|forward|up front|back(?: up)?))?$/, build: windowOn("focus") },
  { re: /^(?:un-?minimi[sz]e|restore|show)\s+(.+?)(?:\s+again)?$/, build: windowOn("focus") },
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
  { re: /^(?:centre|center)\s+(.+)$/, build: windowOn("move", { arrangement: "center" }) },
  { re: /^(?:put|move)\s+(.+?)\s+(?:in|to|into) the (?:middle|centre|center)(?: of the screen)?$/, build: windowOn("move", { arrangement: "center" }) },
  {
    re: /^(?:resize|make|set|size)\s+(.+?)\s+(?:to\s+)?(\d{3,4})\s*(?:by|x|×)\s*(\d{3,4})(?:\s*(?:pixels|px))?$/,
    build: (m, apps, context) => windowOn("resize", { width: Number(m[2]), height: Number(m[3]) })(m, apps, context),
  },
];

/**
 * Every clear app or window command in the owner's message, in order ("open Safari and put it on
 * the left half" is two). `apps` is what's installed (`installedApps`); with none known, nothing
 * fires. `recentApp`: the app the last app command in this chat was about, for "it".
 */
export function parseMacCommands(text: string, apps: string[], options: { recentApp?: string } = {}): MacCommand[] {
  if (!apps.length) return [];
  const context: Context = { named: appsNamed(text, apps), recent: options.recentApp };
  const commands: MacCommand[] = [];
  const sentences = text.split(/(?<=[.!?。])\s+|\n+/u);
  for (const sentence of sentences) {
    // The whole sentence first; else its comma-separated parts ("TextEdit is in the way, can you minimise it?"),
    // each read clause by clause ("open Safari and put it on the left").
    const whole = readClauses(sentence, apps, context);
    if (whole.length) {
      commands.push(...whole);
      continue;
    }
    for (const part of sentence.split(/,\s+/)) commands.push(...readClauses(part, apps, context));
  }
  return commands;
}

function readClauses(piece: string, apps: string[], context: Context): MacCommand[] {
  const out: MacCommand[] = [];
  const core = commandCore(piece);
  if (!core || core.length > 160) return out;
  const clauses = core.split(/\s+(?:and then|and|then)\s+/).map((clause) => commandCore(clause));
  for (const clause of clauses) {
    const command = readOne(clause, apps, context, piece);
    if (!command) continue;
    out.push(command);
    // "…and put it on the left": "it" is the app just named.
    if (command.kind === "open_app") context.current = command.name;
    else if (command.kind === "window" && command.target.kind === "app") context.current = command.target.name;
  }
  // Only a message that's commands all through counts; "open Safari and tell me a story" still opens Safari.
  return out;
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
export function parseMacCommand(text: string, apps: string[], options: { recentApp?: string } = {}): MacCommand | null {
  return parseMacCommands(text, apps, options)[0] ?? null;
}

/** The app a command or action is about, for "it" next time. */
export function appOf(action: MacAction): string | undefined {
  return action.type === "open_app" ? action.name : action.target === "app" ? action.app : undefined;
}

/** The action event the page or native talk carries out. */
export function commandAction(command: MacCommand): MacAction | null {
  if (command.kind === "missing_app") return null;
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
