import { useCallback, useEffect, useRef, useState } from 'react'
import { Text, View } from 'nitro-ui-renderer'
import { Chips, Empty } from '../../components/library-ui'
import { Button, Callout, Card, usePalette } from '../../components/ui'
import { LOG_FILTERS, LOG_PAGE, loadUsageEvents, messageOf, type LogFilter } from '../../library'
import {
  audio,
  count,
  dayString,
  duration,
  engineName,
  eventTime,
  eventTokens,
  handoffOf,
  heardMs,
  longDay,
  modelName,
  modelShort,
  money,
  rateCardWords,
  speechEngine,
  tokens,
  tokensIn,
  type PriceModel,
  type UsageEvent,
} from '../../logsFormat'
import { space } from '../../theme'
import { costParts, Heading, Line, OpenRow, PartLines, useCompanionName, Words } from './parts'
import { font } from '../../typeScale'

/**
 * Every event in the range, newest first, 50 at a time: replies with what they cost (opening one
 * shows it part by part and why), voice clips, hearing, handoffs and errors.
 */

type Page = { events: UsageEvent[]; next: string | null }
type State = { kind: 'loading' } | { kind: 'ready'; page: Page; more: boolean } | { kind: 'failed'; message: string }

const KIND_WORDS: Record<string, string> = { llm: 'Reply', tts: 'Voice', stt: 'Hearing', handoff: 'Handoff', error: 'Error', info: 'Note' }

export function EventList({
  query,
  rangeKey,
  refresh,
  live,
  models,
  withDay,
  tint,
}: {
  query: () => string
  /** The chosen range: a new one empties the list until its first page comes. */
  rangeKey: string
  /** Bumped by Refresh: page one again, keeping the list showing meanwhile. */
  refresh: number
  /** Bumped by the automatic look: page one again only while one page is showing. */
  live: number
  models: PriceModel[]
  withDay: boolean
  tint: number
}) {
  const palette = usePalette()
  const [filter, setFilter] = useState<LogFilter>('all')
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [open, setOpen] = useState<string | null>(null)
  const pages = useRef(1)
  const latest = useRef(query)
  latest.current = query
  const asked = useRef({ rangeKey, filter, refresh })
  // Every page-one load starts a new generation; an answer from an older one (another range or
  // filter, or a Load more overtaken by a refresh) is dropped, cursor and all.
  const generation = useRef(0)

  useEffect(() => {
    const before = asked.current
    asked.current = { rangeKey, filter, refresh }
    const switched = before.rangeKey !== rangeKey || before.filter !== filter
    const automatic = !switched && before.refresh === refresh
    // Reading back through older pages isn't cut short by a reply arriving.
    if (automatic && pages.current > 1) return
    const mine = ++generation.current
    if (switched) {
      pages.current = 1
      setState({ kind: 'loading' })
    }
    loadUsageEvents(latest.current(), filter)
      .then((page) => {
        if (mine !== generation.current) return
        pages.current = 1
        setState({ kind: 'ready', page, more: false })
      })
      .catch((error: unknown) => {
        if (mine !== generation.current) return
        // A look again that fails keeps this range's list; a new range shows the error.
        setState((current) => (current.kind === 'ready' && !switched ? { ...current, more: false } : { kind: 'failed', message: messageOf(error, 'Couldn’t load the events.') }))
      })
  }, [rangeKey, filter, refresh, live])

  const loadMore = useCallback(() => {
    if (state.kind !== 'ready' || !state.page.next || state.more) return
    const mine = generation.current
    const before = state.page.next
    setState({ ...state, more: true })
    loadUsageEvents(latest.current(), filter, before)
      .then((page) => {
        if (mine !== generation.current) return
        pages.current += 1
        setState((current) => (current.kind === 'ready' ? { kind: 'ready', page: { events: [...current.page.events, ...page.events], next: page.next }, more: false } : current))
      })
      .catch(() => {
        if (mine === generation.current) setState((current) => (current.kind === 'ready' ? { ...current, more: false } : current))
      })
  }, [state, filter])

  const events = state.kind === 'ready' ? state.page.events : []
  return (
    <View layout={{ gap: space.s }}>
      <Heading title="Every event" />
      <Chips
        options={LOG_FILTERS}
        value={filter}
        onChange={(value) => {
          setFilter(value)
          setOpen(null)
        }}
        tint={tint}
      />
      {state.kind === 'loading' ? (
        <Card padded>
          <Text {...font.subtitle} color={palette.secondary} iosRenderer="label">
            Loading…
          </Text>
        </Card>
      ) : state.kind === 'failed' ? (
        <Callout symbol="wifi.exclamationmark" text={state.message} color={palette.warn} />
      ) : events.length === 0 ? (
        <Card padded>
          <Empty symbol="list.bullet.rectangle" title={filter === 'all' ? 'No events in this range.' : 'None of these in this range.'} />
        </Card>
      ) : (
        <Card>
          {events.map((event, index) => (
            <EventRow
              key={event.id}
              event={event}
              models={models}
              withDay={withDay}
              open={open === event.id}
              onToggle={() => setOpen((current) => (current === event.id ? null : event.id))}
              last={index === events.length - 1}
            />
          ))}
        </Card>
      )}
      {state.kind === 'ready' && state.page.next ? (
        <Button title={state.more ? 'Loading…' : `Load ${LOG_PAGE} more`} symbol="arrow.down" onPress={loadMore} disabled={state.more} />
      ) : null}
    </View>
  )
}

function EventRow({ event, models, withDay, open, onToggle, last }: { event: UsageEvent; models: PriceModel[]; withDay: boolean; open: boolean; onToggle: () => void; last: boolean }) {
  const companion = useCompanionName()
  const who = companion(event.agent_id)
  const time = eventTime(event.created_at, withDay)
  const bad = !event.ok

  // Words as on the Mac's Logs (apps/web/src/LogsPanel.tsx EventRow).
  let title: string
  let meta: (string | null)[]
  let value: string | undefined
  if (event.kind === 'llm' || (event.kind === 'error' && event.cost)) {
    const what = event.purpose === 'gloss' ? 'English gloss' : event.purpose === 'reminder' ? 'Reminder line' : event.kind === 'error' ? 'Failed reply' : null
    title = [who ?? 'Reply', what].filter(Boolean).join(', ')
    meta = [modelShort(event.model, models), time]
    value = event.cost ? money(event.cost.total) : 'No price'
  } else if (event.kind === 'tts') {
    title = who ? `${who}'s voice` : 'Voice'
    const length = heardMs(event)
    meta = [engineName(speechEngine(event)), `${count(event.chars ?? 0)} characters`, length ? audio(length) : null, time]
    value = event.latency_ms != null ? `made in ${duration(event.latency_ms)}` : undefined
  } else if (event.kind === 'stt') {
    title = bad ? "Didn't catch it" : 'Heard you'
    const length = heardMs(event)
    meta = [length ? `${audio(length)} heard` : null, `${count(event.chars ?? 0)} characters`, time]
    value = event.latency_ms != null ? `transcribed in ${duration(event.latency_ms)}` : undefined
  } else if (event.kind === 'handoff') {
    const hand = handoffOf(event)
    title = hand ? `${companion(hand.from)} to ${companion(hand.to)}` : 'Handoff'
    meta = ['Handoff', time]
  } else {
    title = KIND_WORDS[event.kind] ?? event.kind
    if (who) title = `${title}, ${who}`
    meta = [time]
  }
  const line =
    event.kind === 'handoff' ? event.detail?.split(': ').slice(1).join(': ') || null : event.kind === 'error' || event.kind === 'info' ? event.detail : null
  const short = line && line.length > 120 ? `${line.slice(0, 120)}…` : line
  return (
    <OpenRow title={title} detail={[meta.filter(Boolean).join(' · '), short].filter(Boolean).join('\n')} value={value} danger={bad} open={open} onToggle={onToggle} last={last}>
      <EventDetail event={event} models={models} />
    </OpenRow>
  )
}

const TTL_WORDS: Record<string, string> = { '5m': '5 minutes', '1h': '1 hour', both: '5 minutes and 1 hour' }

/** An opened event: its tokens and cost part by part (replies), then the facts the Mac lists. */
function EventDetail({ event, models }: { event: UsageEvent; models: PriceModel[] }) {
  const facts: [string, string][] = []
  const words: [string, string][] = []
  const add = (name: string, value: string | null | undefined) => {
    if (value != null && value !== '') facts.push([name, value])
  }
  const say = (name: string, value: string | null | undefined) => {
    if (value) words.push([name, value])
  }
  const parts = event.kind === 'llm' || event.kind === 'error' ? eventTokens(event) : null
  if (event.kind === 'llm' || event.kind === 'error') {
    add('Model', event.model ? modelName(event.model, models) : null)
    add('Rate card', rateCardWords(event.priceTier, models.find((model) => model.id === event.model)?.long?.above))
    add('Cache lifetime', event.cacheTtl ? TTL_WORDS[event.cacheTtl] : null)
    if (event.chars_in != null || event.chars != null)
      add('Characters', event.chars_in != null ? `${count(event.chars_in)} in, ${count(event.chars ?? 0)} out` : `${count(event.chars ?? 0)} out`)
    add('First word', event.ttft_ms != null ? duration(event.ttft_ms) : null)
    add('Total time', event.latency_ms != null ? duration(event.latency_ms) : null)
    add('Requests', event.requests != null ? count(event.requests) : null)
    add('Tool calls', event.toolCalls != null ? count(event.toolCalls) : null)
    add('Connector calls', event.connectorCalls != null ? count(event.connectorCalls) : null)
    add('Picture', event.picture === 'camera' ? 'From the camera' : event.picture === 'screen' ? 'Of the screen' : null)
    add('Thinking', event.thinking)
    say('Why', event.analysis)
    say('Tools', event.tools)
  } else if (event.kind === 'tts') {
    add('Engine', engineName(speechEngine(event)))
    add('Characters', count(event.chars ?? 0))
    const length = heardMs(event)
    add('Audio', length ? audio(length) : null)
    add('Time to make', event.latency_ms != null ? duration(event.latency_ms) : null)
  } else if (event.kind === 'stt') {
    const length = heardMs(event)
    add('Heard', length ? audio(length) : null)
    add('Characters', count(event.chars ?? 0))
    add('Time to transcribe', event.latency_ms != null ? duration(event.latency_ms) : null)
  }
  say('Detail', event.detail)
  const when = new Date(event.created_at)
  add('When', Number.isNaN(when.getTime()) ? event.created_at : `${longDay(dayString(when))}, ${eventTime(event.created_at, false)}`)
  return (
    <>
      {parts ? <PartLines parts={costParts(parts, event.cost)} /> : null}
      {parts ? <Line label="Total" value={`${count(tokensIn(parts) + parts.output)} · ${event.cost ? money(event.cost.total) : 'No price'}`} strong /> : null}
      {facts.map(([name, value]) => (
        <Line key={name} label={name} value={value} />
      ))}
      {words.map(([name, value]) => (
        <Words key={name} label={name} text={value} />
      ))}
    </>
  )
}
