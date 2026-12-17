import Foundation

/// Where her turn is once you stop talking, for the Live Activity's step line:
/// Thinking → {the tool step the hub named} → Replying. There's no Listening step, and the tool
/// step is there only when the hub sent a status label for this turn. Plain Foundation, so it
/// can be checked without a phone (`swiftc TalkSteps.swift`).
enum StepMark: Hashable {
    case done, current, upcoming
}

struct TalkStep: Hashable {
    let label: String
    let mark: StepMark
}

enum TalkSteps {
    /// nil while listening, done, or stopped: those keep the listening layout.
    static func of(phase: String, status: String) -> [TalkStep]? {
        let tool = status.trimmingCharacters(in: .whitespacesAndNewlines)
        var labels = ["Thinking"]
        if !tool.isEmpty { labels.append(tool) }
        labels.append("Replying")
        let current: Int
        switch phase {
        case "sending", "thinking": current = tool.isEmpty ? 0 : 1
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
