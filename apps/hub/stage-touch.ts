import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { isAgentId, requireAgent, type AgentId, type AgentRecord, type VoiceLocale } from "./agents.ts";
import { getSpeechError } from "./voice.ts";
import type { createSpeechCache } from "./speech-cache.ts";
import type { SpeechJobs } from "./speech-job.ts";
import { TOUCH_KINDS, TOUCH_LEVELS, TOUCH_LINES, type TouchKind, type TouchLine } from "./stage-touch-lines.ts";
import { createTouchPrerender, type PrerenderDeps } from "./touch-prerender.ts";

/**
 * Touching a companion on stage: a tap on her head, face, arm, chest or
 * stomach, a rub on her head, or dragging her. The stage works out what was
 * touched and how often (apps/web/src/stageTouch.ts) and shows her face at
 * once; this picks her line for it from a fixed table (stage-touch-lines.ts),
 * no model call, and speaks it in her voice through the same speech cache as
 * replies, so the second time a line comes up it plays at once.
 *
 * Nothing here is saved to a chat. Both routes are GET with everything in the
 * path, because the iPhone's stage page reaches the hub through a file handler
 * that forwards only GETs and only the path (apps/ios StageFiles.swift).
 */

export { TOUCH_KINDS, type TouchKind } from "./stage-touch-lines.ts";

export function isTouchKind(value: unknown): value is TouchKind {
  return typeof value === "string" && (TOUCH_KINDS as readonly string[]).includes(value);
}

/** Levels run 1..TOUCH_LEVELS[kind]; anything above is the top level. */
export function touchLevel(kind: TouchKind, raw: unknown): number | null {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return null;
  return Math.min(n, TOUCH_LEVELS[kind]);
}

export function touchLines(agentId: AgentId, kind: TouchKind, level: number): readonly TouchLine[] {
  return TOUCH_LINES[agentId][kind][level - 1] ?? [];
}

/**
 * Picks lines so the same one never comes twice in a row and every line in a
 * set comes up before any repeats (a shuffled bag per companion, kind, level
 * and language). `peek` tells which comes next, so its voice can be rendered
 * before it's needed.
 */
export class TouchLinePicker {
  private readonly bags = new Map<string, number[]>();
  private readonly last = new Map<string, number>();

  constructor(private readonly random: () => number = Math.random) {}

  private bag(key: string, size: number): number[] {
    let bag = this.bags.get(key);
    if (!bag || !bag.length) {
      bag = Array.from({ length: size }, (_, i) => i);
      for (let i = bag.length - 1; i > 0; i -= 1) {
        const j = Math.floor(this.random() * (i + 1));
        [bag[i], bag[j]] = [bag[j]!, bag[i]!];
      }
      // A fresh bag never starts with the line that ended the last one.
      const previous = this.last.get(key);
      if (bag.length > 1 && bag[0] === previous) [bag[0], bag[1]] = [bag[1]!, bag[0]!];
      this.bags.set(key, bag);
    }
    return bag;
  }

  peek(key: string, size: number): number {
    return size > 0 ? this.bag(key, size)[0]! : -1;
  }

  next(key: string, size: number): number {
    if (size <= 0) return -1;
    const index = this.bag(key, size).shift()!;
    this.last.set(key, index);
    return index;
  }
}

/**
 * One line's clip: everything needed to say it again, in a path segment. Her
 * voice is her plain one (no mood delivery): the words carry the reaction, and
 * one clip per line means a line rendered ahead is the one that plays.
 */
export type TouchClip = { agentId: AgentId; kind: TouchKind; level: number; index: number; locale: VoiceLocale };

export function touchClipId(clip: TouchClip): string {
  return [clip.agentId, clip.kind, clip.level, clip.index, clip.locale].join(".");
}

export function parseTouchClipId(id: string): TouchClip | null {
  const parts = id.split(".");
  if (parts.length !== 5) return null;
  const [agentId, kind, rawLevel, rawIndex, locale] = parts as [string, string, string, string, string];
  if (!isAgentId(agentId) || !isTouchKind(kind) || (locale !== "en" && locale !== "jp")) return null;
  const level = touchLevel(kind, rawLevel);
  const index = Number(rawIndex);
  if (level === null || String(level) !== rawLevel || !Number.isInteger(index) || index < 0) return null;
  if (index >= touchLines(agentId, kind, level).length) return null;
  return { agentId, kind, level, index, locale };
}

/**
 * What became of a touch line on the device: it played, it was skipped on
 * purpose (she was mid-reply), or it failed. The page or the app reports it
 * (`POST /api/stage/touch-result`), so the hub's log shows every line's fate.
 */
export const TOUCH_OUTCOMES = ["played", "skipped", "failed"] as const;
export type TouchOutcome = (typeof TOUCH_OUTCOMES)[number];

const TouchResultBody = z.object({
  /** The clip id or its path; absent when no line was fetched. */
  clip: z.string().max(200).optional(),
  outcome: z.enum(TOUCH_OUTCOMES),
  reason: z.string().max(120).optional(),
  /** Who decided: the stage page, or the app's own player. */
  via: z.enum(["page", "app"]).optional(),
  /** From the touch to the result, ms. */
  ms: z.number().int().min(0).max(600_000).optional(),
});

export type TouchResult = z.infer<typeof TouchResultBody> & { at: number; from: "phone" | "mac" };

/** Kept for `GET /api/stage/touch-results`, newest last. */
const RESULTS_KEPT = 500;

const fromOf = (request: FastifyRequest): "phone" | "mac" => (request.device?.id ? "phone" : "mac");

export type StageTouchDeps = {
  agents: Map<AgentId, AgentRecord>;
  speech: SpeechJobs;
  speechCache: ReturnType<typeof createSpeechCache>;
  /** The house's reply language, for a stage that doesn't know which to speak ("auto"). */
  houseLocale: () => VoiceLocale;
  random?: () => number;
  /**
   * Render every house-language line ahead while the hub is idle (touch-prerender.ts). Only with a
   * disk cache, so the work survives restarts. Absent in tests and when the cache is memory-only.
   */
  prerender?: Pick<PrerenderDeps, "engine" | "loadedModel" | "idle" | "room" | "log">;
};

export function registerStageTouchRoutes(app: FastifyInstance, deps: StageTouchDeps) {
  const picker = new TouchLinePicker(deps.random);
  /** Renders queued ahead of need run one at a time, so they never crowd out a reply's voice. */
  let ahead: Promise<unknown> = Promise.resolve();
  const warmed = new Set<string>();

  function job(clip: TouchClip, background?: { signal: AbortSignal }) {
    const agent = requireAgent(deps.agents, clip.agentId);
    const line = touchLines(clip.agentId, clip.kind, clip.level)[clip.index]!;
    const text = clip.locale === "jp" ? line[1] : line[0];
    const message = {
      id: `touch.${touchClipId(clip)}`,
      content: text,
      sentences: null,
      mood: null,
      mood_intensity: null,
    };
    const options = background ? { background: true, signal: background.signal } : {};
    return { text, spoken: deps.speech.speechJob(message, agent, clip.locale, options) };
  }

  /** Render a clip in the background, after anything already queued. Failures just mean a slower first play. */
  function renderAhead(clip: TouchClip) {
    const { text, spoken } = job(clip);
    if (deps.speechCache.status(spoken.key).status !== "idle") return;
    ahead = ahead.then(() => deps.speechCache.getOrSpeak(spoken.key, text, spoken.speak)).catch(() => undefined);
  }

  function bagKey(agentId: AgentId, kind: TouchKind, level: number, locale: VoiceLocale) {
    return `${agentId}.${kind}.${level}.${locale}`;
  }

  /**
   * Her first touch in a language: the next line of each first-level reaction gets its voice ready.
   * Not needed when every line is pre-rendered to disk; then it would only queue renders behind hers.
   */
  function warm(agentId: AgentId, locale: VoiceLocale) {
    const key = `${agentId}.${locale}`;
    if (prerender || warmed.has(key)) return;
    warmed.add(key);
    for (const kind of TOUCH_KINDS) {
      const size = touchLines(agentId, kind, 1).length;
      const index = picker.peek(bagKey(agentId, kind, 1, locale), size);
      if (index >= 0) renderAhead({ agentId, kind, level: 1, index, locale });
    }
  }

  const prerender = deps.prerender
    ? createTouchPrerender({
        ...deps.prerender,
        agents: [...deps.agents.keys()],
        houseLocale: deps.houseLocale,
        cached: (clip) => deps.speechCache.status(job(clip).spoken.key).status === "ready",
        render: (clip, signal) => {
          const { text, spoken } = job(clip, { signal });
          return deps.speechCache.getOrSpeak(spoken.key, text, spoken.speak);
        },
        onLive: (listener) => deps.speech.onLive(listener),
      })
    : null;
  if (prerender) {
    prerender.start();
    app.addHook("onClose", async () => prerender.stop());
  }

  app.get("/api/stage/touch/:agentId/:kind/:level/:locale", async (request, reply) => {
    const params = request.params as Record<string, string>;
    const { agentId, kind } = params;
    if (!agentId || !isAgentId(agentId)) return reply.code(400).send({ error: "agentId must be a known companion" });
    if (!isTouchKind(kind)) return reply.code(400).send({ error: `kind must be one of ${TOUCH_KINDS.join(", ")}` });
    const level = touchLevel(kind, params.level);
    if (level === null) return reply.code(400).send({ error: "level must be 1 or more" });
    const locale: VoiceLocale = params.locale === "en" || params.locale === "jp" ? params.locale : deps.houseLocale();

    const lines = touchLines(agentId, kind, level);
    const key = bagKey(agentId, kind, level, locale);
    const index = picker.next(key, lines.length);
    const line = lines[index]!;
    const clip: TouchClip = { agentId, kind, level, index, locale };
    console.log(`[stage] touch ${agentId} ${kind} ${level} line ${touchClipId(clip)} from ${fromOf(request)}`);
    // Start her voice now, ahead of anything queued: by the time the page asks for the clip it's on its way, or done.
    const now = job(clip);
    deps.speechCache.prepare(now.spoken.key, now.text, now.spoken.speak);
    // …and the line that comes next time, so a second touch plays at once.
    const following = picker.peek(key, lines.length);
    if (following >= 0 && following !== index) renderAhead({ ...clip, index: following });
    warm(agentId, locale);

    return {
      agentId,
      kind,
      level,
      locale,
      line: locale === "jp" ? line[1] : line[0],
      // The English under a Japanese line, as the dialogue box shows for replies.
      gloss: locale === "jp" ? line[0] : null,
      clip: `/api/stage/touch-clip/${touchClipId(clip)}`,
    };
  });

  app.get("/api/stage/touch-clip/:id", async (request, reply) => {
    const clip = parseTouchClipId((request.params as { id: string }).id);
    if (!clip) return reply.code(404).send({ error: "No such line" });
    const { text, spoken } = job(clip);
    const id = touchClipId(clip);
    const started = Date.now();
    // Where the voice came from, for the log: kept on disk, in memory, a render already under way, or rendered now.
    const before = deps.speechCache.status(spoken.key).status;
    const source =
      before === "ready" ? (deps.speechCache.disk?.has(spoken.key) ? "disk" : "memory") : before === "pending" ? "rendering, waited" : "rendered now";
    try {
      const result = await deps.speechCache.getOrSpeak(spoken.key, text, spoken.speak);
      console.log(`[stage] clip ${id} ${source} ${Date.now() - started}ms from ${fromOf(request)}`);
      return reply
        .header("content-type", result.contentType)
        .header("cache-control", "no-store")
        .header("x-nef-clip-text", encodeURIComponent(text))
        .header("x-nef-emotion", "default")
        .header("x-nef-speech-cache", result.cache)
        .send(result.audio);
    } catch (error) {
      const mapped = getSpeechError(error);
      console.log(`[stage] clip ${id} failed (${source}): ${mapped.message} ${Date.now() - started}ms from ${fromOf(request)}`);
      return reply.code(502).header("x-nef-clip-failed", "1").send({ error: mapped.message });
    }
  });

  const results: TouchResult[] = [];

  /** One touch line's fate on the device: logged, and kept for the touch check (tools/checks/touch-voice.mjs). */
  app.post("/api/stage/touch-result", async (request, reply) => {
    const parsed = TouchResultBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "outcome must be played, skipped or failed" });
    // Control characters (a newline, an escape) would let a report forge or garble log lines.
    const plain = (text: string | undefined) => text?.replace(/[\u0000-\u001f\u007f]/g, " ");
    const body = { ...parsed.data, reason: plain(parsed.data.reason) };
    const clip = plain(body.clip)?.replace(/^\/api\/stage\/touch-clip\//, "");
    const result: TouchResult = { ...body, clip, at: Date.now(), from: fromOf(request) };
    results.push(result);
    if (results.length > RESULTS_KEPT) results.splice(0, results.length - RESULTS_KEPT);
    const reason = body.reason ? `: ${body.reason}` : "";
    const ms = body.ms === undefined ? "" : ` ${body.ms}ms`;
    console.log(`[stage] touch result ${body.outcome}${reason} ${clip ?? "(no line)"} via ${body.via ?? "page"} from ${result.from}${ms}`);
    return { ok: true };
  });

  /** The results reported since `since` (ms since the epoch), with counts: what the touch check reads. */
  app.get("/api/stage/touch-results", async (request) => {
    const since = Number((request.query as { since?: string }).since) || 0;
    const recent = results.filter((result) => result.at >= since);
    const counts = { played: 0, skipped: 0, failed: 0 };
    for (const result of recent) counts[result.outcome] += 1;
    return { counts, results: recent };
  });
}
