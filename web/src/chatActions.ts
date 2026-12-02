/**
 * Deleting and restoring chats on the hub, and where the page goes after:
 * the open chat deleted → the newest one left (or a fresh one); undone → back
 * to it. What the hub did is reported first; a failing follow-up (list
 * reload, opening a chat) becomes a warning, never a lost Undo.
 */
import type { ChatSummary, PendingDeletion } from "./chats.ts";

export type DeleteRequest = { ids: string[] } | { olderThanDays: number };
export type DeleteOutcome = { deleted: string[]; undoMs: number; warning?: string };
export type RestoreOutcome = { restored: string[]; warning?: string };

type Api = (path: string, init?: RequestInit) => Promise<any>;

export type ChatActionDeps = {
  api: Api;
  activeId: () => string | null;
  /** A turn is running in the open chat. */
  busy: () => boolean;
  setChats: (update: ChatSummary[] | ((current: ChatSummary[]) => ChatSummary[])) => void;
  /** Stop what's playing and open this chat. */
  openChat: (id: string) => Promise<void>;
};

const statusOf = (error: unknown) => (error as { status?: number } | null)?.status;

export function createChatActions(deps: () => ChatActionDeps) {
  /** Open chats that were deleted, newest last, and the empty chat made to stand in, if any. */
  const movedAway: { from: string; fresh: string | null }[] = [];

  const loadChats = async () => ((await deps().api("/api/threads")).threads ?? []) as ChatSummary[];

  /** After a 404 or 409 the list is probably stale (another tab): show it as the hub has it. */
  async function refreshAfter(error: unknown) {
    const status = statusOf(error);
    if (status !== 404 && status !== 409) return;
    try {
      deps().setChats(await loadChats());
    } catch {
      // The error itself is what the owner needs to see.
    }
  }

  async function remove(request: DeleteRequest): Promise<DeleteOutcome> {
    const { api, activeId, setChats, openChat } = deps();
    const single = "ids" in request && request.ids.length === 1;
    let outcome: DeleteOutcome;
    try {
      outcome = (await api(single ? `/api/threads/${(request as { ids: string[] }).ids[0]}` : "/api/threads/delete", {
        method: single ? "DELETE" : "POST",
        // A JSON content type with no body is a 400 on the hub, so DELETE sends {}.
        body: single ? "{}" : JSON.stringify(request),
      })) as DeleteOutcome;
    } catch (error) {
      await refreshAfter(error);
      throw error;
    }
    const gone = new Set(outcome.deleted);
    if (!gone.size) return outcome;
    const openId = activeId();
    const openGone = openId != null && gone.has(openId);
    try {
      let list = await loadChats();
      if (!openGone) {
        setChats(list);
        return outcome;
      }
      let next = list[0]?.id ?? null;
      let fresh: string | null = null;
      if (!next) {
        const created = await api("/api/threads", { method: "POST", body: JSON.stringify({ title: "New chat" }) });
        next = fresh = created.thread.id as string;
        list = await loadChats();
      }
      movedAway.push({ from: openId, fresh });
      setChats(list);
      await openChat(next);
      return outcome;
    } catch {
      setChats((current) => current.filter((chat) => !gone.has(chat.id)));
      return {
        ...outcome,
        warning: openGone
          ? "Deleted, but another chat didn't open. Pick one from the list."
          : "Deleted, but the list didn't refresh. Close and reopen Past chats.",
      };
    }
  }

  async function restore(ids: string[]): Promise<RestoreOutcome> {
    const { api, busy, setChats, openChat } = deps();
    let restored: string[];
    try {
      restored = ((await api("/api/threads/restore", { method: "POST", body: JSON.stringify({ ids }) })).restored ??
        []) as string[];
    } catch (error) {
      await refreshAfter(error);
      throw statusOf(error) === 404 ? Object.assign(new Error("Already back, or gone for good."), { status: 404 }) : error;
    }
    const back = new Set(restored);
    // Return to the most recently left chat that actually came back.
    const returning = [...movedAway].reverse().find((entry) => back.has(entry.from)) ?? null;
    const settled = movedAway.filter((entry) => back.has(entry.from));
    for (const entry of settled) movedAway.splice(movedAway.indexOf(entry), 1);
    try {
      let list = await loadChats();
      if (returning && !busy()) {
        // Empty chats made to stand in go again, quietly.
        for (const entry of settled) {
          const stand = entry.fresh ? list.find((chat) => chat.id === entry.fresh) : undefined;
          if (stand && stand.message_count === 0) {
            await api(`/api/threads/${stand.id}`, { method: "DELETE", body: "{}" }).catch(() => null);
            list = list.filter((chat) => chat.id !== stand.id);
          }
        }
        setChats(list);
        await openChat(returning.from);
      } else {
        setChats(list);
      }
      return { restored };
    } catch {
      return { restored, warning: "Brought back, but the list didn't refresh. Close and reopen Past chats." };
    }
  }

  /** Deletions the hub can still undo (survives a page reload). */
  async function pending(): Promise<{ hubNow: string; undoMs: number; deleted: PendingDeletion[] }> {
    const data = await deps().api("/api/threads/deleted");
    return { hubNow: data.now as string, undoMs: data.undoMs as number, deleted: (data.deleted ?? []) as PendingDeletion[] };
  }

  return { remove, restore, pending, movedAway: () => movedAway.map((entry) => ({ ...entry })) };
}

export type ChatActions = ReturnType<typeof createChatActions>;
