import Foundation

/// How one `GET /api/speech/:id/:n` came back (apps/hub/app.ts). The hub holds the request until
/// clip n exists, so a slow render (Irodori takes seconds per Japanese clip) is a wait, never an end.
public enum ClipReply: Equatable, Sendable {
    /// 200: clip n's audio is streaming in.
    case audio
    /// 204: her speech is over (`x-nef-speech-end`; `count` from `x-nef-clip-count`, nil from an older hub).
    case end(count: Int?)
    /// 204 with `x-nef-speech-pending`: the hub stopped waiting while the reply was still being written.
    case pending
    /// 502 with `x-nef-clip-failed`, or another refusal: that clip couldn't be voiced.
    case failed
    /// 404: the hub doesn't know this reply.
    case missing
    /// No answer: the request failed or timed out.
    case unreachable

    /// `status` nil when there was no response; `header` reads a response header.
    public init(status: Int?, header: (String) -> String?) {
        switch status {
        case nil: self = .unreachable
        case 200?: self = .audio
        case 204?:
            if header("x-nef-speech-pending") == "1" {
                self = .pending
            } else {
                self = .end(count: header("x-nef-clip-count").flatMap { Int($0) })
            }
        case 404?: self = .missing
        default: self = .failed
        }
    }
}

/// When her reply's voice is over, clip by clip: the same rules as the page (apps/web/src/replyEnd.ts).
/// Her speech ends only when the hub says so; the caller then drains the player (every buffer
/// played back at the output) and waits a short tail before the mic opens.
///
/// Safety valves: a clip the hub couldn't voice is skipped (the rest still play); a hub that can't be
/// reached, or isn't ready, is asked again; and when nothing new has come for `giveUpAfter` seconds
/// after her words were all written (or the hub has been out of reach that long), it stops waiting
/// and says why. Times are seconds on one clock (`CACurrentMediaTime`). Pure, for tests.
public struct ReplyEnd: Sendable, Equatable {
    public enum Step: Equatable, Sendable {
        /// Play this clip, then ask for the next.
        case play
        /// Skip to the next clip.
        case next
        /// Ask for the same clip again after `retryDelay`.
        case retry
        /// Her speech is over (`reason` says why).
        case end
    }

    /// No new clip for this long after her words were all written: stop waiting for the end marker.
    public static let giveUpAfter: Double = 30
    /// Before asking again for a clip the hub couldn't be reached for, or wasn't ready with.
    public static let retryDelay: Double = 0.5
    /// Clips in a row that couldn't be voiced before the rest of the reply is given up.
    public static let maxFailedInARow = 4

    public private(set) var lastProgress: Double
    public private(set) var failedInARow = 0
    /// "end" when the hub said so; otherwise what gave out. Nil while the reply goes on.
    public private(set) var reason: String?
    /// The clip count the hub's end marker gave (nil from an older hub).
    public private(set) var clipCount: Int?

    public init(now: Double) {
        lastProgress = now
    }

    /// Something came (a clip finished arriving, her words were all written): the give-up clock restarts.
    public mutating func progress(_ now: Double) {
        lastProgress = max(lastProgress, now)
    }

    /// Waiting on a clip request: has it gone on too long? Only once her words are all written
    /// (`turnOpen` false): until then a tool call can hold up her next sentence for a while.
    public func overdue(_ now: Double, turnOpen: Bool) -> Bool {
        !turnOpen && now - lastProgress >= Self.giveUpAfter
    }

    public mutating func step(_ reply: ClipReply, now: Double, turnOpen: Bool) -> Step {
        let stale = now - lastProgress >= Self.giveUpAfter
        switch reply {
        case .audio:
            failedInARow = 0
            progress(now)
            return .play
        case .failed:
            // The hub couldn't voice this one: skip it, the next may play. Still wait for the end.
            progress(now)
            failedInARow += 1
            return failedInARow >= Self.maxFailedInARow ? end("\(failedInARow) clips in a row couldn't be voiced") : .next
        case .end(let count):
            clipCount = count
            return end("end")
        case .missing:
            return end("the hub doesn't know this reply")
        case .pending:
            return !turnOpen && stale ? end("no end of speech from the hub \(Int(Self.giveUpAfter)) s after the last clip") : .retry
        case .unreachable:
            guard stale else { return .retry }
            return end(turnOpen ? "the hub was out of reach for \(Int(Self.giveUpAfter)) s" : "no end of speech from the hub \(Int(Self.giveUpAfter)) s after the last clip")
        }
    }

    private mutating func end(_ why: String) -> Step {
        reason = why
        return .end
    }
}

extension ClipPrefetch {
    /// Clip `index`, or nil once `giveUp` says to stop waiting for it (checked every `every` seconds).
    /// `.some(nil)` is a fetch that came back without a response; `nil` is a give-up, and the fetch
    /// is cancelled.
    public mutating func take(_ index: Int, every: Double = 0.25, giveUp: @escaping @Sendable () async -> Bool) async -> Clip?? {
        let fetching: Task<Clip?, Never>
        if let ahead = aheadTask(for: index) {
            fetching = ahead
        } else {
            let fetch = fetcher
            fetching = Task { await fetch(index) }
        }
        let discard = discarder
        return await withTaskGroup(of: Clip??.self) { group in
            group.addTask { .some(await fetching.value) }
            group.addTask {
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(every))
                    if await giveUp() { return nil }
                }
                return nil
            }
            let first = await group.next() ?? nil
            group.cancelAll()
            if first == nil {
                fetching.cancel()
                Task { if let clip = await fetching.value { discard(clip) } }
            }
            return first
        }
    }
}
