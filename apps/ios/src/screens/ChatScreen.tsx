import { useCallback, useEffect, useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { ScrollView, ScrollViewContent, Text, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { Button, usePalette } from '../components/ui'
import { HubError, hubJson } from '../hub'
import { agentFor, setThread, useApp } from '../state'
import { hex, radius, space } from '../theme'

/** One chat, read on the phone. "Talk here" makes it the chat the Stage and the Action button use. */

type Message = {
  id: string
  role: 'user' | 'assistant'
  content: string
  agent_id: string | null
  source: string | null
  created_at: string
}

type ThreadDetail = { thread: { id: string; title: string; active_agent_id: string | null }; messages: Message[] }

type Load = { kind: 'loading' } | { kind: 'ready'; detail: ThreadDetail } | { kind: 'failed'; message: string }

export function ChatScreen({ route }: { route: { params: RootRoutes['Chat'] } }) {
  const { threadId } = route.params
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const current = useApp((s) => s.threadId === threadId)
  const turns = useApp((s) => s.turns)
  const [load, setLoad] = useState<Load>({ kind: 'loading' })

  const refresh = useCallback(async () => {
    try {
      setLoad({ kind: 'ready', detail: await hubJson<ThreadDetail>(`/api/threads/${threadId}`) })
    } catch (error) {
      setLoad({ kind: 'failed', message: error instanceof HubError ? error.message : 'Couldn’t open this chat.' })
    }
  }, [threadId])

  useEffect(() => {
    void refresh()
  }, [refresh, turns])

  const talkHere = () => {
    const agentId = load.kind === 'ready' ? load.detail.thread.active_agent_id : null
    setThread(threadId, agentId)
    navigation.goBack()
  }

  const messages = load.kind === 'ready' ? load.detail.messages.slice(-200) : []

  return (
    <View layout={{ flex: 1 }} style={{ background: palette.background }}>
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingHorizontal: space.l, paddingTop: space.l, paddingBottom: space.xl, gap: space.m }}>
          {load.kind === 'loading' ? (
            <Text fontSize={15} color={palette.secondary} iosRenderer="label">
              Loading…
            </Text>
          ) : load.kind === 'failed' ? (
            <Text fontSize={15} color={palette.danger} iosRenderer="label">
              {load.message}
            </Text>
          ) : messages.length === 0 ? (
            <Text fontSize={15} color={palette.secondary} iosRenderer="label">
              Nothing here yet. Tap Talk here, then say hello on the Stage.
            </Text>
          ) : (
            messages.map((message) => <Bubble key={message.id} message={message} />)
          )}
        </ScrollViewContent>
      </ScrollView>
      <View layout={{ paddingHorizontal: space.l, paddingTop: space.m, paddingBottom: insets.bottom + space.m }}>
        {current ? (
          <Text fontSize={15} color={palette.secondary} textAlign="center" iosRenderer="label">
            You’re talking in this chat.
          </Text>
        ) : (
          <Button title="Talk here" prominent large onPress={talkHere} />
        )}
      </View>
    </View>
  )
}

function Bubble({ message }: { message: Message }) {
  const palette = usePalette()
  const mine = message.role === 'user'
  const agent = agentFor(message.agent_id)
  return (
    <View layout={{ alignItems: mine ? 'flex-end' : 'flex-start', gap: 4 }}>
      {mine ? null : (
        <Text fontSize={12} fontWeight="semibold" color={hex(agent.glow)} numberOfLines={1} iosRenderer="core-text" layout={{ paddingHorizontal: space.xs }}>
          {agent.displayName}
        </Text>
      )}
      <View
        layout={{ maxWidth: '82%', paddingHorizontal: 14, paddingVertical: 9 }}
        style={{ background: mine ? palette.accent : palette.card, cornerRadius: radius.panel, cornerCurve: 'continuous' }}
      >
        <Text fontSize={16} lineHeight={21} color={mine ? 0xffffffff : palette.label} iosRenderer="label">
          {message.content}
        </Text>
      </View>
    </View>
  )
}
