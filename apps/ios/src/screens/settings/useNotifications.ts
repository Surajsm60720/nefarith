import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { MMKV } from 'nitro-mmkv'
import { hubJson } from '../../hub'
import { setupKey, withPatch, type NotificationsPatch, type NotificationsView } from '../../notifications'
import { useApp } from '../../state'
import { messageOf, useHubResource, type Loaded } from './shared'

/**
 * The hub's notification settings. A change shows at once and is laid over what the hub last said
 * until it answers; one that doesn't save comes off again, so the control goes back, with why (`problem`,
 * and the change it's about, so a long page can say so beside it).
 */
export function useNotifications() {
  const hub = useHubResource<NotificationsView>('/api/notifications', ['notifications'])
  const [pending, setPending] = useState<NotificationsPatch[]>([])
  const [problem, setProblem] = useState<{ text: string; patch: NotificationsPatch } | null>(null)
  // One at a time, so the last thing the owner chose is the last the hub hears.
  const queue = useRef(Promise.resolve())
  const { set } = hub
  // Once the Mac is back, what didn't save while it was away is old news.
  const online = useApp((s) => s.connection.state === 'online')
  useEffect(() => {
    if (online) setProblem(null)
  }, [online])

  const change = (patch: NotificationsPatch) => {
    setProblem(null)
    setPending((all) => [...all, patch])
    queue.current = queue.current.then(async () => {
      try {
        set(await hubJson<NotificationsView>('/api/notifications', { method: 'PATCH', body: patch }))
      } catch (error) {
        setProblem({ text: `That didn’t save. ${messageOf(error)}`, patch })
      } finally {
        setPending((all) => all.filter((one) => one !== patch))
      }
    })
  }

  const state: Loaded<NotificationsView> = hub.state.kind === 'ready' ? { kind: 'ready', value: pending.reduce(withPatch, hub.state.value) } : hub.state
  return { state, reload: hub.reload, set, change, problem }
}

const storage = new MMKV({ id: 'nefarith' })
const ARRIVED = 'notifications.arrived'
const watchers = new Set<() => void>()
const watch = (watcher: () => void) => {
  watchers.add(watcher)
  return () => void watchers.delete(watcher)
}

/** Whether the owner saw a test arrive here for this topic, kept on this phone; and saying it did. */
export function useSetUp(view: NotificationsView | null): [boolean, () => void] {
  const arrived = useSyncExternalStore(watch, () => storage.getString(ARRIVED) ?? null)
  const key = view ? setupKey(view) : null
  const confirm = () => {
    if (!key) return
    storage.set(ARRIVED, key)
    for (const watcher of watchers) watcher()
  }
  return [key !== null && arrived === key, confirm]
}
