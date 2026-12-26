import { createBook, lasting, listed, nameOf, parseLasting, type HomelabId, type Looks } from "./homelab-shared.ts";
import type { NotifyDeps } from "./types.ts";

/** Both `alerts` reads (connectors/builtin/prometheus.ts `shapeAlerts`): firing first, at most 20 listed. */
type Alerts = { firing: number; alerts: { name: string; state: string; severity?: string; instance?: string; summary?: string; since?: string | null }[] };
type Alert = { id: string; name: string; host: string; summary: string; since: number; from: HomelabId[] };

const SOURCES = ["prometheus", "grafana"] as const satisfies HomelabId[];
const FROM = "homelab:alert-from";
/** Always firing, to prove that alerting works. */
const ALWAYS_ON = /^(?:watchdog|deadmansswitch|infoinhibitor)$/i;

const idOf = (name: string, instance = "") => JSON.stringify([name.toLowerCase(), instance.toLowerCase()]);
/** The same alert from both: Grafana's copy may not say which machine. */
const same = (a: string, b: string) => {
  const [nameA, hostA] = JSON.parse(a) as [string, string];
  const [nameB, hostB] = JSON.parse(b) as [string, string];
  return nameA === nameB && (!hostA || !hostB || hostA === hostB);
};
const labelled = (alert: Alert) => (alert.host ? `${alert.name} on ${alert.host}` : alert.name);
const ended = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/** `alert`: what Prometheus or Grafana says is firing. Their own rules already waited, so one look is enough. */
export function alertWatch(deps: NotifyDeps) {
  const agent = "amethyst" as const;
  const book = createBook(deps, "alert");
  /** Looks in a row without it: a Prometheus that just restarted shows none for a moment. */
  const quiet = new Map<string, number>();

  return async (looks: Looks): Promise<void> => {
    const at = deps.now().getTime();
    const current: Alert[] = [];
    /** Sources whose whole list was read. */
    const complete = new Set<HomelabId>();
    for (const source of SOURCES) {
      const look = looks[source];
      if (look.state !== "ok") continue;
      const { firing, alerts } = look.result as Alerts;
      const listedNow = alerts.filter((alert) => /^(?:firing|alerting)/i.test(alert.state));
      if (listedNow.length >= firing) complete.add(source);
      for (const alert of listedNow) {
        if (ALWAYS_ON.test(alert.name) || alert.severity === "none") continue;
        const id = idOf(alert.name, alert.instance);
        const seen = current.find((entry) => same(entry.id, id));
        if (seen) {
          if (!seen.from.includes(source)) seen.from.push(source);
          continue;
        }
        const summary = nameOf(alert.summary ?? "", 160);
        current.push({ id, name: nameOf(alert.name, 60), host: alert.instance ? nameOf(alert.instance.replace(/:\d+$/, "")) : "", summary: alert.summary ? summary : "", since: at - (parseLasting(alert.since) ?? 0), from: [source] });
      }
    }

    const from = deps.db.notify.get<Record<string, HomelabId[]>>(FROM) ?? {};
    const over: string[] = [];
    const dropped: string[] = [];
    for (const id of book.told()) {
      const still = current.find((alert) => same(alert.id, id));
      if (still) {
        from[id] = still.from;
        quiet.delete(id);
        continue;
      }
      const sources = (from[id] ?? [...SOURCES]).filter((source) => looks[source].state !== "off");
      if (!sources.length) dropped.push(id);
      else if (sources.every((source) => complete.has(source))) {
        quiet.set(id, (quiet.get(id) ?? 0) + 1);
        if (quiet.get(id)! >= 2) over.push(id);
      }
    }
    await book.over(dropped);
    await book.over(over, (names, since) => ({ agent, text: `${listed(names)} ${names.length === 1 ? "has" : "have"} stopped firing after ${lasting(at - since)}.` }));

    const told = book.told();
    const fresh = current.filter((alert) => !told.some((id) => same(id, alert.id)));
    const [first] = fresh;
    if (first) {
      await book.tell(
        fresh.map((alert) => ({ id: alert.id, name: labelled(alert), since: alert.since })),
        {
          agent,
          text: fresh.length === 1 ? `An alert is firing: ${ended(labelled(first))}${first.summary ? ` ${ended(first.summary)}` : ""}` : `${fresh.length} alerts are firing: ${listed(fresh.map(labelled))}.`,
        },
      );
      for (const alert of fresh) from[alert.id] = alert.from;
    }
    const open = new Set(book.told());
    for (const id of quiet.keys()) if (!open.has(id)) quiet.delete(id);
    const kept = Object.entries(from).filter(([id]) => open.has(id));
    deps.db.notify.set(FROM, kept.length ? Object.fromEntries(kept) : null);
  };
}
