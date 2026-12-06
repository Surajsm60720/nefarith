import SwiftUI

/// The steps of the first-run tour, in order. Adding, removing or moving a step changes
/// the saved `setupStep` index: bump `layout` and teach `migrated` the old order.
enum SetupStep: Int, CaseIterable, Identifiable {
    case welcome, aboutYou, machine, brain, voices, speech, language, permissions, shortcuts, privacy, connectors, ready

    var id: Int { rawValue }

    var title: String {
        switch self {
        case .welcome: "Welcome"
        case .aboutYou: "About You"
        case .machine: "Your Mac"
        case .brain: "Chat Model"
        case .voices: "Voices"
        case .speech: "Speaking"
        case .language: "Language"
        case .permissions: "Permissions"
        case .shortcuts: "Shortcuts"
        case .privacy: "Privacy"
        case .connectors: "Connections"
        case .ready: "Ready"
        }
    }

    /// The order `setupStep` is saved in. 0 was the first, nine-step tour.
    static let layout = 1

    /// The first tour's order, so a saved index from it lands on the same step.
    private static let firstLayout: [SetupStep] = [.welcome, .aboutYou, .machine, .voices, .brain, .permissions, .shortcuts, .privacy, .ready]

    /// A saved step index in this tour's order. From the first tour, an owner midway resumes
    /// on the earliest step they haven't finished, so a step added or moved before where they
    /// were isn't skipped. Out of range goes back to Welcome.
    static func migrated(_ index: Int, fromLayout saved: Int, completed: Bool = false) -> Int {
        guard saved < layout else { return SetupStep(rawValue: index)?.rawValue ?? 0 }
        guard firstLayout.indices.contains(index) else { return 0 }
        if completed { return firstLayout[index].rawValue }
        let finished = Set(firstLayout.prefix(index))
        return (allCases.first { !finished.contains($0) } ?? firstLayout[index]).rawValue
    }
}

/// First-run setup, laid out like the macOS Installer: the steps down a night-sky sidebar,
/// the current step on the right, Back and Continue at the bottom. Quitting midway
/// resumes on the same step.
struct SetupFlow: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var onFinish: () -> Void

    @State private var step: SetupStep = .welcome
    @State private var forward = true
    /// The furthest step reached this session, so the trail can go forward again after Back.
    @State private var reached: SetupStep = .welcome

    var body: some View {
        HStack(spacing: 0) {
            SetupSidebar(current: step, reached: reached) { go(to: $0) }
                .frame(width: 220)
            VStack(spacing: 0) {
                ZStack {
                    stepView(step)
                        .id(step)
                        .transition(transition)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .clipped()
                Divider()
                footer
            }
            .background(.background)
        }
        .frame(width: 760, height: 620)
        .ignoresSafeArea()
        .onAppear {
            step = SetupStep(rawValue: model.prefs.setupStep) ?? .welcome
            reached = step
        }
    }

    @ViewBuilder
    private func stepView(_ step: SetupStep) -> some View {
        switch step {
        case .welcome: WelcomeStep()
        case .aboutYou: AboutYouStep()
        case .machine: MachineStep()
        case .voices: VoicesStep()
        case .brain: BrainStep()
        case .speech: SpeechStep()
        case .language: LanguageStep()
        case .permissions: PermissionsStep()
        case .shortcuts: ShortcutsStep()
        case .privacy: PrivacyStep()
        case .connectors: ConnectorsStep()
        case .ready: ReadyStep()
        }
    }

    private var transition: AnyTransition {
        if reduceMotion { return .opacity }
        let edge: Edge = forward ? .trailing : .leading
        return .asymmetric(
            insertion: .move(edge: edge).combined(with: .opacity),
            removal: .move(edge: edge == .trailing ? .leading : .trailing).combined(with: .opacity))
    }

    private var footer: some View {
        HStack {
            if step != .welcome {
                Button("Back") { go(-1) }
                    .keyboardShortcut("[", modifiers: .command)
            }
            Spacer()
            if let skip = skipLabel {
                Button(skip) { go(1) }
            }
            Button(continueLabel) {
                if step == .ready { onFinish() } else { go(1) }
            }
            .keyboardShortcut(.defaultAction)
            .buttonStyle(.glassProminent)
            .disabled(!canContinue)
        }
        .controlSize(.large)
        .padding(.horizontal, Theme.Space.l)
        .padding(.vertical, Theme.Space.m)
    }

    private var continueLabel: String {
        switch step {
        case .welcome: "Get Started"
        case .ready: "Meet \(model.prefs.activeCompanion.shortName)"
        default: "Continue"
        }
    }

    /// Steps that can be left for later say so plainly.
    private var skipLabel: String? {
        switch step {
        case .brain where !model.llm.hasWorkingChat && model.llm.inheritedAnthropic == .none: "Set Up Later"
        default: nil
        }
    }

    private var canContinue: Bool {
        switch step {
        case .machine: model.machine.canContinue
        case .brain: model.llm.hasWorkingChat || model.llm.inheritedAnthropic != .none
        case .ready: model.services.hub.isUp
        default: true
        }
    }

    private func go(_ delta: Int) {
        guard let next = SetupStep(rawValue: step.rawValue + delta) else { return }
        go(to: next)
    }

    private func go(to next: SetupStep) {
        guard next != step else { return }
        forward = next.rawValue > step.rawValue
        withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : Theme.settle) { step = next }
        if next.rawValue > reached.rawValue { reached = next }
        model.prefs.setupStep = next.rawValue
    }
}

/// The night-sky sidebar: the mark, the step trail, her mark at the foot.
private struct SetupSidebar: View {
    @Environment(AppModel.self) private var model
    let current: SetupStep
    let reached: SetupStep
    var onSelect: (SetupStep) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                BrandMark()
                    .frame(width: 24, height: 24)
                Text("Nefarith")
                    .font(.system(.title3, design: .rounded).weight(.semibold))
                    .foregroundStyle(Theme.moon)
            }
            .padding(.top, 44)
            .padding(.bottom, Theme.Space.xl)
            .accessibilityElement(children: .combine)

            StepTrail(
                steps: SetupStep.allCases.map(\.title),
                current: current.rawValue,
                reached: reached.rawValue
            ) { index in
                if let step = SetupStep(rawValue: index) { onSelect(step) }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Setup steps")

            Spacer()

            HStack(spacing: 10) {
                CompanionEmblem(companion: model.prefs.activeCompanion, phase: .thinking, size: 30)
                Text(footnote)
                    .font(.caption)
                    .foregroundStyle(Theme.moonDim)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.bottom, Theme.Space.l)
        }
        .padding(.horizontal, Theme.Space.l)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background {
            LinearGradient(colors: [Color(hex: 0x241E36), Theme.night], startPoint: .top, endPoint: .bottom)
                .ignoresSafeArea()
        }
        .environment(\.colorScheme, .dark)
    }

    private var footnote: String {
        switch current {
        case .welcome: "\(model.prefs.activeCompanion.shortName) is waiting."
        case .connectors: "Everything here starts off."
        case .ready: "Almost there."
        default: "Change any of this later in Settings."
        }
    }
}

/// The top of every step: a title, one line of why, then the content.
struct StepPage<Content: View>: View {
    let title: String
    let subtitle: String
    @ViewBuilder var content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Space.l) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(title)
                        .font(.title.weight(.semibold))
                    Text(subtitle)
                        .font(.body)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                content
            }
            .frame(maxWidth: 480, alignment: .leading)
            .padding(.horizontal, Theme.Space.xxl)
            .padding(.top, 48)
            .padding(.bottom, Theme.Space.l)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollBounceBehavior(.basedOnSize)
    }
}
