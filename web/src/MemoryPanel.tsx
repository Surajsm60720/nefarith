import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  MEMORY_FILTERS,
  MEMORY_KINDS,
  addOutcome,
  alreadyHandled,
  cleanKey,
  emptyText,
  filterMemories,
  friendlyError,
  keyLabel,
  kindLabel,
  labelHolder,
  mergeFresh,
  neighbourId,
  normalizeMemory,
  proposedCount,
  replaceMemory,
  withoutMemory,
  type Memory,
  type MemoryFilter,
  type MemoryKind,
} from "./memory.ts";

type Friendship = {
  points: number;
  level: string;
  next: number | null;
  dailyCap: number;
};

type Props = {
  refreshKey?: number;
  /** Short display name for an agent id, e.g. "nef" → "Nef". */
  nameFor: (agentId: string) => string;
  filter: MemoryFilter;
  onFilter: (filter: MemoryFilter) => void;
  /** A proposal was answered here, so the chat can stop asking. */
  onDecided?: (memoryId: number, verdict: "accepted" | "rejected") => void;
  /** A companion's correction was undone here, so the chat's "Updated" note can say so. */
  onUndone?: (memoryId: number) => void;
};

class HubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      cache: "no-store",
      ...init,
      headers: init?.body ? { "content-type": "application/json" } : undefined,
    });
  } catch {
    throw new HubError(0, "");
  }
  if (res.status === 204) return {} as T;
  const body = (await res.json().catch(() => ({}))) as T & { error?: string; reason?: string };
  // The hub's reason code wins over its wording; labelTaken() matches this sentence.
  if (!res.ok) throw new HubError(res.status, body.reason === "key-taken" ? "Another preference already has that label." : (body.error ?? ""));
  return body;
}

function statusOf(err: unknown): number {
  return err instanceof HubError ? err.status : 0;
}

function words(err: unknown): string {
  return friendlyError(statusOf(err), err instanceof Error ? err.message : "");
}

function formatDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString([], { day: "numeric", month: "short" });
}

/** A button that asks once more before doing something you can't undo. */
function ConfirmButton(props: {
  label: string;
  confirmLabel: string;
  /** Read out when armed. */
  hint: string;
  onConfirm: () => void;
  disabled?: boolean;
  busy?: boolean;
  className?: string;
}) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<number | null>(null);
  const clear = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  return (
    <>
      <button
        type="button"
        className={`memory-action${props.className ? ` ${props.className}` : ""}${armed ? " armed" : ""}`}
        disabled={props.disabled}
        aria-disabled={props.busy || undefined}
        onClick={() => {
          if (props.busy) return;
          clear();
          if (armed) {
            setArmed(false);
            props.onConfirm();
            return;
          }
          setArmed(true);
          timer.current = window.setTimeout(() => setArmed(false), 3500);
        }}
        onBlur={() => {
          clear();
          setArmed(false);
        }}
      >
        {armed ? props.confirmLabel : props.label}
      </button>
      <span className="sr-only" aria-live="polite">
        {armed ? props.hint : ""}
      </span>
    </>
  );
}

let tempId = -1;

export function MemoryPanel({ refreshKey = 0, nameFor, filter, onFilter, onDecided, onUndone }: Props) {
  const [memories, setMemories] = useState<Memory[] | null>(null);
  const [friendship, setFriendship] = useState<Friendship | null>(null);
  const [draft, setDraft] = useState("");
  const [draftKind, setDraftKind] = useState<MemoryKind>(() =>
    filter === "preference" || filter === "task" || filter === "development" ? filter : "fact",
  );
  const [draftKey, setDraftKey] = useState("");
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  /** Quiet word on what just happened, read out too. */
  const [said, setSaid] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  /** What the row said when editing began, to notice a change underneath. */
  const [editBase, setEditBase] = useState("");
  /** Ids with a request in flight, so their buttons can't be pressed twice. */
  const [pending, setPending] = useState<ReadonlySet<number>>(new Set());
  const pendingRef = useRef<Set<number>>(new Set());
  const panelRef = useRef<HTMLElement>(null);
  const latest = useRef<Memory[] | null>(null);
  latest.current = memories;
  /** Only the newest list request may land. */
  const loadSeq = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++loadSeq.current;
    try {
      const [list, bond] = await Promise.all([
        request<{ memories: Memory[] }>("/api/memories"),
        request<{ capella: Friendship }>("/api/friendship").catch(() => null),
      ]);
      if (mine !== loadSeq.current) return;
      const fresh = list.memories.map(normalizeMemory);
      setMemories((current) => mergeFresh(current, fresh, pendingRef.current));
      if (bond) setFriendship(bond.capella);
      setLoadError("");
    } catch (err) {
      if (mine !== loadSeq.current) return;
      setLoadError(words(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshKey]);

  // Adding while looking at Tasks adds a task, and so on.
  useEffect(() => {
    if (filter === "preference" || filter === "task" || filter === "development") setDraftKind(filter);
  }, [filter]);

  function busy(id: number, on: boolean) {
    if (on) pendingRef.current.add(id);
    else pendingRef.current.delete(id);
    setPending(new Set(pendingRef.current));
  }

  const saidTimer = useRef<number | null>(null);
  /** A short word on what just happened; it clears itself so it never goes stale. */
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

  // ---------- Focus ----------

  /** Focus after React has painted the change. */
  function focusLater(find: () => HTMLElement | null | undefined) {
    requestAnimationFrame(() => find()?.focus());
  }

  function focusAction(id: number, action: string) {
    focusLater(() => panelRef.current?.querySelector<HTMLElement>(`[data-memory="${id}"] [data-action="${action}"]`));
  }

  /** After a row leaves: its neighbour's first button, else the chip you're on. */
  function focusAfterLeaving(id: number) {
    const next = neighbourId(filterMemories(latest.current ?? [], filter), id);
    focusLater(
      () =>
        (next != null
          ? panelRef.current?.querySelector<HTMLElement>(`[data-memory="${next}"] button`)
          : null) ?? panelRef.current?.querySelector<HTMLElement>(".memory-filters [aria-pressed=true]"),
    );
  }

  /**
   * Show the change now, send it, and put things back if the hub refuses.
   * If the hub says it was already dealt with, reload instead of restoring.
   */
  async function change(
    id: number,
    apply: (list: Memory[]) => Memory[],
    send: () => Promise<Memory | null>,
    { failure, done }: { failure: string; done: string },
  ): Promise<boolean> {
    const before = latest.current;
    if (!before || pendingRef.current.has(id)) return false;
    setError("");
    busy(id, true);
    setMemories(apply(before));
    try {
      const saved = await send();
      if (saved) setMemories((current) => (current ? replaceMemory(current, normalizeMemory(saved)) : current));
      // Lists asked for before this change landed are out of date.
      loadSeq.current++;
      say(done);
      return true;
    } catch (err) {
      if (alreadyHandled(statusOf(err), err instanceof Error ? err.message : "")) {
        setError("That was already handled.");
        busy(id, false);
        await refresh();
        return false;
      }
      const restored = before.find((memory) => memory.id === id);
      setMemories((current) => {
        if (!current || !restored) return before;
        const index = before.findIndex((memory) => memory.id === id);
        const rest = withoutMemory(current, id);
        return [...rest.slice(0, index), restored, ...rest.slice(index)];
      });
      setError(`${failure} ${words(err)}`);
      return false;
    } finally {
      busy(id, false);
    }
  }

  const patch = (id: number, body: Partial<Pick<Memory, "content" | "kind" | "key" | "status">>) => async () =>
    (await request<{ memory: Memory }>(`/api/memories/${id}`, { method: "PATCH", body: JSON.stringify(body) })).memory;

  function now() {
    return new Date().toISOString();
  }

  // ---------- Add ----------

  const holder = draftKind === "preference" ? labelHolder(memories, draftKey) : null;

  async function add(event: FormEvent) {
    event.preventDefault();
    const content = draft.trim();
    if (!content || !memories) return;
    const key = draftKind === "preference" ? cleanKey(draftKey) : null;
    const id = tempId--;
    const before = memories;
    const optimistic: Memory = {
      id,
      content,
      kind: draftKind,
      status: "active",
      key,
      agent_id: null,
      thread_id: null,
      created_at: now(),
      updated_at: now(),
    };
    setError("");
    setDraft("");
    setDraftKey("");
    busy(id, true);
    setMemories((current) => [optimistic, ...(current ?? []).filter((m) => !(key && m.key === key))]);
    if (!filterMemories([optimistic], filter).length) onFilter("all");
    try {
      const body = await request<{
        memory: Memory;
        replaced?: { id: number; content: string } | null;
        existing?: boolean;
      }>(
        "/api/memories",
        { method: "POST", body: JSON.stringify({ content, kind: draftKind, ...(key ? { key } : {}) }) },
      );
      const saved = normalizeMemory(body.memory);
      busy(id, false);
      setMemories((current) => [
        saved,
        ...(current ?? []).filter((m) => m.id !== id && m.id !== saved.id && m.id !== body.replaced?.id),
      ]);
      loadSeq.current++;
      say(addOutcome(before, saved, draftKind, body));
    } catch (err) {
      busy(id, false);
      setMemories((current) => (current ? withoutMemory(current, id) : current));
      setDraft(content);
      if (key) setDraftKey(draftKey);
      setError(`Couldn't save that. ${words(err)}`);
      return;
    }
    // Catch up on anything the hub folded together.
    void refresh();
  }

  // ---------- Edit ----------

  function startEdit(memory: Memory) {
    if (pendingRef.current.has(memory.id)) return;
    setEditingId(memory.id);
    setEditText(memory.content);
    setEditBase(memory.content);
  }

  function cancelEdit(id: number) {
    setEditingId(null);
    focusAction(id, "edit");
  }

  function saveEdit(memory: Memory) {
    const content = editText.trim();
    setEditingId(null);
    focusAction(memory.id, "edit");
    if (!content || content === memory.content) return;
    void change(
      memory.id,
      (list) => replaceMemory(list, { ...memory, content, updated_at: now() }),
      patch(memory.id, { content }),
      { failure: "Couldn't save the change.", done: "Saved." },
    ).then((ok) => {
      if (ok) void refresh();
    });
  }

  function onEditKey(event: KeyboardEvent<HTMLTextAreaElement>, memory: Memory) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      saveEdit(memory);
    } else if (event.key === "Escape") {
      // Escape here cancels the edit; it shouldn't also close the menu.
      event.preventDefault();
      event.stopPropagation();
      cancelEdit(memory.id);
    }
  }

  // ---------- Row actions ----------

  function forget(memory: Memory) {
    focusAfterLeaving(memory.id);
    void change(
      memory.id,
      (list) => withoutMemory(list, memory.id),
      async () => {
        await request(`/api/memories/${memory.id}`, { method: "DELETE" });
        return null;
      },
      { failure: "Couldn't forget that.", done: "Forgotten." },
    );
  }

  function setDone(memory: Memory, finished: boolean) {
    if (pendingRef.current.has(memory.id)) return;
    focusAction(memory.id, "toggle");
    void change(
      memory.id,
      (list) => replaceMemory(list, { ...memory, status: finished ? "completed" : "active", updated_at: now() }),
      patch(memory.id, { status: finished ? "completed" : "active" }),
      finished
        ? { failure: "Couldn't mark that done.", done: "Marked done." }
        : { failure: "Couldn't reopen that.", done: "Reopened." },
    );
  }

  function undoCorrection(memory: Memory) {
    if (pendingRef.current.has(memory.id) || memory.previous_content == null) return;
    focusAction(memory.id, "edit");
    void change(
      memory.id,
      (list) => replaceMemory(list, { ...memory, content: memory.previous_content!, previous_content: null, updated_at: now() }),
      async () =>
        (await request<{ memory: Memory }>(`/api/memories/${memory.id}/undo-correction`, { method: "POST" })).memory,
      { failure: "Couldn't change that back.", done: "Changed back." },
    ).then((ok) => {
      if (ok) onUndone?.(memory.id);
    });
  }

  function decide(memory: Memory, verdict: "accept" | "reject") {
    if (pendingRef.current.has(memory.id)) return;
    focusAfterLeaving(memory.id);
    void change(
      memory.id,
      (list) =>
        verdict === "accept"
          ? replaceMemory(list, { ...memory, status: "active", updated_at: now() })
          : withoutMemory(list, memory.id),
      async () =>
        (await request<{ memory: Memory }>(`/api/memories/${memory.id}/${verdict}`, { method: "POST" })).memory,
      verdict === "accept"
        ? { failure: "Couldn't save that.", done: "Saved." }
        : { failure: "Couldn't turn that down.", done: "Not saved." },
    ).then((ok) => {
      if (!ok) return;
      onDecided?.(memory.id, verdict === "accept" ? "accepted" : "rejected");
      // A labelled proposal replaces the preference that had the label.
      if (verdict === "accept") void refresh();
    });
  }

  async function resetFriendship() {
    try {
      const bond = await request<{ capella: Friendship }>("/api/friendship/reset", { method: "POST" });
      setFriendship(bond.capella);
    } catch (err) {
      setError(words(err));
    }
  }

  const waiting = memories ? proposedCount(memories) : 0;
  const shown = memories ? filterMemories(memories, filter) : [];
  const editingRow = editingId != null ? memories?.find((memory) => memory.id === editingId) : null;
  const changedUnderneath = editingRow && editingRow.content !== editBase ? editingRow.content : "";

  return (
    <section className="memory-panel" aria-label="Memory" ref={panelRef}>
      <div className="logs-head">
        <div>
          <p className="logs-title">Memory</p>
          <p className="logs-sub">What your companions remember. Nothing is saved unless you or they choose to.</p>
        </div>
      </div>

      <div className="logs-filters memory-filters" role="group" aria-label="Show">
        {MEMORY_FILTERS.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            className={`logs-filter${filter === value ? " active" : ""}`}
            aria-pressed={filter === value}
            onClick={() => onFilter(value)}
          >
            {label}
            {value === "proposed" && waiting ? (
              <span className="memory-badge">
                {waiting}
                <span className="sr-only"> waiting</span>
              </span>
            ) : null}
          </button>
        ))}
      </div>

      {filter === "proposed" ? null : (
        <form className="memory-add" onSubmit={(event) => void add(event)}>
          <label className="sr-only" htmlFor="memory-kind">
            Kind
          </label>
          <select
            id="memory-kind"
            className="memory-kind"
            value={draftKind}
            onChange={(event) => setDraftKind(event.target.value as MemoryKind)}
          >
            {MEMORY_KINDS.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <label className="sr-only" htmlFor="memory-draft">
            Something to remember
          </label>
          <input
            id="memory-draft"
            value={draft}
            maxLength={500}
            placeholder={draftKind === "task" ? "Add a task" : "Add something to remember"}
            onChange={(event) => setDraft(event.target.value)}
          />
          {draftKind === "preference" ? (
            <>
              <label className="sr-only" htmlFor="memory-key">
                Label, optional
              </label>
              <input
                id="memory-key"
                className="memory-key-input"
                value={draftKey}
                maxLength={60}
                placeholder="Label (optional), like Music likes"
                aria-describedby={holder ? "memory-replaces" : undefined}
                onChange={(event) => setDraftKey(event.target.value)}
              />
              {holder ? (
                <p className="memory-replaces" id="memory-replaces">
                  Replaces: “{holder.content}”
                </p>
              ) : null}
            </>
          ) : null}
          <button type="submit" disabled={!draft.trim() || !memories}>
            {holder ? "Replace" : "Save"}
          </button>
        </form>
      )}

      {error ? (
        <p className="logs-error" role="alert">
          {error}
        </p>
      ) : null}
      <p className={said ? "logs-note memory-said" : "sr-only"} aria-live="polite">
        {said}
      </p>

      <ul className="memory-list" aria-label={MEMORY_FILTERS.find((f) => f.value === filter)?.label}>
        {memories === null ? (
          loadError ? (
            <li className="logs-empty">
              <span className="logs-error">Couldn't load memories. {loadError}</span>{" "}
              <button type="button" className="memory-action" onClick={() => void refresh()}>
                Try again
              </button>
            </li>
          ) : (
            <li className="logs-empty">Loading…</li>
          )
        ) : shown.length === 0 ? (
          <li className="logs-empty">{emptyText(filter)}</li>
        ) : (
          shown.map((memory) => {
            const editing = editingId === memory.id;
            const inFlight = pending.has(memory.id) || memory.id < 0;
            const proposed = memory.status === "proposed";
            const done = memory.status === "completed";
            const source = memory.agent_id ? nameFor(memory.agent_id) : "You";
            const date = formatDay(done ? memory.updated_at : memory.created_at);
            const flight = inFlight || undefined;
            return (
              <li
                key={memory.id}
                data-memory={memory.id}
                className={`memory-item${done ? " done" : ""}${proposed ? " proposed" : ""}`}
                aria-busy={flight}
              >
                {editing ? (
                  <div className="memory-edit">
                    <label className="sr-only" htmlFor={`memory-edit-${memory.id}`}>
                      Edit memory
                    </label>
                    <textarea
                      id={`memory-edit-${memory.id}`}
                      value={editText}
                      maxLength={500}
                      rows={2}
                      autoFocus
                      aria-describedby={changedUnderneath ? `memory-changed-${memory.id}` : undefined}
                      onChange={(event) => setEditText(event.target.value)}
                      onKeyDown={(event) => onEditKey(event, memory)}
                    />
                    {changedUnderneath ? (
                      <p className="memory-replaces" id={`memory-changed-${memory.id}`}>
                        Changed while you were editing: “{changedUnderneath}”. Saving replaces it.
                      </p>
                    ) : null}
                    <div className="memory-actions">
                      <button type="button" className="memory-action" onClick={() => cancelEdit(memory.id)}>
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="memory-action primary"
                        disabled={!editText.trim()}
                        onClick={() => saveEdit(memory)}
                      >
                        Save
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <p className="memory-text">
                      {done ? <span className="sr-only">Done: </span> : null}
                      {memory.content}
                    </p>
                    {memory.previous_content ? (
                      <p className="memory-changed">
                        <span>
                          Changed from “{memory.previous_content}”
                        </span>
                        <button
                          type="button"
                          className="memory-action"
                          data-action="undo"
                          aria-disabled={flight}
                          aria-label={`Undo: change back to ${memory.previous_content}`}
                          onClick={() => undoCorrection(memory)}
                        >
                          Undo
                        </button>
                      </p>
                    ) : null}
                  </>
                )}
                {editing ? null : (
                  <div className="memory-meta">
                    <span className="memory-source">
                      {filter === "all" || filter === "proposed" ? `${kindLabel(memory.kind)} · ` : ""}
                      {memory.key ? (
                        <span className="memory-key" title={`Label: ${memory.key}`}>
                          {keyLabel(memory.key)} ·{" "}
                        </span>
                      ) : null}
                      {proposed ? `${source} asked` : done ? "Done" : source}
                      {date ? <span className="memory-date"> · {date}</span> : null}
                    </span>
                    <span className="memory-actions">
                      {proposed ? (
                        <>
                          <button
                            type="button"
                            className="memory-action"
                            aria-disabled={flight}
                            onClick={() => decide(memory, "reject")}
                          >
                            Reject
                          </button>
                          <button
                            type="button"
                            className="memory-action primary"
                            aria-disabled={flight}
                            onClick={() => decide(memory, "accept")}
                          >
                            Accept
                          </button>
                        </>
                      ) : (
                        <>
                          {/* Forget leads, quiet and away from Edit, so a reach for Edit never lands on it. */}
                          <ConfirmButton
                            label="Forget"
                            confirmLabel="Forget it?"
                            hint="Press again to forget."
                            busy={inFlight}
                            className="memory-forget"
                            onConfirm={() => forget(memory)}
                          />
                          <span className="memory-gap" aria-hidden="true" />
                          {memory.kind === "task" ? (
                            <button
                              type="button"
                              className="memory-action"
                              data-action="toggle"
                              aria-disabled={flight}
                              onClick={() => setDone(memory, !done)}
                            >
                              {done ? "Reopen" : "Done"}
                            </button>
                          ) : null}
                          {done ? null : (
                            <button
                              type="button"
                              className="memory-action memory-edit-button"
                              data-action="edit"
                              aria-disabled={flight}
                              aria-label={`Edit: ${memory.content}`}
                              onClick={() => startEdit(memory)}
                            >
                              <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" focusable="false">
                                <path
                                  d="M10.8 2.2a1.6 1.6 0 0 1 2.3 0l.7.7a1.6 1.6 0 0 1 0 2.3l-7.6 7.6-3.4.8.8-3.4z"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="1.5"
                                  strokeLinejoin="round"
                                />
                              </svg>
                              Edit
                            </button>
                          )}
                        </>
                      )}
                    </span>
                  </div>
                )}
              </li>
            );
          })
        )}
      </ul>

      {friendship ? (
        <div className="bond">
          <div className="bond-head">
            <p className="bond-title">{nameFor("capella")} and you</p>
            <ConfirmButton
              label="Reset"
              confirmLabel="Reset to 0?"
              hint="Press again to reset."
              disabled={friendship.points === 0}
              onConfirm={() => void resetFriendship()}
            />
          </div>
          <p className="logs-sub">
            <span className="bond-level">{friendship.level}</span> · {friendship.points}{" "}
            {friendship.points === 1 ? "point" : "points"}
            {friendship.next != null ? ` · next level at ${friendship.next}` : ""}
          </p>
          <div
            className="bond-meter"
            role="meter"
            aria-label={`Friendship with ${nameFor("capella")}`}
            aria-valuemin={0}
            aria-valuemax={friendship.next ?? friendship.points}
            aria-valuenow={friendship.points}
          >
            <span
              style={{
                width: `${friendship.next ? Math.min(100, (friendship.points / friendship.next) * 100) : 100}%`,
              }}
            />
          </div>
          <p className="logs-note">
            Grows when you talk to her or give her a job, up to {friendship.dailyCap} a day.
          </p>
        </div>
      ) : null}
    </section>
  );
}
