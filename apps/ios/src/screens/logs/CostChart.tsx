import { useEffect, useState } from 'react'
import { Text, View } from 'nitro-ui-renderer'
import { Empty } from '../../components/library-ui'
import { usePalette, useTap } from '../../components/ui'
import { bucketTitle, bucketWords, money, plural, type Bucket } from '../../logsFormat'
import { space } from '../../theme'
import { Spoken } from './parts'
import { font } from '../../typeScale'

/**
 * Cost per hour (24 hours) or per day, one bar per bucket of the report's series, drawn with
 * plain views. Tapping a bar shows its value; tapping it again goes back to the range's total.
 */

const HEIGHT = 140

export function CostChart({ series, granularity, total, tint }: { series: Bucket[]; granularity: 'hour' | 'day'; total: number; tint: number }) {
  const palette = usePalette()
  const [chosen, setChosen] = useState<string | null>(null)
  // A new range (or a refresh that dropped the bucket) clears the choice.
  useEffect(() => {
    if (chosen && !series.some((bucket) => bucket.key === chosen)) setChosen(null)
  }, [series, chosen])

  const max = Math.max(0, ...series.map((bucket) => bucket.cost.total))
  const quiet = series.every((bucket) => bucket.calls === 0 && bucket.voiceClips === 0)
  if (!series.length || quiet) return <Empty symbol="chart.bar" title="Nothing logged in this range." />

  const picked = series.find((bucket) => bucket.key === chosen) ?? null
  const gap = series.length > 60 ? 1 : series.length > 32 ? 2 : 3
  const first = series[0]!
  const last = series[series.length - 1]!
  const middle = series[Math.floor(series.length / 2)]!
  const word = (bucket: Bucket) => bucketWords(bucket.key)

  return (
    <View layout={{ gap: space.m }}>
      <View layout={{ gap: 2, minHeight: 44 }}>
        <Text {...font.gloss} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
          {picked ? bucketTitle(picked.key) : granularity === 'hour' ? 'Cost per hour' : 'Cost per day'}
        </Text>
        <Text {...font.section} color={palette.label} numberOfLines={1} iosRenderer="core-text">
          {picked ? money(picked.cost.total) : money(total)}
        </Text>
        <Text {...font.gloss} color={palette.tertiary} numberOfLines={1} iosRenderer="core-text">
          {picked
            ? [plural(picked.replies, 'reply', 'replies'), picked.calls > picked.replies ? plural(picked.calls, 'call', 'calls') : null, picked.voiceClips ? plural(picked.voiceClips, 'voice clip', 'voice clips') : null]
                .filter(Boolean)
                .join(' · ')
            : 'In all. Tap a bar for its cost.'}
        </Text>
      </View>
      <View>
        {/* The top line: the highest bar's value. */}
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
          <View layout={{ flex: 1, height: 0.5 }} style={{ background: palette.line }} />
          <Text {...font.caption} color={palette.tertiary} numberOfLines={1} iosRenderer="core-text">
            {money(max)}
          </Text>
        </View>
        <View layout={{ flexDirection: 'row', alignItems: 'flex-end', height: HEIGHT, gap }}>
          {series.map((bucket) => (
            <Bar key={bucket.key} spoken={`${bucketTitle(bucket.key)}, ${money(bucket.cost.total)}`} value={bucket.cost.total} max={max} on={bucket.key === chosen} dim={chosen != null && bucket.key !== chosen} tint={tint} onPress={() => setChosen((current) => (current === bucket.key ? null : bucket.key))} />
          ))}
        </View>
        <View layout={{ height: 0.5 }} style={{ background: palette.line }} />
        <View layout={{ flexDirection: 'row', marginTop: 6 }}>
          <Axis text={word(first)} align="start" />
          {series.length > 4 ? <Axis text={word(middle)} align="center" /> : null}
          <Axis text={word(last)} align="end" />
        </View>
      </View>
    </View>
  )
}

function Bar({ spoken, value, max, on, dim, tint, onPress }: { spoken: string; value: number; max: number; on: boolean; dim: boolean; tint: number; onPress: () => void }) {
  const palette = usePalette()
  const tap = useTap(onPress)
  // Any cost at all gets a sliver, so a cheap hour is told apart from a quiet one.
  const height = max > 0 && value > 0 ? Math.max(3, Math.round((value / max) * HEIGHT)) : 0
  return (
    // The whole column takes the tap, not just the bar.
    <View gestureRecognizers={tap} layout={{ flex: 1, height: HEIGHT, justifyContent: 'flex-end' }} style={{ background: on ? (palette.dark ? 0xffffff14 : 0x1c1a240f) : 0x00000000, cornerRadius: 2 }}>
      <View layout={{ height }} style={{ background: tint, opacity: dim ? 0.4 : 1, cornerRadius: 2 }} />
      <Spoken text={`${spoken}${on ? ', selected' : ''}`} />
    </View>
  )
}

function Axis({ text, align }: { text: string; align: 'start' | 'center' | 'end' }) {
  const palette = usePalette()
  return (
    <Text {...font.caption} color={palette.tertiary} textAlign={align} numberOfLines={1} iosRenderer="core-text" layout={{ flex: 1 }}>
      {text}
    </Text>
  )
}
