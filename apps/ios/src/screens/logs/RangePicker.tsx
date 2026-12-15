import { useState } from 'react'
import { Text, View } from 'nitro-ui-renderer'
import { LiquidGlassView } from 'nitro-ui-glass'
import { Button, Card, Icon, usePalette, useTap } from '../../components/ui'
import { addDays, dayString, longDay, MAX_RANGE_DAYS, MONTHS_LONG, parseDay, RANGE_PRESETS, rangeWords, startOfDay, type RangeChoice, type RangePreset } from '../../logsFormat'
import { space } from '../../theme'
import { Spoken } from './parts'
import { font } from '../../typeScale'

/**
 * The range every number below follows: 24 hours, 7, 30 or 90 days, or Custom, which opens a
 * month calendar to pick a start and an end day (whole local days, end day included).
 */
export function RangePicker({
  choice,
  reported,
  onChange,
  onRefresh,
  busy,
  tint,
}: {
  choice: RangeChoice
  /** The range the hub reported on, which it cuts to 400 days. */
  reported: { from: string; to: string } | null
  onChange: (choice: RangeChoice) => void
  onRefresh: () => void
  busy: boolean
  tint: number
}) {
  const palette = usePalette()
  const [picking, setPicking] = useState(false)
  const openPicker = useTap(() => setPicking(true))

  const pick = (preset: RangePreset) => {
    if (preset === 'custom') {
      // Start from what's showing now: today alone, or the custom days chosen before.
      const today = dayString(new Date())
      onChange({ preset: 'custom', start: choice.start ?? today, end: choice.end ?? today })
      setPicking(true)
    } else {
      setPicking(false)
      onChange({ preset })
    }
  }

  return (
    <View layout={{ gap: space.s }}>
      <Segments options={RANGE_PRESETS} value={choice.preset} onChange={pick} tint={tint} />
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.s, paddingLeft: space.xs, minHeight: 44 }}>
        <View gestureRecognizers={choice.preset === 'custom' ? openPicker : undefined} layout={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Icon name="calendar" size={15} color={palette.secondary} />
          <Text {...font.subtitle} color={palette.secondary} numberOfLines={1} iosRenderer="core-text" layout={{ flexShrink: 1 }}>
            {rangeWords(choice, reported)}
          </Text>
          {choice.preset === 'custom' && !picking ? <Icon name="chevron.down" size={11} color={palette.tertiary} /> : null}
          {choice.preset === 'custom' && !picking ? <Spoken text="Change the days, button" /> : null}
        </View>
        <Button title={busy ? 'Refreshing' : 'Refresh'} symbol="arrow.clockwise" iconOnly small onPress={onRefresh} disabled={busy} />
      </View>
      {picking && choice.preset === 'custom' ? (
        <Calendar
          start={choice.start}
          end={choice.end}
          tint={tint}
          onChange={(start, end) => onChange({ preset: 'custom', start, end })}
          onDone={() => setPicking(false)}
        />
      ) : null}
    </View>
  )
}

const WEEK = ['M', 'T', 'W', 'T', 'F', 'S', 'S']

/**
 * A month of days. The first tap after a finished range starts a new one; the second ends it
 * (either order). Days after today can't be picked, nor, once a first day is tapped, days more
 * than 400 days from it (the most the hub reports on at once).
 */
function Calendar({ start, end, tint, onChange, onDone }: { start?: string; end?: string; tint: number; onChange: (start: string, end: string) => void; onDone: () => void }) {
  const palette = usePalette()
  const today = startOfDay(new Date())
  const first = parseDay(start) ?? today
  const [month, setMonth] = useState(() => new Date(first.getFullYear(), first.getMonth(), 1))
  // Waiting for the end day after a start was tapped.
  const [anchor, setAnchor] = useState<string | null>(null)

  const from = parseDay(start)
  const to = parseDay(end)
  const lead = (month.getDay() + 6) % 7
  const daysIn = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
  const cells: (Date | null)[] = [...Array.from({ length: lead }, () => null), ...Array.from({ length: daysIn }, (_, n) => new Date(month.getFullYear(), month.getMonth(), n + 1))]
  while (cells.length % 7) cells.push(null)
  const weeks = Array.from({ length: cells.length / 7 }, (_, n) => cells.slice(n * 7, n * 7 + 7))
  const canNext = new Date(month.getFullYear(), month.getMonth() + 1, 1) <= today

  // Within MAX_RANGE_DAYS of the first day tapped, the end day included.
  const anchorDay = parseDay(anchor ?? undefined)
  const tooFar = (day: Date) => !!anchorDay && (day < addDays(anchorDay, -(MAX_RANGE_DAYS - 1)) || day > addDays(anchorDay, MAX_RANGE_DAYS - 1))

  const tapDay = (day: Date) => {
    const key = dayString(day)
    if (anchor) {
      const [a, b] = anchor <= key ? [anchor, key] : [key, anchor]
      onChange(a, b)
      setAnchor(null)
    } else {
      onChange(key, key)
      setAnchor(key)
    }
  }

  const shiftMonth = (by: number) => setMonth((current) => new Date(current.getFullYear(), current.getMonth() + by, 1))

  return (
    <Card padded>
      <View layout={{ flexDirection: 'row', alignItems: 'center' }}>
        <Text {...font.navTitle} color={palette.label} numberOfLines={1} iosRenderer="core-text" layout={{ flex: 1 }}>
          {`${MONTHS_LONG[month.getMonth()]} ${month.getFullYear()}`}
        </Text>
        <MonthArrow symbol="chevron.left" label="Previous month" onPress={() => shiftMonth(-1)} />
        <MonthArrow symbol="chevron.right" label="Next month" onPress={canNext ? () => shiftMonth(1) : undefined} />
      </View>
      <View layout={{ gap: 2 }}>
        <View layout={{ flexDirection: 'row' }}>
          {WEEK.map((letter, index) => (
            <Text {...font.captionStrong} key={index} color={palette.tertiary} textAlign="center" numberOfLines={1} iosRenderer="core-text" layout={{ flex: 1 }}>
              {letter}
            </Text>
          ))}
        </View>
        {weeks.map((week, row) => (
          <View key={row} layout={{ flexDirection: 'row' }}>
            {week.map((day, index) => {
              if (!day) return <View key={index} layout={{ flex: 1, height: 40 }} />
              const inRange = !!from && !!to && day >= from && day <= to
              const edge = (!!from && day.getTime() === from.getTime()) || (!!to && day.getTime() === to.getTime())
              return (
                <DayCell
                  key={index}
                  day={day}
                  inRange={inRange}
                  edge={edge}
                  rangeStart={!!from && day.getTime() === from.getTime()}
                  rangeEnd={!!to && day.getTime() === to.getTime()}
                  today={day.getTime() === today.getTime()}
                  future={day > today || tooFar(day)}
                  tint={tint}
                  onPress={() => tapDay(day)}
                />
              )
            })}
          </View>
        ))}
      </View>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.m }}>
        <Text {...font.gloss} color={palette.secondary} iosRenderer="label" layout={{ flex: 1 }}>
          {anchor ? 'Now tap the last day.' : 'Tap the first day, then the last.'}
        </Text>
        <Button title="Done" small prominent tint={tint} onPress={onDone} />
      </View>
    </Card>
  )
}

function MonthArrow({ symbol, label, onPress }: { symbol: string; label: string; onPress?: () => void }) {
  const palette = usePalette()
  const tap = useTap(onPress)
  return (
    <View gestureRecognizers={onPress ? tap : undefined} layout={{ width: 44, height: 44, justifyContent: 'center', alignItems: 'center' }}>
      <Icon name={symbol} size={17} color={onPress ? palette.accent : palette.tertiary} />
      <Spoken text={onPress ? `${label}, button` : `${label}, dimmed`} />
    </View>
  )
}

function DayCell({
  day,
  inRange,
  edge,
  rangeStart,
  rangeEnd,
  today,
  future,
  tint,
  onPress,
}: {
  day: Date
  inRange: boolean
  edge: boolean
  rangeStart: boolean
  rangeEnd: boolean
  today: boolean
  future: boolean
  tint: number
  onPress: () => void
}) {
  const palette = usePalette()
  const tap = useTap(future ? undefined : onPress)
  const band = ((tint & 0xffffff00) | 0x38) >>> 0
  return (
    <View gestureRecognizers={future ? undefined : tap} layout={{ flex: 1, height: 40, justifyContent: 'center', alignItems: 'center' }}>
      {/* The band joining the days in the range; it stops at the middle of the first and last. */}
      {inRange && !(rangeStart && rangeEnd) ? (
        <View layout={{ position: 'absolute', top: 4, bottom: 4, left: rangeStart ? '50%' : 0, right: rangeEnd ? '50%' : 0 }} style={{ background: band }} />
      ) : null}
      <View layout={{ width: 34, height: 34, justifyContent: 'center', alignItems: 'center' }} style={{ background: edge ? tint : 0x00000000, cornerRadius: 17 }}>
        <Text {...font.body}
         
          fontWeight={edge || today ? 'semibold' : 'regular'}
          color={edge ? 0xffffffff : future ? palette.tertiary : today ? palette.accent : palette.label}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {String(day.getDate())}
        </Text>
      </View>
      <Spoken text={[longDay(dayString(day)), rangeStart && rangeEnd ? 'chosen' : rangeStart ? 'first day' : rangeEnd ? 'last day' : inRange ? 'in the range' : null, today ? 'today' : null, future ? 'dimmed' : 'button'].filter(Boolean).join(', ')} />
    </View>
  )
}

/**
 * A segmented control on glass, every option in view at once (five ranges don't fit as chips on
 * a phone without scrolling the chosen one out of sight).
 */
function Segments<T extends string>({ options, value, onChange, tint }: { options: { value: T; label: string }[]; value: T; onChange: (value: T) => void; tint: number }) {
  const palette = usePalette()
  return (
    <LiquidGlassView
      colorScheme={palette.glass}
      tintColor={palette.dark ? undefined : 0xffffff73}
      style={{ cornerRadius: 20 }}
      layout={{ height: 40, flexDirection: 'row', padding: 3, gap: 2 }}
    >
      {options.map((option) => (
        <Segment key={option.value} label={option.label} on={option.value === value} tint={tint} onPress={() => onChange(option.value)} />
      ))}
    </LiquidGlassView>
  )
}

function Segment({ label, on, tint, onPress }: { label: string; on: boolean; tint: number; onPress: () => void }) {
  const palette = usePalette()
  const tap = useTap(onPress)
  return (
    <View gestureRecognizers={tap} layout={{ flex: 1, justifyContent: 'center', alignItems: 'center' }} style={{ background: on ? tint : 0x00000000, cornerRadius: 17 }}>
      <Text {...font.subtitle} fontWeight={on ? 'semibold' : 'medium'} color={on ? 0xffffffff : palette.label} numberOfLines={1} iosRenderer="core-text">
        {label}
      </Text>
      <Spoken text={on ? 'selected' : 'button'} />
    </View>
  )
}
