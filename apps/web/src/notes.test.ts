import { describe, expect, it } from "vitest";
import { announceNotices, mergeNotices, noticeAsk, noticesFrom, noticeText, undoNoteNotice } from "./memory.ts";
import { parseCommand, viewTarget } from "./nativeBridge.ts";
import { countWords, editClash, NoteError, noteBy, noteErrorText, noteProblem, noteWhen, parseNotesEvent, readNoteList, readOneNote } from "./notes.ts";
import { createEventChannel, type EventSourceLike } from "./reminders.ts";

describe("notes from the hub", () => {
  it("reads the list and drops what isn't a note", () => {
    const list = readNoteList({
      notes: [
        { id: 3, text: "Boiler code 4417", agentId: "yuri", createdAt: "2026-12-05T09:00:00Z", updatedAt: "2026-12-05T10:00:00Z" },
        { id: 2, text: "Shopping", agentId: null, createdAt: "2026-12-04T09:00:00Z" },
        { id: "x", text: 4 },
      ],
      total: 7,
      query: "code",
    });
    expect(list.notes.map((note) => note.id)).toEqual([3, 2]);
    expect(list.notes[1]!.updatedAt).toBe("2026-12-04T09:00:00Z");
    expect(list.total).toBe(7);
    expect(readNoteList(null)).toEqual({ notes: [], total: 0, query: "" });
    expect(readOneNote({ note: { id: 1, text: "hi" } })?.text).toBe("hi");
    expect(readOneNote({})).toBeNull();
  });

  it("says what went wrong in plain words", () => {
    expect(noteErrorText(new NoteError(0, null, ""))).toMatch(/Can't reach Nefarith/);
    expect(noteErrorText(new NoteError(400, "invalid", "A note can't be empty"))).toBe("A note can't be empty.");
    expect(noteErrorText(new NoteError(500, null, ""))).toBe("Something went wrong (500). Try again.");
    expect(noteProblem("  ")).toBe("Write something first.");
    expect(noteProblem("x".repeat(4001))).toMatch(/at most 4000/);
    expect(noteProblem("milk")).toBe("");
  });

  it("dates, authors and counts", () => {
    const now = new Date(2026, 11, 5, 15, 0).getTime();
    expect(noteWhen(new Date(2026, 11, 5, 9, 30).toISOString(), now)).toMatch(/^Today, /);
    expect(noteWhen(new Date(2026, 11, 4, 9, 30).toISOString(), now)).toMatch(/^Yesterday, /);
    expect(noteWhen(new Date(2026, 10, 20).toISOString(), now)).not.toMatch(/2026/);
    expect(noteWhen(new Date(2025, 10, 20).toISOString(), now)).toMatch(/2025/);
    expect(noteWhen("nope", now)).toBe("");
    expect(noteBy({ agentId: null }, () => "Nef")).toBe("By you");
    expect(noteBy({ agentId: "yuri" }, () => "Yuri")).toBe("By Yuri");
    expect(countWords(1, 1, false)).toBe("1 note");
    expect(countWords(2, 12, true)).toBe("2 of 12 notes");
  });

  it("reads the notes event", () => {
    expect(parseNotesEvent(JSON.stringify({ change: "added", id: 4 }))).toEqual({ change: "added", id: 4 });
    expect(parseNotesEvent(JSON.stringify({ change: "moved", id: 4 }))).toBeNull();
    expect(parseNotesEvent("{")).toBeNull();
  });
});

describe("notes in the chat", () => {
  it("shows what she wrote or changed, with a link to Notes", () => {
    const notices = noticesFrom({ notes: { added: [{ id: 5, text: "Boiler code\n4417" }], edited: [{ id: 6, text: "Shopping: eggs", before: "Shopping" }] } }, { afterId: "m1", agentId: "nef" });
    expect(notices.map((notice) => notice.kind)).toEqual(["noted", "note-edited"]);
    expect(noticeText(notices[0]!, () => "Nef")).toBe("Note saved: Boiler code 4417.");
    expect(noticeAsk(notices[0]!, notices)).toEqual({ before: "See it in", link: "Notes" });
    expect(notices.every((notice) => notice.note)).toBe(true);
    expect(announceNotices(notices, () => "Nef")).toMatch(/Note changed: Shopping: eggs\. See it in Notes\./);
  });

  it("a changed note can be put back, and each turn's change keeps its own line (review, 5 Dec)", () => {
    const first = noticesFrom({ notes: { edited: [{ id: 6, text: "Shopping:\n- eggs\n- bread", before: "Shopping:\n- eggs" }] } }, { afterId: "m1", agentId: "nef" });
    expect(first[0]!.noteEdit).toEqual({ id: 6, before: "Shopping:\n- eggs", after: "Shopping:\n- eggs\n- bread" });
    const second = noticesFrom({ notes: { edited: [{ id: 6, text: "Shopping:\n- eggs\n- bread\n- jam", before: "Shopping:\n- eggs\n- bread" }] } }, { afterId: "m2", agentId: "nef" });
    const merged = mergeNotices(first, second);
    expect(merged).toHaveLength(2);
    const undone = undoNoteNotice(merged, merged[0]!.id);
    expect(noticeText(undone[0]!, () => "Nef")).toBe("Note changed back: Shopping: - eggs.");
    expect(noticeAsk(undone[0]!, undone)).toBeNull();
    expect(undone[1]!.undone).toBeUndefined();
  });

  it("warns about a change made elsewhere to the note being edited, not its own save or old news", () => {
    const change = (id: number, kind: "added" | "edited" | "deleted", seq: number) => ({ id, change: kind, seq });
    expect(editClash(change(3, "edited", 5), 3, 4, false)).toBe("edited");
    expect(editClash(change(3, "deleted", 5), 3, 4, false)).toBe("deleted");
    expect(editClash(change(3, "edited", 4), 3, 4, false)).toBeNull();
    expect(editClash(change(3, "edited", 5), 3, 4, true)).toBeNull();
    expect(editClash(change(2, "edited", 5), 3, 4, false)).toBeNull();
    expect(editClash(null, 3, 0, false)).toBeNull();
  });

  it("says so when she claimed a note and none was written", () => {
    const [missed] = noticesFrom({ missed: [{ content: "jot this down", note: true }] }, { afterId: "m1", agentId: "yuri" });
    expect(noticeText(missed!, () => "Yuri")).toBe("Yuri didn't write that note.");
    expect(noticeAsk(missed!, [missed!])).toEqual({ before: "Ask again, or write it in", link: "Notes" });
  });
});

describe("opening Notes", () => {
  it("a companion's open_view and the Mac app both open the Notes tab", () => {
    expect(viewTarget("notes")).toEqual({ kind: "rail", tab: "notes" });
    expect(parseCommand({ type: "open", view: "notes" })).toEqual({ type: "open", view: "notes" });
  });

  it("reloads on a notes event from the push channel", () => {
    const sources: { listeners: Map<string, ((event: { data: string }) => void)[]> }[] = [];
    const got: string[] = [];
    createEventChannel({
      url: "/api/events",
      open: () => {
        const source = {
          readyState: 0,
          onopen: null,
          onerror: null,
          listeners: new Map<string, ((event: { data: string }) => void)[]>(),
          addEventListener(type: string, listener: (event: { data: string }) => void) {
            this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
          },
          close() {},
        };
        sources.push(source);
        return source as EventSourceLike;
      },
      onReminder: () => {},
      onNotes: (data) => got.push(data),
    });
    for (const listener of sources[0]!.listeners.get("notes") ?? []) listener({ data: '{"change":"added","id":1}' });
    expect(got).toEqual(['{"change":"added","id":1}']);
  });
});
