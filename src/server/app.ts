import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { z } from "zod";
import {
  AGENT_IDS,
  arrivalNote,
  isAgentId,
  isVoiceLocale,
  listAgents,
  normalizeVoiceLocale,
  parseHandoffDirective,
  requireAgent,
  speechCacheKey,
  stripHandoffFromSentences,
  systemPromptFor,
  voiceFor,
  type AgentId,
  type AgentRecord,
  type HandoffAction,
  type VoiceLocale,
} from "./agents.ts";
import type { Config } from "./config.ts";
import { presenceFor } from "./clock.ts";
import type { Db, Message } from "./db.ts";
import { parseReply } from "./emotion.ts";
import { designFor, segmentsFor } from "./delivery.ts";
import { createDirectiveGate } from "./directive-gate.ts";
import { syncNotes } from "./notes.ts";
import { addressedAgents, addressesEveryone } from "./address.ts";
import { clipReady, createLiveSpeech, followClip } from "./live-speech.ts";
import {
  FRIENDSHIP_DAILY_CAP,
  friendshipLevel,
  isMostlyJapanese,
  localDay,
  replyLanguage,
  turnContext,
} from "./turn-context.ts";
import { createSpeechReader, displayText, type SpokenSentence } from "./sentences.ts";
import type { createSpeechCache } from "./speech-cache.ts";
import { getSpeechError, type StreamStart } from "./voice.ts";
import type { createAnthropic } from "./anthropic.ts";
import type { createVoice } from "./voice.ts";
import {
  estimateLlmUsd,
  printUsage,
  summarizeDaily,
  type UsageEventInput,
  type UsageKind,
} from "./usage.ts";

const threadBody = z.object({ title: z.string().optional() });
const sessionBody = z
  .object({
    longSession: z.boolean().optional(),
    voiceLocale: z.enum(["en", "jp"]).optional(),
  })
  .refine((value) => value.longSession !== undefined || value.voiceLocale !== undefined, {
    message: "longSession or voiceLocale required",
  });
const handoffBody = z.object({
  agentId: z.string().trim().min(1),
  reason: z.string().trim().max(200).optional(),
});
const messageBody = z.object({
  content: z.string().trim().min(1).max(20_000),
  /** Speak the reply while it streams. */
  speak: z.boolean().optional(),
});
/** A cast name tag a reply opened with ("[Ellie] …"); never shown or saved. */
const LEAD_NAME_TAG =
  /^\s*(?:\[(?:nef|nefarith|yuri|capella|ellie|amethyst|amy|sonora|sunny)(?: said)?\]|#{1,3}\s*(?:nef|nefarith|yuri|capella|ellie|amethyst|amy|sonora|sunny)\b[^\n]*\n|\*\*(?:nef|nefarith|yuri|capella|ellie|amethyst|amy|sonora|sunny):?\*\*:?|(?:nef|nefarith|yuri|capella|ellie|amethyst|amy|sonora|sunny):)\s*/i;

const memoryBody = z.object({ content: z.string().trim().min(1).max(500) });

const speakBody = z.object({
  messageId: z.string().optional(),
  voiceLocale: z.enum(["en", "jp"]).optional(),
});
const usageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).optional(),
  kind: z.enum(["llm", "tts", "handoff", "stt", "error", "info"]).optional(),
});

type Deps = {
  cfg: Config;
  db: Db;
  anthropic: ReturnType<typeof createAnthropic>;
  voice: ReturnType<typeof createVoice>;
  speechCache: ReturnType<typeof createSpeechCache>;
  agents: Map<AgentId, AgentRecord>;
};

function forClient(message: Message) {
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

function hubPresence(agents: Map<AgentId, AgentRecord>) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const cue = presenceFor(new Date(), zone);
  // Each companion's own idle line for this time of day.
  const lines = Object.fromEntries([...agents.values()].map((agent) => [agent.id, agent.idleLines[cue.slot]]));
  return { slot: cue.slot, emotion: cue.emotion, line: cue.line, lines };
}

function writeSse(reply: FastifyReply, event: string, data: unknown) {
  if (reply.raw.writableEnded || reply.raw.destroyed) return;
  reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export async function createApp(deps: Deps): Promise<FastifyInstance> {
  const { cfg, db, anthropic, voice, speechCache, agents } = deps;
  const liveSpeech = createLiveSpeech();
  const app = Fastify({ logger: false });

  function activeAgentFor(threadAgentId: string): AgentRecord {
    try {
      return requireAgent(agents, threadAgentId);
    } catch {
      return requireAgent(agents, "nef");
    }
  }

  function agentForMessage(message: Message): AgentRecord {
    if (message.agent_id && isAgentId(message.agent_id)) {
      return activeAgentFor(message.agent_id);
    }
    return requireAgent(agents, "nef");
  }

  function localeForThread(thread: { voice_locale?: string | null }): VoiceLocale {
    return normalizeVoiceLocale(thread.voice_locale);
  }

  /**
   * Speech for one reply: the speaker's voice, with each sentence's mood.
   * The spoken language follows the reply text, not the toggle, so an English
   * reply never goes to a Japanese voice.
   */
  function speechJob(message: Pick<Message, "id" | "content" | "sentences">, agent: AgentRecord, _locale: VoiceLocale) {
    const locale: VoiceLocale = isMostlyJapanese(message.content) ? "jp" : "en";
    const profile = voiceFor(agent, locale);
    const segments = segmentsFor(agent, locale, profile, message.content, message.sentences);
    return {
      profile,
      locale,
      // A changed voice description must not replay audio cached for the old one.
      key: `${speechCacheKey(message.id, profile, cfg.speech)}:${createHash("sha1").update(`${agent.design.base}|${agent.design.pitchHz}`).digest("hex").slice(0, 8)}`,
      speak: (input: string) =>
        voice.speak(input, profile.voiceId, profile.voiceLang, profile.speed, segments, designFor(agent)),
      stream: (input: string, onStart: (start: StreamStart) => void, onChunk: (chunk: Buffer) => void) =>
        voice.speakStream(
          input,
          profile.voiceId,
          profile.voiceLang,
          profile.speed,
          segments,
          designFor(agent),
          onStart,
          onChunk,
        ),
    };
  }

  function prepareSpeech(
    message: Pick<Message, "id" | "content" | "sentences">,
    agent: AgentRecord,
    locale: VoiceLocale,
  ): void {
    const job = speechJob(message, agent, locale);
    speechCache.prepare(job.key, message.content, job.speak);
  }

  function logUsage(
    partial: Omit<UsageEventInput, "id" | "created_at" | "ok"> & { ok?: boolean },
  ): UsageEventInput {
    const event: UsageEventInput = {
      id: randomUUID(),
      created_at: new Date().toISOString(),
      kind: partial.kind,
      thread_id: partial.thread_id,
      message_id: partial.message_id,
      agent_id: partial.agent_id,
      provider: partial.provider,
      model: partial.model,
      ok: partial.ok === false ? 0 : 1,
      latency_ms: partial.latency_ms,
      ttft_ms: partial.ttft_ms,
      input_tokens: partial.input_tokens,
      output_tokens: partial.output_tokens,
      chars: partial.chars,
      detail: partial.detail,
      meta: partial.meta,
    };
    db.addUsageEvent(event);
    printUsage(event);
    return event;
  }

  app.get("/api/health", async () => {
    const [model, voiceHealth] = await Promise.all([anthropic.health(), voice.health()]);
    return {
      ok: true,
      model,
      voice: voiceHealth,
      presence: hubPresence(agents),
      agents: listAgents(agents).map((agent) => agent.id),
    };
  });

  app.get("/api/agents", async () => {
    return { agents: listAgents(agents) };
  });

  app.get("/api/usage/events", async (request) => {
    const parsed = usageQuery.safeParse(request.query ?? {});
    const limit = parsed.success ? parsed.data.limit : 100;
    const kind = (parsed.success ? parsed.data.kind : undefined) as UsageKind | undefined;
    const events = db.listUsageEvents({ limit, kind: kind ?? null });
    return {
      events: events.map((event) => ({
        ...event,
        estimatedUsd: estimateLlmUsd(event.model, event.input_tokens, event.output_tokens),
      })),
    };
  });

  app.get("/api/usage/daily", async () => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const events = db.listUsageEvents({ limit: 500, since: start.toISOString() });
    return {
      day: start.toISOString().slice(0, 10),
      summary: summarizeDaily(events),
      events: events.slice(0, 80).map((event) => ({
        ...event,
        estimatedUsd: estimateLlmUsd(event.model, event.input_tokens, event.output_tokens),
      })),
    };
  });

  app.get("/api/threads", async () => {
    return { threads: db.listThreads() };
  });

  app.post("/api/threads", async (request, reply) => {
    const parsed = threadBody.safeParse(request.body ?? {});
    const rawTitle = parsed.success ? parsed.data.title?.trim() : "";
    const title = rawTitle ? rawTitle.slice(0, 80) : "New chat";
    const now = new Date().toISOString();
    const thread = db.createThread(randomUUID(), title, now, "nef");
    return reply.code(201).send({ thread });
  });

  app.get("/api/threads/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const thread = db.getThread(id);
    if (!thread) return reply.code(404).send({ error: "Thread not found" });
    return { thread, messages: db.listMessages(thread.id).map(forClient) };
  });

  app.patch("/api/threads/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const thread = db.getThread(id);
    if (!thread) return reply.code(404).send({ error: "Thread not found" });
    const parsed = sessionBody.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "longSession or voiceLocale required" });
    }
    const now = new Date().toISOString();
    let updated = thread;
    if (parsed.data.longSession !== undefined) {
      updated = db.setLongSession(thread.id, parsed.data.longSession, now) ?? updated;
    }
    if (parsed.data.voiceLocale !== undefined) {
      updated = db.setVoiceLocale(thread.id, parsed.data.voiceLocale, now) ?? updated;
    }
    return { thread: updated };
  });

  app.post("/api/threads/:id/handoff", async (request, reply) => {
    const { id } = request.params as { id: string };
    const thread = db.getThread(id);
    if (!thread) return reply.code(404).send({ error: "Thread not found" });
    const parsed = handoffBody.safeParse(request.body ?? {});
    if (!parsed.success || !isAgentId(parsed.data.agentId)) {
      return reply.code(400).send({ error: "agentId must be a known companion" });
    }
    const agent = requireAgent(agents, parsed.data.agentId);
    const fromAgent = thread.active_agent_id;
    const updated = db.setActiveAgent(thread.id, agent.id, new Date().toISOString());
    const reason = parsed.data.reason ?? "owner cast strip";
    logUsage({
      kind: "handoff",
      thread_id: thread.id,
      message_id: null,
      agent_id: agent.id,
      provider: "hub",
      model: null,
      latency_ms: null,
      ttft_ms: null,
      input_tokens: null,
      output_tokens: null,
      chars: null,
      detail: `${fromAgent} → ${agent.id}: ${reason}`,
      meta: JSON.stringify({ from: fromAgent, to: agent.id, source: "owner" }),
    });
    return {
      thread: updated,
      agent: {
        id: agent.id,
        displayName: agent.displayName,
        shortName: agent.shortName,
        accent: agent.accent,
        file: agent.vrmFile,
      },
      reason: parsed.data.reason ?? null,
    };
  });

  app.post("/api/threads/:id/messages", async (request, reply) => {
    const { id } = request.params as { id: string };
    const thread = db.getThread(id);
    if (!thread) return reply.code(404).send({ error: "Thread not found" });

    const parsed = messageBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "content required" });
    const content = parsed.data.content;
    const speakLive = parsed.data.speak === true;
    const previousAgent = activeAgentFor(thread.active_agent_id);
    // Calling companions by name brings them on stage, in the order named.
    // Talking to the whole cast brings everyone in, whoever is on stage first.
    const everyone = addressesEveryone(content);
    const named = addressedAgents(content);
    const called = everyone
      ? [previousAgent.id, ...named, ...AGENT_IDS].filter((id, i, all) => all.indexOf(id) === i)
      : named.slice(0, 3);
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
    const userMessage: Message = {
      id: randomUUID(),
      thread_id: thread.id,
      role: "user",
      content,
      emotion: null,
      model: null,
      sentences: null,
      agent_id: null,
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

    const voiceLocale = localeForThread(thread);
    const names = Object.fromEntries([...agents.values()].map((a) => [a.id, a.shortName]));

    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    });

    /** One model turn by `speaker`. Resolves to the handoff it asked for, if any. */
    const runTurn = async (
      speaker: AgentRecord,
      arrival?: {
        from: AgentRecord;
        reason: string;
        calledByOwner?: boolean;
        /** Everyone the owner asked at once, in order. */
        together?: string[];
        /** This speaker answers first among several asked. */
        first?: boolean;
      },
    ): Promise<HandoffAction | null> => {
      const history = db.listMessages(thread.id);
      const useDeep = Boolean(thread.long_session) || speaker.modelTier === "deep";
      let assembled = "";
      let finished = false;
      let turnAction: HandoffAction | null = null;
      const reader = createSpeechReader();
      const gate = createDirectiveGate();
      const speechId = randomUUID();
      // Each finished sentence goes to the voice while the rest is still streaming.
      const live = speakLive
        ? liveSpeech.start(
            speechId,
            (text, emotion, onStart, onChunk) => {
              const job = speechJob(
                { id: speechId, content: text, sentences: JSON.stringify([{ text, emotion }]) },
                speaker,
                voiceLocale,
              );
              return job.stream(text, onStart, onChunk);
            },
            (clip) =>
              logUsage({
                kind: "tts",
                thread_id: thread.id,
                message_id: null,
                agent_id: speaker.id,
                provider: cfg.speech,
                model: clip.result?.voiceId ?? null,
                latency_ms: clip.result?.wallMs ?? null,
                ttft_ms: null,
                input_tokens: null,
                output_tokens: null,
                chars: clip.text.length,
                detail: `live clip voice=${clip.result?.voiceId ?? "?"} ${clip.emotion}`,
                meta: JSON.stringify({ speechId, live: true }),
              }),
          )
        : null;

      const emitStep = (step: ReturnType<typeof reader.push>) => {
        if (step.displayDelta) writeSse(reply, "delta", { text: step.displayDelta });
        for (const sentence of step.sentences) {
          writeSse(reply, "sentence", sentence);
          live?.push(sentence);
        }
      };

      const persistAssistant = (
        visibleText: string,
        allSentences: SpokenSentence[],
        model: string,
        timing?: {
          latencyMs: number | null;
          ttftMs: number | null;
          inputTokens: number | null;
          outputTokens: number | null;
          cacheReadTokens?: number | null;
          cacheWriteTokens?: number | null;
          thinking?: string;
          ok?: boolean;
          errorDetail?: string;
        },
      ) => {
        // The gate kept the directive out of the visible text; read it from the raw stream.
        const parsed = parseHandoffDirective(gate.raw());
        // Keep the reply's own line breaks for reading; fall back to the spoken text.
        const cleanText =
          displayText(parsed.cleanText.replace(LEAD_NAME_TAG, "")) || parseHandoffDirective(visibleText).cleanText;
        // A companion can't summon herself; treat that as no handoff.
        const action =
          (parsed.action?.type === "summon" && parsed.action.agentId === speaker.id) ||
          // The owner just picked this companion; she doesn't walk off in the same breath.
          (parsed.action?.type === "hand_back" && arrival?.calledByOwner)
            ? null
            : parsed.action;
        turnAction = action;
        const sentences = stripHandoffFromSentences(allSentences, parsed.action);
        const emotion = sentences.at(-1)?.emotion ?? parseReply(cleanText).emotion;
        const currentAgentId = db.getThread(thread.id)?.active_agent_id ?? speaker.id;
        let nextAgentId: AgentId = speaker.id;
        if (action?.type === "summon") nextAgentId = action.agentId;
        if (action?.type === "hand_back") nextAgentId = "nef";
        if (nextAgentId !== currentAgentId) {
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
          id: randomUUID(),
          thread_id: thread.id,
          role: "assistant",
          content: cleanText,
          emotion,
          model,
          sentences: JSON.stringify(sentences),
          agent_id: speaker.id,
          created_at: new Date().toISOString(),
        };
        db.addMessage(assistant);
        db.touchThread(thread.id, assistant.created_at);
        live?.finish();
        if (live) liveSpeech.alias(assistant.id, speechId);
        // Live clips already cover this reply; don't render it a second time.
        else prepareSpeech(assistant, speaker, voiceLocale);
        const remembered = parsed.remember.map((fact) =>
          db.memory.add({
            content: fact,
            agentId: speaker.id,
            threadId: thread.id,
            now: assistant.created_at,
          }),
        );
        for (const memory of remembered) {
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
            detail: `remembered: ${memory.content}`,
            meta: JSON.stringify({ memoryId: memory.id }),
          });
        }
        const est = estimateLlmUsd(model, timing?.inputTokens, timing?.outputTokens, {
          read: timing?.cacheReadTokens,
          write: timing?.cacheWriteTokens,
        });
        logUsage({
          kind: timing?.ok === false ? "error" : "llm",
          thread_id: thread.id,
          message_id: assistant.id,
          agent_id: speaker.id,
          provider: "anthropic",
          model,
          ok: timing?.ok !== false,
          latency_ms: timing?.latencyMs ?? null,
          ttft_ms: timing?.ttftMs ?? null,
          input_tokens: timing?.inputTokens ?? null,
          output_tokens: timing?.outputTokens ?? null,
          chars: cleanText.length,
          detail:
            timing?.errorDetail ||
            `${arrival ? "intro" : "reply"} ${cleanText.length} chars` +
              (est != null ? ` ~$${est.toFixed(5)}` : ""),
          meta: JSON.stringify({
            emotion,
            handoff: action,
            estimatedUsd: est,
            arrival: arrival ? { from: arrival.from.id, reason: arrival.reason } : null,
            thinking: timing?.thinking ?? null,
            cacheReadTokens: timing?.cacheReadTokens ?? null,
            cacheWriteTokens: timing?.cacheWriteTokens ?? null,
          }),
        });
        writeSse(reply, "done", {
          ...forClient(assistant),
          handoff: action,
          remembered: remembered.map((memory) => ({ id: memory.id, content: memory.content })),
          activeAgentId: db.getThread(thread.id)?.active_agent_id ?? nextAgentId,
          usage: {
            latencyMs: timing?.latencyMs ?? null,
            ttftMs: timing?.ttftMs ?? null,
            inputTokens: timing?.inputTokens ?? null,
            outputTokens: timing?.outputTokens ?? null,
            estimatedUsd: est,
          },
        });
      };

      writeSse(reply, "agent", {
        id: speaker.id,
        displayName: speaker.displayName,
        shortName: speaker.shortName,
        arriving: Boolean(arrival),
        speechId: live ? speechId : null,
      });
      const recallText = content;
      try {
        syncNotes(cfg.root, cfg.notesDir, db.memory);
      } catch (error) {
        app.log.warn({ err: error }, "notes sync failed");
      }
      const trailing = turnContext({
        speakerId: speaker.id,
        language: replyLanguage(voiceLocale, content),
        arrival: arrival ? arrivalNote(arrival.from, arrival.reason, arrival.calledByOwner, arrival.together, speaker, arrival.first) : undefined,
        memories: db.memory.recall(recallText),
        notes: db.memory.notes.search(recallText),
        friendshipPoints: speaker.id === "capella" ? db.memory.friendship.get().points : undefined,
      });
      await anthropic.streamReply({
        system: systemPromptFor(speaker, voiceLocale, agents),
        trailingContext: trailing,
        history,
        longSession: useDeep,
        speaker: { id: speaker.id, names },
        handlers: {
          onText: (delta) => {
            assembled += delta;
            const shown = gate.push(delta);
            if (shown) emitStep(reader.push(shown));
          },
          onDone: ({ model, latencyMs, ttftMs, inputTokens, outputTokens, ...extra }) => {
            finished = true;
            const rest = gate.finish();
            if (rest) emitStep(reader.push(rest));
            const final = reader.finish();
            emitStep(final);
            persistAssistant(final.text, final.allSentences, model, {
              latencyMs,
              ttftMs,
              inputTokens,
              outputTokens,
              cacheReadTokens: extra.cacheReadTokens,
              cacheWriteTokens: extra.cacheWriteTokens,
              thinking: extra.thinking,
            });
          },
          onError: (error, timing) => {
            finished = true;
            logUsage({
              kind: "error",
              thread_id: thread.id,
              message_id: null,
              agent_id: speaker.id,
              provider: "anthropic",
              model: useDeep ? cfg.modelDeep : cfg.modelFast,
              ok: false,
              latency_ms: timing?.latencyMs ?? null,
              ttft_ms: timing?.ttftMs ?? null,
              input_tokens: null,
              output_tokens: null,
              chars: null,
              detail: error.message,
              meta: null,
            });
            writeSse(reply, "error", { error: error.message });
            live?.finish();
          },
        },
      });

      if (!finished && assembled) {
        const fallback = parseReply(parseHandoffDirective(assembled).cleanText);
        persistAssistant(fallback.text, fallback.sentences, useDeep ? cfg.modelDeep : cfg.modelFast);
      }
      live?.finish();
      return turnAction;
    };

    try {
      writeSse(reply, "user", userMessage);
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      // Capella warms up when the owner talks to her or hands her a job.
      const warmCapella = () => db.memory.friendship.bump(localDay(new Date(), zone), FRIENDSHIP_DAILY_CAP);
      const names = called.map((id) => requireAgent(agents, id).shortName);
      const speakers = called.length ? called.map((id) => requireAgent(agents, id)) : [agent];
      let before = previousAgent;
      for (const [index, speaker] of speakers.entries()) {
        if (index > 0) putOnStage(before, speaker);
        const arrival =
          index > 0
            ? { from: before, reason: "asked together", calledByOwner: true, together: names }
            : speaker.id !== previousAgent.id
              ? {
                  from: previousAgent,
                  reason: "called by name",
                  calledByOwner: true,
                  together: names.length > 1 ? names : undefined,
                  first: names.length > 1,
                }
              : names.length > 1
                ? { from: previousAgent, reason: "asked together", calledByOwner: true, together: names, first: true }
                : undefined;
        const action = await runTurn(speaker, arrival);
        if (speaker.id === "capella" || (action?.type === "summon" && action.agentId === "capella")) warmCapella();
        // A summoned companion walks on and speaks once, so two companions
        // can't pass the stage back and forth.
        if (action?.type === "summon") {
          await runTurn(requireAgent(agents, action.agentId), { from: speaker, reason: action.reason });
        }
        before = speaker;
      }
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
      writeSse(reply, "error", { error: message });
    } finally {
      if (!reply.raw.writableEnded) reply.raw.end();
    }
  });

  /**
   * One live clip of a reply, streamed as it renders: raw 16-bit PCM
   * (audio/pcm, rate in x-nef-sample-rate) or a whole file for cloud voices.
   * 204 once the reply has no more clips.
   */
  app.get("/api/speech/:id/:index", async (request, reply) => {
    const { id, index } = request.params as { id: string; index: string };
    const n = Number(index);
    if (!Number.isInteger(n) || n < 0) return reply.code(400).send({ error: "Bad clip index" });
    const clip = await liveSpeech.get(id, n);
    if (clip === undefined) return reply.code(404).send({ error: "No live speech for this reply" });
    if (clip === null) return reply.code(204).send();
    await clipReady(clip);
    if (!clip.format) {
      return reply.code(502).header("x-nef-clip-failed", "1").send({ error: clip.error ?? "Voice failed" });
    }
    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": clip.format.contentType,
      "cache-control": "no-store",
      "x-nef-sample-rate": String(clip.format.sampleRate ?? ""),
      "x-nef-emotion": clip.emotion,
      // Shown as the dialogue line while this clip plays; encoded for Japanese.
      "x-nef-clip-text": encodeURIComponent(clip.text),
    });
    try {
      for await (const chunk of followClip(clip)) {
        if (reply.raw.destroyed) break;
        reply.raw.write(chunk);
      }
    } catch {
      // The clip failed part-way; end what was sent.
    } finally {
      if (!reply.raw.writableEnded) reply.raw.end();
    }
  });

  app.get("/api/memories", async () => ({ memories: db.memory.list() }));

  app.post("/api/memories", async (request, reply) => {
    const parsed = memoryBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "content required" });
    const memory = db.memory.add({ content: parsed.data.content, agentId: null, now: new Date().toISOString() });
    return reply.code(201).send({ memory });
  });

  app.delete("/api/memories/:id", async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id) || !db.memory.remove(id)) {
      return reply.code(404).send({ error: "Memory not found" });
    }
    return { ok: true };
  });

  const friendshipView = () => {
    const state = db.memory.friendship.get();
    const level = friendshipLevel(state.points);
    return { points: state.points, level: level.name, next: level.next, dailyCap: FRIENDSHIP_DAILY_CAP };
  };

  app.get("/api/friendship", async () => ({ capella: friendshipView() }));

  app.post("/api/friendship/reset", async () => {
    db.memory.friendship.reset();
    return { capella: friendshipView() };
  });

  app.get("/api/messages/:id/speech", async (request, reply) => {
    const { id } = request.params as { id: string };
    const message = db.getMessage(id);
    if (!message || message.role !== "assistant") {
      return reply.code(404).send({ error: "Assistant message not found" });
    }
    const thread = db.getThread(message.thread_id);
    const locale = localeForThread(thread ?? { voice_locale: "en" });
    const job = speechJob(message, agentForMessage(message), locale);
    return {
      messageId: message.id,
      locale,
      voiceId: job.profile.voiceId,
      ...speechCache.status(job.key),
    };
  });

  app.post("/api/messages/:id/prepare-speech", async (request, reply) => {
    const { id } = request.params as { id: string };
    const message = db.getMessage(id);
    if (!message || message.role !== "assistant") {
      return reply.code(404).send({ error: "Assistant message not found" });
    }
    const thread = db.getThread(message.thread_id);
    const locale = localeForThread(thread ?? { voice_locale: "en" });
    const agent = agentForMessage(message);
    const profile = voiceFor(agent, locale);
    // Live clips already exist for replies spoken as they streamed.
    if (!liveSpeech.has(message.id)) prepareSpeech(message, agent, locale);
    return {
      messageId: message.id,
      locale,
      voiceId: profile.voiceId,
      ...speechCache.status(speechJob(message, agent, locale).key),
    };
  });

  app.post("/api/threads/:id/speak", async (request, reply) => {
    const { id } = request.params as { id: string };
    const thread = db.getThread(id);
    if (!thread) return reply.code(404).send({ error: "Thread not found" });

    const parsed = speakBody.safeParse(request.body ?? {});
    const messageId = parsed.success ? parsed.data.messageId ?? "" : "";
    const message = messageId ? db.getMessage(messageId) : db.lastAssistantMessage(thread.id);
    if (!message || message.thread_id !== thread.id || message.role !== "assistant") {
      return reply.code(404).send({ error: "No assistant reply to say yet" });
    }

    const locale =
      parsed.success && parsed.data.voiceLocale && isVoiceLocale(parsed.data.voiceLocale)
        ? parsed.data.voiceLocale
        : localeForThread(thread);
    const speaker = agentForMessage(message);
    const job = speechJob(message, speaker, locale);
    const profile = job.profile;
    try {
      const spoken = await speechCache.getOrSpeak(job.key, message.content, job.speak);
      logUsage({
        kind: "tts",
        thread_id: thread.id,
        message_id: message.id,
        agent_id: speaker.id,
        provider: cfg.speech,
        model: spoken.voiceId,
        latency_ms: spoken.wallMs,
        ttft_ms: null,
        input_tokens: null,
        output_tokens: null,
        chars: spoken.chars,
        detail: `cache=${spoken.cache} voice=${spoken.voiceId} locale=${job.locale} speed=${profile.speed}`,
        meta: JSON.stringify({
          cache: spoken.cache,
          contentType: spoken.contentType,
          locale: job.locale,
          speed: profile.speed,
        }),
      });
      return reply
        .header("content-type", spoken.contentType)
        .header("x-nef-speech-ms", String(spoken.wallMs))
        .header("x-nef-message-id", message.id)
        .header("x-nef-voice-id", spoken.voiceId)
        .header("x-nef-agent-id", speaker.id)
        .header("x-nef-voice-locale", job.locale)
        .header("x-nef-voice-speed", String(profile.speed))
        .header("x-nef-speech-cache", spoken.cache)
        .header("cache-control", "no-store")
        .send(spoken.audio);
    } catch (error) {
      const mapped = getSpeechError(error);
      logUsage({
        kind: "error",
        thread_id: thread.id,
        message_id: message.id,
        agent_id: speaker.id,
        provider: cfg.speech,
        model: profile.voiceId,
        ok: false,
        latency_ms: null,
        ttft_ms: null,
        input_tokens: null,
        output_tokens: null,
        chars: message.content.length,
        detail: mapped.message,
        meta: JSON.stringify({ status: mapped.status, locale, speed: profile.speed }),
      });
      const status = [400, 502, 503, 500].includes(mapped.status) ? mapped.status : 502;
      return reply.code(status).send({ error: mapped.message });
    }
  });

  if (existsSync(cfg.vrmDir)) {
    await app.register(fastifyStatic, {
      root: cfg.vrmDir,
      prefix: "/vrm/",
      decorateReply: false,
      setHeaders(reply) {
        reply.header("cache-control", "no-store");
      },
    });
  }

  if (existsSync(resolve(cfg.webDir, "index.html"))) {
    await app.register(fastifyStatic, { root: cfg.webDir });
  }

  return app;
}
