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
  | { kind: "window"; op: WindowOp; target: CommandTarget; arrangement?: WindowArrangement; width?: number; height?: number };

const FRONT = /^(?:(?:this|the|that|my)\s+)?(?:(?:current|front|frontmost|active|open)\s+)?(?:window|app)$|^this$/;
const SELF = /^(?:the\s+)?nefarith(?:\s+(?:window|app))?$|^(?:your|our)\s+(?:own\s+)?(?:window|app)$|^yourself$/;

/** "it", "that": the app the rest of the message named, when it named exactly one. */
const PRONOUN = /^(?:it|that|that one|this one|that app|that window)$/;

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
function target(words: string, apps: string[], named: string[] = []): CommandTarget | null {
  const said = words.trim().replace(/^(?:the|my)\s+/, "").trim();
  if (!said) return null;
  if (PRONOUN.test(said)) return named.length === 1 ? { kind: "app", name: named[0]! } : null;
  if (SELF.test(words.trim()) || SELF.test(said)) return { kind: "self" };
  if (FRONT.test(words.trim()) || FRONT.test(said)) return { kind: "front" };
  // "the reminders", "my settings" are this app's own screens (open_view), not Apple's apps,
  // unless they say so ("the Reminders app", "System Settings").
  if (viewNamed(said) && !/\b(?:app|application|apple|system|mac)\b/.test(said)) return null;
  const bare = said.replace(/\s+(?:window|windows|app|application)$/, "").trim();
  const name = matchApp(bare, apps, { strict: true });
  return name ? { kind: "app", name } : null;
}

type Rule = { re: RegExp; build: (m: RegExpMatchArray, apps: string[], named: string[]) => MacCommand | null };

const windowOn = (op: WindowOp, extra: Partial<Extract<MacCommand, { kind: "window" }>> = {}) =>
  (m: RegExpMatchArray, apps: string[], named: string[] = []): MacCommand | null => {
    const who = target(m[1]!, apps, named);
    return who ? { kind: "window", op, target: who, ...extra } : null;
  };

const FULL = String.raw`full[\s-]?screen`;
const SIDE = String.raw`(?:on|to|onto|into|at|over to)\s+(?:the\s+)?(left|right)(?:\s+(?:half|side|hand side))?(?:\s+of\s+(?:the|my)\s+screen)?`;

const RULES: Rule[] = [
  // Opening: "open Chrome", "launch Notes", "start Music", "bring up Safari".
  {
    re: /^(?:open(?: up)?|launch|start(?: up)?|fire up|bring up|pull up|load up)\s+(.+)$/,
    build: (m, apps) => {
      const who = target(m[1]!, apps);
      return who?.kind === "app" ? { kind: "open_app", name: who.name } : null;
    },
  },
  { re: /^(?:switch (?:over )?to|focus(?: on)?|bring)\s+(.+?)(?:\s+(?:to the front|forward|up front|back))?$/, build: windowOn("focus") },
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
    re: new RegExp(String.raw`^(?:put|move|snap|drag|send|place|tile|stick)\s+(.+?)\s+${SIDE}$`),
    build: (m, apps, named) => windowOn("move", { arrangement: m[2] as WindowArrangement })(m, apps, named),
  },
  { re: /^(?:centre|center)\s+(.+)$/, build: windowOn("move", { arrangement: "center" }) },
  { re: /^(?:put|move)\s+(.+?)\s+(?:in|to|into) the (?:middle|centre|center)(?: of the screen)?$/, build: windowOn("move", { arrangement: "center" }) },
  {
    re: /^(?:resize|make|set|size)\s+(.+?)\s+(?:to\s+)?(\d{3,4})\s*(?:by|x|×)\s*(\d{3,4})(?:\s*(?:pixels|px))?$/,
    build: (m, apps, named) => windowOn("resize", { width: Number(m[2]), height: Number(m[3]) })(m, apps, named),
  },
];

/**
 * The first clear app or window command in the owner's message, or null.
 * `apps` is what's installed (`installedApps`); with none known, nothing fires.
 */
export function parseMacCommand(text: string, apps: string[]): MacCommand | null {
  if (!apps.length) return null;
  const named = appsNamed(text, apps);
  const sentences = text.split(/(?<=[.!?。])\s+|\n+/u);
  // A whole sentence, then its comma-separated parts ("TextEdit is in the way, can you minimise it?").
  const pieces = sentences.flatMap((sentence) => {
    const parts = sentence.split(/,\s+/);
    return parts.length > 1 ? [sentence, ...parts] : [sentence];
  });
  for (const piece of pieces) {
    const core = commandCore(piece);
    if (!core || core.length > 120) continue;
    for (const rule of RULES) {
      const m = core.match(rule.re);
      if (!m) continue;
      const command = rule.build(m, apps, named);
      if (!command) continue;
      // Nefarith doesn't quit or close herself mid-conversation.
      if (command.kind === "window" && command.target.kind === "self" && command.op === "quit") return null;
      return command;
    }
  }
  return null;
}

/** The action event the page or native talk carries out. */
export function commandAction(command: MacCommand): MacAction {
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
