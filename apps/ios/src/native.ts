import type { HapticKind } from 'app-talk'
import { talk } from './talk'

/**
 * The newer native calls (tmp/ios-ui-build/plan.md › Native API (B), Requests (A)), checked
 * before use: a build from before them runs this JavaScript too, during development.
 */

type Optional = {
  haptic?: (kind: HapticKind) => void
  setLiveWordsLanguage?: (language: 'auto' | 'en' | 'jp') => void
  copyText?: (text: string) => void
  readAloud?: (threadId: string, messageId: string) => void
  reduceMotion?: () => boolean
  faceImage?: (agentId: string) => ArrayBuffer | undefined
  peekPendingLink?: () => string | undefined
  appExpiresAt?: () => number
  askForExpiryAlerts?: () => void
}

const engine = talk as unknown as Optional

function has(name: keyof Optional): boolean {
  try {
    return typeof engine[name] === 'function'
  } catch {
    return false
  }
}

/** This build has the native context menu and switch (they came with `haptic`). */
export const hasNativeControls = has('haptic')

/**
 * A light haptic. The map (DESIGN-SYSTEM.md › Haptics): tab change and companion switch `select`,
 * More and Less `tap`, save, reminder and Undo `success`, a delete confirm `warning`, pull to
 * refresh `soft`. Not on every tap.
 */
export function haptic(kind: HapticKind) {
  if (!hasNativeControls) return
  try {
    engine.haptic!(kind)
  } catch {
    // No haptics here.
  }
}

export function setLiveWordsLanguage(language: 'auto' | 'en' | 'jp') {
  if (has('setLiveWordsLanguage')) engine.setLiveWordsLanguage!(language)
}

export const canCopy = has('copyText')
export function copyText(text: string) {
  if (canCopy) engine.copyText!(text)
}

export const canReadAloud = has('readAloud')
export function readAloud(threadId: string, messageId: string) {
  if (canReadAloud) engine.readAloud!(threadId, messageId)
}

/** Reduce Motion, when the build can tell; off otherwise. */
export function reduceMotion(): boolean {
  if (!has('reduceMotion')) return false
  try {
    return engine.reduceMotion!()
  } catch {
    return false
  }
}

/** Her face made on this phone (FaceMaker.swift): the PNG's bytes, or undefined until there is one. */
export function faceImage(agentId: string): ArrayBuffer | undefined {
  if (!has('faceImage')) return undefined
  try {
    return engine.faceImage!(agentId)
  } catch {
    return undefined
  }
}

/** The link the app was opened with, still waiting (`talk.takePendingLink` takes it). */
export function peekPendingLink(): string | undefined {
  return has('peekPendingLink') ? engine.peekPendingLink!() : undefined
}

/** When this copy of the app stops opening (a free Apple account), in ms; 0 if it doesn't. */
export function appExpiresAt(): number {
  return has('appExpiresAt') ? engine.appExpiresAt!() : 0
}

/** Notifications were turned on: the alerts before that date may ask for permission now. */
export function askForExpiryAlerts() {
  if (has('askForExpiryAlerts')) engine.askForExpiryAlerts!()
}
