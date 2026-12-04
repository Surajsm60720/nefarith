import AppKit

@main
enum NefarithApp {
    @MainActor
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        #if DEBUG
        if CommandLine.arguments.contains("--ui-shots") || CommandLine.arguments.contains("--ui-idle") { ScreenshotTour.start(delegate) }
        #endif
        withExtendedLifetime(delegate) { app.run() }
    }
}
