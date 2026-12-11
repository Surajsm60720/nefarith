import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { setTalkOver, talkOverChosen, talkOverOn } from "./bargeIn.ts";
import { ConfirmButton } from "./ConfirmButton.tsx";
import { failureText, idleChoices, lockApi, minutesText, PASSCODE, pageLock, untilText, isLocked, type LockApi, type LockStore } from "./lock.ts";
import { LockGlyph, useLock } from "./LockedPanel.tsx";
import { postNative } from "./nativeBridge.ts";
import { useLineRecorder } from "./useLineRecorder.ts";
import {
  canSkip,
  currentLine,
  doneText,
  enrolmentDone,
  enrolmentHeader,
  enrolmentTarget,
  lastResult,
  LINE_SECONDS,
  lineKept,
  lineSkipped,
  lineTooShort,
  MIN_LINE_SECONDS,
  modelProblem,
  samplesText,
  startEnrolment,
  voiceApi,
  type EnrolWho,
  type Enrolment,
  type VoiceIdView,
  type VoiceProfile,
} from "./voiceId.ts";

const voices = voiceApi();
const locks = lockApi();

/**
 * Settings › Your voice in a browser: her knowing your voice (and others'), the lock on memories,
 * reminders, notes and chats, and talking over her. Mirrors the Mac app's Settings › Your Voice & Lock
 * (YourVoicePane.swift). Inside the Mac app, voices are set up in its own pane, so this points there.
 */
export function YourVoicePanel({ native = false, store = pageLock(), api = locks }: { native?: boolean; store?: LockStore; api?: LockApi }) {
  const [view, setView] = useState<VoiceIdView | null>(null);
  const [error, setError] = useState("");
  const { lock, unlocks } = useLock(store);

  const load = useCallback(async () => {
    const next = await voices.load();
    if (next) {
      setView(next);
      setError("");
    } else setError("Voices didn't load. Check the hub is running.");
  }, []);

  useEffect(() => {
    void load();
    void store.refresh();
  }, [load, store, unlocks]);

  if (native) {
    return (
      <div className="settings-group" id="settings-your-voice">
        <p className="settings-legend">Your voice and the lock</p>
        <p className="logs-note">Set up your voice, other voices and the lock in the Mac app's Settings.</p>
        <button type="button" className="btn" onClick={() => postNative({ type: "open", view: "settings.yourVoice" })}>
          Open Your Voice & Lock
        </button>
      </div>
    );
  }

  return (
    <>
      <VoicesSection view={view} error={error} onChanged={load} store={store} />
      <LockSection store={store} api={api} lock={lock} />
      <TalkOverSection />
    </>
  );
}

// ---------- Voices ----------

function VoicesSection({ view, error, onChanged, store }: { view: VoiceIdView | null; error: string; onChanged: () => Promise<void>; store: LockStore }) {
  const [enrolling, setEnrolling] = useState<Enrolment | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
  const [busy, setBusy] = useState<number | "all" | null>(null);
  const [problem, setProblem] = useState("");
  const owner = view?.profiles.find((profile) => profile.role === "owner") ?? null;
  const guests = view?.profiles.filter((profile) => profile.role === "guest") ?? [];
  const model = view ? modelProblem(view.model) : null;

  /** A change the hub turned away because this device is locked: unlock, then it can be done again. */
  async function guarded(status: number, then: () => Promise<void>) {
    if (status === 423) {
      if (await store.requestUnlock("Unlock to change voices.")) await then();
      return false;
    }
    if (status === 0) setProblem("Can't reach the hub. Check it's running, then try again.");
    else if (status >= 400) setProblem(`That didn't work (${status}). Try again.`);
    return status < 400;
  }

  async function rename(event: FormEvent) {
    event.preventDefault();
    if (!renaming?.name.trim()) return;
    const target = renaming;
    setBusy(target.id);
    const { status } = await voices.rename(target.id, target.name.trim());
    if (await guarded(status, async () => void (await voices.rename(target.id, target.name.trim())))) setProblem("");
    setRenaming(null);
    setBusy(null);
    await onChanged();
  }

  async function remove(profile: VoiceProfile) {
    setBusy(profile.id);
    const { status } = await voices.remove(profile.id);
    await guarded(status, async () => void (await voices.remove(profile.id)));
    setBusy(null);
    await onChanged();
  }

  async function removeAll() {
    setBusy("all");
    const { status } = await voices.removeAll();
    await guarded(status, async () => void (await voices.removeAll()));
    setBusy(null);
    setEnrolling(null);
    await onChanged();
  }

  function start(who: EnrolWho) {
    setProblem("");
    setAdding(null);
    setEnrolling(startEnrolment(who));
  }

  return (
    <div className="settings-group voice-section" id="settings-your-voice">
      <p className="settings-legend">Your voice</p>
      <div className="phones-card">
        <div className="phones-row">
          <div className="phones-row-text">
            <p className="phones-row-title">Recognise my voice</p>
            <p className="logs-note">She'll be relaxed with you and a little more formal with others. A recording could sound like you, so your voice alone never unlocks anything.</p>
          </div>
        </div>
        {error ? <p className="logs-error">{error}</p> : null}
        {!view && !error ? <p className="logs-note">Looking…</p> : null}
        {model ? <p className="logs-note voice-warn">{model}</p> : null}

        {enrolling ? (
          <EnrolCard
            enrolment={enrolling}
            onChange={setEnrolling}
            onFinish={() => {
              setEnrolling(null);
              void onChanged();
            }}
            store={store}
          />
        ) : view ? (
          owner ? (
            <div className="phones-device">
              {renaming?.id === owner.id ? (
                <RenameForm value={renaming.name} label={`New name for ${owner.name}`} busy={busy === owner.id} onChange={(name) => setRenaming({ id: owner.id, name })} onSubmit={rename} onCancel={() => setRenaming(null)} />
              ) : (
                <>
                  <div className="phones-row-text">
                    <p className="phones-device-name">{owner.name} (you)</p>
                    <p className="logs-note">{samplesText(owner)}</p>
                  </div>
                  <div className="phones-actions">
                    <button type="button" className="btn" onClick={() => start({ kind: "more", profileId: owner.id, name: owner.name })} disabled={Boolean(model)}>
                      Read more lines
                    </button>
                    <button type="button" className="btn btn-quiet" onClick={() => setRenaming({ id: owner.id, name: owner.name })}>
                      Rename
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="phones-device">
              <div className="phones-row-text">
                <p className="phones-device-name">Read six short lines out loud</p>
                <p className="logs-note">Three in English, three in Japanese. About half a minute, somewhere quiet, as you'd usually talk to her.</p>
              </div>
              <button type="button" className="btn btn-primary" onClick={() => start({ kind: "owner" })} disabled={Boolean(model)}>
                Set up my voice
              </button>
            </div>
          )
        ) : null}
      </div>

      {view && !enrolling ? (
        <div className="phones-card" role="group" aria-label="Other voices">
          <p className="phones-row-title">Other voices</p>
          {guests.length ? (
            <ul className="phones-devices">
              {guests.map((guest) => (
                <li key={guest.id} className="phones-device">
                  {renaming?.id === guest.id ? (
                    <RenameForm value={renaming.name} label={`New name for ${guest.name}`} busy={busy === guest.id} onChange={(name) => setRenaming({ id: guest.id, name })} onSubmit={rename} onCancel={() => setRenaming(null)} />
                  ) : (
                    <>
                      <div className="phones-row-text">
                        <p className="phones-device-name">{guest.name}</p>
                        <p className="logs-note">{samplesText(guest)}</p>
                      </div>
                      <div className="phones-actions">
                        <button type="button" className="btn btn-quiet" onClick={() => setRenaming({ id: guest.id, name: guest.name })}>
                          Rename
                        </button>
                        <ConfirmButton
                          label="Remove"
                          confirmLabel="Remove?"
                          hint={`Press again to remove ${guest.name}'s voice. Their chats stay.`}
                          confirmAriaLabel={`Remove ${guest.name}'s voice?`}
                          busy={busy === guest.id}
                          baseClass="btn btn-quiet btn-danger"
                          onConfirm={() => void remove(guest)}
                        />
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="logs-note">Add someone you live with, so she knows them by name.</p>
          )}
          {adding !== null ? (
            <form
              className="phones-rename"
              onSubmit={(event) => {
                event.preventDefault();
                const name = adding.trim();
                if (name) start({ kind: "guest", name });
              }}
            >
              <input
                className="phones-rename-input"
                value={adding}
                maxLength={64}
                placeholder="Their name"
                aria-label="Their name"
                autoFocus
                onChange={(event) => setAdding(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") setAdding(null);
                }}
              />
              <button type="submit" className="btn btn-primary" disabled={!adding.trim()}>
                Next
              </button>
              <button type="button" className="btn btn-quiet" onClick={() => setAdding(null)}>
                Cancel
              </button>
            </form>
          ) : (
            <div className="phones-actions">
              <button type="button" className="btn" onClick={() => setAdding("")} disabled={Boolean(model)}>
                Add a voice
              </button>
              {view.profiles.length ? (
                <ConfirmButton
                  label="Delete all voice data"
                  confirmLabel="Delete all?"
                  hint="Press again to delete every voice and recording she knows, yours included. Chats, memories and the lock stay."
                  busy={busy === "all"}
                  baseClass="btn btn-quiet btn-danger"
                  onConfirm={() => void removeAll()}
                />
              ) : null}
            </div>
          )}
          {problem ? <p className="logs-error">{problem}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

function RenameForm(props: { value: string; label: string; busy: boolean; onChange: (name: string) => void; onSubmit: (event: FormEvent) => void; onCancel: () => void }) {
  return (
    <form className="phones-rename" onSubmit={props.onSubmit}>
      <input
        className="phones-rename-input"
        value={props.value}
        maxLength={64}
        aria-label={props.label}
        autoFocus
        onChange={(event) => props.onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") props.onCancel();
        }}
      />
      <button type="submit" className="btn btn-primary" disabled={props.busy || !props.value.trim()}>
        Save
      </button>
      <button type="button" className="btn btn-quiet" onClick={props.onCancel}>
        Cancel
      </button>
    </form>
  );
}

/** Reading the lines, one at a time: record, keep or try again, on to the next. */
export function EnrolCard({ enrolment, onChange, onFinish, store }: { enrolment: Enrolment; onChange: (next: Enrolment) => void; onFinish: () => void; store: LockStore }) {
  const recorder = useLineRecorder();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const done = enrolmentDone(enrolment);
  const result = lastResult(enrolment);
  const line = currentLine(enrolment);
  const japanese = /[぀-ヿ一-鿿]/.test(line.text);

  async function record() {
    setError("");
    const outcome = await recorder.record(LINE_SECONDS);
    if (!outcome.ok) {
      if (outcome.reason !== "cancelled") setError(outcome.text);
      return;
    }
    if (outcome.seconds < MIN_LINE_SECONDS) {
      onChange(lineTooShort(enrolment, "That was too short. Read the whole line."));
      return;
    }
    setSending(true);
    const answer = await voices.sample(outcome.wav, enrolmentTarget(enrolment));
    setSending(false);
    if (answer.kind === "kept") onChange(lineKept(enrolment, answer.profileId));
    else if (answer.kind === "too-short") onChange(lineTooShort(enrolment, answer.note));
    else if (answer.kind === "unlock") {
      setError("Unlock, then record the line again.");
      if (await store.requestUnlock("Unlock to change voices.")) setError("");
    } else if (answer.kind === "owner-exists") setError("There's already a voice set up as yours. Use Read more lines instead.");
    else setError(answer.text);
  }

  const status = recorder.recording
    ? "Listening… read the line, then pause."
    : sending
      ? "Checking…"
      : result?.kind === "too-short"
        ? result.note
        : enrolment.index > 0 && !done
          ? "Kept. Next line."
          : done
            ? ""
            : "Press Record, then read it out.";

  return (
    <div className="enrol" role="group" aria-label={enrolment.who.kind === "guest" ? `Recording ${enrolment.who.name}'s voice` : "Recording your voice"}>
      <div className="enrol-head">
        <p className="enrol-step" aria-live="polite">
          {enrolmentHeader(enrolment)}
        </p>
        <ol className="enrol-progress" aria-label={`${enrolment.results.filter((r) => r?.kind === "kept").length} of ${enrolment.lines.length} lines kept`}>
          {enrolment.results.map((r, index) => (
            <li key={index} className={`enrol-dot${r?.kind === "kept" ? " kept" : r?.kind === "skipped" ? " skipped" : index === enrolment.index ? " now" : ""}`} />
          ))}
        </ol>
      </div>
      {done ? (
        <p className="enrol-done">{doneText(enrolment.who)}</p>
      ) : (
        <>
          {enrolment.who.kind === "guest" && enrolment.index === 0 ? <p className="logs-note">Hand over to {enrolment.who.name}. They can skip lines in a language they won't use with her.</p> : null}
          <div className="enrol-line">
            <p lang={japanese ? "ja" : "en"}>{line.text}</p>
            {line.reading ? <p className="enrol-reading">{line.reading}</p> : null}
          </div>
          <div className="enrol-status">
            {recorder.recording ? <span className="unlock-meter" aria-hidden="true" style={{ ["--level" as string]: recorder.level.toFixed(3) }} /> : null}
            <p className={`logs-note${result?.kind === "too-short" ? " voice-warn" : ""}`} role="status">
              {status}
            </p>
          </div>
        </>
      )}
      {error ? <p className="logs-error">{error}</p> : null}
      <div className="phones-actions">
        {done ? (
          <button type="button" className="btn btn-primary" onClick={onFinish}>
            Done
          </button>
        ) : (
          <>
            {recorder.recording ? (
              <button type="button" className="btn btn-primary" onClick={recorder.stop}>
                Stop
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => void record()} disabled={sending} aria-busy={sending || undefined}>
                {result ? "Try again" : "Record"}
              </button>
            )}
            {canSkip(enrolment) && !recorder.recording ? (
              <button type="button" className="btn btn-quiet" disabled={sending} onClick={() => onChange(lineSkipped(enrolment))}>
                Skip this line
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => {
                recorder.cancel();
                onFinish();
              }}
            >
              {enrolment.index > 0 ? "Stop here" : "Cancel"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// ---------- The lock ----------

type PasscodeAsk = { purpose: "on" | "off" } | { purpose: "change" };

function LockSection({ store, api, lock }: { store: LockStore; api: LockApi; lock: ReturnType<LockStore["get"]>["lock"] }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [asking, setAsking] = useState<PasscodeAsk | null>(null);
  const id = useId();
  const locked = isLocked(lock);

  async function setOn(on: boolean, passcode?: string) {
    setBusy(true);
    const answer = await api.settings(passcode === undefined ? { on } : { on, passcode });
    setBusy(false);
    if (answer.ok) {
      setProblem("");
      setAsking(null);
      store.set(answer.lock);
      return;
    }
    if (answer.reason === "passcode-needed") {
      setAsking({ purpose: on ? "on" : "off" });
      return;
    }
    if (answer.reason === "no-passcode") setProblem("Set your passcode in the Nefarith app on your Mac first.");
    else setProblem(answer.result.ok ? "That didn't work. Try again." : failureText(answer.result));
  }

  async function setIdle(minutes: number) {
    setBusy(true);
    const answer = await api.settings({ idleMinutes: minutes });
    setBusy(false);
    if (answer.ok) {
      setProblem("");
      store.set(answer.lock);
    } else if (answer.status === 423) {
      if (await store.requestUnlock("Unlock to change this.")) await setIdle(minutes);
    } else setProblem(answer.result.ok ? "That didn't save. Try again." : failureText(answer.result));
  }

  return (
    <div className="settings-group voice-section" id="settings-lock">
      <p className="settings-legend">Lock</p>
      <div className="phones-card">
        <div className="phones-row">
          <div className="phones-row-text">
            <p className="phones-row-title" id={`${id}-t`}>
              Lock memories and reminders
            </p>
            <p className="logs-note" id={`${id}-b`}>
              {lock && !lock.hasPasscode
                ? "Set your passcode in the Nefarith app on your Mac. Then you can turn this on here."
                : "People with you can still chat with her, but can't see or change your memories, notes, reminders, chats or settings."}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            className="switch"
            aria-checked={Boolean(lock?.on)}
            aria-labelledby={`${id}-t`}
            aria-describedby={`${id}-b`}
            aria-disabled={busy || !lock?.hasPasscode || undefined}
            onClick={() => {
              if (busy || !lock?.hasPasscode) return;
              void setOn(!lock.on);
            }}
          >
            <span className="switch-thumb" aria-hidden="true" />
          </button>
        </div>

        {asking && asking.purpose !== "change" ? (
          <PasscodeForm
            title={asking.purpose === "off" ? "Enter your passcode to turn the lock off." : "Enter your passcode to turn the lock on."}
            action={asking.purpose === "off" ? "Turn off" : "Turn on"}
            busy={busy}
            onSubmit={(passcode) => setOn(asking.purpose === "on", passcode)}
            onCancel={() => setAsking(null)}
          />
        ) : null}

        {lock?.on ? (
          <div className="phones-row">
            <div className="phones-row-text">
              <p className="phones-row-title lock-state">
                <LockGlyph open={!locked} />
                {locked ? "Locked on this device" : "Unlocked on this device"}
              </p>
              {untilText(lock) ? <p className="logs-note">{untilText(lock)}</p> : null}
            </div>
            {locked ? (
              <button type="button" className="btn" onClick={() => void store.requestUnlock("")}>
                Unlock
              </button>
            ) : (
              <button type="button" className="btn" onClick={() => void store.lockNow()}>
                Lock now
              </button>
            )}
          </div>
        ) : null}

        {lock?.hasPasscode ? (
          <div className="phones-row">
            <div className="phones-row-text">
              <label className="phones-row-title" htmlFor={`${id}-idle`}>
                Lock again after
              </label>
              <p className="logs-note">{locked ? "Unlock to change this." : "If nobody uses this device for that long."}</p>
            </div>
            <select
              id={`${id}-idle`}
              className="voice-select"
              value={lock.idleMinutes}
              disabled={busy || locked}
              onChange={(event) => void setIdle(Number(event.currentTarget.value))}
            >
              {idleChoices(lock.idleMinutes).map((minutes) => (
                <option key={minutes} value={minutes}>
                  {minutesText(minutes)}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        {lock?.hasPasscode ? (
          asking?.purpose === "change" ? (
            <ChangePasscode
              api={api}
              onDone={(next) => {
                setAsking(null);
                store.set(next);
              }}
              onCancel={() => setAsking(null)}
            />
          ) : (
            <div className="phones-row">
              <div className="phones-row-text">
                <p className="phones-row-title">Passcode</p>
                <p className="logs-note">4 to 8 digits. Forgot it? Reset it in the Nefarith app on your Mac.</p>
              </div>
              <button type="button" className="btn" onClick={() => setAsking({ purpose: "change" })}>
                Change
              </button>
            </div>
          )
        ) : null}
        {problem ? <p className="logs-error">{problem}</p> : null}
      </div>
      <p className="logs-note">This keeps things private from people nearby. It doesn't protect against apps on the Mac that runs Nefarith.</p>
    </div>
  );
}

function PasscodeForm({ title, action, busy, onSubmit, onCancel }: { title: string; action: string; busy: boolean; onSubmit: (passcode: string) => Promise<void>; onCancel: () => void }) {
  const [passcode, setPasscode] = useState("");
  const id = useId();
  return (
    <form
      className="voice-passcode"
      onSubmit={(event) => {
        event.preventDefault();
        if (PASSCODE.test(passcode)) void onSubmit(passcode);
      }}
    >
      <label className="logs-note" htmlFor={id}>
        {title}
      </label>
      <div className="phones-rename">
        <input
          id={id}
          className="phones-rename-input"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          maxLength={8}
          autoFocus
          value={passcode}
          onChange={(event) => setPasscode(event.currentTarget.value.replace(/\D/g, "").slice(0, 8))}
          onKeyDown={(event) => {
            if (event.key === "Escape") onCancel();
          }}
        />
        <button type="submit" className="btn btn-primary" disabled={busy || !PASSCODE.test(passcode)} aria-busy={busy || undefined}>
          {action}
        </button>
        <button type="button" className="btn btn-quiet" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ChangePasscode({ api, onDone, onCancel }: { api: LockApi; onDone: (lock: ReturnType<LockStore["get"]>["lock"]) => void; onCancel: () => void }) {
  const [current, setCurrent] = useState("");
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const id = useId();
  const digits = (value: string) => value.replace(/\D/g, "").slice(0, 8);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!PASSCODE.test(first)) return setProblem("Use 4 to 8 digits.");
    if (first !== second) return setProblem("Those don't match. Type the same digits twice.");
    setBusy(true);
    const answer = await api.setPasscode(first, current || undefined);
    setBusy(false);
    if (answer.ok) return onDone(answer.lock);
    if (answer.reason === "passcode-needed") return setProblem("Enter the passcode you use now.");
    setProblem(answer.result.ok ? "That didn't save. Try again." : failureText(answer.result));
  }

  return (
    <form className="voice-passcode" onSubmit={(event) => void submit(event)}>
      <p className="phones-row-title">Change passcode</p>
      <p className="logs-note">Enter the one you use now, then the new one.</p>
      <div className="voice-fields">
        <label htmlFor={`${id}-c`}>Current passcode</label>
        <input id={`${id}-c`} className="phones-rename-input" type="password" inputMode="numeric" autoComplete="off" autoFocus value={current} onChange={(e) => setCurrent(digits(e.currentTarget.value))} />
        <label htmlFor={`${id}-n`}>New passcode</label>
        <input id={`${id}-n`} className="phones-rename-input" type="password" inputMode="numeric" autoComplete="off" value={first} onChange={(e) => setFirst(digits(e.currentTarget.value))} />
        <label htmlFor={`${id}-a`}>Type it again</label>
        <input id={`${id}-a`} className="phones-rename-input" type="password" inputMode="numeric" autoComplete="off" value={second} onChange={(e) => setSecond(digits(e.currentTarget.value))} />
      </div>
      {problem ? (
        <p className="logs-error" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="phones-actions">
        <button type="submit" className="btn btn-primary" disabled={busy || !first || !second} aria-busy={busy || undefined}>
          Change passcode
        </button>
        <button type="button" className="btn btn-quiet" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ---------- Talking over her ----------

function TalkOverSection() {
  const [on, setOn] = useState(talkOverOn);
  const chosen = talkOverChosen();
  const id = useId();
  return (
    <div className="settings-group voice-section">
      <p className="settings-legend">Talking over her</p>
      <div className="phones-card">
        <div className="phones-row">
          <div className="phones-row-text">
            <p className="phones-row-title" id={`${id}-t`}>
              Talk over her to interrupt
            </p>
            <p className="logs-note" id={`${id}-b`}>
              With the mic on, start talking while she speaks: she goes quiet, listens, and answers what you said.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            className="switch"
            aria-checked={on}
            aria-labelledby={`${id}-t`}
            aria-describedby={`${id}-b`}
            onClick={() => {
              setTalkOver(!on);
              setOn(!on);
            }}
          >
            <span className="switch-thumb" aria-hidden="true" />
          </button>
        </div>
      </div>
      <p className="logs-note">
        Best with headphones. On speakers the browser's echo cancelling has to keep her own voice from stopping her; if she stops on her own, turn this off.
        {chosen ? "" : on ? " On because this browser says you're using headphones." : " Browsers can't always tell when you're wearing headphones, so it starts off."}
      </p>
    </div>
  );
}
