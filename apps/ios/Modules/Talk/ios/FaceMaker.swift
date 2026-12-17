import Foundation
import UIKit
import WebKit

/// Her face for the lists (Chats, the chat header, the stage pill, Nicknames…), made on this
/// phone from the model files the stage already downloads, and kept in
/// Application Support/Faces/<agentId>.png.
///
/// The model art is licensed: it's never in the repository or the app, so neither are the
/// faces. Once per launch, a few seconds after the stage first shows her, this asks the hub for
/// each companion's model file tag (a HEAD request, a few bytes) and makes the faces that are
/// missing or whose model changed: one at a time, each in a small web view of its own
/// (`stage.html?portrait=1`, the same page and file cache as the stage), let go as soon as the
/// PNG comes back. Nothing runs after that, and the colour mark shows until a face exists.
/// Each face also gets a small copy in the App Group for the Live Activity (`IslandFaces`).
@MainActor
final class FaceMaker: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    static let shared = FaceMaker()

    /// Bump when the page frames faces differently, so they're made again.
    private static let format = 1
    private static let size = 192
    /// A face that doesn't come back by then is skipped until the next launch.
    private static let timeout: TimeInterval = 40

    nonisolated static var directory: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Faces", isDirectory: true)
    }

    /// The face's file path, or nil while there isn't one.
    nonisolated static func path(for agentId: String) -> String? {
        guard isSafe(agentId) else { return nil }
        let file = directory.appendingPathComponent("\(agentId).png")
        return FileManager.default.fileExists(atPath: file.path) ? file.path : nil
    }

    nonisolated private static func isSafe(_ id: String) -> Bool {
        !id.isEmpty && id.count <= 40 && id.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
    }

    private struct Job {
        var agentId: String
        var tag: String
    }

    private struct Sidecar: Codable {
        var tag: String
        var format: Int
    }

    private var checked = false
    private var queue: [Job] = []
    private var current: Job?
    private var startedAt = Date()
    private var web: WKWebView?
    private var timer: Timer?
    private let files = StageFiles()

    /// Called when the stage has shown her: checks the faces once per launch, a little later so
    /// it never competes with her first appearance.
    func stageShown() {
        guard !checked else { return }
        checked = true
        let delay = max(0, UserDefaults.standard.double(forKey: "NefFaceDelay"))
        DispatchQueue.main.asyncAfter(deadline: .now() + (delay > 0 ? delay : 4)) { [weak self] in
            Task { await self?.check() }
        }
    }

    private func check() async {
        guard let hub = HubStore.load() else { return }
        guard let models = await castModels(hub) else {
            NSLog("[nef] faces: the cast list didn't come; trying next launch")
            return
        }
        var jobs: [Job] = []
        for (agentId, model) in models.sorted(by: { $0.key < $1.key }) where Self.isSafe(agentId) {
            guard let tag = await modelTag(hub, model) else { continue }
            let saved = (try? Data(contentsOf: sidecarURL(agentId))).flatMap { try? JSONDecoder().decode(Sidecar.self, from: $0) }
            if Self.path(for: agentId) != nil, saved?.tag == tag, saved?.format == Self.format { continue }
            jobs.append(Job(agentId: agentId, tag: tag))
        }
        NSLog("[nef] faces: %d to make", jobs.count)
        queue = jobs
        next()
    }

    /// The cast index: companion id → model path under /live2d/.
    private func castModels(_ hub: StoredHub) async -> [String: String]? {
        guard let request = try? await HubHTTP.request(hub, "/live2d/build/index.json"),
              let (data, http) = try? await HubHTTP.data(request), http.statusCode == 200,
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let models = json["models"] as? [String: Any] else { return nil }
        var out: [String: String] = [:]
        for (id, value) in models {
            if let url = (value as? [String: Any])?["url"] as? String, !url.contains("..") { out[id] = url }
        }
        return out
    }

    /// The model file's tag (ETag, else Last-Modified): it changes when her model is rebuilt.
    private func modelTag(_ hub: StoredHub, _ model: String) async -> String? {
        let path = "/live2d/" + (model.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? model)
        guard var request = try? await HubHTTP.request(hub, path, method: "HEAD") else { return nil }
        request.timeoutInterval = 8
        guard let (_, http) = try? await HubHTTP.data(request), http.statusCode == 200 else { return nil }
        return http.value(forHTTPHeaderField: "ETag") ?? http.value(forHTTPHeaderField: "Last-Modified") ?? "\(model)"
    }

    private func sidecarURL(_ agentId: String) -> URL {
        Self.directory.appendingPathComponent("\(agentId).json")
    }

    // MARK: One face at a time

    private func next() {
        release()
        guard !queue.isEmpty else { return }
        let job = queue.removeFirst()
        current = job
        startedAt = Date()

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(files, forURLScheme: StageFiles.scheme)
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.userContentController.add(FaceMessageHandler(self), name: "nefStage")
        let side = CGFloat(Self.size)
        // In the window but off screen, so WebKit gives it a GPU context; never seen or touched.
        let web = WKWebView(frame: CGRect(x: -side * 2, y: -side * 2, width: side, height: side), configuration: config)
        web.isOpaque = false
        web.isUserInteractionEnabled = false
        web.accessibilityElementsHidden = true
        web.navigationDelegate = self
        Self.keyWindow()?.addSubview(web)
        self.web = web

        var parts = URLComponents()
        parts.scheme = StageFiles.scheme
        parts.host = StageFiles.host
        parts.path = "/stage.html"
        parts.queryItems = [
            URLQueryItem(name: "portrait", value: "1"),
            URLQueryItem(name: "agent", value: job.agentId),
            URLQueryItem(name: "size", value: String(Self.size)),
        ]
        guard let url = parts.url else { return next() }
        web.load(URLRequest(url: url))
        timer = Timer.scheduledTimer(withTimeInterval: Self.timeout, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, let current = self.current else { return }
                NSLog("[nef] faces: %@ took too long; skipped", current.agentId)
                self.next()
            }
        }
    }

    private func release() {
        timer?.invalidate()
        timer = nil
        current = nil
        guard let web else { return }
        files.cancelAll()
        web.stopLoading()
        web.navigationDelegate = nil
        web.configuration.userContentController.removeScriptMessageHandler(forName: "nefStage")
        web.removeFromSuperview()
        self.web = nil
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String,
              let job = current, body["agentId"] as? String == job.agentId else { return }
        switch type {
        case "portrait":
            save(job, body["png"] as? String ?? "")
            // A breath between faces, so the web view's memory goes before the next one starts.
            release()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in self?.next() }
        case "portraitFailed":
            NSLog("[nef] faces: %@ failed: %@", job.agentId, body["detail"] as? String ?? "")
            next()
        default:
            break
        }
    }

    private func save(_ job: Job, _ dataURL: String) {
        let prefix = "data:image/png;base64,"
        guard dataURL.hasPrefix(prefix), let png = Data(base64Encoded: String(dataURL.dropFirst(prefix.count))), png.count > 100 else {
            NSLog("[nef] faces: %@ came back empty", job.agentId)
            return
        }
        do {
            try FileManager.default.createDirectory(at: Self.directory, withIntermediateDirectories: true)
            try png.write(to: Self.directory.appendingPathComponent("\(job.agentId).png"), options: .atomic)
            try JSONEncoder().encode(Sidecar(tag: job.tag, format: Self.format)).write(to: sidecarURL(job.agentId), options: .atomic)
        } catch {
            NSLog("[nef] faces: couldn't save %@: %@", job.agentId, error.localizedDescription)
            return
        }
        NSLog("[nef] faces: %@ made in %.0f ms (%d bytes)", job.agentId, Date().timeIntervalSince(startedAt) * 1000, png.count)
        IslandFaces.saved(agentId: job.agentId, png: png)
        TalkEngine.shared.post("face", ["agentId": job.agentId])
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        NSLog("[nef] faces: page didn't load: %@", error.localizedDescription)
        next()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        next()
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.request.url?.scheme == StageFiles.scheme ? .allow : .cancel)
    }

    private static func keyWindow() -> UIWindow? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.flatMap(\.windows).first(where: \.isKeyWindow) ?? scenes.first?.windows.first
    }
}

/// Keeps the content controller from holding the face maker.
private final class FaceMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?

    init(_ target: WKScriptMessageHandler) {
        self.target = target
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}
