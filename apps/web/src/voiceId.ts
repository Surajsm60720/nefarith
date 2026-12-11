/**
 * Settings › Your voice in a browser: the voices she knows (the hub's /api/voice-id) and reading lines
 * out loud to set one up. Mirrors the Mac app's Settings › Your Voice & Lock (YourVoicePane.swift):
 * the same lines, the same steps. Recordings from here count as the `browser` kind of device.
 */

/** A line to read out loud; a Japanese one carries its romaji (`reading`), shown under it. */
export type Line = { text: string; reading?: string };

/**
 * The lines the owner reads: three in English and three in Japanese, about four seconds each, so she knows
 * their voice in both (a voice scores lower across languages). Keep in step with the Mac pane's ownerLines.
 */
export const OWNER_LINES: readonly Line[] = [
  { text: "Morning. Could you check what's on my calendar today?" },
  { text: "今日はちょっと疲れたけど、まあ大丈夫。", reading: "Kyō wa chotto tsukareta kedo, mā daijōbu." },
  { text: "Remind me to call the bank at four this afternoon." },
  { text: "明日の朝、七時に起こしてくれる？", reading: "Ashita no asa, shichiji ni okoshite kureru?" },
  { text: "That's not what I meant. Let me say it another way." },
  { text: "静かな音楽をかけて。メールを書いてるから。", reading: "Shizuka na ongaku o kakete. Mēru o kaiteru kara." },
];

/** Someone else: two in each language; they can skip the ones in a language they won't use. */
export const GUEST_LINES: readonly Line[] = [
  { text: "Hi. Could you tell me what the weather's like today?" },
  { text: "はじめまして。今日はちょっと遊びに来ました。", reading: "Hajimemashite. Kyō wa chotto asobi ni kimashita." },
  { text: "I'm just visiting. What were you two talking about?" },
  { text: "お邪魔しています。何の話をしていたんですか？", reading: "Ojama shite imasu. Nan no hanashi o shite itan desu ka?" },
];

/** More of the owner's voice from this device: two of each, not the first ones read. Same as the Mac pane's moreLines. */
export const MORE_LINES: readonly Line[] = [
  { text: "Play something quiet while I finish this email." },
  { text: "今夜は何を食べようかな。", reading: "Kon'ya wa nani o tabeyō ka na." },
  { text: "Can you turn it down a little? It's too loud." },
  { text: "それ、あとでもう一回教えて。", reading: "Sore, ato de mō ikkai oshiete." },
];

/** Longest a line may take; most end sooner, on a pause. */
export const LINE_SECONDS = 7;
/** The hub refuses less speech than this anyway. */
export const MIN_LINE_SECONDS = 2.5;

export type DeviceKind = "mac" | "iphone" | "browser";

export type VoiceProfile = {
  id: number;
  name: string;
  role: "owner" | "guest";
  samples: Record<DeviceKind, number>;
  updated: string;
};

export type VoiceIdView = {
  /** Someone's voice is set up, so turns are checked. */
  enabled: boolean;
  model: { status: string; ready: boolean };
  profiles: VoiceProfile[];
  session: { kind: string; deviceKind: DeviceKind };
};

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0);
const isKind = (value: unknown): value is DeviceKind => value === "mac" || value === "iphone" || value === "browser";

export function readProfile(raw: unknown): VoiceProfile | null {
  const r = record(raw);
  if (!r || typeof r.id !== "number" || typeof r.name !== "string") return null;
  const s = record(r.samples) ?? {};
  return {
    id: r.id,
    name: r.name,
    role: r.role === "owner" ? "owner" : "guest",
    samples: { mac: count(s.mac), iphone: count(s.iphone), browser: count(s.browser) },
    updated: typeof r.updated === "string" ? r.updated : "",
  };
}

export function readVoiceId(raw: unknown): VoiceIdView | null {
  const r = record(raw);
  if (!r) return null;
  const model = record(r.model) ?? {};
  const session = record(r.session) ?? {};
  return {
    enabled: r.enabled === true,
    model: { status: typeof model.status === "string" ? model.status : "unknown", ready: model.ready === true },
    profiles: (Array.isArray(r.profiles) ? r.profiles : []).flatMap((p) => readProfile(p) ?? []),
    session: { kind: typeof session.kind === "string" ? session.kind : "local", deviceKind: isKind(session.deviceKind) ? session.deviceKind : "browser" },
  };
}

const KIND_NAMES: Record<DeviceKind, string> = { mac: "Mac", iphone: "iPhone", browser: "Browser" };

/** "Recordings: Mac 5 · Browser 3", leaving out kinds with none; "No recordings yet" when empty. */
export function samplesText(profile: VoiceProfile): string {
  const parts = (["mac", "iphone", "browser"] as const).filter((kind) => profile.samples[kind] > 0).map((kind) => `${KIND_NAMES[kind]} ${profile.samples[kind]}`);
  return parts.length ? `Recordings: ${parts.join(" · ")}` : "No recordings yet";
}

/** Why recording can't work right now (the voice model), or null. */
export function modelProblem(model: VoiceIdView["model"]): string | null {
  if (model.ready) return null;
  if (model.status === "loading") return "The voice model is loading. Recording works once it's ready.";
  if (model.status === "unknown") return null;
  return "The voice model isn't running. Start Voices on the Mac that runs the hub.";
}

// ---------- Reading lines ----------

export type EnrolWho = { kind: "owner" } | { kind: "guest"; name: string } | { kind: "more"; profileId: number; name: string };

export type LineResult = { kind: "kept" } | { kind: "too-short"; note: string } | { kind: "skipped" };

export type Enrolment = {
  who: EnrolWho;
  lines: readonly Line[];
  index: number;
  results: (LineResult | null)[];
  /** Known once the first line is kept: the rest go to the same voice. */
  profileId: number | null;
};

export function startEnrolment(who: EnrolWho): Enrolment {
  const lines = who.kind === "owner" ? OWNER_LINES : who.kind === "guest" ? GUEST_LINES : MORE_LINES;
  return { who, lines, index: 0, results: lines.map(() => null), profileId: who.kind === "more" ? who.profileId : null };
}

export const enrolmentDone = (e: Enrolment) => e.index >= e.lines.length;
export const keptCount = (e: Enrolment) => e.results.filter((r) => r?.kind === "kept").length;
export const currentLine = (e: Enrolment) => e.lines[Math.min(e.index, e.lines.length - 1)]!;
export const lastResult = (e: Enrolment): LineResult | null => (e.index < e.results.length ? (e.results[e.index] ?? null) : null);

/** Who the next recording is for, as the hub's `x-nef-profile` (URL-encoded). */
export function enrolmentTarget(e: Enrolment): string {
  if (e.profileId !== null) return String(e.profileId);
  if (e.who.kind === "owner") return "new-owner";
  if (e.who.kind === "guest") return encodeURIComponent(`new-guest:${e.who.name}`);
  return String(e.who.profileId);
}

/** The hub kept the line: on to the next. */
export function lineKept(e: Enrolment, profileId: number): Enrolment {
  if (enrolmentDone(e)) return e;
  const results = [...e.results];
  results[e.index] = { kind: "kept" };
  return { ...e, results, index: e.index + 1, profileId };
}

/** Too short, or nothing heard: the same line again. */
export function lineTooShort(e: Enrolment, note: string): Enrolment {
  if (enrolmentDone(e)) return e;
  const results = [...e.results];
  results[e.index] = { kind: "too-short", note };
  return { ...e, results };
}

/** Guests may skip a line in a language they won't use, as long as one line is kept in the end. */
export function lineSkipped(e: Enrolment): Enrolment {
  if (enrolmentDone(e) || e.who.kind !== "guest") return e;
  const results = [...e.results];
  results[e.index] = { kind: "skipped" };
  return { ...e, results, index: e.index + 1 };
}

/** Can this line be skipped? A guest's, unless skipping it would leave nothing kept. */
export function canSkip(e: Enrolment): boolean {
  if (e.who.kind !== "guest" || enrolmentDone(e)) return false;
  const left = e.lines.length - e.index - 1;
  return keptCount(e) > 0 || left > 0;
}

/** The heading over the line being read. */
export function enrolmentHeader(e: Enrolment): string {
  if (enrolmentDone(e)) return e.who.kind === "guest" ? `${e.who.name}'s voice` : "Your voice";
  return `Line ${e.index + 1} of ${e.lines.length}`;
}

export function doneText(who: EnrolWho): string {
  if (who.kind === "owner") return "Done. She'll know it's you.";
  if (who.kind === "guest") return `Done. She'll know ${who.name}.`;
  return "Added. She'll know you a little better.";
}

/** What the hub made of one recording. */
export type SampleResult =
  | { kind: "kept"; profileId: number }
  | { kind: "too-short"; note: string }
  | { kind: "unlock" }
  | { kind: "owner-exists" }
  | { kind: "not-ready"; text: string }
  | { kind: "failed"; text: string };

export function sampleResultFrom(status: number, body: unknown): SampleResult {
  const b = record(body) ?? {};
  const quality = record(b.quality);
  const reason = typeof b.reason === "string" ? b.reason : "";
  if (status === 200 && typeof b.profileId === "number") return { kind: "kept", profileId: b.profileId };
  if (status === 422) return { kind: "too-short", note: typeof quality?.note === "string" && quality.note ? quality.note : "That was too short. Read the whole line." };
  if (status === 423) return { kind: "unlock" };
  if (status === 409 && reason === "owner-exists") return { kind: "owner-exists" };
  if (status === 503 || reason === "loading" || reason === "down") {
    return { kind: "not-ready", text: reason === "loading" ? "The voice model is loading. Try again in a minute." : "The voice model isn't running. Start Voices on the Mac that runs the hub." };
  }
  if (status === 0) return { kind: "failed", text: "Can't reach the hub. Check it's running, then try again." };
  return { kind: "failed", text: typeof b.error === "string" && b.error ? b.error : `That didn't save (${status}). Try again.` };
}

// ---------- Talking to the hub ----------

type Fetch = typeof fetch;

async function call(fetcher: Fetch, path: string, init?: RequestInit): Promise<{ status: number; body: unknown }> {
  try {
    const res = await fetcher(path, { cache: "no-store", credentials: "same-origin", ...init });
    return { status: res.status, body: res.status === 204 ? {} : await res.json().catch(() => ({})) };
  } catch {
    return { status: 0, body: {} };
  }
}

export function voiceApi(fetcher: Fetch = (...args) => fetch(...args)) {
  return {
    async load(): Promise<VoiceIdView | null> {
      const { status, body } = await call(fetcher, "/api/voice-id");
      return status === 200 ? readVoiceId(body) : null;
    },
    /** One line's recording, as this browser's. */
    async sample(wav: Blob, target: string): Promise<SampleResult> {
      const { status, body } = await call(fetcher, "/api/voice-id/samples", {
        method: "POST",
        headers: { "content-type": "audio/wav", "x-nef-profile": target, "x-nef-device-kind": "browser" },
        body: wav,
      });
      return sampleResultFrom(status, body);
    },
    async rename(id: number, name: string): Promise<{ status: number }> {
      return call(fetcher, `/api/voice-id/profiles/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
    },
    async remove(id: number): Promise<{ status: number }> {
      return call(fetcher, `/api/voice-id/profiles/${id}`, { method: "DELETE" });
    },
    async removeAll(): Promise<{ status: number }> {
      return call(fetcher, "/api/voice-id", { method: "DELETE" });
    },
  };
}
