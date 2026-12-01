import { describe, expect, it } from "vitest";
import { chatsWord, cleanTitle, deletedText, focusAfterRemoval, lastActiveLabel, liveBatches, olderThan, undoAll, undoText, type UndoBatch } from "./chats.ts";

const NOW = new Date(2026, 11, 1, 15, 0).getTime();
const daysAgo = (n: number, hour = 12) => {
  const at = new Date(NOW);
  at.setDate(at.getDate() - n);
  at.setHours(hour, 0, 0, 0);
  return at.toISOString();
};

describe("lastActiveLabel", () => {
  it("speaks in days for the last week", () => {
    expect(lastActiveLabel(daysAgo(0, 9), NOW)).toBe("Today");
    expect(lastActiveLabel(daysAgo(1, 23), NOW)).toBe("Yesterday");
    expect(lastActiveLabel(daysAgo(4), NOW)).toBe("4 days ago");
  });

  it("gives a date after that, with the year only when it differs", () => {
    expect(lastActiveLabel(daysAgo(20), NOW)).not.toMatch(/\d{4}/);
    expect(lastActiveLabel(daysAgo(400), NOW)).toMatch(/\d{4}/);
  });

  it("says nothing for a missing or broken date", () => {
    expect(lastActiveLabel(undefined, NOW)).toBe("");
    expect(lastActiveLabel("nope", NOW)).toBe("");
  });
});

describe("olderThan", () => {
  const chats = [
    { id: "new", title: "", long_session: 0, last_active_at: daysAgo(2) },
    { id: "month", title: "", long_session: 0, last_active_at: daysAgo(31) },
    { id: "ancient", title: "", long_session: 0, last_active_at: daysAgo(200) },
    { id: "unknown", title: "", long_session: 0 },
  ];

  it("picks chats with nothing said since the cutoff", () => {
    expect(olderThan(chats, 7, NOW)).toEqual(["month", "ancient"]);
    expect(olderThan(chats, 90, NOW)).toEqual(["ancient"]);
    expect(olderThan(chats, 365, NOW)).toEqual([]);
  });
});

describe("focusAfterRemoval", () => {
  it("moves to the next row that stays, else the one before", () => {
    expect(focusAfterRemoval(["a", "b", "c"], ["b"])).toBe("c");
    expect(focusAfterRemoval(["a", "b", "c"], ["c"])).toBe("b");
    expect(focusAfterRemoval(["a", "b", "c", "d"], ["b", "c"])).toBe("d");
    expect(focusAfterRemoval(["a", "b"], ["a", "b"])).toBeNull();
    expect(focusAfterRemoval(["a"], ["x"])).toBeNull();
  });
});

describe("words", () => {
  it("counts chats", () => {
    expect(chatsWord(1)).toBe("1 chat");
    expect(chatsWord(3)).toBe("3 chats");
  });

  it("tidies a new name", () => {
    expect(cleanTitle("  Trip \n to   Kyoto ")).toBe("Trip to Kyoto");
    expect(cleanTitle("   ")).toBeNull();
    expect(cleanTitle("x".repeat(100))).toHaveLength(80);
  });

  it("says what was deleted", () => {
    expect(deletedText(["Trip"])).toBe("Deleted “Trip”.");
    expect(deletedText(["a", "b"])).toBe("Deleted 2 chats.");
  });
});

describe("undo batches", () => {
  const batch = (ids: string[], at: number, undoMs = 30_000): UndoBatch => ({ ids, titles: ids.map((id) => id.toUpperCase()), at, undoMs });

  it("each batch expires on its own, a second before the hub purges", () => {
    const first = batch(["a"], 0);
    const second = batch(["b", "c"], 10_000);
    expect(liveBatches([first, second], 28_999)).toHaveLength(2);
    expect(liveBatches([first, second], 29_000)).toEqual([second]);
    expect(liveBatches([first, second], 39_000)).toEqual([]);
  });

  it("names the newest delete and counts the rest", () => {
    expect(undoText([batch(["a"], 0)])).toBe("Deleted “A”.");
    expect(undoText([batch(["a"], 0), batch(["b"], 1)])).toBe("Deleted “B” and 1 more.");
    expect(undoText([batch(["a", "d"], 0), batch(["b", "c"], 1)])).toBe("Deleted 2 chats and 2 more.");
    expect(undoText([])).toBe("");
  });

  it("undoes the union of every live batch", () => {
    const all = undoAll([batch(["a"], 0), batch(["b", "c"], 1)]);
    expect(all.ids).toEqual(["a", "b", "c"]);
    expect(all.titles.get("b")).toBe("B");
  });
});
