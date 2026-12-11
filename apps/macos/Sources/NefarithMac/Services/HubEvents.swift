import Foundation
import TalkCore

/// A reminder that has just gone off, as the hub's `/api/events` sends it (`ReminderEvent` in
/// apps/hub/reminders.ts).
struct FiredReminder: Equatable, Sendable {
    var id: Int
    var text: String
    var line: String
    var agentId: String
    var threadId: String
    var messageId: String
    /// ISO, as the hub wrote it; with the id it names this going-off (a snoozed one goes off again).
    var firedAt: String
    var late: Bool
    /// Sent again on connect because no page has marked it seen.
    var replay: Bool
    /// This Mac says it out loud (the hub's `speakHere`). False: the iPhone the owner used last
    /// says it, so the Mac only shows it. An older hub doesn't say: true.
    var speakHere: Bool
    /// Fired while this Mac is locked: no words, just `line` ("You have a reminder.").
    var locked: Bool

    var key: String { "\(id)@\(firedAt)" }
    var companion: Companion { Companion(rawValue: agentId) ?? .nef }
    var firedDate: Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: firedAt) ?? ISO8601DateFormatter().date(from: firedAt)
    }

    init(id: Int, text: String, line: String, agentId: String, threadId: String, messageId: String, firedAt: String, late: Bool = false, replay: Bool = false, speakHere: Bool = true, locked: Bool = false) {
        self.id = id
        self.text = text
        self.line = line
        self.agentId = agentId
        self.threadId = threadId
        self.messageId = messageId
        self.firedAt = firedAt
        self.late = late
        self.replay = replay
        self.speakHere = speakHere
        self.locked = locked
    }

    init?(json: [String: Any]) {
        guard let id = json["id"] as? Int,
              let line = json["line"] as? String, !line.isEmpty,
              let thread = json["threadId"] as? String, !thread.isEmpty,
              let message = json["messageId"] as? String, !message.isEmpty,
              let firedAt = json["firedAt"] as? String else { return nil }
        self.init(
            id: id, text: json["text"] as? String ?? "", line: line, agentId: json["agentId"] as? String ?? "nef",
            threadId: thread, messageId: message, firedAt: firedAt,
            late: json["late"] as? Bool ?? false, replay: json["replay"] as? Bool ?? false,
            speakHere: json["speakHere"] as? Bool ?? true,
            locked: json["locked"] as? Bool ?? false)
    }
}

/// The hub's push channel (`GET /api/events`), the same one the page reads: reminders as they go
/// off, how many memories wait for the owner's OK, connector changes, and linked phones. Each time it connects
/// (the hub started, restarted, or came back) the stored connector tokens are sent again, since
/// the hub keeps them in memory only. One long-lived connection while the hub is
/// up (the hub pings it every 25 s), reconnecting with a growing wait; nothing polls.
@MainActor
final class HubEvents {
    private let model: AppModel
    var onReminder: (FiredReminder) -> Void = { _ in }
    /// Which device plays her voice: this Mac (true), or another by name.
    /// `(here, name, seq)`: seq goes up with every claim, so an event older than this Mac's own claim is stale.
    var onSpeaker: (Bool, String, Int) -> Void = { _, _, _ in }
    private var task: Task<Void, Never>?
    private var generation = 0
    /// One picture when the owner asks her to look (apps/hub/capture.ts), and camera mode's session.
    private lazy var capture = MacCapture(model: model)

    /// The app is quitting: the camera goes off now, and the hub hears it if it still can.
    func endCameraModeForQuit() {
        capture.endCameraMode(model.cameraMode ? .quit : nil)
    }

    /// Turn off on the listening pill: the camera goes off now, and the hub hears it.
    func turnCameraModeOff() {
        capture.endCameraMode(.owner)
    }

    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        // Pings come every 25 s: a minute of silence means the stream is gone.
        config.timeoutIntervalForRequest = 60
        config.timeoutIntervalForResource = 7 * 24 * 3600
        return URLSession(configuration: config)
    }()

    init(model: AppModel) { self.model = model }

    func start() {
        observe()
        // With screen looks on, text recognition loads its models now, so the first look gets its text.
        if model.prefs.lookScreen { ScreenReading.warmUp(after: 30) }
    }

    private func observe() {
        withObservationTracking {
            _ = model.services.hub
        } onChange: { [weak self] in
            Task { @MainActor in self?.observe() }
        }
        if model.services.hub.isUp {
            guard task == nil else { return }
            generation += 1
            let gen = generation
            task = Task { [weak self] in await self?.run(gen) }
        } else {
            task?.cancel()
            task = nil
            // Nothing can be confirmed with the hub down: no dot that can't be acted on.
            if model.memoriesWaiting != 0 { model.memoriesWaiting = 0 }
            // Camera mode lives in the hub: without it, the camera goes off.
            capture.endCameraMode(nil)
        }
    }

    private func run(_ gen: Int) async {
        var attempt = 0
        while !Task.isCancelled, model.services.hub.isUp {
            var request = URLRequest(url: Services.hubURL.appending(path: "api/events"))
            request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
            request.setValue("macos", forHTTPHeaderField: "x-nef-client")
            do {
                let (bytes, response) = try await Self.session.bytes(for: request)
                if (response as? HTTPURLResponse)?.statusCode == 200 {
                    attempt = 0
                    NativeTalk.log("events: connected")
                    let connectors = model.connectors
                    Task { await connectors.hubConnected() }
                    var parser = SSEParser()
                    for try await byte in bytes {
                        guard let event = parser.push(byte) else { continue }
                        handle(event)
                    }
                }
            } catch {
                if Task.isCancelled { break }
            }
            // The stream dropped: the hub ends camera mode when this Mac's stream closes, so the camera goes off here too.
            capture.endCameraMode(nil)
            attempt += 1
            try? await Task.sleep(for: .seconds(Self.backoff(attempt)))
        }
        if gen == generation { task = nil }
    }

    private func handle(_ event: SSEEvent) {
        switch event.event {
        case "memories":
            if let waiting = event.json["waiting"] as? Int, waiting != model.memoriesWaiting {
                model.memoriesWaiting = max(0, waiting)
                NativeTalk.log("events: \(MemoryBadge.text(waiting) ?? "no memories waiting")")
            }
        case "names":
            // What the owner calls someone changed (on the page, in Memory, or by asking her):
            // Settings and the wake words follow, unless edits here haven't reached the hub yet.
            if let names = event.json["names"] as? [String: String] {
                var parsed: [Companion: String] = [:]
                for (id, name) in names { if let c = Companion(rawValue: id) { parsed[c] = name } }
                model.profile.adoptHubShortNames(parsed)
            }
        case "devices":
            // `{changed, change: "paired" | "renamed" | "removed"}` or `{change: "access"}`.
            model.devicesChange = DevicesChange(serial: model.devicesChange.serial &+ 1, kind: event.json["change"] as? String ?? "")
        case "reminder":
            if let reminder = FiredReminder(json: event.json) { onReminder(reminder) }
        case "speaker":
            // One speaker at a time: `{here, seq, speaker: {kind, name}}`, on connect and whenever the
            // owner uses another device. Not here: her voice stops on this Mac and plays there.
            if let here = event.json["here"] as? Bool {
                let name = (event.json["speaker"] as? [String: Any])?["name"] as? String ?? ""
                onSpeaker(here, name, (event.json["seq"] as? NSNumber)?.intValue ?? 0)
            }
        case "connectors":
            // `{changed: id, refresh: account}` when a service answered 401: refresh that account's token.
            let connectors = model.connectors
            let id = event.json["changed"] as? String
            let account = event.json["refresh"] as? String
            Task { await connectors.hubEvent(refresh: account, id: id) }
        case "camera_mode":
            // Camera mode started or ended (apps/hub/camera-mode.ts): the session runs only while it's on.
            if let mode = CameraModeEvent(json: event.json) { capture.cameraMode(mode.on) }
        case "mac_request":
            // Something only this Mac can do for a connector (Apple Calendar, Weather's location). Answered on /api/mac/replies.
            if let request = CalendarRequest(json: event.json) {
                let calendar = model.connectors.calendar
                Task { await calendar.handle(request) }
            } else if let request = LocationRequest(json: event.json) {
                let location = model.connectors.location
                Task { await location.handle(request) }
            } else if let request = FillRequest(json: event.json) {
                // Text into fields of the latest screen look, when the owner asked (FormFields.swift).
                let model = model
                Task { await FormFill.handle(request, model: model) }
            } else if let request = CaptureRequest(json: event.json) {
                // A screen or camera picture the owner's own message asked for. Never stored.
                let capture = capture
                Task { await capture.handle(request) }
            }
        default:
            break
        }
    }

    /// 1 s doubling to 30 s.
    nonisolated static func backoff(_ attempt: Int) -> Double {
        min(30, pow(2, Double(max(0, attempt - 1))))
    }
}
