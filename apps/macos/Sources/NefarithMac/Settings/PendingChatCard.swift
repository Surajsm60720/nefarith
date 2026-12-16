import SwiftUI

/// Who sent a change the hub is holding for the owner here: a linked device (the paired phone or a
/// paired browser), or a page in a browser on this Mac (no device).
enum HeldSource {
    /// The small orange line above the card.
    nonisolated static func caption(device: String?) -> String {
        device == nil ? "Changed from a page in your browser" : "Changed from your phone"
    }

    /// The sender as the start of a sentence.
    nonisolated static func who(device: String?, deviceName: String?) -> String {
        if let deviceName, !deviceName.isEmpty { return deviceName }
        return device == nil ? "A page in your browser" : "A paired phone"
    }
}

/// A change sent from a phone or a page and held by the hub until the owner confirms it here. Nothing of
/// it applies before then. Confirm sends back the change's own stamp, so a newer change sent while this
/// card was showing is refused, not confirmed unseen.
struct HeldChangeCard<Detail: View>: View {
    let caption: String
    let summary: String
    let note: String
    @ViewBuilder let detail: () -> Detail
    let decide: (Bool) async throws -> Void

    @State private var working = false
    @State private var problem: String?

    var body: some View {
        SettingsCard {
            VStack(alignment: .leading, spacing: Theme.Space.s) {
                Text(caption)
                    .font(.caption)
                    .foregroundStyle(.orange)
                Text(summary)
                    .fixedSize(horizontal: false, vertical: true)
                detail()
                Text(note)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if let problem {
                    Text(problem).font(.caption).foregroundStyle(.red)
                }
                HStack {
                    Button("Confirm") { run(true) }
                        .buttonStyle(.borderedProminent)
                    Button("Discard") { run(false) }
                }
                .disabled(working)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func run(_ confirm: Bool) {
        working = true
        problem = nil
        Task {
            defer { working = false }
            do {
                try await decide(confirm)
            } catch {
                problem = (error as? HubClient.Failure)?.message ?? "The hub didn't take that. Try again."
            }
        }
    }
}

extension View {
    /// Reads the hub's settings now and every 5 s while this view shows, so a change a phone sends while
    /// Settings stays open appears. On the pane itself: a card that isn't showing has no view to poll from.
    func watchHubSettings(_ update: @escaping @MainActor (HubSettings?) -> Void) -> some View {
        task {
            while !Task.isCancelled {
                let settings = try? await SharedSettings.fetch()
                guard !Task.isCancelled else { return }
                update(settings)
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }
}

/// A chat server sent from a phone (or a page), waiting for the owner here: until they confirm it,
/// chats keep going where they went before (apps/hub/settings.ts `holdChat`). Shown at the top of
/// Settings › Chat Model while one waits; the pane reads it (`watchHubSettings`).
struct PendingChatCard: View {
    @Environment(AppModel.self) private var model
    let pending: HubSettings.PendingChat
    /// Read again after an answer.
    let reload: () async -> Void

    var body: some View {
        HeldChangeCard(
            caption: HeldSource.caption(device: pending.device),
            summary: Self.summary(pending),
            note: "Chats keep going to the model you use now until you confirm. Confirm only if you set this up yourself."
        ) {
            if let address = pending.value?.baseUrl {
                Text(address)
                    .font(.callout.monospaced())
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
            }
        } decide: { confirm in
            try await SharedSettings.decidePending("chat", confirm: confirm, at: pending.at)
            // Confirmed: this Mac's own chat settings follow, so it stays the pick here too.
            if confirm, let value = pending.value { _ = model.llm.adopt(value) }
            await reload()
        }
        .id(pending.at)
    }

    /// "Suraj's iPhone wants chats to go to a custom server (llama-3) at this address:", or, for a
    /// cloud, "Suraj's iPhone wants chats to go to OpenAI (gpt-5)."
    nonisolated static func summary(_ pending: HubSettings.PendingChat) -> String {
        let who = HeldSource.who(device: pending.device, deviceName: pending.deviceName)
        guard let value = pending.value else { return "\(who) wants chats to go back to the hub's own chat model." }
        let what: String = switch value.provider {
        case "ollama": "Ollama"
        case "lmstudio": "LM Studio"
        case "anthropic": "Anthropic"
        case "openai": "OpenAI"
        case "openrouter": "OpenRouter"
        case "gemini": "Gemini"
        default: "a custom server"
        }
        let model = value.model.map { " (\($0))" } ?? ""
        return value.baseUrl == nil ? "\(who) wants chats to go to \(what)\(model)." : "\(who) wants chats to go to \(what)\(model) at this address:"
    }
}

/// Speech through ElevenLabs sent from a phone (or a page): every reply's words would go to ElevenLabs, so
/// it waits for the owner here (apps/hub/settings.ts `holdSpeech`). Shown at the top of Settings › Voice.
struct PendingSpeechCard: View {
    let pending: HubSettings.PendingSpeech
    let reload: () async -> Void

    var body: some View {
        HeldChangeCard(
            caption: HeldSource.caption(device: pending.device),
            summary: Self.summary(pending),
            note: "Her replies keep using the voices on this Mac until you confirm. Confirm only if you set this up yourself."
        ) {
            EmptyView()
        } decide: { confirm in
            try await SharedSettings.decidePending("speech", confirm: confirm, at: pending.at)
            await reload()
        }
        .id(pending.at)
    }

    /// "Suraj's iPhone wants her replies spoken by ElevenLabs. The words of every reply would go to ElevenLabs."
    nonisolated static func summary(_ pending: HubSettings.PendingSpeech) -> String {
        let who = HeldSource.who(device: pending.device, deviceName: pending.deviceName)
        guard let value = pending.value else { return "\(who) wants her replies spoken by the hub's own voice setting, which is ElevenLabs." }
        let service = value == "elevenlabs" ? "ElevenLabs" : value
        return "\(who) wants her replies spoken by \(service). The words of every reply would go to \(service)."
    }
}

/// Connectors, or "Let her control apps and windows", turned on from a phone (or a page): with either on she
/// reaches outside data or this Mac's apps, so it waits for the owner here (apps/hub/settings.ts `holdSwitch`).
/// Shown at the top of Settings › Connections and above the switch in Settings › Permissions.
struct PendingSwitchCard: View {
    /// "bridges" or "connectors", as the hub names the setting.
    let setting: String
    let pending: HubSettings.PendingSwitch
    /// Run after Confirm, before the reload: this Mac's own copy of the switch follows.
    var confirmed: () async -> Void = {}
    let reload: () async -> Void

    var body: some View {
        HeldChangeCard(
            caption: HeldSource.caption(device: pending.device),
            summary: Self.summary(setting: setting, pending),
            note: "It stays off until you confirm. Confirm only if you turned it on yourself."
        ) {
            EmptyView()
        } decide: { confirm in
            try await SharedSettings.decidePending(setting, confirm: confirm, at: pending.at)
            if confirm { await confirmed() }
            await reload()
        }
        .id(pending.at)
    }

    /// "Suraj's iPhone wants to turn connectors on, so they can read from the services you connected."
    nonisolated static func summary(setting: String, _ pending: HubSettings.PendingSwitch) -> String {
        let who = HeldSource.who(device: pending.device, deviceName: pending.deviceName)
        let what = setting == "bridges" ? "let her control apps and windows on this Mac" : "turn connectors on, so they can read from the services you connected"
        return "\(who) wants to \(what)."
    }
}
