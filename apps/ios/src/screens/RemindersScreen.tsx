import { useCallback, useEffect, useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { Chip, Empty, Field, Label, SheetPage, StackPage } from '../components/library-ui'
import { Button, Callout, Card, controlTint, Footnote, Icon, Row, Section, SymbolTile, useOnStage, usePalette } from '../components/ui'
import { LockedCard } from '../components/Locked'
import { useLocked } from '../lock'
import { loadReminders, localInput, messageOf, reminders as api, useLive, type Reminder } from '../library'
import { agentFor } from '../state'
import { hex, space } from '../theme'

/**
 * Reminders, as on the Mac's Reminders panel: what's coming up, what went off and isn't done,
 * and the past week. Add, change the words or time, mark done, snooze, delete with Undo.
 */

const TILE = { coming: hex('#FF9F0A'), fired: hex('#FF453A'), done: hex('#8E8E93') }

export function RemindersScreen() {
  const palette = usePalette()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const { load, reload } = useLive(loadReminders, ['reminders', 'reminder'])
  const locked = useLocked() || (load.kind === 'failed' && load.locked === true)
  const [busy, setBusy] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [now, setNow] = useState(Date.now())

  // Undo lasts as long as the hub allows: drop the offer when its time is up.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(timer)
  }, [])

  const act = async (id: number, work: () => Promise<unknown>) => {
    setBusy(id)
    setError('')
    try {
      await work()
      await reload()
    } catch (failure) {
      setError(messageOf(failure, 'That didn’t go through. Try again.'))
    } finally {
      setBusy(null)
    }
  }

  if (locked) {
    return (
      <StackPage>
        <LockedCard text="Your reminders are hidden while the lock is on. They still go off, as “You have a reminder.”" />
      </StackPage>
    )
  }

  if (load.kind !== 'ready') {
    return (
      <StackPage>
        {load.kind === 'failed' ? (
          <View layout={{ gap: space.m }}>
            <Callout symbol="wifi.exclamationmark" text={load.message} color={palette.warn} />
            <Button title="Try Again" symbol="arrow.clockwise" onPress={() => void reload()} />
          </View>
        ) : (
          <Card padded>
            <Text fontSize={15} color={palette.secondary} iosRenderer="label">
              Loading…
            </Text>
          </Card>
        )}
      </StackPage>
    )
  }

  const lists = load.value
  const wentOff = lists.recent.filter((reminder) => reminder.status === 'fired')
  const done = lists.recent.filter((reminder) => reminder.status === 'done')
  const undos = lists.cancelled.filter((reminder) => reminder.restoreBefore && Date.parse(reminder.restoreBefore) > now)
  const nothing = !lists.pending.length && !wentOff.length && !done.length

  return (
    <StackPage>
      <Button title="New Reminder" symbol="plus" onPress={() => navigation.push('ReminderEdit', {})} />
      {error ? <Callout symbol="exclamationmark.triangle.fill" text={error} color={palette.warn} /> : null}
      {undos.length ? (
        <Card>
          {undos.map((reminder, index) => (
            <Row
              key={reminder.id}
              icon={<Icon name="trash" size={17} color={palette.secondary} />}
              title={`Deleted “${reminder.text}”`}
              right={<Button title="Undo" small disabled={busy === reminder.id} onPress={() => void act(reminder.id, () => api.restore(reminder.id))} />}
              last={index === undos.length - 1}
            />
          ))}
        </Card>
      ) : null}

      {nothing ? (
        <Card padded>
          <Empty symbol="bell" title="No reminders" text="Ask a companion to remind you of something, or add one here." />
        </Card>
      ) : null}

      {wentOff.length ? (
        <Section header="Went off">
          {wentOff.map((reminder, index) => (
            <ReminderRow
              key={reminder.id}
              reminder={reminder}
              tile={TILE.fired}
              symbol="bell.badge.fill"
              last={index === wentOff.length - 1}
              onPress={() => navigation.push('ReminderEdit', { id: reminder.id })}
              right={<Button title="Done" symbol="checkmark" small disabled={busy === reminder.id} onPress={() => void act(reminder.id, () => api.done(reminder.id))} />}
            />
          ))}
        </Section>
      ) : null}

      {lists.pending.length ? (
        <Section header="Coming up">
          {lists.pending.map((reminder, index) => (
            <ReminderRow
              key={reminder.id}
              reminder={reminder}
              tile={TILE.coming}
              symbol="bell.fill"
              last={index === lists.pending.length - 1}
              onPress={() => navigation.push('ReminderEdit', { id: reminder.id })}
            />
          ))}
        </Section>
      ) : null}

      {done.length ? (
        <Section header="Done this week">
          {done.map((reminder, index) => (
            <ReminderRow key={reminder.id} reminder={reminder} tile={TILE.done} symbol="checkmark" last={index === done.length - 1} />
          ))}
        </Section>
      ) : null}
    </StackPage>
  )
}

function ReminderRow({ reminder, tile, symbol, last, onPress, right }: { reminder: Reminder; tile: number; symbol: string; last: boolean; onPress?: () => void; right?: React.ReactNode }) {
  const by = reminder.agentId ? ` · ${agentFor(reminder.agentId).displayName}` : ''
  return (
    <Row
      icon={<SymbolTile name={symbol} color={tile} />}
      title={reminder.text}
      detail={`${reminder.status === 'fired' ? 'Went off ' : ''}${reminder.dueLocal}${reminder.late ? ' (late)' : ''}${by}`}
      right={right}
      chevron={Boolean(onPress) && !right}
      onPress={onPress}
      last={last}
    />
  )
}

// MARK: The sheet

const DAY = 86_400_000
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function atClock(base: Date, hours: number, minutes: number): Date {
  const date = new Date(base)
  date.setHours(hours, minutes, 0, 0)
  return date
}

/** The next whole five minutes, at least 10 minutes from now. */
function soon(): Date {
  const date = new Date(Date.now() + 10 * 60_000)
  date.setSeconds(0, 0)
  date.setMinutes(Math.ceil(date.getMinutes() / 5) * 5)
  return date
}

function presets(): { label: string; at: Date }[] {
  const now = new Date()
  const evening = atClock(now, 18, 0)
  const tomorrow = atClock(new Date(now.getTime() + DAY), 9, 0)
  return [
    { label: 'In 10 min', at: new Date(Math.ceil((now.getTime() + 10 * 60_000) / 60_000) * 60_000) },
    { label: 'In 1 hour', at: new Date(Math.ceil((now.getTime() + 60 * 60_000) / 60_000) * 60_000) },
    evening.getTime() > now.getTime() + 15 * 60_000 ? { label: 'This evening', at: evening } : { label: 'Tomorrow evening', at: new Date(evening.getTime() + DAY) },
    { label: 'Tomorrow morning', at: tomorrow },
  ]
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

function describe(date: Date): string {
  const today = new Date()
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  if (sameDay(date, today)) return `Today at ${time}`
  if (sameDay(date, new Date(today.getTime() + DAY))) return `Tomorrow at ${time}`
  return `${WEEKDAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]} at ${time}`
}

/** Adding a reminder, or changing, finishing, snoozing or deleting one, in a sheet. */
export function ReminderEditScreen({ route }: { route: { params: RootRoutes['ReminderEdit'] } }) {
  const palette = usePalette()
  const her = useOnStage()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const id = route.params?.id
  const fetcher = useCallback(async () => {
    if (id == null) return null
    const lists = await loadReminders()
    return [...lists.pending, ...lists.recent].find((reminder) => reminder.id === id) ?? null
  }, [id])
  const { load } = useLive(fetcher, ['reminders', 'reminder'])
  const reminder = load.kind === 'ready' ? load.value : null
  const [text, setText] = useState<string | null>(null)
  const [at, setAt] = useState<Date | null>(null)
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState('')

  if (id != null && load.kind === 'loading') {
    return (
      <SheetPage>
        <Text fontSize={15} color={palette.secondary} iosRenderer="label">
          Loading…
        </Text>
      </SheetPage>
    )
  }
  if (id != null && !reminder) {
    return (
      <SheetPage>
        <Callout symbol="trash" text={load.kind === 'failed' ? load.message : 'This reminder is gone. It may have been deleted on another device.'} color={palette.secondary} />
        <Button title="Close" onPress={() => navigation.goBack()} />
      </SheetPage>
    )
  }

  const fired = reminder?.status === 'fired'
  const finished = reminder?.status === 'done' || reminder?.status === 'cancelled'
  // One that went off keeps its words: only a new time can be given (as on the Mac).
  const words = (text ?? reminder?.text ?? '').replace(/\s+/g, ' ').trim()
  const chosen = at ?? (reminder && !fired ? new Date(reminder.dueAt) : null) ?? soon()
  const timeChanged = !reminder || fired || at !== null
  const textChanged = !reminder || (!fired && words !== reminder.text)
  const past = chosen.getTime() < Date.now() + 30_000

  const run = async (work: () => Promise<unknown>) => {
    setSaving(true)
    setError('')
    try {
      await work()
      navigation.goBack()
    } catch (failure) {
      setError(messageOf(failure, 'That didn’t save. Try again.'))
      setSaving(false)
    }
  }

  const save = () =>
    run(() =>
      reminder
        ? api.edit(reminder.id, { ...(textChanged ? { text: words } : {}), ...(timeChanged ? { at: localInput(chosen) } : {}) })
        : api.add(words, localInput(chosen)),
    )

  const day0 = new Date()
  const days = Array.from({ length: 7 }, (_, n) => new Date(day0.getTime() + n * DAY))
  const shift = (minutes: number) => setAt(new Date(chosen.getTime() + minutes * 60_000))

  return (
    <SheetPage>
      {finished ? <Callout symbol="checkmark.circle.fill" text="This one is done." color={palette.good} /> : null}
      <View layout={{ gap: space.s }}>
        <Label>Remind me to</Label>
        {fired ? (
          <Card padded>
            <Text fontSize={17} color={palette.label} lineHeight={22} iosRenderer="label">
              {reminder!.text}
            </Text>
          </Card>
        ) : (
          <Field placeholder="Call the dentist" defaultValue={reminder?.text} onChange={setText} />
        )}
      </View>

      {finished ? null : (
        <View layout={{ gap: space.s }}>
          <Label>{fired ? 'Remind me again' : 'When'}</Label>
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.s }}>
            {presets().map((preset) => (
              <Chip key={preset.label} label={preset.label} on={at !== null && Math.abs(chosen.getTime() - preset.at.getTime()) < 60_000} tint={controlTint(her)} onPress={() => setAt(preset.at)} />
            ))}
          </View>
          <Card padded>
            <Text fontSize={20} fontWeight="semibold" color={past ? palette.danger : palette.label} textAlign="center" numberOfLines={1} iosRenderer="core-text">
              {describe(chosen)}
            </Text>
            <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.s, justifyContent: 'center' }}>
              {days.map((day, n) => (
                <Chip
                  key={n}
                  label={n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : WEEKDAYS[day.getDay()]!}
                  on={sameDay(day, chosen)}
                  tint={controlTint(her)}
                  onPress={() => setAt(atClock(day, chosen.getHours(), chosen.getMinutes()))}
                />
              ))}
            </View>
            <View layout={{ flexDirection: 'row', justifyContent: 'center', gap: space.s }}>
              <Button title="−1 h" small onPress={() => shift(-60)} />
              <Button title="+1 h" small onPress={() => shift(60)} />
              <Button title="−5 min" small onPress={() => shift(-5)} />
              <Button title="+5 min" small onPress={() => shift(5)} />
            </View>
          </Card>
          {past ? <Footnote>That time has passed. Pick a later one.</Footnote> : null}
        </View>
      )}

      {error ? <Callout symbol="exclamationmark.triangle.fill" text={error} color={palette.warn} /> : null}

      {finished ? null : (
        <Button
          title={reminder ? (fired ? 'Remind Me Then' : 'Save') : 'Add Reminder'}
          prominent
          large
          tint={controlTint(her)}
          disabled={saving || !words || past || (!!reminder && !fired && !textChanged && !timeChanged)}
          onPress={() => void save()}
        />
      )}

      {reminder && !finished ? (
        <View layout={{ gap: space.s }}>
          <View layout={{ flexDirection: 'row', gap: space.s }}>
            <View layout={{ flex: 1 }}>
              <Button title="Done" symbol="checkmark" disabled={saving} onPress={() => void run(() => api.done(reminder.id))} />
            </View>
            {fired ? (
              <>
                <View layout={{ flex: 1 }}>
                  <Button title="10 min" symbol="zzz" disabled={saving} onPress={() => void run(() => api.snooze(reminder.id, 10))} />
                </View>
                <View layout={{ flex: 1 }}>
                  <Button title="1 hour" symbol="zzz" disabled={saving} onPress={() => void run(() => api.snooze(reminder.id, 60))} />
                </View>
              </>
            ) : null}
          </View>
          <Button
            title={confirmDelete ? 'Tap Again to Delete' : 'Delete Reminder'}
            symbol="trash"
            destructive
            prominent={confirmDelete}
            tint={confirmDelete ? palette.danger : undefined}
            disabled={saving}
            onPress={() => (confirmDelete ? void run(() => api.remove(reminder.id)) : setConfirmDelete(true))}
          />
          {confirmDelete ? <Footnote>You can undo it from the list for a few minutes.</Footnote> : null}
        </View>
      ) : null}
    </SheetPage>
  )
}
