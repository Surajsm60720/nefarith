import Foundation

/// "Sound, screen and music" (Settings › Permissions): the volume, the screen's brightness, the
/// keyboard light, Music and Spotify, Do Not Disturb, and what's playing. On by default. The hub keeps
/// the shared value (`systemControls` in apps/hub/settings.ts); with it off she has no tool for any of
/// it, nothing is read as a command, and this Mac refuses such an action itself. Only this app can turn
/// it on (the hub refuses an "on" from a page or a phone); anyone can turn it off. A hub started with
/// NEF_SYSTEM_CONTROLS=0 keeps it off. The same reconcile rules as "Let her control apps and windows".
extension SharedSettings {
    private struct SystemControlsValue: Decodable {
        struct Value: Decodable { let value: String; let source: String }
        let systemControls: Value?
    }

    @MainActor
    static func setSystemControls(_ on: Bool, model: AppModel) {
        model.prefs.systemControls = on
        queue("systemControls", on ? "on" : "off", model: model)
    }

    @MainActor
    static func reconcileSystemControls(_ model: AppModel) async {
        let request = URLRequest(url: Services.hubURL.appending(path: "api/settings"), timeoutInterval: 4)
        guard let (data, _) = try? await URLSession.shared.data(for: request),
              let shared = (try? JSONDecoder().decode(SystemControlsValue.self, from: data))?.systemControls else { return }
        let prefs = model.prefs
        let plan = controlAppsPlan(
            hubValue: shared.value, source: shared.source,
            local: prefs.systemControls, unsent: prefs.unsentSettings.contains("systemControls")
        )
        prefs.systemControlsHubOff = plan.hubOff
        if let adopt = plan.adopt, adopt != prefs.systemControls { prefs.systemControls = adopt }
        if let push = plan.push {
            guard (try? await update(["systemControls": push])) != nil else { return }
            prefs.unsentSettings.subtract(sentAndCurrent(["systemControls": push], prefs))
        } else if !plan.hubOff {
            prefs.unsentSettings.remove("systemControls")
        }
    }
}
