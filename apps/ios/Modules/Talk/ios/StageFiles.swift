import CryptoKit
import Foundation
import WebKit

/// The stage page's files, served to the web view under `nef://stage/…` from the paired hub,
/// with the phone's token, and kept on disk (Application Support/Stage/<hub>/):
///
/// - `/assets/…` (content-hashed build output): from disk when there, else the hub.
/// - `/live2d/…` (models, textures, the Cubism runtime): from disk, checked against the hub
///   once per launch with its ETag (a 304 costs a few bytes); the hub's copy when it changed.
/// - `/stage.html`, `/api/agents` and the rest: the hub first, the last good copy when the hub
///   can't be reached, so she still appears offline.
///
/// No cookies, no ATS exceptions: the web view only ever talks to this handler.
final class StageFiles: NSObject, WKURLSchemeHandler {
    static let scheme = "nef"
    static let host = "stage"

    /// Status for the stage: the hub answered 401 (this phone was removed) or couldn't be reached.
    var onTrouble: ((String) -> Void)?

    private var running: [ObjectIdentifier: Task<Void, Never>] = [:]
    /// /live2d/ paths already checked against the hub this launch.
    nonisolated(unsafe) private static var fresh: Set<String> = []
    private static let lock = NSLock()

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let key = ObjectIdentifier(task)
        let request = task.request
        running[key] = Task { [weak self] in
            let reply = await Self.respond(to: request)
            await MainActor.run {
                guard let self, self.running.removeValue(forKey: key) != nil else { return }
                if let trouble = reply.trouble { self.onTrouble?(trouble) }
                switch reply.result {
                case .success(let (response, body)):
                    task.didReceive(response)
                    if !body.isEmpty { task.didReceive(body) }
                    task.didFinish()
                case .failure(let error):
                    task.didFailWithError(error)
                }
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        running.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }

    func cancelAll() {
        for task in running.values { task.cancel() }
        running.removeAll()
    }

    // MARK: Policy

    private struct Reply {
        var result: Result<(URLResponse, Data), Error>
        var trouble: String?
    }

    private enum Kind { case immutable, model, live }

    private static func respond(to request: URLRequest) async -> Reply {
        guard let url = request.url, url.host == host else { return Reply(result: .failure(URLError(.badURL))) }
        let path = url.path.isEmpty || url.path == "/" ? "/stage.html" : url.path
        let method = request.httpMethod ?? "GET"
        guard let hub = HubStore.load() else {
            return Reply(result: .failure(URLError(.userAuthenticationRequired)), trouble: "unpaired")
        }
        let cache = StageCache(hubId: hub.id)
        let kind: Kind = path.hasPrefix("/assets/") ? .immutable : path.hasPrefix("/live2d/") ? .model : .live
        let cached = cache.entry(for: path)

        if kind == .immutable, let cached {
            return Reply(result: .success(cached.response(for: url, method: method)))
        }
        if kind == .model, let cached, isFresh(path) {
            return Reply(result: .success(cached.response(for: url, method: method)))
        }

        // Ask the hub (conditionally when a copy is on disk).
        do {
            var hubRequest = try await HubHTTP.request(hub, path, method: method == "HEAD" ? "HEAD" : "GET")
            // A touch line's clip may still be rendering on the hub: it gets as long as a model file.
            let clip = path.hasPrefix("/api/stage/touch-clip/")
            hubRequest.timeoutInterval = kind == .live && !clip ? 8 : 30
            if let cached, method != "HEAD" {
                if let etag = cached.meta.etag { hubRequest.setValue(etag, forHTTPHeaderField: "If-None-Match") }
                if let modified = cached.meta.lastModified { hubRequest.setValue(modified, forHTTPHeaderField: "If-Modified-Since") }
            }
            let (data, http) = try await HubHTTP.data(hubRequest)
            if http.statusCode == 304, let cached {
                markFresh(path)
                cache.touch(path)
                return Reply(result: .success(cached.response(for: url, method: method)))
            }
            if http.statusCode == 401 {
                return Reply(result: .failure(URLError(.userAuthenticationRequired)), trouble: "unauthorized")
            }
            let type = http.value(forHTTPHeaderField: "Content-Type") ?? StageCache.guessType(path)
            if http.statusCode == 200, method != "HEAD", kind != .live || path == "/stage.html" || path == "/api/agents" {
                let meta = StageCache.Meta(
                    contentType: type,
                    etag: http.value(forHTTPHeaderField: "ETag"),
                    lastModified: http.value(forHTTPHeaderField: "Last-Modified")
                )
                cache.store(path, data: data, meta: meta)
                if kind == .model { markFresh(path) }
            }
            // The hub's own headers the page reads (X-Nef-Clip-Text, X-Nef-Emotion, X-Nef-Sample-Rate…) pass through.
            var extra: [String: String] = [:]
            for (key, value) in http.allHeaderFields {
                if let name = key as? String, name.lowercased().hasPrefix("x-nef-"), let value = value as? String { extra[name] = value }
            }
            let response = StageCache.response(for: url, status: http.statusCode, type: type, length: http.expectedContentLength >= 0 ? Int(http.expectedContentLength) : data.count, extra: extra)
            return Reply(result: .success((response, method == "HEAD" ? Data() : data)))
        } catch is CancellationError {
            return Reply(result: .failure(URLError(.cancelled)))
        } catch {
            // The hub is out of reach: the last good copy keeps her on stage.
            if let cached { return Reply(result: .success(cached.response(for: url, method: method)), trouble: "offline") }
            return Reply(result: .failure(URLError(.cannotConnectToHost)), trouble: "offline")
        }
    }

    private static func isFresh(_ path: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return fresh.contains(path)
    }

    private static func markFresh(_ path: String) {
        lock.lock()
        fresh.insert(path)
        lock.unlock()
    }
}

/// Files on disk for one hub: `<sha256(path)>.body` and `.json` (type and validators).
struct StageCache {
    struct Meta: Codable {
        var contentType: String
        var etag: String?
        var lastModified: String?
    }

    struct Entry {
        var data: Data
        var meta: Meta

        func response(for url: URL, method: String) -> (URLResponse, Data) {
            (StageCache.response(for: url, status: 200, type: meta.contentType, length: data.count), method == "HEAD" ? Data() : data)
        }
    }

    let directory: URL

    init(hubId: String) {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let safe = String(hubId.filter { $0.isLetter || $0.isNumber || $0 == "-" }.prefix(64))
        directory = base.appendingPathComponent("Stage", isDirectory: true).appendingPathComponent(safe.isEmpty ? "hub" : safe, isDirectory: true)
    }

    private func name(_ path: String) -> String {
        SHA256.hash(data: Data(path.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    func entry(for path: String) -> Entry? {
        let stem = directory.appendingPathComponent(name(path))
        guard let metaData = try? Data(contentsOf: stem.appendingPathExtension("json")),
              let meta = try? JSONDecoder().decode(Meta.self, from: metaData),
              let data = try? Data(contentsOf: stem.appendingPathExtension("body"), options: .mappedIfSafe) else { return nil }
        return Entry(data: data, meta: meta)
    }

    func store(_ path: String, data: Data, meta: Meta) {
        let stem = directory.appendingPathComponent(name(path))
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try data.write(to: stem.appendingPathExtension("body"), options: .atomic)
            try JSONEncoder().encode(meta).write(to: stem.appendingPathExtension("json"), options: .atomic)
        } catch {
            NSLog("[nef] stage cache write failed for %@: %@", path, error.localizedDescription)
        }
    }

    /// Marks a file as used, so pruning keeps it.
    func touch(_ path: String) {
        let body = directory.appendingPathComponent(name(path)).appendingPathExtension("body")
        try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: body.path)
    }

    /// Drops files not used for `days` (old builds' assets, companions' old textures).
    static func prune(olderThan days: Double = 21) {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Stage", isDirectory: true)
        let cutoff = Date().addingTimeInterval(-days * 86_400)
        guard let walker = FileManager.default.enumerator(at: base, includingPropertiesForKeys: [.contentModificationDateKey]) else { return }
        for case let file as URL in walker where file.pathExtension == "body" {
            let modified = (try? file.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast
            if modified < cutoff {
                try? FileManager.default.removeItem(at: file)
                try? FileManager.default.removeItem(at: file.deletingPathExtension().appendingPathExtension("json"))
            }
        }
    }

    static func response(for url: URL, status: Int, type: String, length: Int, extra: [String: String] = [:]) -> URLResponse {
        var fields = extra
        fields["Content-Type"] = type
        fields["Content-Length"] = String(length)
        fields["Cache-Control"] = "no-store"
        fields["Access-Control-Allow-Origin"] = "*"
        if !extra.isEmpty { fields["Access-Control-Expose-Headers"] = extra.keys.sorted().joined(separator: ", ") }
        return HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: fields)
            ?? URLResponse(url: url, mimeType: type, expectedContentLength: length, textEncodingName: nil)
    }

    static func guessType(_ path: String) -> String {
        switch (path as NSString).pathExtension.lowercased() {
        case "html": "text/html; charset=utf-8"
        case "js", "mjs": "text/javascript; charset=utf-8"
        case "css": "text/css; charset=utf-8"
        case "json": "application/json; charset=utf-8"
        case "png": "image/png"
        case "webp": "image/webp"
        case "svg": "image/svg+xml"
        default: "application/octet-stream"
        }
    }
}
