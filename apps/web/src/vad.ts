/**
 * End-of-speech by silence: a small energy detector for conversation mode.
 * Feed it the loudness of each captured chunk; it says when speech started
 * and when the owner has stopped talking.
 */

export type VadOptions = {
  /** Quietest level that can count as speech, whatever the room is like. */
  minLevel: number;
  /** Speech is this many times louder than the room's noise floor. */
  overFloor: number;
  /** Loud time needed before it counts as speech (skips clicks and bumps). */
  startMs: number;
  /** Trailing quiet that ends the utterance. */
  endMs: number;
  /** Longest utterance; it is cut off and sent after this. */
  maxMs: number;
  /** Give up when nothing is said for this long. */
  waitMs: number;
  /** The first moments set the room's noise floor; nobody talks that fast. */
  calibrateMs: number;
};

export const VAD_DEFAULTS: VadOptions = {
  minLevel: 0.012,
  overFloor: 3,
  startMs: 120,
  endMs: 800,
  maxMs: 30_000,
  waitMs: 30_000,
  calibrateMs: 200,
};

/** speech: talking began. end: talking stopped. max: too long, send now. idle: nothing said. */
export type VadEvent = "speech" | "end" | "max" | "idle";

export function createVad(options: Partial<VadOptions> = {}) {
  const opts = { ...VAD_DEFAULTS, ...options };
  let floor = opts.minLevel / opts.overFloor;
  let elapsed = 0;
  let loudMs = 0;
  let quietMs = 0;
  let speaking = false;
  let spokeAt = 0;
  let done = false;

  return {
    /** Has speech started? */
    get heard() {
      return speaking;
    },
    /** The level speech starts at right now (the room's floor, raised). */
    get threshold() {
      return Math.max(opts.minLevel, floor * opts.overFloor);
    },
    /** One chunk of `ms` milliseconds at loudness `level` (RMS, 0..1). */
    push(level: number, ms: number): VadEvent | null {
      if (done) return null;
      elapsed += ms;
      if (elapsed <= opts.calibrateMs) {
        // The room is its quietest moment so far, so speech that starts at
        // once doesn't become the floor; and never above the minimum level.
        floor = Math.min(elapsed === ms ? level : floor, level, opts.minLevel);
        return null;
      }
      const threshold = Math.max(opts.minLevel, floor * opts.overFloor);
      // Quiet stops below a lower bar than speech starts at, so a soft word
      // in the middle of a sentence doesn't end it.
      const loud = level >= (speaking ? threshold * 0.6 : threshold);
      if (!loud) {
        // Track the room: falls quickly to quieter levels, rises slowly.
        floor = level < floor ? floor * 0.7 + level * 0.3 : floor * 0.98 + level * 0.02;
      }
      if (!speaking) {
        loudMs = loud ? loudMs + ms : Math.max(0, loudMs - ms / 2);
        if (loudMs >= opts.startMs) {
          speaking = true;
          spokeAt = elapsed - loudMs;
          quietMs = 0;
          return "speech";
        }
        if (elapsed >= opts.waitMs) {
          done = true;
          return "idle";
        }
        return null;
      }
      quietMs = loud ? 0 : quietMs + ms;
      if (quietMs >= opts.endMs) {
        done = true;
        return "end";
      }
      if (elapsed - spokeAt >= opts.maxMs) {
        done = true;
        return "max";
      }
      return null;
    },
  };
}

export type Vad = ReturnType<typeof createVad>;
