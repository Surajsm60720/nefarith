import Foundation
import Security

/// Secrets made fresh at every launch and handed to the hub and the voice server this app starts
/// (Services.swift), so connecting to 127.0.0.1 isn't enough: another macOS user on this Mac, a web
/// page in a browser, and a sandboxed app can't use them. A program running unsandboxed as the owner
/// can still read the 0600 copies, as it can read the database itself; the secrets don't guard against
/// that. Never written to disk by the app and never logged; the hub (local-token) and the voice server
/// (voice-token) keep a 0600 copy in the 0700 data folder for a hub started in Terminal and the repo's
/// own check scripts.
///
/// - `local`: the hub's NEF_LOCAL_TOKEN. Every native request carries it as `x-nef-local-token`
///   (URLRequest.hub and the few requests built by hand); the stage page carries it as the
///   HttpOnly `nef_local` cookie (TheatreWindowController).
/// - `voice`: NEF_VOICE_TOKEN, shared by the hub and the voice server, which wants it on every
///   request but /health (services/voice/serve.py).
enum LaunchSecrets {
    nonisolated static let local: String = make()
    nonisolated static let voice: String = make()

    nonisolated static let localHeader = "x-nef-local-token"
    nonisolated static let localCookie = "nef_local"
    nonisolated static let voiceHeader = "x-nef-voice-token"

    /// The stage page's cookie for `url` (the hub, or Vite proxying to it): HttpOnly, so the page's
    /// scripts never see it, and SameSite=Strict, so no other site's request carries it.
    nonisolated static func cookie(for url: URL) -> HTTPCookie? {
        HTTPCookie.cookies(
            withResponseHeaderFields: ["Set-Cookie": "\(localCookie)=\(local); Path=/; HttpOnly; SameSite=Strict"],
            for: url
        ).first
    }

    /// 256 random bits, base64url without padding (safe in a header and a cookie).
    private nonisolated static func make() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        precondition(status == errSecSuccess, "No random bytes for the launch secret")
        return Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

extension URLRequest {
    /// Marks a request to the hub as this launch's own (LaunchSecrets.local).
    nonisolated mutating func addLocalToken() {
        setValue(LaunchSecrets.local, forHTTPHeaderField: LaunchSecrets.localHeader)
    }
}
