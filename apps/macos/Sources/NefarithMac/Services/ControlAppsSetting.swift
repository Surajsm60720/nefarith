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

    /// What a reconcile does with the switch.
    struct ControlAppsPlan: Equatable {
        /// The hub's value to take on here, if any.
        var adopt: Bool?
        /// This Mac's value to send, if any.
        var push: String?
        /// The hub's environment holds it off (NEF_BRIDGES=0).
        var hubOff: Bool
    }

    /// A choice made here and not yet sent goes first; then a value set on any surface is taken;
    /// otherwise this Mac's "off" is sent (the hub's default is on). The environment beats them all.
    nonisolated static func controlAppsPlan(hubValue: String, source: String, local: Bool, unsent: Bool) -> ControlAppsPlan {
        if source == "env" { return ControlAppsPlan(adopt: nil, push: nil, hubOff: hubValue != "on") }
        let mine = local ? "on" : "off"
        if unsent { return ControlAppsPlan(adopt: nil, push: mine == hubValue && source == "owner" ? nil : mine, hubOff: false) }
        if source == "owner" { return ControlAppsPlan(adopt: hubValue == "on", push: nil, hubOff: false) }
        return ControlAppsPlan(adopt: nil, push: local ? nil : "off", hubOff: false)
    }

    /// Chosen on this Mac: kept, then sent; if the hub doesn't take it, the next reconcile sends it again.
    @MainActor
    static func setControlApps(_ on: Bool, model: AppModel) {
        model.prefs.controlApps = on
        queue("bridges", on ? "on" : "off", model: model)
    }

    @MainActor
    static func reconcileControlApps(_ model: AppModel) async {
        let request = URLRequest(url: Services.hubURL.appending(path: "api/settings"), timeoutInterval: 4)
        guard let (data, _) = try? await URLSession.shared.data(for: request),
              let shared = (try? JSONDecoder().decode(Bridges.self, from: data))?.bridges else { return }
        let prefs = model.prefs
        let plan = controlAppsPlan(
            hubValue: shared.value, source: shared.source,
            local: prefs.controlApps, unsent: prefs.unsentSettings.contains("bridges")
        )
        prefs.controlAppsHubOff = plan.hubOff
        if let adopt = plan.adopt, adopt != prefs.controlApps { prefs.controlApps = adopt }
        if let push = plan.push {
            guard (try? await update(["bridges": push])) != nil else { return }
            prefs.unsentSettings.subtract(sentAndCurrent(["bridges": push], prefs))
        } else if !plan.hubOff {
            prefs.unsentSettings.remove("bridges")
        }
    }
}
