import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MMKV } from 'nitro-mmkv'
import { Text, View } from 'nitro-ui-renderer'
import { Empty, StackPage } from '../components/library-ui'
import { LockedCard } from '../components/Locked'
import { useLocked } from '../lock'
import { Button, Callout, Card, controlTint, Footnote, Icon, useOnStage, usePalette, useTap } from '../components/ui'
import { loadUsageCsv, loadUsageReport, messageOf } from '../library'
import {
  audio,
  count,
  customDays,
  deviceTimeZone,
  duration,
  engineName,
  longDay,
  money,
  plural,
  rangeQuery,
  rangeDays,
  rangeIsLive,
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
import { costParts, Line, LogSection, PartBars, Rule, Spoken } from './logs/parts'
import { RangePicker } from './logs/RangePicker'

/**
 * Library › Logs, as on the Mac: what every reply cost, part by part, over a range the owner
 * picks. Range, summary, where the cost goes and the chart first; then breakdowns, voice and
 * hearing, more numbers (closed), every event, and the range as CSV.
 */

const storage = new MMKV({ id: 'nefarith' })
const RANGE_KEY = 'logsRange'

/** Whether the app is in front; the native engine says when it goes to the background and back. */
function useAppActive(): boolean {
  const [active, setActive] = useState(true)
  useEffect(() => {
    const subscription = talk.addOnEventListener((name, raw) => {
      if (name !== 'app') return
      try {
        const state = (JSON.parse(raw) as { state?: unknown }).state
        if (state === 'active' || state === 'background') setActive(state === 'active')
      } catch {
        // Not the shape we know: leave it as it was.
      }
    })
    return () => subscription.remove()
  }, [])
  return active
}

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
  // that runs up to now can change; a slow look every 30 s covers voice and hearing too. Neither
  // runs while the app is in the background; coming back takes one look.
  const active = useAppActive()
  const chats = useHubVersion(['threads'])
  const endsNow = rangeIsLive(choice)
  useEffect(() => {
    if (active && endsNow && chats > 0) setLive((n) => n + 1)
  }, [chats]) // eslint-disable-line react-hooks/exhaustive-deps
  const wasActive = useRef(active)
  useEffect(() => {
    if (active && !wasActive.current && endsNow) setLive((n) => n + 1)
    wasActive.current = active
    if (!active || !endsNow) return
    const timer = setInterval(() => setLive((n) => n + 1), 30_000)
    return () => clearInterval(timer)
  }, [active, endsNow, rangeKey])

  // The report: kept on screen (dimmed) while a new range or a Refresh loads; an automatic look
  // changes the numbers in place, without dimming them or greying out Refresh.
  const asked = useRef(0)
  const lastAsked = useRef({ rangeKey, refreshes })
  useEffect(() => {
    const ticket = ++asked.current
    const automatic = lastAsked.current.rangeKey === rangeKey && lastAsked.current.refreshes === refreshes && state.kind === 'ready'
    lastAsked.current = { rangeKey, refreshes }
    if (!automatic) setState((current) => (current.kind === 'ready' ? { ...current, stale: true } : current))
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
  // Unlocked again: look again (the last look was refused).
  const locked = useLocked()
  const wasLocked = useRef(locked)
  useEffect(() => {
    if (wasLocked.current && !locked) setRefreshes((n) => n + 1)
    wasLocked.current = locked
  }, [locked])

  if (locked) {
    return (
      <StackPage>
        <LockedCard text="Your logs are hidden while the lock is on." />
      </StackPage>
    )
  }

  return (
    <StackPage>
      <RangePicker choice={choice} reported={report?.range ?? null} onChange={choose} onRefresh={refresh} busy={busy} tint={tint} />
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
      <EventList query={query} rangeKey={rangeKey} refresh={refreshes} live={live} withDay={choice.preset !== '24h' && !(choice.preset === 'custom' && customDays(choice).start === customDays(choice).end)} models={report?.prices.models ?? []} tint={tint} />
      <Export query={query} reported={report?.range ?? null} />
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
        <Line key={engine} label={engineName(engine)} value={`${count(by.clips)} clips · ${count(by.chars)} characters · made in ${duration(by.renderMs)}`} />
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
        <Spoken text={open ? 'More numbers, open, button, double tap to close' : 'More numbers, button, double tap to open'} />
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

function Export({ query, reported }: { query: () => string; reported: { from: string; to: string } | null }) {
  const palette = usePalette()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const run = async () => {
    setBusy(true)
    setProblem(null)
    try {
      let csv: Awaited<ReturnType<typeof loadUsageCsv>>
      try {
        csv = await loadUsageCsv(query())
      } catch (error) {
        setProblem(messageOf(error, 'Couldn’t export this range.'))
        return
      }
      // The hub names the file after the range it exported (cut to 400 days if need be).
      const days = reported ? rangeDays(reported) : null
      const name = csv.fileName ?? (days ? `nefarith-usage-${days.start}-to-${days.end}.csv` : 'nefarith-usage.csv')
      try {
        await talk.shareFile(name, csv.text)
      } catch {
        setProblem('Couldn’t open the share sheet. Try again.')
      }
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
