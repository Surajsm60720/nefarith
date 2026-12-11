import AppKit
import SwiftUI
import Testing
@testable import NefarithMac

/// Screenshots of Settings › Your Voice & Lock, the talk-over card and the unlock window, drawn by
/// the views themselves from made-up state (nothing asks the hub). Only with
/// `NEF_VOICE_SHOTS=<folder>`: `NEF_VOICE_SHOTS=$PWD/tmp/voice-shots swift test --filter VoiceShots`.
@MainActor
@Suite(.serialized) struct VoiceShots {
    nonisolated static let folder = ProcessInfo.processInfo.environment["NEF_VOICE_SHOTS"]

    private static func profile(_ id: Int, _ name: String, _ role: String, _ samples: [String: Int]) -> VoiceProfile {
        VoiceProfile(id: id, name: name, role: role, samples: samples, updated: nil)
    }

    private static let unlocked = LockState(on: true, unlocked: true, until: ISO8601DateFormatter().string(from: Date().addingTimeInterval(600)), hasPasscode: true, idleMinutes: 10)

    private static func voices(_ profiles: [VoiceProfile], lock: LockState) -> VoiceIDStatus {
        VoiceIDStatus(enabled: !profiles.isEmpty, model: .init(status: "ready", ready: true), profiles: profiles, lock: lock)
    }

    @Test(.enabled(if: folder != nil)) func settingsPane() async throws {
        let folder = try #require(Self.folder)
        try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        _ = NSApplication.shared

        let set = [Self.profile(1, "Sam", "owner", ["mac": 5, "iphone": 3]), Self.profile(2, "Priya", "guest", ["mac": 3])]
        var reading = VoiceEnrolment(.owner)
        reading.kept(profileId: 1)
        reading.kept(profileId: 1)
        reading.tooShort("That was too short. Say a sentence or two, about five seconds.")
        var japanese = VoiceEnrolment(.owner)
        japanese.kept(profileId: 1)
        let states: [(String, LockState, [VoiceProfile], VoiceEnrolment?)] = [
            ("your-voice-new", .off, [], nil),
            ("romaji-enrol", .off, [], japanese),
            ("your-voice-reading", .off, [], reading),
            ("your-voice-set-up", Self.unlocked, set, nil),
            ("your-voice-locked", LockState(on: true, unlocked: false, until: nil, hasPasscode: true, idleMinutes: 10), set, nil),
        ]
        for (name, lock, profiles, enrolment) in states {
            let model = AppModel()
            model.lock.preview(state: lock, voices: Self.voices(profiles, lock: lock))
            let view = ScrollView {
                VStack(alignment: .leading, spacing: Theme.Space.xl) {
                    Text("Your Voice & Lock").font(.system(size: 24, weight: .bold, design: .rounded))
                    YourVoicePane(enrolment: enrolment)
                }
                .frame(width: 560, alignment: .leading)
                .padding(Theme.Space.xl)
            }
            .environment(model)
            try await snap(view, size: NSSize(width: 620, height: 980), name: name, folder: folder)
        }

        let model = AppModel()
        try await snap(TalkOverCard().padding(Theme.Space.xl).frame(width: 620).environment(model), size: NSSize(width: 620, height: 300), name: "talk-over-card", folder: folder)

        let locked = AppModel()
        locked.lock.preview(state: LockState(on: true, unlocked: false, until: nil, hasPasscode: true, idleMinutes: 10), voices: Self.voices(set, lock: .off))
        try await snap(UnlockView(reason: "Unlock to add reminders and notes.", onDone: {}).environment(locked), size: NSSize(width: 340, height: 300), name: "unlock", folder: folder)
        let words = UnlockPhrase(phrase: "さくら つき", lang: "jp", reading: "sakura tsuki", expiresAt: nil)
        try await snap(UnlockView(reason: nil, onDone: {}, phrase: words).environment(locked), size: NSSize(width: 340, height: 300), name: "romaji-phrase", folder: folder)
        try await snap(QuickAdd(companion: .yuri, available: true, locked: true).padding(Theme.Space.l).frame(width: 360).environment(locked), size: NSSize(width: 360, height: 90), name: "quick-add-locked", folder: folder)
    }

    /// Draws `view` in a window, light then dark, into `<folder>/<name>-light.png` and `-dark.png`.
    private func snap<V: View>(_ view: V, size: NSSize, name: String, folder: String) async throws {
        for (mode, appearance) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] {
            let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
            window.appearance = NSAppearance(named: appearance)
            window.backgroundColor = appearance == .aqua ? NSColor(white: 0.95, alpha: 1) : NSColor(Theme.night)
            let host = NSHostingView(rootView: view
                .frame(width: size.width, height: size.height, alignment: .topLeading)
                .background(appearance == .aqua ? Color(white: 0.93) : Theme.night))
            host.frame = NSRect(origin: .zero, size: size)
            window.contentView = host
            window.orderFrontRegardless()
            try await Task.sleep(for: .milliseconds(600))
            host.layoutSubtreeIfNeeded()
            guard let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { continue }
            host.cacheDisplay(in: host.bounds, to: rep)
            let url = URL(fileURLWithPath: folder).appending(path: "\(name)-\(mode).png")
            try rep.representation(using: .png, properties: [:])?.write(to: url)
            window.orderOut(nil)
        }
    }
}
