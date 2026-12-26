import Foundation

/// Tells the hub that this Mac is about to sleep, or is awake (`POST /api/mac/notifications/power`). While the
/// Mac is up the hub keeps an "it stopped answering" message waiting at ntfy for the owner's iPhone; before a
/// sleep or a quit it has to be taken back, or it would be delivered (apps/hub/notify/homelab-mac.ts).
enum HubPower {
    enum State: String, Sendable { case sleeping, awake }

    nonisolated static func request(_ state: State, timeout: TimeInterval) -> URLRequest {
        var request = URLRequest.hub("api/mac/notifications/power", timeout: timeout, method: "POST")
        request.json(["state": state.rawValue])
        return request
    }

    /// Says "sleeping" and waits for the hub's answer, `limit` seconds at most: macOS holds the sleep (up to
    /// 30 s) until the observer of `willSleepNotification` returns, so the hub has taken the message back by then.
    /// The answer comes on URLSession's own queue, so waiting on the main thread can't hold it up.
    @discardableResult
    nonisolated static func sayAsleep(within limit: TimeInterval, session: URLSession = .shared) -> Bool {
        send(request(.sleeping, timeout: limit), within: limit, session: session)
    }

    nonisolated static func send(_ request: URLRequest, within limit: TimeInterval, session: URLSession) -> Bool {
        let done = DispatchSemaphore(value: 0)
        let took = Answer()
        let task = session.dataTask(with: request) { _, response, _ in
            took.ok = (response as? HTTPURLResponse)?.statusCode == 200
            done.signal()
        }
        task.resume()
        // Too slow: the request isn't cancelled, so the hub may still take the message back in time.
        guard done.wait(timeout: .now() + limit) == .success else { return false }
        return took.ok
    }

    /// Says "awake", a few times if the hub is slow to answer after a sleep. It hears it again each time
    /// the event stream connects, so giving up here is fine.
    nonisolated static func sayAwake() async {
        for wait in [0, 2, 5, 15] {
            try? await Task.sleep(for: .seconds(wait))
            if Task.isCancelled { return }
            if let (_, response) = try? await URLSession.shared.data(for: request(.awake, timeout: 5)),
               (response as? HTTPURLResponse)?.statusCode == 200 { return }
        }
    }

    /// Whether the owner could hear this Mac (screen on and unlocked): if not, a reminder also goes to the iPhone.
    nonisolated static func presenceRequest(away: Bool) -> URLRequest {
        var request = URLRequest.hub("api/mac/notifications/presence", timeout: 5, method: "POST")
        request.json(["away": away])
        return request
    }

    /// Written before the semaphore is signalled and read after it, never at once.
    private final class Answer: @unchecked Sendable { var ok = false }
}
