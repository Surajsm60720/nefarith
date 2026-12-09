import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MMKV } from 'nitro-mmkv'
import { Text, View } from 'nitro-ui-renderer'
import { Empty, StackPage } from '../components/library-ui'
import { Button, Callout, Card, controlTint, Footnote, Icon, useOnStage, usePalette, useTap } from '../components/ui'
import { loadUsageCsv, loadUsageReport, messageOf } from '../library'
import {
  audio,
  count,
  customDays,
  dayString,
  deviceTimeZone,
  duration,
  engineName,
  longDay,
  money,
  plural,
  rangeQuery,
  rangeIsLive,
  rangeTimes,
  readChoice,
  reportIsEmpty,
  tokens,
  tokensIn,
  type RangeChoice,
  type UsageReport,
} from '../logsFormat'
import { useHubVersion } from '../sync'
import { talk } from '../talk'
import { space } from '../theme'
import { Breakdown } from './logs/Breakdown'
import { CostChart } from './logs/CostChart'
import { EventList } from './logs/EventList'
import { costParts, Line, LogSection, PartBars, Rule } from './logs/parts'
import { RangePicker } from './logs/RangePicker'

/**
 * Library › Logs, as on the Mac: what every reply cost, part by part, over a range the owner
 * picks. Range, summary, where the cost goes and the chart first; then breakdowns, voice and
 * hearing, more numbers (closed), every event, and the range as CSV.
 */

const storage = new MMKV({ id: 'nefarith' })
const RANGE_KEY = 'logsRange'

type ReportState = { kind: 'loading' } | { kind: 'ready'; report: UsageReport; key: string; stale: boolean } | { kind: 'failed'; message: string }

export function LogsScreen() {
  const palette = usePalette()
  const her = useOnStage()
  const tint = controlTint(her)
  const [choice, setChoice] = useState<RangeChoice>(() => readChoice(storage.getString(RANGE_KEY)))
  const [state, setState] = useState<ReportState>({ kind: 'loading' })
  const [refreshes, setRefreshes] = useState(0)
  const [live, setLive] = useState(0)
  const zone = useMemo(deviceTimeZone, [])
  // Built when asked, so "now" is the moment of each request.
  const query = useCallback(() => rangeQuery(choice, zone), [choice, zone])
  const rangeKey = JSON.stringify(choice)

  const choose = (next: RangeChoice) => {
    setChoice(next)
    storage.set(RANGE_KEY, JSON.stringify(next))
  }

  // A reply lands in a chat as it's logged: chats changing is the cue to look again. Only a range
  // that runs up to now can change; a slow look every 30 s covers voice and hearing too.
  const chats = useHubVersion(['threads'])
  const endsNow = rangeIsLive(choice)
  useEffect(() => {
    if (endsNow && chats > 0) setLive((n) => n + 1)
  }, [chats]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!endsNow) return
    const timer = setInterval(() => setLive((n) => n + 1), 30_000)
    return () => clearInterval(timer)
  }, [endsNow, rangeKey])

  // The report: kept on screen (dimmed) while a new range loads.
  const asked = useRef(0)
  useEffect(() => {
    const ticket = ++asked.current
    setState((current) => (current.kind === 'ready' ? { ...current, stale: true } : current))
    loadUsageReport(query())
      .then((report) => {
        if (ticket === asked.current) setState({ kind: 'ready', report, key: rangeKey, stale: false })
      })
      .catch((error: unknown) => {
        if (ticket !== asked.current) return
        // A refresh that fails keeps this range's numbers; another range's are never shown for it.
        setState((current) =>
          current.kind === 'ready' && current.key === rangeKey ? { ...current, stale: false } : { kind: 'failed', message: messageOf(error, 'Couldn’t load the logs.') },
        )
      })
  }, [query, refreshes, live]) // eslint-disable-line react-hooks/exhaustive-deps

  const busy = state.kind === 'loading' || (state.kind === 'ready' && state.stale)
  const refresh = () => setRefreshes((n) => n + 1)
  const report = state.kind === 'ready' ? state.report : null

  return (
    <StackPage>
      <RangePicker choice={choice} onChange={choose} onRefresh={refresh} busy={busy} tint={tint} />
      {state.kind === 'failed' ? (
        <View layout={{ gap: space.m }}>
          <Callout symbol="wifi.exclamationmark" text={state.message} color={palette.warn} />
          <Button title="Try Again" symbol="arrow.clockwise" onPress={refresh} />
        </View>
      ) : !report ? (
        <Card padded>
          <Text fontSize={15} color={palette.secondary} iosRenderer="label">
            Loading…
          </Text>
        </Card>
      ) : (
        <View layout={{ gap: space.l }} style={{ opacity: state.kind === 'ready' && state.stale ? 0.55 : 1 }}>
          <Summary report={report} />
          {reportIsEmpty(report) ? (
            <Card padded>
              <Empty symbol="chart.bar" title="Nothing logged in this range." />
            </Card>
          ) : (
            <>
              <WhereItGoes report={report} tint={tint} />
              <LogSection title="Chart" padded>
                <CostChart series={report.series} granularity={report.granularity} total={report.totals.cost.total} tint={tint} />
              </LogSection>
              <Breakdown report={report} tint={tint} />
              <VoiceAndHearing report={report} />
              <MoreNumbers report={report} />
            </>
          )}
        </View>
      )}
      <EventList query={query} version={`${rangeKey}|${refreshes}`} live={live} withDay={choice.preset !== '24h' && !(choice.preset === 'custom' && customDays(choice).start === customDays(choice).end)} models={report?.prices.models ?? []} tint={tint} />
      <Export choice={choice} query={query} />
      <Footnote>
        {`Costs are worked out from token counts at Anthropic's list prices of ${report ? longDay(report.prices.asOf) : 'the hub’s price table'}. Compare a day with the Anthropic Console under Breakdown › Day.`}
      </Footnote>
    </StackPage>
  )
}

// MARK: Summary

function Summary({ report }: { report: UsageReport }) {
  const palette = usePalette()
  const totals = report.totals
  const cells = [
    { label: 'Cost', value: money(totals.cost.total), sub: `Claude, at prices of ${longDay(report.prices.asOf)}` },
    { label: 'Replies', value: count(totals.replies), sub: totals.calls > totals.replies ? plural(totals.calls, 'call', 'calls') : ' ' },
    { label: 'Tokens', value: `${tokens(tokensIn(totals.tokens))} in`, sub: `${tokens(totals.tokens.output)} out` },
    { label: 'First word', value: duration(totals.ttftMs.p50), sub: 'median' },
  ]
  return (
    <Card padded>
      <View layout={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: space.l }}>
        {cells.map((cell) => (
          <View key={cell.label} layout={{ width: '50%', gap: 2, paddingRight: space.s }}>
            <Text fontSize={13} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
              {cell.label}
            </Text>
            <Text fontSize={24} fontWeight="semibold" color={palette.label} numberOfLines={1} iosRenderer="core-text">
              {cell.value}
            </Text>
            <Text fontSize={12} color={palette.tertiary} numberOfLines={2} lineHeight={16} iosRenderer="label">
              {cell.sub}
            </Text>
          </View>
        ))}
      </View>
    </Card>
  )
}

// MARK: Where the cost goes

function WhereItGoes({ report, tint }: { report: UsageReport; tint: number }) {
  const totals = report.totals
  return (
    <LogSection title="Where the cost goes" padded>
      <PartBars parts={costParts(totals.tokens, totals.cost)} total={totals.cost.total} color={tint} />
      <Rule />
      <Line label="Characters" value={`${count(totals.charsIn)} in, ${count(totals.charsOut)} out`} />
    </LogSection>
  )
}

// MARK: Voice and hearing

function VoiceAndHearing({ report }: { report: UsageReport }) {
  const palette = usePalette()
  const { voice, hearing } = report.totals
  const engines = Object.entries(voice.byEngine).sort((a, b) => b[1].clips - a[1].clips)
  // Older clips weren't timed; say so rather than show zero minutes.
  const length = (ms: number, clips: number) => (ms || !clips ? audio(ms) : 'Not logged')
  const sub = (text: string) => (
    <Text fontSize={13} fontWeight="semibold" color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
      {text}
    </Text>
  )
  return (
    <LogSection title="Voice and hearing" note="Both run on your Mac, so there's no bill." padded>
      {sub('Her voice')}
      <Line label="Clips made" value={count(voice.clips)} />
      <Line label="Characters" value={count(voice.chars)} />
      <Line label="Audio" value={length(voice.audioMs, voice.clips)} />
      <Line label="Time to make" value={duration(voice.renderMs)} />
      <Line label="Played from the cache" value={count(voice.plays)} />
      {engines.map(([engine, by]) => (
        <Line key={engine} label={engineName(engine)} value={`${count(by.clips)} clips · ${count(by.chars)} characters · ${duration(by.renderMs)}`} />
      ))}
      <Rule />
      {sub('Hearing you')}
      <Line label="Clips heard" value={hearing.failed ? `${count(hearing.clips)} (${count(hearing.failed)} failed)` : count(hearing.clips)} />
      <Line label="Heard" value={length(hearing.audioMs, hearing.clips)} />
      <Line label="Characters" value={count(hearing.chars)} />
      <Line label="Time to transcribe" value={duration(hearing.renderMs)} />
    </LogSection>
  )
}

// MARK: More numbers

function MoreNumbers({ report }: { report: UsageReport }) {
  const palette = usePalette()
  const [open, setOpen] = useState(false)
  const tap = useTap(() => setOpen((value) => !value))
  const t = report.totals
  const above = report.prices.models.find((model) => model.long)?.long?.above ?? 100_000
  const spread = (s: UsageReport['totals']['ttftMs']) =>
    s.avg == null ? '–' : `${duration(s.avg)} average, ${duration(s.p50)} median, ${duration(s.p90)} 90th percentile`
  return (
    <Card>
      <View gestureRecognizers={tap} layout={{ flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingHorizontal: 16, gap: space.m }}>
        <Text fontSize={17} color={palette.label} numberOfLines={1} iosRenderer="core-text" layout={{ flex: 1 }}>
          More numbers
        </Text>
        <Icon name={open ? 'chevron.up' : 'chevron.down'} size={13} color={palette.tertiary} />
      </View>
      {open ? (
        <View layout={{ paddingHorizontal: 16, paddingBottom: 16, gap: space.s }}>
          <Line label={`Requests up to ${tokens(above)} tokens`} value={count(t.requestsByTier.standard)} />
          <Line label={`Requests over ${tokens(above)} tokens`} value={count(t.requestsByTier.long)} />
          <Line label="Batch requests" value={count(t.batchRequests)} />
          <Line label="Tool calls" value={count(t.toolCalls)} />
          <Line label="Connector calls" value={count(t.connectorCalls)} />
          <Line label="Pictures sent" value={`${count(t.pictures.camera)} camera, ${count(t.pictures.screen)} screen`} />
          <Line label="Handoffs" value={count(t.handoffs)} />
          <Line label="Errors" value={count(t.errors)} />
          <Line label="Time to first word" value={spread(t.ttftMs)} />
          <Line label="Total time" value={spread(t.totalMs)} />
          <Line label="Calls with no price" value={count(t.unpriced)} />
        </View>
      ) : null}
    </Card>
  )
}

// MARK: Export

function Export({ choice, query }: { choice: RangeChoice; query: () => string }) {
  const palette = usePalette()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const run = async () => {
    setBusy(true)
    setProblem(null)
    try {
      const csv = await loadUsageCsv(query())
      const { from, to } = rangeTimes(choice)
      const last = new Date(to.getTime() - 1)
      await talk.shareFile(`nefarith-usage-${dayString(from)}-to-${dayString(last)}.csv`, csv)
    } catch (error) {
      setProblem(messageOf(error, 'Couldn’t export this range.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <View layout={{ gap: space.s }}>
      <Button title={busy ? 'Preparing…' : 'Export CSV'} symbol="square.and.arrow.up" onPress={() => void run()} disabled={busy} />
      {problem ? <Callout symbol="exclamationmark.triangle" text={problem} color={palette.warn} /> : null}
    </View>
  )
}
