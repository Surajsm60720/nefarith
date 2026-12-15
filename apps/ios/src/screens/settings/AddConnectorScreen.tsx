import { useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../../App'
import { Chips, Field, Label, SheetPage } from '../../components/library-ui'
import { Button, Callout, controlTint, Footnote, Row, Section, useOnStage, usePalette } from '../../components/ui'
import { hubJson } from '../../hub'
import { space } from '../../theme'
import { headerNames as parseHeaderNames, headerNamesProblem, phoneAddressProblem } from './mcpForm'
import { messageOf, useHubResource, type Connector, type ConnectorList, type ManifestPreview } from './shared'
import { font } from '../../typeScale'

/**
 * Adding a connection from the iPhone, as the Mac's Connections › Add does: an MCP server at a
 * web address (https, on another machine), or a connector from a manifest (its text pasted).
 * Servers that run a command on the Mac, and every token or header value, stay with the Mac app:
 * the hub refuses them from a phone.
 */

type Kind = 'mcp' | 'manifest'

const KINDS: { value: Kind; label: string }[] = [
  { value: 'mcp', label: 'MCP server' },
  { value: 'manifest', label: 'From a manifest' },
]

export function AddConnectorScreen() {
  const [kind, setKind] = useState<Kind>('mcp')
  const her = useOnStage()
  return (
    <SheetPage>
      <Chips options={KINDS} value={kind} onChange={setKind} tint={controlTint(her)} />
      {kind === 'mcp' ? <McpServerForm /> : <ManifestForm />}
    </SheetPage>
  )
}

/** Changing a server at a web address that's already added (its name, address or header names). */
export function McpServerEditScreen({ route }: { route: { params: RootRoutes['McpServerEdit'] } }) {
  const palette = usePalette()
  const list = useHubResource<ConnectorList>('/api/connectors', ['connectors'])
  const connector = list.state.kind === 'ready' ? list.state.value.connectors.find((c) => c.id === route.params.id) : undefined
  return (
    <SheetPage>
      {list.state.kind !== 'ready' ? (
        <Text {...font.subtitle} color={palette.secondary} iosRenderer="label">
          {list.state.kind === 'failed' ? list.state.message : 'Loading…'}
        </Text>
      ) : connector?.mcp?.transport === 'http' ? (
        <McpServerForm existing={connector} />
      ) : (
        <Callout symbol="desktopcomputer" text="This server runs a command on your Mac. Change it in the Mac app." color={palette.secondary} />
      )}
    </SheetPage>
  )
}

function McpServerForm({ existing }: { existing?: Connector }) {
  const palette = usePalette()
  const her = useOnStage()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const [name, setName] = useState(existing?.name ?? '')
  const [url, setUrl] = useState(existing?.mcp?.url ?? '')
  const [headers, setHeaders] = useState((existing?.mcp?.headers ?? []).join('\n'))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [touched, setTouched] = useState(false)

  const problem = phoneAddressProblem(url)
  const headerNames = parseHeaderNames(headers)
  const headersProblem = headerNamesProblem(headerNames)

  const save = async () => {
    setTouched(true)
    if (problem || headersProblem || !name.trim()) return
    setSaving(true)
    setError('')
    try {
      const body = { name: name.trim(), transport: 'http', url: url.trim(), headers: headerNames }
      const saved = existing
        ? await hubJson<Connector>(`/api/connectors/mcp/${encodeURIComponent(existing.id)}`, { method: 'PUT', body })
        : await hubJson<Connector>('/api/connectors/mcp', { method: 'POST', body })
      // Find its tools straight away; a server that can't be reached says why on its page.
      try {
        await hubJson(`/api/connectors/mcp/${encodeURIComponent(saved.id)}/test`, { method: 'POST', body: {} })
      } catch {
        // Shown on its page.
      }
      if (existing) navigation.goBack()
      else {
        navigation.goBack()
        navigation.push('Connector', { id: saved.id, title: saved.name })
      }
    } catch (failure) {
      setError(messageOf(failure))
      setSaving(false)
    }
  }

  return (
    <>
      <View layout={{ gap: space.s }}>
        <Label>Name</Label>
        <Field placeholder="Linear" defaultValue={existing?.name} onChange={setName} />
      </View>
      <View layout={{ gap: space.s }}>
        <Label>Address</Label>
        <Field placeholder="https://mcp.example.com/mcp" defaultValue={existing?.mcp?.url} onChange={setUrl} />
        {touched && problem ? <Footnote>{problem}</Footnote> : null}
      </View>
      <View layout={{ gap: space.s }}>
        <Label>Headers it sends (optional)</Label>
        <Field multiline minHeight={88} placeholder="Authorization" defaultValue={existing?.mcp?.headers?.join('\n')} onChange={setHeaders} />
        {headersProblem ? (
          <Footnote>{headersProblem}</Footnote>
        ) : (
          <Footnote>One name per line. Their values are secrets: add them on your Mac, in Settings › Connections.</Footnote>
        )}
      </View>
      {error ? <Callout symbol="exclamationmark.triangle.fill" text={error} color={palette.warn} /> : null}
      <Button
        title={saving ? 'Saving…' : existing ? 'Save' : 'Add Server'}
        prominent
        large
        tint={controlTint(her)}
        disabled={saving || !name.trim() || !url.trim() || headersProblem !== null}
        onPress={() => void save()}
      />
      <Footnote>
        {existing
          ? 'Its connection starts again the next time she uses it.'
          : 'Only servers at an https address can be added here. Servers that run a command on your Mac are added in the Mac app. It’s added switched off. Turn it on, and pick its tools, on its page.'}
      </Footnote>
    </>
  )
}

function ManifestForm() {
  const palette = usePalette()
  const her = useOnStage()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<ManifestPreview | null>(null)
  const [checkedText, setCheckedText] = useState('')
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<string[]>([])

  const stale = preview !== null && checkedText !== text

  const check = async () => {
    setBusy(true)
    setErrors([])
    setPreview(null)
    try {
      const body = await hubJson<{ preview: ManifestPreview }>('/api/connectors/manifests/check', { method: 'POST', body: { manifest: text } })
      setPreview(body.preview)
      setCheckedText(text)
    } catch (failure) {
      setErrors([messageOf(failure)])
    }
    setBusy(false)
  }

  const add = async () => {
    setBusy(true)
    setErrors([])
    try {
      const connector = await hubJson<Connector>('/api/connectors/manifests', { method: 'POST', body: { manifest: checkedText } })
      navigation.goBack()
      navigation.push('Connector', { id: connector.id, title: connector.name })
    } catch (failure) {
      setErrors([messageOf(failure)])
      setBusy(false)
    }
  }

  return (
    <>
      <View layout={{ gap: space.s }}>
        <Label>Manifest</Label>
        <Field multiline minHeight={180} placeholder="Paste the connector’s manifest (JSON)" onChange={setText} />
        <Footnote>A manifest only describes web lookups: nothing in it runs on your Mac.</Footnote>
      </View>
      {errors.length ? <Callout symbol="exclamationmark.triangle.fill" text={errors.join('\n')} color={palette.warn} /> : null}
      {preview && !stale ? (
        <>
          <Section header="It will add" footer={preview.secrets.length ? 'It needs a token: add it on your Mac once it’s added.' : undefined}>
            <Row title={preview.name} detail={preview.description} last={false} />
            <Row
              title="Goes to"
              value={preview.host ?? (preview.ownerTyped ? `${preview.addressLabel ?? 'An address'} you type` : preview.address ?? '—')}
              last={false}
            />
            <Row title="Lookups" value={String(preview.actions.length)} last />
          </Section>
          <Button title={busy ? 'Adding…' : `Add ${preview.name}`} prominent large tint={controlTint(her)} disabled={busy} onPress={() => void add()} />
        </>
      ) : (
        <Button title={busy ? 'Checking…' : 'Check It'} prominent large tint={controlTint(her)} disabled={busy || !text.trim()} onPress={() => void check()} />
      )}
    </>
  )
}
