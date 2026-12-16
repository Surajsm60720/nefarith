import type { AgentId, VoiceLocale } from "./agents.ts";
import { TOUCH_KINDS, TOUCH_LEVELS, TOUCH_LINES } from "./stage-touch-lines.ts";
import type { TouchClip } from "./stage-touch.ts";

/**
 * Renders every touch line ahead of need, into the disk cache (speech-disk.ts),
 * so a touch plays at once even right after the hub starts.
 *
 * Rules (13 Dec plan, item 4):
 * - Only the house language (settings `replyLanguage`, "auto" = English) and
 *   her current voice; the cache key changes with the voice, so a new voice
 *   is rendered again on the next pass.
 * - Only while the hub is idle: no turn running, no live render for a few
 *   seconds. A live render that starts mid-clip aborts it; the clip is tried
 *   again later.
 * - One speech model in memory at a time (services/voice/serve.py): only
 *   render when the model this language needs is already loaded, or none is.
 *   Never swap Qwen and Irodori just to pre-render.
 * - Only on the local voices: a paid voice (ElevenLabs) is never rendered
 *   ahead.
 * - Stops when the cache is nearly full, so a small `voiceCacheMB` never
 *   turns into rendering and evicting in a loop.
 * - Level-one lines first: they are the ones a first touch plays.
 */

export type PrerenderDeps = {
  agents: readonly AgentId[];
  houseLocale: () => VoiceLocale;
  /** "qwen" (local) or a paid engine, which is never pre-rendered. */
  engine: () => string;
  /** The speech model loaded on the voice server ("qwen", "irodori", "design", null = none, undefined = unreachable). */
  loadedModel: () => Promise<string | null | undefined>;
  /** No turn running and no live render lately. */
  idle: () => boolean;
  /** Already in the cache (memory or disk). */
  cached: (clip: TouchClip) => boolean;
  /** Render one clip into the cache. Rejects when stopped or failed. */
  render: (clip: TouchClip, signal: AbortSignal) => Promise<unknown>;
  /** Subscribe to live renders starting; returns an unsubscribe. */
  onLive: (listener: () => void) => () => void;
  /** Disk room: bytes used and the bound. */
  room: () => { used: number; max: number };
  /** Waits; injected in tests. */
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
};

/** The model the voice server needs for a language. */
export function modelFor(locale: VoiceLocale): string {
  return locale === "jp" ? "irodori" : "qwen";
}

/** Every touch clip in a language, first-level lines first, then by level. */
export function touchClipsInOrder(agents: readonly AgentId[], locale: VoiceLocale): TouchClip[] {
  const clips: TouchClip[] = [];
  const top = Math.max(...Object.values(TOUCH_LEVELS));
  for (let level = 1; level <= top; level += 1) {
    for (const agentId of agents) {
      for (const kind of TOUCH_KINDS) {
        if (level > TOUCH_LEVELS[kind]) continue;
        const lines = TOUCH_LINES[agentId][kind][level - 1] ?? [];
        for (let index = 0; index < lines.length; index += 1) clips.push({ agentId, kind, level, index, locale });
      }
    }
  }
  return clips;
}

type PassResult = "done" | "busy" | "skipped" | "full" | "stopped";

/**
 * How long one answer from the voice server's /health stands for within a pass. Any live render (which could
 * load another model) throws it away at once, so a pass never swaps models while the owner is trying a voice.
 */
const LOADED_FRESH_MS = 5_000;

export function createTouchPrerender(deps: PrerenderDeps & { now?: () => number }) {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms).unref?.()));
  const log = deps.log ?? (() => undefined);
  let stopped = false;
  let running: Promise<void> | null = null;

  /** Why a clip can't be rendered right now, or null when it can. `loadedModel`: the pass's cached ask. */
  async function blocked(locale: VoiceLocale, loadedModel: () => Promise<string | null | undefined>): Promise<PassResult | null> {
    if (stopped) return "stopped";
    if (deps.engine() !== "qwen") return "skipped";
    if (!deps.idle()) return "busy";
    const loaded = await loadedModel();
    if (loaded === undefined) return "busy";
    if (loaded !== null && loaded !== modelFor(locale)) return "busy";
    const { used, max } = deps.room();
    if (used >= max * 0.9) return "full";
    return null;
  }

  /**
   * One pass over the house language's clips. Returns "done" when every clip
   * is cached, or why it stopped early.
   */
  async function pass(): Promise<{ result: PassResult; rendered: number }> {
    const locale = deps.houseLocale();
    // The voice server's /health is asked once per pass (again after LOADED_FRESH_MS, or after any live render),
    // not before every clip.
    let known: { loaded: string | null | undefined; at: number } | null = null;
    const loadedModel = async () => {
      if (!known || now() - known.at >= LOADED_FRESH_MS) known = { loaded: await deps.loadedModel(), at: now() };
      return known.loaded;
    };
    const forget = deps.onLive(() => {
      known = null;
    });
    try {
      return await clipsPass(locale, loadedModel);
    } finally {
      forget();
    }
  }

  async function clipsPass(locale: VoiceLocale, loadedModel: () => Promise<string | null | undefined>): Promise<{ result: PassResult; rendered: number }> {
    let rendered = 0;
    for (const clip of touchClipsInOrder(deps.agents, locale)) {
      if (deps.cached(clip)) continue;
      // Listening before the checks: live speech that starts while /health is asked is seen, not missed.
      const controller = new AbortController();
      const unsubscribe = deps.onLive(() => controller.abort());
      const why = await blocked(locale, loadedModel);
      // House language changed mid-pass: start over with the new one.
      const changed = why ?? (deps.houseLocale() !== locale ? "busy" : null);
      // Checked again right before the voice is asked: anything that started meanwhile wins.
      if (changed || controller.signal.aborted || !deps.idle()) {
        unsubscribe();
        return { result: changed ?? "busy", rendered };
      }
      try {
        await deps.render(clip, controller.signal);
        rendered += 1;
      } catch {
        if (controller.signal.aborted) return { result: "busy", rendered };
        // A failed render (voice down): try again on a later pass.
        return { result: "busy", rendered };
      } finally {
        unsubscribe();
      }
    }
    return { result: "done", rendered };
  }

  /**
   * Keep passing: soon after start, again shortly after the hub was busy, and
   * every few minutes once done (a changed voice or house language shows up
   * as missing clips).
   */
  function start(options: { firstDelayMs?: number; busyRetryMs?: number; doneRetryMs?: number } = {}) {
    if (running) return;
    const { firstDelayMs = 15_000, busyRetryMs = 10_000, doneRetryMs = 5 * 60_000 } = options;
    running = (async () => {
      await sleep(firstDelayMs);
      while (!stopped) {
        const { result, rendered } = await pass();
        if (rendered) log(`[stage] pre-rendered ${rendered} touch line${rendered === 1 ? "" : "s"} (${result})`);
        if (stopped) break;
        await sleep(result === "busy" ? busyRetryMs : doneRetryMs);
      }
    })().catch((error) => log(`[stage] touch pre-render stopped: ${error instanceof Error ? error.message : String(error)}`));
  }

  return {
    pass,
    start,
    stop() {
      stopped = true;
    },
  };
}

/** The speech model loaded on the local voice server, from its /health (`loaded`). */
export async function fetchLoadedModel(baseUrl: string): Promise<string | null | undefined> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/health`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { ok?: boolean; loaded?: string | null };
    if (body.ok === false) return undefined;
    return typeof body.loaded === "string" ? body.loaded : null;
  } catch {
    return undefined;
  }
}
