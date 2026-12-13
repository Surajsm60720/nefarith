import { useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../../App'
import { Button, Callout, controlTint, Header, Page, Row, Section, SymbolTile, Toggle, useOnStage, usePalette } from '../../components/ui'
import { RowNote, SubPage } from '../../components/settingsKit'
import { hubJson } from '../../hub'
import { useApp } from '../../state'
import { CONNECTOR_TILE, ConnectorIcon, QUIET_TILE } from './ConnectorIcon'
import { grouped, messageOf, useHubResource, type Connector, type ConnectorList } from './shared'

/**
 * Connections (its own tab): the master switch and every connector by kind, as on the Mac. Tap one
 * for its page. Tokens and sign-ins are added on the Mac.
 */

/** The line under a connector's name in the list. */
export function connectorLine(connector: Connector): string {
  if (!connector.enabled) return 'Off'
  if (connector.status === 'ready') return connector.allowChanges ? 'On · can make changes' : 'On'
  return connector.statusText
}

/** MCP servers and connectors from a manifest: what kind, under the name. */
export function connectorKindLine(connector: Connector): string | null {
  if (connector.mcp) return connector.mcp.transport === 'http' ? 'MCP server' : 'MCP server on your Mac'
  if (connector.kind === 'plugin' || connector.plugin) return 'From a manifest'
  return null
}

/** The Connections tab: the same list under a page header, as Chats and Settings have. */
export function ConnectionsTab() {
  const her = useOnStage()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const online = useApp((s) => s.connection.state === 'online')
  return (
    <Page
      header={
        <Header
          symbol="powerplug.fill"
          title="Connections"
          subtitle="What they can look up and do for you"
          tint={controlTint(her)}
          trailing={<Button title="Add" symbol="plus" small prominent tint={controlTint(her)} disabled={!online} onPress={() => navigation.push('AddConnector')} />}
        />
      }
    >
      <ConnectorsList />
    </Page>
  )
}

/** Connections pushed on the stack (from a link elsewhere). */
export function ConnectorsScreen() {
  return (
    <SubPage>
      <ConnectorsList />
    </SubPage>
  )
}

function ConnectorsList() {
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
    return list.state.kind === 'failed' ? (
      <Callout symbol="wifi.exclamationmark" text={list.state.message} color={palette.warn} />
    ) : (
      <View layout={{ padding: 16 }}>
        <RowNote text="Loading…" tone="quiet" />
      </View>
    )
  }

  const { master, connectors } = list.state.value
  const forced = master.source === 'env'

  return (
    <>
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
                icon={<ConnectorIcon connector={connector} />}
                title={connector.name}
                detail={[connectorKindLine(connector), master.enabled ? connectorLine(connector) : 'Connectors are off'].filter(Boolean).join(' · ')}
                chevron
                onPress={() => navigation.push('Connector', { id: connector.id, title: connector.name })}
                last={index === group.connectors.length - 1}
              />
            ))}
          </Section>
        ))
      )}
    </>
  )
}
