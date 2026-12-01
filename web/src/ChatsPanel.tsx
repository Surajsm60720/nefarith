import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import {
  PRUNE_CHOICES,
  TITLE_MAX,
  chatsWord,
  cleanTitle,
  deletedText,
  focusAfterRemoval,
  lastActiveLabel,
  olderThan,
  type ChatSummary,
} from "./chats.ts";
import { ConfirmButton } from "./ConfirmButton.tsx";

export type DeleteRequest = { ids: string[] } | { olderThanDays: number };
export type DeleteOutcome = { deleted: string[]; undoMs: number };

type Props = {
  chats: ChatSummary[];
  activeId: string | null;
  /** A turn is running in the open chat: it can't be opened away from or deleted. */
  busy: boolean;
  onOpen: (id: string) => void;
  onNew: () => void;
  onDelete: (request: DeleteRequest) => Promise<DeleteOutcome>;
  /** Resolves to the ids brought back. */
  onRestore: (ids: string[]) => Promise<string[]>;
  onRename: (id: string, title: string) => Promise<void>;
  /** Settings for the open chat, under the list. */
  children?: ReactNode;
};

type Undo = { ids: string[]; titles: Map<string, string>; text: string; undoMs: number; at: number };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function PencilGlyph() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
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

function BinGlyph() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
      <path
        d="M2.5 4.2h11M6.2 4.2V2.8h3.6v1.4M3.9 4.2l.7 9h6.8l.7-9M6.6 6.6v4.4M9.4 6.6v4.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Past chats: open, start, rename and delete them, one at a time or several at once. */
export function ChatsPanel({ chats, activeId, busy, onOpen, onNew, onDelete, onRestore, onRename, children }: Props) {
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [pruneOpen, setPruneOpen] = useState(false);
  const [pruneDays, setPruneDays] = useState<number>(30);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [said, setSaid] = useState("");
  const [error, setError] = useState("");
  /** Where focus goes once the list has re-rendered: a chat id, or "new". */
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  const rows = useRef(new Map<string, HTMLElement>());
  const newRef = useRef<HTMLButtonElement>(null);
  const renameRef = useRef<HTMLInputElement>(null);

  const busyId = busy ? activeId : null;
  const going = useMemo(
    () => (pruneOpen && !selecting ? new Set(olderThan(chats, pruneDays)) : new Set<string>()),
    [chats, pruneDays, pruneOpen, selecting],
  );
  const pruneLabel = PRUNE_CHOICES.find((choice) => choice.days === pruneDays)?.label ?? `${pruneDays} days`;

  const say = (text: string) => {
    // Clear first so the same words are read out twice in a row.
    setSaid("");
    window.setTimeout(() => setSaid(text), 30);
  };

  // Selection only holds chats that still exist.
  useEffect(() => {
    setSelected((current) => {
      const live = new Set(chats.map((chat) => chat.id));
      const next = new Set([...current].filter((id) => live.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [chats]);

  useEffect(() => {
    if (!focusTarget) return;
    const target = (focusTarget === "new" ? null : rows.current.get(focusTarget)) ?? rows.current.values().next().value ?? newRef.current;
    target?.focus();
    setFocusTarget(null);
  }, [focusTarget, chats, selecting, renamingId]);

  useEffect(() => {
    if (renamingId) {
      renameRef.current?.focus();
      renameRef.current?.select();
    }
  }, [renamingId]);

  // The bar goes a second before the hub purges, so Undo is never offered too late.
  useEffect(() => {
    if (!undo) return;
    const left = undo.at + undo.undoMs - 1000 - Date.now();
    const timer = window.setTimeout(() => setUndo(null), Math.max(0, left));
    return () => window.clearTimeout(timer);
  }, [undo]);

  async function remove(request: DeleteRequest, focusFrom: string[]) {
    if (pending) return;
    setPending(true);
    setError("");
    const order = chats.map((chat) => chat.id);
    const titles = new Map(chats.map((chat) => [chat.id, chat.title]));
    try {
      const outcome = await onDelete(request);
      if (!outcome.deleted.length) {
        say("Nothing to delete.");
        return;
      }
      const text = deletedText(outcome.deleted.map((id) => titles.get(id) ?? "Chat"));
      setUndo({ ids: outcome.deleted, titles, text, undoMs: outcome.undoMs, at: Date.now() });
      say(`${text} Undo is under the list for ${Math.round(outcome.undoMs / 1000)} seconds.`);
      setSelecting(false);
      setSelected(new Set());
      setPruneOpen(false);
      setFocusTarget(focusAfterRemoval(order, focusFrom.length ? focusFrom : outcome.deleted) ?? "new");
    } catch (failure) {
      setError(message(failure));
    } finally {
      setPending(false);
    }
  }

  async function bringBack() {
    if (!undo || pending) return;
    setPending(true);
    setError("");
    try {
      const restored = await onRestore(undo.ids);
      setUndo(null);
      say(
        restored.length === 1
          ? `Brought back “${undo.titles.get(restored[0]!) ?? "the chat"}”.`
          : `Brought back ${chatsWord(restored.length)}.`,
      );
      setFocusTarget(restored[0] ?? null);
    } catch (failure) {
      setUndo(null);
      setError(message(failure));
    } finally {
      setPending(false);
    }
  }

  function startRename(chat: ChatSummary) {
    setError("");
    setRenamingId(chat.id);
    setRenameDraft(chat.title);
  }

  function stopRename(id: string) {
    setRenamingId(null);
    setFocusTarget(id);
  }

  async function saveRename(event: FormEvent, chat: ChatSummary) {
    event.preventDefault();
    const title = cleanTitle(renameDraft);
    if (!title) {
      setError("Give the chat a name, or press Escape to keep the old one.");
      return;
    }
    if (title === chat.title) {
      stopRename(chat.id);
      return;
    }
    setPending(true);
    setError("");
    try {
      await onRename(chat.id, title);
      say(`Renamed to “${title}”.`);
      stopRename(chat.id);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setPending(false);
    }
  }

  function renameKey(event: KeyboardEvent<HTMLInputElement>, id: string) {
    if (event.key !== "Escape") return;
    // Escape leaves the name as it was; it doesn't close the Script.
    event.preventDefault();
    event.stopPropagation();
    setError("");
    stopRename(id);
  }

  function toggle(id: string, on: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  const selectable = chats.filter((chat) => chat.id !== busyId);
  const allPicked = selectable.length > 0 && selectable.every((chat) => selected.has(chat.id));
  const pruneCount = going.size;
  const pruneHasOpen = activeId != null && going.has(activeId);
  const pruneBlocked = busyId != null && going.has(busyId);
  const register = (id: string) => (element: HTMLElement | null) => {
    if (element) rows.current.set(id, element);
    else rows.current.delete(id);
  };

  return (
    <div className="chats-panel">
      <button ref={newRef} type="button" className="new-chat" onClick={onNew} disabled={busy}>
        New chat
      </button>

      {chats.length ? (
        <div className="chats-tools">
          <button
            type="button"
            className="memory-action chats-tool"
            aria-pressed={selecting}
            onClick={() => {
              setSelecting((on) => !on);
              setSelected(new Set());
              setRenamingId(null);
              setPruneOpen(false);
              setError("");
            }}
          >
            {selecting ? "Cancel" : "Select"}
          </button>
          {selecting ? null : (
            <button
              type="button"
              className="memory-action chats-tool"
              aria-expanded={pruneOpen}
              aria-controls="chats-prune"
              onClick={() => setPruneOpen((open) => !open)}
            >
              Delete old chats
            </button>
          )}
        </div>
      ) : null}

      {pruneOpen && !selecting ? (
        <div className="chats-prune" id="chats-prune">
          <label className="chats-prune-pick">
            <span>Delete chats with nothing said in</span>
            <select value={pruneDays} onChange={(event) => setPruneDays(Number(event.target.value))}>
              {PRUNE_CHOICES.map((choice) => (
                <option key={choice.days} value={choice.days}>
                  {choice.label}
                </option>
              ))}
            </select>
          </label>
          <div className="chats-prune-row">
            <p className="chats-prune-count" aria-live="polite">
              {pruneBlocked
                ? "The open chat is still answering. Try again once it's done."
                : pruneCount
                  ? `${chatsWord(pruneCount)} will go${pruneHasOpen ? ", this one too" : ""}.`
                  : `No chats that quiet for ${pruneLabel}.`}
            </p>
            <ConfirmButton
              label={`Delete ${pruneCount || ""}`.trim()}
              confirmLabel={`Delete ${chatsWord(pruneCount)}?`}
              hint="Press again to delete them."
              className="chats-danger"
              disabled={!pruneCount || pruneBlocked}
              busy={pending}
              onConfirm={() => void remove({ olderThanDays: pruneDays }, [...going])}
            />
          </div>
        </div>
      ) : null}

      {error ? (
        <p className="chats-error" role="alert">
          {error}
        </p>
      ) : null}

      <ul className="thread-list" aria-label="Past chats" aria-busy={pending || undefined}>
        {chats.map((chat) => {
          const active = chat.id === activeId;
          const locked = chat.id === busyId;
          const when = lastActiveLabel(chat.last_active_at);
          const meta = chat.message_count === 0 ? `${when ? `${when}, ` : ""}nothing said yet` : when;
          if (selecting) {
            const checked = selected.has(chat.id);
            return (
              <li key={chat.id} className={`thread-row${checked ? " picked" : ""}`}>
                <label className={`thread-item thread-pick${active ? " active" : ""}`}>
                  <input
                    ref={register(chat.id)}
                    type="checkbox"
                    checked={checked}
                    disabled={locked}
                    onChange={(event) => toggle(chat.id, event.target.checked)}
                  />
                  <span className="thread-text">
                    <span className="thread-title">{chat.title}</span>
                    <span className="thread-when">{locked ? "Answering now" : meta}</span>
                  </span>
                </label>
              </li>
            );
          }
          if (renamingId === chat.id) {
            return (
              <li key={chat.id} className="thread-row renaming">
                <form className="thread-rename" onSubmit={(event) => void saveRename(event, chat)}>
                  <input
                    ref={renameRef}
                    type="text"
                    aria-label="Chat name"
                    value={renameDraft}
                    maxLength={TITLE_MAX}
                    onChange={(event) => setRenameDraft(event.target.value)}
                    onKeyDown={(event) => renameKey(event, chat.id)}
                    disabled={pending}
                  />
                  <button type="submit" className="memory-action primary" disabled={pending}>
                    Save
                  </button>
                  <button type="button" className="memory-action" onClick={() => stopRename(chat.id)}>
                    Cancel
                  </button>
                </form>
              </li>
            );
          }
          const goes = going.has(chat.id);
          return (
            <li key={chat.id} className={`thread-row${goes ? " going" : ""}`}>
              <button
                ref={register(chat.id)}
                type="button"
                className={`thread-item${active ? " active" : ""}`}
                aria-current={active || undefined}
                onClick={() => onOpen(chat.id)}
                disabled={busy && !active}
              >
                <span className="thread-title">{chat.title}</span>
                <span className="thread-when">
                  {meta}
                  {goes ? <span className="thread-going">, will be deleted</span> : null}
                </span>
              </button>
              <span className="thread-actions">
                <button
                  type="button"
                  className="thread-icon"
                  aria-label={`Rename “${chat.title}”`}
                  title="Rename"
                  onClick={() => startRename(chat)}
                >
                  <PencilGlyph />
                </button>
                <ConfirmButton
                  baseClass="thread-icon"
                  className="thread-delete"
                  label={<BinGlyph />}
                  ariaLabel={locked ? `Delete “${chat.title}” (still answering)` : `Delete “${chat.title}”`}
                  confirmLabel="Delete?"
                  hint={`Press again to delete “${chat.title}”.`}
                  disabled={locked}
                  busy={pending}
                  onConfirm={() => void remove({ ids: [chat.id] }, [chat.id])}
                />
              </span>
            </li>
          );
        })}
      </ul>

      {selecting ? (
        <div className="chats-selectbar">
          <p className="chats-picked" aria-live="polite">
            {selected.size ? `${selected.size} selected` : "Pick the chats to delete."}
          </p>
          <button
            type="button"
            className="memory-action"
            disabled={!selectable.length}
            onClick={() => setSelected(allPicked ? new Set() : new Set(selectable.map((chat) => chat.id)))}
          >
            {allPicked ? "Select none" : "Select all"}
          </button>
          <ConfirmButton
            label={selected.size ? `Delete ${selected.size}` : "Delete"}
            confirmLabel={`Delete ${chatsWord(selected.size)}?`}
            hint="Press again to delete them."
            className="chats-danger"
            disabled={!selected.size}
            busy={pending}
            onConfirm={() => void remove({ ids: [...selected] }, [...selected])}
          />
        </div>
      ) : null}

      {undo ? (
        <div className="chats-undo" role="group" aria-label="Deleted">
          <p className="chats-undo-text">{undo.text}</p>
          <button type="button" className="memory-action primary" onClick={() => void bringBack()} aria-disabled={pending || undefined}>
            Undo
          </button>
          <span
            key={undo.at}
            className="chats-undo-clock"
            aria-hidden="true"
            style={{ animationDuration: `${Math.max(0, undo.undoMs - 1000)}ms` }}
          />
        </div>
      ) : null}

      {children}

      <p className="sr-only" aria-live="polite">
        {said}
      </p>
    </div>
  );
}
