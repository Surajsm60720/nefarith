import Foundation

/// Where her turn is once you stop talking, for the Live Activity's step line:
/// Thinking → {the connector step the hub named} → Replying. There's no Listening step, and
/// there are no steps at all for a plain reply: the line shows only on a turn where the app kept
/// a connector status (TalkLauncher.isToolStep), else the island just says Thinking, then her words. Plain Foundation, so it
/// can be checked without a phone (`swiftc TalkSteps.swift`).
enum StepMark: Hashable {
    case done, current, upcoming
}

struct TalkStep: Hashable {
    let label: String
    let mark: StepMark
}

enum TalkSteps {
    /// nil while listening, done, stopped, or on a turn with no connector step: those keep the
    /// plain layout (her name, Thinking or Replying, and the words).
    static func of(phase: String, status: String) -> [TalkStep]? {
        let tool = status.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !tool.isEmpty else { return nil }
        let labels = ["Thinking", tool, "Replying"]
        let current: Int
        switch phase {
        case "sending", "thinking": current = 1
        case "speaking": current = labels.count - 1
        default: return nil
        }
        return labels.enumerated().map { index, label in
            TalkStep(label: label, mark: index < current ? .done : index == current ? .current : .upcoming)
        }
    }

    /// "Step 2 of 3: Checking your calendar", for VoiceOver.
    static func spoken(_ steps: [TalkStep]) -> String {
        guard let at = steps.firstIndex(where: { $0.mark == .current }) else { return "" }
        return "Step \(at + 1) of \(steps.count): \(steps[at].label)"
    }
}
