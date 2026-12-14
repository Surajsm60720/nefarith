import SwiftUI

/// Whether replies are spoken, whether the owner talks or mostly types, and hands-free.
/// Used by setup (Speaking) and Settings › Voice.
struct SpeechPanel: View {
    @Environment(AppModel.self) private var model
    /// Settings › Voice shows the saved speech size; setup leaves it out.
    var showsCache = false
    /// The hub's voice clip cache size in MB; nil until the hub answers.
    @State private var cacheMB: Int?
    @State private var cacheError: String?
    /// What's saved now; nil until the hub answers.
    @State private var cacheStats: SpeechCacheStats?
    @State private var confirmClear = false
    @State private var clearing = false

    /// The sizes offered, in MB. The hub takes 32–8192; 512 is its default.
    private static let cacheSizes = [128, 256, 512, 1024, 2048, 4096]

    var body: some View {
        @Bindable var prefs = model.prefs
        VStack(alignment: .leading, spacing: Theme.Space.l) {
            SettingsCard(title: "Replies", footer: "For every device that opens Nefarith. The Voice button above the chat can turn it off for now.") {
                CardRow(divider: false) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Speak replies out loud")
                        Text("When off, replies show as text and you can play any of them.")
                            .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                } trailing: {
                    Toggle("Speak replies out loud", isOn: Binding(
                        get: { prefs.speakReplies ?? true },
                        set: { SharedSettings.setSpeakReplies($0, model: model) }))
                        .labelsHidden()
                        .toggleStyle(.flow)
                }
            }

            if showsCache {
                SettingsCard(title: "Saved speech", footer: cacheError ?? "Lines she has said before are kept on this Mac, so they play at once, even after a restart. When it's full, the ones used longest ago go first.") {
                    CardRow(divider: true) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text("Space for saved speech")
                            Text(cacheMB == nil ? "Available once Nefarith has started." : "More space keeps more lines ready.")
                                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                        }
                    } trailing: {
                        Picker("Space for saved speech", selection: Binding(
                            get: { cacheMB ?? 512 },
                            set: { setCache($0) })) {
                            ForEach(Self.cacheSizes(including: cacheMB), id: \.self) { mb in
                                Text(ByteCountFormatter.string(fromByteCount: Int64(mb) * 1_048_576, countStyle: .memory)).tag(mb)
                            }
                        }
                        .labelsHidden()
                        .fixedSize()
                        .disabled(cacheMB == nil)
                    }
                    CardRow(divider: false) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text("Saved now")
                            Text(savedLine)
                                .font(.caption).foregroundStyle(.secondary).monospacedDigit()
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    } trailing: {
                        Button("Clear…") { confirmClear = true }
                            .disabled((cacheStats?.disk?.clips ?? 0) == 0 && (cacheStats?.memory.clips ?? 0) == 0 || clearing)
                            .confirmationDialog("Clear saved speech?", isPresented: $confirmClear) {
                                Button("Clear", role: .destructive) { clearCache() }
                            } message: {
                                Text("Her lines are made again in the background while she's idle. Use this if lines sound wrong after a voice change.")
                            }
                    }
                }
                .task { await loadCache() }
            }

            SettingsCard(title: "How you'll talk to them", footer: hearingFooter) {
                ChoiceRows(
                    options: [true, false],
                    selection: Binding(get: { prefs.speechRecognition }, set: { setHearing($0) }),
                    title: { $0 ? "Talk and type" : "Mostly type" },
                    detail: {
                        $0 ? "Speech recognition runs on this Mac, so they can hear you through the mic, the talk shortcut or a wake phrase."
                           : "Speech recognition stays off, which saves memory. Talking to them, by mic, shortcut or wake phrase, is off until you switch back."
                    })
            }

            SettingsCard(title: "Conversation", footer: prefs.speechRecognition ? nil : "Needs Talk and type.") {
                CardRow(divider: false) {
                    Toggle(isOn: $prefs.keepListening) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text("Keep listening after she answers")
                            Text("The mic opens again after she answers, until you go quiet or press Esc.")
                                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .toggleStyle(.checkbox)
                    .disabled(!prefs.speechRecognition)
                } trailing: { EmptyView() }
            }
        }
    }

    private var hearingFooter: String? {
        model.services.voice == .attached
            ? "The voice server was started in Terminal. Restart it there for this to apply."
            : nil
    }

    /// The offered sizes, plus the hub's own value if it was set to something else.
    private static func cacheSizes(including current: Int?) -> [Int] {
        guard let current, !cacheSizes.contains(current) else { return cacheSizes }
        return (cacheSizes + [current]).sorted()
    }

    private func loadCache() async {
        async let stats = try? SharedSettings.speechCacheStats()
        guard let hub = try? await SharedSettings.fetch() else { return }
        cacheMB = hub.voiceCacheMB?.value
        cacheStats = await stats
    }

    /// "183 lines · 30 MB of 512 MB", plus replies held in memory.
    private var savedLine: String {
        guard let stats = cacheStats else { return "Available once Nefarith has started." }
        guard let disk = stats.disk else { return "Nothing is kept on disk." }
        let lines = disk.clips == 1 ? "1 line" : "\(disk.clips) lines"
        var line = "\(lines) · \(Self.megabytes(disk.mb)) of \(Self.megabytes(disk.limitMB))"
        if stats.memory.clips > 0 {
            line += "\nPlus \(stats.memory.clips == 1 ? "1 recent reply" : "\(stats.memory.clips) recent replies") in memory (\(Self.megabytes(stats.memory.mb)))."
        }
        return line
    }

    private static func megabytes(_ mb: Double) -> String {
        if mb >= 1024 { return String(format: mb.truncatingRemainder(dividingBy: 1024) == 0 ? "%.0f GB" : "%.1f GB", mb / 1024) }
        if mb > 0 && mb < 1 { return "under 1 MB" }
        return "\(Int(mb.rounded())) MB"
    }

    private func clearCache() {
        clearing = true
        cacheError = nil
        Task {
            defer { clearing = false }
            do {
                cacheStats = try await SharedSettings.clearSpeechCache()
                // Read again a moment later: a line that was finishing as it cleared shows up.
                try? await Task.sleep(for: .seconds(2))
                cacheStats = (try? await SharedSettings.speechCacheStats()) ?? cacheStats
            } catch {
                cacheError = "Couldn't clear it: Nefarith's hub isn't answering. Try again in a moment."
            }
        }
    }

    private func setCache(_ mb: Int) {
        let before = cacheMB
        cacheMB = mb
        cacheError = nil
        Task {
            do {
                try await SharedSettings.setVoiceCacheMB(mb)
                // A smaller space drops the oldest lines at once.
                cacheStats = (try? await SharedSettings.speechCacheStats()) ?? cacheStats
            } catch {
                cacheMB = before
                cacheError = "Couldn't change it: Nefarith's hub isn't answering. Try again in a moment."
            }
        }
    }

    /// The voice server reads this when it starts, so a running one is restarted.
    private func setHearing(_ on: Bool) {
        guard model.prefs.speechRecognition != on else { return }
        model.prefs.speechRecognition = on
        switch model.services.voice {
        case .running, .starting:
            Task { await model.services.restartVoice(repo: model.repo) }
        default:
            break
        }
    }
}

/// A short list of choices, one selected, each with a line on what it means. Like the
/// selectable rows in System Settings.
struct ChoiceRows<Option: Hashable>: View {
    let options: [Option]
    @Binding var selection: Option
    let title: (Option) -> String
    let detail: (Option) -> String

    var body: some View {
        ForEach(Array(options.enumerated()), id: \.element) { i, option in
            Button {
                selection = option
            } label: {
                CardRow(divider: i < options.count - 1) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(title(option))
                        Text(detail(option))
                            .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                } trailing: {
                    Image(systemName: "checkmark")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(.tint)
                        .opacity(selection == option ? 1 : 0)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(selection == option ? [.isButton, .isSelected] : .isButton)
        }
    }
}
