import Foundation

/// Debug builds only: `NEF_RENDER_SANDBOX=1` keeps a process that draws Settings for screenshots
/// (the SettingsShots test) away from the owner's things. The Keychain answers as if empty and
/// writes nothing, and the hub and voice server addresses point at a closed port, so nothing it
/// draws reads a key or reaches the running hub. Always off in a release build.
enum RenderSandbox {
    nonisolated static var isOn: Bool {
        #if DEBUG
        ProcessInfo.processInfo.environment["NEF_RENDER_SANDBOX"] == "1"
        #else
        false
        #endif
    }

    /// The address to use for a local service: a closed port while the sandbox is on.
    nonisolated static func local(_ address: String) -> URL {
        URL(string: isOn ? "http://127.0.0.1:9" : address)!
    }
}
