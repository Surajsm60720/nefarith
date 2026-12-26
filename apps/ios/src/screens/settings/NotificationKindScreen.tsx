import { TimePicker } from 'app-talk'
import type { RootRoutes } from '../../App'
import { Callout, Row, Section, usePalette } from '../../components/ui'
import { ChoiceRow, SubPage } from '../../components/settingsKit'
import { kindInfo, levelsFor, type Kind, type Level, type NotificationsView } from '../../notifications'
import { NotificationsLoading } from './NotificationsScreen'
import { useNotifications } from './useNotifications'

/** Settings › Notifications › one kind: how it arrives, and for the morning summary, when. */
export function NotificationKindScreen({ route }: { route: { params: RootRoutes['NotificationKind'] } }) {
  const palette = usePalette()
  const { kind } = route.params
  const { state, reload, change, problem } = useNotifications()
  if (state.kind !== 'ready') return <NotificationsLoading state={state} onRetry={reload} />

  const view = state.value
  const levels = levelsFor(kind)
  const chosen = view.kinds[kind]
  return (
    <SubPage>
      {problem ? <Callout symbol="exclamationmark.triangle.fill" text={problem.text} color={palette.warn} /> : null}
      <Section footer={kindInfo(kind)?.detail ? `${kindInfo(kind)!.detail}.` : undefined}>
        {levels.map((level, index) => (
          <ChoiceRow
            key={level}
            {...levelWords(kind, level, view)}
            chosen={level === chosen}
            onPress={() => {
              if (level !== chosen) change({ kinds: { [kind]: level } })
            }}
            last={index === levels.length - 1}
          />
        ))}
      </Section>
      {kind === 'summary' && chosen !== 'off' ? (
        <Section footer="By your Mac’s clock. Nothing comes on a morning with nothing to say.">
          <Row title="Arrives at" right={<TimePicker value={view.summaryAt} onChange={(summaryAt) => change({ summaryAt })} />} last />
        </Section>
      ) : null}
      {kind !== 'summary' && chosen === 'summary' && view.kinds.summary === 'off' ? (
        <Callout symbol="exclamationmark.triangle.fill" text="The morning summary is off, so these won’t arrive. Turn it on under Your day." color={palette.warn} />
      ) : null}
    </SubPage>
  )
}

function levelWords(kind: Kind, level: Level, view: NotificationsView): { title: string; detail?: string } {
  switch (level) {
    case 'ring':
      return { title: 'Rings', detail: kind === 'summary' ? 'With a sound' : 'With a sound, as soon as it happens' }
    case 'silent':
      return { title: 'Silent', detail: kind === 'summary' ? 'Without a sound' : 'As soon as it happens, without a sound' }
    case 'summary':
      return { title: 'In the morning summary', detail: view.kinds.summary === 'off' ? 'The summary is off' : `With the rest, at ${view.summaryAt}` }
    case 'off':
      return { title: 'Off' }
  }
}
