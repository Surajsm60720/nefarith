import SwiftUI

/// Settings › Appearance: the windows, her model, the reply box and the listening marks.
struct AppearancePane: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var prefs = model.prefs
        VStack(alignment: .leading, spacing: Theme.Space.l) {
            SettingsCard(title: "Windows") {
                CardRow(divider: false) {
                    Text("Appearance")
                } trailing: {
                    GlassSegments(options: AppearanceMode.allCases, selection: $prefs.appearance, label: \.title, systemImage: { mode in
                        switch mode {
                        case .system: "circle.lefthalf.filled"
                        case .light: "sun.max"
                        case .dark: "moon"
                        }
                    })
                    .frame(width: 300)
                    .accessibilityLabel("Appearance")
                }
            }

            SettingsCard(title: "Stage", footer: "The glass never goes fully clear, so her words stay easy to read.") {
                ReplyBoxRow(glass: $prefs.replyBoxGlass, companion: model.prefs.activeCompanion)
            }

            HerModelCard()

            SettingsCard(title: "While she's with you", footer: "Animations stop when Reduce Motion is on in System Settings → Accessibility.") {
                CardRow {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Show her state in the menu bar")
                        Text("A wave, lights or bars beside the icon while she listens, thinks or talks.").font(.caption).foregroundStyle(.secondary)
                    }
                } trailing: {
                    Toggle("Show her state in the menu bar", isOn: $prefs.animateMenuBar).labelsHidden().toggleStyle(.flow)
                }
                CardRow(divider: false) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Show the listening pill")
                        Text("A small badge under the menu bar while you're in another app.").font(.caption).foregroundStyle(.secondary)
                    }
                } trailing: {
                    Toggle("Show the listening pill", isOn: $prefs.showListeningHUD).labelsHidden().toggleStyle(.flow)
                }
            }

            SettingsCard(title: "How they show what they're doing") {
                ListeningGallery()
            }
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
                VStack(alignment: .leading, spacing: 1) {
                    Text("Show her model")
                    Text("Off, her mark takes her place and the stage uses far less power.").font(.caption).foregroundStyle(.secondary)
                }
            } trailing: {
                Toggle("Show her model", isOn: $prefs.showModel).labelsHidden().toggleStyle(.flow)
            }
            CardRow(divider: status != nil) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Hide it while your Mac is busy")
                    Text("When your Mac is working hard, running hot or in Low Power Mode. It comes back once things calm down.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            } trailing: {
                Toggle("Hide it while your Mac is busy", isOn: $prefs.autoHideModel).labelsHidden().toggleStyle(.flow)
            }
            .disabled(!prefs.showModel)
            if let status {
                CardRow(divider: false) {
                    Label(status.text, systemImage: control.showAnyway ? "eye" : "eye.slash")
                        .foregroundStyle(.secondary)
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

/// Settings › Appearance › Reply box: how solid the night glass behind her replies on the stage
/// is, with a preview of the box over a stand-in for her. The stage changes as the slider moves.
private struct ReplyBoxRow: View {
    @Binding var glass: Double
    let companion: Companion

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.m) {
            CardRow(divider: false) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Reply box")
                    Text("How much of her shows through behind her words.").font(.caption).foregroundStyle(.secondary)
                }
            } trailing: {
                HStack(spacing: Theme.Space.s) {
                    Slider(value: $glass, in: Preferences.replyBoxGlassRange, step: 0.05) {
                        Text("Reply box")
                    } minimumValueLabel: {
                        Image(systemName: "circle.dotted").accessibilityLabel("Clearer")
                    } maximumValueLabel: {
                        Image(systemName: "circle.fill").accessibilityLabel("More solid")
                    }
                    .labelsHidden()
                    .frame(width: 220)
                    .accessibilityValue("\(Int((glass * 100).rounded())) percent")
                    Text("\(Int((glass * 100).rounded())) %")
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                        .frame(width: 44, alignment: .trailing)
                }
            }
            ReplyBoxPreview(glass: glass, companion: companion)
                .padding(.bottom, Theme.Space.s)
        }
    }
}

/// The stage's dialogue box in miniature: night glass at the chosen strength over a night sky
/// with her colour and a pale band where her face and hands would be, which is what thin glass
/// has to hold the words over. Matches `.dialogue` in apps/web/src/styles.css.
private struct ReplyBoxPreview: View {
    let glass: Double
    let companion: Companion

    var body: some View {
        ZStack(alignment: .bottom) {
            LinearGradient(colors: [Theme.night, Color(hex: 0x1E1B28)], startPoint: .top, endPoint: .bottom)
            RadialGradient(colors: [companion.glow.opacity(0.55), .clear], center: .init(x: 0.5, y: 0.35), startRadius: 0, endRadius: 170)
            // Something light behind the box, like her skin or a bright ribbon.
            Capsule()
                .fill(Color(hex: 0xF3E6E1).opacity(0.85))
                .frame(width: 150, height: 54)
                .offset(x: 70, y: -24)
                .blur(radius: 6)
            VStack(alignment: .leading, spacing: 4) {
                Text(companion.fullName)
                    .font(.system(.callout, design: .rounded).weight(.bold))
                    .foregroundStyle(companion.glow)
                Text("I moved your call to four, and I'll remind you at quarter to.")
                    .font(.body.weight(.medium))
                    .foregroundStyle(Theme.moon)
                    .lineLimit(2)
            }
            .shadow(color: .black.opacity(Self.shadow(glass)), radius: 1.5, y: 1)
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .fill(.ultraThinMaterial)
                    .environment(\.colorScheme, .dark)
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .fill(Theme.night.opacity(glass))
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(.white.opacity(0.12), lineWidth: 1)
            }
            .padding(14)
        }
        .frame(height: 150)
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Preview of the reply box")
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
