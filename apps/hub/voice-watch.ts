import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { VoiceDesignRef } from "./delivery.ts";
import { voiceAuthHeaders } from "./voice-auth.ts";

/**
 * How the companions' voices are holding up, for the Mac app's Settings › Voice and the stage
 * (services/voice/voice_watch.py does the measuring):
 *
 * - GET  /api/voice/drift        live replies that went out off her pitch, per companion and language:
 *                                {available, window, voices: [{agent, lang, off, of, reasons, lastOffAt}]}
 * - POST /api/voice/check        {agent, lang}: a few lines through the live path, each judged whole:
 *                                {agent, lang, baselineHz, off, of, lines}
 * - POST /api/voice/recalibrate  {agent, lang}: measure her baseline again; her drift count starts over
 *                                (both local-only, device-routes.ts; one at a time, a second gets 409)
 * - `voice_status` on /api/events {state: "up" | "down", since}: the local voice server stopped answering
 *                                or came back (the stage says so), sent on connect and on each change.
 */

type Fetch = typeof fetch;

const body = z.object({ agent: z.string().min(1).max(40), lang: z.enum(["en", "ja"]) }).strict();

/** A check speaks four lines and may wait for a baseline to be measured first: minutes, not seconds. */
const CHECK_TIMEOUT_MS = 8 * 60_000;

export type VoiceState = { state: "up" | "down"; since: string };

export function registerVoiceWatchRoutes(
  app: FastifyInstance,
  deps: { baseUrl: () => string; designs: () => VoiceDesignRef[]; fetch?: Fetch },
) {
  const call = deps.fetch ?? fetch;
  const base = () => deps.baseUrl().replace(/\/$/, "");
  // One check or recalibration at a time: each holds the voice model for minutes.
  let busy = false;

  /** The voice server's answer as is, or 503 with a plain reason when it can't be reached. */
  async function relay(path: string, init: RequestInit, timeoutMs: number) {
    try {
      const res = await call(`${base()}${path}`, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return { status: res.status, json };
    } catch {
      return { status: 503, json: { error: "The voice server isn't running." } };
    }
  }

  app.get("/api/voice/drift", async () => {
    const { status, json } = await relay("/v1/voice/drift", { headers: voiceAuthHeaders() }, 3000);
    if (status !== 200) return { available: false, window: 0, voices: [] };
    return { available: true, window: Number(json.window) || 0, voices: Array.isArray(json.voices) ? json.voices : [] };
  });

  for (const action of ["check", "recalibrate"] as const) {
    app.post(`/api/voice/${action}`, async (request, reply) => {
      const parsed = body.safeParse(request.body ?? {});
      if (!parsed.success) return reply.code(400).send({ error: "agent and lang (en or ja) required" });
      const design = deps.designs().find((d) => d.key === parsed.data.agent);
      if (!design) return reply.code(404).send({ error: "No companion by that id." });
      if (busy) return reply.code(409).send({ error: "A voice check is already running." });
      busy = true;
      try {
        const payload = action === "check" ? { design, lines: 4 } : { design };
        const { status, json } = await relay(
          `/v1/voice/${action}?lang=${parsed.data.lang}`,
          { method: "POST", headers: { "content-type": "application/json", ...voiceAuthHeaders() }, body: JSON.stringify(payload) },
          CHECK_TIMEOUT_MS,
        );
        return reply.code(status).send(json);
      } finally {
        busy = false;
      }
    });
  }
}

/**
 * Watches the local voice server from the first time a page listens on /api/events until the hub
 * stops: `onChange` gets "down" after `downAfter` health checks in a row go unanswered (one slow
 * answer is not an outage), and "up" when it answers again. Starts as unknown, so a hub that never
 * had voices doesn't announce anything until they first come up. Only while `local()` (the local
 * voices speak): switched to a cloud voice, it forgets what it knew, and a "down" it had said is
 * taken back once with "up" so the stage doesn't keep saying her voice is gone.
 */
export function createVoiceStatus(deps: {
  baseUrl: () => string;
  local: () => boolean;
  onChange: (state: VoiceState) => void;
  fetch?: Fetch;
  intervalMs?: number;
  downAfter?: number;
  now?: () => Date;
}) {
  const call = deps.fetch ?? fetch;
  const now = deps.now ?? (() => new Date());
  const downAfter = deps.downAfter ?? 2;
  let state: VoiceState | null = null;
  let misses = 0;
  let timer: NodeJS.Timeout | null = null;

  async function answers(): Promise<boolean> {
    try {
      const res = await call(`${deps.baseUrl().replace(/\/$/, "")}/health`, { signal: AbortSignal.timeout(2500) });
      return res.ok;
    } catch {
      return false;
    }
  }

  function set(next: VoiceState["state"]) {
    if (state?.state === next) return;
    // Only changes are news: the first answer just says where things stand (a page asks on connect).
    const announce = state !== null;
    state = { state: next, since: now().toISOString() };
    if (announce) deps.onChange(state);
  }

  async function tick() {
    if (!deps.local()) {
      if (state?.state === "down") deps.onChange({ state: "up", since: now().toISOString() });
      state = null;
      misses = 0;
      return;
    }
    if (await answers()) {
      misses = 0;
      set("up");
    } else if (++misses >= downAfter && state !== null) {
      set("down");
    }
  }

  return {
    tick,
    view: (): VoiceState | null => state,
    start() {
      if (timer) return;
      timer = setInterval(() => void tick(), deps.intervalMs ?? 5000);
      timer.unref();
      void tick();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
