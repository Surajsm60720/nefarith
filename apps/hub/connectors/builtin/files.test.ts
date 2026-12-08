import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, it } from "vitest";
import type { AdapterContext, FileFolder, FilesAccess } from "../types.ts";
import { auditSafe, filesConnector, PAGE_BYTES } from "./files.ts";
import { checkNewFolder, FileRefused, folderNames, openPlainFile } from "./files-paths.ts";
import { constants } from "node:fs";

/**
 * Files' path rules on real temp folders: everything a file or a model could try to get the hub to read
 * or write outside what the owner picked. The whole-turn cases (consent, undo, a file's words) are in
 * files-turn.test.ts.
 */

const base = realpathSync.native(mkdtempSync(join(tmpdir(), "nef-files-unit-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const notes = join(base, "Notes");
const drafts = join(base, "Drafts");
const outside = join(base, "Outside");
const repo = join(base, "Repo");
const home = join(base, "home");

let folders: FileFolder[] = [];
const access = (): FilesAccess => ({ folders, backupDir: join(base, "backups"), protect: [repo], home });
const ctx = (): AdapterContext => ({ config: {}, secret: () => undefined, accounts: [], secretFor: () => undefined, signal: new AbortController().signal, files: access() });

const invoke = (action: string, params: Record<string, unknown>) => {
  const parsed = filesConnector.manifest.actions.find((entry) => entry.id === action)!.input.parse(params);
  return filesConnector.invoke(action, parsed, ctx());
};
/** A change as the gateway runs it: the look-up first, then the action with what it returned. */
async function change(action: string, params: Record<string, unknown>) {
  const spec = filesConnector.manifest.actions.find((entry) => entry.id === action)!;
  const prepared = await spec.prepare!(spec.input.parse(params), ctx());
  const result = await filesConnector.invoke(action, spec.input.parse(prepared.params), ctx());
  return { prepared, result: result as Record<string, unknown> };
}
const refused = async (work: Promise<unknown>, pattern: RegExp) => {
  await assert.rejects(work, (error: unknown) => {
    assert.ok(error instanceof FileRefused, String(error));
    assert.match((error as Error).message, pattern);
    return true;
  });
};

beforeEach(() => {
  for (const dir of [notes, drafts, outside, repo, home]) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
  }
  rmSync(join(base, "Notes-old"), { recursive: true, force: true });
  writeFileSync(join(notes, "plan.md"), "# Plan\nShip the files connector.\n");
  writeFileSync(join(outside, "secret.txt"), "the secret outside");
  writeFileSync(join(repo, "secret.md"), "repo secret");
  folders = folderNames([
    { id: "notes1", path: notes, mode: "read", addedAt: "2026-12-08T00:00:00Z" },
    { id: "drafts1", path: drafts, mode: "write", addedAt: "2026-12-08T00:00:01Z" },
  ]);
});

describe("Files: reading", () => {
  it("lists the folders, lists one, and reads a text file", async () => {
    const top = (await invoke("list", {})) as { folders: { folder: string; canWrite: boolean }[] };
    assert.deepEqual(top.folders.map((folder) => [folder.folder, folder.canWrite]), [["Notes", false], ["Drafts", true]]);
    writeFileSync(join(notes, ".env"), "TOKEN=1");
    const listed = (await invoke("list", { folder: "Notes" })) as { entries: { name: string }[]; hidden?: string };
    assert.deepEqual(listed.entries.map((entry) => entry.name), ["plan.md"]);
    assert.match(listed.hidden ?? "", /1 hidden/);
    const read = (await invoke("read", { folder: "Notes", path: "plan.md" })) as { text: string; next?: number };
    assert.equal(read.text, "# Plan\nShip the files connector.\n");
    assert.equal(read.next, undefined);
  });

  it("pages a long file by offset, about 64 KB at a time", async () => {
    writeFileSync(join(notes, "long.txt"), "abcdefghij".repeat(15_000));
    const first = (await invoke("read", { path: "Notes/long.txt" })) as { text: string; next: number };
    assert.equal(first.text.length, PAGE_BYTES);
    const second = (await invoke("read", { path: "Notes/long.txt", offset: first.next })) as { text: string; next: number };
    const third = (await invoke("read", { path: "Notes/long.txt", offset: second.next })) as { text: string; next?: number };
    assert.equal(first.text + second.text + third.text, "abcdefghij".repeat(15_000));
    assert.equal(third.next, undefined);
  });

  it("refuses ../ out of the folder", async () => {
    await refused(invoke("read", { folder: "Notes", path: "../Outside/secret.txt" }), /“\.\.” isn't allowed/);
    await refused(invoke("read", { path: join(outside, "secret.txt") }), /isn't inside a folder she can use/);
  });

  it("refuses a link out of the folder, at the end of the path or in the middle", async () => {
    symlinkSync(join(outside, "secret.txt"), join(notes, "leak.txt"));
    await refused(invoke("read", { folder: "Notes", path: "leak.txt" }), /is a link, and links aren't followed/);
    symlinkSync(outside, join(notes, "out"));
    await refused(invoke("read", { folder: "Notes", path: "out/secret.txt" }), /leads outside “Notes”/);
    // Even a link that stays inside isn't followed at the end.
    symlinkSync(join(notes, "plan.md"), join(notes, "alias.md"));
    await refused(invoke("read", { folder: "Notes", path: "alias.md" }), /is a link/);
  });

  it("refuses a folder that was later replaced by a link", async () => {
    renameSync(notes, join(base, "Notes-old"));
    symlinkSync(outside, notes);
    await refused(invoke("read", { folder: "Notes", path: "secret.txt" }), /isn't the one that was picked/);
    await refused(invoke("list", { folder: "Notes" }), /isn't the one that was picked/);
    rmSync(notes);
    renameSync(join(base, "Notes-old"), notes);
  });

  it("matches names in any case the way APFS does, and still refuses what's never read in any case", async () => {
    const read = (await invoke("read", { folder: "notes", path: "PLAN.MD" })) as { file: string; text: string };
    assert.equal(read.file, "Notes/plan.md");
    writeFileSync(join(notes, ".ENV"), "TOKEN=1");
    await refused(invoke("read", { folder: "Notes", path: ".env" }), /hidden/);
    writeFileSync(join(notes, "ID_RSA"), "-----BEGIN KEY-----");
    await refused(invoke("read", { folder: "Notes", path: "id_rsa" }), /looks like a key/);
    // A folder that holds Nefarith's repo: the repo stays out, whatever case the path is in.
    folders = folderNames([{ id: "wide", path: base, mode: "read", addedAt: "2026-12-08T00:00:00Z" }]);
    await refused(invoke("read", { path: "REPO/SECRET.MD" }), /part of Nefarith itself/);
    await refused(invoke("read", { path: "home/../Repo/secret.md" }), /“\.\.” isn't allowed/);
  });

  it("refuses ~/Library, keys, keychains, logs and dot folders inside a folder", async () => {
    folders = folderNames([{ id: "home", path: home, mode: "read", addedAt: "2026-12-08T00:00:00Z" }]);
    mkdirSync(join(home, "Library", "Keychains"), { recursive: true });
    writeFileSync(join(home, "Library", "notes.txt"), "library");
    await refused(invoke("read", { path: "library/notes.txt" }), /Library folder/);
    mkdirSync(join(home, ".ssh"));
    writeFileSync(join(home, ".ssh", "config"), "Host *");
    await refused(invoke("read", { path: ".ssh/config" }), /hidden/);
    for (const name of ["server.pem", "login.keychain-db", "hub.log", "prod.env"]) {
      writeFileSync(join(home, name), "x");
      await refused(invoke("read", { path: name }), /key, a password store or a log/);
    }
  });

  it("refuses a 2 GB file without reading it", async () => {
    const huge = join(notes, "huge.txt");
    writeFileSync(huge, "start");
    truncateSync(huge, 2 * 1024 ** 3);
    const started = Date.now();
    await refused(invoke("read", { folder: "Notes", path: "huge.txt" }), /2048 MB; only text files up to 16 MB are read/);
    assert.ok(Date.now() - started < 2000);
    rmSync(huge);
  });

  it("refuses a pipe and a device file without blocking", async () => {
    execFileSync("/usr/bin/mkfifo", [join(notes, "pipe.txt")]);
    await refused(invoke("read", { folder: "Notes", path: "pipe.txt" }), /isn't a plain file/);
    symlinkSync("/dev/zero", join(notes, "zero.txt"));
    await refused(invoke("read", { folder: "Notes", path: "zero.txt" }), /is a link/);
    // The open itself is checked too: a device that got past the path checks is refused once open.
    await refused(openPlainFile("/dev/null", constants.O_RDONLY), /isn't a plain file/);
  });

  it("refuses binary files and text that isn't UTF-8", async () => {
    writeFileSync(join(notes, "photo.png"), "not really");
    await refused(invoke("read", { folder: "Notes", path: "photo.png" }), /isn't a text file/);
    writeFileSync(join(notes, "blob"), Buffer.from([0x61, 0x00, 0x62]));
    await refused(invoke("read", { folder: "Notes", path: "blob" }), /isn't a text file/);
  });

  it("searches names only, skipping links and hidden folders", async () => {
    mkdirSync(join(notes, "deep", "deeper"), { recursive: true });
    writeFileSync(join(notes, "deep", "deeper", "plan-b.md"), "b");
    mkdirSync(join(notes, ".git"));
    writeFileSync(join(notes, ".git", "plan-c.md"), "c");
    symlinkSync(outside, join(notes, "elsewhere"));
    writeFileSync(join(outside, "plan-d.md"), "d");
    const found = (await invoke("search", { name: "PLAN" })) as { found: { path: string }[] };
    assert.deepEqual(found.found.map((entry) => entry.path).sort(), ["Notes/deep/deeper/plan-b.md", "Notes/plan.md"]);
  });
});

describe("Files: writing", () => {
  it("adds a new file only in a folder for writing, never over one, never runnable", async () => {
    await refused(change("add", { folder: "Notes", path: "x.md", text: "hi" }), /for reading only/);
    const { prepared, result } = await change("add", { folder: "Drafts", path: "ideas.md", text: "one\ntwo" });
    assert.equal(prepared.summary, "Add a new file “ideas.md” to Drafts (2 lines, 7 characters), starting “one / two”.");
    assert.equal(readFileSync(join(drafts, "ideas.md"), "utf8"), "one\ntwo");
    assert.equal(result.saved, "Drafts/ideas.md");
    // A taken name gets a number; the old file is untouched.
    const again = await change("add", { folder: "Drafts", path: "ideas.md", text: "three" });
    assert.equal(again.result.saved, "Drafts/ideas 2.md");
    assert.match(String(again.result.note), /already there/);
    assert.equal(readFileSync(join(drafts, "ideas.md"), "utf8"), "one\ntwo");
    const mode = (await import("node:fs")).statSync(join(drafts, "ideas 2.md")).mode;
    assert.equal(mode & 0o111, 0);
  });

  it("refuses programs, hidden files, .git, LaunchAgents and apps", async () => {
    await refused(change("add", { folder: "Drafts", path: "run.sh", text: "rm -rf ~" }), /plain text only/);
    await refused(change("add", { folder: "Drafts", path: "run.command", text: "x" }), /plain text only/);
    await refused(change("add", { folder: "Drafts", path: ".zshrc.md", text: "x" }), /hidden/);
    mkdirSync(join(drafts, ".git"));
    await refused(change("add", { folder: "Drafts", path: ".git/hooks.md", text: "x" }), /hidden/);
    mkdirSync(join(drafts, "LaunchAgents"));
    await refused(change("add", { folder: "Drafts", path: "LaunchAgents/evil.md", text: "x" }), /starts programs/);
    mkdirSync(join(drafts, "Thing.app"));
    await refused(change("add", { folder: "Drafts", path: "Thing.app/info.md", text: "x" }), /is an app/);
    await refused(change("add", { folder: "Drafts", path: "missing/new.md", text: "x" }), /only in folders that are already there/);
    symlinkSync(outside, join(drafts, "out"));
    await refused(change("add", { folder: "Drafts", path: "out/new.md", text: "x" }), /is a link/);
    assert.deepEqual(readdirSync(outside), ["secret.txt"]);
  });

  it("edits by appending or replacing one exact piece, keeps a copy, and refuses a file marked as a program", async () => {
    writeFileSync(join(drafts, "list.md"), "milk\neggs\n");
    const appended = await change("edit", { folder: "Drafts", path: "list.md", append: "bread" });
    assert.equal(appended.prepared.summary, "Change “list.md” in Drafts: add 1 line (5 characters) at the end, starting “bread”.");
    assert.equal(readFileSync(join(drafts, "list.md"), "utf8"), "milk\neggs\nbread");
    assert.ok(existsSync(join(base, "backups", `${appended.result.backup}.bak`)));
    const replaced = await change("edit", { folder: "Drafts", path: "list.md", find: "eggs", replace: "oat milk" });
    assert.equal(replaced.prepared.summary, "Change “list.md” in Drafts: “eggs” becomes “oat milk”.");
    assert.equal(readFileSync(join(drafts, "list.md"), "utf8"), "milk\noat milk\nbread");
    await refused(change("edit", { folder: "Drafts", path: "list.md", find: "milk", replace: "x" }), /more than once/);
    writeFileSync(join(drafts, "tool.md"), "x");
    chmodSync(join(drafts, "tool.md"), 0o755);
    await refused(change("edit", { folder: "Drafts", path: "tool.md", append: "y" }), /marked as a program/);
  });

  it("won't edit a file that changed after the read-back", async () => {
    writeFileSync(join(drafts, "list.md"), "milk\n");
    const spec = filesConnector.manifest.actions.find((entry) => entry.id === "edit")!;
    const prepared = await spec.prepare!(spec.input.parse({ folder: "Drafts", path: "list.md", append: "bread" }), ctx());
    writeFileSync(join(drafts, "list.md"), "milk\nsomething new\n");
    await refused(filesConnector.invoke("edit", spec.input.parse(prepared.params), ctx()), /changed since it was read back/);
    assert.equal(readFileSync(join(drafts, "list.md"), "utf8"), "milk\nsomething new\n");
  });

  it("undoes an add only while it's unchanged, and an edit from its copy", async () => {
    const added = await change("add", { folder: "Drafts", path: "temp.md", text: "temp" });
    const addUndo = filesConnector.manifest.actions.find((entry) => entry.id === "add")!.undo!({ params: {}, result: added.result });
    assert.ok(addUndo && "action" in addUndo);
    writeFileSync(join(drafts, "temp.md"), "changed by hand");
    await refused(invoke(addUndo.action, addUndo.params as Record<string, unknown>), /changed after it was added/);
    writeFileSync(join(drafts, "temp.md"), "temp");
    await invoke(addUndo.action, addUndo.params as Record<string, unknown>);
    assert.equal(existsSync(join(drafts, "temp.md")), false);

    writeFileSync(join(drafts, "list.md"), "milk\n");
    const edited = await change("edit", { folder: "Drafts", path: "list.md", append: "bread" });
    const editUndo = filesConnector.manifest.actions.find((entry) => entry.id === "edit")!.undo!({ params: {}, result: edited.result });
    assert.ok(editUndo && "action" in editUndo);
    await invoke(editUndo.action, editUndo.params as Record<string, unknown>);
    assert.equal(readFileSync(join(drafts, "list.md"), "utf8"), "milk\n");
  });

  it("keeps the words it writes out of the audit's read-back", () => {
    assert.equal(auditSafe("Change “list.md” in Drafts: “eggs” becomes “oat milk”."), "Change “list.md” in Drafts: “…” becomes “…”.");
  });
});

describe("Files: which folders can be picked", () => {
  const limits = { protect: [repo], home };
  it("takes a real folder by its real path", () => {
    symlinkSync(notes, join(base, "notes-link"));
    assert.deepEqual(checkNewFolder(join(base, "notes-link"), limits), { ok: true, path: notes });
    rmSync(join(base, "notes-link"));
  });
  it("refuses the whole disk, the home folder, system folders, ~/Library, dot folders and Nefarith's own", () => {
    mkdirSync(join(home, "Library"), { recursive: true });
    mkdirSync(join(home, ".config"), { recursive: true });
    for (const [path, why] of [
      ["/", /too wide/],
      [home, /too wide/],
      [base, /too wide/],
      ["/usr/bin", /system folder/],
      [join(home, "Library"), /Library folder/],
      [join(home, ".config"), /hidden/],
      [repo, /part of Nefarith/],
      [join(base, "nope"), /isn't there/],
      ["relative/path", /isn't a folder path/],
    ] as const) {
      const checked = checkNewFolder(path, limits);
      assert.equal(checked.ok, false, path);
      assert.match((checked as { error: string }).error, why, path);
    }
  });
});
