import { createHash } from "node:crypto";
import { privateDir } from "./file-modes.ts";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SpeechResult } from "./voice.ts";

/**
 * Voice clips kept on disk (data/speech-cache), so a hub restart doesn't
 * start them cold. Used for the touch lines (stage-touch.ts), which are the
 * same few hundred short clips every day; replies stay in memory only.
 *
 * One file per clip, named by a hash of its cache key. The key carries the
 * engine and a hash of her voice (speech-job.ts), so a changed voice simply
 * misses and the old clip ages out. The folder is bounded (`voiceCacheMB`,
 * settings.ts): past it, the clips used longest ago go first. A read touches
 * the file's mtime, so "oldest" means least recently played.
 *
 * File layout: 4-byte big-endian header length, the JSON header (everything
 * in SpeechResult but the audio), then the audio bytes.
 */

const SUFFIX = ".clip";
/** The longest clip header read back for its key. */
const MAX_HEADER_BYTES = 64 * 1024;
/** Only files this cache wrote: a clip (sha1 name) or a clip's temp file. Nothing else in the folder is ever removed. */
const OWN_FILE = /^[0-9a-f]{40}\.clip(\.\d+\.tmp)?$/;

/** Saved lines per companion and spoken language, read from each clip's key (`touch.<companion>.…:<lang>:…`). */
type SpeechDiskGroup = { agentId: string; lang: string; clips: number; bytes: number };

type Header = Omit<SpeechResult, "audio"> & { key: string };

export type SpeechDisk = ReturnType<typeof createSpeechDisk>;

export function createSpeechDisk(options: { dir: string; maxBytes: () => number }) {
  const { dir } = options;
  let made = false;
  const ensureDir = () => {
    if (made) return;
    privateDir(dir);
    made = true;
  };
  const fileFor = (key: string) => join(dir, createHash("sha1").update(key).digest("hex") + SUFFIX);
  // An older hub made the folder with the default mode: the owner's alone from now on.
  if (existsSync(dir)) privateDir(dir);
  // A write cut off by a crash or a quit leaves its temp file: gone at start (none can be in progress yet).
  try {
    for (const name of readdirSync(dir)) if (name.endsWith(".tmp") && name.includes(`${SUFFIX}.`)) unlinkSync(join(dir, name));
  } catch {
    // No folder yet: nothing to clean.
  }

  function has(key: string): boolean {
    try {
      return statSync(fileFor(key)).isFile();
    } catch {
      return false;
    }
  }

  function get(key: string): SpeechResult | null {
    const file = fileFor(key);
    let raw: Buffer;
    try {
      raw = readFileSync(file);
    } catch {
      return null;
    }
    try {
      const length = raw.readUInt32BE(0);
      const header = JSON.parse(raw.subarray(4, 4 + length).toString("utf8")) as Header;
      // A hash collision or a stray file: never play someone else's clip.
      if (header.key !== key) return null;
      const now = new Date();
      try {
        utimesSync(file, now, now);
      } catch {
        // Only affects which clip is evicted first.
      }
      const { key: _key, ...rest } = header;
      return { ...rest, audio: raw.subarray(4 + length) };
    } catch {
      // A torn or foreign file: drop it, it gets rendered again.
      try {
        unlinkSync(file);
      } catch {
        // already gone
      }
      return null;
    }
  }

  /** Every clip with its size and last use, oldest first. */
  function list(): { file: string; bytes: number; usedAt: number }[] {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return [];
    }
    const out: { file: string; bytes: number; usedAt: number }[] = [];
    for (const name of names) {
      if (!name.endsWith(SUFFIX)) continue;
      try {
        const st = statSync(join(dir, name));
        out.push({ file: join(dir, name), bytes: st.size, usedAt: st.mtimeMs });
      } catch {
        // removed meanwhile
      }
    }
    return out.sort((a, b) => a.usedAt - b.usedAt);
  }

  function usedBytes(): number {
    return list().reduce((sum, clip) => sum + clip.bytes, 0);
  }

  /** Remove the least recently used clips until the folder fits its bound. Returns how many went. */
  function evict(): number {
    const max = options.maxBytes();
    const clips = list();
    let total = clips.reduce((sum, clip) => sum + clip.bytes, 0);
    let removed = 0;
    for (const clip of clips) {
      if (total <= max) break;
      try {
        unlinkSync(clip.file);
        total -= clip.bytes;
        removed += 1;
      } catch {
        // skip
      }
    }
    return removed;
  }

  function put(key: string, result: SpeechResult): boolean {
    try {
      ensureDir();
      const { audio, ...rest } = result;
      const header = Buffer.from(JSON.stringify({ ...rest, key } satisfies Header), "utf8");
      const length = Buffer.alloc(4);
      length.writeUInt32BE(header.length, 0);
      const file = fileFor(key);
      // Write then rename, so a reader never sees half a clip.
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, Buffer.concat([length, header, audio]));
      renameSync(temp, file);
      evict();
      return true;
    } catch {
      return false;
    }
  }

  /** The key a clip was saved under, from the start of its header; null for a torn file. */
  function keyOf(file: string): string | null {
    let fd: number | null = null;
    try {
      fd = openSync(file, "r");
      const head = Buffer.alloc(1024);
      const read = readSync(fd, head, 0, head.length, 0);
      if (read < 4) return null;
      const length = head.readUInt32BE(0);
      // A header is a few hundred bytes; anything past this is a corrupt file, not one to read.
      if (length > MAX_HEADER_BYTES) return null;
      const json = length + 4 <= read ? head.subarray(4, 4 + length) : (() => {
        const full = Buffer.alloc(length);
        readSync(fd!, full, 0, length, 4);
        return full;
      })();
      const key = (JSON.parse(json.toString("utf8")) as Partial<Header>).key;
      return typeof key === "string" ? key : null;
    } catch {
      return null;
    } finally {
      if (fd !== null) closeSync(fd);
    }
  }

  /** How many clips are saved, their bytes, the bound, and the split by companion and language. */
  function stats(): { clips: number; bytes: number; maxBytes: number; groups: SpeechDiskGroup[] } {
    const clips = list();
    const groups = new Map<string, SpeechDiskGroup>();
    for (const clip of clips) {
      const key = keyOf(clip.file) ?? "";
      const [id = "", lang = "?"] = key.split(":");
      const agentId = id.startsWith("touch.") ? (id.split(".")[1] ?? "?") : "?";
      const name = `${agentId}:${lang}`;
      const group = groups.get(name) ?? { agentId, lang, clips: 0, bytes: 0 };
      group.clips += 1;
      group.bytes += clip.bytes;
      groups.set(name, group);
    }
    return {
      clips: clips.length,
      bytes: clips.reduce((sum, clip) => sum + clip.bytes, 0),
      maxBytes: options.maxBytes(),
      groups: [...groups.values()].sort((a, b) => a.agentId.localeCompare(b.agentId) || a.lang.localeCompare(b.lang)),
    };
  }

  /** Remove every saved clip. Only this cache's own files in its folder; nothing else. Returns how many went. */
  function clear(): number {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return 0;
    }
    let removed = 0;
    for (const name of names) {
      if (!OWN_FILE.test(name)) continue;
      try {
        unlinkSync(join(dir, name));
        if (name.endsWith(SUFFIX)) removed += 1;
      } catch {
        // already gone
      }
    }
    return removed;
  }

  return { has, get, put, evict, usedBytes, stats, clear, maxBytes: options.maxBytes };
}
