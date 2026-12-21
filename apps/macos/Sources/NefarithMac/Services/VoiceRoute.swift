import CoreAudio
import Darwin
import Foundation

/// Her voice in the page plays through WebKit's GPU helper, on whatever output its Web Audio context
/// opened. The 21 Dec miss: after the Mac slept, that context kept "playing" into silence, and its
/// output unit stayed on the speakers when the sound moved to AirPods, while the page saw nothing
/// wrong. So while the page says she's speaking, this checks that Nefarith's own sound runs on the
/// Mac's current output, and if not, tells the page (`audioRoute`) to start her line again on a fresh
/// context. It also writes the page's own `voiceProblem` reports to talk.log, with the output.
@MainActor
final class VoiceRoute {
    enum Verdict: Equatable, Sendable {
        case fine
        /// Nothing of Nefarith's is playing sound while she should be speaking.
        case silent
        /// Nefarith's sound runs, but on other outputs than the Mac's current one.
        case elsewhere([AudioObjectID])
    }

    /// One of Nefarith's processes (the app, or a WebKit helper it's responsible for) as Core Audio sees it.
    struct OwnOutput: Equatable, Sendable {
        var running: Bool
        var devices: [AudioObjectID]
        /// A WebKit helper (her voice in the page plays from there), not the app itself.
        var helper: Bool = true
    }

    /// Pure: from the Mac's default output and Nefarith's own processes' output. `own` nil: Core Audio
    /// couldn't be read (or which helpers are ours couldn't be told), which is never trouble. Silent
    /// only when one of our helpers is seen and none of them runs output; judged on the helpers when
    /// any run (her page voice is theirs), so a stuck helper isn't hidden by the app's own sound.
    nonisolated static func verdict(defaultOutput: AudioObjectID?, own: [OwnOutput]?) -> Verdict {
        guard let own else { return .fine }
        let helpers = own.filter(\.helper)
        let running = helpers.filter(\.running)
        if running.isEmpty { return helpers.isEmpty || own.contains(where: \.running) ? .fine : .silent }
        guard let defaultOutput else { return .fine }
        var devices: [AudioObjectID] = []
        for device in running.flatMap(\.devices) where !devices.contains(device) { devices.append(device) }
        // Core Audio didn't say where: nothing to judge by.
        if devices.isEmpty || devices.contains(defaultOutput) { return .fine }
        return .elsewhere(devices)
    }

    /// The page's `audioRoute` reason for a verdict, or nil when it's fine.
    nonisolated static func routeReason(_ verdict: Verdict) -> String? {
        switch verdict {
        case .fine: nil
        case .silent: "silent"
        case .elsewhere: "elsewhere"
        }
    }

    /// The page's `{type:"audioRoute", reason}`.
    nonisolated static func routeJSON(_ reason: String) -> String {
        (try? JSONSerialization.data(withJSONObject: ["type": "audioRoute", "reason": reason], options: [.sortedKeys]))
            .map { String(decoding: $0, as: UTF8.self) } ?? #"{"type":"audioRoute"}"#
    }

    /// A talk.log line for the page's `voiceProblem` report: why, what came of it, and where sound goes.
    nonisolated static func problemLine(reason: String, outcome: String, output: String, own: String) -> String {
        let what = outcome == "recovered" ? "started again on a fresh output, and it played" : "it still didn't play; she said so on stage"
        return "her voice: \(reason.prefix(200)); \(what) (sound output: \(output); her sound on: \(own))"
    }

    private let model: AppModel
    private var check: Task<Void, Never>?
    /// Sends the page `{type:"audioRoute", reason}`.
    var sendToPage: ((String) -> Void)?

    /// First look once she has been speaking this long (a Bluetooth output can take a moment to start).
    static let firstLook: Duration = .seconds(2)
    /// Then again this often while she speaks.
    static let every: Duration = .seconds(3)

    init(model: AppModel) {
        self.model = model
    }

    func start() {
        observePresence()
    }

    private func observePresence() {
        withObservationTracking {
            _ = model.presence
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.presenceChanged()
                self?.observePresence()
            }
        }
    }

    /// The page started speaking: look while it lasts, and tell the page at most once per stretch.
    private func presenceChanged() {
        let speaking = model.presence == .speaking && !model.nativeTalking
        guard speaking else {
            check?.cancel()
            check = nil
            return
        }
        guard check == nil else { return }
        check = Task { @MainActor [weak self] in
            try? await Task.sleep(for: Self.firstLook)
            while !Task.isCancelled, let self, self.model.presence == .speaking, !self.model.nativeTalking {
                let verdict = Self.verdict(defaultOutput: SystemVolume.defaultOutput(), own: Self.ownOutputs())
                if let reason = Self.routeReason(verdict) {
                    NativeTalk.log("her voice: \(Self.describe(verdict)) while she spoke; starting her sound again")
                    self.sendToPage?(reason)
                    return
                }
                try? await Task.sleep(for: Self.every)
            }
        }
    }

    /// The page's `voiceProblem` report, to talk.log with where sound goes now.
    func pageReported(_ message: [String: Any]) {
        guard let reason = message["reason"] as? String, let outcome = message["outcome"] as? String else { return }
        let output = AudioOutputWatch.current().map { "\($0.name) (\($0.kind.rawValue))" } ?? "unknown"
        NativeTalk.log(Self.problemLine(reason: reason, outcome: outcome, output: output, own: Self.ownDescription()))
    }

    private static func describe(_ verdict: Verdict) -> String {
        switch verdict {
        case .fine: "fine"
        case .silent: "no sound from the page"
        case .elsewhere(let devices):
            "her sound on \(names(devices)), not \(AudioOutputWatch.current()?.name ?? "the current output")"
        }
    }

    private static func ownDescription() -> String {
        guard let all = ownOutputs() else { return "unknown" }
        let own = all.filter(\.running)
        if own.isEmpty { return "nothing running" }
        let devices = own.flatMap(\.devices)
        return devices.isEmpty ? "an output Core Audio didn't name" : names(devices)
    }

    private static func names(_ devices: [AudioObjectID]) -> String {
        devices.map { AudioOutputWatch.deviceName($0).map(AudioOutputWatch.cleanName) ?? "device \($0)" }.joined(separator: ", ")
    }

    /// Nefarith's own processes with Core Audio objects (macOS 14.2+): the app and the WebKit helpers
    /// it's responsible for. Nil when that can't be told: a read failed, or the responsible-process
    /// lookup isn't there (then no helper would look like ours).
    static func ownOutputs() -> [OwnOutput]? {
        guard AudioSources.canFindResponsible else { return nil }
        let me = getpid()
        let system = AudioObjectID(kAudioObjectSystemObject)
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyProcessObjectList, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(system, &address, 0, nil, &size) == noErr, size > 0 else { return nil }
        var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        guard AudioObjectGetPropertyData(system, &address, 0, nil, &size, &ids) == noErr else { return nil }
        var own: [OwnOutput] = []
        for id in ids {
            guard let pid: pid_t = value(id, kAudioProcessPropertyPID) else { return nil }
            guard pid > 0, pid == me || AudioSources.responsible(for: pid) == me else { continue }
            guard let running: UInt32 = value(id, kAudioProcessPropertyIsRunningOutput) else { return nil }
            own.append(OwnOutput(running: running != 0, devices: running != 0 ? devices(id) : [], helper: pid != me))
        }
        return own
    }

    private static func devices(_ process: AudioObjectID) -> [AudioObjectID] {
        var address = AudioObjectPropertyAddress(mSelector: kAudioProcessPropertyDevices, mScope: kAudioObjectPropertyScopeOutput, mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(process, &address, 0, nil, &size) == noErr, size > 0 else { return [] }
        var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        guard AudioObjectGetPropertyData(process, &address, 0, nil, &size, &ids) == noErr else { return [] }
        return ids
    }

    private static func value<T: BitwiseCopyable>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> T? {
        var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size = UInt32(MemoryLayout<T>.size)
        let result = UnsafeMutablePointer<T>.allocate(capacity: 1)
        defer { result.deallocate() }
        guard AudioObjectGetPropertyData(object, &address, 0, nil, &size, result) == noErr else { return nil }
        return result.pointee
    }
}
