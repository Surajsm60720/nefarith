import { useEffect, useReducer, useRef, useState, type FormEvent } from "react";
import { INITIAL_UNLOCK, lockApi, PASSCODE, pageLock, unlockStep, type LockApi, type LockStore, type UnlockResult } from "./lock.ts";
import { LockGlyph, useLock } from "./LockedPanel.tsx";
import { useLineRecorder } from "./useLineRecorder.ts";

/** The longest the unlock words may take to say (the hub allows 8 s). */
const PHRASE_SECONDS = 6;

/**
 * The unlock sheet: the passcode, or saying two words the hub just gave this page. Opens whenever
 * something asks the lock store to unlock (a locked tab, a locked chat, the top bar, Settings), and
 * closes once unlocked. A modal <dialog>: focus stays inside it, Escape closes it, and focus goes back
 * where it was. In the Mac app the words and Touch ID are the app's own, so it offers those there ("Unlock on this Mac").
 */
export function UnlockSheet({ store = pageLock(), api = defaultApi, native = false, onNativeUnlock }: { store?: LockStore; api?: LockApi; native?: boolean; onNativeUnlock?: () => void }) {
  const { ask } = useLock(store);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [state, dispatch] = useReducer(unlockStep, INITIAL_UNLOCK);
  const [passcode, setPasscode] = useState("");
  const [unlocked, setUnlocked] = useState(false);
  const recorder = useLineRecorder();
  const open = ask !== null;

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) {
      dispatch({ type: "open" });
      setPasscode("");
      setUnlocked(false);
      node.showModal?.();
      requestAnimationFrame(() => input.current?.focus());
    } else if (!open && node.open) {
      recorder.cancel();
      node.close();
    }
  }, [open, ask?.seq]);

  // Counting down a wait, once a second.
  useEffect(() => {
    if (state.waitUntil === null) return;
    const timer = window.setInterval(() => dispatch({ type: "tick", now: Date.now() }), 1000);
    return () => window.clearInterval(timer);
  }, [state.waitUntil]);

  function finish(result: UnlockResult) {
    dispatch({ type: "result", result, now: Date.now() });
    if (!result.ok) {
      if (state.mode === "passcode" || result.kind === "not-owner" || result.kind === "unsure" || result.kind === "no-voice") {
        setPasscode("");
        requestAnimationFrame(() => input.current?.focus());
      }
      return;
    }
    setUnlocked(true);
    // A moment to see it worked, then the sheet goes and whatever asked sends again.
    window.setTimeout(() => {
      if (result.lock) store.set(result.lock);
      else void store.refresh();
    }, 450);
  }

  async function submitPasscode(event: FormEvent) {
    event.preventDefault();
    if (state.step === "checking" || state.waitUntil !== null || !PASSCODE.test(passcode)) return;
    dispatch({ type: "check" });
    finish(await api.unlockWithPasscode(passcode));
  }

  async function getWords() {
    dispatch({ type: "fetch" });
    const answer = await api.phrase();
    if (answer.ok) dispatch({ type: "phrase", phrase: answer.phrase });
    else finish(answer);
  }

  async function sayWords() {
    if (!state.phrase) return;
    if (Date.now() > state.phrase.expiresAt) {
      void getWords();
      return;
    }
    dispatch({ type: "record" });
    const outcome = await recorder.record(PHRASE_SECONDS);
    if (!outcome.ok) {
      if (outcome.reason === "cancelled") dispatch({ type: "stopped" });
      else dispatch({ type: "mic-failed", text: outcome.text });
      return;
    }
    dispatch({ type: "check" });
    finish(await api.unlockWithPhrase(outcome.wav));
  }

  const waiting = state.waitUntil !== null;
  const checking = state.step === "checking";
  const why = ask?.why || "Unlock to see your memories, notes, reminders and chats.";

  return (
    <dialog
      ref={dialog}
      className="unlock-sheet"
      aria-labelledby="unlock-title"
      aria-describedby="unlock-why"
      onCancel={(event) => {
        event.preventDefault();
        recorder.cancel();
        store.dismiss();
      }}
      onClick={(event) => {
        // A click on the backdrop (outside the card) closes it.
        if (event.target === dialog.current) {
          recorder.cancel();
          store.dismiss();
        }
      }}
    >
      <div className="unlock-card">
        <div className="unlock-head">
          <span className={`unlock-mark${unlocked ? " open" : ""}`} aria-hidden="true">
            <LockGlyph open={unlocked} className="unlock-mark-glyph" />
          </span>
          <h2 className="unlock-title" id="unlock-title">
            {unlocked ? "Unlocked" : state.mode === "phrase" ? "Say the words" : "Enter your passcode"}
          </h2>
          <p className="unlock-why" id="unlock-why">
            {unlocked ? "Your things are showing again on this device." : why}
          </p>
        </div>

        {unlocked ? null : state.mode === "passcode" ? (
          <form className="unlock-form" onSubmit={(event) => void submitPasscode(event)}>
            <label className="sr-only" htmlFor="unlock-passcode">
              Passcode
            </label>
            <input
              ref={input}
              id="unlock-passcode"
              className="unlock-input"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              pattern="[0-9]*"
              maxLength={8}
              placeholder="4 to 8 digits"
              value={passcode}
              disabled={waiting}
              aria-invalid={state.message?.tone === "error" && !waiting ? true : undefined}
              aria-describedby="unlock-message"
              onChange={(event) => setPasscode(event.currentTarget.value.replace(/\D/g, "").slice(0, 8))}
            />
            <button type="submit" className="btn btn-primary btn-lg unlock-go" disabled={waiting || !PASSCODE.test(passcode)} aria-busy={checking || undefined}>
              {checking ? "Checking…" : "Unlock"}
            </button>
          </form>
        ) : (
          <div className="unlock-phrase">
            {state.phrase ? (
              <div className="unlock-words">
                <p lang={state.phrase.lang === "jp" ? "ja" : "en"}>{state.phrase.text}</p>
                {state.phrase.reading ? <p className="unlock-reading">{state.phrase.reading}</p> : null}
              </div>
            ) : (
              <p className="logs-note">{state.step === "fetching" ? "Getting your words…" : "Get two words to say. They work once, for a minute."}</p>
            )}
            {state.step === "recording" ? (
              <div className="unlock-listening">
                <span className="unlock-meter" aria-hidden="true" style={{ ["--level" as string]: recorder.level.toFixed(3) }} />
                <span>Listening… say the words.</span>
                <button type="button" className="btn" onClick={recorder.stop}>
                  Done
                </button>
              </div>
            ) : state.phrase ? (
              <button type="button" className="btn btn-primary btn-lg" onClick={() => void sayWords()} disabled={waiting || checking} aria-busy={checking || undefined}>
                {checking ? "Checking…" : "Say them now"}
              </button>
            ) : (
              <button type="button" className="btn btn-primary btn-lg" onClick={() => void getWords()} disabled={waiting || state.step === "fetching"} aria-busy={state.step === "fetching" || undefined}>
                Get words
              </button>
            )}
          </div>
        )}

        <p className={`unlock-message${state.message ? ` ${state.message.tone}` : ""}`} id="unlock-message" role="status" aria-live="polite">
          {unlocked ? "" : (state.message?.text ?? "")}
        </p>

        {unlocked ? null : (
          <div className="unlock-actions">
            {native ? (
              onNativeUnlock ? (
                <button type="button" className="btn btn-quiet" onClick={onNativeUnlock}>
                  Unlock on this Mac
                </button>
              ) : null
            ) : state.mode === "passcode" ? (
              <button type="button" className="btn btn-quiet" disabled={waiting} onClick={() => void getWords()}>
                Say words instead
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-quiet"
                onClick={() => {
                  recorder.cancel();
                  dispatch({ type: "mode", mode: "passcode" });
                  requestAnimationFrame(() => input.current?.focus());
                }}
              >
                Use passcode
              </button>
            )}
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => {
                recorder.cancel();
                store.dismiss();
              }}
            >
              Not now
            </button>
          </div>
        )}
        {!unlocked && state.mode === "phrase" ? <p className="logs-note unlock-foot">Your voice alone never unlocks: the words have to be new, and said by you.</p> : null}
        {!unlocked && state.mode === "passcode" ? <p className="logs-note unlock-foot">Forgot your passcode? Reset it in the Mac app, in Settings › Your Voice &amp; Lock.</p> : null}
      </div>
    </dialog>
  );
}

const defaultApi = lockApi();
