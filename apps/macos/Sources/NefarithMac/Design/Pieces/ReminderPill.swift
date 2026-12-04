// Adapted from SwiftPieces "reminder-pill" (https://swiftpieces.com/docs/components/inputs/reminder-pill) and "glass-quick-add" (https://swiftpieces.com/docs/components/glass/glass-quick-add), MIT + Commons Clause; see LICENSE-SwiftPieces.txt in this folder.

import SwiftUI

/// Quick add, folded into one glass pill: "Add a reminder or note". Click it and it opens in place
/// into a field with the usual times grown out of it (in 20 minutes, in an hour, this evening,
/// tomorrow morning). Return saves; the pill confirms with a check and folds back.
///
/// What it saves goes through the hub's existing routes only: a reminder is `POST /api/reminders`,
/// a note is something she remembers (`POST /api/memories`).
struct QuickAdd: View {
    enum Kind: String, CaseIterable, Identifiable {
        case reminder, note
        var id: String { rawValue }
        var title: String { self == .reminder ? "Reminder" : "Note" }
        var symbol: String { self == .reminder ? "bell.fill" : "text.badge.star" }
        var prompt: String { self == .reminder ? "Remind me to…" : "Something she should remember" }
    }

    let companion: Companion
    /// The hub is up; saving needs it.
    let available: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    #if DEBUG
    @State private var open = UserDefaults.standard.bool(forKey: "NefDebugQuickAdd")
    #else
    @State private var open = false
    #endif
    @State private var kind: Kind = .reminder
    @State private var text = ""
    @State private var when: QuickAddTime.Preset.ID?
    @State private var status: StatusMorph.State = .idle
    @State private var message: String?
    @FocusState private var fieldFocused: Bool

    var body: some View {
        let presets = QuickAddTime.presets(now: .now)
        let chosen = presets.first { $0.id == when } ?? presets[0]
        GlassGroup(spacing: 4) {
            VStack(alignment: .leading, spacing: 8) {
                if open {
                    capture(presets: presets, chosen: chosen)
                        .transition(motionTransition(.opacity.combined(with: .scale(scale: 0.97, anchor: .top))))
                } else {
                    pill
                        .transition(motionTransition(.opacity))
                }
            }
        }
        .animation(reduceMotion ? .easeOut(duration: 0.18) : .spring(duration: 0.36, bounce: 0.15), value: open)
        .animation(reduceMotion ? .easeOut(duration: 0.18) : .spring(duration: 0.3, bounce: 0.1), value: kind)
    }

    // MARK: Folded

    private var pill: some View {
        Button {
            open = true
            fieldFocused = true
        } label: {
            HStack(spacing: 8) {
                if status == .success {
                    StatusMorph(state: .success, size: 16, success: companion.glow, ink: Theme.night)
                } else {
                    Image(systemName: "plus").font(.system(size: 12, weight: .bold)).frame(width: 16)
                }
                if let message, status == .success {
                    MorphText(text: message)
                } else {
                    Text(available ? "Add a reminder or note" : "Reminders open once Nefarith is ready")
                }
                Spacer(minLength: 0)
            }
            .font(.callout.weight(.medium))
            .foregroundStyle(status == .success ? .primary : .secondary)
            .padding(.horizontal, 14)
            .frame(height: 36)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .glassSurface(.capsule, interactive: true)
        .disabled(!available)
    }

    // MARK: Open

    private func capture(presets: [QuickAddTime.Preset], chosen: QuickAddTime.Preset) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                ForEach(Kind.allCases) { k in
                    chip(k.title, symbol: k.symbol, on: kind == k) { kind = k }
                }
                Spacer(minLength: 0)
                Button {
                    close()
                } label: {
                    Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).frame(width: 22, height: 22)
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .accessibilityLabel("Close")
            }
            HStack(spacing: 8) {
                TextField(kind.prompt, text: $text)
                    .textFieldStyle(.plain)
                    .font(.body)
                    .focused($fieldFocused)
                    .onAppear { fieldFocused = true }
                    .onSubmit { save(chosen) }
                    .onKeyPress(.escape) { close(); return .handled }
                    .disabled(status == .loading)
                Button { save(chosen) } label: {
                    ZStack {
                        if status == .idle {
                            Image(systemName: "arrow.up").font(.system(size: 12, weight: .bold))
                        } else {
                            StatusMorph(state: status, size: 16, stroke: Theme.night, ink: Theme.night)
                        }
                    }
                    .foregroundStyle(Theme.night)
                    .frame(width: 26, height: 26)
                    .background(companion.glow, in: .circle)
                }
                .buttonStyle(.plain)
                .disabled(trimmed.isEmpty || status == .loading)
                .opacity(trimmed.isEmpty ? 0.45 : 1)
                .accessibilityLabel(kind == .reminder ? "Set reminder" : "Save note")
            }
            .padding(.leading, 12)
            .padding(.trailing, 5)
            .frame(height: 36)
            .glassSurface(.capsule)
            if kind == .reminder {
                // The usual times grow out of the field, a beat apart.
                HStack(spacing: 8) {
                    ForEach(Array(presets.enumerated()), id: \.element.id) { i, preset in
                        chip(preset.label, on: preset.id == chosen.id) { when = preset.id }
                            .transition(motionTransition(.opacity.combined(with: .scale(scale: 0.8, anchor: .top)))
                                .animation(.spring(duration: 0.34, bounce: 0.2).delay(reduceMotion ? 0 : Double(i) * 0.03)))
                    }
                }
            }
            if let message, status == .failure {
                Label(message, systemImage: "exclamationmark.circle.fill")
                    .font(.caption)
                    .foregroundStyle(.red)
                    .transition(.opacity)
            }
        }
    }

    private func chip(_ title: String, symbol: String? = nil, on: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                if let symbol { Image(systemName: symbol).font(.system(size: 10, weight: .semibold)) }
                Text(title).lineLimit(1)
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(on ? Theme.night : .primary)
            .padding(.horizontal, 9)
            .frame(height: 24)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .glassSurface(.capsule, tint: on ? companion.glow : nil, interactive: true)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func motionTransition(_ t: AnyTransition) -> AnyTransition { reduceMotion ? .opacity : t }

    private func close() {
        open = false
        fieldFocused = false
        if status != .loading { status = .idle; message = nil }
    }

    private func save(_ preset: QuickAddTime.Preset) {
        let content = trimmed
        guard !content.isEmpty, status != .loading else { return }
        status = .loading
        message = nil
        let kind = kind
        let companion = companion
        Task { @MainActor in
            do {
                switch kind {
                case .reminder: try await HubClient.addReminder(text: content, at: preset.date, companion: companion)
                case .note: try await HubClient.remember(content)
                }
                status = .success
                NotificationCenter.default.post(name: .nefarithHubDataChanged, object: nil)
                message = kind == .reminder ? "Reminder set for \(preset.spoken)" : "\(companion.shortName) will remember"
                text = ""
                try? await Task.sleep(for: .milliseconds(700))
                open = false
                fieldFocused = false
                // The confirmation stays on the folded pill for a moment, then the pill is itself again.
                try? await Task.sleep(for: .seconds(3))
                if status == .success { status = .idle; message = nil }
            } catch {
                status = .failure
                message = error.localizedDescription
                try? await Task.sleep(for: .seconds(1.6))
                if status == .failure { status = .idle }
            }
        }
    }
}

/// The usual reminder times, worked out from now: two relative ones and the next evening and morning.
enum QuickAddTime {
    struct Preset: Identifiable, Equatable {
        let id: String
        /// On the chip: "20 min", "1 hour", "6 pm", "Tomorrow".
        let label: String
        /// In the confirmation: "Reminder set for 6 pm".
        let spoken: String
        let date: Date
    }

    static func presets(now: Date, calendar: Calendar = .current) -> [Preset] {
        var list = [
            Preset(id: "20m", label: "20 min", spoken: "20 minutes from now", date: now.addingTimeInterval(20 * 60)),
            Preset(id: "1h", label: "1 hour", spoken: "an hour from now", date: now.addingTimeInterval(60 * 60)),
        ]
        let hour = calendar.component(.hour, from: now)
        // This evening at 6 until 4 pm; after that, 8 pm until 6:30 pm; later still, no evening chip.
        if hour < 16, let six = calendar.date(bySettingHour: 18, minute: 0, second: 0, of: now) {
            list.append(Preset(id: "evening", label: "6 pm", spoken: "6 pm", date: six))
        } else if now < (calendar.date(bySettingHour: 18, minute: 30, second: 0, of: now) ?? now),
                  let eight = calendar.date(bySettingHour: 20, minute: 0, second: 0, of: now) {
            list.append(Preset(id: "evening", label: "8 pm", spoken: "8 pm", date: eight))
        }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)),
           let nine = calendar.date(bySettingHour: 9, minute: 0, second: 0, of: tomorrow) {
            list.append(Preset(id: "tomorrow", label: "Tomorrow 9 am", spoken: "9 am tomorrow", date: nine))
        }
        return list
    }
}
