import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { openMic } from "./mic.ts";
import type { InterruptPayload } from "./bargeIn.ts";
import type { SubmitResult } from "./talk.ts";
import { TalkController } from "./talk-controller.ts";

type Options = {
  /** A thread is open and no reply is streaming. */
  canTalk: boolean;
  /** A companion is thinking or speaking, or about to. Listening waits. */
  busy: boolean;
  /** Something else has the screen (the menu). */
  paused: boolean;
  /** The owner is typing: conversation mode stops listening until the message is sent or cleared. */
  typing: boolean;
  /** Runs inside the owner's tap or key press: stop her speech, unlock sound for the reply. */
  beforeListen: () => void;
  /** Her voice is playing now: in conversation mode the owner can talk over it (when `talkOver` says so). */
  speaking?: boolean;
  /** Send the clip; call `heard` once the words are back. `interrupted`: what she was cut off from. */
  submit: (clip: Blob, heard: () => void, signal: AbortSignal, held?: boolean, interrupted?: InterruptPayload | null) => Promise<SubmitResult>;
  /** Stop her and say what was cut off (see TalkDeps.cutOff). */
  cutOff?: () => InterruptPayload | null;
  /** Talking over her: whether it's on here, turning her down, and her voice's loudness. */
  talkOver?: { enabled: () => boolean; duck: (on: boolean) => void; hold?: () => void; outputLevel: () => number };
  /** Gets `--mic-level` (0..1) while listening, for the meter. */
  levelRef: RefObject<HTMLElement | null>;
  /** The same level as a number, for a native host's listening animation. */
  onLevel?: (level: number) => void;
};

const INTERACTIVE =
  'button, a[href], input, select, textarea, summary, [contenteditable=""], [contenteditable="true"], [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="menuitem"]';

/**
 * Outside conversation mode, does holding Space here mean "talk"? Yes on the page itself and on
 * non-interactive parts of it (stage, script), and in the message box while
 * it's empty. No in any other control (a focused button keeps Space), and
 * never inside the menu.
 */
function spaceTalks(target: EventTarget | null): boolean {
  if (typeof Element === "undefined" || !(target instanceof Element)) return true;
  if (target === document.body || target === document.documentElement) return true;
  // Nobody talks from inside the menu: Space there belongs to its controls.
  if (target.closest("#menu")) return false;
  if (target instanceof HTMLTextAreaElement && target.id === "prompt") return target.value.length === 0;
  return !target.closest(INTERACTIVE);
}

/** The mic, wired to the page: keys, focus, visibility. The logic lives in TalkController. */
export function useTalk(options: Options) {
  const opts = useRef(options);
  opts.current = options;
  const [controller] = useState(
    () =>
      new TalkController({
        openMic,
        submit: (clip, heard, signal, held, interrupted) => opts.current.submit(clip, heard, signal, held, interrupted),
        beforeListen: () => opts.current.beforeListen(),
        cutOff: () => opts.current.cutOff?.() ?? null,
        bargeIn: {
          enabled: () => opts.current.talkOver?.enabled() ?? false,
          duck: (on) => opts.current.talkOver?.duck(on),
          hold: () => {
            const talkOver = opts.current.talkOver;
            if (talkOver?.hold) talkOver.hold();
            else talkOver?.duck(true);
          },
          outputLevel: () => opts.current.talkOver?.outputLevel() ?? 0,
        },
        meter: (level) => {
          const shown = Math.min(1, level * 8);
          opts.current.levelRef.current?.style.setProperty("--mic-level", shown.toFixed(3));
          opts.current.onLevel?.(shown);
        },
      }),
  );
  const state = useSyncExternalStore(controller.subscribe, controller.getState);

  useEffect(() => {
    controller.setContext({
      canTalk: options.canTalk,
      busy: options.busy,
      paused: options.paused,
      typing: options.typing,
      speaking: options.speaking ?? false,
    });
  }, [controller, options.canTalk, options.busy, options.paused, options.typing, options.speaking]);

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // Works with the menu open too: Escape always stops the mic.
        if (controller.escape()) event.preventDefault();
        return;
      }
      if (event.code !== "Space" || event.isComposing || event.keyCode === 229) return;
      // In conversation mode the owner just talks: Space types and scrolls as usual.
      if (controller.inConversation) return;
      if (event.metaKey || event.ctrlKey || event.altKey || !spaceTalks(event.target)) return;
      // Holding Space talks here, so it mustn't type or scroll.
      event.preventDefault();
      if (!event.repeat) controller.holdStart();
    };
    const up = (event: KeyboardEvent) => {
      if (event.code !== "Space" || !controller.isHolding) return;
      event.preventDefault();
      controller.holdEnd();
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") controller.hidden();
      else controller.setContext({ visible: true });
    };
    // Cmd-Tab, devtools or a permission prompt can swallow the key-up.
    const blur = () => controller.holdLost();
    const leave = () => controller.hidden();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [controller]);

  // Never leave the mic open when the page goes away.
  useEffect(() => () => controller.dispose(), [controller]);

  return {
    ...state,
    toggleMic: () => controller.tap(),
    /** Stop listening, as Escape does. */
    stop: () => controller.escape(),
    dismissNotice: () => controller.dismissNotice(),
    /** A touch line wants her voice: conversation mode stops listening until `lineDone` (false: the owner is talking). */
    holdForLine: () => controller.holdForLine(),
    lineDone: () => controller.lineDone(),
  };
}
