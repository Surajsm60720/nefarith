/** Where the phone's sound goes now: AirPods, other headphones (wired, Bluetooth, USB), or neither. */
export type AudioRouteKind = 'airpods' | 'headphones' | 'none'

export interface AudioRoute {
  kind: AudioRouteKind
  /** The output's name as iOS gives it ("Suraj's AirPods Pro", "Headphones"); empty for none. */
  name: string
}
