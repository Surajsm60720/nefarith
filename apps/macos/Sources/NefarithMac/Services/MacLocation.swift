import CoreLocation
import Foundation
import Observation

/// Where this Mac is, through CoreLocation, for Weather. Answers the hub's `location` requests
/// (LocationBridge rules) and asks for permission only when the owner presses "Use My Location"
/// on Weather's page (Info.plist has `NSLocationUsageDescription` and
/// `NSLocationWhenInUseUsageDescription`). A request from the hub never shows the prompt: until
/// the owner allows it, the reply is `needs_access` and the hub uses the first saved place. No
/// IP lookup or other outside service: only CoreLocation, and the hub gets the fix rounded to
/// two decimals.
@MainActor
@Observable
final class MacLocation: NSObject, CLLocationManagerDelegate {
    private(set) var access: LocationAccess = .notAsked
    private(set) var asking = false
    @ObservationIgnored private var manager: CLLocationManager?
    /// Each request waiting for a fix, with its own timer: one running out ends only itself.
    @ObservationIgnored private var waiting: [UUID: CheckedContinuation<CLLocation?, Never>] = [:]
    /// False until access has been read once, so the first read at launch isn't a change.
    @ObservationIgnored private var accessRead = false
    /// Called when access changes after the first read (the owner answered the prompt, or changed
    /// it in System Settings): ConnectorsModel runs Weather's Check, which asks the hub to look
    /// again rather than keep a remembered failure.
    @ObservationIgnored var onAccessChange: (@MainActor () -> Void)?

    /// Made on first use, on the main thread: tests and screenshot renders never open it.
    private var locationManager: CLLocationManager {
        if let manager { return manager }
        let made = CLLocationManager()
        made.delegate = self
        made.desiredAccuracy = kCLLocationAccuracyKilometer
        manager = made
        return made
    }

    nonisolated static func access(servicesOn: Bool, status: CLAuthorizationStatus) -> LocationAccess {
        guard servicesOn else { return .servicesOff }
        switch status {
        case .authorizedAlways, .authorizedWhenInUse: return .allowed
        case .denied: return .denied
        case .restricted: return .restricted
        case .notDetermined: return .notAsked
        @unknown default: return .denied
        }
    }

    /// Read again when Weather's page shows and when macOS says it changed.
    func refreshAccess() {
        Task { await readAccess() }
    }

    /// Reads access now. `locationServicesEnabled()` can block, so it runs off the main thread.
    @discardableResult
    func readAccess() async -> LocationAccess {
        let servicesOn = await Task.detached { CLLocationManager.locationServicesEnabled() }.value
        let now = Self.access(servicesOn: servicesOn, status: locationManager.authorizationStatus)
        let changed = accessRead && now != access
        accessRead = true
        if now != access { access = now }
        if changed { onAccessChange?() }
        return now
    }

    /// Shows macOS's own prompt (the owner answers it). Once answered, macOS doesn't ask again:
    /// a "no" is changed in System Settings › Privacy & Security › Location Services.
    func requestAccess() {
        guard !asking, access == .notAsked else { return }
        asking = true
        locationManager.requestWhenInUseAuthorization()
        // The answer comes to locationManagerDidChangeAuthorization; stop waiting after a minute.
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(60))
            self?.asking = false
        }
    }

    /// What happens with the position, said the same way as Info.plist's location strings.
    static let whatHappens = "A rough position, about a kilometre, is used to fetch the forecast from Open-Meteo. Your companion says \"where you are\" or your nearest saved place, and that name reaches the chat model; the position doesn't."

    /// System Settings › Privacy & Security › Location Services, for a "no" given before.
    static let privacySettings = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices")

    // MARK: Requests from the hub

    /// Answers one request and posts the reply. Never throws: a failure is the reply.
    func handle(_ request: LocationRequest) async {
        let access = await readAccess()
        let reply: [String: Any]
        if !access.granted {
            reply = LocationReply.needsAccess(request.id, access)
        } else if let fix = await currentFix() {
            reply = LocationReply.fix(request.id, latitude: fix.coordinate.latitude, longitude: fix.coordinate.longitude, accuracy: fix.horizontalAccuracy, age: -fix.timestamp.timeIntervalSinceNow)
        } else {
            reply = LocationReply.failed(request.id, "The Mac couldn't find where it is just now.")
        }
        guard let body = try? JSONSerialization.data(withJSONObject: reply) else { return }
        await MacReplies.post(body)
    }

    /// A recent fix if there is one, else one fresh request waited on for up to 2 seconds, then
    /// the last fix macOS has, however old (the hub waits about 2.8 seconds; the reply says the
    /// fix's age).
    private func currentFix() async -> CLLocation? {
        let last = locationManager.location
        if let last, LocationReply.usable(age: -last.timestamp.timeIntervalSinceNow, accuracy: last.horizontalAccuracy) {
            return last
        }
        let id = UUID()
        let fresh = await withCheckedContinuation { continuation in
            let first = waiting.isEmpty
            waiting[id] = continuation
            if first { locationManager.requestLocation() }
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(2))
                self?.timeOut(id)
            }
        }
        return fresh ?? locationManager.location ?? last
    }

    private func timeOut(_ id: UUID) {
        waiting.removeValue(forKey: id)?.resume(returning: nil)
    }

    private func finish(_ location: CLLocation?) {
        let resumed = waiting.values
        waiting.removeAll()
        for continuation in resumed { continuation.resume(returning: location) }
    }

    // MARK: CLLocationManagerDelegate

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        let last = locations.last
        MainActor.assumeIsolated { self.finish(last) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: any Error) {
        MainActor.assumeIsolated {
            NativeTalk.log("location: \((error as NSError).code)")
            self.finish(nil)
        }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        MainActor.assumeIsolated {
            self.asking = false
            self.refreshAccess()
        }
    }
}

/// Replies to the hub's requests: `POST /api/mac/replies` as the Mac app (no Origin). The hub
/// drops late replies.
enum MacReplies {
    nonisolated static func post(_ body: Data) async {
        var request = URLRequest(url: Services.hubURL.appending(path: "api/mac/replies"), timeoutInterval: 4)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("macos", forHTTPHeaderField: "x-nef-client")
        request.httpBody = body
        _ = try? await URLSession.shared.data(for: request)
    }
}
