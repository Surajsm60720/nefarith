import { useCallback, useEffect, useState } from 'react'
import { Text, View } from 'nitro-ui-renderer'
import { Chips, Empty, StackPage } from '../components/library-ui'
import { Button, Callout, Card, controlTint, Divider, Dot, Footnote, useOnStage, usePalette } from '../components/ui'
import { LOG_FILTERS, loadLogs, tierNote, toolsNote, usd, useLive, type DailySummary, type LogFilter, type UsageEvent } from '../library'
import { agentFor } from '../state'
import { space } from '../theme'

/**
 * The hub's logs, read-only, as on the Mac: today's totals, then each reply with its model,
 * what it cost and why it went to that model, plus voice, handoffs and errors.
 */

const KIND_LABEL: Record<string, string> = { llm: 'Reply', tts: 'Voice', handoff: 'Handoff', error: 'Error', info: 'Note', stt: 'Hearing' }

export function LogsScreen() {
  const palette = usePalette()
  const her = useOnStage()
  const [filter, setFilter] = useState<LogFilter>('all')
  const fetcher = useCallback(() => loadLogs(filter), [filter])
  // A reply lands in a chat as it's logged: chats changing is the cue to look again.
  const { load, reload } = useLive(fetcher, ['threads'])

  // The Mac polls its Logs; here a slower look while the screen is open is enough.
  useEffect(() => {
    const timer = setInterval(() => void reload(), 10_000)
    return () => clearInterval(timer)
  }, [reload])

  return (
    <StackPage>
      {load.kind === 'ready' ? <Summary day={load.value.day} summary={load.value.summary} /> : null}
      <Chips options={LOG_FILTERS} value={filter} onChange={setFilter} tint={controlTint(her)} />
      {load.kind === 'loading' ? (
        <Card padded>
          <Text fontSize={15} color={palette.secondary} iosRenderer="label">
            Loading…
          </Text>
        </Card>
      ) : load.kind === 'failed' ? (
        <View layout={{ gap: space.m }}>
          <Callout symbol="wifi.exclamationmark" text={load.message} color={palette.warn} />
          <Button title="Try Again" symbol="arrow.clockwise" onPress={() => void reload()} />
        </View>
      ) : load.value.events.length === 0 ? (
        <Card padded>
          <Empty symbol="list.bullet.rectangle" title="Nothing logged yet" text="Talk to a companion and each reply shows up here." />
        </Card>
      ) : (
        <Card>
          {load.value.events.map((event, index) => (
            <LogRow key={event.id} event={event} last={index === load.value.events.length - 1} />
          ))}
        </Card>
      )}
      <Footnote>Costs are estimates from token counts. Speech-to-text isn’t counted yet.</Footnote>
    </StackPage>
  )
}

function Summary({ day, summary }: { day: string; summary: DailySummary }) {
  const palette = usePalette()
  const cells = [
    { label: 'Replies', value: String(summary.llmTurns), sub: `${(summary.llmMsTotal / 1000).toFixed(1)} s` },
    { label: 'Cost', value: usd(summary.estimatedLlmUsd) ?? '$0', sub: `${compact(summary.inputTokens)} in · ${compact(summary.outputTokens)} out` },
    { label: 'Voice', value: String(summary.ttsCalls), sub: `${compact(summary.ttsChars)} chars` },
    { label: 'Errors', value: String(summary.errors), sub: `${summary.handoffs} handoffs` },
  ]
  return (
    <View layout={{ gap: space.s }}>
      <Text fontSize={13} fontWeight="semibold" color={palette.secondary} numberOfLines={1} iosRenderer="core-text" layout={{ paddingHorizontal: space.xs }}>
        {`Today · ${day}`}
      </Text>
      <Card padded>
        <View layout={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: space.m }}>
          {cells.map((cell) => (
            <View key={cell.label} layout={{ width: '50%', gap: 2 }}>
              <Text fontSize={13} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
                {cell.label}
              </Text>
              <Text fontSize={22} fontWeight="semibold" color={cell.label === 'Errors' && summary.errors ? palette.danger : palette.label} numberOfLines={1} iosRenderer="core-text">
                {cell.value}
              </Text>
              <Text fontSize={12} color={palette.tertiary} numberOfLines={1} iosRenderer="core-text">
                {cell.sub}
              </Text>
            </View>
          ))}
        </View>
      </Card>
    </View>
  )
}

function LogRow({ event, last }: { event: UsageEvent; last: boolean }) {
  const palette = usePalette()
  const failed = !event.ok
  const who = event.agent_id ? agentFor(event.agent_id).displayName : null
  const title = [KIND_LABEL[event.kind] ?? event.kind, event.model ?? event.provider].filter(Boolean).join(' · ')
  const numbers = [
    who,
    event.latency_ms != null ? seconds(event.latency_ms) : null,
    event.ttft_ms != null ? `first ${seconds(event.ttft_ms)}` : null,
    event.input_tokens != null || event.output_tokens != null ? `${compact(event.input_tokens ?? 0)}/${compact(event.output_tokens ?? 0)} tok` : null,
    event.chars != null ? `${event.chars} chars` : null,
    usd(event.estimatedUsd, 5),
  ]
    .filter(Boolean)
    .join(' · ')
  const why = tierNote(event.meta)
  const tools = toolsNote(event.meta)
  return (
    <View layout={{ paddingLeft: 16 }}>
      <View layout={{ paddingVertical: 11, paddingRight: 16, gap: 3 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.s }}>
          {failed ? <Dot color={palette.danger} /> : null}
          <Text fontSize={16} fontWeight="semibold" color={failed ? palette.danger : palette.label} numberOfLines={1} iosRenderer="core-text" layout={{ flex: 1 }}>
            {title}
          </Text>
          <Text fontSize={13} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
            {clock(event.created_at)}
          </Text>
        </View>
        {numbers ? (
          <Text fontSize={13} color={palette.secondary} lineHeight={18} iosRenderer="label">
            {numbers}
          </Text>
        ) : null}
        {why ? (
          <Text fontSize={13} color={palette.label} lineHeight={18} iosRenderer="label">
            {`Why: ${why}`}
          </Text>
        ) : null}
        {event.detail ? (
          <Text fontSize={13} color={palette.secondary} lineHeight={18} iosRenderer="label">
            {event.detail.length > 220 ? `${event.detail.slice(0, 220)}…` : event.detail}
          </Text>
        ) : null}
        {tools ? (
          <Text fontSize={13} color={palette.secondary} lineHeight={18} iosRenderer="label">
            {`Tools: ${tools}`}
          </Text>
        ) : null}
      </View>
      {last ? null : <Divider inset={0} />}
    </View>
  )
}

function clock(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function seconds(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}

function compact(n: number): string {
  return n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}
