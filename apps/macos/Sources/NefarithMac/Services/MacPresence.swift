import AppKit
import IOKit.ps

/// Whether anyone could be talking to the Mac (screen awake and unlocked) and whether it's on
/// battery. Wake phrases use both, so the mic closes when listening is pointless or costly.
@MainActor
final class MacPresence {
    private let model: AppModel
    private var tokens: [NSObjectProtocol] = []
    private var powerSource: CFRunLoopSource?
    private var locked = false
    private var asleep = false

    init(model: AppModel) { self.model = model }

    func start() {
        let ws = NSWorkspace.shared.notificationCenter
        let dist = DistributedNotificationCenter.default()
        func on(_ center: NotificationCenter, _ name: Notification.Name, _ body: @escaping @MainActor (MacPresence) -> Void) {
            tokens.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { if let self { body(self) } }
            })
        }
        on(ws, NSWorkspace.screensDidSleepNotification) { $0.asleep = true; $0.update() }
        on(ws, NSWorkspace.screensDidWakeNotification) { $0.asleep = false; $0.update() }
        on(ws, NSWorkspace.willSleepNotification) { $0.asleep = true; $0.update() }
        on(ws, NSWorkspace.didWakeNotification) { $0.asleep = false; $0.update() }
        on(dist, Notification.Name("com.apple.screenIsLocked")) { $0.locked = true; $0.update() }
        on(dist, Notification.Name("com.apple.screenIsUnlocked")) { $0.locked = false; $0.update() }

        let context = Unmanaged.passUnretained(self).toOpaque()
        if let source = IOPSNotificationCreateRunLoopSource({ context in
            guard let context else { return }
            let me = Unmanaged<MacPresence>.fromOpaque(context).takeUnretainedValue()
            MainActor.assumeIsolated { me.updatePower() }
        }, context)?.takeRetainedValue() {
            CFRunLoopAddSource(CFRunLoopGetMain(), source, .defaultMode)
            powerSource = source
        }
        updatePower()
    }

    private func update() {
        let away = locked || asleep
        if model.screenAway != away { model.screenAway = away }
    }

    private func updatePower() {
        let battery = Self.onBattery()
        if model.onBattery != battery { model.onBattery = battery }
    }

    static func onBattery() -> Bool {
        guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(),
              let type = IOPSGetProvidingPowerSourceType(info)?.takeUnretainedValue() as String? else { return false }
        return type == kIOPMBatteryPowerKey
    }
}
