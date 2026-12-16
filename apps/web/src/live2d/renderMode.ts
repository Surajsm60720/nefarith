import { useEffect, useState } from "react";
import { keepTrying } from "../retry.ts";
import { live2dCast } from "./cast.ts";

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


/**
 * Which companions have a built 2D model. The check is a plain fetch (cast.ts),
 * never the runtime's chunk, so trying it again while the hub is down can't trip
 * over a failed module import that WebKit keeps. The stage mounts once it answers.
 * A 4xx (this device not linked) ends the tries: the cast stays "wait".
 */
export function useLive2DCast(): Live2DCast {
  const [cast, setCast] = useState<Live2DCast>(null);

  useEffect(() => {
    let live = true;
    const stop = keepTrying(async () => {
      const ids = await loadCast(live2dCast);
      if (live) setCast(ids);
    });
    return () => {
      live = false;
      stop();
    };
  }, []);

  return cast;
}
