import { useEffect, useRef } from 'react'
import { registerView, viewPropsSetters, type SharedViewProps } from 'nitro-ui-renderer'
import { QRScannerView } from './QRScannerView.nitro'
import type { ListenerSubscription } from './ListenerSubscription'

export type QRScannerStatus = 'starting' | 'running' | 'denied' | 'unavailable' | 'error'

/** Props for {@link QRScanner}. */
export interface QRScannerProps extends Omit<SharedViewProps, 'children'> {
  /** Defaults to true. */
  active?: boolean
  onScan: (value: string) => void
  onStatus?: (status: QRScannerStatus, detail: string) => void
}

type NativeProps = Omit<QRScannerProps, 'onScan' | 'onStatus'> & {
  scanListener?: (value: string) => void
  statusListener?: (status: string, detail: string) => void
}

declare module 'nitro-ui-renderer' {
  interface ViewDefinitionMap {
    NefQRScannerView: { view: QRScannerView; props: NativeProps }
  }
}

const scans = new WeakMap<QRScannerView, ListenerSubscription>()
const statuses = new WeakMap<QRScannerView, ListenerSubscription>()

const ScannerHost = registerView('NefQRScannerView', () => new QRScannerView(), {
  ...viewPropsSetters,
  active: (view, value) => {
    view.active = value ?? true
  },
  scanListener: (view, listener) => {
    scans.get(view)?.remove()
    scans.delete(view)
    if (listener) scans.set(view, view.addOnScanListener(listener))
  },
  statusListener: (view, listener) => {
    statuses.get(view)?.remove()
    statuses.delete(view)
    if (listener) statuses.set(view, view.addOnStatusListener(listener))
  },
})

/** A live camera preview that reports each QR code it reads (see {@link QRScannerView}). Give it a layout. */
export function QRScanner({ onScan, onStatus, active = true, ...props }: QRScannerProps) {
  const latestScan = useRef(onScan)
  const latestStatus = useRef(onStatus)
  latestScan.current = onScan
  latestStatus.current = onStatus
  // Stable listeners for the view's lifetime; the latest callbacks are read when they fire.
  const scanListener = useRef((value: string) => latestScan.current?.(value)).current
  const statusListener = useRef((status: string, detail: string) => latestStatus.current?.(status as QRScannerStatus, detail)).current
  useEffect(
    () => () => {
      latestScan.current = () => {}
      latestStatus.current = undefined
    },
    [],
  )
  return <ScannerHost {...props} active={active} scanListener={scanListener} statusListener={statusListener} />
}
