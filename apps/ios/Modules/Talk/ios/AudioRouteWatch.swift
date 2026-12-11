import AVFoundation

/// Where the phone's sound goes, for the stage's small headphones sign: AirPods, other headphones
/// (wired, Bluetooth, USB), or neither. Read from the shared session's current route, so it is
/// right whether or not a conversation has the session active.
@MainActor
enum AudioRouteWatch {
    /// Outputs that sit on or in your ears. Car audio, AirPlay and HDMI don't count.
    nonisolated static let headphonePorts: Set<AVAudioSession.Port> = [.headphones, .bluetoothA2DP, .bluetoothHFP, .bluetoothLE, .usbAudio]

    private static var listeners: [UUID: (AudioRoute) -> Void] = [:]
    private static var observer: NSObjectProtocol?
    private static var last: AudioRoute?

    nonisolated static func current() -> AudioRoute {
        let outputs = AVAudioSession.sharedInstance().currentRoute.outputs.map { (port: $0.portType, name: $0.portName) }
        return describe(outputs)
    }

    /// The first output that is headphones decides; AirPods by name, since iOS reports them as plain Bluetooth.
    nonisolated static func describe(_ outputs: [(port: AVAudioSession.Port, name: String)]) -> AudioRoute {
        guard let output = outputs.first(where: { headphonePorts.contains($0.port) }) else { return AudioRoute(kind: AudioRouteKind.none, name: "") }
        let name = String(output.name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
        let airpods = output.name.range(of: "airpods", options: .caseInsensitive) != nil
        return AudioRoute(kind: airpods ? .airpods : .headphones, name: name)
    }

    static func add(_ listener: @escaping (AudioRoute) -> Void) -> UUID {
        if observer == nil {
            last = current()
            observer = NotificationCenter.default.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { changed() }
            }
        }
        let id = UUID()
        listeners[id] = listener
        return id
    }

    static func remove(_ id: UUID) {
        listeners[id] = nil
        if listeners.isEmpty, let observer {
            NotificationCenter.default.removeObserver(observer)
            self.observer = nil
        }
    }

    /// A route change also fires for category changes on every conversation: only a new output counts.
    private static func changed() {
        let now = current()
        guard now != last else { return }
        last = now
        for listener in listeners.values { listener(now) }
    }
}
