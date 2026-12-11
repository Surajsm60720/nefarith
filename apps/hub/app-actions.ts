import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ToolCall, ToolDefinition, ToolOutcome } from "./memory-tools.ts";
import { CLIPBOARD_TOOL, createClipboardTool } from "./clipboard-tool.ts";
import { FILL_TOOL } from "./form-fill.ts";
import { asksSystem, audioOutputs, cleanLevel, describeSystem, LEVEL_OPS, ownerSaidLevel, SYSTEM_OFF, SYSTEM_TOOL, SYSTEM_TOOL_OPS, TOOL_VOLUME_CAP, topicOf, type SystemAction, type SystemOp } from "./system-controls.ts";

/**
 * Opening the app's own screens for the owner ("bring up Settings", "show me
 * my reminders"). The hub only decides; the page carries it out: its own
 * panels anywhere, and the native windows (Settings, guide, setup) through
 * the Mac app's bridge (apps/web/src/nativeBridge.ts).
 *
 * open_app opens an app installed on the Mac ("open Chrome"), in the Mac app
 * only: the hub finds the app by name in the usual app folders and the Mac app
 * launches that .app bundle (AppLauncher.swift). Nothing else on the machine
 * is reachable: no files, websites or commands.
 */
export const APP_VIEWS = [
  "settings",
  "settings.chat",
  "settings.voice",
  "settings.shortcuts",
  "settings.permissions",
  "settings.appearance",
  "settings.services",
  "settings.connectors",
  "guide",
  "setup",
  "memory",
  "notes",
  "reminders",
  "logs",
  "chats",
] as const;
export type AppView = (typeof APP_VIEWS)[number];

/** Views that are tabs of the page's one side drawer: opening a second one in a turn would hide the first. */
export const RAIL_VIEWS: ReadonlySet<string> = new Set<AppView>(["memory", "notes", "reminders", "logs"]);

/** Settings sections a browser has too: the page's own Settings tab holds the voices and the connections. */
const BROWSER_SETTINGS = new Set<AppView>(["settings", "settings.voice", "settings.connectors"]);

/**
 * Screens only a native app has. In a browser they can't be opened. Settings,
 * its voice section and its connections open the page's own Settings tab there.
 */
const NATIVE_ONLY = new Set<AppView>(
  APP_VIEWS.filter((view) => (view.startsWith("settings.") && !BROWSER_SETTINGS.has(view)) || view === "guide" || view === "setup"),
);

/** Who is showing the page: the Mac app, or a plain browser (self-hosted, phone). */
export type ClientKind = "macos" | "web";

/** `x-nef-ax: 1|0` from the Mac app: whether Nefarith may control other apps' windows (Accessibility). Unknown: undefined. */
export function windowControlFrom(header: unknown): boolean | undefined {
  if (header === "1" || header === "true") return true;
  if (header === "0" || header === "false") return false;
  return undefined;
}

export function clientKind(header: unknown): ClientKind {
  return typeof header === "string" && header.trim().toLowerCase() === "macos" ? "macos" : "web";
}

/** What can be done to an app's window (control_window, mac-commands.ts). */
export const WINDOW_OPS = ["focus", "close", "quit", "force_quit", "minimize", "maximize", "fullscreen", "hide", "move", "resize"] as const;
export type WindowOp = (typeof WINDOW_OPS)[number];
export const WINDOW_ARRANGEMENTS = ["left", "right", "center"] as const;
export type WindowArrangement = (typeof WINDOW_ARRANGEMENTS)[number];

/**
 * How several apps' windows share the screen (`arrange`): columns side by side, rows top to bottom,
 * the first on the left half with the others stacked on the right (or mirrored), or a grid.
 */
export const ARRANGE_LAYOUTS = ["columns", "rows", "main_left", "main_right", "grid"] as const;
export type ArrangeLayout = (typeof ARRANGE_LAYOUTS)[number];

/** What "so I can see them all" means with no layout named: two halves, one big and two stacked, a grid. */
export function defaultLayout(count: number): ArrangeLayout {
  return count <= 2 ? "columns" : count === 3 ? "main_left" : "grid";
}

/** "side by side", "Discord on the left half and the others stacked on the right": for her context line. */
export function layoutWords(layout: ArrangeLayout, apps: string[]): string {
  const [first, ...rest] = apps;
  const others = rest.length ? listWords(rest) : "the others";
  switch (layout) {
    case "columns": return "side by side";
    case "rows": return "one above the other";
    case "main_left": return `${first ?? "one"} on the left half and ${others} stacked on the right`;
    case "main_right": return `${first ?? "one"} on the right half and ${others} stacked on the left`;
    case "grid": return "in a grid";
  }
}

/** "A, B and C". */
export function listWords(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * An app or window action on the Mac. `target` is a named app, the frontmost other app's
 * window ("front"), Nefarith's own window ("self"), or the app the Mac last acted on as "the
 * window in front" ("recent": "minimise my window", then "maximise that window"; the hub never
 * learns which app that was, the Mac remembers it).
 */
export type MacAction = (
  | { type: "open_app"; name: string }
  /** Several apps' windows tiled on the main screen; no apps: the windows on screen now (the Mac picks). */
  | { type: "arrange"; apps: string[]; layout?: ArrangeLayout }
  | {
      type: "window";
      op: WindowOp;
      target: "app" | "front" | "self" | "recent";
      app?: string;
      arrangement?: WindowArrangement;
      width?: number;
      height?: number;
    }
  /** Sound, screen and music (system-controls.ts): no app, no window. */
  | SystemAction
) & {
  /** Set when the action is sent to a Mac that reports results (mac-results.ts). */
  id?: string;
};

/** The `action` event a turn sends when a screen or an app should open, or a window change. */
/** Text for the clipboard: a connector draft (connectors/tools.ts) or her copy_to_clipboard (clipboard-tool.ts). The Mac app copies it, or the page does in a browser. Not a Mac command. */
export type ClipboardActionEvent = { type: "clipboard"; text: string };

export type AppActionEvent = { type: "open"; view: AppView } | MacAction | ClipboardActionEvent;

export const APP_TOOL_NAMES = ["open_view", "open_app", "control_window", "arrange_windows", "copy_to_clipboard", "fill_fields", "control_system"] as const;
/**
 * The tools that act on the Mac outside this app: gone when "Let her control apps and windows" is off.
 * fill_fields runs through its own box (form-fill.ts), with its own rule for a turn that saw a picture.
 */
export const MAC_TOOL_NAMES: readonly string[] = ["open_app", "control_window", "arrange_windows", "fill_fields"];

/** Window changes that need the Mac's Accessibility permission (quit, hide and focus don't). */
export function needsAccessibility(action: MacAction): boolean {
  if (action.type === "system") return false;
  if (action.type === "arrange") return true;
  return action.type === "window" && action.target !== "self" && !["quit", "force_quit", "hide", "focus"].includes(action.op);
}

/** A plain quit can be held up by an app asking to save: she shouldn't promise it's gone. */
export function quitCaveat(action: MacAction): string {
  if (action.type !== "window") return "";
  if (action.op === "quit") return " Say it's quitting rather than that it's gone: a plain quit lets an app stop to ask about saving. Mention that only briefly, if at all.";
  return "";
}

/** "opened Google Chrome", "moved TextEdit's window to the left half": what was done, for her context line. */
export function describeAction(action: MacAction): string {
  if (action.type === "system") return describeSystem(action);
  if (action.type === "open_app") return `opened ${action.name}`;
  if (action.type === "arrange") {
    const layout = action.layout ?? defaultLayout(action.apps.length || 3);
    return action.apps.length ? `arranged ${listWords(action.apps)} ${layoutWords(layout, action.apps)}` : `arranged the windows on screen ${layoutWords(layout, [])}`;
  }
  const whose =
    action.target === "self" ? "the Nefarith window" : action.target === "front" ? "the front window" : action.target === "recent" ? "that same window" : `${action.app}'s window`;
  const app = action.target === "app" ? action.app! : action.target === "self" ? "Nefarith" : action.target === "recent" ? "that same app" : "the front app";
  switch (action.op) {
    case "focus": return `brought ${app} to the front`;
    case "close": return `closed ${whose}`;
    case "quit": return `asked ${app} to quit`;
    case "force_quit": return `force quit ${app}`;
    case "minimize": return `minimised ${whose}`;
    case "maximize": return `maximised ${whose}`;
    case "fullscreen": return `put ${whose} in full screen`;
    case "hide": return `hid ${app}`;
    case "move": return `moved ${whose} to the ${action.arrangement === "center" ? "centre of the screen" : `${action.arrangement} half of the screen`}`;
    case "resize": return `resized ${whose} to ${action.width} by ${action.height}`;
  }
}

/** A plain window change asked for ("maximise it", "put it on the left half"): narrower than `asksWindowControl`. */
export function asksWindowChange(ownerText: string): boolean {
  return /\b(?:close|quit|minimi[sz]e|maximi[sz]e|full[\s-]?screen|hide|snap|resize|centre|center|tile|un-?minimi[sz]e|restore|(?:left|right) (?:half|side))\b/i.test(ownerText);
}

/**
 * Her reply says an app or window change happened or is happening ("Maximising Safari now.",
 * "Safari's open again.", "Right half, coming up."). Plainer verbs ("moving", "closing") count only
 * when she names an app or a window (`named`), so "Moving on!" doesn't.
 */
export function claimsWindowChange(reply: string, named = false): boolean {
  // A question offers ("side by side, or stacked on the right?"); it doesn't claim.
  const text = reply
    .replace(/[’]/g, "'")
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !sentence.trim().endsWith("?"))
    .join(" ");
  if (/\b(?:maximi[sz](?:ing|ed)|minimi[sz](?:ing|ed)|(?:left|right) half|full[\s-]?screen|force[\s-]?quit\w*|un-?minimi[sz]\w*)\b/i.test(text)) return true;
  // 5 Dec: "Left one for Discord, Spotify and Octave stacked on the right. I'll set that up now." with nothing queued.
  // Only about apps or windows: "We arranged the meeting for Tuesday." claims nothing.
  if (ARRANGE_CLAIM.test(text) && (named || WINDOW_WORDS.test(text))) return true;
  if (promisesWindowChange(reply, named)) return true;
  const plain =
    /\b(?:opening|opened|launching|launched|moving|moved|putting|snapping|snapped|tiling|resizing|resized|closing|closed|quitting|quit|hiding|hidden|centring|centering|centred|centered|restoring|restored|bringing)\b|'s (?:open|closed|quit|back|up|gone|hidden|on the)\b/i;
  return plain.test(text) && (named || /\b(?:the|that|this|your|its|front) (?:window|app)\b|\bit's (?:open|closed|quit|back|gone)\b/i.test(text));
}

const ARRANGE_CLAIM = /\b(?:arrang(?:ing|ed)|tiling|tiled|re-?tiling)\b|\bsetting (?:that|it|them|this|those) up\b|\bstacked on the (?:left|right)\b|\bside by side\b/i;
/** Words that put a claim about arranging on the screen. */
const WINDOW_WORDS = /\b(?:windows?|apps?|screen|desktop|left half|right half)\b/i;

/** What she says when app and window control is off. */
export const BRIDGES_OFF =
  "opening apps and changing windows on their Mac is turned off. Say so in a few words: they can turn it back on in Nefarith's Settings › Permissions, \"Let her control apps and windows\". This app's own screens still open.";

/**
 * The owner wants several windows tiled ("arrange them", "side by side so I can see them all",
 * "they are not tiled yet"). Words only: mac-commands.ts decides what gets arranged.
 */
export function asksArrange(ownerText: string): boolean {
  return /\b(?:re-?arrange|arrange|tile|lay (?:\w+ )?out|organi[sz]e)\b|\bside[\s-]by[\s-]side\b|\bsee (?:them|these|those|all|both|everything)\b|\bstacked on the (?:right|left)\b|\b(?:in|into) a (?:grid|single (?:workspace|screen|space))\b|\b(?:not|aren't|isn't|weren't) (?:tiled|arranged)\b|\btid(?:y|ied) up (?:my |the )?(?:screen|windows|desktop)\b|\b(?:both|all) (?:visible|on screen)\b/i.test(
    ownerText,
  );
}

/** The owner's words are about what's on screen ("arrange my windows", "tile everything on my screen"). */
export const SCREEN_MEANT = /\b(?:windows|apps|screen|desktop)\b/i;

/**
 * A short answer ("the latter", "yes please") to her offer of layouts ("Side by side, or one on the left
 * and the others stacked on the right?"). mac-commands.ts reads which one.
 */
export function answersArrangeOffer(ownerText: string, previousReply: string | undefined): boolean {
  if (!previousReply) return false;
  const offers = /\?/.test(previousReply) || /\b(?:option|options|either)\b/i.test(previousReply);
  const layouts = /\bside[\s-]by[\s-]side\b|\bstacked\b|\bgrid\b|\bcolumns?\b|\brows?\b|\b(?:left|right) half\b|\btop and bottom\b|\bin a row\b/i;
  if (!offers || !layouts.test(previousReply)) return false;
  const text = ownerText.trim();
  return !text.endsWith("?") && text.split(/\s+/).length <= 8 && !/\b(?:no|not|don't|nah|never)\b/i.test(text);
}

/**
 * The owner asked a question about it, not for it ("What layouts could you do for these three?"). 5 Dec:
 * her answer listed the options ("TextEdit on the left half, the others stacked on the right"), the claim
 * check took that for a claim, and the forced pass arranged the wrong apps.
 */
export function asksForInfo(ownerText: string): boolean {
  const text = ownerText.toLowerCase().replace(/[’]/g, "'").replace(/^(?:hey|hi|ok(?:ay)?|so|um+|uh+|hmm+|well|and|oh)\b[\s,.!]*/, "").trim();
  return /^(?:what|which|how|why|where|when|who|is|are|does|did|should|tell me|any (?:ideas|options))\b/.test(text) && !/^(?:how about|what about)\b/.test(text);
}

/**
 * Her reply promises a Mac change ("I'll set that up now", "Spotify and Octave are next, and I'll tile
 * them", "I'll open it"). Never without it happening in the same turn.
 */
export function promisesWindowChange(reply: string, named = false): boolean {
  const text = reply
    .replace(/[’]/g, "'")
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !sentence.trim().endsWith("?"))
    .join(" ");
  const onScreen = named || WINDOW_WORDS.test(text);
  if (onScreen && /\bsetting (?:that|it|them|this|those) up\b/i.test(text)) return true;
  if (onScreen && /\b(?:i'll|i will|let me|i'm going to|i am going to|gonna|next,? i'll|then i'll)\s+(?:\w+\s+){0,2}(?:arrange|tile|stack|set (?:that|it|them|this|those) up|lay (?:them|it|those) out)\b/i.test(text)) return true;
  const promise = /\b(?:i'll|i will|let me|i'm going to|i am going to|gonna|next,? i'll|then i'll)\s+(?:\w+\s+){0,2}(?:open|launch|put|move|snap|maximi[sz]e|minimi[sz]e|quit|close|hide|resize|cent(?:re|er)|restore|bring)\b|\b(?:are|is) next\b|\bnext up\b/i;
  return promise.test(text) && (named || /\b(?:the|that|this|your|its|front) (?:window|app)\b|\b(?:it|them)\b/i.test(text));
}

/** The owner's words ask for something done to a window or app ("minimise", "put it on the left", "quit"). */
export function asksWindowControl(ownerText: string): boolean {
  // "left"/"right" only as a place on the screen: "you're right" asks for nothing.
  return (
    /\b(?:close|quit|exit|minimi[sz]e|maximi[sz]e|zoom|full[\s-]?screen|hide|move|put|snap|resize|centre|center|focus|switch|bring|shrink|expand|dock)\b/i.test(ownerText) ||
    /\b(?:left|right)(?:[\s-]hand)?\s+(?:half|side|window|screen)\b|\b(?:to|on|onto|at) the (?:left|right)\b(?!\s+(?:track|time|way|place|person|answer|thing|one|idea|direction))/i.test(ownerText)
  );
}

/** Sent after the reminder tools on every reply, in this fixed order: part of the cached prefix. */
export const APP_TOOLS: readonly ToolDefinition[] = Object.freeze([
  {
    name: "open_view",
    description:
      "Open one of this app's own screens when the owner asks to see or open it (\"bring up Settings\", \"show me my reminders\", \"open the voice settings\", \"show me the guide again\"). Anyone can do this; no summon. Only this app's screens: another app on their Mac goes through open_app; files are out of reach. The result says whether it opened.",
    input_schema: {
      type: "object",
      properties: {
        view: {
          type: "string",
          enum: [...APP_VIEWS],
          description:
            "settings (or one section: settings.chat for the chat model and keys, settings.voice, settings.shortcuts, settings.permissions, settings.appearance, settings.services, settings.connectors for the connections: the services you can read from, their switches and tokens), guide (the quick tour of where things are), setup (the first-run setup), memory (what you remember about them), notes (their Notes tab, not Apple's Notes app), reminders, logs, chats (past conversations).",
        },
      },
      required: ["view"],
      additionalProperties: false,
    },
  },
  {
    name: "open_app",
    description:
      "Open an app installed on their Mac (\"open Chrome\", \"launch Notes\", \"can you open Music?\") when they ask for it. Anyone can do this; no summon. Apps only, by name: never a file, a website or a command. Works only in the Nefarith Mac app. The result says whether it opened or isn't installed.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "The app's name, as they said it: Chrome, Safari, Notes, Music, Visual Studio Code…" },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "control_window",
    description:
      "Change an app's window on their Mac when they ask (\"minimise Safari\", \"put Notes on the left half\", \"make this full screen\", \"quit TextEdit\", \"close this window\"). Anyone can do this; no summon. Works only in the Nefarith Mac app. The result says whether it was done.",
    input_schema: {
      type: "object",
      properties: {
        op: { type: "string", enum: [...WINDOW_OPS], description: "focus (bring to front), close (its window), quit (the app), force_quit (only when they say force quit or kill), minimize, maximize, fullscreen, hide, move (with arrangement), resize (with width and height)." },
        app: { type: "string", description: "The app's name as they said it; leave out for the window in front, or \"Nefarith\" for this app's own window." },
        arrangement: { type: "string", enum: [...WINDOW_ARRANGEMENTS], description: "For move: the left or right half of the screen, or the centre." },
        width: { type: "integer", description: "For resize, in points." },
        height: { type: "integer", description: "For resize, in points." },
      },
      required: ["op"],
      additionalProperties: false,
    },
  },
  {
    name: "arrange_windows",
    description:
      "Tile several apps' windows on their Mac's screen when they ask (\"put Notes and Safari side by side\", \"arrange them so I can see them all\", \"one on the left, the others stacked on the right\"). Opens nothing: open_app first for any that aren't open. Anyone can do this; no summon. Works only in the Nefarith Mac app. The result says what happened to each.",
    input_schema: {
      type: "object",
      properties: {
        apps: { type: "array", items: { type: "string" }, description: "The apps, in order (the first gets the big space). Leave out for the windows on screen now." },
        layout: { type: "string", enum: [...ARRANGE_LAYOUTS], description: "columns (side by side), rows (one above the other), main_left (first on the left half, the rest stacked on the right), main_right, grid. Leave out to pick by count." },
      },
      required: [],
      additionalProperties: false,
    },
  },
  CLIPBOARD_TOOL,
  FILL_TOOL,
  SYSTEM_TOOL,
] satisfies ToolDefinition[]);

export function isAppTool(name: string): boolean {
  return (APP_TOOL_NAMES as readonly string[]).includes(name);
}

/*
 * Consent: the owner's own latest message asks to open, show or bring up
 * something. A companion never opens a screen on a whim.
 */
const EN_OPEN =
  /\b(?:open|opening|bring up|pull up|show|take me to|go to|get me to|where(?:'s| is| are| do i| can i)|how do i get to|can i see|let me see|launch)\b/i;
const JP_OPEN = /開いて|ひらいて|見せて|みせて|出して|だして|表示/;

export function asksToOpen(ownerText: string): boolean {
  return EN_OPEN.test(ownerText) || JP_OPEN.test(ownerText);
}

/*
 * Her last reply offered to open something or asked which screen ("the general
 * settings, or the voice section?"). A short answer to it ("general settings")
 * is the owner's ask too: on 4 Dec that answer was refused, and she said
 * "that didn't come through on my end".
 */
const OFFER = /\b(?:open|bring (?:it |that )?up|pull (?:it |that )?up|show you)\b|開|見せ/i;

export function answersOpenOffer(ownerText: string, previousReply: string | undefined): boolean {
  if (!previousReply || !/[?？]\s*$/.test(previousReply.trim()) || !OFFER.test(previousReply)) return false;
  // A short pick or yes, not a new topic.
  return ownerText.trim().split(/\s+/).length <= 8;
}

/*
 * "I'll open it for you" with no open_view call opens nothing (live check,
 * 4 Dec: "Where do I change the chat model?" → "I'll open it for you").
 * A negative ("I can't open…") is not a claim.
 */
const OPEN_CLAIM =
  /(?:^|[.!?]\s+|,\s*)(?:(?:sure|okay|ok|fine|right|yep|alright)[,.!]?\s+)?(?:(?:i'll|i will|let me|i'm|i am|i've)\s+(?:just\s+|go(?:nna)?\s+)?(?:open(?:ing|ed)?|bring(?:ing)? (?:it |that |them )?up|pull(?:ing)? (?:it |that |them )?up|show(?:ing)? you)|opening (?:it|that|them|the|your|up|now|right now)|(?:bringing|pulling) (?:it |that |them )?up|coming (?:right )?up|here (?:it is|they are|you go))\b/i;

export function claimsToOpen(reply: string): boolean {
  const text = reply.replace(/[’]/g, "'");
  // A call written as text ("Open View: settings.voice", "open_view(settings)") opened nothing either.
  return OPEN_CLAIM.test(text) || /\bopen[ _-]?view\b\s*[:(]/i.test(text);
}

/*
 * "I can't open windows from here" or "that's Capella's job" from Capella, when
 * the owner asked for one of the app's screens: an old chat where she said so
 * keeps her saying it (4 Dec). She can, so she gets the same quiet pass.
 */
const OPEN_DENIAL = /\b(?:can't|cannot|can not|don't|do not|isn't something i)\s+(?:\w+\s+){0,2}(?:open|bring (?:it |that |them )?up|pull (?:it |that |them )?up|show)\b/i;

export function deniesOpening(reply: string, selfNames: string[]): boolean {
  const text = reply.replace(/[’]/g, "'");
  if (OPEN_DENIAL.test(text)) return true;
  // "I already sent that", "I've already called it": a repeat ask means it isn't open.
  if (/\balready (?:sent|called|opened|brought|pulled|did)\b|\bshould (?:already )?be (?:up|open)\b/i.test(text)) return true;
  return selfNames.some((name) => /^[a-z]+$/.test(name) && new RegExp(String.raw`\b${name}(?:'s)?\b`, "i").test(text));
}

/** The quiet follow-up when she said she'd open a screen but made no call. */
export const OPEN_NOTE =
  "[context] You told them you'd open or change something, but you made no call, so nothing happened. If they asked to see one of this app's screens, call open_view now with it; for another app on their Mac, call open_app with its name; for a change to a window or an app (move, minimise, close, quit…), call control_window; to tile several apps' windows, call arrange_windows; for the sound, the screen's brightness, the music or Do Not Disturb, call control_system. Write no words: nothing you write now is shown. If there's nothing to do, reply with nothing.";

/** The app screen the owner's words name ("the reminder page", "my chats"), if any. */
export function viewNamed(ownerText: string): AppView | null {
  const text = ownerText.toLowerCase();
  // Their own notes here ("my notes", "the notes tab"); a bare "Notes" is Apple's app (open_app). Before
  // reminders: "open my notes about reminders" is Notes.
  if (/\b(?:my|your|our|nefarith's)\s+notes\b|\bnotes?\s+(?:tab|panel|page|list|section)\b|メモ一覧/.test(text) && !/\b(?:notes app|apple notes)\b/.test(text)) return "notes";
  if (/\breminders?\b|リマインダー/.test(text)) return "reminders";
  if (/\bconnect(?:ors?|ions)\b|コネクタ/.test(text)) return "settings.connectors";
  if (/\bmemor(?:y|ies)\b|記憶|メモリー/.test(text)) return "memory";
  if (/\bchats?\b|\bconversations?\b|会話|チャット/.test(text)) return "chats";
  if (/\blogs?\b|ログ/.test(text)) return "logs";
  if (/\bsettings?\b|\bpreferences\b|設定/.test(text)) return "settings";
  if (/\bguide\b|\btour\b|ガイド/.test(text)) return "guide";
  return null;
}

/*
 * Apps on the Mac. The hub runs on the owner's Mac, so it can see which apps
 * are installed and tell her "not installed" before she says anything; the
 * Mac app looks the name up again itself and only ever launches a .app bundle
 * from these folders (AppLauncher.swift keeps the same list and matching).
 */
export function appFolders(home = homedir()): string[] {
  return ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities", join(home, "Applications")];
}

/** Names of the apps in the usual folders ("Google Chrome", "Notes"), plus Finder. Empty when none can be read. */
export function installedApps(folders = appFolders()): string[] {
  const names = new Set<string>();
  for (const folder of folders) {
    let entries: string[];
    try {
      entries = readdirSync(folder);
    } catch {
      continue;
    }
    for (const entry of entries) if (entry.endsWith(".app") && !entry.startsWith(".")) names.add(entry.slice(0, -4));
  }
  if (names.size && existsSync("/System/Library/CoreServices/Finder.app")) names.add("Finder");
  return [...names];
}

/** What can be an app's name: letters, numbers, spaces and a little punctuation. Never a path, URL or command. */
const APP_NAME = /^[\p{L}\p{N}][\p{L}\p{N} .&+'’()-]{0,79}$/u;

export function cleanAppName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim().replace(/\.app$/i, "").trim();
  if (!APP_NAME.test(trimmed) || trimmed.includes("..")) return null;
  return trimmed;
}

/** Lowercase words: "Google Chrome.app" → "google chrome". */
function appWords(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\.app$/, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** "the Chrome app", "Safari browser": the name without the words around it. */
function queryWords(query: string): string {
  const words = appWords(query);
  const bare = words.replace(/^(?:the|my)\s+/, "").replace(/\s+(?:app|application|browser)$/, "").trim();
  return bare || words;
}

/**
 * The installed app a spoken name means: the same name ("notes" → Notes),
 * the same letters ("face time" → FaceTime), the last or first words
 * ("chrome" → Google Chrome, "visual studio" → Visual Studio Code), then the
 * words anywhere in it. Shortest wins among equals. Null when none fits.
 */
export function matchApp(query: string, apps: string[], options: { strict?: boolean } = {}): string | null {
  const q = queryWords(query);
  if (!q) return null;
  const compact = (text: string) => text.replace(/\s+/g, "");
  const tiers: ((name: string) => boolean)[] = [
    (name) => name === q,
    (name) => compact(name) === compact(q),
    (name) => name.endsWith(` ${q}`) || name.startsWith(`${q} `),
    // Words anywhere in a name only for her own calls: a command read from speech needs a closer fit.
    ...(options.strict ? [] : [(name: string) => ` ${name} `.includes(` ${q} `)]),
  ];
  for (const fits of tiers) {
    const found = apps.filter((app) => fits(appWords(app))).sort((a, b) => a.length - b.length || a.localeCompare(b));
    if (found.length) return found[0]!;
  }
  // "VS Code", "vscode" → Visual Studio Code: only when exactly one app fits.
  const nick = apps.filter((app) => appNicknames(app).includes(compact(q)));
  return nick.length === 1 ? nick[0]! : null;
}

/**
 * Short names for a multi-word app, letters only: initials of the leading words plus the rest
 * ("visual studio code" → "vscode", "vsc"). Never shorter than three letters.
 */
export function appNicknames(app: string): string[] {
  const words = appWords(app).split(" ").filter(Boolean);
  if (words.length < 2) return [];
  const out = new Set<string>();
  for (let cut = 2; cut <= words.length; cut++) {
    out.add(words.slice(0, cut).map((word) => word[0]).join("") + words.slice(cut).join(""));
  }
  return [...out].filter((nick) => nick.length >= 3);
}

const VIEW_WORDS: Record<AppView, string> = {
  settings: "Settings",
  "settings.chat": "the chat settings",
  "settings.voice": "the voice settings",
  "settings.shortcuts": "the shortcut settings",
  "settings.permissions": "the permission settings",
  "settings.appearance": "the appearance settings",
  "settings.services": "the hub and voice settings",
  "settings.connectors": "the connections settings",
  guide: "the quick guide",
  setup: "setup",
  memory: "the memory panel",
  notes: "their notes",
  reminders: "the reminders panel",
  logs: "the logs",
  chats: "the chat list",
};

/** One reply's app actions. Each opened view becomes an `action` event; the same view opens once. */
export function createAppToolbox(args: {
  ownerText: string;
  client: ClientKind;
  onOpen: (event: { type: "open"; view: AppView } | MacAction) => void;
  /** The apps installed on the Mac (`installedApps`); empty when the hub can't see them, and then any name is passed on. */
  apps?: () => string[];
  /** Done already this turn by the hub's own command reading (mac-commands.ts): her call for the same is a duplicate. */
  done?: MacAction[];
  /** The Mac app said Nefarith may not control other apps' windows (Accessibility): false. Unknown: undefined. */
  windowControl?: boolean;
  /** "Let her control apps and windows" is off (Settings › Permissions, or NEF_BRIDGES=0): false. */
  bridges?: boolean;
  /** "Sound, screen and music" is off (Settings › Permissions, or NEF_SYSTEM_CONTROLS=0): false. */
  systemControls?: boolean;
  /**
   * This turn has read outside text (a connector read, a page, a file) or a song title came back from
   * now_playing: true. Then control_system does only what the owner's own words plainly asked (`ownerSystemOps`).
   */
  systemOutside?: () => boolean;
  /** The sound, screen and music ops read plainly from the owner's own message (mac-commands.ts). */
  ownerSystemOps?: readonly SystemOp[];
  /** The Mac reports what came of each action (mac-results.ts): without that, "sent", never "done". */
  reportsResults?: boolean;
  /** Her reply just before the owner's message: a short answer to her offer to open something counts as asking. */
  previousReply?: string;
  /** Where the Mac's sound goes, as it last said (system-controls.ts `audioOutputs.answer`); tests pass their own. */
  audioOutput?: () => string;
  /** copy_to_clipboard's text, sent as the turn's clipboard action (clipboard-tool.ts). */
  onClipboard?: (action: ClipboardActionEvent) => void;
}) {
  const clipboard = createClipboardTool({ ownerText: args.ownerText, client: args.client, onClipboard: args.onClipboard });
  const asked = asksToOpen(args.ownerText) || answersOpenOffer(args.ownerText, args.previousReply);
  const opened: AppView[] = [];
  let calls = 0;

  function open(view: unknown): ToolOutcome {
    if (typeof view !== "string" || !(APP_VIEWS as readonly string[]).includes(view)) {
      return { content: `Not opened: there's no screen called "${String(view)}".`, is_error: true, status: "refused" };
    }
    const target = view as AppView;
    if (!asked) return { content: "Not opened: they didn't ask to open anything in their latest message.", is_error: true, status: "refused" };
    if (NATIVE_ONLY.has(target) && args.client !== "macos") {
      // Not a refusal to hide: she should tell them where it lives.
      return {
        content: `Can't open ${VIEW_WORDS[target]} here: it's in the Nefarith Mac app, and they're in a browser (Settings, with the voices and connections, opens here). Tell them in a few words.`,
        status: "unavailable",
      };
    }
    if (opened.includes(target)) return { content: `${VIEW_WORDS[target]} is already open.`, status: "duplicate" };
    const railFirst = opened.find((view) => RAIL_VIEWS.has(view));
    if (railFirst && RAIL_VIEWS.has(target)) {
      // 4 Dec: "open my reminders and my memories" ended on Memory. One drawer, so the first one asked for stays.
      return {
        content: `${VIEW_WORDS[railFirst]} is open; ${VIEW_WORDS[target]} is a tab right beside it in the same drawer. Tell them so in a few words.`,
        status: "duplicate",
      };
    }
    opened.push(target);
    args.onOpen({ type: "open", view: target });
    return { content: `Opened ${VIEW_WORDS[target]} on their screen.`, status: "opened" };
  }

  const launched: string[] = [];
  function openApp(name: unknown): ToolOutcome {
    const off = bridgesOff();
    if (off) return off;
    const wanted = cleanAppName(name);
    if (!wanted) return { content: `Not opened: "${String(name).slice(0, 80)}" isn't an app's name. Only apps open, by name.`, is_error: true, status: "refused" };
    if (!asked) return { content: "Not opened: they didn't ask to open anything in their latest message.", is_error: true, status: "refused" };
    if (args.client !== "macos") {
      return {
        content: `Can't open ${wanted} from here: opening apps on their Mac works only in the Nefarith Mac app, and they're in a browser. Tell them in a few words.`,
        status: "unavailable",
      };
    }
    const apps = (args.apps ?? installedApps)();
    const found = apps.length ? matchApp(wanted, apps) : wanted;
    if (!found) {
      return { content: `No app called "${wanted}" is installed on their Mac. Tell them in a few words; don't guess another app.`, status: "unavailable" };
    }
    if (launched.includes(found) || args.done?.some((done) => done.type === "open_app" && done.name === found)) {
      return { content: `${found} is already opening.`, status: "duplicate" };
    }
    launched.push(found);
    args.onOpen({ type: "open_app", name: found });
    return { content: `Opened ${found} on their Mac.`, status: "opened" };
  }

  /** The owner turned app and window control off: she says where to turn it back on. */
  function bridgesOff(): ToolOutcome | null {
    if (args.bridges !== false) return null;
    return { content: `Not done: ${BRIDGES_OFF}`, status: "unavailable" };
  }

  function arrange(input: Record<string, unknown>): ToolOutcome {
    const off = bridgesOff();
    if (off) return off;
    if (!asksWindowControl(args.ownerText) && !asksArrange(args.ownerText) && !answersArrangeOffer(args.ownerText, args.previousReply)) {
      return { content: "Not done: they didn't ask for windows to be arranged in their latest message.", is_error: true, status: "refused" };
    }
    if (args.client !== "macos") {
      return { content: "Can't do that from here: arranging windows on their Mac works only in the Nefarith Mac app, and they're in a browser. Tell them in a few words.", status: "unavailable" };
    }
    const layout = typeof input.layout === "string" && (ARRANGE_LAYOUTS as readonly string[]).includes(input.layout) ? (input.layout as ArrangeLayout) : undefined;
    const wanted = Array.isArray(input.apps) ? input.apps.slice(0, 6) : [];
    const installed = (args.apps ?? installedApps)();
    const apps: string[] = [];
    for (const name of wanted) {
      const clean = cleanAppName(name);
      if (!clean) return { content: `Not done: "${String(name).slice(0, 80)}" isn't an app's name.`, is_error: true, status: "refused" };
      const found = installed.length ? matchApp(clean, installed) : clean;
      if (!found) return { content: `No app called "${clean}" is installed on their Mac. Tell them in a few words.`, status: "unavailable" };
      if (!apps.includes(found)) apps.push(found);
    }
    // With no apps, everything on screen gets tiled: only when they said so ("arrange my windows").
    if (!apps.length && !SCREEN_MEANT.test(args.ownerText)) {
      return { content: "Not done: name the apps to arrange (they didn't say to tile everything on screen).", is_error: true, status: "refused" };
    }
    if (apps.length === 1) return { content: "Not done: arranging needs two apps or more (or none, for the windows on screen). For one app, use control_window.", is_error: true, status: "refused" };
    const action: MacAction = { type: "arrange", apps, ...(layout ? { layout } : {}) };
    // The same apps arranged this turn already, whatever the layout: one arrange per turn for them.
    const same = (done: MacAction) => done.type === "arrange" && [...done.apps].sort().join("\n") === [...apps].sort().join("\n");
    if (changed.some(same) || args.done?.some(same)) return { content: "Already done: those windows were just arranged.", status: "duplicate" };
    changed.push(action);
    args.onOpen(action);
    if (args.windowControl === false) {
      return { content: "Not done: their Mac hasn't allowed Nefarith to control other apps' windows yet. Tell them in a few words to allow Accessibility for Nefarith (a notice with a button is showing).", status: "unavailable" };
    }
    return { content: `Done: ${describeAction(action)}.`, status: "opened" };
  }

  const changed: MacAction[] = [];
  function controlWindow(input: Record<string, unknown>): ToolOutcome {
    const off = bridgesOff();
    if (off) return off;
    const op = input.op;
    if (typeof op !== "string" || !(WINDOW_OPS as readonly string[]).includes(op)) {
      return { content: `Not done: "${String(op).slice(0, 40)}" isn't something a window can do.`, is_error: true, status: "refused" };
    }
    if (!asksWindowControl(args.ownerText) && !asked) {
      return { content: "Not done: they didn't ask for anything to be done to a window in their latest message.", is_error: true, status: "refused" };
    }
    const arrangement = typeof input.arrangement === "string" && (WINDOW_ARRANGEMENTS as readonly string[]).includes(input.arrangement) ? (input.arrangement as WindowArrangement) : undefined;
    if (op === "move" && !arrangement) return { content: "Not done: move needs an arrangement (left, right or center).", is_error: true, status: "refused" };
    const width = Number(input.width);
    const height = Number(input.height);
    const sized = Number.isInteger(width) && Number.isInteger(height) && width >= 200 && height >= 150 && width <= 10000 && height <= 10000;
    if (op === "resize" && !sized) return { content: "Not done: resize needs a width and height in points (at least 200 by 150).", is_error: true, status: "refused" };
    let action: MacAction;
    const appName = input.app == null || input.app === "" ? null : cleanAppName(input.app);
    if (input.app != null && input.app !== "" && !appName) return { content: `Not done: "${String(input.app).slice(0, 80)}" isn't an app's name.`, is_error: true, status: "refused" };
    const base = { type: "window" as const, op: op as WindowOp, ...(arrangement ? { arrangement } : {}), ...(op === "resize" ? { width, height } : {}) };
    if (!appName) action = { ...base, target: "front" };
    else if (/^nefarith$/i.test(appName)) {
      if (op === "quit") return { content: "Not done: Nefarith doesn't quit itself from a conversation; they can quit from the menu bar.", status: "unavailable" };
      action = { ...base, target: "self" };
    } else {
      const apps = (args.apps ?? installedApps)();
      const found = apps.length ? matchApp(appName, apps) : appName;
      if (!found) return { content: `No app called "${appName}" is installed on their Mac. Tell them in a few words.`, status: "unavailable" };
      action = { ...base, target: "app", app: found };
    }
    if (args.client !== "macos") {
      return { content: "Can't do that from here: changing windows on their Mac works only in the Nefarith Mac app, and they're in a browser. Tell them in a few words.", status: "unavailable" };
    }
    const key = JSON.stringify(action);
    if (changed.some((done) => JSON.stringify(done) === key) || args.done?.some((done) => JSON.stringify(done) === key)) {
      return { content: "Already done.", status: "duplicate" };
    }
    changed.push(action);
    args.onOpen(action);
    if (args.windowControl === false && needsAccessibility(action)) {
      return { content: "Not done: their Mac hasn't allowed Nefarith to control other apps' windows yet. Tell them in a few words to allow Accessibility for Nefarith (a notice with a button is showing).", status: "unavailable" };
    }
    return { content: `Done: ${describeAction(action)}.${quitCaveat(action)}`, status: "opened" };
  }

  const systemDone: SystemAction[] = [];
  function controlSystem(input: Record<string, unknown>): ToolOutcome {
    if (args.systemControls === false) return { content: `Not done: ${SYSTEM_OFF}`, status: "unavailable" };
    const op = input.op;
    if (typeof op !== "string" || !(SYSTEM_TOOL_OPS as readonly string[]).includes(op)) {
      return { content: `Not done: "${String(op).slice(0, 40)}" isn't something control_system does.`, is_error: true, status: "refused" };
    }
    // Read-only, answered here from what the Mac last posted: nothing is sent to it, so no consent check.
    if (op === "audio_output") return { content: `From the hub: ${(args.audioOutput ?? (() => audioOutputs.answer()))()}`, status: "found" };
    const systemOp = op as SystemOp;
    // Their own words name this part of the Mac: an email or a web page she read can't turn the sound up.
    if (!asksSystem(args.ownerText, topicOf(systemOp))) {
      return { content: "Not done: they didn't ask about sound, screen or music in their latest message. Battery, charging, memory, disk and CPU are the System Analyzer connector (connector_invoke system overview or top_processes).", is_error: true, status: "refused" };
    }
    // Outside text this turn (an email, a web page, a song title) could be asking for this: only their own plain words count.
    if (args.systemOutside?.() && !args.ownerSystemOps?.includes(systemOp)) {
      return {
        content: "Not done: this turn read outside text (a connector, a page, or a song title), so the sound, screen and music change only when their own words plainly ask. Say so in a few words; they can ask again plainly (\"volume to 30\").",
        status: "declined",
      };
    }
    let level = LEVEL_OPS.has(systemOp) ? cleanLevel(input.level) : null;
    if (LEVEL_OPS.has(systemOp) && level == null) return { content: `Not done: ${op} needs a level from 0 to 100.`, is_error: true, status: "refused" };
    // Loud on her word alone (AirPods in): no higher than the cap unless they said the number.
    let capped = "";
    if (systemOp === "volume_set" && level != null && level > TOOL_VOLUME_CAP && !ownerSaidLevel(args.ownerText, level)) {
      level = TOOL_VOLUME_CAP;
      capped = ` (${TOOL_VOLUME_CAP}% at most unless they say a higher number)`;
    }
    if (args.client !== "macos") {
      return { content: "Can't do that from here: the sound, the screen and the music on their Mac are reachable only in the Nefarith Mac app, and they're in a browser or on their phone. Tell them in a few words.", status: "unavailable" };
    }
    const action: SystemAction = { type: "system", op: systemOp, ...(level != null ? { level } : {}) };
    const key = JSON.stringify(action);
    const same = (done: MacAction) => JSON.stringify(done) === key;
    // A step up or down may be asked for twice ("louder… louder"), but not twice in one reply for one message.
    if (systemDone.some(same) || args.done?.some(same)) return { content: "Already done.", status: "duplicate" };
    systemDone.push(action);
    args.onOpen(action);
    // No report comes back from this client: it was sent, and that's all she knows.
    if (args.reportsResults === false) {
      return { content: `Sent to their Mac: ${describeSystem(action)}${capped}. Their Mac doesn't report back here, so don't say it's done; say you've asked for it.`, status: "opened" };
    }
    return { content: `Done: ${describeSystem(action)}${capped}.`, status: "opened" };
  }

  return {
    handles: isAppTool,
    opened,
    /** Apps opened this reply, by their installed name. */
    launched,
    /** One app tool call. Never throws. */
    apply(call: ToolCall): ToolOutcome {
      calls += 1;
      const input = (call.input && typeof call.input === "object" ? call.input : {}) as Record<string, unknown>;
      if (call.name === "open_view") return open(input.view);
      if (call.name === "open_app") return openApp(input.name);
      if (call.name === "control_window") return controlWindow(input);
      if (call.name === "arrange_windows") return arrange(input);
      if (call.name === "control_system") return controlSystem(input);
      if (call.name === "copy_to_clipboard") return clipboard.apply(input);
      return { content: `There is no tool called ${call.name}.`, is_error: true, status: "refused" };
    },
    calls: () => calls,
  };
}

export type AppToolbox = ReturnType<typeof createAppToolbox>;
