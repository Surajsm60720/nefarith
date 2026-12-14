import Foundation

/// Fetches a reply's clips in order, one ahead. The hub renders a reply's clips one after another
/// whether or not anyone asks (apps/hub/live-speech.ts), and `GET /api/speech/:id/:n` waits until
/// clip n exists. So the request for clip n+1 can go out as soon as clip n starts arriving: when
/// n's audio ends, n+1's response is already open and its first bytes are waiting, instead of a
/// fresh request (and, after an idle minute, an address probe) starting only then.
///
/// Used by the iPhone's Talk engine and the Mac's native talk. One per reply, used from one task.
public struct ClipPrefetch<Clip: Sendable> {
    public typealias Fetch = @Sendable (Int) async -> Clip?

    private let fetch: Fetch
    private let discard: @Sendable (Clip) -> Void
    private var ahead: (index: Int, task: Task<Clip?, Never>)?
    /// Off: every clip is fetched when it's needed (for comparing, `-NefNoPrefetch YES`).
    public let enabled: Bool

    /// `fetch` gets one clip's response (nil when it couldn't be reached). `discard` releases a
    /// prefetched response nobody took (cancels its download).
    public init(enabled: Bool = true, fetch: @escaping Fetch, discard: @escaping @Sendable (Clip) -> Void = { _ in }) {
        self.enabled = enabled
        self.fetch = fetch
        self.discard = discard
    }

    /// Clip `index`: the response already on its way if it was prefetched, else fetched now.
    public mutating func take(_ index: Int) async -> Clip? {
        if let ahead, ahead.index == index {
            self.ahead = nil
            return await ahead.task.value
        }
        cancel()
        return await fetch(index)
    }

    /// Start fetching `index` now. Call once the clip before it has started arriving.
    public mutating func prefetch(_ index: Int) {
        guard enabled, ahead?.index != index else { return }
        cancel()
        let fetch = self.fetch
        ahead = (index, Task { await fetch(index) })
    }

    /// The reply was stopped or ended: drop what was fetched ahead.
    public mutating func cancel() {
        guard let ahead else { return }
        self.ahead = nil
        ahead.task.cancel()
        let discard = self.discard
        Task { if let clip = await ahead.task.value { discard(clip) } }
    }

    /// The clip fetched ahead, if any (for tests).
    public var aheadIndex: Int? { ahead?.index }

    /// The fetch already under way for `index`, taken; nil when it wasn't fetched ahead (anything
    /// else fetched ahead is dropped). For `take(_:every:giveUp:)` (ReplyEnd.swift).
    mutating func aheadTask(for index: Int) -> Task<Clip?, Never>? {
        if let ahead, ahead.index == index {
            self.ahead = nil
            return ahead.task
        }
        cancel()
        return nil
    }

    var fetcher: Fetch { fetch }
    var discarder: @Sendable (Clip) -> Void { discard }
}

/// Underruns while a reply plays: each time the next audio arrived after the last had finished.
/// Pure, so both apps count gaps the same way.
public struct PlaybackGaps: Sendable, Equatable {
    public private(set) var count = 0
    public private(set) var totalMs = 0
    public private(set) var maxMs = 0
    /// Audio scheduled so far, in ms.
    public private(set) var audioMs = 0
    /// When the audio scheduled so far ends (media clock, seconds); 0 before any.
    public private(set) var endsAt: Double = 0
    /// The gap the last `schedule` call made (0 when it was queued in time).
    public private(set) var lastGapMs = 0
    /// Shorter waits aren't heard as a gap (scheduling jitter).
    public static let thresholdMs = 15

    public init() {}

    /// Schedules `seconds` of audio arriving at `now`, starting no sooner than `lead` from now.
    /// Returns when it starts sounding.
    public mutating func schedule(seconds: Double, now: Double, lead: Double = 0.02) -> Double {
        let start = max(now + lead, endsAt)
        lastGapMs = 0
        if endsAt > 0 {
            let gap = Int(((now + lead) - endsAt) * 1000)
            if gap >= Self.thresholdMs {
                lastGapMs = gap
                count += 1
                totalMs += gap
                maxMs = max(maxMs, gap)
            }
        }
        endsAt = start + seconds
        audioMs += Int(seconds * 1000)
        return start
    }

    /// The player was stopped: what comes next starts afresh, not counted as a gap.
    public mutating func reset() {
        endsAt = 0
    }
}

/// What the reply player does when her voice renders slower than it plays and the audio runs
/// dry: rather than playing each late piece the moment it lands (a gap and a click at every
/// piece), it waits `lead` before going on, so later pieces queue up behind it and play in long
/// runs. The lead starts at `minLead` and doubles with each underrun up to `maxLead`. The page's
/// player (apps/web/src/streamPlayer.ts) does the same. Pure, for tests.
public struct Rebuffer: Sendable, Equatable {
    public static let minLead = 0.3
    public static let maxLead = 2.0
    /// Fade-in at an edge after silence, so starting mid-wave doesn't click.
    public static let fadeSeconds = 0.006

    /// The wait before the piece that found the audio dry; 0 until the first underrun.
    public private(set) var lead: Double = 0
    public private(set) var underruns = 0

    public init() {}

    /// The audio ran dry: how long to wait before playing the piece that just arrived.
    public mutating func ranDry() -> Double {
        underruns += 1
        lead = min(Self.maxLead, max(Self.minLead, lead * 2))
        return lead
    }

    /// Ramps the first `fadeSeconds` of `samples` up from silence.
    public static func fadeIn(_ samples: UnsafeMutableBufferPointer<Float>, rate: Double) {
        let count = min(samples.count, Int(rate * fadeSeconds))
        guard count > 0 else { return }
        for i in 0..<count { samples[i] *= Float(i) / Float(count) }
    }
}
