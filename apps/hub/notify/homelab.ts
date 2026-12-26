import { alertWatch } from "./homelab-alerts.ts";
import { connectorWatch } from "./homelab-connectors.ts";
import { diskWatch } from "./homelab-disk.ts";
import { macWatch } from "./homelab-mac.ts";
import { serviceWatch } from "./homelab-services.ts";
import { createReads, createWakeClock } from "./homelab-shared.ts";
import type { NotifyDeps, Source } from "./types.ts";

/** Services, monitors, alerts, disks, connector sign-ins and the Mac itself. */
export function homelabSources(deps: NotifyDeps): Source[] {
  const wake = createWakeClock(deps.now);
  // Not a source: it must also run while notifications are off, to take back what waits at ntfy.
  macWatch(deps, wake);
  const reads = createReads(deps);
  deps.center.looks();
  const services = serviceWatch(deps, wake);
  const alerts = alertWatch(deps);
  return [
    {
      // One round of reads answers all three: is each monitor there, what is down, and what is firing.
      id: "homelab",
      everyMs: 60_000,
      kinds: ["service", "monitor", "alert"],
      run: async () => {
        wake.mark();
        const began = deps.now();
        const [uptimekuma, prometheus, grafana] = await Promise.all([reads.look("uptimekuma", "status"), reads.look("prometheus", "alerts"), reads.look("grafana", "alerts")]);
        const looks = { uptimekuma, prometheus, grafana };
        await services(looks);
        await alerts(looks);
        // Just woken with no network, a round that heard nothing says nothing.
        if (wake.settled() || Object.values(looks).every((look) => look.state === "ok" || look.state === "off")) deps.center.looked(began);
      },
    },
    { id: "disk", everyMs: 10 * 60_000, kinds: ["disk"], run: diskWatch(deps) },
    { id: "connector", everyMs: 60_000, kinds: ["connector"], run: connectorWatch(deps, wake) },
  ];
}
