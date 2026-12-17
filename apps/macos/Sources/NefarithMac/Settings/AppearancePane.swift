import SwiftUI

/// Settings › Appearance: the windows, her model, the reply box and the listening marks.
struct AppearancePane: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var prefs = model.prefs
        // The windows and the stage on the left; her model and her marks on the right.
        SettingsColumns {
            SettingsCard(title: "Windows") {
                CardRow(divider: false) {
                    BadgeLabel(symbol: "circle.lefthalf.filled", title: "Appearance")
                        .fixedSize()
                } trailing: {
                    GlassSegments(options: AppearanceMode.allCases, selection: $prefs.appearance, label: \.title)
                        .frame(minWidth: 180, idealWidth: 230, maxWidth: 230)
                        .accessibilityLabel("Appearance")
                }
            }

            SettingsCard(title: "Stage", footer: "Her reply pill and the message box both use this. The glass never goes fully clear, so her words stay easy to read.") {
                ReplyGlassRows(glass: $prefs.replyBoxGlass, companion: model.prefs.activeCompanion)
            }

            HerModelCard()
                .settingsColumn(.trailing)

            SettingsCard(title: "While she's with you", footer: "Animations stop when Reduce Motion is on in System Settings → Accessibility.") {
                CardRow {
                    BadgeLabel(symbol: "menubar.rectangle", title: "Show her state in the menu bar", detail: "A wave, lights or bars beside the icon while she listens, thinks or talks.")
                } trailing: {
                    Toggle("Show her state in the menu bar", isOn: $prefs.animateMenuBar).labelsHidden().toggleStyle(.flow)
                }
                CardRow(divider: false) {
                    BadgeLabel(symbol: "mic", title: "Show the listening pill", detail: "A small badge under the menu bar while you're in another app.")
                } trailing: {
                    Toggle("Show the listening pill", isOn: $prefs.showListeningHUD).labelsHidden().toggleStyle(.flow)
                }
            }
            .settingsColumn(.trailing)

            SettingsCard(title: "How they show what they're doing") {
                ListeningGallery()
            }
            .settingsColumn(.trailing)
        }
    }
}

/// Settings › Appearance › Her model: show the 2D model or her mark, and hide it by itself while
/// the Mac is busy (StageModel.swift). Says when it's hidden now, with a way to show it anyway.
private struct HerModelCard: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var prefs = model.prefs
        let control = model.stageModel
        let status = HerModelStatus.line(busy: control.busy, autoHide: prefs.showModel && prefs.autoHideModel, showAnyway: control.showAnyway)
        SettingsCard(title: "Her model", footer: "Her words, name and mood stay either way.") {
            CardRow {
                BadgeLabel(symbol: "person.crop.circle", title: "Show her model", detail: "Off, her mark takes her place and the stage uses far less power.")
            } trailing: {
                Toggle("Show her model", isOn: $prefs.showModel).labelsHidden().toggleStyle(.flow)
            }
            CardRow(divider: status != nil) {
                BadgeLabel(symbol: "cpu", title: "Hide it while your Mac is busy", detail: "When your Mac is working hard, running hot or in Low Power Mode. It comes back once things calm down.")
            } trailing: {
                Toggle("Hide it while your Mac is busy", isOn: $prefs.autoHideModel).labelsHidden().toggleStyle(.flow)
            }
            .disabled(!prefs.showModel)
            if let status {
                CardRow(divider: false) {
                    HStack(spacing: Theme.Space.m) {
                        RowBadge(symbol: control.showAnyway ? "eye" : "eye.slash")
                        Text(status.text).foregroundStyle(.secondary)
                    }
                } trailing: {
                    Button(control.showAnyway ? "Hide" : "Show Anyway") { control.showAnyway.toggle() }
                }
            }
        }
    }
}

/// The status line under Settings › Appearance › Her model while the Mac is busy, or nil.
enum HerModelStatus {
    struct Line: Equatable { let text: String }

    static func line(busy: BusyReason?, autoHide: Bool, showAnyway: Bool) -> Line? {
        guard autoHide, let busy else { return nil }
        if showAnyway { return Line(text: "Showing anyway while your Mac is busy") }
        switch busy {
        case .busy: return Line(text: "Hidden now while your Mac is busy")
        case .hot: return Line(text: "Hidden now while your Mac cools down")
        case .lowPower: return Line(text: "Hidden now: Low Power Mode is on")
        }
    }
}

/// Settings › Appearance › Stage: how solid the night glass behind her reply pill and the message box
/// is, with a preview of both over a stand-in for her. The stage changes as the slider moves.
/// Kept in `Preferences.replyBoxGlass`; reaches the page as `--dialogue-glass`
/// (`TheatreWindowController.replyBoxScript`).
private struct ReplyGlassRows: View {
    @Binding var glass: Double
    let companion: Companion

    var body: some View {
        let percent = Int((glass * 100).rounded())
        VStack(alignment: .leading, spacing: 0) {
            CardRow(divider: false) {
                BadgeLabel(symbol: "slider.horizontal.3", title: "Reply and message glass", detail: "How solid the glass is behind her words and your message box")
            } trailing: {
                Text("\(percent) %")
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
                    .frame(minWidth: 40, alignment: .trailing)
                    .accessibilityHidden(true)
            }
            HStack(spacing: 10) {
                Text("Clear").font(.caption).foregroundStyle(.secondary)
                Slider(value: $glass, in: Preferences.replyBoxGlassRange, step: 0.05) {
                    Text("Reply and message glass")
                }
                .labelsHidden()
                .accessibilityValue("\(percent) percent")
                Text("Solid").font(.caption).foregroundStyle(.secondary)
            }
            .padding(.leading, 40)
            .padding(.bottom, Theme.Space.m)
            ReplyBoxPreview(glass: glass, companion: companion)
                .padding(.bottom, Theme.Space.xs)
        }
    }
}

/// The stage's reply pill and message box in miniature: night glass at the chosen strength over a
/// night sky with her colour and a pale band where her face and hands would be, which is what thin
/// glass has to hold the words over. Matches `.dialogue` in apps/web/src/styles.css.
private struct ReplyBoxPreview: View {
    let glass: Double
    let companion: Companion

    var body: some View {
        VStack(spacing: 8) {
            // Her reply.
            HStack(spacing: 8) {
                Circle()
                    .fill(RadialGradient(colors: [companion.glow, companion.glow.opacity(0.55)], center: .top, startRadius: 0, endRadius: 14))
                    .overlay { Text(companion.initial).font(.system(size: 10, weight: .bold, design: .rounded)).foregroundStyle(Theme.night) }
                    .frame(width: 20, height: 20)
                Text("Welcome back. How was today?")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(Theme.moon)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .shadow(color: .black.opacity(Self.shadow(glass)), radius: 1.5, y: 1)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background { glassShape(cornerRadius: 14) }
            // Your message box.
            Text("Message \(companion.fullName)")
                .font(.system(size: 12))
                .foregroundStyle(Theme.moon.opacity(0.55))
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background { glassShape(cornerRadius: 12) }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        .frame(height: 132)
        .background {
            ZStack {
                LinearGradient(colors: [Color(hex: 0x171A23), Color(hex: 0x0D0C13)], startPoint: .top, endPoint: .bottom)
                RadialGradient(colors: [companion.glow.opacity(0.5), .clear], center: .init(x: 0.5, y: 0.2), startRadius: 0, endRadius: 170)
                // Something light behind the glass, like her skin or a bright ribbon.
                Capsule()
                    .fill(Color(hex: 0xF3E6E1).opacity(0.85))
                    .frame(width: 130, height: 46)
                    .offset(x: 60, y: 22)
                    .blur(radius: 6)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Preview of her reply and the message box")
    }

    private func glassShape(cornerRadius: CGFloat) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        return ZStack {
            shape.fill(.ultraThinMaterial).environment(\.colorScheme, .dark)
            shape.fill(Theme.night.opacity(glass))
            shape.strokeBorder(.white.opacity(0.12), lineWidth: 1)
        }
    }

    /// The page's text shadow (`TheatreWindowController.replyBoxScript`).
    static func shadow(_ glass: Double) -> Double {
        0.55 * max(0, min(1, (Preferences.replyBoxGlassDefault - glass) / 0.2))
    }
}

/// The presence mark in each companion's colour, live, with a switch to preview each state.
private struct ListeningGallery: View {
    @State private var phase: PresencePhase = .listening

    var body: some View {
        VStack(spacing: Theme.Space.m) {
            GlassSegments(options: [PresencePhase.listening, .thinking, .speaking], selection: $phase, label: { phase in
                switch phase {
                case .listening: "Listening"
                case .thinking: "Thinking"
                default: "Talking"
                }
            })
            .frame(maxWidth: 360)
            .accessibilityLabel("State")
            TimelineView(.animation(minimumInterval: 1.0 / 30)) { context in
                let t = context.date.timeIntervalSinceReferenceDate
                HStack(spacing: Theme.Space.m) {
                    ForEach(Array(Companion.allCases.enumerated()), id: \.element) { i, c in
                        VStack(spacing: 6) {
                            CompanionEmblem(companion: c, phase: phase, level: 0.3 + 0.3 * abs(sin(t * 1.7 + Double(i))), size: 56)
                            Text(c.fullName).font(.callout.weight(.medium))
                        }
                        .frame(maxWidth: .infinity)
                    }
                }
            }
        }
        .padding(.vertical, Theme.Space.s)
    }
}
