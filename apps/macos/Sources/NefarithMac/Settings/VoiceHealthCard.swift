import SwiftUI

/// Settings › Voice: is the voice server up (and is it starting again after it stopped on its own),
/// and does each companion keep her own pitch? "Check voices" has each say a few lines to the server,
/// unheard, and measures them; replies she has spoken are counted as they go (VoiceCheck.swift).
struct VoiceHealthCard: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let check = model.voiceCheck
        let up = model.services.voice.isUp
        SettingsCard(
            title: "Voice check",
            footer: "Check voices has each companion say four lines to the voice server, unheard, and measures her pitch. Recalibrate measures her usual pitch again."
        ) {
            CardRow {
                BadgeLabel(symbol: "waveform", title: "Voices", detail: serverDetail)
            } trailing: {
                StatusLabel(model.services.voice)
            }
            ForEach(Companion.allCases) { c in
                let summary = VoiceCheck.summary(checked: check.checked[c], live: check.live[c])
                CardRow {
                    BadgeLabel(symbol: "person.wave.2", title: c.fullName, detail: detail(c, summary))
                } trailing: {
                    HStack(spacing: Theme.Space.s) {
                        status(c, summary)
                        if !summary.drifting.isEmpty, check.phase[c] != .recalibrating {
                            Button("Recalibrate") { check.recalibrate(c, langs: summary.drifting) }
                                .disabled(check.running || !up)
                                .help("Measure \(c.fullName)'s usual pitch again. Takes a minute or two.")
                        }
                    }
                }
            }
            CardRow(divider: false) {
                BadgeLabel(symbol: "checkmark.seal", title: "Check voices", detail: up ? languagesLine : "Voices aren't running.")
            } trailing: {
                if check.running {
                    Button("Stop") { check.cancel() }
                } else {
                    Button("Check Voices") { check.checkAll(langs: VoiceCheck.languages(for: model.prefs.replyLanguage)) }
                        .disabled(!up)
                }
            }
        }
        .task {
            // The live count, read again while the pane is open.
            while !Task.isCancelled {
                await model.voiceCheck.refreshLive()
                try? await Task.sleep(for: .seconds(30))
            }
        }
    }

    private var languagesLine: String {
        switch VoiceCheck.languages(for: model.prefs.replyLanguage) {
        case ["en"]: "In English. About a minute."
        case ["ja"]: "In Japanese. About two minutes."
        default: "In English and Japanese. About three minutes."
        }
    }

    /// The server row: why it's starting again, when it is.
    private var serverDetail: String {
        if let note = model.services.voiceRestart {
            return "Stopped on its own (\(note.why)). Starting again, try \(note.attempt) of \(note.limit)."
        }
        return "Speaks and listens on this Mac."
    }

    @ViewBuilder
    private func status(_ c: Companion, _ summary: VoiceCheck.Summary) -> some View {
        switch model.voiceCheck.phase[c] ?? .idle {
        case .checking: StatusLabel(text: "Checking…", tone: .busy)
        case .recalibrating: StatusLabel(text: "Measuring…", tone: .busy)
        case .failed: StatusLabel(text: "Couldn't check", tone: .failed)
        case .idle: StatusLabel(text: summary.text, tone: summary.tone)
        }
    }

    private func detail(_ c: Companion, _ summary: VoiceCheck.Summary) -> String? {
        if case .failed(let why) = model.voiceCheck.phase[c] ?? .idle { return why }
        if model.voiceCheck.phase[c] == .recalibrating { return "Measuring her usual pitch again. A minute or two." }
        return summary.detail
    }
}
