import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import {
  PRUNE_CHOICES,
  TITLE_MAX,
  chatsWord,
  cleanTitle,
  deletedText,
  batchEnds,
  batchesFromPending,
  focusAfterRemoval,
  chatName,
  chatPreview,
  chatTime,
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
import { ChatFace, MoodLegend, MoodStrip, PanelMenu, useLongPress, type MenuAt } from "./ChatRow.tsx";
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
  const moreRef = useRef<HTMLButtonElement>(null);
  /** The "…" menu (Select, Delete old chats) and a row's own menu (right-click, a long press). */
  const [moreAt, setMoreAt] = useState<MenuAt | null>(null);
  const [rowMenu, setRowMenu] = useState<{ id: string; at: MenuAt } | null>(null);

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
      say(`${text} Undo is at the top of the list for ${Math.round(outcome.undoMs / 1000)} seconds.`);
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

  const fallback = { id: "nef", displayName: "Nefarith", accent: "#0a5c5c" } as const;
  const agentOf = (id: string | null | undefined) => cast.find((member) => member.id === id) ?? cast[0] ?? fallback;
  const nameOf = (id: string | null | undefined) => agentOf(id).displayName;
  const clock = new Date();
  const showLegend = !selecting && chats.some((chat) => chat.moods?.length);

  function startSelecting(on: boolean) {
    setSelecting(on);
    setSelected(new Set());
    setRenamingId(null);
    setPruneOpen(false);
    setError("");
    if (on) setFocusTarget(chats[0]?.id ?? "new");
  }

  function openPrune() {
    void onRefresh().catch(() => {});
    setSelecting(false);
    setPruneOpen(true);
    window.setTimeout(() => document.querySelector<HTMLElement>("#chats-prune select")?.focus(), 0);
  }

  const openRowMenu = (chat: ChatSummary, x: number, y: number, from: HTMLElement | null) => {
    setMoreAt(null);
    setRowMenu({ id: chat.id, at: { x, y, from } });
  };

  const onRowContext = (event: MouseEvent<HTMLElement>, chat: ChatSummary) => {
    event.preventDefault();
    const from = rows.current.get(chat.id) ?? null;
    // From the keyboard (the menu key, Shift+F10) there's no pointer: open it under the row's name.
    if (event.clientX === 0 && event.clientY === 0 && from) {
      const box = from.getBoundingClientRect();
      openRowMenu(chat, box.left + 56, box.top + 28, from);
    } else openRowMenu(chat, event.clientX, event.clientY, from);
  };

  const hold = useLongPress((x, y, target) => {
    const id = target.dataset.chat;
    const chat = id ? chats.find((one) => one.id === id) : undefined;
    if (chat) openRowMenu(chat, x, y, rows.current.get(chat.id) ?? null);
  });

  const menuChat = rowMenu ? chats.find((chat) => chat.id === rowMenu.id) : undefined;

  /** Face, name, time, two lines of her newest message and her mood strip: one row of the iPhone's list. */
  const rowBody = (chat: ChatSummary, locked: boolean, goes: boolean) => {
    const agent = agentOf(chat.active_agent_id);
    const second = chat.roundtable ? cast.find((member) => member.id !== agent.id) : undefined;
    return (
      <>
        <ChatFace agent={agent} second={second} />
        <span className="thread-text">
          <span className="thread-top">
            <span className="thread-title">{chatName(chat, nameOf)}</span>
            <span className="thread-when" title={lastActiveLabel(chat.last_active_at)}>
              {marked?.has(chat.id) ? <span className="thread-dot" aria-hidden="true" /> : null}
              {locked ? "Answering now" : chatTime(chat.last_active_at, clock)}
            </span>
          </span>
          <span className="thread-preview">
            {marked?.has(chat.id) ? <span className="thread-mark">Reminder went off · </span> : null}
            {goes ? <span className="thread-going">Will be deleted · </span> : null}
            {chatPreview(chat, nameOf)}
          </span>
          <MoodStrip moods={chat.moods} />
        </span>
      </>
    );
  };

  return (
    <div className="chats-panel">
      <div className="chats-bar">
        {chats.length ? (
          selecting ? (
            <button type="button" className="chats-pill" onClick={() => startSelecting(false)}>
              Cancel
            </button>
          ) : (
            <button
              ref={moreRef}
              type="button"
              className="chats-round"
              aria-label="More"
              title="More"
              aria-haspopup="menu"
              aria-expanded={moreAt != null}
              onClick={(event) => {
                if (moreAt) return setMoreAt(null);
                const box = event.currentTarget.getBoundingClientRect();
                setRowMenu(null);
                setMoreAt({ x: box.left, y: box.bottom + 6, from: event.currentTarget });
              }}
            >
              <Icon name="ellipsis" size={18} />
            </button>
          )
        ) : null}
        <span className="chats-bar-end">
          {onInvite ? (
            <button type="button" className="chats-round" aria-label="Invite everyone" title="Invite everyone" onClick={onInvite} disabled={busy}>
              <Icon name="people" size={17} />
            </button>
          ) : null}
          <button ref={newRef} type="button" className="chats-round chats-new" aria-label="New chat" title="New chat" onClick={onNew} disabled={busy}>
            <Icon name="compose" size={17} />
          </button>
        </span>
      </div>

      {moreAt ? (
        <PanelMenu at={moreAt} label="Past chats" onClose={() => setMoreAt(null)}>
          <button
            type="button"
            role="menuitem"
            className="panel-menu-item"
            onClick={() => {
              setMoreAt(null);
              startSelecting(true);
            }}
          >
            <Icon name="check" size={16} />
            Select
          </button>
          <button
            type="button"
            role="menuitem"
            className="panel-menu-item"
            onClick={() => {
              setMoreAt(null);
              openPrune();
            }}
          >
            <Icon name="trash" size={16} />
            Delete old chats
          </button>
        </PanelMenu>
      ) : null}

      {showLegend ? <MoodLegend /> : null}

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
            <button type="button" className="btn btn-quiet" onClick={() => setPruneOpen(false)}>
              Cancel
            </button>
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
                  {rowBody(chat, locked, false)}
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
          const name = chatName(chat, nameOf);
          return (
            <li
              key={chat.id}
              className={`thread-row${goes ? " going" : ""}${active ? " active" : ""}${rowMenu?.id === chat.id ? " menu-open" : ""}`}
              onContextMenu={(event) => onRowContext(event, chat)}
            >
              <button
                ref={register(chat.id)}
                type="button"
                data-chat={chat.id}
                className={`thread-item${active ? " active" : ""}`}
                aria-current={active || undefined}
                aria-keyshortcuts="Shift+F10"
                onClick={() => {
                  if (hold.takeHeld()) return;
                  onOpen(chat.id);
                }}
                onPointerDown={hold.onPointerDown}
                onPointerMove={hold.onPointerMove}
                onPointerUp={hold.onPointerUp}
                onPointerCancel={hold.onPointerCancel}
                disabled={busy && !active}
              >
                {rowBody(chat, locked, goes)}
              </button>
              <span className="thread-actions">
                <button
                  type="button"
                  className="thread-icon"
                  aria-label={`Rename “${name}”`}
                  title="Rename"
                  onClick={() => startRename(chat)}
                >
                  <Icon name="pencil" size={14} />
                </button>
                <ConfirmButton
                  baseClass="thread-icon"
                  className="thread-delete"
                  label={<Icon name="trash" size={14} />}
                  ariaLabel={locked ? `Delete “${name}” (still answering)` : `Delete “${name}”`}
                  confirmLabel="Delete?"
                  hint={`Press again to delete “${name}”. ${MEMORIES_STAY}`}
                  confirmAriaLabel={`Delete “${name}”?`}
                  disabled={locked}
                  busy={pending}
                  onConfirm={() => void remove({ ids: [chat.id] }, [chat.id])}
                />
              </span>
            </li>
          );
        })}
      </ul>

      {rowMenu && menuChat ? (
        <PanelMenu at={rowMenu.at} label={chatName(menuChat, nameOf)} onClose={() => setRowMenu(null)}>
          <button
            type="button"
            role="menuitem"
            className="panel-menu-item"
            disabled={busy && menuChat.id !== activeId}
            onClick={() => {
              setRowMenu(null);
              onOpen(menuChat.id);
            }}
          >
            <Icon name="chats" size={16} />
            Open
          </button>
          <button
            type="button"
            role="menuitem"
            className="panel-menu-item"
            onClick={() => {
              setRowMenu(null);
              startRename(menuChat);
            }}
          >
            <Icon name="pencil" size={16} />
            Rename
          </button>
          <span className="panel-menu-rule" role="separator" />
          <ConfirmButton
            role="menuitem"
            baseClass="panel-menu-item panel-menu-danger"
            label={
              <>
                <Icon name="trash" size={16} />
                Delete
              </>
            }
            confirmLabel="Press again to delete"
            hint={`Press again to delete “${chatName(menuChat, nameOf)}”. ${MEMORIES_STAY}`}
            disabled={menuChat.id === busyId}
            busy={pending}
            onConfirm={() => {
              setRowMenu(null);
              void remove({ ids: [menuChat.id] }, [menuChat.id]);
            }}
          />
        </PanelMenu>
      ) : null}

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

      {children}

      <p className="sr-only" aria-live="polite">
        {said}
      </p>
    </div>
  );
}
