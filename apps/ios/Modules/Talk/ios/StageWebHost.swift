import Foundation
import TalkCore
import UIKit
import WebKit

/// The UIKit side of `StageView`: a transparent web view showing the hub's stage page.
///
/// The page loads when the view first reaches a window and stays loaded; WebKit stops its
/// frames while the view is off screen or the app is in the background. While she speaks a
/// 25 Hz timer hands the page what the player played (`MouthBus`) as 16 kHz PCM.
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
            self?.updateMouth()
        })
        observers.append(center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self else { return }
            self.active = true
            if self.failed { self.reload() }
            self.updateMouth()
        })
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    deinit {
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        mouthTimer?.invalidate()
        retryTimer?.invalidate()
        files.cancelAll()
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "nefStage")
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        webView?.frame = bounds
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil, webView == nil { makeWebView() }
        if window != nil, failed { reload() }
        updateMouth()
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
        // WebKit dropped the page (memory pressure in the background): load it again.
        NSLog("[nef] stage web content process ended; reloading")
        reload()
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
