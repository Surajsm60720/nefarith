import Foundation
import Observation

/// Calls into the local hub. Only what the native app needs: the theatre does the rest.
enum HubClient {
    struct Failure: Error, LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    /// Save an owner-set preference memory (`name`, `birthday`, `wake.<id>`). Single-valued
    /// keys replace their old value, so saving again never duplicates.
    static func savePreference(key: String, content: String) async throws {
        var request = URLRequest(url: Services.hubURL.appending(path: "api/memories"), timeoutInterval: 5)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["kind": "preference", "key": key, "content": content])
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let body = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw Failure(message: body ?? "The hub couldn't save that (\(status)).")
        }
    }

    /// Archive the active memory under a single-valued key (a wake phrase the owner cleared),
    /// so it stops counting. Nothing under the key is fine.
    static func archivePreference(key: String) async throws {
        let (data, _) = try await URLSession.shared.data(for: URLRequest(url: Services.hubURL.appending(path: "api/memories"), timeoutInterval: 5))
        let list = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["memories"] as? [[String: Any]] ?? []
        for memory in list where memory["key"] as? String == key && (memory["status"] as? String ?? "active") == "active" {
            guard let id = memory["id"] as? Int else { continue }
            var request = URLRequest(url: Services.hubURL.appending(path: "api/memories/\(id)"), timeoutInterval: 5)
            request.httpMethod = "PATCH"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: ["status": "archived"])
            let (_, response) = try await URLSession.shared.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard (200..<300).contains(status) else { throw Failure(message: "The hub couldn't remove that phrase (\(status)).") }
        }
    }

    /// A reminder from the menu bar (`POST /api/reminders`). `at` goes as ISO 8601 with the
    /// Mac's offset, which the hub stores as a fixed instant.
    static func addReminder(text: String, at: Date, companion: Companion?) async throws {
        var body: [String: Any] = ["text": text, "at": isoWithOffset(at)]
        if let companion { body["agentId"] = companion.rawValue }
        try await post("api/reminders", body)
    }

    /// Something the companions should remember, saved as the owner's own memory (`POST /api/memories`).
    static func remember(_ content: String) async throws {
        try await post("api/memories", ["kind": "fact", "content": content])
    }

    nonisolated static func isoWithOffset(_ date: Date, timeZone: TimeZone = .current) -> String {
        let f = ISO8601DateFormatter()
        f.timeZone = timeZone
        f.formatOptions = [.withInternetDateTime]
        return f.string(from: date)
    }

    private static func post(_ path: String, _ body: [String: Any]) async throws {
        var request = URLRequest(url: Services.hubURL.appending(path: path), timeoutInterval: 5)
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
        guard (200..<300).contains(status) else {
            let message = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw Failure(message: message ?? "The hub couldn't save that (\(status)).")
        }
    }
}

/// What the owner told setup about themselves. Kept here until the hub is running, then
/// saved as memories so the companions know it; editable later in the Memory panel.
@MainActor
@Observable
final class OwnerProfile {
    var name: String { didSet { save(); synced = false } }
    var birthday: Date? { didSet { save(); synced = false } }
    var wakePhrases: [Companion: String] {
        didSet {
            clearedWake = clearedWake.union(Self.cleared(from: oldValue, to: wakePhrases))
                .subtracting(wakePhrases.filter { !Self.isBlank($0.value) }.keys)
            save()
            synced = false
        }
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

    func sync() async {
        guard !synced else { return }
        do {
            let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
            if !name.isEmpty { try await HubClient.savePreference(key: "name", content: "Name: \(name)") }
            if let birthday { try await HubClient.savePreference(key: "birthday", content: "Birthday: \(Self.birthdayText(birthday))") }
            for (companion, phrase) in wakePhrases {
                let p = phrase.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !p.isEmpty else { continue }
                try await HubClient.savePreference(key: "wake.\(companion.rawValue)", content: "Calls \(companion.shortName) with “\(p)”")
            }
            // A cleared phrase stops bringing her in: its memory is archived (still in Memory, not active).
            for companion in clearedWake.sorted(by: { $0.rawValue < $1.rawValue }) {
                try await HubClient.archivePreference(key: "wake.\(companion.rawValue)")
                clearedWake.remove(companion)
            }
            synced = true
            syncError = nil
        } catch {
            syncError = error.localizedDescription
        }
    }

    private func save() {
        defaults.set(name, forKey: "profile.name")
        if let birthday { defaults.set(birthday, forKey: "profile.birthday") } else { defaults.removeObject(forKey: "profile.birthday") }
        defaults.set(try? JSONEncoder().encode(wakePhrases), forKey: "profile.wake")
    }
}
