import AppKit
import Observation

/// The app's shared state: preferences, permissions, services, and what the companion on
/// stage is doing right now.
@MainActor
@Observable
final class AppModel {
    let prefs: Preferences
    let permissions = Permissions()
    let services = Services()
    let llm = LLMConfig()
    let machine = MachineCheck()
    let voices = VoiceInstaller()
    /// Settings › Voice: whether each companion keeps her pitch (VoiceCheck.swift).
    let voiceCheck = VoiceCheck()
    let profile = OwnerProfile()
    let connectors: ConnectorsModel
    /// Her 2D model on the stage: on, off, or hidden while the Mac is busy (StageModel.swift).
    let stageModel: StageModelControl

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
    /// Memories a companion offered to keep that wait for the owner's OK (the hub's `memories`
    /// event). The menu bar item wears a dot while it's above zero.
    var memoriesWaiting = 0
    /// The last `devices` event (a phone paired, was renamed or removed, or phone access changed):
    /// Settings › iPhone reloads when it moves.
    var devicesChange = DevicesChange()
    /// Her words while she says a reminder with the window closed: the pill shows them.
    var reminderCaption: String?
    /// She's looking at the owner's screen or at them (MacCapture): the pill says so while she thinks.
    var looking: CaptureKind?
    /// Camera mode is on and this Mac's camera session is running (CameraMode.swift): the pill says
    /// "Camera on" during native talk, as the stage does.
    var cameraMode = false
    /// When the owner last sent a message from this Mac (native talk, or the stage's own send):
    /// MacCapture takes a picture only soon after one.
    var turnSentAt: Date?

    /// Shortcuts macOS refused because another app holds them.
    var refusedShortcuts: [KeyShortcut] = []

    var repo: URL? { Repo.root(prefs) }

    func refreshSpeechPermission() {
        speechPermission = SpeechPermission.state
    }

    /// What the voice server starts with: "I'll mostly type" skips speech recognition.
    nonisolated static func voiceEnvironment(speechRecognition: Bool) -> [String: String] {
        speechRecognition ? [:] : ["NEF_STT": "0"]
    }

    /// `prefs` and `connectors` are the app's own unless a screenshot render passes stand-ins.
    init(prefs: Preferences = Preferences(), connectors: ConnectorsModel = ConnectorsModel()) {
        self.prefs = prefs
        self.connectors = connectors
        stageModel = StageModelControl(prefs: prefs)
        onStage = prefs.activeCompanion
        speechPermission = SpeechPermission.state
        services.hubEnvironment = { [llm] in
            var env = llm.hubEnvironment()
            // The Mac app speaks with its own local voices, whatever the hub's .env says.
            env["NEF_SPEECH"] = "qwen"
            return env
        }
        services.voiceEnvironment = { [prefs] in
            Self.voiceEnvironment(speechRecognition: prefs.speechRecognition)
        }
    }
}
