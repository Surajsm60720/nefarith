import { useCallback, useEffect, useRef, useState } from "react";
import { MicError, openMic, type MicSession } from "./mic.ts";
import { createVad } from "./vad.ts";

export type RecordOutcome = { ok: true; wav: Blob; seconds: number } | { ok: false; reason: "cancelled" | "silent" | "mic"; text: string };

/** Why the mic didn't open, in the owner's words. */
export function micFailureText(error: unknown): string {
  if (error instanceof MicError) {
    if (error.kind === "denied") return "The mic is blocked. Allow it for this site in the browser, then try again.";
    if (error.kind === "no-mic") return "No mic found. Plug one in, then try again.";
    if (error.kind === "unsupported") return "This browser can't use the mic here.";
  }
  return "The mic didn't open. Try again.";
}

/**
 * One short recording (a line to read, the unlock words): opens the mic, shows its level, ends on a pause
 * after speech or at `maxSeconds`, and lets go of the mic straight after, so its light goes off.
 * Echo cancelling and noise suppression are on (mic.ts).
 */
export function useLineRecorder() {
  const [recording, setRecording] = useState(false);
  const [level, setLevel] = useState(0);
  const session = useRef<MicSession | null>(null);
  const finishRef = useRef<((cancel: boolean) => void) | null>(null);

  useEffect(
    () => () => {
      finishRef.current?.(true);
      session.current?.close();
      session.current = null;
    },
    [],
  );

  const record = useCallback(async (maxSeconds: number, options: { endOnPause?: boolean } = {}): Promise<RecordOutcome> => {
    if (session.current) return { ok: false, reason: "cancelled", text: "" };
    let mic: MicSession;
    try {
      mic = await openMic();
    } catch (error) {
      return { ok: false, reason: "mic", text: micFailureText(error) };
    }
    session.current = mic;
    setRecording(true);
    const vad = createVad({ endMs: 900, maxMs: maxSeconds * 1000, waitMs: maxSeconds * 1000, calibrateMs: 150 });
    let heard = false;
    let smooth = 0;
    let lastShown = 0;
    return new Promise<RecordOutcome>((resolve) => {
      let settled = false;
      const done = (cancel: boolean) => {
        if (settled) return;
        settled = true;
        finishRef.current = null;
        const seconds = mic.seconds;
        const wav = cancel ? null : mic.finish();
        mic.close();
        session.current = null;
        setRecording(false);
        setLevel(0);
        if (cancel || !wav) resolve({ ok: false, reason: "cancelled", text: "" });
        else if (!heard && seconds < 1) resolve({ ok: false, reason: "silent", text: "Didn't hear anything. Try again." });
        else resolve({ ok: true, wav, seconds });
      };
      finishRef.current = done;
      mic.begin((rms, ms) => {
        smooth = smooth * 0.6 + Math.min(1, rms * 8) * 0.4;
        const now = performance.now();
        if (now - lastShown > 60) {
          lastShown = now;
          setLevel(smooth);
        }
        const event = vad.push(rms, ms);
        if (event === "speech") heard = true;
        if (mic.seconds >= maxSeconds || event === "max" || event === "idle" || (options.endOnPause !== false && event === "end")) done(false);
      });
    });
  }, []);

  /** Stop now and keep what was said. */
  const stop = useCallback(() => finishRef.current?.(false), []);
  /** Stop now and throw it away. */
  const cancel = useCallback(() => finishRef.current?.(true), []);

  return { recording, level, record, stop, cancel };
}
