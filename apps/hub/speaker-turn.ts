import { asksArrange, asksForInfo, promisesWindowChange, BRIDGES_OFF, MAC_TOOL_NAMES, quitCaveat, asksToOpen, asksWindowChange, asksWindowControl, claimsToOpen, claimsWindowChange, installedApps, createAppToolbox, deniesOpening, describeAction, needsAccessibility, OPEN_NOTE, viewNamed, type ClientKind, type MacAction } from "./app-actions.ts";
import { randomUUID } from "node:crypto";
import {
  arrivalNote,
  parseHandoffDirective,
  stripHandoffFromSentences,
  systemPromptFor,
  type AgentId,
  type AgentRecord,
  type HandoffAction,
  type VoiceLocale,
} from "./agents.ts";
import { addressedAgents } from "./address.ts";
import { appsNamed, parseMacCommands } from "./mac-commands.ts";
import { asksAudioOutput, asksSystem, asksSystemNow, audioOutputs, claimsSystemChange, NOW_PLAYING_TELL, SYSTEM_OFF, SYSTEM_TOOL_NAMES } from "./system-controls.ts";
import type { MacOutcome, MacResult, MacResults } from "./mac-results.ts";
import { macRequests, type MacRequests } from "./mac-requests.ts";
import { hidesWordsBetweenTools, type LookAttachment } from "./anthropic.ts";
import type { ChatClient } from "./chat-backend.ts";
import { gushesAbout, heavyPersonalNews, heuristicMood, looksLikeJoke } from "./appraisal.ts";
import { playfulScare } from "./hard-moments.ts";
import { careFor, chimeInCare, HELP_SAID, riskElsewhere, sentenceMood, shapeMood, STEADY_MOOD, whisperRecent, whisperState } from "./care.ts";
import type { Config } from "./config.ts";
import type { Db, Message, Thread } from "./db.ts";
import { createDirectiveGate, isDirective, stripControlTags } from "./directive-gate.ts";
import { parseReply } from "./emotion.ts";
import { answerToProposal, correctionConsent, ownerAskedToRemember, statedPreference } from "./memory-intent.ts";
import { asksMoreThanKeeping, correctiveNote, createMemoryToolbox, HUB_TOOLS, memoryClaim, roundGuidance, roundSettled, type MemoryToolbox, type ToolOutcome } from "./memory-tools.ts";
import {
  asksReminder,
  claimsReminderSet,
  REMINDER_NOT_SET,
  CONTEXT_LIMIT,
  createReminderToolbox,
  mentionsReminders,
  mentionsTime,
  ownerTimeZone,
  RECENT_FIRED_MS,
  reminderView,
  type ReminderToolbox,
} from "./reminders.ts";
import type { LiveSpeech } from "./live-speech.ts";
import { labelForTool, toolTag, type StatusTrack } from "./status-labels.ts";
import { syncNotes } from "./notes.ts";
import { createTurnTrace } from "./turn-trace.ts";
import { claimsNothing } from "./connectors/asked-days.ts";
import { asConnectorCall, claimsChange, consentAskOnly, createConnectorToolbox, deniesConnectorAbility, dropChangeWords, LIFEOS_ADD_TOOL, lifeosAddsOn, promisesChange, promisesChangeNow, promisesLookup, readBackSentence, readBackTail, statesChangeDetails, writesReadBack } from "./connectors/tools.ts";
import { createNoteToolbox, noteClaim, noteCorrectiveNote, notesForTurn, shownWhole, type NoteToolbox } from "./note-tools.ts";
import { analyzeTask, asksForModel, type TaskAnalysis } from "./task-analyzer.ts";
import { createSpeechReader, displayText, type Emotion, type SpokenSentence } from "./sentences.ts";
import type { SpeechJobs } from "./speech-job.ts";
import { legacyEmotion, moodFor, settleMood as settle, type ReplyMood } from "./mood.ts";
import { extractMoodLines } from "./mood-line.ts";
import { dropMetaLead, dropNarratedLines, dropNarration, dropPlans, dropRefusalNarration, dropSentencesWhere, firstPersonSelf, isMachineryTalk, dropToolCallText, selfMentions, selfNames, stripEmoji, stripSelfLabels } from "./reply-filter.ts";
import { callsByCastName, replyLanguage, turnContext } from "./turn-context.ts";
import { focusLine, mayBeRisk, memoryKeeper, offered, refersBack, repeatGuard, replyTokenCap, shapeLine, toolRoundLength, turnShape, type TurnShape } from "./reply-shape.ts";
import type { CameraMode } from "./camera-mode.ts";
import { createFillTool, screenFields as hubScreenFields, type ScreenFields } from "./form-fill.ts";
import { LOOK_APP_REFUSAL, lookDroppedNote, lookTaintOutcome, lookTaintRefusal, type Look, type LookKind } from "./capture.ts";
import { compactRequests, estimateUsd, tokenColumns, type LogUsage } from "./usage.ts";
import type { RequestTokens } from "./pricing.ts";

/** A cast name tag a reply opened with ("[Ellie] …"); never shown or saved. */
export const LEAD_NAME_TAG =
  /^\s*(?:\[(?:nef|nefarith|yuri|capella|ellie|amethyst|amy|sonora|sunny)(?: said)?\]|#{1,3}\s*(?:nef|nefarith|yuri|capella|ellie|amethyst|amy|sonora|sunny)\b[^\n]*\n|\*\*(?:nef|nefarith|yuri|capella|ellie|amethyst|amy|sonora|sunny):?\*\*:?|(?:nef|nefarith|yuri|capella|ellie|amethyst|amy|sonora|sunny):|(?:nef|nefarith|yuri|capella|ellie|amethyst|amy|sonora|sunny)[ \t]*\n)\s*/i;

/** A job someone else might take: "can you rename…", "make a list", "ask Yuri", "can someone…". */
const JOB_ASK =
  /\b(?:can|could|would|will) (?:you|someone|somebody|anyone)\b[^.?!]*\b(?:make|write|draft|rename|fix|build|set up|book|plan|schedule|find|look up|organi[sz]e|clean|move|send|create|review|check|sort|draw|design|translate|summari[sz]e|research|code|debug)\b|^(?:please\s+)?(?:make|write|draft|rename|fix|build|set up|book|plan|schedule|find|look up|organi[sz]e|create|review|sort|draw|design|translate|summari[sz]e|research)\b|\b(?:ask|get|bring in|bring|call|have)\s+(?:someone|somebody|the others?|another|nef|nefarith|yuri|capella|ellie|amethyst|amy|sonora|sunny)\b|\bsomeone else\b/i;

export function mayHandOff(ownerText: string, speakerId: string): boolean {
  if (addressedAgents(ownerText).some((id) => id !== speakerId)) return true;
  return JOB_ASK.test(ownerText.trim());
}

/** Where the owner's words came from. Not used to branch yet. */
export type InputSource = "typed" | "voice";

/** Sends one named event to whoever is listening to the turn (an SSE stream today). */
export type TurnEmit = (event: string, data: unknown) => void;

/** How a speaker came on stage for this turn. */
export type Arrival = {
  from: AgentRecord;
  reason: string;
  calledByOwner?: boolean;
  /** Everyone the owner asked at once, in order. */
  together?: string[];
  /** This speaker answers first among several asked. */
  first?: boolean;
  /** At a roundtable (roundtable.ts): her context line is this, in place of the arrival note. */
  table?: { note: string; brief: boolean };
};

export type SpeakerTurnDeps = {
  cfg: Config;
  db: Db;
  /** The chat backend (Anthropic or an OpenAI-compatible one, chat-backend.ts). */
  anthropic: ChatClient;
  agents: Map<AgentId, AgentRecord>;
  liveSpeech: LiveSpeech;
  speech: SpeechJobs;
  logUsage: LogUsage;
  log: { warn(obj: unknown, msg: string): void; info?(msg: string): void };
  /** The clock (tests pass their own); the roundtable's spend window reads it. */
  now?: () => Date;
  /** Where the Mac's action results arrive (mac-results.ts); the hub's own registry unless a test passes one. */
  macResults?: MacResults;
  /** The channel to the Mac app for a screen or camera picture (mac-requests.ts); the hub's own unless a test passes one. */
  macRequests?: Pick<MacRequests, "ask">;
  /** How long a spoken screen or camera ask waits after her lead before the picture is sent (capture.ts LOOK_VOICE_PAUSE_MS); tests shorten it. */
  lookPauseMs?: number;
  /** Camera mode (camera-mode.ts): app.ts passes the hub's own so its routes and events see the same state. */
  cameraMode?: CameraMode;
  /** The latest screen look's text fields (form-fill.ts); the hub's own unless a test passes one. */
  screenFields?: ScreenFields;
};

/** What the hub read as plain Mac commands this turn, and (when the Mac reports) what came of each. */
export type MacCommandDone = { actions: MacAction[]; missing?: string[]; carriedOut: boolean; windowControl?: boolean; outcomes?: MacOutcome[] };

/**
 * Her tools with "Let her control apps and windows" off (the app and window ones are gone; open_view stays)
 * and with "Sound, screen and music" off (control_system is gone). Four fixed lists, so each stays a cached prefix.
 */
const TOOL_SETS = new Map(
  [true, false].flatMap((bridges) =>
    [true, false].flatMap((system) =>
      [true, false].map((lifeos) => [
        `${bridges}/${system}/${lifeos}`,
        Object.freeze([
          ...HUB_TOOLS.filter((tool) => (bridges || !MAC_TOOL_NAMES.includes(tool.name)) && (system || !SYSTEM_TOOL_NAMES.includes(tool.name))),
          // LifeOS's add with its real fields, last, while LifeOS can take changes (tools.ts `LIFEOS_ADD_TOOL`).
          ...(lifeos ? [LIFEOS_ADD_TOOL] : []),
        ]),
      ] as const),
    ),
  ),
);
export function toolsFor(bridges: boolean, systemControls: boolean, lifeosAdds = false) {
  return TOOL_SETS.get(`${bridges}/${systemControls}/${lifeosAdds}`)!;
}

/** "turned the volume down: now 40%", "checked what's playing: Spotify, …": a sound, screen or music action with what the Mac said of it. */
function describeOutcome(outcome: MacOutcome): string {
  const detail = outcome.action.type === "system" && outcome.result?.status === "done" ? outcome.result.detail : undefined;
  return detail ? `${describeAction(outcome.action)} (${detail})` : describeAction(outcome.action);
}

/** Her context's account of the hub's own commands: done, didn't happen (and why), or not confirmed. */
export function macReport(command: MacCommandDone): { done?: string; failed?: string; partial?: string; unconfirmed?: string } {
  const join = (items: string[]) => (items.length ? items.join(", then ") : undefined);
  if (!command.outcomes) return { done: join(command.actions.map(describeAction)) };
  const done = command.outcomes.filter((outcome) => outcome.result?.status === "done");
  const failed = command.outcomes.filter((outcome) => outcome.result && outcome.result.status !== "done" && outcome.result.status !== "partial");
  // 5 Dec: three windows tiled side by side, two overlapping a little, and she said "That didn't work".
  const partial = command.outcomes.filter((outcome) => outcome.result?.status === "partial");
  const unconfirmed = command.outcomes.filter((outcome) => !outcome.result);
  return {
    done: join(done.map(describeOutcome)),
    failed: failed.length ? failed.map((outcome) => `${describeAction(outcome.action)}: ${resultWords(outcome.result, outcome.action)}`).join("; ") : undefined,
    partial: partial.length ? partial.map((outcome) => `${describeAction(outcome.action)} (${outcome.result?.detail ?? "some of it didn't work"})`).join("; ") : undefined,
    unconfirmed: unconfirmed.length ? unconfirmed.map((outcome) => describeAction(outcome.action)).join("; ") : undefined,
  };
}

/**
 * Her tool's result once the Mac has answered: null when all of it was done. Not done says so; partly
 * done says what didn't; no answer yet (an arrange may land seconds later) is asked for, not confirmed.
 */
export function toolResultReport(outcomes: MacOutcome[]): { content: string; status: "unavailable" | "opened" | "found" } | null {
  const failed = outcomes.filter((outcome) => outcome.result && outcome.result.status !== "done" && outcome.result.status !== "partial");
  const partial = outcomes.filter((outcome) => outcome.result?.status === "partial");
  const waiting = outcomes.filter((outcome) => !outcome.result);
  // A sound, screen or music action's own words ("Spotify: …, playing", "volume now 40%") are what she says.
  const told = outcomes.some((outcome) => outcome.action.type === "system" && outcome.result?.status === "done" && outcome.result.detail);
  if (!failed.length && !partial.length && !waiting.length && !told) return null;
  const lines: string[] = [];
  const done = outcomes.filter((outcome) => outcome.result?.status === "done");
  if (done.length) lines.push(`Done on their Mac: ${done.map(describeOutcome).join("; ")}.`);
  // 10 Dec: "nothing is playing" came back and she said "I can't tell from the screen". It's live: it outranks an earlier look.
  if (nowPlayingDone(outcomes)) lines.push(NOW_PLAYING_TELL);
  if (failed.length) lines.push(`Not done on their Mac: ${failed.map((outcome) => `${describeAction(outcome.action)}: ${resultWords(outcome.result, outcome.action)}`).join("; ")}. Tell them plainly in a few words that it didn't work; don't say it's done or that you'll do it.`);
  if (partial.length) lines.push(`Partly done on their Mac: ${partial.map((outcome) => `${describeAction(outcome.action)}: ${outcome.result?.detail ?? "some of it didn't work"}`).join("; ")}. Say plainly what worked and what didn't.`);
  if (waiting.length) lines.push(`Asked their Mac for it, but it hasn't confirmed yet: ${waiting.map((outcome) => describeAction(outcome.action)).join("; ")}. Say you've asked for it; don't say it's done, don't say it didn't work, and don't promise to tell them later: no answer comes back to you after this.`);
  // What's playing (or the new level) is something they should hear: she goes on and says it, even after "Let me check."
  return { content: lines.join(" "), status: failed.length || partial.length ? "unavailable" : told ? "found" : "opened" };
}

/** A now_playing the Mac answered, with its words. */
function nowPlayingDone(outcomes: readonly MacOutcome[]): boolean {
  return outcomes.some((outcome) => outcome.action.type === "system" && outcome.action.op === "now_playing" && outcome.result?.status === "done" && Boolean(outcome.result.detail));
}

/** Why an action didn't happen, in her context's words. */
export function resultWords(result: MacResult | null, action?: MacAction): string {
  if (!result) return "the Mac didn't confirm it in time";
  // Sound, screen and music: the Mac's own words say why ("nothing is playing in Music or Spotify"), not a window's.
  if (action?.type === "system" && result.detail && result.status !== "done" && result.status !== "partial") return result.detail;
  const detail = result.detail ? ` (${result.detail})` : "";
  switch (result.status) {
    case "done": return "done";
    case "partial": return `only partly done${detail}`;
    case "not_installed": return `that app isn't installed${detail}`;
    case "not_found": return `nothing to act on: not running, or no window${detail}`;
    case "needs_accessibility": return "their Mac hasn't allowed Nefarith to control other apps' windows (Accessibility)";
    case "still_running": return `it's still open, probably asking to save something${detail}`;
    case "off": return "it's turned off in Nefarith's Settings › Permissions";
    case "needs_permission": return `their Mac hasn't allowed Nefarith to do that yet${detail}`;
    case "unsupported": return `this Mac can't do that${detail}`;
    case "failed": return `it failed${detail}`;
  }
}

type SpeakerTurnInput = {
  /** When the owner's turn began (performance.now()), for the reply's phase timings; defaults to this speaker's start. */
  startedAt?: number;
  thread: Thread;
  /** The owner's message this turn answers. */
  content: string;
  source: InputSource;
  /** Who shows the page; decides which screens open_view can reach. */
  client?: ClientKind;
  speaker: AgentRecord;
  arrival?: Arrival;
  voiceLocale: VoiceLocale;
  /** Speak the reply while it streams. */
  speakLive: boolean;
  emit: TurnEmit;
  /** Memories this turn must see whatever the owner said (a proposal they just said yes to). */
  recallAlso?: number[];
  /** Normalised memory lines already saved by an earlier speaker in this owner turn. */
  savedThisTurn?: Set<string>;
  /**
   * What speakers before her in this owner turn did ("changed \"…\" to \"…\"", "saved \"…\""): she's told,
   * so a chime-in doesn't call the tools again. Her own effects are added once her reply is kept.
   */
  doneThisTurn?: string[];
  /**
   * A clear app or window command the hub read from the owner's message (mac-commands.ts): carried out
   * already in the Mac app, or not possible from a browser. She's told, and her own call for it is a duplicate.
   */
  /** What the hub read as plain Mac commands this turn (mac-commands.ts): done already, or apps not installed. */
  macCommand?: MacCommandDone;
  /** "Let her control apps and windows" is on (settings.ts `bridges`); off, she has no Mac tools. Default on. */
  bridges?: boolean;
  /** "Sound, screen and music" is on (settings.ts `systemControls`); off, she has no control_system. Default on. */
  systemControls?: boolean;
  /** Music is playing on the Mac, or this chat was just about it (run-turn.ts): bare "next one" reads as a command. */
  music?: boolean;
  /** Set when the Mac reports what came of each action: her app tools wait for it before she goes on. */
  macResults?: MacResults;
  /** The apps installed on the Mac (`installedApps`; tests pass their own). */
  apps?: () => string[];
  /** An app or window action ran in this chat in the last few minutes: "do it again", "what about the other side" are about it. */
  recentMac?: boolean;
  /**
   * The owner's message asked her to look at their screen or them (capture.ts): the picture (or why there's
   * none) and the hub's words to say first. Only the first speaker of the owner's turn gets it.
   */
  look?: Look;
  /** The message was about seeing them or their screen but took no picture: what she can do (capture.ts lookHint). */
  lookHint?: string;
  /** A picture (of their screen, or of them) came with this owner's message: every speaker this turn is held to `lookTaintRefusal`. */
  lookedThisTurn?: LookKind;
  /** After her lead, wait this long (cancel honoured) before the picture is sent: a spoken ask. */
  lookPauseMs?: number;
  /** The owner's request closed: a picture not yet sent is dropped, and one being sent is called off. */
  signal?: AbortSignal;
  /** Aborted when the owner interrupts (interrupt.ts): the reply in progress is called off. */
  cancel?: AbortSignal;
  /** They cut her last reply off: the line saying so (interrupt.ts `interruptedNote`). */
  interrupted?: string;
  /** The turn's status line (status-labels.ts): "Thinking…", then words before each tool call. */
  status?: StatusTrack;
};

/** Usage stamped on a finished reply. */
type ReplyTiming = {
  latencyMs: number | null;
  ttftMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  /** Each request the reply made (tool rounds, follow-ups), with cache writes split by lifetime. */
  requests?: Array<RequestTokens & { ttlAssumed?: true }>;
  thinking?: string;
  rounds?: number;
  toolCalls?: number;
  firstTextRound?: number | null;
  ok?: boolean;
  errorDetail?: string;
  /** Her words stopped at the token cap (and were ended at her last finished sentence). */
  cutAtCap?: boolean;
};

export function forClient(message: Message) {
  let sentences: SpokenSentence[] | null = null;
  if (message.sentences) {
    try {
      const parsed = JSON.parse(message.sentences) as unknown;
      if (Array.isArray(parsed)) sentences = parsed as SpokenSentence[];
    } catch {
      sentences = null;
    }
  }
  return { ...message, sentences };
}

/**
 * How much this reply thinks, on the one chat model. Companions that read tasks (Amethyst) ask the
 * task analyzer; the rest think a little only on long or code-heavy messages (anthropic.ts planThinking).
 * Every companion notices an ask for a better or cheaper model, so she can say plainly there is one.
 */
function thinkingFor(args: {
  speaker: Pick<AgentRecord, "id" | "readsTasks">;
  content: string;
  arrival?: Pick<Arrival, "reason" | "calledByOwner">;
  voiceLocale: VoiceLocale;
}): TaskAnalysis {
  const { speaker, content, arrival, voiceLocale } = args;
  if (!speaker.readsTasks) {
    const asked = asksForModel(content);
    return { reason: "plain", score: 0, ...(asked ? { modelAsk: asked } : {}) };
  }
  return analyzeTask({
    message: content,
    arrival: arrival ? { reason: arrival.reason, calledByOwner: arrival.calledByOwner } : null,
    locale: voiceLocale,
  });
}

/** "claude-haiku-5-5" → "Claude Haiku 5.5"; other ids as they are. */
export function modelName(model: string): string {
  const claude = /^(?:[a-z.]+\.)?claude-([a-z]+)-(\d+)(?:-(\d+))?$/i.exec(model.trim());
  if (!claude) return model;
  const [, family, major, minor] = claude;
  return `Claude ${family[0].toUpperCase()}${family.slice(1)} ${minor ? `${major}.${minor}` : major}`;
}

/**
 * The hub's note when the owner asks for a better or cheaper model: there is one model for every
 * reply, said plainly in her own words, then she answers what they asked.
 */
function modelAskNote(ask: "best" | "cheap" | undefined, model: string): string {
  if (!ask) return "";
  const name = modelName(model);
  return ask === "best"
    ? `[context] They asked for your best or a bigger model. Every reply runs on one model, ${name}; there is no bigger one to switch to. Say that plainly in one short sentence, in your own voice, then answer what they asked as well as you can.`
    : `[context] They asked for the cheaper model. Every reply already runs on one model, ${name}. Say so in a few words if it fits, then answer.`;
}

/**
 * One model reply by one speaker: build context, stream it through the
 * directive gate (and live speech when asked), then persist the reply, any
 * handoff it asked for and anything it chose to remember.
 * Resolves to the handoff it asked for, if any.
 */
/** The quiet pass after a lookup she promised and didn't make. */
const LOOKUP_NOTE =
  "[context] You made no connector call, so nothing was tried: what you said about it isn't from a result. Call connector_invoke now for what they asked; don't say anything before the call.";

/**
 * The quiet pass after she said a change happened, or wrote one out as a read-back, with no change queued
 * or run in this reply (6 Dec: two read-backs in her own words, then "it's off both calendars", and nothing
 * was ever changed).
 */
const CHANGE_NOTE =
  "[context] Nothing was queued or changed: no connector call in this reply did it, so what you said about a change isn't so. Only connector_invoke (or lifeos_add_event) takes a change; the hub reads it back and asks for their yes itself. Call connector_invoke now for what they asked (an event by its title and day; no id needed); don't say anything before the call.";
/** Asked to add a LifeOS event, she made no call. */
const LIFEOS_CALL_NOTE =
  "[context] Nothing was sent to LifeOS: you made no call in this reply. Call lifeos_add_event now with what they've said about the event (leave out anything they didn't say); the hub answers with the one question to ask, or reads it back. Don't say anything before the call.";
/** Her tool log's name for the hub's own run of a yes. */
const HUB_CONFIRM = "connector_confirm (hub)";
/** Said after her words when a change she claimed had nothing behind it. */
const NOTHING_CHANGED = "Nothing was changed yet.";
/** Her pass when she said a reminder was set and made no call. */
const REMINDER_CALL_NOTE =
  "You said a reminder is set, but no reminder was made: nothing is set yet. Call set_reminder now for what they asked, then say in a few words what's set. If you can't tell when, ask them instead and don't say it's set. Never mention this note.";

/** Waits `ms`, or until `signal` aborts. */
function pauseFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((done) => {
    if (signal?.aborted) return done();
    const timer = setTimeout(done, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        done();
      },
      { once: true },
    );
  });
}

export function createSpeakerTurn(deps: SpeakerTurnDeps) {
  const { cfg, db, anthropic, agents, liveSpeech, speech, logUsage, log } = deps;

  async function speakerTurnOnce(input: SpeakerTurnInput, opened: { finish(): void }[]): Promise<HandoffAction | null> {
    // Read per turn: the owner can rename a companion at any time.
    const names = Object.fromEntries([...agents.values()].map((a) => [a.id, a.shortName]));
    const { thread, content, speaker, arrival, voiceLocale, speakLive, emit, recallAlso, savedThisTurn, doneThisTurn } = input;
    const trace = createTurnTrace(input.startedAt);
    /** The hub's own words about a look, said before her reply (capture.ts). */
    const lead = input.look?.lead;
    /** Read before she speaks: only what came before her. */
    const doneBefore = [...(doneThisTurn ?? [])];
    // Her face reacts the moment the turn starts: a keyword read of the owner's
    // message, sent as a provisional mood. The reply's own first line, decided
    // from the owner's words before she writes anything, replaces it.
    const history = db.listMessages(thread.id);
    // The chat so far, read for a hard conversation in progress and a whisper the owner asked for.
    const chat = history.map((message) => ({ role: message.role, text: message.content, at: message.created_at }));
    if (chat.filter((message) => message.role === "user").at(-1)?.text !== content) chat.push({ role: "user", text: content, at: new Date().toISOString() });
    const ownerTurns = chat.filter((message) => message.role === "user");
    const toChat = (threadId: string) => db.listMessages(threadId).map((message) => ({ role: message.role, text: message.content, at: message.created_at }));
    const care = careFor(chat, { watchFrom: riskElsewhere(db.threadActivity(), toChat, thread.id, new Date()) });
    /**
     * A follow-up speaker in a group round answers after someone else already
     * did: the care hints are for whoever answered first (`chimeInCare`).
     */
    const ownerIndex = history.findLastIndex((message) => message.role === "user" && message.content === content);
    /** Replies saved this round before hers: a speaker whose call failed left none. */
    const roundSoFar = ownerIndex >= 0 ? history.slice(ownerIndex + 1).filter((message) => message.role === "assistant").map((message) => message.content) : [];
    /** The owner's characters count once per message: on the first reply to it, not again on each companion after. */
    const ownerChars = roundSoFar.length ? null : content.length;
    const chimeIn = Boolean(arrival?.together && arrival.together.length > 1 && roundSoFar.length);
    const hints = chimeIn ? chimeInCare(care, content, roundSoFar) : { moment: care.moment, notes: care.notes };
    const whisper = whisperState(ownerTurns);
    const voice = { level: care.level, moment: care.moment, notes: care.notes, whisper: whisper.on, whisperAskedAgo: whisper.askedAgo };
    /** A hard conversation in progress: no stated preference is saved without their yes. */
    const hardTime = care.level !== "calm" || care.moment != null;
    const provisional = shapeMood(heuristicMood(speaker.id, content), voice);
    const heavyNews = heavyPersonalNews(content);
    const heavy = heavyNews ? moodFor(speaker.id, heavyNews.mood, heavyNews.intensity) : null;
    let replyMood: ReplyMood = provisional;
    /**
     * Where the final mood came from: her mood line, the keyword read
     * overruling it (heavy personal news she answered lightly), or the
     * keyword read because she wrote none.
     */
    let moodSource: "reply" | "override" | "heuristic" | null = null;
    /** Her mood line as she wrote it ("happy 0.6"); replayed in her history, never the overruled one. */
    let writtenMood: string | null = null;
    // A later voice at the roundtable keeps it short, with no thinking: the table's cost stays flat.
    const tier: TaskAnalysis = arrival?.table?.brief
      ? { reason: "roundtable", score: 0 }
      : thinkingFor({ speaker, content, arrival, voiceLocale });
    /** The model this reply runs on, from whichever backend is active: the same one for every reply. */
    const replyModel = () => anthropic.modelFor?.() ?? cfg.modelFast;
    /**
     * Requests billed before the one that's logged: a try that came back as only a mood line, or a
     * failed try. They join the next usage event this turn logs, so nothing billed goes unlogged.
     */
    const carried: Array<RequestTokens & { ttlAssumed?: true }> = [];
    /** The picture sent with this reply, if one was (camera or screen). */
    let pictureSent: LookKind | null = null;
    let assembled = "";
    let finished = false;
    let turnAction: HandoffAction | null = null;
    /**
     * The reply's shape (reply-shape.ts): how long it should be, and the guards against saying again what was
     * just said or dragging in old topics. A hard moment, heavy news or a care note keeps her full behaviour:
     * no length line, no cap below the usual, no sentence dropped. So does anything the wide risk net
     * catches (`mayBeRisk`), even when care reads it as calm.
     */
    const calm = care.level === "calm" && !hints.moment && !hints.notes.length && !heavyNews && !mayBeRisk(content);
    const shape: TurnShape = calm ? turnShape(content) : "emotional";
    /** The replies before the owner's message (the one just before apart), and this round's before hers. */
    const repliesBefore = history.slice(0, ownerIndex >= 0 ? ownerIndex : history.length).filter((message) => message.role === "assistant").slice(-4).map((message) => message.content);
    /** Their messages just before this one: asked again, the same answer stands. */
    const ownerBefore = history.slice(0, ownerIndex >= 0 ? ownerIndex : history.length).filter((message) => message.role === "user").slice(-3).map((message) => message.content);
    const earlier = repeatGuard({ calm, shape, ownerText: content, ownerBefore, repliesBefore, roundSoFar });
    /** A connector change is asked for this turn (set once her toolbox is made): "Adding that now." isn't said before it's held. */
    let changeTurn: () => boolean = () => false;
    /** The hub will read back a change from this reply after her words (set once her toolbox is made). */
    let hubReadsBack: (said: string) => boolean = () => false;
    /** Her sentence restates a change read back in this reply, in her own words (set once her toolbox is made). */
    let restatesReadBack: (sentence: string) => boolean = () => false;
    /** A connector call in this reply failed or was refused: the wide machinery patterns apply (set with her toolbox). */
    let machineryRound: () => boolean = () => false;
    /** The owner asks about a day's plans, or she read one this reply: her sentences wait until they end (set with her toolbox). */
    let plansTurn: () => boolean = () => false;
    /** Her sentence says a day has nothing, and no read this reply backs it (set with her toolbox). */
    let unbackedNothingSaid: (sentence: string) => boolean = () => false;
    const newGate = () =>
      createDirectiveGate({
        moodFor: speaker.id,
        earlier,
        changeTalk: () => changeTurn(),
        promisesChange: promisesChangeNow,
        // In a change turn a sentence that gives a day, a time or a reminder waits too: when the hub reads the change
        // back, her own restatement of it goes ("I'll put Firefly rerun on Sunday the 20th with a reminder at 9.").
        holdToEnd: (sentence) => readBackSentence(sentence) || readBackTail(sentence) || consentAskOnly(sentence) || statesChangeDetails(sentence),
        dropHeld: (said) => hubReadsBack(said),
        dropWhich: (sentence) => readBackSentence(sentence) || readBackTail(sentence) || consentAskOnly(sentence) || restatesReadBack(sentence),
        machineryRound: () => machineryRound(),
        // A "nothing" about a day with no read behind it waits, and goes when it still has none at the end.
        nothingTurn: () => plansTurn(),
        holdNothing: (sentence) => unbackedNothingSaid(sentence),
      });
    let reader = createSpeechReader();
    let gate = newGate();
    /** Once the gate knows whether the reply opened with a mood line: fix the mood and tell the stage, before any words. */
    const settleMood = () => {
      if (moodSource) return;
      const stated = gate.mood();
      if (stated === undefined) return;
      replyMood = shapeMood(settle(stated, provisional, heavy), voice);
      moodSource = !stated ? "heuristic" : replyMood === stated ? "reply" : "override";
      writtenMood = gate.written();
      emit("mood", { agentId: speaker.id, mood: replyMood.mood, intensity: replyMood.intensity });
    };
    const speechId = randomUUID();
    /** Fixed before the reply streams: a memory saved by a tool call mid-reply points at it. */
    const assistantId = randomUUID();
    /** Applies her memory tool calls and directive lines; set once recall is known. */
    let toolbox: MemoryToolbox | null = null;
    /** Applies her reminder tool calls; set with the toolbox. */
    let reminderBox: ReminderToolbox | null = null;
    /** Applies her note tool calls; set with the toolbox. */
    let noteBox: NoteToolbox | null = null;
    /**
     * The consistency check: what the reply claimed about memory with no save
     * behind it, and whether the one corrective pass fixed it.
     */
    let memoryCheck: { claim: "claim" | "ask" | "fix"; retried: boolean } | null = null;
    /** One pass per reply when she said a reminder was set and made no call. */
    let reminderCheck = false;
    /** The quiet pass asked for the connector lookup she promised: its answer is shown. */
    let lookupPass = false;
    /** Her "nothing" about a day was checked this reply (and a pass to put it right asked for, if it needed one). */
    let nothingChecked = false;
    /** Every memory and reminder call this reply made and what came of it, for the log: a refusal says why. */
    const toolLog: { name: string; status: ToolOutcome["status"]; why?: string }[] = [];
    /** A memory or reminder call was refused this reply: what she says after it never reports that. */
    let refusedThisTurn = false;
    /** Where her words stood when a round gave her a question about the event to ask (lifeos-draft.ts `questionWords`). */
    let questionAt: number | null = null;
    // Each finished sentence goes to the voice while the rest is still streaming.
    let firstClipLogged = 0;
    const live = speakLive
      ? liveSpeech.start(
          speechId,
          (text, emotion, onStart, onChunk, signal) => {
            trace.mark("voiceAsked");
            const job = speech.speechJob(
              {
                id: speechId,
                content: text,
                sentences: JSON.stringify([{ text, emotion }]),
                // A line pointing them to help is said steady, never whispered unless they just asked.
                mood: sentenceMood(text, replyMood, whisper.askedAgo).mood,
                mood_intensity: sentenceMood(text, replyMood, whisper.askedAgo).intensity,
              },
              speaker,
              voiceLocale,
            );
            const heard = (chunk: Buffer) => {
              if (trace.phases().firstAudio === undefined) {
                trace.mark("firstAudio");
                log.info?.(`[turn] ${speaker.id} ${trace.line()}`);
              }
              onChunk(chunk);
            };
            return job.stream(text, onStart, heard, signal);
          },
          (clip) =>
            logUsage({
              kind: "tts",
              thread_id: thread.id,
              message_id: null,
              agent_id: speaker.id,
              provider: cfg.speech,
              model: clip.result?.engine ?? clip.result?.voiceId ?? null,
              latency_ms: clip.result?.wallMs ?? null,
              ttft_ms: null,
              input_tokens: null,
              output_tokens: null,
              chars: clip.text.length,
              audio_ms: clip.result?.audioMs ?? null,
              detail: `live clip voice=${clip.result?.voiceId ?? "?"} ${replyMood.mood} ${replyMood.intensity}`,
              // The reply's first clip carries the turn's phase timings, first audio included (it often lands after the reply's own line).
              meta: JSON.stringify({ speechId, live: true, billable: true, ...(firstClipLogged++ === 0 ? { phases: trace.phases() } : {}) }),
            }),
          thread.id,
        )
      : null;
    if (live) opened.push(live);

    // The reply's mood, not the model's own tags, sets every sentence's (legacy) emotion.
    const withMood = <T extends { emotion: Emotion }>(sentence: T): T => ({
      ...sentence,
      emotion: legacyEmotion(replyMood.mood),
    });
    const emitStep = (step: ReturnType<typeof reader.push>) => {
      if (step.displayDelta) emit("delta", { text: step.displayDelta });
      for (const sentence of step.sentences.map(withMood)) {
        trace.mark("firstSentence");
        emit("sentence", sentence);
        live?.push(sentence);
      }
    };

    /** A reply was kept this turn (hers, or the hub's own line for a yes it ran). */
    let replySaved = false;
    const persistAssistant = (
      visibleText: string,
      allSentences: SpokenSentence[],
      model: string,
      timing?: ReplyTiming,
      /** Words the hub added after hers (a change's read-back she didn't say word for word). */
      appendix?: string | null,
      /** Her sentences about a change with nothing behind it, dropped from what's kept (`changeCheck`). */
      drop?: { claims: boolean; readBacks: boolean; asks?: boolean } | null,
    ) => {
      // The gate kept the directive out of the visible text; read it from the raw stream.
      const parsed = parseHandoffDirective(gate.raw());
      // Keep the reply's own line breaks for reading; fall back to the spoken text.
      // Her words were only a read-back and an ask the hub's read-back stands in for: nothing of hers is kept.
      let ownText =
        displayText(parsed.cleanText.replace(LEAD_NAME_TAG, "")) || (gate.heldDropped().length ? "" : parseHandoffDirective(visibleText).cleanText);
      if (drop) {
        const kept = dropChangeWords(ownText, drop);
        if (kept !== ownText.trim()) {
          ownText = kept;
          // Replayed speech follows what's kept.
          allSentences = parseReply([kept, appendix].filter(Boolean).join("\n")).sentences;
        }
      }
      let cleanText = appendix ? [ownText.trim(), appendix].filter(Boolean).join("\n") : ownText;
      // The hub's words before hers ("Let me look at your screen."), already said: kept at the start of her reply.
      if (lead && !cleanText.startsWith(lead)) {
        cleanText = [lead, cleanText.trim()].filter(Boolean).join("\n");
        if (allSentences[0]?.text !== lead) allSentences = parseReply(cleanText).sentences;
      }
      // A companion can't summon herself; treat that as no handoff.
      const action =
        (parsed.action?.type === "summon" && parsed.action.agentId === speaker.id) ||
        // The owner just picked this companion; she doesn't walk off in the same breath.
        (parsed.action?.type === "hand_back" && arrival?.calledByOwner)
          ? null
          : parsed.action;
      turnAction = action;
      const sentences = stripHandoffFromSentences(allSentences, parsed.action).map(withMood);
      const emotion = legacyEmotion(replyMood.mood);
      const currentAgentId = db.getThread(thread.id)?.active_agent_id ?? speaker.id;
      let nextAgentId: AgentId = speaker.id;
      if (action?.type === "summon") nextAgentId = action.agentId;
      if (action?.type === "hand_back") nextAgentId = "nef";
      // At a table the round decides who is on stage: a summon it drops changes nothing.
      if (nextAgentId !== currentAgentId && !arrival?.table) {
        db.setActiveAgent(thread.id, nextAgentId, new Date().toISOString());
        logUsage({
          kind: "handoff",
          thread_id: thread.id,
          message_id: null,
          agent_id: nextAgentId,
          provider: "model",
          model,
          latency_ms: null,
          ttft_ms: null,
          input_tokens: null,
          output_tokens: null,
          chars: null,
          detail:
            action?.type === "summon"
              ? `${speaker.id} → ${nextAgentId}: ${action.reason}`
              : `${speaker.id} → nef: ${action?.reason ?? "hand_back"}`,
          meta: JSON.stringify({ from: speaker.id, to: nextAgentId, source: "model", action }),
        });
      }
      const assistant: Message = {
        id: assistantId,
        thread_id: thread.id,
        role: "assistant",
        content: cleanText,
        emotion,
        model,
        sentences: JSON.stringify(sentences),
        agent_id: speaker.id,
        mood: replyMood.mood,
        mood_intensity: replyMood.intensity,
        mood_line: writtenMood,
        created_at: new Date().toISOString(),
      };
      db.addMessage(assistant);
      replySaved = true;
      db.touchThread(thread.id, assistant.created_at);
      live?.finish();
      if (live) liveSpeech.alias(assistant.id, speechId);
      // Live clips already cover this reply; don't render it a second time.
      // A reply pointing them to help is said steady, never whispered unless they just asked (the face keeps her mood).
      else if (HELP_SAID.test(assistant.content) && !whisperRecent(whisper.askedAgo)) speech.prepareSpeech({ ...assistant, mood: STEADY_MOOD.mood, mood_intensity: STEADY_MOOD.intensity }, speaker, voiceLocale);
      else speech.prepareSpeech(assistant, speaker, voiceLocale);
      // Tool calls were applied as they came; directive lines written as text go through the same gates.
      const box = toolbox!;
      box.applyLines(parsed);
      const { remembered, completed, updated } = box.effects;
      // She said she'd keep something (or asked to) and nothing landed, even after the nudge (a refused save
      // counts as nothing): tell the owner. A task closed or a correction made is what "noted" may have meant.
      // Their yes just accepted what she offered: "it's saved" is true.
      const claimed = recallAlso?.length ? null : memoryClaim(parsed.cleanText) ?? (box.fixClaim(parsed.cleanText) ? "fix" : null);
      const reminders = reminderBox!;
      const notes = noteBox!;
      // "It's in your notes" with no note written: missed, and said as a note. A bare "Noted." counts only for a plain ask.
      const said = noteClaim(parsed.cleanText);
      const noteMissed =
        notes.asked && notes.landed() === 0 && box.landed() === 0 && (said === "strong" || (notes.strength === "clear" && (said !== null || claimed === "claim")));
      const missed = noteMissed || (Boolean(claimed) && box.landed() === 0 && reminders.landed() === 0 && notes.landed() === 0);
      // "Noted." with only a suggestion behind it: true that it's kept, but only once they say yes.
      const unconfirmed =
        claimed === "claim" && remembered.length > 0 && remembered.every((memory) => memory.status === "proposed") && !completed.length && !updated.length;
      const memoryLog = (detail: string, memory: { id: number; content: string }) =>
        logUsage({
          kind: "info",
          thread_id: thread.id,
          message_id: assistant.id,
          agent_id: speaker.id,
          provider: "hub",
          model: null,
          latency_ms: null,
          ttft_ms: null,
          input_tokens: null,
          output_tokens: null,
          chars: memory.content.length,
          detail: `${detail}: ${memory.content}`,
          meta: JSON.stringify({ memoryId: memory.id }),
        });
      for (const memory of remembered) {
        memoryLog(memory.status === "proposed" ? `proposed ${memory.kind}` : `remembered ${memory.kind}`, memory);
      }
      for (const memory of completed) memoryLog("task done", memory);
      for (const { memory, before } of updated) memoryLog(`corrected ${memory.kind} (was: ${before})`, memory);
      // Reminder tool calls, logged the same way: what was set (with its time) and what was cancelled.
      const reminderLog = (detail: string, reminder: { id: number; text: string; due_at: string }) =>
        logUsage({
          kind: "info",
          thread_id: thread.id,
          message_id: assistant.id,
          agent_id: speaker.id,
          provider: "hub",
          model: null,
          latency_ms: null,
          ttft_ms: null,
          input_tokens: null,
          output_tokens: null,
          chars: reminder.text.length,
          detail: `${detail}: ${reminder.text}`,
          meta: JSON.stringify({ reminderId: reminder.id, dueAt: reminder.due_at }),
        });
      for (const memory of remembered) doneThisTurn?.push(`${memory.status === "proposed" ? "suggested" : "saved"} "${memory.content}"`);
      for (const memory of completed) doneThisTurn?.push(`closed "${memory.content}"`);
      for (const { memory, before } of updated) doneThisTurn?.push(`changed "${before}" to "${memory.content}"`);
      for (const reminder of reminders.effects.set) doneThisTurn?.push(`set a reminder "${reminder.text}"`);
      for (const reminder of reminders.effects.cancelled) doneThisTurn?.push(`cancelled the reminder "${reminder.text}"`);
      for (const note of notes.effects.added) doneThisTurn?.push(`wrote the note "${note.text}"`);
      for (const { note } of notes.effects.edited) doneThisTurn?.push(`changed note #${note.id} to "${note.text}"`);
      const noteLog = (detail: string, note: { id: number; text: string }) =>
        logUsage({
          kind: "info",
          thread_id: thread.id,
          message_id: assistant.id,
          agent_id: speaker.id,
          provider: "hub",
          model: null,
          latency_ms: null,
          ttft_ms: null,
          input_tokens: null,
          output_tokens: null,
          chars: note.text.length,
          detail: `${detail}: ${note.text.slice(0, 200)}`,
          meta: JSON.stringify({ noteId: note.id }),
        });
      for (const note of notes.effects.added) noteLog("note added", note);
      for (const { note } of notes.effects.edited) noteLog("note changed", note);
      for (const reminder of reminders.effects.set) reminderLog(`reminder set for ${reminder.due_at}`, reminder);
      for (const reminder of reminders.effects.cancelled) reminderLog("reminder cancelled", reminder);
      // The reply that told them reminders need the hub running has been given in full.
      if (!timing?.errorDetail?.startsWith("cut off")) reminders.markNoticeIfGiven();
      const requests = [...carried.splice(0), ...(timing?.requests ?? [])];
      const est = estimateUsd(model, requests);
      const columns = tokenColumns(requests);
      logUsage({
        kind: timing?.ok === false ? "error" : "llm",
        thread_id: thread.id,
        message_id: assistant.id,
        agent_id: speaker.id,
        provider: anthropic.provider ?? "anthropic",
        model,
        ok: timing?.ok !== false,
        latency_ms: timing?.latencyMs ?? null,
        ttft_ms: timing?.ttftMs ?? null,
        input_tokens: timing?.inputTokens ?? null,
        output_tokens: timing?.outputTokens ?? null,
        ...columns,
        chars: cleanText.length,
        chars_in: ownerChars,
        detail:
          timing?.errorDetail ||
          `${arrival ? "intro" : "reply"} ${cleanText.length} chars` +
            (est != null ? ` ~$${est.toFixed(5)}` : ""),
        meta: JSON.stringify({
          emotion,
          mood: replyMood,
          moodSource,
          handoff: action,
          estimatedUsd: est,
          arrival: arrival ? { from: arrival.from.id, reason: arrival.reason } : null,
          // The analyzer's call (how much she thought, and why); only task-reading companions have one worth showing.
          analysis: speaker.readsTasks || tier.modelAsk ? tier : null,
          thinking: timing?.thinking ?? null,
          rounds: requests.length || (timing?.rounds ?? null),
          toolCalls: timing?.toolCalls ?? null,
          connectorCalls: toolLog.filter((entry) => connectorsBox.handles(entry.name)).length,
          picture: pictureSent,
          // Each request, priced on its own card (pricing.ts); one request needs only the columns.
          ...(requests.length > 1 ? { requests: compactRequests(requests) } : {}),
          ...(requests.some((request) => request.ttlAssumed) ? { cacheTtlAssumed: true } : {}),
          firstTextRound: timing?.firstTextRound ?? null,
          // The turn's shape (reply-shape.ts) and whether her words hit its token cap.
          shape,
          ...(timing?.cutAtCap ? { cutAtCap: true } : {}),
          // ms from the owner's turn start: context built, model asked, first text, first sentence, first audio.
          phases: trace.phases(),
          memoryCheck: memoryCheck ? { ...memoryCheck, missed } : null,
          tools: toolLog.length ? toolLog : null,
          // The hard-conversation state and a requested whisper, for reading a chat back.
          care: hints.moment || care.level !== "calm" || hints.notes.length ? { level: care.level, moment: hints.moment, notes: hints.notes, ...(chimeIn ? { chimeIn } : {}) } : null,
          whisper: voice.whisper || null,
          // Her own name in her words (labels already taken out): third-person slips, measured.
          selfMentions: selfMentions(cleanText, selfNames(speaker.id)),
        }),
      });
      emit("done", {
        ...forClient(assistant),
        handoff: action,
        remembered: remembered.map(({ id, content, kind, status }) => ({ id, content, kind, status })),
        completed: completed.map(({ id, content }) => ({ id, content })),
        updated: updated.map(({ memory, before }) => ({ id: memory.id, before, after: memory.content })),
        missed: missed ? [{ content: content.trim().slice(0, 160), ...(noteMissed ? { note: true } : claimed === "fix" ? { fix: true } : {}) }] : [],
        notes: {
          added: notes.effects.added.map(({ id, text }) => ({ id, text })),
          edited: notes.effects.edited.map(({ note, before }) => ({ id: note.id, text: note.text, before })),
        },
        reminders: {
          set: reminders.effects.set.map((reminder) => reminderView(reminder, Date.now(), zone)),
          cancelled: reminders.effects.cancelled.map((reminder) => reminderView(reminder, Date.now(), zone)),
        },
        unconfirmed,
        cutOff: Boolean(timing?.errorDetail?.startsWith("cut off")),
        activeAgentId: db.getThread(thread.id)?.active_agent_id ?? nextAgentId,
        usage: {
          latencyMs: timing?.latencyMs ?? null,
          ttftMs: timing?.ttftMs ?? null,
          inputTokens: timing?.inputTokens ?? null,
          outputTokens: timing?.outputTokens ?? null,
          estimatedUsd: est,
          moodSource,
          thinking: tier.think ?? "off",
          tierReason: tier.reason,
        },
      });
    };

    emit("agent", {
      id: speaker.id,
      displayName: speaker.displayName,
      shortName: speaker.shortName,
      // Everyone is already at a roundtable: nobody walks in.
      arriving: Boolean(arrival) && !arrival?.table,
      speechId: live ? speechId : null,
    });
    emit("mood", { agentId: speaker.id, mood: provisional.mood, intensity: provisional.intensity, provisional: true });
    // The pill says "Thinking…" for her, unless it already does (the first speaker gets it with the owner's message).
    input.status?.thinking(speaker.id);
    // A correction ("no, it's April") rarely shares words with the memory it corrects;
    // look again at what was just said so the line she got wrong is in front of her.
    // Before the owner's message: her last reply (a yes may answer "should I change it?") and their message before.
    const ownerAt = history.findLastIndex((message) => message.role === "user" && message.content === content);
    const before = ownerAt >= 0 ? history.slice(0, ownerAt) : history;
    const prior = {
      lastReply: before.at(-1)?.role === "assistant" ? before.at(-1)!.content : null,
      previousOwner: before.findLast((message) => message.role === "user")?.content ?? null,
    };
    // A bare yes ("Yes.", "go ahead", "do it") answers what was just talked about: recall that too, so a
    // memory she offered to change is in front of her with its id (owner, 3 Dec 13:48).
    const recallText = correctionConsent(content, prior) > 0
      ? [...history.slice(-3).map((message) => message.content), content].join("\n")
      : answerToProposal(content) === "yes"
        ? [prior.previousOwner, prior.lastReply, content].filter(Boolean).join("\n")
        : content;
    try {
      syncNotes(cfg.root, cfg.notesDir, db.memory);
    } catch (error) {
      log.warn({ err: error }, "notes sync failed");
    }
    const gushedAbout = gushesAbout(speaker.id, content);
    // Only what bears on this message (or everything, when they point back): an old like or plan doesn't come up out of nowhere.
    const recalled = db.memory.recallForTurn(recallText, { include: recallAlso, keep: memoryKeeper(recallText, { include: recallAlso, ownerText: content }) });
    // This owner message's turn, as the gateway keys what it read: every companion answering it shares it.
    const outsideTurn = { ownerMessage: ownerAt >= 0 ? history[ownerAt]!.id : null, replyMessage: assistantId };
    /** Text anyone could have written reached this turn (a file, the screen), asked when she saves. */
    const outsideText = () => db.connectors.outsideTextIn(outsideTurn);
    const holdSave = (summary: string, apply: () => string | null) => {
      db.heldSaves.hold({ threadId: thread.id, reply: assistantId, summary, apply });
    };
    toolbox = createMemoryToolbox({
      db,
      ownerText: content,
      agentId: speaker.id,
      threadId: thread.id,
      messageId: assistantId,
      recalledIds: new Set(recalled.map((memory) => memory.id)),
      recallText,
      savedThisTurn,
      hardTime,
      prior,
      // A picture came with their message, or a file or the screen was read this turn (by anyone answering it):
      // whatever she keeps waits for their yes.
      outsideData: () => Boolean(input.lookedThisTurn) || outsideText() !== null,
    });
    const box = toolbox;
    // Reminders: the clock when they ask for one, the pending list when they ask or talk about them.
    const zone = ownerTimeZone();
    const reminderAsk = asksReminder(content);
    const talksReminders = reminderAsk || mentionsReminders(content);
    const talksTime = mentionsTime(content);
    const listed = talksReminders ? db.reminders.pending(CONTEXT_LIMIT) : null;
    // What already went off, so "it's five thirty and no reminder" meets the one she just said.
    const recentFired =
      talksReminders || talksTime ? db.reminders.recent(new Date(Date.now() - RECENT_FIRED_MS).toISOString(), CONTEXT_LIMIT) : [];
    reminderBox = createReminderToolbox({
      db,
      ownerText: content,
      agentId: speaker.id,
      threadId: thread.id,
      messageId: assistantId,
      listedIds: new Set((listed ?? []).map((reminder) => reminder.id)),
      timeZone: zone,
      outsideText,
      hold: holdSave,
    });
    const remindersBox = reminderBox;
    // Notes: the newest and the best matches when the owner talks about notes (the one to change comes whole),
    // otherwise at most one short note that plainly matches.
    const noteView = notesForTurn(db, { content, recallText, previousOwner: prior.previousOwner, threadId: thread.id });
    noteBox = createNoteToolbox({
      db,
      ownerText: content,
      previousOwner: prior.previousOwner,
      agentId: speaker.id,
      threadId: thread.id,
      listedIds: new Set(noteView.lines.map(({ note }) => note.id)),
      wholeIds: new Set(noteView.lines.filter(({ note, max }) => shownWhole(note, max)).map(({ note }) => note.id)),
      outsideText,
      hold: holdSave,
    });
    const notesBox = noteBox;
    // Connectors go through the hub's gateway: on/off, tokens and tiers are checked there on every call.
    // A draft or change is taken only when this message asks for that kind; a change read back earlier takes
    // this message as its answer (a yes only when her read-back was the message just before it).
    const lastBefore = before.at(-1);
    const connectorsBox = createConnectorToolbox({
      connectors: db.connectors,
      threadId: thread.id,
      agentId: speaker.id,
      ownerText: content,
      ownerMessage: ownerAt >= 0 ? history[ownerAt]!.id : null,
      previousReply: prior.lastReply ?? undefined,
      // Their earlier messages (only theirs): "add a coffee at 11", then the friend's name, then "try again" (6 Dec).
      // Each with the companions who answered it, in order: a request stands only for them, and for one summoned after them.
      earlierOwner: before.flatMap((message, index) => {
        if (message.role !== "user") return [];
        const next = before.findIndex((later, at) => at > index && later.role === "user");
        const answeredBy = before.slice(index + 1, next < 0 ? before.length : next).flatMap((reply) => (reply.role === "assistant" && reply.agent_id ? [reply.agent_id] : []));
        return [{ text: message.content, at: Date.parse(message.created_at), replyBefore: before[index - 1]?.role === "assistant" ? before[index - 1]!.content : undefined, answeredBy }];
      }),
      ownerAt: ownerAt >= 0 ? Date.parse(history[ownerAt]!.created_at) || Date.now() : Date.now(),
      arrivedFrom: arrival && !arrival.calledByOwner ? arrival.from.id : null,
      lastReply: lastBefore?.role === "assistant" ? { id: lastBefore.id, agent: lastBefore.agent_id ?? null } : null,
      replyMessage: assistantId,
      replySpeech: speechId,
      // The draft's text: the Mac app copies it; in a browser the page does.
      onClipboard: (action) => emit("action", action),
    });
    // S2 TURN-TAINT: this owner's message brought a picture of their screen or camera (outside data). Every
    // speaker's reply this turn is flagged before her model call, so the gateway's own outside-data rule applies too.
    const lookedThisTurn = Boolean(input.lookedThisTurn);
    if (input.lookedThisTurn) connectorsBox.flagOutsideData(input.lookedThisTurn);
    /** In such a turn, a connector change their own message didn't ask for by name is refused (capture.ts). */
    const lookRefusal = (call: { name: string; input: unknown }) => {
      const why = lookTaintRefusal(call, content, (id) => db.connectors.view(id));
      return why ? Promise.resolve(lookTaintOutcome(why)) : null;
    };
    // Their clear yes, right after her read-back: the hub runs it now, through exactly connector_confirm's
    // checks, and she's told what came of it (6 Dec: six yeses, nothing called, the event still there).
    let yesLine: string | undefined;
    try {
      yesLine = await connectorsBox.runYes();
    } catch (error) {
      log.warn({ err: error }, "running their yes failed");
    }
    const hubOutcome = connectorsBox.hubOutcome();
    if (hubOutcome) {
      toolLog.push({ name: HUB_CONFIRM, status: hubOutcome.ok ? "read" : "declined", ...(hubOutcome.ok ? {} : { why: hubOutcome.content }) });
      if (connectorsBox.changes().ran) doneThisTurn?.push("carried out the connector change they said yes to");
    }
    let connectorsLine: string | undefined;
    try {
      // Their answer, when it isn't a yes the hub ran: the hub settles it (held or dropped) and tells her; nothing for her to confirm.
      const settled = connectorsBox.settleLine();
      connectorsLine = [db.connectors.contextLine(), yesLine, settled ?? connectorsBox.awaitingLine(), connectorsBox.lifeosLine()].filter(Boolean).join("\n") || undefined;
    } catch (error) {
      log.warn({ err: error }, "connectors line failed");
    }
    changeTurn = () => Boolean(connectorsLine) && connectorsBox.asksChange();
    hubReadsBack = (said) => Boolean(connectorsBox.missingReadBack(said));
    restatesReadBack = (sentence) => connectorsBox.restatesReadBack(sentence);
    // Only a connector call that failed or was refused: after a successful read (an email, a CI summary) its content stays.
    machineryRound = () => connectorsBox.failed() > 0;
    plansTurn = () => connectorsBox.plansTurn();
    unbackedNothingSaid = (sentence) => claimsNothing(sentence) && connectorsBox.nothingNote(sentence) !== null;
    // Her reply before the owner's message, for "general settings" answering "which one?".
    const previousReply = [...history].reverse().find((message) => message.role === "assistant" && message.agent_id === speaker.id)?.content;
    // Coming in partway: the reply before the owner's newest message isn't hers (picked, called or passed the stage).
    const replyBefore = before.findLast((message) => message.role === "assistant");
    // At a table everyone is present all along: nobody comes in partway.
    const joining = !arrival?.table && !chimeIn && replyBefore != null && replyBefore.agent_id !== speaker.id;
    const ownerNameKnown = db.memory.list({ kind: "preference", status: "active" }).some((memory) => memory.key === "name");
    const macCommand = input.macCommand;
    /** In the Mac app, a window or app ask the hub couldn't read as a plain command: hers to do with control_window. */
    const installed = (input.apps ?? installedApps)();
    const appNamed = appsNamed(content, installed).length > 0;
    const onMac = (input.client ?? "web") === "macos";
    /** About a window or another app, not just "move on" or "you're right". */
    const windowTalk =
      (asksWindowChange(content) && (appNamed || /\b(?:it|that|this|window|windows|app|browser|screen)\b/i.test(content))) ||
      ((asksWindowControl(content) || asksToOpen(content)) && (appNamed || /\b(?:window|windows|app|browser|screen)\b/i.test(content)));
    // 4 Dec: "Can you try to maximize it?" and "minimize my current window" named no app, got no pass, and she said "done".
    // 4 Dec: "can you try opening Discord" (installed) got "I can't open other apps": an open ask naming an app counts too.
    const bridges = input.bridges !== false;
    const windowAsked = bridges && !macCommand && onMac && ((asksWindowControl(content) && windowTalk) || (asksToOpen(content) && appNamed) || asksArrange(content));
    /** Off in Settings, and they asked for something on their Mac: she says where to turn it on. */
    const bridgesOffAsked = !bridges && onMac && (windowTalk || asksArrange(content) || (asksToOpen(content) && appNamed));
    const systemControls = input.systemControls !== false;
    /** LifeOS is on and may take changes: its add tool is in her list. */
    const lifeosAdds = lifeosAddsOn(db.connectors);
    /** A plain sound, screen or music command, with that switch off: she says where to turn it on. */
    const systemOffAsked = !systemControls && onMac && (parseMacCommands(content, [], { system: true }).length > 0 || asksSystemNow(content));
    /** About the sound, the screen, the music or Do Not Disturb, in the Mac app, and the hub read no command: hers to do. */
    const systemTalk = systemControls && onMac && !macCommand && asksSystem(content);
    /** Each app or window action her tools send, with the Mac's answer to come (mac-results.ts). */
    const sentToMac: { action: MacAction; result: Promise<MacResult | null>; settled: boolean }[] = [];
    /** Naming an app, she answers by doing it first: no words before the call (thinking-off models). */
    /** A clear music or volume ask the hub couldn't read as a command: she answers with control_system first (10 Dec: "I can't play media from here"). */
    const systemAsked = systemTalk && asksSystemNow(content);
    const forceToolFirst = (windowAsked && appNamed) || systemAsked;
    /** A song title came back from now_playing this turn: outside text, like a connector read. */
    let songTitleSeen = Boolean(macCommand?.outcomes?.some((outcome) => outcome.action.type === "system" && outcome.action.op === "now_playing" && outcome.result?.detail));
    const ownerSystemOps = parseMacCommands(content, [], { system: true, music: input.music }).flatMap((command) => (command.kind === "system" ? [command.op] : []));
    const appBox = createAppToolbox({
      ownerText: content,
      client: input.client ?? "web",
      previousReply,
      onOpen: (action) => {
        if (action.type === "open" || !input.macResults || !onMac) return emit("action", action);
        // Opens she sent earlier this turn that the Mac may still be working through.
        const tracked = input.macResults.track(sentToMac.filter((item) => item.action.type === "open_app" && !item.settled).length);
        const item: (typeof sentToMac)[number] = { action, result: tracked.result, settled: false };
        void tracked.result.then(() => (item.settled = true));
        sentToMac.push(item);
        emit("action", { ...action, id: tracked.id });
      },
      done: macCommand?.carriedOut ? macCommand.actions : undefined,
      apps: input.apps,
      windowControl: input.macCommand?.windowControl,
      bridges,
      systemControls,
      systemOutside: () => songTitleSeen || outsideText() !== null,
      ownerSystemOps,
      reportsResults: Boolean(input.macResults) && onMac,
      // copy_to_clipboard: the same clipboard action as a connector draft's text.
      onClipboard: (action) => emit("action", action),
    });
    // fill_fields: text into the fields of her latest look at their screen, only on the owner's say-so (form-fill.ts).
    const fillBox = createFillTool({
      ownerText: content,
      previousReply,
      client: input.client ?? "web",
      lookedThisTurn,
      fields: deps.screenFields ?? hubScreenFields,
      mac: deps.macRequests ?? macRequests,
      signal: input.signal,
    });
    const trailing = turnContext({
      speakerId: speaker.id,
      language: replyLanguage(voiceLocale, content),
      arrival: arrival?.table
        ? arrival.table.note
        : arrival
        ? // With nobody's reply saved yet this round, she answers first, whatever the order said.
          arrivalNote(arrival.from, arrival.reason, arrival.calledByOwner, arrival.together, speaker, arrival.first || (Boolean(arrival.together) && !roundSoFar.length))
        : undefined,
      memories: recalled,
      notes: db.memory.notes.search(recallText),
      savedNotes: { listed: noteView.lines, all: noteView.talks, asked: notesBox.asked, editAsked: notesBox.editAsked, total: noteView.total },
      friendshipPoints: speaker.id === "capella" ? db.memory.friendship.get().points : undefined,
      rememberAsked: ownerAskedToRemember(content),
      moodLine: true,
      moment: hints.moment,
      careNotes: hints.notes,
      // Outside a calm chat an old whisper has given way: don't tell her to keep hushing.
      whisper: voice.whisper && (care.level === "calm" || whisperRecent(whisper.askedAgo)),
      // Someone before her this turn already kept it: she isn't told to save it again.
      statedPreference: statedPreference(content) && !hardTime && !doneBefore.some((line) => line.startsWith("saved")),
      joke: looksLikeJoke(content),
      browserScreens: (input.client ?? "web") === "web" && asksToOpen(content),
      openAsked: asksToOpen(content),
      playfulScare: playfulScare(content),
      doneThisTurn: doneBefore,
      joining: joining ? content : undefined,
      windowAsked,
      systemAsked,
      bridgesOff: bridgesOffAsked ? BRIDGES_OFF : systemOffAsked ? SYSTEM_OFF : undefined,
      macCommand: macCommand
        ? {
            ...macReport(macCommand),
            missing: macCommand.missing,
            // Reported back: a quit that went is gone, one that didn't is in `failed`.
            caveat: macCommand.outcomes ? undefined : macCommand.actions.map(quitCaveat).find(Boolean),
            carriedOut: macCommand.carriedOut,
            nowPlaying: Boolean(macCommand.outcomes && nowPlayingDone(macCommand.outcomes)),
            needsAccessibility:
              !macCommand.outcomes && macCommand.carriedOut && macCommand.windowControl === false && macCommand.actions.some(needsAccessibility),
          }
        : undefined,
      ownerNameKnown,
      calledOwnerByCastName: replyBefore?.agent_id === speaker.id && callsByCastName(replyBefore.content),
      gushingAbout: gushedAbout ? names[gushedAbout] : undefined,
      reminders:
        listed || recentFired.length || talksTime
          ? { now: Date.now(), timeZone: zone, clock: reminderAsk || talksTime, pending: listed, recent: recentFired }
          : undefined,
      connectors: connectorsLine,
      interrupted: input.interrupted,
      focus: calm ? focusLine({ refersBack: refersBack(content) }) : undefined,
      // A joke, a playful scare, jealousy and a roundtable seat set their own length.
      length: calm && !arrival?.table && !looksLikeJoke(content) && !playfulScare(content) && !gushedAbout ? shapeLine(shape, { chimeIn }) : null,
    });
    // Sonnet 5.5's words before a tool call can come back as an empty thinking block: on such a model, tools first.
    const toolsFirst = hidesWordsBetweenTools(replyModel())
      ? "[context] If you use a memory tool this turn, call it first, before you say anything; then say your reply."
      : "";
    /**
     * Could this reply still owe a summon after a save? Only when another
     * companion is named, someone is asked for, or the message reads like a
     * job; never when the arrival note says to stay on stage.
     */
    const handoffPlausible = !(arrival?.together && arrival.together.length > 1) && mayHandOff(content, speaker.id);
    /** Memories this reply touched, when no reply gets stored: shown as a notice, with no message to point at. */
    const reportOrphans = () => {
      const { remembered, completed, updated } = box.effects;
      if (!remembered.length && !completed.length && !updated.length) return;
      db.memory.detachMessage(assistantId);
      emit("memory", {
        remembered: remembered.map(({ id, content, kind, status }) => ({ id, content, kind, status })),
        completed: completed.map(({ id, content }) => ({ id, content })),
        updated: updated.map(({ memory, before }) => ({ id: memory.id, before, after: memory.content })),
      });
    };
    /**
     * A change she queued in this reply is read back in the hub's own words: when her words don't
     * have them, they're said after hers (and kept with her reply), so the yes is to exactly what runs.
     */
    const addReadBack = (said: string): string | null => {
      // Her own ask, taken out because the hub reads it back, closes the hub's read-back in her words.
      const ask = gate.heldDropped().filter((sentence) => consentAskOnly(sentence)).at(-1) ?? null;
      const line = connectorsBox.missingReadBack(said, ask);
      if (!line) return null;
      emitStep(reader.flush());
      emitStep(reader.push(line));
      return line;
    };
    /**
     * Her words about a change are checked only when a connector change was asked for (or waits on this
     * message), and this reply isn't about other work she did ("Added it to your notes", "Moved Safari left").
     */
    const changeTalk = () =>
      Boolean(connectorsLine) &&
      // Memory, task, reminder, note and Mac tools, and memory lines she wrote: other work, said in its own words.
      !toolLog.some((entry) => !connectorsBox.handles(entry.name) && entry.name !== HUB_CONFIRM) &&
      !directivesWritten() &&
      connectorsBox.asksChange() &&
      !macCommand &&
      !windowAsked &&
      !reminderAsk &&
      !notesBox.asked &&
      appBox.calls() === 0 &&
      remindersBox.calls() === 0 &&
      notesBox.calls() === 0 &&
      box.saveAttempts() === 0 &&
      box.fixAttempts() === 0;
    /**
     * What she said about a change with nothing behind it: a claim it happened when none ran this reply, a
     * read-back in her own words when none was queued, or her own read-backs when the hub reads the real ones
     * back (`appended`). Those sentences are dropped from what's kept; when nothing was queued or run, a plain
     * correction is said after her words.
     */
    const changeCheck = (said: string, appended: boolean): { drop: { claims: boolean; readBacks: boolean; asks: boolean }; correction: string | null } | null => {
      const { queued, ran } = connectorsBox.changes();
      const checked = changeTalk();
      const claims = checked && ran === 0 && claimsChange(said);
      const readBacks = (appended || (checked && queued === 0)) && writesReadBack(said);
      // A promise to make it now, still with nothing behind it after the pass: kept, with the plain correction after.
      const promised = checked && queued === 0 && ran === 0 && promisesChange(said);
      if (!claims && !readBacks && !promised) return null;
      return { drop: { claims, readBacks, asks: appended && readBacks }, correction: checked && queued === 0 && ran === 0 ? NOTHING_CHANGED : null };
    };
    /** The hub's words after hers at the end of a reply: a read-back she didn't say, or the correction. */
    const closeReply = (said: string) => {
      // What ran straight away, in the hub's words, first: the record doesn't rest on how she put it.
      const done = connectorsBox.doneLines();
      if (done) {
        emitStep(reader.flush());
        emitStep(reader.push(done));
      }
      const readBack = addReadBack(said);
      const check = changeCheck(said, Boolean(readBack));
      if (check?.correction) {
        emitStep(reader.flush());
        emitStep(reader.push(check.correction));
      }
      // A reminder they asked for, said to be set, and no reminder call even after the pass: the hub says so.
      const unset = reminderAsk && remindersBox.calls() === 0 && claimsReminderSet(said) ? (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(content) ? REMINDER_NOT_SET.ja : REMINDER_NOT_SET.en) : null;
      if (unset) {
        emitStep(reader.flush());
        emitStep(reader.push(unset));
      }
      return { appendix: [done, readBack, check?.correction, unset].filter(Boolean).join("\n") || null, drop: check?.drop ?? null };
    };
    /** Memory lines she wrote as text (save, done, fix): other work this reply. */
    const directivesWritten = () => {
      const parsed = parseHandoffDirective(gate.raw());
      return parsed.memories.length > 0 || parsed.done.length > 0 || parsed.fixes.length > 0;
    };
    /**
     * The hub ran their yes and her reply never came (the model failed, or only a mood line twice): the hub
     * says what its run did, in its own words, and keeps it as the reply, so the owner and the next turn know.
     */
    const saveHubLine = (detail: string): boolean => {
      const line = replySaved ? null : connectorsBox.hubLine();
      if (!line) return false;
      reader = createSpeechReader();
      gate = newGate();
      emitStep(reader.push(line));
      const final = reader.finish();
      emitStep(final);
      persistAssistant(final.text, final.allSentences, replyModel(), { latencyMs: null, ttftMs: null, inputTokens: null, outputTokens: null, ok: false, errorDetail: `hub line for the yes it ran: ${detail}` });
      return true;
    };
    /** Set when a reply came back as nothing but a mood line; it gets one more try. */
    let onlyMood = false;
    /** The picture the owner asked for, this reply only (capture.ts): never stored or logged. Dropped if they cancel first. */
    let lookImage: LookAttachment | undefined = input.look?.ok ? { mediaType: input.look.image.mediaType, data: input.look.image.data, label: input.look.label, ...(input.look.readout ? { readout: input.look.readout } : {}) } : undefined;
    let lookNoteLine = input.look?.note ?? input.lookHint ?? "";
    /** They put headphones on (or took them off) a few minutes ago: one line, once, for whoever answers first. */
    const audioNews = audioOutputs.take() ?? "";
    // "Do I have my AirPods on?": where the sound goes, as the Mac last said (10 Dec: "I don't have anything that reads your audio output").
    const audioLine = asksAudioOutput(content) ? `[context] They're asking about their Mac's sound output. From the hub: ${audioOutputs.answer()}` : audioNews;
    const attempt = (retry: boolean) => {
      if (lookImage && input.look?.ok) pictureSent = input.look.kind;
      return sendAttempt(retry);
    };
    trace.mark("context");
    /**
     * 21 Dec: "Nothing on the 23rd in LifeOS." after reads of today only, and the 23rd had nine. A day said to have
     * nothing needs a read of that day that found none and wasn't cut; else one pass reads it and puts it right. Her
     * sentence was held back (the gate's `holdNothing`), so the correction stands in for it. Joined to any other pass
     * the end of her turn takes, so an earlier one never shuts it out.
     */
    const withNothing = (other: string | { note: string; requireTool: true } | null): string | { note: string; requireTool: true } | null => {
      if (nothingChecked || !connectorsLine) return other;
      const nothing = connectorsBox.nothingNote(parseHandoffDirective(gate.raw()).cleanText);
      if (!nothing) return other;
      nothingChecked = true;
      lookupPass = true;
      if (!other) {
        emitStep(reader.flush());
        return { note: nothing, requireTool: true as const };
      }
      return { note: `${typeof other === "string" ? other : other.note}\n${nothing}`, requireTool: true as const };
    };
    const sendAttempt = (retry: boolean) => anthropic.streamReply({
      system: systemPromptFor(speaker, voiceLocale, agents),
      trailingContext: [
        trailing ?? "",
        toolsFirst,
        lookNoteLine,
        audioLine,
        modelAskNote(tier.modelAsk, replyModel()),
        retry ? "[context] Your last try had only the mood line and no words. Write the mood line, then your reply." : "",
      ]
        .filter(Boolean)
        .join("\n") || undefined,
      history,
      fullThinking: tier.think === "full",
      lightThinking: tier.think === "light",
      speaker: { id: speaker.id, names },
      image: lookImage,
      // Only a reply carrying a picture is called off when they hang up: the picture mustn't arrive after they cancelled.
      // Any reply is called off when they interrupt it (interrupt.ts).
      signal: lookImage && input.signal ? (input.cancel ? AbortSignal.any([input.signal, input.cancel]) : input.signal) : input.cancel,
      tools: toolsFor(bridges, systemControls, lifeosAdds),
      // A yes to what she offered may carry her draft into a tool call: the full cap.
      maxTokens: replyTokenCap(shape, content, { consent: answerToProposal(content) === "yes" || correctionConsent(content, prior) > 0 || offered(prior.lastReply) }),
      forceToolFirst: forceToolFirst && !retry,
      onToolCalls: async (calls, info) => {
        // Her last sentence goes to the voice now, not after the next request.
        emitStep(reader.flush());
        const sentBefore: number[] = [];
        // Each call starts in order (the Mac counts its actions as they're sent); a connector read is awaited.
        const results = await Promise.all(
          // LifeOS's own add tool is a connector_invoke call underneath: every label, check and log sees it as one.
          calls.map(asConnectorCall).map((call) => {
            sentBefore.push(sentToMac.length);
            // The pill says what she's doing before it runs ("Checking your calendar…").
            input.status?.say(speaker.id, labelForTool(call.name, call.input, (id, action) => db.connectors.about(id, action)), toolTag(call.name, call.input));
            // fill_fields first: it has its own rule for a turn that saw a picture (only the owner's own words).
            if (fillBox.handles(call.name)) return fillBox.apply((call.input && typeof call.input === "object" ? call.input : {}) as Record<string, unknown>);
            return appBox.handles(call.name)
              ? // A turn that saw a picture opens and moves nothing on her word: only commands the hub read from their message ran.
                lookedThisTurn && (MAC_TOOL_NAMES.includes(call.name) || SYSTEM_TOOL_NAMES.includes(call.name))
                ? Promise.resolve(lookTaintOutcome(LOOK_APP_REFUSAL))
                : appBox.apply(call)
              : remindersBox.handles(call.name)
                ? remindersBox.apply(call)
                : notesBox.handles(call.name)
                  ? notesBox.apply(call)
                  : connectorsBox.handles(call.name)
                    ? (lookedThisTurn && lookRefusal(call)) || connectorsBox.apply(call)
                    : box.apply(call);
          }),
        );
        // 5 Dec: what the Mac did, before she goes on ("Calculator's on the right half now." when it wasn't).
        await Promise.all(
          calls.map(async (_call, index) => {
            const sent = sentToMac.slice(sentBefore[index], sentBefore[index + 1] ?? sentToMac.length);
            if (!sent.length) return;
            const settled = await Promise.all(sent.map((item) => item.result));
            if (sent.some((item, at) => item.action.type === "system" && item.action.op === "now_playing" && settled[at]?.detail)) songTitleSeen = true;
            const report = toolResultReport(sent.map((item, at) => ({ action: item.action, result: settled[at] ?? null })));
            if (report) results[index] = report;
          }),
        );
        calls.forEach((call, index) => {
          const outcome = results[index]!;
          toolLog.push({ name: call.name, status: outcome.status, ...(outcome.status === "refused" || outcome.status === "declined" ? { why: outcome.content } : {}) });
        });
        // A summon written before the call stays the last line, whatever she says after it.
        gate.lift();
        // Her words after the call carry on: a sentence she already said isn't said again.
        gate.noteToolRound();
        // A refusal is never reported: her words after it lose any sentence that does.
        if (results.some((outcome) => outcome.status === "refused")) {
          refusedThisTurn = true;
          gate.noteRefusal();
        }
        const spoken = gate.spoken();
        const handedOn = gate.liftedLines().some((line) => /^(?:summon|hand_back)\b/i.test(line));
        // Saved and already said: her words after it are dropped (a summon she owes is kept), or, with a summon
        // already written, the reply ends here.
        // Her words since the round that gave her a question about the event: only they can have asked it.
        const settled = !info.hiddenWords && roundSettled(results, spoken, questionAt == null ? "" : spoken.slice(questionAt), content);
        if (questionAt == null && results.some((outcome) => /Not read back yet\. Ask them/.test(outcome.content))) questionAt = spoken.length;
        // The quiet round only exists for a summon she may still owe: when a handoff is plausible at all.
        const next = settled ? (handedOn || !handoffPlausible ? "stop" : "quiet") : "speak";
        const answers = lookupPass && next === "speak" && calls.some((call) => connectorsBox.handles(call.name));
        const last = results.length - 1;
        // A short turn stays short after a tool: the result is far from the length line.
        const keepShort = next === "speak" && calm ? toolRoundLength(shape) : null;
        results[last] = { ...results[last]!, content: `${results[last]!.content} ${roundGuidance(results, { spoken, hiddenWords: info.hiddenWords, next, answerRest: next === "speak" && asksMoreThanKeeping(content) })}${keepShort ? ` ${keepShort}` : ""}` };
        return { results, next: answers ? ("answer" as const) : next };
      },
      // Only a summon or hand_back line survives the quiet round; memory lines in it are dropped.
      onQuietText: (text) => gate.addLines(text.split("\n").filter((line) => /^\s*(?:summon|hand_back)\b/i.test(line) && isDirective(line))),
      // Her unbacked "nothing" rides on whatever pass the end of her turn takes (only one runs), or takes its own.
      onEndTurn: () => withNothing((() => {
        // "I'll open it" with no open_view call opened nothing: one quiet pass to make the call.
        const saidSoFar = parseHandoffDirective(gate.raw()).cleanText;
        // 4 Dec: "Reminders, opening now." with no call slipped past the claim check, so asking for a screen
        // by name ("open the reminder page") gets the pass too.
        // 4 Dec: "Left half, coming up." for "move TextEdit so it only takes up the left side", and no call:
        // asked for a window change and made no call at all, she gets the same quiet pass.
        // 6 Dec: "Let me pull two random ones from your MyAnimeList list." and the reply ended, four times running.
        // A lookup she promised, with connectors to make it and no connector call: one forced pass, and its answer is shown.
        // 6 Dec: she wrote two read-backs herself with nothing queued, then said the event was "off Google Calendar
        // and Apple Calendar" with no delete made. A change claimed, or written out as a read-back, with no change
        // queued or run in this reply: one forced pass to make the call, and its answer is shown.
        // 6 Dec, 12:49: "I'll queue the two deletes now, and nothing runs until you say yes" after two searches
        // and no change call: a promise to make or queue the change now gets the same pass.
        if (!lookupPass && changeTalk() && !connectorsBox.hubRan()) {
          const { queued, ran } = connectorsBox.changes();
          // Her promise to make it now counts though it was taken out of her words ("Adding that now.", nothing called).
          const promised = [saidSoFar, ...gate.droppedPromises()].join("\n");
          if (queued === 0 && ran === 0 && (claimsChange(saidSoFar) || writesReadBack(saidSoFar) || promisesChange(promised))) {
            lookupPass = true;
            emitStep(reader.flush());
            return { note: CHANGE_NOTE, requireTool: true as const };
          }
        }
        // 16 Dec, a real-model run: 「…をLifeOSに追加して」, and she wrote her own read-back with no call. Asked to
        // add a LifeOS event (or answering her question about one) with no call at all: one forced pass to make it.
        if (!lookupPass && connectorsBox.calls() === 0 && !connectorsBox.hubRan() && connectorsBox.lifeosCallDue()) {
          lookupPass = true;
          emitStep(reader.flush());
          return { note: LIFEOS_CALL_NOTE, requireTool: true as const };
        }
        if (!lookupPass && connectorsLine && connectorsBox.calls() === 0 && (promisesLookup(saidSoFar) || deniesConnectorAbility(saidSoFar))) {
          lookupPass = true;
          emitStep(reader.flush());
          return { note: LOOKUP_NOTE, requireTool: true as const };
        }
        // "Turned it down." / "Paused it." with no call: nothing changed on the Mac. One forced pass to make the call.
        if (systemTalk && appBox.calls() === 0 && claimsSystemChange(saidSoFar)) {
          emitStep(reader.flush());
          return { note: OPEN_NOTE, requireTool: true as const };
        }
        if (windowAsked && appBox.calls() === 0) {
          // (Off in Settings: no Mac tools, so no pass; her context says where to turn it on.)
          emitStep(reader.flush());
          return { note: OPEN_NOTE, requireTool: true as const };
        }
        // 4 Dec: "Maximising Safari now." / "Safari's minimised." with no call: on the Mac, a reply that claims an app or
        // window change nobody made gets the forced pass too, whatever the hub thought of the ask.
        if (
          // 4 Dec: "Safari's open again. I'll put it on the right half…" for "do it again", nothing run.
          !macCommand &&
          onMac &&
          bridges &&
          appBox.calls() === 0 &&
          (windowTalk || appNamed || input.recentMac || asksWindowControl(content) || asksArrange(content)) &&
          // A question gets options described ("TextEdit on the left half…"): only a promise counts then.
          // Arranging words count only about apps or windows: she names one, or they were just talking about them.
          (asksForInfo(content)
            ? promisesWindowChange(saidSoFar, appsNamed(saidSoFar, installed).length > 0 || windowTalk || Boolean(input.recentMac))
            : claimsWindowChange(saidSoFar, appsNamed(saidSoFar, installed).length > 0 || windowTalk || asksArrange(content)))
        ) {
          emitStep(reader.flush());
          return { note: OPEN_NOTE, requireTool: true as const };
        }
        if (!macCommand && appBox.calls() === 0 && asksToOpen(content) && (claimsToOpen(saidSoFar) || deniesOpening(saidSoFar, selfNames(speaker.id)) || viewNamed(content))) {
          emitStep(reader.flush());
          // She said she was opening it, or they named one of this app's screens: there's something to call.
          return claimsToOpen(saidSoFar) || (viewNamed(content) && !deniesOpening(saidSoFar, selfNames(speaker.id))) ? { note: OPEN_NOTE, requireTool: true as const } : OPEN_NOTE;
        }
        // 16 Dec, a real-model run: "Set the 7:30pm reminder, then." for "remind me 30 min before", and no call. A
        // reminder asked for and said to be set, with no reminder call: one forced pass to make it.
        if (!reminderCheck && reminderAsk && remindersBox.calls() === 0 && claimsReminderSet(parseHandoffDirective(gate.raw()).cleanText)) {
          reminderCheck = true;
          emitStep(reader.flush());
          return { note: REMINDER_CALL_NOTE, requireTool: true as const };
        }
        // "It's in your notes" for "make a note…" with nothing written: one quiet pass to make the call. Forced only
        // when she plainly said it's saved and they plainly asked; a bare "Noted." gets an unforced pass, and only for a plain ask.
        if (!memoryCheck && notesBox.asked && notesBox.landed() === 0 && box.saveAttempts() === 0) {
          const said = parseHandoffDirective(gate.raw()).cleanText;
          const claim = noteClaim(said);
          const clear = notesBox.strength === "clear";
          if (claim === "strong" || (clear && (claim === "soft" || memoryClaim(said) === "claim"))) {
            memoryCheck = { claim: "claim", retried: true };
            emitStep(reader.flush());
            return claim === "strong" && clear ? { note: noteCorrectiveNote(), requireTool: true as const } : noteCorrectiveNote();
          }
        }
        // A note written or changed: "I've updated it" and "noted" are about the note.
        if (notesBox.landed() > 0) return null;
        // "I'm fixing it" with no correct_memory call changed nothing: one quiet pass to make the call.
        if (!memoryCheck && box.fixAttempts() === 0 && !box.effects.updated.length && box.fixClaim(parseHandoffDirective(gate.raw()).cleanText)) {
          memoryCheck = { claim: "fix", retried: true };
          emitStep(reader.flush());
          return correctiveNote("fix");
        }
        // Once per owner message: a retry after a mood-only reply doesn't get a second nudge.
        if (memoryCheck || box.saveAttempts() > 0 || box.effects.completed.length || box.effects.updated.length) return null;
        // "I'll remember to remind you" with a reminder set is about the reminder, not memory.
        if (remindersBox.calls() > 0) return null;
        // Their yes just accepted what she offered: "it's saved" is true.
        if (recallAlso?.length) return null;
        const said = parseHandoffDirective(gate.raw());
        if (said.memories.length) return null;
        const claim = memoryClaim(said.cleanText);
        if (!claim) return null;
        memoryCheck = { claim, retried: true };
        emitStep(reader.flush());
        return correctiveNote(claim);
      })()),
      handlers: {
        onText: (delta) => {
          trace.mark("firstText");
          assembled += delta;
          const shown = gate.push(delta);
          settleMood();
          if (shown) emitStep(reader.push(shown));
        },
        onDone: ({ model, latencyMs, ttftMs, inputTokens, outputTokens, ...extra }) => {
          finished = true;
          const cutAtCap = extra.stopReason === "max_tokens";
          const rest = gate.finish(cutAtCap);
          settleMood();
          // Nothing but a mood line: no empty bubble, no empty speech. Its tokens were billed: kept for the retry's log.
          if (!gate.raw().trim() && !gate.heldDropped().length) {
            carried.push(...(extra.requests ?? []));
            onlyMood = true;
            return;
          }
          if (rest) emitStep(reader.push(rest));
          const closing = closeReply(parseHandoffDirective(gate.raw()).cleanText);
          const final = reader.finish(cutAtCap);
          emitStep(final);
          persistAssistant(
            final.text,
            final.allSentences,
            model,
            {
              cutAtCap,
              latencyMs,
              ttftMs,
              inputTokens,
              outputTokens,
              cacheReadTokens: extra.cacheReadTokens,
              cacheWriteTokens: extra.cacheWriteTokens,
              requests: extra.requests,
              thinking: extra.thinking,
              rounds: extra.rounds,
              toolCalls: extra.toolCalls,
              firstTextRound: extra.firstTextRound,
            },
            closing.appendix,
            closing.drop,
          );
        },
        onError: (error, timing) => {
          if (finished) return;
          finished = true;
          // Requests that finished before the failure were billed: on the reply kept below when she'd spoken, else here.
          const billed = gate.spoken() ? [] : [...carried.splice(0), ...(timing?.requests ?? [])];
          const columns = tokenColumns(billed);
          const est = estimateUsd(replyModel(), billed);
          logUsage({
            kind: "error",
            thread_id: thread.id,
            message_id: null,
            agent_id: speaker.id,
            provider: anthropic.provider ?? "anthropic",
            model: replyModel(),
            ok: false,
            latency_ms: timing?.latencyMs ?? null,
            ttft_ms: timing?.ttftMs ?? null,
            input_tokens: null,
            output_tokens: null,
            ...columns,
            chars: null,
            chars_in: ownerChars,
            detail: error.message,
            meta: billed.length ? JSON.stringify({ estimatedUsd: est, ...(billed.length > 1 ? { requests: compactRequests(billed) } : {}) }) : null,
          });
          // Cut off after she'd already spoken: keep what was said (and what it saved) as her reply.
          if (gate.spoken()) {
            const rest = gate.finish();
            settleMood();
            if (rest) emitStep(reader.push(rest));
            const closing = closeReply(parseHandoffDirective(gate.raw()).cleanText);
            const final = reader.finish();
            emitStep(final);
            persistAssistant(
              final.text,
              final.allSentences,
              replyModel(),
              {
                latencyMs: timing?.latencyMs ?? null,
                ttftMs: timing?.ttftMs ?? null,
                inputTokens: null,
                outputTokens: null,
                requests: timing?.requests,
                ok: false,
                errorDetail: `cut off: ${error.message}`,
              },
              closing.appendix,
              closing.drop,
            );
            return;
          }
          if (saveHubLine(`no reply (${error.message})`)) return;
          reportOrphans();
          emit("error", { error: error.message });
          live?.finish();
        },
      },
    });

    // She says she's looking (or why she can't) before her reply: the hub's words, in her voice.
    if (lead) {
      emitStep(reader.push(`${lead}\n`));
      emitStep(reader.flush());
    }
    // Asked out loud: a moment after "Let me look at your screen." to call it off before the picture is sent.
    if (lookImage && (input.lookPauseMs ?? 0) > 0) await pauseFor(input.lookPauseMs!, input.signal);
    if (lookImage && input.signal?.aborted) {
      lookImage = undefined;
      lookNoteLine = lookDroppedNote(input.look!.kind);
    }
    await attempt(false);
    if (onlyMood) {
      onlyMood = false;
      finished = false;
      assembled = "";
      reader = createSpeechReader();
      gate = newGate();
      await attempt(true);
      if (onlyMood) {
        // Both tries were billed: their tokens go on this event, so a hub line saved below has none left to count twice.
        const billed = carried.splice(0);
        const est = estimateUsd(replyModel(), billed);
        logUsage({
          kind: "error",
          thread_id: thread.id,
          message_id: null,
          agent_id: speaker.id,
          provider: anthropic.provider ?? "anthropic",
          model: replyModel(),
          ok: false,
          latency_ms: null,
          ttft_ms: null,
          input_tokens: null,
          output_tokens: null,
          ...tokenColumns(billed),
          chars: null,
          chars_in: ownerChars,
          detail: "reply had only a mood line, twice",
          meta: billed.length ? JSON.stringify({ estimatedUsd: est, rounds: billed.length, ...(billed.length > 1 ? { requests: compactRequests(billed) } : {}) }) : null,
        });
        if (saveHubLine("only a mood line, twice")) return turnAction;
        reportOrphans();
        emit("error", { error: `${speaker.displayName} didn't find any words. Try again?` });
        live?.finish();
        return null;
      }
    }

    if (!finished && assembled) {
      gate.finish();
      settleMood();
      const filtered = dropPlans(
        dropMetaLead(
          dropNarration(dropNarratedLines(firstPersonSelf(stripSelfLabels(dropToolCallText(extractMoodLines(stripEmoji(stripControlTags(assembled)), speaker.id, true).text, true), selfNames(speaker.id)), selfNames(speaker.id)), true), true),
          true,
          selfNames(speaker.id),
        ),
        true,
      ).text;
      const unrefused = refusedThisTurn ? dropRefusalNarration(filtered, true).text : filtered;
      // Her machinery said out loud never stays (reply-filter.ts `isMachineryTalk`), nor a promise of a change that isn't held.
      const spoken = dropSentencesWhere(unrefused, true, 0, (sentence) => isMachineryTalk(sentence, machineryRound()) || (changeTurn() && promisesChangeNow(sentence))).text;
      const fallback = parseReply(parseHandoffDirective(spoken).cleanText);
      if (fallback.text.trim()) {
        const done = connectorsBox.doneLines();
        const readBack = connectorsBox.missingReadBack(fallback.text);
        const check = changeCheck(fallback.text, Boolean(readBack));
        const appendix = [done, readBack, check?.correction].filter(Boolean).join("\n") || null;
        const whole = appendix ? parseReply(`${parseHandoffDirective(spoken).cleanText}\n${appendix}`) : fallback;
        persistAssistant(whole.text, whole.sentences, replyModel(), undefined, appendix, check?.drop);
      }
    }
    if (!replySaved) saveHubLine("no reply");
    live?.finish();
    return turnAction;
  }

  return async function speakerTurn(input: SpeakerTurnInput): Promise<HandoffAction | null> {
    const opened: { finish(): void }[] = [];
    try {
      return await speakerTurnOnce(input, opened);
    } finally {
      // A turn that threw still ends its speech: a listener waiting on the next clip hears the end.
      for (const live of opened) live.finish();
    }
  };
}
