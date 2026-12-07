import Foundation

/// One connector as the hub lists it (`GET /api/connectors`, docs/apps/connectors.md). Never
/// carries a token: only whether each one is set, and where from.
struct HubConnector: Decodable, Sendable, Identifiable, Equatable {
    struct Secret: Decodable, Sendable, Equatable, Identifiable {
        let key: String
        let label: String
        let help: String?
        let set: Bool
        /// "mac", "env" or nil.
        let source: String?
        let envName: String?
        /// Doesn't block "ready" (a client secret some providers don't need).
        var optional: Bool = false
        var id: String { key }
    }

    /// One config value (an address, a client ID). For a connector with a token it's set only
    /// from this app or the hub's environment: a page can't change where the token goes.
    struct Field: Decodable, Sendable, Equatable, Identifiable {
        let key: String
        let label: String
        /// "url" or "text".
        let type: String
        let placeholder: String?
        let required: Bool
        let value: String
        /// "saved", "env" or nil.
        let source: String?
        let envName: String?
        var id: String { key }
    }

    /// Something it can do: `read` looks things up, `draft` makes something you can still throw
    /// away, `write` changes your data (asks first unless "Ask me first" is off).
    struct Action: Decodable, Sendable, Equatable, Identifiable {
        let id: String
        let tier: String
        let description: String
        /// The description for people (no parameter notes); older hubs don't send it.
        var summary: String?
        /// What Settings shows.
        var label: String { summary ?? (description.isEmpty ? id : description) }
    }

    /// How it's signed in to: nothing, a token typed by hand, or OAuth run by this app.
    struct Auth: Decodable, Sendable, Equatable {
        /// "none", "token" or "oauth".
        var kind: String
        var provider: String?
        /// "pkce", "implicit", "device" or "loopback".
        var flow: String?
        var scopes: [String] = []
        var multiAccount: Bool = false

        static let none = Auth(kind: "none")
        var isOAuth: Bool { kind == "oauth" }

        private enum CodingKeys: String, CodingKey { case kind, provider, flow, scopes, multiAccount }
        init(kind: String, provider: String? = nil, flow: String? = nil, scopes: [String] = [], multiAccount: Bool = false) {
            self.kind = kind
            self.provider = provider
            self.flow = flow
            self.scopes = scopes
            self.multiAccount = multiAccount
        }
        init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            kind = (try? c.decode(String.self, forKey: .kind)) ?? "none"
            provider = try? c.decodeIfPresent(String.self, forKey: .provider)
            flow = try? c.decodeIfPresent(String.self, forKey: .flow)
            scopes = (try? c.decodeIfPresent([String].self, forKey: .scopes)) ?? []
            multiAccount = (try? c.decodeIfPresent(Bool.self, forKey: .multiAccount)) ?? false
        }
    }

    /// A signed-in account, as the hub identified it. Never a token.
    struct Account: Decodable, Sendable, Equatable, Identifiable {
        /// The provider's stable user id, or "default".
        let account: String
        var name: String?
        var handle: String?
        var email: String?
        var avatarUrl: String?
        /// "connected", "needs_refresh", … as the hub says it.
        var status: String?
        var connectedAt: String?
        var id: String { account }

        /// The line under the name: the handle (as @handle) or the email.
        var detail: String? {
            if let handle, !handle.isEmpty { return handle.hasPrefix("@") ? handle : "@\(handle)" }
            if let email, !email.isEmpty { return email }
            return nil
        }

        /// What the row is called: the name, else the handle or email, else the id.
        var title: String {
            for value in [name, handle, email] { if let value, !value.isEmpty { return value } }
            return account
        }

        /// One or two letters for the picture's stand-in.
        var initials: String { Self.initials(title) }

        nonisolated static func initials(_ text: String) -> String {
            let words = text.split(whereSeparator: { $0 == " " || $0 == "." || $0 == "_" || $0 == "-" || $0 == "@" }).filter { !$0.isEmpty }
            let letters = words.prefix(2).compactMap { $0.first.map(String.init) }
            return letters.joined().uppercased().isEmpty ? "?" : letters.joined().uppercased()
        }

        var avatar: URL? {
            guard let avatarUrl, let url = URL(string: avatarUrl), url.scheme == "https" || url.scheme == "http" else { return nil }
            return url
        }
    }

    let id: String
    let name: String
    let blurb: String
    let enabled: Bool
    /// master_off, off, needs_secret, needs_config, error, ready.
    let status: String
    let statusText: String
    let secrets: [Secret]
    var config: [Field] = []
    var actions: [Action] = []
    /// ISO 8601, when she last read from it.
    var lastUsedAt: String?
    /// The last failed call or check, already cleaned of tokens by the hub.
    var lastError: String?
    /// system, day, media, coding, homelab, mail, calendar.
    var category: String = "system"
    /// An SF Symbol.
    var icon: String = "puzzlepiece.extension"
    /// Its page under docs/connectors/, e.g. "anilist.md".
    var docs: String?
    var auth: Auth = .none
    /// Drafts and writes may run (off by default; turned on only from this app).
    var allowChanges: Bool = false
    /// "Ask me first": a change is read back and waits for the owner's yes (on by default; turned off only
    /// from this app). Off, a change they ask for that names its event runs straight away.
    var askFirst: Bool = true
    var accounts: [Account] = []

    /// Its config is set here (or by the hub's environment), never from a page.
    var configHere: Bool { secrets.contains { !$0.optional || $0.set } || auth.isOAuth }

    /// What she can look up: the read actions.
    var reads: [Action] { actions.filter { $0.tier == "read" } }
    /// What she can change: drafts and writes.
    var changes: [Action] { actions.filter { $0.tier != "read" } }
    /// Changes to their data (not drafts): "Ask me first" is about these.
    var writes: [Action] { actions.filter { $0.tier == "write" } }

    /// Tokens typed by hand (not the client secret an OAuth app uses).
    var handTokens: [Secret] { auth.isOAuth ? [] : secrets }
    /// Setup for an OAuth connector: its client ID (config) and client secret (secret).
    var clientSecrets: [Secret] { auth.isOAuth ? secrets.filter { $0.key == "client_secret" } : [] }

    /// The client ID the owner registered, if it's set.
    var clientID: String? {
        guard let value = config.first(where: { $0.key == "client_id" })?.value, !value.isEmpty else { return nil }
        return value
    }

    /// Needs a client ID before anyone can sign in.
    var needsClientID: Bool { auth.isOAuth && config.contains { $0.key == "client_id" } && clientID == nil }

    /// The key a signed-in account's access token is pushed under: always `token` (the hub's
    /// decision; a sign-in connector's manifest lists only connector-wide secrets).
    var accessTokenKey: String { "token" }

    /// The last error, unless the status line already says it.
    var lastErrorLine: String? {
        guard let lastError, !lastError.isEmpty else { return nil }
        if status == "error", statusText.trimmingCharacters(in: .whitespaces) == lastError.trimmingCharacters(in: .whitespaces) { return nil }
        return lastError
    }

    var lastUsed: Date? { lastUsedAt.flatMap(ConnectorTime.date) }

    /// Apple Calendar: read through EventKit on this Mac, so it needs Calendar access here.
    var readsMacCalendar: Bool { id == "applecalendar" }

    /// Weather: uses where this Mac is (CoreLocation here), and keeps a list of places.
    var usesMacLocation: Bool { id == "weather" }

    /// The docs page on GitHub, for "How to get one".
    var docsURL: URL? { docs.flatMap(ConnectorDocs.url) }
}

extension HubConnector {
    init(id: String, name: String, blurb: String, enabled: Bool, status: String, statusText: String, secrets: [Secret], config: [Field] = []) {
        self.id = id
        self.name = name
        self.blurb = blurb
        self.enabled = enabled
        self.status = status
        self.statusText = statusText
        self.secrets = secrets
        self.config = config
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, blurb, enabled, status, statusText, secrets, config, actions, lastUsedAt, lastError
        case category, icon, docs, auth, allowChanges, askFirst, accounts
    }

    /// An older hub sends none of the newer fields; those read as their defaults.
    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        blurb = try c.decode(String.self, forKey: .blurb)
        enabled = try c.decode(Bool.self, forKey: .enabled)
        status = try c.decode(String.self, forKey: .status)
        statusText = try c.decode(String.self, forKey: .statusText)
        secrets = try c.decode([Secret].self, forKey: .secrets)
        config = try c.decodeIfPresent([Field].self, forKey: .config) ?? []
        actions = (try? c.decodeIfPresent([Action].self, forKey: .actions)) ?? []
        lastUsedAt = try? c.decodeIfPresent(String.self, forKey: .lastUsedAt)
        lastError = try? c.decodeIfPresent(String.self, forKey: .lastError)
        category = (try? c.decodeIfPresent(String.self, forKey: .category)) ?? "system"
        icon = (try? c.decodeIfPresent(String.self, forKey: .icon)) ?? "puzzlepiece.extension"
        docs = try? c.decodeIfPresent(String.self, forKey: .docs)
        auth = (try? c.decodeIfPresent(Auth.self, forKey: .auth)) ?? .none
        allowChanges = (try? c.decodeIfPresent(Bool.self, forKey: .allowChanges)) ?? false
        askFirst = (try? c.decodeIfPresent(Bool.self, forKey: .askFirst)) ?? true
        accounts = (try? c.decodeIfPresent([Account].self, forKey: .accounts)) ?? []
    }
}

extension HubConnector.Secret {
    private enum CodingKeys: String, CodingKey { case key, label, help, set, source, envName, optional }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        key = try c.decode(String.self, forKey: .key)
        label = try c.decode(String.self, forKey: .label)
        help = try? c.decodeIfPresent(String.self, forKey: .help)
        set = try c.decode(Bool.self, forKey: .set)
        source = try? c.decodeIfPresent(String.self, forKey: .source)
        envName = try? c.decodeIfPresent(String.self, forKey: .envName)
        optional = (try? c.decodeIfPresent(Bool.self, forKey: .optional)) ?? false
    }
}

/// Where each connector's page lives on GitHub (docs/connectors/<page>).
enum ConnectorDocs {
    /// From `git remote get-url origin`: git@github.com:Surajsm60720/nefarith.git.
    static let base = "https://github.com/Surajsm60720/nefarith/blob/main/docs/connectors/"

    nonisolated static func url(_ page: String) -> URL? {
        let clean = page.trimmingCharacters(in: .whitespaces)
        // Only a page name under docs/connectors/: never a path out of it or another site.
        guard !clean.isEmpty, !clean.contains(".."), !clean.contains("://"), !clean.hasPrefix("/"),
              clean.allSatisfy({ $0.isLetter || $0.isNumber || "-_./#".contains($0) }) else { return nil }
        return URL(string: base + clean)
    }
}

/// The groups the Connectors list shows, in this order.
enum ConnectorCategory: String, CaseIterable, Sendable {
    case system, media, coding, homelab, mail, calendar, day, other

    var title: String {
        switch self {
        case .system: "System"
        case .media: "Media"
        case .coding: "Coding"
        case .homelab: "Homelab"
        case .mail: "Mail"
        case .calendar: "Calendar"
        case .day: "Day"
        case .other: "Other"
        }
    }

    init(_ raw: String) { self = ConnectorCategory(rawValue: raw) ?? .other }

    /// The connectors grouped by category, groups in the order above, each group in the hub's order.
    nonisolated static func grouped(_ connectors: [HubConnector]) -> [(category: ConnectorCategory, connectors: [HubConnector])] {
        let byCategory = Dictionary(grouping: connectors) { ConnectorCategory($0.category) }
        return allCases.compactMap { category in
            guard let group = byCategory[category], !group.isEmpty else { return nil }
            return (category, group)
        }
    }
}

/// When a connector was last used, the way the window says it: "Today, 14:05", "Yesterday, 09:30", "3 Dec".
enum ConnectorTime {
    nonisolated static func date(_ iso: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
    }

    nonisolated static func iso(_ date: Date) -> String {
        ISO8601DateFormatter().string(from: date)
    }

    nonisolated static func words(_ date: Date, now: Date = Date(), calendar: Calendar = .current) -> String {
        let time = date.formatted(date: .omitted, time: .shortened)
        if calendar.isDate(date, inSameDayAs: now) { return "Today, \(time)" }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) { return "Yesterday, \(time)" }
        let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
        return sameYear ? date.formatted(.dateTime.day().month(.abbreviated)) : date.formatted(.dateTime.day().month(.abbreviated).year())
    }
}

/// What a Check said (`POST /api/connectors/:id/check`).
struct ConnectorCheck: Decodable, Sendable, Equatable {
    let ok: Bool
    var detail: String?
    var error: String?

    /// "Works." with its detail, or the hub's reason.
    var line: String {
        if ok { return detail.map { $0.isEmpty ? "Works." : "Works. \($0)" } ?? "Works." }
        return error.flatMap { $0.isEmpty ? nil : $0 } ?? "It didn't work."
    }
}

struct ConnectorList: Decodable, Sendable, Equatable {
    struct Master: Decodable, Sendable, Equatable {
        let enabled: Bool
        /// "default", "setting" (or "owner") or "env".
        let source: String
    }

    let master: Master
    let connectors: [HubConnector]

    /// "2 on", for the Connectors row.
    var onCount: Int { connectors.filter(\.enabled).count }
}
