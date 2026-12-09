import type { ReactNode } from 'react'
import { Text, View } from 'nitro-ui-renderer'
import { Card, Divider, Icon, usePalette, useTap } from '../../components/ui'
import { count, money, percent, tokens, type CostParts, type TokenParts } from '../../logsFormat'
import { useApp } from '../../state'
import { space } from '../../theme'

/** Pieces the Logs' sections share: a section heading, label/value lines, and cost part by part. */

/** A heading over a section, with an optional control on the right. */
export function Heading({ title, trailing }: { title: string; trailing?: ReactNode }) {
  const palette = usePalette()
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.s, paddingHorizontal: space.xs, minHeight: 20 }}>
      <Text fontSize={13} fontWeight="semibold" color={palette.secondary} numberOfLines={1} iosRenderer="core-text" layout={{ flex: 1 }}>
        {title}
      </Text>
      {trailing}
    </View>
  )
}

/** A section: its heading, a glass card, and an optional note under it. */
export function LogSection({ title, trailing, above, note, padded, children }: { title: string; trailing?: ReactNode; above?: ReactNode; note?: string; padded?: boolean; children: ReactNode }) {
  const palette = usePalette()
  return (
    <View layout={{ gap: space.s }}>
      <Heading title={title} trailing={trailing} />
      {above}
      <Card padded={padded}>{children}</Card>
      {note ? (
        <Text fontSize={13} color={palette.secondary} lineHeight={18} iosRenderer="label" layout={{ paddingHorizontal: space.xs }}>
          {note}
        </Text>
      ) : null}
    </View>
  )
}

/** A label on the left, its value on the right, in a padded card or an opened row. */
export function Line({ label, value, sub, strong }: { label: string; value: string; sub?: string; strong?: boolean }) {
  const palette = usePalette()
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.m }}>
      <View layout={{ flex: 1, gap: 1 }}>
        <Text fontSize={15} color={palette.label} lineHeight={20} iosRenderer="label">
          {label}
        </Text>
        {sub ? (
          <Text fontSize={13} color={palette.secondary} lineHeight={17} iosRenderer="label">
            {sub}
          </Text>
        ) : null}
      </View>
      <Text fontSize={15} fontWeight={strong ? 'semibold' : 'regular'} color={strong ? palette.label : palette.secondary} textAlign="end" lineHeight={20} iosRenderer="label" layout={{ maxWidth: '60%' }}>
        {value}
      </Text>
    </View>
  )
}

/** A line of words under a label ("Why", "Tools", "Detail"). */
export function Words({ label, text }: { label: string; text: string }) {
  const palette = usePalette()
  return (
    <View layout={{ gap: 2 }}>
      <Text fontSize={13} fontWeight="semibold" color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
        {label}
      </Text>
      <Text fontSize={15} color={palette.label} lineHeight={20} iosRenderer="label">
        {text}
      </Text>
    </View>
  )
}

/**
 * Words only VoiceOver reads (NitroUI has no accessibility props): a transparent 1-point label,
 * as in ui.tsx's icon-only Button. Put it inside the view that takes the tap, so double-tapping
 * it there presses that view.
 */
export function Spoken({ text }: { text: string }) {
  return (
    <Text fontSize={1} color={0x00000000} numberOfLines={1} iosRenderer="label" layout={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
      {text}
    </Text>
  )
}

/** A hairline between groups inside a padded card. */
export function Rule() {
  const palette = usePalette()
  return <View layout={{ height: 0.5 }} style={{ background: palette.line }} />
}

/** A thin share bar: `share` of the track (0..1) filled with `color`. */
export function ShareBar({ share, color }: { share: number; color: number }) {
  const palette = usePalette()
  const width = Math.max(0, Math.min(1, share)) * 100
  return (
    <View layout={{ height: 4, overflow: 'hidden' }} style={{ background: palette.dark ? 0xffffff1a : 0x1c1a2414, cornerRadius: 2 }}>
      <View layout={{ width: `${width}%`, minWidth: share > 0 ? 3 : 0, height: 4 }} style={{ background: color, cornerRadius: 2 }} />
    </View>
  )
}

/** The parts a cost is made of, with their tokens: New input, Cache read, Cache write (5 min / 1 h), Output. */
export type Part = { key: string; label: string; tokens: number; cost: number | null; sub?: string }

export function costParts(parts: TokenParts, cost: CostParts | null): Part[] {
  const both = parts.cacheWrite5m > 0 && parts.cacheWrite1h > 0
  const input: Part = { key: 'input', label: 'New input', tokens: parts.input, cost: cost?.input ?? null }
  const read: Part = { key: 'cacheRead', label: 'Cache read', tokens: parts.cacheRead, cost: cost?.cacheRead ?? null }
  const output: Part = { key: 'output', label: 'Output', tokens: parts.output, cost: cost?.output ?? null }
  // Both lifetimes, with their dollars apart (newer hubs): one row each.
  if (both && (cost == null || (cost.cacheWrite5m != null && cost.cacheWrite1h != null))) {
    return [
      input,
      read,
      { key: 'cacheWrite5m', label: 'Cache write (5 min)', tokens: parts.cacheWrite5m, cost: cost?.cacheWrite5m ?? null },
      { key: 'cacheWrite1h', label: 'Cache write (1 h)', tokens: parts.cacheWrite1h, cost: cost?.cacheWrite1h ?? null },
      output,
    ]
  }
  return [
    input,
    read,
    {
      key: 'cacheWrite',
      label: both ? 'Cache write' : parts.cacheWrite1h ? 'Cache write (1 h)' : parts.cacheWrite5m ? 'Cache write (5 min)' : 'Cache write',
      tokens: parts.cacheWrite5m + parts.cacheWrite1h,
      cost: cost?.cacheWrite ?? null,
      sub: both ? `5 min ${count(parts.cacheWrite5m)}, 1 h ${count(parts.cacheWrite1h)}` : undefined,
    },
    output,
  ]
}

/** Each part as tokens, dollars and share of the total, with a thin bar (Where the cost goes). */
export function PartBars({ parts, total, color }: { parts: Part[]; total: number; color: number }) {
  const palette = usePalette()
  return (
    <View layout={{ gap: 18 }}>
      {parts.map((part) => (
        <View key={part.key} layout={{ gap: 5 }}>
          <View layout={{ flexDirection: 'row', alignItems: 'baseline', gap: space.m }}>
            <Text fontSize={15} color={palette.label} numberOfLines={1} iosRenderer="core-text" layout={{ flex: 1 }}>
              {part.label}
            </Text>
            <Text fontSize={15} fontWeight="semibold" color={palette.label} numberOfLines={1} iosRenderer="core-text">
              {money(part.cost)}
            </Text>
          </View>
          <ShareBar share={total > 0 && part.cost ? part.cost / total : 0} color={color} />
          <Text fontSize={13} color={palette.secondary} lineHeight={17} iosRenderer="label">
            {[`${tokens(part.tokens)} tokens`, part.sub, `${percent(part.cost ?? 0, total)} of the cost`].filter(Boolean).join(' · ')}
          </Text>
        </View>
      ))}
    </View>
  )
}

/** Each part as a plain line (an opened breakdown row or reply). */
export function PartLines({ parts }: { parts: Part[] }) {
  return (
    <View layout={{ gap: space.s }}>
      {parts.map((part) => (
        <Line key={part.key} label={part.label} sub={part.sub} value={part.cost == null ? count(part.tokens) : `${count(part.tokens)} · ${money(part.cost)}`} />
      ))}
    </View>
  )
}

/** A row that opens: its summary always, `children` under it once opened. */
export function OpenRow({
  title,
  detail,
  value,
  danger,
  open,
  onToggle,
  last,
  children,
}: {
  title: string
  detail?: string
  value?: string
  danger?: boolean
  open: boolean
  onToggle?: () => void
  last?: boolean
  children?: ReactNode
}) {
  const palette = usePalette()
  const tap = useTap(onToggle)
  return (
    <View layout={{ paddingLeft: 16 }}>
      <View gestureRecognizers={onToggle ? tap : undefined} layout={{ flexDirection: 'row', alignItems: 'center', gap: space.m, paddingVertical: 11, paddingRight: 16, minHeight: 52 }}>
        <View layout={{ flex: 1, gap: 3 }}>
          <Text fontSize={16} fontWeight="semibold" color={danger ? palette.danger : palette.label} numberOfLines={1} iosRenderer="core-text">
            {title}
          </Text>
          {detail ? (
            <Text fontSize={13} color={palette.secondary} lineHeight={18} iosRenderer="label">
              {detail}
            </Text>
          ) : null}
        </View>
        {value ? (
          <Text fontSize={15} fontWeight="medium" color={palette.label} numberOfLines={1} iosRenderer="core-text">
            {value}
          </Text>
        ) : null}
        {onToggle ? <Icon name={open ? 'chevron.up' : 'chevron.down'} size={12} color={palette.tertiary} /> : null}
        {onToggle ? <Spoken text={`${title}, ${value ? `${value}, ` : ''}${open ? 'open, button, double tap to close' : 'button, double tap to open'}`} /> : null}
      </View>
      {open && children ? <View layout={{ paddingRight: 16, paddingBottom: 14, gap: space.m }}>{children}</View> : null}
      {last ? null : <Divider inset={0} />}
    </View>
  )
}

/** A companion's name from the cast; an id the cast doesn't have stays as it is. */
export function useCompanionName(): (id: string | null | undefined) => string | null {
  const agents = useApp((s) => s.agents)
  return (id) => (id ? (agents.find((agent) => agent.id === id)?.displayName ?? id) : null)
}
