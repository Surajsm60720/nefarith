import AppKit
import CoreAudio
import Foundation

/// Headphones and earphones (owner's plan): when the Mac's sound moves to AirPods, wired headphones or
/// back to the speakers, the page hears `audioOutput` (the stage may show a small sign) and the hub is
/// told, so her next reply may mention it in passing, once. Nothing is said on its own: AirPods come
/// and go all day, and a line each time would wear thin. A flap (connect, drop, connect within a
/// couple of seconds) counts once. Off with "Notice headphones" or "Sound, screen and music".
@MainActor
final class AudioOutputWatch {
    struct Output: Equatable, Sendable {
        enum Kind: String, Sendable { case speakers, headphones, bluetooth, airpods, display, usb, other }
        var name: String
        var kind: Kind
        var headphones: Bool

        var json: String {
            let body: [String: Any] = ["type": "audioOutput", "name": name, "kind": kind.rawValue, "headphones": headphones]
            return (try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])).map { String(decoding: $0, as: UTF8.self) } ?? #"{"type":"audioOutput"}"#
        }
    }

    private let model: AppModel
    private var last: Output?
    private var settle: Task<Void, Never>?
    var sendToPage: ((Output) -> Void)?
    /// Every settled change of output, whatever "Notice headphones" says (talking over her follows it).
    var onChange: ((Output) -> Void)?
    /// Her voice's context in the page can't be trusted past this: `"output"` on every settled change,
    /// `"wake"` when the Mac wakes. Always sent, whatever the settings (`audioRoute`, voiceOutput.ts).
    var onRoute: ((String) -> Void)?
    private var wakeObserver: NSObjectProtocol?

    /// How long a new output must stay before it counts (Bluetooth often connects twice).
    static let settleDelay: Duration = .seconds(2)

    init(model: AppModel) {
        self.model = model
    }

    func start() {
        last = Self.current()
        // The hub keeps only what it's told: it hears the output as it is now at launch, not only on a change.
        announce()
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultOutputDevice, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &address, DispatchQueue.main) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.changed() }
        }
        // A device coming or going (AirPods connecting) is looked at too: the default can follow it
        // without its own notice reaching a process that was busy or asleep.
        var devices = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &devices, DispatchQueue.main) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.changed() }
        }
        // After sleep: look again (a change while asleep may never have been announced), and the
        // page makes her voice's context afresh (the 21 Dec miss: it came back playing silence).
        wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                NativeTalk.log("woke: her voice starts afresh (sound output: \(Self.current().map { "\($0.name) (\($0.kind.rawValue))" } ?? "unknown"))")
                self?.onRoute?("wake")
                self?.changed()
            }
        }
    }

    /// The page just loaded: it and the hub hear the output as it is now. The hub takes a repeat of
    /// the same output as no news, so this never adds a mention on its own.
    func pageReady() {
        announce()
    }

    private func announce() {
        guard let now = Self.current() else { return }
        let prefs = model.prefs
        guard prefs.systemControls, !prefs.systemControlsHubOff else { return }
        if prefs.noticeHeadphones, model.theatreReady { sendToPage?(now) }
        Task.detached { await Self.tellHub(now) }
    }

    private func changed() {
        settle?.cancel()
        settle = Task { @MainActor [weak self] in
            try? await Task.sleep(for: Self.settleDelay)
            guard !Task.isCancelled, let self, let now = Self.current(), now != self.last else { return }
            self.last = now
            NativeTalk.log("sound output: \(now.kind.rawValue)\(now.headphones ? " (headphones)" : "")")
            self.onChange?(now)
            self.onRoute?("output")
            let prefs = self.model.prefs
            guard prefs.systemControls, !prefs.systemControlsHubOff, prefs.noticeHeadphones else { return }
            if self.model.theatreReady { self.sendToPage?(now) }
            await Self.tellHub(now)
        }
    }

    /// The default output now, described.
    static func current() -> Output? {
        guard let device = SystemVolume.defaultOutput() else { return nil }
        let name = deviceName(device) ?? "the speakers"
        return describe(name: name, transport: uint32(device, kAudioDevicePropertyTransportType), dataSource: uint32(device, kAudioDevicePropertyDataSource, scope: kAudioDevicePropertyScopeOutput))
    }

    /// What an output is, from its transport ('bltn', 'blue', 'usb '…), its data source ('hdpn' for
    /// the headphone jack) and its name. The owner's own name comes off it ("Sam’s AirPods Pro" →
    /// "AirPods Pro"): it goes to the chat model.
    nonisolated static func describe(name raw: String, transport: UInt32?, dataSource: UInt32?) -> Output {
        let name = cleanName(raw)
        let lower = name.lowercased()
        let headsetWords = ["headphone", "headset", "earphone", "earbud", "buds", "beats", "airpods", "bose", "wh-", "wf-", "jabra", "pods"]
        let soundsLikeHeadphones = headsetWords.contains { lower.contains($0) }
        switch transport.map(fourCC) {
        case "blue", "blea":
            if lower.contains("airpods") { return Output(name: name, kind: .airpods, headphones: true) }
            return Output(name: name, kind: soundsLikeHeadphones ? .headphones : .bluetooth, headphones: soundsLikeHeadphones)
        case "bltn":
            let jack = dataSource.map(fourCC) == "hdpn" || lower.contains("headphone")
            return Output(name: jack ? "headphones" : name, kind: jack ? .headphones : .speakers, headphones: jack)
        case "usb ":
            return Output(name: name, kind: .usb, headphones: soundsLikeHeadphones)
        case "hdmi", "dprt", "thun":
            return Output(name: name, kind: .display, headphones: false)
        default:
            return Output(name: name, kind: .other, headphones: soundsLikeHeadphones)
        }
    }

    /// "Sam’s AirPods Pro" → "AirPods Pro"; at most 60 characters.
    nonisolated static func cleanName(_ raw: String) -> String {
        var name = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let range = name.range(of: #"^[^\s]+(?:\s[^\s]+)?[’']s\s+"#, options: .regularExpression) { name.removeSubrange(range) }
        name = String(name.prefix(60)).trimmingCharacters(in: .whitespaces)
        return name.isEmpty ? "an output" : name
    }

    nonisolated static func fourCC(_ value: UInt32) -> String {
        String(bytes: [24, 16, 8, 0].map { UInt8((value >> $0) & 0xFF) }, encoding: .macOSRoman) ?? ""
    }

    nonisolated static func deviceName(_ device: AudioObjectID) -> String? {
        var address = AudioObjectPropertyAddress(mSelector: kAudioObjectPropertyName, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var name: Unmanaged<CFString>?
        var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        guard AudioObjectGetPropertyData(device, &address, 0, nil, &size, &name) == noErr, let value = name?.takeRetainedValue() else { return nil }
        return value as String
    }

    nonisolated private static func uint32(_ device: AudioObjectID, _ selector: AudioObjectPropertySelector, scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> UInt32? {
        var address = AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
        var value: UInt32 = 0
        var size = UInt32(MemoryLayout<UInt32>.size)
        guard AudioObjectHasProperty(device, &address), AudioObjectGetPropertyData(device, &address, 0, nil, &size, &value) == noErr else { return nil }
        return value
    }

    /// `POST /api/mac/audio-output` (apps/hub/system-controls.ts). Best effort. Sent on a change, and
    /// at launch and page-ready with the output as it is, so the hub always has a current value.
    nonisolated private static func tellHub(_ output: Output) async {
        var request = URLRequest.hub("api/mac/audio-output", timeout: 4)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["name": output.name, "kind": output.kind.rawValue, "headphones": output.headphones])
        _ = try? await URLSession.shared.data(for: request)
    }
}
