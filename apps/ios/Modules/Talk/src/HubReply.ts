/** The hub's answer to a request the native side made: its status (0 when unreachable) and body text. */
export interface HubReply {
  status: number
  body: string
}
