import Foundation
import UIKit
internal import NitroModules
internal import NitroUIRenderer

/// The JavaScript face of the context menu (`ContextMenuView` in src/ContextMenuView.nitro.ts):
/// a plain view that lays out its children like any other, with a `UIContextMenuInteraction` on
/// it. Hold it and the system lifts it and shows `items`; nothing runs until then.
final class HybridContextMenuView: HybridContextMenuViewSpec {
    typealias AllowedChildrenType = any NitroUIRenderer.View

    let view = ContextMenuHostView(frame: .zero)
    let layoutNode = LayoutNode()
    var parentReference: (any HybridViewSpec)?
    var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

    private var selectListeners: [UUID: (String) -> Void] = [:]

    override init() throws {
        try super.init()
        view.onSelect = { [weak self] id in
            guard let self else { return }
            for listener in self.selectListeners.values { listener(id) }
        }
    }

    var items: [ContextMenuItem] {
        get { view.items }
        set { view.items = newValue }
    }

    var previewCornerRadius: Double {
        get { view.previewCornerRadius }
        set { view.previewCornerRadius = newValue }
    }

    var enabled: Bool {
        get { view.menuEnabled }
        set { view.menuEnabled = newValue }
    }

    func addOnSelectListener(listener: any Callback<(String), Void>) throws -> ListenerSubscription {
        let id = UUID()
        selectListeners[id] = { value in listener.callAndForget((value)) }
        return ListenerSubscription(remove: .native { [weak self] in
            DispatchQueue.main.async { self?.selectListeners[id] = nil }
        })
    }
}

final class ContextMenuHostView: UIView, UIContextMenuInteractionDelegate {
    var items: [ContextMenuItem] = []
    var previewCornerRadius: Double = 12
    var menuEnabled = true
    var onSelect: ((String) -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        addInteraction(UIContextMenuInteraction(delegate: self))
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
        guard menuEnabled, !items.isEmpty else { return nil }
        let items = items
        return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
            UIMenu(children: items.map { item in
                var attributes: UIMenuElement.Attributes = []
                if item.destructive == true { attributes.insert(.destructive) }
                let image = item.systemImage.flatMap { UIImage(systemName: $0) }
                return UIAction(title: item.title, image: image, attributes: attributes) { _ in
                    self?.onSelect?(item.id)
                }
            })
        }
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, previewForHighlightingMenuWithConfiguration configuration: UIContextMenuConfiguration) -> UITargetedPreview? {
        preview()
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, previewForDismissingMenuWithConfiguration configuration: UIContextMenuConfiguration) -> UITargetedPreview? {
        preview()
    }

    /// The lifted view, with its corners rounded so it doesn't show a square behind a bubble.
    private func preview() -> UITargetedPreview? {
        guard window != nil else { return nil }
        let parameters = UIPreviewParameters()
        parameters.backgroundColor = .clear
        parameters.visiblePath = UIBezierPath(roundedRect: bounds, cornerRadius: CGFloat(previewCornerRadius))
        return UITargetedPreview(view: self, parameters: parameters)
    }
}
