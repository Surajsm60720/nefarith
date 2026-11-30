import { useEffect, useRef, useState, type RefObject } from "react";
import { MicError, openMic, type MicSession } from "./mic.ts";
import type { SubmitResult, TalkMode, TalkNotice, TalkPhase } from "./talk.ts";
import { createVad } from "./vad.ts";
import { MAX_CLIP_SECONDS } from "./wav.ts";

/** Shorter than this is a slip of the finger, not speech. */
const MIN_SECONDS = 0.3;
/** Pause after a companion stops before the mic reopens, so her last word isn't caught. */
const REOPEN_MS = 350;

type Options = {
  /** A thread is open and no reply is streaming. */
  canTalk: boolean;
  /** A companion is thinking or speaking, or about to. The mic stays closed. */
  busy: boolean;
  /** Something else has the keyboard (the menu). */
  paused: boolean;
  /** Runs inside the owner's tap or key press: stop her speech, unlock sound for the reply. */
  beforeListen: () => void;
  /** Send the clip; call `heard` once the words are back. */
  submit: (clip: Blob, heard: () => void) => Promise<SubmitResult>;
  /** Gets `--mic-level` (0..1) while listening, for the meter. */
  levelRef: RefObject<HTMLElement | null>;
};

/**
 * Fields where Space types. The message box only counts once it has text in
 * it: empty, holding Space there talks, so voice works without clicking away.
 */
function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLTextAreaElement && target.id === "prompt") return target.value.length > 0;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"].includes(target.type);
  }
  return false;
}

/**
 * The mic: tap to talk, hold Space to talk, and conversation mode, where the
 * mic reopens after each reply and silence ends what you said.
 */
export function useTalk(options: Options) {
  const [phase, setPhaseState] = useState<TalkPhase>("idle");
  const [mode, setMode] = useState<TalkMode>("tap");
  const [transcribing, setTranscribing] = useState(false);
  const [notice, setNotice] = useState<TalkNotice | null>(null);
  const [conversation, setConversationState] = useState(false);
  const phaseRef = useRef<TalkPhase>("idle");
  const modeRef = useRef<TalkMode>("tap");
  const conversationRef = useRef(false);
  /** The mic session recording right now, if any. */
  const captureRef = useRef<MicSession | null>(null);
  /** Conversation mode's session, open for as long as the mode is on. */
  const sessionRef = useRef<MicSession | null>(null);
  /** Bumped whenever a capture ends, so late callbacks from it do nothing. */
  const genRef = useRef(0);
  const holdingRef = useRef(false);
  const opts = useRef(options);
  opts.current = options;

  function setPhase(next: TalkPhase) {
    phaseRef.current = next;
    setPhaseState(next);
  }

  function setConversation(next: boolean) {
    conversationRef.current = next;
    setConversationState(next);
    if (!next) closeSession();
  }

  /** Let go of conversation mode's mic (its light goes off). */
  function closeSession() {
    const session = sessionRef.current;
    sessionRef.current = null;
    if (session && captureRef.current === session) captureRef.current = null;
    session?.close();
  }

  /** Done with a capture: keep conversation mode's mic open, close any other. */
  function release(session: MicSession) {
    if (session !== sessionRef.current) session.close();
  }

  function meter(level: number) {
    opts.current.levelRef.current?.style.setProperty("--mic-level", Math.min(1, level * 8).toFixed(3));
  }

  async function start(next: TalkMode) {
    if (phaseRef.current !== "idle") return;
    const gen = ++genRef.current;
    modeRef.current = next;
    setMode(next);
    setPhase("opening");
    // "Didn't catch that" stays up while conversation mode listens again.
    setNotice((current) => (next === "conversation" && current === "silence" ? current : null));
    const vad = createVad();
    const onChunk = (level: number, ms: number) => {
      if (gen !== genRef.current) return;
      meter(level);
      const event = vad.push(level, ms);
      if (captureRef.current && captureRef.current.seconds >= MAX_CLIP_SECONDS) {
        void finish();
        return;
      }
      if (modeRef.current !== "conversation") return;
      if (event === "end" || event === "max") void finish();
      if (event === "idle") {
        cancel();
        setConversation(false);
        setNotice("quiet");
      }
    };
    try {
      // Conversation mode's open mic serves a tap or hold too.
      let session = sessionRef.current;
      if (!session || session.closed) {
        session = await openMic();
        if (gen !== genRef.current) {
          session.close(); // stopped while the mic was opening
          return;
        }
        if (next === "conversation") {
          if (!conversationRef.current) {
            session.close(); // conversation mode ended while the mic was opening
            return;
          }
          sessionRef.current = session;
        }
      }
      session.begin(onChunk);
      captureRef.current = session;
      setPhase("listening");
    } catch (error) {
      if (gen !== genRef.current) return;
      setPhase("idle");
      setConversation(false);
      setNotice(error instanceof MicError ? (error.kind === "failed" ? "mic-failed" : error.kind) : "mic-failed");
    }
  }

  /** Stop listening and throw the recording away. */
  function cancel() {
    genRef.current += 1;
    const capture = captureRef.current;
    captureRef.current = null;
    if (capture) {
      capture.drop();
      release(capture);
    }
    meter(0);
    if (phaseRef.current === "opening" || phaseRef.current === "listening") setPhase("idle");
  }

  /** Stop listening and send what was said. */
  async function finish() {
    const capture = captureRef.current;
    if (!capture) {
      // Released before the mic was even open.
      if (phaseRef.current === "opening") {
        cancel();
        setNotice("too-short");
      }
      return;
    }
    genRef.current += 1;
    captureRef.current = null;
    meter(0);
    const short = capture.seconds < MIN_SECONDS;
    const clip = capture.finish();
    release(capture);
    if (short) {
      setPhase("idle");
      setNotice("too-short");
      return;
    }
    setPhase("sending");
    setTranscribing(true);
    let result: SubmitResult;
    try {
      result = await opts.current.submit(clip, () => setTranscribing(false));
    } catch (error) {
      result = { reason: "failed", message: error instanceof Error ? error.message : String(error) };
    }
    setTranscribing(false);
    setPhase("idle");
    if (result === "replied") {
      setNotice(null);
    } else if (result === "silence") {
      setNotice("silence");
    } else if (result === "turn-failed") {
      setNotice(null);
      setConversation(false);
    } else {
      setNotice(result.reason);
      setConversation(false);
    }
  }

  /** Escape, leaving the tab, or turning conversation off: stop listening now. */
  function stop() {
    holdingRef.current = false;
    cancel();
    setConversation(false);
  }

  function toggleMic() {
    const current = phaseRef.current;
    if (current === "listening") {
      void finish();
    } else if (current === "opening") {
      cancel();
    } else if (current === "idle" && opts.current.canTalk) {
      opts.current.beforeListen();
      void start(conversationRef.current ? "conversation" : "tap");
    }
  }

  function toggleConversation() {
    if (conversationRef.current) {
      stop();
      setNotice(null);
      return;
    }
    setNotice(null);
    setConversation(true);
    // Unlock sound now, inside the click; the mic opens from the effect below.
    if (!opts.current.busy) opts.current.beforeListen();
  }

  // Conversation mode: open the mic whenever the stage goes quiet.
  useEffect(() => {
    if (!conversation || phase !== "idle" || options.busy || options.paused || !options.canTalk) return;
    if (document.visibilityState === "hidden") return;
    const timer = window.setTimeout(() => void start("conversation"), REOPEN_MS);
    return () => window.clearTimeout(timer);
  }, [conversation, phase, options.busy, options.paused, options.canTalk]);

  // Hold Space to talk; Escape stops listening.
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (opts.current.paused) return;
      if (event.key === "Escape") {
        if (phaseRef.current === "opening" || phaseRef.current === "listening" || conversationRef.current) {
          event.preventDefault();
          stop();
          setNotice(null);
        }
        return;
      }
      if (event.code !== "Space" || isTextField(event.target) || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      // Space would also press whatever button has focus.
      event.preventDefault();
      if (event.repeat || holdingRef.current) return;
      if (phaseRef.current !== "idle" || !opts.current.canTalk) return;
      holdingRef.current = true;
      opts.current.beforeListen();
      void start("hold");
    };
    const up = (event: KeyboardEvent) => {
      if (event.code !== "Space" || !holdingRef.current) return;
      event.preventDefault();
      holdingRef.current = false;
      if (modeRef.current === "hold") void finish();
    };
    const hidden = () => {
      if (document.visibilityState === "hidden") stop();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", stop);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", stop);
    };
  }, []);

  // Never leave the mic open when the page goes away.
  useEffect(
    () => () => {
      captureRef.current?.close();
      sessionRef.current?.close();
    },
    [],
  );

  return { phase, mode, transcribing, notice, conversation, toggleMic, toggleConversation, dismissNotice: () => setNotice(null) };
}
