import Foundation

/// Requests to the paired hub. Picks the first address that answers (Tailscale or the home
/// network), remembers it, and moves to the next one when it stops answering.
enum HubHTTP {
    enum Failure: Error {
        case notPaired
        case unreachable
        case status(Int, String)
    }

    /// One session for everything: connections are reused across a turn's clips.
    static let session: URLSession = {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 120
        config.httpMaximumConnectionsPerHost = 6
        config.waitsForConnectivity = false
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: config)
    }()

    private static let probeSession: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 2.5
        config.timeoutIntervalForResource = 3
        return URLSession(configuration: config)
    }()

    nonisolated(unsafe) private static var base: (url: String, at: Date)?

    /// The address to use, probing them all at once when the last one is stale or failed.
    /// Returns it with the round trip of the probe that won, in milliseconds.
    static func resolve(_ hub: StoredHub, force: Bool = false) async -> (url: String, ms: Int)? {
        if !force, let base, Date().timeIntervalSince(base.at) < 60, hub.urls.contains(base.url) { return (base.url, -1) }
        var order = hub.urls
        if let preferred = HubStore.preferredUrl, let index = order.firstIndex(of: preferred) {
            order.remove(at: index)
            order.insert(preferred, at: 0)
        }
        let winner = await withTaskGroup(of: (String, Int)?.self) { group -> (String, Int)? in
            for url in order {
                group.addTask {
                    guard let health = URL(string: url + "/api/health") else { return nil }
                    let started = Date()
                    guard let (_, response) = try? await probeSession.data(from: health),
                          (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
                    return (url, Int(Date().timeIntervalSince(started) * 1000))
                }
            }
            for await result in group {
                if let result {
                    group.cancelAll()
                    return result
                }
            }
            return nil
        }
        guard let winner else {
            base = nil
            return nil
        }
        base = (winner.0, Date())
        HubStore.preferredUrl = winner.0
        return (winner.0, winner.1)
    }

    static func forget() { base = nil }

    static func request(_ hub: StoredHub, _ path: String, method: String = "GET", body: Data? = nil, contentType: String? = nil) async throws -> URLRequest {
        guard let resolved = await resolve(hub), let url = URL(string: resolved.url + path) else { throw Failure.unreachable }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("Bearer \(hub.token)", forHTTPHeaderField: "Authorization")
        if let contentType { request.setValue(contentType, forHTTPHeaderField: "Content-Type") }
        request.httpBody = body
        return request
    }

    /// Streams the response; a refused connection drops the cached address so the next call probes again.
    static func bytes(_ request: URLRequest) async throws -> (URLSession.AsyncBytes, HTTPURLResponse) {
        do {
            let (bytes, response) = try await session.bytes(for: request)
            guard let http = response as? HTTPURLResponse else { throw Failure.unreachable }
            return (bytes, http)
        } catch let error as URLError {
            forget()
            if error.code == .cancelled { throw CancellationError() }
            throw Failure.unreachable
        }
    }

    static func data(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else { throw Failure.unreachable }
            return (data, http)
        } catch let error as URLError {
            forget()
            if error.code == .cancelled { throw CancellationError() }
            throw Failure.unreachable
        }
    }

    /// Reads a whole error body for its `{error}` message.
    static func message(_ bytes: URLSession.AsyncBytes) async -> String {
        var data = Data()
        do {
            for try await byte in bytes {
                data.append(byte)
                if data.count > 4_096 { break }
            }
        } catch {}
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        return json?["error"] as? String ?? ""
    }
}
