import { iOS, type HybridObject } from 'nitro-core'
import type { CameraPermission } from './QRScannerPermission'

export * from '#nitro/QRScannerAccess'

/** Whether the camera can scan, and asking for it at the moment the owner wants to scan. */
@iOS({ language: 'swift', implementation: { className: 'HybridQRScannerAccess' } })
export declare class QRScannerAccess extends HybridObject {
  public constructor()
  cameraPermission(): CameraPermission
  /** Shows the system prompt the first time; resolves whether the camera may be used. */
  requestCamera(): Promise<boolean>
}
