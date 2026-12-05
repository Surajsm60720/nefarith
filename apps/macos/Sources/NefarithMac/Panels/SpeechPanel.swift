import SwiftUI

/// Whether replies are spoken, whether the owner talks or mostly types, and hands-free.
/// Used by setup (Speaking) and Settings › Voice.
struct SpeechPanel: View {
    @Environment(AppModel.self) private var model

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
