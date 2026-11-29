import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

type Memory = {
  id: number;
  content: string;
  agent_id: string | null;
  created_at: string;
};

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
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    cache: "no-store",
    ...init,
    headers: init?.body ? { "content-type": "application/json" } : undefined,
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

function formatDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString([], { day: "numeric", month: "short" });
}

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

export function MemoryPanel({ refreshKey = 0, nameFor }: Props) {
  const [memories, setMemories] = useState<Memory[] | null>(null);
  const [friendship, setFriendship] = useState<Friendship | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const [list, bond] = await Promise.all([
        request<{ memories: Memory[] }>("/api/memories"),
        request<{ capella: Friendship }>("/api/friendship"),
      ]);
      setMemories(list.memories);
      setFriendship(bond.capella);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshKey]);

  async function add(event: FormEvent) {
    event.preventDefault();
    const content = draft.trim();
    if (!content || busy) return;
    setBusy(true);
    try {
      await request("/api/memories", { method: "POST", body: JSON.stringify({ content }) });
      setDraft("");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function forget(id: number) {
    setMemories((current) => current?.filter((memory) => memory.id !== id) ?? null);
    try {
      await request(`/api/memories/${id}`, { method: "DELETE" });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await refresh();
    }
  }

  async function resetFriendship() {
    try {
      const bond = await request<{ capella: Friendship }>("/api/friendship/reset", { method: "POST" });
      setFriendship(bond.capella);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <section className="memory-panel" aria-label="Memory">
      <div className="logs-head">
        <div>
          <p className="logs-title">Memory</p>
          <p className="logs-sub">What every companion knows about you.</p>
        </div>
      </div>

      <form className="memory-add" onSubmit={add}>
        <label className="sr-only" htmlFor="memory-draft">
          Something to remember
        </label>
        <input
          id="memory-draft"
          value={draft}
          maxLength={500}
          placeholder="Add a memory"
          onChange={(event) => setDraft(event.target.value)}
        />
        <button type="submit" disabled={!draft.trim() || busy}>
          {busy ? "Saving…" : "Save"}
        </button>
      </form>

      {error ? <p className="logs-error">{error}</p> : null}

      <ul className="memory-list">
        {memories === null ? (
          <li className="logs-empty">Loading…</li>
        ) : memories.length === 0 ? (
          <li className="logs-empty">
            Nothing saved yet. Tell whoever's on stage “remember …”, or add it here.
          </li>
        ) : (
          memories.map((memory) => (
            <li key={memory.id} className="memory-item">
              <p className="memory-text">{memory.content}</p>
              <div className="memory-meta">
                <span
                  className="memory-source"
                  title={memory.agent_id ? `Saved by ${nameFor(memory.agent_id)}` : "Added by you"}
                >
                  {memory.agent_id ? nameFor(memory.agent_id) : "You"}
                </span>
                <span className="memory-date">{formatDay(memory.created_at)}</span>
                <ConfirmButton label="Forget" confirmLabel="Forget it?" onConfirm={() => void forget(memory.id)} />
              </div>
            </li>
          ))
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
