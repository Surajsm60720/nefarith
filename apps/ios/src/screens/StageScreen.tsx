import { useCallback, useState } from 'react'
import { Stage, type StageStatus } from 'app-talk'
import { Text, useKeyboardInset, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { CastMarks, ConnectionPill, HeadphonesSign, LockSign, NoticeBanner } from '../components/stage/StageChrome'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import type { RootRoutes } from '../App'
import { lockNow, useLock } from '../lock'
import { isLocked } from '../lockWords'
import { activityFor, useAudioRoute, useStageMood } from '../components/stage/stageBits'
import { TalkBar } from '../components/stage/TalkBar'
import { agentFor, dismissNotice, sendTyped, startTalking, stopTalking, summon, unlink, useApp } from '../state'
import { talk } from '../talk'
import { hex, night, space } from '../theme'

/**
 * Home: the companion on stage under a night sky, her line as she says it, and the ways to
 * talk to her (the big button, the composer, the cast to call someone in).
 */
export function StageScreen() {
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboardInset()
  const connection = useApp((s) => s.connection)
  const agents = useApp((s) => s.agents)
  // Who is on stage follows her voice: a companion whose turn is queued waits for her first clip.
  const activeId = useApp((s) => s.stageAgentId)
  const threadId = useApp((s) => s.threadId)
  const voice = useApp((s) => s.voice)
  const mood = useStageMood()
  const audioRoute = useAudioRoute()
  const [stageStatus, setStageStatus] = useState<StageStatus | null>(null)
  const lock = useLock()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()

  const agent = agentFor(activeId)
  const activity = activityFor(voice.phase)
  const typing = keyboard > 0
  // Offline still tries: the engine then says what's wrong ("Can't reach …").
  const ready = Boolean(threadId)

  const onStatus = useCallback((status: StageStatus) => {
    // Only a load that worked clears the quiet fallback; retries don't flicker it.
    setStageStatus((current) => (status === 'loading' && current !== null ? current : status))
  }, [])
  const onDismiss = useCallback(() => dismissNotice(), [])

  const talkNow = useCallback(async () => {
    if (talk.micPermission() === 'undetermined' && !(await talk.requestMic())) return
    startTalking(true)
  }, [])

  const stageDown = stageStatus === 'unreachable' || stageStatus === 'error' || stageStatus === 'unauthorized'
  // A finished line stays until someone else is called in; then it was hers, not the new one's.
  const stale = voice.phase === 'idle' && voice.agentId !== null && voice.agentId !== activeId
  const caption = stale ? '' : voice.caption.trim()
  const heard = stale ? '' : voice.heard.trim()
  const showLine = voice.phase !== 'idle' || caption.length > 0
  const line = caption || (voice.phase === 'listening' ? 'Listening…' : voice.phase === 'thinking' || voice.phase === 'sending' ? '…' : '')

  return (
    <View layout={{ flex: 1 }} style={{ background: night.sky }}>
      {stageDown ? <QuietStage initial={agent.displayName.charAt(0)} glow={agent.glow} /> : null}
      <Stage
        agentId={agent.id}
        emotion={voice.emotion}
        activity={activity}
        mood={mood}
        onStatus={onStatus}
        layout={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }}
      />

      {/* A scrim under the words, so they read over her. */}
      <View
        isUserInteractionEnabled={false}
        layout={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: '56%' }}
        style={{
          background: { type: 'linear-gradient', colors: [hex('#14121B', 0), hex('#14121B', 0.6), hex('#14121B', 0.9)], locations: [0, 0.5, 1], start: { x: 0, y: 0 }, end: { x: 0, y: 1 } },
        }}
      />

      <View layout={{ flex: 1, paddingTop: insets.top + space.s, paddingHorizontal: space.l, paddingBottom: insets.bottom + keyboard + space.m }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.m }}>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.s, flexShrink: 1 }}>
            <View layout={{ width: 10, height: 10 }} style={{ background: hex(agent.glow), cornerRadius: 5 }} />
            <Text fontSize={22} fontWeight="bold" color={night.moon} numberOfLines={1} iosRenderer="core-text">
              {agent.displayName}
            </Text>
          </View>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.s, flexShrink: 0 }}>
            {lock?.on ? <LockSign locked={isLocked(lock)} onPress={() => (isLocked(lock) ? navigation.push('Unlock', { mode: 'unlock' }) : void lockNow())} /> : null}
            <HeadphonesSign route={audioRoute} />
            <ConnectionPill connection={connection} onPairAgain={unlink} />
          </View>
        </View>

        <View layout={{ marginTop: space.m }}>
          <NoticeBanner notice={voice.notice} onDismiss={onDismiss} />
        </View>

        <View layout={{ flex: 1 }} isUserInteractionEnabled={false} />

        {showLine || heard ? (
          <View layout={{ gap: space.s, marginBottom: space.l, alignItems: 'center' }} isUserInteractionEnabled={false}>
            {heard && voice.phase !== 'listening' ? (
              <Text fontSize={15} color={night.moonDim} textAlign="center" numberOfLines={2}>
                {`“${heard}”`}
              </Text>
            ) : null}
            {showLine && line ? (
              <Text fontSize={typing ? 17 : 21} fontWeight="medium" lineHeight={typing ? 22 : 27} color={night.moon} textAlign="center" numberOfLines={typing ? 2 : 5}>
                {line}
              </Text>
            ) : null}
          </View>
        ) : null}

        {typing ? null : (
          <View layout={{ marginBottom: space.s }}>
            <CastMarks agents={agents} activeId={activeId} onSummon={(id) => void summon(id)} />
          </View>
        )}

        <TalkBar
          phase={voice.phase}
          conversing={voice.conversing}
          glow={agent.glow}
          name={agent.displayName}
          disabled={!ready}
          onTalk={() => void talkNow()}
          onFinish={() => talk.finishListening()}
          onStop={stopTalking}
          onSend={sendTyped}
        />
      </View>
    </View>
  )
}

/** When the stage can't load (the Mac is out of reach on a first run): her initial in her light. */
function QuietStage({ initial, glow }: { initial: string; glow: string }) {
  return (
    <View isUserInteractionEnabled={false} layout={{ position: 'absolute', left: 0, right: 0, top: '22%', alignItems: 'center' }}>
      <View
        layout={{ width: 160, height: 160, borderWidth: 1.5, justifyContent: 'center', alignItems: 'center' }}
        style={{ cornerRadius: 80, borderColor: hex(glow, 0.6), background: hex(glow, 0.08) }}
      >
        <Text fontSize={68} fontWeight="bold" color={hex(glow, 0.9)} numberOfLines={1} iosRenderer="core-text">
          {initial}
        </Text>
      </View>
    </View>
  )
}
