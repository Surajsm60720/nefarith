import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from "react";
import { lazyPanel, PanelBoundary, PanelLoading } from "./lazyPanel.tsx";
import { flushSync } from "react-dom";
import {
  agentById,
  isCastAgentId,
  loadCastManifest,
  displayNameFor,
  type CastAgent,
  type CastAgentId,
  type CastManifest,
} from "./cast.ts";
import type { ChatSummary } from "./chats.ts";
import { leaveTo, markAnswered, markSpoken, startRound, waitingSeats, type Round } from "./roundtable.ts";
import { createChatActions, type ChatActionDeps } from "./chatActions.ts";
import { ChatsPanel } from "./ChatsPanel.tsx";
import {
  announceNotices,
  decideNotice,
  forgetNotice,
  mergeNotices,
  noticesFrom,
  noticeMemoryId,
  settleProposals,
  undoNotice,
  undoNoteNotice,
  type MemoryFilter,
  type MemoryNotice,
} from "./memory.ts";
import { MemoryPanel } from "./MemoryPanel.tsx";
import {
  addFiredChip,
  createReplayGate,
  chipsFrom,
  createEventChannel,
  createSeenTracker,
  createSpeechLine,
  mergeChips,
  nudgeAnnouncement,
  nudgeKey,
  nudgePlan,
  pageIdle,
  patchFired,
  readLists,
  ReminderError,
  reminderErrorText,
  stillWorthSaying,
  withoutFired,
  type EventSourceLike,
  type ReminderChip,
  type ReminderEvent,
  type SpeakerEvent,
} from "./reminders.ts";
import { FiredActions } from "./Script.tsx";
import { RemindersPanel } from "./RemindersPanel.tsx";
import { NotesPanel } from "./NotesPanel.tsx";
import { parseNotesEvent } from "./notes.ts";
import { houseSpeak, parseSettingsEvent, parseVoiceOverride, voiceOnAtLoad, type HubSettings, type VoiceOverride } from "./settings.ts";
import { emotionAt, type PacedSentence } from "./pace.ts";

import { Notice, ReminderChipLine, Script } from "./Script.tsx";
import { Stage, type PresenceState, type StageStatus, type VoiceFrame } from "./Stage.tsx";
import { CLIP_WAIT_MS, clipCountMismatch, createReplyEnd, RETRY_MS } from "./replyEnd.ts";
import { StreamPlayer, type ClipOutcome } from "./streamPlayer.ts";
import { clearStageMood, resetStageMoods, setStageMood, type StageMoodInput } from "./stageMood.ts"; // stage mood
import { stageAgentFor } from "./stageHold.ts";
import type { StageTouch } from "./stageTouch.ts";
import {
  fetchTouchClip,
  fetchTouchLine,
  playTouchClip,
  playTouchMedia,
  readingMs,
  reportTouchResult,
  TOUCH_MEDIA_LEVEL,
  TOUCH_WAIT_MAX_MS,
  type TouchClipAudio,
  type TouchMediaHandle,
} from "./touchVoice.ts";
import { failureFor, isTalkError, talkLine, type SubmitResult } from "./talk.ts";
import { MicButton } from "./TalkControls.tsx";
import { parseCameraModeEvent, showCameraButton, stopCameraMode } from "./cameraMode.ts";
import { parseVoiceStatusEvent, VOICE_BACK_MS, voiceStatusLine } from "./voiceStatus.ts";
import { glowFor } from "./presenceMark.ts";
import { isMostlyJapanese } from "./text.ts";
import { useTalk } from "./useTalk.ts";
import { NOT_COPIED, copyFromAction } from "./clipboard.ts";
import { createSwipeDriver, overSidewaysScroller, swipeState, type SwipeTarget } from "./swipe.ts";
import { HeadphonesSign } from "./HeadphonesSign.tsx";
import { Icon } from "./icons.tsx";
import { chatTheme } from "./moodWords.ts";
import { panelToClose } from "./panelRoom.ts";
import { followGlass } from "./replyGlass.ts";
import { ListeningChip, NameChip, TimeChip, VoiceMenu, useListenSeconds, useOpeningMoment } from "./StageChrome.tsx";
import { ChatHeader } from "./Script.tsx";
import { DUCK_LEVEL, guessHeadphones, interruptHeader, interruptPayload, setHostTalkOver, talkOverEnabled, type InterruptPayload } from "./bargeIn.ts";
import { macMessage, clientHeaders, hostSaysReminder, pageStaysQuiet, levelThrottle, nativePlatform, onNativeCommand, postNative, presenceFrom, viewTarget, windowDragFor, type NativeCommand } from "./nativeBridge.ts";
import { bootThread, isUnreachable, keepTrying } from "./retry.ts";
import { VoiceOutput, failureLine, VoiceTrouble, clipToReplay, parseAudioRoute, replayOffset, stallReason, watchClock } from "./voiceOutput.ts";
import { createCompositionGuard, draftKeyAction } from "./composerKeys.ts";
import { isToolStep, replyWords, thinksOnSentence } from "./stageSteps.ts";

type Role = "user" | "assistant";

const RAIL_TAB_NAMES = { memory: "Memory", notes: "Notes", reminders: "Reminders", logs: "Logs", settings: "Settings" } as const;
type RailTab = keyof typeof RAIL_TAB_NAMES;
// Loaded the first time their tab opens: Logs is rarely looked at, and Settings is a browser-only tab.
const LogsPanel = lazyPanel(async () => (await import("./LogsPanel.tsx")).LogsPanel);
const SettingsPanel = lazyPanel(async () => (await import("./SettingsPanel.tsx")).SettingsPanel);

/** Inside the Mac app, its own Settings window holds what the Settings tab does; that tab is for browsers. */
/** The Library's tabs, the same in the Mac app and a browser. Settings is the gear's own sheet (a browser) or window (the Mac). */
const LIBRARY_TABS: readonly RailTab[] = ["memory", "notes", "reminders", "logs"];

type ChatMessage = {
  id: string;
  role: Role;
  content: string;
  emotion: string | null;
  model: string | null;
  sentences: PacedSentence[] | null;
  agent_id?: string | null;
  /** How the owner's line arrived. */
  source?: "typed" | "voice";
  /** She looked at their screen or them for this line (the hub's `capture`); the picture isn't kept. */
  look?: "screen" | "camera" | null;
  /** How she felt as she answered (apps/hub/mood.ts); null for the owner and older replies. */
  mood?: string | null;
  sample?: boolean;
};

type VoiceLocale = "en" | "jp";

/** The transcript is open or closed per viewer; the stage comes first. */
function readScriptOpen(): boolean {
  try {
    return localStorage.getItem("nef.script") === "open";
  } catch {
    return false;
  }
}

type Thread = ChatSummary;


/** Shown while the page can't reach the hub; it keeps trying on its own. */
const HUB_UNREACHABLE = "Can't reach the hub. Trying again…";

/** A failed request for the status line: unreachable (tried again), or the hub's own message. */
function failureText(error: unknown): string {
  return isUnreachable(error) ? HUB_UNREACHABLE : error instanceof Error ? error.message : String(error);
}

async function api(path: string, options?: RequestInit) {
  const res = await fetch(path, {
    headers: { "content-type": "application/json", ...(options?.headers || {}) },
    ...options,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const message = body && typeof body.error === "string" ? body.error : `Request failed (${res.status})`;
    throw Object.assign(new Error(message), { status: res.status, reason: typeof body?.reason === "string" ? body.reason : undefined });
  }
  if (res.status === 204) return null;
  return res.json();
}

function readSentences(message: { sentences?: unknown }): PacedSentence[] {
  if (Array.isArray(message.sentences)) return message.sentences as PacedSentence[];
  if (typeof message.sentences === "string" && message.sentences) {
    try {
      const parsed = JSON.parse(message.sentences) as unknown;
      return Array.isArray(parsed) ? (parsed as PacedSentence[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

export default function App() {
  /** She's turned down: the owner may be talking over her. */
  const [ducked, setDucked] = useState(false);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [activeId, setActiveId] = useState<string | null>(() => localStorage.getItem("nef.activeThread"));
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  // The open chat's name: kept for later views; not in the top bar or the tab (chat names stay private).
  const [, setTitle] = useState("New chat");
  /** The open chat is a roundtable: all five at the table (apps/hub/roundtable.ts). */
  const [roundtable, setRoundtable] = useState(false);
  /** This round at the table: who the hub said will answer, who has. */
  const [round, setRound] = useState<Round | null>(null);
  /** She's looking at the owner's screen or at them for this turn: the stage says so (the hub's `capture` event). */
  const [looking, setLooking] = useState<"screen" | "camera" | null>(null);
  /** The camera switch (Settings › Permissions in the Mac app): the composer's camera button shows only while it's on. */
  const [cameraSwitch, setCameraSwitch] = useState<"on" | "off" | undefined>(undefined);
  /** Camera mode (apps/hub/camera-mode.ts): the stage says "Camera on" while it is, on any surface. */
  const [cameraOn, setCameraOn] = useState(false);
  /** The camera button was pressed and the hub hasn't answered yet. */
  const [cameraBusy, setCameraBusy] = useState(false);
  /** "Invite everyone" came during a reply: it opens the table once the reply is done. */
  const [inviteWaiting, setInviteWaiting] = useState(false);
  /** The chat the owner was in before inviting everyone: "Leave table" goes back to it. */
  const tableCameFrom = useRef<string | null>(localStorage.getItem("nef.tableCameFrom"));
  const [voiceLocale, setVoiceLocale] = useState<VoiceLocale>("en");
  const [draft, setDraft] = useState("");
  /** Typing during conversation mode: listening waits until the message is sent, or the box is cleared and left. */
  const [typingPause, setTypingPause] = useState(false);
  const [status, setStatus] = useState("");
  const [statusError, setStatusError] = useState(false);
  /** The hub says this device isn't linked (401): the status line offers pairing. */
  const [unpaired, setUnpaired] = useState(false);
  const [health, setHealth] = useState("Checking…");
  const [healthOk, setHealthOk] = useState(false);
  const [streaming, setStreaming] = useState(false);
  /**
   * Her connector step while it runs (the hub's `status` for a connector, MCP server or look:
   * "Checking your calendar…"), until her next words stream in. Never her plain "Thinking…" or her
   * own quick tools (stageSteps.ts `isToolStep`): a plain reply shows no steps.
   */
  const [replyStatus, setReplyStatus] = useState<{ agentId: string; label: string; labelJa: string | null } | null>(null);
  /**
   * This turn's reply has started (her words streaming, or done). Stays on through the pauses between
   * her sentences, so the stage never flips back to waiting; off from a send until her first words.
   */
  const [replied, setReplied] = useState(true);
  const streamingRef = useRef(false);
  streamingRef.current = streaming;
  const [speaking, setSpeaking] = useState(false);
  /** Replies queued to speak that haven't finished; the mic waits for them in conversation mode. */
  const [speechPending, setSpeechPending] = useState(false);
  const pendingSpeech = useRef(0);
  const micRef = useRef<HTMLButtonElement>(null);
  /** A spoken message is on its way (transcribing or answering). */
  const talkSendingRef = useRef(false);
  const [railOpen, setRailOpen] = useState(false);
  const railOpenRef = useRef(false);
  const [railTab, setRailTab] = useState<RailTab>("memory");
  /** A browser's Settings, as a sheet over the stage (the Mac app opens its own Settings window instead). */
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The reply glass follows Settings › Appearance › Reply box (replyGlass.ts).
  useEffect(() => followGlass(), []);
  /** The Script (full transcript) beside or under the stage. */
  const [scriptOpen, setScriptOpen] = useState(readScriptOpen);
  const scriptOpenRef = useRef(scriptOpen);
  const [scriptView, setScriptView] = useState<"lines" | "chats">("lines");
  /** English for Japanese lines, by message id. Display only; never sent anywhere. */
  const [glosses, setGlosses] = useState<Record<string, string>>({});
  /** Phone layout: the Script is a sheet that hides the dialogue box. Matches the CSS breakpoint. */
  const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 900px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 900px)");
    const change = () => setNarrow(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  const glossAsked = useRef(new Set<string>());
  const [memoryTick, setMemoryTick] = useState(0);
  const [memoryFilter, setMemoryFilter] = useState<MemoryFilter>("all");
  /** What got saved or proposed in this chat, shown in the script. */
  const [notices, setNotices] = useState<MemoryNotice[]>([]);
  const [noticeSaid, setNoticeSaid] = useState("");
  const [logsTick, setLogsTick] = useState(0);
  /** Bumped when a connector or the master switch changes anywhere (a `connectors` event), so Settings' Connections reload. */
  const [connectorsTick, setConnectorsTick] = useState(0);
  /** Bumped to bring Settings' Connections into view (open_view settings.connectors in a browser). */
  const [connectionsShown, setConnectionsShown] = useState(0);
  const [settingsTick, setSettingsTick] = useState(0);
  const [remindersTick, setRemindersTick] = useState(0);
  /** Bumped when notes change anywhere (a `notes` event), so an open Notes tab reloads. */
  const [notesTick, setNotesTick] = useState(0);
  /** The latest `notes` event, so the Notes tab can warn about a change to the note being edited there. */
  const [notesChange, setNotesChange] = useState<{ id: number; change: "added" | "edited" | "deleted"; seq: number } | null>(null);
  /** Done and Snooze under each line a reminder went off as, until handled. Kept across chats: each sits under its own line. */
  const [firedChips, setFiredChips] = useState<ReminderChip[]>([]);
  const firedChipsRef = useRef(firedChips);
  firedChipsRef.current = firedChips;
  /**
   * A reminder from another chat, said or shown on the stage that's open
   * (the page was busy, or it came again on reconnect), with Done and Snooze
   * under it until handled or the owner moves on.
   */
  const [visiting, setVisiting] = useState<ReminderEvent | null>(null);
  /** Her voice went quiet on its own, or just came back: said in the dialogue box (voiceStatus.ts). */
  /** Her voice dropping out or coming back, said in her box until her next line (`at`: the line on stage when it came). */
  const [voiceNote, setVoiceNote] = useState<{ text: string; at: string | undefined } | null>(null);
  const voiceDownSeen = useRef(false);
  const stageReplyId = useRef<string | undefined>(undefined);
  const voiceNoteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Chats where a reminder went off while another chat was open: marked in the list until opened. */
  const [markedChats, setMarkedChats] = useState<ReadonlySet<string>>(() => new Set());
  /** Lines the owner already acted on: a tap on Done or Snooze never plays its queued line. */
  const actedLines = useRef(new Set<string>());
  const [nudgeSaid, setNudgeSaid] = useState("");
  /** Goings-off already handled or under way on this page (the hub re-sends unseen ones on reconnect). */
  const nudgesSeen = useRef(new Set<string>());
  /** A reminder is waiting to be spoken or speaking: the mic stays shut, as for a reply. */
  const [nudgeSpeaking, setNudgeSpeaking] = useState(false);
  /** The reminder line she is saying right now (its message id), so its actions sit under it on the stage. */
  const [sayingReminderId, setSayingReminderId] = useState<string | null>(null);
  /** Tells the hub a going-off was seen: on Done/Snooze, or after a few seconds on screen in a visible tab. */
  const seenTracker = useRef(
    createSeenTracker({
      post: (id) => void api(`/api/reminders/${id}/seen`, { method: "POST", body: "{}" }).catch(() => undefined),
    }),
  );
  /** Reminders a reply set or cancelled in this chat, as chips under it. */
  const [reminderChips, setReminderChips] = useState<ReminderChip[]>([]);
  const [manifest, setManifest] = useState<CastManifest | null>(null);
  const [activeAgentId, setActiveAgentId] = useState<CastAgentId>(() => {
    const saved = localStorage.getItem("nef.activeAgent");
    return saved && isCastAgentId(saved) ? saved : "nef";
  });
  /** Who is currently being heard — may differ from activeAgentId after a handoff. */
  const [speakingAgentId, setSpeakingAgentId] = useState<CastAgentId | null>(null);
  /** The line being spoken right now, from the live clip. */
  const [caption, setCaption] = useState("");
  const [replayingId, setReplayingId] = useState<string | null>(null);
  const voiceOnRef = useRef(true);
  const [voiceOn, setVoiceOn] = useState(() => {
    try {
      return localStorage.getItem("nef.voice") !== "off";
    } catch {
      return true;
    }
  });
  voiceOnRef.current = voiceOn;
  /** The Voice switch was used this visit: a house change pushed meanwhile doesn't override it. */
  const voiceTouched = useRef(false);
  /** The house's "speak replies" as last heard (null: nobody chose); the switch's override records it. */
  const houseSpeakRef = useRef<boolean | null>(null);
  function setVoice(on: boolean) {
    voiceOnRef.current = on;
    setVoiceOn(on);
  }
  function readStored(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  // How the page opens: this device's switch, else "Speak replies" from setup or Settings (any device).
  useEffect(() => {
    let live = true;
    fetch("/api/settings", { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<HubSettings>) : null))
      .then((settings) => {
        if (!live || !settings) return;
        setCameraSwitch(settings.lookCamera?.value);
        houseSpeakRef.current = houseSpeak(settings.speakReplies);
        if (voiceTouched.current) return;
        setVoice(voiceOnAtLoad(readStored("nef.voice"), parseVoiceOverride(readStored("nef.voiceOverride")), settings.speakReplies));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  /** "Speak replies" changed on some surface (or in this page's Settings tab). */
  function applyHouseSpeak(on: boolean, fromHere: boolean) {
    houseSpeakRef.current = on;
    if (!fromHere && voiceTouched.current) return;
    voiceTouched.current = false;
    try {
      localStorage.removeItem("nef.voiceOverride");
    } catch {
      // Remembering is a convenience only.
    }
    setVoice(on);
    if (!on) stopAllSpeech();
  }
  const applyHouseSpeakRef = useRef(applyHouseSpeak);
  applyHouseSpeakRef.current = applyHouseSpeak;
  const [presence, setPresence] = useState<PresenceState>({
    state: "idle",
    emotion: "default",
    line: "I'm here.",
    amp: 0,
  });

  const clock = useRef<{ line: string; emotion: string; lines?: Record<string, string> }>({
    line: "I'm here.",
    emotion: "default",
  });
  /** Who is on stage right now, readable from async handlers without stale closures. */
  const stageAgentRef = useRef<string>(activeAgentId);
  /** This turn queued a reply's voice: the stage waits for it before following the active companion. */
  const turnVoiceRef = useRef(false);
  const presenceMode = useRef(presence.state);
  const lastAssistantId = useRef<string | null>(null);
  const lastSentences = useRef<PacedSentence[]>([]);
  const messagesBox = useRef<HTMLElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  /** Her voice's Web Audio context, made afresh whenever it can't be trusted (voiceOutput.ts). */
  const [voiceOutput] = useState(() => new VoiceOutput({ native: () => nativePlatform() === "macos" }));
  /** The line playing now, started again from where it was when her sound goes wrong mid-line. */
  const voiceTroubleHook = useRef<((why: string) => void) | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const frameRef = useRef<number | null>(null);
  /** Live clips play one reply after another; bumping the token cancels the queue. */
  const speechQueue = useRef<Promise<void>>(Promise.resolve());
  const speechToken = useRef(0);
  /** Live speech ids queued or playing since the last stop; the hub stops their renders on interrupt. */
  const liveIds = useRef(new Set<string>());
  const playerRef = useRef<StreamPlayer | null>(null);
  /** The live reply sounding right now, and the words of each of its clips that have started: what an interruption says was heard. */
  const playingIdRef = useRef<string | null>(null);
  const heardClips = useRef(new Map<string, string[]>());
  /** Bumped when the owner talks over her mid-reply: the stream that was answering no longer drives the page. */
  const turnSeq = useRef(0);
  const sampleToken = useRef(0);
  const activeIdRef = useRef(activeId);
  const statusRef = useRef("");
  activeIdRef.current = activeId;

  const activeAgent: CastAgent | null = manifest ? agentById(manifest, activeAgentId) : null;
  /**
   * Who is on stage: whose voice is sounding; while voice is still queued or expected this
   * turn, whoever was there; otherwise the active companion. A second companion's `agent`
   * event changes `activeAgentId` while the first one still speaks; she comes on when her
   * first clip sounds (stageHold.ts).
   */
  const stageId = stageAgentFor({
    active: activeAgentId,
    held: stageAgentRef.current,
    speaking: speakingAgentId,
    voiceComing: speaking || speechPending || (streaming && turnVoiceRef.current),
  });
  const stageAgentId: CastAgentId = isCastAgentId(stageId) ? stageId : activeAgentId;
  stageAgentRef.current = stageAgentId;
  const stageAgent: CastAgent | null = manifest ? agentById(manifest, stageAgentId) : null;

  /**
   * The voice level and mouth change every frame while she speaks. They go to the
   * stage through this ref (and the stage's --amp), so the page re-renders only when
   * her state, mood or line changes, not 60 times a second.
   */
  const voiceFrame = useRef<VoiceFrame>({ amp: 0 });
  const stageRef = useRef<HTMLElement>(null);
  const shownPresence = useRef(presence);
  function showPresence(next: PresenceState) {
    presenceMode.current = next.state;
    voiceFrame.current = { amp: next.amp, mouth: next.mouth };
    stageRef.current?.style.setProperty("--amp", next.amp.toFixed(3));
    const last = shownPresence.current;
    if (last.state === next.state && last.emotion === next.emotion && last.line === next.line) return;
    shownPresence.current = next;
    setPresence(next);
  }

  function setStatusText(text: string, isError = false) {
    statusRef.current = text;
    setStatus(text);
    setStatusError(isError);
  }

  /** The on-stage companion's own idle line for this time of day. */
  function idleLine(): string {
    return clock.current.lines?.[stageAgentRef.current] ?? clock.current.line;
  }

  function applyActiveAgent(id: string | null | undefined, _detail?: string) {
    if (!id || !isCastAgentId(id)) return;
    // Her voice is still playing or on its way: the stage stays with it (see stageId).
    const held = pendingSpeech.current > 0 || presenceMode.current === "speaking" || (turnVoiceRef.current && streamingRef.current);
    if (!held) stageAgentRef.current = id;
    setActiveAgentId(id);
    if (!held && presenceMode.current === "idle") {
      showPresence({ state: "idle", emotion: clock.current.emotion, line: idleLine(), amp: 0 });
    }
    localStorage.setItem("nef.activeAgent", id);
  }

  async function selectAgent(id: CastAgentId) {
    // The owner picked her: she's on stage now, whoever is talking.
    stageAgentRef.current = id;
    applyActiveAgent(id);
    if (!activeId) return;
    try {
      const data = await api(`/api/threads/${activeId}/handoff`, {
        method: "POST",
        body: JSON.stringify({ agentId: id }),
      });
      applyActiveAgent(data.thread?.active_agent_id || id, `${data.agent?.displayName || id} on stage`);
      setLogsTick((tick) => tick + 1);
    } catch (error) {
      setStatusText(error instanceof Error ? error.message : String(error), true);
    }
  }

  function onStageStatus(next: StageStatus, detail: string) {
    if (next === "error") setStatusText(detail, true);
  }

  // Reloaded when the owner changes what they call someone (Settings › What you call them).
  const [castTick, setCastTick] = useState(0);
  useEffect(() => {
    let gone = false;
    void loadCastManifest().then((data) => {
      if (!gone) setManifest(data);
    });
    return () => {
      gone = true;
    };
  }, [castTick]);

  useEffect(() => {
    // Closed, the Script isn't laid out for anyone: reading its height would force a layout per token.
    // Opening it runs this again (scriptOpen), so it still opens at the bottom.
    if (!scriptOpen) return;
    const box = messagesBox.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [messages, streaming, notices, scriptOpen, scriptView, glosses]);

  /** Where focus goes after the Script opens or closes by the owner's hand. */
  const scriptFocus = useRef<"in" | "out" | null>(null);
  const scriptToggleRef = useRef<HTMLButtonElement>(null);
  const scriptPanelRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const target = scriptFocus.current;
    scriptFocus.current = null;
    if (!target) return;
    // After paint: the panel stops being inert first.
    requestAnimationFrame(() => {
      if (target === "in") scriptPanelRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
      else scriptToggleRef.current?.focus();
    });
  }, [scriptOpen]);

  // Both panels only where they fit beside each other; otherwise the one opened last stays
  // (a link inside Chats to Memory or Reminders swaps Chats for the Library), so nothing ends up
  // covered and inert while still on screen.
  const panelsBefore = useRef({ library: railOpen, chats: scriptOpen });
  useLayoutEffect(() => {
    const settle = () => {
      const now = { library: railOpenRef.current, chats: scriptOpenRef.current };
      const close = panelToClose(panelsBefore.current, now, window.innerWidth);
      panelsBefore.current = now;
      // Quietly: focus stays in the panel that just opened.
      if (close === "chats") {
        setScriptOpen(false);
        try {
          localStorage.setItem("nef.script", "closed");
        } catch {
          // Remembering is a convenience only.
        }
      } else if (close === "library") setRailOpen(false);
    };
    railOpenRef.current = railOpen;
    scriptOpenRef.current = scriptOpen;
    settle();
    window.addEventListener("resize", settle);
    return () => window.removeEventListener("resize", settle);
  }, [railOpen, scriptOpen]);

  function toggleScript(next = !scriptOpen) {
    scriptFocus.current = next ? "in" : "out";
    setScriptOpen(next);
    if (next) setScriptView("lines");
    try {
      localStorage.setItem("nef.script", next ? "open" : "closed");
    } catch {
      // Remembering is a convenience only.
    }
  }

  /** Ask the hub for English under a Japanese line, once per line. */
  function requestGloss(line: { id?: string; content?: string; sample?: boolean } | null | undefined) {
    const id = line?.id;
    if (!id || id === "live" || line.sample || !line.content || !isMostlyJapanese(line.content)) return;
    if (glossAsked.current.has(id)) return;
    glossAsked.current.add(id);
    void api(`/api/messages/${id}/gloss`, { method: "POST", body: "{}" })
      .then((data: { gloss?: string | null } | null) => {
        const gloss = data?.gloss;
        if (gloss) setGlosses((current) => (current[id] === gloss ? current : { ...current, [id]: gloss }));
      })
      .catch(() => {
        // No English this time; the line itself is still there. Let a later look try again.
        glossAsked.current.delete(id);
      });
  }

  // Notices belong to the chat they happened in.
  useEffect(() => {
    setNotices([]);
    setNoticeSaid("");
    setReminderChips([]);
  }, [activeId]);

  useEffect(() => {
    let gone = false;
    async function refreshHealth() {
      try {
        const data = await api("/api/health");
        if (gone) return;
        const modelOk = Boolean(data.model?.ok);
        const voiceOk = Boolean(data.voice?.ok);
        setHealth(`Model: ${data.model?.detail || "unreachable"} · Voice: ${data.voice?.detail || "unreachable"}`);
        setHealthOk(modelOk && voiceOk);
        if (data.presence?.line) {
          clock.current = {
            line: data.presence.line,
            emotion: data.presence.emotion || "default",
            lines: data.presence.lines,
          };
          if (presenceMode.current === "idle") {
            showPresence({ state: "idle", emotion: clock.current.emotion, line: idleLine(), amp: 0 });
          }
        }
      } catch (error) {
        if (gone) return;
        setHealth(failureText(error));
        setHealthOk(false);
        // Asked again while the hub can't be reached (see keepTrying); its own answer (a 4xx) stands.
        throw error;
      }
    }
    const stop = keepTrying(refreshHealth);
    return () => {
      gone = true;
      stop();
    };
  }, []);

  useEffect(() => {
    let gone = false;
    async function boot() {
      // A thread picked meanwhile (from the list, or a reminder opening its chat) is kept.
      const pickedBefore = activeIdRef.current;
      // Listed on every try, so a chat whose creating answer was lost isn't made twice.
      const data = await api("/api/threads");
      if (gone) return;
      let list = data.threads as Thread[];
      if (!list.length) {
        const created = await api("/api/threads", {
          method: "POST",
          body: JSON.stringify({ title: "New chat" }),
        });
        list = [created.thread];
      }
      if (gone) return;
      const id = bootThread(list, pickedBefore, activeIdRef.current);
      setThreads(list);
      if (id.keep) return;
      if (id.id) localStorage.setItem("nef.activeThread", id.id);
      setActiveId(id.id);
      if (id.id) await openThread(id.id, gone);
    }
    // The hub may be down as the page opens: keep trying, and clear the error once it answers.
    let failedText = "";
    const stop = keepTrying(
      async () => {
        await boot();
        if (!gone && failedText && statusRef.current === failedText) setStatusText("");
        if (!gone) setUnpaired(false);
      },
      {
        onFail: (error, _failures, final) => {
          if (gone) return;
          failedText = failureText(error);
          setStatusText(failedText, true);
          if (final && (error as { reason?: unknown }).reason === "unpaired") setUnpaired(true);
        },
      },
    );
    promptRef.current?.focus();
    return () => {
      gone = true;
      stop();
    };
  }, []);

  // Track the newest reply for Play; speech itself is live or rendered on demand.
  useEffect(() => {
    const newest = [...messages].reverse().find((message) => message.role === "assistant" && message.id !== "live");
    if (!newest) return;
    lastAssistantId.current = newest.id;
    lastSentences.current = readSentences(newest);
  }, [messages]);

  async function openThread(id: string, gone = false) {
    const data = await api(`/api/threads/${id}`);
    if (gone) return;
    setTitle(data.thread.title);
    setRoundtable(Boolean(data.thread.roundtable));
    setVoiceLocale(data.thread.voice_locale === "jp" ? "jp" : "en");
    applyActiveAgent(data.thread.active_agent_id || "nef");
    const next = (data.messages as ChatMessage[]).map((message) => ({
      ...message,
      sentences: readSentences(message),
    }));
    setMessages(next);
    const stored = (data.glosses ?? {}) as Record<string, string>;
    setGlosses(stored);
    // Older Japanese lines without English yet: only the recent few, not a whole history.
    for (const message of next.slice(-8)) if (!stored[message.id]) requestGloss(message);
    const newest = [...next].reverse().find((message) => message.role === "assistant");
    lastAssistantId.current = newest?.id ?? null;
    lastSentences.current = newest?.sentences ?? [];
    resetStageMoods(next as StageMoodInput[]); // stage mood: this thread's newest reply per companion; none → her emotion
    if (presenceMode.current !== "speaking" && presenceMode.current !== "sample") {
      // Her own newest face: with two answering, the newest reply may be someone still waiting to speak.
      const own = next.findLast((message) => message.role === "assistant" && message.agent_id === stageAgentRef.current);
      showPresence({
        state: "idle",
        emotion: own?.emotion || clock.current.emotion,
        line: idleLine(),
        amp: 0,
      });
    }
  }

  async function reloadThreads(id = activeIdRef.current) {
    const data = await api("/api/threads");
    setThreads(data.threads);
    if (id) await openThread(id);
  }

  function stopSpeechFrame() {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
  }

  function stopCurrentSpeech() {
    stopSpeechFrame();
    if (sourceRef.current) {
      try {
        sourceRef.current.stop();
      } catch {
        // already stopped
      }
      sourceRef.current.disconnect();
      sourceRef.current = null;
    }
  }

  function stopSample() {
    sampleToken.current += 1;
    setMessages((current) => current.filter((message) => !message.sample));
    if (presenceMode.current === "sample") {
      showPresence({ state: "idle", emotion: clock.current.emotion, line: idleLine(), amp: 0 });
    }
  }

  async function selectThread(id: string) {
    if (turnBusy()) return;
    stopSample();
    stopAllSpeech();
    setStatusText("");
    setRound(null);
    localStorage.setItem("nef.activeThread", id);
    setActiveId(id);
    setRailOpen(false);
    setScriptView("lines");
    await openThread(id);
  }

  async function createThread(table = false) {
    if (turnBusy()) return;
    stopSample();
    stopAllSpeech();
    setStatusText("");
    setRound(null);
    // Inviting everyone from an ordinary chat: "Leave table" comes back to it.
    if (table && activeIdRef.current && !roundtable) {
      tableCameFrom.current = activeIdRef.current;
      localStorage.setItem("nef.tableCameFrom", activeIdRef.current);
    }
    const created = await api("/api/threads", {
      method: "POST",
      body: JSON.stringify(table ? { roundtable: true } : { title: "New chat" }),
    });
    const id = created.thread.id as string;
    localStorage.setItem("nef.activeThread", id);
    setActiveId(id);
    setRailOpen(false);
    setScriptView("lines");
    await reloadThreads(id);
    promptRef.current?.focus();
  }

  /** "Invite everyone": a roundtable with all five. During a reply it waits for the reply to finish. */
  function inviteEveryone() {
    if (turnBusy()) {
      setInviteWaiting(true);
      setStatusText("Inviting everyone after this reply.");
      return;
    }
    // Already at an empty table: everyone's here, nothing to start.
    if (roundtable && !messages.some((message) => !message.sample)) {
      promptRef.current?.focus();
      return;
    }
    void createThread(true).catch((error) => setStatusText(error instanceof Error ? error.message : String(error), true));
  }

  /** "Leave table": back to the chat you came from, your newest ordinary chat, or a new one. */
  async function leaveTable() {
    if (turnBusy()) return;
    const back = leaveTo(threads, tableCameFrom.current, activeIdRef.current);
    if (back) await selectThread(back);
    else await createThread();
    promptRef.current?.focus();
  }

  const chatDeps = useRef<ChatActionDeps | null>(null);
  chatDeps.current = {
    api,
    activeId: () => activeIdRef.current,
    busy: turnBusy,
    setChats: setThreads,
    openChat: async (id) => {
      stopSample();
      stopAllSpeech();
      setStatusText("");
      localStorage.setItem("nef.activeThread", id);
      setActiveId(id);
      await openThread(id);
    },
  };
  const [chatActions] = useState(() => createChatActions(() => chatDeps.current!));

  async function refreshChats() {
    setThreads((await api("/api/threads")).threads as Thread[]);
  }

  async function renameChat(id: string, next: string) {
    const data = await api(`/api/threads/${id}`, { method: "PATCH", body: JSON.stringify({ title: next }) });
    const saved = data.thread.title as string;
    setThreads((current) => current.map((chat) => (chat.id === id ? { ...chat, title: saved } : chat)));
    if (activeIdRef.current === id) setTitle(saved);
  }

  async function setLocale(next: VoiceLocale) {
    if (!activeId || next === voiceLocale || turnBusy()) return;
    const previous = voiceLocale;
    setVoiceLocale(next);
    try {
      await api(`/api/threads/${activeId}`, {
        method: "PATCH",
        body: JSON.stringify({ voiceLocale: next }),
      });
      setStatusText(next === "jp" ? "Replies in Japanese now." : "Replies in English now.");
    } catch (error) {
      setVoiceLocale(previous);
      setStatusText(error instanceof Error ? error.message : String(error), true);
    }
  }

  /**
   * Read a turn's event stream: show the owner's line, stream replies in and
   * queue their speech. Throws on a turn error. Resolves to "silence" when a
   * spoken message had no words in it.
   */
  async function readTurn(
    res: Response,
    threadId: string,
    { speakAlways = false, onHeard }: { speakAlways?: boolean; onHeard?: () => void } = {},
  ): Promise<"replied" | "silence"> {
    if (!res.body) throw new Error("The hub sent no reply");
    const seq = turnSeq.current;
    turnVoiceRef.current = false;
    let raw = "";
    let liveSentences: PacedSentence[] = [];
    // A summon can bring a second speaker into the same stream.
    let liveAgentId: string = activeAgentId;
    let outcome: "replied" | "silence" = "replied";
    /** The newest line on screen from this turn, for memory notices to sit under. */
    let lastLineId: string | null = null;
    /** A connector step is up: her next words take its place. */
    let stepUp = false;
    let wordsStarted = false;
    /** Everything this turn saved or asked, read out together. */
    let turnNotices: MemoryNotice[] = [];
    const noteMemory = (payload: unknown, agentId: string | null) => {
      // A stream from a chat you've left doesn't write into this one.
      if (activeIdRef.current !== threadId) return;
      const found = noticesFrom(payload, { afterId: lastLineId, agentId });
      if (!found.length) return;
      setNotices((current) => mergeNotices(current, found));
      turnNotices = mergeNotices(turnNotices, found);
      setNoticeSaid(announceNotices(turnNotices, (id) => displayNameFor(manifest, id)));
      setMemoryTick((tick) => tick + 1);
    };
    /**
     * The streamed reply on screen, at most once a frame: tokens can arrive faster
     * than the screen draws, and each update re-renders the page. Any other event
     * shows what's pending first, so the order on screen never changes.
     */
    let liveFrame = 0;
    let liveShown = "";
    const showLive = () => {
      if (liveFrame) cancelAnimationFrame(liveFrame);
      liveFrame = 0;
      if (raw === liveShown) return;
      const shown = raw;
      const agentId = liveAgentId;
      liveShown = shown;
      setMessages((current) => {
        const without = current.filter((message) => message.id !== "live");
        return [
          ...without,
          {
            id: "live",
            role: "assistant",
            content: shown,
            emotion: "default",
            model: null,
            sentences: null,
            agent_id: agentId,
          },
        ];
      });
    };
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() || "";
        for (const chunk of chunks) {
          // The owner opened another chat: this stream no longer belongs on screen.
          if (activeIdRef.current !== threadId) {
            void reader.cancel().catch(() => undefined);
            return outcome;
          }
          // The owner talked over her: the hub calls this turn off, and the next one takes over.
          if (turnSeq.current !== seq) {
            void reader.cancel().catch(() => undefined);
            setMessages((current) => current.filter((message) => message.id !== "live"));
            return outcome;
          }
          let eventName = "message";
          let dataLine = "";
          for (const line of chunk.split("\n")) {
            if (line.startsWith("event:")) eventName = line.slice(6).trim();
            if (line.startsWith("data:")) dataLine += line.slice(5).trim();
          }
          if (!dataLine) continue;
          const payload = JSON.parse(dataLine) as ChatMessage & { text?: string; error?: string; emotion?: string };
          if (eventName === "delta") {
            raw += payload.text || "";
            if (stepUp) {
              stepUp = false;
              setReplyStatus(null);
            }
            if (!wordsStarted && raw) {
              wordsStarted = true;
              setReplied(true);
            }
            if (!liveFrame) liveFrame = requestAnimationFrame(showLive);
            continue;
          }
          if (liveFrame) showLive();
          if (eventName === "heard") {
            // Nothing said: "unheard" follows and no turn runs.
            if (payload.text) onHeard?.();
          } else if (eventName === "unheard") {
            outcome = "silence";
          } else if (eventName === "user") {
            setMessages((current) => [...current.filter((message) => !message.sample), payload]);
            lastLineId = payload.id ?? lastLineId;
            requestGloss(payload);
            // You spoke again: earlier asks can't be answered with a "yes" now.
            setNotices(settleProposals);
            // Spoken answers come in their own "memory" event; this covers a hub that puts them on your line.
            noteMemory(payload, null);
          } else if (eventName === "capture") {
            // Asked to look at the screen or through the camera: the stage says so until the turn is done (the
            // picture travels with her answer), or at once when no picture was taken.
            const cue = payload as unknown as { kind?: unknown; state?: unknown };
            const kind = cue.kind === "screen" || cue.kind === "camera" ? cue.kind : null;
            if (cue.state === "start") setLooking(kind);
            else if (cue.state !== "done") setLooking(null);
            const looked = lastLineId;
            if (cue.state === "done" && kind && looked) {
              setMessages((current) => current.map((message) => (message.id === looked && message.role === "user" ? { ...message, look: kind } : message)));
            }
          } else if (eventName === "status") {
            // Only a connector, MCP server or look shows as a step; "Thinking…" and her quick tools stay quiet.
            const step = payload as unknown as { agentId?: unknown; label?: unknown; labelJa?: unknown; tool?: unknown };
            if (isToolStep(step.tool) && typeof step.agentId === "string" && typeof step.label === "string") {
              stepUp = true;
              setReplyStatus({ agentId: step.agentId, label: step.label, labelJa: typeof step.labelJa === "string" ? step.labelJa : null });
            }
          } else if (eventName === "round") {
            // At the roundtable: who answers this message, in order (an invite mid-round adds one).
            const order = (payload as unknown as { speakers?: unknown }).speakers;
            if (Array.isArray(order)) setRound((current) => startRound(order.filter((id): id is string => typeof id === "string"), current));
          } else if (eventName === "mood") {
            setStageMood(payload as StageMoodInput); // stage mood: her face reacts before she speaks
          } else if (eventName === "memory") {
            noteMemory(payload, liveAgentId);
          } else if (eventName === "action") {
            // A companion opened a screen: one of this page's panels, or a native window.
            const action = payload as unknown as { type?: string; view?: unknown };
            if (action.type === "open") openView(action.view);
            // An app on the Mac: only the Mac app can open it (the hub sends this only to it).
            const mac = macMessage(action);
            if (mac) postNative(mac);
            // A draft she wrote: the Mac app copies it; in a browser the page does.
            if (action.type === "clipboard") {
              void copyFromAction(action).then((line) => {
                if (line) setStatusText(line, line === NOT_COPIED);
              });
            }
          } else if (eventName === "agent") {
            const arriving = payload as {
              id?: string;
              shortName?: string;
              arriving?: boolean;
              speechId?: string | null;
            };
            if (arriving.id) liveAgentId = arriving.id;
            if (arriving.speechId) queueLive(arriving.speechId, arriving.id ?? null, speakAlways);
            raw = "";
            liveShown = "";
            liveSentences = [];
            if (arriving.arriving && arriving.id) {
              applyActiveAgent(arriving.id, `${displayNameFor(manifest, arriving.id)} is coming in`);
              // Someone else's voice still holds the stage: her face waits for her own voice.
              if (stageAgentRef.current === arriving.id) {
                showPresence({ state: "thinking", emotion: "default", line: "Thinking…", amp: 0 });
              }
            }
          } else if (eventName === "sentence") {
            liveSentences = [...liveSentences, payload];
            // Her face waits for the next sentence's voice, but never drops out of speaking mid-reply.
            if (stageAgentRef.current === liveAgentId && thinksOnSentence(presenceMode.current)) {
              showPresence({
                state: "thinking",
                emotion: payload.emotion || "default",
                line: "Thinking…",
                amp: 0,
              });
            }
          } else if (eventName === "done") {
            setLooking(null);
            setReplyStatus(null);
            stepUp = false;
            setReplied(true);
            const sentences = readSentences(payload);
            setStageMood(payload as StageMoodInput); // stage mood: the stored reply's mood
            lastAssistantId.current = payload.id;
            lastSentences.current = sentences.length ? sentences : liveSentences;
            const donePayload = payload as ChatMessage & { activeAgentId?: string };
            if (donePayload.activeAgentId) {
              applyActiveAgent(
                donePayload.activeAgentId,
                `Now talking with ${displayNameFor(manifest, donePayload.activeAgentId)}`,
              );
            }
            setLogsTick((tick) => tick + 1);
            setRound((current) => markAnswered(current, payload.agent_id ?? liveAgentId));
            lastLineId = payload.id ?? lastLineId;
            noteMemory(payload, payload.agent_id ?? liveAgentId);
            const chips = chipsFrom(payload, payload.id);
            if (chips.length && activeIdRef.current === threadId) {
              setReminderChips((current) => mergeChips(current, chips));
              setRemindersTick((tick) => tick + 1);
            }
            setMessages((current) => [
              ...current.filter((message) => message.id !== "live"),
              { ...payload, sentences: lastSentences.current },
            ]);
            requestGloss(payload);
            // Only her own face settles: while another companion's voice holds the stage, playback sets it.
            if (stageAgentRef.current === (payload.agent_id ?? liveAgentId)) {
              showPresence({
                state: "idle",
                emotion: payload.emotion || clock.current.emotion,
                line: idleLine(),
                amp: 0,
              });
            }
          } else if (eventName === "error") {
            throw new Error(payload.error || "Model error");
          }
        }
      }
      // The stream ended: what's pending goes on screen.
      if (liveFrame) showLive();
    } finally {
      // Left the chat, failed or finished: a frame still pending has nothing to show.
      if (liveFrame) cancelAnimationFrame(liveFrame);
      setLooking(null);
      setReplyStatus(null);
    }
    return outcome;
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    const content = draft.trim();
    if (!activeId || turnBusy() || !content) return;
    stopSample();
    // Typed while she was still speaking: she's told what was heard of it.
    const interrupted = speaking || speechPending ? interruptNow() : null;
    stopAllSpeech("reply");
    talk.dismissNotice();
    if (voiceOn) {
      // Unlock sound inside the click/Enter so autoplay is allowed later.
      void unlockAudio().catch(() => undefined);
    }
    setStreaming(true);
    setReplied(false);
    // Her reply takes the box: a voice note never stands in for it afterwards.
    setVoiceNote(null);
    // A new round at the table starts clean.
    setRound(null);
    // Typing here makes this the speaker (the hub records it with the message).
    voiceHereRef.current = true;
    setDraft("");
    setTypingPause(false);
    setStatusText("");
    showPresence({ state: "thinking", emotion: "default", line: "Thinking…", amp: 0 });
    // Inside the Mac app: a screen or camera picture is taken only soon after a message the app sent.
    postNative({ type: "turn" });
    try {
      const res = await fetch(`/api/threads/${activeId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", ...clientHeaders() },
        body: JSON.stringify(interrupted ? { content, speak: voiceOn, interrupted } : { content, speak: voiceOn }),
      });
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Request failed (${res.status})`);
      }
      await readTurn(res, activeId);
      await reloadIfOpen(activeId);
    } catch (error) {
      await showTurnError(error, activeId);
    } finally {
      setStreaming(false);
      // A turn that failed or was called off before her words: nothing holds the line back.
      setReplied(true);
      promptRef.current?.focus();
    }
  }

  async function showTurnError(error: unknown, threadId: string) {
    clearStageMood(); // stage mood: drop the failed turn's provisional mood (the reload restores stored ones)
    setMessages((current) => current.filter((message) => message.id !== "live"));
    setStatusText(error instanceof Error ? error.message : String(error), true);
    showPresence({ state: "idle", emotion: clock.current.emotion, line: idleLine(), amp: 0 });
    try {
      await reloadIfOpen(threadId);
    } catch {
      // Keep the model error on screen.
    }
  }

  /** Refresh the chat list, and the open chat if it is still `threadId`. */
  async function reloadIfOpen(threadId: string) {
    await reloadThreads(activeIdRef.current === threadId ? threadId : activeIdRef.current);
  }

  /** A turn is under way: typed or spoken, from sending until the reply has streamed. */
  function turnBusy(): boolean {
    return streaming || talkSendingRef.current;
  }

  /**
   * The owner spoke: send the recording, and once the words come back run it
   * as their message. Replies are spoken whether or not Voice is on.
   */
  async function sendVoice(clip: Blob, heard: () => void, signal: AbortSignal, held = false, interrupted: InterruptPayload | null = null): Promise<SubmitResult> {
    const threadId = activeIdRef.current;
    if (!threadId) return { reason: "gone", message: "No chat open" };
    voiceHereRef.current = true;
    setRound(null);
    stopSample();
    setStatusText("");
    let res: Response;
    postNative({ type: "turn" });
    try {
      res = await fetch(`/api/threads/${threadId}/listen`, {
        method: "POST",
        // Held Space for this one message, or hands-free: the hub logs it with a look, and a hands-free yes to
        // "Want me to turn the camera on?" counts only right after she asks (apps/hub/run-turn.ts).
        headers: {
          "content-type": "audio/wav",
          "x-nef-trigger": held ? "push" : "handsfree",
          ...(interrupted ? { "x-nef-interrupted": interruptHeader(interrupted) } : {}),
          ...clientHeaders(),
        },
        body: clip,
        signal,
      });
    } catch {
      return signal.aborted ? "cancelled" : { reason: "offline" };
    }
    if (!res.ok || !res.body) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; reason?: string };
      return { reason: failureFor(res.status, body.reason), message: body.error };
    }
    let spoke = false;
    try {
      const outcome = await readTurn(res, threadId, {
        speakAlways: true,
        onHeard: () => {
          heard();
          spoke = true;
          setStreaming(true);
          setReplied(false);
          setVoiceNote(null);
          showPresence({ state: "thinking", emotion: "default", line: "Thinking…", amp: 0 });
        },
      });
      if (outcome === "replied") await reloadIfOpen(threadId);
      return outcome;
    } catch (error) {
      if (signal.aborted && !spoke) return "cancelled";
      await showTurnError(error, threadId);
      return spoke ? "turn-failed" : { reason: "failed", message: error instanceof Error ? error.message : String(error) };
    } finally {
      setStreaming(false);
      // A turn that failed or was called off before her words: nothing holds the line back.
      setReplied(true);
    }
  }

  const [composition] = useState(() => createCompositionGuard());
  function onDraftKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    const native = event.nativeEvent;
    const action = draftKeyAction(
      { key: event.key, shiftKey: event.shiftKey, isComposing: native.isComposing, keyCode: native.keyCode },
      event.currentTarget.value,
      composition.active(),
    );
    if (action === "type") return;
    event.preventDefault();
    if (action === "send") event.currentTarget.form?.requestSubmit();
  }

  /** Her voice's context, running (made afresh when the old one can't be trusted). First thing inside a gesture. */
  function unlockAudio() {
    return voiceOutput.get();
  }

  /**
   * Watch the audio clock while `sounding()`; `onTrouble` once, with why, when it stands still or
   * stops, or when the app says her sound went wrong (`audioRoute`) while this line plays.
   */
  function watchVoice(ctx: AudioContext, sounding: () => boolean, onTrouble: (why: string) => void): () => void {
    let fired = false;
    const end = () => {
      fired = true;
      stop();
      if (voiceTroubleHook.current === hook) voiceTroubleHook.current = null;
    };
    const fire = (why: string) => {
      if (fired) return;
      end();
      onTrouble(why);
    };
    const hook = (why: string) => {
      if (sounding()) fire(why);
    };
    const stop = watchClock(ctx, sounding, (verdict) => fire(stallReason(verdict, ctx.state)));
    voiceTroubleHook.current = hook;
    return end;
  }

  /** Her line played after starting it again on a fresh context: for talk.log. */
  function voiceRecovered(why: string) {
    console.warn(`[talk] her voice: ${why}; started again on a fresh output, and it played`);
    postNative({ type: "voiceProblem", reason: why, outcome: "recovered" });
  }

  /** Her voice still didn't play after starting it again: she says so on stage, and the app logs why. */
  function voiceFailed(why: string) {
    console.warn(`[talk] her voice: ${why}; it still didn't play`);
    postNative({ type: "voiceProblem", reason: why, outcome: "failed" });
    voiceOutput.markStale("stalled");
    if (voiceNoteTimer.current) clearTimeout(voiceNoteTimer.current);
    voiceNoteTimer.current = null;
    const native = nativePlatform() === "macos";
    const text = failureLine({ native, running: voiceOutput.current?.state === "running" });
    setVoiceNote({ text, at: stageReplyId.current });
    // A browser that wants a tap: the next one starts her sound afresh, and the note goes.
    if (!native) onNextGesture(() => setVoiceNote((note) => (note?.text === text ? null : note)));
    // Nothing is sounding now: the stage rests rather than stay on "speaking".
    if (presenceMode.current === "speaking") showPresence({ state: "idle", emotion: clock.current.emotion, line: idleLine(), amp: 0 });
  }

  /**
   * Play a whole clip from `offset` seconds. Rejects with VoiceTrouble when her sound goes wrong
   * mid-clip (the audio clock stands still): `playWhole` starts it again once.
   */
  function playBuffer(
    ctx: AudioContext,
    buffer: AudioBuffer,
    sentences: PacedSentence[],
    opts: { holdAfter?: boolean; offset?: number } = {},
  ) {
    return new Promise<void>((resolve, reject) => {
      stopCurrentSpeech();
      const offset = opts.offset ?? 0;
      const source = ctx.createBufferSource();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      const levels = new Uint8Array(analyser.fftSize);
      source.buffer = buffer;
      source.connect(analyser);
      analyser.connect(ctx.destination);
      sourceRef.current = source;
      const started = performance.now();
      const startedAt = ctx.currentTime;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const stopWatch = watchVoice(ctx, () => sourceRef.current === source, (why) => {
        const heard = offset + Math.max(0, ctx.currentTime - startedAt);
        source.onended = null;
        stopCurrentSpeech();
        reject(new VoiceTrouble(why, heard));
      });
      const tick = () => {
        if (sourceRef.current !== source) return;
        analyser.getByteTimeDomainData(levels);
        let sum = 0;
        for (const level of levels) {
          const centered = (level - 128) / 128;
          sum += centered * centered;
        }
        const amp = Math.min(1, Math.sqrt(sum / levels.length) * 4);
        const elapsed = offset + (performance.now() - started) / 1000;
        showPresence({
          state: "speaking",
          emotion: emotionAt(sentences, elapsed, buffer.duration),
          line: "Speaking…",
          amp: reduced ? 0 : amp,
        });
        frameRef.current = requestAnimationFrame(tick);
      };
      source.onended = () => {
        stopWatch();
        // Stopped on purpose (stopCurrentSpeech already cleared the ref): leave newer state alone.
        if (sourceRef.current !== source) {
          resolve();
          return;
        }
        sourceRef.current = null;
        stopSpeechFrame();
        // Between live clips, stay in the speaking pose instead of flashing idle.
        if (opts.holdAfter) {
          resolve();
          return;
        }
        showPresence({
          state: "idle",
          emotion: sentences.at(-1)?.emotion || clock.current.emotion,
          line: idleLine(),
          amp: 0,
        });
        resolve();
      };
      try {
        source.start(0, offset);
        tick();
      } catch (error) {
        stopWatch();
        reject(error);
      }
    });
  }

  /**
   * Play a whole clip (a replay, a reminder) on her voice's context; if her sound goes wrong, once
   * more on a fresh context from where it was; if that fails too, she says so on stage.
   */
  async function playWhole(buffer: AudioBuffer, sentences: PacedSentence[], token: number): Promise<void> {
    const release = voiceOutput.hold();
    try {
      try {
        await playBuffer(await unlockAudio(), buffer, sentences);
        return;
      } catch (error) {
        if (!(error instanceof VoiceTrouble)) throw error;
        if (token !== speechToken.current) return;
        voiceOutput.markStale("stalled");
        const ctx = await unlockAudio();
        if (token !== speechToken.current) return;
        try {
          await playBuffer(ctx, buffer, sentences, { offset: replayOffset(error.heard, buffer.duration) });
          voiceRecovered(error.why);
        } catch (again) {
          if (!(again instanceof VoiceTrouble)) throw again;
          if (token === speechToken.current) voiceFailed(`${error.why}; again: ${again.why}`);
        }
      }
    } finally {
      release();
    }
  }

  /** Stop whatever is speaking and drop queued replies. */
  /** `reason`: "reply" when the owner is answering, "replay" to hear it again, "moved" when her voice went to another device; otherwise a cut-off. */
  function stopAllSpeech(reason?: "reply" | "replay" | "moved") {
    speechToken.current += 1;
    nudgeSpeech.current.clear();
    if (liveIds.current.size) {
      // Free the voice server: a reply nobody will hear stops rendering. Best effort.
      const ids = [...liveIds.current].slice(-50);
      liveIds.current.clear();
      void fetch("/api/speech/stop", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(reason ? { ids, reason } : { ids }),
        keepalive: true,
      }).catch(() => undefined);
    }
    playerRef.current?.stop();
    playerRef.current = null;
    touchMedia.current?.stop();
    playingIdRef.current = null;
    heardClips.current.clear();
    setDucked(false);
    setCaption("");
    setReplayingId(null);
    speechQueue.current = Promise.resolve();
    stopCurrentSpeech();
    setSpeaking(false);
    setSpeakingAgentId(null);
    // Cut off mid-reply (the owner cut in): she stops speaking on stage too, not frozen on "Speaking…".
    if (presenceMode.current === "speaking") {
      showPresence({ state: "idle", emotion: clock.current.emotion, line: idleLine(), amp: 0 });
    }
  }

  /**
   * Play a reply's live clips in order, fetching the next while the current
   * one plays. Returns false if the hub has no live clips for this id.
   * `from` and `retryOf`: started again at that clip on a fresh context after
   * her sound went wrong (why), once; a second time she says so on stage.
   */
  async function playLive(id: string, agentId: string | null, token: number, from = 0, retryOf: string | null = null): Promise<boolean> {
    if (token === speechToken.current) liveIds.current.add(id);
    const ctx = await unlockAudio();
    if (token !== speechToken.current) return true;
    const player = new StreamPlayer(ctx);
    playerRef.current = player;
    const release = voiceOutput.hold();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let played = false; // audio was scheduled
    let lit = false; // the speaker's token and state are showing
    let mood = "default";
    let frame = 0;
    /** When each clip was scheduled to start on the audio clock, to start again from the one sounding. */
    const starts: { index: number; at: number; text: string }[] = [];
    /** Her sound went wrong mid-reply (watchVoice): why. */
    const trouble: { why: string | null } = { why: null };
    const stopWatch = watchVoice(ctx, () => player.sounding, (why) => {
      trouble.why = why;
      player.stop();
    });
    // Lip sync and mood from what is actually sounding, every frame.
    const tick = () => {
      if (token !== speechToken.current) return;
      // Not before her first clip lights: until then the stage may still be someone else's.
      if (player.sounding && lit) {
        const level = reduced ? 0 : player.level();
        const mouth = reduced ? undefined : player.mouth();
        showPresence({ state: "speaking", emotion: mood, line: "Speaking…", amp: level, mouth });
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    // Her voice is over only when the hub says so and every clip has played (replyEnd.ts): a slow
    // Japanese render between clips is a wait, never the end.
    const ending = createReplyEnd(performance.now());
    let turnWasOpen = streamingRef.current;
    try {
      for (let index = from; ; ) {
        // While a clip is asked for and her words are all written, a watch: nothing for GIVE_UP_MS, stop waiting.
        const giveUp = new AbortController();
        const watch = window.setInterval(() => {
          const open = streamingRef.current;
          // Her last words just came: count from then.
          if (turnWasOpen && !open) ending.progress(performance.now());
          turnWasOpen = open;
          if (player.awaitingClip && ending.overdue(performance.now(), open)) giveUp.abort();
        }, 500);
        let outcome: ClipOutcome;
        try {
          const clip = index;
          outcome = await player.playClip(`/api/speech/${id}/${index}?wait=${CLIP_WAIT_MS}`, (at, meta) => {
            starts.push({ index: clip, at, text: meta.text });
            // Switch the dialogue line and mood exactly when this clip starts sounding.
            const wait = Math.max(0, (at - ctx.currentTime) * 1000);
            window.setTimeout(() => {
              if (token !== speechToken.current || trouble.why) return;
              mood = meta.emotion;
              setCaption(meta.text);
              playingIdRef.current = id;
              heardClips.current.set(id, [...(heardClips.current.get(id) ?? []), meta.text]);
              if (!lit) {
                lit = true;
                setSpeaking(true);
                if (agentId && isCastAgentId(agentId)) setSpeakingAgentId(agentId);
              }
            }, wait);
            played = true;
          }, giveUp.signal);
        } finally {
          window.clearInterval(watch);
        }
        if (trouble.why) break;
        if (token !== speechToken.current) return true;
        const step = ending.step(outcome, performance.now(), streamingRef.current);
        if (step === "stop") return true;
        // The hub never had live clips for it: nothing played, the caller speaks the whole message.
        if (step === "fallback") return false;
        if (step === "end") {
          const mismatch = ending.reason === "end" ? clipCountMismatch(index, player.clipCount) : null;
          if (mismatch) console.warn(`[talk] her voice: ${mismatch}`);
          break;
        }
        // "next" after a clip played or couldn't be voiced (skipped); "retry" asks for the same one again.
        if (step === "next") index += 1;
        else await new Promise((resolve) => window.setTimeout(resolve, RETRY_MS));
      }
      if (!trouble.why) {
        if (ending.reason !== "end") console.warn(`[talk] her voice: ${ending.reason}; listening again`);
        await player.finished();
      }
    } finally {
      cancelAnimationFrame(frame);
      stopWatch();
      release();
    }
    if (trouble.why && token === speechToken.current) {
      // Her sound went wrong mid-reply: once more on a fresh context, from the clip that was sounding.
      const resumeAt = clipToReplay(starts, ctx.currentTime, from);
      voiceOutput.markStale("stalled");
      const heard = starts.filter((start) => start.index < resumeAt).map((start) => start.text);
      if (heard.length) heardClips.current.set(id, heard);
      else heardClips.current.delete(id);
      if (!retryOf) {
        console.warn(`[talk] her voice: ${trouble.why}; starting it again from clip ${resumeAt}`);
        return (await playLive(id, agentId, token, resumeAt, trouble.why)) || true;
      }
      voiceFailed(`${retryOf}; again: ${trouble.why}`);
      setCaption("");
      setSpeaking(false);
      setSpeakingAgentId(null);
      showPresence({ state: "idle", emotion: clock.current.emotion, line: idleLine(), amp: 0 });
      return true;
    }
    if (retryOf && played && token === speechToken.current) voiceRecovered(retryOf);
    if (playingIdRef.current === id) playingIdRef.current = null;
    if (token === speechToken.current && played) {
      setCaption("");
      showPresence({ state: "idle", emotion: clock.current.emotion, line: idleLine(), amp: 0 });
      setSpeaking(false);
      setSpeakingAgentId(null);
      setLogsTick((tick) => tick + 1);
    }
    return played;
  }

  /** Put the stage back to rest after speech ends or fails. */
  function resetSpeech() {
    setCaption("");
    setSpeaking(false);
    setSpeakingAgentId(null);
    setReplayingId(null);
    showPresence({ state: "idle", emotion: clock.current.emotion, line: idleLine(), amp: 0 });
  }

  /** Queue a reply's live speech behind anything already speaking. */
  function queueLive(id: string, agentId: string | null, always = false) {
    // Voice may have been turned off after a typed message was sent; spoken ones always get spoken replies.
    if (!always && !voiceOnRef.current) return;
    // The owner moved to the iPhone mid-reply: the words keep coming here, her voice plays there.
    if (!voiceHereRef.current) return;
    const token = speechToken.current;
    liveIds.current.add(id);
    turnVoiceRef.current = true;
    pendingSpeech.current += 1;
    setSpeechPending(true);
    const settled = () => {
      pendingSpeech.current -= 1;
      if (pendingSpeech.current <= 0) {
        pendingSpeech.current = 0;
        setSpeechPending(false);
      }
    };
    speechQueue.current = speechQueue.current
      .then(() => playLive(id, agentId, token))
      .then(
        () => undefined,
        (error) => {
          if (token === speechToken.current) resetSpeech();
          const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
          setStatusText(
            name === "NotAllowedError"
              ? "The browser blocked sound. Click anywhere, then send again."
              : error instanceof Error
                ? error.message
                : String(error),
            true,
          );
        },
      )
      .finally(settled);
  }

  function toggleVoice() {
    const next = !voiceOn;
    voiceTouched.current = true;
    setVoice(next);
    try {
      localStorage.setItem("nef.voice", next ? "on" : "off");
      // This device's choice, kept until the house choice changes after it.
      const override: VoiceOverride = { on: next, house: houseSpeakRef.current };
      localStorage.setItem("nef.voiceOverride", JSON.stringify(override));
    } catch {
      // Remembering is a convenience only.
    }
    if (!next) stopAllSpeech();
  }

  async function sayThat(target?: string) {
    const threadId = activeId;
    const messageId = target ?? lastAssistantId.current;
    const prior = messages.find((message) => message.id === messageId);
    const sentences = prior?.sentences?.length ? [...prior.sentences] : [...lastSentences.current];
    if (!threadId || !messageId || streaming || speaking) return;
    stopSample();
    // Replies spoken live keep their clips; replay those instead of rendering again.
    stopAllSpeech("replay");
    const token = speechToken.current;
    setStatusText("");
    setSpeaking(true);
    setReplayingId(messageId);
    if (prior?.agent_id && isCastAgentId(prior.agent_id)) setSpeakingAgentId(prior.agent_id);
    if (!setStageMood(prior && { ...(prior as StageMoodInput), created_at: null })) clearStageMood(prior?.agent_id); // stage mood: a replay reacts afresh
    try {
      if (await playLive(messageId, prior?.agent_id ?? null, token)) {
        setStatusText("");
        setReplayingId(null);
        return;
      }
    } catch {
      // Fall back to the whole-reply path below.
    }
    if (token !== speechToken.current) return;
    try {
      const ctx = await unlockAudio();
      const res = await fetch(`/api/threads/${threadId}/speak`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messageId, voiceLocale }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Speech failed (${res.status})`);
      }
      const spokenAgent = res.headers.get("X-Nef-Agent-Id");
      if (spokenAgent && isCastAgentId(spokenAgent)) {
        setSpeakingAgentId(spokenAgent);
      }
      const bytes = await res.arrayBuffer();
      const buffer = await ctx.decodeAudioData(bytes.slice(0));
      // The owner moved on (sent, switched, or turned voice off) while this loaded.
      if (token !== speechToken.current) return;
      setStatusText("");
      await playWhole(buffer, sentences, token);
      setLogsTick((tick) => tick + 1);
    } catch (error) {
      const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
      if (name === "NotAllowedError") setStatusText("The browser blocked sound. Press Play again.", true);
      else setStatusText(error instanceof Error ? error.message : String(error), true);
      showPresence({ state: "idle", emotion: clock.current.emotion, line: idleLine(), amp: 0 });
      setLogsTick((tick) => tick + 1);
    } finally {
      if (token === speechToken.current) {
        setSpeakingAgentId(null);
        setSpeaking(false);
        setReplayingId(null);
      }
    }
  }

  // ---------- Reminders: the push channel, and saying them out loud like a reply ----------

  /** Something is speaking or about to (a reply, a replay, a turn on its way): a nudge waits. */
  const speechBusy = useRef<() => boolean>(() => false);
  /** Her reply (or a reminder) is under way: words coming, being said, or the owner's being caught. Not listening. */
  const replyBusy = useRef<() => boolean>(() => false);

  /**
   * One speaker at a time: this machine plays her voice only while it's the device the owner
   * used last (the hub's `speaker` event). Talking or typing here takes it back at once.
   */
  const voiceHereRef = useRef(true);
  /** The seq of this page's own last claim: a `speaker` event from before it is stale. */
  const claimSeqRef = useRef(0);
  function claimVoice() {
    voiceHereRef.current = true;
    void fetch("/api/speaker", { method: "POST", headers: clientHeaders() })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { seq?: unknown } | null) => {
        if (typeof body?.seq === "number") claimSeqRef.current = Math.max(claimSeqRef.current, body.seq);
      })
      .catch(() => undefined);
  }
  function onSpeaker(event: SpeakerEvent) {
    if (event.seq < claimSeqRef.current) return;
    voiceHereRef.current = event.here;
    if (event.here) return;
    // Used elsewhere: stop talking here. The words still come in; the stage settles. "moved" keeps a
    // read-back waiting: the owner can say yes on the other device.
    const wasSpeaking = speechBusy.current() || nudgeSpeech.current.size() > 0;
    if (wasSpeaking) {
      stopAllSpeech("moved");
      setNudgeSpeaking(false);
      setStatusText(event.name ? `Her voice moved to ${event.name}` : "Her voice moved to your other device");
    }
  }
  const onSpeakerRef = useRef(onSpeaker);
  onSpeakerRef.current = onSpeaker;
  const nudgeSpeech = useRef(createSpeechLine({ busy: () => speechBusy.current() }));

  /**
   * The AudioContext, running, if the browser lets it play now: already
   * unlocked, or allowed without a tap (autoplay policy). Resuming a context
   * the browser won't allow never settles, so it gets a moment, not forever.
   */
  async function audioIfAllowed(): Promise<AudioContext | null> {
    try {
      // A fresh context (replacing one that can't be trusted) gets its own 400 ms to start, inside this.
      const ctx = await Promise.race([unlockAudio(), new Promise<null>((resolve) => setTimeout(() => resolve(null), 900))]);
      return ctx?.state === "running" ? ctx : null;
    } catch {
      return null;
    }
  }

  /** Her line for a touch on stage, while it's up: shown in the dialogue box, never saved to the chat. */
  const [touchSaid, setTouchSaid] = useState<{ line: string; gloss: string | null } | null>(null);
  const touchSaying = useRef(false);
  /** A touch that came while her last line was still on its way: said right after it (the newest one). */
  const touchWaiting = useRef<{ touch: StageTouch; at: number } | null>(null);
  /**
   * `speaking` is her touch line, not a reply: it doesn't make her "answering". Stays set until the
   * page has rendered `speaking` false again, so a touch queued behind the line isn't mistaken for one
   * arriving mid-reply.
   */
  const touchSpeaking = useRef(false);
  useEffect(() => {
    if (!speaking) touchSpeaking.current = false;
  }, [speaking]);
  /** A touch line playing through an audio element (the fallback), if one is. */
  const touchMedia = useRef<TouchMediaHandle | null>(null);
  const onStageTouchRef = useRef<(touch: StageTouch, at?: number) => Promise<void>>(async () => undefined);

  /**
   * She was touched on stage (stageTouch.ts) and wants to say something: her
   * line from the hub's table, in her voice when Voice is on. Every touch line
   * is said, on this Mac (it was touched here, wherever her replies go), unless
   * she's answering: a reply in progress wins, and the touch gets only her face.
   * In conversation mode the mic goes on listening while her voice is fetched;
   * only once it's ready does the mic wait while she says it (not if the owner
   * has started talking), then it listens again. Anything that starts speaking stops it.
   */
  async function onStageTouch(touch: StageTouch, at = performance.now()) {
    const ms = () => performance.now() - at;
    if (touch.agentId !== stageAgentRef.current) return reportTouchResult({ outcome: "skipped", reason: "not the one on stage", ms: ms() });
    if (touchSaying.current) {
      // Her last line is still coming or playing: this one follows it.
      if (touchWaiting.current) reportTouchResult({ outcome: "skipped", reason: "a newer touch came", ms: performance.now() - touchWaiting.current.at });
      touchWaiting.current = { touch, at };
      return;
    }
    if (replyBusy.current() || nudgeSpeech.current.size() > 0) return reportTouchResult({ outcome: "skipped", reason: "she's answering", ms: ms() });
    touchSaying.current = true;
    const token = speechToken.current;
    let held = false;
    let shown = false;
    let voice: TouchClipAudio | null = null;
    try {
      const said = await fetchTouchLine(touch, voiceLocale);
      if (!said) return reportTouchResult({ outcome: "failed", reason: "no line from the hub", ms: ms() });
      if (token !== speechToken.current || replyBusy.current()) {
        return reportTouchResult({ clip: said.clip, outcome: "skipped", reason: "she's answering", ms: ms() });
      }
      const show = () => {
        shown = true;
        setTouchSaid({ line: said.line, gloss: said.gloss });
        setCaption(said.line);
      };
      let spoke = false;
      if (!said.clip) {
        show();
        reportTouchResult({ outcome: "failed", reason: "no voice for the line", ms: ms() });
      } else if (!voiceOnRef.current) {
        show();
        reportTouchResult({ clip: said.clip, outcome: "skipped", reason: "voice is off", ms: ms() });
      } else {
        // Her voice first; conversation mode's mic goes on listening meanwhile.
        voice = await fetchTouchClip(said.clip);
        if (token !== speechToken.current || replyBusy.current()) {
          return reportTouchResult({ clip: said.clip, outcome: "skipped", reason: "she's answering", ms: ms() });
        }
        if (!voice) {
          show();
          reportTouchResult({ clip: said.clip, outcome: "failed", reason: "the clip didn't come", ms: ms() });
        } else if (!talk.holdForLine()) {
          // They've started talking: their words go on being heard, and the line isn't said.
          return reportTouchResult({ clip: said.clip, outcome: "skipped", reason: "you were talking", ms: ms() });
        } else {
          held = true;
          show();
          touchSpeaking.current = true;
          setSpeaking(true);
          if (isCastAgentId(touch.agentId)) setSpeakingAgentId(touch.agentId);
          const ctx = await audioIfAllowed();
          /** Her sound went wrong mid-line (watchVoice): why. The audio element then tries the line once. */
          const trouble: { why: string | null } = { why: null };
          if (ctx && token === speechToken.current) {
            const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
            const release = voiceOutput.hold();
            let linePlayer: StreamPlayer | null = null;
            const stopWatch = watchVoice(ctx, () => linePlayer?.sounding === true, (why) => {
              trouble.why = why;
              linePlayer?.stop();
            });
            try {
              const played = await playTouchClip(
                ctx,
                voice.url,
                (frame) => {
                  if (token !== speechToken.current) return;
                  if (frame.amp > 0 || frame.mouth) showPresence({ state: "speaking", emotion: "default", line: "Speaking…", amp: frame.amp, mouth: frame.mouth });
                },
                (player) => {
                  linePlayer = player;
                  playerRef.current = player;
                },
                reduced,
              );
              spoke = played && !trouble.why;
            } finally {
              stopWatch();
              release();
            }
            if (trouble.why) voiceOutput.markStale("stalled");
          }
          // Web Audio wouldn't start (no tap yet, or the page's sound is stuck): a plain audio element still can.
          let via = "web audio";
          if (!spoke && token === speechToken.current) {
            via = trouble.why
              ? `audio element, after ${trouble.why}`
              : ctx
                ? "audio element, after web audio didn't start"
                : `audio element, web audio ${voiceOutput.current?.state ?? "not started"}`;
            spoke = await playTouchMedia(voice.url, (handle) => {
              touchMedia.current = handle;
            });
            touchMedia.current = null;
            if (trouble.why && token === speechToken.current) {
              if (spoke) voiceRecovered(`${trouble.why} (her touch line, played by the audio element)`);
              else voiceFailed(`${trouble.why} (her touch line; the audio element didn't play it either)`);
            }
          }
          if (spoke) reportTouchResult({ clip: said.clip, outcome: "played", reason: via === "web audio" ? undefined : via, ms: ms() });
          else if (token !== speechToken.current) reportTouchResult({ clip: said.clip, outcome: "skipped", reason: "she's answering", ms: ms() });
          else reportTouchResult({ clip: said.clip, outcome: "failed", reason: `didn't play (${via})`, ms: ms() });
        }
      }
      // No voice (off, or it never came): the line stays up long enough to read.
      if (shown && !spoke && token === speechToken.current) await new Promise((resolve) => setTimeout(resolve, readingMs(said.line)));
    } finally {
      voice?.release();
      touchSaying.current = false;
      if (held) talk.lineDone();
      if (token === speechToken.current) {
        if (shown) {
          setCaption("");
          setTouchSaid(null);
        }
        if (held) {
          setSpeaking(false);
          setSpeakingAgentId(null);
          if (presenceMode.current === "speaking") showPresence({ state: "idle", emotion: clock.current.emotion, line: idleLine(), amp: 0 });
        }
      } else {
        setTouchSaid(null);
      }
      const next = touchWaiting.current;
      touchWaiting.current = null;
      if (next) {
        // A touch from a while ago is stale: her face answered it at the time. The next one starts
        // after this render, from the page as it is then.
        if (performance.now() - next.at < TOUCH_WAIT_MAX_MS) setTimeout(() => void onStageTouchRef.current(next.touch, next.at), 0);
        else reportTouchResult({ outcome: "skipped", reason: "waited too long", ms: performance.now() - next.at });
      }
    }
  }
  onStageTouchRef.current = onStageTouch;

  useEffect(() => {
    // The touch check (tools/checks/touch-voice.mjs, `?touchtest`): touches through the page's own
    // touch path, as fast as asked, to work the queue. Only on a page opened for it.
    if (!new URLSearchParams(location.search).has("touchtest")) return;
    const w = window as Window & { nefTouchTest?: (count: number, gapMs?: number) => Promise<void> };
    w.nefTouchTest = async (count, gapMs = 400) => {
      const kinds = ["face", "arm", "chest", "belly", "drag", "pat"] as const;
      for (let i = 0; i < count; i += 1) {
        const agentId = stageAgentRef.current;
        if (agentId) void onStageTouchRef.current({ agentId, kind: kinds[i % kinds.length]!, level: 1 + (i % 2) });
        await new Promise((resolve) => setTimeout(resolve, gapMs));
      }
    };
    return () => {
      delete w.nefTouchTest;
    };
  }, []);

  /** Run `go` on the owner's next click, tap or key press, with sound unlocked inside it. */
  const waitingForGesture = useRef<(() => void)[]>([]);
  function onNextGesture(go: () => void) {
    waitingForGesture.current.push(go);
    if (waitingForGesture.current.length > 1) return;
    const fire = (event: Event) => {
      window.removeEventListener("pointerdown", fire, true);
      window.removeEventListener("keydown", fire, true);
      // Done or Snooze: that line is handled, it isn't played now.
      const acted = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-reminder-line]")?.dataset.reminderLine : undefined;
      if (acted) actedLines.current.add(acted);
      // Inside the gesture, so the browser allows sound from here on.
      void unlockAudio().catch(() => undefined);
      const queued = waitingForGesture.current.splice(0);
      for (const run of queued) run();
    };
    window.addEventListener("pointerdown", fire, true);
    window.addEventListener("keydown", fire, true);
  }

  /**
   * Say a reminder in her voice, like a reply: her mouth moves with it and its
   * line is on the stage. It waits its turn (never over her own speech, never
   * into an open mic). If the browser won't play sound yet, the line is shown
   * and it plays on the first click or key press.
   */
  function speakReminder(event: ReminderEvent) {
    // Start rendering now, so it's ready when its turn comes. Best effort.
    void api(`/api/messages/${event.messageId}/prepare-speech`, { method: "POST", body: "{}" }).catch(() => undefined);
    const say = () => {
      if (!voiceOnRef.current) return;
      setNudgeSpeaking(true);
      void nudgeSpeech.current
        .add(async () => {
          // The window went out of sight while it waited: the Mac app says it instead.
          // Or the owner picked up the iPhone meanwhile: it isn't said here at all.
          if (hostSaysReminder(event) || !voiceHereRef.current) return;
          const ctx = await audioIfAllowed();
          if (!ctx || !voiceOnRef.current || hostSaysReminder(event)) return;
          const token = speechToken.current;
          const res = await fetch(`/api/threads/${event.threadId}/speak`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ messageId: event.messageId }),
          });
          if (!res.ok) throw new Error(`Couldn't say the reminder (${res.status})`);
          const buffer = await ctx.decodeAudioData((await res.arrayBuffer()).slice(0));
          if (token !== speechToken.current || !voiceOnRef.current) return;
          setSpeaking(true);
          setSayingReminderId(event.messageId);
          if (isCastAgentId(event.agentId)) setSpeakingAgentId(event.agentId);
          setCaption(event.line);
          try {
            await playWhole(buffer, [{ index: 0, emotion: "default", text: event.line, charStart: 0 } as PacedSentence], token);
          } finally {
            if (token === speechToken.current) {
              setCaption("");
              setSpeaking(false);
              setSpeakingAgentId(null);
              setLogsTick((tick) => tick + 1);
            }
            setSayingReminderId((current) => (current === event.messageId ? null : current));
          }
        })
        .catch(() => {
          // Her line is on the stage and in the chat; the voice was a bonus.
        })
        .finally(() => {
          if (nudgeSpeech.current.size() === 0) setNudgeSpeaking(false);
        });
    };
    const heardAt = Date.now();
    // Blocked: on the first tap, only if it's still up (not handled) and went off in the last few minutes.
    const later = () => {
      if (actedLines.current.has(event.messageId)) return;
      if (stillWorthSaying(event, firedChipsRef.current, heardAt, Date.now())) say();
    };
    void audioIfAllowed().then((ctx) => (ctx ? say() : onNextGesture(later)));
  }

  function onReminder(event: ReminderEvent) {
    const key = nudgeKey(event);
    if (nudgesSeen.current.has(key)) return;
    nudgesSeen.current.add(key);
    // A new going-off (after a snooze) needs seeing again; seen is posted once it has been on screen.
    seenTracker.current.reset(event.id);
    setFiredChips((current) => addFiredChip(current, event));
    setNudgeSaid(nudgeAnnouncement(event, nameFor));
    setRemindersTick((tick) => tick + 1);
    const idle = pageIdle({ draft, micPhase: talk.phase, speechBusy: speechBusy.current() || nudgeSpeech.current.size() > 0, turnBusy: turnBusy() });
    const plan = nudgePlan(event, { openThreadId: activeIdRef.current, turnBusy: turnBusy(), voiceOn: voiceOnRef.current, idle });
    // Her line is in its chat now, as her latest reply; a new "Reminders" chat may have been made for it.
    if (plan.chat === "open") void reloadThreads(event.threadId).catch(() => undefined);
    else if (plan.chat === "switch") {
      // Nothing going on to cut into: open its chat, the way picking it from the list does.
      stopSample();
      stopAllSpeech();
      setVisiting(null);
      localStorage.setItem("nef.activeThread", event.threadId);
      setActiveId(event.threadId);
      void reloadThreads(event.threadId).catch(() => undefined);
    } else {
      if (plan.chat === "stay") {
        // Said or shown where the owner is; its own chat waits, marked.
        setVisiting(event);
        setMarkedChats((current) => new Set(current).add(event.threadId));
      }
      void refreshChats().catch(() => undefined);
    }
    // With the window out of sight the Mac app says it (and it can't be heard from here).
    // The iPhone was used last (or is the one that rings it): it says it, this page only shows it.
    if (plan.speak && event.speakHere && !pageStaysQuiet(event, document.visibilityState === "hidden")) {
      // Sent again on connect: only the recent ones (up to 3) are said and rendered; the rest are shown.
      if (event.replay) replayGate.add(event);
      else speakReminder(event);
    }
  }
  const [replayGate] = useState(() => createReplayGate<ReminderEvent>((event) => speakReminderRef.current(event)));
  const speakReminderRef = useRef(speakReminder);
  speakReminderRef.current = speakReminder;
  useEffect(() => () => replayGate.stop(), [replayGate]);
  const onReminderRef = useRef(onReminder);
  onReminderRef.current = onReminder;

  // One stream for the page's lifetime; it reconnects with backoff on its own.
  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    const channel = createEventChannel({
      url: "/api/events",
      open: (url) => new EventSource(url) as unknown as EventSourceLike,
      onReminder: (event) => onReminderRef.current(event),
      onNotes: (data) => {
        setNotesTick((tick) => tick + 1);
        const change = parseNotesEvent(data);
        if (change) setNotesChange((last) => ({ ...change, seq: (last?.seq ?? 0) + 1 }));
      },
      onConnectors: () => setConnectorsTick((tick) => tick + 1),
      // A short name set in the Mac app or by asking her: the cast strip and editor follow.
      onNames: () => setCastTick((tick) => tick + 1),
      onSpeaker: (event) => onSpeakerRef.current(event),
      onVoiceStatus: (data) => {
        const state = parseVoiceStatusEvent(data);
        if (!state) return;
        if (voiceNoteTimer.current) clearTimeout(voiceNoteTimer.current);
        voiceNoteTimer.current = null;
        const line = voiceStatusLine(state, voiceDownSeen.current);
        voiceDownSeen.current = state === "down";
        setVoiceNote(line ? { text: line, at: stageReplyId.current } : null);
        if (line && state === "up") voiceNoteTimer.current = setTimeout(() => setVoiceNote(null), VOICE_BACK_MS);
      },
      onCameraMode: (data) => {
        const on = parseCameraModeEvent(data);
        if (on === null) return;
        setCameraOn(on);
        setCameraBusy(false);
      },
      onSettings: (data) => {
        const event = parseSettingsEvent(data);
        if (event?.lookCamera) setCameraSwitch(event.lookCamera);
        if (event?.speakReplies && event.changed.includes("speakReplies")) {
          applyHouseSpeakRef.current(event.speakReplies.value, false);
          houseSpeakRef.current = houseSpeak(event.speakReplies);
        }
      },
    });
    const back = () => {
      if (document.visibilityState === "visible") channel.retryNow();
    };
    window.addEventListener("online", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      channel.stop();
      window.removeEventListener("online", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, []);

  // Its chat opened: the line is there now, and the mark has done its job. A turn starting moves past it too.
  useEffect(() => {
    setVisiting(null);
    if (activeId) setMarkedChats((current) => (current.has(activeId) ? new Set([...current].filter((id) => id !== activeId)) : current));
  }, [activeId]);
  useEffect(() => {
    if (streaming) setVisiting(null);
  }, [streaming]);

  // Seen once its line has been on screen for a few seconds with the tab in view.
  const firedIds = firedChips.map((chip) => chip.reminderId).join(",");
  useEffect(() => {
    if (!firedIds) return;
    const step = 500;
    const timer = window.setInterval(() => {
      seenTracker.current.tick(firedIds.split(",").map(Number), document.visibilityState === "visible", step);
    }, step);
    return () => window.clearInterval(timer);
  }, [firedIds]);

  /** Done or Snooze 10 min under a line a reminder went off as. */
  async function settleReminder(chip: ReminderChip, action: "done" | "snooze") {
    if (chip.busy) return;
    seenTracker.current.acted(chip.reminderId);
    setFiredChips((current) => patchFired(current, chip.reminderId, { busy: true, error: undefined }));
    try {
      const body = await api(`/api/reminders/${chip.reminderId}/${action}`, {
        method: "POST",
        body: JSON.stringify(action === "snooze" ? { minutes: 10 } : {}),
      });
      setFiredChips((current) => withoutFired(current, chip.reminderId));
      setVisiting((current) => (current?.id === chip.reminderId ? null : current));
      promptRef.current?.focus();
      const saved = readLists({ pending: [body?.reminder] }).pending[0];
      setStatusText(action === "done" ? "Marked done." : `Snoozed. It goes off again ${saved?.dueLocal || "in 10 minutes"}.`);
      setRemindersTick((tick) => tick + 1);
    } catch (error) {
      const failure = new ReminderError(
        (error as { status?: number }).status ?? 0,
        (error as { reason?: string }).reason ?? null,
        error instanceof Error ? error.message : "",
      );
      // Gone or deleted elsewhere: nothing left to do here.
      if (failure.status === 404 || failure.reason === "cancelled") {
        setFiredChips((current) => withoutFired(current, chip.reminderId));
        setVisiting((current) => (current?.id === chip.reminderId ? null : current));
        setStatusText(reminderErrorText(failure));
        return;
      }
      setFiredChips((current) => patchFired(current, chip.reminderId, { busy: false, error: reminderErrorText(failure) }));
    }
  }

  function openReminders() {
    setRailTab("reminders");
    setRemindersTick((tick) => tick + 1);
    setRailOpen(true);
  }

  // The drawer takes focus when it opens and gives it back to the menu button when it closes.
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLElement>(null);
  const menuWasOpen = useRef(false);
  useEffect(() => {
    if (railOpen) {
      menuRef.current?.querySelector<HTMLElement>("button:not([disabled])")?.focus();
      // Escape anywhere but the Chats panel (its own Escape closes it) or a menu over the stage.
      const onKey = (event: globalThis.KeyboardEvent) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        const at = document.activeElement;
        // A field in the Library keeps its Escape; the message box doesn't hold it.
        if (at?.closest("#script, #cast-menu, #voice-menu, .settings-sheet, #menu input, #menu textarea, #menu select")) return;
        setRailOpen(false);
      };
      window.addEventListener("keydown", onKey);
      menuWasOpen.current = true;
      return () => window.removeEventListener("keydown", onKey);
    }
    if (menuWasOpen.current) {
      menuWasOpen.current = false;
      menuButtonRef.current?.focus();
    }
  }, [railOpen]);

  const nativeLevel = useMemo(() => levelThrottle((value) => postNative({ type: "level", value })), []);
  /** What was playing and what of it was heard, for the next message. */
  function interruptNow(): InterruptPayload | null {
    return interruptPayload({ queued: [...liveIds.current], playing: playingIdRef.current, heard: heardClips.current });
  }

  /** The owner cut in (talking over her, a tap, or Space): what was cut off, then stop her and let the answering stream go. */
  function cutOff(): InterruptPayload | null {
    const payload = interruptNow();
    if (streaming) turnSeq.current += 1;
    stopAllSpeech();
    return payload;
  }

  // Whether this browser names headphones among its outputs (for the talk-over default).
  useEffect(() => {
    if (!nativePlatform()) void guessHeadphones();
  }, []);

  const talk = useTalk({
    canTalk: Boolean(activeId) && !streaming,
    busy: streaming || speaking || speechPending || nudgeSpeaking,
    // Only while something covers her (the Library on a phone, a browser's Settings sheet).
    paused: (railOpen && narrow) || settingsOpen,
    typing: typingPause,
    beforeListen() {
      // Pressing talk here: her voice comes back to this machine, and the iPhone goes quiet.
      claimVoice();
      stopSample();
      stopAllSpeech("reply");
      // Inside the tap or key press, so the spoken reply is allowed to play.
      void unlockAudio().catch(() => undefined);
    },
    submit: sendVoice,
    speaking,
    cutOff,
    // In a browser, this browser's switch. In the Mac app's main window the page plays her voice, so only the
    // page can hear the owner cut in: the app's own switch decides (its `talkOver` command, on until told).
    talkOver: {
      enabled: () => talkOverEnabled(Boolean(nativePlatform())),
      duck: (on) => {
        playerRef.current?.duck(on ? DUCK_LEVEL : 1);
        touchMedia.current?.volume(on ? DUCK_LEVEL : 1);
        setDucked(on);
      },
      // Silent while the mic checks whether it's them or her own echo (bargeIn.ts); duck(false) brings her back.
      hold: () => {
        playerRef.current?.duck(0);
        touchMedia.current?.volume(0);
        setDucked(true);
      },
      // The analyser's level is RMS x4 (for lip sync); the detector wants the RMS.
      // A touch line through an audio element (the fallback) can't be measured: her usual level stands in.
      outputLevel: () => (touchMedia.current?.sounding() ? TOUCH_MEDIA_LEVEL : (playerRef.current?.level() ?? 0) / 4),
    },
    levelRef: micRef,
    onLevel: nativeLevel,
  });

  // The Mac app's menu bar, listening pill and hotkeys (no-ops in a browser).
  const nativePhase = presenceFrom({
    micPhase: talk.phase,
    transcribing: talk.transcribing,
    streaming,
    speaking: speaking || speechPending || nudgeSpeaking,
  });
  // The Mac's pill and menu bar show who is on stage: the voice they hear, not a turn still queued.
  const nativeAgent = stageAgentId;
  useEffect(() => {
    postNative({ type: "presence", phase: nativePhase, agent: nativeAgent });
  }, [nativePhase, nativeAgent]);
  useEffect(() => {
    postNative({ type: "stage", agent: stageAgentId });
  }, [stageAgentId]);
  // "Invite everyone" during a reply: the table opens once the reply is done.
  useEffect(() => {
    if (!inviteWaiting || streaming || talk.phase === "sending") return;
    setInviteWaiting(false);
    setStatusText("");
    inviteEveryone();
  }, [inviteWaiting, streaming, talk.phase]);
  // At the table: a seat stops waiting once her voice starts; the round is over once nobody is talking.
  useEffect(() => {
    if (speakingAgentId) setRound((current) => markSpoken(current, speakingAgentId));
  }, [speakingAgentId]);
  useEffect(() => {
    if (!streaming && !speaking && !speechPending) setRound(null);
  }, [streaming, speaking, speechPending]);
  // The chat open here: talking with the window closed goes into it too.
  useEffect(() => {
    if (activeId) postNative({ type: "thread", id: activeId });
  }, [activeId]);
  const nativeCommand = useRef<(command: NativeCommand) => void>(() => undefined);
  nativeCommand.current = (command) => {
    if (command.type === "talk") {
      if (talk.conversation && typingPause) setTypingPause(false);
      else talk.toggleMic();
    } else if (command.type === "stop") {
      talk.stop();
    } else if (command.type === "summon" && isCastAgentId(command.agent)) {
      void selectAgent(command.agent);
    } else if (command.type === "roundtable") {
      // "Invite everyone" from the menu bar or the app menu.
      setRailOpen(false);
      inviteEveryone();
    } else if (command.type === "open") {
      // A native talk opened one of this page's panels; the menu bar opens Memory at what's waiting.
      if (command.view === "memory.waiting") openMemory();
      else openView(command.view);
    } else if (command.type === "cameraError") {
      // The camera button's "keep the camera on" didn't go through: the hub's own reason.
      setCameraBusy(false);
      setStatusText(command.message, true);
    } else if (command.type === "talkOver") {
      // The Mac app's "Talk over her" switch: on load and whenever it changes.
      setHostTalkOver(command.on);
    } else if (command.type === "swipe") {
      swipeDriver(command);
    } else if (command.type === "refresh") {
      // The Mac app changed something with the window closed (a talk, a quick reminder or note): reload.
      void reloadThreads().catch(() => undefined);
      setLogsTick((tick) => tick + 1);
      // A reminder or note added from the menu bar shows up at once, not on the next poll.
      setMemoryTick((tick) => tick + 1);
      setRemindersTick((tick) => tick + 1);
    }
  };
  const topbarRef = useRef<HTMLElement | null>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  useEffect(() => windowDragFor(topbarRef.current), []);

  /** The camera button: on goes through the Mac app (only it may start camera mode); off goes straight to the hub. */
  function toggleCamera() {
    if (cameraBusy) return;
    if (cameraOn) {
      void turnCameraOff();
      return;
    }
    setCameraBusy(true);
    postNative({ type: "cameraMode", on: true });
    // The answer is the hub's `camera_mode` event, or the Mac's `cameraError`; never leave the button stuck.
    window.setTimeout(() => setCameraBusy(false), 6000);
  }
  async function turnCameraOff() {
    setCameraBusy(true);
    try {
      await stopCameraMode(clientHeaders());
      setCameraOn(false);
    } catch (error) {
      setStatusText(error instanceof Error ? error.message : String(error), true);
    } finally {
      setCameraBusy(false);
    }
  }

  // Two-finger swipes in the Mac app (swipe.ts): the drawer leaves left, the side Script right.
  const swipeClose = useRef<(target: SwipeTarget) => void>(() => undefined);
  swipeClose.current = (target) => {
    if (target === "drawer") setRailOpen(false);
    else toggleScript(false);
  };
  const [reducedMotion] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)"));
  const [swipeDriver] = useState(() =>
    createSwipeDriver<HTMLElement>({
      panel: (target) => (target === "drawer" ? menuRef.current : scriptPanelRef.current),
      // No scrim: the Library sits beside her.
      scrim: () => null,
      mark: (target) => {
        if (target) document.documentElement.dataset.swiping = target;
        else delete document.documentElement.dataset.swiping;
      },
      reduced: () => reducedMotion.matches,
      // At once, so the closed CSS is in place before the inline offset is dropped.
      close: (target) => flushSync(() => swipeClose.current(target)),
      later: (run, ms) => window.setTimeout(run, ms),
    }),
  );
  /** Where the pointer is, for what a swipe may close. */
  const swipePointer = useRef({ pointerInScript: false, pointerOverScroller: false });
  /** The pointer's last place, so opening or closing a panel under a resting pointer is seen. */
  const swipeAt = useRef<{ x: number; y: number } | null>(null);
  const swipePointerAt = useRef((target: Element | null) => {
    swipePointer.current = {
      pointerInScript: Boolean(target?.closest("#script")),
      pointerOverScroller: overSidewaysScroller(target, (element) => getComputedStyle(element).overflowX),
    };
  });
  const swipesSent = useRef("");
  const postSwipes = useRef<() => void>(() => undefined);
  postSwipes.current = () => {
    if (!nativePlatform()) return;
    const state = swipeState({ railOpen, scriptOpen, narrow, ...swipePointer.current });
    const key = JSON.stringify(state);
    if (key === swipesSent.current) return;
    swipesSent.current = key;
    postNative({ type: "swipes", ...state });
  };
  useEffect(() => {
    postSwipes.current();
    // The panel that just opened or closed may now be under the pointer: look again once it's laid out and has slid in.
    const recheck = () => {
      const at = swipeAt.current;
      if (!at || !nativePlatform()) return;
      swipePointerAt.current(document.elementFromPoint(at.x, at.y));
      postSwipes.current();
    };
    const frame = requestAnimationFrame(recheck);
    const settled = window.setTimeout(recheck, 400);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(settled);
    };
  }, [railOpen, scriptOpen, narrow]);
  useEffect(() => {
    if (!nativePlatform()) return;
    // Only when the pointer crosses into another element, so it costs nothing while it rests.
    const over = (event: PointerEvent) => {
      swipeAt.current = { x: event.clientX, y: event.clientY };
      swipePointerAt.current(event.target instanceof Element ? event.target : null);
      postSwipes.current();
    };
    // Only the place: cheap, and read again when a panel opens or closes.
    const move = (event: PointerEvent) => {
      swipeAt.current = { x: event.clientX, y: event.clientY };
    };
    document.addEventListener("pointerover", over);
    document.addEventListener("pointermove", move, { passive: true });
    return () => {
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointermove", move);
    };
  }, []);
  useEffect(() => {
    const off = onNativeCommand((command) => nativeCommand.current(command));
    postNative({ type: "ready" });
    return off;
  }, []);
  // Her voice's context after the Mac's sound output changed or the Mac woke (the app's `audioRoute`,
  // AudioOutputWatch.swift / VoiceRoute.swift): made afresh before the next line, and a line playing
  // now starts again on the new output. In the Mac app, one unused for a minute is closed.
  useEffect(() => {
    const onRoute = (event: Event) => {
      const reason = parseAudioRoute((event as CustomEvent).detail);
      if (!reason) return;
      voiceOutput.markStale(reason);
      // A line playing now starts again only when the app found her sound on the wrong output or
      // none; after a plain output change WebKit usually follows, and the clock watch catches it if not.
      if (reason === "elsewhere" || reason === "silent") voiceTroubleHook.current?.(stallReason(reason, null));
    };
    window.addEventListener("nefarith:native", onRoute);
    const retire = window.setInterval(() => voiceOutput.retireIfUnused(), 15_000);
    return () => {
      window.removeEventListener("nefarith:native", onRoute);
      window.clearInterval(retire);
    };
  }, [voiceOutput]);

  /** What screen readers hear about talking: conversation mode on or off, not every turn of it. */
  const [talkSaid, setTalkSaid] = useState("");
  const conversationSeen = useRef(false);
  useEffect(() => {
    if (talk.conversation) {
      conversationSeen.current = true;
      setTalkSaid("Conversation mode on. Listening.");
      return;
    }
    // Ended (the mic, Escape, a quiet stretch): nothing left to pause.
    setTypingPause(false);
    if (conversationSeen.current) setTalkSaid("Conversation mode off.");
  }, [talk.conversation]);

  talkSendingRef.current = talk.phase === "sending";
  replyBusy.current = () =>
    streaming ||
    talkSendingRef.current ||
    talk.transcribing ||
    pendingSpeech.current > 0 ||
    sourceRef.current !== null ||
    // Her own touch line speaking isn't a reply.
    (speaking && !touchSpeaking.current);
  speechBusy.current = () =>
    replyBusy.current() ||
    // Hands-free listening counts too: she waits rather than talk into the open mic.
    talk.phase === "listening" ||
    talk.phase === "opening";
  const busyNow = streaming || talk.phase === "sending";
  /** Seats at the table still waiting their turn this round. */
  const tableWaiting = roundtable ? waitingSeats(round, voiceOn) : [];
  const canSay = !streaming && !speaking;
  const speakerName = stageAgent?.displayName || activeAgent?.displayName || "Nefarith";
  const cast = manifest?.agents ?? [];
  const lines = messages.filter((message) => !message.sample);
  const liveLine = lines.find((message) => message.id === "live");
  const lastLine = lines.at(-1);
  const thinkingAgent = streaming && !liveLine ? activeAgent : null;
  /** Her connector step, for the one whose reply is coming, while it runs (her next words replace it). */
  const workingFor = (id: string | null | undefined) =>
    streaming && replyStatus && replyStatus.agentId === id
      ? // In Japanese when you asked in Japanese.
        (lastUser && isMostlyJapanese(lastUser.content) && replyStatus.labelJa) || replyStatus.label
      : null;
  const micLive = talk.phase === "listening" || talk.phase === "opening";
  /** The camera button by the composer: in the Mac app with the camera switch on, or while it's on (so it can be turned off). */
  const cameraButton = showCameraButton(nativePlatform(), cameraSwitch) || (cameraOn && nativePlatform() === "macos");
  const talkText = talkLine({
    ...talk,
    typing: typingPause,
    thinking: streaming,
    speaking: speaking || speechPending,
    speakerName,
  });
  const statusText = talkText || status;
  const statusIsError = talkText ? talk.phase === "idle" && isTalkError(talk.notice) : statusError;
  const agentFor = (id: string | null | undefined) =>
    manifest && id && isCastAgentId(id) ? agentById(manifest, id) : null;

  /** What the dialogue box shows: the clip being spoken, the reply as it streams, or her last line. */
  /** A reminder from another chat is on this stage: nothing newer is going on. */
  const visitingShown = Boolean(visiting) && !liveLine && !streaming && presence.state === "idle";
  /** Her newest line since the owner last spoke: with two answering, the one on stage may not have the last word yet. */
  const stageReply = lines.findLast(
    (line) =>
      line.role === "user" ||
      (line.role === "assistant" && line.id !== "live" && (!stageAgent || line.agent_id === stageAgent.id)),
  );
  const stageLine = stageReply?.role === "assistant" ? stageReply : undefined;
  useEffect(() => {
    stageReplyId.current = stageReply?.id;
  }, [stageReply?.id]);
  function dialogueText(): string {
    if (caption) return caption;
    // Her voice going quiet or coming back, until anything newer is said (a newer line wins).
    if (voiceNote && voiceNote.at === stageReply?.id && !liveLine && !streaming) return voiceNote.text;
    if (visiting && visitingShown) {
      // Not the companion on stage: her name with it, so it isn't read as theirs.
      return !stageAgent || visiting.agentId === stageAgent.id ? visiting.line : `${displayNameFor(manifest, visiting.agentId)}: ${visiting.line}`;
    }
    const fromStage = stageLine?.content ?? "";
    // The reply streaming in belongs to whoever writes it: not shown under someone else still speaking.
    const live = liveLine && (!stageAgent || !liveLine.agent_id || liveLine.agent_id === stageAgent.id) ? liveLine.content : "";
    // Once her reply has started this turn, it stays up between her sentences (stageSteps.ts).
    const text = replyWords({ live, last: fromStage, idle: presence.state === "idle", replied });
    if (text.length <= 260) return text;
    const cut = text.slice(-260);
    const start = cut.search(/[.!?。！？]\s/);
    return `…${start >= 0 ? cut.slice(start + 1).trimStart() : cut}`;
  }

  const shownLine = dialogueText();
  const sheetCoversStage = scriptOpen && narrow;
  /**
   * The whole reply's English, under the box once she has finished it. Not
   * while a clip plays: a reply's English doesn't line up sentence by sentence.
   */
  const dialogueGloss =
    touchSaid && caption === touchSaid.line
      ? touchSaid.gloss ?? undefined
      : shownLine && !caption && !liveLine && !visitingShown && stageLine
        ? glosses[stageLine.id]
        : undefined;
  const lastUserIndex = lines.findLastIndex((line) => line.role === "user");
  const lastUser = lastUserIndex >= 0 ? lines[lastUserIndex] : undefined;
  /** This turn: the owner's latest line and the replies to it. */
  const turnIds = new Set(lastUserIndex >= 0 ? lines.slice(lastUserIndex).map((line) => line.id) : []);
  const answering = streaming || speaking || speechPending || talk.phase === "sending";
  // A reminder or a touch line she's saying isn't an answer to their last line: no "You …" above it.
  const heard =
    lastUser && !sayingReminderId && !touchSaid && !visitingShown && (lastLine?.role === "user" || answering)
      ? { text: lastUser.content, gloss: glosses[lastUser.id], spoken: lastUser.source === "voice" }
      : null;
  const nameFor = (id: string) => displayNameFor(manifest, id);
  const anchored = new Set(lines.map((line) => line.id));
  const stageNotices = notices.filter(
    (notice) => !notice.afterId || !anchored.has(notice.afterId) || turnIds.has(notice.afterId),
  );
  /** This turn's reminder chips, on the stage while the Script is closed. */
  const stageChips = reminderChips.filter(
    (chip) =>
      (!anchored.has(chip.afterId) || turnIds.has(chip.afterId)) &&
      // Once it has gone off, "Reminder set" above her saying it is old news.
      !(chip.kind === "set" && firedChips.some((fired) => fired.reminderId === chip.reminderId)),
  );
  /** Done and Snooze under her line on the stage: the reminder she is saying, or the one that is her latest line. */
  const stageFired = firedChips.filter(
    (chip) =>
      chip.afterId === sayingReminderId ||
      (visitingShown && chip.afterId === visiting?.messageId) ||
      (!visitingShown && chip.afterId === lastLine?.id && lastLine?.role === "assistant"),
  );
  /** On the stage: with the Script open, only a line that isn't in it (a reminder from another chat). */
  const lineFired = sheetCoversStage ? [] : scriptOpen ? stageFired.filter((chip) => !anchored.has(chip.afterId)) : stageFired;
  /** Put back what a companion's correction replaced, from the chat's "Updated" note. */
  async function undoCorrection(notice: MemoryNotice) {
    if (notice.noteEdit) return undoNoteEdit(notice, notice.noteEdit);
    const id = noticeMemoryId(notice);
    if (id == null) return;
    try {
      await api(`/api/memories/${id}/undo-correction`, { method: "POST", body: "{}" });
      setNotices((current) => undoNotice(current, id));
      setMemoryTick((tick) => tick + 1);
      setStatusText("Changed back.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStatusText(/nothing to undo/i.test(message) ? "That memory was edited since. Change it in Memory." : message, true);
    }
  }

  /** A memory she saved in this chat, taken back from its card: forgotten, and the card says so. */
  async function forgetSaved(notice: MemoryNotice) {
    const id = noticeMemoryId(notice);
    if (id == null) return;
    try {
      await api(`/api/memories/${id}`, { method: "DELETE" });
      setNotices((current) => forgetNotice(current, id));
      setMemoryTick((tick) => tick + 1);
      setStatusText("Forgotten.");
    } catch (error) {
      setStatusText(error instanceof Error ? error.message : String(error), true);
    }
  }

  /** A reminder she set in this chat, taken back from its card: deleted, and the card says cancelled. */
  async function undoReminder(chip: ReminderChip) {
    try {
      await api(`/api/reminders/${chip.reminderId}`, { method: "DELETE" });
      setReminderChips((current) => current.map((one) => (one.key === chip.key ? { ...one, kind: "cancelled" } : one)));
      setRemindersTick((tick) => tick + 1);
      setStatusText("Reminder cancelled.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStatusText(/gone|not found|404/i.test(message) ? "That reminder is already gone." : message, true);
    }
  }

  /** Put a note a companion changed back as it was, unless it has changed again since. */
  async function undoNoteEdit(notice: MemoryNotice, edit: NonNullable<MemoryNotice["noteEdit"]>) {
    try {
      const current = (await api(`/api/notes/${edit.id}`)) as { note?: { text?: string } } | null;
      if (current?.note?.text !== edit.after) {
        setStatusText("That note was changed since. Change it in Notes.", true);
        return;
      }
      await api(`/api/notes/${edit.id}`, { method: "PATCH", body: JSON.stringify({ text: edit.before }) });
      setNotices((list) => undoNoteNotice(list, notice.id));
      setNotesTick((tick) => tick + 1);
      setStatusText("Note changed back.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStatusText(/gone|not found|404/i.test(message) ? "That note was deleted." : message, true);
    }
  }

  const tabs = ["lines", "chats"] as const;
  function onScriptTabKey(event: KeyboardEvent<HTMLButtonElement>) {
    const index = tabs.indexOf(scriptView);
    const next =
      event.key === "ArrowRight" ? tabs[(index + 1) % tabs.length] :
      event.key === "ArrowLeft" ? tabs[(index + tabs.length - 1) % tabs.length] :
      event.key === "Home" ? tabs[0] :
      event.key === "End" ? tabs[tabs.length - 1] :
      null;
    if (!next) return;
    event.preventDefault();
    setScriptView(next);
    requestAnimationFrame(() => document.getElementById(`script-tab-${next}`)?.focus());
  }

  /** Opens what a companion's open_view asked for; native screens go to the Mac app. */
  function openView(view: unknown) {
    const target = viewTarget(view);
    if (!target) return;
    if (target.kind === "native") postNative({ type: "open", view: target.view });
    else if (target.kind === "script") {
      toggleScript(true);
      setScriptView(target.view);
    } else if (target.tab === "reminders") openReminders();
    else if (target.tab === "memory") {
      setRailTab("memory");
      setMemoryTick((tick) => tick + 1);
      setRailOpen(true);
    } else if (target.tab === "settings") {
      openSettings(target.section === "connections");
    } else {
      if (target.tab === "notes") setNotesTick((tick) => tick + 1);
      setRailTab(target.tab);
      setRailOpen(true);
    }
  }

  const railTabs = LIBRARY_TABS;

  /** The gear and the plug: the Mac app's Settings window, or a browser's own Settings sheet. */
  /** The button that opened the Settings sheet: focus goes back to it when the sheet closes. */
  const settingsOpener = useRef<HTMLElement | null>(null);
  const settingsWasOpen = useRef(false);
  useEffect(() => {
    if (settingsOpen) {
      settingsWasOpen.current = true;
      return;
    }
    if (!settingsWasOpen.current) return;
    settingsWasOpen.current = false;
    const back = settingsOpener.current;
    settingsOpener.current = null;
    // After paint: the top bar stops being inert first.
    requestAnimationFrame(() => (back?.isConnected ? back : document.querySelector<HTMLElement>('.round-button[aria-label="Settings"]'))?.focus());
  }, [settingsOpen]);

  function openSettings(connections = false) {
    if (nativePlatform()) {
      postNative({ type: "open", view: connections ? "settings.connectors" : "settings" });
      return;
    }
    setSettingsTick((tick) => tick + 1);
    if (connections) setConnectionsShown((tick) => tick + 1);
    settingsOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSettingsOpen(true);
  }

  function openNotes() {
    setRailTab("notes");
    setNotesTick((tick) => tick + 1);
    setRailOpen(true);
  }

  function openMemory() {
    setMemoryFilter("proposed");
    setRailTab("memory");
    setMemoryTick((tick) => tick + 1);
    setRailOpen(true);
  }

  /**
   * The open drawer tab. Memoised on what it shows, so a streamed token or a page
   * re-render doesn't re-render the panel (Memory, Logs…) behind it.
   */
  const drawerPanel = useMemo(
    () =>
      railTab === "memory" ? (
        <MemoryPanel
          refreshKey={memoryTick}
          nameFor={nameFor}
          filter={memoryFilter}
          onFilter={setMemoryFilter}
          onDecided={(id, verdict) => setNotices((current) => decideNotice(current, id, verdict))}
          onUndone={(id) => setNotices((current) => undoNotice(current, id))}
        />
      ) : railTab === "notes" ? (
        <NotesPanel refreshKey={notesTick} nameFor={nameFor} threadId={activeId} lastChange={notesChange} />
      ) : railTab === "reminders" ? (
        <RemindersPanel
          refreshKey={remindersTick}
          nameFor={nameFor}
          threadId={activeId}
          onChanged={(reminder) => {
            // Handled here: its Done and Snooze go too.
            if (reminder.status !== "fired") setFiredChips((current) => withoutFired(current, reminder.id));
          }}
        />
      ) : (
        <LogsPanel refreshKey={logsTick} open={railOpen} nameFor={nameFor} />
      ),
    // The callbacks use only state setters and refs, so they never go stale.
    // railOpen only matters to the Logs (they stop polling while the drawer is shut).
    [railTab, memoryTick, manifest, memoryFilter, notesTick, activeId, notesChange, remindersTick, logsTick, railTab === "logs" && railOpen],
  );

  const listening = talk.phase === "listening";
  // The dock's height, so a phone's Chats panel ends just above the message box (--dock-h).
  useEffect(() => {
    const dock = dockRef.current;
    const house = dock?.closest<HTMLElement>(".house");
    if (!dock || !house) return;
    const observer = new ResizeObserver(() => house.style.setProperty("--dock-h", `${Math.round(dock.getBoundingClientRect().height)}px`));
    observer.observe(dock);
    return () => observer.disconnect();
  }, []);
  const listenSeconds = useListenSeconds(listening);
  const opening = useOpeningMoment();
  // The Library covers the stage on a phone (it fills the screen there); beside her otherwise.
  const libraryCovers = railOpen && narrow;
  return (
    <div
      className={`house${railOpen ? " menu-open" : ""}${scriptOpen ? " chats-open" : ""}${ducked ? " ducked" : ""}`}
      data-drawer={railOpen || scriptOpen || undefined}
      style={{
        ["--accent" as string]: stageAgent?.accent ?? "#0a5c5c",
        ["--stage-glow" as string]: glowFor(stageAgent?.id, stageAgent?.accent ?? "#0a5c5c"),
      }}
    >
      <header ref={topbarRef} className="topbar" inert={(libraryCovers && nativePlatform() !== "macos") || settingsOpen || undefined}>
        <div className="switcher" role="group" aria-label="Panels">
          <button
            type="button"
            ref={scriptToggleRef}
            className="switcher-item"
            aria-pressed={scriptOpen}
            aria-controls="script"
            onClick={() => toggleScript()}
          >
            <Icon name="chats" size={17} />
            <span className="switcher-label">Chats</span>
          </button>
          <button
            ref={menuButtonRef}
            type="button"
            className="switcher-item"
            aria-pressed={railOpen}
            aria-controls="menu"
            onClick={() => setRailOpen((open) => !open)}
          >
            <Icon name="library" size={17} />
            <span className="switcher-label">Library</span>
          </button>
        </div>
        <div className="topbar-end">
          {roundtable ? (
            <button type="button" className="chip glass-chip leave-table" disabled={busyNow} onClick={() => void leaveTable()}>
              <svg className="leave-glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path
                  d="M9.5 2.5h-6v11h6M7 8h7M11.5 5.5 14 8l-2.5 2.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span className="leave-label">Leave table</span>
            </button>
          ) : null}
          {listening ? <ListeningChip seconds={listenSeconds} /> : opening.showing && !roundtable ? <TimeChip hour={opening.hour} /> : null}
          <HeadphonesSign />
          {stageAgent && !roundtable ? null : (
            <VoiceMenu
              listening={listening}
              busy={busyNow}
              voiceOn={voiceOn}
              onVoice={toggleVoice}
              locale={voiceLocale}
              onLocale={(next) => void setLocale(next)}
            />
          )}
          <button type="button" className="round-button" aria-label="Connections" title="Connections" onClick={() => openSettings(true)}>
            <Icon name="plug" size={19} />
          </button>
          <button type="button" className="round-button" aria-label="Settings" title="Settings" onClick={() => openSettings()}>
            <Icon name="gear" size={19} />
          </button>
        </div>
      </header>

      {stageAgent && !roundtable ? (
        <div className="stage-chips" inert={libraryCovers || settingsOpen || (scriptOpen && narrow) || undefined}>
          <NameChip
            agent={stageAgent}
            cast={cast}
            listening={listening}
            busy={busyNow}
            onPick={(id) => {
              stopAllSpeech();
              void selectAgent(id);
            }}
            onInvite={inviteEveryone}
            voiceOn={voiceOn}
            onVoice={toggleVoice}
            locale={voiceLocale}
            onLocale={(next) => void setLocale(next)}
          />
        </div>
      ) : null}

      <aside
        ref={menuRef}
        className="menu"
        id="menu"
        aria-label="Library"
        aria-hidden={!railOpen}
        inert={!railOpen || settingsOpen || undefined}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            setRailOpen(false);
          }
        }}
      >
        <div className="panel-head">
          <h2 className="panel-title">Library</h2>
          <button type="button" className="panel-close" aria-label="Close Library" title="Close" onClick={() => setRailOpen(false)}>
            <Icon name="close" size={17} />
          </button>
        </div>
        <div
          className="rail-tabs panel-tabs"
          role="tablist"
          aria-label="Library sections"
          style={{ ["--n" as string]: railTabs.length, ["--i" as string]: Math.max(0, railTabs.indexOf(railTab)) }}
        >
          {railTabs.map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              id={`menu-tab-${tab}`}
              aria-controls="menu-panel"
              className={`rail-tab${railTab === tab ? " active" : ""}`}
              aria-selected={railTab === tab}
              onClick={() => {
                setRailTab(tab);
                if (tab === "memory") setMemoryTick((tick) => tick + 1);
                if (tab === "reminders") setRemindersTick((tick) => tick + 1);
                if (tab === "notes") setNotesTick((tick) => tick + 1);
                if (tab === "logs") setLogsTick((tick) => tick + 1);
              }}
            >
              {RAIL_TAB_NAMES[tab]}
            </button>
          ))}
        </div>
        <div className="menu-panel" id="menu-panel" role="tabpanel" aria-labelledby={`menu-tab-${railTab}`}>
          <PanelBoundary
            key={railTab}
            what={RAIL_TAB_NAMES[railTab]}
            onRetry={() => {
              LogsPanel.reload();
            }}
          >
            <Suspense fallback={<PanelLoading />}>{drawerPanel}</Suspense>
          </PanelBoundary>
        </div>
        <p className={`health ${healthOk ? "ok" : "bad"}`} aria-live="polite">
          {health}
        </p>
      </aside>

      {settingsOpen ? (
        <div className="sheet-backdrop" onClick={(event) => event.target === event.currentTarget && setSettingsOpen(false)}>
          <section
            className="settings-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-sheet-title"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setSettingsOpen(false);
              }
            }}
          >
            <div className="panel-head sheet-head">
              <h2 className="panel-title" id="settings-sheet-title">
                Settings
              </h2>
              <button type="button" className="sheet-done" autoFocus onClick={() => setSettingsOpen(false)}>
                Done
              </button>
            </div>
            <div className="sheet-body">
              <PanelBoundary what="Settings" onRetry={() => SettingsPanel.reload()}>
                <Suspense fallback={<PanelLoading />}>
                  <SettingsPanel
                    refreshKey={settingsTick}
                    connectorsKey={connectorsTick}
                    showConnections={connectionsShown}
                    onSpeakReplies={(on) => applyHouseSpeakRef.current(on, true)}
                    cast={manifest?.agents}
                    onCastChanged={() => setCastTick((tick) => tick + 1)}
                  />
                </Suspense>
              </PanelBoundary>
              <p className="sheet-note">Shortcuts, permissions, iPhone pairing and the hub live in the Mac app.</p>
            </div>
          </section>
        </div>
      ) : null}

      <main className={`room${scriptOpen ? " script-open" : ""}`} inert={libraryCovers || settingsOpen || undefined}>
        <Stage
          agent={stageAgent}
          cast={cast}
          activeId={stageAgentId}
          speakingId={speakingAgentId}
          table={roundtable ? { waiting: tableWaiting } : null}
          presence={presence}
          voice={voiceFrame}
          stageRef={stageRef}
          phase={nativePhase}
          level={() => Number(micRef.current?.style.getPropertyValue("--mic-level")) || 0}
          caption={shownLine}
          // Never over a line her voice is saying: the step shows before her voice starts, or with voice off.
          working={caption ? null : workingFor(stageAgent?.id)}
          announce={Boolean(caption) && !sheetCoversStage}
          gloss={dialogueGloss}
          heard={heard}
          looking={looking}
          cameraOn={cameraOn}
          cameraLabel={nativePlatform() === "macos" ? "Camera on" : "Mac camera on"}
          onCameraOff={() => void turnCameraOff()}
          onTouch={(touch) => void onStageTouch(touch)}
          onGesture={() => {
            // Inside the press: the browser lets her voice play from here on.
            if (voiceOutput.wantsGesture) void unlockAudio().catch(() => undefined);
          }}
          notes={
            !scriptOpen && (stageNotices.length || stageChips.length) ? (
              <ul className="stage-notes" aria-label="This turn">
                {stageNotices.map((notice) => (
                  <Notice
                    key={notice.id}
                    notice={notice}
                    all={notices}
                    nameFor={nameFor}
                    onOpenMemory={openMemory}
                    onOpenNotes={openNotes}
                    onUndo={(target) => void undoCorrection(target)}
                  />
                ))}
                {stageChips.map((chip) => (
                  <ReminderChipLine key={chip.key} chip={chip} onOpen={openReminders} />
                ))}
              </ul>
            ) : null
          }
          lineActions={
            <>
              <p className="sr-only" aria-live="polite">
                {nudgeSaid}
              </p>
              {lineFired.length ? (
                <div className="line-actions">
                  {lineFired.map((chip) => (
                    <FiredActions key={chip.key} chip={chip} onAct={(target, action) => void settleReminder(target, action)} />
                  ))}
                </div>
              ) : null}
            </>
          }
          onSelect={(id) => {
            stopAllSpeech();
            void selectAgent(id);
          }}
          onStageStatus={onStageStatus}
        />

        <aside
          ref={scriptPanelRef}
          className="script-panel"
          id="script"
          aria-label="Chats"
          aria-hidden={!scriptOpen}
          inert={!scriptOpen || undefined}
          onKeyDown={(event) => {
            // Escape closes the Script, unless it is stopping the mic.
            if (event.key === "Escape" && talk.phase === "idle" && !talk.micHeld) {
              event.preventDefault();
              toggleScript(false);
            }
          }}
        >
          <div className="script-head panel-head">
            <div className="script-tabs panel-tabs" role="tablist" aria-label="Chats">
              <button
                type="button"
                role="tab"
                id="script-tab-lines"
                aria-controls="script-body"
                aria-selected={scriptView === "lines"}
                tabIndex={scriptView === "lines" ? 0 : -1}
                className={`rail-tab${scriptView === "lines" ? " active" : ""}`}
                onClick={() => setScriptView("lines")}
                onKeyDown={onScriptTabKey}
              >
                This chat
              </button>
              <button
                type="button"
                role="tab"
                id="script-tab-chats"
                aria-controls="script-body"
                aria-selected={scriptView === "chats"}
                tabIndex={scriptView === "chats" ? 0 : -1}
                className={`rail-tab${scriptView === "chats" ? " active" : ""}`}
                onClick={() => setScriptView("chats")}
                onKeyDown={onScriptTabKey}
              >
                Past chats
              </button>
            </div>
            <button type="button" className="panel-close" aria-label="Close Chats" title="Close" onClick={() => toggleScript(false)}>
              <Icon name="close" size={17} />
            </button>
          </div>
          <div
            className="script-body"
            id="script-body"
            role="tabpanel"
            aria-labelledby={`script-tab-${scriptView}`}
            data-sky={scriptView === "lines" && stageAgent && !roundtable ? "" : undefined}
            style={scriptView === "lines" && stageAgent && !roundtable ? chatSky(stageAgent.id) : undefined}
          >
          {scriptView === "lines" ? (
            <Script
              ref={messagesBox}
              header={stageAgent ? <ChatHeader agent={roundtable ? null : stageAgent} title={roundtable ? "Everyone" : undefined} /> : null}
              lines={lines}
              agentFor={agentFor}
              thinkingAgent={thinkingAgent}
              thinkingLabel={workingFor(thinkingAgent?.id)}
              onStageName={speakerName}
              replayingId={replayingId}
              canReplay={canSay}
              onReplay={(id) => void sayThat(id)}
              notices={notices}
              announcement={scriptOpen ? noticeSaid : ""}
              nameFor={nameFor}
              onOpenMemory={openMemory}
              onOpenNotes={openNotes}
              glosses={glosses}
              onUndo={(target) => void (target.kind === "saved" || target.kind === "accepted" ? forgetSaved(target) : undoCorrection(target))}
              onUndoReminder={(chip) => void undoReminder(chip)}
              reminderChips={[...reminderChips, ...firedChips.filter((chip) => anchored.has(chip.afterId))]}
              onOpenReminders={openReminders}
              onReminderAction={(chip, action) => void settleReminder(chip, action)}
            />
          ) : (
            <ChatsPanel
              chats={threads}
              cast={cast}
              activeId={activeId}
              marked={markedChats}
              busy={busyNow}
              onOpen={(id) => {
                stopAllSpeech();
                void selectThread(id);
              }}
              onNew={() => void createThread()}
              onInvite={inviteEveryone}
              onDelete={chatActions.remove}
              onRestore={chatActions.restore}
              onLoadPending={chatActions.pending}
              onRefresh={refreshChats}
              onRename={renameChat}
            />
          )}
          </div>
        </aside>

        <div className="dock" ref={dockRef}>
          <form className={`composer${micLive ? " live" : ""}${cameraButton ? " with-camera" : ""}`} onSubmit={(event) => void send(event)}>
            <MicButton
              phase={talk.phase}
              transcribing={talk.transcribing}
              conversation={talk.conversation}
              thinking={streaming}
              speaking={speaking || speechPending}
              typing={typingPause}
              speakerName={speakerName}
              disabled={!activeId}
              onToggle={() => {
                // Paused for typing: the mic means "talk now", so listening comes back.
                if (talk.conversation && typingPause) setTypingPause(false);
                else talk.toggleMic();
              }}
              meterRef={micRef}
            />
            <label className="sr-only" htmlFor="prompt">
              {roundtable ? "Message to everyone at the table" : `Message to ${speakerName}`}
            </label>
            <textarea
              id="prompt"
              ref={promptRef}
              rows={1}
              placeholder={micLive ? "Listening… or type" : roundtable ? "Or type to everyone…" : `Or type to ${speakerName}…`}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                // Typing pauses listening; an empty box lets it come back.
                setTypingPause(talk.conversation && event.target.value.trim() !== "");
                // iOS Safari and Firefox lack field-sizing: grow by hand.
                const area = event.target;
                if (!CSS.supports("field-sizing", "content")) {
                  area.style.height = "auto";
                  area.style.height = `${Math.min(area.scrollHeight, 144)}px`;
                }
              }}
              onKeyDown={onDraftKey}
              onCompositionStart={composition.start}
              onCompositionEnd={composition.end}
            />
            {cameraButton ? (
              <button
                type="button"
                className="camera-toggle"
                aria-pressed={cameraOn}
                aria-busy={cameraBusy || undefined}
                disabled={cameraBusy}
                title={cameraOn ? "Camera on. Click to turn it off." : "Keep the camera on while you talk"}
                onClick={toggleCamera}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                  <rect x="2.5" y="6.5" width="13" height="11" rx="2.6" fill={cameraOn ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" />
                  <path d="M15.5 10.6 21 7.4v9.2l-5.5-3.2z" fill={cameraOn ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
                </svg>
                <span className="sr-only">Keep the camera on</span>
              </button>
            ) : null}
            <button type="submit" className="send" disabled={busyNow || !draft.trim()}>
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                {streaming ? (
                  <g fill="currentColor">
                    <circle cx="6" cy="12" r="1.8" />
                    <circle cx="12" cy="12" r="1.8" />
                    <circle cx="18" cy="12" r="1.8" />
                  </g>
                ) : (
                  <path d="M12 19V5M6 11l6-6 6 6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                )}
              </svg>
              <span className="sr-only">{streaming ? "Sending" : "Send"}</span>
            </button>
          </form>
          <div className="talk-row">
            {/* The line shows every step; screen readers get the line below: on/off and errors, not each turn. */}
            <p className={`status${statusIsError ? " error" : ""}`} aria-hidden="true">
              {statusText}
            </p>
            {unpaired ? (
              <a className="status-link" href="/pair">
                Pair this device
              </a>
            ) : null}
            <p className="sr-only" role="status">
              {talkText && !statusIsError ? talkSaid : statusText}
            </p>
            {statusText || talk.conversation ? null : (
              <p className="talk-hint" aria-hidden="true">
                <span className="talk-hint-touch">Tap the mic to talk hands-free.</span>
                <span className="talk-hint-keys">
                  Tap the mic to talk hands-free, or hold Space to say one thing.
                </span>
              </p>
            )}
          </div>
          {scriptOpen ? null : (
            <p className="sr-only" aria-live="polite">
              {noticeSaid}
            </p>
          )}
          {/* With the phone sheet up the dialogue box is hidden, so her spoken lines are read out from here. */}
          {sheetCoversStage ? (
            <p className="sr-only" aria-live="polite">
              {caption ? `${speakerName}: ${caption}` : ""}
            </p>
          ) : null}
        </div>
      </main>
    </div>
  );
}

/** Her chat's night sky behind This chat (dark mode only; chrome.css), as the iPhone's chat. */
function chatSky(agentId: string): CSSProperties {
  const [top, middle, bottom] = chatTheme(agentId).sky;
  return { ["--sky" as string]: `linear-gradient(180deg, ${top}, ${middle} 55%, ${bottom})` };
}
