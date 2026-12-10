import type { ToolDefinition } from "./memory-tools.ts";

/**
 * Sound, screen and music on the Mac (owner's plan: "media and system controls"): what's playing,
 * play and pause, the volume, the screen's brightness, the keyboard backlight and Do Not Disturb.
 *
 * Like opening apps and changing windows (app-actions.ts, mac-commands.ts), the hub only decides: a
 * clear sentence in the owner's own message ("turn it down", "volume to 30", "pause the music", "next
 * song", "brighter", "what's playing?") is read here and sent once, before she answers; anything less
 * clear is hers to do with `control_system`. Either way the action goes to the Mac app (native talk, or
 * the page through its host), which carries it out (SystemControls.swift) and reports what came of it
 * (mac-results.ts) before she says anything. From a browser or the iPhone she says it lives on the Mac.
 *
 * "Sound, screen and music" off (Settings › Permissions, `systemControls` in settings.ts, or
 * NEF_SYSTEM_CONTROLS=0): nothing here is read as a command, she has no tool for it, and the Mac refuses
 * any such action itself.
 */

export const SYSTEM_OPS = [
  "now_playing",
  "play",
  "pause",
  "next",
  "previous",
  "volume_set",
  "volume_up",
  "volume_down",
  "mute",
  "unmute",
  "brightness_set",
  "brightness_up",
  "brightness_down",
  "keyboard_set",
  "keyboard_up",
  "keyboard_down",
  "focus_on",
  "focus_off",
] as const;
export type SystemOp = (typeof SYSTEM_OPS)[number];

/**
 * Her tool's ops: the Mac's, and `audio_output`, which the hub answers itself from what the Mac last
 * posted (/api/mac/audio-output): read-only, never sent to the Mac.
 */
export const SYSTEM_TOOL_OPS = [...SYSTEM_OPS, "audio_output"] as const;
export type SystemToolOp = (typeof SYSTEM_TOOL_OPS)[number];

/** Ops that take a level, 0–100. */
export const LEVEL_OPS: ReadonlySet<SystemOp> = new Set<SystemOp>(["volume_set", "brightness_set", "keyboard_set"]);

/** A change (or, for now_playing, a look) on the Mac. `level` is a percentage for the *_set ops. */
export type SystemAction = { type: "system"; op: SystemOp; level?: number };

/** What the owner's words must be about for her to call each op (her tool's consent check). */
export type SystemTopic = "media" | "volume" | "brightness" | "keyboard" | "focus" | "audio";

export function topicOf(op: SystemToolOp): SystemTopic {
  if (op === "audio_output") return "audio";
  if (op === "now_playing" || op === "play" || op === "pause" || op === "next" || op === "previous") return "media";
  if (op.startsWith("volume") || op === "mute" || op === "unmute") return "volume";
  if (op.startsWith("brightness")) return "brightness";
  if (op.startsWith("keyboard")) return "keyboard";
  return "focus";
}

/**
 * Do Not Disturb has no public switch on macOS. She runs one of these two shortcuts, which the owner
 * makes once in the Shortcuts app (a "Set Focus" action: Do Not Disturb, turned on or off). Without
 * them the Mac says so, and she tells them what to make; nothing pretends it worked.
 */
export const FOCUS_SHORTCUTS = { on: "Nefarith Focus On", off: "Nefarith Focus Off" } as const;

/*
 * What the owner's own words must say for her to call control_system on each part of the Mac. Kept
 * narrow on purpose: words that open a topic in everyday speech ("read this out loud", "what's next on
 * my calendar", "play a game", "help me focus", "display the results", "sound advice") don't count, so
 * outside text she read can't ride on them.
 */
const TOPIC_WORDS: Record<SystemTopic, RegExp> = {
  // 10 Dec: "can you try playing the last media that was playing?" wasn't about the music.
  media: /\b(?:music|songs?|tracks?|media|spotify|apple music|album|playlist|podcast|tunes)\b|\bwhat(?:'s| is| am i) (?:playing|listening to)\b|\bwho (?:sings|is singing)\b|\b(?:pause|resume|unpause) (?:it|that|this|the music|playback)\b|\bwhat(?:ever)? (?:was|i was) (?:just )?(?:playing|listening to)\b|\bplay (?:or|\/) pause\b|\bpause (?:or|\/) play\b/i,
  volume: /\b(?:volume|louder|quieter|softer|too (?:loud|quiet)|mute|unmute|muted)\b|\bturn (?:it|that) (?:up|down)\b/i,
  brightness: /\b(?:brightness|brighter|brighten|dimmer)\b|\bdim (?:the |my )?(?:screen|display)\b|\b(?:screen|display) (?:is )?(?:too )?(?:dark|bright|darker)\b/i,
  keyboard: /\bkeyboard (?:back ?)?lights?\b|\bbacklight\b|\bkeyboard brightness\b/i,
  focus: /\b(?:do not disturb|dnd|focus mode)\b|\b(?:turn|switch) (?:on|off) (?:my )?focus\b|\bfocus (?:on|off)$/i,
  // Where the sound goes: "do I have my AirPods on?", "is it on the speakers?".
  audio: /\b(?:air ?pods|headphones?|earphones?|earbuds?|headsets?|beats|speakers?|audio output|sound output|bluetooth audio)\b/i,
};

/** The owner's message is about this part of the Mac: she may call control_system for it. */
export function asksSystem(ownerText: string, topic?: SystemTopic): boolean {
  const text = ownerText.replace(/[’]/g, "'");
  if (topic) return TOPIC_WORDS[topic].test(text);
  return Object.values(TOPIC_WORDS).some((re) => re.test(text));
}

/** A request or a question to her, not a remark: "can you…", "please…", "…?", "pause the music". */
const ASK_SHAPE = /\?|\b(?:can|could|would|will) you\b|\b(?:please|try|do you know|tell me|check)\b|^(?:[\w'’]+[\s,]+){0,3}?(?:play|pause|resume|unpause|skip|stop|mute|unmute|turn|set)\b/i;
/** Something control_system does about the music or the volume, not just a song being talked about. */
const ACT_WORDS = /\b(?:play(?:ing)?|pause|resume|unpause|skip|next|previous|stop|mute|unmute|louder|quieter|volume|put on|(?:which|what) (?:song|track|music))\b|\b(?:get|start)\b[^.?!]{0,30}\b(?:going|on|up)\b/i;
/** Asks for something else done with music: "sing me a song", "recommend some music". */
const NOT_THE_MAC = /\b(?:sing|singing|write|compose|recommend|suggest|make (?:me )?a playlist|favou?rite)\b/i;

/**
 * Their message asks her to do or check something with the music or the volume on the Mac now
 * ("can you try playing the last media that was playing?", "play or pause the music", "which song is
 * playing?"): she answers by calling control_system first. 10 Dec: three such asks got "I can't play
 * media from here" and no call.
 */
export function asksSystemNow(ownerText: string): boolean {
  const text = ownerText.replace(/[’]/g, "'");
  return (asksSystem(text, "media") || asksSystem(text, "volume")) && ACT_WORDS.test(text) && ASK_SHAPE.test(text) && !NOT_THE_MAC.test(text);
}

/** "Do I have my AirPods on?", "is the sound on the speakers?": a question about where the Mac's sound goes. */
export function asksAudioOutput(ownerText: string): boolean {
  const text = ownerText.replace(/[’]/g, "'");
  return asksSystem(text, "audio") && /\?|\b(?:do|does|am|are|is|can|could) (?:you|i|it|my)\b|\b(?:tell me|which|what)\b/i.test(text);
}

/** "turned the volume down to 40%", "checked what's playing": what was done, for her context line. */
export function describeSystem(action: SystemAction): string {
  const level = action.level ?? 0;
  switch (action.op) {
    case "now_playing": return "checked what's playing";
    case "play": return "pressed play";
    case "pause": return "paused the music";
    case "next": return "skipped to the next track";
    case "previous": return "went back a track";
    case "volume_set": return `set the volume to ${level}%`;
    case "volume_up": return "turned the volume up";
    case "volume_down": return "turned the volume down";
    case "mute": return "muted the sound";
    case "unmute": return "unmuted the sound";
    case "brightness_set": return `set the screen brightness to ${level}%`;
    case "brightness_up": return "made the screen brighter";
    case "brightness_down": return "dimmed the screen";
    case "keyboard_set": return level === 0 ? "turned the keyboard backlight off" : `set the keyboard backlight to ${level}%`;
    case "keyboard_up": return "turned the keyboard backlight up";
    case "keyboard_down": return "turned the keyboard backlight down";
    case "focus_on": return "turned on Do Not Disturb";
    case "focus_off": return "turned off Do Not Disturb";
  }
}

/** A level as a whole percentage, or null. */
export function cleanLevel(value: unknown): number | null {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  return rounded >= 0 && rounded <= 100 ? rounded : null;
}

/** The level is in the owner's own words ("set it to 90", "ninety percent"): her tool may go above `TOOL_VOLUME_CAP`. */
export function ownerSaidLevel(ownerText: string, level: number): boolean {
  const text = ownerText.toLowerCase().replace(/[\s-]+/g, " ");
  if (new RegExp(String.raw`(?<!\d)${level}(?!\d)`).test(text)) return true;
  return Object.entries(LEVEL_WORDS).some(([word, value]) => value === level && new RegExp(String.raw`\b${word}\b`).test(text));
}

/** The loudest her own call sets the volume to, unless the owner said the number (AirPods in, a forged "100"). */
export const TOOL_VOLUME_CAP = 70;

export const SYSTEM_TOOL_NAMES: readonly string[] = ["control_system"];

export const SYSTEM_TOOL: ToolDefinition = {
  name: "control_system",
  description:
    "Sound, screen and music on their Mac, when they ask: what's playing (now_playing), play, pause, next or previous for Music or Spotify (play resumes whatever was playing last), the volume (set, up, down, mute, unmute), the screen's brightness, the keyboard backlight, and Do Not Disturb (focus_on, focus_off); audio_output says where their Mac's sound goes now (AirPods, headphones, speakers), without changing anything. Anyone can do this; no summon. Works only in the Nefarith Mac app. The result says what happened, and for now_playing what's on; say only that. Not for battery, charging, memory, disk or CPU: those are the System Analyzer connector (connector_invoke system overview or top_processes).",
  input_schema: {
    type: "object",
    properties: {
      op: { type: "string", enum: [...SYSTEM_TOOL_OPS] },
      level: { type: "integer", minimum: 0, maximum: 100, description: "For volume_set, brightness_set and keyboard_set: the percentage (0 is off)." },
    },
    required: ["op"],
    additionalProperties: false,
  },
};

/** How she passes on what the Mac said is playing (her tool's result, or the hub's own now_playing). */
export const NOW_PLAYING_TELL =
  "That's what's playing on their Mac right now, straight from it: tell them that in a few words (if nothing is playing, say nothing is playing). It's live, so it outranks anything you saw on their screen earlier; don't talk about the screen.";

/** What she says when sound, screen and music control is off. */
export const SYSTEM_OFF =
  "changing the sound, the screen and the music on their Mac is turned off. Say so in a few words: they can turn it back on in Nefarith's Settings › Permissions, \"Sound, screen and music\".";

/*
 * Plain commands, read from one clause of the owner's message once mac-commands.ts has taken the
 * politeness off it ("hey Yuri, could you turn it down a bit please" → "turn it down a bit"). Each rule
 * matches the whole clause, so everyday speech never fires: "turn down the offer", "I'll pause for a
 * second", "skip it, let's talk about dinner", "what's on tonight?".
 */

const LEVEL_WORDS: Record<string, number> = {
  zero: 0, five: 5, ten: 10, fifteen: 15, twenty: 20, "twenty five": 25, thirty: 30, "thirty five": 35, forty: 40, "forty five": 45, fifty: 50,
  "fifty five": 55, sixty: 60, "sixty five": 65, seventy: 70, "seventy five": 75, eighty: 80, "eighty five": 85, ninety: 90, "ninety five": 95,
  hundred: 100, "a hundred": 100, "one hundred": 100, half: 50, "halfway": 50, max: 100, maximum: 100, full: 100, min: 0, minimum: 0,
};
const LEVEL = String.raw`(\d{1,3}|${Object.keys(LEVEL_WORDS).sort((a, b) => b.length - a.length).join("|").replace(/ /g, String.raw`[\s-]`)})(?:\s*(?:%|percent|per cent))?`;

function levelOf(said: string): number | null {
  const word = said.trim().replace(/[\s-]+/g, " ");
  if (/^\d+$/.test(word)) {
    const n = Number(word);
    return n <= 100 ? n : null;
  }
  return LEVEL_WORDS[word] ?? null;
}

const VOLUME_NOUN = String.raw`(?:the\s+|my\s+)?(?:volume|sound|music|audio)`;
const SCREEN = String.raw`(?:the\s+|my\s+)?(?:screen|display)`;
const KEYBOARD = String.raw`(?:the\s+|my\s+)?keyboard(?:\s+(?:backlight|back\s+light|light|lights|brightness|lighting))?|(?:the\s+)?(?:keyboard\s+)?backlight`;
const FOCUS = String.raw`(?:do\s+not\s+disturb|dnd|focus(?:\s+mode)?)`;
const A_BIT = String.raw`(?:\s+(?:a\s+)?(?:bit|little|touch|tad|notch|little bit|lot|bunch)(?:\s+more)?)?`;
const MUSIC = String.raw`(?:the\s+|my\s+|this\s+)?(?:music|song|track|media|playback|spotify|apple\s+music|podcast|tunes?)`;
/** "the last media that was playing", "what I was listening to": whatever played last. */
const LAST_PLAYED = String.raw`(?:(?:the\s+)?(?:last|previous)\s+(?:media|music|song|track|thing|one|audio)\s+(?:that\s+|which\s+|i\s+)?(?:was\s+|i\s+was\s+|i\s+had\s+)?(?:playing|listening\s+to|on)(?:\s+(?:before|earlier|last))?|what(?:ever)?\s+(?:was|i\s+was)\s+(?:just\s+)?(?:playing|listening\s+to|on)(?:\s+(?:before|earlier|last))?)`;

/**
 * `music`: only read when the Mac last said music is playing, or this chat's last turn was about the
 * music (`ReadContext.music`). These are the bare forms ("next one", "resume", "it's too loud") that
 * mean something else in everyday talk.
 */
type SystemRule = { re: RegExp; build: (m: RegExpMatchArray, context: ReadContext) => SystemAction | null; music?: boolean };

/** What reading a clause may lean on. `playing`: the Mac last said music is playing (for "play or pause"). */
export type ReadContext = { music?: boolean; playing?: boolean };
const op = (o: SystemOp) => (): SystemAction => ({ type: "system", op: o });
const leveled = (o: SystemOp, group = 1) => (m: RegExpMatchArray): SystemAction | null => {
  const level = levelOf(m[group] ?? "");
  return level == null ? null : { type: "system", op: o, level };
};
const upDown = (up: SystemOp, down: SystemOp, group = 1) => (m: RegExpMatchArray): SystemAction => ({ type: "system", op: /^(?:up|louder|brighter|higher|more)$/.test(m[group]!) ? up : down });

const SYSTEM_RULES: SystemRule[] = [
  // What's playing: "what's playing?", "what song is this?", "who sings this?".
  // 10 Dec: "Nef, uh, do you know which song is playing right now?" went to her, and she answered from an old look at the screen.
  {
    re: /^(?:(?:do|did)\s+you\s+know\s+|(?:can|could)\s+you\s+(?:tell|check)\s+(?:me\s+)?|tell\s+me\s+|check\s+)?(?:what|which)\s+(?:song|track|music)(?:'s|\s+is)?\s+(?:playing|on)(?:\s+(?:right\s+)?now)?$|^(?:do\s+you\s+know\s+|(?:can|could)\s+you\s+(?:tell|check)\s+(?:me\s+)?)what(?:'s|\s+is)\s+playing(?:\s+(?:right\s+)?now)?$/,
    build: op("now_playing"),
  },
  {
    re: /^(?:(?:tell me\s+)?what(?:'s| is)\s+(?:playing|this song|that song|the song|this track|this music|on spotify|playing on spotify)(?:\s+(?:right\s+)?now)?|what\s+(?:song|track|music)\s+(?:is\s+)?(?:this|that|playing|on)(?:\s+(?:right\s+)?now)?|what\s+(?:song|track)(?:'s| is)\s+(?:this|that|playing|on)(?:\s+(?:right\s+)?now)?|what\s+am\s+i\s+listening\s+to(?:\s+(?:right\s+)?now)?|who(?:'s| is)\s+(?:singing|playing)\s+(?:this|that)(?:\s+song)?|who\s+sings\s+(?:this|that)(?:\s+song)?|what(?:'s| is)\s+the\s+name\s+of\s+(?:this|that)\s+(?:song|track)|is\s+(?:anything|something|music)\s+playing)$/,
    build: op("now_playing"),
  },
  // Playback.
  { re: new RegExp(String.raw`^(?:pause|stop)\s+${MUSIC}(?:\s+for\s+(?:a\s+)?(?:bit|sec|second|moment|minute))?$`), build: op("pause") },
  { re: /^pause(?:\s+(?:it|that|this))?(?:\s+for\s+(?:a\s+)?(?:bit|sec|second|moment|minute))?$/, build: op("pause"), music: true },
  { re: new RegExp(String.raw`^(?:resume|unpause|restart|continue)\s+${MUSIC}$|^(?:play|start|put)\s+(?:the\s+)?(?:music|song)\s+(?:again|back on)$|^(?:play|put on)\s+(?:some\s+|the\s+)?music$`), build: op("play") },
  { re: /^(?:resume|unpause)(?:\s+(?:it|that|playing|playback))?$|^(?:keep|carry on|continue)\s+playing$/, build: op("play"), music: true },
  // 10 Dec: "can you try playing the last media that was playing?" and "resume what was playing": play picks up whatever played last.
  { re: new RegExp(String.raw`^(?:play|resume|unpause|put\s+on|start|restart)\s+(?:again\s+)?${LAST_PLAYED}(?:\s+again)?$`), build: op("play") },
  // 10 Dec: "Could you play the music or pause the music?": one or the other, by what the Mac last said.
  {
    re: new RegExp(String.raw`^(?:play\s+(?:${MUSIC}\s+)?or\s+pause|pause\s+(?:${MUSIC}\s+)?or\s+play|play\s*/\s*pause)(?:\s+${MUSIC})?(?:\s+or\s+(?:something|whatever))?$`),
    build: (_m, context) => ({ type: "system", op: context.playing ? "pause" : "play" }),
  },
  { re: /^(?:(?:play|go to|skip to)\s+(?:the\s+)?)?next\s+(?:song|track)$|^skip\s+(?:this|that|the)\s+(?:song|track)$|^skip\s+(?:song|track)$/, build: op("next") },
  { re: /^(?:(?:play|go to|skip to)\s+(?:the\s+)?)?next(?:\s+one)?$|^skip(?:\s+(?:it|this|that))?(?:\s+one)?$/, build: op("next"), music: true },
  { re: /^(?:(?:play|go to|go back to)\s+(?:the\s+)?)?(?:previous|last)\s+(?:song|track)(?:\s+again)?$|^(?:go\s+)?back\s+(?:a|one)\s+(?:song|track)$/, build: op("previous") },
  { re: /^(?:(?:play|go back to)\s+(?:the\s+)?)?(?:previous|last)\s+one(?:\s+again)?$/, build: op("previous"), music: true },
  // Volume to a level: "volume to 30", "volume 30", "set the volume to 30 percent", "turn it up to 80".
  { re: new RegExp(String.raw`^(?:(?:turn|set|put|change|bring|make|get)\s+)?${VOLUME_NOUN}\s+(?:up\s+|down\s+)?(?:(?:to|at)\s+)?${LEVEL}$`), build: leveled("volume_set") },
  // "Turn it up to 11" is a joke, not 11%: only round numbers.
  { re: new RegExp(String.raw`^(?:turn|crank)\s+(?:it|that)\s+(?:up|down)\s+to\s+${LEVEL}$`), build: (m) => { const action = leveled("volume_set")(m); return action && action.level! % 5 === 0 ? action : null; } },
  // Up and down: "turn it down", "turn the music up a bit", "turn down the volume", "volume up", "louder".
  { re: new RegExp(String.raw`^(?:turn|crank)\s+(?:it|that|${VOLUME_NOUN})\s+(up|down)${A_BIT}$|^bring\s+${VOLUME_NOUN}\s+(up|down)${A_BIT}$`), build: (m) => upDown("volume_up", "volume_down")([m[0], m[1] ?? m[2]] as unknown as RegExpMatchArray) },
  { re: new RegExp(String.raw`^bring\s+(?:it|that)\s+(up|down)${A_BIT}$`), build: upDown("volume_up", "volume_down"), music: true },
  { re: new RegExp(String.raw`^(?:turn|crank|bring)\s+(up|down)\s+${VOLUME_NOUN}${A_BIT}$`), build: upDown("volume_up", "volume_down") },
  { re: new RegExp(String.raw`^${VOLUME_NOUN}\s+(up|down)${A_BIT}$`), build: upDown("volume_up", "volume_down") },
  { re: new RegExp(String.raw`^(?:make\s+(?:it|that|${VOLUME_NOUN})\s+)?(?:a\s+(?:bit|little|touch|tad|lot)\s+)?(louder|quieter|softer)${A_BIT}$`), build: (m) => ({ type: "system", op: m[1] === "louder" ? "volume_up" : "volume_down" }) },
  { re: /^(?:the|this|that) (?:music|song|track|sound|volume) is\s+(?:way\s+|much\s+|a\s+bit\s+|a\s+little\s+)?too\s+(loud|quiet)$/, build: (m) => ({ type: "system", op: m[1] === "loud" ? "volume_down" : "volume_up" }) },
  { re: /^(?:it's|that's|this is|it is)\s+(?:way\s+|much\s+|a\s+bit\s+|a\s+little\s+)?too\s+(loud|quiet)$/, build: (m) => ({ type: "system", op: m[1] === "loud" ? "volume_down" : "volume_up" }), music: true },
  { re: /^(?:mute|silence)(?:\s+(?:the\s+|my\s+)?(?:sound|volume|audio|mac|computer|speakers|everything|music))?$/, build: op("mute") },
  { re: /^unmute(?:\s+(?:the\s+|my\s+)?(?:sound|volume|audio|mac|computer|speakers|everything|music|it))?$|^(?:turn|put)\s+(?:the\s+)?sound\s+back\s+on$/, build: op("unmute") },
  // The screen: "brighter", "dim the screen", "brightness to 70", "turn the brightness down".
  { re: new RegExp(String.raw`^(?:(?:turn|set|put|change|bring|make)\s+)?(?:the\s+)?(?:screen\s+|display\s+)?brightness\s+(?:(?:to|at)\s+)?${LEVEL}$`), build: leveled("brightness_set") },
  // "turn the screen brighter", "make it darker".
  { re: new RegExp(String.raw`^(?:turn|make|get)\s+${SCREEN}\s+(?:a\s+(?:bit|little|touch|tad|lot)\s+)?(brighter|dimmer|darker|up|down)${A_BIT}$|^make\s+it\s+(?:a\s+(?:bit|little|touch|tad|lot)\s+)?(brighter|dimmer|darker)${A_BIT}$|^(?:turn|bring)\s+(up|down)\s+${SCREEN}$`), build: (m) => ({ type: "system", op: /^(?:brighter|up)$/.test(m[1] ?? m[2] ?? m[3]!) ? "brightness_up" : "brightness_down" }) },
  { re: new RegExp(String.raw`^(?:make\s+${SCREEN}\s+)?(?:a\s+(?:bit|little|touch|tad|lot)\s+)?(brighter|dimmer)${A_BIT}$|^make\s+${SCREEN}\s+(?:a\s+(?:bit|little|touch|tad|lot)\s+)?(darker)${A_BIT}$`), build: (m) => ({ type: "system", op: m[1] === "brighter" ? "brightness_up" : "brightness_down" }) },
  { re: new RegExp(String.raw`^(?:turn|bring|put)\s+(?:the\s+)?(?:screen\s+|display\s+)?brightness\s+(up|down)${A_BIT}$|^(?:turn|bring)\s+(up|down)\s+(?:the\s+)?(?:screen\s+|display\s+)?brightness${A_BIT}$|^(?:screen\s+)?brightness\s+(up|down)$`), build: (m) => ({ type: "system", op: (m[1] ?? m[2] ?? m[3]) === "up" ? "brightness_up" : "brightness_down" }) },
  { re: new RegExp(String.raw`^(dim|brighten)\s+${SCREEN}${A_BIT}$`), build: (m) => ({ type: "system", op: m[1] === "brighten" ? "brightness_up" : "brightness_down" }) },
  // The keyboard backlight.
  { re: new RegExp(String.raw`^(?:turn|switch|put)\s+(on|off)\s+(?:${KEYBOARD})$|^(?:turn|switch|put)\s+(?:${KEYBOARD})\s+(on|off)$|^(?:${KEYBOARD})\s+(on|off)$`), build: (m) => ({ type: "system", op: "keyboard_set", level: (m[1] ?? m[2] ?? m[3]) === "on" ? 50 : 0 }) },
  { re: new RegExp(String.raw`^(?:(?:turn|set|put|change|bring|make)\s+)?(?:${KEYBOARD})\s+(?:to|at)\s+${LEVEL}$`), build: leveled("keyboard_set") },
  { re: new RegExp(String.raw`^(?:turn|bring)\s+(?:${KEYBOARD})\s+(up|down)${A_BIT}$|^(?:turn|bring)\s+(up|down)\s+(?:${KEYBOARD})${A_BIT}$|^(?:make\s+)?(?:${KEYBOARD})\s+(brighter|dimmer)$`), build: (m) => ({ type: "system", op: /^(?:up|brighter)$/.test(m[1] ?? m[2] ?? m[3]!) ? "keyboard_up" : "keyboard_down" }) },
  // Do Not Disturb.
  { re: new RegExp(String.raw`^(?:turn|switch|put)\s+(on|off)\s+${FOCUS}$|^(?:turn|switch)\s+${FOCUS}\s+(on|off)$`), build: (m) => ({ type: "system", op: (m[1] ?? m[2]) === "on" ? "focus_on" : "focus_off" }) },
  { re: new RegExp(String.raw`^(enable|start|disable|stop|end|exit|leave)\s+${FOCUS}$`), build: (m) => ({ type: "system", op: /^(?:enable|start)$/.test(m[1]!) ? "focus_on" : "focus_off" }) },
  { re: /^(?:put|set)\s+(?:me|my mac|the mac|my computer)\s+(?:on|in|into)\s+(?:do\s+not\s+disturb|dnd|focus(?:\s+mode)?)$|^(?:go\s+)?(?:in|into)\s+do\s+not\s+disturb(?:\s+mode)?$/, build: op("focus_on") },
];

/** One clause, its politeness already taken off (mac-commands.ts `commandCore`): a plain sound, screen or music command, or null. */
export function readSystem(core: string, context: ReadContext = {}): SystemAction | null {
  if (!core || core.length > 80) return null;
  const text = core.replace(/[’]/g, "'").replace(/\s+/g, " ").trim();
  for (const rule of SYSTEM_RULES) {
    if (rule.music && !context.music) continue;
    const m = text.match(rule.re);
    if (!m) continue;
    const action = rule.build(m, context);
    if (action) return action;
  }
  return null;
}

/*
 * Headphones (the Mac's default output changed). The Mac app posts what it switched to, only with
 * "Notice headphones" on; the next reply within a few minutes gets one line about it, once, so she can
 * mention it in passing if it fits. Nothing is said on its own: AirPods come and go all day.
 */

export const AUDIO_OUTPUT_KINDS = ["speakers", "headphones", "bluetooth", "airpods", "display", "usb", "other"] as const;
export type AudioOutputKind = (typeof AUDIO_OUTPUT_KINDS)[number];
export type AudioOutput = { name: string; kind: AudioOutputKind; headphones: boolean };

/** How long a switch stays news for her. */
export const AUDIO_OUTPUT_FRESH_MS = 10 * 60_000;

export function createAudioOutputState(freshMs = AUDIO_OUTPUT_FRESH_MS) {
  let current: (AudioOutput & { at: number; told: boolean }) | null = null;
  return {
    /** The Mac's output now. A repeat of the same device isn't news. */
    set(output: AudioOutput, now = Date.now()): void {
      if (current && current.name === output.name && current.kind === output.kind) return;
      // The first value since the hub started is where things already stand (the Mac posts it at launch and
      // when its page loads), not a switch: nothing to mention. Back to the speakers before she ever said
      // anything about a switch: nothing either.
      const told = !current || (!output.headphones && !current.told);
      current = { ...output, at: now, told };
    },
    current: (): AudioOutput | null => (current ? { name: current.name, kind: current.kind, headphones: current.headphones } : null),
    /**
     * Where the sound goes, as the Mac last said, for her answer to "do I have my AirPods on?" (control_system
     * audio_output, or the line on a message that asks). Leaves the once-only mention (`take`) alone.
     */
    answer(now = Date.now()): string {
      if (!current) {
        return "their Mac hasn't said where its sound goes since the hub started (it reports that only with \"Notice headphones\" on in the Nefarith Mac app's Settings). Say you can't tell right now, and why, in a few words; don't guess.";
      }
      const ago = Math.round((now - current.at) / 60_000);
      const since = ago < 1 ? "just now" : ago < 90 ? `${ago} min ago` : `${Math.round(ago / 60)} h ago`;
      const where = current.headphones ? `${current.name} (headphones)` : `${current.name} (not headphones)`;
      return `their Mac's sound goes to ${where}: the Mac said so when it last changed, ${since}, and it tells the hub each time it changes. Answer from that, in a few words.`;
    },
    /** Her context line about a fresh switch, once; null when there's nothing new. */
    take(now = Date.now()): string | null {
      if (!current || current.told || now - current.at > freshMs) return null;
      current.told = true;
      const what = current.headphones ? `put on ${current.name}` : `switched their Mac's sound back to ${current.name}`;
      return `[context] A few minutes ago they ${what}. Only if it fits, mention it in a few words in passing (no more than that); never ask about it.`;
    },
  };
}

export const audioOutputs = createAudioOutputState();

/**
 * Her reply says a sound, screen or music change happened ("Turned it down.", "Paused it.", "Volume's at
 * 30 now."), for the check that a call was really made. A question offers; it doesn't claim.
 */
export function claimsSystemChange(reply: string): boolean {
  const text = reply
    .replace(/[’]/g, "'")
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !sentence.trim().endsWith("?"))
    .join(" ");
  return /\b(?:turned (?:it|that|the (?:volume|sound|music|brightness|keyboard\w*)) (?:up|down|off|on)|turning (?:it|that|the (?:volume|sound|music)) (?:up|down)|paused|pausing (?:it|the music|that)|skipped|skipping (?:it|this|that|ahead)|muted|unmuted|dimmed|dimming|brightened|brightening|(?:volume|brightness)(?:'s| is) (?:at|now|up|down)|set (?:the )?(?:volume|brightness) to|do not disturb is (?:on|off)|(?:resumed|resuming) (?:it|the music|playback))\b/i.test(text);
}

/*
 * Whether the Mac last said music is playing (MediaWatch.swift posts it on every change). Bare forms
 * like "next one" or "it's too loud" are read as commands only while it is, or right after a turn
 * about the music (run-turn.ts).
 */
export function createMusicState(staleMs = 6 * 60 * 60_000) {
  let state: { playing: boolean; at: number } | null = null;
  return {
    set(playing: boolean, now = Date.now()): void {
      state = { playing, at: now };
    },
    playing(now = Date.now()): boolean {
      return Boolean(state?.playing && now - state.at < staleMs);
    },
  };
}

export const musicState = createMusicState();

/** A turn's actions were about the music (play, pause, skip, what's playing). */
export function aboutMusic(actions: readonly { type: string; op?: string }[]): boolean {
  return actions.some((action) => action.type === "system" && action.op != null && topicOf(action.op as SystemOp) === "media");
}
