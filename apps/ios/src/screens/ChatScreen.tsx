import { useCallback, useEffect, useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { LiquidGlassView } from 'nitro-ui-glass'
import { ScrollView, ScrollViewContent, Text, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { Backdrop, Button, Callout, controlTint, Dot, Emblem, Icon, usePalette, type Palette } from '../components/ui'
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

/** The stack's navigation bar under the status bar. */
const NAV_BAR = 54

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

  const agent = agentFor(load.kind === 'ready' ? load.detail.thread.active_agent_id : null)

  const talkHere = () => {
    const agentId = load.kind === 'ready' ? load.detail.thread.active_agent_id : null
    setThread(threadId, agentId)
    navigation.goBack()
  }

  const messages = load.kind === 'ready' ? load.detail.messages.slice(-200) : []

  return (
    <View layout={{ flex: 1 }}>
      <Backdrop glow={agent.glow} />
      {/* The navigation bar floats over the messages; leave room for it under the status bar. */}
      <ScrollView layout={{ flex: 1 }} contentInsetAdjustmentBehavior="never">
        <ScrollViewContent layout={{ paddingHorizontal: 16, paddingTop: insets.top + NAV_BAR + space.m, paddingBottom: insets.bottom + 96, gap: space.m }}>
          {load.kind === 'loading' ? (
            <Text fontSize={15} color={palette.secondary} textAlign="center" iosRenderer="label">
              Loading…
            </Text>
          ) : load.kind === 'failed' ? (
            <View layout={{ gap: space.m }}>
              <Callout symbol="wifi.exclamationmark" text={load.message} color={palette.warn} />
              <Button title="Try Again" symbol="arrow.clockwise" onPress={() => void refresh()} />
            </View>
          ) : messages.length === 0 ? (
            <View layout={{ alignItems: 'center', gap: space.s, paddingVertical: space.xxl }}>
              <Icon name="bubble.left.and.text.bubble.right" size={40} color={palette.tertiary} />
              <Text fontSize={15} color={palette.secondary} textAlign="center" lineHeight={20} iosRenderer="label">
                Nothing here yet. Tap Talk Here, then say hello on the Stage.
              </Text>
            </View>
          ) : (
            messages.map((message, index) => (
              <Bubble key={message.id} message={message} palette={palette} showName={message.role === 'assistant' && messages[index - 1]?.agent_id !== message.agent_id} />
            ))
          )}
        </ScrollViewContent>
      </ScrollView>
      {/* The action floats on glass over the messages, like iOS's bottom bars. */}
      <View layout={{ position: 'absolute', left: 16, right: 16, bottom: insets.bottom + space.s }}>
        {current ? (
          <LiquidGlassView
            colorScheme={palette.glass}
            style={{ cornerRadius: 26 }}
            layout={{ height: 52, flexDirection: 'row', gap: space.s, justifyContent: 'center', alignItems: 'center' }}
          >
            <Dot color={palette.good} />
            <Text fontSize={15} fontWeight="semibold" color={palette.label} numberOfLines={1} iosRenderer="core-text">
              You’re talking in this chat
            </Text>
          </LiquidGlassView>
        ) : (
          <Button title="Talk Here" symbol="waveform" prominent tint={controlTint(agent)} large onPress={talkHere} />
        )}
      </View>
    </View>
  )
}

function Bubble({ message, palette, showName }: { message: Message; palette: Palette; showName: boolean }) {
  const mine = message.role === 'user'
  const agent = agentFor(message.agent_id)
  if (mine) {
    return (
      <View layout={{ alignItems: 'flex-end' }}>
        <View layout={{ maxWidth: '82%', paddingHorizontal: 14, paddingVertical: 9 }} style={{ background: palette.tint, cornerRadius: radius.panel, cornerCurve: 'continuous' }}>
          <Text fontSize={16} lineHeight={21} color={0xffffffff} iosRenderer="label">
            {message.content}
          </Text>
        </View>
      </View>
    )
  }
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.s }}>
      <View layout={{ width: 28 }}>{showName ? <Emblem agent={agent} size={28} /> : null}</View>
      <View layout={{ flex: 1, alignItems: 'flex-start', gap: 4 }}>
        {showName ? (
          <Text fontSize={12} fontWeight="semibold" color={hex(palette.dark ? agent.glow : agent.accent)} numberOfLines={1} iosRenderer="core-text" layout={{ paddingHorizontal: space.xs }}>
            {agent.displayName}
          </Text>
        ) : null}
        <View
          layout={{ maxWidth: '92%', paddingHorizontal: 14, paddingVertical: 9, borderWidth: 0.5 }}
          style={{ background: palette.surface, borderColor: palette.surfaceLine, cornerRadius: radius.panel, cornerCurve: 'continuous' }}
        >
          <Text fontSize={16} lineHeight={21} color={palette.label} iosRenderer="label">
            {message.content}
          </Text>
        </View>
      </View>
    </View>
  )
}
