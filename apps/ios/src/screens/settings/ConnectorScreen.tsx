import { useEffect, useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../../App'
import { Button, Callout, Divider, Dot, Footnote, Icon, relativeTime, Row, Section, Toggle, useConfirm, usePalette, type Palette } from '../../components/ui'
import { Field, RowNote, SubPage } from '../../components/settingsKit'
import { hubJson } from '../../hub'
import { space } from '../../theme'
import { ConnectorIcon } from './ConnectorIcon'
import { messageOf, syncWords, useHubResource, type Connector, type ConnectorList, type ConnectorMcp, type ConnectorSync } from './shared'
import { font } from '../../typeScale'

/**
 * One connector, as on the Mac's Settings › Connections page for it: its switch, the account,
 * its setup, Allow changes, what she can look up and change, and its status with Check.
 * Tokens and sign-ins are the Mac's: this page says whether they're there, never what they are.
 * LifeOS adds its sync folder (picked on the Mac), its last snapshot, and what became of the changes sent to it.
 */

type Check = { ok: boolean; detail?: string; error?: string }

export function ConnectorScreen({ route }: { route: { params: RootRoutes['Connector'] } }) {
  const palette = usePalette()
  const list = useHubResource<ConnectorList>('/api/connectors', ['connectors', 'settings'])
  const [problem, setProblem] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [check, setCheck] = useState<Check | null>(null)
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()

  // Opened from a link, the bar doesn't know its name yet.
  const name = list.state.kind === 'ready' ? list.state.value.connectors.find((c) => c.id === route.params.id)?.name : undefined
  useEffect(() => {
    if (name && name !== route.params.title) navigation.setParams({ title: name })
  }, [name, navigation, route.params.title])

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

  const masterOn = list.state.value.master.enabled
  const connector = list.state.value.connectors.find((c) => c.id === route.params.id)
  if (!connector) {
    return (
      <SubPage>
        <Callout symbol="questionmark.circle" text="The hub no longer lists this connector." color={palette.warn} />
      </SubPage>
    )
  }

  /** Change it on the hub; the page shows the hub's answer, or why not. */
  const patch = async (body: Record<string, unknown>): Promise<boolean> => {
    setProblem(null)
    try {
      const next = await hubJson<Connector>(`/api/connectors/${connector.id}`, { method: 'PATCH', body })
      if (list.state.kind === 'ready') {
        list.set({ ...list.state.value, connectors: list.state.value.connectors.map((c) => (c.id === next.id ? next : c)) })
      }
      return true
    } catch (error) {
      setProblem(messageOf(error))
      return false
    }
  }

  const runCheck = async () => {
    setChecking(true)
    setCheck(null)
    try {
      setCheck(await hubJson<Check>(`/api/connectors/${connector.id}/check`, { method: 'POST' }))
    } catch (error) {
      setCheck({ ok: false, error: messageOf(error) })
    }
    setChecking(false)
    void list.reload()
  }

  const reads = connector.actions.filter((a) => a.tier === 'read')
  const changes = connector.actions.filter((a) => a.tier !== 'read')
  const writes = changes.filter((a) => a.tier === 'write')
  const signsIn = connector.auth.kind === 'oauth'
  // Every change is read back and waits for a yes (LifeOS): no "Ask me first" to turn off.
  const alwaysAsks = writes.length > 0 && writes.every((a) => a.alwaysAsk === true)
  // LifeOS's folder shows with its sync status, not as a setup field.
  const setup = connector.sync ? { ...connector, config: connector.config.filter((f) => f.type !== 'folder') } : connector

  return (
    <SubPage>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.m, paddingHorizontal: space.xs }}>
        <ConnectorIcon connector={connector} size={48} />
        <View layout={{ flex: 1, gap: 2 }}>
          <Text {...font.section} color={palette.label} numberOfLines={1} iosRenderer="core-text">
            {connector.name}
          </Text>
          <Text {...font.subtitle} color={palette.secondary} iosRenderer="label">
            {connector.blurb}
          </Text>
        </View>
        {masterOn ? <Toggle on={connector.enabled} onChange={(on) => void patch({ enabled: on })} /> : null}
      </View>
      {masterOn ? null : <Callout symbol="powerplug" text="Connectors are turned off. Turn them on in Connections." color={palette.warn} />}
      {problem ? <Callout symbol="exclamationmark.triangle.fill" text={problem} color={palette.warn} /> : null}

      {signsIn ? <AccountSection connector={connector} /> : null}

      {connector.sync ? <SyncSection sync={connector.sync} /> : null}

      {setup.config.length || setup.secrets.length ? <SetupSection connector={setup} onSave={(config) => patch({ config })} /> : null}

      {changes.length ? (
        <Section header="Changes">
          <Row
            title="Allow changes"
            detail={
              !connector.allowChanges
                ? 'She only reads. Drafts and changes are refused.'
                : connector.sync
                  ? 'She reads each change back and waits for your yes. LifeOS makes it the next time it opens.'
                  : alwaysAsks
                    ? 'She reads each change back and waits for your yes.'
                    : connector.askFirst || !writes.length
                      ? 'Drafts happen when you ask for one. Anything that changes your data waits for your yes.'
                      : 'Drafts and changes happen when you ask for them.'
            }
            right={<Toggle on={connector.allowChanges} onChange={(on) => void patch({ allowChanges: on })} />}
            last={!(connector.allowChanges && writes.length && !alwaysAsks)}
          />
          {connector.allowChanges && writes.length && !alwaysAsks ? (
            <Row
              title="Ask me first"
              detail={
                connector.askFirst
                  ? 'She reads each change back and waits for your yes. Turn this off on your Mac.'
                  : 'Changes you ask for run straight away, up to five at once. Say “undo” to put them back.'
              }
              right={connector.askFirst ? <Icon name="checkmark.circle.fill" size={22} color={palette.good} /> : <Toggle on={false} onChange={() => void patch({ askFirst: true })} />}
              last
            />
          ) : null}
        </Section>
      ) : null}

      {connector.mcp ? (
        <McpSection
          connector={connector}
          mcp={connector.mcp}
          onChanged={(next) => {
            if (list.state.kind === 'ready') list.set({ ...list.state.value, connectors: list.state.value.connectors.map((c) => (c.id === next.id ? next : c)) })
          }}
          onReload={() => void list.reload()}
        />
      ) : null}

      {reads.length && !connector.mcp ? (
        <Section header="What she can look up">
          {reads.map((action, index) => (
            <Row key={action.id} title={action.summary || action.description || action.id} last={index === reads.length - 1} />
          ))}
        </Section>
      ) : null}

      {changes.length && !connector.mcp ? (
        <Section header="What she can change">
          {changes.map((action, index) => (
            <Row key={action.id} title={action.summary || action.description || action.id} value={action.tier === 'write' ? 'Asks first' : 'Draft'} last={index === changes.length - 1} />
          ))}
        </Section>
      ) : null}

      <Section header="Status">
        <View layout={{ padding: 16, gap: space.s }}>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.s }}>
            <Dot color={statusColor(connector, palette)} size={9} />
            <Text {...font.row} color={palette.label} iosRenderer="label" layout={{ flex: 1 }}>
              {connector.enabled ? connector.statusText : 'Off'}
            </Text>
            <Button title={checking ? 'Checking…' : 'Check'} small disabled={checking || !connector.enabled || !masterOn} onPress={() => void runCheck()} />
          </View>
          <RowNote text={connector.lastUsedAt ? `Last used ${relativeTime(connector.lastUsedAt)}` : 'Not used yet'} tone="quiet" />
          {connector.lastError && check?.ok !== false ? <RowNote text={`Last error: ${connector.lastError}`} tone="quiet" /> : null}
          {check ? <RowNote text={check.ok ? (check.detail ?? 'It answered.') : (check.error ?? 'It failed.')} tone={check.ok ? 'quiet' : 'problem'} /> : null}
        </View>
      </Section>

      {connector.mcp || connector.kind === 'plugin' || connector.plugin ? <RemoveSection connector={connector} /> : null}
    </SubPage>
  )
}

/**
 * An MCP server: where it is, its tools (each on or off), Test to list them again and, for a
 * server at a web address, Edit. One that runs a command on the Mac is changed and tested there;
 * the phone can still remove it (RemoveSection), since that only takes access away.
 */
function McpSection({ connector, mcp, onChanged, onReload }: { connector: Connector; mcp: ConnectorMcp; onChanged: (next: Connector) => void; onReload: () => void }) {
  const palette = usePalette()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const remote = mcp.transport === 'http'

  const test = async () => {
    setTesting(true)
    setResult(null)
    try {
      const body = await hubJson<{ tools?: unknown[] }>(`/api/connectors/mcp/${encodeURIComponent(connector.id)}/test`, { method: 'POST', body: {} })
      const count = body.tools?.length ?? 0
      setResult({ ok: true, text: `${count} ${count === 1 ? 'tool' : 'tools'} found.` })
    } catch (error) {
      setResult({ ok: false, text: messageOf(error) })
    }
    setTesting(false)
    onReload()
  }

  const setTool = async (tool: string, enabled: boolean) => {
    setProblem(null)
    try {
      onChanged(await hubJson<Connector>(`/api/connectors/mcp/${encodeURIComponent(connector.id)}/tools`, { method: 'PATCH', body: { tool, enabled } }))
    } catch (error) {
      setProblem(messageOf(error))
    }
  }

  return (
    <>
      <Section
        header="Server"
        footer={remote ? (mcp.headers?.length ? `Sends ${mcp.headers.join(', ')}. Header values are set on your Mac.` : undefined) : 'It runs a command on your Mac, so it’s changed and tested in the Mac app.'}
      >
        {remote ? <Row title="Address" detail={mcp.url} last={false} /> : <Row title="Runs on your Mac" detail={mcp.commandLine} last={false} />}
        <Row
          title={mcp.server ? `${mcp.server.name} ${mcp.server.version}`.trim() : 'Not tested yet'}
          detail={mcp.testedAt ? `Tools listed ${relativeTime(mcp.testedAt)}` : remote ? 'Test it to list its tools.' : undefined}
          last
        />
      </Section>
      {remote ? (
        <View layout={{ flexDirection: 'row', gap: space.s }}>
          <View layout={{ flex: 1 }}>
            <Button title={testing ? 'Testing…' : 'Test'} symbol="arrow.clockwise" disabled={testing} onPress={() => void test()} />
          </View>
          <View layout={{ flex: 1 }}>
            <Button title="Edit" symbol="pencil" onPress={() => navigation.push('McpServerEdit', { id: connector.id })} />
          </View>
        </View>
      ) : null}
      {result ? <Callout symbol={result.ok ? 'checkmark.circle.fill' : 'exclamationmark.triangle.fill'} text={result.text} color={result.ok ? palette.good : palette.warn} /> : null}
      {problem ? <Callout symbol="exclamationmark.triangle.fill" text={problem} color={palette.warn} /> : null}
      {mcp.tools.length ? (
        <Section header="Tools" footer={remote ? 'Tools that change something read the change back and wait for your yes.' : 'Turning a tool on is done in the Mac app.'}>
          {mcp.tools.map((tool, index) => (
            <Row
              key={tool.name}
              title={tool.title || tool.name}
              detail={[tool.kind === 'change' ? 'Changes something' : 'Looks up', tool.ask === 'always' ? 'always asks' : null].filter(Boolean).join(' · ')}
              right={remote || tool.enabled ? <Toggle on={tool.enabled} onChange={(on) => void setTool(tool.name, on)} /> : <Text {...font.subtitle} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">Off</Text>}
              last={index === mcp.tools.length - 1}
            />
          ))}
        </Section>
      ) : null}
    </>
  )
}

/** Remove a connector added from a manifest, or an MCP server (tap twice). Built-ins can only be turned off. */
function RemoveSection({ connector }: { connector: Connector }) {
  const palette = usePalette()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const [confirm, setConfirm] = useConfirm()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const remove = async () => {
    setBusy(true)
    setProblem(null)
    try {
      await hubJson(`/api/connectors/${encodeURIComponent(connector.id)}`, { method: 'DELETE' })
      navigation.goBack()
    } catch (error) {
      setProblem(messageOf(error))
      setBusy(false)
    }
  }

  return (
    <View layout={{ gap: space.s }}>
      {problem ? <Callout symbol="exclamationmark.triangle.fill" text={problem} color={palette.warn} /> : null}
      <Button
        title={confirm ? 'Tap Again to Remove' : connector.mcp ? 'Remove Server' : 'Remove Connector'}
        symbol="trash"
        destructive
        prominent={confirm}
        tint={confirm ? palette.danger : undefined}
        disabled={busy}
        onPress={() => (confirm ? void remove() : setConfirm(true))}
      />
      <Footnote>Removed on your Mac too.</Footnote>
    </View>
  )
}

function statusColor(connector: Connector, palette: Palette): number {
  if (!connector.enabled) return palette.tertiary
  if (connector.status === 'ready') return palette.good
  if (connector.status === 'error') return palette.danger
  return palette.warn
}

/** LifeOS: its folder (chosen in the Mac app), how old its snapshot is or why it can't be read, and the changes sent. */
function SyncSection({ sync }: { sync: ConnectorSync }) {
  const words = syncWords(sync, (iso) => relativeTime(iso))
  return (
    <>
      <Section header="Sync folder">
        <SyncRow symbol={sync.state === 'folder_problem' || sync.state === 'no_folder' ? 'exclamationmark.triangle.fill' : 'folder.fill'} title={words.folderName} detail={words.folder.text} warn={words.folder.warn} last={!words.snapshot} />
        {words.snapshot ? <SyncRow title="Snapshot" detail={words.snapshot.text} warn={words.snapshot.warn} badge={words.snapshot.badge} last /> : null}
      </Section>
      {words.changes ? (
        <Section header="Changes sent">
          <SyncRow title={words.pending} detail={words.rejection ?? undefined} warn={words.rejection != null} last={words.receipts.length === 0} />
          {words.receipts.map((receipt, index) => (
            <SyncRow
              key={receipt.intentId}
              title={receipt.title}
              detail={receipt.line}
              badge={receipt.status === 'applied' ? 'Made' : 'Turned down'}
              badgeWarns={receipt.status !== 'applied'}
              last={index === words.receipts.length - 1}
            />
          ))}
        </Section>
      ) : null}
    </>
  )
}

/** A read-only row whose line can warn, with an optional word on the right. */
function SyncRow({ symbol, title, detail, warn, badge, badgeWarns, last }: { symbol?: string; title: string; detail?: string; warn?: boolean; badge?: string; badgeWarns?: boolean; last?: boolean }) {
  const palette = usePalette()
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, gap: space.m }}>
      {symbol ? <Icon name={symbol} size={18} color={warn ? palette.warn : palette.secondary} /> : null}
      <View layout={{ flex: 1, gap: 3 }}>
        <Text {...font.row} color={palette.label} iosRenderer="label">
          {title}
        </Text>
        {detail ? (
          <Text {...font.subtitle} color={warn ? palette.warn : palette.secondary} iosRenderer="label">
            {detail}
          </Text>
        ) : null}
      </View>
      {badge ? (
        <Text {...font.subtitle} color={badgeWarns || warn ? palette.warn : palette.secondary} numberOfLines={1} iosRenderer="core-text">
          {badge}
        </Text>
      ) : null}
      {last ? null : <Divider />}
    </View>
  )
}

function AccountSection({ connector }: { connector: Connector }) {
  const palette = usePalette()
  const multi = connector.auth.kind === 'oauth' && connector.auth.multiAccount
  return (
    <Section header={multi ? 'Accounts' : 'Account'} footer={`Sign in${multi ? ', add accounts' : ''} and sign out on your Mac, in Settings › Connections.`}>
      {connector.accounts.length === 0 ? (
        <Row title="Not signed in" value="Sign in on your Mac" last />
      ) : (
        connector.accounts.map((account, index) => (
          <Row
            key={account.account}
            title={account.name}
            detail={account.status === 'ready' ? (account.handle ?? account.email ?? undefined) : 'Sign in again on your Mac'}
            right={account.status === 'ready' ? <Icon name="checkmark.circle.fill" size={20} color={palette.good} /> : undefined}
            last={index === connector.accounts.length - 1}
          />
        ))
      )}
    </Section>
  )
}

function SetupSection({ connector, onSave }: { connector: Connector & { configNativeOnly?: boolean }; onSave: (config: Record<string, string>) => Promise<boolean> }) {
  const palette = usePalette()
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  // An older hub doesn't say which fields are the Mac's: then a token connector's are.
  const macOnly = (field: Connector['config'][number]) => field.macOnly ?? Boolean(connector.configNativeOnly)
  const edited = Object.entries(draft).filter(([key, value]) => value.trim() !== (connector.config.find((f) => f.key === key)?.value ?? ''))
  const lastRow = connector.config.length + connector.secrets.length - 1

  const save = async () => {
    setSaving(true)
    if (await onSave(Object.fromEntries(edited))) setDraft({})
    setSaving(false)
  }

  return (
    <View layout={{ gap: space.s }}>
      <Section
        header="Setup"
        footer={connector.secrets.length ? 'Tokens and passwords are added on your Mac. This iPhone only sees whether they’re there.' : undefined}
      >
        {connector.config.map((field, index) =>
          macOnly(field) ? (
            <Row
              key={field.key}
              title={field.label}
              detail={field.value || (field.required ? 'Not set' : 'Not set (optional)')}
              value="Change on your Mac"
              last={index === lastRow}
            />
          ) : (
            <View key={field.key} layout={{ paddingHorizontal: 16, paddingVertical: 12, gap: space.s }}>
              <Text {...font.subtitle} color={palette.secondary} iosRenderer="label">
                {field.required ? field.label : `${field.label} (optional)`}
              </Text>
              <Field defaultValue={field.value} placeholder={field.placeholder} onChange={(text) => setDraft((was) => ({ ...was, [field.key]: text }))} />
              {field.source === 'env' && !(field.key in draft) ? <RowNote text="Set where the hub runs. A value saved here wins." tone="quiet" /> : null}
              {index === lastRow ? null : <View layout={{ position: 'absolute', left: 16, right: 0, bottom: 0, height: 0.5 }} style={{ background: palette.line }} />}
            </View>
          ),
        )}
        {connector.secrets.map((secret, index) => (
          <Row
            key={secret.key}
            title={secret.optional ? `${secret.label} (optional)` : secret.label}
            value={secret.set ? 'Added' : 'Not added'}
            right={secret.set ? <Icon name="lock.fill" size={14} color={palette.tertiary} /> : undefined}
            last={connector.config.length + index === lastRow}
          />
        ))}
      </Section>
      {edited.length ? <Button title={saving ? 'Saving…' : 'Save'} symbol="checkmark" prominent disabled={saving} onPress={() => void save()} /> : null}
      {connector.secrets.some((s) => !s.set && !s.optional) ? <Footnote>Add the missing ones on your Mac, in Settings › Connections.</Footnote> : null}
    </View>
  )
}
