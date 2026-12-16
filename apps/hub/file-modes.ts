import { chmodSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";

/**
 * The hub's files are the owner's alone: chats, memories, saved speech and the launch secrets
 * stay unreadable to other macOS users on the same Mac. The data folder is 0700 (so nothing in it
 * can be reached by them, whatever its own mode), the database and its WAL and SHM 0600, a secret
 * 0600. Explicit modes, not a umask: files the owner asked for (Files) and an MCP server's own keep
 * their usual modes. A file system that refuses chmod (a mounted share) is left as it is.
 */

/** Makes `dir` (and its parents) if missing, and sets it to 0700. */
export function privateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  tryChmod(dir, 0o700);
}

/** Sets each existing file to 0600. */
export function privateFiles(paths: readonly string[]): void {
  for (const path of paths) if (existsSync(path)) tryChmod(path, 0o600);
}

/** The database and its write-ahead log and shared-memory files. */
export function sqliteFiles(dbPath: string): string[] {
  return [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, `${dbPath}-journal`];
}

/** Whether other users on this Mac can read `path` (group or world bits set). False when it's missing. */
export function readableByOthers(path: string): boolean {
  try {
    return (statSync(path).mode & 0o077) !== 0;
  } catch {
    return false;
  }
}

/**
 * Writes a launch secret for this repo's own scripts (tools/checks) to find, 0600; removes the
 * file when there is no secret, so a stale one never lingers. The folder is the 0700 data folder.
 */
export function writeSecretFile(path: string, value: string | null): void {
  if (!value) {
    rmSync(path, { force: true });
    return;
  }
  writeFileSync(path, `${value}\n`, { mode: 0o600 });
  tryChmod(path, 0o600);
}

function tryChmod(path: string, mode: number): void {
  try {
    chmodSync(path, mode);
  } catch {
    // Not ours to change (another owner, a read-only or foreign file system): left as it is.
  }
}
