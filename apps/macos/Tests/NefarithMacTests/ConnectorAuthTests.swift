import AppKit
import Foundation
import Testing
@testable import NefarithMac

// MARK: - Fakes

/// A stand-in provider for the generic flow tests. The real entries are tested in ConnectorProviderTests.swift.
private extension ConnectorProvider {
    static func fake(_ flow: Flow, challenge: Challenge = .s256, secret: Bool = false) -> ConnectorProvider {
        ConnectorProvider(
            id: "fake", flow: flow,
            authorizeURL: URL(string: "https://auth.example/authorize"),
            tokenURL: URL(string: "https://auth.example/token"),
            deviceURL: URL(string: "https://auth.example/device"),
            scopes: ["read", "profile"], challenge: challenge,
            redirect: "nefarith://oauth/fake", sendsClientSecret: secret)
    }
}

/// Answers form POSTs from a queue per URL, and records them.
final class FakeTransport: OAuthTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var answers: [String: [(Int, [String: Any])]] = [:]
    private(set) var posts: [(url: String, form: [String: String])] = []
    var unreachable = false

    func answer(_ path: String, _ status: Int, _ json: [String: Any]) {
        lock.withLock { answers["https://auth.example\(path)", default: []].append((status, json)) }
    }

    /// An answer for a whole URL (a real provider's endpoint).
    func answer(url: String, _ status: Int, _ json: [String: Any]) {
        lock.withLock { answers[url, default: []].append((status, json)) }
    }

    var sent: [(url: String, form: [String: String])] { lock.withLock { posts } }

    func post(_ url: URL, form: [String: String]) async throws -> (status: Int, body: Data) {
        let next: (Int, [String: Any])? = lock.withLock {
            posts.append((url.absoluteString, form))
            guard !unreachable, var queue = answers[url.absoluteString], !queue.isEmpty else { return nil }
            let first = queue.removeFirst()
            // The last answer repeats.
            answers[url.absoluteString] = queue.isEmpty ? [first] : queue
            return first
        }
        guard let next else { throw URLError(.cannotConnectToHost) }
        return (next.0, try JSONSerialization.data(withJSONObject: next.1))
    }
}

/// Holds every POST until `open()`, then answers with one fixed reply: a token endpoint that
/// answers after something else has happened.
final class GatedTransport: OAuthTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var gates: [CheckedContinuation<Void, Never>] = []
    private var count = 0
    private let status: Int
    private let json: [String: Any]
    private let unreachable: Bool

    init(status: Int = 200, json: [String: Any] = [:], unreachable: Bool = false) {
        self.status = status
        self.json = json
        self.unreachable = unreachable
    }

    var arrived: Int { lock.withLock { count } }

    func open() {
        let waiting = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
            defer { gates = [] }
            return gates
        }
        waiting.forEach { $0.resume() }
    }

    func post(_ url: URL, form: [String: String]) async throws -> (status: Int, body: Data) {
        await withCheckedContinuation { continuation in
            lock.withLock {
                count += 1
                gates.append(continuation)
            }
        }
        if unreachable { throw URLError(.cannotConnectToHost) }
        return (status, try JSONSerialization.data(withJSONObject: json))
    }
}

/// Plays the provider's side of the browser: sends back a redirect built from the request.
@MainActor
final class FakeBrowser: SignInBrowser {
    var opened: [URL] = []
    /// Builds the redirect from the authorize URL's query.
    var respond: (URLComponents) -> URL? = { _ in nil }
    var loopbackParams: (String) -> [String: String] = { state in ["code": "loop-code", "state": state] }

    func authorize(_ url: URL, scheme: String) async throws -> URL {
        opened.append(url)
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false), let back = respond(parts) else { throw SignInError.cancelled }
        return back
    }

    func open(_ url: URL) { opened.append(url) }

    func loopback(path: String, state: String) async throws -> any LoopbackWaiting {
        FakeLoopback(params: loopbackParams(state), state: state)
    }
}

struct FakeLoopback: LoopbackWaiting {
    let params: [String: String]
    let state: String
    var redirectURI: String { "http://127.0.0.1:49152/callback" }
    func wait() async throws -> [String: String] { try OAuthCallback.check(params, state: state) }
    func cancel() {}
}

private func query(_ parts: URLComponents) -> [String: String] {
    Dictionary((parts.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
}

private func oauthConnector(
    _ id: String = "fake", flow: String = "pkce", clientID: String? = "client-1", accounts: [HubConnector.Account] = [], multi: Bool = false
) -> HubConnector {
    var c = HubConnector(
        id: id, name: "Fake", blurb: "A stand-in service.", enabled: true, status: "ready", statusText: "On.",
        secrets: [.init(key: "token", label: "Access token", help: nil, set: false, source: nil, envName: nil),
                  .init(key: "client_secret", label: "Client secret", help: nil, set: false, source: nil, envName: nil, optional: true)],
        config: [.init(key: "client_id", label: "Client ID", type: "text", placeholder: nil, required: true, value: clientID ?? "", source: clientID == nil ? nil : "saved", envName: nil)])
    c.auth = .init(kind: "oauth", provider: "fake", flow: flow, scopes: ["read"], multiAccount: multi)
    c.accounts = accounts
    return c
}

private func plain(_ id: String, category: String) -> HubConnector {
    var c = HubConnector(id: id, name: id.capitalized, blurb: "", enabled: false, status: "off", statusText: "Off.", secrets: [])
    c.category = category
    return c
}

/// A clock tests move by hand.
final class TestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var current: Date
    init(_ start: Date = Date(timeIntervalSince1970: 1_800_000_000)) { current = start }
    var now: Date { lock.withLock { current } }
    func advance(_ seconds: TimeInterval) { lock.withLock { current = current.addingTimeInterval(seconds) } }
}

// MARK: - PKCE and state

@Suite struct PKCETests {
    @Test func s256MatchesTheRFCExample() {
        // RFC 7636, appendix B.
        #expect(PKCE.challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", .s256) == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }

    @Test func plainIsTheVerifier() {
        let verifier = PKCE.verifier()
        #expect(PKCE.challenge(verifier, .plain) == verifier)
    }

    @Test func verifierLengthAndAlphabet() {
        for length in [10, 43, 64, 128, 500] {
            let v = PKCE.verifier(length: length)
            #expect((43...128).contains(v.count))
            #expect(v.allSatisfy { PKCE.alphabet.contains($0) })
        }
        #expect(PKCE.verifier() != PKCE.verifier())
    }

    @Test func stateIsLongURLSafeAndFresh() {
        let a = PKCE.state(), b = PKCE.state()
        #expect(a != b)
        #expect(a.count >= 40)
        #expect(!a.contains("+") && !a.contains("/") && !a.contains("="))
    }

    @Test func sameComparesWholeStrings() {
        #expect(PKCE.same("abc", "abc"))
        #expect(!PKCE.same("abc", "abd"))
        #expect(!PKCE.same("abc", "abcd"))
        #expect(!PKCE.same("", ""))
    }

    @Test func authorizeURLCarriesEverything() throws {
        let url = try #require(OAuthRequest.authorizeURL(.fake(.pkce, challenge: .plain), clientID: "cid", redirect: "nefarith://oauth/fake", state: "st", challenge: "ch"))
        let q = query(try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)))
        #expect(q["client_id"] == "cid")
        #expect(q["response_type"] == "code")
        #expect(q["redirect_uri"] == "nefarith://oauth/fake")
        #expect(q["scope"] == "read profile")
        #expect(q["state"] == "st")
        #expect(q["code_challenge"] == "ch")
        #expect(q["code_challenge_method"] == "plain")
    }

    @Test func implicitAsksForAToken() throws {
        let url = try #require(OAuthRequest.authorizeURL(.fake(.implicit), clientID: "cid", redirect: "nefarith://oauth/fake", state: "st", challenge: nil))
        let q = query(try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)))
        #expect(q["response_type"] == "token")
        #expect(q["code_challenge"] == nil)
    }

    @Test func formEncodesReservedCharacters() {
        let body = String(decoding: OAuthRequest.form(["redirect_uri": "nefarith://oauth/x", "code": "a b+c&d"]), as: UTF8.self)
        #expect(body == "code=a%20b%2Bc%26d&redirect_uri=nefarith%3A%2F%2Foauth%2Fx")
    }
}

@Suite struct CallbackStateTests {
    @Test func codeComesBackWithMatchingState() throws {
        let url = try #require(URL(string: "nefarith://oauth/fake?code=abc%2F1&state=s-1"))
        let params = try OAuthCallback.read(url, state: "s-1", fragment: false)
        #expect(params["code"] == "abc/1")
    }

    @Test func wrongOrMissingStateIsRefused() throws {
        let wrong = try #require(URL(string: "nefarith://oauth/fake?code=abc&state=other"))
        #expect(throws: SignInError.stateMismatch) { try OAuthCallback.read(wrong, state: "s-1", fragment: false) }
        let missing = try #require(URL(string: "nefarith://oauth/fake?code=abc"))
        #expect(throws: SignInError.stateMismatch) { try OAuthCallback.read(missing, state: "s-1", fragment: false) }
    }

    @Test func anErrorWithAForeignStateIsStillAMismatch() throws {
        let url = try #require(URL(string: "nefarith://oauth/fake?error=access_denied&state=other"))
        #expect(throws: SignInError.stateMismatch) { try OAuthCallback.read(url, state: "s-1", fragment: false) }
    }

    @Test func providerErrorsSayWhy() throws {
        let denied = try #require(URL(string: "nefarith://oauth/fake?error=access_denied&state=s"))
        #expect(throws: SignInError.denied) { try OAuthCallback.read(denied, state: "s", fragment: false) }
        let other = try #require(URL(string: "nefarith://oauth/fake?error=invalid_scope&error_description=Bad+scope&state=s"))
        #expect(throws: SignInError.provider("Bad scope")) { try OAuthCallback.read(other, state: "s", fragment: false) }
    }

    @Test func implicitTokenComesFromTheFragment() throws {
        let url = try #require(URL(string: "nefarith://oauth/fake#access_token=tok%2B1&token_type=Bearer&expires_in=3600&state=s"))
        let params = try OAuthCallback.read(url, state: "s", fragment: true)
        let now = Date(timeIntervalSince1970: 1000)
        let tokens = try #require(OAuthTokens.fromFragment(params, now: now))
        #expect(tokens.access == "tok+1")
        #expect(tokens.refresh == nil)
        #expect(tokens.expiresAt == now.addingTimeInterval(3600))
        // The query of an implicit redirect is not read.
        let inQuery = try #require(URL(string: "nefarith://oauth/fake?access_token=x&state=s"))
        #expect(throws: SignInError.stateMismatch) { try OAuthCallback.read(inQuery, state: "s", fragment: true) }
    }

    @Test func loopbackRequestHead() {
        let head = "GET /callback?code=c1&state=s1 HTTP/1.1\r\nHost: 127.0.0.1:5000\r\n\r\n"
        #expect(LoopbackReceiver.parse(head: head, path: "/callback") == ["code": "c1", "state": "s1"])
        #expect(LoopbackReceiver.parse(head: "GET /favicon.ico HTTP/1.1\r\n\r\n", path: "/callback") == nil)
        #expect(LoopbackReceiver.parse(head: "POST /callback?code=c HTTP/1.1\r\n\r\n", path: "/callback") == nil)
        let page = String(decoding: LoopbackReceiver.response(status: "200 OK", body: "You can <close> this tab."), as: UTF8.self)
        #expect(page.hasPrefix("HTTP/1.1 200 OK\r\n"))
        #expect(page.contains("You can &lt;close&gt; this tab."))
        #expect(!page.contains("<script"))
    }

    @Test func loopbackListenerTakesOneRedirectThenCloses() async throws {
        let receiver = try await LoopbackReceiver.start(path: "/callback", state: "s-9")
        #expect(receiver.port > 0)
        #expect(receiver.redirectURI.hasPrefix("http://127.0.0.1:"))
        let params = Task { try await receiver.wait() }
        let url = try #require(URL(string: "\(receiver.redirectURI)?code=c-9&state=s-9"))
        let (data, response) = try await URLSession.shared.data(from: url)
        #expect((response as? HTTPURLResponse)?.statusCode == 200)
        #expect(String(decoding: data, as: UTF8.self).contains("You can close this tab"))
        let got = try await params.value
        #expect(got["code"] == "c-9")
        // Closed after the one request.
        try? await Task.sleep(for: .milliseconds(200))
        await #expect(throws: (any Error).self) { _ = try await URLSession.shared.data(from: url) }
    }

    @Test func loopbackTurnsAwayOtherStatesAndKeepsWaiting() async throws {
        let receiver = try await LoopbackReceiver.start(path: "/callback", state: "mine")
        let params = Task { try await receiver.wait() }
        let base = receiver.redirectURI
        func status(_ suffix: String) async throws -> Int {
            let (_, response) = try await URLSession.shared.data(from: try #require(URL(string: base + suffix)))
            return (response as? HTTPURLResponse)?.statusCode ?? 0
        }
        #expect(try await status("?code=c&state=theirs") == 400)
        #expect(try await status("?code=c") == 400, "no state is not ours either")
        #expect(try await status("?error=access_denied&state=theirs") == 400)
        let favicon = try #require(URL(string: base.replacingOccurrences(of: "/callback", with: "/favicon.ico")))
        let (_, other) = try await URLSession.shared.data(from: favicon)
        #expect((other as? HTTPURLResponse)?.statusCode == 404)
        // Still listening: the real redirect ends it.
        #expect(try await status("?code=real&state=mine") == 200)
        let got = try await params.value
        #expect(got["code"] == "real")
        try? await Task.sleep(for: .milliseconds(200))
        await #expect(throws: (any Error).self) { _ = try await status("?code=again&state=mine") }
    }

    @Test func loopbackEndsOnTheProvidersErrorWithOurState() async throws {
        let receiver = try await LoopbackReceiver.start(path: "/callback", state: "mine")
        let params = Task { try await receiver.wait() }
        let url = try #require(URL(string: "\(receiver.redirectURI)?error=access_denied&state=mine"))
        _ = try? await URLSession.shared.data(from: url)
        await #expect(throws: SignInError.denied) { _ = try await params.value }
    }
}

// MARK: - Device flow

@Suite struct DeviceFlowTests {
    let now = Date(timeIntervalSince1970: 10_000)
    var later: Date { now.addingTimeInterval(900) }

    @Test func parsesGitHubAndGoogleShapes() throws {
        let gh = try #require(DeviceCode.parse(["device_code": "d", "user_code": "WDJB-MJHT", "verification_uri": "https://github.com/login/device", "expires_in": 900, "interval": 5], now: now))
        #expect(gh.userCode == "WDJB-MJHT")
        #expect(gh.shortURL == "github.com/login/device")
        #expect(gh.interval == 5)
        #expect(gh.expiresAt == now.addingTimeInterval(900))
        let google = try #require(DeviceCode.parse(["device_code": "d", "user_code": "ABC", "verification_url": "https://www.google.com/device"], now: now))
        #expect(google.interval == 5)
        #expect(DeviceCode.parse(["device_code": "d", "user_code": "A", "verification_uri": "http://insecure.example"], now: now) == nil)
    }

    @Test func pendingKeepsThePace() {
        #expect(DevicePoll.decide(status: 400, json: ["error": "authorization_pending"], interval: 5, expiresAt: later, now: now) == .wait(5))
        // GitHub says it with a 200.
        #expect(DevicePoll.decide(status: 200, json: ["error": "authorization_pending"], interval: 5, expiresAt: later, now: now) == .wait(5))
    }

    @Test func slowDownAddsFiveOrTakesTheNewInterval() {
        #expect(DevicePoll.decide(status: 400, json: ["error": "slow_down"], interval: 5, expiresAt: later, now: now) == .wait(10))
        #expect(DevicePoll.decide(status: 200, json: ["error": "slow_down", "interval": 12], interval: 5, expiresAt: later, now: now) == .wait(12))
    }

    @Test func expiredAndDeniedEndIt() {
        #expect(DevicePoll.decide(status: 400, json: ["error": "expired_token"], interval: 5, expiresAt: later, now: now) == .failed(.expired))
        #expect(DevicePoll.decide(status: 400, json: ["error": "authorization_pending"], interval: 5, expiresAt: now, now: now) == .failed(.expired))
        #expect(DevicePoll.decide(status: 400, json: ["error": "access_denied"], interval: 5, expiresAt: later, now: now) == .failed(.denied))
        #expect(DevicePoll.decide(status: 400, json: ["error": "unsupported_grant_type", "error_description": "Nope"], interval: 5, expiresAt: later, now: now) == .failed(.provider("Nope")))
    }

    @Test func tokensFinishIt() {
        let decision = DevicePoll.decide(status: 200, json: ["access_token": "a", "refresh_token": "r", "expires_in": 28800], interval: 5, expiresAt: later, now: now)
        #expect(decision == .done(OAuthTokens(access: "a", refresh: "r", expiresAt: now.addingTimeInterval(28800))))
    }

    @Test func aServerHiccupWaits() {
        #expect(DevicePoll.decide(status: 503, json: [:], interval: 7, expiresAt: later, now: now) == .wait(7))
        #expect(DevicePoll.decide(status: 0, json: [:], interval: 7, expiresAt: later, now: now) == .wait(7))
    }
}

// MARK: - Refresh scheduling

@Suite struct RefreshScheduleTests {
    let now = Date(timeIntervalSince1970: 50_000)

    @Test func fiveMinutesBeforeExpiry() {
        let expires = now.addingTimeInterval(3600)
        #expect(TokenRefresh.at(expires) == now.addingTimeInterval(3300))
        #expect(TokenRefresh.wait(expires, now: now) == 3300)
        #expect(!TokenRefresh.due(expires, now: now))
    }

    @Test func dueInsideTheLastFiveMinutesOrAfter() {
        #expect(TokenRefresh.due(now.addingTimeInterval(299), now: now))
        #expect(TokenRefresh.due(now.addingTimeInterval(300), now: now))
        #expect(!TokenRefresh.due(now.addingTimeInterval(301), now: now))
        #expect(TokenRefresh.due(now.addingTimeInterval(-60), now: now))
        #expect(TokenRefresh.wait(now.addingTimeInterval(-60), now: now) == 0)
    }

    @Test func noExpiryNoRefresh() {
        #expect(TokenRefresh.wait(nil, now: now) == nil)
        #expect(!TokenRefresh.due(nil, now: now))
    }

    @Test func retriesBackOffToFifteenMinutes() {
        #expect(TokenRefresh.retry(after: 1) == 60)
        #expect(TokenRefresh.retry(after: 2) == 120)
        #expect(TokenRefresh.retry(after: 10) == 900)
    }
}

// MARK: - Keychain naming

@Suite struct AccountKeychainNamingTests {
    @Test func perAccountNames() {
        #expect(ConnectorTokens.account("gmail", "token", account: "109876") == "gmail.109876.token")
        #expect(ConnectorTokens.account("anilist", "client_secret") == "anilist.default.client_secret")
    }

    @Test func parsesBack() throws {
        let parts = try #require(ConnectorTokens.parse("gmail.109876.refresh_token"))
        #expect(parts.id == "gmail" && parts.account == "109876" && parts.key == "refresh_token")
        // An account id with dots keeps them.
        let dotted = try #require(ConnectorTokens.parse("x.a.b.c.token"))
        #expect(dotted.account == "a.b.c")
        #expect(ConnectorTokens.parse("anilist.token") == nil)
    }

    @Test func legacyNameForDefaultOnly() {
        #expect(ConnectorTokens.legacy("anilist.default.token") == "anilist.token")
        #expect(ConnectorTokens.legacy("gmail.123.token") == nil)
    }
}

// MARK: - The list

@Suite struct ConnectorListGroupingTests {
    @Test func groupsInCategoryOrderKeepingTheHubsOrder() {
        let all = [plain("gmail", category: "mail"), plain("system", category: "system"), plain("github", category: "coding"),
                   plain("anilist", category: "media"), plain("mal", category: "media"), plain("odd", category: "games")]
        let groups = ConnectorCategory.grouped(all)
        #expect(groups.map(\.category) == [.system, .media, .coding, .mail, .other])
        #expect(groups[1].connectors.map(\.id) == ["anilist", "mal"])
        #expect(groups.last?.connectors.map(\.id) == ["odd"])
    }

    @Test func rowWordsFollowTheState() {
        var c = oauthConnector(clientID: nil)
        c = HubConnector(id: c.id, name: c.name, blurb: c.blurb, enabled: true, status: "needs_config", statusText: "Needs its address.", secrets: c.secrets, config: c.config)
        c.auth = .init(kind: "oauth", provider: "fake")
        #expect(ConnectorSummary.line(c, on: true) == "Needs a client ID")
        #expect(ConnectorSummary.line(c, on: false) == "Off")
        let accounts = [HubConnector.Account(account: "1", name: "You", email: "you@gmail.com"), .init(account: "2", name: "Work", email: "work@company.com")]
        #expect(ConnectorSummary.accounts(accounts) == "you@gmail.com + 1")
        #expect(ConnectorSummary.accounts([.init(account: "9", name: "Mio", handle: "mio")]) == "@mio")
    }

    @Test func accountTitlesAndInitials() {
        #expect(HubConnector.Account(account: "1", name: "Ada Lovelace").initials == "AL")
        #expect(HubConnector.Account(account: "1", email: "work@company.com").title == "work@company.com")
        #expect(HubConnector.Account(account: "1", email: "work@company.com").initials == "WC")
        #expect(HubConnector.Account(account: "77").title == "77")
        #expect(HubConnector.Account(account: "1", avatarUrl: "javascript:alert(1)").avatar == nil)
    }

    @Test func decodesTheVersionTwoFields() throws {
        let json = """
        {"master":{"enabled":true,"source":"default"},"connectors":[{"id":"gmail","name":"Gmail","blurb":"Mail.","kind":"builtin","enabled":true,
        "status":"ready","statusText":"On.","secrets":[{"key":"token","label":"Token","help":"","set":true,"source":"mac","envName":"X"},
        {"key":"client_secret","label":"Client secret","help":"","set":false,"source":null,"envName":"Y","optional":true}],
        "config":[],"actions":[{"id":"search","tier":"read","description":"Search"},{"id":"draft","tier":"draft","description":"Draft"}],
        "category":"mail","icon":"envelope.fill","docs":"gmail.md","auth":{"kind":"oauth","provider":"google","flow":"loopback","scopes":["a"],"multiAccount":true},
        "allowChanges":true,"accounts":[{"account":"1","name":"You","handle":null,"email":"you@gmail.com","avatarUrl":"https://x.example/a.png","status":"connected","connectedAt":"2026-12-06T09:00:00Z"}]}]}
        """
        let list = try JSONDecoder().decode(ConnectorList.self, from: Data(json.utf8))
        let gmail = try #require(list.connectors.first)
        #expect(gmail.category == "mail" && gmail.icon == "envelope.fill")
        #expect(gmail.auth.isOAuth && gmail.auth.multiAccount && gmail.auth.flow == "loopback")
        #expect(gmail.allowChanges)
        #expect(gmail.accounts.first?.email == "you@gmail.com")
        #expect(gmail.changes.map(\.id) == ["draft"])
        #expect(gmail.secrets.last?.optional == true)
        #expect(gmail.docsURL?.absoluteString == "https://github.com/Surajsm60720/nefarith/blob/main/docs/connectors/gmail.md")
        #expect(gmail.accessTokenKey == "token")
    }

    @Test func docsLinksStayInsideTheDocsFolder() {
        #expect(ConnectorDocs.url("anilist.md") != nil)
        #expect(ConnectorDocs.url("../README.md") == nil)
        #expect(ConnectorDocs.url("https://evil.example/x") == nil)
        #expect(ConnectorDocs.url("/etc/passwd") == nil)
    }
}

// MARK: - Clipboard

@Suite @MainActor struct ClipboardActionTests {
    @Test func readsOnlyClipboardActionsWithText() {
        #expect(ClipboardAction.text(["type": "clipboard", "text": "Hi Sam,\nThanks"]) == "Hi Sam,\nThanks")
        #expect(ClipboardAction.text(["type": "clipboard", "text": "   "]) == nil)
        #expect(ClipboardAction.text(["type": "clipboard"]) == nil)
        #expect(ClipboardAction.text(["type": "open_app", "text": "x"]) == nil)
        #expect(ClipboardAction.text(["type": "clipboard", "text": String(repeating: "a", count: 200_000)])?.count == ClipboardAction.limit)
    }

    @Test func putsTheTextOnThePasteboard() {
        let board = NSPasteboard(name: NSPasteboard.Name("com.nefarith.tests.\(UUID().uuidString)"))
        defer { board.releaseGlobally() }
        board.setString("old", forType: .string)
        #expect(ClipboardAction.copy("Draft: see you Tuesday", to: board))
        #expect(board.string(forType: .string) == "Draft: see you Tuesday")
    }
}

// MARK: - Accounts end to end, with fakes

@Suite @MainActor struct ConnectorAccountsTests {
    private func make(
        _ provider: ConnectorProvider, connector: HubConnector, store: FakeTokenStore = FakeTokenStore(), clock: TestClock = TestClock()
    ) -> (ConnectorAccounts, FakeConnectorHub, FakeTransport, FakeBrowser, FakeTokenStore) {
        let hub = FakeConnectorHub(ConnectorList(master: .init(enabled: true, source: "default"), connectors: [connector]))
        let transport = FakeTransport()
        let browser = FakeBrowser()
        let accounts = ConnectorAccounts(hub: hub, store: store, providers: [provider.id: provider], transport: transport, browser: browser, now: { clock.now })
        return (accounts, hub, transport, browser, store)
    }

    private func settle(_ accounts: ConnectorAccounts, _ connector: HubConnector) async {
        let end = Date().addingTimeInterval(10)
        while accounts.isBusy(connector), Date() < end { try? await Task.sleep(for: .milliseconds(5)) }
    }

    @Test func pkceSignInPushesNewThenKeepsTokensUnderTheAccount() async throws {
        let connector = oauthConnector()
        let clock = TestClock()
        let (accounts, hub, transport, browser, store) = make(.fake(.pkce), connector: connector, clock: clock)
        transport.answer("/token", 200, ["access_token": "acc-1", "refresh_token": "ref-1", "expires_in": 3600])
        browser.respond = { parts in
            let q = query(parts)
            #expect(q["code_challenge_method"] == "S256")
            #expect(q["code_challenge"]?.isEmpty == false)
            return URL(string: "nefarith://oauth/fake?code=the-code&state=\(q["state"] ?? "")")
        }
        await hub.setIdentify("u-42")
        accounts.signIn(connector)
        await settle(accounts, connector)
        #expect(accounts.phase(connector) == .idle)

        let exchange = try #require(transport.sent.first)
        #expect(exchange.form["grant_type"] == "authorization_code")
        #expect(exchange.form["code"] == "the-code")
        #expect(exchange.form["redirect_uri"] == "nefarith://oauth/fake")
        // The verifier sent hashes to the challenge the browser got.
        let opened = try #require(browser.opened.first)
        let challenge = query(try #require(URLComponents(url: opened, resolvingAgainstBaseURL: false)))["code_challenge"]
        let verifier = try #require(exchange.form["code_verifier"])
        #expect(PKCE.challenge(verifier, .s256) == challenge)

        let put = try #require(await hub.accountPuts.first)
        #expect(put.account == "new")
        #expect(put.values["token"] == .some("acc-1"))
        #expect(put.values["expires_at"] == .some(ConnectorTime.iso(clock.now.addingTimeInterval(3600))))
        #expect(put.values["refresh_token"] == nil, "the refresh token never leaves this Mac")

        #expect(store.token("fake.u-42.token") == "acc-1")
        #expect(store.token("fake.u-42.refresh_token") == "ref-1")
        #expect(accounts.scheduled["fake.u-42"] == clock.now.addingTimeInterval(3300))
    }

    @Test func aRedirectWithAnotherStateIsRefused() async {
        let connector = oauthConnector()
        let (accounts, hub, transport, browser, _) = make(.fake(.pkce), connector: connector)
        browser.respond = { _ in URL(string: "nefarith://oauth/fake?code=stolen&state=forged") }
        accounts.signIn(connector)
        await settle(accounts, connector)
        #expect(accounts.phase(connector) == .failed(SignInError.stateMismatch.message))
        #expect(transport.sent.isEmpty)
        #expect(await hub.accountPuts.isEmpty)
    }

    @Test func implicitTakesTheFragmentToken() async {
        let connector = oauthConnector(flow: "implicit")
        let (accounts, hub, _, browser, store) = make(.fake(.implicit), connector: connector)
        browser.respond = { parts in URL(string: "nefarith://oauth/fake#access_token=imp-1&expires_in=31536000&state=\(query(parts)["state"] ?? "")") }
        await hub.setIdentify("777")
        accounts.signIn(connector)
        await settle(accounts, connector)
        #expect(store.token("fake.777.token") == "imp-1")
        #expect(store.token("fake.777.refresh_token") == nil)
    }

    @Test func loopbackExchangesWithTheListenersAddress() async throws {
        let connector = oauthConnector(flow: "loopback")
        let (accounts, _, transport, browser, _) = make(.fake(.loopback), connector: connector)
        transport.answer("/token", 200, ["access_token": "g-1", "refresh_token": "gr-1", "expires_in": 3599])
        accounts.signIn(connector)
        await settle(accounts, connector)
        #expect(accounts.phase(connector) == .idle)
        let first = try #require(browser.opened.first)
        let opened = query(try #require(URLComponents(url: first, resolvingAgainstBaseURL: false)))
        #expect(opened["redirect_uri"] == "http://127.0.0.1:49152/callback")
        #expect(transport.sent.first?.form["redirect_uri"] == "http://127.0.0.1:49152/callback")
        #expect(transport.sent.first?.form["code"] == "loop-code")
    }

    @Test func deviceFlowShowsTheCodeThenPollsUntilYes() async throws {
        let connector = oauthConnector(flow: "device")
        let (accounts, hub, transport, _, store) = make(.fake(.device), connector: connector)
        transport.answer("/device", 200, ["device_code": "dev-1", "user_code": "WDJB-MJHT", "verification_uri": "https://auth.example/device-page", "expires_in": 900, "interval": 0])
        transport.answer("/token", 200, ["error": "authorization_pending"])
        transport.answer("/token", 200, ["error": "slow_down", "interval": 0])
        transport.answer("/token", 200, ["access_token": "gh-1", "token_type": "bearer"])
        await hub.setIdentify("9001")
        accounts.signIn(connector)
        var sawCode = false
        let end = Date().addingTimeInterval(10)
        while accounts.isBusy(connector), Date() < end {
            if case .device(let code) = accounts.phase(connector) { sawCode = code.userCode == "WDJB-MJHT" }
            try? await Task.sleep(for: .milliseconds(2))
        }
        #expect(sawCode)
        let polls = transport.sent.filter { $0.url.hasSuffix("/token") }
        #expect(polls.count == 3)
        #expect(polls.allSatisfy { $0.form["grant_type"] == "urn:ietf:params:oauth:grant-type:device_code" && $0.form["device_code"] == "dev-1" })
        #expect(store.token("fake.9001.token") == "gh-1")
        // GitHub's tokens don't expire: no refresh is set.
        #expect(accounts.scheduled["fake.9001"] == nil)
    }

    @Test func noClientIDNoSignIn() async {
        let connector = oauthConnector(clientID: nil)
        let (accounts, _, transport, browser, _) = make(.fake(.pkce), connector: connector)
        accounts.signIn(connector)
        await settle(accounts, connector)
        #expect(accounts.phase(connector) == .failed(SignInError.noClientID.message))
        #expect(browser.opened.isEmpty && transport.sent.isEmpty)
    }

    @Test func refreshPushesTheNewTokenAndKeepsTheOldRefreshToken() async throws {
        let clock = TestClock()
        let store = FakeTokenStore(["fake.u1.token": "old", "fake.u1.refresh_token": "r-1", "fake.u1.expires_at": ConnectorTime.iso(clock.now.addingTimeInterval(60))])
        let connector = oauthConnector(accounts: [.init(account: "u1", name: "You")])
        let (accounts, hub, transport, _, _) = make(.fake(.pkce, secret: true), connector: connector, store: store, clock: clock)
        store.save("shh", "fake.default.client_secret")
        transport.answer("/token", 200, ["access_token": "new", "expires_in": 3600])
        #expect(await accounts.refresh(connector, "u1"))
        let form = try #require(transport.sent.first?.form)
        #expect(form["grant_type"] == "refresh_token" && form["refresh_token"] == "r-1" && form["client_secret"] == "shh")
        #expect(store.token("fake.u1.token") == "new")
        #expect(store.token("fake.u1.refresh_token") == "r-1")
        let put = try #require(await hub.accountPuts.last)
        #expect(put.account == "u1" && put.values["token"] == .some("new"))
    }

    @Test func aRefusedRefreshMeansSignInAgain() async {
        let store = FakeTokenStore(["fake.u1.token": "old", "fake.u1.refresh_token": "r-1"])
        let account = HubConnector.Account(account: "u1", name: "You")
        let connector = oauthConnector(accounts: [account])
        let (accounts, hub, transport, _, _) = make(.fake(.pkce), connector: connector, store: store)
        transport.answer("/token", 400, ["error": "invalid_grant"])
        #expect(await !accounts.refresh(connector, "u1"))
        #expect(accounts.needsSignInAgain(connector, account))
        #expect(await hub.accountPuts.isEmpty)
    }

    @Test func noRefreshTokenMeansSignInAgain() async {
        let account = HubConnector.Account(account: "u1")
        let connector = oauthConnector(accounts: [account])
        let (accounts, _, transport, _, _) = make(.fake(.implicit), connector: connector, store: FakeTokenStore(["fake.u1.token": "imp"]))
        #expect(await !accounts.refresh(connector, "u1"))
        #expect(accounts.needsSignInAgain(connector, account))
        #expect(transport.sent.isEmpty)
    }

    @Test func hubStartPushesFreshTokensAndRefreshesDueOnes() async throws {
        let clock = TestClock()
        let store = FakeTokenStore([
            "fake.fresh.token": "f-1", "fake.fresh.expires_at": ConnectorTime.iso(clock.now.addingTimeInterval(3600)),
            "fake.due.token": "d-1", "fake.due.refresh_token": "dr", "fake.due.expires_at": ConnectorTime.iso(clock.now.addingTimeInterval(120)),
        ])
        let connector = oauthConnector(multi: true)
        let (accounts, hub, transport, _, _) = make(.fake(.pkce), connector: connector, store: store, clock: clock)
        transport.answer("/token", 200, ["access_token": "d-2", "expires_in": 3600])
        await accounts.hubConnected(ConnectorList(master: .init(enabled: true, source: "default"), connectors: [connector]))
        let puts = await hub.accountPuts
        #expect(puts.first { $0.account == "fresh" }?.values["token"] == .some("f-1"))
        #expect(puts.first { $0.account == "due" }?.values["token"] == .some("d-2"))
        #expect(transport.sent.count == 1)
        // The hub starting and the refresh are background work: neither may open the unlock window.
        #expect(await hub.asking.isEmpty)
        #expect(Set(await hub.quiet) == ["account:fake.fresh", "account:fake.due"])
    }

    @Test func hubAsksForARefresh() async {
        let store = FakeTokenStore(["fake.u1.token": "old", "fake.u1.refresh_token": "r-1"])
        let connector = oauthConnector(accounts: [.init(account: "u1")])
        let (accounts, hub, transport, _, _) = make(.fake(.pkce), connector: connector, store: store)
        transport.answer("/token", 200, ["access_token": "after-401", "expires_in": 3600])
        await accounts.hubAsksRefresh(try? await hub.list(), id: "fake", account: "u1")
        #expect(store.token("fake.u1.token") == "after-401")
        #expect(await hub.asking.isEmpty, "a refresh never asks to unlock")
        #expect(await hub.quiet == ["account:fake.u1"])
    }

    @Test func signOutDeletesOnTheHubAndClearsOnlyThatAccount() async {
        let store = FakeTokenStore(["fake.u1.token": "a", "fake.u1.refresh_token": "r", "fake.u2.token": "b", "fake.default.client_secret": "s"])
        let connector = oauthConnector(accounts: [.init(account: "u1"), .init(account: "u2")], multi: true)
        let (accounts, hub, _, _, _) = make(.fake(.pkce), connector: connector, store: store)
        let problem = await accounts.signOut(connector, "u1")
        #expect(problem == nil)
        #expect(await hub.deleted == ["fake.u1"])
        #expect(await hub.asking == ["delete:fake.u1"], "the owner's own sign-out may ask to unlock")
        #expect(store.token("fake.u1.token") == nil && store.token("fake.u1.refresh_token") == nil)
        #expect(store.token("fake.u2.token") == "b")
        #expect(store.token("fake.default.client_secret") == "s")
    }

    @Test func signOutWithTheHubDownStillForgetsHere() async {
        let store = FakeTokenStore(["fake.u1.token": "a"])
        let connector = oauthConnector(accounts: [.init(account: "u1")])
        let (accounts, hub, _, _, _) = make(.fake(.pkce), connector: connector, store: store)
        await hub.setListed(nil)
        let problem = await accounts.signOut(connector, "u1")
        #expect(problem == ConnectorAccounts.signOutHubDown)
        #expect(problem?.contains("restarts") == false, "the hub keeps accounts in its database, so a restart doesn't forget them")
        #expect(store.token("fake.u1.token") == nil)
    }

    @Test func theHubForgetsAccountsSignedOutWhileItWasDown() async {
        // u1 was signed out with the hub down: the hub still lists it, the Keychain has nothing.
        let store = FakeTokenStore(["fake.u2.token": "b", "fake.u2.expires_at": ConnectorTime.iso(TestClock().now.addingTimeInterval(3600))])
        let connector = oauthConnector(accounts: [.init(account: "u1"), .init(account: "u2")], multi: true)
        let (accounts, hub, _, _, _) = make(.fake(.pkce), connector: connector, store: store)
        await accounts.hubConnected(ConnectorList(master: .init(enabled: true, source: "default"), connectors: [connector]))
        #expect(await hub.deleted == ["fake.u1"])
        #expect(await hub.accountPuts.map(\.account) == ["u2"])
        #expect(await hub.asking.isEmpty)
        #expect(await hub.quiet == ["delete:fake.u1", "account:fake.u2"])
    }

    @Test func aTokenConnectorsAccountsAreLeftAlone() async {
        var plain = oauthConnector(accounts: [.init(account: "u1")])
        plain.auth = .init(kind: "token", provider: nil, flow: nil, scopes: [], multiAccount: false)
        let (accounts, hub, _, _, _) = make(.fake(.pkce), connector: plain)
        await accounts.hubConnected(ConnectorList(master: .init(enabled: true, source: "default"), connectors: [plain]))
        #expect(await hub.deleted.isEmpty)
    }

    private func gated(_ transport: GatedTransport, _ connector: HubConnector, store: FakeTokenStore) -> (ConnectorAccounts, FakeConnectorHub) {
        let hub = FakeConnectorHub(ConnectorList(master: .init(enabled: true, source: "default"), connectors: [connector]))
        let accounts = ConnectorAccounts(hub: hub, store: store, providers: ["fake": .fake(.pkce)], transport: transport, browser: FakeBrowser(), now: { TestClock().now })
        return (accounts, hub)
    }

    private func waitFor(_ condition: () -> Bool) async {
        let end = Date().addingTimeInterval(5)
        while !condition(), Date() < end { try? await Task.sleep(for: .milliseconds(5)) }
    }

    @Test func aRefreshThatAnswersAfterSignOutKeepsNothing() async {
        let store = FakeTokenStore(["fake.u1.token": "old", "fake.u1.refresh_token": "r-1"])
        let connector = oauthConnector(accounts: [.init(account: "u1")])
        let transport = GatedTransport(status: 200, json: ["access_token": "late", "refresh_token": "r-2", "expires_in": 3600])
        let (accounts, hub) = gated(transport, connector, store: store)
        let refresh = Task { await accounts.refresh(connector, "u1") }
        await waitFor { transport.arrived == 1 }
        #expect(await accounts.signOut(connector, "u1") == nil)
        transport.open()
        #expect(await refresh.value == false)
        #expect(store.accounts().filter { $0.hasPrefix("fake.u1.") }.isEmpty, "nothing kept for a signed-out account")
        #expect(await hub.accountPuts.isEmpty, "nothing pushed to the hub")
        #expect(await hub.deleted == ["fake.u1"])
        #expect(accounts.scheduled["fake.u1"] == nil && !accounts.hasTimer("fake", "u1"))
    }

    @Test func aRefreshThatFailsAfterSignOutDoesntRetry() async {
        for transport in [GatedTransport(status: 503), GatedTransport(unreachable: true)] {
            let store = FakeTokenStore(["fake.u1.token": "old", "fake.u1.refresh_token": "r-1"])
            let connector = oauthConnector(accounts: [.init(account: "u1")])
            let (accounts, _) = gated(transport, connector, store: store)
            let refresh = Task { await accounts.refresh(connector, "u1") }
            await waitFor { transport.arrived == 1 }
            await accounts.signOut(connector, "u1")
            transport.open()
            #expect(await refresh.value == false)
            #expect(!accounts.hasTimer("fake", "u1"), "no retry set after sign-out")
            #expect(!accounts.needsSignInAgain(connector, .init(account: "u1")))
        }
    }

    @Test func aRotatedRefreshTokenThatCantBeSavedAsksToSignInAgain() async throws {
        let store = FakeTokenStore(["fake.u1.token": "old", "fake.u1.refresh_token": "r-1"])
        store.failSaves = [".refresh_token"]
        let account = HubConnector.Account(account: "u1")
        let connector = oauthConnector(accounts: [account])
        let (accounts, hub, transport, _, _) = make(.fake(.pkce), connector: connector, store: store)
        transport.answer("/token", 200, ["access_token": "new", "refresh_token": "r-2", "expires_in": 3600])
        #expect(await !accounts.refresh(connector, "u1"))
        #expect(accounts.needsSignInAgain(connector, account))
        #expect(accounts.problem(connector, account) == "Couldn't save the new sign-in. Sign in again.")
        // The old refresh token was spent by the rotation: it's not kept to fail later.
        #expect(store.token("fake.u1.refresh_token") == nil)
        // The new access token still works until it expires.
        #expect(store.token("fake.u1.token") == "new")
        #expect(await hub.accountPuts.last?.values["token"] == .some("new"))
        #expect(accounts.scheduled["fake.u1"] == nil && !accounts.hasTimer("fake", "u1"))
    }

    @Test func aRefreshTokenThatDoesntRotateIsLeftAlone() async {
        let store = FakeTokenStore(["fake.u1.token": "old", "fake.u1.refresh_token": "r-1"])
        store.failSaves = [".refresh_token"]
        let account = HubConnector.Account(account: "u1")
        let connector = oauthConnector(accounts: [account])
        let (accounts, _, transport, _, _) = make(.fake(.pkce), connector: connector, store: store)
        transport.answer("/token", 200, ["access_token": "new", "refresh_token": "r-1", "expires_in": 3600])
        #expect(await accounts.refresh(connector, "u1"))
        #expect(!accounts.needsSignInAgain(connector, account))
        #expect(store.token("fake.u1.refresh_token") == "r-1")
    }

    @Test func aSignInWhoseRefreshTokenCantBeSavedSaysSo() async {
        let connector = oauthConnector()
        let (accounts, hub, transport, browser, store) = make(.fake(.pkce), connector: connector)
        store.failSaves = [".refresh_token"]
        transport.answer("/token", 200, ["access_token": "acc-1", "refresh_token": "ref-1", "expires_in": 3600])
        browser.respond = { parts in URL(string: "nefarith://oauth/fake?code=c&state=\(query(parts)["state"] ?? "")") }
        await hub.setIdentify("u-9")
        accounts.signIn(connector)
        await settle(accounts, connector)
        let account = HubConnector.Account(account: "u-9")
        #expect(accounts.needsSignInAgain(connector, account))
        #expect(accounts.problem(connector, account) == ConnectorAccounts.unsavedSignIn)
    }

    @Test func noProviderEntryMeansNotInThisVersion() {
        let connector = oauthConnector()
        let accounts = ConnectorAccounts(hub: FakeConnectorHub(nil), store: FakeTokenStore(), providers: [:], transport: FakeTransport(), browser: FakeBrowser())
        #expect(!accounts.canSignIn(connector))
        #expect(Set(ConnectorProviders.all.map(\.id)).count == ConnectorProviders.all.count, "one entry per provider")
    }

    @Test func allowChangesGoesToTheHub() async {
        let connector = oauthConnector()
        let hub = FakeConnectorHub(ConnectorList(master: .init(enabled: true, source: "default"), connectors: [connector]))
        let model = ConnectorsModel(hub: hub, store: FakeTokenStore(), configs: FakeConfigStore())
        await model.setAllowChanges(connector, true)
        #expect(await hub.allowChanges["fake"] == true)
    }

    @Test func askFirstGoesToTheHubAndDefaultsOn() async throws {
        let connector = oauthConnector()
        #expect(connector.askFirst, "a hub that doesn't send it asks first")
        let hub = FakeConnectorHub(ConnectorList(master: .init(enabled: true, source: "default"), connectors: [connector]))
        let model = ConnectorsModel(hub: hub, store: FakeTokenStore(), configs: FakeConfigStore())
        #expect(model.asksFirst(connector))
        await model.setAskFirst(connector, false)
        #expect(await hub.askFirst["fake"] == false)
        let decoded = try JSONDecoder().decode(HubConnector.self, from: Data(#"{"id":"c","name":"C","blurb":"b","enabled":true,"status":"ready","statusText":"On.","secrets":[],"actions":[{"id":"add","tier":"write","description":"Adds."}],"askFirst":false}"#.utf8))
        #expect(!decoded.askFirst)
        #expect(decoded.writes.map(\.id) == ["add"])
    }
}
