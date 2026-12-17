import SwiftUI

/// Chat model setup: pick a provider, add its key, test it, choose models. Used by setup
/// and Settings → Chat Model.
struct BrainPanel: View {
    @Environment(AppModel.self) private var model
    @State private var editing: LLMProvider = .anthropic
    /// Which list shows: cloud providers, or models running on this Mac.
    @State private var where_: ProviderPlace = .cloud
    /// A chat server a phone or a page sent, waiting for Confirm (PendingChatCard).
    @State private var pendingChat: HubSettings.PendingChat?
    /// Settings with room for two columns: the chosen provider's form sits beside the list.
    @Environment(\.settingsWide) private var wide

    enum ProviderPlace: Hashable, CaseIterable {
        case cloud, local
        var title: String { self == .cloud ? "Cloud" : "On this Mac" }
        var symbol: String { self == .cloud ? "cloud" : "desktopcomputer" }
    }

    var body: some View {
        SettingsColumns(spacing: Theme.Space.m) {
            if let pendingChat {
                PendingChatCard(pending: pendingChat) {
                    let next = (try? await SharedSettings.fetch())?.chatPending
                    withAnimation(Theme.settle) { self.pendingChat = next }
                }
                .transition(.opacity)
                .settingsColumn(.span)
            }
            GlassSegments(options: ProviderPlace.allCases, selection: $where_, label: \.title, systemImage: { $0.symbol })
                .frame(maxWidth: 320)
                .accessibilityLabel("Where the model runs")
                .settingsColumn(.span)
            group(LLMProvider.allCases.filter { $0.isLocal == (where_ == .local) })
                .id(where_)
                .transition(.opacity)
            if wide {
                SettingsCard {
                    ProviderDetail(provider: editing)
                        .id(editing)
                        .transition(.opacity)
                }
                .settingsColumn(.trailing)
            }
        }
        .animation(Theme.settle, value: where_)
        .watchHubSettings { settings in
            if settings?.chatPending != pendingChat { withAnimation(Theme.settle) { pendingChat = settings?.chatPending } }
        }
        .onChange(of: where_) { _, place in
            // Open the one in use if it's in this list, else the first.
            let list = LLMProvider.allCases.filter { $0.isLocal == (place == .local) }
            if !list.contains(editing) { editing = list.contains(model.llm.active) ? model.llm.active : list[0] }
        }
        .task {
            editing = model.llm.active
            where_ = model.llm.active.isLocal ? .local : .cloud
            await model.llm.detectInherited(repo: model.repo)
        }
        .task(id: model.llm.settings[model.llm.active]) {
            // Models or address of the provider in use changed here: tell the hub, so every
            // surface (and the next turn) uses them. Skips the first run, which is just the panel opening.
            let current = model.llm.settings[model.llm.active]
            guard sentSettings != nil else { sentSettings = .some(current); return }
            guard sentSettings != .some(current) else { return }
            try? await Task.sleep(for: .milliseconds(800))
            guard !Task.isCancelled, case .success(let choice) = model.llm.hubChoice(model.llm.active) else { return }
            sentSettings = .some(current)
            try? await SharedSettings.updateChat(choice)
        }
    }

    /// The active provider's settings last sent to the hub (nil until the panel has opened).
    @State private var sentSettings: ProviderSettings?? = nil

    /// Providers as rows; the selected one opens its form right underneath.
    private func group(_ providers: [LLMProvider]) -> some View {
        SettingsCard {
            ForEach(Array(providers.enumerated()), id: \.element) { i, p in
                ProviderRow(provider: p, selected: editing == p, opensBeside: wide, last: i == providers.count - 1 && (editing != p || wide)) {
                    withAnimation(Theme.settle) { editing = p }
                }
                if editing == p && !wide {
                    ProviderDetail(provider: p)
                        .padding(.leading, 40)
                        .padding(.bottom, Theme.Space.s)
                        .transition(.opacity)
                    if i < providers.count - 1 { Divider() }
                }
            }
        }
    }
}

private struct ProviderRow: View {
    @Environment(AppModel.self) private var model
    let provider: LLMProvider
    let selected: Bool
    /// The form opens in the column beside the list rather than under the row.
    var opensBeside = false
    let last: Bool
    let action: () -> Void
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        Button(action: action) {
            CardRow(divider: !last) {
                HStack(spacing: Theme.Space.m) {
                    RowBadge(symbol: provider.isLocal ? "desktopcomputer" : "cloud", her: selected)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(provider.title).fontWeight(selected ? .semibold : .regular)
                        Text(provider.summary).font(.caption).foregroundStyle(.secondary)
                    }
                }
            } trailing: {
                HStack(spacing: 6) {
                    badge
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.tertiary)
                        .rotationEffect(.degrees(selected && !opensBeside ? 90 : 0))
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    @ViewBuilder
    private var badge: some View {
        if model.llm.active == provider {
            Text("In use")
                .font(.caption.weight(.medium))
                .padding(.horizontal, 7).padding(.vertical, 2)
                .background(Theme.her(colorScheme).opacity(0.15), in: .capsule)
                .foregroundStyle(Theme.her(colorScheme))
        } else if case .ok = model.llm.result(provider) {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityLabel("Connected")
        } else if model.llm.keyStored[provider] == true {
            Image(systemName: "key.fill").foregroundStyle(.secondary).accessibilityLabel("Key saved")
        }
    }
}

private struct ProviderDetail: View {
    @Environment(AppModel.self) private var model
    let provider: LLMProvider

    @State private var keyDraft = ""
    @State private var showAdvanced = false
    @State private var replacing = false
    @State private var confirmRemove = false
    @State private var switching = false
    @State private var useProblem: String?

    var body: some View {
        let settings = model.llm.value(provider)
        VStack(alignment: .leading, spacing: 0) {
            if provider.takesKey { keyRow }
            if provider == .anthropic, model.llm.importedAnthropic, model.llm.keyStored[.anthropic] == true {
                CardRow {
                    Label("Moved here from the Nefarith folder's .env, with your gateway address. The .env file is unchanged.", systemImage: "checkmark.circle")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                } trailing: { EmptyView() }
            }
            if provider == .anthropic, model.llm.keyStored[.anthropic] != true, model.llm.inheritedAnthropic != .none {
                CardRow {
                    Label(inheritedText, systemImage: "info.circle")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                } trailing: { EmptyView() }
            }
            if provider == .anthropic {
                DisclosureGroup("Gateway and models", isExpanded: $showAdvanced) {
                    VStack(spacing: 0) {
                        baseURLRow(settings)
                        modelRows(settings)
                    }
                    .padding(.top, 4)
                }
                .padding(.vertical, 8)
                Divider()
            } else {
                baseURLRow(settings)
                modelRows(settings)
            }
            CardRow(divider: false) {
                StatusLabel(model.llm.result(provider))
                    .fixedSize(horizontal: false, vertical: true)
            } trailing: {
                HStack {
                    Button("Test Connection") { Task { await model.llm.test(provider, repo: model.repo) } }
                        .disabled(model.llm.result(provider) == .testing)
                    if provider.hubSupported && model.llm.active != provider {
                        Button("Use for Chat", action: useForChat)
                            .disabled(switching)
                    }
                }
            }
            if let useProblem {
                Text(useProblem).font(.caption).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
            }
            if let footer {
                Text(footer).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
        .onAppear { showAdvanced = !(model.llm.settings[.anthropic]?.baseURL.isEmpty ?? true) }
    }

    private var keyRow: some View {
        CardRow {
            Text("API key").fixedSize()
        } trailing: {
            if model.llm.keyStored[provider] == true && !replacing {
                HStack(spacing: Theme.Space.s) {
                    Label("Saved in Keychain", systemImage: "lock.fill")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                    Button("Replace…") { replacing = true }
                    Button("Remove", role: .destructive) { confirmRemove = true }
                        .confirmationDialog("Remove the \(provider.title) key from this Mac?", isPresented: $confirmRemove) {
                            Button("Remove Key", role: .destructive) {
                                model.llm.removeKey(for: provider)
                                Task { await restartHubForKeys() }
                            }
                        } message: {
                            Text("Chat stops working with \(provider.title) until you add a key again.")
                        }
                }
            } else {
                HStack(spacing: 6) {
                    KeyField(label: "\(provider.title) API key", text: $keyDraft, prompt: provider.keyPlaceholder, onSave: saveKey)
                        .frame(minWidth: 170, idealWidth: 290, maxWidth: 290)
                    if replacing {
                        Button("Cancel") { replacing = false; keyDraft = "" }
                    }
                }
            }
        }
    }

    private func baseURLRow(_ settings: ProviderSettings) -> some View {
        CardRow {
            VStack(alignment: .leading, spacing: 1) {
                Text(provider == .anthropic ? "Gateway address" : "Server address")
                if provider == .anthropic {
                    Text("Leave empty to use your shell or .env setting.").font(.caption).foregroundStyle(.secondary)
                }
            }
        } trailing: {
            TextField("Address", text: binding(\.baseURL), prompt: Text(provider.defaultBaseURL.isEmpty ? "https://…" : provider.defaultBaseURL))
                .textFieldStyle(.roundedBorder)
                .labelsHidden()
                .frame(minWidth: 150, idealWidth: 240, maxWidth: 240)
        }
    }

    @ViewBuilder
    private func modelRows(_ settings: ProviderSettings) -> some View {
        modelRow("Model", "Every reply", \.fastModel, settings.fastModel)
    }

    private func modelRow(_ title: String, _ detail: String, _ key: WritableKeyPath<ProviderSettings, String>, _ current: String) -> some View {
        CardRow {
            VStack(alignment: .leading, spacing: 1) {
                Text(title)
                Text(detail).font(.caption).foregroundStyle(.secondary)
            }
        } trailing: {
            HStack(spacing: 4) {
                TextField(title, text: binding(key), prompt: Text(current.isEmpty ? "Model id" : current))
                    .textFieldStyle(.roundedBorder)
                    .labelsHidden()
                    .frame(minWidth: 150, idealWidth: 210, maxWidth: 210)
                if case .ok(let models) = model.llm.result(provider), !models.isEmpty {
                    Menu {
                        ForEach(models.prefix(60), id: \.self) { id in
                            Button(id) { model.llm.update(provider) { $0[keyPath: key] = id } }
                        }
                    } label: {
                        Image(systemName: "chevron.up.chevron.down")
                    }
                    .menuStyle(.borderlessButton)
                    .fixedSize()
                    .help("Choose from this provider's models")
                }
            }
        }
    }

    private func binding(_ key: WritableKeyPath<ProviderSettings, String>) -> Binding<String> {
        Binding(
            get: { model.llm.settings[provider]?[keyPath: key] ?? "" },
            set: { value in model.llm.update(provider) { $0[keyPath: key] = value } })
    }

    private func saveKey() {
        let key = keyDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !key.isEmpty else { return }
        model.llm.saveKey(key, for: provider)
        keyDraft = ""
        replacing = false
        Task {
            await model.llm.test(provider, repo: model.repo)
            await restartHubForKeys()
        }
    }

    /// Keys reach the hub only as environment when this app starts it, so a saved or removed
    /// key needs a fresh hub. A hub started in Terminal can't be restarted from here.
    private func restartHubForKeys() async {
        guard model.services.hub == .running else { return }
        await model.services.restartHub(repo: model.repo)
    }

    /// Makes this provider the hub's chat backend (a shared setting), then this Mac's choice.
    private func useForChat() {
        useProblem = nil
        switch model.llm.hubChoice(provider) {
        case .failure(let problem):
            useProblem = problem.message
        case .success(let choice):
            switching = true
            Task {
                defer { switching = false }
                do {
                    if model.services.hub.isUp { try await SharedSettings.updateChat(choice) }
                    // Without a hub yet, the next launch's reconcile sends it.
                    model.llm.active = provider
                } catch {
                    useProblem = "The hub didn't take it. Check the address and model, then try again."
                }
            }
        }
    }

    private var inheritedText: String {
        switch model.llm.inheritedAnthropic {
        case .shell: "Using the key from your shell. Add one here to use a different key."
        case .dotenv: "Using the key in the Nefarith folder's .env file. Add one here to use a different key."
        case .none: ""
        }
    }

    private var footer: String? {
        if provider.tunedFor { return nil }
        let feel = "The companions are tuned on Claude, so they may feel different here: plainer voice, and memory and reminder tools used less reliably."
        if provider == .ollama {
            return "Runs on this Mac, nothing leaves it. \(feel) Smaller models are slower to start a reply. Ollama needs a context of at least 16K (OLLAMA_CONTEXT_LENGTH=16384)."
        }
        if provider.isLocal { return "Runs on this Mac, nothing leaves it. \(feel) Load the model with a context of at least 16K." }
        return feel
    }
}
