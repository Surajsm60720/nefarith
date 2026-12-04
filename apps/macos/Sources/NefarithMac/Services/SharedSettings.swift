import Foundation

/// Settings the hub keeps for every surface (`GET/PATCH /api/settings`, apps/hub/settings.ts):
/// the voice set, appearance and the chat backend. The Mac keeps a copy in its preferences so it works before
/// the hub is up; the hub's owner-set value is the truth once it is.
struct HubSettings: Decodable, Sendable {
    struct Resolved: Decodable, Sendable {
        let value: String
        /// "owner" (someone set it in an app), "env" or "default".
        let source: String
        var ownerSet: Bool { source == "owner" }
    }
    struct ResolvedChat: Decodable, Sendable {
        let value: ChatChoice
        let source: String
        var ownerSet: Bool { source == "owner" }
    }
    let speech: Resolved
    let appearance: Resolved
    /// Missing on a hub from before chat providers.
    let chat: ResolvedChat?
}

enum SharedSettings {
    static func fetch() async throws -> HubSettings {
        let request = URLRequest(url: Services.hubURL.appending(path: "api/settings"), timeoutInterval: 4)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw HubClient.Failure(message: "The hub didn't return its settings.") }
        return try JSONDecoder().decode(HubSettings.self, from: data)
    }

    static func update(_ patch: [String: String]) async throws {
        try await send(try JSONSerialization.data(withJSONObject: patch))
    }

    /// The chat backend every surface uses. Keys never go here: they reach the hub as
    /// environment when this app starts it.
    static func updateChat(_ choice: ChatChoice) async throws {
        try await send(try JSONEncoder().encode(["chat": choice]))
    }

    private static func send(_ body: Data) async throws {
        var request = URLRequest(url: Services.hubURL.appending(path: "api/settings"), timeoutInterval: 4)
        request.httpMethod = "PATCH"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        let (_, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else { throw HubClient.Failure(message: "The hub didn't take that setting (\(status)).") }
    }

    /// Once the hub is up: a value someone set on any surface wins; otherwise the Mac's own
    /// choice (from setup or an earlier session) is sent, so every surface starts from it.
    /// Runs at launch and whenever Settings opens.
    @MainActor
    static func reconcile(_ model: AppModel) async {
        guard let hub = try? await fetch() else { return }
        let prefs = model.prefs
        var push: [String: String] = [:]
        if hub.speech.ownerSet, let pack = VoicePack(speechSlot: hub.speech.value) {
            if prefs.voicePack != pack {
                prefs.voicePack = pack
                // Changed on another surface: load or drop the expressive model to match.
                await model.services.restartVoice(repo: model.repo)
            }
        } else {
            push["speech"] = prefs.voicePack.speechSlot
        }
        if hub.appearance.ownerSet, let mode = AppearanceMode(rawValue: hub.appearance.value) {
            if prefs.appearance != mode { prefs.appearance = mode }
        } else {
            push["appearance"] = prefs.appearance.rawValue
        }
        if !push.isEmpty { try? await update(push) }
        // The chat backend: adopt one picked on another surface; otherwise send this Mac's,
        // unless it's plain Anthropic, which the hub already runs by default.
        if let chat = hub.chat, chat.ownerSet {
            model.llm.adopt(chat.value)
        } else if hub.chat != nil, model.llm.active != .anthropic, case .success(let mine) = model.llm.hubChoice(model.llm.active) {
            try? await updateChat(mine)
        }
    }
}

extension VoicePack {
    init?(speechSlot: String) {
        switch speechSlot {
        case "qwen": self = .recommended
        case "kokoro": self = .light
        default: return nil
        }
    }
}
