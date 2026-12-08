import Foundation

// Camera mode (owner's plan r23; apps/hub/camera-mode.ts): the camera stays on for a conversation,
// and each message the owner sends from this Mac brings one fresh frame. The hub keeps the state and
// says when it changes (`camera_mode` on /api/events); this Mac keeps the AVCaptureSession running
// while it's on, so the system camera light is the honest sign, and tears it down the moment it
// ends. The rules live here, with no AVFoundation, so they're unit-tested; the session itself is in
// MacCapture.swift.

/// The hub's `camera_mode` event: `{on, since, expiresAt, ended?}`.
struct CameraModeEvent: Sendable, Equatable {
    var on: Bool

    nonisolated init?(json: [String: Any]) {
        guard let on = json["on"] as? Bool else { return nil }
        self.on = on
    }
}

/// Why this Mac ended camera mode, in the hub's words (camera-mode.ts `CAMERA_MODE_ENDS`).
enum CameraModeEnd: String, Sendable {
    /// The owner pressed the camera button, or Turn off.
    case owner
    /// Ten minutes with no message from this Mac.
    case idle
    /// The camera switch (Settings › Permissions), or the camera's own "Use in Nefarith", went off.
    case switchOff = "switch_off"
    /// The screen locked or the Mac went to sleep.
    case away
    /// The app is quitting.
    case quit
    /// The camera couldn't start, or macOS hasn't allowed it.
    case failed
}

enum CameraModeRules {
    /// The hub's CAMERA_MODE_IDLE_MS: this Mac ends it too, in case the hub's word never comes.
    nonisolated static let idleSeconds: Double = 600

    /// Camera mode may run only with the owner's switch on, the camera's "Use in Nefarith" on, and
    /// macOS's Camera permission given.
    nonisolated static func canRun(lookCamera: Bool, capabilityOn: Bool, hasAccess: Bool) -> Bool {
        lookCamera && capabilityOn && hasAccess
    }

    /// Ten quiet minutes: none of the owner's messages from this Mac since `startedAt` or the last one.
    nonisolated static func idle(startedAt: Date, lastTurn: Date?, now: Date) -> Bool {
        now.timeIntervalSince(max(startedAt, lastTurn ?? startedAt)) >= idleSeconds
    }

    /// When to look again for `idle`: the moment it would lapse, at least a second from now.
    nonisolated static func nextCheck(startedAt: Date, lastTurn: Date?, now: Date) -> Double {
        max(1, idleSeconds - now.timeIntervalSince(max(startedAt, lastTurn ?? startedAt)))
    }

    /// What ends it from this Mac's side, or nil while it may go on. The screen away comes first:
    /// nobody is in front of the camera then.
    nonisolated static func endReason(screenAway: Bool, lookCamera: Bool, capabilityOn: Bool, idle: Bool) -> CameraModeEnd? {
        if screenAway { return .away }
        if !lookCamera || !capabilityOn { return .switchOff }
        if idle { return .idle }
        return nil
    }

    /// The body of `POST /api/camera-mode`.
    nonisolated static func body(on: Bool, reason: CameraModeEnd?) -> [String: Any] {
        var body: [String: Any] = ["on": on]
        if !on, let reason { body["reason"] = reason.rawValue }
        return body
    }

    /// Why the stage's camera button can't start it, before asking the hub; nil when it may ask.
    nonisolated static func buttonProblem(lookCamera: Bool, capabilityOn: Bool) -> String? {
        if !lookCamera { return "Turn on “Look at you through the camera” in Settings › Permissions first." }
        if !capabilityOn { return "The camera is turned off for Nefarith in Settings › Permissions." }
        return nil
    }
}

/// `POST /api/camera-mode` as the Mac app: the hub takes "on" only this way.
enum CameraModeClient {
    /// Nil when the hub took it; otherwise the reason, in words for the owner.
    @discardableResult
    nonisolated static func set(_ on: Bool, reason: CameraModeEnd? = nil) async -> String? {
        var request = URLRequest(url: Services.hubURL.appending(path: "api/camera-mode"), timeoutInterval: 4)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("macos", forHTTPHeaderField: "x-nef-client")
        request.httpBody = try? JSONSerialization.data(withJSONObject: CameraModeRules.body(on: on, reason: reason))
        guard let (data, response) = try? await URLSession.shared.data(for: request) else { return "Can't reach the hub." }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if (200..<300).contains(status) { return nil }
        let message = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
        return message ?? "The hub didn't turn the camera \(on ? "on" : "off") (\(status))."
    }
}
