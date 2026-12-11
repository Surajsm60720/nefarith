/** "Talk over her to interrupt": on wired headphones, and on the phone's speaker and with Bluetooth when those are on too. */
export interface TalkOverPrefs {
  on: boolean
  /** The phone's own speaker: off at first (the echo canceller makes her sound thinner). */
  speaker: boolean
  bluetooth: boolean
}
