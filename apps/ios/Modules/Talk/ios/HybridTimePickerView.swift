import Foundation
import UIKit
internal import NitroModules
internal import NitroUIRenderer

/// The JavaScript face of the system time picker (`TimePickerView` in src/TimePickerView.nitro.ts),
/// trailing in a holder the layout sizes, like the switch.
final class HybridTimePickerView: HybridTimePickerViewSpec {
    typealias AllowedChildrenType = Never

    let view = TimePickerHolderView(frame: .zero)
    let layoutNode = LayoutNode()
    var parentReference: (any HybridViewSpec)?
    var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

    private var changeListeners: [UUID: (String) -> Void] = [:]

    override init() throws {
        try super.init()
        view.onChange = { [weak self] value in
            guard let self else { return }
            for listener in self.changeListeners.values { listener(value) }
        }
    }

    var value: String {
        get { view.value }
        set { view.value = newValue }
    }

    var enabled: Bool {
        get { view.control.isEnabled }
        set { view.control.isEnabled = newValue }
    }

    func addOnChangeListener(listener: any Callback<(String), Void>) throws -> ListenerSubscription {
        let id = UUID()
        changeListeners[id] = { value in listener.callAndForget((value)) }
        return ListenerSubscription(remove: .native { [weak self] in
            DispatchQueue.main.async { self?.changeListeners[id] = nil }
        })
    }
}

final class TimePickerHolderView: UIView {
    let control = UIDatePicker()
    var onChange: ((String) -> Void)?

    /// A clock time belongs to no day or place: GMT has no hour that daylight saving skips.
    private let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        return calendar
    }()

    var value: String {
        get {
            let time = calendar.dateComponents([.hour, .minute], from: control.date)
            return String(format: "%02d:%02d", time.hour ?? 0, time.minute ?? 0)
        }
        set {
            let parts = newValue.split(separator: ":").compactMap { Int($0) }
            guard newValue != value, parts.count == 2,
                  let date = calendar.date(from: DateComponents(year: 2026, month: 1, day: 1, hour: parts[0], minute: parts[1])) else { return }
            control.setDate(date, animated: false)
            setNeedsLayout()
        }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        control.datePickerMode = .time
        control.preferredDatePickerStyle = .compact
        // The app writes every time as 07:30, whatever the phone's own clock does.
        control.locale = Locale(identifier: "en_GB")
        // Nitro UI's text keeps one size, and so do the rows: a bigger picker would run out of its own.
        control.maximumContentSizeCategory = .large
        control.calendar = calendar
        control.timeZone = calendar.timeZone
        control.date = calendar.date(from: DateComponents(year: 2026, month: 1, day: 1))!
        // The app's own colours for a chosen thing (src/components/ui.tsx `accent`), not system blue.
        control.tintColor = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.435, green: 0.78, blue: 0.757, alpha: 1) : UIColor(red: 0.039, green: 0.361, blue: 0.361, alpha: 1) }
        addSubview(control)
        control.addTarget(self, action: #selector(changed), for: .valueChanged)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func layoutSubviews() {
        super.layoutSubviews()
        let size = control.sizeThatFits(bounds.size)
        control.frame = CGRect(x: bounds.width - size.width, y: (bounds.height - size.height) / 2, width: size.width, height: size.height)
    }

    @objc private func changed() {
        onChange?(value)
    }
}
