import AppKit
import Observation

/// The app's shared state: preferences, permissions, services, and what the companion on
/// stage is doing right now.
@MainActor
@Observable
final class AppModel {
    let prefs = Preferences()
    let permissions = Permissions()
    let services = Services()
    let llm = LLMConfig()
    let machine = MachineCheck()
    let voices = VoiceInstaller()
    let profile = OwnerProfile()

    /// What she's doing, from the theatre (listening) and the hub (thinking, speaking).
    var presence: PresencePhase = .idle
    /// Live mic level while listening, 0...1.
    var micLevel: Double = 0
    /// Who's on stage, as the theatre reports it.
    var onStage: Companion = .nef
    /// A native talk session (window closed) is running; the page's presence is ignored meanwhile.
    var nativeTalking = false
    /// The chat the page has open (bridge `thread`); talking with the window closed goes into it.
    var openThreadID: String?
    /// A short note in the pill after a native talk didn't go through; clears itself.
    var talkNotice: TalkNotice?
    /// A calm line for the pill when a hands-free talk ends on its own ("Stopped listening").
    /// Clears itself after a few seconds. For the pill: show it like `talkNotice` (presence idle,
    /// no notice), but neutral, with no cross and no button.
    var talkNote: String?
    /// Native talk is hands-free this turn: after she answers it listens again.
    var handsFree = false
    /// The mic is open for wake phrases ("Hey Yuri"); paused while anything else has it.
    var wakeListening = false
    /// Speech Recognition, which wake phrases need. Not in `permissions`: only wake phrases use it.
    var speechPermission: PermissionState = .notAsked
    /// The screen is locked or asleep: nobody's there to say "Hey …".
    var screenAway = false
    var onBattery = false
    /// The theatre page has loaded and its bridge answered.
    var theatreReady = false
    /// The menu bar popover is open; it shows her state itself, so the pill stays away.
    var menuBarPopoverOpen = false

    /// Shortcuts macOS refused because another app holds them.
    var refusedShortcuts: [KeyShortcut] = []

    var repo: URL? { Repo.root(prefs) }

    func refreshSpeechPermission() {
        speechPermission = SpeechPermission.state
    }

    init() {
        onStage = prefs.activeCompanion
        speechPermission = SpeechPermission.state
        services.hubEnvironment = { [llm, prefs] in
            var env = llm.hubEnvironment()
            env["NEF_SPEECH"] = prefs.voicePack.speechSlot
            return env
        }
        services.voiceEnvironment = { [prefs] in
            // The light and cloud packs skip loading the expressive model.
            prefs.voicePack == .recommended ? [:] : ["NEF_QWEN": "0"]
        }
    }
}
