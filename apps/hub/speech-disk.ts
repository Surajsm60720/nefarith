import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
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

type Header = Omit<SpeechResult, "audio"> & { key: string };

export type SpeechDisk = ReturnType<typeof createSpeechDisk>;

export function createSpeechDisk(options: { dir: string; maxBytes: () => number }) {
  const { dir } = options;
  let made = false;
  const ensureDir = () => {
    if (made) return;
    mkdirSync(dir, { recursive: true });
    made = true;
  };
  const fileFor = (key: string) => join(dir, createHash("sha1").update(key).digest("hex") + SUFFIX);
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

  return { has, get, put, evict, usedBytes, maxBytes: options.maxBytes };
}
