import { useCallback, useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { Chip, Field, Label, SheetPage } from '../components/library-ui'
import { Button, Callout, Card, controlTint, Footnote, Row, useConfirm, useOnStage, usePalette } from '../components/ui'
import { hubJson } from '../hub'
import { CHAT_TITLE_MAX, chats as api, chatsOlderThan, messageOf, PRUNE_CHOICES, useLive } from '../library'
import { ensureThread, getState } from '../state'
import { space } from '../theme'
import { font } from '../typeScale'

/**
 * A chat's sheet: rename it, or delete it (tap twice). Opened from the chat itself or by
 * holding its row in Chats. A deleted chat can be brought back from Chats for a short while.
 */
export function ChatEditScreen({ route }: { route: { params: RootRoutes['ChatEdit'] } }) {
  const { threadId } = route.params
  const palette = usePalette()
  const her = useOnStage()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const [title, setTitle] = useState(route.params.title)
  const [confirmDelete, setConfirmDelete] = useConfirm()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const clean = title.replace(/\s+/g, ' ').trim()
  const changed = clean !== route.params.title.trim()

  const run = async (work: () => Promise<unknown>, after: () => void) => {
    setSaving(true)
    setError('')
    try {
      await work()
      after()
    } catch (failure) {
      setError(messageOf(failure, 'That didn’t go through. Try again.'))
      setSaving(false)
    }
  }

  const rename = () =>
    run(
      () => api.rename(threadId, clean),
      () => navigation.goBack(),
    )

  const remove = () =>
    run(
      async () => {
        await api.remove(threadId)
        // The Stage was talking in it: it moves to the newest chat left (or a new one).
        if (getState().threadId === threadId) await ensureThread()
      },
      // Back to the list of chats, past the chat itself if it was open.
      () => navigation.popToTop(),
    )

  return (
    <SheetPage>
      <View layout={{ gap: space.s }}>
        <Label>Name</Label>
        <Field placeholder="New chat" defaultValue={route.params.title} onChange={setTitle} />
        {clean.length > CHAT_TITLE_MAX ? <Footnote>{`Keep it under ${CHAT_TITLE_MAX} characters (${clean.length} now).`}</Footnote> : null}
      </View>
      {error ? <Callout symbol="exclamationmark.triangle.fill" text={error} color={palette.warn} /> : null}
      <Button
        title="Rename"
        prominent
        large
        tint={controlTint(her)}
        disabled={saving || !clean || !changed || clean.length > CHAT_TITLE_MAX}
        onPress={() => void rename()}
      />
      <View layout={{ gap: space.s }}>
        <Button
          title={confirmDelete ? 'Tap Again to Delete' : 'Delete Chat'}
          symbol="trash"
          destructive
          prominent={confirmDelete}
          tint={confirmDelete ? palette.danger : undefined}
          disabled={saving}
          onPress={() => (confirmDelete ? void remove() : setConfirmDelete(true))}
        />
        <Footnote>Deleted on your Mac too. You can bring it back from Chats for a little while.</Footnote>
      </View>
    </SheetPage>
  )
}

type ThreadLite = { id: string; last_active_at: string | null }

/** Chats › Delete Old Chats: everything quiet for a week, a month or 3 months, after a second tap. */
export function ChatsCleanupScreen() {
  const palette = usePalette()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const fetcher = useCallback(async () => (await hubJson<{ threads: ThreadLite[] }>('/api/threads')).threads, [])
  const { load } = useLive(fetcher, ['threads'])
  const [days, setDays] = useState<number>(30)
  const [confirm, setConfirm] = useConfirm()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const threads = load.kind === 'ready' ? load.value : []
  const count = chatsOlderThan(threads, days).length
  const choice = PRUNE_CHOICES.find((entry) => entry.days === days)
  const noun = count === 1 ? 'chat' : 'chats'

  const remove = async () => {
    setSaving(true)
    setError('')
    try {
      const outcome = await api.removeOlderThan(days)
      if (outcome.deleted.includes(getState().threadId ?? '')) await ensureThread()
      navigation.goBack()
    } catch (failure) {
      setError(messageOf(failure, 'That didn’t go through. Try again.'))
      setSaving(false)
    }
  }

  return (
    <SheetPage>
      <View layout={{ gap: space.s }}>
        <Label>Nothing said in</Label>
        <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.s }}>
          {PRUNE_CHOICES.map((entry) => (
            <Chip
              key={entry.days}
              label={entry.label}
              on={entry.days === days}
              tint={palette.danger}
              onPress={() => {
                setDays(entry.days)
                setConfirm(false)
              }}
            />
          ))}
        </View>
      </View>
      <Card>
        <Row
          title={load.kind === 'ready' ? (count ? `${count} ${noun}` : 'No chats that old') : 'Counting…'}
          detail={`Quiet for more than ${(choice?.label ?? `${days} days`).toLowerCase()}`}
          last
        />
      </Card>
      {error ? <Callout symbol="exclamationmark.triangle.fill" text={error} color={palette.warn} /> : null}
      <Button
        title={count === 0 ? 'Delete Chats' : confirm ? `Tap again to delete ${count} ${noun}` : `Delete ${count} ${noun}`}
        symbol="trash"
        destructive
        prominent={confirm}
        tint={confirm ? palette.danger : undefined}
        disabled={saving || count === 0}
        onPress={() => (confirm ? void remove() : setConfirm(true))}
      />
      <Text {...font.gloss} color={palette.secondary} iosRenderer="label" layout={{ paddingHorizontal: space.xs }}>
        Deleted on your Mac too. You can bring them back from Chats for a little while.
      </Text>
    </SheetPage>
  )
}
