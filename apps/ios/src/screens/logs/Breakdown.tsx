import { useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { Chips, Empty } from '../../components/library-ui'
import { Button } from '../../components/ui'
import { bucketWords, count, longDay, modelName, money, plural, PURPOSE_WORDS, tokens, tokensIn, type Bucket, type UsageReport } from '../../logsFormat'
import { costParts, Line, LogSection, OpenRow, PartLines, useCompanionName } from './parts'
import { space } from '../../theme'

/**
 * The range split one way at a time: by day, month, companion, chat, model or purpose. A row
 * opens to its tokens and cost part by part, which is how a day is checked against the
 * Anthropic Console.
 */

export type BreakdownBy = 'day' | 'month' | 'companion' | 'chat' | 'model' | 'purpose'

export const BREAKDOWNS: { value: BreakdownBy; label: string }[] = [
  { value: 'day', label: 'Day' },
  { value: 'month', label: 'Month' },
  { value: 'companion', label: 'Companion' },
  { value: 'chat', label: 'Chat' },
  { value: 'model', label: 'Model' },
  { value: 'purpose', label: 'Purpose' },
]

/** Rows a breakdown shows before "Show all". */
const ROWS = 12

export function Breakdown({ report, tint }: { report: UsageReport; tint: number }) {
  const [by, setBy] = useState<BreakdownBy>('day')
  const [open, setOpen] = useState<string | null>(null)
  const [all, setAll] = useState(false)
  const companion = useCompanionName()

  const rows = (() => {
    switch (by) {
      // Newest first, quiet days left out.
      case 'day':
        return [...report.byDay].reverse().filter(active)
      case 'month':
        return [...report.byMonth].reverse().filter(active)
      case 'companion':
        return report.byCompanion.filter(active)
      case 'chat':
        return report.byChat.filter(active)
      case 'model':
        return report.byModel.filter(active)
      case 'purpose':
        return report.byPurpose.filter(active)
    }
  })()
  const shown = all ? rows : rows.slice(0, ROWS)
  const noun = by === 'day' ? 'days' : by === 'month' ? 'months' : by === 'chat' ? 'chats' : 'rows'
  const label = (bucket: Bucket) => {
    switch (by) {
      case 'day':
        return longDay(bucket.key)
      case 'month':
        return bucketWords(bucket.key)
      case 'companion':
        return companion(bucket.key) ?? bucket.label
      case 'model':
        return modelName(bucket.key, report.prices.models)
      case 'purpose':
        return PURPOSE_WORDS[bucket.key] ?? bucket.label
      default:
        return bucket.label
    }
  }
  const note = by === 'chat' && report.chats > report.byChat.length ? `The ${report.byChat.length} chats that cost most, of ${report.chats}.` : undefined

  return (
    <View layout={{ gap: space.s }}>
      <LogSection
        title="Breakdown"
        note={note}
        above={
          <Chips
            options={BREAKDOWNS}
            value={by}
            onChange={(value) => {
              setBy(value)
              setOpen(null)
              setAll(false)
            }}
            tint={tint}
          />
        }
      >
        {rows.length === 0 ? (
          <Empty symbol="tray" title="No Claude calls or voice clips in this range." />
        ) : (
          shown.map((bucket, index) => {
            const key = `${by}:${bucket.key}`
            return (
              <OpenRow
                key={key}
                title={label(bucket)}
                detail={[plural(bucket.calls, 'call', 'calls'), `${tokens(tokensIn(bucket.tokens))} in`, `${tokens(bucket.tokens.output)} out`].join(' · ')}
                value={money(bucket.cost.total)}
                open={open === key}
                onToggle={() => setOpen((current) => (current === key ? null : key))}
                last={index === shown.length - 1}
              >
                <BucketDetail bucket={bucket} />
              </OpenRow>
            )
          })
        )}
      </LogSection>
      {rows.length > ROWS ? <Button title={all ? 'Show fewer' : `Show all ${rows.length} ${noun}`} small onPress={() => setAll((value) => !value)} /> : null}
    </View>
  )
}

function active(bucket: Bucket): boolean {
  return bucket.calls > 0 || bucket.voiceClips > 0
}

function BucketDetail({ bucket }: { bucket: Bucket }) {
  return (
    <>
      <PartLines parts={costParts(bucket.tokens, bucket.cost)} />
      <Line label="Total" value={`${tokens(tokensIn(bucket.tokens) + bucket.tokens.output)} · ${money(bucket.cost.total)}`} strong />
      <Line label="Replies" value={count(bucket.replies)} />
      <Line label="Characters" value={`${count(bucket.charsIn)} in, ${count(bucket.charsOut)} out`} />
      {bucket.voiceClips ? <Line label="Voice" value={`${count(bucket.voiceClips)} clips, ${count(bucket.voiceChars)} characters`} /> : null}
    </>
  )
}
