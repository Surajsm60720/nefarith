import type { Destination } from './links'

/**
 * Notifications as the hub keeps them (`GET`/`PATCH /api/notifications`, apps/hub/notify): what each
 * kind is called here, which levels it takes, and a change laid over what the hub last said. Pure.
 */

export type Level = 'ring' | 'silent' | 'summary' | 'off'
export type Kind =
  | 'service' | 'monitor' | 'alert' | 'disk' | 'mac'
  | 'reminder' | 'connector' | 'approval' | 'reply' | 'device'
  | 'summary' | 'weather' | 'lifeos'
  | 'episode' | 'followup'

export type Quiet = { on: boolean; from: string; to: string; reminders: boolean }
export type RecentNotice = { kind: Kind; agentId: string; text: string; open: Destination | null; at: string | null }
export type NotificationsView = {
  on: boolean
  topic: string
  server: string
  kinds: Record<Kind, Level>
  quiet: Quiet
  summaryAt: string
  quietNow: boolean
  waiting: number
  lastError: string | null
  recent: RecentNotice[]
}
export type NotificationsPatch = { on?: boolean; kinds?: Partial<Record<Kind, Level>>; quiet?: Partial<Quiet>; summaryAt?: string }

export type KindInfo = { id: Kind; title: string; detail: string }

export const KIND_GROUPS: { title: string; kinds: KindInfo[] }[] = [
  {
    title: 'Homelab',
    kinds: [
      { id: 'service', title: 'Services', detail: 'One goes down or comes back' },
      { id: 'monitor', title: 'Monitoring', detail: 'Grafana, Prometheus or Uptime Kuma stops answering' },
      { id: 'alert', title: 'Alerts', detail: 'A Grafana or Prometheus alert fires' },
      { id: 'disk', title: 'Disk space', detail: 'A disk is filling up' },
      { id: 'mac', title: 'Your Mac', detail: 'It crashes, loses power or goes offline' },
    ],
  },
  {
    title: 'Needs you',
    kinds: [
      { id: 'reminder', title: 'Reminders', detail: 'Ones set or moved since you last opened the app' },
      { id: 'connector', title: 'Connections', detail: 'One needs you to sign in again' },
      { id: 'approval', title: 'Waiting for your yes', detail: 'Something they won’t do until you say so' },
      { id: 'reply', title: 'Answers', detail: 'One is ready and you’ve left the app' },
      { id: 'device', title: 'New devices', detail: 'A phone or browser was linked to your Mac' },
    ],
  },
  {
    title: 'Your day',
    kinds: [
      { id: 'summary', title: 'Morning summary', detail: 'Your day, and what can wait until morning' },
      { id: 'weather', title: 'Weather', detail: 'Rain or snow when you’re heading out' },
      { id: 'lifeos', title: 'LifeOS', detail: 'Something there ends within a day' },
    ],
  },
  {
    title: 'For fun',
    kinds: [
      { id: 'episode', title: 'New episodes', detail: 'From your AniList Watching list' },
      { id: 'followup', title: 'Asking how it went', detail: 'After something you told them about' },
    ],
  },
]

export const kindInfo = (id: Kind): KindInfo | undefined => KIND_GROUPS.flatMap((group) => group.kinds).find((kind) => kind.id === id)

/** Kinds that can wait for morning. The rest are no use by then. */
const CAN_WAIT: readonly Kind[] = ['service', 'disk', 'lifeos', 'weather', 'episode', 'monitor', 'alert']

export const levelsFor = (kind: Kind): Level[] => (CAN_WAIT.includes(kind) ? ['ring', 'silent', 'summary', 'off'] : ['ring', 'silent', 'off'])

/** On a row; the picker has room for "In the morning summary". */
export const LEVEL_SHORT: Record<Level, string> = { ring: 'Rings', silent: 'Silent', summary: 'Summary', off: 'Off' }

/** What the hub will say once it takes `patch`. */
export function withPatch(view: NotificationsView, patch: NotificationsPatch): NotificationsView {
  return { ...view, ...patch, kinds: { ...view.kinds, ...patch.kinds }, quiet: { ...view.quiet, ...patch.quiet } }
}

/** What "the test arrived" is remembered under: another topic or server has to be set up again. */
export const setupKey = (view: Pick<NotificationsView, 'server' | 'topic'>) => `${view.server}/${view.topic}`

export const NTFY_SERVER = 'https://ntfy.sh'
export const ownServer = (view: Pick<NotificationsView, 'server'>) => view.server !== NTFY_SERVER

/** The line under Notifications in Settings. */
export function statusLine(view: NotificationsView, setUp: boolean): string {
  if (!view.on) return 'Off'
  if (!setUp) return 'Finish setting up ntfy'
  if (view.lastError) return 'The last one didn’t go through'
  if (view.quietNow) return `Quiet until ${view.quiet.to}`
  return 'On'
}

/** "07:05", as times are written everywhere in the app. */
export function clock(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}
