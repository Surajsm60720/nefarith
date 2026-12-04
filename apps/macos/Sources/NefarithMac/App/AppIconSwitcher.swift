import AppKit

/// The Dock icon follows the appearance: the night tile when dark (the bundle's own icon), the
/// moonlight tile when light. `NSApp.effectiveAppearance` already reflects the app's own Appearance
/// setting (AppDelegate sets `NSApp.appearance`), so one observer covers both.
@MainActor
final class AppIconSwitcher {
    private var observation: NSKeyValueObservation?
    private lazy var lightIcon: NSImage? = Bundle.main.url(forResource: "AppIcon-Light", withExtension: "png")
        .flatMap(NSImage.init(contentsOf:))
    private var showingLight: Bool?

    func start() {
        apply()
        observation = NSApp.observe(\.effectiveAppearance, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in self?.apply() }
        }
    }

    private func apply() {
        let dark = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        let wantLight = !dark && lightIcon != nil
        guard showingLight != wantLight else { return }
        showingLight = wantLight
        // nil puts back the bundle icon (the dark tile).
        NSApp.applicationIconImage = wantLight ? lightIcon : nil
    }
}
