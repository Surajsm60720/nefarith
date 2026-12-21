/**
 * Her voice's way out of the page: the one Web Audio context that replies, replays, reminders and
 * touch lines play through, and the checks that it really plays.
 *
 * The 21 Dec miss: the Mac slept with the page open. On wake WebKit brought the same context back
 * "running", and the page went on scheduling her clips into it, but its output was silence from then
 * on (coreaudiod counted 1.4 million silent cycles in a row across three replies), and its output unit
 * stayed on the speakers when the sound moved to AirPods. Nothing in the page could tell.
 *
 * So the context is never trusted past anything that may have broken it: it is made afresh before the
 * next line after it leaves "running" on its own (interrupted, suspended, closed), after the Mac's
 * sound output changes or the Mac wakes (the app says so: `audioRoute`), and in the Mac app after a
 * minute unused (no audio unit left running for nothing). While she should be sounding, a watch
 * checks that the audio clock moves; if it stands still, or the app finds her sound on the wrong
 * output, the line starts again once on a fresh context from where it was; if that fails too, she
 * says so on stage (`VOICE_OUTPUT_LINE`) and the app logs why to talk.log.
 */

/** WebKit reports "interrupted" (sleep, another app taking the audio) where the spec has only three states. */
export type ContextState = AudioContextState | "interrupted";

/** Why the context is made again before the next line. */
export type StaleReason =
  | "interrupted"
  | "suspended"
  | "closed"
  | "output changed"
  | "woke"
  | "unused"
  | "stalled"
  | "elsewhere"
  | "silent";

/** What to do with the context before playing: use it, resume it, or make one (again). */
export type ContextPlan = "use" | "resume" | "create" | "replace";

/**
 * Pure: the context as it is, and whether something since has made it untrustworthy. In a browser
 * (`native` false) an interrupted or suspended context is resumed, not replaced: a new one there may
 * need a tap to start, while the old one usually comes back by itself (a call, Siri, a background tab).
 */
export function contextPlan(state: ContextState | null, stale: StaleReason | null, native = true): ContextPlan {
  if (state === null || state === "closed") return "create";
  if (!native && (stale === null || stale === "interrupted" || stale === "suspended")) {
    return state === "running" && stale === null ? "use" : "resume";
  }
  if (stale || state === "interrupted") return "replace";
  if (state === "suspended") return "resume";
  return "use";
}

/**
 * Pure: a `statechange` the page didn't cause. Leaving "running" on its own (sleep, another app,
 * the system) means the context is replaced before the next line, even if WebKit brings it back.
 */
export function staleFromStateChange(previous: ContextState | null, next: ContextState): StaleReason | null {
  if (next === "interrupted") return "interrupted";
  if (next === "closed") return "closed";
  if (previous === "running" && next === "suspended") return "suspended";
  return null;
}

/** In the Mac app an unused context is closed after this long (a running one keeps an audio unit going). */
export const RETIRE_UNUSED_MS = 60_000;

/** Pure: close the context now? Only in the Mac app, where a new one may start without a tap. */
export function shouldRetire(opts: { native: boolean; playing: boolean; unusedMs: number }): boolean {
  return opts.native && !opts.playing && opts.unusedMs >= RETIRE_UNUSED_MS;
}

// ---------- The watch while she should be sounding ----------

/** How often the audio clock is looked at while she should be sounding. */
export const CHECK_EVERY_MS = 400;
/** How long the clock may lag before the line counts as not playing (Bluetooth output can take a second or two to start). */
export const STALL_AFTER_MS = 3000;
/** Over that time the clock must move at least this share of wall time (it should move 1:1). */
export const MIN_CLOCK_RATE = 0.25;
/** A tick this late means the page itself was held (hidden, suspended): judge from scratch. */
export const MAX_TICK_GAP_MS = 1500;

export type ClockSample = { state: ContextState; ctxTime: number; wallMs: number; sounding: boolean };
export type ClockVerdict = "ok" | "stalled" | "not running";

/**
 * Pure, one step at a time: is the audio clock moving while she should be sounding? `stalled`: the
 * clock stood still (or crawled) for STALL_AFTER_MS; `not running`: the context left "running" for
 * that long. Gaps between she-sounds and late ticks start the window again.
 */
export class ClockWatch {
  private base: { ctx: number; wall: number } | null = null;
  private lastWall: number | null = null;

  step(sample: ClockSample): ClockVerdict {
    const late = this.lastWall !== null && sample.wallMs - this.lastWall > MAX_TICK_GAP_MS;
    this.lastWall = sample.wallMs;
    if (!sample.sounding || late || !this.base) {
      this.base = sample.sounding ? { ctx: sample.ctxTime, wall: sample.wallMs } : null;
      return "ok";
    }
    const wall = sample.wallMs - this.base.wall;
    if (wall < STALL_AFTER_MS) return "ok";
    if (sample.state !== "running") return "not running";
    const moved = sample.ctxTime - this.base.ctx;
    if (moved < (wall / 1000) * MIN_CLOCK_RATE) return "stalled";
    // Moving: judge the next stretch on its own.
    this.base = { ctx: sample.ctxTime, wall: sample.wallMs };
    return "ok";
  }
}

/**
 * Pure: the clip to start again from after a stall: the last one that had begun sounding by `now`
 * on the audio clock, else the first one scheduled, else `from` (nothing was scheduled yet).
 */
export function clipToReplay(starts: readonly { index: number; at: number }[], now: number, from: number): number {
  let index: number | null = null;
  for (const start of starts) if (start.at <= now) index = start.index;
  return index ?? starts[0]?.index ?? from;
}

/** Pure: where in a whole clip to start again: what had been heard, less a moment; from the top when under half a second would be left. */
export function replayOffset(heard: number, duration: number): number {
  if (!Number.isFinite(heard) || heard <= 0) return 0;
  const back = Math.max(0, heard - 0.3);
  return back > duration - 0.5 ? 0 : back;
}

/** A whole clip stopped because her sound went wrong: why, and how much of it had been heard (seconds). */
export class VoiceTrouble extends Error {
  constructor(
    readonly why: string,
    readonly heard: number,
  ) {
    super(why);
    this.name = "VoiceTrouble";
  }
}

// ---------- What the owner is told ----------

/** Said on stage, in her box, when her voice still doesn't play after starting it again. */
export const VOICE_OUTPUT_LINE = "I can't play my voice right now. Check your sound output.";
/** Said instead in a browser whose sound waits for a tap (it won't start a context without one). */
export const VOICE_TAP_LINE = "Tap anywhere so I can talk again.";

/** Pure: which line her box says when her voice still doesn't play. */
export function failureLine(opts: { native: boolean; running: boolean }): string {
  return !opts.native && !opts.running ? VOICE_TAP_LINE : VOICE_OUTPUT_LINE;
}

/** Why, for talk.log. */
export function stallReason(verdict: ClockVerdict | StaleReason, state: ContextState | null): string {
  if (verdict === "not running") return `sound stopped running (${state ?? "no context"})`;
  if (verdict === "stalled") return "the audio clock stood still";
  if (verdict === "elsewhere") return "her sound was on another output";
  if (verdict === "silent") return "the app heard no sound from the page";
  if (verdict === "output changed") return "the sound output changed while she spoke";
  return String(verdict);
}

/** The app's `audioRoute` message: `{type:"audioRoute", reason}`; the reason, or null. */
export function parseAudioRoute(detail: unknown): StaleReason | null {
  if (!detail || typeof detail !== "object") return null;
  const d = detail as Record<string, unknown>;
  if (d.type !== "audioRoute") return null;
  switch (d.reason) {
    case "output":
      return "output changed";
    case "wake":
      return "woke";
    case "elsewhere":
      return "elsewhere";
    case "silent":
      return "silent";
    default:
      return null;
  }
}

// ---------- The context itself ----------

type Ctor = typeof AudioContext;

/** How long a fresh context gets to start before the old one is kept after all (a browser that wants a tap). */
const START_WAIT_MS = 400;

/**
 * Holds her voice's context. `get()` is the only way to it: a running context, made afresh when the
 * old one can't be trusted. Call it first thing inside a click or key press (it starts the context
 * synchronously there, before any await, so a browser allows it).
 */
export class VoiceOutput {
  private ctx: AudioContext | null = null;
  private stale: StaleReason | null = null;
  private lastUsed = 0;
  private playing = 0;
  private readonly native: () => boolean;
  private readonly now: () => number;

  constructor(opts: { native: () => boolean; now?: () => number; ctor?: () => Ctor | undefined }) {
    this.native = opts.native;
    this.now = opts.now ?? (() => performance.now());
    if (opts.ctor) this.ctor = opts.ctor;
  }

  private ctor: () => Ctor | undefined = () =>
    typeof window === "undefined" ? undefined : window.AudioContext || (window as Window & { webkitAudioContext?: Ctor }).webkitAudioContext;

  /** The context as it is (may be stale or not running). */
  get current(): AudioContext | null {
    return this.ctx;
  }

  /** Why the next line gets a fresh context, if it does. */
  get staleReason(): StaleReason | null {
    return this.stale;
  }

  /** A click could help: nothing running yet, or a context waiting to be replaced. */
  get wantsGesture(): boolean {
    return !this.ctx || this.ctx.state !== "running" || this.stale !== null;
  }

  /** Don't trust the context past this: the next `get()` makes a new one. */
  markStale(reason: StaleReason) {
    if (this.ctx) this.stale = reason;
  }

  /** A line is playing (for `retireIfUnused`); returns its end. */
  hold(): () => void {
    this.playing += 1;
    this.lastUsed = this.now();
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.playing = Math.max(0, this.playing - 1);
      this.lastUsed = this.now();
    };
  }

  /** In the Mac app, close a context nobody has used for a minute. */
  retireIfUnused() {
    if (!this.ctx) return;
    if (!shouldRetire({ native: this.native(), playing: this.playing > 0, unusedMs: this.now() - this.lastUsed })) return;
    this.close(this.ctx);
    this.ctx = null;
    this.stale = null;
  }

  /** A running context for her voice, or the browser's refusal (it throws only without Web Audio). */
  async get(): Promise<AudioContext> {
    const Ctx = this.ctor();
    if (!Ctx) throw new Error("This browser cannot play audio here.");
    this.lastUsed = this.now();
    const plan = contextPlan((this.ctx?.state as ContextState | undefined) ?? null, this.stale, this.native());
    if (plan === "use") return this.ctx!;
    if (plan === "resume") {
      const ctx = this.ctx!;
      const resumed = ctx.resume();
      this.tick(ctx);
      await resumed;
      if (ctx.state === "running") this.stale = null;
      return ctx;
    }
    // A replacement already on its way (two lines asked at once): the same one.
    if (this.replacing) return this.replacing;
    const old = plan === "replace" ? this.ctx : null;
    const fresh = this.make(Ctx);
    if (fresh.state === "suspended") void fresh.resume().catch(() => undefined);
    this.tick(fresh);
    if (!old) {
      this.ctx = fresh;
      this.stale = null;
      if (fresh.state === "suspended") await fresh.resume();
      return fresh;
    }
    this.replacing = this.replace(old, fresh).finally(() => {
      this.replacing = null;
    });
    return this.replacing;
  }

  private replacing: Promise<AudioContext> | null = null;

  /**
   * The fresh one must start. If it doesn't (a browser that wants a tap), the old one is kept: as it
   * is if it's running, else resumed if it comes back; still stale, so the next tap replaces it.
   */
  private async replace(old: AudioContext, fresh: AudioContext): Promise<AudioContext> {
    const started = fresh.state === "running" || (await this.startsWithin(fresh, START_WAIT_MS));
    if (started) {
      this.ctx = fresh;
      this.stale = null;
      this.close(old);
      return fresh;
    }
    this.close(fresh);
    if (old.state !== "running" && old.state !== "closed") {
      void old.resume().catch(() => undefined);
      await this.startsWithin(old, START_WAIT_MS);
    }
    return old;
  }

  private make(Ctx: Ctor): AudioContext {
    const ctx = new Ctx();
    let previous = ctx.state as ContextState;
    ctx.addEventListener("statechange", () => {
      const next = ctx.state as ContextState;
      const reason = staleFromStateChange(previous, next);
      previous = next;
      if (reason && this.ctx === ctx) this.stale = reason;
    });
    return ctx;
  }

  private async startsWithin(ctx: AudioContext, ms: number): Promise<boolean> {
    if (ctx.state === "running") return true;
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        ctx.removeEventListener("statechange", check);
        resolve(ctx.state === "running");
      }, ms);
      const check = () => {
        if (ctx.state !== "running") return;
        clearTimeout(timer);
        ctx.removeEventListener("statechange", check);
        resolve(true);
      };
      ctx.addEventListener("statechange", check);
    });
  }

  /** One silent sample: some browsers only unlock a context that has played something in the gesture. */
  private tick(ctx: AudioContext) {
    try {
      const silence = ctx.createBuffer(1, 1, ctx.sampleRate);
      const source = ctx.createBufferSource();
      source.buffer = silence;
      source.connect(ctx.destination);
      source.start(0);
    } catch {
      // A closed context: the caller finds out from its state.
    }
  }

  private close(ctx: AudioContext) {
    if (ctx.state === "closed") return;
    void ctx.close().catch(() => undefined);
  }
}

/**
 * Watch the audio clock while `sounding()` says she should be heard; `onTrouble` runs once with the
 * verdict when it stands still or stops. Returns the stop function.
 */
export function watchClock(ctx: AudioContext, sounding: () => boolean, onTrouble: (verdict: ClockVerdict) => void): () => void {
  const watch = new ClockWatch();
  let done = false;
  const timer = setInterval(() => {
    if (done) return;
    // Closed under her: nothing more can play on it, and its clock will never move again.
    if (ctx.state === "closed") {
      done = true;
      clearInterval(timer);
      onTrouble("not running");
      return;
    }
    const verdict = watch.step({ state: ctx.state as ContextState, ctxTime: ctx.currentTime, wallMs: performance.now(), sounding: sounding() });
    if (verdict === "ok") return;
    done = true;
    clearInterval(timer);
    onTrouble(verdict);
  }, CHECK_EVERY_MS);
  return () => {
    done = true;
    clearInterval(timer);
  };
}
