import { createBook, createStreaks, HOMELAB, lasting, listed, nameOf, parseLasting, short, type HomelabId, type Looks, type WakeClock } from "./homelab-shared.ts";
import type { NotifyDeps } from "./types.ts";

/** Uptime Kuma's `status` (connectors/builtin/uptimekuma.ts): its lists are cut (15 down, 10 pending, 40 up), its counts aren't. */
type KumaStatus = {
  counts: { up: number; down: number; pending: number; maintenance: number; unknown: number };
  down: { name: string; for?: string }[];
  pending: { name: string }[];
  maintenance: string[];
  up: string[];
};

const NAMES: Record<HomelabId, string> = { uptimekuma: "Uptime Kuma", prometheus: "Prometheus", grafana: "Grafana" };
const ALL = "all";

/** `service`: what Uptime Kuma says is down. `monitor`: Uptime Kuma, Prometheus or Grafana itself not answering. */
export function serviceWatch(deps: NotifyDeps, wake: WakeClock) {
  const agent = "amethyst" as const;
  const now = () => deps.now().getTime();
  const services = createBook(deps, "service");
  const monitors = createBook(deps, "monitor");
  const serviceRuns = createStreaks(deps.now);
  const monitorRuns = createStreaks(deps.now);

  async function lookAtServices(status: KumaStatus, counts: boolean): Promise<void> {
    const total = Object.values(status.counts).reduce((sum, count) => sum + count, 0);
    // Uptime Kuma just started and has nothing to report yet.
    if (!total) return;
    const down = new Map(status.down.map((monitor) => [monitor.name, monitor]));
    const pending = new Set(status.pending.map((monitor) => monitor.name));
    const back: string[] = [];
    const gone: string[] = [];
    for (const id of services.told()) {
      if (down.has(id) || pending.has(id)) continue;
      if (status.up.includes(id)) back.push(id);
      else if (status.maintenance.includes(id)) gone.push(id);
      // Not in any list: past the end of a cut one, or no longer monitored.
      else if (status.counts.down > down.size || status.counts.pending > pending.size || status.counts.unknown) continue;
      else if (status.counts.up > status.up.length) back.push(id);
      else gone.push(id);
    }
    await services.over(gone);
    await services.over(back, (names, since) => ({
      agent,
      text: `${names.length === 1 ? short(nameOf(names[0]), "is") : `${listed(names.map((name) => nameOf(name)))} are`} back up after ${lasting(now() - since)}.`,
    }));

    const due = serviceRuns.look(down.keys(), services.told(), counts);
    const things = due.map((id) => {
      const lasted = parseLasting(down.get(id)?.for);
      return { id, name: id, since: lasted === null ? serviceRuns.since(id) : now() - lasted };
    });
    const names = due.map((id) => nameOf(id));
    const alone = status.counts.down === 1 && status.counts.up === total - 1 && total > 1;
    await services.tell(things, {
      agent,
      text:
        due.length === 1
          ? `${short(names[0]!, "has")} been down for ${lasting(now() - things[0]!.since)}.${alone ? " Everything else is up." : ""}`
          : `${due.length} services are down: ${listed(names)}.`,
    });
  }

  async function lookAtMonitors(looks: Looks, counts: boolean): Promise<void> {
    const silent = HOMELAB.filter((id) => looks[id].state === "silent");
    const answering = HOMELAB.filter((id) => looks[id].state === "ok" || looks[id].state === "refused");
    const everything = silent.length > 1 && !answering.length;
    const back = (names: string[], since: number) => ({ agent, text: `${listed(names)} ${names.length === 1 ? "is" : "are"} answering again after ${lasting(now() - since)}.` });
    await monitors.over(HOMELAB.filter((id) => looks[id].state === "off"));
    await monitors.over(answering, back);
    if (answering.length) await monitors.over([ALL], (_names, since) => ({ agent, text: `I can reach the homelab again, after ${lasting(now() - since)}.` }));
    else if (HOMELAB.every((id) => looks[id].state === "off")) await monitors.over([ALL]);

    const told = monitors.told();
    const due = monitorRuns.look(silent, told, counts);
    // Already told that nothing answers: that covers each of them.
    if (!due.length || told.includes(ALL)) return;
    const things = due.map((id) => ({ id, name: NAMES[id as HomelabId], since: monitorRuns.since(id) }));
    if (everything) {
      const since = Math.min(...things.map((thing) => thing.since));
      return monitors.tell([{ id: ALL, name: ALL, since }], { agent, text: "I can't reach anything in your homelab. Either it's down, or the network between us is." });
    }
    await monitors.tell(things, { agent, text: `${listed(things.map((thing) => thing.name))} ${things.length === 1 ? "has" : "have"} stopped answering.` });
  }

  return async (looks: Looks): Promise<void> => {
    const counts = wake.settled();
    await lookAtMonitors(looks, counts);
    const kuma = looks.uptimekuma;
    if (kuma.state === "ok") await lookAtServices(kuma.result as KumaStatus, counts);
    else if (kuma.state === "off") await services.over(services.told());
  };
}
