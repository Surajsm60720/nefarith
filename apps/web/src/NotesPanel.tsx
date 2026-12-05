import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ConfirmButton } from "./ConfirmButton.tsx";
import {
  countWords,
  editClash,
  NOTE_MAX,
  NoteError,
  noteBy,
  noteErrorText,
  noteProblem,
  noteWhen,
  readNoteList,
  readOneNote,
  type Note,
  type NoteList,
} from "./notes.ts";

type Props = {
  /** Bumped when notes changed elsewhere (a `notes` event, a companion's note tool, the menu bar). */
  refreshKey?: number;
  nameFor: (agentId: string) => string;
  /** New notes are tied to this chat. */
  threadId: string | null;
  /** The latest `notes` event: a change to the note being edited here gets a warning. */
  lastChange?: { id: number; change: "added" | "edited" | "deleted"; seq: number } | null;
};

/** A note this long (or with this many lines) starts folded. */
const FOLD_CHARS = 360;
const FOLD_LINES = 7;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      cache: "no-store",
      ...init,
      headers: init?.body ? { "content-type": "application/json" } : undefined,
    });
  } catch {
    throw new NoteError(0, null, "");
  }
  if (res.status === 204) return null as T;
  const body = (await res.json().catch(() => ({}))) as T & { error?: string; reason?: string };
  if (!res.ok) throw new NoteError(res.status, body.reason ?? null, body.error ?? "");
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

const isSave = (event: KeyboardEvent) => event.key === "Enter" && (event.metaKey || event.ctrlKey);

/** Notes: what you've written down, searchable, with a way to add, change and delete them. */
export function NotesPanel({ refreshKey = 0, nameFor, threadId, lastChange = null }: Props) {
  const [list, setList] = useState<NoteList | null>(null);
  const [loadError, setLoadError] = useState("");
  const [query, setQuery] = useState("");
  /** The search the list shows: `query`, a moment after typing stops. */
  const [searched, setSearched] = useState("");
  const [draft, setDraft] = useState("");
  const [addError, setAddError] = useState("");
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const [editError, setEditError] = useState("");
  /** The note being edited here was changed or deleted somewhere else meanwhile. */
  const [clash, setEditClash] = useState<"edited" | "deleted" | null>(null);
  /** The last change seen when the edit began: only later ones are news. */
  const editSeq = useRef(0);
  const [error, setError] = useState("");
  const [said, setSaid] = useState("");
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const [pending, setPending] = useState<ReadonlySet<number>>(new Set());
  const pendingRef = useRef(new Set<number>());
  const panelRef = useRef<HTMLElement>(null);
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  /** Only the newest list request may land, and none started before a change made here. */
  const loadSeq = useRef(0);

  const refresh = useCallback(async (q: string) => {
    const mine = ++loadSeq.current;
    try {
      const params = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : "";
      const fresh = readNoteList(await request<unknown>(`/api/notes${params}`));
      if (mine !== loadSeq.current) return;
      setList(fresh);
      setLoadError("");
    } catch (err) {
      if (mine !== loadSeq.current) return;
      setLoadError(noteErrorText(err));
    }
  }, []);

  useEffect(() => {
    void refresh(searched);
  }, [refresh, refreshKey, searched]);

  // Someone else (a companion, another tab) changed the note open for editing here: say so rather than overwrite it quietly.
  useEffect(() => {
    const clash = editClash(lastChange, editingId, editSeq.current, lastChange ? pendingRef.current.has(lastChange.id) : false);
    if (clash) setEditClash(clash);
  }, [lastChange, editingId]);

  useEffect(() => {
    if (query === searched) return;
    const timer = window.setTimeout(() => setSearched(query), 180);
    return () => window.clearTimeout(timer);
  }, [query, searched]);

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

  // ---------- Add ----------

  async function add(event?: FormEvent) {
    event?.preventDefault();
    if (adding) return;
    const text = draft.trim();
    const problem = noteProblem(text);
    if (problem) {
      setAddError(problem);
      draftRef.current?.focus();
      return;
    }
    setAdding(true);
    setAddError("");
    loadSeq.current++;
    try {
      await request("/api/notes", { method: "POST", body: JSON.stringify({ text, ...(threadId ? { threadId } : {}) }) });
      setDraft("");
      say("Note saved.");
      draftRef.current?.focus();
    } catch (err) {
      setAddError(noteErrorText(err));
    } finally {
      setAdding(false);
      void refresh(searched);
    }
  }

  // ---------- Edit ----------

  function startEdit(note: Note) {
    if (pendingRef.current.has(note.id)) return;
    editSeq.current = lastChange?.seq ?? 0;
    setEditingId(note.id);
    setEditText(note.text);
    setEditError("");
    setEditClash(null);
    setError("");
  }

  function stopEdit(id: number) {
    setEditingId(null);
    setEditError("");
    setEditClash(null);
    focusLater(`[data-note="${id}"] [data-action="edit"]`);
  }

  async function saveEdit(event: FormEvent | null, note: Note) {
    event?.preventDefault();
    if (pendingRef.current.has(note.id)) return;
    const text = editText.trim();
    const problem = noteProblem(text);
    if (problem) {
      setEditError(problem);
      return;
    }
    if (text === note.text && !clash) {
      stopEdit(note.id);
      return;
    }
    busy(note.id, true);
    setEditError("");
    loadSeq.current++;
    try {
      const body =
        clash === "deleted"
          ? await request<unknown>("/api/notes", { method: "POST", body: JSON.stringify({ text, ...(threadId ? { threadId } : {}) }) })
          : await request<unknown>(`/api/notes/${note.id}`, { method: "PATCH", body: JSON.stringify({ text }) });
      const saved = readOneNote(body);
      if (saved) setList((current) => (current ? { ...current, notes: current.notes.map((n) => (n.id === saved.id ? saved : n)) } : current));
      say("Note changed.");
      stopEdit(note.id);
    } catch (err) {
      setEditError(noteErrorText(err));
    } finally {
      busy(note.id, false);
      void refresh(searched);
    }
  }

  /** Start the edit again from what the note says now. */
  async function loadLatest(id: number) {
    try {
      const fresh = readOneNote(await request<unknown>(`/api/notes/${id}`));
      if (fresh) setEditText(fresh.text);
      setEditClash(null);
    } catch (err) {
      setEditError(noteErrorText(err));
    }
  }

  function onEditKey(event: KeyboardEvent, note: Note) {
    if (isSave(event)) {
      event.preventDefault();
      void saveEdit(null, note);
      return;
    }
    if (event.key !== "Escape") return;
    // Escape cancels the edit; it shouldn't also close the menu.
    event.preventDefault();
    event.stopPropagation();
    stopEdit(note.id);
  }

  // ---------- Delete ----------

  async function remove(note: Note) {
    if (pendingRef.current.has(note.id)) return;
    busy(note.id, true);
    setError("");
    loadSeq.current++;
    // Gone from the list at once; back if the hub says no.
    setList((current) => (current ? { ...current, notes: current.notes.filter((n) => n.id !== note.id), total: Math.max(0, current.total - 1) } : current));
    try {
      await request(`/api/notes/${note.id}`, { method: "DELETE" });
      say("Note deleted.");
      focusLater(searched ? "#notes-search" : "#note-draft");
    } catch (err) {
      // Already gone elsewhere is what was wanted.
      if (!(err instanceof NoteError && err.status === 404)) setError(noteErrorText(err));
    } finally {
      busy(note.id, false);
      void refresh(searched);
    }
  }

  // ---------- View ----------

  function clearSearch() {
    setQuery("");
    setSearched("");
    searchRef.current?.focus();
  }

  function editRow(note: Note, inFlight: true | undefined) {
    return (
      <li key={note.id} data-note={note.id} className="memory-item note-item editing" aria-busy={inFlight}>
        <form className="memory-edit" noValidate onSubmit={(event) => void saveEdit(event, note)} onKeyDown={(event) => onEditKey(event, note)}>
          <label className="sr-only" htmlFor={`note-edit-${note.id}`}>
            Note
          </label>
          <textarea
            id={`note-edit-${note.id}`}
            value={editText}
            rows={Math.min(10, Math.max(3, editText.split("\n").length + 1))}
            maxLength={NOTE_MAX}
            autoFocus
            aria-invalid={Boolean(editError) || undefined}
            aria-describedby={editError ? `note-edit-error-${note.id}` : `note-edit-hint-${note.id}`}
            onChange={(event) => {
              setEditText(event.target.value);
              if (editError) setEditError("");
            }}
          />
          <p className="sr-only" id={`note-edit-hint-${note.id}`}>
            Command Return saves, Escape cancels.
          </p>
          {clash ? (
            <p className="logs-error note-clash" role="alert">
              {clash === "deleted"
                ? "This note was deleted somewhere else. Save puts it back as you have it here."
                : "This note was changed somewhere else. Save replaces that change with yours."}{" "}
              {clash === "edited" ? (
                <button type="button" className="btn btn-quiet" onClick={() => void loadLatest(note.id)}>
                  Use the new version
                </button>
              ) : null}
            </p>
          ) : null}
          {editError ? (
            <p className="logs-error" id={`note-edit-error-${note.id}`} role="alert">
              {editError}
            </p>
          ) : null}
          <div className="memory-actions">
            <button type="button" className="btn btn-quiet" onClick={() => stopEdit(note.id)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" aria-disabled={inFlight} aria-busy={inFlight} disabled={!editText.trim()}>
              Save
            </button>
          </div>
        </form>
      </li>
    );
  }

  function row(note: Note) {
    const inFlight = pending.has(note.id) || undefined;
    if (editingId === note.id) return editRow(note, inFlight);
    const long = note.text.length > FOLD_CHARS || note.text.split("\n").length > FOLD_LINES;
    const unfolded = open.has(note.id);
    const when = noteWhen(note.updatedAt);
    return (
      <li key={note.id} data-note={note.id} className="memory-item note-item" aria-busy={inFlight}>
        <p className={`memory-text note-body${long && !unfolded ? " folded" : ""}`} id={`note-text-${note.id}`}>
          {note.text}
        </p>
        {long ? (
          <button
            type="button"
            className="note-more"
            aria-expanded={unfolded}
            aria-controls={`note-text-${note.id}`}
            onClick={() => setOpen((current) => (current.has(note.id) ? new Set([...current].filter((id) => id !== note.id)) : new Set([...current, note.id])))}
          >
            {unfolded ? "Show less" : "Show all"}
          </button>
        ) : null}
        <div className="memory-meta">
          <span className="memory-source">
            {noteBy(note, nameFor)}
            {when ? (
              <>
                {" · "}
                <time className="memory-date" dateTime={note.updatedAt}>
                  {when}
                </time>
              </>
            ) : null}
          </span>
          <span className="memory-actions">
            <ConfirmButton
              label="Delete"
              confirmLabel="Delete?"
              hint="Press again to delete this note."
              ariaLabel={`Delete note: ${note.text.slice(0, 60)}`}
              confirmAriaLabel="Delete this note? Press again to delete."
              className="memory-forget"
              busy={inFlight}
              onConfirm={() => void remove(note)}
            />
            <span className="memory-gap" aria-hidden="true" />
            <button
              type="button"
              className="btn memory-edit-button"
              data-action="edit"
              aria-disabled={inFlight}
              aria-label={`Edit note: ${note.text.slice(0, 60)}`}
              onClick={() => startEdit(note)}
            >
              <PencilGlyph />
              Edit
            </button>
          </span>
        </div>
      </li>
    );
  }

  const notes = list?.notes ?? [];
  const searching = Boolean(searched.trim());

  return (
    <section className="memory-panel notes-panel" aria-label="Notes" ref={panelRef}>
      <div className="logs-head">
        <div>
          <p className="logs-title">Notes</p>
          <p className="logs-sub">Kept word for word. Or ask a companion: “make a note…”</p>
        </div>
      </div>

      <form className="note-add" onSubmit={(event) => void add(event)} noValidate>
        <label className="sr-only" htmlFor="note-draft">
          New note
        </label>
        <textarea
          id="note-draft"
          ref={draftRef}
          value={draft}
          rows={draft.includes("\n") ? Math.min(8, draft.split("\n").length + 1) : 2}
          maxLength={NOTE_MAX}
          placeholder="Write a note…"
          aria-invalid={Boolean(addError) || undefined}
          aria-describedby={addError ? "note-add-error" : "note-add-hint"}
          onChange={(event) => {
            setDraft(event.target.value);
            if (addError) setAddError("");
          }}
          onKeyDown={(event) => {
            if (isSave(event)) {
              event.preventDefault();
              void add();
            } else if (event.key === "Escape" && draft) {
              // Keep what's written: Escape only leaves the box (the menu closes on the next one).
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.blur();
            }
          }}
        />
        <p className="sr-only" id="note-add-hint">
          Command Return adds it.
        </p>
        <button type="submit" className="btn btn-primary" aria-disabled={adding || undefined} aria-busy={adding || undefined}>
          Add note
        </button>
        {addError ? (
          <p className="logs-error note-add-error" id="note-add-error" role="alert">
            {addError}
          </p>
        ) : null}
      </form>

      <div className="note-search" role="search">
        <label className="sr-only" htmlFor="notes-search">
          Search notes
        </label>
        <input
          id="notes-search"
          ref={searchRef}
          type="search"
          value={query}
          maxLength={200}
          placeholder="Search notes"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            // Escape clears the search first; the menu closes on the next one.
            if (event.key === "Escape" && query) {
              event.preventDefault();
              event.stopPropagation();
              clearSearch();
            }
          }}
        />
      </div>

      {error ? (
        <p className="logs-error" role="alert">
          {error}
        </p>
      ) : null}
      <p className={said ? "logs-note memory-said" : "sr-only"} aria-live="polite">
        {said}
      </p>

      {list === null ? (
        loadError ? (
          <p className="logs-empty">
            <span className="logs-error">Couldn't load notes. {loadError}</span>{" "}
            <button type="button" className="btn btn-quiet" onClick={() => void refresh(searched)}>
              Try again
            </button>
          </p>
        ) : (
          <p className="logs-empty">Loading…</p>
        )
      ) : (
        <>
          {loadError ? <p className="logs-error">Couldn't refresh. {loadError}</p> : null}
          {list.total > 0 && notes.length > 0 ? (
            <p className="note-count" aria-live="polite">
              {!searching && notes.length < list.total ? `Showing ${notes.length} of ${list.total} notes` : countWords(notes.length, list.total, searching)}
            </p>
          ) : null}
          {notes.length ? (
            <ul className="memory-list" aria-label={searching ? "Matching notes" : "Notes"}>
              {notes.map(row)}
            </ul>
          ) : searching ? (
            <p className="logs-empty">
              No notes match “{searched.trim()}”.{" "}
              <button type="button" className="btn btn-quiet" onClick={clearSearch}>
                Clear search
              </button>
            </p>
          ) : (
            <p className="logs-empty">No notes yet. Write one above, or ask a companion: “make a note…”</p>
          )}
        </>
      )}
    </section>
  );
}
