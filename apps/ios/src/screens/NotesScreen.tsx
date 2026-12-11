import { useCallback, useEffect, useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Keyboard, Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { Empty, Field, SearchField, SheetPage, StackPage } from '../components/library-ui'
import { Button, Callout, Card, controlTint, Footnote, relativeTime, Row, useOnStage, usePalette } from '../components/ui'
import { hubJson } from '../hub'
import { LockedCard } from '../components/Locked'
import { useLocked } from '../lock'
import { loadNotes, messageOf, noteParts, notes as api, useLive, type Note } from '../library'
import { agentFor } from '../state'
import { space } from '../theme'

/**
 * Notes, as on the Mac's Notes panel: what you or a companion wrote down. Search, add, edit,
 * delete; changes anywhere show here live.
 */

const NOTE_MAX = 4000

export function NotesScreen() {
  const palette = usePalette()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 250)
    return () => clearTimeout(timer)
  }, [query])
  const fetcher = useCallback(() => loadNotes(debounced), [debounced])
  const { load, reload } = useLive(fetcher, ['notes'])
  const locked = useLocked() || (load.kind === 'failed' && load.locked === true)

  const list = load.kind === 'ready' ? load.value.notes : []
  const total = load.kind === 'ready' ? load.value.total : 0

  if (locked) {
    return (
      <StackPage>
        <LockedCard text="Your notes are hidden while the lock is on." />
      </StackPage>
    )
  }

  return (
    <StackPage>
      {total > 0 ? <SearchField placeholder="Search notes" onChange={setQuery} /> : null}
      <Button title="New Note" symbol="square.and.pencil" onPress={() => navigation.push('NoteEdit', {})} />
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
      ) : list.length === 0 ? (
        <Card padded>
          {debounced ? (
            <Empty symbol="magnifyingglass" title={`Nothing for “${debounced}”`} />
          ) : (
            <Empty symbol="note.text" title="No notes yet" text="Ask a companion to note something down, or write one here." />
          )}
        </Card>
      ) : (
        <Card>
          {list.map((note, index) => {
            const { title, rest } = noteParts(note.text)
            return (
              <Row
                key={note.id}
                title={title}
                detail={[rest.length > 110 ? `${rest.slice(0, 110).trimEnd()}…` : rest, `${relativeTime(note.updatedAt)}${note.agentId ? ` · ${agentFor(note.agentId).displayName}` : ''}`]
                  .filter(Boolean)
                  .join('\n')}
                chevron
                onPress={() => {
                  void Keyboard.dismiss()
                  navigation.push('NoteEdit', { id: note.id })
                }}
                last={index === list.length - 1}
              />
            )
          })}
        </Card>
      )}
    </StackPage>
  )
}

/** Writing a new note or editing one, in a sheet. */
export function NoteEditScreen({ route }: { route: { params: RootRoutes['NoteEdit'] } }) {
  const palette = usePalette()
  const her = useOnStage()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const id = route.params?.id
  const fetcher = useCallback(async () => (id == null ? null : (await hubJson<{ note: Note }>(`/api/notes/${id}`)).note), [id])
  const { load } = useLive(fetcher, ['notes'], (event) => (event.data as { id?: number } | null)?.id === id)
  const note = load.kind === 'ready' ? load.value : null
  const [text, setText] = useState<string | null>(null)
  const [base, setBase] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState('')

  // What the editor started from, so a change made elsewhere meanwhile can be pointed out.
  useEffect(() => {
    if (note && base === null) setBase(note.text)
  }, [note, base])

  if (id != null && load.kind === 'loading') {
    return (
      <SheetPage>
        <Text fontSize={15} color={palette.secondary} iosRenderer="label">
          Loading…
        </Text>
      </SheetPage>
    )
  }
  if (id != null && !note) {
    return (
      <SheetPage>
        <Callout symbol="trash" text={load.kind === 'failed' ? load.message : 'This note is gone. It may have been deleted on another device.'} color={palette.secondary} />
        <Button title="Close" onPress={() => navigation.goBack()} />
      </SheetPage>
    )
  }

  const value = (text ?? note?.text ?? '').trim()
  const changed = note ? value !== note.text : value.length > 0
  const changedElsewhere = note && base !== null && note.text !== base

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

  return (
    <SheetPage>
      {changedElsewhere ? <Callout symbol="arrow.triangle.2.circlepath" text="This note changed on another device. Saving replaces that with yours." color={palette.warn} /> : null}
      <Field multiline minHeight={260} placeholder="Write it down…" defaultValue={note?.text} onChange={setText} />
      {value.length > NOTE_MAX ? <Footnote>{`Notes can be up to ${NOTE_MAX} characters (${value.length} now).`}</Footnote> : null}
      {error ? <Callout symbol="exclamationmark.triangle.fill" text={error} color={palette.warn} /> : null}
      <Button
        title={note ? 'Save' : 'Add Note'}
        prominent
        large
        tint={controlTint(her)}
        disabled={saving || !value || !changed || value.length > NOTE_MAX}
        onPress={() => void run(() => (note ? api.edit(note.id, value) : api.add(value)))}
      />
      {note ? (
        <View layout={{ gap: space.s }}>
          <Button
            title={confirmDelete ? 'Tap Again to Delete' : 'Delete Note'}
            symbol="trash"
            destructive
            prominent={confirmDelete}
            tint={confirmDelete ? palette.danger : undefined}
            disabled={saving}
            onPress={() => (confirmDelete ? void run(() => api.remove(note.id)) : setConfirmDelete(true))}
          />
          <Footnote>{`Written ${relativeTime(note.createdAt)}${note.agentId ? ` by ${agentFor(note.agentId).displayName}` : ''}${note.updatedAt !== note.createdAt ? `, changed ${relativeTime(note.updatedAt)}` : ''}.`}</Footnote>
        </View>
      ) : null}
    </SheetPage>
  )
}
