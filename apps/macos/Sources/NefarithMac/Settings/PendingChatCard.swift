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
        }
        .transition(.opacity)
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

/// A chat server sent from a phone (or a page), waiting for the owner here: until they confirm it,
/// chats keep going where they went before (apps/hub/settings.ts `holdChat`). Shown at the top of
/// Settings › Chat Model while one waits.
struct PendingChatCard: View {
    @Environment(AppModel.self) private var model
    @State private var pending: HubSettings.PendingChat?

    var body: some View {
        Group {
            if let pending {
                HeldChangeCard(
                    caption: HeldSource.caption(device: pending.device),
                    summary: Self.summary(pending),
                    note: "Chats keep going to the model you use now until you confirm. Confirm only if you set this up yourself."
                ) {
                    Text(pending.value.baseUrl ?? "")
                        .font(.callout.monospaced())
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                } decide: { confirm in
                    try await SharedSettings.decidePending("chat", confirm: confirm, at: pending.at)
                    // Confirmed: this Mac's own chat settings follow, so it stays the pick here too.
                    if confirm { _ = model.llm.adopt(pending.value) }
                    await refresh()
                }
                .id(pending.at)
            }
        }
        .task {
            // Cheap and local: picks up a phone's change while Settings stays open.
            while !Task.isCancelled {
                await refresh()
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    /// "Suraj's iPhone wants chats to go to a custom server (llama-3)."
    nonisolated static func summary(_ pending: HubSettings.PendingChat) -> String {
        let who = HeldSource.who(device: pending.device, deviceName: pending.deviceName)
        let what: String = switch pending.value.provider {
        case "ollama": "Ollama"
        case "lmstudio": "LM Studio"
        default: "a custom server"
        }
        let model = pending.value.model.map { " (\($0))" } ?? ""
        return "\(who) wants chats to go to \(what)\(model) at this address:"
    }

    private func refresh() async {
        let next = (try? await SharedSettings.fetch())?.chatPending
        if next != pending { withAnimation(Theme.settle) { pending = next } }
    }
}

/// Speech through ElevenLabs sent from a phone (or a page): every reply's words would go to ElevenLabs, so
/// it waits for the owner here (apps/hub/settings.ts `holdSpeech`). Shown at the top of Settings › Voice.
struct PendingSpeechCard: View {
    @State private var pending: HubSettings.PendingSpeech?

    var body: some View {
        Group {
            if let pending {
                HeldChangeCard(
                    caption: HeldSource.caption(device: pending.device),
                    summary: Self.summary(pending),
                    note: "Her replies keep using the voices on this Mac until you confirm. Confirm only if you set this up yourself."
                ) {
                    EmptyView()
                } decide: { confirm in
                    try await SharedSettings.decidePending("speech", confirm: confirm, at: pending.at)
                    await refresh()
                }
                .id(pending.at)
            }
        }
        .task {
            while !Task.isCancelled {
                await refresh()
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    /// "Suraj's iPhone wants her replies spoken by ElevenLabs, which means the words of every reply go to ElevenLabs."
    nonisolated static func summary(_ pending: HubSettings.PendingSpeech) -> String {
        let who = HeldSource.who(device: pending.device, deviceName: pending.deviceName)
        let service = pending.value == "elevenlabs" ? "ElevenLabs" : pending.value
        return "\(who) wants her replies spoken by \(service). The words of every reply would go to \(service)."
    }

    private func refresh() async {
        let next = (try? await SharedSettings.fetch())?.speechPending
        if next != pending { withAnimation(Theme.settle) { pending = next } }
    }
}
