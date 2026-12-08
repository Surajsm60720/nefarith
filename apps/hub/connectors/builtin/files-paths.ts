import { constants, lstatSync, realpathSync, type Stats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative } from "node:path";
import type { FileFolder, FilesAccess, FolderMode } from "../types.ts";

/**
 * Where Files may look and write (docs/connectors/files.md). The Mac app isn't sandboxed, so nothing
 * in the OS stops the hub: every rule is here. A path is checked on its real path (links resolved),
 * must stay inside a folder the owner picked, may not end in a link, and is checked again once open
 * (the same file, still a plain file). Some things are never touched even inside a folder: hidden
 * files and folders, ~/Library, keys and keychains, logs, and Nefarith's own repo and data.
 */

/** A refusal she can say as it is. */
export class FileRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FileRefused";
  }
}

/** The most folders the owner can pick. */
export const MAX_FOLDERS = 20;
/** Largest file read at all (it's read a page at a time). */
export const READ_MAX_BYTES = 16 * 1024 * 1024;
/** Largest file an edit rewrites. */
export const EDIT_MAX_BYTES = 1024 * 1024;

/** Text the hub writes: plain text kinds only, never a script or a program. */
export const WRITE_EXTENSIONS = new Set([".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".yaml", ".yml", ".org", ".rst"]);

/** Never read even when the bytes look like text: they're not text files. */
const BINARY_EXTENSIONS = new Set([
  ".pdf", ".png", ".jpg", ".jpeg", ".gif", ".heic", ".webp", ".tiff", ".bmp", ".ico", ".psd",
  ".zip", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar", ".dmg", ".pkg", ".iso",
  ".mp3", ".m4a", ".wav", ".aac", ".flac", ".mp4", ".mov", ".m4v", ".avi", ".mkv",
  ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".pages", ".numbers",
  ".sqlite", ".sqlite3", ".db", ".dylib", ".so", ".o", ".a", ".class", ".jar", ".wasm", ".exe", ".bin",
]);

/** Keys, keychains, certificates and password stores. */
const KEY_EXTENSIONS = new Set([
  ".pem", ".key", ".p12", ".pfx", ".keychain", ".keychain-db", ".kdbx", ".kdb", ".gpg", ".pgp", ".asc", ".ovpn",
  ".jks", ".keystore", ".der", ".cer", ".crt", ".csr", ".ppk", ".p8", ".mobileprovision", ".env", ".log",
  ".tfstate", ".tfvars", ".htpasswd", ".netrc", ".npmrc", ".pypirc",
]);
/** Words in a name that say it holds a secret: "aws-credentials.json", "tokens.txt", "kubeconfig.yaml". */
const SECRET_WORDS = /secret|credential|password|passwd|token|service-account|service_account|kubeconfig|known_hosts|authorized_keys|htpasswd/;
/** Folders that are programs or parts of one (an app, a plug-in, an Automator workflow): nothing inside is touched. */
const BUNDLE_EXTENSIONS = new Set([".app", ".workflow", ".bundle", ".framework", ".plugin", ".xpc", ".appex", ".kext", ".prefpane", ".qlgenerator", ".mdimporter", ".saver"]);
/** Files a tool reads as instructions (scripts it runs, things it installs): never made or changed. */
const TOOL_MANIFESTS = new Set([
  "package.json", "package-lock.json", "composer.json", "deno.json", "deno.jsonc", "docker-compose.yml", "docker-compose.yaml",
  "compose.yml", "compose.yaml", "makefile", "gnumakefile", "gemfile", "requirements.txt", "pyproject.toml", "cargo.toml",
  "pipfile", "procfile", "justfile", "taskfile.yml", "taskfile.yaml", ".gitlab-ci.yml", "renovate.json", "vercel.json", "netlify.toml",
]);

/** Folders that can never be picked, and everything in them. */
const SYSTEM_TREES = ["/System", "/Library", "/usr", "/bin", "/sbin", "/dev", "/etc", "/private/etc", "/var/db", "/private/var/db", "/cores", "/opt", "/Applications", "/Network"];
/** Folders too wide to pick (their insides are fine). */
const TOO_WIDE = ["/", "/Users", "/Volumes", "/private", "/private/var", "/var", "/tmp", "/private/tmp"];

/** For comparing paths and names the way APFS does by default: any case, either Unicode form. */
export const fold = (text: string) => text.normalize("NFC").toLowerCase();

/** `child` is `parent` or inside it (plain string paths, compared as given). */
export function within(child: string, parent: string): boolean {
  if (child === parent) return true;
  const base = parent.endsWith("/") ? parent : `${parent}/`;
  return child.startsWith(base);
}
const withinFolded = (child: string, parent: string) => within(fold(child), fold(parent));

/** A path or name in one plain line for her and the owner: no control or invisible characters, no tags. */
export function plainName(text: string, max = 120): string {
  const line = text.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/[<>“”]/g, "'").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Why a name is never touched (hidden, a key, a log), or null. `write` adds what's never written. */
function nameProblem(name: string, write: boolean): string | null {
  const folded = fold(name);
  if (folded.startsWith(".")) return `“${plainName(name)}” is hidden (its name starts with a dot), so it's left alone`;
  if (/^id_[a-z0-9_-]+/.test(folded) || folded.includes("keychain") || SECRET_WORDS.test(folded) || KEY_EXTENSIONS.has(extname(folded)) || /\.log\.\d+$/.test(folded)) {
    return `“${plainName(name)}” looks like a key, a password store or a log, so it's left alone`;
  }
  if (BUNDLE_EXTENSIONS.has(extname(folded))) return `“${plainName(name)}” is an app or a plug-in, so it's left alone`;
  if (write && (folded === "launchagents" || folded === "launchdaemons")) return `“${plainName(name)}” starts programs on your Mac, so nothing is written there`;
  if (write && TOOL_MANIFESTS.has(folded)) return `“${plainName(name)}” tells a tool what to run or install, so nothing is written to it`;
  return null;
}

/**
 * Why a real path is in someone's Library folder (any /Users/<name>/Library, and the owner's own), or
 * null. iCloud Drive lives there (~/Library/Mobile Documents, which ~/Documents and ~/Desktop resolve
 * into when iCloud keeps them) and is allowed; nothing else in Library is.
 */
function libraryProblem(real: string, home: string): string | null {
  const parts = fold(real).split("/").filter(Boolean);
  const inLibrary = (at: number) => parts[at] === "library" && parts[at + 1] !== "mobile documents";
  for (let at = 0; at + 2 < parts.length; at += 1) {
    if (parts[at] === "users" && parts[at + 1] && inLibrary(at + 2)) return "it's in a Library folder, which is left alone";
  }
  const library = join(home, "Library");
  if (withinFolded(real, library) && !withinFolded(real, join(library, "Mobile Documents"))) return "it's in your Library folder, which is left alone";
  return null;
}

/**
 * Text that holds a key or a token: a private key block, or the token shapes and `password=…` pairs the
 * hub hides from its own logs (store.ts `redactText`). Such a file isn't read or changed at all.
 */
export function secretInText(text: string): boolean {
  return (
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(text) ||
    /\b(?:sk-|sk_live_|rk_live_|ghp_|gho_|ghs_|ghu_|github_pat_|glpat-|xox[abposr]-)[A-Za-z0-9_-]{8,}/.test(text) ||
    /\bAKIA[0-9A-Z]{16}\b/.test(text) ||
    /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/.test(text) ||
    /\b[A-Za-z0-9_.-]*(?:token|secret|password|passwd|api[_-]?key|credential)[A-Za-z0-9_.-]*["']?\s*[=:]\s*["']?[^\s"',;]{8,}/i.test(text)
  );
}

/**
 * Why a real path is never touched, or null: each part of it below the folder (hidden, a key, an app,
 * and for writes LaunchAgents), ~/Library, and the protected paths (the repo, the hub's data).
 */
export function pathProblem(real: string, folder: FileFolder, access: Pick<FilesAccess, "protect" | "home">, write: boolean): string | null {
  for (const part of relative(folder.path, real).split("/").filter(Boolean)) {
    const why = nameProblem(part, write);
    if (why) return why;
  }
  const library = libraryProblem(real, access.home);
  if (library) return library;
  for (const kept of access.protect) if (kept && withinFolded(real, kept)) return "it's part of Nefarith itself, which is left alone";
  return null;
}

/**
 * A folder the owner picked in the Mac app, before it's kept: its real path, or why it can't be one.
 * Not the whole disk, a system folder, the home folder itself, ~/Library, a hidden folder, an app or
 * a repo's .git, and nothing of Nefarith's own.
 */
export function checkNewFolder(path: string, access: Pick<FilesAccess, "protect" | "home">): { ok: true; path: string } | { ok: false; error: string } {
  if (!path || !isAbsolute(path) || path.includes("\0") || path.length > 1024) return { ok: false, error: "That isn't a folder path." };
  let real: string;
  try {
    real = realpathSync.native(path);
    if (!lstatSync(real).isDirectory()) return { ok: false, error: "That isn't a folder." };
  } catch {
    return { ok: false, error: "That folder isn't there." };
  }
  const folded = fold(real);
  if (TOO_WIDE.some((wide) => fold(wide) === folded) || folded === fold(access.home) || withinFolded(access.home, real)) {
    return { ok: false, error: "That folder is too wide (it holds your whole home folder or more). Pick the folder you mean, like Documents or a project folder." };
  }
  if (SYSTEM_TREES.some((tree) => withinFolded(real, tree))) return { ok: false, error: "That's a system folder, which is left alone." };
  if (libraryProblem(real, access.home)) return { ok: false, error: "That's in a Library folder, which is left alone. (iCloud Drive is fine: pick it, or a folder in it.)" };
  for (const kept of access.protect) {
    if (kept && withinFolded(real, kept)) return { ok: false, error: "That's part of Nefarith itself, which is left alone." };
  }
  for (const part of real.split("/").filter(Boolean)) {
    const why = nameProblem(part, false);
    if (why) return { ok: false, error: `${why.replace(/, so it's left alone$/, "")}, so it can't be a folder for her.` };
  }
  return { ok: true, path: real };
}

/** Each folder's name for her: its own name, with " 2", " 3" after repeats, in the order they were added. */
export function folderNames(rows: readonly { id: string; path: string; mode: FolderMode; addedAt: string }[]): FileFolder[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const base = plainName(basename(row.path) || row.path, 60);
    const count = (seen.get(fold(base)) ?? 0) + 1;
    seen.set(fold(base), count);
    return { ...row, name: count > 1 ? `${base} ${count}` : base };
  });
}

/** Why a picked folder can't be used now (gone, moved, a link put in its place), or null. Synchronous, for Settings. */
export function folderProblemSync(folder: FileFolder): string | null {
  try {
    const stat = lstatSync(folder.path);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return "It was replaced by a link or a file. Remove it and pick it again.";
    if (realpathSync.native(folder.path) !== folder.path) return "It moved, or a folder above it is now a link. Remove it and pick it again.";
    return null;
  } catch {
    return "It isn't there any more.";
  }
}

/** A file with other names too (a hard link): what it really is, and where else, can't be told from here. */
const hardLinked = (name: string) => `“${plainName(name)}” is also somewhere else under another name (a hard link), so it's left alone.`;

const notThere = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT" || (error as NodeJS.ErrnoException)?.code === "ENOTDIR";

/** The folder is still the one picked: a real folder, at the same real path, not a link. */
export async function verifyFolder(folder: FileFolder, write: boolean): Promise<void> {
  let stat: Stats;
  try {
    stat = await lstat(folder.path);
  } catch {
    throw new FileRefused(`The folder “${folder.name}” isn't there any more. The owner can pick it again in the Mac app.`);
  }
  const moved = `The folder “${folder.name}” isn't the one that was picked (it moved, or a link was put in its place), so nothing in it is touched. The owner can pick it again in the Mac app.`;
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new FileRefused(moved);
  if ((await realpath(folder.path)) !== folder.path) throw new FileRefused(moved);
  if (write && folder.mode !== "write") throw new FileRefused(`“${folder.name}” is a folder for reading only. The owner can add it for writing in the Mac app.`);
}

/** Splits her path into parts: no "..", no NUL, nothing absurdly long. */
export function pathParts(rel: string): string[] {
  if (rel.includes("\0")) throw new FileRefused("That path has a character that can't be in one.");
  if (rel.length > 1024) throw new FileRefused("That path is too long.");
  const parts = rel.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.some((part) => part === "..")) throw new FileRefused("“..” isn't allowed in a path: give one inside the folder.");
  if (parts.some((part) => part.length > 255)) throw new FileRefused("A name in that path is too long.");
  return parts;
}

/** The folder a call means (by name or id, by an absolute path inside it, or the only one) and the path inside it. */
export function pickFolder(access: FilesAccess, wanted: string | undefined, path: string | undefined): { folder: FileFolder; rel: string } {
  const folders = access.folders;
  if (!folders.length) throw new FileRefused("No folders yet. The owner picks them in the Mac app, under Settings › Connections › Files.");
  const names = folders.map((folder) => `“${folder.name}”`).join(", ");
  const byName = (name: string) => folders.find((folder) => folder.id === name || fold(folder.name) === fold(name.trim()));
  const given = wanted?.trim() ? byName(wanted) : undefined;
  if (wanted?.trim() && !given) throw new FileRefused(`There's no folder called “${plainName(wanted, 60)}”. The folders are: ${names}.`);
  let text = (path ?? "").trim();
  if (text === "~" || text.startsWith("~/")) text = join(access.home, text.slice(1));
  if (isAbsolute(text)) {
    // A full path: the folder holding it, by its path as she wrote it (checked again on the real one).
    const holders = folders.filter((folder) => withinFolded(text, folder.path)).sort((a, b) => b.path.length - a.path.length);
    const folder = given && holders.includes(given) ? given : holders[0];
    if (!folder || (given && folder !== given)) throw new FileRefused(`That isn't inside a folder she can use. The folders are: ${names}.`);
    return { folder, rel: text.slice(folder.path.length).replace(/^\/+/, "") };
  }
  if (given) return { folder: given, rel: text };
  // "Notes/todo.md": a path that starts with a folder's name.
  const [first, ...rest] = text.split("/");
  const named = first ? byName(first) : undefined;
  if (named) return { folder: named, rel: rest.join("/") };
  if (folders.length === 1) return { folder: folders[0]!, rel: text };
  throw new FileRefused(`Say which folder (“folder”): ${names}.`);
}

export type Found = { folder: FileFolder; real: string; rel: string; name: string; stat: Stats };

/**
 * Something that's already there, checked: inside the folder by its real path, no link at the end,
 * nothing never touched, and the kind asked for (a plain file, or a folder).
 */
export async function findExisting(access: FilesAccess, args: { folder?: string; path?: string }, want: "file" | "dir", write = false): Promise<Found> {
  const { folder, rel } = pickFolder(access, args.folder, args.path);
  await verifyFolder(folder, write);
  const parts = pathParts(rel);
  const shown = parts.length ? parts.join("/") : folder.name;
  for (const part of parts) {
    const why = nameProblem(part, write);
    if (why) throw new FileRefused(`Not ${write ? "changed" : "read"}: ${why}.`);
  }
  const lexical = join(folder.path, ...parts);
  let stat: Stats;
  try {
    stat = await lstat(lexical);
  } catch (error) {
    throw new FileRefused(notThere(error) ? `There's no “${plainName(shown)}” in “${folder.name}”.` : `“${plainName(shown)}” couldn't be opened.`);
  }
  if (stat.isSymbolicLink()) throw new FileRefused(`“${plainName(shown)}” is a link, and links aren't followed.`);
  const real = await realpath(lexical);
  if (!within(real, folder.path)) throw new FileRefused(`“${plainName(shown)}” leads outside “${folder.name}” (through a link), so it's left alone.`);
  const why = pathProblem(real, folder, access, write);
  if (why) throw new FileRefused(`Not ${write ? "changed" : "read"}: ${why}.`);
  if (want === "dir" && !stat.isDirectory()) throw new FileRefused(`“${plainName(shown)}” isn't a folder.`);
  if (want === "file") {
    if (stat.isDirectory()) throw new FileRefused(`“${plainName(shown)}” is a folder: list it instead.`);
    if (!stat.isFile()) throw new FileRefused(`“${plainName(shown)}” isn't a plain file (it's a device, a pipe or a socket), so it's left alone.`);
    if (stat.nlink > 1) throw new FileRefused(hardLinked(shown));
  }
  return { folder, real, rel: relative(folder.path, real), name: basename(real) || folder.name, stat };
}

/**
 * Opens a plain file without following a link at its end and without waiting on a pipe, then checks
 * it's still a plain file and, when `expect` is given, the same one that was checked (a swap in between
 * is refused).
 */
export async function openPlainFile(real: string, flags: number, expect?: Stats): Promise<{ handle: FileHandle; stat: Stats }> {
  let handle: FileHandle;
  try {
    handle = await open(real, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    throw new FileRefused(code === "ELOOP" ? `“${plainName(basename(real))}” is a link, and links aren't followed.` : `“${plainName(basename(real))}” couldn't be opened.`);
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new FileRefused(`“${plainName(basename(real))}” isn't a plain file (it's a device, a pipe or a socket), so it's left alone.`);
    if (expect && (stat.ino !== expect.ino || stat.dev !== expect.dev)) throw new FileRefused(`“${plainName(basename(real))}” changed while it was being opened, so it was left alone.`);
    if (stat.nlink > 1) throw new FileRefused(hardLinked(basename(real)));
    return { handle, stat };
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

/** The new file's place: a folder for writing, a folder inside it that's already there, and a name it may have. */
export async function placeNew(access: FilesAccess, args: { folder?: string; path: string }): Promise<{ folder: FileFolder; dir: string; dirRel: string; name: string }> {
  const { folder, rel } = pickFolder(access, args.folder, args.path);
  await verifyFolder(folder, true);
  const parts = pathParts(rel);
  const name = parts.pop();
  if (!name) throw new FileRefused("Give the new file a name, like “notes.md”.");
  for (const part of [...parts, name]) {
    const why = nameProblem(part, true);
    if (why) throw new FileRefused(`Not added: ${why}.`);
  }
  const ext = fold(extname(name));
  if (!WRITE_EXTENSIONS.has(ext)) {
    throw new FileRefused(`Not added: new files are plain text only, so “${plainName(name)}” needs one of ${[...WRITE_EXTENSIONS].join(" ")} at the end.`);
  }
  const lexical = join(folder.path, ...parts);
  let stat: Stats;
  try {
    stat = await lstat(lexical);
  } catch {
    throw new FileRefused(`There's no folder “${plainName(parts.join("/"))}” in “${folder.name}”; new files go only in folders that are already there.`);
  }
  if (stat.isSymbolicLink()) throw new FileRefused(`“${plainName(parts.join("/"))}” is a link, and links aren't followed.`);
  if (!stat.isDirectory()) throw new FileRefused(`“${plainName(parts.join("/"))}” isn't a folder.`);
  const dir = await realpath(lexical);
  if (!within(dir, folder.path)) throw new FileRefused(`That leads outside “${folder.name}” (through a link), so nothing is written there.`);
  const why = pathProblem(join(dir, name), folder, access, true);
  if (why) throw new FileRefused(`Not added: ${why}.`);
  return { folder, dir, dirRel: relative(folder.path, dir), name };
}

/** "notes.md" → "notes 2.md", "notes 3.md"…: the next name to try after a collision. */
export function nextName(name: string, attempt: number): string {
  if (attempt <= 1) return name;
  const ext = extname(name);
  return `${name.slice(0, name.length - ext.length)} ${attempt}${ext}`;
}

/**
 * Bytes as text, or null when they aren't (a NUL byte, or not UTF-8). A page may end inside a
 * character: up to 3 bytes at the end are left for the next page.
 */
export function decodeText(bytes: Uint8Array, whole: boolean): { text: string; used: number } | null {
  if (bytes.includes(0)) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let cut = 0; cut <= (whole ? 0 : 3) && cut <= bytes.length; cut += 1) {
    try {
      const used = bytes.length - cut;
      return { text: decoder.decode(bytes.subarray(0, used)), used };
    } catch {
      // Try ending a byte earlier.
    }
  }
  return null;
}

/** Known not to be text, by its name. */
export const binaryByName = (name: string) => BINARY_EXTENSIONS.has(fold(extname(name)));
