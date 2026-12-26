import AppKit
import IOKit.ps

/// Whether anyone could be talking to the Mac (screen awake and unlocked) and whether it's on
/// battery. Wake phrases use both, so the mic closes when listening is pointless or costly.
/// The hub also hears when the whole Mac sleeps and wakes (HubPower.swift).
@MainActor
final class MacPresence {
    private let model: AppModel
    private var tokens: [NSObjectProtocol] = []
    private var powerSource: CFRunLoopSource?
    private var locked = false
    private var asleep = false
    /// The whole Mac, not just its screen.
    private var macAsleep = false
    private var sayingAwake: Task<Void, Never>?
    /// One at a time, so a lock and an unlock can't land in the wrong order.
    private var sayingPresence: Task<Void, Never>?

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
        on(ws, NSWorkspace.screensDidWakeNotification) { $0.asleep = false; $0.update(); $0.macWoke() }
        on(ws, NSWorkspace.willSleepNotification) { $0.asleep = true; $0.update(); $0.macWillSleep() }
        on(ws, NSWorkspace.didWakeNotification) { $0.asleep = false; $0.update(); $0.macWoke() }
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

    private func macWillSleep() {
        macAsleep = true
        sayingAwake?.cancel()
        if model.services.hub.isUp { HubPower.sayAsleep(within: 8) }
    }

    /// Screens waking counts too: they only come on when the Mac is really up.
    private func macWoke() {
        guard macAsleep else { return }
        macAsleep = false
        sayAwake()
    }

    /// The hub's event stream connected (it also reconnects while macOS wakes for a moment by itself: not awake).
    func hubConnected() {
        if !macAsleep { sayAwake() }
        sayPresence()
    }

    private func sayAwake() {
        sayingAwake?.cancel()
        sayingAwake = Task { await HubPower.sayAwake() }
    }

    /// The app is quitting. A hub it runs is stopped, and takes the message back itself; one that only
    /// happened to be there stays up, and has to hear that nobody will tell it about a sleep any more.
    func quitting() {
        sayingAwake?.cancel()
        if model.services.hub == .attached { HubPower.sayAsleep(within: 2) }
    }

    private func update() {
        let away = locked || asleep
        guard model.screenAway != away else { return }
        model.screenAway = away
        sayPresence()
    }

    /// Lost, it's said again at the next change or when the event stream connects.
    private func sayPresence() {
        let request = HubPower.presenceRequest(away: model.screenAway)
        let before = sayingPresence
        sayingPresence = Task {
            await before?.value
            _ = try? await URLSession.shared.data(for: request)
        }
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
