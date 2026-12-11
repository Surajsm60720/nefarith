import Foundation
import Observation

/// Signed-in accounts for OAuth connectors: runs each sign-in, keeps the tokens in the Keychain
/// (`<id>.<account>.<key>`: the access token under the connector's token key, `refresh_token`,
/// `expires_at`), pushes access tokens with their expiry to the hub, refreshes them 5 minutes
/// before they run out or when the hub asks (`connectors {refresh: account}`), and signs out.
/// The hub only ever holds short-lived access tokens, in memory.
@MainActor
@Observable
final class ConnectorAccounts {
    /// Where a connector's sign-in is.
    enum Phase: Equatable, Sendable {
        case idle
        /// The browser sheet (or the system browser) is open.
        case browser
        /// Waiting for the owner to type this code at the provider's page.
        case device(DeviceCode)
        /// Got the tokens; the hub is finding out whose they are.
        case finishing
        case failed(String)
    }

    static let refreshKey = "refresh_token"
    static let expiresKey = "expires_at"

    private(set) var phases: [String: Phase] = [:]
    /// `<id>.<account>` whose refresh failed for good: the owner has to sign in again.
    private(set) var signInAgain: Set<String> = []
    /// `<id>.<account>` → why it needs signing in again, when there's more to say than that.
    private(set) var accountProblems: [String: String] = [:]

    @ObservationIgnored private let hub: any ConnectorHub
    @ObservationIgnored private let store: any ConnectorTokenStore
    @ObservationIgnored private let providers: [String: ConnectorProvider]
    @ObservationIgnored private let transport: any OAuthTransport
    @ObservationIgnored private let browser: any SignInBrowser
    @ObservationIgnored private let now: @Sendable () -> Date
    @ObservationIgnored private var flows: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var timers: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var refreshing: [String: Task<Bool, Never>] = [:]
    @ObservationIgnored private var failures: [String: Int] = [:]
    /// Bumped on sign-out: a refresh that started before it sees the change after every await
    /// and stops, so it never keeps, pushes or schedules tokens for an account that's gone.
    @ObservationIgnored private var generations: [String: Int] = [:]
    /// Called after an account was added, refreshed for good, or removed, so the list refetches.
    @ObservationIgnored var changed: () async -> Void = {}

    init(
        hub: any ConnectorHub,
        store: any ConnectorTokenStore,
        providers: [String: ConnectorProvider] = ConnectorProviders.byID,
        transport: any OAuthTransport = LiveOAuthTransport(),
        browser: (any SignInBrowser)? = nil,
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.hub = hub
        self.store = store
        self.providers = providers
        self.transport = transport
        self.browser = browser ?? LiveSignInBrowser()
        self.now = now
    }

    func phase(_ connector: HubConnector) -> Phase { phases[connector.id] ?? .idle }

    func isBusy(_ connector: HubConnector) -> Bool {
        switch phase(connector) {
        case .idle, .failed: false
        default: true
        }
    }

    func needsSignInAgain(_ connector: HubConnector, _ account: HubConnector.Account) -> Bool {
        signInAgain.contains("\(connector.id).\(account.account)") || account.status == "needs_signin"
    }

    /// What went wrong with this account, to show beside "Sign in again" (nil: nothing to add).
    func problem(_ connector: HubConnector, _ account: HubConnector.Account) -> String? {
        accountProblems["\(connector.id).\(account.account)"]
    }

    /// A refresh timer or retry is waiting for this account: for tests.
    func hasTimer(_ id: String, _ account: String) -> Bool { timers["\(id).\(account)"] != nil }

    /// Whether this app can sign in to it: a provider entry exists for it.
    func canSignIn(_ connector: HubConnector) -> Bool {
        connector.auth.provider.map { providers[$0] != nil } ?? false
    }

    /// Shows a phase without running a flow: for the screenshot renders.
    func show(_ phase: Phase, for id: String) { phases[id] = phase }

    // MARK: Sign in

    func signIn(_ connector: HubConnector) {
        guard !isBusy(connector) else { return }
        flows[connector.id]?.cancel()
        phases[connector.id] = .browser
        flows[connector.id] = Task { [weak self] in
            guard let self else { return }
            do {
                try await self.run(connector)
                self.phases[connector.id] = .idle
            } catch is CancellationError {
                self.phases[connector.id] = .idle
            } catch let error as SignInError {
                self.phases[connector.id] = error == .cancelled ? .idle : .failed(error.message)
            } catch {
                self.phases[connector.id] = .failed(SignInError.network.message)
            }
            self.flows[connector.id] = nil
        }
    }

    func cancel(_ connector: HubConnector) {
        flows[connector.id]?.cancel()
        flows[connector.id] = nil
        phases[connector.id] = .idle
    }

    func dismissFailure(_ connector: HubConnector) {
        if case .failed = phase(connector) { phases[connector.id] = .idle }
    }

    private func run(_ connector: HubConnector) async throws {
        guard let name = connector.auth.provider, let base = providers[name] else { throw SignInError.notBuilt(connector.name) }
        let provider = base.scoped(connector.auth.scopes)
        guard let clientID = connector.clientID else { throw SignInError.noClientID }
        let secret = provider.sendsClientSecret ? store.token(ConnectorTokens.account(connector.id, "client_secret")) : nil
        let tokens: OAuthTokens
        switch provider.flow {
        case .implicit:
            let state = PKCE.state()
            guard let redirect = provider.redirect,
                  let url = OAuthRequest.authorizeURL(provider, clientID: clientID, redirect: redirect, state: state, challenge: nil) else { throw SignInError.notBuilt(connector.name) }
            let back = try await browser.authorize(url, scheme: ConnectorProvider.callbackScheme)
            let params = try OAuthCallback.read(back, state: state, fragment: true, requireState: provider.echoesState)
            guard let got = OAuthTokens.fromFragment(params, now: now()) else { throw SignInError.provider("") }
            tokens = got
        case .pkce:
            let state = PKCE.state(), verifier = PKCE.verifier()
            guard let redirect = provider.redirect,
                  let url = OAuthRequest.authorizeURL(provider, clientID: clientID, redirect: redirect, state: state, challenge: PKCE.challenge(verifier, provider.challenge)) else { throw SignInError.notBuilt(connector.name) }
            let back = try await browser.authorize(url, scheme: ConnectorProvider.callbackScheme)
            let params = try OAuthCallback.read(back, state: state, fragment: false, requireState: provider.echoesState)
            tokens = try await exchange(provider, code: params["code"], redirect: redirect, verifier: verifier, clientID: clientID, secret: secret)
        case .loopback:
            let state = PKCE.state(), verifier = PKCE.verifier()
            let listener = try await browser.loopback(path: provider.loopbackPath, state: state)
            defer { listener.cancel() }
            guard let url = OAuthRequest.authorizeURL(provider, clientID: clientID, redirect: listener.redirectURI, state: state, challenge: PKCE.challenge(verifier, provider.challenge)) else { throw SignInError.notBuilt(connector.name) }
            browser.open(url)
            let params = try await withTaskCancellationHandler { try await listener.wait() } onCancel: { listener.cancel() }
            tokens = try await exchange(provider, code: params["code"], redirect: listener.redirectURI, verifier: verifier, clientID: clientID, secret: secret)
        case .device:
            tokens = try await device(connector, provider, clientID: clientID, secret: secret)
        }
        phases[connector.id] = .finishing
        try await adopt(connector, tokens)
    }

    private func exchange(_ provider: ConnectorProvider, code: String?, redirect: String, verifier: String, clientID: String, secret: String?) async throws -> OAuthTokens {
        guard let code, !code.isEmpty else { throw SignInError.provider("") }
        guard let tokenURL = provider.tokenURL else { throw SignInError.provider("") }
        var form = ["grant_type": "authorization_code", "code": code, "redirect_uri": redirect, "client_id": clientID, "code_verifier": verifier]
        if let secret { form["client_secret"] = secret }
        let answer: (status: Int, json: [String: Any])
        do { answer = try await transport.postJSON(tokenURL, form: form) } catch { throw SignInError.network }
        guard (200..<300).contains(answer.status), let tokens = OAuthTokens.parse(answer.json, now: now()) else {
            throw SignInError.provider(OAuthTokens.error(answer.json) ?? "")
        }
        return tokens
    }

    /// The device flow: get a code, show it, poll at the provider's pace until it says yes, no,
    /// or the code runs out.
    private func device(_ connector: HubConnector, _ provider: ConnectorProvider, clientID: String, secret: String?) async throws -> OAuthTokens {
        guard let deviceURL = provider.deviceURL, let tokenURL = provider.tokenURL else { throw SignInError.notBuilt(connector.name) }
        var form = ["client_id": clientID]
        if !provider.scopes.isEmpty { form["scope"] = provider.scopes.joined(separator: provider.scopeSeparator) }
        let start: (status: Int, json: [String: Any])
        do { start = try await transport.postJSON(deviceURL, form: form) } catch { throw SignInError.network }
        guard (200..<300).contains(start.status), let code = DeviceCode.parse(start.json, now: now()) else {
            throw SignInError.provider(OAuthTokens.error(start.json) ?? "")
        }
        phases[connector.id] = .device(code)
        var interval = code.interval
        while true {
            try await Task.sleep(for: .seconds(interval))
            var poll = ["client_id": clientID, "device_code": code.deviceCode, "grant_type": "urn:ietf:params:oauth:grant-type:device_code"]
            if let secret { poll["client_secret"] = secret }
            let answer: (status: Int, json: [String: Any])
            do { answer = try await transport.postJSON(tokenURL, form: poll) } catch {
                // A dropped connection isn't the end: keep waiting while the code is good.
                answer = (0, [:])
            }
            switch DevicePoll.decide(status: answer.status, json: answer.json, interval: interval, expiresAt: code.expiresAt, now: now()) {
            case .wait(let next): interval = next
            case .done(let tokens): return tokens
            case .failed(let error): throw error
            }
        }
    }

    /// Hands fresh tokens to the hub as a new account, learns whose they are, keeps them here.
    private func adopt(_ connector: HubConnector, _ tokens: OAuthTokens) async throws {
        let key = connector.accessTokenKey
        var values: [String: String?] = [key: tokens.access]
        if let expires = tokens.expiresAt { values[Self.expiresKey] = ConnectorTime.iso(expires) }
        let account: String
        do {
            account = try await hub.putAccountSecrets(connector.id, "new", values)
        } catch let refusal as ConnectorHubRefusal {
            throw SignInError.provider(refusal.message)
        } catch {
            throw SignInError.hubDown
        }
        guard !account.isEmpty, account != "new", !account.contains("/") else { throw SignInError.unidentified }
        let tag = "\(connector.id).\(account)"
        let kept = keep(connector.id, account, key: key, tokens)
        guard kept != .noAccess else { throw SignInError.keychain }
        failures[tag] = nil
        if kept == .noRefresh {
            // Signed in for now, but it can't be renewed: say so on the account.
            failed(tag, true)
        } else {
            signInAgain.remove(tag)
            accountProblems[tag] = nil
            schedule(connector.id, account, key: key, expiresAt: tokens.expiresAt)
        }
        await changed()
    }

    enum Kept: Equatable { case kept, noAccess, noRefresh }

    /// Saves the tokens in the Keychain. `.noRefresh`: the access token is saved but the refresh
    /// token isn't, and the old one is removed (a rotated refresh token works once, so the old
    /// one is spent).
    private func keep(_ id: String, _ account: String, key: String, _ tokens: OAuthTokens) -> Kept {
        guard store.save(tokens.access, ConnectorTokens.account(id, key, account: account)) else { return .noAccess }
        if let expires = tokens.expiresAt {
            store.save(ConnectorTime.iso(expires), ConnectorTokens.account(id, Self.expiresKey, account: account))
        } else {
            store.delete(ConnectorTokens.account(id, Self.expiresKey, account: account))
        }
        if let refresh = tokens.refresh, !store.save(refresh, ConnectorTokens.account(id, Self.refreshKey, account: account)) {
            store.delete(ConnectorTokens.account(id, Self.refreshKey, account: account))
            return .noRefresh
        }
        return .kept
    }

    static let unsavedSignIn = "Couldn't save the new sign-in. Sign in again."

    // MARK: Sign out

    /// Signs out on the hub and forgets the tokens here. With the hub down the tokens still go
    /// here, and the hub's record of the account (kept in its database) is removed the next time
    /// the app connects to it (`hubConnected`).
    @discardableResult
    func signOut(_ connector: HubConnector, _ account: String) async -> String? {
        let tag = "\(connector.id).\(account)"
        generations[tag, default: 0] += 1
        timers[tag]?.cancel()
        timers[tag] = nil
        scheduled[tag] = nil
        refreshing[tag]?.cancel()
        for name in store.accounts() {
            guard let parts = ConnectorTokens.parse(name), parts.id == connector.id, parts.account == account else { continue }
            store.delete(name)
        }
        signInAgain.remove(tag)
        accountProblems[tag] = nil
        failures[tag] = nil
        var problem: String?
        do {
            try await hub.deleteAccount(connector.id, account)
        } catch {
            problem = Self.signOutHubDown
        }
        await changed()
        return problem
    }

    static let signOutHubDown = "Signed out on this Mac. The hub couldn't be reached, so it still lists the account until this app next connects to it."

    // MARK: Refresh and push

    /// The accounts kept here for a connector, by the access-token key it uses.
    func storedAccounts(_ connector: HubConnector) -> [String] {
        let key = connector.accessTokenKey
        return store.accounts().compactMap { name in
            guard let parts = ConnectorTokens.parse(name), parts.id == connector.id, parts.key == key, parts.account != ConnectorTokens.defaultAccount else { return nil }
            return parts.account
        }.sorted()
    }

    /// The hub just started: send each OAuth account's access token (refreshed first if it's
    /// within 5 minutes of running out) and set its refresh for later.
    /// An account the hub lists with no access token in the Keychain was signed out while the
    /// hub was down: it's removed there too.
    func hubConnected(_ list: ConnectorList) async {
        for connector in list.connectors where connector.auth.isOAuth {
            let key = connector.accessTokenKey
            // A sign-in under way keeps its tokens only once the hub has named the account.
            if flows[connector.id] == nil {
                for listed in connector.accounts where listed.account != ConnectorTokens.defaultAccount {
                    guard !store.has(ConnectorTokens.account(connector.id, key, account: listed.account)) else { continue }
                    try? await hub.deleteAccount(connector.id, listed.account, askToUnlock: false)
                }
            }
            for account in storedAccounts(connector) {
                let expires = expiry(connector.id, account)
                if TokenRefresh.due(expires, now: now()) {
                    _ = await refresh(connector, account)
                    continue
                }
                guard let access = store.token(ConnectorTokens.account(connector.id, key, account: account)) else { continue }
                var values: [String: String?] = [key: access]
                if let expires { values[Self.expiresKey] = ConnectorTime.iso(expires) }
                _ = try? await hub.putAccountSecrets(connector.id, account, values, askToUnlock: false)
                schedule(connector.id, account, key: key, expiresAt: expires)
            }
        }
    }

    /// The hub got a 401 for this account (`connectors {refresh: account}`).
    func hubAsksRefresh(_ list: ConnectorList?, id: String, account: String) async {
        guard let connector = list?.connectors.first(where: { $0.id == id }), connector.auth.isOAuth else { return }
        _ = await refresh(connector, account)
    }

    /// Gets a new access token with the refresh token and pushes it. Without a refresh token, or
    /// when the provider says it's no longer good, the account shows "Sign in again". One
    /// refresh per account at a time.
    @discardableResult
    func refresh(_ connector: HubConnector, _ account: String) async -> Bool {
        let tag = "\(connector.id).\(account)"
        if let running = refreshing[tag] { return await running.value }
        let task = Task { [weak self] () -> Bool in
            guard let self else { return false }
            return await self.performRefresh(connector, account)
        }
        refreshing[tag] = task
        let ok = await task.value
        refreshing[tag] = nil
        return ok
    }

    private func performRefresh(_ connector: HubConnector, _ account: String) async -> Bool {
        let tag = "\(connector.id).\(account)"
        let generation = generations[tag, default: 0]
        // Signed out (or cancelled) while this was waiting: leave everything as sign-out left it.
        func current() -> Bool { !Task.isCancelled && generations[tag, default: 0] == generation }
        let key = connector.accessTokenKey
        guard let provider = connector.auth.provider.flatMap({ providers[$0] }), let tokenURL = provider.tokenURL,
              let clientID = connector.clientID,
              let refreshToken = store.token(ConnectorTokens.account(connector.id, Self.refreshKey, account: account)) else {
            signInAgain.insert(tag)
            return false
        }
        var form = ["grant_type": "refresh_token", "refresh_token": refreshToken, "client_id": clientID]
        if provider.sendsClientSecret, let secret = store.token(ConnectorTokens.account(connector.id, "client_secret")) { form["client_secret"] = secret }
        let answer: (status: Int, json: [String: Any])
        do {
            answer = try await transport.postJSON(tokenURL, form: form)
        } catch {
            guard current() else { return false }
            retryLater(connector, account)
            return false
        }
        guard current() else { return false }
        guard (200..<300).contains(answer.status), var tokens = OAuthTokens.parse(answer.json, now: now()) else {
            if answer.status >= 500 || answer.status == 429 {
                retryLater(connector, account)
            } else {
                // invalid_grant and friends: the sign-in is gone.
                failed(tag, false)
            }
            return false
        }
        // Providers that don't rotate refresh tokens leave it out (or send the same one): the one
        // kept stays as it is. A rotated one replaces it.
        let rotated = tokens.refresh != nil && tokens.refresh != refreshToken
        if !rotated { tokens.refresh = nil }
        switch keep(connector.id, account, key: key, tokens) {
        case .kept:
            failures[tag] = nil
            signInAgain.remove(tag)
            accountProblems[tag] = nil
        case .noAccess:
            // A rotated refresh token wasn't saved and the old one is spent: sign in again.
            // Otherwise the old one still works, so try again later.
            if rotated {
                store.delete(ConnectorTokens.account(connector.id, Self.refreshKey, account: account))
                failed(tag, true)
            } else {
                retryLater(connector, account)
            }
            return false
        case .noRefresh:
            // The new access token works until it expires; after that there's nothing to
            // refresh with, so say so now rather than fail quietly later.
            failed(tag, true)
        }
        var values: [String: String?] = [key: tokens.access]
        if let expires = tokens.expiresAt { values[Self.expiresKey] = ConnectorTime.iso(expires) }
        // A refresh runs on a timer or at the hub's request, never at the owner's: no unlock window.
        _ = try? await hub.putAccountSecrets(connector.id, account, values, askToUnlock: false)
        guard current() else { return false }
        if signInAgain.contains(tag) { return false }
        schedule(connector.id, account, key: key, expiresAt: tokens.expiresAt)
        return true
    }

    /// The tokens couldn't be saved: "Sign in again", with no refresh set.
    private func failed(_ tag: String, _ unsaved: Bool) {
        signInAgain.insert(tag)
        if unsaved { accountProblems[tag] = Self.unsavedSignIn }
        timers[tag]?.cancel()
        timers[tag] = nil
        scheduled[tag] = nil
    }

    private func retryLater(_ connector: HubConnector, _ account: String) {
        let tag = "\(connector.id).\(account)"
        // Signed out: nothing to retry. (Sign-out also removes the refresh token.)
        guard store.has(ConnectorTokens.account(connector.id, Self.refreshKey, account: account)) else { return }
        let count = (failures[tag] ?? 0) + 1
        failures[tag] = count
        timers[tag]?.cancel()
        let wait = TokenRefresh.retry(after: count)
        timers[tag] = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled, let self else { return }
            self.timers[tag] = nil
            _ = await self.refresh(connector, account)
        }
    }

    func expiry(_ id: String, _ account: String) -> Date? {
        store.token(ConnectorTokens.account(id, Self.expiresKey, account: account)).flatMap(ConnectorTime.date)
    }

    /// When this account's next refresh is set for (nil: none set).
    private(set) var scheduled: [String: Date] = [:]

    /// One sleeping task per account, woken 5 minutes before its token runs out. A token that
    /// never expires has none.
    private func schedule(_ id: String, _ account: String, key: String, expiresAt: Date?) {
        let tag = "\(id).\(account)"
        timers[tag]?.cancel()
        timers[tag] = nil
        guard let wait = TokenRefresh.wait(expiresAt, now: now()), let at = TokenRefresh.at(expiresAt) else {
            scheduled[tag] = nil
            return
        }
        scheduled[tag] = at
        timers[tag] = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled, let self else { return }
            self.timers[tag] = nil
            guard let list = try? await self.hub.list(), let connector = list.connectors.first(where: { $0.id == id }) else { return }
            _ = await self.refresh(connector, account)
        }
    }
}
