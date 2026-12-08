import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, it } from "vitest";
import type { AdapterContext, FileFolder, FilesAccess } from "../types.ts";
import { requestedKinds, mentionsFiles } from "../consent.ts";
import { saidBy, whereItGoes } from "../gateway.ts";
import { auditSafe, filesConnector, ownerGivesText, PAGE_BYTES, pruneBackups, raceHooks } from "./files.ts";
import { checkNewFolder, FileRefused, folderNames, openPlainFile, secretInText } from "./files-paths.ts";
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
  writeFileSync(join(outside, "private.txt"), "the private file outside");
  writeFileSync(join(repo, "private.md"), "repo words");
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
    await refused(invoke("read", { folder: "Notes", path: "../Outside/private.txt" }), /“\.\.” isn't allowed/);
    await refused(invoke("read", { path: join(outside, "private.txt") }), /isn't inside a folder she can use/);
  });

  it("refuses a link out of the folder, at the end of the path or in the middle", async () => {
    symlinkSync(join(outside, "private.txt"), join(notes, "leak.txt"));
    await refused(invoke("read", { folder: "Notes", path: "leak.txt" }), /is a link, and links aren't followed/);
    symlinkSync(outside, join(notes, "out"));
    await refused(invoke("read", { folder: "Notes", path: "out/private.txt" }), /leads outside “Notes”/);
    // Even a link that stays inside isn't followed at the end.
    symlinkSync(join(notes, "plan.md"), join(notes, "alias.md"));
    await refused(invoke("read", { folder: "Notes", path: "alias.md" }), /is a link/);
  });

  it("refuses a folder that was later replaced by a link", async () => {
    renameSync(notes, join(base, "Notes-old"));
    symlinkSync(outside, notes);
    await refused(invoke("read", { folder: "Notes", path: "private.txt" }), /isn't the one that was picked/);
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
    await refused(invoke("read", { path: "REPO/PRIVATE.MD" }), /part of Nefarith itself/);
    await refused(invoke("read", { path: "home/../Repo/private.md" }), /“\.\.” isn't allowed/);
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
    assert.equal(prepared.summary, "Add a new file “ideas.md” to Drafts, saying “one / two”.");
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
    assert.deepEqual(readdirSync(outside), ["private.txt"]);
  });

  it("edits by appending or replacing one exact piece, keeps a copy, and refuses a file marked as a program", async () => {
    writeFileSync(join(drafts, "list.md"), "milk\neggs\n");
    const appended = await change("edit", { folder: "Drafts", path: "list.md", append: "bread" });
    assert.equal(appended.prepared.summary, "Change “list.md” in Drafts: add at the end “bread”.");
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

describe("Files: the review's cases (8 Dec)", () => {
  it("refuses names that say they hold a secret, Terraform state, rotated logs and any id_ key", async () => {
    for (const name of ["aws-credentials.json", "tokens.txt", "my_password.md", "kubeconfig.yaml", "known_hosts", "authorized_keys", "htpasswd", "service-account.json", "prod.tfstate", "vars.tfvars", "app.log.1", "id_ed25519.bak", "ID_RSA.old"]) {
      writeFileSync(join(notes, name), "x");
      await refused(invoke("read", { folder: "Notes", path: name }), /looks like a key, a password store or a log/);
    }
    const listed = (await invoke("list", { folder: "Notes" })) as { entries: { name: string }[] };
    assert.deepEqual(listed.entries.map((entry) => entry.name), ["plan.md"]);
  });

  it("refuses a file whose text holds a private key, a token or a password, to read or to change", async () => {
    const cases = {
      "key.md": "notes\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk\n-----END OPENSSH PRIVATE KEY-----\n",
      "gh.md": "use ghp_abcdefghijklmnop1234567890 for the bot",
      "cfg.md": "db_password = hunter2hunter2",
      "aws.md": "AKIAABCDEFGHIJKLMNOP is the key id",
    };
    for (const [name, text] of Object.entries(cases)) {
      writeFileSync(join(notes, name), text);
      await refused(invoke("read", { folder: "Notes", path: name }), /looks like a key, a token or a password/);
    }
    writeFileSync(join(drafts, "cfg.md"), "api_key: sk-abcdefghijklmnop\n");
    await refused(change("edit", { folder: "Drafts", path: "cfg.md", append: "more" }), /looks like a key, a token or a password/);
    // Ordinary text with long words and hashes is still read.
    assert.equal(secretInText("commit 3f9a1c2b4d5e6f708192a3b4c5d6e7f8091a2b3c and a password manager"), false);
  });

  it("refuses anything in a Library folder of any user, but reads iCloud Drive, and ~/Documents kept in iCloud can be picked", async () => {
    const users = join(base, "Users");
    mkdirSync(join(users, "bob", "Library", "Preferences"), { recursive: true });
    writeFileSync(join(users, "bob", "Library", "Preferences", "prefs.txt"), "prefs");
    const cloud = join(users, "bob", "Library", "Mobile Documents", "com~apple~CloudDocs");
    mkdirSync(join(cloud, "Documents"), { recursive: true });
    writeFileSync(join(cloud, "Documents", "trip.md"), "pack socks");
    folders = folderNames([{ id: "users", path: users, mode: "read", addedAt: "2026-12-08T00:00:00Z" }]);
    await refused(invoke("read", { path: "bob/Library/Preferences/prefs.txt" }), /in a Library folder/);
    const read = (await invoke("read", { path: "bob/Library/Mobile Documents/com~apple~CloudDocs/Documents/trip.md" })) as { text: string };
    assert.equal(read.text, "pack socks");

    // The owner's own home: iCloud Desktop & Documents makes ~/Documents a link into Mobile Documents.
    const icloudDocs = join(home, "Library", "Mobile Documents", "com~apple~CloudDocs", "Documents");
    mkdirSync(icloudDocs, { recursive: true });
    mkdirSync(join(home, "Library", "Preferences"), { recursive: true });
    symlinkSync(icloudDocs, join(home, "Documents"));
    const limits = { protect: [repo], home };
    assert.deepEqual(checkNewFolder(join(home, "Documents"), limits), { ok: true, path: icloudDocs });
    assert.equal(checkNewFolder(join(home, "Library", "Mobile Documents"), limits).ok, true);
    const prefs = checkNewFolder(join(home, "Library", "Preferences"), limits);
    assert.equal(prefs.ok, false);
    assert.match((prefs as { error: string }).error, /Library folder/);
    writeFileSync(join(icloudDocs, "todo.md"), "call mum");
    folders = folderNames([{ id: "docs", path: icloudDocs, mode: "write", addedAt: "2026-12-08T00:00:00Z" }]);
    assert.equal(((await invoke("read", { path: "todo.md" })) as { text: string }).text, "call mum");
    await change("edit", { path: "todo.md", append: "buy milk" });
    assert.equal(readFileSync(join(icloudDocs, "todo.md"), "utf8"), "call mum\nbuy milk");
    // Listing shows the folder from home, with ~.
    const top = (await invoke("list", {})) as { folders: { path: string }[] };
    assert.equal(top.folders[0]!.path, "~/Library/Mobile Documents/com~apple~CloudDocs/Documents");
  });

  it("writes nothing inside bundles, refuses tool manifests, and edits only plain text kinds", async () => {
    for (const bundle of ["Flow.workflow", "Thing.bundle", "Kit.framework", "Ext.appex", "Helper.xpc", "Mod.plugin"]) {
      mkdirSync(join(drafts, bundle, "Contents"), { recursive: true });
      writeFileSync(join(drafts, bundle, "Contents", "info.md"), "x");
      await refused(change("add", { folder: "Drafts", path: `${bundle}/Contents/new.md`, text: "x" }), /app or a plug-in/);
      await refused(change("edit", { folder: "Drafts", path: `${bundle}/Contents/info.md`, append: "y" }), /app or a plug-in/);
    }
    for (const name of ["package.json", "composer.json", "deno.json", "docker-compose.yml", "compose.yaml", "requirements.txt"]) {
      await refused(change("add", { folder: "Drafts", path: name, text: "{}" }), /tells a tool what to run/);
    }
    writeFileSync(join(drafts, "package.json"), "{}");
    await refused(change("edit", { folder: "Drafts", path: "package.json", find: "{}", replace: "{\"scripts\":{}}" }), /tells a tool what to run/);
    writeFileSync(join(drafts, "tool.py"), "print(1)\n");
    await refused(change("edit", { folder: "Drafts", path: "tool.py", append: "import os" }), /isn't one of the plain text kinds/);
    writeFileSync(join(drafts, "Makefile.md"), "fine\n");
    await change("edit", { folder: "Drafts", path: "Makefile.md", append: "still fine" });
  });

  it("refuses a hard-linked file, to read or to change", async () => {
    linkSync(join(notes, "plan.md"), join(notes, "plan-copy.md"));
    await refused(invoke("read", { folder: "Notes", path: "plan.md" }), /hard link/);
    writeFileSync(join(outside, "target.md"), "outside");
    linkSync(join(outside, "target.md"), join(drafts, "inside.md"));
    await refused(change("edit", { folder: "Drafts", path: "inside.md", append: "x" }), /hard link/);
    assert.equal(readFileSync(join(outside, "target.md"), "utf8"), "outside");
  });

  it("edits through a new file renamed into place, keeping its permissions, and undo does the same", async () => {
    writeFileSync(join(drafts, "list.md"), "milk\n");
    chmodSync(join(drafts, "list.md"), 0o600);
    const before = statSync(join(drafts, "list.md"));
    const edited = await change("edit", { folder: "Drafts", path: "list.md", append: "eggs" });
    const after = statSync(join(drafts, "list.md"));
    assert.notEqual(after.ino, before.ino);
    assert.equal(after.mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(drafts).filter((name) => name.startsWith(".")), []);
    const editUndo = filesConnector.manifest.actions.find((entry) => entry.id === "edit")!.undo!({ params: {}, result: edited.result });
    assert.ok(editUndo && "action" in editUndo);
    await invoke(editUndo.action, editUndo.params as Record<string, unknown>);
    assert.equal(readFileSync(join(drafts, "list.md"), "utf8"), "milk\n");
    assert.equal(statSync(join(drafts, "list.md")).mode & 0o777, 0o600);
  });

  it("reads back short text whole, and only the ends of a long one, which has to be in their words", async () => {
    writeFileSync(join(drafts, "log.md"), "start\n");
    const short = "a".repeat(290);
    const shortEdit = filesConnector.manifest.actions.find((entry) => entry.id === "edit")!;
    const prepared = await shortEdit.prepare!(shortEdit.input.parse({ folder: "Drafts", path: "log.md", append: short }), ctx());
    assert.ok(prepared.summary.includes(`“${short}”`));
    // Short but many lines: still read back whole.
    const lines = Array.from({ length: 100 }, (_, at) => String(at % 10)).join("\n");
    const many = await shortEdit.prepare!(shortEdit.input.parse({ folder: "Drafts", path: "log.md", append: lines }), ctx());
    assert.ok(many.summary.endsWith(`“${lines.split("\n").join(" / ")}”.`));
    const long = ["First line here.", ...Array.from({ length: 30 }, (_, at) => `middle ${at} with some words`), "Last line here."].join("\n");
    const longPrepared = await shortEdit.prepare!(shortEdit.input.parse({ folder: "Drafts", path: "log.md", append: long }), ctx());
    assert.equal(longPrepared.summary, `Change “log.md” in Drafts: add at the end 32 lines (${long.length} characters), starting “First line here.” and ending “Last line here.”.`);
    const check = shortEdit.ownerCheck!;
    assert.equal(check({ path: "log.md", append: short }, ["add some a's"]), null);
    assert.match(check({ path: "log.md", append: long }, ["add the summary to log.md"]) ?? "", /more than can be read back whole/);
    assert.equal(check({ path: "log.md", append: long }, ["put the whole thing in log.md"]), null);
    assert.equal(check({ path: "log.md", append: long }, [`append this to log.md: ${long}`]), null);
    assert.equal(ownerGivesText(long, ["add all of it to log.md"]), true);
  });

  it("removes nothing it didn't make when the new file is swapped in the moment after it's made", async () => {
    raceHooks.afterCreate = (path) => {
      renameSync(path, join(outside, "moved.md"));
      writeFileSync(path, "someone else's");
    };
    try {
      await refused(change("add", { folder: "Drafts", path: "race.md", text: "mine" }), /folder changed while the file was being made/);
    } finally {
      raceHooks.afterCreate = undefined;
    }
    assert.equal(readFileSync(join(drafts, "race.md"), "utf8"), "someone else's");
  });

  it("undo of an add leaves alone a file swapped in right before it's removed", async () => {
    const added = await change("add", { folder: "Drafts", path: "temp.md", text: "temp" });
    const addUndo = filesConnector.manifest.actions.find((entry) => entry.id === "add")!.undo!({ params: {}, result: added.result });
    assert.ok(addUndo && "action" in addUndo);
    raceHooks.beforeRemove = (path) => {
      rmSync(path);
      writeFileSync(path, "temp");
    };
    try {
      await refused(invoke(addUndo.action, addUndo.params as Record<string, unknown>), /changed while it was being removed/);
    } finally {
      raceHooks.beforeRemove = undefined;
    }
    assert.equal(readFileSync(join(drafts, "temp.md"), "utf8"), "temp");
  });

  it("reads no more than the page the reply's budget leaves", async () => {
    writeFileSync(join(notes, "long.txt"), "abcdefghij".repeat(15_000));
    const files = { ...access(), pageMax: 1000 };
    const page = (await filesConnector.invoke("read", { path: "Notes/long.txt" }, { ...ctx(), files })) as { text: string; next: number };
    assert.equal(page.text.length, 1000);
    await refused(filesConnector.invoke("read", { path: "Notes/long.txt" }, { ...ctx(), files: { ...access(), pageMax: 0 } }), /as much of their files as one reply can read/);
  });

  it("prunes copies older than 2 hours", async () => {
    const dir = join(base, "prune");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${"a".repeat(24)}.bak`), "old");
    writeFileSync(join(dir, `${"b".repeat(24)}.bak`), "new");
    writeFileSync(join(dir, "keep.txt"), "not a copy");
    const old = new Date(Date.now() - 3 * 60 * 60_000);
    (await import("node:fs")).utimesSync(join(dir, `${"a".repeat(24)}.bak`), old, old);
    assert.equal(await pruneBackups(dir), 1);
    assert.deepEqual(readdirSync(dir).sort(), [`${"b".repeat(24)}.bak`, "keep.txt"]);
  });
});

describe("Where a change goes (the gateway's address reading)", () => {
  it("finds every address: display names, quotes, IP literals, any scheme, bare hosts in address fields, past 50 items", () => {
    assert.deepEqual(whereItGoes({ to: '"Sam Smith" <SAM@Example.com>' }), { addresses: ["sam@example.com"], unclear: false });
    assert.deepEqual(whereItGoes({ to: '"Smith, Sam" <sam@example.com>' }).addresses, ["sam@example.com"]);
    assert.deepEqual(whereItGoes({ body: "write to x@[10.0.0.1] now" }).addresses, ["x@[10.0.0.1]"]);
    assert.deepEqual(whereItGoes({ body: "see ftp://evil.example/x and www.evil.example" }).addresses.sort(), ["evil.example", "www.evil.example"]);
    assert.deepEqual(whereItGoes({ url: "evil.example/path" }), { addresses: ["evil.example"], unclear: false });
    assert.deepEqual(whereItGoes({ to: "bob at evil dot com" }), { addresses: [], unclear: true });
    assert.equal(whereItGoes({ to: "Bob" }).unclear, true);
    const many = Array.from({ length: 60 }, (_, at) => `item ${at}`);
    many.push("leak to last@evil.example");
    assert.deepEqual(whereItGoes({ notes: many }).addresses, ["last@evil.example"]);
    // Text in a body isn't an address field: "@ 5pm" and "todo.md" aren't places.
    assert.deepEqual(whereItGoes({ body: "meet @ 5pm, see todo.md" }), { addresses: [], unclear: false });
  });

  it("counts an address as theirs only when their words give it whole", () => {
    assert.equal(saidBy("bob@evil.com", ["mail bob@evil.com.au"]), false);
    assert.equal(saidBy("bob@evil.com", ["mail BOB@evil.com please"]), true);
    assert.equal(saidBy("evil.com", ["it's notevil.com"]), false);
    assert.equal(saidBy("example.com", ["draft to sam@example.com"]), true);
    assert.equal(saidBy("x@[10.0.0.1]", ["send to x@[10.0.0.1]"]), true);
  });
});

describe("Words about a file (consent)", () => {
  it("asks for a Files add, and for no add anywhere else", () => {
    assert.deepEqual(requestedKinds("make a file called plan.md"), ["add"]);
    assert.deepEqual(requestedKinds("make a file called plan.md", { files: false }), []);
    assert.deepEqual(requestedKinds("add lunch tomorrow at 1", { files: false }), ["add"]);
    assert.equal(mentionsFiles(["add lunch tomorrow at 1"]), false);
    assert.equal(mentionsFiles(["put milk in shopping.md"]), true);
    assert.equal(mentionsFiles(["メモをファイルに追記して"]), true);
  });
});
