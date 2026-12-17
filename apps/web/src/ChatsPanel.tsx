import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import {
  PRUNE_CHOICES,
  TITLE_MAX,
  chatsWord,
  cleanTitle,
  deletedText,
  batchEnds,
  batchesFromPending,
  focusAfterRemoval,
  lastActiveLabel,
  liveBatches,
  olderThan,
  undoAll,
  undoText,
  type ChatSummary,
  type PendingDeletion,
  type UndoBatch,
} from "./chats.ts";
import type { DeleteOutcome, DeleteRequest, RestoreOutcome } from "./chatActions.ts";
import type { CastAgent } from "./cast.ts";
import { ConfirmButton } from "./ConfirmButton.tsx";
import { Face } from "./faces.tsx";
import { Icon } from "./icons.tsx";

type Props = {
  chats: ChatSummary[];
  /** The five, for the empty state's faces. */
  cast?: CastAgent[];
  activeId: string | null;
  /** Chats where a reminder went off while another one was open. */
  marked?: ReadonlySet<string>;
  /** A turn is running in the open chat: it can't be opened away from or deleted. */
  busy: boolean;
  onOpen: (id: string) => void;
  onNew: () => void;
  /** "Invite everyone": a roundtable with all five. */
  onInvite?: () => void;
  onDelete: (request: DeleteRequest) => Promise<DeleteOutcome>;
  onRestore: (ids: string[]) => Promise<RestoreOutcome>;
  /** What the hub can still undo: Undo comes back after a reload or in another tab. */
  onLoadPending: () => Promise<{ hubNow: string; undoMs: number; deleted: PendingDeletion[] }>;
  /** Reload the list from the hub (another tab may have changed it). */
  onRefresh: () => Promise<void>;
  onRename: (id: string, title: string) => Promise<void>;
  /** Settings for the open chat, under the list. */
  children?: ReactNode;
};

/** Saved memories aren't part of a chat; deleting one never takes them. */
const MEMORIES_STAY = "Saved memories stay.";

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
export function ChatsPanel({
  chats,
  cast = [],
  activeId,
  marked,
  busy,
  onOpen,
  onNew,
  onInvite,
  onDelete,
  onRestore,
  onLoadPending,
  onRefresh,
  onRename,
  children,
}: Props) {
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [pruneOpen, setPruneOpen] = useState(false);
  const [pruneDays, setPruneDays] = useState<number>(30);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  // "12 min ago" moves on by itself: re-render the times once a minute.
  const [, setMinute] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setMinute((n) => n + 1), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const [pending, setPending] = useState(false);
  /** Deletes that can still be undone, oldest first; each runs out on its own. */
  const [undos, setUndos] = useState<UndoBatch[]>([]);
  const undoBar = useRef<HTMLDivElement>(null);
  /** Bumped by every delete or undo here, so an older read of the hub never overwrites it. */
  const undoVersion = useRef(0);
  const loadPending = useRef(onLoadPending);
  loadPending.current = onLoadPending;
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

  // The hub holds deletions for their whole window, so Undo survives a reload,
  // a tab switch, or a hub restart; coming back to the page picks up what
  // another tab undid or deleted.
  useEffect(() => {
    let gone = false;
    const sync = async () => {
      const version = undoVersion.current;
      try {
        const { hubNow, undoMs, deleted } = await loadPending.current();
        if (!gone && version === undoVersion.current) setUndos(batchesFromPending(deleted, hubNow, undoMs));
      } catch {
        // Undo just isn't offered again; nothing else depends on it.
      }
    };
    void sync();
    const onVisible = () => {
      if (document.visibilityState === "visible") void sync();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      gone = true;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, []);

  // Each delete leaves the bar a second before the hub purges it.
  useEffect(() => {
    if (!undos.length) return;
    const next = Math.min(...undos.map(batchEnds));
    const timer = window.setTimeout(() => {
      const left = liveBatches(undos);
      if (!left.length && undoBar.current?.contains(document.activeElement)) {
        // Never leave focus on the page itself: Space there would open the mic.
        (rows.current.values().next().value ?? newRef.current)?.focus();
        say("Undo expired.");
      }
      setUndos(left);
    }, Math.max(0, next - Date.now()));
    return () => window.clearTimeout(timer);
  }, [undos]);

  async function remove(request: DeleteRequest, focusFrom: string[]) {
    if (pending) return;
    setPending(true);
    setError("");
    const order = chats.map((chat) => chat.id);
    const titles = new Map(chats.map((chat) => [chat.id, chat.title]));
    try {
      undoVersion.current += 1;
      const outcome = await onDelete(request);
      if (!outcome.deleted.length) {
        say("Nothing to delete.");
        return;
      }
      // What the hub did comes first: Undo is offered even if a follow-up failed.
      const batchTitles = outcome.deleted.map((id) => titles.get(id) ?? "Chat");
      const text = deletedText(batchTitles);
      setUndos((current) => [
        ...liveBatches(current),
        { ids: outcome.deleted, titles: batchTitles, undoMs: outcome.undoMs, at: Date.now() },
      ]);
      if (outcome.warning) setError(outcome.warning);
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
    const live = liveBatches(undos);
    if (!live.length || pending) return;
    const all = undoAll(live);
    undoVersion.current += 1;
    setPending(true);
    setError("");
    try {
      const { restored, warning } = await onRestore(all.ids);
      setUndos([]);
      say(
        restored.length === 1
          ? `Brought back “${all.titles.get(restored[0]!) ?? "the chat"}”.`
          : `Brought back ${chatsWord(restored.length)}.`,
      );
      if (warning) setError(warning);
      setFocusTarget(restored[0] ?? "new");
    } catch (failure) {
      setUndos([]);
      setError(message(failure));
      setFocusTarget("new");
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
      <div className="chats-start">
        <button ref={newRef} type="button" className="new-chat" onClick={onNew} disabled={busy}>
          <Icon name="compose" size={16} />
          New chat
        </button>
        {onInvite ? (
          <button type="button" className="invite-everyone" onClick={onInvite} disabled={busy}>
            <Icon name="people" size={16} />
            Invite everyone
          </button>
        ) : null}
      </div>

      {chats.length ? (
        <div className="chats-tools">
          <button
            type="button"
            className="btn chats-tool"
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
              className="btn chats-tool"
              aria-expanded={pruneOpen}
              aria-controls="chats-prune"
              onClick={() => {
                if (!pruneOpen) void onRefresh().catch(() => {});
                setPruneOpen((open) => !open);
              }}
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
              hint={`Press again to delete them. ${MEMORIES_STAY}`}
              baseClass="btn btn-danger"
              disabled={!pruneCount || pruneBlocked}
              busy={pending}
              // Exactly the chats marked in the list go, nothing the hub sees differently.
              onConfirm={() => void remove({ ids: [...going] }, [...going])}
            />
          </div>
        </div>
      ) : null}

      {error ? (
        <p className="chats-error" role="alert">
          {error}
        </p>
      ) : null}

      {chats.length === 0 && !pending ? (
        <div className="panel-empty">
          {cast.length ? (
            <span className="panel-empty-faces" aria-hidden="true">
              {cast.map((member) => (
                <Face key={member.id} agent={member} size={38} />
              ))}
            </span>
          ) : null}
          <p className="panel-empty-title">No past chats yet</p>
          <p className="panel-empty-body">Talk to her on the stage. Each chat you start shows up here.</p>
        </div>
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
                    <span className="thread-when">
                      {chat.roundtable ? <span className="thread-table">Roundtable · </span> : null}
                      {locked ? "Answering now" : meta}
                    </span>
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
                  <button type="submit" className="btn btn-primary" disabled={pending}>
                    Save
                  </button>
                  <button type="button" className="btn btn-quiet" onClick={() => stopRename(chat.id)}>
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
                  {marked?.has(chat.id) ? <span className="thread-mark">Reminder went off · </span> : null}
                  {chat.roundtable ? <span className="thread-table">Roundtable · </span> : null}
                  {meta}
                  {goes ? <span className="thread-going">, will be deleted</span> : null}
                </span>
              </button>
              <span className="thread-actions">
                <button
                  type="button"
                  className="btn btn-quiet btn-icon thread-icon"
                  aria-label={`Rename “${chat.title}”`}
                  title="Rename"
                  onClick={() => startRename(chat)}
                >
                  <PencilGlyph />
                </button>
                <ConfirmButton
                  baseClass="btn btn-quiet btn-icon thread-icon"
                  className="thread-delete"
                  label={<BinGlyph />}
                  ariaLabel={locked ? `Delete “${chat.title}” (still answering)` : `Delete “${chat.title}”`}
                  confirmLabel="Delete?"
                  hint={`Press again to delete “${chat.title}”. ${MEMORIES_STAY}`}
                  confirmAriaLabel={`Delete “${chat.title}”?`}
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
            className="btn btn-quiet"
            disabled={!selectable.length}
            onClick={() => setSelected(allPicked ? new Set() : new Set(selectable.map((chat) => chat.id)))}
          >
            {allPicked ? "Select none" : "Select all"}
          </button>
          <ConfirmButton
            label={selected.size ? `Delete ${selected.size}` : "Delete"}
            confirmLabel={`Delete ${chatsWord(selected.size)}?`}
            hint={`Press again to delete them. ${MEMORIES_STAY}`}
            baseClass="btn btn-danger"
            disabled={!selected.size}
            busy={pending}
            onConfirm={() => void remove({ ids: [...selected] }, [...selected])}
          />
        </div>
      ) : null}

      {undos.length ? (
        <div ref={undoBar} className="chats-undo" role="group" aria-label="Deleted">
          <p className="chats-undo-text">{undoText(undos)}</p>
          <button type="button" className="btn btn-primary" onClick={() => void bringBack()} aria-disabled={pending || undefined}>
            Undo
          </button>
          <span
            key={undos.at(-1)!.at}
            className="chats-undo-clock"
            aria-hidden="true"
            style={{ animationDuration: `${Math.max(0, batchEnds(undos.at(-1)!) - Date.now())}ms` }}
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
