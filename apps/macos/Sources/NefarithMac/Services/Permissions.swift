import AppKit
import AVFoundation
import ApplicationServices
import CoreAudio
import Observation
import UserNotifications

/// The macOS permissions Nefarith may use, in the order setup asks for them.
enum Capability: String, CaseIterable, Identifiable, Codable, Sendable {
    case microphone, camera, screenRecording, systemAudio, accessibility, notifications

    var id: String { rawValue }

    var title: String {
        switch self {
        case .microphone: "Microphone"
        case .camera: "Camera"
        case .screenRecording: "Screen Recording"
        case .systemAudio: "System Audio Recording"
        case .accessibility: "Accessibility"
        case .notifications: "Notifications"
        }
    }

    /// Why she needs it, in the owner's terms.
    var reason: String {
        switch self {
        case .microphone: "So you can talk to her instead of typing."
        case .camera: "So she can see you when you ask “how do I look?”. Only when you turn it on."
        case .screenRecording: "So you can ask about what's on your screen. Only when you ask."
        case .systemAudio: "For later: hearing what's playing, like a video you're watching together. Nothing uses it yet."
        case .accessibility: "So she can arrange windows and open apps when you ask."
        case .notifications: "So reminders reach you when the window is closed."
        }
    }

    var symbol: String {
        switch self {
        case .microphone: "mic.fill"
        case .camera: "camera.fill"
        case .screenRecording: "rectangle.dashed.badge.record"
        case .systemAudio: "speaker.wave.2.fill"
        case .accessibility: "accessibility"
        case .notifications: "bell.badge.fill"
        }
    }

    /// Needed for the core experience; everything else can wait.
    var isEssential: Bool { self == .microphone }

    var settingsURL: URL {
        let anchor = switch self {
        case .microphone: "Privacy_Microphone"
        case .camera: "Privacy_Camera"
        case .screenRecording: "Privacy_ScreenCapture"
        case .systemAudio: "Privacy_AudioCapture"
        case .accessibility: "Privacy_Accessibility"
        case .notifications: ""
        }
        if self == .notifications {
            let id = Bundle.main.bundleIdentifier ?? "com.nefarith.mac"
            return URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(id)")!
        }
        return URL(string: "x-apple.systempreferences:com.apple.preference.security?\(anchor)")!
    }
}

enum PermissionState: Equatable, Sendable {
    case notAsked, granted, denied
    /// macOS doesn't report this one; we asked, and System Settings has the answer.
    case asked

    var label: String {
        switch self {
        case .notAsked: "Not set up"
        case .granted: "Allowed"
        case .denied: "Off in System Settings"
        case .asked: "Asked"
        }
    }
}

@MainActor
@Observable
final class Permissions {
    private(set) var states: [Capability: PermissionState] = [:]
    private let defaults = UserDefaults.standard

    init() { refresh() }

    func state(_ c: Capability) -> PermissionState { states[c] ?? .notAsked }

    /// Re-read every status; called whenever the app becomes active, since the owner may
    /// have changed something in System Settings.
    func refresh() {
        states[.microphone] = Self.avState(.audio)
        states[.camera] = Self.avState(.video)
        states[.screenRecording] = CGPreflightScreenCaptureAccess() ? .granted : (asked(.screenRecording) ? .denied : .notAsked)
        states[.accessibility] = AXIsProcessTrusted() ? .granted : (asked(.accessibility) ? .denied : .notAsked)
        states[.systemAudio] = asked(.systemAudio) ? .asked : .notAsked
        Task { await refreshNotifications() }
    }

    func request(_ c: Capability) async {
        markAsked(c)
        switch c {
        case .microphone:
            if state(c) == .denied { open(c); return }
            _ = await AVCaptureDevice.requestAccess(for: .audio)
        case .camera:
            if state(c) == .denied { open(c); return }
            _ = await AVCaptureDevice.requestAccess(for: .video)
        case .screenRecording:
            // macOS shows its prompt once; after that the switch lives in System Settings.
            if !CGRequestScreenCaptureAccess() { open(c) }
        case .accessibility:
            // The documented value of kAXTrustedCheckOptionPrompt (the global isn't concurrency-safe).
            let options = ["AXTrustedCheckOptionPrompt": true] as CFDictionary
            if !AXIsProcessTrustedWithOptions(options) { open(c) }
        case .systemAudio:
            Self.requestSystemAudio()
        case .notifications:
            if state(c) == .denied { open(c); return }
            guard ReminderAlerts.notificationsAvailable else { return }
            _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
        }
        refresh()
    }

    func open(_ c: Capability) { NSWorkspace.shared.open(c.settingsURL) }

    private func refreshNotifications() async {
        // Outside an app bundle (the bare binary, tests) the notification center aborts the process.
        guard ReminderAlerts.notificationsAvailable else { return }
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        states[.notifications] = switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral: .granted
        case .denied: .denied
        default: .notAsked
        }
    }

    private func asked(_ c: Capability) -> Bool { defaults.bool(forKey: "asked.\(c.rawValue)") }
    private func markAsked(_ c: Capability) { defaults.set(true, forKey: "asked.\(c.rawValue)") }

    private static func avState(_ type: AVMediaType) -> PermissionState {
        switch AVCaptureDevice.authorizationStatus(for: type) {
        case .authorized: .granted
        case .denied, .restricted: .denied
        default: .notAsked
        }
    }

    /// Creating a Core Audio process tap is what makes macOS ask for system audio access.
    /// The tap is destroyed straight away; nothing is recorded.
    private static func requestSystemAudio() {
        let description = CATapDescription(stereoGlobalTapButExcludeProcesses: [])
        description.isPrivate = true
        var tap = AudioObjectID(kAudioObjectUnknown)
        if AudioHardwareCreateProcessTap(description, &tap) == noErr, tap != kAudioObjectUnknown {
            AudioHardwareDestroyProcessTap(tap)
        }
    }
}
