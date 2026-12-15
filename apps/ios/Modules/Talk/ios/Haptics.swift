import UIKit

/// The phone's haptics (`Talk.haptic`, and the engine's own at talk start, send and stop). Each
/// generator is made the first time its kind is played and kept; `prepare()` warms the Taptic
/// Engine for the next one, and iOS lets it idle again after a few seconds, so nothing runs in
/// between. UIKit already stays silent with System Haptics off or without a Taptic Engine.
@MainActor
enum Haptics {
    enum Kind: String { case tap, select, success, warning, soft, rigid }

    private static var impacts: [UIImpactFeedbackGenerator.FeedbackStyle: UIImpactFeedbackGenerator] = [:]
    private static var selection: UISelectionFeedbackGenerator?
    private static var notification: UINotificationFeedbackGenerator?

    static func play(_ kind: Kind) {
        #if targetEnvironment(simulator)
        // The simulator has no Taptic Engine: say it in the log so a test can see the call land.
        TalkDiagnostics.log("haptic \(kind.rawValue)")
        #endif
        switch kind {
        case .tap: impact(.light)
        case .soft: impact(.soft)
        case .rigid: impact(.rigid)
        case .select:
            let generator = selection ?? UISelectionFeedbackGenerator()
            selection = generator
            generator.selectionChanged()
            generator.prepare()
        case .success, .warning:
            let generator = notification ?? UINotificationFeedbackGenerator()
            notification = generator
            generator.notificationOccurred(kind == .success ? .success : .warning)
            generator.prepare()
        }
    }

    private static func impact(_ style: UIImpactFeedbackGenerator.FeedbackStyle) {
        let generator = impacts[style] ?? UIImpactFeedbackGenerator(style: style)
        impacts[style] = generator
        generator.impactOccurred()
        generator.prepare()
    }
}
