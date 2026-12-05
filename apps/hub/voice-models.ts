import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { FastifyInstance } from "fastify";
import type { VoiceDesignRef } from "./delivery.ts";

/**
 * Which speech models are on this machine, read from the voice CLI
 * (`services/voice/models.py status --json`, the one list of models), so the web
 * Settings tab can show it. Read-only: downloads happen from the Mac app or
 * `npm run voices:download`.
 */

export type VoiceModelItem = {
  key: string;
  kind: "model" | "data";
  title: string;
  role: string;
  repo: string | null;
  state: "installed" | "partial" | "missing" | "different";
  reason: string | null;
  bytesDone: number;
  bytesTotal: number;
  packs: string[];
  check: { ok: boolean; at: string; loaded?: boolean; reason?: string | null } | null;
};

export type VoiceReferences = {
  path: string;
  exact: boolean;
  present: number;
  expected: number;
  missing: string[];
};

export type VoiceModelsReport =
  | {
      available: true;
      root: string;
      diskFree: number | null;
      items: VoiceModelItem[];
      references: VoiceReferences;
      command: string;
      checkedAt: string;
    }
  | { available: false; reason: string; command: string; setup: string; checkedAt: string };

export const DOWNLOAD_COMMAND = "npm run voices:download -- --pack expressive";
export const SETUP_COMMAND = "python3.11 -m venv tmp/kokoro/venv && tmp/kokoro/venv/bin/pip install -r services/voice/requirements.lock";

/** Runs the CLI and returns its stdout. Injected in tests. */
export type StatusRunner = (python: string, args: string[], stdin: string) => Promise<string>;

/** The voice venv's Python: $NEF_KOKORO_HOME/venv, then <repo>/tmp/kokoro/venv. */
export function voicePython(root: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env.NEF_VOICE_PYTHON?.trim();
  if (explicit) return existsSync(explicit) ? explicit : null;
  const home = env.NEF_KOKORO_HOME?.trim();
  const candidates = [home ? resolve(home, "venv/bin/python") : null, resolve(root, "tmp/kokoro/venv/bin/python")];
  return candidates.find((path): path is string => !!path && existsSync(path)) ?? null;
}

const runStatus: StatusRunner = (python, args, stdin) =>
  new Promise((done, fail) => {
    const child = execFile(python, args, { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout) =>
      error ? fail(error) : done(stdout),
    );
    child.stdin?.end(stdin);
  });

/** Keep what the page needs from the CLI's JSON; anything malformed is an error. */
export function parseStatus(raw: string): Omit<Extract<VoiceModelsReport, { available: true }>, "available" | "command" | "checkedAt"> {
  const data = JSON.parse(raw) as Record<string, unknown>;
  if (!data || !Array.isArray(data.items) || typeof data.root !== "string") throw new Error("Unexpected status output");
  const items = (data.items as Record<string, unknown>[]).map((item) => ({
    key: String(item.key),
    kind: item.kind === "data" ? ("data" as const) : ("model" as const),
    title: String(item.title ?? item.key),
    role: String(item.role ?? ""),
    repo: typeof item.repo === "string" ? item.repo : null,
    state: (["installed", "partial", "missing", "different"].includes(String(item.state)) ? item.state : "missing") as VoiceModelItem["state"],
    reason: typeof item.reason === "string" ? item.reason : null,
    bytesDone: Number(item.bytesDone) || 0,
    bytesTotal: Number(item.bytesTotal) || 0,
    packs: Array.isArray(item.packs) ? item.packs.map(String) : [],
    check: item.check && typeof item.check === "object" ? (item.check as VoiceModelItem["check"]) : null,
  }));
  const refs = (data.references ?? {}) as Record<string, unknown>;
  return {
    root: data.root,
    diskFree: typeof data.diskFree === "number" ? data.diskFree : null,
    items,
    references: {
      path: String(refs.path ?? ""),
      exact: refs.exact === true,
      present: Number(refs.present) || 0,
      expected: Number(refs.expected) || 0,
      missing: Array.isArray(refs.missing) ? refs.missing.map(String) : [],
    },
  };
}

export function createVoiceModels(options: {
  root: string;
  designs: () => VoiceDesignRef[];
  env?: NodeJS.ProcessEnv;
  run?: StatusRunner;
  ttlMs?: number;
  now?: () => number;
}) {
  const run = options.run ?? runStatus;
  const ttlMs = options.ttlMs ?? 30_000;
  const now = options.now ?? Date.now;
  let cached: { at: number; report: VoiceModelsReport } | null = null;
  let pending: Promise<VoiceModelsReport> | null = null;

  async function read(): Promise<VoiceModelsReport> {
    const checkedAt = new Date(now()).toISOString();
    const python = voicePython(options.root, options.env);
    if (!python) {
      return { available: false, reason: "The voice environment isn't set up on the hub's machine.", command: DOWNLOAD_COMMAND, setup: SETUP_COMMAND, checkedAt };
    }
    const script = resolve(options.root, "services/voice/models.py");
    const designs = options.designs().map((d) => ({ key: d.key, description: d.description, pitchHz: d.pitchHz }));
    try {
      const out = await run(python, ["-I", script, "status", "--json", "--no-hub", "--designs", "-"], JSON.stringify(designs));
      return { available: true, ...parseStatus(out), command: DOWNLOAD_COMMAND, checkedAt };
    } catch (error) {
      const detail = error instanceof Error ? error.message.split("\n")[0] : String(error);
      return { available: false, reason: `Couldn't read the voice files (${detail}).`, command: DOWNLOAD_COMMAND, setup: SETUP_COMMAND, checkedAt };
    }
  }

  return {
    /** Cached for `ttlMs`; `refresh` reads again. Concurrent callers share one run. */
    async get(refresh = false): Promise<VoiceModelsReport> {
      if (!refresh && cached && now() - cached.at < ttlMs) return cached.report;
      if (!pending) {
        pending = read().finally(() => {
          pending = null;
        });
      }
      const report = await pending;
      cached = { at: now(), report };
      return report;
    },
  };
}

export type VoiceModels = ReturnType<typeof createVoiceModels>;

export function registerVoiceModelRoutes(app: FastifyInstance, deps: { models: VoiceModels; designs: () => VoiceDesignRef[] }) {
  app.get("/api/voice/models", async (request) => {
    const query = (request.query ?? {}) as Record<string, unknown>;
    return deps.models.get(query.refresh === "1" || query.refresh === "true");
  });

  // Each companion's voice description and pitch, so the voice CLI can check that
  // her saved voice reference is the one the server will use.
  app.get("/api/voice/designs", async () => ({ designs: deps.designs() }));
}
