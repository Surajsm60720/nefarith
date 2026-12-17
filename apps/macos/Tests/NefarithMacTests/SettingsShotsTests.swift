import AppKit
import Foundation
import SwiftUI
import Testing
@testable import NefarithMac

/// Screenshots of every Settings pane, light and dark, at the default, the smallest and a
/// full-screen size, drawn by this process in windows nobody sees. Off unless asked for:
///
///     NEF_RENDER_SANDBOX=1 NEF_SETTINGS_SHOTS=/abs/dir swift test --filter SettingsShots
///
/// `NEF_RENDER_SANDBOX` keeps it off the Keychain and away from the running hub (RenderSandbox);
/// connectors come from a stand-in hub, and preferences from their own throwaway domain.
@Suite(.serialized) @MainActor struct SettingsShots {
    nonisolated static let folder = ProcessInfo.processInfo.environment["NEF_SETTINGS_SHOTS"]
    nonisolated static let sizes: [(name: String, size: NSSize)] = [
        ("default", NSSize(width: 1060, height: 720)),
        ("min", NSSize(width: 700, height: 460)),
        ("large", NSSize(width: 1680, height: 1010)),
    ]

    @Test(.enabled(if: folder != nil && RenderSandbox.isOn, "Set NEF_SETTINGS_SHOTS and NEF_RENDER_SANDBOX=1"))
    func everyPane() async throws {
        let folder = URL(fileURLWithPath: try #require(Self.folder))
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)

        let suite = "nefarith.settings-shots"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        defer { defaults.removePersistentDomain(forName: suite) }

        let hub = FakeConnectorHub(try Self.connectors())
        let model = AppModel(
            prefs: Preferences(defaults: defaults),
            connectors: ConnectorsModel(hub: hub, store: FakeTokenStore(), configs: FakeConfigStore()))
        let actions = AppDelegate()
        let nav = SettingsNavigation()

        var pages: [(String, () -> Void)] = SettingsSection.allCases.map { section in
            (section.rawValue, { nav.show(section) })
        }
        pages.append(("connectors-list", {
            nav.show(.connectors)
            nav.history.push(.list)
        }))
        pages.append(("connector-github", {
            nav.show(.connectors)
            nav.history.push(.list)
            nav.history.push(.connector("github"))
        }))

        // `NEF_SETTINGS_SHOTS_ONLY=general,voice` draws just those pages, at the default size.
        if let only = ProcessInfo.processInfo.environment["NEF_SETTINGS_SHOTS_ONLY"] {
            let names = Set(only.split(separator: ",").map(String.init))
            pages = pages.filter { names.contains($0.0) }
        }
        let quick = ProcessInfo.processInfo.environment["NEF_SETTINGS_SHOTS_ONLY"] != nil
        for (scheme, appearance) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] {
            for (sizeName, size) in Self.sizes where !quick || sizeName == "default" {
                let window = Self.window(size: size, appearance: appearance, root: SettingsView(actions: actions)
                    .environment(model)
                    .environment(nav))
                for (name, show) in pages {
                    show()
                    await Self.settle(1.2)
                    try Self.save(window, to: folder.appending(path: "\(name)-\(scheme)-\(sizeName).png"))
                }
                window.close()
            }
            // The sidebar on its own: in the split view it sits in system glass, which an
            // offscreen capture can't draw.
            nav.show(.appearance)
            let sidebar = Self.window(size: NSSize(width: 240, height: 520), appearance: appearance, root: VStack(spacing: 12) {
                SidebarBrand()
                SettingsSidebar()
            }
            .padding(.top, 16)
            .background { NightBackdrop(companion: .nef) }
            .environment(model)
            .environment(nav))
            await Self.settle(1.2)
            try Self.save(sidebar, to: folder.appending(path: "sidebar-\(scheme).png"))
            sidebar.close()
        }
    }

    /// A Settings window like `AppDelegate.showSettings` makes, kept out of sight.
    private static func window(size: NSSize, appearance: NSAppearance.Name, root: some View) -> NSWindow {
        let controller = NSHostingController(rootView: root)
        let window = NSWindow(contentViewController: controller)
        window.styleMask = [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
        window.toolbarStyle = .unified
        window.title = "Settings"
        window.appearance = NSAppearance(named: appearance)
        window.isReleasedWhenClosed = false
        window.ignoresMouseEvents = true
        window.setContentSize(size)
        window.orderFront(nil)
        window.setFrameOrigin(NSPoint(x: -20_000, y: -20_000))
        return window
    }

    /// Lets SwiftUI lay out, run its tasks (connectors load from the stand-in hub) and finish
    /// its transitions: the main actor is free while this waits.
    private static func settle(_ seconds: TimeInterval) async {
        try? await Task.sleep(for: .seconds(seconds))
    }

    private static func save(_ window: NSWindow, to url: URL) throws {
        let view = try #require(window.contentView?.superview ?? window.contentView)
        let rep = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: rep)
        try #require(rep.representation(using: .png, properties: [:])).write(to: url)
    }

    /// A believable set: built-ins, logos, an account, an MCP server, one held change.
    private static func connectors() throws -> ConnectorList {
        let json = """
        {"master":{"enabled":true,"source":"setting"},"connectors":[
         {"id":"files","name":"Files","blurb":"Reads the folders you pick.","enabled":false,"status":"off","statusText":"Off.","secrets":[],"category":"system","icon":"folder.fill"},
         {"id":"system","name":"System Analyzer","blurb":"How hard your Mac is working.","enabled":true,"status":"ready","statusText":"On.","secrets":[],"category":"system","icon":"waveform.path.ecg"},
         {"id":"anilist","name":"AniList","blurb":"Your anime and manga lists.","enabled":false,"status":"off","statusText":"Off.","secrets":[],"category":"media"},
         {"id":"myanimelist","name":"MyAnimeList","blurb":"Your anime list.","enabled":false,"status":"off","statusText":"Off.","secrets":[],"category":"media"},
         {"id":"github","name":"GitHub","blurb":"Issues, pull requests and notifications.","enabled":true,"status":"ready","statusText":"On.","secrets":[],"category":"coding",
          "actions":[{"id":"issues","tier":"read","description":"Finds issues and pull requests."},{"id":"notifications","tier":"read","description":"Reads your notifications."},{"id":"comment","tier":"write","description":"Comments on an issue."}],
          "held":{"at":"2026-12-17T09:00:00Z","device":"d1","deviceName":"iPhone 16 Pro","allowChanges":true}},
         {"id":"grafana","name":"Grafana","blurb":"Dashboards and alerts.","enabled":true,"status":"ready","statusText":"On.","secrets":[],"category":"homelab"},
         {"id":"prometheus","name":"Prometheus","blurb":"Metrics from your servers.","enabled":false,"status":"off","statusText":"Off.","secrets":[],"category":"homelab"},
         {"id":"weather","name":"Weather","blurb":"The forecast where you are.","enabled":true,"status":"ready","statusText":"On.","secrets":[],"category":"day","icon":"cloud.sun.fill"}
        ]}
        """
        return try JSONDecoder().decode(ConnectorList.self, from: Data(json.utf8))
    }
}
