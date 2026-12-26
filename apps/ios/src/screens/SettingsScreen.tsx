import { useEffect, useState } from 'react'
import { Linking } from 'nitro-ui-core'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { Button, Card, Face, Footnote, Header, Icon, Page, relativeTime, Row, RowSymbol, Section, Step, Toggle, useConfirm, usePalette } from '../components/ui'
import { expiryLine } from '../appExpiry'
import { appExpiresAt, haptic } from '../native'
import { statusLine, type NotificationsView } from '../notifications'
import { hubFetch } from '../hub'
import { refreshConnection, setSpeakReplies, unlink, useApp, type Agent } from '../state'
import { talk } from '../talk'
import { hex, space } from '../theme'
import { languageTitle, useHubResource, type CastMember, type SharedSettings } from './settings/shared'
import { SavedSpeechSection } from './settings/SavedSpeechSection'
import { TalkOverSection } from './settings/TalkOverSection'
import { useSetUp } from './settings/useNotifications'

/**
 * The phone's settings: which Mac it talks to and how well, talking, the reply language and
 * nicknames (shared with the Mac) and the Action button. Language and nicknames live on the
 * hub, so a change here shows on the Mac and the web, and theirs here. Connections has its own tab.
 */

export function SettingsScreen() {
  const palette = usePalette()
  const connection = useApp((s) => s.connection)
  const speakReplies = useApp((s) => s.speakReplies)
  const timing = useApp((s) => s.voice.timing)
  const agents = useApp((s) => s.agents)
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const [mic, setMic] = useState(talk.micPermission())
  const [confirmUnpair, setConfirmUnpair] = useConfirm()
  const [checking, setChecking] = useState(false)
  const settings = useHubResource<SharedSettings>('/api/settings', ['settings'])
  const cast = useHubResource<{ agents: CastMember[] }>('/api/agents', ['names'])
  const actionUsed = useActionButtonLastUsed()
  const notifications = useHubResource<NotificationsView>('/api/notifications', ['notifications'])
  const notify = notifications.state.kind === 'ready' ? notifications.state.value : null
  const [notifySetUp] = useSetUp(notify)
  const expiry = expiryLine(appExpiresAt())

  const check = async () => {
    setChecking(true)
    await refreshConnection()
    setChecking(false)
  }

  const askMic = async () => {
    if (mic === 'denied') {
      await Linking.openURL('app-settings:')
      return
    }
    await talk.requestMic()
    setMic(talk.micPermission())
  }

  const unpair = async () => {
    if (!confirmUnpair) {
      haptic('warning')
      return setConfirmUnpair(true)
    }
    try {
      // Tell the Mac first, so it drops this phone's key; unpair here either way.
      await hubFetch('/api/devices/me', { method: 'DELETE' })
    } catch {
      // The Mac may be unreachable; it can remove this phone from its own list.
    }
    unlink()
  }

  const hubName = connection.state === 'unpaired' ? '' : connection.hub.name
  const status =
    connection.state === 'online'
      ? `Connected${connection.via === 'tailscale' ? ' over Tailscale' : ' on this network'}`
      : connection.state === 'checking'
        ? 'Checking…'
        : connection.state === 'unauthorized'
          ? 'This iPhone was removed on the Mac'
          : 'Can’t reach it. Is the Mac awake, and Tailscale on?'

  const online = connection.state === 'online'
  const language = settings.state.kind === 'ready' ? languageTitle(settings.state.value.replyLanguage.value) : undefined
  const names = cast.state.kind === 'ready' ? cast.state.value.agents.map((a) => a.shortName).join(', ') : undefined
  const timings = timing
    ? [
        timing.heard !== undefined ? `heard you in ${seconds(timing.heard)}` : null,
        timing.firstSentence !== undefined ? `first words in ${seconds(timing.firstSentence)}` : null,
        timing.firstAudio !== undefined ? `her voice in ${seconds(timing.firstAudio)}` : null,
      ]
        .filter(Boolean)
        .join(', ')
    : ''

  return (
    <Page header={<Header title="Settings" />}>
      {expiry ? (
        <Section>
          <Row icon={<RowSymbol name="clock.badge.exclamationmark" color={palette.warn} />} title={expiry} detail="Install Nefarith again from your Mac. Your chats and pairing stay." last />
        </Section>
      ) : null}

      <Section header="Your Mac" footer={connection.state === 'online' ? `Using ${connection.url.replace(/^https?:\/\//, '')}` : undefined}>
        <Row icon={<RowSymbol name="wifi" color={hex('#64A8FF')} />} title={hubName} detail={status} value={connection.state === 'online' ? `${connection.ms} ms` : undefined} />
        <Row
          icon={<RowSymbol name="cellularbars" color={hex('#6FC7C1')} />}
          title="Connection"
          detail={timings ? `Last reply: ${timings}` : 'Check how fast your Mac answers'}
          right={<Button title={checking ? 'Checking…' : 'Check'} small glass disabled={checking} onPress={() => void check()} />}
          last
        />
      </Section>

      <Section header="Talking" footer="Spoken messages always get a spoken reply.">
        <Row
          icon={<RowSymbol name="mic.fill" color={hex('#FF6961')} />}
          title="Microphone"
          detail={mic === 'granted' ? 'Allowed' : mic === 'denied' ? 'Turned off in Settings' : 'Not asked yet'}
          right={
            mic === 'granted' ? (
              <Icon name="checkmark.circle.fill" size={20} color={palette.good} />
            ) : (
              <Button title={mic === 'denied' ? 'Open Settings' : 'Allow'} small glass onPress={() => void askMic()} />
            )
          }
        />
        <Row icon={<RowSymbol name="speaker.wave.2" color={hex('#FFC163')} />} title="Read typed replies out loud" right={<Toggle on={speakReplies} onChange={setSpeakReplies} />} last />
      </Section>

      <TalkOverSection />

      <Section header="Shared with your Mac" footer="Changes here show on your Mac and the web, and theirs show here.">
        <Row
          icon={<RowSymbol name="text.bubble" color={hex('#64A8FF')} />}
          title="Language"
          detail={language ? `Replies: ${language}` : online ? 'Loading…' : 'Shown when your Mac is reachable'}
          chevron
          onPress={online ? () => navigation.push('Language') : undefined}
        />
        <Row
          icon={<RowSymbol name="person.crop.circle" color={hex('#F0899B')} />}
          title="Nicknames"
          detail={names ?? (online ? 'Loading…' : 'Shown when your Mac is reachable')}
          right={<FaceStack agents={agents} />}
          chevron
          onPress={online ? () => navigation.push('Nicknames') : undefined}
          last
        />
      </Section>

      <Section>
        <Row
          icon={<RowSymbol name="bell.badge" color={hex('#FF6961')} />}
          title="Notifications"
          detail={notify ? statusLine(notify, notifySetUp) : online && notifications.state.kind === 'loading' ? 'Loading…' : 'Shown when your Mac is reachable'}
          chevron
          onPress={() => navigation.push('Notifications')}
          last
        />
      </Section>

      <SavedSpeechSection />

      <ActionButtonSection lastUsed={actionUsed} />

      <View layout={{ gap: space.s }}>
        <Card>
          <Row title={confirmUnpair ? 'Tap Again to Unpair' : 'Unpair This iPhone'} destructive onPress={() => void unpair()} last />
        </Card>
        <Footnote>
          {confirmUnpair ? 'This iPhone stops talking to your Mac. You can pair again from Settings › iPhone on the Mac.' : 'Voices and thinking run on your Mac.'}
        </Footnote>
      </View>
    </Page>
  )
}

/** Their faces, overlapping, for the Nicknames row. */
function FaceStack({ agents }: { agents: Agent[] }) {
  const palette = usePalette()
  return (
    <View layout={{ flexDirection: 'row' }}>
      {agents.map((agent, index) => (
        <View key={agent.id} layout={{ marginLeft: index ? -6 : 0, padding: 1.5 }} style={{ background: palette.cell, cornerRadius: 13.5 }}>
          <Face agent={agent} size={24} />
        </View>
      ))}
    </View>
  )
}

function seconds(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}

/** When the Action button (or the Control, Siri, Shortcuts) last started a conversation; read again every half minute. */
function useActionButtonLastUsed(): number {
  const [at, setAt] = useState(() => talk.actionButtonLastUsed())
  useEffect(() => {
    const timer = setInterval(() => setAt(talk.actionButtonLastUsed()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return at
}

/** The Action button's orange. */
const ACTION = hex('#FF9F0A')

/**
 * iOS doesn't let apps see what the Action button is set to, so it counts as set up once it has
 * started a conversation here. Until then, the steps; after, they fold under "How to change it".
 */
function ActionButtonSection({ lastUsed }: { lastUsed: number }) {
  const palette = usePalette()
  const used = lastUsed > 0
  const [open, setOpen] = useState(false)
  const steps = (
    <View layout={{ gap: space.m, padding: 16 }}>
      <Step n={1} text="Open Settings › Action Button." />
      <Step n={2} text="Swipe to Controls, then choose Nefarith › Talk to Nefarith." />
      <View layout={{ flexDirection: 'row' }}>
        <Button title="Open Settings" small glass onPress={() => void Linking.openURL('App-prefs:')} />
      </View>
    </View>
  )
  return (
    <Section header="Action button" footer={used ? 'Press and hold it to talk, even with the screen locked.' : 'iPhone 15 Pro and later. iOS only lets you set this yourself.'}>
      {used ? (
        <>
          <Row icon={<RowSymbol name="mic.fill" color={ACTION} />} title="Set up" detail={`Last used ${relativeTime(new Date(lastUsed).toISOString())}`} right={<Icon name="checkmark.circle.fill" size={20} color={palette.good} />} />
          <Row icon={<RowSymbol name="info.circle" color={hex('#A29DB3')} />} title="How to change it" right={<Icon name={open ? 'chevron.up' : 'chevron.down'} size={13} color={palette.tertiary} />} onPress={() => setOpen((was) => !was)} last={!open} />
          {open ? steps : null}
        </>
      ) : (
        <>
          <Row icon={<RowSymbol name="mic.fill" color={ACTION} />} title="Press and hold it to talk, even with the screen locked." />
          {steps}
        </>
      )}
    </Section>
  )
}
