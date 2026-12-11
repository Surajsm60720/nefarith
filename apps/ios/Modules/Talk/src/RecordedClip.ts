/** One recording made by `talk.recordClip`: a 16 kHz mono WAV in the app's temporary folder. */
export interface RecordedClip {
  /** Hand it back to `talk.postClip`; it's deleted once posted (or with `talk.discardClip`). */
  path: string
  seconds: number
  /** Speech was heard in it (the phone's guess; the hub decides). */
  heard: boolean
}
