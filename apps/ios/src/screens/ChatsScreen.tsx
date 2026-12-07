import { useCallback, useEffect, useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { Button, Callout, Card, controlTint, Dot, Emblem, Header, Page, relativeTime, Row, Icon, useOnStage, usePalette } from '../components/ui'
import { HubError, hubJson } from '../hub'
import { agentFor, newThread, useApp } from '../state'
import { hex, space, withAlpha } from '../theme'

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
  const her = useOnStage()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const currentThread = useApp((s) => s.threadId)
  const turns = useApp((s) => s.turns)
  const online = useApp((s) => s.connection.state === 'online')
  const hubName = useApp((s) => (s.connection.state === 'unpaired' ? '' : s.connection.hub.name))
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [starting, setStarting] = useState(false)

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
    setStarting(true)
    const id = await newThread()
    setStarting(false)
    if (id) navigation.push('Chat', { threadId: id, title: 'New chat' })
  }

  const count = load.kind === 'ready' ? load.threads.length : 0

  return (
    <Page
      header={
        <Header
          symbol="bubble.left.and.bubble.right.fill"
          title="Chats"
          subtitle={hubName ? `On ${hubName}` : undefined}
          tint={controlTint(her)}
          trailing={<Button title="New" symbol="square.and.pencil" small prominent tint={controlTint(her)} disabled={starting} onPress={() => void start()} />}
        />
      }
    >
      {load.kind === 'loading' ? (
        <Card>
          <Row title="Loading your chats…" last />
        </Card>
      ) : load.kind === 'failed' ? (
        <View layout={{ gap: space.m }}>
          <Callout symbol="wifi.exclamationmark" text={load.message} color={palette.warn} />
          <Button title="Try Again" symbol="arrow.clockwise" onPress={() => void refresh()} />
        </View>
      ) : count === 0 ? (
        <Card padded>
          <View layout={{ alignItems: 'center', gap: space.s, paddingVertical: space.l }}>
            <Icon name="bubble.left.and.text.bubble.right" size={40} color={palette.tertiary} />
            <Text fontSize={17} fontWeight="semibold" color={palette.label} iosRenderer="label">
              No chats yet
            </Text>
            <Text fontSize={15} color={palette.secondary} textAlign="center" lineHeight={20} iosRenderer="label">
              Say something on the Stage and it lands here.
            </Text>
          </View>
        </Card>
      ) : load.kind === 'ready' ? (
        <Card>
          {load.threads.map((thread, index) => {
            const agent = agentFor(thread.active_agent_id)
            const when = relativeTime(thread.last_active_at ?? thread.updated_at)
            const here = thread.id === currentThread
            return (
              <Row
                key={thread.id}
                icon={<Emblem agent={agent} size={36} />}
                title={thread.title || 'New chat'}
                detail={`${agent.displayName} · ${when}`}
                right={here ? <Badge text="Talking here" color={hex(palette.dark ? agent.glow : agent.accent)} /> : undefined}
                chevron
                onPress={() => open(thread)}
                last={index === count - 1}
              />
            )
          })}
        </Card>
      ) : null}
    </Page>
  )
}

function Badge({ text, color }: { text: string; color: number }) {
  const palette = usePalette()
  return (
    <View layout={{ paddingHorizontal: 8, height: 22, flexDirection: 'row', alignItems: 'center', gap: 5 }} style={{ background: withAlpha(color, 0.18), cornerRadius: 11 }}>
      <Dot color={color} size={6} />
      <Text fontSize={12} fontWeight="semibold" color={palette.label} numberOfLines={1} iosRenderer="core-text">
        {text}
      </Text>
    </View>
  )
}
