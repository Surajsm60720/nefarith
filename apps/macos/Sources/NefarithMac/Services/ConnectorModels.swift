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
        /// "url", "text" or "folder" (a folder is picked in its own card, never typed).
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
        /// A connector from a file: the inputs whose words she chooses, which go to its host as they are.
        var sendsWords: [String]?
        /// Read back and waits for your yes even with Ask me first off (older hubs don't send it).
        var alwaysAsk: Bool?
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

    /// Added from a manifest file (`kind: "plugin"`): where it goes, and the install its tokens belong to.
    struct Plugin: Decodable, Sendable, Equatable {
        /// A fresh id each time the file is added: its tokens and address are kept here under it.
        let install: String
        /// The fixed address from the file, or "" when you type it.
        var address: String = ""
        /// Where requests and tokens go: the file's host, or the host of the address you typed ("" before).
        var host: String = ""
        /// You type the address here (something on your network).
        var ownerTyped: Bool = false
        var installedAt: String?

        private enum CodingKeys: String, CodingKey { case install, address, host, ownerTyped, installedAt }
        init(install: String, address: String = "", host: String = "", ownerTyped: Bool = false, installedAt: String? = nil) {
            self.install = install
            self.address = address
            self.host = host
            self.ownerTyped = ownerTyped
            self.installedAt = installedAt
        }
        init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            install = try c.decode(String.self, forKey: .install)
            address = (try? c.decodeIfPresent(String.self, forKey: .address)) ?? ""
            host = (try? c.decodeIfPresent(String.self, forKey: .host)) ?? ""
            ownerTyped = (try? c.decodeIfPresent(Bool.self, forKey: .ownerTyped)) ?? false
            installedAt = try? c.decodeIfPresent(String.self, forKey: .installedAt)
        }
    }

    /// Files: a folder you picked here. She reads in it, and writes in it only when `mode` is "write".
    struct Folder: Decodable, Sendable, Equatable, Identifiable {
        let id: String
        let name: String
        let path: String
        /// "read" or "write".
        let mode: String
        /// Why it can't be used now (gone, moved, a link put in its place), or nil.
        var problem: String?

        var canWrite: Bool { mode == "write" }
    }

    /// LifeOS: the folder it syncs through, its last snapshot, and what became of the changes sent to it.
    /// Never the data itself.
    struct Sync: Decodable, Sendable, Equatable {
        struct Receipt: Decodable, Sendable, Equatable, Identifiable {
            let intentId: String
            /// "applied" or "rejected".
            let status: String
            var reason: String = ""
            /// ISO 8601, when LifeOS answered.
            var at: String?
            /// The read-back of the change it answered, when this hub sent it since it started.
            var change: String?
            var id: String { intentId }

            private enum CodingKeys: String, CodingKey { case intentId, status, reason, at, change }
            init(intentId: String, status: String, reason: String = "", at: String? = nil, change: String? = nil) {
                self.intentId = intentId
                self.status = status
                self.reason = reason
                self.at = at
                self.change = change
            }
            init(from decoder: any Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                intentId = try c.decode(String.self, forKey: .intentId)
                status = try c.decode(String.self, forKey: .status)
                reason = (try? c.decodeIfPresent(String.self, forKey: .reason)) ?? ""
                at = try? c.decodeIfPresent(String.self, forKey: .at)
                change = try? c.decodeIfPresent(String.self, forKey: .change)
            }
        }

        /// no_folder, folder_problem, waiting, ready, newer, unreadable.
        let state: String
        var folderName: String?
        var folder: String?
        var problem: String?
        /// ISO 8601: when LifeOS last wrote its snapshot.
        var exportedAt: String?
        var stale: Bool = false
        /// Changes sent that LifeOS hasn't picked up yet.
        var pending: Int = 0
        var lastRejection: Receipt?
        var receipts: [Receipt] = []

        private enum CodingKeys: String, CodingKey { case state, folderName, folder, problem, exportedAt, stale, pending, lastRejection, receipts }
        init(state: String, folderName: String? = nil, folder: String? = nil, problem: String? = nil, exportedAt: String? = nil, stale: Bool = false,
             pending: Int = 0, lastRejection: Receipt? = nil, receipts: [Receipt] = []) {
            self.state = state
            self.folderName = folderName
            self.folder = folder
            self.problem = problem
            self.exportedAt = exportedAt
            self.stale = stale
            self.pending = pending
            self.lastRejection = lastRejection
            self.receipts = receipts
        }
        init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            state = (try? c.decode(String.self, forKey: .state)) ?? "waiting"
            folderName = try? c.decodeIfPresent(String.self, forKey: .folderName)
            folder = try? c.decodeIfPresent(String.self, forKey: .folder)
            problem = try? c.decodeIfPresent(String.self, forKey: .problem)
            exportedAt = try? c.decodeIfPresent(String.self, forKey: .exportedAt)
            stale = (try? c.decodeIfPresent(Bool.self, forKey: .stale)) ?? false
            pending = (try? c.decodeIfPresent(Int.self, forKey: .pending)) ?? 0
            lastRejection = try? c.decodeIfPresent(Receipt.self, forKey: .lastRejection)
            receipts = (try? c.decodeIfPresent([Receipt].self, forKey: .receipts)) ?? []
        }

        var exported: Date? { exportedAt.flatMap(ConnectorTime.date) }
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
    /// Set when it was added from a manifest file.
    var plugin: Plugin?
    /// Files: the folders you picked (nil for every other connector).
    var folders: [Folder]?
    /// LifeOS: its sync folder and snapshot (nil for every other connector).
    var sync: Sync?

    /// Files: works only in folders you pick here.
    var usesFolders: Bool { folders != nil }

    /// Its config is set here (or by the hub's environment), never from a page.
    var configHere: Bool { plugin != nil || secrets.contains { !$0.optional || $0.set } || auth.isOAuth }

    /// Added from a manifest file: you can remove it.
    var isFromFile: Bool { plugin != nil }

    /// Where its tokens and address are kept on this Mac: the id, or for a file `<id>~<install>`,
    /// so a file added later under the same id never gets an older one's token.
    var keychainID: String { plugin.map { "\(id)~\($0.install)" } ?? id }

    /// What she can look up: the read actions.
    var reads: [Action] { actions.filter { $0.tier == "read" } }
    /// What she can change: drafts and writes.
    var changes: [Action] { actions.filter { $0.tier != "read" } }
    /// Changes to their data (not drafts): "Ask me first" is about these.
    var writes: [Action] { actions.filter { $0.tier == "write" } }
    /// Every change is read back and waits for your yes whatever Ask me first says (LifeOS).
    var alwaysAsks: Bool { !writes.isEmpty && writes.allSatisfy { $0.alwaysAsk == true } }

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
        case category, icon, docs, auth, allowChanges, askFirst, accounts, plugin, folders, sync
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
        plugin = try? c.decodeIfPresent(Plugin.self, forKey: .plugin)
        folders = try? c.decodeIfPresent([Folder].self, forKey: .folders)
        sync = try? c.decodeIfPresent(Sync.self, forKey: .sync)
    }
}

/// What a manifest file reaches and reads, as the hub checked it (`POST /api/connectors/manifests/check`),
/// shown before it's added.
struct ManifestPreview: Decodable, Sendable, Equatable {
    struct Secret: Decodable, Sendable, Equatable {
        let key: String
        let label: String
        var optional: Bool = false
    }

    struct Action: Decodable, Sendable, Equatable, Identifiable {
        let id: String
        let description: String
        /// "GET https://host/path/{param}?q={param}".
        let request: String
        /// The inputs whose words she chooses, which go to the host as they are (older hubs don't send it).
        var sends: [String] = []

        private enum CodingKeys: String, CodingKey { case id, description, request, sends }
        init(id: String, description: String, request: String, sends: [String] = []) {
            self.id = id
            self.description = description
            self.request = request
            self.sends = sends
        }
        init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            description = try c.decode(String.self, forKey: .description)
            request = try c.decode(String.self, forKey: .request)
            sends = (try? c.decodeIfPresent([String].self, forKey: .sends)) ?? []
        }
    }

    let id: String
    let name: String
    let description: String
    /// "en.wikipedia.org", or nil when you type the address.
    var host: String?
    var address: String?
    var ownerTyped: Bool = false
    var addressLabel: String?
    var secrets: [Secret] = []
    var actions: [Action] = []

    /// Where it connects, in a few words: the file's host, or "Your network" for an address you type
    /// (never the file's own label for it).
    var reaches: String {
        if !ownerTyped, let host, !host.isEmpty { return host }
        return "Your network"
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

    /// A file removed from the hub, by its install: the tokens kept for it here can go.
    struct Removed: Decodable, Sendable, Equatable {
        let id: String
        let install: String
        var keychainID: String { "\(id)~\(install)" }
    }

    let master: Master
    let connectors: [HubConnector]
    /// Files removed from this hub (older hubs don't send it).
    var removed: [Removed] = []
    /// Which hub this is (devices.ts): installs are matched to the hub they were seen on.
    var hub: String?

    private enum CodingKeys: String, CodingKey { case master, connectors, removed, hub }
    init(master: Master, connectors: [HubConnector], removed: [Removed] = [], hub: String? = nil) {
        self.master = master
        self.connectors = connectors
        self.removed = removed
        self.hub = hub
    }
    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        master = try c.decode(Master.self, forKey: .master)
        connectors = try c.decode([HubConnector].self, forKey: .connectors)
        removed = (try? c.decodeIfPresent([Removed].self, forKey: .removed)) ?? []
        hub = try? c.decodeIfPresent(String.self, forKey: .hub)
    }

    /// "2 on", for the Connectors row.
    var onCount: Int { connectors.filter(\.enabled).count }
}
