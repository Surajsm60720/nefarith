import { useEffect, useState } from "react";
import { keepTrying } from "../retry.ts";

/** Companions whose 2D model was built (`npm run live2d:rigs`), or null while that's being checked. */
type Live2DCast = ReadonlySet<string> | null;

export function hasLive2D(agentId: string | null | undefined, cast: Live2DCast): boolean {
  return Boolean(agentId && cast?.has(agentId));
}

/**
 * What the stage shows for this companion: "wait" while the check runs, "2d"
 * when her model is built, "missing" when it isn't (the sigil and a note).
 */
type StageFigure = "wait" | "2d" | "missing";

export function figureFor(agentId: string | null | undefined, cast: Live2DCast): StageFigure {
  if (cast === null) return "wait";
  return hasLive2D(agentId, cast) ? "2d" : "missing";
}

let availability: Promise<ReadonlySet<string>> | null = null;

/**
 * The cast check, shared by the page. An answer (built or not) is kept for the
 * page; a failure (the hub couldn't be reached) isn't, so the next call asks again.
 */
export function loadCast(load: () => Promise<ReadonlySet<string>>): Promise<ReadonlySet<string>> {
  availability ??= load().catch((error: unknown) => {
    availability = null;
    throw error;
  });
  return availability;
}

/** For tests: forget the kept answer. */
export function resetCastForTests(): void {
  availability = null;
}

const probe = () => import("./runtime.ts").then((mod) => mod.live2dCast());

/**
 * Which companions have a built 2D model. The check pulls in only a tiny
 * probe, not the Live2D runtime. If the hub can't be reached it tries again
 * (see keepTrying); the stage mounts once it answers.
 */
export function useLive2DCast(): Live2DCast {
  const [cast, setCast] = useState<Live2DCast>(null);

  useEffect(() => {
    let live = true;
    const stop = keepTrying(async () => {
      const ids = await loadCast(probe);
      if (live) setCast(ids);
    });
    return () => {
      live = false;
      stop();
    };
  }, []);

  return cast;
}
