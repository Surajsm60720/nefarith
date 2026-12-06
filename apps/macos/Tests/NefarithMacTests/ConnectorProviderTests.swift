import Foundation
import Testing
@testable import NefarithMac

// The real provider entries (AniList, MyAnimeList, GitHub), checked against the shapes in each
// provider's docs, and a whole sign-in per provider against fakes. No network.

private func query(_ url: URL) -> [String: String] {
    let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
    return Dictionary(items.map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
}

/// A connector as the hub lists it: the provider its manifest names, a client ID, and (for
/// MyAnimeList) the optional client secret.
private func connector(_ id: String, provider: String, flow: String, clientSecret: Bool = false, accounts: [HubConnector.Account] = []) -> HubConnector {
    var secrets: [HubConnector.Secret] = [.init(key: "token", label: "Access token", help: nil, set: false, source: nil, envName: nil)]
    if clientSecret { secrets.append(.init(key: "client_secret", label: "Client secret", help: nil, set: false, source: nil, envName: nil, optional: true)) }
    var c = HubConnector(
        id: id, name: id.capitalized, blurb: "", enabled: true, status: "ready", statusText: "On.", secrets: secrets,
        config: [.init(key: "client_id", label: "Client ID", type: "text", placeholder: nil, required: true, value: "cid-\(id)", source: "saved", envName: nil)])
    c.auth = .init(kind: "oauth", provider: provider, flow: flow, scopes: [], multiAccount: false)
    c.accounts = accounts
    return c
}

/// A JWT with this payload (unsigned: only `exp` is read).
private func jwt(_ claims: [String: Any]) throws -> String {
    let body = PKCE.base64URL(try JSONSerialization.data(withJSONObject: claims))
    return "eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.\(body).c2lnbmF0dXJl"
}

private let malToken = "https://myanimelist.net/v1/oauth2/token"
private let githubDevice = "https://github.com/login/device/code"
private let githubToken = "https://github.com/login/oauth/access_token"

// MARK: - The entries

@Suite struct ProviderEntryTests {
    @Test func everyHubProviderHasAnEntry() throws {
        // The names the hub's manifests use (`auth.provider`).
        for (id, flow) in [("google", ConnectorProvider.Flow.loopback), ("anilist", .implicit), ("mal", .pkce), ("github", .device)] {
            #expect(try #require(ConnectorProviders.byID[id]).flow == flow)
        }
    }

    @Test func anilistAuthorizeURL() throws {
        let p = ConnectorProviders.anilist
        let url = try #require(OAuthRequest.authorizeURL(p, clientID: "12345", redirect: p.redirect, state: "st", challenge: nil))
        #expect(url.host() == "anilist.co" && url.path() == "/api/v2/oauth/authorize")
        let q = query(url)
        #expect(q["client_id"] == "12345")
        #expect(q["response_type"] == "token")
        #expect(q["redirect_uri"] == nil, "AniList uses the redirect registered on the client")
        #expect(q["scope"] == nil && q["code_challenge"] == nil)
        #expect(p.tokenURL == nil && !p.sendsClientSecret && !p.echoesState)
        #expect(p.redirect == "nefarith://oauth/anilist")
    }

    @Test func malAuthorizeURLSendsThePlainChallenge() throws {
        let p = ConnectorProviders.mal
        let verifier = PKCE.verifier()
        let url = try #require(OAuthRequest.authorizeURL(p, clientID: "mal-id", redirect: p.redirect, state: "st", challenge: PKCE.challenge(verifier, p.challenge)))
        #expect(url.absoluteString.hasPrefix("https://myanimelist.net/v1/oauth2/authorize?"))
        let q = query(url)
        #expect(q["response_type"] == "code")
        #expect(q["client_id"] == "mal-id")
        #expect(q["state"] == "st")
        #expect(q["redirect_uri"] == "nefarith://oauth/mal")
        #expect(q["code_challenge"] == verifier)
        #expect(q["code_challenge_method"] == "plain")
        #expect((43...128).contains(verifier.count))
        #expect(p.tokenURL?.absoluteString == malToken && p.sendsClientSecret)
    }

    @Test func githubIsTheDeviceFlowWithoutASecret() {
        let p = ConnectorProviders.github
        #expect(p.deviceURL?.absoluteString == githubDevice)
        #expect(p.tokenURL?.absoluteString == githubToken)
        #expect(p.scopes.isEmpty && !p.sendsClientSecret && p.authorizeURL == nil)
    }

    @Test func requestsAskForJSONAndCarryTheFormInTheBody() throws {
        let request = LiveOAuthTransport.request(try #require(URL(string: githubToken)), form: ["client_id": "Iv23li", "client_secret": "s"])
        #expect(request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Accept") == "application/json")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/x-www-form-urlencoded")
        #expect(request.url?.query() == nil, "nothing secret in the URL")
        #expect(String(decoding: request.httpBody ?? Data(), as: UTF8.self) == "client_id=Iv23li&client_secret=s")
    }
}

// MARK: - Real-shape answers

@Suite struct ProviderAnswerTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func anilistFragmentWithoutState() throws {
        let token = try jwt(["aud": "12345", "sub": "5123", "exp": 1_831_536_000])
        let url = try #require(URL(string: "nefarith://oauth/anilist#access_token=\(token)&token_type=Bearer&expires_in=31536000"))
        let params = try OAuthCallback.read(url, state: "ours", fragment: true, requireState: false)
        let tokens = try #require(OAuthTokens.fromFragment(params, now: now))
        #expect(tokens.access == token)
        #expect(tokens.refresh == nil)
        #expect(tokens.expiresAt == now.addingTimeInterval(31_536_000))
        // Still refused when a state comes back and isn't ours, or when the provider must echo it.
        let forged = try #require(URL(string: "nefarith://oauth/anilist#access_token=x&state=theirs"))
        #expect(throws: SignInError.stateMismatch) { try OAuthCallback.read(forged, state: "ours", fragment: true, requireState: false) }
        #expect(throws: SignInError.stateMismatch) { try OAuthCallback.read(url, state: "ours", fragment: true) }
        let denied = try #require(URL(string: "nefarith://oauth/anilist#error=access_denied"))
        #expect(throws: SignInError.denied) { try OAuthCallback.read(denied, state: "ours", fragment: true, requireState: false) }
    }

    @Test func anilistExpiryFromTheJWTWhenNoExpiresIn() throws {
        let token = try jwt(["sub": "5123", "exp": 1_831_536_000])
        let tokens = try #require(OAuthTokens.fromFragment(["access_token": token, "token_type": "Bearer"], now: now))
        #expect(tokens.expiresAt == Date(timeIntervalSince1970: 1_831_536_000))
        #expect(OAuthTokens.jwtExpiry("ghu_notajwt") == nil)
        #expect(OAuthTokens.jwtExpiry("a.b.c") == nil)
        #expect(OAuthTokens.jwtExpiry(try jwt(["sub": "1"])) == nil)
    }

    @Test func malTokenAndErrorShapes() throws {
        // https://myanimelist.net/apiconfig/references/authorization, step 4.
        let json: [String: Any] = ["token_type": "Bearer", "expires_in": 2_678_400, "access_token": "eyJ0eXAi.mal", "refresh_token": "def50200mal"]
        let tokens = try #require(OAuthTokens.parse(json, now: now))
        #expect(tokens == OAuthTokens(access: "eyJ0eXAi.mal", refresh: "def50200mal", expiresAt: now.addingTimeInterval(2_678_400)))
        // MyAnimeList's errors say it in `message`.
        let error: [String: Any] = ["error": "invalid_grant", "message": "The provided authorization grant is invalid", "hint": "Authorization code has expired"]
        #expect(OAuthTokens.parse(error, now: now) == nil)
        #expect(OAuthTokens.error(error) == "The provided authorization grant is invalid")
    }

    @Test func githubDeviceAndPollShapes() throws {
        // https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow
        let start = try #require(DeviceCode.parse(["device_code": "3584d83530557fdd1f46af8289938c8ef79f9dc5", "user_code": "WDJB-MJHT", "verification_uri": "https://github.com/login/device", "expires_in": 900, "interval": 5], now: now))
        #expect(start.userCode == "WDJB-MJHT" && start.shortURL == "github.com/login/device")
        #expect(start.verificationURLComplete == nil && start.interval == 5)
        let later = now.addingTimeInterval(900)
        let pending: [String: Any] = ["error": "authorization_pending", "error_description": "The authorization request is still pending.", "error_uri": "https://docs.github.com/developers/apps/authorizing-oauth-apps#error-codes-for-the-device-flow"]
        #expect(DevicePoll.decide(status: 200, json: pending, interval: 5, expiresAt: later, now: now) == .wait(5))
        #expect(DevicePoll.decide(status: 200, json: ["error": "slow_down", "interval": 10], interval: 5, expiresAt: later, now: now) == .wait(10))
        #expect(DevicePoll.decide(status: 200, json: ["error": "expired_token"], interval: 5, expiresAt: later, now: now) == .failed(.expired))
        #expect(DevicePoll.decide(status: 200, json: ["error": "token_expired"], interval: 5, expiresAt: later, now: now) == .failed(.expired))
        #expect(DevicePoll.decide(status: 200, json: ["error": "access_denied"], interval: 5, expiresAt: later, now: now) == .failed(.denied))
        guard case .failed(.provider(let why)) = DevicePoll.decide(status: 200, json: ["error": "device_flow_disabled"], interval: 5, expiresAt: later, now: now) else {
            Issue.record("device_flow_disabled should fail with a reason"); return
        }
        #expect(why.contains("Enable Device Flow"))
        let done: [String: Any] = ["access_token": "ghu_16C7e42F292c6912E7710c838347Ae178B4a", "expires_in": 28800, "refresh_token": "ghr_1B4a2e77838347a7E420ce178F2E7c6912E169246c34E1ccbF66C46812d16D5B1A9Dc86A1498", "refresh_token_expires_in": 15_897_600, "scope": "", "token_type": "bearer"]
        #expect(DevicePoll.decide(status: 200, json: done, interval: 5, expiresAt: later, now: now)
            == .done(OAuthTokens(access: "ghu_16C7e42F292c6912E7710c838347Ae178B4a", refresh: "ghr_1B4a2e77838347a7E420ce178F2E7c6912E169246c34E1ccbF66C46812d16D5B1A9Dc86A1498", expiresAt: now.addingTimeInterval(28800))))
    }
}

// MARK: - Whole sign-ins against fakes

@Suite @MainActor struct ProviderSignInTests {
    private func make(_ connector: HubConnector, store: FakeTokenStore = FakeTokenStore(), clock: TestClock = TestClock())
        -> (ConnectorAccounts, FakeConnectorHub, FakeTransport, FakeBrowser, FakeTokenStore) {
        let hub = FakeConnectorHub(ConnectorList(master: .init(enabled: true, source: "default"), connectors: [connector]))
        let transport = FakeTransport()
        let browser = FakeBrowser()
        // The real entries, as the app has them.
        let accounts = ConnectorAccounts(hub: hub, store: store, providers: ConnectorProviders.byID, transport: transport, browser: browser, now: { clock.now })
        return (accounts, hub, transport, browser, store)
    }

    private func settle(_ accounts: ConnectorAccounts, _ connector: HubConnector) async {
        let end = Date().addingTimeInterval(15)
        while accounts.isBusy(connector), Date() < end { try? await Task.sleep(for: .milliseconds(5)) }
    }

    // AniList

    @Test func anilistSignInPushesTheFragmentToken() async throws {
        let anilist = connector("anilist", provider: "anilist", flow: "implicit")
        let clock = TestClock()
        let (accounts, hub, transport, browser, store) = make(anilist, clock: clock)
        #expect(accounts.canSignIn(anilist))
        browser.respond = { _ in URL(string: "nefarith://oauth/anilist#access_token=al-jwt&token_type=Bearer&expires_in=31536000") }
        await hub.setIdentify("5123")
        accounts.signIn(anilist)
        await settle(accounts, anilist)
        #expect(accounts.phase(anilist) == .idle)
        let opened = query(try #require(browser.opened.first))
        #expect(opened["client_id"] == "cid-anilist" && opened["response_type"] == "token")
        #expect(transport.sent.isEmpty, "the implicit grant has no token request")
        let put = try #require(await hub.accountPuts.first)
        #expect(put.id == "anilist" && put.account == "new")
        #expect(put.values["token"] == .some("al-jwt"))
        #expect(put.values["expires_at"] == .some(ConnectorTime.iso(clock.now.addingTimeInterval(31_536_000))))
        #expect(store.token("anilist.5123.token") == "al-jwt")
        #expect(store.token("anilist.5123.refresh_token") == nil)
    }

    @Test func anilistRefreshMeansSignInAgain() async {
        let account = HubConnector.Account(account: "5123", name: "Mio")
        let anilist = connector("anilist", provider: "anilist", flow: "implicit", accounts: [account])
        let (accounts, hub, transport, _, _) = make(anilist, store: FakeTokenStore(["anilist.5123.token": "al-jwt"]))
        await accounts.hubAsksRefresh(try? await hub.list(), id: "anilist", account: "5123")
        #expect(accounts.needsSignInAgain(anilist, account))
        #expect(transport.sent.isEmpty)
        #expect(await hub.accountPuts.isEmpty)
    }

    @Test func anExpiredAnilistTokenIsNotPushedAndAsksToSignInAgain() async {
        let clock = TestClock()
        let account = HubConnector.Account(account: "5123")
        let anilist = connector("anilist", provider: "anilist", flow: "implicit", accounts: [account])
        let store = FakeTokenStore(["anilist.5123.token": "old", "anilist.5123.expires_at": ConnectorTime.iso(clock.now.addingTimeInterval(-60))])
        let (accounts, hub, transport, _, _) = make(anilist, store: store, clock: clock)
        await accounts.hubConnected(ConnectorList(master: .init(enabled: true, source: "default"), connectors: [anilist]))
        #expect(accounts.needsSignInAgain(anilist, account))
        #expect(transport.sent.isEmpty)
        #expect(await hub.accountPuts.isEmpty)
    }

    // MyAnimeList

    @Test func malSignInExchangesWithThePlainVerifierAndTheSecret() async throws {
        let mal = connector("myanimelist", provider: "mal", flow: "pkce", clientSecret: true)
        let clock = TestClock()
        let store = FakeTokenStore(["myanimelist.default.client_secret": "mal-secret"])
        let (accounts, hub, transport, browser, _) = make(mal, store: store, clock: clock)
        transport.answer(url: malToken, 200, ["token_type": "Bearer", "expires_in": 2_678_400, "access_token": "mal-acc", "refresh_token": "mal-ref"])
        browser.respond = { parts in
            let state = (parts.queryItems ?? []).first { $0.name == "state" }?.value ?? ""
            return URL(string: "nefarith://oauth/mal?code=def502mal&state=\(state)")
        }
        await hub.setIdentify("777")
        accounts.signIn(mal)
        await settle(accounts, mal)
        #expect(accounts.phase(mal) == .idle)

        let opened = query(try #require(browser.opened.first))
        let exchange = try #require(transport.sent.first)
        #expect(exchange.url == malToken)
        #expect(exchange.form["grant_type"] == "authorization_code")
        #expect(exchange.form["client_id"] == "cid-myanimelist")
        #expect(exchange.form["client_secret"] == "mal-secret")
        #expect(exchange.form["code"] == "def502mal")
        #expect(exchange.form["redirect_uri"] == opened["redirect_uri"] && opened["redirect_uri"] == "nefarith://oauth/mal")
        #expect(exchange.form["code_verifier"] == opened["code_challenge"], "plain: the challenge is the verifier")
        let put = try #require(await hub.accountPuts.first)
        #expect(put.values["token"] == .some("mal-acc"))
        #expect(put.values["expires_at"] == .some(ConnectorTime.iso(clock.now.addingTimeInterval(2_678_400))))
        #expect(store.token("myanimelist.777.token") == "mal-acc")
        #expect(store.token("myanimelist.777.refresh_token") == "mal-ref")
    }

    @Test func malWithoutASecretLeavesItOut() async throws {
        let mal = connector("myanimelist", provider: "mal", flow: "pkce", clientSecret: true)
        let (accounts, hub, transport, browser, _) = make(mal)
        transport.answer(url: malToken, 200, ["token_type": "Bearer", "expires_in": 3600, "access_token": "a", "refresh_token": "r"])
        browser.respond = { parts in URL(string: "nefarith://oauth/mal?code=c&state=\((parts.queryItems ?? []).first { $0.name == "state" }?.value ?? "")") }
        await hub.setIdentify("1")
        accounts.signIn(mal)
        await settle(accounts, mal)
        let form = try #require(transport.sent.first?.form)
        #expect(form["client_secret"] == nil)
    }

    @Test func malRefreshRotatesTheRefreshToken() async throws {
        let clock = TestClock()
        let mal = connector("myanimelist", provider: "mal", flow: "pkce", clientSecret: true, accounts: [.init(account: "777")])
        let store = FakeTokenStore([
            "myanimelist.777.token": "old", "myanimelist.777.refresh_token": "ref-1",
            "myanimelist.777.expires_at": ConnectorTime.iso(clock.now.addingTimeInterval(60)), "myanimelist.default.client_secret": "mal-secret",
        ])
        let (accounts, hub, transport, _, _) = make(mal, store: store, clock: clock)
        transport.answer(url: malToken, 200, ["token_type": "Bearer", "expires_in": 2_678_400, "access_token": "new", "refresh_token": "ref-2"])
        #expect(await accounts.refresh(mal, "777"))
        let form = try #require(transport.sent.first?.form)
        #expect(form == ["grant_type": "refresh_token", "refresh_token": "ref-1", "client_id": "cid-myanimelist", "client_secret": "mal-secret"])
        #expect(store.token("myanimelist.777.token") == "new")
        #expect(store.token("myanimelist.777.refresh_token") == "ref-2")
        let put = try #require(await hub.accountPuts.last)
        #expect(put.account == "777" && put.values["token"] == .some("new"))
        #expect(put.values["expires_at"] == .some(ConnectorTime.iso(clock.now.addingTimeInterval(2_678_400))))
    }

    @Test func malRefusedRefreshMeansSignInAgain() async {
        let account = HubConnector.Account(account: "777")
        let mal = connector("myanimelist", provider: "mal", flow: "pkce", accounts: [account])
        let (accounts, hub, transport, _, _) = make(mal, store: FakeTokenStore(["myanimelist.777.token": "old", "myanimelist.777.refresh_token": "gone"]))
        transport.answer(url: malToken, 401, ["error": "invalid_grant", "message": "The refresh token is invalid."])
        #expect(await !accounts.refresh(mal, "777"))
        #expect(accounts.needsSignInAgain(mal, account))
        #expect(await hub.accountPuts.isEmpty)
    }

    // GitHub

    @Test func githubDeviceSignInPushesAnEightHourToken() async throws {
        let github = connector("github", provider: "github", flow: "device")
        let clock = TestClock()
        let (accounts, hub, transport, _, store) = make(github, clock: clock)
        // Interval 1 keeps the test quick; GitHub says 5.
        transport.answer(url: githubDevice, 200, ["device_code": "3584d835", "user_code": "WDJB-MJHT", "verification_uri": "https://github.com/login/device", "expires_in": 900, "interval": 1])
        transport.answer(url: githubToken, 200, ["error": "authorization_pending", "error_description": "The authorization request is still pending."])
        transport.answer(url: githubToken, 200, ["access_token": "ghu_new", "expires_in": 28800, "refresh_token": "ghr_new", "refresh_token_expires_in": 15_897_600, "scope": "", "token_type": "bearer"])
        await hub.setIdentify("583231")
        accounts.signIn(github)
        var shown: DeviceCode?
        let end = Date().addingTimeInterval(15)
        while accounts.isBusy(github), Date() < end {
            if case .device(let code) = accounts.phase(github) { shown = code }
            try? await Task.sleep(for: .milliseconds(2))
        }
        #expect(accounts.phase(github) == .idle)
        #expect(shown?.userCode == "WDJB-MJHT")
        #expect(shown?.verificationURL.absoluteString == "https://github.com/login/device")

        let start = try #require(transport.sent.first)
        #expect(start.url == githubDevice && start.form == ["client_id": "cid-github"])
        let polls = transport.sent.filter { $0.url == githubToken }
        #expect(polls.count == 2)
        #expect(polls.allSatisfy { $0.form == ["client_id": "cid-github", "device_code": "3584d835", "grant_type": "urn:ietf:params:oauth:grant-type:device_code"] })
        let put = try #require(await hub.accountPuts.first)
        #expect(put.account == "new" && put.values["token"] == .some("ghu_new"))
        #expect(put.values["expires_at"] == .some(ConnectorTime.iso(clock.now.addingTimeInterval(28800))))
        #expect(store.token("github.583231.refresh_token") == "ghr_new")
        #expect(accounts.scheduled["github.583231"] == clock.now.addingTimeInterval(28800 - 300))
    }

    @Test func githubRefreshRotatesWithoutASecret() async throws {
        let github = connector("github", provider: "github", flow: "device", accounts: [.init(account: "583231")])
        let store = FakeTokenStore(["github.583231.token": "ghu_old", "github.583231.refresh_token": "ghr_1", "github.default.client_secret": "never-sent"])
        let (accounts, hub, transport, _, _) = make(github, store: store)
        transport.answer(url: githubToken, 200, ["access_token": "ghu_2", "expires_in": 28800, "refresh_token": "ghr_2", "refresh_token_expires_in": 15_897_600, "scope": "", "token_type": "bearer"])
        await accounts.hubAsksRefresh(try? await hub.list(), id: "github", account: "583231")
        let form = try #require(transport.sent.first?.form)
        #expect(form == ["client_id": "cid-github", "grant_type": "refresh_token", "refresh_token": "ghr_1"])
        #expect(store.token("github.583231.token") == "ghu_2")
        #expect(store.token("github.583231.refresh_token") == "ghr_2")
        #expect(await hub.accountPuts.last?.values["token"] == .some("ghu_2"))
    }

    @Test func githubBadRefreshTokenMeansSignInAgain() async {
        let account = HubConnector.Account(account: "583231")
        let github = connector("github", provider: "github", flow: "device", accounts: [account])
        let (accounts, hub, transport, _, _) = make(github, store: FakeTokenStore(["github.583231.token": "ghu_old", "github.583231.refresh_token": "ghr_used"]))
        // GitHub answers a spent refresh token with a 200 and an error.
        transport.answer(url: githubToken, 200, ["error": "bad_refresh_token", "error_description": "The refresh token passed is incorrect or expired."])
        #expect(await !accounts.refresh(github, "583231"))
        #expect(accounts.needsSignInAgain(github, account))
        #expect(await hub.accountPuts.isEmpty)
    }
}
