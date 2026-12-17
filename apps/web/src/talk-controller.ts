import { MicError } from "./mic.ts";
import type { SubmitResult, TalkMode, TalkNotice, TalkPhase } from "./talk.ts";
import { createBargeIn, WATCH_KEEP_MS, type BargeIn, type InterruptPayload } from "./bargeIn.ts";
import { createVad, type Vad } from "./vad.ts";
import { MAX_CLIP_SECONDS } from "./wav.ts";

/** Shorter than this is a slip of the finger, not speech. */
const MIN_SECONDS = 0.3;
/** Pause after a companion stops before listening resumes, so her last word isn't caught. */
export const REOPEN_MS = 350;
/** A touch line doesn't take the mic within this long of a sound loud enough to be speech. */
export const ONSET_GRACE_MS = 500;

/** The part of a mic session the controller uses (see mic.ts). */
export type Mic = {
  readonly closed: boolean;
  readonly seconds: number;
  begin(onChunk: (level: number, ms: number) => void, options?: { keepMs?: number }): void;
  /** Keep recording from what a rolling `begin({keepMs})` holds (talking over her). */
  continueWith?(onChunk: (level: number, ms: number) => void): void;
  finish(): Blob;
  drop(): void;
  close(): void;
};

type TalkState = {
  phase: TalkPhase;
  mode: TalkMode;
  /** Sent, waiting for the words to come back. */
  transcribing: boolean;
  notice: TalkNotice | null;
  /** The hub's own words for the notice, when it gave any. */
  noticeMessage?: string;
  conversation: boolean;
  /** Conversation mode is holding the mic open (its light is on). */
  micHeld: boolean;
  /** She's turned down: the owner may be talking over her. */
  ducked: boolean;
};

/** What the page says about itself; the controller decides when the mic may open. */
/** What a tap on the mic does. */
type TapAction = "on" | "off" | "interrupt" | "cancel-clip" | "cancel" | "send";

type TalkContext = {
  /** A thread is open and no reply is streaming. */
  canTalk: boolean;
  /** A companion is thinking or speaking, or about to. */
  busy: boolean;
  /** Something else has the screen (the menu). */
  paused: boolean;
  visible: boolean;
  /** The owner is typing a message: conversation mode stops listening until it's sent or cleared. */
  typing: boolean;
  /** Her voice is playing right now (not just thinking), so the owner can talk over it. */
  speaking?: boolean;
};

export type TalkDeps = {
  openMic: () => Promise<Mic>;
  /**
   * Send the clip; call `heard` once the words are back. Abort `signal` to call it off. `held`: said while holding Space.
   * `interrupted`: she was cut off for this (what was playing, and what of it was heard).
   */
  submit: (clip: Blob, heard: () => void, signal: AbortSignal, held?: boolean, interrupted?: InterruptPayload | null) => Promise<SubmitResult>;
  /** Runs inside the owner's tap or key press: stop her speech, unlock sound for the reply. */
  beforeListen: () => void;
  /** Input level 0..1 while listening, for the meter. */
  meter: (level: number) => void;
  createVad?: () => Vad;
  /**
   * Stop her at once and say what was cut off, for the next message (null: nothing was playing, or it
   * mustn't be sent). Runs before `beforeListen` when the owner cuts in.
   */
  cutOff?: () => InterruptPayload | null;
  /** Talking over her: off unless given and enabled. */
  bargeIn?: {
    enabled: () => boolean;
    /** Turn her down (true) or back up. */
    duck: (on: boolean) => void;
    /** Silence her (still playing) while the mic is checked without her voice; `duck(false)` brings her back. */
    hold?: () => void;
    /** Her voice's loudness going out (RMS 0..1), so her own echo isn't taken for the owner. */
    outputLevel: () => number;
    create?: () => BargeIn;
  };
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
};

/**
 * The mic's state machine: the mic button turns conversation mode on and off
 * (hands-free: listens, sends on a pause, listens again after the reply), and
 * outside it Space can be held to say one thing. Every way a capture can end
 * early is here. No React or DOM, so the races are testable; useTalk wires it
 * to the page.
 */
export class TalkController {
  private state: TalkState = {
    phase: "idle",
    mode: "conversation",
    transcribing: false,
    notice: null,
    conversation: false,
    micHeld: false,
    ducked: false,
  };
  private ctx: TalkContext = { canTalk: false, busy: false, paused: false, visible: true, typing: false, speaking: false };
  private readonly listeners = new Set<() => void>();
  /** The mic recording right now. */
  private capture: Mic | null = null;
  /** Conversation mode's mic, held open while the mode is on. */
  private session: Mic | null = null;
  /** Bumped whenever a capture ends, so late callbacks from it do nothing. */
  private gen = 0;
  private holding = false;
  private sending: AbortController | null = null;
  private reopenTimer: unknown = null;
  /** Watching for the owner to talk over her: the held mic, in a rolling window. */
  private watching: Mic | null = null;
  private watchGen = 0;
  /** What the next message says she was cut off from. */
  private interrupt: InterruptPayload | null = null;
  /** The owner has started talking in this capture (the detector heard speech). */
  private heard = false;
  /** How long the mic has been below the speech threshold, ms: a word just begun isn't "heard" yet. */
  private quietFor = Infinity;
  /** A touch line is playing in conversation mode: the mic stays shut until it's done (`lineDone`). */
  private lineHold = false;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (id: unknown) => void;

  constructor(private readonly deps: TalkDeps) {
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  }

  getState = (): TalkState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Is Space being held to talk? */
  get isHolding(): boolean {
    return this.holding;
  }

  setContext(next: Partial<TalkContext>) {
    const was = this.ctx;
    this.ctx = { ...this.ctx, ...next };
    if (this.ctx.paused && !was.paused) {
      // The menu opened: stop listening and let go of the mic until it closes.
      this.holding = false;
      this.cancel();
      this.closeSession();
    } else if (this.ctx.typing && !was.typing && this.state.conversation && this.isCapturing()) {
      // Typing instead: stop listening (the mic stays held) until the message is sent or cleared.
      this.cancel();
    }
    this.sync();
  }

  /** What tapping the mic does right now; the button's tooltip says the same. */
  tapAction(): TapAction {
    const { conversation, phase, transcribing, mode } = this.state;
    if (phase === "sending" && transcribing) return conversation ? "cancel-clip" : "cancel";
    if (!conversation) {
      if (phase === "listening" && mode === "hold") return "send";
      if (phase === "opening") return "cancel";
      return "on";
    }
    // She's speaking (her words are in, so the page could talk): cut in and listen.
    if (phase === "idle" && this.ctx.busy && this.ctx.canTalk && !this.ctx.paused) return "interrupt";
    return "off";
  }

  /**
   * The mic button. Off: conversation mode on. On: off again, except while
   * she's speaking (interrupt her and listen, still on) or while a clip is
   * being transcribed (call it off, still on). Off lets go of the mic but
   * leaves a clip that's already being answered. Outside conversation mode it
   * also ends a Space hold's capture.
   */
  tap() {
    const action = this.tapAction();
    if (action === "off") {
      this.stopAll();
      this.set({ notice: null });
      return;
    }
    if (action === "interrupt") {
      this.interrupt = this.deps.cutOff?.() ?? null;
      this.deps.beforeListen(); // stops her speech, inside the tap
      this.clearReopen();
      void this.start("conversation");
      return;
    }
    if (action === "cancel-clip") {
      this.abortSending(); // still on: listening comes back
      return;
    }
    const { phase, transcribing } = this.state;
    if (phase === "listening") void this.finish();
    else if (phase === "opening") this.cancel();
    else if (phase === "sending" && transcribing) this.abortSending();
    else if (!this.ctx.paused) this.conversationOn();
  }

  /** Is conversation mode on? Space doesn't talk then: the owner just talks. */
  get inConversation(): boolean {
    return this.state.conversation;
  }

  holdStart() {
    if (this.holding || this.state.conversation) return;
    if (this.state.phase !== "idle" || !this.ctx.canTalk || this.ctx.paused) return;
    this.holding = true;
    if (this.ctx.busy) this.interrupt = this.deps.cutOff?.() ?? null;
    this.deps.beforeListen();
    void this.start("hold");
  }

  holdEnd() {
    if (!this.holding) return;
    this.holding = false;
    if (this.state.mode === "hold") void this.finish();
  }

  /** The window lost focus mid-hold: the key-up may never come, so throw the hold away. */
  holdLost() {
    if (!this.holding && !(this.state.mode === "hold" && this.isCapturing())) return;
    this.holding = false;
    this.cancel();
  }

  /** Escape. Returns whether there was anything to stop. */
  escape(): boolean {
    const active =
      this.isCapturing() || this.state.conversation || (this.state.phase === "sending" && this.state.transcribing);
    if (!active) return false;
    this.abortSending();
    this.stopAll();
    this.set({ notice: null });
    return true;
  }

  /** The tab was hidden or the page is going away. */
  hidden() {
    this.ctx = { ...this.ctx, visible: false };
    this.stopAll();
  }

  private conversationOn() {
    // While she's still thinking, listening waits for her. Otherwise it starts
    // now: inside the click, stop any speech (cutting in, like a tap while
    // she speaks) and unlock sound for the reply.
    const cutIn = this.ctx.busy && this.ctx.canTalk;
    if (cutIn) this.interrupt = this.deps.cutOff?.() ?? null;
    if (!this.ctx.busy || cutIn) this.deps.beforeListen();
    this.set({ notice: null, conversation: true, mode: "conversation" });
    if (this.state.phase === "idle" && (this.mayListen() || (cutIn && !this.ctx.paused && !this.ctx.typing))) {
      this.clearReopen();
      void this.start("conversation");
    }
  }

  /** Conversation mode may listen now. */
  private mayListen() {
    const { busy, paused, canTalk, visible, typing } = this.ctx;
    return !busy && !paused && canTalk && visible && !typing && !this.lineHold;
  }

  /**
   * Her touch line is ready to play while conversation mode listens: stop this listen (nothing has
   * been said yet), so her mic doesn't take her line for the owner, and keep it shut until `lineDone`.
   * Then it listens again as after a reply. False when the owner is talking, or a sound loud enough
   * to be speech came in the last half second (a word just begun): the line isn't said, and their
   * words go on being heard. True (and nothing to do) when the mic isn't listening.
   */
  holdForLine(): boolean {
    if (this.isCapturing()) {
      if (this.heard || this.holding || this.quietFor < ONSET_GRACE_MS) return false;
      this.cancel();
    }
    this.lineHold = true;
    this.sync();
    return true;
  }

  /** Her touch line is over (played or not): conversation mode may listen again. */
  lineDone() {
    if (!this.lineHold) return;
    this.lineHold = false;
    this.sync();
  }

  dismissNotice() {
    this.set({ notice: null });
  }

  dispose() {
    this.stopWatch();
    this.gen += 1;
    this.sending?.abort();
    this.sending = null;
    this.capture?.close();
    this.session?.close();
    this.capture = null;
    this.session = null;
    this.clearTimers();
  }

  // ---- internals ----

  private isCapturing() {
    return this.state.phase === "opening" || this.state.phase === "listening";
  }

  private set(patch: Partial<TalkState>) {
    this.state = { ...this.state, ...patch, micHeld: this.session !== null };
    this.sync();
    this.emit();
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }

  private clearReopen() {
    if (this.reopenTimer !== null) {
      this.clearTimer(this.reopenTimer);
      this.reopenTimer = null;
    }
  }

  /**
   * Reopening the mic follows from the state. Conversation mode's mic is held
   * for as long as the mode is on (the button says so), never dropped on a
   * timer: reopening it outside a tap can bring back the browser's prompt.
   */
  private sync() {
    this.clearReopen();
    const { conversation, phase } = this.state;
    if (conversation && phase === "idle" && this.mayListen()) {
      this.reopenTimer = this.setTimer(() => {
        this.reopenTimer = null;
        void this.start("conversation");
      }, REOPEN_MS);
    }
    this.updateWatch();
  }

  // ---- talking over her ----

  /** Conversation mode's mic is held, nothing is being recorded, and her voice is playing: listen for the owner. */
  private shouldWatch(): boolean {
    const bargeIn = this.deps.bargeIn;
    const session = this.session;
    const { conversation, phase, transcribing } = this.state;
    if (!bargeIn || !session || session.closed || this.capture) return false;
    if (!conversation || transcribing || (phase !== "idle" && phase !== "sending")) return false;
    const { speaking, paused, visible, typing } = this.ctx;
    return Boolean(speaking) && !paused && visible && !typing && bargeIn.enabled();
  }

  private updateWatch() {
    if (this.shouldWatch()) {
      if (!this.watching) this.startWatch();
    } else if (this.watching) {
      this.stopWatch();
    }
  }

  private startWatch() {
    const bargeIn = this.deps.bargeIn!;
    const mic = this.session!;
    const gen = ++this.watchGen;
    const detector = (bargeIn.create ?? createBargeIn)();
    this.watching = mic;
    mic.begin(
      (level, ms) => {
        if (gen !== this.watchGen) return;
        const event = detector.push(level, ms, bargeIn.outputLevel());
        if (event === "duck") {
          bargeIn.duck(true);
          this.state = { ...this.state, ducked: true };
          this.emit();
        } else if (event === "hold") {
          // Silent for a moment: if they're really talking, they go on; if it was her echo, the mic goes quiet.
          if (bargeIn.hold) bargeIn.hold();
          else bargeIn.duck(true);
        } else if (event === "restore" || event === "resume") {
          bargeIn.duck(false);
          this.state = { ...this.state, ducked: false };
          this.emit();
        } else if (event === "cut") {
          this.cutIn(mic);
        }
      },
      { keepMs: WATCH_KEEP_MS },
    );
  }

  /** Stop watching (she finished, or something else needs the mic). She goes back to full volume. */
  private stopWatch() {
    const mic = this.watching;
    if (!mic) return;
    this.watching = null;
    this.watchGen += 1;
    if (mic !== this.capture) mic.drop();
    if (this.state.ducked) {
      this.deps.bargeIn?.duck(false);
      this.state = { ...this.state, ducked: false };
      this.emit();
    }
  }

  /** The owner is talking over her: stop her, and record what they say from a moment before they started. */
  private cutIn(mic: Mic) {
    this.watching = null;
    this.watchGen += 1;
    this.interrupt = this.deps.cutOff?.() ?? null;
    this.state = { ...this.state, ducked: false };
    // Talking over her: they're talking now, whatever she was saying.
    this.heard = true;
    this.lineHold = false;
    // A reply still streaming in is let go: its outcome no longer decides anything here.
    this.sending = null;
    this.clearReopen();
    const gen = ++this.gen;
    const vad = (this.deps.createVad ?? createVad)();
    const onChunk = this.chunkHandler(gen, vad);
    if (mic.continueWith) mic.continueWith(onChunk);
    else mic.begin(onChunk);
    this.capture = mic;
    this.set({ mode: "conversation", phase: "listening", transcribing: false, notice: null });
  }

  private clearTimers() {
    if (this.reopenTimer !== null) this.clearTimer(this.reopenTimer);
    this.reopenTimer = null;
  }

  private setConversation(on: boolean) {
    if (!on) this.closeSession();
    this.set({ conversation: on });
  }

  /** Let go of conversation mode's mic (its light goes off). */
  private closeSession() {
    const session = this.session;
    if (!session) return;
    if (this.watching === session) this.stopWatch();
    this.session = null;
    if (this.capture === session) {
      this.capture = null;
      this.gen += 1;
      this.deps.meter(0);
      if (this.isCapturing()) this.state = { ...this.state, phase: "idle" };
    }
    session.close();
    this.set({});
  }

  /** Done with a capture: keep conversation mode's mic open, close any other. */
  private release(mic: Mic) {
    if (mic !== this.session) mic.close();
  }

  private stopAll() {
    this.holding = false;
    this.cancel();
    this.setConversation(false);
  }

  /** What each recorded chunk does while listening: the meter, and ending on a pause in conversation mode. */
  private chunkHandler(gen: number, vad: Vad) {
    return (level: number, ms: number) => {
      if (gen !== this.gen) return;
      this.deps.meter(level);
      const event = vad.push(level, ms);
      if (event === "speech") this.heard = true;
      this.quietFor = level >= vad.threshold ? 0 : this.quietFor + ms;
      if (this.capture && this.capture.seconds >= MAX_CLIP_SECONDS) {
        void this.finish();
        return;
      }
      if (this.state.mode !== "conversation") return;
      if (event === "end" || event === "max") void this.finish();
      if (event === "idle") {
        this.stopAll();
        this.set({ notice: "quiet" });
      }
    };
  }

  private async start(mode: TalkMode) {
    if (this.state.phase !== "idle") return;
    this.stopWatch();
    const gen = ++this.gen;
    this.heard = false;
    this.quietFor = Infinity;
    // "Didn't catch that" stays up while conversation mode listens again.
    const keep = mode === "conversation" && this.state.notice === "silence";
    this.set({ mode, phase: "opening", notice: keep ? "silence" : null });
    const vad = (this.deps.createVad ?? createVad)();
    const onChunk = this.chunkHandler(gen, vad);
    try {
      // Conversation mode's open mic serves a tap or hold too.
      let mic = this.session && !this.session.closed ? this.session : null;
      if (!mic) {
        mic = await this.deps.openMic();
        if (gen !== this.gen) {
          mic.close(); // stopped while the mic was opening
          return;
        }
        if (this.state.conversation) this.session = mic;
      }
      mic.begin(onChunk);
      this.capture = mic;
      this.set({ phase: "listening" });
    } catch (error) {
      if (gen !== this.gen) return;
      this.set({ phase: "idle" });
      this.setConversation(false);
      this.set({ notice: error instanceof MicError && error.kind !== "failed" ? error.kind : "mic-failed" });
    }
  }

  /** Stop listening and throw the recording away. */
  private cancel() {
    this.gen += 1;
    this.interrupt = null;
    const capture = this.capture;
    this.capture = null;
    if (capture) {
      capture.drop();
      this.release(capture);
    }
    this.deps.meter(0);
    if (this.isCapturing()) this.set({ phase: "idle" });
    else this.set({});
  }

  /** Call off a clip that is still being transcribed. */
  private abortSending() {
    if (this.state.phase !== "sending" || !this.state.transcribing || !this.sending) return;
    this.sending.abort();
    this.sending = null;
    this.set({ phase: "idle", transcribing: false, notice: null });
  }

  /** Stop listening and send what was said. */
  private async finish() {
    this.holding = false;
    const capture = this.capture;
    if (!capture) {
      // Released before the mic was even open.
      if (this.state.phase === "opening") {
        this.cancel();
        this.set({ notice: "too-short" });
      }
      return;
    }
    this.gen += 1;
    this.capture = null;
    this.deps.meter(0);
    const short = capture.seconds < MIN_SECONDS;
    const clip = capture.finish();
    this.release(capture);
    if (short) {
      this.interrupt = null;
      this.set({ phase: "idle", notice: "too-short" });
      return;
    }
    const sending = new AbortController();
    this.sending = sending;
    const held = this.state.mode === "hold";
    const interrupted = this.interrupt;
    this.interrupt = null;
    this.set({ phase: "sending", transcribing: true });
    let result: SubmitResult;
    try {
      result = await this.deps.submit(
        clip,
        () => {
          if (this.sending === sending) this.set({ transcribing: false });
        },
        sending.signal,
        held,
        interrupted,
      );
    } catch (error) {
      result = sending.signal.aborted
        ? "cancelled"
        : { reason: "failed", message: error instanceof Error ? error.message : String(error) };
    }
    // Called off: abortSending already put things back.
    if (sending.signal.aborted || this.sending !== sending) return;
    this.sending = null;
    this.set({ phase: "idle", transcribing: false });
    if (result === "replied" || result === "cancelled") {
      this.set({ notice: null });
    } else if (result === "silence") {
      this.set({ notice: "silence" });
    } else if (result === "turn-failed") {
      this.setConversation(false);
      this.set({ notice: null });
    } else {
      this.setConversation(false);
      this.set({ notice: result.reason, noticeMessage: result.message });
    }
  }
}
