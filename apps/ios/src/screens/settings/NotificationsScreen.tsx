import { useEffect, useRef, useState } from 'react'
import { TimePicker } from 'app-talk'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Linking } from 'nitro-ui-core'
import { Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../../App'
import { Button, Callout, Face, Footnote, Icon, relativeTime, Row, RowSymbol, Section, Step, Toggle, useConfirm, usePalette } from '../../components/ui'
import { RowNote, SubPage } from '../../components/settingsKit'
import { hubFetch, hubJson } from '../../hub'
import type { Destination } from '../../links'
import { askForExpiryAlerts, copyText, haptic } from '../../native'
import { KIND_GROUPS, LEVEL_SHORT, ownServer, type NotificationsView, type RecentNotice } from '../../notifications'
import { openDestination } from '../../openLink'
import { agentFor, useApp } from '../../state'
import { hex, space } from '../../theme'
import { font } from '../../typeScale'
import { messageOf, type Loaded } from './shared'
import { useNotifications, useSetUp } from './useNotifications'

/**
 * Settings › Notifications: what the Mac tells this iPhone about, and how. The Mac sends through the
 * ntfy app (docs/apps/NOTIFICATIONS.md), so until a test has arrived the page leads with setting that up.
 */

const NTFY_APP = 'https://apps.apple.com/app/ntfy/id1625396347'
const RECENT = 5

export function NotificationsScreen() {
  const palette = usePalette()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const reachable = useApp((s) => s.connection.state !== 'offline')
  const { state, reload, set, change, problem } = useNotifications()
  const [setUp, confirmSetUp] = useSetUp(state.kind === 'ready' ? state.value : null)
  if (state.kind !== 'ready') return <NotificationsLoading state={state} onRetry={reload} />

  const view = state.value
  const { quiet } = view
  const lostWithSummary = view.kinds.summary === 'off' && Object.values(view.kinds).includes('summary')
  const turn = (on: boolean) => {
    change({ on })
    if (on) askForExpiryAlerts()
  }

  return (
    <SubPage>
      <Section footer={view.on ? undefined : 'Hear from them when something happens at home or needs you. Alerts come through ntfy, a free app.'}>
        <Row icon={<RowSymbol name="bell.badge" color={hex('#FF6961')} />} title="Notifications" right={<Toggle on={view.on} onChange={turn} />} last />
      </Section>
      {reachable || problem ? null : <Callout symbol="wifi.exclamationmark" text="Can’t reach your Mac right now, so changes here won’t save." color={palette.warn} />}
      {problem && !problem.patch.quiet ? <Callout symbol="exclamationmark.triangle.fill" text={problem.text} color={palette.warn} /> : null}

      {view.on ? (
        <>
          <NtfySection key={view.topic} view={view} setUp={setUp} onArrived={confirmSetUp} onView={set} />

          {KIND_GROUPS.map((group) => {
            // A hub from before a kind existed doesn't list it.
            const kinds = group.kinds.filter((kind) => view.kinds[kind.id])
            return kinds.length ? (
              <Section key={group.title} header={group.title} footer={lostWithSummary && kinds.some((kind) => kind.id === 'summary') ? 'With the morning summary off, anything set to Summary won’t arrive.' : undefined}>
                {kinds.map((kind, index) => (
                  <Row
                    key={kind.id}
                    title={kind.title}
                    detail={kind.id === 'summary' && view.kinds.summary !== 'off' ? `Your day, at ${view.summaryAt}` : kind.detail}
                    value={LEVEL_SHORT[view.kinds[kind.id]]}
                    chevron
                    onPress={() => navigation.push('NotificationKind', { kind: kind.id })}
                    last={index === kinds.length - 1}
                  />
                ))}
              </Section>
            ) : null
          })}

          <Section header="Quiet hours" footer={quietLine(view)}>
            <Row title="Hold notifications" right={<Toggle on={quiet.on} onChange={(on) => change({ quiet: { on } })} />} last={!quiet.on} />
            {quiet.on ? <Row title="From" right={<TimePicker value={quiet.from} onChange={(from) => change({ quiet: { from } })} />} /> : null}
            {quiet.on ? <Row title="To" right={<TimePicker value={quiet.to} onChange={(to) => change({ quiet: { to } })} />} /> : null}
            {quiet.on ? <Row title="Let reminders ring" right={<Toggle on={quiet.reminders} onChange={(reminders) => change({ quiet: { reminders } })} />} last /> : null}
          </Section>
          {problem?.patch.quiet ? <Callout symbol="exclamationmark.triangle.fill" text={problem.text} color={palette.warn} /> : null}
        </>
      ) : null}

      {view.recent.length ? <Recent notices={view.recent.slice(0, RECENT)} onOpen={(to) => openDestination({ dispatch: navigation.dispatch, getRootState: () => navigation.getState() }, to)} /> : null}

      <Footnote>
        {`Alerts pass through ${ownServer(view) ? 'your ntfy server' : 'ntfy’s servers'}, so event names and emails are left out of them. Reminder text is included, and so is a change waiting for your yes.`}
      </Footnote>
    </SubPage>
  )
}

/** Before the hub has answered: loading, or why it can't be shown. */
export function NotificationsLoading({ state, onRetry }: { state: Exclude<Loaded<NotificationsView>, { kind: 'ready' }>; onRetry: () => Promise<void> }) {
  const palette = usePalette()
  const connection = useApp((s) => s.connection.state)
  const [trying, setTrying] = useState(false)
  // Away from the start: nothing is asked until the Mac is back, so say so instead of "Loading…".
  const message =
    connection === 'offline'
      ? 'Can’t reach your Mac right now. Notifications are set there, so they’ll show once it’s back.'
      : connection === 'unauthorized'
        ? 'This iPhone was removed on the Mac. Unpair in Settings, then pair again.'
        : state.kind === 'failed'
          ? state.message
          : null
  const retry = async () => {
    setTrying(true)
    await onRetry()
    setTrying(false)
  }
  return (
    <SubPage>
      {message ? (
        <View layout={{ gap: space.m }}>
          <Callout symbol="wifi.exclamationmark" text={message} color={palette.warn} />
          {connection === 'unauthorized' ? null : <Button title={trying ? 'Trying…' : 'Try Again'} symbol="arrow.clockwise" disabled={trying} onPress={() => void retry()} />}
        </View>
      ) : (
        <View layout={{ padding: 16 }}>
          <RowNote text="Loading…" tone="quiet" />
        </View>
      )}
    </SubPage>
  )
}

function quietLine(view: NotificationsView): string {
  const { quiet } = view
  if (quiet.on && quiet.from === quiet.to) return 'From and To are the same, so there are no quiet hours.'
  const what = 'Notifications wait, then arrive together when quiet hours end.'
  if (!view.quietNow || !view.waiting) return what
  return `${what} ${view.waiting === 1 ? 'One is' : `${view.waiting} are`} waiting now.`
}

type Test = { kind: 'none' } | { kind: 'sending' } | { kind: 'sent' } | { kind: 'missing' } | { kind: 'failed'; message: string }

/** Setting up ntfy until a test has arrived; after that, one row with a test, the steps and a new topic behind it. */
function NtfySection({ view, setUp, onArrived, onView }: { view: NotificationsView; setUp: boolean; onArrived: () => void; onView: (view: NotificationsView) => void }) {
  const palette = usePalette()
  const [test, setTest] = useState<Test>({ kind: 'none' })
  const [open, setOpen] = useState(false)

  const send = async () => {
    setTest({ kind: 'sending' })
    try {
      await hubFetch('/api/notifications/test', { method: 'POST' })
      setTest({ kind: 'sent' })
    } catch (error) {
      setTest({ kind: 'failed', message: messageOf(error) })
    }
  }
  const arrived = () => {
    haptic('success')
    setTest({ kind: 'none' })
    onArrived()
  }

  const testing = (
    <View layout={{ gap: space.m }}>
      {test.kind === 'sent' ? (
        <View layout={{ gap: space.m }}>
          <Text {...font.subtitle} color={palette.label} iosRenderer="label">
            Sent. Did it arrive?
          </Text>
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.s }}>
            <Button title="It Arrived" small prominent onPress={arrived} />
            <Button title="It Didn’t" small onPress={() => setTest({ kind: 'missing' })} />
          </View>
        </View>
      ) : (
        <View layout={{ flexDirection: 'row' }}>
          <Button title={test.kind === 'sending' ? 'Sending…' : 'Send a Test'} small prominent={!setUp} disabled={test.kind === 'sending'} onPress={() => void send()} />
        </View>
      )}
      {test.kind === 'missing' ? <RowNote text={missingLine(view)} tone="quiet" /> : null}
      {test.kind === 'failed' ? <RowNote text={`It wasn’t sent. ${test.message}`} tone="problem" /> : null}
    </View>
  )

  const steps = (
    <>
      <View layout={{ gap: space.s }}>
        <Step n={1} text="Get ntfy from the App Store." />
        <Beside>
          <View layout={{ flexDirection: 'row' }}>
            <Button title="Open App Store" small onPress={() => void Linking.openURL(NTFY_APP)} />
          </View>
        </Beside>
      </View>
      <View layout={{ gap: space.s }}>
        <Step n={2} text="In ntfy, tap + and add the topic below. Keep it to yourself: anyone who has it can read your notifications." />
        <Beside>
          <Copyable text={view.topic} />
        </Beside>
        {ownServer(view) ? (
          <Beside>
            <Text {...font.subtitle} color={palette.label} iosRenderer="label">
              Turn on “Use another server” and enter this address:
            </Text>
            <Copyable text={view.server} />
          </Beside>
        ) : null}
      </View>
      <Step n={3} text="Allow notifications when ntfy asks." />
    </>
  )

  // Failing while the owner isn't testing: the test says so itself.
  const trouble = view.lastError && test.kind !== 'failed' ? <Callout symbol="exclamationmark.triangle.fill" text={`The last notification wasn’t sent. ${view.lastError}`} color={palette.warn} /> : null

  if (!setUp) {
    return (
      <>
        {trouble}
        <Section key="setup" header="Set up ntfy">
          <View layout={{ gap: space.l, padding: 16 }}>
            {steps}
            <View layout={{ gap: space.s }}>
              <Step n={4} text="Check that one gets through." />
              <Beside>{testing}</Beside>
            </View>
          </View>
        </Section>
      </>
    )
  }
  return (
    <>
      {trouble}
      <Section key="done">
        <Row
          title="ntfy is set up"
          detail="Test it, see the steps or change the topic"
          right={<Icon name={open ? 'chevron.up' : 'chevron.down'} size={13} color={palette.tertiary} />}
          onPress={() => setOpen((was) => !was)}
          last={!open}
        />
        {open ? (
          <View layout={{ gap: space.l, padding: 16 }}>
            {testing}
            {steps}
            <NewTopic onView={onView} />
          </View>
        ) : null}
      </Section>
    </>
  )
}

function missingLine(view: NotificationsView): string {
  const own = ownServer(view) ? ' Your server also needs upstream-base-url set to https://ntfy.sh, or alerts arrive late.' : ''
  return `Check that the topic in ntfy is the one above, and that ntfy is allowed in iPhone Settings › Notifications. Then send another.${own}`
}

/** Lined up with a step's words, past its number. */
function Beside({ children }: { children: React.ReactNode }) {
  return <View layout={{ gap: space.s, paddingLeft: 24 + space.m, alignItems: 'stretch' }}>{children}</View>
}

/** Something to type into ntfy, whole, with Copy. */
function Copyable({ text }: { text: string }) {
  const palette = usePalette()
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), [])
  const copy = () => {
    copyText(text)
    haptic('success')
    setCopied(true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), 2000)
  }
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.m, paddingLeft: space.m, paddingRight: space.s, paddingVertical: space.s }} style={{ background: palette.fill, cornerRadius: 12, cornerCurve: 'continuous' }}>
      <Text {...font.subtitle} color={palette.label} iosRenderer="label" layout={{ flex: 1 }}>
        {text}
      </Text>
      <Button title={copied ? 'Copied' : 'Copy'} small onPress={copy} />
    </View>
  )
}

/** For a topic someone else has seen. The old one goes quiet, so it takes two taps. */
function NewTopic({ onView }: { onView: (view: NotificationsView) => void }) {
  const [armed, setArmed] = useConfirm()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const renew = async () => {
    if (!armed) {
      haptic('warning')
      return setArmed(true)
    }
    setArmed(false)
    setBusy(true)
    setProblem(null)
    try {
      onView(await hubJson<NotificationsView>('/api/notifications/topic', { method: 'POST' }))
    } catch (error) {
      setProblem(`The topic wasn’t changed. ${messageOf(error)}`)
      setBusy(false)
    }
  }
  return (
    <View layout={{ gap: space.s }}>
      <View layout={{ flexDirection: 'row' }}>
        <Button title={armed ? 'Tap Again to Change the Topic' : 'Make a New Topic'} small destructive={armed} disabled={busy} onPress={() => void renew()} />
      </View>
      <RowNote text="For when someone else has seen this one. Nothing arrives until you add the new one in ntfy." tone="quiet" />
      {problem ? <RowNote text={problem} tone="problem" /> : null}
    </View>
  )
}

function Recent({ notices, onOpen }: { notices: RecentNotice[]; onOpen: (to: Destination) => void }) {
  return (
    <Section header="Recent">
      {notices.map((notice, index) => {
        const agent = agentFor(notice.agentId)
        // This page is where it points: nothing to open.
        const to = notice.open === 'notifications' ? null : (notice.open ?? 'stage')
        return (
          <Row
            key={`${notice.at}-${notice.text}`}
            icon={<Face agent={agent} size={32} />}
            title={notice.text}
            titleLines={4}
            detail={`${agent.displayName}, ${relativeTime(notice.at)}`}
            chevron={to !== null}
            onPress={to ? () => onOpen(to) : undefined}
            last={index === notices.length - 1}
          />
        )
      })}
    </Section>
  )
}
