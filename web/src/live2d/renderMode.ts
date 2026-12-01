import { useEffect, useState } from "react";

/** Which renderer shows Nef: the VRM ("3d") or Live2D's Haru recoloured as Nef ("2d"). */
export type StageRenderer = "3d" | "2d";

const KEY = "nef.renderer";

/** Only Nef has a Live2D stand-in; everyone else stays VRM. */
export function hasLive2D(agentId: string | null | undefined): boolean {
  return agentId === "nef";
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

/** What the stage should render for this companion, given the viewer's choice and whether Live2D files exist. */
export function rendererFor(agentId: string | null | undefined, chosen: StageRenderer, available: boolean): StageRenderer {
  return chosen === "2d" && available && hasLive2D(agentId) ? "2d" : "3d";
}

/**
 * What the stage shows right now. "wait" while a viewer who chose 2D is still
 * finding out whether the Live2D files exist, so they don't load the VRM first.
 */
export function figureFor(agentId: string | null | undefined, chosen: StageRenderer, available: boolean | null): StageRenderer | "wait" {
  if (available === null && chosen === "2d" && hasLive2D(agentId)) return "wait";
  return rendererFor(agentId, chosen, available === true);
}

let availability: Promise<boolean> | null = null;

/**
 * The viewer's remembered renderer and whether the Live2D files were fetched
 * (`npm run live2d:fetch`). The availability check runs once per page and
 * pulls in only a tiny probe, not the Live2D runtime.
 */
export function useStageRenderer() {
  const [chosen, setChosen] = useState<StageRenderer>(readRenderer);
  const [available, setAvailable] = useState<boolean | null>(null);

  useEffect(() => {
    let live = true;
    availability ??= import("./runtime.ts").then((mod) => mod.live2dAvailable());
    availability.then((ok) => live && setAvailable(ok)).catch(() => live && setAvailable(false));
    return () => {
      live = false;
    };
  }, []);

  function choose(next: StageRenderer) {
    setChosen(next);
    saveRenderer(next);
  }

  return { chosen, available, choose };
}
