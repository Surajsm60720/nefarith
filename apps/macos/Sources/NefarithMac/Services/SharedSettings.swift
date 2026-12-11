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
            guard (try? await send(try JSONSerialization.data(withJSONObject: [key: value]), askToUnlock: true)) != nil else { return }
            // Only if nothing newer was chosen meanwhile.
            model.prefs.unsentSettings.subtract(sentAndCurrent([key: value], model.prefs))
        }
    }

    /// The chat backend every surface uses. Keys never go here: they reach the hub as
    /// environment when this app starts it.
    /// `askToUnlock`: the owner chose it just now, so a lock in the way asks for the passcode (another
    /// chat backend needs it fresh while the lock is on) and sends it again.
    static func updateChat(_ choice: ChatChoice, askToUnlock: Bool = true) async throws {
        try await send(try JSONEncoder().encode(["chat": choice]), askToUnlock: askToUnlock)
    }

    private static func send(_ body: Data, askToUnlock: Bool = false) async throws {
        var request = URLRequest.hub("api/settings", timeout: 4)
        request.httpMethod = "PATCH"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        // `.hub` marks it as the Mac app: a chat backend picked anywhere else turns the screen and camera switches off.
        request.httpBody = body
        let (_, response) = askToUnlock
            ? try await LockGate.data(for: request, reason: "change that setting")
            : try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 423 { throw HubClient.Failure(message: "Locked. Unlock to change that setting.", locked: true) }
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
            try? await updateChat(mine, askToUnlock: false)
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
