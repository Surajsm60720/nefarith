import { useCallback, useEffect, useRef, useState } from 'react'
import { Stage, type StageStatus, type StageTouchLine } from 'app-talk'
import { useSafeAreaInsets, View, type ViewRef } from 'nitro-ui-renderer'
import { Face } from '../components/ui'
import { CastMenu, ConnectionPill, HeadphonesButton, ListeningPill, NameChip, NoticeBanner, TimeChip } from '../components/stage/StageChrome'
import { OverlayBoundary } from '../components/stage/OverlayBoundary'
import { ReplyPill } from '../components/stage/ReplyPill'
import { Talking } from '../components/stage/Talking'
import { Working } from '../components/stage/Working'
import { stageCard, timeOfDay } from '../components/stage/stageText'
import { activityFor, useAudioRoute, useListenSeconds, useOpeningMoment, useStageMood, useTap } from '../components/stage/stageBits'
import { haptic } from '../native'
import { agentFor, dismissNotice, startTalking, stopTalking, summon, unlink, useApp } from '../state'
import { talk } from '../talk'
import { night, space } from '../theme'

/**
 * Home: her whole figure on the stage, nothing over her but see-through glass. Top left, her face
 * and name (tap for someone else). Top right: the time of day for a few seconds when the app
 * opens, then the AirPods mark only while headphones are in (else nothing), and Listening with a
 * timer while you talk. At the bottom, over the tab bar: her words with the talk button (a pill,
 * or a card with More for a longer reply); while you talk, a card with your words, your voice and
 * Stop; when you stop, her pill with your words and three quiet dots until she answers. Only a
 * turn that uses a connector (her calendar, LifeOS, Grafana…) shows the card with her step and
 * progress instead, from the moment the hub names that step.
 *
 * She can be touched (a tap, a rub on her head, a drag): the stage page handles that itself, so
 * nothing here may sit over her and catch the touch. Only the chips at the top and the card at
 * the bottom take touches; the space between lets them through.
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
  const opening = useOpeningMoment(connection.state === 'online')
  const root = useRef<ViewRef>(null)
  const [height, setHeight] = useState(0)
  useEffect(() => {
    // The screen's height, for how tall her open reply may grow (the bottom 55% or so).
    const measure = () => {
      try {
        const frame = root.current?.getFrame()
        if (frame && frame.height > 0) setHeight(frame.height)
      } catch {
        // Keep the fallback.
      }
    }
    const timers = [0, 500].map((ms) => setTimeout(measure, ms))
    return () => timers.forEach(clearTimeout)
  }, [])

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
  const listenSeconds = useListenSeconds(listening)
  const reply = voice.reply && (!voice.reply.agentId || voice.reply.agentId === activeId) ? voice.reply : null
  // After you stop and before her reply starts. Once it has started this turn (`replied`), the
  // pauses between her sentences (thinking while the next clip is made) keep her reply up.
  // Her steps only while a connector step runs; a plain reply just waits, then answers.
  const card = stageCard(voice.phase, voice.replied, Boolean(voice.status))
  const waiting = card === 'waiting'
  const heard = voice.heard || voice.liveWords
  // Her touch line, while she says it or, with no voice, while it's up to read; never over a reply.
  const touched = (voice.phase === 'idle' || (voice.phase === 'speaking' && voice.touch)) && touchLine && touchLine.agentId === activeId ? touchLine : null
  const text = touched?.line ?? (reply?.text || (voice.phase === 'speaking' ? voice.caption : '')) ?? ''
  const gloss = touched ? touched.gloss : reply?.text ? reply.gloss : null
  const busy = voice.phase !== 'idle' || voice.conversing
  // Above the tab bar (the tab screen's bottom inset stops at it).
  const bottom = insets.bottom + space.s
  // Her open reply stops below her face: about the bottom 55% of the screen, less the tab bar gap.
  const openMax = height > 0 ? Math.round(height * 0.55) - bottom : 470

  const pill = (
    <ReplyPill
      agent={agent}
      text={waiting ? '' : text}
      gloss={waiting ? null : gloss}
      waiting={waiting ? { heard } : null}
      busy={busy}
      disabled={!ready}
      openMax={openMax}
      onTalk={() => void talkNow()}
      onStop={listening ? () => talk.finishListening() : stopTalking}
    />
  )

  return (
    <View ref={root} layout={{ flex: 1 }} style={{ background: night.sky }}>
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
        <OverlayBoundary name="chrome" resetKey={voice.phase}>
          <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.m }}>
            <NameChip agent={agent} listening={listening} open={castOpen} onToggle={() => setCastOpen((was) => !was)} />
            {/* One thing at a time on the right, so her name always fits: trouble first, then the time chip. */}
            <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.s, flexShrink: 1 }}>
              <ConnectionPill connection={connection} onPairAgain={unlink} />
              {listening ? (
                <ListeningPill seconds={listenSeconds} />
              ) : opening.showing && connection.state === 'online' ? (
                <TimeChip time={timeOfDay(opening.hour)} glow={agent.glow} />
              ) : (
                <HeadphonesButton route={audioRoute} />
              )}
            </View>
          </View>
          {castOpen ? <CastMenu agents={agents} activeId={activeId} onPick={pick} /> : null}
          {voice.notice && !castOpen ? (
            <View layout={{ alignItems: 'center' }}>
              <NoticeBanner notice={voice.notice} onDismiss={onDismiss} />
            </View>
          ) : null}
        </OverlayBoundary>
      </View>

      <View layout={{ position: 'absolute', left: 16, right: 16, bottom }}>
        {/* A card that fails falls back to the plain pill (Stop still works), never a white screen. */}
        <OverlayBoundary name="card" resetKey={voice.phase} fallback={<OverlayBoundary name="pill" resetKey={voice.phase}>{pill}</OverlayBoundary>}>
          {listening ? (
            <Talking words={voice.liveWords} glow={agent.glow} onStop={() => talk.finishListening()} />
          ) : card === 'working' ? (
            <Working status={voice.status} heard={heard} glow={agent.glow} onStop={stopTalking} />
          ) : (
            pill
          )}
        </OverlayBoundary>
      </View>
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
