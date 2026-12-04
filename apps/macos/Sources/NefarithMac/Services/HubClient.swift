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
}

/// What the owner told setup about themselves. Kept here until the hub is running, then
/// saved as memories so the companions know it; editable later in the Memory panel.
@MainActor
@Observable
final class OwnerProfile {
    var name: String { didSet { save(); synced = false } }
    var birthday: Date? { didSet { save(); synced = false } }
    var wakePhrases: [Companion: String] { didSet { save(); synced = false } }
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
        synced = defaults.bool(forKey: "profile.synced")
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
