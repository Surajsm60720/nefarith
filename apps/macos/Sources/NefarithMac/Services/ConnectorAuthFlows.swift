import AppKit
import AuthenticationServices
import Foundation
import Network

// The parts of signing in that talk to the outside: the token endpoint, the browser sheet, the
// system browser and a one-shot listener on 127.0.0.1. Each is behind a protocol so tests and the
// screenshot renders use fakes. Rules live in ConnectorAuth.swift.

/// Form POSTs to a provider's token and device endpoints.
protocol OAuthTransport: Sendable {
    /// Returns the status and body. Throws only when the service couldn't be reached.
    func post(_ url: URL, form: [String: String]) async throws -> (status: Int, body: Data)
}

struct LiveOAuthTransport: OAuthTransport {
    func post(_ url: URL, form: [String: String]) async throws -> (status: Int, body: Data) {
        let (data, response) = try await URLSession.shared.data(for: Self.request(url, form: form))
        return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
    }

    /// A form POST that asks for JSON back: GitHub's device and token endpoints answer
    /// form-encoded unless asked. The client secret, when sent, is a form field (MyAnimeList and
    /// Google take it in the body), never in the URL.
    static func request(_ url: URL, form: [String: String]) -> URLRequest {
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = OAuthRequest.form(form)
        return request
    }
}

extension OAuthTransport {
    /// The body as a JSON object (empty when it isn't one).
    func postJSON(_ url: URL, form: [String: String]) async throws -> (status: Int, json: [String: Any]) {
        let (status, body) = try await post(url, form: form)
        return (status, (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:])
    }
}

/// Where the owner signs in: a browser sheet that comes back through `nefarith://`, the system
/// browser (for the loopback flow), and the listener that catches the loopback redirect.
@MainActor
protocol SignInBrowser {
    /// Opens `url` in an `ASWebAuthenticationSession` and returns the redirect it ends on.
    func authorize(_ url: URL, scheme: String) async throws -> URL
    /// Opens `url` in the default browser.
    func open(_ url: URL)
    /// A listener on 127.0.0.1 for one redirect, which must carry `state`.
    func loopback(path: String, state: String) async throws -> any LoopbackWaiting
}

/// One loopback redirect: its address, then what came to it.
protocol LoopbackWaiting: Sendable {
    var redirectURI: String { get }
    /// The redirect's query, once one arrives with our state. Redirects with another state (or
    /// none) are turned away and it keeps waiting. Throws the provider's error (with our state),
    /// or `.cancelled` when cancelled or after 5 minutes.
    func wait() async throws -> [String: String]
    func cancel()
}

@MainActor
final class LiveSignInBrowser: NSObject, SignInBrowser, ASWebAuthenticationPresentationContextProviding {
    private var session: ASWebAuthenticationSession?

    func authorize(_ url: URL, scheme: String) async throws -> URL {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<URL, any Error>) in
                // `@Sendable` keeps this closure off the main actor: AuthenticationServices calls it
                // on its own XPC queue, and a main-actor closure there traps at the isolation check.
                let session = ASWebAuthenticationSession(url: url, callback: .customScheme(scheme)) { @Sendable callback, error in
                    if let callback {
                        continuation.resume(returning: callback)
                    } else if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
                        continuation.resume(throwing: SignInError.cancelled)
                    } else {
                        continuation.resume(throwing: error ?? SignInError.cancelled)
                    }
                }
                session.presentationContextProvider = self
                // Shares the browser's cookies, so an owner already signed in there isn't asked again.
                session.prefersEphemeralWebBrowserSession = false
                self.session = session
                if !session.start() { continuation.resume(throwing: SignInError.cancelled) }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.session?.cancel() }
        }
    }

    func open(_ url: URL) { NSWorkspace.shared.open(url) }

    func loopback(path: String, state: String) async throws -> any LoopbackWaiting {
        try await LoopbackReceiver.start(path: path, state: state)
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            NSApp.keyWindow ?? NSApp.windows.first { $0.isVisible } ?? ASPresentationAnchor()
        }
    }
}

/// A one-shot HTTP listener on 127.0.0.1 at a random port, for the installed-app flow. Only a
/// `GET <path>` carrying our `state` ends it: it gets a plain "You can close this tab" page and
/// the listener closes. The same path with another state, or none, gets a 400 page and the
/// listener keeps waiting (another page on this Mac can't end the sign-in by guessing the port).
/// Other paths (a favicon) get a 404. Nothing but this Mac can reach it.
final class LoopbackReceiver: LoopbackWaiting, @unchecked Sendable {
    private let listener: NWListener
    private let path: String
    private let queue = DispatchQueue(label: "nefarith.loopback")
    private let lock = NSLock()
    private let expected: String
    private var waiter: CheckedContinuation<[String: String], any Error>?
    private var outcome: Result<[String: String], SignInError>?
    let port: UInt16

    var redirectURI: String { "http://127.0.0.1:\(port)\(path)" }

    private init(listener: NWListener, port: UInt16, path: String, state: String) {
        self.listener = listener
        self.port = port
        self.path = path
        self.expected = state
    }

    static func start(path: String = "/callback", state: String) async throws -> LoopbackReceiver {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        parameters.allowLocalEndpointReuse = false
        let listener = try NWListener(using: parameters)
        let queue = DispatchQueue(label: "nefarith.loopback.start")
        let port: UInt16 = try await withCheckedThrowingContinuation { continuation in
            let once = Once()
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    if once.take() { continuation.resume(returning: listener.port?.rawValue ?? 0) }
                case .failed(let error):
                    if once.take() { continuation.resume(throwing: error) }
                case .cancelled:
                    if once.take() { continuation.resume(throwing: SignInError.cancelled) }
                default: break
                }
            }
            listener.newConnectionHandler = { $0.cancel() }
            listener.start(queue: queue)
        }
        let receiver = LoopbackReceiver(listener: listener, port: port, path: path, state: state)
        listener.stateUpdateHandler = nil
        listener.newConnectionHandler = { [weak receiver] connection in receiver?.accept(connection) }
        return receiver
    }

    func wait() async throws -> [String: String] {
        let timeout = Task { [weak self] in
            try? await Task.sleep(for: .seconds(300))
            if !Task.isCancelled { self?.finish(.failure(.cancelled)) }
        }
        defer { timeout.cancel() }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                lock.lock()
                if let outcome {
                    lock.unlock()
                    continuation.resume(with: outcome.mapError { $0 as any Error })
                    return
                }
                waiter = continuation
                lock.unlock()
            }
        } onCancel: {
            self.finish(.failure(.cancelled))
        }
    }

    func cancel() { finish(.failure(.cancelled)) }

    private func accept(_ connection: NWConnection) {
        connection.start(queue: queue)
        read(connection, Data())
    }

    private func read(_ connection: NWConnection, _ buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { [weak self] data, _, done, error in
            guard let self else { connection.cancel(); return }
            var head = buffer
            if let data { head.append(data) }
            let text = String(decoding: head, as: UTF8.self)
            guard text.contains("\r\n\r\n") || done || error != nil || head.count > 32 * 1024 else {
                self.read(connection, head)
                return
            }
            self.answer(connection, Self.parse(head: text, path: self.path))
        }
    }

    private func answer(_ connection: NWConnection, _ params: [String: String]?) {
        guard let params else {
            connection.send(content: Self.response(status: "404 Not Found", body: "Not here."), completion: .contentProcessed { _ in connection.cancel() })
            return
        }
        let result: Result<[String: String], SignInError>
        do {
            result = .success(try OAuthCallback.check(params, state: expected))
        } catch .stateMismatch {
            // Not ours: turn it away and keep waiting for the real redirect.
            connection.send(content: Self.response(status: "400 Bad Request", body: "This sign-in link doesn't match the one Nefarith started, so it was ignored."), completion: .contentProcessed { _ in connection.cancel() })
            return
        } catch {
            result = .failure(error)
        }
        let body = switch result {
        case .success: "Signed in. You can close this tab and go back to Nefarith."
        case .failure(let error): "\(error.message) You can close this tab."
        }
        connection.send(content: Self.response(status: "200 OK", body: body), completion: .contentProcessed { _ in connection.cancel() })
        finish(result)
    }

    private func finish(_ result: Result<[String: String], SignInError>) {
        lock.lock()
        guard outcome == nil else { lock.unlock(); return }
        outcome = result
        let waiter = self.waiter
        self.waiter = nil
        lock.unlock()
        listener.cancel()
        waiter?.resume(with: result.mapError { $0 as any Error })
    }

    /// The query of a `GET <path>?…` request head, or nil for anything else.
    static func parse(head: String, path: String) -> [String: String]? {
        guard let line = head.split(separator: "\r\n", maxSplits: 1).first ?? head.split(separator: "\n", maxSplits: 1).first else { return nil }
        let parts = line.split(separator: " ")
        guard parts.count >= 2, parts[0] == "GET" else { return nil }
        let target = String(parts[1])
        let pieces = target.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
        guard pieces.first.map(String.init) == path else { return nil }
        return OAuthCallback.params(pieces.count > 1 ? String(pieces[1]) : "")
    }

    /// A small, plain page that works without scripts or outside files.
    static func response(status: String, body: String) -> Data {
        let escaped = body.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
        let html = """
        <!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nefarith</title>\
        <style>body{font:16px -apple-system,system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;color:#14121B;background:#ECE9F4}\
        @media (prefers-color-scheme:dark){body{color:#ECE9F4;background:#14121B}}p{max-width:28em;text-align:center;line-height:1.5}</style></head>\
        <body><p>\(escaped)</p></body></html>
        """
        let bytes = Data(html.utf8)
        let head = "HTTP/1.1 \(status)\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: \(bytes.count)\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
        return Data(head.utf8) + bytes
    }
}

/// Lets exactly one caller through (a continuation resumed once).
final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var taken = false
    func take() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if taken { return false }
        taken = true
        return true
    }
}
