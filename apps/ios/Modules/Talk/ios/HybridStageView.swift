import CoreGraphics
import Foundation
internal import NitroModules
internal import NitroUIRenderer

/// The JavaScript face of the stage (`StageView` in src/StageView.nitro.ts). Props arrive on the
/// main thread from the renderer; the UIKit work is in `StageWebHost`.
final class HybridStageView: HybridStageViewSpec {
    typealias AllowedChildrenType = Never

    let view = StageWebHost(frame: .zero)
    let layoutNode = LayoutNode()
    var parentReference: (any HybridViewSpec)?
    var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

    private var listeners: [UUID: (String, String) -> Void] = [:]
    private static var pruned = false

    override init() throws {
        try super.init()
        view.onStatus = { [weak self] status, detail in
            guard let self else { return }
            for listener in self.listeners.values { listener(status, detail) }
        }
        if !Self.pruned {
            Self.pruned = true
            DispatchQueue.global(qos: .utility).async { StageCache.prune() }
        }
    }

    var agentId: String {
        get { view.state.agentId }
        set { view.state.agentId = newValue }
    }

    var emotion: String {
        get { view.state.emotion }
        set { view.state.emotion = newValue }
    }

    var activity: String {
        get { view.state.activity }
        set { view.state.activity = newValue }
    }

    var mood: String? {
        get { view.state.mood }
        set { view.state.mood = newValue }
    }

    var fps: Double {
        get { view.fps }
        set { view.fps = max(1, min(60, newValue)) }
    }

    func addOnStatusListener(listener: any Callback<(String, String), Void>) throws -> ListenerSubscription {
        let id = UUID()
        listeners[id] = { status, detail in listener.callAndForget((status, detail)) }
        return ListenerSubscription(remove: .native { [weak self] in
            DispatchQueue.main.async { self?.listeners[id] = nil }
        })
    }
}
