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
        controlApps = defaults.object(forKey: Key.controlApps) as? Bool ?? true
        systemControls = defaults.object(forKey: Key.systemControls) as? Bool ?? true
        whileTalking = defaults.string(forKey: Key.whileTalking).flatMap(TalkPause.Mode.init(rawValue:)) ?? .pause
        noticeHeadphones = defaults.object(forKey: Key.noticeHeadphones) as? Bool ?? true
        lookScreen = defaults.bool(forKey: Key.lookScreen)
        lookCamera = defaults.bool(forKey: Key.lookCamera)
        appearance = defaults.string(forKey: Key.appearance).flatMap(AppearanceMode.init(rawValue:)) ?? .system
        replyBoxGlass = Self.clampedGlass(defaults.object(forKey: Key.replyBoxGlass) as? Double ?? Self.replyBoxGlassDefault)
        showModel = defaults.object(forKey: Key.showModel) as? Bool ?? true
        autoHideModel = defaults.object(forKey: Key.autoHideModel) as? Bool ?? true
        talkShortcut = Self.decode(defaults.data(forKey: Key.talkShortcut)) ?? .defaultTalk
        companionShortcuts = Self.decode(defaults.data(forKey: Key.companionShortcuts)) ?? [:]
        talkShortcutEnabled = defaults.object(forKey: Key.talkShortcutEnabled) as? Bool ?? true
        keepListening = defaults.object(forKey: Key.keepListening) as? Bool ?? true
        listenForWakePhrases = defaults.bool(forKey: Key.listenForWakePhrases)
        wakeOnlyOnPower = defaults.bool(forKey: Key.wakeOnlyOnPower)
        voicePack = defaults.string(forKey: Key.voicePack).flatMap(VoicePack.init(rawValue:)) ?? .recommended
        capabilityToggles = Self.decode(defaults.data(forKey: Key.capabilityToggles)) ?? [:]
        // Steps were added to the tour: an owner midway through the older one resumes on the same step.
        setupStep = SetupStep.migrated(
            defaults.integer(forKey: Key.setupStep),
            fromLayout: defaults.integer(forKey: Key.setupStepLayout),
            completed: defaults.bool(forKey: Key.setupCompleted))
        speechRecognition = defaults.object(forKey: Key.speechRecognition) as? Bool ?? true
        speakReplies = defaults.object(forKey: Key.speakReplies) as? Bool
        replyLanguage = defaults.string(forKey: Key.replyLanguage).flatMap(ReplyLanguage.init(rawValue:))
        unsentSettings = Set(defaults.stringArray(forKey: Key.unsentSettings) ?? [])
        defaults.set(setupStep, forKey: Key.setupStep)
        defaults.set(SetupStep.layout, forKey: Key.setupStepLayout)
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
    /// "Let her control apps and windows": open apps, change and arrange windows. Mirrored to the hub (`bridges`).
    var controlApps: Bool { didSet { defaults.set(controlApps, forKey: Key.controlApps) } }
    /// The hub was started with NEF_BRIDGES=0: app and window control is off there whatever is chosen here.
    /// Not kept; learned on each reconcile.
    var controlAppsHubOff = false
    /// "Sound, screen and music": the volume, brightness, keyboard light, Music and Spotify, Do Not
    /// Disturb, and what's playing. Mirrored to the hub (`systemControls`); only this app turns it on.
    var systemControls: Bool { didSet { defaults.set(systemControls, forKey: Key.systemControls) } }
    /// The hub was started with NEF_SYSTEM_CONTROLS=0. Not kept; learned on each reconcile.
    var systemControlsHubOff = false
    /// While she talks: pause what's playing, lower Music's or Spotify's volume, or leave it (`MediaWatch`).
    var whileTalking: TalkPause.Mode { didSet { defaults.set(whileTalking.rawValue, forKey: Key.whileTalking) } }
    /// Tell the stage and her when headphones go on or off (`AudioOutputWatch`).
    var noticeHeadphones: Bool { didSet { defaults.set(noticeHeadphones, forKey: Key.noticeHeadphones) } }
    /// "Look at your screen when you ask" (Settings › Permissions). Off until the owner turns it on here;
    /// mirrored to the hub (`lookScreen`), which only this app may turn on. A picture needs both on.
    var lookScreen: Bool { didSet { defaults.set(lookScreen, forKey: Key.lookScreen) } }
    /// "Look at you through the camera when you ask". The same rules (`lookCamera`).
    var lookCamera: Bool { didSet { defaults.set(lookCamera, forKey: Key.lookCamera) } }
    var appearance: AppearanceMode { didSet { defaults.set(appearance.rawValue, forKey: Key.appearance) } }
    /// How solid the night glass behind her replies on the stage is (0...1). Mac only: the page
    /// reads it as `--dialogue-glass` (`TheatreWindowController.replyBoxScript`).
    var replyBoxGlass: Double { didSet { defaults.set(replyBoxGlass, forKey: Key.replyBoxGlass) } }

    /// Settings › Appearance › Show her model. Off: her mark stands in on the stage and the 2D model
    /// isn't drawn at all (`StageModelControl`, `apps/web/src/stageModel.ts`). Mac only.
    var showModel: Bool { didSet { defaults.set(showModel, forKey: Key.showModel) } }
    /// Hide the model by itself while the Mac is busy, hot or in Low Power Mode (`BusyGovernor`).
    var autoHideModel: Bool { didSet { defaults.set(autoHideModel, forKey: Key.autoHideModel) } }

    /// The web page's own value (`.dialogue` in apps/web/src/styles.css).
    nonisolated static let replyBoxGlassDefault = 0.6
    /// Below this, light parts of her show through enough to wash out the words.
    nonisolated static let replyBoxGlassRange: ClosedRange<Double> = 0.4...1

    nonisolated static func clampedGlass(_ value: Double) -> Double {
        guard value.isFinite else { return replyBoxGlassDefault }
        return min(max(value, replyBoxGlassRange.lowerBound), replyBoxGlassRange.upperBound)
    }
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
    /// Speech recognition in the voice server. Off ("I'll mostly type") starts it with
    /// `NEF_STT=0`: less memory, but talking (shortcut, mic, wake phrases) can't hear you.
    var speechRecognition: Bool { didSet { defaults.set(speechRecognition, forKey: Key.speechRecognition) } }
    /// The hub's `speakReplies`, as chosen on this Mac; nil until the owner chooses (the hub's default is on).
    var speakReplies: Bool? { didSet { defaults.set(speakReplies, forKey: Key.speakReplies) } }
    /// The hub's `replyLanguage`, as chosen on this Mac; nil until the owner chooses (the hub's default follows each message).
    var replyLanguage: ReplyLanguage? { didSet { defaults.set(replyLanguage?.rawValue, forKey: Key.replyLanguage) } }
    /// Shared settings chosen here that the hub hasn't taken yet (it wasn't running). Sent
    /// by `SharedSettings.reconcile` before anything is adopted from the hub, so a choice
    /// made in setup isn't overwritten by an older one.
    var unsentSettings: Set<String> { didSet { defaults.set(unsentSettings.sorted(), forKey: Key.unsentSettings) } }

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
        static let controlApps = "controlApps"
        static let systemControls = "systemControls"
        static let whileTalking = "whileTalking"
        static let noticeHeadphones = "noticeHeadphones"
        static let lookScreen = "lookScreen"
        static let lookCamera = "lookCamera"
        static let appearance = "appearance"
        static let replyBoxGlass = "replyBoxGlass"
        static let showModel = "showModel"
        static let autoHideModel = "autoHideModel"
        static let talkShortcut = "talkShortcut"
        static let talkShortcutEnabled = "talkShortcutEnabled"
        static let companionShortcuts = "companionShortcuts"
        static let keepListening = "keepListening"
        static let listenForWakePhrases = "listenForWakePhrases"
        static let wakeOnlyOnPower = "wakeOnlyOnPower"
        static let voicePack = "voicePack"
        static let capabilityToggles = "capabilityToggles"
        /// Which tour `setupStep` counts in (`SetupStep.layout`); missing means the first, nine-step one.
        static let setupStepLayout = "setupStepLayout"
        static let speechRecognition = "speechRecognition"
        static let speakReplies = "speakReplies"
        static let replyLanguage = "replyLanguage"
        static let unsentSettings = "unsentSettings"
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

/// What language the companions reply in (the hub's `replyLanguage`).
enum ReplyLanguage: String, CaseIterable, Identifiable, Sendable {
    case auto, en, jp
    var id: String { rawValue }
    var title: String {
        switch self {
        case .auto: "Follow my message"
        case .en: "English"
        case .jp: "Japanese"
        }
    }
    var detail: String {
        switch self {
        case .auto: "English, or Japanese when you write in Japanese."
        case .en: "English, even when you write in Japanese."
        case .jp: "New chats start in Japanese."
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
