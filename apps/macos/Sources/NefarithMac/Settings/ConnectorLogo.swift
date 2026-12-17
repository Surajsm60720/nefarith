import AppKit
import SwiftUI

/// A connector's icon wherever one is shown: the service's own logo on a neutral tile, a
/// Mac app's icon drawn bare like System Settings does, or the connector's symbol on its
/// category's colour for anything without one.
struct ConnectorLogo: View {
    let id: String
    var symbol: String = "puzzlepiece.extension.fill"
    var category: String = "other"
    var size: CGFloat = 28
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast

    init(connector: HubConnector, size: CGFloat = 28) {
        // A file's connector never borrows a service's logo by picking that service's id.
        self.init(id: connector.isFromFile ? "" : connector.id, symbol: connector.icon, category: connector.category, size: size)
    }

    init(id: String, symbol: String = "puzzlepiece.extension.fill", category: String = "other", size: CGFloat = 28) {
        self.id = id
        self.symbol = symbol
        self.category = category
        self.size = size
    }

    var body: some View {
        Group {
            switch Self.art(id) {
            case .appIcon(let bundleID):
                if let icon = ConnectorLogoImages.appIcon(bundleID) {
                    // App icons carry their own margin (the art fills about 80% of the canvas);
                    // overdraw so the visible squircle matches the tiles beside it.
                    Image(nsImage: icon)
                        .resizable()
                        .interpolation(.high)
                        .frame(width: size * 1.24, height: size * 1.24)
                        .frame(width: size, height: size)
                } else {
                    fallback
                }
            case .tile(let light, let dark, let inset):
                if let image = ConnectorLogoImages.file(scheme == .dark ? (dark ?? light) : light) {
                    neutralTile(image, inset: inset)
                } else {
                    fallback
                }
            case .fullBleed(let name):
                if let image = ConnectorLogoImages.file(name) {
                    Image(nsImage: image)
                        .resizable()
                        .interpolation(.high)
                        .frame(width: size, height: size)
                        .clipShape(shape)
                        .overlay { shape.strokeBorder(Color.primary.opacity(contrast == .increased ? 0.3 : 0.08), lineWidth: 0.5) }
                        .shadow(color: .black.opacity(0.16), radius: size * 0.04, y: size * 0.03)
                } else {
                    fallback
                }
            case nil:
                fallback
            }
        }
        .accessibilityHidden(true)
    }

    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
    }

    /// A service with no logo of its own: its symbol, monochrome, in a neutral round badge.
    private var fallback: some View {
        RowBadge(symbol: Self.symbol(symbol), size: size)
    }

    private func neutralTile(_ image: NSImage, inset: CGFloat) -> some View {
        let dark = scheme == .dark
        return Image(nsImage: image)
            .resizable()
            .interpolation(.high)
            .aspectRatio(contentMode: .fit)
            .padding(size * inset)
            .frame(width: size, height: size)
            .background { shape.fill(dark ? Color(white: 0.19) : .white) }
            .overlay {
                shape.strokeBorder(
                    dark ? Color.white.opacity(contrast == .increased ? 0.35 : 0.1) : Color.black.opacity(contrast == .increased ? 0.3 : 0.09),
                    lineWidth: 0.5)
            }
            .shadow(color: .black.opacity(dark ? 0.3 : 0.12), radius: size * 0.04, y: size * 0.03)
    }

    /// The hub's symbol when this Mac has it, else a plug.
    static func symbol(_ name: String) -> String {
        NSImage(systemSymbolName: name, accessibilityDescription: nil) == nil ? "puzzlepiece.extension.fill" : name
    }

    enum Art: Equatable {
        /// A bundled mark on a neutral tile, inset by a fraction of the tile; `dark` swaps in a
        /// variant drawn for dark tiles.
        case tile(light: String, dark: String?, inset: CGFloat)
        /// A bundled app-style icon that is its own tile.
        case fullBleed(String)
        /// A Mac app's icon, looked up by bundle id at run time.
        case appIcon(String)
    }

    /// What each connector is drawn with; nil for the symbol tile.
    static func art(_ id: String) -> Art? {
        switch id {
        case "anilist": .fullBleed("anilist.png")
        case "lifeos": .fullBleed("lifeos.png")
        case "myanimelist": .fullBleed("myanimelist.svg")
        case "github": .tile(light: "github.svg", dark: "github-dark.svg", inset: 0.2)
        case "prometheus": .tile(light: "prometheus.svg", dark: nil, inset: 0.16)
        case "grafana": .tile(light: "grafana.svg", dark: nil, inset: 0.17)
        case "gmail": .tile(light: "gmail.svg", dark: nil, inset: 0.15)
        case "googlecalendar", "google-calendar": .tile(light: "google-calendar.svg", dark: nil, inset: 0.15)
        case "uptimekuma": .tile(light: "uptimekuma.svg", dark: nil, inset: 0.12)
        case "applecalendar", "apple-calendar": .appIcon("com.apple.iCal")
        case "system": .appIcon("com.apple.ActivityMonitor")
        default: nil
        }
    }
}

/// The logo files and app icons, loaded once each and kept while the app runs (a few small images).
@MainActor
enum ConnectorLogoImages {
    private static var files: [String: NSImage] = [:]
    private static var icons: [String: NSImage] = [:]

    /// Where the bundled logos are: the app's Resources, or the package's Support folder when
    /// running from the source tree (`swift run`, `swift test`).
    nonisolated static let directory: URL? = {
        let fm = FileManager.default
        if let bundled = Bundle.main.resourceURL?.appendingPathComponent("ConnectorLogos"),
           fm.fileExists(atPath: bundled.path) {
            return bundled
        }
        // Debug builds only: a release build would carry this file's absolute path (the owner's home folder) in the binary.
        #if DEBUG
        let source = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // Settings
            .deletingLastPathComponent() // NefarithMac
            .deletingLastPathComponent() // Sources
            .deletingLastPathComponent() // apps/macos
            .appendingPathComponent("Support/ConnectorLogos")
        return fm.fileExists(atPath: source.path) ? source : nil
        #else
        return nil
        #endif
    }()

    static func file(_ name: String) -> NSImage? {
        if let image = files[name] { return image }
        guard let url = directory?.appendingPathComponent(name),
              let image = NSImage(contentsOf: url) else { return nil }
        files[name] = image
        return image
    }

    static func appIcon(_ bundleID: String) -> NSImage? {
        if let icon = icons[bundleID] { return icon }
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID) else { return nil }
        let icon = NSWorkspace.shared.icon(forFile: url.path)
        icons[bundleID] = icon
        return icon
    }
}
