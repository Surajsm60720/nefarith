/**
 * Talking over her (docs/apps/ARCHITECTURE.md, "Interrupting"). While she speaks in conversation mode the
 * mic stays open with the browser's echo cancelling on; this decides, frame by frame, when what it hears is
 * the owner talking rather than her own voice leaking back: she's turned down while they might be, cut off
 * once they clearly are, and turned back up when they stop. Then the page tells the hub what was heard.
 */

type BargeInOptions = {
  /** Quietest level that can count as speech. */
  minLevel: number;
  /** Speech is this many times louder than the room. */
  overFloor: number;
  /** And louder than this share of her own voice going out (what echo cancelling leaves of it is far less). */
  echoRatio: number;
  /**
   * Her level for that comparison is the loudest of the last this-many ms, not just this frame's: her echo
   * reaches the mic late (output and input latency, the room), so the tail of a word is still coming in
   * after she has gone quiet. Without it every pause in her line ("……", a breath between phrases) looked
   * like the owner talking, and enough of them cut her off. The Mac and iPhone hold her level too, over
   * 150 ms before to 120 ms after each mic frame on the playback clock; the page only has the level as
   * it's scheduled, not when it leaves the speakers, so it looks further back to cover the output latency.
   */
  echoHoldMs: number;
  /**
   * Her volume while turned down (DUCK_LEVEL): her level is read before that volume (lip sync stays
   * the same), so while ducked it's scaled by this, and the bar drops with her as on the Mac and iPhone.
   */
  duckLevel: number;
  /** The first moments set the room's level. */
  calibrateMs: number;
  /** Speech for this long (short gaps bridged) turns her down. */
  duckAfterMs: number;
  /** Gaps between words up to this long don't end a run of speech. */
  bridgeMs: number;
  /** Once she's turned down, this much speech (gaps not counted) within the last `cutWindowMs` holds her. */
  holdSpeechMs: number;
  cutWindowMs: number;
  /** Held (muted, still playing): how long her echo takes to die away (output latency, the ramp, the room). */
  confirmSkipMs: number;
  /** Held: this much speech within `confirmMs` after the skip cuts her off; less, and it was her echo. */
  confirmSpeechMs: number;
  confirmMs: number;
  /** Each false hold raises the bar this many times (6 dB), at most `maxRaises` times in a reply. */
  raise: number;
  maxRaises: number;
  /** Quiet this long after turning her down turns her back up. */
  restoreAfterMs: number;
};

/** Her volume while turned down. */
export const DUCK_LEVEL = 0.4;

/**
 * The same rules as the iPhone and the Mac app (TalkOverDetector): 300 ms of speech turns her down;
 * 600 ms of speech within 1.2 s holds her (silent, still playing) while the mic is checked without her
 * voice in the room; held, the first 200 ms don't count, then 150 ms of speech within 400 ms cuts her
 * off. Otherwise it was her own echo (17 Dec: her "Honestly?" came back through the speakers and was
 * sent as the owner's turn): she comes back at full and the bar goes up 6 dB for the rest of the reply.
 */
const BARGE_IN: BargeInOptions = {
  minLevel: 0.015,
  overFloor: 3,
  echoRatio: 0.15,
  echoHoldMs: 300,
  duckLevel: DUCK_LEVEL,
  calibrateMs: 150,
  duckAfterMs: 300,
  bridgeMs: 300,
  holdSpeechMs: 600,
  cutWindowMs: 1200,
  confirmSkipMs: 200,
  confirmSpeechMs: 150,
  confirmMs: 400,
  raise: 1.995,
  maxRaises: 2,
  restoreAfterMs: 500,
};

/** Recorded before the moment she's cut off, so the owner's first word isn't lost. */
const PRE_ROLL_MS = 400;
/** What the mic keeps while watching: the hold window, the check while she's held, and the pre-roll. */
export const WATCH_KEEP_MS = BARGE_IN.cutWindowMs + BARGE_IN.confirmSkipMs + BARGE_IN.confirmMs + PRE_ROLL_MS + 100;

/**
 * `duck`: turn her down; `hold`: silence her now and listen without her voice in the room; `cut`: the
 * owner is really talking; `resume`: it was her echo, back to full; `restore`: quiet again, back to full.
 */
export type BargeInEvent = "duck" | "hold" | "cut" | "resume" | "restore";

/** Speech among `frames` (oldest first), with each gap of `maxGapMs` or less between two speech frames counted in. */
export function bridgedSpeechMs(frames: readonly { ms: number; speech: boolean }[], maxGapMs: number): number {
  let total = 0;
  let gap = 0;
  let seen = false;
  for (const frame of frames) {
    if (frame.speech) {
      if (seen && gap <= maxGapMs) total += gap;
      total += frame.ms;
      gap = 0;
      seen = true;
    } else if (seen) {
      gap += frame.ms;
    }
  }
  return total;
}

export function createBargeIn(options: Partial<BargeInOptions> = {}) {
  const opts = { ...BARGE_IN, ...options };
  let elapsed = 0;
  let floor = opts.minLevel / opts.overFloor;
  /** The last cutWindowMs of frames: how long each was and whether it was speech. */
  let recent: { ms: number; speech: boolean }[] = [];
  let recentMs = 0;
  let runMs = 0;
  let gapMs = 0;
  let quietMs = 0;
  let ducked = false;
  let holding = false;
  let heldMs = 0;
  let heldSpeechMs = 0;
  /** False holds so far: each raises the bar. */
  let raises = 0;
  let done = false;
  /** Her recent output levels, newest last, with when (elapsed ms): the echo reference is their loudest. */
  const outs: { at: number; level: number }[] = [];
  const heldOut = (level: number) => {
    outs.push({ at: elapsed, level });
    while (outs.length > 1 && outs[0]!.at <= elapsed - opts.echoHoldMs) outs.shift();
    let loudest = 0;
    for (const out of outs) loudest = Math.max(loudest, out.level);
    return loudest;
  };

  return {
    get ducked() {
      return ducked;
    },
    get holding() {
      return holding;
    },
    get raises() {
      return raises;
    },
    /** One frame: the mic's loudness (RMS, 0..1), its length, and her own voice's loudness going out (RMS). */
    push(level: number, ms: number, outLevel = 0): BargeInEvent | null {
      if (done) return null;
      elapsed += ms;
      // Her level as it leaves: silent while held, turned down while ducked.
      const out = heldOut(holding ? 0 : ducked ? outLevel * opts.duckLevel : outLevel);
      if (elapsed <= opts.calibrateMs) {
        floor = Math.min(elapsed === ms ? level : floor, level, opts.minLevel);
        return null;
      }
      const raised = opts.raise ** raises;
      const threshold = Math.max(opts.minLevel, floor * opts.overFloor * raised, out * opts.echoRatio * raised);
      const speech = level >= threshold;
      if (!speech) floor = level < floor ? floor * 0.7 + level * 0.3 : floor * 0.98 + level * 0.02;

      recent.push({ ms, speech });
      recentMs += ms;
      while (recent.length > 1 && recentMs - recent[0]!.ms >= opts.cutWindowMs) recentMs -= recent.shift()!.ms;

      if (speech) {
        // A gap short enough to be between words kept the run going (it was reset only past bridgeMs).
        runMs += ms;
        gapMs = 0;
        quietMs = 0;
      } else {
        gapMs += ms;
        quietMs += ms;
        if (gapMs > opts.bridgeMs) runMs = 0;
      }

      if (holding) {
        // Her voice is off: what the mic hears now (after her echo dies away) is the room, or them.
        heldMs += ms;
        if (heldMs > opts.confirmSkipMs && speech) heldSpeechMs += ms;
        if (heldSpeechMs >= opts.confirmSpeechMs) {
          done = true;
          return "cut";
        }
        if (heldMs < opts.confirmSkipMs + opts.confirmMs) return null;
        // Quiet without her: it was her own voice coming back. Start over, with a higher bar.
        holding = false;
        ducked = false;
        raises = Math.min(opts.maxRaises, raises + 1);
        recent = [];
        recentMs = 0;
        runMs = 0;
        gapMs = 0;
        return "resume";
      }
      if (!ducked) {
        if (runMs < opts.duckAfterMs) return null;
        ducked = true;
        return "duck";
      }
      // Turned down, enough speech in the window: silence her and check without her voice.
      let spoken = 0;
      for (const frame of recent) if (frame.speech) spoken += frame.ms;
      if (spoken >= opts.holdSpeechMs) {
        holding = true;
        heldMs = 0;
        heldSpeechMs = 0;
        return "hold";
      }
      if (quietMs >= opts.restoreAfterMs) {
        ducked = false;
        runMs = 0;
        return "restore";
      }
      return null;
    },
  };
}

export type BargeIn = ReturnType<typeof createBargeIn>;

/** What the next message says was cut off: the speech that was playing or queued, and the words heard of it. */
export type InterruptPayload = { speechIds: string[]; heardText: string };

/**
 * From what's been queued this turn (oldest first), the reply sounding now, and the words of each clip
 * that has played: the cut one first, then the ones queued after it. Null when nothing was playing or queued.
 */
export function interruptPayload(input: { queued: readonly string[]; playing: string | null; heard: ReadonlyMap<string, readonly string[]> }): InterruptPayload | null {
  const queued = input.queued.filter((id, index, all) => id && all.indexOf(id) === index);
  let speechIds: string[];
  if (input.playing) {
    const at = queued.indexOf(input.playing);
    speechIds = [input.playing, ...(at >= 0 ? queued.slice(at + 1) : queued.filter((id) => id !== input.playing))];
  } else {
    // Nothing sounding yet: what's queued and hasn't played at all.
    speechIds = queued.filter((id) => !(input.heard.get(id)?.length));
  }
  if (!speechIds.length) return null;
  const first = speechIds[0]!;
  const heardText = input.playing ? (input.heard.get(first) ?? []).join(" ").replace(/\s+/g, " ").trim() : "";
  return { speechIds: speechIds.slice(0, 50), heardText: heardText.slice(0, 4000) };
}

/** The `x-nef-interrupted` header for POST /api/threads/:id/listen. */
export function interruptHeader(payload: InterruptPayload): string {
  return encodeURIComponent(JSON.stringify(payload));
}

// ---------- The setting ----------

const KEY = "nef.talkOver";
const HEADPHONES = /head(phone|set)|airpods|earbuds|buds|ヘッドフォン|イヤホン/i;

/** Do the names of the sound outputs say headphones? Browsers often hide the names, so this can only say yes. */
export function headphonesIn(labels: readonly string[]): boolean {
  return labels.some((label) => HEADPHONES.test(label));
}

let guessed: boolean | null = null;

/** Look once for headphones among the outputs the browser will name (names show only after mic access). */
export async function guessHeadphones(): Promise<boolean> {
  try {
    const devices = await navigator.mediaDevices?.enumerateDevices?.();
    const outputs = (devices ?? []).filter((device) => device.kind === "audiooutput" && (device.deviceId === "default" || device.deviceId === ""));
    guessed = headphonesIn((outputs.length ? outputs : (devices ?? []).filter((d) => d.kind === "audiooutput")).map((d) => d.label));
  } catch {
    guessed = false;
  }
  return guessed;
}

/** "Talk over her to interrupt" on this device: what was chosen here, else on with headphones the browser named. */
export function talkOverOn(): boolean {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored === "on") return true;
    if (stored === "off") return false;
  } catch {
    // No storage: the guess stands.
  }
  return guessed === true;
}

/** Was it chosen here (rather than guessed)? */
export function talkOverChosen(): boolean {
  try {
    const stored = localStorage.getItem(KEY);
    return stored === "on" || stored === "off";
  } catch {
    return false;
  }
}

export function setTalkOver(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    // Remembering is a convenience: it's back to the guess next visit.
  }
}

// ---------- Inside the Mac app ----------

/** The Mac app's own "Talk over her" switch, as its last `talkOver` command said; on until told (the Mac's default). */
let hostTalkOver = true;

/** The Mac app said its switch changed (nativeBridge.ts `talkOver`). */
export function setHostTalkOver(on: boolean) {
  hostTalkOver = on;
}

/**
 * Whether the page listens over her now. Inside a native host the host's switch decides (when the owner
 * talks through the main window, the page plays her voice, so only the page can hear them cut in);
 * in a browser, this browser's own setting.
 */
export function talkOverEnabled(native: boolean): boolean {
  return native ? hostTalkOver : talkOverOn();
}
