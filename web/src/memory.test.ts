import { describe, expect, it } from "vitest";
import {
  cleanKey,
  emptyText,
  filterMemories,
  keyLabel,
  mergeNotices,
  normalizeMemory,
  noticeText,
  noticesFrom,
  proposedCount,
  type Memory,
} from "./memory.ts";

let next = 1;
function memory(partial: Partial<Memory>): Memory {
  return normalizeMemory({ id: next++, content: "x", created_at: "2026-11-30T10:00:00Z", ...partial });
}

describe("filterMemories", () => {
  const pref = memory({ kind: "preference", content: "Likes jazz" });
  const fact = memory({ kind: "fact" });
  const openTask = memory({ kind: "task", status: "active" });
  const doneTask = memory({ kind: "task", status: "completed" });
  const dev = memory({ kind: "development" });
  const proposed = memory({ kind: "preference", status: "proposed" });
  const archived = memory({ kind: "fact", status: "archived" });
  const list = [doneTask, pref, fact, openTask, dev, proposed, archived];

  it("All shows settled memories, done tasks last, never proposals or archived", () => {
    expect(filterMemories(list, "all").map((m) => m.id)).toEqual([pref.id, fact.id, openTask.id, dev.id, doneTask.id]);
  });

  it("Tasks keeps done tasks after open ones", () => {
    expect(filterMemories(list, "task")).toEqual([openTask, doneTask]);
  });

  it("Preferences leaves proposed preferences to Needs OK", () => {
    expect(filterMemories(list, "preference")).toEqual([pref]);
    expect(filterMemories(list, "proposed")).toEqual([proposed]);
  });

  it("Developments", () => {
    expect(filterMemories(list, "development")).toEqual([dev]);
  });

  it("counts proposals", () => {
    expect(proposedCount(list)).toBe(1);
    expect(proposedCount([])).toBe(0);
  });
});

describe("normalizeMemory", () => {
  it("treats an old row as an active fact", () => {
    const old = normalizeMemory({ id: 3, content: "Allergic to peanuts", created_at: "2026-01-01" });
    expect(old).toMatchObject({ kind: "fact", status: "active", key: null, updated_at: "2026-01-01" });
  });

  it("drops unknown kinds", () => {
    expect(normalizeMemory({ id: 1, content: "a", kind: "mood" as never }).kind).toBe("fact");
  });
});

describe("empty text", () => {
  it("has a line for every filter", () => {
    for (const filter of ["all", "preference", "task", "development", "proposed"] as const) {
      expect(emptyText(filter).length).toBeGreaterThan(5);
    }
  });
});

describe("keys", () => {
  it("reads a key as words", () => {
    expect(keyLabel("music.likes")).toBe("music likes");
    expect(keyLabel("wake_nef")).toBe("wake nef");
  });

  it("cleans a typed key", () => {
    expect(cleanKey("  Music Likes ")).toBe("music.likes");
    expect(cleanKey("   ")).toBeNull();
  });
});

describe("noticesFrom", () => {
  const at = { afterId: "m1", agentId: "nef" };

  it("tells saved from proposed and done", () => {
    const notices = noticesFrom(
      {
        remembered: [
          { id: 1, content: "Likes jazz", kind: "preference", status: "active" },
          { id: 2, content: "Wakes at 6", kind: "preference", status: "proposed" },
        ],
        completed: [{ id: 3, content: "Rename screenshots" }],
      },
      at,
    );
    expect(notices.map((n) => [n.kind, n.content, n.agentId, n.afterId])).toEqual([
      ["saved", "Likes jazz", null, "m1"],
      ["proposed", "Wakes at 6", "nef", "m1"],
      ["done", "Rename screenshots", null, "m1"],
    ]);
  });

  it("reads verbal accept and reject from any event", () => {
    const notices = noticesFrom({ accepted: [{ id: 2, content: "Wakes at 6" }], rejected: [{ id: 4, content: "Hates tea" }] }, at);
    expect(notices.map((n) => n.kind)).toEqual(["accepted", "rejected"]);
  });

  it("treats a remembered item without a status as saved (older hub)", () => {
    expect(noticesFrom({ remembered: [{ content: "Allergic to peanuts" }] }, at)[0]?.kind).toBe("saved");
  });

  it("ignores junk", () => {
    expect(noticesFrom(null, at)).toEqual([]);
    expect(noticesFrom({ remembered: "nope", completed: [null, { id: 1 }, { content: "  " }] }, at)).toEqual([]);
  });
});

describe("mergeNotices", () => {
  const at = { afterId: "m1", agentId: "nef" };

  it("replaces a proposal once it is accepted", () => {
    const proposed = noticesFrom({ remembered: [{ id: 2, content: "Wakes at 6", status: "proposed" }] }, at);
    const accepted = noticesFrom({ accepted: [{ id: 2, content: "Wakes at 6" }] }, { ...at, afterId: "m2" });
    const merged = mergeNotices(proposed, accepted);
    expect(merged.map((n) => [n.kind, n.afterId])).toEqual([["accepted", "m2"]]);
  });

  it("does not double up the same notice", () => {
    const one = noticesFrom({ remembered: [{ id: 1, content: "a", status: "active" }] }, at);
    expect(mergeNotices(one, one)).toHaveLength(1);
  });
});

describe("noticeText", () => {
  const nameFor = (id: string) => (id === "nef" ? "Nef" : id);
  const base = { id: "x", content: "Likes jazz", agentId: null, afterId: null };

  it("reads at a glance", () => {
    expect(noticeText({ ...base, kind: "saved" }, nameFor)).toBe("Saved: Likes jazz");
    expect(noticeText({ ...base, kind: "accepted" }, nameFor)).toBe("Saved: Likes jazz");
    expect(noticeText({ ...base, kind: "done" }, nameFor)).toBe("Done: Likes jazz");
    expect(noticeText({ ...base, kind: "rejected" }, nameFor)).toBe("Not saved: Likes jazz");
    expect(noticeText({ ...base, kind: "proposed", agentId: "nef" }, nameFor)).toBe("Nef wants to remember: Likes jazz");
  });
});
