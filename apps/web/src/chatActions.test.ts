import { describe, expect, it } from "vitest";
import { createChatActions, type ChatActionDeps } from "./chatActions.ts";
import type { ChatSummary } from "./chats.ts";

const chat = (id: string, message_count = 2): ChatSummary => ({ id, title: id, long_session: 0, message_count });
const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

/** A pretend hub: chats on the server, calls recorded, failures on demand. */
type Store = Pick<Storage, "getItem" | "setItem">;
const memoryStore = (): Store => {
  const data = new Map<string, string>();
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) };
};

function setup(initial: string[], open: string | null, storage: Store | null = null) {
  const hub = { live: initial.map((id) => chat(id)), deleted: [] as ChatSummary[], failList: false, failRestore: null as number | null, nextId: 1 };
  const calls: string[] = [];
  let shown: ChatSummary[] = [...hub.live];
  let active = open;
  const opened: string[] = [];
  const api: ChatActionDeps["api"] = async (path, init) => {
    const method = init?.method ?? "GET";
    calls.push(`${method} ${path}`);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (method === "GET" && path === "/api/threads") {
      if (hub.failList) throw new Error("offline");
      return { threads: hub.live };
    }
    if (method === "POST" && path === "/api/threads") {
      const made = chat(`fresh-${hub.nextId++}`, 0);
      hub.live.unshift(made);
      return { thread: made };
    }
    const remove = (ids: string[]) => {
      const missing = ids.filter((id) => !hub.live.some((c) => c.id === id));
      if (missing.length) throw httpError(404, "Some of those chats aren't there anymore.");
      for (const id of ids) hub.deleted.push(hub.live.find((c) => c.id === id)!);
      hub.live = hub.live.filter((c) => !ids.includes(c.id));
      return { deleted: ids, undoMs: 30_000 };
    };
    if (method === "DELETE") return remove([path.split("/").pop()!]);
    if (path === "/api/threads/delete") return remove(body.ids);
    if (path === "/api/threads/restore") {
      if (hub.failRestore) throw httpError(hub.failRestore, "nope");
      const back = hub.deleted.filter((c) => body.ids.includes(c.id));
      if (!back.length) throw httpError(404, "Already back, or gone for good.");
      hub.deleted = hub.deleted.filter((c) => !back.includes(c));
      hub.live = [...back, ...hub.live];
      return { restored: back.map((c) => c.id) };
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const make = () => createChatActions(() => ({
    storage,
    api,
    activeId: () => active,
    busy: () => false,
    setChats: (update) => {
      shown = typeof update === "function" ? update(shown) : update;
    },
    openChat: async (id) => {
      if (hub.failList) throw new Error("offline");
      active = id;
      opened.push(id);
    },
  }));
  const actions = make();
  return { hub, actions, make, calls, opened, shown: () => shown.map((c) => c.id), active: () => active };
}

describe("deleting chats", () => {
  it("moves off the open chat to the newest one left", async () => {
    const t = setup(["a", "b", "c"], "a");
    const outcome = await t.actions.remove({ ids: ["a"] });
    expect(outcome.deleted).toEqual(["a"]);
    expect(t.active()).toBe("b");
    expect(t.shown()).toEqual(["b", "c"]);
  });

  it("makes a fresh chat when the last one goes, and removes it again on Undo if it stayed empty", async () => {
    const t = setup(["a"], "a");
    await t.actions.remove({ ids: ["a"] });
    expect(t.active()).toBe("fresh-1");
    const back = await t.actions.restore(["a"]);
    expect(back.restored).toEqual(["a"]);
    expect(t.active()).toBe("a");
    expect(t.calls).toContain("DELETE /api/threads/fresh-1");
  });

  it("keeps the Undo when a follow-up fails after the hub deleted", async () => {
    const t = setup(["a", "b"], "a");
    t.hub.failList = true;
    const outcome = await t.actions.remove({ ids: ["a"] });
    expect(outcome.deleted).toEqual(["a"]);
    expect(outcome.warning).toMatch(/Deleted, but another chat didn't open/);
    expect(t.shown()).toEqual(["b"]);
  });

  it("refreshes the list when the hub says a chat is already gone (another tab)", async () => {
    const t = setup(["a", "b"], "b");
    t.hub.live = t.hub.live.filter((c) => c.id !== "a");
    await expect(t.actions.remove({ ids: ["a"] })).rejects.toThrow(/aren't there/);
    expect(t.shown()).toEqual(["b"]);
  });
});

describe("undoing deletes", () => {
  it("returns to the most recent moved-away chat that actually came back", async () => {
    const t = setup(["a", "b", "c", "d"], "a");
    await t.actions.remove({ ids: ["a"] }); // open: b
    await t.actions.remove({ ids: ["b"] }); // open: c
    expect(t.active()).toBe("c");
    expect(t.actions.movedAway().map((m) => m.from)).toEqual(["a", "b"]);
    await t.actions.restore(["a", "b"]);
    expect(t.active()).toBe("b");
    expect(t.actions.movedAway()).toEqual([]);
  });

  it("goes back to an earlier one when the latest isn't restored", async () => {
    const t = setup(["a", "b", "c"], "a");
    await t.actions.remove({ ids: ["a"] });
    await t.actions.remove({ ids: ["b"] });
    t.hub.deleted = t.hub.deleted.filter((c) => c.id !== "b"); // b was purged
    await t.actions.restore(["a", "b"]);
    expect(t.active()).toBe("a");
  });

  it("keeps the restore when the list reload fails", async () => {
    const t = setup(["a", "b"], "b");
    await t.actions.remove({ ids: ["a"] });
    t.hub.failList = true;
    const back = await t.actions.restore(["a"]);
    expect(back.restored).toEqual(["a"]);
    expect(back.warning).toMatch(/Brought back, but/);
  });

  it("says plainly when it's too late, and refreshes the list", async () => {
    const t = setup(["a", "b"], "b");
    await t.actions.remove({ ids: ["a"] });
    t.hub.deleted = [];
    const before = t.calls.length;
    await expect(t.actions.restore(["a"])).rejects.toThrow("Already back, or gone for good.");
    expect(t.calls.slice(before)).toContain("GET /api/threads");
  });
});

describe("Undo after a reload", () => {
  it("still goes back to the chat you were in, and drops the empty stand-in", async () => {
    const storage = memoryStore();
    const t = setup(["a"], "a", storage);
    await t.actions.remove({ ids: ["a"] });
    expect(t.active()).toBe("fresh-1");

    const reloaded = t.make(); // a new page: only sessionStorage carried over
    expect(reloaded.movedAway()).toEqual([{ from: "a", fresh: "fresh-1" }]);
    await reloaded.restore(["a"]);
    expect(t.active()).toBe("a");
    expect(t.calls).toContain("DELETE /api/threads/fresh-1");
    expect(t.make().movedAway()).toEqual([]);
  });

  it("works without storage, and with storage that throws", async () => {
    const broken: Store = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    const t = setup(["a", "b"], "a", broken);
    await t.actions.remove({ ids: ["a"] });
    await t.actions.restore(["a"]);
    expect(t.active()).toBe("a");
  });
});
