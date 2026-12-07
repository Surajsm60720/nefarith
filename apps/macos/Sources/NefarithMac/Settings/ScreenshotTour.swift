#if DEBUG
import AppKit
import SwiftUI

/// Debug builds only: `Nefarith --ui-shots` walks the setup tour and Settings in light and
/// dark, printing `SHOT <name> <windowNumber>` when each screen is ready, so a script can
/// capture the window with `screencapture -l`. Nothing saved is changed: the setup step it
/// borrows is put back, and the setup windows are its own.
@MainActor
enum ScreenshotTour {
    static func start(_ delegate: AppDelegate) {
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(5))
            if let i = CommandLine.arguments.firstIndex(of: "--ui-idle") {
                // Opens one Settings pane and leaves it idle, for a CPU check.
                let name = CommandLine.arguments.indices.contains(i + 1) ? CommandLine.arguments[i + 1] : "general"
                delegate.showSettings(SettingsSection(rawValue: name) ?? .general)
                // `--ui-snap <path>`: also save the window, light then dark, as <path>-light.png and
                // <path>-dark.png, drawn by the app itself (no Screen Recording permission needed).
                if let j = CommandLine.arguments.firstIndex(of: "--ui-snap"), CommandLine.arguments.indices.contains(j + 1) {
                    let path = CommandLine.arguments[j + 1]
                    for (mode, appearance) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] {
                        NSApp.appearance = NSAppearance(named: appearance)
                        try? await Task.sleep(for: .seconds(2.5))
                        guard let view = NSApp.windows.first(where: { $0.frameAutosaveName == "NefarithSettings" })?.contentView?.superview,
                              let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { continue }
                        view.cacheDisplay(in: view.bounds, to: rep)
                        try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: "\(path)-\(mode).png"))
                        print("SNAP \(path)-\(mode).png")
                        fflush(stdout)
                    }
                    NSApp.appearance = nil
                }
                return
            }
            let savedStep = delegate.model.prefs.setupStep
            for (mode, appearance) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] {
                NSApp.appearance = NSAppearance(named: appearance)
                for (name, section) in [("settings-general", SettingsSection.general), ("settings-chat", .chat), ("extra-settings-appearance", .appearance), ("extra-settings-iphone", .phones)] {
                    delegate.showSettings(section)
                    NSApp.activate(ignoringOtherApps: true)
                    try? await Task.sleep(for: .seconds(2.5))
                    if let window = NSApp.windows.first(where: { $0.frameAutosaveName == "NefarithSettings" }) {
                        shot("\(name)-\(mode)", window)
                        try? await Task.sleep(for: .seconds(1.5))
                    }
                }
                NSApp.windows.first(where: { $0.frameAutosaveName == "NefarithSettings" })?.orderOut(nil)
                for (name, step) in [("setup-welcome", SetupStep.welcome), ("setup-chat", .brain), ("setup-finish", .ready), ("extra-setup-voices", .voices), ("extra-setup-about", .aboutYou), ("extra-setup-speech", .speech), ("extra-setup-language", .language), ("extra-setup-connectors", .connectors)] {
                    delegate.model.prefs.setupStep = step.rawValue
                    let window = setupWindow(delegate)
                    try? await Task.sleep(for: .seconds(step == .ready ? 4 : 2.5))
                    shot("\(name)-\(mode)", window)
                    try? await Task.sleep(for: .seconds(1.5))
                    window.close()
                }
            }
            delegate.model.prefs.setupStep = savedStep
            print("SHOT done 0")
            fflush(stdout)
            NSApp.terminate(nil)
        }
    }

    private static func shot(_ name: String, _ window: NSWindow) {
        print("SHOT \(name) \(window.windowNumber)")
        fflush(stdout)
    }

    /// The same window `AppDelegate.showSetup` makes, opened on the borrowed step.
    private static func setupWindow(_ delegate: AppDelegate) -> NSWindow {
        let view = SetupFlow(onFinish: {}).environment(delegate.model)
        let host = NSHostingController(rootView: view)
        host.safeAreaRegions = []
        let window = NSWindow(contentViewController: host)
        window.styleMask = [.titled, .closable, .miniaturizable, .fullSizeContentView]
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.title = "Set Up Nefarith (screenshot)"
        window.setContentSize(NSSize(width: 760, height: 620))
        window.center()
        window.isReleasedWhenClosed = false
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        return window
    }
}
#endif
