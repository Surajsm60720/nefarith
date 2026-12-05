import Foundation

/// "Let her control apps and windows" (Settings › Permissions): opening apps, changing and arranging
/// windows on this Mac. On by default. The hub keeps the shared value (`bridges` in apps/hub/settings.ts),
/// and with it off she isn't offered those tools at all; this Mac also refuses any such action itself.
/// A hub started with NEF_BRIDGES=0 keeps it off whatever is chosen here.
extension SharedSettings {
    private struct Bridges: Decodable {
        struct Value: Decodable { let value: String; let source: String }
        let bridges: Value?
    }

    /// Chosen on this Mac: kept, then sent to the hub.
    @MainActor
    static func setControlApps(_ on: Bool, model: AppModel) {
        model.prefs.controlApps = on
        Task { try? await update(["bridges": on ? "on" : "off"]) }
    }

    /// The hub's value wins when someone set it (or its environment did); otherwise this Mac's choice is sent.
    @MainActor
    static func reconcileControlApps(_ model: AppModel) async {
        let request = URLRequest(url: Services.hubURL.appending(path: "api/settings"), timeoutInterval: 4)
        guard let (data, _) = try? await URLSession.shared.data(for: request),
              let shared = (try? JSONDecoder().decode(Bridges.self, from: data))?.bridges else { return }
        if shared.source == "owner" || shared.source == "env" {
            model.prefs.controlApps = shared.value == "on"
        } else if !model.prefs.controlApps {
            try? await update(["bridges": "off"])
        }
    }
}
