import SwiftUI

/// A chat server sent from a phone (or a page), waiting for the owner here: until they confirm it,
/// chats keep going where they went before (apps/hub/settings.ts `holdChat`). Shown at the top of
/// Settings › Chat Model while one waits.
struct PendingChatCard: View {
    @Environment(AppModel.self) private var model
    @State private var pending: HubSettings.PendingChat?
    @State private var working = false
    @State private var problem: String?

    var body: some View {
        Group {
            if let pending {
                SettingsCard {
                    VStack(alignment: .leading, spacing: Theme.Space.s) {
                        Text("Changed from your phone")
                            .font(.caption)
                            .foregroundStyle(.orange)
                        Text(Self.summary(pending))
                            .fixedSize(horizontal: false, vertical: true)
                        Text(pending.value.baseUrl ?? "")
                            .font(.callout.monospaced())
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                        Text("Chats keep going to the model you use now until you confirm. Confirm only if you set this up yourself.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        if let problem {
                            Text(problem).font(.caption).foregroundStyle(.red)
                        }
                        HStack {
                            Button("Confirm") { decide(true) }
                                .buttonStyle(.borderedProminent)
                            Button("Discard") { decide(false) }
                        }
                        .disabled(working)
                    }
                }
                .transition(.opacity)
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
        let who = pending.deviceName ?? "A paired phone"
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

    private func decide(_ confirm: Bool) {
        guard let waiting = pending else { return }
        working = true
        problem = nil
        Task {
            defer { working = false }
            do {
                try await SharedSettings.decidePendingChat(confirm: confirm)
                // Confirmed: this Mac's own chat settings follow, so it stays the pick here too.
                if confirm { _ = model.llm.adopt(waiting.value) }
                withAnimation(Theme.settle) { pending = nil }
            } catch {
                problem = (error as? HubClient.Failure)?.message ?? "The hub didn't take that. Try again."
                await refresh()
            }
        }
    }
}
