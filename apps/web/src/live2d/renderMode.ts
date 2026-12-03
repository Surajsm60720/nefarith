import { useEffect, useState } from "react";

/** Companions whose 2D model was built (`npm run live2d:rigs`), or null while that's being checked. */
export type Live2DCast = ReadonlySet<string> | null;

export function hasLive2D(agentId: string | null | undefined, cast: Live2DCast): boolean {
  return Boolean(agentId && cast?.has(agentId));
}

/**
 * What the stage shows for this companion: "wait" while the check runs, "2d"
 * when her model is built, "missing" when it isn't (the sigil and a note).
 */
export type StageFigure = "wait" | "2d" | "missing";

export function figureFor(agentId: string | null | undefined, cast: Live2DCast): StageFigure {
  if (cast === null) return "wait";
  return hasLive2D(agentId, cast) ? "2d" : "missing";
}

let availability: Promise<ReadonlySet<string>> | null = null;

/**
 * Which companions have a built 2D model. The check runs once per page and
 * pulls in only a tiny probe, not the Live2D runtime.
 */
export function useLive2DCast(): Live2DCast {
  const [cast, setCast] = useState<Live2DCast>(null);

  useEffect(() => {
    let live = true;
    availability ??= import("./runtime.ts").then((mod) => mod.live2dCast());
    availability.then((ids) => live && setCast(ids)).catch(() => live && setCast(new Set()));
    return () => {
      live = false;
    };
  }, []);

  return cast;
}
