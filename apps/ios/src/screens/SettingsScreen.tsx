import { useCallback, useEffect, useState } from 'react'
import { Linking } from 'nitro-ui-core'
import { Text } from 'nitro-ui-renderer'
import { Dot, Page, Row, Section, Toggle, usePalette } from '../components/ui'
import { hubFetch, hubJson } from '../hub'
import { refreshConnection, setSpeakReplies, unlink, useApp } from '../state'
import { talk } from '../talk'
import { space } from '../theme'

/**
 * The phone's settings: which Mac it talks to and how well, talking, the Action button, and
 * what the companions can reach through your Mac. Sign-ins and switches stay on the Mac.
 */

type ConnectorRow = { id: string; name: string; status: string; enabled: boolean; statusText?: string | null }

export function SettingsScreen() {
  const palette = usePalette()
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
      ? { text: `Connected${connection.via === 'tailscale' ? ' over Tailscale' : ' on this network'} · ${connection.ms} ms`, color: palette.good }
      : connection.state === 'checking'
        ? { text: 'Checking…', color: palette.tertiary }
        : connection.state === 'unauthorized'
          ? { text: 'This iPhone was removed on the Mac', color: palette.danger }
          : { text: 'Can’t reach it. Is the Mac awake, and Tailscale on?', color: palette.warn }

  const on = connectors?.filter((c) => c.enabled && c.status === 'ready') ?? []
  const off = connectors?.filter((c) => !(c.enabled && c.status === 'ready')) ?? []

  return (
    <Page>
      <Section header="Your Mac" footer={connection.state === 'online' ? `Using ${connection.url}` : undefined}>
        <Row title={hubName} detail={status.text} right={<Dot color={status.color} size={10} />} />
        <Row title={checking ? 'Checking…' : 'Check again'} onPress={() => void check()} last={!timing} />
        {timing ? (
          <Row
            title="Last reply"
            detail={[
              timing.heard !== undefined ? `heard you in ${seconds(timing.heard)}` : null,
              timing.firstSentence !== undefined ? `first words ${seconds(timing.firstSentence)}` : null,
              timing.firstAudio !== undefined ? `her voice ${seconds(timing.firstAudio)}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
            last
          />
        ) : null}
      </Section>

      <Section header="Talking" footer="Spoken messages always get a spoken reply.">
        <Row
          title="Microphone"
          detail={mic === 'granted' ? 'Allowed' : mic === 'denied' ? 'Turned off in Settings' : 'Not asked yet'}
          right={mic === 'granted' ? <Dot color={palette.good} size={10} /> : undefined}
          onPress={mic === 'granted' ? undefined : () => void askMic()}
        />
        <Row title="Read typed replies out loud" right={<Toggle on={speakReplies} onChange={setSpeakReplies} />} last />
      </Section>

      <Section
        header="Action button"
        footer="iPhone 15 Pro and later. iOS lets you choose this yourself: Settings › Action Button, swipe to Controls, then pick Nefarith › Talk to Nefarith. Press and hold the button to talk; she answers out loud, even with the screen locked."
      >
        <Row title="Open Settings" onPress={() => void Linking.openURL('App-prefs:')} last />
      </Section>

      <Section header="What they can use" footer="Through your Mac. Sign in and switch these on in Nefarith › Settings › Connections on the Mac.">
        {connectors === null ? (
          <Row title={connection.state === 'online' ? 'Loading…' : 'Shown when your Mac is reachable'} last />
        ) : (
          [...on, ...off].map((connector, index, all) => (
            <Row
              key={connector.id}
              title={connector.name}
              value={connector.enabled ? (connector.status === 'ready' ? 'On' : (connector.statusText ?? 'Needs setup on the Mac')) : 'Off'}
              last={index === all.length - 1}
            />
          ))
        )}
      </Section>

      <Section footer={confirmUnpair ? 'Tap again to unpair. You can pair again from Settings › iPhone on your Mac.' : undefined}>
        <Row title={confirmUnpair ? 'Unpair this iPhone?' : 'Unpair this iPhone'} destructive onPress={() => void unpair()} last />
      </Section>

      <Text fontSize={13} color={palette.tertiary} textAlign="center" iosRenderer="label" layout={{ marginTop: space.s }}>
        Nefarith for iPhone · voices and thinking run on your Mac
      </Text>
    </Page>
  )
}

function seconds(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}
