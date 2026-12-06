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
    @ObservationIgnored private var waiting: [CheckedContinuation<CLLocation?, Never>] = []

    /// Made on first use, on the main thread: tests and screenshot renders never open it.
    private var locationManager: CLLocationManager {
        if let manager { return manager }
        let made = CLLocationManager()
        made.delegate = self
        made.desiredAccuracy = kCLLocationAccuracyKilometer
        manager = made
        return made
    }

    nonisolated static func currentAccess(_ manager: CLLocationManager) -> LocationAccess {
        guard CLLocationManager.locationServicesEnabled() else { return .servicesOff }
        switch manager.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse: return .allowed
        case .denied: return .denied
        case .restricted: return .restricted
        case .notDetermined: return .notAsked
        @unknown default: return .denied
        }
    }

    /// Read again when Weather's page shows and before each request (the manager is made then).
    func refreshAccess() {
        let now = Self.currentAccess(locationManager)
        if now != access { access = now }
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

    /// System Settings › Privacy & Security › Location Services, for a "no" given before.
    static let privacySettings = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices")

    // MARK: Requests from the hub

    /// Answers one request and posts the reply. Never throws: a failure is the reply.
    func handle(_ request: LocationRequest) async {
        refreshAccess()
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

    /// A recent fix if there is one, else one fresh request, waited on for up to 5 seconds (the
    /// hub waits 7).
    private func currentFix() async -> CLLocation? {
        if let last = locationManager.location,
           LocationReply.usable(age: -last.timestamp.timeIntervalSinceNow, accuracy: last.horizontalAccuracy) {
            return last
        }
        return await withCheckedContinuation { continuation in
            waiting.append(continuation)
            if waiting.count == 1 { locationManager.requestLocation() }
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(5))
                self?.finish(nil)
            }
        }
    }

    private func finish(_ location: CLLocation?) {
        let resumed = waiting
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
