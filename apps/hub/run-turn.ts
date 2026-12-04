import { describeAction, installedApps, RAIL_VIEWS, type AppActionEvent, type ClientKind, type MacAction } from "./app-actions.ts";
import { appOf, commandAction, parseMacCommands, type RecentTarget } from "./mac-commands.ts";
import { randomUUID } from "node:crypto";
import { AGENT_IDS, normalizeVoiceLocale, requireAgent, type AgentRecord } from "./agents.ts";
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
import { FRIENDSHIP_DAILY_CAP, localDay } from "./turn-context.ts";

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
  /**
   * Receives the turn's events in order: user, then per speaker agent,
   * delta/sentence…, done (or error). Not called until the owner's message is
   * saved, so a caller can defer opening its stream until the first event.
   */
  emit: TurnEmit;
};

/** How long "it" keeps meaning the app the last app command was about. */
export const RECENT_APP_MS = 10 * 60_000;
/**
 * Per chat, kept in memory only: what the last app or window action was about ("maximise it" next
 * means that one; after "minimise my window", whatever app was in front then), and the app or window
 * actions of the last turn that had any, for "do it again".
 */
const recentApps = new Map<string, { target: RecentTarget; at: number }>();
const lastActions = new Map<string, { actions: MacAction[]; at: number }>();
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

  return async function runTurn(input: TurnInput): Promise<void> {
    const { thread, content, source, speak, emit, client = "web", windowControl } = input;
    // A new turn supersedes the chat's earlier replies: stop any still rendering
    // so the voice server is free for this one.
    deps.liveSpeech.stopGroup(thread.id);
    const previousAgent = activeAgentFor(agents, thread.active_agent_id);
    const called = castFor(content, previousAgent.id);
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
    const answered = answerProposals(thread.id, content, now);
    const savedThisTurn = new Set<string>();
    /** What speakers before in this owner turn already did to memory and reminders, for the ones after. */
    const doneThisTurn: string[] = [];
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
    let commands = parseMacCommands(content, apps(), { recent: recent?.target });
    // 4 Dec: "Can you do it again then?" ran nothing, and she said "Safari's open again".
    const repeated = commands.some((command) => command.kind === "repeat") ? (fresh(lastActions.get(thread.id))?.actions ?? []) : [];
    if (commands.some((command) => command.kind === "repeat") && !repeated.length) commands = [];
    const actions = repeated.length ? repeated : commands.flatMap((command) => commandAction(command) ?? []);
    const missing = commands.flatMap((command) => (command.kind === "missing_app" ? [command.name] : []));
    const macCommand = commands.length ? { actions, missing, carriedOut: client === "macos", windowControl } : undefined;
    /** The first of the page's drawer panels opened this turn: the others are tabs beside it, so they don't switch it. */
    let railOpened: string | null = null;
    /** This turn's app and window actions, the hub's and hers. */
    const turnActions: MacAction[] = [];
    const emitTurn: TurnEmit = (event, data) => {
      if (event === "action") {
        const action = data as AppActionEvent;
        if (action.type === "open" && RAIL_VIEWS.has(action.view)) {
          // 4 Dec: "open my reminders and my memories" ended on Memory; they wanted Reminders.
          if (railOpened && railOpened !== action.view) return;
          railOpened = action.view;
        }
        if (action.type !== "open") {
          turnActions.push(action);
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
    const turn = (speaker: AgentRecord, arrival?: Arrival) =>
      speakerTurn({
        macCommand,
        apps,
        recentMac: Boolean(recent),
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
      for (const action of macCommand?.carriedOut ? macCommand.actions : []) {
        emitTurn("action", action);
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
      if (answered.accepted.length || answered.rejected.length) emit("memory", answered);
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      // Capella warms up when the owner talks to her or hands her a job.
      const warmCapella = () => db.memory.friendship.bump(localDay(new Date(), zone), FRIENDSHIP_DAILY_CAP);
      const together = called.map((id) => requireAgent(agents, id).shortName);
      let before = previousAgent;
      for (const [index, speaker] of speakers.entries()) {
        if (index > 0) putOnStage(before, speaker);
        const action = await turn(speaker, arrivalFor(index, speaker, before, previousAgent, together));
        if (speaker.id === "capella" || (action?.type === "summon" && action.agentId === "capella")) warmCapella();
        // A summoned companion walks on and speaks once, so two companions
        // can't pass the stage back and forth.
        if (action?.type === "summon") {
          await turn(requireAgent(agents, action.agentId), { from: speaker, reason: action.reason });
        }
        before = speaker;
      }
      // Only straight after: "do it again" after a joke isn't about apps.
      if (turnActions.length) {
        if (lastActions.size > 200) for (const [id, seen] of lastActions) if (!fresh(seen)) lastActions.delete(id);
        lastActions.set(thread.id, { actions: [...turnActions], at: Date.now() });
      } else lastActions.delete(thread.id);
    } catch (error) {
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
