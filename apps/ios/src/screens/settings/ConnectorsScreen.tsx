import { useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../../App'
import { Callout, Row, Section, SymbolTile, Toggle, usePalette } from '../../components/ui'
import { RowNote, SubPage } from '../../components/settingsKit'
import { hubJson } from '../../hub'
import { hex } from '../../theme'
import { connectorSymbol, grouped, messageOf, useHubResource, type Connector, type ConnectorList } from './shared'

/**
 * Settings › Connections: the master switch and every connector by kind, as on the Mac. Tap one
 * for its page. Tokens and sign-ins are added on the Mac.
 */

export const CONNECTOR_TILE = hex('#30B0C7')
const QUIET_TILE = hex('#8E8E93')

/** The line under a connector's name in the list. */
export function connectorLine(connector: Connector): string {
  if (!connector.enabled) return 'Off'
  if (connector.status === 'ready') return connector.allowChanges ? 'On · can make changes' : 'On'
  return connector.statusText
}

export function connectorTile(connector: Connector): number {
  return connector.enabled && connector.status === 'ready' ? CONNECTOR_TILE : QUIET_TILE
}

export function ConnectorsScreen() {
  const palette = usePalette()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const list = useHubResource<ConnectorList>('/api/connectors', ['connectors', 'settings'])
  const [problem, setProblem] = useState<string | null>(null)

  const setMaster = async (on: boolean) => {
    if (list.state.kind !== 'ready') return
    const before = list.state.value
    list.set({ ...before, master: { ...before.master, enabled: on } })
    setProblem(null)
    try {
      await hubJson('/api/settings', { method: 'PATCH', body: { connectors: on ? 'on' : 'off' } })
      await list.reload()
    } catch (error) {
      list.set(before)
      setProblem(messageOf(error))
    }
  }

  if (list.state.kind !== 'ready') {
    return (
      <SubPage>
        {list.state.kind === 'failed' ? (
          <Callout symbol="wifi.exclamationmark" text={list.state.message} color={palette.warn} />
        ) : (
          <View layout={{ padding: 16 }}>
            <RowNote text="Loading…" tone="quiet" />
          </View>
        )}
      </SubPage>
    )
  }

  const { master, connectors } = list.state.value
  const forced = master.source === 'env'

  return (
    <SubPage>
      <Section
        footer={forced ? 'Turned off where the hub runs (NEF_CONNECTORS=0).' : 'Each one stays off until you turn it on. Tokens and sign-ins stay on your Mac.'}
      >
        <Row
          icon={<SymbolTile name="powerplug.fill" color={master.enabled ? CONNECTOR_TILE : QUIET_TILE} />}
          title="Let them use connectors"
          right={forced ? undefined : <Toggle on={master.enabled} onChange={(on) => void setMaster(on)} />}
          last
        />
      </Section>
      {problem ? <Callout symbol="exclamationmark.triangle.fill" text={problem} color={palette.warn} /> : null}
      {connectors.length === 0 ? (
        <Section>
          <Row title="The hub has no connectors yet." last />
        </Section>
      ) : (
        grouped(connectors).map((group) => (
          <Section key={group.title} header={group.title}>
            {group.connectors.map((connector, index) => (
              <Row
                key={connector.id}
                icon={<SymbolTile name={connectorSymbol(connector.id)} color={connectorTile(connector)} />}
                title={connector.name}
                detail={master.enabled ? connectorLine(connector) : 'Connectors are off'}
                chevron
                onPress={() => navigation.push('Connector', { id: connector.id, title: connector.name })}
                last={index === group.connectors.length - 1}
              />
            ))}
          </Section>
        ))
      )}
    </SubPage>
  )
}
