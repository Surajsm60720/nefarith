import Foundation
import Observation

/// Mac-only preferences (window, menu bar, hotkeys, setup progress), kept in UserDefaults.
/// Settings the web client also needs (speech slot, wake phrases, owner profile) belong
/// to the hub; see `HubSettings` and `docs/apps/ARCHITECTURE.md`.
@MainActor
@Observable
final class Preferences {
    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        setupCompleted = defaults.bool(forKey: Key.setupCompleted)
        guideCompleted = defaults.bool(forKey: Key.guideCompleted)
        repoPath = defaults.string(forKey: Key.repoPath) ?? ""
        activeCompanion = defaults.string(forKey: Key.activeCompanion).flatMap(Companion.init(rawValue:)) ?? .nef
        showInDock = defaults.object(forKey: Key.showInDock) as? Bool ?? true
        animateMenuBar = defaults.object(forKey: Key.animateMenuBar) as? Bool ?? true
        showListeningHUD = defaults.object(forKey: Key.showListeningHUD) as? Bool ?? true
        superviseServices = defaults.object(forKey: Key.superviseServices) as? Bool ?? true
        appearance = defaults.string(forKey: Key.appearance).flatMap(AppearanceMode.init(rawValue:)) ?? .system
        talkShortcut = Self.decode(defaults.data(forKey: Key.talkShortcut)) ?? .defaultTalk
        companionShortcuts = Self.decode(defaults.data(forKey: Key.companionShortcuts)) ?? [:]
        talkShortcutEnabled = defaults.object(forKey: Key.talkShortcutEnabled) as? Bool ?? true
        keepListening = defaults.object(forKey: Key.keepListening) as? Bool ?? true
        listenForWakePhrases = defaults.bool(forKey: Key.listenForWakePhrases)
        wakeOnlyOnPower = defaults.bool(forKey: Key.wakeOnlyOnPower)
        voicePack = defaults.string(forKey: Key.voicePack).flatMap(VoicePack.init(rawValue:)) ?? .recommended
        capabilityToggles = Self.decode(defaults.data(forKey: Key.capabilityToggles)) ?? [:]
        setupStep = defaults.integer(forKey: Key.setupStep)
    }

    var setupCompleted: Bool { didSet { defaults.set(setupCompleted, forKey: Key.setupCompleted) } }
    var guideCompleted: Bool { didSet { defaults.set(guideCompleted, forKey: Key.guideCompleted) } }
    /// Where the step the owner left setup on is remembered, so quitting midway resumes there.
    var setupStep: Int { didSet { defaults.set(setupStep, forKey: Key.setupStep) } }
    /// The Nefarith checkout. Empty means "use the one this app was built from".
    var repoPath: String { didSet { defaults.set(repoPath, forKey: Key.repoPath) } }
    var activeCompanion: Companion { didSet { defaults.set(activeCompanion.rawValue, forKey: Key.activeCompanion) } }
    var showInDock: Bool { didSet { defaults.set(showInDock, forKey: Key.showInDock) } }
    var animateMenuBar: Bool { didSet { defaults.set(animateMenuBar, forKey: Key.animateMenuBar) } }
    var showListeningHUD: Bool { didSet { defaults.set(showListeningHUD, forKey: Key.showListeningHUD) } }
    /// Start and stop the hub and voice server with the app.
    var superviseServices: Bool { didSet { defaults.set(superviseServices, forKey: Key.superviseServices) } }
    var appearance: AppearanceMode { didSet { defaults.set(appearance.rawValue, forKey: Key.appearance) } }
    var talkShortcut: KeyShortcut { didSet { defaults.set(Self.encode(talkShortcut), forKey: Key.talkShortcut) } }
    var talkShortcutEnabled: Bool { didSet { defaults.set(talkShortcutEnabled, forKey: Key.talkShortcutEnabled) } }
    /// Hands-free: after she answers with the window closed, listen again (the web's conversation mode).
    var keepListening: Bool { didSet { defaults.set(keepListening, forKey: Key.keepListening) } }
    /// Keep the mic open for "Hey Yuri" and the like. Off until the owner turns it on.
    var listenForWakePhrases: Bool { didSet { defaults.set(listenForWakePhrases, forKey: Key.listenForWakePhrases) } }
    /// Wake phrases pause on battery: the open mic keeps macOS's audio service busy.
    var wakeOnlyOnPower: Bool { didSet { defaults.set(wakeOnlyOnPower, forKey: Key.wakeOnlyOnPower) } }
    var companionShortcuts: [Companion: KeyShortcut] {
        didSet { defaults.set(Self.encode(companionShortcuts), forKey: Key.companionShortcuts) }
    }
    var voicePack: VoicePack { didSet { defaults.set(voicePack.rawValue, forKey: Key.voicePack) } }
    /// Capabilities the owner switched off in the app even though macOS allows them.
    var capabilityToggles: [String: Bool] {
        didSet { defaults.set(Self.encode(capabilityToggles), forKey: Key.capabilityToggles) }
    }

    func isEnabled(_ capability: Capability) -> Bool { capabilityToggles[capability.rawValue] ?? true }
    func setEnabled(_ capability: Capability, _ on: Bool) { capabilityToggles[capability.rawValue] = on }

    private enum Key {
        static let setupCompleted = "setupCompleted"
        static let guideCompleted = "guideCompleted"
        static let setupStep = "setupStep"
        static let repoPath = "repoPath"
        static let activeCompanion = "activeCompanion"
        static let showInDock = "showInDock"
        static let animateMenuBar = "animateMenuBar"
        static let showListeningHUD = "showListeningHUD"
        static let superviseServices = "superviseServices"
        static let appearance = "appearance"
        static let talkShortcut = "talkShortcut"
        static let talkShortcutEnabled = "talkShortcutEnabled"
        static let companionShortcuts = "companionShortcuts"
        static let keepListening = "keepListening"
        static let listenForWakePhrases = "listenForWakePhrases"
        static let wakeOnlyOnPower = "wakeOnlyOnPower"
        static let voicePack = "voicePack"
        static let capabilityToggles = "capabilityToggles"
    }

    private static func encode<T: Encodable>(_ value: T) -> Data? { try? JSONEncoder().encode(value) }
    private static func decode<T: Decodable>(_ data: Data?) -> T? {
        guard let data else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }
}

enum AppearanceMode: String, CaseIterable, Identifiable, Sendable {
    case system, light, dark
    var id: String { rawValue }
    var title: String {
        switch self {
        case .system: "Automatic"
        case .light: "Light"
        case .dark: "Dark"
        }
    }
}

/// Which local speech models to install.
enum VoicePack: String, CaseIterable, Identifiable, Sendable {
    case recommended, light
    var id: String { rawValue }
    var title: String {
        switch self {
        case .recommended: "Expressive"
        case .light: "Light"
        }
    }
    var detail: String {
        switch self {
        case .recommended: "Voices designed for each companion, with moods. Best on 16 GB or more."
        case .light: "Preset voices. Smaller and quicker to load."
        }
    }
    var models: [VoiceModel] {
        switch self {
        case .recommended: [.kokoro, .qwenDesign, .qwenClone, .qwenASR]
        case .light: [.kokoro, .qwenASR]
        }
    }
    /// The hub's speech slot for this pack (NEF_SPEECH).
    var speechSlot: String { self == .recommended ? "qwen" : "kokoro" }
    var approxBytes: Int64 { models.reduce(0) { $0 + $1.approxBytes } }
}

import ServiceManagement

/// Open at login, through the system's own Login Items list.
enum LaunchAtLogin {
    static var isEnabled: Bool { SMAppService.mainApp.status == .enabled }

    /// Returns an error message the owner can act on, or nil.
    @discardableResult
    static func set(_ on: Bool) -> String? {
        do {
            if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
            return nil
        } catch {
            return "macOS didn't allow it. Check System Settings → General → Login Items."
        }
    }
}
