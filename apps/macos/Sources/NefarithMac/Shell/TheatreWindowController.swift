import AppKit
import ApplicationServices
import SwiftUI
import WebKit

/// Commands the app sends into the theatre page. The page listens for
/// `nefarith:native` events; see `apps/web/src/nativeBridge.ts`.
/// The page's own panels a companion can open (open_view), as the page names them.
enum PageView: String, CaseIterable {
    case memory, notes, reminders, logs, chats
}

enum TheatreCommand {
    case talk
    case stopTalking
    case summon(Companion)
    /// A turn happened outside the page (native talk): reload the open chat.
    case refresh
    /// A native talk opened one of the page's own panels.
    case open(PageView)
    /// The menu bar's "memory waiting for your OK": Memory, at Needs OK.
    case openWaitingMemories
    /// "Invite Everyone": a roundtable with all five on stage.
    case roundtable
    /// The stage's camera button didn't start camera mode: why, for the page's status line.
    case cameraError(String)

    var json: String {
        switch self {
        case .talk: #"{"type":"talk"}"#
        case .stopTalking: #"{"type":"stop"}"#
        case .summon(let c): #"{"type":"summon","agent":"\#(c.rawValue)"}"#
        case .refresh: #"{"type":"refresh"}"#
        case .open(let view): #"{"type":"open","view":"\#(view.rawValue)"}"#
        case .openWaitingMemories: #"{"type":"open","view":"memory.waiting"}"#
        case .roundtable: #"{"type":"roundtable"}"#
        case .cameraError(let message):
            (try? JSONSerialization.data(withJSONObject: ["type": "cameraError", "message": message]))
                .map { String(decoding: $0, as: UTF8.self) } ?? #"{"type":"cameraError","message":"The camera couldn't be turned on."}"#
        }
    }
}

/// The main window: the web theatre (stage, chat, memory) in a WKWebView, with a native
/// placeholder while the hub starts or if it can't.
@MainActor
final class TheatreWindowController: NSWindowController, NSWindowDelegate {
    private let model: AppModel
    private unowned let actions: AppDelegate
    private let webView: TheatreWebView
    private let bridge: Bridge
    private var pending: [TheatreCommand] = []
    private var loadedURL: URL?
    private let placeholder: NSHostingView<AnyView>
    private var placeholderShown: Bool?
    private let contentController: WKUserContentController
    /// Two-finger swipes that close the page's drawer (left) or Script (right).
    private let swipes = SwipeTracker()
    /// What a swipe may close now, as the page last said.
    private var pageSwipes = SwipeAllowance()
    /// Another app's window covers the theatre all but its edges (`watchCover`).
    private var coveredByWindow = false
    private var coverTimer: Timer?

    init(model: AppModel, actions: AppDelegate) {
        self.model = model
        self.actions = actions

        let config = WKWebViewConfiguration()
        config.mediaTypesRequiringUserActionForPlayback = []
        config.preferences.isElementFullscreenEnabled = true
        Self.allowFullRefreshRate(config.preferences)
        let controller = WKUserContentController()
        contentController = controller
        config.userContentController = controller
        webView = TheatreWebView(frame: .zero, configuration: config)
        #if DEBUG
        webView.isInspectable = true
        #endif
        webView.underPageBackgroundColor = NSColor(Theme.night)
        webView.setValue(false, forKey: "drawsBackground")
        webView.alphaValue = 0

        bridge = Bridge()
        placeholder = NSHostingView(rootView: AnyView(EmptyView()))

        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1180, height: 780),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false)
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.titlebarSeparatorStyle = .none
        window.title = "Nefarith"
        window.backgroundColor = NSColor(Theme.night)
        window.minSize = NSSize(width: 720, height: 520)
        window.isReleasedWhenClosed = false
        window.collectionBehavior.insert(.fullScreenPrimary)
        // Her eyes follow the pointer over the stage without a click first (stageTouch.ts): WKWebView
        // tracks the mouse with its own tracking area, and the window passes mouse-moved events on.
        // The page stops following on pointerleave, blur or hidden, so nothing is tracked outside.
        window.acceptsMouseMovedEvents = true
        window.setFrameAutosaveName("NefarithTheatre")
        if !window.setFrameUsingName("NefarithTheatre") { window.center() }
        super.init(window: window)
        window.delegate = self

        let container = NSView()
        container.wantsLayer = true
        container.layer?.backgroundColor = NSColor(Theme.night).cgColor
        for view in [webView, placeholder] as [NSView] {
            view.translatesAutoresizingMaskIntoConstraints = false
            container.addSubview(view)
            NSLayoutConstraint.activate([
                view.leadingAnchor.constraint(equalTo: container.leadingAnchor),
                view.trailingAnchor.constraint(equalTo: container.trailingAnchor),
                view.topAnchor.constraint(equalTo: container.topAnchor),
                view.bottomAnchor.constraint(equalTo: container.bottomAnchor),
            ])
        }
        window.contentView = container

        controller.add(bridge, name: "nefarith")
        webView.navigationDelegate = bridge
        webView.uiDelegate = bridge
        bridge.owner = self
        installNativeScript()
        showPlaceholder(true)
        observeServices()
        observeReplyBox()
        observeStageModel()
        setUpSwipes()
        for name in [NSApplication.didBecomeActiveNotification, NSApplication.didResignActiveNotification] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.watchCover() }
            }
        }
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    func present() {
        NSApp.activate()
        window?.makeKeyAndOrderFront(nil)
        loadIfReady()
    }

    /// Called each time the page says it's ready (a load or reload): state it should hear at once.
    var onPageReady: (() -> Void)?

    /// A host → page message that's only worth sending as it is now (`nowPlaying`, `audioOutput`):
    /// dropped while the page loads, never queued; `onPageReady` sends the current one instead.
    func sendNow(json: String) {
        guard model.theatreReady else { return }
        webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('nefarith:native', { detail: \(json) }))", completionHandler: nil)
    }

    /// WebKit keeps a page's rendering near 60 a second even on a 120 Hz ProMotion display unless its
    /// "Prefer Page Rendering Updates near 60fps" feature is off, so her stage could never draw faster.
    /// The switch is WebKit's own feature list (as in Safari's Develop › Feature Flags); if a later
    /// macOS drops it, nothing changes and she draws at 60.
    private static func allowFullRefreshRate(_ preferences: WKPreferences) {
        let list = NSSelectorFromString("_features")
        let set = NSSelectorFromString("_setEnabled:forFeature:")
        guard (WKPreferences.self as AnyObject).responds(to: list), preferences.responds(to: set),
              let features = (WKPreferences.self as AnyObject).perform(list)?.takeUnretainedValue() as? [NSObject],
              // `value(forKey:)` on a missing property raises an exception Swift can't catch: ask first.
              let feature = features.first(where: { $0.responds(to: NSSelectorFromString("key")) && $0.value(forKey: "key") as? String == "PreferPageRenderingUpdatesNear60FPSEnabled" })
        else { return }
        typealias SetEnabled = @convention(c) (AnyObject, Selector, Bool, AnyObject) -> Void
        unsafeBitCast(preferences.method(for: set), to: SetEnabled.self)(preferences, set, false, feature)
    }

    func send(_ command: TheatreCommand) {
        guard model.theatreReady else { pending.append(command); return }
        let js = "window.dispatchEvent(new CustomEvent('nefarith:native', { detail: \(command.json) }))"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    /// Runs a script in the page without waiting for it (from async code too, where `await` would hold up the caller).
    private func runScript(_ js: String) {
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    /// Visible and the window you're typing in: the page does the talking.
    var isFrontAndKey: Bool { NSApp.isActive && window?.isVisible == true && window?.isKeyWindow == true }

    /// The stage is on screen (even partly, behind another app, but not covered all but its edges)
    /// and loaded, so a reminder the page says is heard and seen.
    var stageVisible: Bool {
        guard model.theatreReady, !model.screenAway, !NSApp.isHidden, let window, window.isVisible, !window.isMiniaturized else { return false }
        return window.occlusionState.contains(.visible) && !coveredByWindow
    }

    /// macOS calls a window visible while any of it shows, so the theatre behind another app's window
    /// of the same size (rounded corners peek out) kept WebKit drawing her stage at full rate for
    /// nobody: about 40 % of the CPU across the app and WebKit, under 1 % once stopped (16 Dec).
    /// While the app is in the background and the theatre is on screen, every 1.5 s: does one ordinary
    /// window above cover all but its edges? Then the page stops the stage, its last frame staying up
    /// (`covered`), and the app says reminders itself. Once covered it looks every 0.5 s, so she's
    /// back soon after the window over her moves away. A see-through window (a terminal with a
    /// transparent background) still counts as covering: macOS doesn't say whether a window's
    /// content is opaque.
    private func watchCover() {
        let watch = model.theatreReady && !NSApp.isActive && window?.isVisible == true && window?.occlusionState.contains(.visible) == true
        if watch {
            guard coverTimer == nil else { return }
            startCoverTimer()
            checkCover()
        } else {
            coverTimer?.invalidate()
            coverTimer = nil
            setCovered(false)
        }
    }

    private func startCoverTimer() {
        coverTimer?.invalidate()
        let interval = coveredByWindow ? 0.5 : 1.5
        let timer = Timer(timeInterval: interval, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.checkCover() }
        }
        timer.tolerance = interval / 3
        RunLoop.main.add(timer, forMode: .common)
        coverTimer = timer
    }

    private func checkCover() {
        guard let window, window.windowNumber > 0 else { return }
        setCovered(Self.isCovered(CGWindowID(window.windowNumber)))
    }

    /// One ordinary, opaque window above this one covers it, edges aside. Bounds only: no screen
    /// recording, and other apps' titles are never read.
    nonisolated private static func isCovered(_ id: CGWindowID) -> Bool {
        func bounds(_ info: [String: Any]) -> CGRect? {
            (info[kCGWindowBounds as String] as? NSDictionary).flatMap { CGRect(dictionaryRepresentation: $0) }
        }
        guard let own = (CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [[String: Any]])?.first.flatMap(bounds),
              let above = CGWindowListCopyWindowInfo([.optionOnScreenAboveWindow, .excludeDesktopElements], id) as? [[String: Any]]
        else { return false }
        return above.contains { info in
            (info[kCGWindowLayer as String] as? Int) == 0
                && ((info[kCGWindowAlpha as String] as? Double) ?? 1) >= 0.99
                && bounds(info).map { covers($0, own) } == true
        }
    }

    /// How much of the theatre's edges may still show for it to count as covered: rounded corners
    /// and the gaps between tiled windows.
    nonisolated static let coverInset: CGFloat = 24

    nonisolated static func covers(_ above: CGRect, _ own: CGRect) -> Bool {
        above.contains(own.insetBy(dx: coverInset, dy: coverInset))
    }

    private func setCovered(_ on: Bool) {
        guard on != coveredByWindow else { return }
        coveredByWindow = on
        // Look more often while covered, to notice her uncovered quickly.
        if coverTimer != nil { startCoverTimer() }
        if model.theatreReady { runScript("window.dispatchEvent(new CustomEvent('nefarith:native', { detail: { type: 'covered', on: \(on) } }))") }
        syncReminderFlags()
    }

    private var sentOffStage: Bool?
    private var saidReminders: [String] = []

    /// Tells the page whether the app says reminders itself (the stage is out of sight) and which
    /// ones it has said, so she never says one twice (`hostSaysReminder` in nativeBridge.ts).
    func syncReminderFlags(force: Bool = false) {
        let offStage = !stageVisible
        // Load sampling for no-model mode runs only while the stage can be seen.
        model.stageModel.stageOnScreen = !offStage
        guard force || offStage != sentOffStage else { return }
        sentOffStage = offStage
        // A page loading or reloading reads them before its first event: no window for a replay
        // to be said twice.
        installNativeScript()
        guard model.theatreReady else { return }
        let said = (try? JSONSerialization.data(withJSONObject: saidReminders)).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
        let js = "window.__NEFARITH_NATIVE__ && (window.__NEFARITH_NATIVE__.remindersOffStage = \(offStage), window.__NEFARITH_NATIVE__.saidReminders = \(said))"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    /// The app is saying or showing this reminder (`id@firedAt`) itself.
    func reminderSaid(_ key: String) {
        saidReminders.append(key)
        if saidReminders.count > 20 { saidReminders.removeFirst(saidReminders.count - 20) }
        syncReminderFlags(force: true)
    }

    func reload() {
        model.theatreReady = false
        pageSwipes = SwipeAllowance()
        loadedURL = nil
        loadIfReady()
    }

    /// What the page finds on `window.__NEFARITH_NATIVE__` before any of its code runs, rebuilt
    /// whenever the reminder flags change. Until the page says it's ready the stage counts as out
    /// of sight, so the app and the page agree that the app says reminders meanwhile.
    private func installNativeScript() {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev"
        contentController.removeAllUserScripts()
        contentController.addUserScript(WKUserScript(
            source: Self.nativeScript(version: version, ax: AXIsProcessTrusted(), offStage: !stageVisible, said: saidReminders)
                + "\n" + Self.replyBoxScript(model.prefs.replyBoxGlass)
                + "\n" + Self.stageModelScript(model.stageModel.decision),
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    /// Settings › Appearance › Reply box: how solid the glass behind her replies is. Set on the
    /// page's root as CSS variables, so it applies before the first paint and live as the slider
    /// moves. Thinner glass gets a soft shadow under the words so they still read over her.
    nonisolated static func replyBoxScript(_ glass: Double) -> String {
        let value = Preferences.clampedGlass(glass)
        let percent = Int((value * 100).rounded())
        // Fades in as the glass thins below the page's own 60 %; none at 60 % and above.
        let shadow = max(0, min(1, (Preferences.replyBoxGlassDefault - value) / 0.2))
        let shadowCSS = shadow > 0 ? "0 1px 3px rgb(0 0 0 / \(String(format: "%.2f", 0.55 * shadow)))" : "none"
        return """
        (function () { var s = document.documentElement.style; s.setProperty("--dialogue-glass", "\(percent)%"); s.setProperty("--dialogue-text-shadow", "\(shadowCSS)"); })();
        """
    }

    /// Applies the reply box setting to the open page, and to any page loaded later.
    private func observeReplyBox() {
        withObservationTracking {
            _ = model.prefs.replyBoxGlass
        } onChange: { [weak self] in
            Task { @MainActor in
                guard let self else { return }
                self.installNativeScript()
                self.runScript(Self.replyBoxScript(self.model.prefs.replyBoxGlass))
                self.observeReplyBox()
            }
        }
    }

    /// Her 2D model shown or not (Settings › Appearance, or hidden while the Mac is busy): kept on
    /// `__NEFARITH_NATIVE__.stageModel` for a page that loads later, and sent as a `stageModel` event.
    nonisolated static func stageModelScript(_ decision: StageModelDecision) -> String {
        """
        (function () { var m = \(decision.json); if (window.__NEFARITH_NATIVE__) window.__NEFARITH_NATIVE__.stageModel = m; window.dispatchEvent(new CustomEvent("nefarith:native", { detail: m })); })();
        """
    }

    /// Tells the page each time the model's state changes.
    private func observeStageModel() {
        withObservationTracking {
            _ = model.stageModel.decision
        } onChange: { [weak self] in
            Task { @MainActor in
                guard let self else { return }
                self.installNativeScript()
                if self.model.theatreReady {
                    self.runScript(Self.stageModelScript(self.model.stageModel.decision))
                }
                self.observeStageModel()
            }
        }
    }

    nonisolated static func nativeScript(version: String, ax: Bool, offStage: Bool, said: [String]) -> String {
        let saidJSON = (try? JSONSerialization.data(withJSONObject: said)).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
        let versionJSON = (try? JSONSerialization.data(withJSONObject: [version])).map { String(decoding: $0, as: UTF8.self).dropFirst().dropLast() }.map(String.init) ?? "\"dev\""
        return """
        window.__NEFARITH_NATIVE__ = { platform: "macos", version: \(versionJSON), ax: \(ax), results: true, remindersOffStage: \(offStage), saidReminders: \(saidJSON) };
        document.documentElement.dataset.native = "macos";
        """
    }

    private func retry() {
        if model.services.hub.isUp { reload() } else { actions.startServices() }
    }

    // MARK: Loading

    private func observeServices() {
        withObservationTracking {
            _ = model.services.hub
            _ = model.services.theatreURL
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.loadIfReady()
                self?.observeServices()
            }
        }
    }

    private func loadIfReady() {
        let hubUp = model.services.hub.isUp
        if !hubUp {
            showPlaceholder(true)
            return
        }
        let url = model.services.theatreURL
        guard loadedURL != url else { return }
        loadedURL = url
        bridge.theatre = url
        model.theatreReady = false
        pageSwipes = SwipeAllowance()
        syncReminderFlags(force: true)
        // The page's own requests (fetch, the event stream, audio, Live2D files) carry this launch's
        // secret as an HttpOnly cookie, set before the page loads (LaunchSecrets.swift).
        let store = webView.configuration.websiteDataStore.httpCookieStore
        Task { @MainActor [weak self] in
            if let cookie = LaunchSecrets.cookie(for: url) { await store.setCookie(cookie) }
            guard let self, self.loadedURL == url else { return }
            self.webView.load(URLRequest(url: url))
        }
    }

    fileprivate func didFinishLoading() {
        showPlaceholder(false)
        NSAnimationContext.runAnimationGroup { ctx in
            ctx.duration = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : 0.25
            webView.animator().alphaValue = 1
        }
    }

    fileprivate func didFailLoading() {
        loadedURL = nil
        webView.alphaValue = 0
        showPlaceholder(true)
    }

    /// The placeholder's mark animates, and a hidden SwiftUI view keeps ticking: take it out
    /// of the tree once the stage is up so the closed app costs nothing.
    private func showPlaceholder(_ visible: Bool) {
        guard placeholderShown != visible else { return }
        placeholderShown = visible
        placeholder.isHidden = !visible
        placeholder.rootView = visible
            ? AnyView(TheatrePlaceholder(onRetry: { [weak self] in self?.retry() }).environment(model))
            : AnyView(EmptyView())
    }

    fileprivate func handle(_ message: [String: Any]) {
        switch message["type"] as? String {
        case "ready":
            model.theatreReady = true
            refreshAccessibility()
            // A new page starts uncovered: check again from scratch.
            coveredByWindow = false
            coverTimer?.invalidate()
            coverTimer = nil
            watchCover()
            syncReminderFlags(force: true)
            let queued = pending
            pending.removeAll()
            queued.forEach(send)
            onPageReady?()
        case "presence" where model.nativeTalking, "level" where model.nativeTalking:
            // A native talk owns presence until it ends; the hidden page reports stale state.
            break
        case "presence":
            if let raw = message["phase"] as? String, let phase = PresencePhase(rawValue: raw) {
                model.presence = phase
                if phase != .listening { model.micLevel = 0 }
            }
            if let agent = (message["agent"] as? String).flatMap(Companion.init(rawValue:)) { model.onStage = agent }
        case "level":
            if let value = message["value"] as? Double { model.micLevel = value }
        case "drag":
            // The press that started this is still held: hand it to the window to move.
            if let down = webView.lastMouseDown, Date().timeIntervalSince(webView.lastMouseDownAt) < 0.5 {
                window?.performDrag(with: down)
            }
        case "zoom":
            window?.performZoom(nil)
        case "swipes":
            pageSwipes = Self.swipeAllowance(message)
        case "open":
            // A companion opened one of the app's own screens (the hub's open_view tool).
            if let view = message["view"] as? String { actions.openView(view) }
        case "clipboard":
            // A draft she made (the hub's clipboard action, passed on by the page): text only.
            actions.copyToClipboard(message)
        case "turn":
            // The owner sent a message from the stage: a screen or camera picture may follow (MacCapture).
            model.turnSentAt = Date()
        case "cameraMode":
            // The stage's camera button: only this app may start camera mode (apps/hub/camera-mode.ts).
            let on = message["on"] as? Bool ?? false
            let prefs = model.prefs
            if on, let problem = CameraModeRules.buttonProblem(lookCamera: prefs.lookCamera, capabilityOn: prefs.isEnabled(.camera)) {
                send(.cameraError(problem))
                break
            }
            Task { @MainActor [weak self] in
                if let problem = await CameraModeClient.set(on, reason: on ? nil : .owner) { self?.send(.cameraError(problem)) }
            }
        case "openApp", "window", "arrange", "system":
            // An app opened, a window changed, or several arranged on the Mac (open_app, control_window,
            // arrange_windows, or a command the hub read): only names come in; the result goes back to the hub.
            actions.windowCommand(message)
        case "voiceProblem":
            // Her voice went wrong mid-line (voiceOutput.ts): talk.log says why, and where sound goes.
            actions.voiceProblem(message)
        case "stageModel":
            // The stage's Show, under her mark while the Mac is busy: show her model anyway.
            if message["show"] as? Bool == true, model.stageModel.autoHidden { model.stageModel.showAnyway = true }
        case "thread":
            if let id = message["id"] as? String, !id.isEmpty { model.openThreadID = id }
        case "stage":
            if let agent = (message["agent"] as? String).flatMap(Companion.init(rawValue:)) {
                model.onStage = agent
                model.prefs.activeCompanion = agent
            }
        default:
            break
        }
    }

    // MARK: Downloads

    /// A Save sheet for a file the page downloads (Logs › Export CSV). WKDownload won't write over a
    /// file, so one the owner chose to replace is moved to the Trash first.
    fileprivate func chooseDownloadDestination(_ suggested: String, completion: @escaping @MainActor (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggested.isEmpty ? "download" : suggested
        panel.canCreateDirectories = true
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        if suggested.lowercased().hasSuffix(".csv") { panel.allowedContentTypes = [.commaSeparatedText] }
        let finish: @MainActor (NSApplication.ModalResponse) -> Void = { [weak self] response in
            guard response == .OK, let url = panel.url else { return completion(nil) }
            // Only the one file being replaced goes, and only once the owner has said to replace it.
            if FileManager.default.fileExists(atPath: url.path) {
                do {
                    try FileManager.default.trashItem(at: url, resultingItemURL: nil)
                } catch {
                    completion(nil)
                    self?.showDownloadProblem(
                        "Couldn't replace \(url.lastPathComponent)",
                        detail: "The old file couldn't be moved to the Trash, so nothing was saved. Pick another name or folder and try again."
                    )
                    return
                }
            }
            completion(url)
        }
        if let window, window.isVisible {
            panel.beginSheetModal(for: window) { response in MainActor.assumeIsolated { finish(response) } }
        } else {
            finish(panel.runModal())
        }
    }

    /// Tells the owner a download didn't save: a sheet on the stage window when it's on screen.
    fileprivate func showDownloadProblem(_ message: String, detail: String) {
        // After the Save sheet has gone, so the two never clash.
        DispatchQueue.main.async { [weak self] in
            MainActor.assumeIsolated {
                let alert = NSAlert()
                alert.alertStyle = .warning
                alert.messageText = message
                alert.informativeText = detail
                alert.addButton(withTitle: "OK")
                if let window = self?.window, window.isVisible, window.attachedSheet == nil {
                    alert.beginSheetModal(for: window, completionHandler: nil)
                } else {
                    alert.runModal()
                }
            }
        }
    }

    // MARK: Swipes

    /// The drawer leaves to the left and the Script to the right, so each closes with a swipe that
    /// way, following the fingers. The page says what's open and whether the pointer is over
    /// something that scrolls sideways; with nothing open no swipe is taken, so scrolling and the
    /// stage behave as before. WebKit's own back/forward swipe stays off: the page is one app.
    private func setUpSwipes() {
        swipes.allowance = { [weak self] _ in
            guard let self, self.window?.attachedSheet == nil else { return SwipeAllowance() }
            return self.pageSwipes
        }
        swipes.changed = { [weak self] direction, progress in self?.sendSwipe(direction, progress: progress, end: nil) }
        swipes.ended = { [weak self] direction, completed in
            self?.sendSwipe(direction, progress: completed ? 1 : 0, end: completed ? "closed" : "open")
        }
        webView.swipes = swipes
        webView.discreteSwipe = { [weak self] direction in self?.sendSwipe(direction, progress: 1, end: "closed") }
    }

    private func sendSwipe(_ direction: SwipeDirection, progress: CGFloat, end: String?) {
        guard model.theatreReady else { return }
        let js = "window.dispatchEvent(new CustomEvent('nefarith:native', { detail: \(Self.swipeJSON(direction, progress: progress, end: end)) }))"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    /// `{type:"swipe", target, amount, end?}`: the drawer for a swipe left, the Script for a swipe right.
    nonisolated static func swipeJSON(_ direction: SwipeDirection, progress: CGFloat, end: String?) -> String {
        let target = direction == .left ? "drawer" : "script"
        let amount = (min(max(progress, 0), 1) * 1000).rounded() / 1000
        let tail = end.map { #","end":"\#($0)""# } ?? ""
        return #"{"type":"swipe","target":"\#(target)","amount":\#(amount)\#(tail)}"#
    }

    /// The page's `{type:"swipes", drawer, script, hscroll}`.
    nonisolated static func swipeAllowance(_ message: [String: Any]) -> SwipeAllowance {
        SwipeAllowance(right: message["script"] as? Bool == true, left: message["drawer"] as? Bool == true, blocked: message["hscroll"] as? Bool == true)
    }

    // MARK: Window

    func windowDidBecomeKey(_ notification: Notification) {
        refreshAccessibility()
    }

    func windowDidChangeOcclusionState(_ notification: Notification) {
        watchCover()
        syncReminderFlags()
    }

    /// Tells the page whether window changes are allowed (sent with each turn as `x-nef-ax`).
    private func refreshAccessibility() {
        guard model.theatreReady else { return }
        let js = "window.__NEFARITH_NATIVE__ && (window.__NEFARITH_NATIVE__.ax = \(AXIsProcessTrusted()))"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        // Keep the page alive; closing just hides the window.
        sender.orderOut(nil)
        actions.windowsDidClose()
        syncReminderFlags()
        return false
    }

    /// WebKit delegates; kept separate so the controller isn't retained by WebKit.
    private final class Bridge: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
        weak var owner: TheatreWindowController?
        /// The page the stage loads (the hub, or Vite in development): the only origin that may use the mic
        /// and camera or replace the stage in place. Another server on this Mac is just another site.
        var theatre: URL?

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let body = message.body as? [String: Any] else { return }
            MainActor.assumeIsolated { owner?.handle(body) }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            MainActor.assumeIsolated { owner?.didFinishLoading() }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            MainActor.assumeIsolated { owner?.didFailLoading() }
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            MainActor.assumeIsolated { owner?.reload() }
        }

        /// The page may use the mic and camera only when it's the stage's own page (exact scheme, host and port).
        func webView(
            _ webView: WKWebView,
            requestMediaCapturePermissionFor origin: WKSecurityOrigin,
            initiatedByFrame frame: WKFrameInfo,
            type: WKMediaCaptureType,
            decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void
        ) {
            let ours = theatre.map { Self.sameOrigin(scheme: origin.protocol, host: origin.host, port: origin.port, as: $0) } ?? false
            decisionHandler(ours && frame.isMainFrame ? .grant : .deny)
        }

        /// Links to anywhere else open in the default browser.
        func webView(
            _ webView: WKWebView,
            decidePolicyFor action: WKNavigationAction,
            decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
        ) {
            // A link the page marks `download` (the Logs' Export CSV) saves a file instead of leaving the page.
            if action.shouldPerformDownload {
                decisionHandler(.download)
                return
            }
            // Only the stage's own page loads in place; any other http address (another local port included) opens in the browser.
            if let url = action.request.url, url.scheme?.hasPrefix("http") == true, !(theatre.map { Self.sameOrigin(url, as: $0) } ?? false) {
                NSWorkspace.shared.open(url)
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }

        /// A response the hub sends as an attachment (the usage CSV) is saved, never shown in place of the stage.
        func webView(
            _ webView: WKWebView,
            decidePolicyFor response: WKNavigationResponse,
            decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void
        ) {
            let http = response.response as? HTTPURLResponse
            let disposition = http?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
            let isFile = disposition.lowercased().hasPrefix("attachment") || Self.isExport(response.response.url)
            // The hub's error (JSON) is never saved as the file, nor shown in place of the stage.
            if isFile, let status = http?.statusCode, status >= 400 {
                decisionHandler(.cancel)
                MainActor.assumeIsolated { owner?.showDownloadProblem(Self.exportFailedTitle, detail: Self.hubProblem(status)) }
                return
            }
            decisionHandler(isFile ? .download : .allow)
        }

        static let exportFailedTitle = "The export didn't save"

        static func hubProblem(_ status: Int) -> String {
            "Nefarith couldn't make the file (\(status)). Check it's running, then try Export CSV again."
        }

        /// The Logs' CSV export, which a `download` link fetches without a response check of its own.
        static func isExport(_ url: URL?) -> Bool {
            url?.path.hasSuffix(".csv") == true
        }

        /// Downloads refused a destination (Save sheet closed, or a problem already shown).
        private var refused = Set<ObjectIdentifier>()

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            download.delegate = self
        }

        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            download.delegate = self
        }

        /// Where to save it: the owner picks, in a Save sheet on the stage window.
        func download(
            _ download: WKDownload,
            decideDestinationUsing response: URLResponse,
            suggestedFilename: String,
            completionHandler: @escaping @MainActor (URL?) -> Void
        ) {
            // A download given no place to save has been cancelled or explained already: its failure stays quiet.
            let id = ObjectIdentifier(download)
            let completionHandler: @MainActor (URL?) -> Void = { [weak self] url in
                if url == nil { self?.refused.insert(id) }
                completionHandler(url)
            }
            MainActor.assumeIsolated {
                guard let owner else { return completionHandler(nil) }
                // A download the page started from a link skips the navigation-response check: an error
                // from the hub stops here instead of asking where to save it.
                if let status = (response as? HTTPURLResponse)?.statusCode, status >= 400 {
                    completionHandler(nil)
                    owner.showDownloadProblem(Self.exportFailedTitle, detail: Self.hubProblem(status))
                    return
                }
                owner.chooseDownloadDestination(suggestedFilename, completion: completionHandler)
            }
        }

        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            NSLog("Nefarith: download failed: \(error.localizedDescription)")
            if refused.remove(ObjectIdentifier(download)) != nil { return }
            // Cancelled is the owner closing the Save sheet, or a refusal above that has said why already.
            let nsError = error as NSError
            if nsError.domain == NSURLErrorDomain, nsError.code == NSURLErrorCancelled { return }
            MainActor.assumeIsolated {
                owner?.showDownloadProblem(Self.exportFailedTitle, detail: "\(error.localizedDescription) Try Export CSV again.")
            }
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = action.request.url { NSWorkspace.shared.open(url) }
            return nil
        }

        static func sameOrigin(_ url: URL, as theatre: URL) -> Bool { TheatreOrigin.same(url, as: theatre) }

        static func sameOrigin(scheme: String, host: String, port: Int, as theatre: URL) -> Bool {
            TheatreOrigin.same(scheme: scheme, host: host, port: port, as: theatre)
        }
    }
}

/// The stage's own page, by exact origin: what may use the mic and camera and load in place.
enum TheatreOrigin {
    /// Same scheme, host and port as the stage's page (a missing port is the scheme's default).
    nonisolated static func same(_ url: URL, as theatre: URL) -> Bool {
        same(scheme: url.scheme ?? "", host: url.host() ?? "", port: url.port ?? 0, as: theatre)
    }

    nonisolated static func same(scheme: String, host: String, port: Int, as theatre: URL) -> Bool {
        func normal(_ scheme: String, _ port: Int) -> Int { port != 0 ? port : (scheme == "https" ? 443 : 80) }
        let wanted = (theatre.scheme ?? "").lowercased()
        return scheme.lowercased() == wanted
            && host.lowercased() == (theatre.host() ?? "").lowercased()
            && normal(scheme.lowercased(), port) == normal(wanted, theatre.port ?? 0)
    }
}

/// What the window shows until the stage loads: starting up, or what went wrong.
private struct TheatrePlaceholder: View {
    @Environment(AppModel.self) private var model
    let onRetry: () -> Void

    var body: some View {
        ZStack {
            Theme.night.ignoresSafeArea()
            VStack(spacing: Theme.Space.l) {
                ListeningAnimation(companion: model.prefs.activeCompanion, phase: failure == nil ? .thinking : .idle)
                    .frame(width: 72, height: 72)
                VStack(spacing: Theme.Space.s) {
                    Text(failure == nil ? "Getting the house ready…" : "The stage couldn't open")
                        .font(.title2.weight(.semibold))
                        .foregroundStyle(Theme.moon)
                    Text(failure ?? "Starting the hub and voices.")
                        .font(.callout)
                        .foregroundStyle(Theme.moonDim)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: 380)
                }
                if failure != nil {
                    HStack(spacing: Theme.Space.m) {
                        Button("Try Again", action: onRetry).keyboardShortcut(.defaultAction)
                        Button("Show Logs") { NSWorkspace.shared.open(ManagedProcess.logsDirectory) }
                    }
                    .controlSize(.large)
                } else {
                    ProgressView().controlSize(.small).tint(Theme.moonDim)
                }
            }
            .padding(Theme.Space.xxl)
        }
        .environment(\.colorScheme, .dark)
    }

    private var failure: String? {
        switch model.services.hub {
        case .failed(let why): why
        case .stopped where !model.prefs.superviseServices: "Start the hub with npm run dev, or let Nefarith start it in Settings → General."
        default: nil
        }
    }
}

/// Remembers the last mouse-down, so a drag the page asks for can start from it, and gives
/// sideways swipes to the theatre's swipe tracker before WebKit scrolls with them.
final class TheatreWebView: WKWebView {
    private(set) var lastMouseDown: NSEvent?
    private(set) var lastMouseDownAt = Date.distantPast
    var swipes: SwipeTracker?
    /// A three-finger swipe ("Swipe between pages" set to three fingers) the tracker allowed.
    var discreteSwipe: ((SwipeDirection) -> Void)?

    override func scrollWheel(with event: NSEvent) {
        if swipes?.scrollWheel(event) == true { return }
        super.scrollWheel(with: event)
    }

    override func swipe(with event: NSEvent) {
        if let direction = swipes?.swipe(event) {
            discreteSwipe?(direction)
            return
        }
        super.swipe(with: event)
    }

    override func mouseDown(with event: NSEvent) {
        lastMouseDown = event
        lastMouseDownAt = Date()
        super.mouseDown(with: event)
    }
}
