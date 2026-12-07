import { iOS } from 'nitro-core'
import type { View } from 'nitro-ui-renderer/hybrids'
import type { ListenerSubscription } from './ListenerSubscription'

export * from '#nitro/QRScannerView'

/**
 * A live camera view that reads QR codes (AVFoundation metadata capture, QR only). The camera
 * runs while `active` is true and the view is on screen. Ask for the camera first
 * (`QRScannerAccess`); without it the view stays dark and reports `denied`.
 */
@iOS({ language: 'swift', implementation: { className: 'HybridQRScannerView' } })
export declare class QRScannerView extends View {
  public constructor()
  active: boolean
  /** Each QR code's text, once per code while it stays in view. */
  addOnScanListener(listener: (value: string) => void): ListenerSubscription
  /** starting, running, denied, unavailable or error, with a detail for logs. */
  addOnStatusListener(listener: (status: string, detail: string) => void): ListenerSubscription
}
