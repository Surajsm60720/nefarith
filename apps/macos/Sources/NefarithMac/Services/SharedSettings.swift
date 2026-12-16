import Foundation

/// Settings the hub keeps for every surface (`GET/PATCH /api/settings`, apps/hub/settings.ts):
/// appearance, the chat backend and the reply choices. The Mac keeps a copy in its preferences so it works before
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
    struct ResolvedBool: Decodable, Sendable {
        let value: Bool
        let source: String
        var ownerSet: Bool { source == "owner" }
    }
    let speech: Resolved
    let appearance: Resolved
    /// Missing on a hub from before chat providers.
    let chat: ResolvedChat?
    /// Missing on a hub from before the speaking and language settings.
    let speakReplies: ResolvedBool?
    let replyLanguage: Resolved?
    struct ResolvedInt: Decodable, Sendable {
        let value: Int
        let source: String
    }
    /// The voice clip cache on disk, in MB. Missing on a hub from before it.
    let voiceCacheMB: ResolvedInt?
    /// A chat server sent from a phone or a page, waiting for Confirm here (PendingChatCard).
    /// `device` is nil when a page in a browser on this Mac sent it.
    struct PendingChat: Decodable, Equatable, Sendable {
        /// Nil: back to the hub's own chat model (its .env, or the default).
        let value: ChatChoice?
        var device: String? = nil
        let deviceName: String?
        let at: String
    }
    let chatPending: PendingChat?
    /// Speech through a service outside the Mac (ElevenLabs), sent from a phone or a page (PendingSpeechCard).
    struct PendingSpeech: Decodable, Equatable, Sendable {
        /// Nil: back to the hub's own voice setting.
        let value: String?
        var device: String? = nil
        let deviceName: String?
        let at: String
    }
    let speechPending: PendingSpeech?
    /// Connectors or "Let her control apps and windows" turned on from a phone or a page (PendingSwitchCard).
    /// `value` is always "on". Missing on a hub from before 16 Dec 2026.
    struct PendingSwitch: Decodable, Equatable, Sendable {
        let value: String
        var device: String? = nil
        let deviceName: String?
        let at: String
    }
    var bridgesPending: PendingSwitch? = nil
    var connectorsPending: PendingSwitch? = nil
}

/// Saved speech: touch lines on disk, replies in memory.
struct SpeechCacheStats: Decodable, Sendable {
    struct Disk: Decodable, Sendable {
        let clips: Int
        let mb: Double
        let limitMB: Double
    }
    struct Memory: Decodable, Sendable {
        let clips: Int
        let mb: Double
    }
    /// Nil when the hub keeps no speech on disk.
    let disk: Disk?
    let memory: Memory
}

enum SharedSettings {
    static func fetch() async throws -> HubSettings {
        let request = URLRequest.hub("api/settings", timeout: 4)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw HubClient.Failure(message: "The hub didn't return its settings.") }
        return try JSONDecoder().decode(HubSettings.self, from: data)
    }

    static func update(_ patch: [String: String]) async throws {
        try await send(try JSONSerialization.data(withJSONObject: patch))
    }

    /// Speaking replies, chosen on this Mac. Kept here first, then sent; if the hub isn't
    /// running (setup), the next reconcile sends it.
    @MainActor
    static func setSpeakReplies(_ on: Bool, model: AppModel) {
        model.prefs.speakReplies = on
        queue("speakReplies", on, model: model)
    }

    /// The reply language, chosen on this Mac. Sent the same way.
    @MainActor
    static func setReplyLanguage(_ language: ReplyLanguage, model: AppModel) {
        model.prefs.replyLanguage = language
        queue("replyLanguage", language.rawValue, model: model)
    }

    @MainActor
    static func queue(_ key: String, _ value: Any, model: AppModel) {
        model.prefs.unsentSettings.insert(key)
        Task { @MainActor in
            guard (try? await send(try JSONSerialization.data(withJSONObject: [key: value]))) != nil else { return }
            // Only if nothing newer was chosen meanwhile.
            model.prefs.unsentSettings.subtract(sentAndCurrent([key: value], model.prefs))
        }
    }

    /// What saved speech holds now (`GET /api/speech-cache/stats`, apps/hub/speech-cache-routes.ts).
    static func speechCacheStats() async throws -> SpeechCacheStats {
        let (data, response) = try await URLSession.shared.data(for: URLRequest.hub("api/speech-cache/stats", timeout: 4))
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw HubClient.Failure(message: "The hub didn't say what speech it has saved.") }
        return try JSONDecoder().decode(SpeechCacheStats.self, from: data)
    }

    /// Delete every saved line (`POST /api/speech-cache/clear`). Returns what's left (nothing, or a line that just landed).
    static func clearSpeechCache() async throws -> SpeechCacheStats {
        // The hub first waits for a render in flight to finish, which can take a while for a long reply.
        var request = URLRequest.hub("api/speech-cache/clear", timeout: 120, method: "POST")
        request.json([:])
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw HubClient.Failure(message: "The hub didn't clear saved speech.") }
        return try JSONDecoder().decode(SpeechCacheStats.self, from: data)
    }

    /// How much disk the hub may use for saved voice clips, in MB (32–8192).
    static func setVoiceCacheMB(_ mb: Int) async throws {
        try await send(try JSONSerialization.data(withJSONObject: ["voiceCacheMB": mb]))
    }

    /// The chat backend every surface uses. Keys never go here: they reach the hub as
    /// environment when this app starts it.
    static func updateChat(_ choice: ChatChoice) async throws {
        try await send(try JSONEncoder().encode(["chat": choice]))
    }

    /// Confirm (or discard) a chat model, speech service or switch turned on that a phone or a page sent
    /// (`POST /api/settings/pending`; `setting` is "chat", "speech", "bridges" or "connectors").
    /// `at` is the held change's own stamp: one sent since (409) is refused, so a click never confirms it unseen.
    static func decidePending(_ setting: String, confirm: Bool, at: String) async throws {
        var request = URLRequest.hub("api/settings/pending", timeout: 4, method: "POST")
        request.json(["setting": setting, "confirm": confirm, "at": at])
        let (_, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 404 { return }
        if status == 409 { throw HubClient.Failure(message: "It changed since you looked. Check it again, then confirm.") }
        guard (200..<300).contains(status) else { throw HubClient.Failure(message: "The hub didn't take that (\(status)).") }
    }

    private static func send(_ body: Data) async throws {
        var request = URLRequest.hub("api/settings", timeout: 4)
        request.httpMethod = "PATCH"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        // `.hub` marks it as the Mac app: a chat backend picked anywhere else turns the screen and camera switches off.
        request.httpBody = body
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            // The hub says what was wrong as `{ "error": … }`.
            let said = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw HubClient.Failure(message: said ?? "The hub didn't take that setting (\(status)).")
        }
    }

    /// Once the hub is up: a value someone set on any surface wins; otherwise the Mac's own
    /// choice (from setup or an earlier session) is sent, so every surface starts from it.
    /// Runs at launch and whenever Settings opens.
    @MainActor
    static func reconcile(_ model: AppModel) async {
        guard let hub = try? await fetch() else { return }
        let prefs = model.prefs
        var push: [String: String] = [:]
        if hub.appearance.ownerSet, let mode = AppearanceMode(rawValue: hub.appearance.value) {
            if prefs.appearance != mode { prefs.appearance = mode }
        } else {
            push["appearance"] = prefs.appearance.rawValue
        }
        if !push.isEmpty { try? await update(push) }
        await reconcileControlApps(model)
        await reconcileSystemControls(model)
        await reconcileLooks(model)
        await reconcileHouse(hub, prefs)
        // The chat backend: adopt one picked on another surface; otherwise send this Mac's,
        // unless it's plain Anthropic, which the hub already runs by default.
        if let chat = hub.chat, chat.ownerSet {
            model.llm.adopt(chat.value)
        } else if hub.chat != nil, model.llm.active != .anthropic, case .success(let mine) = model.llm.hubChoice(model.llm.active) {
            try? await updateChat(mine)
        }
    }
}

extension SharedSettings {
    /// Speaking replies and the reply language: a choice made here and not yet sent goes
    /// first; otherwise a value chosen on any surface is adopted; otherwise this Mac's
    /// choice, if it made one, is sent. Nothing is sent for a choice never made, so the
    /// web's own Voice switch keeps working until someone chooses.
    @MainActor
    static func reconcileHouse(_ hub: HubSettings, _ prefs: Preferences) async {
        var push: [String: Any] = [:]
        if let shared = hub.speakReplies {
            if let mine = prefs.speakReplies, prefs.unsentSettings.contains("speakReplies") || !shared.ownerSet {
                if mine != shared.value || !shared.ownerSet { push["speakReplies"] = mine } else { prefs.unsentSettings.remove("speakReplies") }
            } else if shared.ownerSet {
                prefs.speakReplies = shared.value
            }
        }
        if let shared = hub.replyLanguage {
            if let mine = prefs.replyLanguage, prefs.unsentSettings.contains("replyLanguage") || !shared.ownerSet {
                if mine.rawValue != shared.value || !shared.ownerSet { push["replyLanguage"] = mine.rawValue } else { prefs.unsentSettings.remove("replyLanguage") }
            } else if shared.ownerSet, let language = ReplyLanguage(rawValue: shared.value) {
                prefs.replyLanguage = language
            }
        }
        guard !push.isEmpty, (try? await send(try JSONSerialization.data(withJSONObject: push))) != nil else { return }
        // Only what was sent, and only if nothing newer was chosen while it was on its way.
        prefs.unsentSettings.subtract(sentAndCurrent(push, prefs))
    }

    @MainActor
    static func sentAndCurrent(_ sent: [String: Any], _ prefs: Preferences) -> Set<String> {
        Set(sent.keys.filter { key in
            switch key {
            case "speakReplies": (sent[key] as? Bool) == prefs.speakReplies
            case "replyLanguage": (sent[key] as? String) == prefs.replyLanguage?.rawValue
            case "bridges": (sent[key] as? String) == (prefs.controlApps ? "on" : "off")
            case "systemControls": (sent[key] as? String) == (prefs.systemControls ? "on" : "off")
            default: false
            }
        })
    }
}
