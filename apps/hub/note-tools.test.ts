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
import { cleanNoteText } from "./note-store.ts";
import {
  appendToNote,
  asksNote,
  asksNoteEdit,
  createNoteToolbox,
  droppedShare,
  keepNoteShape,
  mentionsNotes,
  NOTE_TOOLS,
  noteAskStrength,
  noteClaim,
  noteLine,
  notesForTurn,
  replaceInNote,
} from "./note-tools.ts";
import { REMINDER_TOOLS } from "./reminders.ts";
import { CONNECTOR_TOOLS } from "./connectors/tools.ts";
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
      // Review, 5 Dec: these were missed.
      "could you note the gate code 4417",
      "take note: gate code 4417",
      "add to notes: gate code 4417",
      "stick this in notes",
      "jot this",
      "メモ帳に書いて",
    ]) {
      assert.equal(asksNote(text), true, text);
    }
  });

  it("doesn't hear one in everyday talk, a no, a question or their own writing", () => {
    for (const text of [
      "Noted.",
      "I took notes in class today",
      "that note was wrong",
      "remember I'm allergic to peanuts",
      "remind me to call mum at 6",
      "the high notes in that song are wild",
      "open my notes",
      // Review, 5 Dec: these all wrote notes.
      "please don't make a note of that",
      "don't write that down",
      "don't jot that down",
      "no need to note that",
      "you don't have to write it down",
      "did you put that in your notes?",
      "how do I write this down in Japanese",
      "I'll write it down myself",
      "write down your thoughts",
      "I note that you're late",
      "note how quiet it is",
      "note that I'm tired",
      "メモしなくていいよ",
    ]) {
      assert.equal(asksNote(text), false, text);
    }
  });

  it("knows a plain ask from a loose one", () => {
    assert.equal(noteAskStrength("make a note: gate code 4417"), "clear");
    assert.equal(noteAskStrength("note that the wifi password is on the router"), "loose");
    assert.equal(noteAskStrength("write that down please"), "clear");
    assert.equal(noteAskStrength("how was your day"), null);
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

  it("reads a plain claim of a saved note, a softer one, and never a bare acknowledgement", () => {
    for (const text of ["I've made a note of that.", "Done, it's in your notes.", "Added it to your shopping note.", "Saved that as a note.", "メモしたよ"]) {
      assert.equal(noteClaim(text), "strong", text);
    }
    assert.equal(noteClaim("Jotted it down for you."), "soft");
    for (const text of [
      "Noted!",
      "Noted. And honestly, rest.",
      "I've noted that you're tired.",
      "Want me to make a note of that?",
      "I didn't add it to your notes.",
      "If you like, I can put it in your notes.",
      "That note sounds useful.",
    ]) {
      assert.equal(noteClaim(text), null, text);
    }
  });
});

describe("changing a note's text", () => {
  it("appends as a new line, keeping a list's bullets and numbers", () => {
    assert.equal(appendToNote("Shopping:\n- oat milk\n- eggs", "bread"), "Shopping:\n- oat milk\n- eggs\n- bread");
    assert.equal(appendToNote("Todo:\n1. call bank", "pay rent\nbook flights"), "Todo:\n1. call bank\n2. pay rent\n3. book flights");
    assert.equal(appendToNote("Boiler code 4417", "Gate 1290"), "Boiler code 4417\nGate 1290");
    assert.equal(appendToNote("List:\n  - a", "b"), "List:\n  - a\n  - b");
  });

  it("replaces just the words named, and tidies a removed item", () => {
    assert.equal(replaceInNote("Dentist at 6pm Friday", "6pm", "7pm"), "Dentist at 7pm Friday");
    assert.equal(replaceInNote("Shopping:\n- oat milk\n- eggs\n- bread", "eggs", ""), "Shopping:\n- oat milk\n- bread");
    assert.equal(replaceInNote("Shopping: oat milk, eggs, bread", "eggs", ""), "Shopping: oat milk, bread");
    assert.equal(replaceInNote("Shopping: oat milk", "tea", "coffee"), null);
  });

  it("restores a list's lines only for a plain addition (review, 5 Dec)", () => {
    const list = "Shopping:\n- oat milk\n- eggs";
    assert.equal(keepNoteShape(list, "Shopping: - oat milk - eggs - bread"), "Shopping:\n- oat milk\n- eggs\n- bread");
    assert.equal(keepNoteShape(list, "Shopping: - oat milk - eggs - bread - jam"), "Shopping:\n- oat milk\n- eggs\n- bread\n- jam");
    assert.equal(keepNoteShape("Todo:\n1. call bank", "Todo: 1. call bank 2. flights and hotel"), "Todo:\n1. call bank\n2. flights and hotel");
    assert.equal(keepNoteShape("Call\nmum", "Call mummy"), "Call mummy");
    assert.equal(keepNoteShape(list, "Shopping: - oat milk - eggs, bread and butter"), "Shopping: - oat milk - eggs, bread and butter");
    assert.equal(keepNoteShape(list, "Shopping: - oat milk - eggs (all from Tesco)"), "Shopping: - oat milk - eggs (all from Tesco)");
    assert.equal(keepNoteShape(list, "Shopping: - oat milk - eggs - bread", "put it on one line"), "Shopping: - oat milk - eggs - bread");
    assert.equal(keepNoteShape("Ideas\nfilm camera", "Ideas film camera scarf"), "Ideas\nfilm camera\nscarf");
  });

  it("measures how much of a note a change drops", () => {
    assert.equal(droppedShare("Shopping oat milk eggs bread", "Shopping oat milk eggs bread jam"), 0);
    assert.ok(droppedShare("Shopping oat milk eggs bread butter", "Shopping") > 0.5);
  });

  it("keeps each line's own indentation, and only tidies spaces inside a line", () => {
    assert.equal(cleanNoteText("List:\n  - a   b\n    - c  "), "List:\n  - a b\n    - c");
    assert.equal(cleanNoteText("  Boiler   code  "), "Boiler code");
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
  const box = (ownerText: string, listed: number[] = [], previousOwner?: string, whole: number[] = listed) =>
    createNoteToolbox({ db, ownerText, previousOwner, agentId: "yuri", threadId: "t1", listedIds: new Set(listed), wholeIds: new Set(whole) });
  const at = () => new Date().toISOString();

  it("are closed, small, and sent between reminders and app screens", () => {
    assert.deepEqual(NOTE_TOOLS.map((tool) => tool.name), ["add_note", "edit_note", "find_notes"]);
    for (const tool of NOTE_TOOLS) {
      assert.equal("strict" in tool, false);
      assert.equal(tool.input_schema.additionalProperties, false);
    }
    assert.deepEqual(
      HUB_TOOLS.map((tool) => tool.name),
      [...MEMORY_TOOLS, ...REMINDER_TOOLS, ...NOTE_TOOLS, ...APP_TOOLS, ...CONNECTOR_TOOLS].map((tool) => tool.name),
    );
  });

  it("writes a note only when they asked, word for word, once", () => {
    assert.equal(box("the boiler code is 4417").apply(call("add_note", { text: "Boiler code 4417" })).status, "refused");
    assert.equal(box("please don't make a note of that").apply(call("add_note", { text: "Boiler code 4417" })).status, "refused");
    assert.equal(db.notes.count(), 0);
    const tools = box("make a note: boiler code is 4417");
    assert.equal(tools.apply(call("add_note", { text: "  Boiler code:   4417 " })).status, "saved");
    assert.equal(db.notes.list()[0]!.text, "Boiler code: 4417");
    assert.equal(db.notes.list()[0]!.agent_id, "yuri");
    // A second companion answering the same turn, or a repeated call: still one note.
    assert.equal(box("make a note: boiler code is 4417").apply(call("add_note", { text: "Boiler code: 4417." })).status, "duplicate");
    assert.equal(db.notes.count(), 1);
    assert.equal(tools.landed(), 1);
    assert.equal(tools.apply(call("add_note", { text: "" })).status, "refused");
  });

  it("changes only a note in front of her, and only when they asked to change one", () => {
    const note = db.notes.add({ text: "Shopping:\n- milk", now: at() });
    const edit = { id: note.id, mode: "append", text: "eggs" };
    assert.equal(box("add eggs to my shopping note").apply(call("edit_note", edit)).status, "refused", "not listed");
    assert.equal(box("nice weather", [note.id]).apply(call("edit_note", edit)).status, "refused", "no ask");
    // A new-note ask alone is no permission to change another note (review, 5 Dec).
    assert.equal(box("make a note: buy stamps", [note.id]).apply(call("edit_note", edit)).status, "refused");
    const tools = box("add eggs to my shopping note", [note.id]);
    const changed = tools.apply(call("edit_note", { ...edit, id: `#${note.id}` }));
    assert.equal(changed.status, "corrected");
    assert.match(changed.content, /It now reads:\n\[note #\d+\] Shopping:\n- milk\n- eggs/);
    assert.equal(db.notes.get(note.id)!.text, "Shopping:\n- milk\n- eggs");
    assert.deepEqual(tools.effects.edited.map((e) => e.before), ["Shopping:\n- milk"]);
  });

  it("replaces only words that are really there", () => {
    const note = db.notes.add({ text: "Dentist at 6pm Friday", now: at() });
    const tools = box("change my dentist note to 7pm", [note.id]);
    assert.equal(tools.apply(call("edit_note", { id: note.id, mode: "replace", find: "5pm", text: "7pm" })).status, "refused");
    assert.equal(tools.apply(call("edit_note", { id: note.id, mode: "replace", find: "6pm", text: "7pm" })).status, "corrected");
    assert.equal(db.notes.get(note.id)!.text, "Dentist at 7pm Friday");
    assert.equal(box("change my dentist note", [note.id]).apply(call("edit_note", { id: note.id, mode: "replace", find: "Dentist at 7pm Friday", text: "" })).status, "refused");
  });

  it("never loses the end of a long note it only saw the start of (review, 5 Dec)", () => {
    const long = `Trip plan:\n${Array.from({ length: 60 }, (_, i) => `- stop ${i + 1}: somewhere nice`).join("\n")}`;
    const note = db.notes.add({ text: long, now: at() });
    // Listed cut short: a rewrite is refused; append still works on the whole stored note.
    const tools = box("add the museum to my trip note", [note.id], undefined, []);
    assert.match(tools.apply(call("edit_note", { id: note.id, mode: "rewrite", text: `${long.slice(0, 160)}\n- museum` })).content, /haven't seen all of that note/);
    assert.equal(db.notes.get(note.id)!.text, long);
    assert.equal(tools.apply(call("edit_note", { id: note.id, mode: "append", text: "museum" })).status, "corrected");
    assert.equal(db.notes.get(note.id)!.text, `${long}\n- museum`);
  });

  it("refuses a rewrite that drops most of a note unless they asked for things to go", () => {
    const note = db.notes.add({ text: "Packing: passport, charger, socks, adapter, book", now: at() });
    assert.match(
      box("update my packing note", [note.id]).apply(call("edit_note", { id: note.id, mode: "rewrite", text: "Packing: passport" })).content,
      /drop most of the note/,
    );
    assert.equal(
      box("rewrite my packing note to just say passport", [note.id]).apply(call("edit_note", { id: note.id, mode: "rewrite", text: "Packing: passport" })).status,
      "corrected",
    );
  });

  it("finds notes, and what it found can then be changed; the edit target comes whole", () => {
    const long = `Packing list: passport, charger${", more".repeat(120)}`;
    const note = db.notes.add({ text: long, now: at() });
    db.notes.add({ text: "Boiler code 4417", now: at() });
    const tools = box("add socks to my packing note");
    const found = tools.apply(call("find_notes", { query: "packing" }));
    assert.equal(found.status, "found");
    assert.ok(found.content.includes(long), "whole, since they asked to change it");
    assert.doesNotMatch(found.content, /Boiler/);
    assert.equal(tools.apply(call("edit_note", { id: note.id, mode: "rewrite", text: `${long}, socks` })).status, "corrected");
    const look = box("what's in my packing note?").apply(call("find_notes", { query: "packing" }));
    assert.match(look.content, /\(cut short\)/);
    assert.equal(box("what did I note about the garden?").apply(call("find_notes", { query: "garden" })).content, "No notes match that.");
  });

  it("puts a short, plainly matching note in front of her on other turns, and nothing loose", () => {
    db.notes.add({ text: "Plumber comes Tuesday after 2", now: at() });
    db.notes.add({ text: `Long one about the plumber and Tuesday ${"x".repeat(300)}`, now: at() });
    const hit = notesForTurn(db, { content: "is the plumber coming tuesday?", recallText: "is the plumber coming tuesday?", threadId: "t" });
    assert.deepEqual(hit.lines.map(({ note }) => note.text), ["Plumber comes Tuesday after 2"]);
    assert.deepEqual(notesForTurn(db, { content: "the plumber was nice", recallText: "the plumber was nice", threadId: "t" }).lines, []);
  });

  it("on a note turn: newest at preview length, and the note to change whole", () => {
    const target = db.notes.add({ text: `Shopping:\n${"- thing\n".repeat(40)}- eggs`, now: at() });
    for (let i = 0; i < 10; i += 1) db.notes.add({ text: `Note ${i} ${"y".repeat(300)}`, now: at() });
    const view = notesForTurn(db, { content: "add bread to my shopping note", recallText: "add bread to my shopping note", threadId: "t" });
    const first = view.lines[0]!;
    assert.equal(first.note.id, target.id);
    assert.ok(noteLine(first.note, first.max).endsWith("- eggs"));
    assert.ok(view.lines.slice(1).every(({ max }) => max === 160));
    assert.equal(view.total, 11);
  });

  it("a search is never the end of her reply: she says what it found", () => {
    assert.equal(roundSettled([{ content: "Their notes…", status: "found" }], "Let me look."), false);
    assert.match(roundGuidance([{ content: "x", status: "found" }], { spoken: "Let me look.", hiddenWords: false, next: "speak" }), /what their notes say/);
  });

  it("puts their notes in front of her with ids, and documents as [doc …]", () => {
    const lines = turnContext({
      speakerId: "nef",
      memories: [],
      notes: [{ path: "notes/trip.md", body: "Kyoto in spring" }],
      savedNotes: { listed: [{ note: { id: 7, text: "Shopping:\nmilk" } }], all: true, asked: true, total: 9 },
    })!;
    assert.match(lines, /\[note #7\] Shopping:\nmilk/);
    assert.match(lines, /\[doc notes\/trip\.md\] Kyoto in spring/);
    assert.doesNotMatch(lines, /\[note notes/);
    assert.match(lines, /they have 9 in all/);
    assert.match(lines, /call add_note/i);
    assert.match(noteLine({ id: 1, text: "x".repeat(600) }), /\(cut short\)$/);
  });

  it("drops indentation she added to lines that had none, unless they asked about indenting", () => {
    const note = db.notes.add({ text: "Shopping:\n- oat milk\n- eggs", now: at() });
    const tools = box("rewrite my shopping note with bread", [note.id]);
    assert.equal(tools.apply(call("edit_note", { id: note.id, mode: "rewrite", text: "Shopping:\n - oat milk\n - eggs\n - bread" })).status, "corrected");
    assert.equal(db.notes.get(note.id)!.text, "Shopping:\n- oat milk\n- eggs\n- bread");
    const indent = box("indent the items in my shopping note", [note.id]);
    assert.equal(indent.apply(call("edit_note", { id: note.id, mode: "rewrite", text: "Shopping:\n  - oat milk\n  - eggs\n  - bread" })).status, "corrected");
    assert.equal(db.notes.get(note.id)!.text, "Shopping:\n  - oat milk\n  - eggs\n  - bread");
  });
});

describe("“open my notes” is this app's Notes, “open Notes” is Apple's", () => {
  const apps = ["Notes", "Safari", "Reminders"];
  it("reads which one", () => {
    assert.equal(viewNamed("open my notes"), "notes");
    assert.equal(viewNamed("show me the notes tab"), "notes");
    assert.equal(viewNamed("open my notes about reminders"), "notes");
    assert.equal(viewNamed("open my notes app"), null);
    assert.deepEqual(parseMacCommands("open my notes", apps), []);
    assert.deepEqual(parseMacCommands("can you open the notes tab", apps), []);
    assert.deepEqual(parseMacCommands("open Notes", apps), [{ kind: "open_app", name: "Notes" }]);
    assert.deepEqual(parseMacCommands("open the Notes app", apps), [{ kind: "open_app", name: "Notes" }]);
    assert.deepEqual(parseMacCommands("open apple notes", apps), [{ kind: "open_app", name: "Notes" }]);
  });
});
