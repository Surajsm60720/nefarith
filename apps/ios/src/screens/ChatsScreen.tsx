import { useCallback, useEffect, useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { Dot, Page, relativeTime, Row, Section, usePalette } from '../components/ui'
import { HubError, hubJson } from '../hub'
import { agentFor, newThread, useApp } from '../state'
import { hex, space } from '../theme'

/** The chats on your Mac, newest first. Open one to read it or carry it on. */

export type ThreadRow = {
  id: string
  title: string
  active_agent_id: string | null
  last_active_at: string | null
  updated_at: string
  message_count: number
}

type Load = { kind: 'loading' } | { kind: 'ready'; threads: ThreadRow[] } | { kind: 'failed'; message: string }

export function ChatsScreen() {
  const palette = usePalette()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const currentThread = useApp((s) => s.threadId)
  const turns = useApp((s) => s.turns)
  const online = useApp((s) => s.connection.state === 'online')
  const [load, setLoad] = useState<Load>({ kind: 'loading' })

  const refresh = useCallback(async () => {
    try {
      const { threads } = await hubJson<{ threads: ThreadRow[] }>('/api/threads')
      setLoad({ kind: 'ready', threads: threads.slice(0, 100) })
    } catch (error) {
      setLoad({ kind: 'failed', message: error instanceof HubError ? error.message : 'Couldn’t load your chats.' })
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh, turns, online])

  const open = (thread: ThreadRow) => navigation.push('Chat', { threadId: thread.id, title: thread.title || 'Chat' })

  const start = async () => {
    const id = await newThread()
    if (id) navigation.push('Chat', { threadId: id, title: 'New chat' })
  }

  return (
    <Page>
      <Section>
        <Row title="New chat" onPress={() => void start()} last />
      </Section>
      {load.kind === 'loading' ? (
        <Text fontSize={15} color={palette.secondary} iosRenderer="label" layout={{ paddingHorizontal: space.l }}>
          Loading your chats…
        </Text>
      ) : load.kind === 'failed' ? (
        <Section footer={load.message}>
          <Row title="Try again" onPress={() => void refresh()} last />
        </Section>
      ) : load.threads.length === 0 ? (
        <Text fontSize={15} color={palette.secondary} iosRenderer="label" layout={{ paddingHorizontal: space.l }}>
          No chats yet. Say something on the Stage and it lands here.
        </Text>
      ) : (
        <Section header="On your Mac">
          {load.threads.map((thread, index) => {
            const agent = agentFor(thread.active_agent_id)
            const when = relativeTime(thread.last_active_at ?? thread.updated_at)
            return (
              <Row
                key={thread.id}
                title={thread.title || 'New chat'}
                detail={`${agent.displayName} · ${when}${thread.id === currentThread ? ' · talking here' : ''}`}
                right={<Chevron color={hex(agent.glow)} />}
                onPress={() => open(thread)}
                last={index === load.threads.length - 1}
              />
            )
          })}
        </Section>
      )}
    </Page>
  )
}

function Chevron({ color }: { color: number }) {
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.s }}>
      <Dot color={color} />
    </View>
  )
}
