import Foundation
import Observation

/// Calls into the local hub. Only what the native app needs: the theatre does the rest.
enum HubClient {
    struct Failure: Error, LocalizedError {
        let message: String
        /// The lock is on and this Mac isn't unlocked (423).
        var locked = false
        var errorDescription: String? { message }

        static let locked = Failure(message: "Locked. Unlock to make changes.", locked: true)
    }

    /// A private route answered 423: tells the app (the lock's state, the unlock window) and
    /// returns the failure to throw.
    @discardableResult
    nonisolated static func sawLocked() -> Failure {
        Task { @MainActor in NotificationCenter.default.post(name: .nefarithLocked, object: nil) }
        return .locked
    }

    /// Save an owner-set preference memory (`name`, `birthday`, `wake.<id>`). Single-valued
    /// keys replace their old value, so saving again never duplicates.
    static func savePreference(key: String, content: String) async throws {
        var request = URLRequest.hub("api/memories", timeout: 5)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["kind": "preference", "key": key, "content": content])
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 423 { throw sawLocked() }
        guard (200..<300).contains(status) else {
            let body = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw Failure(message: body ?? "The hub couldn't save that (\(status)).")
        }
    }

    /// Archive the active memory under a single-valued key (a wake phrase the owner cleared),
    /// so it stops counting. Nothing under the key is fine.
    static func archivePreference(key: String) async throws {
        let (data, listed) = try await URLSession.shared.data(for: URLRequest.hub("api/memories", timeout: 5))
        // Locked: nothing can be read, so nothing counts as archived yet.
        if (listed as? HTTPURLResponse)?.statusCode == 423 { throw sawLocked() }
        let list = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["memories"] as? [[String: Any]] ?? []
        for memory in list where memory["key"] as? String == key && (memory["status"] as? String ?? "active") == "active" {
            guard let id = memory["id"] as? Int else { continue }
            var request = URLRequest.hub("api/memories/\(id)", timeout: 5)
            request.httpMethod = "PATCH"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: ["status": "archived"])
            let (_, response) = try await URLSession.shared.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if status == 423 { throw sawLocked() }
            guard (200..<300).contains(status) else { throw Failure(message: "The hub couldn't remove that phrase (\(status)).") }
        }
    }

    /// The owner's active preference memories that have a key, as (key, content); nil when the
    /// hub can't be reached.
    static func activePreferences() async -> [(key: String, content: String)]? {
        // Locked (423): nil, like an unreachable hub, so what's known is kept.
        guard let (data, response) = try? await URLSession.shared.data(for: URLRequest.hub("api/memories", timeout: 5)),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let list = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["memories"] as? [[String: Any]] else { return nil }
        return list.compactMap { memory in
            guard let key = memory["key"] as? String, let content = memory["content"] as? String,
                  (memory["status"] as? String ?? "active") == "active" else { return nil }
            return (key, content)
        }
    }

    /// A reminder from the menu bar (`POST /api/reminders`). `at` goes as ISO 8601 with the
    /// Mac's offset, which the hub stores as a fixed instant.
    static func addReminder(text: String, at: Date, companion: Companion?) async throws {
        var body: [String: Any] = ["text": text, "at": isoWithOffset(at)]
        if let companion { body["agentId"] = companion.rawValue }
        try await post("api/reminders", body)
    }

    /// A note from the menu bar, kept word for word in the Notes tab (`POST /api/notes`).
    static func addNote(_ text: String) async throws {
        try await post("api/notes", ["text": text])
    }

    nonisolated static func isoWithOffset(_ date: Date, timeZone: TimeZone = .current) -> String {
        let f = ISO8601DateFormatter()
        f.timeZone = timeZone
        f.formatOptions = [.withInternetDateTime]
        return f.string(from: date)
    }

    private static func post(_ path: String, _ body: [String: Any]) async throws {
        var request = URLRequest.hub(path, timeout: 5)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let data: Data, response: URLResponse
        do {
            (data, response) = try await URLSession.shared.data(for: request)
        } catch {
            throw Failure(message: "Can't reach the hub")
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 423 { throw sawLocked() }
        guard (200..<300).contains(status) else {
            let message = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw Failure(message: message ?? "The hub couldn't save that (\(status)).")
        }
    }
}

extension Notification.Name {
    /// A native call met the lock (423): the lock's state refreshes.
    static let nefarithLocked = Notification.Name("nefarithLocked")
}

// MARK: - Linked phones (Settings › iPhone)

/// The hub's device routes (apps/hub/device-routes.ts). All local-only; this Mac is always local.
extension HubClient {
    static func phoneAccess() async throws -> PhoneAccessStatus {
        try await send("api/devices/access", method: "GET", body: nil, fallback: "Phone access didn't load")
    }

    static func setPhoneAccess(tailnet: Bool, lan: Bool) async throws -> PhoneAccessStatus {
        try await send("api/devices/access", method: "PUT", body: ["tailnet": tailnet, "lan": lan], fallback: "That didn't save")
    }

    /// The live pairing code, shared with any other open Settings screen.
    static func newPairing() async throws -> PairingOffer {
        try await send("api/devices/pairing", method: "POST", body: nil, fallback: "Couldn't make a code")
    }

    static func linkedDevices() async throws -> [LinkedDevice] {
        struct List: Decodable { let devices: [LinkedDevice] }
        let list: List = try await send("api/devices", method: "GET", body: nil, fallback: "Linked devices didn't load")
        return list.devices
    }

    static func renameDevice(_ id: String, to name: String) async throws {
        struct Renamed: Decodable { let device: LinkedDevice }
        let _: Renamed = try await send("api/devices/\(id)", method: "PATCH", body: ["name": name], fallback: "Couldn't rename it")
    }

    static func removeDevice(_ id: String) async throws {
        struct Removed: Decodable { let removed: String }
        let _: Removed = try await send("api/devices/\(id)", method: "DELETE", body: nil, fallback: "Couldn't remove it")
    }

    private static func send<T: Decodable>(_ path: String, method: String, body: [String: Any]?, fallback: String) async throws -> T {
        var request = URLRequest.hub(path, timeout: 8)
        request.httpMethod = method
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let data: Data, response: URLResponse
        do {
            // Linking phones is the owner's: locked, it asks to unlock and goes again.
            (data, response) = try await LockGate.data(for: request, reason: "change linked phones")
        } catch {
            throw Failure(message: "Can't reach the hub")
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 423 { throw Failure(message: "Locked. Unlock to change linked phones.", locked: true) }
        guard (200..<300).contains(status) else {
            let message = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw Failure(message: message ?? "\(fallback) (\(status)).")
        }
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw Failure(message: "\(fallback): the hub's answer didn't make sense.")
        }
    }
}

/// What the owner told setup about themselves. Kept here until the hub is running, then
/// saved as memories so the companions know it; editable later in the Memory panel.
@MainActor
@Observable
final class OwnerProfile {
    var name: String { didSet { save(); edited() } }
    var birthday: Date? { didSet { save(); edited() } }
    var wakePhrases: [Companion: String] {
        didSet {
            clearedWake = clearedWake.union(Self.cleared(from: oldValue, to: wakePhrases))
                .subtracting(wakePhrases.filter { !Self.isBlank($0.value) }.keys)
            save()
            edited()
        }
    }
    /// What the owner calls each companion, as typed in Settings › Shortcuts. Every companion
    /// has a `name.<id>` memory on the hub ("Calls Capella “Ellie”"); an edit here replaces it,
    /// and an empty field means her default.
    var shortNames: [Companion: String] {
        didSet {
            guard !adopting else { return }
            editedNames.formUnion(Companion.allCases.filter { (oldValue[$0] ?? "") != (shortNames[$0] ?? "") })
            save()
            edited()
        }
    }
    /// Names edited here that haven't reached the hub yet.
    private(set) var editedNames: Set<Companion> {
        didSet { defaults.set(editedNames.map(\.rawValue).sorted(), forKey: "profile.namesEdited") }
    }
    /// Bumped on every edit, so a sync only counts as done if nothing changed while it ran,
    /// and Settings waits for typing to stop (`.task(id: revision)`).
    private(set) var revision = 0
    /// True while taking names from the hub, so they aren't sent straight back.
    private var adopting = false
    private var syncing = false

    private func edited() {
        revision &+= 1
        synced = false
    }

    /// Longest short name. Kept in step with `SHORT_NAME_MAX` in apps/hub/cast-names.ts.
    nonisolated static let shortNameLimit = 24

    /// What the owner calls her now: their name for her if it can be hers, or her default.
    func callName(_ c: Companion) -> String {
        Self.callNames(shortNames)[c] ?? c.shortName
    }

    /// Every companion's name as it would be saved: the typed one when it can be hers, else the default.
    nonisolated static func callNames(_ typed: [Companion: String]) -> [Companion: String] {
        let given = typed.mapValues(tidy).filter { !$0.value.isEmpty }
        var out: [Companion: String] = [:]
        for c in Companion.allCases {
            if let name = given[c], problem(for: c, name, names: given.filter { $0.key != c }) == nil {
                out[c] = name
            } else {
                out[c] = c.shortName
            }
        }
        return out
    }

    /// The owner's names that differ from the defaults (any case), for the wake matcher.
    var customShortNames: [Companion: String] { Self.custom(shortNames) }

    nonisolated static func custom(_ names: [Companion: String]) -> [Companion: String] {
        callNames(names).filter { fold($0.value) != fold($0.key.shortName) }
    }

    /// Why a name can't be hers, or nil. The same rules as `checkShortName` in apps/hub/address.ts
    /// and apps/web/src/shortNames.ts: one to three words, letters first, at least two letters;
    /// not a greeting, filler or a word that follows a name; and not a name another companion
    /// goes by (her full name, default or chosen short name, or one of her built-in forms).
    /// `names`: what the others go by now.
    nonisolated static func problem(for c: Companion, _ raw: String, names: [Companion: String]) -> String? {
        let name = tidy(raw)
        guard !name.isEmpty else { return nil }
        let words = name.split(separator: " ")
        let letters = name.filter(\.isLetter).count
        guard name.count <= shortNameLimit, words.count <= 3, letters >= 2, name.first?.isLetter == true,
              name.allSatisfy({ $0.isLetter || $0.isNumber || $0 == " " || $0 == "'" || $0 == "-" || $0.unicodeScalars.allSatisfy { $0.properties.generalCategory == .nonspacingMark } })
        else { return "Use a short name: up to three words, letters first." }
        let folded = fold(name)
        let foldedWords = folded.split(separator: " ").map(String.init)
        if foldedWords.allSatisfy(WakeMatcher.filler.contains) || followWords.contains(folded) || folded.hasPrefix("plea")
            || folded.wholeMatch(of: /any (thoughts|ideas?|news|updates?|questions|tips|suggestions)|is that/) != nil {
            return "“\(name)” would be heard as part of a sentence. Pick another."
        }
        for other in Companion.allCases where other != c {
            if let taken = [other.fullName, other.shortName, names[other]].compactMap({ $0 }).first(where: { fold($0) == folded }) {
                return "\(other.fullName) already goes by \(taken)."
            }
            if builtInForms[other]?.contains(folded) == true { return "\(other.fullName) already goes by \(name)." }
        }
        return nil
    }

    /// Spaces collapsed and compatibility forms folded: the name as kept.
    nonisolated static func tidy(_ raw: String) -> String {
        raw.precomposedStringWithCompatibilityMapping.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// For comparing names: lowercase, without accents ("Zoë" is "zoe").
    nonisolated static func fold(_ name: String) -> String {
        tidy(name).folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_US")).lowercased()
    }

    /// Words that usually follow a name (`ADDRESS_FOLLOW` in apps/hub/address.ts): "Will, you there?" is a sentence.
    nonisolated static let followWords: Set<String> = [
        "you", "u", "ya", "can", "could", "would", "will", "please", "pls", "plz", "are", "r", "come", "take", "help", "what", "whats", "what's",
        "where", "do", "did", "get", "hear", "listen", "wake", "i", "i'm", "im", "we", "let's", "lets", "look", "check", "tell", "got", "ready",
        "there", "anything", "thoughts", "both", "y'all", "guys", "too", "over", "here", "quick", "real", "have", "need", "want",
    ]

    /// The forms each companion answers to besides her names (`BASE_ALIASES` in apps/hub/address.ts).
    nonisolated static let builtInForms: [Companion: Set<String>] = [
        .nef: ["nef", "neff", "nev", "neph", "nefarith", "nepharith", "ネファリス", "ネフ"],
        .yuri: ["yuri", "yury", "yuli", "uri", "ユリ", "ゆり"],
        .capella: ["capella", "capela", "kapella", "ellie", "elly", "elli", "eli", "カペラ", "エリー"],
        .amethyst: ["amethyst", "amy", "amie", "aimee", "aimie", "ami", "アメジスト", "エイミー", "アミー"],
        .sonora: ["sonora", "sunny", "sonny", "sony", "ソノラ", "サニー"],
    ]

    /// The `name.<id>` memories in a list of preferences.
    nonisolated static func shortNames(in list: [(key: String, content: String)]) -> [Companion: String] {
        var out: [Companion: String] = [:]
        for (key, content) in list where key.hasPrefix("name.") {
            guard let c = Companion(rawValue: String(key.dropFirst("name.".count))),
                  let name = WakeMatcher.shortName(fromMemory: content) else { continue }
            out[c] = name
        }
        return out
    }

    /// The hub's names win once everything here has reached it: one set by asking her, or edited
    /// in Memory, shows up in Settings. Edits still on their way to the hub are kept.
    func adoptHubShortNames(_ hub: [Companion: String]) {
        guard synced, editedNames.isEmpty, !hub.isEmpty else { return }
        var next = shortNames
        for (c, name) in hub { next[c] = name }
        guard next != shortNames else { return }
        adopting = true
        shortNames = next
        adopting = false
        save()
    }

    /// Phrases the owner cleared whose `wake.<id>` memory still has to be archived on the hub.
    private(set) var clearedWake: Set<Companion> {
        didSet { defaults.set(clearedWake.map(\.rawValue).sorted(), forKey: "profile.wakeCleared") }
    }
    private(set) var synced: Bool { didSet { defaults.set(synced, forKey: "profile.synced") } }
    private(set) var syncError: String?

    private let defaults = UserDefaults.standard

    init() {
        name = defaults.string(forKey: "profile.name") ?? ""
        birthday = defaults.object(forKey: "profile.birthday") as? Date
        if let data = defaults.data(forKey: "profile.wake"),
           let decoded = try? JSONDecoder().decode([Companion: String].self, from: data) {
            wakePhrases = decoded
        } else {
            wakePhrases = [:]
        }
        clearedWake = Set((defaults.stringArray(forKey: "profile.wakeCleared") ?? []).compactMap(Companion.init(rawValue:)))
        if let data = defaults.data(forKey: "profile.shortNames"),
           let decoded = try? JSONDecoder().decode([Companion: String].self, from: data) {
            shortNames = decoded
        } else {
            shortNames = [:]
        }
        editedNames = Set((defaults.stringArray(forKey: "profile.namesEdited") ?? []).compactMap(Companion.init(rawValue:)))
        synced = defaults.bool(forKey: "profile.synced")
    }

    nonisolated static func isBlank(_ phrase: String) -> Bool {
        phrase.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// Companions whose phrase was set and is now empty or gone.
    nonisolated static func cleared(from old: [Companion: String], to new: [Companion: String]) -> Set<Companion> {
        Set(old.filter { !isBlank($0.value) && isBlank(new[$0.key] ?? "") }.keys)
    }

    /// "14 March": day and month only; the year is nobody's business unless they say.
    static func birthdayText(_ date: Date) -> String {
        date.formatted(.dateTime.day().month(.wide))
    }

    /// Sends what changed to the hub. Done only if nothing was edited meanwhile; if something
    /// was, it goes again with the newer values.
    func sync() async {
        guard !synced, !syncing else { return }
        syncing = true
        defer { syncing = false }
        while !synced {
            let started = revision
            guard await syncOnce() else { return }
            if revision == started { synced = true }
        }
    }

    private func syncOnce() async -> Bool {
        do {
            let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
            if !name.isEmpty { try await HubClient.savePreference(key: "name", content: "Name: \(name)") }
            if let birthday { try await HubClient.savePreference(key: "birthday", content: "Birthday: \(Self.birthdayText(birthday))") }
            for (companion, phrase) in wakePhrases {
                let p = phrase.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !p.isEmpty else { continue }
                try await HubClient.savePreference(key: "wake.\(companion.rawValue)", content: "Calls \(companion.fullName) with “\(p)”")
            }
            // A cleared phrase stops bringing her in: its memory is archived (still in Memory, not active).
            for companion in clearedWake.sorted(by: { $0.rawValue < $1.rawValue }) {
                try await HubClient.archivePreference(key: "wake.\(companion.rawValue)")
                clearedWake.remove(companion)
            }
            // Each name edited here, defaults included: what's in the field (or her default when
            // it's empty) replaces her `name.<id>` memory. One that can't be hers waits for a fix.
            for companion in editedNames.sorted(by: { $0.rawValue < $1.rawValue }) {
                let typed = shortNames[companion] ?? ""
                let others = shortNames.mapValues(Self.tidy).filter { $0.key != companion && !$0.value.isEmpty }
                guard Self.problem(for: companion, typed, names: others) == nil else { continue }
                let name = Self.tidy(typed).isEmpty ? companion.shortName : Self.tidy(typed)
                try await HubClient.savePreference(key: "name.\(companion.rawValue)", content: "Calls \(companion.fullName) “\(name)”")
                if (shortNames[companion] ?? "") == typed { editedNames.remove(companion) }
            }
            syncError = nil
            return true
        } catch {
            syncError = error.localizedDescription
            return false
        }
    }

    private func save() {
        defaults.set(name, forKey: "profile.name")
        if let birthday { defaults.set(birthday, forKey: "profile.birthday") } else { defaults.removeObject(forKey: "profile.birthday") }
        defaults.set(try? JSONEncoder().encode(wakePhrases), forKey: "profile.wake")
        defaults.set(try? JSONEncoder().encode(shortNames), forKey: "profile.shortNames")
    }
}
