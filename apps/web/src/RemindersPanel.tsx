import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  draftProblem,
  liveUndos,
  readLists,
  recentTag,
  ReminderError,
  reminderErrorText,
  sentenceCase,
  setBy,
  suggestedTime,
  toLocalInput,
  undosFromLists,
  undoWords,
  untilWords,
  UNDO_MARGIN_MS,
  type Reminder,
  type ReminderLists,
  type ReminderUndo,
} from "./reminders.ts";

type Props = {
  /** Bumped when something elsewhere changed reminders (a nudge, a reply that set one). */
  refreshKey?: number;
  nameFor: (agentId: string) => string;
  /** New reminders go off in this chat. */
  threadId: string | null;
  /** A reminder was changed here (so a nudge for it can go). */
  onChanged?: (reminder: Reminder) => void;
};

const TEXT_MAX = 200;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      cache: "no-store",
      ...init,
      headers: init?.body ? { "content-type": "application/json" } : undefined,
    });
  } catch {
    throw new ReminderError(0, null, "");
  }
  const body = (await res.json().catch(() => ({}))) as T & { error?: string; reason?: string };
  if (!res.ok) throw new ReminderError(res.status, body.reason ?? null, body.error ?? "");
  return body;
}

function PencilGlyph() {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" focusable="false">
      <path
        d="M10.8 2.2a1.6 1.6 0 0 1 2.3 0l.7.7a1.6 1.6 0 0 1 0 2.3l-7.6 7.6-3.4.8.8-3.4z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Reminders: what's coming up, what went off this week, and a way to add one. */
export function RemindersPanel({ refreshKey = 0, nameFor, threadId, onChanged }: Props) {
  const [lists, setLists] = useState<ReminderLists | null>(null);
  const [loadError, setLoadError] = useState("");
  const [draft, setDraft] = useState("");
  const [draftAt, setDraftAt] = useState(() => suggestedTime());
  const [addError, setAddError] = useState("");
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const [editAt, setEditAt] = useState("");
  const [editError, setEditError] = useState("");
  const [error, setError] = useState("");
  const [said, setSaid] = useState("");
  const [pending, setPending] = useState<ReadonlySet<number>>(new Set());
  const pendingRef = useRef(new Set<number>());
  const [undos, setUndos] = useState<ReminderUndo[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const panelRef = useRef<HTMLElement>(null);
  const draftRef = useRef<HTMLInputElement>(null);
  /** Only the newest list request may land, and none started before a change made here. */
  const loadSeq = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++loadSeq.current;
    try {
      const fresh = readLists(await request<unknown>("/api/reminders"));
      if (mine !== loadSeq.current) return;
      setLists(fresh);
      setUndos(undosFromLists(fresh));
      setLoadError("");
      setNow(Date.now());
    } catch (err) {
      if (mine !== loadSeq.current) return;
      setLoadError(reminderErrorText(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshKey]);

  // "in 5 min" stays true, and what went off moves down, while the panel is open.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 30_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  // Each Undo leaves the bar when its time is up.
  useEffect(() => {
    if (!undos.length) return;
    const next = Math.min(...undos.map((undo) => undo.endsAt));
    const timer = window.setTimeout(() => setUndos((current) => liveUndos(current)), Math.max(0, next - Date.now()));
    return () => window.clearTimeout(timer);
  }, [undos]);

  const saidTimer = useRef<number | null>(null);
  function say(text: string) {
    setSaid(text);
    if (saidTimer.current) window.clearTimeout(saidTimer.current);
    saidTimer.current = window.setTimeout(() => setSaid(""), 6000);
  }
  useEffect(
    () => () => {
      if (saidTimer.current) window.clearTimeout(saidTimer.current);
    },
    [],
  );

  function busy(id: number, on: boolean) {
    if (on) pendingRef.current.add(id);
    else pendingRef.current.delete(id);
    setPending(new Set(pendingRef.current));
  }

  function focusLater(selector: string) {
    requestAnimationFrame(() => panelRef.current?.querySelector<HTMLElement>(selector)?.focus());
  }

  /** Run an action on one reminder; on success reload, on failure say why. */
  async function act(id: number, run: () => Promise<{ reminder?: unknown } | null>, done: string): Promise<boolean> {
    if (pendingRef.current.has(id)) return false;
    busy(id, true);
    setError("");
    loadSeq.current++;
    try {
      const body = await run();
      const changed = body?.reminder ? readLists({ pending: [body.reminder] }).pending[0] : undefined;
      if (changed) onChanged?.(changed);
      say(done);
      return true;
    } catch (err) {
      setError(reminderErrorText(err));
      return false;
    } finally {
      busy(id, false);
      void refresh();
    }
  }

  // ---------- Add ----------

  async function add(event: FormEvent) {
    event.preventDefault();
    if (adding) return;
    const text = draft.trim();
    const problem = draftProblem(text, draftAt);
    if (problem) {
      setAddError(problem);
      draftRef.current?.focus();
      return;
    }
    setAdding(true);
    setAddError("");
    loadSeq.current++;
    try {
      const body = await request<{ reminder: unknown }>("/api/reminders", {
        method: "POST",
        body: JSON.stringify({ text, at: draftAt, ...(threadId ? { threadId } : {}) }),
      });
      const saved = readLists({ pending: [body.reminder] }).pending[0];
      setDraft("");
      setDraftAt(suggestedTime());
      say(saved ? `Reminder set for ${saved.dueLocal}.` : "Reminder set.");
      draftRef.current?.focus();
    } catch (err) {
      setAddError(reminderErrorText(err));
    } finally {
      setAdding(false);
      void refresh();
    }
  }

  // ---------- Edit ----------

  function startEdit(reminder: Reminder) {
    if (pendingRef.current.has(reminder.id)) return;
    setEditingId(reminder.id);
    setEditText(reminder.text);
    // One that went off needs a new time: start from the next sensible one.
    setEditAt(reminder.status === "fired" ? suggestedTime() : toLocalInput(new Date(reminder.dueAt)));
    setEditError("");
    setError("");
  }

  function stopEdit(id: number) {
    setEditingId(null);
    setEditError("");
    focusLater(`[data-reminder="${id}"] [data-action="edit"]`);
  }

  async function saveEdit(event: FormEvent, reminder: Reminder) {
    event.preventDefault();
    const text = editText.trim();
    const timeChanged = reminder.status === "fired" || editAt !== toLocalInput(new Date(reminder.dueAt));
    const problem = draftProblem(text, editAt);
    if (problem && (timeChanged || !text)) {
      setEditError(problem);
      return;
    }
    const patch = { ...(text !== reminder.text ? { text } : {}), ...(timeChanged ? { at: editAt } : {}) };
    if (!Object.keys(patch).length) {
      stopEdit(reminder.id);
      return;
    }
    busy(reminder.id, true);
    setEditError("");
    loadSeq.current++;
    try {
      const body = await request<{ reminder: unknown }>(`/api/reminders/${reminder.id}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      const saved = readLists({ pending: [body.reminder] }).pending[0];
      if (reminder.status === "fired") onChanged?.(saved ?? { ...reminder, status: "pending" });
      say(saved ? `Saved. ${sentenceCase(saved.dueLocal)}.` : "Saved.");
      stopEdit(reminder.id);
    } catch (err) {
      setEditError(reminderErrorText(err));
    } finally {
      busy(reminder.id, false);
      void refresh();
    }
  }

  function onEditKey(event: KeyboardEvent, id: number) {
    if (event.key !== "Escape") return;
    // Escape cancels the edit; it shouldn't also close the menu.
    event.preventDefault();
    event.stopPropagation();
    stopEdit(id);
  }

  // ---------- Done, delete, undo ----------

  function markDone(reminder: Reminder) {
    void act(
      reminder.id,
      () => request(`/api/reminders/${reminder.id}/done`, { method: "POST" }),
      `Done: ${reminder.text}.`,
    );
    focusLater(".reminder-add input");
  }

  async function remove(reminder: Reminder) {
    if (pendingRef.current.has(reminder.id)) return;
    busy(reminder.id, true);
    setError("");
    loadSeq.current++;
    // Gone from the list at once; back if the hub says no.
    setLists((current) =>
      current ? { ...current, pending: current.pending.filter((r) => r.id !== reminder.id), recent: current.recent.filter((r) => r.id !== reminder.id) } : current,
    );
    try {
      const body = await request<{ undoMs: number; restoreBefore: string }>(`/api/reminders/${reminder.id}`, { method: "DELETE" });
      const endsAt = Date.now() + (body.undoMs ?? 600_000) - UNDO_MARGIN_MS;
      setUndos((current) => [...liveUndos(current).filter((u) => u.id !== reminder.id), { id: reminder.id, text: reminder.text, endsAt }]);
      say(`Deleted “${reminder.text}”. Undo is above the list for ${Math.round((body.undoMs ?? 600_000) / 60_000)} minutes.`);
      onChanged?.({ ...reminder, status: "cancelled" });
      focusLater(".reminders-undo button");
    } catch (err) {
      setError(reminderErrorText(err));
    } finally {
      busy(reminder.id, false);
      void refresh();
    }
  }

  async function undo() {
    const live = liveUndos(undos);
    if (!live.length) return;
    loadSeq.current++;
    setError("");
    let back = 0;
    let failure: unknown = null;
    for (const item of live) {
      try {
        await request(`/api/reminders/${item.id}/restore`, { method: "POST" });
        back += 1;
      } catch (err) {
        failure = err;
      }
    }
    setUndos([]);
    if (back) say(back === 1 && live.length === 1 ? `Brought back “${live[0]!.text}”.` : `Brought back ${back} reminders.`);
    if (failure) setError(reminderErrorText(failure));
    focusLater(".reminder-add input");
    void refresh();
  }

  // ---------- View ----------

  const upcoming = lists?.pending ?? [];
  const recent = lists?.recent ?? [];
  const minAt = toLocalInput(new Date(now + 60_000));

  /** The edit form in place of a row: words and time for one coming up, a new time for one that went off. */
  function editRow(reminder: Reminder, inFlight: true | undefined) {
    const again = reminder.status === "fired";
    return (
      <li key={reminder.id} data-reminder={reminder.id} className="memory-item reminder-item editing" aria-busy={inFlight}>
        <form className="reminder-edit" noValidate onSubmit={(event) => void saveEdit(event, reminder)} onKeyDown={(event) => onEditKey(event, reminder.id)}>
          <label className="reminder-field">
            <span>Remind me to</span>
            <input
              value={editText}
              maxLength={TEXT_MAX}
              autoFocus={!again}
              aria-invalid={Boolean(editError) || undefined}
              aria-describedby={editError ? `reminder-edit-error-${reminder.id}` : undefined}
              onChange={(event) => setEditText(event.target.value)}
            />
          </label>
          <label className="reminder-field">
            <span>{again ? "Remind me again" : "When"}</span>
            <input
              type="datetime-local"
              value={editAt}
              min={minAt}
              autoFocus={again}
              aria-describedby={editError ? `reminder-edit-error-${reminder.id}` : undefined}
              onChange={(event) => {
                setEditAt(event.target.value);
                if (editError) setEditError("");
              }}
            />
          </label>
          {editError ? (
            <p className="logs-error" id={`reminder-edit-error-${reminder.id}`} role="alert">
              {editError}
            </p>
          ) : null}
          <div className="memory-actions">
            <button type="button" className="btn btn-quiet" onClick={() => stopEdit(reminder.id)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" aria-disabled={inFlight} disabled={!editText.trim()}>
              Save
            </button>
          </div>
        </form>
      </li>
    );
  }

  function row(reminder: Reminder) {
    const inFlight = pending.has(reminder.id) || undefined;
    if (editingId === reminder.id) return editRow(reminder, inFlight);
    // "in 2 h" helps today; past a day the date already says it.
    const soon = Date.parse(reminder.dueAt) - now < 86_400_000 ? untilWords(reminder.dueAt, now) : "";
    return (
      <li key={reminder.id} data-reminder={reminder.id} className="memory-item reminder-item" aria-busy={inFlight}>
        <p className="memory-text">{sentenceCase(reminder.text)}</p>
        <p className="reminder-when">
          {sentenceCase(reminder.dueLocal)}
          {soon && soon !== "now" ? <span className="reminder-soon"> · {soon}</span> : null}
        </p>
        <div className="memory-meta">
          <span className="memory-source">{setBy(reminder, nameFor)}</span>
          <span className="memory-actions">
            {/* Delete leads, away from Done and Edit; Undo is above the list. */}
            <button
              type="button"
              className="btn btn-quiet memory-forget"
              aria-disabled={inFlight}
              aria-label={`Delete: ${reminder.text}`}
              onClick={() => void remove(reminder)}
            >
              Delete
            </button>
            <span className="memory-gap" aria-hidden="true" />
            <button
              type="button"
              className="btn btn-quiet"
              data-action="done"
              aria-disabled={inFlight}
              aria-label={`Done: ${reminder.text}`}
              onClick={() => markDone(reminder)}
            >
              Done
            </button>
            <button
              type="button"
              className="btn memory-edit-button"
              data-action="edit"
              aria-disabled={inFlight}
              aria-label={`Edit: ${reminder.text}`}
              onClick={() => startEdit(reminder)}
            >
              <PencilGlyph />
              Edit
            </button>
          </span>
        </div>
      </li>
    );
  }

  function recentRow(reminder: Reminder) {
    const tag = recentTag(reminder);
    const inFlight = pending.has(reminder.id) || undefined;
    if (editingId === reminder.id) return editRow(reminder, inFlight);
    return (
      <li key={reminder.id} data-reminder={reminder.id} className={`memory-item reminder-item past tone-${tag.tone}`} aria-busy={inFlight}>
        <p className="memory-text">
          {tag.tone === "done" ? <span className="sr-only">Done: </span> : null}
          {sentenceCase(reminder.text)}
        </p>
        <div className="memory-meta">
          <span className="memory-source">
            <span className="reminder-tag">{tag.label}</span> · {reminder.dueLocal}
            {reminder.agentId ? ` · ${nameFor(reminder.agentId)}` : ""}
          </span>
          {reminder.status === "fired" ? (
            <span className="memory-actions">
              <button
                type="button"
                className="btn memory-edit-button"
                data-action="edit"
                aria-disabled={inFlight}
                aria-label={`New time: ${reminder.text}`}
                onClick={() => startEdit(reminder)}
              >
                New time
              </button>
              <button
                type="button"
                className="btn btn-quiet"
                aria-disabled={inFlight}
                aria-label={`Mark done: ${reminder.text}`}
                onClick={() => markDone(reminder)}
              >
                Mark done
              </button>
            </span>
          ) : null}
        </div>
      </li>
    );
  }

  const live = undos;

  return (
    <section className="memory-panel reminders-panel" aria-label="Reminders" ref={panelRef}>
      <div className="logs-head">
        <div>
          <p className="logs-title">Reminders</p>
          <p className="logs-sub">They go off while Nefarith is running, even with this page closed, and she says them on your Mac or phone.</p>
        </div>
      </div>

      <form className="reminder-add" onSubmit={(event) => void add(event)} noValidate>
        <label className="sr-only" htmlFor="reminder-draft">
          What to be reminded about
        </label>
        <input
          id="reminder-draft"
          ref={draftRef}
          value={draft}
          maxLength={TEXT_MAX}
          placeholder="Remind me to…"
          aria-invalid={Boolean(addError) || undefined}
          aria-describedby={addError ? "reminder-add-error" : undefined}
          onChange={(event) => {
            setDraft(event.target.value);
            if (addError) setAddError("");
          }}
        />
        <label className="sr-only" htmlFor="reminder-at">
          When
        </label>
        <input
          id="reminder-at"
          type="datetime-local"
          value={draftAt}
          min={minAt}
          onChange={(event) => {
            setDraftAt(event.target.value);
            if (addError) setAddError("");
          }}
        />
        <button type="submit" className="btn btn-primary btn-lg" aria-disabled={adding || undefined} aria-busy={adding || undefined}>
          Add
        </button>
        {addError ? (
          <p className="logs-error reminder-add-error" id="reminder-add-error" role="alert">
            {addError}
          </p>
        ) : null}
      </form>

      {error ? (
        <p className="logs-error" role="alert">
          {error}
        </p>
      ) : null}
      <p className={said ? "logs-note memory-said" : "sr-only"} aria-live="polite">
        {said}
      </p>

      {lists === null ? (
        loadError ? (
          <p className="logs-empty">
            <span className="logs-error">Couldn't load reminders. {loadError}</span>{" "}
            <button type="button" className="btn btn-quiet" onClick={() => void refresh()}>
              Try again
            </button>
          </p>
        ) : (
          <p className="logs-empty">Loading…</p>
        )
      ) : (
        <>
          {loadError ? <p className="logs-error">Couldn't refresh. {loadError}</p> : null}
          {live.length ? (
            <div className="chats-undo reminders-undo" role="group" aria-label="Deleted">
              <p className="chats-undo-text">{undoWords(live)}</p>
              <button type="button" className="btn btn-primary" onClick={() => void undo()}>
                Undo
              </button>
              <span
                key={live.at(-1)!.id}
                className="chats-undo-clock"
                aria-hidden="true"
                style={{ animationDuration: `${Math.max(0, live.at(-1)!.endsAt - Date.now())}ms` }}
              />
            </div>
          ) : null}
          <h3 className="reminders-heading">Coming up</h3>
          {upcoming.length ? (
            <ul className="memory-list" aria-label="Coming up">
              {upcoming.map(row)}
            </ul>
          ) : (
            <p className="logs-empty">Nothing coming up. Add one above, or ask a companion: “remind me to call mum at 6”.</p>
          )}


          {recent.length ? (
            <>
              <h3 className="reminders-heading">Past week</h3>
              <ul className="memory-list" aria-label="Past week">
                {recent.map(recentRow)}
              </ul>
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
