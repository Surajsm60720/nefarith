import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  MEMORY_FILTERS,
  MEMORY_KINDS,
  cleanKey,
  emptyText,
  filterMemories,
  keyLabel,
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
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    cache: "no-store",
    ...init,
    headers: init?.body ? { "content-type": "application/json" } : undefined,
  });
  if (res.status === 204) return {} as T;
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error || `The hub said no (${res.status})`);
  return body;
}

function formatDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString([], { day: "numeric", month: "short" });
}

const KIND_LABEL: Record<MemoryKind, string> = {
  preference: "Preference",
  fact: "Fact",
  task: "Task",
  development: "Development",
};

/** A button that asks once more before doing something you can't undo. */
function ConfirmButton(props: { label: string; confirmLabel: string; onConfirm: () => void; disabled?: boolean }) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);
  return (
    <button
      type="button"
      className={`memory-action${armed ? " armed" : ""}`}
      disabled={props.disabled}
      onClick={() => {
        if (armed) {
          setArmed(false);
          props.onConfirm();
          return;
        }
        setArmed(true);
        timer.current = window.setTimeout(() => setArmed(false), 3500);
      }}
      onBlur={() => setArmed(false)}
    >
      {armed ? props.confirmLabel : props.label}
    </button>
  );
}

let tempId = -1;

export function MemoryPanel({ refreshKey = 0, nameFor, filter, onFilter }: Props) {
  const [memories, setMemories] = useState<Memory[] | null>(null);
  const [friendship, setFriendship] = useState<Friendship | null>(null);
  const [draft, setDraft] = useState("");
  const [draftKind, setDraftKind] = useState<MemoryKind>(() =>
    filter === "preference" || filter === "task" || filter === "development" ? filter : "fact",
  );
  const [draftKey, setDraftKey] = useState("");
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  /** Ids with a request in flight, so their buttons can't be pressed twice. */
  const [pending, setPending] = useState<ReadonlySet<number>>(new Set());
  const panelRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const latest = useRef<Memory[] | null>(null);
  latest.current = memories;

  const refresh = useCallback(async () => {
    try {
      const [list, bond] = await Promise.all([
        request<{ memories: Memory[] }>("/api/memories"),
        request<{ capella: Friendship }>("/api/friendship").catch(() => null),
      ]);
      setMemories(list.memories.map(normalizeMemory));
      if (bond) setFriendship(bond.capella);
      setLoadError("");
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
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
    setPending((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  /**
   * Show the change now, send it, and put things back if the hub refuses.
   * `apply` gets the list as it is when the change lands.
   */
  async function change(
    id: number,
    apply: (list: Memory[]) => Memory[],
    send: () => Promise<Memory | null>,
    failure: string,
  ) {
    const before = latest.current;
    if (!before) return;
    setError("");
    busy(id, true);
    setMemories(apply(before));
    try {
      const saved = await send();
      if (saved) setMemories((current) => (current ? replaceMemory(current, normalizeMemory(saved)) : current));
    } catch (err) {
      const restored = before.find((memory) => memory.id === id);
      setMemories((current) => {
        if (!current || !restored) return before;
        const index = before.findIndex((memory) => memory.id === id);
        const rest = withoutMemory(current, id);
        return [...rest.slice(0, index), restored, ...rest.slice(index)];
      });
      setError(`${failure} ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      busy(id, false);
    }
  }

  const patch = (id: number, body: Partial<Pick<Memory, "content" | "kind" | "key" | "status">>) => async () =>
    (await request<{ memory: Memory }>(`/api/memories/${id}`, { method: "PATCH", body: JSON.stringify(body) })).memory;

  function now() {
    return new Date().toISOString();
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    const content = draft.trim();
    if (!content || !memories) return;
    const key = draftKind === "preference" ? cleanKey(draftKey) : null;
    const id = tempId--;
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
    // With a key, the hub replaces the old preference; the list catches up below.
    setMemories((current) => [optimistic, ...(current ?? [])]);
    if (!filterMemories([optimistic], filter).length) onFilter("all");
    busy(id, true);
    try {
      const { memory } = await request<{ memory: Memory }>("/api/memories", {
        method: "POST",
        body: JSON.stringify({ content, kind: draftKind, ...(key ? { key } : {}) }),
      });
      const saved = normalizeMemory(memory);
      setMemories((current) => [saved, ...(current ?? []).filter((m) => m.id !== id && m.id !== saved.id)]);
    } catch (err) {
      setMemories((current) => (current ? withoutMemory(current, id) : current));
      setDraft(content);
      if (key) setDraftKey(key);
      setError(`Couldn't save that. ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      busy(id, false);
    }
  }

  function startEdit(memory: Memory) {
    setEditingId(memory.id);
    setEditText(memory.content);
  }

  function focusAction(id: number, action: string) {
    requestAnimationFrame(() =>
      panelRef.current?.querySelector<HTMLElement>(`[data-memory="${id}"] [data-action="${action}"]`)?.focus(),
    );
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
      "Couldn't save the change.",
    );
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

  function forget(memory: Memory) {
    listRef.current?.focus();
    void change(
      memory.id,
      (list) => withoutMemory(list, memory.id),
      async () => {
        await request(`/api/memories/${memory.id}`, { method: "DELETE" });
        return null;
      },
      "Couldn't forget that.",
    );
  }

  function finish(memory: Memory) {
    void change(
      memory.id,
      (list) => replaceMemory(list, { ...memory, status: "completed", updated_at: now() }),
      patch(memory.id, { status: "completed" }),
      "Couldn't mark that done.",
    );
  }

  function reopen(memory: Memory) {
    void change(
      memory.id,
      (list) => replaceMemory(list, { ...memory, status: "active", updated_at: now() }),
      patch(memory.id, { status: "active" }),
      "Couldn't reopen that.",
    );
  }

  function decide(memory: Memory, verdict: "accept" | "reject") {
    listRef.current?.focus();
    void change(
      memory.id,
      (list) =>
        verdict === "accept"
          ? replaceMemory(list, { ...memory, status: "active", updated_at: now() })
          : withoutMemory(list, memory.id),
      async () =>
        (await request<{ memory: Memory }>(`/api/memories/${memory.id}/${verdict}`, { method: "POST" })).memory,
      verdict === "accept" ? "Couldn't save that." : "Couldn't turn that down.",
    );
  }

  async function resetFriendship() {
    try {
      const bond = await request<{ capella: Friendship }>("/api/friendship/reset", { method: "POST" });
      setFriendship(bond.capella);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const waiting = memories ? proposedCount(memories) : 0;
  const shown = memories ? filterMemories(memories, filter) : [];

  return (
    <section className="memory-panel" aria-label="Memory" ref={panelRef}>
      <div className="logs-head">
        <div>
          <p className="logs-title">Memory</p>
          <p className="logs-sub">What every companion can use — only what you or they deliberately save.</p>
        </div>
      </div>

      <div className="logs-filters memory-filters" role="group" aria-label="Show">
        {MEMORY_FILTERS.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            className={`logs-filter${filter === value ? " active" : ""}${value === "proposed" && waiting ? " waiting" : ""}`}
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
              placeholder="Label, optional — e.g. music.likes"
              onChange={(event) => setDraftKey(event.target.value)}
            />
          </>
        ) : null}
        <button type="submit" disabled={!draft.trim() || !memories}>
          Save
        </button>
      </form>

      {error ? (
        <p className="logs-error" role="alert">
          {error}
        </p>
      ) : null}

      <ul className="memory-list" ref={listRef} tabIndex={-1} aria-label={MEMORY_FILTERS.find((f) => f.value === filter)?.label}>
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
            const inFlight = pending.has(memory.id);
            const proposed = memory.status === "proposed";
            const done = memory.status === "completed";
            const source = memory.agent_id ? nameFor(memory.agent_id) : "You";
            return (
              <li
                key={memory.id}
                data-memory={memory.id}
                className={`memory-item${done ? " done" : ""}${proposed ? " proposed" : ""}`}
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
                      onChange={(event) => setEditText(event.target.value)}
                      onKeyDown={(event) => onEditKey(event, memory)}
                    />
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
                  <p className="memory-text">
                    {done ? <span className="sr-only">Done: </span> : null}
                    {memory.content}
                  </p>
                )}
                {editing ? null : (
                  <div className="memory-meta">
                    <span className="memory-source">
                      {filter === "all" || filter === "proposed" ? `${KIND_LABEL[memory.kind]} · ` : ""}
                      {memory.key ? (
                        <span className="memory-key" title={`Label: ${memory.key}`}>
                          {keyLabel(memory.key)} ·{" "}
                        </span>
                      ) : null}
                      {proposed ? `${source} asked` : done ? "Done" : source}
                      {" · "}
                      <span className="memory-date">{formatDay(done ? memory.updated_at : memory.created_at)}</span>
                    </span>
                    <span className="memory-actions">
                      {proposed ? (
                        <>
                          <button
                            type="button"
                            className="memory-action"
                            disabled={inFlight}
                            onClick={() => decide(memory, "reject")}
                          >
                            Reject
                          </button>
                          <button
                            type="button"
                            className="memory-action primary"
                            disabled={inFlight}
                            onClick={() => decide(memory, "accept")}
                          >
                            Accept
                          </button>
                        </>
                      ) : (
                        <>
                          {memory.kind === "task" ? (
                            done ? (
                              <button
                                type="button"
                                className="memory-action"
                                disabled={inFlight}
                                onClick={() => reopen(memory)}
                              >
                                Reopen
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="memory-action"
                                disabled={inFlight}
                                onClick={() => finish(memory)}
                              >
                                Done
                              </button>
                            )
                          ) : null}
                          {done ? null : (
                            <button
                              type="button"
                              className="memory-action"
                              data-action="edit"
                              disabled={inFlight || memory.id < 0}
                              onClick={() => startEdit(memory)}
                            >
                              Edit
                            </button>
                          )}
                          <ConfirmButton
                            label="Forget"
                            confirmLabel="Forget it?"
                            disabled={inFlight || memory.id < 0}
                            onConfirm={() => forget(memory)}
                          />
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
