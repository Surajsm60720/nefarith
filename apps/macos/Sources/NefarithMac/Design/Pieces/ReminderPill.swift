// Adapted from SwiftPieces "reminder-pill" (https://swiftpieces.com/docs/components/inputs/reminder-pill) and "glass-quick-add" (https://swiftpieces.com/docs/components/glass/glass-quick-add), MIT + Commons Clause; see LICENSE-SwiftPieces.txt in this folder.

import SwiftUI

/// Quick add, folded into one glass pill: "Add a reminder or note". Click it and it opens in place
/// into a field with the usual times grown out of it (in 20 minutes, in an hour, this evening,
/// tomorrow morning). Return saves; the pill confirms with a check and folds back.
///
/// "Pick a time…" swaps the usual times for a day and a time of the owner's own (Today, Tomorrow,
/// or any date, and a time). Return saves; Escape or the back chevron goes back to the usual times.
/// A time already past is refused with a short line under it.
///
/// What it saves goes through the hub's existing routes only: a reminder is `POST /api/reminders`,
/// a note goes to the Notes tab, word for word (`POST /api/notes`).
struct QuickAdd: View {
    enum Kind: String, CaseIterable, Identifiable {
        case reminder, note
        var id: String { rawValue }
        var title: String { self == .reminder ? "Reminder" : "Note" }
        var symbol: String { self == .reminder ? "bell.fill" : "text.badge.star" }
        var prompt: String { self == .reminder ? "Remind me to…" : "Write a note…" }
    }

    let companion: Companion
    /// The hub is up; saving needs it.
    let available: Bool
    /// "Lock memories and reminders" is on and this Mac isn't unlocked: nothing can be added.
    var locked = false
    /// Opens the unlock window.
    var onUnlock: () -> Void = {}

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
    /// The last save met the lock.
    @State private var hitLock = false
    /// The owner is picking a time of their own instead of one of the usual ones.
    @State private var picking = false
    @State private var custom = QuickAddTime.suggested(now: .now)
    @FocusState private var fieldFocused: Bool
    @FocusState private var dayFocused: Bool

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
        .animation(reduceMotion ? .easeOut(duration: 0.18) : .spring(duration: 0.32, bounce: 0.12), value: picking)
        // While it's open, Escape is the quick add's: back out of the picker, else fold up. The panel's
        // own Escape (close) stands down meanwhile; see MenuBarPopover.
        .preference(key: QuickAddHoldsEscape.self, value: open)
        .background {
            if open {
                Button("Back", action: escape)
                    .keyboardShortcut(.cancelAction)
                    .hidden()
            }
        }
    }

    // MARK: Folded

    private var pill: some View {
        Button {
            // Locked: the pill opens the unlock window instead.
            if locked && available {
                onUnlock()
                return
            }
            open = true
            fieldFocused = true
        } label: {
            HStack(spacing: 8) {
                if status == .success {
                    StatusMorph(state: .success, size: 16, success: companion.glow, ink: Theme.night)
                } else {
                    Image(systemName: locked && available ? "lock.fill" : "plus").font(.system(size: 12, weight: .bold)).frame(width: 16)
                }
                if let message, status == .success {
                    MorphText(text: message)
                } else if locked && available {
                    Text("Locked. Unlock to add reminders and notes")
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
        let target = picking && kind == .reminder ? QuickAddTime.Choice(custom: custom) : QuickAddTime.Choice(preset: chosen)
        return VStack(alignment: .leading, spacing: 10) {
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
                    .onSubmit { save(target) }
                    .onKeyPress(.escape) { escape(); return .handled }
                    .disabled(status == .loading)
                Button { save(target) } label: {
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
                // Return saves from the day and time fields too.
                .keyboardShortcut(picking && kind == .reminder ? .defaultAction : nil)
                .accessibilityLabel(kind == .reminder ? "Set reminder" : "Save note")
            }
            .padding(.leading, 12)
            .padding(.trailing, 5)
            .frame(height: 36)
            .glassSurface(.capsule)
            if kind == .reminder {
                if picking {
                    picker
                        .transition(motionTransition(.opacity.combined(with: .scale(scale: 0.96, anchor: .top))))
                } else {
                    // The usual times grow out of the field, a beat apart; "Pick a time…" wraps when the row is full.
                    ChipFlow(spacing: 8) {
                        ForEach(Array(presets.enumerated()), id: \.element.id) { i, preset in
                            chip(preset.label, on: preset.id == chosen.id) { when = preset.id }
                                .transition(motionTransition(.opacity.combined(with: .scale(scale: 0.8, anchor: .top)))
                                    .animation(.spring(duration: 0.34, bounce: 0.2).delay(reduceMotion ? 0 : Double(i) * 0.03)))
                        }
                        chip("Pick a time…", symbol: "calendar", on: false) { startPicking(from: chosen) }
                            .transition(motionTransition(.opacity.combined(with: .scale(scale: 0.8, anchor: .top)))
                                .animation(.spring(duration: 0.34, bounce: 0.2).delay(reduceMotion ? 0 : Double(presets.count) * 0.03)))
                    }
                    .transition(motionTransition(.opacity))
                }
            }
            if let message, status == .failure {
                if hitLock {
                    // Calm: nothing went wrong, it's locked. Unlock, then send again.
                    HStack(spacing: 8) {
                        Label(message, systemImage: "lock.fill")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Spacer(minLength: 0)
                        Button("Unlock…", action: onUnlock)
                            .buttonStyle(.glass)
                            .controlSize(.small)
                    }
                    .transition(.opacity)
                } else {
                    Label(message, systemImage: "exclamationmark.circle.fill")
                        .font(.caption)
                        .foregroundStyle(.red)
                        .transition(.opacity)
                }
            }
        }
    }

    /// A day and a time of the owner's own: native fields (type or arrow through them; the day opens
    /// a calendar on click), Today and Tomorrow for the common case, and how far off it is.
    private var picker: some View {
        let now = Date.now
        let problem = QuickAddTime.problem(custom, now: now)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Button { endPicking() } label: {
                    Image(systemName: "chevron.left").font(.system(size: 10, weight: .bold)).frame(width: 22, height: 22)
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .help("Back to the usual times")
                .accessibilityLabel("Back to the usual times")
                DatePicker("Day", selection: $custom, displayedComponents: .date)
                    .datePickerStyle(.compact)
                    .labelsHidden()
                    .focused($dayFocused)
                DatePicker("Time", selection: $custom, displayedComponents: .hourAndMinute)
                    .datePickerStyle(.compact)
                    .labelsHidden()
                Spacer(minLength: 0)
            }
            .font(.callout)
            .padding(.leading, 5)
            .padding(.trailing, 10)
            .frame(height: 32)
            .glassSurface(.capsule)
            HStack(spacing: 8) {
                chip("Today", on: QuickAddTime.isDay(custom, offset: 0, from: now)) { custom = QuickAddTime.moving(custom, toDayOffset: 0, from: now) }
                chip("Tomorrow", on: QuickAddTime.isDay(custom, offset: 1, from: now)) { custom = QuickAddTime.moving(custom, toDayOffset: 1, from: now) }
                Spacer(minLength: 0)
                Text(problem ?? QuickAddTime.until(custom, now: now))
                    .font(.caption)
                    .foregroundStyle(problem == nil ? AnyShapeStyle(.secondary) : AnyShapeStyle(Color.red))
                    .lineLimit(1)
                    .contentTransition(.opacity)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Pick a time")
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
        picking = false
        fieldFocused = false
        if status != .loading { status = .idle; message = nil }
    }

    /// Escape: out of the picker first, then fold up.
    private func escape() {
        if picking && kind == .reminder { endPicking() } else { close() }
    }

    private func startPicking(from preset: QuickAddTime.Preset) {
        // Start from the chip that was chosen, unless that's the first one: then the next sensible hour.
        custom = preset.id == "20m" ? QuickAddTime.suggested(now: .now) : preset.date
        if status == .failure { status = .idle; message = nil }
        picking = true
        dayFocused = true
    }

    private func endPicking() {
        picking = false
        if status == .failure { status = .idle; message = nil }
        fieldFocused = true
    }

    private func save(_ choice: QuickAddTime.Choice) {
        let content = trimmed
        guard !content.isEmpty, status != .loading else { return }
        if kind == .reminder, let problem = QuickAddTime.problem(choice.date, now: .now) {
            status = .failure
            message = problem
            return
        }
        status = .loading
        message = nil
        hitLock = false
        let kind = kind
        let companion = companion
        Task { @MainActor in
            do {
                switch kind {
                case .reminder: try await HubClient.addReminder(text: content, at: choice.date, companion: companion)
                case .note: try await HubClient.addNote(content)
                }
                status = .success
                NotificationCenter.default.post(name: .nefarithHubDataChanged, object: nil)
                message = kind == .reminder ? "Reminder set for \(choice.spoken)" : "Saved to Notes"
                text = ""
                try? await Task.sleep(for: .milliseconds(700))
                open = false
                picking = false
                fieldFocused = false
                // The confirmation stays on the folded pill for a moment, then the pill is itself again.
                try? await Task.sleep(for: .seconds(3))
                if status == .success { status = .idle; message = nil }
            } catch let failure as HubClient.Failure where failure.locked {
                // Locked since the menu opened: unlock, then add it again.
                hitLock = true
                status = .failure
                message = "Locked. Unlock, then add it again."
                onUnlock()
            } catch {
                hitLock = false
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

    /// What a save goes out with: one of the usual times or the owner's own.
    struct Choice: Equatable {
        let date: Date
        let spoken: String

        init(preset: Preset) { date = preset.date; spoken = preset.spoken }
        init(custom: Date, now: Date = .now, calendar: Calendar = .current) {
            date = custom
            spoken = QuickAddTime.spoken(custom, now: now, calendar: calendar)
        }
    }

    /// The first pick for a time of one's own: the next whole hour at least 15 minutes out (as on the web).
    static func suggested(now: Date, calendar: Calendar = .current) -> Date {
        let later = now.addingTimeInterval(15 * 60)
        let hour = calendar.dateInterval(of: .hour, for: later)?.start ?? later
        return calendar.date(byAdding: .hour, value: 1, to: hour) ?? later
    }

    /// Why a time can't be used, in the owner's words, or nil. The hub refuses the past too.
    static func problem(_ date: Date, now: Date) -> String? {
        date <= now ? "That time has passed. Pick a later one." : nil
    }

    /// In the confirmation: "4:30 pm today", "9:00 am tomorrow", "Friday at 6:00 pm", "Fri 18 Dec at 6:00 pm".
    static func spoken(_ date: Date, now: Date, calendar: Calendar = .current) -> String {
        let clock = clockWords(date, calendar: calendar)
        let days = dayOffset(date, from: now, calendar: calendar)
        switch days {
        case 0: return "\(clock) today"
        case 1: return "\(clock) tomorrow"
        case 2..<7: return "\(formatted(date, "EEEE", calendar)) at \(clock)"
        default:
            let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
            return "\(formatted(date, sameYear ? "EEE d MMM" : "EEE d MMM yyyy", calendar)) at \(clock)"
        }
    }

    /// How far off: "in 25 min", "in 2 h 10 min", "in 3 days".
    static func until(_ date: Date, now: Date) -> String {
        let minutes = Int((date.timeIntervalSince(now) / 60).rounded())
        if minutes < 1 { return "in under a minute" }
        if minutes < 60 { return "in \(minutes) min" }
        if minutes < 48 * 60 {
            let rest = minutes % 60
            return "in \(minutes / 60) h" + (rest > 0 ? " \(rest) min" : "")
        }
        return "in \(Int((Double(minutes) / (24 * 60)).rounded())) days"
    }

    static func isDay(_ date: Date, offset: Int, from now: Date, calendar: Calendar = .current) -> Bool {
        dayOffset(date, from: now, calendar: calendar) == offset
    }

    /// The same time of day, on today (offset 0) or tomorrow (1).
    static func moving(_ date: Date, toDayOffset offset: Int, from now: Date, calendar: Calendar = .current) -> Date {
        let time = calendar.dateComponents([.hour, .minute], from: date)
        guard let day = calendar.date(byAdding: .day, value: offset, to: calendar.startOfDay(for: now)),
              let moved = calendar.date(bySettingHour: time.hour ?? 9, minute: time.minute ?? 0, second: 0, of: day)
        else { return date }
        return moved
    }

    private static func dayOffset(_ date: Date, from now: Date, calendar: Calendar) -> Int {
        calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)).day ?? 0
    }

    private static func clockWords(_ date: Date, calendar: Calendar) -> String {
        formatted(date, "h:mm a", calendar).lowercased()
    }

    private static func formatted(_ date: Date, _ format: String, _ calendar: Calendar) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.amSymbol = "am"
        f.pmSymbol = "pm"
        f.dateFormat = format
        return f.string(from: date)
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

/// The quick add holds Escape while it's open (the panel's own Escape stands down).
struct QuickAddHoldsEscape: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

/// Chips in rows: as many as fit on a line, the rest on the next.
private struct ChipFlow: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = rows(width: proposal.width ?? .infinity, subviews: subviews)
        let width = rows.map { $0.width }.max() ?? 0
        let height = rows.reduce(0) { $0 + $1.height } + spacing * CGFloat(max(rows.count - 1, 0))
        return CGSize(width: proposal.width ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in rows(width: bounds.width, subviews: subviews) {
            var x = bounds.minX
            for index in row.indices {
                let size = subviews[index].sizeThatFits(.unspecified)
                subviews[index].place(at: CGPoint(x: x, y: y + (row.height - size.height) / 2), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += row.height + spacing
        }
    }

    private struct Row { var indices: [Int] = []; var width: CGFloat = 0; var height: CGFloat = 0 }

    private func rows(width: CGFloat, subviews: Subviews) -> [Row] {
        var rows: [Row] = []
        var current = Row()
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(.unspecified)
            let needed = current.indices.isEmpty ? size.width : current.width + spacing + size.width
            if needed > width, !current.indices.isEmpty {
                rows.append(current)
                current = Row()
            }
            current.width = current.indices.isEmpty ? size.width : current.width + spacing + size.width
            current.height = max(current.height, size.height)
            current.indices.append(index)
        }
        if !current.indices.isEmpty { rows.append(current) }
        return rows
    }
}
