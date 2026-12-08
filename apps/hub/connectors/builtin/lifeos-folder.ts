import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, unlink } from "node:fs/promises";
import { join } from "node:path";

/**
 * LifeOS's sync folder on disk (docs/connectors/lifeos.md): the folder the owner picked in the Mac app,
 * held to Files' folder rules when it was picked and checked again on every use (still a real folder at
 * the same real path). Inside it the hub reads `snapshot.json` and the receipts under `intents/applied` and
 * `intents/rejected`, and writes only `intents/pending/<uuid>.json`, through a temp file and a rename. Links
 * are never followed, `*.tmp` is never read, and nothing LifeOS wrote is changed or deleted.
 */

/** A refusal she can say as it is. */
export class LifeosRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LifeosRefused";
  }
}

/** The largest snapshot read (LifeOS's are tens of KB). */
export const SNAPSHOT_MAX_BYTES = 8 * 1024 * 1024;
/** The largest receipt or pending intent read. */
export const RECEIPT_MAX_BYTES = 64 * 1024;
/** How many names one intents folder is looked through for. */
const LIST_MAX = 2000;

/** `<uuid>.json`: an intent or a receipt (LifeOS may write the id in either case). Anything else, `*.tmp` included, is skipped. */
const INTENT_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/i;
export type IntentBox = "pending" | "applied" | "rejected";

export const FOLDER_WORDS = {
  noFolder: "LifeOS has no folder yet. The owner picks the folder LifeOS syncs to in the Mac app, under Settings › Connections › LifeOS.",
  gone: "LifeOS's folder isn't there any more. The owner can pick it again in the Mac app, under Settings › Connections › LifeOS.",
  moved: "LifeOS's folder isn't the one that was picked (it moved, or a link was put in its place), so nothing in it is read. The owner can pick it again in the Mac app.",
  noSnapshot: "No LifeOS snapshot yet. Open LifeOS once with sync on.",
  notDownloaded: "No LifeOS snapshot on this Mac yet: iCloud hasn't downloaded it. Open the folder in Finder, or wait a minute.",
  link: (name: string) => `“${name}” in LifeOS's folder is a link, and links aren't followed.`,
  notFile: (name: string) => `“${name}” in LifeOS's folder isn't a plain file, so it's left alone.`,
  tooBig: (name: string) => `“${name}” in LifeOS's folder is too big to read.`,
  hardLink: (name: string) => `“${name}” in LifeOS's folder is also somewhere else under another name (a hard link), so it's left alone.`,
  unreadable: (name: string) => `“${name}” in LifeOS's folder couldn't be read.`,
} as const;

const missing = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

/** The folder is still the one picked: a real folder (not a link) whose real path is the one kept. */
export async function verifyFolder(folder: string | undefined): Promise<string> {
  if (!folder) throw new LifeosRefused(FOLDER_WORDS.noFolder);
  let stat: Stats;
  try {
    stat = await lstat(folder);
  } catch {
    throw new LifeosRefused(FOLDER_WORDS.gone);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new LifeosRefused(FOLDER_WORDS.moved);
  let real: string;
  try {
    real = await realpath(folder);
  } catch {
    throw new LifeosRefused(FOLDER_WORDS.gone);
  }
  if (real !== folder) throw new LifeosRefused(FOLDER_WORDS.moved);
  return folder;
}

/** A folder below the picked one (`intents`, `intents/pending`): a real folder, not a link. Null when it isn't there. */
async function innerDir(folder: string, parts: readonly string[]): Promise<string | null> {
  let path = folder;
  for (const part of parts) {
    path = join(path, part);
    let stat: Stats;
    try {
      stat = await lstat(path);
    } catch (error) {
      if (missing(error)) return null;
      throw new LifeosRefused(FOLDER_WORDS.unreadable(parts.join("/")));
    }
    if (stat.isSymbolicLink()) throw new LifeosRefused(FOLDER_WORDS.link(parts.join("/")));
    if (!stat.isDirectory()) throw new LifeosRefused(FOLDER_WORDS.notFile(parts.join("/")));
  }
  return path;
}

export type PlainFile = { text: string; stat: Stats };

/**
 * A plain file in the folder (or a folder below it), read without following a link and without waiting on a
 * pipe: checked by lstat, opened O_NOFOLLOW | O_NONBLOCK, and checked again once open (same file, still plain,
 * not hard-linked elsewhere, no larger than `max`). Null when it isn't there.
 */
export async function readPlain(folder: string, parts: readonly string[], max: number): Promise<PlainFile | null> {
  const name = parts.join("/");
  const dir = await innerDir(folder, parts.slice(0, -1));
  if (dir === null) return null;
  const path = join(dir, parts.at(-1)!);
  let first: Stats;
  try {
    first = await lstat(path);
  } catch (error) {
    if (missing(error)) return null;
    throw new LifeosRefused(FOLDER_WORDS.unreadable(name));
  }
  if (first.isSymbolicLink()) throw new LifeosRefused(FOLDER_WORDS.link(name));
  if (!first.isFile()) throw new LifeosRefused(FOLDER_WORDS.notFile(name));
  // Like Files: a file with another name elsewhere could be anything on the disk, so it isn't read.
  if (first.nlink > 1) throw new LifeosRefused(FOLDER_WORDS.hardLink(name));
  if (first.size > max) throw new LifeosRefused(FOLDER_WORDS.tooBig(name));
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (missing(error)) return null;
    throw new LifeosRefused(FOLDER_WORDS.unreadable(name));
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.ino !== first.ino || stat.dev !== first.dev) throw new LifeosRefused(FOLDER_WORDS.unreadable(name));
    if (stat.nlink > 1) throw new LifeosRefused(FOLDER_WORDS.hardLink(name));
    if (stat.size > max) throw new LifeosRefused(FOLDER_WORDS.tooBig(name));
    const buffer = Buffer.alloc(Math.min(stat.size, max) + 1);
    let used = 0;
    while (used < buffer.length) {
      const { bytesRead } = await handle.read(buffer, used, buffer.length - used, used);
      if (bytesRead === 0) break;
      used += bytesRead;
    }
    if (used > max) throw new LifeosRefused(FOLDER_WORDS.tooBig(name));
    return { text: buffer.subarray(0, used).toString("utf8"), stat };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** iCloud's stand-in for a file it hasn't downloaded yet (`.snapshot.json.icloud`, on older macOS). */
export async function placeholderOnly(folder: string, name: string): Promise<boolean> {
  try {
    const stat = await lstat(join(folder, `.${name}.icloud`));
    return stat.isFile();
  } catch {
    return false;
  }
}

export type IntentEntry = { id: string; name: string; mtimeMs: number };

/** The `<uuid>.json` files in one intents folder, newest first. Links, folders and anything else are skipped. */
export async function listIntents(folder: string, box: IntentBox): Promise<IntentEntry[]> {
  const dir = await innerDir(folder, ["intents", box]);
  if (dir === null) return [];
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: IntentEntry[] = [];
  for (const name of names.slice(0, LIST_MAX)) {
    const match = INTENT_FILE.exec(name);
    if (!match) continue;
    try {
      const stat = await lstat(join(dir, name));
      if (!stat.isFile()) continue;
      out.push({ id: match[1]!.toLowerCase(), name, mtimeMs: stat.mtimeMs });
    } catch {
      // Gone between the listing and the look.
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** A folder below the picked one, made when it isn't there (owner-only, as LifeOS makes its own). */
async function ensureDir(folder: string, parts: readonly string[]): Promise<string> {
  let path = folder;
  for (const part of parts) {
    path = join(path, part);
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw new LifeosRefused(FOLDER_WORDS.unreadable(parts.join("/")));
    }
    const stat = await lstat(path);
    if (stat.isSymbolicLink()) throw new LifeosRefused(FOLDER_WORDS.link(parts.join("/")));
    if (!stat.isDirectory()) throw new LifeosRefused(FOLDER_WORDS.notFile(parts.join("/")));
    if ((await realpath(path)) !== path) throw new LifeosRefused(FOLDER_WORDS.moved);
  }
  return path;
}

/**
 * Writes one intent as `intents/pending/<id>.json`: the text goes to `intents/<id>.json.tmp` first (a new file,
 * never through a link, owner-only, flushed), then a rename puts it in place in one step, so LifeOS never reads
 * half a file. An id already there is refused and nothing is replaced.
 */
export async function writeIntent(folder: string, id: string, text: string): Promise<void> {
  if (!INTENT_FILE.test(`${id}.json`)) throw new LifeosRefused("That change has no proper id, so it wasn't written.");
  const intents = await ensureDir(folder, ["intents"]);
  const pending = await ensureDir(folder, ["intents", "pending"]);
  const target = join(pending, `${id}.json`);
  const temp = join(intents, `${id}.json.tmp`);
  const taken = async (path: string) => {
    try {
      await lstat(path);
      return true;
    } catch {
      return false;
    }
  };
  if (await taken(target)) throw new LifeosRefused("A change with that id is already waiting for LifeOS, so nothing was written.");
  let handle;
  try {
    handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  } catch {
    throw new LifeosRefused("The change couldn't be written to LifeOS's folder.");
  }
  try {
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (await taken(target)) throw new LifeosRefused("A change with that id is already waiting for LifeOS, so nothing was written.");
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error instanceof LifeosRefused ? error : new LifeosRefused("The change couldn't be written to LifeOS's folder.");
  }
}

/**
 * Takes back a change LifeOS hasn't picked up: removes `intents/pending/<id>.json`, only when it's still there,
 * still a plain file the hub wrote (its id and `source: "nefarith"`), and LifeOS has no receipt for it. Never
 * touches anything else.
 */
export async function withdrawIntent(folder: string, id: string): Promise<void> {
  const lower = id.toLowerCase();
  for (const box of ["applied", "rejected"] as const) {
    if ((await listIntents(folder, box)).some((entry) => entry.id === lower)) {
      throw new LifeosRefused(`LifeOS already ${box === "applied" ? "made" : "turned down"} that change, so it can't be taken back from here.${box === "applied" ? " It can be changed in LifeOS." : ""}`);
    }
  }
  const file = await readPlain(folder, ["intents", "pending", `${lower}.json`], RECEIPT_MAX_BYTES);
  if (!file) throw new LifeosRefused("LifeOS already picked that change up (it isn't waiting any more), so it can't be taken back from here.");
  let intent: { id?: unknown; source?: unknown };
  try {
    intent = JSON.parse(file.text) as { id?: unknown; source?: unknown };
  } catch {
    throw new LifeosRefused("That waiting change isn't one the hub wrote, so it's left alone.");
  }
  if (typeof intent?.id !== "string" || intent.id.toLowerCase() !== lower || intent.source !== "nefarith") {
    throw new LifeosRefused("That waiting change isn't one the hub wrote, so it's left alone.");
  }
  const path = join(folder, "intents", "pending", `${lower}.json`);
  const now = await lstat(path).catch(() => null);
  if (!now || !now.isFile() || now.ino !== file.stat.ino || now.dev !== file.stat.dev) {
    throw new LifeosRefused("LifeOS already picked that change up, so it can't be taken back from here.");
  }
  await unlink(path).catch(() => {
    throw new LifeosRefused("LifeOS already picked that change up, so it can't be taken back from here.");
  });
}
