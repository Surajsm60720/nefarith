import Foundation
import UIKit
internal import NitroModules
internal import NitroUIRenderer

/// The JavaScript face of the system switch (`SwitchView` in src/SwitchView.nitro.ts). UISwitch
/// keeps its own size (63 x 28 on iOS 26, 51 x 31 before), so it sits at the trailing edge of a
/// holder the layout sizes (63 x 31 by default), centred vertically: it lines up at a row's end.
final class HybridSwitchView: HybridSwitchViewSpec {
    typealias AllowedChildrenType = Never

    let view = SwitchHolderView(frame: .zero)
    let layoutNode = LayoutNode()
    var parentReference: (any HybridViewSpec)?
    var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

    private var changeListeners: [UUID: (Bool) -> Void] = [:]

    override init() throws {
        try super.init()
        view.onChange = { [weak self] value in
            guard let self else { return }
            for listener in self.changeListeners.values { listener(value) }
        }
    }

    var value: Bool {
        get { view.control.isOn }
        set { if view.control.isOn != newValue { view.control.setOn(newValue, animated: view.window != nil) } }
    }

    var tint: String {
        get { view.tintHex }
        set { view.tintHex = newValue }
    }

    var enabled: Bool {
        get { view.control.isEnabled }
        set { view.control.isEnabled = newValue }
    }

    func addOnChangeListener(listener: any Callback<(Bool), Void>) throws -> ListenerSubscription {
        let id = UUID()
        changeListeners[id] = { value in listener.callAndForget((value)) }
        return ListenerSubscription(remove: .native { [weak self] in
            DispatchQueue.main.async { self?.changeListeners[id] = nil }
        })
    }
}

final class SwitchHolderView: UIView {
    let control = UISwitch()
    var onChange: ((Bool) -> Void)?
    var tintHex = "" {
        didSet {
            guard tintHex != oldValue else { return }
            control.onTintColor = tintHex.isEmpty ? nil : VoiceWaveLayerView.color(tintHex)
        }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        addSubview(control)
        control.addTarget(self, action: #selector(changed), for: .valueChanged)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func layoutSubviews() {
        super.layoutSubviews()
        let size = control.intrinsicContentSize
        control.frame = CGRect(x: bounds.width - size.width, y: (bounds.height - size.height) / 2, width: size.width, height: size.height)
    }

    @objc private func changed() {
        onChange?(control.isOn)
    }
}
