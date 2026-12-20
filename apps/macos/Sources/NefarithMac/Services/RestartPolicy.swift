import Foundation

/// When to start a server again after it stopped on its own: soon at first, then less often, and not at
/// all once it has stopped `limit` times within `window` (a server that dies on every start would only
/// burn the Mac; the owner sees why and restarts it by hand). Restarts older than the window are
/// forgotten, so a server that ran fine for a while gets its full set again.
struct RestartPolicy: Equatable, Sendable {
    var delays: [TimeInterval] = [1, 3, 10, 30, 60]
    var window: TimeInterval = 600
    var limit = 5
    private(set) var recent: [Date] = []

    /// The wait before the next restart, or nil to give up. Counts the restart when it returns a wait.
    mutating func next(at now: Date) -> TimeInterval? {
        recent.removeAll { now.timeIntervalSince($0) >= window }
        guard recent.count < limit, !delays.isEmpty else { return nil }
        let delay = delays[min(recent.count, delays.count - 1)]
        recent.append(now)
        return delay
    }

    /// Restarts counted in the window, for what the owner sees ("try 2 of 5").
    var attempts: Int { recent.count }

    /// A start the owner asked for (Restart, a relaunch) begins a fresh count.
    mutating func reset() { recent.removeAll() }
}

/// A server that stopped on its own and is being started again, for Settings to say so.
struct RestartNote: Equatable, Sendable {
    /// Which try this is, of `limit`.
    var attempt: Int
    var limit: Int
    /// How it ended: "exit 1", "signal 9", or "stopped answering".
    var why: String
    var at: Date

    /// What Settings says while it starts again (how it ended stays in its log).
    var line: String { "It stopped unexpectedly. Starting it again (\(attempt) of \(limit))." }
}
