import AppKit
import SwiftUI
import TalkCore

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    let model = AppModel()
    private var statusItem: StatusItemController?
    private var theatre: TheatreWindowController?
    private var setupWindow: NSWindow?
    private var settingsWindow: NSWindow?
    /// Swipes and mouse side buttons going back and forward in Settings.
    private var settingsSwipe: SettingsSwipe?
    /// Setup and Settings are let go when closed (`releaseOnClose`).
    private var closeObservers: [ObjectIdentifier: NSObjectProtocol] = [:]
    private var hud: ListeningHUDController?
    private let iconSwitcher = AppIconSwitcher()
    private var guide: QuickGuideController?
    let settingsNavigation = SettingsNavigation()
    private lazy var nativeTalk: NativeTalk = {
        let talk = NativeTalk(model: model)
        talk.openView = { [weak self] view in self?.openView(view) }
        talk.ownWindow = { [weak self] in self?.theatre?.window }
        talk.turnFinished = { [weak self] in self?.theatre?.send(.refresh) }
        talk.pageHasFocus = { [weak self] in self?.theatre?.isFrontAndKey == true }
        return talk
    }()
    /// What's playing in Music and Spotify, sent to the stage; the music paused while she talks.
    private lazy var mediaWatch: MediaWatch = {
        let watch = MediaWatch(model: model)
        watch.sendToPage = { [weak self] now in self?.theatre?.sendNow(json: now.json) }
        return watch
    }()
    /// Headphones on or off: the stage hears it, and the hub so her next reply may mention it.
    private lazy var audioOutputWatch: AudioOutputWatch = {
        let watch = AudioOutputWatch(model: model)
        watch.sendToPage = { [weak self] output in self?.theatre?.sendNow(json: output.json) }
        watch.onChange = { [weak self] output in self?.sendTalkOver(headphones: output.headphones) }
        watch.onRoute = { [weak self] reason in self?.theatre?.sendNow(json: VoiceRoute.routeJSON(reason)) }
        return watch
    }()
    /// While the page says she's speaking: her sound really goes to the Mac's output (VoiceRoute.swift).
    private lazy var voiceRoute: VoiceRoute = {
        let route = VoiceRoute(model: model)
        route.sendToPage = { [weak self] reason in self?.theatre?.sendNow(json: VoiceRoute.routeJSON(reason)) }
        return route
    }()
    private lazy var wake = WakeListener(model: model)
    private lazy var macPresence = MacPresence(model: model)
    private lazy var hubEvents = HubEvents(model: model)
    /// Reminders with the stage out of sight: she says them, and a quiet notification keeps them.
    private lazy var reminderAlerts: ReminderAlerts = {
        let alerts = ReminderAlerts(model: model, talk: nativeTalk)
        alerts.stageVisible = { [weak self] in self?.theatre?.stageVisible == true }
        alerts.markSaid = { [weak self] key in self?.theatre?.reminderSaid(key) }
        alerts.openView = { [weak self] view in self?.openView(view) }
        return alerts
    }()

    /// Before launch finishes: a tap on a reminder's Done or Snooze may be what launched the app,
    /// and macOS hands it over only to a delegate that's already set.
    func applicationWillFinishLaunching(_ notification: Notification) {
        reminderAlerts.start()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        TalkLog.write = { NativeTalk.log($0) }
        applyAppearance()
        iconSwitcher.start()
        NotificationCenter.default.addObserver(forName: .nefarithHubDataChanged, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.theatre?.send(.refresh)
                self?.reminderAlerts.sweepNotifications()
            }
        }
        applyDockPolicy(windowOpen: true)
        NSApp.mainMenu = MainMenu.build(target: self)
        statusItem = StatusItemController(model: model, actions: self)
        hud = ListeningHUDController(
            model: model,
            onAction: { [weak self] in self?.nativeTalk.openNoticeSettings() },
            onCameraOff: { [weak self] in self?.hubEvents.turnCameraModeOff() })
        registerShortcuts()
        observePreferences()
        observeTalkOver()
        macPresence.start()
        nativeTalk.mediaWatch = mediaWatch
        mediaWatch.start()
        audioOutputWatch.start()
        voiceRoute.start()
        startWakePhrases()
        startHubEvents()
        Task { await model.llm.detectInherited(repo: model.repo) }

        if model.prefs.setupCompleted {
            startServices()
            showTheatre()
            if !model.prefs.guideCompleted { showGuide(after: 1.2) }
        } else {
            showSetup()
        }
        #if DEBUG
        runDebugHooks()
        #endif
    }

    #if DEBUG
    /// Screenshot hooks for development builds only:
    /// `-NefDebugPill listening|thinking|speaking|notice|mic` shows the pill with the window hidden;
    /// `-NefDebugPopover 1` opens the menu bar popover; `-NefDebugGuide <step>` opens the quick guide.
    private func runDebugHooks() {
        let defaults = UserDefaults.standard
        if let pill = defaults.string(forKey: "NefDebugPill") {
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(2.5))
                theatre?.window?.orderOut(nil)
                NSApp.deactivate()
                try? await Task.sleep(for: .seconds(0.5))
                switch pill {
                case "notice": model.talkNotice = .unheard
                case "mic": model.talkNotice = .micDenied
                case "thinking": model.presence = .thinking
                case "speaking": model.presence = .speaking
                default: model.presence = .listening; model.micLevel = 0.45
                }
            }
        }
        if defaults.object(forKey: "NefDebugGuide") != nil {
            let step = defaults.integer(forKey: "NefDebugGuide")
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(3))
                showGuide()
                try? await Task.sleep(for: .seconds(0.3))
                for _ in 0..<step { guide?.debugNext() }
            }
        }
        // `-NefDebugHideTheatre 1`: close the window after launch, the owner's usual state (for CPU measurements).
        if defaults.bool(forKey: "NefDebugHideTheatre") {
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(4))
                theatre?.window?.orderOut(nil)
                NSApp.deactivate()
            }
        }
        // `-NefDebugTalk 1`: hide the window and press the talk shortcut, as the owner would.
        if defaults.bool(forKey: "NefDebugTalk") {
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(6))
                theatre?.window?.orderOut(nil)
                NSApp.deactivate()
                try? await Task.sleep(for: .seconds(0.5))
                talk()
            }
        }
        // `NEF_WAKE_TEST_WAV`: recognize the file once on device and log what the matcher makes of it
        // (the wake engine also reads it in place of the mic).
        if let file = WakeListener.testWAV {
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(2))
                WakeListener.recognizeFile(file)
            }
        }
        if defaults.bool(forKey: "NefDebugPopover") {
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(2.5))
                statusItem?.debugOpenPopover()
            }
        }
    }
    #endif

    func applicationDidBecomeActive(_ notification: Notification) {
        model.permissions.refresh()
        model.refreshSpeechPermission()
        reminderAlerts.sweepNotifications()
    }

    func applicationDidResignActive(_ notification: Notification) {
        // Done or Snooze on the page just now: its notification goes too.
        reminderAlerts.sweepNotifications()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { model.prefs.setupCompleted ? showTheatre() : showSetup() }
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationWillTerminate(_ notification: Notification) {
        // The camera goes off with the app, whatever camera mode was doing.
        hubEvents.endCameraModeForQuit()
        macPresence.quitting()
        model.services.stopAll()
    }

    // MARK: Windows

    func showTheatre() {
        guard model.prefs.setupCompleted else { showSetup(); return }
        if theatre == nil {
            theatre = TheatreWindowController(model: model, actions: self)
            theatre?.onPageReady = { [weak self] in
                self?.mediaWatch.pageReady()
                self?.audioOutputWatch.pageReady()
                self?.sendTalkOver()
            }
        }
        applyDockPolicy(windowOpen: true)
        theatre?.present()
    }

    func showSetup() {
        if setupWindow == nil {
            let view = SetupFlow(onFinish: { [weak self] in self?.finishSetup() })
                .environment(model)
            let host = NSHostingController(rootView: view)
            // Full-bleed: the night sidebar runs under the title bar to every edge.
            host.safeAreaRegions = []
            let window = NSWindow(contentViewController: host)
            window.styleMask = [.titled, .closable, .miniaturizable, .fullSizeContentView]
            window.titlebarAppearsTransparent = true
            window.titleVisibility = .hidden
            window.isMovableByWindowBackground = true
            window.title = "Set Up Nefarith"
            window.setContentSize(NSSize(width: 760, height: 620))
            window.center()
            window.isReleasedWhenClosed = false
            setupWindow = window
            releaseOnClose(window) { [weak self] in self?.setupWindow = nil }
        }
        applyDockPolicy(windowOpen: true)
        NSApp.activate()
        setupWindow?.makeKeyAndOrderFront(nil)
    }

    func showSettings(_ section: SettingsSection? = nil) {
        if let section { settingsNavigation.show(section) }
        // A swipe that never settled doesn't leave the page part-way across.
        settingsNavigation.swipe = nil
        Task { await SharedSettings.reconcile(model) }
        if settingsWindow == nil {
            let view = SettingsView(actions: self)
                .environment(model)
                .environment(settingsNavigation)
            let controller = NSHostingController(rootView: view)
            let window = NSWindow(contentViewController: controller)
            window.styleMask = [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
            window.titlebarAppearsTransparent = false
            window.toolbarStyle = .unified
            window.title = "Settings"
            // Wide enough for two columns of cards (SettingsColumns); one below about 930.
            window.setContentSize(NSSize(width: 1060, height: 720))
            window.minSize = NSSize(width: 700, height: 460)
            window.setFrameAutosaveName("NefarithSettings")
            window.center()
            window.isReleasedWhenClosed = false
            settingsWindow = window
            settingsSwipe = SettingsSwipe(nav: settingsNavigation, window: window)
            releaseOnClose(window) { [weak self] in
                self?.settingsWindow = nil
                self?.settingsSwipe = nil
            }
        }
        applyDockPolicy(windowOpen: true)
        NSApp.activate()
        settingsWindow?.makeKeyAndOrderFront(nil)
    }

    /// A closed window keeps its SwiftUI views alive: their animations still tick, `.task` loops still
    /// poll the hub, and `onDisappear` never runs, so a mic or camera test in Settings › Permissions
    /// stayed on. Closed, the window is let go (where the page was is kept in `settingsNavigation`)
    /// and made again the next time it opens.
    private func releaseOnClose(_ window: NSWindow, forget: @escaping @MainActor () -> Void) {
        let id = ObjectIdentifier(window)
        closeObservers[id] = NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: window, queue: .main) { [weak self, weak window] _ in
            MainActor.assumeIsolated {
                if let observer = self?.closeObservers.removeValue(forKey: id) { NotificationCenter.default.removeObserver(observer) }
                forget()
                // Once it's off screen: dropping the content runs onDisappear and cancels the views' tasks.
                DispatchQueue.main.async { window?.contentViewController = nil }
            }
        }
    }

    func showGuide(after delay: TimeInterval = 0) {
        Task { @MainActor in
            if delay > 0 { try? await Task.sleep(for: .seconds(delay)) }
            if guide == nil {
                guide = QuickGuideController(model: model, statusItem: statusItem, actions: self)
            }
            guide?.start()
        }
    }

    /// Opens a screen a companion asked for: "settings", "settings.<section>", "guide" or "setup",
    /// or one of the page's panels (memory, notes, reminders, logs, chats: from a native talk, the window
    /// comes up and the page opens it). Setup opens Settings › Setup & Help, where running it again
    /// is confirmed: a companion never closes the stage mid-conversation.
    func openView(_ view: String) {
        if let panel = PageView(rawValue: view) {
            showTheatre()
            theatre?.send(.open(panel))
            return
        }
        switch view {
        case "guide": showGuide()
        case "setup": showSettings(.setup)
        case "settings": showSettings()
        default:
            guard view.hasPrefix("settings."), let section = SettingsSection(rawValue: String(view.dropFirst("settings.".count))) else { return }
            showSettings(section)
        }
    }

    /// Text a companion put on the clipboard from the page (the theatre forwards it).
    func copyToClipboard(_ data: [String: Any]) {
        nativeTalk.copyToClipboard(data)
    }

    /// A window change a companion made from the page (the theatre forwards it).
    /// The page's `voiceProblem`: her voice went wrong mid-line; to talk.log with where sound goes.
    func voiceProblem(_ message: [String: Any]) {
        voiceRoute.pageReported(message)
    }

    func windowCommand(_ data: [String: Any]) {
        nativeTalk.runMacAction(data)
    }

    func rerunSetup() {
        model.prefs.setupCompleted = false
        model.prefs.setupStep = 0
        theatre?.close()
        settingsWindow?.close()
        setupWindow = nil
        showSetup()
    }

    private func finishSetup() {
        model.prefs.setupCompleted = true
        model.prefs.setupStep = 0
        setupWindow?.close()
        setupWindow = nil
        startServices()
        showTheatre()
        if !model.prefs.guideCompleted { showGuide(after: 1.0) }
    }

    // MARK: Talk and summon

    /// The talk shortcut. With the stage in front, the page talks (it has the mic). Otherwise
    /// the app listens itself, like Siri, and the window stays where it is.
    func talk(to companion: Companion? = nil) {
        guard model.prefs.setupCompleted else { showSetup(); return }
        let pageBusy = model.presence != .idle && !model.nativeTalking
        if !nativeTalk.isActive, theatre?.isFrontAndKey == true || pageBusy {
            if let companion { summon(companion) }
            showTheatre()
            theatre?.send(.talk)
            return
        }
        if let companion { summon(companion, present: false) }
        nativeTalk.toggle(addressing: companion)
    }

    /// Brings her on stage. `present: false` switches without showing the window (a
    /// per-companion shortcut while it's hidden); the page follows when it next looks.
    func summon(_ companion: Companion, present: Bool = true) {
        model.prefs.activeCompanion = companion
        if present {
            showTheatre()
        } else {
            model.onStage = companion
        }
        theatre?.send(.summon(companion))
    }

    func registerShortcuts() {
        var bindings: [(KeyShortcut, () -> Void)] = []
        if model.prefs.talkShortcutEnabled {
            bindings.append((model.prefs.talkShortcut, { [weak self] in self?.talk() }))
        }
        for (companion, shortcut) in model.prefs.companionShortcuts {
            bindings.append((shortcut, { [weak self] in self?.talk(to: companion) }))
        }
        model.refusedShortcuts = HotKeyCenter.shared.register(bindings)
    }

    // MARK: Wake phrases

    private func startWakePhrases() {
        wake.shouldListen = { [weak self] in
            guard let model = self?.model else { return false }
            let debug = WakeListener.forced || WakeListener.testWAV != nil
            let wanted = model.prefs.listenForWakePhrases || debug
            let mic = model.permissions.state(.microphone) == .granted || WakeListener.testWAV != nil
            let allowed = mic && (debug || model.speechPermission == .granted)
            // Paused while native talk or the page has the mic, or she's thinking or speaking.
            let free = !model.nativeTalking && model.presence == .idle
            // Nobody to hear while the screen is locked or asleep; on battery if the owner asked.
            let useful = !model.screenAway && !(model.prefs.wakeOnlyOnPower && model.onBattery)
            // "Mostly type": the voice server can't hear, so waking her would only end in an error.
            let hearing = model.prefs.speechRecognition
            return wanted && allowed && free && useful && hearing && model.prefs.setupCompleted && model.prefs.isEnabled(.microphone)
        }
        wake.onWake = { [weak self] handoff in
            guard let self else { handoff.stop(); return }
            self.woke(handoff)
        }
        observeWake()
        observeWakePhrases()
        // The hub's `wake.<id>` memories, once it's had time to start.
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(8))
            self?.wake.reloadPhrases()
        }
    }

    /// "Hey Yuri": she comes on stage without the window opening and the turn goes on hands-free.
    /// With the stage in front, the page listens instead, as it does for the shortcut.
    private func woke(_ handoff: WakeHandoff) {
        guard model.prefs.setupCompleted, !nativeTalk.isActive else { handoff.stop(); return }
        let companion = handoff.companion
        if theatre?.isFrontAndKey == true {
            handoff.stop()
            summon(companion)
            theatre?.send(.talk)
            return
        }
        summon(companion, present: false)
        nativeTalk.startFromWake(handoff)
    }

    private func observeWake() {
        withObservationTracking {
            _ = wake.shouldListen()
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.wake.refresh()
                self?.observeWake()
            }
        }
        wake.refresh()
    }

    private func observeWakePhrases() {
        withObservationTracking {
            _ = model.profile.wakePhrases
            _ = model.profile.shortNames
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.wake.reloadPhrases()
                self?.observeWakePhrases()
            }
        }
    }

    // MARK: Hub events (reminders, memories waiting)

    private func startHubEvents() {
        hubEvents.onReminder = { [weak self] reminder in self?.reminderAlerts.handle(reminder) }
        // One speaker at a time: the owner picked up the iPhone, so native talk goes quiet here.
        hubEvents.onSpeaker = { [weak self] here, name, seq in self?.nativeTalk.speakerChanged(here: here, name: name, seq: seq) }
        hubEvents.onConnected = { [weak self] in self?.macPresence.hubConnected() }
        hubEvents.start()
        observeScreenForStage()
    }

    /// A locked screen hides the stage: the page leaves reminders to the app until it's back.
    private func observeScreenForStage() {
        withObservationTracking {
            _ = model.screenAway
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.theatre?.syncReminderFlags()
                self?.observeScreenForStage()
            }
        }
    }

    /// The menu bar's "memory waiting for your OK": the window, at Memory › Needs OK.
    func showWaitingMemories() {
        showTheatre()
        theatre?.send(.openWaitingMemories)
    }

    /// "Invite Everyone": the stage opens a roundtable, a chat where all five answer together.
    func inviteEveryone() {
        guard model.prefs.setupCompleted else { showSetup(); return }
        showTheatre()
        theatre?.send(.roundtable)
    }

    // MARK: Services

    func startServices() {
        guard model.prefs.superviseServices else { return }
        Task {
            await model.services.startAll(repo: model.repo)
            await SharedSettings.reconcile(model)
        }
    }

    func restartHub() {
        Task {
            await model.services.restartHub(repo: model.repo)
            theatre?.reload()
        }
    }

    // MARK: Preferences that change the app itself

    private func observePreferences() {
        withObservationTracking {
            _ = model.prefs.appearance
            _ = model.prefs.showInDock
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.applyAppearance()
                // Every surface shares it (the hub's /api/settings); no-op if the hub isn't up.
                if let mode = self?.model.prefs.appearance.rawValue { try? await SharedSettings.update(["appearance": mode]) }
                self?.applyDockPolicy(windowOpen: true)
                self?.observePreferences()
            }
        }
    }

    /// "Talk over her" and "On the Mac's speakers too": the main window's page follows them, for when
    /// the owner talks through the window's own mic (NativeTalk follows them itself).
    private func observeTalkOver() {
        withObservationTracking {
            _ = model.prefs.talkOver
            _ = model.prefs.talkOverSpeakers
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.sendTalkOver()
                self?.observeTalkOver()
            }
        }
    }

    /// Tells the page whether talking over her is on now (`{"type":"talkOver","on":…}`); dropped
    /// while it loads, and sent again once it's ready.
    func sendTalkOver(headphones: Bool? = nil) {
        let prefs = model.prefs
        let on = TalkOverMode.pageAllows(enabled: prefs.talkOver, speakersToo: prefs.talkOverSpeakers,
                                         headphones: headphones ?? AudioOutputWatch.current()?.headphones)
        theatre?.sendNow(json: TalkOverMode.pageCommand(on: on))
    }

    func applyAppearance() {
        NSApp.appearance = switch model.prefs.appearance {
        case .system: nil
        case .light: NSAppearance(named: .aqua)
        case .dark: NSAppearance(named: .darkAqua)
        }
    }

    /// In the Dock while a window is open (or always, if the owner wants); menu bar only otherwise.
    func applyDockPolicy(windowOpen: Bool) {
        let regular = model.prefs.showInDock || windowOpen
        NSApp.setActivationPolicy(regular ? .regular : .accessory)
    }

    func windowsDidClose() {
        let anyVisible = [theatre?.window, setupWindow, settingsWindow].contains { $0?.isVisible == true }
        if !anyVisible && !model.prefs.showInDock { applyDockPolicy(windowOpen: false) }
    }

    // MARK: Menu actions

    @objc func openTheatre(_ sender: Any?) { showTheatre() }
    @objc func openSettings(_ sender: Any?) { showSettings() }
    @objc func openGuide(_ sender: Any?) { showGuide() }
    @objc func talkAction(_ sender: Any?) { talk() }
    @objc func inviteEveryoneAction(_ sender: Any?) { inviteEveryone() }
    @objc func reloadTheatre(_ sender: Any?) { theatre?.reload() }
}

extension Notification.Name {
    /// Something in the hub changed from native UI (a quick reminder or note): the page should reload.
    static let nefarithHubDataChanged = Notification.Name("nefarithHubDataChanged")
}
