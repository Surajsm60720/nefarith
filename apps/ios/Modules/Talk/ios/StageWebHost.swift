import Foundation
import TalkCore
import UIKit
import WebKit

/// The UIKit side of `StageView`: a transparent web view showing the hub's stage page.
///
/// The page loads when the view reaches a window. WebKit stops its frames while the view is off
/// screen or the app is in the background, but the page's memory stays (WebContent, GPU and
/// Networking processes, about 230 MB in the simulator; the WebContent part, about 110 MB, ends
/// once the web view is gone). So the web view is let go 25 s into the background (the app is
/// suspended soon after, so it holds a background task that long) or 5 minutes after the view
/// leaves its window (another tab, a screen pushed over Home), and it loads again, from the files
/// on disk, when she's back on screen. Starting WebKit again isn't free (the simulator takes
/// seconds), so a quick look at another tab keeps her loaded. While she
/// speaks a 25 Hz timer hands the page what the player played (`MouthBus`) as 16 kHz PCM.
final class StageWebHost: UIView, WKNavigationDelegate, WKScriptMessageHandler {
    struct State: Equatable {
        var agentId = "nef"
        var emotion = "default"
        var activity = "idle"
        var mood: String?
    }

    var state = State() {
        didSet { if state != oldValue { stateChanged(from: oldValue) } }
    }

    var fps: Double = 30

    /// (status, detail): loading, ready, missing, error, unreachable, unauthorized.
    var onStatus: ((String, String) -> Void)?

    private var webView: WKWebView?
    private let files = StageFiles()
    private var booted = false
    private var failed = false
    private var shown = false
    private var mouthTimer: Timer?
    private var retryTimer: Timer?
    /// Failed loads in a row: the next try waits 3 s, 6 s, 12 s, then 20 s.
    private var retries = 0
    private var observers: [any NSObjectProtocol] = []
    private var active = UIApplication.shared.applicationState != .background
    /// Away this long, the web view is let go (see above).
    static let releaseOffScreen: TimeInterval = 300
    static let releaseInBackground: TimeInterval = 25
    private var releaseTimer: Timer?
    private var releaseTask: UIBackgroundTaskIdentifier = .invalid
    private var releaseTimerInBackground = false
    private var visible: Bool { window != nil && active }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isOpaque = false
        clipsToBounds = true
        files.onTrouble = { [weak self] trouble in
            if trouble == "unauthorized" { self?.report("unauthorized", "The hub refused this phone") }
        }
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            self?.active = false
            self?.visibilityChanged()
        })
        observers.append(center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            self?.active = true
            self?.visibilityChanged()
        })
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    deinit {
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        mouthTimer?.invalidate()
        retryTimer?.invalidate()
        releaseTimer?.invalidate()
        if releaseTask != .invalid { UIApplication.shared.endBackgroundTask(releaseTask) }
        files.cancelAll()
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "nefStage")
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        webView?.frame = bounds
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        visibilityChanged()
    }

    /// On screen and in front: the page (made again if it was let go). Away: let it go later.
    private func visibilityChanged() {
        defer { updateMouth() }
        // Already counting down for this kind of away (another tab, or the background): keep it.
        if !visible, releaseTimer != nil, releaseTimerInBackground == !active { return }
        releaseTimer?.invalidate()
        releaseTimer = nil
        if visible {
            endReleaseTask()
            if webView == nil { makeWebView() } else if failed { reload() }
        } else if webView != nil {
            releaseTimerInBackground = !active
            if !active, releaseTask == .invalid {
                // Out of time before the timer: let it go now rather than keep it suspended.
                releaseTask = UIApplication.shared.beginBackgroundTask(withName: "nef.stage.release") { [weak self] in
                    self?.releaseWebView()
                    self?.endReleaseTask()
                }
            }
            let timer = Timer(timeInterval: active ? Self.releaseOffScreen : Self.releaseInBackground, repeats: false) { [weak self] _ in
                guard let self else { return }
                self.releaseTimer = nil
                if !self.visible { self.releaseWebView() }
                self.endReleaseTask()
            }
            RunLoop.main.add(timer, forMode: .common)
            releaseTimer = timer
        }
    }

    private func endReleaseTask() {
        guard releaseTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(releaseTask)
        releaseTask = .invalid
    }

    /// Drops the page and its WebKit processes; `makeWebView` brings her back.
    private func releaseWebView() {
        guard let webView else { return }
        NSLog("[nef] stage released while away")
        retryTimer?.invalidate()
        retryTimer = nil
        files.cancelAll()
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "nefStage")
        webView.removeFromSuperview()
        self.webView = nil
        booted = false
        failed = false
        shown = false
        retries = 0
    }

    // MARK: Web view

    private func makeWebView() {
        let config = WKWebViewConfiguration()
        // Nothing kept between launches but our own file cache: no cookies, no web storage.
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(files, forURLScheme: StageFiles.scheme)
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.suppressesIncrementalRendering = true
        config.userContentController.add(WeakMessageHandler(self), name: "nefStage")
        // Tells the page the app plays her touch lines itself (`touchClip` below).
        // `touchTest` only for the simulator check (`-NefTouchTest`): the page's test hook exists only then.
        let touchTest = UserDefaults.standard.integer(forKey: "NefTouchTest") > 0 ? ", touchTest: 1" : ""
        config.userContentController.addUserScript(WKUserScript(source: "window.nefNative = { touchAudio: 1\(touchTest) };", injectionTime: .atDocumentStart, forMainFrameOnly: true))

        let web = WKWebView(frame: bounds, configuration: config)
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.isScrollEnabled = false
        web.scrollView.bounces = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.pinchGestureRecognizer?.isEnabled = false
        web.allowsLinkPreview = false
        web.navigationDelegate = self
        web.alpha = 0
        // Her figure is decoration for VoiceOver; the screen says who is on stage.
        web.accessibilityElementsHidden = true
        #if DEBUG
        if #available(iOS 16.4, *) { web.isInspectable = true }
        #endif
        addSubview(web)
        webView = web
        reload()
    }

    private func reload() {
        guard let webView else { return }
        booted = false
        failed = false
        retryTimer?.invalidate()
        retryTimer = nil
        var parts = URLComponents()
        parts.scheme = StageFiles.scheme
        parts.host = StageFiles.host
        parts.path = "/stage.html"
        parts.queryItems = [
            URLQueryItem(name: "fps", value: String(Int(fps.rounded()))),
            URLQueryItem(name: "agent", value: state.agentId),
            URLQueryItem(name: "edge", value: "none"),
        ]
        guard let url = parts.url else { return }
        report("loading", url.absoluteString)
        webView.load(URLRequest(url: url))
    }

    private func loadFailed(_ error: Error) {
        if (error as? URLError)?.code == .cancelled || (error as NSError).code == NSURLErrorCancelled { return }
        failed = true
        booted = false
        hide()
        report("unreachable", error.localizedDescription)
        // Try again soon while she's on screen, so she appears shortly after the hub comes
        // back; the app coming forward also retries.
        retryTimer?.invalidate()
        let wait = min(20, 3 * pow(2, Double(min(retries, 3))))
        retries += 1
        retryTimer = Timer.scheduledTimer(withTimeInterval: wait, repeats: false) { [weak self] _ in
            guard let self, self.window != nil, self.active, self.failed else { return }
            self.reload()
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        loadFailed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        loadFailed(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // WebKit dropped the page (memory pressure in the background). Load it again only while
        // she's on screen; away, let it go, so the memory iOS just took back stays free.
        NSLog("[nef] stage web content process ended")
        // Her dead page never shows (a blank page can paint white): hidden until the reload boots.
        hide()
        if visible { reload() } else { releaseWebView() }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        // The stage never navigates anywhere else.
        decisionHandler(action.request.url?.scheme == StageFiles.scheme ? .allow : .cancel)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "boot":
            NSLog("[nef] stage page booted (%.0f×%.0f)", bounds.width, bounds.height)
            booted = true
            retries = 0
            push()
            show()
            startTouchTest()
        case "status":
            let status = body["status"] as? String ?? ""
            report(status, body["detail"] as? String ?? "")
            // She's on screen: the lists' faces are checked (once a launch) now that the files are here.
            if status == "ready" { FaceMaker.shared.stageShown() }
        case "touchClip":
            // Her touch line's voice: played by the app (TalkEngine), and the page told when it's over.
            let url = body["url"] as? String ?? ""
            let agentId = body["agentId"] as? String ?? state.agentId
            let line = body["line"] as? String ?? ""
            let id = (body["id"] as? NSNumber)?.intValue ?? 0
            TalkEngine.shared.sayTouch(path: url, agentId: agentId, line: line) { [weak self] played in
                self?.webView?.evaluateJavaScript("window.nefStage && window.nefStage.touchDone && window.nefStage.touchDone(\(id), \(played))", completionHandler: nil)
            }
        case "touchResult":
            // What became of a touch line the page handled itself: to the hub's log (this page can only GET there).
            TalkEngine.shared.reportTouch(
                clip: body["clip"] as? String,
                outcome: body["outcome"] as? String ?? "failed",
                reason: body["reason"] as? String,
                via: "page",
                ms: (body["ms"] as? NSNumber)?.intValue)
        default:
            break
        }
    }

    /// Simulator check: `-NefTouchTest <n>` touches her n times through the page's own touch path, once a
    /// launch, a few seconds after the stage first loads (tools/checks/touch-voice.mjs counts the results).
    private static var touchTestRan = false
    private func startTouchTest() {
        let count = UserDefaults.standard.integer(forKey: "NefTouchTest")
        guard count > 0, !Self.touchTestRan else { return }
        Self.touchTestRan = true
        let gap = max(200, UserDefaults.standard.integer(forKey: "NefTouchTestGapMs"))
        let delay = Double(max(0, UserDefaults.standard.integer(forKey: "NefTouchTestDelay")))
        // Where in the cycle of companions and kinds to begin, so short runs still cover them all.
        let start = max(0, UserDefaults.standard.integer(forKey: "NefTouchTestStart"))
        DispatchQueue.main.asyncAfter(deadline: .now() + (delay > 0 ? delay : 8)) { [weak self] in
            NSLog("[nef] touch test: %d touches", count)
            self?.webView?.evaluateJavaScript("window.nefTouchTest && window.nefTouchTest(\(count), \(gap), \(start)); true", completionHandler: nil)
        }
    }

    private func show() {
        guard let webView, !shown else { return }
        shown = true
        if UIAccessibility.isReduceMotionEnabled {
            webView.alpha = 1
        } else {
            UIView.animate(withDuration: 0.35) { webView.alpha = 1 }
        }
    }

    private func hide() {
        shown = false
        webView?.alpha = 0
    }

    private func report(_ status: String, _ detail: String) {
        NSLog("[nef] stage %@: %@", status, detail)
        onStatus?(status, detail)
    }

    // MARK: State

    private func stateChanged(from old: State) {
        push()
        if old.activity != state.activity { updateMouth() }
    }

    /// Sends the whole state; the page ignores what didn't change.
    private func push() {
        guard booted, let webView else { return }
        var payload: [String: Any] = ["agentId": state.agentId, "emotion": state.emotion, "activity": state.activity]
        if let mood = state.mood, let data = mood.data(using: .utf8), let object = try? JSONSerialization.jsonObject(with: data) {
            payload["mood"] = object
        }
        guard let json = try? JSONSerialization.data(withJSONObject: payload), let text = String(data: json, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.nefStage && window.nefStage.set(\(text))", completionHandler: nil)
    }

    // MARK: Lip sync

    private func updateMouth() {
        let wanted = state.activity == "speaking" && window != nil && active
        if wanted, mouthTimer == nil {
            let timer = Timer(timeInterval: 0.04, repeats: true) { [weak self] _ in self?.feedMouth() }
            timer.tolerance = 0.005
            RunLoop.main.add(timer, forMode: .common)
            mouthTimer = timer
        } else if !wanted, let timer = mouthTimer {
            timer.invalidate()
            mouthTimer = nil
            MouthBus.shared.clear()
        }
    }

    private func feedMouth() {
        let samples = MouthBus.shared.drain()
        guard booted, !samples.isEmpty, let webView else { return }
        var data = Data(count: samples.count * 2)
        data.withUnsafeMutableBytes { raw in
            let out = raw.bindMemory(to: Int16.self)
            for (i, sample) in samples.enumerated() {
                out[i] = Int16(max(-1, min(1, sample)) * 32_767).littleEndian
            }
        }
        webView.evaluateJavaScript("window.nefStage && window.nefStage.feed('\(data.base64EncodedString())')", completionHandler: nil)
    }
}

/// The content controller keeps its handlers strongly; this keeps the stage from never going away.
private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?

    init(_ target: WKScriptMessageHandler) {
        self.target = target
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}
