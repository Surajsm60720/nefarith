import CoreGraphics
import Foundation
internal import NitroModules
internal import NitroUIRenderer

/// The JavaScript face of the QR scanner (`QRScannerView` in src/QRScannerView.nitro.ts). Props
/// arrive on the main thread from the renderer; the camera work is in `QRScannerCameraView`.
final class HybridQRScannerView: HybridQRScannerViewSpec {
    typealias AllowedChildrenType = Never

    let view = QRScannerCameraView(frame: .zero)
    let layoutNode = LayoutNode()
    var parentReference: (any HybridViewSpec)?
    var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

    private var scanListeners: [UUID: (String) -> Void] = [:]
    private var statusListeners: [UUID: (String, String) -> Void] = [:]

    override init() throws {
        try super.init()
        view.onScan = { [weak self] value in
            guard let self else { return }
            for listener in self.scanListeners.values { listener(value) }
        }
        view.onStatus = { [weak self] status, detail in
            guard let self else { return }
            for listener in self.statusListeners.values { listener(status, detail) }
        }
    }

    var active: Bool {
        get { view.active }
        set { view.active = newValue }
    }

    func addOnScanListener(listener: any Callback<(String), Void>) throws -> ListenerSubscription {
        let id = UUID()
        scanListeners[id] = { value in listener.callAndForget((value)) }
        return ListenerSubscription(remove: .native { [weak self] in
            DispatchQueue.main.async { self?.scanListeners[id] = nil }
        })
    }

    func addOnStatusListener(listener: any Callback<(String, String), Void>) throws -> ListenerSubscription {
        let id = UUID()
        statusListeners[id] = { status, detail in listener.callAndForget((status, detail)) }
        return ListenerSubscription(remove: .native { [weak self] in
            DispatchQueue.main.async { self?.statusListeners[id] = nil }
        })
    }
}
