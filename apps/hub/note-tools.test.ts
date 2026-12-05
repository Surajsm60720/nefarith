import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, it } from "vitest";
import { APP_TOOLS, viewNamed } from "./app-actions.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { parseMacCommands } from "./mac-commands.ts";
import { HUB_TOOLS, MEMORY_TOOLS, roundGuidance, roundSettled, type ToolCall } from "./memory-tools.ts";
import { asksNote, asksNoteEdit, createNoteToolbox, mentionsNotes, NOTE_TOOLS, noteClaim, noteLine } from "./note-tools.ts";
import { REMINDER_TOOLS } from "./reminders.ts";
import { turnContext } from "./turn-context.ts";

const call = (name: string, input: unknown): ToolCall => ({ id: `call-${name}`, name, input });

describe("what the owner asked about notes", () => {
  it("hears a new note", () => {
    for (const text of [
      "make a note: boiler code is 4417",
      "Can you make a note that the plumber comes Tuesday",
      "take a note, oat milk and eggs",
      "note that the wifi password is on the router",
      "jot this down: call the bank",
      "write that down please",
      "add oat milk to my shopping notes",
      "put it in my notes",
      "Note: dentist moved to Friday",
      "save that as a note",
      "牛乳を買うってメモして",
    ]) {
      assert.equal(asksNote(text), true, text);
    }
  });

  it("doesn't hear one in everyday talk", () => {
    for (const text of [
      "Noted.",
      "I took notes in class today",
      "that note was wrong",
      "remember I'm allergic to peanuts",
      "remind me to call mum at 6",
      "the high notes in that song are wild",
      "open my notes",
    ]) {
      assert.equal(asksNote(text), false, text);
    }
  });

  it("hears a change to a note, named now or just before", () => {
    assert.equal(asksNoteEdit("add eggs to my shopping note"), true);
    assert.equal(asksNoteEdit("change that note to say 6pm"), true);
    assert.equal(asksNoteEdit("actually change it to oat milk", "make a note: buy milk"), true);
    assert.equal(asksNoteEdit("actually change it to oat milk", "how was your day"), false);
    assert.equal(asksNoteEdit("what's in my notes?"), false);
  });

  it("knows when notes come up at all", () => {
    assert.equal(mentionsNotes("what's in my notes?"), true);
    assert.equal(mentionsNotes("メモ見せて"), true);
    assert.equal(mentionsNotes("how was your day"), false);
  });

  it("reads her saying a note is written, not offers or denials", () => {
    for (const text of ["I've made a note of that.", "Done, it's in your notes.", "Noted!", "Added it to your shopping note.", "メモしたよ"]) {
      assert.equal(noteClaim(text), true, text);
    }
    for (const text of ["Want me to make a note of that?", "I didn't add it to your notes.", "If you like, I can put it in your notes.", "That note sounds useful."]) {
      assert.equal(noteClaim(text), false, text);
    }
  });
});

describe("note tools", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-notes-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite") };
  let db: Db;
  let n = 0;
  beforeEach(() => {
    db?.close();
    cfg.dbPath = join(dir, `test-${(n += 1)}.sqlite`);
    db = openDb(cfg);
  });
  afterAll(() => {
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const box = (ownerText: string, listed: number[] = [], previousOwner?: string) =>
    createNoteToolbox({ db, ownerText, previousOwner, agentId: "yuri", threadId: "t1", listedIds: new Set(listed) });

  it("are closed, small, and sent between reminders and app screens", () => {
    assert.deepEqual(NOTE_TOOLS.map((tool) => tool.name), ["add_note", "edit_note", "find_notes"]);
    for (const tool of NOTE_TOOLS) {
      assert.equal("strict" in tool, false);
      assert.equal(tool.input_schema.additionalProperties, false);
    }
    assert.deepEqual(
      HUB_TOOLS.map((tool) => tool.name),
      [...MEMORY_TOOLS, ...REMINDER_TOOLS, ...NOTE_TOOLS, ...APP_TOOLS].map((tool) => tool.name),
    );
  });

  it("writes a note only when they asked, word for word, once", () => {
    assert.equal(box("the boiler code is 4417").apply(call("add_note", { text: "Boiler code 4417" })).status, "refused");
    assert.equal(db.notes.count(), 0);
    const tools = box("make a note: boiler code is 4417");
    const saved = tools.apply(call("add_note", { text: "  Boiler code:   4417 " }));
    assert.equal(saved.status, "saved");
    assert.equal(db.notes.list()[0]!.text, "Boiler code: 4417");
    assert.equal(db.notes.list()[0]!.agent_id, "yuri");
    // A second companion answering the same turn, or a repeated call: still one note.
    assert.equal(box("make a note: boiler code is 4417").apply(call("add_note", { text: "Boiler code: 4417." })).status, "duplicate");
    assert.equal(db.notes.count(), 1);
    assert.equal(tools.landed(), 1);
    assert.equal(tools.apply(call("add_note", { text: "" })).status, "refused");
  });

  it("changes only a note in front of her, when they asked", () => {
    const note = db.notes.add({ text: "Shopping: milk", now: new Date().toISOString() });
    assert.equal(box("add eggs to my shopping note").apply(call("edit_note", { id: note.id, text: "Shopping: milk, eggs" })).status, "refused");
    assert.equal(box("nice weather", [note.id]).apply(call("edit_note", { id: note.id, text: "Shopping: milk, eggs" })).status, "refused");
    const tools = box("add eggs to my shopping note", [note.id]);
    const changed = tools.apply(call("edit_note", { id: `#${note.id}`, text: "Shopping: milk, eggs" }));
    assert.equal(changed.status, "corrected");
    assert.equal(db.notes.get(note.id)!.text, "Shopping: milk, eggs");
    assert.deepEqual(tools.effects.edited.map((edit) => edit.before), ["Shopping: milk"]);
  });

  it("finds notes, and what it found can then be changed", () => {
    const note = db.notes.add({ text: "Packing list: passport, charger", now: new Date().toISOString() });
    db.notes.add({ text: "Boiler code 4417", now: new Date().toISOString() });
    const tools = box("add socks to my packing note");
    const found = tools.apply(call("find_notes", { query: "packing" }));
    assert.equal(found.status, "found");
    assert.match(found.content, new RegExp(`\\[note #${note.id}\\] Packing list`));
    assert.doesNotMatch(found.content, /Boiler/);
    assert.equal(tools.apply(call("edit_note", { id: note.id, text: "Packing list: passport, charger, socks" })).status, "corrected");
    assert.equal(box("what did I note about the garden?").apply(call("find_notes", { query: "garden" })).content, "No notes match that.");
  });

  it("a search is never the end of her reply: she says what it found", () => {
    assert.equal(roundSettled([{ content: "Their notes…", status: "found" }], "Let me look."), false);
    assert.match(roundGuidance([{ content: "x", status: "found" }], { spoken: "Let me look.", hiddenWords: false, next: "speak" }), /what their notes say/);
  });

  it("puts their notes in front of her with ids, and says what they asked", () => {
    const lines = turnContext({
      speakerId: "nef",
      memories: [],
      notes: [],
      savedNotes: { listed: [{ id: 7, text: "Shopping:\nmilk" }], all: true, asked: true, total: 9 },
    })!;
    assert.match(lines, /\[note #7\] Shopping:\nmilk/);
    assert.match(lines, /they have 9 in all/);
    assert.match(lines, /call add_note/i);
    assert.equal(noteLine({ id: 1, text: "x".repeat(600) }).length < 520, true);
  });
});

describe("“open my notes” is this app's Notes, “open Notes” is Apple's", () => {
  const apps = ["Notes", "Safari"];
  it("reads which one", () => {
    assert.equal(viewNamed("open my notes"), "notes");
    assert.equal(viewNamed("show me the notes tab"), "notes");
    assert.equal(viewNamed("open my notes app"), null);
    assert.deepEqual(parseMacCommands("open my notes", apps), []);
    assert.deepEqual(parseMacCommands("can you open the notes tab", apps), []);
    assert.deepEqual(parseMacCommands("open Notes", apps), [{ kind: "open_app", name: "Notes" }]);
    assert.deepEqual(parseMacCommands("open the Notes app", apps), [{ kind: "open_app", name: "Notes" }]);
  });
});

describe("a list stays a list", () => {
  it("keeps the old lines when her edit comes back on one line", async () => {
    const { keepNoteShape } = await import("./note-tools.ts");
    const before = "Shopping:\n- oat milk\n- eggs";
    assert.equal(keepNoteShape(before, "Shopping: - oat milk - eggs - bread"), "Shopping:\n- oat milk\n- eggs\n- bread");
    assert.equal(keepNoteShape(before, "Shopping: - oat milk - eggs - bread - jam"), "Shopping:\n- oat milk\n- eggs\n- bread\n- jam");
    assert.equal(keepNoteShape("Todo:\n1. call bank", "Todo: 1. call bank 2. pay rent"), "Todo:\n1. call bank\n2. pay rent");
    assert.equal(keepNoteShape(before, "Shopping: oat milk only"), "Shopping: oat milk only");
    assert.equal(keepNoteShape("one line", "one line and more"), "one line and more");
    assert.equal(noteLine({ id: 2, text: before }), "[note #2] Shopping:\n- oat milk\n- eggs");
  });
});

describe("an edit keeps the note's own spacing", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-notes-shape-"));
  const db = openDb({ ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite") });
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  it("drops indentation she added to lines that had none (live, 5 Dec)", () => {
    const note = db.notes.add({ text: "Shopping:\n- oat milk\n- eggs", now: new Date().toISOString() });
    const tools = createNoteToolbox({ db, ownerText: "add bread to my shopping note", agentId: "nef", threadId: "t", listedIds: new Set([note.id]) });
    assert.equal(tools.apply(call("edit_note", { id: note.id, text: "Shopping:\n - oat milk\n - eggs\n - bread" })).status, "corrected");
    assert.equal(db.notes.get(note.id)!.text, "Shopping:\n- oat milk\n- eggs\n- bread");
  });
});
