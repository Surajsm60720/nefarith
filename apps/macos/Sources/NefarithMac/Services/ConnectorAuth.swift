import CryptoKit
import Foundation
import Security

// The parts of signing in that are only rules: providers, PKCE, state, callbacks, token answers,
// the device flow's polling decisions and when to refresh. No network and no UI here, so all of
// it is unit-tested. The flows that use them are in ConnectorAuthFlows.swift; the accounts and
// their tokens in ConnectorAccounts.swift. Contract: docs/apps/connectors.md, "Version 2".

/// One OAuth provider, described once. Adding a provider is adding one entry to
/// `ConnectorProviders.all`; the connector's manifest names it (`auth.provider`).
struct ConnectorProvider: Sendable, Equatable {
    enum Flow: String, Sendable {
        /// Authorization code with PKCE, in an `ASWebAuthenticationSession`, back through `nefarith://`.
        case pkce
        /// The token comes back in the redirect's fragment (no code, no refresh).
        case implicit
        /// OAuth device flow: a code to type at the provider's page while this app polls.
        case device
        /// Installed-app flow: the system browser, back to a one-shot listener on 127.0.0.1.
        case loopback
    }

    enum Challenge: String, Sendable {
        case s256 = "S256"
        case plain
    }

    let id: String
    let flow: Flow
    var authorizeURL: URL?
    var tokenURL: URL?
    /// The device flow's code endpoint.
    var deviceURL: URL?
    var scopes: [String] = []
    var scopeSeparator = " "
    var challenge: Challenge = .s256
    /// The custom-scheme redirect for `pkce` and `implicit`, e.g. `nefarith://oauth/anilist`.
    var redirect: String?
    /// The path the loopback listener answers on.
    var loopbackPath = "/callback"
    /// Extra query items for the authorize URL (`access_type=offline`, `prompt=consent`, …).
    var authorizeExtras: [String: String] = [:]
    /// Send the owner's client secret to the token endpoint (when one is saved), in the form body.
    var sendsClientSecret = false
    /// Put `redirect_uri` in the authorize URL. Off for providers that only use the one
    /// registered with the client and don't document the parameter (AniList's implicit grant).
    var sendsRedirectURI = true
    /// The redirect always brings `state` back. When false (AniList's implicit grant doesn't
    /// document it) a redirect without one is taken, but a `state` that doesn't match never is.
    var echoesState = true

    /// The scheme registered in Info.plist (`CFBundleURLTypes`).
    static let callbackScheme = "nefarith"

    /// The provider with a connector's own scopes (its manifest's `auth.scopes`) when it lists
    /// any: one provider, several connectors that each ask for only what they need.
    nonisolated func scoped(_ scopes: [String]) -> ConnectorProvider {
        guard !scopes.isEmpty else { return self }
        var copy = self
        copy.scopes = scopes
        return copy
    }
}

/// The providers this app can sign in to: one `ConnectorProvider` per entry, verified against the
/// provider's own docs when it's added. The id is what a connector's manifest names (`auth.provider`).
enum ConnectorProviders {
    static let all: [ConnectorProvider] = [google, anilist, mal, github]

    /// Google (Gmail, Google Calendar): the installed-app flow for a Desktop client, the system
    /// browser back to 127.0.0.1 on a random port, PKCE S256
    /// (https://developers.google.com/identity/protocols/oauth2/native-app). Scopes come from
    /// each connector's manifest, so Gmail and Google Calendar are separate sign-ins.
    /// `access_type=offline` and `prompt=consent` make sure a refresh token comes back on every
    /// sign-in (https://developers.google.com/identity/protocols/oauth2/web-server#offline). Desktop
    /// clients are public; the client secret Google issues them is sent when the owner saved one.
    static let google = ConnectorProvider(
        id: "google",
        flow: .loopback,
        authorizeURL: URL(string: "https://accounts.google.com/o/oauth2/v2/auth"),
        tokenURL: URL(string: "https://oauth2.googleapis.com/token"),
        challenge: .s256,
        loopbackPath: "/callback",
        authorizeExtras: ["access_type": "offline", "prompt": "consent"],
        sendsClientSecret: true
    )

    /// AniList: the implicit grant (https://docs.anilist.co/guide/auth/implicit). The browser
    /// opens `authorize?client_id=…&response_type=token`; AniList sends the owner back to the
    /// redirect registered on the client (`nefarith://oauth/anilist`, Settings › Developer) with a
    /// JWT `access_token` in the fragment, good for about a year. No token endpoint and no refresh
    /// token: when it runs out or the hub gets a 401, the account says "Sign in again". No client
    /// secret. `redirect_uri` isn't sent (not documented for this grant; the client's own one is
    /// used) and `state` is sent but not required back.
    static let anilist = ConnectorProvider(
        id: "anilist",
        flow: .implicit,
        authorizeURL: URL(string: "https://anilist.co/api/v2/oauth/authorize"),
        redirect: "nefarith://oauth/anilist",
        sendsRedirectURI: false,
        echoesState: false
    )

    /// MyAnimeList: authorization code with PKCE `plain`, the only method MAL supports
    /// (https://myanimelist.net/blog.php?eid=835707). Back through `nefarith://oauth/mal`, which
    /// must be the app's registered redirect; the token request repeats it exactly. The client
    /// secret goes in the form body when the owner saved one (MAL issues one to "web" apps; "other"
    /// apps have none). Refreshing returns a new refresh token, which replaces the old one.
    static let mal = ConnectorProvider(
        id: "mal",
        flow: .pkce,
        authorizeURL: URL(string: "https://myanimelist.net/v1/oauth2/authorize"),
        tokenURL: URL(string: "https://myanimelist.net/v1/oauth2/token"),
        challenge: .plain,
        redirect: "nefarith://oauth/mal",
        sendsClientSecret: true
    )

    /// GitHub: a GitHub App's device flow
    /// (https://docs.github.com/en/apps/creating-github-apps/writing-code-for-a-github-app/building-a-cli-with-a-github-app,
    /// https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow).
    /// The owner types the code at github.com/login/device; both endpoints answer JSON because the
    /// transport asks for `application/json`. No scopes (a GitHub App's permissions are set on the
    /// app) and no client secret, refreshing included: GitHub doesn't need one for device-flow
    /// tokens. Access tokens last 8 hours; each refresh token (6 months) works once and comes back new.
    static let github = ConnectorProvider(
        id: "github",
        flow: .device,
        tokenURL: URL(string: "https://github.com/login/oauth/access_token"),
        deviceURL: URL(string: "https://github.com/login/device/code")
    )

    static var byID: [String: ConnectorProvider] {
        Dictionary(all.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    }
}

/// Why a sign-in stopped, in the owner's words.
enum SignInError: Error, Equatable, Sendable {
    case cancelled
    case stateMismatch
    case denied
    case expired
    case noClientID
    case notBuilt(String)
    case hubDown
    case unidentified
    case provider(String)
    case network
    case keychain

    var message: String {
        switch self {
        case .cancelled: "Sign-in was cancelled."
        case .stateMismatch: "That sign-in didn't come from this Mac, so it was ignored. Try again."
        case .denied: "Access wasn't allowed."
        case .expired: "The code expired. Try again."
        case .noClientID: "Add a client ID in Setup first."
        case .notBuilt(let name): "Signing in to \(name) isn't in this version yet."
        case .hubDown: "The hub needs to be running to sign in."
        case .unidentified: "The hub couldn't tell whose account that is. Try again."
        case .provider(let text): text.isEmpty ? "The service said no." : (text.hasSuffix(".") ? text : "\(text).")
        case .network: "Couldn't reach the service. Check your connection and try again."
        case .keychain: "Couldn't save the sign-in in the Keychain."
        }
    }
}

// MARK: - PKCE and state

enum PKCE {
    /// RFC 7636's unreserved characters.
    nonisolated static let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")

    /// A fresh code verifier, 43–128 characters (64 by default), from the system's random source.
    nonisolated static func verifier(length: Int = 64) -> String {
        let n = min(128, max(43, length))
        return String(randomBytes(n).map { alphabet[Int($0) % alphabet.count] })
    }

    /// The challenge sent with the authorize request: SHA-256 of the verifier, base64url without
    /// padding (`S256`), or the verifier itself (`plain`, which MyAnimeList needs).
    nonisolated static func challenge(_ verifier: String, _ method: ConnectorProvider.Challenge) -> String {
        switch method {
        case .plain: verifier
        case .s256: base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
        }
    }

    /// An unguessable `state`, checked when the provider sends the owner back.
    nonisolated static func state() -> String { base64URL(Data(randomBytes(32))) }

    nonisolated static func base64URL(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// Compares without stopping at the first difference.
    nonisolated static func same(_ a: String, _ b: String) -> Bool {
        let x = Array(a.utf8), y = Array(b.utf8)
        guard x.count == y.count, !x.isEmpty else { return false }
        var diff: UInt8 = 0
        for i in x.indices { diff |= x[i] ^ y[i] }
        return diff == 0
    }

    private nonisolated static func randomBytes(_ count: Int) -> [UInt8] {
        var bytes = [UInt8](repeating: 0, count: count)
        if SecRandomCopyBytes(kSecRandomDefault, count, &bytes) != errSecSuccess {
            var rng = SystemRandomNumberGenerator()
            for i in bytes.indices { bytes[i] = UInt8.random(in: .min ... .max, using: &rng) }
        }
        return bytes
    }
}

// MARK: - Authorize URL and the way back

enum OAuthRequest {
    /// The URL the browser opens. `code` for pkce and loopback, `token` for implicit.
    nonisolated static func authorizeURL(
        _ provider: ConnectorProvider, clientID: String, redirect: String?, state: String, challenge: String?
    ) -> URL? {
        guard let base = provider.authorizeURL, var parts = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return nil }
        var items = parts.queryItems ?? []
        items.append(URLQueryItem(name: "client_id", value: clientID))
        items.append(URLQueryItem(name: "response_type", value: provider.flow == .implicit ? "token" : "code"))
        if let redirect, provider.sendsRedirectURI { items.append(URLQueryItem(name: "redirect_uri", value: redirect)) }
        if !provider.scopes.isEmpty { items.append(URLQueryItem(name: "scope", value: provider.scopes.joined(separator: provider.scopeSeparator))) }
        items.append(URLQueryItem(name: "state", value: state))
        if let challenge {
            items.append(URLQueryItem(name: "code_challenge", value: challenge))
            items.append(URLQueryItem(name: "code_challenge_method", value: provider.challenge.rawValue))
        }
        for (name, value) in provider.authorizeExtras.sorted(by: { $0.key < $1.key }) { items.append(URLQueryItem(name: name, value: value)) }
        parts.queryItems = items
        return parts.url
    }

    /// An `application/x-www-form-urlencoded` body.
    nonisolated static func form(_ values: [String: String]) -> Data {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        let body = values.sorted { $0.key < $1.key }.map { key, value in
            "\(key.addingPercentEncoding(withAllowedCharacters: allowed) ?? key)=\(value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value)"
        }.joined(separator: "&")
        return Data(body.utf8)
    }
}

enum OAuthCallback {
    /// The parameters a redirect brought back, once its `state` matches the one sent. Reads the
    /// query, or the fragment for an implicit grant. A provider's `error` becomes its reason.
    /// `requireState: false` takes a redirect that leaves `state` out (a provider that doesn't
    /// echo it); one that carries a different state is still refused.
    nonisolated static func read(_ url: URL, state: String, fragment: Bool, requireState: Bool = true) throws(SignInError) -> [String: String] {
        let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        let raw = (fragment ? parts?.percentEncodedFragment : parts?.percentEncodedQuery) ?? ""
        return try check(params(raw), state: state, requireState: requireState)
    }

    /// The same rules for parameters already read (the loopback listener's request).
    nonisolated static func check(_ params: [String: String], state: String, requireState: Bool = true) throws(SignInError) -> [String: String] {
        // Nothing from a redirect counts until its state is ours, an error included.
        if let came = params["state"] {
            guard PKCE.same(came, state) else { throw .stateMismatch }
        } else if requireState {
            throw .stateMismatch
        }
        if let error = params["error"] {
            if error == "access_denied" { throw .denied }
            throw .provider(params["error_description"] ?? error)
        }
        return params
    }

    /// `a=1&b=two%20words` → ["a": "1", "b": "two words"]. `+` reads as a space.
    nonisolated static func params(_ raw: String) -> [String: String] {
        var out: [String: String] = [:]
        for pair in raw.split(separator: "&") {
            let parts = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            guard let name = parts.first.map(String.init), !name.isEmpty else { continue }
            let value = parts.count > 1 ? String(parts[1]) : ""
            let decode = { (s: String) in s.replacingOccurrences(of: "+", with: " ").removingPercentEncoding ?? s }
            out[decode(name)] = decode(value)
        }
        return out
    }
}

// MARK: - Tokens

/// What a sign-in or refresh gave back. Kept only in the Keychain and pushed to the hub (the
/// access token and its expiry); never logged.
struct OAuthTokens: Equatable, Sendable {
    var access: String
    var refresh: String?
    var expiresAt: Date?

    /// A token endpoint's JSON answer, or nil when it has no access token.
    nonisolated static func parse(_ json: [String: Any], now: Date) -> OAuthTokens? {
        guard let access = json["access_token"] as? String, !access.isEmpty else { return nil }
        return OAuthTokens(access: access, refresh: (json["refresh_token"] as? String).flatMap { $0.isEmpty ? nil : $0 }, expiresAt: expiry(json["expires_in"], now: now) ?? jwtExpiry(access))
    }

    /// An implicit grant's fragment. Without `expires_in`, a JWT access token's own `exp` says
    /// when it runs out (AniList documents only the JWT).
    nonisolated static func fromFragment(_ params: [String: String], now: Date) -> OAuthTokens? {
        guard let access = params["access_token"], !access.isEmpty else { return nil }
        return OAuthTokens(access: access, refresh: nil, expiresAt: expiry(params["expires_in"], now: now) ?? jwtExpiry(access))
    }

    /// The `exp` claim of a JWT, read without checking its signature (only to know when to stop
    /// using it). Nil for anything that isn't a JWT with a numeric `exp`.
    nonisolated static func jwtExpiry(_ token: String) -> Date? {
        let parts = token.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 3 else { return nil }
        var payload = parts[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        payload += String(repeating: "=", count: (4 - payload.count % 4) % 4)
        guard let data = Data(base64Encoded: payload),
              let claims = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let exp = (claims["exp"] as? NSNumber)?.doubleValue, exp > 0 else { return nil }
        return Date(timeIntervalSince1970: exp)
    }

    private nonisolated static func expiry(_ raw: Any?, now: Date) -> Date? {
        let seconds: Double? = switch raw {
        case let n as Int: Double(n)
        case let n as Double: n
        case let s as String: Double(s)
        default: nil
        }
        guard let seconds, seconds > 0 else { return nil }
        return now.addingTimeInterval(seconds)
    }

    /// A token endpoint's error answer, in its words. MyAnimeList says it in `message`.
    nonisolated static func error(_ json: [String: Any]) -> String? {
        if let description = json["error_description"] as? String, !description.isEmpty { return description }
        if let message = json["message"] as? String, !message.isEmpty { return message }
        return json["error"] as? String
    }
}

// MARK: - Device flow

/// The code the owner types at the provider's page.
struct DeviceCode: Equatable, Sendable {
    var deviceCode: String
    var userCode: String
    var verificationURL: URL
    /// Some providers give a link with the code already in it.
    var verificationURLComplete: URL?
    /// Seconds between polls.
    var interval: Int
    var expiresAt: Date

    /// The device endpoint's answer. GitHub and RFC 8628 say `verification_uri`; Google says `verification_url`.
    nonisolated static func parse(_ json: [String: Any], now: Date) -> DeviceCode? {
        guard let device = json["device_code"] as? String, !device.isEmpty,
              let user = json["user_code"] as? String, !user.isEmpty,
              let page = ((json["verification_uri"] ?? json["verification_url"]) as? String).flatMap(URL.init(string:)),
              page.scheme == "https" else { return nil }
        let interval = (json["interval"] as? Int) ?? 5
        let lifetime = (json["expires_in"] as? Int) ?? 900
        let complete = (json["verification_uri_complete"] as? String).flatMap(URL.init(string:)).flatMap { $0.scheme == "https" ? $0 : nil }
        return DeviceCode(deviceCode: device, userCode: user, verificationURL: page, verificationURLComplete: complete, interval: max(1, interval), expiresAt: now.addingTimeInterval(Double(lifetime)))
    }

    /// "github.com/login/device", for the page to show.
    var shortURL: String {
        let host = verificationURL.host() ?? verificationURL.absoluteString
        let path = verificationURL.path()
        return path.isEmpty || path == "/" ? host : host + path
    }
}

/// What one poll of the token endpoint means for the device flow (RFC 8628 §3.5).
enum DevicePoll: Equatable, Sendable {
    /// Not yet: poll again after this many seconds.
    case wait(Int)
    case done(OAuthTokens)
    case failed(SignInError)

    nonisolated static func decide(status: Int, json: [String: Any], interval: Int, expiresAt: Date, now: Date) -> DevicePoll {
        // GitHub answers 200 with an `error`; others answer 400. Tokens win either way.
        if (200..<300).contains(status), let tokens = OAuthTokens.parse(json, now: now) { return .done(tokens) }
        let error = json["error"] as? String
        switch error {
        case "authorization_pending":
            return now >= expiresAt ? .failed(.expired) : .wait(interval)
        case "slow_down":
            // The provider may say the new interval; otherwise add 5 seconds, as the RFC says.
            let next = (json["interval"] as? Int).map { max($0, interval + 1) } ?? interval + 5
            return now >= expiresAt ? .failed(.expired) : .wait(next)
        case "expired_token", "token_expired":
            return .failed(.expired)
        case "device_flow_disabled":
            return .failed(.provider("The device flow isn't turned on for this app. Turn on Enable Device Flow in its settings, then try again"))
        case "access_denied":
            return .failed(.denied)
        case nil:
            if status >= 500 || status == 0 { return now >= expiresAt ? .failed(.expired) : .wait(interval) }
            return .failed(.provider(""))
        default:
            return .failed(.provider(OAuthTokens.error(json) ?? ""))
        }
    }
}

// MARK: - Refreshing

enum TokenRefresh {
    /// Refresh this long before the access token runs out.
    nonisolated static let lead: TimeInterval = 5 * 60

    /// When to refresh: 5 minutes before expiry. Nil when it never expires.
    nonisolated static func at(_ expiresAt: Date?) -> Date? { expiresAt.map { $0.addingTimeInterval(-lead) } }

    /// Due now (or overdue): within 5 minutes of expiry, or already expired.
    nonisolated static func due(_ expiresAt: Date?, now: Date) -> Bool {
        guard let at = at(expiresAt) else { return false }
        return now >= at
    }

    /// Seconds to wait before refreshing; 0 when due; nil when it never expires.
    nonisolated static func wait(_ expiresAt: Date?, now: Date) -> TimeInterval? {
        guard let at = at(expiresAt) else { return nil }
        return max(0, at.timeIntervalSince(now))
    }

    /// After a refresh that failed for a reason other than the sign-in being gone (the network,
    /// the provider having a bad minute): try again in a minute, doubling to 15.
    nonisolated static func retry(after failures: Int) -> TimeInterval {
        min(15 * 60, 60 * pow(2, Double(max(0, failures - 1))))
    }
}
