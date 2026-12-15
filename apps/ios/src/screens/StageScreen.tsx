import { useCallback, useState } from 'react'
import { Stage, type StageStatus, type StageTouchLine } from 'app-talk'
import { useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { Face } from '../components/ui'
import { CastMenu, ConnectionPill, HeadphonesSign, NameChip, NoticeBanner } from '../components/stage/StageChrome'
import { ReplyPill } from '../components/stage/ReplyPill'
import { Talking } from '../components/stage/Talking'
import { activityFor, useAudioRoute, useStageMood, useTap } from '../components/stage/stageBits'
import { haptic } from '../native'
import { agentFor, dismissNotice, startTalking, stopTalking, summon, unlink, useApp } from '../state'
import { talk } from '../talk'
import { night, space } from '../theme'

/**
 * Home: her whole figure on the stage, nothing over her but see-through glass: her name at the
 * top (tap it to call in someone else), and her reply in a pill over the tab bar with the talk
 * button. While you talk, your words show as you say them over her colour line with your voice
 * on it; when you stop, the pill says what she's doing until she answers.
 *
 * She can be touched (a tap, a rub on her head, a drag): the stage page handles that itself, so
 * nothing here may sit over her and catch the touch. The name and the pill are small boxes at
 * the top and bottom; your words let touches through.
 */
export function StageScreen() {
  const insets = useSafeAreaInsets()
  const connection = useApp((s) => s.connection)
  const agents = useApp((s) => s.agents)
  // Who is on stage follows her voice: a companion whose turn is queued waits for her first clip.
  const activeId = useApp((s) => s.stageAgentId)
  const threadId = useApp((s) => s.threadId)
  const voice = useApp((s) => s.voice)
  const mood = useStageMood()
  const audioRoute = useAudioRoute()
  const [stageStatus, setStageStatus] = useState<StageStatus | null>(null)
  /** What she said when touched, while she says it (the app plays her voice; an older page plays it itself). */
  const [touchLine, setTouchLine] = useState<StageTouchLine | null>(null)
  const [castOpen, setCastOpen] = useState(false)
  const closeCast = useTap(() => setCastOpen(false))

  const agent = agentFor(activeId)
  const activity = activityFor(voice.phase)
  // Offline still tries: the engine then says what's wrong ("Can't reach …").
  const ready = Boolean(threadId)

  const onStatus = useCallback((status: StageStatus) => {
    // Only a load that worked clears the quiet fallback; retries don't flicker it.
    setStageStatus((current) => (status === 'loading' && current !== null ? current : status))
  }, [])
  const onDismiss = useCallback(() => dismissNotice(), [])
  const onTouchLine = useCallback((line: StageTouchLine | null) => setTouchLine(line), [])

  const talkNow = useCallback(async () => {
    if (talk.micPermission() === 'undetermined' && !(await talk.requestMic())) return
    startTalking(true)
  }, [])

  const pick = useCallback((id: string) => {
    setCastOpen(false)
    if (id === activeId) return
    haptic('select')
    void summon(id)
  }, [activeId])

  const stageDown = stageStatus === 'unreachable' || stageStatus === 'error' || stageStatus === 'unauthorized'
  const listening = voice.phase === 'listening'
  // Before her reply starts: what she's doing, and what you said.
  const reply = voice.reply && (!voice.reply.agentId || voice.reply.agentId === activeId) ? voice.reply : null
  const replyStarted = Boolean(voice.reply && voice.reply.messageId === null && voice.reply.text)
  const working = (voice.phase === 'sending' || voice.phase === 'thinking') && !replyStarted ? { status: voice.status, heard: voice.heard || voice.liveWords } : null
  // Her touch line, while she says it or, with no voice, while it's up to read; never over a reply.
  const touched = (voice.phase === 'idle' || (voice.phase === 'speaking' && voice.touch)) && touchLine && touchLine.agentId === activeId ? touchLine : null
  const text = touched?.line ?? (reply?.text || (voice.phase === 'speaking' ? voice.caption : '')) ?? ''
  const gloss = touched ? touched.gloss : reply?.text ? reply.gloss : null
  const busy = voice.phase !== 'idle' || voice.conversing
  // Above the tab bar (the tab screen's bottom inset stops at it).
  const bottom = insets.bottom + space.s

  return (
    <View layout={{ flex: 1 }} style={{ background: night.sky }}>
      {stageDown ? <QuietStage agentId={agent.id} /> : null}
      <Stage
        agentId={agent.id}
        emotion={voice.emotion}
        activity={activity}
        mood={mood}
        onStatus={onStatus}
        onTouchLine={onTouchLine}
        layout={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }}
      />

      {castOpen ? <View gestureRecognizers={closeCast} layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} /> : null}

      <View layout={{ position: 'absolute', left: 16, right: 16, top: insets.top + space.xs, gap: space.m }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.m }}>
          <NameChip agent={agent} listening={listening} open={castOpen} onToggle={() => setCastOpen((was) => !was)} />
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.s, flexShrink: 0 }}>
            <ConnectionPill connection={connection} onPairAgain={unlink} />
            <HeadphonesSign route={audioRoute} />
          </View>
        </View>
        {castOpen ? <CastMenu agents={agents} activeId={activeId} onPick={pick} /> : null}
        {voice.notice && !castOpen ? (
          <View layout={{ alignItems: 'center' }}>
            <NoticeBanner notice={voice.notice} onDismiss={onDismiss} />
          </View>
        ) : null}
      </View>

      {listening ? (
        <Talking words={voice.liveWords} glow={agent.glow} bottom={bottom + space.l} onStop={() => talk.finishListening()} />
      ) : (
        <View layout={{ position: 'absolute', left: 16, right: 16, bottom }}>
          <ReplyPill agent={agent} text={text} gloss={gloss} working={working} busy={busy} disabled={!ready} onTalk={() => void talkNow()} onStop={stopTalking} />
        </View>
      )}
    </View>
  )
}

/** When the stage can't load (the Mac is out of reach on a first run): her colour mark, large. */
function QuietStage({ agentId }: { agentId: string }) {
  return (
    <View isUserInteractionEnabled={false} layout={{ position: 'absolute', left: 0, right: 0, top: '24%', alignItems: 'center' }}>
      <Face agent={agentFor(agentId)} size={140} />
    </View>
  )
}
