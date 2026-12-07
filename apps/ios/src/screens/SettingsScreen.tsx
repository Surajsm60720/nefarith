import { useCallback, useEffect, useState } from 'react'
import { Linking } from 'nitro-ui-core'
import { Text, View } from 'nitro-ui-renderer'
import { Button, Card, controlTint, Dot, Footnote, Header, Page, Row, Section, Step, Icon, SymbolTile, Toggle, useOnStage, usePalette } from '../components/ui'
import { hubFetch, hubJson } from '../hub'
import { refreshConnection, setSpeakReplies, unlink, useApp } from '../state'
import { talk } from '../talk'
import { hex, space } from '../theme'

/**
 * The phone's settings: which Mac it talks to and how well, talking, the Action button, and
 * what the companions can reach through your Mac. Sign-ins and switches stay on the Mac.
 */

type ConnectorRow = { id: string; name: string; status: string; enabled: boolean; statusText?: string | null }

/** Tile colours, as in the Mac's Settings sidebar. */
const TILE = {
  mac: hex('#5E5CE6'),
  timing: hex('#64D2FF'),
  mic: hex('#FF375F'),
  speak: hex('#FF9F0A'),
  action: hex('#8E8E93'),
  connector: hex('#30B0C7'),
}

export function SettingsScreen() {
  const palette = usePalette()
  const her = useOnStage()
  const connection = useApp((s) => s.connection)
  const speakReplies = useApp((s) => s.speakReplies)
  const timing = useApp((s) => s.voice.timing)
  const [mic, setMic] = useState(talk.micPermission())
  const [connectors, setConnectors] = useState<ConnectorRow[] | null>(null)
  const [confirmUnpair, setConfirmUnpair] = useState(false)
  const [checking, setChecking] = useState(false)

  const loadConnectors = useCallback(async () => {
    try {
      const body = await hubJson<{ connectors: ConnectorRow[] }>('/api/connectors')
      setConnectors(body.connectors)
    } catch {
      setConnectors(null)
    }
  }, [])

  useEffect(() => {
    if (connection.state === 'online') void loadConnectors()
  }, [connection.state, loadConnectors])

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

  const on = connectors?.filter((c) => c.enabled && c.status === 'ready') ?? []
  const off = connectors?.filter((c) => !(c.enabled && c.status === 'ready')) ?? []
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

      <View layout={{ gap: space.s }}>
        <SectionTitle>Action button</SectionTitle>
        <Card padded>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.m }}>
            <SymbolTile name="button.horizontal.top.press.fill" color={TILE.action} />
            <Text fontSize={17} color={palette.label} lineHeight={22} layout={{ flex: 1 }} iosRenderer="label">
              Press and hold it to talk, even with the screen locked.
            </Text>
          </View>
          <Step n={1} text="Open Settings › Action Button." />
          <Step n={2} text="Swipe to Controls, then choose Nefarith › Talk to Nefarith." />
          <Button title="Open Settings" symbol="arrow.up.forward.app" onPress={() => void Linking.openURL('App-prefs:')} />
        </Card>
        <Footnote>iPhone 15 Pro and later. iOS only lets you set this yourself.</Footnote>
      </View>

      <Section header="What they can use" footer="Through your Mac. Sign in and switch these on in Nefarith › Settings › Connections on the Mac.">
        {connectors === null ? (
          <Row title={connection.state === 'online' ? 'Loading…' : 'Shown when your Mac is reachable'} last />
        ) : connectors.length === 0 ? (
          <Row title="None set up yet" last />
        ) : (
          [...on, ...off].map((connector, index, all) => {
            const ready = connector.enabled && connector.status === 'ready'
            return (
              <Row
                key={connector.id}
                icon={<SymbolTile name={connectorSymbol(connector.id)} color={ready ? TILE.connector : hex('#8E8E93')} />}
                title={connector.name}
                value={connector.enabled ? (ready ? 'On' : (connector.statusText ?? 'Needs setup on the Mac')) : 'Off'}
                last={index === all.length - 1}
              />
            )
          })
        )}
      </Section>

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

/** A symbol for each of the hub's connectors, by id. */
function connectorSymbol(id: string): string {
  if (/calendar/.test(id)) return 'calendar'
  if (/weather/.test(id)) return 'cloud.sun.fill'
  if (/gmail|mail/.test(id)) return 'envelope.fill'
  if (/github/.test(id)) return 'chevron.left.forwardslash.chevron.right'
  if (/anime|anilist|myanimelist/.test(id)) return 'play.tv.fill'
  if (/grafana|prometheus|metrics/.test(id)) return 'chart.xyaxis.line'
  if (/uptime/.test(id)) return 'waveform.path.ecg'
  if (/system/.test(id)) return 'cpu'
  if (/http/.test(id)) return 'globe'
  if (/google/.test(id)) return 'g.circle.fill'
  return 'puzzlepiece.extension.fill'
}

function seconds(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}
