import type { ToolCall, ToolDefinition, ToolOutcome } from "./memory-tools.ts";

/**
 * Opening the app's own screens for the owner ("bring up Settings", "show me
 * my reminders"). The hub only decides; the page carries it out: its own
 * panels anywhere, and the native windows (Settings, guide, setup) through
 * the Mac app's bridge (apps/web/src/nativeBridge.ts).
 *
 * Nothing here touches the machine itself. Other apps and System Settings
 * stay out of reach, so a companion says plainly she can't open those.
 */

export const APP_VIEWS = [
  "settings",
  "settings.chat",
  "settings.voice",
  "settings.shortcuts",
  "settings.permissions",
  "settings.appearance",
  "settings.services",
  "guide",
  "setup",
  "memory",
  "reminders",
  "logs",
  "chats",
] as const;
export type AppView = (typeof APP_VIEWS)[number];

/**
 * Screens only a native app has. In a browser they can't be opened. Settings
 * and its voice section open the page's own shared Settings panel there.
 */
const NATIVE_ONLY = new Set<AppView>(
  APP_VIEWS.filter((view) => (view.startsWith("settings.") && view !== "settings.voice") || view === "guide" || view === "setup"),
);

/** Who is showing the page: the Mac app, or a plain browser (self-hosted, phone). */
export type ClientKind = "macos" | "web";

export function clientKind(header: unknown): ClientKind {
  return typeof header === "string" && header.trim().toLowerCase() === "macos" ? "macos" : "web";
}

/** The `action` event a turn sends when a screen should open. */
export type AppActionEvent = { type: "open"; view: AppView };

export const APP_TOOL_NAMES = ["open_view"] as const;

/** Sent after the reminder tools on every reply, in this fixed order: part of the cached prefix. */
export const APP_TOOLS: readonly ToolDefinition[] = Object.freeze([
  {
    name: "open_view",
    description:
      "Open one of this app's own screens when the owner asks to see or open it (\"bring up Settings\", \"show me my reminders\", \"open the voice settings\", \"show me the guide again\"). Anyone can do this; no summon. Only this app's screens: other apps, files and the Mac's System Settings are out of reach. The result says whether it opened.",
    input_schema: {
      type: "object",
      properties: {
        view: {
          type: "string",
          enum: [...APP_VIEWS],
          description:
            "settings (or one section: settings.chat for the chat model and keys, settings.voice, settings.shortcuts, settings.permissions, settings.appearance, settings.services), guide (the quick tour of where things are), setup (the first-run setup), memory (what you remember about them), reminders, logs, chats (past conversations).",
        },
      },
      required: ["view"],
      additionalProperties: false,
    },
  },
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
  /(?:^|[.!?]\s+|,\s*)(?:(?:sure|okay|ok|fine|right|yep|alright)[,.!]?\s+)?(?:(?:i'll|i will|let me|i'm|i am|i've)\s+(?:just\s+|go(?:nna)?\s+)?(?:open(?:ing|ed)?|bring(?:ing)? (?:it |that |them )?up|pull(?:ing)? (?:it |that |them )?up|show(?:ing)? you)|opening (?:it|that|them|the|your|up))\b/i;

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
  "[context] You told them you'd open a screen, but you didn't call open_view, so nothing opened. If they asked to see one of this app's screens, call open_view now with it. Write no words: nothing you write now is shown. If there's nothing to open, reply with nothing.";

const VIEW_WORDS: Record<AppView, string> = {
  settings: "Settings",
  "settings.chat": "the chat settings",
  "settings.voice": "the voice settings",
  "settings.shortcuts": "the shortcut settings",
  "settings.permissions": "the permission settings",
  "settings.appearance": "the appearance settings",
  "settings.services": "the hub and voice settings",
  guide: "the quick guide",
  setup: "setup",
  memory: "the memory panel",
  reminders: "the reminders panel",
  logs: "the logs",
  chats: "the chat list",
};

/** One reply's app actions. Each opened view becomes an `action` event; the same view opens once. */
export function createAppToolbox(args: {
  ownerText: string;
  client: ClientKind;
  onOpen: (event: AppActionEvent) => void;
  /** Her reply just before the owner's message: a short answer to her offer to open something counts as asking. */
  previousReply?: string;
}) {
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
        content: `Can't open ${VIEW_WORDS[target]} here: it's in the Nefarith Mac app, and they're in a browser (the voice settings open here). Tell them in a few words.`,
        status: "unavailable",
      };
    }
    if (opened.includes(target)) return { content: `${VIEW_WORDS[target]} is already open.`, status: "duplicate" };
    opened.push(target);
    args.onOpen({ type: "open", view: target });
    return { content: `Opened ${VIEW_WORDS[target]} on their screen.`, status: "opened" };
  }

  return {
    handles: isAppTool,
    opened,
    /** One app tool call. Never throws. */
    apply(call: ToolCall): ToolOutcome {
      calls += 1;
      const input = (call.input && typeof call.input === "object" ? call.input : {}) as Record<string, unknown>;
      if (call.name === "open_view") return open(input.view);
      return { content: `There is no tool called ${call.name}.`, is_error: true, status: "refused" };
    },
    calls: () => calls,
  };
}

export type AppToolbox = ReturnType<typeof createAppToolbox>;
