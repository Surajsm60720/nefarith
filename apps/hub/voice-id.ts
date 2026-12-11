import type { DatabaseSync } from "node:sqlite";
import type { Config } from "./config.ts";

/**
 * Knowing the owner's voice (docs/apps/ARCHITECTURE.md, "Knowing your voice, the lock, and interrupting").
 *
 * Voice profiles are people: exactly one owner, any number of named guests. Each has samples: one
 * speaker embedding per recording (from the voice server's /v1/audio/embed), tagged with the kind of
 * device that recorded it, since a phone's mic and the Mac's sound different. Embeddings are
 * biometric data: they stay in this table, are never logged, never sent anywhere but back to
 * this hub, and "Delete all voice data" removes every row.
 *
 * Voice is a convenience, not a lock: a recording or a voice clone can pass for the owner. It sets
 * her tone, and it counts toward an unlock only with a fresh spoken phrase (lock.ts).
 */

export const DEVICE_KINDS = ["mac", "iphone", "browser"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];
export const PROFILE_ROLES = ["owner", "guest"] as const;
export type ProfileRole = (typeof PROFILE_ROLES)[number];

/**
 * Every threshold in one place, to recheck once the owner has enrolled their
 * own voice: cosine similarity of L2-normalised CAM++ embeddings (3D-Speaker zh-en), set from the
 * 11 Dec bake-off (EN LibriSpeech, JA Common Voice; tmp/speaker-bench). At 0.52 with ≥1.5 s of speech: owner
 * misses 0–5% (EN–JA), strangers let in under 1%. English-to-Japanese costs about 0.15, so enrol both.
 */
export const VOICE_THRESHOLDS = {
  /** A profile's score at or above this, best by `margin`, is that owner. */
  ownerAccept: 0.52,
  /** A named guest needs this much. */
  guestAccept: 0.55,
  /** The best match is at least this far ahead of the next profile, or it's unsure. */
  margin: 0.05,
  /** Best score under this, with an owner enrolled: a voice we don't know (formal tone). Between this and accept: unsure. */
  rejectBelow: 0.35,
  /** Clips with less speech than this are unsure, whatever they score. */
  minSpeechSeconds: 1.5,
  /** An enrolment recording needs this much speech. */
  enrollSpeechSeconds: 2.5,
  /** A verified owner turn this sure may become a sample (only on a passcode-unlocked device). */
  adaptAbove: 0.65,
} as const;

/** How long an owner (or guest) verified by voice carries to the next unsure turns on the same device. */
export const STICKY_MS = 3 * 60_000;
/** Samples per profile and device kind. Adapted ones beyond `ADAPT_CAP` drop the lowest scoring first. */
export const SAMPLE_CAP = 12;
export const ADAPT_CAP = 5;
/** How long a turn waits for the embedding after its transcript is ready. */
export const EMBED_GRACE_MS = 400;

export type Profile = { id: number; name: string; role: ProfileRole; created_at: string; updated_at: string };
export type Sample = {
  id: number;
  profile_id: number;
  device_kind: DeviceKind;
  embedding: Float32Array;
  model: string;
  seconds: number;
  source: "enrolled" | "adapted";
  score: number | null;
  created_at: string;
};

export type Embedding = { embedding: Float32Array; dim: number; model: string; seconds: number; speechSeconds: number };

/** Who spoke, as the hub decided it. `unsure` gets no tone line; formal only on `guest` or `unknown`. */
export type VoiceVerdict =
  | { kind: "owner"; profileId: number; name: string; score: number; carried?: boolean }
  | { kind: "guest"; profileId: number; name: string; score: number; carried?: boolean }
  | { kind: "unknown"; score: number }
  | { kind: "unsure"; score: number | null; why: "short" | "band" | "no-embedding" | "not-enrolled" };

export function isDeviceKind(value: unknown): value is DeviceKind {
  return typeof value === "string" && (DEVICE_KINDS as readonly string[]).includes(value);
}

const toBlob = (vector: Float32Array) => new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
const fromBlob = (blob: Uint8Array) => {
  const copy = new Uint8Array(blob);
  return new Float32Array(copy.buffer, 0, Math.floor(copy.byteLength / 4));
};

export function createVoiceIdStore(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS voice_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner', 'guest')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS voice_profiles_one_owner ON voice_profiles(role) WHERE role = 'owner';
    CREATE TABLE IF NOT EXISTS voice_samples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id INTEGER NOT NULL REFERENCES voice_profiles(id) ON DELETE CASCADE,
      device_kind TEXT NOT NULL CHECK (device_kind IN ('mac', 'iphone', 'browser')),
      embedding BLOB NOT NULL,
      model TEXT NOT NULL,
      seconds REAL NOT NULL,
      source TEXT NOT NULL DEFAULT 'enrolled',
      score REAL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS voice_samples_profile ON voice_samples(profile_id, device_kind);
  `);
  const rowToSample = (row: Record<string, unknown>): Sample => ({
    ...(row as Omit<Sample, "embedding">),
    embedding: fromBlob(row.embedding as Uint8Array),
  });
  const touch = (id: number, now: string) => db.prepare(`UPDATE voice_profiles SET updated_at = ? WHERE id = ?`).run(now, id);

  return {
    profiles(): Profile[] {
      return db.prepare(`SELECT id, name, role, created_at, updated_at FROM voice_profiles ORDER BY role = 'owner' DESC, id`).all() as Profile[];
    },
    profile(id: number): Profile | undefined {
      return db.prepare(`SELECT id, name, role, created_at, updated_at FROM voice_profiles WHERE id = ?`).get(id) as Profile | undefined;
    },
    owner(): Profile | undefined {
      return db.prepare(`SELECT id, name, role, created_at, updated_at FROM voice_profiles WHERE role = 'owner'`).get() as Profile | undefined;
    },
    createProfile(name: string, role: ProfileRole, now: string): Profile {
      const result = db.prepare(`INSERT INTO voice_profiles (name, role, created_at, updated_at) VALUES (?, ?, ?, ?)`).run(name, role, now, now);
      return this.profile(Number(result.lastInsertRowid))!;
    },
    /** Renames, or changes the role. Making a guest the owner turns the current owner into a guest, in one go. */
    updateProfile(id: number, patch: { name?: string; role?: ProfileRole }, now: string): Profile | undefined {
      const current = this.profile(id);
      if (!current) return undefined;
      db.exec("BEGIN IMMEDIATE");
      try {
        if (patch.role === "owner" && current.role !== "owner") {
          db.prepare(`UPDATE voice_profiles SET role = 'guest', updated_at = ? WHERE role = 'owner'`).run(now);
        }
        db.prepare(`UPDATE voice_profiles SET name = ?, role = ?, updated_at = ? WHERE id = ?`).run(patch.name ?? current.name, patch.role ?? current.role, now, id);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return this.profile(id);
    },
    deleteProfile(id: number): boolean {
      db.prepare(`DELETE FROM voice_samples WHERE profile_id = ?`).run(id);
      return db.prepare(`DELETE FROM voice_profiles WHERE id = ?`).run(id).changes > 0;
    },
    /** Every profile and sample: "Delete all voice data". */
    deleteAll(): void {
      db.exec(`DELETE FROM voice_samples; DELETE FROM voice_profiles;`);
    },
    samples(profileId?: number): Sample[] {
      const rows = (profileId == null
        ? db.prepare(`SELECT * FROM voice_samples ORDER BY id`).all()
        : db.prepare(`SELECT * FROM voice_samples WHERE profile_id = ? ORDER BY id`).all(profileId)) as Record<string, unknown>[];
      return rows.map(rowToSample);
    },
    /** Sample counts per device kind, for the settings list. */
    counts(profileId: number): Record<DeviceKind, number> {
      const counts: Record<DeviceKind, number> = { mac: 0, iphone: 0, browser: 0 };
      const rows = db.prepare(`SELECT device_kind, COUNT(*) AS n FROM voice_samples WHERE profile_id = ? GROUP BY device_kind`).all(profileId) as { device_kind: DeviceKind; n: number }[];
      for (const row of rows) counts[row.device_kind] = row.n;
      return counts;
    },
    /**
     * Keeps a sample. Enrolled ones past SAMPLE_CAP for that device push out the oldest enrolled one;
     * adapted ones past ADAPT_CAP push out the lowest scoring adapted one (it may be the new one).
     */
    addSample(sample: { profileId: number; deviceKind: DeviceKind; embedding: Float32Array; model: string; seconds: number; source?: "enrolled" | "adapted"; score?: number | null }, now: string): void {
      const source = sample.source ?? "enrolled";
      db.prepare(`INSERT INTO voice_samples (profile_id, device_kind, embedding, model, seconds, source, score, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
        sample.profileId,
        sample.deviceKind,
        toBlob(sample.embedding),
        sample.model,
        sample.seconds,
        source,
        sample.score ?? null,
        now,
      );
      if (source === "adapted") {
        db.prepare(
          `DELETE FROM voice_samples WHERE id IN (
             SELECT id FROM voice_samples WHERE profile_id = ? AND device_kind = ? AND source = 'adapted'
             ORDER BY score DESC, id DESC LIMIT -1 OFFSET ?)`,
        ).run(sample.profileId, sample.deviceKind, ADAPT_CAP);
      } else {
        db.prepare(
          `DELETE FROM voice_samples WHERE id IN (
             SELECT id FROM voice_samples WHERE profile_id = ? AND device_kind = ? AND source = 'enrolled'
             ORDER BY id DESC LIMIT -1 OFFSET ?)`,
        ).run(sample.profileId, sample.deviceKind, SAMPLE_CAP);
      }
      touch(sample.profileId, now);
    },
  };
}

export type VoiceIdStore = ReturnType<typeof createVoiceIdStore>;

export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || !a.length) return Number.NaN;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : Number.NaN;
}

/**
 * One profile's score for an embedding: the mean of its best match and its average match, over the
 * samples from the same kind of device when it has any (a phone mic matches phone samples best), else all.
 * Samples from another embedding model don't count. Null when nothing compares.
 */
export function profileScore(embedding: Embedding, samples: Sample[], deviceKind: DeviceKind): number | null {
  const comparable = samples.filter((sample) => sample.model === embedding.model && sample.embedding.length === embedding.embedding.length);
  const same = comparable.filter((sample) => sample.device_kind === deviceKind);
  const pool = same.length ? same : comparable;
  const scores = pool.map((sample) => cosine(embedding.embedding, sample.embedding)).filter((score) => Number.isFinite(score));
  if (!scores.length) return null;
  const max = Math.max(...scores);
  const mean = scores.reduce((sum, score) => sum + score, 0) / scores.length;
  return (max + mean) / 2;
}

/** Who this embedding is, from the profiles' samples. Pure: thresholds are passed in (tests) or the defaults. */
export function identify(
  embedding: Embedding | null,
  profiles: Profile[],
  samplesOf: (profileId: number) => Sample[],
  deviceKind: DeviceKind,
  thresholds: typeof VOICE_THRESHOLDS = VOICE_THRESHOLDS,
): VoiceVerdict {
  if (!embedding) return { kind: "unsure", score: null, why: "no-embedding" };
  const scored = profiles
    .map((profile) => ({ profile, score: profileScore(embedding, samplesOf(profile.id), deviceKind) }))
    .filter((entry): entry is { profile: Profile; score: number } => entry.score != null)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return { kind: "unsure", score: null, why: "not-enrolled" };
  const [best, second] = scored as [{ profile: Profile; score: number }, { profile: Profile; score: number } | undefined];
  if (embedding.speechSeconds < thresholds.minSpeechSeconds) return { kind: "unsure", score: best.score, why: "short" };
  const clear = !second || best.score - second.score >= thresholds.margin;
  const accept = best.profile.role === "owner" ? thresholds.ownerAccept : thresholds.guestAccept;
  if (best.score >= accept && clear) {
    return { kind: best.profile.role, profileId: best.profile.id, name: best.profile.name, score: best.score };
  }
  // A confident non-match needs someone to not match: an owner enrolled.
  const ownerEnrolled = scored.some((entry) => entry.profile.role === "owner");
  if (ownerEnrolled && best.score < thresholds.rejectBelow) return { kind: "unknown", score: best.score };
  return { kind: "unsure", score: best.score, why: "band" };
}

/**
 * Per device session: a voice verified as the owner (or a named guest) carries over to the following
 * unsure turns for STICKY_MS from when it was last verified (carried turns don't extend it). A confident
 * non-match, or a different verified person, replaces it at once.
 */
export function createIdentityTracker(now: () => number = Date.now) {
  const sticky = new Map<string, { verdict: Extract<VoiceVerdict, { kind: "owner" | "guest" }>; at: number }>();
  return {
    settle(sessionKey: string, verdict: VoiceVerdict): VoiceVerdict {
      const at = now();
      if (verdict.kind === "owner" || verdict.kind === "guest") {
        sticky.set(sessionKey, { verdict, at });
        return verdict;
      }
      if (verdict.kind === "unknown") {
        sticky.delete(sessionKey);
        return verdict;
      }
      const held = sticky.get(sessionKey);
      if (held && at - held.at <= STICKY_MS) return { ...held.verdict, carried: true };
      if (held) sticky.delete(sessionKey);
      return verdict;
    },
    forget(sessionKey?: string) {
      if (sessionKey) sticky.delete(sessionKey);
      else sticky.clear();
    },
  };
}

export type IdentityTracker = ReturnType<typeof createIdentityTracker>;

export class EmbedError extends Error {
  constructor(
    readonly status: number,
    readonly reason: "loading" | "down" | "bad-audio" | "failed",
    message: string,
  ) {
    super(message);
  }
}

/** Speaker embeddings from the local voice server (services/voice: POST /v1/audio/embed). */
export function createEmbedder(cfg: Pick<Config, "kokoroUrl">, timeoutMs = 15_000) {
  const base = cfg.kokoroUrl.replace(/\/$/, "");
  let status: "ready" | "loading" | "down" | "unknown" = "unknown";
  return {
    status: () => status,
    async embed(wav: Buffer, signal?: AbortSignal): Promise<Embedding> {
      let res: Response;
      try {
        res = await fetch(`${base}/v1/audio/embed`, {
          method: "POST",
          headers: { "content-type": "audio/wav" },
          body: new Uint8Array(wav),
          signal: signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs),
        });
      } catch {
        status = "down";
        throw new EmbedError(503, "down", "The voice server isn't running");
      }
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.status === 503) {
        status = "loading";
        throw new EmbedError(503, "loading", "Voice recognition is still loading");
      }
      if (res.status === 400 || res.status === 413) throw new EmbedError(400, "bad-audio", typeof body.error === "string" ? body.error : "Bad audio");
      if (!res.ok) throw new EmbedError(502, "failed", `Voice recognition failed: status ${res.status}`);
      const vector = Array.isArray(body.embedding) ? body.embedding.filter((value): value is number => typeof value === "number") : [];
      if (!vector.length) throw new EmbedError(502, "failed", "Voice recognition sent no embedding");
      status = "ready";
      return {
        embedding: Float32Array.from(vector),
        dim: vector.length,
        model: typeof body.model === "string" ? body.model : "unknown",
        seconds: typeof body.seconds === "number" ? body.seconds : 0,
        speechSeconds: typeof body.speech_seconds === "number" ? body.speech_seconds : typeof body.seconds === "number" ? body.seconds : 0,
      };
    },
  };
}

export type Embedder = Pick<ReturnType<typeof createEmbedder>, "embed"> & { status?: () => "ready" | "loading" | "down" | "unknown" };

/**
 * The embedding for a turn, waited for at most `graceMs` past `ready` (the transcript): null when it
 * failed or came too late, and the turn goes on as unsure.
 */
export async function embeddingWithin(pending: Promise<Embedding>, ready: Promise<unknown>, graceMs = EMBED_GRACE_MS): Promise<Embedding | null> {
  const settled = pending.then(
    (value) => value,
    () => null,
  );
  await ready.catch(() => undefined);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((done) => {
    timer = setTimeout(() => done(null), graceMs);
  });
  try {
    return await Promise.race([settled, late]);
  } finally {
    clearTimeout(timer);
  }
}
