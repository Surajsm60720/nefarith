import { useEffect, useSyncExternalStore } from "react";
import type { CastAgent } from "./cast.ts";
import { glowFor } from "./presenceMark.ts";

/**
 * Her face as a small still for the name chip, the cast menu and the chat header, as the iPhone's
 * `Face` shows it: made here, from her own model (stagePortrait.ts), and kept on this device only
 * (localStorage), never sent anywhere or saved in the repository. Until it's made (or if her model
 * isn't there), her initial on a disc in her colour stands in.
 *
 * Faces are made one at a time, a few seconds after the page asks, when the browser is idle, so
 * they never compete with her stage loading. A face is made again when her model changes.
 */

const KEY = "nef.face.v1.";
const SIZE = 128;
const START_AFTER_MS = 2500;

type Stored = { model: string; png: string };

const faces = new Map<string, string>();
const failed = new Set<string>();
const wanted: string[] = [];
const listeners = new Set<() => void>();
let running = false;
let checked = false;

function read(agentId: string): Stored | null {
  try {
    const raw = localStorage.getItem(KEY + agentId);
    const parsed = raw ? (JSON.parse(raw) as Partial<Stored>) : null;
    return parsed && typeof parsed.png === "string" && parsed.png.startsWith("data:image/png") && typeof parsed.model === "string"
      ? { model: parsed.model, png: parsed.png }
      : null;
  } catch {
    return null;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function idle(run: () => void) {
  const w = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number };
  if (w.requestIdleCallback) w.requestIdleCallback(run, { timeout: 4000 });
  else window.setTimeout(run, 200);
}

async function work() {
  if (running) return;
  running = true;
  try {
    const { castModels } = await import("./live2d/runtime.ts");
    const models = await castModels();
    // A face kept from an older model is made again.
    if (!checked) {
      checked = true;
      for (const [id] of faces) {
        const kept = read(id);
        const now = models.get(id)?.url;
        if (kept && now && kept.model !== now && !wanted.includes(id)) wanted.push(id);
      }
    }
    while (wanted.length) {
      const agentId = wanted.shift()!;
      if (!models.has(agentId)) {
        failed.add(agentId);
        continue;
      }
      if (document.hidden) {
        wanted.unshift(agentId);
        break;
      }
      await new Promise<void>((resolve) => idle(resolve));
      try {
        const { makePortrait } = await import("./stagePortrait.ts");
        const face = await makePortrait(agentId, SIZE, { sharesPage: true });
        faces.set(agentId, face.png);
        try {
          localStorage.setItem(KEY + agentId, JSON.stringify({ model: face.model, png: face.png } satisfies Stored));
        } catch {
          // Full or blocked: the face still shows until the page reloads.
        }
        listeners.forEach((listener) => listener());
      } catch {
        failed.add(agentId);
      }
    }
  } catch {
    // No models (none built, the hub away): her initial stays.
    wanted.forEach((id) => failed.add(id));
    wanted.length = 0;
  } finally {
    running = false;
  }
}

function want(agentId: string) {
  if (faces.has(agentId) && checked) return;
  if (!faces.has(agentId)) {
    const kept = read(agentId);
    if (kept) {
      faces.set(agentId, kept.png);
      listeners.forEach((listener) => listener());
    }
  }
  if (failed.has(agentId) || wanted.includes(agentId)) return;
  if (!faces.has(agentId)) wanted.push(agentId);
  window.setTimeout(() => void work(), START_AFTER_MS);
}

/** Her face's picture (a data URL), or null while there's none yet. */
export function useFace(agentId: string | null | undefined): string | null {
  useEffect(() => {
    if (agentId) want(agentId);
  }, [agentId]);
  return useSyncExternalStore(subscribe, () => (agentId ? (faces.get(agentId) ?? null) : null));
}

/** Her face on a disc lit in her colour; her initial until the face exists. Decorative: her name is beside it. */
export function Face({ agent, size = 28, className }: { agent: Pick<CastAgent, "id" | "displayName" | "accent">; size?: number; className?: string }) {
  const png = useFace(agent.id);
  const glow = glowFor(agent.id, agent.accent);
  return (
    <span
      className={className ? `face ${className}` : "face"}
      aria-hidden="true"
      style={{ width: size, height: size, ["--face-glow" as string]: glow, ["--face-accent" as string]: agent.accent }}
    >
      {png ? <img src={png} alt="" width={size} height={size} draggable={false} /> : <span className="face-initial">{agent.displayName.charAt(0)}</span>}
    </span>
  );
}
