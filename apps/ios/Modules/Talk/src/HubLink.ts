/** The hub this phone is paired with. The token never leaves the Keychain except to call the hub. */
export interface HubLink {
  /** The hub's stable id. */
  id: string
  /** The machine's name, shown in the app ("Suraj's MacBook Air"). */
  name: string
  /** Addresses to try, best first (Tailscale, then the home network). */
  urls: string[]
  /** This phone's device token for that hub. */
  token: string
  /** This phone's id on the hub. */
  deviceId: string
}
