import Foundation
import IOKit
import Observation

/// Why the Mac hid her model by itself.
enum BusyReason: String, Sendable, Equatable {
    /// Sustained CPU or GPU load.
    case busy
    /// macOS reports the Mac as hot (thermal state serious or critical).
    case hot
    /// Low Power Mode is on.
    case lowPower
}

/// One look at how loaded the Mac is. `cpu` and `gpu` are 0...1 across the whole machine; nil
/// when they couldn't be read (counted as calm).
struct LoadSample: Sendable, Equatable {
    var cpu: Double?
    var gpu: Double?
    var thermal: ProcessInfo.ThermalState = .nominal
    var lowPower = false
}

/// Decides when the Mac counts as busy, with hysteresis so the stage never flaps:
/// - Low Power Mode, or a thermal state of serious or worse: busy at once, for as long as it lasts.
/// - CPU at or above 75 % or GPU at or above 80 %, for 25 s in a row: busy.
/// - Busy (or hot) ends after 60 s in a row with CPU under 55 %, GPU under 60 % and cool. Leaving Low
///   Power Mode ends it at once, unless the load alone would hide it.
/// The calm bar is lower than the busy one, so the load the model itself adds when it comes back
/// doesn't hide it again. A gap in samples (sleep) starts both clocks over.
struct BusyGovernor: Sendable {
    static let heavyCPU = 0.75
    static let heavyGPU = 0.80
    static let calmCPU = 0.55
    static let calmGPU = 0.60
    static let onAfter: TimeInterval = 25
    static let offAfter: TimeInterval = 60
    /// Longer than this between samples and the clocks start over.
    static let maxGap: TimeInterval = 20

    private(set) var reason: BusyReason?
    private var heavySince: Date?
    private var calmSince: Date?
    private var lastAt: Date?

    var busy: Bool { reason != nil }

    @discardableResult
    mutating func update(_ sample: LoadSample, at now: Date) -> BusyReason? {
        if let lastAt, now.timeIntervalSince(lastAt) > Self.maxGap {
            heavySince = nil
            calmSince = nil
        }
        lastAt = now

        let pressure: BusyReason? = sample.lowPower ? .lowPower : sample.thermal.rawValue >= ProcessInfo.ThermalState.serious.rawValue ? .hot : nil
        let heavy = (sample.cpu ?? 0) >= Self.heavyCPU || (sample.gpu ?? 0) >= Self.heavyGPU
        let calm = (sample.cpu ?? 0) < Self.calmCPU && (sample.gpu ?? 0) < Self.calmGPU

        if let pressure {
            reason = pressure
            calmSince = nil
            heavySince = heavy ? (heavySince ?? now) : nil
            return reason
        }
        // Low Power Mode is the owner's own switch: when it goes off, so does the hiding.
        if reason == .lowPower {
            reason = nil
            calmSince = nil
        }
        if reason == nil {
            calmSince = nil
            guard heavy else { heavySince = nil; return nil }
            let since = heavySince ?? now
            heavySince = since
            if now.timeIntervalSince(since) >= Self.onAfter { reason = .busy }
            return reason
        }
        // Busy, or just cooled down: it comes back once the Mac has been calm a while.
        if reason != .busy { reason = .busy }
        guard calm else { calmSince = nil; return reason }
        let since = calmSince ?? now
        calmSince = since
        if now.timeIntervalSince(since) >= Self.offAfter {
            reason = nil
            heavySince = nil
            calmSince = nil
        }
        return reason
    }
}

/// What the stage does with her model: shown, off by the owner, or hidden while the Mac is busy.
struct StageModelDecision: Equatable, Sendable {
    var show: Bool
    /// "owner" or "load" when hidden.
    var reason: String?
    var why: BusyReason?

    /// The bridge message `{type:"stageModel", show, reason?, why?}` (apps/web/src/stageModel.ts).
    var json: String {
        var parts = [#""type":"stageModel""#, #""show":\#(show)"#]
        if let reason { parts.append(#""reason":"\#(reason)""#) }
        if let why { parts.append(#""why":"\#(why.rawValue)""#) }
        return "{" + parts.joined(separator: ",") + "}"
    }
}

enum StageModelRules {
    /// The owner's "off" always wins. With "on" and auto-hide, a busy Mac hides it unless the owner
    /// chose Show anyway for this busy spell.
    static func decide(showModel: Bool, autoHide: Bool, busy: BusyReason?, showAnyway: Bool) -> StageModelDecision {
        if !showModel { return StageModelDecision(show: false, reason: "owner") }
        if autoHide, let busy, !showAnyway { return StageModelDecision(show: false, reason: "load", why: busy) }
        return StageModelDecision(show: true)
    }
}

/// Reads machine-wide CPU (Mach host ticks) and GPU (IOAccelerator "Device Utilization %") load.
/// No privileges needed.
struct MachineLoadReader {
    struct Ticks: Equatable { var busy: UInt64; var total: UInt64 }

    private var last: Ticks?

    /// Share of all cores busy since the last call; nil the first time.
    mutating func cpu() -> Double? {
        guard let now = Self.ticks() else { return nil }
        defer { last = now }
        guard let last else { return nil }
        return Self.share(from: last, to: now)
    }

    static func share(from a: Ticks, to b: Ticks) -> Double? {
        guard b.total > a.total, b.busy >= a.busy else { return nil }
        return min(1, Double(b.busy - a.busy) / Double(b.total - a.total))
    }

    private static let host = mach_host_self()

    static func ticks() -> Ticks? {
        var info = host_cpu_load_info()
        var count = mach_msg_type_number_t(MemoryLayout<host_cpu_load_info_data_t>.stride / MemoryLayout<integer_t>.stride)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { host_statistics(host, HOST_CPU_LOAD_INFO, $0, &count) }
        }
        guard result == KERN_SUCCESS else { return nil }
        let user = UInt64(info.cpu_ticks.0), system = UInt64(info.cpu_ticks.1), idle = UInt64(info.cpu_ticks.2), nice = UInt64(info.cpu_ticks.3)
        return Ticks(busy: user + system + nice, total: user + system + idle + nice)
    }

    /// The busiest GPU's utilisation, 0...1, or nil when no accelerator reports it.
    static func gpu() -> Double? {
        var iterator: io_iterator_t = 0
        guard IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("IOAccelerator"), &iterator) == KERN_SUCCESS else { return nil }
        defer { IOObjectRelease(iterator) }
        var best: Double?
        while true {
            let service = IOIteratorNext(iterator)
            guard service != 0 else { break }
            defer { IOObjectRelease(service) }
            guard let stats = IORegistryEntryCreateCFProperty(service, "PerformanceStatistics" as CFString, kCFAllocatorDefault, 0)?
                .takeRetainedValue() as? [String: Any],
                let value = stats["Device Utilization %"] as? NSNumber
            else { continue }
            best = max(best ?? 0, min(1, max(0, value.doubleValue / 100)))
        }
        return best
    }
}

/// Settings › Appearance › Show her model, and hiding it by itself while the Mac is busy. Samples
/// load every 5 s, only while auto-hide can act (model on, auto-hide on) and the stage is on screen,
/// and at once when Low Power Mode or the thermal state changes. The theatre sends `decision` to
/// the page whenever it changes.
@MainActor
@Observable
final class StageModelControl {
    static let interval: Duration = .seconds(5)

    /// Why the Mac counts as busy now; nil when it doesn't (or auto-hide is off).
    private(set) var busy: BusyReason?
    /// "Show anyway" for this busy spell; cleared when the Mac calms down.
    var showAnyway = false
    /// The stage window is on screen and loaded (the theatre keeps this up to date). Sampling
    /// pauses while it isn't: nobody sees the model then, and WebKit stops drawing it anyway.
    var stageOnScreen = false {
        didSet { if stageOnScreen != oldValue { sync() } }
    }

    @ObservationIgnored private let prefs: Preferences
    @ObservationIgnored private var governor = BusyGovernor()
    @ObservationIgnored private var reader = MachineLoadReader()
    @ObservationIgnored private var loop: Task<Void, Never>?
    @ObservationIgnored private var sampling = false
    @ObservationIgnored private var observers: [NSObjectProtocol] = []

    init(prefs: Preferences) {
        self.prefs = prefs
        followPrefs()
        // Low Power Mode and heat hide the model at once, not on the next tick.
        let center = NotificationCenter.default
        for name in [Notification.Name.NSProcessInfoPowerStateDidChange, ProcessInfo.thermalStateDidChangeNotification] {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    guard let self, self.loop != nil else { return }
                    await self.sample()
                }
            })
        }
    }

    var decision: StageModelDecision {
        StageModelRules.decide(showModel: prefs.showModel, autoHide: prefs.autoHideModel, busy: busy, showAnyway: showAnyway)
    }

    /// Load is being sampled now.
    var isSampling: Bool { loop != nil }

    /// The model is hidden because the Mac is busy (not the owner's choice).
    var autoHidden: Bool { decision.reason == "load" }

    private func followPrefs() {
        withObservationTracking {
            _ = prefs.showModel
            _ = prefs.autoHideModel
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.sync()
                self?.followPrefs()
            }
        }
        sync()
    }

    private func sync() {
        guard prefs.showModel && prefs.autoHideModel else {
            stop()
            governor = BusyGovernor()
            busy = nil
            showAnyway = false
            return
        }
        // Paused while the stage is out of sight; what was decided stays until it's back.
        guard stageOnScreen else { return stop() }
        guard loop == nil else { return }
        reader = MachineLoadReader()
        loop = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                await self?.sample()
                try? await Task.sleep(for: Self.interval)
            }
        }
    }

    private func stop() {
        loop?.cancel()
        loop = nil
    }

    private func sample() async {
        guard !sampling else { return }
        sampling = true
        defer { sampling = false }
        let cpu = reader.cpu()
        // The IOKit registry walk stays off the main thread.
        let gpu = await Task.detached(priority: .utility) { MachineLoadReader.gpu() }.value
        guard loop != nil else { return }
        let info = ProcessInfo.processInfo
        let sample = LoadSample(cpu: cpu, gpu: gpu, thermal: info.thermalState, lowPower: info.isLowPowerModeEnabled)
        let next = governor.update(sample, at: Date())
        if next != busy { busy = next }
        if next == nil, showAnyway { showAnyway = false }
    }
}
