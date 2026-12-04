import SwiftUI

/// The steps of the first-run tour, in order.
enum SetupStep: Int, CaseIterable, Identifiable {
    case welcome, aboutYou, machine, voices, brain, permissions, shortcuts, privacy, ready

    var id: Int { rawValue }

    var title: String {
        switch self {
        case .welcome: "Welcome"
        case .aboutYou: "About You"
        case .machine: "Your Mac"
        case .voices: "Voices"
        case .brain: "Chat Model"
        case .permissions: "Permissions"
        case .shortcuts: "Shortcuts"
        case .privacy: "Privacy"
        case .ready: "Ready"
        }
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

    var body: some View {
        HStack(spacing: 0) {
            SetupSidebar(current: step)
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
        .frame(width: 760, height: 580)
        .ignoresSafeArea()
        .onAppear {
            step = SetupStep(rawValue: model.prefs.setupStep) ?? .welcome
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
        case .permissions: PermissionsStep()
        case .shortcuts: ShortcutsStep()
        case .privacy: PrivacyStep()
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
            .buttonStyle(.borderedProminent)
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
        forward = delta > 0
        withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : Theme.settle) { step = next }
        model.prefs.setupStep = next.rawValue
    }
}

/// The night-sky sidebar: the mark, the steps with where you are, her mark at the foot.
private struct SetupSidebar: View {
    @Environment(AppModel.self) private var model
    let current: SetupStep

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                CrescentMark()
                    .fill(Theme.moon)
                    .frame(width: 22, height: 22)
                Text("Nefarith")
                    .font(.system(.title3, design: .rounded).weight(.semibold))
                    .foregroundStyle(Theme.moon)
            }
            .padding(.top, 44)
            .padding(.bottom, Theme.Space.xl)
            .accessibilityElement(children: .combine)

            VStack(alignment: .leading, spacing: 2) {
                ForEach(SetupStep.allCases) { step in
                    StepRow(step: step, state: state(of: step))
                }
            }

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
        case .ready: "Almost there."
        default: "Change any of this later in Settings."
        }
    }

    private func state(of step: SetupStep) -> StepRow.State {
        if step == current { return .current }
        return step.rawValue < current.rawValue ? .done : .upcoming
    }
}

private struct StepRow: View {
    enum State { case done, current, upcoming }
    let step: SetupStep
    let state: State

    var body: some View {
        HStack(spacing: 10) {
            ZStack {
                switch state {
                case .done:
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.moonDim)
                case .current:
                    Circle().fill(Theme.moon).frame(width: 8, height: 8)
                case .upcoming:
                    Circle().strokeBorder(Theme.nightLine, lineWidth: 1.5).frame(width: 8, height: 8)
                }
            }
            .frame(width: 16)
            Text(step.title)
                .font(.callout.weight(state == .current ? .semibold : .regular))
                .foregroundStyle(state == .upcoming ? Theme.moonDim.opacity(0.7) : Theme.moon)
        }
        .padding(.vertical, 5)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(state == .current ? .isSelected : [])
        .accessibilityValue(state == .done ? "Done" : state == .current ? "Current step" : "")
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
