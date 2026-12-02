import { useEffect, useState } from "react";

/** Which renderer shows the cast: VRM ("3d") or Live2D's Haru recoloured per companion ("2d"). */
export type StageRenderer = "3d" | "2d";

/** Companions whose 2D model was built (`npm run live2d:rigs`), or null while that's being checked. */
export type Live2DCast = ReadonlySet<string> | null;

// One choice for the whole cast. The key predates the cast-wide switch (it was Nef's alone).
const KEY = "nef.renderer";

export function hasLive2D(agentId: string | null | undefined, cast: Live2DCast): boolean {
  return Boolean(agentId && cast?.has(agentId));
}

export function readRenderer(): StageRenderer {
  try {
    return localStorage.getItem(KEY) === "2d" ? "2d" : "3d";
  } catch {
    return "3d";
  }
}

export function saveRenderer(next: StageRenderer) {
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Private windows can refuse storage; the choice just won't be remembered.
  }
}

/** What the stage renders for this companion: 2D only if chosen and she has a set. */
export function rendererFor(agentId: string | null | undefined, chosen: StageRenderer, cast: Live2DCast): StageRenderer {
  return chosen === "2d" && hasLive2D(agentId, cast) ? "2d" : "3d";
}

/**
 * What the stage shows right now. "wait" while a viewer who chose 2D is still
 * finding out which sets exist, so they don't load the VRM first.
 */
export function figureFor(agentId: string | null | undefined, chosen: StageRenderer, cast: Live2DCast): StageRenderer | "wait" {
  if (cast === null && chosen === "2d" && agentId) return "wait";
  return rendererFor(agentId, chosen, cast);
}

let availability: Promise<ReadonlySet<string>> | null = null;

/**
 * The viewer's remembered renderer (one switch for the whole cast, kept across
 * handoffs) and which companions have a 2D set. The check runs once per page
 * and pulls in only a tiny probe, not the Live2D runtime.
 */
export function useStageRenderer() {
  const [chosen, setChosen] = useState<StageRenderer>(readRenderer);
  const [cast, setCast] = useState<Live2DCast>(null);

  useEffect(() => {
    let live = true;
    availability ??= import("./runtime.ts").then((mod) => mod.live2dCast());
    availability.then((ids) => live && setCast(ids)).catch(() => live && setCast(new Set()));
    return () => {
      live = false;
    };
  }, []);

  function choose(next: StageRenderer) {
    setChosen(next);
    saveRenderer(next);
  }

  return { chosen, cast, choose };
}
