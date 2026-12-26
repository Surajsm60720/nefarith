import type { ConnectorView } from "../connectors/types.ts";
import { createBook, HOMELAB, listed, macAppHere, nameOf, refusedTokens, tokenRefused, type HomelabId, type WakeClock } from "./homelab-shared.ts";
import type { NotifyDeps } from "./types.ts";

/** The Mac app renews a sign-in within a minute, and sends every token again a little after the hub starts. */
const LASTS_MS = 10 * 60_000;
const WORKED = "homelab:had-token";

type Problem = "sign-in" | "token" | "missing";

/** `connector`: one that needs the owner's hands (a new sign-in or token), never one that just didn't answer. */
export function connectorWatch(deps: NotifyDeps, wake: WakeClock) {
  const agent = "capella" as const;
  const { center, db } = deps;
  const book = createBook(deps, "connector");
  const since = new Map<string, number>();

  const problemOf = (view: ConnectorView, refused: Set<string>, hadToken: Set<string>): Problem | null => {
    if (!view.enabled || view.status === "master_off" || view.status === "off") return null;
    if (view.accounts.some((account) => account.status === "needs_refresh")) return "sign-in";
    if (view.status === "needs_secret") {
      if (view.auth.kind === "oauth") return view.accounts.length ? "sign-in" : null;
      // Switched on but never set up isn't news.
      return hadToken.has(view.id) ? "missing" : null;
    }
    // The minute's own reads (homelab-shared.ts) know better than an error kept from her last call.
    const watched = HOMELAB.includes(view.id as HomelabId) && (["service", "monitor", "alert"] as const).some(center.wants);
    const bad = watched ? refused.has(view.id) : view.status === "error" && tokenRefused(view.lastError ?? "");
    return bad ? "token" : null;
  };

  return async (): Promise<void> => {
    const at = deps.now().getTime();
    const views = db.connectors.list().connectors;
    const hadToken = new Set(db.notify.get<string[]>(WORKED) ?? []);
    for (const view of views) if (view.status === "ready" || view.status === "error") hadToken.add(view.id);
    const known = new Set(views.map((view) => view.id));
    db.notify.set(WORKED, [...hadToken].filter((id) => known.has(id)).sort());

    const refused = refusedTokens(deps);
    const problems = new Map<string, { problem: Problem; name: string }>();
    for (const view of views) {
      const problem = problemOf(view, refused, hadToken);
      if (problem) problems.set(view.id, { problem, name: nameOf(view.name) });
    }
    await book.over(book.told().filter((id) => !problems.has(id)));

    // Without the Mac app (or just after waking) nothing could have renewed it: the ten minutes start over.
    const fair = wake.settled() && macAppHere(deps);
    for (const id of since.keys()) if (!fair || !problems.has(id)) since.delete(id);
    if (!fair) return;
    for (const id of problems.keys()) if (!since.has(id)) since.set(id, at);

    const told = new Set(book.told());
    const due = [...problems].filter(([id]) => !told.has(id) && at - since.get(id)! >= LASTS_MS);
    const [first] = due;
    if (!first) return;
    const [id, { problem, name }] = first;
    const alone = {
      "sign-in": `${name} needs you to sign in again. It's in the Mac app, under Settings › Connections.`,
      token: `${name} turned down its token. It needs a new one in the Mac app, under Settings › Connections.`,
      missing: `${name} is missing its token. Add it again in the Mac app, under Settings › Connections.`,
    }[problem];
    await book.tell(
      due.map(([dueId, entry]) => ({ id: dueId, name: entry.name, since: since.get(dueId)! })),
      due.length === 1
        ? { agent, text: alone, open: { connector: id } }
        : { agent, text: `${listed(due.map(([, entry]) => entry.name))} need you to sign in again or add a new token, in the Mac app under Settings › Connections.`, open: "connections" },
    );
  };
}
