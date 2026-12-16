/**
 * The cast check, kept apart from the Live2D runtime so the page can ask it
 * (and ask again while the hub is down) without loading the runtime's chunk.
 */

export const LIVE2D_ROOT = "/live2d/";
export const CORE_URL = `${LIVE2D_ROOT}vendor/core/live2dcubismcore.min.js`;
export const CAST_INDEX = `${LIVE2D_ROOT}build/index.json`;

/** Parse the cast index: the companion ids that have a 2D model. Anything malformed means none. */
export function parseCastIndex(body: unknown): Set<string> {
  const agents = (body as { agents?: unknown } | null)?.agents;
  return new Set(Array.isArray(agents) ? agents.filter((id): id is string => typeof id === "string" && /^[a-z0-9_-]+$/.test(id)) : []);
}

/** One companion's 2D model: where it is and which rig profile drives it. */
export type CastModel = { url: string; rig: string };

/**
 * The per-companion models in the cast index. A companion is listed only with
 * a model URL and a rig id; paths must stay inside the Live2D folder.
 */
export function parseCastModels(body: unknown): Map<string, CastModel> {
  const out = new Map<string, CastModel>();
  const ids = parseCastIndex(body);
  const models = (body as { models?: Record<string, unknown> } | null)?.models ?? {};
  for (const id of ids) {
    const entry = models[id] as Partial<CastModel> | undefined;
    const url = typeof entry?.url === "string" && /^[^/\\]/.test(entry.url) && !entry.url.split("/").includes("..") ? entry.url : null;
    if (!url || typeof entry?.rig !== "string") continue;
    out.set(id, { url: `${LIVE2D_ROOT}${url}`, rig: entry.rig });
  }
  return out;
}

/**
 * Which companions have a 2D model: reads build/index.json (a missing file may
 * come back as the app's HTML, so it must parse) and checks the Core is served.
 * Throws when the hub can't be reached (no answer, or a 5xx from a proxy in
 * front of it), so the check is tried again rather than taken as "none built",
 * and on a 401/403, which isn't tried again.
 */
export async function live2dCast(): Promise<Set<string>> {
  const res = await fetch(CAST_INDEX, { cache: "no-store" });
  // Not linked or not allowed isn't "none built": the stage stays empty rather than saying so.
  if (res.status === 401 || res.status === 403 || res.status >= 500) throw Object.assign(new Error(`${res.status} for ${CAST_INDEX}`), { status: res.status });
  if (!res.ok) return new Set();
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return new Set();
  }
  const ids = new Set(parseCastModels(body).keys());
  if (!ids.size) return ids;
  const core = await fetch(CORE_URL, { method: "HEAD", cache: "no-store" });
  if (core.status >= 500) throw Object.assign(new Error(`${core.status} for ${CORE_URL}`), { status: core.status });
  return core.ok && !/text\/html/.test(core.headers.get("content-type") ?? "") ? ids : new Set();
}
