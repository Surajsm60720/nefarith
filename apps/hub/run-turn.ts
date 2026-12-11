import { describeAction, installedApps, RAIL_VIEWS, type AppActionEvent, type ClientKind, type MacAction } from "./app-actions.ts";
import { appOf, commandAction, parseMacCommands, type RecentTarget } from "./mac-commands.ts";
import { macResults, type MacResult } from "./mac-results.ts";
import { aboutMusic, musicState } from "./system-controls.ts";
import type { MacCommandDone } from "./speaker-turn.ts";
import { randomUUID } from "node:crypto";
import { AGENT_IDS, normalizeVoiceLocale, requireAgent, type AgentRecord, type HandoffAction } from "./agents.ts";
import { addressedAgents, addressesEveryone, asksEveryone } from "./address.ts";
import type { Message, Thread } from "./db.ts";
import {
  createSpeakerTurn,
  type Arrival,
  type InputSource,
  type SpeakerTurnDeps,
  type TurnEmit,
} from "./speaker-turn.ts";
import { answerToProposal, asksToRemember } from "./memory-intent.ts";
import { invitedBy, pickSpeakers, tableNote, UNPRICED_REPLY_USD, type TablePick } from "./roundtable.ts";
import { careFor, riskElsewhere } from "./care.ts";
import { FRIENDSHIP_DAILY_CAP, localDay, replyLanguage } from "./turn-context.ts";
import {
  frameAddsNothing,
  LOOK_VOICE_PAUSE_MS,
  lookBlocked,
  lookHint,
  lookLogLine,
  lookMiss,
  readLookAsk,
  takeLook,
  thisElsewhereInChat,
  yesToCameraOffer,
  type Look,
  type LookKind,
  type LookPurpose,
  type LookTrigger,
} from "./capture.ts";
import { createCameraMode } from "./camera-mode.ts";
import { macRequests } from "./mac-requests.ts";
import { formFacts, screenFields } from "./form-fill.ts";
import { OWNER_TURN, type TurnWho } from "./turn-who.ts";

type MemoryNote = { id: number; content: string };

export type { Arrival, InputSource, TurnEmit } from "./speaker-turn.ts";
export { forClient } from "./speaker-turn.ts";

export type TurnInput = {
  thread: Thread;
  /** What the owner said, typed or transcribed. Already trimmed and validated. */
  content: string;
  source: InputSource;
  /** Speak each reply while it streams. */
  speak: boolean;
  /** Who shows the page: the Mac app can open its own windows; a browser can't. */
  client?: ClientKind;
  /** The Mac app's word on whether Nefarith may control other apps' windows (Accessibility); undefined when unknown. */
  windowControl?: boolean;
  /** The apps installed on the Mac, for reading a command (tests pass their own). */
  apps?: () => string[];
  /** The client reports each Mac action's result (`x-nef-results: 1`, mac-results.ts): the turn waits for them. */
  reportsResults?: boolean;
  /** How the message came (typed, push-to-talk, wake phrase, hands-free): kept in the log of a look (capture.ts). */
  trigger?: LookTrigger;
  /** The owner's request closed (they hung up, or cancelled): a screen or camera picture not yet sent goes nowhere. */
  signal?: AbortSignal;
  /**
   * Receives the turn's events in order: user, then per speaker agent,
   * delta/sentence…, done (or error). Not called until the owner's message is
   * saved, so a caller can defer opening its stream until the first event.
   */
  emit: TurnEmit;
  /** Who it's from and what it may reach (turn-who.ts); the owner, with everything, when not given. */
  who?: TurnWho;
  /** Aborted when the owner interrupts this turn (interrupt.ts): the reply in progress and any still to come are called off. */
  cancel?: AbortSignal;
  /** They cut her last reply off: the line for whoever answers first (interrupt.ts `interruptedNote`). */
  interrupted?: string;
};

/** Her "Want me to turn the camera on?" waits this long for the owner's yes (and only for their next message). */
export const CAMERA_OFFER_MS = 2 * 60_000;
/** A hands-free yes (no key pressed, no wake phrase: it could be the TV) counts only this soon after she asked. */
export const CAMERA_OFFER_HANDSFREE_MS = 15_000;

/** How long "it" keeps meaning the app the last app command was about. */
export const RECENT_APP_MS = 10 * 60_000;
/**
 * Per chat, kept in memory only: what the last app or window action was about ("maximise it" next
 * means that one; after "minimise my window", whatever app was in front then), and the app or window
 * actions of the last turn that had any, for "do it again".
 */
const recentApps = new Map<string, { target: RecentTarget; at: number }>();
const lastActions = new Map<string, { actions: MacAction[]; at: number }>();
/** Per chat: the apps of the last turn that acted on two or more ("open A, B and C", then "arrange them"). */
const recentGroups = new Map<string, { apps: string[]; at: number }>();
const fresh = <T extends { at: number }>(entry: T | undefined): T | undefined => (entry && Date.now() - entry.at < RECENT_APP_MS ? entry : undefined);

/** The thread's active companion, or Nef when it names someone unknown. */
export function activeAgentFor(agents: SpeakerTurnDeps["agents"], threadAgentId: string): AgentRecord {
  try {
    return requireAgent(agents, threadAgentId);
  } catch {
    return requireAgent(agents, "nef");
  }
}

/**
 * Who the owner's words call on stage, in speaking order. Calling companions
 * by name brings them on in the order named (at most three). Asking the whole
 * cast something brings everyone in, whoever is on stage first. A remark to
 * the whole room that asks nothing ("I love being around all you guys",
 * "thanks, everyone!") gets the one on stage and one more: whoever they named,
 * or the next in the cast (on 3 Dec such a line got five answers, three of
 * them about something else). Empty when no one was called and the companion
 * on stage answers.
 */
export function castFor(content: string, onStage: AgentRecord["id"]): AgentRecord["id"][] {
  const named = addressedAgents(content);
  const unique = (ids: AgentRecord["id"][]) => ids.filter((id, i, all) => all.indexOf(id) === i);
  if (!addressesEveryone(content)) return named.slice(0, 3);
  if (asksEveryone(content)) return unique([onStage, ...named, ...AGENT_IDS]);
  const lead = unique([onStage, ...named]);
  return lead.length > 1 ? lead.slice(0, 3) : [onStage, AGENT_IDS[(AGENT_IDS.indexOf(onStage) + 1) % AGENT_IDS.length]!];
}

/** How the `index`th speaker of an owner's turn came on stage. */
export function arrivalFor(
  index: number,
  speaker: AgentRecord,
  before: AgentRecord,
  previousAgent: AgentRecord,
  together: string[],
): Arrival | undefined {
  if (index > 0) return { from: before, reason: "asked together", calledByOwner: true, together };
  if (speaker.id !== previousAgent.id) {
    return {
      from: previousAgent,
      reason: "called by name",
      calledByOwner: true,
      together: together.length > 1 ? together : undefined,
      first: together.length > 1,
    };
  }
  if (together.length > 1) {
    return { from: previousAgent, reason: "asked together", calledByOwner: true, together, first: true };
  }
  return undefined;
}

/**
 * The owner's turn: save their message, put whoever they called on stage,
 * then let each called companion answer in order (plus one reply from anyone
 * a speaker summons). Errors after the message is saved are reported through
 * `emit` and logged, never thrown.
 */
export function createTurnRunner(deps: SpeakerTurnDeps) {
  const { db, agents, logUsage } = deps;
  const speakerTurn = createSpeakerTurn(deps);
  /** Camera mode (camera-mode.ts): the hub's own, shared with app.ts's routes and events; tests get their own. */
  const cameraMode = deps.cameraMode ?? createCameraMode();
  /**
   * Her "Want me to turn the camera on?" (capture.ts `cameraMaybe`), set only by the hub, never by her words:
   * the owner's next message, whatever it is, uses it up; only a plain yes from the Mac, in the same chat and
   * within CAMERA_OFFER_MS, takes the picture.
   */
  let cameraOffer: { threadId: string; at: number } | null = null;

  /**
   * Resolve the proposals the most recent reply made, but only when that reply
   * asked out loud ("Want me to remember that?"), so the owner heard the
   * question. A plain yes accepts them, a clear no archives them, anything
   * else (or a silent proposal) leaves them waiting in the Memory panel.
   */
  function answerProposals(threadId: string, content: string, now: string) {
    const answered = { accepted: [] as MemoryNote[], rejected: [] as MemoryNote[] };
    const last = db.listMessages(threadId).at(-1);
    if (last?.role !== "assistant" || !asksToRemember(last.content)) return answered;
    const waiting = db.memory.proposalsFrom([last.id]);
    if (!waiting.length) return answered;
    const answer = answerToProposal(content);
    if (!answer) return answered;
    for (const proposal of waiting) {
      const result = answer === "yes" ? db.memory.accept(proposal.id, now) : db.memory.reject(proposal.id, now);
      if (!result.ok) continue;
      (answer === "yes" ? answered.accepted : answered.rejected).push({ id: proposal.id, content: result.memory.content });
      logUsage({
        kind: "info",
        thread_id: threadId,
        message_id: null,
        agent_id: null,
        provider: "owner",
        model: null,
        latency_ms: null,
        ttft_ms: null,
        input_tokens: null,
        output_tokens: null,
        chars: result.memory.content.length,
        detail: `${answer === "yes" ? "accepted" : "rejected"} by voice: ${result.memory.content}`,
        meta: JSON.stringify({ memoryId: proposal.id }),
      });
    }
    return answered;
  }

  /** When it is, for the table's spend window (`deps.now` in tests and the app). */
  const nowMs = () => (deps.now ? deps.now().getTime() : Date.now());

  /**
   * This reply waits on the owner's answer: a connector change she read back, or a memory she offered
   * (saved as a proposal, or asked out loud). At a table the round ends with her, and she hears the answer first.
   */
  function awaitsAnswer(threadId: string, reply: Message | undefined): boolean {
    if (reply?.role !== "assistant") return false;
    return (
      asksToRemember(reply.content) ||
      db.memory.proposalsFrom([reply.id]).length > 0 ||
      db.heldSaves.from(threadId, reply.id).length > 0 ||
      db.connectors.readBacks(threadId, reply.id).length > 0
    );
  }

  /**
   * One owner message at the roundtable: the picked companions answer in order, each told who's at the
   * table and where she comes in. A reply that asks another companion something by name (or a summon)
   * brings her in next while the round has room. `round` tells the page who is still to speak.
   */
  async function roundtable(
    threadId: string,
    table: TablePick,
    emit: TurnEmit,
    turn: (speaker: AgentRecord, arrival?: Arrival) => Promise<HandoffAction | null>,
    putOnStage: (from: AgentRecord, to: AgentRecord) => void,
    warmCapella: () => void,
  ) {
    const queue = [...table.speakers];
    emit("round", { speakers: [...queue], quiet: table.quiet });
    let before: AgentRecord | null = null;
    for (let index = 0; index < queue.length; index++) {
      const speaker = requireAgent(agents, queue[index]!);
      if (before) putOnStage(before, speaker);
      const order = queue.map((id) => requireAgent(agents, id).shortName);
      const others = AGENT_IDS.filter((id) => id !== speaker.id).map((id) => requireAgent(agents, id).shortName);
      const note = tableNote({
        self: speaker.shortName,
        others,
        order,
        index,
        previous: before?.shortName,
        canInvite: queue.length < table.cap,
      });
      const action = await turn(speaker, {
        from: before ?? speaker,
        reason: "roundtable",
        calledByOwner: true,
        together: order,
        first: index === 0,
        table: { note, brief: index > 0 },
      });
      if (speaker.id === "capella") warmCapella();
      // Her reply, if one was kept: asking another companion something by name brings her in next.
      const reply = db.listMessages(threadId).at(-1);
      const kept = reply?.role === "assistant" && reply.agent_id === speaker.id ? reply.content : "";
      // She asked for a yes or no (a change read back, a memory offered, the hub's "Want me to turn the camera
      // on?" in her voice): nobody talks over the question.
      if (kept && (awaitsAnswer(threadId, reply) || (index === 0 && cameraOffer?.threadId === threadId))) {
        if (index < queue.length - 1) emit("round", { speakers: queue.slice(0, index + 1), quiet: table.quiet });
        break;
      }
      const invited = action?.type === "summon" ? action.agentId : invitedBy(kept, speaker.id, queue);
      if (invited && !queue.includes(invited) && queue.length < table.cap) {
        queue.push(invited);
        emit("round", { speakers: [...queue], quiet: table.quiet });
      }
      before = speaker;
    }
  }

  /** Who answers this message at the table, from the chat so far, its care state and the tables' spend. */
  function pickTable(thread: Thread, content: string, onStage: AgentRecord["id"]): TablePick {
    const history = db.listMessages(thread.id);
    const lastReply = history.findLast((message) => message.role === "assistant");
    const at = new Date(nowMs());
    const toChat = (id: string) => db.listMessages(id).map((message) => ({ role: message.role, text: message.content, at: message.created_at }));
    const chat = [...toChat(thread.id), { role: "user" as const, text: content, at: at.toISOString() }];
    const care = careFor(chat, { watchFrom: riskElsewhere(db.listThreads(), toChat, thread.id, at) });
    return pickSpeakers({
      content,
      onStage,
      history,
      spentUsd: db.roundtableSpendSince(new Date(at.getTime() - 86_400_000).toISOString(), UNPRICED_REPLY_USD),
      waitingOn: awaitsAnswer(thread.id, lastReply) ? lastReply?.agent_id : null,
      calm: care.level === "calm" && care.moment == null,
    });
  }

  return async function runTurn(input: TurnInput): Promise<void> {
    const { thread, content, source, speak, emit, client = "web", windowControl } = input;
    const who = input.who ?? OWNER_TURN;
    /** Guest mode (turn-who.ts): no proposals answered, no Mac commands, no looks, nothing written for the owner. */
    const guarded = !who.private;
    // A new turn supersedes the chat's earlier replies: stop any still rendering
    // so the voice server is free for this one.
    deps.liveSpeech.stopGroup(thread.id);
    const previousAgent = activeAgentFor(agents, thread.active_agent_id);
    // At a roundtable everyone is present: the table decides who answers (roundtable.ts).
    const table: TablePick | null = thread.roundtable ? pickTable(thread, content, previousAgent.id) : null;
    const called = table ? table.speakers : castFor(content, previousAgent.id);
    const agent = called[0] ? requireAgent(agents, called[0]) : previousAgent;
    const putOnStage = (from: AgentRecord, to: AgentRecord) => {
      if (db.getThread(thread.id)?.active_agent_id === to.id) return;
      db.setActiveAgent(thread.id, to.id, new Date().toISOString());
      logUsage({
        kind: "handoff",
        thread_id: thread.id,
        message_id: null,
        agent_id: to.id,
        provider: "owner",
        model: null,
        latency_ms: null,
        ttft_ms: null,
        input_tokens: null,
        output_tokens: null,
        chars: null,
        detail: `${from.id} → ${to.id}: called by name`,
        meta: JSON.stringify({ from: from.id, to: to.id, source: "owner-name" }),
      });
    };
    putOnStage(previousAgent, agent);

    const now = new Date().toISOString();
    // Before the owner's message lands: a plain yes or no answers the
    // proposals her last replies made, so this turn's context already has them.
    const answered = who.ownerWords ? answerProposals(thread.id, content, now) : { accepted: [] as MemoryNote[], rejected: [] as MemoryNote[] };
    const savedThisTurn = new Set<string>();
    /** What speakers before in this owner turn already did to memory and reminders, for the ones after. */
    const doneThisTurn: string[] = [];
    // Notes and reminders her last reply held for a yes (it read a file or the screen): kept on a plain yes now.
    const lastBefore = db.listMessages(thread.id).at(-1);
    if (lastBefore?.role === "assistant" && who.ownerWords) {
      const held = db.heldSaves.answer(thread.id, lastBefore.id, content);
      for (const line of held.kept) doneThisTurn.push(`${line} (they said yes to it)`);
    }
    const userMessage: Message = {
      id: randomUUID(),
      thread_id: thread.id,
      role: "user",
      content,
      emotion: null,
      model: null,
      sentences: null,
      agent_id: null,
      source,
      is_private: guarded ? 0 : 1,
      from_guest: (who.tone === "guest" || who.tone === "unknown") && !who.ownerWords ? 1 : 0,
      created_at: now,
    };
    db.addMessage(userMessage);

    const existing = db.listMessages(thread.id);
    if (existing.filter((message) => message.role === "user").length === 1) {
      const title = content.slice(0, 48) + (content.length > 48 ? "…" : "");
      db.touchThread(thread.id, now, title);
    } else {
      db.touchThread(thread.id, now);
    }

    const voiceLocale = normalizeVoiceLocale(thread.voice_locale);
    const speakers = called.length ? called.map((id) => requireAgent(agents, id)) : [agent];
    // A clear app or window command ("open Chrome", "minimise TextEdit") is carried out by the hub itself,
    // once, before anyone answers; she's told what was done (mac-commands.ts).
    const apps = input.apps ?? installedApps;
    const recent = fresh(recentApps.get(thread.id));
    // "Let her control apps and windows" off (Settings › Permissions, or NEF_BRIDGES=0): nothing is read as a command.
    const bridges = db.settings.resolve().bridges.value === "on";
    // "Sound, screen and music" off (Settings › Permissions, or NEF_SYSTEM_CONTROLS=0): no volume, music or brightness command is read.
    const systemControls = db.settings.resolve().systemControls.value === "on";
    const recentGroup = fresh(recentGroups.get(thread.id))?.apps;
    // 5 Dec: "the latter option" answered her offer of two layouts.
    const offer = existing.filter((message) => message.role === "assistant").at(-1)?.content;
    // Bare "next one", "resume", "it's too loud" count only while the Mac says music is playing, or right after a turn about it.
    const music = musicState.playing() || aboutMusic(fresh(lastActions.get(thread.id))?.actions ?? []);
    let commands = !guarded && (bridges || systemControls) ? parseMacCommands(content, bridges ? apps() : [], { recent: recent?.target, recentGroup, offer, system: systemControls, music, playing: musicState.playing() }) : [];
    // 4 Dec: "Can you do it again then?" ran nothing, and she said "Safari's open again".
    const repeated = commands.some((command) => command.kind === "repeat") ? (fresh(lastActions.get(thread.id))?.actions ?? []) : [];
    if (commands.some((command) => command.kind === "repeat") && !repeated.length) commands = [];
    const actions = repeated.length ? repeated : commands.flatMap((command) => commandAction(command) ?? []);
    const missing = commands.flatMap((command) => (command.kind === "missing_app" ? [command.name] : []));
    const macCommand: MacCommandDone | undefined = commands.length ? { actions, missing, carriedOut: client === "macos", windowControl } : undefined;
    /** The Mac app reports what came of each action; the turn waits for it, so she says what really happened. */
    const results = client === "macos" && input.reportsResults ? (deps.macResults ?? macResults) : undefined;
    /** The first of the page's drawer panels opened this turn: the others are tabs beside it, so they don't switch it. */
    let railOpened: string | null = null;
    /** This turn's app and window actions, the hub's and hers. */
    const turnActions: MacAction[] = [];
    /** The Mac's id for each of them, when it reports back. */
    const turnIds = new Map<number, string>();
    const emitTurn: TurnEmit = (event, data) => {
      if (event === "action") {
        const action = data as AppActionEvent;
        if (action.type === "open" && RAIL_VIEWS.has(action.view)) {
          // 4 Dec: "open my reminders and my memories" ended on Memory; they wanted Reminders.
          if (railOpened && railOpened !== action.view) return;
          railOpened = action.view;
        }
        // A draft's clipboard text isn't an app or window action: nothing to remember or repeat.
        if (action.type !== "open" && action.type !== "clipboard") {
          const { id, ...plain } = action;
          turnActions.push(plain as MacAction);
          if (id) turnIds.set(turnActions.length - 1, id);
          const app = appOf(action);
          // A "recent" action keeps meaning the same window it did.
          const target: RecentTarget | undefined = app ? { app } : action.type === "window" && action.target === "front" ? { front: true } : undefined;
          if (target) {
            if (recentApps.size > 200) for (const [id, seen] of recentApps) if (!fresh(seen)) recentApps.delete(id);
            recentApps.set(thread.id, { target, at: Date.now() });
          } else if (recent) recentApps.set(thread.id, { ...recent, at: Date.now() });
        }
      }
      emit(event, data);
    };
    // S2 and r23: what this message of the owner's asks of her eyes (capture.ts), decided from their own words
    // before anyone speaks. Only the first speaker gets the picture (or the hub's words), every speaker the taint rule.
    // "This" right after a link or a look at the screen is that, not something held up to the camera.
    const lookAsk = guarded ? null : readLookAsk(content, thisElsewhereInChat(existing.slice(0, -1), nowMs()));
    const lookLang = replyLanguage(voiceLocale, content);
    const fromMac = client === "macos";
    const shared = db.settings.resolve();
    const lookGate = { client, settings: shared, chatConfirmed: db.settings.chatConfirmed() };
    // Her offer holds for this message only, whatever it says.
    const offered = cameraOffer;
    cameraOffer = null;
    const trigger: LookTrigger = input.trigger ?? (source === "voice" ? "handsfree" : "typed");
    const offerWait = trigger === "handsfree" ? CAMERA_OFFER_HANDSFREE_MS : CAMERA_OFFER_MS;
    // Guest mode takes no look: not a yes to her camera offer, not a camera-mode frame.
    const offerYes = !guarded && Boolean(offered && offered.threadId === thread.id && fromMac && nowMs() - offered.at <= offerWait && yesToCameraOffer(content));
    // Camera mode, if on and not lapsed, counts this message from the Mac as ten more minutes.
    const modeOn = cameraMode.isOn();
    if (modeOn && fromMac && !guarded) cameraMode.touch();
    /** The picture to take before anyone speaks, or the hub's words when there's none to take. */
    let lookPlan: { kind: LookKind; purpose: LookPurpose } | null = null;
    let look: Look | undefined;
    if (lookAsk === "camera_off") {
      // Anyone may end it, a phone too.
      cameraMode.stop("owner");
      look = lookMiss("camera", "stopped", lookLang);
    } else if (lookAsk === "screen") {
      lookPlan = { kind: "screen", purpose: "ask" };
    } else if (lookAsk === "camera_keep") {
      const blocked = lookBlocked("camera", lookGate);
      if (blocked) look = lookMiss("camera", blocked, lookLang);
      else {
        cameraMode.start();
        lookPlan = { kind: "camera", purpose: "keep" };
      }
    } else if (lookAsk === "camera" || offerYes || (lookAsk === "camera_this" && !lookBlocked("camera", lookGate))) {
      // A "this" ask that can't be done (a phone, the switch off) is just talk: no refusal said for it.
      lookPlan = { kind: "camera", purpose: modeOn && fromMac ? "frame" : "ask" };
    } else if (modeOn && fromMac && !guarded && !frameAddsNothing(content)) {
      lookPlan = { kind: "camera", purpose: "frame" };
    } else if (lookAsk === "camera_maybe" && !modeOn && !lookBlocked("camera", lookGate)) {
      // Only might mean the camera: she asks first, and their plain yes next takes it.
      cameraOffer = { threadId: thread.id, at: nowMs() };
      look = lookMiss("camera", "offered", lookLang);
    }
    // About seeing, but not a plain ask: tell her what she can do, so she doesn't say she has no camera.
    const seeingHint = guarded || lookAsk || lookPlan || look || modeOn ? "" : lookHint(content, shared);
    let lookedThisTurn: Look["kind"] | undefined;
    const handLook = () => {
      const given = look;
      look = undefined;
      return given;
    };
    /** Their interruption is told to whoever answers first. */
    let interrupted = input.interrupted;
    const handInterrupted = () => {
      const given = interrupted;
      interrupted = undefined;
      return given;
    };
    const turn = async (speaker: AgentRecord, arrival?: Arrival): Promise<HandoffAction | null> =>
      // Interrupted: nobody else speaks in this turn.
      input.cancel?.aborted ? null : speakerTurn({
        who,
        cancel: input.cancel,
        interrupted: handInterrupted(),
        look: handLook(),
        lookHint: seeingHint,
        lookedThisTurn,
        // Spoken: after "Let me look at your screen." there's a moment to cancel before the picture is sent
        // (not for camera mode's fresh frame each message: they asked for that once already).
        lookPauseMs: source === "voice" && lookPlan?.purpose !== "frame" ? (deps.lookPauseMs ?? LOOK_VOICE_PAUSE_MS) : 0,
        signal: input.signal,
        macCommand,
        apps,
        recentMac: Boolean(recent),
        bridges,
        systemControls,
        music,
        macResults: results,
        thread,
        content,
        source,
        client,
        speaker,
        arrival,
        voiceLocale,
        speakLive: speak,
        emit: emitTurn,
        recallAlso: answered.accepted.map((memory) => memory.id),
        savedThisTurn,
        doneThisTurn,
      });

    try {
      emit("user", userMessage);
      const waiting: Promise<MacResult | null>[] = [];
      let opensAhead = 0;
      for (const action of macCommand?.carriedOut ? macCommand.actions : []) {
        // The Mac runs them in order: an arrange after three opens starts only once they've launched.
        const tracked = results?.track(opensAhead);
        if (action.type === "open_app") opensAhead += 1;
        if (tracked) waiting.push(tracked.result);
        emitTurn("action", tracked ? { ...action, id: tracked.id } : action);
        logUsage({
          kind: "info",
          thread_id: thread.id,
          message_id: userMessage.id,
          agent_id: null,
          provider: "hub",
          model: null,
          latency_ms: null,
          ttft_ms: null,
          input_tokens: null,
          output_tokens: null,
          chars: null,
          detail: `mac command: ${describeAction(action)}`,
          meta: JSON.stringify({ action, windowControl: windowControl ?? null }),
        });
      }
      if (macCommand && waiting.length) {
        // Before anyone speaks: what the Mac did with each (5 Dec: "Calculator's on the right half now." when it wasn't).
        const settled = await Promise.all(waiting);
        macCommand.outcomes = macCommand.actions.map((action, index) => ({ action, result: settled[index] ?? null }));
        logUsage({
          kind: "info",
          thread_id: thread.id,
          message_id: userMessage.id,
          agent_id: null,
          provider: "hub",
          model: null,
          latency_ms: null,
          ttft_ms: null,
          input_tokens: null,
          output_tokens: null,
          chars: null,
          detail: `mac results: ${macCommand.outcomes.map((outcome) => outcome.result?.status ?? "no answer").join(", ")}`,
          meta: JSON.stringify(macCommand.outcomes),
        });
      }
      if (lookPlan) {
        look = await takeLook(lookPlan.kind, {
          mac: deps.macRequests ?? macRequests,
          settings: db.settings.resolve(),
          chatConfirmed: db.settings.chatConfirmed(),
          client,
          purpose: lookPlan.purpose,
          emit,
          lang: lookLang,
          signal: input.signal,
          formFacts: () => formFacts(db.memory.list({ status: "active", limit: 500 })),
        });
        lookedThisTurn = look.ok ? look.kind : undefined;
        // A screen look replaces the fields she may fill (form-fill.ts): its own, or none.
        if (look.ok && look.kind === "screen") (deps.screenFields ?? screenFields).set(look.fields ?? null);
        // The chat keeps that she looked (replayed as "[looked at your screen]"), never the picture.
        if (look.ok) db.markLook(userMessage.id, look.kind);
        // Camera mode can't go on without the camera: the switch went off, macOS refused, the Mac is gone.
        // Its first picture missed for any reason (even a cancel): it doesn't start on a miss.
        if (!look.ok && (lookPlan.purpose === "keep" || (lookPlan.purpose === "frame" && look.miss !== "failed" && look.miss !== "cancelled"))) {
          cameraMode.stop(look.miss === "off" ? "switch_off" : look.miss === "no_mac" ? "mac_gone" : "failed");
        }
      }
      if (look) {
        logUsage({
          kind: "info",
          thread_id: thread.id,
          message_id: userMessage.id,
          agent_id: null,
          provider: "hub",
          model: null,
          ok: look.ok,
          latency_ms: null,
          ttft_ms: null,
          input_tokens: null,
          output_tokens: null,
          chars: null,
          detail: lookLogLine(look),
          meta: JSON.stringify({ look: look.kind, ok: look.ok, purpose: lookPlan?.purpose ?? null, trigger, ...(look.ok ? { width: look.image.width, height: look.image.height, ...(look.readout ? { textChars: look.textChars ?? 0, colors: look.colorCount ?? 0 } : {}) } : { miss: look.miss }) }),
        });
      }
      if (answered.accepted.length || answered.rejected.length) emit("memory", answered);
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      // Capella warms up when the owner talks to her or hands her a job.
      const warmCapella = () => {
        if (who.ownerWords) db.memory.friendship.bump(localDay(new Date(), zone), FRIENDSHIP_DAILY_CAP);
      };
      if (table) await roundtable(thread.id, table, emit, turn, putOnStage, warmCapella);
      const together = called.map((id) => requireAgent(agents, id).shortName);
      let before = previousAgent;
      for (const [index, speaker] of table ? [] : speakers.entries()) {
        if (index > 0) putOnStage(before, speaker);
        const action = await turn(speaker, arrivalFor(index, speaker, before, previousAgent, together));
        // She asked "Want me to turn the camera on?": nobody walks on or answers after the question.
        if (cameraOffer?.threadId === thread.id) {
          if (speaker.id === "capella") warmCapella();
          break;
        }
        if (speaker.id === "capella" || (action?.type === "summon" && action.agentId === "capella")) warmCapella();
        // A summoned companion walks on and speaks once, so two companions
        // can't pass the stage back and forth.
        if (action?.type === "summon") {
          await turn(requireAgent(agents, action.agentId), { from: speaker, reason: action.reason });
        }
        before = speaker;
      }
      // Only straight after: "do it again" after a joke isn't about apps.
      // Only what worked: 5 Dec, a failed arrange of apps that weren't open became "them" for the next turn.
      const worked = turnActions.filter((_action, index) => {
        const id = turnIds.get(index);
        const status = id ? results?.resultOf(id)?.status : "done";
        return status === "done" || status === "partial";
      });
      const group = [...new Set(worked.flatMap((action) => (action.type === "arrange" ? action.apps : [appOf(action) ?? []].flat())))];
      if (group.length >= 2) {
        if (recentGroups.size > 200) for (const [id, seen] of recentGroups) if (!fresh(seen)) recentGroups.delete(id);
        recentGroups.set(thread.id, { apps: group.slice(0, 6), at: Date.now() });
      }
      if (turnActions.length) {
        if (lastActions.size > 200) for (const [id, seen] of lastActions) if (!fresh(seen)) lastActions.delete(id);
        lastActions.set(thread.id, { actions: [...turnActions], at: Date.now() });
      } else lastActions.delete(thread.id);
      // Her offer counts from when she finished asking; a turn they called off asked nothing.
      if (cameraOffer?.threadId === thread.id) cameraOffer = input.signal?.aborted ? null : { ...cameraOffer, at: nowMs() };
    } catch (error) {
      // A turn that broke never asked anything the owner heard.
      if (cameraOffer?.threadId === thread.id) cameraOffer = null;
      const message = error instanceof Error ? error.message : String(error);
      logUsage({
        kind: "error",
        thread_id: thread.id,
        message_id: null,
        agent_id: agent.id,
        provider: "hub",
        model: null,
        ok: false,
        latency_ms: null,
        ttft_ms: null,
        input_tokens: null,
        output_tokens: null,
        chars: null,
        detail: message,
        meta: null,
      });
      emit("error", { error: message });
    }
  };
}

export type RunTurn = ReturnType<typeof createTurnRunner>;
