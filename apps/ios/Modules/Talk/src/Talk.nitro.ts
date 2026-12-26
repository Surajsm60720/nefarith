import { iOS, type HybridObject } from 'nitro-core'
import type { AudioRoute } from './AudioRoute'
import type { HubLink } from './HubLink'
import type { ListenerSubscription } from './ListenerSubscription'
import type { MicPermission } from './MicPermission'
import type { HapticKind, LiveWordsLanguage } from './Feedback'
import type { TalkOverPrefs } from './TalkOverPrefs'

export * from '#nitro/Talk'

/**
 * The phone's voice: records you, sends it to the hub, plays her reply as it renders and
 * drives the stage's mouth. Everything runs on the hub; this only moves audio and events.
 * Native so the Action button can use it without the app's screens running.
 *
 * Events come as (name, JSON): the hub's turn events (heard, unheard, user, agent, mood,
 * delta, sentence, action, memory, done, error) plus phase, level, clip, notice, timing, and
 * app ({state: 'active' | 'background'}: the app came to the front or went to the background), and
 * talkOver ({state: 'ducked' | 'full' | 'cut'}: the owner talked over her).
 */
@iOS({ language: 'swift', implementation: { className: 'HybridTalk' } })
export declare class Talk extends HybridObject {
  public constructor()
  /** Saves the paired hub in the Keychain (undefined forgets it). */
  setHub(hub: HubLink | undefined): void
  getHub(): HubLink | undefined
  /** The address that answered last; tried first next time. */
  setPreferredUrl(url: string): void
  /** The chat voice turns go to, remembered for the Action button. */
  setThread(threadId: string): void
  micPermission(): MicPermission
  requestMic(): Promise<boolean>
  /** Start listening; ends by itself when you go quiet. Hands-free listens again after each reply. */
  listen(threadId: string, handsFree: boolean): void
  /** Send what was said so far now. */
  finishListening(): void
  /** A typed message; `speak` plays her reply out loud. */
  send(threadId: string, text: string, speak: boolean): void
  /** Stop listening, the reply and its voice. */
  stop(): void
  /** The link the app was opened with (src/links.ts), once; a `link` event says a new one came. */
  takePendingLink(): string | undefined
  /** The same link, left where it is. */
  peekPendingLink(): string | undefined
  /** When this copy of the app stops opening (free Apple account), in ms since 1970; 0 if it doesn't. */
  appExpiresAt(): number
  /** Notifications were just turned on: iOS may ask to allow the alerts before that date, if it never has. */
  askForExpiryAlerts(): void
  /** When the Action button (or the Control, Siri, Shortcuts) last started a conversation, in ms since 1970; 0 if never. */
  actionButtonLastUsed(): number
  /**
   * One speaker at a time: the hub's `speaker` event. `here` false stops her voice on this phone
   * (it plays on the device used last, named `name`). `live`: the event stream is up. `speak`:
   * Speak replies is on. Together they decide whether reminders ring or are said in the app.
   * `seq`: the event's; one older than this phone's own claim is ignored.
   */
  setVoiceRoute(here: boolean, live: boolean, speak: boolean, name: string, seq: number): void
  /**
   * A reminder went off and this phone says it: her line in her voice, with the stage. Skipped if
   * it was said here already, or (`replay`, sent again on reconnect) its notification rang here.
   */
  sayReminder(threadId: string, messageId: string, agentId: string, line: string, reminderId: number, dueAt: string, replay: boolean): void
  /** Bring the phone's reminder notifications up to date with the hub (after a `reminders` change). */
  syncReminders(): void
  /**
   * Saves `text` as a file named `fileName` and opens the share sheet for it (Save to Files,
   * AirDrop, Mail…). Resolves true when it was shared or saved, false when dismissed.
   */
  shareFile(fileName: string, text: string): Promise<boolean>
  /** Where the phone's sound goes now, for the stage's headphones sign. */
  audioRoute(): AudioRoute
  /** Called on the JS thread each time the sound moves (headphones in or out, AirPods on or off). */
  addOnAudioRouteListener(listener: (route: AudioRoute) => void): ListenerSubscription
  /** "Talk over her to interrupt", kept natively so the Action button follows it too. */
  talkOverPrefs(): TalkOverPrefs
  setTalkOverPrefs(prefs: TalkOverPrefs): void
  /**
   * A haptic: tap (light impact), select (selection change), success, warning, soft and rigid
   * (impacts). No-op without a Taptic Engine or with System Haptics off. The engine already plays
   * soft when listening starts, rigid when what you said is sent or listening stops, success for
   * the Action button and a QR code read.
   */
  haptic(kind: HapticKind): void
  /**
   * What you're saying, recognised on the phone while it listens (a preview: the hub's `heard`
   * text is the real one). `final` is true once with the last text when listening ends. Nothing
   * comes when speech recognition is refused or unavailable. Also sent as the `liveWords` event.
   */
  addOnLiveWordsListener(listener: (text: string, final: boolean) => void): ListenerSubscription
  /** Puts `text` on the clipboard. */
  copyText(text: string): void
  /**
   * Plays one of her past replies in her voice (`POST /api/threads/:id/speak`) through the
   * engine: phase goes thinking while it renders, then speaking with a `clip` event
   * (`{text: '', messageId, readAloud: true}`), then idle and `ended`. `stop()` stops it.
   */
  readAloud(threadId: string, messageId: string): void
  /** Reduce Motion is on. A `reduceMotion` event `{on}` comes when it changes. */
  reduceMotion(): boolean
  /**
   * Her face for the lists: a PNG made on this phone from her model (FaceMaker.swift), or
   * undefined while there isn't one yet. Bytes rather than a path, so the image carries no name
   * for VoiceOver. A `face` event `{agentId}` comes when one is made or remade.
   */
  faceImage(agentId: string): ArrayBuffer | undefined
  /** The language live words listen for: the reply-language setting's id; `auto` follows what you said last. */
  setLiveWordsLanguage(language: LiveWordsLanguage): void
  /** idle, listening, sending, thinking or speaking. */
  readonly phase: string
  addOnEventListener(listener: (name: string, data: string) => void): ListenerSubscription
}
