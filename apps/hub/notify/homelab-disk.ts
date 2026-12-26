import { createBook, isOff, listed, nameOf } from "./homelab-shared.ts";
import type { NotifyDeps } from "./types.ts";

const EVERY_MS = 6 * 3_600_000;
/** Told under this much free; over once it's back above the second. In between, nothing changes. */
const LOW_PERCENT = 20;
const ROOM_PERCENT = 25;
/** Or once it has stopped filling for this long, so the next time it starts is told again. */
const CALM_MS = 3 * 86_400_000;

const REAL_DISKS =
  'fstype!~"tmpfs|ramfs|devtmpfs|overlay|squashfs|autofs|nullfs|nsfs|iso9660|erofs|efivarfs|fuse.*",mountpoint!~"/(boot|efi|snap|var/lib/docker|var/lib/containers|System/Volumes/(VM|Preboot|Update|xarts|iSCPreboot|Hardware))(/.*)?"';
const AVAIL = `node_filesystem_avail_bytes{${REAL_DISKS}}`;
const SIZE = `node_filesystem_size_bytes{${REAL_DISKS}}`;
/** Percent free of each disk that, going by the last day, is full in 5 days: under 20% free, over 10 GB, writable. */
export const FILLING =
  `min by (instance, device, mountpoint) (100 * ${AVAIL} / ${SIZE} < ${LOW_PERCENT}` +
  ` and predict_linear(${AVAIL}[1d], 5 * 86400) < 0 and ${SIZE} > 1e10` +
  ` unless on (instance, device, mountpoint) node_filesystem_readonly == 1)`;
const freeOf = (instance: string, mount: string) => {
  const labels = `{instance=${JSON.stringify(instance)},mountpoint=${JSON.stringify(mount)}}`;
  return `min(100 * node_filesystem_avail_bytes${labels} / node_filesystem_size_bytes${labels})`;
};

type Series = { series?: { labels: Record<string, string>; value: number | string | null }[] };
type Disk = { instance: string; mount: string; free: number };
/** What's kept per told disk: where to look it up again, and since when it hasn't been filling. */
type Kept = Record<string, { instance: string; mount: string; calmSince: number | null }>;
const KEPT = "homelab:disks";
const MAC = "mac";

/** `disk`: a homelab disk on course to fill up, and this Mac's own nearly full. Looked at four times a day. */
export function diskWatch(deps: NotifyDeps) {
  const agent = "capella" as const;
  const book = createBook(deps, "disk");
  const { connectors, notify } = deps.db;

  /** Through Prometheus, or Grafana's way to it. Null when neither answers. */
  async function query(promql: string): Promise<{ labels: Record<string, string>; value: number }[] | null> {
    for (const id of ["prometheus", "grafana"]) {
      if (isOff(deps, id)) continue;
      const read = await connectors.watch(id, "query", { promql });
      if (read.ok) return ((read.result as Series).series ?? []).flatMap(({ labels, value }) => (typeof value === "number" ? [{ labels, value }] : []));
    }
    return null;
  }

  async function homelab(): Promise<boolean> {
    if (isOff(deps, "prometheus") && isOff(deps, "grafana")) {
      await book.over(book.told().filter((id) => id !== MAC));
      notify.set(KEPT, null);
      return true;
    }
    const rows = await query(FILLING);
    if (!rows) return false;
    // One disk mounted twice, or a ZFS pool's datasets, is one disk: its shortest mount names it.
    const filling = new Map<string, Disk>();
    for (const { labels, value } of rows) {
      const { instance = "", device = "", mountpoint: mount = "" } = labels;
      const id = JSON.stringify([instance, /^[^/:]+\//.test(device) ? device.split("/")[0] : device]);
      const seen = filling.get(id);
      if (!seen || mount.length < seen.mount.length) filling.set(id, { instance, mount, free: value });
    }

    const at = deps.now().getTime();
    const kept = notify.get<Kept>(KEPT) ?? {};
    for (const id of book.told()) {
      const disk = kept[id];
      if (!disk) continue;
      if (filling.has(id)) {
        disk.calmSince = null;
        continue;
      }
      disk.calmSince ??= at;
      const free = (await query(freeOf(disk.instance, disk.mount)))?.[0]?.value;
      if (free !== undefined && free >= ROOM_PERCENT) await book.over([id], (names) => ({ agent, text: `There's room again on ${listed(names)}.` }));
      else if (at - disk.calmSince >= CALM_MS) await book.over([id]);
    }

    const told = new Set(book.told());
    const fresh = [...filling].filter(([id]) => !told.has(id));
    if (fresh.length) {
      const hosts = await hostNames();
      const named = fresh.map(([id, disk]) => {
        const host = nameOf(hosts.get(disk.instance) ?? disk.instance.replace(/:\d+$/, ""));
        kept[id] = { instance: disk.instance, mount: disk.mount, calmSince: null };
        return { id, name: disk.mount === "/" ? `${host}'s main disk` : `${nameOf(disk.mount)} on ${host}`, since: at, free: disk.free };
      });
      await book.tell(named, {
        agent,
        text:
          named.length === 1
            ? `${named[0]!.name} is ${Math.round(100 - named[0]!.free)}% full, and at this rate it fills up within 5 days.`
            : `${named.length} disks fill up within 5 days at this rate: ${listed(named.map((disk) => disk.name))}.`,
      });
    }
    const open = new Set(book.told());
    const left = Object.entries(kept).filter(([id]) => open.has(id));
    notify.set(KEPT, left.length ? Object.fromEntries(left) : null);
    return true;
  }

  async function hostNames(): Promise<Map<string, string>> {
    const rows = (await query("max by (instance, nodename) (node_uname_info)")) ?? [];
    return new Map(rows.flatMap(({ labels }) => (labels.instance && labels.nodename ? [[labels.instance, labels.nodename] as const] : [])));
  }

  async function thisMac(): Promise<boolean> {
    if (isOff(deps, "system")) {
      await book.over([MAC]);
      return true;
    }
    const read = await connectors.watch("system", "overview");
    if (!read.ok) return false;
    const { freeGB, totalGB } = (read.result as { disk: { freeGB: number; totalGB: number } }).disk;
    // A tenth of a small disk, 25 GB of a big one: under it macOS starts to struggle with updates and swap.
    const low = Math.min(25, totalGB / 10);
    if (freeGB >= low * 1.5) await book.over([MAC], () => ({ agent, text: `Your Mac's disk has room again: ${Math.round(freeGB)} GB free.` }));
    else if (freeGB < low && !book.told().includes(MAC)) {
      await book.tell([{ id: MAC, name: MAC, since: deps.now().getTime() }], { agent, text: `Your Mac's disk is nearly full: ${Math.round(freeGB)} GB left of ${Math.round(totalGB)}.` });
    }
    return true;
  }

  const nextAt = { homelab: 0, thisMac: 0 };
  /** One that couldn't be read is tried again on the next run (10 minutes), not in six hours. */
  return async (): Promise<void> => {
    const at = deps.now().getTime();
    if (at >= nextAt.homelab && (await homelab())) nextAt.homelab = at + EVERY_MS;
    if (at >= nextAt.thisMac && (await thisMac())) nextAt.thisMac = at + EVERY_MS;
  };
}
