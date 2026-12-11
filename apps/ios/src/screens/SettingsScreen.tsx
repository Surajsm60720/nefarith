import { useEffect, useState } from 'react'
import { Linking } from 'nitro-ui-core'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { Button, Card, controlTint, Dot, Footnote, Header, Page, relativeTime, Row, Section, Step, Icon, SymbolTile, Toggle, useOnStage, usePalette } from '../components/ui'
import { Disclosure } from '../components/settingsKit'
import { hubFetch } from '../hub'
import { refreshConnection, setSpeakReplies, unlink, useApp } from '../state'
import { talk } from '../talk'
import { hex, space } from '../theme'
import { languageTitle, useHubResource, type CastMember, type ConnectorList, type SharedSettings } from './settings/shared'
import { useLock } from '../lock'
import { isLocked } from '../lockWords'

/**
 * The phone's settings: which Mac it talks to and how well, talking, the reply language and
 * nicknames (shared with the Mac), the Action button, and connectors. Language, nicknames and
 * connectors live on the hub, so a change here shows on the Mac and the web, and theirs here.
 * Tokens and sign-ins stay on the Mac.
 */

/** Tile colours, as in the Mac's Settings sidebar. */
const TILE = {
  mac: hex('#5E5CE6'),
  timing: hex('#64D2FF'),
  mic: hex('#FF375F'),
  speak: hex('#FF9F0A'),
  action: hex('#8E8E93'),
  actionSet: hex('#30D158'),
  connector: hex('#30B0C7'),
  language: hex('#0A84FF'),
  names: hex('#BF5AF2'),
  voice: hex('#FF375F'),
}

export function SettingsScreen() {
  const palette = usePalette()
  const her = useOnStage()
  const connection = useApp((s) => s.connection)
  const speakReplies = useApp((s) => s.speakReplies)
  const timing = useApp((s) => s.voice.timing)
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const [mic, setMic] = useState(talk.micPermission())
  const [confirmUnpair, setConfirmUnpair] = useState(false)
  const [checking, setChecking] = useState(false)
  const settings = useHubResource<SharedSettings>('/api/settings', ['settings'])
  const cast = useHubResource<{ agents: CastMember[] }>('/api/agents', ['names'])
  const list = useHubResource<ConnectorList>('/api/connectors', ['connectors', 'settings'])
  const actionUsed = useActionButtonLastUsed()
  const lock = useLock()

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
    if (!confirmUnpair) return setConfirmUnpair(true)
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
      ? { text: `Connected${connection.via === 'tailscale' ? ' over Tailscale' : ' on this network'}`, color: palette.good }
      : connection.state === 'checking'
        ? { text: 'Checking…', color: palette.tertiary }
        : connection.state === 'unauthorized'
          ? { text: 'This iPhone was removed on the Mac', color: palette.danger }
          : { text: 'Can’t reach it. Is the Mac awake, and Tailscale on?', color: palette.warn }

  const online = connection.state === 'online'
  const language = settings.state.kind === 'ready' ? languageTitle(settings.state.value.replyLanguage.value) : undefined
  const names = cast.state.kind === 'ready' ? cast.state.value.agents.map((a) => a.shortName).join(', ') : undefined
  const connectors = list.state.kind === 'ready' ? list.state.value : null
  const onCount = connectors?.connectors.filter((c) => c.enabled && c.status === 'ready').length ?? 0
  const needsSetup = connectors?.connectors.filter((c) => c.enabled && c.status !== 'ready').length ?? 0
  const connectorsLine = !connectors
    ? online
      ? 'Loading…'
      : 'Shown when your Mac is reachable'
    : !connectors.master.enabled
      ? 'Turned off'
      : [`${onCount} on`, needsSetup ? `${needsSetup} need${needsSetup === 1 ? 's' : ''} setup` : null].filter(Boolean).join(' · ')
  const timings = timing
    ? [
        timing.heard !== undefined ? `Heard you in ${seconds(timing.heard)}` : null,
        timing.firstSentence !== undefined ? `first words ${seconds(timing.firstSentence)}` : null,
        timing.firstAudio !== undefined ? `her voice ${seconds(timing.firstAudio)}` : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : ''

  return (
    <Page header={<Header symbol="gearshape.fill" title="Settings" subtitle={hubName ? `Paired with ${hubName}` : undefined} tint={controlTint(her)} />}>
      <Section header="Your Mac" footer={connection.state === 'online' ? `Using ${connection.url}` : undefined}>
        <Row
          icon={<SymbolTile name="desktopcomputer" color={TILE.mac} />}
          title={hubName}
          detail={status.text}
          right={
            <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Dot color={status.color} size={8} />
              {connection.state === 'online' ? (
                <Text fontSize={15} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
                  {`${connection.ms} ms`}
                </Text>
              ) : null}
            </View>
          }
        />
        <Row
          icon={<SymbolTile name="arrow.clockwise" color={TILE.timing} />}
          title="Connection"
          detail={timings ? `Last reply: ${timings}` : 'Talk once to see how quick replies are.'}
          right={<Button title={checking ? 'Checking…' : 'Check'} small disabled={checking} onPress={() => void check()} />}
          last
        />
      </Section>

      <Section header="Talking" footer="Spoken messages always get a spoken reply.">
        <Row
          icon={<SymbolTile name="mic.fill" color={TILE.mic} />}
          title="Microphone"
          detail={mic === 'granted' ? 'Allowed' : mic === 'denied' ? 'Turned off in Settings' : 'Not asked yet'}
          right={
            mic === 'granted' ? (
              <Icon name="checkmark.circle.fill" size={20} color={palette.good} />
            ) : (
              <Button title={mic === 'denied' ? 'Open Settings' : 'Allow'} small onPress={() => void askMic()} />
            )
          }
        />
        <Row
          icon={<SymbolTile name="speaker.wave.2.fill" color={TILE.speak} />}
          title="Read typed replies out loud"
          right={<Toggle on={speakReplies} onChange={setSpeakReplies} />}
          last
        />
      </Section>

      <Section header="Shared with your Mac" footer="Changes here show on your Mac and the web, and theirs show here.">
        <Row
          icon={<SymbolTile name="character.bubble.fill" color={TILE.language} />}
          title="Language"
          detail={language ? `Replies: ${language}` : online ? 'Loading…' : 'Shown when your Mac is reachable'}
          chevron
          onPress={online ? () => navigation.push('Language') : undefined}
        />
        <Row
          icon={<SymbolTile name="person.2.fill" color={TILE.names} />}
          title="Nicknames"
          detail={names ?? (online ? 'Loading…' : 'Shown when your Mac is reachable')}
          chevron
          onPress={online ? () => navigation.push('Nicknames') : undefined}
        />
        <Row
          icon={<SymbolTile name="person.wave.2.fill" color={TILE.voice} />}
          title="Your voice"
          detail={
            !online
              ? 'Shown when your Mac is reachable'
              : !lock
                ? 'Knowing your voice, and the lock'
                : !lock.on
                  ? 'Lock is off'
                  : isLocked(lock)
                    ? 'Locked'
                    : 'Unlocked on this iPhone'
          }
          chevron
          onPress={online ? () => navigation.push('YourVoice') : undefined}
        />
        <Row
          icon={<SymbolTile name="powerplug.fill" color={TILE.connector} />}
          title="Connections"
          detail={connectorsLine}
          chevron
          onPress={online ? () => navigation.push('Connectors') : undefined}
          last
        />
      </Section>

      <ActionButtonCard lastUsed={actionUsed} />

      <View layout={{ gap: space.s }}>
        <Button
          title={confirmUnpair ? 'Tap Again to Unpair' : 'Unpair This iPhone'}
          symbol={confirmUnpair ? 'exclamationmark.triangle.fill' : 'iphone.slash'}
          destructive
          prominent={confirmUnpair}
          tint={confirmUnpair ? palette.danger : undefined}
          onPress={() => void unpair()}
        />
        {confirmUnpair ? (
          <View layout={{ gap: space.s }}>
            <Footnote>This iPhone stops talking to your Mac. You can pair again from Settings › iPhone on the Mac.</Footnote>
            <Button title="Keep It Paired" small onPress={() => setConfirmUnpair(false)} />
          </View>
        ) : null}
      </View>

      <Text fontSize={13} color={palette.tertiary} textAlign="center" iosRenderer="label">
        Voices and thinking run on your Mac.
      </Text>
    </Page>
  )
}

function SectionTitle({ children }: { children: string }) {
  const palette = usePalette()
  return (
    <Text fontSize={13} fontWeight="semibold" color={palette.secondary} numberOfLines={1} iosRenderer="core-text" layout={{ paddingHorizontal: space.xs }}>
      {children}
    </Text>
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

/**
 * iOS doesn't let apps see what the Action button is set to, so it counts as set up once it has
 * started a conversation here. Until then, the steps; after, they fold away.
 */
function ActionButtonCard({ lastUsed }: { lastUsed: number }) {
  const palette = usePalette()
  const used = lastUsed > 0
  const steps = (
    <View layout={{ gap: space.m }}>
      <Step n={1} text="Open Settings › Action Button." />
      <Step n={2} text="Swipe to Controls, then choose Nefarith › Talk to Nefarith." />
      <Button title="Open Settings" symbol="arrow.up.forward.app" onPress={() => void Linking.openURL('App-prefs:')} />
    </View>
  )
  return (
    <View layout={{ gap: space.s }}>
      <SectionTitle>Action button</SectionTitle>
      <Card padded>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.m }}>
          <SymbolTile name="button.horizontal.top.press.fill" color={used ? TILE.actionSet : TILE.action} />
          <View layout={{ flex: 1, gap: 2 }}>
            <Text fontSize={17} color={palette.label} lineHeight={22} iosRenderer="label">
              {used ? 'Set up' : 'Press and hold it to talk, even with the screen locked.'}
            </Text>
            {used ? (
              <Text fontSize={14} color={palette.secondary} lineHeight={19} iosRenderer="label">
                {`Last used ${relativeTime(new Date(lastUsed).toISOString())}`}
              </Text>
            ) : null}
          </View>
          {used ? <Icon name="checkmark.circle.fill" size={20} color={palette.good} /> : null}
        </View>
        {used ? <Disclosure title="How to change it">{steps}</Disclosure> : steps}
      </Card>
      <Footnote>{used ? 'Press and hold it to talk, even with the screen locked.' : 'iPhone 15 Pro and later. iOS only lets you set this yourself.'}</Footnote>
    </View>
  )
}
