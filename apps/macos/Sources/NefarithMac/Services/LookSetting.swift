import Foundation

/// Where a screen or camera picture goes with the chat backend set now (apps/hub/capture.ts `lookDestination`).
struct LookDestination: Decodable, Sendable, Equatable {
    /// The host the hub sends it to ("api.anthropic.com", "127.0.0.1:11434", a gateway's name).
    let host: String
    /// Claude calls go through a gateway in front of Anthropic (NEF_ANTHROPIC_BASE_URL).
    let viaGateway: Bool

    /// "api.openai.com", or "your gateway at gw.example:8080, which passes it on to Anthropic and may
    /// keep it in its cache for up to an hour" (the gateway adds cache markers to Claude calls).
    var phrase: String { viaGateway ? "your gateway at \(host), which passes it on to Anthropic and may keep it in its cache for up to an hour" : host }
}

/// "Look at your screen when you ask" and "Look at you through the camera when you ask" (Settings ›
/// Permissions). Off by default. The hub keeps the shared value (`lookScreen`, `lookCamera` in
/// apps/hub/settings.ts) and takes "on" only from this app (`x-nef-client: macos`, no Origin, on this
/// Mac); any page or phone may turn one off. This Mac keeps its own copy too, and refuses a picture
/// unless both say on (`MacCapture`), so a hub that somehow thinks it's on still gets nothing.
extension SharedSettings {
    private struct Looks: Decodable {
        struct Value: Decodable { let value: String }
        let lookScreen: Value?
        let lookCamera: Value?
        let lookTo: LookDestination?
    }

    /// Chosen here. Turning on waits for the hub to take it; if it doesn't, the switch goes back
    /// off and the reason comes back.
    @MainActor
    static func setLook(_ kind: CaptureKind, _ on: Bool, model: AppModel) async -> String? {
        let prefs = model.prefs
        if kind == .screen { prefs.lookScreen = on } else { prefs.lookCamera = on }
        do {
            try await sendAsMac([lookKey(kind): on ? "on" : "off"])
            return nil
        } catch {
            // Off is off on this Mac whatever the hub said; on needs the hub too.
            guard on else { return nil }
            if kind == .screen { prefs.lookScreen = false } else { prefs.lookCamera = false }
            return (error as? HubClient.Failure)?.message ?? "The hub isn't running, so this couldn't be turned on."
        }
    }

    /// Once the hub is up, and when Permissions opens: both switches end the same on both sides,
    /// and any difference ends off (`lookPlan`). Returns where a picture would go now (the hub's
    /// `lookTo`), for the Permissions footer.
    @MainActor @discardableResult
    static func reconcileLooks(_ model: AppModel) async -> LookDestination? {
        let request = URLRequest(url: Services.hubURL.appending(path: "api/settings"), timeoutInterval: 4)
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let shared = try? JSONDecoder().decode(Looks.self, from: data) else { return nil }
        let prefs = model.prefs
        let screen = lookPlan(hubValue: shared.lookScreen?.value, local: prefs.lookScreen)
        let camera = lookPlan(hubValue: shared.lookCamera?.value, local: prefs.lookCamera)
        if prefs.lookScreen != screen.local { prefs.lookScreen = screen.local }
        if prefs.lookCamera != camera.local { prefs.lookCamera = camera.local }
        var push: [String: String] = [:]
        if let value = screen.push { push[lookKey(.screen)] = value }
        if let value = camera.push { push[lookKey(.camera)] = value }
        if !push.isEmpty { try? await sendAsMac(push) }
        return shared.lookTo
    }

    /// PATCH /api/settings as the Mac app: the hub takes "on" for these only this way.
    private static func sendAsMac(_ patch: [String: String]) async throws {
        var request = URLRequest(url: Services.hubURL.appending(path: "api/settings"), timeoutInterval: 4)
        request.httpMethod = "PATCH"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("macos", forHTTPHeaderField: "x-nef-client")
        request.httpBody = try JSONSerialization.data(withJSONObject: patch)
        let (_, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else { throw HubClient.Failure(message: "The hub didn't take that setting (\(status)).") }
    }
}
