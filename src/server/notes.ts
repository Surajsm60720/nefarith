import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { MemoryStore } from "./memory-store.ts";

const CHUNK_CHARS = 700;

/** Paragraph chunks of a markdown note, merged up to about CHUNK_CHARS each. */
export function chunkNote(text: string): string[] {
  const chunks: string[] = [];
  let current = "";
  for (const para of text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)) {
    if (current && current.length + para.length > CHUNK_CHARS) {
      chunks.push(current);
      current = "";
    }
    current = current ? `${current}\n\n${para}` : para;
    while (current.length > CHUNK_CHARS * 2) {
      chunks.push(current.slice(0, CHUNK_CHARS));
      current = current.slice(CHUNK_CHARS);
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function markdownFiles(dir: string): string[] {
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    if (entry.name.startsWith(".")) return [];
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return markdownFiles(full);
    return entry.isFile() && entry.name.endsWith(".md") ? [full] : [];
  });
}

/** Bring the notes index up to date. Cheap when nothing changed: one stat per file. */
export function syncNotes(root: string, notesDir: string, store: MemoryStore): { changed: number } {
  const indexed = store.notes.indexed();
  const seen = new Set<string>();
  let changed = 0;
  for (const file of markdownFiles(notesDir)) {
    const path = relative(root, file);
    seen.add(path);
    const mtime = Math.floor(statSync(file).mtimeMs);
    if (indexed.get(path) === mtime) continue;
    store.notes.replace(path, mtime, chunkNote(readFileSync(file, "utf8")));
    changed += 1;
  }
  for (const path of indexed.keys()) {
    if (!seen.has(path)) {
      store.notes.drop(path);
      changed += 1;
    }
  }
  return { changed };
}
